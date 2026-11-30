import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Event from "../../../Core/Event.js";
import Matrix4 from "../../../Core/Matrix4.js";
import PerspectiveFrustum from "../../../Core/PerspectiveFrustum.js";
import ContextLimits from "../../../Renderer/ContextLimits.js";
import Camera from "../../../Scene/Camera.js";
import SceneMode from "../../../Scene/SceneMode.js";
import Passes from "./_SceneGISObserverPasses.js";

function finiteVector(value, name) {
  if (!value || ![value.x, value.y, value.z].every(Number.isFinite)) {
    throw new DeveloperError(`${name} must be a finite Cartesian3.`);
  }
  return Cartesian3.clone(value);
}

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new DeveloperError(`${name} must be finite and positive.`);
  }
  return value;
}

const MAX_CAPTURE_TAN = Math.tan((84 * Math.PI) / 180);
const RADIAL_LIMIT_UNBOUNDED = 1e12;

function validateDistortion(value) {
  if (value === undefined) {
    return { k1: 0, k2: 0 };
  }
  if (!value || typeof value !== "object") {
    throw new DeveloperError("distortion must be an object with finite k1/k2.");
  }
  const k1 = value.k1 ?? 0;
  const k2 = value.k2 ?? 0;
  if (!Number.isFinite(k1) || !Number.isFinite(k2)) {
    throw new DeveloperError("distortion k1 and k2 must be finite numbers.");
  }
  return { k1, k2 };
}

function computeRadialMonotonicLimitSq(k1, k2) {
  if (k1 === 0 && k2 === 0) {
    return RADIAL_LIMIT_UNBOUNDED;
  }
  // Smallest positive root of g'(r) = 1 + 3*k1*u + 5*k2*u^2 = 0.05 (u = r^2).
  const a = 5 * k2;
  const b = 3 * k1;
  const c = 0.95;
  if (Math.abs(a) < 1e-12) {
    return b < 0 ? -c / b : RADIAL_LIMIT_UNBOUNDED;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) {
    return a > 0 ? RADIAL_LIMIT_UNBOUNDED : 0;
  }
  const sd = Math.sqrt(disc);
  const r1 = (-b - sd) / (2 * a);
  const r2 = (-b + sd) / (2 * a);
  let minPos = RADIAL_LIMIT_UNBOUNDED;
  if (r1 > 0 && r1 < minPos) {
    minPos = r1;
  }
  if (r2 > 0 && r2 < minPos) {
    minPos = r2;
  }
  return minPos;
}

function invertRadialRadius(rd, k1, k2, limitSq) {
  if (rd < 1e-12 || (k1 === 0 && k2 === 0)) {
    return rd;
  }
  const maxRu = limitSq < RADIAL_LIMIT_UNBOUNDED ? Math.sqrt(limitSq) : 12;
  if (limitSq < RADIAL_LIMIT_UNBOUNDED) {
    const maxRd = maxRu * (1 + k1 * limitSq + k2 * limitSq * limitSq);
    if (rd >= maxRd * 0.995) {
      return maxRu;
    }
  }
  let ru = Math.min(rd, maxRu * 0.8);
  for (let i = 0; i < 14; i++) {
    const r2 = ru * ru;
    const fVal = ru * (1 + k1 * r2 + k2 * r2 * r2) - rd;
    if (Math.abs(fVal) < 1e-12) {
      break;
    }
    const dfVal = 1 + 3 * k1 * r2 + 5 * k2 * r2 * r2;
    if (dfVal <= 1e-6) {
      return maxRu;
    }
    let next = ru - fVal / dfVal;
    if (next < 0) {
      next = 0.5 * ru;
    } else if (next > maxRu) {
      next = 0.5 * (ru + maxRu);
    }
    ru = next;
  }
  return ru;
}

function applyFrustum(state) {
  const tx = Math.tan(state.horizontal / 2);
  const ty = Math.tan(state.vertical / 2);
  const k1 = state.distortion.x;
  const k2 = state.distortion.y;
  const limitSq = computeRadialMonotonicLimitSq(k1, k2);
  state.distortion.z = limitSq;
  state.nominalTanHalf.x = tx;
  state.nominalTanHalf.y = ty;

  let captureTx = tx;
  let captureTy = ty;
  if (k1 !== 0 || k2 !== 0) {
    const samples = [
      [tx, 0],
      [0, ty],
      [tx, ty],
      [tx, ty * 0.5],
      [tx * 0.5, ty],
    ];
    for (let i = 0; i < samples.length; i++) {
      const xd = samples[i][0];
      const yd = samples[i][1];
      const rd = Math.hypot(xd, yd);
      if (rd < 1e-12) {
        continue;
      }
      const ru = invertRadialRadius(rd, k1, k2, limitSq);
      const scale = ru / rd;
      captureTx = Math.max(captureTx, Math.abs(xd) * scale);
      captureTy = Math.max(captureTy, Math.abs(yd) * scale);
    }
    captureTx = Math.min(captureTx, MAX_CAPTURE_TAN);
    captureTy = Math.min(captureTy, MAX_CAPTURE_TAN);
  }

  state.captureTanHalf.x = captureTx;
  state.captureTanHalf.y = captureTy;
  state.captureHorizontal = 2 * Math.atan(captureTx);
  state.captureVertical = 2 * Math.atan(captureTy);

  const aspectRatio = captureTx / captureTy;
  state.camera.frustum = new PerspectiveFrustum({
    near: state.near,
    far: state.distance,
    aspectRatio,
    fov: aspectRatio >= 1 ? state.captureHorizontal : state.captureVertical,
  });
}

