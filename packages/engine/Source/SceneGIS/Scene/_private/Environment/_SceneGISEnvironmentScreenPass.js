import BoundingRectangle from "../../../../Core/BoundingRectangle.js";
import defined from "../../../../Core/defined.js";
import DrawCommand from "../../../../Renderer/DrawCommand.js";
import FramebufferManager from "../../../../Renderer/FramebufferManager.js";
import PixelDatatype from "../../../../Renderer/PixelDatatype.js";
import PixelFormat from "../../../../Core/PixelFormat.js";
import PassState from "../../../../Renderer/PassState.js";
import PrimitiveType from "../../../../Core/PrimitiveType.js";
import RenderState from "../../../../Renderer/RenderState.js";
import Sampler from "../../../../Renderer/Sampler.js";
import ShaderProgram from "../../../../Renderer/ShaderProgram.js";
import vertexSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsVS.js";

const attributeLocations = { position: 0 };
const linearSampler = new Sampler();
function destroyResource(resource) {
  if (
    defined(resource) &&
    (typeof resource.isDestroyed !== "function" || !resource.isDestroyed())
  ) {
    resource.destroy();
  }
}

function createPostProgram(context, fragmentSource, waitForLink = true) {
  const program = ShaderProgram.fromCache({
    context,
    vertexShaderSource: vertexSource,
    fragmentShaderSource: fragmentSource,
    attributeLocations,
  });
  try {
    if (waitForLink) {
      program._bind();
    }
  } catch (error) {
    destroyResource(program);
    throw error;
  }
  return program;
}

function createCommand(
  renderer,
  shaderProgram,
  vertexArray = renderer._resources.vertexArray,
  uniformMap = renderer._uniformMap,
) {
  return new DrawCommand({
    vertexArray,
    shaderProgram,
    uniformMap,
    renderState: RenderState.fromCache({
      cull: { enabled: false },
      depthTest: { enabled: false },
      depthMask: false,
    }),
    primitiveType: PrimitiveType.TRIANGLE_STRIP,
    count: 4,
    owner: renderer,
  });
}

function createTarget(
  context,
  width,
  height,
  colorAttachmentsLength = 1,
  sampler,
) {
  const target = new FramebufferManager({
    colorAttachmentsLength,
    depth: false,
    depthStencil: false,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    pixelFormat: PixelFormat.RGBA,
  });
  try {
    target.update(
      context,
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
    if (defined(sampler)) {
      target.getColorTexture(0).sampler = sampler;
    }
    return target;
  } catch (error) {
    target.destroy();
    throw error;
  }
}

function matches(target, width, height) {
  return (
    defined(target) &&
    !target.isDirty(
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    )
  );
}

function ensureTarget(
  resources,
  name,
  context,
  width,
  height,
  attachments = 1,
) {
  const current = resources[name];
  if (matches(current, width, height)) {
    return current;
  }
  const next = createTarget(context, width, height, attachments);
  resources[name] = next;
  destroyResource(current);
  return next;
}
function updatePassState(passState, context, width, height) {
  if (!defined(passState)) {
    passState = new PassState(context);
    passState.viewport = new BoundingRectangle();
  }
  passState.viewport.x = 0;
  passState.viewport.y = 0;
  passState.viewport.width = width;
  passState.viewport.height = height;
  return passState;
}

/** Shared RGBA16F screen passes. Each caller owns its targets and programs. @private */
const SceneGISEnvironmentScreenPass = {
  attributeLocations,
  linearSampler,
  destroyResource,
  createPostProgram,
  createCommand,
  createTarget,
  matches,
  ensureTarget,
  updatePassState,
};
export default SceneGISEnvironmentScreenPass;
