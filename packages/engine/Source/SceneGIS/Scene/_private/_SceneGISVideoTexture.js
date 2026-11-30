import DeveloperError from "../../../Core/DeveloperError.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import destroyObject from "../../../Core/destroyObject.js";
import Sampler from "../../../Renderer/Sampler.js";
import Texture from "../../../Renderer/Texture.js";
import TextureMinificationFilter from "../../../Renderer/TextureMinificationFilter.js";
import TextureMagnificationFilter from "../../../Renderer/TextureMagnificationFilter.js";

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

/** Owns the texture for one borrowed video or still image. @private */
class ProjectionTexture {
  constructor(scene, options, errorEvent) {
    this._scene = scene;
    this._errorEvent = errorEvent;
    this._active = false;
    this._generation = 0;
    this._callback = undefined;
    this._listeners = [];
    this.texture = undefined;
    this.videoStatistics = { uploads: 0, bytes: 0, milliseconds: 0 };
    this.imageStatistics = { uploads: 0, bytes: 0, milliseconds: 0 };
    if (options.image !== undefined) {
      this.setImage(options.image);
    } else {
      this.setVideo(options.video);
    }
  }

  _setSource(video, image) {
    this._detach();
    this.video = video;
    this.image = image;
    this.ready = false;
    this.error = undefined;
    this._dirty = true;
  }

  _listen(source, name, callback) {
    source.addEventListener(name, callback);
    this._listeners.push(() => source.removeEventListener(name, callback));
  }

  _markDirty() {
    this._dirty = true;
    if (this._active) {
      this._scene.requestRender();
    }
  }

  setVideo(video) {
    validateVideo(video);
    this._setSource(video, undefined);
    const listen = (name, callback) => {
      this._listen(video, name, callback);
    };
    const dirty = () => {
      this._markDirty();
    };
    for (const name of ["emptied", "loadstart"]) {
      listen(name, () => {
        this._cancel();
        this.ready = false;
        this.error = undefined;
        dirty();
        this._schedule();
      });
    }
    listen("seeking", () => {
      this.ready = false;
      dirty();
    });
    listen("resize", () => {
      this.ready = false;
      dirty();
    });
    for (const name of ["loadeddata", "seeked"]) {
      listen(name, dirty);
    }
    listen("error", () => {
      this._fail(
        new RuntimeError(video.error?.message || "Video media failed."),
      );
    });
    if (video.error) {
      this._fail(
        new RuntimeError(video.error.message || "Video media failed."),
      );
    } else {
      this._schedule();
    }
    dirty();
  }

  setImage(image) {
    if (!(image instanceof HTMLImageElement)) {
      throw new DeveloperError("image must be an HTMLImageElement.");
    }
    this._setSource(undefined, image);
    this._listen(image, "load", () => {
      this.error = undefined;
      this.ready = false;
      this._markDirty();
    });
    this._listen(image, "error", () => this._failImage());
  }

  _failImage() {
    if (!this.error) {
      this._fail(new RuntimeError("Projection image failed to load."));
    }
  }

  setActive(active) {
    if (active === this._active) {
      return;
    }
    this._active = active;
    if (active && this.video) {
      // A disabled stage may have missed media frames while retaining its texture.
      this._dirty = true;
      this._schedule();
    } else if (!active && this.video) {
      this._cancel();
    }
  }

  _schedule() {
    if (!this._active || this.error || this._callback !== undefined) {
      return;
    }
    const generation = this._generation;
    this._callback = this.video.requestVideoFrameCallback(() => {
      if (generation !== this._generation) {
        return;
      }
      this._callback = undefined;
      this._dirty = true;
      this._scene.requestRender();
      this._schedule();
    });
  }

  _cancel() {
    this._generation++;
    if (this._callback !== undefined) {
      this.video.cancelVideoFrameCallback(this._callback);
      this._callback = undefined;
    }
  }

  _detach() {
    this._cancel();
    for (const remove of this._listeners) {
      remove();
    }
    this._listeners.length = 0;
  }

  _fail(error) {
    this._cancel();
    this.ready = false;
    this.error = error;
    this._dirty = false;
    this._errorEvent.raiseEvent(error);
    if (this._active) {
      this._scene.requestRender();
    }
  }

  update(context) {
    const video = this.video;
    const image = this.image;
    if (image) {
      if (!image.complete || !image.naturalWidth || !image.naturalHeight) {
        this.ready = false;
        if (
          this._active &&
          image.complete &&
          (image.currentSrc ||
            image.getAttribute("src") ||
            image.getAttribute("srcset"))
        ) {
          this._failImage();
        }
        return;
      }
    } else if (video.seeking || video.readyState < 2) {
      this.ready = false;
      return;
    }
    if (!this._active || !this._dirty || this.error) {
      return;
    }
    const start = performance.now();
    try {
      const width = image ? image.naturalWidth : video.videoWidth;
      const height = image ? image.naturalHeight : video.videoHeight;
      const source = image ?? video;
      const statistics = image ? this.imageStatistics : this.videoStatistics;
      if (
        !this.texture ||
        this.texture.width !== width ||
        this.texture.height !== height
      ) {
        const next = new Texture({
          context,
          source,
          sampler: new Sampler({
            minificationFilter: TextureMinificationFilter.LINEAR,
            magnificationFilter: TextureMagnificationFilter.LINEAR,
          }),
        });
        this.texture?.destroy();
        this.texture = next;
      } else {
        this.texture.copyFrom({ source });
      }
      statistics.uploads++;
      statistics.bytes += width * height * 4;
      statistics.milliseconds = performance.now() - start;
      this._dirty = false;
      this.ready = true;
    } catch (error) {
      this._fail(error);
    }
  }

  isDestroyed() {
    return false;
  }

  destroy() {
    this._detach();
    this.texture?.destroy();
    return destroyObject(this);
  }
}

export default ProjectionTexture;
