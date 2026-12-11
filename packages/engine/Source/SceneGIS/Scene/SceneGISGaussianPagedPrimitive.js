import BoundingSphere from "../../Core/BoundingSphere.js";
import buildModuleUrl from "../../Core/buildModuleUrl.js";
import Cartesian3 from "../../Core/Cartesian3.js";
import Color from "../../Core/Color.js";
import defined from "../../Core/defined.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Matrix4 from "../../Core/Matrix4.js";
import PerspectiveFrustum from "../../Core/PerspectiveFrustum.js";
import RuntimeError from "../../Core/RuntimeError.js";
import ClippingPlaneCollection from "../../Scene/ClippingPlaneCollection.js";
import ClippingPolygonCollection from "../../Scene/ClippingPolygonCollection.js";
import SceneMode from "../../Scene/SceneMode.js";
import { validateMacroChunkRigidTransform } from "../Core/_private/Gaussian/_SceneGISGaussianManifest.js";
import GaussianVideo from "./_private/Gaussian/_SceneGISGaussianVideo.js";
import { sameMatrix } from "./_private/Gaussian/Paged/_SceneGISGaussianPagedCamera.js";
import bootstrap from "./_private/Gaussian/Paged/_SceneGISGaussianPagedBootstrap.js";
import PagedRender from "./_private/Gaussian/Paged/_SceneGISGaussianPagedRender.js";
import PagedRenderBridge from "./_private/Gaussian/Paged/_SceneGISGaussianPagedRenderBridge.js";
import SceneGISModelFlatten from "./SceneGISModelFlatten.js";

const defaultDrawBudget = 3_000_000;
const maximumDrawBudget = 10_000_000;
// Physical slot IDs are carried as Float32 instance attributes.
const maximumSlotCapacity = 2 ** 24;
const defaultCacheBytes = 256 * 1024 * 1024;

function effectivePlacement(p, result) {
  return p._localToFixed
    ? Matrix4.multiplyTransformation(p._modelMatrix, p._localToFixed, result)
    : p._modelMatrix;
}

function activeFlatten(primitive) {
  const shader = primitive._customShader;
  return shader && !shader.isDestroyed() && shader.enabled ? shader : undefined;
}

function flattenChanged(primitive, shader) {
  return (
    primitive._flattenShader !== shader ||
    (shader &&
      (primitive._flattenRevision !== shader._revision ||
        primitive._flattenTransform !== primitive._transformRevision ||
        !Matrix4.equals(primitive._modelMatrix, primitive._observedMatrix)))
  );
}

function updateGeometry(primitive) {
  primitive._flattenWakePending = false;
  const shader = activeFlatten(primitive);
  if (!flattenChanged(primitive, shader)) {
    return;
  }
  primitive._flattenShader = shader;
  primitive._flattenRevision = shader?._revision;
  primitive._flattenTransform = primitive._transformRevision;
  primitive._geometry = {
    revision: (primitive._geometry?.revision ?? 0) + 1,
    flatten: shader?._snapshotForGaussian(primitive._effectiveModelMatrix),
  };
}

function updateDisplayedView(primitive, frame) {
  const gpu = primitive._gpu;
  if (
    (gpu.geometry?.flatten || primitive._geometry?.flatten) &&
    (gpu.geometry !== primitive._geometry ||
      gpu._orderTransform !== primitive._transformRevision)
  ) {
    gpu.updateView(frame, gpu.command.modelMatrix);
  } else {
    gpu.updateTransform(
      frame,
      primitive._effectiveModelMatrix,
      primitive._bounds,
    );
  }
}

function localCamera(p, camera, width, height) {
  const view = Matrix4.multiplyTransformation(
    camera.viewMatrix,
    p._effectiveModelMatrix,
    p._localView,
  );
  const origin = Matrix4.multiplyByPoint(
    p._inverse,
    camera.positionWC,
    p._origin,
  );
  const vector = (v) => {
    const local = Matrix4.multiplyByPointAsVector(p._inverse, v, p._direction);
    return [local.x, local.y, local.z];
  };
  return {
    position: [origin.x, origin.y, origin.z],
    direction: vector(camera.directionWC),
    up: vector(camera.upWC),
    viewMatrix: Matrix4.toArray(view),
    projectionMatrix: Matrix4.toArray(camera.frustum.projectionMatrix),
    width,
    height,
    frustum: {
      near: camera.frustum.near,
      far: camera.frustum.far,
      fov: camera.frustum.fov,
    },
  };
}

