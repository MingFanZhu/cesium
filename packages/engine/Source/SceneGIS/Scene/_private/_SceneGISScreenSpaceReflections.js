import Color from "../../../Core/Color.js";
import defined from "../../../Core/defined.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import FramebufferManager from "../../../Renderer/FramebufferManager.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import AmbientOcclusion from "./_SceneGISAmbientOcclusion.js";
import ReflectionMrt from "./_SceneGISLightingMrt.js";
import ReflectionTracing from "./_SceneGISReflectionTracing.js";
import IndirectLighting from "./_SceneGISScreenSpaceIndirectLighting.js";

/**
 * Current-frame capture, traversal and native PBR radiance substitution.
 * @private
 */
const SceneGISScreenSpaceReflections = {};

function allocate(effect, scene, coat) {
  let s = effect._state;
  const context = scene.context;
  if (!defined(s)) {
    s = effect._state = {
      depth: new FramebufferManager({
        pixelFormat: PixelFormat.RED,
        pixelDatatype: PixelDatatype.FLOAT,
      }),
      clearColor: new ClearCommand({ color: Color.TRANSPARENT }),
    };
  }
  if (s.coat !== coat) {
    ReflectionMrt.destroy(s);
    s.rays?.destroy();
    s.result?.destroy();
    s.coat = coat;
    s.rays = new FramebufferManager({
      colorAttachmentsLength: coat ? 2 : 1,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    s.result = new FramebufferManager({
      colorAttachmentsLength: coat ? 2 : 1,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
  }
  for (const f of [s.rays, s.depth, s.result]) {
    f.update(context, context.drawingBufferWidth, context.drawingBufferHeight);
  }
  ReflectionTracing.allocate(effect, scene, s);
  return s;
}

SceneGISScreenSpaceReflections.prepare = function (scene) {
  const effect = scene._sceneGISScreenSpaceReflections;
  if (!defined(effect)) {
    return;
  }
  if (!effect._ready && effect._state?.tracing) {
    effect._state.tracing.valid = false;
  }
  effect._ready = false;
  if (defined(effect._state)) {
    effect._state.mainActive = false;
  }
  if (effect.enabled) {
    effect._validate();
  }
};

SceneGISScreenSpaceReflections.execute = function (scene, passState) {
  const effect = scene._sceneGISScreenSpaceReflections;
  const passes = scene.frameState.passes;
  if (
    !effect?.enabled ||
    !passes.render ||
    passes.pick ||
    passes.depth ||
    passes.pickVoxel
  ) {
    return;
  }
  const selected = ReflectionMrt.screenLayout(scene, passState);
  if (!selected) {
    return;
  }
  const s = allocate(effect, scene, selected.coat);
  s.captureDraws = 0;
  s.mainDraws = 0;
  s.mainPass = s.mainActive = ReflectionMrt.begin(
    scene,
    s,
    passState,
    selected,
  );
  const ao = scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
  ao.mainPass = s.main.ao;
  ao.prepassDraws = 0;
};

SceneGISScreenSpaceReflections.resolve = function (scene, passState, frustum) {
  const effect = scene._sceneGISScreenSpaceReflections;
  const s = effect?._state;
  if (!effect?.enabled || !s?.mainActive || !scene.frameState.passes.render) {
    return false;
  }
  const context = scene.context;
  const original = passState.framebuffer;
  try {
    ReflectionMrt.resolve(scene, s);
    context.uniformState.updateFrustum(scene.camera.frustum);
    AmbientOcclusion.resolveShared(scene, passState, s);
    const ssil = IndirectLighting.render(scene, s, s.depth.getColorTexture());
    ReflectionMrt.setIndirect(s, ssil);
    ReflectionMrt.radiance(scene, s);
    ReflectionTracing.execute(scene, s);
    passState.framebuffer = original;
    scene._sceneGISDeferred._composeLighting(s.main, passState);
    effect._ready = true;
  } finally {
    ReflectionMrt.endComposition(s);
    s.mainActive = false;
    passState.framebuffer = original;
    context.uniformState.updateFrustum(frustum);
  }
  return true;
};

SceneGISScreenSpaceReflections.destroy = function (effect) {
  effect._ready = false;
  const s = effect._state;
  if (!defined(s)) {
    return;
  }
  ReflectionMrt.destroy(s);
  s.rays.destroy();
  const scene = effect._scene;
  const depth = s.depth.getColorTexture();
  scene._sceneGISDeferred?._detachLinearDepth(depth);
  AmbientOcclusion.detachDepth(scene, depth);
  s.depth.destroy();
  s.result.destroy();
  ReflectionTracing.destroy(s);
  effect._state = undefined;
};

export default SceneGISScreenSpaceReflections;
