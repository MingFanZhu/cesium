import Credit from "../../../Core/Credit.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import SceneGISPlanarExtent from "../../Core/SceneGISPlanarExtent.js";
import SceneGISPlanarTilingScheme from "../../Core/SceneGISPlanarTilingScheme.js";
import SceneGISPlanarTileImagery from "./_SceneGISPlanarTileImagery.js";
import SceneGISPlanarImageryCache from "./_SceneGISPlanarImageryCache.js";
import Loader from "./_SceneGISPlanarImageryLoader.js";

export function validateImageryProvider(provider) {
  if (
    !provider ||
    !(provider.tilingScheme instanceof SceneGISPlanarTilingScheme)
  ) {
    throw new DeveloperError(
      "imageryProvider.tilingScheme must be a SceneGISPlanarTilingScheme.",
    );
  }
  if (
    !Number.isInteger(provider.minimumLevel) ||
    provider.minimumLevel < 0 ||
    provider.minimumLevel > provider.maximumLevel
  ) {
    throw new DeveloperError("imageryProvider.minimumLevel is invalid.");
  }
  if (
    provider.coverageExtent !== undefined &&
    !(provider.coverageExtent instanceof SceneGISPlanarExtent)
  ) {
    throw new DeveloperError(
      "imageryProvider.coverageExtent must be a SceneGISPlanarExtent.",
    );
  }
  if (
    !Number.isInteger(provider.maximumLevel) ||
    provider.maximumLevel < 0 ||
    provider.maximumLevel > provider.tilingScheme.maximumSafeLevel
  ) {
    throw new DeveloperError("imageryProvider.maximumLevel is invalid.");
  }
  if (
    !Number.isInteger(provider.tileWidth) ||
    provider.tileWidth <= 0 ||
    !Number.isInteger(provider.tileHeight) ||
    provider.tileHeight <= 0
  ) {
    throw new DeveloperError(
      "imageryProvider tile dimensions must be positive integers.",
    );
  }
  if (typeof provider.hasAlphaChannel !== "boolean") {
    throw new DeveloperError(
      "imageryProvider.hasAlphaChannel must be a boolean.",
    );
  }
  if (
    !(provider.errorEvent instanceof Event) &&
    (!provider.errorEvent ||
      typeof provider.errorEvent.addEventListener !== "function" ||
      typeof provider.errorEvent.raiseEvent !== "function")
  ) {
    throw new DeveloperError(
      "imageryProvider.errorEvent must provide addEventListener and raiseEvent.",
    );
  }
  if (typeof provider.requestImage !== "function") {
    throw new DeveloperError(
      "imageryProvider.requestImage must be a function.",
    );
  }
  if (provider.credit !== undefined && !(provider.credit instanceof Credit)) {
    throw new DeveloperError(
      "imageryProvider.credit must be undefined or a Credit.",
    );
  }
}

/**
 * Owns per-layer imagery caches and surface-tile dependencies.
 *
 * @alias SceneGISPlanarImagery
 * @constructor
 * @private
 */
function SceneGISPlanarImagery() {
  this._runtimes = new Map();
  this._frameRuntimes = [];
  this._releaseTile = this.releaseTile.bind(this);
  this._tilesLoaded = true;
  this._destroyed = false;
  this.State = Loader.State;
  this._loader = new Loader();
  this._debug = {
    createdBindings: 0,
    createdRequests: 0,
    createdTextures: 0,
    destroyedTextures: 0,
    cancelledRequests: 0,
    closedImages: 0,
  };
}

Object.defineProperties(SceneGISPlanarImagery.prototype, {
  tilesLoaded: {
    get: function () {
      return this._tilesLoaded;
    },
  },
});

SceneGISPlanarImagery.prototype._getRuntime = function (layer) {
  let runtime = this._runtimes.get(layer);
  if (!runtime) {
    runtime = new SceneGISPlanarImageryCache(layer, this._debug);
    runtime.removeReloadListener =
      layer.imageryProvider._reloadEvent?.addEventListener(() => {
        runtime.dirty = true;
        this._tilesLoaded = false;
      });
    this._runtimes.set(layer, runtime);
  }
  return runtime;
};

