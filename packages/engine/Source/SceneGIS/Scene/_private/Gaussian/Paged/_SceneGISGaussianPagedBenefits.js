import GaussianFlattenMath from "../../../../Core/_private/Gaussian/_SceneGISGaussianFlattenMath.js";

// Stable linear radix sort of the full float depth, then emit far to near.
function depthOrder(depth, n) {
  const bits = new Uint32Array(depth.buffer, depth.byteOffset, n);
  let ids = new Uint32Array(n),
    output = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    ids[i] = i;
  }
  for (const shift of [0, 16]) {
    const counts = new Uint32Array(65536);
    for (let i = 0; i < n; i++) {
      counts[(bits[ids[i]] >>> shift) & 65535]++;
    }
    let sum = 0;
    for (let i = 0; i < counts.length; i++) {
      const k = counts[i];
      counts[i] = sum;
      sum += k;
    }
    for (let i = 0; i < n; i++) {
      const j = ids[i];
      output[counts[(bits[j] >>> shift) & 65535]++] = j;
    }
    [output, ids] = [ids, output];
  }
  return ids;
}
// Fractions are 8-bit offline residual masses. The extents encode two standard deviations.
const extent = Float64Array.from(
  { length: 256 },
  (_, code) => 2 * 2 ** ((code - 255) / 16),
);

function needsLayerRange(s, coverage) {
  return (
    coverage < 1 &&
    (s.cx - s.ax < 0 ||
      s.cy - s.ay < 0 ||
      s.cx + s.ax > 2 * s.hx ||
      s.cy + s.ay > 2 * s.hy)
  );
}

function axisOverlap(center, radius, near, far, slope) {
  const lo = center - radius,
    hi = center + radius;
  const min = lo / (lo < 0 ? near : far),
    max = hi / (hi > 0 ? near : far);
  if (max === min) {
    return Math.abs(min) <= slope ? 1 : 0;
  }
  return (
    Math.max(0, Math.min(max, slope) - Math.max(min, -slope)) / (max - min)
  );
}
function visibleWeight(s, x, y, z, ex, ey, ez) {
  const v = s.v;
  x -= v.position[0];
  y -= v.position[1];
  z -= v.position[2];
  const d = v.direction,
    r = s.right,
    u = v.up;
  const depth = x * d[0] + y * d[1] + z * d[2];
  const dz = ex * Math.abs(d[0]) + ey * Math.abs(d[1]) + ez * Math.abs(d[2]);
  const near = Math.max(v.near, depth - dz);
  const far = Math.min(v.far, depth + dz);
  if (far < near) {
    return 0;
  }
  const horizontal = axisOverlap(
    x * r[0] + y * r[1] + z * r[2],
    ex * Math.abs(r[0]) + ey * Math.abs(r[1]) + ez * Math.abs(r[2]),
    near,
    far,
    s.hx / s.f,
  );
  const vertical = axisOverlap(
    x * u[0] + y * u[1] + z * u[2],
    ex * Math.abs(u[0]) + ey * Math.abs(u[1]) + ez * Math.abs(u[2]),
    near,
    far,
    s.hy / s.fy,
  );
  return (
    horizontal * vertical * (s.f / Math.max(v.near, depth)) ** 2 * s.pixelAspect
  );
}

function flattenLayerWeight(s, data, level) {
  const at = level * 6;
  const bound = s.residualRadius;
  const unit = bound / 127;
  const source = s.roots.f;
  const i = s.offset;
  const x = source[i] + unit * (data[at] - 128);
  const y = source[i + 1] + unit * (data[at + 1] - 128);
  const z = source[i + 2] + unit * (data[at + 2] - 128);
  const ex = bound * extent[data[at + 3]];
  const ey = bound * extent[data[at + 4]];
  const ez = bound * extent[data[at + 5]];
  const original = visibleWeight(s, x, y, z, ex, ey, ez);
  let projected = 0;
  const flatten = s.flatten;
  if (GaussianFlattenMath.overlapsRegion(flatten, x, y, z, ex, ey, ez)) {
    const center = s.residualCenter;
    GaussianFlattenMath.projectCenter(flatten, x, y, z, center);
    const { matrix } = flatten;
    const nx = matrix[2],
      ny = matrix[6],
      nz = matrix[10];
    const xy = Math.abs(nx * ny),
      xz = Math.abs(nx * nz),
      yz = Math.abs(ny * nz);
    projected = visibleWeight(
      s,
      center[0],
      center[1],
      center[2],
      Math.abs(1 - nx * nx) * ex + xy * ey + xz * ez,
      xy * ex + Math.abs(1 - ny * ny) * ey + yz * ez,
      xz * ex + yz * ey + Math.abs(1 - nz * nz) * ez,
    );
  }
  return Math.max(
    s.residualScale * s.proxyFraction,
    original,
    projected,
    s.projectedSupport,
  );
}

