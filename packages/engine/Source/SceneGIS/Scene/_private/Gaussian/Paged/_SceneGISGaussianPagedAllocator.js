// Plan in private free ranges. The active layout is untouched until the Worker ACK.
export class Allocator {
  constructor(roots, capacity) {
    this.roots = roots;
    this.capacity = capacity;
    this.tail = roots;
    this.free = [];
    this.active = new Array(roots);
    this.serial = 0;
    this.detailCount = 0;
  }
  plan(changes) {
    const holes = this.free
      .map((r) => ({ ...r }))
      .sort((a, b) => a.count - b.count || a.base - b.base);
    const allocate = changes
      .filter((c) => c.level)
      .sort((a, b) => a.count - b.count || a.tree - b.tree);
    let i = 0,
      tail = this.tail,
      added = 0;
    for (const c of allocate) {
      while (i < holes.length && holes[i].count < c.count) {
        i++;
      }
      const hole = holes[i];
      c.generation = ++this.serial;
      if (hole) {
        c.base = hole.base;
        hole.base += c.count;
        hole.count -= c.count;
      } else {
        c.base = tail;
        tail += c.count;
      }
      added += c.count;
    }
    const removed = changes.reduce(
      (s, c) => s + (this.active[c.tree]?.count || 0),
      0,
    );
    return {
      changes,
      tail,
      holes: holes.filter((r) => r.count),
      added,
      removed,
      required: this.roots + this.detailCount + added,
      extra: Math.max(0, tail - this.capacity),
    };
  }
  finish(plan, accept) {
    if (!accept) {
      return;
    } // All new ranges were private to this single transaction.
    const holes = plan.holes;
    for (const c of plan.changes) {
      const old = this.active[c.tree];
      if (old) {
        holes.push({ base: old.base, count: old.count });
      }
      this.active[c.tree] = c.level ? c : undefined;
    }
    this.tail = plan.tail;
    this.detailCount += plan.added - plan.removed;
    this.free = [];
    holes.sort((a, b) => a.base - b.base);
    for (const h of holes) {
      const last = this.free.at(-1);
      if (last && last.base + last.count === h.base) {
        last.count += h.count;
      } else {
        this.free.push(h);
      }
    }
    const last = this.free.at(-1);
    if (last && last.base + last.count === this.tail) {
      this.tail = last.base;
      this.free.pop();
    }
  }
}
export function differences(prev, next, counts, height) {
  const changes = [];
  for (let r = 0; r < next.length; r++) {
    if (prev[r] !== next[r]) {
      changes.push({
        tree: r,
        level: next[r],
        count: counts[r * height + next[r]],
      });
    }
  }
  return changes;
}

/** @private */
export default Allocator;
