import Cartesian4 from "../../../Core/Cartesian4.js";
import defined from "../../../Core/defined.js";
import Loader from "./_SceneGISPlanarImageryLoader.js";

function key(level, x, y) {
  return `${level}/${x}/${y}`;
}

/**
 * Owns the entries shared by surface tiles of one imagery layer.
 * @private
 */
function SceneGISPlanarImageryCache(layer, debug) {
  this.layer = layer;
  this.debug = debug;
  this.entries = new Map();
  this.bindings = new Set();
  this.readyVersion = 0;
  this.error = undefined;
  this.style = { colorToAlpha: new Cartesian4() };
  this.dirty = false;
  this.destroyed = false;
  this.removeReloadListener = undefined;
}

SceneGISPlanarImageryCache.prototype.publish = function (entry, texture) {
  entry.texture = texture;
  entry.state = Loader.State.READY;
  ++this.readyVersion;
};

SceneGISPlanarImageryCache.prototype.findReadyAncestor = function (
  desired,
  current,
) {
  // A retained ancestor cannot be evicted. Only a closer one can improve it.
  const minimum = current
    ? current.level + 1
    : this.layer.imageryProvider.minimumLevel;
  let x = desired.x;
  let y = desired.y;
  for (let level = desired.level - 1; level >= minimum; --level) {
    x = Math.floor(x / 2);
    y = Math.floor(y / 2);
    const cached = this.entries.get(key(level, x, y));
    if (cached?.state === Loader.State.READY) {
      return cached;
    }
  }
  return current;
};

SceneGISPlanarImageryCache.prototype.acquire = function (addressOrEntry) {
  let entry = addressOrEntry;
  if (!defined(entry.state)) {
    const entryKey = key(entry.level, entry.x, entry.y);
    entry = this.entries.get(entryKey);
    if (!entry) {
      entry = {
        key: entryKey,
        x: addressOrEntry.x,
        y: addressOrEntry.y,
        level: addressOrEntry.level,
        state: Loader.State.UNLOADED,
        references: 0,
        generation: 0,
        lastAttemptFrame: -1,
        request: undefined,
        image: undefined,
        texture: undefined,
      };
      this.entries.set(entryKey, entry);
    }
  }
  ++entry.references;
  return entry;
};

SceneGISPlanarImageryCache.prototype.release = function (entry) {
  --entry.references;
  if (entry.references > 0) {
    return;
  }
  this.entries.delete(entry.key);
  ++entry.generation;
  if (entry.request) {
    entry.request.cancel();
    entry.request = undefined;
    ++this.debug.cancelledRequests;
  }
  if (entry.image) {
    if (Loader.closeImage(entry.image)) {
      ++this.debug.closedImages;
    }
    entry.image = undefined;
  }
  if (entry.texture && !entry.texture.isDestroyed()) {
    entry.texture.destroy();
    entry.texture = undefined;
    ++this.debug.destroyedTextures;
  }
};

SceneGISPlanarImageryCache.prototype.destroy = function () {
  this.destroyed = true;
  this.removeReloadListener?.();
};

export default SceneGISPlanarImageryCache;
