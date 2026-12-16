import Color from "../../../Core/Color.js";
import ColorGeometryInstanceAttribute from "../../../Core/ColorGeometryInstanceAttribute.js";
import DistanceDisplayCondition from "../../../Core/DistanceDisplayCondition.js";
import SceneGISPlanarDistanceDisplayCondition from "./_SceneGISPlanarDistanceDisplayCondition.js";
import ColorMaterialProperty from "../../../DataSources/ColorMaterialProperty.js";
import MaterialProperty from "../../../DataSources/MaterialProperty.js";
import Material from "../../../Scene/Material.js";
import MaterialAppearance from "../../../Scene/MaterialAppearance.js";
import PerInstanceColorAppearance from "../../../Scene/PerInstanceColorAppearance.js";

/** Captures the native MaterialProperty type without allocating GPU resources. @private */
export function getPlanarFillMaterial(graphic, time) {
  const property = graphic._material;
  if (property === undefined || property instanceof ColorMaterialProperty) {
    return undefined;
  }
  return { property, time, type: property.getType(time) ?? Material.ColorType };
}

/** Creates an adapter-owned native material, or preserves the color fast path. @private */
export function createPlanarFillAppearance(owner, state, options) {
  const descriptor = state.material;
  if (descriptor === undefined) {
    return new PerInstanceColorAppearance(options);
  }
  const material = owner.ownMaterial(Material.fromType(descriptor.type));
  MaterialProperty.getValue(descriptor.time, descriptor.property, material);
  return new MaterialAppearance({
    ...options,
    materialSupport: MaterialAppearance.MaterialSupport.ALL,
    material,
  });
}

/** Same-type changes update uniforms while the owner retains its geometry. @private */
export function updatePlanarFillMaterial(owner, state) {
  if (state.material !== undefined && owner.fillPrimitive !== undefined) {
    MaterialProperty.getValue(
      state.material.time,
      state.material.property,
      owner.fillPrimitive.appearance.material,
    );
  }
}

/** @private */
export function initializePlanarFillState(owner, state) {
  owner.materialType = state.material?.type;
  owner.stRotation = state.stRotation;
  owner.closeTop = state.closeTop;
  owner.closeBottom = state.closeBottom;
  owner.outlineWidth = state.outline ? state.outlineWidth : 0;
  owner.fillColor = Color.clone(state.fillColor);
  owner.outlineColor = Color.clone(state.outlineColor);
  owner.distanceDisplayCondition = DistanceDisplayCondition.clone(
    state.condition,
  );
}

/** Updates compatible instances only after the native attribute table is ready. @private */
export function applyPlanarFillState(owner, state) {
  // Color changes within the same render pass use the existing batch table.
  if (
    !!owner.fillPrimitive !== state.fill ||
    (state.fill &&
      (owner.materialType !== state.material?.type ||
        owner.stRotation !== state.stRotation ||
        owner.closeTop !== state.closeTop ||
        owner.closeBottom !== state.closeBottom ||
        owner.fillColor.alpha < 1 !== state.fillColor.alpha < 1)) ||
    owner.outlineWidth !== (state.outline ? state.outlineWidth : 0) ||
    (state.outline &&
      owner.outlineColor.alpha < 1 !== state.outlineColor.alpha < 1) ||
    (owner.distanceDisplayCondition === undefined) !==
      (state.condition === undefined)
  ) {
    return false;
  }
  const recolor =
    owner.fillPrimitive && !Color.equals(owner.fillColor, state.fillColor);
  if (
    (recolor && !owner.fillPrimitive.ready) ||
    !SceneGISPlanarDistanceDisplayCondition.update(owner, state.condition)
  ) {
    return false;
  }
  updatePlanarFillMaterial(owner, state);
  if (recolor) {
    const attributes = owner.fillPrimitive.getGeometryInstanceAttributes();
    attributes.color = ColorGeometryInstanceAttribute.toValue(
      state.fillColor,
      attributes.color,
    );
    Color.clone(state.fillColor, owner.fillColor);
  }
  if (!Color.equals(owner.outlineColor, state.outlineColor)) {
    for (const primitive of owner.outlinePrimitives ?? []) {
      const uniforms = primitive.appearance.material.uniforms;
      uniforms.color = Color.clone(state.outlineColor, uniforms.color);
    }
    Color.clone(state.outlineColor, owner.outlineColor);
  }
  owner.setShow(true);
  owner.setShadows(state.shadows);
  owner.shown = true;
  return true;
}

/** @private */
const SceneGISPlanarFillMaterial = {
  getPlanarFillMaterial,
  createPlanarFillAppearance,
  initializePlanarFillState,
  applyPlanarFillState,
};
export default SceneGISPlanarFillMaterial;
