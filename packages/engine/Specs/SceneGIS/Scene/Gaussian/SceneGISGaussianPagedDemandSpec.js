import Runtime from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRuntime.js";
import Cuts, {
  applyDesired,
  updateDemand,
  satisfyDemand,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedCuts.js";
import Pages from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedPages.js";
import {
  planFresh,
  readCutBatch,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";

function randomSequence(seed) {
  return function (limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * limit);
  };
}

function requestDescriptors(rows) {
  const table = new Uint32Array(rows.length * 6),
    counts = new Uint16Array(rows.length * 2);
  const cuts = new Cuts(
    { table, counts, spec: { roots: rows.length, height: 2 } },
    0,
  );
  return rows.map(({ r, start, count }) => {
    table[r * 6 + 3] = start;
    counts[r * 2 + 1] = count;
    return cuts.descriptor(r, 1);
  });
}

// The reference orders all positive gaps, then opens as many physical spans
// as there are page runs. Equal gaps break at the earlier action first.
function referencePlan(actions, records, cap) {
  const sorted = actions.slice().sort((a, b) => a.start - b.start);
  const gaps = [];
  let end,
    required = 0;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (a.start > end) {
      gaps.push([i, a.start - end]);
      required += Number(a.start >>> 7 > ((end - 1) >>> 7) + 1);
    }
    end = a.start + a.count;
  }
  const breaks = new Set(
    gaps
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, required)
      .map((g) => g[0]),
  );
  const limit = Math.floor(2042 / (2 * String(records * 32).length + 2));
  const batches = [];
  let batch, span;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i],
      lo = a.start * 32,
      hi = (a.start + a.count) * 32 - 1;
    if (
      span &&
      !breaks.has(i) &&
      hi - span.start + 1 <= cap &&
      batch.bytes + hi - span.end <= cap
    ) {
      batch.bytes += hi - span.end;
      span.end = hi;
      span.actions.push(a);
    } else {
      if (
        !batch ||
        batch.spans.length >= limit ||
        batch.bytes + hi - lo + 1 > cap ||
        (span && !breaks.has(i) && hi - span.start + 1 <= cap)
      ) {
        batch = { spans: [], bytes: 0, limit };
        batches.push(batch);
      }
      span = { start: lo, end: hi, actions: [a] };
      batch.spans.push(span);
      batch.bytes += hi - lo + 1;
    }
  }
  return batches;
}

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Demand and range planning", function () {
  it("matches ordered cuts, spans, byte caps and header limits including stable ties", function () {
    const random = randomSequence(2281),
      starts = [0, 0, 1];
    let cursor = 2;
    for (const gap of [127, 128, 128, 129, 253, 254, 254, 255, 256]) {
      cursor += gap + 1;
      starts.push(cursor);
    }
    const large = Array.from({ length: 6500 }, (_, i) => ({
      start: (i % 2 ? 0x80000000 : 0) + random(65000) * 256,
      count: 1,
      r: i,
    }));
    for (const rows of [
      [],
      starts.map((start, r) => ({ start, count: 1, r })),
      [
        { start: 0, count: 65535, r: 0 },
        { start: 65535, count: 32, r: 1 },
      ],
      large,
    ]) {
      const actions = requestDescriptors(rows);
      for (const cap of [8192, 2097152]) {
        const actual = planFresh(actions.slice(), 0xffffffff, 32, cap);
        const expected = referencePlan(actions, 0xffffffff, cap);
        expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
      }
    }
  });

  it("uses reply-time residency and probes only the best cut at the mask boundary", function () {
    for (const [height, delta, resident, useMask] of [
      [16, 8192, 32768, true],
      [16, 8192, 32769, false],
      [16, 8191, 32764, false],
      [17, 8192, 32768, false],
    ]) {
      const roots = Math.max(delta, resident);
      const asset = {
        spec: { roots, height },
        table: new Uint32Array(3 * roots * height),
        counts: new Uint16Array(roots * height).fill(1),
      };
      for (let i = 0; i < roots * height; i++) {
        asset.table[3 * i] = i;
      }
      const cuts = new Cuts(asset, 32 * resident);
      const record = (r, l) => ({
        ...cuts.descriptor(r, l),
        words: new Uint32Array(8),
      });
      for (let r = 4; r < resident; r++) {
        cuts.store.add(record(r, 1));
      }
      cuts.desired.fill(1);
      const old = record(2, 3);
      cuts.store.add(old);
      let sent;
      Runtime.prototype.evaluate.call({
        cuts,
        evaluationDirty: true,
        selector: {
          postMessage(m) {
            sent = m.available;
          },
        },
      });
      expect(sent[2]).toBe(1 << 3);
      cuts.store.spans.remove(old.start);
      const top = record(0, height - 1);
      const middle = record(1, 7);
      const low = record(1, 2);
      const upper = record(1, 12);
      cuts.arrive([top, low], undefined);
      cuts.store.add(middle);
      cuts.store.add(upper);
      expect(cuts.pins.size + cuts.store.byCut.size).toBe(resident);
      // Keep the low level pinned while a higher eligible level is in the LRU.
      cuts.take(low.start);
      const ids = Uint32Array.from({ length: delta }, (_, r) => r);
      const values = new Uint8Array(delta);
      values.set([height - 1, 10, 3]);
      const rt = { cuts, missing: new Map(), pages: { pending: new Map() } };
      applyDesired(
        { ...rt, asset, budget: 3000000 },
        ids,
        values,
        cuts.count(cuts.desired),
      );
      const take = spyOn(cuts, "take").and.callThrough();
      expect(updateDemand(rt, ids, values)).toBe(2);
      expect(take.calls.count()).toBe(useMask ? 2 : 8);
      expect(cuts.pins.get(cuts.staged.get(0))).toBe(top);
      expect(cuts.pins.get(cuts.staged.get(1))).toBe(middle);
      expect(Array.from(rt.missing.keys())).toEqual([1, 2]);
      expect(cuts.pinBytes).toBe(96);
      expect(cuts.store.byCut.get(upper.start)).toBe(upper);
    }
  });

  it("prioritizes releases by points while keeping equal batches and in-flight requests in order", function () {
    const sizes = requestDescriptors(
      Array.from({ length: 20 }, (_, r) => ({
        r,
        l: 1,
        start: r * 100000,
        count: 65535,
      })),
    );
    const pages = Object.assign(Object.create(Pages.prototype), {
      asset: { spec: { nodes: 3000000 }, payload: {} },
      shWords: 0,
      stride: 28,
      queue: [],
      serial: 0,
      requests: new Map(),
      pending: new Map(),
      stats: { peakConcurrent: 0 },
      worker: { postMessage: () => {} },
    });
    pages.plan(sizes, () => 0);
    expect(pages.requests.size).toBe(12);
    const keys = Array.from(pages.pending.keys());
    const releases = { 2: 100, 17: 20, 18: 10, 19: 10 };
    pages.plan(
      [sizes[19], sizes[16], sizes[18], sizes[17], sizes[2]],
      ({ r }) => releases[r] ?? 0,
    );
    expect(Array.from(pages.pending.keys())).toEqual(keys);
    expect(
      pages.queue.flatMap((b) => b.spans.flatMap((s) => s.actions)),
    ).toEqual([sizes[17], sizes[18], sizes[19], sizes[16]]);
    const id = pages.pending.get(sizes[2].start);
    pages.ready = jasmine.createSpy();
    pages.receive({
      id,
      order: Uint16Array.of(0),
      packed: new ArrayBuffer(sizes[2].count * 32),
      responseBytes: sizes[2].count * 28,
      responseCount: 1,
      elapsed: 0,
    });
    expect(pages.ready.calls.mostRecent().args[0][0].start).toBe(
      sizes[2].start,
    );
    expect(pages.requests.size).toBe(12);
    expect(pages.pending.has(sizes[2].start)).toBeFalse();
    expect(pages.pending.has(sizes[17].start)).toBeTrue();
  });

  it("keeps directional words with their independently resident cut across reversed MIME parts", async function () {
    const stride = 64; // SH2, including the ninth RGB word.
    const totalBytes = 200 * stride;
    const lo = { r: 0, l: 1, start: 1, count: 1 };
    const hi = { r: 1, l: 2, start: 139, count: 1 };
    const spans = [lo, hi].map((action) => ({
      start: action.start * stride,
      end: (action.start + 1) * stride - 1,
      actions: [action],
    }));
    const request = {
      resource: { url: "cuts" },
      totalBytes,
      spans,
      shWords: 9,
    };
    const data = (base) => Uint32Array.from({ length: 16 }, (_, k) => base + k);
    const header = (index) =>
      `--sh-test\r\nContent-Range: bytes ${spans[index].start}-${spans[index].end}/${totalBytes}\r\n\r\n`;
    const response = (tail) =>
      new Response(
        new Blob([
          header(1),
          data(100),
          "\r\n",
          header(0),
          data(200),
          "\r\n",
          `--sh-test${tail}\r\n`,
        ]),
        {
          status: 206,
          headers: { "Content-Type": "multipart/byteranges; boundary=sh-test" },
        },
      );
    const fetch = spyOn(window, "fetch").and.resolveTo(response("-"));
    const signal = new AbortController().signal;
    await expectAsync(readCutBatch(request, signal)).toBeRejectedWithError(
      "Bad closing boundary",
    );
    fetch.and.resolveTo(response("--"));
    const batch = await readCutBatch(request, signal);
    expect(batch.order).toEqual(Uint16Array.of(1, 0));
    const ready = jasmine.createSpy();
    const pages = Object.assign(Object.create(Pages.prototype), {
      shWords: 9,
      requests: new Map([[1, { spans, points: 2, start: performance.now() }]]),
      pending: new Map(),
      stats: { responses: 0, arrivals: 0, responseBytes: 0 },
      queue: [],
      ready,
    });
    pages.receive({ ...batch, id: 1 });
    const [first, second] = ready.calls.mostRecent().args[0];
    expect(first.start).toBe(139);
    expect(first.words[0]).toBe(100);
    expect(first.sh).toEqual(data(100).slice(7));
    expect(second.start).toBe(1);
    expect(second.sh).toEqual(data(200).slice(7));
    structuredClone(first.sh.buffer, { transfer: [first.sh.buffer] });
    expect(second.sh.byteLength).toBe(36);
  });

  it("delivers an unaligned reverse multipart in wire order and owns each cut independently", async function () {
    const high = { r: 1, l: 2, start: 130, count: 1 };
    const low = { r: 0, l: 1, start: 2, count: 1 };
    const spans = [
      { start: 64, end: 95, actions: [low] },
      { start: 4160, end: 4191, actions: [high] },
    ];
    const boundary = "response-cut";
    const header = (lo) =>
      `--${boundary}\r\nContent-Range: bytes ${lo}-${lo + 27}/5600\r\n\r\n`;
    expect(header(3640).length % 4).not.toBe(0);

    const highData = Uint32Array.of(100, 102, 103, 104, 105, 0xff123456, 107);
    const lowData = Uint32Array.of(200, 202, 203, 204, 205, 0x44345678, 207);
    const makeResponse = (closing) =>
      new Response(
        new Blob([
          header(3640),
          highData,
          "\r\n",
          header(56),
          lowData,
          "\r\n",
          `--${boundary}${closing}\r\n`,
        ]),
        {
          status: 206,
          headers: {
            "Content-Type": `multipart/byteranges; boundary=${boundary}`,
          },
        },
      );
    const fetch = spyOn(window, "fetch");
    const request = { resource: { url: "cuts" }, totalBytes: 5600, spans };
    const signal = new AbortController().signal;
    const ready = jasmine.createSpy();
    const pages = Object.assign(Object.create(Pages.prototype), {
      shWords: 0,
      requests: new Map([[1, { spans, points: 2, start: performance.now() }]]),
      pending: new Map([
        [2, 1],
        [130, 1],
      ]),
      stats: { responses: 0, arrivals: 0, responseBytes: 0 },
      queue: [],
      ready,
    });

    fetch.and.resolveTo(makeResponse("-"));
    await expectAsync(readCutBatch(request, signal)).toBeRejectedWithError(
      "Bad closing boundary",
    );
    expect(() =>
      pages.receive({ id: 1, type: "error", message: "Bad closing boundary" }),
    ).toThrowError("Bad closing boundary");
    expect(() =>
      pages.receive({
        id: 1,
        order: Uint16Array.of(1, 1),
        packed: new ArrayBuffer(64),
      }),
    ).toThrowError("Invalid returned cut span");
    expect(() =>
      pages.receive({
        id: 1,
        order: Uint16Array.of(1, 0),
        packed: new ArrayBuffer(32),
      }),
    ).toThrowError("Invalid compact cut reply");
    expect(ready).not.toHaveBeenCalled();
    expect(pages.pending.size).toBe(2);

    fetch.and.resolveTo(makeResponse("--"));
    const batch = await readCutBatch(request, signal);
    expect(fetch.calls.mostRecent().args[1].headers.Range).toBe(
      "bytes=56-83,3640-3667",
    );
    expect(batch.order).toEqual(Uint16Array.of(1, 0));
    expect(batch.packed.byteLength).toBe(64);
    const reply = structuredClone(
      { ...batch, id: 1 },
      { transfer: [batch.packed] },
    );
    pages.receive(reply);
    expect(pages.pending.size).toBe(0);

    const [first, second] = ready.calls.mostRecent().args[0];
    expect(first).toEqual({
      ...high,
      words: Uint32Array.of(100, 102, 103, 104, 105, 0x123456, 107, 0xffffffff),
    });
    expect(second).toEqual({
      ...low,
      words: Uint32Array.of(200, 202, 203, 204, 205, 0x345678, 207, 0),
    });
    structuredClone(reply.packed, { transfer: [reply.packed] });
    expect(first.words.buffer.byteLength).toBe(32);
    structuredClone(first.words.buffer, { transfer: [first.words.buffer] });
    expect(second.words.buffer.byteLength).toBe(32);
    expect(second.words[6]).toBe(207);
  });

  function verifyResidentCuts(sparse) {
    const roots = 9000,
      height = 7,
      asset = {
        spec: { roots, height },
        table: new Uint32Array(roots * height * 3),
        counts: new Uint16Array(roots * height),
      };
    for (let i = 0; i < asset.counts.length; i++) {
      asset.table[i * 3] = i * 8;
      asset.counts[i] = (i % height) + 1;
    }
    function runtime() {
      return {
        asset,
        cuts: new Cuts(asset, 48 * roots),
        pages: { pending: new Map() },
        missing: new Map(),
        budget: 3000000,
      };
    }
    const a = runtime(),
      b = runtime(),
      random = randomSequence(904),
      ids = Uint32Array.from({ length: roots }, (_, i) => i);
    for (let i = roots - 1; i > 0; i--) {
      const j = random(i + 1);
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    const values = Uint8Array.from(ids, () => 1 + random(height - 1));
    for (const r of ids) {
      const l = 1 + random(height - 1),
        mode = random(sparse ? 20 : 4);
      for (const rt of [a, b]) {
        const c = rt.cuts,
          cut = { ...c.descriptor(r, l), words: new Uint32Array(8) };
        if (mode === 0) {
          c.pins.set(cut.start, cut);
          c.pinBytes += 32;
          c.staged.set(r, cut.start);
        }
        if (mode === 1) {
          c.store.add(cut);
        }
        if (mode < 2 && l > 1) {
          c.store.add({
            ...c.descriptor(r, l - 1),
            words: new Uint32Array(8),
          });
        }
        if (mode === 2) {
          rt.pages.pending.set(cut.start, 1);
        }
      }
    }
    function cachedLevels(cuts) {
      const result = new Map();
      for (const { value } of cuts.store.spans.entries.values()) {
        if (!result.has(value.r)) {
          result.set(value.r, new Set());
        }
        result.get(value.r).add(value.l);
      }
      return result;
    }
    function reference(rt, rootIds, levels) {
      const resident = cachedLevels(rt.cuts);
      const c = rt.cuts;
      let changed = 0;
      rootIds.forEach((r, i) => {
        const l = levels[i];
        let best;
        for (let j = l; j > 0; j--) {
          const start = asset.table[(r * height + j) * 3];
          best = c.pins.get(start);
          if (!best && resident.get(r)?.has(j)) {
            best = c.take(start);
          }
          if (best) {
            break;
          }
        }
        if (c.staged.get(r) !== best?.start) {
          changed++;
          if (best) {
            c.staged.set(r, best.start);
          } else {
            c.staged.delete(r);
          }
        }
        if (l && best?.l !== l) {
          const next = c.descriptor(r, l);
          rt.missing.set(r, next);
          if (!rt.pages.pending.has(next.start)) {
            c.stats.pageCacheMissCount++;
          }
        } else {
          rt.missing.delete(r);
        }
      });
      return changed;
    }
    function verify(keys, levels) {
      for (const rt of [a, b]) {
        applyDesired(rt, keys, levels, rt.cuts.count(rt.cuts.desired));
      }
      expect(updateDemand(a, keys, levels)).toBe(reference(b, keys, levels));
      function state(rt) {
        const c = rt.cuts;
        return JSON.stringify([
          Array.from(c.desired),
          Array.from(c.staged),
          Array.from(rt.missing),
          Array.from(c.pins.keys()),
          Array.from(c.store.spans.entries.keys()),
          c.pinBytes,
          c.store.spans.bytes,
          c.stats,
        ]);
      }
      expect(state(a)).toBe(state(b));
      const expected = new Uint16Array(roots);
      for (const cut of b.cuts.pins.values()) {
        expected[cut.r] |= 1 << cut.l;
      }
      for (const [root, levels] of cachedLevels(b.cuts)) {
        for (const level of levels) {
          expected[root] |= 1 << level;
        }
      }
      Runtime.prototype.evaluate.call({
        cuts: a.cuts,
        evaluationDirty: true,
        selector: {
          postMessage({ available }) {
            expect(available).toEqual(expected);
          },
        },
      });
    }
    verify(ids, values);
    for (const rt of [a, b]) {
      const c = rt.cuts,
        flight = c.resolve();
      const batch = Array.from(rt.missing.values())
        .slice(0, 100)
        .map((cut) => ({ ...cut, words: new Uint32Array(8) }));
      c.arrive(batch, flight);
      satisfyDemand(rt.missing, batch);
      const before = rt.missing.size;
      satisfyDemand(
        rt.missing,
        Array.from(rt.missing.values())
          .slice(0, 10)
          .map((cut) => ({ ...cut, start: cut.start + 1 })),
      );
      expect(rt.missing.size).toBe(before);
      c.release(flight);
    }
    const subset = ids.slice(0, 600);
    verify(
      subset,
      Uint8Array.from(subset, (r) => (a.cuts.desired[r] + 1) % height),
    );
  }
  it("matches the reference across arrivals and retirement with dense residency", function () {
    verifyResidentCuts(false);
  });
  it("matches the reference across arrivals and retirement with sparse residency", function () {
    verifyResidentCuts(true);
  });
  it("consumes complete replies in order while paused and ignores delivery after destruction", function () {
    function worker() {
      return {
        postMessage: jasmine.createSpy(),
        terminate: jasmine.createSpy(),
      };
    }
    spyOn(window, "Worker").and.callFake(worker);
    const asset = {
      spec: { roots: 2, height: 2, nodes: 8 },
      table: Uint32Array.from([0, 0, 0, 2, 0, 0, 1, 0, 0, 4, 0, 0]),
      counts: Uint16Array.of(1, 2, 1, 2),
    };
    const order = worker();
    const wake = jasmine.createSpy();
    const post = jasmine.createSpy();
    const fail = jasmine.createSpy();
    const rt = new Runtime(
      asset,
      {
        capacity: 8,
        budget: 5,
        maximumCacheBytes: 200,
        version: 0,
        serial: 0,
        dataUrl: "data.js",
        selectionUrl: "selection.js",
      },
      order,
      wake,
      post,
      fail,
    );
    const camera = {
      position: [0, 0, 0],
      direction: [0, 0, -1],
      up: [0, 1, 0],
      projectionMatrix: [],
      viewMatrix: [],
      transformRevision: 0,
    };
    rt.camera = camera;
    rt.anchor = camera;
    function observe(revision) {
      rt.cameraRevision = revision;
      rt.evaluationDirty = true;
      rt.evaluate();
    }
    function deliver(revision, ids, values) {
      rt.selector.onmessage({
        data: {
          cameraRevision: revision,
          ids: Uint32Array.from(ids),
          values: Uint8Array.from(values),
        },
      });
    }
    observe(1);
    observe(2);
    observe(3);
    expect(rt.sentRevision).toBe(1);
    rt.pages.paused = true;
    deliver(1, [1, 0], [1, 1]);
    expect(rt.acceptedEvaluation).toBe(1);
    expect(Array.from(rt.missing.keys())).toEqual([1, 0]);
    expect(rt.pages.pending.size).toBe(0);
    expect(wake).toHaveBeenCalled();
    rt.pages.paused = false;
    rt.pages.pump();
    expect(rt.pages.pending.size).toBe(2);
    rt.evaluate();
    expect(rt.sentRevision).toBe(3);
    deliver(3, [0], [0]);
    expect(Array.from(rt.missing.keys())).toEqual([1]);
    const req = rt.pages.pending.get(2);
    rt.pages.receive({
      id: req,
      packed: new ArrayBuffer(128),
      order: Uint16Array.of(0),
      elapsed: 0,
      responseBytes: 112,
      responseCount: 1,
    });
    expect(rt.missing.size).toBe(0);
    expect(Array.from(rt.cuts.resolve())).toEqual([0, 1]);
    expect(rt.cuts.store.get(2, false)).toBeDefined();
    rt.issue();
    expect(rt.flight.sent).toBeUndefined();
    observe(4);
    deliver(4, [1], [0]);
    expect(rt.cuts.pins.has(4)).toBeTrue();
    rt.advance();
    expect(rt.flight).toBeUndefined();
    expect(rt.cuts.store.get(4, false)).toBeDefined();

    function preparePending() {
      const job = rt.flight;
      while (!job.attributesReady) {
        rt.advance();
      }
      const attributes = post.calls
        .allArgs()
        .find(([m]) => m.type === "attributes" && m.id === job.id);
      if (attributes) {
        rt.uploaded(job.id);
      }
    }
    function acknowledge(accepted) {
      const job = rt.flight;
      const buffer = new ArrayBuffer(rt.budget * 4);
      rt.reply({
        id: job.id,
        base: job.base,
        target: job.target,
        ids: new Float32Array(buffer, 0, job.count),
        elapsed: 0,
      });
      rt.advance();
      const offers = post.calls.allArgs().filter(([m]) => m.type === "offer");
      if (accepted) {
        expect(offers.length).toBe(1);
        expect(offers[0][0].id).toBe(job.id);
        rt.decide(job.id, true, buffer);
        expect(Array.from(rt.cuts.active)).toEqual([0, 0]);
        expect(rt.ranges.detailCount).toBe(0);
        expect(rt.cuts.pins.has(4)).toBeTrue();
      } else {
        expect(offers.length).toBe(1);
        expect(rt.ranges.detailCount).toBe(2);
      }
      expect(job.accept).toBe(accepted);
      expect(order.postMessage).toHaveBeenCalledWith(
        { type: "ack", id: job.id, accept: accepted, buffer },
        [buffer],
      );
      rt.reply({
        type: "ack",
        id: job.id,
        version: accepted ? job.target : rt.version,
      });
      expect(Array.from(rt.cuts.active)).toEqual([0, 1]);
      expect(rt.ranges.detailCount).toBe(2);
      expect(rt.cuts.pins.has(4)).toBeTrue();
    }
    observe(5);
    deliver(5, [1], [1]);
    rt.issue();
    preparePending();
    acknowledge(true);
    observe(6);
    deliver(6, [1], [0]);
    rt.issue();
    preparePending();
    observe(7);
    deliver(7, [1], [1]);
    acknowledge(false);
    observe(8);
    rt.destroy();
    deliver(8, [1], [0]);
    expect(rt.acceptedEvaluation).toBe(7);
    expect(rt.selector.terminate).toHaveBeenCalled();
    expect(rt.pages.worker.terminate).toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });
});
