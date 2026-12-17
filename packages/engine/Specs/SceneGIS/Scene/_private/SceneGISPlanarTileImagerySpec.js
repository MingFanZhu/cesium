import SceneGISPlanarTileImagery from "../../../../Source/SceneGIS/Scene/_private/_SceneGISPlanarTileImagery.js";
import SceneGISPlanarImageryCache from "../../../../Source/SceneGIS/Scene/_private/_SceneGISPlanarImageryCache.js";
import Loader from "../../../../Source/SceneGIS/Scene/_private/_SceneGISPlanarImageryLoader.js";

describe("SceneGIS/Scene/SceneGISPlanarTileImagery", function () {
  const { State } = Loader;

  function createBinding(x, y, level, maximumLevel, minimumLevel = 0) {
    const layer = { imageryProvider: { maximumLevel, minimumLevel } };
    const runtime = new SceneGISPlanarImageryCache(layer, {});
    return new SceneGISPlanarTileImagery({ x, y, level }, runtime);
  }

  it("maps same-level imagery identically", function () {
    const binding = createBinding(3, 2, 3, 3);
    binding.desired.state = State.READY;
    expect(binding.select()).toBe(binding.desired);
    expect(binding.translationScale).toEqual({ x: 0, y: 0, z: 1, w: 1 });
    binding.destroy();
  });

  it("maps northwest-origin ancestor quadrants into south-origin tile UV", function () {
    const expected = [
      [0, 0, 0, 0.5],
      [1, 0, 0.5, 0.5],
      [0, 1, 0, 0],
      [1, 1, 0.5, 0],
    ];
    for (const [x, y, u, v] of expected) {
      const binding = createBinding(x, y, 1, 0);
      binding.desired.state = State.READY;
      binding.select();
      expect(binding.translationScale.x).toBe(u);
      expect(binding.translationScale.y).toBe(v);
      expect(binding.translationScale.z).toBe(0.5);
      expect(binding.translationScale.w).toBe(0.5);
      binding.destroy();
    }
  });

  it("uses arithmetic addressing at high safe levels", function () {
    const x = 2 ** 40 + 3;
    const y = 2 ** 40 + 2;
    const binding = createBinding(x, y, 41, 40);
    binding.desired.state = State.READY;
    binding.select();
    expect(binding.desired.x).toBe(Math.floor(x / 2));
    expect(binding.desired.y).toBe(Math.floor(y / 2));
    expect(binding.translationScale.x).toBe(0.5);
    expect(binding.translationScale.y).toBe(0.5);
    binding.destroy();
  });

  it("retains an already-ready ancestor after terminal desired failure", function () {
    const binding = createBinding(1, 1, 1, 1);
    binding.select();
    expect(binding.fallback).toBeDefined();
    binding.runtime.publish(binding.fallback);
    binding.desired.state = State.FAILED;
    expect(binding.select()).toBe(binding.fallback);
    expect(binding.fallback.references).toBe(1);
    binding.destroy();
  });

  it("skips stable missing-tile searches and switches to a newly published closer ancestor", function () {
    const binding = createBinding(13, 6, 4, 4, 1);
    const cache = binding.runtime;
    const lookup = spyOn(cache, "findReadyAncestor").and.callThrough();
    binding.desired.state = State.UNAVAILABLE;
    expect(binding.select()).toBeUndefined();
    const bootstrap = binding.fallback;
    expect(binding.isSettled()).toBe(false);
    cache.publish(bootstrap);
    expect(binding.select()).toBe(bootstrap);
    expect(binding.isSettled()).toBe(true);
    lookup.calls.reset();
    expect(binding.select()).toBe(bootstrap);
    expect(lookup).not.toHaveBeenCalled();
    const parent = cache.acquire({ level: 3, x: 6, y: 3 });
    cache.publish(parent);
    expect(binding.select()).toBe(parent);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(bootstrap.references).toBe(0);
    expect(parent.references).toBe(2);
    cache.release(parent);
    expect(binding.select()).toBe(parent);
    expect(lookup).toHaveBeenCalledTimes(1);
    binding.destroy();
    expect(cache.entries.size).toBe(0);
  });

  it("drops a pending bootstrap on terminal failure without waiting for a cache change", function () {
    const binding = createBinding(1, 1, 1, 1);
    binding.select();
    const bootstrap = binding.fallback;
    binding.desired.state = State.FAILED;
    expect(binding.select()).toBeUndefined();
    expect(bootstrap.references).toBe(0);
    expect(binding.isSettled()).toBe(true);
    binding.destroy();
  });

  it("prefers the nearest cached ready ancestor and releases references exactly", function () {
    const binding = createBinding(5, 2, 3, 3);
    const runtime = binding.runtime;
    const root = runtime.acquire({ level: 0, x: 0, y: 0 });
    root.state = State.READY;
    const nearest = runtime.acquire({ level: 2, x: 2, y: 1 });
    nearest.state = State.READY;

    expect(binding.select()).toBe(nearest);
    expect(binding.fallback).toBe(nearest);
    expect(root.references).toBe(1);
    expect(nearest.references).toBe(2);
    const desired = binding.desired;
    runtime.release(root);
    runtime.release(nearest);
    binding.destroy();
    expect(root.references).toBe(0);
    expect(nearest.references).toBe(0);
    expect(desired.references).toBe(0);
  });
  it("skips coarse surfaces even when finer imagery is cached", function () {
    const binding = createBinding(1, 1, 1, 4, 2);
    binding.runtime.acquire({
      level: 2,
      x: 2,
      y: 2,
    }).state = State.READY;
    expect(binding.desired).toBeUndefined();
    expect(binding.select()).toBeUndefined();
    expect(binding.fallback).toBeUndefined();
    expect(binding.isSettled()).toBe(true);
    binding.destroy();
  });

  it("bootstraps the global minimum ancestor and settles missing fallback", function () {
    const binding = createBinding(13, 6, 4, 4, 2);
    binding.select();
    expect([
      binding.fallback.level,
      binding.fallback.x,
      binding.fallback.y,
    ]).toEqual([2, 3, 1]);
    binding.desired.state = State.UNAVAILABLE;
    binding.select();
    expect(binding.isSettled()).toBe(false);
    binding.fallback.state = State.UNAVAILABLE;
    binding.select();
    expect(binding.isSettled()).toBe(true);
    expect(binding.selected).toBeUndefined();
    binding.destroy();
  });

  it("uses a ready legal ancestor after a desired 404 and preserves UV overzoom", function () {
    const binding = createBinding(13, 6, 4, 3, 2);
    binding.select();
    binding.desired.state = State.UNAVAILABLE;
    binding.runtime.publish(binding.fallback);
    expect(binding.select()).toBe(binding.fallback);
    expect(binding.translationScale).toEqual({
      x: 0.25,
      y: 0.25,
      z: 0.25,
      w: 0.25,
    });
    expect(binding.isSettled()).toBe(true);
    binding.destroy();
  });
});
