import Cartesian2 from "../../../../../Core/Cartesian2.js";
import Cartesian3 from "../../../../../Core/Cartesian3.js";
import Cartesian4 from "../../../../../Core/Cartesian4.js";
import defined from "../../../../../Core/defined.js";
import SceneGISAtmosphereReferenceFrame from "../Atmosphere/_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "../_SceneGISEnvironmentScreenPass.js";

const cloudPresetIndices = Object.freeze({
  cumulus: 0,
  stratus: 1,
  cirrus: 2,
  mixed: 3,
});

// Every authored Planar texture period divides 240 km. Reduce the origin in
// CPU double precision before adding local ray offsets in the shader.
function planarCloudMaterialOrigin(position, result) {
  const period = 240000.0;
  result.x = ((position.x % period) + period) % period;
  result.y = ((position.y % period) + period) % period;
  return result;
}

const cloudQualityProfiles = Object.freeze({
  low: {
    scale: 0.375,
    primarySteps: 32,
    fineSteps: 1,
    sunSteps: 2,
    detail: false,
    shadowCascades: 2,
    shadowResolution: 256,
    shadowSteps: 25,
  },
  medium: {
    scale: 0.5,
    globeScale: 0.5,
    primarySteps: 64,
    fineSteps: 4,
    sunSteps: 3,
    detail: true,
    shadowCascades: 3,
    shadowResolution: 512,
    shadowSteps: 50,
  },
  high: {
    scale: 0.75,
    globeScale: 1.0,
    primarySteps: 64,
    fineSteps: 4,
    sunSteps: 4,
    detail: true,
    shadowCascades: 3,
    shadowResolution: 768,
    shadowSteps: 50,
  },
});
const cloudHistoryMaximumTranslation = 25000.0;
const cloudHistoryMinimumOrientationDot = 0.984807753;
const cloudHistoryMinimumSunDot = 0.99999;
const cloudHistoryMaximumFrustumChange = 0.25;
const cloudHistoryRelativeCelestialEnergyStep = 0.005;
const cloudHistoryAbsoluteCelestialEnergyStep = 0.0001;
function cloudHistoryAdvectionContinuous(renderer, snapshot) {
  // Reprojection follows wind displacement, not the caller's clock rate.
  // Check unwrapped travel as well as the published offset: a full-period seek
  // can repeat an offset, while a small step can cross its modulo boundary.
  const travel = Math.abs(
    (renderer._owner._cloudTime - snapshot.cloudTime) *
      renderer._owner._cloudWindSpeed,
  );
  return (
    travel <= cloudHistoryMaximumTranslation &&
    Cartesian2.distance(renderer._cloudOffset, snapshot.cloudOffset) <=
      cloudHistoryMaximumTranslation
  );
}

function cloudHistoryNumber(value) {
  if (!Number.isFinite(value)) {
    return value;
  }
  const scale = Math.abs(value) <= 1.0 ? 1.0e12 : 1.0e4;
  return Math.round(value * scale) / scale;
}

function createCloudHistorySnapshot() {
  return {
    valid: false,
    mode: undefined,
    projection: undefined,
    width: 0,
    height: 0,
    quality: undefined,
    preset: undefined,
    cloudBaseHeight: 0.0,
    cloudThickness: 0.0,
    cloudCoverage: 0.0,
    cloudDensity: 0.0,
    cloudWindDirection: 0.0,
    cloudWindSpeed: 0.0,
    cloudRadianceScale: 0.0,
    useLogDepth: false,
    cloudTime: 0.0,
    frustum: new Cartesian4(),
    depthOffset: new Cartesian2(),
    cloudOffset: new Cartesian2(),
    sunDirection: new Cartesian3(),
    primaryLightScale: new Cartesian3(),
    customPrimaryLight: false,
    frame: SceneGISAtmosphereReferenceFrame.createSnapshot(),
  };
}

function cloudHistoryLightDirection(renderer) {
  return renderer._primaryLightDirection;
}

