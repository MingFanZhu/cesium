import BoundingSphere from "../../../Core/BoundingSphere.js";
import Color from "../../../Core/Color.js";
import ColorGeometryInstanceAttribute from "../../../Core/ColorGeometryInstanceAttribute.js";
import DistanceDisplayCondition from "../../../Core/DistanceDisplayCondition.js";
import ShowGeometryInstanceAttribute from "../../../Core/ShowGeometryInstanceAttribute.js";
import MaterialProperty from "../../../DataSources/MaterialProperty.js";
import Material from "../../../Scene/Material.js";
import PolylineColorAppearance from "../../../Scene/PolylineColorAppearance.js";
import PolylineMaterialAppearance from "../../../Scene/PolylineMaterialAppearance.js";
import SceneGISPlanarGroundPrimitive from "../../Scene/SceneGISPlanarGroundPrimitive.js";
import SceneGISPlanarPrimitive from "../../Scene/SceneGISPlanarPrimitive.js";
import distance from "./_SceneGISPlanarDistanceDisplayCondition.js";
import {
  createPlanarFillAppearance,
  initializePlanarFillState,
} from "./_SceneGISPlanarFillMaterial.js";
import SceneGISPlanarPrimitiveOwner from "./_SceneGISPlanarPrimitiveOwner.js";

const scratchSphere = new BoundingSphere();

function colorOf(state, outline) {
  return outline ? state.outlineColor : (state.fillColor ?? state.color);
}

function lineAppearance(owner, state, outline, shared) {
  const color = colorOf(state, outline);
  const descriptor = outline ? undefined : state.material;
  if (shared && !descriptor) {
    return new PolylineColorAppearance({ translucent: color.alpha < 1 });
  }
  const material = owner.ownMaterial(
    Material.fromType(descriptor?.type ?? Material.ColorType),
  );
  if (descriptor) {
    MaterialProperty.getValue(descriptor.time, descriptor.property, material);
  } else {
    Color.clone(color, material.uniforms.color);
  }
  return new PolylineMaterialAppearance({
    material,
    translucent: !outline || color.alpha < 1,
  });
}

function appearanceFor(owner, entry, outline) {
  const { name } = entry.updater;
  const state = entry.state;
  if (outline || name === "polyline") {
    return lineAppearance(owner, state, outline, owner.shared);
  }
  const closed =
    name === "box" ||
    name === "cylinder" ||
    name === "ellipsoid" ||
    name === "polylineVolume";
  return createPlanarFillAppearance(owner, state, {
    flat: !closed && name !== "wall",
    closed,
    translucent: state.fillColor.alpha < 1,
  });
}

function instance(entry, index, shared) {
  const { updater, state, geometry, shown } = entry;
  const outline = index >= 0;
  const attributes = {};
  if (shared) {
    attributes.show = new ShowGeometryInstanceAttribute(shown);
  }
  if (
    (!outline && updater.name !== "polyline") ||
    (shared && (outline || !state.material))
  ) {
    attributes.color = ColorGeometryInstanceAttribute.fromColor(
      colorOf(state, outline),
    );
  }
  if (state.condition) {
    attributes.distanceDisplayCondition = distance.createAttribute(
      state.condition,
    );
  }
  return {
    geometry: outline ? geometry.outlines[index] : geometry.main,
    modelMatrix: state.ground ? undefined : state.modelMatrix,
    id: updater.entity,
    attributes,
  };
}

// A batch contains at most one instance per Entity in each primitive. Separate
// outline slots keep pick ids unique even for holes and extrusion edges.
function createPrimitive(owner, world, entries, index) {
  const first = entries[0];
  const ground = first.state.ground;
  const Type = ground ? SceneGISPlanarGroundPrimitive : SceneGISPlanarPrimitive;
  const options = owner.shared
    ? {
        geometryInstances: entries.map((entry) => instance(entry, index, true)),
      }
    : instance(first, index, false);
  return owner.add(
    new Type({
      ...options,
      ...(ground ? { world } : {}),
      appearance: appearanceFor(owner, first, index >= 0),
    }),
  );
}

