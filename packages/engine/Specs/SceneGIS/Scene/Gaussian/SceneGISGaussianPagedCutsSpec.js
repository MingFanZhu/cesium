import { Resource } from "../../../../index.js";
import servePagedBootstrapFixture from "./servePagedBootstrapFixture.js";
import bootstrap from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBootstrap.js";
import Cuts, {
  applyDesired,
  updateDemand,
  satisfyDemand,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedCuts.js";
import Allocator from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedAllocator.js";
import { readCutBatch } from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Cuts", function () {
  it("reads a single range, preserving both leaf markers and skipping the gap", async function () {
    const words = Uint32Array.of(
      1,
      2,
      3,
      4,
      5,
      0x80123456,
      7,
      51,
      52,
      53,
      54,
      55,
      56,
      57,
      8,
      9,
      10,
      11,
      12,
      0x00345678,
      14,
    );
    const fetch = spyOn(window, "fetch").and.resolveTo(
      new Response(words, {
        status: 206,
        headers: { "Content-Range": "bytes 28-111/140" },
      }),
    );
    const batch = await readCutBatch(
      {
        resource: { url: "cuts", headers: { "X-Asset": "test" } },
        totalBytes: 140,
        spans: [
          {
            start: 32,
            end: 127,
            actions: [
              { start: 1, count: 1 },
              { start: 3, count: 1 },
            ],
          },
        ],
      },
      new AbortController().signal,
    );
    expect(fetch.calls.mostRecent().args[1].headers).toEqual({
      Range: "bytes=28-111",
      "X-Asset": "test",
    });
    expect(batch.order).toEqual(Uint16Array.of(0));
    expect(batch.responseBytes).toBe(84);
    expect(Array.from(new Uint32Array(batch.packed))).toEqual([
      1, 2, 3, 4, 5, 0x123456, 7, 0xffffffff, 8, 9, 10, 11, 12, 0x345678, 14, 0,
    ]);
  });

  it("carries an early leaf in the complete cut and keeps L0 drawable while waiting", async function () {
    const body = new Uint32Array(23);
    body.set([0, 0, 1, 3]);
    body.set([0, 0, 1 << 16, 0, 0, (2 << 16) | 1, 2, 0, (2 << 16) | 2], 12);
    const compressed = await new Response(
      new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
    const frame = new Uint8Array(4 + compressed.byteLength);
    new DataView(frame.buffer).setUint32(0, compressed.byteLength, true);
    frame.set(new Uint8Array(compressed), 4);
    const spec = {
      format: "sg-paged-2",
      roots: 1,
      height: 3,
      nodes: 5,
      grid: [{ base: 0, width: 4, low: [0, 0, 0], high: [0, 0, 0] }],
      payload: "cuts28.bin",
      residualRows: "ranges.bin",
    };
    const entry = new Resource({
      url: "entry.json",
      headers: { "X-Paged-Test": "bootstrap" },
    });
    const directory = new Uint8Array(
      Uint32Array.of(0, frame.byteLength).buffer,
    );
    const release = servePagedBootstrapFixture(
      entry.url,
      spec,
      directory,
      frame,
    );
    let asset;
    try {
      asset = await bootstrap(entry, 3, new AbortController().signal);
    } finally {
      release();
    }
    expect(Array.from(asset.counts)).toEqual([1, 2, 3]);
    const cuts = new Cuts(asset, 4096);
    const runtime = {
      asset,
      cuts,
      budget: 3,
      missing: new Map(),
      pages: { pending: new Set() },
    };
    expect(applyDesired(runtime, [0], [2], 1)).toBe(3);
    updateDemand(runtime, [0], [2]);
    expect(cuts.count(cuts.resolve())).toBe(1);
    const cut = runtime.missing.get(0);
    expect([cut.start, cut.count]).toEqual([2, 3]);
    const batch = [{ ...cut, words: new Uint32Array(24) }];
    cuts.arrive(batch);
    satisfyDemand(runtime.missing, batch);
    expect(runtime.missing.size).toBe(0);
    expect(cuts.count(cuts.resolve())).toBe(3);
    expect(cuts.active[0]).toBe(0);
  });

  it("holds an active cut while a lower target is missing, including an empty staged entry", function () {
    const asset = {
      spec: { roots: 1, height: 3 },
      table: Uint32Array.of(0, 0, 0, 10, 0, 0, 20, 0, 0),
      counts: Uint16Array.of(1, 3, 5),
    };
    const cuts = new Cuts(asset, 4096);
    const runtime = {
      asset,
      cuts,
      budget: 5,
      missing: new Map(),
      pages: { pending: new Map() },
    };
    cuts.active[0] = cuts.desired[0] = 2;
    const old = { ...cuts.descriptor(0, 2), words: new Uint32Array(40) };
    cuts.arrive([old]);
    applyDesired(runtime, [0], [1], 5);
    updateDemand(runtime, [0], [1]);
    expect(cuts.staged.has(0)).toBeFalse();
    expect(cuts.resolve()).toEqual(Uint8Array.of(2));
    cuts.release();
    expect(cuts.pins.get(old.start)).toBe(old);

    applyDesired(runtime, [0], [0], 3);
    expect(updateDemand(runtime, [0], [0])).toBe(1);
    expect(cuts.staged.has(0)).toBeFalse();
    expect(cuts.resolve()).toEqual(Uint8Array.of(0));
    expect(runtime.missing.size).toBe(0);
  });

  it("pins the same complete cut after retirement and a cache hit", function () {
    const cuts = new Cuts({ spec: { roots: 1 } }, 64);
    const cut = {
      r: 0,
      l: 1,
      start: 7,
      count: 2,
      words: new Uint32Array(16),
    };
    cut.words[15] = 123;
    cuts.arrive([cut]);
    expect(cuts.pinBytes).toBe(0);
    expect(cuts.store.spans.bytes).toBe(64);
    expect(cuts.take(7)).toBe(cut);
    expect(cuts.take(7)).toBe(cut);
    expect(cuts.stats.pageCacheHitCount).toBe(1);
    expect(cuts.pinBytes).toBe(64);
    expect(cuts.store.byCut.size).toBe(0);
    expect(cuts.store.spans.bytes).toBe(0);
    cuts.release();
    expect(cuts.pinBytes).toBe(0);
    expect(cuts.store.byCut.get(cut.start)).toBe(cut);
    expect(cuts.store.get(7).words[15]).toBe(123);
    expect(cuts.stats.cacheEvictionCount).toBe(0);
  });

  it("shares the inactive budget with a remembered cut and reuses it for normal demand", function () {
    const asset = {
      spec: { roots: 3, height: 2 },
      table: new Uint32Array(18),
      counts: Uint16Array.of(1, 2, 1, 2, 1, 2),
    };
    asset.table[3] = 10;
    asset.table[9] = 20;
    asset.table[15] = 30;
    const cuts = new Cuts(asset, 128);
    cuts.store.protect(Uint8Array.of(1, 0, 0));
    const detail = [10, 20, 30].map((start, r) => ({
      r,
      l: 1,
      start,
      count: 2,
      words: new Uint32Array(16),
    }));
    cuts.arrive(detail);
    expect(cuts.store.bytes).toBe(128);
    expect(cuts.store.protectedBytes).toBe(64);
    expect(Array.from(cuts.store.byCut.values())).toEqual([
      detail[0],
      detail[2],
    ]);
    expect(cuts.stats.cacheEvictionCount).toBe(1);

    const runtime = {
      asset,
      cuts,
      budget: 6,
      missing: new Map(),
      pages: { pending: new Map() },
    };
    expect(applyDesired(runtime, [0], [1], 3)).toBe(4);
    updateDemand(runtime, [0], [1]);
    expect(runtime.missing.size).toBe(0);
    expect(cuts.pins.get(10)).toBe(detail[0]);
    expect(cuts.store.protectedBytes).toBe(0);
    expect(cuts.store.bytes + cuts.pinBytes).toBe(128);

    cuts.staged.clear();
    cuts.release();
    cuts.store.protect(Uint8Array.of(0, 1, 0));
    cuts.arrive([detail[1]]);
    expect(cuts.store.protectedBytes).toBe(64);
    expect(cuts.store.byCut.get(10)).toBe(detail[0]);
    expect(cuts.store.byCut.get(20)).toBe(detail[1]);
    expect(cuts.store.byCut.has(30)).toBeFalse();
    expect(cuts.store.bytes).toBe(128);
  });

  it("reuses a released interior interval only after the transaction is accepted", function () {
    const pool = new Allocator(3, 12);
    const add = pool.plan([
      { tree: 0, level: 1, count: 4 },
      { tree: 1, level: 1, count: 5 },
    ]);
    pool.finish(add, true);
    const base = pool.active[0].base;
    const remove = pool.plan([{ tree: 0, level: 0, count: 1 }]);
    pool.finish(remove, false);
    expect(pool.active[0].base).toBe(base);
    pool.finish(remove, true);
    const next = pool.plan([{ tree: 2, level: 1, count: 4 }]);
    expect(next.changes[0].base).toBe(base);
    pool.finish(next, true);
    expect(pool.tail).toBe(12);
    expect(pool.active[0]).toBeUndefined();
  });
});
