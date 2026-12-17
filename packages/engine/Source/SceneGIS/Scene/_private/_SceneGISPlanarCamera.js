import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import CesiumMath from "../../../Core/Math.js";
import Matrix4 from "../../../Core/Matrix4.js";
import OrthographicFrustum from "../../../Core/OrthographicFrustum.js";
import OrthographicOffCenterFrustum from "../../../Core/OrthographicOffCenterFrustum.js";
import Ray from "../../../Core/Ray.js";
import Rectangle from "../../../Core/Rectangle.js";
import SceneMode from "../../../Scene/SceneMode.js";
import SceneGISPlanarWorld from "../SceneGISPlanarWorld.js";
import CameraProjection from "./_SceneGISPlanarCameraProjection.js";

const {
  finiteCartesian3,
  validateBounds,
  robustNormalize,
  isFrustumType,
  getFrustumInfo,
  getWorldPose,
  validateCameraAxes,
  getWindowRay,
  intersectPlane,
} = CameraProjection;

const scratchRight = new Cartesian3();
const scratchUp = new Cartesian3();
const scratchLocalPosition = new Cartesian3();
const scratchLocalDirection = new Cartesian3();
const scratchLocalUp = new Cartesian3();
const scratchLocalRight = new Cartesian3();
const scratchExpectedDirection = new Cartesian3();
const scratchExpectedUp = new Cartesian3();
const scratchExpectedRight = new Cartesian3();
const scratchInverseTransform = new Matrix4();
const scratchCandidatePosition = new Cartesian3();
const scratchCandidateDirection = new Cartesian3();
const scratchCandidateUp = new Cartesian3();
const scratchCandidateRight = new Cartesian3();
const scratchProjection = new Cartesian3();
const scratchOffset = new Cartesian3();
const scratchTranslation = new Matrix4();
const scratchHeadingPitchRoll = {
  heading: 0.0,
  pitch: 0.0,
  roll: 0.0,
  valid: false,
};
const scratchBoundingSphereState = {
  position: new Cartesian3(),
  direction: new Cartesian3(),
  up: new Cartesian3(),
  right: new Cartesian3(),
};
const scratchWorldPose = {
  position: new Cartesian3(),
  direction: new Cartesian3(),
  up: new Cartesian3(),
  right: new Cartesian3(),
};

function validatePlanarCamera(camera, frustumInfo = scratchFrustumInfo) {
  const scene = camera?._scene;
  const world = scene?.world;
  if (!(world instanceof SceneGISPlanarWorld)) {
    throw new DeveloperError(
      "The Camera must belong to a Scene with a SceneGISPlanarWorld.",
    );
  }
  if (world.isDestroyed()) {
    throw new DeveloperError("The SceneGISPlanarWorld has been destroyed.");
  }
  if (scene.mode !== SceneMode.SCENE3D) {
    throw new DeveloperError(
      "Planar Camera view APIs require SceneMode.SCENE3D.",
    );
  }
  getFrustumInfo(camera.frustum, frustumInfo);
  return world;
}

const scratchFrustumInfo = {};
const scratchPreviousFrustumInfo = {};
const scratchCenterWindow = { x: 0, y: 0 };
const scratchCenterRay = new Ray();
const scratchSurfaceIntersection = new Cartesian3();

function isPlanarCamera(camera) {
  return camera?._scene?.world instanceof SceneGISPlanarWorld;
}

function throwIfGlobeOnly(camera, methodName) {
  const scene = camera?._scene;
  const world = scene?.world;
  if (
    defined(world) &&
    !defined(scene.globe) &&
    typeof world.isDestroyed === "function" &&
    !world.isDestroyed()
  ) {
    throw new DeveloperError(
      `Camera.${methodName} is not supported with a non-Globe world. Use fixed-axis Cartesian Camera APIs instead.`,
    );
  }
}

