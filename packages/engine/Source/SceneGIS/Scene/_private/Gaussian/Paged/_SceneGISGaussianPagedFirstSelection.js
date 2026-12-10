import benefits from "./_SceneGISGaussianPagedBenefits.js";

const { rootCurve } = benefits;
const noGain = -128;
const groupCount = 32768;
const blockShift = 15;
const blockSize = 1 << blockShift;
const blockMask = blockSize - 1;
const float = new Float64Array(1);
const bits = new Uint32Array(float.buffer);
const highWord = new Uint8Array(Uint32Array.of(1).buffer)[0];
const lowWord = 1 - highWord;

function assetBounds(asset, budget) {
  const {
    spec: { roots, height, residualStride },
    counts,
    table,
    loss,
  } = asset;
  if (height > 16 || residualStride !== 6 || budget < roots) {
    return;
  }

  const bounds = new Int8Array(roots);
  for (let root = 0; root < roots; ++root) {
    const base = root * height;
    const lossBase = root * (height - 1);
    let carried = 0;
    let last = 0;
    let bound = noGain;
    for (let level = 0; level < height; ++level) {
      const entry = table[(base + level) * 3 + 2];
      const front = entry >>> 16;
      if (!front) {
        break;
      }
      const count = carried + front;
      if (count !== counts[base + level] || count > 65535) {
        return;
      }
      if (level === 0) {
        if (count !== 1) {
          return;
        }
      } else {
        const delta = count - last;
        if (delta <= 0) {
          return;
        }
        const code = loss[lossBase + level - 1];
        if (code) {
          const exponent =
            ((code + 511) >>> 9) - 100 - (31 - Math.clz32(delta));
          bound = Math.max(bound, exponent);
        }
      }
      const leaves = entry & 65535;
      if (front === leaves) {
        break;
      }
      carried += leaves;
      last = count;
    }
    bounds[root] = bound;
  }
  return bounds;
}

// Positive finite doubles sort by their unsigned bit pattern. The top word
// leaves four fraction bits in each group. A power-of-two upper bound is
// at that exponent's first group; lower exponents cannot reach that group.
function upperGroup(scale, exponent) {
  float[0] = scale;
  const high = bits[highWord];
  const biased = (high >>> 20) & 2047;
  if (high >>> 31 || biased === 0 || biased === 2047) {
    return -1;
  }
  const roundUp = (high & 0xfffff) !== 0 || bits[lowWord] !== 0;
  const bound = biased + Number(roundUp) + exponent;
  return bound > 0 && bound < 2047 ? bound << 4 : -1;
}

class EdgeGroups {
  constructor() {
    this.head = new Uint32Array(groupCount);
    this.tail = new Uint32Array(groupCount);
    this.cost = new Float64Array(groupCount);
    this.blocks = [];
    this.length = 0;
  }

  append(group, root, start, end, slots, score) {
    const index = this.length++;
    const part = index >>> blockShift;
    const offset = index & blockMask;
    const block = (this.blocks[part] ??= {
      next: new Uint32Array(blockSize),
      root: new Uint32Array(blockSize),
      start: new Uint8Array(blockSize),
      end: new Uint8Array(blockSize),
      slots: new Uint16Array(blockSize),
      score: new Float64Array(blockSize),
    });
    const tail = this.tail[group];
    if (tail) {
      const previous = tail - 1;
      this.blocks[previous >>> blockShift].next[previous & blockMask] =
        index + 1;
    } else {
      this.head[group] = index + 1;
    }
    this.tail[group] = index + 1;
    this.cost[group] += slots;
    block.root[offset] = root;
    block.start[offset] = start;
    block.end[offset] = end;
    block.slots[offset] = slots;
    block.score[offset] = score;
  }
}