/** Builds an unpublished set of ordinary or ground primitives. @private */
export function createBatchOwner(visualizer, members) {
  const entries = Array.from(members.values());
  const { updater, state, geometry, shown } = entries[0];
  const owner = new SceneGISPlanarPrimitiveOwner(visualizer._primitives);
  owner.shared = entries.length > 1;
  try {
    if (geometry.main) {
      const main = createPrimitive(owner, visualizer._world, entries, -1);
      if (updater.name === "polyline") {
        owner.primitive = main;
        owner.collection = main;
        owner.appearance = main.appearance;
        owner.ground = state.ground;
        owner.width = state.width;
        owner.materialType = state.material?.type;
        owner.distanceDisplayCondition = DistanceDisplayCondition.clone(
          state.condition,
        );
      } else {
        owner.fillPrimitive = main;
      }
    }
    owner.outlinePrimitives = geometry.outlines.map((_, index) =>
      createPrimitive(owner, visualizer._world, entries, index),
    );
    owner.setShadows(state.shadows);
    owner.shown = owner.shared || shown;
    if (!owner.shared) {
      if (updater.name !== "polyline") {
        initializePlanarFillState(owner, state);
      }
      owner.setShow(shown);
      owner.boundingSphere = BoundingSphere.clone(state.boundingSphere);
      if (!owner.boundingSphere) {
        for (const primitive of owner.primitives) {
          primitive.getBoundingSphere(scratchSphere);
          owner.boundingSphere = owner.boundingSphere
            ? BoundingSphere.union(
                owner.boundingSphere,
                scratchSphere,
                owner.boundingSphere,
              )
            : BoundingSphere.clone(scratchSphere);
        }
      }
    }
    return owner;
  } catch (error) {
    owner.destroy();
    throw error;
  }
}

function setColor(primitive, entity, color) {
  const attributes = primitive.getGeometryInstanceAttributes(entity);
  attributes.color = ColorGeometryInstanceAttribute.toValue(
    color,
    attributes.color,
  );
}

/** Updates a shared member without mutating any sibling or its appearance. @private */
export function updateBatchMember(owner, entry, state, shown) {
  const { entity } = entry.updater;
  const previous = entry.state;
  const main = owner.fillPrimitive ?? owner.primitive;
  const colorChanged =
    main &&
    !state.material &&
    !Color.equals(colorOf(previous, false), colorOf(state, false));
  const outlineChanged =
    state.outline && !Color.equals(previous.outlineColor, state.outlineColor);
  const distanceChanged = !DistanceDisplayCondition.equals(
    previous.condition,
    state.condition,
  );
  if (
    (entry.shown !== shown ||
      colorChanged ||
      outlineChanged ||
      distanceChanged) &&
    owner.primitives.some((primitive) => !primitive.ready)
  ) {
    return false;
  }
  if (main && state.material && shown) {
    MaterialProperty.getValue(
      state.material.time,
      state.material.property,
      main.appearance.material,
    );
  }
  if (entry.shown !== shown || distanceChanged) {
    for (const primitive of owner.primitives) {
      const attributes = primitive.getGeometryInstanceAttributes(entity);
      if (entry.shown !== shown) {
        attributes.show = ShowGeometryInstanceAttribute.toValue(
          shown,
          attributes.show,
        );
      }
      if (distanceChanged) {
        attributes.distanceDisplayCondition = distance.toValue(
          state.condition,
          attributes.distanceDisplayCondition,
        );
      }
    }
  }
  if (colorChanged) {
    setColor(main, entity, colorOf(state, false));
  }
  if (outlineChanged) {
    for (const primitive of owner.outlinePrimitives) {
      setColor(primitive, entity, state.outlineColor);
    }
  }
  return true;
}

/** @private */
const SceneGISPlanarGeometryBatch = { createBatchOwner, updateBatchMember };
export default SceneGISPlanarGeometryBatch;
