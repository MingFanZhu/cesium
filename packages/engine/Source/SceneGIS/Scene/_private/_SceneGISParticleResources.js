import BoundingRectangle from "../../../Core/BoundingRectangle.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import Color from "../../../Core/Color.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import BlendingState from "../../../Scene/BlendingState.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import ContextLimits from "../../../Renderer/ContextLimits.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import Pass from "../../../Renderer/Pass.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import RenderState from "../../../Renderer/RenderState.js";
import Sampler from "../../../Renderer/Sampler.js";
import ShaderProgram from "../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import Texture from "../../../Renderer/Texture.js";
import particleState from "../../../Shaders/SceneGIS/Particles/SceneGISParticleState.js";
import particleUpdate from "../../../Shaders/SceneGIS/Particles/SceneGISParticleUpdate.js";
import particleVertex from "../../../Shaders/SceneGIS/Particles/SceneGISParticleVS.js";
import particleFragment from "../../../Shaders/SceneGIS/Particles/SceneGISParticleFS.js";

function createTarget(context, width, height, attachments) {
  const textures = [];
  try {
    for (let i = 0; i < attachments; ++i) {
      textures.push(
        new Texture({
          context,
          width,
          height,
          pixelFormat: PixelFormat.RGBA,
          pixelDatatype: PixelDatatype.FLOAT,
          sampler: Sampler.NEAREST,
        }),
      );
    }
    return new Framebuffer({ context, colorTextures: textures });
  } catch (error) {
    for (const texture of textures) {
      texture.destroy();
    }
    throw error;
  }
}

function release(state) {
  if (!state) {
    return;
  }
  state.updateCommand?.shaderProgram.destroy();
  state.drawCommand?.shaderProgram.destroy();
  state.image?.destroy();
  state.order?.destroy();
  state.pickId?.destroy();
  for (const buffer of state.buffers) {
    buffer.destroy();
  }
}

// An indexed, fixed population supplies its own position/age update shader.
// User-programmable systems always keep all four FP32 fields.
function createResources(system, context, order) {
  const indexed = order !== undefined;
  const attachments = indexed ? 1 : 4;
  if (
    !context.webgl2 ||
    !context.colorBufferFloat ||
    ContextLimits.maximumColorAttachments < attachments ||
    ContextLimits.maximumDrawBuffers < attachments
  ) {
    throw new RuntimeError(
      "GPU particles require WebGL2 and sufficient floating-point color attachments.",
    );
  }
  const width = indexed
    ? 2 ** Math.ceil(Math.log2(system.maximumParticles) / 2)
    : Math.ceil(Math.sqrt(system.maximumParticles));
  const height = Math.ceil(system.maximumParticles / width);
  if (Math.max(width, height) > ContextLimits.maximumTextureSize) {
    throw new RuntimeError(
      "Particle capacity exceeds this context's texture size limit.",
    );
  }
  const state = {
    context,
    width,
    height,
    used: 0,
    viewports: [],
    clearUnused: new ClearCommand({ color: new Color(0, 0, 0, -1) }),
    buffers: [],
    index: 0,
    deltaTime: 0,
    reset: true,
    spawn: new Cartesian4(),
    serial: 0,
    bytes: width * height * 32 * attachments,
  };
  try {
    state.buffers.push(createTarget(context, width, height, attachments));
    state.buffers.push(createTarget(context, width, height, attachments));
    const inputs = {
      u_sgPosition: () => state.buffers[state.index].getColorTexture(0),
    };
    if (indexed) {
      state.order = new Texture({
        context,
        pixelFormat: PixelFormat.RED,
        pixelDatatype: PixelDatatype.FLOAT,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: { width, height, arrayBufferView: order },
      });
      state.bytes += state.order.sizeInBytes;
      inputs.u_sgOrder = () => state.order;
      inputs.u_sgSeed = () => system.seed;
    } else {
      inputs.u_sgVelocity = () => state.buffers[state.index].getColorTexture(1);
      inputs.u_sgColor = () => state.buffers[state.index].getColorTexture(2);
      inputs.u_sgStyle = () => state.buffers[state.index].getColorTexture(3);
      state.pickId = context.createPickId({ primitive: system, id: system.id });
      inputs.u_sgPickColor = () => state.pickId.color;
    }
    state.updateCommand = context.createViewportQuadCommand(
      new ShaderSource({
        sources: indexed
          ? [particleState, system.simulationShader]
          : [particleState, system.simulationShader, particleUpdate],
      }),
      {
        owner: system,
        uniformMap: {
          ...system.uniformMap,
          ...inputs,
          u_sgCapacity: () => system.maximumParticles,
          u_sgUsed: () => state.used,
          u_sgDeltaTime: () => state.deltaTime,
          u_sgReset: () => state.reset,
          u_sgSpawn: () => state.spawn,
          u_sgSerial: () => state.serial,
          u_sgSeed: () => system.seed,
        },
      },
    );
    // Compile during candidate construction so invalid user shaders release all resources.
    void state.updateCommand.shaderProgram.allUniforms;
    if (system._image) {
      state.image = new Texture({ context, source: system._image });
    }
    state.drawCommand = new DrawCommand({
      owner: system,
      vertexArray: context.getViewportQuadVertexArray(),
      instanceCount: system.maximumParticles,
      pass: Pass.TRANSLUCENT,
      pickId: indexed ? undefined : "u_sgPickColor",
      boundingVolume: new BoundingSphere(),
      shaderProgram: ShaderProgram.fromCache({
        context,
        vertexShaderSource: new ShaderSource({
          defines: indexed ? ["SCENEGIS_INDEXED_POSITION_POOL"] : [],
          sources: [particleState, system.renderShader, particleVertex],
        }),
        fragmentShaderSource: particleFragment,
        attributeLocations: { a_corner: 0 },
      }),
      uniformMap: {
        ...system.uniformMap,
        ...inputs,
        u_sgHasImage: () => !!state.image,
        u_sgImage: () => state.image ?? context.defaultTexture,
      },
      renderState: RenderState.fromCache({
        depthTest: { enabled: true },
        depthMask: false,
        blending: BlendingState.ALPHA_BLEND,
      }),
    });
    void state.drawCommand.shaderProgram.allUniforms;
    return state;
  } catch (error) {
    release(state);
    throw error;
  }
}

function simulate(state) {
  const rows = state.reset ? state.height : Math.ceil(state.used / state.width);
  const level = Math.ceil(Math.log2(rows));
  const command = state.updateCommand;
  command.renderState = state.viewports[level] ??= RenderState.fromCache({
    viewport: new BoundingRectangle(
      0,
      0,
      state.width,
      Math.min(state.height, 2 ** level),
    ),
  });
  command.framebuffer = state.buffers[1 - state.index];
  command.execute(state.context);
  if (state.reset && state.used < state.width * state.height) {
    // Clipped future updates leave untouched rows in the alternate target.
    state.clearUnused.framebuffer = state.buffers[state.index];
    state.clearUnused.execute(state.context);
  }
  state.index = 1 - state.index;
}

/**
 * Owns the GPU targets, programs, sprite and picking resources of one system.
 * @private
 */
const SceneGISParticleResources = {
  create: createResources,
  simulate,
  release,
};
export default SceneGISParticleResources;
