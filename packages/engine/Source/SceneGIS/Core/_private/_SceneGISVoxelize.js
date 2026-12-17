import Cartesian3 from "../../../Core/Cartesian3.js";
import Matrix4 from "../../../Core/Matrix4.js";
import RuntimeError from "../../../Core/RuntimeError.js";

// Flood maximal x runs. Mark before pushing so each exterior run has
// exactly one stack entry, including where multiple boundary faces meet.
function fillEnclosed(data, nx, ny, nz) {
  if (nx < 3 || ny < 3 || nz < 3) {
    return 0;
  }
  const plane = nx * ny;
  // Disjoint runs must be separated by at least one surface cell.
  const maximumRuns = Math.ceil(nx / 2) * ny * nz;
  const chunkSize = 4096;
  const stack = [];
  let size = 0;

  function visit(index) {
    if (data[index] !== 0) {
      return;
    }
    const row = index - (index % nx);
    let first = index;
    while (first > row && data[first - 1] === 0) {
      first--;
    }
    let end = index + 1;
    while (end < row + nx && data[end] === 0) {
      end++;
    }
    data.fill(3, first, end);
    const chunk = Math.floor(size / chunkSize);
    if (chunk === stack.length) {
      stack.push(new Uint32Array(Math.min(chunkSize, maximumRuns - size)));
    }
    stack[chunk][size % chunkSize] = first;
    size++;
  }

  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      const row = z * plane + y * nx;
      if (z === 0 || z === nz - 1 || y === 0 || y === ny - 1) {
        for (let i = row; i < row + nx; i++) {
          visit(i);
        }
      } else {
        visit(row);
        visit(row + nx - 1);
      }
    }
  }

  while (size > 0) {
    size--;
    const first = stack[Math.floor(size / chunkSize)][size % chunkSize];
    const row = first - (first % nx);
    const y = Math.floor(row / nx) % ny;
    // A maximal run ends at a surface or the row boundary. Only cells
    // sharing a face with this run can seed the four neighboring rows.
    for (let i = first; i < row + nx && data[i] === 3; i++) {
      if (y > 0) {
        visit(i - nx);
      }
      if (y < ny - 1) {
        visit(i + nx);
      }
      if (row >= plane) {
        visit(i - plane);
      }
      if (row < data.length - plane) {
        visit(i + plane);
      }
    }
  }
  let interior = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0) {
      data[i] = 2;
      interior++;
    } else if (data[i] === 3) {
      data[i] = 0;
    }
  }
  return interior;
}

function addAxis(work, x, y, z) {
  const { a, b, c, axes, epsilon: coordinateEpsilon } = work;
  const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (scale === 0) {
    return;
  }
  x /= scale;
  y /= scale;
  z /= scale;
  const p = x * a.x + y * a.y + z * a.z;
  const q = x * b.x + y * b.y + z * b.z;
  const r = x * c.x + y * c.y + z * c.z;
  const epsilon =
    coordinateEpsilon * (Math.abs(x) + Math.abs(y) + Math.abs(z)) +
    32 * Number.EPSILON * Math.max(1, Math.abs(p), Math.abs(q), Math.abs(r));
  const axis = axes[work.axisCount++];
  axis.x = x;
  axis.y = y;
  axis.z = z;
  axis.min = Math.min(p, q, r) - epsilon;
  axis.max = Math.max(p, q, r) + epsilon;
  axis.radius = 0.5 * (Math.abs(x) + Math.abs(y) + Math.abs(z));
}

// Projection extrema occur at the extreme cell centers. Keep the same
// arithmetic order and radius comparisons as the individual cell test.
// Each bit is an unresolved axis. Return -1 for separation, 0 for full coverage.
function blockAxes(axes, mask, x0, y0, z0, x1, y1, z1) {
  for (let bits = mask; bits; bits &= bits - 1) {
    const bit = bits & -bits;
    const axis = axes[31 - Math.clz32(bit)];
    const { x, y, z, min, max, radius } = axis;
    const low =
      x * (x < 0 ? x1 : x0) + y * (y < 0 ? y1 : y0) + z * (z < 0 ? z1 : z0);
    const high =
      x * (x < 0 ? x0 : x1) + y * (y < 0 ? y0 : y1) + z * (z < 0 ? z0 : z1);
    if (high + radius < min || low - radius > max) {
      return -1;
    }
    if (low + radius >= min && high - radius <= max) {
      mask ^= bit;
    }
  }
  return mask;
}

