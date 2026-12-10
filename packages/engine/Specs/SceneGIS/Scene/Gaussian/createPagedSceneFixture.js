import { Resource } from "../../../../index.js";
import servePagedBootstrapFixture from "./servePagedBootstrapFixture.js";

/** Build a one-cell SG-Paged2 asset with optional packed level-one cuts. */
export default async function createPagedSceneFixture(
  roots,
  {
    children,
    tree = 0,
    residual = [68, 128, 128, 243, 238, 238],
    cell = [0, 0, 0],
    width = 4,
    localToFixed,
    shDegree,
    shRoots,
    shChildren,
  } = {},
) {
  const url = new Resource({
    url: "fixtures/paged-scene/entry.json",
    headers: { "X-Paged-Test": "bootstrap" },
  });
  const height = children ? 2 : 1;
  const n = roots.length;
  const rowOffset = 16 + n * (32 + height * 12);
  const idOffset = Math.ceil((rowOffset + 2 * n * (height - 1)) / 4) * 4;
  const shWords = shRoots?.[0].length ?? 0;
  const shOffset = idOffset + 4 * n;
  const data = new ArrayBuffer(shOffset + 4 * n * shWords);
  new Uint32Array(data, 0, 4).set([shDegree ? 1 : 0, 0, n, height]);
  const records = new Uint32Array(data, 16, 8 * n);
  const table = new Uint32Array(data, 16 + n * 32, height * n * 3);
  for (let i = 0; i < n; i++) {
    records.set(roots[i], 8 * i);
    table[i * height * 3 + 2] = children && i === tree ? 65536 : 65537;
  }
  const ids = new Uint32Array(data, idOffset, n);
  for (let i = 0; i < n; i++) {
    ids[i] = i;
    if (shDegree) {
      new Uint32Array(data, shOffset + 4 * i * shWords, shWords).set(
        shRoots[i],
      );
    }
  }
  let files;
  if (children) {
    table[tree * height * 3 + 5] = (children.length << 16) | children.length;
    new Uint16Array(data, rowOffset, n)[tree] = 52000;
    const stride = 7 + shWords;
    const cuts = new Uint32Array(children.length * stride);
    for (let i = 0; i < children.length; i++) {
      cuts.set(children[i].subarray(0, 7), i * stride);
      if (shWords) {
        cuts.set(shChildren[i], i * stride + 7);
      }
    }
    files = {
      "cuts.bin": new Uint8Array(cuts.buffer),
      "ranges.bin": new Uint8Array(n * residual.length),
    };
    files["ranges.bin"].set(residual, tree * residual.length);
  }
  const bytes = new Uint8Array(
    await new Response(
      new Blob([data]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
  const blocks = new Uint8Array(bytes.length + 4);
  new DataView(blocks.buffer).setUint32(0, bytes.length, true);
  blocks.set(bytes, 4);
  const directory = new Uint8Array(Uint32Array.of(0, blocks.length).buffer);
  const release = servePagedBootstrapFixture(
    url.url,
    {
      format: shDegree ? "sg-paged-3" : "sg-paged-2",
      ...(shDegree && { shDegree }),
      roots: n,
      nodes: children?.length ?? 0,
      height,
      grid: [{ width, low: cell, high: cell, base: 0 }],
      payload: "cuts.bin",
      residualRows: "ranges.bin",
      residualStride: 6,
      localToFixed,
    },
    directory,
    blocks,
    files,
  );
  return { url, release };
}
