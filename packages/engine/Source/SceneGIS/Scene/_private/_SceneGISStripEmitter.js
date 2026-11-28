import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import Geometry from "../../../Core/Geometry.js";
import GeometryAttribute from "../../../Core/GeometryAttribute.js";
import GeometryInstance from "../../../Core/GeometryInstance.js";
import IndexDatatype from "../../../Core/IndexDatatype.js";
import Matrix4 from "../../../Core/Matrix4.js";
import PrimitiveType from "../../../Core/PrimitiveType.js";
import Material from "../../../Scene/Material.js";
import MaterialAppearance from "../../../Scene/MaterialAppearance.js";
import Primitive from "../../../Scene/Primitive.js";

/** @private */
function createStripEmitter(strip) {
  const count = strip._points.length;
  const positions = new Float64Array(count * 6);
  const normals = new Float32Array(count * 6);
  const indices = IndexDatatype.createTypedArray(2 * count, (count - 1) * 6);
  const anchor = strip._points[0];
  const center = new Cartesian3();
  const edge = new Cartesian3();
  for (let i = 0; i < count; ++i) {
    Cartesian3.subtract(strip._points[i], anchor, center);
    for (let j = 0; j < 2; ++j) {
      Cartesian3.multiplyByScalar(
        strip._across[i],
        strip._width * (j - 0.5),
        edge,
      );
      Cartesian3.add(center, edge, edge);
      Cartesian3.pack(edge, positions, i * 6 + j * 3);
      Cartesian3.pack(strip._normals[i], normals, i * 6 + j * 3);
    }
    if (i + 1 < count) {
      const k = i * 2;
      indices.set([k, k + 2, k + 1, k + 1, k + 2, k + 3], i * 6);
    }
  }
  const geometry = new Geometry({
    attributes: {
      position: new GeometryAttribute({
        componentDatatype: ComponentDatatype.DOUBLE,
        componentsPerAttribute: 3,
        values: positions,
      }),
      normal: new GeometryAttribute({
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
        values: normals,
      }),
    },
    indices,
    primitiveType: PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(positions),
  });
  return new Primitive({
    show: strip.showEmitter,
    geometryInstances: new GeometryInstance({
      geometry,
      modelMatrix: Matrix4.fromTranslation(anchor),
    }),
    asynchronous: false,
    allowPicking: false,
    appearance: new MaterialAppearance({
      flat: true,
      translucent: false,
      materialSupport: MaterialAppearance.MaterialSupport.BASIC,
      material: new Material({
        fabric: {
          type: "SceneGISStripEmission",
          uniforms: { radiance: new Cartesian3() },
          components: {
            diffuse: "vec3(0.0)",
            emission: "radiance",
            alpha: "1.0",
          },
        },
      }),
    }),
  });
}

export default createStripEmitter;