/**
 * Writes a finite world-space camera pose through the current Camera transform.
 *
 * @param {Camera} camera The camera.
 * @param {Cartesian3} position The world position.
 * @param {Cartesian3} direction The world direction.
 * @param {Cartesian3} up The world up vector.
 * @private
 */
function validateWorldPose(camera, position, direction, up, transform) {
  computeLocalPose(
    transform ?? camera.transform ?? Matrix4.IDENTITY,
    position,
    direction,
    up,
    scratchLocalPose,
  );
}

function computeLocalPose(transform, position, direction, up, result) {
  if (!finiteCartesian3(position) || !finiteCartesian3(direction)) {
    throw new DeveloperError("The planar camera pose must be finite.");
  }
  robustNormalize(direction, scratchCandidateDirection);
  if (!finiteCartesian3(up)) {
    throw new DeveloperError("The planar camera up vector must be finite.");
  }
  const projection = Cartesian3.dot(up, scratchCandidateDirection);
  Cartesian3.multiplyByScalar(
    scratchCandidateDirection,
    projection,
    scratchProjection,
  );
  Cartesian3.subtract(up, scratchProjection, scratchCandidateUp);
  robustNormalize(scratchCandidateUp, scratchCandidateUp);
  Cartesian3.cross(
    scratchCandidateDirection,
    scratchCandidateUp,
    scratchCandidateRight,
  );
  robustNormalize(scratchCandidateRight, scratchCandidateRight);
  Cartesian3.cross(
    scratchCandidateRight,
    scratchCandidateDirection,
    scratchCandidateUp,
  );
  robustNormalize(scratchCandidateUp, scratchCandidateUp);

  const inverse = Matrix4.inverseTransformation(
    transform,
    scratchInverseTransform,
  );
  Matrix4.multiplyByPoint(inverse, position, result.position);
  Matrix4.multiplyByPointAsVector(
    inverse,
    scratchCandidateDirection,
    result.direction,
  );
  Matrix4.multiplyByPointAsVector(inverse, scratchCandidateUp, result.up);
  Matrix4.multiplyByPointAsVector(inverse, scratchCandidateRight, result.right);
  if (
    !finiteCartesian3(result.position) ||
    !finiteCartesian3(result.direction) ||
    !finiteCartesian3(result.up) ||
    !finiteCartesian3(result.right)
  ) {
    throw new DeveloperError("The planar camera pose is not representable.");
  }
  robustNormalize(result.direction, result.direction);
  robustNormalize(result.up, result.up);
  robustNormalize(result.right, result.right);
  return result;
}

const scratchLocalPose = {
  position: scratchLocalPosition,
  direction: scratchLocalDirection,
  up: scratchLocalUp,
  right: scratchLocalRight,
};

function setWorldPose(camera, position, direction, up, transform) {
  transform = transform ?? camera.transform ?? Matrix4.IDENTITY;
  computeLocalPose(transform, position, direction, up, scratchLocalPose);
  if (!Matrix4.equals(camera.transform, transform)) {
    camera._setTransform(transform);
  }
  Cartesian3.clone(scratchLocalPose.position, camera.position);
  Cartesian3.clone(scratchLocalPose.direction, camera.direction);
  Cartesian3.clone(scratchLocalPose.up, camera.up);
  Cartesian3.clone(scratchLocalPose.right, camera.right);
}

function getExtentCenter(extent, result) {
  result = result ?? new Cartesian3();
  result.x = extent.minimumX + (extent.maximumX - extent.minimumX) * 0.5;
  result.y = extent.minimumY + (extent.maximumY - extent.minimumY) * 0.5;
  result.z = 0.0;
  return result;
}

