import Cartesian3 from "../../../../../Core/Cartesian3.js";
import Matrix3 from "../../../../../Core/Matrix3.js";
import { depthKey } from "./_SceneGISGaussianPagedOrderGroups.js";

const epsilon = 16 * 2 ** -24;
const clipLimit = 1.2 + 4 * epsilon;
const eyeError = 16 * epsilon;
const depthMargin = 0.05;

const axes = new Matrix3();
const inverse = new Matrix3();
const sortDirection = new Cartesian3();
const eyeDirection = new Cartesian3();

function symmetricPerspective(projection) {
  for (let i = 0; i < 16; i++) {
    if (
      i !== 0 &&
      i !== 5 &&
      i !== 10 &&
      i !== 11 &&
      i !== 14 &&
      Math.fround(projection[i]) !== 0
    ) {
      return false;
    }
  }
  return Math.fround(projection[11]) === -1;
}

/**
 * Bound the original vertex center test in the published sort's coordinate
 * system. The input projection is the actual draw's (overlapping) frustum.
 * @private
 */
function rangeEnd(count, groups, uniformState, render, step, range) {
  const projection = uniformState.projection;
  const { x: near, y: far } = uniformState.currentFrustum;
  const px = Math.fround(projection[0]);
  const py = Math.fround(projection[5]);
  const a = -Math.fround(projection[10]);
  const b = -Math.fround(projection[14]);
  if (
    !symmetricPerspective(projection) ||
    !(px >= 1 && Number.isFinite(px) && py >= 1 && Number.isFinite(py)) ||
    !(a >= 1 && a <= 2 && b > 0 && Number.isFinite(b)) ||
    !(near > 0 && far > near && Number.isFinite(far)) ||
    Math.abs(b / (a + 1) / near - 1) > 0.001
  ) {
    return count;
  }

  // Use the float32 values uploaded as u_localToEye and u_originEye.
  for (let i = 0; i < 9; i++) {
    axes[i] = Math.fround(render.axes[i]);
    if (!(Math.abs(axes[i]) <= 1.01)) {
      return count;
    }
  }
  const tx = Math.fround(render.eye.x);
  const ty = Math.fround(render.eye.y);
  const tz = Math.fround(render.eye.z);
  const translation = Math.max(Math.abs(tx), Math.abs(ty), Math.abs(tz));
  const determinant = Matrix3.determinant(axes);
  Cartesian3.fromArray(groups.camera, 3, sortDirection);
  if (
    !(determinant > 0.999 && determinant < 1.001 && translation < 1) ||
    !(Math.abs(Cartesian3.magnitudeSquared(sortDirection) - 1) < 0.001)
  ) {
    return count;
  }
  Matrix3.inverse(axes, inverse);
  for (let i = 0; i < 3; i++) {
    const rowSum =
      Math.abs(inverse[i]) +
      Math.abs(inverse[i + 3]) +
      Math.abs(inverse[i + 6]);
    if (rowSum > 2) {
      return count;
    }
  }

  // Solve R^T c = s for the R0 direction s and the quantized eye basis R.
  Matrix3.transpose(inverse, inverse);
  Matrix3.multiplyByVector(inverse, sortDirection, eyeDirection);
  const cx = Math.abs(eyeDirection.x);
  const cy = Math.abs(eyeDirection.y);
  const cz = Math.abs(eyeDirection.z);
  const hx = clipLimit / px;
  const hy = clipLimit / py;
  // A surviving center has |eye.xy| <= z * (hx, hy), including clip
  // rounding. With ||R^-1||_inf <= 2, its local offset is bounded by eye
  // depth and translation. Expand the eye transform error in both terms.
  const error = eyeError * (cx + cy + cz);
  const slope =
    -eyeDirection.z - cx * hx - cy * hy - error * Math.max(1, hx, hy);
  if (!(slope > 0)) {
    return count;
  }

  // Clip W is exactly eye depth. Relax clip Z > -W for float32 arithmetic
  // and include Cesium's actual near overlap rather than the camera near.
  const nearBound = Math.min(
    near,
    ((1 - epsilon) * b) / ((a + 1) * (1 + epsilon)),
  );
  const origin = render.origin;
  const p = groups.camera;
  const offset =
    sortDirection.x * (Math.fround(origin.x) - p[0]) +
    sortDirection.y * (Math.fround(origin.y) - p[1]) +
    sortDirection.z * (Math.fround(origin.z) - p[2]) -
    (eyeDirection.x * tx + eyeDirection.y * ty + eyeDirection.z * tz);
  const lower = depthKey(
    offset +
      slope * nearBound -
      error * translation -
      depthMargin -
      (render._depthAllowance ?? 0),
  );
  let upper = Infinity;
  if (
    range &&
    !render.geometry?.flatten &&
    render._depthAllowance === undefined
  ) {
    // Relax clip.z < clip.w for the two Float32 operations in a * z - b.
    const coefficient = a * (1 - epsilon) - 1;
    if (coefficient > 0) {
      const farBound = Math.max(far, ((1 + epsilon) * b) / coefficient);
      if (Number.isFinite(farBound)) {
        const upperSlope =
          -eyeDirection.z + cx * hx + cy * hy + error * Math.max(1, hx, hy);
        const bound = depthKey(
          offset + upperSlope * farBound + error * translation + depthMargin,
        );
        if (Number.isFinite(bound)) {
          upper = bound;
        }
      }
    }
  }
  const { keys, stride } = groups;
  let end = count;
  let skip = 0;
  for (let group = 0; group < keys.length; group++) {
    const key = keys[group];
    if (key < lower) {
      end = group * stride;
      break;
    }
    // The successor's head bounds all instances of the preceding group.
    // Equality cannot discard that group, and the last group has no successor.
    if (key > upper) {
      skip = group * stride;
    }
  }
  if (skip > 0) {
    const start = Math.floor(skip / step) * step;
    if (start < end) {
      range.start = start;
    }
  }
  return end;
}

/** @private */
export default function pagedDrawPrefix(count, groups, uniformState, render) {
  return rangeEnd(count, groups, uniformState, render);
}

/** @private */
export function pagedDrawRange(
  count,
  groups,
  uniformState,
  render,
  step,
  range,
) {
  range.start = 0;
  range.end = rangeEnd(count, groups, uniformState, render, step, range);
}
