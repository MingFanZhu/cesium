import DeveloperError from "../../../../Core/DeveloperError.js";
import Matrix4 from "../../../../Core/Matrix4.js";
import SceneMode from "../../../../Scene/SceneMode.js";
import Depth from "./_SceneGISObserverDepth.js";
import FrustumGuide from "./_SceneGISObserverFrustum.js";
import ObserverView from "./_SceneGISObserverView.js";
import ObserverSelection from "./_SceneGISObserverSelection.js";

function capture(state, observerFrame, selection) {
  const complete = selection.collect(state, observerFrame);
  if (!state.depth) {
    Depth.setTarget(state, new Depth(state.scene));
  }
  state.depth.capture(observerFrame, state.resolution);
  state.statistics.drawCalls = state.depth.drawCount;

  return complete;
}

function matches(a, b) {
  if (
    !a.shareDepth ||
    a.world !== b.world ||
    a.resolution !== b.resolution ||
    a.terrain !== b.terrain ||
    a.sources.length !== b.sources.length ||
    a.near !== b.near ||
    a.distance !== b.distance ||
    !Matrix4.equals(a.camera.viewMatrix, b.camera.viewMatrix) ||
    !Matrix4.equals(
      a.camera.frustum.projectionMatrix,
      b.camera.frustum.projectionMatrix,
    )
  ) {
    return false;
  }
  for (let i = 0; i < a.sources.length; i++) {
    if (a.sources[i] !== b.sources[i]) {
      return false;
    }
  }
  return true;
}

function joinCapture(regular, state) {
  if (!state.shareDepth) {
    return false;
  }
  for (const primary of regular) {
    if (matches(primary, state)) {
      (primary.followers ??= []).push(state);
      return true;
    }
  }
  return false;
}

function publish(state, error) {
  const changed = error && state.error?.message !== error.message;
  state.error = error;
  state.status = error ? "error" : state.analysisReady ? "ready" : "loading";
  if (changed) {
    state.errorEvent.raiseEvent(error);
  }
}

function distribute(primary) {
  const followers = primary.followers;
  if (!followers?.length) {
    return;
  }
  for (const state of followers) {
    if (!primary.error) {
      Depth.setTarget(state, primary.depth);
    }
    state.analysisReady = primary.analysisReady;
    Matrix4.clone(primary.viewToObserver, state.viewToObserver);
    Matrix4.clone(primary.inverseProjection, state.inverseProjection);
    state.perspective = primary.perspective;
    publish(state, primary.error);
  }
}

/** Runs the registered stages in collection order. @private */
const ObserverScheduler = {
  prepare(scene) {
    const frame = scene.frameState;
    const active = (frame._sceneGISObservers ??= []);
    active.length = 0;
    frame._sceneGISObserverTerrainTiles?.clear();
    if (frame._sceneGISObserverEarly) {
      frame._sceneGISObserverEarly.length = 0;
      frame._sceneGISObserverRegular.length = 0;
    }
    if (
      !scene._sceneGISObservers?.size ||
      !frame.passes.render ||
      frame.passes.pick ||
      frame.passes.depth
    ) {
      return;
    }

    let targetCounts;

    const early = (frame._sceneGISObserverEarly ??= []);
    const regular = (frame._sceneGISObserverRegular ??= []);

    for (let index = 0; index < scene.postProcessStages.length; index++) {
      const stage = scene.postProcessStages.get(index);
      if (!scene._sceneGISObservers.has(stage)) {
        continue;
      }
      const state = stage._observer;
      if (!stage.enabled && !state.showFrustum) {
        continue;
      }
      if (
        state.world !== scene.world ||
        scene.mode !== SceneMode.SCENE3D ||
        scene.useWebVR
      ) {
        throw new DeveloperError(
          "Observer requires its original World in SCENE3D.",
        );
      }
      if (state.showFrustum) {
        if (!state.frustumGuide?.matches(state)) {
          state.frustumGuide?.destroy();
          state.frustumGuide = new FrustumGuide(state);
        }
        state.frustumGuide.update(state, frame);
      }
      if (!stage.enabled) {
        continue;
      }
      ObserverSelection.validateSources(scene, state.sources);
      if (state.gaussianTargets?.length) {
        targetCounts ??= new Map();
        ObserverSelection.validateGaussianTargets(scene, state.gaussianTargets);
        for (const target of state.gaussianTargets) {
          const count = (targetCounts.get(target) ?? 0) + 1;
          if (count > 4) {
            throw new DeveloperError(
              "A Gaussian target supports at most four active video projectors.",
            );
          }
          targetCounts.set(target, count);
        }
        state.media.setActive(true);
        state.media.update(scene.context);
      }
      state.analysisReady = false;
      state.status = "loading";
      state.commands.length = 0;
      state.statistics.drawCalls = 0;
      state.statistics.captureMilliseconds = 0;
      if (state.followers) {
        state.followers.length = 0;
      }
      if (!state.gaussianTargets?.length && joinCapture(regular, state)) {
        continue;
      }
      // A previously shared target may only be written by one new group.
      if (state.depth?.references > 1) {
        for (const writer of regular) {
          if (writer.depth === state.depth) {
            Depth.setTarget(state, undefined);
            break;
          }
        }
      }
      ObserverView.prepare(state);
      active.push(state);

      (state.gaussianTargets?.length ? early : regular).push(state);
    }
  },

  execute(scene, gaussian = false) {
    const frame = scene.frameState;
    if (!frame.passes.render || frame.passes.pick || frame.passes.depth) {
      return;
    }

    const batch = gaussian
      ? frame._sceneGISObserverEarly
      : frame._sceneGISObserverRegular;
    if (!frame._sceneGISObservers?.length || !batch.length) {
      return;
    }
    const selection = (frame._sceneGISObserverSelection ??=
      new ObserverSelection());
    let inverse;
    try {
      selection.index(batch, frame.commandList);
      for (const state of batch) {
        const start = performance.now();
        try {
          const complete = ObserverView.run(state, capture, selection);
          state.analysisReady = complete;
          publish(state, undefined);
          if (!complete) {
            frame.afterRender.push(() => !scene.isDestroyed());
          }
        } catch (error) {
          state.analysisReady = false;
          publish(state, error);
          if (error instanceof DeveloperError) {
            throw error;
          }
        } finally {
          Matrix4.multiply(
            state.camera.viewMatrix,
            scene.camera.inverseViewMatrix,
            state.viewToObserver,
          );

          if (!inverse) {
            inverse = Matrix4.inverse(
              scene.camera.frustum.projectionMatrix,
              state.inverseProjection,
            );
          } else {
            Matrix4.clone(inverse, state.inverseProjection);
          }
          state.perspective =
            "infiniteProjectionMatrix" in scene.camera.frustum;
          state.statistics.captureMilliseconds = performance.now() - start;
          distribute(state);
        }
      }
    } finally {
      selection.clear();
      for (const state of batch) {
        if (state.followers) {
          state.followers.length = 0;
        }
      }
    }
  },
};
export default ObserverScheduler;
