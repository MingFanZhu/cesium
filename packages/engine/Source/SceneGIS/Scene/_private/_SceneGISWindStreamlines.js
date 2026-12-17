import BoundingRectangle from "../../../Core/BoundingRectangle.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import destroyObject from "../../../Core/destroyObject.js";
import Intersect from "../../../Core/Intersect.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import PrimitiveType from "../../../Core/PrimitiveType.js";
import BlendingState from "../../../Scene/BlendingState.js";
import Buffer from "../../../Renderer/Buffer.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import Sampler from "../../../Renderer/Sampler.js";
import Texture from "../../../Renderer/Texture.js";
import Pass from "../../../Renderer/Pass.js";
import RenderState from "../../../Renderer/RenderState.js";
import ShaderProgram from "../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import VertexArray from "../../../Renderer/VertexArray.js";
import sampling from "../SceneGISWindFieldSampling.js";
import display from "../../../Shaders/SceneGIS/Wind/SceneGISWindDisplay.js";
import trace from "../../../Shaders/SceneGIS/Wind/SceneGISWindStreamlineTrace.js";
import vertex from "../../../Shaders/SceneGIS/Wind/SceneGISWindStreamlineVS.js";
import fragment from "../../../Shaders/SceneGIS/Wind/SceneGISWindStreamlineFS.js";

function texture(context, width, height, source) {
  return new Texture({
    context,
    width,
    height,
    source,
    pixelFormat: PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.FLOAT,
    sampler: Sampler.NEAREST,
    flipY: false,
  });
}

function createCache(lines, context) {
  const width = lines.seeds.width;
  const height = lines.command.count;
  const endpoints = texture(context, width, height);
  let target;
  let command;
  try {
    target = new Framebuffer({ context, colorTextures: [endpoints] });
    command = context.createViewportQuadCommand(
      new ShaderSource({
        defines: ["WIND_STORE"],
        sources: [sampling.shaderSource, trace],
      }),
      {
        owner: lines,
        uniformMap: lines.command.uniformMap,
        framebuffer: target,
        renderState: RenderState.fromCache({
          viewport: new BoundingRectangle(0, 0, width, height),
        }),
      },
    );
    void command.shaderProgram.allUniforms;
  } catch (error) {
    command?.shaderProgram.destroy();
    if (target) {
      target.destroy();
    } else {
      endpoints.destroy();
    }
    throw error;
  }
  return command;
}

/** Caches local RK2 endpoints independently of the camera and color scale. @private */
function SceneGISWindStreamlines(v, field, context) {
  const n = field.dimensions,
    dx = field.cellSize,
    min = field.minimum;
  const uniforms = {
    ...sampling.createUniformMap(field),
    u_colorMaximum: () => v.colorMaximum,
    u_colorConcentration: () => v.colorBy === "concentration",
    u_lineStep: () => dx * 0.5,
    u_seeds: () => this.seeds,
    u_cached: () => this.cached,
    u_endpoints: () => this.trace?.framebuffer.getColorTexture(0) ?? this.seeds,
  };
  const seedList =
    v._seeds ??
    Array.from(
      { length: 32 },
      (_, i) =>
        new Cartesian3(
          min.x + dx * 1.5,
          min.y + (((i % 8) + 0.5) * n.y * dx) / 8,
          min.z + ((Math.floor(i / 8) + 0.5) * n.z * dx) / 4,
        ),
    );
  const width = seedList.length;
  const seedData = new Float32Array(width * 4);
  seedList.forEach((p, i) => Cartesian3.pack(p, seedData, i * 4));
  const steps = Float32Array.from({ length: v._segments + 1 }, (_, i) => i);
  this.cached = false;
  let buffer;
  try {
    this.seeds = texture(context, width, 1, {
      width,
      height: 1,
      arrayBufferView: seedData,
    });
    buffer = Buffer.createVertexBuffer({
      context,
      typedArray: steps,
      usage: BufferUsage.STATIC_DRAW,
    });
    this.array = new VertexArray({
      context,
      attributes: [
        {
          index: 0,
          vertexBuffer: buffer,
          componentDatatype: ComponentDatatype.FLOAT,
          componentsPerAttribute: 1,
        },
      ],
    });
    this.command = new DrawCommand({
      owner: v,
      vertexArray: this.array,
      count: steps.length,
      instanceCount: seedList.length,
      primitiveType: PrimitiveType.LINE_STRIP,
      pass: Pass.TRANSLUCENT,
      shaderProgram: ShaderProgram.fromCache({
        context,
        vertexShaderSource: new ShaderSource({
          sources: [sampling.shaderSource, display, trace, vertex],
        }),
        fragmentShaderSource: fragment,
        attributeLocations: { a_step: 0 },
      }),
      uniformMap: uniforms,
      modelMatrix: field.modelMatrix,
      boundingVolume: new BoundingSphere(),
      renderState: RenderState.fromCache({
        depthTest: { enabled: true },
        depthMask: false,
        blending: BlendingState.ALPHA_BLEND,
      }),
    });
    void this.command.shaderProgram.allUniforms;
  } catch (error) {
    if (!this.array) {
      buffer?.destroy();
    }
    this.destroy();
    throw error;
  }
}
SceneGISWindStreamlines.prototype.update = function (
  frameState,
  field,
  bounds,
) {
  this.command.modelMatrix = field.modelMatrix;
  BoundingSphere.transform(
    bounds,
    field.modelMatrix,
    this.command.boundingVolume,
  );
  if (
    frameState.cullingVolume.computeVisibility(this.command.boundingVolume) ===
    Intersect.OUTSIDE
  ) {
    return;
  }
  // Changing fields draw directly. Only a repeated version pays for cache fill.
  if (this.version !== field.version) {
    this.version = field.version;
    this.cached = false;
  } else if (!this.cached) {
    this.trace ??= createCache(this, frameState.context);
    this.trace.execute(frameState.context);
    this.cached = true;
  }
  frameState.commandList.push(this.command);
};
SceneGISWindStreamlines.prototype.destroy = function () {
  this.command?.shaderProgram.destroy();
  this.array?.destroy();
  this.trace?.shaderProgram.destroy();
  this.trace?.framebuffer.destroy();
  this.seeds?.destroy();
  return destroyObject(this);
};
export default SceneGISWindStreamlines;
