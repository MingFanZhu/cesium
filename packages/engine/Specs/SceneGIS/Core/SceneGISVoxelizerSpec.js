import { Cartesian3, Matrix4, RuntimeError } from "@cesium/core";
import {
  SceneGISVoxelizer,
  TaskProcessor,
  Transforms,
} from "../../../index.js";

describe("SceneGIS/Core/SceneGISVoxelizer", function () {
  let voxelizer;
  function box(minimum = 1.25, maximum = 6.75) {
    const a = minimum,
      b = maximum;
    return {
      positions: new Float64Array([
        a,
        a,
        a,
        b,
        a,
        a,
        b,
        b,
        a,
        a,
        b,
        a,
        a,
        a,
        b,
        b,
        a,
        b,
        b,
        b,
        b,
        a,
        b,
        b,
      ]),
      indices: new Uint16Array([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
        2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      ]),
    };
  }
  function create(options = {}) {
    voxelizer = new SceneGISVoxelizer({
      dimensions: new Cartesian3(8, 8, 8),
      cellSize: 1,
      ...options,
    });
    return voxelizer;
  }
  afterEach(function () {
    if (voxelizer && !voxelizer.isDestroyed()) {
      voxelizer.destroy();
    }
  });

  it("covers a closed cube conservatively and distinguishes its interior", async function () {
    create({ fillMode: "enclosed" });
    const mesh = box();
    const pending = voxelizer.voxelize([mesh]);
    mesh.positions.fill(NaN);
    expect(voxelizer.busy).toBe(true);
    expect(() => voxelizer.voxelize([])).toThrowDeveloperError();
    const result = await pending;
    expect(voxelizer.busy).toBe(false);
    expect(result.statistics.surfaceCells).toBe(152);
    expect(result.statistics.interiorCells).toBe(64);
    expect(result.data[0]).toBe(0);
    expect(result.data[1 + 8 * (3 + 8 * 3)]).toBe(1);
    expect(result.data[3 + 8 * (3 + 8 * 3)]).toBe(2);
    expect(mesh.indices.byteLength).toBe(72);
    const mask = SceneGISVoxelizer.createSolidMask(result);
    expect(mask.reduce((a, b) => a + b, 0)).toBe(216);
    mask.fill(0);
    expect(result.data[3 + 8 * (3 + 8 * 3)]).toBe(2);
    voxelizer.destroy();
    expect(voxelizer.isDestroyed()).toBe(true);
    expect(result.data.byteLength).toBe(512);
  });

  it("transfers one snapshot per shared view while preserving instance transforms and input budgets", async function () {
    create();
    const mesh = box();
    const moved = {
      ...mesh,
      modelMatrix: Matrix4.fromTranslation(new Cartesian3(1, 0, 0)),
    };
    const partial = { ...mesh, indices: mesh.indices.subarray(3) };
    const dispatch = spyOn(
      TaskProcessor.prototype,
      "scheduleTask",
    ).and.callThrough();
    const pending = voxelizer.voxelize([mesh, moved, partial]);
    const [{ meshes }, transfer] = dispatch.calls.mostRecent().args;
    expect(transfer.length).toBe(3);
    expect(new Set(transfer).size).toBe(3);
    expect(meshes[1].positions).toBe(meshes[0].positions);
    expect(meshes[1].indices).toBe(meshes[0].indices);
    expect(meshes[2].indices).not.toBe(meshes[0].indices);
    expect(meshes[1].modelMatrix).not.toBe(moved.modelMatrix);
    expect(meshes[1].modelMatrix).toEqual(moved.modelMatrix);
    mesh.positions.fill(NaN);
    const result = await pending;
    expect(result.data[7 + 8 * (3 + 8 * 3)]).toBe(1);
    expect(result.statistics.inputBytes).toBe(
      3 * mesh.positions.byteLength +
        2 * mesh.indices.byteLength +
        partial.indices.byteLength,
    );
  });

  it("does not fill open boxes or use the domain boundary to cap clipped geometry", async function () {
    create({ fillMode: "enclosed" });
    const open = box();
    open.indices = new Uint16Array([
      ...open.indices.slice(0, 6),
      ...open.indices.slice(12),
    ]);
    const result = await voxelizer.voxelize([open]);
    expect(result.statistics.interiorCells).toBe(0);
    expect(result.data[3 + 8 * (3 + 8 * 3)]).toBe(0);
    const clipped = box(-2.25, 6.75);
    const cut = await voxelizer.voxelize([clipped]);
    expect(cut.statistics.interiorCells).toBe(0);
  });

  it("fills disjoint interiors across stack chunks and keeps thin domains open", async function () {
    create({ dimensions: new Cartesian3(18, 70, 70), fillMode: "enclosed" });
    const result = await voxelizer.voxelize([
      box(),
      {
        ...box(),
        modelMatrix: Matrix4.fromTranslation(new Cartesian3(9, 0, 0)),
      },
    ]);
    expect(result.statistics.interiorCells).toBe(128);
    expect(result.data[8 + 18 * (3 + 70 * 3)]).toBe(0);
    expect(result.data[12 + 18 * (3 + 70 * 3)]).toBe(2);
    expect(result.data.includes(3)).toBeFalse();
    voxelizer.destroy();
    create({
      dimensions: new Cartesian3(8, 8, 1),
      minimum: new Cartesian3(0, 0, 3),
      fillMode: "enclosed",
    });
    const thin = await voxelizer.voxelize([box()]);
    expect(thin.statistics.interiorCells).toBe(0);
    expect(thin.data[3 + 8 * 3]).toBe(0);
  });

  it("surface mode leaves interiors empty and is independent of winding and duplicate meshes", async function () {
    create();
    const mesh = box();
    const a = await voxelizer.voxelize([mesh]);
    mesh.indices.reverse();
    const b = await voxelizer.voxelize([mesh, mesh]);
    expect(a.data).toEqual(b.data);
    expect(a.statistics.surfaceCells).toBe(152);
    expect(a.statistics.interiorCells).toBe(0);
    expect(a.data[3 + 8 * (3 + 8 * 3)]).toBe(0);
  });

  it("marks both cells touched by a thin triangle on their shared face", async function () {
    create();
    const result = await voxelizer.voxelize([
      { positions: new Float32Array([1, 1.2, 1.2, 1, 1.8, 1.2, 1, 1.2, 1.8]) },
    ]);
    expect(result.statistics.surfaceCells).toBe(2);
    expect(result.data[0 + 8 * (1 + 8 * 1)]).toBe(1);
    expect(result.data[1 + 8 * (1 + 8 * 1)]).toBe(1);
  });

  it("rejects AABB-only false positives for a diagonal triangle", async function () {
    create();
    const result = await voxelizer.voxelize([
      {
        positions: new Float64Array([
          1.2, 1.2, 1.2, 5.8, 1.2, 1.2, 1.2, 5.8, 1.2,
        ]),
      },
    ]);
    expect(result.data[5 + 8 * (5 + 8 * 1)]).toBe(0);
    expect(result.data[1 + 8 * (5 + 8 * 1)]).toBe(1);
  });

  it("keeps sloped coverage independent of subdivision and charges the full clipped bounds", async function () {
    create({
      dimensions: new Cartesian3(128, 128, 128),
      maximumCandidateTests: 128 ** 3,
    });
    function slope(n) {
      const positions = [];
      const step = 127.5 / n;
      function vertex(i, j) {
        positions.push(0.25 + i * step, 0.25 + j * step, 0.25 + (i + j) * step);
      }
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n - y; x++) {
          vertex(x, y);
          vertex(x + 1, y);
          vertex(x, y + 1);
          if (x + y < n - 1) {
            vertex(x + 1, y);
            vertex(x + 1, y + 1);
            vertex(x, y + 1);
          }
        }
      }
      return { positions: new Float64Array(positions) };
    }
    const large = await voxelizer.voxelize([slope(1)]);
    const split = await voxelizer.voxelize([slope(16)]);
    expect(large.statistics.candidateTests).toBe(128 ** 3);
    expect(split.statistics.candidateTests).toBe(186624);
    expect(large.statistics.surfaceCells).toBe(24766);
    expect(large.data.every((cell, i) => cell === split.data[i])).toBe(true);
    await expectAsync(
      voxelizer.voxelize([slope(1), slope(1)]),
    ).toBeRejectedWithError(RuntimeError, /maximumCandidateTests/);
  });

  it("preserves point and edge contacts on a clipped plane with mixed axis signs", async function () {
    create({ dimensions: new Cartesian3(19, 17, 13) });
    // The triangle lies on (19 - x) + y + z = 20 in the positive octant of the reflected grid.
    const result = await voxelizer.voxelize([
      {
        positions: new Float64Array([-1, 0, 0, 19, 20, 0, 19, 0, 20]),
      },
    ]);
    const expected = new Uint8Array(19 * 17 * 13);
    for (let z = 0; z < 13; z++) {
      for (let y = 0; y < 17; y++) {
        for (let x = 0; x < 19; x++) {
          const low = 18 - x + y + z;
          expected[x + 19 * (y + 17 * z)] = low <= 20 && low + 3 >= 20 ? 1 : 0;
        }
      }
    }
    expect(result.data).toEqual(expected);
  });

  it("preserves local occupancy under ENU placement and affine mesh transforms", async function () {
    create();
    const reference = await voxelizer.voxelize([box()]);
    voxelizer.destroy();
    const placement = Transforms.eastNorthUpToFixedFrame(
      Cartesian3.fromDegrees(-74, 40.7, 100),
    );
    create({ modelMatrix: placement });
    const mesh = box(0.625, 3.375);
    mesh.modelMatrix = Matrix4.multiply(
      placement,
      Matrix4.fromUniformScale(2),
      new Matrix4(),
    );
    const result = await voxelizer.voxelize([mesh]);
    expect(result.data).toEqual(reference.data);
    expect(result.grid.modelMatrix).toEqual(placement);
  });

  it("reduces conservative volume error with a finer grid", async function () {
    create({ fillMode: "enclosed" });
    const mesh = box(1.4, 6.6);
    const coarse = await voxelizer.voxelize([mesh]);
    voxelizer.destroy();
    create({
      dimensions: new Cartesian3(32, 32, 32),
      cellSize: 0.25,
      fillMode: "enclosed",
    });
    const fine = await voxelizer.voxelize([mesh]);
    const volume = (r) =>
      (r.statistics.surfaceCells + r.statistics.interiorCells) *
      r.grid.cellSize ** 3;
    const exact = 5.2 ** 3;
    expect(volume(fine)).toBeGreaterThan(exact);
    expect(volume(fine) - exact).toBeLessThan(volume(coarse) - exact);
  });

  it("preserves exact grid-face contacts when large world translations cancel", async function () {
    create({ fillMode: "enclosed" });
    const mesh = box(2, 6);
    const reference = await voxelizer.voxelize([mesh]);
    voxelizer.destroy();
    const placement = Transforms.eastNorthUpToFixedFrame(
      Cartesian3.fromDegrees(-74.006, 40.713, 1),
    );
    create({ fillMode: "enclosed", modelMatrix: placement });
    mesh.modelMatrix = placement;
    const placed = await voxelizer.voxelize([mesh]);
    expect(placed.data).toEqual(reference.data);
    expect(placed.statistics.surfaceCells).toBe(
      reference.statistics.surfaceCells,
    );
    expect(placed.statistics.interiorCells).toBe(
      reference.statistics.interiorCells,
    );
  });

  it("rejects invalid geometry and explicit work budgets, then remains reusable", async function () {
    create({ maximumCandidateTests: 1 });
    await expectAsync(voxelizer.voxelize([box()])).toBeRejectedWithError(
      RuntimeError,
      /maximumCandidateTests/,
    );
    const invalid = box();
    invalid.indices[0] = 99;
    await expectAsync(voxelizer.voxelize([invalid])).toBeRejectedWithError(
      RuntimeError,
      /index/,
    );
    await expectAsync(
      voxelizer.voxelize([{ positions: new Float32Array(9) }]),
    ).toBeRejectedWithError(RuntimeError, /Degenerate/);
    const empty = await voxelizer.voxelize([]);
    expect(empty.statistics.surfaceCells).toBe(0);
    expect(empty.statistics.triangles).toBe(0);
  });

  it("cancels and destroys pending jobs without detaching inputs", async function () {
    create();
    const mesh = box();
    const job = voxelizer.voxelize([mesh]);
    voxelizer.cancel();
    await expectAsync(job).toBeRejectedWithError(RuntimeError, /cancelled/);
    expect(voxelizer.busy).toBe(false);
    expect(mesh.positions.byteLength).toBe(192);
    const next = await voxelizer.voxelize([mesh]);
    expect(next.statistics.surfaceCells).toBe(152);
    const finalJob = voxelizer.voxelize([mesh]);
    voxelizer.destroy();
    await expectAsync(finalJob).toBeRejectedWithError(
      RuntimeError,
      /cancelled/,
    );
    expect(voxelizer.isDestroyed()).toBe(true);
  });

  it("validates grid, transforms and snapshot budgets before scheduling", function () {
    for (const options of [
      { cellSize: 0 },
      { dimensions: new Cartesian3(1.5, 8, 8) },
      { maximumCells: 511 },
      { fillMode: "guess" },
      { modelMatrix: Matrix4.fromUniformScale(2) },
    ]) {
      expect(() => create(options)).toThrowDeveloperError();
    }
    create({ maximumInputBytes: 1 });
    expect(() => voxelizer.voxelize([box()])).toThrowDeveloperError();
    expect(voxelizer.busy).toBe(false);
  });
});