function computeHomeState(camera, element, extent, padding, result) {
  result = result ?? {
    info: {},
    target: new Cartesian3(),
    position: new Cartesian3(),
  };
  validatePlanarCamera(camera, result.info);
  if (
    !defined(element) ||
    !Number.isFinite(element.clientWidth) ||
    !Number.isFinite(element.clientHeight) ||
    element.clientWidth <= 0.0 ||
    element.clientHeight <= 0.0
  ) {
    throw new DeveloperError(
      "The planar home viewport must have a positive finite size.",
    );
  }
  if (!Number.isFinite(padding) || padding < 1.0) {
    throw new DeveloperError(
      "The planar home padding must be finite and at least 1.0.",
    );
  }
  const info = result.info;
  const target = getExtentCenter(extent, result.target);
  const halfWidth = extent.width * padding * 0.5;
  const halfHeight = extent.height * padding * 0.5;
  if (
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(halfHeight) ||
    halfWidth <= 0.0 ||
    halfHeight <= 0.0
  ) {
    throw new DeveloperError("The padded planar extent is not representable.");
  }

  let distance;
  let orthographicScale;
  if (info.perspective) {
    distance = Math.max(
      halfWidth / (info.horizontalSlopeSpan * 0.5),
      halfHeight / (info.verticalSlopeSpan * 0.5),
      info.near * (1.0 + CesiumMath.EPSILON8),
    );
  } else {
    orthographicScale = Math.max(
      (halfWidth * 2.0) / info.horizontalSpan,
      (halfHeight * 2.0) / info.verticalSpan,
    );
    distance = info.near + (info.far - info.near) * 0.5;
  }
  if (
    !Number.isFinite(distance) ||
    !Number.isFinite(orthographicScale ?? 1.0) ||
    distance <= info.near ||
    distance >= info.far
  ) {
    throw new DeveloperError(
      "The camera near/far range cannot contain the planar home view.",
    );
  }
  const scale = orthographicScale ?? 1.0;
  result.position.x =
    target.x -
    (info.perspective ? distance * info.centerSlopeX : info.centerX * scale);
  result.position.y =
    target.y -
    (info.perspective ? distance * info.centerSlopeY : info.centerY * scale);
  result.position.z = distance;
  if (!finiteCartesian3(result.position)) {
    throw new DeveloperError(
      "The planar home camera position is not representable.",
    );
  }
  result.heading = 0.0;
  result.pitch = -CesiumMath.PI_OVER_TWO;
  result.roll = 0.0;
  result.orthographicScale = orthographicScale;
  result.maximumRange = info.perspective
    ? distance * Math.hypot(info.centerSlopeX, info.centerSlopeY, 1.0)
    : info.verticalSpan * orthographicScale;
  return result;
}

function clampTarget(extent, target, result) {
  result = result ?? new Cartesian3();
  result.x = CesiumMath.clamp(target.x, extent.minimumX, extent.maximumX);
  result.y = CesiumMath.clamp(target.y, extent.minimumY, extent.maximumY);
  result.z = 0.0;
  return result;
}

function getAxes(heading, pitch, direction, up, right, roll) {
  roll = roll ?? 0.0;
  if (
    !Number.isFinite(heading) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(roll)
  ) {
    throw new DeveloperError(
      "The planar camera heading, pitch, and roll must be finite.",
    );
  }
  const cosinePitch = Math.cos(pitch);
  direction.x = Math.sin(heading) * cosinePitch;
  direction.y = Math.cos(heading) * cosinePitch;
  direction.z = Math.sin(pitch);
  Cartesian3.normalize(direction, direction);
  Cartesian3.cross(direction, Cartesian3.UNIT_Z, right);
  if (Cartesian3.magnitudeSquared(right) === 0.0) {
    right.x = Math.cos(heading);
    right.y = -Math.sin(heading);
    right.z = 0.0;
  } else {
    Cartesian3.normalize(right, right);
  }
  Cartesian3.cross(right, direction, up);
  Cartesian3.normalize(up, up);
  if (roll !== 0.0) {
    const cosineRoll = Math.cos(roll);
    const sineRoll = Math.sin(roll);
    Cartesian3.clone(up, scratchExpectedUp);
    Cartesian3.clone(right, scratchExpectedRight);
    Cartesian3.multiplyByScalar(up, cosineRoll, up);
    Cartesian3.multiplyByScalar(
      scratchExpectedRight,
      sineRoll,
      scratchProjection,
    );
    Cartesian3.add(up, scratchProjection, up);
    Cartesian3.multiplyByScalar(right, cosineRoll, right);
    Cartesian3.multiplyByScalar(
      scratchExpectedUp,
      -sineRoll,
      scratchProjection,
    );
    Cartesian3.add(right, scratchProjection, right);
    robustNormalize(up, up);
    robustNormalize(right, right);
  }
}

