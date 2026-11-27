import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Matrix4 from "../../../Core/Matrix4.js";
import OrthographicFrustum from "../../../Core/OrthographicFrustum.js";
import OrthographicOffCenterFrustum from "../../../Core/OrthographicOffCenterFrustum.js";
import PerspectiveFrustum from "../../../Core/PerspectiveFrustum.js";
import PerspectiveOffCenterFrustum from "../../../Core/PerspectiveOffCenterFrustum.js";
import Ray from "../../../Core/Ray.js";

const scratchRight = new Cartesian3();
const scratchUp = new Cartesian3();
const scratchFrustumInfo = {};
const scratchWorldPose = {
  position: new Cartesian3(),
  direction: new Cartesian3(),
  up: new Cartesian3(),
  right: new Cartesian3(),
};

function finiteCartesian3(value) {
  return (
    defined(value) &&
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z)
  );
}

function validateBounds(bounds) {
  const horizontalSpan = bounds.right - bounds.left;
  const verticalSpan = bounds.top - bounds.bottom;
  const centerX = bounds.left * 0.5 + bounds.right * 0.5;
  const centerY = bounds.bottom * 0.5 + bounds.top * 0.5;
  if (
    !Number.isFinite(bounds.left) ||
    !Number.isFinite(bounds.right) ||
    !Number.isFinite(bounds.bottom) ||
    !Number.isFinite(bounds.top) ||
    !Number.isFinite(bounds.near) ||
    !Number.isFinite(bounds.far) ||
    bounds.left >= bounds.right ||
    bounds.bottom >= bounds.top ||
    bounds.near <= 0.0 ||
    bounds.near >= bounds.far ||
    !Number.isFinite(horizontalSpan) ||
    !Number.isFinite(verticalSpan) ||
    horizontalSpan <= 0.0 ||
    verticalSpan <= 0.0 ||
    !Number.isFinite(centerX) ||
    !Number.isFinite(centerY)
  ) {
    throw new DeveloperError("The camera frustum has invalid bounds.");
  }
  bounds.horizontalSpan = horizontalSpan;
  bounds.verticalSpan = verticalSpan;
  bounds.centerX = centerX;
  bounds.centerY = centerY;
  if (bounds.perspective) {
    const leftSlope = bounds.left / bounds.near;
    const rightSlope = bounds.right / bounds.near;
    const bottomSlope = bounds.bottom / bounds.near;
    const topSlope = bounds.top / bounds.near;
    const centerSlopeX = centerX / bounds.near;
    const centerSlopeY = centerY / bounds.near;
    const horizontalSlopeSpan = horizontalSpan / bounds.near;
    const verticalSlopeSpan = verticalSpan / bounds.near;
    if (
      !Number.isFinite(leftSlope) ||
      !Number.isFinite(rightSlope) ||
      !Number.isFinite(bottomSlope) ||
      !Number.isFinite(topSlope) ||
      !Number.isFinite(centerSlopeX) ||
      !Number.isFinite(centerSlopeY) ||
      !Number.isFinite(horizontalSlopeSpan) ||
      !Number.isFinite(verticalSlopeSpan) ||
      horizontalSlopeSpan <= 0.0 ||
      verticalSlopeSpan <= 0.0
    ) {
      throw new DeveloperError("The camera frustum has invalid slopes.");
    }
    bounds.leftSlope = leftSlope;
    bounds.rightSlope = rightSlope;
    bounds.bottomSlope = bottomSlope;
    bounds.topSlope = topSlope;
    bounds.centerSlopeX = centerSlopeX;
    bounds.centerSlopeY = centerSlopeY;
    bounds.horizontalSlopeSpan = horizontalSlopeSpan;
    bounds.verticalSlopeSpan = verticalSlopeSpan;
  }
  return bounds;
}

function robustNormalize(vector, result) {
  const scale = Math.max(
    Math.abs(vector.x),
    Math.abs(vector.y),
    Math.abs(vector.z),
  );
  if (!Number.isFinite(scale) || scale === 0.0) {
    throw new DeveloperError("The vector is not finite and non-degenerate.");
  }
  result = result ?? vector;
  result.x = vector.x / scale;
  result.y = vector.y / scale;
  result.z = vector.z / scale;
  const magnitude = Math.hypot(result.x, result.y, result.z);
  result.x /= magnitude;
  result.y /= magnitude;
  result.z /= magnitude;
  return result;
}

function isFrustumType(frustum, constructor, typeName) {
  const constructorName = frustum?.constructor?.name;
  return (
    frustum instanceof constructor ||
    (typeof constructorName === "string" && constructorName.endsWith(typeName))
  );
}

/**
 * Classifies a supported planar camera frustum and returns its effective bounds.
 *
 * @param {object} frustum The camera frustum.
 * @param {object} [result] The object in which to store the classification.
 * @returns {object} The classified effective bounds.
 * @private
 */
function getFrustumInfo(frustum, result) {
  let effective;
  let type;
  if (isFrustumType(frustum, PerspectiveFrustum, "PerspectiveFrustum")) {
    type = "perspective";
    effective = frustum.offCenterFrustum;
  } else if (
    isFrustumType(
      frustum,
      PerspectiveOffCenterFrustum,
      "PerspectiveOffCenterFrustum",
    )
  ) {
    type = "perspectiveOffCenter";
    effective = frustum;
  } else if (
    isFrustumType(frustum, OrthographicFrustum, "OrthographicFrustum")
  ) {
    type = "orthographic";
    effective = frustum.offCenterFrustum;
  } else if (
    isFrustumType(
      frustum,
      OrthographicOffCenterFrustum,
      "OrthographicOffCenterFrustum",
    )
  ) {
    type = "orthographicOffCenter";
    effective = frustum;
  } else {
    throw new DeveloperError(
      "The camera frustum must be a supported perspective or orthographic frustum.",
    );
  }

  result = result ?? {};
  result.type = type;
  result.perspective = type.startsWith("perspective");
  result.directOffCenter = type.endsWith("OffCenter");
  result.left = effective.left;
  result.right = effective.right;
  result.bottom = effective.bottom;
  result.top = effective.top;
  result.near = effective.near;
  result.far = effective.far;
  return validateBounds(result);
}

