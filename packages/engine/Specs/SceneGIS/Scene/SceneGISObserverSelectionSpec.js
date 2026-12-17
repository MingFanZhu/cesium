import { _SceneGISObserverSelection as ObserverSelection } from "../../../index.js";

describe("SceneGIS/Scene/SceneGISObserverSelection", function () {
  it("scans once for multiple observers, preserves draw order and forgets replaced owners", function () {
    const selection = new ObserverSelection();
    const first = { show: true, ready: true };
    const wrapped = { show: true, ready: true, _current: {} };
    const hidden = { show: false, ready: true };
    const sources = [wrapped, hidden, first];
    const state = { primitiveSources: sources, sources, commands: [] };
    const second = {
      primitiveSources: [first],
      sources: [first],
      commands: [],
    };
    let reads = 0;
    function draw(owner) {
      return {
        get owner() {
          reads++;
          return owner;
        },
      };
    }
    const a = draw(first),
      b = draw(wrapped._current),
      c = draw(first);
    const list = [a, draw(undefined), b, draw(hidden), c];
    selection.index([state, second], list);
    expect(reads).toBe(list.length);
    expect(selection.collect(state, {})).toBe(true);
    expect(selection.collect(second, {})).toBe(true);
    expect(state.commands).toEqual([b, a, c]);
    expect(second.commands).toEqual([a, c]);
    selection.clear();
    expect(selection.owners.size).toBe(0);
    expect(selection.buckets.every((bucket) => bucket.length === 0)).toBe(true);
    wrapped._current = {};
    const replacement = draw(wrapped._current);
    state.commands.length = 0;
    selection.index([state], [b, replacement]);
    selection.collect(state, {});
    expect(state.commands).toEqual([replacement]);
  });
  it("skips the main list when no ordinary primitive was requested", function () {
    const selection = new ObserverSelection();
    selection.index(
      [{ primitiveSources: [] }],
      [
        {
          get owner() {
            throw new Error("unexpected scan");
          },
        },
      ],
    );
    expect(selection.owners.size).toBe(0);
  });
});
