import RuntimeError from "../../../Core/RuntimeError.js";
import EncodedCartesian3 from "../../../Core/EncodedCartesian3.js";
import Layout from "../../Core/_private/_SceneGISVectorSymbolLayout.js";
import Shaping from "./_SceneGISVectorSymbolShaping.js";
import Assets from "./_SceneGISVectorSymbolAssets.js";
import Projection from "./_SceneGISVectorSymbolProjection.js";
import Batches from "./_SceneGISVectorSymbolBatches.js";
import GlobeCoordinates from "../../Core/_private/_SceneGISVectorGlobeCoordinates.js";
import State from "../../Core/_private/_SceneGISVectorState.js";
import Line from "../../Core/_private/_SceneGISVectorSymbolLine.js";

function inRegion(point, bounds, world) {
  return (
    point.x >= bounds.minimumX &&
    (point.x < bounds.maximumX || point.x === world.maximumX) &&
    point.y <= bounds.maximumY &&
    (point.y > bounds.minimumY || point.y === world.minimumY)
  );
}
function shifted(box, screen, padding) {
  const edges = Array.isArray(padding)
    ? padding
    : [padding, padding, padding, padding];
  return [
    box[0] + screen.x - edges[3],
    box[1] + screen.y - edges[0],
    box[2] + screen.x + edges[1],
    box[3] + screen.y + edges[2],
  ];
}
function close(a, b) {
  let dx = a.anchor.position.x - b.anchor.position.x;
  if (a.terrain?.ellipsoid) {
    const width = GlobeCoordinates.halfWidth * 2;
    dx -= Math.round(dx / width) * width;
  }
  return (
    a.key === b.key &&
    Math.hypot(dx, a.anchor.position.y - b.anchor.position.y) <=
      Math.max(a.tolerance, b.tolerance)
  );
}
function metersPerPixel(runtime, zoom) {
  const extent = runtime.owner._extent;
  return (extent.maximumX - extent.minimumX) / (512 * 2 ** zoom);
}
function eligible(definition, zoom) {
  return (
    definition.type === "symbol" &&
    zoom >= (definition.minzoom ?? -Infinity) &&
    zoom < (definition.maxzoom ?? Infinity)
  );
}

function tileCandidates(runtime, entry, order) {
  let cached = runtime._tileLayouts.get(entry);
  if (!cached) {
    cached = { layers: new Map() };
    runtime._tileLayouts.set(entry, cached);
  }
  const layer = entry.symbols?.get(order);
  let result = cached.layers.get(order);
  if (!result || result.symbols !== layer) {
    result = [];
    const runs = [];
    const definition = runtime.owner._records[order].definition;
    for (const label of layer?.labels ?? []) {
      const identity = Object.freeze({
        source: definition.source,
        sourceLayer: layer.name,
        styleLayer: definition.id,
        featureId: label.feature.id,
        properties: label.feature.properties,
        tile: Object.freeze({ x: entry.x, y: entry.y, level: entry.level }),
      });
      const base = {
        ...label.names,
        label,
        entry,
        symbols: layer,
        order,
        identity,
        tileKey: entry.key,
        key: label.key,
        tolerance:
          (2 * (entry.bounds.maximumX - entry.bounds.minimumX)) / layer.extent,
      };
      for (const anchor of label.anchors) {
        result.push({ ...base, ...anchor, anchor, id: ++runtime._nextId });
      }
      for (const run of label.runs) {
        runs.push({ ...run, base, anchors: new Map() });
      }
    }
    runtime.statistics.candidateBuilds += result.length;
    result = { candidates: result, runs, symbols: layer };
    cached.layers.set(order, result);
  }
  return result;
}

function rangeBounds(run, projection, first, end) {
  const a = Line.sample(run.line, run.start + first * run.spacing);
  const b =
    end === first + 1
      ? a
      : Line.sample(run.line, run.start + (end - 1) * run.spacing);
  return Projection.segmentBounds(projection, a, b);
}

