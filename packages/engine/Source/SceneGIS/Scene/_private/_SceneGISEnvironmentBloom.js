import Cartesian3 from "../../../Core/Cartesian3.js";
import defined from "../../../Core/defined.js";
import bloomBlurFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomBlurFS.js";
import bloomCompositeFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomCompositeFS.js";
import bloomThresholdFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomThresholdFS.js";
import SceneGISAtmosphereReferenceFrame from "./_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "./_SceneGISEnvironmentScreenPass.js";

const {
  createCommand,
  createPostProgram,
  createTarget,
  destroyResource,
  linearSampler,
  updatePassState,
} = ScreenPass;
function destroyBloomResources(resources) {
  if (!defined(resources)) {
    return;
  }
  destroyResource(resources.thresholdFramebuffer);
  destroyResource(resources.blurFramebuffer);
  destroyResource(resources.compositeFramebuffer);
  destroyResource(resources.thresholdProgram);
  destroyResource(resources.blurProgram);
  destroyResource(resources.compositeProgram);
}

// Stage every changed attachment before publishing any of them. Odd-to-even
// resizes can keep the same pair of half-resolution blur targets.
function resizeBloom(resources, context, width, height) {
  if (resources.width === width && resources.height === height) {
    return;
  }
  const halfWidth = Math.max(1, Math.ceil(width * 0.5));
  const halfHeight = Math.max(1, Math.ceil(height * 0.5));
  const resizeHalf =
    halfWidth !== resources.halfWidth || halfHeight !== resources.halfHeight;
  let threshold, blur, composite;
  try {
    if (resizeHalf) {
      threshold = createTarget(
        context,
        halfWidth,
        halfHeight,
        1,
        linearSampler,
      );
      blur = createTarget(context, halfWidth, halfHeight, 1, linearSampler);
    }
    composite = createTarget(context, width, height);
  } catch (error) {
    destroyResource(threshold);
    destroyResource(blur);
    throw error;
  }
  if (resizeHalf) {
    destroyResource(resources.thresholdFramebuffer);
    destroyResource(resources.blurFramebuffer);
    resources.thresholdFramebuffer = threshold;
    resources.blurFramebuffer = blur;
    resources.halfWidth = halfWidth;
    resources.halfHeight = halfHeight;
  }
  destroyResource(resources.compositeFramebuffer);
  resources.compositeFramebuffer = composite;
  resources.width = width;
  resources.height = height;
}

function ensureBloomResources(renderer, context, width, height) {
  const current = renderer._bloomResources;
  if (defined(current)) {
    resizeBloom(current, context, width, height);
    return current;
  }
  const candidate = {};
  try {
    candidate.thresholdProgram = createPostProgram(
      context,
      bloomThresholdFragmentSource,
    );
    candidate.blurProgram = createPostProgram(context, bloomBlurFragmentSource);
    candidate.compositeProgram = createPostProgram(
      context,
      bloomCompositeFragmentSource,
    );
    candidate.thresholdCommand = createCommand(
      renderer,
      candidate.thresholdProgram,
    );
    candidate.horizontalBlurCommand = createCommand(
      renderer,
      candidate.blurProgram,
    );
    candidate.verticalBlurCommand = createCommand(
      renderer,
      candidate.blurProgram,
    );
    candidate.compositeCommand = createCommand(
      renderer,
      candidate.compositeProgram,
    );
    resizeBloom(candidate, context, width, height);
  } catch (error) {
    destroyBloomResources(candidate);
    throw error;
  }
  renderer._bloomResources = candidate;
  return candidate;
}

