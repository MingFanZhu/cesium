import BoundingSphere from "../../../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../../../Core/Cartesian3.js";
import ComponentDatatype from "../../../../../Core/ComponentDatatype.js";
import Matrix3 from "../../../../../Core/Matrix3.js";
import Matrix4 from "../../../../../Core/Matrix4.js";
import PixelFormat from "../../../../../Core/PixelFormat.js";
import PrimitiveType from "../../../../../Core/PrimitiveType.js";
import Quaternion from "../../../../../Core/Quaternion.js";
import RuntimeError from "../../../../../Core/RuntimeError.js";
import Buffer from "../../../../../Renderer/Buffer.js";
import BufferUsage from "../../../../../Renderer/BufferUsage.js";
import DrawCommand from "../../../../../Renderer/DrawCommand.js";
import Pass from "../../../../../Renderer/Pass.js";
import PixelDatatype from "../../../../../Renderer/PixelDatatype.js";
import RenderState from "../../../../../Renderer/RenderState.js";
import Sampler from "../../../../../Renderer/Sampler.js";
import ShaderBuilder from "../../../../../Renderer/ShaderBuilder.js";
import ShaderDestination from "../../../../../Renderer/ShaderDestination.js";
import ShaderProgram from "../../../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../../../Renderer/ShaderSource.js";
import Texture from "../../../../../Renderer/Texture.js";
import VertexArray from "../../../../../Renderer/VertexArray.js";
import BlendingState from "../../../../../Scene/BlendingState.js";
import GaussianFlattenMath from "../../../../Core/_private/Gaussian/_SceneGISGaussianFlattenMath.js";
import flattenRegion from "../../../../../Shaders/SceneGIS/SceneGISFlattenRegion.js";
import directionalColor from "../../../../../Shaders/SceneGIS/Gaussian/SceneGISGaussianDirectionalColor.js";
import vs from "../../../../../Shaders/SceneGIS/Gaussian/SceneGISGaussianPagedVS.js";
import fs from "../../../../../Shaders/SceneGIS/Gaussian/SceneGISGaussianPagedFS.js";
import GaussianClipping from "../_SceneGISGaussianClipping.js";
import GaussianVideo from "../_SceneGISGaussianVideo.js";
import { updateGaussianSourceRenderTransform } from "../_SceneGISGaussianViewObservation.js";
import { pagedDrawRange } from "./_SceneGISGaussianPagedDrawPrefix.js";
import { pagedShWords } from "./_SceneGISGaussianPagedLayout.js";

// All distinguishable non-center weights are already suppressed at this gain.
const maximumFloat32 = 3.4028234663852886e38;
const colorRangeSteps = 64;

function createVertexArray(render, start) {
  return new VertexArray({
    context: render.context,
    attributes: [
      {
        index: 0,
        vertexBuffer: render.corners,
        componentsPerAttribute: 1,
        componentDatatype: ComponentDatatype.FLOAT,
      },
      {
        index: 1,
        vertexBuffer: render.indices,
        componentsPerAttribute: 1,
        componentDatatype: ComponentDatatype.FLOAT,
        instanceDivisor: 1,
        offsetInBytes: start * Float32Array.BYTES_PER_ELEMENT,
      },
    ],
  });
}

export function acquirePagedColorProgram(context, degree) {
  return ShaderProgram.fromCache({
    context,
    vertexShaderSource: degree
      ? new ShaderSource({
          defines: [`SCENEGIS_PAGED_SH_DEGREE ${degree}`],
          sources: [directionalColor, vs],
        })
      : vs,
    fragmentShaderSource: degree
      ? new ShaderSource({
          defines: [`SCENEGIS_PAGED_SH_DEGREE ${degree}`],
          sources: [fs],
        })
      : fs,
    attributeLocations: { cornerId: 0, recordSlot: 1 },
  });
}

function acquireVariant(context, planes, polygonMode, flatten, video, degree) {
  const builder = new ShaderBuilder();
  builder.setPositionAttribute("float", "cornerId");
  builder.addAttribute("float", "recordSlot");
  if (planes || polygonMode || video) {
    builder.addVarying("vec3", "v_sectionCenter", "flat");
    builder.addVarying("mat3", "v_sectionPrecision", "flat");
    builder.addVarying("vec3", "v_sectionRay");
  }
  if (planes || polygonMode) {
    builder.addDefine(
      "SCENEGIS_GAUSSIAN_CLIPPING",
      undefined,
      ShaderDestination.BOTH,
    );
    GaussianClipping.configure(builder, planes, polygonMode);
  }
  if (video) {
    GaussianVideo.configure(builder, video === "depth");
  }
  if (flatten) {
    const vertex = ShaderDestination.VERTEX;
    builder.addDefine("SCENEGIS_GAUSSIAN_FLATTEN", undefined, vertex);
    builder.addUniform("highp sampler2D", "u_sgFlattenEdges", vertex);
    builder.addUniform("int", "u_sgFlattenCount", vertex);
    builder.addUniform("vec4", "u_sgFlattenBounds", vertex);
    builder.addUniform("bool", "u_sgFlattenInverse", vertex);
    builder.addUniform("float", "u_sgFlattenHeight", vertex);
    builder.addUniform("mat4", "u_gaussianSourceToFlatten", vertex);
    builder.addVertexLines(flattenRegion);
  }
  if (degree && video !== "depth") {
    builder.addDefine(
      "SCENEGIS_PAGED_SH_DEGREE",
      degree,
      ShaderDestination.BOTH,
    );
    builder.addVertexLines(directionalColor);
  }
  builder.addVertexLines(vs);
  builder.addFragmentLines(fs);
  return builder.buildShaderProgram(context);
}

