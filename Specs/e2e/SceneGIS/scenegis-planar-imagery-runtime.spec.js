import { test, expect } from "@playwright/test";

test("planar imagery converges over terrain in request-render mode during zoom and layer changes", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(
    "/Specs/e2e/SceneGIS/fixtures/Planar/地形服务.html?format=mesh",
  );
  await page.waitForFunction(() => window.example?.world.tilesLoaded);
  await page.evaluate(async () => {
    const C = await import("/Build/CesiumUnminified/index.js");
    const { viewer, world } = window.example;
    const scene = viewer.scene;
    scene.debugShowFramesPerSecond = false;
    scene.requestRenderMode = true;
    scene.maximumRenderTimeChange = Infinity;
    viewer.planarCameraController.inertiaZoom = 0;
    viewer.camera.setView({
      destination: new C.Cartesian3(0, -90, 70),
      orientation: { heading: 0, pitch: -Math.atan(70 / 90), roll: 0 },
    });
    // Each source covers the whole world. The three layers cannot all
    // upload in one frame, even when all canvas promises resolve together.
    const layers = ["red", "green", "blue"].map((color) => {
      const image = document.createElement("canvas");
      image.width = image.height = 768;
      const ctx = image.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, image.width, image.height);
      return world.imageryLayers.addImageryProvider({
        tilingScheme: world.tilingScheme,
        minimumLevel: 0,
        maximumLevel: 0,
        tileWidth: image.width,
        tileHeight: image.height,
        hasAlphaChannel: true,
        errorEvent: new C.Event(),
        requestImage: () => Promise.resolve(image),
      });
    });
    const debug = world._surface._imagery._debug;
    const uploads = [];
    let previous = debug.createdTextures;
    const remove = scene.postRender.addEventListener(() => {
      uploads.push(debug.createdTextures - previous);
      previous = debug.createdTextures;
    });
    window.imageryTest = { layers, uploads, remove, debug };
    scene.requestRender();
  });
  const waitForLayers = (count) =>
    page.waitForFunction(
      (n) =>
        window.imageryTest.debug.createdTextures === n &&
        window.example.world.tilesLoaded,
      count,
    );
  await waitForLayers(3);
  expect(
    await page.evaluate(() => window.imageryTest.uploads.filter(Boolean)),
  ).toEqual([1, 1, 1]);
  const center = await page.evaluate(() => {
    const { viewer } = window.example;
    return {
      x: viewer.canvas.clientWidth / 2,
      y: viewer.canvas.clientHeight / 2,
    };
  });
  await page.mouse.move(center.x, center.y);
  for (const delta of [-80, 80, -80, 80]) {
    const before = await page.evaluate(
      () => window.example.viewer.camera.positionWC.z,
    );
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(
      ({ before, delta }) => {
        const { viewer, world } = window.example;
        return (
          (viewer.camera.positionWC.z - before) * delta > 0 && world.tilesLoaded
        );
      },
      { before, delta },
    );
  }
  const toggle = (show) =>
    page.evaluate((visible) => {
      const { viewer } = window.example;
      window.imageryTest.layers[2].show = visible;
      viewer.scene.requestRender();
    }, show);
  await toggle(false);
  await page.waitForFunction(
    () =>
      window.example.world.tilesLoaded &&
      window.imageryTest.debug.destroyedTextures === 1,
  );
  await toggle(true);
  await waitForLayers(4);
  const result = await page.evaluate((center) => {
    const { viewer, world, destroy } = window.example;
    const { layers, debug, remove } = window.imageryTest;
    const hit = world.pickTerrainFromWindowPosition(center, viewer.scene);
    const allReady = world._surface._quadtree._renderTiles.every((tile) =>
      layers.every(
        (layer) => !!tile.imageryBindings.get(layer).selected?.texture,
      ),
    );
    remove();
    destroy();
    return {
      height: hit?.z,
      allReady,
      requests: debug.createdRequests,
      destroyed: debug.destroyedTextures,
    };
  }, center);
  expect(Number.isFinite(result.height)).toBe(true);
  expect(result.allReady).toBe(true);
  expect(result.requests).toBe(4);
  expect(result.destroyed).toBe(4);
  expect(errors).toEqual([]);
});