// Keep layer uniforms stable through pick/depth replay. Texture and coverage
// are tile-local; all tiles of a layer share the same display parameters.
function snapshotStyle(layer, style) {
  style.alpha = layer.alpha;
  style.splitDirection = layer.splitDirection;
  style.brightness = layer.brightness;
  style.contrast = layer.contrast;
  style.hue = layer.hue;
  style.saturation = layer.saturation;
  style.gamma = layer.gamma;
  style.applyGamma = style.alpha !== 0.0 && 1.0 / style.gamma !== 1.0;
  const target = layer._colorToAlpha;
  style.colorToAlpha.x = target?.red ?? 0.0;
  style.colorToAlpha.y = target?.green ?? 0.0;
  style.colorToAlpha.z = target?.blue ?? 0.0;
  style.colorToAlpha.w = defined(target) ? 1.0 : 0.0;
  style.colorToAlphaThreshold = layer.colorToAlphaThreshold;
}

SceneGISPlanarImagery.prototype.prepare = function (
  context,
  tiles,
  layers,
  frameNumber,
  transparentTexture,
) {
  this._tilesLoaded = true;
  const loader = this._loader;
  loader.beginFrame(frameNumber);
  const runtimes = this._frameRuntimes;
  runtimes.length = 0;
  for (const layer of layers) {
    if (this._runtimes.get(layer)?.dirty) {
      this.releaseLayer(layer);
    }
    if (tiles.length > 0) {
      const runtime = this._getRuntime(layer);
      snapshotStyle(layer, runtime.style);
      runtimes.push(runtime);
    }
  }
  for (const tile of tiles) {
    if (layers.length === 0) {
      if (tile._imagerySlots) {
        tile._imagerySlots.length = 0;
        tile._imageryApplyGamma = false;
      }
      continue;
    }
    if (!tile.imageryBindings) {
      tile.imageryBindings = new Map();
      tile._imageryRelease = this._releaseTile;
    }
    const slots = (tile._imagerySlots ??= []);
    slots.length = layers.length;
    let applyGamma = false;
    for (let i = 0; i < runtimes.length; ++i) {
      const runtime = runtimes[i];
      const layer = runtime.layer;
      let binding = tile.imageryBindings.get(layer);
      if (!binding) {
        binding = new SceneGISPlanarTileImagery(tile, runtime);
        tile.imageryBindings.set(layer, binding);
        ++this._debug.createdBindings;
      }
      if (binding.desired && binding.selected !== binding.desired) {
        binding.advance(context, loader);
        this._tilesLoaded &&= binding.isSettled();
      }
      const slot = (slots[i] ??= {});
      slot.style = runtime.style;
      slot.texture = binding.selected?.texture ?? transparentTexture;
      slot.translationScale = binding.translationScale;
      slot.coverage = binding.coverage;
      // Match Globe's draw-wide gamma rule, excluding unready images.
      applyGamma ||= defined(binding.selected) && runtime.style.applyGamma;
    }
    tile._imageryApplyGamma = applyGamma;
  }
  runtimes.length = 0;
};

function clearTile(tile) {
  tile.imageryBindings = undefined;
  tile._imageryRelease = undefined;
  tile._imagerySlots.length = 0;
  tile._imageryApplyGamma = false;
}

SceneGISPlanarImagery.prototype.releaseLayer = function (layer) {
  const runtime = this._runtimes.get(layer);
  if (runtime) {
    this._runtimes.delete(layer);
    runtime.destroy();
    // Destruction unregisters each binding from this set as it is visited.
    for (const binding of runtime.bindings) {
      const tile = binding.tile;
      tile.imageryBindings.delete(layer);
      binding.destroy();
      if (tile.imageryBindings.size === 0) {
        clearTile(tile);
      } else {
        // The surface discarded the old publication; drop stale texture references.
        tile._imagerySlots.length = 0;
      }
    }
  }
  this._tilesLoaded = false;
};

SceneGISPlanarImagery.prototype.releaseTile = function (tile) {
  if (!tile.imageryBindings) {
    return;
  }
  for (const binding of tile.imageryBindings.values()) {
    binding.destroy();
  }
  tile.imageryBindings.clear();
  clearTile(tile);
};

SceneGISPlanarImagery.prototype.destroy = function () {
  if (this._destroyed) {
    return;
  }
  this._destroyed = true;
  for (const layer of this._runtimes.keys()) {
    this.releaseLayer(layer);
  }
  this._frameRuntimes.length = 0;
};

export default SceneGISPlanarImagery;
