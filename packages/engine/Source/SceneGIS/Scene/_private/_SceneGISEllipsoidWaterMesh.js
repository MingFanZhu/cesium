import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Geometry from "../../../Core/Geometry.js";
import Heap from "../../../Core/Heap.js";
import GeometryAttribute from "../../../Core/GeometryAttribute.js";
import Matrix4 from "../../../Core/Matrix4.js";
import Occluder from "../../../Core/Occluder.js";
import Transforms from "../../../Core/Transforms.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Pass from "../../../Renderer/Pass.js";
import VertexArray from "../../../Renderer/VertexArray.js";
import WaterMesh, {
  bounds,
  rectangle,
  segments,
} from "./_SceneGISWaterMesh.js";

import WaterChart, { triangles } from "./_SceneGISWaterChart.js";

const cells = 16;
const cellPixels = 8;
const cacheLimit = 16 * 1024 * 1024;
const normalScratch = new Cartesian3();
const pointScratch = new Cartesian3();
const eastScratch = new Cartesian3();
const localScratch = new Cartesian3();
const pixelScratch = new Cartesian2();

function makeNode(mesh, x, y, size, polygons, shores, parent, quadrant) {
  let min = Infinity,
    max = -Infinity;
  for (const polygon of polygons) {
    for (const vertex of polygon) {
      min = Math.min(min, vertex[2]);
      max = Math.max(max, vertex[2]);
    }
  }
  const center = mesh.position(
    x + size * 0.5,
    y + size * 0.5,
    (min + max) * 0.5,
    new Cartesian3(),
  );
  const stretch = mesh.ellipsoid
    ? (mesh.ellipsoid.maximumRadius / mesh.radius) ** 2 +
      Math.max(Math.abs(min), Math.abs(max)) / mesh.radius
    : 1;
  const sphere = new BoundingSphere(
    center,
    size * Math.SQRT1_2 * stretch + (max - min) * 0.5,
  );
  const node = {
    x,
    y,
    size,
    polygons,
    shores,
    parent,
    path: parent ? parent.path + quadrant : "",
    // Work in integer multiples of the finest spacing, even for fractional meters.
    column: parent ? parent.column + (quadrant % 2) * (size / mesh.spacing) : 0,
    row: parent
      ? parent.row + Math.floor(quadrant / 2) * (size / mesh.spacing)
      : 0,
    span: size / mesh.spacing,
    bounds: sphere,
    drawBounds: BoundingSphere.clone(sphere),
    minHeight: min,
    maxHeight: max,
    cache: [],
    children: undefined,
    lastUsed: 0,
  };
  mesh.nodes.add(node);
  return node;
}

function split(mesh, node) {
  if (node.children) {
    return node.children;
  }
  const size = node.size * 0.5;
  node.children = [];
  for (let j = 0; j < 4; ++j) {
    const x = node.x + (j % 2) * size,
      y = node.y + Math.floor(j / 2) * size;
    const polygons = [];
    for (const p of node.polygons) {
      const clipped = rectangle(p, x, y, size);
      if (clipped.length >= 3) {
        const b = bounds(clipped);
        if (b[2] > b[0] && b[3] > b[1]) {
          polygons.push(clipped);
        }
      }
    }
    if (!polygons.length) {
      continue;
    }
    const shores = node.shores.filter(
      ([a, b]) =>
        Math.max(a.x, b.x) >= x - 4 &&
        Math.min(a.x, b.x) <= x + size + 4 &&
        Math.max(a.y, b.y) >= y - 4 &&
        Math.min(a.y, b.y) <= y + size + 4,
    );
    node.children.push(makeNode(mesh, x, y, size, polygons, shores, node, j));
  }
  return node.children;
}

/**
 * Regional, polygon-clipped water quadtree and its owned mesh cache.
 * Prepared river domains supply a planar or ellipsoid coordinate chart.
 * @private
 */
