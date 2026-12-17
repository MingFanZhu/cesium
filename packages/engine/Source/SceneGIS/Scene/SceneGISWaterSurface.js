import BoundingSphere from "../../Core/BoundingSphere.js";
import Cartesian2 from "../../Core/Cartesian2.js";
import Cartesian3 from "../../Core/Cartesian3.js";
import Color from "../../Core/Color.js";
import destroyObject from "../../Core/destroyObject.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Ellipsoid from "../../Core/Ellipsoid.js";
import JulianDate from "../../Core/JulianDate.js";
import Matrix3 from "../../Core/Matrix3.js";
import Matrix4 from "../../Core/Matrix4.js";
import PolygonHierarchy from "../../Core/PolygonHierarchy.js";
import RuntimeError from "../../Core/RuntimeError.js";
import SceneMode from "../../Scene/SceneMode.js";
import Globe from "../../Scene/Globe.js";
import Underwater from "./_private/_SceneGISUnderwater.js";
import WaterDomain from "./_private/_SceneGISWaterDomain.js";
import WaterFrame from "./_private/_SceneGISWaterFrame.js";
import WindWaves from "./SceneGISWindWaves.js";
import EllipsoidWaterMesh from "./_private/_SceneGISEllipsoidWaterMesh.js";
import SceneGISPlanarWorld from "./SceneGISPlanarWorld.js";
import RiverGeometry from "./_private/_SceneGISRiverGeometry.js";
import RiverWaves from "./_private/_SceneGISRiverWaves.js";
import WaterRenderer from "./_private/_SceneGISWaterRenderer.js";

function cloneHierarchy(hierarchy) {
  if (!hierarchy?.positions || hierarchy.positions.length < 3) {
    throw new DeveloperError(
      "polygonHierarchy requires at least three positions per ring.",
    );
  }
  const positions = hierarchy.positions.map((p) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.z !== 0) {
      throw new DeveloperError(
        "Water positions must be finite local XY meters with z = 0. Use modelMatrix for placement.",
      );
    }
    return Cartesian3.clone(p);
  });
  return new PolygonHierarchy(
    positions,
    (hierarchy.holes ?? []).map(cloneHierarchy),
  );
}

function number(value, name, minimum, maximum = Infinity) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new DeveloperError(
      `${name} must be finite in [${minimum}, ${maximum}].`,
    );
  }
}

const rotationScratch = new Matrix3();
const transposeScratch = new Matrix3();
const orthogonalScratch = new Matrix3();

function prepareGeometry(surface, options) {
  const { world, centerline } = options;
  if (
    world !== undefined &&
    (!(world instanceof Globe || world instanceof SceneGISPlanarWorld) ||
      world.isDestroyed())
  ) {
    throw new DeveloperError(
      "world must be a live Globe or SceneGISPlanarWorld.",
    );
  }
  const mode = world
    ? world instanceof Globe
      ? "ellipsoid"
      : "planar"
    : (options.geometryMode ?? "local");
  if (
    world &&
    options.geometryMode !== undefined &&
    options.geometryMode !== mode
  ) {
    throw new DeveloperError("geometryMode must match the supplied world.");
  }
  surface._world = world;
  surface._geometryMode = mode;
  if (centerline !== undefined && (!world || !centerline)) {
    throw new DeveloperError(
      "A centerline requires a live world and corridor geometry.",
    );
  }
  if (mode === "local") {
    surface._hierarchy = cloneHierarchy(options.polygonHierarchy);
    return;
  }
  if (mode !== "ellipsoid" && !(world instanceof SceneGISPlanarWorld)) {
    throw new DeveloperError(
      "Provide a planar world or use local or ellipsoid geometry.",
    );
  }
  let ellipsoid;
  if (mode === "ellipsoid") {
    ellipsoid = options.ellipsoid ?? world?.ellipsoid ?? Ellipsoid.WGS84;
    if (
      !(ellipsoid instanceof Ellipsoid) ||
      ellipsoid.minimumRadius <= 0 ||
      (world && !Cartesian3.equals(ellipsoid.radii, world.ellipsoid.radii))
    ) {
      throw new DeveloperError(
        "Water requires a matching ellipsoid with positive radii.",
      );
    }
    ellipsoid = Ellipsoid.clone(ellipsoid);
  } else if (options.ellipsoid !== undefined) {
    throw new DeveloperError("Planar water does not use an ellipsoid.");
  }
  const { height = 0, perPositionHeight = false } = options;
  if (!Number.isFinite(height) || typeof perPositionHeight !== "boolean") {
    throw new DeveloperError("Invalid water height or perPositionHeight.");
  }
  let domain;
  if (centerline) {
    if (
      options.height !== undefined ||
      options.perPositionHeight !== undefined
    ) {
      throw new DeveloperError(
        "Centerline positions define the water profile.",
      );
    }
    domain = new RiverGeometry(
      {
        positions: centerline.positions,
        widths: centerline.widths,
        speeds: centerline.speeds,
        polygonHierarchy: options.polygonHierarchy,
      },
      ellipsoid,
    );
  }
  const mesh = new EllipsoidWaterMesh(
    options.polygonHierarchy,
    ellipsoid,
    height,
    perPositionHeight,
    surface._meshSpacing,
    domain,
  );
  surface._gridMesh = mesh;
  surface._profileWater =
    mesh.river || mesh.root.maxHeight - mesh.root.minHeight > 1e-7;
}

