import resolveMrt from "../../Renderer/_SceneGISResolveMrt.js";
import combine from "../../../Core/combine.js";
import LightingPointColor from "./_SceneGISLightingPointColor.js";
import defined from "../../../Core/defined.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import LightingTargets from "./_SceneGISLightingTargets.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import RenderState from "../../../Renderer/RenderState.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import BlendFunction from "../../../Scene/BlendFunction.js";
import material from "../../../Shaders/SceneGIS/Reflections/SceneGISSSRMain.js";
import composite from "../../../Shaders/SceneGIS/Reflections/SceneGISSSRComposite.js";
import indirect from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOMain.js";
import diffuse from "../../../Shaders/SceneGIS/IndirectLighting/SceneGISSILMain.js";

const MainColorAccess = Object.freeze({
  NONE: 0,
  DIRECT: 1,
  SNAPSHOT: 2,
});

function mainColorAccess(scene, mrt) {
  const { reflections, ssil } = mrt.template.storage;
  if (mrt.pointColor.sources.length || ssil || mrt.submittedSplit) {
    return MainColorAccess.SNAPSHOT;
  }
  if (!mrt.needsRadiance) {
    return MainColorAccess.NONE;
  }
  // SSR masks opaque radiance before composition. Standalone AO does it after.
  if (reflections && scene.msaaSamples === 1) {
    const source = mrt.framebuffer.getColorTexture(0);
    if (
      source.width === mrt.width &&
      source.height === mrt.height &&
      source.pixelFormat === PixelFormat.RGBA &&
      source.pixelDatatype === PixelDatatype.HALF_FLOAT
    ) {
      return MainColorAccess.DIRECT;
    }
  }
  return MainColorAccess.SNAPSHOT;
}

function screenLayout(scene, passState) {
  const layout = scene._sceneGISDeferred?._lightingLayout;
  if (
    layout?.screenCompatible &&
    layout.view === scene._view &&
    layout.framebuffer === passState.framebuffer
  ) {
    return layout;
  }
}

function releaseFramebuffers(mrt) {
  mrt.framebuffer = mrt.framebuffer?.destroy();
  mrt.auxiliaryFramebuffer = mrt.auxiliaryFramebuffer?.destroy();
  releaseSplitLighting(mrt);
}

function releaseSplitLighting(mrt) {
  mrt.splitLighting?.framebuffer.destroy();
  mrt.splitLighting = undefined;
}

function releaseLayout(mrt) {
  releaseFramebuffers(mrt);
  mrt.mask?.shaderProgram.destroy();
  mrt.composite?.shaderProgram.destroy();
  mrt.mask = undefined;
  mrt.composite = undefined;
  mrt.mainCommands = undefined;
  mrt.auxiliaryCommands = undefined;
  mrt.source = undefined;
  mrt.passState = undefined;
  mrt.pointColor?.release();
}

function releaseMain(state) {
  const mrt = state.main;
  state.main = undefined;
  state.radianceTexture = undefined;
  releaseLayout(mrt);
  LightingTargets.release(mrt);
}

function clearSnapshot(context, state, mrt) {
  if (mrt.snapshotCleared) {
    return;
  }
  const passState = mrt.passState;
  const original = passState.framebuffer;
  try {
    passState.framebuffer = mrt.snapshot.framebuffer;
    state.clearColor.execute(context, passState);
    mrt.snapshotCleared = true;
  } finally {
    passState.framebuffer = original;
  }
}

function createSnapshotFramebuffer(context, state, mrt, pass) {
  const existing = mrt.snapshot;
  const snapshot = LightingTargets.acquireSnapshot(context, mrt);
  try {
    clearSnapshot(context, state, mrt);
    return new Framebuffer({
      context,
      colorTextures: framebufferTextures(
        state,
        mrt,
        pass,
        snapshot.getColorTexture(),
      ),
      destroyAttachments: false,
    });
  } catch (error) {
    if (!existing) {
      LightingTargets.releaseSnapshot(mrt);
      mrt.snapshotCleared = false;
    }
    throw error;
  }
}

function framebufferTextures(state, mrt, pass, color) {
  return pass.outputs.map(({ resource, index }) => {
    if (resource === "color") {
      return color;
    }
    return (resource === "rays" ? state.rays : mrt[resource]).getColorTexture(
      index,
    );
  });
}

function bindFramebuffers(context, state, mrt, template, source, sceneColor) {
  releaseFramebuffers(mrt);
  const { main, auxiliary } = template;
  mrt.framebuffer = new Framebuffer({
    context,
    colorTextures: framebufferTextures(state, mrt, main, sceneColor),
    depthStencilTexture: source.depthStencilTexture,
    destroyAttachments: false,
  });
  if (auxiliary && !auxiliary.writesColor) {
    mrt.auxiliaryFramebuffer = new Framebuffer({
      context,
      colorTextures: framebufferTextures(state, mrt, auxiliary),
      destroyAttachments: false,
    });
  }
  if (mrt.template !== template) {
    mrt.mainCommands.programs = new WeakMap();
    mrt.auxiliaryCommands.programs = new WeakMap();
  }
  mrt.source = source;
  mrt.template = template;
  mrt.split = defined(auxiliary);
}

