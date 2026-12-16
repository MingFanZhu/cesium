import Buffer from "../../../Renderer/Buffer.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import defined from "../../../Core/defined.js";
import DeveloperError from "../../../Core/DeveloperError.js";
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
import SceneGISPlanarImagery from "./_SceneGISPlanarImagery.js";
import PlanarImageryLayout from "./_SceneGISPlanarImageryLayout.js";
import PlanarImageryPages from "./_SceneGISPlanarImageryPages.js";
import SceneGISPlanarEnvironmentLighting from "./_SceneGISPlanarEnvironmentLighting.js";
import SceneGISPlanarQuadtree from "./_SceneGISPlanarQuadtree.js";
import SceneGISPlanarSurfaceShader from "./_SceneGISPlanarSurfaceShader.js";
import SceneGISPlanarTerrain from "./_SceneGISPlanarTerrain.js";
import SceneGISPlanarTerrainQuery from "./_SceneGISPlanarTerrainQuery.js";
import SceneGISPlanarClipping from "./_SceneGISPlanarClipping.js";

const unitQuad = new Float32Array([
  -0.5, -0.5, 0.0, 0.5, -0.5, 0.0, -0.5, 0.5, 0.0, 0.5, 0.5, 0.0,
]);
const scratchTileCoordinates = new Cartesian2();

/**
 * Owns planar tile selection and shared rendering resources.
 *
 * @alias SceneGISPlanarSurface
 * @constructor
 * @private
 *
 * @param {SceneGISPlanarTilingScheme} tilingScheme The canonical tiling scheme.
 */
function SceneGISPlanarSurface(tilingScheme, imageryLayers) {
  this._quadtree = new SceneGISPlanarQuadtree(tilingScheme);
  this._imageryLayers = imageryLayers;
  this._imagery = new SceneGISPlanarImagery(imageryLayers, (callback) =>
    this._quadtree.forEachTile(callback),
  );
  this._terrain = undefined;
  this._clipping = undefined;
  this._clippingEnabled = false;
  imageryLayers._changeListener = (type, layer, property) => {
    if (
      layer.show &&
      (type === "added" || (type === "changed" && property === "show"))
    ) {
      this._tilesLoaded = false;
    }
    if (
      type === "removed" ||
      (type === "changed" && property === "show" && !layer.show)
    ) {
      this._renderCommands.length = 0;
      releaseImageryPages(this);
      this._imageryLayout = undefined;
      releaseStaleGroupedShaders(this);
      this._imagery.releaseLayer(layer);
    }
  };
  this._context = undefined;
  this._vertexArray = undefined;
  this._shaderProgram = undefined;
  this._shaderPrograms = new Map();
  this._materialShaderSources = new Map();
  this._groupedShaderLayouts = undefined;
  this._imageryLayout = undefined;
  this._imageryPages = undefined;
  this._publishedMaterial = undefined;
  this._publishedMaterialSource = undefined;
  this._transparentTexture = undefined;
  this._renderState = undefined;
  this._translucentRenderState = undefined;
  this._baseColor = undefined;
  this._opacity = 1.0;
  this._lambertDiffuseMultiplier = 0.9;
  this._environmentLighting = undefined;
  this._frameNumber = -1;
  this._renderedFrameNumber = -1;
  this._renderCommands = [];
  this._terrainQuerySnapshot = [];
  this._terrainQuerySnapshotCount = 0;
  this._shownLayers = [];
  this._tilesLoaded = true;
  this._destroyed = false;
  this._unitQuad = unitQuad;
  this._debug = {
    createdBuffers: 0,
    createdVertexArrays: 0,
    createdShaders: 0,
    createdTextures: 0,
    createdCommands: 0,
    submittedCommands: 0,
    depthSubmittedCommands: 0,
    pickSubmittedCommands: 0,
    destroyedVertexArrays: 0,
    destroyedBuffers: 0,
    destroyedShaders: 0,
    destroyedTextures: 0,
  };
}

Object.defineProperties(SceneGISPlanarSurface.prototype, {
  tilesLoaded: {
    get: function () {
      return this._tilesLoaded && this._imagery.tilesLoaded;
    },
  },
});

