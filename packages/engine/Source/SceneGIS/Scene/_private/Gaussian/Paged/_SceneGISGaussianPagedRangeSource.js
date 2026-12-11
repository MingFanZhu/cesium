import RuntimeError from "../../../../../Core/RuntimeError.js";

export const maximumWholeAssetBytes = 64 * 1024 * 1024;
export const rangeRequired =
  "Paged assets over 64 MiB require HTTP Range (206)";

function cancelBody(response) {
  response.body?.cancel().catch(() => {});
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
 * One owner per file within a primitive. Discover the server's behavior before
 * fanning out requests for a file that can use the bounded whole-file path.
 * @private
 */
export default class _SceneGISGaussianPagedRangeSource {
  constructor(resource, total, signal, allowWhole = false) {
    this.total = total;
    this._resource = resource;
    this._signal = signal;
    this._allowWhole = allowWhole;
  }

  get hasWholeFile() {
    return this._whole !== undefined;
  }

  async open(range) {
    const signal = this._signal;
    signal.throwIfAborted();
    if (this._probe) {
      await this._probe;
      signal.throwIfAborted();
    }
    if (this._whole) {
      return { whole: await this._whole, responseBytes: 0 };
    }
    if (!this._allowWhole || this._rangeKnown) {
      return this._request(range);
    }
    this._probe = this._request(range);
    try {
      return await this._probe;
    } finally {
      this._probe = undefined;
    }
  }

  async _request(range) {
    const { url, headers } = this._resource;
    const signal = this._signal;
    const response = await fetch(url, {
      headers: { ...headers, Range: range },
      signal,
      cache: "no-store",
    });
    if (response.status === 206) {
      this._rangeKnown = true;
      return { response };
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
    if (
      response.headers.has("Content-Range") ||
      /^multipart\/byteranges\b/i.test(
        response.headers.get("Content-Type") ?? "",
      )
    ) {
      cancelBody(response);
      throw new RuntimeError("Invalid paged full response headers");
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