function getHeadingPitch(camera, result) {
  return getHeadingPitchFromPose(
    getWorldPose(camera, scratchWorldPose),
    result,
  );
}

function getHeadingPitchFromPose(pose, result) {
  validateCameraAxes(pose);
  const direction = Cartesian3.normalize(pose.direction, scratchLocalDirection);
  const horizontalMagnitude = Math.hypot(direction.x, direction.y);
  let heading;
  if (horizontalMagnitude > CesiumMath.EPSILON12) {
    heading = Math.atan2(direction.x, direction.y);
  } else {
    const up = Cartesian3.normalize(pose.up, scratchExpectedUp);
    const directionSign = direction.z > 0.0 ? -1.0 : 1.0;
    heading = Math.atan2(up.x * directionSign, up.y * directionSign);
  }
  const pitch = Math.atan2(direction.z, horizontalMagnitude);
  getAxes(
    heading,
    pitch,
    scratchExpectedDirection,
    scratchExpectedUp,
    scratchExpectedRight,
  );
  const actualUp = Cartesian3.normalize(pose.up, scratchLocalUp);
  const actualRight = Cartesian3.normalize(pose.right, scratchLocalRight);
  Cartesian3.cross(direction, actualUp, scratchRight);
  const orthogonalityError = Math.max(
    Math.abs(Cartesian3.dot(direction, actualUp)),
    Math.abs(Cartesian3.dot(direction, actualRight)),
    Math.abs(Cartesian3.dot(actualUp, actualRight)),
    Math.abs(1.0 - Cartesian3.dot(scratchRight, actualRight)),
  );
  result = result ?? {};
  result.heading = CesiumMath.zeroToTwoPi(heading);
  result.pitch = pitch;
  result.roll =
    horizontalMagnitude <= CesiumMath.EPSILON12
      ? 0.0
      : Math.atan2(
          Cartesian3.dot(actualUp, scratchExpectedRight),
          Cartesian3.dot(actualUp, scratchExpectedUp),
        );
  result.valid = orthogonalityError <= CesiumMath.EPSILON8;
  return result;
}

function validateTransform(transform) {
  if (!defined(transform)) {
    return;
  }
  for (let i = 0; i < 16; ++i) {
    if (!Number.isFinite(transform[i])) {
      throw new DeveloperError(
        "The planar camera transform must have finite components.",
      );
    }
  }
}

function getHeadingPitchRoll(camera, result) {
  validatePlanarCamera(camera);
  const pose = getHeadingPitch(camera, result ?? scratchHeadingPitchRoll);
  if (!pose.valid) {
    throw new DeveloperError(
      "The planar camera axes must form an orthonormal basis.",
    );
  }
  pose.roll = CesiumMath.zeroToTwoPi(pose.roll);
  return pose;
}

function lookAtWorldPosition(camera, target) {
  validatePlanarCamera(camera);
  if (!finiteCartesian3(target)) {
    throw new DeveloperError(
      "The planar Camera target must be a finite Cartesian3.",
    );
  }
  const pose = getWorldPose(camera, scratchWorldPose);
  Cartesian3.subtract(target, pose.position, scratchOffset);
  if (Cartesian3.magnitudeSquared(scratchOffset) < CesiumMath.EPSILON8) {
    Cartesian3.clone(pose.direction, scratchOffset);
  }
  robustNormalize(scratchOffset, scratchOffset);
  Cartesian3.cross(scratchOffset, Cartesian3.UNIT_Z, scratchRight);
  if (Cartesian3.magnitudeSquared(scratchRight) < CesiumMath.EPSILON8) {
    Cartesian3.clone(pose.right, scratchRight);
  }
  Cartesian3.cross(scratchRight, scratchOffset, scratchUp);
  setWorldPose(camera, pose.position, scratchOffset, scratchUp);
}

