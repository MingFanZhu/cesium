import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import IntersectionTests from "../../../Core/IntersectionTests.js";
import Ray from "../../../Core/Ray.js";

const scratchLocalRay = new Ray();
const scratchVertex0 = new Cartesian3();
const scratchVertex1 = new Cartesian3();
const scratchVertex2 = new Cartesian3();
const scratchClippingPosition = new Cartesian3();

function isClipped(clipping, ray, t) {
  if (!clipping) {
    return false;
  }
  return clipping.isClipped(Ray.getPoint(ray, t, scratchClippingPosition));
}

function getVertex(mesh, index, result) {
  const offset = index * 3;
  result.x = mesh.positions[offset];
  result.y = mesh.positions[offset + 1];
  result.z = mesh.positions[offset + 2];
  return result;
}

const triangleTolerance = 1.0e-12;

function interpolateTriangle(mesh, index0, index1, index2, x, y) {
  const positions = mesh.positions;
  const offset0 = index0 * 3;
  const offset1 = index1 * 3;
  const offset2 = index2 * 3;
  const x0 = positions[offset0];
  const y0 = positions[offset0 + 1];
  const x1 = positions[offset1];
  const y1 = positions[offset1 + 1];
  const x2 = positions[offset2];
  const y2 = positions[offset2 + 1];
  const denominator = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (denominator === 0.0) {
    return undefined;
  }
  const weight0 = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / denominator;
  const weight1 = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / denominator;
  const weight2 = 1.0 - weight0 - weight1;
  if (
    weight0 < -triangleTolerance ||
    weight1 < -triangleTolerance ||
    weight2 < -triangleTolerance
  ) {
    return undefined;
  }
  return (
    mesh.referenceHeight +
    weight0 * positions[offset0 + 2] +
    weight1 * positions[offset1 + 2] +
    weight2 * positions[offset2 + 2]
  );
}

function getHeight(tile, content, x, y) {
  const extent = tile.extent;
  if (
    x < extent.minimumX ||
    x > extent.maximumX ||
    y < extent.minimumY ||
    y > extent.maximumY
  ) {
    return undefined;
  }
  if (content?.source === "ZERO") {
    return 0.0;
  }
  const mesh = content?.mesh;
  if (!defined(mesh)) {
    return undefined;
  }

  const localX = (x - (extent.minimumX + extent.width * 0.5)) / extent.width;
  const localY = (y - (extent.minimumY + extent.height * 0.5)) / extent.height;
  if (Number.isInteger(mesh.queryGridDimension)) {
    const dimension = mesh.queryGridDimension;
    const cellX = Math.min(
      dimension - 1,
      Math.max(0, Math.floor((localX + 0.5) * dimension)),
    );
    const cellY = Math.min(
      dimension - 1,
      Math.max(0, Math.floor((localY + 0.5) * dimension)),
    );
    const cell = cellY * dimension + cellX;
    const start = mesh.queryGridOffsets[cell];
    const end = mesh.queryGridOffsets[cell + 1];
    for (let i = start; i < end; ++i) {
      const offset = mesh.queryGridTriangles[i] * 3;
      const height = interpolateTriangle(
        mesh,
        mesh.indices[offset],
        mesh.indices[offset + 1],
        mesh.indices[offset + 2],
        localX,
        localY,
      );
      if (defined(height)) {
        return height;
      }
    }
    return undefined;
  }

  const columnCoordinate =
    ((x - extent.minimumX) / extent.width) * (mesh.width - 1);
  const rowCoordinate =
    ((extent.maximumY - y) / extent.height) * (mesh.height - 1);
  const idealColumn = Math.min(Math.floor(columnCoordinate), mesh.width - 2);
  const idealRow = Math.min(Math.floor(rowCoordinate), mesh.height - 2);
  const indices = mesh.indices;
  // Skip north and west neighbors only when outside their actual Float32 edges.
  // Two barycentric weights can be negative within tolerance on a unit tile.
  const northwest = (idealRow * mesh.width + idealColumn) * 3;
  const firstRow =
    localY < mesh.positions[northwest + 1] - 2 * triangleTolerance ? 0 : -1;
  const firstColumn =
    localX > mesh.positions[northwest] + 2 * triangleTolerance ? 0 : -1;
  for (let rowOffset = firstRow; rowOffset <= 1; ++rowOffset) {
    const row = idealRow + rowOffset;
    if (row < 0 || row >= mesh.height - 1) {
      continue;
    }
    for (let columnOffset = firstColumn; columnOffset <= 1; ++columnOffset) {
      const column = idealColumn + columnOffset;
      if (column < 0 || column >= mesh.width - 1) {
        continue;
      }
      const indexOffset = (row * (mesh.width - 1) + column) * 6;
      const height =
        interpolateTriangle(
          mesh,
          indices[indexOffset],
          indices[indexOffset + 1],
          indices[indexOffset + 2],
          localX,
          localY,
        ) ??
        interpolateTriangle(
          mesh,
          indices[indexOffset + 3],
          indices[indexOffset + 4],
          indices[indexOffset + 5],
          localX,
          localY,
        );
      if (defined(height)) {
        return height;
      }
    }
  }
  return undefined;
}

