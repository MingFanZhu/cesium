import inputs from "./_SceneGISPlanarGeometryInputs.js";
import SceneGISPlanarGeometryVisualizer from "./_SceneGISPlanarGeometryVisualizer.js";
import validatePlanarShadowMode from "../../Scene/_private/_SceneGISPlanarShadowMode.js";
import ArcType from "../../../Core/ArcType.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Color from "../../../Core/Color.js";
import ColorMaterialProperty from "../../../DataSources/ColorMaterialProperty.js";
import MaterialProperty from "../../../DataSources/MaterialProperty.js";
import { getPlanarFillMaterial } from "./_SceneGISPlanarFillMaterial.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import DistanceDisplayCondition from "../../../Core/DistanceDisplayCondition.js";
import HeightReference from "../../../Scene/HeightReference.js";
import Material from "../../../Scene/Material.js";
import PolylineMaterialAppearance from "../../../Scene/PolylineMaterialAppearance.js";
import Property from "../../../DataSources/Property.js";
import ShadowMode from "../../../Scene/ShadowMode.js";
import SceneGISPlanarPolylineGeometry from "../../Core/SceneGISPlanarPolylineGeometry.js";
import SceneGISPlanarPrimitive from "../../Scene/SceneGISPlanarPrimitive.js";
import SceneGISPlanarGroundPrimitive from "../../Scene/SceneGISPlanarGroundPrimitive.js";
import SceneGISPlanarDistanceDisplayCondition from "./_SceneGISPlanarDistanceDisplayCondition.js";
import SceneGISPlanarPositionResolver from "./_SceneGISPlanarPositionResolver.js";
import SceneGISPlanarPrimitiveOwner from "./_SceneGISPlanarPrimitiveOwner.js";

const scratchColor = new Color();
const scratchResolved = new Cartesian3();

function value(property, time, defaultValue, result) {
  return Property.getValueOrDefault(property, time, defaultValue, result);
}

function optional(property, time, result) {
  return Property.getValueOrUndefined(property, time, result);
}

function validateUnsupported(graphic, time) {
  if (optional(graphic._granularity, time) !== undefined) {
    throw new DeveloperError("granularity is not supported.");
  }
  if (optional(graphic._depthFailMaterial, time) !== undefined) {
    throw new DeveloperError("depthFailMaterial is not supported.");
  }
  const arcType = optional(graphic._arcType, time);
  if (arcType !== undefined && arcType !== ArcType.NONE) {
    throw new DeveloperError("arcType must be ArcType.NONE when defined.");
  }
  const unsupportedProperties = [
    ["classificationType", graphic._classificationType],
    ["zIndex", graphic._zIndex],
  ];
  for (let i = 0; i < unsupportedProperties.length; i++) {
    const [name, property] = unsupportedProperties[i];
    if (optional(property, time) !== undefined) {
      throw new DeveloperError(`${name} is not supported.`);
    }
  }
}

function getColor(graphic, time) {
  const material = graphic._material;
  if (material === undefined || !(material instanceof ColorMaterialProperty)) {
    return Color.clone(Color.WHITE);
  }
  const color = Color.clone(
    value(material.color, time, Color.WHITE, scratchColor),
  );
  if (
    !Number.isFinite(color.red) ||
    !Number.isFinite(color.green) ||
    !Number.isFinite(color.blue) ||
    !Number.isFinite(color.alpha)
  ) {
    throw new DeveloperError("material color components must be finite.");
  }
  return color;
}

function inputsChanged(item) {
  return (
    item.source !== undefined &&
    !inputs.samePositions(item.source, item.geometry.positions)
  );
}

