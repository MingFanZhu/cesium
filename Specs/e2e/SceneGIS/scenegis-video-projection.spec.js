import { test, expect } from "@playwright/test";

async function open(page, world, sample = "blocks") {
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) =>
    route.abort(),
  );
  if (process.env.VIDEO_PROJECTION_RELEASE === "1") {
    await page.route("**/Build/CesiumUnminified/**", (route) =>
      route.continue({
        url: route.request().url().replace("/CesiumUnminified/", "/Cesium/"),
      }),
    );
  }
  await page.goto(
    `/Specs/e2e/SceneGIS/fixtures/视频投射.html?world=${world}&sample=${sample}`,
  );
  await page.waitForFunction(
    () => window.videoProjectionExample?.ready,
    undefined,
    { timeout: 45000 },
  );
  await ready(page);
  expect(errors).toEqual([]);
}

async function ready(page) {
  await page.waitForFunction(
    () => {
      const e = window.videoProjectionExample;
      if (e.errors.length) {
        throw new Error(e.errors.join("\n"));
      }
      return e.projection.projectionReady && e.projection.ready;
    },
    undefined,
    { timeout: 45000 },
  );
}

async function changedPixels(page) {
  return page.evaluate(() => {
    const e = window.videoProjectionExample,
      scene = e.viewer.scene;
    e.projection.enabled = false;
    e.viewer.render();
    const original = scene.context.readPixels();
    e.projection.enabled = true;
    e.viewer.render();
    const projected = scene.context.readPixels();
    let changed = 0;
    for (let i = 0; i < original.length; i += 4) {
      if (
        Math.abs(original[i] - projected[i]) +
          Math.abs(original[i + 1] - projected[i + 1]) +
          Math.abs(original[i + 2] - projected[i + 2]) >
        40
      ) {
        changed++;
      }
    }
    return {
      changed,
      drawCalls: e.projection.statistics.drawCalls,
      status: e.projection.status,
    };
  });
}

