import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import SceneGISPlanarCamera from "./_SceneGISPlanarCamera.js";

const scratchCenter = new Cartesian2();
const scratchRay = { origin: new Cartesian3(), direction: new Cartesian3() };

function getCenter(scene, result) {
  result.x = scene.canvas.clientWidth * 0.5;
  result.y = scene.canvas.clientHeight * 0.5;
  return result;
}

function getCameraSurfaceHeight(controller, position) {
  const terrainHeight = controller._world.getTerrainHeight(position);
  return Number.isFinite(terrainHeight) ? terrainHeight : 0.0;
}

function createCenterSample() {
  return {
    ray: { origin: new Cartesian3(), direction: new Cartesian3() },
    position: new Cartesian3(),
    hit: false,
  };
}

function getUnboundedCenterTarget(controller, scene, surfaceHeight, sample) {
  const result = sample.position;
  const center = getCenter(scene, scratchCenter);
  const ray = SceneGISPlanarCamera.getWindowRay(
    scene.camera,
    scene.canvas,
    center,
    sample.ray,
  );
  if (!ray) {
    return undefined;
  }
  const terrainPosition = controller._world.pickTerrain(ray, result);
  sample.hit = isFiniteCartesian3(terrainPosition);
  if (sample.hit) {
    return Cartesian3.clone(terrainPosition, result);
  }
  return intersectHorizontalPlane(ray, surfaceHeight, result);
}

function getCenterPlaneTarget(scene, height, result) {
  const center = getCenter(scene, scratchCenter);
  const ray = SceneGISPlanarCamera.getWindowRay(
    scene.camera,
    scene.canvas,
    center,
    scratchRay,
  );
  return ray && intersectHorizontalPlane(ray, height, result);
}

function isFiniteCartesian3(position) {
  return (
    defined(position) &&
    Number.isFinite(position.x) &&
    Number.isFinite(position.y) &&
    Number.isFinite(position.z)
  );
}

function isInsideExtent(extent, position) {
  return (
    position.x >= extent.minimumX &&
    position.x <= extent.maximumX &&
    position.y >= extent.minimumY &&
    position.y <= extent.maximumY
  );
}

function intersectHorizontalPlane(ray, height, result) {
  if (
    !defined(ray) ||
    !isFiniteCartesian3(ray.origin) ||
    !isFiniteCartesian3(ray.direction) ||
    !Number.isFinite(height) ||
    ray.direction.z === 0.0
  ) {
    return undefined;
  }

  const t = (height - ray.origin.z) / ray.direction.z;
  if (!Number.isFinite(t) || t < 0.0) {
    return undefined;
  }

  result.x = ray.origin.x + ray.direction.x * t;
  result.y = ray.origin.y + ray.direction.y * t;
  result.z = height;
  return isFiniteCartesian3(result) ? result : undefined;
}

function resolveNavigationAnchor(
  controller,
  scene,
  windowPosition,
  result,
  center,
) {
  const ray = SceneGISPlanarCamera.getWindowRay(
    scene.camera,
    scene.canvas,
    windowPosition,
    scratchRay,
  );
  if (!ray) {
    return undefined;
  }

  const extent = controller._world.coordinateSystem.extent;
  if (scene.pickPositionSupported) {
    const depthPosition = scene.pickPosition(windowPosition, result);
    if (
      isFiniteCartesian3(depthPosition) &&
      isInsideExtent(extent, depthPosition)
    ) {
      return Cartesian3.clone(depthPosition, result);
    }
  }

  // Only reuse a center sample supplied by the current input. A clamp
  // or intervening camera movement can change even a center pixel's ray.
  if (
    defined(center) &&
    Cartesian3.equals(center.ray.origin, ray.origin) &&
    Cartesian3.equals(center.ray.direction, ray.direction)
  ) {
    if (center.hit) {
      return Cartesian3.clone(center.position, result);
    }
  } else {
    const terrainPosition = controller._world.pickTerrain(ray, result);
    if (isFiniteCartesian3(terrainPosition)) {
      return Cartesian3.clone(terrainPosition, result);
    }
  }
  const referencePosition = controller._world.pick(ray, result);
  return isFiniteCartesian3(referencePosition)
    ? Cartesian3.clone(referencePosition, result)
    : undefined;
}

/** @private */
const SceneGISPlanarNavigationAnchor = {
  createCenterSample,
  getCenter,
  getCameraSurfaceHeight,
  getUnboundedCenterTarget,
  getCenterPlaneTarget,
  isFiniteCartesian3,
  intersectHorizontalPlane,
  resolve: resolveNavigationAnchor,
};
export default SceneGISPlanarNavigationAnchor;
