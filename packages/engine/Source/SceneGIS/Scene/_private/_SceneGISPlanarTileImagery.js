import Cartesian4 from "../../../Core/Cartesian4.js";
import Loader from "./_SceneGISPlanarImageryLoader.js";
const { State } = Loader;

function getAddress(tile, provider) {
  const level = Math.min(tile.level, provider.maximumLevel);
  const factor = 2 ** (tile.level - level);
  return {
    level,
    x: Math.floor(tile.x / factor),
    y: Math.floor(tile.y / factor),
  };
}

function setTranslationScale(tile, entry, result) {
  const delta = tile.level - entry.level;
  const factor = 2 ** delta;
  const localX = tile.x - entry.x * factor;
  const localY = tile.y - entry.y * factor;
  const scale = 1.0 / factor;
  result.x = localX * scale;
  result.y = 1.0 - (localY + 1.0) * scale;
  result.z = scale;
  result.w = scale;
  return result;
}

/**
 * Holds one surface tile's dependencies for one imagery layer.
 *
 * @alias SceneGISPlanarTileImagery
 * @constructor
 * @private
 */
function SceneGISPlanarTileImagery(tile, runtime) {
  this.tile = tile;
  this.runtime = runtime;
  const provider = runtime.layer.imageryProvider;
  this.coverage = new Cartesian4(0.0, 0.0, 1.0, 1.0);
  const coverage = provider.coverageExtent;
  if (coverage) {
    const extent = tile.extent;
    this.coverage.x = Math.max(
      0.0,
      (coverage.minimumX - extent.minimumX) / extent.width,
    );
    this.coverage.y = Math.max(
      0.0,
      (coverage.minimumY - extent.minimumY) / extent.height,
    );
    this.coverage.z = Math.min(
      1.0,
      (coverage.maximumX - extent.minimumX) / extent.width,
    );
    this.coverage.w = Math.min(
      1.0,
      (coverage.maximumY - extent.minimumY) / extent.height,
    );
  }
  const covered =
    tile.level >= provider.minimumLevel &&
    this.coverage.x < this.coverage.z &&
    this.coverage.y < this.coverage.w;
  this.desiredAddress = covered ? getAddress(tile, provider) : undefined;
  this.desired = covered ? runtime.acquire(this.desiredAddress) : undefined;
  this.fallback = undefined;
  this.selected = undefined;
  this.translationScale = new Cartesian4(0.0, 0.0, 1.0, 1.0);
  this._readyVersion = -1;
  this._destroyed = false;
  runtime.bindings.add(this);
}

SceneGISPlanarTileImagery.prototype.advance = function (context, loader) {
  const desired = this.desired;
  const fallback = this.fallback;
  loader.advance(context, this.runtime, desired);
  if (fallback && desired.state !== State.READY) {
    loader.advance(context, this.runtime, fallback);
  }
  this.select();
  // A new minimum-level dependency can already have decoded pixels.
  if (
    this.fallback &&
    this.fallback !== fallback &&
    this.fallback.state !== State.READY
  ) {
    loader.advance(context, this.runtime, this.fallback);
    if (this.fallback.state === State.READY) {
      this.select();
    }
  }
};

SceneGISPlanarTileImagery.prototype.select = function () {
  const runtime = this.runtime;
  const desired = this.desired;
  if (!desired) {
    return undefined;
  }
  if (this.selected === desired) {
    return desired;
  }
  let selected;
  const fallback = this.fallback;
  if (desired.state === State.READY) {
    selected = desired;
  } else if (desired.state === State.FAILED) {
    // A terminal failure keeps an already drawable parent only.
    selected = fallback?.state === State.READY ? fallback : undefined;
  } else {
    if (this._readyVersion === runtime.readyVersion) {
      return this.selected;
    }
    this._readyVersion = runtime.readyVersion;
    selected = runtime.findReadyAncestor(
      desired,
      fallback?.state === State.READY ? fallback : undefined,
    );
    if (!selected) {
      const level = runtime.layer.imageryProvider.minimumLevel;
      if (!fallback && desired.level > level) {
        const factor = 2 ** (desired.level - level);
        this.fallback = runtime.acquire({
          level,
          x: Math.floor(desired.x / factor),
          y: Math.floor(desired.y / factor),
        });
      }
      return undefined;
    }
  }

  const nextFallback = selected === desired ? undefined : selected;
  if (fallback !== nextFallback) {
    if (fallback) {
      runtime.release(fallback);
    }
    this.fallback = nextFallback ? runtime.acquire(nextFallback) : undefined;
  }
  if (selected && selected !== this.selected) {
    setTranslationScale(this.tile, selected, this.translationScale);
  }
  this.selected = selected;
  return selected;
};

SceneGISPlanarTileImagery.prototype.isSettled = function () {
  if (!this.desired) {
    return true;
  }
  if (this.desired.state === State.UNAVAILABLE) {
    return (
      !this.fallback ||
      this.fallback.state === State.READY ||
      this.fallback.state === State.FAILED ||
      this.fallback.state === State.UNAVAILABLE
    );
  }
  return (
    this.desired.state === State.READY || this.desired.state === State.FAILED
  );
};

SceneGISPlanarTileImagery.prototype.destroy = function () {
  if (this._destroyed) {
    return;
  }
  this.runtime.bindings.delete(this);
  if (this.desired) {
    this.runtime.release(this.desired);
  }
  if (this.fallback) {
    this.runtime.release(this.fallback);
  }
  this.desired = undefined;
  this.fallback = undefined;
  this.selected = undefined;
  this._destroyed = true;
};

export default SceneGISPlanarTileImagery;
