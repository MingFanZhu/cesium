import RenderBridge from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRenderBridge.js";
import {
  prepare,
  prepareStep,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedPrepare.js";
import { GaussianMacroChunkViewTolerances } from "../../../../Source/SceneGIS/Scene/_private/Gaussian/_SceneGISGaussianViewObservation.js";
import { Matrix4 } from "@cesium/core";
import { SceneGISGaussianPagedPrimitive } from "../../../../index.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Render bridge", function () {
  function camera(x = 0, revision = 0) {
    return {
      position: [x, 0, 0],
      direction: [1, 0, 0],
      up: [0, 0, 1],
      projectionMatrix: [1],
      viewMatrix: [x],
      width: 960,
      height: 540,
      transformRevision: revision,
    };
  }

  function fixture() {
    const send = jasmine.createSpy("send");
    const wake = jasmine.createSpy("wake");
    const bridge = new RenderBridge({ postMessage: send }, true, wake);
    const render = {
      publish: jasmine.createSpy("publish"),
      upload: jasmine
        .createSpy("upload")
        .and.callFake((slot, words) => words.byteLength),
    };
    const stats = {
      activeCount: 2,
      orderVersion: 1,
      collectionVersion: 1,
      orderCollectionVersion: 1,
      attributeUploadBytes: 0,
      indexUploadBytes: 0,
    };
    const frame = (view, ended) => bridge.frame(view, ended, render, stats);
    return { send, wake, bridge, render, stats, frame };
  }

  it("wakes for capacity or convergence and gates camera receipts without losing the final exact view", function () {
    const { send, wake, bridge, frame } = fixture();
    frame(camera(), false);
    const sample = GaussianMacroChunkViewTolerances.position * 0.6;
    frame(camera(sample), false);
    expect(send).toHaveBeenCalledTimes(1);
    frame(camera(2 * sample), false);
    frame(camera(3 * sample), true);
    frame(camera(4 * sample), false);
    bridge.receive({ type: "cameraSeen", id: 1 });
    expect(wake).toHaveBeenCalledTimes(1);
    frame(camera(4 * sample), false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.calls.mostRecent().args[0]).toEqual({
      type: "camera",
      id: 2,
      ended: true,
      camera: camera(4 * sample),
    });
    bridge.receive({ type: "cameraSeen", id: 2 });
    expect(wake).toHaveBeenCalledTimes(1);

    function report(capacityBlocked, requiredSlots, settled, cameraId = 2) {
      bridge.receive({
        type: "statistics",
        cameraId,
        statistics: { capacityBlocked, requiredSlots, settled },
      });
    }
    report(false, 8, true, 1);
    expect(bridge.settled).toBeFalse();
    wake.calls.reset();
    report(false, 8, false);
    expect(wake).not.toHaveBeenCalled();
    report(true, 9, false);
    expect(wake).toHaveBeenCalledTimes(1);
    report(true, 10, false);
    expect(wake).toHaveBeenCalledTimes(2);
    report(false, 8, true);
    expect(wake).toHaveBeenCalledTimes(3);
    expect(bridge.settled).toBeTrue();
  });

  it("keeps both public settled values false until the resumed view converges", function () {
    const { send, wake, bridge, frame } = fixture();
    const p = new SceneGISGaussianPagedPrimitive({
      url: "entry.json",
      modelMatrix: Matrix4.IDENTITY,
      requestRender: wake,
    });
    p._runtime = bridge;
    function report(cameraId, settled) {
      bridge.receive({
        type: "statistics",
        cameraId,
        statistics: { capacityBlocked: false, requiredSlots: 8, settled },
      });
    }
    function expectSettled(settled) {
      expect(p.settled).toBe(settled);
      expect(p.statistics.settled).toBe(settled);
    }

    frame(camera(), false);
    bridge.receive({ type: "cameraSeen", id: 1 });
    report(1, true);
    expectSettled(true);
    p.show = false;
    const resumedView = camera(GaussianMacroChunkViewTolerances.position * 0.5);
    p.show = true;
    expect(send.calls.mostRecent().args[0]).toEqual({
      type: "visibility",
      visible: true,
    });
    expectSettled(false);
    wake.calls.reset();
    report(1, true);
    expectSettled(false);
    expect(wake).not.toHaveBeenCalled();

    frame(resumedView, false);
    expect(send.calls.mostRecent().args[0]).toEqual({
      type: "camera",
      camera: resumedView,
      id: 2,
      ended: true,
    });
    bridge.receive({ type: "cameraSeen", id: 2 });
    report(1, true);
    expectSettled(false);
    report(2, false);
    expectSettled(false);
    report(2, true);
    expectSettled(true);
    expect(wake).toHaveBeenCalledTimes(1);
    p.destroy();
  });

  it("confirms projection coverage for the observed view even when it reuses the admitted collection", function () {
    const { send, wake, bridge, render, stats, frame } = fixture();
    const p = new SceneGISGaussianPagedPrimitive({
      url: "entry.json",
      modelMatrix: Matrix4.IDENTITY,
      requestRender: wake,
    });
    p._runtime = bridge;
    p._state = "ready";
    p._observerRevision = 7;
    p._stats.collectionVersion = stats.collectionVersion;
    p._gpu = { _orderTransform: 0 };
    const observe = (x) => frame({ ...camera(x), observerRevision: 7 }, false);
    const seen = (id) => bridge.receive({ type: "cameraSeen", id });
    const report = (cameraId, settled) =>
      bridge.receive({
        type: "statistics",
        cameraId,
        statistics: {
          settled,
          coverageRevision: 7,
          coverageTransform: 0,
          coverageCollection: stats.collectionVersion,
        },
      });
    const ready = () => p._projectionCoverageReady();
    try {
      observe(0);
      seen(1);
      report(1, true);
      expect(ready()).toBeTrue();

      observe(13);
      expect(ready()).toBeFalse();
      observe(26);
      expect(send).toHaveBeenCalledTimes(2);
      report(1, true);
      expect(ready()).toBeFalse();
      seen(2);
      report(2, true);
      expect(ready()).toBeFalse();

      observe(26);
      expect(send).toHaveBeenCalledTimes(3);
      report(2, true);
      expect(ready()).toBeFalse();
      seen(3);
      report(3, false);
      expect(ready()).toBeFalse();
      report(3, true);
      expect(ready()).toBeTrue();
      expect(render.publish).not.toHaveBeenCalled();
    } finally {
      p._gpu = undefined;
      p.destroy();
    }
  });

  it("publishes the actual visible versions before the returned buffer can be acknowledged", function () {
    const { send, bridge, render, stats, frame } = fixture();
    const attributes = new Uint32Array(24);
    attributes.set([23, 47], 8);
    frame(camera(), false);
    bridge.receive({
      type: "attributes",
      id: 2,
      words: attributes,
      regions: Uint32Array.of(6, 1, 8, 2),
    });
    do {
      frame(camera(), false);
    } while (send.calls.mostRecent().args[0].type !== "uploaded");
    expect(render.upload.calls.allArgs()).toEqual([
      [6, attributes.subarray(0, 8), undefined],
      [8, attributes.subarray(8), undefined],
    ]);
    expect(stats.attributeUploadBytes).toBe(96);
    expect(render.publish).not.toHaveBeenCalled();
    const ids = Float32Array.of(1, 6, 8);
    const initialGroups = {
      keys: Float32Array.of(12, 10, 9),
      stride: 1,
      camera: [0, 0, 0, 1, 0, 0],
    };
    bridge.receive({
      type: "offer",
      id: 2,
      base: 1,
      target: 2,
      transform: 0,
      ids,
      elapsed: 1,
      groups: initialGroups,
    });
    frame(camera(), false);
    expect(render.publish).toHaveBeenCalledOnceWith(
      ids,
      initialGroups,
      0,
      undefined,
    );
    expect(stats.activeCount).toBe(3);
    expect(stats.orderVersion).toBe(2);
    expect(stats.collectionVersion).toBe(2);
    expect(stats.orderCollectionVersion).toBe(2);
    expect(send).toHaveBeenCalledWith(
      { type: "decision", id: 2, accept: true, buffer: ids.buffer },
      [ids.buffer],
    );

    const resortedIds = Float32Array.of(6, 1, 8);
    const resortedGroups = {
      keys: Float32Array.of(9, 8, 8),
      stride: 1,
      camera: [1, 0, 0, 1, 0, 0],
    };
    const reorder = {
      type: "offer",
      id: 3,
      base: 2,
      target: 2,
      transform: 0,
      ids: resortedIds,
      groups: resortedGroups,
    };
    bridge.receive(reorder);
    frame(camera(), false);
    expect(render.publish.calls.mostRecent().args).toEqual([
      resortedIds,
      resortedGroups,
      0,
      undefined,
    ]);
    expect(stats.collectionVersion).toBe(2);
    expect(stats.orderVersion).toBe(3);
    expect(stats.activeCount).toBe(3);

    bridge.receive({
      ...reorder,
      id: 4,
      target: 3,
      ids,
      groups: initialGroups,
    });
    frame(camera(0, 1), false);
    expect(render.publish).toHaveBeenCalledTimes(2);
    expect(stats.collectionVersion).toBe(2);
    expect(stats.orderVersion).toBe(3);
    expect(stats.indexUploadBytes).toBe(2 * ids.byteLength);
    expect(send).toHaveBeenCalledWith(
      { type: "decision", id: 4, accept: false, buffer: ids.buffer },
      [ids.buffer],
    );
  });

  it("packs only adjacent physical ranges while preserving center registration order and attribute bits", function () {
    const cuts = {
      asset: {
        spec: { height: 2 },
        table: Uint32Array.of(
          0,
          0,
          0,
          10,
          0,
          0,
          0,
          0,
          0,
          11,
          0,
          0,
          0,
          0,
          0,
          12,
        ),
      },
      pins: new Map(),
    };
    const a = Uint32Array.of(1, 2, 3, 4, 5, 0xff010002, 7, 8);
    const b = Uint32Array.of(11, 12, 13, 14, 15, 0xffff0001, 17, 18);
    const c = Uint32Array.of(21, 22, 23, 24, 25, 0xffbaf001, 27, 28);
    [a, b, c].forEach((words, r) => cuts.pins.set(r + 10, { r, l: 1, words }));
    const job = {
      plan: {
        added: 3,
        changes: [9, 4, 5].map((base, tree) => ({
          tree,
          base,
          level: 1,
          count: 1,
          generation: 1,
        })),
      },
    };
    prepare(job, cuts);
    const register = jasmine.createSpy("register").and.callFake((job) => {
      job.sent = true;
    });
    while (!job.attributesReady) {
      prepareStep(job, register);
    }
    expect(register).toHaveBeenCalledOnceWith(job);
    expect(Array.from(job.centers)).toEqual(
      [a, b, c].flatMap((words) =>
        Array.from(new Float32Array(words.buffer, 0, 3)),
      ),
    );
    expect(Array.from(job.packet.words)).toEqual([...b, ...c, ...a]);
    expect(Array.from(job.packet.regions)).toEqual([4, 2, 9, 1]);
  });
});
