import cameraChanged, {
  insideRevisitGuard,
  keepRevisit,
} from "./_SceneGISGaussianPagedCamera.js";

/** @private */
export default class _SceneGISGaussianPagedRenderBridge {
  constructor(worker, visible, wake) {
    this._worker = worker;
    this._visible = visible;
    this._wake = wake;
    this._cameraId = 0;
    this.statistics = {};
  }

  get settled() {
    return (
      this._visible &&
      this._reportedCamera === this._cameraId &&
      this.statistics.settled === true &&
      !this._awaitingCamera &&
      !this._pendingCamera &&
      !this._pendingEnd &&
      !this._attributes &&
      !this._offer
    );
  }

  projectionCoverageReady(revision, collection, transform, geometry) {
    return (
      this.settled &&
      revision !== undefined &&
      this.statistics.coverageRevision === revision &&
      this.statistics.coverageCollection === collection &&
      this.statistics.coverageTransform === transform &&
      this.statistics.coverageGeometry === geometry
    );
  }

  setVisible(visible) {
    this._visible = visible;
    this._pendingEnd ||= visible;
    this.statistics.settled = false;
    this._worker.postMessage({ type: "visibility", visible });
  }

  setCacheLimit(maximumCacheBytes) {
    this._worker.postMessage({ type: "cacheBudget", maximumCacheBytes });
  }

  receive(message) {
    switch (message.type) {
      case "cameraSeen":
        if (message.id !== this._awaitingCamera) {
          throw new Error("Unexpected paged camera receipt");
        }
        this._awaitingCamera = undefined;
        if (this._pendingCamera && this._visible) {
          this._wake();
        }
        break;
      case "attributes":
      case "offer":
        if (this._attributes || this._offer) {
          throw new Error("Overlapping paged render transactions");
        }
        this.statistics.settled = false;
        if (message.type === "attributes") {
          this._attributes = message;
          this._region = 0;
          this._offset = 0;
        } else {
          this._offer = message;
        }
        if (this._visible) {
          this._wake();
        }
        break;
      case "statistics": {
        const previous = this.statistics;
        const wasSettled = this.settled;
        this.statistics = message.statistics;
        this._reportedCamera = message.cameraId;
        if (
          this._visible &&
          (wasSettled !== this.settled ||
            (wasSettled && previous.lruBytes !== this.statistics.lruBytes) ||
            previous.capacityBlocked !== this.statistics.capacityBlocked ||
            (previous.requiredSlots !== this.statistics.requiredSlots &&
              this.statistics.capacityBlocked))
        ) {
          this._wake();
        }
        break;
      }
      default:
        throw new Error("Unexpected paged coordinator message");
    }
  }

  frame(camera, ended, render, stats, geometry) {
    this._pendingEnd ||= ended;
    this._pendingCamera =
      this._pendingEnd || cameraChanged(this._observedCamera, camera, false);
    if (this._pendingCamera && !this._awaitingCamera) {
      const id = ++this._cameraId;
      this._awaitingCamera = id;
      this._observedCamera = camera;
      this.statistics.settled = false;
      const changedGeometry = this._sentGeometry !== geometry;
      this._sentGeometry = geometry;
      this._worker.postMessage({
        type: "camera",
        id,
        camera,
        ended: !!this._pendingEnd,
        ...(changedGeometry && { geometry }),
      });
      this._pendingEnd = this._pendingCamera = false;
    }

    const attributes = this._attributes;
    if (attributes) {
      const { words, regions, id, sh, shWords } = attributes;
      const started = performance.now();
      while (this._region < regions.length) {
        const end = this._offset + regions[this._region + 1] * 8;
        const slot = regions[this._region];
        const color = sh?.subarray(
          (this._offset / 8) * shWords,
          (end / 8) * shWords,
        );
        stats.attributeUploadBytes += render.upload(
          slot,
          words.subarray(this._offset, end),
          color,
        );
        this._offset = end;
        this._region += 2;
        if (performance.now() - started >= 3) {
          break;
        }
      }
      if (this._region === regions.length) {
        this._attributes = undefined;
        this._worker.postMessage({ type: "uploaded", id });
      } else {
        this._wake();
      }
    }

    const offer = this._offer;
    if (offer) {
      this._offer = undefined;
      const {
        id,
        base,
        target,
        transform,
        geometryRevision,
        observerRevision,
        ids,
        elapsed,
        groups,
        previewGuard,
        handoff,
      } = offer;
      const current =
        base === stats.collectionVersion &&
        transform === camera.transformRevision &&
        geometryRevision === camera.geometryRevision &&
        observerRevision === camera.observerRevision &&
        (!previewGuard || insideRevisitGuard(previewGuard, camera));
      const deferHandoff = current && handoff && keepRevisit(handoff, camera);
      const accept = current && !deferHandoff;
      if (accept) {
        render.publish(ids, groups, transform, geometry);
        stats.activeCount = ids.length;
        stats.orderVersion = id;
        stats.collectionVersion = stats.orderCollectionVersion = target;
        stats.sortMs = elapsed;
        stats.indexUploadBytes += ids.byteLength;
      }
      const buffer = ids.buffer;
      const decision = { type: "decision", id, accept, buffer };
      if (deferHandoff) {
        decision.deferHandoff = true;
      }
      this._worker.postMessage(decision, [buffer]);
    }
  }
}
