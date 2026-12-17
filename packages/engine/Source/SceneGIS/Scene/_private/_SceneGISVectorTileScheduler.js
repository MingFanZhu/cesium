import DeveloperError from "../../../Core/DeveloperError.js";
import Request from "../../../Core/Request.js";
import RequestType from "../../../Core/RequestType.js";
import VectorBatch from "./_SceneGISVectorTileBatch.js";
import StyleRuntime from "./_SceneGISVectorStyleRuntime.js";

/** Network and preparation slots shared across all sources of one layer. @private */
function VectorTileScheduler() {
  this.pendingRequests = 0;
  this.preparing = 0;
  this.retained = 0;
  this.uploads = 0;
  this.decodedFeatures = 0;
  this.decodeMs = 0;
}
VectorTileScheduler.prototype.cancel = function (entry) {
  if (entry.request === undefined) {
    return;
  }
  entry.request.cancel();
  entry.request = undefined;
  entry.state = "idle";
  this.pendingRequests--;
};

function fail(entry, error) {
  entry.state = "failed";
  entry.error = error;
  entry.notified = false;
}

VectorTileScheduler.prototype.request = function (layer, state, entry) {
  if (
    entry.state !== "idle" ||
    this.pendingRequests >= layer._maximumRequests
  ) {
    return;
  }
  const request = new Request({
    throttle: true,
    throttleByServer: true,
    type: RequestType.OTHER,
  });
  let promise;
  try {
    promise = state.source.requestTile(
      entry.x,
      entry.y,
      entry.level,
      request,
      false,
    );
  } catch (error) {
    fail(entry, error);
    return;
  }
  if (promise === undefined) {
    return;
  }
  entry.request = request;
  entry.state = "pending";
  this.pendingRequests++;
  const settled = (data, failed, error) => {
    if (layer.isDestroyed() || entry.request !== request) {
      return;
    }
    entry.request = undefined;
    this.pendingRequests--;
    if (failed) {
      fail(entry, error);
    } else {
      entry.data = data;
      entry.state = "received";
    }
    layer._scene.requestRender();
  };
  Promise.resolve(promise).then(
    (data) => settled(data, false),
    (error) => settled(undefined, true, error),
  );
};

VectorTileScheduler.prototype.discard = function (entry) {
  const work = entry.work;
  if (!work) {
    return;
  }
  for (const [id, batches] of work.batches) {
    if (batches !== entry.batches.get(id)) {
      for (const batch of batches) {
        batch.destroy();
      }
    }
  }
  if (work.result) {
    this.retained--;
  }
  entry.work = undefined;
};

function validatePreparedTile(result, records, allowPicking) {
  if (
    result.kind !== "tile" ||
    !Array.isArray(result.layers) ||
    !Array.isArray(result.symbols) ||
    !Array.isArray(result.errors) ||
    !Number.isSafeInteger(result.features) ||
    !Number.isSafeInteger(result.byteLength) ||
    result.byteLength < 0
  ) {
    throw new DeveloperError("Invalid vector Worker tile result.");
  }
  let bytes = 0;
  for (const group of result.layers) {
    if (
      !records.some(
        (record) =>
          record.id === group.id && record.signature === group.signature,
      ) ||
      !Array.isArray(group.batches)
    ) {
      throw new DeveloperError("Invalid vector Worker style batch.");
    }
    for (const item of group.batches) {
      if (
        (!item.geometries?.length && !item.ground) ||
        !["fill", "line", "circle", "fill-extrusion"].includes(item.kind) ||
        !Array.isArray(item.identities)
      ) {
        throw new DeveloperError("Invalid vector Worker geometry.");
      }
      let itemBytes = 0;
      if (item.ground) {
        const { vertices, triangles, stride, frames } = item.ground;
        if (
          !(vertices instanceof Float32Array) ||
          !(triangles instanceof Float32Array) ||
          stride !== (item.kind === "line" ? 7 : 3) + (item.pattern ? 2 : 0) ||
          vertices.length % (stride * 4) ||
          triangles.length % 4
        ) {
          throw new DeveloperError("Invalid vector Worker ground tables.");
        }
        itemBytes = vertices.byteLength + triangles.byteLength;
        if (frames !== undefined) {
          if (
            !(frames instanceof Float32Array) ||
            frames.length !== triangles.length * 4
          ) {
            throw new DeveloperError("Invalid vector Worker Globe frames.");
          }
          itemBytes += frames.byteLength;
        }
      }
      for (const geometry of item.geometries ?? []) {
        const high = geometry.attributes?.position3DHigh?.values;
        const low = geometry.attributes?.position3DLow?.values;
        if (
          !(high instanceof Float32Array) ||
          !(low instanceof Float32Array) ||
          high.length !== low.length ||
          high.length % 3 ||
          !(geometry.indices instanceof Uint16Array) ||
          geometry.indices.length % 3
        ) {
          throw new DeveloperError(
            "Invalid vector Worker position/index buffers.",
          );
        }
        const count = high.length / 3;
        if (
          item.kind === "fill-extrusion" &&
          (!Number.isFinite(item.minimumHeight) ||
            !Number.isFinite(item.maximumHeight) ||
            item.minimumHeight > item.maximumHeight ||
            !(
              geometry.attributes.extrusionData?.values instanceof Float32Array
            ) ||
            geometry.attributes.extrusionData.componentsPerAttribute !== 4 ||
            !(
              geometry.attributes.vectorAnchor?.values instanceof Float32Array
            ) ||
            geometry.attributes.vectorAnchor.componentsPerAttribute !== 2 ||
            !(geometry.attributes.normal?.values instanceof Float32Array) ||
            geometry.attributes.normal.componentsPerAttribute !== 3)
        ) {
          throw new DeveloperError("Invalid vector Worker extrusion buffers.");
        }
        for (const attribute of Object.values(geometry.attributes)) {
          if (
            !ArrayBuffer.isView(attribute.values) ||
            attribute.values.length !== count * attribute.componentsPerAttribute
          ) {
            throw new DeveloperError("Invalid vector Worker vertex attribute.");
          }
          itemBytes += attribute.values.byteLength;
        }
        if (
          allowPicking &&
          !(geometry.attributes.pickColor?.values instanceof Uint8Array)
        ) {
          throw new DeveloperError("Invalid vector Worker pick buffer.");
        }
        itemBytes += geometry.indices.byteLength;
      }
      if (itemBytes !== item.byteLength) {
        throw new DeveloperError("Invalid vector Worker byte count.");
      }
      bytes += itemBytes;
    }
  }
  if (bytes !== result.byteLength) {
    throw new DeveloperError("Invalid vector Worker tile byte count.");
  }
}