function validate(surface) {
  if (surface._gridMesh?.river) {
    number(surface.currentSpeedScale, "currentSpeedScale", 0);
    number(surface.currentRippleAmplitude, "currentRippleAmplitude", 0);
    number(surface.currentRippleLength, "currentRippleLength", 0.01);
  }
  if (surface._gridMesh) {
    if (!Matrix4.equals(surface.modelMatrix, Matrix4.IDENTITY)) {
      throw new DeveloperError(
        "World-space water requires identity modelMatrix.",
      );
    }
    number(surface.maximumScreenSpaceError, "maximumScreenSpaceError", 0.1);
    number(surface.maximumTileCount, "maximumTileCount", 4, 4096);
    if (!Number.isInteger(surface.maximumTileCount)) {
      throw new DeveloperError("maximumTileCount must be an integer.");
    }
  }
  if (
    typeof surface.show !== "boolean" ||
    typeof surface.reflections !== "boolean"
  ) {
    throw new DeveloperError("show and reflections must be boolean.");
  }
  number(surface.roughness, "roughness", 0.02, 1);
  number(surface.waveAmplitude, "waveAmplitude", 0);
  number(surface.waveLength, "waveLength", 0.001);
  number(surface.flowSpeed, "flowSpeed", 0);
  number(surface.foamWidth, "foamWidth", 0);
  number(surface.foamIntensity, "foamIntensity", 0, 1);
  number(surface.underwaterDepth, "underwaterDepth", 0);
  number(surface.causticsIntensity, "causticsIntensity", 0, 2);
  if (surface._gridMesh && surface.underwaterDepth > 0) {
    const mesh = surface._gridMesh;
    if (
      mesh.ellipsoid &&
      surface.underwaterDepth >= mesh.radius + mesh.root.minHeight
    ) {
      throw new DeveloperError(
        "underwaterDepth must leave the curved bottom above the curvature center.",
      );
    }
  }
  number(surface.scatteringAnisotropy, "scatteringAnisotropy", -0.9, 0.9);
  number(surface.refractionStrength, "refractionStrength", 0, 1);
  number(surface.maximumReflectionDistance, "maximumReflectionDistance", 0.001);
  number(surface.reflectionThickness, "reflectionThickness", 0.001);
  number(surface.reflectionSteps, "reflectionSteps", 16, 256);
  if (!Number.isInteger(surface.reflectionSteps)) {
    throw new DeveloperError("reflectionSteps must be an integer.");
  }
  for (const color of [surface.waterColor, surface.reflectionColor]) {
    for (const channel of ["red", "green", "blue"]) {
      number(color?.[channel], channel, 0);
    }
  }
  for (const channel of ["x", "y", "z"]) {
    number(surface.absorption?.[channel], `absorption.${channel}`, 0);
    if (surface.scattering !== undefined) {
      number(surface.scattering?.[channel], `scattering.${channel}`, 0);
    }
  }
  if (
    !Number.isFinite(surface.flowDirection?.x) ||
    !Number.isFinite(surface.flowDirection?.y) ||
    Cartesian2.magnitudeSquared(surface.flowDirection) === 0
  ) {
    throw new DeveloperError(
      "flowDirection must be a finite nonzero Cartesian2.",
    );
  }
  const m = surface.modelMatrix;
  const rotation = Matrix4.getMatrix3(m, rotationScratch);
  const orthogonal = Matrix3.multiply(
    Matrix3.transpose(rotation, transposeScratch),
    rotation,
    orthogonalScratch,
  );
  if (
    !Matrix3.equalsEpsilon(orthogonal, Matrix3.IDENTITY, 1e-7) ||
    Math.abs(Matrix3.determinant(rotation) - 1) > 1e-7 ||
    m[3] !== 0 ||
    m[7] !== 0 ||
    m[11] !== 0 ||
    m[15] !== 1 ||
    !Number.isFinite(m[12]) ||
    !Number.isFinite(m[13]) ||
    !Number.isFinite(m[14])
  ) {
    throw new DeveloperError(
      "modelMatrix must be a finite rigid transform without scale or reflection.",
    );
  }
}

