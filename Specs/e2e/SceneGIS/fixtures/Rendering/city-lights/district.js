import * as C from "/Build/CesiumUnminified/index.js";
import { random, shops } from "./atlas.js";
import CityMesh from "./mesh.js";

const pitch = 64;
export const sectorBlocks = 2;
const V = C.Cartesian3;
const amber = new C.Color(1, 0.69, 0.4),
  ivory = new C.Color(1, 0.86, 0.65);
const sodium = new C.Color(1, 0.65, 0.32);
const ice = new C.Color(0.55, 0.79, 1);
const colors = shops.map((s) => C.Color.fromCssColorString(s[2]));

function streetLamp(mesh, lights, x, y, nx, ny) {
  const hx = x + 2.6 * nx,
    hy = y + 2.6 * ny;
  mesh.box(x, y, 0.18, 0.36, 0.36, 0.65, "dark");
  mesh.beam([x, y, 0.8], [x, y, 6.5], 0.11, "metal");
  mesh.beam([x, y, 6.45], [x + nx * 0.65, y + ny * 0.65, 7.1], 0.1, "metal");
  mesh.beam(
    [x + nx * 0.65, y + ny * 0.65, 7.1],
    [hx, hy, 7.15],
    0.085,
    "metal",
  );
  const w = nx ? 1.05 : 0.53,
    d = ny ? 1.05 : 0.53;
  mesh.box(hx, hy, 7, w, d, 0.23, "dark");
  mesh.box(hx, hy, 6.96, w * 0.86, d * 0.82, 0.09, "warm");
  mesh.quad(
    [hx - w * 0.43, hy + d * 0.41, 6.96],
    [hx + w * 0.43, hy + d * 0.41, 6.96],
    [hx + w * 0.43, hy - d * 0.41, 6.96],
    [hx - w * 0.43, hy - d * 0.41, 6.96],
    "warm",
  );
  lights.road.push(
    new C.SceneGISSpotLight({
      position: new V(hx, hy, 6.91),
      direction: new V(nx * 0.14, ny * 0.14, -1),
      color: nx ? sodium : ivory,
      intensity: 960,
      range: 22,
      radius: 0.28,
      innerConeAngle: 0.38,
      outerConeAngle: 1.02,
    }),
  );
}

function roads(mesh, x, y) {
  for (let j = 0; j < 4; ++j) {
    for (let i = 0; i < 4; ++i) {
      mesh.ground(x + 8 + i * 16, y + 8 + j * 16, 0, 16, 16, "asphalt");
    }
  }
  // Two through roads share each intersection with the adjacent sectors.
  for (const sign of [-1, 1]) {
    mesh.ground(x + 32, y + sign * 0.14, 0.016, 40, 0.115, "yellow");
    mesh.ground(x + sign * 0.14, y + 32, 0.016, 0.115, 40, "yellow");
    for (let i = 0; i < 5; ++i) {
      mesh.ground(x + 16 + i * 8, y + sign * 3.65, 0.016, 3.3, 0.12, "paint");
      mesh.ground(x + sign * 3.65, y + 16 + i * 8, 0.016, 0.12, 3.3, "paint");
    }
    for (let i = -6; i <= 6; ++i) {
      mesh.ground(x + sign * 9.7, y + i, 0.024, 2.65, 0.46, "paint");
      mesh.ground(x + i, y + sign * 9.7, 0.024, 0.46, 2.65, "paint");
    }
  }
  const low = 8,
    high = 56,
    cut = 2.4;
  const outline = [
    [low + cut, low],
    [high - cut, low],
    [high, low + cut],
    [high, high - cut],
    [high - cut, high],
    [low + cut, high],
    [low, high - cut],
    [low, low + cut],
  ];
  for (let i = 0; i < outline.length; ++i) {
    const a = outline[i],
      b = outline[(i + 1) % outline.length];
    mesh.quad(
      [x + a[0], y + a[1], 0],
      [x + b[0], y + b[1], 0],
      [x + b[0], y + b[1], 0.22],
      [x + a[0], y + a[1], 0.22],
      "curb",
    );
    // Each strip reaches the inner square while retaining a bevel at the corners.
    const inset = ([u, v]) => [
      x + 32 + (u - 32) * 0.8,
      y + 32 + (v - 32) * 0.8,
      0.22,
    ];
    const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const n = Math.ceil(length / 7);
    for (let j = 0; j < n; ++j) {
      const p = [
        a[0] + ((b[0] - a[0]) * j) / n,
        a[1] + ((b[1] - a[1]) * j) / n,
      ];
      const q = [
        a[0] + ((b[0] - a[0]) * (j + 1)) / n,
        a[1] + ((b[1] - a[1]) * (j + 1)) / n,
      ];
      mesh.quad(
        [x + p[0], y + p[1], 0.22],
        [x + q[0], y + q[1], 0.22],
        inset(q),
        inset(p),
        "paving",
      );
    }
  }
  mesh.ground(x + 32, y + 32, 0.21, 38.5, 38.5, "deck");
}

