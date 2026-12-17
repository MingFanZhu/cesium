import ShaderPreparation from "../../../Renderer/_private/_SceneGISShaderPreparation.js";
import DerivedCommand from "../../../../Scene/DerivedCommand.js";
import defined from "../../../../Core/defined.js";
import BlendFunction from "../../../../Scene/BlendFunction.js";
import BlendingState from "../../../../Scene/BlendingState.js";
import DrawCommand from "../../../../Renderer/DrawCommand.js";
import Pass from "../../../../Renderer/Pass.js";
import ShaderSource from "../../../../Renderer/ShaderSource.js";
import SceneMode from "../../../../Scene/SceneMode.js";
import PerspectiveFrustum from "../../../../Core/PerspectiveFrustum.js";
import SceneGISAtmosphereReferenceFrame from "./Atmosphere/_SceneGISAtmosphereReferenceFrame.js";
import SceneGISEnvironmentEffectsPipeline from "./_SceneGISEnvironmentEffectsPipeline.js";
import ScreenPass from "./_SceneGISEnvironmentScreenPass.js";
import EnvironmentBloomPass from "./PostProcess/_SceneGISEnvironmentBloomPass.js";
import VolumetricCloudPass from "./Clouds/_SceneGISVolumetricCloudPass.js";
import PagedRender, {
  acquirePagedColorProgram,
} from "../Gaussian/Paged/_SceneGISGaussianPagedRender.js";
import EnvironmentRenderResources, {
  aerialFragmentSource,
  forwardFragmentSource,
  createProgram,
  createResources,
  destroyResources,
} from "./_SceneGISEnvironmentRenderResources.js";
import CloudShadowPass from "./Clouds/_SceneGISCloudShadowPass.js";
import CelestialLighting from "./Atmosphere/_SceneGISCelestialLighting.js";

const { updateFrame, isUnderground, updateStarRotation } = CelestialLighting;
/**
 * Coordinates the environment pipeline and its shared uniform bindings.
 *
 * @private
 */