/**
 * 湖泊、河流或水池的统一水面图元。加入 Scene.primitives，移除时释放自有网格、程序和对水流模拟的引用。轮廓、孔洞和中心线在构造时复制。
 * 提供 world 时按该实例的世界坐标输入。Globe 使用 ECEF 与椭球高，Planar 使用米制 XYZ。中心线决定水位与流向，额外的多边形仅裁剪范围。世界坐标模式使用单位 modelMatrix。
 * 河道宽度和流速可沿中心线变化。水流波浪按局部流向采样，流速为零时仍会演化。相同 Scene、起始时刻和波长的河道共享水流模拟，最后一个使用者释放时销毁。独立的 windWaves 由调用方持有。
 * 不提供 world 时沿用局部平面或显式 ellipsoid 模式。椭球区域须位于同一开放切向半球内，轮廓边为区域图表直线。
 * 要求 SCENE3D、HDR 和 WebGL2 浮点目标，不改变原生 Water 材质。使用场景不透明深度/颜色。通过 underwaterDepth 显式开启局部几何、逐点高度椭球几何和有向河流剖面的水下观察；不支持重叠水层或水下透明对象。反射未命中时，物理天空启用则使用天空，否则使用 reflectionColor。散射色调与白沫在物理光照启用时随其受光。
 * 启用物理天空时，反射贴图和着色器就绪后自动显示。动画遵循 Scene 时间，不启动渲染循环。requestRenderMode 下修改属性后须请求一帧，规则与其他应用管理的图元相同。集合拥有图元，Scene 拥有共享捕获目标和白沫纹理。白沫细节从随包 Assets/SceneGIS/Water/Foam 异步加载；加载中水面几何仍可见，失败通过 Scene 渲染错误报告。
 * @alias SceneGISWaterSurface
 * @constructor
 * @param {object} options 初始化选项。
 * @param {Globe|SceneGISPlanarWorld} [options.world] 绑定的世界实例，中心线输入必需。
 * @param {PolygonHierarchy} [options.polygonHierarchy] 水域轮廓及孔洞。无中心线时必需。局部模式使用 z=0 的 XY 米制位置。
 * @param {SceneGISWaterSurface.Centerline} [options.centerline] 有向河道断面，使用所绑定世界的坐标。不能同时指定 height 或 perPositionHeight。
 * @param {number} [options.currentSpeedScale=1] 河道流速倍率，非负，零只停止平流。
 * @param {number} [options.currentRippleAmplitude=0.12] 河道水流波高上限，单位为米，非负。
 * @param {number} [options.currentRippleLength=12] 河道水流主波长，单位为米，至少 0.01。
 * @param {string} [options.geometryMode] 无 world 时默认 "local"，可显式指定 "ellipsoid"。提供 world 时自动确定为 "planar" 或 "ellipsoid"。
 * @param {Ellipsoid} [options.ellipsoid] 椭球，默认采用所绑定 Globe 的椭球，无绑定时为 WGS84。
 * @param {number} [options.height=0] 世界多边形的统一水位，单位为米，构造时固定。
 * @param {boolean} [options.perPositionHeight=false] 采用轮廓的逐点世界高度，构造时固定。
 * @param {number} [options.maximumScreenSpaceError=2] 曲面格网曲率误差目标，单位为像素，至少 0.1。
 * @param {number} [options.maximumTileCount=512] 曲面四叉树叶节点预算，整数，范围 [4,4096]；预算可能限制请求精度。
 * @param {Matrix4} [options.modelMatrix=Matrix4.IDENTITY] 局部到世界的刚体变换。
 * @param {*} [options.id] 拾取标识。
 * @param {boolean} [options.show=true] 是否绘制表面。
 * @param {Color} [options.waterColor] 传统场景线性深水散射色，默认 (0.015,0.12,0.14)，定义 scattering 时忽略；忽略 alpha。
 * @param {Cartesian3} [options.absorption] 每米 RGB 吸收，默认 (0.45,0.12,0.06)。
 * @param {Cartesian3} [options.scattering] 可选非负每米 RGB 散射系数。定义时启用均匀单次散射光学，undefined 保留 waterColor 光学，零启用仅吸收光学。
 * @param {number} [options.scatteringAnisotropy=0] Henyey-Greenstein 平均余弦，范围 [-0.9,0.9]，正值偏向向前传播，仅在使用 scattering 时有效。
 * @param {Color} [options.reflectionColor] 无物理天空时的场景线性环境辐亮度，默认 (0.2,0.3,0.4)。
 * @param {number} [options.roughness=0.12] 感知粗糙度，范围 [0.02,1]。
 * @param {SceneGISWindWaves} [options.windWaves] 可选的调用方所有风浪模拟，构造时固定，替换仅法线波浪。
 * @param {number} [options.meshSpacing=1] 最精细网格间距，单位为米，范围 [0.25,4]，构造时固定。
 * @param {number} [options.waveAmplitude=0.05] 仅法线波浪高度，单位为米，传入 windWaves 时忽略。
 * @param {number} [options.waveLength=3.0] 最大法线波长，单位为米。
 * @param {Cartesian2} [options.flowDirection=Cartesian2.UNIT_X] 局部流向，无需归一化。
 * @param {number} [options.flowSpeed=0.6] 波浪相位速度，单位为米/秒。
 * @param {number} [options.foamWidth=0.3] 屏幕深度接触范围，单位为米，0 禁用。
 * @param {number} [options.foamIntensity=0.5] 接触白沫强度，范围 [0,1]。
 * @param {number} [options.underwaterDepth=0] 插值平均水面下的有限竖直深度，单位为米，0 关闭水下观察。原始岸线使用空间索引，变水位剖面单独保留 1024 三角形预算。曲面射线裁剪采用相机相对球近似。按平均高度判定浸没，不是精确波浪弯月面。
 * @param {number} [options.maximumUnderwaterBoundaryBytes=8388608] 不可变岸线索引纹理预算，包含填充；为正整数字节数，最大 67108864。不简化输入几何以适应预算。
 * @param {number} [options.causticsIntensity=0] 可见接收面近似焦散强度，范围 [0,2]；0 禁用，使用场景深度与真实波浪。
 * @param {number} [options.refractionStrength=0.2] 屏幕空间折射扭曲强度，范围 [0,1]。
 * @param {boolean} [options.reflections=true] 是否追踪场景反射，天空反射保持启用。
 * @param {number} [options.maximumReflectionDistance=100.0] 反射射线最大长度，单位为米。
 * @param {number} [options.reflectionThickness=0.5] 反射命中的深度容差，单位为米。
 * @param {number} [options.reflectionSteps=64] 整数反射遍历预算，范围 [16,256]。
 * @exception {DeveloperError} 坐标模式、水位、河道或材质参数无效，或绑定的世界不匹配。
 * @example
 * viewer.scene.highDynamicRange = true;
 * const water = viewer.scene.primitives.add(new Cesium.SceneGISWaterSurface({
 *   polygonHierarchy: new Cesium.PolygonHierarchy([
 *     new Cesium.Cartesian3(-20, -20, 0), new Cesium.Cartesian3(20, -20, 0),
 *     new Cesium.Cartesian3(20, 20, 0), new Cesium.Cartesian3(-20, 20, 0),
 *   ]),
 *   modelMatrix: Cesium.Matrix4.fromTranslation(new Cesium.Cartesian3(0, 0, 2)),
 * }));
 * @example <caption>在 Globe 上用中心线定义河道水位、全宽和流速</caption>
 * viewer.scene.highDynamicRange = true;
 * const river = viewer.scene.primitives.add(new Cesium.SceneGISWaterSurface({
 *   world: viewer.scene.world,
 *   centerline: {
 *     positions: Cesium.Cartesian3.fromDegreesArrayHeights([
 *       118.70, 32.10, 25, 118.72, 32.11, 22, 118.75, 32.10, 20,
 *     ]),
 *     widths: [120, 180, 140],
 *     speeds: [0.6, 1.2, 0.8],
 *   },
 * }));
 */
