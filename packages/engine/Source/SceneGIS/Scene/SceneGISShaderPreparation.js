import DeveloperError from "../../Core/DeveloperError.js";
import Scene from "../../Scene/Scene.js";
import LightingPreparation from "./_private/_SceneGISLightingPreparation.js";

function hasOnlyOption(value, key) {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  return keys.length === 1 && keys[0] === key;
}

/**
 * 按指定目标准备当前主视图所需的着色程序。
 * @namespace SceneGISShaderPreparation
 */
const SceneGISShaderPreparation = {};

/**
 * 反射探针的目标选项。
 * @typedef {object} SceneGISShaderPreparation.ReflectionProbeOptions
 * @property {boolean} occlusion 是否让已发布探针衰减默认环境光。
 */

/**
 * 本次准备的设置快照。
 * @typedef {object} SceneGISShaderPreparation.Options
 * @property {SceneGISShaderPreparation.ReflectionProbeOptions} reflectionProbes 反射探针选项。
 */

/**
 * 分别表示正在准备、目标已就绪、设备不支持、请求已结束和准备失败。
 * @typedef {"pending"|"ready"|"unsupported"|"released"|"failed"} SceneGISShaderPreparation.Status
 */

/**
 * 一次显式准备请求。正式绘制接手后自动归还准备引用。
 * @typedef {object} SceneGISShaderPreparation.Request
 * @property {SceneGISShaderPreparation.Status} status 当前状态。
 * @property {Error|undefined} error 准备失败时的原始异常。
 * @property {Promise<void>} readyPromise 成功、不支持或释放时正常结束。准备失败时以原始异常拒绝。
 * @property {function():void} release 停止准备并归还引用。可重复调用。
 */

/**
 * 预先准备指定探针遮蔽状态在当前可见主视图需要的延迟光照和相关点云颜色校正程序。
 * 准备依赖场景正常渲染。等待结束后先检查 status，就绪时由调用方自行设置原属性。
 * 就绪范围限于当前视图的目标程序，后续出现的材质、前向渲染、捕获和其他绘制仍按各自时序准备。
 * 放弃切换时可释放请求。直接设置现有属性仍立即生效。
 *
 * @param {Scene} scene 存活的场景。
 * @param {SceneGISShaderPreparation.Options} options 要提前准备的目标设置。按值读取布尔选项。
 * @returns {Readonly<SceneGISShaderPreparation.Request>} 可等待和取消的只读请求。
 * @exception {DeveloperError} 场景无效、遮蔽目标缺失或非布尔值，或提供了未知选项。
 * @example
 * const request = Cesium.SceneGISShaderPreparation.prepare(scene, {
 *   reflectionProbes: { occlusion: false },
 * });
 * await request.readyPromise;
 * if (request.status === "ready") {
 *   probes.occlusion = false;
 * }
 */
SceneGISShaderPreparation.prepare = function (scene, options) {
  if (!(scene instanceof Scene) || scene.isDestroyed()) {
    throw new DeveloperError("scene must be a live Scene.");
  }
  if (!hasOnlyOption(options, "reflectionProbes")) {
    throw new DeveloperError("options must contain reflectionProbes.");
  }
  const probes = options.reflectionProbes;
  if (!hasOnlyOption(probes, "occlusion")) {
    throw new DeveloperError("reflectionProbes must contain occlusion.");
  }
  const occlusion = probes.occlusion;
  if (typeof occlusion !== "boolean") {
    throw new DeveloperError("reflectionProbes.occlusion must be a boolean.");
  }
  return LightingPreparation.requestOcclusion(
    scene._sceneGISDeferred,
    scene._sceneGISReflectionProbes,
    occlusion,
  ).publicRequest;
};

export default SceneGISShaderPreparation;