function SceneGISEnvironmentEffectsRenderer(options) {
  SceneGISEnvironmentEffectsPipeline.call(this);
  this._mode = options.mode;
  this._world = options.world;
  this._owner = options.owner;

  this._renderResources = new EnvironmentRenderResources(this);
  this._cloudPass = new VolumetricCloudPass(this);
  this._cloudShadowPass = new CloudShadowPass(this);
  this._bloomPass = new EnvironmentBloomPass(this);
  CelestialLighting.initialize(this);
  this._showAtmosphere = true;
  this._showAerialPerspective = true;
  this._showHeightFog = true;
  this._showClouds = true;
  this._getTranslucentSurfaceAerialTextureCount = () => {
    const aerial = forwardAerialProgram(this);
    if (!defined(aerial) || isUnderground(this)) {
      return 0;
    }
    // The surface already supplies transmittance and irradiance.
    return aerialUsesClouds(aerial) ? 3 : 1;
  };
  this._hasCurrentGlobeDepth = true;
  this._inputColorTexture = undefined;
  this._depthTexture = undefined;
  this._aerialPassState = undefined;

  const that = this;
  this._uniformMap = {
    u_perspective: () => that._perspective,
    u_hasCurrentGlobeDepth: () => that._hasCurrentGlobeDepth,
    u_frustum: () => that._frustum,
    u_cloudDepthOffset: () => that._cloudDepthOffset,
    u_cameraDirection: () => that._frame.cameraDirection,
    u_cameraPosition: () => that._frame.cameraPosition,
    u_surfacePosition: () => that._frame.surfacePosition,
    u_cameraRight: () => that._frame.cameraRight,
    u_cameraUp: () => that._frame.cameraUp,
    u_east: () => that._frame.east,
    u_north: () => that._frame.north,
    u_vertical: () => that._frame.vertical,
    u_sunDirection: () => that._sunDirection,
    u_primaryLightDirection: () => that._primaryLightDirection,
    u_primaryLightScale: () => that._primaryLightScale,
    u_altitude: () => that._frame.altitude,
    u_baseHeight: () => that._frame.baseHeight,
    u_ellipsoidCenter: () => that._frame.ellipsoidCenter,
    u_ellipsoidRadii: () => that._frame.ellipsoidRadii,
    u_backgroundRadianceScale: () => that._owner._backgroundRadianceScale,
    u_starIntensity: () => that._owner._starIntensity,
    u_worldToStars: () => that._worldToStars,
    u_aerialRadianceScale: () => that._owner._aerialRadianceScale,
    u_aerialPerspectiveDistanceScale: () =>
      that._owner._aerialPerspectiveDistanceScale,
    u_surfaceRadianceScale: () => that._owner._surfaceRadianceScale,
    u_nightAmbientIntensity: () => that._owner._nightAmbientIntensity,
    u_showAerialPerspective: () => that._showAerialPerspective,
    u_showHeightFog: () => that._showHeightFog,
    u_heightFogDensity: () => that._owner._heightFogDensity,
    u_heightFogHeightFalloff: () => that._owner._heightFogHeightFalloff,
    u_heightFogBaseHeight: () => that._owner._heightFogBaseHeight,
    u_heightFogStartDistance: () => that._owner._heightFogStartDistance,
    u_heightFogMaximumOpacity: () => that._owner._heightFogMaximumOpacity,
    u_heightFogInscatteringScale: () => that._owner._heightFogInscatteringScale,
    u_heightFogDirectionalInscatteringScale: () =>
      that._owner._heightFogDirectionalInscatteringScale,
    u_heightFogDirectionalInscatteringExponent: () =>
      that._owner._heightFogDirectionalInscatteringExponent,
    u_colorTexture: () => that._inputColorTexture,
    u_depthTexture: () => that._depthTexture,
    u_linearSceneDepth: () => that._linearSceneDepth === true,
    u_sceneDepthPerspective: () => that._perspective,
    u_sceneDepthFrustum: () => that._frustum,
    u_transmittanceTexture: () => that._resources?.transmittanceTexture,
    u_scatteringTexture: () => that._resources?.scatteringTexture,
    u_irradianceTexture: () => that._resources?.irradianceTexture,
    u_cloudShapeTexture: () => that._resources?.cloudShapeTexture,
    u_cloudOccupancyTexture: () => that._resources?.cloudOccupancyTexture,
    u_cloudOccupancyAllPositive: () =>
      that._resources?.cloudOccupancyAllPositive,
    u_cloudDetailTexture: () => that._resources?.cloudDetailTexture,
    u_cloudWeatherTexture: () => that._resources?.cloudWeatherTexture,
    u_cloudTurbulenceTexture: () => that._resources?.cloudTurbulenceTexture,
    u_cloudStbnTexture: () => that._resources?.cloudStbnTexture,

    ...this._cloudPass.createUniformMap(),
    ...this._cloudShadowPass.createUniformMap(),
    ...this._bloomPass.createUniformMap(),
  };
}

SceneGISEnvironmentEffectsRenderer.prototype = Object.create(
  SceneGISEnvironmentEffectsPipeline.prototype,
);
SceneGISEnvironmentEffectsRenderer.prototype.constructor =
  SceneGISEnvironmentEffectsRenderer;

Object.defineProperty(
  SceneGISEnvironmentEffectsRenderer.prototype,
  "_resources",
  {
    get: function () {
      return this._renderResources.current;
    },
  },
);

Object.defineProperty(
  SceneGISEnvironmentEffectsRenderer.prototype,
  "needsSceneDepth",
  {
    get: function () {
      return (
        this.enabled &&
        defined(this._resources) &&
        (this._showAerialPerspective ||
          this._showHeightFog ||
          this._showClouds ||
          this._owner._showLensFlare)
      );
    },
  },
);

SceneGISEnvironmentEffectsRenderer.prototype.publishResources = function (
  context,
  buffers,
) {
  const candidate = createResources(this, context, buffers);
  releasePagedColorPreparations(this);
  const previous = this._renderResources.swap(candidate);
  // Auxiliary passes borrow the generation's fullscreen quad, but own their
  // programs and targets. Rebind before disposing the previous vertex array.
  this._bloomPass.rebind(candidate.vertexArray);
  this._cloudShadowPass.rebind(candidate.vertexArray);
  this._cloudPass.clearOutput();
  this.invalidateCloudHistory("generation-replacement");
  destroyResources(previous);
};

