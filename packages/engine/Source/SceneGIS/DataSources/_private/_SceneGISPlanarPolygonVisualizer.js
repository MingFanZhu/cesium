import inputs from "./_SceneGISPlanarGeometryInputs.js";
import SceneGISPlanarGeometryVisualizer from "./_SceneGISPlanarGeometryVisualizer.js";
import validatePlanarShadowMode from "../../Scene/_private/_SceneGISPlanarShadowMode.js";
import ArcType from "../../../Core/ArcType.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Color from "../../../Core/Color.js";
import ColorGeometryInstanceAttribute from "../../../Core/ColorGeometryInstanceAttribute.js";
import ColorMaterialProperty from "../../../DataSources/ColorMaterialProperty.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import HeightReference from "../../../Scene/HeightReference.js";
import Material from "../../../Scene/Material.js";
import {
  getPlanarFillMaterial,
  createPlanarFillAppearance,
  initializePlanarFillState,
  applyPlanarFillState as applyState,
} from "./_SceneGISPlanarFillMaterial.js";
import PolylineMaterialAppearance from "../../../Scene/PolylineMaterialAppearance.js";
import Property from "../../../DataSources/Property.js";
import ShadowMode from "../../../Scene/ShadowMode.js";
import SceneGISPlanarPolygonGeometry from "../../Core/SceneGISPlanarPolygonGeometry.js";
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

function validateFiniteColor(name, color) {
  if (
    !Number.isFinite(color.red) ||
    !Number.isFinite(color.green) ||
    !Number.isFinite(color.blue) ||
    !Number.isFinite(color.alpha)
  ) {
    throw new DeveloperError(`${name} components must be finite.`);
  }
}

function getFillColor(graphic, time) {
  const material = graphic._material;
  if (material === undefined) {
    return Color.clone(Color.WHITE);
  }
  if (!(material instanceof ColorMaterialProperty)) {
    return Color.clone(Color.WHITE);
  }
  const color = Color.clone(
    value(material.color, time, Color.WHITE, scratchColor),
  );
  validateFiniteColor("material color", color);
  return color;
}

function validateUnsupported(graphic, time) {
  const arcType = optional(graphic._arcType, time);
  if (arcType !== undefined && arcType !== ArcType.NONE) {
    throw new DeveloperError("arcType must be ArcType.NONE when defined.");
  }
  const unsupportedProperties = [
    ["granularity", graphic._granularity],
    ["textureCoordinates", graphic._textureCoordinates],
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

function sameXY(left, right) {
  return left.x === right.x && left.y === right.y;
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a, b, point) {
  return (
    cross(a, b, point) === 0.0 &&
    point.x >= Math.min(a.x, b.x) &&
    point.x <= Math.max(a.x, b.x) &&
    point.y >= Math.min(a.y, b.y) &&
    point.y <= Math.max(a.y, b.y)
  );
}

function segmentsIntersect(a, b, c, d) {
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  if (
    ((abC > 0.0 && abD < 0.0) || (abC < 0.0 && abD > 0.0)) &&
    ((cdA > 0.0 && cdB < 0.0) || (cdA < 0.0 && cdB > 0.0))
  ) {
    return true;
  }
  return (
    onSegment(a, b, c) ||
    onSegment(a, b, d) ||
    onSegment(c, d, a) ||
    onSegment(c, d, b)
  );
}

function normalizeRing(positions) {
  if (!Array.isArray(positions) || positions.length < 3) {
    throw new DeveloperError("Each polygon ring must contain three positions.");
  }
  const ring = positions.slice();
  for (let i = 0; i < ring.length; i++) {
    const position = ring[i];
    if (
      !(position instanceof Cartesian3) ||
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y) ||
      !Number.isFinite(position.z)
    ) {
      throw new DeveloperError(
        "Polygon positions must be finite Cartesian3 values.",
      );
    }
  }
  if (ring.length > 3 && sameXY(ring[0], ring[ring.length - 1])) {
    ring.pop();
  }
  if (ring.length < 3) {
    throw new DeveloperError("Each normalized ring must have three vertices.");
  }
  const distinct = new Set();
  let signedArea = 0.0;
  for (let i = 0; i < ring.length; i++) {
    const current = ring[i];
    const next = ring[(i + 1) % ring.length];
    distinct.add(`${current.x}\n${current.y}`);
    signedArea += current.x * next.y - next.x * current.y;
  }
  if (distinct.size < 3 || !Number.isFinite(signedArea) || signedArea === 0.0) {
    throw new DeveloperError("Polygon rings must have nonzero finite area.");
  }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (let j = i + 1; j < ring.length; j++) {
      const nextJ = (j + 1) % ring.length;
      if (j === i || nextJ === i || j === (i + 1) % ring.length) {
        continue;
      }
      if (segmentsIntersect(a, b, ring[j], ring[nextJ])) {
        throw new DeveloperError("Polygon rings must be simple.");
      }
    }
  }
  return ring;
}