function updateSlab(origin, direction, minimum, maximum, interval) {
  if (direction === 0.0) {
    return origin >= minimum && origin <= maximum;
  }
  let near = (minimum - origin) / direction;
  let far = (maximum - origin) / direction;
  if (near > far) {
    const swap = near;
    near = far;
    far = swap;
  }
  interval.minimum = Math.max(interval.minimum, near);
  interval.maximum = Math.min(interval.maximum, far);
  return interval.minimum <= interval.maximum;
}

const scratchInterval = { minimum: 0.0, maximum: Number.POSITIVE_INFINITY };
const scratchRowInterval = { minimum: 0.0, maximum: 0.0 };

function transformRay(tile, mesh, ray) {
  const extent = tile.extent;
  scratchLocalRay.origin.x =
    (ray.origin.x - (extent.minimumX + extent.width * 0.5)) / extent.width;
  scratchLocalRay.origin.y =
    (ray.origin.y - (extent.minimumY + extent.height * 0.5)) / extent.height;
  scratchLocalRay.origin.z = ray.origin.z - mesh.referenceHeight;
  scratchLocalRay.direction.x = ray.direction.x / extent.width;
  scratchLocalRay.direction.y = ray.direction.y / extent.height;
  scratchLocalRay.direction.z = ray.direction.z;
  return scratchLocalRay;
}

function intersectsMeshBounds(mesh, ray) {
  const interval = scratchInterval;
  interval.minimum = 0.0;
  interval.maximum = Number.POSITIVE_INFINITY;
  // Match the monotone Float32 encoding of surface heights, excluding skirts.
  const minimumZ = Math.fround(mesh.minimumHeight - mesh.referenceHeight);
  const maximumZ = Math.fround(mesh.maximumHeight - mesh.referenceHeight);
  return (
    updateSlab(ray.origin.x, ray.direction.x, -0.5, 0.5, interval) &&
    updateSlab(ray.origin.y, ray.direction.y, -0.5, 0.5, interval) &&
    updateSlab(ray.origin.z, ray.direction.z, minimumZ, maximumZ, interval)
  );
}

function intersectTriangle(mesh, localRay, ray, clipping, offset, nearest) {
  const t = IntersectionTests.rayTriangleParametric(
    localRay,
    getVertex(mesh, mesh.indices[offset], scratchVertex0),
    getVertex(mesh, mesh.indices[offset + 1], scratchVertex1),
    getVertex(mesh, mesh.indices[offset + 2], scratchVertex2),
    false,
  );
  if (
    defined(t) &&
    t >= 0.0 &&
    (!defined(nearest) || t < nearest) &&
    !isClipped(clipping, ray, t)
  ) {
    nearest = t;
  }
  return nearest;
}

// The grid uses quantized coordinates before conversion to Float32. In
// [-0.5, 0.5] a rounded vertex moves by at most half of a 2^-25 step.
const gridPadding = 2 ** -26;

function intersectQueryGrid(mesh, localRay, ray, clipping) {
  const { origin, direction } = localRay;
  const { minimum, maximum } = scratchInterval;
  const size = mesh.queryGridDimension;
  const offsets = mesh.queryGridOffsets;
  const triangles = mesh.queryGridTriangles;
  // Unlike heightmap rows, quantized cells run south to north.
  const y0 = origin.y + direction.y * minimum + 0.5;
  const y1 = origin.y + direction.y * maximum + 0.5;
  const firstRow = Math.max(
    0,
    Math.floor((Math.min(y0, y1) - gridPadding) * size),
  );
  const lastRow = Math.min(
    size - 1,
    Math.floor((Math.max(y0, y1) + gridPadding) * size),
  );
  const interval = scratchRowInterval;
  let nearest;
  for (let row = firstRow; row <= lastRow; ++row) {
    interval.minimum = minimum;
    interval.maximum = maximum;
    if (
      !updateSlab(
        origin.y,
        direction.y,
        row / size - 0.5 - gridPadding,
        (row + 1) / size - 0.5 + gridPadding,
        interval,
      )
    ) {
      continue;
    }
    const x0 = origin.x + direction.x * interval.minimum + 0.5;
    const x1 = origin.x + direction.x * interval.maximum + 0.5;
    const first = Math.max(
      0,
      Math.floor((Math.min(x0, x1) - gridPadding) * size),
    );
    const last = Math.min(
      size - 1,
      Math.floor((Math.max(x0, x1) + gridPadding) * size),
    );
    const end = offsets[row * size + last + 1];
    for (let i = offsets[row * size + first]; i < end; ++i) {
      nearest = intersectTriangle(
        mesh,
        localRay,
        ray,
        clipping,
        triangles[i] * 3,
        nearest,
      );
    }
  }
  return nearest;
}

