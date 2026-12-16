import ColorBlendMode from "../../../Scene/ColorBlendMode.js";
import DeferredProbeLayout from "./_SceneGISDeferredProbeLayout.js";
import ModelEnvironmentLighting from "./_SceneGISModelEnvironmentLighting.js";

function lightingBindings(
  program,
  values,
  probeLayout = DeferredProbeLayout.empty,
) {
  return {
    signature: lightingSignature(program, values, probeLayout),
    program,
    probeLayout,
  };
}

function lightingSignature(program, values, layout) {
  return `${program};${layout.key};${values.join(",")}`;
}

function recordProbeGroup(frame, model, info, key, edl, bindings) {
  let groups = frame.groups.get(key);
  if (!groups) {
    groups = new Map();
    frame.groups.set(key, groups);
  }
  const signature = bindings.targetSignature ?? bindings.signature;
  const existing = groups.get(signature);
  if (existing) {
    existing.affected ||= bindings.probeAffected;
    return;
  }
  groups.set(signature, {
    model,
    material: info.model ? model : undefined,
    family: info.point ? "point" : undefined,
    key,
    edl,
    binding: bindings.program,
    layout: bindings.targetLayout ?? bindings.probeLayout,
    affected: bindings.probeAffected,
  });
}

/** Current model lighting bindings and per-renderer weak resource identities. @private */
class _SceneGISDeferredModelBindings {
  #resourceIds = new WeakMap();
  #nextResourceId = 0;

  #resourceId(resource) {
    if (!resource) {
      return 0;
    }
    let id = this.#resourceIds.get(resource);
    if (id === undefined) {
      id = ++this.#nextResourceId;
      this.#resourceIds.set(resource, id);
    }
    return id;
  }

  resolve(owner, info, key, edl, frame) {
    const model = info.model ? owner : undefined;
    const bindings = this.#compute(model, key, edl, frame);
    if (frame.probeFrame) {
      // The explicit target can need a model that shares a different current representative.
      recordProbeGroup(frame.probeFrame, owner, info, key, edl, bindings);
    }
    return bindings;
  }

  #compute(
    model,
    key,
    edl,
    { frameState, iblSupported, probeCount, probeFrame },
  ) {
    const values = [this.#resourceId(edl)];
    if (model) {
      if (key.includes("HAS_MODEL_COLOR")) {
        const { red, green, blue, alpha } = model.color;
        const blend = ColorBlendMode.getColorBlend(
          model.colorBlendMode,
          model.colorBlendAmount,
        );
        values.push(red, green, blue, alpha, blend);
      }
      if (key.includes("HAS_PRIMITIVE_OUTLINE")) {
        const { red, green, blue, alpha } = model.outlineColor;
        values.push(red, green, blue, alpha);
      }
      if (key.includes("LIGHTING_PBR") && key.includes("HAS_NORMALS")) {
        const light = model.lightColor;
        if (light) {
          values.push("light", light.x, light.y, light.z);
        }
        if (key.includes("USE_IBL_LIGHTING")) {
          return this.#appendIblBindings(
            frameState,
            model,
            iblSupported,
            values,
            probeCount,
            probeFrame,
          );
        }
      }
    }
    return lightingBindings("", values);
  }

  #appendIblBindings(
    frameState,
    model,
    supported,
    values,
    probeCount,
    probeFrame,
  ) {
    const ibl = model.imageBasedLighting;
    const environment = model.environmentMapManager;
    const sky = model._sceneGISSkyReflections;
    const atlas = ModelEnvironmentLighting.specularIblAtlas(model, frameState);
    const harmonics = ModelEnvironmentLighting.diffuseIblCoefficients(
      ibl,
      environment,
      frameState,
    );
    const cubeMap = ibl.specularEnvironmentCubeMap;
    const diffuse =
      supported && (harmonics?.[0] || ibl.useDefaultSphericalHarmonics);
    const customSpecular = supported && (atlas || cubeMap?.ready);
    const specular =
      customSpecular || (supported && ibl.useDefaultSpecularMaps);
    const physicalDiffuse =
      model._sceneGISEnvironmentLighting &&
      ibl.enabled &&
      !ibl.sphericalHarmonicCoefficients &&
      !frameState.sphericalHarmonicCoefficients;
    const factor = ibl.imageBasedLightingFactor;
    const intensity = sky ? 1 : environment.intensity || 1;
    if (diffuse || physicalDiffuse) {
      values.push("diffuse", factor.x * intensity);
      if (!physicalDiffuse && harmonics?.[0]) {
        for (const { x, y, z } of harmonics) {
          values.push(x, y, z);
        }
      }
    }
    if (specular) {
      values.push("specular", factor.y * intensity);
      if (!sky && customSpecular) {
        const texture = atlas ?? cubeMap.texture;
        const source = atlas ? environment : cubeMap;
        values.push(this.#resourceId(texture), source.maximumMipmapLevel);
      }
    }
    // Native IBL may sample in the model's frame. Physical sky sampling is world-fixed.
    if ((diffuse && !physicalDiffuse) || (specular && !sky)) {
      values.push("frame");
      const matrix = model._iblReferenceFrameMatrix;
      for (let i = 0; i < 9; ++i) {
        values.push(matrix[i]);
      }
    }
    // Shader assembly captures the atlas and sky objects, while the numeric uniforms stay live.
    // A resource becoming ready can change this variant before a native draw command rebuilds.
    const program = [
      supported && !!harmonics?.[0],
      !!diffuse,
      !!physicalDiffuse,
      !!specular,
      !!customSpecular,
      this.#resourceId(supported ? atlas : undefined),
      this.#resourceId(sky),
    ].join(",");
    const probeLayout = ModelEnvironmentLighting.deferredProbeLayout(
      model,
      frameState,
      probeCount,
      specular,
      physicalDiffuse,
    );
    const bindings = lightingBindings(program, values, probeLayout);
    if (probeFrame) {
      const { publishedCount, reflections, occlusion } = probeFrame;
      const withOcclusion = ModelEnvironmentLighting.deferredProbeLayout(
        model,
        frameState,
        publishedCount,
        specular,
        physicalDiffuse,
        true,
      );
      const withoutOcclusion = ModelEnvironmentLighting.deferredProbeLayout(
        model,
        frameState,
        reflections ? publishedCount : 0,
        specular,
        physicalDiffuse,
        false,
      );
      bindings.targetLayout = occlusion ? withOcclusion : withoutOcclusion;
      bindings.targetSignature = lightingSignature(
        program,
        values,
        bindings.targetLayout,
      );
      bindings.probeAffected = withOcclusion !== withoutOcclusion;
    }
    return bindings;
  }
}

export default _SceneGISDeferredModelBindings;