function SceneGISWaterSurface(options = {}) {
  this._maximumUnderwaterBoundaryBytes =
    options.maximumUnderwaterBoundaryBytes ?? 8388608;
  if (
    !Number.isSafeInteger(this._maximumUnderwaterBoundaryBytes) ||
    this._maximumUnderwaterBoundaryBytes < 1 ||
    this._maximumUnderwaterBoundaryBytes > 67108864
  ) {
    throw new DeveloperError(
      "maximumUnderwaterBoundaryBytes must be an integer in [1, 67108864].",
    );
  }
  this._windWaves = options.windWaves;
  this._meshSpacing = options.meshSpacing ?? 1;
  number(this._meshSpacing, "meshSpacing", 0.25, 4);
  if (
    this._windWaves !== undefined &&
    !(this._windWaves instanceof WindWaves)
  ) {
    throw new DeveloperError("windWaves must be a SceneGISWindWaves instance.");
  }
  prepareGeometry(this, options);
  /**
   * 设定水流速度的非负倍率，0 冻结水流平移。
   * @type {number}
   */
  this.currentSpeedScale = options.currentSpeedScale ?? 1;
  /**
   * 水流波浪的最大竖直位移，单位为米，同时控制波浪法线。
   * @type {number}
   */
  this.currentRippleAmplitude = options.currentRippleAmplitude ?? 0.12;
  /**
   * 水流波浪的主波长，单位为米，至少 0.01。
   * @type {number}
   */
  this.currentRippleLength = options.currentRippleLength ?? 12;
  /**
   * 曲面格网曲率误差目标，单位为像素。
   * @type {number}
   */
  this.maximumScreenSpaceError = options.maximumScreenSpaceError ?? 2;
  /**
   * 曲面四叉树叶节点预算。
   * @type {number}
   */
  this.maximumTileCount = options.maximumTileCount ?? 512;
  /**
   * 局部到世界的刚体变换。
   * @type {Matrix4}
   */
  this.modelMatrix = Matrix4.clone(options.modelMatrix ?? Matrix4.IDENTITY);
  /**
   * 拾取标识。
   * @type {*}
   */
  this.id = options.id;
  /**
   * 表面是否可见。
   * @type {boolean}
   */
  this.show = options.show ?? true;
  /**
   * 传统场景线性深水散射色，定义 scattering 时忽略；忽略 alpha。
   * @type {Color}
   */
  this.waterColor = Color.clone(
    options.waterColor ?? new Color(0.015, 0.12, 0.14),
  );
  /**
   * RGB 吸收系数，单位为每米。
   * @type {Cartesian3}
   */
  this.absorption = Cartesian3.clone(
    options.absorption ?? new Cartesian3(0.45, 0.12, 0.06),
  );
  /**
   * 非负有限 RGB 散射系数，单位为每米，构造时复制。定义时启用均匀单次散射，undefined 恢复传统 waterColor 光学，零表示仅吸收。修改仅更新 uniform，不重新分配资源。
   * @type {Cartesian3|undefined}
   */
  this.scattering = Cartesian3.clone(options.scattering);
  /**
   * Henyey-Greenstein 平均余弦，范围 [-0.9,0.9]。正值偏向向前传播，仅在定义 scattering 时影响直接单次散射源。
   * @type {number}
   */
  this.scatteringAnisotropy = options.scatteringAnisotropy ?? 0;
  /**
   * 未启用物理天空时的环境辐亮度。
   * @type {Color}
   */
  this.reflectionColor = Color.clone(
    options.reflectionColor ?? new Color(0.2, 0.3, 0.4),
  );
  /**
   * 感知粗糙度，范围 [0.02,1]。
   * @type {number}
   */
  this.roughness = options.roughness ?? 0.12;
  /**
   * 法线波高倍率，单位为米。
   * @type {number}
   */
  this.waveAmplitude = options.waveAmplitude ?? 0.05;
  /**
   * 最大法线波长，单位为米。
   * @type {number}
   */
  this.waveLength = options.waveLength ?? 3;
  /**
   * 局部流向。
   * @type {Cartesian2}
   */
  this.flowDirection = Cartesian2.clone(
    options.flowDirection ?? Cartesian2.UNIT_X,
  );
  /**
   * 相位速度，单位为米/秒。
   * @type {number}
   */
  this.flowSpeed = options.flowSpeed ?? 0.6;
  /**
   * 屏幕深度接触范围，单位为米，0 禁用。
   * @type {number}
   */
  this.foamWidth = options.foamWidth ?? 0.3;
  /**
   * 接触白沫强度，范围 [0,1]。
   * @type {number}
   */
  this.foamIntensity = options.foamIntensity ?? 0.5;
  /**
   * 插值平均水面下的有限竖直水深，单位为米；0 关闭效果。支持局部、逐点高度椭球和有向河流剖面。曲面裁剪采用相机相对球近似，以平均高度判定浸没；原始凹边界及孔洞使用空间索引。
   * @type {number}
   */
  this.underwaterDepth = options.underwaterDepth ?? 0;
  /**
   * 可见接收面的近似焦散强度，范围 [0,2]，使用场景深度与真实波浪。
   * @type {number}
   */
  this.causticsIntensity = options.causticsIntensity ?? 0;
  /**
   * 折射扭曲强度，范围 [0,1]。
   * @type {number}
   */
  this.refractionStrength = options.refractionStrength ?? 0.2;
  /**
   * 是否追踪屏幕空间场景反射。
   * @type {boolean}
   */
  this.reflections = options.reflections ?? true;
  /**
   * 反射射线最大长度，单位为米。
   * @type {number}
   */
  this.maximumReflectionDistance = options.maximumReflectionDistance ?? 100;
  /**
   * 反射命中的深度容差，单位为米。
   * @type {number}
   */
  this.reflectionThickness = options.reflectionThickness ?? 0.5;
  /**
   * 整数遍历预算，范围 [16,256]。
   * @type {number}
   */
  this.reflectionSteps = options.reflectionSteps ?? 64;
  validate(this);
  this._sceneGISWater = true;
  this._context = undefined;
  this._command = undefined;
  this._epoch = undefined;
  this._time = 0;
  this._sky = undefined;
}