function ringsIntersect(left, right) {
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = left[(i + 1) % left.length];
    for (let j = 0; j < right.length; j++) {
      if (segmentsIntersect(a, b, right[j], right[(j + 1) % right.length])) {
        return true;
      }
    }
  }
  return false;
}

function pointInRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    if (onSegment(a, b, point)) {
      return false;
    }
    if (
      a.y !== b.y &&
      point.y < Math.max(a.y, b.y) &&
      point.y >= Math.min(a.y, b.y) &&
      point.x < ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function snapshotHierarchy(hierarchy) {
  if (
    hierarchy === undefined ||
    hierarchy === null ||
    !Array.isArray(hierarchy.positions)
  ) {
    throw new DeveloperError("hierarchy must define an outer ring.");
  }
  const outer = normalizeRing(hierarchy.positions);
  const sourceHoles = hierarchy.holes ?? [];
  if (!Array.isArray(sourceHoles)) {
    throw new DeveloperError("hierarchy holes must be an array.");
  }
  const holes = new Array(sourceHoles.length);
  for (let i = 0; i < sourceHoles.length; i++) {
    const sourceHole = sourceHoles[i];
    if ((sourceHole.holes?.length ?? 0) !== 0) {
      throw new DeveloperError("Nested polygon holes are not supported.");
    }
    const hole = normalizeRing(sourceHole.positions);
    if (ringsIntersect(outer, hole) || !pointInRing(hole[0], outer)) {
      throw new DeveloperError(
        "Polygon holes must lie strictly inside the outer ring.",
      );
    }
    holes[i] = hole;
  }
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      if (
        ringsIntersect(holes[i], holes[j]) ||
        pointInRing(holes[i][0], holes[j]) ||
        pointInRing(holes[j][0], holes[i])
      ) {
        throw new DeveloperError(
          "Polygon holes must not overlap or contain each other.",
        );
      }
    }
  }
  const snapshot = inputs.cloneHierarchy(hierarchy);
  const rings = [snapshot.positions, ...snapshot.holes];
  snapshot.rings = rings.map((ring, i) => {
    const length = i === 0 ? outer.length : holes[i - 1].length;
    return ring.length === length ? ring : ring.slice(0, length);
  });
  return snapshot;
}

