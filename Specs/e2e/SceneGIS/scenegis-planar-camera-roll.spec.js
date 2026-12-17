import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";

for (const projection of ["perspective", "orthographic"]) {
  test(`Planar rolled navigation: ${projection}`, async ({ page }, info) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/Specs/e2e/SceneGIS/fixtures/Planar/相机控制.html");
    await page.waitForFunction(() => window.example?.world.tilesLoaded);
    await page.evaluate(async (projection) => {
      const C = await import("/Build/CesiumUnminified/index.js");
      const { viewer, world } = window.example;
      viewer.useDefaultRenderLoop = false;
      viewer.clock.shouldAnimate = false;
      const camera = viewer.camera;
      if (projection === "orthographic") {
        camera.switchToOrthographicFrustum();
        camera.frustum.width = 16000;
      }
      const controller = viewer.planarCameraController;
      controller.inertiaTranslate =
        controller.inertiaZoom =
        controller.inertiaSpin =
          0;
      const pose = {
        destination: new C.Cartesian3(0, -8000, 6000),
        orientation: { heading: 0, pitch: -Math.atan(0.75), roll: 0.6 },
      };
      camera.setView(pose);
      window.rollTest = {
        C,
        viewer,
        world,
        controller,
        pose,
        async frame(count = 1) {
          for (let i = 0; i < count; i++) {
            await new Promise(requestAnimationFrame);
            viewer.render();
          }
          return this.state();
        },
        state() {
          const point = controller._rotatePivot;
          const pixel = viewer.scene.cartesianToCanvasCoordinates(point);
          return {
            roll: C.Math.negativePiToPi(camera.roll),
            position: C.Cartesian3.clone(camera.positionWC),
            up: C.Cartesian3.clone(camera.upWC),
            pivot: C.Cartesian3.clone(point),
            pixel,
            range: controller._rotateDistance,
            inertia: controller._inertia.running,
          };
        },
      };
      await window.rollTest.frame();
    }, projection);
    const frame = (count = 1) =>
      page.evaluate((n) => window.rollTest.frame(n), count);
    const baseline = await frame();
    expect(baseline.roll).toBeCloseTo(0.6, 10);
    expect((await frame(3)).position).toEqual(baseline.position);
    await page.screenshot({ path: info.outputPath("rolled.png") });
    const pointer = { x: 720, y: 470 };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.down();
    await page.mouse.move(pointer.x + 10, pointer.y + 5);
    expect((await frame()).roll).toBeCloseTo(0.6, 10);
    await page.mouse.up();
    await frame();
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.wheel(0, -40);
    expect((await frame(2)).roll).toBeCloseTo(0.6, 10);
    const beforeOrbit = await frame();
    await page.mouse.down({ button: "middle" });
    expect((await frame()).position).toEqual(beforeOrbit.position);
    const orbit = [];
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(pointer.x + i * 9, pointer.y);
      orbit.push(await frame());
    }
    expect(orbit[0].roll).toBeGreaterThan(0.5);
    expect(Math.abs(orbit.at(-1).roll)).toBeLessThan(1e-10);
    for (let i = 0; i < orbit.length; i++) {
      const state = orbit[i];
      expect(state.roll).toBeLessThanOrEqual(
        (i ? orbit[i - 1].roll : 0.6) + 1e-10,
      );
      expect(Math.abs(state.pixel.x - pointer.x)).toBeLessThan(0.1);
      expect(Math.abs(state.pixel.y - pointer.y)).toBeLessThan(0.1);
      expect(state.range).toBeCloseTo(orbit[0].range, 8);
    }
    await page.mouse.up({ button: "middle" });
    await frame();
    await page.screenshot({ path: info.outputPath("upright.png") });
    await page.evaluate(() => {
      const t = window.rollTest;
      t.flightComplete = false;
      t.viewer.camera.flyTo({
        ...t.pose,
        duration: 0.1,
        complete: () => {
          t.flightComplete = true;
        },
      });
      t.controller.inertiaSpin = 0.9;
    });
    await expect
      .poll(() =>
        page.evaluate(async () => {
          await window.rollTest.frame();
          return window.rollTest.flightComplete;
        }),
      )
      .toBe(true);
    expect((await frame()).roll).toBeCloseTo(0.6, 10);
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(pointer.x + 10, pointer.y);
    const held = await frame();
    await page.mouse.up({ button: "middle" });
    const coast = await frame();
    expect(coast.inertia).toBe(true);
    expect(coast.roll).toBeLessThan(held.roll);
    expect(Math.abs(coast.pixel.x - pointer.x)).toBeLessThan(0.1);
    expect(Math.abs(coast.pixel.y - pointer.y)).toBeLessThan(0.1);
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.down({ button: "middle" });
    const newPress = await frame();
    expect(newPress.inertia).toBe(false);
    expect(newPress.roll).toBeCloseTo(coast.roll, 10);
    expect(newPress.position).toEqual(coast.position);
    await page.mouse.move(pointer.x + 2, pointer.y);
    const resumed = await frame();
    expect(resumed.roll).toBeLessThan(newPress.roll);
    await page.mouse.up({ button: "middle" });
    await page.evaluate(() => window.example.destroy());
    expect(errors).toEqual([]);
    await writeFile(
      info.outputPath("interaction.json"),
      JSON.stringify(
        { projection, baseline, orbit, held, coast, newPress, resumed },
        null,
        2,
      ),
    );
  });
}