function car(mesh, x, y, alongX, tint) {
  const p = (u, v, z) => [x + (alongX ? u : -v), y + (alongX ? v : u), z];
  const box = (u, v, z, w, d, h, side, top) =>
    mesh.box(...p(u, v, z), alongX ? w : d, alongX ? d : w, h, side, top);
  const quad = (a, b, c, d, cell) =>
    mesh.quad(p(...a), p(...b), p(...c), p(...d), cell);
  box(0, 0, 0.31, 4.34, 1.76, 0.47, tint);
  box(0.04, 0, 0.78, 4.15, 1.7, 0.09, tint);
  const left = -1.42,
    right = 1.04,
    rearRoof = -0.94,
    frontRoof = 0.41;
  quad(
    [right, -0.8, 0.87],
    [right, 0.8, 0.87],
    [frontRoof, 0.68, 1.46],
    [frontRoof, -0.68, 1.46],
    "carGlass",
  );
  quad(
    [left, 0.8, 0.87],
    [left, -0.8, 0.87],
    [rearRoof, -0.68, 1.46],
    [rearRoof, 0.68, 1.46],
    "carGlass",
  );
  quad(
    [rearRoof, -0.68, 1.46],
    [frontRoof, -0.68, 1.46],
    [frontRoof, 0.68, 1.46],
    [rearRoof, 0.68, 1.46],
    tint,
  );
  for (const sign of [-1, 1]) {
    const glass = [
      [left, sign * 0.8, 0.87],
      [right, sign * 0.8, 0.87],
      [frontRoof, sign * 0.68, 1.46],
      [rearRoof, sign * 0.68, 1.46],
    ];
    if (sign > 0) {
      glass.reverse();
    }
    quad(...glass, "carGlass");
    mesh.beam(
      p(-0.38, sign * 0.8, 0.87),
      p(-0.36, sign * 0.69, 1.46),
      0.046,
      "dark",
    );
    box(0.74, sign * 0.88, 0.9, 0.21, 0.14, 0.11, tint);
    for (const axle of [-1.35, 1.34]) {
      mesh.beam(
        p(axle, sign * 0.75, 0.36),
        p(axle, sign * 0.91, 0.36),
        0.34,
        "dark",
      );
      const ring = (k, rad) =>
        p(
          axle + rad * Math.cos((k * Math.PI) / 4),
          sign * 0.918,
          0.36 + rad * Math.sin((k * Math.PI) / 4),
        );
      for (let k = 0; k < 8; ++k) {
        const face = [
          ring(k, 0.33),
          ring(k + 1, 0.33),
          ring(k + 1, 0.17),
          ring(k, 0.17),
        ];
        if (sign > 0) {
          face.reverse();
        }
        mesh.quad(...face, "dark");
      }
      box(axle, sign * 0.918, 0.25, 0.23, 0.014, 0.22, "metal");
    }
    box(2.17, sign * 0.62, 0.62, 0.05, 0.41, 0.13, "white");
    box(-2.17, sign * 0.64, 0.63, 0.05, 0.3, 0.13, "red");
  }
  box(2.174, 0, 0.49, 0.045, 0.67, 0.16, "dark");
  box(-2.174, 0, 0.49, 0.045, 0.44, 0.16, "paint");
}