function component(s, data, at) {
  const bound = s.residualRadius,
    unit = bound / 127;
  const x = unit * (data[at] - 128),
    y = unit * (data[at + 1] - 128),
    z = unit * (data[at + 2] - 128);
  const ex = bound * extent[data[at + 3]],
    ey = bound * extent[data[at + 4]],
    ez = bound * extent[data[at + 5]];
  const d = s.v.direction,
    r = s.right,
    u = s.v.up;
  const depth = s.rootDepth + x * d[0] + y * d[1] + z * d[2];
  const dz = ex * Math.abs(d[0]) + ey * Math.abs(d[1]) + ez * Math.abs(d[2]);
  if (depth + dz <= s.v.near || (s.v.observer && depth - dz > s.v.far)) {
    return 0;
  }
  const near = Math.max(s.v.near, depth - dz),
    far = s.v.observer ? Math.min(s.v.far, depth + dz) : depth + dz;
  const horizontal = axisOverlap(
    s.rootX + x * r[0] + y * r[1] + z * r[2],
    ex * Math.abs(r[0]) + ey * Math.abs(r[1]) + ez * Math.abs(r[2]),
    near,
    far,
    s.hx / s.f,
  );
  if (horizontal === 0) {
    return 0;
  }
  return (
    horizontal *
    axisOverlap(
      s.rootY + x * u[0] + y * u[1] + z * u[2],
      ex * Math.abs(u[0]) + ey * Math.abs(u[1]) + ez * Math.abs(u[2]),
      near,
      far,
      s.hy / s.fy,
    )
  );
}
function layerWeight(s, data, level) {
  if (s.mayFlatten) {
    return flattenLayerWeight(s, data, level);
  }
  if (s.proxyFraction >= 1) {
    return s.residualScale;
  }
  return (
    s.residualScale * Math.max(s.proxyFraction, component(s, data, level * 6))
  );
}
const LEAF = 0xffffffff;
const bounds = Float64Array.from({ length: 256 }, (_, i) => 2 ** (i / 6 - 18));
const scales = Float64Array.from({ length: 65536 }, (_, h) => {
  const e = (h >> 10) & 31,
    m = h & 1023;
  return Math.exp(
    (h & 32768 ? -1 : 1) *
      (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15)),
  );
});
const levels = [1, 0.75, 0.5, 0.25, 0.1, 0.03, 0.01];
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