function* queryRun(runtime, run, projection, first, end, previous, current) {
  // queryTile has already tested the entire range. Refine only visible runs.
  if (first !== run.first || end !== run.end) {
    yield;
    if (
      !Projection.intersectsBounds(
        projection,
        rangeBounds(run, projection, first, end),
      )
    ) {
      return;
    }
  }
  if (end - first > 1) {
    const middle = Math.floor((first + end) / 2);
    yield* queryRun(runtime, run, projection, first, middle, previous, current);
    yield* queryRun(runtime, run, projection, middle, end, previous, current);
    return;
  }
  let candidate = previous.get(first);
  if (!candidate) {
    const station = run.start + first * run.spacing;
    const a = Line.sample(run.line, station);
    const anchor = {
      position: { x: a.x, y: a.y, z: 0 },
      line: run.line,
      station,
    };
    anchor.encoded = EncodedCartesian3.fromCartesian(anchor.position);
    candidate = { ...run.base, ...anchor, anchor, id: ++runtime._nextId };
    runtime.statistics.candidateBuilds++;
  }
  current.set(first, candidate);
  yield candidate;
}

function* queryTile(runtime, cached, projection) {
  yield* queryCandidates(cached.index, projection);
  for (const run of cached.runs) {
    yield;
    // The planar interval is fixed in XY even when the height envelope changes.
    // A globe interval depends on curvature and both height limits.
    const bounds =
      run.bounds ?? rangeBounds(run, projection, run.first, run.end);
    if (!projection.horizon) {
      run.bounds = bounds;
    }
    if (!intersectsIndex(projection, bounds)) {
      if (run.anchors.size) {
        run.anchors.clear();
      }
      continue;
    }
    const previous = run.anchors;
    // Retain only the current view's anchors, reusing identities in its overlap.
    run.anchors = new Map();
    yield* queryRun(
      runtime,
      run,
      projection,
      run.first,
      run.end,
      previous,
      run.anchors,
    );
  }
}

function* indexCandidates(candidates, projection, axis = "x") {
  // Planar anchor XY is immutable. Globe bounds need the attached ECEF position.
  yield;
  const bounds = [
    Infinity,
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
    -Infinity,
  ];
  if (candidates.length <= 32) {
    for (const candidate of candidates) {
      let point = candidate.anchor.position;
      if (projection.horizon) {
        Projection.attach(projection, candidate);
        point = candidate.position;
      }
      bounds[0] = Math.min(bounds[0], point.x);
      bounds[1] = Math.min(bounds[1], point.y);
      bounds[2] = Math.min(bounds[2], point.z);
      bounds[3] = Math.max(bounds[3], point.x);
      bounds[4] = Math.max(bounds[4], point.y);
      bounds[5] = Math.max(bounds[5], point.z);
    }
    return { bounds, candidates };
  }
  const ordered = candidates
    .slice()
    .sort((a, b) => a.anchor.position[axis] - b.anchor.position[axis]);
  const middle = Math.floor(ordered.length / 2);
  const nextAxis = axis === "x" ? "y" : "x";
  const left = yield* indexCandidates(
    ordered.slice(0, middle),
    projection,
    nextAxis,
  );
  const right = yield* indexCandidates(
    ordered.slice(middle),
    projection,
    nextAxis,
  );
  for (let i = 0; i < 3; i++) {
    bounds[i] = Math.min(left.bounds[i], right.bounds[i]);
    bounds[i + 3] = Math.max(left.bounds[i + 3], right.bounds[i + 3]);
  }
  return { bounds, left, right };
}

function intersectsIndex(projection, bounds) {
  return projection.horizon
    ? Projection.intersectsBounds(projection, bounds)
    : Projection.intersectsBounds(
        projection,
        bounds,
        projection.minimumHeight,
        projection.maximumHeight,
      );
}

function* queryCandidates(index, projection) {
  if (!intersectsIndex(projection, index.bounds)) {
    return;
  }
  if (index.candidates) {
    yield* index.candidates;
  } else {
    yield* queryCandidates(index.left, projection);
    yield* queryCandidates(index.right, projection);
  }
}