function snapshot(p, frame) {
  return {
    ...localCamera(
      p,
      frame.camera,
      frame.context.drawingBufferWidth,
      frame.context.drawingBufferHeight,
    ),
    frame: frame.frameNumber,
    transformRevision: p._transformRevision,
    geometryRevision: p._geometry?.revision,
    observerRevision: p._observerRevision,
    observers: p._observerViews?.map(({ view }) => view),
  };
}

function observeProjectors(p, frame) {
  const previous = p._observerViews;
  p._videoProjectors = GaussianVideo.observers(p, frame);
  if (!previous && !p._videoProjectors?.length) {
    return;
  }
  const current = (p._videoProjectors ?? []).map((state) => ({
    state,
    view: {
      ...localCamera(p, state.camera, state.resolution, state.resolution),
      observer: true,
    },
  }));
  if (
    current.length !== (previous?.length ?? 0) ||
    current.some(({ state, view }, i) => {
      const old = previous[i];
      return (
        state !== old.state ||
        view.width !== old.view.width ||
        !sameMatrix(view.viewMatrix, old.view.viewMatrix) ||
        !sameMatrix(view.projectionMatrix, old.view.projectionMatrix)
      );
    })
  ) {
    p._observerRevision = (p._observerRevision ?? 0) + 1;
    p._observerViews = current.length ? current : undefined;
  }
}

function validateMatrix(matrix) {
  try {
    validateMacroChunkRigidTransform(Array.from(matrix), "modelMatrix");
  } catch (e) {
    throw new DeveloperError(e.message);
  }
}
function validateCacheBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new DeveloperError(
      "maximumCacheBytes must be a non-negative safe integer",
    );
  }
}
function validateFalloff(value) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new DeveloperError("falloff must be a finite positive number");
  }
  return value;
}

function requestHostRender(p) {
  if (p._requestRender) {
    p._requestRender();
  } else if (p._scene && !p._scene.isDestroyed()) {
    p._scene.requestRender();
  }
}

