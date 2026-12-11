import cameraChanged, {
  insideRevisitGuard,
  keepRevisit,
  sameMatrix,
} from "./_SceneGISGaussianPagedCamera.js";
import Allocator from "./_SceneGISGaussianPagedAllocator.js";
import Cuts, {
  applyDesired,
  updateDemand,
  satisfyDemand,
} from "./_SceneGISGaussianPagedCuts.js";
import Pages from "./_SceneGISGaussianPagedPages.js";
import {
  planCandidate,
  prepare,
  prepareStep,
} from "./_SceneGISGaussianPagedPrepare.js";

const minDot = Math.cos((5 * Math.PI) / 180);

/** @private */
export default class _SceneGISGaussianPagedRuntime {
  constructor(asset, options, order, wake, post, fail) {
    const {
      budget,
      maximumCacheBytes,
      capacity,
      version,
      serial,
      camera,
      geometry,
      dataUrl,
      selectionUrl,
    } = options;
    this.order = order;
    this.post = post;
    const { spec, table, counts, allowWholeFile } = asset;
    this.asset = { spec, table, counts };
    this.budget = budget;
    this.wake = wake;
    this.cuts = new Cuts(this.asset, maximumCacheBytes);
    this.ranges = new Allocator(spec.roots, capacity);
    this.count = this.targetCount = spec.roots;
    this.version = version;
    this.serial = serial;
    this.anchor = camera;
    this.geometry = this._orderGeometry = geometry;
    this.cameraRevision = 0;
    this.acceptedEvaluation = 0;
    this.missing = new Map();
    this.settled = false;
    this.pages = new Pages(
      { spec, payload: asset.payload, allowWholeFile },
      dataUrl,
      (batch) => {
        satisfyDemand(this.missing, batch);
        if (this.cuts.arrive(batch, this.flight?.levels)) {
          this.changed();
        }
        wake();
      },
      fail,
    );
    this.selector = new Worker(selectionUrl, { type: "module" });
    this.selector.onerror = (e) => fail(new Error(e.message));
    this.selector.onmessageerror = () =>
      fail(new Error("Unreadable selector delta"));
    this.selector.onmessage = ({ data: m }) => {
      if (this.destroyed) {
        return;
      }
      try {
        if (m.type === "error") {
          throw Error(m.message);
        }
        if (!this.selecting || m.cameraRevision !== this.sentRevision) {
          throw Error("Unexpected selector reply");
        }
        this.selecting = false;
        this._evaluatedView = {
          camera: this._selectionCamera,
          guard: m.revisitGuard,
        };
        this._selectionCamera = undefined;
        this._deferredHandoff = undefined;
        this.acceptedEvaluation = m.cameraRevision;
        this.stats.evaluations++;
        this.stats.lookupGET += m.lookupGET ?? 0;
        this.stats.lookupBytes += m.lookupBytes ?? 0;
        this.stats.lastSelectionMs = m.lodEvaluationMs;
        this.stats.guardRevision = m.guardRevision;
        this.stats.flattenSelectionBytes = m.flattenSelectionBytes ?? 0;
        if (m.ids.length) {
          this.targetCount = applyDesired(
            this,
            m.ids,
            m.values,
            this.targetCount,
          );
          if (updateDemand(this, m.ids, m.values)) {
            this.changed();
          }
          this.cuts.release(this.flight?.levels);
          this._demandPlanDirty = true;
        }
        if (
          this._demandPlanDirty &&
          this._evaluatedView.camera.observerRevision ===
            this.camera.observerRevision
        ) {
          this._demandPlanDirty = false;
          const { counts, spec } = this.asset;
          this.pages.plan(this.missing.values(), ({ r, count }) =>
            Math.max(0, counts[r * spec.height + this.cuts.active[r]] - count),
          );
        }
        wake();
      } catch (e) {
        fail(e);
      }
    };
    const { raw, loss, cellRoots, residual } = asset;
    this.selector.postMessage({
      asset: { spec, raw, table, loss, counts, cellRoots },
      residual,
      allowWholeFile,
      budget: this.budget,
    });
    this.stats = {
      evaluations: 0,
      lookupGET: 0,
      lookupBytes: 0,
      collections: 0,
      orders: 0,
      rejected: 0,
      centerBytes: 0,
      sourceBytes: 0,
      capacityBlocked: false,
      requiredSlots: 0,
      lastAttributeBytes: 0,
      lastCenterBytes: 0,
      lastSourceBytes: 0,
      flattenCenterBytes: options.flattenCenterBytes ?? 0,
      flattenSelectionBytes: 0,
    };
  }
  changed() {
    this.resolveDirty = true;
    this.stats.capacityBlocked = false;
    this.settled = false;
  }
  observe(camera, ended, geometry) {
    this._observedCamera = camera;
    this._deferredHandoff = undefined;
    const old = this.camera;
    if (old && old.observerRevision !== camera.observerRevision) {
      this._revisitView = this._visiblePreview = this._revisitEntry = undefined;
      this._settledEvaluation = undefined;
      this.changed();
    }
    if (geometry && geometry.revision !== this.geometry?.revision) {
      this.geometry = geometry;
      this._revisitView = this._visiblePreview = this._revisitEntry = undefined;
      this._settledEvaluation = undefined;
      this.changed();
    }
    const changed = cameraChanged(old, camera, ended);
    if (changed) {
      camera.cameraRevision = ++this.cameraRevision;
      this.camera = camera;
      this.exact =
        this.exact ||
        !old ||
        old.transformRevision !== camera.transformRevision ||
        old.geometryRevision !== camera.geometryRevision ||
        old.width !== camera.width ||
        old.height !== camera.height ||
        !sameMatrix(old.projectionMatrix, camera.projectionMatrix);
    }
    if (ended) {
      this.exact = true;
    }
    if (changed || ended) {
      this.evaluationDirty = true;
      this.settled = false;
    }
    const view = this._revisitView;
    if (!view) {
      return;
    }
    if (!insideRevisitGuard(view.guard, camera)) {
      view.left = true;
      this._revisitEntry = undefined;
      if (this._visiblePreview) {
        this._visiblePreview = undefined;
        this.changed();
      }
    } else if (view.left) {
      view.left = false;
      const confirmed = this._showsRememberedView(view);
      const entry = (this._revisitEntry = {
        view,
        revision: this.cameraRevision,
        pending: !confirmed,
        confirmed,
      });
      if (confirmed) {
        this._visiblePreview = entry;
      }
      this.changed();
    }
  }
  evaluate() {
    if (!this.evaluationDirty || this.selecting) {
      return;
    }
    const cuts = this.cuts,
      available = new Uint16Array(cuts.active.length);
    for (const cut of cuts.pins.values()) {
      available[cut.r] |= 1 << cut.l;
    }
    for (const cut of cuts.store.byCut.values()) {
      available[cut.r] |= 1 << cut.l;
    }
    this.selecting = true;
    this.evaluationDirty = false;
    this.sentRevision = this.cameraRevision;
    this._selectionCamera = this.camera;
    const changedGeometry = this._selectionGeometry !== this.geometry;
    this._selectionGeometry = this.geometry;
    this.selector.postMessage(
      {
        camera: this.camera,
        cameraRevision: this.sentRevision,
        active: cuts.active,
        available,
        ...(changedGeometry && { geometry: this.geometry }),
      },
      [available.buffer],
    );
  }
  _freshTarget(entry) {
    return this.acceptedEvaluation >= entry.revision && !this.missing.size;
  }
  _showsRememberedView(view) {
    // The main frame can already be drawing a new collection before its ACK.
    const active =
      (this.flight?.accept && this.flight.levels) || this.cuts.active;
    return (
      active === view.levels ||
      active.every((level, tree) => level === view.levels[tree])
    );
  }
  _handoff(evaluation = this._evaluatedView) {
    const preview = this._visiblePreview;
    const remembered = this._revisitView;
    const confirmed =
      preview?.confirmed ??
      (remembered?.left && this._showsRememberedView(remembered));
    if (!preview && !confirmed) {
      return;
    }
    const view = preview?.view ?? remembered;
    return {
      guard: view.guard,
      history: view.camera,
      candidate: evaluation.camera,
      confirmed,
    };
  }
  _resolveGeometry() {
    if (
      this._deferredHandoff &&
      this._deferredHandoff === this._evaluatedView
    ) {
      return false;
    }
    const preview = this._visiblePreview;
    if (!preview) {
      return true;
    }
    return (
      this._freshTarget(preview) &&
      !keepRevisit(this._handoff(), this._observedCamera)
    );
  }
  _planPreview() {
    const entry = this._revisitEntry;
    if (!entry?.pending) {
      return;
    }
    entry.pending = false;
    const levels = entry.view.levels;
    if (
      this.acceptedEvaluation >= entry.revision ||
      !this.cuts.hasLevels(levels)
    ) {
      return;
    }
    const candidate = planCandidate(
      this.ranges,
      this.cuts,
      levels,
      this.budget,
      this.count,
    );
    // A partial plan may have removed some current details without restoring
    // the remembered view. Leave that transition to the authority.
    if (candidate.plan && candidate.levels === levels) {
      this.cuts.pinChanges(candidate.plan);
      return candidate;
    }
  }
  useful(job) {
    if (
      job.geometry !== this.geometry ||
      job.observerRevision !== this.camera.observerRevision
    ) {
      return false;
    }
    if (!job.plan) {
      return true;
    }
    if (job.preview) {
      return (
        job.preview === this._revisitEntry && !this._freshTarget(job.preview)
      );
    }
    if (this._visiblePreview) {
      const handoff = job.handoff ?? this._handoff(job.evaluation);
      if (keepRevisit(handoff, this._observedCamera)) {
        return false;
      }
    }
    return job.plan.changes.some(({ tree, level }) => {
      const active = this.cuts.active[tree],
        ready = this.cuts.candidateLevel(tree);
      return (
        (active < level && level <= ready) || (active > level && level >= ready)
      );
    });
  }
  issue() {
    if (this.flight) {
      return;
    }
    let plan, levels, preview;
    if (
      this.resolveDirty &&
      this._evaluatedView?.camera?.geometryRevision ===
        this.geometry?.revision &&
      this._evaluatedView?.camera?.observerRevision ===
        this.camera.observerRevision &&
      this._resolveGeometry()
    ) {
      this.resolveDirty = false;
      const revisit = this._planPreview();
      preview = revisit && this._revisitEntry;
      const res =
        revisit ??
        planCandidate(
          this.ranges,
          this.cuts,
          this.cuts.resolve(),
          this.budget,
          this.count,
        );
      plan = res.plan;
      levels = res.levels;
      this.stats.capacityBlocked = !!res.requiredSlots && !plan;
      this.stats.requiredSlots =
        res.requiredSlots ??
        plan?.required ??
        this.ranges.roots + this.ranges.detailCount;
    }
    const d = this.camera.direction,
      a = this.anchor.direction;
    const final =
      this.exact && this.anchor.cameraRevision !== this.cameraRevision;
    if (!plan && !final && d[0] * a[0] + d[1] * a[1] + d[2] * a[2] > minDot) {
      return;
    }
    const count = plan ? this.cuts.count(levels) : this.count;
    if (count > this.budget || plan?.extra) {
      throw Error("Illegal candidate layout");
    }
    const job = (this.flight = {
      id: ++this.serial,
      base: this.version,
      target: this.version + (plan ? 1 : 0),
      count,
      levels,
      plan,
      geometry: this.geometry,
      observerRevision: this.camera.observerRevision,
      preview,
      evaluation: plan && this._evaluatedView,
      handoff: plan && !preview ? this._handoff() : undefined,
    });
    prepare(job, this.cuts);
  }
  send(job) {
    job.camera = this.camera;
    job.sent = true;
    const { edits, centers, sources } = job;
    const changedGeometry = this._orderGeometry !== job.geometry;
    this._orderGeometry = job.geometry;
    this.order.postMessage(
      {
        type: "sort",
        id: job.id,
        base: job.base,
        target: job.target,
        count: job.count,
        collection: !!job.plan,
        camera: [...job.camera.position, ...job.camera.direction],
        edits,
        centers,
        sources,
        roots: 0,
        ...(changedGeometry && { geometry: job.geometry }),
      },
      [edits.buffer, centers.buffer, sources.buffer],
    );
    this.stats.centerBytes += job.centerBytes;
    this.stats.sourceBytes += job.sourceBytes;
  }
  reply(m) {
    const j = this.flight;
    if (!j || m.id !== j.id) {
      throw Error("Unexpected order transaction");
    }
    if (m.type === "ack") {
      if (!j.decided || m.version !== (j.accept ? j.target : this.version)) {
        throw new Error("Invalid collection ACK");
      }
      if (j.accept) {
        if (j.plan) {
          this.cuts.active = j.levels;
          this.stats.collections++;
        }
        this.count = j.count;
        this.version = j.target;
        this.anchor = j.camera;
        this.stats.orders++;
      }
      if (j.plan) {
        this.ranges.finish(j.plan, j.accept);
      }
      this.flight = undefined;
      this.cuts.release();
      if (j.plan) {
        this.changed();
      }
    } else {
      if (
        j.result ||
        j.offered ||
        j.decided ||
        m.base !== j.base ||
        m.target !== j.target ||
        m.geometryRevision !== j.geometry?.revision ||
        m.ids.length !== j.count
      ) {
        throw new Error("Order version or length mismatch");
      }
      j.result = m;
      this.stats.flattenCenterBytes = m.flattenCenterBytes ?? 0;
    }
  }
  uploaded(id) {
    const job = this.flight;
    if (!job || job.id !== id || !job.attributesReady || job.renderUploaded) {
      throw new Error("Unexpected paged upload completion");
    }
    job.renderUploaded = true;
  }
  decide(id, accept, buffer, deferHandoff) {
    const job = this.flight;
    if (!job?.offered || job.id !== id) {
      throw new Error("Unexpected paged render decision");
    }
    this.finish(job, accept, buffer);
    if (accept && job.plan) {
      this._visiblePreview =
        job.preview === this._revisitEntry ? job.preview : undefined;
    } else if (deferHandoff && job.handoff) {
      // A newer main-frame view can arrive while an observation is pending.
      // Do not prepare this geometry again until the camera or evaluation moves.
      this._deferredHandoff = job.evaluation;
    }
  }
  finish(job, accept, buffer) {
    if (job.decided || buffer.byteLength !== this.budget * 4) {
      throw new Error("Invalid paged render decision");
    }
    job.decided = true;
    job.accept = accept;
    if (!accept) {
      this.stats.rejected++;
    }
    Object.assign(this.stats, {
      lastAttributeBytes: job.uploadedBytes,
      lastCenterBytes: job.centerBytes,
      lastSourceBytes: job.sourceBytes,
    });
    this.order.postMessage({ type: "ack", id: job.id, accept, buffer }, [
      buffer,
    ]);
  }
  offer(job) {
    const { ids, elapsed, groups } = job.result;
    job.result = undefined;
    const transform = job.camera.transformRevision;
    if (
      job.base !== this.version ||
      transform !== this.camera.transformRevision ||
      !this.useful(job)
    ) {
      this.finish(job, false, ids.buffer);
      return;
    }
    job.offered = true;
    if (job.plan && !job.preview) {
      job.handoff ??= this._handoff(job.evaluation);
    }
    this.post(
      {
        type: "offer",
        id: job.id,
        base: job.base,
        target: job.target,
        transform,
        geometryRevision: job.geometry?.revision,
        observerRevision: job.observerRevision,
        ids,
        elapsed,
        groups,
        previewGuard: job.preview?.view.guard,
        handoff: job.handoff,
      },
      [ids.buffer],
    );
  }
  advance() {
    this.evaluate();
    this.issue();
    const job = this.flight;
    if (!job) {
      return;
    }
    if (!job.sent && !this.useful(job)) {
      this.flight = undefined;
      this.cuts.release();
      this.changed();
      this.wake();
      return;
    }
    if (!job.attributesReady) {
      prepareStep(job, (pending) => this.send(pending));
      if (!job.attributesReady) {
        this.wake();
        return;
      }
      const { words, regions, sh, shWords } = job.packet;
      job.parts = job.packet = undefined;
      if (words.length) {
        this.post(
          {
            type: "attributes",
            id: job.id,
            words,
            regions,
            ...(sh && { sh, shWords }),
          },
          sh
            ? [words.buffer, regions.buffer, sh.buffer]
            : [words.buffer, regions.buffer],
        );
      } else {
        job.renderUploaded = true;
      }
    }
    if (job.result && job.renderUploaded) {
      this.offer(job);
    }
  }
  setVisible(visible) {
    this.pages.paused = !visible;
    this.settled = false;
    if (visible) {
      this.pages.pump();
    }
  }
  setCacheLimit(maximumCacheBytes) {
    this.cuts.store.setLimit(maximumCacheBytes);
  }
  step() {
    if (!this.camera || this.pages.paused) {
      return;
    }
    this.advance();
    const drained =
      !this.flight &&
      !this.selecting &&
      !this.evaluationDirty &&
      !this.resolveDirty &&
      !this.missing.size &&
      !this.pages.requests.size &&
      !this.stats.capacityBlocked &&
      this.acceptedEvaluation === this.cameraRevision &&
      (!this.exact || this.anchor.cameraRevision === this.cameraRevision);
    this.settled = drained && this._rememberView();
    if (this.settled) {
      this.exact = false;
      this.coverageRevision = this.camera.observers?.length
        ? this.camera.observerRevision
        : undefined;
      this.coverageCollection =
        this.coverageRevision === undefined ? undefined : this.version;
      this.coverageTransform =
        this.coverageRevision === undefined
          ? undefined
          : this.camera.transformRevision;
      this.coverageGeometry =
        this.coverageRevision === undefined
          ? undefined
          : this.camera.geometryRevision;
    }
  }
  _rememberView() {
    const view = this._evaluatedView;
    if (this._settledEvaluation === view) {
      return !!view;
    }
    const { active, desired, store } = this.cuts;
    if (!active.every((level, tree) => level === desired[tree])) {
      return false;
    }
    store.protect(active);
    this._revisitView = { ...view, levels: active, left: false };
    this._revisitEntry = undefined;
    this._visiblePreview = undefined;
    this._settledEvaluation = view;
    return true;
  }
  get statistics() {
    const j = this.flight;
    return {
      ...this.stats,
      ...this.pages.stats,
      ...this.cuts.stats,
      settled: this.settled,
      targetCount: this.targetCount,
      cameraRevision: this.cameraRevision,
      coverageRevision: this.coverageRevision,
      coverageCollection: this.coverageCollection,
      coverageTransform: this.coverageTransform,
      coverageGeometry: this.coverageGeometry,
      occupiedExtent: this.ranges.tail,
      residentSlots: this.ranges.roots + this.ranges.detailCount,
      candidateSlots: j?.plan?.added ?? 0,
      lruBytes: this.cuts.store.bytes,
      pinBytes: this.cuts.pinBytes,
      prepareBytes:
        (j?.centers?.byteLength ?? 0) +
        (j?.sources?.byteLength ?? 0) +
        (j?.edits?.byteLength ?? 0) +
        (j?.packet?.words.byteLength ?? 0) +
        (j?.packet?.sh?.byteLength ?? 0) +
        (j?.packet?.regions.byteLength ?? 0) +
        (j?.packet?.offsets.byteLength ?? 0),
    };
  }
  destroy() {
    this.destroyed = true;
    this.selector.terminate();
    this.pages.destroy();
    this.flight = undefined;
  }
}
