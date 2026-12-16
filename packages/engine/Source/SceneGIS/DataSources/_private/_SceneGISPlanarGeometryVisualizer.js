import SceneGISPlanarStaticBatches from "./_SceneGISPlanarStaticBatches.js";
import AssociativeArray from "../../../Core/AssociativeArray.js";
import BoundingSphere from "../../../Core/BoundingSphere.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import destroyObject from "../../../Core/destroyObject.js";
import BoundingSphereState from "../../../DataSources/BoundingSphereState.js";
import EntityCollection from "../../../DataSources/EntityCollection.js";
import Property from "../../../DataSources/Property.js";
import SceneGISPlanarWorld from "../../Scene/SceneGISPlanarWorld.js";
import getSceneGISPlanarGroundBounds from "./_SceneGISPlanarGroundBounds.js";

const scratchSphere = new BoundingSphere();
const instanceProperties = [
  "show",
  "material",
  "distanceDisplayCondition",
  "outlineColor",
];
const layoutProperties = [
  "shadows",
  "fill",
  "outline",
  "outlineWidth",
  "stRotation",
];

function varies(graphic, properties) {
  return properties.some((field) => !Property.isConstant(graphic[field]));
}

function release(visualizer, updater, destroying = false) {
  if (visualizer._batches) {
    visualizer._batches.remove(updater, destroying);
    return;
  }
  const { owners, key } = updater;
  owners[key]?.destroy();
  owners[key] = undefined;
}

function remove(visualizer, item) {
  for (const updater of item.updaters) {
    release(visualizer, updater);
  }
  visualizer._items.remove(item.entity.id);
}

function track(visualizer, entity) {
  const { names } = visualizer._adapter;
  let item = visualizer._items.get(entity.id);
  if (item && item.entity !== entity) {
    remove(visualizer, item);
    item = undefined;
  }
  if (!names.some((name) => entity[name] !== undefined)) {
    if (item) {
      remove(visualizer, item);
    }
    return;
  }
  if (!item) {
    item = { entity, updaters: [] };
    if (names.length > 1) {
      item.owners = {};
    }
    for (const name of names) {
      item.updaters.push({
        entity,
        name,
        owners: item.owners ?? item,
        key: item.owners ? name : "owner",
      });
    }
    visualizer._items.set(entity.id, item);
  }
  for (const updater of item.updaters) {
    updater.dirty = true;
  }
}

function onCollectionChanged(collection, added, removed, changed) {
  for (const entity of removed) {
    const item = this._items.get(entity.id);
    if (item?.entity === entity) {
      remove(this, item);
    }
  }
  for (const entity of added) {
    track(this, entity);
  }
  for (const entity of changed) {
    track(this, entity);
  }
}

function evaluate(visualizer, updater, time) {
  const { entity, name } = updater;
  const graphic = entity[name];
  if (!graphic) {
    updater.dynamic = false;
    updater.source = undefined;
    updater.geometry = undefined;
    return { missing: true };
  }
  const adapter = visualizer._adapter;
  if (updater.dirty) {
    updater.dynamicGeometry =
      adapter.isDynamic?.(entity, graphic, name, time) ||
      varies(graphic, adapter.geometryProperties);
    updater.dynamicLayout = varies(graphic, layoutProperties);
    updater.dynamic =
      updater.dynamicGeometry ||
      updater.dynamicLayout ||
      varies(graphic, instanceProperties);
  }
  return adapter.computeState(visualizer, updater, name, time);
}

function commit(visualizer, updater, state) {
  const { owners, key } = updater;
  const current = owners[key];
  if (state.missing) {
    release(visualizer, updater);
    return;
  }
  if (!state.shown) {
    if (current?.shown) {
      current.setShow(false);
      current.shown = false;
    }
    return;
  }
  const adapter = visualizer._adapter;
  if (
    current &&
    current.geometryKey === state.geometryKey &&
    adapter.applyState(current, state)
  ) {
    return;
  }
  const candidate = adapter.createOwner(visualizer, updater, state);
  candidate.geometryKey = state.geometryKey;
  candidate.insert();
  release(visualizer, updater);
  owners[key] = candidate;
}

/**
 * Tracks native Entity changes and publishes planar geometry through the
 * data source's primitive collection. Static geometry shares compatible primitive owners.
 * @alias SceneGISPlanarGeometryVisualizer
 * @constructor
 * @private
 */