function evaluation(runtime, base, zoom) {
  const label = base.label;
  const style = runtime.owner._records[base.order].style;
  const previous =
    (label.evaluationStyle ?? base.symbols.style) === style
      ? label.evaluation
      : undefined;
  const before = previous?.value.layout;
  label.evaluationStyle = style;
  label.evaluation = style._evaluateVisibleLayer(
    base.identity.styleLayer,
    label.feature,
    zoom,
    previous,
    State.context(
      runtime.owner._states.sources.get(base.identity.source),
      base.identity.sourceLayer,
      label.feature.id,
      runtime.owner._states.global,
    ),
  );
  if (!label.evaluation) {
    return undefined;
  }
  const evaluated = label.evaluation.value;
  if (!label.shapeKey || evaluated.layout !== before) {
    label.shapeKey = JSON.stringify([
      base.text,
      base.icon,
      base.font,
      evaluated.layout,
    ]);
  }
  return { evaluated, shapeKey: label.shapeKey };
}

function* visibleEntries(state, projection) {
  for (const [entry, regions] of state.render) {
    // Planar anchors must lie in a rendered region. Globe bounds are in ECEF
    // and are tested by the candidate index after attachment.
    if (
      projection.horizon ||
      regions.some((region) => Projection.intersectsRegion(projection, region))
    ) {
      yield [entry, regions];
    }
  }
}

function captureCover(runtime, content) {
  const projection = runtime._projection;
  const sources = new Map();
  for (const [id, state] of runtime.owner._sources) {
    if (!state.hasSymbols) {
      continue;
    }
    const entries = new Map();
    for (const [entry, regions] of visibleEntries(state, projection)) {
      entries.set(entry, { regions, symbols: entry.symbols });
    }
    sources.set(id, entries);
  }
  return { projection, sources, content, revision: runtime._contentRevision };
}

function currentContent(runtime) {
  const cover = runtime._cover;
  const revision = runtime._contentRevision;
  if (!cover) {
    return revision;
  }
  if (cover.revision !== revision) {
    // Compare against the placement's frozen view. Motion alone must not
    // interrupt a budgeted pass. Published symbol maps and bounds are immutable.
    for (const [id, entries] of cover.sources) {
      const state = runtime.owner._sources.get(id);
      let count = 0;
      for (const [entry, regions] of visibleEntries(state, cover.projection)) {
        const old = entries.get(entry);
        if (
          !old ||
          old.symbols !== entry.symbols ||
          old.regions.length !== regions.length ||
          !regions.every((region) => old.regions.includes(region))
        ) {
          return revision;
        }
        count++;
      }
      if (count !== entries.size) {
        return revision;
      }
    }
    cover.revision = revision;
  }
  return cover.content;
}

function* collect(runtime, job) {
  const result = [],
    world = runtime.owner._extent;
  for (let order = 0; order < runtime.owner._records.length; order++) {
    const definition = runtime.owner._records[order].definition;
    if (!eligible(definition, job.zoom)) {
      continue;
    }
    for (const [entry, { regions }] of job.cover.get(definition.source) ?? []) {
      const cached = tileCandidates(runtime, entry, order);
      if (cached.candidates.length === 0 && cached.runs.length === 0) {
        continue;
      }
      const globeTerrain = job.projection.horizon
        ? job.projection.terrain
        : undefined;
      if (!cached.index || cached.globeTerrain !== globeTerrain) {
        cached.index = yield* indexCandidates(
          cached.candidates,
          job.projection,
        );
        cached.globeTerrain = globeTerrain;
      }
      for (const base of queryTile(runtime, cached, job.projection)) {
        yield;
        if (!base) {
          continue;
        }
        Projection.attach(job.projection, base);
        if (
          !regions.some((region) =>
            inRegion(base.anchor.position, region, world),
          )
        ) {
          continue;
        }
        const screen = Projection.visible(job.projection, base.position);
        if (!screen) {
          continue;
        }
        if (/[\u0590-\u109f]/u.test(base.text)) {
          runtime.report(
            `${definition.id}/shaping`,
            new RuntimeError(
              `This text requires shaping outside the horizontal Latin/CJK profile: ${definition.id}`,
            ),
          );
          continue;
        }
        const current = evaluation(runtime, base, job.zoom);
        if (!current) {
          continue;
        }
        result.push({
          ...base,
          base,
          screen,
          ...current,
        });
      }
    }
  }
  result.sort(
    (a, b) =>
      b.order - a.order ||
      (a.evaluated.layout["symbol-sort-key"] ?? 0) -
        (b.evaluated.layout["symbol-sort-key"] ?? 0) ||
      a.anchor.position.x - b.anchor.position.x ||
      a.anchor.position.y - b.anchor.position.y ||
      a.key.localeCompare(b.key),
  );
  job.candidateCount = result.length;
  return result.slice(0, runtime.maximumCandidates);
}

