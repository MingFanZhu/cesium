import Buffer from "../../../Renderer/Buffer.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import defined from "../../../Core/defined.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Pass from "../../../Renderer/Pass.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import PrimitiveType from "../../../Core/PrimitiveType.js";
import RenderState from "../../../Renderer/RenderState.js";
import ShaderProgram from "../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import ShadowMode from "../../../Scene/ShadowMode.js";
import BlendingState from "../../../Scene/BlendingState.js";
import Texture from "../../../Renderer/Texture.js";
import VertexArray from "../../../Renderer/VertexArray.js";
import SceneGISPlanarEnvironmentLighting from "./_SceneGISPlanarEnvironmentLighting.js";
import SceneGISPlanarSurfaceShader from "./_SceneGISPlanarSurfaceShader.js";

function createGeometry(surface, context) {
  if (defined(surface._vertexArray)) {
    return;
  }

  surface._context = context;
  const vertexBuffer = Buffer.createVertexBuffer({
    context,
    typedArray: surface._unitQuad,
    usage: BufferUsage.STATIC_DRAW,
  });
  ++surface._debug.createdBuffers;
  surface._vertexArray = new VertexArray({
    context,
    attributes: [
      {
        index: 0,
        vertexBuffer,
        componentDatatype: ComponentDatatype.FLOAT,
        componentsPerAttribute: 3,
      },
    ],
  });
  ++surface._debug.createdVertexArrays;
  surface._renderState = RenderState.fromCache({
    cull: { enabled: false },
    depthTest: { enabled: true },
    depthMask: true,
  });
  surface._translucentRenderState = RenderState.fromCache({
    cull: { enabled: false },
    depthTest: { enabled: true },
    depthMask: false,
    blending: BlendingState.ALPHA_BLEND,
  });
}

function ensureResources(surface, context, layerCount) {
  createGeometry(surface, context);
  if (layerCount > 0 && !defined(surface._transparentTexture)) {
    surface._transparentTexture = new Texture({
      context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      source: { arrayBufferView: new Uint8Array([0, 0, 0, 0]) },
    });
    ++surface._debug.createdTextures;
  }
}

function cacheShader(surface, key, shader, materialSource, imageryLayout) {
  surface._shaderPrograms.set(key, shader);
  if (defined(materialSource)) {
    surface._materialShaderSources.set(key, materialSource);
  }
  if (imageryLayout) {
    (surface._groupedShaderLayouts ??= new Map()).set(key, imageryLayout.key);
  }
  ++surface._debug.createdShaders;
}

function getShaderProgram(
  surface,
  context,
  layerCount,
  enableLighting,
  normalMode,
  materialSource,
  advancedLighting,
  imageryLayout,
) {
  const translucent = surface._opacity < 1.0;
  const key = getShaderKey(
    layerCount,
    enableLighting,
    normalMode,
    materialSource,
    advancedLighting,
    translucent,
    surface._clippingEnabled,
    imageryLayout,
  );
  let shader = surface._shaderPrograms.get(key);
  if (!shader) {
    shader = createShaderProgram(
      context,
      layerCount,
      enableLighting,
      normalMode,
      materialSource,
      advancedLighting,
      translucent,
      surface._clippingEnabled,
      imageryLayout,
    );
    cacheShader(surface, key, shader, materialSource, imageryLayout);
  }
  return shader;
}

function getShaderKey(
  layerCount,
  enableLighting,
  normalMode,
  materialSource,
  advancedLighting,
  translucent = false,
  clipping = false,
  imageryLayout,
) {
  const imageryKey = imageryLayout ? `/imagery/${imageryLayout.key}` : "";
  const materialKey = defined(materialSource)
    ? `/material/${materialSource}`
    : "";
  return `${layerCount}/${enableLighting ? 1 : 0}/${normalMode}/${advancedLighting ? 1 : 0}${translucent ? "/translucent" : ""}${clipping ? "/clipping" : ""}${imageryKey}${materialKey}`;
}

