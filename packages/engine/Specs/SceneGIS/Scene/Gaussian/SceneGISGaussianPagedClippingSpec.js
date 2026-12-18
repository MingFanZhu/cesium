import {
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  Matrix4,
  Quaternion,
} from "@cesium/core";
import {
  ClippingPlane,
  ClippingPlaneCollection,
  ClippingPolygon,
  ClippingPolygonCollection,
  Globe,
  PerInstanceColorAppearance,
  Primitive,
  Resource,
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneTransforms,
  Transforms,
} from "../../../../index.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import servePagedBootstrapFixture from "./servePagedBootstrapFixture.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Clipping", function () {
  function options(matrix, requestRender) {
    return {
      url: new Resource({
        url: "fixtures/paged-section/entry.json",
        headers: { "X-Paged-Test": "bootstrap" },
      }),
      modelMatrix: matrix,
      maximumSelectedSplats: 1,
      requestRender,
    };
  }

  async function serveTiltedRoot(entry) {
    // One SG-Paged2 root with an oriented anisotropic covariance and no finer levels.
    const member = new Uint32Array(16);
    member.set([0, 0, 1, 1]);
    const q = Quaternion.fromAxisAngle(Cartesian3.UNIT_Z, Math.PI / 4);
    const quantize = (value) => Math.round((0.5 + value / Math.SQRT2) * 1023);
    member[7] =
      (3 << 30) | (quantize(q.z) << 20) | (quantize(q.y) << 10) | quantize(q.x);
    member[8] = (0xbc00 << 16) | 0x3800; // log scale X 0.5, Y -1.0
    member[9] = (255 << 16) | 0xb800; // opaque red, log scale Z -0.5
    member[10] = (124 << 24) | 255;
    member[14] = 65537;
    const stream = new Blob([member])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const blocks = new Uint8Array(bytes.length + 4);
    new DataView(blocks.buffer).setUint32(0, bytes.length, true);
    blocks.set(bytes, 4);
    const directory = new Uint8Array(Uint32Array.of(0, blocks.length).buffer);
    return servePagedBootstrapFixture(
      entry,
      {
        format: "sg-paged-2",
        roots: 1,
        nodes: 1,
        height: 1,
        grid: [{ width: 4, low: [0, 0, 0], high: [0, 0, 0], base: 0 }],
        payload: "cuts.bin",
        residualRows: "ranges.bin",
        residualStride: 6,
      },
      directory,
      blocks,
    );
  }

  it("owns constructor collections and releases replaced, cleared and final bindings", function () {
    const wake = jasmine.createSpy("wake");
    const first = new ClippingPlaneCollection();
    const second = new ClippingPlaneCollection();
    const polygons = new ClippingPolygonCollection();
    const config = options(Matrix4.IDENTITY, wake);
    const primitive = new SceneGISGaussianPagedPrimitive({
      ...config,
      clippingPlanes: first,
      clippingPolygons: polygons,
    });
    expect(primitive.clippingPlanes).toBe(first);
    expect(primitive.clippingPolygons).toBe(polygons);
    expect(
      () =>
        new SceneGISGaussianPagedPrimitive({
          ...config,
          clippingPlanes: first,
        }),
    ).toThrowDeveloperError();
    primitive.clippingPlanes = first;
    expect(wake).not.toHaveBeenCalled();
    primitive.clippingPlanes = second;
    expect(first.isDestroyed()).toBeTrue();
    primitive.clippingPlanes = undefined;
    expect(second.isDestroyed()).toBeTrue();
    expect(wake).toHaveBeenCalledTimes(2);
    primitive.destroy();
    expect(polygons.isDestroyed()).toBeTrue();
  });

  for (const planar of [false, true]) {
    it(`clips a single oriented root and replays its actual ${planar ? "Planar" : "Globe"} navigation depth`, async function () {
      const scene = createScene({
        canvas: createCanvas(128, 128),
        scene3DOnly: true,
        requestRenderMode: true,
      });
      const transform = planar
        ? Matrix4.fromTranslation(new Cartesian3(20000000, -30000000, 200))
        : Transforms.eastNorthUpToFixedFrame(
            Cartesian3.fromDegrees(118.8, 32.05, 300),
          );
      const placementInverse = Matrix4.inverseTransformation(
        transform,
        new Matrix4(),
      );
      const point = (x, y, z) =>
        Matrix4.multiplyByPoint(
          transform,
          new Cartesian3(x, y, z),
          new Cartesian3(),
        );
      const vector = (v) =>
        Matrix4.multiplyByPointAsVector(transform, v, new Cartesian3());
      const config = options(transform, () => scene.requestRender());
      const release = await serveTiltedRoot(config.url.url);
      try {
        if (planar) {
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
        } else {
          scene.globe = new Globe();
          scene.globe.show = false;
          scene.highDynamicRange = true;
        }
        scene.fog.enabled = false;
        scene.postProcessStages.fxaa.enabled = false;
        const cameraStopped = jasmine.createSpy("camera moveEnd");
        scene.camera.moveEnd.addEventListener(cameraStopped);
        scene.camera.setView({
          destination: point(0, -12, 0),
          orientation: {
            direction: vector(Cartesian3.UNIT_Y),
            up: vector(Cartesian3.UNIT_Z),
          },
        });
        scene.camera.frustum.near = 0.1;
        scene.camera.frustum.far = 100;
        const primitive = scene.primitives.add(
          new SceneGISGaussianPagedPrimitive(config),
        );
        function board(y, color) {
          return scene.primitives.add(
            new Primitive({
              asynchronous: false,
              geometryInstances: new GeometryInstance({
                geometry: BoxGeometry.fromDimensions({
                  dimensions: new Cartesian3(8, 1, 8),
                  vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
                }),
                modelMatrix: Matrix4.multiplyByTranslation(
                  transform,
                  new Cartesian3(0, y, 0),
                  new Matrix4(),
                ),
                attributes: {
                  color: ColorGeometryInstanceAttribute.fromColor(color),
                },
              }),
              appearance: new PerInstanceColorAppearance({
                flat: true,
                translucent: false,
              }),
            }),
          );
        }
        board(4, Color.BLUE);
        const blocker = board(-3, Color.GREEN);
        blocker.show = false;
        await pollToPromise(
          () => {
            scene.renderForSpecs();
            if (primitive.error) {
              throw primitive.error;
            }
            return primitive.settled && cameraStopped.calls.any();
          },
          { timeout: 15000 },
        );
        const render = () => {
          scene.requestRender();
          scene.renderForSpecs();
          expect(primitive.error).toBeUndefined();
        };
        const at = (x, z) =>
          SceneTransforms.worldToWindowCoordinates(scene, point(x, 0, z));
        const left = at(-0.85, 0.35);
        const right = at(0.85, -0.35);
        const rgba = (position) =>
          scene.context.readPixels({
            x: Math.floor(position.x),
            y: scene.drawingBufferHeight - Math.floor(position.y) - 1,
            width: 1,
            height: 1,
          });
        const depth = (position) => {
          const hit = scene.pickPosition(position);
          expect(hit).toBeDefined();
          return Matrix4.multiplyByPoint(
            placementInverse,
            hit,
            new Cartesian3(),
          ).y;
        };
        const send = spyOn(primitive._worker, "postMessage").and.callThrough();
        const gpu = primitive._gpu;
        const texture = gpu.texture;
        const command = gpu.command;
        const originalOrder = primitive.statistics.orderVersion;
        const originalCollection = primitive.statistics.collectionVersion;
        render();
        function showsRoot(position) {
          const [red, , blue] = rgba(position);
          return red > blue;
        }
        expect(showsRoot(left)).toBeTrue();
        expect(showsRoot(right)).toBeTrue();
        expect(depth(right)).toEqualEpsilon(3.5, 0.1);
        scene.pickTranslucentDepth = true;
        render();
        // ID picking clears the previous frame's original command list.
        scene.pick(new Cartesian2(right.x, right.y));
        expect(scene.frameState.commandList).not.toContain(command);
        expect(depth(right)).toEqualEpsilon(0, 0.1);

        const plane = new ClippingPlane(Cartesian3.UNIT_X, 0);
        const planes = new ClippingPlaneCollection({
          planes: [plane],
          modelMatrix: Matrix4.fromTranslation(new Cartesian3(0.2, 0, 0)),
          edgeColor: Color.GREEN,
        });
        primitive.clippingPlanes = planes;
        scene.renderForSpecs(); // The setter wakes this request-render scene.
        expect(showsRoot(left)).toBeFalse();
        expect(showsRoot(right)).toBeTrue();
        expect(depth(left)).toEqualEpsilon(3.5, 0.1);
        expect(depth(right)).toEqualEpsilon(0, 0.1);
        const section = command.shaderProgram;
        const planesTexture = planes.texture;
        // Both rays cross the billboard at Y=0. The oriented covariance puts
        // their density maxima on opposite sides of the Y=0.25 plane.
        plane.normal = Cartesian3.UNIT_Y;
        plane.distance = -0.25;
        render();
        expect(showsRoot(left)).toBeFalse();
        expect(showsRoot(right)).toBeTrue();
        expect(depth(left)).toEqualEpsilon(3.5, 0.1);
        expect(depth(right)).toEqualEpsilon(0, 0.1);
        plane.normal = Cartesian3.UNIT_X;
        plane.distance = 0;
        planes.edgeWidth = 100;
        render();
        const edge = rgba(right);
        expect(edge[1]).toBeGreaterThan(25);
        primitive.color = Color.RED;
        render();
        expect(rgba(right)).toEqual(edge);
        primitive.color = Color.WHITE;
        planes.edgeWidth = 0;
        blocker.show = true;
        render();
        expect(depth(right)).toEqualEpsilon(-3.5, 0.1);
        blocker.show = false;

        plane.distance = -10;
        render();
        expect(showsRoot(right)).toBeFalse();
        expect(command.shaderProgram).toBe(section);
        expect(planes.texture).toBe(planesTexture);
        planes.add(new ClippingPlane(Cartesian3.UNIT_X, 10));
        render();
        expect(showsRoot(left)).toBeTrue();
        planes.unionClippingRegions = true;
        render();
        expect(showsRoot(left)).toBeFalse();
        primitive.clippingPlanes = undefined;
        expect(planes.isDestroyed()).toBeTrue();

        const polygon = new ClippingPolygon({
          positions: [
            point(0, -2, 0),
            point(4, -2, 0),
            point(4, 2, 0),
            point(0, 2, 0),
          ],
        });
        const polygons = new ClippingPolygonCollection({ polygons: [polygon] });
        primitive.clippingPolygons = polygons;
        render();
        expect(showsRoot(left)).toBeTrue();
        expect(showsRoot(right)).toBeFalse();
        expect(depth(right)).toEqualEpsilon(3.5, 0.1);
        const clippingTexture =
          primitive._clippingState.data?.polygonEdgeTexture ??
          polygons._sceneGISPlanarClipping.texture;
        expect(clippingTexture.isDestroyed()).toBeFalse();
        polygons.inverse = true;
        render();
        expect(showsRoot(left)).toBeFalse();
        expect(showsRoot(right)).toBeTrue();
        expect(depth(left)).toEqualEpsilon(3.5, 0.1);
        expect(depth(right)).toEqualEpsilon(0, 0.1);
        expect(
          primitive._clippingState.data?.polygonEdgeTexture ??
            polygons._sceneGISPlanarClipping.texture,
        ).toBe(clippingTexture);
        const next = new ClippingPolygon({
          positions: polygon.positions,
          holes: [
            [
              point(0.2, -1.5, 0),
              point(2, -1.5, 0),
              point(2, 1.5, 0),
              point(0.2, 1.5, 0),
            ],
          ],
        });
        polygons.remove(polygon);
        polygons.add(next);
        render();
        expect(showsRoot(right)).toBeFalse();
        expect(depth(right)).toEqualEpsilon(3.5, 0.1);
        const updatedTexture =
          primitive._clippingState.data?.polygonEdgeTexture ??
          polygons._sceneGISPlanarClipping.texture;
        expect(clippingTexture.isDestroyed()).toBeTrue();
        primitive.clippingPolygons = undefined;
        expect(updatedTexture.isDestroyed()).toBeTrue();
        expect(polygons.isDestroyed()).toBeTrue();
        render();
        expect(showsRoot(left)).toBeTrue();
        expect(showsRoot(right)).toBeTrue();
        expect(command.shaderProgram).toBe(gpu.program);
        expect(command.renderState.depthMask).toBeFalse();
        expect(gpu.texture).toBe(texture);
        expect(primitive.statistics.orderVersion).toBe(originalOrder);
        expect(primitive.statistics.collectionVersion).toBe(originalCollection);
        expect(send.calls.allArgs().map(([message]) => message.type)).toEqual(
          [],
        );

        const dispose = Array.from(gpu._variants.values(), (program) =>
          spyOn(program, "destroy").and.callThrough(),
        );
        expect(scene.primitives.remove(primitive)).toBeTrue();
        expect(texture.isDestroyed()).toBeTrue();
        for (const destroy of dispose) {
          expect(destroy).toHaveBeenCalledTimes(1);
        }
      } finally {
        release();
        scene.destroyForSpecs();
      }
    });
  }
});