function shape(runtime, candidate, old) {
  if (
    old?.shaped?.pages.some(
      ([key, generation]) =>
        (key === "sprite"
          ? runtime.assets.sprite
          : runtime.assets.pages.get(key)
        )?.generation !== generation,
    )
  ) {
    old = undefined;
  }
  let pending = false;
  for (const requirement of candidate.requirements) {
    const state = runtime.assets.pages.get(requirement.key)?.state;
    if (state === "failed") {
      return true;
    }
    pending ||= state !== "ready";
  }
  if (candidate.icon) {
    const state = runtime.assets.sprite?.state;
    if (state === "failed") {
      return true;
    }
    pending ||= state !== "ready";
  }
  if (pending) {
    return false;
  }
  if (old?.shapeKey === candidate.shapeKey) {
    candidate.shaped = old.shaped;
    return true;
  }
  let image;
  if (candidate.icon) {
    image = runtime.assets.sprite.metadata[candidate.icon];
    if (!image) {
      runtime._missingImages.add(candidate.icon);
    }
    if (
      image &&
      (image.sdf ||
        ![image.x, image.y, image.width, image.height, image.pixelRatio].every(
          Number.isFinite,
        ) ||
        image.width <= 0 ||
        image.height <= 0 ||
        image.pixelRatio <= 0 ||
        image.x < 0 ||
        image.y < 0 ||
        image.x + image.width > runtime.assets.sprite.image.width ||
        image.y + image.height > runtime.assets.sprite.image.height)
    ) {
      throw new RuntimeError(
        `Missing or invalid ordinary sprite image: ${candidate.icon}`,
      );
    }
  }
  candidate.shaped = runtime._shaping.get(
    candidate,
    candidate.evaluated.layout,
    image,
  );
  return !!candidate.shaped;
}

function boxes(part, candidate, text) {
  const layout = candidate.evaluated.layout;
  return (part?.boxes ?? []).map((box) =>
    shifted(
      box,
      candidate.screen,
      layout[text ? "text-padding" : "icon-padding"],
    ),
  );
}
function paired(text, icon, layout) {
  return {
    text: !icon && !layout["icon-optional"] ? [] : text,
    icon: !text && !layout["text-optional"] ? [] : icon,
  };
}

function selectAnchor(candidate, anchor) {
  const text = candidate.shaped.variants?.get(anchor);
  const icon = candidate.shaped.icons?.get(anchor) ?? candidate.shaped.icon;
  if (
    text &&
    (candidate.shaped.text !== text || candidate.shaped.icon !== icon)
  ) {
    // Never mutate a shape container borrowed from the published placement.
    candidate.shaped = { ...candidate.shaped, text, icon };
  }
}