function prepareEntry(layer, state, entry, zoom) {
  if (layer._patterns && !layer._patterns.loaded) {
    return;
  }
  const scheduler = layer._scheduler;
  if (
    entry.work ||
    scheduler.preparing + scheduler.retained >= 2 ||
    !layer._workers.available
  ) {
    return;
  }
  const records = [],
    signatures = new Map(),
    batches = new Map(),
    symbolSignatures = new Map(),
    symbolOrders = [];
  const symbolZoom = Math.floor(zoom);
  for (const record of state.records) {
    const definition = record.definition;
    if (definition.type === "symbol") {
      const key = `${symbolZoom}/${record.styleRevision ?? 0}`;
      symbolSignatures.set(definition.id, key);
      if (entry.symbolSignatures?.get(definition.id) !== key) {
        const order = record.order;
        symbolOrders.push(order);
        records.push({
          id: definition.id,
          order,
        });
      }
      continue;
    }
    const key = `${StyleRuntime.recordSignature(record, zoom)}/${entry.stateVersions?.get(definition.id) ?? 0}`;
    signatures.set(definition.id, key);
    if (entry.layerSignatures?.get(definition.id) === key) {
      if (entry.batches.has(definition.id)) {
        batches.set(definition.id, entry.batches.get(definition.id));
      }
    } else {
      records.push({ id: definition.id, signature: key });
    }
  }
  const parameters = {
    kind: "tile",
    ground: layer._ground,
    globe: layer._globe,
    records,
    zoom,
    maximumLevel: state.source.maximumLevel,
    allowPicking: layer._allowPicking,
    tile: { x: entry.x, y: entry.y, level: entry.level },
    featureStates: layer._states.sources.get(
      state.records[0]?.definition.source,
    ),
    globalState: layer._states.global,
  };
  const transfers = [];
  if (entry.data instanceof ArrayBuffer || ArrayBuffer.isView(entry.data)) {
    const data = entry.data;
    parameters.buffer =
      data instanceof ArrayBuffer
        ? data.slice(0)
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    transfers.push(parameters.buffer);
  } else {
    parameters.data = entry.data;
  }
  const promise = layer._workers.schedule(parameters, transfers);
  if (!promise) {
    return;
  }
  const work = {
    signature: StyleRuntime.entrySignature(state, entry),
    styleRevision: state.styleRevision ?? 0,
    style: layer._style,
    symbolZoom,
    symbolSignatures,
    symbolOrders,
    signatures,
    batches,
    cursor: 0,
  };
  entry.work = work;
  layer._scheduler.preparing++;
  promise.then(
    (result) => {
      if (layer.isDestroyed()) {
        return;
      }
      layer._scheduler.preparing--;
      if (entry.work !== work) {
        return;
      }
      if (work.styleRevision !== (state.styleRevision ?? 0)) {
        layer._scene.requestRender();
        return;
      }
      try {
        validatePreparedTile(result, records, layer._allowPicking);
      } catch (error) {
        layer._scheduler.discard(entry);
        fail(entry, error);
        layer._scene.requestRender();
        return;
      }
      {
        work.result = result;
        layer._scheduler.retained++;
        if (result.featureIds) {
          entry.featureIds = new Map(
            result.featureIds.map(([name, ids]) => [name, new Set(ids)]),
          );
        }
        work.items = result.layers.flatMap((group) => {
          batches.set(group.id, []);
          return group.batches.map((item) => ({ id: group.id, item }));
        });
        if (!entry.counted) {
          layer._scheduler.decodedFeatures += result.features;
          entry.counted = true;
        }
        layer._scheduler.decodeMs += result.decodeMs;
      }
      layer._scene.requestRender();
    },
    (error) => {
      if (layer.isDestroyed()) {
        return;
      }
      layer._scheduler.preparing--;
      if (entry.work !== work) {
        return;
      }
      if (work.styleRevision !== (state.styleRevision ?? 0)) {
        layer._scene.requestRender();
        return;
      }
      layer._scheduler.discard(entry);
      fail(entry, error);
      layer._scene.requestRender();
    },
  );
}