function createShaderProgram(
  context,
  layerCount,
  enableLighting,
  normalMode,
  materialSource,
  advancedLighting,
  translucent,
  clipping = false,
  imageryLayout,
) {
  return ShaderProgram.fromCache({
    context,
    vertexShaderSource: SceneGISPlanarSurfaceShader.createVertexShader(
      enableLighting,
      normalMode,
      defined(materialSource),
      advancedLighting,
      clipping,
    ),
    fragmentShaderSource: new ShaderSource({
      defines: [
        "SCENEGIS_PLANAR_SURFACE",
        ...(clipping ? ["SCENEGIS_PLANAR_CLIPPING"] : []),
      ],
      sources: [
        SceneGISPlanarSurfaceShader.createFragmentShader(
          layerCount,
          enableLighting,
          normalMode,
          materialSource,
          advancedLighting,
          translucent,
          clipping,
          imageryLayout,
        ),
      ],
    }),
    attributeLocations:
      normalMode === "smooth" ? { position: 0, normal: 1 } : { position: 0 },
  });
}

function preflightMaterialShaders(
  surface,
  context,
  layerCount,
  enableLighting,
  materialSource,
  advancedLighting,
  translucent,
  clipping = false,
  imageryLayout,
) {
  if (!defined(materialSource)) {
    return;
  }
  const candidates = [];
  try {
    for (const normalMode of ["geometric", "smooth"]) {
      const key = getShaderKey(
        layerCount,
        enableLighting,
        normalMode,
        materialSource,
        advancedLighting,
        translucent,
        clipping,
        imageryLayout,
      );
      if (surface._shaderPrograms.has(key)) {
        continue;
      }
      const shader = createShaderProgram(
        context,
        layerCount,
        enableLighting,
        normalMode,
        materialSource,
        advancedLighting,
        translucent,
        clipping,
        imageryLayout,
      );
      candidates.push({ key, shader });
      shader._bind();
    }
  } catch (error) {
    for (const candidate of candidates) {
      candidate.shader.destroy();
    }
    throw error;
  }
  for (const candidate of candidates) {
    cacheShader(
      surface,
      candidate.key,
      candidate.shader,
      materialSource,
      imageryLayout,
    );
  }
}

function createUniformMap(
  surface,
  tile,
  layerCount,
  enableLighting,
  material,
  advancedLighting,
  imageryLayout,
) {
  const uniformMap = {
    u_surfaceOpacity: function () {
      return surface._opacity;
    },
    u_color: function () {
      return surface._baseColor;
    },
  };
  if (surface._clippingEnabled) {
    const clipping = surface._clipping;
    const offset = new Cartesian3();
    const scale = new Cartesian3();
    Object.assign(uniformMap, {
      u_clippingData: () => clipping.texture,
      u_clippingCounts: () => clipping.counts,
      u_clippingUnion: () => clipping.union,
      u_clippingInverse: () => clipping.inverse,
      u_clippingEdgeStyle: () => clipping.edgeStyle,
      u_clippingOffset: () =>
        Cartesian3.fromElements(
          tile.modelMatrix[12] - clipping.origin.x,
          tile.modelMatrix[13] - clipping.origin.y,
          tile.modelMatrix[14] - clipping.origin.z,
          offset,
        ),
      u_clippingScale: () =>
        Cartesian3.fromElements(
          tile.modelMatrix[0],
          tile.modelMatrix[5],
          tile.modelMatrix[10],
          scale,
        ),
    });
  }
  if (advancedLighting) {
    Object.assign(
      uniformMap,
      SceneGISPlanarEnvironmentLighting.createUniformMap(
        () => surface._environmentLighting,
      ),
    );
  } else if (enableLighting) {
    uniformMap.u_lambertDiffuseMultiplier = function () {
      return surface._lambertDiffuseMultiplier;
    };
  }
  if (layerCount > 0) {
    uniformMap.u_sceneGISImageryApplyGamma = function () {
      return tile._imageryApplyGamma;
    };
  }
  if (imageryLayout) {
    uniformMap.u_sceneGISImageryPage = () => tile._imageryPage.texture;
    uniformMap.u_sceneGISImageryPageSize = () => tile._imageryPage.size;
  }
  for (let i = 0; i < layerCount; ++i) {
    if ((imageryLayout?.arrayLayers[i] ?? -1) >= 0) {
      uniformMap[`u_sceneGISImagerySize${i}`] = () =>
        tile._imagerySlots[i].texture.dimensions;
    } else {
      uniformMap[`u_texture${i}`] = function () {
        return tile._imagerySlots[i].texture;
      };
    }
    uniformMap[`u_translationScale${i}`] = function () {
      return tile._imagerySlots[i].translationScale;
    };
    uniformMap[`u_coverage${i}`] = function () {
      return tile._imagerySlots[i].coverage;
    };
    uniformMap[`u_alpha${i}`] = function () {
      return tile._imagerySlots[i].style.alpha;
    };
    for (const name of [
      "splitDirection",
      "brightness",
      "contrast",
      "hue",
      "saturation",
      "gamma",
      "colorToAlphaThreshold",
    ]) {
      uniformMap[`u_${name}${i}`] = function () {
        return tile._imagerySlots[i].style[name];
      };
    }
    uniformMap[`u_colorToAlpha${i}`] = function () {
      return tile._imagerySlots[i].style.colorToAlpha;
    };
  }
  if (defined(material)) {
    Object.assign(uniformMap, material._uniforms);
  }
  return uniformMap;
}