function tryPlacement(job, candidate, layout, collision) {
  const text = Projection.collision(
    job.projection,
    candidate,
    candidate.shaped.text,
    true,
    job.metersPerPixel,
  );
  const icon = Projection.collision(
    job.projection,
    candidate,
    candidate.shaped.icon,
    false,
    job.metersPerPixel,
  );
  const proxies = paired(text, icon, layout);
  let textBoxes = boxes(proxies.text, candidate, true);
  let iconBoxes = boxes(proxies.icon, candidate, false);
  const preflight = Layout.place(
    textBoxes,
    iconBoxes,
    layout,
    collision,
    false,
  );
  if (!preflight.text && !preflight.icon) {
    return undefined;
  }
  const geometry = paired(
    preflight.text
      ? Projection.geometry(
          job.projection,
          candidate,
          candidate.shaped.text,
          true,
          job.metersPerPixel,
        )
      : { quads: [] },
    preflight.icon
      ? Projection.geometry(
          job.projection,
          candidate,
          candidate.shaped.icon,
          false,
          job.metersPerPixel,
        )
      : { quads: [] },
    layout,
  );
  textBoxes = geometry.text?.quads?.length ? textBoxes : [];
  iconBoxes = geometry.icon?.quads?.length ? iconBoxes : [];
  const selected = Layout.place(textBoxes, iconBoxes, layout, collision, false);
  if (!selected.text && !selected.icon) {
    return undefined;
  }
  return { selected, geometry, textBoxes, iconBoxes };
}

function* placement(runtime, job) {
  const candidates = yield* collect(runtime, job);
  const requirements = new Map();
  let spriteNeeded = false;
  for (const candidate of candidates) {
    spriteNeeded ||= !!candidate.icon;
    for (const r of candidate.requirements) {
      requirements.set(r.key, r);
    }
  }
  if (requirements.size > runtime.assets.maximumRanges) {
    throw new RuntimeError(
      "Active symbol glyph ranges exceed maximumGlyphRanges.",
    );
  }
  // Published streams and their atlas pages remain owned until commit succeeds.
  runtime._requirements = requirements;
  runtime._spriteNeeded = spriteNeeded;
  runtime.assets.prepare(requirements, spriteNeeded, runtime._protected);
  const previous = new Map(),
    anchors = new Map(),
    byKey = new Map(),
    repeats = new Map();
  const matched = new Set(),
    collision = Layout.collision(),
    retained = [];
  for (const old of runtime._previous) {
    anchors.set(old.anchor, old);
    if (!previous.has(old.key)) {
      previous.set(old.key, []);
    }
    previous.get(old.key).push(old);
  }
  job.duplicates = 0;
  const prepared = [];
  for (const candidate of candidates) {
    yield;
    const peers = byKey.get(candidate.key) ?? [];
    if (
      peers.some(
        (other) =>
          other.tileKey !== candidate.tileKey && close(candidate, other),
      )
    ) {
      job.duplicates++;
      continue;
    }
    peers.push(candidate);
    byKey.set(candidate.key, peers);
    const exact = anchors.get(candidate.anchor);
    const old =
      (exact && !matched.has(exact.id) ? exact : undefined) ??
      (previous.get(candidate.key) ?? []).find(
        (other) => close(candidate, other) && !matched.has(other.id),
      );
    candidate.id = old?.id ?? candidate.id;
    candidate.base.id = candidate.id;
    matched.add(candidate.id);
    prepared.push({ candidate, old });
  }
  // Prepare the complete cohort before collision/publication. Resource waits yield
  // the frame instead of spending the placement budget polling asynchronous work.
  let waiting = prepared;
  while (waiting.length) {
    const resource = `${runtime.assets.revision}/${runtime._shaping.revision}`;
    const remaining = [];
    for (const item of waiting) {
      yield;
      try {
        if (!shape(runtime, item.candidate, item.old)) {
          remaining.push(item);
        }
      } catch (error) {
        runtime.report(item.candidate.key, error);
      }
    }
    waiting = remaining;
    if (waiting.length) {
      while (
        resource === `${runtime.assets.revision}/${runtime._shaping.revision}`
      ) {
        yield false;
      }
    }
  }
  for (const { candidate, old } of prepared) {
    yield;
    try {
      if (!candidate.shaped) {
        continue;
      }
      retained.push(candidate);
      const layout = candidate.evaluated.layout;
      const peers = repeats.get(candidate.key) ?? [];
      if (
        candidate.line &&
        candidate.text &&
        peers.some(
          (other) =>
            Math.hypot(
              candidate.screen.x - other.screen.x,
              candidate.screen.y - other.screen.y,
            ) <
            layout["symbol-spacing"] * 0.5,
        )
      ) {
        job.duplicates++;
        continue;
      }
      const variants = candidate.shaped.variants;
      const anchors = variants ? [...variants.keys()] : [undefined];
      if (variants?.has(old?.variableAnchor)) {
        anchors.splice(anchors.indexOf(old.variableAnchor), 1);
        anchors.unshift(old.variableAnchor);
      }
      const passes =
        variants &&
        (layout["text-allow-overlap"] || layout["icon-allow-overlap"])
          ? [
              {
                ...layout,
                "text-allow-overlap": false,
                "icon-allow-overlap": false,
              },
              layout,
            ]
          : [layout];
      let choice, fallback;
      for (const pass of passes) {
        for (const anchor of anchors) {
          if (variants) {
            yield;
          }
          selectAnchor(candidate, anchor);
          const trial = tryPlacement(job, candidate, pass, collision);
          if (!trial) {
            continue;
          }
          trial.shaped = candidate.shaped;
          trial.anchor = anchor;
          if (trial.selected.text || !candidate.text) {
            choice = trial;
            break;
          }
          fallback ??= trial;
        }
        if (choice) {
          break;
        }
      }
      choice ??= fallback;
      if (!choice) {
        continue;
      }
      candidate.shaped = choice.shaped;
      candidate.variableAnchor = choice.anchor;
      candidate.selection = Layout.place(
        choice.textBoxes,
        choice.iconBoxes,
        layout,
        collision,
      );
      candidate._layoutGeometry = choice.geometry;
      candidate.placed = candidate.selection;
      peers.push(candidate);
      repeats.set(candidate.key, peers);
    } catch (error) {
      runtime.report(candidate.key, error);
    }
  }
  return retained;
}

