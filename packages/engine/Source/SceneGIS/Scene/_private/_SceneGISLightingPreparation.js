import DeveloperError from "../../../Core/DeveloperError.js";
import ShaderPreparation from "../../Renderer/_private/_SceneGISShaderPreparation.js";
import ReflectionProbes from "./_SceneGISReflectionProbes.js";

function sameSelection(previous, next) {
  return (
    previous.length === next.length &&
    previous.every((pass, i) => pass.every((item, j) => item === next[i][j]))
  );
}

function sameProbeInput(previous, next) {
  return (
    previous.length === next.length &&
    previous.every((item, i) => item === next[i])
  );
}

function sameProbeInputs(previous, next) {
  if (previous.length !== next.length) {
    return false;
  }
  if (previous.every((input, i) => sameProbeInput(input, next[i]))) {
    return true;
  }

  // Draw traversal can reorder equivalent targets. Match each input once
  // so that a duplicate cannot hide a missing dependency.
  const unmatched = new Map();
  for (const input of next) {
    const owner = input[0];
    let inputs = unmatched.get(owner);
    if (!inputs) {
      inputs = [];
      unmatched.set(owner, inputs);
    }
    inputs.push(input);
  }
  for (const input of previous) {
    const inputs = unmatched.get(input[0]);
    const index = inputs?.findIndex((candidate) =>
      sameProbeInput(input, candidate),
    );
    if (index === undefined || index === -1) {
      return false;
    }
    inputs.splice(index, 1);
  }
  return true;
}

class LightingRequest {
  #renderer;
  #debugTint;
  #occlusion;
  #collection;
  #status;
  #error;
  #readyPromise;
  #publicRequest;
  #resolve;
  #reject;
  #mrt;
  #template;
  #extensionLayout;
  #selection;
  #programs;
  #pending;
  #owned = [];
  #probeGroups;
  #probeInputs;
  #pointPrograms;
  #handoffMrt;

