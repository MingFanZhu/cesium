import Cartesian2 from "../../../../../Core/Cartesian2.js";
import Cartesian3 from "../../../../../Core/Cartesian3.js";
import defined from "../../../../../Core/defined.js";
import bloomBlurFragmentSource from "../../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomBlurFS.js";
import bloomCompositeFragmentSource from "../../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomCompositeFS.js";
import bloomThresholdFragmentSource from "../../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomThresholdFS.js";
import SceneGISAtmosphereReferenceFrame from "../Atmosphere/_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "../_SceneGISEnvironmentScreenPass.js";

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

function rebindBloom(resources, vertexArray) {
  if (defined(resources)) {
    resources.thresholdCommand.vertexArray = vertexArray;
    resources.horizontalBlurCommand.vertexArray = vertexArray;
    resources.verticalBlurCommand.vertexArray = vertexArray;
    resources.compositeCommand.vertexArray = vertexArray;
  }
}

/** Owns HDR bloom targets and the lens flare composite. @private */
class SceneGISEnvironmentBloomPass {
  constructor(renderer) {
    this._renderer = renderer;
    this._targets = undefined;
    this._texture = undefined;
    this._direction = new Cartesian2();
    this._sunViewportCoordinates = new Cartesian2(0.5, 0.5);
    this._sunLensVisible = false;
    this._halfPassState = undefined;
    this._fullPassState = undefined;
  }

  createUniformMap() {
    const renderer = this._renderer;
    return {
      u_bloomTexture: () => this._texture,
      u_bloomDirection: () => this._direction,
      u_sunViewportCoordinates: () => this._sunViewportCoordinates,
      u_sunLensVisible: () => this._sunLensVisible,
      u_showBloom: () => renderer._owner._showBloom,
      u_showLensFlare: () => renderer._owner._showLensFlare,
      u_bloomThreshold: () => renderer._owner._bloomThreshold,
      u_bloomIntensity: () => renderer._owner._bloomIntensity,
      u_lensFlareIntensity: () => renderer._owner._lensFlareIntensity,
    };
  }

  rebind(vertexArray) {
    rebindBloom(this._targets, vertexArray);
  }

  release() {
    destroyBloomResources(this._targets);
    this._targets = undefined;
    this._halfPassState = undefined;
    this._fullPassState = undefined;
  }

  _ensureTargets(context, width, height) {
    const renderer = this._renderer;
    const current = this._targets;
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
      candidate.blurProgram = createPostProgram(
        context,
        bloomBlurFragmentSource,
      );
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
    this._targets = candidate;
    return candidate;
  }

  _updateSunViewportCoordinates() {
    const renderer = this._renderer;
    this._sunLensVisible = false;
    this._sunViewportCoordinates.x = 0.5;
    this._sunViewportCoordinates.y = 0.5;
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
      Cartesian3.dot(renderer._sunDirection, renderer._frame.cameraUp) /
      forward;
    const width = renderer._frustum.y - renderer._frustum.x;
    const height = renderer._frustum.w - renderer._frustum.z;
    if (!(width > 0.0) || !(height > 0.0)) {
      return;
    }
    const x = (planeX - renderer._frustum.x) / width;
    const y = (planeY - renderer._frustum.z) / height;
    this._sunViewportCoordinates.x = Math.min(Math.max(x, 0.0), 1.0);
    this._sunViewportCoordinates.y = Math.min(Math.max(y, 0.0), 1.0);
    this._sunLensVisible = x >= 0.0 && x <= 1.0 && y >= 0.0 && y <= 1.0;
  }

  execute(context, colorTexture, depthTexture) {
    const renderer = this._renderer;
    this._updateSunViewportCoordinates();
    const owner = renderer._owner;
    const bloom = owner._showBloom && owner._bloomIntensity > 0;
    const flare =
      owner._showLensFlare &&
      owner._lensFlareIntensity > 0 &&
      this._sunLensVisible;
    if (!bloom && !flare) {
      return colorTexture;
    }
    const resources = this._ensureTargets(
      context,
      colorTexture.width,
      colorTexture.height,
    );
    this._halfPassState = updatePassState(
      this._halfPassState,
      context,
      resources.halfWidth,
      resources.halfHeight,
    );
    this._fullPassState = updatePassState(
      this._fullPassState,
      context,
      resources.width,
      resources.height,
    );
    renderer._inputColorTexture = colorTexture;
    renderer._depthTexture = depthTexture;
    try {
      resources.thresholdCommand.framebuffer =
        resources.thresholdFramebuffer.framebuffer;
      resources.thresholdCommand.execute(context, this._halfPassState);

      for (let octave = 0; octave < 3; ++octave) {
        // Six evenly spaced axes avoid a square finite-support footprint in either
        // world, with the same covariance and pass count as the 1/2/4 H/V schedule.
        const radius = Math.sqrt(7.0);
        const angle = (octave * Math.PI) / 6.0;
        const offsetX = radius * Math.cos(angle);
        const offsetY = radius * Math.sin(angle);
        this._texture = resources.thresholdFramebuffer.getColorTexture(0);
        this._direction.x = offsetX;
        this._direction.y = offsetY;
        resources.horizontalBlurCommand.framebuffer =
          resources.blurFramebuffer.framebuffer;
        resources.horizontalBlurCommand.execute(context, this._halfPassState);

        this._texture = resources.blurFramebuffer.getColorTexture(0);
        this._direction.x = -offsetY;
        this._direction.y = offsetX;
        resources.verticalBlurCommand.framebuffer =
          resources.thresholdFramebuffer.framebuffer;
        resources.verticalBlurCommand.execute(context, this._halfPassState);
      }

      this._texture = resources.thresholdFramebuffer.getColorTexture(0);
      resources.compositeCommand.framebuffer =
        resources.compositeFramebuffer.framebuffer;
      resources.compositeCommand.execute(context, this._fullPassState);
      return resources.compositeFramebuffer.getColorTexture(0);
    } finally {
      renderer._inputColorTexture = undefined;
      renderer._depthTexture = undefined;
      this._texture = undefined;
    }
  }
}

export default SceneGISEnvironmentBloomPass;
