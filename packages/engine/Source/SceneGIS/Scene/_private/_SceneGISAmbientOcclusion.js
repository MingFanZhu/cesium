import Color from "../../../Core/Color.js";
import combine from "../../../Core/combine.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import FramebufferManager from "../../../Renderer/FramebufferManager.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import PostProcessStage from "../../../Scene/PostProcessStage.js";
import PostProcessStageComposite from "../../../Scene/PostProcessStageComposite.js";
import SceneMode from "../../../Scene/SceneMode.js";
import common from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOCommon.js";
import debug from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAODebug.js";
import estimate from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOEstimate.js";
import filter from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOFilter.js";
import directional from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAODirectional.js";
import LightingMrt from "./_SceneGISLightingMrt.js";
import IndirectLighting from "./_SceneGISScreenSpaceIndirectLighting.js";

const parameterNames = [
  "intensity",
  "bias",
  "lengthCap",
  "directionCount",
  "stepCount",
];

function uniformValue(value) {
  return typeof value === "function" ? value() : value;
}

/** Current-frame indirect lighting occlusion, owned by the native AO composite. @private */
const SceneGISAmbientOcclusion = {};

SceneGISAmbientOcclusion.createStage = function () {
  const state = {
    ready: false,
    context: undefined,
    values: {},
    receivers: new WeakMap(),
    shaders: new WeakMap(),
  };
  const uniforms = {
    intensity: 1.5,
    bias: 0.03,
    lengthCap: 1.0,
    directionCount: 8,
    stepCount: 8,
    randomTexture: undefined,
    ambientOcclusionOnly: false,
    directionalOcclusion: false,
  };
  const stage = new PostProcessStage({
    name: "czm_ambient_occlusion_debug",
    fragmentShader: debug,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    uniforms: {
      u_occlusion: () =>
        state.filtered?.getColorTexture() ?? state.context.defaultTexture,
      ambientOcclusionOnly: () => uniformValue(uniforms.ambientOcclusionOnly),
    },
  });
  const composite = new PostProcessStageComposite({
    name: "czm_ambient_occlusion",
    stages: [stage],
    uniforms,
  });
  state.uniforms = uniforms;
  composite._sceneGISAmbientOcclusion = state;
  return composite;
};

SceneGISAmbientOcclusion.prepare = function (scene) {
  const ao = scene.postProcessStages.ambientOcclusion;
  const state = ao._sceneGISAmbientOcclusion;
  const wasMainPass = state.mainPass;
  state.sourceDepth = undefined;
  state.ready = false;
  state.directionalReady = false;
  state.mainPass = false;
  state.mainActive = false;
  state.prepassDraws = 0;
  state.estimatePasses = 0;
  scene.frameState._sceneGISAmbientOcclusion = ao.enabled;
  if (!ao.enabled) {
    if (state.directionalAllocated) {
      releaseEstimate(state);
    } else {
      releaseIdleEstimate(state, scene.context, wasMainPass);
    }
    LightingMrt.destroy(state);
    releaseLinearDepth(state, scene._sceneGISDeferred);
    return;
  }
  const context = scene.context;
  if (
    scene.mode !== SceneMode.SCENE3D ||
    !context.webgl2 ||
    !context.depthTexture ||
    !context.colorBufferFloat ||
    !context.colorBufferHalfFloat
  ) {
    throw new RuntimeError(
      "SceneGIS ambient occlusion requires SCENE3D, WebGL2 and floating-point color/depth textures.",
    );
  }
  const u = state.values;
  for (const name of parameterNames) {
    u[name] = uniformValue(state.uniforms[name]);
  }
  u.directionalOcclusion = uniformValue(state.uniforms.directionalOcclusion);
  if (typeof u.directionalOcclusion !== "boolean") {
    throw new DeveloperError("AO directionalOcclusion must be a boolean.");
  }
  if (
    !Number.isFinite(u.lengthCap) ||
    u.lengthCap <= 0 ||
    !Number.isFinite(u.intensity) ||
    u.intensity < 0 ||
    !Number.isFinite(u.bias) ||
    u.bias < 0 ||
    u.bias >= 1 ||
    !Number.isInteger(u.directionCount) ||
    u.directionCount < 2 ||
    !Number.isInteger(u.stepCount) ||
    u.stepCount < 1
  ) {
    throw new DeveloperError(
      "AO requires lengthCap > 0, intensity >= 0, bias in [0, 1), integer directionCount >= 2 and stepCount >= 1.",
    );
  }
  state.context = context;
};

function releaseLinearDepth(state, deferred) {
  const target = state.linearDepth;
  state.depth = state.linearDepth = undefined;
  if (!target) {
    return;
  }
  const depth = target.getColorTexture();
  if (state.sourceDepth === depth) {
    state.sourceDepth = undefined;
  }
  if (depth) {
    deferred?._detachLinearDepth(depth);
  }
  target.destroy();
}

