import Cartesian3 from "../../Core/Cartesian3.js";
import Color from "../../Core/Color.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Frozen from "../../Core/Frozen.js";
import Matrix4 from "../../Core/Matrix4.js";
import Validation from "./_private/_SceneGISLightValidation.js";

const V = Cartesian3;
const normalLimit = Math.cos(Math.PI / 12);

function unit(vector, name) {
  if (V.magnitudeSquared(vector) < 1e-20) {
    throw new DeveloperError(`${name} must define a nonzero direction.`);
  }
  return V.normalize(vector, vector);
}

// Split at the largest departure from the finite chord. Preserve changes in the
// mounting normal even on straight runs. This work is independent of the camera.
function makeSegments(points, normals, width, error) {
  const segments = [];
  const pending = [[0, points.length - 1]];
  const delta = new V();
  const nearest = new V();
  while (pending.length) {
    const [first, last] = pending.pop();
    const a = points[first];
    const b = points[last];
    const chord = V.subtract(b, a, new V());
    const length = V.magnitude(chord);
    let split = -1;
    if (last - first > 1) {
      let worst = error * error;
      if (length === 0 || V.dot(normals[first], normals[last]) < normalLimit) {
        split = Math.floor((first + last) / 2);
      } else {
        for (let i = first + 1; i < last; ++i) {
          if (V.dot(normals[first], normals[i]) < normalLimit) {
            split = i;
            break;
          }
          V.subtract(points[i], a, delta);
          const t = Math.max(
            0,
            Math.min(1, V.dot(delta, chord) / (length * length)),
          );
          V.multiplyByScalar(chord, t, nearest);
          const distance = V.distanceSquared(delta, nearest);
          if (distance > worst) {
            worst = distance;
            split = i;
          }
        }
      }
    }
    if (split !== -1) {
      pending.push([split, last], [first, split]);
      continue;
    }
    const right = V.divideByScalar(chord, length, chord);
    const inward = V.negate(
      V.add(normals[first], normals[last], new V()),
      new V(),
    );
    const up = unit(V.cross(right, inward, new V()), "strip transverse axis");
    segments.push({
      position: V.midpoint(a, b, new V()),
      right,
      up,
      width: length,
      height: width,
    });
  }
  return segments;
}

/**
 * 沿建筑立面路径铺设的单面灯带。外侧显示连续自发光灯体，内侧沿墙面方向发光。
 * 直线、折线及曲线的采样点均可作为中心线，转角处可逐点指定立面外法线。
 * 路径和宽度在构造时固定。集合借用描述对象并管理灯体资源，移除后可再次添加。
 * 修改外观或照明属性后，按需渲染应用须调用 Scene.requestRender。
 *
 * @alias SceneGISStripLight
 * @constructor
 * @param {object} options 包含以下属性的对象。
 * @param {Cartesian3[]} options.positions 灯体中心线，至少两个不同的相邻点。球面用 ECEF，平面用世界米制坐标，也可配合 modelMatrix 输入建筑局部坐标。
 * @param {Cartesian3[]} options.normals 对应各采样点的立面外法线，须与路径切向独立。
 * @param {Matrix4} [options.modelMatrix=Matrix4.IDENTITY] 将输入点及相应法线变换到世界空间的可逆仿射变换。
 * @param {number} [options.width=0.1] 可见灯体及发光面的宽度，单位为世界米。
 * @param {number} [options.maximumChordError=0.04] 洗墙光段对采样路径允许的最大弦偏差，单位为世界米。
 * @param {Color} [options.color=Color.WHITE] 灯体及洗墙照明的线性 RGB。
 * @param {number} [options.emissiveIntensity=1] 灯体自发光倍率。
 * @param {number} [options.intensity=1] 向立面发射的 HDR 辐亮度倍率。
 * @param {number} [options.range=5] 从最近光段到接收面的有效距离，单位为米。
 * @param {boolean} [options.show=true] 是否照亮附近表面。
 * @param {boolean} [options.showEmitter=true] 是否显示自发光灯体。
 * @exception {DeveloperError} 路径、法线、尺寸与亮度须满足上述范围。
 * @example
 * lights.add(new Cesium.SceneGISStripLight({
 *   modelMatrix: buildingFrame,
 *   positions: [new Cesium.Cartesian3(0, -0.4, 5), new Cesium.Cartesian3(12, -0.4, 6)],
 *   normals: [new Cesium.Cartesian3(0, -1, 0), new Cesium.Cartesian3(0, -1, 0)],
 *   width: 0.12, intensity: 12, emissiveIntensity: 3
 * }));
 */
function SceneGISStripLight(options = Frozen.EMPTY_OBJECT) {
  const { positions, normals } = options;
  if (
    !Array.isArray(positions) ||
    positions.length < 2 ||
    normals?.length !== positions.length
  ) {
    throw new DeveloperError(
      "A strip requires at least two positions and one facade normal per position.",
    );
  }
  this._width = options.width ?? 0.1;
  const error = options.maximumChordError ?? 0.04;
  Validation.number("width", this._width, 0, false);
  Validation.number("maximumChordError", error, 0);
  const matrix = options.modelMatrix ?? Matrix4.IDENTITY;
  const normalMatrix = Matrix4.inverseTranspose(matrix, new Matrix4());
  this._points = [];
  this._normals = [];
  this._across = [];
  for (let i = 0; i < positions.length; ++i) {
    Validation.vector("position", positions[i]);
    Validation.vector("normal", normals[i]);
    const point = Matrix4.multiplyByPoint(matrix, positions[i], new V());
    const normal = Matrix4.multiplyByPointAsVector(
      normalMatrix,
      normals[i],
      new V(),
    );
    this._points.push(point);
    this._normals.push(unit(normal, "normal"));
  }
  const incoming = new V();
  const outgoing = new V();
  for (let i = 0; i < positions.length; ++i) {
    const point = this._points[i];
    if (i > 0) {
      unit(V.subtract(point, this._points[i - 1], incoming), "strip edge");
    }
    if (i + 1 < positions.length) {
      unit(V.subtract(this._points[i + 1], point, outgoing), "strip edge");
    } else {
      V.clone(V.ZERO, outgoing);
    }
    const tangent = V.add(incoming, outgoing, new V());
    this._across.push(
      unit(
        V.cross(this._normals[i], tangent, tangent),
        "strip transverse axis",
      ),
    );
  }
  this._segments = makeSegments(
    this._points,
    this._normals,
    this._width,
    error,
  );
  /**
   * 灯体与洗墙照明的线性颜色。
   * @type {Color}
   */
  this.color = Color.clone(options.color ?? Color.WHITE);
  /**
   * 灯体的非负自发光倍率。
   * @type {number}
   */
  this.emissiveIntensity = options.emissiveIntensity ?? 1;
  /**
   * 洗墙光的非负面辐亮度。
   * @type {number}
   */
  this.intensity = options.intensity ?? 1;
  /**
   * 距发光线段的正影响距离，单位为米。
   * @type {number}
   */
  this.range = options.range ?? 5;
  /**
   * 是否启用洗墙照明。
   * @type {boolean}
   */
  this.show = options.show ?? true;
  /**
   * 是否显示可见灯体。
   * @type {boolean}
   */
  this.showEmitter = options.showEmitter ?? true;
  this._validate();
}

SceneGISStripLight.prototype._validate = function () {
  Validation.emission(this);
  Validation.number("emissiveIntensity", this.emissiveIntensity, 0);
  if (typeof this.showEmitter !== "boolean") {
    throw new DeveloperError("showEmitter must be a boolean.");
  }
};

export default SceneGISStripLight;
