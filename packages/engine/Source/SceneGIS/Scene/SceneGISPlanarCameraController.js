import Cartesian2 from "../../Core/Cartesian2.js";
import Cartesian3 from "../../Core/Cartesian3.js";
import defined from "../../Core/defined.js";
import DeveloperError from "../../Core/DeveloperError.js";
import Frozen from "../../Core/Frozen.js";
import CesiumMath from "../../Core/Math.js";
import CameraEventAggregator from "../../Scene/CameraEventAggregator.js";
import CameraEventType from "../../Scene/CameraEventType.js";
import SceneMode from "../../Scene/SceneMode.js";
import SceneGISPlanarWorld from "./SceneGISPlanarWorld.js";
import SceneGISPlanarCamera from "./_private/_SceneGISPlanarCamera.js";
import Inertia from "./_private/_SceneGISPlanarCameraInertia.js";
import Anchor from "./_private/_SceneGISPlanarNavigationAnchor.js";

const MINIMUM_PITCH = -CesiumMath.PI_OVER_TWO;
const MAXIMUM_PITCH = -CesiumMath.toRadians(5.0);
const MINIMUM_UNDERGROUND_PITCH = -MAXIMUM_PITCH;
const MAXIMUM_UNDERGROUND_PITCH = -MINIMUM_PITCH;
const PITCH_ROUND_TRIP_TOLERANCE = CesiumMath.EPSILON10;
const ROTATE_RATE = Math.PI;
const MAXIMUM_WHEEL_RATIO = 0.1;
const WHEEL_ZOOM_RATE = 5.0;
const DEFAULT_MINIMUM_TERRAIN_CLEARANCE = 1.0;
const TANGENT_RELEASE_PITCH_EPSILON = CesiumMath.EPSILON6;

const scratchRay = { origin: new Cartesian3(), direction: new Cartesian3() };
const scratchPoint = new Cartesian3();
const scratchPoint2 = new Cartesian3();
const scratchPosition = new Cartesian3();
const scratchDirection = new Cartesian3();
const scratchUp = new Cartesian3();
const scratchRight = new Cartesian3();
const scratchCameraPose = {
  position: new Cartesian3(),
  direction: new Cartesian3(),
  up: new Cartesian3(),
  right: new Cartesian3(),
};
const scratchOrientation = {};
const scratchFrustumInfo = {};
const scratchHome = {
  info: {},
  target: new Cartesian3(),
  position: new Cartesian3(),
};

function validateBoolean(name, value) {
  if (typeof value !== "boolean") {
    throw new DeveloperError(`${name} must be a boolean.`);
  }
}

function validateNavigationMode(value) {
  if (value !== "surface" && value !== "underground") {
    throw new DeveloperError(
      'navigationMode must be either "surface" or "underground".',
    );
  }
}

function validateMinimumTerrainClearance(value) {
  if (!Number.isFinite(value) || value <= 0.0) {
    throw new DeveloperError(
      "minimumTerrainClearance must be a finite number greater than 0.0.",
    );
  }
}

function isWorldAlive(world) {
  return !world.isDestroyed();
}

function translateCamera(camera, translation) {
  const pose = SceneGISPlanarCamera.getWorldPose(camera, scratchCameraPose);
  Cartesian3.add(pose.position, translation, scratchPosition);
  SceneGISPlanarCamera.setWorldPose(
    camera,
    scratchPosition,
    pose.direction,
    pose.up,
  );
}

function applyTerrainClearance(controller, scene) {
  if (controller._navigationMode === "underground") {
    return undefined;
  }

  const worldPose = SceneGISPlanarCamera.getWorldPose(
    scene.camera,
    scratchCameraPose,
  );
  if (!Anchor.isFiniteCartesian3(worldPose.position)) {
    throw new DeveloperError(
      "The planar camera position must be finite for terrain clearance.",
    );
  }

  const surfaceHeight = Anchor.getCameraSurfaceHeight(
    controller,
    worldPose.position,
  );
  const minimumZ = surfaceHeight + controller._minimumTerrainClearance;
  const deltaZ = minimumZ - worldPose.position.z;
  if (!Number.isFinite(minimumZ) || !Number.isFinite(deltaZ)) {
    throw new DeveloperError(
      "The planar terrain clearance position is not representable.",
    );
  }
  if (deltaZ <= 0.0) {
    return surfaceHeight;
  }

  scratchPoint2.x = 0.0;
  scratchPoint2.y = 0.0;
  scratchPoint2.z = deltaZ;
  translateCamera(scene.camera, scratchPoint2);
  return surfaceHeight;
}

function getRotationDistance(scene, pivot, windowAnchor, position) {
  const camera = scene.camera;
  if (
    SceneGISPlanarCamera.getFrustumInfo(camera.frustum, scratchFrustumInfo)
      .perspective
  ) {
    Cartesian3.subtract(position, pivot, scratchPoint);
    return Math.hypot(scratchPoint.x, scratchPoint.y, scratchPoint.z);
  }
  const ray = SceneGISPlanarCamera.getWindowRay(
    camera,
    scene.canvas,
    windowAnchor,
    scratchRay,
  );
  return (pivot.z - ray.origin.z) / ray.direction.z;
}