class Selection {
  constructor(view, packedRoots) {
    this.v = view;

    this.right = cross(view.direction, view.up);
    this.f = 0.5 * view.width * view.projectionMatrix[0];
    this.fy = view.observer
      ? 0.5 * view.height * view.projectionMatrix[5]
      : this.f;
    this.pixelAspect = this.fy / this.f;
    this.hx = view.width / 2;
    this.hy = view.height / 2;
    this.gridW = Math.ceil(view.width / 4);
    this.gridH = Math.ceil(view.height / 4);

    this.roots = { u: packedRoots, f: new Float32Array(packedRoots.buffer) };
    this.demandRoots = [];
    this.q = new Float64Array(4);
    this.camAxes = new Float64Array(9);
  }
  setFlatten(flatten, projectable, ids) {
    this.flatten = flatten;
    this.projectable = new Uint8Array(ids.length);
    this.moved = new Uint8Array(ids.length);
    this.effective = new Float64Array(3 * ids.length);
    const center = new Float64Array(3);
    this.residualCenter = new Float64Array(3);
    const source = this.roots.f;
    for (let i = 0; i < ids.length; i++) {
      const j = i * 8;
      const x = source[j],
        y = source[j + 1],
        z = source[j + 2];
      this.projectable[i] = projectable[ids[i]];
      if (this.projectable[i]) {
        this.moved[i] = GaussianFlattenMath.transformCenter(
          flatten,
          x,
          y,
          z,
          center,
        );
        this.effective.set(center, i * 3);
      } else {
        this.effective[3 * i] = x;
        this.effective[3 * i + 1] = y;
        this.effective[3 * i + 2] = z;
      }
    }
  }
  // Project a local root's covariance and conservative descendant sphere.
  inspect(row) {
    const page = this.roots;
    const o = row * 8;
    this.offset = o;
    const u = page.u;
    const v = this.v,
      d = v.direction,
      r = this.right,
      up = v.up;
    this.mayFlatten = !!this.projectable?.[row];
    const center = this.effective ?? page.f;
    const centerOffset = this.effective ? 3 * row : o;
    const x = center[centerOffset] - v.position[0],
      y = center[centerOffset + 1] - v.position[1],
      z = center[centerOffset + 2] - v.position[2];
    const depth = x * d[0] + y * d[1] + z * d[2],
      rx = x * r[0] + y * r[1] + z * r[2],
      ry = x * up[0] + y * up[1] + z * up[2];
    const bound = bounds[u[o + 6] >>> 24],
      tx = this.hx / this.f,
      ty = this.hy / this.fy;
    const outside =
      depth + bound < v.near ||
      (v.observer && depth - bound > v.far) ||
      Math.abs(rx) >
        tx * depth +
          bound * Math.hypot(1, tx) +
          (2 / this.f) * Math.max(depth, 0) ||
      Math.abs(ry) >
        ty * depth +
          bound * Math.hypot(1, ty) +
          (2 / this.fy) * Math.max(depth, 0);
    this.proxyVisible = !outside;
    if (outside && !this.mayFlatten) {
      return false;
    }
    this.z = Math.max(depth, 0.00001);
    const child = u[o + 7];
    this.child = child;
    if (this.mayFlatten && !this.buildingGrid && child !== LEAF) {
      const projected = this.residualCenter;
      GaussianFlattenMath.projectCenter(
        this.flatten,
        page.f[o],
        page.f[o + 1],
        page.f[o + 2],
        projected,
      );
      // Residual ellipsoids summarize the distribution. Leave the remaining
      // projected support eligible at low priority even if those proxies miss it.
      this.projectedSupport =
        Number.EPSILON *
        visibleWeight(
          this,
          projected[0],
          projected[1],
          projected[2],
          bound,
          bound,
          bound,
        );
    }
    if (outside) {
      this.needsRange = child !== LEAF;
      this.residualRadius = bound;
      this.proxyFraction = this.residualScale = 0;
      return this.needsRange;
    }
    if (child === LEAF && !this.buildingGrid) {
      return depth > v.near;
    }
    const q = this.q,
      packed = u[o + 3],
      omitted = packed >>> 30;
    let length = 0,
      shift = 0;
    for (let i = 0; i < 4; i++) {
      if (i === omitted) {
        continue;
      }
      q[i] = (((packed >>> shift) & 1023) / 1023 - 0.5) * Math.SQRT2;
      length += q[i] * q[i];
      shift += 10;
    }
    q[omitted] = Math.sqrt(Math.max(0, 1 - length));
    const [a, b, c, w] = q;
    const s0 = scales[u[o + 4] & 65535],
      s1 = scales[u[o + 4] >>> 16],
      s2 = scales[u[o + 5] & 65535];
    const sx = rx / this.z,
      sy = ry / this.z,
      factor = this.f / this.z;
    let xx = 0.6,
      yy = 0.6,
      xy = 0,
      zz = 0;
    const axes = this.camAxes;
    axes[0] = 1 - 2 * (b * b + c * c);
    axes[1] = 2 * (a * b + w * c);
    axes[2] = 2 * (a * c - w * b);
    axes[3] = 2 * (a * b - w * c);
    axes[4] = 1 - 2 * (a * a + c * c);
    axes[5] = 2 * (b * c + w * a);
    axes[6] = 2 * (a * c + w * b);
    axes[7] = 2 * (b * c - w * a);
    axes[8] = 1 - 2 * (a * a + b * b);
    for (let k = 0; k < 3; k++) {
      const i = 3 * k,
        s = k === 0 ? s0 : k === 1 ? s1 : s2;
      let ax = axes[i],
        ay = axes[i + 1],
        az = axes[i + 2];
      if (this.moved?.[row]) {
        const m = this.flatten.matrix;
        const dot = m[2] * ax + m[6] * ay + m[10] * az;
        ax -= m[2] * dot;
        ay -= m[6] * dot;
        az -= m[10] * dot;
      }
      const dz = (ax * d[0] + ay * d[1] + az * d[2]) * s;
      const px = ((ax * r[0] + ay * r[1] + az * r[2]) * s - sx * dz) * factor;
      const py =
        -((ax * up[0] + ay * up[1] + az * up[2]) * s - sy * dz) *
        factor *
        this.pixelAspect;
      xx += px * px;
      yy += py * py;
      xy += px * py;
      zz += dz * dz;
    }
    this.cx = this.hx + this.f * sx;
    this.cy = this.hy - this.fy * sy;
    this.xx = xx;
    this.xy = xy;
    this.yy = yy;
    this.ax = Math.min(1024, 2 * Math.sqrt(xx));
    this.ay = Math.min(1024, 2 * Math.sqrt(yy));
    this.det = Math.max(1e-8, xx * yy - xy * xy);
    this.opacity = ((u[o + 5] >>> 16) & 255) / 255;
    if (child === LEAF) {
      return this.buildingGrid || depth > v.near;
    }
    const nearSide = depth - 2 * Math.sqrt(zz);
    const trans = this.grid ? this.transmission(nearSide) : 1;
    const clipX =
      Math.max(
        0,
        Math.min(this.cx + this.ax, 2 * this.hx) -
          Math.max(0, this.cx - this.ax),
      ) /
      (2 * this.ax);
    const clipY =
      Math.max(
        0,
        Math.min(this.cy + this.ay, 2 * this.hy) -
          Math.max(0, this.cy - this.ay),
      ) /
      (2 * this.ay);
    const coverage = clipX * clipY;
    if (this.buildingGrid) {
      this.needsRange = this.mayFlatten || needsLayerRange(this, coverage);
    }
    if (!this.buildingGrid) {
      this.rootX = rx;
      this.rootY = ry;
      this.rootDepth = depth;
      this.residualRadius = bound;
      this.proxyFraction = coverage;
      this.residualScale =
        trans * (this.f / Math.max(v.near, this.z)) ** 2 * this.pixelAspect;
    }
    return true;
  }
  transmission(z) {
    let t = 0;
    for (let k = 0; k < 5; k++) {
      const x = this.cx + (k === 1 ? -0.5 : k === 2 ? 0.5 : 0) * this.ax;
      const y = this.cy + (k === 3 ? -0.5 : k === 4 ? 0.5 : 0) * this.ay;
      const gx = Math.max(0, Math.min(this.gridW - 1, Math.floor(x / 4)));
      const gy = Math.max(0, Math.min(this.gridH - 1, Math.floor(y / 4)));
      const pos = (gy * this.gridW + gx) * 6;
      let i = 0;
      while (i < 6 && this.grid[pos + i] < z) {
        i++;
      }
      t += levels[i] * levels[i];
    }
    return t / 5;
  }
  visibility() {
    this.buildingGrid = true;
    const roots = this.roots,
      n = roots.u.length / 8,
      depths = new Float32Array(n);
    const centers = this.effective ?? roots.f;
    const stride = this.effective ? 3 : 8;
    for (let i = 0; i < n; i++) {
      const o = i * stride,
        v = this.v;
      depths[i] = Math.max(
        0,
        (centers[o] - v.position[0]) * v.direction[0] +
          (centers[o + 1] - v.position[1]) * v.direction[1] +
          (centers[o + 2] - v.position[2]) * v.direction[2],
      );
    }
    const order = depthOrder(depths, n),
      size = this.gridW * this.gridH,
      grid = new Float32Array(size * 6).fill(Infinity);
    const t = new Float32Array(size).fill(1),
      crossed = new Uint8Array(size);
    for (const i of order) {
      if (!this.inspect(i)) {
        continue;
      }
      if (this.child !== LEAF && this.needsRange) {
        this.demandRoots.push(i);
      }
      if (!this.proxyVisible || depths[i] < this.v.near) {
        continue;
      }
      const left = Math.max(0, Math.floor((this.cx - this.ax) / 4)),
        right = Math.min(this.gridW - 1, Math.ceil((this.cx + this.ax) / 4));
      const top = Math.max(0, Math.floor((this.cy - this.ay) / 4)),
        bottom = Math.min(this.gridH - 1, Math.ceil((this.cy + this.ay) / 4));
      for (let gy = top; gy <= bottom; gy++) {
        for (let gx = left; gx <= right; gx++) {
          const cell = gy * this.gridW + gx;
          if (crossed[cell] === 6) {
            continue;
          }
          const dx = gx * 4 + 2 - this.cx,
            dy = gy * 4 + 2 - this.cy;
          const q =
            (dx * dx * this.yy - 2 * dx * dy * this.xy + dy * dy * this.xx) /
            this.det;
          if (q > 4) {
            continue;
          }
          t[cell] *= 1 - this.opacity * Math.exp(-0.5 * q);
          while (crossed[cell] < 6 && t[cell] <= levels[crossed[cell] + 1]) {
            grid[cell * 6 + crossed[cell]++] = this.z;
          }
        }
      }
    }
    this.grid = grid;
    this.buildingGrid = false;
  }
}
const gain = Float64Array.from({ length: 65536 }, (_, v) =>
  v ? 2 ** (v / 512 - 100) : 0,
);
// Gains are positive doubles. Their unsigned bit patterns have the same order as
// the numbers. A stable order preserves the original root order for equal gains.
function descendingGainOrder(scores, count) {
  let order = new Uint32Array(count);
  for (let i = 0; i < count; ++i) {
    order[i] = i;
  }
  if (count < 2) {
    return order;
  }
  let next = new Uint32Array(count);
  const words = new Uint32Array(scores.buffer);
  const highWordOffset = new Uint8Array(new Uint32Array([1]).buffer)[0];
  const offsets = new Uint32Array(65536);
  for (let pass = 0; pass < 4; ++pass) {
    const word = pass < 2 ? 1 - highWordOffset : highWordOffset;
    const shift = (pass % 2) * 16;
    offsets.fill(0);
    for (let i = 0; i < count; ++i) {
      offsets[(words[i * 2 + word] >>> shift) & 65535]++;
    }
    let sum = 0;
    for (let digit = 65535; digit >= 0; --digit) {
      const size = offsets[digit];
      offsets[digit] = sum;
      sum += size;
    }
    for (const i of order) {
      const digit = (words[i * 2 + word] >>> shift) & 65535;
      next[offsets[digit]++] = i;
    }
    [order, next] = [next, order];
  }
  return order;
}

