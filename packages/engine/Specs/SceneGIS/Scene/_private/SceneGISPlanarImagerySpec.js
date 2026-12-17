import {
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarImageryLayer,
  SceneGISPlanarTilingScheme,
  SceneGISPlanarWebMapTileServiceImageryProvider,
  Resource,
} from "../../../../index.js";
import Event from "../../../../Source/Core/Event.js";
import TileProviderError from "../../../../Source/Core/TileProviderError.js";
import SceneGISPlanarImagery from "../../../../Source/SceneGIS/Scene/_private/_SceneGISPlanarImagery.js";

describe("SceneGIS/Scene/SceneGISPlanarImagery", function () {
  function createProvider(requestImage, options = {}) {
    const tilingScheme = new SceneGISPlanarTilingScheme({
      coordinateSystem: new SceneGISPlanarCoordinateSystem({
        extent: new SceneGISPlanarExtent({
          minimumX: 0,
          minimumY: 0,
          maximumX: 1,
          maximumY: 1,
        }),
      }),
    });
    return {
      tilingScheme,
      minimumLevel: 0,
      maximumLevel: 1,
      tileWidth: 1,
      tileHeight: 1,
      hasAlphaChannel: true,
      errorEvent: options.errorEvent ?? new Event(),
      credit: undefined,
      requestImage,
    };
  }

  function createStructuralEvent() {
    const listeners = [];
    return {
      addEventListener: function (listener) {
        listeners.push(listener);
        return function () {
          const index = listeners.indexOf(listener);
          if (index !== -1) {
            listeners.splice(index, 1);
          }
        };
      },
      raiseEvent: function (error) {
        for (const listener of listeners.slice()) {
          listener(error);
        }
      },
    };
  }

  it("keeps undefined requests unloaded for a later normal frame", function () {
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValue(undefined);
    const layer = new SceneGISPlanarImageryLayer(createProvider(requestImage));
    const tiles = [{ x: 0, y: 0, level: 0, imageryBindings: new Map() }];
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [layer], 1);
    expect(requestImage).toHaveBeenCalledTimes(1);
    expect(imagery.tilesLoaded).toBe(false);
    imagery.prepare({}, tiles, [layer], 2);
    expect(requestImage).toHaveBeenCalledTimes(2);
    imagery.destroy();
    layer.destroy();
  });

  it("limits accepted requests per world and frame without charging throttled attempts", async function () {
    const provider = createProvider((x, y) =>
      x === 0 && y === 0 ? undefined : Promise.resolve({ width: 1, height: 1 }),
    );
    provider.maximumLevel = provider.minimumLevel = 4;
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tiles = Array.from({ length: 66 }, (_, i) => ({
      x: i % 16,
      y: Math.floor(i / 16),
      level: 4,
    }));
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [layer], 1);
    imagery.prepare({}, tiles, [layer], 1);
    expect(imagery._debug.createdRequests).toBe(64);
    expect(imagery.tilesLoaded).toBe(false);
    imagery.prepare({}, tiles, [layer], 2);
    expect(imagery._debug.createdRequests).toBe(65);
    await Promise.resolve();
    imagery.destroy();
    layer.destroy();
  });

  it("reloads every layer sharing a provider on the next normal frame and closes stale images", async function () {
    const resolves = [];
    const provider = new SceneGISPlanarWebMapTileServiceImageryProvider({
      url: "https://wmts.test/",
      layer: "image",
      style: "default",
      tileMatrixSetID: "local",
      tilingScheme: createProvider(() => undefined).tilingScheme,
      maximumLevel: 0,
      tileWidth: 1,
      tileHeight: 1,
      dimensions: { time: "first" },
    });
    spyOn(Resource.prototype, "fetchImage").and.callFake(
      () => new Promise((resolve) => resolves.push(resolve)),
    );
    const layers = [
      new SceneGISPlanarImageryLayer(provider),
      new SceneGISPlanarImageryLayer(provider),
    ];
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], layers, 1);
    const old = layers.map((layer) => tile.imageryBindings.get(layer));
    expect(provider._reloadEvent.numberOfListeners).toBe(2);
    provider.dimensions = { time: "second" };
    expect(tile.imageryBindings.get(layers[0])).toBe(old[0]);
    imagery.prepare({}, [tile], layers, 2);
    expect(tile.imageryBindings.get(layers[0])).not.toBe(old[0]);
    expect(imagery._debug.cancelledRequests).toBe(2);
    expect(provider._reloadEvent.numberOfListeners).toBe(2);
    const images = resolves.map(() => ({
      width: 1,
      height: 1,
      close: jasmine.createSpy("close"),
    }));
    resolves[0](images[0]);
    resolves[1](images[1]);
    await Promise.resolve();
    expect(images[0].close).toHaveBeenCalledTimes(1);
    expect(images[1].close).toHaveBeenCalledTimes(1);
    imagery.destroy();
    expect(provider._reloadEvent.numberOfListeners).toBe(0);
    resolves[2](images[2]);
    resolves[3](images[3]);
    await Promise.resolve();
    expect(images[2].close).toHaveBeenCalledTimes(1);
    expect(images[3].close).toHaveBeenCalledTimes(1);
    layers.forEach((layer) => layer.destroy());
  });

  it("cancels released requests and isolates stale completion", async function () {
    let resolve;
    const promise = new Promise((value) => {
      resolve = value;
    });
    const provider = createProvider(() => promise);
    const errorListener = jasmine.createSpy("errorListener");
    provider.errorEvent.addEventListener(errorListener);
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0, imageryBindings: new Map() };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], [layer], 1);
    const entry = tile.imageryBindings.get(layer).desired;
    imagery.releaseLayer(layer);
    expect(entry.request).toBeUndefined();
    expect(imagery._debug.cancelledRequests).toBe(1);

    const image = { width: 1, height: 1, close: jasmine.createSpy("close") };
    resolve(image);
    await Promise.resolve();
    await Promise.resolve();
    expect(image.close).toHaveBeenCalledTimes(1);
    expect(errorListener).not.toHaveBeenCalled();
    expect(imagery._runtimes.size).toBe(0);
    imagery.destroy();
    layer.destroy();
  });

  it("reports provider failure with retry metadata", async function () {
    const failure = new Error("fixture failure");
    const provider = createProvider(() => Promise.reject(failure));
    const errors = [];
    provider.errorEvent.addEventListener((error) => errors.push(error));
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0, imageryBindings: new Map() };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors.length).toBe(1);
    expect(errors[0].x).toBe(0);
    expect(errors[0].y).toBe(0);
    expect(errors[0].level).toBe(0);
    expect(errors[0].error).toBe(failure);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.FAILED,
    );
    imagery.destroy();
    layer.destroy();
  });

  it("retries only on a later normal frame when the error listener requests it", async function () {
    let secondResolve;
    const secondPromise = new Promise((resolve) => {
      secondResolve = resolve;
    });
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValues(Promise.reject(new Error("retry me")), secondPromise);
    const provider = createProvider(requestImage);
    provider.errorEvent.addEventListener((error) => {
      error.retry = true;
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0, imageryBindings: new Map() };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(requestImage).toHaveBeenCalledTimes(1);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.UNLOADED,
    );
    imagery.prepare({}, [tile], [layer], 2);
    expect(requestImage).toHaveBeenCalledTimes(2);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.LOADING,
    );
    imagery.destroy();
    secondResolve({ width: 1, height: 1 });
    await Promise.resolve();
    layer.destroy();
  });

  it("reports and retries through an add/raise-only structural event", async function () {
    const structuralEvent = createStructuralEvent();
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValues(
        Promise.reject(new Error("structural retry")),
        undefined,
      );
    const provider = createProvider(requestImage, {
      errorEvent: structuralEvent,
    });
    const errors = [];
    structuralEvent.addEventListener((error) => {
      errors.push(error);
      error.retry = true;
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors.length).toBe(1);
    expect(errors[0].provider).toBe(provider);
    expect(errors[0].x).toBe(0);
    expect(errors[0].y).toBe(0);
    expect(errors[0].level).toBe(0);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.UNLOADED,
    );
    expect(requestImage).toHaveBeenCalledTimes(1);

    imagery.prepare({}, [tile], [layer], 2);
    expect(requestImage).toHaveBeenCalledTimes(2);
    imagery.destroy();
    layer.destroy();
  });

  it("ignores extra numberOfListeners metadata on a structural event", async function () {
    const structuralEvent = createStructuralEvent();
    structuralEvent.numberOfListeners = 0;
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValues(
        Promise.reject(new Error("structural retry")),
        undefined,
      );
    const provider = createProvider(requestImage, {
      errorEvent: structuralEvent,
    });
    const errors = [];
    structuralEvent.addEventListener((error) => {
      errors.push(error);
      error.retry = true;
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors.length).toBe(1);
    expect(errors[0]).toBeInstanceOf(TileProviderError);
    expect(errors[0].provider).toBe(provider);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.UNLOADED,
    );
    expect(requestImage).toHaveBeenCalledTimes(1);

    imagery.prepare({}, [tile], [layer], 2);
    expect(requestImage).toHaveBeenCalledTimes(2);
    imagery.destroy();
    layer.destroy();
  });

  it("reports synchronous provider throws without escaping prepare", function () {
    const failure = new Error("synchronous failure");
    const provider = createProvider(() => {
      throw failure;
    });
    const errors = [];
    provider.errorEvent.addEventListener((error) => errors.push(error));
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    expect(() => imagery.prepare({}, [tile], [layer], 1)).not.toThrow();
    expect(errors.length).toBe(1);
    expect(errors[0].error).toBe(failure);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.FAILED,
    );
    imagery.destroy();
    layer.destroy();
  });

  it("isolates a stale rejection after its layer is released", async function () {
    let rejectRequest;
    const provider = createProvider(
      () =>
        new Promise((_resolve, reject) => {
          rejectRequest = reject;
        }),
    );
    const listener = jasmine.createSpy("listener");
    provider.errorEvent.addEventListener(listener);
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [layer], 1);
    imagery.releaseLayer(layer);
    rejectRequest(new Error("stale rejection"));
    await Promise.resolve();
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
    expect(imagery._runtimes.size).toBe(0);
    imagery.destroy();
    layer.destroy();
  });

  it("reports upload failure and closes the received image once", async function () {
    const image = { width: 1, height: 1, close: jasmine.createSpy("close") };
    const provider = createProvider(() => Promise.resolve(image));
    const errors = [];
    provider.errorEvent.addEventListener((error) => errors.push(error));
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    imagery.prepare({}, [tile], [layer], 2);
    expect(errors.length).toBe(1);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.FAILED,
    );
    expect(image.close).toHaveBeenCalledTimes(1);
    expect(imagery._debug.createdTextures).toBe(0);
    imagery.destroy();
    layer.destroy();
  });

  it("reports success after a retried request resolves", async function () {
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValues(
        Promise.reject(new Error("first failure")),
        Promise.resolve({ width: 1, height: 1 }),
      );
    const provider = createProvider(requestImage);
    provider.errorEvent.addEventListener((error) => {
      error.retry = true;
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    await Promise.resolve();
    imagery.prepare({}, [tile], [layer], 2);
    await Promise.resolve();
    await Promise.resolve();
    expect(imagery._runtimes.get(layer).error.timesRetried).toBe(-1);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.RECEIVED,
    );
    imagery.destroy();
    layer.destroy();
  });

  it("preserves real Event zero-listener reporting behavior", function () {
    const provider = createProvider(() => {
      throw new Error("unobserved failure");
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();
    spyOn(console, "log");

    imagery.prepare({}, [tile], [layer], 1);
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(tile.imageryBindings.get(layer).desired.state).toBe(
      imagery.State.FAILED,
    );
    imagery.destroy();
    layer.destroy();
  });

  it("isolates caches for two layers sharing one provider", function () {
    const provider = createProvider(() => undefined);
    const firstLayer = new SceneGISPlanarImageryLayer(provider);
    const secondLayer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 0, y: 0, level: 0 };
    const imagery = new SceneGISPlanarImagery();

    imagery.prepare({}, [tile], [firstLayer, secondLayer], 1);
    const firstEntry = tile.imageryBindings.get(firstLayer).desired;
    const secondEntry = tile.imageryBindings.get(secondLayer).desired;
    expect(firstEntry).not.toBe(secondEntry);
    expect(imagery._runtimes.size).toBe(2);
    imagery.releaseLayer(firstLayer);
    expect(imagery._runtimes.has(firstLayer)).toBe(false);
    expect(imagery._runtimes.has(secondLayer)).toBe(true);
    expect(tile.imageryBindings.has(secondLayer)).toBe(true);

    imagery.destroy();
    firstLayer.destroy();
    secondLayer.destroy();
  });

  it("unregisters evicted bindings and releases only the removed layer's remaining dependencies", async function () {
    const image = { width: 1, height: 1, close: jasmine.createSpy("close") };
    const provider = createProvider(() => Promise.resolve(image));
    provider.maximumLevel = 0;
    const first = new SceneGISPlanarImageryLayer(provider);
    const second = new SceneGISPlanarImageryLayer(
      createProvider(() => undefined),
    );
    const tiles = [
      { level: 1, x: 0, y: 0 },
      { level: 1, x: 1, y: 0 },
    ];
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [first, second], 1);
    const runtime = imagery._runtimes.get(first);
    const other = tiles[1].imageryBindings.get(second);
    expect(runtime.bindings.size).toBe(2);
    imagery.releaseTile(tiles[0]);
    expect(runtime.bindings.size).toBe(1);
    await Promise.resolve();
    expect(image.close).not.toHaveBeenCalled();
    imagery.releaseLayer(first);
    expect(runtime.entries.size).toBe(0);
    expect(runtime.bindings.size).toBe(0);
    expect(tiles[1].imageryBindings.get(second)).toBe(other);
    expect(tiles[1]._imagerySlots.length).toBe(0);
    expect(image.close).toHaveBeenCalledTimes(1);
    imagery.destroy();
    imagery.destroy();
    expect(tiles[1]._imageryRelease).toBeUndefined();
    expect(tiles[1].imageryBindings).toBeUndefined();
    expect(image.close).toHaveBeenCalledTimes(1);
    first.destroy();
    second.destroy();
  });

  it("shares capped ancestor entries and releases them at the last reference", function () {
    const requestImage = jasmine
      .createSpy("requestImage")
      .and.returnValue(undefined);
    const provider = createProvider(requestImage);
    provider.maximumLevel = 0;
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tiles = [
      { x: 0, y: 0, level: 1, imageryBindings: new Map() },
      { x: 1, y: 0, level: 1, imageryBindings: new Map() },
    ];
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [layer], 1);
    expect(requestImage).toHaveBeenCalledTimes(1);
    const runtime = imagery._runtimes.get(layer);
    const root = runtime.entries.get("0/0/0");
    expect(root.references).toBe(2);
    imagery.releaseTile(tiles[0]);
    expect(root.references).toBe(1);
    expect(runtime.entries.get("0/0/0")).toBe(root);
    imagery.releaseTile(tiles[1]);
    expect(runtime.entries.has("0/0/0")).toBe(false);
    imagery.destroy();
    layer.destroy();
  });
  it("settles explicit image 404 without error events or repeated requests", async function () {
    const request = jasmine
      .createSpy("request")
      .and.callFake(() => Promise.reject({ statusCode: 404 }));
    const provider = createProvider(request);
    provider.minimumLevel = 1;
    const errors = jasmine.createSpy("errors");
    provider.errorEvent.addEventListener(errors);
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tiles = [
      { x: 0, y: 0, level: 1 },
      { x: 0, y: 0, level: 0 },
    ];
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [layer], 1);
    await Promise.resolve();
    imagery.prepare({}, tiles, [layer], 2);
    imagery.prepare({}, tiles, [layer], 3);
    expect(request).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    expect(imagery.tilesLoaded).toBe(true);
    expect(tiles[0].imageryBindings.get(layer).desired.state).toBe(
      imagery.State.UNAVAILABLE,
    );
    expect(tiles[1].imageryBindings.get(layer).desired).toBeUndefined();
    imagery.releaseLayer(layer);
    imagery.prepare({}, tiles, [layer], 4);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);
    imagery.destroy();
    layer.destroy();
  });

  it("keeps ordinary HTTP and unclassified failures observable", async function () {
    for (const failure of [
      { statusCode: 401 },
      { statusCode: 403 },
      { statusCode: 500 },
      new Error("decode"),
    ]) {
      const provider = createProvider(() => Promise.reject(failure));
      const errors = jasmine.createSpy("errors");
      provider.errorEvent.addEventListener(errors);
      const layer = new SceneGISPlanarImageryLayer(provider);
      const tile = { x: 0, y: 0, level: 0 };
      const imagery = new SceneGISPlanarImagery();
      imagery.prepare({}, [tile], [layer], 1);
      await Promise.resolve();
      expect(errors).toHaveBeenCalledTimes(1);
      expect(tile.imageryBindings.get(layer).desired.state).toBe(
        imagery.State.FAILED,
      );
      imagery.destroy();
      layer.destroy();
    }
  });

  it("excludes coverage-only edge contacts and keeps intersecting global addresses", function () {
    const request = jasmine.createSpy("request").and.returnValue(undefined);
    const provider = createProvider(request);
    provider.minimumLevel = 1;
    provider.coverageExtent = new SceneGISPlanarExtent({
      minimumX: 0.5,
      minimumY: 0.6,
      maximumX: 0.8,
      maximumY: 0.9,
    });
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tiles = [0, 1].map((x) => ({
      x,
      y: 0,
      level: 1,
      extent: provider.tilingScheme.tileXYToExtent(x, 0, 1),
    }));
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, tiles, [layer], 1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.calls.first().args.slice(0, 3)).toEqual([1, 0, 1]);
    const excluded = tiles[0].imageryBindings.get(layer);
    expect(excluded.desired).toBeUndefined();
    expect(excluded.isSettled()).toBe(true);
    const mask = tiles[1].imageryBindings.get(layer).coverage;
    expect(mask.x).toBe(0);
    expect(mask.y).toEqualEpsilon(0.2, 1e-14);
    expect(mask.z).toEqualEpsilon(0.6, 1e-14);
    expect(mask.w).toEqualEpsilon(0.8, 1e-14);
    imagery.destroy();
    layer.destroy();
  });
  it("waits for a useful bootstrap after desired 404 and never retries missing entries", async function () {
    let rejectParent;
    const request = jasmine
      .createSpy("request")
      .and.callFake((_x, _y, level) =>
        level === 2
          ? Promise.reject({ statusCode: 404 })
          : new Promise((_resolve, reject) => {
              rejectParent = reject;
            }),
      );
    const provider = createProvider(request);
    provider.minimumLevel = 1;
    provider.maximumLevel = 2;
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 3, y: 1, level: 2 };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    imagery.prepare({}, [tile], [layer], 2);
    expect(imagery.tilesLoaded).toBe(false);
    rejectParent({ statusCode: 404 });
    await Promise.resolve();
    imagery.prepare({}, [tile], [layer], 3);
    imagery.prepare({}, [tile], [layer], 4);
    expect(imagery.tilesLoaded).toBe(true);
    expect(request.calls.allArgs().map((args) => args.slice(0, 3))).toEqual([
      [3, 1, 2],
      [1, 0, 1],
    ]);
    imagery.destroy();
    layer.destroy();
  });

  it("does not infer missing children from a missing parent and closes decoded children on release", async function () {
    const image = { width: 1, height: 1, close: jasmine.createSpy("close") };
    const provider = createProvider((_x, _y, level) =>
      level === 0
        ? Promise.reject({ statusCode: 404 })
        : Promise.resolve(image),
    );
    const layer = new SceneGISPlanarImageryLayer(provider);
    const tile = { x: 1, y: 1, level: 1 };
    const imagery = new SceneGISPlanarImagery();
    imagery.prepare({}, [tile], [layer], 1);
    await Promise.resolve();
    const binding = tile.imageryBindings.get(layer);
    expect(binding.desired.state).toBe(imagery.State.RECEIVED);
    expect(binding.fallback.state).toBe(imagery.State.UNAVAILABLE);
    imagery.destroy();
    layer.destroy();
    expect(image.close).toHaveBeenCalledTimes(1);
  });
});
