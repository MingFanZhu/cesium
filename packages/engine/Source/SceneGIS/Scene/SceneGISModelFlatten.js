import BoundingSphere from "../../Core/BoundingSphere.js";
import Cartesian3 from "../../Core/Cartesian3.js";
import Cartesian4 from "../../Core/Cartesian4.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Matrix4 from "../../Core/Matrix4.js";
import PrimitiveType from "../../Core/PrimitiveType.js";
import PixelDatatype from "../../Renderer/PixelDatatype.js";
import TextureMagnificationFilter from "../../Renderer/TextureMagnificationFilter.js";
import TextureMinificationFilter from "../../Renderer/TextureMinificationFilter.js";
import CustomShader from "../../Scene/Model/CustomShader.js";
import TextureUniform from "../../Scene/Model/TextureUniform.js";
import UniformType from "../../Scene/Model/UniformType.js";
import VaryingType from "../../Scene/Model/VaryingType.js";
import SceneMode from "../../Scene/SceneMode.js";
import TileBoundingSphere from "../../Scene/TileBoundingSphere.js";
import SceneGISPlanarPolygonGeometry from "../Core/SceneGISPlanarPolygonGeometry.js";
import flattenVS from "../../Shaders/SceneGIS/SceneGISModelFlattenVS.js";
import flattenFS from "../../Shaders/SceneGIS/SceneGISModelFlattenFS.js";
import flattenRegion from "../../Shaders/SceneGIS/SceneGISFlattenRegion.js";

const maximumEdges = 256;

function finiteHeight(value) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new DeveloperError("height must be a finite Float32 value.");
  }
  return Math.fround(value);
}

function rigidFrame(value) {
  if (!(value instanceof Matrix4)) {
    throw new DeveloperError(
      "modelMatrix must be a rigid local-to-world Matrix4.",
    );
  }
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(value[i])) {
      throw new DeveloperError("modelMatrix must be finite.");
    }
  }
  const x = Cartesian3.fromElements(value[0], value[1], value[2]);
  const y = Cartesian3.fromElements(value[4], value[5], value[6]);
  const z = Cartesian3.fromElements(value[8], value[9], value[10]);
  if (
    Math.abs(Cartesian3.magnitudeSquared(x) - 1) > 1e-10 ||
    Math.abs(Cartesian3.magnitudeSquared(y) - 1) > 1e-10 ||
    Math.abs(Cartesian3.magnitudeSquared(z) - 1) > 1e-10 ||
    Math.abs(Cartesian3.dot(x, y)) > 1e-10 ||
    Math.abs(Cartesian3.dot(x, z)) > 1e-10 ||
    Math.abs(Cartesian3.dot(y, z)) > 1e-10 ||
    Cartesian3.dot(Cartesian3.cross(x, y, new Cartesian3()), z) < 0 ||
    value[3] !== 0 ||
    value[7] !== 0 ||
    value[11] !== 0 ||
    value[15] !== 1
  ) {
    throw new DeveloperError(
      "modelMatrix must be a right-handed rigid transform.",
    );
  }
  return Matrix4.clone(value);
}

function preparePolygon(hierarchy) {
  if (!hierarchy || !Array.isArray(hierarchy.positions)) {
    throw new DeveloperError("polygonHierarchy.positions is required.");
  }
  const holes = hierarchy.holes ?? [];
  if (
    !Array.isArray(holes) ||
    holes.some((h) => !h || !Array.isArray(h.positions) || h.holes?.length)
  ) {
    throw new DeveloperError("Only direct polygon holes are supported.");
  }
  const sources = [hierarchy.positions, ...holes.map((h) => h.positions)];
  if (
    sources.some((r) => !Array.isArray(r)) ||
    sources.reduce((sum, r) => sum + r.length, 0) > maximumEdges
  ) {
    throw new DeveloperError(
      "polygonHierarchy must contain at most 256 positions.",
    );
  }
  const rings = sources.map((ring) =>
    ring.map((p) => {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        throw new DeveloperError(
          "Polygon positions must have finite local X/Y.",
        );
      }
      return new Cartesian3(Math.fround(p.x), Math.fround(p.y), 0);
    }),
  );
  // Reuse the owned topology validator. No Geometry or GPU buffers are created.
  const polygon = new SceneGISPlanarPolygonGeometry({
    positions: rings[0],
    holes: rings.slice(1),
  });
  const normalized = [polygon.positions, ...polygon.holes];
  const data = new Float32Array(maximumEdges * 2 * 4);
  const bounds = new Cartesian4(Infinity, Infinity, -Infinity, -Infinity);
  let count = 0;
  for (let r = 0; r < normalized.length; r++) {
    const ring = normalized[r];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      data.set([a.x, a.y, b.x, b.y], count * 4);
      data[(maximumEdges + count) * 4] = r === 0 ? 1 : 0;
      count++;
      bounds.x = Math.min(bounds.x, a.x);
      bounds.y = Math.min(bounds.y, a.y);
      bounds.z = Math.max(bounds.z, a.x);
      bounds.w = Math.max(bounds.w, a.y);
    }
  }
  return { data, bounds, count };
}

