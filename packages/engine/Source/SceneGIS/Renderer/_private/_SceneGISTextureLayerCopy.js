import Check from "../../../Core/Check.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import destroyObject from "../../../Core/destroyObject.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import Texture from "../../../Renderer/Texture.js";
import Texture2DArray from "../_SceneGISTexture2DArray.js";

function createFramebuffer(gl) {
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    throw new RuntimeError(
      "Unable to create a texture layer copy framebuffer.",
    );
  }
  return framebuffer;
}

function allocateFramebuffers(copy, gl) {
  const read = createFramebuffer(gl);
  try {
    copy._drawFramebuffer = createFramebuffer(gl);
    copy._readFramebuffer = read;
  } catch (error) {
    gl.deleteFramebuffer(read);
    throw error;
  }
}

function checkTransfer(context, source, target, layer) {
  if (
    !(source instanceof Texture) ||
    source.isDestroyed() ||
    source._context !== context
  ) {
    throw new DeveloperError(
      "source must be a live 2D texture in this context.",
    );
  }
  if (
    (source.pixelFormat !== PixelFormat.RGB &&
      source.pixelFormat !== PixelFormat.RGBA) ||
    source.pixelDatatype !== PixelDatatype.UNSIGNED_BYTE
  ) {
    throw new DeveloperError(
      "source must use RGB or RGBA unsigned byte pixels.",
    );
  }
  if (
    !(target instanceof Texture2DArray) ||
    target.isDestroyed() ||
    target._context !== context ||
    target.pixelDatatype !== PixelDatatype.UNSIGNED_BYTE
  ) {
    throw new DeveloperError(
      "target must be a live RGBA8 array texture in this context.",
    );
  }
  if (!Number.isInteger(layer) || layer < 0 || layer >= target.layers) {
    throw new DeveloperError(
      "layer must identify a layer of the target texture.",
    );
  }
  if (source.width > target.width || source.height > target.height) {
    throw new DeveloperError("The source must fit within the target layer.");
  }
}

function restoreCopyState(gl, read, draw, scissorEnabled, bound) {
  try {
    if (bound) {
      try {
        gl.framebufferTexture2D(
          gl.READ_FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          null,
          0,
        );
      } finally {
        gl.framebufferTextureLayer(
          gl.DRAW_FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          null,
          0,
          0,
        );
      }
    }
  } finally {
    // Restore the actual bindings without changing Context's framebuffer cache.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
    if (scissorEnabled) {
      gl.enable(gl.SCISSOR_TEST);
    }
  }
}

/**
 * Copies byte textures into array layers using two reusable borrowed attachments.
 *
 * @param {Context} context The WebGL2 context that owns the textures.
 * @alias _SceneGISTextureLayerCopy
 * @constructor
 * @private
 */
function _SceneGISTextureLayerCopy(context) {
  Check.defined("context", context);
  if (!context.webgl2) {
    throw new DeveloperError("Texture layer copies require WebGL2.");
  }
  this._context = context;
  this._readFramebuffer = undefined;
  this._drawFramebuffer = undefined;
}

/**
 * Sequentially copies each source into the origin of its target layer.
 *
 * @param {object[]} transfers The source, target and zero-based layer for each copy.
 * @private
 */
_SceneGISTextureLayerCopy.prototype.copy = function (transfers) {
  if (!Array.isArray(transfers)) {
    throw new DeveloperError("transfers must be an array.");
  }
  if (transfers.length === 0) {
    return;
  }

  const context = this._context;
  const gl = context._gl;
  if (!this._readFramebuffer) {
    allocateFramebuffers(this, gl);
  }

  const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const scissorEnabled = gl.isEnabled(gl.SCISSOR_TEST);
  let bound = false;
  try {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._readFramebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._drawFramebuffer);
    bound = true;
    if (scissorEnabled) {
      gl.disable(gl.SCISSOR_TEST);
    }
    for (const transfer of transfers) {
      const source = transfer?.source;
      const target = transfer?.target;
      const layer = transfer?.layer;
      checkTransfer(context, source, target, layer);
      const { width, height } = source;
      gl.framebufferTexture2D(
        gl.READ_FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        source._texture,
        0,
      );
      gl.framebufferTextureLayer(
        gl.DRAW_FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        target._texture,
        0,
        layer,
      );
      gl.blitFramebuffer(
        0,
        0,
        width,
        height,
        0,
        0,
        width,
        height,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      );
    }
  } catch (error) {
    try {
      restoreCopyState(gl, read, draw, scissorEnabled, bound);
    } catch {
      // Preserve the transfer error if cleanup also fails.
    }
    throw error;
  }
  restoreCopyState(gl, read, draw, scissorEnabled, bound);
};

_SceneGISTextureLayerCopy.prototype.isDestroyed = function () {
  return false;
};

_SceneGISTextureLayerCopy.prototype.destroy = function () {
  if (this._readFramebuffer) {
    const gl = this._context._gl;
    gl.deleteFramebuffer(this._readFramebuffer);
    gl.deleteFramebuffer(this._drawFramebuffer);
  }
  return destroyObject(this);
};

export default _SceneGISTextureLayerCopy;
