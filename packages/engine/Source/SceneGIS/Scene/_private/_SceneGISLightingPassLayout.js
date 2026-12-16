function output(name, resource, index = 0) {
  return Object.freeze({ name, resource, index });
}

const color = output("color", "color");
const baseRay = output("baseRay", "rays");
const baseWeight = output("baseWeight", "weights", 0);
const baseEnvironment = output("baseEnvironment", "weights", 1);
const coatRay = output("coatRay", "rays", 1);
const coatWeight = output("coatWeight", "weights", 2);
const coatEnvironment = output("coatEnvironment", "weights", 3);
const indirect = output("indirect", "indirect");
const diffuseIndirect = output("diffuseIndirect", "radiance");
const diffuseSource = output("diffuseSource", "ssil", 0);
const diffuseResponse = output("diffuseResponse", "ssil", 1);

const baseReflection = [color, baseRay, baseWeight, baseEnvironment];
const coatReflection = [
  ...baseReflection,
  coatRay,
  coatWeight,
  coatEnvironment,
];

function pass(outputs, auxiliary, mode, mergeIndirect = false) {
  const reflections = outputs.includes(baseRay);
  const coat = outputs.includes(coatRay);
  const aoLocation = outputs.findIndex(
    (entry) => entry === indirect || entry === diffuseIndirect,
  );
  const sourceLocation = outputs.indexOf(diffuseSource);
  const ao = aoLocation !== -1;
  const ssil = sourceLocation !== -1;
  const ssilOnly = sourceLocation === 0;

  const defines = [];
  if (reflections) {
    defines.push("SCENEGIS_SSR_MAIN");
  }
  if (coat) {
    defines.push("SCENEGIS_SSR_COAT_TARGETS");
  }
  if (ao) {
    defines.push("SCENEGIS_AO_MAIN", `SCENEGIS_AO_LOCATION ${aoLocation}`);
  }
  if (ssil) {
    defines.push(
      "SCENEGIS_SSIL_MAIN",
      `SCENEGIS_SSIL_SOURCE_LOCATION ${sourceLocation}`,
      `SCENEGIS_SSIL_RESPONSE_LOCATION ${outputs.indexOf(diffuseResponse)}`,
    );
  }
  if (ssilOnly) {
    defines.push("SCENEGIS_SSIL_ONLY");
  }

  // The exact sampler set depends on the original material and its decorators.
  const inputs = ["material", "linearDepth", "appearance"];
  if (mode === "specular") {
    inputs.push("splitColor");
    defines.push("SCENEGIS_SPLIT_SPECULAR");
    if (mergeIndirect) {
      inputs.push("splitIndirect");
      defines.push("SCENEGIS_SPLIT_INDIRECT");
    }
  } else {
    inputs.push("lights");
  }
  if (mode === "diffuse") {
    defines.push("SCENEGIS_SPLIT_DIFFUSE");
  }
  if (!ssilOnly) {
    inputs.push("modelIbl");
  }

  return Object.freeze({
    outputs: Object.freeze(outputs),
    writesColor: outputs.includes(color),
    inputs: Object.freeze(inputs),
    defines: Object.freeze(defines),
    reflections,
    coat,
    ao,
    ssil,
    mode,
    // Keep the role prefix used by the texture-unit inspector.
    key: `sceneGIS_lighting_${reflections}_${coat}_${ao}_${ssil}_${auxiliary}_${outputs.map((entry) => entry.name).join("-")}_${mode ? `${mode}_` : ""}${mergeIndirect ? "indirect_" : ""}`,
  });
}

function createLayouts(primary, ao, ssil) {
  const indirectOutputs = ao ? [indirect] : [];
  const diffuseOutputs = ssil ? [diffuseSource, diffuseResponse] : [];
  const combined = pass(
    [...primary, ...indirectOutputs, ...diffuseOutputs],
    false,
  );
  const reflectionAndAo = [...primary, ...indirectOutputs];
  const splitLighting =
    reflectionAndAo.length === 8
      ? Object.freeze({
          directional: Object.freeze({
            diffuse: pass([color, ...diffuseOutputs], true, "diffuse"),
            specular: pass(reflectionAndAo, false, "specular"),
          }),
          ordinary: Object.freeze({
            diffuse: pass(
              [color, diffuseIndirect, ...diffuseOutputs],
              true,
              "diffuse",
            ),
            specular: pass(reflectionAndAo, false, "specular", true),
          }),
        })
      : undefined;
  const dedicated = ssil
    ? Object.freeze({
        storage: combined,
        main: pass(reflectionAndAo, false),
        auxiliary: pass(diffuseOutputs, true),
        splitLighting,
      })
    : undefined;
  return Object.freeze({
    combined: Object.freeze({
      storage: combined,
      main: combined,
      splitLighting: ssil ? undefined : splitLighting,
    }),
    dedicated,
    split: Object.freeze({
      storage: combined,
      main: pass([...primary], false),
      auxiliary: pass([color, ...indirectOutputs, ...diffuseOutputs], true),
    }),
  });
}

const layoutsByReflection = [[color], baseReflection, coatReflection].map(
  (primary) =>
    [false, true].map((ao) =>
      [false, true].map((ssil) => createLayouts(primary, ao, ssil)),
    ),
);

function forEffects(reflections, coat, ao, ssil) {
  return layoutsByReflection[reflections ? (coat ? 2 : 1) : 0][Number(ao)][
    Number(ssil)
  ];
}

function select(layouts, capacity) {
  const { combined, dedicated, split } = layouts;
  if (combined.main.outputs.length <= capacity) {
    return combined;
  }
  if (
    dedicated &&
    dedicated.main.outputs.length <= capacity &&
    dedicated.auxiliary.outputs.length <= capacity
  ) {
    return dedicated;
  }
  if (
    split.main.outputs.length <= capacity &&
    split.auxiliary.outputs.length <= capacity
  ) {
    return split;
  }
}

/** Immutable output layouts for the existing deferred lighting passes. @private */
const _SceneGISLightingPassLayout = { forEffects, select };
export default _SceneGISLightingPassLayout;
