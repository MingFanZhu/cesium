import Cartesian2 from "../../../Core/Cartesian2.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Pass from "../../../Renderer/Pass.js";
import ShadowMode from "../../../Scene/ShadowMode.js";
import SceneGISPlanarImagery from "./_SceneGISPlanarImagery.js";
import PlanarImageryLayout from "./_SceneGISPlanarImageryLayout.js";
import PlanarImageryPages from "./_SceneGISPlanarImageryPages.js";
import SceneGISPlanarQuadtree from "./_SceneGISPlanarQuadtree.js";
import SceneGISPlanarTerrain from "./_SceneGISPlanarTerrain.js";
import SceneGISPlanarTerrainQuery from "./_SceneGISPlanarTerrainQuery.js";
import SceneGISPlanarClipping from "./_SceneGISPlanarClipping.js";
import SurfaceCommands from "./_SceneGISPlanarSurfaceCommands.js";

const unitQuad = new Float32Array([
  -0.5, -0.5, 0.0, 0.5, -0.5, 0.0, -0.5, 0.5, 0.0, 0.5, 0.5, 0.0,
]);
const scratchTileCoordinates = new Cartesian2();

/**
 * Owns planar tile selection and shared rendering resources.
 *
 * @alias SceneGISPlanarSurface
 * @constructor
 * @private
 *
 * @param {SceneGISPlanarTilingScheme} tilingScheme The canonical tiling scheme.
 */
function SceneGISPlanarSurface(tilingScheme, imageryLayers) {
  this._quadtree = new SceneGISPlanarQuadtree(tilingScheme);
  this._imageryLayers = imageryLayers;
  this._imagery = new SceneGISPlanarImagery(imageryLayers, (callback) =>
    this._quadtree.forEachTile(callback),
  );
  this._terrain = undefined;
  this._clipping = undefined;
  this._clippingEnabled = false;
  imageryLayers._changeListener = (type, layer, property) => {
    if (
      layer.show &&
      (type === "added" || (type === "changed" && property === "show"))
    ) {
      this._tilesLoaded = false;
    }
    if (
      type === "removed" ||
      (type === "changed" && property === "show" && !layer.show)
    ) {
      this._renderCommands.length = 0;
      releaseImageryPages(this);
      this._imageryLayout = undefined;
      SurfaceCommands.releaseStaleGroupedShaders(this);
      this._imagery.releaseLayer(layer);
    }
  };
  this._context = undefined;
  this._vertexArray = undefined;
  this._shaderProgram = undefined;
  this._shaderPrograms = new Map();
  this._materialShaderSources = new Map();
  this._groupedShaderLayouts = undefined;
  this._imageryLayout = undefined;
  this._imageryPages = undefined;
  this._publishedMaterial = undefined;
  this._publishedMaterialSource = undefined;
  this._transparentTexture = undefined;
  this._renderState = undefined;
  this._translucentRenderState = undefined;
  this._baseColor = undefined;
  this._opacity = 1.0;
  this._lambertDiffuseMultiplier = 0.9;
  this._environmentLighting = undefined;
  this._frameNumber = -1;
  this._renderedFrameNumber = -1;
  this._renderCommands = [];
  this._terrainQuerySnapshot = [];
  this._terrainQuerySnapshotCount = 0;
  this._shownLayers = [];
  this._tilesLoaded = true;
  this._destroyed = false;
  this._unitQuad = unitQuad;
  this._debug = {
    createdBuffers: 0,
    createdVertexArrays: 0,
    createdShaders: 0,
    createdTextures: 0,
    createdCommands: 0,
    submittedCommands: 0,
    depthSubmittedCommands: 0,
    pickSubmittedCommands: 0,
    destroyedVertexArrays: 0,
    destroyedBuffers: 0,
    destroyedShaders: 0,
    destroyedTextures: 0,
  };
}

Object.defineProperties(SceneGISPlanarSurface.prototype, {
  tilesLoaded: {
    get: function () {
      return this._tilesLoaded && this._imagery.tilesLoaded;
    },
  },
});

SceneGISPlanarSurface.prototype.setTerrainProvider = function (
  provider,
  geometricErrors,
) {
  this._renderCommands.length = 0;
  this.invalidateTerrainQuerySnapshot();
  releaseImageryPages(this);
  this._imageryLayout = undefined;
  SurfaceCommands.releaseStaleGroupedShaders(this);
  if (!defined(this._terrain)) {
    this._terrain = new SceneGISPlanarTerrain(
      (callback) => this._quadtree.forEachTile(callback),
      (x, y, level) => this._quadtree.getOrCreateTile(x, y, level),
    );
  }
  this._terrain.setProvider(provider, geometricErrors);
  this._quadtree.setHeightRange(
    Math.min(0.0, provider.minimumHeight),
    Math.max(0.0, provider.maximumHeight),
  );
  this._tilesLoaded = this._terrain.tilesLoaded && this._imagery.tilesLoaded;
};

