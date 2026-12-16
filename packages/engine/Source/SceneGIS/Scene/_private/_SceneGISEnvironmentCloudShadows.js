import BoundingRectangle from "../../../Core/BoundingRectangle.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import Color from "../../../Core/Color.js";
import defined from "../../../Core/defined.js";
import Matrix4 from "../../../Core/Matrix4.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import PassState from "../../../Renderer/PassState.js";
import cloudShadowFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowFS.js";
import cloudShadowResolveFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowResolveFS.js";
import SceneGISAtmosphereReferenceFrame from "./_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "./_SceneGISEnvironmentScreenPass.js";
import CloudPass from "./_SceneGISEnvironmentCloudPass.js";
import Resources from "./_SceneGISEnvironmentResources.js";

const { linearSampler, createPostProgram, createCommand, destroyResource } =
  ScreenPass;
const {
  cloudQualityProfiles,
  cloudHistoryMaximumTranslation,
  cloudHistoryMinimumSunDot,
  cloudHistoryAdvectionContinuous,
} = CloudPass;
const cloudShadowMaximumDistance = 200000.0;
const cloudShadowSplitLambda = 0.5;
const cloudShadowStableRadiusScale = 1.05;
const globeCloudBottomRadius = 6360000.0;
const globeCloudShadowLayerProfiles = Object.freeze({
  cumulus: Object.freeze([
    Object.freeze([0.0, 650.0 / 4500.0]),
    Object.freeze([250.0, 1200.0 / 4500.0]),
  ]),
  stratus: Object.freeze([Object.freeze([250.0, 1200.0 / 4500.0])]),
  cirrus: Object.freeze([]),
  mixed: Object.freeze([
    Object.freeze([0.0, 650.0 / 4500.0]),
    Object.freeze([250.0, 1200.0 / 4500.0]),
  ]),
});

function initialize(renderer) {
  renderer._shadowOrigin = new Cartesian3();
  renderer._shadowOriginDelta = new Cartesian3();
  renderer._shadowCameraRelative = new Cartesian3();
  renderer._globeShadowResources = undefined;
  renderer._pendingShadowPrograms = undefined;
  renderer._shadowCascadeIndex = 0;
  renderer._shadowCascadeCount = 0;
  renderer._shadowNear = 0.1;
  renderer._shadowFar = cloudShadowMaximumDistance;
  renderer._shadowMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
  renderer._shadowPreviousMatrices = [
    new Matrix4(),
    new Matrix4(),
    new Matrix4(),
  ];
  renderer._shadowInverseMatrices = [
    new Matrix4(),
    new Matrix4(),
    new Matrix4(),
  ];
  renderer._shadowIntervals = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  renderer._shadowCloudSupport = new Cartesian2();
  renderer._shadowCloudCasterActive = false;
  renderer._shadowCenters = [
    new Cartesian3(),
    new Cartesian3(),
    new Cartesian3(),
  ];
  renderer._shadowHalfSizes = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  renderer._shadowGridCenters = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  renderer._shadowSunLocal = new Cartesian3();
  renderer._shadowRayDirectionWorld = new Cartesian3();
  renderer._shadowLightRightWorld = new Cartesian3();
  renderer._shadowLightUpWorld = new Cartesian3();
  renderer._shadowRayDirection = new Cartesian3();
  renderer._shadowLightRight = new Cartesian3();
  renderer._shadowLightUp = new Cartesian3();

  renderer._shadowCorner = new Cartesian3();
  renderer._shadowScratch0 = new Cartesian3();
  renderer._shadowRadiiSquared = new Cartesian3();
  renderer._shadowGeodeticNormal = new Cartesian3();
  renderer._shadowEllipsoidSurface = new Cartesian3();
  renderer._shadowPassState = undefined;
  renderer._shadowHistorySnapshot = createShadowHistorySnapshot();
}