/** Shared observer state, uniforms and ownership. @private */
const ObserverState = {
  validateGaussianTargets(scene, targets) {
    return Passes.validateGaussianTargets(scene, targets);
  },
  create(options) {
    const scene = options.scene;
    if (
      !scene ||
      scene.isDestroyed() ||
      !options.world ||
      options.world !== scene.world ||
      scene.mode !== SceneMode.SCENE3D ||
      scene.useWebVR ||
      !scene.context.webgl2
    ) {
      throw new DeveloperError(
        "Observer requires its live SCENE3D Scene and exact World.",
      );
    }
    const resolution = options.resolution ?? 1024;
    if (
      !Number.isInteger(resolution) ||
      resolution < 16 ||
      resolution > ContextLimits.maximumTextureSize
    ) {
      throw new DeveloperError(
        "resolution must be an integer from 16 to maximumTextureSize.",
      );
    }
    const depthBias = options.depthBias ?? 0.1;
    if (!Number.isFinite(depthBias) || depthBias < 0) {
      throw new DeveloperError("depthBias must be finite and non-negative.");
    }
    const terrain = options.terrain ?? true;
    if (typeof terrain !== "boolean") {
      throw new DeveloperError("terrain must be boolean.");
    }
    if (typeof (options.showFrustum ?? false) !== "boolean") {
      throw new DeveloperError("showFrustum must be boolean.");
    }
    const state = {
      scene,
      world: options.world,
      camera: new Camera(scene),
      resolution,
      terrain,
      depthBias,
      sources: Passes.validateSources(scene, options.sources ?? []),
      commands: [],
      viewToObserver: new Matrix4(),
      inverseProjection: new Matrix4(),
      depthRange: new Cartesian2(),
      distortion: new Cartesian3(0, 0, RADIAL_LIMIT_UNBOUNDED),
      nominalTanHalf: new Cartesian2(1, 1),
      captureTanHalf: new Cartesian2(1, 1),
      captureHorizontal: undefined,
      captureVertical: undefined,
      analysisReady: false,
      status: "loading",
      error: undefined,
      errorEvent: new Event(),
      statistics: { drawCalls: 0, captureMilliseconds: 0 },
      terrainView: undefined,
      depth: undefined,
      sourceStates: new Map(),
      showFrustum: options.showFrustum ?? false,
      frustumGuide: undefined,
    };
    this.setView(state, options);
    return state;
  },
  setView(state, options) {
    const position = finiteVector(options.position, "position");
    const direction = finiteVector(options.direction, "direction");
    const up = finiteVector(options.up, "up");
    if (
      Cartesian3.magnitudeSquared(direction) === 0 ||
      Cartesian3.magnitudeSquared(up) === 0
    ) {
      throw new DeveloperError("direction and up must be nonzero.");
    }
    Cartesian3.normalize(direction, direction);
    Cartesian3.normalize(up, up);
    const right = Cartesian3.cross(direction, up, new Cartesian3());
    if (Cartesian3.magnitudeSquared(right) < 1e-12) {
      throw new DeveloperError("direction and up must not be parallel.");
    }
    Cartesian3.normalize(right, right);
    Cartesian3.cross(right, direction, up);
    const distance = positive(
      options.distance ?? state.distance ?? 1000,
      "distance",
    );
    const near = positive(options.near ?? state.near ?? 0.5, "near");
    const horizontal = positive(
      options.horizontalAngle ?? state.horizontal ?? Math.PI / 2,
      "horizontalAngle",
    );
    const vertical = positive(
      options.verticalAngle ?? state.vertical ?? Math.PI / 3,
      "verticalAngle",
    );
    if (near >= distance || horizontal >= Math.PI || vertical >= Math.PI) {
      throw new DeveloperError(
        "near must be below distance and angles below PI.",
      );
    }
    if (options.distortion !== undefined) {
      const dist = validateDistortion(options.distortion);
      state.distortion.x = dist.k1;
      state.distortion.y = dist.k2;
    }
    state.distance = distance;
    state.near = near;
    state.horizontal = horizontal;
    state.vertical = vertical;
    applyFrustum(state);
    state.camera.setView({
      destination: position,
      orientation: { direction, up },
    });
    state.depthRange.x = near;
    state.depthRange.y = distance;
    state.analysisReady = false;
    state.status = "loading";
    state.scene.requestRender();
  },
  setDistortion(state, value) {
    const dist = validateDistortion(value);
    state.distortion.x = dist.k1;
    state.distortion.y = dist.k2;
    applyFrustum(state);
    state.analysisReady = false;
    state.status = "loading";
    state.scene.requestRender();
  },
  uniforms(state) {
    const scene = state.scene;
    return {
      u_analysisReady: () => state.analysisReady,
      u_observerDepth: () =>
        state.depth?.texture ?? scene.context.defaultTexture,
      u_surfaceDepth: () => Passes.surfaceDepth(scene),
      u_viewToObserver: () => state.viewToObserver,
      u_inverseMainProjection: () => state.inverseProjection,
      u_observerProjection: () => state.camera.frustum.projectionMatrix,
      u_depthRange: () => state.depthRange,
      u_distance: () => state.distance,
      u_depthBias: () => state.depthBias,
      u_mainPerspective: () => state.perspective,
      u_mainJitter: () => {
        const temporal = scene._sceneGISTemporalAntialiasing?._state;
        return temporal?.active ? temporal.jitter : Cartesian2.ZERO;
      },
    };
  },
  destroy(stage) {
    const state = stage._observer;
    state.scene._sceneGISObservers.delete(stage);
    state.depth?.destroy();
    state.frustumGuide?.destroy();
    state.commands.length = 0;
    state.sourceStates.clear();
    state.gaussianCommands?.clear();
  },
};
export default ObserverState;
