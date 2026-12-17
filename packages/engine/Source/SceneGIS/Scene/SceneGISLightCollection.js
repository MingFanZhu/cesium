import Color from "../../Core/Color.js";
import destroyObject from "../../Core/destroyObject.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Frozen from "../../Core/Frozen.js";
import BlendOption from "../../Scene/BlendOption.js";
import PointPrimitiveCollection from "../../Scene/PointPrimitiveCollection.js";
import SceneMode from "../../Scene/SceneMode.js";
import LightTiles from "./_private/_SceneGISLightTiles.js";
import SceneGISPointLight from "./SceneGISPointLight.js";
import SceneGISRectAreaLight from "./SceneGISRectAreaLight.js";
import SceneGISStripLight from "./SceneGISStripLight.js";
import createStripEmitter from "./_private/_SceneGISStripEmitter.js";

/**
 * 绑定到单个 WebGL2 Scene 的分块局部光源集合，在 Scene.light 之外登记点光、聚光、面光和灯带，根据当前视角选择直接照明，不替换日月光源或其阴影。SCENE3D 下的受光 PBR 模型/3D Tiles、Phong 图元和球面/平面受光地形可接收；不改变 unlit 材质或自定义光照着色器。局部光不投影、不照亮参与介质，也不提供 GI；原生自发光材质与泛光独立。
 *
 * 集合归 Scene 所有，在 Context 前销毁；显式提前 destroy 会解除绑定。光源描述对象仅借用，不会被销毁。集合拥有共享 GPU 光源表，并为每条灯带管理一个自发光灯体。
 *
 * @alias SceneGISLightCollection
 * @constructor
 * @param {object} options 包含以下属性的对象。
 * @param {Scene} options.scene 要附加的 Scene，仅允许一个存活集合。
 * @param {boolean} [options.show=true] 局部光是否参与受光。
 * @param {number} [options.maximumLightsPerView=256] 单个视角的照明预算，0 至 1024 的整数，灯带以入选光段计。
 * @param {number} [options.fallbackEmitterPixelSize=2] 普通光源退出直接照明后自动显示的光点直径，0 关闭自动光点。
 * @param {number} [options.minimumLightSize=4] 可见照明影响投影的最小像素尺度，0 关闭像素筛选。
 * @param {number} [options.maximumLightingDistance=Infinity] 相机到光照影响范围的最大距离，单位为米；默认无限远。
 * @exception {DeveloperError} 要求存活的 SCENE3D Scene，且未附加其他光源集合。
 * @example
 * const lights = new Cesium.SceneGISLightCollection({ scene: viewer.scene });
 * lights.add(new Cesium.SceneGISPointLight({
 *   position: Cesium.Cartesian3.fromDegrees(-75.6, 40.0, 10),
 *   color: new Cesium.Color(1.0, 0.65, 0.3), intensity: 500, range: 40
 * }));
 */
function SceneGISLightCollection(options = Frozen.EMPTY_OBJECT) {
  const scene = options.scene;
  if (
    !scene ||
    typeof scene.isDestroyed !== "function" ||
    scene.isDestroyed() ||
    scene.mode !== SceneMode.SCENE3D ||
    scene._sceneGISLights
  ) {
    throw new DeveloperError(
      "A live SCENE3D Scene with no light collection is required.",
    );
  }
  this._scene = scene;
  // Set iteration preserves registration order. Materialize indexed access
  // only when needed, and share it between get() and view preparation.
  this._orderedLights = undefined;
  this._inputs = undefined;
  this._emitters = new Map();
  this._members = new Set();
  this._pointEmitters = new Map();
  this._pointBatch = undefined;
  this._markerColor = new Color();
  this._pointFrame = 0;
  /**
   * 普通光源退为自发光时的默认光点直径，单位为像素。0 关闭自动光点；可由单灯 emitterPixelSize 覆盖。
   * @type {number}
   * @default 2
   */
  this.fallbackEmitterPixelSize = options.fallbackEmitterPixelSize ?? 2;
  /**
   * 单视角照明项预算，允许 0 到 1024。0 时只显示可见灯体。
   * @type {number}
   * @default 256
   */
  this.maximumLightsPerView =
    options.maximumLightsPerView ?? LightTiles.defaultCapacity;
  /**
   * 可见影响区域面积平方根的像素阈值，在一至两倍阈值间平滑增加照明。0 关闭此筛选。
   * @type {number}
   * @default 4
   */
  this.minimumLightSize = options.minimumLightSize ?? 4;
  /**
   * 相机到光源影响范围的最远照明距离，单位为米，最后的十分之一平滑衰减。
   * @type {number}
   * @default Infinity
   */
  this.maximumLightingDistance = options.maximumLightingDistance ?? Infinity;
  this._validateBudget();
  this._state = undefined;
  // Private street diagnostic: compare candidates with the complete GPU light table.
  this._tiled = true;
  /**
   * 局部光是否参与受光；按需渲染模式修改后须请求一帧。
   * @type {boolean}
   * @default true
   */
  this.show = options.show ?? true;
  if (typeof this.show !== "boolean") {
    throw new DeveloperError("show must be a boolean.");
  }
  scene._sceneGISLights = this;
  scene.requestRender();
}