function updateGlobeCloudShadowSupport(renderer) {
  const cloudBaseHeight =
    renderer._frame.baseHeight + renderer._owner._cloudBaseHeight;
  const layers = globeCloudShadowLayerProfiles[renderer._owner._cloudPreset];
  let bottom = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < layers.length; index++) {
    const layer = layers[index];
    const layerBottom = cloudBaseHeight + layer[0];
    bottom = Math.min(bottom, layerBottom);
    top = Math.max(
      top,
      layerBottom + renderer._owner._cloudThickness * layer[1],
    );
  }
  renderer._shadowCloudSupport.x = layers.length > 0 ? bottom : cloudBaseHeight;
  renderer._shadowCloudSupport.y = layers.length > 0 ? top : cloudBaseHeight;
  renderer._shadowCloudCasterActive = layers.length > 0;
}

function cancelShadowPreparation(renderer) {
  Resources.releasePrograms(renderer._pendingShadowPrograms);
  renderer._pendingShadowPrograms = undefined;
}

function release(renderer) {
  renderer._shadowCascadeCount = 0;
  renderer._shadowHistorySnapshot.valid = false;
  cancelShadowPreparation(renderer);
  destroyAtlas(renderer._globeShadowResources);
  renderer._globeShadowResources = undefined;
}

function destroyAtlas(shadow) {
  if (!defined(shadow)) {
    return;
  }
  destroyResource(shadow.currentFramebuffer);
  destroyResource(shadow.historyFramebuffer0);
  destroyResource(shadow.historyFramebuffer1);
  destroyResource(shadow.program);
  destroyResource(shadow.resolveProgram);
}

function createGlobeShadowResources(renderer, context, resolution, programs) {
  const atlasSize = resolution * 2;
  const candidate = programs;
  try {
    candidate.currentFramebuffer = ScreenPass.createTarget(
      context,
      atlasSize,
      atlasSize,
      2,
    );
    candidate.historyFramebuffer0 = ScreenPass.createTarget(
      context,
      atlasSize,
      atlasSize,
      1,
      linearSampler,
    );
    candidate.historyFramebuffer1 = ScreenPass.createTarget(
      context,
      atlasSize,
      atlasSize,
      1,
      linearSampler,
    );
    candidate.resolution = resolution;
    candidate.command = createCommand(renderer, candidate.program);
    candidate.resolveCommand = createCommand(
      renderer,
      candidate.resolveProgram,
    );
    candidate.clearCommand = new ClearCommand({
      color: Color.TRANSPARENT,
      framebuffer: candidate.currentFramebuffer.framebuffer,
      owner: renderer,
    });
    candidate.historyReadIndex = 0;
    candidate.historyWriteIndex = 1;
    candidate.historyValid = false;
    candidate.outputFramebuffer = candidate.historyFramebuffer1;
  } catch (error) {
    destroyAtlas(candidate);
    throw error;
  }
  return candidate;
}

function ensureGlobeShadowResources(renderer, context, resolution) {
  const current = renderer._globeShadowResources;
  if (defined(current) && current.resolution === resolution) {
    return current;
  }
  let programs = renderer._pendingShadowPrograms;
  try {
    if (!defined(programs)) {
      programs = {};
      renderer._pendingShadowPrograms = programs;
      programs.program = Resources.acquireProgram(
        context,
        cloudShadowFragmentSource,
        renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE,
        ["SCENEGIS_CLOUD_SHADOW_PASS"],
      );
      programs.resolveProgram = createPostProgram(
        context,
        cloudShadowResolveFragmentSource,
        false,
      );
    }

    if (!Resources.preparePrograms(programs)) {
      renderer._scene.requestRender();
      return undefined;
    }
  } catch (error) {
    cancelShadowPreparation(renderer);
    throw error;
  }
  renderer._pendingShadowPrograms = undefined;
  const candidate = createGlobeShadowResources(
    renderer,
    context,
    resolution,
    programs,
  );
  renderer._globeShadowResources = candidate;

  destroyAtlas(current);
  renderer.invalidateCloudHistory("cloud-shadow-atlas");
  return candidate;
}

function toLocalDirection(frame, direction, result) {
  result.x = Cartesian3.dot(direction, frame.east);
  result.y = Cartesian3.dot(direction, frame.north);
  result.z = Cartesian3.dot(direction, frame.vertical);
  return Cartesian3.normalize(result, result);
}

function practicalSplit(near, far, index, count) {
  const fraction = index / count;
  const logarithmic = near * Math.pow(far / near, fraction);
  const uniform = near + (far - near) * fraction;
  return (
    cloudShadowSplitLambda * logarithmic +
    (1.0 - cloudShadowSplitLambda) * uniform
  );
}

