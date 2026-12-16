import inputs from "./_SceneGISPlanarGeometryInputs.js";
import SceneGISPlanarGeometryVisualizer from "./_SceneGISPlanarGeometryVisualizer.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Color from "../../../Core/Color.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import DistanceDisplayConditionGeometryInstanceAttribute from "../../../Core/DistanceDisplayConditionGeometryInstanceAttribute.js";
import JulianDate from "../../../Core/JulianDate.js";
import ColorMaterialProperty from "../../../DataSources/ColorMaterialProperty.js";
import PathMode from "../../../DataSources/PathMode.js";
import Property from "../../../DataSources/Property.js";
import Material from "../../../Scene/Material.js";
import PolylineMaterialAppearance from "../../../Scene/PolylineMaterialAppearance.js";
import SceneGISPlanarPolylineGeometry from "../../Core/SceneGISPlanarPolylineGeometry.js";
import SceneGISPlanarPrimitive from "../../Scene/SceneGISPlanarPrimitive.js";
import SceneGISPlanarPathSampler from "./_SceneGISPlanarPathSampler.js";
import SceneGISPlanarPositionResolver from "./_SceneGISPlanarPositionResolver.js";
import SceneGISPlanarPrimitiveOwner from "./_SceneGISPlanarPrimitiveOwner.js";
import HeightReference from "../../../Scene/HeightReference.js";

const scratchColor = new Color();
const scratchPosition = new Cartesian3();