function submit(
  surface,
  frameState,
  tiles,
  layerCount,
  enableLighting,
  material,
  advancedLighting,
  imageryLayout,
  observerStates,
) {
  const needsNormal = enableLighting || advancedLighting || defined(material);
  const materialSource = material?.shaderSource;
  const translucent = surface._opacity < 1.0;
  const castShadows = ShadowMode.castShadows(surface._shadows);
  const receiveShadows = ShadowMode.receiveShadows(surface._shadows);
  const pass = translucent ? Pass.TRANSLUCENT : Pass.GLOBE;
  const renderState = translucent
    ? surface._translucentRenderState
    : surface._renderState;
  // All inputs except the mesh normal mode are shared within one submission.
  // Never reuse a program selection across views, layout changes or frames.
  let flatProgram;
  let smoothProgram;
  for (const tile of tiles) {
    const terrainContent = tile.terrainEntry?.activeContent;
    const mesh = terrainContent?.mesh;
    const smooth = needsNormal && defined(mesh);
    const normalMode = smooth ? "smooth" : needsNormal ? "geometric" : "unlit";
    let shaderProgram = smooth ? smoothProgram : flatProgram;
    if (!defined(shaderProgram)) {
      shaderProgram = getShaderProgram(
        surface,
        surface._context,
        layerCount,
        enableLighting,
        normalMode,
        materialSource,
        advancedLighting,
        imageryLayout,
      );
      if (smooth) {
        smoothProgram = shaderProgram;
      } else {
        flatProgram = shaderProgram;
      }
    }
    surface._shaderProgram = shaderProgram;

    let state = tile;
    if (observerStates) {
      state = observerStates.get(tile);
      if (!state) {
        state = {};
        observerStates.set(tile, state);
      }
    }
    let command = state.command;
    const create = !defined(command);
    if (create) {
      command = state.command = new DrawCommand({
        boundingVolume: tile.commandBoundingVolume,
        modelMatrix: tile.modelMatrix,
        owner: surface,
      });
      ++surface._debug.createdCommands;
    }
    if (
      create ||
      command.shaderProgram !== shaderProgram ||
      state._materialCommand !== material ||
      state._materialCommandSource !== materialSource ||
      state._imageryCommandLayerCount !== layerCount ||
      state._lightingCommandEnabled !== enableLighting ||
      state._lightingCommandNormalMode !== normalMode
    ) {
      if (!create && command.shaderProgram !== shaderProgram) {
        // Dormant HDR variants must not keep uniforms from the old program.
        command.derivedCommands = {};
      }
      command.shaderProgram = shaderProgram;
      command.uniformMap = createUniformMap(
        surface,
        tile,
        layerCount,
        enableLighting,
        material,
        advancedLighting,
        imageryLayout,
      );
      state._imageryCommandLayerCount = layerCount;
      state._lightingCommandEnabled = enableLighting;
      state._lightingCommandNormalMode = normalMode;
      state._materialCommand = material;
      state._materialCommandSource = materialSource;
    }
    command.pass = pass;
    command.renderState = renderState;
    command.castShadows = castShadows;
    command.receiveShadows = receiveShadows;
    command.primitiveType = mesh
      ? PrimitiveType.TRIANGLES
      : PrimitiveType.TRIANGLE_STRIP;
    command.vertexArray = mesh
      ? terrainContent.vertexArray
      : surface._vertexArray;
    command.count = mesh
      ? observerStates
        ? mesh.surfaceIndexCount
        : mesh.indexCount
      : 4;
    frameState.commandList.push(command);
    if (!observerStates) {
      surface._renderCommands.push(command);
      ++surface._debug.submittedCommands;
    }
  }
}

