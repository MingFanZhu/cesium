import DeveloperError from "../../Core/DeveloperError.js";
import Cartesian2 from "../../Core/Cartesian2.js";
import WorkerPool from "../Core/_private/_SceneGISVectorWorkerPool.js";
import Event from "../../Core/Event.js";
import destroyObject from "../../Core/destroyObject.js";
import Scene from "../../Scene/Scene.js";
import Globe from "../../Scene/Globe.js";
import SceneMode from "../../Scene/SceneMode.js";
import Ellipsoid from "../../Core/Ellipsoid.js";
import EllipsoidTerrainProvider from "../../Core/EllipsoidTerrainProvider.js";
import SceneGISPlanarZeroTerrainProvider from "../Core/_private/_SceneGISPlanarZeroTerrainProvider.js";
import SceneGISPlanarWorld from "./SceneGISPlanarWorld.js";
import SceneGISVectorTileStyle from "../Core/SceneGISVectorTileStyle.js";
import Symbols from "./_private/_SceneGISVectorSymbols.js";
import TileRenderer from "./_private/_SceneGISVectorTileRenderer.js";
import TileManager from "./_private/_SceneGISVectorTileManager.js";
import TileScheduler from "./_private/_SceneGISVectorTileScheduler.js";
import StyleRuntime from "./_private/_SceneGISVectorStyleRuntime.js";
import VectorTileSelection from "./_private/_SceneGISVectorTileSelection.js";
import updateTerrain from "./_private/_SceneGISVectorTerrain.js";
import GlobeCoordinates from "../Core/_private/_SceneGISVectorGlobeCoordinates.js";
import GlobeTerrain from "./_private/_SceneGISVectorGlobeTerrain.js";
import extrusionAnchoring from "./_private/_SceneGISVectorExtrusionAnchoring.js";
import Patterns from "./_private/_SceneGISVectorPatterns.js";
import State from "../Core/_private/_SceneGISVectorState.js";
import StateStore from "./_private/_SceneGISVectorStateStore.js";

function integerOption(options, name, fallback) {
  const value = options[name] ?? fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new DeveloperError(`${name} must be a positive safe integer.`);
  }
  return value;
}

/**
 * 将独立解码的矢量瓦片绘制到 SceneGIS 平面世界或 WGS84 Globe。加入 scene.primitives 后由集合拥有生命周期。构造时不请求数据或分配 GPU 资源。Scene、World、style 和 source 覆盖配置均为借用。规则 setter 生成图层所有的不可变样式，源配置保持固定。GPU 异步刷新并保留源缓存。
 * 内置平面零高程地形使用平坦快速路径，自定义地形使用贴地绘制。贴地路径要求 WebGL2、浮点纹理和深度纹理。在缓存预算内，已发布驻留的祖先或后代瓦片可覆盖等待中的目标瓦片；缓存无空余槽位时可能逐出该覆盖。
 * @alias SceneGISVectorTileLayer
 * @constructor
 * @experimental 此 API 为实验性，可能发生变化。
 * @param {object} options 图层配置。
 * @param {Scene} options.scene 具有平面世界或 WGS84 Globe 的存活 SCENE3D Scene。
 * @param {SceneGISPlanarTilingScheme} [options.tilingScheme] 矢量源矩阵。平面使用 World 对象身份，Globe 默认使用 EPSG:3857 单根矩阵。
 * @param {SceneGISVectorTileStyle|object} options.style 平坦 V3B1 渲染范围内的 V1 样式。
 * @param {Object.<string, SceneGISVectorTileSource>} [options.sources] 使用世界切片方案的源覆盖配置。
 * @param {number} [options.tileCacheSize=64] 每源最多驻留瓦片数，包含可见瓦片。
 * @param {number} [options.maximumVisibleTiles=32] 每个源最多的目标瓦片数，在可用范围内降低 LOD 以适应预算。
 * @param {number} [options.maximumRequests=8] 此图层最多进行中的请求数。
 * @param {number} [options.maximumUploadsPerFrame=2] 每正常帧最多发布的瓦片批次数。
 * @param {number} [options.maximumUploadTimePerFrame=4] 每正常帧用于瓦片 GPU 发布的 CPU 软毫秒预算。
 * @param {number} [options.maximumUploadBytesPerFrame=4194304] 每正常帧的瓦片缓冲上传软字节预算，单个不可拆批次可能超出预算。
 * @param {number} [options.maximumSymbolCandidates=2048] 每视图最多的点符号候选数，按样式优先级选择。
 * @param {number} [options.maximumGlyphRanges=64] 每个符号代际最多缓存的 256 码位字形页数。原子替换在提交前可额外保留已发布代际的页，最多为此限制的两倍。
 * @param {number} [options.maximumSymbolRequests=4] 最多并行的字形/精灵资源任务数。
 * @param {number} [options.opacity=1] 逐要素不透明度倍率，范围 [0,1]，不是组合后的组不透明度。
 * @param {boolean} [options.show=true] 是否显示图层。
 * @param {boolean} [options.allowPicking=true] 是否创建要素拾取资源。
 * @exception {DeveloperError} Scene、样式、源或预算配置无效。
 */
