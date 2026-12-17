import TerrainQuery from "./_SceneGISPlanarTerrainQuery.js";

function sameContent(a, b) {
  return a !== undefined && a.mesh === b.mesh && a.revision === b.revision;
}

function sameCover(previous, snapshot, count) {
  if (previous.entries.length !== count) {
    return false;
  }
  for (let i = 0; i < count; ++i) {
    const entry = snapshot[i];
    if (!sameContent(previous.byKey.get(entry.key), entry)) {
      return false;
    }
  }
  return true;
}

/** Captures the published planar terrain cover for vector anchors, without requesting tiles. @private */
function updateVectorTerrain(layer) {
  if (!layer._ground) {
    layer._terrain = undefined;
    return;
  }
  const world = layer._world;
  const surface = world._surface;
  const snapshot = surface._terrainQuerySnapshot;
  const count = surface._terrainQuerySnapshotCount;
  const previous = layer._terrain;
  const sameProvider = previous?.provider === world.terrainProvider;
  if (sameProvider && sameCover(previous, snapshot, count)) {
    return;
  }
  const entries = snapshot.slice(0, count).map((entry) => ({
    tile: entry.tile,
    mesh: entry.mesh,
    key: entry.key,
    revision: entry.revision,
  }));
  const byKey = new Map();
  const changedExtents = sameProvider ? [] : undefined;
  const levels = new Map();
  for (const entry of entries) {
    const tile = entry.tile;
    byKey.set(entry.key, entry);
    if (sameProvider && !sameContent(previous.byKey.get(entry.key), entry)) {
      changedExtents.push(tile.extent);
    }
    let level = levels.get(tile.level);
    if (!level) {
      level = { size: 2 ** tile.level, columns: new Map() };
      levels.set(tile.level, level);
    }
    let column = level.columns.get(tile.x);
    if (!column) {
      column = new Map();
      level.columns.set(tile.x, column);
    }
    column.set(tile.y, entry);
  }
  if (sameProvider) {
    // A removed mesh exposes an ancestor or the zero-height surface.
    for (const entry of previous.entries) {
      if (!byKey.has(entry.key)) {
        changedExtents.push(entry.tile.extent);
      }
    }
  }
  const ordered = [...levels.values()].sort((a, b) => b.size - a.size);
  const extent = world.coordinateSystem.extent;
  const state = {
    provider: world.terrainProvider,
    // Offscreen symbol anchors can outlive this cover. Retain only its identity.
    anchorKey: {},
    revision: (previous?.revision ?? 0) + 1,
    entries,
    byKey,
    changedExtents,
    height(x, y) {
      const u = (x - extent.minimumX) / extent.width;
      const v = (extent.maximumY - y) / extent.height;
      for (const { size, columns } of ordered) {
        const tx = Math.min(size - 1, Math.floor(u * size));
        const ty = Math.min(size - 1, Math.floor(v * size));
        const entry = columns.get(tx)?.get(ty);
        if (entry) {
          return TerrainQuery.getHeight(entry.tile, entry, x, y) ?? 0;
        }
      }
      // The surface draws its zero-height plane while terrain has no published mesh.
      return 0;
    },
  };
  layer._terrain = state;
}
export default updateVectorTerrain;