function positionForWindowAnchor(
  scene,
  point,
  windowPosition,
  direction,
  up,
  right,
  distance,
  result,
) {
  const info = SceneGISPlanarCamera.getFrustumInfo(
    scene.camera.frustum,
    scratchFrustumInfo,
  );
  const width = scene.canvas.clientWidth;
  const height = scene.canvas.clientHeight;
  const u = windowPosition.x / width;
  const v = 1.0 - windowPosition.y / height;
  const x = info.perspective
    ? info.leftSlope * (1.0 - u) + info.rightSlope * u
    : info.left + info.horizontalSpan * u;
  const y = info.perspective
    ? info.bottomSlope * (1.0 - v) + info.topSlope * v
    : info.bottom + info.verticalSpan * v;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new DeveloperError("The window anchor is not representable.");
  }

  if (info.perspective) {
    Cartesian3.clone(direction, scratchPoint2);
    Cartesian3.multiplyByScalar(right, x, scratchPoint);
    Cartesian3.add(scratchPoint2, scratchPoint, scratchPoint2);
    Cartesian3.multiplyByScalar(up, y, scratchPoint);
    Cartesian3.add(scratchPoint2, scratchPoint, scratchPoint2);
    SceneGISPlanarCamera.robustNormalize(scratchPoint2, scratchPoint2);
    Cartesian3.multiplyByScalar(scratchPoint2, distance, scratchPoint2);
    return Cartesian3.subtract(point, scratchPoint2, result);
  }

  Cartesian3.multiplyByScalar(right, x, scratchPoint2);
  Cartesian3.multiplyByScalar(up, y, scratchPoint);
  Cartesian3.add(scratchPoint2, scratchPoint, scratchPoint2);
  Cartesian3.multiplyByScalar(direction, distance, scratchPoint);
  Cartesian3.add(scratchPoint2, scratchPoint, scratchPoint2);
  return Cartesian3.subtract(point, scratchPoint2, result);
}

function normalizeUndergroundTangent(controller, scene) {
  if (
    controller._navigationMode !== "underground" ||
    !controller._rotateActive
  ) {
    return;
  }
  const worldPose = SceneGISPlanarCamera.getWorldPose(
    scene.camera,
    scratchCameraPose,
  );
  const tangentTolerance = Math.max(
    CesiumMath.EPSILON8,
    Math.abs(controller._rotateDistance) * CesiumMath.EPSILON8,
  );
  if (
    Math.abs(worldPose.position.z - controller._rotatePivot.z) >
    tangentTolerance
  ) {
    return;
  }

  let side = Math.sign(controller._pitch);
  if (side === 0) {
    side = controller._rotatePitchDirection || 1.0;
  }
  const normalizedPitch = CesiumMath.clamp(
    controller._pitch + side * TANGENT_RELEASE_PITCH_EPSILON,
    MINIMUM_PITCH,
    MAXIMUM_UNDERGROUND_PITCH,
  );
  SceneGISPlanarCamera.getAxes(
    controller._heading,
    normalizedPitch,
    scratchDirection,
    scratchUp,
    scratchRight,
    controller._roll,
  );
  positionForWindowAnchor(
    scene,
    controller._rotatePivot,
    controller._rotateWindowAnchor,
    scratchDirection,
    scratchUp,
    scratchRight,
    controller._rotateDistance,
    scratchPosition,
  );
  if (!Anchor.isFiniteCartesian3(scratchPosition)) {
    return;
  }
  SceneGISPlanarCamera.setWorldPose(
    scene.camera,
    scratchPosition,
    scratchDirection,
    scratchUp,
  );
  controller._pitch = normalizedPitch;
}

/**
 * 用于 {@link SceneGISPlanarWorld} 的确定性鼠标相机控制器。调用方在注册前必须禁用旧控制器，并在销毁 Widget 前移除此控制器。
 *
 * @alias SceneGISPlanarCameraController
 * @constructor
 * @implements Controller
 *
 * @param {object} options 包含以下属性的对象：
 * @param {SceneGISPlanarWorld} options.world 要导航的存活平面世界。
 * @param {"surface"|"underground"} [options.navigationMode="surface"] 感知地表侧别的导航模式。
 * @param {number} [options.minimumTerrainClearance=1.0] 地表模式下保持在驻留地形上方的最小竖直距离，单位为米。
 *
 * @exception {DeveloperError} 缺少 <code>options.world</code>，或其类型错误或已销毁。
 * @exception {DeveloperError} <code>options.navigationMode</code> 不是 <code>"surface"</code> 或 <code>"underground"</code>。
 * @exception {DeveloperError} <code>options.minimumTerrainClearance</code> 非有限值或不大于零。
 *
 * @example
 * widget.scene.screenSpaceCameraController.enableInputs = false;
 * const controller = new Cesium.SceneGISPlanarCameraController({
 *   world: widget.scene.world,
 * });
 * widget.addController(controller);
 * // Before widget.destroy():
 * widget.removeController(controller);
 */
function SceneGISPlanarCameraController(options) {
  options = options ?? Frozen.EMPTY_OBJECT;
  if (
    !(options.world instanceof SceneGISPlanarWorld) ||
    !isWorldAlive(options.world)
  ) {
    throw new DeveloperError(
      "options.world must be a live SceneGISPlanarWorld.",
    );
  }
  const navigationMode = options.navigationMode ?? "surface";
  validateNavigationMode(navigationMode);
  const minimumTerrainClearance =
    options.minimumTerrainClearance ?? DEFAULT_MINIMUM_TERRAIN_CLEARANCE;
  validateMinimumTerrainClearance(minimumTerrainClearance);

  this._world = options.world;
  this._navigationMode = navigationMode;
  this._minimumTerrainClearance = minimumTerrainClearance;
  this._enabled = true;
  this._enablePan = true;
  this._enableRotate = true;
  this._enableZoom = true;
  this._inertiaSpin = 0.9;
  this._inertiaTranslate = 0.9;
  this._inertiaZoom = 0.8;
  this._inertia = Inertia.create();
  this._homePadding = 1.05;
  this._element = undefined;
  this._aggregator = undefined;
  this._scene = undefined;
  this._panActive = false;
  this._rotateActive = false;
  this._panAnchor = new Cartesian3();
  this._rotatePivot = new Cartesian3();
  this._rotateWindowAnchor = new Cartesian2();
  this._rotateDistance = 0.0;
  this._rotateHasSurfaceAnchor = false;
  this._rotatePitchDirection = 0.0;
  this._zoomAnchor = new Cartesian3();
  this._centerSample = Anchor.createCenterSample();
  this._dragTarget = new Cartesian3();
  this._dragSurfaceHeight = undefined;
  this._target = new Cartesian3();
  this._surfaceHeight = undefined;
  this._heading = 0.0;
  this._pitch = MINIMUM_PITCH;
  this._roll = 0.0;
  this._minimumRange = undefined;
  this._quarantinedLeft = false;
  this._quarantinedMiddle = false;
  this._quarantinedLeftPressTime = undefined;
  this._quarantinedMiddlePressTime = undefined;
  this._flightSuspensionCount = 0;
  this._trackingSuspensionCount = 0;
}