function shadowCascadeFadeHalfWidth(near, far, splitDistance) {
  const normalizedSplit = splitDistance / far;
  return 0.25 * normalizedSplit * normalizedSplit * Math.max(far - near, 1.0);
}

function addFrustumCorner(renderer, distance, horizontal, vertical, center) {
  const frame = renderer._frame;
  const corner = renderer._shadowCorner;
  const scratch = renderer._shadowScratch0;
  Cartesian3.multiplyByScalar(frame.cameraDirection, distance, corner);
  Cartesian3.add(frame.cameraPosition, corner, corner);
  Cartesian3.multiplyByScalar(frame.cameraRight, horizontal, scratch);
  Cartesian3.add(corner, scratch, corner);
  Cartesian3.multiplyByScalar(frame.cameraUp, vertical, scratch);
  Cartesian3.add(corner, scratch, corner);
  if (frame.mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
    projectGlobeCorner(renderer, corner);
  }
  Cartesian3.add(center, corner, center);
}

function projectGlobeCorner(renderer, corner) {
  const frame = renderer._frame;
  Cartesian3.subtract(corner, frame.ellipsoidCenter, renderer._shadowScratch0);
  const centered = renderer._shadowScratch0;
  const radiiSquared = renderer._shadowRadiiSquared;
  const geodeticNormal = renderer._shadowGeodeticNormal;
  geodeticNormal.x = centered.x / radiiSquared.x;
  geodeticNormal.y = centered.y / radiiSquared.y;
  geodeticNormal.z = centered.z / radiiSquared.z;
  Cartesian3.normalize(geodeticNormal, geodeticNormal);
  const surfaceScale =
    1.0 /
    Math.sqrt(
      radiiSquared.x * geodeticNormal.x * geodeticNormal.x +
        radiiSquared.y * geodeticNormal.y * geodeticNormal.y +
        radiiSquared.z * geodeticNormal.z * geodeticNormal.z,
    );
  const ellipsoidSurface = renderer._shadowEllipsoidSurface;
  ellipsoidSurface.x = radiiSquared.x * geodeticNormal.x * surfaceScale;
  ellipsoidSurface.y = radiiSquared.y * geodeticNormal.y * surfaceScale;
  ellipsoidSurface.z = radiiSquared.z * geodeticNormal.z * surfaceScale;
  Cartesian3.subtract(centered, ellipsoidSurface, renderer._shadowScratch0);
  const height = Cartesian3.dot(renderer._shadowScratch0, geodeticNormal);
  Cartesian3.multiplyByScalar(
    geodeticNormal,
    globeCloudBottomRadius + height,
    corner,
  );
}

// Accumulate near then far in the same order for a stable texel snap.
function computeCascadeCenter(renderer, frustum, near, far, center) {
  Cartesian3.clone(Cartesian3.ZERO, center);
  for (let plane = 0; plane < 2; plane++) {
    const distance = plane === 0 ? near : far;
    const scale = renderer._perspective ? distance / frustum.near : 1.0;
    const left = frustum.left * scale;
    const right = frustum.right * scale;
    const bottom = frustum.bottom * scale;
    const top = frustum.top * scale;
    addFrustumCorner(renderer, distance, left, bottom, center);
    addFrustumCorner(renderer, distance, left, top, center);
    addFrustumCorner(renderer, distance, right, bottom, center);
    addFrustumCorner(renderer, distance, right, top, center);
  }
  Cartesian3.multiplyByScalar(center, 0.125, center);
}