function getPlanarHeight(camera) {
  const position = camera.positionWC;
  const height = camera._scene.world.getTerrainHeight(position) ?? 0.0;
  return Math.max(Math.abs(position.z - height), camera.frustum.near);
}

function getOrthographicWidth(camera) {
  const world = validatePlanarCamera(camera);
  if (!Matrix4.equals(camera.transform, Matrix4.IDENTITY)) {
    return Math.max(Cartesian3.magnitude(camera.position), camera.frustum.near);
  }
  const canvas = camera._scene.canvas;
  scratchCenterWindow.x = canvas.clientWidth * 0.5;
  scratchCenterWindow.y = canvas.clientHeight * 0.5;
  const ray = getWindowRay(
    camera,
    canvas,
    scratchCenterWindow,
    scratchCenterRay,
  );
  const intersection = defined(ray)
    ? (world.pickTerrain(ray, scratchSurfaceIntersection) ??
      world.pick(ray, scratchSurfaceIntersection))
    : undefined;
  return defined(intersection)
    ? Math.max(
        Cartesian3.distance(camera.positionWC, intersection),
        camera.frustum.near,
      )
    : getPlanarHeight(camera);
}

function zoomOrthographic(camera, amount) {
  const info = getFrustumInfo(camera.frustum, scratchFrustumInfo);
  if (info.perspective) {
    return false;
  }
  if (!Number.isFinite(amount)) {
    throw new DeveloperError("The planar Camera zoom amount must be finite.");
  }
  const width = Math.max(info.near, info.horizontalSpan - amount);
  scaleOrthographicFrustum(camera.frustum, width / info.horizontalSpan);
  return true;
}

function captureChangedFrustum(camera) {
  const previous = camera._changedFrustum;
  camera._changedFrustum = camera.frustum.clone(
    previous?.constructor === camera.frustum.constructor ? previous : undefined,
  );
}

function getChangedPercentage(camera, distance) {
  const info = getFrustumInfo(camera.frustum, scratchFrustumInfo);
  const previous = getFrustumInfo(
    camera._changedFrustum,
    scratchPreviousFrustumInfo,
  );
  if (info.perspective !== previous.perspective) {
    return 1.0;
  }
  const width = info.perspective
    ? info.horizontalSlopeSpan
    : info.horizontalSpan;
  const height = info.perspective ? info.verticalSlopeSpan : info.verticalSpan;
  const previousWidth = previous.perspective
    ? previous.horizontalSlopeSpan
    : previous.horizontalSpan;
  const previousHeight = previous.perspective
    ? previous.verticalSlopeSpan
    : previous.verticalSpan;
  return Math.max(
    distance /
      (info.perspective
        ? getPlanarHeight(camera)
        : Math.max(info.near, info.verticalSpan)),
    Math.abs(width - previousWidth) / previousWidth,
    Math.abs(height - previousHeight) / previousHeight,
  );
}

