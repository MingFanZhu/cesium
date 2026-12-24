import RangeSource from "./_SceneGISGaussianPagedRangeSource.js";

// Verify each range before exposing its bytes to typed-array consumers.
export async function fetchBatch(source, spans, signal, accept) {
  const total = source.total;
  const ranges = spans.map(({ start, end }) => [
    start,
    Math.min(end + 1, total) - 1,
  ]);
  const result = await source.openBatch(ranges);
  if (!result.split) {
    return consumeResponse(result, total, ranges, spans, signal, accept);
  }

  let bytes = 0;
  let requests = result.probeRequests ?? 0;
  const consume = async (index, single) => {
    const receipt = await consumeResponse(
      single,
      total,
      [ranges[index]],
      [spans[index]],
      signal,
      accept,
    );
    bytes += receipt.bytes;
    requests += receipt.requests;
  };
  if (result.response) {
    await consume(result.index, result);
  }
  await source.readSingles(ranges.length, async (index) => {
    if (index !== result.index) {
      const [lo, hi] = ranges[index];
      await consume(index, await source.open(`bytes=${lo}-${hi}`));
    }
  });
  return { bytes, requests };
}

async function consumeResponse(
  { response, whole, responseBytes },
  total,
  ranges,
  spans,
  signal,
  accept,
) {
  signal.throwIfAborted();
  if (whole) {
    for (let i = 0; i < spans.length; i++) {
      const [lo, hi] = ranges[i];
      accept(spans[i], whole, lo, hi - lo + 1);
    }
    return { bytes: responseBytes, requests: Number(responseBytes > 0) };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  signal.throwIfAborted();
  const boundary = response.headers
    .get("content-type")
    ?.match(/boundary="?([^;"\s]+)/i)?.[1];
  if (!boundary) {
    const [lo, hi] = ranges[0];
    if (
      ranges.length !== 1 ||
      response.headers.get("content-range") !== `bytes ${lo}-${hi}/${total}` ||
      bytes.length !== hi - lo + 1
    ) {
      throw Error("Invalid single range");
    }
    accept(spans[0], bytes, 0, bytes.length);
    return { bytes: bytes.length, requests: 1 };
  }
  // Decode just the ASCII headers. Advance across binary records using their verified length.
  const decoder = new TextDecoder("ascii"),
    expected = new Map(ranges.map(([lo, hi], i) => [lo, [hi, spans[i]]]));
  let cursor = 0;
  while (expected.size) {
    const first = cursor;
    while (
      cursor + 3 < bytes.length &&
      !(
        bytes[cursor] === 13 &&
        bytes[cursor + 1] === 10 &&
        bytes[cursor + 2] === 13 &&
        bytes[cursor + 3] === 10
      )
    ) {
      cursor++;
    }
    const header = decoder.decode(bytes.subarray(first, cursor));
    const match = header.match(/Content-Range: bytes (\d+)-(\d+)\/(\d+)/i);
    if (
      !header.trimStart().startsWith(`--${boundary}\r\n`) ||
      !match ||
      +match[3] !== total
    ) {
      throw Error("Bad range part header");
    }
    const lo = +match[1],
      hi = +match[2],
      part = expected.get(lo);
    cursor += 4;
    if (!part || part[0] !== hi || cursor + hi - lo + 1 > bytes.length) {
      throw Error("Unexpected range part");
    }
    const length = hi - lo + 1;
    accept(part[1], bytes, cursor, length);
    expected.delete(lo);
    cursor += length;
  }
  if (decoder.decode(bytes.subarray(cursor)).trim() !== `--${boundary}--`) {
    throw Error("Bad closing boundary");
  }
  return { bytes: bytes.length, requests: 1 };
}
export function planFresh(ordered, records, stride = 32, cap = 2097152) {
  ordered.sort((a, b) => a.start - b.start);
  const batches = [];
  let lastEnd = -1,
    pageRuns = 0;
  const gaps = [];
  for (let i = 0; i < ordered.length; i++) {
    const { start, count } = ordered[i];
    if (
      lastEnd < 0 ||
      Math.floor(start / 128) > Math.floor((lastEnd - 1) / 128) + 1
    ) {
      pageRuns++;
    }
    if (lastEnd >= 0 && start > lastEnd) {
      gaps.push({ index: i, size: start - lastEnd });
    }
    lastEnd = start + count;
  }
  const breaks = new Set();
  if (pageRuns > 1) {
    gaps.sort((a, b) => b.size - a.size || a.index - b.index);
    for (let i = 0; i < pageRuns - 1; i++) {
      breaks.add(gaps[i].index);
    }
  }
  let span, batch;
  for (let i = 0; i < ordered.length; i++) {
    const { start, count } = ordered[i];
    const lo = start * stride,
      hi = lo + count * stride - 1;
    if (!span || breaks.has(i) || hi - span.start + 1 > cap) {
      span = { start: lo, end: hi, actions: [ordered[i]] };
      if (
        !batch ||
        batch.bytes + hi - lo + 1 > cap ||
        batch.spans.length >= batch.limit
      ) {
        batch = {
          spans: [],
          bytes: 0,
          limit: Math.floor(2042 / (2 * String(records * stride).length + 2)),
        };
        batches.push(batch);
      }
      batch.spans.push(span);
      batch.bytes += hi - lo + 1;
    } else if (batch.bytes + hi - span.end <= cap) {
      batch.bytes += hi - span.end;
      span.end = hi;
      span.actions.push(ordered[i]);
    } else {
      span = { start: lo, end: hi, actions: [ordered[i]] };
      batch = { spans: [span], bytes: hi - lo + 1, limit: batch.limit };
      batches.push(batch);
    }
  }

  return batches;
}