function resolveHeights(visualizer, rings, options) {
  const top = [];
  const bottom = options.extruded ? [] : undefined;
  let outside = false;
  for (let ringIndex = 0; ringIndex < rings.length; ringIndex++) {
    const ring = rings[ringIndex];
    for (let i = 0; i < ring.length; i++) {
      const source = ring[i];
      const topInput = options.perPositionHeight
        ? source
        : new Cartesian3(source.x, source.y, options.height);
      const topPosition = SceneGISPlanarPositionResolver.resolve(
        visualizer._world,
        topInput,
        options.ground ? HeightReference.NONE : options.heightReference,
        scratchResolved,
      );
      if (topPosition === undefined) {
        outside = true;
        top.push(undefined);
      } else {
        top.push(Cartesian3.clone(topPosition));
      }
      if (bottom !== undefined) {
        const bottomPosition = SceneGISPlanarPositionResolver.resolve(
          visualizer._world,
          new Cartesian3(source.x, source.y, options.extrudedHeight),
          options.ground
            ? HeightReference.NONE
            : options.extrudedHeightReference,
          scratchResolved,
        );
        if (bottomPosition === undefined) {
          outside = true;
          bottom.push(undefined);
        } else {
          bottom.push(Cartesian3.clone(bottomPosition));
        }
      }
    }
  }
  if (!outside && bottom !== undefined) {
    for (let i = 0; i < top.length; i++) {
      if (bottom[i].z > top[i].z) {
        throw new DeveloperError(
          "extrudedHeight must not exceed the top height.",
        );
      }
    }
  }
  return { top, bottom, outside };
}

function inputsChanged(item) {
  return (
    item.source !== undefined &&
    !inputs.sameHierarchy(item.source, item.geometry.snapshot)
  );
}