function setView(camera, options) {
  validatePlanarCamera(camera);
  options = options ?? {};
  const destination = options.destination ?? camera.positionWC;
  if (destination instanceof Rectangle || defined(destination?.west)) {
    throw new DeveloperError(
      "Rectangle destinations are not supported by a planar Camera.",
    );
  }
  if (!finiteCartesian3(destination)) {
    throw new DeveloperError(
      "The planar Camera destination must be a finite Cartesian3.",
    );
  }
  const transform = options.endTransform ?? camera.transform;
  validateTransform(transform);
  const orientation = options.orientation ?? {};
  const hasDirection = defined(orientation.direction);
  const hasUp = defined(orientation.up);
  if (hasDirection !== hasUp) {
    throw new DeveloperError(
      "Planar Camera orientation.direction and orientation.up must be provided together.",
    );
  }
  if (hasDirection) {
    computeLocalPose(
      transform,
      destination,
      orientation.direction,
      orientation.up,
      scratchLocalPose,
    );
  } else {
    const heading = orientation.heading ?? 0.0;
    const pitch = orientation.pitch ?? -CesiumMath.PI_OVER_TWO;
    const roll = orientation.roll ?? 0.0;
    getAxes(
      heading,
      pitch,
      scratchCandidateDirection,
      scratchCandidateUp,
      scratchCandidateRight,
      roll,
    );
    computeLocalPose(
      transform,
      destination,
      scratchCandidateDirection,
      scratchCandidateUp,
      scratchLocalPose,
    );
  }
  if (!Matrix4.equals(camera.transform, transform)) {
    camera._setTransform(transform);
  }
  Cartesian3.clone(scratchLocalPose.position, camera.position);
  Cartesian3.clone(scratchLocalPose.direction, camera.direction);
  Cartesian3.clone(scratchLocalPose.up, camera.up);
  Cartesian3.clone(scratchLocalPose.right, camera.right);
}

function lookAt(camera, target, offset) {
  validatePlanarCamera(camera);
  if (!finiteCartesian3(target)) {
    throw new DeveloperError(
      "The planar Camera lookAt target must be a finite Cartesian3.",
    );
  }
  if (!defined(offset)) {
    throw new DeveloperError("offset is required");
  }

  let direction;
  let up;
  let range;
  if (defined(offset.heading)) {
    if (
      !Number.isFinite(offset.heading) ||
      !Number.isFinite(offset.pitch) ||
      !Number.isFinite(offset.range) ||
      offset.range <= 0.0
    ) {
      throw new DeveloperError(
        "The planar Camera HeadingPitchRange must be finite with a positive range.",
      );
    }
    getAxes(
      offset.heading,
      offset.pitch,
      scratchCandidateDirection,
      scratchCandidateUp,
      scratchCandidateRight,
      0.0,
    );
    Cartesian3.multiplyByScalar(
      scratchCandidateDirection,
      -offset.range,
      scratchOffset,
    );
    Cartesian3.add(target, scratchOffset, scratchCandidatePosition);
    direction = scratchCandidateDirection;
    up = scratchCandidateUp;
    range = offset.range;
  } else {
    if (!finiteCartesian3(offset)) {
      throw new DeveloperError(
        "The planar Camera Cartesian offset must be finite.",
      );
    }
    const offsetMagnitude = Math.hypot(offset.x, offset.y, offset.z);
    if (!Number.isFinite(offsetMagnitude) || offsetMagnitude === 0.0) {
      throw new DeveloperError(
        "The planar Camera Cartesian offset must be non-zero.",
      );
    }
    Cartesian3.add(target, offset, scratchCandidatePosition);
    Cartesian3.negate(offset, scratchCandidateDirection);
    robustNormalize(scratchCandidateDirection, scratchCandidateDirection);
    const horizontal = Math.hypot(
      scratchCandidateDirection.x,
      scratchCandidateDirection.y,
    );
    const heading =
      horizontal > CesiumMath.EPSILON12
        ? Math.atan2(scratchCandidateDirection.x, scratchCandidateDirection.y)
        : 0.0;
    const pitch = Math.atan2(scratchCandidateDirection.z, horizontal);
    getAxes(
      heading,
      pitch,
      scratchCandidateDirection,
      scratchCandidateUp,
      scratchCandidateRight,
      0.0,
    );
    direction = scratchCandidateDirection;
    up = scratchCandidateUp;
    range = offsetMagnitude;
  }

  if (
    isFrustumType(camera.frustum, OrthographicFrustum, "OrthographicFrustum") &&
    (!Number.isFinite(range) || range <= 0.0)
  ) {
    throw new DeveloperError(
      "The planar Camera lookAt range must be finite and positive.",
    );
  }

  Matrix4.fromTranslation(target, scratchTranslation);
  setWorldPose(
    camera,
    scratchCandidatePosition,
    direction,
    up,
    scratchTranslation,
  );
  if (
    isFrustumType(camera.frustum, OrthographicFrustum, "OrthographicFrustum")
  ) {
    camera.frustum.width = range;
  }
}

