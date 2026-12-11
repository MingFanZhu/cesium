import benefits from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedBenefits.js";
import spatial, {
  projectRootBounds,
} from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedSpatial.js";
import { ByteStore } from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedStores.js";
import { readDemandRows } from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRanges.js";
import RangeSource from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRangeSource.js";
import firstSelection from "../SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedFirstSelection.js";
const {
  Selection,
  updateVisibleEdges,
  layerWeight,
  allocate,
  descendingGainOrder,
} = benefits;
const { assetBounds, allocateFirstSelection } = firstSelection;
const { cellRuns, frustum, build, contains, centerPlanes, intersectsPlanes } =
  spatial;
let asset,
  residualSource,
  budget,
  boxes,
  radii,
  cost,
  previous,
  firstEvaluation,
  guard,
  guardRevision = 0,
  projectedBounds,
  history;
const rows = new ByteStore(16 * 1024 * 1024);
const signal = new AbortController().signal;
function setup(m) {
  asset = m.asset;
  budget = m.budget;
  const { raw, spec } = asset,
    R = spec.roots,
    H = spec.height,
    f = new Float32Array(raw.buffer);
  residualSource = new RangeSource(
    m.residual,
    R * (H - 1) * spec.residualStride,
    signal,
    m.allowWholeFile,
  );
  boxes = new Float64Array(R * 6);
  radii = new Float64Array(R);
  cost = asset.counts;
  history = {
    start: new Int8Array(R * H).fill(-1),
    score: new Float64Array(R * H),
  };
  previous = new Uint8Array(R);
  firstEvaluation = true;
  for (let r = 0; r < R; r++) {
    const rad = (radii[r] = 2 ** ((raw[8 * r + 6] >>> 24) / 6 - 18));
    for (let a = 0; a < 3; a++) {
      boxes[r * 6 + a] = f[8 * r + a] - rad;
      boxes[6 * r + 3 + a] = f[8 * r + a] + rad;
    }
  }
}
function intersect(r, planes, bounds = boxes) {
  return intersectsPlanes(bounds, 6 * r, planes);
}
function indexed(view, camera) {
  const ids = [],
    clip = frustum(view, view.observer),
    planes = centerPlanes(
      camera.viewMatrix,
      camera.projectionMatrix,
      camera.width,
      camera.height,
    ),
    f = new Float32Array(asset.raw.buffer);
  for (const g of asset.spec.grid) {
    for (const run of cellRuns(view, g)) {
      for (
        let cell = run.offset / 8, end = (run.offset + run.size) / 8;
        cell < end;
        cell++
      ) {
        const roots = asset.cellRoots.get(cell);
        if (!roots) {
          continue;
        }
        for (const r of roots) {
          if (
            intersect(r, planes) &&
            clip.sphere(f[8 * r], f[8 * r + 1], f[8 * r + 2], radii[r])
          ) {
            ids.push(r);
          }
        }
      }
    }
  }
  if (projectedBounds) {
    // The projected support may be visible even if neither the source cell
    // nor the source centre intersects the view. Keep both representations.
    const { projectable, projected } = projectedBounds;
    const projectedClip = frustum(view, true);
    const seen = new Uint8Array(radii.length);
    for (const r of ids) {
      seen[r] = 1;
    }
    for (let r = 0; r < radii.length; r++) {
      const i = 3 * r;
      if (
        projectable[r] &&
        !seen[r] &&
        projectedClip.sphere(
          projected[i],
          projected[i + 1],
          projected[i + 2],
          radii[r],
        )
      ) {
        ids.push(r);
      }
    }
  }
  return Uint32Array.from(ids).sort();
}
function gather(data, stride, ids) {
  const TypedArray = data.constructor;
  const buf = new TypedArray(stride * ids.length);
  for (let i = 0; i < ids.length; i++) {
    buf.set(data.subarray(ids[i] * stride, (ids[i] + 1) * stride), i * stride);
  }
  return buf;
}
function evaluateView(c) {
  const { raw } = asset;
  const v = { ...c, ...c.frustum };
  const ids = indexed(v, c);
  const s = new Selection(v, gather(raw, 8, ids));
  if (projectedBounds) {
    s.setFlatten(projectedBounds.flatten, projectedBounds.projectable, ids);
  }
  s.visibility();
  return { ids, s };
}