function cloudHistoryNumbersEqual(left, right) {
  return cloudHistoryNumber(left) === cloudHistoryNumber(right);
}

function cloudHistoryVectorEqual(left, right) {
  return (
    cloudHistoryNumbersEqual(left.x, right.x) &&
    cloudHistoryNumbersEqual(left.y, right.y) &&
    cloudHistoryNumbersEqual(left.z, right.z)
  );
}

function cloudHistoryVectorFinite(value) {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z)
  );
}

function cloudHistoryInputsFinite(renderer) {
  const frame = renderer._frame;
  const owner = renderer._owner;
  return (
    Number.isFinite(owner._cloudBaseHeight) &&
    Number.isFinite(owner._cloudThickness) &&
    Number.isFinite(owner._cloudCoverage) &&
    Number.isFinite(owner._cloudDensity) &&
    Number.isFinite(owner._cloudWindDirection) &&
    Number.isFinite(owner._cloudWindSpeed) &&
    Number.isFinite(owner._cloudRadianceScale) &&
    Number.isFinite(owner._cloudTime) &&
    Number.isFinite(frame.altitude) &&
    Number.isFinite(frame.baseHeight) &&
    Number.isFinite(renderer._cloudFrustum.x) &&
    Number.isFinite(renderer._cloudFrustum.y) &&
    Number.isFinite(renderer._cloudFrustum.z) &&
    Number.isFinite(renderer._cloudFrustum.w) &&
    cloudHistoryVectorFinite(frame.cameraPosition) &&
    cloudHistoryVectorFinite(frame.cameraDirection) &&
    cloudHistoryVectorFinite(frame.cameraUp) &&
    cloudHistoryVectorFinite(frame.cameraRight) &&
    cloudHistoryVectorFinite(frame.surfacePosition) &&
    cloudHistoryVectorFinite(frame.east) &&
    cloudHistoryVectorFinite(frame.north) &&
    cloudHistoryVectorFinite(frame.vertical) &&
    cloudHistoryVectorFinite(frame.ellipsoidCenter) &&
    cloudHistoryVectorFinite(frame.ellipsoidRadii) &&
    cloudHistoryVectorFinite(cloudHistoryLightDirection(renderer)) &&
    cloudHistoryVectorFinite(renderer._primaryLightScale) &&
    Number.isFinite(renderer._cloudOffset.x) &&
    Number.isFinite(renderer._cloudOffset.y)
  );
}

function cloudHistoryFailureIsCameraCut(reason) {
  return (
    reason === "nonfinite-input" ||
    reason === "cloud-advection" ||
    reason === "sun-direction" ||
    reason === "camera-projection" ||
    reason === "camera-translation" ||
    reason === "camera-orientation" ||
    reason === "camera-frustum"
  );
}

/** Traces volumetric clouds and owns per-view reconstruction history. @private */
class SceneGISVolumetricCloudPass {
  constructor(renderer) {
    this._renderer = renderer;
    this._materialOrigin = new Cartesian2();
    this._active = false;
    this._tracePassState = undefined;
    this._resolvePassState = undefined;
    this._colorTexture = undefined;
    this._distanceTexture = undefined;
    this._lowColorTexture = undefined;
    this._lowDistanceTexture = undefined;
    this._historyColorTexture = undefined;
    this._historyDistanceTexture = undefined;
    this._historyValid = false;
    this._historyReadIndex = 0;
    this._historySnapshot = createCloudHistorySnapshot();
    this._cameraDelta = new Cartesian3();
    this._historyWeight = 0.0;
    this._historyStationary = false;
    this._historyReprojection = false;
    this._historyDiagnostics = {
      stationary: false,
      mode: "invalid-spatial-only",
      compatibility: "structured-full-attachments",
      resetReason: "initial",
      historyValid: false,
      weight: 0.0,
    };
    this._historyPendingResetReason = "initial";
    this._bufferDimensions = new Cartesian2();
  }