SceneGISPlanarSurface.prototype.invalidateTerrainQuerySnapshot = function () {
  for (let i = 0; i < this._terrainQuerySnapshotCount; ++i) {
    const entry = this._terrainQuerySnapshot[i];
    if (!defined(entry)) {
      continue;
    }
    entry.tile = undefined;
    entry.content = undefined;
    entry.mesh = undefined;
    entry.source = undefined;
    entry.revision = undefined;
    entry.key = undefined;
  }
  this._terrainQuerySnapshotCount = 0;
};

SceneGISPlanarSurface.prototype.getTerrainHeight = function (
  position,
  maximumLevel,
) {
  for (let level = maximumLevel; level >= 0; --level) {
    const coordinates = this._quadtree._tilingScheme.positionToTileXY(
      position,
      level,
      scratchTileCoordinates,
    );
    if (!defined(coordinates)) {
      return undefined;
    }
    const tile = this._quadtree.getTile(coordinates.x, coordinates.y, level);
    const content = tile?.terrainEntry?.activeContent;
    if (defined(content?.mesh) || content?.source === "ZERO") {
      return SceneGISPlanarTerrainQuery.getHeight(
        tile,
        content,
        position.x,
        position.y,
      );
    }
  }
  return undefined;
};

SceneGISPlanarSurface.prototype.pickTerrain = function (ray, result) {
  return SceneGISPlanarTerrainQuery.pick(
    this._terrainQuerySnapshot,
    this._terrainQuerySnapshotCount,
    ray,
    result,
    this._clipping,
  );
};

function validateContext(surface, context) {
  if (defined(surface._context) && surface._context !== context) {
    throw new DeveloperError(
      "SceneGISPlanarWorld cannot render with more than one Context.",
    );
  }
}

function releaseImageryPages(surface) {
  surface._imageryPages?.destroy();
  surface._imageryPages = undefined;
}

function getShownLayers(surface) {
  const result = surface._shownLayers;
  result.length = 0;
  const collection = surface._imageryLayers;
  for (let i = 0; i < collection.length; ++i) {
    const layer = collection.get(i);
    if (layer.show) {
      result.push(layer);
    }
  }
  return result;
}

function selectObservers(
  surface,
  frameState,
  maximumLevel,
  maximumScreenSpaceError,
) {
  const tree = surface._quadtree;
  const views = [];
  for (const observer of frameState._sceneGISObservers ?? []) {
    if (
      !observer.terrain ||
      observer.world._surface !== surface ||
      surface._opacity < 1
    ) {
      continue;
    }
    const view = (observer.terrainView ??= {
      quadtree: tree.createObserverView(),
      commandStates: new WeakMap(),
      ready: false,
    });
    const selection = view.quadtree;
    selection._minimumHeight = tree._minimumHeight;
    selection._maximumHeight = tree._maximumHeight;
    selection.beginFrame(frameState.frameNumber);
    selection.selectTiles(
      {
        context: frameState.context,
        camera: observer.camera,
        cullingVolume: observer.cullingVolume,
        pixelRatio: 1,
        _sceneGISObserverViewport: observer.resolution,
      },
      maximumLevel,
      maximumScreenSpaceError,
      surface._terrain?.geometricErrors,
    );
    for (const key of selection._protectedKeys) {
      tree._protectedKeys.add(key);
    }
    views.push(view);
  }
  return views;
}

function prepareTerrain(surface, frameState, observerViews) {
  const loadTiles = surface._quadtree.getLoadTiles();
  let preparedLoads = loadTiles;
  let directTiles = surface._quadtree._directTiles;
  if (observerViews.length) {
    const combinedLoads = new Set(loadTiles);
    directTiles = new Set(directTiles);
    for (const view of observerViews) {
      for (const tile of view.quadtree.getLoadTiles()) {
        combinedLoads.add(tile);
      }
      for (const tile of view.quadtree._directTiles) {
        directTiles.add(tile);
      }
    }
    preparedLoads = combinedLoads;
  }
  surface._terrain?.prepare(
    frameState.context,
    preparedLoads,
    directTiles,
    frameState.frameNumber,
  );
  for (const view of observerViews) {
    const selection = view.quadtree;
    view.error = surface._terrain?.getAnalysisError(selection.getLoadTiles());
    view.ready = selection._idealTiles.every(
      (tile) => !surface._terrain || surface._terrain.isAnalysisReady(tile),
    );
    view.tiles = selection.resolveRenderTiles(
      (tile) => !surface._terrain || surface._terrain.isAnalysisReady(tile),
    );
    for (const key of selection._protectedKeys) {
      surface._quadtree._protectedKeys.add(key);
    }
  }
  return surface._quadtree.resolveRenderTiles((tile) =>
    defined(surface._terrain) ? surface._terrain.isRenderable(tile) : true,
  );
}