function value(property, time, defaultValue, result) {
  return Property.getValueOrDefault(property, time, defaultValue, result);
}
function optional(property, time, result) {
  return Property.getValueOrUndefined(property, time, result);
}
function computeInterval(entity, graphic, time) {
  const lead = optional(graphic._leadTime, time);
  const trail = optional(graphic._trailTime, time);
  if (
    (lead !== undefined && (!Number.isFinite(lead) || lead < 0.0)) ||
    (trail !== undefined && (!Number.isFinite(trail) || trail < 0.0))
  ) {
    throw new DeveloperError(
      "leadTime and trailTime must be finite and nonnegative.",
    );
  }
  const availability = entity.availability;
  if (
    availability === undefined &&
    (lead === undefined || trail === undefined)
  ) {
    throw new DeveloperError(
      "A path without availability requires leadTime and trailTime.",
    );
  }
  let start = availability?.start;
  let stop = availability?.stop;
  if (trail !== undefined) {
    const candidate = JulianDate.addSeconds(time, -trail, new JulianDate());
    if (start === undefined || JulianDate.compare(candidate, start) > 0) {
      start = candidate;
    }
  }
  if (lead !== undefined) {
    const candidate = JulianDate.addSeconds(time, lead, new JulianDate());
    if (stop === undefined || JulianDate.compare(candidate, stop) < 0) {
      stop = candidate;
    }
  }
  return start !== undefined &&
    stop !== undefined &&
    JulianDate.compare(start, stop) < 0
    ? { start: JulianDate.clone(start), stop: JulianDate.clone(stop) }
    : undefined;
}
function computeState(visualizer, item, name, time) {
  const entity = item.entity;
  const graphic = entity[name];
  if (entity._position === undefined) {
    return { missing: true };
  }
  const relativeTo = optional(graphic._relativeTo, time);
  if (relativeTo !== undefined && relativeTo !== "FIXED") {
    throw new DeveloperError("relativeTo must be FIXED when defined.");
  }
  const materialMode = optional(graphic._materialMode, time);
  if (materialMode !== undefined && materialMode !== PathMode.WHOLE) {
    throw new DeveloperError(
      "materialMode must be PathMode.WHOLE when defined.",
    );
  }
  const width = value(graphic._width, time, 1.0);
  const resolution = value(graphic._resolution, time, 60.0);
  if (!Number.isFinite(width) || width < 0.0) {
    throw new DeveloperError("width must be finite and nonnegative.");
  }
  const interval = computeInterval(entity, graphic, time);
  if (interval === undefined) {
    return { shown: false };
  }
  const sampled = SceneGISPlanarPathSampler.sample(
    entity._position,
    interval.start,
    interval.stop,
    time,
    resolution,
    (item.sampled ??= []),
  );
  const positions = [];
  for (let i = 0; i < sampled.length; i++) {
    const resolved = SceneGISPlanarPositionResolver.resolve(
      visualizer._world,
      sampled[i],
      HeightReference.NONE,
      scratchPosition,
    );
    if (resolved === undefined) {
      return { shown: false };
    }
    if (
      positions.length === 0 ||
      !Cartesian3.equals(positions[positions.length - 1], resolved)
    ) {
      positions.push(Cartesian3.clone(resolved));
    }
  }
  let color;
  if (graphic._material === undefined) {
    color = Color.clone(Color.WHITE);
  } else {
    if (!(graphic._material instanceof ColorMaterialProperty)) {
      throw new DeveloperError("material must be a ColorMaterialProperty.");
    }
    color = Color.clone(
      value(graphic._material._color, time, Color.WHITE, scratchColor),
    );
  }
  if (
    !Number.isFinite(color.red) ||
    !Number.isFinite(color.green) ||
    !Number.isFinite(color.blue) ||
    !Number.isFinite(color.alpha)
  ) {
    throw new DeveloperError("material color must be finite.");
  }
  const condition = optional(graphic._distanceDisplayCondition, time);
  if (
    condition !== undefined &&
    (!Number.isFinite(condition.near) ||
      !Number.isFinite(condition.far) ||
      condition.near < 0.0 ||
      condition.far <= condition.near)
  ) {
    throw new DeveloperError(
      "distanceDisplayCondition must have ordered finite bounds.",
    );
  }
  const shown =
    entity.isShowing &&
    entity.isAvailable(time) &&
    value(graphic._show, time, true) &&
    width > 0.0 &&
    color.alpha > 0.0 &&
    positions.length >= 2;
  if (!shown) {
    return { shown: false };
  }
  if (!inputs.samePositions(positions, item.geometry)) {
    item.geometry = positions;
  }
  return {
    shown: true,
    positions,
    width,
    color,
    condition:
      condition === undefined
        ? undefined
        : { near: condition.near, far: condition.far },
    geometryKey: item.geometry,
  };
}
function createOwner(visualizer, item, state) {
  const attributes = {};
  if (state.condition !== undefined) {
    attributes.distanceDisplayCondition =
      DistanceDisplayConditionGeometryInstanceAttribute.fromDistanceDisplayCondition(
        state.condition,
      );
  }
  const owner = new SceneGISPlanarPrimitiveOwner(visualizer._primitives);
  try {
    const primitive = new SceneGISPlanarPrimitive({
      geometry: new SceneGISPlanarPolylineGeometry({
        positions: state.positions,
        width: state.width,
      }),
      appearance: new PolylineMaterialAppearance({
        material: owner.ownMaterial(
          Material.fromType(Material.ColorType, {
            color: Color.clone(state.color),
          }),
        ),
        translucent: state.color.alpha < 1.0,
      }),
      attributes,
      id: item.entity,
    });
    owner.add(primitive);
    owner.width = state.width;
    owner.primitive = primitive;
    owner.color = Color.clone(state.color);
    owner.condition = state.condition;
    owner.boundingSphere = BoundingSphere.fromPoints(state.positions);
    owner.shown = true;
    return owner;
  } catch (error) {
    owner.destroy();
    throw error;
  }
}
function sameCondition(a, b) {
  return (
    a === b ||
    (a !== undefined && b !== undefined && a.near === b.near && a.far === b.far)
  );
}
function applyState(owner, state) {
  if (
    owner.width !== state.width ||
    owner.color.alpha < 1 !== state.color.alpha < 1 ||
    (owner.condition === undefined) !== (state.condition === undefined)
  ) {
    return false;
  }
  const changed =
    !Color.equals(owner.color, state.color) ||
    !sameCondition(owner.condition, state.condition);
  if (changed && !owner.primitive.ready) {
    return false;
  }
  if (changed) {
    Color.clone(
      state.color,
      owner.primitive.appearance.material.uniforms.color,
    );
    if (state.condition !== undefined) {
      const attributes = owner.primitive.getGeometryInstanceAttributes();
      attributes.distanceDisplayCondition =
        DistanceDisplayConditionGeometryInstanceAttribute.toValue(
          state.condition,
          attributes.distanceDisplayCondition,
        );
    }
    Color.clone(state.color, owner.color);
    owner.condition = state.condition;
  }
  owner.setShow(true);
  owner.shown = true;
  return true;
}
const adapter = {
  names: ["path"],
  geometryProperties: [],
  isDynamic: () => true,
  computeState,
  createOwner,
  applyState,
};

/** @private */
class SceneGISPlanarPathVisualizer extends SceneGISPlanarGeometryVisualizer {
  constructor(world, scene, entityCollection, primitiveCollection) {
    super(world, scene, entityCollection, primitiveCollection, adapter);
  }
}

export default SceneGISPlanarPathVisualizer;