function allocate(scene, state, selected) {
  const context = scene.context;
  const { manager, template, radiance, view } = selected;
  const source = manager.framebuffer;
  const sceneColor = manager.getColorTexture();
  const { width, height } = sceneColor;
  const previous = state.main;
  const sameViewSize =
    defined(previous) &&
    previous.view === view &&
    previous.width === width &&
    previous.height === height;
  const storage = template.storage;
  if (
    sameViewSize &&
    previous.template.storage === storage &&
    previous.needsRadiance === radiance
  ) {
    if (previous.source !== source || previous.template !== template) {
      try {
        bindFramebuffers(
          context,
          state,
          previous,
          template,
          source,
          sceneColor,
        );
      } catch (error) {
        releaseMain(state);
        throw error;
      }
    }
    return previous;
  }

  const mrt = {
    ao: storage.ao,
    needsRadiance: radiance,
    view,
    width,
    height,
    mainCommands: commandCache(),
    auxiliaryCommands: commandCache(),
  };
  if (defined(previous)) {
    state.main = undefined;
    state.radianceTexture = undefined;
    releaseLayout(previous);
    if (sameViewSize) {
      LightingTargets.transfer(previous, mrt, storage);
    }
    LightingTargets.release(previous);
  }

  try {
    LightingTargets.allocate(context, mrt, storage);
    bindFramebuffers(context, state, mrt, template, source, sceneColor);
    createComposition(scene, state, mrt);
  } catch (error) {
    releaseLayout(mrt);
    LightingTargets.release(mrt);
    throw error;
  }
  state.main = mrt;
  return mrt;
}

function createComposition(scene, state, mrt) {
  const context = scene.context;
  const { needsRadiance: radiance } = mrt;
  const { reflections, coat, ao, ssil } = mrt.template.storage;
  // Exclude the native background from the opaque radiance mip chain.
  if (radiance) {
    mrt.mask = context.createViewportQuadCommand(
      `uniform sampler2D u_color;
     uniform sampler2D u_coverage;
     ${ao ? "uniform sampler2D u_indirect; uniform sampler2D u_occlusion;" : ""}
     ${ssil ? "uniform sampler2D u_ssil;" : ""}
     ${!reflections && !ao ? "uniform sampler2D u_depth;" : ""}
     void main() {
       ivec2 pixel = ivec2(gl_FragCoord.xy);
       float coverage = ${!reflections && !ao ? "float(texelFetch(u_depth, pixel, 0).r > 0.0)" : "texelFetch(u_coverage, pixel, 0).a"};
       vec3 color = texelFetch(u_color, pixel, 0).rgb;
       ${ao ? "color += (texelFetch(u_occlusion, pixel, 0).r - 1.0) * texelFetch(u_indirect, pixel, 0).rgb;" : ""}
       ${ssil ? "color += texelFetch(u_ssil, pixel, 0).rgb;" : ""}
       out_FragColor = vec4(color * coverage, coverage);
     }`,
      {
        framebuffer: mrt.radiance.framebuffer,
        uniformMap: {
          u_color: () =>
            mrt.colorAccess === MainColorAccess.DIRECT
              ? mrt.framebuffer.getColorTexture(0)
              : mrt.snapshot.getColorTexture(),
          u_coverage: () =>
            reflections
              ? mrt.weights.getColorTexture(0)
              : mrt.indirect.getColorTexture(),
          u_ssil: () => mrt.ssilTexture,
          u_depth: () => state.depth.getColorTexture(),
          u_indirect: () => mrt.indirect.getColorTexture(),
          u_occlusion: () => mrt.occlusionTexture,
        },
      },
    );
  }
  const defines = [];
  if (reflections) {
    defines.push("SCENEGIS_SSR_MAIN");
  }
  if (coat) {
    defines.push("SCENEGIS_SSR_COAT_TARGETS");
  }
  if (ao) {
    defines.push("SCENEGIS_AO_MAIN");
  }
  if (ssil) {
    defines.push("SCENEGIS_SSIL_MAIN");
  }
  mrt.composite = context.createViewportQuadCommand(
    new ShaderSource({
      defines,
      sources: [composite],
    }),
    {
      renderState: RenderState.fromCache({
        blending: {
          enabled: true,
          functionSourceRgb: BlendFunction.ONE,
          functionDestinationRgb: BlendFunction.ONE,
          functionSourceAlpha: BlendFunction.ZERO,
          functionDestinationAlpha: BlendFunction.ONE,
        },
      }),
      uniformMap: {
        u_base: () => state.result.getColorTexture(0),
        u_coat: () => state.result.getColorTexture(1),
        u_baseWeight: () => mrt.weights.getColorTexture(0),
        u_baseEnvironment: () => mrt.weights.getColorTexture(1),
        u_coatWeight: () => mrt.weights.getColorTexture(2),
        u_coatEnvironment: () => mrt.weights.getColorTexture(3),
        u_indirect: () => mrt.indirect.getColorTexture(),
        u_ssil: () => mrt.ssilTexture,
        u_occlusion: () => mrt.occlusionTexture,
        u_directionalOcclusion: () => mrt.directionalOcclusion,
      },
    },
  );
  mrt.pointColor = new LightingPointColor(mrt.composite, () =>
    mrt.snapshot.getColorTexture(),
  );
}

