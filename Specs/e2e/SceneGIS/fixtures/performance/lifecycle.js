import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";
import { vectors } from "./map.js";

export default async function lifecycle({ world, frames, cycles }) {
  const planar = world === "planar";
  const { scene, viewer, render, sample, report, stats, until, close } =
    setup(world);
  const pending = [];
  class Delayed extends C.SceneGISVectorTileSource {
    requestTile(x, y, level, request) {
      return new Promise((resolve, reject) =>
        pending.push({ resolve, reject, request }),
      );
    }
  }
  class Broken extends C.SceneGISVectorTileSource {
    requestTile() {
      return Promise.reject(new Error("test tile failure"));
    }
  }
  const errors = [];
  function mount(Source) {
    const layer = scene.primitives.add(vectors(scene, planar, Source));
    layer.errorEvent.addEventListener((e) => errors.push(e.error.message));
    render();
    return layer;
  }
  function unmount(layer) {
    scene.primitives.remove(layer);
    if (!layer.isDestroyed()) {
      throw new Error("Layer survived removal");
    }
  }
  try {
    scene.environmentEffects.enabled = false;
    scene.camera.setView({
      destination: planar
        ? new C.Cartesian3(0, 0, 3200)
        : C.Cartesian3.fromDegrees(0, 0, 3200),
    });
    render();
    await until(() => scene.world.tilesLoaded);
    const broken = mount(Broken);
    await until(() => broken.ready && broken.tilesLoaded);
    report.failures = broken.statistics.failedTiles;
    report.failureEvents = errors.splice(0);
    unmount(broken);
    const late = mount(Delayed);
    unmount(late);
    report.cancelled = pending.filter((item) => item.request.cancelled).length;
    report.issued = pending.length;
    pending.forEach(({ resolve, reject }, i) => {
      if (i % 2) {
        resolve(new ArrayBuffer(0));
      } else {
        reject(new Error("late failure"));
      }
    });
    await Promise.resolve();
    report.released = [];
    const scale = (value) => {
      viewer.resolutionScale = value;
      viewer.resize();
      render();
    };
    for (let i = 0; i < cycles; i++) {
      const layer = mount();
      await until(
        () => layer.ready && layer.tilesLoaded && scene.world.tilesLoaded,
      );
      if (!layer.statistics.placedSymbols) {
        throw new Error("Missing labels");
      }
      scale(0.75);
      scale(1);
      unmount(layer);
      render();
      await until(() => scene.world.tilesLoaded);
      report.released.push({ ...stats.live });
    }
    const layer = mount();
    await until(
      () => layer.ready && layer.tilesLoaded && scene.world.tilesLoaded,
    );
    await sample("continuous", frames);
    scene.requestRenderMode = true;
    scene.maximumRenderTimeChange = Infinity;
    await until(() => !scene._renderRequested);
    const previous = scene.frameState.frameNumber;
    await sample("idle", frames);
    report.idleFrames = scene.frameState.frameNumber - previous;
    layer.show = false;
    render();
    report.woke = scene.frameState.frameNumber !== previous;
    unmount(layer);
    report.errors = errors;
  } finally {
    close();
  }
  return report;
}