function SceneGISVectorTileLayer(options) {
  options = options ?? {};
  const scene = options.scene;
  if (
    !(scene instanceof Scene) ||
    scene.isDestroyed() ||
    (!(scene.world instanceof SceneGISPlanarWorld) &&
      !(scene.world instanceof Globe)) ||
    scene.world.isDestroyed()
  ) {
    throw new DeveloperError(
      "scene must have a live SceneGISPlanarWorld or Globe.",
    );
  }
  const globe = scene.world instanceof Globe;
  if (
    globe &&
    (!scene.world.ellipsoid.equals(Ellipsoid.WGS84) ||
      scene.mode !== SceneMode.SCENE3D)
  ) {
    throw new DeveloperError(
      "Globe vector rendering requires WGS84 in SCENE3D.",
    );
  }
  const tilingScheme = globe
    ? GlobeCoordinates.scheme(options.tilingScheme)
    : scene.world.tilingScheme;
  if (
    !globe &&
    options.tilingScheme !== undefined &&
    options.tilingScheme !== tilingScheme
  ) {
    throw new DeveloperError(
      "Planar vector sources must use the World's canonical tilingScheme.",
    );
  }
  const style =
    options.style instanceof SceneGISVectorTileStyle
      ? options.style
      : new SceneGISVectorTileStyle(options.style);
  this._tileCacheSize = integerOption(options, "tileCacheSize", 64);
  this._maximumUploadTimePerFrame = options.maximumUploadTimePerFrame ?? 4;
  if (
    !Number.isFinite(this._maximumUploadTimePerFrame) ||
    this._maximumUploadTimePerFrame <= 0
  ) {
    throw new DeveloperError(
      "maximumUploadTimePerFrame must be finite and positive.",
    );
  }
  this._maximumUploadBytesPerFrame = integerOption(
    options,
    "maximumUploadBytesPerFrame",
    4194304,
  );
  this._scheduler = new TileScheduler();
  this._uploadBudget = {};
  this._maximumVisibleTiles = integerOption(options, "maximumVisibleTiles", 32);
  this._maximumRequests = integerOption(options, "maximumRequests", 8);
  this._maximumUploadsPerFrame = integerOption(
    options,
    "maximumUploadsPerFrame",
    2,
  );
  if (this._tileCacheSize < this._maximumVisibleTiles) {
    throw new DeveloperError(
      "tileCacheSize must be at least maximumVisibleTiles.",
    );
  }
  if (
    typeof (options.show ?? true) !== "boolean" ||
    typeof (options.allowPicking ?? true) !== "boolean"
  ) {
    throw new DeveloperError("show and allowPicking must be booleans.");
  }
  const opacity = options.opacity ?? 1;
  validateOpacity(opacity);
  this._opacity = opacity;
  this._records = style.layerIds.map((id, order) =>
    StyleRuntime.layerRecord(style, id, order),
  );
  if (
    options.sources !== undefined &&
    (options.sources === null ||
      typeof options.sources !== "object" ||
      Array.isArray(options.sources))
  ) {
    throw new DeveloperError("sources must be an object of source overrides.");
  }
  this._sources = TileManager.prepareSources(
    tilingScheme,
    style,
    options.sources ?? {},
  );
  this._backgrounds = [];
  for (const record of this._records) {
    if (record.definition.type === "background") {
      this._backgrounds.push(record);
    } else {
      const source = this._sources.get(record.definition.source);
      source.hasSymbols ||= record.definition.type === "symbol";
      source.records.push(record);
      source.byId.set(record.definition.id, record);
    }
  }
  this._selection = new VectorTileSelection(this._sources);
  this._scene = scene;
  this._world = scene.world;
  this._globe = globe;
  this._tilingScheme = tilingScheme;
  this._extent = tilingScheme.coordinateSystem.extent;
  this._ground = usesGroundDraping(scene.world.terrainProvider);
  this._groundHeights = new Cartesian2();
  this._groundGeometry = new Map();
  this._style = style;
  this._states = new StateStore(this);
  this._show = options.show ?? true;
  this._allowPicking = options.allowPicking ?? true;
  this._errorEvent = new Event();
  this._ready = false;
  this._tilesLoaded = false;
  this._drawOrder = [];
  this._drawOrderDirty = true;
  this._zoom = undefined;
  const maximumSymbolCandidates = integerOption(
    options,
    "maximumSymbolCandidates",
    2048,
  );
  const maximumGlyphRanges = integerOption(options, "maximumGlyphRanges", 64);
  const maximumSymbolRequests = integerOption(
    options,
    "maximumSymbolRequests",
    4,
  );
  const extent = this._extent;
  this._workers = new WorkerPool({
    extent: {
      minimumX: extent.minimumX,
      minimumY: extent.minimumY,
      maximumX: extent.maximumX,
      maximumY: extent.maximumY,
    },
    style: style._snapshot,
  });
  this._maximumGlyphRanges = maximumGlyphRanges;
  this._maximumSymbolRequests = maximumSymbolRequests;
  this._symbols = this._records.some(
    (record) => record.definition.type === "symbol",
  )
    ? new Symbols(
        this,
        maximumSymbolCandidates,
        maximumGlyphRanges,
        maximumSymbolRequests,
      )
    : undefined;
  this._patterns = this._records.some(
    ({ definition }) =>
      definition.paint?.[`${definition.type}-pattern`] !== undefined,
  )
    ? new Patterns(this, maximumGlyphRanges, maximumSymbolRequests)
    : undefined;
}