function wake(p) {
  if (!p._life.signal.aborted) {
    requestHostRender(p);
  }
}
function close(p) {
  p._firstColorPreparation?.release();
  p._life.abort();
  p._removeMoveEnd?.();
  p._removeMoveEnd = undefined;
  p._runtime = undefined;
  p._rootCamera = p._observerViews = p._videoProjectors = undefined;
  if (p._worker) {
    const worker = p._worker;
    p._worker = undefined;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    if (p._coordinatorReady) {
      worker.postMessage({ type: "dispose" });
    } else {
      // No Order initialization has been sent while the module is loading.
      worker.terminate();
    }
  }
  p._result = p._flight = p._asset = p._bounds = undefined;
  p._gpu?.destroy();
  p._gpu = undefined;
  p._stats.activeCount = p._stats.candidateSlots = 0;
}
function fail(p, e) {
  if (p._life.signal.aborted) {
    return;
  }
  p._state = "failed";
  p._error = e;
  close(p);
  requestHostRender(p);
  p._scene = undefined;
}
function createCoordinator(p) {
  const init = {
    type: "init",
    orderUrl: buildModuleUrl("Workers/SceneGISGaussianPagedOrderWorker.js"),
    capacity: p._capacity,
    draw: p._budget,
    roots: p._asset.spec.roots,
    rootIdBase: p._asset.spec.nodes,
    wasmUrl: buildModuleUrl(
      "Assets/SceneGIS/GaussianPaged/persistent-scalar.wasm",
    ),
  };
  const worker = (p._worker = new Worker(
    buildModuleUrl("Workers/SceneGISGaussianPagedCoordinatorWorker.js"),
    { type: "module" },
  ));
  worker.onerror = (event) => {
    worker.terminate();
    p._worker = undefined;
    fail(p, new Error(event.message));
  };
  worker.onmessageerror = () =>
    fail(p, new Error("Unreadable paged coordinator reply"));
  worker.onmessage = ({ data: m }) => {
    if (p._life.signal.aborted) {
      return;
    }
    if (m.type === "error") {
      fail(p, new Error(m.message));
      return;
    }
    if (p._runtime) {
      try {
        p._runtime.receive(m);
      } catch (e) {
        fail(p, e);
        return;
      }
      return;
    }
    if (m.type === "coordinatorReady") {
      p._coordinatorReady = true;
      worker.postMessage(init);
      return;
    }
    if (m.type === "ready") {
      p._workerReady = true;
      p._stats.workerInitMs = m.elapsed;
      p._stats.wasmHeapBytes = m.heap;
    } else if (m.type === "order") {
      if (
        m.id !== p._flight?.id ||
        m.base !== p._stats.collectionVersion ||
        m.target !== p._flight.target ||
        m.geometryRevision !== p._flight.geometry?.revision
      ) {
        fail(p, new Error("Paged order version mismatch"));
        return;
      }
      p._stats.flattenCenterBytes = m.flattenCenterBytes ?? 0;
      p._result = m;
    } else if (m.type === "ack") {
      if (m.id !== p._flight?.id || m.version !== p._stats.collectionVersion) {
        fail(p, new Error("Paged ACK mismatch"));
        return;
      }
      p._flight = undefined;
    }
    if (p._show) {
      wake(p);
    }
  };
}
function attachCoordinator(p) {
  const {
    spec,
    raw,
    table,
    loss,
    counts,
    cellRoots,
    payload,
    residual,
    allowWholeFile,
  } = p._asset;
  p._worker.postMessage(
    {
      type: "attach",
      asset: {
        spec,
        raw,
        table,
        loss,
        counts,
        cellRoots,
        payload,
        residual,
        allowWholeFile,
      },
      budget: p._budget,
      maximumCacheBytes: p._maximumCacheBytes,
      capacity: p._capacity,
      version: p._stats.collectionVersion,
      serial: p._sequence,
      camera: p._rootCamera,
      geometry: p._gpu.geometry,
      flattenCenterBytes: p._stats.flattenCenterBytes,
      selectionUrl: buildModuleUrl(
        "Workers/SceneGISGaussianPagedSelectionWorker.js",
      ),
      dataUrl: buildModuleUrl("Workers/SceneGISGaussianPagedDataWorker.js"),
    },
    [raw.buffer, table.buffer, loss.buffer, counts.buffer],
  );
  p._runtime = new PagedRenderBridge(p._worker, p._show, () => wake(p));
  p._asset = p._rootCamera = undefined;
}
function advance(p, frame) {
  if (p._state === "new") {
    p._started = performance.now();
    p._state = "loading";
    bootstrap(p._url, p._budget, p._life.signal)
      .then((asset) => {
        if (p._life.signal.aborted) {
          return;
        }
        if (!asset.localToFixed && !p._hasApplicationPlacement) {
          throw new RuntimeError(
            `${asset.spec.format}: placement requires entry.localToFixed or an explicit modelMatrix`,
          );
        }
        if (asset.spec.shDegree) {
          // The entry resolves after the speculative constant-color preparation.
          p._firstColorPreparation?.release();
          p._firstColorPreparationAttempted = false;
        }
        p._localToFixed = asset.localToFixed;
        p._asset = asset;
        p._bounds = asset.bounds;
        Object.assign(p._stats, {
          l0InitMs: performance.now() - p._started,
          rootCount: asset.spec.roots,
          rangeRequests: asset.rangeRequests,
          rangeBytes: asset.rangeBytes,
        });
        p._state = "preparing";
        if (p._show) {
          wake(p);
        }
      })
      .catch((e) => fail(p, e));
    return;
  }
  if (!p._asset && !p._runtime) {
    return;
  }
  const a = p._asset,
    n = a?.spec.roots;
  if (!p._gpu) {
    if (!p._capacity) {
      // Permanent roots, one draw budget and one half-budget staging allowance.
      p._capacity = Math.min(
        maximumSlotCapacity,
        Math.ceil((n + p._budget + Math.ceil(p._budget / 2)) / 1024) * 1024,
      );
      p._stats.poolCapacity = p._capacity;
    }
    if (n > p._capacity) {
      throw new DeveloperError("Global L0 exceeds physical slot capacity");
    }
    p._gpu = new PagedRender(p, frame, p._capacity, p._budget, a.spec.shDegree);
    const shTexture = p._gpu.shTexture;
    Object.assign(p._stats, {
      textureCreations: shTexture ? 2 : 1,
      renderCreations: 1,
      vaCreations: 1,
      commandCreations: 1,
      gpuAttributeBytes:
        p._gpu.texture.sizeInBytes + (shTexture?.sizeInBytes ?? 0),
      indexCapacityBytes: p._budget * 4,
      candidateSlots: n,
    });
    createCoordinator(p);
    p._removeMoveEnd = frame.camera.moveEnd.addEventListener(() => {
      p._ended = true;
      if (p._show) {
        wake(p);
      }
    });
  }
  const gpu = p._gpu;
  if (!Matrix4.equals(p._modelMatrix, p._observedMatrix)) {
    validateMatrix(p._modelMatrix);
    Matrix4.clone(p._modelMatrix, p._observedMatrix);
    p._effectiveModelMatrix = effectivePlacement(p, p._placement);
    Matrix4.inverseTransformation(p._effectiveModelMatrix, p._inverse);
    p._transformRevision++;
  }
  updateGeometry(p);
  observeProjectors(p, frame);
  if (p._stats.collectionVersion && !p._flight && !p._runtime) {
    attachCoordinator(p);
  }
  if (p._runtime) {
    p._runtime.frame(snapshot(p, frame), p._ended, gpu, p._stats, p._geometry);
    updateDisplayedView(p, frame);
    p._ended = false;
    return;
  }
  const start = performance.now();
  while (p._uploaded < n) {
    const end = Math.min(n, p._uploaded + 8192);
    p._stats.attributeUploadBytes += gpu.upload(
      p._uploaded,
      a.raw.subarray(p._uploaded * 8, end * 8),
      a.sh?.subarray(p._uploaded * gpu.shWords, end * gpu.shWords),
    );
    p._uploaded = end;
    if (performance.now() - start >= 3) {
      break;
    }
  }
  if (p._uploaded < n) {
    wake(p);
    return;
  }
  // These first three components are local doubles, not Float32 ECEF centers.
  Matrix4.multiplyByPointAsVector(
    p._inverse,
    frame.camera.directionWC,
    p._direction,
  );
  const origin = Matrix4.multiplyByPoint(
      p._inverse,
      frame.camera.positionWC,
      p._origin,
    ),
    d = p._direction;
  const camera = [origin.x, origin.y, origin.z, d.x, d.y, d.z];
  if (p._result) {
    const result = p._result,
      job = p._flight;
    p._result = undefined;
    const accept =
      job.transform === p._transformRevision && job.geometry === p._geometry;
    if (accept) {
      gpu.publish(result.ids, result.groups, job.transform, job.geometry);
      p._stats.collectionVersion = p._stats.orderCollectionVersion = job.target;
      p._rootCamera = job.snapshot;
      p._state = "ready";
      Object.assign(p._stats, {
        orderVersion: job.id,
        activeCount: n,
        candidateSlots: 0,
        sortMs: result.elapsed,
        indexUploadBytes: p._stats.indexUploadBytes + result.ids.byteLength,
      });
      p._stats.firstPublishMs ??= performance.now() - p._started;
    }
    p._worker.postMessage(
      { type: "ack", id: job.id, accept, buffer: result.ids.buffer },
      [result.ids.buffer],
    );
  }
  if (p._workerReady && !p._flight && p._stats.collectionVersion === 0) {
    const job = (p._flight = {
      id: ++p._sequence,
      target: 1,
      camera,
      transform: p._transformRevision,
      geometry: p._geometry,
      snapshot: snapshot(p, frame),
    });
    const centers = a.centers;
    const changedGeometry = p._rootOrderGeometry !== job.geometry;
    p._rootOrderGeometry = job.geometry;
    p._worker.postMessage(
      {
        type: "sort",
        id: job.id,
        base: p._stats.collectionVersion,
        target: job.target,
        collection: true,
        count: n,
        camera,
        roots: centers ? n : 0,
        centers,
        ...(changedGeometry && { geometry: job.geometry }),
      },
      centers ? [centers.buffer] : [],
    );
    a.centers = undefined;
    p._state = "sorting";
  }
  updateDisplayedView(p, frame);
}