SceneGISEnvironmentEffectsRenderer.prototype.cancelAtmospherePreparation =
  function () {
    this._renderResources.cancelAtmospherePreparation();
  };

SceneGISEnvironmentEffectsRenderer.prototype.currentAerialProgram =
  function () {
    if (!defined(this._scene)) {
      return undefined;
    }
    return this._scene.frameState.useLogDepth
      ? this._resources?.aerialLogDepthProgram
      : this._resources?.aerialProgram;
  };

SceneGISEnvironmentEffectsRenderer.prototype.prepareAtmosphereResources =
  function (context, buffers) {
    return this._renderResources.prepareAtmosphere(context, buffers);
  };

SceneGISEnvironmentEffectsRenderer.prototype.hasCloudResources = function () {
  const resources = this._resources;
  return (
    this.hasCloudTextures() &&
    defined(
      this._scene.frameState.useLogDepth
        ? resources.cloudLogDepthProgram
        : resources.cloudProgram,
    )
  );
};

SceneGISEnvironmentEffectsRenderer.prototype.hasCloudTextures = function () {
  return defined(this._resources?.cloudShapeTexture);
};

SceneGISEnvironmentEffectsRenderer.prototype.cloudsReady = function () {
  return (
    this.hasCloudResources() &&
    ((!this._owner._showCloudShadows && !this._owner._showCrepuscularRays) ||
      this._cloudShadowPass.ready)
  );
};

SceneGISEnvironmentEffectsRenderer.prototype.cancelCloudPreparation =
  function () {
    this._renderResources.cancelCloudPreparation();
  };

SceneGISEnvironmentEffectsRenderer.prototype.prepareCloudResources = function (
  context,
  buffers,
) {
  return this._renderResources.prepareClouds(context, buffers);
};

SceneGISEnvironmentEffectsRenderer.prototype.hasResources = function () {
  return defined(this._resources);
};

SceneGISEnvironmentEffectsRenderer.prototype.prepareGlobeLighting = function (
  frameState,
  time = frameState.time,
) {
  CelestialLighting.prepare(this, frameState, time);
};

SceneGISEnvironmentEffectsRenderer.prototype.getPrimaryLightState =
  function () {
    return this._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? this._primaryLightState
      : undefined;
  };

SceneGISEnvironmentEffectsRenderer.prototype.releaseGlobeLighting =
  function () {
    CelestialLighting.release(this);
  };

SceneGISEnvironmentEffectsRenderer.prototype.setShow = function (
  showAtmosphere,
  showAerialPerspective,
  showHeightFog,
  showClouds,
) {
  if (this._showClouds !== showClouds) {
    this._cloudPass.clearOutput();
    this.invalidateCloudHistory("show-clouds");
  }
  if (!showClouds) {
    this.cancelCloudPreparation();
    this._cloudShadowPass.cancelPreparation();
  }
  this._showAtmosphere = showAtmosphere;
  this._showAerialPerspective = showAerialPerspective;
  this._showHeightFog = showHeightFog;
  this._showClouds = showClouds;
};

SceneGISEnvironmentEffectsRenderer.prototype.invalidateCloudHistory = function (
  reason = "explicit",
) {
  this._cloudPass.invalidateHistory(reason);
};

SceneGISEnvironmentEffectsRenderer.prototype.renderBackground = function (
  frameState,
  passState,
) {
  if (!defined(this._resources)) {
    return;
  }
  if (!this._owner._validateRenderFrame()) {
    return;
  }
  updateFrame(this, this._scene, frameState);
  if (isUnderground(this)) {
    return;
  }

  this._cloudShadowPass.execute(frameState, passState);
  if (this._showAtmosphere) {
    this._resources.backgroundCommand.execute(frameState.context, passState);
    if (
      this._owner._showStars &&
      this._owner._starIntensity > 0.0 &&
      this._perspective
    ) {
      updateStarRotation(this, frameState.time);
      this._resources.starsCommand.execute(frameState.context, passState);
    }
  }
};