function rebindBloom(resources, vertexArray) {
  if (defined(resources)) {
    resources.thresholdCommand.vertexArray = vertexArray;
    resources.horizontalBlurCommand.vertexArray = vertexArray;
    resources.verticalBlurCommand.vertexArray = vertexArray;
    resources.compositeCommand.vertexArray = vertexArray;
  }
}
function updateSunViewportCoordinates(renderer) {
  renderer._sunLensVisible = false;
  renderer._sunViewportCoordinates.x = 0.5;
  renderer._sunViewportCoordinates.y = 0.5;
  if (
    !renderer._perspective ||
    (renderer._mode === SceneGISAtmosphereReferenceFrame.PLANAR &&
      renderer._sunDirection.z <= 0.0)
  ) {
    return;
  }
  const forward = Cartesian3.dot(
    renderer._sunDirection,
    renderer._frame.cameraDirection,
  );
  if (!(forward > 0.0)) {
    return;
  }
  const planeX =
    Cartesian3.dot(renderer._sunDirection, renderer._frame.cameraRight) /
    forward;
  const planeY =
    Cartesian3.dot(renderer._sunDirection, renderer._frame.cameraUp) / forward;
  const width = renderer._frustum.y - renderer._frustum.x;
  const height = renderer._frustum.w - renderer._frustum.z;
  if (!(width > 0.0) || !(height > 0.0)) {
    return;
  }
  const x = (planeX - renderer._frustum.x) / width;
  const y = (planeY - renderer._frustum.z) / height;
  renderer._sunViewportCoordinates.x = Math.min(Math.max(x, 0.0), 1.0);
  renderer._sunViewportCoordinates.y = Math.min(Math.max(y, 0.0), 1.0);
  renderer._sunLensVisible = x >= 0.0 && x <= 1.0 && y >= 0.0 && y <= 1.0;
}

function executeBloom(renderer, context, colorTexture, depthTexture) {
  updateSunViewportCoordinates(renderer);
  const owner = renderer._owner;
  const bloom = owner._showBloom && owner._bloomIntensity > 0;
  const flare =
    owner._showLensFlare &&
    owner._lensFlareIntensity > 0 &&
    renderer._sunLensVisible;
  if (!bloom && !flare) {
    return colorTexture;
  }
  const resources = ensureBloomResources(
    renderer,
    context,
    colorTexture.width,
    colorTexture.height,
  );
  renderer._bloomHalfPassState = updatePassState(
    renderer._bloomHalfPassState,
    context,
    resources.halfWidth,
    resources.halfHeight,
  );
  renderer._bloomFullPassState = updatePassState(
    renderer._bloomFullPassState,
    context,
    resources.width,
    resources.height,
  );
  renderer._inputColorTexture = colorTexture;
  renderer._depthTexture = depthTexture;
  try {
    resources.thresholdCommand.framebuffer =
      resources.thresholdFramebuffer.framebuffer;
    resources.thresholdCommand.execute(context, renderer._bloomHalfPassState);

    for (let octave = 0; octave < 3; ++octave) {
      // Six evenly spaced axes avoid a square finite-support footprint in either
      // world, with the same covariance and pass count as the 1/2/4 H/V schedule.
      const radius = Math.sqrt(7.0);
      const angle = (octave * Math.PI) / 6.0;
      const offsetX = radius * Math.cos(angle);
      const offsetY = radius * Math.sin(angle);
      renderer._bloomTexture =
        resources.thresholdFramebuffer.getColorTexture(0);
      renderer._bloomDirection.x = offsetX;
      renderer._bloomDirection.y = offsetY;
      resources.horizontalBlurCommand.framebuffer =
        resources.blurFramebuffer.framebuffer;
      resources.horizontalBlurCommand.execute(
        context,
        renderer._bloomHalfPassState,
      );

      renderer._bloomTexture = resources.blurFramebuffer.getColorTexture(0);
      renderer._bloomDirection.x = -offsetY;
      renderer._bloomDirection.y = offsetX;
      resources.verticalBlurCommand.framebuffer =
        resources.thresholdFramebuffer.framebuffer;
      resources.verticalBlurCommand.execute(
        context,
        renderer._bloomHalfPassState,
      );
    }

    renderer._bloomTexture = resources.thresholdFramebuffer.getColorTexture(0);
    resources.compositeCommand.framebuffer =
      resources.compositeFramebuffer.framebuffer;
    resources.compositeCommand.execute(context, renderer._bloomFullPassState);
    return resources.compositeFramebuffer.getColorTexture(0);
  } finally {
    renderer._inputColorTexture = undefined;
    renderer._depthTexture = undefined;
    renderer._bloomTexture = undefined;
  }
}

/** Sun projection, blur targets and the final HDR composite. @private */
const SceneGISEnvironmentBloom = {
  execute: executeBloom,
  rebind: rebindBloom,
  destroy: destroyBloomResources,
};
export default SceneGISEnvironmentBloom;
