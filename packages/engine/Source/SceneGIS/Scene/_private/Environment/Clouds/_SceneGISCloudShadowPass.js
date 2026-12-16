import BoundingRectangle from "../../../../../Core/BoundingRectangle.js";
import Cartesian2 from "../../../../../Core/Cartesian2.js";
import Cartesian3 from "../../../../../Core/Cartesian3.js";
import Cartesian4 from "../../../../../Core/Cartesian4.js";
import Color from "../../../../../Core/Color.js";
import defined from "../../../../../Core/defined.js";
import Matrix4 from "../../../../../Core/Matrix4.js";
import ClearCommand from "../../../../../Renderer/ClearCommand.js";
import PassState from "../../../../../Renderer/PassState.js";
import cloudShadowFragmentSource from "../../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowFS.js";
import cloudShadowResolveFragmentSource from "../../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowResolveFS.js";
import SceneGISAtmosphereReferenceFrame from "../Atmosphere/_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "../_SceneGISEnvironmentScreenPass.js";
import {
  planarCloudMaterialOrigin,
  cloudQualityProfiles,
  cloudHistoryMaximumTranslation,
  cloudHistoryMinimumSunDot,
  cloudHistoryAdvectionContinuous,
} from "./_SceneGISVolumetricCloudPass.js";
import {
  acquireProgram,
  releasePrograms,
  preparePrograms,
} from "../_SceneGISEnvironmentRenderResources.js";

const { linearSampler, createPostProgram, createCommand, destroyResource } =
  ScreenPass;