for (const world of ["planar", "globe"]) {
  test(`${world}: controls, media, independent observers and sunlight coexist`, async ({
    page,
  }) => {
    await open(page, world);
    const single = await changedPixels(page);
    expect(single.changed).toBeGreaterThan(5000);
    await page.locator("#viewshed").check();
    await page.waitForFunction(() => {
      const { viewshed } = window.videoProjectionExample;
      return viewshed?.analysisReady && viewshed.ready;
    });
    const pair = await page.evaluate(() => {
      const { viewer, projection, viewshed } = window.videoProjectionExample;
      const scene = viewer.scene;
      document.getElementById("video").pause();
      viewshed.enabled = false;
      viewer.render();
      const original = scene.context.readPixels();
      viewshed.enabled = true;
      viewer.render();
      const composite = scene.context.readPixels();
      let changed = 0;
      for (let i = 0; i < original.length; i += 4) {
        if (
          Math.abs(original[i] - composite[i]) +
            Math.abs(original[i + 1] - composite[i + 1]) >
          15
        ) {
          changed++;
        }
      }
      return {
        changed,
        captures: scene.frameState._sceneGISObservers.length,
        draws: projection.statistics.drawCalls + viewshed.statistics.drawCalls,
        depthBytes: projection._observer.depth.texture.sizeInBytes,
      };
    });
    expect(pair.changed).toBeGreaterThan(100);
    expect(pair.captures).toBe(1);
    expect(pair.draws).toBe(single.drawCalls);
    await page.locator("#second").check();
    await page.locator("#shadows").check();
    await page.waitForFunction(() => {
      const e = window.videoProjectionExample;
      return e.second?.projectionReady && e.viewshed?.analysisReady;
    });
    const isolation = await page.evaluate(() => {
      const e = window.videoProjectionExample,
        scene = e.viewer.scene;
      document.getElementById("video").pause();
      e.viewer.useDefaultRenderLoop = false;
      e.viewer.render();
      const observers = [e.projection, e.second, e.viewshed];
      const depths = observers.map((s) => s._observer.depth.texture);
      const sun = scene.shadowMap._shadowMapTexture;
      const upload = e.projection.statistics.videoUploads;
      const observerPosition = e.C.Cartesian3.clone(
        e.projection._observer.camera.positionWC,
      );
      scene.camera.moveRight(30);
      e.viewer.render();
      for (let i = 0; i < 5; i++) {
        e.viewer.render();
      }
      return {
        draws: observers.map((stage) => stage.statistics.drawCalls),
        depthBytes: Array.from(new Set(depths)).reduce(
          (sum, t) => sum + t.sizeInBytes,
          0,
        ),
        captures: scene.frameState._sceneGISObservers.length,
        sameCapture:
          depths[0] === depths[2] && e.viewshed.statistics.drawCalls === 0,
        separate: depths[0] !== depths[1] && depths.every((d) => d !== sun),
        sun: !!sun && scene.shadowMap.enabled,
        sharedVideo: e.projection.video === e.second.video,
        sharedMedia:
          e.projection._observer.media.texture ===
          e.second._observer.media.texture,
        uploads: e.projection.statistics.videoUploads - upload,
        unmoved: e.C.Cartesian3.equals(
          observerPosition,
          e.projection._observer.camera.positionWC,
        ),
        errors: e.errors,
      };
    });
    console.log(
      "OBSERVER_COST",
      JSON.stringify({
        world,
        single: single.drawCalls,
        pair: pair.draws,
        three: isolation.draws,
        depthBytes: isolation.depthBytes,
        overlayPixels: pair.changed,
      }),
    );
    expect(isolation).toEqual({
      draws: [single.drawCalls, expect.any(Number), 0],
      depthBytes: pair.depthBytes * 2,
      captures: 2,
      sameCapture: true,
      separate: true,
      sun: true,
      sharedVideo: true,
      sharedMedia: true,
      uploads: 0,
      unmoved: true,
      errors: [],
    });
    expect(isolation.draws[1]).toBeGreaterThan(0);
    await page.screenshot({
      path: `Build/Specs/e2e/video-projection/${world}-coexist.png`,
    });
    const lifecycle = await page.evaluate(() => {
      const e = window.videoProjectionExample;
      const depth = e.projection._observer.depth.texture;
      const texture = e.projection._observer.media.texture;
      const track = e.projection.video.srcObject.getVideoTracks()[0];
      e.viewer.scene.postProcessStages.remove(e.projection);
      const borrowedAlive = track.readyState === "live";
      e.viewer.render();
      const retained =
        !depth.isDestroyed() &&
        !texture.isDestroyed() &&
        e.second.projectionReady &&
        e.viewshed.analysisReady &&
        e.viewshed.statistics.drawCalls > 0;
      e.dispose();
      return {
        depth: depth.isDestroyed(),
        texture: texture.isDestroyed(),
        retained,
        borrowedAlive,
        stopped: track.readyState === "ended",
        viewer: e.viewer.isDestroyed(),
      };
    });
    expect(lifecycle).toEqual({
      depth: true,
      texture: true,
      retained: true,
      borrowedAlive: true,
      stopped: true,
      viewer: true,
    });
  });

  for (const sample of ["tiles", "mesh", "instances", "oblique"]) {
    test(`${world}: ${sample} streaming coverage and video display`, async ({
      page,
    }) => {
      await open(page, world, sample);
      const result = await changedPixels(page);
      expect(result.status).toBe("ready");
      expect(result.drawCalls).toBeGreaterThan(0);
      expect(result.changed).toBeGreaterThan(500);
      if (sample === "tiles") {
        await page.locator("#flatten").check();
        await ready(page);
        expect((await changedPixels(page)).changed).toBeGreaterThan(500);
      }
    });
  }
}

