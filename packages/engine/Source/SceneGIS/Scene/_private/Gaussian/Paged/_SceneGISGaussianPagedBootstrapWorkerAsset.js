import RuntimeError from "../../../../../Core/RuntimeError.js";
import { validateMacroChunkRigidTransform } from "../../../../Core/_private/Gaussian/_SceneGISGaussianManifest.js";
import { pagedShWords } from "./_SceneGISGaussianPagedLayout.js";
import RangeSource, {
  maximumWholeAssetBytes,
  rangeRequired,
} from "./_SceneGISGaussianPagedRangeSource.js";

export function requireFormat(test, message) {
  if (!test) {
    throw new RuntimeError(`sg-paged-2: ${message}`);
  }
}

async function readRange(source, start, end, signal) {
  const { response, whole, responseBytes } = await source.open(
    `bytes=${start}-${end - 1}`,
  );
  signal.throwIfAborted();
  if (whole) {
    return { bytes: whole.subarray(start, end), responseBytes };
  }
  requireFormat(
    response.headers.get("Content-Range") ===
      `bytes ${start}-${end - 1}/${source.total}`,
    "invalid range response",
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  requireFormat(bytes.byteLength === end - start, "short range response");
  return { bytes, responseBytes: bytes.byteLength };
}

function cellCount(grid) {
  requireFormat(Array.isArray(grid) && grid.length > 0, "missing spatial grid");
  let cells = 0;
  for (const tier of grid) {
    requireFormat(
      tier.base === cells &&
        tier.width > 0 &&
        tier.low?.length === 3 &&
        tier.high?.length === 3,
      "invalid grid tier",
    );
    const dimensions = tier.high.map((x, i) => x - tier.low[i] + 1);
    requireFormat(
      dimensions.every((n) => Number.isSafeInteger(n) && n > 0),
      "invalid cell dimensions",
    );
    cells += dimensions.reduce((p, n) => p * n, 1);
  }
  return cells;
}

/**
 * Verify and assemble the complete root representation in the startup worker.
 * @private
 */
export default async function _SceneGISGaussianPagedBootstrapWorkerAsset(
  resources,
  budget,
  createDecoder,
  signal,
) {
  const { entry, directory: addresses, blocks } = resources;
  const response = await fetch(entry.url, {
    headers: entry.headers,
    signal,
    cache: "no-store",
  });
  requireFormat(response.ok, `entry HTTP ${response.status}`);
  const spec = await response.json();
  const { roots, height, grid, nodes, shDegree, residualStride = 6 } = spec;
  const directional = spec.format === "sg-paged-3";
  requireFormat(
    directional || spec.format === "sg-paged-2",
    "unsupported format",
  );
  requireFormat(
    directional
      ? Number.isInteger(shDegree) && shDegree >= 1 && shDegree <= 3
      : shDegree === undefined,
    "invalid directional color degree",
  );
  const shWords = pagedShWords(shDegree);
  if (spec.localToFixed !== undefined) {
    validateMacroChunkRigidTransform(spec.localToFixed, "entry.localToFixed");
  }
  requireFormat(
    Number.isSafeInteger(roots) && roots > 0 && roots <= budget,
    "global L0 exceeds budget or invalid root count",
  );
  requireFormat(
    Number.isSafeInteger(height) &&
      height > 0 &&
      Number.isSafeInteger(nodes) &&
      nodes >= 0 &&
      (height === 1 ||
        (Number.isSafeInteger(residualStride) && residualStride > 0)),
    "invalid hierarchy",
  );
  spec.residualStride = residualStride;
  const cells = cellCount(grid);
  const directoryLength = cells * 8;
  const knownLength =
    directoryLength +
    nodes * (28 + shWords * 4) +
    roots * (height - 1) * residualStride;
  const directorySource = new RangeSource(
    addresses,
    directoryLength,
    signal,
    Number.isSafeInteger(knownLength) && knownLength <= maximumWholeAssetBytes,
  );
  const { bytes: directoryBytes } = await readRange(
    directorySource,
    0,
    directoryLength,
    signal,
  );
  const directory = new Uint32Array(
    directoryBytes.buffer,
    directoryBytes.byteOffset,
    cells * 2,
  );

  // The writer emits tightly packed, independently gzipped blocks in cell order.
  const batches = [];
  let end = 0;
  for (let cell = 0; cell < cells; cell++) {
    const start = directory[2 * cell],
      bytes = directory[2 * cell + 1];
    if (!bytes) {
      continue;
    }
    requireFormat(start === end && bytes > 4, "invalid root block address");
    end = start + bytes;
    let batch = batches[batches.length - 1];
    if (!batch || end - batch.start > 524288) {
      batch = { start, end, cells: [] };
      batches.push(batch);
    }
    batch.end = end;
    batch.cells.push(cell);
  }
  const allowWholeFile =
    Number.isSafeInteger(knownLength) &&
    knownLength + end <= maximumWholeAssetBytes;
  requireFormat(allowWholeFile || !directorySource.hasWholeFile, rangeRequired);
  const blockSource = new RangeSource(blocks, end, signal, allowWholeFile);
  let rangeRequests = 1;
  let rangeBytes = directoryLength;

  const raw = new Uint32Array(roots * 8),
    table = new Uint32Array(roots * height * 3);
  const counts = new Uint16Array(roots * height);
  const sh = shWords ? new Uint32Array(roots * shWords) : undefined;
  const losses = new Uint16Array(roots * (height - 1)),
    seen = new Uint8Array(roots),
    cellRoots = new Map(),
    cellIds = new Uint32Array(roots);
  let cellCursor = 0;
  let nextBatch = 0;
  // The largest legal member holds the entire root set, its tables and IDs.
  const maxMemberBytes =
    Math.ceil((16 + roots * (32 + 12 * height + 2 * (height - 1))) / 4) * 4 +
    4 * roots * (1 + shWords);

  function assemble(cell, data) {
    const [version, first, n, h] = new Uint32Array(data, 0, 4);
    const gainOffset = 16 + n * (32 + 12 * h),
      idsOffset = Math.ceil((gainOffset + 2 * n * (h - 1)) / 4) * 4;
    const shOffset = idsOffset + 4 * n;
    requireFormat(
      version === (directional ? 1 : 0) &&
        n > 0 &&
        h === height &&
        cellCursor + n <= roots &&
        data.byteLength === shOffset + 4 * n * shWords,
      "invalid root block layout",
    );
    const records = new Uint32Array(data, 16, 8 * n),
      levels = new Uint32Array(data, 16 + 32 * n, 3 * n * h);
    const gain = new Uint16Array(data, gainOffset, n * (h - 1)),
      ids = new Uint32Array(data, idsOffset, n);
    const colors = sh && new Uint32Array(data, shOffset, n * shWords);
    requireFormat(ids[0] === first, "root block identity mismatch");
    const cellEnd = cellCursor + n;
    cellIds.set(ids, cellCursor);
    cellRoots.set(cell, cellIds.subarray(cellCursor, cellEnd));
    cellCursor = cellEnd;

    for (let j = 0; j < n; j++) {
      const r = ids[j],
        k = j * 3 * h;
      requireFormat(
        r < roots && !seen[r] && levels[k + 2] >>> 16 === 1,
        "duplicate, invalid or non-singleton root",
      );
      seen[r] = 1;
      let leaves = 0;
      for (let l = 0; l < h; l++) {
        const p = k + 3 * l,
          packed = levels[p + 2],
          front = packed >>> 16;
        if (!front) {
          break;
        }
        requireFormat(
          leaves + front <= 65535,
          "complete cut exceeds count encoding",
        );
        counts[r * h + l] = leaves + front;
        if (l) {
          requireFormat(
            levels[p] + leaves + front <= nodes,
            "cut outside point payload",
          );
        }
        leaves += packed & 65535;
      }
      raw.set(records.subarray(j * 8, j * 8 + 8), r * 8);
      if (sh) {
        sh.set(colors.subarray(j * shWords, (j + 1) * shWords), r * shWords);
      }
      table.set(levels.subarray(k, k + 3 * h), r * 3 * h);
      losses.set(gain.subarray(j * (h - 1), (j + 1) * (h - 1)), r * (h - 1));
    }
  }

  async function readBlocks() {
    while (nextBatch < batches.length) {
      const batch = batches[nextBatch++];
      const { bytes, responseBytes } = await readRange(
        blockSource,
        batch.start,
        batch.end,
        signal,
      );
      rangeRequests += Number(responseBytes > 0);
      rangeBytes += responseBytes;
      const decoder = createDecoder(maxMemberBytes);
      try {
        for (const cell of batch.cells) {
          signal.throwIfAborted();
          const offset = directory[2 * cell] - batch.start + bytes.byteOffset,
            size = directory[2 * cell + 1] - 4;
          requireFormat(
            new DataView(bytes.buffer, offset, 4).getUint32(0, true) === size,
            "invalid gzip frame length",
          );
          assemble(cell, decoder.read(bytes.buffer, offset + 4, size));
        }
      } finally {
        decoder.close();
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(12, batches.length) }, readBlocks),
  );
  requireFormat(seen.every(Boolean), "incomplete global L0");

  const f = new Float32Array(raw.buffer),
    centers = new Float32Array(3 * roots);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let r = 0; r < roots; r++) {
    const radius = 2 ** ((raw[8 * r + 6] >>> 24) / 6 - 18);
    for (let axis = 0; axis < 3; axis++) {
      const x = f[8 * r + axis];
      requireFormat(Number.isFinite(x), "invalid center");
      centers[3 * r + axis] = x;
      lo[axis] = Math.min(lo[axis], x - radius);
      hi[axis] = Math.max(hi[axis], x + radius);
    }
  }
  return {
    asset: {
      spec,
      raw,
      ...(sh && { sh }),
      centers,
      table,
      loss: losses,
      counts,
      cellRoots,
      lo,
      hi,
      allowWholeFile,
      rangeRequests,
      rangeBytes,
    },
    transfer: [
      raw.buffer,
      centers.buffer,
      table.buffer,
      losses.buffer,
      counts.buffer,
      cellIds.buffer,
      ...(sh ? [sh.buffer] : []),
    ],
  };
}
