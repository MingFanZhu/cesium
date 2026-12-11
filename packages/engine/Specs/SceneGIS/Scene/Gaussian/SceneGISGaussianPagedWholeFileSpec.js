import loadAsset from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBootstrapWorkerAsset.js";
import RangeSource, {
  maximumWholeAssetBytes,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRangeSource.js";
import {
  fetchBatch,
  readDemandRows,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedWholeFile", function () {
  const resource = { url: "file.bin", headers: { "X-Asset": "fixture" } };
  const oneByte = [{ start: 0, end: 0 }];
  const resources = {
    entry: { url: "entry.json" },
    directory: { url: "addresses.bin" },
    blocks: { url: "blocks.bin" },
  };

  function entry(nodes) {
    return {
      format: "sg-paged-2",
      roots: 1,
      height: 1,
      grid: [{ base: 0, width: 4, low: [0, 0, 0], high: [0, 0, 0] }],
      nodes,
    };
  }

  function fixture(nodes, compressedBytes) {
    const root = new Uint32Array(16);
    root.set([0, 0, 1, 1]);
    root[14] = 1 << 16;
    const block = new Uint8Array(compressedBytes);
    new DataView(block.buffer).setUint32(0, compressedBytes - 4, true);
    return {
      responses: {
        "entry.json": Response.json(entry(nodes)),
        "addresses.bin": new Response(Uint32Array.of(0, compressedBytes)),
        "blocks.bin": new Response(block),
      },
      // The built worker's strict gzip decoder is exercised by the other specs.
      decoder: () => ({ read: () => root.buffer, close() {} }),
    };
  }

  it("admits the exact combined limit and rejects one extra byte before pulling roots", async function () {
    const nodes = Math.floor((maximumWholeAssetBytes - 8 - 32) / 28);
    const bytes = maximumWholeAssetBytes - 8 - nodes * 28;
    let { responses, decoder } = fixture(nodes, bytes);
    const fetch = spyOn(window, "fetch").and.callFake(
      async (url) => responses[url],
    );
    const signal = new AbortController().signal;
    const { asset } = await loadAsset(resources, 1, decoder, signal);
    expect(asset.allowWholeFile).toBeTrue();
    expect(asset.rangeRequests).toBe(2);
    expect(asset.rangeBytes).toBe(8 + bytes);

    ({ responses, decoder } = fixture(nodes, bytes + 1));
    fetch.calls.reset();
    await expectAsync(
      loadAsset(resources, 1, decoder, signal),
    ).toBeRejectedWithError(/require HTTP Range/);
    expect(fetch.calls.allArgs().map(([url]) => url)).toEqual([
      "entry.json",
      "addresses.bin",
    ]);
  });

  it("cancels a 200 before reading when the entry already proves the asset is too large", async function () {
    const cancel = jasmine.createSpy("cancel");
    const directory = new Response(new ReadableStream({ cancel }));
    const getReader = spyOn(directory.body, "getReader").and.callThrough();
    spyOn(window, "fetch").and.callFake(async (url) =>
      url === "entry.json"
        ? Response.json(entry(maximumWholeAssetBytes))
        : directory,
    );
    await expectAsync(
      loadAsset(
        resources,
        1,
        jasmine.createSpy("decoder"),
        new AbortController().signal,
      ),
    ).toBeRejectedWithError(/require HTTP Range/);
    expect(getReader).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("loads a root-only asset with zero payload and residual lengths", async function () {
    const { responses, decoder } = fixture(0, 32);
    const fetch = spyOn(window, "fetch").and.callFake(
      async (url) => responses[url],
    );
    const signal = new AbortController().signal;
    const { asset } = await loadAsset(resources, 1, decoder, signal);
    expect(asset.allowWholeFile).toBeTrue();
    const source = new RangeSource(resource, 0, signal, true);
    expect(
      await readDemandRows(source, asset.spec, [], new Uint8Array(0), signal),
    ).toEqual({ lookupGET: 0, lookupBytes: 0 });
    expect(fetch.calls.allArgs().map(([url]) => url)).toEqual([
      "entry.json",
      "addresses.bin",
      "blocks.bin",
    ]);
  });

  it("shares the full root block file across separate bootstrap batches", async function () {
    const each = 300_000;
    const blocks = new Uint8Array(2 * each);
    const view = new DataView(blocks.buffer);
    view.setUint32(0, each - 4, true);
    view.setUint32(each, each - 4, true);
    const spec = entry(0);
    spec.roots = 2;
    spec.grid[0].high[0] = 1;
    const responses = {
      "entry.json": Response.json(spec),
      "addresses.bin": new Response(Uint32Array.of(0, each, each, each)),
      "blocks.bin": new Response(blocks),
    };
    const fetch = spyOn(window, "fetch").and.callFake(
      async (url) => responses[url],
    );
    const decode = jasmine
      .createSpy("decode")
      .and.callFake((buffer, offset) => {
        const root = new Uint32Array(16);
        const id = Number(offset > each);
        root.set([0, id, 1, 1]);
        root[14] = 1 << 16;
        root[15] = id;
        return root.buffer;
      });
    const { asset } = await loadAsset(
      resources,
      2,
      () => ({ read: decode, close() {} }),
      new AbortController().signal,
    );
    expect(asset.rangeRequests).toBe(2);
    expect(asset.rangeBytes).toBe(16 + blocks.byteLength);
    expect(fetch.calls.allArgs().map(([url]) => url)).toEqual([
      "entry.json",
      "addresses.bin",
      "blocks.bin",
    ]);
    expect(
      decode.calls
        .allArgs()
        .map(([, offset]) => offset)
        .sort((a, b) => a - b),
    ).toEqual([4, each + 4]);
    expect(asset.cellRoots.get(1)).toEqual(Uint32Array.of(1));
  });

  it("shares one full body between concurrent multispan and later range reads", async function () {
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 8, signal, true);
    let respond;
    const fetch = spyOn(window, "fetch").and.returnValue(
      new Promise((resolve) => {
        respond = resolve;
      }),
    );
    const consume = ({ start }, bytes, offset, length) =>
      received.push([start, ...bytes.subarray(offset, offset + length)]);
    const received = [];
    const first = fetchBatch(
      source,
      [
        { start: 2, end: 3 },
        { start: 6, end: 6 },
      ],
      signal,
      consume,
    );
    const second = fetchBatch(source, oneByte, signal, consume);
    expect(fetch).toHaveBeenCalledOnceWith(resource.url, {
      headers: { "X-Asset": "fixture", Range: "bytes=2-3,6-6" },
      signal,
      cache: "no-store",
    });
    respond(new Response(Uint8Array.of(10, 11, 12, 13, 14, 15, 16, 17)));
    expect(await Promise.all([first, second])).toEqual([
      { bytes: 8, requests: 1 },
      { bytes: 0, requests: 0 },
    ]);
    expect(
      await fetchBatch(source, [{ start: 7, end: 7 }], signal, consume),
    ).toEqual({ bytes: 0, requests: 0 });
    expect(received).toEqual([
      [2, 12, 13],
      [6, 16],
      [0, 10],
      [7, 17],
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects short and oversized decoded bodies before exposing any ranges", async function () {
    const fetch = spyOn(window, "fetch");
    const read = jasmine.createSpy("consume");
    const signal = new AbortController().signal;
    fetch.and.resolveTo(
      new Response(Uint8Array.of(1, 2), {
        headers: { "Content-Length": "4" },
      }),
    );
    await expectAsync(
      fetchBatch(
        new RangeSource(resource, 4, signal, true),
        oneByte,
        signal,
        read,
      ),
    ).toBeRejectedWithError(/Short paged full response/);
    const cancel = jasmine.createSpy("cancel");
    const oversized = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
      },
      cancel,
    });
    fetch.and.resolveTo(
      new Response(oversized, { headers: { "Content-Length": "4" } }),
    );
    await expectAsync(
      fetchBatch(
        new RangeSource(resource, 4, signal, true),
        oneByte,
        signal,
        read,
      ),
    ).toBeRejectedWithError(/exceeds its expected length/);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("aborts the in-flight body for both waiting readers", async function () {
    const controller = new AbortController();
    const { signal } = controller;
    const source = new RangeSource(resource, 4, signal, true);
    let requested;
    const reading = new Promise((resolve) => {
      requested = resolve;
    });
    const body = new ReadableStream(
      {
        start(stream) {
          signal.addEventListener("abort", () => stream.error(signal.reason), {
            once: true,
          });
        },
      },
      { highWaterMark: 0 },
    );
    spyOn(body, "getReader").and.callFake(() => {
      requested();
      return ReadableStream.prototype.getReader.call(body);
    });
    const fetch = spyOn(window, "fetch").and.resolveTo(new Response(body));
    const read = jasmine.createSpy("consume");
    const first = fetchBatch(source, oneByte, signal, read);
    const second = fetchBatch(source, oneByte, signal, read);
    const completed = Promise.allSettled([first, second]);
    await reading;
    controller.abort();
    expect((await completed).map((r) => r.reason?.name)).toEqual([
      "AbortError",
      "AbortError",
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("continues to require exact 206 offsets and rejects other status codes", async function () {
    const fetch = spyOn(window, "fetch");
    const read = jasmine.createSpy("consume");
    const signal = new AbortController().signal;
    const source = new RangeSource(resource, 4, signal, true);
    fetch.and.resolveTo(
      new Response(Uint8Array.of(9), {
        status: 206,
        headers: { "Content-Range": "bytes 0-0/4" },
      }),
    );
    expect(await fetchBatch(source, oneByte, signal, read)).toEqual({
      bytes: 1,
      requests: 1,
    });
    expect(read).toHaveBeenCalledTimes(1);
    fetch.and.resolveTo(
      new Response(Uint8Array.of(9), {
        status: 206,
        headers: { "Content-Range": "bytes 1-1/4" },
      }),
    );
    await expectAsync(
      fetchBatch(source, oneByte, signal, read),
    ).toBeRejectedWithError(/Invalid single range/);
    fetch.and.resolveTo(new Response(null, { status: 416 }));
    await expectAsync(
      fetchBatch(source, oneByte, signal, read),
    ).toBeRejectedWithError(/416/);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