SceneGISPlanarSurface.prototype.setTerrainProvider = function (
  provider,
  geometricErrors,
) {
  this._renderCommands.length = 0;
  this.invalidateTerrainQuerySnapshot();
  releaseImageryPages(this);
  this._imageryLayout = undefined;
  releaseStaleGroupedShaders(this);
  if (!defined(this._terrain)) {
    this._terrain = new SceneGISPlanarTerrain(
      (callback) => this._quadtree.forEachTile(callback),
      (x, y, level) => this._quadtree.getOrCreateTile(x, y, level),
    );
  }
  this._terrain.setProvider(provider, geometricErrors);
  this._quadtree.setHeightRange(
    Math.min(0.0, provider.minimumHeight),
    Math.max(0.0, provider.maximumHeight),
  );
  this._tilesLoaded = this._terrain.tilesLoaded && this._imagery.tilesLoaded;
};

SceneGISPlanarSurface.prototype.invalidateTerrainQuerySnapshot = function () {
  for (let i = 0; i < this._terrainQuerySnapshotCount; ++i) {
    const entry = this._terrainQuerySnapshot[i];
    if (!defined(entry)) {
      continue;
    }
    entry.tile = undefined;
    entry.content = undefined;
    entry.mesh = undefined;
    entry.source = undefined;
    entry.revision = undefined;
    entry.key = undefined;
  }
  this._terrainQuerySnapshotCount = 0;
};

SceneGISPlanarSurface.prototype.getTerrainHeight = function (
  position,
  maximumLevel,
) {
  for (let level = maximumLevel; level >= 0; --level) {
    const coordinates = this._quadtree._tilingScheme.positionToTileXY(
      position,
      level,
      scratchTileCoordinates,
    );
    if (!defined(coordinates)) {
      return undefined;
    }
    const tile = this._quadtree.getTile(coordinates.x, coordinates.y, level);
    const content = tile?.terrainEntry?.activeContent;
    if (defined(content?.mesh) || content?.source === "ZERO") {
      return SceneGISPlanarTerrainQuery.getHeight(
        tile,
        content,
        position.x,
        position.y,
      );
    }
  }
  return undefined;
};

SceneGISPlanarSurface.prototype.pickTerrain = function (ray, result) {
  return SceneGISPlanarTerrainQuery.pick(
    this._terrainQuerySnapshot,
    this._terrainQuerySnapshotCount,
    ray,
    result,
    this._clipping,
  );
};

function validateContext(surface, context) {
  if (defined(surface._context) && surface._context !== context) {
    throw new DeveloperError(
      "SceneGISPlanarWorld cannot render with more than one Context.",
    );
  }
}

function createResources(surface, context, layerCount) {
  validateContext(surface, context);
  if (defined(surface._vertexArray)) {
    return;
  }

  surface._context = context;
  const vertexBuffer = Buffer.createVertexBuffer({
    context,
    typedArray: unitQuad,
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
  if (layerCount > 0) {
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
  surface._shaderProgram = shader;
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
      return tile._imagerySlots[i].alpha;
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
        return tile._imagerySlots[i][name];
      };
    }
    uniformMap[`u_colorToAlpha${i}`] = function () {
      return tile._imagerySlots[i].colorToAlpha;
    };
  }
  if (defined(material)) {
    Object.assign(uniformMap, material._uniforms);
  }
  return uniformMap;
}

