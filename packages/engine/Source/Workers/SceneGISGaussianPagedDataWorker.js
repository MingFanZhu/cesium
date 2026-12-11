import { readCutBatch } from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";
import RangeSource from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRangeSource.js";
const signal = new AbortController().signal;
let outstanding = 0;
let source;

self.onmessage = async ({ data: request }) => {
  const { id } = request;
  const start = performance.now();
  const concurrentFetchCount = ++outstanding;
  try {
    source ??= new RangeSource(
      request.resource,
      request.totalBytes,
      signal,
      request.allowWholeFile,
    );
    const batch = await readCutBatch(request, signal, source);
    self.postMessage(
      {
        type: "cutsReady",
        id,
        ...batch,
        rangeCount: batch.order.length,
        elapsed: performance.now() - start,
        concurrentFetchCount,
      },
      [batch.packed],
    );
  } catch (e) {
    self.postMessage({ type: "error", id, message: e.message, stack: e.stack });
  } finally {
    outstanding--;
  }
};
