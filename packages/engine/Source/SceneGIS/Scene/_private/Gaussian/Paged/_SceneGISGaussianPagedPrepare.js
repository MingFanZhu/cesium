// The next layout only owns private ranges until the order Worker acknowledges it.
import { differences } from "./_SceneGISGaussianPagedAllocator.js";
import { pagedShWords } from "./_SceneGISGaussianPagedLayout.js";

function withinDrawBudget(changes, delta, headroom) {
  const admitted = [];
  const growth = [];
  for (const change of changes) {
    const points = delta(change);
    if (points <= 0) {
      admitted.push(change);
      headroom -= points;
    } else {
      growth.push(change);
    }
  }
  for (const change of growth) {
    const points = delta(change);
    if (points <= headroom) {
      admitted.push(change);
      headroom -= points;
    }
  }
  return admitted;
}

export function planCandidate(ranges, cuts, levels, limit, activeCount) {
  const { counts, spec } = cuts.asset;
  const changes = differences(cuts.active, levels, counts, spec.height);
  if (!changes.length) {
    return {};
  }
  const delta = (c) =>
    c.count - counts[c.tree * spec.height + cuts.active[c.tree]];
  const headroom = limit - activeCount;
  const changeInCount = changes.reduce((sum, change) => sum + delta(change), 0);
  let admitted =
    changeInCount > headroom
      ? withinDrawBudget(changes, delta, headroom)
      : changes;
  if (!admitted.length) {
    return {};
  }
  let plan = ranges.plan(admitted);
  let requiredSlots;
  if (plan.extra) {
    requiredSlots = plan.tail;
    // Private slots and the draw budget are independent. The previous layout
    // continues to occupy its slots until ACK, even for point-releasing changes.
    const fits = admitted.filter(
      (change) =>
        !change.level || change.base + change.count <= ranges.capacity,
    );
    admitted = withinDrawBudget(fits, delta, headroom);
    if (!admitted.length) {
      return { requiredSlots };
    }
    plan = ranges.plan(admitted);
  }
  if (admitted !== changes) {
    levels = cuts.active.slice();
    for (const { tree, level } of admitted) {
      levels[tree] = level;
    }
  }
  return { plan, levels, requiredSlots };
}

export function prepare(job, cuts) {
  const plan = job.plan;
  const shWords = pagedShWords(cuts.asset.spec.shDegree);
  const parts = [];
  const edits = new Uint32Array((plan?.changes.length ?? 0) * 5);
  for (let i = 0; i < (plan?.changes.length ?? 0); i++) {
    const c = plan.changes[i],
      { tree, level, count } = c;
    const start = level
      ? cuts.asset.table[3 * (tree * cuts.asset.spec.height + level)]
      : cuts.asset.spec.nodes + tree;
    const slot = level ? c.base : tree;
    edits.set([tree, slot, count, start, level ? c.generation : 0], i * 5);
    if (level) {
      const cut = cuts.pins.get(start);
      if (
        cut?.r !== tree ||
        cut.l !== level ||
        cut.words.length !== count * 8 ||
        (cut.sh?.length ?? 0) !== count * shWords
      ) {
        throw Error("Incomplete candidate cut");
      }
      parts.push({
        slot,
        count,
        words: cut.words,
        sh: cut.sh,
        positions: new Float32Array(
          cut.words.buffer,
          cut.words.byteOffset,
          cut.words.length,
        ),
      });
    }
  }
  const n = plan?.added ?? 0;
  Object.assign(job, {
    parts,
    edits,
    centers: new Float32Array(n * 3),
    sources: new Uint32Array(n),
    centerPart: 0,
    centerOffset: 0,
    written: 0,
    attrPart: 0,
    attrOffset: 0,
    uploadedBytes: 0,
    centerBytes: n * 12,
    sourceBytes: n * 4,
    packet: attributePacket(parts, n, shWords),
  });
}

function attributePacket(parts, count, shWords) {
  const order = Uint32Array.from(parts, (_, i) => i);
  order.sort((a, b) => parts[a].slot - parts[b].slot);
  const offsets = new Uint32Array(parts.length);
  const regions = [];
  let offset = 0;
  let begin = 0;
  let end = 0;
  function closeRegion() {
    for (let slot = begin; slot < end;) {
      const length = Math.min(end - slot, 8192);
      regions.push(slot, length);
      slot += length;
    }
  }
  for (const i of order) {
    const { slot, count } = parts[i];
    offsets[i] = offset;
    offset += count;
    if (slot !== end) {
      if (slot < end) {
        throw new Error("Overlapping paged private slots");
      }
      closeRegion();
      begin = slot;
    }
    end = slot + count;
  }
  closeRegion();
  return {
    offsets,
    regions: Uint32Array.from(regions),
    words: new Uint32Array(count * 8),
    sh: shWords ? new Uint32Array(count * shWords) : undefined,
    shWords,
  };
}

export function prepareStep(job, send) {
  const deadline = performance.now() + 3;
  while (job.centerPart < job.parts.length) {
    const p = job.parts[job.centerPart],
      end = Math.min(p.count, job.centerOffset + 8192);
    for (let i = job.centerOffset; i < end; i++) {
      const j = job.written++;
      job.centers[3 * j] = p.positions[8 * i];
      job.centers[3 * j + 1] = p.positions[8 * i + 1];
      job.centers[3 * j + 2] = p.positions[8 * i + 2];
      job.sources[j] = i;
    }
    job.centerOffset = end;
    if (end === p.count) {
      job.centerPart++;
      job.centerOffset = 0;
    }
    if (performance.now() >= deadline) {
      return;
    }
  }
  if (!job.sent) {
    send(job);
  }
  while (job.attrPart < job.parts.length && performance.now() < deadline) {
    const p = job.parts[job.attrPart],
      start = job.attrOffset,
      end = Math.min(p.count, start + 8192);
    const { words, offsets, sh, shWords } = job.packet;
    words.set(
      p.words.subarray(8 * start, 8 * end),
      (offsets[job.attrPart] + start) * 8,
    );
    if (sh) {
      sh.set(
        p.sh.subarray(shWords * start, shWords * end),
        (offsets[job.attrPart] + start) * shWords,
      );
    }
    job.uploadedBytes += (end - start) * (32 + 4 * shWords);
    job.attrOffset = end;
    if (end === p.count) {
      job.attrPart++;
      job.attrOffset = 0;
    }
  }
  job.attributesReady = job.attrPart === job.parts.length;
}
/** @private */
export default { planCandidate, prepare, prepareStep };