  constructor(renderer, { debugTint, collection, occlusion }, status) {
    this.#renderer = renderer;
    this.#debugTint = debugTint;
    this.#collection = status === "pending" ? collection : undefined;
    this.#occlusion = occlusion;
    this.#status = status;
    if (occlusion !== undefined) {
      this.#readyPromise = new Promise((resolve, reject) => {
        this.#resolve = resolve;
        this.#reject = reject;
      });
      const request = this;
      this.#publicRequest = Object.freeze({
        get status() {
          return request.status;
        },
        get error() {
          return request.error;
        },
        readyPromise: this.#readyPromise,
        release: () => request.release(),
      });
      if (status !== "pending") {
        this.#settle();
      }
    }
  }

  get debugTint() {
    return this.#debugTint;
  }

  get occlusion() {
    return this.#occlusion;
  }

  get collection() {
    return this.#collection;
  }

  get status() {
    return this.#status;
  }

  get error() {
    return this.#error;
  }

  get publicRequest() {
    return this.#publicRequest;
  }

  #settle() {
    if (this.#status === "failed") {
      this.#reject?.(this.#error);
    } else {
      this.#resolve?.();
    }
    this.#resolve = this.#reject = undefined;
  }

  #dispose() {
    const renderer = this.#renderer;
    if (renderer?._lightingPreparation === this) {
      renderer._lightingPreparation = undefined;
      renderer._probeLightingFrame = undefined;
    }
    for (const program of this.#owned) {
      program.destroy();
    }
    this.#owned.length = 0;
    this.#renderer =
      this.#mrt =
      this.#template =
      this.#extensionLayout =
      this.#selection =
      this.#programs =
      this.#pending =
        undefined;
    this.#collection =
      this.#probeGroups =
      this.#probeInputs =
      this.#pointPrograms =
      this.#handoffMrt =
        undefined;
    this.#settle();
  }

  release() {
    if (this.#status !== "released") {
      this.#status = "released";
      this.#dispose();
    }
  }

  releaseProbeCollection(collection) {
    if (this.#collection === collection) {
      this.release();
    }
  }

  #failed(error) {
    this.#error = error;
    this.#status = "failed";
    this.#dispose();
  }

  #changed(mrt, renderer) {
    return (
      mrt !== this.#mrt ||
      mrt?.template !== this.#template ||
      renderer._extensionLayout !== this.#extensionLayout
    );
  }

  #initialize(mrt, renderer, selection, programForPass, pointSources) {
    const scene = renderer._scene;
    this.#mrt = mrt;
    this.#template = mrt?.template;
    this.#extensionLayout = renderer._extensionLayout;
    this.#selection = selection;
    this.#programs = new Set(
      selection.map((pass) => programForPass(scene.context, pass)),
    );
    if (mrt && pointSources?.length) {
      this.#pointPrograms = new Set();
      const debugTint = this.#debugTint ?? !!renderer._debugTint;
      for (const source of pointSources) {
        const program = mrt.pointColor.create(
          scene.context,
          this.#extensionLayout,
          source,
          debugTint,
          renderer._pointColorUniforms,
        ).shaderProgram;
        this.#owned.push(program);
        this.#pointPrograms.add(program);
      }
    }
    this.#pending = new Set(this.#programs);
    for (const program of this.#pointPrograms ?? []) {
      this.#pending.add(program);
    }
  }

  #valid(selection) {
    if (!sameSelection(this.#selection, selection)) {
      return false;
    }
    for (const program of this.#programs) {
      if (program.isDestroyed()) {
        return false;
      }
    }
    return true;
  }

  #advancePrograms(scene) {
    if (this.#status !== "pending") {
      return;
    }
    if (ShaderPreparation.advance(this.#pending)) {
      this.#status = "ready";
      this.#pending = undefined;
      this.#settle();
    } else {
      scene.requestRender();
    }
  }

  advance(shared, select, programForPass, pointSources) {
    const renderer = this.#renderer;
    const mrt = shared?.main;
    if (!mrt || (this.#selection && this.#changed(mrt, renderer))) {
      this.release();
      return;
    }
    try {
      const selection = select(renderer, shared, this.#debugTint);
      if (selection.length === 0) {
        this.release();
        return;
      }
      if (!this.#selection) {
        this.#initialize(
          mrt,
          renderer,
          selection,
          programForPass,
          pointSources,
        );
      } else if (!this.#valid(selection)) {
        this.release();
        return;
      }
      this.#advancePrograms(renderer._scene);
    } catch (error) {
      this.#failed(error);
    }
  }

  beginProbeFrame(frameState) {
    this.#handoffMrt = undefined;
    const collection = this.#collection;
    const publishedCount = ReflectionProbes.deferredCount(collection, true);
    if (
      frameState._sceneGISReflectionProbes !== collection ||
      !publishedCount
    ) {
      this.release();
      return;
    }
    return {
      request: this,
      groups: new Map(),
      publishedCount,
      reflections: collection.reflections,
      occlusion: this.#occlusion,
      submitted:
        collection.occlusion === this.#occlusion ? new Set() : undefined,
    };
  }

  advanceProbe(shared, frame, createGroups, select, programForPass) {
    const renderer = this.#renderer;
    const mrt = shared?.main;
    const { groups, publishedCount, reflections, submitted } = frame;
    const targets = [...groups.values()].flatMap((bindings) =>
      [...bindings.values()].filter((entry) => entry.affected),
    );
    const inputs = targets.map(({ model, key, edl, binding, layout }) => [
      model,
      key,
      edl,
      binding,
      layout,
    ]);
    inputs.push([publishedCount, reflections]);
    if (
      targets.length === 0 ||
      (this.#probeInputs &&
        (this.#changed(mrt, renderer) ||
          !sameProbeInputs(this.#probeInputs, inputs)))
    ) {
      this.release();
      return;
    }

    if (!this.#probeInputs && submitted) {
      // The current configuration already drew its native lighting programs.
      // On a shared path, wait for the actual point-color draws as well.
      if (mrt) {
        this.#handoffMrt = mrt;
      } else {
        this.#finishProbe();
      }
      return;
    }

    try {
      if (!this.#probeInputs) {
        this.#probeInputs = inputs;
        this.#probeGroups = createGroups(renderer, targets, this.#owned);
        const pointSources = this.#probeGroups
          .filter((group) => group.pointColor)
          .map((group) => group.command);
        this.#initialize(
          mrt,
          renderer,
          select(renderer, shared, this.#probeGroups),
          programForPass,
          pointSources,
        );
      } else if (!this.#valid(select(renderer, shared, this.#probeGroups))) {
        this.release();
        return;
      }
      this.#advancePrograms(renderer._scene);
      if (
        this.#status === "ready" &&
        submitted &&
        [...this.#programs].every((program) => submitted.has(program))
      ) {
        if (this.#pointPrograms?.size) {
          this.#handoffMrt = mrt;
        } else {
          this.#finishProbe();
        }
      }
    } catch (error) {
      this.#failed(error);
    }
  }

  pointColorSubmissions(mrt) {
    if (this.#handoffMrt === mrt && this.#pointPrograms?.size) {
      return new Set();
    }
  }

  completeProbeFrame(mrt, submitted) {
    if (this.#handoffMrt !== mrt) {
      return;
    }
    if (this.#pointPrograms?.size) {
      for (const program of this.#pointPrograms) {
        if (!submitted.has(program)) {
          return;
        }
      }
    }
    this.#finishProbe();
  }

  #finishProbe() {
    this.#status = "ready";
    this.#dispose();
  }
}

function attach(renderer, target, available = true) {
  renderer._lightingPreparation?.release();
  if (!available) {
    return new LightingRequest(undefined, target, "released");
  }
  const scene = renderer._scene;
  if (!ShaderPreparation.supported(scene.context)) {
    return new LightingRequest(undefined, target, "unsupported");
  }
  const request = new LightingRequest(renderer, target, "pending");
  renderer._lightingPreparation = request;
  scene.requestRender();
  return request;
}

/**
 * Owns one explicit target and any independent native cache references.
 * @private
 */
const _SceneGISLightingPreparation = {
  request(renderer, options) {
    const debugTint = options?.debugTint;
    if (typeof debugTint !== "boolean") {
      throw new DeveloperError("debugTint must be a boolean.");
    }
    const previous = renderer._lightingPreparation;
    if (previous?.debugTint === debugTint) {
      return previous;
    }
    return attach(renderer, { debugTint });
  },

  requestOcclusion(renderer, collection, occlusion) {
    const target = { collection, occlusion };
    if (!renderer) {
      return new LightingRequest(undefined, target, "released");
    }
    const available = ReflectionProbes.deferredCount(collection, true) > 0;
    const previous = renderer._lightingPreparation;
    if (
      available &&
      previous?.collection === collection &&
      previous.occlusion === occlusion
    ) {
      return previous;
    }
    return attach(renderer, target, available);
  },
};

export default _SceneGISLightingPreparation;