function computeState(visualizer, item, name, time) {
  const entity = item.entity;
  const graphic = entity[name];
  validateUnsupported(graphic, time);
  const distanceDisplayCondition =
    SceneGISPlanarDistanceDisplayCondition.getValue(
      graphic._distanceDisplayCondition,
      time,
    );
  const width = value(graphic._width, time, 1.0);
  if (!Number.isFinite(width) || width < 0) {
    throw new DeveloperError("width must be a finite nonnegative number.");
  }
  const material = getPlanarFillMaterial(graphic, time);
  const color = getColor(graphic, time);
  const positions = optional(graphic._positions, time);
  if (positions === undefined) {
    item.source = undefined;
    item.geometry = undefined;
    return { missing: true };
  }
  if (!Array.isArray(positions) || positions.length < 2) {
    throw new DeveloperError("positions must contain at least two positions.");
  }
  const clampToGround = value(graphic._clampToGround, time, false);
  if (typeof clampToGround !== "boolean") {
    throw new DeveloperError("clampToGround must be boolean.");
  }
  item.source = positions;
  if (!item.geometry || inputsChanged(item)) {
    const resolved = new Array(positions.length);
    let outside = false;
    for (let i = 0; i < positions.length; i++) {
      const result = SceneGISPlanarPositionResolver.resolve(
        visualizer._world,
        positions[i],
        HeightReference.NONE,
        scratchResolved,
      );
      if (result === undefined) {
        outside = true;
      } else {
        resolved[i] = Cartesian3.clone(result);
      }
    }
    const bounds = outside ? undefined : BoundingSphere.fromPoints(resolved);
    if (
      bounds &&
      (!Number.isFinite(bounds.center.x) ||
        !Number.isFinite(bounds.center.y) ||
        !Number.isFinite(bounds.center.z) ||
        !Number.isFinite(bounds.radius))
    ) {
      throw new DeveloperError("The derived bounding sphere must be finite.");
    }
    item.geometry = {
      positions: outside ? inputs.clonePositions(positions) : resolved,
      bounds,
    };
  }
  const { positions: resolved, bounds: boundingSphere } = item.geometry;
  if (
    !entity.isShowing ||
    !entity.isAvailable(time) ||
    !value(graphic._show, time, true) ||
    width === 0 ||
    !boundingSphere
  ) {
    return { shown: false };
  }
  return {
    shown: true,
    shadows: validatePlanarShadowMode(
      value(graphic._shadows, time, ShadowMode.DISABLED),
    ),
    positions: resolved,
    width,
    color,
    material,
    distanceDisplayCondition,
    ground: clampToGround,
    boundingSphere,
    geometryKey: item.geometry,
  };
}

function createOwner(visualizer, item, state) {
  const owner = new SceneGISPlanarPrimitiveOwner(visualizer._primitives);
  try {
    const material = owner.ownMaterial(
      Material.fromType(state.material?.type ?? Material.ColorType),
    );
    if (state.material !== undefined) {
      MaterialProperty.getValue(
        state.material.time,
        state.material.property,
        material,
      );
    } else {
      Color.clone(state.color, material.uniforms.color);
    }
    const appearance = new PolylineMaterialAppearance({
      material,
      translucent: true,
    });
    const PrimitiveType = state.ground
      ? SceneGISPlanarGroundPrimitive
      : SceneGISPlanarPrimitive;
    const primitive = new PrimitiveType({
      ...(state.ground
        ? {
            world: visualizer._world,
          }
        : {}),
      geometry: new SceneGISPlanarPolylineGeometry({
        positions: state.positions,
        width: state.width,
      }),
      appearance,
      attributes:
        state.distanceDisplayCondition === undefined
          ? undefined
          : {
              distanceDisplayCondition:
                SceneGISPlanarDistanceDisplayCondition.createAttribute(
                  state.distanceDisplayCondition,
                ),
            },
      id: item.entity,
    });
    owner.add(primitive);
    owner.primitive = primitive;
    owner.collection = primitive;
    owner.appearance = appearance;
    owner.ground = state.ground;
    owner.width = state.width;
    owner.materialType = state.material?.type;
    owner.distanceDisplayCondition = DistanceDisplayCondition.clone(
      state.distanceDisplayCondition,
    );
    owner.boundingSphere = BoundingSphere.clone(state.boundingSphere);
    owner.setShadows(state.shadows);
    owner.shown = true;
    return owner;
  } catch (error) {
    owner.destroy();
    throw error;
  }
}

function applyState(owner, state) {
  if (
    owner.ground !== state.ground ||
    owner.width !== state.width ||
    owner.materialType !== state.material?.type ||
    (owner.distanceDisplayCondition === undefined) !==
      (state.distanceDisplayCondition === undefined) ||
    !SceneGISPlanarDistanceDisplayCondition.update(
      owner,
      state.distanceDisplayCondition,
    )
  ) {
    return false;
  }
  if (state.material !== undefined) {
    MaterialProperty.getValue(
      state.material.time,
      state.material.property,
      owner.appearance.material,
    );
  } else {
    Color.clone(state.color, owner.appearance.material.uniforms.color);
  }
  owner.setShow(true);
  owner.setShadows(state.shadows);
  owner.shown = true;
  return true;
}

const adapter = {
  names: ["polyline"],
  geometryProperties: [
    "arcType",
    "clampToGround",
    "classificationType",
    "depthFailMaterial",
    "granularity",
    "positions",
    "width",
    "zIndex",
  ],
  inputsChanged,
  groundBounds: true,
  computeState,
  createOwner,
  applyState,
};

/** @private */
class SceneGISPlanarPolylineVisualizer extends SceneGISPlanarGeometryVisualizer {
  constructor(world, scene, entityCollection, primitiveCollection) {
    super(world, scene, entityCollection, primitiveCollection, adapter);
  }
}

export default SceneGISPlanarPolylineVisualizer;