function validateOpacity(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new DeveloperError("opacity must be a finite number in [0, 1].");
  }
}

Object.defineProperties(SceneGISVectorTileLayer.prototype, {
  /**
   * 乘每个要素的样式不透明度，包含背景和符号，不是组合后的组不透明度。0 跳过绘制和拾取，但保留数据。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {number}
   * @default 1
   */
  opacity: {
    get: function () {
      return this._opacity;
    },
    set: function (value) {
      validateOpacity(value);
      if (value !== this._opacity) {
        this._opacity = value;
        this._scene.requestRender();
      }
    },
  },
  /**
   * 获取或设置显隐。隐藏图层保留数据，在正常更新时取消请求。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {boolean}
   * @default true
   */
  show: {
    get: function () {
      return this._show;
    },
    set: function (value) {
      if (typeof value !== "boolean") {
        throw new DeveloperError("show must be a boolean.");
      }
      if (this._show !== value) {
        this._show = value;
        this._scene.requestRender();
      }
    },
  },
  /**
   * 借用的 Scene。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {Scene}
   * @readonly
   */
  scene: {
    get: function () {
      return this._scene;
    },
  },
  /**
   * 当前不可变样式前端。成功规则 setter 会替换此引用，之前返回或调用方提供的样式不变。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {SceneGISVectorTileStyle}
   * @readonly
   */
  style: {
    get: function () {
      return this._style;
    },
  },
  /**
   * 是否已发生一次成功正常更新。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {boolean}
   * @readonly
   */
  ready: {
    get: function () {
      return this._ready;
    },
  },
  /**
   * 当前视图是否没有待处理工作；最终失败通过 errorEvent 报告。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {boolean}
   * @readonly
   */
  tilesLoaded: {
    get: function () {
      return (
        this._tilesLoaded &&
        (this._patterns?.loaded ?? true) &&
        (this._symbols?.loaded ?? true) &&
        (!this._globe ||
          (!GlobeTerrain.pending(this) &&
            !this._drawOrder.some(extrusionAnchoring.pending)))
      );
    },
  },
  /**
   * 报告正常更新中的失败。瓦片错误包含 source/tile，符号错误改为包含 resource。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {Event}
   * @readonly
   */
  errorEvent: {
    get: function () {
      return this._errorEvent;
    },
  },
  /**
   * 返回新的诊断快照，瓦片数量不是字节预算。
   * @memberof SceneGISVectorTileLayer.prototype
   * @type {object}
   * @readonly
   */
  statistics: {
    get: function () {
      let residentTiles = 0;
      let visibleTiles = 0;
      let failedTiles = 0;
      let renderedTiles = 0;
      let fallbackTiles = 0;
      let renderRegions = 0;
      for (const state of this._sources.values()) {
        residentTiles += state.entries.size;
        visibleTiles += state.visible.length;
        failedTiles += state.visible.filter(
          (entry) => entry.state === "failed",
        ).length;
        renderedTiles += state.render.size;
        for (const [entry, regions] of state.render) {
          renderRegions += regions.length;
          if (!entry.visible) {
            fallbackTiles++;
          }
        }
      }
      return {
        decodedFeatures: this._scheduler.decodedFeatures,
        decodeMs: this._scheduler.decodeMs,
        preparationTasks: this._scheduler.preparing,
        workerTasks: this._workers.statistics.completed,
        workerMs: this._workers.statistics.workerMs,
        residentTiles,
        visibleTiles,
        failedTiles,
        renderedTiles,
        fallbackTiles,
        renderRegions,
        pendingRequests: this._scheduler.pendingRequests,
        drawCommands: this._drawOrder.reduce(
          (count, batch) => count + batch.renderCommands.length,
          0,
        ),
        uploads: this._scheduler.uploads,
        zoom: this._zoom,
        ...(this._symbols
          ? {
              symbolCandidates: this._symbols.statistics.candidates,
              placedSymbols: this._symbols.statistics.placed,
              truncatedSymbols: this._symbols.statistics.truncated,
              duplicateSymbols: this._symbols.statistics.duplicates,
              pendingSymbolRequests: this._symbols.assets.pending,
              symbolFailures: this._symbols._reported.size,
              missingSymbolImages: [...this._symbols._missingImages],
              glyphRanges: this._symbols.assets.pages.size,
              glyphCpuBytes: [...this._symbols.assets.pages.values()].reduce(
                (sum, page) => sum + (page.cpuBytes ?? 0),
                0,
              ),
              symbolTextureBytes: [
                ...this._symbols.assets.pages.values(),
                this._symbols.assets.sprite,
              ].reduce(
                (sum, page) => sum + (page?.texture?.sizeInBytes ?? 0),
                0,
              ),
            }
          : {}),
      };
    },
  },
});