function updateProjection(runtime, zoom) {
  const layer = runtime.owner;
  const scene = layer.scene;
  const projection = runtime._projection;
  if (
    !projection ||
    runtime._selectionRevision !== layer._selection.revision ||
    projection.terrain !== layer._terrain ||
    projection.canvas.clientWidth !== scene.canvas.clientWidth ||
    projection.canvas.clientHeight !== scene.canvas.clientHeight ||
    runtime._pixelRatio !== scene.pixelRatio
  ) {
    runtime._projection = Projection.snapshot(
      scene,
      layer._terrain,
      layer._referenceDepth,
      layer._globe
        ? layer._globeSelectionHeights
        : layer._ground
          ? layer._groundHeights
          : undefined,
    );
    runtime._metersPerPixel = metersPerPixel(runtime, zoom);
    runtime._selectionRevision = layer._selection.revision;
    runtime._pixelRatio = scene.pixelRatio;
    runtime._projectionRevision++;
  }
  return `${runtime._projectionRevision}/${runtime._styleRevision}/${layer._states.revision}`;
}
function drawCandidates(runtime, candidates, zoom) {
  const projection = runtime._projection;
  const mpp = runtime._metersPerPixel;
  for (const candidate of candidates) {
    if (!candidate.selection) {
      continue;
    }
    Projection.attach(projection, candidate);
    candidate._visible = false;
    candidate.placed = undefined;
    if (!eligible(runtime.owner._records[candidate.order].definition, zoom)) {
      continue;
    }
    const screen = Projection.visible(projection, candidate.position);
    if (!screen) {
      continue;
    }
    candidate.screen = screen;
    const current = evaluation(runtime, candidate.base, zoom);
    if (!current) {
      continue;
    }
    if (current.shapeKey !== candidate.shapeKey) {
      const old = {
        shaped: candidate.shaped,
        evaluated: candidate.evaluated,
        shapeKey: candidate.shapeKey,
      };
      Object.assign(candidate, current);
      if (!shape(runtime, candidate, old)) {
        Object.assign(candidate, old);
      }
    } else {
      candidate.evaluated = current.evaluated;
    }
    selectAnchor(candidate, candidate.variableAnchor);
    const layout = candidate.evaluated.layout;
    candidate._geometry = paired(
      candidate.selection.text
        ? Projection.geometry(
            projection,
            candidate,
            candidate.shaped.text,
            true,
            mpp,
          )
        : { quads: [] },
      candidate.selection.icon
        ? Projection.geometry(
            projection,
            candidate,
            candidate.shaped.icon,
            false,
            mpp,
          )
        : { quads: [] },
      layout,
    );
    const text =
      candidate.selection.text && !!candidate._geometry.text?.quads?.length;
    const icon =
      candidate.selection.icon && !!candidate._geometry.icon?.quads?.length;
    candidate._visible = text || icon;
    candidate.placed = candidate._visible ? { text, icon } : undefined;
  }
}