function SceneGISEllipsoidWaterMesh(
  hierarchy,
  ellipsoid,
  height,
  perPositionHeight,
  spacing,
  domain,
) {
  this.ellipsoid = ellipsoid;
  this.radius = ellipsoid?.minimumRadius ?? 0;
  this.river = domain?.river ?? false;
  this.spacing = spacing;
  this.nodes = new Set();
  this.selected = [];
  this.grids = new Map();
  this.statistics = {
    visitedTiles: 0,
    selectedTiles: 0,
    budgetLimited: false,
    cachedTiles: 1,
    geometryBytes: 0,
    inactiveGeometryBytes: 0,
    triangles: 0,
    geometryBuilds: 0,
  };
  if (!domain && (!hierarchy?.positions || hierarchy.positions.length < 3)) {
    throw new DeveloperError(
      "polygonHierarchy requires at least three positions.",
    );
  }
  this.chart = domain?.chart ?? new WaterChart(hierarchy.positions, ellipsoid);
  this.east = this.chart.east;
  this.hierarchy = domain
    ? undefined
    : this.chart.projectHierarchy(hierarchy, perPositionHeight, height);
  const polygons = domain?.polygons ?? triangles(this.hierarchy);
  if (!polygons.length) {
    throw new DeveloperError("The water polygon must have nonzero area.");
  }
  const b = bounds(polygons.flat());
  const minimumSize = cells * spacing;
  const size =
    minimumSize *
    2 **
      Math.max(
        0,
        Math.ceil(Math.log2(Math.max(b[2] - b[0], b[3] - b[1]) / minimumSize)),
      );
  // Grid origin is fixed for this surface, independent of the camera and selected level.
  this.root = makeNode(
    this,
    b[0],
    b[1],
    size,
    polygons,
    domain?.shores ?? segments(this.hierarchy),
  );
  this.occluder = ellipsoid
    ? new Occluder(
        new BoundingSphere(Cartesian3.ZERO, this.radius),
        Cartesian3.UNIT_X,
      )
    : undefined;
}

SceneGISEllipsoidWaterMesh.prototype.position = function (
  x,
  y,
  height,
  result,
) {
  return this.chart.position(x, y, height, result);
};

function nodePriority(mesh, node, frame, displacement, error) {
  BoundingSphere.clone(node.bounds, node.drawBounds);
  node.drawBounds.radius += displacement;
  if (
    frame.cullingVolume.computeVisibility(node.drawBounds) === -1 ||
    (mesh.occluder && !mesh.occluder.isBoundingSphereVisible(node.drawBounds))
  ) {
    return 0;
  }
  const distance = Math.max(
    0.1,
    Cartesian3.distance(frame.camera.positionWC, node.bounds.center) -
      node.drawBounds.radius,
  );
  const pixels = frame.camera.frustum.getPixelDimensions(
    frame.context.drawingBufferWidth,
    frame.context.drawingBufferHeight,
    distance,
    1, // Match the drawing-buffer pixel footprint used by the vertex shader.
    pixelScratch,
  );
  const pixelSize = Math.max(1e-9, Math.min(pixels.x, pixels.y));
  const step = node.size / cells;
  const curvature = mesh.radius > 0 ? (step * step) / (4 * mesh.radius) : 0;
  return step <= mesh.spacing
    ? 1
    : Math.max(
        step / Math.max(mesh.spacing, pixelSize * cellPixels),
        curvature / (pixelSize * error),
      );
}