// The projection row and asset root are independent when the visible roots
// are packed but the gain tables are still indexed by the global root.
function rootCurve(s, data, root, local, screenScale, scratch) {
  const { h, table, loss, screenWeights } = data;
  const row = data.rows[local];
  const { counts, values, hull } = scratch;
  const base = root * h;
  let carried = 0,
    value = 0,
    hullSize = 0;
  for (let level = 0; level < h; ++level) {
    const entry = table[(base + level) * 3 + 2];
    const nodes = entry >>> 16;
    if (!nodes) {
      break;
    }
    const count = carried + nodes;
    counts[level] = count;
    values[level] = value;

    // Only the upper convex hull can contribute a budget upgrade.
    while (hullSize > 1) {
      const a = hull[hullSize - 2],
        b = hull[hullSize - 1];
      if (
        (values[b] - values[a]) * (count - counts[b]) >
        (value - values[b]) * (counts[b] - counts[a])
      ) {
        break;
      }
      --hullSize;
    }
    hull[hullSize++] = level;
    if (nodes === (entry & 65535)) {
      break;
    }
    const screen = screenWeights
      ? screenWeights[local * (h - 1) + level]
      : row < 0
        ? screenScale
        : layerWeight(s, data.residual, row * (h - 1) + level);
    value += gain[loss[root * (h - 1) + level]] * screen;
    carried += entry & 65535;
  }
  return hullSize;
}

