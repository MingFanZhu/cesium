import Cartesian3 from "../../Core/Cartesian3.js";
import DeveloperError from "../../Core/DeveloperError.js";
import PerspectiveFrustum from "../../Core/PerspectiveFrustum.js";
import PostProcessStage from "../../Scene/PostProcessStage.js";
import Observer from "./_private/_SceneGISObserverState.js";
import ProjectionTexture from "./_private/_SceneGISVideoTexture.js";
import observerShader from "../../Shaders/SceneGIS/Viewshed/SceneGISObserverVisibility.js";
import fragmentShader from "../../Shaders/SceneGIS/Viewshed/SceneGISVideoProjection.js";

function opacity(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new DeveloperError("opacity must be between zero and one.");
  }
  return value;
}

function feather(value) {
  if (!Number.isFinite(value) || value < 0 || value > 0.5) {
    throw new DeveloperError("feather must be between zero and 0.5.");
  }
  return value;
}

function boolean(value, name) {
  if (typeof value !== "boolean") {
    throw new DeveloperError(`${name} must be boolean.`);
  }
  return value;
}

function validateViewCamera(value) {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== "object") {
    throw new DeveloperError("viewCamera must be an object or undefined.");
  }
  const checkVec = (v, name) => {
    if (!v || ![v.x, v.y, v.z].every(Number.isFinite)) {
      throw new DeveloperError(
        `viewCamera.${name} must be a finite Cartesian3.`,
      );
    }
    return Cartesian3.clone(v);
  };
  const position = checkVec(value.position, "position");
  const direction = checkVec(value.direction, "direction");
  const up = checkVec(value.up, "up");
  if (
    Cartesian3.magnitudeSquared(direction) === 0 ||
    Cartesian3.magnitudeSquared(up) === 0
  ) {
    throw new DeveloperError("viewCamera direction and up must be nonzero.");
  }
  Cartesian3.normalize(direction, direction);
  Cartesian3.normalize(up, up);
  const right = Cartesian3.cross(direction, up, new Cartesian3());
  if (Cartesian3.magnitudeSquared(right) < 1e-12) {
    throw new DeveloperError(
      "viewCamera direction and up must not be parallel.",
    );
  }
  Cartesian3.normalize(right, right);
  Cartesian3.cross(right, direction, up);

  let fov;
  if (value.fov !== undefined) {
    if (!Number.isFinite(value.fov) || value.fov <= 0 || value.fov >= Math.PI) {
      throw new DeveloperError("viewCamera.fov must be in (0, PI).");
    }
    fov = value.fov;
  }
  return { position, direction, up, fov };
}

