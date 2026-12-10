import GaussianFlattenMath from "../../../../Core/_private/Gaussian/_SceneGISGaussianFlattenMath.js";

export function projectRootBounds(flatten, boxes, radii, rawCenters) {
  const count = radii.length;
  const projected = new Float64Array(count * 3);
  const projectable = new Uint8Array(count);
  const expanded = boxes.slice();
  const center = new Float64Array(3);
  for (let root = 0; root < count; root++) {
    const j = root * 8;
    const x = rawCenters[j],
      y = rawCenters[j + 1],
      z = rawCenters[j + 2];
    const radius = radii[root];
    if (
      !GaussianFlattenMath.overlapsRegion(
        flatten,
        x,
        y,
        z,
        radius,
        radius,
        radius,
      )
    ) {
      continue;
    }
    projectable[root] = 1;
    GaussianFlattenMath.projectCenter(flatten, x, y, z, center);
    projected.set(center, 3 * root);
    for (let axis = 0; axis < 3; axis++) {
      const i = 6 * root + axis;
      expanded[i] = Math.min(expanded[i], center[axis] - radius);
      expanded[i + 3] = Math.max(expanded[i + 3], center[axis] + radius);
    }
  }
  return { flatten, projected, projectable, expanded };
}

export function centerPlanes(view, proj, W, H) {
  const fx = 0.5 * W * proj[0],
    fy = 0.5 * H * proj[5],
    planes = [];
  const forward = [-view[2], -view[6], -view[10], -view[14]];
  planes.push(forward);
  // Multiply the shared centre gate by positive forward depth before testing AABBs.
  for (const [row, limit, focal] of [
    [0, 0.6 * W + 1, fx],
    [1, 0.6 * H + 1, fy],
  ]) {
    for (const sign of [-1, 1]) {
      planes.push(
        forward.map((v, j) => limit * v + sign * focal * view[4 * j + row]),
      );
    }
  }
  return planes;
}
function positiveMaximum(box, j, p) {
  return (
    p[0] * box[j + (p[0] >= 0 ? 3 : 0)] +
    p[1] * box[j + (p[1] >= 0 ? 4 : 1)] +
    p[2] * box[j + (p[2] >= 0 ? 5 : 2)] +
    p[3]
  );
}
export function intersectsPlanes(boxes, offset, planes) {
  for (const plane of planes) {
    if (!(positiveMaximum(boxes, offset, plane) >= 0)) {
      return false;
    }
  }
  return true;
}
function guardPlanes(c, g, B) {
  const planes = centerPlanes(
    c.viewMatrix,
    c.projectionMatrix,
    c.width,
    c.height,
  );
  const forward = planes[0];
  for (let k = 1; k < 5; k++) {
    const size = k <= 2 ? c.width : c.height,
      extra = (g * size) / 2,
      L = 0.6 * size + 1 + extra;
    for (let i = 0; i < 4; i++) {
      planes[k][i] += extra * forward[i];
    }
    planes[k][3] += L * B;
  }
  forward[3] += B;
  return planes;
}
export function build(boxes, camera) {
  const planes = centerPlanes(
    camera.viewMatrix,
    camera.projectionMatrix,
    camera.width,
    camera.height,
  );
  const depths = new Float64Array(boxes.length / 6);
  const { position, direction } = camera;
  let count = 0;
  for (let i = 0; i < boxes.length; i += 6) {
    if (!intersectsPlanes(boxes, i, planes)) {
      continue;
    }
    const depth =
      ((boxes[i] + boxes[i + 3]) * 0.5 - position[0]) * direction[0] +
      ((boxes[i + 1] + boxes[i + 4]) * 0.5 - position[1]) * direction[1] +
      ((boxes[i + 2] + boxes[i + 5]) * 0.5 - position[2]) * direction[2];
    if (depth > 0) {
      depths[count++] = depth;
    }
  }
  const sorted = depths.subarray(0, count).sort();
  const median = count
    ? (sorted[(count - 1) >>> 1] + sorted[count >>> 1]) * 0.5
    : 0;
  return {
    anchor: camera,
    innerPlanes: guardPlanes(camera, 0.25, median / 2),
    outerPlanes: guardPlanes(camera, 0.5, median),
  };
}
export function contains(planes, c) {
  const p = c.position,
    d = c.direction,
    m = c.viewMatrix,
    P = c.projectionMatrix;
  const x = (1.2 + 2 / c.width) / P[0],
    y = (1.2 + 2 / c.height) / P[5];
  for (const [a, b, z, h] of planes) {
    if (a * p[0] + b * p[1] + z * p[2] + h < 0) {
      return false;
    }
    const forward = a * d[0] + b * d[1] + z * d[2];
    const rx = x * (a * m[0] + b * m[4] + z * m[8]),
      uy = y * (a * m[1] + b * m[5] + z * m[9]);
    // The minimum over the four boundary rays is D.n - |xR.n| - |yU.n|.
    if (forward - Math.abs(rx) - Math.abs(uy) < 0) {
      return false;
    }
  }
  return true;
}
// Scan-convert the clipped view volume to contiguous runs of regular-grid addresses.
// Fourier–Motzkin elimination is used only on the fixed number of frustum and extent planes.
function eliminate(rows) {
  const pos = rows.filter((r) => r[0] > 1e-10),
    neg = rows.filter((r) => r[0] < -1e-10);
  const out = rows
    .filter((r) => Math.abs(r[0]) <= 1e-10)
    .map((r) => r.slice(1));
  for (const p of pos) {
    for (const n of neg) {
      out.push(p.slice(1).map((v, i) => v / p[0] + n[i + 1] / -n[0]));
    }
  }
  return out;
}
function interval(rows, fixed) {
  let lo = -Infinity,
    hi = Infinity;
  for (const row of rows) {
    let rest = row.at(-1);
    for (let i = 0; i < fixed.length; i++) {
      rest += row[i + 1] * fixed[i];
    }
    if (row[0] > 1e-10) {
      lo = Math.max(lo, -rest / row[0]);
    } else if (row[0] < -1e-10) {
      hi = Math.min(hi, -rest / row[0]);
    } else if (rest < -1e-7) {
      return [1, 0];
    }
  }
  return [Math.ceil(lo - 1e-7), Math.floor(hi + 1e-7)];
}
export function cellRuns(view, g) {
  const d = view.direction,
    u = view.up,
    r = [
      d[1] * u[2] - d[2] * u[1],
      d[2] * u[0] - d[0] * u[2],
      d[0] * u[1] - d[1] * u[0],
    ];
  const f = (view.width * view.projectionMatrix[0]) / 2,
    fy = view.observer ? (view.height * view.projectionMatrix[5]) / 2 : f,
    w = g.width;
  const constraints = [];
  function plane(a, extra) {
    let offset = extra;
    for (let j = 0; j < 3; j++) {
      offset += a[j] * (w * 0.5 - view.position[j]);
    }
    // The center of a root may sit anywhere inside this cell.
    offset += w * 0.5 * a.reduce((n, x) => n + Math.abs(x), 0);
    constraints.push([...a.map((x) => x * w), offset]);
  }
  plane(d, w * 0.5 - view.near);
  if (Number.isFinite(view.far)) {
    plane(
      d.map((x) => -x),
      w * 0.5 + view.far,
    );
  }
  for (const [axis, t, k] of [
    [r, view.width / (2 * f), 2 / f],
    [u, view.height / (2 * fy), 2 / fy],
  ]) {
    for (const sign of [-1, 1]) {
      const a = d.map((x, j) => x * (t + k) + sign * axis[j]);
      plane(a, w * 0.5 * (Math.hypot(1, t) + k));
    }
  }
  for (let i = 0; i < 3; i++) {
    const a = [0, 0, 0];
    a[i] = 1;
    constraints.push([...a, -g.low[i]], [...a.map((v) => -v), g.high[i]]);
  }
  const yz = eliminate(constraints),
    zOnly = eliminate(yz),
    runs = [];
  const nx = g.high[0] - g.low[0] + 1,
    ny = g.high[1] - g.low[1] + 1;
  const [z0, z1] = interval(zOnly, []);
  for (let z = z0; z <= z1; z++) {
    const [y0, y1] = interval(yz, [z]);
    for (let y = y0; y <= y1; y++) {
      const [x0, x1] = interval(constraints, [y, z]);
      if (x0 > x1) {
        continue;
      }
      const slot =
        g.base + (z - g.low[2]) * ny * nx + (y - g.low[1]) * nx + x0 - g.low[0];
      runs.push({ offset: slot * 8, size: (x1 - x0 + 1) * 8 });
    }
  }
  return runs;
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function frustum(view, checkFar = false) {
  const d = view.direction,
    u = view.up,
    r = [
      d[1] * u[2] - d[2] * u[1],
      d[2] * u[0] - d[0] * u[2],
      d[0] * u[1] - d[1] * u[0],
    ];
  const f = (view.width * view.projectionMatrix[0]) / 2,
    fy = view.observer ? (view.height * view.projectionMatrix[5]) / 2 : f,
    tx = view.width / (2 * f),
    ty = view.height / (2 * fy);
  const planes = [
    d,
    ...[
      [r, tx, 1],
      [r, tx, -1],
      [u, ty, 1],
      [u, ty, -1],
    ].map(([a, t, sign]) => d.map((v, k) => v * t + a[k] * sign)),
  ];
  const offsets = planes.map((v) => dot(v, view.position)),
    norms = planes.map((v) => Math.hypot(...v));
  return {
    sphere(x, y, z, b) {
      const depth = x * d[0] + y * d[1] + z * d[2] - offsets[0];
      if (depth + b < view.near || (checkFar && depth - b > view.far)) {
        return false;
      }
      const horizontalMargin = (2 / f) * Math.max(0, depth);
      const verticalMargin = view.observer
        ? (2 / fy) * Math.max(0, depth)
        : horizontalMargin;
      for (let i = 1; i < 5; i++) {
        const v = planes[i];
        const margin = i < 3 ? horizontalMargin : verticalMargin;
        if (
          x * v[0] + y * v[1] + z * v[2] - offsets[i] + norms[i] * b + margin <
          0
        ) {
          return false;
        }
      }
      return true;
    },
  };
}

/** @private */
export default {
  centerPlanes,
  intersectsPlanes,
  build,
  contains,
  cellRuns,
  frustum,
};
