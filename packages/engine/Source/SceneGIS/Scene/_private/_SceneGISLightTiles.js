import Cartesian2 from "../../../Core/Cartesian2.js";
import destroyObject from "../../../Core/destroyObject.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import ContextLimits from "../../../Renderer/ContextLimits.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import Sampler from "../../../Renderer/Sampler.js";
import Texture from "../../../Renderer/Texture.js";
import createLtcData from "../../Renderer/_private/_SceneGISLtcData.js";

const defaultCapacity = 256;
export const tileSize = 32;
const tableWidth = 256;
const indicesPerRow = tableWidth * 4;

function texture(context, height) {
  return new Texture({
    context,
    width: tableWidth,
    height,
    pixelFormat: PixelFormat.RGBA_INTEGER,
    pixelDatatype: PixelDatatype.UNSIGNED_INT,
    sampler: Sampler.NEAREST,
    flipY: false,
  });
}

function upload(target, array, yOffset, height) {
  target.copyFrom({
    yOffset,
    source: { width: tableWidth, height, arrayBufferView: array },
  });
}

function equalRange(current, previous, start, end) {
  for (let i = start; i < end; i++) {
    if (current[i] !== previous[i]) {
      return false;
    }
  }
  return true;
}

// Keep adjacent dirty rows in one transfer. The last row may be partially used.
function uploadChanged(target, current, previous, length, firstRow, force) {
  const rows = Math.ceil(length / indicesPerRow);
  let start = 0;
  for (let row = 0; row <= rows; row++) {
    const offset = row * indicesPerRow;
    if (
      row < rows &&
      (force ||
        !equalRange(
          current,
          previous,
          offset,
          Math.min(offset + indicesPerRow, length),
        ))
    ) {
      continue;
    }
    if (start < row) {
      const offsetStart = start * indicesPerRow;
      const data = current.subarray(offsetStart, offset);
      upload(target, data, firstRow + start, row - start);
      previous.set(data, offsetStart);
    }
    start = row + 1;
  }
}

/**
 * Scene-owned local-light tables. Camera preparation and all receivers share
 * these textures; no geometry or depth readback is required.
 * @private
 */
function SceneGISLightTiles(context, count) {
  if (!context.webgl2) {
    throw new DeveloperError("Tiled local lighting requires WebGL2.");
  }
  const capacity = Math.max(defaultCapacity, 2 ** Math.ceil(Math.log2(count)));
  this.capacity = capacity;
  this.parameterRows = (capacity * 4) / tableWidth;
  this.axisRows = (capacity * 2) / tableWidth;
  this._context = context;
  this.grid = new Cartesian2();
  this.parameters = new Float32Array(capacity * 24);
  this._parameterBits = new Uint32Array(this.parameters.buffer);
  this._baseBits = this._parameterBits.subarray(0, capacity * 16);
  this._axisBits = this._parameterBits.subarray(capacity * 16);
  this._uploadedBase = new Uint32Array(this._baseBits.length);
  this._uploadedAxes = new Uint32Array(this._axisBits.length);
  this._bounds = new Int32Array(capacity * 4);
  this._headers = undefined;
  this._cursor = undefined;
  this._indices = undefined;
  this.texture = undefined;
  this.indexRow = 0;
  this.referenceCount = 0;
  this.maximumTileCount = 0;
  this.byteLength = 0;
  this.hasRectangles = false;
  this.headerRow = this.parameterRows;
  this._ltc = undefined;
  this._ltcTexture = undefined;
}

SceneGISLightTiles.defaultCapacity = defaultCapacity;
SceneGISLightTiles.maximumLights = 1024;

