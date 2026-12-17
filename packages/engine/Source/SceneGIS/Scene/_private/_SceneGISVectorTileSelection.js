import Cartesian4 from "../../../Core/Cartesian4.js";
import Matrix4 from "../../../Core/Matrix4.js";
import GlobeCover from "./_SceneGISVectorGlobeCover.js";
import PlanarCover from "./_SceneGISVectorTileCover.js";

/** One view and one target cover per distinct source level range. @private */
function VectorTileSelection(sources) {
  this.planes = [];
  this.revision = 0;
  this.groups = new Map();
  for (const state of sources.values()) {
    if (!state.records.length) {
      state.selection = { tiles: [] };
      continue;
    }
    // The layer validates that all sources use the same tiling scheme.
    const source = state.source;
    const key = `${source.minimumLevel}/${source.maximumLevel}`;
    let group = this.groups.get(key);
    if (!group) {
      group = { source, tiles: [] };
      this.groups.set(key, group);
    }
    state.selection = group;
  }
}

function samePlanes(previous, planes) {
  if (previous.length !== planes.length) {
    return false;
  }
  for (let i = 0; i < planes.length; i++) {
    if (!Cartesian4.equals(previous[i], planes[i])) {
      return false;
    }
  }
  return true;
}

VectorTileSelection.prototype.update = function (layer, frameState) {
  const { camera, context, pixelRatio } = frameState;
  const { drawingBufferWidth, drawingBufferHeight } = context;
  const { planes } = frameState.cullingVolume;
  const heights = layer._globe
    ? layer._globeSelectionHeights
    : layer._ground
      ? layer._groundHeights
      : undefined;
  const distance = layer._world.maximumTiltedTileDistance;
  const projection = camera.frustum.projectionMatrix;
  if (
    this.valid &&
    this.drawingBufferWidth === drawingBufferWidth &&
    this.drawingBufferHeight === drawingBufferHeight &&
    this.pixelRatio === pixelRatio &&
    this.observer === frameState._sceneGISObserverViewport &&
    this.minimumHeight === heights?.x &&
    this.maximumHeight === heights?.y &&
    this.distance === distance &&
    Matrix4.equals(this.view, camera.viewMatrix) &&
    Matrix4.equals(this.projection, projection) &&
    samePlanes(this.planes, planes)
  ) {
    return this.zoom;
  }
  this.valid = false;
  this.drawingBufferWidth = drawingBufferWidth;
  this.drawingBufferHeight = drawingBufferHeight;
  this.pixelRatio = pixelRatio;
  this.observer = frameState._sceneGISObserverViewport;
  this.minimumHeight = heights?.x;
  this.maximumHeight = heights?.y;
  this.distance = distance;
  this.view = Matrix4.clone(camera.viewMatrix, this.view);
  this.projection = Matrix4.clone(projection, this.projection);
  this.planes.length = planes.length;
  for (let i = 0; i < planes.length; i++) {
    this.planes[i] = Cartesian4.clone(planes[i], this.planes[i]);
  }

  this.zoom = layer._globe
    ? GlobeCover.computeZoom(layer, frameState, this)
    : PlanarCover.computeZoom(frameState, layer._extent.width, this);
  if (this.zoom === undefined) {
    return undefined;
  }
  for (const group of this.groups.values()) {
    group.tiles = layer._globe
      ? GlobeCover.select(layer, frameState, group.source, this)
      : PlanarCover.select(
          frameState,
          group.source,
          layer._maximumVisibleTiles,
          distance,
          heights,
          this,
        );
  }
  this.valid = true;
  this.revision++;
  return this.zoom;
};

export default VectorTileSelection;
