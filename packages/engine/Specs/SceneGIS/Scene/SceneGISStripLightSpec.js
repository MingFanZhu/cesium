import { Cartesian3, Color, Matrix4 } from "@cesium/core";
import { SceneGISLightCollection, SceneGISStripLight } from "../../../index.js";
import createScene from "../../../../../Specs/createScene.js";

describe("SceneGIS/Scene/SceneGISStripLight", function () {
  const V = Cartesian3;
  function path() {
    return {
      positions: [
        new V(-6, 0, 0),
        new V(0, 0, 0),
        new V(3, 3, 0),
        new V(3, 8, 0),
      ],
      normals: [
        new V(0, -1, 0),
        new V(0, -1, 0),
        new V(1, 0, 0),
        new V(1, 0, 0),
      ],
    };
  }
  it("clones sampled geometry, preserves turns and rejects undefined mounting axes", function () {
    const options = path();
    const strip = new SceneGISStripLight(options);
    expect(strip._segments.length).toBe(3);
    options.positions[0].x = 0;
    expect(strip._points[0].x).toBe(-6);
    expect(() => new SceneGISStripLight(options)).toThrowDeveloperError();
    expect(
      () => new SceneGISStripLight({ ...path(), normals: [] }),
    ).toThrowDeveloperError();
    expect(
      () => new SceneGISStripLight({ ...path(), width: 0 }),
    ).toThrowDeveloperError();
    expect(
      () =>
        new SceneGISStripLight({
          positions: [V.ZERO, V.UNIT_Z],
          normals: [V.UNIT_Z, V.UNIT_Z],
        }),
    ).toThrowDeveloperError();
  });
  it("owns a single independent emitter per attachment and releases it on removal or scene destruction", function () {
    const scene = createScene({ scene3DOnly: true });
    try {
      const lights = new SceneGISLightCollection({ scene });
      const strip = lights.add(
        new SceneGISStripLight({
          ...path(),
          modelMatrix: Matrix4.fromTranslation(new V(7000000, 0, 0)),
          color: Color.RED,
        }),
      );
      expect(lights.add(strip)).toBe(strip);
      expect(lights.length).toBe(1);
      const body = lights._emitters.get(strip);
      lights.show = false;
      scene.renderForSpecs();
      expect(body.show).toBe(true);
      expect(body.appearance.material.uniforms.radiance).toEqual(V.UNIT_X);
      expect(scene.frameState._sceneGISLocalLightTextureCount).toBe(0);
      strip.emissiveIntensity = 3;
      strip.showEmitter = false;
      scene.renderForSpecs();
      expect(body.show).toBe(false);
      expect(body.appearance.material.uniforms.radiance.x).toBe(3);
      lights.remove(strip);
      expect(body.isDestroyed()).toBe(true);
      lights.add(strip);
      expect(lights._emitters.has(strip)).toBe(false);
      strip.showEmitter = true;
      scene.renderForSpecs();
      const again = lights._emitters.get(strip);
      scene.destroyForSpecs();
      expect(again.isDestroyed()).toBe(true);
      expect(lights.isDestroyed()).toBe(true);
    } finally {
      if (!scene.isDestroyed()) {
        scene.destroyForSpecs();
      }
    }
  });
});
