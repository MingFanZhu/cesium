import EncodedCartesian3 from "../../../Core/EncodedCartesian3.js";
import Rectangle from "../../../Core/Rectangle.js";
import Coordinates from "../../Core/_private/_SceneGISVectorGlobeCoordinates.js";

// Each contiguous run shares a roof sample. Include wall feet even outside the
// vector tile: buffered polygons can depend on a neighboring terrain mesh.
function planarRuns(bounds, coordinates, data) {
  const runs = [];
  for (let first = 0; first < data.length / 4;) {
    const cx = data[first * 4];
    const cy = data[first * 4 + 1];
    let minimumX = cx,
      maximumX = cx,
      minimumY = cy,
      maximumY = cy;
    let end = first;
    do {
      if (data[end * 4 + 2] === 0 && data[end * 4 + 3] === 0) {
        const x = coordinates[end * 2];
        const y = coordinates[end * 2 + 1];
        minimumX = Math.min(minimumX, x);
        maximumX = Math.max(maximumX, x);
        minimumY = Math.min(minimumY, y);
        maximumY = Math.max(maximumY, y);
      }
      ++end;
    } while (
      end < data.length / 4 &&
      data[end * 4] === cx &&
      data[end * 4 + 1] === cy
    );
    runs.push({
      first,
      end,
      minimumX: bounds.minimumX + minimumX,
      maximumX: bounds.minimumX + maximumX,
      minimumY: bounds.maximumY + minimumY,
      maximumY: bounds.maximumY + maximumY,
    });
    first = end;
  }
  return runs;
}

function intersectsChanges(run, changes) {
  for (const extent of changes) {
    if (
      run.maximumX >= extent.minimumX &&
      run.minimumX <= extent.maximumX &&
      run.maximumY >= extent.minimumY &&
      run.minimumY <= extent.maximumY
    ) {
      return true;
    }
  }
  return false;
}

function updatePlanar(batch) {
  const terrain = batch._owner._terrain;
  if (!terrain || batch._anchorRevision === terrain.revision) {
    return;
  }
  // Changes describe one publication only. A returning cached batch can have
  // missed intervening publications and must resolve against the full cover.
  const changes =
    batch._anchorRevision === terrain.revision - 1
      ? terrain.changedExtents
      : undefined;
  const bounds = batch._tileBounds;
  const resources = batch._resources;
  const streams = resources._anchorBuffers;
  const runs = (batch._planarRuns ??= []);
  const encoded = {};
  for (let i = 0; i < streams.length; i += 2) {
    const high = streams[i].values;
    const low = streams[i + 1].values;
    const coordinates = resources._anchorCoordinates[i / 2];
    const data = resources._extrusionData[i / 2];
    const groups = (runs[i / 2] ??= planarRuns(bounds, coordinates, data));
    let firstHigh = Infinity,
      lastHigh = 0,
      firstLow = Infinity,
      lastLow = 0;
    for (const run of groups) {
      if (changes && !intersectsChanges(run, changes)) {
        continue;
      }
      const anchorHeight = terrain.height(
        bounds.minimumX + data[run.first * 4],
        bounds.maximumY + data[run.first * 4 + 1],
      );
      let lastX, lastY, footHeight;
      for (let j = run.first; j < run.end; ++j) {
        const z = data[j * 4 + 2];
        let height = anchorHeight + z;
        if (z === 0 && data[j * 4 + 3] === 0) {
          const x = coordinates[j * 2];
          const y = coordinates[j * 2 + 1];
          if (x !== lastX || y !== lastY) {
            footHeight = terrain.height(
              bounds.minimumX + x,
              bounds.maximumY + y,
            );
            lastX = x;
            lastY = y;
          }
          height = Math.min(height, footHeight);
        }
        // Planar XY is immutable and already encoded by the geometry pipeline.
        const offset = j * 3 + 2;
        EncodedCartesian3.encode(height, encoded);
        if (high[offset] !== Math.fround(encoded.high)) {
          high[offset] = encoded.high;
          firstHigh = Math.min(firstHigh, offset);
          lastHigh = offset + 1;
        }
        if (low[offset] !== Math.fround(encoded.low)) {
          low[offset] = encoded.low;
          firstLow = Math.min(firstLow, offset);
          lastLow = offset + 1;
        }
      }
    }
    if (lastHigh > firstHigh) {
      streams[i].buffer.copyFromArrayView(
        high.subarray(firstHigh, lastHigh),
        firstHigh * 4,
      );
    }
    if (lastLow > firstLow) {
      streams[i + 1].buffer.copyFromArrayView(
        low.subarray(firstLow, lastLow),
        firstLow * 4,
      );
    }
  }
  batch._anchorRevision = terrain.revision;
}