function usesGroundDraping(provider) {
  return (
    provider !== undefined &&
    !(provider instanceof SceneGISPlanarZeroTerrainProvider)
  );
}

/** @private */
SceneGISVectorTileLayer.prototype.update = function (frameState) {
  if (
    frameState !== this._scene.frameState ||
    this._scene.world !== this._world ||
    this._world.isDestroyed() ||
    frameState.mode !== SceneMode.SCENE3D
  ) {
    throw new DeveloperError(
      "The vector layer must update in its original SCENE3D World.",
    );
  }
  if (this._globe && !this._surfaceRegistered) {
    const state = this._scene._globeTranslucencyState;
    (state._sceneGISSurfaceOverlays ??= new Set()).add(this);
    this._surfaceRegistered = true;
  }
  if (!this._show || !this._world.show) {
    if (frameState.passes.render) {
      TileManager.clearView(this);
    }
    return;
  }
  if (frameState.passes.render) {
    const provider = this._world.terrainProvider;
    const ground = usesGroundDraping(provider);
    if (ground !== this._ground) {
      this._ground = ground;
      this._symbols?.clear();
      TileRenderer.reset(this);
      TileManager.resetGeometry(this);
    }
    if (ground) {
      // The volume envelope includes the pending zero-height surface. The one
      // metre guard encloses boundary samples; it never offsets map geometry.
      if (this._globe) {
        GlobeTerrain.heights(this, undefined, this._groundHeights);
        this._globeSelectionHeights = Cartesian2.clone(
          this._groundHeights,
          this._globeSelectionHeights,
        );
        if (!(provider instanceof EllipsoidTerrainProvider)) {
          this._groundHeights.x = Math.min(-100000, this._groundHeights.x);
          this._groundHeights.y = Math.max(10000, this._groundHeights.y);
        }
      } else {
        this._groundHeights.x = Math.min(0, provider.minimumHeight) - 1;
        this._groundHeights.y = Math.max(0, provider.maximumHeight) + 1;
      }
    }
    if (this._globe) {
      GlobeTerrain.update(this);
    } else {
      updateTerrain(this);
    }
    const zoom = this._selection.update(this, frameState);
    this._zoom = zoom;
    if (zoom === undefined) {
      TileManager.clearView(this);
      return;
    }
    this._metersPerPixel = this._extent.width / (512 * 2 ** zoom);
    if (!this._globe) {
      this._referenceDepth =
        -frameState.camera.positionWC.z / frameState.camera.directionWC.z;
    }
    this._patterns?.update(frameState.context);
    TileRenderer.updateBackgrounds(this, zoom, frameState);
    TileManager.update(this, zoom, frameState);
    if (this._symbols) {
      try {
        this._symbols.update(frameState, zoom);
      } catch (error) {
        this._symbols.report("symbol-runtime", error);
        this._symbols.loaded = true;
      }
    }
    TileRenderer.publishOrder(this);
    if (this._globe) {
      GlobeTerrain.schedule(this);
    }
    this._ready = true;
    if (!this.tilesLoaded) {
      this._scene.requestRender();
    }
  }
  TileRenderer.queue(this, frameState);
};

