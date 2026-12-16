import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import Color from "../../../Core/Color.js";
import DirectionalLight from "../../../Scene/DirectionalLight.js";
import defined from "../../../Core/defined.js";
import JulianDate from "../../../Core/JulianDate.js";
import Matrix3 from "../../../Core/Matrix3.js";
import Matrix4 from "../../../Core/Matrix4.js";
import Simon1994PlanetaryPositions from "../../../Core/Simon1994PlanetaryPositions.js";
import Transforms from "../../../Core/Transforms.js";
import SceneGISAtmosphereReferenceFrame from "./_SceneGISAtmosphereReferenceFrame.js";
import SceneGISSkyReflections from "./_SceneGISSkyReflections.js";
import CloudShadows from "./_SceneGISEnvironmentCloudShadows.js";

const cloudTileMeters = 200000.0;

function initialize(renderer) {
  renderer._worldToStars = Matrix3.clone(Matrix3.IDENTITY);
  renderer._starObserver = new Cartesian3();
  renderer._starEnuTransform = new Matrix4();
  renderer._starEnuRotation = new Matrix3();
  renderer._frame = SceneGISAtmosphereReferenceFrame.createSnapshot();
  renderer._scratchFrame = SceneGISAtmosphereReferenceFrame.createSnapshot();
  renderer._frustum = new Cartesian4();
  renderer._cloudFrustum = new Cartesian4();
  renderer._cloudDepthOffset = new Cartesian2();
  renderer._sunDirection = new Cartesian3();
  renderer._sunPosition = new Cartesian3();
  renderer._moonPosition = new Cartesian3();
  renderer._moonDirection = new Cartesian3();
  renderer._primaryLightDirection = new Cartesian3(1.0, 0.0, 0.0);
  renderer._primaryLightScale = new Cartesian3(1.0, 1.0, 1.0);
  renderer._customPrimaryLight = false;
  renderer._secondarySunWeight = 0.0;
  renderer._moonIrradiance = new Cartesian3();
  renderer._nativeLightColor = new Color();
  renderer._nativeLightIntensity = 2.0;
  renderer._nightFactor = 0.0;
  renderer._moonHorizonFactor = 0.0;
  renderer._moonPhase = 0.0;
  renderer._moonContribution = 0.0;
  renderer._celestialFrameNumber = undefined;
  renderer._celestialTime = new JulianDate();
  renderer._celestialTimeValid = false;
  renderer._planarLightEnvironment = undefined;
  renderer._primaryLightState = {
    direction: renderer._primaryLightDirection,
    scale: renderer._primaryLightScale,
    nativeColor: renderer._nativeLightColor,
    nativeIntensity: renderer._nativeLightIntensity,
    moonContribution: 0.0,
  };
  renderer._cloudOffset = new Cartesian2();
  renderer._perspective = true;
  renderer._globeLightingRecord = undefined;
}

function updateFrustum(renderer, camera, jitter) {
  void camera.frustum.projectionMatrix;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const perspective = renderer._frame.projection === "perspective";
  renderer._perspective = perspective;
  const divisor = perspective ? frustum.near : 1.0;
  Cartesian4.fromElements(
    frustum.left / divisor,
    frustum.right / divisor,
    frustum.bottom / divisor,
    frustum.top / divisor,
    renderer._frustum,
  );
  Cartesian4.clone(renderer._frustum, renderer._cloudFrustum);
  Cartesian2.clone(Cartesian2.ZERO, renderer._cloudDepthOffset);
  if (defined(jitter)) {
    // Background/aerial rays follow geometry. Clouds retain their own stable
    // grid and address jittered scene depth through the explicit UV offset.
    Cartesian2.multiplyByScalar(jitter, 0.5, renderer._cloudDepthOffset);
    const planes = renderer._frustum;
    const x = jitter.x * (planes.y - planes.x) * 0.5;
    const y = jitter.y * (planes.w - planes.z) * 0.5;
    planes.x -= x;
    planes.y -= x;
    planes.z -= y;
    planes.w -= y;
  }
}

const sunFixedTransform = new Matrix3();
const sunInertialPosition = new Cartesian3();
const moonInertialPosition = new Cartesian3();
const moonToSun = new Cartesian3();
// Match SceneGISBrunetonAtmosphere.glsl: the source preset's spectral-to-sRGB
// factors share one photometric reference, not one normalization per channel.
// RGB Moonlight and caller-owned lights must divide by the converted solar RGB.
// Fixed daylight diffuse-white reference, shared with the atmosphere shader.
const luminanceUnit = 40000.0;
const solarIrradiance = new Cartesian3(
  (1.474 * 98242.786222) / luminanceUnit,
  (1.8504 * 69954.398112) / luminanceUnit,
  (1.91198 * 66475.012354) / luminanceUnit,
);
const moonFullPhaseIrradiance = new Cartesian3(0.12, 0.16, 0.22);
const sinNightStart = Math.sin((-6.0 * Math.PI) / 180.0);
const sinNightEnd = Math.sin((-12.0 * Math.PI) / 180.0);
const sinMoonHorizonEnd = Math.sin((3.0 * Math.PI) / 180.0);