function queryRectangle(batch) {
  let minimumX = Infinity,
    minimumY = Infinity;
  let maximumX = -Infinity,
    maximumY = -Infinity;
  for (const values of batch._resources._anchorCoordinates) {
    for (let i = 0; i < values.length; i += 2) {
      minimumX = Math.min(minimumX, values[i]);
      minimumY = Math.min(minimumY, values[i + 1]);
      maximumX = Math.max(maximumX, values[i]);
      maximumY = Math.max(maximumY, values[i + 1]);
    }
  }
  const bounds = batch._tileBounds;
  const rectangle = Coordinates.rectangle({
    minimumX: minimumX + bounds.minimumX,
    maximumX: maximumX + bounds.minimumX,
    minimumY: minimumY + bounds.maximumY,
    maximumY: maximumY + bounds.maximumY,
  });
  if (rectangle.east - rectangle.west >= Math.PI * 2) {
    rectangle.west = -Math.PI;
    rectangle.east = Math.PI;
  } else {
    rectangle.west = Math.atan2(
      Math.sin(rectangle.west),
      Math.cos(rectangle.west),
    );
    rectangle.east = Math.atan2(
      Math.sin(rectangle.east),
      Math.cos(rectangle.east),
    );
  }
  return rectangle;
}

function updateState(batch, terrain) {
  if (batch._extrusionTerrain === terrain) {
    return;
  }
  batch._extrusionTerrain = terrain;
  const rectangle = (batch._extrusionRectangle ??= queryRectangle(batch));
  const entries = new Map();
  for (const entry of terrain.entries) {
    if (Rectangle.intersection(rectangle, entry.rectangle)) {
      entry.needed = true;
      entries.set(entry, entry.result);
    }
  }
  const previous = batch._extrusionState;
  if (
    previous?.provider === terrain.provider &&
    previous.entries.size === entries.size &&
    [...entries].every(
      ([entry, result]) =>
        previous.entries.has(entry) && previous.entries.get(entry) === result,
    )
  ) {
    return;
  }
  batch._extrusionState = {
    provider: terrain.provider,
    entries,
    // Initial Worker geometry already lies on the ellipsoid.
    applied: !previous && entries.size === 0,
  };
}

function publish(batch, state) {
  const streams = state.result.streams;
  const bytes = streams.reduce(
    (sum, stream) => sum + stream.high.byteLength + stream.low.byteLength,
    0,
  );
  const owner = batch._owner;
  const budget = owner._uploadBudget;
  if (
    budget &&
    budget.bytes > 0 &&
    (performance.now() >= budget.deadline ||
      budget.bytes + bytes > owner._maximumUploadBytesPerFrame)
  ) {
    return;
  }
  for (let i = 0; i < streams.length; i++) {
    for (const [axis, name] of ["high", "low"].entries()) {
      const stream = batch._resources._anchorBuffers[i * 2 + axis];
      const values = streams[i][name];
      let first = Infinity,
        last = 0;
      for (let j = 0; j < values.length; j++) {
        if (values[j] !== stream.values[j]) {
          first = Math.min(first, j);
          last = j + 1;
        }
      }
      if (last > first) {
        stream.buffer.copyFromArrayView(
          values.subarray(first, last),
          first * 4,
        );
      }
      stream.values = values;
    }
  }
  if (budget) {
    budget.bytes += bytes;
  }
  state.result = undefined;
  state.applied = true;
}

function update(batch, frameState) {
  const owner = batch._owner;
  const terrain = owner._terrain;
  if (!terrain) {
    return;
  }
  updateState(batch, terrain);
  const state = batch._extrusionState;
  if (state.applied || state.failed) {
    return;
  }
  if (state.result) {
    publish(batch, state);
    return;
  }
  if (
    batch._extrusionJob ||
    !owner._workers.available ||
    owner._extrusionTaskFrame === frameState.frameNumber
  ) {
    return;
  }
  if (
    [...state.entries.keys()].some((entry) => !entry.result && !entry.failed)
  ) {
    return;
  }
  const resources = batch._resources;
  // Structured clone borrows neither native terrain buffers nor live GPU streams.
  const promise = owner._workers.schedule({
    kind: "extrusion-terrain",
    entries: [...state.entries].map(([entry, result]) => ({
      rectangle: entry.rectangle,
      height: entry.height,
      result,
    })),
    streams: resources._anchorCoordinates.map((coordinates, i) => ({
      coordinates,
      data: resources._extrusionData[i],
    })),
    bounds: {
      minimumX: batch._tileBounds.minimumX,
      maximumY: batch._tileBounds.maximumY,
    },
    origin: batch._origin,
  });
  if (!promise) {
    return;
  }
  owner._extrusionTaskFrame = frameState.frameNumber;
  const job = (batch._extrusionJob = { state });
  promise.then(
    (result) => {
      if (batch._extrusionJob !== job) {
        return;
      }
      batch._extrusionJob = undefined;
      if (batch._extrusionState === state) {
        state.result = result;
      }
      owner._scene.requestRender();
    },
    (error) => {
      if (batch._extrusionJob !== job) {
        return;
      }
      batch._extrusionJob = undefined;
      if (batch._extrusionState === state) {
        state.failed = true;
        owner._errorEvent.raiseEvent({
          layer: owner,
          resource: "extrusion-terrain",
          error,
        });
      }
      owner._scene.requestRender();
    },
  );
}

function pending(batch) {
  const state = batch._extrusionState;
  return !!state && !state.applied && !state.failed;
}

function clear(batch) {
  batch._planarRuns = undefined;
  batch._anchorRevision = undefined;
  batch._extrusionJob = undefined;
  batch._extrusionState = undefined;
  batch._extrusionTerrain = undefined;
}

/** Planar height streams and budgeted Globe building updates. @private */
export default { update, updatePlanar, pending, clear };