/**
 *  兼容旧版的默认视角预算。场景登记数量按应用内存决定。
 * @type {number}
 * @readonly
 */
SceneGISLightCollection.MAXIMUM_LIGHTS = LightTiles.defaultCapacity;
SceneGISLightCollection.prototype._validateBudget = function () {
  if (
    !Number.isFinite(this.fallbackEmitterPixelSize) ||
    this.fallbackEmitterPixelSize < 0
  ) {
    throw new DeveloperError(
      "fallbackEmitterPixelSize must be finite and nonnegative.",
    );
  }
  const budget = this.maximumLightsPerView;
  if (
    !Number.isInteger(budget) ||
    budget < 0 ||
    budget > LightTiles.maximumLights
  ) {
    throw new DeveloperError(
      "maximumLightsPerView must be an integer in [0, 1024].",
    );
  }
  if (
    !Number.isFinite(this.minimumLightSize) ||
    this.minimumLightSize < 0 ||
    !(this.maximumLightingDistance > 0) ||
    typeof this.maximumLightingDistance !== "number"
  ) {
    throw new DeveloperError(
      "minimumLightSize must be finite and nonnegative; maximumLightingDistance must be positive.",
    );
  }
};

Object.defineProperties(SceneGISLightCollection.prototype, {
  /**
   * 借用的光源描述对象数量。
   * @memberof SceneGISLightCollection.prototype
   * @type {number}
   * @readonly
   */
  length: {
    get() {
      return this._members.size;
    },
  },
  /**
   * 主相机最近一次准备的实际照明项数。每个入选灯段占一项。
   * @memberof SceneGISLightCollection.prototype
   * @type {number}
   * @readonly
   */
  activeLightCount: {
    get() {
      return this._state?.mainCount ?? 0;
    },
  },
});

/**
 * 添加描述对象；重复添加同一实例时直接返回，不重复保存。
 * @param {SceneGISPointLight|SceneGISSpotLight|SceneGISRectAreaLight|SceneGISStripLight} light 要借用的光源。
 * @returns {SceneGISPointLight|SceneGISSpotLight|SceneGISRectAreaLight|SceneGISStripLight} 传入的光源。
 * @exception {DeveloperError} 传入对象须为集合支持的光源类型。
 */
SceneGISLightCollection.prototype.add = function (light) {
  if (
    !(light instanceof SceneGISPointLight) &&
    !(light instanceof SceneGISRectAreaLight) &&
    !(light instanceof SceneGISStripLight)
  ) {
    throw new DeveloperError(
      "light must be a SceneGIS point, spot, rectangle or strip light.",
    );
  }
  if (this.contains(light)) {
    return light;
  }
  if (light instanceof SceneGISStripLight && light.showEmitter) {
    this._updateStripEmitter(light);
  }
  this._members.add(light);
  this._orderedLights?.push(light);
  this._scene.requestRender();
  return light;
};

/**
 *  @param {SceneGISPointLight|SceneGISSpotLight|SceneGISRectAreaLight|SceneGISStripLight} light 要移除的光源。
 * @returns {boolean} 是否已移除。
 */
SceneGISLightCollection.prototype.remove = function (light) {
  if (!this._members.delete(light)) {
    return false;
  }
  this._orderedLights = undefined;
  this._inputs = undefined;
  removePointEmitter(this, light);
  removeEmitter(this, light);
  this._scene.requestRender();
  return true;
};
/**
 *  移除全部借用光源，不销毁它们。
 */
SceneGISLightCollection.prototype.removeAll = function () {
  for (const light of this._emitters.keys()) {
    removeEmitter(this, light);
  }
  this._members.clear();
  this._pointEmitters.clear();
  if (this._pointBatch) {
    removePrimitive(this, this._pointBatch);
    this._pointBatch = undefined;
  }
  this._orderedLights = undefined;
  this._inputs = undefined;
  this._scene.requestRender();
};