function countMaterialSamplers(shaderSource) {
  const samplers = new Set();
  const sourceWithoutComments = shaderSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const declaration =
    /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?sampler(?:2D|Cube)\s+([A-Za-z_]\w*)/g;
  let match;
  while ((match = declaration.exec(sourceWithoutComments)) !== null) {
    samplers.add(match[1]);
  }
  return samplers.size;
}

function releaseStaleMaterialShaders(surface, materialSource) {
  for (const [key, source] of surface._materialShaderSources) {
    if (source === materialSource) {
      continue;
    }
    const shader = surface._shaderPrograms.get(key);
    if (defined(shader) && !shader.isDestroyed()) {
      shader.destroy();
      ++surface._debug.destroyedShaders;
    }
    const grouped = surface._groupedShaderLayouts?.delete(key);
    surface._quadtree.forEachTile((tile) => {
      if (tile.command?.shaderProgram === shader) {
        if (grouped) {
          tile.command = undefined;
        } else {
          tile._materialCommandSource = undefined;
        }
      }
    });
    surface._shaderPrograms.delete(key);
    surface._materialShaderSources.delete(key);
  }
}

function releaseStaleGroupedShaders(surface, imageryLayout) {
  const layouts = surface._groupedShaderLayouts;
  if (!layouts) {
    return;
  }
  let retired;
  for (const [key, layoutKey] of layouts) {
    if (layoutKey === imageryLayout?.key) {
      continue;
    }
    const shader = surface._shaderPrograms.get(key);
    shader.destroy();
    ++surface._debug.destroyedShaders;
    (retired ??= new Set()).add(shader);
    surface._shaderPrograms.delete(key);
    surface._materialShaderSources.delete(key);
    layouts.delete(key);
  }
  if (retired) {
    surface._quadtree.forEachTile((tile) => {
      if (retired.has(tile.command?.shaderProgram)) {
        tile.command = undefined;
      }
    });
    if (retired.has(surface._shaderProgram)) {
      surface._shaderProgram = undefined;
    }
  }
  if (layouts.size === 0) {
    surface._groupedShaderLayouts = undefined;
  }
}

function publishMaterial(surface, material) {
  surface._publishedMaterial = material;
  surface._publishedMaterialSource = material?.shaderSource;
  releaseStaleMaterialShaders(surface, surface._publishedMaterialSource);
}

function destroy(surface) {
  if (defined(surface._vertexArray) && !surface._vertexArray.isDestroyed()) {
    surface._vertexArray.destroy();
    ++surface._debug.destroyedVertexArrays;
    ++surface._debug.destroyedBuffers;
  }
  for (const shader of surface._shaderPrograms.values()) {
    if (!shader.isDestroyed()) {
      shader.destroy();
      ++surface._debug.destroyedShaders;
    }
  }
  if (
    defined(surface._transparentTexture) &&
    !surface._transparentTexture.isDestroyed()
  ) {
    surface._transparentTexture.destroy();
    ++surface._debug.destroyedTextures;
  }
  surface._vertexArray = undefined;
  surface._shaderProgram = undefined;
  surface._shaderPrograms.clear();
  surface._materialShaderSources.clear();
  surface._groupedShaderLayouts = undefined;
  surface._publishedMaterial = undefined;
  surface._publishedMaterialSource = undefined;
  surface._transparentTexture = undefined;
  surface._renderState = undefined;
  surface._translucentRenderState = undefined;
}

/** Builds planar surface draws and manages the shared GPU resources owned by the surface.
 * @private
 */
const SceneGISPlanarSurfaceCommands = {
  ensureResources,
  countMaterialSamplers,
  preflightMaterialShaders,
  releaseStaleGroupedShaders,
  publishMaterial,
  submit,
  destroy,
};
export default SceneGISPlanarSurfaceCommands;
