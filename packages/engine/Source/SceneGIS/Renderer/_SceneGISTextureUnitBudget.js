import Check from "../../Core/Check.js";
import DeveloperError from "../../Core/DeveloperError.js";
import RuntimeError from "../../Core/RuntimeError.js";
import ShaderDestination from "../../Renderer/ShaderDestination.js";
import ShaderSamplerAnalysis from "./_private/_SceneGISShaderSamplerAnalysis.js";

const { VERTEX, FRAGMENT, BOTH } = ShaderDestination;
const limitsByContext = new WeakMap();
const budgetsByDeclarations = new WeakMap();
const inheritedLimits = Symbol();

function getLimits(context) {
  Check.defined("options.context", context);
  let limits = limitsByContext.get(context);
  if (!limits) {
    const gl = context._gl;
    limits = Object.freeze({
      vertex: gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
      fragment: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      combined: gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS),
    });
    limitsByContext.set(context, limits);
  }
  return limits;
}

function checkDestination(destination) {
  if (
    destination !== VERTEX &&
    destination !== FRAGMENT &&
    destination !== BOTH
  ) {
    throw new DeveloperError("destination must be VERTEX, FRAGMENT, or BOTH.");
  }
}

function checkCount(count) {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new DeveloperError("count must be a positive integer.");
  }
}

function checkName(name) {
  if (typeof name !== "string" || !/^[A-Za-z_]\w*$/.test(name)) {
    throw new DeveloperError("name must be a GLSL identifier.");
  }
}

function requiredUsage(samplers) {
  let vertexCount = 0;
  let fragmentCount = 0;
  let bindingCount = 0;
  for (const { count, destination } of samplers.values()) {
    if (destination & VERTEX) {
      vertexCount += count;
    }
    if (destination & FRAGMENT) {
      fragmentCount += count;
    }
    bindingCount += count;
  }
  return Object.freeze({
    vertexCount,
    fragmentCount,
    combinedCount: vertexCount + fragmentCount,
    bindingCount,
  });
}

function describeInputs(samplers, destination) {
  return [...samplers.values()]
    .filter((sampler) => sampler.destination & destination)
    .map(({ name, count, destination: stages, sources }) => {
      const units = count * (destination === BOTH && stages === BOTH ? 2 : 1);
      const origin = sources.length ? ` from ${sources.join(", ")}` : "";
      return `${name} (${units}${origin})`;
    })
    .join(", ");
}

/**
 * Tracks confirmed sampler requirements and informational GLSL declarations independently.
 * @private
 */
class _SceneGISTextureUnitBudget {
  #limits;
  #required = new Map();
  #requiredSnapshot;
  #declared = [];
  #usage;
  #sealed = false;
  #unconfirmed = false;

  constructor({ context, [inheritedLimits]: limits } = {}) {
    this.#limits = limits ?? getLimits(context);
  }

  /**
   * Returns a sealed declaration analysis for the ShaderProgram's current source.
   * Creates no native program and does not determine which declarations are used.
   */
  static fromShaderProgram(context, program) {
    Check.defined("context", context);
    Check.defined("program", program);
    if (ShaderSamplerAnalysis.getContext(program) !== context) {
      throw new DeveloperError(
        "Use the ShaderProgram's owning Context for its budget.",
      );
    }

    const declarations = ShaderSamplerAnalysis.getDeclarations(program);
    let budget = budgetsByDeclarations.get(declarations);
    if (!budget) {
      budget = new _SceneGISTextureUnitBudget({ context });
      budget.#declared = declarations;
      budget.#unconfirmed = true;
      budget.seal();
      budgetsByDeclarations.set(declarations, budget);
    }
    return budget;
  }

  /**
   * Returns native bindings if initialization has already completed.
   * Stage information comes from matching declarations. A binding with no
   * unique declaration stage has an undefined destination.
   */
  static observeShaderProgram(program) {
    Check.defined("program", program);
    return ShaderSamplerAnalysis.observe(program);
  }

  get limits() {
    return this.#limits;
  }

