import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";
import { terrain } from "./map.js";
const M = C.Matrix4,
  V = C.Cartesian3;
export async function buildings(scene, planar) {
  const source = C.Transforms.eastNorthUpToFixedFrame(
    V.fromRadians(-1.31968, 0.698874),
  );
  const origin = planar ? M.IDENTITY : source;
  const tileset = scene.primitives.add(
    await C.Cesium3DTileset.fromUrl(
      "/Specs/Data/Cesium3DTiles/Batched/BatchedWithBatchTable/tileset.json",
      {
        modelMatrix: planar
          ? M.inverseTransformation(source, new M())
          : M.IDENTITY,
        environmentMapOptions: { enabled: false },
      },
    ),
  );
  const at = (x, y, z) => M.multiplyByPoint(origin, new V(x, y, z), new V());
  const matrix = (x, y, z) =>
    M.multiplyByTranslation(origin, new V(x, y, z), new M());
  scene.camera.setView({
    destination: at(0, -200, 67),
    orientation: {
      direction: M.multiplyByPointAsVector(
        origin,
        V.normalize(new V(0, 200, -41), new V()),
        new V(),
      ),
      up: M.multiplyByPointAsVector(origin, V.UNIT_Z, new V()),
    },
  });
  return { tileset, at, matrix };
}
export function atmosphere(viewer, world, controllers) {
  function register(item) {
    viewer.addController(item);
    controllers.push(item);
  }
  const planar = world === "planar";
  if (planar) {
    register(
      new C.SceneGISPlanarEnvironment({
        world: viewer.scene.world,
        showAtmosphere: false,
        showSun: false,
        showMoon: false,
        sunDirection: new V(0.45, 0.2, 0.87),
        moonDirection: new V(-0.5, -0.2, 0.8),
      }),
    );
  }
  const effects = new C.SceneGISEnvironmentEffects({
    mode: world,
    ...(planar ? { world: viewer.scene.world } : {}),
    enabled: true,
    showClouds: true,
  });
  register(effects);
  return effects;
}

export default async function city({ world, frames }) {
  const { scene, viewer, render, report, sample, until, close } = setup(world);
  const owned = [],
    controllers = [];
  function own(value) {
    owned.push(value);
    return value;
  }
  try {
    scene.highDynamicRange = true;
    const planar = world === "planar";
    terrain(scene.world, planar, 1);
    const { tileset, at, matrix } = await buildings(scene, planar);
    const model = scene.primitives.add(
      await C.Model.fromGltfAsync({
        url: "/Specs/Data/Models/glTF-2.0/Box/glTF/Box.gltf",
        modelMatrix: matrix(0, 0, 26),
        scale: 38,
        id: "tower",
      }),
    );
    render();
    report.cityReady = await until(
      () =>
        model.ready &&
        tileset.root.content?.featuresLength > 0 &&
        scene.world.tilesLoaded,
    );
    await sample("base", frames);
    const lights = own(new C.SceneGISLightCollection({ scene }));
    for (let i = 0; i < 256; i++) {
      lights.add(
        new C.SceneGISPointLight({
          position: at(((i % 16) - 8) * 10, (Math.floor(i / 16) - 8) * 10, 14),
          range: 24,
          intensity: 45,
        }),
      );
    }
    const effects = atmosphere(viewer, world, controllers);
    const errors = [];
    effects.errorEvent.addEventListener((owner, e) => errors.push(String(e)));
    render();
    report.cloudReady = await until(() => effects.ready || errors.length);
    if (errors.length) {
      throw new Error(errors.join());
    }
    await sample("skyLights", frames);
    const water = scene.primitives.add(
      new C.SceneGISWaterSurface({
        polygonHierarchy: new C.PolygonHierarchy([
          new V(-58, -18, 0),
          new V(58, -18, 0),
          new V(58, 18, 0),
          new V(-58, 18, 0),
        ]),
        modelMatrix: matrix(0, -63, 2),
        waveAmplitude: 0.1,
        reflections: true,
      }),
    );
    const stages = [
      C.SceneGISScreenSpaceReflections,
      C.SceneGISScreenSpaceIndirectLighting,
      C.SceneGISTemporalAntialiasing,
    ].map((Type) => own(new Type({ scene, enabled: true })));
    scene.postProcessStages.ambientOcclusion.enabled = true;
    const probes = own(
      new C.SceneGISReflectionProbeCollection({ scene, resolution: 32 }),
    );
    const probe = probes.add(
      new C.SceneGISReflectionProbe({
        modelMatrix: matrix(-32, 0, 40),
        halfSize: new V(65, 65, 65),
        maximumDistance: 200,
      }),
    );
    const view = M.clone(scene.camera.viewMatrix);
    const capture = probes.capture([model]);
    render();
    await capture;
    report.probe =
      probe.ready && M.equalsEpsilon(view, scene.camera.viewMatrix, 1e-8);
    await sample("composite", frames);
    report.preview = scene.canvas.toDataURL();
    const state = scene.frameState._sceneGISWater;
    report.water = {
      visible: state.visible,
      borrowed: state.borrowed,
      copies: state.captureDraws,
    };
    report.deferred = scene._sceneGISDeferred.ready;
    report.picked =
      scene.pick(
        new C.Cartesian2(
          scene.canvas.clientWidth / 2,
          scene.canvas.clientHeight / 2,
        ),
      )?.id === "tower";
    viewer.resolutionScale = 0.75;
    viewer.resize();
    render();
    report.resized = scene.drawingBufferWidth;
    viewer.resolutionScale = 1;
    viewer.resize();
    render();
    report.restored = scene.drawingBufferWidth;
    stages.forEach((stage) => {
      stage.enabled = false;
    });
    scene.postProcessStages.ambientOcclusion.enabled = false;
    lights.show = water.show = probes.show = effects.enabled = false;
    await sample("off", frames);
    report.inactive = !state.visible && state.captureDraws === 0;
  } finally {
    for (const item of owned.reverse()) {
      item.destroy();
    }
    for (const controller of controllers.reverse()) {
      viewer.removeController(controller);
    }
    close();
  }
  return report;
}