Object.defineProperties(SceneGISPlanarCameraController.prototype, {
  /**
   * 获取此控制器导航的平面世界。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {SceneGISPlanarWorld}
   * @readonly
   */
  world: {
    get: function () {
      return this._world;
    },
  },
  /**
   * 获取或设置感知地表侧别的导航模式。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {"surface"|"underground"}
   * @default "surface"
   * @exception {DeveloperError} 赋值不是 <code>"surface"</code> 或 <code>"underground"</code>。
   */
  navigationMode: {
    get: function () {
      return this._navigationMode;
    },
    set: function (value) {
      validateNavigationMode(value);
      if (value === this._navigationMode) {
        return;
      }
      this._navigationMode = value;
      this._clearInputState();
    },
  },
  /**
   * 获取或设置地表模式下与驻留地形保持的最小竖直距离。赋值不立即移动 Camera，新值在下一控制器更新时应用。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {number}
   * @default 1.0
   * @exception {DeveloperError} 赋值非有限值或不大于零。
   */
  minimumTerrainClearance: {
    get: function () {
      return this._minimumTerrainClearance;
    },
    set: function (value) {
      validateMinimumTerrainClearance(value);
      if (value === this._minimumTerrainClearance) {
        return;
      }
      this._minimumTerrainClearance = value;
    },
  },
  /**
   * 获取或设置是否启用控制器。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {boolean}
   * @exception {DeveloperError} 赋值不是布尔值。
   */
  enabled: {
    get: function () {
      return this._enabled;
    },
    set: function (value) {
      validateBoolean("enabled", value);
      const changed = value !== this._enabled;
      this._enabled = value;
      if (changed) {
        this._clearInputState();
      }
    },
  },
  /**
   * 获取或设置是否启用左键拖动平移。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {boolean}
   * @exception {DeveloperError} 赋值不是布尔值。
   */
  enablePan: {
    get: function () {
      return this._enablePan;
    },
    set: function (value) {
      validateBoolean("enablePan", value);
      const changed = value !== this._enablePan;
      this._enablePan = value;
      if (changed) {
        this._panActive = false;
        this._cancelEvent(CameraEventType.LEFT_DRAG);
      }
    },
  },
  /**
   * 获取或设置是否启用中键拖动旋转。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {boolean}
   * @exception {DeveloperError} 赋值不是布尔值。
   */
  enableRotate: {
    get: function () {
      return this._enableRotate;
    },
    set: function (value) {
      validateBoolean("enableRotate", value);
      const changed = value !== this._enableRotate;
      this._enableRotate = value;
      if (changed) {
        this._rotateActive = false;
        this._cancelEvent(CameraEventType.MIDDLE_DRAG);
      }
    },
  },
  /**
   * 获取或设置是否启用滚轮缩放。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {boolean}
   * @exception {DeveloperError} 赋值不是布尔值。
   */
  enableZoom: {
    get: function () {
      return this._enableZoom;
    },
    set: function (value) {
      validateBoolean("enableZoom", value);
      const changed = value !== this._enableZoom;
      this._enableZoom = value;
      if (changed) {
        this._cancelEvent(CameraEventType.WHEEL);
      }
    },
  },
  /**
   * 获取或设置 {@link SceneGISPlanarCameraController#viewHome} 使用的乘法边距。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {number}
   * @default 1.05
   * @exception {DeveloperError} 赋值非有限值或小于 1.0。
   */
  homePadding: {
    get: function () {
      return this._homePadding;
    },
    set: function (value) {
      if (!Number.isFinite(value) || value < 1.0) {
        throw new DeveloperError(
          "homePadding must be a finite number greater than or equal to 1.0.",
        );
      }
      this._homePadding = value;
    },
  },
  /**
   * 获取或设置旋转惯性系数，0 禁用惯性。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {number}
   * @default 0.9
   * @exception {DeveloperError} 赋值非有限值或不在 [0.0,1.0) 内。
   */
  inertiaSpin: {
    get: function () {
      return this._inertiaSpin;
    },
    set: function (value) {
      Inertia.validate("inertiaSpin", value);
      this._inertiaSpin = value;
      if (value === 0.0 && this._inertia.type === CameraEventType.MIDDLE_DRAG) {
        this._inertia.type = undefined;
      }
    },
  },
  /**
   * 获取或设置平移惯性系数，0 禁用惯性。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {number}
   * @default 0.9
   * @exception {DeveloperError} 赋值非有限值或不在 [0.0,1.0) 内。
   */
  inertiaTranslate: {
    get: function () {
      return this._inertiaTranslate;
    },
    set: function (value) {
      Inertia.validate("inertiaTranslate", value);
      this._inertiaTranslate = value;
      if (value === 0.0 && this._inertia.type === CameraEventType.LEFT_DRAG) {
        this._inertia.type = undefined;
      }
    },
  },
  /**
   * 获取或设置滚轮缩放惯性系数，0 禁用惯性。
   *
   * @memberof SceneGISPlanarCameraController.prototype
   * @type {number}
   * @default 0.8
   * @exception {DeveloperError} 赋值非有限值或不在 [0.0,1.0) 内。
   */
  inertiaZoom: {
    get: function () {
      return this._inertiaZoom;
    },
    set: function (value) {
      Inertia.validate("inertiaZoom", value);
      this._inertiaZoom = value;
      if (value === 0.0 && this._inertia.type === CameraEventType.WHEEL) {
        this._inertia.type = undefined;
      }
    },
  },
});

