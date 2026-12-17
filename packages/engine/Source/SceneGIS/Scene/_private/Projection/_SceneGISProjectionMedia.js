import DeveloperError from "../../../../Core/DeveloperError.js";
import destroyObject from "../../../../Core/destroyObject.js";
import ProjectionTexture from "./_SceneGISProjectionTexture.js";

function validateVideo(video) {
  if (
    !(video instanceof HTMLVideoElement) ||
    typeof video.requestVideoFrameCallback !== "function" ||
    typeof video.cancelVideoFrameCallback !== "function"
  ) {
    throw new DeveloperError(
      "video must be an HTMLVideoElement with video frame callback support.",
    );
  }
}

/** Per-stage binding, activation and physical upload accounting. @private */
class ProjectionMedia {
  constructor(scene, options, errorEvent) {
    this._scene = scene;
    this.errorEvent = errorEvent;
    this._active = false;
    this._registry = options.gaussianTargets?.length
      ? undefined
      : (scene._sceneGISProjectionTextures ??= new WeakMap());
    this.videoStatistics = { uploads: 0, bytes: 0, milliseconds: 0 };
    this.imageStatistics = { uploads: 0, bytes: 0, milliseconds: 0 };
    if (options.image !== undefined) {
      this.setImage(options.image);
    } else {
      this.setVideo(options.video);
    }
  }

  get video() {
    return this._resource.video;
  }
  get image() {
    return this._resource.image;
  }
  get texture() {
    return this._resource.texture;
  }
  get ready() {
    return this._resource.ready;
  }
  get error() {
    return this._resource.error;
  }

  setVideo(video) {
    validateVideo(video);
    this._bind(video, undefined);
  }

  setImage(image) {
    if (!(image instanceof HTMLImageElement)) {
      throw new DeveloperError("image must be an HTMLImageElement.");
    }
    this._bind(undefined, image);
  }

  _bind(video, image) {
    const source = video ?? image;
    let resource = this._registry?.get(source);
    if (!resource) {
      resource = new ProjectionTexture(this._scene, video, image);
      this._registry?.set(source, resource);
    }
    this._release();
    this._resource = resource;
    resource.subscribers.add(this);
    if (this._active) {
      resource.setActive(true);
    }
    if (resource.error) {
      this.errorEvent.raiseEvent(resource.error);
    }
  }

  _release() {
    const resource = this._resource;
    if (!resource) {
      return;
    }
    if (this._active) {
      resource.setActive(false);
    }
    resource.subscribers.delete(this);
    if (resource.subscribers.size === 0) {
      this._registry?.delete(resource.video ?? resource.image);
      resource.destroy();
    }
    this._resource = undefined;
  }

  setActive(active) {
    if (this._active === active) {
      return;
    }
    this._active = active;
    this._resource.setActive(active);
  }

  update(context) {
    if (this._active) {
      this._resource.update(
        context,
        this.video ? this.videoStatistics : this.imageStatistics,
      );
    }
  }
  isDestroyed() {
    return false;
  }
  destroy() {
    this._release();
    return destroyObject(this);
  }
}
export default ProjectionMedia;
