import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import CoplanarPolygonGeometry from "../../../Core/CoplanarPolygonGeometry.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Matrix4 from "../../../Core/Matrix4.js";
import VertexFormat from "../../../Core/VertexFormat.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Pass from "../../../Renderer/Pass.js";
import RenderState from "../../../Renderer/RenderState.js";
import VertexArray from "../../../Renderer/VertexArray.js";
import WaterFrame from "./_SceneGISWaterFrame.js";
import WaterMesh from "./_SceneGISWaterMesh.js";
import Material from "./_SceneGISWaterMaterial.js";

const inverseScratch = new Matrix4();
const cameraScratch = new Cartesian3();
function updateTiles(surface, frameState) {
  const mesh = surface._mesh;
  const camera = Matrix4.multiplyByPoint(
    Matrix4.inverseTransformation(surface.modelMatrix, inverseScratch),
    frameState.camera.positionWC,
    cameraScratch,
  );
  surface._commands ??= [];
  surface._commands.length = 0;
  for (const tile of mesh.tiles) {
    tile.worldBounds = BoundingSphere.transform(
      tile.bounds,
      surface.modelMatrix,
      tile.worldBounds,
    );
    tile.worldBounds.radius += surface._windWaves._maximumDisplacement;
    if (frameState.cullingVolume.computeVisibility(tile.worldBounds) === -1) {
      continue;
    }
    const distance = Math.hypot(
      Math.max(tile.x - camera.x, 0, camera.x - tile.x - mesh.size),
      Math.max(tile.y - camera.y, 0, camera.y - tile.y - mesh.size),
      camera.z,
    );
    const level = Math.max(
      0,
      Math.min(6, Math.floor(Math.log2(Math.max(1, distance * mesh.lodScale)))),
    );
    let entry = tile.cache.find((e) => e.level === level);
    if (!entry) {
      const geometry = mesh.createGeometry(tile, level);
      entry = {
        level,
        vertexArray: VertexArray.fromGeometry({
          context: frameState.context,
          geometry,
          attributeLocations: { position: 0, waveData: 1 },
          bufferUsage: BufferUsage.STATIC_DRAW,
        }),
        triangles: geometry.indices.length / 3,
        bytes:
          geometry.attributes.position.values.byteLength +
          geometry.attributes.waveData.values.byteLength +
          geometry.indices.byteLength,
      };
      if (tile.cache.length === 2) {
        tile.cache.shift().vertexArray.destroy();
      }
      tile.cache.push(entry);
    }
    entry.lastUsed = frameState.frameNumber;
    tile.command ??= new DrawCommand({
      owner: surface,
      pass: Pass.OPAQUE,
      pickId: "u_pickColor",
    });
    const command = tile.command,
      base = surface._command;
    command.vertexArray = entry.vertexArray;
    command.shaderProgram = base.shaderProgram;
    command.uniformMap = base.uniformMap;
    command.renderState = base.renderState;
    command.modelMatrix = surface.modelMatrix;
    command.boundingVolume = tile.worldBounds;
    tile.level = level;
    tile.triangles = entry.triangles;
    surface._commands.push(command);
    frameState.commandList.push(command);
  }
  // Keep active geometry plus at most 16 MiB of inactive LODs, even after touring the lake.
  const inactive = [];
  let inactiveBytes = 0;
  for (const tile of mesh.tiles) {
    for (const entry of tile.cache) {
      if (entry.lastUsed !== frameState.frameNumber) {
        inactive.push({ tile, entry });
        inactiveBytes += entry.bytes;
      }
    }
  }
  if (inactiveBytes > 16 * 1024 * 1024) {
    inactive.sort((a, b) => a.entry.lastUsed - b.entry.lastUsed);
    for (const { tile, entry } of inactive) {
      if (inactiveBytes <= 16 * 1024 * 1024) {
        break;
      }
      tile.cache.splice(tile.cache.indexOf(entry), 1);
      entry.vertexArray.destroy();
      inactiveBytes -= entry.bytes;
    }
  }
}

function submitGridTile(surface, frame, node, entry) {
  const base = surface._command;
  if (!node.offset) {
    const period = surface.windWaves?.patchLength * 4;
    node.offset = surface.windWaves
      ? new Cartesian2(
          ((node.x % period) + period) % period,
          ((node.y % period) + period) % period,
        )
      : new Cartesian2(node.x, node.y);
    node.foamOffset = new Cartesian2(
      node.x - node.offset.x,
      node.y - node.offset.y,
    );
    node.riverOffset = new Cartesian2(node.x, node.y);
  }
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
}

function createResources(surface, frameState) {
  const context = frameState.context;
  const curved = surface._gridMesh;
  const geometry = curved
    ? undefined
    : CoplanarPolygonGeometry.createGeometry(
        new CoplanarPolygonGeometry({
          polygonHierarchy: surface._hierarchy,
          vertexFormat: VertexFormat.POSITION_ONLY,
        }),
      );
  if (!curved && !geometry) {
    throw new DeveloperError("The water polygon must have a nonzero area.");
  }
  surface._localBounds = curved ? curved.root.bounds : geometry.boundingSphere;
  if (surface._windWaves && !curved) {
    surface._mesh = new WaterMesh(
      geometry,
      surface._hierarchy,
      surface._meshSpacing,
    );
  }
  surface._pickId = context.createPickId({
    primitive: surface,
    id: surface.id,
  });
  const state = WaterFrame.get(frameState);
  surface._command = new DrawCommand({
    owner: surface,
    vertexArray:
      curved || surface._mesh
        ? undefined
        : VertexArray.fromGeometry({
            context,
            geometry,
            attributeLocations: { position: 0, waveData: 1 },
            bufferUsage: BufferUsage.STATIC_DRAW,
          }),
    renderState: RenderState.fromCache({
      depthTest: { enabled: true },
      depthMask: true,
    }),
    pass: Pass.OPAQUE,
    pickId: "u_pickColor",
    uniformMap: Material.uniforms(surface, state, context),
  });
  surface._context = context;
}

function prepare(surface, frameState, state) {
  if (!surface._command) {
    createResources(surface, frameState);
  }
  const command = surface._command;
  command.modelMatrix = surface.modelMatrix;
  command.boundingVolume = BoundingSphere.transform(
    surface._localBounds,
    surface.modelMatrix,
    command.boundingVolume,
  );
  surface._pickId.object.id = surface.id;
  if (frameState.passes.render) {
    Material.update(surface, frameState, state);
  }
}

function submit(surface, frameState) {
  const start = frameState.commandList.length;
  if (surface._gridMesh) {
    surface._gridMesh.update(surface, frameState, submitGridTile);
  } else if (surface._mesh) {
    updateTiles(surface, frameState);
  } else {
    frameState.commandList.push(surface._command);
  }
  return frameState.commandList.length !== start;
}

function destroy(surface) {
  surface._gridMesh?.destroy();
  if (surface._mesh) {
    for (const tile of surface._mesh.tiles) {
      for (const entry of tile.cache) {
        entry.vertexArray.destroy();
      }
    }
  }
  surface._command?.vertexArray?.destroy();
  surface._command?.shaderProgram?.destroy();
  surface._pickId?.destroy();
}

/** Owns draw resources for a single water primitive. @private */
const SceneGISWaterRenderer = { prepare, submit, destroy };
export default SceneGISWaterRenderer;
