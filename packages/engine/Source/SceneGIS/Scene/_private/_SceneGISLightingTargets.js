import PixelFormat from "../../../Core/PixelFormat.js";
import FramebufferManager from "../../../Renderer/FramebufferManager.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";

function createTarget(context, mrt, colorAttachmentsLength = 1) {
  const target = new FramebufferManager({
    colorAttachmentsLength,
    pixelFormat: PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
  });
  try {
    target.update(context, mrt.width, mrt.height);
  } catch (error) {
    target.destroy();
    throw error;
  }
  return target;
}

function transferTarget(previous, mrt, name) {
  mrt[name] = previous[name];
  previous[name] = undefined;
}

function releaseTarget(mrt, name) {
  const target = mrt[name];
  mrt[name] = undefined;
  target?.destroy();
}

/**
 * Owns the physical storage managed by each main lighting instance.
 * @private
 */
const _SceneGISLightingTargets = {
  // The caller has detached the old layout and checked the owner, view and size.
  transfer(previous, mrt, storage) {
    if (
      storage.reflections &&
      storage.coat === previous.template.storage.coat
    ) {
      transferTarget(previous, mrt, "weights");
    }
    if (storage.ao) {
      transferTarget(previous, mrt, "indirect");
    }
    if (storage.ssil) {
      transferTarget(previous, mrt, "ssil");
    }
    if (mrt.needsRadiance) {
      transferTarget(previous, mrt, "radiance");
    }
    transferTarget(previous, mrt, "snapshot");
  },

  allocate(context, mrt, storage) {
    if (storage.reflections) {
      mrt.weights ??= createTarget(context, mrt, storage.coat ? 4 : 2);
    }
    if (storage.ao) {
      mrt.indirect ??= createTarget(context, mrt);
    }
    if (storage.ssil) {
      mrt.ssil ??= createTarget(context, mrt, 2);
    }
    if (mrt.needsRadiance) {
      mrt.radiance ??= createTarget(context, mrt);
    }
  },

  acquireSnapshot(context, mrt) {
    return (mrt.snapshot ??= createTarget(context, mrt));
  },

  releaseSnapshot(mrt) {
    releaseTarget(mrt, "snapshot");
  },

  release(mrt) {
    releaseTarget(mrt, "snapshot");
    releaseTarget(mrt, "weights");
    releaseTarget(mrt, "indirect");
    releaseTarget(mrt, "ssil");
    releaseTarget(mrt, "radiance");
  },
};

export default _SceneGISLightingTargets;