function intersectTerrain(tile, content, ray, clipping) {
  const mesh = content.mesh;
  const localRay = transformRay(tile, mesh, ray);
  if (!intersectsMeshBounds(mesh, localRay)) {
    return undefined;
  }
  if (Number.isInteger(mesh.queryGridDimension)) {
    return intersectQueryGrid(mesh, localRay, ray, clipping);
  }

  // Heightmap surface indices are row-major, with two triangles per cell.
  // As in getHeight, include neighboring cells at rounded Float32 grid lines.
  const { origin, direction } = localRay;
  const { minimum, maximum } = scratchInterval;
  const rows = mesh.height - 1;
  const columns = mesh.width - 1;
  const y0 = (0.5 - (origin.y + direction.y * minimum)) * rows;
  const y1 = (0.5 - (origin.y + direction.y * maximum)) * rows;
  const firstRow = Math.max(0, Math.floor(Math.min(y0, y1)) - 1);
  const lastRow = Math.min(rows - 1, Math.floor(Math.max(y0, y1)) + 1);
  const interval = scratchRowInterval;
  let nearest;
  for (let row = firstRow; row <= lastRow; ++row) {
    interval.minimum = minimum;
    interval.maximum = maximum;
    const north = row * mesh.width * 3 + 1;
    const south = north + mesh.width * 3;
    if (
      !updateSlab(
        origin.y,
        direction.y,
        mesh.positions[south],
        mesh.positions[north],
        interval,
      )
    ) {
      continue;
    }
    const x0 = (origin.x + direction.x * interval.minimum + 0.5) * columns;
    const x1 = (origin.x + direction.x * interval.maximum + 0.5) * columns;
    const first = Math.max(0, Math.floor(Math.min(x0, x1)) - 1);
    const last = Math.min(columns - 1, Math.floor(Math.max(x0, x1)) + 1);
    const end = (row * columns + last + 1) * 6;
    for (let offset = (row * columns + first) * 6; offset < end; offset += 3) {
      nearest = intersectTriangle(
        mesh,
        localRay,
        ray,
        clipping,
        offset,
        nearest,
      );
    }
  }
  return nearest;
}

function intersectFlat(tile, ray) {
  if (ray.direction.z === 0.0) {
    return undefined;
  }
  const t = -ray.origin.z / ray.direction.z;
  if (!Number.isFinite(t) || t < 0.0) {
    return undefined;
  }
  const x = ray.origin.x + ray.direction.x * t;
  const y = ray.origin.y + ray.direction.y * t;
  const extent = tile.extent;
  return x >= extent.minimumX &&
    x <= extent.maximumX &&
    y >= extent.minimumY &&
    y <= extent.maximumY
    ? t
    : undefined;
}

function isCurrent(entry) {
  const activeContent = entry.tile.terrainEntry?.activeContent;
  return (
    !entry.tile.isDestroyed() &&
    activeContent === entry.content &&
    activeContent?.revision === entry.revision &&
    activeContent?.source === entry.source &&
    activeContent?.mesh === entry.mesh
  );
}

function pick(snapshot, count, ray, result, clipping) {
  let nearest;
  let nearestKey;
  let nearestIsFlat = false;
  for (let i = 0; i < count; ++i) {
    const entry = snapshot[i];
    if (!isCurrent(entry)) {
      continue;
    }
    const isFallback = entry.source === "FLAT";
    const isFlat = isFallback || entry.source === "ZERO";
    const t = isFlat
      ? intersectFlat(entry.tile, ray)
      : intersectTerrain(entry.tile, entry.content, ray, clipping);
    if (
      defined(t) &&
      (!isFlat || !isClipped(clipping, ray, t)) &&
      (!defined(nearest) ||
        t < nearest ||
        (t === nearest && entry.key < nearestKey))
    ) {
      nearest = t;
      nearestKey = entry.key;
      nearestIsFlat = isFallback;
    }
  }
  if (!defined(nearest) || nearestIsFlat) {
    return undefined;
  }
  result = result ?? new Cartesian3();
  result.x = ray.origin.x + ray.direction.x * nearest;
  result.y = ray.origin.y + ray.direction.y * nearest;
  result.z = ray.origin.z + ray.direction.z * nearest;
  return result;
}

/** @private */
const SceneGISPlanarTerrainQuery = {
  getHeight: getHeight,
  pick: pick,
};

export default SceneGISPlanarTerrainQuery;