function SceneGISPlanarGeometryVisualizer(
  world,
  scene,
  entityCollection,
  primitiveCollection,
  adapter,
) {
  if (!(world instanceof SceneGISPlanarWorld) || world.isDestroyed()) {
    throw new DeveloperError("world must be a live SceneGISPlanarWorld.");
  }
  if (scene === undefined || scene.isDestroyed?.() === true) {
    throw new DeveloperError("scene must be a live Scene.");
  }
  if (!(entityCollection instanceof EntityCollection)) {
    throw new DeveloperError("entityCollection is required.");
  }
  this._world = world;
  this._scene = scene;
  this._primitives = primitiveCollection ?? scene.primitives;
  if (
    typeof this._primitives.add !== "function" ||
    typeof this._primitives.remove !== "function" ||
    typeof this._primitives.contains !== "function"
  ) {
    throw new DeveloperError("primitiveCollection must own primitives.");
  }
  this._entityCollection = entityCollection;
  this._adapter = adapter;
  this._batches = adapter.createGeometry
    ? new SceneGISPlanarStaticBatches()
    : undefined;
  this._items = new AssociativeArray();
  this._pending = [];
  this._unsubscribe = entityCollection.collectionChanged.addEventListener(
    onCollectionChanged,
    this,
  );
  onCollectionChanged.call(
    this,
    entityCollection,
    entityCollection.values,
    [],
    [],
  );
}

SceneGISPlanarGeometryVisualizer.prototype._onCollectionChanged =
  onCollectionChanged;

SceneGISPlanarGeometryVisualizer.prototype.update = function (time) {
  if (time === undefined) {
    throw new DeveloperError("time is required.");
  }
  const pending = this._pending;
  const adapter = this._adapter;
  // Validate all affected graphics before modifying any published owner.
  try {
    const items = this._items.values;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const entity = item.entity;
      // A suspended remove/add pair with the same id can cancel both events.
      // Rebind before reusing a primitive whose pick id is the old Entity.
      const replacement = this._entityCollection.getById(entity.id);
      if (replacement && replacement !== entity) {
        track(this, replacement);
        i--;
        continue;
      }
      const visible = entity.isShowing && entity.isAvailable(time);
      for (const updater of item.updaters) {
        if (
          !updater.dirty &&
          !updater.dynamic &&
          visible === updater.visible &&
          !adapter.inputsChanged?.(updater)
        ) {
          continue;
        }
        pending.push(updater);
        updater.next = evaluate(this, updater, time);
        updater.nextVisible = visible;
      }
    }
    for (const updater of pending) {
      updater.dirty = false;
    }
    if (this._batches) {
      this._batches.update(this, pending);
    } else {
      for (const updater of pending) {
        commit(this, updater, updater.next);
      }
    }
    for (const updater of pending) {
      updater.visible = updater.nextVisible;
    }
  } catch (error) {
    for (const updater of pending) {
      updater.dirty = true;
    }
    throw error;
  } finally {
    for (const updater of pending) {
      updater.next = undefined;
    }
    pending.length = 0;
  }
  return true;
};

SceneGISPlanarGeometryVisualizer.prototype.getBoundingSphere = function (
  entity,
  result,
) {
  if (entity === undefined || result === undefined) {
    throw new DeveloperError("entity and result are required.");
  }
  const item = this._items.get(entity.id);
  if (item?.entity !== entity) {
    return BoundingSphereState.FAILED;
  }
  let found = false;
  for (const updater of item.updaters) {
    const owner = updater.owners[updater.key];
    if (
      !owner?.shown ||
      (owner.shared && !updater.group.members.get(updater).shown)
    ) {
      continue;
    }
    if (this._adapter.groundBounds || owner.shared) {
      const state = getSceneGISPlanarGroundBounds(owner, scratchSphere, entity);
      if (state === BoundingSphereState.PENDING) {
        return state;
      }
      if (state === BoundingSphereState.FAILED) {
        continue;
      }
    } else {
      BoundingSphere.clone(owner.boundingSphere, scratchSphere);
    }
    if (found) {
      BoundingSphere.union(result, scratchSphere, result);
    } else {
      BoundingSphere.clone(scratchSphere, result);
      found = true;
    }
  }
  return found ? BoundingSphereState.DONE : BoundingSphereState.FAILED;
};

SceneGISPlanarGeometryVisualizer.prototype.isDestroyed = function () {
  return false;
};

SceneGISPlanarGeometryVisualizer.prototype.destroy = function () {
  this._unsubscribe();
  for (const item of this._items.values) {
    for (const updater of item.updaters) {
      release(this, updater, true);
    }
  }
  this._items.removeAll();
  return destroyObject(this);
};

export default SceneGISPlanarGeometryVisualizer;