SceneGISPlanarCameraController.prototype._cancelEvent = function (type) {
  if (this._inertia.type === type) {
    this._inertia.type = undefined;
  }
  if (!defined(this._aggregator)) {
    return;
  }
  const key = `${type}`;
  this._aggregator._update[key] = true;
  if (type === CameraEventType.LEFT_DRAG) {
    if (
      !this._quarantinedLeft &&
      this._aggregator.isButtonDown(CameraEventType.LEFT_DRAG)
    ) {
      this._quarantinedLeft = true;
      this._quarantinedLeftPressTime = this._aggregator.getButtonPressTime(
        CameraEventType.LEFT_DRAG,
      );
    }
  } else if (type === CameraEventType.MIDDLE_DRAG) {
    if (
      !this._quarantinedMiddle &&
      this._aggregator.isButtonDown(CameraEventType.MIDDLE_DRAG)
    ) {
      this._quarantinedMiddle = true;
      this._quarantinedMiddlePressTime = this._aggregator.getButtonPressTime(
        CameraEventType.MIDDLE_DRAG,
      );
    }
  }
};

SceneGISPlanarCameraController.prototype._clearInputState = function () {
  this._inertia.type = undefined;
  this._panActive = false;
  this._rotateActive = false;
  this._rotatePitchDirection = 0.0;
  this._dragSurfaceHeight = undefined;
  if (defined(this._aggregator)) {
    this._cancelEvent(CameraEventType.LEFT_DRAG);
    this._cancelEvent(CameraEventType.MIDDLE_DRAG);
    this._cancelEvent(CameraEventType.WHEEL);
    this._aggregator.reset();
  }
};

SceneGISPlanarCameraController.prototype._discardQuarantinedInput =
  function () {
    const aggregator = this._aggregator;
    if (this._quarantinedLeft) {
      if (
        !aggregator.isButtonDown(CameraEventType.LEFT_DRAG) ||
        aggregator.getButtonPressTime(CameraEventType.LEFT_DRAG) !==
          this._quarantinedLeftPressTime
      ) {
        this._quarantinedLeft = false;
        this._quarantinedLeftPressTime = undefined;
      } else {
        aggregator._update[`${CameraEventType.LEFT_DRAG}`] = true;
      }
    }
    if (this._quarantinedMiddle) {
      if (
        !aggregator.isButtonDown(CameraEventType.MIDDLE_DRAG) ||
        aggregator.getButtonPressTime(CameraEventType.MIDDLE_DRAG) !==
          this._quarantinedMiddlePressTime
      ) {
        this._quarantinedMiddle = false;
        this._quarantinedMiddlePressTime = undefined;
      } else {
        aggregator._update[`${CameraEventType.MIDDLE_DRAG}`] = true;
      }
    }
  };

SceneGISPlanarCameraController.prototype._validateScene = function (scene) {
  if (!defined(scene) || (scene.isDestroyed && scene.isDestroyed())) {
    throw new DeveloperError("scene must be a live Scene.");
  }
  if (!isWorldAlive(this._world) || scene.world !== this._world) {
    throw new DeveloperError(
      "scene.world must be the controller's live planar world.",
    );
  }
  if (scene.mode !== SceneMode.SCENE3D) {
    throw new DeveloperError("Planar navigation requires SceneMode.SCENE3D.");
  }
  SceneGISPlanarCamera.getFrustumInfo(scene.camera.frustum, scratchFrustumInfo);
  if (scene.screenSpaceCameraController.enableInputs !== false) {
    throw new DeveloperError(
      "Disable scene.screenSpaceCameraController.enableInputs before planar navigation.",
    );
  }
  if (defined(this._scene) && this._scene !== scene) {
    throw new DeveloperError(
      "A connected planar controller cannot navigate another Scene.",
    );
  }
};

/**
 * 将控制器连接到鼠标输入元素。
 *
 * @param {HTMLElement} element 包含 Scene 的元素。
 * @exception {DeveloperError} 缺少 <code>element</code>，或此实例已连接。
 */
SceneGISPlanarCameraController.prototype.connectedCallback = function (
  element,
) {
  if (!defined(element)) {
    throw new DeveloperError("element is required.");
  }
  if (defined(this._aggregator)) {
    throw new DeveloperError(
      "A SceneGISPlanarCameraController instance must not be registered twice.",
    );
  }
  this._element = element;
  this._aggregator = new CameraEventAggregator(element);
  this._quarantinedLeft = false;
  this._quarantinedMiddle = false;
  this._quarantinedLeftPressTime = undefined;
  this._quarantinedMiddlePressTime = undefined;
};

/**
 * 断开控制器并销毁输入聚合器。
 *
 * @param {HTMLElement} element 包含 Scene 的元素。
 */
SceneGISPlanarCameraController.prototype.disconnectedCallback = function (
  element,
) {
  if (defined(this._aggregator) && !this._aggregator.isDestroyed()) {
    this._aggregator.destroy();
  }
  this._aggregator = undefined;
  this._element = undefined;
  this._scene = undefined;
  this._quarantinedLeft = false;
  this._quarantinedMiddle = false;
  this._quarantinedLeftPressTime = undefined;
  this._quarantinedMiddlePressTime = undefined;
  this._clearInputState();
};

