import SceneGISWaterSurface from "./SceneGISWaterSurface.js";

/**
 * 具有指定水位与水流的单条有向河流，加入 Scene.primitives。World 绑定精确且不可变。球面位置使用 ECEF 和椭球高，平面位置使用所绑定 World 的米制 XYZ，不自动投影。有序横断面插值位置高度、宽度和速度；正速度沿输入位置顺序，零速度停止水流平移。水位不等于地形高度。可选 polygonHierarchy 裁剪含孔洞的宽度包络，不决定水位。几何输入在构造时复制，修改剖面或边界须重建。
 *
 * 球面河流使用区域水面图表与网格 LOD，远离原点存在投影畸变。相邻断面采用斜接，折叠或自接触河道会被拒绝。此能力是可视化水流平移，不提供水力学、分汊、瀑布或全球海洋。沿河局部定向的两个随机 FFT 频带由同场景、同起始时刻和同波长的河道共享，最后一个使用者释放时销毁。流速独立搬运波浪，不改变自身演化；零流速不会冻结波浪。可选的调用方所有 windWaves 提供独立风浪，不受河流速度改写。要求 SCENE3D、HDR 和 WebGL2 浮点目标。共享 SceneGISWaterSurface 的不透明深度/颜色光学与可选有限水下观察，水域不得重叠。
 *
 * @alias SceneGISRiverSurface
 * @extends SceneGISWaterSurface
 * @param {object} options 包含以下属性的对象。
 * @param {Globe|SceneGISPlanarWorld} options.world 接收河流的精确 World。
 * @param {Cartesian3[]} options.positions 有序中心线位置，包含水位高度。
 * @param {number|number[]} options.widths 全宽，单位为米，可以为常数或逐位置数值。
 * @param {number|number[]} [options.speeds=1] 水平流速，单位为米/秒，可以为常数或逐位置数值。
 * @param {PolygonHierarchy} [options.polygonHierarchy] 可选世界坐标岸线裁剪掩码，忽略高度。
 * @param {SceneGISWindWaves} [options.windWaves] 借用的可选风浪模拟，构造时固定。
 * @param {number} [options.meshSpacing=1] 构造时固定的最精细网格间距，单位为米，范围 [0.25,4]。
 * @param {number} [options.maximumScreenSpaceError=2] 曲率误差目标，单位为像素。
 * @param {number} [options.maximumTileCount=512] 四叉树叶节点预算，整数，范围 [4,4096]。
 * @param {number} [options.currentSpeedScale=1] 设定水流速度的非负倍率。
 * @param {number} [options.currentRippleAmplitude=0.12] 水流波浪的最大竖直位移，单位为米，同时控制波浪法线。
 * @param {number} [options.currentRippleLength=12] 水流波浪的主波长，单位为米，至少 0.01。
 * @param {boolean} [options.show=true] 是否显示河流。
 * @param {*} [options.id] 拾取标识。
 * @param {Color} [options.waterColor] 场景线性深水散射色，默认 (0.015,0.12,0.14)。
 * @param {Cartesian3} [options.absorption] 每米 RGB 吸收，默认 (0.45,0.12,0.06)。
 * @param {Cartesian3} [options.scattering] 可选的非负每米 RGB 散射系数，启用后以系数光学替代 waterColor。
 * @param {number} [options.scatteringAnisotropy=0] 散射平均余弦，范围 [-0.9,0.9]，正值偏向光线向前传播。
 * @param {Color} [options.reflectionColor] 无物理天空时的场景线性环境辐亮度，默认 (0.2,0.3,0.4)。
 * @param {number} [options.roughness=0.12] 感知粗糙度，范围 [0.02,1]。
 * @param {number} [options.foamWidth=0.3] 浅水接触白沫深度范围，单位为米。
 * @param {number} [options.foamIntensity=0.5] 接触白沫强度，范围 [0,1]。
 * @param {number} [options.underwaterDepth=0] 插值河流剖面下的有限竖直深度，单位为米；0 关闭水下观察。原始岸线具有索引，剖面单独保留 1024 三角形预算。曲面光学使用局部球近似。
 * @param {number} [options.maximumUnderwaterBoundaryBytes=8388608] 不可变岸线索引纹理预算，包含填充，字节整数范围 [1,67108864]；不会简化几何来适应预算。
 * @param {number} [options.causticsIntensity=0] 可见接收面的近似焦散强度，范围 [0,2]，使用场景深度与真实波浪。
 * @param {number} [options.refractionStrength=0.2] 屏幕空间折射扭曲强度，范围 [0,1]。
 * @param {boolean} [options.reflections=true] 是否追踪场景反射。
 * @param {number} [options.maximumReflectionDistance=100] 反射射线最大长度，单位为米。
 * @param {number} [options.reflectionThickness=0.5] 反射命中的深度容差，单位为米。
 * @param {number} [options.reflectionSteps=64] 整数反射遍历预算，范围 [16,256]。
 * @example
 * const river = viewer.scene.primitives.add(new Cesium.SceneGISRiverSurface({
 *   world: viewer.scene.world,
 *   positions: Cesium.Cartesian3.fromDegreesArrayHeights([
 *     118.70, 32.10, 25, 118.72, 32.11, 22, 118.75, 32.10, 20,
 *   ]),
 *   widths: [120, 180, 140], speeds: [0.6, 1.2, 0.8],
 * }));
 */
class SceneGISRiverSurface extends SceneGISWaterSurface {
  constructor(options = {}) {
    const { positions, widths, speeds, ...surface } = options;
    super({ ...surface, centerline: { positions, widths, speeds } });
  }

  /**
   * 所绑定的世界实例。
   * @type {Globe|SceneGISPlanarWorld}
   * @readonly
   */
  get world() {
    return super.world;
  }

  /**
   * 当前河道网格统计快照。
   * @type {SceneGISWaterSurface.MeshStatistics}
   * @readonly
   */
  get statistics() {
    return super.statistics;
  }
}
export default SceneGISRiverSurface;