async function loadResiduals(stats, ids, needed) {
  const { spec } = asset;
  const stride = (spec.height - 1) * spec.residualStride;
  const residual = new Uint8Array(needed.length * stride);
  const rowForRoot = new Int32Array(ids.length).fill(-1);
  const missing = [];
  for (let j = 0; j < needed.length; j++) {
    const i = needed[j];
    rowForRoot[i] = j;
    const cached = rows.get(ids[i]);
    if (cached) {
      residual.set(cached, j * stride);
    } else {
      missing.push(i);
    }
  }
  if (missing.length) {
    const locations = missing.map((i) => ({ id: ids[i], row: rowForRoot[i] }));
    Object.assign(
      stats,
      await readDemandRows(residualSource, spec, locations, residual, signal),
    );
    for (const i of missing) {
      const offset = rowForRoot[i] * stride;
      rows.set(ids[i], residual.slice(offset, offset + stride), stride);
    }
    // Preserve the visiting order of the resident rows after the insertions.
    for (const i of needed) {
      rows.get(ids[i]);
    }
  }
  return { rows: rowForRoot, residual };
}

async function selectLevels(m, stats, bounds) {
  const c = m.camera;
  const { spec, table, loss } = asset,
    H = spec.height;
  const main = evaluateView(c);
  if (c.observers?.length) {
    return selectUnion(m, stats, main);
  }
  const { ids, s } = main;
  const gain = { h: H, table, loss };
  Object.assign(
    gain,
    await loadResiduals(stats, ids, H > 1 ? s.demandRoots : []),
  );
  if (bounds) {
    const selected = allocateFirstSelection(
      s,
      gain,
      ids,
      bounds,
      budget - spec.roots,
      history,
    );
    if (selected) {
      return {
        levels: selected.levels,
        visibleCount: selected.visible,
        evaluatedCount: selected.visible,
        retained: 0,
      };
    }
  }
  return allocateOptions(m, ids, s, gain);
}

async function selectUnion(m, stats, main) {
  const { spec, table, loss } = asset;
  const H = spec.height;
  const views = [main, ...m.camera.observers.map(evaluateView)];
  const flags = new Uint8Array(spec.roots);
  for (const { ids, s } of views) {
    for (const r of ids) {
      flags[r] |= 1;
    }
    if (H > 1) {
      for (const i of s.demandRoots) {
        flags[ids[i]] |= 2;
      }
    }
  }
  const unionIndex = new Uint32Array(spec.roots);
  const needed = [];
  const roots = [];
  for (let r = 0; r < flags.length; r++) {
    if (flags[r]) {
      unionIndex[r] = roots.length;
      if (flags[r] & 2) {
        needed.push(roots.length);
      }
      roots.push(r);
    }
  }
  const ids = Uint32Array.from(roots);
  const gain = {
    h: H,
    table,
    loss,
    depths: new Float64Array(ids.length),
    screenWeights: new Float64Array(ids.length * (H - 1)),
    ...(await loadResiduals(stats, ids, needed)),
  };
  for (const { ids: local, s } of views) {
    const needsRange = new Uint8Array(local.length);
    for (const i of s.demandRoots) {
      needsRange[i] = 1;
    }
    for (let i = 0; i < local.length; i++) {
      if (!s.inspect(i)) {
        continue;
      }
      const u = unionIndex[local[i]];
      gain.depths[u] = s.z;
      const row = needsRange[i] ? gain.rows[u] : -1;
      for (let l = 0; l < H - 1; l++) {
        const k = u * (H - 1) + l;
        const weight =
          row < 0
            ? s.residualScale
            : layerWeight(s, gain.residual, row * (H - 1) + l);
        gain.screenWeights[k] = Math.max(gain.screenWeights[k], weight);
      }
    }
  }
  return allocateOptions(m, ids, main.s, gain);
}

