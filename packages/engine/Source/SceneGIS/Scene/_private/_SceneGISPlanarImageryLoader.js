import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Event from "../../../Core/Event.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import Request from "../../../Core/Request.js";
import RequestType from "../../../Core/RequestType.js";
import TileProviderError from "../../../Core/TileProviderError.js";
import Texture from "../../../Renderer/Texture.js";

const State = Object.freeze({
  UNLOADED: 0,
  LOADING: 1,
  RECEIVED: 2,
  READY: 3,
  FAILED: 4,
  UNAVAILABLE: 5,
});

function closeImage(image) {
  if (image && typeof image.close === "function") {
    image.close();
    return true;
  }
  return false;
}

function reportProviderError(
  previousError,
  provider,
  event,
  message,
  x,
  y,
  level,
  errorDetails,
) {
  if (event instanceof Event) {
    return TileProviderError.reportError(
      previousError,
      provider,
      event,
      message,
      x,
      y,
      level,
      errorDetails,
    );
  }

  let error = previousError;
  if (!defined(error)) {
    error = new TileProviderError(
      provider,
      message,
      x,
      y,
      level,
      0,
      errorDetails,
    );
  } else {
    error.provider = provider;
    error.message = message;
    error.x = x;
    error.y = y;
    error.level = level;
    error.retry = false;
    error.error = errorDetails;
    ++error.timesRetried;
  }
  event.raiseEvent(error);
  return error;
}

function requestImage(runtime, entry) {
  const provider = runtime.layer.imageryProvider;
  const request = new Request({
    throttle: false,
    throttleByServer: true,
    type: RequestType.IMAGERY,
  });
  entry.request = request;
  entry.state = State.LOADING;
  const generation = entry.generation;
  let promise;
  try {
    promise = provider.requestImage(entry.x, entry.y, entry.level, request);
  } catch (error) {
    fail(runtime, entry, generation, error);
    return;
  }
  if (!defined(promise)) {
    entry.request = undefined;
    entry.state = State.UNLOADED;
    return;
  }
  ++runtime.debug.createdRequests;
  Promise.resolve(promise).then(
    (image) => {
      if (
        runtime.destroyed ||
        entry.generation !== generation ||
        !runtime.entries.has(entry.key)
      ) {
        if (closeImage(image)) {
          ++runtime.debug.closedImages;
        }
        return;
      }
      entry.request = undefined;
      entry.image = image;
      entry.state = State.RECEIVED;
      TileProviderError.reportSuccess(runtime.error);
    },
    (error) => fail(runtime, entry, generation, error),
  );
  return true;
}

function fail(runtime, entry, generation, error) {
  if (
    runtime.destroyed ||
    entry.generation !== generation ||
    !runtime.entries.has(entry.key) ||
    entry.request?.cancelled
  ) {
    return;
  }
  entry.request = undefined;
  if (error?.statusCode === 404) {
    entry.state = State.UNAVAILABLE;
    return;
  }
  entry.state = State.FAILED;
  const provider = runtime.layer.imageryProvider;
  runtime.error = reportProviderError(
    runtime.error,
    provider,
    provider.errorEvent,
    `Failed to obtain planar image tile X: ${entry.x} Y: ${entry.y} Level: ${entry.level}.`,
    entry.x,
    entry.y,
    entry.level,
    error,
  );
  if (runtime.error.retry) {
    entry.state = State.UNLOADED;
  }
}

// Bound both driver calls and texel volume, independent of provider size.
const maximumRequests = 64;
const maximumUploads = 32;
const maximumPixels = 1024 * 1024;

/**
 * Per-world work admitted during a normal render. Deferred entries remain
 * owned by the layer cache and are advanced only when still in view.
 * @private
 */
function SceneGISPlanarImageryLoader() {
  this.frameNumber = -1;
  this.requests = 0;
  this.uploads = 0;
  this.pixels = 0;
}

SceneGISPlanarImageryLoader.State = State;
SceneGISPlanarImageryLoader.closeImage = closeImage;

SceneGISPlanarImageryLoader.prototype.beginFrame = function (frameNumber) {
  if (this.frameNumber !== frameNumber) {
    this.frameNumber = frameNumber;
    this.requests = 0;
    this.uploads = 0;
    this.pixels = 0;
  }
};

SceneGISPlanarImageryLoader.prototype.advance = function (
  context,
  runtime,
  entry,
) {
  if (
    entry.state === State.UNLOADED &&
    this.requests < maximumRequests &&
    entry.lastAttemptFrame !== this.frameNumber
  ) {
    entry.lastAttemptFrame = this.frameNumber;
    if (requestImage(runtime, entry)) {
      ++this.requests;
    }
    return;
  }
  if (entry.state !== State.RECEIVED) {
    return;
  }
  const provider = runtime.layer.imageryProvider;
  const image = entry.image;
  if (
    !image ||
    image.width !== provider.tileWidth ||
    image.height !== provider.tileHeight ||
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height)
  ) {
    if (closeImage(image)) {
      ++runtime.debug.closedImages;
    }
    entry.image = undefined;
    fail(
      runtime,
      entry,
      entry.generation,
      new DeveloperError(
        "The imagery tile dimensions do not match the provider declaration.",
      ),
    );
    return;
  }
  const pixels = image.width * image.height;
  // Single-tile imagery can be larger than an entire frame's budget.
  if (
    this.uploads >= maximumUploads ||
    (this.uploads > 0 && this.pixels + pixels > maximumPixels)
  ) {
    return;
  }
  ++this.uploads;
  this.pixels += pixels;
  try {
    const texture = new Texture({
      context,
      source: image,
      pixelFormat: provider.hasAlphaChannel
        ? PixelFormat.RGBA
        : PixelFormat.RGB,
    });
    ++runtime.debug.createdTextures;
    runtime.publish(entry, texture);
  } catch (error) {
    fail(runtime, entry, entry.generation, error);
  } finally {
    if (closeImage(image)) {
      ++runtime.debug.closedImages;
    }
    entry.image = undefined;
  }
};

export default SceneGISPlanarImageryLoader;