function frontage(
  mesh,
  lights,
  x,
  y,
  nx,
  ny,
  span,
  shop,
  style,
  r,
  blade,
  landmark,
) {
  const tx = -ny,
    ty = nx;
  const pt = (u, d, z) => [x + tx * u + nx * d, y + ty * u + ny * d, z];
  const panel = (u, offset, z, w, h, cell) => {
    const p = pt(u, offset, z);
    mesh.wall(p[0], p[1], z, nx, ny, w, h, cell);
  };
  const box = (u, offset, z, w, d, h, c, top) => {
    const p = pt(u, offset, z);
    mesh.box(p[0], p[1], z, nx ? d : w, nx ? w : d, h, c, top);
  };
  panel(0, 0.025, 0.38, span - 0.6, 3.14, `store${shop}`);
  const signWidth = span * 0.49;
  box(0, 0.2, 3.36, span + 0.25, 0.48, 1.4, "dark", "trim");
  panel(0, 0.453, 3.43, signWidth, 1.18, `sign${shop}`);
  box(0, 0.69, 3.16, span * 0.94, 1.48, 0.2, "metal", "roof");
  mesh.quad(
    pt(-span * 0.47, -0.05, 3.16),
    pt(span * 0.47, -0.05, 3.16),
    pt(span * 0.47, 1.43, 3.16),
    pt(-span * 0.47, 1.43, 3.16),
    "metal",
  );
  panel(
    0,
    1.439,
    3.19,
    span * 0.88,
    0.055,
    shop % 3 === 0 ? "rose" : shop % 3 === 1 ? "mint" : "warm",
  );
  lights.neon.push(
    new C.SceneGISRectAreaLight({
      position: new V(...pt(0, 0.5, 4.02)),
      direction: new V(nx, ny, -0.25),
      up: V.UNIT_Z,
      width: signWidth,
      height: 1.0,
      color: colors[shop],
      intensity: 6.5,
      range: 10,
      emitterPixelSize: 0,
    }),
  );
  for (const sign of [-1, 1]) {
    const u = sign * (span * 0.43);
    box(u, 0.15, 0.35, 0.43, 0.31, 2.8, "trim");
    box(u, 0.36, 2.16, 0.27, 0.15, 0.58, "warm");
    lights.decor.push(
      new C.SceneGISPointLight({
        position: new V(...pt(u, 0.47, 2.45)),
        color: amber,
        intensity: 32 + r() * 10,
        range: 6.2,
        radius: 0.17,
        emitterPixelSize: 0,
      }),
    );
    const down = pt(sign * span * 0.21, 1.09, 3.09);
    const uLamp = sign * span * 0.21;
    mesh.quad(
      pt(uLamp - 0.11, 0.98, 3.13),
      pt(uLamp + 0.11, 0.98, 3.13),
      pt(uLamp + 0.11, 1.2, 3.13),
      pt(uLamp - 0.11, 1.2, 3.13),
      "white",
    );
    lights.decor.push(
      new C.SceneGISSpotLight({
        position: new V(...down),
        direction: new V(nx * 0.1, ny * 0.1, -1),
        color: ivory,
        intensity: 52,
        range: 6.5,
        radius: 0.12,
        innerConeAngle: 0.31,
        outerConeAngle: 0.83,
        emitterPixelSize: 0,
      }),
    );
  }
  const uplight = pt(span * 0.38, 0.9, 0.31);
  mesh.box(uplight[0], uplight[1], 0.22, 0.38, 0.38, 0.12, "dark", "white");
  lights.decor.push(
    new C.SceneGISSpotLight({
      position: new V(...uplight),
      direction: new V(-nx * 0.2, -ny * 0.2, 1),
      color: style % 3 === 0 ? ice : ivory,
      intensity: 120,
      range: 13,
      radius: 0.15,
      innerConeAngle: 0.2,
      outerConeAngle: 0.53,
      emitterPixelSize: 0,
    }),
  );
  if (blade) {
    const u = span * 0.34,
      d = 1.07,
      h = 4.9;
    box(u, d, 5.0, 0.2, 1.55, h, "metal");
    for (const side of [-1, 1]) {
      const p = pt(u + side * 0.106, d, 5.04);
      mesh.wall(
        p[0],
        p[1],
        p[2],
        side * tx,
        side * ty,
        1.49,
        h - 0.08,
        `blade${shop}`,
      );
    }
  }
  if (landmark && shop === 0) {
    // The cinema's illuminated reader board and brass ribs wrap the corner.
    box(0, 1.02, 4.8, span + 0.45, 2.1, 1.18, "bronze", "roof");
    panel(0, 2.08, 4.91, span * 0.33, 0.88, "marquee");
    panel(0, 2.09, 5.83, span, 0.085, "warm");
    for (let u = -span * 0.44; u < span * 0.45; u += 0.55) {
      panel(u, 2.09, 4.82, 0.12, 0.1, "warm");
    }
    for (const u of [-span * 0.36, 0, span * 0.36]) {
      for (const side of [-1, 1]) {
        box(u + side * 0.24, 0.19, 6, 0.2, 0.42, 8.6, "stone", "bronze");
      }
    }
    for (const z of [6.2, 12.8, 13.15, 13.5]) {
      box(0, 0.14, z, span + 0.15, 0.42, 0.12, "bronze");
    }
  } else if (landmark && shop === 2) {
    for (const u of [-span * 0.43, -span * 0.11, span * 0.11, span * 0.43]) {
      box(u, 0.19, 5.55, 0.38, 0.4, 23.8, "stone", "bronze");
      panel(u, 0.401, 5.8, 0.045, 12.5, "warm");
    }
  }
}