function resolveGeometry(visualizer, item, hierarchy, options) {
  const previous = item.geometry;
  item.source = hierarchy;
  const sameTopology =
    previous && inputs.sameHierarchy(hierarchy, previous.snapshot);
  if (
    sameTopology &&
    previous.height === options.height &&
    previous.extrudedHeight === options.extrudedHeight &&
    previous.perPositionHeight === options.perPositionHeight &&
    previous.heightReference === options.heightReference &&
    previous.extrudedHeightReference === options.extrudedHeightReference
  ) {
    return previous;
  }
  // Height animation does not change ring intersections or containment.
  const snapshot = sameTopology
    ? previous.snapshot
    : snapshotHierarchy(hierarchy);
  const rings = snapshot.rings;
  const resolved = resolveHeights(visualizer, rings, options);
  const geometry = {
    ...options,
    snapshot,
    outside: resolved.outside,
  };
  if (!resolved.outside) {
    const allWorldPositions =
      resolved.bottom === undefined
        ? resolved.top
        : [...resolved.top, ...resolved.bottom];
    const boundingSphere = BoundingSphere.fromPoints(allWorldPositions);
    if (
      !Number.isFinite(boundingSphere.center.x) ||
      !Number.isFinite(boundingSphere.center.y) ||
      !Number.isFinite(boundingSphere.center.z) ||
      !Number.isFinite(boundingSphere.radius)
    ) {
      throw new DeveloperError("The derived bounding sphere must be finite.");
    }
    const topRings = [];
    let offset = 0;
    for (let i = 0; i < rings.length; i++) {
      topRings.push(resolved.top.slice(offset, offset + rings[i].length));
      offset += rings[i].length;
    }

    geometry.topRings = topRings;
    geometry.bottomPositions = resolved.bottom;
    geometry.boundingSphere = boundingSphere;
  }
  item.geometry = geometry;
  return geometry;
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
  const hierarchy = optional(graphic._hierarchy, time);
  if (hierarchy === undefined) {
    item.source = undefined;
    item.geometry = undefined;
    return { missing: true };
  }
  const perPositionHeight = value(graphic._perPositionHeight, time, false);
  const height = value(graphic._height, time, 0.0);
  const heightReference = value(
    graphic._heightReference,
    time,
    HeightReference.NONE,
  );
  if (typeof perPositionHeight !== "boolean" || !Number.isFinite(height)) {
    throw new DeveloperError("perPositionHeight and height must be valid.");
  }
  if (perPositionHeight && heightReference !== HeightReference.NONE) {
    throw new DeveloperError(
      "heightReference must be NONE with perPositionHeight.",
    );
  }
  const extrudedHeight = optional(graphic._extrudedHeight, time);
  if (extrudedHeight !== undefined && !Number.isFinite(extrudedHeight)) {
    throw new DeveloperError("extrudedHeight must be finite when defined.");
  }
  const extrudedHeightReference = value(
    graphic._extrudedHeightReference,
    time,
    HeightReference.NONE,
  );
  const usesGround =
    heightReference !== HeightReference.NONE ||
    (extrudedHeight !== undefined &&
      extrudedHeightReference !== HeightReference.NONE);
  if (
    usesGround &&
    (heightReference !== HeightReference.CLAMP_TO_GROUND ||
      extrudedHeight !== undefined)
  ) {
    throw new DeveloperError(
      "Planar ground polygons require a non-extruded CLAMP_TO_GROUND surface.",
    );
  }
  const fill = value(graphic._fill, time, true);
  const outline = value(graphic._outline, time, false);
  const closeTop = value(graphic._closeTop, time, true);
  const closeBottom = value(graphic._closeBottom, time, true);
  if (
    typeof fill !== "boolean" ||
    typeof outline !== "boolean" ||
    typeof closeTop !== "boolean" ||
    typeof closeBottom !== "boolean"
  ) {
    throw new DeveloperError(
      "Polygon visibility and cap flags must be boolean.",
    );
  }
  const fillColor = getFillColor(graphic, time);
  const outlineColor = Color.clone(
    value(graphic._outlineColor, time, Color.BLACK, scratchColor),
  );
  validateFiniteColor("outlineColor", outlineColor);
  const outlineWidth = value(graphic._outlineWidth, time, 1.0);
  if (!Number.isFinite(outlineWidth) || outlineWidth < 0) {
    throw new DeveloperError(
      "outlineWidth must be a finite nonnegative number.",
    );
  }
  const geometry = resolveGeometry(visualizer, item, hierarchy, {
    perPositionHeight,
    height,
    heightReference,
    extruded: extrudedHeight !== undefined,
    extrudedHeight,
    extrudedHeightReference,
    ground: usesGround,
  });
  const effectiveFill = fill && fillColor.alpha > 0;
  const effectiveOutline =
    outline && outlineWidth > 0 && outlineColor.alpha > 0;
  if (
    !entity.isShowing ||
    !entity.isAvailable(time) ||
    !value(graphic._show, time, true) ||
    geometry.outside ||
    !(effectiveFill || effectiveOutline)
  ) {
    return { shown: false };
  }
  const stRotation = value(graphic._stRotation, time, 0);
  if (!Number.isFinite(stRotation)) {
    throw new DeveloperError("stRotation must be finite.");
  }
  const material = getPlanarFillMaterial(graphic, time);
  return {
    shown: true,
    material,
    stRotation,
    shadows: validatePlanarShadowMode(
      value(graphic._shadows, time, ShadowMode.DISABLED),
    ),
    geometryKey: geometry,
    boundingSphere: geometry.boundingSphere,
    fill: effectiveFill,
    outline: effectiveOutline,
    fillColor,
    condition: distanceDisplayCondition,
    ground: usesGround,
    heightReference,
    extrudedHeightReference,
    closeTop,
    closeBottom,
    outlineColor,
    outlineWidth,
  };
}