// Replace only the visible roots' predecessor chains. The Guard still needs
// the last known chain for roots that have just left the view.
function updateVisibleEdges(selection, data, ids, history) {
  const { h, depths } = data;
  const visible = new Uint8Array(data.table.length / (3 * h));
  const counts = new Uint32Array(h);
  const values = new Float64Array(h);
  const hull = new Uint32Array(h);
  const scratch = { counts, values, hull };
  for (let i = 0; i < ids.length; ++i) {
    if (depths ? !depths[i] : !selection.inspect(i)) {
      continue;
    }
    const root = ids[i];
    const base = root * h;
    visible[root] = 1;
    history.start.fill(-1, base, base + h);
    const length = rootCurve(
      selection,
      data,
      root,
      i,
      selection.residualScale,
      scratch,
    );
    for (let j = 1; j < length; ++j) {
      const a = hull[j - 1];
      const b = hull[j];
      if (values[b] > values[a]) {
        history.start[base + b] = a;
        history.score[base + b] =
          (values[b] - values[a]) / (counts[b] - counts[a]);
      }
    }
  }
  return visible;
}
function allocate(targets, segments, capacity, allCostsPositive = false) {
  const { owner, startLevel, endLevel, slots, order } = segments;
  if (capacity === 0 && allCostsPositive) {
    return 0;
  }
  let promoted = 0;
  for (const i of order) {
    const root = owner[i];
    if (targets[root] !== startLevel[i] || slots[i] > capacity) {
      continue;
    }
    targets[root] = endLevel[i];
    capacity -= slots[i];
    ++promoted;
    if (capacity === 0 && allCostsPositive) {
      break;
    }
  }
  return promoted;
}

/** @private */
export default {
  Selection,
  rootCurve,
  layerWeight,
  updateVisibleEdges,
  allocate,
  descendingGainOrder,
};
