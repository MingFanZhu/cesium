import { GaussianMacroChunkViewTolerances as tolerances } from "../_SceneGISGaussianViewObservation.js";
import { contains } from "./_SceneGISGaussianPagedSpatial.js";

const same = (a, b) => a.every((x, i) => x === b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function sameContext(a, b) {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.transformRevision === b.transformRevision &&
    a.geometryRevision === b.geometryRevision &&
    a.observerRevision === b.observerRevision &&
    same(a.projectionMatrix, b.projectionMatrix)
  );
}

/** @private */
export default function _SceneGISGaussianPagedCamera(previous, camera, ended) {
  if (!previous || !sameContext(previous, camera)) {
    return true;
  }
  // Rigid camera axes are unit vectors. Ignore ECEF view-matrix roundoff
  // between effective observations, but use the exact view on MoveEnd.
  const a = previous.position;
  const b = camera.position;
  return (
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > tolerances.position ||
    dot(previous.direction, camera.direction) < tolerances.directionDot ||
    dot(previous.up, camera.up) < tolerances.directionDot ||
    (ended && !same(previous.viewMatrix, camera.viewMatrix))
  );
}

export { same as sameMatrix };

export function insideRevisitGuard(guard, camera) {
  return (
    sameContext(guard.anchor, camera) && contains(guard.innerPlanes, camera)
  );
}

function right({ direction: d, up: u }) {
  return [
    d[1] * u[2] - d[2] * u[1],
    d[2] * u[0] - d[0] * u[2],
    d[0] * u[1] - d[1] * u[0],
  ];
}

function rotationAngle(a, b) {
  const ar = right(a);
  const br = right(b);
  const trace = dot(ar, br) + dot(a.up, b.up) + dot(a.direction, b.direction);
  // The skew part of the relative rotation is stable near zero angle.
  const sine =
    0.5 *
    Math.hypot(
      dot(a.direction, b.up) - dot(a.up, b.direction),
      dot(ar, b.direction) - dot(a.direction, br),
      dot(a.up, br) - dot(ar, b.up),
    );
  return Math.atan2(sine, Math.min(1, Math.max(-1, (trace - 1) * 0.5)));
}

function positionDistance(a, b) {
  return Math.hypot(
    a.position[0] - b.position[0],
    a.position[1] - b.position[1],
    a.position[2] - b.position[2],
  );
}

export function keepRevisit({ guard, history, candidate, confirmed }, camera) {
  if (
    !insideRevisitGuard(guard, camera) ||
    !insideRevisitGuard(guard, history) ||
    !(confirmed
      ? sameContext(guard.anchor, candidate)
      : insideRevisitGuard(guard, candidate))
  ) {
    return false;
  }

  const position =
    positionDistance(camera, history) - positionDistance(camera, candidate);
  const angle =
    rotationAngle(camera, history) - rotationAngle(camera, candidate);
  const positionEpsilon = 1e-6;
  const angleEpsilon = 1e-10;
  return (
    position <= positionEpsilon &&
    angle <= angleEpsilon &&
    (position < -positionEpsilon || angle < -angleEpsilon)
  );
}