function releaseResizedTargets(state, width, height) {
  const mrt = state?.main;
  if (mrt && (mrt.width !== width || mrt.height !== height)) {
    releaseMain(state);
  }
}

const modelIblDefines = ["USE_IBL_LIGHTING", "DIFFUSE_IBL", "SPECULAR_IBL"];

function commandCache() {
  return { programs: new WeakMap(), commands: new WeakMap() };
}

function splitLightingCache(context, state, mrt, passes) {
  const uniforms = {
    u_sceneGISSplitColor: () => mrt.snapshot.getColorTexture(),
  };
  if (passes.specular.inputs.includes("splitIndirect")) {
    uniforms.u_sceneGISSplitIndirect = () => mrt.radiance.getColorTexture();
  }
  const framebuffer = createSnapshotFramebuffer(
    context,
    state,
    mrt,
    passes.diffuse,
  );
  return {
    passes,
    framebuffer,
    diffuse: commandCache(),
    specular: {
      ...commandCache(),
      uniforms,
      combinedUniforms: new WeakMap(),
    },
  };
}

function lightingProgram(context, shader, pass) {
  const { reflections, ao, ssil, mode } = pass;
  const name = pass.key;
  let program = context.shaderCache.getDerivedShaderProgram(shader, name);
  if (!defined(program)) {
    const fs = shader.fragmentShaderSource.clone();
    if (mode === "diffuse") {
      fs.defines = fs.defines.filter(
        (define) =>
          define !== "SPECULAR_IBL" && define !== "SCENEGIS_PROBE_RADIANCE",
      );
    } else if (mode === "specular") {
      fs.defines = fs.defines.filter(
        (define) =>
          define !== "DIFFUSE_IBL" && define !== "SCENEGIS_PROBE_VISIBILITY",
      );
    } else if (
      !pass.inputs.includes("modelIbl") &&
      fs.defines.includes("LIGHTING_PBR")
    ) {
      fs.defines = fs.defines.filter(
        (define) => !modelIblDefines.includes(define),
      );
    }
    fs.defines.push(...pass.defines);
    fs.sources = fs.sources.map((source) =>
      ShaderSource.replaceMain(source, "sceneGISSSRMain"),
    );
    if (reflections) {
      fs.sources.unshift(material);
    }
    if (ao) {
      fs.sources.unshift(indirect);
    }
    if (ssil) {
      fs.sources.unshift(diffuse);
    }
    const writeLinear =
      mode === "diffuse"
        ? "out_FragColor = vec4(sceneGISSplitLinearColor, u_sceneGISDeferredGroup);"
        : "";
    fs.sources.push(
      `void main() { sceneGISSSRMain(); ${reflections ? "sceneGISSSRWriteMaterial();" : ""} ${ao ? "sceneGISWriteIndirect();" : ""} ${ssil ? "sceneGISSILWrite();" : ""} ${writeLinear} }`,
    );
    program = context.shaderCache.createDerivedShaderProgram(shader, name, {
      vertexShaderSource: shader.vertexShaderSource,
      fragmentShaderSource: fs,
      attributeLocations: shader._attributeLocations,
    });
  }
  return program;
}

function lightingCommand(scene, state, command, pass, cache, framebuffer) {
  const { programs, commands } = cache;
  const shader = command.shaderProgram;
  let program = programs.get(shader);
  if (!defined(program)) {
    program = lightingProgram(scene.context, shader, pass);
    programs.set(shader, program);
  }
  const derived = DrawCommand.shallowClone(command, commands.get(command));
  commands.set(command, derived);
  derived.shaderProgram = program;
  derived.framebuffer = framebuffer;
  if (cache.uniforms) {
    const source = command.uniformMap;
    let uniforms = cache.combinedUniforms.get(source);
    if (!uniforms) {
      uniforms = combine(cache.uniforms, source);
      cache.combinedUniforms.set(source, uniforms);
    }
    derived.uniformMap = uniforms;
  }
  ++state.mainDraws;
  return derived;
}

