const maximumGroups = 64;
const minimumDepth = 1e-5;

export function depthKey(depth) {
  return Math.fround(Math.max(minimumDepth, depth));
}

/**
 * Sample the farthest key in each group of the already sorted physical slots.
 * @private
 */
export default function sampleOrderGroups(ids, centers, centerBase, camera) {
  const stride = Math.ceil(ids.length / maximumGroups);
  const keys = new Float32Array(Math.ceil(ids.length / stride));
  const [px, py, pz, dx, dy, dz] = camera;
  for (let group = 0; group < keys.length; group++) {
    const i = centerBase + 3 * ids[group * stride];
    // Match the frozen scalar R0: left-associated f64 sum, clamp, then f32.
    keys[group] = depthKey(
      (centers[i] - px) * dx +
        (centers[i + 1] - py) * dy +
        (centers[i + 2] - pz) * dz,
    );
  }
  return { keys, stride, camera };
}
