import { Cartesian3, Color, Matrix3, Matrix4 } from "@cesium/core";
import {
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneTransforms,
} from "../../../../index.js";
import { encodeExtRgb } from "../../../../Source/SceneGIS/Core/_private/Gaussian/_SceneGISGaussianEncodingExt.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import createPagedSceneFixture from "./createPagedSceneFixture.js";

function makeScene() {
  const scene = createScene({
    canvas: createCanvas(128, 128),
    scene3DOnly: true,
    requestRenderMode: true,
    msaaSamples: 1,
  });
  scene._initializeWorld(
    new SceneGISPlanarWorld({
      coordinateSystem: new SceneGISPlanarCoordinateSystem({
        extent: new SceneGISPlanarExtent({
          minimumX: -100,
          maximumX: 100,
          minimumY: -100,
          maximumY: 100,
        }),
      }),
      maximumLevel: 0,
    }),
  );
  scene.world.show = scene.environmentEffects.enabled = false;
  scene.highDynamicRange = scene.logarithmicDepthBuffer = false;
  scene.postProcessStages.fxaa.enabled = false;
  scene.backgroundColor = Color.BLACK;
  scene.camera.frustum.fov = 0.75;
  scene.camera.frustum.near = 0.1;
  scene.camera.frustum.far = 20;
  return scene;
}

function setView(scene, x, y, toward) {
  scene.camera.setView({
    destination: new Cartesian3(x, y, 0),
    orientation: {
      direction: new Cartesian3(0, toward, 0),
      up: Cartesian3.UNIT_Z,
    },
  });
  scene.requestRender();
}

function splat(x, rgb, leaf = true, logScale = 0xbc00) {
  const words = Uint32Array.of(
    0,
    0,
    0,
    0xe0080200,
    (logScale << 16) | logScale,
    0xff0000 | logScale,
    0x6c000000 | rgb,
    leaf ? 0xffffffff : 0,
  );
  new Float32Array(words.buffer)[0] = x;
  return words;
}

function sample(scene, point = Cartesian3.ZERO) {
  scene.requestRender();
  scene.renderForSpecs();
  const p = SceneTransforms.worldToWindowCoordinates(scene, point);
  return scene.context.readPixels({
    x: Math.floor(p.x),
    y: scene.drawingBufferHeight - Math.floor(p.y) - 1,
    width: 1,
    height: 1,
  });
}