SceneGISPlanarCameraController.prototype._syncRig = function (
  scene,
  allowHome,
  clearanceSurfaceHeight,
  clampTarget = true,
) {
  const camera = scene.camera;
  const worldPose = SceneGISPlanarCamera.getWorldPose(
    camera,
    scratchCameraPose,
  );
  const surfaceHeight =
    clearanceSurfaceHeight ??
    Anchor.getCameraSurfaceHeight(this, worldPose.position);
  const target = Anchor.getUnboundedCenterTarget(
    this,
    scene,
    surfaceHeight,
    this._centerSample,
  );
  const pose = SceneGISPlanarCamera.getHeadingPitchFromPose(
    worldPose,
    scratchOrientation,
  );
  const locallyAbove = worldPose.position.z > surfaceHeight;
  const above = defined(target) && worldPose.position.z > target.z;
  const below = defined(target) && worldPose.position.z < target.z;
  const negativePitch =
    pose.pitch >= MINIMUM_PITCH - PITCH_ROUND_TRIP_TOLERANCE &&
    pose.pitch <= MAXIMUM_PITCH + PITCH_ROUND_TRIP_TOLERANCE;
  const valid =
    defined(target) &&
    pose.valid &&
    (this._navigationMode === "surface"
      ? locallyAbove && above && negativePitch
      : (above && pose.pitch < 0.0) || (below && pose.pitch > 0.0));
  if (!valid) {
    if (!allowHome || this._navigationMode === "underground") {
      return false;
    }
    this.viewHome(scene);
    return this._syncRig(scene, false, undefined, clampTarget);
  }
  if (clampTarget) {
    const moved = this._applyTargetClamp(scene, target);
    if (moved) {
      SceneGISPlanarCamera.getWorldPose(camera, worldPose);
      SceneGISPlanarCamera.getHeadingPitchFromPose(worldPose, pose);
    }
  } else {
    Cartesian3.clone(target, this._target);
  }
  this._surfaceHeight = surfaceHeight;
  const synchronizedBelow = worldPose.position.z < this._target.z;
  const synchronizedMinimumPitch =
    this._navigationMode === "underground" || !synchronizedBelow
      ? MINIMUM_PITCH
      : MINIMUM_UNDERGROUND_PITCH;
  const synchronizedMaximumPitch =
    this._navigationMode === "underground" || synchronizedBelow
      ? MAXIMUM_UNDERGROUND_PITCH
      : MAXIMUM_PITCH;
  this._heading = CesiumMath.zeroToTwoPi(pose.heading);
  this._roll = pose.roll;
  this._pitch = CesiumMath.clamp(
    pose.pitch,
    synchronizedMinimumPitch,
    synchronizedMaximumPitch,
  );
  return true;
};

/**
 * 验证已注册 Scene，并同步初始平面相机架。
 *
 * @param {Scene} scene 宿主 Scene。
 * @param {JulianDate} time 当前模拟时间。
 * @exception {DeveloperError} 控制器未连接、Scene/World/模式/视锥无效，或旧输入控制器仍启用。
 */
SceneGISPlanarCameraController.prototype.firstUpdate = function (scene, time) {
  if (!defined(this._aggregator)) {
    throw new DeveloperError(
      "The planar controller must be connected before its first update.",
    );
  }
  this._validateScene(scene);
  this._scene = scene;
  if (isInputSuspended(this, scene)) {
    this._clearInputState();
    return;
  }
  const clearanceSurfaceHeight = applyTerrainClearance(this, scene);
  if (scene.canvas.clientWidth !== 0 && scene.canvas.clientHeight !== 0) {
    this._syncRig(scene, true, clearanceSurfaceHeight);
  }
  this._clearInputState();
};

SceneGISPlanarCameraController.prototype._applyTargetClamp = function (
  scene,
  target,
  height,
) {
  if (!defined(target)) {
    target = Anchor.getCenterPlaneTarget(scene, height, scratchPoint);
  }
  if (!target) {
    return;
  }
  const extent = this._world.coordinateSystem.extent;
  this._target.x = CesiumMath.clamp(target.x, extent.minimumX, extent.maximumX);
  this._target.y = CesiumMath.clamp(target.y, extent.minimumY, extent.maximumY);
  this._target.z = target.z;
  const clamped = this._target;
  if (!Cartesian3.equals(clamped, target)) {
    Cartesian3.subtract(clamped, target, scratchPoint2);
    translateCamera(scene.camera, scratchPoint2);
    return true;
  }
  return false;
};

SceneGISPlanarCameraController.prototype._pan = function (scene, movement) {
  if (!this._panActive) {
    const start = this._aggregator.getStartMousePosition(
      CameraEventType.LEFT_DRAG,
    );
    const anchor = Anchor.resolve(this, scene, start, this._panAnchor);
    if (!anchor) {
      return;
    }
    this._panActive = true;
    Cartesian3.clone(this._target, this._dragTarget);
    this._dragSurfaceHeight = this._surfaceHeight;
  }
  const ray = SceneGISPlanarCamera.getWindowRay(
    scene.camera,
    scene.canvas,
    movement.endPosition,
    scratchRay,
  );
  const current =
    ray &&
    Anchor.intersectHorizontalPlane(ray, this._panAnchor.z, scratchPoint);
  if (!current) {
    return;
  }
  Cartesian3.subtract(this._panAnchor, current, scratchPoint2);
  translateCamera(scene.camera, scratchPoint2);
  this._applyTargetClamp(scene, undefined, this._dragTarget.z);
  Cartesian3.clone(this._target, this._dragTarget);
};