function computeStableCascadeRadius(frustum, near, far, perspective) {
  const nearScale = perspective ? near / frustum.near : 1.0;
  const farScale = perspective ? far / frustum.near : 1.0;
  const centerHorizontal =
    (frustum.left + frustum.right) * (nearScale + farScale) * 0.25;
  const centerVertical =
    (frustum.bottom + frustum.top) * (nearScale + farScale) * 0.25;
  const nearHorizontal = Math.max(
    Math.abs(frustum.left * nearScale - centerHorizontal),
    Math.abs(frustum.right * nearScale - centerHorizontal),
  );
  const nearVertical = Math.max(
    Math.abs(frustum.bottom * nearScale - centerVertical),
    Math.abs(frustum.top * nearScale - centerVertical),
  );
  const farHorizontal = Math.max(
    Math.abs(frustum.left * farScale - centerHorizontal),
    Math.abs(frustum.right * farScale - centerHorizontal),
  );
  const farVertical = Math.max(
    Math.abs(frustum.bottom * farScale - centerVertical),
    Math.abs(frustum.top * farScale - centerVertical),
  );
  const distanceDelta = (far - near) * 0.5;
  const radiusSquared = Math.max(
    distanceDelta * distanceDelta +
      nearHorizontal * nearHorizontal +
      nearVertical * nearVertical,
    distanceDelta * distanceDelta +
      farHorizontal * farHorizontal +
      farVertical * farVertical,
  );
  return Math.max(Math.sqrt(radiusSquared) * cloudShadowStableRadiusScale, 1.0);
}

function buildShadowMatrix(
  right,
  up,
  rayDirection,
  center,
  halfWidth,
  halfHeight,
  halfDepth,
  result,
) {
  return Matrix4.fromRowMajorArray(
    [
      right.x / halfWidth,
      right.y / halfWidth,
      right.z / halfWidth,
      -Cartesian3.dot(right, center) / halfWidth,
      up.x / halfHeight,
      up.y / halfHeight,
      up.z / halfHeight,
      -Cartesian3.dot(up, center) / halfHeight,
      rayDirection.x / halfDepth,
      rayDirection.y / halfDepth,
      rayDirection.z / halfDepth,
      -Cartesian3.dot(rayDirection, center) / halfDepth,
      0.0,
      0.0,
      0.0,
      1.0,
    ],
    result,
  );
}

function updateGlobeShadowCascades(renderer, frameState, profile) {
  const camera = frameState.camera;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const near = Math.max(frustum.near, 0.1);
  const far = Math.max(
    near + 1.0,
    Math.min(frustum.far, cloudShadowMaximumDistance),
  );
  toLocalDirection(
    renderer._frame,
    renderer._primaryLightDirection,
    renderer._shadowSunLocal,
  );
  Cartesian3.negate(
    renderer._primaryLightDirection,
    renderer._shadowRayDirectionWorld,
  );
  const reference =
    Math.abs(renderer._shadowRayDirectionWorld.z) > 0.95
      ? Cartesian3.UNIT_X
      : Cartesian3.UNIT_Z;
  Cartesian3.cross(
    reference,
    renderer._shadowRayDirectionWorld,
    renderer._shadowLightRightWorld,
  );
  Cartesian3.normalize(
    renderer._shadowLightRightWorld,
    renderer._shadowLightRightWorld,
  );
  Cartesian3.cross(
    renderer._shadowRayDirectionWorld,
    renderer._shadowLightRightWorld,
    renderer._shadowLightUpWorld,
  );
  Cartesian3.normalize(
    renderer._shadowLightUpWorld,
    renderer._shadowLightUpWorld,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowRayDirectionWorld,
    renderer._shadowRayDirection,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowLightRightWorld,
    renderer._shadowLightRight,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowLightUpWorld,
    renderer._shadowLightUp,
  );
  renderer._shadowNear = near;
  renderer._shadowFar = far;
  renderer._shadowCascadeCount = profile.shadowCascades;

  if (renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
    const radii = renderer._frame.ellipsoidRadii;
    Cartesian3.multiplyComponents(radii, radii, renderer._shadowRadiiSquared);
  }
  let splitNear = near;
  for (let cascade = 0; cascade < profile.shadowCascades; cascade++) {
    const splitFar = practicalSplit(
      near,
      far,
      cascade + 1,
      profile.shadowCascades,
    );
    const interval = renderer._shadowIntervals[cascade];
    interval.x = splitNear;
    interval.y = splitFar;
    const producerNear = Math.max(
      near,
      splitNear - shadowCascadeFadeHalfWidth(near, far, splitNear),
    );
    const producerFar = Math.min(
      far,
      splitFar + shadowCascadeFadeHalfWidth(near, far, splitFar),
    );

    splitNear = splitFar;
    const center = renderer._shadowCenters[cascade];
    computeCascadeCenter(renderer, frustum, producerNear, producerFar, center);
    const radius = computeStableCascadeRadius(
      frustum,
      producerNear,
      producerFar,
      renderer._perspective,
    );
    const centerX = Cartesian3.dot(center, renderer._shadowLightRightWorld);
    const centerY = Cartesian3.dot(center, renderer._shadowLightUpWorld);
    const texel = (radius * 2.0) / profile.shadowResolution;
    const gridCenter = renderer._shadowGridCenters[cascade];
    gridCenter.x = Math.round(centerX / texel);
    gridCenter.y = Math.round(centerY / texel);
    const snappedX = gridCenter.x * texel;
    const snappedY = gridCenter.y * texel;
    const centerDepth = Cartesian3.dot(
      center,
      renderer._shadowRayDirectionWorld,
    );
    Cartesian3.multiplyByScalar(
      renderer._shadowLightRightWorld,
      snappedX,
      center,
    );
    Cartesian3.multiplyByScalar(
      renderer._shadowLightUpWorld,
      snappedY,
      renderer._shadowScratch0,
    );
    Cartesian3.add(center, renderer._shadowScratch0, center);
    Cartesian3.multiplyByScalar(
      renderer._shadowRayDirectionWorld,
      centerDepth,
      renderer._shadowScratch0,
    );
    Cartesian3.add(center, renderer._shadowScratch0, center);
    renderer._shadowHalfSizes[cascade].x = radius;
    renderer._shadowHalfSizes[cascade].y = radius;
    buildShadowMatrix(
      renderer._shadowLightRightWorld,
      renderer._shadowLightUpWorld,
      renderer._shadowRayDirectionWorld,
      renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
        ? center
        : Cartesian3.subtract(
            center,
            renderer._shadowOrigin,
            renderer._shadowScratch0,
          ),
      radius,
      radius,
      cloudShadowMaximumDistance,
      renderer._shadowMatrices[cascade],
    );
    Matrix4.inverse(
      renderer._shadowMatrices[cascade],
      renderer._shadowInverseMatrices[cascade],
    );
  }
}