SceneGISEllipsoidWaterMesh.prototype.select = function (
  frame,
  displacement,
  error,
  tileLimit,
) {
  if (this.ellipsoid) {
    const occluderRadius = Math.max(
      1,
      this.radius + Math.min(0, this.root.minHeight) - displacement,
    );
    if (this._occluderRadius !== occluderRadius) {
      this.occluder = new Occluder(
        new BoundingSphere(Cartesian3.ZERO, occluderRadius),
        frame.camera.positionWC,
      );
      this._occluderRadius = occluderRadius;
    }
    this.occluder.cameraPosition = frame.camera.positionWC;
  }
  // The path breaks ties in the original depth-first leaf order.
  const queue = new Heap({
    comparator: (a, b) => b.priority - a.priority || (a.path < b.path ? -1 : 1),
  });
  let visited = 0,
    leaves = 1;
  const consider = (node) => {
    ++visited;
    node.refined = false;
    node.priority = nodePriority(this, node, frame, displacement, error);
    if (node.priority > 1) {
      queue.insert(node);
    }
  };
  consider(this.root);
  while (queue.length && leaves + 3 <= tileLimit) {
    const node = queue.pop();
    node.refined = true;
    const children = split(this, node);
    leaves += children.length - 1;
    for (const child of children) {
      consider(child);
    }
  }
  const selected = [];
  function collect(node) {
    if (node.priority === 0) {
      return;
    }
    node.lastUsed = frame.frameNumber;
    if (node.refined) {
      for (const child of node.children) {
        collect(child);
      }
    } else {
      selected.push(node);
    }
  }
  collect(this.root);
  if (
    selected.length !== this.selected.length ||
    selected.some((node, i) => node !== this.selected[i])
  ) {
    this.selected = selected;
    for (const node of selected) {
      node.edgeCoordinates = [[], [], [], []];
    }
    stitch(selected, "column", "row", 0, this.spacing);
    stitch(selected, "row", "column", 2, this.spacing);
    for (const node of selected) {
      node.key = node.edgeCoordinates.map((edge) => edge.join(",")).join(";");
    }
  }
  this.statistics.visitedTiles = visited;
  this.statistics.selectedTiles = selected.length;
  this.statistics.budgetLimited = queue.length > 0;
  return this.selected;
};

// Merge opposite sides in grid order. Only a coarse side needs extra vertices.
// A same-level neighbor entering or leaving the frustum never changes topology.
function stitch(nodes, axis, along, side, spacing) {
  const lower = nodes
    .slice()
    .sort((a, b) => a[axis] - b[axis] || a[along] - b[along]);
  const upper = nodes
    .slice()
    .sort(
      (a, b) => a[axis] + a.span - (b[axis] + b.span) || a[along] - b[along],
    );
  let i = 0,
    j = 0;
  while (i < lower.length && j < upper.length) {
    const a = lower[i],
      b = upper[j];
    const delta = a[axis] - (b[axis] + b.span);
    const endA = a[along] + a.span,
      endB = b[along] + b.span;
    if (delta === 0 && a.span !== b.span) {
      const edge =
        a.span > b.span ? a.edgeCoordinates[side] : b.edgeCoordinates[side + 1];
      const fine = Math.min(a.span, b.span) / cells;
      const coarse = Math.max(a.span, b.span) / cells;
      const end = Math.min(endA, endB);
      for (let p = Math.max(a[along], b[along]); p <= end; p += fine) {
        if (p % coarse !== 0 && p * spacing !== edge[edge.length - 1]) {
          edge.push(p * spacing);
        }
      }
    }
    if (delta < 0 || (delta === 0 && endA <= endB)) {
      ++i;
    }
    if (delta > 0 || (delta === 0 && endB <= endA)) {
      ++j;
    }
  }
}

// Full, constant-height interior tiles share the clipper's original triangulation.
// Preserve the polygon's starting corner because it determines cell diagonals.
function regularGrid(mesh, node) {
  if (
    mesh.river ||
    node.shores.length ||
    node.minHeight !== node.maxHeight ||
    node.polygons.length !== 1 ||
    node.polygons[0].length !== 4 ||
    node.key !== ";;;"
  ) {
    return;
  }
  const polygon = node.polygons[0];
  let corners = 0;
  for (const [x, y] of polygon) {
    const right = x === node.x + node.size;
    const top = y === node.y + node.size;
    if ((!right && x !== node.x) || (!top && y !== node.y)) {
      return;
    }
    corners |= 1 << (Number(right) + 2 * Number(top));
  }
  if (corners !== 15) {
    return;
  }
  const key =
    Number(polygon[0][0] !== node.x) + 2 * Number(polygon[0][1] !== node.y);
  let grid = mesh.grids.get(key);
  if (!grid) {
    grid = WaterMesh.prototype.createGeometry.call(
      { spacing: 1, size: cells, doublePrecision: true },
      {
        x: 0,
        y: 0,
        shores: [],
        bounds: node.bounds,
        polygons: [
          polygon.map(([x, y]) => [
            x === node.x ? 0 : cells,
            y === node.y ? 0 : cells,
          ]),
        ],
      },
      0,
    );
    mesh.grids.set(key, grid);
  }
  return grid;
}

