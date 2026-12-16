import DeveloperError from "../../Core/DeveloperError.js";
import Scene from "../../Scene/Scene.js";
import composite from "../../Shaders/SceneGIS/Reflections/SceneGISSSRComposite.js";
import TextureUnitCapture from "../Renderer/_private/_SceneGISTextureUnitCapture.js";

const cacheKey = "sceneGISTextureUnitInspector";
const splitLighting =
  /^sceneGIS_lighting_(?:true|false)_(?:true|false)_(?:true|false)_(?:true|false)_true/;

function lightingRole(source, keyword) {
  if (source?.sources.includes(composite)) {
    return source.defines.includes("SCENEGIS_POINT_COLOR_CORRECTION")
      ? "pointColorCorrection"
      : "composite";
  }
  if (source?.defines.includes("SCENEGIS_DEFERRED_LIGHTING")) {
    if (keyword?.startsWith("sceneGIS_inverse_unclassified")) {
      return "inverse";
    }
    return splitLighting.test(keyword) ? "auxiliary" : "main";
  }
  return "unknown";
}

/**
 * @typedef {object} SceneGISTextureUnitInspector.Options
 * @property {Scene} scene 要诊断的存活场景。
 * @property {number} [maxRecords=256] 本轮保留的明细组上限，必须为正整数。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Limits
 * @property {number} vertex 顶点阶段设备上限。
 * @property {number} fragment 片元阶段设备上限。
 * @property {number} combined 顶点和片元阶段的设备组合上限。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Summary
 * @property {number} attemptedDraws 已记录结果的绘制尝试次数。
 * @property {number} returnedDraws 原生绘制正常返回的次数。
 * @property {number} failedDraws 原生绘制抛错的次数。
 * @property {number} unresolvedDraws 正常返回但阶段用量仍待确认的次数。
 * @property {number} omittedDraws 正常返回但因额度未进入明细的次数。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Usage
 * @property {number|null} vertex 已确认的顶点阶段纹理单元用量。
 * @property {number|null} fragment 已确认的片元阶段纹理单元用量。
 * @property {number|null} combined 已确认的组合用量。
 * @property {number|null} bindings 引擎实际分配的绑定位置数。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Sampler
 * @property {string} name 原始 uniform 名称。
 * @property {string} bindingName 原生反射中的绑定名称。
 * @property {string|null} type 识别到的 GLSL 采样器类型。
 * @property {"vertex"|"fragment"|"unknown"} stage 可确认的着色阶段。
 * @property {number} firstUnit 首个纹理单元位置。
 * @property {number} count 分配的位置数。采样器数组按元素计。
 * @property {boolean} automatic 是否为引擎自动 uniform。
 */

/**
 * 对应主光照、辅助 MRT、反色、合成、点云颜色修正和未识别的用途。
 * @typedef {"main"|"auxiliary"|"inverse"|"composite"|"pointColorCorrection"|"unknown"} SceneGISTextureUnitInspector.Role
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Record
 * @property {number|null} programId 本进程的程序标识。
 * @property {number|null} linkId 本轮的程序链接实例标识。
 * @property {number|null} pass 绘制所属 Pass 的数值标识。
 * @property {SceneGISTextureUnitInspector.Role} role 由实际程序证据识别的用途。
 * @property {number|null} firstFrame 首次提交的场景帧号。
 * @property {number|null} lastFrame 最近提交的场景帧号。帧号可以回绕。
 * @property {number} drawCount 该组正常返回的绘制次数。
 * @property {Readonly<SceneGISTextureUnitInspector.Usage>} usage 单次绘制的用量。
 * @property {ReadonlyArray<Readonly<SceneGISTextureUnitInspector.Sampler>>} samplers 原生活动绑定。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Peak
 * @property {number} value 单次提交的最高已确认用量。
 * @property {number} programId 达到该峰值的程序标识。
 * @property {number} linkId 达到该峰值的链接实例标识。
 * @property {number|null} pass 达到该峰值时的 Pass。
 * @property {SceneGISTextureUnitInspector.Role} role 达到该峰值的程序用途。
 * @property {number|null} frame 达到该峰值时的场景帧号。
 * @property {ReadonlyArray<string>} samplerNames 该提交的活动采样器名称。
 */

/**
 * 各项分别统计。存在待确认提交时，已知峰值可能只覆盖部分提交。
 * @typedef {object} SceneGISTextureUnitInspector.Peaks
 * @property {Readonly<SceneGISTextureUnitInspector.Peak>|null} vertex 顶点阶段峰值。
 * @property {Readonly<SceneGISTextureUnitInspector.Peak>|null} fragment 片元阶段峰值。
 * @property {Readonly<SceneGISTextureUnitInspector.Peak>|null} combined 组合用量峰值。
 * @property {Readonly<SceneGISTextureUnitInspector.Peak>|null} bindings 原生绑定位置数峰值。
 */

/**
 * @typedef {object} SceneGISTextureUnitInspector.Failure
 * @property {number|null} frame 抛错时的场景帧号。
 * @property {number|null} programId 出错绘制的程序标识。
 * @property {number|null} linkId 已确认的程序链接实例标识。
 * @property {number|null} pass 出错绘制的 Pass。
 * @property {SceneGISTextureUnitInspector.Role} role 出错绘制的用途。
 * @property {"linked"|"unconfirmed"} linkStatus 抛错时程序链接是否已得到确认。
 * @property {string|null} errorName 原错误名称。
 * @property {string|null} message 原错误的限长消息。
 * @property {ReadonlyArray<string>} candidateNames 可用的候选采样器名称。
 */

