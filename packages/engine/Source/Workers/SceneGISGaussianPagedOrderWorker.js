import createModule from "../Assets/SceneGIS/GaussianPaged/persistent-scalar.mjs";
import GaussianFlattenMath from "../SceneGIS/Core/_private/Gaussian/_SceneGISGaussianFlattenMath.js";
import sampleOrderGroups from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedOrderGroups.js";

// Each primitive owns this Worker and its private WASM linear memory.
let wasm, centerPtr, sourcePtr, cameraPtr, output, pending;
let poolCapacity, sourceCenters, geometry;
let registeredEnd = 0;
let version = 0;

const transformedCenter = new Float64Array(3);

function writeEffectiveCenters(begin, end) {
  const heap = wasm.HEAPF32;
  const base = centerPtr / 4;
  const flatten = geometry.flatten;
  if (!flatten) {
    heap.set(sourceCenters.subarray(begin, end), base + begin);
    return;
  }
  for (let i = begin; i < end; i += 3) {
    GaussianFlattenMath.transformCenter(
      flatten,
      sourceCenters[i],
      sourceCenters[i + 1],
      sourceCenters[i + 2],
      transformedCenter,
    );
    heap.set(transformedCenter, base + i);
  }
}

function setGeometry(next) {
  if (!next || next.revision === geometry?.revision) {
    return;
  }
  geometry = next;
  if (next.flatten && !sourceCenters) {
    const start = centerPtr / 4;
    sourceCenters = new Float32Array(3 * poolCapacity);
    sourceCenters.set(wasm.HEAPF32.subarray(start, start + registeredEnd));
  }
  if (sourceCenters) {
    // Slot contents survive rejection in WASM. Recompute them from the original
    // positions so another revision, including a rejected L0, never compounds.
    writeEffectiveCenters(0, registeredEnd);
    if (!next.flatten) {
      sourceCenters = undefined;
    }
  }
}

async function handle(m) {
  if (m.type === "init") {
    const started = performance.now();
    wasm = await createModule({ locateFile: () => m.wasmUrl });
    poolCapacity = m.capacity;
    centerPtr = wasm._init_pool(m.capacity, m.draw, m.roots, m.rootIdBase);
    if (!centerPtr) {
      throw new Error("Paged order heap capacity exceeded");
    }
    sourcePtr = wasm._source_ptr();
    cameraPtr = wasm._malloc(38 * 8);
    if (!cameraPtr) {
      throw new Error("Paged order heap capacity exceeded");
    }
    output = new ArrayBuffer(m.draw * 4);
    self.postMessage({
      type: "ready",
      heap: wasm.HEAPU8.byteLength,
      elapsed: performance.now() - started,
    });
    return;
  }
  if (m.type === "ack") {
    if (pending?.id !== m.id) {
      throw new Error("Unexpected paged order ACK");
    }
    if (pending.collection) {
      wasm._finish_candidate(+m.accept);
    }
    if (m.accept) {
      version = pending.target;
    }
    pending = undefined;
    output = m.buffer;
    self.postMessage({ type: "ack", id: m.id, version });
    return;
  }
  if (pending || !output || m.base !== version) {
    throw new Error("Invalid paged sort transaction");
  }
  setGeometry(m.geometry);
  let cursor = 0;
  function writeCenters(slot, count) {
    const source = m.centers.subarray(3 * cursor, 3 * (cursor + count));
    const begin = slot * 3;
    const end = begin + source.length;
    if (sourceCenters) {
      sourceCenters.set(source, begin);
      writeEffectiveCenters(begin, end);
    } else {
      wasm.HEAPF32.set(source, centerPtr / 4 + begin);
    }
    registeredEnd = Math.max(registeredEnd, end);
    if (m.sources) {
      wasm.HEAPU32.set(
        m.sources.subarray(cursor, cursor + count),
        sourcePtr / 4 + slot,
      );
    }
    cursor += count;
  }
  const roots = m.roots ?? (m.centers?.length ?? 0) / 3;
  if (roots) {
    writeCenters(0, roots);
  }
  for (let i = 0; i < (m.edits?.length ?? 0); i += 5) {
    const tree = m.edits[i],
      slot = m.edits[i + 1],
      count = m.edits[i + 2],
      cut = m.edits[i + 3],
      generation = m.edits[i + 4];
    if (generation) {
      writeCenters(slot, count);
    }
    wasm._set_cut(tree, slot, count, cut, generation);
  }
  if (
    cursor * 3 !== (m.centers?.length ?? 0) ||
    (m.sources && cursor !== m.sources.length)
  ) {
    throw new Error("Incomplete paged center registration");
  }
  if (m.collection && wasm._build_candidate() !== m.count) {
    throw new Error("Incomplete candidate");
  }
  wasm.HEAPF64.set(m.camera, cameraPtr / 8 + 32);
  const start = performance.now();
  if (wasm._sort_pool(cameraPtr, +m.collection) !== m.count) {
    throw new Error("Incorrect R0 result count");
  }
  const elapsed = performance.now() - start;
  const ids = new Float32Array(output, 0, m.count);
  ids.set(
    wasm.HEAPF32.subarray(
      wasm._output_ptr() / 4,
      wasm._output_ptr() / 4 + m.count,
    ),
  );
  const groups = sampleOrderGroups(ids, wasm.HEAPF32, centerPtr / 4, m.camera);
  pending = { id: m.id, target: m.target, collection: m.collection };
  self.postMessage(
    {
      type: "order",
      id: m.id,
      base: m.base,
      target: m.target,
      geometryRevision: geometry?.revision,
      flattenCenterBytes: sourceCenters?.byteLength ?? 0,
      elapsed,
      ids,
      groups,
    },
    [output],
  );
  output = undefined;
}
self.onmessage = ({ data }) =>
  handle(data).catch((error) =>
    self.postMessage({ type: "error", message: error.message }),
  );
