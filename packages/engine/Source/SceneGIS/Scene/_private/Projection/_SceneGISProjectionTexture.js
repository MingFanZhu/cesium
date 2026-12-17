import RuntimeError from "../../../../Core/RuntimeError.js";
import destroyObject from "../../../../Core/destroyObject.js";
import Sampler from "../../../../Renderer/Sampler.js";
import Texture from "../../../../Renderer/Texture.js";
import TextureMinificationFilter from "../../../../Renderer/TextureMinificationFilter.js";
import TextureMagnificationFilter from "../../../../Renderer/TextureMagnificationFilter.js";

/** One borrowed element's upload and notification lifecycle. @private */
class ProjectionTexture {
  constructor(scene, video, image) {
    this._scene = scene;
    this.video = video;
    this.image = image;
    this.subscribers = new Set();
    this._activeCount = 0;
    this._generation = 0;
    this._callback = undefined;
    this._listeners = [];
    this.texture = undefined;
    this.ready = false;
    this.error = undefined;
    this._dirty = true;

    if (video) {
      this._watchVideo(video);
    } else {
      this._watchImage(image);
    }
  }

  get _active() {
    return this._activeCount > 0;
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

  _watchVideo(video) {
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

  _watchImage(image) {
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
    const wasActive = this._active;
    this._activeCount += active ? 1 : -1;
    if (wasActive === this._active) {
      return;
    }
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

  _fail(error) {
    this._cancel();
    this.ready = false;
    this.error = error;
    this._dirty = false;

    if (this._active) {
      this._scene.requestRender();
    }
    for (const media of this.subscribers) {
      media.errorEvent.raiseEvent(error);
    }
  }

  update(context, statistics) {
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
    this._cancel();
    for (const remove of this._listeners) {
      remove();
    }
    this.texture?.destroy();
    return destroyObject(this);
  }
}

export default ProjectionTexture;