SceneGISPlanarCameraController.prototype._rotate = function (scene, movement) {
  const camera = scene.camera;
  const starting = !this._rotateActive;
  if (starting) {
    const start = this._aggregator.getStartMousePosition(
      CameraEventType.MIDDLE_DRAG,
    );
    const pivot = Anchor.resolve(this, scene, start, this._rotatePivot);
    this._rotateHasSurfaceAnchor = defined(pivot);
    if (!pivot) {
      // Middle-drag synchronization defers clamping until the pointer is picked.
      if (this._navigationMode === "surface") {
        this._applyTargetClamp(scene, undefined, this._target.z);
      }
      Cartesian3.clone(this._target, this._rotatePivot);
      Anchor.getCenter(scene, this._rotateWindowAnchor);
    } else {
      Cartesian2.clone(start, this._rotateWindowAnchor);
    }
    Cartesian3.clone(this._target, this._dragTarget);
    this._dragSurfaceHeight = this._surfaceHeight;
    this._rotatePitchDirection = 0.0;
  }
  const dx =
    (movement.endPosition.x - movement.startPosition.x) /
    scene.canvas.clientWidth;
  const dy =
    (movement.endPosition.y - movement.startPosition.y) /
    scene.canvas.clientHeight;
  const worldPose = SceneGISPlanarCamera.getWorldPose(
    camera,
    scratchCameraPose,
  );
  if (starting) {
    const distance = getRotationDistance(
      scene,
      this._rotatePivot,
      this._rotateWindowAnchor,
      worldPose.position,
    );
    if (!Number.isFinite(distance) || distance < 0.0) {
      return;
    }
    this._rotateDistance = distance;
    this._rotateActive = true;
  }
  const belowPivot = worldPose.position.z < this._rotatePivot.z;
  const allowsCrossing = this._navigationMode === "underground";
  if (
    (!allowsCrossing && worldPose.position.z === this._rotatePivot.z) ||
    (belowPivot && !allowsCrossing)
  ) {
    return;
  }
  const minimumPitch = MINIMUM_PITCH;
  const maximumPitch = allowsCrossing
    ? MAXIMUM_UNDERGROUND_PITCH
    : MAXIMUM_PITCH;
  const pitchDelta = -dy * ROTATE_RATE;
  if (pitchDelta !== 0.0) {
    this._rotatePitchDirection = Math.sign(pitchDelta);
  }
  this._heading = CesiumMath.zeroToTwoPi(this._heading + dx * ROTATE_RATE);
  this._pitch = CesiumMath.clamp(
    this._pitch + pitchDelta,
    minimumPitch,
    maximumPitch,
  );
  // Unroll only as the orbit moves, including inertia. Keep zero-delta presses
  // unchanged and use the same angular travel as heading/pitch navigation.
  const roll =
    Math.sign(this._roll) *
    Math.max(0.0, Math.abs(this._roll) - Math.hypot(dx, dy) * ROTATE_RATE);
  SceneGISPlanarCamera.getAxes(
    this._heading,
    this._pitch,
    scratchDirection,
    scratchUp,
    scratchRight,
    roll,
  );
  // Clearance corrections must not grow the held orbit radius.
  positionForWindowAnchor(
    scene,
    this._rotatePivot,
    this._rotateWindowAnchor,
    scratchDirection,
    scratchUp,
    scratchRight,
    this._rotateDistance,
    scratchPosition,
  );
  const remainsOnPivotSide =
    allowsCrossing ||
    (belowPivot
      ? scratchPosition.z < this._rotatePivot.z
      : scratchPosition.z > this._rotatePivot.z);
  if (!Anchor.isFiniteCartesian3(scratchPosition) || !remainsOnPivotSide) {
    return;
  }
  SceneGISPlanarCamera.setWorldPose(
    camera,
    scratchPosition,
    scratchDirection,
    scratchUp,
  );
  this._roll = roll;
  if (!allowsCrossing) {
    if (this._rotateHasSurfaceAnchor) {
      // A valid pointer pivot owns the orbit, even when the center ray leaves
      // the extent. Translating the camera here would move that pivot on screen.
      Anchor.getCenterPlaneTarget(scene, this._dragTarget.z, this._target);
    } else {
      this._applyTargetClamp(scene, undefined, this._dragTarget.z);
    }
    Cartesian3.clone(this._target, this._dragTarget);
  }
};

SceneGISPlanarCameraController.prototype._computeHomeState = function (scene) {
  return SceneGISPlanarCamera.computeHomeState(
    scene.camera,
    scene.canvas,
    this._world.coordinateSystem.extent,
    this._homePadding,
    scratchHome,
  );
};

SceneGISPlanarCameraController.prototype._updateMinimumRange = function (
  scene,
  info,
) {
  const extent = this._world.coordinateSystem.extent;
  const maxCoordinate = Math.max(
    Math.abs(extent.minimumX),
    Math.abs(extent.maximumX),
    Math.abs(extent.minimumY),
    Math.abs(extent.maximumY),
    extent.width,
  );
  const pixels = Math.max(scene.canvas.clientWidth, scene.canvas.clientHeight);
  const coordinateResolution = Number.EPSILON * maxCoordinate * pixels;
  this._minimumRange = info.perspective
    ? Math.max(
        info.near *
          Math.hypot(info.centerSlopeX, info.centerSlopeY, 1.0) *
          (1.0 + CesiumMath.EPSILON8),
        coordinateResolution,
      )
    : coordinateResolution;
};

