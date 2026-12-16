import ShaderDestination from "../../../Renderer/ShaderDestination.js";
import TextureUnitBudget from "../_SceneGISTextureUnitBudget.js";

const { VERTEX, FRAGMENT } = ShaderDestination;
const metrics = ["vertex", "fragment", "combined", "bindings"];
const unknownUsage = Object.freeze({
  vertex: null,
  fragment: null,
  combined: null,
  bindings: null,
});
const emptySamplers = Object.freeze([]);

function getUsage(samplers, bindings) {
  let vertex = 0;
  let fragment = 0;
  for (const sampler of samplers) {
    if (sampler.destination === VERTEX) {
      vertex += sampler.count;
    } else if (sampler.destination === FRAGMENT) {
      fragment += sampler.count;
    } else {
      // Native reflection cannot tell which declaring stage uses this sampler.
      return Object.freeze({ ...unknownUsage, bindings });
    }
  }
  return Object.freeze({
    vertex,
    fragment,
    combined: vertex + fragment,
    bindings,
  });
}

function copySamplers(samplers) {
  return Object.freeze(
    samplers.map((sampler) =>
      Object.freeze({
        name: sampler.name,
        bindingName: sampler.bindingName,
        type: sampler.type ?? null,
        stage:
          sampler.destination === VERTEX
            ? "vertex"
            : sampler.destination === FRAGMENT
              ? "fragment"
              : "unknown",
        firstUnit: sampler.firstUnit,
        count: sampler.count,
        automatic: sampler.automatic,
      }),
    ),
  );
}

function describeError(error) {
  const limit = 512;
  try {
    const name = error?.name;
    const message = error?.message;
    const primitive =
      error === null ||
      (typeof error !== "object" && typeof error !== "function");
    const text =
      typeof message === "string" ? message : primitive ? String(error) : null;
    return {
      errorName: typeof name === "string" ? name : null,
      message: text?.slice(0, limit) ?? null,
    };
  } catch {
    // A thrown value can itself have throwing property accessors.
    return { errorName: null, message: null };
  }
}

/**
 * Captures only existing native program and binding information.
 * @private
 */
class _SceneGISTextureUnitCapture {
  #context;
  #label;
  #limits;
  #maxRecords;
  #classify;
  #restore;
  #links = new WeakMap();
  #unconfirmed = new WeakMap();
  #nextLinkId = 0;
  #records = [];
  #summary = {
    attemptedDraws: 0,
    returnedDraws: 0,
    failedDraws: 0,
    unresolvedDraws: 0,
    omittedDraws: 0,
  };
  #peaks = { vertex: null, fragment: null, combined: null, bindings: null };
  #lastFailure = null;

  static getContext(context) {
    // The shader cache also identifies the backing Context for SharedContext views.
    return context.shaderCache._context;
  }

  constructor(context, label, maxRecords, classify) {
    this.#context = context;
    this.#label = label;
    this.#maxRecords = maxRecords;
    this.#classify = classify;
    this.#limits = new TextureUnitBudget({ context }).limits;
    this.#restore = context._beginTextureUnitCapture(
      (program, pass, frame, failed, error) => {
        if (this.#restore) {
          this.#record(program, pass ?? null, frame ?? null, failed, error);
        }
      },
    );
  }

  stop() {
    this.#restore();
    this.#restore = undefined;
  }

  getReport() {
    return Object.freeze({
      schemaVersion: 1,
      label: this.#label,
      limits: this.#limits,
      summary: Object.freeze({ ...this.#summary }),
      peaks: Object.freeze({ ...this.#peaks }),
      records: Object.freeze(
        this.#records.map((record) => Object.freeze({ ...record })),
      ),
      lastFailure: this.#lastFailure,
    });
  }

  #getSample(program, observation) {
    const linked = observation?.status === "linked";
    const samples = linked ? this.#links : this.#unconfirmed;
    const key = linked ? observation : program;
    let sample = samples.get(key);
    if (!sample) {
      sample = {
        programId: program?.id ?? null,
        linkId: linked ? ++this.#nextLinkId : null,
        role: this.#classify(
          program?.fragmentShaderSource,
          program?._cachedShader?.keyword,
        ),
        usage: linked
          ? getUsage(observation.active, observation.bindingCount)
          : unknownUsage,
        byPass: undefined,
      };
      if (key) {
        samples.set(key, sample);
      }
    }
    return sample;
  }

  #record(program, pass, frame, failed, error) {
    const summary = this.#summary;
    ++summary.attemptedDraws;
    if (failed) {
      ++summary.failedDraws;
    } else {
      ++summary.returnedDraws;
    }
    const observation = program
      ? TextureUnitBudget.observeShaderProgram(program)
      : undefined;
    const sample = this.#getSample(program, observation);

    if (failed) {
      let candidateNames = emptySamplers;
      if (program?._cachedShader?.cache === this.#context.shaderCache) {
        const { declared } = TextureUnitBudget.fromShaderProgram(
          this.#context,
          program,
        );
        candidateNames = Object.freeze([
          ...new Set(declared.flatMap(({ name }) => (name ? [name] : []))),
        ]);
      }
      this.#lastFailure = Object.freeze({
        frame,
        programId: sample.programId,
        linkId: sample.linkId,
        pass,
        role: sample.role,
        linkStatus: observation?.status ?? "unconfirmed",
        ...describeError(error),
        candidateNames,
      });
      return;
    }

    if (sample.usage.combined === null) {
      ++summary.unresolvedDraws;
    }
    const record = sample.byPass?.get(pass);
    if (record) {
      ++record.drawCount;
      record.lastFrame = frame;
      return;
    }

    if (this.#records.length < this.#maxRecords) {
      const initial = {
        programId: sample.programId,
        linkId: sample.linkId,
        pass,
        role: sample.role,
        firstFrame: frame,
        lastFrame: frame,
        drawCount: 1,
        usage: sample.usage,
        samplers: observation?.active
          ? copySamplers(observation.active)
          : emptySamplers,
      };
      sample.byPass ??= new Map();
      sample.byPass.set(pass, initial);
      this.#records.push(initial);
    } else {
      ++summary.omittedDraws;
    }
    this.#updatePeaks(sample, observation?.active, pass, frame);
  }

  #updatePeaks(sample, samplers, pass, frame) {
    let samplerNames;
    for (const metric of metrics) {
      const value = sample.usage[metric];
      const peak = this.#peaks[metric];
      if (value === null || (peak !== null && peak.value >= value)) {
        continue;
      }
      samplerNames ??= Object.freeze(samplers.map((sampler) => sampler.name));
      this.#peaks[metric] = Object.freeze({
        value,
        programId: sample.programId,
        linkId: sample.linkId,
        pass,
        role: sample.role,
        frame,
        samplerNames,
      });
    }
  }
}

export default _SceneGISTextureUnitCapture;