// Shared physical-light uniforms keep their material bindings. Scope private
// postprocess uniforms so a transparent material can use its own u_color, etc.
function forwardUniformName(name) {
  return name.startsWith("u_sceneGIS") || name === "u_nightAmbientIntensity"
    ? name
    : name.replace("u_", "u_sgForward_");
}

function isPagedPreparationMedium(renderer, medium) {
  return (
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE &&
    renderer._perspective &&
    renderer._showAerialPerspective &&
    renderer._owner._aerialPerspectiveDistanceScale > 0.0 &&
    renderer._frame.altitude >= 0.0 &&
    renderer._frame.altitude < 60000.0 &&
    !renderer._showClouds &&
    medium.defines.includes("SCENEGIS_NO_CLOUDS") &&
    medium.defines.includes("COMBINED_SCATTERING_TEXTURES") &&
    !medium.defines.includes("HAS_HIGHER_ORDER_SCATTERING_TEXTURE")
  );
}

function supportsPagedColorView(scene, context) {
  return (
    scene._hdr &&
    scene.mode === SceneMode.SCENE3D &&
    scene._view === scene._defaultView &&
    !scene._environmentState.useWebVR &&
    context.webgl2
  );
}

function getPagedColorReceiver(command) {
  const receiver = command.owner?._gpu;
  if (
    command.pass === Pass.GAUSSIAN_SPLATS &&
    receiver instanceof PagedRender &&
    receiver.va === command.vertexArray
  ) {
    return receiver;
  }
}

function canUsePagedColorRange(renderer, command) {
  const scene = renderer._scene;
  const context = scene.context;
  const passState = renderer._forwardPassState;
  const { passes } = scene.frameState;
  const viewport = command.renderState.viewport ?? passState.viewport;
  return (
    supportsPagedColorView(scene, context) &&
    passes.render &&
    !passes.offscreen &&
    !command.framebuffer &&
    !passState.scissorTest?.enabled &&
    !command.renderState.scissorTest.enabled &&
    passState.blendingEnabled !== false &&
    viewport?.x === 0 &&
    viewport.y === 0 &&
    viewport.width === context.drawingBufferWidth &&
    viewport.height === context.drawingBufferHeight
  );
}

// SGP-0008 executes the returned command. Both pending effects and empty
// instance ranges must bypass Context.draw (zero instances draw once).
class EmptyForwardCommand extends DrawCommand {
  execute() {}
}

// Surface batching also uses this selection before deferred lighting is ready.
function forwardAerialProgram(renderer) {
  if (!renderer.enabled) {
    return undefined;
  }
  const aerial = renderer.currentAerialProgram();
  if (
    !defined(aerial) ||
    !(
      renderer._showHeightFog ||
      renderer._showAerialPerspective ||
      renderer._showClouds
    ) ||
    !renderer._scene._environmentState.usePostProcess
  ) {
    return undefined;
  }
  return aerial;
}

SceneGISEnvironmentEffectsRenderer.prototype.beginTranslucency = function (
  passState,
) {
  const scene = this._scene;
  if (
    this._forwardActive ||
    !defined(forwardAerialProgram(this)) ||
    !scene._sceneGISDeferred?.ready
  ) {
    return;
  }
  const { globeDepth, sceneFramebuffer } = scene._view;
  const useGlobe = scene._environmentState.useGlobeDepthFramebuffer;
  const manager = useGlobe
    ? globeDepth.colorFramebufferManager
    : sceneFramebuffer._colorFramebuffer;
  const context = scene.context;
  if (useGlobe) {
    globeDepth.prepareColorTextures(context);
  } else {
    sceneFramebuffer.prepareColorTextures(context);
  }
  this._currentFrameDepthAvailable = true;
  const source = manager.getColorTexture(0);
  const result = this.executeHdr(
    context,
    source,
    manager.getDepthStencilTexture(),
    undefined,
    true,
  );
  if (source === result) {
    return;
  }
  const resources = this._resources;
  resources.transportCopy ??= context.createViewportQuadCommand(
    "uniform sampler2D u_scene; void main() { out_FragColor = texelFetch(u_scene, ivec2(gl_FragCoord.xy), 0); }",
    {
      uniformMap: {
        u_scene: () => resources.aerialFramebuffer.getColorTexture(0),
      },
      renderState: resources.aerialCommand.renderState,
    },
  );
  resources.transportCopy.execute(context, passState);
  this._forwardPassState = passState;
  this._forwardActive = true;
};

