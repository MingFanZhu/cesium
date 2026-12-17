import DeveloperError from "../../../Core/DeveloperError.js";
import SceneGISVectorTileSource from "../../Core/SceneGISVectorTileSource.js";
import renderCover from "../../Core/_private/_SceneGISVectorTileRenderCover.js";
import TileRenderer from "./_SceneGISVectorTileRenderer.js";
import StyleRuntime from "./_SceneGISVectorStyleRuntime.js";

function prepareSources(tilingScheme, style, overrides) {
  const result = new Map();
  for (const id of Object.keys(overrides)) {
    if (!Object.hasOwn(style.sources, id)) {
      throw new DeveloperError(`Unknown source override: ${id}`);
    }
  }
  for (const [id, definition] of Object.entries(style.sources)) {
    let source = overrides[id];
    if (source === undefined) {
      if (definition.tiles?.length !== 1) {
        throw new DeveloperError(
          `Source ${id} must contain exactly one tile URL.`,
        );
      }
      source = new SceneGISVectorTileSource({
        url: definition.tiles[0],
        tilingScheme,
        minimumLevel: definition.minzoom,
        maximumLevel: definition.maxzoom,
        scheme: definition.scheme,
        credit: definition.attribution,
      });
    }
    if (
      !(source instanceof SceneGISVectorTileSource) ||
      source.tilingScheme !== tilingScheme
    ) {
      throw new DeveloperError(
        `Source ${id} must use the layer's canonical tilingScheme.`,
      );
    }
    result.set(id, {
      id,
      byId: new Map(),
      source,
      entries: new Map(),
      visible: [],
      records: [],
      render: new Map(),
      renderDirty: false,
    });
  }
  return result;
}

function clearView(layer) {
  for (const state of layer._sources.values()) {
    for (const entry of state.entries.values()) {
      entry.visible = false;
      layer._scheduler.cancel(entry);
      layer._scheduler.discard(entry);
    }
    state.targets = undefined;
    state.visible.length = 0;
    state.render.clear();
  }
  TileRenderer.clear(layer);
  layer._symbols?.clear();
  layer._tilesLoaded = true;
}

function release(layer, entry) {
  layer._scheduler.cancel(entry);
  layer._scheduler.discard(entry);
  layer._symbols?._tileLayouts.delete(entry);
  entry.symbols = undefined;
  for (const batches of entry.batches.values()) {
    for (const batch of batches) {
      batch.destroy();
    }
  }
  entry.batches.clear();
  entry.data = undefined;
}

function selectRender(layer, state) {
  if (!state.renderDirty) {
    return;
  }
  const previous = state.render;
  state.render = new Map();
  const regions = renderCover.select(
    state.visible,
    Array.from(state.entries.values()),
  );
  for (const { entry, region } of regions) {
    let bounds = state.render.get(entry);
    if (bounds === undefined) {
      bounds = [];
      state.render.set(entry, bounds);
    }
    bounds.push(region.bounds);
  }
  // A newly published child can retire a fallback without a camera change.
  for (const entry of previous.keys()) {
    if (!entry.visible && !state.render.has(entry)) {
      layer._scheduler.discard(entry);
    }
  }
  if (state.hasSymbols) {
    layer._symbols._contentRevision++;
  }
  state.renderDirty = false;
  layer._drawOrderDirty = true;
}

function resetGeometry(layer) {
  for (const state of layer._sources.values()) {
    state.render.clear();
    state.renderDirty = true;
    for (const entry of state.entries.values()) {
      layer._scheduler.discard(entry);
      for (const batches of entry.batches.values()) {
        for (const batch of batches) {
          batch.destroy();
        }
      }
      entry.batches.clear();
      entry.layerSignatures = undefined;
      entry.signature = undefined;
      if (entry.data) {
        entry.state = "received";
      }
    }
  }
}
function synchronize(layer, state, desired) {
  state.targets = desired;
  for (const entry of state.visible) {
    entry.visible = false;
  }
  state.renderDirty ||= desired.length !== state.visible.length;
  for (let i = 0; i < desired.length; i++) {
    const tile = desired[i];
    let entry = state.entries.get(tile.key);
    if (!entry) {
      entry = { ...tile, state: "idle", batches: new Map() };
      state.entries.set(tile.key, entry);
    }
    entry.visible = true;
    state.renderDirty ||= state.visible[i] !== entry;
    state.visible[i] = entry;
  }
  state.visible.length = desired.length;
  selectRender(layer, state);
  const excess = state.entries.size - layer._tileCacheSize;
  const candidates = [];
  const protectedFallbacks = new Set();
  if (excess > 0) {
    const spareSlots = layer._tileCacheSize - state.visible.length;
    for (const entry of state.render.keys()) {
      if (protectedFallbacks.size >= spareSlots) {
        break;
      }
      if (!entry.visible) {
        protectedFallbacks.add(entry);
      }
    }
  }
  for (const entry of state.entries.values()) {
    if (entry.visible) {
      continue;
    }
    layer._scheduler.cancel(entry);
    if (entry.work && !state.render.has(entry)) {
      layer._scheduler.discard(entry);
    }
    if (excess > 0 && !protectedFallbacks.has(entry)) {
      candidates.push(entry);
    }
  }
  if (excess > 0) {
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);
    for (let i = 0; i < excess; i++) {
      const entry = candidates[i];
      state.renderDirty ||= state.render.has(entry);
      release(layer, entry);
      state.entries.delete(entry.key);
    }
  }
}

function update(layer, zoom, frameState) {
  const scheduler = layer._scheduler;
  for (const state of layer._sources.values()) {
    StyleRuntime.updateSource(state, zoom);
    if (state.targets !== state.selection.tiles) {
      synchronize(layer, state, state.selection.tiles);
    }
    if (state.visible.length > 0 && state.source.credit !== undefined) {
      frameState.creditDisplay.addCreditToNextFrame(state.source.credit);
    }
    for (const entry of state.visible) {
      entry.lastUsed = frameState.frameNumber;
      scheduler.request(layer, state, entry);
    }
  }
  layer._tilesLoaded = true;
  scheduler.beginFrame(layer);
  for (const state of layer._sources.values()) {
    for (const entry of state.visible) {
      scheduler.update(layer, state, entry, zoom, frameState);
    }
    selectRender(layer, state);
    for (const entry of state.render.keys()) {
      if (!entry.visible) {
        scheduler.update(layer, state, entry, zoom, frameState);
        entry.lastUsed = frameState.frameNumber;
      }
    }
  }
}

function destroy(layer) {
  for (const state of layer._sources.values()) {
    for (const entry of state.entries.values()) {
      release(layer, entry);
    }
    state.entries.clear();
    state.visible.length = 0;
    state.render.clear();
    state.selection = state.targets = undefined;
  }
}

/** Owns residency, target membership and fallback coverage. @private */
const VectorTileManager = {
  prepareSources,
  clearView,
  update,
  resetGeometry,
  destroy,
};
export default VectorTileManager;