function getCommand(
  surface,
  tile,
  layerCount,
  enableLighting,
  material,
  advancedLighting,
  imageryLayout,
  commandState = tile,
) {
  const terrainContent = tile.terrainEntry?.activeContent;
  const terrainReady = defined(terrainContent?.mesh);
  const needsNormal = enableLighting || advancedLighting || defined(material);
  const normalMode = needsNormal
    ? terrainReady
      ? "smooth"
      : "geometric"
    : "unlit";
  const materialSource = material?.shaderSource;
  const shaderProgram = getShaderProgram(
    surface,
    surface._context,
    layerCount,
    enableLighting,
    normalMode,
    materialSource,
    advancedLighting,
    imageryLayout,
  );
  if (!defined(commandState.command)) {
    commandState.command = new DrawCommand({
      boundingVolume: tile.commandBoundingVolume,
      modelMatrix: tile.modelMatrix,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      vertexArray: surface._vertexArray,
      count: 4,
      shaderProgram,
      uniformMap: createUniformMap(
        surface,
        tile,
        layerCount,
        enableLighting,
        material,
        advancedLighting,
        imageryLayout,
      ),
      renderState: surface._renderState,
      pass: Pass.GLOBE,
      owner: surface,
      castShadows: false,
      receiveShadows: false,
    });
    commandState._imageryCommandLayerCount = layerCount;
    commandState._lightingCommandEnabled = enableLighting;
    commandState._lightingCommandNormalMode = normalMode;
    commandState._materialCommand = material;
    commandState._materialCommandSource = materialSource;
    ++surface._debug.createdCommands;
  } else if (
    commandState._imageryCommandLayerCount !== layerCount ||
    commandState._lightingCommandEnabled !== enableLighting ||
    commandState._lightingCommandNormalMode !== normalMode ||
    commandState._materialCommand !== material ||
    commandState._materialCommandSource !== materialSource ||
    commandState.command.shaderProgram !== shaderProgram
  ) {
    if (commandState.command.shaderProgram !== shaderProgram) {
      // HDR can be disabled while the base shader changes. Drop dormant
      // derived commands so re-enabling HDR cannot replay old uniforms.
      commandState.command.derivedCommands = {};
      commandState.command.shaderProgram = shaderProgram;
    }
    commandState.command.uniformMap = createUniformMap(
      surface,
      tile,
      layerCount,
      enableLighting,
      material,
      advancedLighting,
      imageryLayout,
    );
    commandState._imageryCommandLayerCount = layerCount;
    commandState._lightingCommandEnabled = enableLighting;
    commandState._lightingCommandNormalMode = normalMode;
    commandState._materialCommand = material;
    commandState._materialCommandSource = materialSource;
  }
  commandState.command.boundingVolume = tile.commandBoundingVolume;
  const translucent = surface._opacity < 1.0;
  commandState.command.pass = translucent ? Pass.TRANSLUCENT : Pass.GLOBE;
  commandState.command.renderState = translucent
    ? surface._translucentRenderState
    : surface._renderState;
  commandState.command.castShadows = ShadowMode.castShadows(surface._shadows);
  commandState.command.receiveShadows = ShadowMode.receiveShadows(
    surface._shadows,
  );
  commandState.command.modelMatrix = tile.modelMatrix;
  commandState.command.primitiveType = terrainReady
    ? PrimitiveType.TRIANGLES
    : PrimitiveType.TRIANGLE_STRIP;
  commandState.command.vertexArray = terrainReady
    ? terrainContent.vertexArray
    : surface._vertexArray;
  commandState.command.count = terrainReady
    ? terrainContent.mesh.indexCount
    : 4;
  return commandState.command;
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

function releaseImageryPages(surface) {
  surface._imageryPages?.destroy();
  surface._imageryPages = undefined;
}

function publishMaterial(surface, material) {
  surface._publishedMaterial = material;
  surface._publishedMaterialSource = material?.shaderSource;
  releaseStaleMaterialShaders(surface, surface._publishedMaterialSource);
}

function getShownLayers(surface) {
  const result = surface._shownLayers;
  result.length = 0;
  const collection = surface._imageryLayers;
  for (let i = 0; i < collection.length; ++i) {
    const layer = collection.get(i);
    if (layer.show) {
      result.push(layer);
    }
  }
  return result;
}

function updateTileSlots(surface, tile, layers) {
  if (layers.length === 0) {
    if (defined(tile._imagerySlots)) {
      tile._imagerySlots.length = 0;
      tile._imageryApplyGamma = false;
    }
    return;
  }
  const slots = (tile._imagerySlots ??= []);
  slots.length = layers.length;
  let applyGamma = false;
  for (let i = 0; i < layers.length; ++i) {
    const layer = layers[i];
    const binding = tile.imageryBindings.get(layer);
    const selected = binding.selected;
    let slot = slots[i];
    if (!slot) {
      slot = slots[i] = { colorToAlpha: new Cartesian4() };
    }
    slot.texture = selected?.texture ?? surface._transparentTexture;
    slot.translationScale = binding.translationScale;
    slot.coverage = binding.coverage;
    slot.alpha = layer.alpha;
    slot.splitDirection = layer.splitDirection;
    slot.brightness = layer.brightness;
    slot.contrast = layer.contrast;
    slot.hue = layer.hue;
    slot.saturation = layer.saturation;
    slot.gamma = layer.gamma;
    // GlobeSurfaceTileProvider selects APPLY_GAMMA for the entire draw, excluding
    // unready images and zero-alpha layers, even when a ready texel is masked out.
    applyGamma ||=
      defined(selected) && layer.alpha !== 0.0 && 1.0 / layer.gamma !== 1.0;
    const target = layer._colorToAlpha;
    slot.colorToAlpha.x = target?.red ?? 0.0;
    slot.colorToAlpha.y = target?.green ?? 0.0;
    slot.colorToAlpha.z = target?.blue ?? 0.0;
    slot.colorToAlpha.w = defined(target) ? 1.0 : 0.0;
    slot.colorToAlphaThreshold = layer.colorToAlphaThreshold;
  }
  tile._imageryApplyGamma = applyGamma;
}

function selectObservers(
  surface,
  frameState,
  maximumLevel,
  maximumScreenSpaceError,
) {
  const tree = surface._quadtree;
  const views = [];
  for (const observer of frameState._sceneGISObservers ?? []) {
    if (
      !observer.terrain ||
      observer.world._surface !== surface ||
      surface._opacity < 1
    ) {
      continue;
    }
    const view = (observer.terrainView ??= {
      quadtree: tree.createObserverView(),
      commandStates: new WeakMap(),
      ready: false,
    });
    const selection = view.quadtree;
    selection._minimumHeight = tree._minimumHeight;
    selection._maximumHeight = tree._maximumHeight;
    selection.beginFrame(frameState.frameNumber);
    selection.selectTiles(
      {
        context: frameState.context,
        camera: observer.camera,
        cullingVolume: observer.cullingVolume,
        pixelRatio: 1,
        _sceneGISObserverViewport: observer.resolution,
      },
      maximumLevel,
      maximumScreenSpaceError,
      surface._terrain?.geometricErrors,
    );
    for (const key of selection._protectedKeys) {
      tree._protectedKeys.add(key);
    }
    views.push(view);
  }
  return views;
}

SceneGISPlanarSurface.prototype.beginFrame = function (frameState) {
  validateContext(this, frameState.context);
  if (this._frameNumber === frameState.frameNumber) {
    return;
  }
  this._frameNumber = frameState.frameNumber;
  this._renderedFrameNumber = -1;
  this._debug.submittedCommands = 0;
  this._quadtree.beginFrame(frameState.frameNumber);
};

SceneGISPlanarSurface.prototype.render = function (
  frameState,
  maximumLevel,
  maximumScreenSpaceError,
  baseColor,
  enableLighting = false,
  lambertDiffuseMultiplier = 0.9,
  material,
  maximumTiltedTileDistance = Infinity,
  opacity = 1.0,
  clippingPlanes,
  clippingPolygons,
  shadows = ShadowMode.RECEIVE_ONLY,
) {
  validateContext(this, frameState.context);
  const passes = frameState.passes;
  const pickReplay = passes.pick && !passes.render;
  if (pickReplay) {
    if (
      frameState.context.drawingBufferWidth === 0 ||
      frameState.context.drawingBufferHeight === 0
    ) {
      return;
    }
    for (const command of this._renderCommands) {
      // Terrain has no feature ID. A translucent color must not overwrite the
      // ID of an object visible through it; explicit depth picking still replays it.
      if (command.pass === Pass.TRANSLUCENT && !passes.depth) {
        continue;
      }
      frameState.commandList.push(command);
      if (passes.depth) {
        ++this._debug.depthSubmittedCommands;
      } else {
        ++this._debug.pickSubmittedCommands;
      }
    }
    return;
  }
  if (!passes.render || this._renderedFrameNumber === frameState.frameNumber) {
    return;
  }
  if (
    frameState.context.drawingBufferWidth === 0 ||
    frameState.context.drawingBufferHeight === 0
  ) {
    this.invalidateTerrainQuerySnapshot();
    this._tilesLoaded = true;
    return;
  }
  if (defined(material) && material.isDestroyed()) {
    throw new DeveloperError(
      "SceneGISPlanarWorld.material must be an undestroyed Material.",
    );
  }
  const materialSamplerCount = defined(material)
    ? countMaterialSamplers(material.shaderSource)
    : 0;
  const shownLayers = getShownLayers(this);
  const environmentLighting = frameState._sceneGISPlanarLighting;
  const advancedLighting = environmentLighting?.active === true;
  const clippingEnabled = SceneGISPlanarClipping.isEnabled(
    clippingPlanes,
    clippingPolygons,
  );
  const capacity = PlanarImageryLayout.getImageryCapacity(
    this,
    frameState,
    shownLayers.length,
    materialSamplerCount,
    enableLighting,
    opacity,
    clippingEnabled,
    shadows,
  );
  const imageryLayout = PlanarImageryLayout.selectPages(
    frameState.context,
    shownLayers,
    capacity,
    this._imageryLayout,
  );
  if (defined(material)) {
    material.update(frameState.context);
    preflightMaterialShaders(
      this,
      frameState.context,
      shownLayers.length,
      enableLighting,
      material.shaderSource,
      advancedLighting,
      opacity < 1.0,
      clippingEnabled,
      imageryLayout,
    );
  }
  if (clippingEnabled || this._clipping) {
    this._clipping ??= new SceneGISPlanarClipping(
      this._quadtree._tilingScheme.coordinateSystem.extent,
    );
    this._clipping.update(frameState.context, clippingPlanes, clippingPolygons);
  }
  this._clippingEnabled = clippingEnabled;
  this.invalidateTerrainQuerySnapshot();
  this._renderedFrameNumber = frameState.frameNumber;
  this._renderCommands.length = 0;
  this._baseColor = baseColor;
  this._opacity = opacity;
  this._lambertDiffuseMultiplier = lambertDiffuseMultiplier;
  this._environmentLighting = environmentLighting;
  this._shadows = shadows;
  const desiredTiles = this._quadtree.selectTiles(
    frameState,
    maximumLevel,
    maximumScreenSpaceError,
    this._terrain?.geometricErrors,
    maximumTiltedTileDistance,
  );
  const observerViews = selectObservers(
    this,
    frameState,
    maximumLevel,
    maximumScreenSpaceError,
  );
  if (desiredTiles.length === 0 && observerViews.length === 0) {
    releaseImageryPages(this);
    this._imageryLayout = imageryLayout;
    releaseStaleGroupedShaders(this, imageryLayout);
    publishMaterial(this, material);
    this._tilesLoaded = true;
    return;
  }
  createResources(this, frameState.context, shownLayers.length);
  if (shownLayers.length > 0 && !defined(this._transparentTexture)) {
    this._transparentTexture = new Texture({
      context: frameState.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      source: { arrayBufferView: new Uint8Array([0, 0, 0, 0]) },
    });
    ++this._debug.createdTextures;
  }
  const loadTiles = this._quadtree.getLoadTiles();
  let preparedLoads = loadTiles;
  let preparedDesired = desiredTiles;
  if (observerViews.length) {
    const combinedLoads = new Set(loadTiles);
    const combinedDesired = new Set(desiredTiles);
    for (const view of observerViews) {
      for (const tile of view.quadtree.getLoadTiles()) {
        combinedLoads.add(tile);
      }
      for (const tile of view.quadtree._idealTiles) {
        combinedDesired.add(tile);
      }
    }
    preparedLoads = [...combinedLoads];
    preparedDesired = [...combinedDesired];
  }
  this._terrain?.prepare(
    frameState.context,
    preparedLoads,
    preparedDesired,
    frameState.frameNumber,
  );
  for (const view of observerViews) {
    const selection = view.quadtree;
    view.error = this._terrain?.getAnalysisError(selection.getLoadTiles());
    view.ready = selection._idealTiles.every(
      (tile) => !this._terrain || this._terrain.isAnalysisReady(tile),
    );
    view.tiles = selection.resolveRenderTiles(
      (tile) => !this._terrain || this._terrain.isAnalysisReady(tile),
    );
    for (const key of selection._protectedKeys) {
      this._quadtree._protectedKeys.add(key);
    }
  }
  const tiles = this._quadtree.resolveRenderTiles((tile) =>
    defined(this._terrain) ? this._terrain.isRenderable(tile) : true,
  );
  this._imagery.prepare(
    frameState.context,
    tiles,
    shownLayers,
    frameState.frameNumber,
  );
  this._tilesLoaded =
    (!defined(this._terrain) ||
      (observerViews.length
        ? this._terrain.areTilesLoaded(loadTiles, desiredTiles)
        : this._terrain.tilesLoaded)) &&
    (shownLayers.length === 0 || this._imagery.tilesLoaded);
  const terrainProvider = this._terrain?.provider;
  if (defined(terrainProvider?.credit)) {
    frameState.creditDisplay.addCreditToNextFrame(terrainProvider.credit);
  }
  for (const layer of shownLayers) {
    if (defined(layer.imageryProvider.credit)) {
      frameState.creditDisplay.addCreditToNextFrame(
        layer.imageryProvider.credit,
      );
    }
  }
  if (imageryLayout && tiles.length !== 0) {
    try {
      for (const tile of tiles) {
        updateTileSlots(this, tile, shownLayers);
      }
      this._imageryPages ??= new PlanarImageryPages(frameState.context);
      this._imageryPages.update(tiles, imageryLayout.slots);
    } catch (error) {
      // No commands have been published. A failed batch can contain partial writes.
      releaseImageryPages(this);
      this._imageryLayout = undefined;
      releaseStaleGroupedShaders(this);
      throw error;
    }
  } else {
    releaseImageryPages(this);
  }
  this._imageryLayout = imageryLayout;
  releaseStaleGroupedShaders(this, imageryLayout);
  for (const tile of tiles) {
    const terrainData = tile.terrainEntry?.activeContent?.terrainData;
    if (defined(terrainData?.credits)) {
      for (const credit of terrainData.credits) {
        frameState.creditDisplay.addCreditToNextFrame(credit);
      }
    }
    if (!imageryLayout) {
      updateTileSlots(this, tile, shownLayers);
    }
    const command = getCommand(
      this,
      tile,
      shownLayers.length,
      enableLighting,
      material,
      advancedLighting,
      imageryLayout,
    );
    frameState.commandList.push(command);
    this._renderCommands.push(command);
    ++this._debug.submittedCommands;
  }
  if (defined(this._terrain)) {
    const snapshot = this._terrainQuerySnapshot;
    let count = 0;
    for (const tile of tiles) {
      const content = tile.terrainEntry?.activeContent;
      if (!defined(content)) {
        continue;
      }
      const entry = (snapshot[count] ??= {});
      entry.tile = tile;
      entry.content = content;
      entry.mesh = content.mesh;
      entry.source = content.source;
      entry.revision = content.revision;
      entry.key = tile.key;
      ++count;
    }
    this._terrainQuerySnapshotCount = count;
  }
  publishMaterial(this, material);
};

/** Emits observer-only commands borrowing current terrain geometry. @private */
SceneGISPlanarSurface.prototype.appendObserverCommands = function (
  observer,
  frameState,
) {
  const view = observer.terrainView;
  if (!view || this._opacity < 1) {
    return;
  }
  for (const tile of view.tiles ?? []) {
    let cache = view.commandStates.get(tile);
    if (!cache) {
      cache = {};
      view.commandStates.set(tile, cache);
    }
    const command = getCommand(
      this,
      tile,
      0,
      false,
      this._publishedMaterial,
      false,
      undefined,
      cache,
    );
    command.count =
      tile.terrainEntry?.activeContent?.mesh?.surfaceIndexCount ?? 4;
    frameState.commandList.push(command);
  }
};

SceneGISPlanarSurface.prototype.endFrame = function (tileCacheSize) {
  this._quadtree.trim(tileCacheSize);
};

SceneGISPlanarSurface.prototype.isDestroyed = function () {
  return this._destroyed;
};

SceneGISPlanarSurface.prototype.destroy = function () {
  if (this._destroyed) {
    return;
  }
  this._imageryLayers._changeListener = undefined;
  releaseImageryPages(this);
  this._clipping?.destroy();
  this._clipping = undefined;
  this._terrain?.destroy();
  this._terrain = undefined;
  this._imagery.destroy();
  this._quadtree.destroy();
  if (defined(this._vertexArray) && !this._vertexArray.isDestroyed()) {
    this._vertexArray.destroy();
    ++this._debug.destroyedVertexArrays;
    ++this._debug.destroyedBuffers;
  }
  for (const shader of this._shaderPrograms.values()) {
    if (!shader.isDestroyed()) {
      shader.destroy();
      ++this._debug.destroyedShaders;
    }
  }
  if (
    defined(this._transparentTexture) &&
    !this._transparentTexture.isDestroyed()
  ) {
    this._transparentTexture.destroy();
    ++this._debug.destroyedTextures;
  }
  this._vertexArray = undefined;
  this._shaderProgram = undefined;
  this._shaderPrograms.clear();
  this._materialShaderSources.clear();
  this._groupedShaderLayouts = undefined;
  this._imageryLayout = undefined;
  this._publishedMaterial = undefined;
  this._publishedMaterialSource = undefined;
  this._transparentTexture = undefined;
  this._renderState = undefined;
  this._translucentRenderState = undefined;
  this._renderCommands.length = 0;
  this._terrainQuerySnapshot.length = 0;
  this._terrainQuerySnapshotCount = 0;
  this._context = undefined;
  this._destroyed = true;
};

export default SceneGISPlanarSurface;