/**
 * 测试此图层是否已销毁。
 * @returns {boolean} 是否已销毁。
 */
SceneGISVectorTileLayer.prototype.isDestroyed = function () {
  return false;
};

/**
 * 修改已有样式层的一条绘制规则。输入复制并同步验证，null 移除显式规则并恢复预设默认，undefined 无效。getter 立即反映成功修改。正常渲染从缓存 MVT 异步准备受影响批次或符号候选，替换就绪前保留旧内容。隐藏图层保留修改，直至显示。保留源、不透明度及要素/全局状态。本方法不执行 GPU 工作。异步失败使用 errorEvent；tilesLoaded 表示当前视图的待处理工作，不表示成功。规则不变时不调度工作。
 * @param {string} styleLayerId Style 文档内的 ID，不是资源树 ID。
 * @param {string} name 此样式层类型支持的绘制属性。
 * @param {*} value 有限 JSON 字面量或表达式，null 移除规则。
 * @exception {DeveloperError} 图层、属性或数值无效，或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.setPaintProperty = function (
  styleLayerId,
  name,
  value,
) {
  StyleRuntime.setRule(this, styleLayerId, "paint", name, value);
};

/**
 * 获取显式、未求值绘制规则的独立副本。
 * @param {string} styleLayerId Style 文档内的 ID。
 * @param {string} name 支持的绘制属性。
 * @returns {*} JSON 规则；未显式设置时为 undefined，包含移除之后。
 * @exception {DeveloperError} 图层或属性无效，或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.getPaintProperty = function (
  styleLayerId,
  name,
) {
  return this._style._getRule(styleLayerId, "paint", name);
};

/**
 * 修改已有样式层的布局规则，包含 visibility。沿用 setPaintProperty 的验证、null 移除、立即 getter 与异步刷新语义。符号修改重新准备受影响候选及布局，保留可复用字形、精灵和文字整形资源。
 * @param {string} styleLayerId Style 文档内的 ID。
 * @param {string} name 此样式层类型支持的布局属性。
 * @param {*} value 有限 JSON 字面量或表达式，null 恢复默认。
 * @exception {DeveloperError} 图层、属性或数值无效，或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.setLayoutProperty = function (
  styleLayerId,
  name,
  value,
) {
  StyleRuntime.setRule(this, styleLayerId, "layout", name, value);
};

/**
 * 获取显式、未求值布局规则的独立副本。
 * @param {string} styleLayerId Style 文档内的 ID。
 * @param {string} name 支持的布局属性。
 * @returns {*} JSON 规则；未显式设置时为 undefined。
 * @exception {DeveloperError} 图层或属性无效，或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.getLayoutProperty = function (
  styleLayerId,
  name,
) {
  return this._style._getRule(styleLayerId, "layout", name);
};

/**
 * 修改非背景样式层的过滤器。null 移除过滤，undefined 无效。同步验证后，从缓存 MVT 异步刷新受影响批次和候选。getter 立即反映已接受过滤器，进行中的旧结果不能覆盖它。
 * @param {string} styleLayerId Style 文档内的 ID。
 * @param {Array|null} filter 支持的表达式或旧式过滤器，null 用于移除。
 * @exception {DeveloperError} 图层或过滤器无效，或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.setFilter = function (styleLayerId, filter) {
  StyleRuntime.setRule(this, styleLayerId, "filter", undefined, filter);
};

/**
 * 获取显式过滤器的独立副本。
 * @param {string} styleLayerId Style 文档中的非背景 ID。
 * @returns {Array|undefined} 过滤器，未设置时为 undefined。
 * @exception {DeveloperError} 图层无效或此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.getFilter = function (styleLayerId) {
  return this._style._getRule(styleLayerId, "filter");
};

/**
 * 返回已接受全部规则的独立完整 Style v8 JSON 快照，包含待处理修改，不等待 GPU 刷新。保留原始 name、metadata、source 和 resource 定义，省略临时要素/全局状态、Layer show/opacity 及源覆盖对象。
 * @returns {object} 可修改 JSON 快照，修改它不会改变此 Layer。
 * @exception {DeveloperError} 此对象已销毁。
 */