SceneGISPlanarCameraController.prototype._zoom = function (
  scene,
  movement,
  inertial = false,
  center,
) {
  const { info, maximumRange: maximum } = this._computeHomeState(scene);
  this._updateMinimumRange(scene, info);
  const camera = scene.camera;
  const inertia = this._inertia;
  if (!inertial) {
    Cartesian2.clone(
      this._aggregator.getStartMousePosition(CameraEventType.WHEEL),
      inertia.pointer,
    );
    inertia.zoomAnchorValid = defined(
      Anchor.resolve(this, scene, inertia.pointer, this._zoomAnchor, center),
    );
  }
  const pointer = inertia.pointer;
  const anchor = inertia.zoomAnchorValid ? this._zoomAnchor : undefined;
  const difference = movement.endPosition.y - movement.startPosition.y;
  const ratio = CesiumMath.clamp(
    difference / scene.canvas.clientHeight,
    -MAXIMUM_WHEEL_RATIO,
    MAXIMUM_WHEEL_RATIO,
  );
  const factor = Math.exp(-WHEEL_ZOOM_RATE * ratio);
  if (info.perspective) {
    const worldPose = SceneGISPlanarCamera.getWorldPose(
      camera,
      scratchCameraPose,
    );
    Cartesian3.subtract(worldPose.position, this._target, scratchPosition);
    const range = Math.hypot(
      scratchPosition.x,
      scratchPosition.y,
      scratchPosition.z,
    );
    const newRange = CesiumMath.clamp(
      range * factor,
      this._minimumRange,
      maximum,
    );
    Cartesian3.multiplyByScalar(
      scratchPosition,
      newRange / range,
      scratchPosition,
    );
    Cartesian3.add(this._target, scratchPosition, scratchPosition);
    SceneGISPlanarCamera.setWorldPose(
      camera,
      scratchPosition,
      worldPose.direction,
      worldPose.up,
    );
  } else {
    const currentSpan = info.top - info.bottom;
    const newSpan = CesiumMath.clamp(
      currentSpan * factor,
      this._minimumRange,
      maximum,
    );
    SceneGISPlanarCamera.scaleOrthographicFrustum(
      camera.frustum,
      newSpan / currentSpan,
    );
  }
  if (anchor) {
    const ray = SceneGISPlanarCamera.getWindowRay(
      camera,
      scene.canvas,
      pointer,
      scratchRay,
    );
    const after =
      ray && Anchor.intersectHorizontalPlane(ray, anchor.z, scratchPoint2);
    if (after) {
      Cartesian3.subtract(anchor, after, scratchPoint2);
      translateCamera(camera, scratchPoint2);
    }
  }
  this._applyTargetClamp(scene, undefined, this._target.z);
  if (this._rotateActive && this._navigationMode === "surface") {
    const worldPose = SceneGISPlanarCamera.getWorldPose(
      camera,
      scratchCameraPose,
    );
    this._rotateDistance = getRotationDistance(
      scene,
      this._rotatePivot,
      this._rotateWindowAnchor,
      worldPose.position,
    );
  }
};

/**
 * 执行一个确定性帧，中键拖动优先于左键，滚轮输入最后处理。
 *
 * @param {Scene} scene 宿主 Scene。
 * @param {JulianDate} time 当前模拟时间。
 * @exception {DeveloperError} 控制器未连接、Scene/World/模式/视锥无效，或旧输入控制器仍启用。
 */
SceneGISPlanarCameraController.prototype.update = function (scene, time) {
  if (!this._enabled || isInputSuspended(this, scene)) {
    this._clearInputState();
    return;
  }
  this._validateScene(scene);
  if (!defined(this._aggregator)) {
    throw new DeveloperError(
      "The planar controller must be connected before update.",
    );
  }
  Inertia.cancelInterrupted(this, scene);
  const clearanceSurfaceHeight = applyTerrainClearance(this, scene);
  const aggregator = this._aggregator;
  if (scene.canvas.clientWidth === 0 || scene.canvas.clientHeight === 0) {
    this._clearInputState();
    return;
  }
  this._discardQuarantinedInput();
  const middleMoving = aggregator.isMoving(CameraEventType.MIDDLE_DRAG);
  const leftMoving = aggregator.isMoving(CameraEventType.LEFT_DRAG);
  const wheelMoving = aggregator.isMoving(CameraEventType.WHEEL);
  const inertia = this._inertia;
  if (inertia.running && (middleMoving || leftMoving || wheelMoving)) {
    inertia.type = undefined;
    inertia.running = false;
    this._panActive = false;
    this._rotateActive = false;
  }
  if (middleMoving && !this._enableRotate) {
    this._cancelEvent(CameraEventType.MIDDLE_DRAG);
  }
  if (leftMoving && !this._enablePan) {
    this._cancelEvent(CameraEventType.LEFT_DRAG);
  }
  const middleWillRun = middleMoving && this._enableRotate;
  const leftWillRun = !middleWillRun && leftMoving && this._enablePan;
  const dragStarting =
    (middleWillRun && !this._rotateActive) || (leftWillRun && !this._panActive);
  const dragRigReady =
    !dragStarting ||
    this._syncRig(
      scene,
      true,
      clearanceSurfaceHeight,
      !(middleWillRun && this._navigationMode === "surface"),
    );
  let inputMayMoveCamera = false;
  try {
    if (dragRigReady && middleWillRun) {
      inputMayMoveCamera = true;
      this._panActive = false;
      const movement = aggregator.getMovement(CameraEventType.MIDDLE_DRAG);
      this._rotate(scene, movement);
      if (this._rotateActive) {
        Inertia.record(this, CameraEventType.MIDDLE_DRAG, movement);
      }
    } else if (dragRigReady && leftWillRun) {
      inputMayMoveCamera = true;
      this._rotateActive = false;
      const movement = aggregator.getMovement(CameraEventType.LEFT_DRAG);
      this._pan(scene, movement);
      if (this._panActive) {
        Inertia.record(this, CameraEventType.LEFT_DRAG, movement);
      }
    }
    if (wheelMoving && this._enableZoom) {
      const dragActive = this._panActive || this._rotateActive;
      const wheelRigReady = dragStarting
        ? dragRigReady
        : this._syncRig(scene, true, clearanceSurfaceHeight);
      if (wheelRigReady) {
        inputMayMoveCamera = true;
        const movement = aggregator.getMovement(CameraEventType.WHEEL);
        this._zoom(
          scene,
          movement,
          false,
          dragStarting ? undefined : this._centerSample,
        );
        Inertia.record(this, CameraEventType.WHEEL, movement);
      }
      if (dragActive) {
        Cartesian3.clone(this._dragTarget, this._target);
        this._surfaceHeight = this._dragSurfaceHeight;
      }
    }
    if (!middleMoving && !leftMoving && !wheelMoving) {
      const movement = Inertia.getMovement(this);
      if (defined(movement)) {
        inputMayMoveCamera = true;
        if (inertia.type === CameraEventType.MIDDLE_DRAG) {
          this._rotate(scene, movement);
        } else if (inertia.type === CameraEventType.LEFT_DRAG) {
          this._pan(scene, movement);
        } else {
          this._zoom(scene, movement, true);
        }
      }
    }
    if (
      !aggregator.isButtonDown(CameraEventType.LEFT_DRAG) &&
      inertia.type !== CameraEventType.LEFT_DRAG
    ) {
      this._panActive = false;
    }
    if (
      !aggregator.isButtonDown(CameraEventType.MIDDLE_DRAG) &&
      inertia.type !== CameraEventType.MIDDLE_DRAG
    ) {
      normalizeUndergroundTangent(this, scene);
      this._rotateActive = false;
    }
    if (inputMayMoveCamera) {
      applyTerrainClearance(this, scene);
    }
    if (defined(inertia.type)) {
      SceneGISPlanarCamera.getWorldPose(scene.camera, inertia.pose);
    }
  } finally {
    aggregator.reset();
  }
};