SceneGISAmbientOcclusion.detachDepth = function (scene, depth) {
  const stages = scene.postProcessStages;
  if (!depth || !stages || stages.isDestroyed()) {
    return;
  }
  const state = stages.ambientOcclusion._sceneGISAmbientOcclusion;
  if (state.sourceDepth === depth) {
    state.sourceDepth = undefined;
  }
};

function releaseIdleEstimate(state, context, wasMainPass) {
  const { estimate, filtered } = state;
  if (!estimate?.getColorTexture() && !filtered?.getColorTexture()) {
    return;
  }
  const { drawingBufferWidth: width, drawingBufferHeight: height } = context;
  if (
    wasMainPass &&
    !estimate.isDirty(width, height) &&
    !filtered.isDirty(width, height)
  ) {
    return;
  }

  // Keep the managers and programs ready for the next actual estimate.
  state.estimateCommand.framebuffer = undefined;
  state.filterCommand.framebuffer = undefined;
  estimate.destroy();
  filtered.destroy();
}

function releaseEstimate(state) {
  for (const name of ["estimate", "filtered"]) {
    state[name]?.destroy();
    state[name] = undefined;
  }
  for (const name of ["estimateCommand", "filterCommand"]) {
    state[name]?.shaderProgram.destroy();
    state[name] = undefined;
  }
  state.directionalAllocated = false;
}

function prepareEstimateCommands(state, context, ownDepth = false) {
  const useDirection = state.values.directionalOcclusion;
  if (state.estimate && state.directionalAllocated !== useDirection) {
    releaseEstimate(state);
  }

  if (ownDepth && !defined(state.linearDepth)) {
    state.linearDepth = new FramebufferManager({
      pixelFormat: PixelFormat.RED,
      pixelDatatype: PixelDatatype.FLOAT,
    });
  }
  if (!defined(state.estimate)) {
    state.directionalAllocated = useDirection;
    state.estimate = new FramebufferManager({
      colorAttachmentsLength: useDirection ? 2 : 1,
    });
    state.filtered = new FramebufferManager({
      pixelFormat: useDirection ? PixelFormat.RGBA : PixelFormat.RED,
    });
    const defines = useDirection ? ["SCENEGIS_DIRECTIONAL_OCCLUSION"] : [];
    state.clearLinear = new ClearCommand({ color: Color.TRANSPARENT });
    const uniforms = {
      u_linearDepth: () => state.sourceDepth,
      u_radius: () => state.values.lengthCap,
    };
    state.estimateCommand = context.createViewportQuadCommand(
      new ShaderSource({ defines, sources: [common, estimate] }),
      {
        owner: state,
        uniformMap: combine(uniforms, {
          u_bias: () => state.values.bias,
          u_directions: () => state.values.directionCount,
          u_steps: () => state.values.stepCount,
        }),
      },
    );
    state.filterCommand = context.createViewportQuadCommand(
      new ShaderSource({ defines, sources: [common, filter] }),
      {
        owner: state,
        uniformMap: combine(uniforms, {
          u_estimate: () => state.estimate.getColorTexture(),
          u_moment: () => state.estimate.getColorTexture(1),
          u_intensity: () => state.values.intensity,
        }),
      },
    );
  }
}

SceneGISAmbientOcclusion.prepareEstimateCommands = prepareEstimateCommands;

function allocate(state, scene, sourceDepth) {
  const context = scene.context;
  prepareEstimateCommands(state, context, !defined(sourceDepth));
  for (const buffer of [state.linearDepth, state.estimate, state.filtered]) {
    buffer?.update(
      context,
      context.drawingBufferWidth,
      context.drawingBufferHeight,
    );
  }
  state.sourceDepth = sourceDepth ?? state.linearDepth.getColorTexture();
}

SceneGISAmbientOcclusion.execute = function (scene, passState) {
  const state =
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  if (
    !scene.frameState._sceneGISAmbientOcclusion ||
    !scene.frameState.passes.render
  ) {
    return;
  }
  allocate(state, scene);
  state.clearColor = state.clearLinear;
  state.depth = state.linearDepth;
  state.mainPass = state.mainActive = LightingMrt.begin(
    scene,
    state,
    passState,
    LightingMrt.screenLayout(scene, passState),
  );
};

function estimateOcclusion(state, context, passState) {
  if (state.ready) {
    return;
  }
  passState.framebuffer = state.estimate.framebuffer;
  state.estimateCommand.execute(context, passState);
  passState.framebuffer = state.filtered.framebuffer;
  state.filterCommand.execute(context, passState);
  state.ready = true;
  state.estimatePasses = (state.estimatePasses ?? 0) + 1;
}