test("bounded 720p / 1080p single and dual projection submission costs", async ({
  page,
}) => {
  await open(page, "planar");
  const environment = await page.evaluate(() => {
    const gl = window.videoProjectionExample.viewer.scene.context._gl;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      browser: navigator.userAgent,
      renderer: debug
        ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER),
      gpuTimerAvailable: !!gl.getExtension("EXT_disjoint_timer_query_webgl2"),
    };
  });
  console.log("VIDEO_PROJECTION_ENVIRONMENT", JSON.stringify(environment));
  const results = [];
  for (const size of ["720", "1080"]) {
    await page.locator("#mediaSize").selectOption(size);
    await ready(page);
    for (const dual of size === "720" ? [null, false, true] : [false, true]) {
      await page.locator("#second").setChecked(dual ?? false);
      await page.locator("#enabled").setChecked(dual !== null);
      if (dual) {
        await page.waitForFunction(
          () => window.videoProjectionExample.second?.projectionReady,
        );
      }
      results.push(
        await page.evaluate(
          async ({ size, dual }) => {
            const e = window.videoProjectionExample,
              scene = e.viewer.scene;
            const active =
              dual === null
                ? []
                : [e.projection, ...(e.second ? [e.second] : [])];
            const before = active.map((p) => p.statistics.videoUploads);
            const gl = scene.context._gl;
            const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
            const queries = [];
            const capture = [],
              upload = [];
            await new Promise((resolve) => {
              let count = 0;
              const removeStart = scene.preRender.addEventListener(() => {
                if (timer) {
                  const query = gl.createQuery();
                  queries.push(query);
                  gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
                }
              });
              const remove = scene.postRender.addEventListener(() => {
                if (timer) {
                  gl.endQuery(timer.TIME_ELAPSED_EXT);
                }
                capture.push(
                  active.reduce(
                    (sum, p) => sum + p.statistics.captureMilliseconds,
                    0,
                  ),
                );
                upload.push(
                  active.reduce(
                    (sum, p) => sum + p.statistics.videoUploadMilliseconds,
                    0,
                  ),
                );
                if (++count === 30) {
                  removeStart();
                  remove();
                  resolve();
                }
              });
            });
            capture.sort((a, b) => a - b);
            upload.sort((a, b) => a - b);
            const gpu = [];
            for (const query of queries) {
              while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
                await new Promise(requestAnimationFrame);
              }
              gpu.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6);
              gl.deleteQuery(query);
            }
            const disjoint = timer && gl.getParameter(timer.GPU_DISJOINT_EXT);
            gpu.sort((a, b) => a - b);
            return {
              size,
              dual,
              renders: 30,
              uploads: active.map(
                (p, i) => p.statistics.videoUploads - before[i],
              ),
              depthDraws: active.map((p) => p.statistics.drawCalls),
              captureMedian: capture[15],
              captureP95: capture[28],
              lastUploadMedian: upload[15],
              wholeFrameGpuMedian: !disjoint ? gpu[15] : undefined,
              wholeFrameGpuP95: !disjoint ? gpu[28] : undefined,
              textureBytes: Array.from(
                new Set(active.map((p) => p._observer.media.texture)),
              ).reduce((sum, t) => sum + t.width * t.height * 4, 0),
            };
          },
          { size, dual },
        ),
      );
    }
  }
  for (const result of results) {
    if (result.dual !== null) {
      const total = result.uploads.reduce((sum, value) => sum + value, 0);
      expect(total).toBeGreaterThan(0);
      expect(total).toBeLessThanOrEqual(result.renders);
      if (result.dual) {
        expect(result.uploads.filter((n) => n > 0)).toHaveLength(1);
        const single = results.find(
          (row) => row.size === result.size && row.dual === false,
        );
        expect(result.textureBytes).toBe(single.textureBytes);
      }
    }
    expect(result.depthDraws.every((n) => n > 0)).toBe(true);
  }
  console.log("VIDEO_PROJECTION_COST", JSON.stringify(results));
});