function createOwner(visualizer, item, state) {
  const { topRings, bottomPositions } = state.geometryKey;
  const { heightReference, extrudedHeightReference, outline, outlineWidth } =
    state;
  const outlinePositions = [];
  const outlineReferences = [];
  if (outline && outlineWidth > 0.0) {
    let offset = 0;
    for (let i = 0; i < topRings.length; i++) {
      const topRing = topRings[i];
      const length = topRing.length;
      outlinePositions.push([...topRing, topRing[0]]);
      outlineReferences.push(heightReference);
      if (bottomPositions !== undefined) {
        const bottomRing = bottomPositions.slice(offset, offset + length);
        outlinePositions.push([...bottomRing, bottomRing[0]]);
        outlineReferences.push(extrudedHeightReference);
        for (let j = 0; j < length; j++) {
          if (!Cartesian3.equals(topRing[j], bottomRing[j])) {
            outlinePositions.push([topRing[j], bottomRing[j]]);
            outlineReferences.push([heightReference, extrudedHeightReference]);
          }
        }
      }
      offset += length;
    }
  }

  const owner = new SceneGISPlanarPrimitiveOwner(visualizer._primitives);
  const distanceAttributes =
    state.condition === undefined
      ? {}
      : {
          distanceDisplayCondition:
            SceneGISPlanarDistanceDisplayCondition.createAttribute(
              state.condition,
            ),
        };
  let fillPrimitive;
  try {
    if (state.fill) {
      const PrimitiveType = state.ground
        ? SceneGISPlanarGroundPrimitive
        : SceneGISPlanarPrimitive;
      fillPrimitive = new PrimitiveType({
        ...(state.ground
          ? {
              world: visualizer._world,
            }
          : {}),
        geometry: new SceneGISPlanarPolygonGeometry({
          stRotation: state.stRotation,
          positions: topRings[0],
          holes: topRings.slice(1),
          bottomPositions: bottomPositions,
          closeTop: state.closeTop,
          closeBottom: state.closeBottom,
        }),
        appearance: createPlanarFillAppearance(owner, state, {
          flat: true,
          translucent: state.fillColor.alpha < 1.0,
          closed: false,
        }),
        attributes: {
          ...distanceAttributes,
          color: ColorGeometryInstanceAttribute.fromColor(state.fillColor),
        },
        id: item.entity,
      });
      owner.add(fillPrimitive);
    }
    const outlinePrimitives = [];
    for (let i = 0; i < outlinePositions.length; i++) {
      const material = owner.ownMaterial(
        Material.fromType(Material.ColorType, {
          color: Color.clone(state.outlineColor),
        }),
      );
      const groundReference = outlineReferences[i];
      const endpointReferences = Array.isArray(groundReference)
        ? groundReference
        : undefined;
      const usesGround = endpointReferences
        ? endpointReferences.some(
            (reference) => reference !== HeightReference.NONE,
          )
        : groundReference !== HeightReference.NONE;
      const PrimitiveType = usesGround
        ? SceneGISPlanarGroundPrimitive
        : SceneGISPlanarPrimitive;
      const primitive = new PrimitiveType({
        ...(usesGround
          ? {
              world: visualizer._world,
            }
          : {}),
        geometry: new SceneGISPlanarPolylineGeometry({
          positions: outlinePositions[i],
          width: state.outlineWidth,
        }),
        appearance: new PolylineMaterialAppearance({
          material,
          translucent: state.outlineColor.alpha < 1.0,
        }),
        attributes: distanceAttributes,
        id: item.entity,
      });
      owner.add(primitive);
      outlinePrimitives.push(primitive);
    }
    owner.fillPrimitive = fillPrimitive;
    owner.outlinePrimitives = outlinePrimitives;
    initializePlanarFillState(owner, state);
    owner.boundingSphere = BoundingSphere.clone(state.boundingSphere);
    owner.setShadows(state.shadows);
    owner.shown = true;
    return owner;
  } catch (error) {
    owner.destroy();
    throw error;
  }
}

const adapter = {
  names: ["polygon"],
  geometryProperties: [
    "arcType",
    "classificationType",
    "closeBottom",
    "closeTop",
    "extrudedHeight",
    "extrudedHeightReference",
    "granularity",
    "height",
    "heightReference",
    "hierarchy",
    "perPositionHeight",
    "textureCoordinates",
    "zIndex",
  ],
  inputsChanged,
  groundBounds: true,
  computeState,
  createOwner,
  applyState,
};

/** @private */
class SceneGISPlanarPolygonVisualizer extends SceneGISPlanarGeometryVisualizer {
  constructor(world, scene, entityCollection, primitiveCollection) {
    super(world, scene, entityCollection, primitiveCollection, adapter);
  }
}

export default SceneGISPlanarPolygonVisualizer;