function removePrimitive(collection, primitive) {
  collection._scene.primitives?.remove(primitive);
  if (!primitive.isDestroyed()) {
    primitive.destroy();
  }
}

// Automatic light markers have no feature identity and must leave GIS picking to the scene.
class EmitterPoints extends PointPrimitiveCollection {
  update(frameState) {
    if (frameState.passes.render && !frameState.passes.pick) {
      super.update(frameState);
    }
  }
}

function removePointEmitter(collection, light) {
  const point = collection._pointEmitters.get(light);
  if (!point) {
    return;
  }
  collection._pointBatch.remove(point.primitive);
  collection._pointEmitters.delete(light);
  if (!collection._pointEmitters.size) {
    removePrimitive(collection, collection._pointBatch);
    collection._pointBatch = undefined;
  }
}

SceneGISLightCollection.prototype._updatePointEmitter = function (
  light,
  size,
  alpha,
) {
  let entry = this._pointEmitters.get(light);
  if (!entry) {
    this._pointBatch ??= this._scene.primitives.add(
      new EmitterPoints({ blendOption: BlendOption.TRANSLUCENT }),
    );
    entry = { primitive: this._pointBatch.add(), frame: 0 };
    this._pointEmitters.set(light, entry);
  }
  entry.frame = this._pointFrame;
  const point = entry.primitive;
  point.position = light.position;
  point.pixelSize = size;
  const color = light.color;
  const scale = Math.max(1, color.red, color.green, color.blue);
  const marker = this._markerColor;
  marker.red = color.red / scale;
  marker.green = color.green / scale;
  marker.blue = color.blue / scale;
  marker.alpha = alpha;
  point.color = marker;
};

SceneGISLightCollection.prototype._finishPointEmitters = function (selection) {
  for (const light of selection.emitterCandidates) {
    const alpha = 1 - (selection.mainWeights.get(light) ?? 0);
    if (alpha > 0) {
      this._updatePointEmitter(light, this.fallbackEmitterPixelSize, alpha);
    }
  }
  for (const [light, entry] of this._pointEmitters) {
    if (entry.frame !== this._pointFrame) {
      removePointEmitter(this, light);
    }
  }
};

SceneGISLightCollection.prototype._updateStripEmitter = function (strip) {
  let emitter = this._emitters.get(strip);
  if (!emitter) {
    if (!strip.showEmitter) {
      return;
    }
    emitter = this._scene.primitives.add(createStripEmitter(strip));
    this._emitters.set(strip, emitter);
  }
  emitter.show = strip.showEmitter;
  const radiance = emitter.appearance.material.uniforms.radiance;
  radiance.x = strip.color.red * strip.emissiveIntensity;
  radiance.y = strip.color.green * strip.emissiveIntensity;
  radiance.z = strip.color.blue * strip.emissiveIntensity;
};

function removeEmitter(collection, light) {
  const emitter = collection._emitters.get(light);
  if (emitter) {
    removePrimitive(collection, emitter);
    collection._emitters.delete(light);
  }
}
/**
 *  @param {SceneGISPointLight|SceneGISSpotLight|SceneGISRectAreaLight|SceneGISStripLight} light 要查找的光源。
 * @returns {boolean} 集合是否包含此光源。
 */
SceneGISLightCollection.prototype.contains = function (light) {
  return this._members.has(light);
};
/**
 *  @param {number} index [0,length) 内的整数。
 * @returns {SceneGISPointLight|SceneGISSpotLight|SceneGISRectAreaLight|SceneGISStripLight} 指定索引处的光源。
 */
SceneGISLightCollection.prototype.get = function (index) {
  if (!Number.isInteger(index) || index < 0 || index >= this.length) {
    throw new DeveloperError("index must be an integer in [0, length).");
  }
  return this._getLights()[index];
};

/** @private */
SceneGISLightCollection.prototype._getLights = function () {
  this._orderedLights ??= Array.from(this._members);
  return this._orderedLights;
};
/**
 *  @returns {boolean} 集合是否已销毁。
 */
SceneGISLightCollection.prototype.isDestroyed = function () {
  return false;
};
/**
 *  解绑集合并释放 CPU 引用与 GPU 表，光源描述对象仍可使用。
 * @returns {undefined}
 */
SceneGISLightCollection.prototype.destroy = function () {
  this._state?.tiles?.destroy();
  this.removeAll();
  this._scene._sceneGISLights = undefined;
  this._scene = this._state = undefined;
  return destroyObject(this);
};

export default SceneGISLightCollection;