function isInputSuspended(controller, scene) {
  // A replacement controller may join after the flight acquired its token.
  return (
    controller._flightSuspensionCount > 0 ||
    controller._trackingSuspensionCount > 0 ||
    defined(scene?.camera?._currentFlight)
  );
}

function suspendInput(controller, scene, owner) {
  if (controller._world !== scene.world || !defined(controller._aggregator)) {
    throw new DeveloperError(
      `The planar Camera controller must be registered for the ${owner} Scene.`,
    );
  }
  controller._clearInputState();
  if (owner === "flight") {
    ++controller._flightSuspensionCount;
  } else {
    ++controller._trackingSuspensionCount;
  }
  return { controller, owner, active: true };
}

function resumeInput(controller, token, owner) {
  if (
    !token?.active ||
    token.controller !== controller ||
    token.owner !== owner
  ) {
    return;
  }
  token.active = false;
  if (owner === "flight") {
    --controller._flightSuspensionCount;
  } else {
    --controller._trackingSuspensionCount;
  }
}

SceneGISPlanarCameraController.prototype._suspendForCameraFlight = function (
  scene,
) {
  return suspendInput(this, scene, "flight");
};

SceneGISPlanarCameraController.prototype._resumeFromCameraFlight = function (
  token,
) {
  resumeInput(this, token, "flight");
};

SceneGISPlanarCameraController.prototype._suspendForEntityTracking = function (
  scene,
) {
  return suspendInput(this, scene, "tracking");
};

SceneGISPlanarCameraController.prototype._resumeFromEntityTracking = function (
  token,
) {
  resumeInput(this, token, "tracking");
};

SceneGISPlanarCameraController._getRegisteredForScene = function (scene) {
  const controllers = scene?.controllerHost?._controllers;
  if (!Array.isArray(controllers)) {
    return undefined;
  }
  let result;
  for (const controller of controllers) {
    if (
      controller instanceof SceneGISPlanarCameraController &&
      controller._world === scene.world &&
      defined(controller._aggregator)
    ) {
      if (defined(result)) {
        throw new DeveloperError(
          "Only one registered SceneGISPlanarCameraController may own planar Camera input.",
        );
      }
      result = controller;
    }
  }
  return result;
};

/**
 * 立即设置北向朝上、垂直俯视的初始视图，包含加边距后的世界范围。
 *
 * @param {Scene} scene 存活的 SCENE3D Scene，其主世界须为此控制器的世界。
 * @exception {DeveloperError} Scene、World、旧输入状态、相机姿态或视锥无效。
 * @exception {DeveloperError} 已有 near/far 范围无法容纳拟合后的初始视图。
 */
SceneGISPlanarCameraController.prototype.viewHome = function (scene) {
  this._validateScene(scene);
  const canvas = scene.canvas;
  if (canvas.clientWidth === 0 || canvas.clientHeight === 0) {
    return;
  }
  const camera = scene.camera;
  const frustum = camera.frustum;
  const home = this._computeHomeState(scene);
  const homeDirection = Cartesian3.negate(Cartesian3.UNIT_Z, scratchDirection);
  const homeUp = Cartesian3.clone(Cartesian3.UNIT_Y, scratchUp);
  SceneGISPlanarCamera.validateWorldPose(
    camera,
    home.position,
    homeDirection,
    homeUp,
  );
  this._clearInputState();
  if (defined(home.orthographicScale)) {
    SceneGISPlanarCamera.scaleOrthographicFrustum(
      frustum,
      home.orthographicScale,
    );
  }
  SceneGISPlanarCamera.setWorldPose(
    camera,
    home.position,
    homeDirection,
    homeUp,
  );
  Cartesian3.clone(home.target, this._target);
  this._heading = 0.0;
  this._pitch = MINIMUM_PITCH;
  this._roll = 0.0;
  this._updateMinimumRange(scene, home.info);
};

export default SceneGISPlanarCameraController;
