import anchoring from "../../../../Source/SceneGIS/Scene/_private/_SceneGISVectorExtrusionAnchoring.js";
import updateTerrain from "../../../../Source/SceneGIS/Scene/_private/_SceneGISVectorTerrain.js";
import { Event, Rectangle } from "../../../../index.js";

describe("SceneGIS/Scene/SceneGISVectorExtrusionAnchoring", function () {
  let batch, owner, entry, frame, finish, fail;
  const values = (value) => ({
    streams: [
      { high: new Float32Array(6).fill(value), low: new Float32Array(6) },
    ],
  });
  function snapshot(entries, provider = owner._terrain.provider) {
    owner._terrain = {
      entries,
      provider,
      height: jasmine.createSpy("main-thread terrain query"),
    };
  }
  function update() {
    anchoring.update(batch, { frameNumber: ++frame });
  }
  beforeEach(function () {
    frame = 0;
    entry = {
      rectangle: new Rectangle(-0.001, -0.001, 0.001, 0.001),
      height: 120,
      result: {},
    };
    owner = {
      _terrain: { provider: {} },
      _scene: { requestRender: jasmine.createSpy("requestRender") },
      _errorEvent: new Event(),
      _maximumUploadBytesPerFrame: 100,
      _workers: {
        available: true,
        schedule: jasmine.createSpy("schedule").and.callFake(
          () =>
            new Promise((resolve, reject) => {
              finish = resolve;
              fail = reject;
            }),
        ),
      },
    };
    snapshot([entry]);
    batch = {
      _owner: owner,
      _tileBounds: { minimumX: 0, maximumY: 0 },
      _origin: { x: 6378137, y: 0, z: 0 },
      _resources: {
        _anchorCoordinates: [new Float32Array([0, 0, 1, -1])],
        _extrusionData: [new Float32Array(8)],
        _anchorBuffers: [0, 1].map(() => ({
          values: new Float32Array(6),
          buffer: { copyFromArrayView: jasmine.createSpy("upload") },
        })),
      },
    };
  });
  describe("Planar", function () {
    function tile(x) {
      const extent = {
        minimumX: x * 10,
        maximumX: (x + 1) * 10,
        minimumY: -10,
        maximumY: 0,
      };
      return {
        tile: { level: 2, x, y: 0, extent },
        key: `2/${x}/0`,
        mesh: {},
        revision: 1,
      };
    }

    function publish(entries) {
      owner._world._surface = {
        _terrainQuerySnapshot: entries,
        _terrainQuerySnapshotCount: entries.length,
      };
      updateTerrain(owner);
    }

    beforeEach(function () {
      owner._ground = true;
      owner._terrain = undefined;
      owner._world = {
        terrainProvider: {},
        coordinateSystem: {
          extent: { minimumX: 0, maximumY: 0, width: 40, height: 40 },
        },
      };
      // The first building has a buffered foot beyond the east edge.
      batch._tileBounds.maximumX = 10;
      batch._resources._anchorCoordinates[0] = new Float32Array([
        8, -2, 11, -2, 2, -3,
      ]);
      batch._resources._extrusionData[0] = new Float32Array([
        8, -2, 10, 1, 8, -2, 0, 0, 2, -3, 10, 1,
      ]);
      const [high, low] = batch._resources._anchorBuffers;
      high.values = new Float32Array(9);
      low.values = new Float32Array([8, -2, 10, 11, -2, 0, 2, -3, 10]);
    });

    it("resamples only intersecting buildings and updates a buffered foot when a mesh leaves", function () {
      const local = tile(0),
        east = tile(1),
        remote = tile(2);
      publish([local, east]);
      const initial = owner._terrain;
      initial.height = (x) => (x > 10 ? 5 : 20);
      anchoring.updatePlanar(batch);
      const [high, low] = batch._resources._anchorBuffers;
      expect(Array.from(low.values)).toEqual([8, -2, 30, 11, -2, 5, 2, -3, 30]);
      low.buffer.copyFromArrayView.calls.reset();
      publish([east, local]);
      expect(owner._terrain).toBe(initial);
      publish([local, east, remote]);
      const unchanged = spyOn(owner._terrain, "height");
      anchoring.updatePlanar(batch);
      expect(unchanged).not.toHaveBeenCalled();
      expect(low.buffer.copyFromArrayView).not.toHaveBeenCalled();
      publish([local, remote]);
      const sample = spyOn(owner._terrain, "height").and.callFake((x) =>
        x > 10 ? 0 : 20,
      );
      anchoring.updatePlanar(batch);
      expect(sample.calls.allArgs()).toEqual([
        [8, -2],
        [11, -2],
      ]);
      expect(low.values[5]).toBe(0);
      expect(low.buffer.copyFromArrayView).toHaveBeenCalledOnceWith(
        new Float32Array([0]),
        20,
      );
      expect(high.buffer.copyFromArrayView).not.toHaveBeenCalled();
    });

    it("refreshes changed meshes, missed revisions and providers without retaining the terrain cover", function () {
      const local = tile(0),
        remote = tile(2);
      const [high, low] = batch._resources._anchorBuffers;
      function apply(height) {
        owner._terrain.height = () => height;
        anchoring.updatePlanar(batch);
        expect(high.values[2] + low.values[2]).toBe(height + 10);
        expect(high.values[8] + low.values[8]).toBe(height + 10);
      }
      publish([local]);
      apply(20);
      local.mesh = {};
      publish([local]);
      apply(70000);
      expect(high.values[2]).toBe(65536);
      ++local.revision;
      publish([local]);
      apply(-15);
      ++local.revision;
      publish([local]);
      publish([local, remote]);
      apply(30);
      owner._world.terrainProvider = {};
      publish([local, remote]);
      apply(40);
      anchoring.clear(batch);
      expect(batch._planarRuns).toBeUndefined();
      expect(batch._anchorRevision).toBeUndefined();
    });
  });

  it("waits for the resident index and publishes only in a budgeted render update", async function () {
    entry.result = undefined;
    update();
    expect(entry.needed).toBeTrue();
    expect(anchoring.pending(batch)).toBeTrue();
    expect(owner._workers.schedule).not.toHaveBeenCalled();
    entry.result = {};
    snapshot([entry]);
    update();
    expect(owner._workers.schedule).toHaveBeenCalledTimes(1);
    finish(values(120));
    await Promise.resolve();
    const buffer = batch._resources._anchorBuffers[0].buffer;
    expect(buffer.copyFromArrayView).not.toHaveBeenCalled();
    owner._uploadBudget = { bytes: 100, deadline: Infinity };
    update();
    expect(buffer.copyFromArrayView).not.toHaveBeenCalled();
    owner._uploadBudget.bytes = 0;
    update();
    expect(buffer.copyFromArrayView).toHaveBeenCalledTimes(1);
    expect(anchoring.pending(batch)).toBeFalse();
    expect(owner._terrain.height).not.toHaveBeenCalled();
  });
  it("does not rebuild a batch when only unrelated terrain or cover order changes", async function () {
    update();
    finish(values(120));
    await Promise.resolve();
    update();
    const remote = { rectangle: new Rectangle(1, 1, 1.1, 1.1), result: {} };
    snapshot([remote, entry]);
    update();
    snapshot([entry, remote]);
    update();
    expect(owner._workers.schedule).toHaveBeenCalledTimes(1);
    expect(remote.needed).toBeUndefined();
    entry.result = {};
    snapshot([entry]);
    update();
    expect(owner._workers.schedule).toHaveBeenCalledTimes(2);
  });
  it("discards obsolete provider and destroyed batch results without uploading", async function () {
    update();
    snapshot([], {});
    update();
    finish(values(120));
    await Promise.resolve();
    update();
    expect(owner._workers.schedule).toHaveBeenCalledTimes(2);
    expect(
      batch._resources._anchorBuffers[0].buffer.copyFromArrayView,
    ).not.toHaveBeenCalled();
    anchoring.clear(batch);
    finish(values(0));
    await Promise.resolve();
    expect(batch._extrusionState).toBeUndefined();
    expect(
      batch._resources._anchorBuffers[0].buffer.copyFromArrayView,
    ).not.toHaveBeenCalled();
  });
  it("reports a failed current task once and does not retry the unchanged revision", async function () {
    const errors = [];
    owner._errorEvent.addEventListener((error) => errors.push(error));
    update();
    fail(new Error("worker failed"));
    await Promise.resolve();
    update();
    expect(errors.length).toBe(1);
    expect(errors[0].resource).toBe("extrusion-terrain");
    expect(owner._workers.schedule).toHaveBeenCalledTimes(1);
    expect(anchoring.pending(batch)).toBeFalse();
  });
});