  createUniformMap() {
    const renderer = this._renderer;
    return {
      u_cloudCoverage: () => renderer._owner._cloudCoverage,
      u_cloudDensity: () => renderer._owner._cloudDensity,
      u_cloudBaseHeight: () => renderer._owner._cloudBaseHeight,
      u_cloudThickness: () => renderer._owner._cloudThickness,
      u_cloudOffset: () => renderer._cloudOffset,
      u_planarCloudMaterialOrigin: () =>
        planarCloudMaterialOrigin(
          renderer._frame.cameraPosition,
          this._materialOrigin,
        ),
      u_cloudRadianceScale: () => renderer._owner._cloudRadianceScale,
      u_cloudPreset: () => cloudPresetIndices[renderer._owner._cloudPreset],
      u_showClouds: () => this._active,
      u_cloudTracePhased: () => renderer._owner._cloudQuality === "medium",
      u_cloudStbnSlice: () => {
        const phase = renderer._scene.frameState.frameNumber;
        const slice = ((phase % 64) + 64) % 64;
        return (slice + 0.5) / 64.0;
      },
      u_cloudPrimarySteps: () =>
        cloudQualityProfiles[renderer._owner._cloudQuality].primarySteps,
      u_cloudFineSteps: () =>
        cloudQualityProfiles[renderer._owner._cloudQuality].fineSteps,
      u_cloudSunSteps: () =>
        cloudQualityProfiles[renderer._owner._cloudQuality].sunSteps,
      u_cloudUseDetail: () =>
        cloudQualityProfiles[renderer._owner._cloudQuality].detail,
      u_sceneGISGlobeCloudTurbulence: () =>
        renderer._owner._cloudQuality === "high",
      u_cloudBufferDimensions: () => this._bufferDimensions,
      u_cloudLowColorTexture: () => this._lowColorTexture,
      u_cloudLowDistanceTexture: () => this._lowDistanceTexture,
      u_cloudHistoryColorTexture: () =>
        this._historyColorTexture ?? this._lowColorTexture,
      u_cloudHistoryDistanceTexture: () =>
        this._historyDistanceTexture ?? this._lowDistanceTexture,
      u_cloudHistoryValid: () => this._historyValid,
      u_cloudHistoryWeight: () => this._historyWeight,
      u_cloudHistoryReprojection: () => this._historyReprojection,
      u_cloudPreviousPerspective: () =>
        this._historySnapshot.projection === "perspective",
      u_cloudPreviousFrustum: () => this._historySnapshot.frustum,
      u_cloudPreviousDepthOffset: () => this._historySnapshot.depthOffset,
      u_cloudPreviousCameraPosition: () =>
        this._historySnapshot.frame.cameraPosition,
      u_cloudCameraDelta: () => this._cameraDelta,
      u_cloudPreviousCameraDirection: () =>
        this._historySnapshot.frame.cameraDirection,
      u_cloudPreviousCameraRight: () => this._historySnapshot.frame.cameraRight,
      u_cloudPreviousCameraUp: () => this._historySnapshot.frame.cameraUp,
      u_cloudPreviousEast: () => this._historySnapshot.frame.east,
      u_cloudPreviousNorth: () => this._historySnapshot.frame.north,
      u_cloudPreviousCloudOffset: () => this._historySnapshot.cloudOffset,
      u_cloudColorTexture: () =>
        this._colorTexture ?? renderer._resources?.transmittanceTexture,
      u_cloudDistanceTexture: () =>
        this._distanceTexture ?? renderer._resources?.transmittanceTexture,
    };
  }

  invalidateHistory(reason = "explicit") {
    this._historyValid = false;
    this._historySnapshot.valid = false;
    this._historyWeight = 0.0;
    this._historyStationary = false;
    this._historyReprojection = false;
    this._historyDiagnostics.stationary = false;
    this._historyDiagnostics.mode = "invalid-spatial-only";
    this._historyDiagnostics.resetReason = reason;
    this._historyDiagnostics.historyValid = false;
    this._historyDiagnostics.weight = 0.0;
    this._historyPendingResetReason = reason;
  }