function updateImageryPages(surface, context, tiles, imageryLayout) {
  if (imageryLayout && tiles.length !== 0) {
    try {
      surface._imageryPages ??= new PlanarImageryPages(context);
      surface._imageryPages.update(tiles, imageryLayout.slots);
    } catch (error) {
      // No commands have been published. A failed batch can contain partial writes.
      releaseImageryPages(surface);
      surface._imageryLayout = undefined;
      SurfaceCommands.releaseStaleGroupedShaders(surface);
      throw error;
    }
  } else {
    releaseImageryPages(surface);
  }
  surface._imageryLayout = imageryLayout;
  SurfaceCommands.releaseStaleGroupedShaders(surface, imageryLayout);
}

function publishTerrainSnapshot(surface, frameState, tiles) {
  if (!defined(surface._terrain)) {
    return;
  }
  const snapshot = surface._terrainQuerySnapshot;
  let count = 0;
  for (const tile of tiles) {
    const content = tile.terrainEntry?.activeContent;
    if (!defined(content)) {
      continue;
    }
    const credits = content.terrainData?.credits;
    if (defined(credits)) {
      for (const credit of credits) {
        frameState.creditDisplay.addCreditToNextFrame(credit);
      }
    }
    const entry = (snapshot[count] ??= {});
    entry.tile = tile;
    entry.content = content;
    entry.mesh = content.mesh;
    entry.source = content.source;
    entry.revision = content.revision;
    entry.key = tile.key;
    ++count;
  }
  surface._terrainQuerySnapshotCount = count;
}

SceneGISPlanarSurface.prototype.beginFrame = function (frameState) {
  validateContext(this, frameState.context);
  if (this._frameNumber === frameState.frameNumber) {
    return;
  }
  this._frameNumber = frameState.frameNumber;
  this._renderedFrameNumber = -1;
  this._debug.submittedCommands = 0;
  this._quadtree.beginFrame(frameState.frameNumber);
};

