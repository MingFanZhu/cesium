import serveBootstrapFixtureEntry from "./servePagedBootstrapFixture.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import loadBootstrap from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBootstrap.js";
import createScene from "../../../../../../Specs/createScene.js";
import { planCandidate } from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedPrepare.js";
import Allocator from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedAllocator.js";
import {
  BoundingSphere,
  Cartesian3,
  Matrix4,
  RuntimeError,
} from "@cesium/core";
import {
  Resource,
  SceneGISGaussianPagedPrimitive,
  _SceneGISGaussianPagedRender as PagedRender,
  buildModuleUrl,
} from "../../../../index.js";
describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive", function () {
  function options() {
    return {
      url: "entry.json",
      modelMatrix: Matrix4.IDENTITY,
      requestRender: jasmine.createSpy("wake"),
    };
  }
  it("exports an independent global-root primitive and releases it before bootstrap", function () {
    const o = options(),
      p = new SceneGISGaussianPagedPrimitive(o);
    expect(p.ready).toBe(false);
    expect(p.state).toBe("new");
    p.show = false;
    expect(o.requestRender).toHaveBeenCalledTimes(1);
    p.destroy();
    p.destroy();
    expect(p.isDestroyed()).toBe(true);
    expect(p.ready).toBe(false);
  });
  it("sets the default and explicit inactive cache budget in bytes", function () {
    const o = options();
    for (const [maximumSelectedSplats, maximumCacheBytes, expected] of [
      [undefined, undefined, 268435456],
      [1000000, undefined, 89478485],
      [6_000_000, undefined, 268435456],
      [10_000_000, undefined, 268435456],
      [1, undefined, 89],
      [1, 0, 0],
      [1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ]) {
      const primitive = new SceneGISGaussianPagedPrimitive({
        ...o,
        maximumSelectedSplats,
        maximumCacheBytes,
      });
      expect(primitive.maximumCacheBytes).toBe(expected);
      primitive.destroy();
    }
    const primitive = new SceneGISGaussianPagedPrimitive(o);
    primitive.maximumCacheBytes = 0;
    for (const bytes of [-1, 0.5, null, NaN, Infinity, 2 ** 53]) {
      expect(
        () =>
          new SceneGISGaussianPagedPrimitive({
            ...o,
            maximumCacheBytes: bytes,
          }),
      ).toThrowDeveloperError();
      expect(() => {
        primitive.maximumCacheBytes = bytes;
      }).toThrowDeveloperError();
      expect(primitive.maximumCacheBytes).toBe(0);
    }
    primitive.destroy();
  });
  it("aborts a URL-only bootstrap when removed and ignores late results without waking its host", async function () {
    const scene = createScene();
    const bootstrap = {
      postMessage: jasmine.createSpy("postMessage"),
      terminate: jasmine.createSpy("terminate"),
    };
    const createWorker = spyOn(window, "Worker").and.returnValue(bootstrap);
    const request = spyOn(scene, "requestRender").and.callThrough();
    try {
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({ url: "entry.json" }),
      );
      scene.renderForSpecs();
      expect(p.state).toBe("loading");
      expect(createWorker).toHaveBeenCalledOnceWith(
        buildModuleUrl("Workers/SceneGISGaussianPagedBootstrapWorker.js"),
        { type: "module" },
      );
      expect(bootstrap.postMessage).toHaveBeenCalledTimes(1);
      const lateResult = bootstrap.onmessage;
      request.calls.reset();
      expect(scene.primitives.remove(p)).toBeTrue();
      lateResult({ data: {} });
      await Promise.resolve();
      await Promise.resolve();
      expect(p.isDestroyed()).toBeTrue();
      expect(bootstrap.terminate).toHaveBeenCalledTimes(1);
      expect(bootstrap.onmessage).toBeNull();
      expect(createWorker).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
    } finally {
      scene.destroyForSpecs();
    }
  });

  function fixtureResource() {
    return new Resource({
      url: "fixtures/paged/entry.json",
      headers: { "X-Paged-Test": "bootstrap" },
    });
  }

  async function gzipCell(root) {
    const cell = new ArrayBuffer(80);
    new Uint32Array(cell, 0, 4).set([0, root, 1, 2]);
    new Float32Array(cell, 16, 8).set([root + 0.5, 1.5, 2.5]);
    new Uint32Array(cell, 48, 6).set([0, 0, 65537, 2, 0, 131072]);
    new Uint16Array(cell, 72, 1).set([7 + root]);
    new Uint32Array(cell, 76, 1).set([root]);
    const compressed = new Blob([cell])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(compressed).arrayBuffer());
  }

  async function serveBootstrapFixture(malformed = false) {
    const entry = new URL(fixtureResource().url, document.baseURI).href;
    const [first, second] = await Promise.all([gzipCell(0), gzipCell(1)]);
    const secondLength = second.byteLength * (malformed ? 2 : 1);
    const firstEnd = first.byteLength + 4;
    const blocks = new Uint8Array(firstEnd + secondLength + 4);
    const lengths = new DataView(blocks.buffer);
    lengths.setUint32(0, first.byteLength, true);
    blocks.set(first, 4);
    lengths.setUint32(firstEnd, secondLength, true);
    blocks.set(second, firstEnd + 4);
    if (malformed) {
      // Both members are valid by themselves, but the directory allows one.
      blocks.set(second, firstEnd + 4 + second.byteLength);
    }
    const directory = new Uint8Array(
      Uint32Array.of(0, firstEnd, firstEnd, secondLength + 4).buffer,
    );
    const spec = {
      format: "sg-paged-2",
      roots: 2,
      nodes: 8,
      height: 2,
      grid: [{ width: 4, low: [0, 0, 0], high: [1, 0, 0], base: 0 }],
      payload: "detail/cuts28.bin",
      residualRows: "../rows.bin",
    };
    return serveBootstrapFixtureEntry(entry, spec, directory, blocks);
  }

  it("assembles strict gzip members with the caller's resource addresses and headers", async function () {
    const releaseFixture = await serveBootstrapFixture();
    const caller = fixtureResource();
    try {
      const asset = await loadBootstrap(
        caller,
        2,
        new AbortController().signal,
      );
      const entry = new URL(caller.url, document.baseURI);
      expect(asset.bounds.center).toEqual(
        jasmine.objectContaining({ x: 1, y: 1.5, z: 2.5 }),
      );
      expect(asset.bounds.radius).toBeGreaterThan(0.5);
      expect(asset.centers).toEqual(
        Float32Array.of(0.5, 1.5, 2.5, 1.5, 1.5, 2.5),
      );
      expect(asset.counts).toEqual(Uint16Array.of(1, 3, 1, 3));
      expect(asset.loss).toEqual(Uint16Array.of(7, 8));
      expect(asset.cellRoots.get(0)).toEqual(Uint32Array.of(0));
      expect(asset.cellRoots.get(1)).toEqual(Uint32Array.of(1));
      expect(asset.cellRoots.get(0).buffer).toBe(asset.cellRoots.get(1).buffer);
      expect(asset.rangeRequests).toBe(2);
      expect(asset.payload).toEqual({
        url: new URL("detail/cuts28.bin", entry).href,
        headers: { "X-Paged-Test": "bootstrap" },
      });
      expect(asset.residual).toEqual({
        url: new URL("../rows.bin", entry).href,
        headers: { "X-Paged-Test": "bootstrap" },
      });
    } finally {
      releaseFixture();
    }
  });

  it("reports an invalid gzip member boundary through the public failure state", async function () {
    const scene = createScene();
    const releaseFixture = await serveBootstrapFixture(true);
    try {
      const o = options();
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({ ...o, url: fixtureResource() }),
      );
      scene.renderForSpecs();
      await pollToPromise(() => p.error !== undefined);
      expect(p.state).toBe("failed");
      expect(p.ready).toBeFalse();
      expect(p.settled).toBeFalse();
      expect(p.error).toEqual(jasmine.any(RuntimeError));
      expect(p.error.message).toContain("invalid gzip member");
      expect(o.requestRender).toHaveBeenCalled();
    } finally {
      releaseFixture();
      scene.destroyForSpecs();
    }
  });

  it("terminates a loading coordinator before it can start the Order Worker", function () {
    const scene = createScene();
    const coordinator = {
      postMessage: jasmine.createSpy("postMessage"),
      terminate: jasmine.createSpy("terminate"),
    };
    const createWorker = spyOn(window, "Worker").and.returnValue(coordinator);
    try {
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({
          ...options(),
          maximumSelectedSplats: 1,
        }),
      );
      // Supply the completed L0 bootstrap and hold the module's startup receipt.
      p._state = "preparing";
      p._asset = { spec: { roots: 1, nodes: 1 }, raw: new Uint32Array(8) };
      p._bounds = new BoundingSphere(Cartesian3.ZERO, 1);
      scene.renderForSpecs();
      expect(createWorker).toHaveBeenCalledOnceWith(
        buildModuleUrl("Workers/SceneGISGaussianPagedCoordinatorWorker.js"),
        { type: "module" },
      );
      const startup = coordinator.onmessage;
      expect(coordinator.postMessage).not.toHaveBeenCalled();
      expect(scene.primitives.remove(p)).toBeTrue();
      expect(p.isDestroyed()).toBeTrue();
      expect(coordinator.terminate).toHaveBeenCalledTimes(1);
      expect(coordinator.onmessage).toBeNull();
      startup({ data: { type: "coordinatorReady" } });
      expect(coordinator.postMessage).not.toHaveBeenCalled();
    } finally {
      scene.destroyForSpecs();
    }
  });
  it("attaches the latest cache budget after the root ACK and updates even while hidden", function () {
    const scene = createScene();
    const coordinator = {
      postMessage: jasmine.createSpy("postMessage"),
      terminate: jasmine.createSpy("terminate"),
    };
    spyOn(window, "Worker").and.returnValue(coordinator);
    const reply = (data) => coordinator.onmessage({ data });
    try {
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({
          ...options(),
          maximumSelectedSplats: 1,
        }),
      );
      p._state = "preparing";
      p._asset = {
        spec: { roots: 1, nodes: 1 },
        raw: new Uint32Array(8),
        table: new Uint32Array(3),
        counts: Uint16Array.of(1),
        loss: new Uint16Array(1),
      };
      p._bounds = new BoundingSphere(Cartesian3.ZERO, 1);
      scene.renderForSpecs();
      p.maximumCacheBytes = 1024;
      expect(coordinator.postMessage).not.toHaveBeenCalled();
      reply({ type: "coordinatorReady" });
      reply({ type: "ready", elapsed: 0 });
      scene.renderForSpecs();
      const sort = coordinator.postMessage.calls.mostRecent().args[0];
      expect(sort.type).toBe("sort");
      const { id, base, target } = sort;
      reply({
        type: "order",
        id,
        base,
        target,
        ids: Uint32Array.of(0),
        elapsed: 0,
      });
      scene.renderForSpecs();
      expect(p.ready).toBeTrue();
      p.maximumCacheBytes = 0;
      reply({ type: "ack", id, version: target });
      scene.renderForSpecs();
      const [attach] = coordinator.postMessage.calls
        .allArgs()
        .find(([message]) => message.type === "attach");
      expect(attach.maximumCacheBytes).toBe(0);
      p.show = false;
      p.maximumCacheBytes = 256;
      expect(coordinator.postMessage.calls.mostRecent().args[0]).toEqual({
        type: "cacheBudget",
        maximumCacheBytes: 256,
      });
      reply({ type: "statistics", cameraId: 0, statistics: { lruBytes: 32 } });
      expect(p.statistics.lruBytes).toBe(32);
      expect(p.statistics.activeCount).toBe(1);
    } finally {
      scene.destroyForSpecs();
    }
  });
  it("defaults to identity and validates explicit placement, wake callback and draw limits", function () {
    const o = options();
    const urlOnly = new SceneGISGaussianPagedPrimitive({ url: o.url });
    expect(urlOnly.modelMatrix).toEqual(Matrix4.IDENTITY);
    expect(urlOnly.modelMatrix).not.toBe(Matrix4.IDENTITY);
    urlOnly.destroy();
    expect(() => new SceneGISGaussianPagedPrimitive()).toThrowDeveloperError();
    expect(
      () => new SceneGISGaussianPagedPrimitive({ ...o, requestRender: 1 }),
    ).toThrowDeveloperError();
    for (const matrix of [
      null,
      Matrix4.fromScale(new Cartesian3(1, 2, 1)),
      Matrix4.fromScale(new Cartesian3(-1, 1, 1)),
    ]) {
      expect(
        () => new SceneGISGaussianPagedPrimitive({ ...o, modelMatrix: matrix }),
      ).toThrowDeveloperError();
    }
    expect(
      () =>
        new SceneGISGaussianPagedPrimitive({
          ...o,
          maximumSelectedSplats: 10_000_001,
        }),
    ).toThrowDeveloperError();
  });
  it("keeps the physical slot capacity independent from the draw limit", function () {
    const p = new SceneGISGaussianPagedPrimitive({
      ...options(),
      maximumSelectedSplats: 8192,
      maximumResidentSplats: 1025,
    });
    expect(p.statistics.poolCapacity).toBe(2048);
    expect(p.statistics.activeCount).toBe(0);
    p.destroy();
    expect(
      () =>
        new SceneGISGaussianPagedPrimitive({
          ...options(),
          maximumSelectedSplats: 10_000_000,
          maximumResidentSplats: 2 ** 24 + 1,
        }),
    ).toThrowDeveloperError();
  });
  it("reports a device texture limit before allocating the large pool", function () {
    const gl = { MAX_TEXTURE_SIZE: 3379, getParameter: () => 8192 };
    const frame = { context: { _gl: gl, webgl2: true } };
    expect(
      () => new PagedRender(undefined, frame, 2 ** 24, 10_000_000, 0),
    ).toThrowError(RuntimeError, /2048 x 16384.*device limit 8192/);
  });
  it("preserves the active layout when only a subset fits in the candidate pool", function () {
    const ranges = new Allocator(2, 6);
    const active = new Uint8Array(2);
    const cuts = {
      active,
      asset: { spec: { height: 2 }, counts: new Uint16Array([1, 4, 1, 3]) },
    };
    const desired = Uint8Array.of(1, 1);
    const first = planCandidate(ranges, cuts, desired, 7, 2);
    expect(Array.from(first.levels)).toEqual([0, 1]);
    expect(ranges.detailCount).toBe(0);
    ranges.finish(first.plan, true);
    cuts.active = first.levels;
    const blocked = planCandidate(ranges, cuts, desired, 7, 4);
    expect(blocked.plan).toBeUndefined();
    expect(blocked.requiredSlots).toBeGreaterThan(ranges.capacity);
    const downgrade = planCandidate(ranges, cuts, Uint8Array.of(0, 0), 7, 4);
    ranges.finish(downgrade.plan, false);
    expect(ranges.detailCount).toBe(3);
    ranges.finish(downgrade.plan, true);
    expect(ranges.tail).toBe(2);
  });
  it("admits complete replacements under the draw limit even with ample private slots", function () {
    const ranges = new Allocator(3, 24);
    const cuts = {
      active: Uint8Array.of(0, 0, 2),
      asset: {
        spec: { height: 3 },
        counts: Uint16Array.of(1, 4, 7, 1, 3, 4, 1, 4, 7),
      },
    };
    ranges.finish(ranges.plan([{ tree: 2, level: 2, count: 7 }]), true);
    const old = ranges.active[2];
    // Only one growth fits alongside the ready 7 to 4 replacement.
    const ready = Uint8Array.of(1, 1, 1);
    const first = planCandidate(ranges, cuts, ready, 9, 9);
    expect(first.requiredSlots).toBeUndefined();
    expect(first.levels).toEqual(Uint8Array.of(1, 0, 1));
    expect(ranges.active[2]).toBe(old);
    ranges.finish(first.plan, true);
    cuts.active = first.levels;
    expect(planCandidate(ranges, cuts, ready, 9, 9).plan).toBeUndefined();
    const next = planCandidate(ranges, cuts, Uint8Array.of(1, 1, 0), 9, 9);
    expect(next.levels).toEqual(Uint8Array.of(1, 1, 0));
    expect(next.plan.extra).toBe(0);
  });

  it("reuses registered centers after rejecting a first candidate and preserves logical depth ties", async function () {
    const worker = new Worker(
      buildModuleUrl("Workers/SceneGISGaussianPagedCoordinatorWorker.js"),
      { type: "module" },
    );
    function receive() {
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.type === "error"
            ? reject(new Error(data.message))
            : resolve(data);
        worker.onerror = (event) => reject(new Error(event.message));
      });
    }
    function send(message, transfer = []) {
      const reply = receive();
      worker.postMessage(message, transfer);
      return reply;
    }
    try {
      expect(await receive()).toEqual({ type: "coordinatorReady" });
      const orderReady = await send({
        type: "init",
        orderUrl: buildModuleUrl("Workers/SceneGISGaussianPagedOrderWorker.js"),
        capacity: 8,
        draw: 4,
        roots: 3,
        rootIdBase: 20,
        wasmUrl: buildModuleUrl(
          "Assets/SceneGIS/GaussianPaged/persistent-scalar.wasm",
        ),
      });
      expect(orderReady.heap).toBe(192 * 1024 * 1024);
      const job = {
        type: "sort",
        base: 0,
        target: 1,
        count: 3,
        collection: true,
        camera: [0, 0, 0, 1, 0, 0],
      };
      const centers = new Float32Array([-3, 0, 0, 2, 0, 0, -5, 0, 0]);
      const first = await send({ ...job, id: 1, centers }, [centers.buffer]);
      expect(Array.from(first.ids)).toEqual([1, 2, 0]);
      const rejected = await send(
        { type: "ack", id: 1, accept: false, buffer: first.ids.buffer },
        [first.ids.buffer],
      );
      expect(rejected.version).toBe(0);
      const next = await send({ ...job, id: 2 });
      expect(Array.from(next.ids)).toEqual([1, 2, 0]);
      const accepted = await send(
        { type: "ack", id: 2, accept: true, buffer: next.ids.buffer },
        [next.ids.buffer],
      );
      expect(accepted.version).toBe(1);
    } finally {
      worker.postMessage({ type: "dispose" });
    }
  });

  it("grows the order heap and sorts and acknowledges the largest legal physical slot", async function () {
    const worker = new Worker(
      buildModuleUrl("Workers/SceneGISGaussianPagedOrderWorker.js"),
      { type: "module" },
    );
    function send(message, transfer = []) {
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.type === "error"
            ? reject(new Error(data.message))
            : resolve(data);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(message, transfer);
      });
    }
    const capacity = 2 ** 24;
    try {
      const ready = await send({
        type: "init",
        capacity,
        draw: 2,
        roots: 1,
        rootIdBase: 1,
        wasmUrl: buildModuleUrl(
          "Assets/SceneGIS/GaussianPaged/persistent-scalar.wasm",
        ),
      });
      expect(ready.heap).toBeGreaterThan(256 * 1024 * 1024);
      expect(ready.heap).toBeLessThan(260 * 1024 * 1024);
      const candidate = await send({
        type: "sort",
        id: 1,
        base: 0,
        target: 1,
        count: 2,
        collection: true,
        roots: 1,
        centers: Float32Array.of(0, 0, 0, 1, 0, 0, 2, 0, 0),
        sources: Uint32Array.of(0, 0, 1),
        edits: Uint32Array.of(0, capacity - 2, 2, 2, 1),
        camera: [0, 0, 0, 1, 0, 0],
      });
      expect(Array.from(candidate.ids)).toEqual([capacity - 1, capacity - 2]);
      const accepted = await send(
        { type: "ack", id: 1, accept: true, buffer: candidate.ids.buffer },
        [candidate.ids.buffer],
      );
      expect(accepted).toEqual({ type: "ack", id: 1, version: 1 });
    } finally {
      worker.terminate();
    }
  });
});