function overlaps(axes, mask, x, y, z) {
  for (let bits = mask; bits; bits &= bits - 1) {
    const axis = axes[31 - Math.clz32(bits & -bits)];
    const p = axis.x * x + axis.y * y + axis.z * z;
    if (p + axis.radius < axis.min || p - axis.radius > axis.max) {
      return false;
    }
  }
  return true;
}

function coverBlock(work, mask, x0, y0, z0, x1, y1, z1) {
  const dx = x1 - x0 + 1,
    dy = y1 - y0 + 1,
    dz = z1 - z0 + 1;
  const { axes, nx, ny, data } = work;
  if (dx * dy * dz > 64) {
    mask = blockAxes(
      axes,
      mask,
      x0 + 0.5,
      y0 + 0.5,
      z0 + 0.5,
      x1 + 0.5,
      y1 + 0.5,
      z1 + 0.5,
    );
    if (mask === -1) {
      return 0;
    }
    if (mask !== 0) {
      if (dx >= dy && dx >= dz) {
        const mid = Math.floor((x0 + x1) / 2);
        return (
          coverBlock(work, mask, x0, y0, z0, mid, y1, z1) +
          coverBlock(work, mask, mid + 1, y0, z0, x1, y1, z1)
        );
      }
      if (dy >= dz) {
        const mid = Math.floor((y0 + y1) / 2);
        return (
          coverBlock(work, mask, x0, y0, z0, x1, mid, z1) +
          coverBlock(work, mask, x0, mid + 1, z0, x1, y1, z1)
        );
      }
      const mid = Math.floor((z0 + z1) / 2);
      return (
        coverBlock(work, mask, x0, y0, z0, x1, y1, mid) +
        coverBlock(work, mask, x0, y0, mid + 1, x1, y1, z1)
      );
    }
  }
  let covered = 0;
  for (let z = z0; z <= z1; z++) {
    for (let y = y0; y <= y1; y++) {
      let index = x0 + nx * (y + ny * z);
      for (let x = x0; x <= x1; x++, index++) {
        if (
          data[index] === 0 &&
          overlaps(axes, mask, x + 0.5, y + 0.5, z + 0.5)
        ) {
          data[index] = 1;
          covered++;
        }
      }
    }
  }
  return covered;
}

