import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import CesiumMath from "../../../Core/Math.js";
import CameraEventType from "../../../Scene/CameraEventType.js";
import SceneGISPlanarCamera from "./_SceneGISPlanarCamera.js";

const INERTIA_MAXIMUM_CLICK_TIME = 0.4;
const INERTIA_MINIMUM_MOVEMENT = 0.5;
const scratchCameraPose = {
  position: new Cartesian3(),
  direction: new Cartesian3(),
  up: new Cartesian3(),
  right: new Cartesian3(),
};

function create() {
  return {
    type: undefined,
    running: false,
    pressTime: undefined,
    delta: new Cartesian2(),
    pointer: new Cartesian2(),
    zoomAnchorValid: false,
    movement: {
      startPosition: new Cartesian2(),
      endPosition: new Cartesian2(),
    },
    pose: {
      position: new Cartesian3(),
      direction: new Cartesian3(),
      up: new Cartesian3(),
      right: new Cartesian3(),
    },
  };
}

function validateInertia(name, value) {
  if (!Number.isFinite(value) || value < 0.0 || value >= 1.0) {
    throw new DeveloperError(`${name} must be a finite number in [0.0, 1.0).`);
  }
}

function getInertiaCoefficient(controller, type) {
  if (type === CameraEventType.MIDDLE_DRAG) {
    return controller._inertiaSpin;
  }
  return type === CameraEventType.LEFT_DRAG
    ? controller._inertiaTranslate
    : controller._inertiaZoom;
}

function recordInertia(controller, type, movement) {
  const inertia = controller._inertia;
  inertia.type = type;
  inertia.running = false;
  inertia.pressTime = controller._aggregator.getButtonPressTime(type);
  Cartesian2.subtract(
    movement.endPosition,
    movement.startPosition,
    inertia.delta,
  );
  Cartesian2.clone(movement.endPosition, inertia.movement.endPosition);
}

function getInertiaMovement(controller) {
  const inertia = controller._inertia;
  const type = inertia.type;
  const aggregator = controller._aggregator;
  if (!defined(type) || aggregator.isButtonDown(type)) {
    return undefined;
  }
  const pressTime = inertia.pressTime;
  const releaseTime = aggregator.getButtonReleaseTime(type);
  const coefficient = getInertiaCoefficient(controller, type);
  const clickTime = (releaseTime - pressTime) / 1000.0;
  const elapsed = (Date.now() - releaseTime) / 1000.0;
  if (
    coefficient === 0.0 ||
    !(clickTime >= 0.0 && clickTime < INERTIA_MAXIMUM_CLICK_TIME) ||
    !(elapsed >= 0.0)
  ) {
    inertia.type = undefined;
    return undefined;
  }
  // Match ScreenSpaceCameraController's release-time exponential decay.
  const scale = 0.5 * Math.exp(-(1.0 - coefficient) * 25.0 * elapsed);
  if (Cartesian2.magnitude(inertia.delta) * scale < INERTIA_MINIMUM_MOVEMENT) {
    inertia.type = undefined;
    return undefined;
  }
  const movement = inertia.movement;
  Cartesian2.clone(movement.endPosition, movement.startPosition);
  Cartesian2.multiplyByScalar(inertia.delta, scale, movement.endPosition);
  Cartesian2.add(
    movement.startPosition,
    movement.endPosition,
    movement.endPosition,
  );
  inertia.running = true;
  return movement;
}

function cancelInterruptedInertia(controller, scene) {
  const inertia = controller._inertia;
  if (!defined(inertia.type)) {
    return;
  }
  const aggregator = controller._aggregator;
  const pose = SceneGISPlanarCamera.getWorldPose(
    scene.camera,
    scratchCameraPose,
  );
  const previous = inertia.pose;
  const changedPress =
    aggregator.getButtonPressTime(inertia.type) !== inertia.pressTime;
  const newPress =
    changedPress ||
    (aggregator.anyButtonDown && !aggregator.isButtonDown(inertia.type));
  // Camera's world-coordinate getters can normalize its axes between updates.
  const changedPose =
    !Cartesian3.equals(pose.position, previous.position) ||
    !Cartesian3.equalsEpsilon(
      pose.direction,
      previous.direction,
      CesiumMath.EPSILON12,
    ) ||
    !Cartesian3.equalsEpsilon(pose.up, previous.up, CesiumMath.EPSILON12);
  if (newPress || changedPose) {
    const type = inertia.type;
    inertia.type = undefined;
    inertia.running = false;
    if (
      changedPose ||
      !aggregator.isButtonDown(CameraEventType.LEFT_DRAG) ||
      (changedPress && type === CameraEventType.LEFT_DRAG)
    ) {
      controller._panActive = false;
    }
    if (
      changedPose ||
      !aggregator.isButtonDown(CameraEventType.MIDDLE_DRAG) ||
      (changedPress && type === CameraEventType.MIDDLE_DRAG)
    ) {
      controller._rotateActive = false;
    }
  }
}

/** @private */
const SceneGISPlanarCameraInertia = {
  create,
  validate: validateInertia,
  record: recordInertia,
  getMovement: getInertiaMovement,
  cancelInterrupted: cancelInterruptedInertia,
};
export default SceneGISPlanarCameraInertia;