/**
 * 在正式 Gaussian Pass 中绘制 sg-paged-2 或 sg-paged-3 的全局根层及按视角加载的完整细节切片。源坐标单位为米。
 * 每个实例独占 GPU 纹理、索引及分页协调、选层、数据和排序 Worker。适用于单数据集的主三维透视视图。
 * @constructor
 * @param {object} options 图元配置。
 * @param {Resource|string} options.url 分页产品的 entry.json。
 * @param {Matrix4} [options.modelMatrix=Matrix4.IDENTITY] 应用追加的米制保向刚体。实际摆位为应用矩阵左乘资产的 `localToFixed`。旧局部资产须显式传入摆位。旧资产已在目标 World 坐标中时可显式传单位矩阵。
 * @param {boolean} [options.show=true] 是否显示。
 * @param {Color} [options.color=Color.WHITE] 采集色和透明度的乘子。构造时复制此值。
 * @param {number} [options.falloff=1] 正有限的径向透明度衰减倍率。小于 1 保留更多边缘，大于 1 抑制边缘。
 * @param {number} [options.maximumSelectedSplats=3000000] 最大绘制实例数，接受 1 至 10,000,000 的整数。绘制与驻留容量须能容纳资产的全部根实例。
 * @param {number} [options.maximumResidentSplats] GPU 属性容量，上限为 2^24，默认采用根数加 1.5 倍绘制预算，向上对齐至纹理行并受该上限约束。实际可用容量还取决于设备的纹理尺寸和显存。
 * @param {number} [options.maximumCacheBytes] 非活动切片共用的 CPU 缓存上限，单位为字节。绘制预算至少 300 万点时默认 256 MiB，较小预算按比例向下取整。接受非负安全整数，0 表示不保留非活动切片。
 * @param {ClippingPlaneCollection} [options.clippingPlanes] 相对资产实际米制模型坐标的剖切平面集合，生命周期由图元管理。
 * @param {ClippingPolygonCollection} [options.clippingPolygons] 世界坐标的剖切多边形集合。平面 World 使用绝对米制 XY，球面 World 使用 ECEF，生命周期由图元管理。
 * @param {SceneGISModelFlatten} [options.customShader] 调用方拥有的多边形压平配置，随已接纳的高斯排序生效。
 * @param {Function} [options.requestRender] 异步到件及跨帧准备所用的唤醒回调。省略时请求实际宿主 Scene 绘制。
 * @exception {DeveloperError} 缺少 URL、回调无效、应用摆位不为保向刚体、预算无效或衰减倍率不是正有限数。
 * @experimental 接口随分页运行时的正式验收演进。
 * @example
 * // entry.json contains the asset's localToFixed matrix.
 * const roots = viewer.scene.primitives.add(new Cesium.SceneGISGaussianPagedPrimitive({
 *   url: "data/hall/entry.json",
 * }));
 * roots.maximumCacheBytes = 128 * 1024 * 1024;
 */
