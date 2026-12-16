import destroyObject from "../../../Core/destroyObject.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import PostProcessStage from "../../../Scene/PostProcessStage.js";
import Texture2DArray from "../../Renderer/_SceneGISTexture2DArray.js";
import baseMaterial from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredBaseMaterial.js";
import debugShader from "../../../Shaders/SceneGIS/Rendering/SceneGISGBufferDebug.js";

function emptyMaterialArray(context) {
  return (context.cache.sceneGISGBufferEmptyMaterialArray ??=
    new Texture2DArray({
      context,
      width: 1,
      height: 1,
      layers: 1,
    }));
}

/** Read-only inspector of the Scene's deferred material targets. @private */
class _SceneGISGBuffer {
  constructor(scene) {
    if (
      !scene ||
      scene.isDestroyed() ||
      !scene._sceneGISDeferred ||
      scene._sceneGISGBuffer
    ) {
      throw new DeveloperError(
        "G-buffer inspection requires a live deferred Scene without an existing inspector.",
      );
    }
    this._scene = scene;
    this._enabled = false;
    this.debugView = 0;
    this._debug = scene.postProcessStages.add(
      new PostProcessStage({
        fragmentShader: `${baseMaterial}
${debugShader}`,
        uniforms: {
          u_sceneGISDeferredBaseMaterial: () =>
            this.ready
              ? scene._sceneGISDeferred._raw.texture
              : emptyMaterialArray(scene.context),
          u_depth: () =>
            this.ready
              ? scene._sceneGISDeferred._linearDepth
              : scene.context.defaultTexture,
          u_view: () => this.debugView,
          u_ready: () => this.ready,
        },
      }),
    );
    this._debug.enabled = false;
    this._removePreRender = scene.preRender.addEventListener(() => {
      this._debug.enabled = this.enabled && this.debugView !== 0;
    });
    scene._sceneGISGBuffer = this;
  }

  get enabled() {
    return this._enabled;
  }
  set enabled(value) {
    if (typeof value !== "boolean") {
      throw new DeveloperError("enabled must be boolean.");
    }
    this._enabled = value;
    this._debug.enabled = value && this.debugView !== 0;
    this._scene.requestRender();
  }
  get ready() {
    return this.enabled && this._scene._sceneGISDeferred?.ready === true;
  }

  isDestroyed() {
    return false;
  }
  destroy() {
    this._removePreRender();
    this._scene.postProcessStages.remove(this._debug);
    this._scene._sceneGISGBuffer = undefined;
    this._scene = undefined;
    return destroyObject(this);
  }
}
export default _SceneGISGBuffer;
