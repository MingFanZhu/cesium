import combine from "../../../Core/combine.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import DeferredModelBindings from "./_SceneGISDeferredModelBindings.js";

function groupKey(info, edl) {
  if (edl) {
    return (info.edlGroupKey ??= `${info.point ? "point;" : ""}${info.key};EDL`);
  }
  return info.point ? (info.pointGroupKey ??= `point;${info.key}`) : info.key;
}

function releaseProbeVariant(group) {
  if (group.probeVariant) {
    group.probeVariant.program.destroy();
    group.probeVariant = undefined;
  }
}

export function releaseModelGroup(group) {
  releaseProbeVariant(group);
  group.command.shaderProgram.destroy();
}

function retireGroup(groups, key, group) {
  groups.delete(key);
  releaseModelGroup(group);
}

/** Selects model groups for one frame and owns the representative programs. @private */
class _SceneGISDeferredModelGroups {
  _representatives = new Map();
  _variants = new Map();
  #bindings = new DeferredModelBindings();
  #round = 0;
  #createGroup;
  #hasFeatureStyle = false;

  constructor(createGroup) {
    this.#createGroup = createGroup;
  }

  begin() {
    // A previous scan may have failed before reaching finish.
    ++this.#round;
    this.#hasFeatureStyle = false;
    this._variants.clear();
  }

  get hasFeatureStyle() {
    return this.#hasFeatureStyle;
  }

  select(owner, info, edl, uniforms, frame) {
    const key = groupKey(info, edl);
    let variant = this._variants.get(key);
    if (!variant) {
      variant = { models: new Map(), bindings: new Map() };
      this._variants.set(key, variant);
      this.#hasFeatureStyle ||= key.includes("HAS_SELECTED_FEATURE_ID");
    }
    if (variant.models.has(owner)) {
      return;
    }

    const { signature, program, probeLayout } = this.#bindings.resolve(
      owner,
      info,
      key,
      edl,
      frame,
    );
    let group = variant.bindings.get(signature);
    if (group) {
      variant.models.set(owner, group);
      return;
    }

    // Keep the representative program independent of frame-local equivalence.
    let groups = this._representatives.get(owner);
    if (!groups) {
      groups = new Map();
      this._representatives.set(owner, groups);
    }
    group = groups.get(key);
    if (
      group &&
      (group.extensionKey !== frame.extensionKey ||
        group.bindingProgram !== program ||
        group.edl !== edl ||
        group.sourceUniforms !== uniforms)
    ) {
      retireGroup(groups, key, group);
      group = undefined;
    }
    if (!group) {
      group = this.#createGroup(
        info.model ? owner : undefined,
        key,
        info.point ? "point" : undefined,
        edl,
      );
      group.representative = owner;
      group.bindingProgram = program;
      groups.set(key, group);
    }
    if (group.probeLayout !== probeLayout) {
      releaseProbeVariant(group);
      group.probeLayout = probeLayout;
    }
    group.round = this.#round;
    group.id = frame.output.length + 1;
    if (group.id > 2048) {
      throw new DeveloperError(
        "Deferred lighting exceeds the exact half-float group capacity (2048).",
      );
    }
    if (group.sourceUniforms !== uniforms) {
      group.sourceUniforms = uniforms;
      group.command.uniformMap = combine(group.uniforms, uniforms);
    }
    variant.bindings.set(signature, group);
    variant.models.set(owner, group);
    frame.output.push(group);
  }

  get(owner, info, edl) {
    return this._variants.get(groupKey(info, edl)).models.get(owner);
  }

  finish() {
    for (const [owner, groups] of this._representatives) {
      for (const [key, group] of groups) {
        if (group.round !== this.#round) {
          retireGroup(groups, key, group);
        }
      }
      if (groups.size === 0) {
        this._representatives.delete(owner);
      }
    }
  }

  release() {
    for (const groups of this._representatives.values()) {
      for (const [key, group] of groups) {
        retireGroup(groups, key, group);
      }
    }
    this._representatives.clear();
    this._variants.clear();
  }
}

export default _SceneGISDeferredModelGroups;