function createShadowHistorySnapshot() {
  return {
    valid: false,
    projection: undefined,
    cameraPosition: new Cartesian3(),
    shadowOrigin: new Cartesian3(),
    cameraDirection: new Cartesian3(),
    cameraUp: new Cartesian3(),
    frustum: new Cartesian4(),
    sunDirection: new Cartesian3(),
    primaryLightScale: new Cartesian3(),
    ellipsoidCenter: new Cartesian3(),
    ellipsoidRadii: new Cartesian3(),
    cloudOffset: new Cartesian2(),
    shadowHalfSizes: new Cartesian3(),
    shadowResolution: 0,
    cloudTime: 0.0,
    quality: undefined,
    preset: undefined,
    coverage: 0.0,
    density: 0.0,
    cloudBaseHeight: 0.0,
    cloudThickness: 0.0,
    baseHeight: 0.0,
    detail: false,
  };
}

function shadowGridLatticeCompatible(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const shadow = renderer._globeShadowResources;
  return (
    snapshot.valid &&
    defined(shadow) &&
    snapshot.shadowResolution === shadow.resolution &&
    snapshot.shadowHalfSizes.x === renderer._shadowHalfSizes[0].x &&
    snapshot.shadowHalfSizes.y === renderer._shadowHalfSizes[1].x &&
    snapshot.shadowHalfSizes.z === renderer._shadowHalfSizes[2].x &&
    Cartesian3.equals(snapshot.sunDirection, renderer._primaryLightDirection)
  );
}

function shadowFrustumContinuous(previous, current) {
  return (
    Math.abs(current.x - previous.x) <=
      Math.max(Math.abs(previous.x), 1.0e-6) * 0.25 &&
    Math.abs(current.y - previous.y) <=
      Math.max(Math.abs(previous.y), 1.0e-6) * 0.25 &&
    Math.abs(current.z - previous.z) <=
      Math.max(Math.abs(previous.z), 1.0e-6) * 0.25 &&
    Math.abs(current.w - previous.w) <=
      Math.max(Math.abs(previous.w), 1.0e-6) * 0.25
  );
}

