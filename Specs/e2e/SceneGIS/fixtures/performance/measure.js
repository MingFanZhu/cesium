import * as C from "/Build/CesiumUnminified/index.js";

function distribution(values) {
  if (!values.length) {
    return null;
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const percentile = (p) =>
    Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return {
    count: values.length,
    median: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: percentile(1),
  };
}

// Forward calls to the real WebGL2 context through Cesium's test injection point.
// Track explicit deletes without retaining objects or modifying WebGL prototypes.
function observe(canvas, options, counters) {
  const gl = canvas.getContext("webgl2", options);
  const completion = gl.getExtension(
    "KHR_parallel_shader_compile",
  )?.COMPLETION_STATUS_KHR;
  const methods = new Map();
  const active = new WeakSet();
  return new Proxy(gl, {
    get(target, name) {
      if (methods.has(name)) {
        return methods.get(name);
      }
      const value = target[name];
      if (typeof value !== "function") {
        return value;
      }
      const call = value.bind(target);
      const resource =
        /^(create|delete)(Buffer|Texture|Framebuffer|Renderbuffer|VertexArray|Program|Sync)$/.exec(
          name === "fenceSync" ? "createSync" : name,
        );
      let fn = call;
      if (resource) {
        const [, operation, type] = resource;
        counters.live[type] ??= 0;
        if (operation === "create") {
          fn = (...args) => {
            const handle = call(...args);
            if (handle) {
              active.add(handle);
              counters.live[type]++;
              counters.created++;
            }
            return handle;
          };
        } else {
          fn = (handle) => {
            if (active.delete(handle)) {
              counters.live[type]--;
              counters.deleted++;
            }
            call(handle);
          };
        }
      } else if (name === "getProgramParameter" && completion !== undefined) {
        fn = (program, parameter) => {
          const result = call(program, parameter);
          if (parameter === completion && !result) {
            counters.linking = true;
          }
          return result;
        };
      } else if (/^draw(Arrays|Elements|RangeElements)/.test(name)) {
        fn = (...args) => {
          counters.draws++;
          return call(...args);
        };
      }
      methods.set(name, fn);
      return fn;
    },
  });
}

export function setup(world) {
  const stats = { draws: 0, created: 0, deleted: 0, live: {} };
  const half = 20037508.342789244;
  const planar = world === "planar";
  const viewer = new C.Viewer("map", {
    ...(planar
      ? {
          planarWorld: {
            crs: "EPSG:3857",
            maximumLevel: 18,
            extent: {
              minimumX: -half,
              maximumX: half,
              minimumY: -half,
              maximumY: half,
            },
          },
        }
      : { baseLayer: false }),
    scene3DOnly: true,
    skyBox: false,
    skyAtmosphere: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    homeButton: false,
    infoBox: false,
    selectionIndicator: false,
    baseLayerPicker: false,
    geocoder: false,
    sceneModePicker: false,
    projectionPicker: false,
    navigationHelpButton: false,
    useDefaultRenderLoop: false,
    contextOptions: {
      getWebGLStub: (canvas, options) => observe(canvas, options, stats),
    },
  });
  const { scene, clock } = viewer;
  scene.rethrowRenderErrors = true;
  scene.msaaSamples = 1;
  scene.fog.enabled = false;
  scene.postProcessStages.fxaa.enabled = false;
  if (!planar) {
    scene.globe.showGroundAtmosphere = false;
  }
  viewer.resize();
  const gl = scene.context._gl;
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const time = C.JulianDate.fromIso8601("2026-06-21T10:00:00Z");
  const report = {
    world,
    renderer: debug
      ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER),
    size: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    timer: !!ext,
    phases: {},
  };
  let frame = -1;
  function render(advanceSeconds = 1 / 60) {
    frame += Math.round(advanceSeconds * 60);
    clock.currentTime = C.JulianDate.addSeconds(
      time,
      frame / 60,
      new C.JulianDate(),
    );
    stats.linking = false;
    viewer.render();
  }
  async function until(ready) {
    const start = performance.now();
    let count = 0;
    while (!ready()) {
      if (performance.now() - start > 45000) {
        throw new Error("Scene did not become ready");
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
      render();
      count++;
    }
    return { frames: count, ms: Math.round(performance.now() - start) };
  }
  async function sample(label, count, before = () => {}, ready) {
    const started = performance.now();
    let readyMs;
    let fence;
    let linkingFrames = 0;
    let renderedWhileLinking = 0;
    const cpu = [],
      gpu = [],
      interval = [],
      draws = [],
      pending = [];
    const created = stats.created,
      deleted = stats.deleted;
    let previous;
    try {
      for (let i = 0; i < count || (ready && readyMs === undefined); i++) {
        if (ready && performance.now() - started > 45000) {
          throw new Error(`Scene did not become ready in ${label}`);
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const now = performance.now();
        if (i > 0) {
          interval.push(now - previous);
        }
        previous = now;
        if (ext) {
          const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
          while (
            pending.length &&
            (disjoint ||
              gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE))
          ) {
            const q = pending.shift();
            if (!disjoint) {
              gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
            }
            gl.deleteQuery(q);
          }
        }
        const query =
          ext &&
          pending.length < 4 &&
          !gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)
            ? gl.createQuery()
            : null;
        if (query) {
          gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        }
        const startDraws = stats.draws;
        const start = performance.now();
        try {
          before(i);
          render();
        } finally {
          cpu.push(performance.now() - start);
          if (query) {
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            pending.push(query);
          }
        }
        draws.push(stats.draws - startDraws);
        if (ready && readyMs === undefined) {
          if (stats.linking) {
            linkingFrames++;
            if (stats.draws > startDraws) {
              renderedWhileLinking++;
            }
          } else if (ready()) {
            if (!fence) {
              fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
            } else {
              const status = gl.clientWaitSync(fence, 0, 0);
              if (status === gl.WAIT_FAILED) {
                throw new Error("Failed to observe startup frame");
              }
              if (status !== gl.TIMEOUT_EXPIRED) {
                readyMs = Math.round(performance.now() - started);
              }
            }
          }
        }
      }
    } finally {
      if (fence) {
        gl.deleteSync(fence);
      }
      for (const q of pending) {
        gl.deleteQuery(q);
      }
    }
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) {
      throw new Error(`WebGL error in ${label}`);
    }
    report.phases[label] = {
      readyMs,
      linkingFrames: ready ? linkingFrames : undefined,
      renderedWhileLinking: ready ? renderedWhileLinking : undefined,
      elapsedMs: Math.round(performance.now() - started),
      cpuMs: distribution(cpu),
      gpuMs: distribution(gpu),
      intervalMs: distribution(interval),
      over33: interval.filter((v) => v > 33.33).length,
      over50: interval.filter((v) => v > 50).length,
      draws: distribution(draws),
      created: stats.created - created,
      deleted: stats.deleted - deleted,
      live: { ...stats.live },
    };
  }
  function close() {
    viewer.destroy();
    report.afterDestroy = { ...stats.live };
    if (
      !viewer.isDestroyed() ||
      gl.isContextLost() ||
      gl.getError() !== gl.NO_ERROR
    ) {
      throw new Error("Invalid teardown");
    }
  }
  return { scene, viewer, render, stats, report, sample, until, close };
}
