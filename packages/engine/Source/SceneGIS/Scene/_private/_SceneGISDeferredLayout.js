import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import ContextLimits from "../../../Renderer/ContextLimits.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import Pass from "../../../Renderer/Pass.js";
import BillboardCollection from "../../../Scene/BillboardCollection.js";
import Vector3DTilePrimitive from "../../../Scene/Vector3DTilePrimitive.js";
import SceneMode from "../../../Scene/SceneMode.js";

const opaquePasses = [
  Pass.GLOBE,
  Pass.CESIUM_3D_TILE,
  Pass.OPAQUE,
  Pass.SCENEGIS_VECTOR,
];
// These native stages modify lit color without an MRT response contract yet.
const postLightingBranches = ["HAS_ATMOSPHERE"];
const indirectPostLightingBranches = [
  "FOG",
  "GROUND_ATMOSPHERE",
  "APPLY_MATERIAL",
  "CLIPPING_PLANES",
];
const excluded = ["HAS_MODEL_COLOR", "HAS_SELECTED_FEATURE_ID"];

function isDebugOverlay(command) {
  return (
    command.pass === Pass.OPAQUE &&
    command.owner instanceof Vector3DTilePrimitive &&
    command.owner.debugWireframe
  );
}

function isAnnotation(command) {
  return (
    ((command.pass === Pass.OPAQUE || command.pass === Pass.SCENEGIS_VECTOR) &&
      (command.owner instanceof BillboardCollection ||
        command.shaderProgram?.fragmentShaderSource.defines.includes(
          "SCENEGIS_VECTOR_SYMBOL",
        )) &&
      command.renderState.depthMask) ||
    (command.pass === Pass.SCENEGIS_VECTOR &&
      command.shaderProgram?.fragmentShaderSource.defines.includes(
        "SCENEGIS_VECTOR_ORDERED_EXTRUSION",
      ))
  );
}

function eligible(command) {
  return (
    !(command instanceof ClearCommand) &&
    !isDebugOverlay(command) &&
    command.owner?._sceneGISWater !== true &&
    !isGlobeDepth(command) &&
    !isAnnotation(command)
  );
}

function isGlobeDepth(command) {
  const mask = command.renderState?.colorMask;
  return (
    command.pass === Pass.GLOBE &&
    mask &&
    !mask.red &&
    !mask.green &&
    !mask.blue &&
    !mask.alpha
  );
}

function validateScene(scene) {
  const context = scene.context;
  if (
    !context.webgl2 ||
    !context.colorBufferHalfFloat ||
    !context.colorBufferFloat ||
    !context.depthTexture ||
    ContextLimits.maximumDrawBuffers < 4 ||
    ContextLimits.maximumColorAttachments < 4
  ) {
    throw new RuntimeError(
      "Deferred material layout requires WebGL2, four floating-point targets and depth textures.",
    );
  }
  if (scene.mode !== SceneMode.SCENE3D || scene.useWebVR) {
    throw new DeveloperError(
      "Deferred rendering requires SCENE3D without WebVR.",
    );
  }
  if (scene.msaaSamples !== 1) {
    throw new DeveloperError(
      "Deferred lighting requires msaaSamples = 1. Select TAA or FXAA explicitly.",
    );
  }
}