function validateBoundingSphere(boundingSphere) {
  if (
    !defined(boundingSphere) ||
    !finiteCartesian3(boundingSphere.center) ||
    !Number.isFinite(boundingSphere.radius) ||
    boundingSphere.radius < 0.0
  ) {
    throw new DeveloperError(
      "The planar Camera bounding sphere must have a finite center and non-negative radius.",
    );
  }
}

function computeBoundingSphereState(camera, boundingSphere, offset, result) {
  validatePlanarCamera(camera);
  validateBoundingSphere(boundingSphere);
  offset = offset ?? {
    heading: 0.0,
    pitch: -CesiumMath.PI_OVER_FOUR,
    range: 0.0,
  };
  if (
    !Number.isFinite(offset.heading) ||
    !Number.isFinite(offset.pitch) ||
    !Number.isFinite(offset.range) ||
    offset.range < 0.0
  ) {
    throw new DeveloperError(
      "The planar Camera bounding-sphere offset must be finite with a non-negative range.",
    );
  }
  const info = getFrustumInfo(camera.frustum, scratchFrustumInfo);
  const radius = boundingSphere.radius;
  let range = offset.range;
  let orthographicScale;
  if (info.perspective) {
    const leftMargin = info.centerSlopeX - info.leftSlope;
    const rightMargin = info.rightSlope - info.centerSlopeX;
    const bottomMargin = info.centerSlopeY - info.bottomSlope;
    const topMargin = info.topSlope - info.centerSlopeY;
    if (range === 0.0) {
      range = Math.max(
        100.0,
        info.near + radius * (1.0 + CesiumMath.EPSILON8),
        (radius * Math.hypot(1.0, info.leftSlope)) / leftMargin,
        (radius * Math.hypot(1.0, info.rightSlope)) / rightMargin,
        (radius * Math.hypot(1.0, info.bottomSlope)) / bottomMargin,
        (radius * Math.hypot(1.0, info.topSlope)) / topMargin,
      );
    }
  } else {
    const halfWidth = info.horizontalSpan * 0.5;
    const halfHeight = info.verticalSpan * 0.5;
    orthographicScale = Math.max(1.0, radius / halfWidth, radius / halfHeight);
    if (range === 0.0) {
      range = info.near + (info.far - info.near) * 0.5;
    }
  }
  if (
    !Number.isFinite(range) ||
    range <= info.near + radius ||
    range + radius >= info.far
  ) {
    throw new DeveloperError(
      "The camera near/far range cannot contain the planar bounding sphere.",
    );
  }
  result = result ?? {
    position: new Cartesian3(),
    direction: new Cartesian3(),
    up: new Cartesian3(),
    right: new Cartesian3(),
  };
  getAxes(
    offset.heading,
    offset.pitch,
    result.direction,
    result.up,
    result.right,
    0.0,
  );
  Cartesian3.multiplyByScalar(result.direction, -range, scratchOffset);
  Cartesian3.add(boundingSphere.center, scratchOffset, result.position);
  if (info.perspective) {
    Cartesian3.multiplyByScalar(
      result.right,
      -info.centerSlopeX * range,
      scratchOffset,
    );
    Cartesian3.add(result.position, scratchOffset, result.position);
    Cartesian3.multiplyByScalar(
      result.up,
      -info.centerSlopeY * range,
      scratchOffset,
    );
    Cartesian3.add(result.position, scratchOffset, result.position);
  } else {
    Cartesian3.multiplyByScalar(
      result.right,
      -info.centerX * orthographicScale,
      scratchOffset,
    );
    Cartesian3.add(result.position, scratchOffset, result.position);
    Cartesian3.multiplyByScalar(
      result.up,
      -info.centerY * orthographicScale,
      scratchOffset,
    );
    Cartesian3.add(result.position, scratchOffset, result.position);
  }
  result.heading = offset.heading;
  result.pitch = offset.pitch;
  result.roll = 0.0;
  result.range = range;
  result.orthographicScale = orthographicScale;
  return result;
}

