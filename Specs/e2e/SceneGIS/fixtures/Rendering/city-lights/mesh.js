import * as C from "/Build/CesiumUnminified/index.js";

// Batch one sector into an indexed, textured mesh. Coordinates are local metres.
export default class CityMesh {
  constructor(cells) {
    this.cells = cells;
    this.positions = [];
    this.normals = [];
    this.uv = [];
    this.indices = [];
  }

  quad(a, b, c, d, cell) {
    const k = this.positions.length / 3;
    const ax = b[0] - a[0],
      ay = b[1] - a[1],
      az = b[2] - a[2];
    const bx = d[0] - a[0],
      by = d[1] - a[1],
      bz = d[2] - a[2];
    const nx = ay * bz - az * by,
      ny = az * bx - ax * bz,
      nz = ax * by - ay * bx;
    const inv = 1 / Math.hypot(nx, ny, nz);
    this.positions.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; ++i) {
      this.normals.push(nx * inv, ny * inv, nz * inv);
    }
    const [u0, v0, u1, v1] = this.cells[cell];
    this.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    this.indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }

  wall(x, y, z, nx, ny, w, h, cell) {
    const dx = (-ny * w) / 2,
      dy = (nx * w) / 2;
    this.quad(
      [x - dx, y - dy, z],
      [x + dx, y + dy, z],
      [x + dx, y + dy, z + h],
      [x - dx, y - dy, z + h],
      cell,
    );
  }

  ground(x, y, z, w, d, cell) {
    const l = x - w / 2,
      r = x + w / 2,
      b = y - d / 2,
      t = y + d / 2;
    this.quad([l, b, z], [r, b, z], [r, t, z], [l, t, z], cell);
  }

  box(x, y, z, w, d, h, side, top = side) {
    this.wall(x, y - d / 2, z, 0, -1, w, h, side);
    this.wall(x + w / 2, y, z, 1, 0, d, h, side);
    this.wall(x, y + d / 2, z, 0, 1, w, h, side);
    this.wall(x - w / 2, y, z, -1, 0, d, h, side);
    this.ground(x, y, z + h, w, d, top);
  }

  beam(a, b, r, cell) {
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    const horizontal = Math.hypot(dx, dy);
    const ux = horizontal ? -dy / horizontal : 1,
      uy = horizontal ? dx / horizontal : 0;
    const vx = (-dz * uy) / len,
      vy = (dz * ux) / len,
      vz = (dx * uy - dy * ux) / len;
    const ring = (p, k) => [
      p[0] + (ux * Math.cos(k) + vx * Math.sin(k)) * r,
      p[1] + (uy * Math.cos(k) + vy * Math.sin(k)) * r,
      p[2] + vz * Math.sin(k) * r,
    ];
    for (let i = 0; i < 6; ++i) {
      const t = (i * Math.PI) / 3,
        next = ((i + 1) * Math.PI) / 3;
      this.quad(ring(a, t), ring(a, next), ring(b, next), ring(b, t), cell);
    }
  }

  primitive(appearance) {
    const values = new Float64Array(this.positions);
    const attribute = (componentDatatype, componentsPerAttribute, values) =>
      new C.GeometryAttribute({
        componentDatatype,
        componentsPerAttribute,
        values,
      });
    const geometry = new C.Geometry({
      attributes: {
        position: attribute(C.ComponentDatatype.DOUBLE, 3, values),
        normal: attribute(
          C.ComponentDatatype.FLOAT,
          3,
          new Float32Array(this.normals),
        ),
        st: attribute(C.ComponentDatatype.FLOAT, 2, new Float32Array(this.uv)),
      },
      indices: C.IndexDatatype.createTypedArray(
        values.length / 3,
        this.indices,
      ),
      primitiveType: C.PrimitiveType.TRIANGLES,
      boundingSphere: C.BoundingSphere.fromVertices(values),
    });
    return new C.Primitive({
      geometryInstances: new C.GeometryInstance({ geometry }),
      appearance,
      asynchronous: false,
      allowPicking: false,
      compressVertices: true,
    });
  }
}