function updatePublished(runtime, zoom) {
  drawCandidates(runtime, runtime._placed, zoom);
  Batches.update(runtime);
}

function commit(runtime, job, candidates, frameState, zoom) {
  drawCandidates(runtime, candidates, zoom);
  const active = new Set(),
    created = [];
  try {
    for (const candidate of candidates) {
      // Diagnostic geometry is materialized only on inspection, not in the draw hot path.
      Object.defineProperty(candidate, "projected", {
        get() {
          return {
            text: Projection.shape(
              runtime._projection,
              candidate,
              candidate.shaped.text,
              true,
              runtime._metersPerPixel,
            ),
            icon: Projection.shape(
              runtime._projection,
              candidate,
              candidate.shaped.icon,
              false,
              runtime._metersPerPixel,
            ),
          };
        },
      });
      if (!candidate.selection) {
        continue;
      }
      active.add(candidate.id);
      let pick = runtime._pickIds.get(candidate.id);
      if (!pick && runtime.owner._allowPicking) {
        pick = frameState.context.createPickId({
          primitive: runtime.owner,
          id: candidate.identity,
        });
        runtime._pickIds.set(candidate.id, pick);
        created.push(candidate.id);
      }
      if (pick) {
        candidate._pickColor = [
          pick.color.red,
          pick.color.green,
          pick.color.blue,
          pick.color.alpha,
        ];
      }
    }
    Batches.publish(runtime, candidates, frameState);
  } catch (error) {
    for (const id of created) {
      runtime._pickIds.get(id).destroy();
      runtime._pickIds.delete(id);
    }
    throw error;
  }
  for (const candidate of candidates) {
    const pick = runtime._pickIds.get(candidate.id);
    if (pick && candidate.selection) {
      pick.object = { primitive: runtime.owner, id: candidate.identity };
    }
  }
  for (const [id, pick] of runtime._pickIds) {
    if (!active.has(id)) {
      pick.destroy();
      runtime._pickIds.delete(id);
    }
  }
  runtime._previous = candidates;
  runtime._placed = candidates.filter((candidate) => candidate.selection);
  const resource = `${runtime.assets.revision}/${runtime._shaping.revision}`;
  runtime._signature = `${job.view}|${job.content}|${resource}`;
  runtime._content = job.content;
  runtime._resource = resource;
  runtime._nextPlacementTime = performance.now() + 100;
  runtime._protected = new Set(
    [...runtime._groups.values()].map((batch) => batch.page.key),
  );
  Object.assign(runtime.statistics, {
    candidates: job.candidateCount,
    truncated: Math.max(0, job.candidateCount - runtime.maximumCandidates),
    duplicates: job.duplicates,
    placementCommits: runtime.statistics.placementCommits + 1,
  });
}

