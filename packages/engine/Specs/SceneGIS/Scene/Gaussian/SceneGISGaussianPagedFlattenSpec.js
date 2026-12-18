import {
  BoundingSphere,
  Cartesian3,
  Matrix4,
  PolygonHierarchy,
} from "@cesium/core";
import {
  ClippingPlane,
  ClippingPlaneCollection,
  Globe,
  PrimitiveCollection,
  SceneGISGaussianPagedPrimitive,
  SceneGISModelFlatten,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneTransforms,
  Transforms,
} from "../../../../index.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import createPagedSceneFixture from "./createPagedSceneFixture.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Flatten", function () {
  function orient(scene, placement, eye, direction, up) {
    const v = (p) =>
      Cartesian3.normalize(
        Matrix4.multiplyByPointAsVector(
          placement,
          Cartesian3.fromArray(p),
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
    scene.camera.setView({
      destination: point(placement, eye),
      orientation: { direction: v(direction), up: v(up) },
    });
    scene.camera.frustum.near = 0.1;
    scene.camera.frustum.far = 45;
    scene.pickTranslucentDepth = true;
    scene.postProcessStages.fxaa.enabled = false;
    scene.fog.enabled = false;
  }

  function point(placement, xyz) {
    return Matrix4.multiplyByPoint(
      placement,
      Cartesian3.fromArray(xyz),
      new Cartesian3(),
    );
  }

  function rect(x0, y0, x1, y1, holes) {
    return new PolygonHierarchy(
      [
        new Cartesian3(x0, y0, 0),
        new Cartesian3(x1, y0, 0),
        new Cartesian3(x1, y1, 0),
        new Cartesian3(x0, y1, 0),
      ],
      holes,
    );
  }

  function packed(x, y, z, rgb, logScale = 0x3800, radius = 118, leaf = true) {
    const record = new Uint32Array(8);
    new Float32Array(record.buffer, 0, 3).set([x, y, z]);
    record[3] = (3 << 30) | (512 << 20) | (512 << 10) | 512;
    record[4] = (logScale << 16) | logScale;
    record[5] = (255 << 16) | logScale;
    record[6] = (radius << 24) | rgb;
    record[7] = leaf ? 0xffffffff : 0;
    return record;
  }

  function options(url, scene, modelMatrix) {
    return {
      url,
      modelMatrix,
      maximumSelectedSplats: 2,
      requestRender: () => scene.requestRender(),
    };
  }

  function settle(scene, primitive) {
    return pollToPromise(
      () => {
        scene.renderForSpecs();
        if (primitive.error) {
          throw primitive.error;
        }
        return primitive.settled && !scene.defaultView._cameraStartFired;
      },
      { timeout: 12000 },
    ).catch((error) => {
      throw Error(
        `${error.message} (${primitive.state}, geometry ${primitive._gpu?.geometry?.revision}, camera moving ${scene.defaultView._cameraStartFired}): ${JSON.stringify(primitive.statistics)}`,
      );
    });
  }

  function indices(primitive) {
    const result = new Float32Array(primitive.statistics.activeCount);
    primitive._gpu.indices.getBufferData(result);
    return Array.from(result);
  }

  function read(scene, position) {
    return scene.context.readPixels({
      x: Math.floor(position.x),
      y: scene.drawingBufferHeight - Math.floor(position.y) - 1,
      width: 1,
      height: 1,
    });
  }

  it("publishes the constructor flatten and swaps the real Globe blend order only with a current offer", async function () {
    const scene = createScene({
      canvas: createCanvas(128, 128),
      scene3DOnly: true,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
    });
    const { url, release } = await createPagedSceneFixture([
      packed(0, 0, 2, 255),
      packed(0, 0.5, 1, 255 << 16),
    ]);
    const matrix = Transforms.eastNorthUpToFixedFrame(
      Cartesian3.fromDegrees(118.8, 32.05, 300),
    );
    const flatten = new SceneGISModelFlatten({
      modelMatrix: matrix,
      polygonHierarchy: rect(-0.3, -0.2, 0.3, 0.2),
      height: 1,
    });
    try {
      scene.globe = new Globe();
      scene.globe.show = false;
      orient(scene, matrix, [0, -10, 10], [0, 1, -1], [0, 1, 1]);
      const group = scene.primitives.add(
        new PrimitiveCollection({ show: false }),
      );
      const wake = jasmine
        .createSpy("requestRender")
        .and.callFake(() => scene.requestRender());
      const primitive = group.add(
        new SceneGISGaussianPagedPrimitive({
          ...options(url, scene, matrix),
          customShader: flatten,
          requestRender: wake,
        }),
      );
      for (let i = 0; i < 9; i++) {
        scene.requestRender();
        scene.renderForSpecs();
      }
      expect(wake).toHaveBeenCalledTimes(1);
      expect(primitive.state).toBe("new");
      expect(primitive._gpu).toBeUndefined();
      flatten.height = 2;
      scene.renderForSpecs();
      expect(wake).toHaveBeenCalledTimes(1);
      group.show = true;
      scene.requestRender();
      // Capture the first actual L0 frame, before the coordinator can change it.
      let first;
      scene.postRender.addEventListener(() => {
        if (!first && primitive.ready) {
          first = [
            primitive._gpu.geometry?.flatten.height,
            ...indices(primitive),
          ];
        }
      });
      await settle(scene, primitive);
      expect(first).toEqual([2, 1, 0]);
      const gpu = primitive._gpu;
      const sourcePool = gpu.texture;
      const edgeTexture = gpu._flattenTexture;
      const bytes = primitive.statistics.attributeUploadBytes;
      const centerBytes = 3 * 4 * primitive.statistics.poolCapacity;
      expect(primitive.statistics.flattenCenterBytes).toBe(centerBytes);
      expect(primitive.statistics.flattenSelectionBytes).toBe(146);
      expect(edgeTexture.sizeInBytes).toBe(8192);
      const collection = primitive.statistics.collectionVersion;
      const overlap = SceneTransforms.worldToWindowCoordinates(
        scene,
        point(matrix, [0, 0.25, 0.7]),
      );
      scene.requestRender();
      scene.renderForSpecs();
      const redFront = read(scene, overlap);
      expect(redFront[0])
        .withContext(`overlap ${overlap}: ${redFront}`)
        .toBeGreaterThan(redFront[2]);
      const firstBounds = BoundingSphere.clone(primitive.boundingSphere);
      expect(firstBounds).toEqual(gpu.command.boundingVolume);

      let held;
      const worker = primitive._worker;
      const receive = worker.onmessage;
      worker.onmessage = (event) => {
        if (!held && event.data.type === "offer") {
          held = event;
        } else {
          receive(event);
        }
      };
      const send = spyOn(worker, "postMessage").and.callThrough();
      flatten.height = -0.5;
      expect(primitive.settled).toBeFalse();
      await pollToPromise(
        () => {
          scene.renderForSpecs();
          return held !== undefined;
        },
        { timeout: 10000 },
      );
      expect(gpu.geometry.flatten.height).toBe(2);
      expect(primitive.boundingSphere).toEqual(firstBounds);
      expect(indices(primitive)).toEqual([1, 0]);
      flatten.height = -1;
      worker.onmessage = receive;
      receive(held);
      scene.renderForSpecs();
      expect(
        send.calls
          .allArgs()
          .some(
            ([message]) =>
              message.type === "decision" &&
              message.id === held.data.id &&
              !message.accept,
          ),
      ).toBeTrue();
      expect(gpu.geometry.flatten.height).toBe(2);
      expect(primitive.boundingSphere).toEqual(firstBounds);
      await settle(scene, primitive);
      expect(gpu.geometry.flatten.height).toBe(-1);
      expect(indices(primitive)).toEqual([0, 1]);
      scene.requestRender();
      scene.renderForSpecs();
      const blueFront = read(scene, overlap);
      expect(blueFront[2])
        .withContext(`overlap ${overlap}: ${blueFront}`)
        .toBeGreaterThan(blueFront[0]);
      expect(gpu._flattenTexture).toBe(edgeTexture);
      expect(gpu.texture).toBe(sourcePool);
      expect(primitive.statistics.collectionVersion).toBe(collection);
      expect(primitive.statistics.attributeUploadBytes).toBe(bytes);
      expect(primitive.statistics.flattenCenterBytes).toBe(centerBytes);
      expect(primitive.statistics.flattenSelectionBytes).toBe(146);

      const shifted = Matrix4.multiplyByTranslation(
        matrix,
        Cartesian3.UNIT_Z,
        new Matrix4(),
      );
      const beforeShift = BoundingSphere.clone(primitive.boundingSphere);
      primitive.modelMatrix = shifted;
      expect(primitive.boundingSphere).toEqual(beforeShift);
      scene.renderForSpecs();
      expect(gpu.command.modelMatrix).toEqual(matrix);
      expect(primitive.boundingSphere).toEqual(beforeShift);
      await settle(scene, primitive);
      expect(gpu.command.modelMatrix).toEqual(shifted);
      expect(gpu.geometry.flatten.matrix[14]).toEqualEpsilon(1, 1e-6);
      expect(primitive.boundingSphere).toEqual(gpu.command.boundingVolume);
      const beforeLower = BoundingSphere.clone(primitive.boundingSphere);
      flatten.height = -20;
      expect(primitive.boundingSphere).toEqual(beforeLower);
      await settle(scene, primitive);
      const lowered = primitive.boundingSphere;
      expect(lowered.radius).toBeGreaterThan(beforeLower.radius);
      expect(lowered).toEqual(gpu.command.boundingVolume);
      expect(
        Cartesian3.distance(lowered.center, point(matrix, [0, 0, -20])),
      ).toBeLessThan(lowered.radius);

      const beforeClear = BoundingSphere.clone(lowered);
      primitive.modelMatrix = matrix;
      primitive.customShader = undefined;
      expect(primitive.boundingSphere).toEqual(beforeClear);
      await settle(scene, primitive);
      expect(gpu.geometry.flatten).toBeUndefined();
      expect(indices(primitive)).toEqual([1, 0]);
      expect(edgeTexture.isDestroyed()).toBeTrue();
      expect(primitive.statistics.flattenCenterBytes).toBe(0);
      expect(primitive.statistics.flattenSelectionBytes).toBe(0);
      expect(primitive.boundingSphere).toEqual(
        BoundingSphere.transform(primitive._bounds, matrix),
      );
      scene.renderForSpecs();
      const settledFrame = scene.frameState.frameNumber;
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBe(settledFrame);
      expect(group.remove(primitive)).toBeTrue();
      expect(flatten.isDestroyed()).toBeFalse();
    } finally {
      release();
      scene.destroyForSpecs();
      flatten.destroy();
    }
  });

  it("requests and publishes detail for a Planar root outside the footprint with only one child inside", async function () {
    const scene = createScene({
      canvas: createCanvas(128, 128),
      scene3DOnly: true,
      requestRenderMode: true,
    });
    const root = packed(1.6, 0, 12, 255, 0x3800, 118, false);
    const { url, release } = await createPagedSceneFixture([root], {
      children: [
        packed(0, 0, 12, 255, 0xbc00),
        packed(1, 0, 12, 255 << 16, 0xbc00),
      ],
      cell: [0, 0, 3],
    });
    const matrix = Matrix4.fromTranslation(
      new Cartesian3(20000000, -30000000, 200),
    );
    const inverse = Matrix4.inverseTransformation(matrix, new Matrix4());
    const flatten = new SceneGISModelFlatten({
      modelMatrix: matrix,
      polygonHierarchy: rect(-0.6, -0.5, 1.35, 0.5, [
        rect(0.7, -0.2, 1.2, 0.2),
      ]),
      height: 0,
    });
    try {
      scene._initializeWorld(
        new SceneGISPlanarWorld({
          coordinateSystem: new SceneGISPlanarCoordinateSystem({
            extent: new SceneGISPlanarExtent({
              minimumX: 19999000,
              maximumX: 20001000,
              minimumY: -30001000,
              maximumY: -29999000,
            }),
          }),
          maximumLevel: 0,
        }),
      );
      scene.world.show = false;
      orient(scene, matrix, [0, -8, 0], [0, 1, 0], [0, 0, 1]);
      const primitive = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive(options(url, scene, matrix)),
      );
      const visible = SceneTransforms.worldToWindowCoordinates(
        scene,
        point(matrix, [0, 0, 0]),
      );
      const hole = SceneTransforms.worldToWindowCoordinates(
        scene,
        point(matrix, [1, 0, 0]),
      );
      await settle(scene, primitive);
      expect(primitive.statistics.activeCount).toBe(1);
      expect(primitive.statistics.responses).toBe(0);
      expect(scene.pickPosition(visible)).toBeUndefined();
      const pool = primitive._gpu.texture;
      const sourceBounds = BoundingSphere.clone(primitive.boundingSphere);

      primitive.customShader = flatten;
      expect(primitive.boundingSphere).toEqual(sourceBounds);
      await settle(scene, primitive);
      expect(primitive.statistics.activeCount).toBe(2);
      expect(primitive.statistics.responses).toBe(1);
      expect(primitive.statistics.responseBytes).toBe(56);
      expect(primitive.statistics.flattenSelectionBytes).toBe(73);
      expect(primitive._gpu.texture).toBe(pool);
      const hit = scene.pickPosition(visible);
      expect(hit).toBeDefined();
      expect(primitive.boundingSphere).toEqual(
        primitive._gpu.command.boundingVolume,
      );
      expect(
        Cartesian3.distance(primitive.boundingSphere.center, hit),
      ).toBeLessThan(primitive.boundingSphere.radius);
      const local = Matrix4.multiplyByPoint(inverse, hit, new Cartesian3());
      expect(local.z).toEqualEpsilon(0, 0.2);
      expect(scene.pickPosition(hole)).toBeUndefined();

      primitive.clippingPlanes = new ClippingPlaneCollection({
        planes: [new ClippingPlane(Cartesian3.UNIT_Z, -0.25)],
      });
      scene.renderForSpecs();
      expect(scene.pickPosition(visible)).toBeUndefined();
      primitive.clippingPlanes = undefined;
      scene.renderForSpecs();
      expect(scene.pickPosition(visible)).toBeDefined();

      flatten.enabled = false;
      await settle(scene, primitive);
      expect(primitive.statistics.activeCount).toBe(1);
      expect(scene.pickPosition(visible)).toBeUndefined();
      expect(primitive._gpu.texture).toBe(pool);
      expect(primitive.boundingSphere).toEqual(sourceBounds);
    } finally {
      release();
      scene.destroyForSpecs();
      flatten.destroy();
    }
  });
});