function applyBoundingSphereState(camera, state, transform) {
  setWorldPose(
    camera,
    state.position,
    state.direction,
    state.up,
    transform ?? Matrix4.IDENTITY,
  );
  if (defined(state.orthographicScale)) {
    scaleOrthographicFrustum(camera.frustum, state.orthographicScale);
  }
}

function viewBoundingSphere(camera, boundingSphere, offset) {
  const state = computeBoundingSphereState(
    camera,
    boundingSphere,
    offset,
    scratchBoundingSphereState,
  );
  Matrix4.fromTranslation(boundingSphere.center, scratchTranslation);
  applyBoundingSphereState(camera, state, scratchTranslation);
}

function scaleOrthographicFrustum(frustum, factor) {
  if (!Number.isFinite(factor) || factor <= 0.0) {
    throw new DeveloperError(
      "The orthographic scale must be finite and positive.",
    );
  }
  if (isFrustumType(frustum, OrthographicFrustum, "OrthographicFrustum")) {
    const width = frustum.width * factor;
    if (!Number.isFinite(width) || width <= 0.0) {
      throw new DeveloperError("The scaled orthographic frustum is invalid.");
    }
    frustum.width = width;
  } else if (
    isFrustumType(
      frustum,
      OrthographicOffCenterFrustum,
      "OrthographicOffCenterFrustum",
    )
  ) {
    const left = frustum.left * factor;
    const right = frustum.right * factor;
    const bottom = frustum.bottom * factor;
    const top = frustum.top * factor;
    validateBounds({
      perspective: false,
      left: left,
      right: right,
      bottom: bottom,
      top: top,
      near: frustum.near,
      far: frustum.far,
    });
    frustum.left = left;
    frustum.right = right;
    frustum.bottom = bottom;
    frustum.top = top;
  } else {
    throw new DeveloperError("The camera frustum is not orthographic.");
  }
}

/** @private */
const SceneGISPlanarCamera = {
  applyBoundingSphereState: applyBoundingSphereState,
  clampTarget: clampTarget,
  computeBoundingSphereState: computeBoundingSphereState,
  computeHomeState: computeHomeState,
  getAxes: getAxes,
  getExtentCenter: getExtentCenter,
  getFrustumInfo: getFrustumInfo,
  getHeadingPitch: getHeadingPitch,
  getHeadingPitchFromPose,
  getHeadingPitchRoll: getHeadingPitchRoll,
  getOrthographicWidth: getOrthographicWidth,
  getChangedPercentage: getChangedPercentage,
  captureChangedFrustum: captureChangedFrustum,
  getWorldPose: getWorldPose,
  getWindowRay: getWindowRay,
  intersectPlane: intersectPlane,
  isPlanarCamera: isPlanarCamera,
  lookAt: lookAt,
  lookAtWorldPosition: lookAtWorldPosition,
  robustNormalize: robustNormalize,
  scaleOrthographicFrustum: scaleOrthographicFrustum,
  setView: setView,
  setWorldPose: setWorldPose,
  throwIfGlobeOnly: throwIfGlobeOnly,
  validatePlanarCamera: validatePlanarCamera,
  validateWorldPose: validateWorldPose,
  viewBoundingSphere: viewBoundingSphere,
  zoomOrthographic: zoomOrthographic,
};

export default SceneGISPlanarCamera;
