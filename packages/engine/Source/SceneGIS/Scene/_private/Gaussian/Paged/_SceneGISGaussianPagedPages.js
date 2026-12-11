import { planFresh } from "./_SceneGISGaussianPagedRanges.js";
import { pagedShWords } from "./_SceneGISGaussianPagedLayout.js";

function splitCutBatch({ packed, order }, { spans, points }, shWords) {
  if (
    !(packed instanceof ArrayBuffer) ||
    !(order instanceof Uint16Array) ||
    order.length !== spans.length ||
    packed.byteLength !== points * (8 + shWords) * 4
  ) {
    throw Error("Invalid compact cut reply");
  }
  const seen = new Uint8Array(spans.length);
  for (const index of order) {
    if (index >= spans.length || seen[index]) {
      throw Error("Invalid returned cut span");
    }
    seen[index] = 1;
  }
  const words = new Uint32Array(packed);
  const cuts = [];
  let offset = 0;
  let shOffset = points * 8;
  for (const index of order) {
    for (const { r, l, start, count } of spans[index].actions) {
      const end = offset + count * 8;
      // Each cut is charged and released independently by the cache.
      cuts.push({
        r,
        l,
        start,
        count,
        words: words.slice(offset, end),
        ...(shWords && {
          sh: words.slice(shOffset, shOffset + count * shWords),
        }),
      });
      offset = end;
      shOffset += count * shWords;
    }
  }
  return cuts;
}

/** @private */
export default class _SceneGISGaussianPagedPages {
  constructor(asset, workerUrl, ready, fail) {
    this.asset = asset;
    this.shWords = pagedShWords(asset.spec.shDegree);
    this.stride = 28 + this.shWords * 4;
    this.ready = ready;
    this.pending = new Map();
    this.requests = new Map();
    this.queue = [];
    this.serial = 0;
    this.paused = false;
    this.stats = {
      responses: 0,
      responseBytes: 0,
      arrivals: 0,
      peakConcurrent: 0,
      lastArrivalMs: 0,
      lastWorkerMs: 0,
    };
    this.worker = new Worker(workerUrl, { type: "module" });
    this.worker.onerror = (e) => fail(new Error(e.message));
    this.worker.onmessageerror = () => fail(new Error("Unreadable cut batch"));
    this.worker.onmessage = ({ data }) => {
      try {
        this.receive(data);
      } catch (e) {
        fail(e);
      }
    };
  }
  plan(actions, releasedPoints) {
    const fresh = [];
    for (const a of actions) {
      if (!this.pending.has(a.start)) {
        fresh.push(a);
      }
    }
    const batches = planFresh(
      fresh,
      this.asset.spec.nodes,
      this.shWords ? this.stride : 32,
    );
    for (const batch of batches) {
      let points = 0;
      for (const { actions } of batch.spans) {
        for (const action of actions) {
          points += releasedPoints(action);
        }
      }
      batch.releasedPoints = points;
    }
    this.queue = batches.sort((a, b) => b.releasedPoints - a.releasedPoints);
    this.cursor = 0;
    this.pump();
  }
  pump() {
    while (
      !this.paused &&
      this.requests.size < 12 &&
      this.cursor < this.queue.length
    ) {
      const batch = this.queue[this.cursor++],
        id = ++this.serial;
      const spans = batch.spans;
      let points = 0;
      for (const span of spans) {
        for (const action of span.actions) {
          this.pending.set(action.start, id);
          points += action.count;
        }
      }
      this.requests.set(id, { spans, points, start: performance.now() });
      this.worker.postMessage({
        id,
        resource: this.asset.payload,
        totalBytes: this.asset.spec.nodes * this.stride,
        allowWholeFile: this.asset.allowWholeFile,
        ...(this.shWords && { shWords: this.shWords }),
        spans,
      });
      this.stats.peakConcurrent = Math.max(
        this.stats.peakConcurrent,
        this.requests.size,
      );
    }
    if (this.cursor === this.queue.length) {
      this.cursor = 0;
      this.queue.length = 0;
    }
  }
  receive(m) {
    const req = this.requests.get(m.id);
    if (!req) {
      return;
    }
    if (m.type === "error") {
      throw new Error(m.message);
    }
    const cuts = splitCutBatch(m, req, this.shWords);
    this.requests.delete(m.id);
    for (const span of req.spans) {
      for (const { start } of span.actions) {
        if (this.pending.get(start) === m.id) {
          this.pending.delete(start);
        }
      }
    }
    this.stats.responses += m.responseCount;
    this.stats.responseBytes += m.responseBytes;
    this.stats.arrivals += cuts.length;
    this.stats.lastArrivalMs = performance.now() - req.start;
    this.stats.lastWorkerMs = m.elapsed;
    this.ready(cuts);
    this.pump();
  }
  destroy() {
    this.paused = true;
    this.worker.terminate();
    this.queue.length = 0;
    this.requests.clear();
    this.pending.clear();
  }
}