function until(scene, primitive, condition) {
  return pollToPromise(
    () => {
      scene.renderForSpecs();
      if (primitive.error) {
        throw primitive.error;
      }
      return condition();
    },
    { timeout: 15000 },
  );
}

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/DirectionalColor", function () {
  for (const [degree, n] of [
    [1, 4],
    [2, 9],
    [3, 16],
  ]) {
    it(`evaluates signed degree-${degree} RGB at the real slot and keeps tint headroom`, async function () {
      const scene = makeScene();
      const root = splat(0, (76 << 16) | (178 << 8));
      const sh = new Uint32Array(n);
      sh[0] = encodeExtRgb(-0.06, 0, 0);
      sh[1] = encodeExtRgb(-0.7, -1.6, -0.4);
      if (degree >= 2) {
        sh[8] = encodeExtRgb(0.45, 0.5, 0.6);
      }
      if (degree === 3) {
        sh[9] = encodeExtRgb(0.5, 0.6, 0.3);
      }
      const { url, release } = await createPagedSceneFixture([root], {
        shDegree: degree,
        shRoots: [sh],
      });
      try {
        setView(scene, 0, -5, 1);
        const p = scene.primitives.add(
          new SceneGISGaussianPagedPrimitive({
            url,
            modelMatrix: Matrix4.IDENTITY,
            maximumSelectedSplats: 1,
            color: new Color(0.5, 0.5, 0.5, 1),
          }),
        );
        await until(scene, p, () => p.settled);
        const front = sample(scene);
        const expected = [
          -0.06 + 0.4886025 * 0.7,
          178 / 255 + 0.4886025 * 1.6,
          76 / 255 + 0.4886025 * 0.4,
        ].map(
          (value, i) =>
            value -
            (degree >= 2 ? 0.5462742 * [0.45, 0.5, 0.6][i] : 0) +
            (degree === 3 ? 0.5900436 * [0.5, 0.6, 0.3][i] : 0),
        );
        for (let i = 0; i < 3; i++) {
          expect(front[i])
            .withContext(`degree ${degree}, channel ${i}, RGBA ${front}`)
            .toEqualEpsilon(127.5 * expected[i], 4);
        }
        expect(front[1]).toBeGreaterThan(128); // Clamping before the tint would fail.
        if (degree === 3) {
          setView(scene, 0, 5, -1);
          const back = sample(scene);
          expect(back[0]).toBe(0);
          expect(back[1]).toBeLessThan(front[1] / 3);
          setView(scene, 0, -5, 1);
          p.modelMatrix = Matrix4.fromRotationTranslation(
            Matrix3.fromRotationZ(Math.PI),
          );
          const rotated = sample(scene);
          expect(rotated[0]).toEqualEpsilon(back[0], 1);
          expect(rotated[1]).toEqualEpsilon(back[1], 1);
          expect(rotated[2]).toEqualEpsilon(back[2], 1);
        }
        const texture = p._gpu.shTexture;
        expect(texture.sizeInBytes).toBe(
          p.statistics.poolCapacity * Math.ceil(n / 4) * 16,
        );
        expect(scene.primitives.remove(p)).toBeTrue();
        expect(texture.isDestroyed()).toBeTrue();
      } finally {
        release();
        scene.destroyForSpecs();
      }
    });
  }

  it("publishes each Cut with its directional data and reuses the resident bytes after leaving", async function () {
    const scene = makeScene();
    const sh = (rgb) => Uint32Array.of(0, encodeExtRgb(...rgb), 0, 0);
    const { url, release } = await createPagedSceneFixture(
      [splat(0, 0xff0000, false)],
      {
        children: [splat(-0.7, 0, true, 0xc000), splat(0.7, 0, true, 0xc000)],
        shDegree: 1,
        shRoots: [sh([0, 0, 0])],
        shChildren: [sh([0, -1.5, 0]), sh([-1.5, 0, 0])],
      },
    );
    try {
      setView(scene, 0, -5, 1);
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({
          url,
          modelMatrix: Matrix4.IDENTITY,
          maximumSelectedSplats: 2,
        }),
      );
      await until(scene, p, () => p.ready);
      expect(sample(scene)[2]).toBeGreaterThan(170);
      await until(scene, p, () => p.settled && p.statistics.activeCount === 2);
      expect(p.statistics.responseBytes).toBe(88);
      expect(p.statistics.pinBytes).toBe(96);
      const left = new Cartesian3(-0.7, 0, 0);
      const right = new Cartesian3(0.7, 0, 0);
      const green = sample(scene, left);
      const red = sample(scene, right);
      expect(green[1]).toBeGreaterThan(145);
      expect(green[0]).toBeLessThan(20);
      expect(red[0]).toBeGreaterThan(145);
      expect(red[1]).toBeLessThan(20);
      const texture = p._gpu.shTexture;
      setView(scene, 0, -5, -1);
      await until(scene, p, () => p.settled && p.statistics.activeCount === 1);
      expect(p.statistics.lruBytes).toBe(96);
      setView(scene, 0, -5, 1);
      await until(scene, p, () => p.settled && p.statistics.activeCount === 2);
      expect(sample(scene, left)).toEqual(green);
      expect(sample(scene, right)).toEqual(red);
      expect(p.statistics.responses).toBe(1);
      expect(p._gpu.shTexture).toBe(texture);
    } finally {
      release();
      scene.destroyForSpecs();
    }
  });
});
