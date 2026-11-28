import * as C from "/Build/CesiumUnminified/index.js";
import { createAtlas } from "./atlas.js";
import { buildSector, environment, sectorBlocks } from "./district.js";

const V = C.Cartesian3;
const el = (id) => document.getElementById(id);
const kinds = ["road", "decor", "neon"];
const loading = el("loading");
const format = new Intl.NumberFormat("zh-CN");

function showError(error) {
  loading.hidden = true;
  el("error").hidden = false;
  el("error").textContent = error.message ?? String(error);
}

function start() {
  const viewer = new C.Viewer("map", {
    scene3DOnly: true,
    planarWorld: {
      crs: "LOCAL",
      extent: {
        minimumX: -2048,
        minimumY: -2048,
        maximumX: 2048,
        maximumY: 2048,
      },
      maximumLevel: 0,
    },
    skyBox: false,
    skyAtmosphere: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
  });
  const scene = viewer.scene;
  scene.camera.frustum.near = 0.2;
  viewer.planarWorld.show = false;
  viewer.clock.shouldAnimate = false;
  scene.environmentEffects.enabled = false;
  if (scene.sun) {
    scene.sun.show = false;
  }
  if (scene.moon) {
    scene.moon.show = false;
  }
  scene.fog.enabled = false;
  scene.backgroundColor = C.Color.fromCssColorString("#172539");
  scene.highDynamicRange = true;
  scene.postProcessStages.exposure = 1;
  scene.postProcessStages.fxaa.enabled = true;
  scene.light = new C.DirectionalLight({
    direction: new V(0.48, 0.3, -1),
    color: new C.Color(0.55, 0.69, 0.9),
    intensity: 0.22,
  });
  const atlas = createAtlas(scene.context);
  const appearance = new C.MaterialAppearance({
    material: atlas.material,
    translucent: false,
    faceForward: true,
    closed: true,
    materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED,
  });
  scene.primitives.add(environment(atlas.cells, appearance));
  const lights = new C.SceneGISLightCollection({
    scene,
    maximumLightsPerView: 256,
    maximumLightingDistance: 220,
  });
  const sectors = new Map();
  const enabled = { road: true, decor: true, neon: true };
  const counts = { road: 0, decor: 0, neon: 0 };
  const state = { ready: false, blocks: 16, view: "street", counts };
  const abort = new AbortController();
  const listen = (node, event, callback) =>
    node.addEventListener(event, callback, { signal: abort.signal });
  let generation = 0,
    disposed = false,
    cruiseStart = 0;

  function register(sector) {
    for (const kind of kinds) {
      for (const light of sector.lights[kind]) {
        light.show = enabled[kind];
        lights.add(light);
      }
      counts[kind] += sector.lights[kind].length;
    }
  }

  async function resize(blocks) {
    const version = ++generation;
    state.ready = false;
    state.blocks = blocks;
    const half = blocks / (sectorBlocks * 2);
    const pending = [];
    const keep = new Set();
    for (let gy = -half; gy < half; ++gy) {
      for (let gx = -half; gx < half; ++gx) {
        const key = `${gx},${gy}`;
        keep.add(key);
        if (!sectors.has(key)) {
          pending.push({ gx, gy, key });
        }
      }
    }
    if ([...sectors.keys()].some((key) => !keep.has(key))) {
      lights.removeAll();
      for (const kind of kinds) {
        counts[kind] = 0;
      }
      for (const [key, sector] of sectors) {
        if (keep.has(key)) {
          register(sector);
        } else {
          scene.primitives.remove(sector.primitive);
          sectors.delete(key);
        }
      }
    }
    pending.sort(
      (a, b) =>
        Math.hypot(a.gx + 0.5, a.gy + 0.5) - Math.hypot(b.gx + 0.5, b.gy + 0.5),
    );
    loading.hidden = false;
    let next = 0;
    while (next < pending.length) {
      loading.textContent = `正在生成街区 ${sectors.size} / ${keep.size}`;
      await new Promise(requestAnimationFrame);
      if (disposed || version !== generation) {
        return;
      }
      const begin = performance.now();
      do {
        const { gx, gy, key } = pending[next++];
        const sector = buildSector(gx, gy, atlas.cells, appearance);
        scene.primitives.add(sector.primitive);
        sectors.set(key, sector);
        register(sector);
      } while (next < pending.length && performance.now() - begin < 8);
    }
    const unsubscribe = scene.postRender.addEventListener(() => {
      unsubscribe();
      if (version !== generation || disposed) {
        return;
      }
      state.ready = true;
      loading.hidden = true;
      for (const kind of kinds) {
        el(kind).textContent = format.format(counts[kind]);
      }
    });
    scene.requestRender();
  }

  const destination = new V(),
    direction = new V(),
    rightAxis = new V(),
    up = new V();
  function cameraAt(eye, target) {
    V.fromArray(eye, 0, destination);
    V.fromArray(target, 0, direction);
    V.normalize(V.subtract(direction, destination, direction), direction);
    V.normalize(V.cross(direction, V.UNIT_Z, rightAxis), rightAxis);
    V.cross(rightAxis, direction, up);
    scene.camera.setView({ destination, orientation: { direction, up } });
    scene.requestRender();
  }

  const viewButtons = document.querySelectorAll("[data-view]");
  function markView(name) {
    state.view = name;
    for (const btn of viewButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.view === name));
    }
    el("cruise").setAttribute("aria-pressed", String(name === "cruise"));
  }
  function view(name) {
    markView(name);
    if (name === "street") {
      cameraAt([-5, -48, 3.8], [5, 3, -1.2]);
    }
    if (name === "junction") {
      cameraAt([-43, -50, 73], [5, 9, 0]);
    }
    if (name === "aerial") {
      const back = V.normalize(new V(-0.58, -0.81, 0.8), new V());
      const right = V.normalize(V.cross(V.UNIT_Z, back, new V()), new V());
      const up = V.cross(back, right, new V());
      const frustum = scene.camera.frustum;
      const tanY = Math.tan(frustum.fovy / 2),
        tanX = tanY * frustum.aspectRatio;
      const half = state.blocks * 32;
      let distance = 0;
      for (const x of [-half, half]) {
        for (const y of [-half, half]) {
          for (const z of [-32, 38]) {
            const corner = new V(x, y, z);
            distance = Math.max(
              distance,
              V.dot(corner, back) +
                Math.max(
                  Math.abs(V.dot(corner, right)) / tanX,
                  Math.abs(V.dot(corner, up)) / tanY,
                ),
            );
          }
        }
      }
      const eye = V.multiplyByScalar(back, distance * 1.11, new V());
      cameraAt([eye.x, eye.y, eye.z + 32], [0, 0, 32]);
    }
    if (name === "cruise") {
      cruiseStart = performance.now();
    }
  }
  scene.preUpdate.addEventListener(() => {
    if (state.view !== "cruise") {
      return;
    }
    const radius = 8,
      straight = 112,
      leg = straight + (Math.PI * radius) / 2;
    const travel = (performance.now() - cruiseStart) * 0.006 + 60;
    const t = travel % leg,
      turn = ((Math.floor(travel / leg) % 4) * Math.PI) / 2;
    const a = Math.min(0, (t - straight) / radius - Math.PI / 2);
    const x = t < straight ? -56 + t : 56 + radius * Math.cos(a);
    const y = t < straight ? -64 : -56 + radius * Math.sin(a);
    const heading = turn + (t < straight ? 0 : a + Math.PI / 2);
    const cx = x * Math.cos(turn) - y * Math.sin(turn),
      cy = x * Math.sin(turn) + y * Math.cos(turn);
    cameraAt(
      [cx, cy, 2.7],
      [cx + 25 * Math.cos(heading), cy + 25 * Math.sin(heading), 0.35],
    );
  });
  for (const btn of viewButtons) {
    listen(btn, "click", () => view(btn.dataset.view));
  }
  listen(el("cruise"), "click", () =>
    state.view === "cruise" ? markView("free") : view("cruise"),
  );
  for (const event of ["pointerdown", "wheel"]) {
    listen(scene.canvas, event, () => markView("free"));
  }
  listen(el("size"), "change", (e) => {
    resize(Number(e.target.value)).catch(showError);
    if (state.view === "aerial") {
      view("aerial");
    }
  });
  listen(el("budget"), "change", (e) => {
    lights.maximumLightsPerView = Number(e.target.value);
    scene.requestRender();
  });
  listen(el("distance"), "change", (e) => {
    lights.maximumLightingDistance = Number(e.target.value);
    scene.requestRender();
  });
  for (const box of document.querySelectorAll("fieldset input")) {
    listen(box, "change", () => {
      const kind = box.value;
      enabled[kind] = box.checked;
      for (const sector of sectors.values()) {
        for (const light of sector.lights[kind]) {
          light.show = box.checked;
        }
      }
      scene.requestRender();
    });
  }

  function diagnostics() {
    const active = lights.activeLightCount;
    return {
      registered: lights.length,
      active,
      eligible: lights._state?.selection.candidates ?? 0,
      overlap: active ? lights._state.tiles.maximumTileCount : 0,
      samplers: scene.frameState._sceneGISLocalLightTextureCount ?? 0,
    };
  }
  const previous = {};
  scene.postRender.addEventListener(() => {
    const stats = diagnostics();
    for (const key of ["registered", "active", "eligible", "overlap"]) {
      const value =
        key === "eligible" && lights.maximumLightsPerView === 0
          ? undefined
          : stats[key];
      if (previous[key] !== value) {
        el(key).textContent = value === undefined ? "—" : format.format(value);
        previous[key] = value;
      }
    }
  });
  scene.renderError.addEventListener((_scene, error) => showError(error));
  function destroy() {
    if (disposed) {
      return;
    }
    disposed = true;
    ++generation;
    abort.abort();
    sectors.clear();
    atlas.material.destroy();
    viewer.destroy();
  }
  listen(window, "pagehide", (event) => {
    if (!event.persisted) {
      destroy();
    }
  });
  window.example = { viewer, lights, state, diagnostics, destroy };
  view("street");
  resize(state.blocks).catch(showError);
}

try {
  start();
} catch (error) {
  showError(error);
}