function validate(
  scene,
  range,
  passState,
  isDeferredModel,
  isDeferredGlobe,
  facts,
) {
  if (passState.viewport.x !== 0 || passState.viewport.y !== 0) {
    throw new DeveloperError(
      "Deferred material layout requires a full viewport.",
    );
  }
  let hasClassification =
    (scene._environmentState.useInvertClassification &&
      range.indices[Pass.CESIUM_3D_TILE] > 0) ||
    [Pass.TERRAIN_CLASSIFICATION, Pass.CESIUM_3D_TILE_CLASSIFICATION].some(
      (pass) => range.indices[pass] > 0,
    );
  let hasFeatureStyle = false;
  let hasOcean = false;
  let hasOceanFabric = false;
  for (const pass of opaquePasses) {
    for (let i = 0; i < range.indices[pass]; ++i) {
      const command = range.commands[pass][i];
      if (!eligible(command)) {
        continue;
      }
      const deferredGlobe = isDeferredGlobe(command);
      if (
        !command.renderState?.depthTest.enabled ||
        !command.renderState.depthMask ||
        (command.renderState.blending.enabled && !deferredGlobe) ||
        defined(command.framebuffer)
      ) {
        throw new DeveloperError(
          "Deferred material layout requires ordinary depth-writing opaque commands.",
        );
      }
      const fs = command.shaderProgram.fragmentShaderSource;
      facts.coat ||= fs.defines.includes("USE_CLEARCOAT");
      facts.supported &&=
        !postLightingBranches.some((name) => fs.defines.includes(name)) &&
        (!facts.indirect ||
          deferredGlobe ||
          !indirectPostLightingBranches.some((name) =>
            fs.defines.includes(name),
          ));
      facts.screenCompatible &&= opaquePasses.includes(command.pass);
      if (deferredGlobe) {
        hasClassification ||= fs.defines.includes("HAS_VECTOR_LAYER");
        hasOcean ||=
          fs.defines.includes("HAS_WATER_MASK") &&
          (fs.defines.includes("SHOW_REFLECTIVE_OCEAN") ||
            fs.defines.includes("APPLY_MATERIAL"));
        hasOceanFabric ||=
          fs.defines.includes("SHOW_REFLECTIVE_OCEAN") &&
          fs.defines.includes("APPLY_MATERIAL");
      }
      hasFeatureStyle ||= fs.defines.includes("HAS_SELECTED_FEATURE_ID");
      const nativeStyling =
        (fs.defines.includes("HAS_MODEL_COLOR") ||
          fs.defines.includes("HAS_SELECTED_FEATURE_ID")) &&
        isDeferredModel(command);
      const unsupported = excluded.find(
        (name) =>
          fs.defines.includes(name) &&
          !(
            nativeStyling &&
            (name === "HAS_MODEL_COLOR" || name === "HAS_SELECTED_FEATURE_ID")
          ),
      );
      if (
        nativeStyling &&
        fs.defines.includes("HAS_SELECTED_FEATURE_ID") &&
        (ContextLimits.maximumDrawBuffers < 5 ||
          ContextLimits.maximumColorAttachments < 5)
      ) {
        throw new RuntimeError(
          "Deferred feature styling requires five floating-point color attachments.",
        );
      }
      if (unsupported) {
        throw new DeveloperError(
          `Deferred material layout does not encode ${unsupported}.`,
        );
      }
    }
  }
  const count =
    4 +
    (hasClassification ? 1 : 0) +
    (hasFeatureStyle || hasOceanFabric ? 1 : 0) +
    (hasOcean ? 1 : 0);
  if (
    (hasClassification || hasOcean) &&
    (ContextLimits.maximumDrawBuffers < count ||
      ContextLimits.maximumColorAttachments < count)
  ) {
    throw new RuntimeError(
      `Deferred ${hasOcean ? "Globe water material" : "classification"} requires ${count} floating-point color attachments.`,
    );
  }
}

function prepareLighting(scene, passState) {
  const ranges = scene._view.frustumCommandsList;
  const environment = scene._environmentState;
  const ao = scene.postProcessStages.ambientOcclusion.enabled;
  const ssil = scene._sceneGISScreenSpaceIndirectLighting?.enabled === true;
  const reflections = scene._sceneGISScreenSpaceReflections?.enabled === true;
  const facts = {
    coat: false,
    indirect: ao || ssil,
    supported: true,
    screenCompatible: true,
  };
  const renderer = scene._sceneGISDeferred;
  for (const range of ranges) {
    validate(
      scene,
      range,
      passState,
      renderer._isModelCommand,
      renderer._isGlobeCommand,
      facts,
    );
  }
  if (!facts.supported || (ao && !scene._hdr) || environment.useWebVR) {
    return undefined;
  }
  const manager = environment.useGlobeDepthFramebuffer
    ? scene._view.globeDepth.colorFramebufferManager
    : scene._view.sceneFramebuffer._colorFramebuffer;
  if (manager.framebuffer !== passState.framebuffer) {
    return undefined;
  }
  const coat = facts.coat && reflections;
  const reflectionCount = reflections ? (coat ? 7 : 4) : 1;
  const auxiliaryCount = 1 + Number(ao) + (ssil ? 2 : 0);
  const count = reflectionCount + auxiliaryCount - 1;
  const capacity = Math.min(
    ContextLimits.maximumDrawBuffers,
    ContextLimits.maximumColorAttachments,
  );
  const split = count > capacity;
  if (split && Math.max(reflectionCount, auxiliaryCount) > capacity) {
    if (ranges.length > 0) {
      throw new DeveloperError(
        `Deferred lighting needs ${count} simultaneous color outputs or split passes of ${reflectionCount} and ${auxiliaryCount} (SSR=${reflections}, clearcoat=${coat}, AO=${ao}, SSIL=${ssil}). MAX_DRAW_BUFFERS=${ContextLimits.maximumDrawBuffers}, MAX_COLOR_ATTACHMENTS=${ContextLimits.maximumColorAttachments}.`,
      );
    }
    return undefined;
  }
  return {
    manager,
    view: scene._view,
    framebuffer: passState.framebuffer,
    screenCompatible: facts.screenCompatible,
    coat,
    ao,
    ssil,
    reflections,
    count,
    split,
    reflectionCount,
    radiance: reflections || scene.frameState._sceneGISWater?.visible === true,
  };
}

/** Deferred material qualification shared by the renderer and its consumers. @private */
const _SceneGISDeferredLayout = {
  validateScene,
  prepareLighting,
  eligible,
  isGlobeDepth,
  isAnnotation,
  isDebugOverlay,
};
export default _SceneGISDeferredLayout;