  release() {
    this.clearOutput();
    this.invalidateHistory("release");
    this._historyReadIndex = 0;
    this._tracePassState = undefined;
    this._resolvePassState = undefined;
  }

  _ensureHistoryFramebuffers(context, width, height) {
    const renderer = this._renderer;
    const resources = renderer._resources;
    const first = resources.cloudHistoryFramebuffer0;
    const second = resources.cloudHistoryFramebuffer1;
    if (
      ScreenPass.matches(first, width, height) &&
      ScreenPass.matches(second, width, height)
    ) {
      return;
    }
    const candidate0 = ScreenPass.createTarget(context, width, height, 2);
    let candidate1;
    try {
      candidate1 = ScreenPass.createTarget(context, width, height, 2);
    } catch (error) {
      candidate0.destroy();
      throw error;
    }
    resources.cloudHistoryFramebuffer0 = candidate0;
    resources.cloudHistoryFramebuffer1 = candidate1;
    ScreenPass.destroyResource(first);
    ScreenPass.destroyResource(second);
    this.invalidateHistory("viewport-resize");
    this._historyReadIndex = 0;
  }

  _materialCompatible(width, height) {
    const renderer = this._renderer;
    const snapshot = this._historySnapshot;
    const owner = renderer._owner;
    const frame = renderer._frame;
    return (
      snapshot.valid &&
      snapshot.mode === renderer._mode &&
      snapshot.projection === frame.projection &&
      snapshot.width === width &&
      snapshot.height === height &&
      snapshot.quality === owner._cloudQuality &&
      snapshot.preset === owner._cloudPreset &&
      cloudHistoryNumbersEqual(
        snapshot.cloudBaseHeight,
        owner._cloudBaseHeight,
      ) &&
      cloudHistoryNumbersEqual(
        snapshot.cloudThickness,
        owner._cloudThickness,
      ) &&
      cloudHistoryNumbersEqual(snapshot.cloudCoverage, owner._cloudCoverage) &&
      cloudHistoryNumbersEqual(snapshot.cloudDensity, owner._cloudDensity) &&
      cloudHistoryNumbersEqual(
        snapshot.cloudWindDirection,
        owner._cloudWindDirection,
      ) &&
      cloudHistoryNumbersEqual(
        snapshot.cloudWindSpeed,
        owner._cloudWindSpeed,
      ) &&
      cloudHistoryNumbersEqual(
        snapshot.cloudRadianceScale,
        owner._cloudRadianceScale,
      ) &&
      snapshot.useLogDepth === renderer._scene.frameState.useLogDepth &&
      snapshot.frame.mode === frame.mode &&
      cloudHistoryNumbersEqual(snapshot.frame.baseHeight, frame.baseHeight) &&
      cloudHistoryVectorEqual(
        snapshot.frame.ellipsoidCenter,
        frame.ellipsoidCenter,
      ) &&
      cloudHistoryVectorEqual(
        snapshot.frame.ellipsoidRadii,
        frame.ellipsoidRadii,
      )
    );
  }

  _frustumContinuous() {
    const renderer = this._renderer;
    const previous = this._historySnapshot.frustum;
    const current = renderer._cloudFrustum;
    const horizontalSpan = previous.y - previous.x;
    const verticalSpan = previous.w - previous.z;
    return (
      horizontalSpan > 0.0 &&
      verticalSpan > 0.0 &&
      Math.abs(current.x - previous.x) <=
        horizontalSpan * cloudHistoryMaximumFrustumChange &&
      Math.abs(current.y - previous.y) <=
        horizontalSpan * cloudHistoryMaximumFrustumChange &&
      Math.abs(current.z - previous.z) <=
        verticalSpan * cloudHistoryMaximumFrustumChange &&
      Math.abs(current.w - previous.w) <=
        verticalSpan * cloudHistoryMaximumFrustumChange
    );
  }