/** Persistent symbol candidates, budgeted placement, and current-camera drawing. @private */
function SceneGISVectorSymbols(
  owner,
  maximumCandidates,
  maximumRanges,
  maximumRequests,
) {
  this.owner = owner;
  this.maximumCandidates = maximumCandidates;
  this.assets = new Assets(owner, maximumRanges, maximumRequests);
  this._shaping = new Shaping(owner, this.assets, maximumCandidates * 2);
  this.batches = new Map();
  this._groups = new Map();
  this._pickIds = new Map();
  this._previous = [];
  this._placed = [];
  this._tileLayouts = new Map();
  this._nextId = 0;
  this._reported = new Set();
  this._missingImages = new Set();
  this._protected = new Set();
  this._requirements = new Map();
  this._nextPlacementTime = 0;
  this._placementBudget = 2;
  this._contentRevision = 0;
  this._projectionRevision = 0;
  this._styleRevision = 0;
  this.statistics = {
    candidates: 0,
    placed: 0,
    truncated: 0,
    duplicates: 0,
    candidateBuilds: 0,
    placementCommits: 0,
    placementSteps: 0,
  };
  this.loaded = false;
}
SceneGISVectorSymbols.prototype.report = function (key, error) {
  if (!this._reported.has(key)) {
    this._reported.add(key);
    this.owner._errorEvent.raiseEvent({
      layer: this.owner,
      resource: key,
      error,
    });
  }
};
SceneGISVectorSymbols.prototype.update = function (frameState, zoom) {
  const view = updateProjection(this, zoom);
  const content = currentContent(this);
  const resource = `${this.assets.revision}/${this._shaping.revision}`;
  const signature = `${view}|${content}|${resource}`;
  if (
    this._placement &&
    (this._placement.content !== content ||
      this._placement.styleRevision !== this._styleRevision)
  ) {
    this._placement.iterator.return();
    this._placement = undefined;
  }
  const changed = view !== this._drawView || content !== this._drawContent;
  let committed = false;
  if (
    !this._placement &&
    signature !== this._signature &&
    (content !== this._content ||
      resource !== this._resource ||
      performance.now() >= this._nextPlacementTime)
  ) {
    this._cover = captureCover(this, content);
    const job = {
      view,
      content,
      styleRevision: this._styleRevision,
      cover: this._cover.sources,
      zoom,
      projection: this._projection,
      metersPerPixel: this._metersPerPixel,
    };
    job.iterator = placement(this, job);
    this._placement = job;
  }
  if (this._placement) {
    const job = this._placement;
    const start = performance.now();
    let step;
    try {
      do {
        step = job.iterator.next();
        this.statistics.placementSteps++;
      } while (
        !step.done &&
        step.value !== false &&
        performance.now() - start < this._placementBudget
      );
      if (step.done) {
        commit(this, job, step.value, frameState, zoom);
        this._placement = undefined;
        committed = true;
      }
    } catch (error) {
      job.iterator.return();
      this._placement = undefined;
      this._signature = signature;
      this._content = content;
      this._resource = resource;
      if (changed) {
        updatePublished(this, zoom);
      }
      throw error;
    }
  }
  // A completed commit already projected and uploaded the new cohort.
  if (changed && !committed) {
    updatePublished(this, zoom);
  }
  this.assets.prepare(this._requirements, this._spriteNeeded, this._protected);
  for (const error of this.assets.errors.splice(0)) {
    this.report(error.resource, error.error);
  }
  this._shaping.flush();
  this._drawView = view;
  this._drawContent = content;
  if (changed || committed) {
    this.statistics.placed = this._placed.filter(
      (candidate) => candidate._visible,
    ).length;
  }
  const pending = !!this._placement || signature !== this._signature;
  this.loaded = !pending && this.assets.loaded && !this._shaping.pending;
  if (pending) {
    this.owner.scene.requestRender();
  }
};
SceneGISVectorSymbols.prototype.clear = function () {
  this._placement?.iterator.return();
  this._placement = undefined;
  this._projection = undefined;
  this._cover = undefined;
  for (const batch of this._groups.values()) {
    batch.resources.destroy();
  }
  for (const pick of this._pickIds.values()) {
    pick.destroy();
  }
  this._groups.clear();
  this._pickIds.clear();
  this.owner._drawOrderDirty = true;
  this.batches.clear();
  this._previous = [];
  this._placed = [];
  this._tileLayouts.clear();
  this._shaping.clear();
  this._protected.clear();
  this._requirements.clear();
  this._spriteNeeded = false;
  this._signature = this._content = this._resource = undefined;
  this._drawView = this._drawContent = undefined;
  this._nextPlacementTime = 0;
  Object.assign(this.statistics, {
    candidates: 0,
    placed: 0,
    truncated: 0,
    duplicates: 0,
  });
  this.loaded = true;
};
SceneGISVectorSymbols.prototype.destroy = function () {
  this.clear();
  this._shaping.destroy();
  this.assets.destroy();
};
export default SceneGISVectorSymbols;