function shadowHistoryContinuous(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const frame = renderer._frame;
  const owner = renderer._owner;
  return (
    snapshot.valid &&
    snapshot.projection === frame.projection &&
    Cartesian3.distance(snapshot.cameraPosition, frame.cameraPosition) <=
      cloudHistoryMaximumTranslation &&
    shadowFrustumContinuous(snapshot.frustum, renderer._frustum) &&
    cloudHistoryAdvectionContinuous(renderer, snapshot) &&
    Cartesian3.dot(snapshot.sunDirection, renderer._primaryLightDirection) >=
      cloudHistoryMinimumSunDot &&
    Cartesian3.equals(snapshot.ellipsoidCenter, frame.ellipsoidCenter) &&
    Cartesian3.equals(snapshot.ellipsoidRadii, frame.ellipsoidRadii) &&
    snapshot.quality === owner._cloudQuality &&
    snapshot.preset === owner._cloudPreset &&
    snapshot.coverage === owner._cloudCoverage &&
    snapshot.density === owner._cloudDensity &&
    snapshot.cloudBaseHeight === owner._cloudBaseHeight &&
    snapshot.cloudThickness === owner._cloudThickness &&
    snapshot.baseHeight === frame.baseHeight &&
    snapshot.detail === cloudQualityProfiles[owner._cloudQuality].detail &&
    Cartesian3.equals(snapshot.primaryLightScale, renderer._primaryLightScale)
  );
}

function publishShadowHistorySnapshot(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const frame = renderer._frame;
  snapshot.valid = true;
  snapshot.projection = frame.projection;
  Cartesian3.clone(frame.cameraPosition, snapshot.cameraPosition);
  Cartesian3.clone(renderer._shadowOrigin, snapshot.shadowOrigin);
  Cartesian3.clone(frame.cameraDirection, snapshot.cameraDirection);
  Cartesian3.clone(frame.cameraUp, snapshot.cameraUp);
  Cartesian4.clone(renderer._frustum, snapshot.frustum);
  Cartesian3.clone(renderer._primaryLightDirection, snapshot.sunDirection);
  Cartesian3.clone(renderer._primaryLightScale, snapshot.primaryLightScale);
  Cartesian3.clone(frame.ellipsoidCenter, snapshot.ellipsoidCenter);
  Cartesian3.clone(frame.ellipsoidRadii, snapshot.ellipsoidRadii);
  Cartesian2.clone(renderer._cloudOffset, snapshot.cloudOffset);
  snapshot.shadowHalfSizes.x = renderer._shadowHalfSizes[0].x;
  snapshot.shadowHalfSizes.y = renderer._shadowHalfSizes[1].x;
  snapshot.shadowHalfSizes.z = renderer._shadowHalfSizes[2].x;
  snapshot.shadowResolution = renderer._globeShadowResources.resolution;
  const owner = renderer._owner;
  snapshot.cloudTime = owner._cloudTime;
  snapshot.quality = owner._cloudQuality;
  snapshot.preset = owner._cloudPreset;
  snapshot.coverage = owner._cloudCoverage;
  snapshot.density = owner._cloudDensity;
  snapshot.cloudBaseHeight = owner._cloudBaseHeight;
  snapshot.cloudThickness = owner._cloudThickness;
  snapshot.baseHeight = frame.baseHeight;
  snapshot.detail = cloudQualityProfiles[owner._cloudQuality].detail;
}

function rebind(renderer, vertexArray) {
  const shadow = renderer._globeShadowResources;
  if (defined(shadow)) {
    shadow.command.vertexArray = vertexArray;
    shadow.resolveCommand.vertexArray = vertexArray;
    shadow.historyValid = false;
    renderer._shadowHistorySnapshot.valid = false;
  }
}