function allocateOptions(m, ids, s, gain) {
  const visible = updateVisibleEdges(s, gain, ids, history);
  const { roots: R, height: H } = asset.spec;
  const roots = [];
  let retained = 0,
    visibleCount = 0;
  for (let r = 0; r < R; r++) {
    if (visible[r]) {
      visibleCount++;
    } else if (!(
      m.active[r] &&
      previous[r] &&
      intersect(r, guard.outerPlanes, projectedBounds?.expanded)
    )) {
      continue;
    } else {
      retained++;
    }
    roots.push(r);
  }
  const n = roots.length * (H - 1),
    owner = new Uint32Array(n),
    startLevel = new Uint8Array(n),
    endLevel = new Uint8Array(n),
    slots = new Uint16Array(n),
    scores = new Float64Array(n);
  let length = 0;
  let allCostsPositive = true;
  for (const root of roots) {
    const base = root * H;
    const limit = visible[root]
      ? H - 1
      : Math.min(m.active[root], previous[root]);
    for (let l = 1; l <= limit; l++) {
      const a = history.start[base + l];
      if (a < 0) {
        continue;
      }
      owner[length] = root;
      startLevel[length] = a;
      endLevel[length] = l;
      slots[length] = cost[base + l] - cost[base + a];
      if (slots[length] === 0) {
        allCostsPositive = false;
      }
      scores[length++] = history.score[base + l];
    }
  }
  const levels = new Uint8Array(R);
  allocate(
    levels,
    {
      owner,
      startLevel,
      endLevel,
      slots,
      order: descendingGainOrder(scores, length),
    },
    budget - R,
    allCostsPositive,
  );
  for (const root of roots) {
    if (!visible[root]) {
      while (levels[root] && !(m.available[root] & (1 << levels[root]))) {
        levels[root]--;
      }
    }
  }
  return { levels, visibleCount, evaluatedCount: roots.length, retained };
}
async function evaluate(m) {
  const started = performance.now(),
    { spec } = asset,
    R = spec.roots,
    c = m.camera,
    stats = { lookupGET: 0, lookupBytes: 0 };
  if (m.geometry) {
    projectedBounds = m.geometry.flatten
      ? projectRootBounds(
          m.geometry.flatten,
          boxes,
          radii,
          new Float32Array(asset.raw.buffer),
        )
      : undefined;
    history.start.fill(-1);
    guard = undefined;
  }
  if (guard && guard.anchor.observerRevision !== c.observerRevision) {
    history.start.fill(-1);
    guard = undefined;
  }
  const inside =
    !!guard &&
    guard.anchor.transformRevision === c.transformRevision &&
    guard.anchor.geometryRevision === c.geometryRevision &&
    guard.anchor.width === c.width &&
    guard.anchor.height === c.height &&
    guard.anchor.projectionMatrix.every(
      (v, i) => v === c.projectionMatrix[i],
    ) &&
    contains(guard.innerPlanes, c);
  if (!inside) {
    guard = build(projectedBounds?.expanded ?? boxes, c);
    guardRevision++;
  }
  let bounds;
  if (firstEvaluation) {
    firstEvaluation = false;
    if (
      !m.active.some((level) => level !== 0) &&
      !previous.some((level) => level !== 0) &&
      !projectedBounds &&
      !c.observers?.length
    ) {
      bounds = assetBounds(asset, budget);
    }
  }
  const { levels, visibleCount, evaluatedCount, retained } = await selectLevels(
    m,
    stats,
    bounds,
  );
  const changed = [],
    targets = [];
  for (let r = 0; r < R; r++) {
    if (levels[r] !== previous[r]) {
      changed.push(r);
      targets.push(levels[r]);
    }
  }
  previous = levels;
  const ids = Uint32Array.from(changed),
    values = Uint8Array.from(targets);
  postMessage(
    {
      ids,
      values,
      cameraRevision: m.cameraRevision,
      guardRevision,
      revisitGuard: { anchor: guard.anchor, innerPlanes: guard.innerPlanes },
      inside,
      visibleTreeCount: visibleCount,
      evaluatedTreeCount: evaluatedCount,
      retainedTreeCount: retained,
      flattenSelectionBytes: projectedBounds
        ? projectedBounds.projected.byteLength +
          projectedBounds.projectable.byteLength +
          projectedBounds.expanded.byteLength
        : 0,
      lodEvaluationMs: performance.now() - started,
      ...stats,
    },
    [ids.buffer, values.buffer],
  );
}
self.onmessage = async ({ data }) => {
  try {
    if (data.asset) {
      setup(data);
    } else {
      await evaluate(data);
    }
  } catch (error) {
    self.postMessage({ type: "error", message: error.message });
  }
};