SceneGISPlanarSurface.prototype.render = function (
  frameState,
  maximumLevel,
  maximumScreenSpaceError,
  baseColor,
  enableLighting = false,
  lambertDiffuseMultiplier = 0.9,
  material,
  maximumTiltedTileDistance = Infinity,
  opacity = 1.0,
  clippingPlanes,
  clippingPolygons,
  shadows = ShadowMode.RECEIVE_ONLY,
) {
  validateContext(this, frameState.context);
  const passes = frameState.passes;
  const pickReplay = passes.pick && !passes.render;
  if (pickReplay) {
    if (
      frameState.context.drawingBufferWidth === 0 ||
      frameState.context.drawingBufferHeight === 0
    ) {
      return;
    }
    for (const command of this._renderCommands) {
      // Terrain has no feature ID. A translucent color must not overwrite the
      // ID of an object visible through it; explicit depth picking still replays it.
      if (command.pass === Pass.TRANSLUCENT && !passes.depth) {
        continue;
      }
      frameState.commandList.push(command);
      if (passes.depth) {
        ++this._debug.depthSubmittedCommands;
      } else {
        ++this._debug.pickSubmittedCommands;
      }
    }
    return;
  }
  if (!passes.render || this._renderedFrameNumber === frameState.frameNumber) {
    return;
  }
  if (
    frameState.context.drawingBufferWidth === 0 ||
    frameState.context.drawingBufferHeight === 0
  ) {
    this.invalidateTerrainQuerySnapshot();
    this._tilesLoaded = true;
    return;
  }
  if (defined(material) && material.isDestroyed()) {
    throw new DeveloperError(
      "SceneGISPlanarWorld.material must be an undestroyed Material.",
    );
  }
  const materialSamplerCount = defined(material)
    ? SurfaceCommands.countMaterialSamplers(material.shaderSource)
    : 0;
  const shownLayers = getShownLayers(this);
  const environmentLighting = frameState._sceneGISPlanarLighting;
  const advancedLighting = environmentLighting?.active === true;
  const clippingEnabled = SceneGISPlanarClipping.isEnabled(
    clippingPlanes,
    clippingPolygons,
  );
  const capacity = PlanarImageryLayout.getImageryCapacity(
    this,
    frameState,
    shownLayers.length,
    materialSamplerCount,
    enableLighting,
    opacity,
    clippingEnabled,
    shadows,
  );
  const imageryLayout = PlanarImageryLayout.selectPages(
    frameState.context,
    shownLayers,
    capacity,
    this._imageryLayout,
  );
  if (defined(material)) {
    material.update(frameState.context);
    SurfaceCommands.preflightMaterialShaders(
      this,
      frameState.context,
      shownLayers.length,
      enableLighting,
      material.shaderSource,
      advancedLighting,
      opacity < 1.0,
      clippingEnabled,
      imageryLayout,
    );
  }
  if (clippingEnabled || this._clipping) {
    this._clipping ??= new SceneGISPlanarClipping(
      this._quadtree._tilingScheme.coordinateSystem.extent,
    );
    this._clipping.update(frameState.context, clippingPlanes, clippingPolygons);
  }
  this._clippingEnabled = clippingEnabled;
  this.invalidateTerrainQuerySnapshot();
  this._renderedFrameNumber = frameState.frameNumber;
  this._renderCommands.length = 0;
  this._baseColor = baseColor;
  this._opacity = opacity;
  this._lambertDiffuseMultiplier = lambertDiffuseMultiplier;
  this._environmentLighting = environmentLighting;
  this._shadows = shadows;
  const desiredTiles = this._quadtree.selectTiles(
    frameState,
    maximumLevel,
    maximumScreenSpaceError,
    this._terrain?.geometricErrors,
    maximumTiltedTileDistance,
  );
  const observerViews = selectObservers(
    this,
    frameState,
    maximumLevel,
    maximumScreenSpaceError,
  );
  if (desiredTiles.length === 0 && observerViews.length === 0) {
    releaseImageryPages(this);
    this._imageryLayout = imageryLayout;
    SurfaceCommands.releaseStaleGroupedShaders(this, imageryLayout);
    SurfaceCommands.publishMaterial(this, material);
    this._tilesLoaded = true;
    return;
  }
  SurfaceCommands.ensureResources(this, frameState.context, shownLayers.length);
  const tiles = prepareTerrain(this, frameState, observerViews);
  this._imagery.prepare(
    frameState.context,
    tiles,
    shownLayers,
    frameState.frameNumber,
    this._transparentTexture,
  );
  this._tilesLoaded =
    (!defined(this._terrain) ||
      (observerViews.length
        ? this._terrain.areTilesLoaded(
            this._quadtree.getLoadTiles(),
            this._quadtree._directTiles,
          )
        : this._terrain.tilesLoaded)) &&
    (shownLayers.length === 0 || this._imagery.tilesLoaded);
  const terrainProvider = this._terrain?.provider;
  if (defined(terrainProvider?.credit)) {
    frameState.creditDisplay.addCreditToNextFrame(terrainProvider.credit);
  }
  for (const layer of shownLayers) {
    if (defined(layer.imageryProvider.credit)) {
      frameState.creditDisplay.addCreditToNextFrame(
        layer.imageryProvider.credit,
      );
    }
  }
  updateImageryPages(this, frameState.context, tiles, imageryLayout);
  SurfaceCommands.submit(
    this,
    frameState,
    tiles,
    shownLayers.length,
    enableLighting,
    material,
    advancedLighting,
    imageryLayout,
  );
  publishTerrainSnapshot(this, frameState, tiles);
  SurfaceCommands.publishMaterial(this, material);
};

/** Emits observer-only commands borrowing current terrain geometry. @private */
SceneGISPlanarSurface.prototype.appendObserverCommands = function (
  observer,
  frameState,
) {
  const view = observer.terrainView;
  if (!view || this._opacity < 1) {
    return;
  }
  SurfaceCommands.submit(
    this,
    frameState,
    view.tiles ?? [],
    0,
    false,
    this._publishedMaterial,
    false,
    undefined,
    view.commandStates,
  );
};

SceneGISPlanarSurface.prototype.endFrame = function (tileCacheSize) {
  this._quadtree.trim(tileCacheSize);
};

SceneGISPlanarSurface.prototype.isDestroyed = function () {
  return this._destroyed;
};

SceneGISPlanarSurface.prototype.destroy = function () {
  if (this._destroyed) {
    return;
  }
  this._imageryLayers._changeListener = undefined;
  releaseImageryPages(this);
  this._clipping?.destroy();
  this._clipping = undefined;
  this._terrain?.destroy();
  this._terrain = undefined;
  this._imagery.destroy();
  this._quadtree.destroy();
  SurfaceCommands.destroy(this);
  this._imageryLayout = undefined;
  this._renderCommands.length = 0;
  this._terrainQuerySnapshot.length = 0;
  this._terrainQuerySnapshotCount = 0;
  this._context = undefined;
  this._destroyed = true;
};

export default SceneGISPlanarSurface;
