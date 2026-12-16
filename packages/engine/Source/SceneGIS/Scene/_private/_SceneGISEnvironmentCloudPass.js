import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import defined from "../../../Core/defined.js";
import SceneGISAtmosphereReferenceFrame from "./_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "./_SceneGISEnvironmentScreenPass.js";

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

function ensureCloudHistoryFramebuffers(renderer, context, width, height) {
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
  renderer.invalidateCloudHistory("viewport-resize");
  renderer._cloudHistoryReadIndex = 0;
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

function cloudHistoryMaterialCompatible(renderer, width, height) {
  const snapshot = renderer._cloudHistorySnapshot;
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
    cloudHistoryNumbersEqual(snapshot.cloudThickness, owner._cloudThickness) &&
    cloudHistoryNumbersEqual(snapshot.cloudCoverage, owner._cloudCoverage) &&
    cloudHistoryNumbersEqual(snapshot.cloudDensity, owner._cloudDensity) &&
    cloudHistoryNumbersEqual(
      snapshot.cloudWindDirection,
      owner._cloudWindDirection,
    ) &&
    cloudHistoryNumbersEqual(snapshot.cloudWindSpeed, owner._cloudWindSpeed) &&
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
    cloudHistoryVectorEqual(snapshot.frame.ellipsoidRadii, frame.ellipsoidRadii)
  );
}

