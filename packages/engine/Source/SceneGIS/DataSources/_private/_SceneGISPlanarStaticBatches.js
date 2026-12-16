import DistanceDisplayCondition from "../../../Core/DistanceDisplayCondition.js";
import Property from "../../../DataSources/Property.js";
import {
  createBatchOwner,
  updateBatchMember,
} from "./_SceneGISPlanarGeometryBatch.js";

// Bound the amount of synchronous geometry work invalidated by a local edit.
// Cells are in the fixed world coordinate system, independent of the camera.
const maximumMembers = 256;
const cellSize = 2048;

function keyFor(updater, state, geometry) {
  if (
    updater.dynamicGeometry ||
    updater.dynamicLayout ||
    !Property.isConstant(state.material?.property)
  ) {
    return undefined;
  }
  const origin = state.origin ?? (geometry.main ?? geometry.outlines[0]).origin;
  return [
    updater.name,
    Math.round(origin.x / cellSize),
    Math.round(origin.y / cellSize),
    !!state.ground,
    state.shadows,
    state.condition !== undefined,
    !!geometry.main,
    geometry.outlines.length,
    state.material?.type,
    (state.fillColor ?? state.color).alpha < 1,
    state.outline && state.outlineColor.alpha < 1,
  ].join("|");
}

function sameShape(previous, state) {
  return (
    previous.geometryKey === state.geometryKey &&
    previous.stRotation === state.stRotation &&
    previous.closeTop === state.closeTop &&
    previous.closeBottom === state.closeBottom &&
    previous.width === state.width &&
    previous.fill === state.fill &&
    previous.outline === state.outline &&
    (!state.outline || previous.outlineWidth === state.outlineWidth)
  );
}

function compatible(members, updater, state) {
  if (!state.material) {
    return true;
  }
  // A material property may have been mutated in place. Compare to a sibling,
  // not the old reference of the updater being moved.
  for (const entry of members.values()) {
    if (entry.updater !== updater) {
      return Property.equals(
        entry.state.material.property,
        state.material.property,
      );
    }
  }
  return true;
}

function snapshot(state) {
  if (state.condition) {
    state.condition = DistanceDisplayCondition.clone(state.condition);
  }
  return state;
}

function edit(pool, group) {
  if (!group.next) {
    group.next = new Map(group.members);
    pool.dirty.add(group);
  }
  return group.next;
}

function forget(pool, group) {
  const bucket = pool.buckets.get(group.key);
  if (bucket) {
    bucket.delete(group);
    if (!bucket.size) {
      pool.buckets.delete(group.key);
    }
  }
  if (pool.tail === group) {
    pool.tail = undefined;
  }
}

function isOrdered(state) {
  return (
    state.ground || (state.fillColor ?? state.color).alpha < 1 || state.outline
  );
}

function findGroup(pool, key, updater, state, exclude) {
  const bucket = pool.buckets.get(key);
  if (!bucket) {
    return;
  }
  // Only adjacent ordered submissions may share a primitive.
  const ordered = isOrdered(state);
  if (ordered && pool.tail?.key !== key) {
    return;
  }
  for (const group of ordered ? [pool.tail] : bucket) {
    const members = group.next ?? group.members;
    if (
      group !== exclude &&
      members.size < maximumMembers &&
      compatible(members, updater, state)
    ) {
      return group;
    }
  }
}

function destination(pool, key, updater, state) {
  let group = findGroup(pool, key, updater, state);
  if (!group) {
    group = { key, members: new Map() };
    if (key !== undefined) {
      let bucket = pool.buckets.get(key);
      if (!bucket) {
        bucket = new Set();
        pool.buckets.set(key, bucket);
      }
      bucket.add(group);
    }
  }
  pool.tail = group;
  return group;
}

