function createLayout(count, mask) {
  return Object.freeze({
    count,
    radiance: (mask & 1) !== 0,
    visibility: (mask & 2) !== 0,
    key: count * 4 + mask,
  });
}

const empty = createLayout(0, 0);
const active = [1, 2].map((count) =>
  [1, 2, 3].map((mask) => createLayout(count, mask)),
);

function select(count, radiance, visibility) {
  const mask = Number(radiance) + 2 * Number(visibility);
  return count && mask ? active[count - 1][mask - 1] : empty;
}

/** Sampler kinds and compact published slot counts for deferred PBR. @private */
const _SceneGISDeferredProbeLayout = { empty, select };
export default _SceneGISDeferredProbeLayout;