  _continuityFailure(width, height) {
    const renderer = this._renderer;
    const previous = this._historySnapshot;
    const frame = renderer._frame;
    if (!cloudHistoryInputsFinite(renderer)) {
      return "nonfinite-input";
    }
    if (previous.projection !== frame.projection) {
      return "camera-projection";
    }
    if (!this._materialCompatible(width, height)) {
      return "structured-compatibility";
    }
    if (!cloudHistoryAdvectionContinuous(renderer, previous)) {
      return "cloud-advection";
    }
    if (
      Cartesian3.dot(
        previous.sunDirection,
        cloudHistoryLightDirection(renderer),
      ) < cloudHistoryMinimumSunDot
    ) {
      return "sun-direction";
    }
    // A normal clock tick changes celestial irradiance continuously at twilight.
    // Authored lighting and discontinuous celestial changes still reject history.
    const lightEnergyContinuous = renderer._customPrimaryLight
      ? cloudHistoryVectorEqual(
          previous.primaryLightScale,
          renderer._primaryLightScale,
        )
      : Cartesian3.equalsEpsilon(
          previous.primaryLightScale,
          renderer._primaryLightScale,
          cloudHistoryRelativeCelestialEnergyStep,
          cloudHistoryAbsoluteCelestialEnergyStep,
        );
    if (
      previous.customPrimaryLight !== renderer._customPrimaryLight ||
      !lightEnergyContinuous
    ) {
      return "primary-light-energy";
    }
    if (
      Cartesian3.distance(previous.frame.cameraPosition, frame.cameraPosition) >
      cloudHistoryMaximumTranslation
    ) {
      return "camera-translation";
    }
    if (
      Cartesian3.dot(previous.frame.cameraDirection, frame.cameraDirection) <
        cloudHistoryMinimumOrientationDot ||
      Cartesian3.dot(previous.frame.cameraUp, frame.cameraUp) <
        cloudHistoryMinimumOrientationDot
    ) {
      return "camera-orientation";
    }
    if (!this._frustumContinuous()) {
      return "camera-frustum";
    }
    return undefined;
  }

  _geometryStationary() {
    const renderer = this._renderer;
    const previous = this._historySnapshot;
    const frame = renderer._frame;
    return (
      renderer._owner._cloudTime === previous.cloudTime &&
      renderer._cloudOffset.x === previous.cloudOffset.x &&
      renderer._cloudOffset.y === previous.cloudOffset.y &&
      renderer._cloudFrustum.x === previous.frustum.x &&
      renderer._cloudFrustum.y === previous.frustum.y &&
      renderer._cloudFrustum.z === previous.frustum.z &&
      renderer._cloudFrustum.w === previous.frustum.w &&
      cloudHistoryVectorEqual(
        frame.cameraPosition,
        previous.frame.cameraPosition,
      ) &&
      cloudHistoryVectorEqual(
        frame.cameraDirection,
        previous.frame.cameraDirection,
      ) &&
      cloudHistoryVectorEqual(frame.cameraUp, previous.frame.cameraUp) &&
      cloudHistoryVectorEqual(frame.cameraRight, previous.frame.cameraRight)
    );
  }

