import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";

test.use({ viewport: { width: 1280, height: 800 } });

function frame(page) {
  return page.evaluate(() => {
    const { viewer, diagnostics } = window.example;
    viewer.render();
    return {
      ...diagnostics(),
      deferredDraws: viewer.scene._sceneGISDeferred?.drawCount ?? 0,
    };
  });
}

function pixels(page, baseline = false) {
  return page.evaluate((baseline) => {
    const { viewer } = window.example;
    viewer.render();
    const scene = viewer.scene;
    const values = scene.context.readPixels({
      width: scene.drawingBufferWidth,
      height: scene.drawingBufferHeight,
    });
    if (baseline) {
      window.cityBaseline = values;
    }
    let brighter = 0,
      different = 0,
      warm = 0;
    for (let i = 0; i < values.length; i += 4) {
      const r = values[i],
        g = values[i + 1],
        b = values[i + 2];
      const dr = r - window.cityBaseline[i],
        dg = g - window.cityBaseline[i + 1],
        db = b - window.cityBaseline[i + 2];
      if (dr + dg + db > 36) {
        ++brighter;
      }
      if (dr !== 0 || dg !== 0 || db !== 0) {
        ++different;
      }
      if (r > 95 && r > 1.25 * b && g > 0.35 * r) {
        ++warm;
      }
    }
    return { brighter, different, warm };
  }, baseline);
}

// Time whole warm frames. A disjoint or unavailable timer yields no GPU result.
function timings(page) {
  return page.evaluate(async () => {
    const { viewer } = window.example;
    const { _SceneGISLocalLights: localLights } =
      await import("/Build/CesiumUnminified/index.js");
    const prepare = localLights.prepare;
    let lightElapsed;
    function timedPrepare(...args) {
      const start = performance.now();
      const result = prepare.apply(this, args);
      lightElapsed += performance.now() - start;
      return result;
    }
    const gl = viewer.scene.context._gl;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    const next = () => new Promise(requestAnimationFrame);
    viewer.render();
    const startEye = viewer.camera.positionWC.clone();
    let minActive = Infinity,
      maxActive = 0;
    const cpu = [],
      lightCpu = [],
      gpu = [],
      queries = [];
    if (ext) {
      gl.getParameter(ext.GPU_DISJOINT_EXT);
    }
    for (let i = 0; i < 24; ++i) {
      await next();
      const q = ext && gl.createQuery();
      if (q) {
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      }
      lightElapsed = 0;
      localLights.prepare = timedPrepare;
      try {
        const start = performance.now();
        viewer.render();
        cpu.push(performance.now() - start);
        lightCpu.push(lightElapsed);
      } finally {
        localLights.prepare = prepare;
      }
      if (q) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        queries.push(q);
      }
      const active = window.example.lights.activeLightCount;
      minActive = Math.min(minActive, active);
      maxActive = Math.max(maxActive, active);
    }
    if (queries.length) {
      gl.flush();
      const until = performance.now() + 2000;
      while (
        !gl.getQueryParameter(
          queries[queries.length - 1],
          gl.QUERY_RESULT_AVAILABLE,
        ) &&
        performance.now() < until
      ) {
        await next();
      }
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      for (const q of queries) {
        if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
          gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        }
        gl.deleteQuery(q);
      }
    }
    function median(a) {
      if (!a.length) {
        return null;
      }
      a.sort((x, y) => x - y);
      const mid = Math.floor(a.length / 2);
      return Number(
        ((a[mid] + a[Math.floor((a.length - 1) / 2)]) / 2).toFixed(2),
      );
    }
    const endEye = viewer.camera.positionWC;
    return {
      cpuMs: median(cpu),
      lightCpuMs: median(lightCpu),
      gpuMs: median(gpu),
      cpuSamples: cpu.length,
      gpuSamples: gpu.length,
      travelMetres: Math.hypot(
        endEye.x - startEye.x,
        endEye.y - startEye.y,
        endEye.z - startEye.z,
      ),
      minActive,
      maxActive,
    };
  });
}