  get required() {
    return (this.#requiredSnapshot ??= Object.freeze([
      ...this.#required.values(),
    ]));
  }

  get declared() {
    return this.#sealed
      ? this.#declared
      : Object.freeze(this.#declared.slice());
  }

  /** Confirmed stage demand and estimated bindings. See observeShaderProgram for actual bindings. */
  get usage() {
    return (this.#usage ??= requiredUsage(this.#required));
  }

  #checkWritable() {
    if (this.#sealed) {
      throw new DeveloperError(
        "The texture unit budget is sealed. Derive it before editing.",
      );
    }
  }

  addSampler({ name, type, destination, count = 1, source } = {}) {
    this.#checkWritable();
    checkName(name);
    checkDestination(destination);
    checkCount(count);
    if (!ShaderSamplerAnalysis.isSamplerType(type)) {
      throw new DeveloperError("type must be a supported GLSL sampler type.");
    }
    if (source !== undefined) {
      Check.typeOf.string("source", source);
    }

    const previous = this.#required.get(name);
    if (previous && (previous.type !== type || previous.count !== count)) {
      throw new DeveloperError(
        `Conflicting sampler type or count for ${name}.`,
      );
    }
    const sources = previous?.sources.slice() ?? [];
    if (source !== undefined && !sources.includes(source)) {
      sources.push(source);
    }
    this.#required.set(
      name,
      Object.freeze({
        name,
        type,
        count,
        destination: destination | (previous?.destination ?? 0),
        sources: Object.freeze(sources),
      }),
    );
    this.#requiredSnapshot = undefined;
    this.#usage = undefined;
  }

  removeSampler(name) {
    this.#checkWritable();
    checkName(name);
    if (this.#required.delete(name)) {
      this.#requiredSnapshot = undefined;
      this.#usage = undefined;
    }
  }

  /** Registers a confirmed input and returns its GLSL declaration for the requested stages. */
  declareSampler({
    name,
    type,
    destination,
    count = 1,
    source,
    precision,
  } = {}) {
    if (
      precision !== undefined &&
      precision !== "lowp" &&
      precision !== "mediump" &&
      precision !== "highp"
    ) {
      throw new DeveloperError("precision must be lowp, mediump, or highp.");
    }
    this.addSampler({ name, type, destination, count, source });
    const qualifier = precision === undefined ? "" : `${precision} `;
    const array = count > 1 ? `[${count}]` : "";
    return `uniform ${qualifier}${type} ${name}${array};`;
  }

  /**
   * Records declarations without assuming that they are compiled or used.
   * After collection, capacity is unconfirmed except where required inputs prove a limit violation.
   */
  collect(text, destination) {
    this.#checkWritable();
    Check.typeOf.string("text", text);
    checkDestination(destination);
    this.#declared = this.#declared.concat(
      ShaderSamplerAnalysis.collect(text, destination),
    );
    this.#unconfirmed = true;
  }

  derive() {
    const budget = new _SceneGISTextureUnitBudget({
      [inheritedLimits]: this.#limits,
    });
    budget.#required = new Map(this.#required);
    budget.#declared = this.#declared.slice();
    budget.#unconfirmed = this.#unconfirmed;
    return budget;
  }

  seal() {
    this.#sealed = true;
    Object.freeze(this.#declared);
    return this;
  }

  #remaining(destination) {
    const { vertexCount, fragmentCount, combinedCount } = this.usage;
    const { vertex, fragment, combined } = this.#limits;
    const vertexLeft = vertex - vertexCount;
    const fragmentLeft = fragment - fragmentCount;
    const combinedLeft = combined - combinedCount;
    if (vertexLeft < 0 || fragmentLeft < 0 || combinedLeft < 0) {
      return -1;
    }
    if (destination === BOTH) {
      return Math.min(vertexLeft, fragmentLeft, Math.floor(combinedLeft / 2));
    }
    return Math.min(
      destination === VERTEX ? vertexLeft : fragmentLeft,
      combinedLeft,
    );
  }

  /** Returns available units for the destination, or undefined for unconfirmed capacity. */
  remaining(destination) {
    checkDestination(destination);
    const room = this.#remaining(destination);
    if (room < 0) {
      return 0;
    }
    return this.#unconfirmed ? undefined : room;
  }

  /** Returns false for a proven overflow and undefined for unconfirmed capacity. */
  canFit(destination, count = 1) {
    checkDestination(destination);
    checkCount(count);
    if (count > this.#remaining(destination)) {
      return false;
    }
    return this.#unconfirmed ? undefined : true;
  }

  /** Validates confirmed demand. Returns undefined if there are unconfirmed declarations. */
  validate() {
    const { vertexCount, fragmentCount, combinedCount } = this.usage;
    const { vertex, fragment, combined } = this.#limits;
    const entries = [
      ["Vertex", VERTEX, vertexCount, vertex],
      ["Fragment", FRAGMENT, fragmentCount, fragment],
      ["Combined", BOTH, combinedCount, combined],
    ];
    const failures = entries
      .filter(([, , used, limit]) => used > limit)
      .map(
        ([stage, destination, used, limit]) =>
          `${stage} requires ${used} texture units (limit ${
            limit
          }). Samplers: ${describeInputs(this.#required, destination)}`,
      );
    if (failures.length > 0) {
      throw new RuntimeError(failures.join("\n"));
    }
    return this.#unconfirmed ? undefined : true;
  }
}

export default _SceneGISTextureUnitBudget;