/**
 * 可 JSON 序列化的诊断快照。未知值为 null，已确认零用量为 0。
 * @typedef {object} SceneGISTextureUnitInspector.Report
 * @property {number} schemaVersion 报告协议版本，当前为 1。
 * @property {string|null} label 启动采集时传入的业务标签。
 * @property {Readonly<SceneGISTextureUnitInspector.Limits>} limits 设备上限。
 * @property {Readonly<SceneGISTextureUnitInspector.Summary>} summary 绘制结果汇总。
 * @property {Readonly<SceneGISTextureUnitInspector.Peaks>} peaks 各项独立的已知峰值。
 * @property {ReadonlyArray<Readonly<SceneGISTextureUnitInspector.Record>>} records 保留的正常返回明细。
 * @property {Readonly<SceneGISTextureUnitInspector.Failure>|null} lastFailure 最近一次绘制错误。
 */

/**
 * 按需采集场景渲染提交的纹理单元占用。实例初始关闭。每个渲染 Context 只允许一个存活实例。
 * 采集由业务代码手动启停，使用原生绘制已有的链接信息。调用方已取得的快照在工具或场景销毁后仍然有效。
 *
 * @alias SceneGISTextureUnitInspector
 * @constructor
 * @param {SceneGISTextureUnitInspector.Options} options 创建选项。
 * @exception {DeveloperError} 场景已销毁、Context 已有实例或明细上限无效。
 *
 * @example
 * const inspector = new Cesium.SceneGISTextureUnitInspector({ scene });
 * inspector.start("点云颜色修正");
 * // 业务提交需要诊断的帧后，结束本轮采集。
 * const report = inspector.stop();
 * inspector.destroy();
 */
class SceneGISTextureUnitInspector {
  #context;
  #maxRecords;
  #capture;
  #report;

  constructor(options) {
    const scene = options?.scene;
    const maxRecords =
      options?.maxRecords === undefined ? 256 : options.maxRecords;
    if (!(scene instanceof Scene) || scene.isDestroyed()) {
      throw new DeveloperError("options.scene must be a live Scene.");
    }
    if (!Number.isSafeInteger(maxRecords) || maxRecords < 1) {
      throw new DeveloperError(
        "options.maxRecords must be a positive integer.",
      );
    }

    const context = TextureUnitCapture.getContext(scene.context);
    if (context.cache[cacheKey]) {
      throw new DeveloperError(
        "This Context already has a texture unit inspector.",
      );
    }

    this.#context = context;
    this.#maxRecords = maxRecords;
    context.cache[cacheKey] = this;
  }

  /**
   * 当前是否正在采集。
   * @type {boolean}
   * @readonly
   */
  get active() {
    this.#checkAlive();
    return this.#capture !== undefined;
  }

  /**
   * 从下一次绘制提交开始采集新一轮。该操作不会主动请求绘制。
   * @param {string} [label] 随报告保存的业务标签。
   * @exception {DeveloperError} 已在采集、工具已销毁或标签类型无效。
   */
  start(label) {
    if (this.active) {
      throw new DeveloperError("Texture unit capture is already active.");
    }
    if (label !== undefined && typeof label !== "string") {
      throw new DeveloperError("label must be a string.");
    }
    this.#capture = new TextureUnitCapture(
      this.#context,
      label ?? null,
      this.#maxRecords,
      lightingRole,
    );
    this.#report = undefined;
  }

  /**
   * 读取当前诊断。采集期间返回独立快照，采集结束后复用最终快照。
   * @returns {Readonly<SceneGISTextureUnitInspector.Report>|undefined} 只读快照，首次启动前为 undefined。
   * @exception {DeveloperError} 工具已销毁。
   */
  getReport() {
    this.#checkAlive();
    return this.#capture?.getReport() ?? this.#report;
  }

  /**
   * 恢复普通绘制入口并结束本轮采集。重复调用复用本轮快照。
   * @returns {Readonly<SceneGISTextureUnitInspector.Report>|undefined} 本轮最终快照，首次启动前为 undefined。
   * @exception {DeveloperError} 工具已销毁。
   */
  stop() {
    this.#checkAlive();
    const capture = this.#capture;
    if (capture) {
      capture.stop();
      this.#capture = undefined;
      this.#report = capture.getReport();
    }
    return this.#report;
  }

  /**
   * 查询工具是否已显式销毁或随渲染 Context 销毁。
   * @returns {boolean} 已销毁时为 true。
   */
  isDestroyed() {
    return this.#context === undefined;
  }

  /**
   * 解除绘制关联并释放采集数据。销毁后仅可调用 isDestroyed()。
   * 调用方已取得的快照仍然有效。
   * @returns {undefined} 便于清除调用方持有的实例引用。
   * @exception {DeveloperError} 工具已销毁。
   */
  destroy() {
    this.#checkAlive();
    this.#capture?.stop();
    this.#capture = undefined;
    this.#report = undefined;
    delete this.#context.cache[cacheKey];
    this.#context = undefined;
    return undefined;
  }

  #checkAlive() {
    if (this.isDestroyed()) {
      throw new DeveloperError("This texture unit inspector was destroyed.");
    }
  }
}

export default SceneGISTextureUnitInspector;