function smoothStep01(value) {
  const t = Math.min(Math.max(value, 0.0), 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Keep positions in the same body-fixed frame for every observer this frame.
// Recompute on a new frame even at a paused time as transform data can arrive.
function updateGlobePositions(renderer, frameNumber, time) {
  if (
    defined(frameNumber) &&
    renderer._celestialFrameNumber === frameNumber &&
    renderer._celestialTimeValid &&
    JulianDate.equals(renderer._celestialTime, time)
  ) {
    return false;
  }
  Transforms.computeIcrfToCentralBodyFixedMatrix(time, sunFixedTransform);
  Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(
    time,
    sunInertialPosition,
  );
  Matrix3.multiplyByVector(
    sunFixedTransform,
    sunInertialPosition,
    renderer._sunPosition,
  );

  Cartesian3.normalize(renderer._sunPosition, renderer._sunDirection);
  Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(
    time,
    moonInertialPosition,
  );
  Matrix3.multiplyByVector(
    sunFixedTransform,
    moonInertialPosition,
    renderer._moonPosition,
  );

  renderer._celestialFrameNumber = frameNumber;
  JulianDate.clone(time, renderer._celestialTime);
  renderer._celestialTimeValid = true;
  return true;
}

function updatePhase(renderer, sunUp, moonUp, phaseCosine) {
  renderer._nightFactor = smoothStep01(
    (sinNightStart - sunUp) / (sinNightStart - sinNightEnd),
  );
  renderer._moonHorizonFactor = smoothStep01(moonUp / sinMoonHorizonEnd);
  const phaseAngle = Math.acos(Math.min(Math.max(phaseCosine, -1.0), 1.0));
  renderer._moonPhase =
    (Math.sin(phaseAngle) + (Math.PI - phaseAngle) * Math.cos(phaseAngle)) /
    Math.PI;
}

function updateGlobePhase(renderer) {
  Cartesian3.subtract(
    renderer._moonPosition,
    renderer._frame.surfacePosition,
    renderer._moonDirection,
  );
  Cartesian3.normalize(renderer._moonDirection, renderer._moonDirection);

  Cartesian3.subtract(renderer._sunPosition, renderer._moonPosition, moonToSun);
  Cartesian3.normalize(moonToSun, moonToSun);
  updatePhase(
    renderer,
    Cartesian3.dot(renderer._frame.vertical, renderer._sunDirection),
    Cartesian3.dot(renderer._frame.vertical, renderer._moonDirection),
    -Cartesian3.dot(renderer._moonDirection, moonToSun),
  );
}

function updatePlanarPhase(renderer, environment) {
  const sun = environment._effectiveSunDirection;
  const moon = environment._effectiveMoonDirection;
  if (
    Cartesian3.equals(sun, renderer._sunDirection) &&
    Cartesian3.equals(moon, renderer._moonDirection)
  ) {
    return;
  }
  Cartesian3.clone(sun, renderer._sunDirection);
  Cartesian3.clone(moon, renderer._moonDirection);
  updatePhase(renderer, sun.z, moon.z, -Cartesian3.dot(sun, moon));
}

function updatePrimaryLight(renderer, sunColor, sunIntensity) {
  const nightFactor = renderer._nightFactor;
  const moonContribution =
    nightFactor *
    renderer._moonHorizonFactor *
    renderer._moonPhase *
    renderer._owner._moonlightIntensity *
    (renderer._owner._showMoonlight ? 1.0 : 0.0);
  renderer._moonContribution = moonContribution;
  Cartesian3.multiplyByScalar(
    moonFullPhaseIrradiance,
    moonContribution,
    renderer._moonIrradiance,
  );
  const sunWeight = 1.0 - nightFactor;
  // Moonlight only enters after the Sun is below the reference horizon.
  // The single shadow direction follows that real source. Globe receivers
  // may still see the Sun at a different position or altitude.
  const useMoon = moonContribution > 0.0;
  renderer._secondarySunWeight = useMoon ? sunWeight : 0.0;
  if (useMoon) {
    Cartesian3.clone(renderer._moonDirection, renderer._primaryLightDirection);
    Cartesian3.divideComponents(
      renderer._moonIrradiance,
      solarIrradiance,
      renderer._primaryLightScale,
    );
    renderer._nativeLightColor.red = renderer._moonIrradiance.x;
    renderer._nativeLightColor.green = renderer._moonIrradiance.y;
    renderer._nativeLightColor.blue = renderer._moonIrradiance.z;
    renderer._nativeLightColor.alpha = 1.0;
    renderer._nativeLightIntensity = 1.0;
  } else {
    if (sunWeight > 0.0) {
      Cartesian3.clone(renderer._sunDirection, renderer._primaryLightDirection);
    }
    Cartesian3.fromElements(
      sunWeight,
      sunWeight,
      sunWeight,
      renderer._primaryLightScale,
    );
    if (sunWeight === 1.0) {
      Color.clone(sunColor, renderer._nativeLightColor);
      renderer._nativeLightIntensity = sunIntensity;
    } else {
      Color.multiplyByScalar(
        sunColor,
        sunIntensity * sunWeight,
        renderer._nativeLightColor,
      );
      renderer._nativeLightColor.alpha = 1.0;
      renderer._nativeLightIntensity = 1.0;
    }
  }
  renderer._primaryLightState.nativeIntensity = renderer._nativeLightIntensity;
  renderer._primaryLightState.moonContribution = moonContribution;
}

function updateFrame(renderer, scene, frameState, time) {
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;

  const observerChanged =
    !defined(frameState.frameNumber) ||
    renderer._referenceFrameNumber !== frameState.frameNumber ||
    renderer._referenceWorld !== scene.world ||
    (globe && renderer._referenceEllipsoid !== scene.ellipsoid) ||
    !SceneGISAtmosphereReferenceFrame.matchesCamera(
      scene.camera,
      renderer._frame,
    );
  if (observerChanged) {
    SceneGISAtmosphereReferenceFrame.publish(
      { mode: renderer._mode, scene, world: renderer._world },
      renderer._frame,
      renderer._scratchFrame,
    );
    renderer._referenceFrameNumber = frameState.frameNumber;
    renderer._referenceWorld = scene.world;
    renderer._referenceEllipsoid = scene.ellipsoid;
  }
  updateFrustum(
    renderer,
    frameState.camera,
    scene.context.uniformState._sceneGISProjectionJitter,
  );
  if (globe) {
    const celestialTime = defined(time)
      ? time
      : renderer._celestialTimeValid
        ? renderer._celestialTime
        : frameState.time;

    if (
      updateGlobePositions(renderer, frameState.frameNumber, celestialTime) ||
      observerChanged
    ) {
      updateGlobePhase(renderer);
    }
    updatePrimaryLight(
      renderer,
      renderer._owner._celestialSunColor,
      renderer._owner._celestialSunIntensity,
    );
  } else {
    const environment = renderer._world.environment;
    updatePlanarPhase(renderer, environment);
    updatePrimaryLight(
      renderer,
      environment._sunColor,
      environment._sunIntensity,
    );
  }
  const light = scene.light;
  const automatic =
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? renderer._owner._directionalLight
      : renderer._world.environment._light;
  renderer._customPrimaryLight =
    light instanceof DirectionalLight && light !== automatic;
  if (renderer._customPrimaryLight) {
    renderer._secondarySunWeight = 0.0;
    Cartesian3.normalize(light.direction, renderer._primaryLightDirection);
    Cartesian3.negate(
      renderer._primaryLightDirection,
      renderer._primaryLightDirection,
    );
    // The physical shader multiplies this scale by its converted solar RGB.
    // Preserve the caller's linear RGB irradiance before atmospheric attenuation.
    renderer._primaryLightScale.x =
      (light.color.red * light.intensity) / solarIrradiance.x;
    renderer._primaryLightScale.y =
      (light.color.green * light.intensity) / solarIrradiance.y;
    renderer._primaryLightScale.z =
      (light.color.blue * light.intensity) / solarIrradiance.z;
    Color.clone(light.color, renderer._nativeLightColor);
    renderer._nativeLightIntensity = light.intensity;
    renderer._primaryLightState.nativeIntensity = light.intensity;
  }
  const owner = renderer._owner;
  const wrappedDistance =
    (((owner._cloudTime * owner._cloudWindSpeed) % cloudTileMeters) +
      cloudTileMeters) %
    cloudTileMeters;
  renderer._cloudOffset.x =
    Math.sin(owner._cloudWindDirection) * wrappedDistance;
  renderer._cloudOffset.y =
    Math.cos(owner._cloudWindDirection) * wrappedDistance;
}

function isUnderground(renderer) {
  if (renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
    return renderer._frame.altitude < 0.0;
  }
  const terrainHeight =
    renderer._world.getTerrainHeight(renderer._frame.cameraPosition) ?? 0.0;
  return renderer._frame.cameraPosition.z < terrainHeight;
}

function updateStarRotation(renderer, time) {
  const rotation = renderer._worldToStars;
  const environment = renderer._world?.environment;
  if (defined(environment) && environment.directionMode === "manual") {
    Matrix3.clone(Matrix3.IDENTITY, rotation);
    return;
  }
  Transforms.computeTemeToPseudoFixedMatrix(time, rotation);
  Matrix3.transpose(rotation, rotation);
  if (defined(environment)) {
    Cartesian3.fromRadians(
      environment.originLongitude,
      environment.originLatitude,
      0.0,
      undefined,
      renderer._starObserver,
    );
    Transforms.eastNorthUpToFixedFrame(
      renderer._starObserver,
      undefined,
      renderer._starEnuTransform,
    );
    Matrix4.getMatrix3(renderer._starEnuTransform, renderer._starEnuRotation);
    Matrix3.multiply(rotation, renderer._starEnuRotation, rotation);
  }
}

function prepare(renderer, frameState, time) {
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  updateFrame(renderer, renderer._scene, frameState, time);
  if (!defined(renderer._resources) || !renderer._owner._ready) {
    renderer.releaseGlobeLighting();
    return;
  }

  const shadow = CloudShadows.prepare(renderer, frameState);
  const activeCaster = defined(shadow) && renderer._shadowCloudCasterActive;
  renderer._skyReflections ??= new SceneGISSkyReflections(renderer);
  const record = Object.freeze({
    active: true,
    getTranslucentSurfaceAerialTextureCount:
      renderer._getTranslucentSurfaceAerialTextureCount,
    whiteBalance: renderer._owner._whiteBalance,
    skyReflections: renderer._skyReflections,
    atlasTexture:
      shadow?.outputFramebuffer.getColorTexture(0) ??
      frameState.context.defaultTexture,
    transmittanceTexture: renderer._resources.transmittanceTexture,
    irradianceTexture: renderer._resources.irradianceTexture,
    matrices: renderer._shadowMatrices,
    inverseMatrices: renderer._shadowInverseMatrices,
    intervals: renderer._shadowIntervals,
    cascadeCount: renderer._shadowCascadeCount,
    near: renderer._shadowNear,
    far: renderer._shadowFar,

    showCloudShadows: activeCaster && renderer._owner._showCloudShadows,
    showCrepuscularRays: activeCaster && renderer._owner._showCrepuscularRays,
    surfaceRadianceScale: renderer._owner._surfaceRadianceScale,
    nightAmbientIntensity: renderer._owner._nightAmbientIntensity,
    surfacePosition: renderer._frame.surfacePosition,
    east: renderer._frame.east,
    north: renderer._frame.north,
    vertical: renderer._frame.vertical,
    sunDirection: renderer._sunDirection,
    primaryLightDirection: renderer._primaryLightDirection,
    primaryLightScale: renderer._primaryLightScale,
    secondarySunWeight: renderer._secondarySunWeight,
    moonIrradiance: renderer._moonIrradiance,
    cameraPosition: renderer._frame.cameraPosition,
    cloudTop: renderer._shadowCloudSupport.y,
    cameraRelativePosition: renderer._shadowCameraRelative,
    shadowOrigin: renderer._shadowOrigin,
  });
  renderer._globeLightingRecord = record;
  if (globe) {
    frameState._sceneGISGlobeLighting = record;
  } else {
    frameState._sceneGISPlanarLighting = record;
    renderer._planarLightEnvironment = renderer._world.environment;
    renderer._planarLightEnvironment._setAdvancedLight(
      renderer,
      renderer._primaryLightState,
    );
  }
}

function release(renderer) {
  if (defined(renderer._planarLightEnvironment)) {
    renderer._planarLightEnvironment._clearAdvancedLight(renderer);
    renderer._planarLightEnvironment = undefined;
  }
  if (
    defined(renderer._scene) &&
    renderer._scene.frameState._sceneGISPlanarLighting ===
      renderer._globeLightingRecord
  ) {
    renderer._scene.frameState._sceneGISPlanarLighting = undefined;
  }
  if (
    defined(renderer._scene) &&
    renderer._scene.frameState._sceneGISGlobeLighting ===
      renderer._globeLightingRecord
  ) {
    renderer._scene.frameState._sceneGISGlobeLighting = undefined;
  }
  renderer._globeLightingRecord = undefined;
  renderer._skyReflections = renderer._skyReflections?.destroy();

  CloudShadows.release(renderer);
}

/**
 * Computes observer-relative lighting and publishes each world's receivers.
 * @private
 */
const SceneGISEnvironmentLighting = {
  initialize,
  prepare,
  release,
  updateFrame,
  isUnderground,
  updateStarRotation,
};
export default SceneGISEnvironmentLighting;
