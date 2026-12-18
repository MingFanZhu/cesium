import { Cartesian3, Color, Matrix4 } from "@cesium/core";
import {
  ClippingPlane,
  ClippingPlaneCollection,
  Globe,
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneGISVideoProjection,
  SceneTransforms,
  Transforms,
} from "../../../../index.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import createPagedSceneFixture from "./createPagedSceneFixture.js";

function splat(center, scale, rgb, support, leaf = true) {
  const words = new Uint32Array(8);
  new Float32Array(words.buffer, 0, 3).set(center);
  words[3] = (3 << 30) | (512 << 20) | (512 << 10) | 512;
  words[4] = (scale[1] << 16) | scale[0];
  words[5] = (255 << 16) | scale[2];
  words[6] = (support << 24) | rgb;
  words[7] = leaf ? 0xffffffff : 0;
  return words;
}

function point(matrix, x, y, z) {
  return Matrix4.multiplyByPoint(
    matrix,
    new Cartesian3(x, y, z),
    new Cartesian3(),
  );
}

function vector(matrix, x, y, z) {
  return Matrix4.multiplyByPointAsVector(
    matrix,
    new Cartesian3(x, y, z),
    new Cartesian3(),
  );
}

function pixel(scene, matrix, x) {
  scene.requestRender();
  scene.renderForSpecs();
  const p = SceneTransforms.worldToWindowCoordinates(
    scene,
    point(matrix, x, 8, 1.5),
  );
  return [
    ...scene.context.readPixels({
      x: Math.floor(p.x),
      y: scene.drawingBufferHeight - Math.floor(p.y) - 1,
      width: 1,
      height: 1,
    }),
  ];
}

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Projection", function () {
  for (const globe of [false, true]) {
    it(`uses admitted projector-only detail, real depth and ordered media in ${globe ? "Globe" : "Planar"}`, async function () {
      const scene = createScene({
        canvas: createCanvas(128, 128),
        scene3DOnly: true,
        requestRenderMode: true,
        msaaSamples: 1,
      });
      const wall = splat([6, 8, 1.5], [0x398c, 0xc200, 0x398c], 255, 116);
      const coarse = splat(
        [3, 4, 2.5],
        [0xc000, 0xc200, 0xc000],
        255,
        112,
        false,
      );
      const fine = splat([3, 4, 1.5], [0xbe00, 0xc200, 0xbe00], 255, 108);
      const offset = splat([2.4, 4, 2.8], [0xc000, 0xc200, 0xc000], 255, 108);
      const { url, release } = await createPagedSceneFixture([coarse, wall], {
        children: [fine, offset],
        width: 16,
        residual: [128, 128, 76, 234, 230, 235],
      });
      let placement;
      let stage;
      let video;
      let stream;
      try {
        if (globe) {
          scene.globe = new Globe();
          placement = Transforms.eastNorthUpToFixedFrame(
            Cartesian3.fromDegrees(118.8, 32.05, 300),
          );
        } else {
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
          placement = Matrix4.fromTranslation(new Cartesian3(300, 400, 10));
        }
        scene.world.show = false;
        scene.environmentEffects.enabled = false;
        scene.highDynamicRange = false;
        scene.logarithmicDepthBuffer = false;
        scene.postProcessStages.fxaa.enabled = false;
        const eye = point(placement, 6, 0, 1.5);
        const direction = vector(placement, 0, 1, 0);
        const up = vector(placement, 0, 0, 1);
        const camera = scene.camera;
        camera.setView({ destination: eye, orientation: { direction, up } });
        camera.frustum.fov = 0.44;
        camera.frustum.near = 0.1;
        camera.frustum.far = 30;
        const primitive = scene.primitives.add(
          new SceneGISGaussianPagedPrimitive({
            url,
            modelMatrix: placement,
            maximumSelectedSplats: 3,
            requestRender: () => scene.requestRender(),
          }),
        );
        const until = (condition) =>
          pollToPromise(
            () => {
              scene.renderForSpecs();
              if (primitive.error) {
                throw primitive.error;
              }
              if (stage?.error) {
                throw stage.error;
              }
              return condition();
            },
            { timeout: 15000 },
          ).catch((error) => {
            throw new Error(
              `${error.message}: ${JSON.stringify(primitive.statistics)}`,
            );
          });
        const settled = () =>
          primitive.settled && !scene.defaultView._cameraStartFired;
        await until(settled);
        expect(primitive.statistics.activeCount).toBe(2);
        expect(primitive.statistics.responses).toBe(0);
        const source = pixel(scene, placement, 6.95);
        expect(source[0]).toBeGreaterThan(100);
        const pool = primitive._gpu.texture;
        const viewport = createCanvas(64, 40);
        const ctx = viewport.getContext("2d");
        ctx.fillStyle = "lime";
        ctx.fillRect(0, 0, 64, 40);
        const image = new Image();
        image.src = viewport.toDataURL();
        await image.decode();
        const view = (x) => ({
          position: point(placement, x, 0, 1.5),
          direction: vector(placement, 6 - x, 8, 0),
          up,
        });
        const args = {
          ...view(0),
          scene,
          world: scene.world,
          terrain: false,
          gaussianTargets: [primitive, primitive],
          horizontalAngle: 0.85,
          verticalAngle: 0.52,
          near: 0.15,
          distance: 20,
          resolution: 96,
          depthBias: 0.16,
          image,
        };
        const worker = primitive._worker;
        let late;
        const pipeline = worker.onmessage;
        if (!globe) {
          worker.onmessage = (event) => {
            const m = event.data;
            if (!late && m.type === "offer" && m.target > m.base) {
              late = event;
            } else {
              pipeline(event);
            }
          };
        }
        stage = scene.postProcessStages.add(new SceneGISVideoProjection(args));
        expect(stage.gaussianTargets).toEqual([primitive]);
        if (!globe) {
          await until(() => !!late);
          expect(stage.projectionReady).toBeFalse();
          expect(primitive.statistics.activeCount).toBe(2);
          const send = spyOn(worker, "postMessage").and.callThrough();
          const originalCollection = primitive.statistics.collectionVersion;
          stage.setView(view(0.22));
          scene.renderForSpecs();
          worker.onmessage = pipeline;
          pipeline(late);
          scene.renderForSpecs();
          expect(
            send.calls
              .allArgs()
              .some(
                ([m]) =>
                  m.type === "decision" && m.id === late.data.id && !m.accept,
              ),
          ).toBeTrue();
          expect(primitive.statistics.collectionVersion).toBe(
            originalCollection,
          );
          expect(stage.projectionReady).toBeFalse();
          stage.setView(view(0));
        }
        const projected = () => stage.projectionReady && settled();
        await until(projected);
        expect(primitive.statistics.activeCount).toBe(3);
        expect(primitive.statistics.responses).toBe(1);
        expect(primitive.statistics.responseBytes).toBe(56);
        const capture = stage._observer.commands.find(
          (c) => c._sceneGISGaussianObserver,
        );
        expect(capture.instanceCount).toBe(3);
        expect(capture).not.toBe(primitive._gpu.command);
        expect(stage._observer.depth.drawCount).toBe(1);
        expect(scene.camera).toBe(camera);
        expect(camera.positionWC).toEqualEpsilon(eye, 1e-7);
        expect(primitive._gpu.texture).toBe(pool);
        const blocked = pixel(scene, placement, 6);
        const lit = pixel(scene, placement, 6.95);
        expect(blocked[0])
          .withContext(`blocked ${blocked}; lit ${lit}`)
          .toBeGreaterThan(blocked[1]);
        expect(lit[1]).withContext(`lit ${lit}`).toBeGreaterThan(lit[0]);

        if (!globe) {
          const stats = primitive.statistics;
          const program = primitive._gpu.command.shaderProgram;
          stage.opacity = 0.5;
          const halfMedia = pixel(scene, placement, 6.95);
          primitive.color = Color.CYAN;
          const tinted = pixel(scene, placement, 6.95);
          expect(halfMedia[0]).toBeGreaterThan(80);
          expect(tinted[0]).toBe(0);
          expect(tinted[1]).toEqualEpsilon(halfMedia[1], 1);
          primitive.color = Color.WHITE.withAlpha(0.25);
          stage.opacity = 1;
          const faint = pixel(scene, placement, 6);
          expect(faint[1]).withContext(`faint ${faint}`).toBeGreaterThan(25);
          expect(faint[1]).toBeGreaterThan(faint[0]);
          primitive.color = Color.WHITE;
          const restored = pixel(scene, placement, 6);
          expect(restored).toEqual(blocked);
          expect(primitive._gpu.command.shaderProgram).toBe(program);
          expect(stage.projectionReady).toBeTrue();
          for (const key of [
            "orderVersion",
            "collectionVersion",
            "evaluations",
            "responses",
          ]) {
            expect(primitive.statistics[key]).withContext(key).toBe(stats[key]);
          }
        }

        primitive.clippingPlanes = new ClippingPlaneCollection({
          planes: [new ClippingPlane(Cartesian3.UNIT_Y, -6)],
        });
        await until(projected);
        const unblocked = pixel(scene, placement, 6);
        expect(unblocked[1])
          .withContext(`unblocked ${unblocked}`)
          .toBeGreaterThan(unblocked[0]);
        primitive.clippingPlanes = undefined;
        await until(projected);
        expect(pixel(scene, placement, 6)[0]).toBeGreaterThan(130);

        if (!globe) {
          const { collectionVersion, coverageRevision } = primitive.statistics;
          stage.setView({ ...view(0), distance: 19 });
          scene.renderForSpecs();
          expect(stage.projectionReady).toBeFalse();
          await until(() => stage.projectionReady);
          expect(primitive.statistics.collectionVersion).toBe(
            collectionVersion,
          );
          expect(primitive.statistics.coverageRevision).toBeGreaterThan(
            coverageRevision,
          );
          expect(primitive.statistics.responses).toBe(1);
        }

        if (globe) {
          const colorFrame = (color) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 64, 40);
          };
          colorFrame("blue");
          stream = viewport.captureStream(0);
          video = document.createElement("video");
          video.muted = true;
          video.srcObject = stream;
          const frame = () =>
            new Promise((resolve) => {
              video.requestVideoFrameCallback(resolve);
              stream.getVideoTracks()[0].requestFrame();
            });
          const first = frame();
          await video.play();
          await first;
          const layer = scene.postProcessStages.add(
            new SceneGISVideoProjection({
              ...args,
              image: undefined,
              video,
            }),
          );
          await until(() => layer.projectionReady && stage.projectionReady);
          expect(primitive.statistics.activeCount).toBe(3);
          expect(primitive.statistics.responses).toBe(1);
          const blue = pixel(scene, placement, 6.95);
          expect(blue[2]).toBeGreaterThan(blue[1]);
          colorFrame("yellow");
          await frame();
          await until(() => {
            const changed = pixel(scene, placement, 6.95);
            return changed[0] > changed[2] && changed[1] > changed[2];
          });
          video.pause();
          const paused = pixel(scene, placement, 6.95);
          colorFrame("red");
          stream.getVideoTracks()[0].requestFrame();
          expect(pixel(scene, placement, 6.95)).toEqual(paused);
          const depth = layer._observer.depth;
          const texture = layer._observer.media.texture;
          expect(scene.postProcessStages.remove(layer)).toBeTrue();
          expect(depth.isDestroyed()).toBeTrue();
          expect(texture.isDestroyed()).toBeTrue();
          expect(video.srcObject).toBe(stream);
          await until(() => stage.projectionReady);
          expect(pixel(scene, placement, 6.95)[1]).toBeGreaterThan(100);
        }
        const depth = stage._observer.depth;
        expect(scene.postProcessStages.remove(stage)).toBeTrue();
        stage = undefined;
        expect(depth.isDestroyed()).toBeTrue();
        await until(
          () => primitive.settled && primitive.statistics.activeCount === 2,
        );
        const restored = pixel(scene, placement, 6.95);
        expect(primitive._gpu.command.shaderProgram).toBe(
          primitive._gpu.program,
        );
        expect(restored).toEqual(source);
        expect(primitive._gpu.texture).toBe(pool);
      } finally {
        video?.pause();
        stream?.getTracks().forEach((track) => track.stop());
        release();
        scene.destroyForSpecs();
      }
    });
  }
});