function clippedGrid(mesh, node) {
  const ox = mesh.root.x,
    oy = mesh.root.y;
  const tile = {
    x: node.x - ox,
    y: node.y - oy,
    bounds: node.bounds,
    edgeCoordinates: node.edgeCoordinates,
    polygons: node.polygons.map((p) =>
      p.map((v) => [v[0] - ox, v[1] - oy, ...v.slice(2)]),
    ),
    shores: node.shores.map(([a, b]) => [
      new Cartesian3(a.x - ox, a.y - oy),
      new Cartesian3(b.x - ox, b.y - oy),
    ]),
  };
  return WaterMesh.prototype.createGeometry.call(
    {
      spacing: node.size / cells,
      size: node.size,
      doublePrecision: true,
      river: mesh.river,
    },
    tile,
    0,
  );
}

SceneGISEllipsoidWaterMesh.prototype.createGeometry = function (node) {
  const grid = regularGrid(this, node);
  const geometry = grid
    ? new Geometry({
        attributes: { ...grid.attributes },
        indices: grid.indices,
      })
    : clippedGrid(this, node);
  const scale = grid ? node.size / cells : 1;
  const ox = grid ? node.x : this.root.x,
    oy = grid ? node.y : this.root.y;
  const source = geometry.attributes.position.values,
    count = source.length / 3;
  const positions = new Float32Array(source.length),
    normals = new Float32Array(source.length),
    tangents = new Float32Array(source.length);
  const wavePositions = new Float32Array(count * 2);
  node.origin ??= this.position(
    node.x,
    node.y,
    (node.minHeight + node.maxHeight) * 0.5,
    new Cartesian3(),
  );
  node.modelMatrix ??= this.ellipsoid
    ? Transforms.eastNorthUpToFixedFrame(node.origin, this.ellipsoid)
    : Matrix4.fromTranslation(node.origin);
  node.inverse ??= Matrix4.inverseTransformation(
    node.modelMatrix,
    new Matrix4(),
  );
  for (let i = 0; i < count; ++i) {
    const x = source[i * 3] * scale + ox,
      y = source[i * 3 + 1] * scale + oy;
    this.position(
      x,
      y,
      grid ? node.minHeight : source[i * 3 + 2],
      pointScratch,
    );
    Matrix4.multiplyByPoint(node.inverse, pointScratch, localScratch);
    Cartesian3.pack(localScratch, positions, i * 3);
    const n = this.chart.normal(x, y, normalScratch);
    Matrix4.multiplyByPointAsVector(node.inverse, n, localScratch);
    Cartesian3.pack(localScratch, normals, i * 3);
    Cartesian3.multiplyByScalar(n, Cartesian3.dot(this.east, n), eastScratch);
    Cartesian3.normalize(
      Cartesian3.subtract(this.east, eastScratch, eastScratch),
      eastScratch,
    );
    Matrix4.multiplyByPointAsVector(node.inverse, eastScratch, localScratch);
    Cartesian3.pack(localScratch, tangents, i * 3);
    wavePositions[i * 2] = x - node.x;
    wavePositions[i * 2 + 1] = y - node.y;
    geometry.attributes.waveData.values[i * 2 + 1] = this.spacing;
  }
  function attribute(values, components) {
    return new GeometryAttribute({
      componentDatatype: ComponentDatatype.FLOAT,
      componentsPerAttribute: components,
      values,
    });
  }
  geometry.attributes.position = attribute(positions, 3);
  geometry.attributes.waterNormal = attribute(normals, 3);
  geometry.attributes.waterEast = attribute(tangents, 3);
  geometry.attributes.wavePosition = attribute(wavePositions, 2);
  geometry.boundingSphere = BoundingSphere.fromVertices(positions);
  return geometry;
};