SceneGISVectorTileLayer.prototype.getStyle = function () {
  return this._style._getSnapshot();
};

/**
 * 跨瓦片与层级边界标识 MVT 要素。
 * @typedef {object} SceneGISVectorTileLayer.FeatureIdentifier
 * @property {string} source 样式源 ID。
 * @property {string} sourceLayer MVT 源图层名称。
 * @property {string|number} id 要素 ID，数值 ID 须为安全整数。
 */

/**
 * 将 JSON 属性合并到要素绘制状态，后续正常渲染生效，不重新请求 MVT。状态跨瓦片逐出保留，直至显式移除或图层销毁。source/sourceLayer/id 相同的要素共享状态。
 * @param {SceneGISVectorTileLayer.FeatureIdentifier} target 要素标识。
 * @param {object} state 有限 JSON 属性，输入会复制。
 * @exception {DeveloperError} 标识或 JSON 数据无效。
 */
SceneGISVectorTileLayer.prototype.setFeatureState = function (target, state) {
  this._states.set(target, state, false);
};

/**
 * 返回要素状态副本，没有状态时返回空对象。
 * @param {SceneGISVectorTileLayer.FeatureIdentifier} target 要素标识。
 * @returns {object} 独立 JSON 快照。
 * @exception {DeveloperError} 标识无效。
 */
SceneGISVectorTileLayer.prototype.getFeatureState = function (target) {
  return State.copy(this._states.get(target));
};

/**
 * 删除指定要素的一个状态属性或全部状态。
 * @param {SceneGISVectorTileLayer.FeatureIdentifier} target 要素标识。
 * @param {string} [key] 要移除的属性；省略则移除全部要素状态。
 * @exception {DeveloperError} 标识或键无效。
 */
SceneGISVectorTileLayer.prototype.removeFeatureState = function (target, key) {
  this._states.set(target, undefined, true, key);
};

/**
 * 设置图层级全局绘制属性，null 删除属性；表达式须自行提供默认值。
 * @param {string} key 属性名称。
 * @param {*} value 有限 JSON 值，null 用于移除属性。
 * @exception {DeveloperError} 键或 JSON 值无效。
 */
SceneGISVectorTileLayer.prototype.setGlobalStateProperty = function (
  key,
  value,
) {
  this._states.setGlobal(key, value);
};

/**
 * 返回全部图层级全局绘制状态的副本。
 * @returns {object} 独立 JSON 快照。
 */
SceneGISVectorTileLayer.prototype.getGlobalState = function () {
  return State.copy(this._states.global);
};

/**
 * 取消请求并销毁全部自有批次，借用的 Scene、World、style 和 source 仍存活。销毁后仅可调用 isDestroyed。
 * @returns {undefined}
 */
SceneGISVectorTileLayer.prototype.destroy = function () {
  if (this._surfaceRegistered) {
    const state = this._scene._globeTranslucencyState;
    state._sceneGISSurfaceOverlays.delete(this);
    if (state._sceneGISSurfaceOverlays.size === 0) {
      state._sceneGISSurfaceOverlays = undefined;
    }
  }
  this._workers.destroy();
  this._symbols?.destroy();
  this._patterns?.destroy();
  TileRenderer.reset(this);
  TileManager.destroy(this);
  this._terrain = undefined;
  this._groundRanges = undefined;
  this._selection = undefined;
  this._globeCoverCache = undefined;
  this._globeTerrainCache = undefined;
  this._globeTerrainEntries = undefined;
  this._states.sources.clear();
  this._states.global = State.empty;
  return destroyObject(this);
};

export default SceneGISVectorTileLayer;
