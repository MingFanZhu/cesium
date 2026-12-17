import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";

export default async function baseline({ frames }) {
  const { scene, sample, report, until, close } = setup("planar");
  try {
    scene.camera.setView({
      destination: new C.Cartesian3(0, 0, 3000000),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    await sample("cold", frames);
    report.ready = await until(() => scene.world.tilesLoaded);
    await sample("stationary", frames);
  } finally {
    close();
  }
  return report;
}