function upperFloors(mesh, x, y, w, d, z, floors, style) {
  let floor = 0;
  while (floor < floors) {
    const count = Math.min(4, floors - floor),
      h = count * 3.15;
    const cell = `facade${style}`;
    mesh.wall(x, y - d / 2, z, 0, -1, w, h, cell);
    mesh.wall(x + w / 2, y, z, 1, 0, d, h, cell);
    mesh.wall(x, y + d / 2, z, 0, 1, w, h, cell);
    mesh.wall(x - w / 2, y, z, -1, 0, d, h, cell);
    z += h;
    floor += count;
  }
  mesh.ground(x, y, z, w, d, "roof");
  mesh.box(x, y, z, w + 0.24, d + 0.24, 0.3, "trim", "roof");
  return z + 0.3;
}

function cornerStrip(lights, x, y, w, d, sx, sy, z, color) {
  const positions = [],
    normals = [];
  const cx = x + sx * (w / 2 - 0.65),
    cy = y + sy * (d / 2 - 0.65),
    radius = 1.03;
  positions.push(new V(x - sx * w * 0.36, cy + sy * radius, z));
  normals.push(new V(0, sy, 0));
  for (let k = 0; k <= 8; ++k) {
    const a = (k * Math.PI) / 16,
      n = new V(sx * Math.sin(a), sy * Math.cos(a), 0);
    normals.push(n);
    positions.push(new V(cx + radius * n.x, cy + radius * n.y, z));
  }
  positions.push(new V(cx + sx * radius, y - sy * d * 0.36, z));
  normals.push(new V(sx, 0, 0));
  lights.neon.push(
    new C.SceneGISStripLight({
      positions,
      normals,
      width: 0.14,
      color,
      range: 5.5,
      intensity: 9,
      emissiveIntensity: 3.4,
    }),
  );
}

