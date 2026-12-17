import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";
const V = C.Cartesian3;
const half = 20037508.342789244;
const root = "/Specs/e2e/SceneGIS/fixtures/vector-tiles/";
function heightmap(amplitude) {
  const buffer = new Float32Array(33 * 33);
  for (let y = 0; y <= 32; y++) {
    for (let x = 0; x <= 32; x++) {
      buffer[y * 33 + x] =
        amplitude * Math.sin((x * Math.PI) / 16) * Math.sin((y * Math.PI) / 16);
    }
  }
  return buffer;
}
export function terrain(surface, planar, amplitude = 25) {
  if (!planar) {
    surface.terrainProvider = new C.CustomHeightmapTerrainProvider({
      width: 33,
      height: 33,
      callback: () => heightmap(amplitude),
    });
    surface.imageryLayers.addImageryProvider(
      new C.GridImageryProvider({ canvasSize: 128 }),
    );
    return;
  }
  surface.terrainProvider = {
    tilingScheme: surface.tilingScheme,
    minimumHeight: -amplitude,
    maximumHeight: amplitude,
    maximumLevel: 18,
    errorEvent: new C.Event(),
    getLevelMaximumGeometricError: (level) => half / 64 / 2 ** level,
    getTileDataAvailable: (x, y, level) => level <= 18,
    loadTileDataAvailability: () => undefined,
    requestTileGeometry: (x, y, level) =>
      Promise.resolve(
        new C.SceneGISPlanarHeightmapTerrainData({
          buffer: heightmap(amplitude),
          width: 33,
          height: 33,
          childTileMask: level < 18 ? 15 : 0,
        }),
      ),
  };
  surface.imageryLayers.addImageryProvider(
    new C.SceneGISPlanarUrlTemplateImageryProvider({
      url: "/Specs/e2e/SceneGIS/fixtures/Planar/data/grid.png",
      tilingScheme: surface.tilingScheme,
      maximumLevel: 0,
    }),
  );
}

export function vectors(scene, planar, Source) {
  const tilingScheme = planar
    ? scene.world.tilingScheme
    : new C.SceneGISPlanarTilingScheme({
        coordinateSystem: new C.SceneGISPlanarCoordinateSystem({
          crs: "EPSG:3857",
          extent: new C.SceneGISPlanarExtent({
            minimumX: -half,
            maximumX: half,
            minimumY: -half,
            maximumY: half,
          }),
        }),
      });
  return new C.SceneGISVectorTileLayer({
    scene,
    tilingScheme,
    sources: Source
      ? {
          city: new Source({
            tilingScheme,
            url: `${root}public-fixture.pbf?z={z}&x={x}&y={y}`,
            maximumLevel: 15,
          }),
        }
      : undefined,
    style: {
      version: 8,
      glyphs: `${root}symbol-assets/{range}.pbf?fontstack={fontstack}`,
      sources: {
        city: {
          type: "vector",
          tiles: [`${root}public-fixture.pbf?z={z}&x={x}&y={y}`],
          maxzoom: 15,
        },
      },
      layers: [
        {
          id: "roads",
          type: "line",
          source: "city",
          "source-layer": "transportation",
          paint: { "line-color": "#336699", "line-width": 4 },
        },
        {
          id: "names",
          type: "symbol",
          source: "city",
          "source-layer": "poi",
          layout: {
            "text-field": "{name}",
            "text-font": ["SceneGIS Test Noto Subset"],
            "text-size": 16,
          },
        },
      ],
    },
  });
}

export default async function map({ world, frames }) {
  const { viewer, scene, report, render, sample, until, close } = setup(world);
  const planar = world === "planar";
  const position = (x, y, z) =>
    planar ? new V(x, y, z) : new V(C.Ellipsoid.WGS84.maximumRadius + z, x, y);
  const center = new C.Cartesian2(
    scene.canvas.clientWidth / 2,
    scene.canvas.clientHeight / 2,
  );
  function view(x, height) {
    scene.camera.setView({
      destination: position(x, 0, height),
      orientation: {
        direction: planar ? new V(0, 0, -1) : new V(-1, 0, 0),
        up: planar ? V.UNIT_Y : V.UNIT_Z,
      },
    });
  }
  const errors = [];
  let layer;
  const ready = () =>
    scene.world.tilesLoaded && (!layer || (layer.ready && layer.tilesLoaded));
  try {
    terrain(scene.world, planar);
    const points = scene.primitives.add(new C.PointPrimitiveCollection());
    for (let i = 0; i < 256; i++) {
      const x = ((i % 16) - 8) * 100,
        y = (Math.floor(i / 16) - 8) * 100;
      viewer.entities.add({
        position: position(x, y, 60),
        point: { pixelSize: 7, color: C.Color.ORANGE },
      });
      points.add({ position: position(x + 40, y + 40, 60), pixelSize: 5 });
    }
    view(0, 3200);
    render();
    report.terrainReady = await until(ready);
    const motion = (i) => {
      const t = (i + 1) / frames;
      view(
        1200 * Math.sin(2 * Math.PI * t),
        3200 + 1900 * Math.sin(6 * Math.PI * t),
      );
    };
    await sample("terrain", frames, motion);
    await until(ready);
    layer = scene.primitives.add(vectors(scene, planar));
    layer.errorEvent.addEventListener((e) => errors.push(String(e.error)));
    render();
    report.vectorReady = await until(ready);
    await sample("overlay", frames, motion);
    report.recovery = await until(ready);
    report.picked = !!scene.pick(center);
    report.vector = layer.statistics;
    await sample("idle", frames);
    const origin = V.clone(scene.camera.positionWC);
    report.wheelTravel = 0;
    await sample("wheel", frames, (i) => {
      report.wheelTravel = Math.max(
        report.wheelTravel,
        V.distance(origin, scene.camera.positionWC),
      );
      scene.canvas.dispatchEvent(
        new window.WheelEvent("wheel", {
          clientX: center.x,
          clientY: center.y,
          deltaY: i % 4 < 2 ? -120 : 120,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    report.wheelRecovery = await until(ready);
    report.errors = errors;
  } finally {
    close();
  }
  return report;
}
