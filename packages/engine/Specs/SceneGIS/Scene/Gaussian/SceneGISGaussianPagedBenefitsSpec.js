import buildModuleUrl from "../../../../Source/Core/buildModuleUrl.js";
import benefits from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBenefits.js";
import firstSelection from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedFirstSelection.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Budget allocation", function () {
  function compare(edges, capacity) {
    const owner = Uint32Array.from(edges, (e) => e[0]);
    const startLevel = Uint8Array.from(edges, (e) => e[1]);
    const endLevel = Uint8Array.from(edges, (e) => e[2]);
    const slots = Uint16Array.from(edges, (e) => e[3]);
    const scores = Float64Array.from(edges, (e) => e[4]);
    const order = benefits.descendingGainOrder(scores, edges.length);
    const expected = new Array(Math.max(...owner) + 1).fill(0);
    let remaining = capacity;
    let accepted = 0;
    for (const i of order) {
      const r = owner[i];
      if (expected[r] === startLevel[i] && slots[i] <= remaining) {
        expected[r] = endLevel[i];
        remaining -= slots[i];
        accepted++;
      }
    }
    for (const proof of [undefined, slots.every((cost) => cost > 0)]) {
      const targets = new Uint8Array(expected.length);
      const promoted = benefits.allocate(
        targets,
        { owner, startLevel, endLevel, slots, order },
        capacity,
        proof,
      );
      expect([...targets]).toEqual(expected);
      expect(promoted).toBe(accepted);
      const spent = edges.reduce(
        (sum, [r, , level], i) => sum + (level <= targets[r] ? slots[i] : 0),
        0,
      );
      expect(spent).toBe(capacity - remaining);
    }
  }

  it("preserves ordered upgrades when capacity starts at zero, runs out, or remains positive", function () {
    const edges = [
      [0, 0, 1, 5, 4],
      [1, 0, 1, 2, 3],
      [2, 0, 1, 2, 3],
      [1, 1, 2, 1, 1],
    ];
    for (const capacity of [0, 2, 3, 5, 8, 20]) {
      compare(edges, capacity);
    }
  });

  it("preserves reachable and blocked zero-cost upgrades after exhaustion", function () {
    const edges = [
      [0, 0, 1, 2, 5],
      [1, 0, 1, 5, 4],
      [0, 1, 2, 0, 3],
      [1, 1, 2, 0, 2],
      [2, 0, 1, 0, 1],
    ];
    compare(edges, 0);
    compare(edges, 2);
  });

  it("keeps a zero-cost complete cut in a real Worker at the root-only budget", async function () {
    const raw = new Uint32Array(8);
    new Float32Array(raw.buffer)[2] = -10;
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const worker = new Worker(
      buildModuleUrl("Workers/SceneGISGaussianPagedSelectionWorker.js"),
      { type: "module" },
    );
    try {
      const response = new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = reject;
      });
      worker.postMessage({
        asset: {
          spec: {
            roots: 1,
            height: 2,
            nodes: 1,
            residualStride: 6,
            grid: [{ width: 10, low: [0, 0, -1], high: [0, 0, -1], base: 0 }],
          },
          raw,
          table: Uint32Array.of(0, 0, 1 << 16, 0, 0, (1 << 16) + 1),
          counts: Uint16Array.of(1, 1),
          loss: Uint16Array.of(1),
          cellRoots: new Map([[0, Uint32Array.of(0)]]),
        },
        budget: 1,
      });
      worker.postMessage({
        camera: {
          position: [0, 0, 0],
          direction: [0, 0, -1],
          up: [0, 1, 0],
          width: 64,
          height: 64,
          viewMatrix: matrix,
          projectionMatrix: matrix,
          frustum: { near: 0.1, far: 100 },
        },
        cameraRevision: 1,
        active: Uint8Array.of(0),
        available: Uint16Array.of(0),
      });
      const result = await response;
      expect(result.ids).toEqual(Uint32Array.of(0));
      expect(result.values).toEqual(Uint8Array.of(1));
    } finally {
      worker.terminate();
    }
  });

  it("matches full root-curve allocation across group boundaries and saves accepted predecessors", function () {
    const height = 3;
    const roots = 4;
    const packedCuts = [
      65536, 196608, 262148, 65536, 196611, 0, 65536, 262148, 0, 65536, 131074,
      0,
    ];
    const table = Uint32Array.from(
      packedCuts.flatMap((entry) => [0, 0, entry]),
    );
    const loss = Uint16Array.of(52224, 51200, 52224, 0, 52224, 0, 51200, 0);
    const asset = {
      spec: { roots, height, residualStride: 6 },
      table,
      loss,
      counts: Uint16Array.of(1, 3, 4, 1, 3, 0, 1, 4, 0, 1, 2, 0),
    };
    const data = {
      h: height,
      table,
      loss,
      rows: new Int32Array(roots).fill(-1),
    };
    const ids = Uint32Array.of(0, 1, 2, 3);
    const selection = { residualScale: 1, inspect: () => true };
    // Full predecessor chains and costs derived from the fixture's packed layers.
    const segments = {
      owner: [0, 0, 1, 2, 3],
      startLevel: [0, 1, 0, 0, 0],
      endLevel: [1, 2, 1, 1, 1],
      slots: [2, 1, 2, 3, 1],
      scores: [2, 1, 2, 4 / 3, 1],
      order: [0, 2, 3, 1, 4],
      length: 5,
    };
    const full = {
      start: new Int8Array(roots * height).fill(-1),
      score: new Float64Array(roots * height),
    };
    expect(benefits.updateVisibleEdges(selection, data, ids, full)).toEqual(
      Uint8Array.of(1, 1, 1, 1),
    );
    expect([...full.start]).toEqual([
      -1, 0, 1, -1, 0, -1, -1, 0, -1, -1, 0, -1,
    ]);
    expect([...full.score]).toEqual([0, 2, 1, 0, 2, 0, 0, 4 / 3, 0, 0, 1, 0]);
    for (const capacity of [0, 1, 2, 3, 4, 5, 7, 9, 12]) {
      const targets = new Uint8Array(roots);
      benefits.allocate(targets, segments, capacity);
      const bounds = firstSelection.assetBounds(asset, roots + capacity);
      const history = {
        start: new Int8Array(roots * height).fill(-1),
        score: new Float64Array(roots * height),
      };
      const selected = firstSelection.allocateFirstSelection(
        selection,
        data,
        ids,
        bounds,
        capacity,
        history,
      );
      expect(selected.levels).toEqual(targets);
      expect(selected.visible).toBe(roots);
      for (let edge = 0; edge < segments.length; ++edge) {
        const root = segments.owner[edge];
        const end = segments.endLevel[edge];
        const index = root * height + end;
        if (end <= selected.levels[root]) {
          expect(history.start[index]).toBe(segments.startLevel[edge]);
          expect(history.score[index]).toBe(segments.scores[edge]);
        } else {
          expect(history.start[index]).toBe(-1);
        }
      }
    }
  });

  it("combines global curve rows with local observer weights and preserves unvisited roots", function () {
    const data = {
      h: 2,
      table: Uint32Array.from(
        [65536, 131074, 65536, 131074, 65536, 131074, 65536, 131074].flatMap(
          (cut) => [0, 0, cut],
        ),
      ),
      loss: Uint16Array.of(0, 51200, 0, 51712),
      rows: Int32Array.of(-1, -1),
      depths: Float64Array.of(5, 6),
      screenWeights: Float64Array.of(3, 5),
    };
    const history = {
      start: new Int8Array(8).fill(-1),
      score: new Float64Array(8),
    };
    history.start[1] = 0;
    history.score[1] = 7;
    const visible = benefits.updateVisibleEdges(
      {},
      data,
      Uint32Array.of(1, 3),
      history,
    );
    expect([...visible]).toEqual([0, 1, 0, 1]);
    expect([...history.start]).toEqual([-1, 0, -1, 0, -1, -1, -1, 0]);
    expect([...history.score]).toEqual([0, 7, 0, 3, 0, 0, 0, 10]);
  });

  it("uses the first evaluation predecessor after an active root leaves the view inside its Guard", async function () {
    const raw = new Uint32Array(16);
    const centers = new Float32Array(raw.buffer);
    centers[0] = 9.8;
    centers[2] = centers[10] = -10;
    for (let i = 0; i < raw.length; i += 8) {
      raw[i + 3] = 0xe0080200;
      raw[i + 4] = 0xc800c800;
      raw[i + 5] = 0xc800;
      raw[i + 6] = 84 << 24;
    }
    raw[15] = 0xffffffff;
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    function camera(x) {
      const viewMatrix = matrix.slice();
      viewMatrix[12] = -x;
      return {
        width: 1367,
        height: 901,
        position: [x, 0, 0],
        direction: [0, 0, -1],
        up: [0, 1, 0],
        viewMatrix,
        projectionMatrix: matrix,
        frustum: { near: 0.1, far: 100 },
      };
    }
    const worker = new Worker(
      buildModuleUrl("Workers/SceneGISGaussianPagedSelectionWorker.js"),
      { type: "module" },
    );
    function evaluate(message) {
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = reject;
        worker.postMessage(message);
      });
    }
    try {
      worker.postMessage({
        asset: {
          spec: {
            roots: 2,
            height: 3,
            nodes: 3,
            residualStride: 6,
            grid: [{ width: 64, low: [0, 0, -1], high: [0, 0, -1], base: 0 }],
          },
          raw,
          table: Uint32Array.from(
            [65536, 131072, 196611, 65537, 0, 0].flatMap((entry) => [
              0,
              0,
              entry,
            ]),
          ),
          counts: Uint16Array.of(1, 2, 3, 1, 0, 0),
          loss: Uint16Array.of(51712, 51200, 0, 0),
          cellRoots: new Map([[0, Uint32Array.of(0, 1)]]),
        },
        budget: 4,
      });
      const first = await evaluate({
        camera: camera(0),
        cameraRevision: 1,
        active: Uint8Array.of(0, 0),
        available: Uint16Array.of(1, 1),
      });
      expect(first.ids).toEqual(Uint32Array.of(0));
      expect(first.values).toEqual(Uint8Array.of(2));
      const next = await evaluate({
        camera: camera(-1),
        cameraRevision: 2,
        active: Uint8Array.of(1, 0),
        available: Uint16Array.of(3, 1),
      });
      expect(next.ids).toEqual(Uint32Array.of(0));
      expect(next.values).toEqual(Uint8Array.of(1));
      expect(next.inside).toBeTrue();
      expect(next.guardRevision).toBe(first.guardRevision);
      expect(next.visibleTreeCount).toBe(1);
      expect(next.retainedTreeCount).toBe(1);
    } finally {
      worker.terminate();
    }
  });

  it("matches the full scan on seeded chains with tied scores and mixed costs", function () {
    let seed = 9147;
    function next(limit) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * limit);
    }
    for (let trial = 0; trial < 80; trial++) {
      const edges = [];
      for (let r = 0; r < 12; r++) {
        const levels = 1 + next(5);
        for (let l = 0; l < levels; l++) {
          edges.push([r, l, l + 1, (trial % 2) + next(5), next(8)]);
        }
      }
      compare(edges, next(75));
    }
  });
});