function SceneGISGaussianPagedPrimitive(options = {}) {
  if (!options.url) {
    throw new DeveloperError("url is required");
  }
  if (
    options.requestRender !== undefined &&
    typeof options.requestRender !== "function"
  ) {
    throw new DeveloperError("requestRender must be a function");
  }
  if (options.modelMatrix !== undefined) {
    validateMatrix(options.modelMatrix);
  }
  const budget = options.maximumSelectedSplats ?? defaultDrawBudget,
    capacity = options.maximumResidentSplats ?? budget;
  if (
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    budget > maximumDrawBudget ||
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > maximumSlotCapacity
  ) {
    throw new DeveloperError("Invalid paged draw or physical slot budget");
  }
  const cacheBytes =
    options.maximumCacheBytes === undefined
      ? Math.floor(
          (defaultCacheBytes * Math.min(budget, defaultDrawBudget)) /
            defaultDrawBudget,
        )
      : options.maximumCacheBytes;
  validateCacheBytes(cacheBytes);
  this._budget = budget;
  this._maximumCacheBytes = cacheBytes;
  this._capacity =
    options.maximumResidentSplats === undefined
      ? 0
      : Math.ceil(capacity / 1024) * 1024;
  this._localView = new Matrix4();
  this._url = options.url;
  this._show = options.show ?? true;
  this._color = Color.clone(options.color ?? Color.WHITE);
  this._falloff =
    options.falloff === undefined ? 1 : validateFalloff(options.falloff);
  this._requestRender = options.requestRender;
  this._hasApplicationPlacement = options.modelMatrix !== undefined;
  this._modelMatrix = Matrix4.clone(options.modelMatrix ?? Matrix4.IDENTITY);
  this._placement = new Matrix4();
  this._observedMatrix = new Matrix4();
  this._inverse = new Matrix4();
  this._origin = new Cartesian3();
  this._direction = new Cartesian3();
  this._transformRevision = 0;
  this._sequence = 0;
  this._uploaded = 0;
  this._life = new AbortController();
  this._state = "new";
  this._clippingState = {};
  setFlattenShader(this, options.customShader);
  this._stats = {
    poolCapacity: this._capacity,
    activeCount: 0,
    collectionVersion: 0,
    orderCollectionVersion: 0,
    candidateSlots: 0,
    textureCreations: 0,
    renderCreations: 0,
    vaCreations: 0,
    commandCreations: 0,
    attributeUploadBytes: 0,
    indexUploadBytes: 0,
    flattenCenterBytes: 0,
  };
  ClippingPlaneCollection.setOwner(
    options.clippingPlanes,
    this,
    "_clippingPlanes",
  );
  try {
    ClippingPolygonCollection.setOwner(
      options.clippingPolygons,
      this,
      "_clippingPolygons",
    );
  } catch (error) {
    ClippingPlaneCollection.setOwner(undefined, this, "_clippingPlanes");
    throw error;
  }
}

