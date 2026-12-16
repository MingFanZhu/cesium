import combine from "../../../Core/combine.js";

const groupIds = {
  passthrough: -1,
  phong: -2,
  sunPhong: -4,
  point: -7,
  planar: -5,
  vector: -6,
  globe: -3,
};
const slots = Object.keys(groupIds);

/** Owns a native program reference for each fixed deferred light group. @private */
class _SceneGISDeferredFixedGroups {
  #groups = {};
  #createGroup;
  #hasPassthrough = false;

  constructor(createGroup) {
    this.#createGroup = createGroup;
  }

  get(slot) {
    return this.#groups[slot];
  }

  get activePassthrough() {
    return this.#hasPassthrough ? this.#groups.passthrough : undefined;
  }

  forCommand(info) {
    if (info.phong) {
      return info.sunPhong ? this.#groups.sunPhong : this.#groups.phong;
    }
    if (info.point) {
      return this.#groups.point;
    }
    if (info.globe) {
      return this.#groups.globe;
    }
    if (info.planar) {
      return this.#groups.planar;
    }
    if (info.vector) {
      return this.#groups.vector;
    }
    return undefined;
  }

  prepare(output, hasPassthrough, hasPhong, hasPoint, hasSunPhong) {
    this.#hasPassthrough = hasPassthrough;
    if (hasPassthrough) {
      this.#acquire("passthrough");
    }
    this.#appendSimple(output, "phong", hasPhong);
    this.#appendSimple(output, "point", hasPoint);
    this.#appendSimple(output, "sunPhong", hasSunPhong, "sun", "phong");
  }

  prepareSurface(output, slot, defines, uniforms) {
    if (!defines) {
      this.#release(slot);
      return;
    }
    const group = this.#acquire(slot, defines.join(";"), defines);
    if (group.sourceUniforms !== uniforms) {
      group.command.uniformMap = combine(group.uniforms, uniforms);
      group.sourceUniforms = uniforms;
    }
    output.push(group);
  }

  #appendSimple(output, slot, visible, key, family = slot) {
    if (visible) {
      output.push(this.#acquire(slot, key, key, family));
    } else {
      this.#release(slot);
    }
  }

  #acquire(slot, key, shaderKey, family = slot) {
    let group = this.#groups[slot];
    if (group && group.key === key) {
      return group;
    }

    // A failed acquisition must leave no reusable slot for the released program.
    this.#release(slot);
    group = this.#createGroup(shaderKey, family);
    group.key = key;
    group.id = groupIds[slot];
    this.#groups[slot] = group;
    return group;
  }

  #release(slot) {
    const group = this.#groups[slot];
    if (group) {
      this.#groups[slot] = undefined;
      group.command.shaderProgram.destroy();
    }
  }

  release() {
    this.#hasPassthrough = false;
    for (const slot of slots) {
      this.#release(slot);
    }
  }
}

export default _SceneGISDeferredFixedGroups;
