import Runtime from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRuntime.js";
import RenderBridge from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRenderBridge.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Revisit", function () {
  function camera(x, revision = 0) {
    return {
      position: [x, 0, 0],
      direction: [0, 0, -1],
      up: [0, 1, 0],
      projectionMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, 0, 0, 1],
      width: 960,
      height: 540,
      transformRevision: revision,
    };
  }

  function fixture({
    height = 2,
    counts = Uint16Array.of(1, 2, 1, 2),
    budget = 4,
    capacity = budget * 2,
  } = {}) {
    const worker = () => ({
      postMessage: jasmine.createSpy("post to worker"),
      terminate: jasmine.createSpy("terminate worker"),
    });
    const selector = worker();
    spyOn(window, "Worker").and.returnValues(worker(), selector);
    const order = worker();
    const fail = jasmine.createSpy("fail");
    const post = jasmine.createSpy("post to render");
    const view = camera(0);
    const guard = { anchor: view, innerPlanes: [[0, 0, -1, 10]] };
    const table = new Uint32Array(counts.length * 3);
    for (let i = 0; i < counts.length; i++) {
      table[i * 3] = (i < height ? i : i - 1) * 10;
    }
    const runtime = new Runtime(
      {
        spec: { roots: 2, height, nodes: 100 },
        table,
        counts,
      },
      {
        budget,
        maximumCacheBytes: 256,
        capacity,
        version: 1,
        serial: 1,
        camera: view,
      },
      order,
      () => {},
      post,
      fail,
    );

    function respond(ids = [], values = []) {
      const { cameraRevision } =
        selector.postMessage.calls.mostRecent().args[0];
      selector.onmessage({
        data: {
          cameraRevision,
          revisitGuard: guard,
          guardRevision: 1,
          ids: Uint32Array.from(ids),
          values: Uint8Array.from(values),
        },
      });
      expect(fail).not.toHaveBeenCalled();
    }

    function offer() {
      const {
        id,
        base,
        target,
        count,
        camera: sortCamera,
      } = order.postMessage.calls
        .allArgs()
        .findLast(([message]) => message.type === "sort")[0];
      const ids = new Uint32Array(runtime.budget).subarray(0, count);
      const attributes = post.calls.mostRecent()?.args[0];
      if (
        attributes?.type === "attributes" &&
        attributes.id === id &&
        !runtime.flight.renderUploaded
      ) {
        runtime.uploaded(id);
      }
      const groups = {
        stride: 1,
        keys: new Float32Array(count),
        camera: sortCamera,
      };
      runtime.reply({ type: "order", id, base, target, ids, groups });
      runtime.step();
      return post.calls.mostRecent().args[0];
    }

    function acknowledge(decision, version) {
      runtime.decide(
        decision.id,
        decision.accept,
        decision.buffer,
        decision.deferHandoff,
      );
      expect(order.postMessage).toHaveBeenCalledWith(
        {
          type: "ack",
          id: decision.id,
          accept: decision.accept,
          buffer: decision.buffer,
        },
        [decision.buffer],
      );
      runtime.reply({ type: "ack", id: decision.id, version });
      runtime.step();
    }

    return {
      runtime,
      order,
      selector,
      guard,
      post,
      respond,
      offer,
      acknowledge,
    };
  }

  it("wakes on the target cut, publishes directly, and retires the old cut only on ACK", function () {
    const { runtime, respond, offer, acknowledge } = fixture({
      height: 3,
      counts: Uint16Array.of(1, 3, 5, 1, 3, 5),
      budget: 6,
      capacity: 14,
    });
    const { cuts, ranges, pages } = runtime;
    ranges.finish(ranges.plan([{ tree: 0, level: 2, count: 5 }]), true);
    const previousRange = ranges.active[0];
    cuts.active = Uint8Array.of(2, 0);
    cuts.desired = cuts.active.slice();
    runtime.count = runtime.targetCount = 6;
    const cut = (tree, level) => {
      const descriptor = cuts.descriptor(tree, level);
      return { ...descriptor, words: new Uint32Array(descriptor.count * 8) };
    };
    const previousCut = cut(0, 2);
    cuts.arrive([previousCut, cut(1, 1)]);
    runtime.observe(camera(1), false);
    runtime.step();
    respond([0, 1], [1, 1]);
    runtime.step();
    const exact = offer();
    expect(exact.target).toBe(exact.base);
    acknowledge(
      { id: exact.id, accept: true, buffer: exact.ids.buffer },
      exact.target,
    );
    expect(runtime.flight).toBeUndefined();
    expect(runtime.resolveDirty).toBeFalse();
    expect(runtime.settled).toBeFalse();
    expect(cuts.active).toEqual(Uint8Array.of(2, 0));
    expect(ranges.active[0]).toBe(previousRange);

    const target = cut(0, 1);
    const id = pages.pending.get(target.start);
    pages.receive({
      id,
      packed: target.words.buffer,
      order: Uint16Array.of(0),
      responseBytes: target.count * 28,
      responseCount: 1,
      elapsed: 0,
    });
    runtime.step();
    expect(runtime.flight.levels).toEqual(Uint8Array.of(1, 1));
    expect(runtime.flight.count).toBe(6);
    const ticket = offer();
    const pinnedBefore = runtime.statistics.pinBytes;
    const pending = runtime.flight;
    runtime.setCacheLimit(0);
    expect(runtime.statistics.pinBytes).toBe(pinnedBefore);
    expect(runtime.flight).toBe(pending);
    expect(cuts.pins.get(previousCut.start)).toBe(previousCut);
    expect(cuts.pins.get(target.start)).toBeDefined();
    runtime.setCacheLimit(256);
    runtime.decide(ticket.id, true, ticket.ids.buffer);
    expect(cuts.active).toEqual(Uint8Array.of(2, 0));
    expect(ranges.active[0]).toBe(previousRange);
    runtime.reply({ type: "ack", id: ticket.id, version: ticket.target });
    runtime.step();
    expect(ranges.active[0]).not.toBe(previousRange);
    expect(cuts.active).toEqual(Uint8Array.of(1, 1));
    expect(cuts.store.byCut.get(previousCut.start)).toBe(previousCut);
    expect(runtime.settled).toBeTrue();

    runtime.observe(camera(2), false);
    runtime.step();
    respond([0], [0]);
    runtime.step();
    const immediate = offer();
    runtime.setCacheLimit(0);
    expect(cuts.store.byCut.get(previousCut.start)).toBeUndefined();
    expect(cuts.pins.get(target.start)).toBeDefined();
    acknowledge(
      { id: immediate.id, accept: true, buffer: immediate.ids.buffer },
      immediate.target,
    );
    expect(cuts.active).toEqual(Uint8Array.of(0, 1));
    expect(cuts.pins.get(target.start)).toBeUndefined();
    expect(runtime.statistics.lruBytes).toBe(0);
    expect(runtime.settled).toBeTrue();
    runtime.destroy();
  });

  it("remembers a newly confirmed exact camera in the same guard with the same layers", function () {
    const { runtime, guard, respond, offer, acknowledge } = fixture();
    function settle(view) {
      runtime.observe(view, true);
      runtime.step();
      respond();
      const ticket = offer();
      acknowledge(
        { id: ticket.id, accept: true, buffer: ticket.ids.buffer },
        ticket.target,
      );
      expect(runtime.settled).toBeTrue();
    }

    settle(camera(0));
    const previous = runtime._revisitView;
    settle(camera(0.01));
    expect(runtime._revisitView).not.toBe(previous);
    expect(runtime._revisitView.guard).toBe(guard);
    expect(runtime._revisitView.camera.position[0]).toBe(0.01);
    expect(runtime._revisitView.levels).toBe(previous.levels);
    runtime.destroy();
  });

  it("rejects a prepared handoff at the current render camera and retains old slots until an accepted ACK", function () {
    const { runtime, order, selector, guard, respond, offer, acknowledge } =
      fixture();
    const { cuts, ranges } = runtime;
    ranges.finish(ranges.plan([{ tree: 0, level: 1, count: 2 }]), true);
    const oldRange = ranges.active[0];
    cuts.active = Uint8Array.of(1, 0);
    cuts.desired = cuts.active.slice();
    runtime.count = runtime.targetCount = 3;
    const previous = camera(0);
    previous.cameraRevision = 0;
    runtime.camera = runtime.anchor = previous;
    const remembered = { guard, camera: previous, levels: cuts.active };
    runtime._revisitView = remembered;
    runtime._revisitEntry = runtime._visiblePreview = {
      view: remembered,
      revision: 1,
    };
    cuts.store.protect(cuts.active);
    const oldCut = { ...cuts.descriptor(0, 1), words: new Uint32Array(16) };
    const newCut = { ...cuts.descriptor(1, 1), words: new Uint32Array(16) };
    cuts.arrive([oldCut, newCut]);

    const nearerCandidate = camera(2);
    runtime.observe(nearerCandidate, false);
    runtime.step();
    expect(selector.postMessage.calls.mostRecent().args[0].available).toEqual(
      Uint16Array.of(2, 2),
    );
    respond([0, 1], [0, 1]);
    runtime.step();
    const ticket = offer();
    expect(ticket.handoff.candidate).toBe(nearerCandidate);
    expect(ranges.active[0]).toBe(oldRange);
    expect(cuts.pins.get(10)).toBe(oldCut);
    expect(cuts.pins.get(20)).toBe(newCut);

    const send = jasmine.createSpy("render decision");
    const bridge = new RenderBridge({ postMessage: send }, true, () => {});
    const render = { publish: jasmine.createSpy("publish") };
    const stats = { collectionVersion: 1, indexUploadBytes: 0 };
    bridge.frame(nearerCandidate, false, render, stats);
    bridge.receive(ticket);
    bridge.frame(previous, false, render, stats);
    const reject = send.calls.mostRecent().args[0];
    expect(reject.deferHandoff).toBeTrue();
    expect(reject.accept).toBeFalse();
    expect(render.publish).not.toHaveBeenCalled();
    expect(stats.collectionVersion).toBe(1);
    runtime.decide(reject.id, false, reject.buffer, reject.deferHandoff);
    expect(runtime.flight.id).toBe(ticket.id);
    expect(ranges.active[0]).toBe(oldRange);
    runtime.reply({ type: "ack", id: ticket.id, version: 1 });
    const messages = order.postMessage.calls.count();
    runtime.step();
    expect(order.postMessage.calls.count()).toBe(messages);
    expect(ranges.active[0]).toBe(oldRange);
    expect(runtime.settled).toBeFalse();

    runtime.observe(nearerCandidate, true);
    runtime.step();
    respond();
    const next = offer();
    bridge.receive(next);
    bridge.frame(nearerCandidate, true, render, stats);
    const accept = send.calls.mostRecent().args[0];
    expect(accept.accept).toBeTrue();
    expect(render.publish).toHaveBeenCalledOnceWith(
      next.ids,
      next.groups,
      next.transform,
      undefined,
    );
    expect(ranges.active[0]).toBe(oldRange);
    acknowledge(accept, next.target);
    expect(ranges.active[0]).toBeUndefined();
    expect(cuts.active).toEqual(Uint8Array.of(0, 1));
    expect(runtime.settled).toBeTrue();
    runtime.destroy();
  });

  it("keeps a confirmed collection when a return beats an already received outside offer", function () {
    const { runtime, post, respond, offer, acknowledge } = fixture();
    const { cuts, ranges } = runtime;
    const home = camera(0);
    home.cameraRevision = 0;
    runtime.camera = runtime.anchor = home;
    ranges.finish(ranges.plan([{ tree: 0, level: 1, count: 2 }]), true);
    const oldRange = ranges.active[0];
    cuts.active = Uint8Array.of(1, 0);
    cuts.desired = cuts.active.slice();
    runtime.count = runtime.targetCount = 3;
    const oldCut = { ...cuts.descriptor(0, 1), words: new Uint32Array(16) };
    const newCut = { ...cuts.descriptor(1, 1), words: new Uint32Array(16) };
    cuts.arrive([oldCut, newCut]);
    runtime.observe(home, true);
    runtime.step();
    respond();
    runtime.step();
    expect(runtime.settled).toBeTrue();

    const send = jasmine.createSpy("send camera and decisions");
    const bridge = new RenderBridge({ postMessage: send }, true, () => {});
    const render = {
      publish: jasmine.createSpy("publish"),
      upload: jasmine
        .createSpy("upload")
        .and.callFake((slot, words) => words.byteLength),
    };
    const stats = {
      collectionVersion: 1,
      indexUploadBytes: 0,
      attributeUploadBytes: 0,
    };
    const outside = camera(0);
    outside.position[2] = 20;
    outside.viewMatrix[14] = -20;
    bridge.frame(outside, false, render, stats);
    const departure = send.calls.mostRecent().args[0];
    runtime.observe(structuredClone(departure.camera), departure.ended);
    runtime.step();
    respond([0, 1], [0, 1]);
    runtime.step();
    const attributes = post.calls.mostRecent().args[0];
    expect(attributes.type).toBe("attributes");
    bridge.receive(attributes);
    bridge.frame(outside, false, render, stats);
    expect(render.upload).toHaveBeenCalledTimes(1);
    runtime.uploaded(attributes.id);
    const ticket = offer();
    expect(ticket.previewGuard).toBeUndefined();
    expect(ticket.handoff.confirmed).toBeTrue();
    expect(runtime._visiblePreview).toBeUndefined();

    const outsideSend = jasmine.createSpy("outside decision");
    const outsideBridge = new RenderBridge(
      { postMessage: outsideSend },
      true,
      () => {},
    );
    const outsideRender = { publish: jasmine.createSpy("outside publish") };
    outsideBridge.receive(ticket);
    outsideBridge.frame(outside, false, outsideRender, { ...stats });
    expect(outsideSend.calls.mostRecent().args[0].accept).toBeTrue();

    bridge.receive(ticket);
    // Hold the cameraSeen receipt so the coordinator still sees the outside view.
    bridge.frame(home, true, render, stats);
    const reject = send.calls.mostRecent().args[0];
    expect(reject.accept).toBeFalse();
    expect(reject.deferHandoff).toBeTrue();
    expect(
      send.calls.allArgs().filter(([m]) => m.type === "camera").length,
    ).toBe(1);
    expect(render.publish).not.toHaveBeenCalled();
    expect(stats.collectionVersion).toBe(1);
    expect(ranges.active[0]).toBe(oldRange);
    acknowledge(reject, 1);
    expect(runtime.flight).toBeUndefined();
    expect(ranges.active[0]).toBe(oldRange);
    expect(cuts.pins.get(10)).toBe(oldCut);

    bridge.receive({ type: "cameraSeen", id: departure.id });
    bridge.frame(home, false, render, stats);
    const returned = send.calls.mostRecent().args[0];
    expect(returned.ended).toBeTrue();
    const returnedCamera = structuredClone(returned.camera);
    runtime.observe(returnedCamera, returned.ended);
    runtime.step();
    expect(runtime._visiblePreview.view.levels).toBe(cuts.active);
    expect(runtime._revisitEntry.pending).toBeFalse();
    expect(runtime.flight.plan).toBeUndefined();
    const sameCollection = offer();
    expect(sameCollection.target).toBe(1);
    bridge.receive({ type: "cameraSeen", id: returned.id });
    bridge.receive(sameCollection);
    bridge.frame(home, false, render, stats);
    const accept = send.calls.mostRecent().args[0];
    expect(accept.accept).toBeTrue();
    acknowledge(accept, 1);
    expect(runtime.settled).toBeFalse();
    respond([0, 1], [1, 0]);
    runtime.step();
    bridge.receive({
      type: "statistics",
      cameraId: returned.id,
      statistics: runtime.statistics,
    });
    expect(runtime.flight).toBeUndefined();
    expect(runtime._visiblePreview).toBeUndefined();
    expect(runtime._revisitView.camera).toBe(returnedCamera);
    expect(ranges.active[0]).toBe(oldRange);
    expect(render.upload).toHaveBeenCalledTimes(1);
    expect(render.publish).toHaveBeenCalledOnceWith(
      sameCollection.ids,
      sameCollection.groups,
      sameCollection.transform,
      undefined,
    );
    expect(bridge.settled).toBeTrue();
    runtime.destroy();
  });
});