function building(mesh, lights, bx, by, i, j, ix, iy, r) {
  const sx = i ? 1 : -1,
    sy = j ? 1 : -1;
  const x = bx + (i ? 42.6 : 21.4),
    y = by + (j ? 42.6 : 21.4);
  const w = 17.5 + r() * 3,
    d = 17.5 + r() * 3;
  const landmark =
    ix >= -1 &&
    ix <= 0 &&
    iy >= -1 &&
    iy <= 0 &&
    (ix === 0 ? i === 0 : i === 1) &&
    (iy === 0 ? j === 0 : j === 1);
  const style = Math.floor(r() * 8),
    shop = landmark
      ? ix === 0
        ? iy === 0
          ? 0
          : 1
        : iy === 0
          ? 2
          : 3
      : Math.floor(r() * shops.length);
  const second = landmark
    ? shop
    : (shop + 1 + Math.floor(r() * 9)) % shops.length;
  const floors = landmark
    ? shop === 2
      ? 13
      : shop === 0
        ? 4
        : 7
    : 3 + Math.floor(r() * 8);
  const tower = landmark ? shop === 2 : r() < 0.27;
  mesh.box(x, y, 0.22, w, d, 4.7, "dark");
  frontage(
    mesh,
    lights,
    x + (sx * w) / 2,
    y,
    sx,
    0,
    d,
    shop,
    style,
    r,
    landmark || r() < 0.4,
    landmark,
  );
  frontage(
    mesh,
    lights,
    x,
    y + (sy * d) / 2,
    0,
    sy,
    w,
    second,
    style,
    r,
    landmark || r() < 0.31,
    landmark,
  );
  let roof = upperFloors(mesh, x, y, w, d, 4.92, floors, style);
  if (tower) {
    roof = upperFloors(
      mesh,
      x,
      y,
      w * 0.8,
      d * 0.8,
      roof,
      4 + Math.floor(r() * 4),
      (style + 2) % 8,
    );
  }
  mesh.box(
    x + w * 0.16,
    y - d * 0.1,
    roof,
    w * 0.3,
    d * 0.25,
    2.4,
    "vent",
    "roof",
  );
  mesh.box(x - w * 0.19, y + d * 0.16, roof, 2.5, 2.2, 0.85, "metal", "vent");
  if (landmark) {
    const stripHeight = shop === 0 ? 6.1 : 5.07;
    cornerStrip(lights, x, y, w, d, sx, sy, stripHeight, colors[shop]);
    cornerStrip(lights, x, y, w, d, sx, sy, stripHeight + 0.41, colors[shop]);
  }
}

function tree(mesh, x, y, r) {
  mesh.box(x, y, 0.22, 1.45, 1.45, 0.12, "curb", "bark");
  mesh.beam([x, y, 0.34], [x + 0.12, y, 3.6], 0.13, "bark");
  const height = 4.8 + r(),
    angle = r() * Math.PI * 2;
  for (let l = 0; l < 3; ++l) {
    const a = angle + (l * Math.PI * 2) / 3,
      cx = x + Math.cos(a) * 0.64,
      cy = y + Math.sin(a) * 0.64;
    const z = height - (l === 0 ? 0 : 0.55);
    mesh.beam([x + 0.1, y, 2.7], [cx, cy, z], 0.08, "bark");
    const rings = [
      [0.2, -1.7],
      [1.23, -1.04],
      [1.53, 0.02],
      [1.12, 1.04],
      [0.11, 1.55],
    ];
    const sides = 6;
    const offsets = Array.from({ length: sides }, () => 0.85 + r() * 0.27);
    const ring = (level, k) => {
      const [rad, dz] = rings[level],
        t = a + (k * Math.PI * 2) / sides + level * 0.18;
      return [
        cx + rad * Math.cos(t) * offsets[k % sides],
        cy + rad * Math.sin(t) * offsets[k % sides],
        z + dz,
      ];
    };
    for (let j = 0; j < rings.length - 1; ++j) {
      for (let k = 0; k < sides; ++k) {
        mesh.quad(
          ring(j, k),
          ring(j, k + 1),
          ring(j + 1, k + 1),
          ring(j + 1, k),
          j === 0 ? "leafShade" : j > 1 && k % 3 === 0 ? "leafTips" : "leaves",
        );
      }
    }
  }
}

