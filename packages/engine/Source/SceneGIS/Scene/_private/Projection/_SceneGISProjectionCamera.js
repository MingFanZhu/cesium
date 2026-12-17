import Cartesian3 from "../../../../Core/Cartesian3.js";
import DeveloperError from "../../../../Core/DeveloperError.js";
import PerspectiveFrustum from "../../../../Core/PerspectiveFrustum.js";
import ObserverCamera from "../Observer/_SceneGISObserverCamera.js";

function flightDuration(options) {
  const duration = options.duration ?? 1.2;
  if (!Number.isFinite(duration) || duration < 0) {
    throw new DeveloperError("duration must be a finite non-negative number.");
  }
  return duration;
}

function moveCamera(scene, pose, duration, options) {
  const destination = Cartesian3.clone(pose.position);
  const orientation = {
    direction: Cartesian3.clone(pose.direction),
    up: Cartesian3.clone(pose.up),
  };
  if (duration === 0) {
    scene.camera.setView({ destination, orientation });
    scene.requestRender();
    options.complete?.();
    return;
  }
  scene.camera.flyTo({
    destination,
    orientation,
    duration,
    complete: options.complete,
    cancel: options.cancel,
    easingFunction: options.easingFunction,
  });
}

/** Display camera navigation, independent of capture. @private */
const ProjectionCamera = {
  validate(value) {
    if (value === undefined) {
      return undefined;
    }
    if (!value || typeof value !== "object") {
      throw new DeveloperError("viewCamera must be an object or undefined.");
    }
    const { position, direction, up } = ObserverCamera.pose(
      value,
      "viewCamera.",
    );
    let fov;
    if (value.fov !== undefined) {
      if (
        !Number.isFinite(value.fov) ||
        value.fov <= 0 ||
        value.fov >= Math.PI
      ) {
        throw new DeveloperError("viewCamera.fov must be in (0, PI).");
      }
      fov = value.fov;
    }
    return { position, direction, up, fov };
  },
  flyTo(state, options) {
    const duration = flightDuration(options);
    const scene = state.scene;
    const camera = scene.camera;
    const vc = state.viewCamera;

    if (state.savedCameraState === undefined) {
      state.savedCameraState = {
        position: Cartesian3.clone(camera.positionWC),
        direction: Cartesian3.clone(camera.directionWC),
        up: Cartesian3.clone(camera.upWC),
        fov:
          camera.frustum instanceof PerspectiveFrustum
            ? camera.frustum.fov
            : undefined,
      };
    }

    if (camera.frustum instanceof PerspectiveFrustum) {
      if (vc) {
        if (vc.fov !== undefined) {
          camera.frustum.fov = vc.fov;
        }
      } else {
        const aspect = camera.frustum.aspectRatio ?? 1;
        camera.frustum.fov = aspect >= 1 ? state.horizontal : state.vertical;
      }
    }

    moveCamera(
      scene,
      vc ?? {
        position: state.camera.positionWC,
        direction: state.camera.directionWC,
        up: state.camera.upWC,
      },
      duration,
      options,
    );
  },
  restoreView(state, options) {
    const duration = flightDuration(options);
    const restorePose = options.restorePose ?? true;
    const restoreFov = options.restoreFov ?? true;
    const saved = state.savedCameraState;
    if (!saved) {
      return false;
    }
    state.savedCameraState = undefined;

    const scene = state.scene;
    const camera = scene.camera;
    if (
      restoreFov &&
      saved.fov !== undefined &&
      camera.frustum instanceof PerspectiveFrustum
    ) {
      camera.frustum.fov = saved.fov;
    }

    if (!restorePose) {
      scene.requestRender();
      options.complete?.();
      return true;
    }

    moveCamera(scene, saved, duration, options);
    return true;
  },
};
export default ProjectionCamera;
