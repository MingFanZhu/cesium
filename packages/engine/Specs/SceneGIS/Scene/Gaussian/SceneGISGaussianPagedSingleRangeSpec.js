import RangeSource from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRangeSource.js";
import {
  fetchBatch,
  readCutBatch,
  readDemandRows,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedSingleRange", function () {
  const resource = { url: "data.bin", headers: { "X-Asset": "fixture" } };
  const spans = [
    { start: 0, end: 1 },
    { start: 8, end: 9 },
  ];

  function partial(lo, bytes, total) {
    return new Response(bytes, {
      status: 206,
      headers: {
        "Content-Range": `bytes ${lo}-${lo + bytes.byteLength - 1}/${total}`,
      },
    });
  }

  it("shares one probe and six body readers across overlapping batches of a file", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 128, signal);
    let probes = 0;
    let active = 0;
    let peak = 0;
    const fetch = spyOn(window, "fetch").and.callFake(async (url, init) => {
      expect(url).toBe(resource.url);
      expect(init.headers["X-Asset"]).toBe("fixture");
      expect(init.signal).toBe(signal);
      expect(init.cache).toBe("no-store");
      const range = init.headers.Range;
      if (range.includes(",")) {
        probes++;
        return new Response(null, { status: 416 });
      }
      const [, lo, hi] = range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
      const response = partial(lo, Uint8Array.of(lo, hi), 128);
      peak = Math.max(peak, ++active);
      const read = response.arrayBuffer.bind(response);
      spyOn(response, "arrayBuffer").and.callFake(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const bytes = await read();
        active--;
        return bytes;
      });
      return response;
    });

    const received = [];
    function batch(first, count) {
      const parts = Array.from({ length: count }, (_, i) => {
        const start = first + i * 4;
        return { start, end: start + 1 };
      });
      return fetchBatch(
        source,
        parts,
        signal,
        ({ start }, bytes, offset, n) => {
          expect(Array.from(bytes.subarray(offset, offset + n))).toEqual([
            start,
            start + 1,
          ]);
          received.push(start);
        },
      );
    }

    const receipts = await Promise.all([
      batch(0, 8),
      batch(32, 8),
      batch(64, 1),
    ]);
    receipts.push(await batch(68, 2));
    expect(probes).toBe(1);
    expect(peak).toBe(6);
    expect(received.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 19 }, (_, i) => i * 4),
    );
    expect(fetch).toHaveBeenCalledTimes(20);
    expect(receipts.reduce((n, r) => n + r.requests, 0)).toBe(20);
    expect(receipts.reduce((n, r) => n + r.bytes, 0)).toBe(38);
  });

  it("cancels an ignored multi-range body and places residual rows by destination", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 256, signal);
    const cancel = jasmine.createSpy("cancel");
    const fetch = spyOn(window, "fetch").and.callFake(
      async (url, { headers }) => {
        const range = headers.Range;
        if (range.includes(",")) {
          return new Response(new ReadableStream({ cancel }));
        }
        const lo = Number(range.slice(6).split("-")[0]);
        return partial(lo, Uint8Array.of(lo, lo + 1), 256);
      },
    );
    const rows = new Uint8Array(4);
    const receipt = await readDemandRows(
      source,
      { height: 2, residualStride: 2 },
      [
        { id: 100, row: 0 },
        { id: 1, row: 1 },
      ],
      rows,
      signal,
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(rows).toEqual(Uint8Array.of(200, 201, 2, 3));
    expect(receipt).toEqual({ lookupGET: 3, lookupBytes: 4 });
  });

  it("reuses a lone 206 part and keeps SH words paired with out-of-order cuts", async function () {
    const signal = new AbortController().signal;
    const totalBytes = 1024;
    const record = (start) =>
      Uint32Array.from({ length: 16 }, (_, i) => start + i);
    const fetch = spyOn(window, "fetch").and.callFake(
      async (url, { headers }) => {
        if (headers.Range === "bytes=0-63,640-703") {
          return partial(640, record(100), totalBytes);
        }
        expect(headers.Range).toBe("bytes=0-63");
        return partial(0, record(200), totalBytes);
      },
    );
    const request = {
      resource,
      totalBytes,
      shWords: 9,
      spans: [0, 10].map((start) => ({
        start: start * 64,
        end: start * 64 + 63,
        actions: [{ start, count: 1 }],
      })),
    };
    const batch = await readCutBatch(request, signal);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(batch.responseCount).toBe(2);
    expect(batch.responseBytes).toBe(128);
    expect(batch.order).toEqual(Uint16Array.of(1, 0));
    const words = new Uint32Array(batch.packed);
    expect([words[0], words[8], words[16], words[25]]).toEqual([
      100, 200, 107, 207,
    ]);
  });

  it("cancels a coalesced response before reading the gap between cuts", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 16, signal);
    const cancel = jasmine.createSpy("cancel");
    const combined = new Response(new ReadableStream({ cancel }), {
      status: 206,
      headers: { "Content-Range": "bytes 0-9/16" },
    });
    spyOn(window, "fetch").and.callFake(async (url, { headers }) => {
      if (headers.Range.includes(",")) {
        return combined;
      }
      const lo = Number(headers.Range.slice(6).split("-")[0]);
      return partial(lo, Uint8Array.of(lo, lo + 1), 16);
    });
    const accept = jasmine.createSpy("accept");
    expect(await fetchBatch(source, spans, signal, accept)).toEqual({
      bytes: 4,
      requests: 3,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledTimes(2);
  });

  it("does not retry unrelated HTTP errors or accept bad single ranges", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 16, signal);
    const accept = jasmine.createSpy("accept");
    const fetch = spyOn(window, "fetch").and.resolveTo(
      new Response(null, { status: 403 }),
    );
    await expectAsync(
      fetchBatch(source, spans, signal, accept),
    ).toBeRejectedWithError(/403/);
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.and.callFake(async (url, { headers }) =>
      headers.Range.includes(",")
        ? new Response(null, { status: 400 })
        : partial(3, Uint8Array.of(0, 1), 16),
    );
    await expectAsync(
      fetchBatch(source, spans, signal, accept),
    ).toBeRejectedWithError(/Invalid single range/);
    expect(accept).not.toHaveBeenCalled();
  });

  it("tries only one single range if the first cross-origin request fails before headers", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(
      { url: "https://assets.invalid/data.bin" },
      16,
      signal,
    );
    const accept = jasmine.createSpy("accept");
    const fetch = spyOn(window, "fetch").and.rejectWith(
      new TypeError("Failed to fetch"),
    );
    const parts = Array.from({ length: 8 }, (_, i) => ({
      start: i * 2,
      end: i * 2 + 1,
    }));
    const result = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        fetchBatch(source, parts, signal, accept),
      ),
    );
    expect(result.every((r) => r.reason?.name === "TypeError")).toBeTrue();
    expect(fetch.calls.allArgs().map(([, init]) => init.headers.Range)).toEqual(
      ["bytes=0-1,2-3,4-5,6-7,8-9,10-11,12-13,14-15", "bytes=0-1"],
    );
    expect(accept).not.toHaveBeenCalled();
  });

  it("rejects a server that also ignores single ranges for a large asset", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 16, signal);
    const cancel = jasmine.createSpy("cancel");
    const fetch = spyOn(window, "fetch").and.callFake(
      async () => new Response(new ReadableStream({ cancel })),
    );
    const accept = jasmine.createSpy("accept");
    await expectAsync(
      fetchBatch(source, spans, signal, accept),
    ).toBeRejectedWithError(/require HTTP Range/);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(accept).not.toHaveBeenCalled();
  });

  it("stops queued requests on abort", async function () {
    const controller = new AbortController();
    const { signal } = controller;
    const source = new RangeSource(resource, 64, signal);
    const accept = jasmine.createSpy("accept");
    let launched = 0;
    spyOn(window, "fetch").and.callFake(async (url, { headers }) => {
      if (headers.Range.includes(",")) {
        return new Response(null, { status: 416 });
      }
      const lo = Number(headers.Range.slice(6).split("-")[0]);
      if (++launched === 6) {
        controller.abort();
      }
      return partial(lo, Uint8Array.of(0), 64);
    });
    const parts = Array.from({ length: 16 }, (_, i) => ({
      start: i * 2,
      end: i * 2,
    }));
    const result = await Promise.allSettled([
      fetchBatch(source, parts, signal, accept),
      fetchBatch(source, parts, signal, accept),
    ]);
    expect(result.map((r) => r.reason?.name)).toEqual([
      "AbortError",
      "AbortError",
    ]);
    expect(launched).toBe(6);
    // Only the first single-range probe completed before the abort.
    expect(accept).toHaveBeenCalledTimes(1);
  });
});