Object.defineProperties(SceneGISWaterSurface.prototype, {
  /**
   * 构造时绑定的世界实例，未绑定时为 undefined。
   * @memberof SceneGISWaterSurface.prototype
   * @type {Globe|SceneGISPlanarWorld|undefined}
   * @readonly
   */
  world: {
    get() {
      return this._world;
    },
  },
  /**
   * 不可变岸线索引纹理预算，单位为字节，包含填充。
   * @memberof SceneGISWaterSurface.prototype
   * @type {number}
   * @readonly
   */
  maximumUnderwaterBoundaryBytes: {
    get() {
      return this._maximumUnderwaterBoundaryBytes;
    },
  },
  /**
   * 已分配岸线索引纹理字节数，首次活动水下绘制前为零。
   * @memberof SceneGISWaterSurface.prototype
   * @type {number}
   * @readonly
   */
  underwaterBoundaryByteLength: {
    get() {
      return this._underwater?.texture?.sizeInBytes ?? 0;
    },
  },
  /**
   * 几何坐标模式，取值为 local、ellipsoid 或 planar。
   * @memberof SceneGISWaterSurface.prototype
   * @type {string}
   * @readonly
   */
  geometryMode: {
    get() {
      return this._geometryMode;
    },
  },
  /**
   * 曲面网格选择与缓存统计快照，局部水面为 undefined。
   * @memberof SceneGISWaterSurface.prototype
   * @type {SceneGISWaterSurface.MeshStatistics|undefined}
   * @readonly
   */
  statistics: {
    get() {
      return this._gridMesh ? { ...this._gridMesh.statistics } : undefined;
    },
  },
  /**
   *  借用的风浪模拟，移除其水面后才能销毁。
   * @memberof SceneGISWaterSurface.prototype
   * @type {SceneGISWindWaves|undefined}
   * @readonly
   */
  windWaves: {
    get() {
      return this._windWaves;
    },
  },
  /**
   *  最精细格网间距，单位为米。
   * @memberof SceneGISWaterSurface.prototype
   * @type {number}
   * @readonly
   */
  meshSpacing: {
    get() {
      return this._meshSpacing;
    },
  },
  /**
   * 几何是否已就绪可绘制。
   * @memberof SceneGISWaterSurface.prototype
   * @type {boolean}
   * @readonly
   */
  ready: {
    get: function () {
      return !!this._command;
    },
  },
});