function createBatches(layer, state, entry, frameState, budget) {
  const work = entry.work;
  if (!work?.result) {
    return false;
  }
  while (work.cursor < work.items.length) {
    const { id, item } = work.items[work.cursor];
    if (
      budget.bytes > 0 &&
      (performance.now() >= budget.deadline ||
        budget.bytes + item.byteLength > layer._maximumUploadBytesPerFrame)
    ) {
      return false;
    }
    const record = state.byId.get(id);
    const batch = new VectorBatch(
      layer,
      entry,
      item,
      layer._allowPicking,
      record,
    );
    work.batches.get(id).push(batch);
    batch.update(frameState);
    budget.bytes += item.byteLength;
    work.cursor++;
  }
  for (const [id, batches] of entry.batches) {
    if (batches !== work.batches.get(id)) {
      for (const batch of batches) {
        batch.destroy();
      }
    }
  }
  layer._drawOrderDirty = true;
  entry.batches = work.batches;
  entry.layerSignatures = work.signatures;
  if (work.symbolOrders.length > 0) {
    layer._symbols._contentRevision++;
    const symbols = new Map(entry.symbols);
    for (const order of work.symbolOrders) {
      symbols.delete(order);
    }
    for (const [order, group] of work.result.symbols) {
      symbols.set(order, { ...group, style: work.style });
    }
    entry.symbols = symbols;
    entry.symbolZoom = work.symbolZoom;
    for (const error of work.result.errors) {
      layer._symbols?.report(error.key, new DeveloperError(error.message));
    }
  }
  entry.symbolSignatures = work.symbolSignatures;
  entry.state = "ready";
  state.renderDirty ||= entry.signature === undefined;
  entry.signature = work.signature;
  layer._scheduler.retained--;
  entry.work = undefined;
  layer._scheduler.uploads++;
  return true;
}

VectorTileScheduler.prototype.update = function (
  layer,
  state,
  entry,
  zoom,
  frameState,
) {
  const budget = layer._uploadBudget;
  const desiredSignature = StyleRuntime.entrySignature(state, entry);
  if (entry.work && entry.work.signature !== desiredSignature) {
    layer._scheduler.discard(entry);
  }
  const needsUpload =
    entry.state === "received" ||
    (entry.state === "ready" && entry.signature !== desiredSignature);
  if (needsUpload) {
    try {
      prepareEntry(layer, state, entry, zoom);
      if (
        budget.uploads < layer._maximumUploadsPerFrame &&
        createBatches(layer, state, entry, frameState, budget)
      ) {
        budget.uploads++;
      }
    } catch (error) {
      layer._scheduler.discard(entry);
      fail(entry, error);
    }
  }
  for (const group of entry.batches.values()) {
    for (const batch of group) {
      batch.update(frameState);
    }
  }
  if (
    entry.state !== "failed" &&
    (entry.state !== "ready" || entry.signature !== desiredSignature)
  ) {
    layer._tilesLoaded = false;
  }
  if (entry.state === "failed" && !entry.notified) {
    entry.notified = true;
    layer._errorEvent.raiseEvent({
      layer,
      source: state.id,
      tile: { x: entry.x, y: entry.y, level: entry.level },
      error: entry.error,
    });
  }
};

VectorTileScheduler.prototype.beginFrame = function (layer) {
  const budget = layer._uploadBudget;
  budget.deadline = performance.now() + layer._maximumUploadTimePerFrame;
  budget.bytes = 0;
  budget.uploads = 0;
};
export default VectorTileScheduler;
