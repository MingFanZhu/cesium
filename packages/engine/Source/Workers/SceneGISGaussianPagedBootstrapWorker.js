import {
  ZStream,
  Z_FINISH,
  Z_OK,
  Z_STREAM_END,
  zlibInflate,
  zlibInflateEnd,
  zlibInflateInit2,
  zlibInflateReset,
} from "pako/browser";
import loadAsset, {
  requireFormat,
} from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBootstrapWorkerAsset.js";

class BatchDecoder {
  constructor(maxMemberBytes) {
    this.maxMemberBytes = maxMemberBytes;
    this.stream = new ZStream();
    // Gzip only. The wrapper validates the CRC and ISIZE.
    requireFormat(
      zlibInflateInit2(this.stream, 31) === Z_OK,
      "gzip initialization failed",
    );
  }

  read(buffer, offset, size) {
    requireFormat(size >= 18, "invalid gzip member size");
    const expected = new DataView(buffer, offset + size - 4, 4).getUint32(
      0,
      true,
    );
    requireFormat(
      expected >= 20 && expected <= this.maxMemberBytes && expected % 4 === 0,
      "invalid gzip output length",
    );
    const stream = this.stream;
    requireFormat(zlibInflateReset(stream) === Z_OK, "gzip reset failed");
    stream.input = new Uint8Array(buffer, offset, size);
    stream.next_in = 0;
    stream.avail_in = size;
    stream.output = new Uint8Array(expected);
    stream.next_out = 0;
    stream.avail_out = expected;
    // Match exactly one gzip member to each directory slice.
    requireFormat(
      zlibInflate(stream, Z_FINISH) === Z_STREAM_END &&
        stream.avail_in === 0 &&
        stream.next_out === expected,
      "incomplete or invalid gzip member",
    );
    return stream.output.buffer;
  }

  close() {
    zlibInflateEnd(this.stream);
  }
}

self.onmessage = async ({ data: { resources, budget } }) => {
  const controller = new AbortController();
  try {
    const { asset, transfer } = await loadAsset(
      resources,
      budget,
      (maxMemberBytes) => new BatchDecoder(maxMemberBytes),
      controller.signal,
    );
    self.postMessage({ asset }, transfer);
  } catch (error) {
    self.postMessage({ error: { name: error.name, message: error.message } });
  } finally {
    controller.abort();
    self.close();
  }
};