SceneGISLightTiles.prototype._updateGrid = function (count, width, height) {
  const columns = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const context = this._context;
  if (columns !== this.grid.x || rows !== this.grid.y) {
    this.grid.x = columns;
    this.grid.y = rows;
    this._headers = new Uint32Array(
      Math.ceil((columns * rows) / tableWidth) * tableWidth * 4,
    );
    this._cursor = new Int32Array(columns * rows + 1);
  }
  const headers = this._headers;
  // Accumulate row intervals in the same scratch space used for list offsets.
  // The extra endpoint lets the last interval end just past the grid.
  const cursor = this._cursor;
  cursor.fill(0);
  const box = this._bounds;
  for (let i = 0; i < count; i++) {
    const b = i * 4;
    const left = box[b];
    const end = box[b + 2] + 1;
    for (let y = box[b + 1]; y <= box[b + 3]; y++) {
      const row = y * columns;
      cursor[row + left]++;
      cursor[row + end]--;
    }
  }
  const headerRows = headers.length / indicesPerRow;
  this.headerRow =
    this.parameterRows + (this.hasRectangles ? this.axisRows + 32 : 0);
  this.indexRow = this.headerRow + headerRows;
  const availableRows = ContextLimits.maximumTextureSize - this.indexRow;
  const availableIndices = availableRows * indicesPerRow;
  let total = 0;
  let maximum = 0;
  let references = 0;
  let coverage = 0;
  for (let i = 0; i < columns * rows; i++) {
    coverage += cursor[i];
    let length = coverage;
    // A complete tile walks the view table directly. Use that representation
    // for any list which cannot fit in the remaining device texture height.
    if (length !== count && total + length > availableIndices) {
      length = count;
    }
    headers[i * 4] = length === count ? 0 : total;
    headers[i * 4 + 1] = length;
    cursor[i] = total;
    if (length !== count) {
      total += length;
    }
    references += length;
    maximum = Math.max(maximum, length);
  }
  const indexRows = Math.ceil(total / indicesPerRow);
  if (
    indexRows &&
    (!this._indices || this._indices.length < indexRows * indicesPerRow)
  ) {
    this._indices = new Uint32Array(
      indicesPerRow *
        Math.min(availableRows, 2 ** Math.ceil(Math.log2(indexRows))),
    );
  }
  const capacityRows =
    this.indexRow +
    Math.min(availableRows, (this._indices?.length ?? 0) / indicesPerRow);
  if (!this.texture || this.texture.height < capacityRows) {
    this.texture?.destroy();
    this.texture = texture(context, capacityRows);
  }
  if (total > 0) {
    // Ascending descriptor order preserves accumulation order relative to the
    // global-list reference, including all lights in a fully overlapping tile.
    for (let i = 0; i < count; i++) {
      const b = i * 4;
      for (let y = box[b + 1]; y <= box[b + 3]; y++) {
        for (let x = box[b]; x <= box[b + 2]; x++) {
          const tile = y * columns + x;
          if (headers[tile * 4 + 1] !== count) {
            this._indices[cursor[tile]++] = i;
          }
        }
      }
    }
  }
  upload(this.texture, headers, this.headerRow, headerRows);
  if (total > 0) {
    upload(this.texture, this._indices, this.indexRow, indexRows);
  }
  this.referenceCount = references;
  this.maximumTileCount = maximum;
  this.byteLength = this.texture.width * this.texture.height * 16;
};

SceneGISLightTiles.prototype.update = function (entries, width, height) {
  const count = entries.length;
  const layoutChanged = this.hasRectangles !== this._hadRectangles;
  let gridChanged =
    layoutChanged ||
    count !== this._count ||
    width !== this._width ||
    height !== this._height;
  const bounds = this._bounds;
  for (let i = 0; i < count; ++i) {
    const entry = entries[i];
    const k = i * 4;
    if (
      bounds[k] !== entry.left ||
      bounds[k + 1] !== entry.bottom ||
      bounds[k + 2] !== entry.right ||
      bounds[k + 3] !== entry.top
    ) {
      gridChanged = true;
      bounds[k] = entry.left;
      bounds[k + 1] = entry.bottom;
      bounds[k + 2] = entry.right;
      bounds[k + 3] = entry.top;
    }
  }
  const previousTexture = this.texture;
  if (gridChanged) {
    this._updateGrid(count, width, height);
  }
  const replaced = this.texture !== previousTexture;
  uploadChanged(
    this.texture,
    this._baseBits,
    this._uploadedBase,
    count * 16,
    0,
    replaced,
  );
  if (this.hasRectangles) {
    uploadChanged(
      this.texture,
      this._axisBits,
      this._uploadedAxes,
      count * 8,
      this.parameterRows,
      replaced || layoutChanged,
    );
    if (this._ltcTexture !== this.texture) {
      if (!this._ltc) {
        const data = createLtcData();
        this._ltc = new Uint32Array(data.buffer);
      }
      upload(this.texture, this._ltc, this.parameterRows + this.axisRows, 32);
      this._ltcTexture = this.texture;
    }
  } else {
    // Headers/indices may occupy the LUT region while no rectangles are active.
    this._ltcTexture = undefined;
  }
  if (gridChanged) {
    this._count = count;
    this._width = width;
    this._height = height;
    this._hadRectangles = this.hasRectangles;
  }
};

SceneGISLightTiles.prototype.isDestroyed = function () {
  return false;
};

SceneGISLightTiles.prototype.destroy = function () {
  this.texture?.destroy();
  return destroyObject(this);
};

export default SceneGISLightTiles;