/**
 * Shares AO/reflection outputs while borrowing native main-pass color/depth.
 * @private
 */
const SceneGISLightingMrt = {
  screenLayout,
  releaseResized(scene) {
    const width = scene.drawingBufferWidth;
    const height = scene.drawingBufferHeight;
    releaseResizedTargets(
      scene._sceneGISScreenSpaceReflections?._state,
      width,
      height,
    );
    releaseResizedTargets(
      scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion,
      width,
      height,
    );
    releaseResizedTargets(
      scene._sceneGISScreenSpaceIndirectLighting?._state,
      width,
      height,
    );
  },
  begin(scene, state, passState, selected) {
    if (!defined(selected)) {
      return false;
    }
    state.depth.update(
      scene.context,
      scene.drawingBufferWidth,
      scene.drawingBufferHeight,
      1,
      PixelDatatype.FLOAT,
      scene._sceneGISDeferred?._multiFrustum ? PixelFormat.RG : PixelFormat.RED,
    );
    if (state.depth === state.linearDepth) {
      state.sourceDepth = state.depth.getColorTexture();
    }
    state.radianceTexture = undefined;
    const mrt = allocate(scene, state, selected);
    mrt.passState = passState;
    mrt.snapshotCleared = false;
    mrt.colorAccess = MainColorAccess.NONE;
    mrt.submittedSplit = false;
    mrt.pointColor.begin();
    const original = passState.framebuffer;
    try {
      // Clear owned outputs only. Native color/depth already contain the background.
      for (const buffer of [state.rays, mrt.weights, mrt.indirect, mrt.ssil]) {
        if (defined(buffer)) {
          passState.framebuffer = buffer.framebuffer;
          state.clearColor.execute(scene.context, passState);
        }
      }
      if (!scene._sceneGISDeferred?._active) {
        passState.framebuffer = state.depth.framebuffer;
        state.clearColor.execute(scene.context, passState);
      }
    } finally {
      passState.framebuffer = original;
    }
    state.mainDraws = 0;
    return true;
  },

  program: lightingProgram,

  command(scene, state, command, pass, split) {
    const mrt = state.main;
    if (split) {
      // This path is used only for actual light submissions, not preparation.
      mrt.submittedSplit = true;
      if (mrt.splitLighting?.passes !== split) {
        releaseSplitLighting(mrt);
        mrt.splitLighting = splitLightingCache(
          scene.context,
          state,
          mrt,
          split,
        );
      }
      const cache = mrt.splitLighting;
      const diffuse = pass === split.diffuse;
      if (diffuse) {
        clearSnapshot(scene.context, state, mrt);
      }
      return lightingCommand(
        scene,
        state,
        command,
        pass,
        diffuse ? cache.diffuse : cache.specular,
        diffuse ? cache.framebuffer : mrt.framebuffer,
      );
    }
    const auxiliary = pass === mrt.template.auxiliary;
    if (auxiliary && pass.writesColor) {
      mrt.auxiliaryFramebuffer ??= createSnapshotFramebuffer(
        scene.context,
        state,
        mrt,
        pass,
      );
      clearSnapshot(scene.context, state, mrt);
    }
    return lightingCommand(
      scene,
      state,
      command,
      pass,
      auxiliary ? mrt.auxiliaryCommands : mrt.mainCommands,
      auxiliary ? mrt.auxiliaryFramebuffer : mrt.framebuffer,
    );
  },

  resolve(scene, state) {
    const mrt = state.main;
    mrt.colorAccess = mainColorAccess(scene, mrt);
    if (mrt.colorAccess !== MainColorAccess.SNAPSHOT) {
      return;
    }

    // The copy covers the full snapshot; deferred material already populated depth.
    const snapshot = LightingTargets.acquireSnapshot(scene.context, mrt);
    resolveMrt(
      scene.context,
      mrt.framebuffer,
      snapshot.framebuffer,
      mrt.width,
      mrt.height,
      1,
      false,
    );
  },

  radiance(scene, state) {
    state.main.mask.execute(scene.context);
    state.radianceTexture = state.main.radiance.getColorTexture();
  },

  setOcclusion(state, texture, directional) {
    state.main.occlusionTexture = texture;
    state.main.directionalOcclusion = directional;
  },

  setIndirect(state, texture) {
    state.main.ssilTexture = texture;
  },

  endComposition(state) {
    const mrt = state.main;
    mrt.occlusionTexture = undefined;
    mrt.directionalOcclusion = undefined;
    mrt.ssilTexture = undefined;
    mrt.pointColor.sources.length = 0;
  },

  destroy(state) {
    if (defined(state.main)) {
      releaseMain(state);
    }
  },
};

export default SceneGISLightingMrt;
