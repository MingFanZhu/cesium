import BoundingRectangle from "../../../Core/BoundingRectangle.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import RenderState from "../../../Renderer/RenderState.js";
import Sampler from "../../../Renderer/Sampler.js";
import Texture from "../../../Renderer/Texture.js";
import TextureWrap from "../../../Renderer/TextureWrap.js";
import TextureMinificationFilter from "../../../Renderer/TextureMinificationFilter.js";
import TextureMagnificationFilter from "../../../Renderer/TextureMagnificationFilter.js";
import evolution from "../../../Shaders/SceneGIS/Water/SceneGISWindEvolution.js";
import fft from "../../../Shaders/SceneGIS/Water/SceneGISWindFFT.js";
import finalize from "../../../Shaders/SceneGIS/Water/SceneGISWindFinalize.js";

const repeat = new Sampler({
  wrapS: TextureWrap.REPEAT,
  wrapT: TextureWrap.REPEAT,
  minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
  magnificationFilter: TextureMagnificationFilter.LINEAR,
});

/**
 * Shared FFT passes. Two scalar heights fit in one RGBA complex pair.
 * Wind also transforms horizontal displacement and needs a second attachment.
 * @private
 */
class SceneGISWaveFFT {
  constructor(owner, context, size, uniforms, pairedHeights = false) {
    this.context = context;
    this.size = size;
    this.buffers = [0, 1].map(
      () =>
        new Framebuffer({
          context,
          colorTextures: pairedHeights
            ? [SceneGISWaveFFT.texture(context, size)]
            : [
                SceneGISWaveFFT.texture(context, size),
                SceneGISWaveFFT.texture(context, size),
              ],
        }),
    );
    const uniformMap = {
      ...uniforms,
      u_a: () => this.input.getColorTexture(0),
      u_b: () => this.input.getColorTexture(1),
      u_axis: () => this.axis,
      u_halfSpan: () => this.halfSpan,
    };
    const renderState = RenderState.fromCache({
      viewport: new BoundingRectangle(0, 0, size, size),
    });
    this.commands = [evolution, fft, finalize].map((source) =>
      context.createViewportQuadCommand(
        pairedHeights ? `#define SCENEGIS_RIVER_FFT\n${source}` : source,
        { owner, uniformMap, renderState },
      ),
    );
  }

  static texture(
    context,
    size,
    datatype = PixelDatatype.FLOAT,
    format = PixelFormat.RGBA,
  ) {
    return new Texture({
      context,
      flipY: false,
      width: size,
      height: size,
      pixelFormat: format,
      pixelDatatype: datatype,
      sampler: Sampler.NEAREST,
    });
  }

  execute(output) {
    const { commands, buffers, context, size } = this;
    let index = 0;
    commands[0].framebuffer = buffers[index];
    commands[0].execute(context);
    let draws = 1;
    const butterfly = commands[1];
    for (this.axis = 0; this.axis < 2; ++this.axis) {
      for (this.halfSpan = 1; this.halfSpan < size; this.halfSpan *= 2) {
        this.input = buffers[index];
        index = 1 - index;
        butterfly.framebuffer = buffers[index];
        butterfly.execute(context);
        ++draws;
      }
    }
    this.input = buffers[index];
    commands[2].framebuffer = output;
    commands[2].execute(context);
    for (let i = 0; i < 2; ++i) {
      const texture = output.getColorTexture(i);
      texture.generateMipmap();
      texture.sampler = repeat;
    }
    return draws + 1;
  }

  destroy() {
    for (const b of this.buffers) {
      b.destroy();
    }
    for (const c of this.commands) {
      c.shaderProgram.destroy();
    }
  }
}
export default SceneGISWaveFFT;
