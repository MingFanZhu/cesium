import { BoundingSphere, Cartesian3, Matrix3, Matrix4 } from "@cesium/core";
import {
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
} from "../../../../index.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import createPagedSceneFixture from "./createPagedSceneFixture.js";

function root() {
  const words = new Uint32Array(8);
  new Float32Array(words.buffer, 0, 3).set([0.5, 0.5, 0.5]);
  words[3] = 0xe0080200;
  words[4] = 0x38003800;
  words[5] = 0x00ff3800;
  words[6] = 0x75ffffff;
  words[7] = 0xffffffff;
  return words;
}

function createIdleScene() {
  const scene = createScene({
    canvas: createCanvas(48, 48),
    scene3DOnly: true,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    msaaSamples: 1,
  });
  scene._initializeWorld(
    new SceneGISPlanarWorld({
      coordinateSystem: new SceneGISPlanarCoordinateSystem({
        extent: new SceneGISPlanarExtent({
          minimumX: -1000,
          maximumX: 1000,
          minimumY: -1000,
          maximumY: 1000,
        }),
      }),
      maximumLevel: 0,
    }),
  );
  scene.world.show = false;
  scene.environmentEffects.enabled = false;
  return scene;
}

function tickUntil(scene, condition) {
  return pollToPromise(
    () => {
      scene.renderForSpecs();
      return condition();
    },
    { timeout: 12000 },
  );
}

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Asset placement", function () {
  it("uses the latest application transform on the left of the authored asset at first publication", async function () {
    const scene = createIdleScene();
    const assetMatrix = Matrix4.fromRotationTranslation(
      Matrix3.fromRotationZ(Math.PI / 2),
      new Cartesian3(120, 70, 30),
    );
    const { url, release } = await createPagedSceneFixture([root()], {
      localToFixed: Matrix4.toArray(assetMatrix),
    });
    try {
      scene.camera.setView({
        destination: new Cartesian3(119.5, 64, 30.5),
        orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
      });
      await tickUntil(scene, () => !scene.defaultView._cameraStartFired);
      scene.renderForSpecs();
      const idle = scene.frameState.frameNumber;
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBe(idle);
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({ url }),
      );
      expect(p.modelMatrix).toEqual(Matrix4.IDENTITY);
      expect(p.boundingSphere).toBeUndefined();
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBe(idle);
      scene.renderForSpecs();
      expect(p.state).toBe("loading");
      const appended = Matrix4.fromTranslation(new Cartesian3(1.2, 0, 0));
      p.modelMatrix = appended;
      const effective = Matrix4.multiplyTransformation(
        appended,
        assetMatrix,
        new Matrix4(),
      );
      let first;
      scene.postRender.addEventListener(() => {
        if (!first && p.ready) {
          first = Matrix4.clone(p._gpu.command.modelMatrix);
        }
      });
      await tickUntil(scene, () => {
        if (p.error) {
          throw p.error;
        }
        return p.settled;
      });
      expect(first).toEqual(effective);
      expect(p.modelMatrix).toEqual(appended);
      const reverse = Matrix4.multiplyTransformation(
        assetMatrix,
        appended,
        new Matrix4(),
      );
      expect(first).not.toEqual(reverse);
      const expected = Matrix4.multiplyByPoint(
        effective,
        new Cartesian3(0.5, 0.5, 0.5),
        new Cartesian3(),
      );
      expect(p.boundingSphere.center).toEqualEpsilon(expected, 1e-12);
      const moved = Matrix4.fromTranslation(new Cartesian3(-0.5, 0.7, 1.1));
      p.modelMatrix = moved;
      const immediate = BoundingSphere.clone(p.boundingSphere);
      const next = Matrix4.multiplyTransformation(
        moved,
        assetMatrix,
        new Matrix4(),
      );
      expect(immediate.center).toEqualEpsilon(
        Matrix4.multiplyByPoint(
          next,
          new Cartesian3(0.5, 0.5, 0.5),
          new Cartesian3(),
        ),
        1e-12,
      );
      expect(p._gpu.command.modelMatrix).toEqual(effective);
    } finally {
      release();
      scene.destroyForSpecs();
    }
  });

  for (const malformed of [false, true]) {
    it(`reports ${malformed ? "invalid authored placement even when application placement exists" : "missing legacy placement"} through the load error`, async function () {
      const scene = createIdleScene();
      const { url, release } = await createPagedSceneFixture([root()], {
        localToFixed: malformed
          ? Matrix4.toArray(Matrix4.fromScale(new Cartesian3(-1, 1, 1)))
          : undefined,
      });
      try {
        const p = scene.primitives.add(
          new SceneGISGaussianPagedPrimitive({
            url,
            modelMatrix: malformed ? Matrix4.IDENTITY : undefined,
          }),
        );
        await tickUntil(scene, () => p.error !== undefined);
        expect(p.state).toBe("failed");
        expect(p.error.message).toMatch(
          malformed ? /localToFixed.*proper rigid/ : /placement requires/,
        );
        expect(p.ready).toBeFalse();
        expect(p.boundingSphere).toBeUndefined();
        expect(p._gpu).toBeUndefined();
      } finally {
        release();
        scene.destroyForSpecs();
      }
    });
  }
});