/**
 * 将局部 XY 多边形内的已有网格顶点压到局部 Z 平面；inverse=true 时压平外部。将实例赋给 {@link Cesium3DTileset#customShader}。不可变多边形支持凹轮廓和直接孔洞，忽略其 Z 坐标。球面调用方提供 ENU 坐标系，恒定 ENU Z 不等于椭球高；平面调用方提供当前世界米制笛卡尔坐标系。
 *
 * 对 SCENE3D 静态网格 3D Tiles 执行可视化顶点变形。跨边界三角形保留拓扑，CPU 网格查询与导出数据使用源几何。网格支持范围排除旧式 i3dm、分类、蒙皮和变形动画。
 * 同一配置可赋给 {@link SceneGISGaussianSegmentedPrimitive#customShader}。分段高斯按源中心选区，投影中心和协方差，并随新排序发布。
 *
 * 着色器归调用方所有。销毁前须从全部消费者解绑，并先于渲染 Context 销毁。每实例仅支持一个 Context。
 *
 * @alias SceneGISModelFlatten
 * @constructor
 * @extends CustomShader
 * @param {object} options 配置。
 * @param {PolygonHierarchy} options.polygonHierarchy 局部 XY 环，全部输入位置最多 256 个。
 * @param {Matrix4} options.modelMatrix 右手局部到世界刚体变换，构造时复制。
 * @param {number} options.height 目标局部 Z，单位为米。
 * @param {boolean} [options.enabled=true] 是否使网格变形。
 * @param {boolean} [options.inverse=false] 保留多边形，压平其补集，包含孔洞。
 * @exception {DeveloperError} 不支持此坐标系、多边形、高度或渲染 Context。
 * @example
 * const flatten = new Cesium.SceneGISModelFlatten({
 *   polygonHierarchy: new Cesium.PolygonHierarchy(localPositions),
 *   modelMatrix: Cesium.Transforms.eastNorthUpToFixedFrame(origin),
 *   height: 5.0,
 * });
 * tileset.customShader = flatten;
 */
class SceneGISModelFlatten extends CustomShader {
  constructor(options = {}) {
    const frame = rigidFrame(options.modelMatrix);
    const polygon = preparePolygon(options.polygonHierarchy);
    const height = finiteHeight(options.height);
    const enabled = options.enabled ?? true;
    if (typeof enabled !== "boolean") {
      throw new DeveloperError("enabled must be boolean.");
    }
    const inverse = options.inverse ?? false;
    if (typeof inverse !== "boolean") {
      throw new DeveloperError("inverse must be boolean.");
    }
    super({
      uniforms: {
        u_sgFlattenEdges: {
          type: UniformType.SAMPLER_2D,
          value: new TextureUniform({
            typedArray: polygon.data,
            width: maximumEdges,
            height: 2,
            pixelDatatype: PixelDatatype.FLOAT,
            repeat: false,
            minificationFilter: TextureMinificationFilter.NEAREST,
            magnificationFilter: TextureMagnificationFilter.NEAREST,
          }),
        },
        u_sgFlattenCount: { type: UniformType.INT, value: polygon.count },
        u_sgFlattenBounds: { type: UniformType.VEC4, value: polygon.bounds },
        u_sgFlattenHeight: { type: UniformType.FLOAT, value: height },
        u_sgFlattenEnabled: { type: UniformType.BOOL, value: enabled },
        u_sgFlattenInverse: { type: UniformType.BOOL, value: inverse },
        u_sgModelToFlatten: { type: UniformType.MAT4, value: new Matrix4() },
        u_sgFlattenToModel: { type: UniformType.MAT4, value: new Matrix4() },
      },
      varyings: { v_sgFlattened: VaryingType.FLOAT },
      vertexShaderText: flattenRegion + flattenVS,
      fragmentShaderText: flattenFS,
    });
    this._frame = frame;
    this._inverseFrame = Matrix4.inverseTransformation(frame, new Matrix4());
    this._bounds = polygon.bounds;
    this._region = polygon;
    this._revision = 0;
    this._boundsCache = new WeakMap();
    this._context = undefined;
    this._lastModel = new Matrix4();
    this._modelToLocal = new Matrix4();
    this._localToModel = new Matrix4();
    this._projectedSphere = new BoundingSphere();
    this._localCenter = new Cartesian3();
    this.uniformMap.u_sgModelToFlatten = () => {
      this._updateMatrices();
      return this._modelToLocal;
    };
    this.uniformMap.u_sgFlattenToModel = () => {
      this._updateMatrices();
      return this._localToModel;
    };
  }

  /**
   *  不可变局部坐标系中的目标 Z，单位为米。
   * @type {number}
   */
  get height() {
    return this.uniforms.u_sgFlattenHeight.value;
  }
  set height(value) {
    this.uniforms.u_sgFlattenHeight.value = finiteHeight(value);
    this._revision++;
  }

  /**
   *  是否启用压平；禁用恢复源几何和包围体。
   * @type {boolean}
   */
  get enabled() {
    return this.uniforms.u_sgFlattenEnabled.value;
  }
  set enabled(value) {
    if (typeof value !== "boolean") {
      throw new DeveloperError("enabled must be boolean.");
    }
    this.uniforms.u_sgFlattenEnabled.value = value;
    this._revision++;
  }

