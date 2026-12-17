import Patterns from "./_SceneGISVectorPatterns.js";
import State from "../../Core/_private/_SceneGISVectorState.js";

function hasZoom(expression) {
  return (
    Array.isArray(expression) &&
    (expression[0] === "zoom" || expression.some(hasZoom))
  );
}

function layerRecord(style, id, order) {
  const definition = style.getLayerDefinition(id);
  const dependencies = { feature: new Set(), global: new Set() };
  for (const value of Object.values(definition.paint ?? {})) {
    State.dependencies(value, dependencies);
  }
  return {
    order,
    definition,
    style,
    stateDependencies: dependencies,
    filterZoom: hasZoom(definition.filter),
  };
}

function recordSignature(record, zoom) {
  if (record.keyZoom !== zoom || record.keyState !== record.stateRevision) {
    const definition = record.definition;
    record.key = [
      zoom >= (definition.minzoom ?? -Infinity) &&
        zoom < (definition.maxzoom ?? Infinity),
      record.style._getGeometryKey(definition.id, zoom, record.context),
      record.filterZoom ? Math.floor(zoom) : "",
      record.stateRevision ?? 0,
    ].join(":");
    record.keyZoom = zoom;
    record.keyState = record.stateRevision;
    record.uniformPaint = record.style._getUniformPaint(
      definition.id,
      zoom,
      record.context,
    );
  }
  return record.key;
}

const paintAttributes = new Set([
  "fill-color",
  "fill-opacity",
  "line-color",
  "line-opacity",
  "line-width",
  "line-gap-width",
  "line-offset",
  "line-blur",
]);

function setRule(layer, layerId, scope, name, value) {
  const style = layer._style._withRule(layerId, scope, name, value);
  if (style === layer._style) {
    return;
  }
  const index = layer._records.findIndex(
    (record) => record.definition.id === layerId,
  );
  const previous = layer._records[index];
  const record = layerRecord(style, layerId, index);
  // Geometry keys still cover zero alpha and changes to the round-join envelope.
  const repaint =
    scope === "paint" &&
    paintAttributes.has(name) &&
    previous.style._supportsUniformPaint(layerId) &&
    style._supportsUniformPaint(layerId);
  record.stateRevision = (previous.stateRevision ?? 0) + Number(!repaint);
  record.styleRevision = (previous.styleRevision ?? 0) + 1;
  record.context = { globalState: layer._states.global };
  if (
    !layer._patterns &&
    record.definition.paint?.[`${record.definition.type}-pattern`] !== undefined
  ) {
    layer._patterns = new Patterns(
      layer,
      layer._maximumGlyphRanges,
      layer._maximumSymbolRequests,
    );
  }
  layer._style = style;
  layer._records[index] = record;
  layer._workers.configuration = {
    ...layer._workers.configuration,
    style: style._snapshot,
  };
  if (record.definition.type === "background") {
    record.batch = previous.batch;
    layer._backgrounds[layer._backgrounds.indexOf(previous)] = record;
  } else {
    const source = layer._sources.get(record.definition.source);
    source.records[source.records.indexOf(previous)] = record;
    source.byId.set(layerId, record);
    if (record.definition.type === "symbol") {
      layer._symbols._styleRevision++;
    }
    source.styleDirty = true;
    if (!repaint) {
      source.styleRevision = (source.styleRevision ?? 0) + 1;
    }
    // A new valid rule can repair a failed preparation without re-fetching MVT.
    for (const entry of source.entries.values()) {
      if (entry.state === "failed" && entry.data !== undefined) {
        entry.state = "received";
      }
    }
  }
  layer._tilesLoaded = false;
  layer._scene.requestRender();
}

function updateSource(state, zoom) {
  if (!state.styleDirty && state.zoom === zoom) {
    return;
  }
  const keys = [];
  for (const record of state.records) {
    if (record.definition.type !== "symbol") {
      keys.push(recordSignature(record, zoom));
    }
  }
  state.signature =
    keys.join("|") + (state.hasSymbols ? `/symbols/${Math.floor(zoom)}` : "");
  state.zoom = zoom;
  state.styleDirty = false;
}

function entrySignature(state, entry) {
  return `${state.signature}/${state.styleRevision ?? 0}/${entry.stateRevision ?? 0}`;
}

/** Style evaluation and tile publication keys. @private */
const StyleRuntime = {
  layerRecord,
  recordSignature,
  setRule,
  updateSource,
  entrySignature,
};
export default StyleRuntime;