function setFlattenShader(primitive, value) {
  if (defined(value) && !(value instanceof SceneGISModelFlatten)) {
    throw new DeveloperError(
      "Gaussian customShader must be a SceneGISModelFlatten.",
    );
  }
  primitive._customShader = value;
}

Object.defineProperties(SceneGISGaussianPagedPrimitive.prototype, {
  /**
   * 是否已有合法绘制集合。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {boolean}
   * @readonly
   */
  ready: {
    get() {
      return this._state === "ready";
    },
  },
  /**
   * 最新视图的细节与排序是否已完成协调。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {boolean}
   * @readonly
   */
  settled: {
    get() {
      return (
        this._show &&
        !this._ended &&
        !flattenChanged(this, activeFlatten(this)) &&
        this._gpu?.geometry === this._geometry &&
        (this._runtime?.settled ?? false)
      );
    },
  },
  /**
   * 当前加载、绘制或销毁状态。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {string}
   * @readonly
   */
  state: {
    get() {
      return this._state;
    },
  },
  /**
   * 初始化或绘制失败的原因。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {Error|undefined}
   * @readonly
   */
  error: {
    get() {
      return this._error;
    },
  },
  /**
   * 本实例的资源、传输、排序和发布统计。协调 Worker 的快照抵达后，
   * `lruBytes` 记录普通与受保护非活动切片共用的实际缓存字节数。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {object}
   * @readonly
   */
  statistics: {
    get() {
      const runtime = this._runtime;
      const statistics = { ...this._stats, ...runtime?.statistics };
      statistics.settled = this.settled;
      return statistics;
    },
  },
  /**
   * 非活动切片的 CPU 缓存上限，单位为字节，每个图元独立。
   * 默认 300 万绘制点时为 256 MiB，较小绘制预算按比例向下取整。
   * 可在运行时调整。0 表示释放并停止保留非活动切片，当前绘制及在途切片仍按原生命周期使用。
   * 读取时返回设定上限，实际用量见 `statistics.lruBytes` 的后台快照。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {number}
   * @exception {DeveloperError} 设定值不是非负安全整数。
   */
  maximumCacheBytes: {
    get() {
      return this._maximumCacheBytes;
    },
    set(bytes) {
      validateCacheBytes(bytes);
      if (bytes !== this._maximumCacheBytes) {
        this._maximumCacheBytes = bytes;
        this._runtime?.setCacheLimit(bytes);
      }
    },
  },
  /**
   * 相对资产实际米制模型坐标的片元剖切平面。集合的 modelMatrix 接在图元的模型矩阵之后。
   * 替换、清除和销毁图元时销毁原集合。修改集合内部状态后，按需渲染的应用应请求一帧。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {ClippingPlaneCollection|undefined}
   */
  clippingPlanes: {
    get() {
      return this._clippingPlanes;
    },
    set(value) {
      if (value !== this._clippingPlanes) {
        ClippingPlaneCollection.setOwner(value, this, "_clippingPlanes");
        wake(this);
      }
    },
  },
  /**
   * 世界坐标的片元剖切多边形。平面 World 使用绝对米制 XY，球面 World 使用 ECEF。
   * 替换、清除和销毁图元时销毁原集合。修改集合内部状态后，按需渲染的应用应请求一帧。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {ClippingPolygonCollection|undefined}
   */
  clippingPolygons: {
    get() {
      return this._clippingPolygons;
    },
    set(value) {
      if (value !== this._clippingPolygons) {
        ClippingPolygonCollection.setOwner(value, this, "_clippingPolygons");
        wake(this);
      }
    },
  },
  /**
   * 多边形压平配置。配置由调用方持有，可以赋值 undefined 解除。
   * 已接纳的顺序、几何和深度拾取在同一绘制帧切换。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {SceneGISModelFlatten|undefined}
   * @exception {DeveloperError} 传入其他类型的自定义着色器。
   */
  customShader: {
    get() {
      return this._customShader;
    },
    set(value) {
      if (value !== this._customShader) {
        setFlattenShader(this, value);
        this._flattenWakePending = true;
        wake(this);
      }
    },
  },
  /**
   * 高斯采集色与透明度的乘子。赋值时复制颜色，并请求可见图元重新绘制。
   * 直接修改返回的颜色分量后，按需渲染应用可调用 `scene.requestRender()`。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {Color}
   * @exception {DeveloperError} 颜色为 undefined 或 null。
   */
  color: {
    get() {
      return this._color;
    },
    set(value) {
      if (!defined(value)) {
        throw new DeveloperError("color is required");
      }
      Color.clone(value, this._color);
      if (this._show) {
        wake(this);
      }
    },
  },
  /**
   * 径向透明度的衰减倍率。1 保持原高斯曲线，小于 1 提高边缘不透明度，大于 1 降低边缘不透明度。
   * 同时作用于颜色、透明深度拾取和投影机遮挡。修改会请求可见图元重新绘制。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {number}
   * @exception {DeveloperError} 倍率不是正有限数。
   */
  falloff: {
    get() {
      return this._falloff;
    },
    set(value) {
      const falloff = validateFalloff(value);
      if (this._falloff !== falloff) {
        this._falloff = falloff;
        if (this._show) {
          wake(this);
        }
      }
    },
  },
  /**
   * 用于镜头定位的整份资产的世界包围球。根资产到件前及图元销毁后返回 undefined。
   * 压平的变更随当前显示的几何和摆位一起更新。剖切、外观和当前选层不缩小此范围。
   * 返回值由图元管理，需要留存时请用 `BoundingSphere.clone` 复制。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {BoundingSphere|undefined}
   * @readonly
   */
  boundingSphere: {
    get() {
      if (!this._bounds) {
        return undefined;
      }
      const result = (this._boundingSphere ??= new BoundingSphere());
      if (
        this.ready &&
        (this._gpu.geometry?.flatten ||
          this._geometry?.flatten ||
          activeFlatten(this))
      ) {
        return BoundingSphere.clone(this._gpu.command.boundingVolume, result);
      }
      const matrix = effectivePlacement(
        this,
        (this._boundsPlacement ??= new Matrix4()),
      );
      return BoundingSphere.transform(this._bounds, matrix, result);
    },
  },
  /**
   * 是否向主视图提交命令。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {boolean}
   */
  show: {
    get() {
      return this._show;
    },
    set(value) {
      const visible = !!value;
      if (visible !== this._show) {
        this._show = visible;
        if (!visible) {
          this._firstColorPreparation?.release();
        }
        if (this._runtime) {
          this._runtime.setVisible(visible);
        } else if (visible) {
          this._ended = true;
        }
      }
      wake(this);
    },
  },
  /**
   * 应用追加的米制刚体。默认单位矩阵，实际摆位为此矩阵左乘资产的 `localToFixed`。
   * 没有资产矩阵时直接使用此矩阵。赋新矩阵后唤醒场景。
   * @memberof SceneGISGaussianPagedPrimitive.prototype
   * @type {Matrix4}
   */
  modelMatrix: {
    get() {
      return this._modelMatrix;
    },
    set(value) {
      validateMatrix(value);
      Matrix4.clone(value, this._modelMatrix);
      this._hasApplicationPlacement = true;
      this._flattenWakePending = true;
      wake(this);
    },
  },
});

