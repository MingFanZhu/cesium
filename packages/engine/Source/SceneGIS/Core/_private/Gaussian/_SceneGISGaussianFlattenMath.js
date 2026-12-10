function component(matrix, row, x, y, z) {
  return (
    matrix[row] * x +
    matrix[row + 4] * y +
    matrix[row + 8] * z +
    matrix[row + 12]
  );
}

function contains(region, x, y) {
  const { bounds, data, count } = region;
  if (x < bounds.x || x > bounds.z || y < bounds.y || y > bounds.w) {
    return false;
  }
  let inside = false;
  const ringOffset = data.length / 2;
  for (let i = 0; i < count; i++) {
    const offset = i * 4;
    const ax = data[offset];
    const ay = data[offset + 1];
    const bx = data[offset + 2];
    const by = data[offset + 3];
    const dx = bx - ax;
    const dy = by - ay;
    const qx = x - ax;
    const qy = y - ay;
    const along = qx * dx + qy * dy;
    if (
      Math.abs(dx * qy - dy * qx) <= 0.0001 * Math.hypot(dx, dy) &&
      along >= 0 &&
      along <= dx * dx + dy * dy
    ) {
      return data[ringOffset + offset] > 0.5;
    }
    if (ay > y !== by > y && x < ax + ((y - ay) * dx) / dy) {
      inside = !inside;
    }
  }
  return inside;
}

function projectCenter(flatten, x, y, z, result) {
  const { matrix, height } = flatten;
  const delta = height - component(matrix, 2, x, y, z);
  result[0] = x + matrix[2] * delta;
  result[1] = y + matrix[6] * delta;
  result[2] = z + matrix[10] * delta;
}

function overlapsRegion(flatten, x, y, z, ex, ey, ez) {
  const { matrix, region, inverse } = flatten;
  if (inverse) {
    return true;
  }
  const px = component(matrix, 0, x, y, z);
  const py = component(matrix, 1, x, y, z);
  const hx =
    Math.abs(matrix[0]) * ex +
    Math.abs(matrix[4]) * ey +
    Math.abs(matrix[8]) * ez;
  const hy =
    Math.abs(matrix[1]) * ex +
    Math.abs(matrix[5]) * ey +
    Math.abs(matrix[9]) * ez;
  const b = region.bounds;
  return px + hx >= b.x && px - hx <= b.z && py + hy >= b.y && py - hy <= b.w;
}

/** @private */
const GaussianFlattenMath = {
  projectCenter,
  overlapsRegion,
  transformCenter(flatten, x, y, z, result) {
    const { matrix, region, inverse } = flatten;
    const px = component(matrix, 0, x, y, z);
    const py = component(matrix, 1, x, y, z);
    if (contains(region, px, py) === inverse) {
      result[0] = x;
      result[1] = y;
      result[2] = z;
      return false;
    }
    projectCenter(flatten, x, y, z, result);
    return true;
  },

  expandBounds(flatten, bounds) {
    const { matrix, region, inverse, height } = flatten;
    const cx = (bounds[0] + bounds[3]) * 0.5;
    const cy = (bounds[1] + bounds[4]) * 0.5;
    const cz = (bounds[2] + bounds[5]) * 0.5;
    const hx = (bounds[3] - bounds[0]) * 0.5;
    const hy = (bounds[4] - bounds[1]) * 0.5;
    const hz = (bounds[5] - bounds[2]) * 0.5;
    if (!inverse) {
      const px = component(matrix, 0, cx, cy, cz);
      const py = component(matrix, 1, cx, cy, cz);
      const ex =
        Math.abs(matrix[0]) * hx +
        Math.abs(matrix[4]) * hy +
        Math.abs(matrix[8]) * hz;
      const ey =
        Math.abs(matrix[1]) * hx +
        Math.abs(matrix[5]) * hy +
        Math.abs(matrix[9]) * hz;
      const regionBounds = region.bounds;
      if (
        px + ex < regionBounds.x ||
        px - ex > regionBounds.z ||
        py + ey < regionBounds.y ||
        py - ey > regionBounds.w
      ) {
        return bounds;
      }
    }
    const nx = matrix[2];
    const ny = matrix[6];
    const nz = matrix[10];
    const delta = height - component(matrix, 2, cx, cy, cz);
    const px = cx + nx * delta;
    const py = cy + ny * delta;
    const pz = cz + nz * delta;
    const ex =
      Math.abs(1 - nx * nx) * hx +
      Math.abs(nx * ny) * hy +
      Math.abs(nx * nz) * hz;
    const ey =
      Math.abs(nx * ny) * hx +
      Math.abs(1 - ny * ny) * hy +
      Math.abs(ny * nz) * hz;
    const ez =
      Math.abs(nx * nz) * hx +
      Math.abs(ny * nz) * hy +
      Math.abs(1 - nz * nz) * hz;
    bounds[0] = Math.min(bounds[0], px - ex);
    bounds[1] = Math.min(bounds[1], py - ey);
    bounds[2] = Math.min(bounds[2], pz - ez);
    bounds[3] = Math.max(bounds[3], px + ex);
    bounds[4] = Math.max(bounds[4], py + ey);
    bounds[5] = Math.max(bounds[5], pz + ez);
    return bounds;
  },
};

export default GaussianFlattenMath;
