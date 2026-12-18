import {
  BoxGeometry,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  Matrix4,
  PolygonHierarchy,
} from "@cesium/core";
import {
  SceneGISGaussianSegmentedPrimitive,
  Transforms,
  SceneGISPlanarWorld,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  Primitive,
  PerInstanceColorAppearance,
  SceneTransforms,
  ClippingPlane,
  ClippingPlaneCollection,
  ClippingPolygon,
  ClippingPolygonCollection,
  SceneGISModelFlatten,
} from "../../../index.js";
import { createFrozenFinalA4Bytes } from "./Gaussian/SceneGISGaussianSegmentedGlobalA4Fixture.js";
import { createMacroChunkRuntimeManifest } from "../../../Source/SceneGIS/Core/_private/Gaussian/_SceneGISGaussianManifest.js";
import createScene from "../../../../../Specs/createScene.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISGaussianSegmentedRendering", function () {
  let scene, primitive;
  afterEach(async function () {
    if (primitive && !primitive.isDestroyed()) {
      if (!scene.isDestroyed()) {
        scene.primitives.remove(primitive);
      }
      await pollToPromise(() => primitive.isDestroyed(), { timeout: 10000 });
    }
    if (scene && !scene.isDestroyed()) {
      scene.destroyForSpecs();
    }
    scene = primitive = undefined;
  });

  function payloads() {
    const fixture = createFrozenFinalA4Bytes();
    const manifest = createMacroChunkRuntimeManifest({
      byteLength: fixture.mci.length,
      checksum: new DataView(fixture.mci.buffer).getUint32(24, true),
    });
    return new Map([
      ["scene.mcl.json", new TextEncoder().encode(JSON.stringify(manifest))],
      ["scene.mci", fixture.mci],
      ...fixture.packs,
    ]);
  }

  function options(modelMatrix) {
    const files = payloads();
    return {
      url: "https://gaussian.test/scene.mcl.json",
      modelMatrix,
      maximumSelectedSplats: 100000,
      maximumCoverageSlots: 1000,
      maximumCpuBytes: 128 * 1024 ** 2,
      maximumGpuBytes: 128 * 1024 ** 2,
      maximumCpuPageBytes: 16 * 1024 ** 2,
      replacementCpuEscrowBytes: 8 * 1024 ** 2,
      maximumGpuPageBytes: 16 * 1024 ** 2,
      replacementGpuEscrowBytes: 8 * 1024 ** 2,
      maximumSortWorkingSetBytes: 16 * 1024 ** 2,
      usePersistentCache: false,
      minimumLeafLogicalLevel: 0,
      refineErrorPixels: 1,
      coarsenErrorPixels: 0.5,
      _fetchFunction: async (request) => {
        const file = files.get(new URL(request.url).pathname.slice(1));
        if (!file) {
          throw new Error(`Unknown fixture ${request.url}`);
        }
        if (request.start !== undefined) {
          const range = file.slice(request.start, request.end + 1);
          return {
            status: 206,
            headers: {
              "content-range": `bytes ${request.start}-${request.end}/${file.length}`,
            },
            arrayBuffer: range.buffer,
          };
        }
        return { status: 200, headers: {}, arrayBuffer: file.slice().buffer };
      },
    };
  }

  it("blends captured mid-gray in linear space before LDR display", async function () {
    scene = createScene({ canvas: createCanvas(65, 65), scene3DOnly: true });
    scene.camera.setView({
      destination: new Cartesian3(11.011764526367188, -65, 11.011764526367188),
      orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
    });
    primitive = scene.primitives.add(
      new SceneGISGaussianSegmentedPrimitive(options(Matrix4.IDENTITY)),
    );
    await pollToPromise(
      () => {
        scene.renderForSpecs();
        if (primitive.error) {
          throw primitive.error;
        }
        return primitive.state === "READY";
      },
      { timeout: 15000 },
    );

    function sample(tint, background) {
      primitive.color = Color.fromAlpha(tint, 0.5);
      scene.backgroundColor = background;
      scene.renderForSpecs();
      return scene.context.readPixels({ x: 32, y: 32, width: 1, height: 1 });
    }
    // Black splats over white give the transmittance of all overlapping layers.
    const blackOnWhite = sample(Color.BLACK, Color.WHITE);
    const coverage = 1 - Math.pow(blackOnWhite[0] / 255, scene.gamma);
    expect(coverage).toBeGreaterThan(0.05);
    expect(coverage).toBeLessThan(0.95);

    // The frozen PLY fixture encodes 0.5 in all three capture channels.
    const grayOnBlack = sample(Color.WHITE, Color.BLACK);
    const expected = 255 * 0.5 * Math.pow(coverage, 1 / scene.gamma);
    for (let channel = 0; channel < 3; channel++) {
      expect(Math.abs(grayOnBlack[channel] - expected)).toBeLessThan(2);
    }
  });

  [false, true].forEach((planar) => {
    it(`streams with real Workers, preserves occlusion and releases ${planar ? "planar" : "ENU"} resources`, async function () {
      scene = createScene({ canvas: createCanvas(64, 64), scene3DOnly: true });
      scene.fog.enabled = false;
      scene.skyAtmosphere = scene.skyBox = scene.sun = scene.moon = undefined;
      const transform = planar
        ? Matrix4.fromTranslation(new Cartesian3(20000000, -30000000, 200))
        : Transforms.eastNorthUpToFixedFrame(
            Cartesian3.fromDegrees(0, 35, 500),
          );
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
      }
      const point = (x, y, z) =>
        Matrix4.multiplyByPoint(
          transform,
          new Cartesian3(x, y, z),
          new Cartesian3(),
        );
      const vector = (x, y, z) =>
        Matrix4.multiplyByPointAsVector(
          transform,
          new Cartesian3(x, y, z),
          new Cartesian3(),
        );
      scene.camera.setView({
        destination: point(22, -65, 22),
        orientation: { direction: vector(0, 1, 0), up: vector(0, 0, 1) },
      });
      scene.camera.frustum.near = 0.1;
      scene.camera.frustum.far = 500;
      primitive = scene.primitives.add(
        new SceneGISGaussianSegmentedPrimitive(options(transform)),
      );
      await pollToPromise(
        () => {
          scene.renderForSpecs();
          if (primitive.error) {
            throw primitive.error;
          }
          return (
            primitive.ready &&
            primitive.statistics.mappingWorkerCompletionCount > 0
          );
        },
        { timeout: 15000 },
      );
      expect(primitive.boundingSphere).toBeDefined();
      expect(primitive.statistics.globalSortDispatchCount).toBeGreaterThan(0);
      const renderPixels = () => {
        scene.renderForSpecs();
        return scene.context.readPixels();
      };
      const withSplats = renderPixels();
      primitive.show = false;
      expect(renderPixels()).not.toEqual(withSplats);
      primitive.show = true;
      const blocker = scene.primitives.add(
        new Primitive({
          asynchronous: false,
          geometryInstances: new GeometryInstance({
            geometry: BoxGeometry.fromDimensions({
              dimensions: new Cartesian3(100, 1, 100),
              vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
            attributes: {
              color: ColorGeometryInstanceAttribute.fromColor(Color.RED),
            },
          }),
          modelMatrix: Matrix4.multiplyByTranslation(
            transform,
            new Cartesian3(22, -20, 22),
            new Matrix4(),
          ),
          appearance: new PerInstanceColorAppearance({
            flat: true,
            translucent: false,
          }),
        }),
      );
      const occluded = renderPixels();
      primitive.show = false;
      expect(renderPixels()).toEqual(occluded);
      primitive.show = true;
      blocker.show = false;
      expect(renderPixels()).not.toEqual(occluded);
      const resources = primitive._controller._pageBackend;
      const allocated = primitive.statistics.gpuAtlasAllocatedBytes;
      for (let i = 0; i < 20; i++) {
        scene.renderForSpecs();
      }
      expect(primitive._controller._pageBackend).toBe(resources);
      expect(primitive.statistics.gpuAtlasAllocatedBytes).toBe(allocated);

      // Navigation consumes native translucent depth, independently of color writes.
      if (scene.world) {
        scene.world.show = false;
      }
      const sourcePosition = point(
        11.011764526367188,
        11.011764526367188,
        11.011764526367188,
      );
      const windowPosition = SceneTransforms.worldToWindowCoordinates(
        scene,
        sourcePosition,
      );
      expect(scene.pickTranslucentDepth).toBe(false);
      renderPixels();
      expect(scene.pickPosition(windowPosition)).toBeUndefined();
      scene.pickTranslucentDepth = true;
      const colorBeforePick = renderPixels();
      const controller = primitive._controller;
      const load = spyOn(controller._loader, "update").and.callThrough();
      const select = spyOn(controller, "_observeView").and.callThrough();
      const command = controller._d3.current.command;
      const sortCount = primitive.statistics.globalSortDispatchCount;
      const hit = scene.pickPosition(windowPosition);
      expect(hit).toBeDefined();
      expect(Cartesian3.distance(hit, sourcePosition)).toBeLessThan(2);
      expect(scene.pickPositionWorldCoordinates(windowPosition)).toEqualEpsilon(
        hit,
        1e-6,
      );
      expect(load).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect(primitive.statistics.globalSortDispatchCount).toBe(sortCount);
      expect(primitive.statistics.gpuAtlasAllocatedBytes).toBe(allocated);
      expect(controller._d3.current.command).toBe(command);
      expect(command.renderState.depthMask).toBe(false);
      expect(renderPixels()).toEqual(colorBeforePick);

      blocker.show = true;
      renderPixels();
      const frontHit = Matrix4.multiplyByPoint(
        Matrix4.inverseTransformation(transform, new Matrix4()),
        scene.pickPosition(windowPosition),
        new Cartesian3(),
      );
      expect(frontHit.y).toEqualEpsilon(-20.5, 0.1);
      blocker.show = false;
      primitive.show = false;
      const withoutSplats = renderPixels();
      expect(scene.pickPosition(windowPosition)).toBeUndefined();
      primitive.show = true;
      renderPixels();
      scene.useDepthPicking = false;
      expect(scene.pickPosition(windowPosition)).toBeUndefined();
      scene.useDepthPicking = true;

      const plane = new ClippingPlane(Cartesian3.UNIT_X, -11.5);
      const planes = new ClippingPlaneCollection({ planes: [plane] });
      primitive.clippingPlanes = planes;
      const cutPixels = renderPixels();
      expect(cutPixels).not.toEqual(withoutSplats);
      expect(cutPixels).not.toEqual(colorBeforePick);
      expect(scene.pickPosition(windowPosition)).toBeUndefined();
      const sectionProgram = command.shaderProgram;
      const sectionTexture = planes.texture;
      plane.distance = -1000;
      expect(renderPixels()).toEqual(withoutSplats);
      expect(command.shaderProgram).toBe(sectionProgram);
      expect(planes.texture).toBe(sectionTexture);
      planes.add(new ClippingPlane(Cartesian3.UNIT_X, 1000));
      expect(renderPixels()).toEqual(colorBeforePick);
      planes.unionClippingRegions = true;
      expect(renderPixels()).toEqual(withoutSplats);
      planes.enabled = false;
      expect(renderPixels()).toEqual(colorBeforePick);
      primitive.clippingPlanes = undefined;
      expect(planes.isDestroyed()).toBe(true);

      const polygons = new ClippingPolygonCollection({
        polygons: [
          new ClippingPolygon({
            positions: [
              point(-50, -50, 0),
              point(100, -50, 0),
              point(100, 100, 0),
              point(-50, 100, 0),
            ],
          }),
        ],
      });
      primitive.clippingPolygons = polygons;
      expect(renderPixels()).toEqual(withoutSplats);
      expect(scene.pickPosition(windowPosition)).toBeUndefined();
      polygons.inverse = true;
      expect(renderPixels()).toEqual(colorBeforePick);
      primitive.clippingPolygons = undefined;
      expect(polygons.isDestroyed()).toBe(true);
      expect(renderPixels()).toEqual(colorBeforePick);
      expect(primitive.statistics.globalSortDispatchCount).toBe(sortCount);
      expect(primitive.statistics.gpuAtlasAllocatedBytes).toBe(allocated);

      const flatten = new SceneGISModelFlatten({
        modelMatrix: transform,
        polygonHierarchy: new PolygonHierarchy([
          new Cartesian3(0, 0, 0),
          new Cartesian3(22, 0, 0),
          new Cartesian3(22, 22, 0),
          new Cartesian3(0, 22, 0),
        ]),
        height: -12,
      });
      const waitForFlatten = (height, inverse = false) =>
        pollToPromise(
          () => {
            scene.renderForSpecs();
            if (primitive.error) {
              throw primitive.error;
            }
            const current = controller._d3.current;
            return (
              current &&
              current.flatten?.height === height &&
              (current.flatten?.inverse ?? false) === inverse
            );
          },
          { timeout: 15000 },
        );
      try {
        primitive.customShader = flatten;
        await waitForFlatten(-12);
        const renderResources = controller._renderResources;
        const flattenTexture = renderResources._flattenTexture;
        const flattened = renderPixels();
        expect(flattened).not.toEqual(colorBeforePick);
        expect(scene.pickPosition(windowPosition)).toBeUndefined();
        const projected = point(11.011764526367188, 11.011764526367188, -12);
        const projectedPixel = SceneTransforms.worldToWindowCoordinates(
          scene,
          projected,
        );
        const flattenedHit = scene.pickPosition(projectedPixel);
        expect(flattenedHit).toBeDefined();
        expect(Cartesian3.distance(flattenedHit, projected)).toBeLessThan(3);
        primitive.clippingPlanes = new ClippingPlaneCollection({
          planes: [new ClippingPlane(Cartesian3.UNIT_Z, 0)],
        });
        renderPixels();
        expect(scene.pickPosition(projectedPixel)).toBeUndefined();
        primitive.clippingPlanes = undefined;
        expect(primitive.statistics.globalSortDispatchCount).toBeGreaterThan(
          sortCount,
        );
        expect(primitive.statistics.gpuAtlasAllocatedBytes).toBe(allocated);
        expect(primitive.boundingSphere.radius).toBeGreaterThan(
          controller._sourceBoundingSphere.radius,
        );
        flatten.height = -18;
        await waitForFlatten(-18);
        expect(renderResources._flattenTexture).toBe(flattenTexture);
        expect(renderPixels()).not.toEqual(flattened);
        const orientation = { direction: vector(0, 1, 0), up: vector(0, 0, 1) };
        scene.camera.setView({ destination: point(22, -65, -88), orientation });
        flatten.height = -88;
        await waitForFlatten(-88);
        const lowered = SceneTransforms.worldToWindowCoordinates(
          scene,
          point(11.011764526367188, 11.011764526367188, -88),
        );
        expect(scene.pickPosition(lowered)).toBeDefined();
        scene.camera.setView({ destination: point(22, -65, 22), orientation });
        flatten.height = -18;
        flatten.inverse = true;
        await waitForFlatten(-18, true);
        expect(scene.pickPosition(windowPosition)).toBeDefined();
        flatten.enabled = false;
        await waitForFlatten(undefined);
        const restoredHit = scene.pickPosition(windowPosition);
        expect(restoredHit).toBeDefined();
        expect(Cartesian3.distance(restoredHit, sourcePosition)).toBeLessThan(
          2,
        );
        expect(scene.pickPosition(projectedPixel)).toBeUndefined();
        expect(controller._d3.current.command.shaderProgram).toBe(
          renderResources.getProgram("base"),
        );
      } finally {
        primitive.customShader = undefined;
        flatten.destroy();
      }

      const before = primitive.boundingSphere.center.clone();
      primitive.modelMatrix = Matrix4.multiplyByTranslation(
        transform,
        new Cartesian3(5, 0, 0),
        new Matrix4(),
      );
      expect(
        Cartesian3.distance(before, primitive.boundingSphere.center),
      ).toEqualEpsilon(5, 1e-6);
      expect(scene.context._gl.getError()).toBe(0);
      const flattenTexture = controller._renderResources._flattenTexture;
      scene.primitives.remove(primitive);
      expect(flattenTexture.isDestroyed()).toBe(true);
    });
  });

  it("finishes in-flight Worker cleanup after its Scene is destroyed", async function () {
    scene = createScene({ canvas: createCanvas(32, 32), scene3DOnly: true });
    primitive = scene.primitives.add(
      new SceneGISGaussianSegmentedPrimitive(options(Matrix4.IDENTITY)),
    );
    scene.camera.setView({
      destination: new Cartesian3(22, -65, 22),
      orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
    });
    await pollToPromise(() => {
      scene.renderForSpecs();
      if (primitive.error) {
        throw primitive.error;
      }
      return primitive.statistics.corePreparationBatchDispatchCount > 0;
    });
    scene.destroyForSpecs();
    await pollToPromise(
      () => {
        const error =
          primitive._destroyCleanupError ??
          primitive._controller._d3?._destroyState?.error;
        if (error) {
          throw error;
        }
        return primitive.isDestroyed();
      },
      { timeout: 10000 },
    );
    expect(primitive.statistics.gpuAtlasAllocatedBytes).toBe(0);
    expect(primitive.statistics.cleanupDebtBytes).toBe(0);
  });
});
