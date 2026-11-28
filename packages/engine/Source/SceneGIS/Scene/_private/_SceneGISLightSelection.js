import Cartesian3 from "../../../Core/Cartesian3.js";
import Matrix4 from "../../../Core/Matrix4.js";
import { tileSize } from "./_SceneGISLightTiles.js";

function smooth(t) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}

function weaker(a, b) {
  return a.score < b.score || (a.score === b.score && a.order > b.order);
}

// Only oversubscribed views need a heap. The weakest admitted light is the root.
function siftDown(entries, index) {
  const value = entries[index];
  let child = index * 2 + 1;
  while (child < entries.length) {
    if (
      child + 1 < entries.length &&
      weaker(entries[child + 1], entries[child])
    ) {
      ++child;
    }
    if (!weaker(entries[child], value)) {
      break;
    }
    entries[index] = entries[child];
    index = child;
    child = index * 2 + 1;
  }
  entries[index] = value;
}

function byOrder(a, b) {
  return a.order - b.order;
}

function tileIndex(bound, count) {
  return Math.max(
    0,
    Math.min(count - 1, Math.floor((bound * 0.5 + 0.5) * count)),
  );
}

function project(view, p, rx, ry, rz, box) {
  const back = Math.max(-view._far, p.z - rz);
  const front = Math.min(-view._near, p.z + rz);
  if (back > front) {
    return -1;
  }
  // Cesium perspective, off-center and orthographic frusta have independent
  // X/Y scales and offsets. The extrema of each clipped box occur at its ends.
  const m = view._projection;
  const wb = 1 / (back * m[11] + m[15]);
  const wf = 1 / (front * m[11] + m[15]);
  const bx = back * m[8] + m[12],
    fx = front * m[8] + m[12];
  const by = back * m[9] + m[13],
    fy = front * m[9] + m[13];
  const x0 = (p.x - rx) * m[0],
    x1 = (p.x + rx) * m[0];
  const y0 = (p.y - ry) * m[5],
    y1 = (p.y + ry) * m[5];
  const left = Math.min((x0 + bx) * wb, (x0 + fx) * wf);
  const right = Math.max((x1 + bx) * wb, (x1 + fx) * wf);
  const bottom = Math.min((y0 + by) * wb, (y0 + fy) * wf);
  const top = Math.max((y1 + by) * wb, (y1 + fy) * wf);
  const w = view._width,
    h = view._height;
  // Pad only coverage for the subpixel TAA jitter, never the LOD estimate.
  if (
    right < -1 - 2 / w ||
    top < -1 - 2 / h ||
    left > 1 + 2 / w ||
    bottom > 1 + 2 / h
  ) {
    return -1;
  }
  const px = Math.max(0, Math.min(1, right) - Math.max(-1, left)) * w * 0.5;
  const py = Math.max(0, Math.min(1, top) - Math.max(-1, bottom)) * h * 0.5;
  box.left = tileIndex(left - 2 / w, view._columns);
  box.right = tileIndex(right + 2 / w, view._columns);
  box.bottom = tileIndex(bottom - 2 / h, view._rows);
  box.top = tileIndex(top + 2 / h, view._rows);
  return px * py;
}

/** @private */
class SceneGISLightSelection {
  constructor() {
    this.entries = [];
    this._pool = [];
    this.mainWeights = new Map();
    this.emitterCandidates = [];
    this._box = {};
    this._position = new Cartesian3();
    this._axis = new Cartesian3();
  }

  begin(collection, camera, width, height) {
    this.entries.length = 0;
    this.emitterCandidates.length = 0;
    this.candidates = 0;
    this._view = camera.viewMatrix;
    this._projection = camera.frustum.projectionMatrix;
    this._near = camera.frustum.near;
    this._far = camera.frustum.far;
    this._width = width;
    this._height = height;
    this._columns = Math.ceil(width / tileSize);
    this._rows = Math.ceil(height / tileSize);
    this._budget = collection.maximumLightsPerView;
    this._fallbackSize = collection.fallbackEmitterPixelSize;
    this._minimumSize = collection.minimumLightSize;
    this._distance = collection.maximumLightingDistance;
    this._main = camera === collection._scene.camera;
  }