function crossingSignal(mesh, x, y, sx, sy) {
  mesh.beam([x, y, 0.22], [x, y, 5.05], 0.11, "metal");
  mesh.beam([x, y, 5.04], [x + sx * 3.2, y, 5.04], 0.09, "metal");
  const lx = x + sx * 3.15;
  mesh.box(lx, y, 4.12, 0.4, 0.31, 1.02, "dark");
  for (let i = 0; i < 3; ++i) {
    mesh.wall(
      lx,
      y + sy * 0.16,
      4.22 + i * 0.28,
      0,
      sy,
      0.21,
      0.19,
      i === (sx === sy ? 0 : 2) ? (i === 0 ? "mint" : "red") : "glass",
    );
  }
}

export function buildSector(gx, gy, cells, appearance) {
  const mesh = new CityMesh(cells);
  const lights = { road: [], decor: [], neon: [] };
  for (let j = 0; j < sectorBlocks; ++j) {
    for (let i = 0; i < sectorBlocks; ++i) {
      const ix = gx * sectorBlocks + i,
        iy = gy * sectorBlocks + j,
        x = ix * pitch,
        y = iy * pitch;
      const r = random(
        Math.imul(ix + 31, 73856093) ^ Math.imul(iy + 41, 19349663),
      );
      roads(mesh, x, y);
      streetLamp(mesh, lights, x + 30, y + 8.6, 0, -1);
      streetLamp(mesh, lights, x + 34, y + 55.4, 0, 1);
      streetLamp(mesh, lights, x + 8.6, y + 35, -1, 0);
      streetLamp(mesh, lights, x + 55.4, y + 29, 1, 0);
      for (let b = 0; b < 2; ++b) {
        for (let a = 0; a < 2; ++a) {
          building(mesh, lights, x, y, a, b, ix, iy, r);
        }
      }
      car(mesh, x + 20 + r() * 12, y + 6.65, true, r() > 0.5 ? "taxi" : "car");
      car(
        mesh,
        x + 6.7,
        y + 24 + r() * 15,
        false,
        r() > 0.5 ? "redCar" : "car",
      );
      tree(mesh, x + 41, y + 9.7, r);
      tree(mesh, x + 9.7, y + 20, r);
      if (ix >= -1 && ix <= 0 && iy >= -1 && iy <= 0) {
        const sx = ix === 0 ? 1 : -1,
          sy = iy === 0 ? 1 : -1;
        crossingSignal(mesh, sx * 9.6, sy * 9.2, -sx, -sy);
      }
    }
  }
  return { gx, gy, lights, primitive: mesh.primitive(appearance) };
}

export function environment(cells, appearance) {
  const mesh = new CityMesh(cells);
  mesh.ground(0, 0, -0.08, 64000, 64000, "outer");
  for (let i = 0; i < 24; ++i) {
    const a = (i * Math.PI) / 12,
      b = ((i + 1) * Math.PI) / 12,
      r = 24000;
    mesh.quad(
      [r * Math.cos(b), r * Math.sin(b), -80],
      [r * Math.cos(a), r * Math.sin(a), -80],
      [r * Math.cos(a), r * Math.sin(a), 16000],
      [r * Math.cos(b), r * Math.sin(b), 16000],
      "sky",
    );
  }
  mesh.quad(
    [-24000, -24000, 16000],
    [-24000, 24000, 16000],
    [24000, 24000, 16000],
    [24000, -24000, 16000],
    "zenith",
  );
  return mesh.primitive(appearance);
}