  _commitHistory(width, height) {
    const renderer = this._renderer;
    const snapshot = this._historySnapshot;
    const frame = renderer._frame;
    const owner = renderer._owner;
    snapshot.valid = true;
    snapshot.mode = renderer._mode;
    snapshot.projection = frame.projection;
    snapshot.width = width;
    snapshot.height = height;
    snapshot.quality = owner._cloudQuality;
    snapshot.preset = owner._cloudPreset;
    snapshot.cloudBaseHeight = owner._cloudBaseHeight;
    snapshot.cloudThickness = owner._cloudThickness;
    snapshot.cloudCoverage = owner._cloudCoverage;
    snapshot.cloudDensity = owner._cloudDensity;
    snapshot.cloudWindDirection = owner._cloudWindDirection;
    snapshot.cloudWindSpeed = owner._cloudWindSpeed;
    snapshot.cloudRadianceScale = owner._cloudRadianceScale;
    snapshot.useLogDepth = renderer._scene.frameState.useLogDepth;
    snapshot.cloudTime = owner._cloudTime;
    Cartesian4.clone(renderer._cloudFrustum, snapshot.frustum);
    Cartesian2.clone(renderer._cloudDepthOffset, snapshot.depthOffset);
    Cartesian2.clone(renderer._cloudOffset, snapshot.cloudOffset);
    Cartesian3.clone(
      cloudHistoryLightDirection(renderer),
      snapshot.sunDirection,
    );
    Cartesian3.clone(renderer._primaryLightScale, snapshot.primaryLightScale);
    snapshot.customPrimaryLight = renderer._customPrimaryLight;
    snapshot.frame.mode = frame.mode;
    snapshot.frame.projection = frame.projection;
    snapshot.frame.altitude = frame.altitude;
    snapshot.frame.baseHeight = frame.baseHeight;
    Cartesian3.clone(frame.cameraPosition, snapshot.frame.cameraPosition);
    Cartesian3.clone(frame.cameraDirection, snapshot.frame.cameraDirection);
    Cartesian3.clone(frame.cameraUp, snapshot.frame.cameraUp);
    Cartesian3.clone(frame.cameraRight, snapshot.frame.cameraRight);
    Cartesian3.clone(frame.surfacePosition, snapshot.frame.surfacePosition);
    Cartesian3.clone(frame.east, snapshot.frame.east);
    Cartesian3.clone(frame.north, snapshot.frame.north);
    Cartesian3.clone(frame.vertical, snapshot.frame.vertical);
    Cartesian3.clone(frame.ellipsoidCenter, snapshot.frame.ellipsoidCenter);
    Cartesian3.clone(frame.ellipsoidRadii, snapshot.frame.ellipsoidRadii);
  }

  _resolve(context, depthTexture) {
    const renderer = this._renderer;
    const width = depthTexture.width;
    const height = depthTexture.height;
    this._ensureHistoryFramebuffers(context, width, height);
    const previousValid = this._historyValid;
    const failure = previousValid
      ? this._continuityFailure(width, height)
      : (this._historyPendingResetReason ?? "invalid-history");
    this._historyValid = previousValid && !defined(failure);
    const geometryStationary = this._historyValid && this._geometryStationary();
    const previous = this._historySnapshot;
    this._historyStationary =
      geometryStationary &&
      cloudHistoryVectorEqual(
        cloudHistoryLightDirection(renderer),
        previous.sunDirection,
      ) &&
      cloudHistoryVectorEqual(
        renderer._primaryLightScale,
        previous.primaryLightScale,
      );
    this._historyWeight = this._historyValid
      ? this._historyStationary
        ? 0.9
        : 0.82
      : 0.0;
    this._historyReprojection = this._historyValid && !geometryStationary;
    // Subtract in CPU double precision before publishing large Planar motion.
    Cartesian3.subtract(
      renderer._frame.cameraPosition,
      this._historySnapshot.frame.cameraPosition,
      this._cameraDelta,
    );
    this._historyDiagnostics.stationary = this._historyStationary;
    this._historyDiagnostics.mode = !this._historyValid
      ? previousValid && cloudHistoryFailureIsCameraCut(failure)
        ? "camera-cut-spatial-only"
        : "invalid-spatial-only"
      : this._historyStationary
        ? "exact-stationary-temporal"
        : this._historyReprojection
          ? "continuous-reprojected"
          : "continuous-same-uv";
    if (!this._historyValid) {
      this._historyDiagnostics.resetReason = failure;
    }
    this._historyDiagnostics.historyValid = this._historyValid;
    this._historyDiagnostics.weight = this._historyWeight;
    const spatialOnly = !this._historyValid;
    const writeIndex = spatialOnly ? 0 : 1 - this._historyReadIndex;
    const readIndex = spatialOnly ? 1 : this._historyReadIndex;
    const read =
      readIndex === 0
        ? renderer._resources.cloudHistoryFramebuffer0
        : renderer._resources.cloudHistoryFramebuffer1;
    const write =
      writeIndex === 0
        ? renderer._resources.cloudHistoryFramebuffer0
        : renderer._resources.cloudHistoryFramebuffer1;
    this._historyColorTexture = read.getColorTexture(0);
    this._historyDistanceTexture = read.getColorTexture(1);
    const command = renderer._resources.cloudResolveCommand;
    command.shaderProgram = renderer._scene.frameState.useLogDepth
      ? renderer._resources.cloudResolveLogDepthProgram
      : renderer._resources.cloudResolveProgram;
    command.framebuffer = write.framebuffer;
    this._resolvePassState = ScreenPass.updatePassState(
      this._resolvePassState,
      context,
      width,
      height,
    );
    command.execute(context, this._resolvePassState);
    this._historyReadIndex = writeIndex;
    this._commitHistory(width, height);
    this._historyValid = true;
    this._historyPendingResetReason = undefined;
    this._colorTexture = write.getColorTexture(0);
    this._distanceTexture = write.getColorTexture(1);
  }