function getWorldPose(camera, result) {
  result = result ?? {
    position: new Cartesian3(),
    direction: new Cartesian3(),
    up: new Cartesian3(),
    right: new Cartesian3(),
  };
  if (defined(camera.transform) && defined(camera.position)) {
    Matrix4.multiplyByPoint(camera.transform, camera.position, result.position);
    Matrix4.multiplyByPointAsVector(
      camera.transform,
      camera.direction,
      result.direction,
    );
    Matrix4.multiplyByPointAsVector(camera.transform, camera.up, result.up);
    Matrix4.multiplyByPointAsVector(
      camera.transform,
      camera.right,
      result.right,
    );
  } else {
    Cartesian3.clone(camera.positionWC, result.position);
    Cartesian3.clone(camera.directionWC, result.direction);
    Cartesian3.clone(camera.upWC, result.up);
    Cartesian3.clone(camera.rightWC, result.right);
  }
  return result;
}

function validateCameraAxes(pose) {
  if (
    !finiteCartesian3(pose.position) ||
    !finiteCartesian3(pose.direction) ||
    !finiteCartesian3(pose.right) ||
    !finiteCartesian3(pose.up) ||
    Cartesian3.magnitudeSquared(pose.direction) === 0.0 ||
    Cartesian3.magnitudeSquared(pose.right) === 0.0 ||
    Cartesian3.magnitudeSquared(pose.up) === 0.0
  ) {
    throw new DeveloperError(
      "The camera must have finite, non-degenerate world axes.",
    );
  }
}

/**
 * Computes a world-space ray for any of the four supported Cesium frusta.
 *
 * @param {Camera} camera The camera.
 * @param {HTMLElement} element The element defining client-space dimensions.
 * @param {Cartesian2} windowPosition The client-space position with a top-left origin.
 * @param {Ray} [result] The object in which to store the ray.
 * @returns {Ray|undefined} The ray, or undefined for a zero-sized element.
 * @private
 */
function getWindowRay(camera, element, windowPosition, result) {
  const width = element.clientWidth;
  const height = element.clientHeight;
  if (width === 0 || height === 0) {
    return undefined;
  }
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 0 ||
    height < 0 ||
    !defined(windowPosition) ||
    !Number.isFinite(windowPosition.x) ||
    !Number.isFinite(windowPosition.y)
  ) {
    throw new DeveloperError(
      "The window position and element dimensions must be finite.",
    );
  }

  const info = getFrustumInfo(camera.frustum, scratchFrustumInfo);
  const pose = getWorldPose(camera, scratchWorldPose);
  validateCameraAxes(pose);
  result = result ?? new Ray();

  const u = windowPosition.x / width;
  const v = 1.0 - windowPosition.y / height;
  const x = info.perspective
    ? info.leftSlope * (1.0 - u) + info.rightSlope * u
    : info.left + info.horizontalSpan * u;
  const y = info.perspective
    ? info.bottomSlope * (1.0 - v) + info.topSlope * v
    : info.bottom + info.verticalSpan * v;
  if (
    !Number.isFinite(u) ||
    !Number.isFinite(v) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    throw new DeveloperError(
      "The window ray has non-representable frustum coordinates.",
    );
  }

  Cartesian3.clone(pose.position, result.origin);
  if (info.perspective) {
    Cartesian3.clone(pose.direction, result.direction);
    Cartesian3.multiplyByScalar(pose.right, x, scratchRight);
    Cartesian3.add(result.direction, scratchRight, result.direction);
    Cartesian3.multiplyByScalar(pose.up, y, scratchUp);
    Cartesian3.add(result.direction, scratchUp, result.direction);
    robustNormalize(result.direction, result.direction);
  } else {
    Cartesian3.multiplyByScalar(pose.right, x, scratchRight);
    Cartesian3.add(result.origin, scratchRight, result.origin);
    Cartesian3.multiplyByScalar(pose.up, y, scratchUp);
    Cartesian3.add(result.origin, scratchUp, result.origin);
    robustNormalize(pose.direction, result.direction);
  }
  return result;
}

/**
 * Intersects a ray with the infinite Z=0 plane.
 *
 * @param {Ray} ray The ray.
 * @param {Cartesian3} [result] The object in which to store the point.
 * @returns {Cartesian3|undefined} The forward intersection.
 * @private
 */
function intersectPlane(ray, result) {
  const denominator = ray.direction.z;
  if (denominator === 0.0) {
    return undefined;
  }
  const t = -ray.origin.z / denominator;
  if (!Number.isFinite(t) || t < 0.0) {
    return undefined;
  }
  const x = ray.origin.x + ray.direction.x * t;
  const y = ray.origin.y + ray.direction.y * t;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined;
  }
  result = result ?? new Cartesian3();
  result.x = x;
  result.y = y;
  result.z = 0.0;
  return result;
}

/** Shared Planar frustum, ray and plane mathematics. @private */
const SceneGISPlanarCameraProjection = {
  finiteCartesian3,
  validateBounds,
  robustNormalize,
  isFrustumType,
  getFrustumInfo,
  getWorldPose,
  validateCameraAxes,
  getWindowRay,
  intersectPlane,
};
export default SceneGISPlanarCameraProjection;