function prepare(renderer, frameState) {
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  updateGlobeCloudShadowSupport(renderer);
  if (!globe) {
    Cartesian3.clone(renderer._frame.surfacePosition, renderer._shadowOrigin);
    renderer._shadowCloudCasterActive =
      renderer._shadowCloudCasterActive &&
      renderer._primaryLightDirection.z > 0.0 &&
      Cartesian3.maximumComponent(renderer._primaryLightScale) > 0.0;
  }
  Cartesian3.subtract(
    renderer._frame.cameraPosition,
    renderer._shadowOrigin,
    renderer._shadowCameraRelative,
  );

  let shadow;
  const profile = cloudQualityProfiles[renderer._owner._cloudQuality];
  if (
    !renderer._owner._showCloudShadows &&
    !renderer._owner._showCrepuscularRays
  ) {
    cancelShadowPreparation(renderer);
  } else if (renderer._showClouds && renderer.hasCloudResources()) {
    shadow = ensureGlobeShadowResources(
      renderer,
      frameState.context,
      profile.shadowResolution,
    );
  }
  if (defined(shadow)) {
    updateGlobeShadowCascades(renderer, frameState, profile);
    shadow.historyValid = shadowHistoryContinuous(renderer);
    Cartesian3.subtract(
      renderer._shadowOrigin,
      renderer._shadowHistorySnapshot.shadowOrigin,
      renderer._shadowOriginDelta,
    );
    shadow.historyWriteIndex = 1 - shadow.historyReadIndex;
    shadow.outputFramebuffer =
      shadow.historyWriteIndex === 0
        ? shadow.historyFramebuffer0
        : shadow.historyFramebuffer1;
    if (!shadow.historyValid) {
      Cartesian3.clone(Cartesian3.ZERO, renderer._shadowOriginDelta);
      for (let cascade = 0; cascade < 3; cascade++) {
        Matrix4.clone(
          renderer._shadowMatrices[cascade],
          renderer._shadowPreviousMatrices[cascade],
        );
      }
    }
  } else {
    renderer._shadowCascadeCount = 0;
    renderer._shadowHistorySnapshot.valid = false;
  }

  return shadow;
}

function execute(renderer, frameState, passState) {
  const record =
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? frameState._sceneGISGlobeLighting
      : frameState._sceneGISPlanarLighting;
  // A lighting update selects the output atlas before it publishes the
  // receiver uniforms. A second render of that record must reuse its atlas:
  // after resolve the output is also the history sampler.
  const shadow = renderer._globeShadowResources;
  if (
    defined(record) &&
    record === renderer._globeLightingRecord &&
    (record.showCloudShadows || record.showCrepuscularRays) &&
    shadow.historyReadIndex !== shadow.historyWriteIndex
  ) {
    shadow.clearCommand.framebuffer = shadow.currentFramebuffer.framebuffer;
    shadow.clearCommand.execute(frameState.context, passState);
    shadow.command.framebuffer = shadow.currentFramebuffer.framebuffer;
    if (!defined(renderer._shadowPassState)) {
      renderer._shadowPassState = new PassState(frameState.context);
      renderer._shadowPassState.viewport = new BoundingRectangle();
    }
    const viewport = renderer._shadowPassState.viewport;
    for (let cascade = 0; cascade < renderer._shadowCascadeCount; cascade++) {
      renderer._shadowCascadeIndex = cascade;
      viewport.x = (cascade % 2) * shadow.resolution;
      viewport.y = Math.floor(cascade / 2) * shadow.resolution;
      viewport.width = shadow.resolution;
      viewport.height = shadow.resolution;
      shadow.command.execute(frameState.context, renderer._shadowPassState);
    }
    viewport.x = 0;
    viewport.y = 0;
    viewport.width = shadow.resolution * 2;
    viewport.height = shadow.resolution * 2;
    shadow.resolveCommand.framebuffer = shadow.outputFramebuffer.framebuffer;
    shadow.resolveCommand.execute(
      frameState.context,
      renderer._shadowPassState,
    );
    shadow.historyReadIndex = shadow.historyWriteIndex;
    shadow.historyValid = true;
    for (let cascade = 0; cascade < 3; cascade++) {
      Matrix4.clone(
        renderer._shadowMatrices[cascade],
        renderer._shadowPreviousMatrices[cascade],
      );
    }
    publishShadowHistorySnapshot(renderer);
  }
}

/**
 * Owns shadow cascades, atlas selection and history for both worlds.
 * @private
 */
const SceneGISEnvironmentCloudShadows = {
  initialize,
  prepare,
  execute,
  rebind,
  cancelShadowPreparation,
  release,
  shadowGridLatticeCompatible,
  cloudShadowMaximumDistance,
};
export default SceneGISEnvironmentCloudShadows;