const attributeLocations = {
  position: 0,
  waveData: 1,
  waterNormal: 2,
  waterEast: 3,
  wavePosition: 4,
  riverData: 5,
  riverFlow: 6,
};
SceneGISEllipsoidWaterMesh.attributeLocations = attributeLocations;

// Camera objects, frusta and planes are mutated in place. Snapshot their values.
function sameView(view, frame, displacement, surface) {
  const planes = frame.cullingVolume.planes;
  const { drawingBufferWidth: width, drawingBufferHeight: height } =
    frame.context;
  const pixel = frame.camera.frustum.getPixelDimensions(
    width,
    height,
    1,
    1,
    pixelScratch,
  );
  return (
    view &&
    view.program === surface._command.shaderProgram &&
    view.displacement === displacement &&
    view.error === surface.maximumScreenSpaceError &&
    view.limit === surface.maximumTileCount &&
    view.width === width &&
    view.height === height &&
    Cartesian2.equals(pixel, view.pixel) &&
    Cartesian3.equals(frame.camera.positionWC, view.camera) &&
    view.planes.length === planes.length &&
    planes.every((p, i) => Cartesian4.equals(p, view.planes[i]))
  );
}

function saveView(mesh, frame, displacement, surface) {
  const view = (mesh.view ??= { planes: [] });
  view.program = surface._command.shaderProgram;
  view.displacement = displacement;
  view.error = surface.maximumScreenSpaceError;
  view.limit = surface.maximumTileCount;
  view.width = frame.context.drawingBufferWidth;
  view.height = frame.context.drawingBufferHeight;
  view.pixel = frame.camera.frustum.getPixelDimensions(
    view.width,
    view.height,
    1,
    1,
    view.pixel ?? new Cartesian2(),
  );
  view.camera = Cartesian3.clone(frame.camera.positionWC, view.camera);
  const planes = frame.cullingVolume.planes;
  view.planes.length = planes.length;
  for (let i = 0; i < planes.length; ++i) {
    view.planes[i] = Cartesian4.clone(planes[i], view.planes[i]);
  }
}