function usesForwardOit(source) {
  return source.fragmentShaderSource.defines.includes("SCENEGIS_OIT_MATERIAL");
}

function isForwardPremultiplied(blend, oit) {
  return !oit && blend.enabled && blend.functionSourceRgb === BlendFunction.ONE;
}

function isForwardAdditive(blend, oit) {
  return (
    !oit && blend.enabled && blend.functionDestinationRgb === BlendFunction.ONE
  );
}

function aerialUsesClouds(aerial) {
  return !aerial.fragmentShaderSource.defines.includes("SCENEGIS_NO_CLOUDS");
}

function forwardProgramKey(
  renderer,
  aerial,
  oit,
  premultiplied,
  additive,
  pagedColor,
) {
  const withClouds = aerialUsesClouds(aerial);
  return `sceneGIS_forward_atmosphere_${renderer._mode}_${withClouds}_${oit}_${premultiplied}_${additive}_${pagedColor}`;
}

function getForwardProgram(
  renderer,
  source,
  aerial,
  key,
  oit,
  premultiplied,
  additive,
  pagedColor,
) {
  const context = renderer._scene.context;
  let program = context.shaderCache.getDerivedShaderProgram(source, key);
  if (!program) {
    const fs = source.fragmentShaderSource.clone();
    const medium = aerial.fragmentShaderSource;
    if (premultiplied) {
      fs.defines.push("SCENEGIS_TRANSPORT_PREMULTIPLIED");
    }
    if (additive) {
      fs.defines.push("SCENEGIS_TRANSPORT_ADDITIVE");
    }
    fs.defines.push("SCENEGIS_FORWARD_RECEIVER");
    if (pagedColor) {
      fs.defines.push("SCENEGIS_PAGED_CAPTURE_COLOR");
    }
    if (!oit) {
      fs.sources = fs.sources.map((s) =>
        ShaderSource.replaceMain(s, "sceneGISMaterialMain"),
      );
      fs.sources.push(
        "void main() { sceneGISMaterialMain(); out_FragColor.rgb = sceneGISForwardAtmosphere(out_FragColor); }",
      );
    }
    fs.sources.unshift("vec3 sceneGISForwardAtmosphere(vec4 color);");
    // Append world-specific defines after the material's own sources. A
    // material's model and log-depth variants retain their original defines.
    for (const define of medium.defines) {
      const name = define.split(" ")[0];
      if (name === "LOG_DEPTH" || name === "LOG_DEPTH_READ_ONLY") {
        continue;
      }
      fs.sources.push(`#ifndef ${name}\n#define ${define}\n#endif`);
    }
    for (const library of medium.sources) {
      const part =
        library === aerialFragmentSource ? forwardFragmentSource : library;
      fs.sources.push(part.replace(/\bu_\w+/g, forwardUniformName));
    }

    program = context.shaderCache.createDerivedShaderProgram(source, key, {
      vertexShaderSource: source.vertexShaderSource,
      fragmentShaderSource: fs,
      attributeLocations: source._attributeLocations,
    });
  }
  return program;
}

// Follow existing parent links back to this scene rather than scanning its collections.
function findVisibleScenePath(primitive, root, visited = new Set()) {
  if (primitive === root) {
    return root.show ? [] : undefined;
  }
  if (visited.has(primitive)) {
    return undefined;
  }
  visited.add(primitive);
  for (const { collection } of Object.values(
    primitive._external?._composites ?? {},
  )) {
    if (!collection.show) {
      continue;
    }
    const path = findVisibleScenePath(collection, root, visited);
    if (path) {
      path.push({ collection, primitive });
      return path;
    }
  }
}

