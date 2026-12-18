import { Cartesian3, Color, Event, Matrix4 } from "@cesium/core";
import {
  Cesium3DTileset,
  ClippingPlane,
  ClippingPlaneCollection,
  CustomShader,
  Globe,
  Model,
  Resource,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarHeightmapTerrainData,
  SceneGISPlanarWorld,
  SceneGISViewshed,
  SceneGISTemporalAntialiasing,
  Transforms,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISViewshed", function () {
  let scene, world, frame, analysis;
  function setup(globe = false, terrain = false) {
    scene = createScene({ canvas: createCanvas(64, 64) });
    world = globe
      ? new Globe()
      : new SceneGISPlanarWorld({
          coordinateSystem: new SceneGISPlanarCoordinateSystem({
            extent: new SceneGISPlanarExtent({
              minimumX: -64,
              minimumY: -64,
              maximumX: 64,
              maximumY: 64,
            }),
          }),
          maximumLevel: 0,
        });
    scene._initializeWorld(world);
    world.show = terrain;
    scene.postProcessStages.fxaa.enabled = false;
    frame = globe
      ? Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(118, 32, 50))
      : Matrix4.IDENTITY;
    lookAtGround();
  }
  function point(x, y, z) {
    return Matrix4.multiplyByPoint(
      frame,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function vector(x, y, z) {
    return Matrix4.multiplyByPointAsVector(
      frame,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function lookAtGround(x = 0, y = 10, height = 6) {
    scene.camera.setView({
      destination: point(x, y, height),
      orientation: { direction: vector(0, 0, -1), up: vector(0, 1, 0) },
    });
    scene.camera.frustum.near = 0.1;
    scene.camera.frustum.far = 100000;
  }
  function render() {
    scene.renderForSpecs();
  }
  function until(condition) {
    return pollToPromise(
      () => {
        render();
        if (analysis?.error) {
          throw analysis.error;
        }
        return condition();
      },
      { timeout: 20000 },
    );
  }
  function center() {
    render();
    return Array.from(
      scene.context.readPixels({ x: 32, y: 32, width: 1, height: 1 }),
    );
  }
  async function box(x, y, z, scale) {
    const matrix = Matrix4.multiply(
      frame,
      Matrix4.fromTranslation(new Cartesian3(x, y, z)),
      new Matrix4(),
    );
    Matrix4.multiplyByScale(matrix, scale, matrix);
    const model = scene.primitives.add(
      await Model.fromGltfAsync({
        url: "./Data/Models/glTF-2.0/BoxClearcoat/glTF/BoxClearcoat.gltf",
        modelMatrix: matrix,
        incrementallyLoadTextures: false,
      }),
    );
    await until(() => model.ready);
    return model;
  }
  function add(sources, options = {}) {
    analysis = scene.postProcessStages.add(
      new SceneGISViewshed({
        scene,
        world,
        position: point(0, -10, 2),
        direction: vector(0, 1, 0),
        up: vector(0, 0, 1),
        distance: 100,
        resolution: 128,
        terrain: false,
        sources,
        visibleColor: Color.LIME,
        hiddenColor: Color.RED,
        ...options,
      }),
    );
    return analysis;
  }
  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
    analysis = undefined;
  });

  it("installs the observer camera and computes its culling volume once per render", function () {
    setup();
    const { camera } = add([])._observer;
    const update = spyOn(
      scene.context.uniformState,
      "updateCamera",
    ).and.callThrough();
    const cull = spyOn(
      camera.frustum,
      "computeCullingVolume",
    ).and.callThrough();
    render();
    expect(analysis.analysisReady).toBe(true);
    expect(
      update.calls.allArgs().filter((args) => args[0] === camera).length,
    ).toBe(1);
    expect(cull).toHaveBeenCalledTimes(1);
  });

  it("recaptures shared depth every frame and separates changes without stale coverage", async function () {
    setup();
    const wall = await box(0, -5, 3, new Cartesian3(4, 1, 6));
    const first = add([wall]);
    const second = add([wall]);
    const other = add([]);
    const terrain = add([wall], { terrain: true });
    render();
    const depth = first._observer.depth;
    expect(second._observer.depth).toBe(depth);
    expect(other._observer.depth).not.toBe(depth);
    expect(terrain._observer.depth).not.toBe(depth);
    expect(first.statistics.drawCalls).toBeGreaterThan(0);
    expect(second.statistics.drawCalls).toBe(0);
    expect(second.statistics.captureMilliseconds).toBe(0);
    const capture = spyOn(depth, "capture").and.callThrough();
    wall.show = false;
    render();
    expect(first.statistics.drawCalls).toBe(0);
    wall.show = true;
    render();
    expect(capture).toHaveBeenCalledTimes(2);
    expect(first.statistics.drawCalls).toBeGreaterThan(0);
    second.setView({
      position: point(0.001, -10, 2),
      direction: vector(0, 1, 0),
      up: vector(0, 0, 1),
    });
    render();
    const split = second._observer.depth;
    expect(split).not.toBe(depth);
    expect(second.statistics.drawCalls).toBeGreaterThan(0);
    second.setView({
      position: point(0, -10, 2),
      direction: vector(0, 1, 0),
      up: vector(0, 0, 1),
    });
    render();
    expect(split.isDestroyed()).toBe(true);
    expect(second._observer.depth).toBe(depth);
    first.enabled = false;
    render();
    expect(second.statistics.drawCalls).toBeGreaterThan(0);
    scene.postProcessStages.remove(first);
    expect(depth.isDestroyed()).toBe(false);
    scene.postProcessStages.remove(second);
    expect(depth.isDestroyed()).toBe(true);
  });
  [false, true].forEach((globe) => {
    it(`isolates display guides from analysis and reuses geometry in ${globe ? "Globe" : "Planar"}`, async function () {
      setup(globe);
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const wall = await box(0, 0, 3, new Cartesian3(4, 1, 6));
      const first = add([floor, wall]);
      await until(() => first.analysisReady && first.ready);
      const original = center();
      const draws = first.statistics.drawCalls;
      expect(first.showFrustum).toBe(false);
      expect(first._observer.frustumGuide).toBeUndefined();
      first.showFrustum = true;
      const scene3DOnly = scene.frameState.scene3DOnly;
      expect(center()).toEqual(original);
      expect(scene.frameState.scene3DOnly).toBe(scene3DOnly);
      expect(first.statistics.drawCalls).toBe(draws);
      const guide = first._observer.frustumGuide;
      const primitive = guide._primitive;
      const va = primitive._va[0];
      const commands = scene.frameState.commandList.filter(
        (c) => c.owner === primitive,
      );
      expect(commands.length).toBe(1);
      expect(commands[0].renderState.depthMask).toBe(false);
      expect(commands[0].castShadows).toBe(false);
      expect(primitive.allowPicking).toBe(false);
      first.showFrustum = false;
      render();
      expect(
        scene.frameState.commandList.some((c) => c.owner === primitive),
      ).toBe(false);
      expect(va.isDestroyed()).toBe(false);
      first.enabled = false;
      first.showFrustum = true;
      first.setView({
        position: point(2, -10, 2),
        direction: vector(0.2, 1, 0),
        up: vector(0, 0, 1),
      });
      render();
      expect(first._observer.frustumGuide).toBe(guide);
      expect(primitive._va[0]).toBe(va);
      expect(
        Matrix4.getTranslation(primitive.modelMatrix, new Cartesian3()),
      ).toEqualEpsilon(point(2, -10, 2), 1e-8);
      const second = add([], { enabled: false, showFrustum: true });
      render();
      const secondGuide = second._observer.frustumGuide;
      expect(secondGuide).not.toBe(guide);
      expect(second._observer.depth).toBeUndefined();
      first.setView({
        position: point(2, -10, 2),
        direction: vector(0, 1, 0),
        up: vector(0, 0, 1),
        distance: 50,
        horizontalAngle: 0.8,
      });
      render();
      expect(guide.isDestroyed()).toBe(true);
      expect(va.isDestroyed()).toBe(true);
      const replacement = first._observer.frustumGuide;
      scene.postProcessStages.remove(first);
      expect(replacement.isDestroyed()).toBe(true);
      expect(secondGuide.isDestroyed()).toBe(false);
      scene.postProcessStages.remove(second);
      expect(secondGuide.isDestroyed()).toBe(true);
      expect(wall.isDestroyed()).toBe(false);
    });

    it(`classifies an offscreen wall in ${globe ? "Globe" : "Planar"} and updates after visibility changes`, async function () {
      setup(globe);
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const wall = await box(0, 0, 3, new Cartesian3(4, 1, 6));
      const original = center();
      add([floor, wall]);
      await until(() => analysis.analysisReady && analysis.ready);
      expect(center()).toEqual([255, 0, 0, 255]);
      const depth = analysis._observer.depth.texture;
      lookAtGround(0, 12, 4);
      expect(center()).toEqual([255, 0, 0, 255]);
      expect(analysis._observer.depth.texture).toBe(depth);
      expect(scene.frameState.camera).toBe(scene.camera);
      wall.show = false;
      expect(center()).toEqual([0, 255, 0, 255]);
      wall.show = true;
      const shader = new CustomShader({
        vertexShaderText:
          "void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) { vsOutput.positionMC.y -= 100.0; }",
      });
      wall.customShader = shader;
      expect(center()).toEqual([0, 255, 0, 255]);
      wall.customShader = undefined;
      expect(center()).toEqual([255, 0, 0, 255]);
      shader.destroy();
      scene.highDynamicRange = true;
      const taa = new SceneGISTemporalAntialiasing({ scene, enabled: true });
      for (let i = 0; i < 8; i++) {
        expect(center()).toEqual([255, 0, 0, 255]);
      }
      taa.enabled = false;
      wall.clippingPlanes = new ClippingPlaneCollection({
        planes: [new ClippingPlane(Cartesian3.UNIT_Z, -100)],
      });
      expect(center()).toEqual([0, 255, 0, 255]);
      analysis.enabled = false;
      expect(analysis.status).toBe("disabled");
      expect(center()).not.toEqual([0, 255, 0, 255]);
      expect(scene.postProcessStages.remove(analysis)).toBe(true);
      expect(depth.isDestroyed()).toBe(true);
      expect(wall.isDestroyed()).toBe(false);
      expect(original[3]).toBe(255);
    });
  });

  it("keeps pending planar terrain uncolored and shares the normal mesh budget", async function () {
    setup(false, true);
    let finish;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    world.terrainProvider = {
      tilingScheme: world.tilingScheme,
      minimumHeight: 0,
      maximumHeight: 5,
      maximumLevel: 0,
      errorEvent: new Event(),
      getLevelMaximumGeometricError: () => 1,
      requestTileGeometry: () => pending,
      getTileDataAvailable: () => true,
      loadTileDataAvailability: () => undefined,
    };
    const primary = add([], { terrain: true });
    const follower = add([], { terrain: true });
    analysis = primary;
    render();
    expect(scene.frameState._sceneGISObservers.length).toBe(1);
    expect(follower.analysisReady).toBe(false);
    expect(follower._observer.depth).toBe(primary._observer.depth);
    expect(analysis.analysisReady).toBe(false);
    expect(analysis.status).toBe("loading");
    expect(center()).not.toEqual([0, 255, 0, 255]);
    world.opacity = 0.5;
    render();
    expect(analysis.analysisReady).toBe(true);
    world.opacity = 1;
    render();
    expect(analysis.analysisReady).toBe(false);
    const terrain = world._surface._terrain;
    let starts = terrain._debug.startedMeshTasks;
    let promotions = terrain._debug.promotions;
    finish(
      new SceneGISPlanarHeightmapTerrainData({
        width: 2,
        height: 2,
        buffer: new Float32Array([0, 0, 0, 0]),
      }),
    );
    await until(() => {
      expect(terrain._debug.startedMeshTasks - starts).toBeLessThanOrEqual(2);
      expect(terrain._debug.promotions - promotions).toBeLessThanOrEqual(2);
      starts = terrain._debug.startedMeshTasks;
      promotions = terrain._debug.promotions;
      return analysis.analysisReady;
    });
    expect(center()).toEqual([0, 255, 0, 255]);
    expect(follower.analysisReady).toBe(true);
    const view = analysis._observer.terrainView;
    const tile = view.tiles[0];
    expect(view.commandStates.get(tile).command).not.toBe(tile.command);
    expect(view.commandStates.get(tile).command.vertexArray).toBe(
      tile.command.vertexArray,
    );
    expect(view.commandStates.get(tile).command.count).toBe(
      tile.terrainEntry.activeContent.mesh.surfaceIndexCount,
    );
    const errors = jasmine.createSpy("coverageError");
    analysis.errorEvent.addEventListener(errors);
    const followerErrors = jasmine.createSpy("shared coverage error");
    follower.errorEvent.addEventListener(followerErrors);
    const failedProvider = {
      ...world.terrainProvider,
      errorEvent: new Event(),
      requestTileGeometry: () => Promise.reject(new Error("missing fixture")),
    };
    failedProvider.errorEvent.addEventListener(() => {});
    world.terrainProvider = failedProvider;
    await pollToPromise(
      () => {
        render();
        return analysis.status === "error";
      },
      { timeout: 5000 },
    );
    expect(analysis.analysisReady).toBe(false);
    expect(center()).not.toEqual([0, 255, 0, 255]);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(follower.status).toBe("error");
    expect(followerErrors).toHaveBeenCalledTimes(1);
  });

  it("validates World identity and rejects camera-sized occluders", async function () {
    setup();
    const otherWorld = new Globe();
    expect(() => add([], { world: otherWorld })).toThrowError(/exact World/);
    otherWorld.destroy();
    const model = await box(0, 0, 3, Cartesian3.ONE);
    add([model]);
    model.minimumPixelSize = 10;
    expect(render).toThrowError(/minimumPixelSize=0/);
    expect(analysis.status).toBe("error");
    expect(analysis.error.message).toContain("minimumPixelSize=0");
    expect(scene.frameState.camera).toBe(scene.camera);
  });

  it("loads Globe terrain outside the main view and excludes native skirts", async function () {
    setup(true, true);
    world.maximumScreenSpaceError = 10;
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(-80, 40, 2000000),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    add([], {
      terrain: true,
      position: point(0, 0, 200000),
      direction: vector(0, 0, -1),
      up: vector(0, 1, 0),
      distance: 500000,
      resolution: 32,
    });
    await until(() => analysis.analysisReady);
    const selected = analysis._observer.globeSelection.tiles;
    expect(selected.length).toBeGreaterThan(0);
    expect(analysis.statistics.drawCalls).toBeGreaterThan(0);
    expect(
      world._surface._tilesToRender.some((tile) => selected.includes(tile)),
    ).toBe(false);
    const commands = analysis._observer.commands;
    for (const command of commands) {
      expect(command.count).toBe(
        command.owner.data.renderedMesh.indexCountWithoutSkirts,
      );
    }
    expect(world._surface.tileProvider.showSkirts).toBe(true);
    expect(scene.frameState.camera).toBe(scene.camera);
  });

  it("requests a native 3D Tiles source unseen by the display camera", async function () {
    setup();
    const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
    const transform = Matrix4.fromTranslation(new Cartesian3(0, 0, 3));
    Matrix4.multiplyByScale(transform, new Cartesian3(4, 1, 6), transform);
    const originalFetch = Resource.prototype.fetchJson;
    spyOn(Resource.prototype, "fetchJson").and.callFake(function (...args) {
      if (this.url.includes("Viewshed/tileset.json")) {
        return Promise.resolve({
          asset: { version: "1.1" },
          geometricError: 1000,
          root: {
            boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
            transform: Matrix4.toArray(transform),
            geometricError: 0,
            refine: "REPLACE",
            content: {
              uri: "../Models/glTF-2.0/BoxClearcoat/glTF/BoxClearcoat.gltf",
            },
          },
        });
      }
      return originalFetch.apply(this, args);
    });
    const tileset = scene.primitives.add(
      await Cesium3DTileset.fromUrl("Data/Viewshed/tileset.json"),
    );
    render();
    expect(tileset.statistics.numberOfTilesWithContentReady).toBe(0);
    add([floor, tileset]);
    await until(() => analysis.analysisReady);
    expect(tileset.statistics.numberOfTilesWithContentReady).toBe(1);
    expect(center()).toEqual([255, 0, 0, 255]);
    expect(scene.frameState.camera).toBe(scene.camera);
  });

  ["external tileset", "implicit subtree"].forEach(function (kind) {
    it(`waits for geometry behind a native 3D Tiles ${kind}`, async function () {
      setup();
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const transform = Matrix4.fromTranslation(new Cartesian3(0, 0, 3));
      Matrix4.multiplyByScale(transform, new Cartesian3(4, 1, 6), transform);
      const boundingVolume = {
        box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      };
      const geometryUri =
        "../Models/glTF-2.0/BoxClearcoat/glTF/BoxClearcoat.gltf";
      const leaf = {
        boundingVolume,
        geometricError: 0,
        refine: "REPLACE",
        content: { uri: geometryUri },
      };
      const implicit = kind === "implicit subtree";
      const subtree = implicit
        ? {
            ...leaf,
            content: { uri: `${geometryUri}?tile={level}.{x}.{y}` },
            implicitTiling: {
              subdivisionScheme: "QUADTREE",
              subtreeLevels: 1,
              availableLevels: 1,
              subtrees: { uri: "subtree-{level}.{x}.{y}.json" },
            },
          }
        : { ...leaf, content: { uri: "external.json" } };
      const subtreeUrl = implicit ? "subtree-0.0.0.json" : "external.json";
      const subtreeContent = implicit
        ? {
            tileAvailability: { constant: 1 },
            contentAvailability: [{ constant: 1 }],
            childSubtreeAvailability: { constant: 0 },
          }
        : { asset: { version: "1.1" }, geometricError: 0, root: leaf };
      const originalFetchJson = Resource.prototype.fetchJson;
      spyOn(Resource.prototype, "fetchJson").and.callFake(function (...args) {
        if (this.url.includes("Viewshed/nested-tileset.json")) {
          return Promise.resolve({
            asset: { version: "1.1" },
            geometricError: 1000,
            root: {
              boundingVolume,
              transform: Matrix4.toArray(transform),
              geometricError: 1000,
              refine: "REPLACE",
              children: [subtree],
            },
          });
        }
        return originalFetchJson.apply(this, args);
      });

      let metadataRequested = false;
      let geometryRequested = false;
      let releaseMetadata;
      let releaseGeometry;
      const metadata = new Promise((resolve) => {
        releaseMetadata = resolve;
      });
      const geometry = new Promise((resolve) => {
        releaseGeometry = resolve;
      });
      const originalFetchArrayBuffer = Resource.prototype.fetchArrayBuffer;
      spyOn(Resource.prototype, "fetchArrayBuffer").and.callFake(function (
        ...args
      ) {
        if (this.url.includes(`Viewshed/${subtreeUrl}`)) {
          metadataRequested = true;
          return metadata.then(
            () =>
              new TextEncoder().encode(JSON.stringify(subtreeContent)).buffer,
          );
        }
        const response = originalFetchArrayBuffer.apply(this, args);
        if (response && this.url.includes("/BoxClearcoat.gltf")) {
          geometryRequested = true;
          return Promise.all([response, geometry]).then(([buffer]) => buffer);
        }
        return response;
      });

      try {
        const tileset = scene.primitives.add(
          await Cesium3DTileset.fromUrl("Data/Viewshed/nested-tileset.json"),
        );
        const reference = tileset.root.children[0];
        add([floor, tileset]);
        await until(() => metadataRequested);
        expect(reference.contentReady).toBe(false);
        expect(analysis.status).toBe("loading");
        releaseMetadata();
        await until(() => reference.contentReady && geometryRequested);
        expect(reference.hasTilesetContent).toBe(!implicit);
        expect(reference.hasImplicitContent).toBe(implicit);
        expect(reference.contentAvailable).toBe(false);
        expect(analysis.status).toBe("loading");
        releaseGeometry();
        const descendant = reference.children[0];
        await until(() => descendant.contentReady);
        expect(analysis.analysisReady).toBe(true);
        expect(center()).toEqual([255, 0, 0, 255]);
      } finally {
        releaseMetadata();
        releaseGeometry();
      }
    });
  });
});
