import Cartesian2 from "../../../Core/Cartesian2.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import Texture2DArray from "../../Renderer/_SceneGISTexture2DArray.js";
import TextureLayerCopy from "../../Renderer/_private/_SceneGISTextureLayerCopy.js";

function matches(page, imagery, slots) {
  if (page.sources.length !== slots.length) {
    return false;
  }
  for (let i = 0; i < slots.length; ++i) {
    if (page.sources[i] !== imagery[slots[i]].texture) {
      return false;
    }
  }
  return true;
}

function getPage(manager, tile, slots) {
  const imagery = tile._imagerySlots;
  const first = imagery[slots[0]].texture;
  let bucket = manager._groups.get(first);
  if (!bucket) {
    bucket = [];
    manager._groups.set(first, bucket);
  }
  for (const page of bucket) {
    if (matches(page, imagery, slots)) {
      page.frame = manager._frame;
      if (!page.texture) {
        page.preferred ??= tile._imageryPage;
      }
      return page;
    }
  }

  const sources = [];
  let width = 0;
  let height = 0;
  for (const slot of slots) {
    const texture = imagery[slot].texture;
    sources.push(texture);
    width = Math.max(width, texture.width);
    height = Math.max(height, texture.height);
  }
  const page = {
    frame: manager._frame,
    sources,
    size: new Cartesian2(width, height),
    texture: undefined,
    preferred: tile._imageryPage,
  };
  bucket.push(page);
  manager._pending.push(page);
  return page;
}

function canReuse(manager, candidate, page) {
  return (
    candidate?.texture &&
    candidate.frame !== manager._frame &&
    candidate.sources.length === page.sources.length &&
    Cartesian2.equals(candidate.size, page.size)
  );
}

function reuse(page, previous) {
  page.texture = previous.texture;
  page.reusedSources = previous.sources;
  previous.texture = undefined;
}

function reuseSparePage(manager, page) {
  if (page.texture) {
    return;
  }
  for (const candidate of manager._pages) {
    if (canReuse(manager, candidate, page)) {
      reuse(page, candidate);
      return;
    }
  }
}

function prepareCopy(manager, page) {
  const { size, sources } = page;
  page.texture ??= new Texture2DArray({
    context: manager._context,
    width: size.x,
    height: size.y,
    layers: sources.length,
    pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
  });
  for (let i = 0; i < sources.length; ++i) {
    if (sources[i] !== page.reusedSources?.[i]) {
      manager._transfers.push({
        source: sources[i],
        target: page.texture,
        layer: i,
      });
    }
  }
  page.reusedSources = undefined;
}

function releaseUnusedPages(manager) {
  const pages = manager._pages;
  let kept = 0;
  for (const page of pages) {
    if (page.frame === manager._frame) {
      pages[kept++] = page;
      continue;
    }
    const first = page.sources[0];
    const bucket = manager._groups.get(first);
    bucket.splice(bucket.indexOf(page), 1);
    if (bucket.length === 0) {
      manager._groups.delete(first);
    }
    page.texture?.destroy();
  }
  pages.length = kept;
}

/** Owns only the imagery arrays needed by the current Planar surface commands. @private */
class _SceneGISPlanarImageryPages {
  constructor(context) {
    this._context = context;
    this._copy = new TextureLayerCopy(context);
    this._groups = new Map();
    this._pages = [];
    this._pending = [];
    this._bindings = [];
    this._tiles = [];
    this._transfers = [];
    this._frame = 0;
  }

  update(tiles, slots) {
    ++this._frame;
    // Claim all still-visible combinations before borrowing an unused array.
    for (let i = 0; i < tiles.length; ++i) {
      this._bindings[i] = getPage(this, tiles[i], slots);
    }
    // Preserve each tile's unchanged layers before using other spare arrays.
    for (const page of this._pending) {
      if (canReuse(this, page.preferred, page)) {
        reuse(page, page.preferred);
      }
      page.preferred = undefined;
    }
    for (const page of this._pending) {
      reuseSparePage(this, page);
    }

    // Previous commands have been withdrawn. Drop incompatible storage before
    // allocating its replacement, including when every page changes size.
    for (const tile of this._tiles) {
      tile._imageryPage = undefined;
    }
    this._tiles.length = 0;
    releaseUnusedPages(this);

    for (const page of this._pending) {
      prepareCopy(this, page);
    }
    if (this._transfers.length !== 0) {
      this._copy.copy(this._transfers);
      this._transfers.length = 0;
    }
    for (let i = 0; i < tiles.length; ++i) {
      const tile = tiles[i];
      tile._imageryPage = this._bindings[i];
      this._tiles.push(tile);
    }
    this._bindings.length = 0;
    for (const page of this._pending) {
      this._pages.push(page);
    }
    this._pending.length = 0;
  }

  destroy() {
    for (const tile of this._tiles) {
      tile._imageryPage = undefined;
    }
    for (const page of this._pages) {
      page.texture?.destroy();
    }
    for (const page of this._pending) {
      page.texture?.destroy();
    }
    this._copy.destroy();
    this._tiles.length = 0;
    this._pages.length = 0;
    this._pending.length = 0;
    this._transfers.length = 0;
    this._bindings.length = 0;
    this._groups.clear();
  }
}

export default _SceneGISPlanarImageryPages;