function stage(pool, visualizer, updater) {
  const group = updater.group;
  const previous = group?.members.get(updater);
  const next = updater.next;
  if (next.missing || (!next.shown && !previous)) {
    if (previous) {
      edit(pool, group).delete(updater);
    }
    return;
  }
  const shown = next.shown;
  const state = shown ? snapshot(next) : previous.state;
  const reuse = previous && sameShape(previous.state, state);
  const geometry = reuse
    ? previous.geometry
    : visualizer._adapter.createGeometry(state);
  const key = shown ? keyFor(updater, state, geometry) : group.key;
  // An isolated dynamic graphic that becomes constant can join the index
  // without replacing its otherwise identical single primitive.
  if (
    reuse &&
    group.key === undefined &&
    key !== undefined &&
    !pool.buckets.has(key) &&
    !group.next
  ) {
    group.key = key;
    pool.buckets.set(key, new Set([group]));
  }
  // A split material can become equivalent again after a uniform edit.
  const merge =
    shown &&
    group &&
    group.key === key &&
    !group.owner.shared &&
    state.material &&
    !isOrdered(state) &&
    findGroup(pool, key, updater, state, group);
  const keep =
    group &&
    !merge &&
    group.key === key &&
    (!shown || compatible(group.next ?? group.members, updater, state));
  if (keep && reuse && !group.next) {
    const owner = group.owner;
    let applied;
    if (owner.shared) {
      applied = updateBatchMember(owner, previous, state, shown);
    } else if (!shown) {
      owner.setShow(false);
      owner.shown = false;
      applied = true;
    } else {
      applied = visualizer._adapter.applyState(owner, state);
    }
    if (applied) {
      previous.state = state;
      previous.shown = shown;
      return;
    }
  }
  if (group && !keep) {
    edit(pool, group).delete(updater);
  }
  const target = keep ? group : merge || destination(pool, key, updater, state);
  edit(pool, target).set(updater, { updater, state, geometry, shown });
}

function insertCandidate(visualizer, group) {
  if (group.next.size === 0) {
    return;
  }
  const candidate = createBatchOwner(visualizer, group.next);
  group.candidate = candidate;
  const previous = group.owner?.primitives[0];
  const collection = visualizer._primitives;
  let index;
  if (previous) {
    for (let i = 0; i < collection.length; i++) {
      if (collection.get(i) === previous) {
        index = i;
        break;
      }
    }
  }
  candidate.insert(index);
}

function publish(pool) {
  // Detach old membership first: an updater may have moved to another batch.
  for (const group of pool.dirty) {
    for (const updater of group.members.keys()) {
      updater.group = undefined;
      updater.owners[updater.key] = undefined;
    }
  }
  for (const group of pool.dirty) {
    const previous = group.owner;
    group.owner = group.candidate;
    group.candidate = undefined;
    group.members = group.next;
    group.next = undefined;
    if (group.members.size === 0) {
      forget(pool, group);
    }
    for (const updater of group.members.keys()) {
      updater.group = group;
      updater.owners[updater.key] = group.owner;
    }
    previous?.destroy();
  }
  pool.dirty.clear();
}

/**
 * Per-visualizer static geometry batches. Dynamic geometry uses isolated
 * single-member groups with the same candidate and release protocol.
 * @private
 */
class SceneGISPlanarStaticBatches {
  constructor() {
    this.buckets = new Map();
    this.dirty = new Set();
    this.tail = undefined;
  }

  update(visualizer, pending) {
    if (!pending.length && !this.dirty.size) {
      return;
    }
    const tail = this.tail;
    try {
      for (const group of this.dirty) {
        edit(this, group);
      }
      for (const updater of pending) {
        stage(this, visualizer, updater);
      }
      for (const group of this.dirty) {
        insertCandidate(visualizer, group);
      }
    } catch (error) {
      for (const group of this.dirty) {
        group.candidate?.destroy();
        group.candidate = undefined;
        group.next = undefined;
        if (!group.members.size) {
          forget(this, group);
          this.dirty.delete(group);
        } else if (!group.removed) {
          this.dirty.delete(group);
        }
      }
      this.tail = tail;
      throw error;
    }
    for (const group of this.dirty) {
      group.removed = false;
    }
    publish(this);
  }

  remove(updater, destroying) {
    const group = updater.group;
    if (!group) {
      return;
    }
    const entry = group.members.get(updater);
    group.members.delete(updater);
    updater.group = undefined;
    updater.owners[updater.key] = undefined;
    if (!group.members.size) {
      this.dirty.delete(group);
      forget(this, group);
      group.owner.destroy();
    } else {
      if (entry.shown && !destroying) {
        updateBatchMember(group.owner, entry, entry.state, false);
      }
      group.removed = true;
      this.dirty.add(group);
    }
  }
}

export default SceneGISPlanarStaticBatches;