/**
 * 将借用的 SDR 视频或静态图片投射到观察者可见的不透明场景表面。加入所绑定 Scene 的 postProcessStages，由集合负责销毁。球面坐标为 ECEF，平面为当前 World 的米制 XYZ。源选择与深度捕获独立于显示相机及太阳阴影图；媒体或观察者覆盖缺失时保留原画面。
 *
 * 媒体等比例容纳于角度矩形内，不拉伸；留边区域保留场景颜色，媒体中的黑色仍是内容。合成位于曝光和色调映射之后，是显示覆盖而非物理投影灯。不透明深度定义接收者，透明面既不接收也不阻挡，因此覆盖可能绘制在不透明接收点像素前的透明物体之上。多个投影和分析的叠加遵循原生后处理顺序。
 *
 * 播放、音频、跳转、src 和 srcObject 均由调用方控制。此类不会暂停视频或停止流轨道。图片按原始尺寸直接上传，不经过 Canvas。要求 WebGL2 和 SCENE3D，视频源还需要帧回调支持。精度受有限深度分辨率与源 LOD 约束，此 API 为实验性。
 *
 * gaussianTargets 非空时，向指定的自有分段或分页高斯投射。高斯共享显示和投影相机的选级预算，以片元透明度阈值近似遮挡表面。媒体先与采集 RGB 混合，再参与场景曝光与显示变换，保留原透明度。每个目标最多同时接收四路投射，顺序与 postProcessStages 一致。不修改数据页、SH 或借用目标的所有权。
 *
 * @alias SceneGISVideoProjection
 * @extends PostProcessStage
 * @param {object} options 配置。
 * @param {Scene} options.scene 存活的 SCENE3D Scene。
 * @param {Globe|SceneGISWorld} options.world 挂载到 scene 的精确 World。
 * @param {HTMLVideoElement} [options.video] 借用且可由 WebGL 读取的 SDR 视频。与 image 二选一。
 * @param {HTMLImageElement} [options.image] 借用且可由 WebGL 读取的静态图片。与 video 二选一。
 * @param {Cartesian3} options.position 投影器位置，单位为 World 米。
 * @param {Cartesian3} options.direction 投影器前向方向。
 * @param {Cartesian3} options.up 投影器向上方向，不得与 direction 平行。
 * @param {number} [options.distance=1000] 最大径向距离，单位为米。
 * @param {number} [options.near=0.5] 近裁剪距离，单位为米。
 * @param {number} [options.horizontalAngle=Math.PI/2] 水平角，单位为弧度，范围 (0,PI)。
 * @param {number} [options.verticalAngle=Math.PI/3] 竖直角，单位为弧度，范围 (0,PI)。
 * @param {object} [options.distortion] 可选 Brown-Conrady 径向畸变系数，默认 `{ k1: 0, k2: 0 }`；视锥角仍表示理想针孔视角，内部观察深度视锥会自动扩边以覆盖桶形畸变边缘。
 * @param {number} [options.distortion.k1=0] 一阶径向畸变系数。
 * @param {number} [options.distortion.k2=0] 二阶径向畸变系数。
 * @param {number} [options.resolution=1024] 正方形观察者深度图尺寸。
 * @param {Array<Model|Cesium3DTileset|SceneGISS3MLayer|Primitive|SceneGISPlanarPrimitive>} [options.sources=[]] 借用 scene.primitives 中的显式遮挡物，不是接收者过滤器。
 * @param {Array<SceneGISGaussianSegmentedPrimitive|SceneGISGaussianPagedPrimitive>} [options.gaussianTargets=[]] 同一 Scene 任意层级集合中可混用的分段与分页高斯，同时作为高斯遮挡物。非空时切换为高斯接收路径。创建后不可更换列表。
 * @param {number} [options.gaussianAlphaThreshold=0.3] 高斯遮挡深度的单片元透明度阈值，范围 (0,1]；不是多粒子累积透明度。
 * @param {boolean} [options.terrain=true] 遮挡是否包含 World 地形。
 * @param {number} [options.depthBias=0.1] 米制深度比较容差。
 * @param {number} [options.opacity=1] 显示混合权重，范围 [0,1]。
 * @param {number} [options.feather=0] 媒体四边渐变羽化宽度（归一化 UV 比例），范围 [0,0.5]；0 表示不羽化。
 * @param {object} [options.viewCamera] 可选推荐查看视角配置，供 {@link SceneGISVideoProjection#flyTo} 使用；未设置时默认回退到投射相机自身视角。
 * @param {Cartesian3} options.viewCamera.position 查看相机世界位置，单位为 World 米。
 * @param {Cartesian3} options.viewCamera.direction 查看相机前向方向。
 * @param {Cartesian3} options.viewCamera.up 查看相机向上方向，不得与 direction 平行。
 * @param {number} [options.viewCamera.fov] 查看相机视角（弧度，范围 (0,PI)，赋给透视主相机 PerspectiveFrustum.fov）。
 * @param {boolean} [options.flipY=false] 附加的媒体竖直翻转。
 * @param {boolean} [options.enabled=true] 选择、捕获并投影。
 * @param {boolean} [options.showFrustum=false] 独立显示范围轮廓。
 * @param {string} [options.name] 唯一后处理阶段名称。
 * @exception {DeveloperError} 几何、媒体能力或 Scene/World 绑定无效。
 * @example
 * const projection = scene.postProcessStages.add(new Cesium.SceneGISVideoProjection({
 *   scene, world: scene.world, video, position, direction, up,
 *   sources: [tileset], distance: 2000, showFrustum: true,
 * }));
 * projection.opacity = 0.8;
 * // Removing releases GPU resources, but leaves the borrowed video playing.
 * scene.postProcessStages.remove(projection);
 */