function cloudHistoryFrustumContinuous(renderer) {
  const previous = renderer._cloudHistorySnapshot.frustum;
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

function cloudHistoryContinuityFailure(renderer, width, height) {
  const previous = renderer._cloudHistorySnapshot;
  const frame = renderer._frame;
  if (!cloudHistoryInputsFinite(renderer)) {
    return "nonfinite-input";
  }
  if (previous.projection !== frame.projection) {
    return "camera-projection";
  }
  if (!cloudHistoryMaterialCompatible(renderer, width, height)) {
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
  if (!cloudHistoryFrustumContinuous(renderer)) {
    return "camera-frustum";
  }
  return undefined;
}

function cloudHistoryGeometryStationary(renderer) {
  const previous = renderer._cloudHistorySnapshot;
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

function commitCloudHistorySnapshot(renderer, width, height) {
  const snapshot = renderer._cloudHistorySnapshot;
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
  Cartesian3.clone(cloudHistoryLightDirection(renderer), snapshot.sunDirection);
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

function executeCloudResolve(renderer, context, depthTexture) {
  const width = depthTexture.width;
  const height = depthTexture.height;
  ensureCloudHistoryFramebuffers(renderer, context, width, height);
  const previousValid = renderer._cloudHistoryValid;
  const failure = previousValid
    ? cloudHistoryContinuityFailure(renderer, width, height)
    : (renderer._cloudHistoryPendingResetReason ?? "invalid-history");
  renderer._cloudHistoryValid = previousValid && !defined(failure);
  const geometryStationary =
    renderer._cloudHistoryValid && cloudHistoryGeometryStationary(renderer);
  const previous = renderer._cloudHistorySnapshot;
  renderer._cloudHistoryStationary =
    geometryStationary &&
    cloudHistoryVectorEqual(
      cloudHistoryLightDirection(renderer),
      previous.sunDirection,
    ) &&
    cloudHistoryVectorEqual(
      renderer._primaryLightScale,
      previous.primaryLightScale,
    );
  renderer._cloudHistoryWeight = renderer._cloudHistoryValid
    ? renderer._cloudHistoryStationary
      ? 0.9
      : 0.82
    : 0.0;
  renderer._cloudHistoryReprojection =
    renderer._cloudHistoryValid && !geometryStationary;
  // Subtract in CPU double precision before publishing large Planar motion.
  Cartesian3.subtract(
    renderer._frame.cameraPosition,
    renderer._cloudHistorySnapshot.frame.cameraPosition,
    renderer._cloudCameraDelta,
  );
  renderer._cloudHistoryDiagnostics.stationary =
    renderer._cloudHistoryStationary;
  renderer._cloudHistoryDiagnostics.mode = !renderer._cloudHistoryValid
    ? previousValid && cloudHistoryFailureIsCameraCut(failure)
      ? "camera-cut-spatial-only"
      : "invalid-spatial-only"
    : renderer._cloudHistoryStationary
      ? "exact-stationary-temporal"
      : renderer._cloudHistoryReprojection
        ? "continuous-reprojected"
        : "continuous-same-uv";
  if (!renderer._cloudHistoryValid) {
    renderer._cloudHistoryDiagnostics.resetReason = failure;
  }
  renderer._cloudHistoryDiagnostics.historyValid = renderer._cloudHistoryValid;
  renderer._cloudHistoryDiagnostics.weight = renderer._cloudHistoryWeight;
  const spatialOnly = !renderer._cloudHistoryValid;
  const writeIndex = spatialOnly ? 0 : 1 - renderer._cloudHistoryReadIndex;
  const readIndex = spatialOnly ? 1 : renderer._cloudHistoryReadIndex;
  const read =
    readIndex === 0
      ? renderer._resources.cloudHistoryFramebuffer0
      : renderer._resources.cloudHistoryFramebuffer1;
  const write =
    writeIndex === 0
      ? renderer._resources.cloudHistoryFramebuffer0
      : renderer._resources.cloudHistoryFramebuffer1;
  renderer._cloudHistoryColorTexture = read.getColorTexture(0);
  renderer._cloudHistoryDistanceTexture = read.getColorTexture(1);
  const command = renderer._resources.cloudResolveCommand;
  command.shaderProgram = renderer._scene.frameState.useLogDepth
    ? renderer._resources.cloudResolveLogDepthProgram
    : renderer._resources.cloudResolveProgram;
  command.framebuffer = write.framebuffer;
  renderer._cloudResolvePassState = ScreenPass.updatePassState(
    renderer._cloudResolvePassState,
    context,
    width,
    height,
  );
  command.execute(context, renderer._cloudResolvePassState);
  renderer._cloudHistoryReadIndex = writeIndex;
  commitCloudHistorySnapshot(renderer, width, height);
  renderer._cloudHistoryValid = true;
  renderer._cloudHistoryPendingResetReason = undefined;
  renderer._cloudColorTexture = write.getColorTexture(0);
  renderer._cloudDistanceTexture = write.getColorTexture(1);
}

function traceClouds(renderer, context, depthTexture) {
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
    clearOutput(renderer);
    renderer.invalidateCloudHistory("inactive-cloud-pass");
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
  renderer._cloudBufferDimensions.x = width;
  renderer._cloudBufferDimensions.y = height;
  const command = renderer._resources.cloudCommand;
  command.shaderProgram = renderer._scene.frameState.useLogDepth
    ? renderer._resources.cloudLogDepthProgram
    : renderer._resources.cloudProgram;
  command.framebuffer = framebuffer.framebuffer;
  renderer._cloudPassState = ScreenPass.updatePassState(
    renderer._cloudPassState,
    context,
    width,
    height,
  );
  command.execute(context, renderer._cloudPassState);
  renderer._cloudLowColorTexture = framebuffer.getColorTexture(0);
  renderer._cloudLowDistanceTexture = framebuffer.getColorTexture(1);
  executeCloudResolve(renderer, context, depthTexture);
  renderer._cloudPassActive = true;
  return true;
}

function clearOutput(renderer) {
  renderer._cloudColorTexture = undefined;
  renderer._cloudDistanceTexture = undefined;
  renderer._cloudPassActive = false;
}

function execute(renderer, context, depthTexture) {
  // A disabled cloud layer has no inputs. setShow invalidates history on transition.
  if (!renderer._showClouds) {
    return false;
  }
  try {
    return traceClouds(renderer, context, depthTexture);
  } catch (error) {
    clearOutput(renderer);
    renderer.invalidateCloudHistory("cloud-pass-failure");
    throw error;
  } finally {
    renderer._depthTexture = undefined;
    renderer._cloudLowColorTexture = undefined;
    renderer._cloudLowDistanceTexture = undefined;
    renderer._cloudHistoryColorTexture = undefined;
    renderer._cloudHistoryDistanceTexture = undefined;
  }
}

/** Dual-world cloud trace, temporal reconstruction and history policy. @private */
const SceneGISEnvironmentCloudPass = {
  cloudQualityProfiles,
  cloudHistoryMaximumTranslation,
  cloudHistoryMinimumSunDot,
  cloudHistoryAdvectionContinuous,
  createCloudHistorySnapshot,
  clearOutput,
  execute,
};
export default SceneGISEnvironmentCloudPass;