// Revisit the parent links when this visible path disappears or becomes hidden.
function watchVisibleScenePath(owner, root, path, onRemoved) {
  let listeners;

  function stop() {
    const previous = listeners;
    listeners = undefined;
    for (const unsubscribe of previous ?? []) {
      unsubscribe();
    }
  }

  function refresh() {
    stop();
    path = findVisibleScenePath(owner, root);
    if (!path) {
      onRemoved();
      return false;
    }
    watch();
    return true;
  }

  function watch() {
    const current = path.map(({ collection, primitive }) =>
      collection.primitiveRemoved.addEventListener((removed) => {
        // Event can still invoke subscriptions removed during this notification.
        if (listeners === current && removed === primitive) {
          refresh();
        }
      }),
    );
    listeners = current;
  }

  watch();
  return {
    stop,
    remainsAttached() {
      return (
        !!listeners &&
        (path.every(({ collection }) => collection.show) || refresh())
      );
    },
  };
}

const parallelPagedColorSupport = new WeakMap();
const pagedColorPollWindow = 2000;

function canPreparePagedColor(renderer, context, aerial) {
  const scene = renderer._scene;
  return (
    renderer.enabled &&
    aerial &&
    scene.camera.frustum instanceof PerspectiveFrustum &&
    !scene.logarithmicDepthBuffer &&
    !scene.frameState.useLogDepth &&
    isPagedPreparationMedium(renderer, aerial.fragmentShaderSource) &&
    supportsPagedColorView(scene, context)
  );
}

function releasePagedColorPreparations(renderer) {
  for (const preparation of renderer._pagedColorPreparations ?? []) {
    preparation.release();
  }
}

SceneGISEnvironmentEffectsRenderer.prototype._startPagedColorPreparation =
  function (owner, frame) {
    const scene = this._scene;
    const context = frame.context;
    const aerial = this.currentAerialProgram();
    if (!canPreparePagedColor(this, context, aerial)) {
      return;
    }

    let supported = parallelPagedColorSupport.get(context);
    if (supported === undefined) {
      supported = !!context._gl.getExtension("KHR_parallel_shader_compile");
      parallelPagedColorSupport.set(context, supported);
    }
    if (!supported) {
      return;
    }
    const root = scene.primitives;
    const path = findVisibleScenePath(owner, root);
    if (!path) {
      return;
    }

    owner._firstColorPreparationAttempted = true;
    let base;
    let forward;
    try {
      base = acquirePagedColorProgram(context, owner._asset?.spec.shDegree);
      const hdr = DerivedCommand.createHdrCommand(
        new DrawCommand({ shaderProgram: base }),
        context,
      ).command.shaderProgram;
      const blend = BlendingState.PRE_MULTIPLIED_ALPHA_BLEND;
      const oit = usesForwardOit(hdr);
      const premultiplied = isForwardPremultiplied(blend, oit);
      const additive = isForwardAdditive(blend, oit);
      const key = forwardProgramKey(
        this,
        aerial,
        oit,
        premultiplied,
        additive,
        true,
      );
      forward = getForwardProgram(
        this,
        hdr,
        aerial,
        key,
        oit,
        premultiplied,
        additive,
        true,
      );
    } catch {
      // The original draw remains responsible for errors in its actual program.
      base?.destroy();
      return;
    }

    const renderer = this;
    const preparations = (this._pagedColorPreparations ??= new Set());
    const deadline = performance.now() + pagedColorPollWindow;
    let forwardReady = false;
    let active = true;

    function release() {
      if (!active) {
        return;
      }
      active = false;
      stopChecking();
      membership.stop();
      preparations.delete(preparation);
      owner._firstColorPreparation = undefined;
      if (!context.isDestroyed()) {
        base.destroy();
      }
    }

    function prepareForward() {
      if (forwardReady || performance.now() >= deadline) {
        return;
      }
      try {
        forwardReady ||= forward._prepare();
      } catch {
        release();
      }
    }

    function poll() {
      if (!active || !membership.remainsAttached()) {
        return;
      }
      if (
        scene.context !== context ||
        context.isDestroyed() ||
        context._gl.isContextLost() ||
        scene._sceneGISEnvironmentEffectsPipeline !== renderer ||
        renderer.currentAerialProgram() !== aerial ||
        !canPreparePagedColor(renderer, context, aerial)
      ) {
        release();
        return;
      }
      prepareForward();
    }

    const preparation = { release };
    const membership = watchVisibleScenePath(owner, root, path, release);
    const stopChecking = scene.preUpdate.addEventListener(poll);
    preparations.add(preparation);
    owner._firstColorPreparation = preparation;
    prepareForward();
  };