/**
 * Wake an already idle host on the first tick after collection attachment.
 * @private
 */
SceneGISGaussianPagedPrimitive.prototype.prePassesUpdate = function (frame) {
  if (!this._requestRender && !this._life.signal.aborted) {
    this._scene ??= frame?.camera?._scene;
  }
  if (!this._show) {
    return;
  }
  if (
    this._state === "new" &&
    !this._initialWakeSent &&
    (this._requestRender || this._scene)
  ) {
    this._initialWakeSent = true;
    this._flattenWakePending = true;
    wake(this);
  } else if (
    !this._flattenWakePending &&
    flattenChanged(this, activeFlatten(this))
  ) {
    // A hidden parent still forwards prePassesUpdate. Wait for a drawable
    // frame to consume the request instead of waking the host every tick.
    this._flattenWakePending = true;
    wake(this);
  }
};

/**
 * 由 PrimitiveCollection 在正式帧内调用。
 * @private
 */
SceneGISGaussianPagedPrimitive.prototype.update = function (frame) {
  const { passes, camera } = frame;
  const scene = camera._scene;
  const depthReplay =
    passes.pick &&
    passes.depth &&
    scene._environmentState.renderTranslucentDepthForPick;
  if (
    !this._show ||
    this._life.signal.aborted ||
    (!depthReplay && (!passes.render || passes.pick)) ||
    passes.offscreen ||
    frame.mode !== SceneMode.SCENE3D ||
    !(camera.frustum instanceof PerspectiveFrustum) ||
    camera !== scene.defaultView.camera
  ) {
    return;
  }
  if (depthReplay) {
    if (!this.ready) {
      return;
    }
    const gpu = this._gpu;
    // Replay the admitted buffers and their displayed placement in the pick view.
    gpu.updateView(frame, gpu.command.modelMatrix);
    gpu.updateClipping(frame, true);
  } else if (this._frame !== frame.frameNumber) {
    if (!this._requestRender) {
      this._scene ??= scene;
    }
    this._frame = frame.frameNumber;
    try {
      if (
        frame.context.isDestroyed() ||
        frame.context._gl.isContextLost() ||
        (this._gpu && this._gpu.context !== frame.context)
      ) {
        throw new Error("Paged rendering context lost");
      }
      advance(this, frame);
      if (!this.ready) {
        const { clippingPlanes, clippingPolygons } = this;
        if (
          !this._firstColorPreparationAttempted &&
          !activeFlatten(this) &&
          !this._videoProjectors?.length &&
          !(clippingPlanes?.enabled && clippingPlanes.length) &&
          !(clippingPolygons?.enabled && clippingPolygons.length)
        ) {
          scene._sceneGISEnvironmentEffectsPipeline?._startPagedColorPreparation?.(
            this,
            frame,
          );
        }
      } else {
        this._gpu.updateClipping(frame);
        if (this._firstColorPreparation) {
          // Keep both references through this submission, including the actual
          // forward pass and any fallback program chosen at draw time.
          frame.afterRender.push(this._firstColorPreparation.release);
        }
      }
    } catch (error) {
      fail(this, error);
    }
  }
  const command = this._gpu?.command;
  if (command?.instanceCount > 0 && !frame.commandList.includes(command)) {
    frame.commandList.push(command);
  }
};

