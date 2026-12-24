import { RuntimeError } from "@cesium/core";

export const maximumWholeAssetBytes = 64 * 1024 * 1024;
export const rangeRequired =
  "Paged assets over 64 MiB require HTTP Range (206)";
const maximumSingleRequests = 6;

function cancelBody(response) {
  response.body?.cancel().catch(() => {});
}

function isMultipart(response) {
  return /^multipart\/byteranges\b/i.test(
    response.headers.get("Content-Type") ?? "",
  );
}

function singlePart(response, ranges, total) {
  const contentRange = response.headers.get("Content-Range");
  const index = ranges.findIndex(
    ([lo, hi]) => contentRange === `bytes ${lo}-${hi}/${total}`,
  );
  if (index >= 0) {
    return { split: true, response, index };
  }
  // A coalesced response can include arbitrarily large gaps between cuts.
  cancelBody(response);
  if (contentRange === `bytes ${ranges[0][0]}-${ranges.at(-1)[1]}/${total}`) {
    return { split: true, probeRequests: 1 };
  }
  throw new RuntimeError("Invalid single range");
}

async function readWhole(response, total, signal) {
  const bytes = new Uint8Array(total);
  const reader = response.body?.getReader();
  let offset = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        break;
      }
      if (value.byteLength > total - offset) {
        throw new RuntimeError(
          "Paged full response exceeds its expected length",
        );
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    signal.throwIfAborted();
    if (offset !== total) {
      throw new RuntimeError("Short paged full response");
    }
    return bytes;
  } catch (error) {
    reader?.cancel().catch(() => {});
    throw error;
  } finally {
    reader?.releaseLock();
  }
}

/**
 * One owner per file within a primitive. Share capability probes and the
 * single-range request budget across all batches reading this file.
 * @private
 */
export default class _SceneGISGaussianPagedRangeSource {
  constructor(resource, total, signal, allowWhole = false) {
    this.total = total;
    this._resource = resource;
    this._signal = signal;
    this._allowWhole = allowWhole;
    this._activeSingles = 0;
    this._waitingSingles = [];
  }

  get hasWholeFile() {
    return this._whole !== undefined;
  }

  openBatch(ranges) {
    const parts = ranges.map(([lo, hi]) => `${lo}-${hi}`);
    return this.open(`bytes=${parts.join(",")}`, ranges);
  }

  async open(range, ranges) {
    const signal = this._signal;
    signal.throwIfAborted();
    while (this._probe) {
      await this._probe;
      signal.throwIfAborted();
    }
    if (this._whole) {
      return { whole: await this._whole, responseBytes: 0 };
    }
    if (ranges && this._multiRange === false) {
      return { split: true };
    }
    const probeMulti = ranges?.length > 1 && this._multiRange === undefined;
    const probeWhole = this._allowWhole && !this._rangeKnown;
    if (!probeMulti && !probeWhole) {
      return this._request(range, ranges);
    }
    this._probe = this._request(range, ranges);
    try {
      return await this._probe;
    } finally {
      this._probe = undefined;
    }
  }

  // Hold the slot through body consumption. Each batch queues at most six
  // readers, regardless of the number of spans in its original Range header.
  async readSingles(count, read) {
    let next = 0;
    // Confirm one complete response before queuing readers. Otherwise each
    // queued batch could repeat a failed probe when it gets its first slot.
    if (this._singleProbe) {
      await this._singleProbe;
    } else if (!this._rangeKnown && !this._whole) {
      this._singleProbe = read(next++);
      try {
        await this._singleProbe;
      } finally {
        this._singleProbe = undefined;
      }
    }

    const run = async () => {
      while (next < count) {
        if (this._activeSingles < maximumSingleRequests) {
          this._activeSingles++;
        } else {
          await new Promise((resolve) => this._waitingSingles.push(resolve));
        }
        try {
          this._signal.throwIfAborted();
          if (next < count) {
            await read(next++);
          }
        } catch (error) {
          next = count;
          throw error;
        } finally {
          const resume = this._waitingSingles.shift();
          if (resume) {
            resume();
          } else {
            this._activeSingles--;
          }
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(count - next, maximumSingleRequests) },
        run,
      ),
    );
  }

  async _request(range, ranges) {
    const { url, headers } = this._resource;
    const signal = this._signal;
    const multi = ranges?.length > 1;
    let response;
    try {
      response = await fetch(url, {
        headers: { ...headers, Range: range },
        signal,
        cache: "no-store",
      });
    } catch (error) {
      signal.throwIfAborted();
      // Browsers report a rejected multi-range preflight as a network error.
      // Probe one simple range before allowing any fan-out.
      const location = globalThis.location;
      if (
        multi &&
        this._multiRange === undefined &&
        error instanceof TypeError &&
        location &&
        new URL(url, location.href).origin !== location.origin
      ) {
        this._multiRange = false;
        this._rangeKnown = false;
        return { split: true };
      }
      throw error;
    }
    if (response.status === 206) {
      this._rangeKnown = true;
      if (multi) {
        if (!isMultipart(response)) {
          const part = singlePart(response, ranges, this.total);
          this._multiRange = false;
          return part;
        }
        this._multiRange ??= true;
      }
      return { response };
    }
    if (
      response.status === 200 &&
      (response.headers.has("Content-Range") || isMultipart(response))
    ) {
      cancelBody(response);
      throw new RuntimeError("Invalid paged full response headers");
    }
    if (
      multi &&
      ([400, 416, 431, 501].includes(response.status) ||
        (response.status === 200 && (!this._allowWhole || this._rangeKnown)))
    ) {
      cancelBody(response);
      this._multiRange = false;
      return { split: true, probeRequests: 1 };
    }
    if (response.status !== 200) {
      cancelBody(response);
      throw new RuntimeError(
        `Expected paged HTTP 206 or 200, got ${response.status}`,
      );
    }
    if (!this._allowWhole) {
      cancelBody(response);
      throw new RuntimeError(rangeRequired);
    }
    if (this._whole) {
      // A server can honor one range but ignore another. Keep the first full body.
      cancelBody(response);
      return { whole: await this._whole, responseBytes: 0 };
    }
    this._whole = readWhole(response, this.total, signal);
    return { whole: await this._whole, responseBytes: this.total };
  }
}