class SceneGISVideoProjection extends PostProcessStage {
  constructor(options = {}) {
    if ((options.video === undefined) === (options.image === undefined)) {
      throw new DeveloperError("Provide exactly one of video or image.");
    }
    const state = Observer.create(options);
    state.gaussianTargets = Observer.validateGaussianTargets(
      state.scene,
      options.gaussianTargets ?? [],
    );
    const threshold = options.gaussianAlphaThreshold ?? 0.3;
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
      throw new DeveloperError("gaussianAlphaThreshold must be in (0, 1].");
    }
    state.gaussianAlphaThreshold = threshold;
    state.opacity = opacity(options.opacity ?? 1);
    state.feather = feather(options.feather ?? 0);
    state.viewCamera = validateViewCamera(options.viewCamera);
    state.flipY = boolean(options.flipY ?? false, "flipY");
    // Create the media owner after the native constructor accepts its options.
    super({
      name: options.name,
      fragmentShader: observerShader + fragmentShader,
      uniforms: {
        ...Observer.uniforms(state),
        u_video: () =>
          state.media.texture ?? state.scene.context.defaultTexture,
        u_videoReady: () => state.media.ready,
        u_videoAspect: () => {
          const texture = state.media.texture;
          return texture ? texture.width / texture.height : 1;
        },
        u_frustumAspect: () => state.nominalTanHalf.x / state.nominalTanHalf.y,
        u_distortion: () => state.distortion,
        u_captureTanHalf: () => state.captureTanHalf,
        u_nominalTanHalf: () => state.nominalTanHalf,
        u_opacity: () => state.opacity,
        u_feather: () => state.feather,
        u_flipY: () => state.flipY,
        u_gaussianOnly: () => state.gaussianTargets.length > 0,
      },
    });
    state.media = new ProjectionTexture(state.scene, options, state.errorEvent);
    state.savedCameraState = undefined;
    this._observer = state;
    this.enabled = options.enabled ?? true;
    (state.scene._sceneGISObservers ??= new Set()).add(this);
  }

  /**
   *  精确所属 Scene。
   * @type {Scene}
   * @readonly
   */
  get scene() {
    return this._observer.scene;
  }

  /**
   * 借用的自有高斯目标列表，只读；非空表示高斯专用接收路径。
   * @type {Array<SceneGISGaussianSegmentedPrimitive|SceneGISGaussianPagedPrimitive>}
   * @readonly
   */
  get gaussianTargets() {
    return this._observer.gaussianTargets;
  }

  /**
   * 高斯遮挡的单片元透明度阈值，范围 (0,1]，不改变显示透明度。
   * @type {number}
   * @readonly
   */
  get gaussianAlphaThreshold() {
    return this._observer.gaussianAlphaThreshold;
  }

  /**
   * 是否启用投射。修改会请求重绘；禁用立即停止视频帧通知，但不暂停借用视频。
   * @type {boolean}
   * @default true
   */
  get enabled() {
    return this._videoEnabled;
  }
  set enabled(value) {
    this._videoEnabled = boolean(value, "enabled");
    // The base PostProcessStage constructor assigns enabled before the observer exists.
    const state = this._observer;
    if (state) {
      if (!value) {
        state.media.setActive(false);
      }
      state.analysisReady = false;
      state.scene.requestRender();
    }
  }

  /**
   *  精确绑定的 World。
   * @type {Globe|SceneGISWorld}
   * @readonly
   */
  get world() {
    return this._observer.world;
  }

  /**
   *  当前借用的视频。使用图片时为 undefined。赋值会切换到指定视频，不停止旧视频播放。
   *
   * @type {HTMLVideoElement|undefined}
   */
  get video() {
    return this._observer.media.video;
  }
  set video(value) {
    if (value === undefined || value !== this.video) {
      this._observer.media.setVideo(value);
      this.scene.requestRender();
    }
  }

  /**
   * 当前借用的静态图片。使用视频时为 undefined。赋值会切换到指定图片，原有视频继续由调用方控制。
   * @type {HTMLImageElement|undefined}
   */
  get image() {
    return this._observer.media.image;
  }
  set image(value) {
    if (value === undefined || value !== this.image) {
      this._observer.media.setImage(value);
      this.scene.requestRender();
    }
  }

  /**
   *  显示混合权重。
   * @type {number}
   * @default 1
   */
  get opacity() {
    return this._observer.opacity;
  }
  set opacity(value) {
    this._observer.opacity = opacity(value);
    this.scene.requestRender();
  }

  /**
   * 媒体四边渐变羽化宽度（归一化 UV 比例），范围 [0,0.5]。
   * @type {number}
   * @default 0
   */
  get feather() {
    return this._observer.feather;
  }
  set feather(value) {
    this._observer.feather = feather(value);
    this.scene.requestRender();
  }

  /**
   * 推荐查看相机配置，供 {@link SceneGISVideoProjection#flyTo} 使用；未配置时为 undefined。
   * @type {object|undefined}
   */
  get viewCamera() {
    const vc = this._observer.viewCamera;
    if (!vc) {
      return undefined;
    }
    return {
      position: Cartesian3.clone(vc.position),
      direction: Cartesian3.clone(vc.direction),
      up: Cartesian3.clone(vc.up),
      ...(vc.fov !== undefined ? { fov: vc.fov } : {}),
    };
  }
  set viewCamera(value) {
    this._observer.viewCamera = validateViewCamera(value);
  }

  /**
   *  附加的媒体竖直翻转。
   * @type {boolean}
   * @default false
   */
  get flipY() {
    return this._observer.flipY;
  }
  set flipY(value) {
    this._observer.flipY = boolean(value, "flipY");
    this.scene.requestRender();
  }

  /**
   * Brown-Conrady 径向畸变系数 `{ k1, k2 }`。赋值会重新计算观察深度视锥并请求重绘。
   * @type {{ k1: number, k2: number }}
   */
  get distortion() {
    return {
      k1: this._observer.distortion.x,
      k2: this._observer.distortion.y,
    };
  }
  set distortion(value) {
    Observer.setDistortion(this._observer, value);
  }

  /**
   *  显示经深度测试的黄色观察者轮廓，独立于 enabled。
   *
   * @type {boolean}
   * @default false
   */
  get showFrustum() {
    return this._observer.showFrustum;
  }
  set showFrustum(value) {
    this._observer.showFrustum = boolean(value, "showFrustum");
    this.scene.requestRender();
  }

  /**
   *  当前渲染的完整观察者覆盖。
   * @type {boolean}
   * @readonly
   */
  get analysisReady() {
    return this.enabled && this._observer.analysisReady;
  }

  /**
   *  当前视频是否已上传有效帧。使用图片时为 false。
   * @type {boolean}
   * @readonly
   */
  get videoReady() {
    return this.video !== undefined && this._observer.media.ready;
  }

  /**
   * 当前静态图片是否已上传。使用视频时为 false。
   * @type {boolean}
   * @readonly
   */
  get imageReady() {
    return this.image !== undefined && this._observer.media.ready;
  }

  /**
   *  媒体与观察者覆盖是否均已就绪。
   * @type {boolean}
   * @readonly
   */
  get projectionReady() {
    return this.analysisReady && this._observer.media.ready;
  }

  /**
   *  状态为 disabled、error、loading-video、loading-image、loading-coverage 或 ready。
   *
   * @type {string}
   * @readonly
   */
  get status() {
    if (!this.enabled) {
      return "disabled";
    }
    if (this.error) {
      return "error";
    }
    if (!this._observer.media.ready) {
      return this.image ? "loading-image" : "loading-video";
    }
    return this.analysisReady ? "ready" : "loading-coverage";
  }

  /**
   *  最近媒体或覆盖失败。
   * @type {Error|undefined}
   * @readonly
   */
  get error() {
    return this._observer.media.error ?? this._observer.error;
  }

  /**
   *  媒体上传或观察者捕获错误时触发。
   * @type {Event}
   * @readonly
   */
  get errorEvent() {
    return this._observer.errorEvent;
  }

  /**
   *  捕获绘制次数与 CPU 时间，以及分视频和图片统计的累计上传次数、RGBA 字节数和最近上传 CPU 时间。时间不测量 GPU 完成耗时。
   * @type {object}
   * @readonly
   */
  get statistics() {
    const { videoStatistics, imageStatistics } = this._observer.media;
    return {
      ...this._observer.statistics,
      videoUploads: videoStatistics.uploads,
      videoUploadBytes: videoStatistics.bytes,
      videoUploadMilliseconds: videoStatistics.milliseconds,
      imageUploads: imageStatistics.uploads,
      imageUploadBytes: imageStatistics.bytes,
      imageUploadMilliseconds: imageStatistics.milliseconds,
    };
  }

  /**
   *  原子修改投影器，省略的标量保留原值。
   * @param {object} options 观察者配置。
   * @param {Cartesian3} options.position 世界位置。
   * @param {Cartesian3} options.direction 前向方向。
   * @param {Cartesian3} options.up 向上方向。
   * @param {number} [options.distance] 最大径向距离，单位为米。
   * @param {number} [options.near] 近裁剪距离，单位为米。
   * @param {number} [options.horizontalAngle] 水平角，单位为弧度。
   * @param {number} [options.verticalAngle] 竖直角，单位为弧度。
   * @param {object} [options.distortion] 可选 Brown-Conrady 径向畸变系数 `{ k1, k2 }`。
   */
  setView(options) {
    Observer.setView(this._observer, options);
  }

  /**
   * 是否已记录进入 {@link SceneGISVideoProjection#flyTo} 前的主相机状态（位置、朝向与视场角），可供 {@link SceneGISVideoProjection#restoreView} 还原。
   * @type {boolean}
   * @readonly
   */
  get hasSavedView() {
    return this._observer.savedCameraState !== undefined;
  }

  /**
   * 将当前 Scene 主相机切换到本投射的推荐查看视角；若未设置 `viewCamera`，则直接切到投射相机自身位置、朝向与视角。
   * 首次进入时会自动记录当前主相机的位置、朝向与视场角，可通过 {@link SceneGISVideoProjection#restoreView} 一键还原。
   * @param {object} [options] 飞行选项。
   * @param {number} [options.duration=1.2] 飞行时长（秒）；设为 0 时立即瞬切。
   * @param {Function} [options.complete] 到达目标视角后的回调。
   * @param {Function} [options.cancel] 飞行被取消时的回调。
   * @param {Function} [options.easingFunction] 飞行缓动函数。
   * @exception {DeveloperError} duration 无效。
   */
  flyTo(options = {}) {
    const state = this._observer;
    const duration = options.duration ?? 1.2;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new DeveloperError(
        "duration must be a finite non-negative number.",
      );
    }
    const scene = state.scene;
    const camera = scene.camera;
    const vc = state.viewCamera;

    if (state.savedCameraState === undefined) {
      state.savedCameraState = {
        position: Cartesian3.clone(camera.positionWC),
        direction: Cartesian3.clone(camera.directionWC),
        up: Cartesian3.clone(camera.upWC),
        fov:
          camera.frustum instanceof PerspectiveFrustum
            ? camera.frustum.fov
            : undefined,
      };
    }

    const destination = vc
      ? Cartesian3.clone(vc.position)
      : Cartesian3.clone(state.camera.positionWC);
    const direction = vc
      ? Cartesian3.clone(vc.direction)
      : Cartesian3.clone(state.camera.directionWC);
    const up = vc
      ? Cartesian3.clone(vc.up)
      : Cartesian3.clone(state.camera.upWC);

    if (camera.frustum instanceof PerspectiveFrustum) {
      if (vc) {
        if (vc.fov !== undefined) {
          camera.frustum.fov = vc.fov;
        }
      } else {
        const aspect = camera.frustum.aspectRatio ?? 1;
        camera.frustum.fov = aspect >= 1 ? state.horizontal : state.vertical;
      }
    }

    if (duration === 0) {
      camera.setView({
        destination,
        orientation: { direction, up },
      });
      scene.requestRender();
      options.complete?.();
      return;
    }

    camera.flyTo({
      destination,
      orientation: { direction, up },
      duration,
      complete: options.complete,
      cancel: options.cancel,
      easingFunction: options.easingFunction,
    });
  }

  /**
   * 还原调用 {@link SceneGISVideoProjection#flyTo} 前保存的主相机位置、朝向与视场角，并清空已保存状态。
   * 若尚未调用过 `flyTo` 或已还原过，则不执行任何操作并返回 `false`。
   * @param {object} [options] 还原选项。
   * @param {number} [options.duration=1.2] 飞行时长（秒）；设为 0 时立即瞬切。
   * @param {boolean} [options.restorePose=true] 是否还原相机位置与朝向；设为 `false` 时仅就地还原视场角（FOV）。
   * @param {boolean} [options.restoreFov=true] 是否还原主相机透视视场角（FOV）。
   * @param {Function} [options.complete] 还原完成后的回调。
   * @param {Function} [options.cancel] 飞行被取消时的回调。
   * @param {Function} [options.easingFunction] 飞行缓动函数。
   * @returns {boolean} 是否存在可还原的原始相机状态并已执行还原。
   * @exception {DeveloperError} duration 无效。
   */
  restoreView(options = {}) {
    const state = this._observer;
    const duration = options.duration ?? 1.2;
    if (!Number.isFinite(duration) || duration < 0) {
      throw new DeveloperError(
        "duration must be a finite non-negative number.",
      );
    }
    const restorePose = options.restorePose ?? true;
    const restoreFov = options.restoreFov ?? true;
    const saved = state.savedCameraState;
    if (!saved) {
      return false;
    }
    state.savedCameraState = undefined;

    const scene = state.scene;
    const camera = scene.camera;
    if (
      restoreFov &&
      saved.fov !== undefined &&
      camera.frustum instanceof PerspectiveFrustum
    ) {
      camera.frustum.fov = saved.fov;
    }

    if (!restorePose) {
      scene.requestRender();
      options.complete?.();
      return true;
    }

    if (duration === 0) {
      camera.setView({
        destination: Cartesian3.clone(saved.position),
        orientation: {
          direction: Cartesian3.clone(saved.direction),
          up: Cartesian3.clone(saved.up),
        },
      });
      scene.requestRender();
      options.complete?.();
      return true;
    }

    camera.flyTo({
      destination: Cartesian3.clone(saved.position),
      orientation: {
        direction: Cartesian3.clone(saved.direction),
        up: Cartesian3.clone(saved.up),
      },
      duration,
      complete: options.complete,
      cancel: options.cancel,
      easingFunction: options.easingFunction,
    });
    return true;
  }

  /** @private
   */
  update(context, useLogDepth) {
    const state = this._observer;
    if (context !== state.scene.context || state.world !== state.scene.world) {
      throw new DeveloperError(
        "VideoProjection requires its original Scene and World.",
      );
    }
    state.media.setActive(this.enabled);
    state.media.update(context);
    super.update(context, useLogDepth);
  }

  /**
   *  释放自有纹理和监听。借用的视频、轨道、图片和遮挡源由调用方管理。
   * @returns {undefined}
   */
  destroy() {
    this._observer.savedCameraState = undefined;
    this.scene.requestRender();
    this._observer.media.destroy();
    Observer.destroy(this);
    return super.destroy();
  }
}

export default SceneGISVideoProjection;