/** @private */
SceneGISGaussianPagedPrimitive.prototype._projectionCoverageReady =
  function () {
    return (
      this.ready &&
      this._gpu.geometry === this._geometry &&
      this._gpu._orderTransform === this._transformRevision &&
      this._runtime?.projectionCoverageReady(
        this._observerRevision,
        this._stats.collectionVersion,
        this._transformRevision,
        this._geometry?.revision,
      )
    );
  };
/**
 * 释放本图元的请求、Worker 和图形资源。
 * @returns {undefined}
 */
SceneGISGaussianPagedPrimitive.prototype.destroy = function () {
  if (this._state !== "destroyed") {
    const invalidateDisplayedFrame =
      this._gpu?.command.instanceCount > 0 &&
      !this._gpu.context.isDestroyed() &&
      !this._gpu.context._gl.isContextLost();
    this._state = "destroyed";
    close(this);
    ClippingPlaneCollection.setOwner(undefined, this, "_clippingPlanes");
    ClippingPolygonCollection.setOwner(undefined, this, "_clippingPolygons");
    this._clippingState = undefined;
    this._customShader =
      this._flattenShader =
      this._geometry =
      this._rootOrderGeometry =
        undefined;
    if (invalidateDisplayedFrame) {
      requestHostRender(this);
    }
    this._requestRender = this._scene = undefined;
  }
};
/**
 * 检查图元是否已销毁。
 * @returns {boolean} 图元是否已销毁。
 */
SceneGISGaussianPagedPrimitive.prototype.isDestroyed = function () {
  return this._state === "destroyed";
};
export default SceneGISGaussianPagedPrimitive;