function allocateFirstSelection(s, data, ids, bounds, capacity, history) {
  const { h, rows } = data;
  const scale = new Float64Array(ids.length);
  const rootHeads = new Uint32Array(groupCount);
  const nextRoot = new Uint32Array(ids.length);
  let highest = 0;
  let visible = 0;
  for (let i = 0; i < ids.length; ++i) {
    if (!s.inspect(i)) {
      continue;
    }
    ++visible;
    const exponent = bounds[ids[i]];
    if (exponent === noGain || s.residualScale === 0) {
      continue;
    }
    const group = upperGroup(s.residualScale, exponent);
    if (group < 0) {
      return;
    }
    scale[i] = s.residualScale;
    nextRoot[i] = rootHeads[group];
    rootHeads[group] = i + 1;
    highest = Math.max(highest, group);
  }

  const levels = new Uint8Array(bounds.length);
  const accepted = new Uint16Array(bounds.length);
  const edges = new EdgeGroups();
  const hull = new Uint8Array(h);
  const values = new Float64Array(h);
  const counts = new Uint32Array(h);
  const scratch = { hull, values, counts };
  let remaining = capacity;

  function accept(index) {
    const block = edges.blocks[index >>> blockShift];
    const offset = index & blockMask;
    const root = block.root[offset];
    const slots = block.slots[offset];
    if (levels[root] !== block.start[offset] || slots > remaining) {
      return;
    }
    const end = block.end[offset];
    levels[root] = end;
    accepted[root] |= 1 << end;
    remaining -= slots;
  }

  for (let group = highest; group >= 0 && remaining; --group) {
    for (
      let candidate = rootHeads[group];
      candidate;
      candidate = nextRoot[candidate - 1]
    ) {
      const i = candidate - 1;
      const root = ids[i];
      const row = rows[i];
      if (row >= 0) {
        // Restore the footprint needed for the original residual projection.
        s.inspect(i);
      }
      const size = rootCurve(s, data, root, i, scale[i], scratch);
      let prior = Infinity;
      for (let j = 1; j < size; ++j) {
        const a = hull[j - 1];
        const b = hull[j];
        if (!(values[b] > values[a])) {
          continue;
        }
        const slots = counts[b] - counts[a];
        const score = (values[b] - values[a]) / slots;
        float[0] = score;
        const exactGroup = bits[highWord] >>> 16;
        if (
          !(score > 0 && score <= prior) ||
          !Number.isFinite(score) ||
          exactGroup > group
        ) {
          return;
        }
        edges.append(exactGroup, root, a, b, slots, score);
        prior = score;
      }
    }

    let next = edges.head[group];
    if (!next) {
      continue;
    }
    if (edges.cost[group] <= remaining) {
      // The whole group fits. Work on different roots commutes, and edges
      // within each root were appended in predecessor order.
      while (next) {
        const index = next - 1;
        const block = edges.blocks[index >>> blockShift];
        next = block.next[index & blockMask];
        accept(index);
      }
    } else {
      const order = [];
      while (next) {
        const index = next - 1;
        const block = edges.blocks[index >>> blockShift];
        order.push(index);
        next = block.next[index & blockMask];
      }
      order.sort((a, b) => {
        const left = edges.blocks[a >>> blockShift];
        const right = edges.blocks[b >>> blockShift];
        const l = a & blockMask;
        const r = b & blockMask;
        return (
          right.score[r] - left.score[l] ||
          left.root[l] - right.root[r] ||
          left.start[l] - right.start[r]
        );
      });
      for (const index of order) {
        accept(index);
        if (!remaining) {
          break;
        }
      }
    }
  }

  // Commit only after all examined groups passed the numeric checks. Guard
  // may see an active layer below the last target, so retain every predecessor.
  for (let index = 0; index < edges.length; ++index) {
    const block = edges.blocks[index >>> blockShift];
    const offset = index & blockMask;
    const root = block.root[offset];
    const end = block.end[offset];
    if (accepted[root] & (1 << end)) {
      const at = root * h + end;
      history.start[at] = block.start[offset];
      history.score[at] = block.score[offset];
    }
  }
  return { levels, visible };
}

/** @private */
export default { assetBounds, allocateFirstSelection };
