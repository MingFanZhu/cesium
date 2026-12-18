import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import ContextLimits from "../../../Renderer/ContextLimits.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import Pass from "../../../Renderer/Pass.js";
import BillboardCollection from "../../../Scene/BillboardCollection.js";
import Vector3DTilePrimitive from "../../../Scene/Vector3DTilePrimitive.js";
import SceneMode from "../../../Scene/SceneMode.js";
import LightingPassLayout from "./_SceneGISLightingPassLayout.js";
import GeometryLayout from "./_SceneGISDeferredGeometryLayout.js";
import MaterialExtensions from "./_SceneGISDeferredMaterialExtensions.js";
import shaderInfo from "./_SceneGISDeferredShaderInfo.js";

const opaquePasses = [
  Pass.GLOBE,
  Pass.CESIUM_3D_TILE,
  Pass.OPAQUE,
  Pass.SCENEGIS_VECTOR,
];
const classificationPasses = [
  Pass.TERRAIN_CLASSIFICATION,
  Pass.CESIUM_3D_TILE_CLASSIFICATION,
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

function geometryCapacity() {
  return Math.min(
    ContextLimits.maximumDrawBuffers,
    ContextLimits.maximumColorAttachments,
  );
}

function validateScene(scene) {
  const context = scene.context;
  if (
    !context.webgl2 ||
    !context.colorBufferHalfFloat ||
    !context.colorBufferFloat ||
    !context.depthTexture ||
    geometryCapacity() < GeometryLayout.baseCount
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

function validate(scene, renderer, range, passState, facts) {
  if (passState.viewport.x !== 0 || passState.viewport.y !== 0) {
    throw new DeveloperError(
      "Deferred material layout requires a full viewport.",
    );
  }
  let hasClassification =
    (scene._environmentState.useInvertClassification &&
      range.indices[Pass.CESIUM_3D_TILE] > 0) ||
    classificationPasses.some((pass) => range.indices[pass] > 0);
  let hasFeatureStyle = false;
  let hasOcean = false;
  let hasOceanFabric = false;
  for (const pass of opaquePasses) {
    for (let i = 0; i < range.indices[pass]; ++i) {
      const command = range.commands[pass][i];
      if (!eligible(command)) {
        continue;
      }
      const renderState = command.renderState;
      const globePass = command.pass === Pass.GLOBE;
      let info;
      if (
        !renderState?.depthTest.enabled ||
        !renderState.depthMask ||
        defined(command.framebuffer) ||
        (renderState.blending.enabled &&
          (!globePass || !(info = shaderInfo(renderer, command)).globe))
      ) {
        throw new DeveloperError(
          "Deferred material layout requires ordinary depth-writing opaque commands.",
        );
      }
      info ??= shaderInfo(renderer, command);
      const deferredGlobe = globePass && info.globe;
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
        hasClassification ||= info.globeVector;
        hasOcean ||= info.globeWater;
        hasOceanFabric ||= info.globeOceanFabric;
      }
      hasClassification ||= info.modelVector;
      hasFeatureStyle ||= info.featureStyle;
      const nativeStyling =
        (fs.defines.includes("HAS_MODEL_COLOR") || info.featureStyle) &&
        info.model;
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
        info.featureStyle &&
        geometryCapacity() <
          GeometryLayout.required(true, false, false, false).count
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
      facts.extensionStyleTarget ||= info.globeOceanFabric;
      if (info.model) {
        facts.extensionStyleTarget ||= info.featureStyle;
        for (const name of info.extensionDefines) {
          facts.extensionDefines.add(name);
        }
      }
    }
  }
  const { count } = GeometryLayout.required(
    hasFeatureStyle || hasOceanFabric,
    hasOcean,
    hasClassification,
    false,
  );
  if ((hasClassification || hasOcean) && geometryCapacity() < count) {
    throw new RuntimeError(
      `Deferred ${hasOcean ? "Globe water material" : "classification"} requires ${count} floating-point color attachments.`,
    );
  }
}

function getExtensionLayout(renderer, defines, styleTarget) {
  const key = `${[...defines].sort().join(";")}_${styleTarget}`;
  const layouts = renderer._extensionLayouts;
  let layout = layouts.get(key);
  if (!layout) {
    layout = MaterialExtensions.layout(defines, styleTarget);
    layouts.set(key, layout);
  }
  return layout;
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
    extensionDefines: ranges.length > 0 ? new Set() : undefined,
    extensionStyleTarget: false,
  };
  const renderer = scene._sceneGISDeferred;
  for (const range of ranges) {
    validate(scene, renderer, range, passState, facts);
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
  const layouts = LightingPassLayout.forEffects(reflections, coat, ao, ssil);
  const template = LightingPassLayout.select(layouts, geometryCapacity());
  if (!defined(template)) {
    if (ranges.length > 0) {
      const count = layouts.combined.main.outputs.length;
      const reflectionCount = layouts.split.main.outputs.length;
      const auxiliaryCount = layouts.split.auxiliary.outputs.length;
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
    template,
    extensionLayout: facts.extensionDefines
      ? getExtensionLayout(
          renderer,
          facts.extensionDefines,
          facts.extensionStyleTarget,
        )
      : undefined,
    split: defined(template.auxiliary),
    radiance: reflections || scene.frameState._sceneGISWater?.visible === true,
  };
}

/** Deferred material qualification shared by the renderer and its consumers. @private */
const _SceneGISDeferredLayout = {
  opaquePasses,
  classificationPasses,
  validateScene,
  geometryCapacity,
  prepareLighting,
  eligible,
  isGlobeDepth,
  isAnnotation,
  isDebugOverlay,
};
export default _SceneGISDeferredLayout;
