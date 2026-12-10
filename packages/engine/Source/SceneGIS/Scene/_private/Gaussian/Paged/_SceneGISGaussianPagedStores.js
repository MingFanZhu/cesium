import RuntimeError from "../../../../../Core/RuntimeError.js";

// Each store belongs to a single asset.
export class ByteStore {
  constructor(limit, evict) {
    this.limit = limit;
    this.evict = evict;
    this.entries = new Map();
    this.oldest = undefined;
    this.bytes = 0;
  }
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key, value, size) {
    if (this.entries.has(key)) {
      this.remove(key);
    }
    if (size > this.limit) {
      return;
    }
    this.trim(this.limit - size);
    this.entries.set(key, { value, size });
    this.bytes += size;
    return value;
  }
  trim(bytes) {
    while (this.bytes > bytes) {
      if (!this.oldest) {
        this.oldest = this.entries.keys();
        // Share the cursor across synchronous insertions. An idle iterator can
        // keep obsolete Map backing tables and their former values alive.
        queueMicrotask(() => {
          this.oldest = undefined;
        });
      }
      const oldest = this.oldest.next();
      if (oldest.done) {
        throw new RuntimeError(
          "ByteStore exceeds its limit without an eviction candidate",
        );
      }
      this.remove(oldest.value);
    }
  }
  remove(key, evicted = true) {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    this.bytes -= entry.size;
    this.evict?.(entry.value, evicted);
  }
}

export class CutStore {
  constructor(limit, evict) {
    this._limit = limit;
    this.byCut = new Map();
    const remove = (cut, evicted) => {
      this.byCut.delete(cut.start);
      if (evicted) {
        evict?.();
      }
    };
    this.spans = new ByteStore(limit, remove);
    this._protected = new ByteStore(limit, remove);
  }
  get bytes() {
    return this.spans.bytes + this._protected.bytes;
  }
  get protectedBytes() {
    return this._protected.bytes;
  }
  setLimit(limit) {
    this._limit = limit;
    this.spans.trim(Math.max(0, limit - this._protected.bytes));
    this._protected.limit = limit;
    this._protected.trim(limit);
    this.spans.limit = limit - this._protected.bytes;
  }
  _residence(cut) {
    return this._levels &&
      this._levels[cut.r] === cut.l &&
      this._protected.entries.has(cut.start)
      ? this._protected
      : this.spans;
  }
  get(start, touch = true) {
    const cut = this.byCut.get(start);
    if (cut && touch) {
      this._residence(cut).get(start);
    }
    return cut;
  }
  take(start) {
    const cut = this.byCut.get(start);
    if (cut) {
      const store = this._residence(cut);
      store.remove(start, false);
      if (store === this._protected) {
        this.spans.limit = this._limit - this._protected.bytes;
      }
    }
    return cut;
  }
  add(cut) {
    const { start } = cut;
    const size = cutBytes(cut);
    const old = this.byCut.get(start);
    if (old) {
      this._residence(old).remove(start);
    }
    let store = this.spans;
    if (
      this._levels &&
      this._levels[cut.r] === cut.l &&
      this._protected.bytes + size <= this._limit
    ) {
      store = this._protected;
    }
    this.spans.limit =
      this._limit -
      this._protected.bytes -
      (store === this._protected ? size : 0);
    if (store === this._protected) {
      this.spans.trim(this.spans.limit);
    }
    if (store.set(start, cut, size)) {
      this.byCut.set(cut.start, cut);
    }
    return cut;
  }
  protect(levels) {
    if (this._levels === levels) {
      return;
    }
    this._levels = levels;
    for (const [start, { value: cut }] of this._protected.entries) {
      if (levels[cut.r] !== cut.l) {
        this._protected.remove(start, false);
        this.add(cut);
      }
    }
  }
}

export function cutBytes(cut) {
  return cut.words.byteLength + (cut.sh?.byteLength ?? 0);
}

/** @private */
export default { ByteStore, CutStore };
