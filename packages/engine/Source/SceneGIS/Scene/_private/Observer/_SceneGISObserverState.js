import Cartesian2 from "../../../../Core/Cartesian2.js";
import Cartesian3 from "../../../../Core/Cartesian3.js";
import DeveloperError from "../../../../Core/DeveloperError.js";
import Event from "../../../../Core/Event.js";
import Matrix4 from "../../../../Core/Matrix4.js";
import ContextLimits from "../../../../Renderer/ContextLimits.js";
import Camera from "../../../../Scene/Camera.js";
import SceneMode from "../../../../Scene/SceneMode.js";
import ObserverSelection from "./_SceneGISObserverSelection.js";
import Depth from "./_SceneGISObserverDepth.js";
import ObserverCamera from "./_SceneGISObserverCamera.js";

function surfaceDepth(scene) {
  const temporal = scene._sceneGISTemporalAntialiasing?._state;
  return (
    (temporal?.active && temporal.deferredCaptured
      ? temporal.depth.getColorTexture()
      : scene._sceneGISDeferred?.opaqueDepthTexture) ??
    scene.context.defaultTexture
  );
}

/** Shared observer state, uniforms and ownership. @private */
const ObserverState = {
  validateGaussianTargets(scene, targets) {
    return ObserverSelection.gaussianTargets(scene, targets);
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
    const sources = ObserverSelection.sources(scene, options.sources ?? []);
    const state = {
      scene,
      world: options.world,
      camera: new Camera(scene),
      resolution,
      terrain,
      depthBias,
      sources,
      shareDepth: ObserverSelection.canShareDepth(sources),
      primitiveSources: ObserverSelection.primitives(sources),
      commands: [],
      viewToObserver: new Matrix4(),
      inverseProjection: new Matrix4(),
      depthRange: new Cartesian2(),
      distortion: new Cartesian3(),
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
    ObserverCamera.setView(state, options);
    return state;
  },
  uniforms(state) {
    const scene = state.scene;
    return {
      u_analysisReady: () => state.analysisReady,
      u_observerDepth: () =>
        state.depth?.texture ?? scene.context.defaultTexture,
      u_surfaceDepth: () => surfaceDepth(scene),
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
    Depth.setTarget(state, undefined);
    state.frustumGuide?.destroy();
    state.commands.length = 0;
    state.sourceStates.clear();
    state.gaussianCommands?.clear();
  },
};
export default ObserverState;
