import { CutStore, cutBytes } from "./_SceneGISGaussianPagedStores.js";
// Only inactive immutable cuts enter the byte LRU. Current, staged and in-flight users pin by reference.
class Cuts {
  constructor(asset, limit) {
    this.asset = asset;
    this.pins = new Map();
    this.pinBytes = 0;
    this.staged = new Map();
    this.active = new Uint8Array(asset.spec.roots);
    this.desired = this.active.slice();
    this.stats = {
      pageCacheHitCount: 0,
      pageCacheMissCount: 0,
      cacheEvictionCount: 0,
    };
    this.store = new CutStore(limit, () => {
      this.stats.cacheEvictionCount++;
    });
  }
  descriptor(r, l) {
    const i = r * this.asset.spec.height + l,
      start = this.asset.table[i * 3],
      count = this.asset.counts[i];
    return { r, l, start, count };
  }
  take(start) {
    const pinned = this.pins.get(start);
    if (pinned) {
      return pinned;
    }
    const cut = this.store.take(start);
    if (!cut) {
      return;
    }
    this.stats.pageCacheHitCount++;
    this.pins.set(start, cut);
    this.pinBytes += cutBytes(cut);
    return cut;
  }
  release(flight) {
    for (const [key, cut] of this.pins) {
      const { r, l } = cut;
      if (
        this.active[r] === l ||
        flight?.[r] === l ||
        this.staged.get(r) === key
      ) {
        continue;
      }
      this.pins.delete(key);
      this.pinBytes -= cutBytes(cut);
      this.store.add(cut);
    }
  }
  arrive(batch, flight) {
    let useful = 0;
    for (const c of batch) {
      this.pins.set(c.start, c);
      this.pinBytes += cutBytes(c);
      if (
        c.l <= this.desired[c.r] &&
        c.l > (this.pins.get(this.staged.get(c.r))?.l ?? 0)
      ) {
        this.staged.set(c.r, c.start);
        useful++;
      }
    }
    // Incoming blocks which lost their target enter the ordinary LRU without changing the draw set.
    for (const c of batch) {
      if (
        this.staged.get(c.r) !== c.start &&
        this.active[c.r] !== c.l &&
        flight?.[c.r] !== c.l
      ) {
        this.pins.delete(c.start);
        this.pinBytes -= cutBytes(c);
        this.store.add(c);
      }
    }
    return useful;
  }
  candidateLevel(tree, ready = this.pins.get(this.staged.get(tree))?.l ?? 0) {
    const active = this.active[tree];
    return ready < active && ready < this.desired[tree] ? active : ready;
  }
  resolve() {
    const levels = new Uint8Array(this.active.length);
    for (const [tree, key] of this.staged) {
      levels[tree] = this.pins.get(key).l;
    }
    // Keep the visible cut until a requested downgrade can go straight to its target.
    for (let tree = 0; tree < levels.length; tree++) {
      levels[tree] = this.candidateLevel(tree, levels[tree]);
    }
    return levels;
  }
  hasLevels(levels) {
    const { spec, table } = this.asset;
    for (let r = 0; r < levels.length; r++) {
      const l = levels[r];
      if (l !== 0 && l !== this.active[r]) {
        const key = table[3 * (r * spec.height + l)];
        if (!this.pins.has(key) && !this.store.byCut.has(key)) {
          return false;
        }
      }
    }
    return true;
  }
  pinChanges(plan) {
    const { table, spec } = this.asset;
    for (const { tree, level } of plan.changes) {
      if (level) {
        this.take(table[3 * (tree * spec.height + level)]);
      }
    }
  }
  count(levels) {
    let n = 0;
    const { counts, spec } = this.asset;
    for (let r = 0; r < levels.length; r++) {
      n += counts[r * spec.height + levels[r]];
    }
    return n;
  }
}
// Apply the selector's ordered deltas; pinning and the request queue see them in the same turn.
export function applyDesired(runtime, ids, values, count) {
  const desired = runtime.cuts.desired,
    { counts, spec } = runtime.asset;
  for (let i = 0; i < ids.length; i++) {
    const r = ids[i],
      l = values[i],
      before = desired[r],
      base = r * spec.height;
    if (l === before) {
      throw Error("Spurious target delta");
    }

    count += counts[base + l] - counts[base + before];
    desired[r] = l;
  }
  if (count > runtime.budget) {
    throw Error("Target budget");
  }
  return count;
}

// Use resident cuts directly and build a descriptor only for a missing cut.
function bestAvailable(c, r, l) {
  const { spec, table } = c.asset,
    base = 3 * r * spec.height;
  for (; l > 0; l--) {
    const cut = c.take(table[base + 3 * l]);
    if (cut) {
      return cut;
    }
  }
}

function residentLevelMask(cuts, deltaCount) {
  const { roots, height } = cuts.asset.spec;
  if (
    height > 16 ||
    deltaCount < 8192 ||
    4 * deltaCount < cuts.pins.size + cuts.store.byCut.size
  ) {
    return;
  }
  const mask = new Uint16Array(roots);
  for (const cut of cuts.pins.values()) {
    mask[cut.r] |= 1 << cut.l;
  }
  for (const cut of cuts.store.byCut.values()) {
    mask[cut.r] |= 1 << cut.l;
  }
  return mask;
}

export function updateDemand(runtime, ids, values) {
  const c = runtime.cuts,
    { missing, pages } = runtime;
  const mask = residentLevelMask(c, ids.length);
  let changed = 0;
  for (let i = 0; i < ids.length; i++) {
    const r = ids[i],
      l = values[i],
      was = c.staged.get(r);
    let best;
    if (mask) {
      const levels = mask[r] & ((2 << l) - 2);
      if (levels) {
        const level = 31 - Math.clz32(levels);
        best = c.take(c.asset.table[3 * (r * c.asset.spec.height + level)]);
      }
    } else if (l) {
      best = bestAvailable(c, r, l);
    }
    if (was !== best?.start) {
      if (best) {
        c.staged.set(r, best.start);
      } else {
        c.staged.delete(r);
      }
      changed++;
    } else if (c.active[r] > (best?.l ?? 0)) {
      // The target alone can change whether this same staged level may publish.
      changed++;
    }
    if (l && best?.l !== l) {
      const action = c.descriptor(r, l);
      missing.set(r, action);
      if (!pages.pending.has(action.start)) {
        c.stats.pageCacheMissCount++;
      }
    } else {
      missing.delete(r);
    }
  }
  return changed;
}

export function satisfyDemand(missing, batch) {
  for (const cut of batch) {
    if (missing.get(cut.r)?.start === cut.start) {
      missing.delete(cut.r);
    }
  }
}

/** @private */
export default Cuts;
