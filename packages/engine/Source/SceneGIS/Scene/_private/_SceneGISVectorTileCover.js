import refine from "./_SceneGISVectorTileRefinement.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Intersect from "../../../Core/Intersect.js";
import Matrix3 from "../../../Core/Matrix3.js";
import OrientedBoundingBox from "../../../Core/OrientedBoundingBox.js";
import SceneGISVectorTileCoordinates from "../../Core/SceneGISVectorTileCoordinates.js";
import SceneGISPlanarQuadtree from "./_SceneGISPlanarQuadtree.js";

const scratchPixelSize = new Cartesian2();
const scratchBox = new OrientedBoundingBox();
const scratchScale = new Cartesian3();
const scratchLodTile = {
  extent: undefined,
  minimumHeight: 0,
  maximumHeight: 0,
};

function visible(frameState, bounds, heights) {
  Cartesian3.fromElements(
    bounds.minimumX + bounds.width * 0.5,
    bounds.minimumY + bounds.height * 0.5,
    heights ? (heights.x + heights.y) * 0.5 : 0,
    scratchBox.center,
  );
  Cartesian3.fromElements(
    bounds.width * 0.5,
    bounds.height * 0.5,
    heights ? (heights.y - heights.x) * 0.5 : 0,
    scratchScale,
  );
  Matrix3.fromScale(scratchScale, scratchBox.halfAxes);
  return (
    frameState.cullingVolume.computeVisibility(scratchBox) !== Intersect.OUTSIDE
  );
}

function selectLevel(frameState, scheme, level, limit, heights) {
  const tiles = [];
  const stack = [{ x: 0, y: 0, level: 0 }];
  while (stack.length > 0) {
    const tile = stack.pop();
    const bounds = scheme.tileXYToExtent(tile.x, tile.y, tile.level);
    if (!visible(frameState, bounds, heights)) {
      continue;
    }
    if (tile.level === level) {
      tiles.push({ ...tile, bounds, key: `${tile.level}/${tile.x}/${tile.y}` });
      if (tiles.length > limit) {
        return undefined;
      }
    } else {
      const x = tile.x * 2;
      const y = tile.y * 2;
      const childLevel = tile.level + 1;
      stack.push(
        { x: x + 1, y: y + 1, level: childLevel },
        { x, y: y + 1, level: childLevel },
        { x: x + 1, y, level: childLevel },
        { x, y, level: childLevel },
      );
    }
  }
  return tiles;
}

function screenSpaceError(frameState, tile, maximumDistance, heights, height) {
  scratchLodTile.extent = tile.bounds;
  scratchLodTile.minimumHeight = heights?.x ?? 0;
  scratchLodTile.maximumHeight = heights?.y ?? 0;
  // Vector sources use a canonical 512-pixel tile, independent of MVT extent.
  return SceneGISPlanarQuadtree.computeScreenSpaceError(
    frameState,
    scratchLodTile,
    tile.bounds.width / 512,
    maximumDistance,
    height,
  );
}

function selectAdaptive(
  frameState,
  source,
  limit,
  maximumTiltedTileDistance,
  heights,
  height,
) {
  const maximumDistance =
    SceneGISPlanarQuadtree.computeMaximumTiltedTileDistance(
      frameState,
      maximumTiltedTileDistance,
    );
  const scheme = source.tilingScheme;
  const roots = selectLevel(
    frameState,
    scheme,
    source.minimumLevel,
    limit,
    heights,
  );
  if (roots === undefined) {
    return undefined;
  }
  function measure(tile) {
    return screenSpaceError(frameState, tile, maximumDistance, heights, height);
  }
  return refine(
    roots,
    limit,
    source.maximumLevel,
    (x, y, level) => {
      const bounds = scheme.tileXYToExtent(x, y, level);
      if (visible(frameState, bounds, heights)) {
        return { x, y, level, bounds, key: `${level}/${x}/${y}` };
      }
    },
    measure,
  );
}

/** Bounded, coordinate-neutral planar view selection independent of terrain tiles. @private */
const SceneGISVectorTileCover = {};

SceneGISVectorTileCover.computeZoom = function (
  frameState,
  rootWidth,
  viewport = frameState.context,
) {
  const { drawingBufferWidth, drawingBufferHeight } = viewport;
  const camera = frameState.camera;
  const position = camera.positionWC;
  const direction = camera.directionWC;
  if (
    position.z === 0 ||
    direction.z === 0 ||
    position.z * direction.z >= 0 ||
    drawingBufferHeight === 0 ||
    drawingBufferWidth === 0
  ) {
    return undefined;
  }
  // Measure at the forward reference-plane target. The point directly below
  // the camera has a different eye depth when pitched (sin(pitch)^2 as large).
  const distance = -position.z / direction.z;
  // The eye distance is already known. A round trip through a large world-space
  // target and Camera.getPixelSize adds translation/heading roundoff to zoom.
  const pixelSize = camera.frustum.getPixelDimensions(
    drawingBufferWidth,
    drawingBufferHeight,
    distance,
    frameState.pixelRatio,
    scratchPixelSize,
  );
  const zoom = SceneGISVectorTileCoordinates.computeStyleZoom(
    rootWidth,
    Math.max(pixelSize.x, pixelSize.y),
  );
  // Mercator camera subtraction can turn an exact z16 orbit into 15.9999999999999,
  // changing integer layout and minzoom gates without an actual zoom gesture.
  const integer = Math.round(zoom);
  return Math.abs(zoom - integer) < 1e-10 ? integer : zoom;
};

SceneGISVectorTileCover.select = function (
  frameState,
  source,
  limit,
  maximumTiltedTileDistance = Infinity,
  heights,
  viewport = frameState.context,
) {
  const tiles = selectAdaptive(
    frameState,
    source,
    limit,
    maximumTiltedTileDistance,
    heights,
    frameState._sceneGISObserverViewport ?? viewport.drawingBufferHeight,
  );
  if (tiles !== undefined) {
    return tiles;
  }
  throw new DeveloperError(
    "The visible source cover at minimumLevel exceeds maximumVisibleTiles.",
  );
};

export default SceneGISVectorTileCover;