test("城市街区的万灯登记、分块直接光照与远景自发光", async ({ page }, info) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(
    "/Specs/e2e/SceneGIS/fixtures/Rendering/city-lights/index.html",
  );
  async function ready() {
    await page.waitForFunction(
      () =>
        window.example?.state.ready || !document.getElementById("error").hidden,
    );
    await expect(page.locator("#error")).toBeHidden();
  }
  await ready();
  const device = await page.evaluate(async () => {
    const C = await import("/Build/CesiumUnminified/index.js");
    const { viewer, lights, state } = window.example;
    viewer.useDefaultRenderLoop = false;
    const names = new Map([
      [C.SceneGISPointLight, "point"],
      [C.SceneGISSpotLight, "spot"],
      [C.SceneGISRectAreaLight, "rect"],
      [C.SceneGISStripLight, "strip"],
    ]);
    const types = {};
    for (let i = 0; i < lights.length; ++i) {
      const type = names.get(lights.get(i).constructor);
      types[type] = (types[type] ?? 0) + 1;
    }
    const scene = viewer.scene,
      gl = scene.context._gl,
      debug = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      types,
      counts: state.counts,
      webgl2: scene.context.webgl2,
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
      renderer: debug
        ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      browser: navigator.userAgent,
    };
  });
  expect(device.webgl2).toBe(true);
  expect(device.types).toEqual({
    point: 4096,
    spot: 7168,
    rect: 2048,
    strip: 8,
  });
  expect(device.counts).toEqual({ road: 1024, decor: 10240, neon: 2056 });
  const report = { device };
  async function record(name) {
    report[name] = { ...(await frame(page)), ...(await timings(page)) };
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
  }
  await record("street");
  expect(report.street.registered).toBe(13320);
  expect(report.street.active).toBe(256);
  expect(report.street.eligible).toBeGreaterThan(256);
  expect(report.street.samplers).toBe(1);
  expect(report.street.deferredDraws).toBeGreaterThan(1);
  await page.locator("#cruise").click();
  report.cruise = { ...(await frame(page)), ...(await timings(page)) };
  expect(report.cruise.travelMetres).toBeGreaterThan(0.5);
  expect(report.cruise.minActive).toBeGreaterThan(0);
  expect(report.cruise.maxActive).toBeLessThanOrEqual(256);
  await page.locator('[data-view="junction"]').click();
  await expect(page.locator("#cruise")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await record("junction");
  expect(report.junction.active).toBe(256);
  expect(report.junction.overlap).toBeGreaterThan(1);

  const budget = page.locator("#budget");
  await page.locator("summary").click();
  await budget.selectOption("64");
  expect((await frame(page)).active).toBe(64);
  await budget.selectOption("0");
  expect(await frame(page)).toMatchObject({
    registered: 13320,
    active: 0,
    samplers: 0,
  });
  await pixels(page, true);
  await page.screenshot({ path: info.outputPath("junction-emissive.png") });
  report.junctionEmissive = await timings(page);
  const groups = ["road", "decor", "neon"];
  for (const group of groups) {
    await page.locator(`input[value="${group}"]`).uncheck();
  }
  await budget.selectOption("256");
  report.isolated = {};
  for (const group of groups) {
    const input = page.locator(`input[value="${group}"]`);
    await input.check();
    const stats = await frame(page);
    expect(stats.registered).toBe(13320);
    expect(stats.active).toBeGreaterThan(0);
    const delta = await pixels(page);
    expect(delta.brighter).toBeGreaterThan(500);
    report.isolated[group] = { ...stats, ...delta };
    await input.uncheck();
  }
  for (const group of groups) {
    await page.locator(`input[value="${group}"]`).check();
  }
  await page.locator("summary").click();
  await page.locator('[data-view="aerial"]').click();
  await record("aerial");
  expect(report.aerial).toMatchObject({
    registered: 13320,
    active: 0,
    samplers: 0,
  });
  report.aerialPixels = await pixels(page, true);
  expect(report.aerialPixels.warm).toBeGreaterThan(1000);
  await page.locator("summary").click();
  await budget.selectOption("0");
  expect((await pixels(page)).different).toBe(0);
  await page.locator("#distance").selectOption("Infinity");
  await budget.selectOption("1024");
  await record("unlimited-distance");
  expect(report["unlimited-distance"].active).toBe(1024);
  expect(report["unlimited-distance"].eligible).toBeGreaterThan(10000);
  expect(report["unlimited-distance"].samplers).toBe(1);

  await page.evaluate(() => {
    window.example.viewer.useDefaultRenderLoop = true;
  });
  const size = page.locator("#size");
  await size.selectOption("4");
  await ready();
  expect((await frame(page)).registered).toBe(840);
  await size.selectOption("16");
  await size.selectOption("8");
  await ready();
  expect((await frame(page)).registered).toBe(3336);
  await page.locator('[data-view="street"]').click();
  const released = await page.evaluate(() => {
    const { viewer, lights, destroy } = window.example;
    const scene = viewer.scene;
    const appearance = Array.from(
      { length: scene.primitives.length },
      (_, i) => scene.primitives.get(i).appearance,
    ).find((a) => a?.material?.type === "SceneGISCityNightAtlas");
    const atlas = appearance.material.uniforms.sheet;
    const table = lights._state.tiles.texture;
    const error = scene.context._gl.getError();
    destroy();
    destroy();
    return {
      viewer: viewer.isDestroyed(),
      lights: lights.isDestroyed(),
      atlas: atlas.isDestroyed(),
      table: table.isDestroyed(),
      error,
    };
  });
  expect(released).toEqual({
    viewer: true,
    lights: true,
    atlas: true,
    table: true,
    error: 0,
  });
  expect(errors).toEqual([]);
  await writeFile(
    info.outputPath("measurements.json"),
    JSON.stringify(report, null, 2),
  );
});