function readyForwardCommand(renderer, command) {
  const owner = command.owner;
  const physicalWater =
    owner?._sceneGISWater && (owner._sky || owner._surface?.sky);
  if (!physicalWater && !owner?._sceneGISParticleDraw) {
    return command;
  }
  const scene = renderer._scene;
  // Two-pass OIT must never publish just the color or just the alpha pass.
  if (
    owner._sceneGISParticleDraw &&
    scene._view.oit?._translucentMultipassSupport
  ) {
    return command;
  }
  const gate = (renderer._firstDraw ??= ShaderPreparation.createFirstDrawGate(
    scene.context,
  ));
  return gate.ready(scene.frameState, command.shaderProgram)
    ? command
    : (renderer._pendingForwardCommand ??= new EmptyForwardCommand());
}

SceneGISEnvironmentEffectsRenderer.prototype.forwardCommand = function (
  command,
) {
  if (!this._forwardActive) {
    return readyForwardCommand(this, command);
  }
  const source = command.shaderProgram;
  const oit = usesForwardOit(source);
  const blend = command.renderState.blending;
  const premultiplied = isForwardPremultiplied(blend, oit);
  const additive = isForwardAdditive(blend, oit);
  const cache = (this._forwardCommands ??= new WeakMap());
  let cached = cache.get(command);
  if (!cached) {
    cached = { command: new DrawCommand() };
    cache.set(command, cached);
  }
  const aerial = this.currentAerialProgram();
  const pagedReceiver = getPagedColorReceiver(command);
  const pagedColor = !!pagedReceiver;
  const key = forwardProgramKey(
    this,
    aerial,
    oit,
    premultiplied,
    additive,
    pagedColor,
  );
  if (cached.source !== source || cached.key !== key) {
    const program = getForwardProgram(
      this,
      source,
      aerial,
      key,
      oit,
      premultiplied,
      additive,
      pagedColor,
    );
    cached.source = source;
    cached.key = key;
    cached.program = program;
  }
  if (!cached.uniforms || cached.sourceUniforms !== command.uniformMap) {
    cached.sourceUniforms = command.uniformMap;
    this._forwardUniforms ??= Object.fromEntries(
      Object.entries(this._uniformMap).map(([name, value]) => [
        forwardUniformName(name),
        value,
      ]),
    );
    cached.uniforms = { ...this._forwardUniforms, ...command.uniformMap };
  }
  const range =
    pagedReceiver && canUsePagedColorRange(this, command)
      ? pagedReceiver.colorInstanceRange(
          command.instanceCount,
          this._scene.context.uniformState,
        )
      : undefined;
  const count = range ? range.end - range.start : command.instanceCount;
  const result =
    pagedReceiver && count === 0
      ? (cached.emptyPagedCommand ??= new EmptyForwardCommand())
      : cached.command;
  const derived = DrawCommand.shallowClone(command, result);
  derived.instanceCount = count;
  if (range) {
    derived.vertexArray = range.vertexArray;
  }
  derived.shaderProgram = cached.program;
  derived.uniformMap = cached.uniforms;
  return readyForwardCommand(this, derived);
};