const cloudShadowMaximumDistance = 200000.0;
const cloudShadowSplitLambda = 0.5;
const cloudShadowStableRadiusScale = 1.05;
const globeCloudBottomRadius = 6360000.0;
const cloudShadowLayerProfiles = Object.freeze({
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

// Accumulate near then far in the same order for a stable texel snap.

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

/** Owns cascaded cloud shadows, atlas references and reprojection history. @private */
class SceneGISCloudShadowPass {
  constructor(renderer) {
    this._renderer = renderer;

    this._materialOrigin = new Cartesian2();
    this._origin = new Cartesian3();
    this._originDelta = new Cartesian3();
    this._cameraRelative = new Cartesian3();
    this._atlas = undefined;
    this._pendingPrograms = undefined;
    this._cascadeIndex = 0;
    this._cascadeCount = 0;
    this._near = 0.1;
    this._far = cloudShadowMaximumDistance;
    this._matrices = [new Matrix4(), new Matrix4(), new Matrix4()];
    this._previousMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
    this._inverseMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
    this._intervals = [new Cartesian2(), new Cartesian2(), new Cartesian2()];
    this._cloudSupport = new Cartesian2();
    this._cloudCasterActive = false;
    this._centers = [new Cartesian3(), new Cartesian3(), new Cartesian3()];
    this._halfSizes = [new Cartesian2(), new Cartesian2(), new Cartesian2()];
    this._gridCenters = [new Cartesian2(), new Cartesian2(), new Cartesian2()];
    this._sunLocal = new Cartesian3();
    this._rayDirectionWorld = new Cartesian3();
    this._lightRightWorld = new Cartesian3();
    this._lightUpWorld = new Cartesian3();
    this._rayDirection = new Cartesian3();
    this._lightRight = new Cartesian3();
    this._lightUp = new Cartesian3();

    this._corner = new Cartesian3();
    this._scratch0 = new Cartesian3();
    this._radiiSquared = new Cartesian3();
    this._geodeticNormal = new Cartesian3();
    this._ellipsoidSurface = new Cartesian3();
    this._passState = undefined;
    this._historySnapshot = createShadowHistorySnapshot();
  }

  get ready() {
    return defined(this._atlas);
  }

  createUniformMap() {
    const renderer = this._renderer;
    return {
      u_planarShadowMaterialOrigin: () =>
        planarCloudMaterialOrigin(this._origin, this._materialOrigin),
      // Preserve the accepted Beer atlas phase independently of view reconstruction.
      u_cloudShadowStbnSlice: () => {
        const phase =
          renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
            ? renderer._scene.frameState.frameNumber
            : Math.floor(renderer._owner._cloudTime * 60.0);
        const slice = ((phase % 64) + 64) % 64;
        return (slice + 0.5) / 64.0;
      },
      u_sceneGISCloudShadowAtlas: () =>
        this._atlas?.outputFramebuffer?.getColorTexture(0) ??
        renderer._resources?.transmittanceTexture,
      u_sceneGISCloudShadowCurrentTexture: () =>
        this._atlas?.currentFramebuffer.getColorTexture(0) ??
        renderer._resources?.transmittanceTexture,
      u_sceneGISCloudShadowDepthVelocityTexture: () =>
        this._atlas?.currentFramebuffer.getColorTexture(1) ??
        renderer._resources?.transmittanceTexture,
      u_sceneGISCloudShadowHistoryTexture: () => {
        const shadow = this._atlas;
        if (!defined(shadow)) {
          return renderer._resources?.transmittanceTexture;
        }
        return (
          shadow.historyReadIndex === 0
            ? shadow.historyFramebuffer0
            : shadow.historyFramebuffer1
        ).getColorTexture(0);
      },
      u_sceneGISCloudShadowResolution: () => this._atlas?.resolution ?? 1,
      u_sceneGISCloudShadowHistoryValid: () =>
        this._atlas?.historyValid ?? false,
      u_sceneGISCloudShadowGridLatticeCompatible: () =>
        this._gridLatticeCompatible(),
      u_sceneGISCloudShadowMatrices: () => this._matrices,
      u_sceneGISCloudShadowPreviousMatrices: () => this._previousMatrices,
      u_sceneGISCloudShadowPreviousCloudOffset: () =>
        this._historySnapshot.valid
          ? this._historySnapshot.cloudOffset
          : renderer._cloudOffset,
      u_sceneGISCloudShadowInverseMatrices: () => this._inverseMatrices,
      u_sceneGISCloudShadowIntervals: () => this._intervals,
      u_sceneGISCloudShadowCascadeCount: () => this._cascadeCount,
      u_sceneGISShowCloudShadows: () =>
        renderer._showClouds &&
        renderer.hasCloudResources() &&
        renderer._owner._showCloudShadows &&
        this._cloudCasterActive,
      u_sceneGISShowCrepuscularRays: () =>
        renderer._showClouds &&
        renderer.hasCloudResources() &&
        renderer._owner._showCrepuscularRays &&
        this._cloudCasterActive,
      u_sceneGISShadowSurfacePosition: () => renderer._frame.surfacePosition,
      u_sceneGISShadowEast: () => renderer._frame.east,
      u_sceneGISShadowNorth: () => renderer._frame.north,
      u_sceneGISShadowVertical: () => renderer._frame.vertical,
      u_sceneGISShadowSunDirection: () => renderer._primaryLightDirection,
      u_sceneGISPrimaryLightScale: () => renderer._primaryLightScale,
      u_sceneGISShadowCameraPosition: () => renderer._frame.cameraPosition,
      u_sceneGISCloudShadowCameraRelativePosition: () => this._cameraRelative,
      u_sceneGISShadowCloudTop: () => this._cloudSupport.y,
      u_sceneGISShadowOrigin: () => this._origin,
      u_sceneGISShadowOriginDelta: () => this._originDelta,
      u_sceneGISShadowCascadeIndex: () => this._cascadeIndex,
      u_sceneGISShadowRayCenter: () => this._centers[this._cascadeIndex],
      u_sceneGISShadowRayRight: () => this._lightRightWorld,
      u_sceneGISShadowRayUp: () => this._lightUpWorld,
      u_sceneGISShadowRayDirection: () => this._rayDirectionWorld,
      u_sceneGISShadowHalfSize: () => this._halfSizes[this._cascadeIndex],
      u_sceneGISShadowHalfSizes: () => this._halfSizes,
      u_sceneGISShadowGridCenter: () => this._gridCenters[this._cascadeIndex],
      u_sceneGISShadowGridCenters: () => this._gridCenters,
      u_sceneGISShadowRayOffset: () => cloudShadowMaximumDistance,
      u_sceneGISShadowFootprint: () => {
        const halfSize = this._halfSizes[this._cascadeIndex];
        const resolution = this._atlas?.resolution ?? 1;
        return (Math.max(halfSize.x, halfSize.y) * 2.0) / resolution;
      },
      u_sceneGISShadowSteps: () =>
        cloudQualityProfiles[renderer._owner._cloudQuality].shadowSteps,
    };
  }

  _updateCloudSupport() {
    const renderer = this._renderer;
    const cloudBaseHeight =
      renderer._frame.baseHeight + renderer._owner._cloudBaseHeight;
    const layers = cloudShadowLayerProfiles[renderer._owner._cloudPreset];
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
    this._cloudSupport.x = layers.length > 0 ? bottom : cloudBaseHeight;
    this._cloudSupport.y = layers.length > 0 ? top : cloudBaseHeight;
    this._cloudCasterActive = layers.length > 0;
  }

  cancelPreparation() {
    releasePrograms(this._pendingPrograms);
    this._pendingPrograms = undefined;
  }

  release() {
    this._cascadeCount = 0;
    this._historySnapshot.valid = false;
    this.cancelPreparation();
    destroyAtlas(this._atlas);
    this._atlas = undefined;
  }

  _createAtlas(context, resolution, programs) {
    const renderer = this._renderer;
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

  _ensureAtlas(context, resolution) {
    const renderer = this._renderer;
    const current = this._atlas;
    if (defined(current) && current.resolution === resolution) {
      return current;
    }
    let programs = this._pendingPrograms;
    try {
      if (!defined(programs)) {
        programs = {};
        this._pendingPrograms = programs;
        programs.program = acquireProgram(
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

      if (!preparePrograms(programs)) {
        renderer._scene.requestRender();
        return undefined;
      }
    } catch (error) {
      this.cancelPreparation();
      throw error;
    }
    this._pendingPrograms = undefined;
    const candidate = this._createAtlas(context, resolution, programs);
    this._atlas = candidate;

    destroyAtlas(current);
    renderer.invalidateCloudHistory("cloud-shadow-atlas");
    return candidate;
  }

  _addFrustumCorner(distance, horizontal, vertical, center) {
    const renderer = this._renderer;
    const frame = renderer._frame;
    const corner = this._corner;
    const scratch = this._scratch0;
    Cartesian3.multiplyByScalar(frame.cameraDirection, distance, corner);
    Cartesian3.add(frame.cameraPosition, corner, corner);
    Cartesian3.multiplyByScalar(frame.cameraRight, horizontal, scratch);
    Cartesian3.add(corner, scratch, corner);
    Cartesian3.multiplyByScalar(frame.cameraUp, vertical, scratch);
    Cartesian3.add(corner, scratch, corner);
    if (frame.mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
      this._projectGlobeCorner(corner);
    }
    Cartesian3.add(center, corner, center);
  }

  _projectGlobeCorner(corner) {
    const renderer = this._renderer;
    const frame = renderer._frame;
    Cartesian3.subtract(corner, frame.ellipsoidCenter, this._scratch0);
    const centered = this._scratch0;
    const radiiSquared = this._radiiSquared;
    const geodeticNormal = this._geodeticNormal;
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
    const ellipsoidSurface = this._ellipsoidSurface;
    ellipsoidSurface.x = radiiSquared.x * geodeticNormal.x * surfaceScale;
    ellipsoidSurface.y = radiiSquared.y * geodeticNormal.y * surfaceScale;
    ellipsoidSurface.z = radiiSquared.z * geodeticNormal.z * surfaceScale;
    Cartesian3.subtract(centered, ellipsoidSurface, this._scratch0);
    const height = Cartesian3.dot(this._scratch0, geodeticNormal);
    Cartesian3.multiplyByScalar(
      geodeticNormal,
      globeCloudBottomRadius + height,
      corner,
    );
  }

  _computeCascadeCenter(frustum, near, far, center) {
    const renderer = this._renderer;
    Cartesian3.clone(Cartesian3.ZERO, center);
    for (let plane = 0; plane < 2; plane++) {
      const distance = plane === 0 ? near : far;
      const scale = renderer._perspective ? distance / frustum.near : 1.0;
      const left = frustum.left * scale;
      const right = frustum.right * scale;
      const bottom = frustum.bottom * scale;
      const top = frustum.top * scale;
      this._addFrustumCorner(distance, left, bottom, center);
      this._addFrustumCorner(distance, left, top, center);
      this._addFrustumCorner(distance, right, bottom, center);
      this._addFrustumCorner(distance, right, top, center);
    }
    Cartesian3.multiplyByScalar(center, 0.125, center);
  }

  _updateCascades(frameState, profile) {
    const renderer = this._renderer;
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
      this._sunLocal,
    );
    Cartesian3.negate(renderer._primaryLightDirection, this._rayDirectionWorld);
    const reference =
      Math.abs(this._rayDirectionWorld.z) > 0.95
        ? Cartesian3.UNIT_X
        : Cartesian3.UNIT_Z;
    Cartesian3.cross(reference, this._rayDirectionWorld, this._lightRightWorld);
    Cartesian3.normalize(this._lightRightWorld, this._lightRightWorld);
    Cartesian3.cross(
      this._rayDirectionWorld,
      this._lightRightWorld,
      this._lightUpWorld,
    );
    Cartesian3.normalize(this._lightUpWorld, this._lightUpWorld);
    toLocalDirection(
      renderer._frame,
      this._rayDirectionWorld,
      this._rayDirection,
    );
    toLocalDirection(renderer._frame, this._lightRightWorld, this._lightRight);
    toLocalDirection(renderer._frame, this._lightUpWorld, this._lightUp);
    this._near = near;
    this._far = far;
    this._cascadeCount = profile.shadowCascades;

    if (renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
      const radii = renderer._frame.ellipsoidRadii;
      Cartesian3.multiplyComponents(radii, radii, this._radiiSquared);
    }
    let splitNear = near;
    for (let cascade = 0; cascade < profile.shadowCascades; cascade++) {
      const splitFar = practicalSplit(
        near,
        far,
        cascade + 1,
        profile.shadowCascades,
      );
      const interval = this._intervals[cascade];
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
      const center = this._centers[cascade];
      this._computeCascadeCenter(frustum, producerNear, producerFar, center);
      const radius = computeStableCascadeRadius(
        frustum,
        producerNear,
        producerFar,
        renderer._perspective,
      );
      const centerX = Cartesian3.dot(center, this._lightRightWorld);
      const centerY = Cartesian3.dot(center, this._lightUpWorld);
      const texel = (radius * 2.0) / profile.shadowResolution;
      const gridCenter = this._gridCenters[cascade];
      gridCenter.x = Math.round(centerX / texel);
      gridCenter.y = Math.round(centerY / texel);
      const snappedX = gridCenter.x * texel;
      const snappedY = gridCenter.y * texel;
      const centerDepth = Cartesian3.dot(center, this._rayDirectionWorld);
      Cartesian3.multiplyByScalar(this._lightRightWorld, snappedX, center);
      Cartesian3.multiplyByScalar(this._lightUpWorld, snappedY, this._scratch0);
      Cartesian3.add(center, this._scratch0, center);
      Cartesian3.multiplyByScalar(
        this._rayDirectionWorld,
        centerDepth,
        this._scratch0,
      );
      Cartesian3.add(center, this._scratch0, center);
      this._halfSizes[cascade].x = radius;
      this._halfSizes[cascade].y = radius;
      buildShadowMatrix(
        this._lightRightWorld,
        this._lightUpWorld,
        this._rayDirectionWorld,
        renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
          ? center
          : Cartesian3.subtract(center, this._origin, this._scratch0),
        radius,
        radius,
        cloudShadowMaximumDistance,
        this._matrices[cascade],
      );
      Matrix4.inverse(this._matrices[cascade], this._inverseMatrices[cascade]);
    }
  }

  _gridLatticeCompatible() {
    const renderer = this._renderer;
    const snapshot = this._historySnapshot;
    const shadow = this._atlas;
    return (
      snapshot.valid &&
      defined(shadow) &&
      snapshot.shadowResolution === shadow.resolution &&
      snapshot.shadowHalfSizes.x === this._halfSizes[0].x &&
      snapshot.shadowHalfSizes.y === this._halfSizes[1].x &&
      snapshot.shadowHalfSizes.z === this._halfSizes[2].x &&
      Cartesian3.equals(snapshot.sunDirection, renderer._primaryLightDirection)
    );
  }

  _historyContinuous() {
    const renderer = this._renderer;
    const snapshot = this._historySnapshot;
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

  _commitHistory() {
    const renderer = this._renderer;
    const snapshot = this._historySnapshot;
    const frame = renderer._frame;
    snapshot.valid = true;
    snapshot.projection = frame.projection;
    Cartesian3.clone(frame.cameraPosition, snapshot.cameraPosition);
    Cartesian3.clone(this._origin, snapshot.shadowOrigin);
    Cartesian3.clone(frame.cameraDirection, snapshot.cameraDirection);
    Cartesian3.clone(frame.cameraUp, snapshot.cameraUp);
    Cartesian4.clone(renderer._frustum, snapshot.frustum);
    Cartesian3.clone(renderer._primaryLightDirection, snapshot.sunDirection);
    Cartesian3.clone(renderer._primaryLightScale, snapshot.primaryLightScale);
    Cartesian3.clone(frame.ellipsoidCenter, snapshot.ellipsoidCenter);
    Cartesian3.clone(frame.ellipsoidRadii, snapshot.ellipsoidRadii);
    Cartesian2.clone(renderer._cloudOffset, snapshot.cloudOffset);
    snapshot.shadowHalfSizes.x = this._halfSizes[0].x;
    snapshot.shadowHalfSizes.y = this._halfSizes[1].x;
    snapshot.shadowHalfSizes.z = this._halfSizes[2].x;
    snapshot.shadowResolution = this._atlas.resolution;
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

  rebind(vertexArray) {
    const shadow = this._atlas;
    if (defined(shadow)) {
      shadow.command.vertexArray = vertexArray;
      shadow.resolveCommand.vertexArray = vertexArray;
      shadow.historyValid = false;
      this._historySnapshot.valid = false;
    }
  }

  prepare(frameState, record) {
    const renderer = this._renderer;
    const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
    this._updateCloudSupport();
    if (!globe) {
      Cartesian3.clone(renderer._frame.surfacePosition, this._origin);
      this._cloudCasterActive =
        this._cloudCasterActive &&
        renderer._primaryLightDirection.z > 0.0 &&
        Cartesian3.maximumComponent(renderer._primaryLightScale) > 0.0;
    }
    Cartesian3.subtract(
      renderer._frame.cameraPosition,
      this._origin,
      this._cameraRelative,
    );

    let shadow;
    const profile = cloudQualityProfiles[renderer._owner._cloudQuality];
    if (
      !renderer._owner._showCloudShadows &&
      !renderer._owner._showCrepuscularRays
    ) {
      this.cancelPreparation();
    } else if (renderer._showClouds && renderer.hasCloudResources()) {
      shadow = this._ensureAtlas(frameState.context, profile.shadowResolution);
    }
    if (defined(shadow)) {
      this._updateCascades(frameState, profile);
      shadow.historyValid = this._historyContinuous();
      Cartesian3.subtract(
        this._origin,
        this._historySnapshot.shadowOrigin,
        this._originDelta,
      );
      shadow.historyWriteIndex = 1 - shadow.historyReadIndex;
      shadow.outputFramebuffer =
        shadow.historyWriteIndex === 0
          ? shadow.historyFramebuffer0
          : shadow.historyFramebuffer1;
      if (!shadow.historyValid) {
        Cartesian3.clone(Cartesian3.ZERO, this._originDelta);
        for (let cascade = 0; cascade < 3; cascade++) {
          Matrix4.clone(
            this._matrices[cascade],
            this._previousMatrices[cascade],
          );
        }
      }
    } else {
      this._cascadeCount = 0;
      this._historySnapshot.valid = false;
    }

    const activeCaster = defined(shadow) && this._cloudCasterActive;
    record.atlasTexture =
      shadow?.outputFramebuffer.getColorTexture(0) ??
      frameState.context.defaultTexture;
    record.matrices = this._matrices;
    record.inverseMatrices = this._inverseMatrices;
    record.intervals = this._intervals;
    record.cascadeCount = this._cascadeCount;
    record.near = this._near;
    record.far = this._far;
    record.cloudTop = this._cloudSupport.y;
    record.cameraRelativePosition = this._cameraRelative;
    record.shadowOrigin = this._origin;
    record.showCloudShadows = activeCaster && renderer._owner._showCloudShadows;
    record.showCrepuscularRays =
      activeCaster && renderer._owner._showCrepuscularRays;
  }

  execute(frameState, passState) {
    const renderer = this._renderer;
    const record =
      renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
        ? frameState._sceneGISGlobeLighting
        : frameState._sceneGISPlanarLighting;
    // A lighting update selects the output atlas before it publishes the
    // receiver uniforms. A second render of that record must reuse its atlas:
    // after resolve the output is also the history sampler.
    const shadow = this._atlas;
    if (
      defined(record) &&
      record === renderer._globeLightingRecord &&
      (record.showCloudShadows || record.showCrepuscularRays) &&
      shadow.historyReadIndex !== shadow.historyWriteIndex
    ) {
      shadow.clearCommand.framebuffer = shadow.currentFramebuffer.framebuffer;
      shadow.clearCommand.execute(frameState.context, passState);
      shadow.command.framebuffer = shadow.currentFramebuffer.framebuffer;
      if (!defined(this._passState)) {
        this._passState = new PassState(frameState.context);
        this._passState.viewport = new BoundingRectangle();
      }
      const viewport = this._passState.viewport;
      for (let cascade = 0; cascade < this._cascadeCount; cascade++) {
        this._cascadeIndex = cascade;
        viewport.x = (cascade % 2) * shadow.resolution;
        viewport.y = Math.floor(cascade / 2) * shadow.resolution;
        viewport.width = shadow.resolution;
        viewport.height = shadow.resolution;
        shadow.command.execute(frameState.context, this._passState);
      }
      viewport.x = 0;
      viewport.y = 0;
      viewport.width = shadow.resolution * 2;
      viewport.height = shadow.resolution * 2;
      shadow.resolveCommand.framebuffer = shadow.outputFramebuffer.framebuffer;
      shadow.resolveCommand.execute(frameState.context, this._passState);
      shadow.historyReadIndex = shadow.historyWriteIndex;
      shadow.historyValid = true;
      for (let cascade = 0; cascade < 3; cascade++) {
        Matrix4.clone(this._matrices[cascade], this._previousMatrices[cascade]);
      }
      this._commitHistory();
    }
  }
}

export default SceneGISCloudShadowPass;
