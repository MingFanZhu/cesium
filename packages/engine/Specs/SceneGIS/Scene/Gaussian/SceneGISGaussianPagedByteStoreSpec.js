import RuntimeError from "../../../../Source/Core/RuntimeError.js";
import {
  ByteStore,
  CutStore,
} from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedStores.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/ByteStore", function () {
  it("follows touches, explicit removals, and reinsertion across evictions", function () {
    const removed = [];
    const store = new ByteStore(3, (value) => removed.push(value));
    for (const key of ["a", "b", "c"]) {
      store.set(key, key, 1);
    }
    store.set("d", "d", 1); // Evict a, cursor before b.
    store.get("b");
    store.remove("c");
    store.set("a", "a2", 1);
    store.get("a");
    store.set("e", "e", 1); // Evict d.
    store.remove("b");
    store.set("f", "f", 2); // Evict the reinserted a.
    expect(removed).toEqual(["a", "c", "d", "b", "a2"]);
    expect(Array.from(store.entries.keys())).toEqual(["e", "f"]);
    expect(store.bytes).toBe(3);
  });

  it("can empty and refill while an eviction cursor exists", async function () {
    const removed = [];
    const store = new ByteStore(1, (v) => removed.push(v));
    store.set(0, "first", 1);
    store.set(1, "second", 1);
    store.remove(1);
    store.set(0, "third", 1);
    store.set(2, "fourth", 1);
    expect(removed).toEqual(["first", "second", "third"]);
    expect(store.oldest).toBeDefined();
    await Promise.resolve();
    expect(store.oldest).toBeUndefined();
    store.set(3, "fifth", 1);
    expect(removed).toEqual(["first", "second", "third", "fourth"]);
    expect(store.bytes).toBe(1);
  });

  it("drops oversized replacements and accounts for zero-byte entries", function () {
    const removed = [];
    const zero = new ByteStore(0, (v) => removed.push(v));
    expect(zero.set(7, "empty", 0)).toBe("empty");
    expect(zero.set(7, "large", 1)).toBeUndefined();
    expect(zero.get(7)).toBeUndefined();
    expect(zero.bytes).toBe(0);
    const store = new ByteStore(1, (v) => removed.push(v));
    store.set(0, "zero", 0);
    store.set(1, "one", 1);
    store.set(2, "two", 1);
    expect(removed).toEqual(["empty", "zero", "one"]);
    expect(store.bytes).toBe(1);
  });

  it("signals inconsistent byte accounting if the iterator is exhausted", function () {
    const store = new ByteStore(1);
    store.bytes = 1;
    expect(() => store.set(0, "value", 1)).toThrowError(RuntimeError);
  });

  it("touches and evicts individual cuts and replaces the indexes on readmission", function () {
    const store = new CutStore(64);
    function cut(r, l, start) {
      return {
        r,
        l,
        start,
        count: 1,
        words: new Uint32Array(8),
      };
    }
    const a = cut(0, 1, 0);
    const sibling = cut(0, 2, 1);
    const replacement = cut(0, 1, 0);
    const b = cut(1, 1, 2);
    store.add(a);
    store.add(sibling);
    expect(store.get(0)).toBe(a);
    store.add(b);
    expect(store.get(1)).toBeUndefined();
    expect(Array.from(store.byCut.keys())).toEqual([0, 2]);
    store.add(replacement);
    expect(store.get(0, false)).toBe(replacement);
    expect(store.byCut.get(0)).toBe(replacement);
    expect(store.spans.entries.get(0).value).toBe(replacement);
    expect(store.spans.bytes).toBe(64);
    store.add(sibling);
    expect(store.get(2)).toBeUndefined();
    expect(Array.from(store.spans.entries.keys())).toEqual([0, 1]);
    expect(store.spans.bytes).toBe(64);
  });

  it("keeps a single cut identity per address through readmission, touches and eviction", function () {
    const limit = 384;
    const store = new CutStore(limit);
    const lru = new Map();
    let bytes = 0,
      seed = 1751;
    function random(n) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed * n) / 4294967296);
    }
    for (let i = 0; i < 800; i++) {
      const r = random(8),
        l = 1 + random(4),
        start = (4 * r + l) * 16;
      const previous = lru.get(start);
      if (random(3)) {
        const cut = {
          r,
          l,
          start,
          words: new Uint32Array(8 * (1 + random(4))),
        };
        if (previous) {
          bytes -= previous.words.byteLength;
          lru.delete(start);
        }
        bytes += cut.words.byteLength;
        while (bytes > limit) {
          const oldest = lru.values().next().value;
          lru.delete(oldest.start);
          bytes -= oldest.words.byteLength;
        }
        lru.set(start, cut);
        expect(store.add(cut)).toBe(cut);
      } else {
        const touch = !!random(2);
        if (previous && touch) {
          lru.delete(start);
          lru.set(start, previous);
        }
        expect(store.get(start, touch)).toBe(previous);
      }
      expect(store.spans.bytes).toBe(bytes);
      expect(Array.from(store.spans.entries.keys())).toEqual(
        Array.from(lru.keys()),
      );
      expect(store.byCut.size).toBe(lru.size);
      for (const [key, cut] of lru) {
        expect(store.byCut.get(key)).toBe(cut);
        expect(store.spans.entries.get(key).value).toBe(cut);
      }
    }
  });
  it("shrinks the shared inactive limit by evicting the oldest ordinary cuts before protected cuts", function () {
    const evict = jasmine.createSpy("evict");
    const store = new CutStore(160, evict);
    store.protect(Uint8Array.of(1, 1, 0, 0, 0));
    const cuts = Array.from({ length: 5 }, (_, r) => ({
      r,
      l: 1,
      start: r,
      words: new Uint32Array(8),
    }));
    cuts.forEach((cut) => store.add(cut));
    store.get(0);
    store.get(2);
    store.setLimit(128);
    expect(store.get(3)).toBeUndefined();
    expect(store.get(2, false)).toBe(cuts[2]);
    expect(store.bytes).toBe(128);
    expect(store.protectedBytes).toBe(64);
    expect(evict).toHaveBeenCalledTimes(1);

    store.setLimit(48);
    expect(Array.from(store.byCut.keys())).toEqual([0]);
    expect(store.bytes).toBe(32);
    expect(store.protectedBytes).toBe(32);
    expect(evict).toHaveBeenCalledTimes(4);
    store.setLimit(0);
    expect(store.bytes).toBe(0);
    expect(store.byCut.size).toBe(0);
    expect(evict).toHaveBeenCalledTimes(5);
    store.add(cuts[2]);
    expect(store.get(2)).toBeUndefined();
    store.setLimit(96);
    expect(store.bytes).toBe(0);
    cuts.slice(0, 3).forEach((cut) => store.add(cut));
    expect(store.bytes).toBe(96);
    expect(store.protectedBytes).toBe(64);
    expect(evict).toHaveBeenCalledTimes(5);
  });

  it("matches an ordered-list LRU with numeric and object keys over 6000 operations", async function () {
    let seed = 7411;
    function random(limit) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % limit;
    }
    const keys = Array.from({ length: 16 }, (_, i) =>
      i % 2 === 0 ? i : { i },
    );
    const removed = [];
    const store = new ByteStore(13, (v) => removed.push(v));
    const list = [];
    let bytes = 0;
    const expected = [];
    function drop(index) {
      const [old] = list.splice(index, 1);
      bytes -= old.size;
      expected.push(old.value);
    }
    for (let i = 0; i < 6000; i++) {
      const key = keys[random(keys.length)];
      const at = list.findIndex((entry) => entry.key === key);
      expected.length = 0;
      const op = random(4);
      if (op === 0) {
        const entry = at === -1 ? undefined : list.splice(at, 1)[0];
        if (entry) {
          list.push(entry);
        }
        expect(store.get(key)).toBe(entry?.value);
      } else if (op === 1) {
        if (at !== -1) {
          drop(at);
          store.remove(key);
        }
      } else {
        const size = random(17);
        if (at !== -1) {
          drop(at);
        }
        if (size <= 13) {
          while (bytes + size > 13) {
            drop(0);
          }
          list.push({ key, value: i, size });
          bytes += size;
        }
        expect(store.set(key, i, size)).toBe(size <= 13 ? i : undefined);
      }
      expect(removed.splice(0)).toEqual(expected);
      expect(store.bytes).toBe(bytes);
      expect(Array.from(store.entries.keys())).toEqual(
        list.map((entry) => entry.key),
      );
      if (i % 97 === 0) {
        await Promise.resolve();
      }
    }
  });
});
