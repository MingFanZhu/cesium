import geometry from "../../Core/_private/_SceneGISVectorTileGeometry.js";
import VectorBatch from "./_SceneGISVectorTileBatch.js";
import StyleRuntime from "./_SceneGISVectorStyleRuntime.js";
import GlobeBackground from "./_SceneGISVectorGlobeBackground.js";

function updateBackgrounds(layer, zoom, frameState) {
  for (const record of layer._backgrounds) {
    const pattern =
      record.definition.paint?.["background-pattern"] !== undefined;
    if (pattern && !layer._patterns.ready) {
      continue;
    }
    const desired = StyleRuntime.recordSignature(record, zoom);
    if (record.signature !== desired) {
      const evaluated = layer._style.evaluateLayer(
        record.definition.id,
        undefined,
        zoom,
        { globalState: layer._states.global },
      );
      let candidate;
      if (evaluated.show && evaluated.paint["background-opacity"] > 0) {
        const bounds = layer._extent;
        const instance = geometry.background(
          bounds.width,
          bounds.height,
          evaluated,
          layer._patterns?.metadata,
        );
        candidate = layer._globe
          ? new GlobeBackground(layer, evaluated)
          : new VectorBatch(
              layer,
              { bounds },
              { kind: "fill", instances: [instance], pattern },
              false,
            );
        try {
          candidate.update(frameState);
          candidate.setRegions([layer._extent]);
        } catch (error) {
          candidate.destroy();
          throw error;
        }
      }
      record.batch?.destroy();
      layer._drawOrderDirty = true;
      record.batch = candidate;
      record.signature = desired;
    } else {
      record.batch?.update(frameState);
    }
  }
}

function publishOrder(layer) {
  if (!layer._drawOrderDirty) {
    return;
  }
  layer._drawOrder.length = 0;
  for (const record of layer._records) {
    if (record.definition.type === "symbol") {
      layer._drawOrder.push(
        ...(layer._symbols.batches.get(record.definition.id) ?? []),
      );
      continue;
    }
    if (record.definition.type === "background") {
      if (record.batch !== undefined) {
        layer._drawOrder.push(record.batch);
      }
      continue;
    }
    const state = layer._sources.get(record.definition.source);
    for (const [entry, regions] of state.render) {
      const batches = entry.batches.get(record.definition.id);
      if (!batches) {
        continue;
      }
      for (const batch of batches) {
        if (batch._regions !== regions) {
          batch.setRegions(regions);
        }
        layer._drawOrder.push(batch);
      }
    }
  }
  layer._drawOrderDirty = false;
}

function clear(layer) {
  layer._drawOrder.length = 0;
  layer._drawOrderDirty = true;
}

function reset(layer) {
  clear(layer);
  for (const record of layer._backgrounds) {
    record.batch?.destroy();
    record.batch = undefined;
    record.signature = undefined;
  }
}

function queue(layer, frameState) {
  if (layer._opacity === 0) {
    return;
  }
  for (const batch of layer._drawOrder) {
    batch.queue(frameState);
  }
}

/** Publishes painter order on membership changes and replays it for each pass. @private */
const TileRenderer = { updateBackgrounds, publishOrder, clear, reset, queue };
export default TileRenderer;
