import { writeFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

test.describe.configure({ timeout: 120000 });
const frames = Number(process.env.SCENEGIS_FRAMES ?? 36);
async function run(page, scenario, options = {}) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/Specs/e2e/SceneGIS/fixtures/performance/index.html");
  const report = await page.evaluate(
    async ({ scenario, options }) => {
      window.CESIUM_BASE_URL = "/Build/CesiumUnminified/";
      const entry = await import(`./${scenario}.js`);
      try {
        return await entry.default(options);
      } catch (error) {
        throw new Error(String(error), { cause: error });
      }
    },
    { scenario, options: { frames, ...options } },
  );
  for (const [key, name] of [
    ["preview", "composite"],
    ["overview", "overview"],
  ]) {
    if (!report[key]) {
      continue;
    }
    const preview = test.info().outputPath(`${name}.png`);
    await writeFile(preview, Buffer.from(report[key].split(",")[1], "base64"));
    await test.info().attach(name, { path: preview, contentType: "image/png" });
    delete report[key];
  }
  const path = test.info().outputPath("report.json");
  await writeFile(path, JSON.stringify(report, null, 2));
  await test.info().attach(scenario, {
    path,
    contentType: "application/json",
  });
  console.log(JSON.stringify(report));
  expect(errors).toEqual([]);
  if (report.world === "planar") {
    expect(
      Object.values(report.afterDestroy).every((count) => count === 0),
    ).toBe(true);
  }
  return report;
}

test("SceneGIS performance baseline", async ({ page }) => {
  const report = await run(page, "baseline");
  const phase = report.phases.stationary;
  expect(phase.cpuMs.count).toBe(frames);
  expect(phase.intervalMs.count).toBe(frames - 1);
  expect(phase.draws.median).toBeGreaterThan(0);
  expect(phase.live.Texture).toBeGreaterThan(report.afterDestroy.Texture);
});

for (const world of ["planar", "globe"]) {
  test(`SceneGIS performance map ${world}`, async ({ page }) => {
    const result = await run(page, "map", { world });
    expect(result.errors).toEqual([]);
    expect(result.vector.renderedTiles).toBeGreaterThan(0);
    expect(result.vector.placedSymbols).toBeGreaterThan(0);
    expect(result.picked).toBe(true);
    expect(result.wheelTravel).toBeGreaterThan(0);
    expect(result.vector.pendingRequests).toBe(0);
  });
}

for (const world of ["planar", "globe"]) {
  test(`SceneGIS performance city ${world}`, async ({ page }) => {
    const report = await run(page, "city", { world });
    expect(report.probe).toBe(true);
    expect(report.deferred).toBe(true);
    expect(report.water).toEqual({ visible: true, borrowed: true, copies: 0 });
    expect(report.picked).toBe(true);
    expect(report.resized).toBeLessThan(report.size[0]);
    expect(report.restored).toBe(report.size[0]);
    expect(report.inactive).toBe(true);
  });
}

test("SceneGIS performance analysis", async ({ page }) => {
  const result = await run(page, "analysis");
  expect(result.cancelled).toBe(true);
  expect(result.shared).toBe(true);
  expect(result.split).toBe(true);
  expect(result.unnecessaryUploads).toBe(0);
  expect(result.solids).toBeGreaterThan(0);
  expect(result.wind).toBeGreaterThan(0);
  expect(result.sourceAlive).toBe(true);
});

for (const world of ["planar", "globe"]) {
  test(`SceneGIS performance simulation ${world}`, async ({ page }) => {
    const result = await run(page, "simulation", { world });
    expect(result.particleDraws).toBe(3);
    expect(result.particlePrograms).toBe(1);
    expect(Object.values(result.textures).every((bytes) => bytes > 0)).toBe(
      true,
    );
    const start = result.phases.rainStart;
    expect(start.readyMs).toBeGreaterThan(0);
    expect(start.renderedWhileLinking).toBe(start.linkingFrames);
    expect(result.sharedWater).toBe(2);
    expect(result.fluidSteps).toBe(2);
    expect(result.windSteps).toBe(4);
    expect(result.debt).toBeGreaterThan(29.9);
    expect(result.afterPick).toEqual(result.beforePick);
    expect(result.pending).toBeLessThan(result.debt);
    expect(result.snow).toBe(1);
    expect(result.afterPause).toEqual(result.paused);
    expect(result.pausedDebt).toBe(result.pending);
  });
}

for (const world of ["planar", "globe"]) {
  test(`SceneGIS performance lifecycle ${world}`, async ({ page }) => {
    const cycles = Number(process.env.SCENEGIS_CYCLES ?? 6);
    const result = await run(page, "lifecycle", { world, cycles });
    expect(result.failures).toBeGreaterThan(0);
    expect(result.failureEvents).toHaveLength(result.failures);
    expect(result.errors).toEqual([]);
    expect(result.issued).toBeGreaterThan(0);
    expect(result.cancelled).toEqual(result.issued);
    expect(result.idleFrames).toBe(0);
    expect(result.woke).toBe(true);
    for (const key of Object.keys(result.released[0])) {
      expect(result.released.at(-1)[key]).toBeLessThanOrEqual(
        result.released[0][key],
      );
    }
  });
}