// The deferred producer calls this only after the full opaque depth is published.
SceneGISAmbientOcclusion.prepareLighting = function (scene, sourceDepth) {
  if (!scene.frameState._sceneGISAmbientOcclusion) {
    return;
  }
  const state =
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  if (state.values.directionalOcclusion) {
    allocate(state, scene, sourceDepth);
  }
  return state;
};

SceneGISAmbientOcclusion.estimateDirectional = function (state, passState) {
  const original = passState.framebuffer;
  try {
    estimateOcclusion(state, state.context, passState);
    state.directionalReady = true;
  } finally {
    passState.framebuffer = original;
  }
};

SceneGISAmbientOcclusion.postProcessProgram = function (scene) {
  if (!scene._environmentState.usePostProcess) {
    return;
  }
  const ao = scene.postProcessStages.ambientOcclusion;
  const stage = ao.get(0);
  if (
    ao.enabled &&
    ao.ready &&
    stage.enabled &&
    stage.ready &&
    stage._command?.framebuffer &&
    ao._isSupported(scene.context)
  ) {
    return stage._command.shaderProgram;
  }
};

SceneGISAmbientOcclusion.receiver = function (scene, command, directionalMode) {
  const state =
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  const shader = command.shaderProgram;
  const flags = shader.fragmentShaderSource.defines;
  if (
    !(directionalMode ?? state.directionalReady) ||
    !flags.includes("LIGHTING_PBR") ||
    !flags.includes("HAS_NORMALS")
  ) {
    return command;
  }
  let cached = state.receivers.get(command);
  if (!cached) {
    cached = { command: new DrawCommand() };
    state.receivers.set(command, cached);
  }
  if (cached.sourceUniforms !== command.uniformMap) {
    cached.sourceUniforms = command.uniformMap;
    cached.uniformMap = combine(command.uniformMap, {
      u_sceneGISDirectionalOcclusion: () => state.filtered.getColorTexture(),
    });
  }
  let program = state.shaders.get(shader);
  if (!program) {
    const name = "sceneGIS_directional_environment_occlusion";
    const cache = scene.context.shaderCache;
    program = cache.getDerivedShaderProgram(shader, name);
    if (!program) {
      const fs = shader.fragmentShaderSource.clone();
      fs.defines.push("SCENEGIS_DIRECTIONAL_OCCLUSION");
      fs.sources.unshift(directional);
      program = cache.createDerivedShaderProgram(shader, name, {
        vertexShaderSource: shader.vertexShaderSource,
        fragmentShaderSource: fs,
        attributeLocations: shader._attributeLocations,
      });
    }
    state.shaders.set(shader, program);
  }
  const derived = DrawCommand.shallowClone(command, cached.command);
  derived.shaderProgram = program;
  derived.uniformMap = cached.uniformMap;
  return derived;
};

SceneGISAmbientOcclusion.resolveShared = function (scene, passState, shared) {
  const state =
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  if (!state.mainPass) {
    return;
  }
  // Shared SSR owns the depth snapshot; release now-unused standalone capture targets.
  LightingMrt.destroy(state);
  releaseLinearDepth(state, scene._sceneGISDeferred);
  allocate(state, scene, shared.depth.getColorTexture());
  estimateOcclusion(state, scene.context, passState);
  LightingMrt.setOcclusion(
    shared,
    state.filtered.getColorTexture(),
    state.directionalReady,
  );
};

SceneGISAmbientOcclusion.resolve = function (scene, passState, frustum) {
  const state =
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  if (!state.mainActive) {
    return;
  }
  const context = scene.context;
  const original = passState.framebuffer;
  try {
    LightingMrt.resolve(scene, state);
    context.uniformState.updateFrustum(scene.camera.frustum);
    estimateOcclusion(state, context, passState);
    LightingMrt.setOcclusion(
      state,
      state.filtered.getColorTexture(),
      state.directionalReady,
    );
    const ssil = IndirectLighting.render(
      scene,
      state,
      state.linearDepth.getColorTexture(),
    );
    LightingMrt.setIndirect(state, ssil);
    passState.framebuffer = original;
    scene._sceneGISDeferred._composeLighting(state.main, passState);
    if (state.main.needsRadiance) {
      LightingMrt.radiance(scene, state);
    }
  } finally {
    LightingMrt.endComposition(state);
    state.mainActive = false;
    passState.framebuffer = original;
    context.uniformState.updateFrustum(frustum);
  }
  return true;
};

SceneGISAmbientOcclusion.destroy = function (stage) {
  const state = stage._sceneGISAmbientOcclusion;
  state.sourceDepth = undefined;
  state.ready = false;
  state.directionalReady = false;
  state.receivers = new WeakMap();
  state.shaders = new WeakMap();
  releaseEstimate(state);
  LightingMrt.destroy(state);
  releaseLinearDepth(state);
};

export default SceneGISAmbientOcclusion;
