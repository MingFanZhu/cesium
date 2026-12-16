import RuntimeError from "../../../Core/RuntimeError.js";

const baseCount = 4;
const requiredFields = [
  ["style", "SCENEGIS_DEFERRED_STYLE_TARGET"],
  ["ocean", "SCENEGIS_DEFERRED_OCEAN_LOCATION"],
  ["classification", "SCENEGIS_DEFERRED_CLASSIFICATION_LOCATION"],
  ["depth", "SCENEGIS_DEFERRED_DEPTH_LOCATION"],
];
const extensionDefine = "SCENEGIS_DEFERRED_EXTENSIONS";
const replayDefines = Object.freeze([
  "SCENEGIS_DEFERRED_EXTENSION_ONLY",
  extensionDefine,
]);

// Only these four view requirements affect the mandatory color attachments.
const requiredLayouts = Array.from(
  { length: 1 << requiredFields.length },
  (_, mask) => {
    const layout = { baseCount, count: baseCount };
    const defines = [];
    requiredFields.forEach(([field, define], bit) => {
      if (mask & (1 << bit)) {
        const location = layout.count++;
        layout[field] = location;
        defines.push(field === "style" ? define : `${define} ${location}`);
      }
    });
    layout.defines = Object.freeze(defines);
    return Object.freeze(layout);
  },
);

function required(style, ocean, classification, depth) {
  const mask =
    Number(style) |
    (Number(ocean) << 1) |
    (Number(classification) << 2) |
    (Number(depth) << 3);
  return requiredLayouts[mask];
}

function captureOutput(required, extensionCount, vector, variant, inverse) {
  const count = required.count + extensionCount;
  const prefix = `sceneGIS_deferred_material_${inverse}_${variant}`;
  const suffix = `_vector_${vector}_edl_`;
  return Object.freeze({
    ...required,
    count: count + Number(vector !== undefined),
    extension: extensionCount > 0 ? required.count : undefined,
    extensionCount,
    vector,
    vectorDefine:
      vector === undefined
        ? undefined
        : `SCENEGIS_DEFERRED_VECTOR_OVERLAY_LOCATION ${vector}`,
    programNames: Object.freeze([
      `${prefix}${suffix}false`,
      `${prefix}${suffix}true`,
      `${prefix}_imagery${suffix}false`,
      `${prefix}_imagery${suffix}true`,
    ]),
  });
}

function select(previous, capacity, view, extensionLayout, hasVector) {
  if (view.count > capacity) {
    throw new RuntimeError(
      `Deferred material layout requires ${view.count} floating-point color attachments.`,
    );
  }
  const extensionCombined = view.count + extensionLayout.count <= capacity;
  const combinedCount = extensionCombined ? extensionLayout.count : 0;
  const available = view.count + combinedCount;
  const vector = hasVector && available < capacity ? available : undefined;
  if (
    previous?.required === view &&
    previous.extensionLayout.key === extensionLayout.key &&
    previous.extensionCombined === extensionCombined &&
    previous.main.vector === vector
  ) {
    return previous;
  }

  const inverse = required(view.style !== undefined, false, false, false);
  // Preserve the native cache keys, including the view facts for inverse programs.
  const variant = `${extensionLayout.key}_${extensionCombined}_${inverse.count}${view.ocean !== undefined ? "_ocean" : ""}${view.classification !== undefined ? "_classification" : ""}${view.depth !== undefined ? "_frusta" : ""}`;
  return Object.freeze({
    required: view,
    extensionLayout,
    extensionCombined,
    extensionDefine: extensionLayout.count > 0 ? extensionDefine : undefined,
    main: captureOutput(view, combinedCount, vector, variant, false),
    inverse: captureOutput(inverse, combinedCount, undefined, variant, true),
    replay:
      extensionLayout.count > 0
        ? Object.freeze({
            baseCount: 0,
            count: extensionLayout.count,
            extension: 0,
            extensionCount: extensionLayout.count,
            defines: replayDefines,
          })
        : undefined,
  });
}

function colorAttachments(output, { raw, extensions, ...targets }) {
  const colors = new Array(output.count);
  for (let layer = 0; layer < output.baseCount; ++layer) {
    colors[layer] = raw.getColorTexture(layer);
  }
  if (output.extension !== undefined) {
    for (let layer = 0; layer < output.extensionCount; ++layer) {
      colors[output.extension + layer] = extensions.getColorTexture(layer);
    }
  }
  for (const name of Object.keys(targets)) {
    const location = output[name];
    if (location !== undefined) {
      colors[location] = targets[name];
    }
  }
  return colors;
}

/** Static deferred geometry outputs and their program variants. @private */
const _SceneGISDeferredGeometryLayout = {
  baseCount,
  required,
  select,
  colorAttachments,
};

export default _SceneGISDeferredGeometryLayout;