SceneGISEnvironmentEffectsRenderer.prototype.executeHdr = function (
  context,
  colorTexture,
  depthTexture,
  idTexture,
  beforeTranslucency = false,
) {
  const bloomActive =
    !beforeTranslucency &&
    (this._owner._showBloom || this._owner._showLensFlare);
  if (
    (!this._showAerialPerspective &&
      !this._showHeightFog &&
      !this._showClouds &&
      !bloomActive) ||
    !defined(this._resources)
  ) {
    return colorTexture;
  }
  if (!this._owner._validateRenderFrame()) {
    return colorTexture;
  }
  updateFrame(this, this._scene, this._scene.frameState);
  this._hasCurrentGlobeDepth =
    this._mode !== SceneGISAtmosphereReferenceFrame.GLOBE ||
    this._currentFrameDepthAvailable;
  if (isUnderground(this)) {
    return colorTexture;
  }
  const aerialProgram = this.currentAerialProgram();
  if (!defined(aerialProgram)) {
    // The native depth mode may change after the controller update.
    this._scene.requestRender();
    return bloomActive
      ? this._bloomPass.execute(context, colorTexture, depthTexture)
      : colorTexture;
  }
  void idTexture;
  const deferred = this._scene._sceneGISDeferred;
  this._linearSceneDepth = deferred?.ready === true;
  if (this._linearSceneDepth) {
    const temporal = this._scene._sceneGISTemporalAntialiasing?._state;
    if (temporal?.active && temporal.deferredCaptured) {
      depthTexture = temporal.depth.getColorTexture();
    } else if (this._scene.frameState._sceneGISWater?.finalDepth?.captured) {
      depthTexture =
        this._scene.frameState._sceneGISWater.finalDepth.depth.getColorTexture();
    } else if (
      this._scene.frameState._sceneGISWater?.ready &&
      !deferred._multiFrustum
    ) {
      // A single native depth buffer already contains the complete water surface.
      this._linearSceneDepth = false;
    } else {
      depthTexture = deferred.opaqueDepthTexture;
    }
  }
  if (this._forwardActive && !beforeTranslucency) {
    this._cloudPass.clearOutput();
    return bloomActive
      ? this._bloomPass.execute(context, colorTexture, depthTexture)
      : colorTexture;
  }
  const cloudPassExecuted = this._cloudPass.execute(context, depthTexture);
  if (
    !cloudPassExecuted &&
    !this._showAerialPerspective &&
    !this._showHeightFog
  ) {
    return bloomActive
      ? this._bloomPass.execute(context, colorTexture, depthTexture)
      : colorTexture;
  }
  const hdrTexture = executeAerial(
    this,
    context,
    colorTexture,
    depthTexture,
    aerialProgram,
    beforeTranslucency,
  );
  return bloomActive
    ? this._bloomPass.execute(context, hdrTexture, depthTexture)
    : hdrTexture;
};

function executeAerial(
  renderer,
  context,
  colorTexture,
  depthTexture,
  program,
  beforeTranslucency,
) {
  const { width, height } = colorTexture;
  let retainClouds = false;
  try {
    const target = ScreenPass.ensureTarget(
      renderer._resources,
      "aerialFramebuffer",
      context,
      width,
      height,
    );
    renderer._inputColorTexture = colorTexture;
    renderer._depthTexture = depthTexture;
    const command = renderer._resources.aerialCommand;
    command.shaderProgram = program;
    command.framebuffer = target.framebuffer;
    renderer._aerialPassState = ScreenPass.updatePassState(
      renderer._aerialPassState,
      context,
      width,
      height,
    );
    command.execute(context, renderer._aerialPassState);
    retainClouds = beforeTranslucency;
    return target.getColorTexture(0);
  } finally {
    renderer._inputColorTexture = undefined;
    renderer._depthTexture = undefined;
    if (!retainClouds) {
      renderer._cloudPass.clearOutput();
    }
  }
}

SceneGISEnvironmentEffectsRenderer.prototype.releaseResources = function () {
  this._firstDraw = this._firstDraw?.destroy();
  releasePagedColorPreparations(this);
  this.releaseGlobeLighting();
  this._cloudPass.release();
  this._bloomPass.release();
  this._renderResources.release();
};

SceneGISEnvironmentEffectsRenderer.prototype.detach = function () {
  this._firstDraw = this._firstDraw?.destroy();
  releasePagedColorPreparations(this);
  SceneGISEnvironmentEffectsPipeline.prototype.detach.call(this);
};

SceneGISEnvironmentEffectsRenderer.prototype.destroy = function () {
  this.releaseResources();
  return SceneGISEnvironmentEffectsPipeline.prototype.destroy.call(this);
};

export default SceneGISEnvironmentEffectsRenderer;
export { createProgram as createEnvironmentEffectsProgramForSpecs };