/** Static worker handler. No graphics state, mesh ownership or cached results. @private */
function _SceneGISVoxelize(parameters, transferableObjects = []) {
  const started = performance.now();
  const { grid, meshes, limits, triangles } = parameters;
  const { x: nx, y: ny, z: nz } = grid.dimensions;
  const data = new Uint8Array(nx * ny * nz);
  const inverse = Matrix4.inverseTransformation(
    grid.modelMatrix,
    new Matrix4(),
  );
  const transform = new Matrix4();
  const a = new Cartesian3(),
    b = new Cartesian3(),
    c = new Cartesian3();
  const e0 = new Cartesian3(),
    e1 = new Cartesian3(),
    e2 = new Cartesian3(),
    normal = new Cartesian3();
  const vertices = [a, b, c];
  const edges = [e0, e1, e2];
  // The triangle normal and up to nine edge/box cross products.
  const axes = Array.from({ length: 10 }, () => ({
    x: 0,
    y: 0,
    z: 0,
    min: 0,
    max: 0,
    radius: 0,
  }));
  const work = { nx, ny, data, axes, a, b, c, epsilon: 0, axisCount: 0 };
  let candidateTests = 0;
  let surfaceCells = 0;
  for (const mesh of meshes) {
    Matrix4.multiply(inverse, mesh.modelMatrix, transform);
    // Account for cancellation when world-scale translations (e.g. ECEF) are composed.
    // This is a floating-point error bound, not a physical dilation or hole repair.
    const transformEpsilon =
      (64 *
        Number.EPSILON *
        Math.max(
          1,
          Math.abs(grid.modelMatrix[12]),
          Math.abs(grid.modelMatrix[13]),
          Math.abs(grid.modelMatrix[14]),
          Math.abs(mesh.modelMatrix[12]),
          Math.abs(mesh.modelMatrix[13]),
          Math.abs(mesh.modelMatrix[14]),
          Math.abs(grid.minimum.x),
          Math.abs(grid.minimum.y),
          Math.abs(grid.minimum.z),
        )) /
      grid.cellSize;
    const positions = mesh.positions;
    const indices = mesh.indices;
    const vertexCount = positions.length / 3;
    for (const value of positions) {
      if (!Number.isFinite(value)) {
        throw new RuntimeError("Mesh positions must be finite.");
      }
    }
    const count = indices?.length ?? vertexCount;
    for (let i = 0; i < count; i += 3) {
      for (let v = 0; v < 3; v++) {
        const index = indices ? indices[i + v] : i + v;
        if (index >= vertexCount) {
          throw new RuntimeError("Mesh index exceeds the position count.");
        }
        const p = vertices[v];
        Cartesian3.unpack(positions, index * 3, p);
        Matrix4.multiplyByPoint(transform, p, p);
        Cartesian3.subtract(p, grid.minimum, p);
        Cartesian3.divideByScalar(p, grid.cellSize, p);
        if (
          !Number.isFinite(p.x) ||
          !Number.isFinite(p.y) ||
          !Number.isFinite(p.z)
        ) {
          throw new RuntimeError("Transformed positions must be finite.");
        }
      }
      Cartesian3.subtract(b, a, e0);
      Cartesian3.subtract(c, b, e1);
      Cartesian3.subtract(a, c, e2);
      Cartesian3.cross(e0, e1, normal);
      if (Cartesian3.magnitudeSquared(normal) === 0) {
        throw new RuntimeError(
          "Degenerate triangles are unsupported; remove them before voxelization.",
        );
      }
      const epsilon =
        transformEpsilon +
        32 *
          Number.EPSILON *
          Math.max(
            1,
            Math.abs(a.x),
            Math.abs(a.y),
            Math.abs(a.z),
            Math.abs(b.x),
            Math.abs(b.y),
            Math.abs(b.z),
            Math.abs(c.x),
            Math.abs(c.y),
            Math.abs(c.z),
          );
      const loX = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x) - epsilon) - 1);
      const loY = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y) - epsilon) - 1);
      const loZ = Math.max(0, Math.ceil(Math.min(a.z, b.z, c.z) - epsilon) - 1);
      const hiX = Math.min(
        nx - 1,
        Math.floor(Math.max(a.x, b.x, c.x) + epsilon),
      );
      const hiY = Math.min(
        ny - 1,
        Math.floor(Math.max(a.y, b.y, c.y) + epsilon),
      );
      const hiZ = Math.min(
        nz - 1,
        Math.floor(Math.max(a.z, b.z, c.z) + epsilon),
      );
      if (loX > hiX || loY > hiY || loZ > hiZ) {
        continue;
      }
      candidateTests += (hiX - loX + 1) * (hiY - loY + 1) * (hiZ - loZ + 1);
      if (candidateTests > limits.maximumCandidateTests) {
        throw new RuntimeError(
          "Voxelization exceeds maximumCandidateTests; adjust the explicit budget or input.",
        );
      }
      work.epsilon = epsilon;
      work.axisCount = 0;
      addAxis(work, normal.x, normal.y, normal.z);
      for (const edge of edges) {
        addAxis(work, 0, edge.z, -edge.y);
        addAxis(work, -edge.z, 0, edge.x);
        addAxis(work, edge.y, -edge.x, 0);
      }
      surfaceCells += coverBlock(
        work,
        (1 << work.axisCount) - 1,
        loX,
        loY,
        loZ,
        hiX,
        hiY,
        hiZ,
      );
    }
  }
  const interiorCells =
    grid.fillMode === "enclosed" && surfaceCells > 0
      ? fillEnclosed(data, nx, ny, nz)
      : 0;
  transferableObjects.push(data.buffer);
  return {
    data,
    statistics: {
      triangles,
      candidateTests,
      surfaceCells,
      interiorCells,
      computeMilliseconds: performance.now() - started,
    },
  };
}

export default _SceneGISVoxelize;
