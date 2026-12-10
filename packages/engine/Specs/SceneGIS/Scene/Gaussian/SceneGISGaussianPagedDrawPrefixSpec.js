import Cartesian3 from "../../../../Source/Core/Cartesian3.js";
import Matrix3 from "../../../../Source/Core/Matrix3.js";
import PerspectiveFrustum from "../../../../Source/Core/PerspectiveFrustum.js";
import pagedDrawPrefix from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedDrawPrefix.js";
import sampleOrderGroups from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedOrderGroups.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Draw prefix", function () {
  it("samples at most 64 ordered group heads using physical centers and R0 float32 keys", function () {
    const slots = Float32Array.from({ length: 190 }, (_, i) => 189 - i);
    const centers = new Float32Array(3 * slots.length + 1);
    for (let slot = 1; slot < slots.length; slot++) {
      centers[1 + 3 * slot] = 33 + (slot >= 183 ? 183 : slot) / 10;
    }
    const camera = [33, 0, 0, 1, 0, 0];
    const {
      keys,
      stride,
      camera: orderView,
    } = sampleOrderGroups(slots, centers, 1, camera);
    expect(stride).toBe(3);
    expect(keys.length).toBe(64);
    expect(Array.from(keys.subarray(0, 3))).toEqual(
      Array(3).fill(Math.fround(centers[1 + 3 * 183] - 33)),
    );
    expect(keys[3]).toBe(Math.fround(centers[1 + 3 * 180] - 33));
    expect(keys[63]).toBe(Math.fround(1e-5));
    expect(orderView).toBe(camera);
  });

  it("keeps groups tied at the float32 lower bound and falls back for an unsupported direction", function () {
    const frustum = new PerspectiveFrustum({
      near: 0.01,
      far: 100,
      fov: 1,
      aspectRatio: 1,
    });
    const state = {
      projection: frustum.projectionMatrix,
      currentFrustum: { x: frustum.near, y: frustum.far },
    };
    const render = {
      axes: Matrix3.IDENTITY,
      origin: Cartesian3.ZERO,
      eye: Cartesian3.ZERO,
    };
    const groups = {
      stride: 2,
      keys: Float32Array.of(1, 1e-5, 1e-5),
      camera: [0, 0, 0, 0, 0, -1],
    };
    expect(pagedDrawPrefix(6, groups, state, render)).toBe(6);

    frustum.near = 0.1;
    state.projection = frustum.projectionMatrix;
    state.currentFrustum.x = frustum.near;
    const epsilon = 16 * 2 ** -24;
    const z =
      -Math.fround(state.projection[14]) /
      (1 - Math.fround(state.projection[10]));
    const threshold = Math.fround(
      ((z * (1 - epsilon)) / (1 + epsilon)) * (1 - 16 * epsilon) - 0.05,
    );
    groups.keys = Float32Array.of(1, threshold, 1e-5);
    expect(pagedDrawPrefix(6, groups, state, render)).toBe(4);
    expect(
      pagedDrawPrefix(
        6,
        { ...groups, camera: [0, 0, 0, 0, 0, 1] },
        state,
        render,
      ),
    ).toBe(6);
  });
});
