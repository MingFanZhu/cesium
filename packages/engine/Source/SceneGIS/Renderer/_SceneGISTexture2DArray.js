import Check from "../../Core/Check.js";
import DeveloperError from "../../Core/DeveloperError.js";
import destroyObject from "../../Core/destroyObject.js";
import Frozen from "../../Core/Frozen.js";
import PixelFormat from "../../Core/PixelFormat.js";
import RuntimeError from "../../Core/RuntimeError.js";
import PixelDatatype from "../../Renderer/PixelDatatype.js";
import Sampler from "../../Renderer/Sampler.js";

const linearSampler = Object.freeze(new Sampler());
const arrayLimitsByContext = new WeakMap();

function getArrayLimits(context) {
  let limits = arrayLimitsByContext.get(context);
  if (!limits) {
    const gl = context._gl;
    limits = Object.freeze({
      maximumSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maximumLayers: gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),
    });
    arrayLimitsByContext.set(context, limits);
  }
  return limits;
}

function checkDimension(name, value, maximum) {
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new DeveloperError(
      `options.${name} must be an integer between 1 and ${maximum}.`,
    );
  }
}

/**
 * Fixed WebGL2 RGBA16F or RGBA8 array storage with one mip level and borrowed attachments.
 *
 * @param {object} options Object with the following properties.
 * @param {Context} options.context The owning context.
 * @param {number} options.width The width of each layer.
 * @param {number} options.height The height of each layer.
 * @param {number} options.layers The number of layers.
 * @param {PixelFormat} [options.pixelFormat=PixelFormat.RGBA] The pixel format.
 * @param {PixelDatatype} [options.pixelDatatype=PixelDatatype.HALF_FLOAT] The pixel datatype.
 * @param {Sampler} [options.sampler] A clamp-to-edge sampler, nearest for half-float and linear for byte storage.
 * @alias _SceneGISTexture2DArray
 * @constructor
 * @private
 */
function _SceneGISTexture2DArray(options) {
  options = options ?? Frozen.EMPTY_OBJECT;
  const {
    context,
    width,
    height,
    layers,
    pixelFormat = PixelFormat.RGBA,
    pixelDatatype = PixelDatatype.HALF_FLOAT,
  } = options;

  Check.defined("options.context", context);
  if (!context.webgl2) {
    throw new DeveloperError("2D array textures require WebGL2.");
  }
  const bytePixels = pixelDatatype === PixelDatatype.UNSIGNED_BYTE;
  if (
    pixelFormat !== PixelFormat.RGBA ||
    (!bytePixels && pixelDatatype !== PixelDatatype.HALF_FLOAT)
  ) {
    throw new DeveloperError(
      "2D array textures require RGBA half-float or unsigned byte pixels.",
    );
  }
  const defaultSampler = bytePixels ? linearSampler : Sampler.NEAREST;
  const { sampler = defaultSampler } = options;
  if (!Sampler.equals(sampler, defaultSampler)) {
    throw new DeveloperError(
      "2D array textures require linear filtering for byte pixels or nearest-neighbor filtering for half-float pixels, with clamp-to-edge wrapping.",
    );
  }

  const gl = context._gl;
  const { maximumSize, maximumLayers } = getArrayLimits(context);
  checkDimension("width", width, maximumSize);
  checkDimension("height", height, maximumSize);
  checkDimension("layers", layers, maximumLayers);
  const internalFormat = PixelFormat.toInternalFormat(
    pixelFormat,
    pixelDatatype,
    context,
  );

  const attachments = new Array(layers);
  const target = gl.TEXTURE_2D_ARRAY;
  const texture = gl.createTexture();
  if (!texture) {
    throw new RuntimeError("Unable to create a 2D array texture.");
  }
  try {
    gl.activeTexture(gl.TEXTURE0);
    try {
      gl.bindTexture(target, texture);
      gl.texStorage3D(target, 1, internalFormat, width, height, layers);
      gl.texParameteri(
        target,
        gl.TEXTURE_MIN_FILTER,
        sampler.minificationFilter,
      );
      gl.texParameteri(
        target,
        gl.TEXTURE_MAG_FILTER,
        sampler.magnificationFilter,
      );
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, sampler.wrapS);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, sampler.wrapT);
    } finally {
      gl.bindTexture(target, null);
    }
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }

  this._context = context;
  this._gl = gl;
  this._target = target;
  this._texture = texture;
  this._width = width;
  this._height = height;
  this._layers = layers;
  this._pixelFormat = pixelFormat;
  this._pixelDatatype = pixelDatatype;
  this._sampler = sampler;
  this._sizeInBytes =
    layers *
    PixelFormat.textureSizeInBytes(pixelFormat, pixelDatatype, width, height);
  this._attachments = attachments;
}

/** Returns the cached array layer limit for this context. @private */
_SceneGISTexture2DArray.getMaximumLayers = function (context) {
  return getArrayLimits(context).maximumLayers;
};

Object.defineProperties(_SceneGISTexture2DArray.prototype, {
  width: {
    get: function () {
      return this._width;
    },
  },
  height: {
    get: function () {
      return this._height;
    },
  },
  layers: {
    get: function () {
      return this._layers;
    },
  },
  pixelFormat: {
    get: function () {
      return this._pixelFormat;
    },
  },
  pixelDatatype: {
    get: function () {
      return this._pixelDatatype;
    },
  },
  sampler: {
    get: function () {
      return this._sampler;
    },
  },
  sizeInBytes: {
    get: function () {
      return this._sizeInBytes;
    },
  },
});

/**
 * Gets a stable borrowed framebuffer attachment for a layer.
 *
 * @param {number} index The zero-based layer index.
 * @returns {object} An attachment view valid for the lifetime of this texture.
 * @private
 */
_SceneGISTexture2DArray.prototype.getLayerAttachment = function (index) {
  if (!Number.isInteger(index) || index < 0 || index >= this._layers) {
    throw new DeveloperError("index must identify a layer of this texture.");
  }

  const texture = this;
  return (this._attachments[index] ??= {
    _target: this._target,
    get _texture() {
      return texture._texture;
    },
    _sceneGISArrayLayer: index,
    width: this._width,
    height: this._height,
    pixelFormat: this._pixelFormat,
    pixelDatatype: this._pixelDatatype,
    isDestroyed: () => texture.isDestroyed(),
    // The framebuffer borrows this layer, as with a cube-map attachment face.
    destroy() {},
  });
};

_SceneGISTexture2DArray.prototype.isDestroyed = function () {
  return false;
};

_SceneGISTexture2DArray.prototype.destroy = function () {
  this._gl.deleteTexture(this._texture);
  this._texture = undefined;
  this._attachments = undefined;
  return destroyObject(this);
};

export default _SceneGISTexture2DArray;
