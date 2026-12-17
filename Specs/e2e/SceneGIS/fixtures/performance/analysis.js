import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";
import { buildings } from "./city.js";

const V = C.Cartesian3;
export default async function analysis({ frames }) {
  const { scene, report, render, until, sample, close } = setup("planar");
  const canvas = document.createElement("canvas");
  const video = document.createElement("video");
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0];
  try {
    canvas.getContext("2d").fillRect(0, 0, 300, 150);
    video.muted = true;
    video.srcObject = stream;
    const presented = new Promise((resolve) =>
      video.requestVideoFrameCallback(resolve),
    );
    track.requestFrame();
    await video.play();
    await presented;
    video.pause();
    const { tileset } = await buildings(scene, true);
    const options = {
      scene,
      world: scene.world,
      sources: [tileset],
      terrain: false,
      position: new V(0, -128, 45),
      direction: new V(0, 1, -0.25),
      up: V.UNIT_Z,
      distance: 400,
      near: 0.5,
      resolution: 256,
      horizontalAngle: 1.5,
      verticalAngle: 1,
    };
    const addView = (resolution) =>
      scene.postProcessStages.add(
        new C.SceneGISViewshed({ ...options, resolution }),
      );
    const projection = scene.postProcessStages.add(
      new C.SceneGISVideoProjection({ ...options, video }),
    );
    const view = addView(256);
    const job = () =>
      scene.primitives.add(
        new C.SceneGIS3DTilesVoxelizer({
          scene,
          tileset,
          maximumGeometricError: 1,
          grid: {
            minimum: new V(-128, -128, -4),
            dimensions: new V(128, 128, 24),
            cellSize: 2,
            fillMode: "surface",
          },
        }),
      );
    const cancelled = job();
    const reason = cancelled.resultPromise.catch((e) => e.message);
    render();
    cancelled.cancel();
    report.cancelled = cancelled.status === "cancelled" && !!(await reason);
    scene.primitives.remove(cancelled);
    const voxel = job();
    const result = voxel.resultPromise.then(
      (data) => ({ data }),
      (error) => ({ error }),
    );
    await until(() => ["complete", "failed"].includes(voxel.status));
    const { data, error } = await result;
    if (error) {
      throw error;
    }
    scene.primitives.remove(voxel);
    await until(
      () =>
        view.analysisReady &&
        projection.projectionReady &&
        view.ready &&
        projection.ready,
    );
    const depth = () => projection._observer.depth.texture;
    report.shared = view._observer.depth.texture === depth();
    const uploads = projection.statistics.videoUploads;
    await sample("shared", frames);
    const split = addView(128);
    scene.postProcessStages.remove(view);
    await until(() => split.analysisReady);
    report.split = split._observer.depth.texture !== depth();
    await sample("split", frames);
    report.unnecessaryUploads = projection.statistics.videoUploads - uploads;
    scene.postProcessStages.remove(split);
    scene.postProcessStages.remove(projection);
    const solidMask = C.SceneGISVoxelizer.createSolidMask(data);
    report.solids = solidMask.reduce((sum, v) => sum + Number(v !== 0), 0);
    const { dimensions, minimum, modelMatrix, cellSize } = data.grid;
    const wind = scene.primitives.add(
      new C.SceneGISWindSimulation({
        dimensions,
        minimum,
        modelMatrix,
        cellSize,
        solidMask,
        windSpeed: 3,
      }),
    );
    const visualization = scene.primitives.add(
      new C.SceneGISWindVisualization({
        scene,
        simulation: wind,
        mode: "slice",
        particleCount: 512,
      }),
    );
    await until(() => wind.ready);
    await sample("wind", frames);
    report.wind = wind.simulationTime;
    report.sourceAlive = tileset.root.content.featuresLength > 0;
    scene.primitives.remove(visualization);
    scene.primitives.remove(wind);
  } finally {
    track.stop();
    video.srcObject = null;
    close();
  }
  return report;
}