  consider(source, shape, rectangle, spot) {
    const color = source.color;
    const luminance =
      color.red * 0.2126 + color.green * 0.7152 + color.blue * 0.0722;
    if (luminance === 0) {
      return;
    }
    const strip = shape !== source;
    const p = Matrix4.multiplyByPoint(
      this._view,
      shape.position,
      this._position,
    );
    if (
      this._main &&
      !strip &&
      source.emitterPixelSize === undefined &&
      this._fallbackSize > 0 &&
      this._centerVisible(p)
    ) {
      this.emitterCandidates.push(source);
    }
    if (!this._budget) {
      return;
    }
    const range = source.range;
    let rx = range;
    let ry = range;
    let rz = range;
    let dx = p.x,
      dy = p.y,
      dz = p.z;
    if (strip) {
      const axis = Matrix4.multiplyByPointAsVector(
        this._view,
        shape.right,
        this._axis,
      );
      const half = shape.width * 0.5;
      rx += half * Math.abs(axis.x);
      ry += half * Math.abs(axis.y);
      rz += half * Math.abs(axis.z);
      const nearest = Math.max(-half, Math.min(half, Cartesian3.dot(p, axis)));
      dx -= axis.x * nearest;
      dy -= axis.y * nearest;
      dz -= axis.z * nearest;
    }
    const box = this._box;
    const area = project(this, p, rx, ry, rz, box);
    if (area < 0) {
      return;
    }
    const minSize = this._minimumSize;
    let fade = minSize === 0 ? 1 : smooth(Math.sqrt(area) / minSize - 1);
    const distanceSquared = dx * dx + dy * dy + dz * dz;
    if (Number.isFinite(this._distance)) {
      const toInfluence = Math.max(0, Math.sqrt(distanceSquared) - range);
      fade *= smooth((this._distance - toInfluence) / (0.1 * this._distance));
    }
    if (fade === 0) {
      return;
    }
    const power =
      source.intensity *
      luminance *
      (rectangle ? shape.width * shape.height : 1);
    let score = (area * fade * power) / Math.max(1, distanceSquared);
    if (this._main && this.mainWeights.has(shape)) {
      score *= 1.1;
    }
    const entry = this._admit(score);
    if (!entry) {
      return;
    }
    entry.source = source;
    entry.shape = shape;
    entry.rectangle = rectangle;
    entry.spot = spot;
    entry.fade = fade;
    entry.x = p.x;
    entry.y = p.y;
    entry.z = p.z;
    entry.left = box.left;
    entry.right = box.right;
    entry.bottom = box.bottom;
    entry.top = box.top;
  }

  _centerVisible(p) {
    if (-p.z < this._near || -p.z > this._far) {
      return false;
    }
    const m = this._projection;
    const w = p.z * m[11] + m[15];
    const x = p.x * m[0] + p.z * m[8] + m[12];
    const y = p.y * m[5] + p.z * m[9] + m[13];
    return (
      Math.abs(x) <= w * (1 + this._fallbackSize / this._width) &&
      Math.abs(y) <= w * (1 + this._fallbackSize / this._height)
    );
  }

  _admit(score) {
    const order = this.candidates++;
    const entries = this.entries;
    let entry;
    if (entries.length < this._budget) {
      entry = this._pool[order] ?? (this._pool[order] = {});
      entries.push(entry);
    } else {
      if (order === this._budget) {
        for (let i = (entries.length >> 1) - 1; i >= 0; --i) {
          siftDown(entries, i);
        }
      }
      entry = entries[0];
      if (score <= entry.score) {
        return undefined;
      }
    }
    entry.order = order;
    entry.score = score;
    if (order >= this._budget) {
      siftDown(entries, 0);
    }
    return entry;
  }

  finish() {
    if (this.candidates > this.entries.length) {
      this.entries.sort(byOrder);
    }
    if (this._main) {
      this.mainWeights.clear();
      for (const entry of this.entries) {
        this.mainWeights.set(entry.shape, entry.fade);
      }
    }
    for (let i = this.entries.length; i < this._pool.length; ++i) {
      this._pool[i].source = this._pool[i].shape = undefined;
    }
  }
}

export default SceneGISLightSelection;