function uploadRows(texture, slot, words, perRow, texels) {
  const stride = 4 * texels;
  const count = words.length / stride;
  let offset = 0;
  while (offset < count) {
    const col = slot % perRow;
    const left = count - offset;
    const n = col
      ? Math.min(perRow - col, left)
      : left < perRow
        ? left
        : Math.floor(left / perRow) * perRow;
    texture.copyFrom({
      xOffset: col * texels,
      yOffset: Math.floor(slot / perRow),
      source: {
        width: texels * Math.min(n, perRow),
        height: Math.ceil(n / perRow),
        arrayBufferView: words.subarray(stride * offset, stride * (offset + n)),
      },
    });
    slot += n;
    offset += n;
  }
}

/**
 * Context-owned resources for the packed two-texel Gaussian representation.
 * @private
 */
export default class _SceneGISGaussianPagedRender {
  constructor(owner, frame, capacity, budget, degree) {
    const context = (this.context = frame.context);
    const height = capacity / 1024;
    const limit = context._gl.getParameter(context._gl.MAX_TEXTURE_SIZE);
    if (!context.webgl2 || Math.max(height, 2048) > limit) {
      throw new RuntimeError(
        `Paged GPU pool requires WebGL2 and a 2048 x ${height} integer texture (device limit ${limit})`,
      );
    }
    const shWords = pagedShWords(degree);
    const shTexels = Math.ceil(shWords / 4);
    const shSlotsPerRow = shTexels
      ? Math.min(1024, Math.floor(limit / shTexels))
      : 0;
    const shHeight = shTexels ? Math.ceil(capacity / shSlotsPerRow) : 0;
    if (shHeight > limit) {
      throw new RuntimeError(
        `Paged directional color requires a ${shSlotsPerRow * shTexels} x ${shHeight} integer texture (device limit ${limit})`,
      );
    }
    this.shDegree = degree;
    this.shWords = shWords;
    this.shTexels = shTexels;
    this.shSlotsPerRow = shSlotsPerRow;
    this.origin = new Cartesian3();
    this.eye = new Cartesian3();
    this.rotation = new Quaternion();
    this.axes = new Matrix3();
    this._colorRangeStep = Math.ceil(budget / colorRangeSteps);
    this._colorRange = { start: 0, end: 0, vertexArray: undefined };
    try {
      this.texture = new Texture({
        context,
        width: 2048,
        height,
        pixelFormat: PixelFormat.RGBA_INTEGER,
        pixelDatatype: PixelDatatype.UNSIGNED_INT,
        flipY: false,
        sampler: Sampler.NEAREST,
      });
      if (shWords) {
        this.shTexture = new Texture({
          context,
          width: shSlotsPerRow * shTexels,
          height: shHeight,
          pixelFormat: PixelFormat.RGBA_INTEGER,
          pixelDatatype: PixelDatatype.UNSIGNED_INT,
          flipY: false,
          sampler: Sampler.NEAREST,
        });
      }
      this.indices = Buffer.createVertexBuffer({
        context,
        sizeInBytes: budget * 4,
        usage: BufferUsage.DYNAMIC_DRAW,
      });
      this.corners = Buffer.createVertexBuffer({
        context,
        typedArray: new Float32Array([0, 1, 2, 3]),
        usage: BufferUsage.STATIC_DRAW,
      });
      // All color VAOs reference the same two buffers. The render owns them.
      this.indices.vertexArrayDestroyable = false;
      this.corners.vertexArrayDestroyable = false;
      this.va = createVertexArray(this, 0);
      this.program = acquirePagedColorProgram(context, degree);
      this.command = new DrawCommand({
        owner,
        modelMatrix: new Matrix4(),
        boundingVolume: new BoundingSphere(),
        vertexArray: this.va,
        shaderProgram: this.program,
        uniformMap: {
          u_records: () => this.texture,
          u_originLocal: () => this.origin,
          u_localToEye: () => this.axes,
          u_originEye: () => this.eye,
          u_color: () => owner.color,
          u_falloff: () => Math.min(owner.falloff, maximumFloat32),
          ...(this.shTexture && {
            u_pagedSh: () => this.shTexture,
            u_pagedShSlotsPerRow: () => shSlotsPerRow,
          }),
        },
        renderState: RenderState.fromCache({
          depthTest: { enabled: true, func: 0x0203 },
          depthMask: false,
          blending: BlendingState.PRE_MULTIPLIED_ALPHA_BLEND,
        }),
        pass: Pass.GAUSSIAN_SPLATS,
        count: 4,
        instanceCount: 0,
        primitiveType: PrimitiveType.TRIANGLE_STRIP,
        cull: true,
        occlude: false,
      });
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  updateTransform(frame, matrix, bounds) {
    this.updateView(frame, matrix);
    Matrix4.clone(matrix, this.command.modelMatrix);
    const flatten = this.geometry?.flatten;
    if (flatten && !this._flattenBounds) {
      const { x, y, z } = bounds.center;
      const r = bounds.radius;
      const extent = GaussianFlattenMath.expandBounds(flatten, [
        x - r,
        y - r,
        z - r,
        x + r,
        y + r,
        z + r,
      ]);
      this._flattenBounds = BoundingSphere.fromCornerPoints(
        Cartesian3.fromArray(extent),
        Cartesian3.fromArray(extent, 3),
      );
      const m = flatten.matrix;
      const delta = flatten.height - (x * m[2] + y * m[6] + z * m[10] + m[14]);
      // At an edge, Float32 membership may disagree with the CPU by a point.
      // Allow for the complete possible displacement in the depth-prefix test.
      this._depthAllowance =
        Math.abs(delta) + r * Math.hypot(m[2], m[6], m[10]) + 0.05;
    }
    BoundingSphere.transform(
      this._flattenBounds ?? bounds,
      matrix,
      this.command.boundingVolume,
    );
  }
  updateView(frame, matrix) {
    updateGaussianSourceRenderTransform(
      frame,
      matrix,
      this.origin,
      this.eye,
      this.rotation,
    );
    Matrix3.fromQuaternion(this.rotation, this.axes);
  }
  updateClipping(frame, depthReplay = false) {
    const command = this.command;
    const owner = command.owner;
    const receiver = !depthReplay && owner._videoProjectors?.length > 0;
    if (receiver && !this._videoUniforms) {
      this._videoUniforms = GaussianVideo.uniforms(owner, this.context);
      command.uniformMap = { ...command.uniformMap, ...this._videoUniforms };
    }
    if (
      !owner.clippingPlanes &&
      !owner.clippingPolygons &&
      !this.geometry?.flatten &&
      !owner._clippingState.planes &&
      !owner._clippingState.polygons &&
      !receiver
    ) {
      command.shaderProgram = this.program;
      return;
    }
    GaussianClipping.update(owner, frame, depthReplay);
    command.shaderProgram = this._variant(receiver ? "receiver" : undefined);
  }
  _variant(video) {
    const command = this.command;
    const owner = command.owner;
    const { planes, polygonMode } = owner._clippingState;
    const flatten = !!this.geometry?.flatten;
    if (!planes && !polygonMode && !flatten && !video) {
      return this.program;
    }
    if ((planes || polygonMode) && !this._clippingUniforms) {
      this._clippingUniforms = GaussianClipping.uniforms(
        owner,
        this.context,
        () => command.modelMatrix,
      );
      command.uniformMap = {
        ...command.uniformMap,
        ...this._clippingUniforms,
      };
    }
    const variants = (this._variants ??= new Map());
    const key = `${!!planes}|${polygonMode}|${flatten}|${video ?? ""}`;
    let program = variants.get(key);
    if (!program) {
      program = acquireVariant(
        this.context,
        !!planes,
        polygonMode,
        flatten,
        video,
        this.shDegree,
      );
      variants.set(key, program);
    }
    return program;
  }
  observerDepthCommand(state, frame) {
    const main = this.command;
    const commands = (this._observerCommands ??= new WeakMap());
    let entry = commands.get(state);
    if (!entry) {
      if (!this._observerRenderState) {
        this._observerRenderState = RenderState.fromCache({
          depthTest: { enabled: true, func: main.renderState.depthTest.func },
          depthMask: true,
          colorMask: { red: false, green: false, blue: false, alpha: false },
        });
      }
      const command = DrawCommand.shallowClone(main);
      command.renderState = this._observerRenderState;
      command._sceneGISGaussianObserver = true;
      entry = {
        command,
        origin: new Cartesian3(),
        eye: new Cartesian3(),
        axes: new Matrix3(),
        rotation: new Quaternion(),
      };
      commands.set(state, entry);
    }
    const { command, origin, eye, axes, rotation } = entry;
    command.shaderProgram = this._variant("depth");
    if (entry.sourceUniforms !== main.uniformMap) {
      entry.sourceUniforms = main.uniformMap;
      command.uniformMap = {
        ...main.uniformMap,
        u_originLocal: () => origin,
        u_localToEye: () => axes,
        u_originEye: () => eye,
        u_gvAlphaThreshold: () => state.gaussianAlphaThreshold,
        u_gvDepthRange: () => state.depthRange,
      };
    }
    updateGaussianSourceRenderTransform(
      frame,
      main.modelMatrix,
      origin,
      eye,
      rotation,
    );
    Matrix3.fromQuaternion(rotation, axes);
    command.instanceCount = main.instanceCount;
    return command;
  }
  upload(slot, words, sh) {
    const count = words.length / 8;
    if (this.shTexture && sh?.length !== count * this.shWords) {
      throw new RuntimeError("Incomplete paged directional color upload");
    }
    uploadRows(this.texture, slot, words, 1024, 2);
    if (!this.shTexture) {
      return words.byteLength;
    }
    const { shWords, shTexels } = this;
    const stride = shTexels * 4;
    let padded = sh;
    if (shWords !== stride) {
      // Keep SH2's ninth word private to its slot when a cut changes in place.
      padded = new Uint32Array(count * stride);
      for (let i = 0; i < count; i++) {
        padded.set(sh.subarray(i * shWords, (i + 1) * shWords), i * stride);
      }
    }
    uploadRows(this.shTexture, slot, padded, this.shSlotsPerRow, shTexels);
    return words.byteLength + padded.byteLength;
  }
  publish(ids, groups, transform, geometry) {
    if (geometry !== this.geometry) {
      const flatten = geometry?.flatten;
      if (flatten && !this._sourceToFlatten) {
        this._sourceToFlatten = new Matrix4();
        const command = this.command;
        command.uniformMap = {
          ...command.uniformMap,
          u_sgFlattenEdges: () => this._flattenTexture,
          u_sgFlattenCount: () => this.geometry.flatten.region.count,
          u_sgFlattenBounds: () => this.geometry.flatten.region.bounds,
          u_sgFlattenInverse: () => this.geometry.flatten.inverse,
          u_sgFlattenHeight: () => this.geometry.flatten.height,
          u_gaussianSourceToFlatten: () => this._sourceToFlatten,
        };
      }
      if (flatten?.region !== this.geometry?.flatten?.region) {
        this._flattenTexture = this._flattenTexture?.destroy();
        if (flatten) {
          const { data } = flatten.region;
          this._flattenTexture = new Texture({
            context: this.context,
            width: data.length / 8,
            height: 2,
            pixelFormat: PixelFormat.RGBA,
            pixelDatatype: PixelDatatype.FLOAT,
            sampler: Sampler.NEAREST,
            flipY: false,
            source: { arrayBufferView: data },
          });
        }
      }
      if (flatten) {
        Matrix4.fromArray(flatten.matrix, 0, this._sourceToFlatten);
      }
      this.geometry = geometry;
      this._flattenBounds = undefined;
      this._depthAllowance = undefined;
    }
    this.indices.copyFromArrayView(ids);
    this.command.instanceCount = ids.length;
    this._orderGroups = groups;
    this._orderTransform = transform;
  }
  colorInstanceRange(count, uniformState) {
    const range = this._colorRange;
    const step = this._colorRangeStep;
    if (
      this._orderGroups &&
      this._orderTransform === this.command.owner._transformRevision &&
      this.command.instanceCount === count
    ) {
      pagedDrawRange(count, this._orderGroups, uniformState, this, step, range);
    } else {
      range.start = 0;
      range.end = count;
    }
    range.vertexArray = this.va;
    if (range.start > 0) {
      const arrays = (this._colorRangeArrays ??= new Array(colorRangeSteps));
      const index = range.start / step;
      range.vertexArray = arrays[index] ??= createVertexArray(
        this,
        range.start,
      );
    }
    return range;
  }
  destroy() {
    if (this.context.isDestroyed() || this.context._gl.isContextLost()) {
      return;
    }
    if (this._colorRangeArrays) {
      for (const array of this._colorRangeArrays) {
        array?.destroy();
      }
    }
    this.va?.destroy();
    this.indices?.destroy();
    this.corners?.destroy();
    this.texture?.destroy();
    this.shTexture?.destroy();
    this._flattenTexture?.destroy();
    this.program?.destroy();
    if (this._observerRenderState) {
      RenderState.removeFromCache(this._observerRenderState);
    }
    if (this._variants) {
      for (const program of this._variants.values()) {
        program.destroy();
      }
      this._variants.clear();
    }
  }
}
