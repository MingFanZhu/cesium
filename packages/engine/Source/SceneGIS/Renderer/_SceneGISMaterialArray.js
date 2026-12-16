import DeveloperError from "../../Core/DeveloperError.js";
import destroyObject from "../../Core/destroyObject.js";
import ContextLimits from "../../Renderer/ContextLimits.js";
import Framebuffer from "../../Renderer/Framebuffer.js";
import PixelFormat from "../../Core/PixelFormat.js";
import PixelDatatype from "../../Renderer/PixelDatatype.js";
import Sampler from "../../Renderer/Sampler.js";
import Texture from "../../Renderer/Texture.js";
import Texture2DArray from "./_SceneGISTexture2DArray.js";

/** RGBA16F material layers with one sampler and borrowed framebuffer views. @private */
class _SceneGISMaterialArray {
  constructor(layers, { depthStencil = false } = {}) {
    this._ownsDepthStencil = depthStencil;
    this._colorAttachmentsLength = layers;
    this._views = [];
  }

  isDirty(width, height) {
    const texture = this.texture;
    return !texture || texture.width !== width || texture.height !== height;
  }

  update(context, width, height) {
    if (!this.isDirty(width, height)) {
      return;
    }
    const layers = this._colorAttachmentsLength;
    // Validate renderability before Framebuffer allocates a GL object.
    if (!context.colorBufferHalfFloat) {
      throw new DeveloperError(
        "Material array targets require half-float color attachments.",
      );
    }
    if (
      layers > ContextLimits.maximumColorAttachments ||
      layers > ContextLimits.maximumDrawBuffers
    ) {
      throw new DeveloperError(
        "Material array layers exceed the simultaneous color output limit.",
      );
    }

    this._release();
    const texture = new Texture2DArray({ context, width, height, layers });
    let depthStencilTexture;
    try {
      const views = Array.from({ length: layers }, (_, index) =>
        texture.getLayerAttachment(index),
      );
      if (this._ownsDepthStencil) {
        depthStencilTexture = new Texture({
          context,
          width,
          height,
          pixelFormat: PixelFormat.DEPTH_STENCIL,
          pixelDatatype: PixelDatatype.UNSIGNED_INT_24_8,
          sampler: Sampler.NEAREST,
        });
      }
      const framebuffer = new Framebuffer({
        context,
        colorTextures: views,
        depthStencilTexture,
        destroyAttachments: false,
      });
      this._depthStencilTexture = depthStencilTexture;
      this.texture = texture;
      this.framebuffer = framebuffer;
      this._views = views;
    } catch (error) {
      depthStencilTexture?.destroy();
      texture.destroy();
      throw error;
    }
  }

  getColorTexture(index = 0) {
    return this._views[index];
  }

  getDepthStencilTexture() {
    return this._depthStencilTexture;
  }

  clear(context, command, passState) {
    const original = command.framebuffer;
    try {
      command.framebuffer = this.framebuffer;
      command.execute(context, passState);
    } finally {
      command.framebuffer = original;
    }
  }

  _release() {
    this.framebuffer?.destroy();
    this.framebuffer = undefined;
    this._depthStencilTexture = this._depthStencilTexture?.destroy();
    this.texture = this.texture?.destroy();
    this._views.length = 0;
  }

  isDestroyed() {
    return false;
  }

  destroy() {
    this._release();
    return destroyObject(this);
  }
}

export default _SceneGISMaterialArray;