/**
 * 获取世界空间包围球。包含当前水流波高和最近一次准备的风浪位移界，首次渲染前尚无风谱位移。
 * @param {BoundingSphere} [result] 保存结果的对象。
 * @returns {BoundingSphere} 世界空间包围球。
 */
SceneGISWaterSurface.prototype.getBoundingSphere = function (result) {
  const bounds =
    this._gridMesh?.root.bounds ??
    this._localBounds ??
    BoundingSphere.fromPoints(this._hierarchy.positions);
  result = BoundingSphere.transform(bounds, this.modelMatrix, result);
  result.radius +=
    (this._windWaves?._maximumDisplacement ?? 0) +
    (this._gridMesh?.river ? this.currentRippleAmplitude : 0);
  return result;
};

/**
 * Updates the primitive. Called by PrimitiveCollection; do not call directly.
 * @param {FrameState} frameState The frame state.
 * @private
 */
SceneGISWaterSurface.prototype.update = function (frameState) {
  if (
    this._world &&
    (this._world.isDestroyed() ||
      WaterFrame.get(frameState).world !== this._world)
  ) {
    throw new DeveloperError(
      "Water must be rendered in its exact, live world.",
    );
  }
  if (!this.show || (!frameState.passes.render && !this._command)) {
    return;
  }
  const c = frameState.context;
  const state = WaterFrame.get(frameState);
  if (
    this._gridMesh?.ellipsoid &&
    (!(state.world instanceof Globe) ||
      !Cartesian3.equals(state.ellipsoid.radii, this._gridMesh.ellipsoid.radii))
  ) {
    throw new DeveloperError(
      "Ellipsoid water requires a Globe with the configured ellipsoid.",
    );
  }
  if (
    frameState.mode !== SceneMode.SCENE3D ||
    !state.hdr ||
    !c.webgl2 ||
    !c.depthTexture ||
    !c.colorBufferFloat ||
    !c.colorBufferHalfFloat ||
    !c.textureHalfFloatLinear
  ) {
    throw new RuntimeError(
      "SceneGISWaterSurface requires SCENE3D, HDR and WebGL2 floating-point color/depth textures.",
    );
  }
  if (this._context && this._context !== c) {
    throw new DeveloperError("A water surface belongs to one Scene context.");
  }
  validate(this);
  WaterRenderer.prepare(this, frameState, state);
  if (this._sky && !this._sky.texture) {
    return;
  }
  // Selection needs the current spectrum's conservative displacement bounds.
  const wind =
    frameState.passes.render && this._windWaves?._prepareSpectrum(frameState);
  if (frameState.passes.render) {
    this._epoch ??= JulianDate.clone(frameState.time);
    this._time = JulianDate.secondsDifference(frameState.time, this._epoch);
    if (this.underwaterDepth > 0) {
      if (this._profileWater) {
        this._domain ??= new WaterDomain(this._gridMesh);
      }
      this._underwater ??= new Underwater(
        this._hierarchy ?? this._gridMesh?.hierarchy,
        this._gridMesh,
        this._profileWater ? this._domain : undefined,
        this._maximumUnderwaterBoundaryBytes,
      );
    }
    this._underwater?.update(this, frameState);
    state.surfaces.push(this);
  }
  const visible = WaterRenderer.submit(this, frameState);
  const sampled =
    visible || (this._underwater?.active && this.causticsIntensity > 0);
  if (wind) {
    this._windWaves._update(frameState, !sampled, wind);
  }
  if (frameState.passes.render && this._gridMesh?.river) {
    RiverWaves.updateForSurface(this, state, frameState, sampled);
  }
};