// Pack only the requested cuts, in actual response part order. The parser
// may call the writer before checking the tail, but only a complete batch escapes.
export async function readCutBatch(
  request,
  signal,
  source = new RangeSource(request.resource, request.totalBytes, signal),
) {
  const shWords = request.shWords ?? 0;
  const stride = 28 + shWords * 4;
  const spans = request.spans.map(({ start, end, actions }, index) => ({
    start: shWords ? start : (start / 32) * 28,
    end: shWords ? end : ((end + 1) / 32) * 28 - 1,
    index,
    actions,
  }));
  let points = 0;
  for (const span of spans) {
    for (const action of span.actions) {
      points += action.count;
    }
  }
  const order = new Uint16Array(spans.length);
  let words;
  let part = 0;
  let written = 0;
  let shWritten = points * 8;
  const receipt = await fetchBatch(
    source,
    spans,
    signal,
    (span, bytes, start, length) => {
      words ??= new Uint32Array(points * (8 + shWords));
      // MIME records are little-endian and may be unaligned.
      const view = new DataView(bytes.buffer, bytes.byteOffset + start, length);
      order[part++] = span.index;
      for (const action of span.actions) {
        const first = action.start * stride - span.start;
        const end = first + action.count * stride;
        if (first < 0 || end > length) {
          throw Error("Incomplete compact cut");
        }
        for (let offset = first; offset < end; offset += stride, written += 8) {
          const flags = view.getUint32(offset + 20, true);
          words[written] = view.getUint32(offset, true);
          words[written + 1] = view.getUint32(offset + 4, true);
          words[written + 2] = view.getUint32(offset + 8, true);
          words[written + 3] = view.getUint32(offset + 12, true);
          words[written + 4] = view.getUint32(offset + 16, true);
          words[written + 5] = flags & 0xffffff;
          words[written + 6] = view.getUint32(offset + 24, true);
          words[written + 7] = -(flags >>> 31);
          for (let k = 0; k < shWords; k++) {
            words[shWritten++] = view.getUint32(offset + 28 + 4 * k, true);
          }
        }
      }
    },
  );
  return {
    packed: words.buffer,
    order,
    responseBytes: receipt.bytes,
    responseCount: receipt.requests,
  };
}

// Root IDs give fixed physical offsets independent of camera and grid cell.
export async function readDemandRows(
  source,
  spec,
  locations,
  destination,
  signal,
) {
  const rowBytes = (spec.height - 1) * spec.residualStride;
  if (!rowBytes || !locations.length) {
    return { lookupGET: 0, lookupBytes: 0 };
  }
  locations.sort((a, b) => a.id - b.id);
  const spans = [];
  for (let i = 0; i < locations.length; i++) {
    const loc = locations[i],
      start = loc.id * rowBytes;
    const prev = spans.at(-1);
    // Reading a small gap costs less than another multipart MIME header.
    if (
      prev &&
      start - prev.end - 1 <= 96 &&
      start + rowBytes - prev.start <= 524288
    ) {
      prev.end = Math.max(prev.end, start + rowBytes - 1);
      prev.stop = i + 1;
    } else {
      spans.push({ start, end: start + rowBytes - 1, first: i, stop: i + 1 });
    }
  }
  const batches = [];
  for (const span of spans) {
    let batch = batches.at(-1);
    const size = span.end - span.start + 1;
    const chars = String(span.start).length + String(span.end).length + 2;
    if (!batch || batch.size + size > 524288 || batch.header + chars > 2048) {
      batch = { size: 0, header: 6, spans: [] };
      batches.push(batch);
    }
    batch.size += size;
    batch.header += chars;
    batch.spans.push(span);
  }
  let next = 0,
    lookupGET = 0,
    bodyBytes = 0;
  async function read() {
    while (next < batches.length) {
      const batch = batches[next++];
      const receipt = await fetchBatch(
        source,
        batch.spans,
        signal,
        (span, bytes, start) => {
          for (let i = span.first; i < span.stop; i++) {
            const offset = start + locations[i].id * rowBytes - span.start;
            destination.set(
              bytes.subarray(offset, offset + rowBytes),
              locations[i].row * rowBytes,
            );
          }
        },
      );
      lookupGET += receipt.requests;
      bodyBytes += receipt.bytes;
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, batches.length) }, read));
  return { lookupGET, lookupBytes: bodyBytes };
}

/** @private */
export default { planFresh, readCutBatch, fetchBatch, readDemandRows };