  _trace(context, depthTexture) {
    const renderer = this._renderer;
    const owner = renderer._owner;
    if (renderer.hasCloudTextures() && !renderer.hasCloudResources()) {
      // Native depth selection may change after the controller update this frame.
      renderer._scene.requestRender();
    }
    if (
      !renderer.hasCloudResources() ||
      owner._cloudDensity <= 0.0 ||
      owner._cloudThickness <= 0.0
    ) {
      this.clearOutput();
      this.invalidateHistory("inactive-cloud-pass");
      return false;
    }
    const profile = cloudQualityProfiles[owner._cloudQuality];
    const scale =
      renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
        ? (profile.globeScale ?? profile.scale)
        : profile.scale;
    const width = Math.max(1, Math.ceil(depthTexture.width * scale));
    const height = Math.max(1, Math.ceil(depthTexture.height * scale));
    const framebuffer = ScreenPass.ensureTarget(
      renderer._resources,
      "cloudFramebuffer",
      context,
      width,
      height,
      2,
    );
    renderer._depthTexture = depthTexture;
    this._bufferDimensions.x = width;
    this._bufferDimensions.y = height;
    const command = renderer._resources.cloudCommand;
    command.shaderProgram = renderer._scene.frameState.useLogDepth
      ? renderer._resources.cloudLogDepthProgram
      : renderer._resources.cloudProgram;
    command.framebuffer = framebuffer.framebuffer;
    this._tracePassState = ScreenPass.updatePassState(
      this._tracePassState,
      context,
      width,
      height,
    );
    command.execute(context, this._tracePassState);
    this._lowColorTexture = framebuffer.getColorTexture(0);
    this._lowDistanceTexture = framebuffer.getColorTexture(1);
    this._resolve(context, depthTexture);
    this._active = true;
    return true;
  }

  clearOutput() {
    this._colorTexture = undefined;
    this._distanceTexture = undefined;
    this._active = false;
  }

  execute(context, depthTexture) {
    const renderer = this._renderer;
    // A disabled cloud layer has no inputs. setShow invalidates history on transition.
    if (!renderer._showClouds) {
      return false;
    }
    try {
      return this._trace(context, depthTexture);
    } catch (error) {
      this.clearOutput();
      this.invalidateHistory("cloud-pass-failure");
      throw error;
    } finally {
      renderer._depthTexture = undefined;
      this._lowColorTexture = undefined;
      this._lowDistanceTexture = undefined;
      this._historyColorTexture = undefined;
      this._historyDistanceTexture = undefined;
    }
  }
}

export default SceneGISVolumetricCloudPass;
export {
  planarCloudMaterialOrigin,
  cloudQualityProfiles,
  cloudHistoryMaximumTranslation,
  cloudHistoryMinimumSunDot,
  cloudHistoryAdvectionContinuous,
};
