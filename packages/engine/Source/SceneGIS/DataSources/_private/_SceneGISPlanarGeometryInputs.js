import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";

// ConstantProperty can return a caller-owned array. Compare its contents even
// when no definitionChanged event was raised, including each ring boundary.
function sameArray(values, snapshot, type) {
  if (values === undefined || snapshot === undefined) {
    return values === snapshot;
  }
  if (!Array.isArray(values) || values.length !== snapshot.length) {
    return false;
  }
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (
      type
        ? !(value instanceof type) || !type.equals(value, snapshot[i])
        : value !== snapshot[i]
    ) {
      return false;
    }
  }
  return true;
}

function samePositions(values, snapshot) {
  return sameArray(values, snapshot, Cartesian3);
}

function clonePositions(positions) {
  return positions.map((position) => Cartesian3.clone(position));
}

function sameHierarchy(hierarchy, snapshot) {
  if (
    !hierarchy ||
    !snapshot ||
    !samePositions(hierarchy.positions, snapshot.positions)
  ) {
    return false;
  }
  const holes = hierarchy.holes;
  if (
    (holes !== undefined && holes !== null && !Array.isArray(holes)) ||
    (holes?.length ?? 0) !== snapshot.holes.length
  ) {
    return false;
  }
  for (let i = 0; i < snapshot.holes.length; i++) {
    if (
      holes[i]?.holes?.length ||
      !samePositions(holes[i]?.positions, snapshot.holes[i])
    ) {
      return false;
    }
  }
  return true;
}

function cloneHierarchy(hierarchy) {
  return {
    positions: clonePositions(hierarchy.positions),
    holes: (hierarchy.holes ?? []).map((hole) =>
      clonePositions(hole.positions),
    ),
  };
}

function sameRoute(source, snapshot) {
  return (
    source.cornerType === snapshot.cornerType &&
    source.granularity === snapshot.granularity &&
    source.height === snapshot.height &&
    source.extrudedHeight === snapshot.extrudedHeight &&
    source.heightReference === snapshot.heightReference &&
    source.extrudedHeightReference === snapshot.extrudedHeightReference &&
    source.width === snapshot.width &&
    samePositions(source.positions, snapshot.positions) &&
    sameArray(source.shape, snapshot.shape, Cartesian2) &&
    sameArray(source.minimumHeights, snapshot.minimumHeights) &&
    sameArray(source.maximumHeights, snapshot.maximumHeights)
  );
}

function cloneRoute(source) {
  return {
    ...source,
    positions: clonePositions(source.positions),
    shape: source.shape?.map((p) => Cartesian2.clone(p)),
    minimumHeights: source.minimumHeights?.slice(),
    maximumHeights: source.maximumHeights?.slice(),
  };
}

/** @private */
const SceneGISPlanarGeometryInputs = {
  samePositions,
  clonePositions,
  sameHierarchy,
  cloneHierarchy,
  sameRoute,
  cloneRoute,
};
export default SceneGISPlanarGeometryInputs;