SceneGISEllipsoidWaterMesh.prototype.update = function (surface, frame) {
  if (!frame.passes.render) {
    frame.commandList.push(...(surface._commands ?? []));
    return;
  }
  const displacement =
    (surface.windWaves?._maximumDisplacement ?? 0) +
    (surface._river?.currentRippleAmplitude ?? 0);
  if (sameView(this.view, frame, displacement, surface)) {
    this.statistics.geometryBuilds = 0;
    this.statistics.visitedTiles = 0;
    frame.commandList.push(...surface._commands);
    return;
  }
  if (this.view) {
    this.view.program = undefined;
  }
  const selected = this.select(
    frame,
    displacement,
    surface.maximumScreenSpaceError,
    surface.maximumTileCount,
  );
  surface._commands ??= [];
  surface._commands.length = 0;
  let triangles = 0,
    builds = 0;
  const base = surface._command;
  for (const node of selected) {
    const key = node.key;
    let entry = node.cache.find((e) => e.key === key);
    if (!entry) {
      const geometry = this.createGeometry(node);
      entry = {
        key,
        vertexArray: VertexArray.fromGeometry({
          context: frame.context,
          geometry,
          attributeLocations,
          bufferUsage: BufferUsage.STATIC_DRAW,
        }),
        triangles: geometry.indices.length / 3,
        bytes:
          geometry.indices.byteLength +
          Object.values(geometry.attributes).reduce(
            (sum, a) => sum + a.values.byteLength,
            0,
          ),
      };
      node.cache.push(entry);
      ++builds;
    }
    entry.lastUsed = frame.frameNumber;
    node.offset ??= new Cartesian2();
    const period = (surface.windWaves?.patchLength ?? 256) * 4;
    node.offset.x = ((node.x % period) + period) % period;
    node.offset.y = ((node.y % period) + period) % period;
    node.foamOffset ??= new Cartesian2();
    node.foamOffset.x = node.x - node.offset.x;
    node.foamOffset.y = node.y - node.offset.y;
    node.riverOffset ??= new Cartesian2(node.x, node.y);
    node.command ??= new DrawCommand({
      owner: surface,
      pass: Pass.OPAQUE,
      pickId: "u_pickColor",
    });
    const command = node.command;
    if (command.shaderProgram !== base.shaderProgram) {
      command.uniformMap = {
        ...base.uniformMap,
        u_waterOffset: () => node.offset,
        u_waterFoamOffset: () => node.foamOffset,
        u_riverOffset: () => node.riverOffset,
      };
    }
    command.vertexArray = entry.vertexArray;
    command.modelMatrix = node.modelMatrix;
    command.boundingVolume = node.drawBounds;
    command.shaderProgram = base.shaderProgram;
    command.renderState = base.renderState;
    surface._commands.push(command);
    frame.commandList.push(command);
    triangles += entry.triangles;
  }
  this.trim(frame.frameNumber, surface.maximumTileCount);
  this.statistics.triangles = triangles;
  this.statistics.geometryBuilds = builds;
  saveView(this, frame, displacement, surface);
};

function disposeNode(mesh, node) {
  for (const child of node.children ?? []) {
    disposeNode(mesh, child);
  }
  for (const entry of node.cache) {
    entry.vertexArray.destroy();
  }
  mesh.nodes.delete(node);
  node.children = undefined;
  node.cache.length = 0;
}

SceneGISEllipsoidWaterMesh.prototype.trim = function (frameNumber, tileLimit) {
  let inactiveBytes = 0,
    activeBytes = 0;
  const inactive = [];
  for (const node of this.nodes) {
    for (const entry of node.cache) {
      if (entry.lastUsed === frameNumber) {
        activeBytes += entry.bytes;
      } else {
        inactiveBytes += entry.bytes;
        inactive.push({ node, entry });
      }
    }
  }
  inactive.sort((a, b) => a.entry.lastUsed - b.entry.lastUsed);
  for (const { node, entry } of inactive) {
    if (inactiveBytes <= cacheLimit && node.cache.length <= 2) {
      continue;
    }
    node.cache.splice(node.cache.indexOf(entry), 1);
    entry.vertexArray.destroy();
    inactiveBytes -= entry.bytes;
  }
  // Retain the current traversal and bound old CPU branches after touring the region.
  if (this.nodes.size > tileLimit * 8) {
    const candidates = [...this.nodes].filter(
      (n) => n.children && n.lastUsed !== frameNumber,
    );
    candidates.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const node of candidates) {
      if (this.nodes.size <= tileLimit * 8) {
        break;
      }
      // Keep the parent coverage and release a complete inactive child set.
      for (const child of node.children ?? []) {
        disposeNode(this, child);
      }
      node.children = undefined;
    }
    inactiveBytes = 0;
    for (const node of this.nodes) {
      for (const entry of node.cache) {
        if (entry.lastUsed !== frameNumber) {
          inactiveBytes += entry.bytes;
        }
      }
    }
  }
  this.statistics.cachedTiles = this.nodes.size;
  this.statistics.geometryBytes = activeBytes + inactiveBytes;
  this.statistics.inactiveGeometryBytes = inactiveBytes;
};

SceneGISEllipsoidWaterMesh.prototype.destroy = function () {
  this.grids.clear();
  this.selected.length = 0;
  disposeNode(this, this.root);
};
export default SceneGISEllipsoidWaterMesh;