  /**
   *  是否保留多边形并压平模型中的补集。反向模式下外边界保留原始高度，孔洞及其边界被压平。跨边界三角形不切分，修改不重建着色器或多边形纹理。
   * @type {boolean}
   * @default false
   */
  get inverse() {
    return this.uniforms.u_sgFlattenInverse.value;
  }
  set inverse(value) {
    if (typeof value !== "boolean") {
      throw new DeveloperError("inverse must be boolean.");
    }
    if (value !== this.inverse) {
      this.uniforms.u_sgFlattenInverse.value = value;
      this._revision++;
    }
  }

  /**
   *  不可变局部到世界坐标变换的副本。
   * @type {Matrix4}
   * @readonly
   */
  get modelMatrix() {
    return Matrix4.clone(this._frame);
  }

  /** @private */
  _snapshotForGaussian(sourceToWorld) {
    const matrix = Matrix4.multiplyTransformation(
      this._inverseFrame,
      sourceToWorld,
      new Matrix4(),
    );
    return Object.freeze({
      matrix: Object.freeze(Matrix4.toArray(matrix).map(Math.fround)),
      region: this._region,
      height: this.height,
      inverse: this.inverse,
    });
  }

  /** @private */
  _updateMatrices() {
    const model = this._context.uniformState.model;
    if (!Matrix4.equals(model, this._lastModel)) {
      Matrix4.clone(model, this._lastModel);
      Matrix4.multiply(this._inverseFrame, model, this._modelToLocal);
      Matrix4.inverse(this._modelToLocal, this._localToModel);
    }
  }

  /** @private */
  update(frameState) {
    if (frameState.mode !== SceneMode.SCENE3D || !frameState.context.webgl2) {
      throw new DeveloperError(
        "SceneGISModelFlatten requires SCENE3D and WebGL2.",
      );
    }
    if (this._context && this._context !== frameState.context) {
      throw new DeveloperError(
        "SceneGISModelFlatten cannot be shared across Contexts.",
      );
    }
    this._context = frameState.context;
    super.update(frameState);
  }

  /** @private */
  _expandSphere(source, result) {
    if (!this.enabled) {
      return BoundingSphere.clone(source, result);
    }
    const p = Matrix4.multiplyByPoint(
      this._inverseFrame,
      source.center,
      this._localCenter,
    );
    const r = source.radius;
    const b = this._bounds;
    // In inverse mode, even spheres outside the polygon can be deformed.
    if (
      !this.inverse &&
      (p.x + r < b.x || p.x - r > b.z || p.y + r < b.y || p.y - r > b.w)
    ) {
      return BoundingSphere.clone(source, result);
    }
    p.z = this.height;
    Matrix4.multiplyByPoint(this._frame, p, this._projectedSphere.center);
    this._projectedSphere.radius = r;
    return BoundingSphere.union(source, this._projectedSphere, result);
  }

  /**
   * SGP-0064 tile traversal/framing integration.
   * @private
   */
  static _tileBounds(shader, volume) {
    if (
      !(shader instanceof SceneGISModelFlatten) ||
      !shader.enabled ||
      !volume
    ) {
      return volume;
    }
    let entry = shader._boundsCache.get(volume);
    if (!entry) {
      entry = {
        source: new BoundingSphere(),
        volume: new TileBoundingSphere(),
        revision: -1,
      };
      shader._boundsCache.set(volume, entry);
    }
    const sphere = volume.boundingSphere;
    if (
      entry.revision !== shader._revision ||
      !BoundingSphere.equals(sphere, entry.source)
    ) {
      BoundingSphere.clone(sphere, entry.source);
      shader._expandSphere(sphere, entry.volume.boundingSphere);
      entry.revision = shader._revision;
    }
    // Keep exact original OBB/region tests when the range cannot affect this tile.
    return BoundingSphere.equals(sphere, entry.volume.boundingSphere)
      ? volume
      : entry.volume;
  }

  /**
   * SGP-0064 command and derived-pass bounds integration.
   * @private
   */
  static _updateCommandBounds(command) {
    const shader = command.model.customShader;
    const active = shader instanceof SceneGISModelFlatten && shader.enabled;
    if (active) {
      const { node, primitive } = command.runtimePrimitive;
      if (
        node.instances?.transformInWorldSpace ||
        node.skin ||
        primitive.morphTargets?.length ||
        !PrimitiveType.isTriangles(primitive.primitiveType)
      ) {
        throw new DeveloperError(
          "SceneGISModelFlatten requires static triangle meshes without legacy world-space instancing.",
        );
      }
    }
    if (active || command._sceneGISFlattenBounds) {
      const sphere = command.boundingVolume;
      BoundingSphere.transform(
        command.runtimePrimitive.boundingSphere,
        command.modelMatrix,
        sphere,
      );
      if (active) {
        shader._expandSphere(sphere, sphere);
      }
      command._sceneGISFlattenBounds = active;
    }
  }
}

export default SceneGISModelFlatten;