test("Planar quantized terrain keeps drag, orbit and repeated center zoom anchored", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(
    "/Specs/e2e/SceneGIS/fixtures/Planar/地形服务.html?format=mesh",
  );
  await page.waitForFunction(() => window.example?.world.tilesLoaded);
  const center = await page.evaluate(async () => {
    const C = await import("/Build/CesiumUnminified/index.js");
    const { viewer } = window.example;
    const controller = viewer.planarCameraController;
    controller.inertiaTranslate =
      controller.inertiaSpin =
      controller.inertiaZoom =
        0;
    viewer.camera.setView({
      destination: new C.Cartesian3(0, -90, 70),
      orientation: { heading: 0, pitch: -Math.atan(70 / 90), roll: 0 },
    });
    viewer.render();
    return {
      x: viewer.canvas.clientWidth / 2,
      y: viewer.canvas.clientHeight / 2,
    };
  });
  await page.waitForFunction((pointer) => {
    const { viewer, world } = window.example;
    return (
      world.tilesLoaded &&
      !!world.pickTerrainFromWindowPosition(pointer, viewer.scene)
    );
  }, center);
  await page.evaluate(() => {
    window.example.viewer.useDefaultRenderLoop = false;
  });
  for (const button of ["left", "middle"]) {
    await page.mouse.move(center.x, center.y);
    await page.mouse.down({ button });
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(center.x + step * 4, center.y + step);
      const pixel = await page.evaluate((button) => {
        const { viewer } = window.example;
        viewer.render();
        const c = viewer.planarCameraController;
        return viewer.scene.cartesianToCanvasCoordinates(
          button === "left" ? c._panAnchor : c._rotatePivot,
        );
      }, button);
      expect(pixel.x).toBeCloseTo(
        center.x + (button === "left" ? step * 4 : 0),
        0,
      );
      expect(pixel.y).toBeCloseTo(center.y + (button === "left" ? step : 0), 0);
    }
    await page.mouse.up({ button });
    await page.evaluate(() => window.example.viewer.render());
  }
  await page.mouse.move(center.x, center.y);
  const samples = await page.evaluate(async (center) => {
    const { viewer, world } = window.example;
    const result = [];
    for (let i = 0; i < 24; i++) {
      await new Promise(requestAnimationFrame);
      const before = viewer.camera.positionWC.z;
      const deltaY = i % 2 === 0 ? -40 : 40;
      viewer.canvas.dispatchEvent(
        new WheelEvent("wheel", {
          clientX: center.x,
          clientY: center.y,
          deltaY,
          bubbles: true,
        }),
      );
      const start = performance.now();
      viewer.render();
      const renderMs = performance.now() - start;
      const after = viewer.camera.positionWC.z;
      const pixel = viewer.scene.cartesianToCanvasCoordinates(
        viewer.planarCameraController._zoomAnchor,
      );
      const hit = world.pickTerrainFromWindowPosition(center, viewer.scene);
      result.push({ deltaY, before, after, pixel, height: hit?.z, renderMs });
    }
    return result;
  }, center);
  await writeFile(
    info.outputPath("terrain-wheel.json"),
    JSON.stringify(samples, null, 2),
  );
  for (const sample of samples) {
    expect(Number.isFinite(sample.height)).toBe(true);
    expect((sample.after - sample.before) * sample.deltaY).toBeGreaterThan(0);
    expect(sample.pixel.x).toBeCloseTo(center.x, 0);
    expect(sample.pixel.y).toBeCloseTo(center.y, 0);
  }
  await expect(page.locator("#error")).toHaveText("");
  expect(
    await page.evaluate(() => {
      const { viewer, destroy } = window.example;
      destroy();
      return viewer.isDestroyed();
    }),
  ).toBe(true);
  expect(errors).toEqual([]);
});