/**
 *  @returns {boolean} 此水面是否已销毁。
 */
SceneGISWaterSurface.prototype.isDestroyed = function () {
  return false;
};

/**
 * 释放水面几何、着色器与拾取 ID，不拥有共享 Scene 输入。
 * @returns {undefined}
 */
SceneGISWaterSurface.prototype.destroy = function () {
  this._underwater?.destroy();
  this._domain?.destroy();
  WaterRenderer.destroy(this);
  this._currentWaves?.release();
  return destroyObject(this);
};
/**
 * 最近渲染更新的曲面水面网格统计。除单个 CPU 根外，首次更新前计数为零。字节数不包含 FFT 或 Scene 所有的捕获纹理，拾取通道不修改此快照。
 * @typedef {object} SceneGISWaterSurface.MeshStatistics
 * @property {number} visitedTiles 选择时考虑的 CPU 节点数。
 * @property {number} selectedTiles 可见网格绘制命令数。
 * @property {boolean} budgetLimited 叶节点预算是否阻止进一步细化。
 * @property {number} cachedTiles 保留的 CPU 节点数，包含没有 GPU 网格的节点。
 * @property {number} geometryBytes 保留的 GPU 网格总字节数。
 * @property {number} inactiveGeometryBytes 上次更新未绘制的 GPU 字节数，上限 16 MiB。
 * @property {number} triangles 选中三角形数。
 * @property {number} geometryBuilds 上次更新构建的 GPU 网格数。
 */
/**
 * 河道的有向中心线，按下游顺序给出，宽度与流速可统一设置或逐点指定。
 * @typedef {object} SceneGISWaterSurface.Centerline
 * @property {Cartesian3[]} positions 至少两个世界坐标点，包含水位。
 * @property {number|number[]} widths 正的河道全宽，单位为米。
 * @property {number|number[]} [speeds=1] 非负流速，单位为米每秒。
 */
export default SceneGISWaterSurface;
