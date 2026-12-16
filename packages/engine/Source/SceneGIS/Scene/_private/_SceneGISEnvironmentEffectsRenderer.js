import Buffer from "../../../Renderer/Buffer.js";
import BufferUsage from "../../../Renderer/BufferUsage.js";
import BoundingRectangle from "../../../Core/BoundingRectangle.js";
import Cartesian2 from "../../../Core/Cartesian2.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import Cartesian4 from "../../../Core/Cartesian4.js";
import Color from "../../../Core/Color.js";
import DirectionalLight from "../../../Scene/DirectionalLight.js";
import DerivedCommand from "../../../Scene/DerivedCommand.js";
import ComponentDatatype from "../../../Core/ComponentDatatype.js";
import defined from "../../../Core/defined.js";
import JulianDate from "../../../Core/JulianDate.js";
import Matrix3 from "../../../Core/Matrix3.js";
import Matrix4 from "../../../Core/Matrix4.js";
import Simon1994PlanetaryPositions from "../../../Core/Simon1994PlanetaryPositions.js";
import Transforms from "../../../Core/Transforms.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import BlendFunction from "../../../Scene/BlendFunction.js";
import BlendingState from "../../../Scene/BlendingState.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import FramebufferManager from "../../../Renderer/FramebufferManager.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import Pass from "../../../Renderer/Pass.js";
import PassState from "../../../Renderer/PassState.js";
import PrimitiveType from "../../../Core/PrimitiveType.js";
import RenderState from "../../../Renderer/RenderState.js";
import Sampler from "../../../Renderer/Sampler.js";
import ShaderProgram from "../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import Texture from "../../../Renderer/Texture.js";
import Texture3D from "../../../Renderer/Texture3D.js";
import TextureMagnificationFilter from "../../../Renderer/TextureMagnificationFilter.js";
import TextureMinificationFilter from "../../../Renderer/TextureMinificationFilter.js";
import TextureWrap from "../../../Renderer/TextureWrap.js";
import VertexArray from "../../../Renderer/VertexArray.js";
import SceneMode from "../../../Scene/SceneMode.js";
import PerspectiveFrustum from "../../../Core/PerspectiveFrustum.js";
import brunetonCommonSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonCommon.js";
import brunetonDefinitionsSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonDefinitions.js";
import brunetonRuntimeSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonRuntime.js";
import cloudShadowFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowFS.js";
import cloudShadowResolveFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowResolveFS.js";
import cloudShadowSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadows.js";
import aerialFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsAerialFS.js";
import atmosphereSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonAtmosphere.js";
import backgroundFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBackgroundFS.js";
import diffuseIrradianceFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeDiffuseIrradianceFS.js";
import starsFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsStarsFS.js";
import starsVertexSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsStarsVS.js";
import bloomBlurFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomBlurFS.js";
import bloomCompositeFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomCompositeFS.js";
import bloomThresholdFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBloomThresholdFS.js";
import cloudFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudFS.js";
import cloudResolveFragmentSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudResolveFS.js";
import heightFogSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISExponentialHeightFog.js";
import globeCloudSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeClouds.js";
import cloudSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISVolumetricClouds.js";
import planarCloudTransportSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISPlanarCloudTransport.js";
import vertexSource from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsVS.js";
import SceneGISAtmosphereReferenceFrame from "./_SceneGISAtmosphereReferenceFrame.js";
import SceneGISEnvironmentEffectsPipeline from "./_SceneGISEnvironmentEffectsPipeline.js";
import SceneGISSkyReflections from "./_SceneGISSkyReflections.js";
import PagedRender, {
  acquirePagedColorProgram,
} from "./Gaussian/Paged/_SceneGISGaussianPagedRender.js";

const attributeLocations = { position: 0 };
const starAttributeLocations = {
  position: 0,
  starDirection: 1,
  starRadiance: 2,
};
const starCount = 4096;
const fullscreenQuad = new Float32Array([
  -1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, 1.0,
]);
const linearSampler = new Sampler();
const volumeSampler = new Sampler({
  wrapS: TextureWrap.REPEAT,
  wrapT: TextureWrap.REPEAT,
  wrapR: TextureWrap.REPEAT,
  minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
  magnificationFilter: TextureMagnificationFilter.LINEAR,
});
const volumeBaseLevelSampler = new Sampler({
  wrapS: TextureWrap.REPEAT,
  wrapT: TextureWrap.REPEAT,
  wrapR: TextureWrap.REPEAT,
  minificationFilter: TextureMinificationFilter.LINEAR,
  magnificationFilter: TextureMagnificationFilter.LINEAR,
});
const volumeMaximumSampler = new Sampler({
  wrapS: TextureWrap.REPEAT,
  wrapT: TextureWrap.REPEAT,
  wrapR: TextureWrap.REPEAT,
  minificationFilter: TextureMinificationFilter.NEAREST_MIPMAP_NEAREST,
  magnificationFilter: TextureMagnificationFilter.NEAREST,
});
const blueNoiseSampler = new Sampler({
  wrapS: TextureWrap.REPEAT,
  wrapT: TextureWrap.REPEAT,
  wrapR: TextureWrap.REPEAT,
  minificationFilter: TextureMinificationFilter.NEAREST,
  magnificationFilter: TextureMagnificationFilter.NEAREST,
});
const cloudQualityProfiles = Object.freeze({
  low: {
    scale: 0.375,
    primarySteps: 32,
    fineSteps: 1,
    sunSteps: 2,
    detail: false,
    shadowCascades: 2,
    shadowResolution: 256,
    shadowSteps: 25,
  },
  medium: {
    scale: 0.5,
    globeScale: 0.5,
    primarySteps: 64,
    fineSteps: 4,
    sunSteps: 3,
    detail: true,
    shadowCascades: 3,
    shadowResolution: 512,
    shadowSteps: 50,
  },
  high: {
    scale: 0.75,
    globeScale: 1.0,
    primarySteps: 64,
    fineSteps: 4,
    sunSteps: 4,
    detail: true,
    shadowCascades: 3,
    shadowResolution: 768,
    shadowSteps: 50,
  },
});
const cloudTileMeters = 200000.0;
const cloudShadowMaximumDistance = 200000.0;
const cloudShadowSplitLambda = 0.5;
const cloudShadowStableRadiusScale = 1.05;
const globeCloudBottomRadius = 6360000.0;
const cloudHistoryMaximumTranslation = 25000.0;
const cloudHistoryMinimumOrientationDot = 0.984807753;
const cloudHistoryMinimumSunDot = 0.99999;
const cloudHistoryMaximumFrustumChange = 0.25;
const cloudHistoryRelativeCelestialEnergyStep = 0.005;
const cloudHistoryAbsoluteCelestialEnergyStep = 0.0001;
const cloudPresetIndices = Object.freeze({
  cumulus: 0,
  stratus: 1,
  cirrus: 2,
  mixed: 3,
});
const globeCloudShadowLayerProfiles = Object.freeze({
  cumulus: Object.freeze([
    Object.freeze([0.0, 650.0 / 4500.0]),
    Object.freeze([250.0, 1200.0 / 4500.0]),
  ]),
  stratus: Object.freeze([Object.freeze([250.0, 1200.0 / 4500.0])]),
  cirrus: Object.freeze([]),
  mixed: Object.freeze([
    Object.freeze([0.0, 650.0 / 4500.0]),
    Object.freeze([250.0, 1200.0 / 4500.0]),
  ]),
});

// Every authored Planar texture period divides 240 km. Reduce the origin in
// CPU double precision before adding local ray offsets in the shader.
function planarCloudMaterialOrigin(position, result) {
  const period = 240000.0;
  result.x = ((position.x % period) + period) % period;
  result.y = ((position.y % period) + period) % period;
  return result;
}

function updateGlobeCloudShadowSupport(renderer) {
  const cloudBaseHeight =
    renderer._frame.baseHeight + renderer._owner._cloudBaseHeight;
  const layers = globeCloudShadowLayerProfiles[renderer._owner._cloudPreset];
  let bottom = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < layers.length; index++) {
    const layer = layers[index];
    const layerBottom = cloudBaseHeight + layer[0];
    bottom = Math.min(bottom, layerBottom);
    top = Math.max(
      top,
      layerBottom + renderer._owner._cloudThickness * layer[1],
    );
  }
  renderer._shadowCloudSupport.x = layers.length > 0 ? bottom : cloudBaseHeight;
  renderer._shadowCloudSupport.y = layers.length > 0 ? top : cloudBaseHeight;
  renderer._shadowCloudCasterActive = layers.length > 0;
}

function destroyResource(resource) {
  if (
    defined(resource) &&
    (typeof resource.isDestroyed !== "function" || !resource.isDestroyed())
  ) {
    resource.destroy();
  }
}

function destroyResources(resources) {
  if (!defined(resources)) {
    return;
  }
  destroyResource(resources.transportCopy?.shaderProgram);
  destroyResource(resources.aerialFramebuffer);
  destroyResource(resources.cloudFramebuffer);
  destroyResource(resources.cloudHistoryFramebuffer0);
  destroyResource(resources.cloudHistoryFramebuffer1);
  destroyResource(resources.backgroundProgram);
  destroyResource(resources.diffuseIrradianceProgram);
  destroyResource(resources.starsProgram);
  destroyResource(resources.starsVertexArray);
  destroyResource(resources.starsVertexBuffer);
  destroyResource(resources.starsQuadBuffer);
  destroyResource(resources.aerialProgram);
  destroyResource(resources.aerialLogDepthProgram);
  destroyResource(resources.cloudProgram);
  destroyResource(resources.cloudLogDepthProgram);
  destroyResource(resources.cloudResolveProgram);
  destroyResource(resources.cloudResolveLogDepthProgram);
  destroyResource(resources.vertexArray);
  destroyResource(resources.vertexBuffer);
  destroyResource(resources.transmittanceTexture);
  destroyResource(resources.scatteringTexture);
  destroyResource(resources.irradianceTexture);
  destroyResource(resources.cloudShapeTexture);
  destroyResource(resources.cloudOccupancyTexture);
  destroyResource(resources.cloudDetailTexture);
  destroyResource(resources.cloudWeatherTexture);
  destroyResource(resources.cloudTurbulenceTexture);
  destroyResource(resources.cloudStbnTexture);
}

function createTexture2D(context, width, height, buffer) {
  return new Texture({
    context,
    width,
    height,
    pixelFormat: PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    source: { arrayBufferView: new Uint16Array(buffer) },
    sampler: linearSampler,
    flipY: false,
  });
}

function createTexture3D(context, width, height, depth, buffer) {
  return new Texture3D({
    context,
    width,
    height,
    depth,
    pixelFormat: PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    source: { arrayBufferView: new Uint16Array(buffer) },
    sampler: linearSampler,
    flipY: false,
  });
}

function createCloudMipLevelStorage(width, height, depth, channels) {
  const levels = [];
  // Texture3D retains the base-level unpack alignment for explicit mip uploads.
  const alignment = PixelFormat.alignmentInBytes(
    channels === 1 ? PixelFormat.RED : PixelFormat.RGBA,
    PixelDatatype.UNSIGNED_BYTE,
    width,
  );
  while (width > 1 || height > 1 || depth > 1) {
    width = Math.max(Math.floor(width / 2), 1);
    height = Math.max(Math.floor(height / 2), 1);
    depth = Math.max(Math.floor(depth / 2), 1);
    const rowBytes = Math.ceil((width * channels) / alignment) * alignment;
    levels.push(new Uint8Array(rowBytes * height * depth));
  }
  return levels;
}

function padCloudOccupancyMipLevel(
  level,
  width,
  height,
  depth,
  unpackAlignment,
) {
  const rowStride = Math.ceil(width / unpackAlignment) * unpackAlignment;
  if (rowStride === width) {
    return level;
  }
  const padded = new Uint8Array(rowStride * height * depth);
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) {
      const sourceOffset = (z * height + y) * width;
      const targetOffset = (z * height + y) * rowStride;
      padded.set(
        level.subarray(sourceOffset, sourceOffset + width),
        targetOffset,
      );
    }
  }
  return padded;
}

function createCloudOccupancySource(
  buffer,
  width,
  height,
  depth,
  sourceChannels,
) {
  const shape = new Uint8Array(buffer);
  let levelWidth = width;
  let levelHeight = height;
  let levelDepth = depth;
  let level = new Uint8Array(width * height * depth);
  const base = level;
  let allPositive = sourceChannels === 1;
  const unpackAlignment = PixelFormat.alignmentInBytes(
    PixelFormat.RED,
    PixelDatatype.UNSIGNED_BYTE,
    width,
  );
  for (let index = 0; index < level.length; index++) {
    if (sourceChannels === 1) {
      level[index] = shape[index];
      allPositive = allPositive && level[index] > 0;
      continue;
    }
    const shapeIndex = index * sourceChannels;
    const shapeRed = shape[shapeIndex] / 255.0;
    const shapeFbm =
      (shape[shapeIndex + 1] * 0.625 +
        shape[shapeIndex + 2] * 0.25 +
        shape[shapeIndex + 3] * 0.125) /
      255.0;
    const baseShape = Math.min(
      Math.max(
        (shapeRed - (1.0 - shapeFbm) * 0.15) /
          Math.max(0.85 + shapeFbm * 0.15, 1.0e-3),
        0.0,
      ),
      1.0,
    );
    level[index] = Math.ceil(baseShape * 255.0);
  }

  const mipLevels = [];
  while (levelWidth > 1 || levelHeight > 1 || levelDepth > 1) {
    const nextWidth = Math.max(Math.floor(levelWidth / 2), 1);
    const nextHeight = Math.max(Math.floor(levelHeight / 2), 1);
    const nextDepth = Math.max(Math.floor(levelDepth / 2), 1);
    const next = new Uint8Array(nextWidth * nextHeight * nextDepth);
    for (let z = 0; z < nextDepth; z++) {
      for (let y = 0; y < nextHeight; y++) {
        for (let x = 0; x < nextWidth; x++) {
          let maximum = 0;
          // The one-source-texel halo makes each max cell conservative when a
          // ray interval straddles the nearest-mip cell boundary.
          for (let offsetZ = -1; offsetZ <= 2; offsetZ++) {
            const sourceZ = (z * 2 + offsetZ + levelDepth) % levelDepth;
            for (let offsetY = -1; offsetY <= 2; offsetY++) {
              const sourceY = (y * 2 + offsetY + levelHeight) % levelHeight;
              for (let offsetX = -1; offsetX <= 2; offsetX++) {
                const sourceX = (x * 2 + offsetX + levelWidth) % levelWidth;
                maximum = Math.max(
                  maximum,
                  level[
                    (sourceZ * levelHeight + sourceY) * levelWidth + sourceX
                  ],
                );
              }
            }
          }
          next[(z * nextHeight + y) * nextWidth + x] = maximum;
        }
      }
    }
    mipLevels.push(
      padCloudOccupancyMipLevel(
        next,
        nextWidth,
        nextHeight,
        nextDepth,
        unpackAlignment,
      ),
    );
    level = next;
    levelWidth = nextWidth;
    levelHeight = nextHeight;
    levelDepth = nextDepth;
  }
  return { arrayBufferView: base, mipLevels, allPositive };
}

function createCloudOccupancyTexture3D(
  context,
  width,
  height,
  depth,
  buffer,
  sourceChannels,
) {
  const source = createCloudOccupancySource(
    buffer,
    width,
    height,
    depth,
    sourceChannels,
  );
  // The explicit max hierarchy remains independent of
  // Texture3D.generateMipmap's averaging rule.
  const texture = new Texture3D({
    context,
    width,
    height,
    depth,
    pixelFormat: PixelFormat.RED,
    pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
    source,
    sampler: volumeMaximumSampler,
    flipY: false,
  });
  // Texture3D uploads explicit mip levels but currently only marks this flag
  // from generateMipmap(). The hierarchy is already complete and must not be
  // replaced with averaged levels.
  texture._hasMipmap = true;
  return { texture, allPositive: source.allPositive };
}

function createCloudTexture3D(context, width, height, depth, buffer, channels) {
  let texture;
  try {
    texture = new Texture3D({
      context,
      width,
      height,
      depth,
      pixelFormat: channels === 1 ? PixelFormat.RED : PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: {
        arrayBufferView: new Uint8Array(buffer),
        mipLevels: createCloudMipLevelStorage(width, height, depth, channels),
      },
      sampler: volumeSampler,
      flipY: false,
    });
    texture.generateMipmap();
    return texture;
  } catch (error) {
    destroyResource(texture);
    throw error;
  }
}

function createCloudBaseLevelTexture3D(
  context,
  width,
  height,
  depth,
  buffer,
  channels,
) {
  return new Texture3D({
    context,
    width,
    height,
    depth,
    pixelFormat: channels === 1 ? PixelFormat.RED : PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
    source: { arrayBufferView: new Uint8Array(buffer) },
    sampler: volumeBaseLevelSampler,
    flipY: false,
  });
}

function createCloudMipmappedTexture2D(context, width, height, buffer) {
  let texture;
  try {
    texture = new Texture({
      context,
      width,
      height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: { arrayBufferView: new Uint8Array(buffer) },
      sampler: volumeSampler,
      flipY: false,
    });
    texture.generateMipmap();
    return texture;
  } catch (error) {
    destroyResource(texture);
    throw error;
  }
}

function createCloudStbnTexture(context, buffer) {
  return new Texture3D({
    context,
    width: 128,
    height: 128,
    depth: 64,
    pixelFormat: PixelFormat.RED,
    pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
    source: { arrayBufferView: new Uint8Array(buffer) },
    sampler: blueNoiseSampler,
    flipY: false,
  });
}

function acquireProgram(
  context,
  fragmentSource,
  globe,
  additionalDefines,
  cloudLibrarySource = cloudSource,
  globeCloudLibrarySource = globeCloudSource,
  vertexShaderSource = vertexSource,
  locations = attributeLocations,
) {
  const defines = globe
    ? [
        "SCENEGIS_GLOBE",
        "COMBINED_SCATTERING_TEXTURES",
        "TRANSMITTANCE_TEXTURE_WIDTH 256",
        "TRANSMITTANCE_TEXTURE_HEIGHT 64",
        "SCATTERING_TEXTURE_R_SIZE 32",
        "SCATTERING_TEXTURE_MU_SIZE 128",
        "SCATTERING_TEXTURE_MU_S_SIZE 32",
        "SCATTERING_TEXTURE_NU_SIZE 8",
        "IRRADIANCE_TEXTURE_WIDTH 64",
        "IRRADIANCE_TEXTURE_HEIGHT 16",
      ]
    : [];
  if (defined(additionalDefines)) {
    defines.push(...additionalDefines);
  }
  const sources = globe
    ? [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        cloudShadowSource,
        heightFogSource,
        globeCloudLibrarySource,
        cloudLibrarySource,
        fragmentSource,
      ]
    : [
        atmosphereSource,
        cloudShadowSource,
        heightFogSource,
        globeCloudLibrarySource,
        cloudLibrarySource,
        planarCloudTransportSource,
        fragmentSource,
      ];
  const fragmentShaderSource = new ShaderSource({
    defines,
    sources,
  });
  return ShaderProgram.fromCache({
    context,
    vertexShaderSource,
    fragmentShaderSource,
    attributeLocations: locations,
  });
}

function createProgram(...args) {
  const program = acquireProgram(...args);
  try {
    program._bind();
  } catch (error) {
    destroyResource(program);
    throw error;
  }
  return program;
}

function preparePrograms(programs) {
  let ready = true;
  // Submit every link on the first visit, including those after a pending one.
  for (const program of Object.values(programs)) {
    ready = program._prepare() && ready;
  }
  return ready;
}

function createPostProgram(context, fragmentSource, waitForLink = true) {
  const program = ShaderProgram.fromCache({
    context,
    vertexShaderSource: vertexSource,
    fragmentShaderSource: fragmentSource,
    attributeLocations,
  });
  try {
    if (waitForLink) {
      program._bind();
    }
  } catch (error) {
    destroyResource(program);
    throw error;
  }
  return program;
}

function destroyBloomResources(resources) {
  if (!defined(resources)) {
    return;
  }
  destroyResource(resources.thresholdFramebuffer);
  destroyResource(resources.blurFramebuffer);
  destroyResource(resources.compositeFramebuffer);
  destroyResource(resources.thresholdProgram);
  destroyResource(resources.blurProgram);
  destroyResource(resources.compositeProgram);
}

function createBloomFramebuffer(context, width, height, sampler) {
  const framebuffer = new FramebufferManager({
    colorAttachmentsLength: 1,
    depth: false,
    depthStencil: false,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    pixelFormat: PixelFormat.RGBA,
  });
  try {
    framebuffer.update(
      context,
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
    if (defined(sampler)) {
      framebuffer.getColorTexture(0).sampler = sampler;
    }
  } catch (error) {
    framebuffer.destroy();
    throw error;
  }
  return framebuffer;
}

function createBloomResources(renderer, context, width, height) {
  const halfWidth = Math.max(1, Math.ceil(width * 0.5));
  const halfHeight = Math.max(1, Math.ceil(height * 0.5));
  const candidate = {};
  const renderState = RenderState.fromCache({
    cull: { enabled: false },
    depthTest: { enabled: false },
    depthMask: false,
  });
  try {
    candidate.thresholdProgram = createPostProgram(
      context,
      bloomThresholdFragmentSource,
    );
    candidate.blurProgram = createPostProgram(context, bloomBlurFragmentSource);
    candidate.compositeProgram = createPostProgram(
      context,
      bloomCompositeFragmentSource,
    );
    candidate.thresholdFramebuffer = createBloomFramebuffer(
      context,
      halfWidth,
      halfHeight,
      linearSampler,
    );
    candidate.blurFramebuffer = createBloomFramebuffer(
      context,
      halfWidth,
      halfHeight,
      linearSampler,
    );
    candidate.compositeFramebuffer = createBloomFramebuffer(
      context,
      width,
      height,
    );
    const options = {
      vertexArray: renderer._resources.vertexArray,
      uniformMap: renderer._uniformMap,
      renderState,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    };
    candidate.thresholdCommand = new DrawCommand({
      ...options,
      shaderProgram: candidate.thresholdProgram,
    });
    candidate.horizontalBlurCommand = new DrawCommand({
      ...options,
      shaderProgram: candidate.blurProgram,
    });
    candidate.verticalBlurCommand = new DrawCommand({
      ...options,
      shaderProgram: candidate.blurProgram,
    });
    candidate.compositeCommand = new DrawCommand({
      ...options,
      shaderProgram: candidate.compositeProgram,
    });
    candidate.width = width;
    candidate.height = height;
    candidate.halfWidth = halfWidth;
    candidate.halfHeight = halfHeight;
  } catch (error) {
    destroyBloomResources(candidate);
    throw error;
  }
  return candidate;
}

function ensureBloomResources(renderer, context, width, height) {
  const current = renderer._bloomResources;
  const halfWidth = Math.max(1, Math.ceil(width * 0.5));
  const halfHeight = Math.max(1, Math.ceil(height * 0.5));
  if (
    defined(current) &&
    current.width === width &&
    current.height === height &&
    current.halfWidth === halfWidth &&
    current.halfHeight === halfHeight
  ) {
    return current;
  }
  if (defined(current)) {
    let thresholdFramebuffer;
    let blurFramebuffer;
    let compositeFramebuffer;
    try {
      thresholdFramebuffer = createBloomFramebuffer(
        context,
        halfWidth,
        halfHeight,
        linearSampler,
      );
      blurFramebuffer = createBloomFramebuffer(
        context,
        halfWidth,
        halfHeight,
        linearSampler,
      );
      compositeFramebuffer = createBloomFramebuffer(context, width, height);
    } catch (error) {
      destroyResource(thresholdFramebuffer);
      destroyResource(blurFramebuffer);
      destroyResource(compositeFramebuffer);
      throw error;
    }
    const oldThreshold = current.thresholdFramebuffer;
    const oldBlur = current.blurFramebuffer;
    const oldComposite = current.compositeFramebuffer;
    current.thresholdFramebuffer = thresholdFramebuffer;
    current.blurFramebuffer = blurFramebuffer;
    current.compositeFramebuffer = compositeFramebuffer;
    current.width = width;
    current.height = height;
    current.halfWidth = halfWidth;
    current.halfHeight = halfHeight;
    destroyResource(oldThreshold);
    destroyResource(oldBlur);
    destroyResource(oldComposite);
    return current;
  }
  const candidate = createBloomResources(renderer, context, width, height);
  renderer._bloomResources = candidate;
  destroyBloomResources(current);
  return candidate;
}

function cancelShadowPreparation(renderer) {
  destroyResource(renderer._pendingShadowPrograms?.program);
  destroyResource(renderer._pendingShadowPrograms?.resolveProgram);
  renderer._pendingShadowPrograms = undefined;
}

function destroyGlobeShadowResources(renderer) {
  cancelShadowPreparation(renderer);
  const shadow = renderer._globeShadowResources;
  if (!defined(shadow)) {
    return;
  }
  destroyResource(shadow.currentFramebuffer);
  destroyResource(shadow.historyFramebuffer0);
  destroyResource(shadow.historyFramebuffer1);
  destroyResource(shadow.program);
  destroyResource(shadow.resolveProgram);
  renderer._globeShadowResources = undefined;
}

function createGlobeShadowResources(renderer, context, resolution, programs) {
  const atlasSize = resolution * 2;
  const candidate = programs;
  try {
    candidate.currentFramebuffer = new FramebufferManager({
      colorAttachmentsLength: 2,
      depth: false,
      depthStencil: false,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      pixelFormat: PixelFormat.RGBA,
    });
    candidate.currentFramebuffer.update(
      context,
      atlasSize,
      atlasSize,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
    candidate.historyFramebuffer0 = createBloomFramebuffer(
      context,
      atlasSize,
      atlasSize,
      linearSampler,
    );
    candidate.historyFramebuffer1 = createBloomFramebuffer(
      context,
      atlasSize,
      atlasSize,
      linearSampler,
    );
    candidate.resolution = resolution;
    candidate.command = new DrawCommand({
      vertexArray: renderer._resources.vertexArray,
      shaderProgram: candidate.program,
      uniformMap: renderer._uniformMap,
      renderState: RenderState.fromCache({
        cull: { enabled: false },
        depthTest: { enabled: false },
        depthMask: false,
      }),
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
    candidate.resolveCommand = new DrawCommand({
      vertexArray: renderer._resources.vertexArray,
      shaderProgram: candidate.resolveProgram,
      uniformMap: renderer._uniformMap,
      renderState: RenderState.fromCache({
        cull: { enabled: false },
        depthTest: { enabled: false },
        depthMask: false,
      }),
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
    candidate.clearCommand = new ClearCommand({
      color: Color.TRANSPARENT,
      framebuffer: candidate.currentFramebuffer.framebuffer,
      owner: renderer,
    });
    candidate.historyReadIndex = 0;
    candidate.historyWriteIndex = 1;
    candidate.historyValid = false;
    candidate.outputFramebuffer = candidate.historyFramebuffer1;
  } catch (error) {
    destroyResource(candidate.currentFramebuffer);
    destroyResource(candidate.historyFramebuffer0);
    destroyResource(candidate.historyFramebuffer1);
    destroyResource(candidate.program);
    destroyResource(candidate.resolveProgram);
    throw error;
  }
  return candidate;
}

function ensureGlobeShadowResources(renderer, context, resolution) {
  const current = renderer._globeShadowResources;
  if (defined(current) && current.resolution === resolution) {
    current.command.vertexArray = renderer._resources.vertexArray;
    current.resolveCommand.vertexArray = renderer._resources.vertexArray;
    return current;
  }
  let programs = renderer._pendingShadowPrograms;
  try {
    if (!defined(programs)) {
      programs = {};
      renderer._pendingShadowPrograms = programs;
      programs.program = acquireProgram(
        context,
        cloudShadowFragmentSource,
        renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE,
        ["SCENEGIS_CLOUD_SHADOW_PASS"],
      );
      programs.resolveProgram = createPostProgram(
        context,
        cloudShadowResolveFragmentSource,
        false,
      );
    }
    const ready = programs.program._prepare();
    const resolveReady = programs.resolveProgram._prepare();
    if (!ready || !resolveReady) {
      renderer._scene.requestRender();
      return undefined;
    }
  } catch (error) {
    destroyResource(programs.program);
    destroyResource(programs.resolveProgram);
    renderer._pendingShadowPrograms = undefined;
    throw error;
  }
  renderer._pendingShadowPrograms = undefined;
  const candidate = createGlobeShadowResources(
    renderer,
    context,
    resolution,
    programs,
  );
  renderer._globeShadowResources = candidate;
  if (defined(current)) {
    destroyResource(current.currentFramebuffer);
    destroyResource(current.historyFramebuffer0);
    destroyResource(current.historyFramebuffer1);
    destroyResource(current.program);
    destroyResource(current.resolveProgram);
  }
  renderer.invalidateCloudHistory("cloud-shadow-atlas");
  return candidate;
}

function toLocalDirection(frame, direction, result) {
  result.x = Cartesian3.dot(direction, frame.east);
  result.y = Cartesian3.dot(direction, frame.north);
  result.z = Cartesian3.dot(direction, frame.vertical);
  return Cartesian3.normalize(result, result);
}

function practicalSplit(near, far, index, count) {
  const fraction = index / count;
  const logarithmic = near * Math.pow(far / near, fraction);
  const uniform = near + (far - near) * fraction;
  return (
    cloudShadowSplitLambda * logarithmic +
    (1.0 - cloudShadowSplitLambda) * uniform
  );
}

function shadowCascadeFadeHalfWidth(near, far, splitDistance) {
  const normalizedSplit = splitDistance / far;
  return 0.25 * normalizedSplit * normalizedSplit * Math.max(far - near, 1.0);
}

function addFrustumCorner(
  renderer,
  cameraPosition,
  direction,
  right,
  up,
  distance,
  horizontal,
  vertical,
  corners,
) {
  const corner = new Cartesian3();
  Cartesian3.multiplyByScalar(direction, distance, corner);
  Cartesian3.add(cameraPosition, corner, corner);
  Cartesian3.multiplyByScalar(right, horizontal, renderer._shadowScratch0);
  Cartesian3.add(corner, renderer._shadowScratch0, corner);
  Cartesian3.multiplyByScalar(up, vertical, renderer._shadowScratch0);
  Cartesian3.add(corner, renderer._shadowScratch0, corner);
  const frame = renderer._frame;
  if (frame.mode === SceneGISAtmosphereReferenceFrame.PLANAR) {
    corners.push(corner);
    return;
  }
  Cartesian3.subtract(corner, frame.ellipsoidCenter, renderer._shadowScratch0);
  const centered = renderer._shadowScratch0;
  const radii = frame.ellipsoidRadii;
  const radiiSquared = renderer._shadowRadiiSquared;
  radiiSquared.x = radii.x * radii.x;
  radiiSquared.y = radii.y * radii.y;
  radiiSquared.z = radii.z * radii.z;
  const geodeticNormal = renderer._shadowGeodeticNormal;
  geodeticNormal.x = centered.x / radiiSquared.x;
  geodeticNormal.y = centered.y / radiiSquared.y;
  geodeticNormal.z = centered.z / radiiSquared.z;
  Cartesian3.normalize(geodeticNormal, geodeticNormal);
  const surfaceScale =
    1.0 /
    Math.sqrt(
      radiiSquared.x * geodeticNormal.x * geodeticNormal.x +
        radiiSquared.y * geodeticNormal.y * geodeticNormal.y +
        radiiSquared.z * geodeticNormal.z * geodeticNormal.z,
    );
  const ellipsoidSurface = renderer._shadowEllipsoidSurface;
  ellipsoidSurface.x = radiiSquared.x * geodeticNormal.x * surfaceScale;
  ellipsoidSurface.y = radiiSquared.y * geodeticNormal.y * surfaceScale;
  ellipsoidSurface.z = radiiSquared.z * geodeticNormal.z * surfaceScale;
  Cartesian3.subtract(centered, ellipsoidSurface, renderer._shadowScratch0);
  const height = Cartesian3.dot(renderer._shadowScratch0, geodeticNormal);
  Cartesian3.multiplyByScalar(
    geodeticNormal,
    globeCloudBottomRadius + height,
    corner,
  );
  corners.push(corner);
}

function buildCascadeCorners(renderer, camera, near, far) {
  const frame = renderer._frame;
  const cameraPosition = frame.cameraPosition;
  const direction = frame.cameraDirection;
  const right = frame.cameraRight;
  const up = frame.cameraUp;
  void camera.frustum.projectionMatrix;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const perspective = frame.projection === "perspective";
  const corners = [];
  for (const distance of [near, far]) {
    const scale = perspective ? distance / frustum.near : 1.0;
    for (const horizontal of [frustum.left * scale, frustum.right * scale]) {
      for (const vertical of [frustum.bottom * scale, frustum.top * scale]) {
        addFrustumCorner(
          renderer,
          cameraPosition,
          direction,
          right,
          up,
          distance,
          horizontal,
          vertical,
          corners,
        );
      }
    }
  }
  return corners;
}

function computeStableCascadeRadius(camera, near, far, perspective) {
  void camera.frustum.projectionMatrix;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const nearScale = perspective ? near / frustum.near : 1.0;
  const farScale = perspective ? far / frustum.near : 1.0;
  const centerHorizontal =
    (frustum.left + frustum.right) * (nearScale + farScale) * 0.25;
  const centerVertical =
    (frustum.bottom + frustum.top) * (nearScale + farScale) * 0.25;
  const nearHorizontal = Math.max(
    Math.abs(frustum.left * nearScale - centerHorizontal),
    Math.abs(frustum.right * nearScale - centerHorizontal),
  );
  const nearVertical = Math.max(
    Math.abs(frustum.bottom * nearScale - centerVertical),
    Math.abs(frustum.top * nearScale - centerVertical),
  );
  const farHorizontal = Math.max(
    Math.abs(frustum.left * farScale - centerHorizontal),
    Math.abs(frustum.right * farScale - centerHorizontal),
  );
  const farVertical = Math.max(
    Math.abs(frustum.bottom * farScale - centerVertical),
    Math.abs(frustum.top * farScale - centerVertical),
  );
  const distanceDelta = (far - near) * 0.5;
  const radiusSquared = Math.max(
    distanceDelta * distanceDelta +
      nearHorizontal * nearHorizontal +
      nearVertical * nearVertical,
    distanceDelta * distanceDelta +
      farHorizontal * farHorizontal +
      farVertical * farVertical,
  );
  return Math.max(Math.sqrt(radiusSquared) * cloudShadowStableRadiusScale, 1.0);
}

function buildShadowMatrix(
  right,
  up,
  rayDirection,
  center,
  halfWidth,
  halfHeight,
  halfDepth,
  result,
) {
  return Matrix4.fromRowMajorArray(
    [
      right.x / halfWidth,
      right.y / halfWidth,
      right.z / halfWidth,
      -Cartesian3.dot(right, center) / halfWidth,
      up.x / halfHeight,
      up.y / halfHeight,
      up.z / halfHeight,
      -Cartesian3.dot(up, center) / halfHeight,
      rayDirection.x / halfDepth,
      rayDirection.y / halfDepth,
      rayDirection.z / halfDepth,
      -Cartesian3.dot(rayDirection, center) / halfDepth,
      0.0,
      0.0,
      0.0,
      1.0,
    ],
    result,
  );
}

function updateGlobeShadowCascades(renderer, frameState, profile) {
  const camera = frameState.camera;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const near = Math.max(frustum.near, 0.1);
  const far = Math.max(
    near + 1.0,
    Math.min(frustum.far, cloudShadowMaximumDistance),
  );
  toLocalDirection(
    renderer._frame,
    renderer._primaryLightDirection,
    renderer._shadowSunLocal,
  );
  Cartesian3.negate(
    renderer._primaryLightDirection,
    renderer._shadowRayDirectionWorld,
  );
  const reference =
    Math.abs(renderer._shadowRayDirectionWorld.z) > 0.95
      ? Cartesian3.UNIT_X
      : Cartesian3.UNIT_Z;
  Cartesian3.cross(
    reference,
    renderer._shadowRayDirectionWorld,
    renderer._shadowLightRightWorld,
  );
  Cartesian3.normalize(
    renderer._shadowLightRightWorld,
    renderer._shadowLightRightWorld,
  );
  Cartesian3.cross(
    renderer._shadowRayDirectionWorld,
    renderer._shadowLightRightWorld,
    renderer._shadowLightUpWorld,
  );
  Cartesian3.normalize(
    renderer._shadowLightUpWorld,
    renderer._shadowLightUpWorld,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowRayDirectionWorld,
    renderer._shadowRayDirection,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowLightRightWorld,
    renderer._shadowLightRight,
  );
  toLocalDirection(
    renderer._frame,
    renderer._shadowLightUpWorld,
    renderer._shadowLightUp,
  );
  renderer._shadowNear = near;
  renderer._shadowFar = far;
  renderer._shadowCascadeCount = profile.shadowCascades;
  for (let cascade = 0; cascade < profile.shadowCascades; cascade++) {
    const splitNear =
      cascade === 0
        ? near
        : practicalSplit(near, far, cascade, profile.shadowCascades);
    const splitFar = practicalSplit(
      near,
      far,
      cascade + 1,
      profile.shadowCascades,
    );
    const interval = renderer._shadowIntervals[cascade];
    interval.x = splitNear;
    interval.y = splitFar;
    const producerNear = Math.max(
      near,
      splitNear - shadowCascadeFadeHalfWidth(near, far, splitNear),
    );
    const producerFar = Math.min(
      far,
      splitFar + shadowCascadeFadeHalfWidth(near, far, splitFar),
    );
    const corners = buildCascadeCorners(
      renderer,
      camera,
      producerNear,
      producerFar,
    );
    const center = renderer._shadowCenters[cascade];
    Cartesian3.fromElements(0.0, 0.0, 0.0, center);
    for (const corner of corners) {
      Cartesian3.add(center, corner, center);
    }
    Cartesian3.multiplyByScalar(center, 1.0 / corners.length, center);
    const radius = computeStableCascadeRadius(
      camera,
      producerNear,
      producerFar,
      renderer._frame.projection === "perspective",
    );
    const centerX = Cartesian3.dot(center, renderer._shadowLightRightWorld);
    const centerY = Cartesian3.dot(center, renderer._shadowLightUpWorld);
    const texel = (radius * 2.0) / profile.shadowResolution;
    const gridCenter = renderer._shadowGridCenters[cascade];
    gridCenter.x = Math.round(centerX / texel);
    gridCenter.y = Math.round(centerY / texel);
    const snappedX = gridCenter.x * texel;
    const snappedY = gridCenter.y * texel;
    const centerDepth = Cartesian3.dot(
      center,
      renderer._shadowRayDirectionWorld,
    );
    Cartesian3.multiplyByScalar(
      renderer._shadowLightRightWorld,
      snappedX,
      center,
    );
    Cartesian3.multiplyByScalar(
      renderer._shadowLightUpWorld,
      snappedY,
      renderer._shadowScratch0,
    );
    Cartesian3.add(center, renderer._shadowScratch0, center);
    Cartesian3.multiplyByScalar(
      renderer._shadowRayDirectionWorld,
      centerDepth,
      renderer._shadowScratch0,
    );
    Cartesian3.add(center, renderer._shadowScratch0, center);
    renderer._shadowHalfSizes[cascade].x = radius;
    renderer._shadowHalfSizes[cascade].y = radius;
    buildShadowMatrix(
      renderer._shadowLightRightWorld,
      renderer._shadowLightUpWorld,
      renderer._shadowRayDirectionWorld,
      renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
        ? center
        : Cartesian3.subtract(
            center,
            renderer._shadowOrigin,
            renderer._shadowScratch0,
          ),
      radius,
      radius,
      cloudShadowMaximumDistance,
      renderer._shadowMatrices[cascade],
    );
    Matrix4.inverse(
      renderer._shadowMatrices[cascade],
      renderer._shadowInverseMatrices[cascade],
    );
  }
}

function createShadowHistorySnapshot() {
  return {
    valid: false,
    projection: undefined,
    cameraPosition: new Cartesian3(),
    shadowOrigin: new Cartesian3(),
    cameraDirection: new Cartesian3(),
    cameraUp: new Cartesian3(),
    frustum: new Cartesian4(),
    sunDirection: new Cartesian3(),
    primaryLightScale: new Cartesian3(),
    ellipsoidCenter: new Cartesian3(),
    ellipsoidRadii: new Cartesian3(),
    cloudOffset: new Cartesian2(),
    shadowHalfSizes: new Cartesian3(),
    shadowResolution: 0,
    cloudTime: 0.0,
    quality: undefined,
    preset: undefined,
    coverage: 0.0,
    density: 0.0,
    cloudBaseHeight: 0.0,
    cloudThickness: 0.0,
    baseHeight: 0.0,
    detail: false,
  };
}

function shadowGridLatticeCompatible(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const shadow = renderer._globeShadowResources;
  return (
    snapshot.valid &&
    defined(shadow) &&
    snapshot.shadowResolution === shadow.resolution &&
    snapshot.shadowHalfSizes.x === renderer._shadowHalfSizes[0].x &&
    snapshot.shadowHalfSizes.y === renderer._shadowHalfSizes[1].x &&
    snapshot.shadowHalfSizes.z === renderer._shadowHalfSizes[2].x &&
    Cartesian3.equals(snapshot.sunDirection, renderer._primaryLightDirection)
  );
}

function shadowFrustumContinuous(previous, current) {
  return (
    Math.abs(current.x - previous.x) <=
      Math.max(Math.abs(previous.x), 1.0e-6) * 0.25 &&
    Math.abs(current.y - previous.y) <=
      Math.max(Math.abs(previous.y), 1.0e-6) * 0.25 &&
    Math.abs(current.z - previous.z) <=
      Math.max(Math.abs(previous.z), 1.0e-6) * 0.25 &&
    Math.abs(current.w - previous.w) <=
      Math.max(Math.abs(previous.w), 1.0e-6) * 0.25
  );
}

function cloudHistoryAdvectionContinuous(renderer, snapshot) {
  // Reprojection follows wind displacement, not the caller's clock rate.
  // Check unwrapped travel as well as the published offset: a full-period seek
  // can repeat an offset, while a small step can cross its modulo boundary.
  const travel = Math.abs(
    (renderer._owner._cloudTime - snapshot.cloudTime) *
      renderer._owner._cloudWindSpeed,
  );
  return (
    travel <= cloudHistoryMaximumTranslation &&
    Cartesian2.distance(renderer._cloudOffset, snapshot.cloudOffset) <=
      cloudHistoryMaximumTranslation
  );
}

function shadowHistoryContinuous(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const frame = renderer._frame;
  const owner = renderer._owner;
  return (
    snapshot.valid &&
    snapshot.projection === frame.projection &&
    Cartesian3.distance(snapshot.cameraPosition, frame.cameraPosition) <=
      cloudHistoryMaximumTranslation &&
    shadowFrustumContinuous(snapshot.frustum, renderer._frustum) &&
    cloudHistoryAdvectionContinuous(renderer, snapshot) &&
    Cartesian3.dot(snapshot.sunDirection, renderer._primaryLightDirection) >=
      cloudHistoryMinimumSunDot &&
    Cartesian3.equals(snapshot.ellipsoidCenter, frame.ellipsoidCenter) &&
    Cartesian3.equals(snapshot.ellipsoidRadii, frame.ellipsoidRadii) &&
    snapshot.quality === owner._cloudQuality &&
    snapshot.preset === owner._cloudPreset &&
    snapshot.coverage === owner._cloudCoverage &&
    snapshot.density === owner._cloudDensity &&
    snapshot.cloudBaseHeight === owner._cloudBaseHeight &&
    snapshot.cloudThickness === owner._cloudThickness &&
    snapshot.baseHeight === frame.baseHeight &&
    snapshot.detail === cloudQualityProfiles[owner._cloudQuality].detail &&
    Cartesian3.equals(snapshot.primaryLightScale, renderer._primaryLightScale)
  );
}

function publishShadowHistorySnapshot(renderer) {
  const snapshot = renderer._shadowHistorySnapshot;
  const frame = renderer._frame;
  snapshot.valid = true;
  snapshot.projection = frame.projection;
  Cartesian3.clone(frame.cameraPosition, snapshot.cameraPosition);
  Cartesian3.clone(renderer._shadowOrigin, snapshot.shadowOrigin);
  Cartesian3.clone(frame.cameraDirection, snapshot.cameraDirection);
  Cartesian3.clone(frame.cameraUp, snapshot.cameraUp);
  Cartesian4.clone(renderer._frustum, snapshot.frustum);
  Cartesian3.clone(renderer._primaryLightDirection, snapshot.sunDirection);
  Cartesian3.clone(renderer._primaryLightScale, snapshot.primaryLightScale);
  Cartesian3.clone(frame.ellipsoidCenter, snapshot.ellipsoidCenter);
  Cartesian3.clone(frame.ellipsoidRadii, snapshot.ellipsoidRadii);
  Cartesian2.clone(renderer._cloudOffset, snapshot.cloudOffset);
  snapshot.shadowHalfSizes.x = renderer._shadowHalfSizes[0].x;
  snapshot.shadowHalfSizes.y = renderer._shadowHalfSizes[1].x;
  snapshot.shadowHalfSizes.z = renderer._shadowHalfSizes[2].x;
  snapshot.shadowResolution = renderer._globeShadowResources.resolution;
  const owner = renderer._owner;
  snapshot.cloudTime = owner._cloudTime;
  snapshot.quality = owner._cloudQuality;
  snapshot.preset = owner._cloudPreset;
  snapshot.coverage = owner._cloudCoverage;
  snapshot.density = owner._cloudDensity;
  snapshot.cloudBaseHeight = owner._cloudBaseHeight;
  snapshot.cloudThickness = owner._cloudThickness;
  snapshot.baseHeight = frame.baseHeight;
  snapshot.detail = cloudQualityProfiles[owner._cloudQuality].detail;
}

function createStars(renderer, context, candidate) {
  // Fixed seed and uniform solid-angle sampling: no poles, cube seams or
  // frame-dependent noise. These directions do not represent real constellations.
  let seed = 0x6d2b79f5;
  const random = function () {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const stars = new Float32Array(starCount * 6);
  for (let i = 0; i < starCount; i++) {
    const z = 2 * random() - 1;
    const angle = 2 * Math.PI * random();
    const radius = Math.sqrt(1 - z * z);
    const brightness = 0.08 + 3 * Math.pow(random(), 8);
    const temperature = 2 * random() - 1;
    const offset = i * 6;
    stars[offset] = radius * Math.cos(angle);
    stars[offset + 1] = radius * Math.sin(angle);
    stars[offset + 2] = z;
    stars[offset + 3] = brightness * (1 - 0.2 * Math.max(temperature, 0));
    stars[offset + 4] = brightness * (1 - 0.08 * Math.abs(temperature));
    stars[offset + 5] = brightness * (1 + 0.28 * Math.min(temperature, 0));
  }
  candidate.starsVertexBuffer = Buffer.createVertexBuffer({
    context,
    typedArray: stars,
    usage: BufferUsage.STATIC_DRAW,
  });
  candidate.starsQuadBuffer = Buffer.createVertexBuffer({
    context,
    typedArray: fullscreenQuad,
    usage: BufferUsage.STATIC_DRAW,
  });
  candidate.starsVertexArray = new VertexArray({
    context,
    attributes: [
      {
        index: 0,
        vertexBuffer: candidate.starsQuadBuffer,
        componentsPerAttribute: 2,
        componentDatatype: ComponentDatatype.FLOAT,
      },
      ...[1, 2].map((index) => ({
        index,
        vertexBuffer: candidate.starsVertexBuffer,
        componentsPerAttribute: 3,
        componentDatatype: ComponentDatatype.FLOAT,
        offsetInBytes: (index - 1) * 12,
        strideInBytes: 24,
        instanceDivisor: 1,
      })),
    ],
  });
  // The VAO owns both buffers, including the shared instance attributes.
  candidate.starsVertexBuffer = candidate.starsQuadBuffer = undefined;
  candidate.starsCommand = new DrawCommand({
    vertexArray: candidate.starsVertexArray,
    shaderProgram: candidate.starsProgram,
    uniformMap: renderer._uniformMap,
    renderState: RenderState.fromCache({
      cull: { enabled: false },
      depthTest: { enabled: false },
      depthMask: false,
      // Zero output alpha adds star radiance without changing background alpha.
      blending: BlendingState.PRE_MULTIPLIED_ALPHA_BLEND,
    }),
    primitiveType: PrimitiveType.TRIANGLE_STRIP,
    count: 4,
    instanceCount: starCount,
    owner: renderer,
  });
}

function createCloudResources(
  renderer,
  context,
  buffers,
  vertexArray,
  programs,
) {
  const candidate = programs ?? {};
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  const renderState = RenderState.fromCache({
    cull: { enabled: false },
    depthTest: { enabled: false },
    depthMask: false,
  });
  try {
    if (!defined(programs)) {
      candidate.cloudProgram = createProgram(
        context,
        cloudFragmentSource,
        globe,
      );
      candidate.cloudLogDepthProgram = createProgram(
        context,
        cloudFragmentSource,
        globe,
        ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"],
      );
      candidate.cloudResolveProgram = createProgram(
        context,
        cloudResolveFragmentSource,
        globe,
      );
      candidate.cloudResolveLogDepthProgram = createProgram(
        context,
        cloudResolveFragmentSource,
        globe,
        ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"],
      );
    }
    const createVolume = globe
      ? createCloudBaseLevelTexture3D
      : createCloudTexture3D;
    candidate.cloudShapeTexture = createVolume(
      context,
      128,
      128,
      128,
      buffers.cloudShape,
      1,
    );
    const occupancy = createCloudOccupancyTexture3D(
      context,
      128,
      128,
      128,
      buffers.cloudShape,
      1,
    );
    candidate.cloudOccupancyTexture = occupancy.texture;
    candidate.cloudOccupancyAllPositive = occupancy.allPositive;
    candidate.cloudDetailTexture = createVolume(
      context,
      32,
      32,
      32,
      buffers.cloudDetail,
      1,
    );
    candidate.cloudWeatherTexture = createCloudMipmappedTexture2D(
      context,
      512,
      512,
      buffers.cloudWeather,
    );
    candidate.cloudTurbulenceTexture = createCloudMipmappedTexture2D(
      context,
      128,
      128,
      buffers.cloudTurbulence,
    );
    candidate.cloudStbnTexture = createCloudStbnTexture(
      context,
      buffers.cloudStbn,
    );
    const cloudUniformMap = {
      ...renderer._uniformMap,
      u_frustum: () => renderer._cloudFrustum,
    };
    candidate.cloudCommand = new DrawCommand({
      vertexArray: vertexArray,
      shaderProgram: candidate.cloudProgram ?? candidate.cloudLogDepthProgram,
      uniformMap: cloudUniformMap,
      renderState,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
    candidate.cloudResolveCommand = new DrawCommand({
      vertexArray: vertexArray,
      shaderProgram:
        candidate.cloudResolveProgram ?? candidate.cloudResolveLogDepthProgram,
      uniformMap: cloudUniformMap,
      renderState,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
  } catch (error) {
    destroyResources(candidate);
    throw error;
  }
  return candidate;
}

function createGlobeDirectionalIrradiance(context, resources) {
  // Match SceneGISGlobeDiffuseIrradianceFS: original grid plus a 4D atlas.
  const width = 64 + 65 * 9;
  const height = 17 * 16;
  const atlas = new Texture({
    context,
    width,
    height,
    pixelFormat: PixelFormat.RGBA,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    sampler: linearSampler,
  });
  let framebuffer;
  try {
    framebuffer = new Framebuffer({
      context,
      colorTextures: [atlas],
      destroyAttachments: false,
    });
    const command = new DrawCommand({
      vertexArray: resources.vertexArray,
      shaderProgram: resources.diffuseIrradianceProgram,
      uniformMap: {
        u_transmittanceTexture: () => resources.transmittanceTexture,
        u_scatteringTexture: () => resources.scatteringTexture,
        u_irradianceTexture: () => resources.irradianceTexture,
      },
      framebuffer,
      renderState: RenderState.fromCache({
        viewport: new BoundingRectangle(0, 0, width, height),
        depthTest: { enabled: false },
        depthMask: false,
      }),
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
    });
    command.execute(context);
    return atlas;
  } catch (error) {
    atlas.destroy();
    throw error;
  } finally {
    destroyResource(framebuffer);
  }
}

function acquireAtmospherePrograms(context, globe, programs) {
  programs.backgroundProgram = acquireProgram(
    context,
    backgroundFragmentSource,
    globe,
  );
  programs.starsProgram = acquireProgram(
    context,
    starsFragmentSource,
    globe,
    undefined,
    undefined,
    undefined,
    starsVertexSource,
    starAttributeLocations,
  );
  if (globe) {
    programs.diffuseIrradianceProgram = acquireProgram(
      context,
      diffuseIrradianceFragmentSource,
      globe,
    );
  }
}

function acquireAerialProgram(context, globe, useLogDepth, withClouds) {
  const defines = withClouds ? [] : ["SCENEGIS_NO_CLOUDS"];
  if (useLogDepth) {
    defines.push("LOG_DEPTH", "LOG_DEPTH_READ_ONLY");
  }
  return acquireProgram(context, aerialFragmentSource, globe, defines);
}

function createResources(renderer, context, buffers, prepared) {
  const candidate = prepared ?? {};
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  const withClouds = !defined(prepared) && defined(buffers.cloudShape);
  try {
    if (!defined(prepared)) {
      // Explicit generation replacement validates both encodings before swapping.
      acquireAtmospherePrograms(context, globe, candidate);
      candidate.aerialProgram = acquireAerialProgram(
        context,
        globe,
        false,
        withClouds,
      );
      candidate.aerialLogDepthProgram = acquireAerialProgram(
        context,
        globe,
        true,
        withClouds,
      );
      for (const program of Object.values(candidate)) {
        program._bind();
      }
    }
    candidate.vertexBuffer = Buffer.createVertexBuffer({
      context,
      typedArray: fullscreenQuad,
      usage: BufferUsage.STATIC_DRAW,
    });
    candidate.vertexArray = new VertexArray({
      context,
      attributes: [
        {
          index: attributeLocations.position,
          vertexBuffer: candidate.vertexBuffer,
          componentsPerAttribute: 2,
          componentDatatype: ComponentDatatype.FLOAT,
        },
      ],
    });
    // VertexArray owns its vertex buffers after successful construction.
    candidate.vertexBuffer = undefined;
    candidate.transmittanceTexture = createTexture2D(
      context,
      256,
      64,
      buffers.transmittance,
    );
    candidate.scatteringTexture = createTexture3D(
      context,
      256,
      128,
      32,
      buffers.scattering,
    );
    candidate.irradianceTexture = createTexture2D(
      context,
      64,
      16,
      buffers.irradiance,
    );
    if (globe) {
      const original = candidate.irradianceTexture;
      candidate.irradianceTexture = createGlobeDirectionalIrradiance(
        context,
        candidate,
      );
      original.destroy();
      destroyResource(candidate.diffuseIrradianceProgram);
      candidate.diffuseIrradianceProgram = undefined;
    }
    const renderState = RenderState.fromCache({
      cull: { enabled: false },
      depthTest: { enabled: false },
      depthMask: false,
    });
    candidate.backgroundCommand = new DrawCommand({
      vertexArray: candidate.vertexArray,
      shaderProgram: candidate.backgroundProgram,
      uniformMap: renderer._uniformMap,
      renderState,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
    candidate.aerialCommand = new DrawCommand({
      vertexArray: candidate.vertexArray,
      shaderProgram: candidate.aerialProgram ?? candidate.aerialLogDepthProgram,
      uniformMap: renderer._uniformMap,
      renderState,
      primitiveType: PrimitiveType.TRIANGLE_STRIP,
      count: 4,
      owner: renderer,
    });
    if (withClouds) {
      Object.assign(
        candidate,
        createCloudResources(renderer, context, buffers, candidate.vertexArray),
      );
    }
    createStars(renderer, context, candidate);
  } catch (error) {
    destroyResources(candidate);
    throw error;
  }
  return candidate;
}

function updateFrustum(renderer, camera, jitter) {
  void camera.frustum.projectionMatrix;
  const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
  const perspective = renderer._frame.projection === "perspective";
  renderer._perspective = perspective;
  const divisor = perspective ? frustum.near : 1.0;
  Cartesian4.fromElements(
    frustum.left / divisor,
    frustum.right / divisor,
    frustum.bottom / divisor,
    frustum.top / divisor,
    renderer._frustum,
  );
  Cartesian4.clone(renderer._frustum, renderer._cloudFrustum);
  Cartesian2.clone(Cartesian2.ZERO, renderer._cloudDepthOffset);
  if (defined(jitter)) {
    // Background/aerial rays follow geometry. Clouds retain their own stable
    // grid and address jittered scene depth through the explicit UV offset.
    Cartesian2.multiplyByScalar(jitter, 0.5, renderer._cloudDepthOffset);
    const planes = renderer._frustum;
    const x = jitter.x * (planes.y - planes.x) * 0.5;
    const y = jitter.y * (planes.w - planes.z) * 0.5;
    planes.x -= x;
    planes.y -= x;
    planes.z -= y;
    planes.w -= y;
  }
}

const sunFixedTransform = new Matrix3();
const sunInertialPosition = new Cartesian3();
const sunFixedPosition = new Cartesian3();
const moonInertialPosition = new Cartesian3();
const moonToObserver = new Cartesian3();
const moonToSun = new Cartesian3();
// Match SceneGISBrunetonAtmosphere.glsl: the source preset's spectral-to-sRGB
// factors share one photometric reference, not one normalization per channel.
// RGB Moonlight and caller-owned lights must divide by the converted solar RGB.
// Fixed daylight diffuse-white reference, shared with the atmosphere shader.
const luminanceUnit = 40000.0;
const solarIrradiance = new Cartesian3(
  (1.474 * 98242.786222) / luminanceUnit,
  (1.8504 * 69954.398112) / luminanceUnit,
  (1.91198 * 66475.012354) / luminanceUnit,
);
const moonFullPhaseIrradiance = new Cartesian3(0.12, 0.16, 0.22);
const sinNightStart = Math.sin((-6.0 * Math.PI) / 180.0);
const sinNightEnd = Math.sin((-12.0 * Math.PI) / 180.0);
const sinMoonHorizonEnd = Math.sin((3.0 * Math.PI) / 180.0);

function smoothStep01(value) {
  const t = Math.min(Math.max(value, 0.0), 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function computeGlobeSunDirection(time, result) {
  Transforms.computeIcrfToCentralBodyFixedMatrix(time, sunFixedTransform);
  Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(
    time,
    sunInertialPosition,
  );
  Matrix3.multiplyByVector(
    sunFixedTransform,
    sunInertialPosition,
    sunFixedPosition,
  );
  return Cartesian3.normalize(sunFixedPosition, result);
}

function updateGlobeCelestialAuthority(renderer, frameState, time) {
  if (
    defined(frameState.frameNumber) &&
    renderer._celestialFrameNumber === frameState.frameNumber &&
    renderer._celestialLight === renderer._scene.light &&
    renderer._celestialTimeValid &&
    JulianDate.equals(renderer._celestialTime, time)
  ) {
    return;
  }
  renderer._celestialFrameNumber = frameState.frameNumber;
  renderer._celestialLight = renderer._scene.light;
  JulianDate.clone(time, renderer._celestialTime);
  renderer._celestialTimeValid = true;
  computeGlobeSunDirection(time, renderer._sunDirection);
  Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(
    time,
    moonInertialPosition,
  );
  Matrix3.multiplyByVector(
    sunFixedTransform,
    moonInertialPosition,
    renderer._moonPosition,
  );
  Cartesian3.subtract(
    renderer._moonPosition,
    renderer._frame.surfacePosition,
    renderer._moonDirection,
  );
  Cartesian3.normalize(renderer._moonDirection, renderer._moonDirection);

  const sunUp = Cartesian3.dot(
    renderer._frame.vertical,
    renderer._sunDirection,
  );
  const nightFactor = smoothStep01(
    (sinNightStart - sunUp) / (sinNightStart - sinNightEnd),
  );
  const moonUp = Cartesian3.dot(
    renderer._frame.vertical,
    renderer._moonDirection,
  );
  const moonHorizonFactor = smoothStep01(moonUp / sinMoonHorizonEnd);
  Cartesian3.subtract(
    renderer._frame.surfacePosition,
    renderer._moonPosition,
    moonToObserver,
  );
  Cartesian3.subtract(sunFixedPosition, renderer._moonPosition, moonToSun);
  Cartesian3.normalize(moonToObserver, moonToObserver);
  Cartesian3.normalize(moonToSun, moonToSun);
  const phaseAngle = Math.acos(
    Math.min(Math.max(Cartesian3.dot(moonToObserver, moonToSun), -1.0), 1.0),
  );
  const moonPhase =
    (Math.sin(phaseAngle) + (Math.PI - phaseAngle) * Math.cos(phaseAngle)) /
    Math.PI;
  updatePrimaryLight(
    renderer,
    nightFactor,
    moonHorizonFactor,
    moonPhase,
    renderer._owner._celestialSunColor,
    renderer._owner._celestialSunIntensity,
  );
}

function updatePlanarCelestialAuthority(renderer) {
  const environment = renderer._world.environment;
  Cartesian3.clone(environment._effectiveSunDirection, renderer._sunDirection);
  Cartesian3.clone(
    environment._effectiveMoonDirection,
    renderer._moonDirection,
  );
  const nightFactor = smoothStep01(
    (sinNightStart - renderer._sunDirection.z) / (sinNightStart - sinNightEnd),
  );
  const moonHorizonFactor = smoothStep01(
    renderer._moonDirection.z / sinMoonHorizonEnd,
  );
  // Directional phase is independent of projected XY and camera orientation.
  const phaseAngle = Math.acos(
    Math.min(
      Math.max(
        -Cartesian3.dot(renderer._sunDirection, renderer._moonDirection),
        -1.0,
      ),
      1.0,
    ),
  );
  const moonPhase =
    (Math.sin(phaseAngle) + (Math.PI - phaseAngle) * Math.cos(phaseAngle)) /
    Math.PI;
  updatePrimaryLight(
    renderer,
    nightFactor,
    moonHorizonFactor,
    moonPhase,
    environment._sunColor,
    environment._sunIntensity,
  );
}

function updatePrimaryLight(
  renderer,
  nightFactor,
  moonHorizonFactor,
  moonPhase,
  sunColor,
  sunIntensity,
) {
  const moonContribution =
    nightFactor *
    moonHorizonFactor *
    moonPhase *
    renderer._owner._moonlightIntensity *
    (renderer._owner._showMoonlight ? 1.0 : 0.0);
  renderer._nightFactor = nightFactor;
  renderer._moonHorizonFactor = moonHorizonFactor;
  renderer._moonPhase = moonPhase;
  renderer._moonContribution = moonContribution;
  Cartesian3.multiplyByScalar(
    moonFullPhaseIrradiance,
    moonContribution,
    renderer._moonIrradiance,
  );
  const sunWeight = 1.0 - nightFactor;
  // Moonlight only enters after the Sun is below the reference horizon.
  // The single shadow direction follows that real source. Globe receivers
  // may still see the Sun at a different position or altitude.
  const useMoon = moonContribution > 0.0;
  renderer._secondarySunWeight = useMoon ? sunWeight : 0.0;
  if (useMoon) {
    Cartesian3.clone(renderer._moonDirection, renderer._primaryLightDirection);
    Cartesian3.divideComponents(
      renderer._moonIrradiance,
      solarIrradiance,
      renderer._primaryLightScale,
    );
    renderer._nativeLightColor.red = renderer._moonIrradiance.x;
    renderer._nativeLightColor.green = renderer._moonIrradiance.y;
    renderer._nativeLightColor.blue = renderer._moonIrradiance.z;
    renderer._nativeLightColor.alpha = 1.0;
    renderer._nativeLightIntensity = 1.0;
  } else {
    if (sunWeight > 0.0) {
      Cartesian3.clone(renderer._sunDirection, renderer._primaryLightDirection);
    }
    Cartesian3.fromElements(
      sunWeight,
      sunWeight,
      sunWeight,
      renderer._primaryLightScale,
    );
    if (sunWeight === 1.0) {
      Color.clone(sunColor, renderer._nativeLightColor);
      renderer._nativeLightIntensity = sunIntensity;
    } else {
      Color.multiplyByScalar(
        sunColor,
        sunIntensity * sunWeight,
        renderer._nativeLightColor,
      );
      renderer._nativeLightColor.alpha = 1.0;
      renderer._nativeLightIntensity = 1.0;
    }
  }
  renderer._primaryLightState.nativeIntensity = renderer._nativeLightIntensity;
  renderer._primaryLightState.moonContribution = moonContribution;
}

function updateFrame(renderer, scene, frameState, time) {
  const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  if (
    !defined(frameState.frameNumber) ||
    renderer._referenceFrameNumber !== frameState.frameNumber ||
    renderer._referenceWorld !== scene.world ||
    (globe && renderer._referenceEllipsoid !== scene.ellipsoid) ||
    !SceneGISAtmosphereReferenceFrame.matchesCamera(
      scene.camera,
      renderer._frame,
    )
  ) {
    SceneGISAtmosphereReferenceFrame.publish(
      { mode: renderer._mode, scene, world: renderer._world },
      renderer._frame,
      renderer._scratchFrame,
    );
    renderer._referenceFrameNumber = frameState.frameNumber;
    renderer._referenceWorld = scene.world;
    renderer._referenceEllipsoid = scene.ellipsoid;
    // Celestial horizon and lunar parallax depend on the observer's surface position.
    renderer._celestialFrameNumber = undefined;
  }
  updateFrustum(
    renderer,
    frameState.camera,
    scene.context.uniformState._sceneGISProjectionJitter,
  );
  if (globe) {
    const celestialTime = defined(time)
      ? time
      : renderer._celestialTimeValid
        ? renderer._celestialTime
        : frameState.time;
    updateGlobeCelestialAuthority(renderer, frameState, celestialTime);
  } else {
    updatePlanarCelestialAuthority(renderer);
  }
  const light = scene.light;
  const automatic =
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? renderer._owner._directionalLight
      : renderer._world.environment._light;
  renderer._customPrimaryLight =
    light instanceof DirectionalLight && light !== automatic;
  if (renderer._customPrimaryLight) {
    renderer._secondarySunWeight = 0.0;
    Cartesian3.normalize(light.direction, renderer._primaryLightDirection);
    Cartesian3.negate(
      renderer._primaryLightDirection,
      renderer._primaryLightDirection,
    );
    // The physical shader multiplies this scale by its converted solar RGB.
    // Preserve the caller's linear RGB irradiance before atmospheric attenuation.
    renderer._primaryLightScale.x =
      (light.color.red * light.intensity) / solarIrradiance.x;
    renderer._primaryLightScale.y =
      (light.color.green * light.intensity) / solarIrradiance.y;
    renderer._primaryLightScale.z =
      (light.color.blue * light.intensity) / solarIrradiance.z;
    Color.clone(light.color, renderer._nativeLightColor);
    renderer._nativeLightIntensity = light.intensity;
    renderer._primaryLightState.nativeIntensity = light.intensity;
  }
  const owner = renderer._owner;
  const wrappedDistance =
    (((owner._cloudTime * owner._cloudWindSpeed) % cloudTileMeters) +
      cloudTileMeters) %
    cloudTileMeters;
  renderer._cloudOffset.x =
    Math.sin(owner._cloudWindDirection) * wrappedDistance;
  renderer._cloudOffset.y =
    Math.cos(owner._cloudWindDirection) * wrappedDistance;
}

function isUnderground(renderer) {
  if (renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE) {
    return renderer._frame.altitude < 0.0;
  }
  const terrainHeight =
    renderer._world.getTerrainHeight(renderer._frame.cameraPosition) ?? 0.0;
  return renderer._frame.cameraPosition.z < terrainHeight;
}

function updateStarRotation(renderer, time) {
  const rotation = renderer._worldToStars;
  const environment = renderer._world?.environment;
  if (defined(environment) && environment.directionMode === "manual") {
    Matrix3.clone(Matrix3.IDENTITY, rotation);
    return;
  }
  Transforms.computeTemeToPseudoFixedMatrix(time, rotation);
  Matrix3.transpose(rotation, rotation);
  if (defined(environment)) {
    Cartesian3.fromRadians(
      environment.originLongitude,
      environment.originLatitude,
      0.0,
      undefined,
      renderer._starObserver,
    );
    Transforms.eastNorthUpToFixedFrame(
      renderer._starObserver,
      undefined,
      renderer._starEnuTransform,
    );
    Matrix4.getMatrix3(renderer._starEnuTransform, renderer._starEnuRotation);
    Matrix3.multiply(rotation, renderer._starEnuRotation, rotation);
  }
}

/**
 * A2 renderer and resource owner for the A1 advanced-environment slots.
 *
 * @private
 */
function SceneGISEnvironmentEffectsRenderer(options) {
  SceneGISEnvironmentEffectsPipeline.call(this);
  this._mode = options.mode;
  this._world = options.world;
  this._owner = options.owner;
  this._resources = undefined;
  this._pendingCloudResources = undefined;
  this._pendingAtmospherePrograms = undefined;
  this._bloomResources = undefined;
  this._worldToStars = Matrix3.clone(Matrix3.IDENTITY);
  this._starObserver = new Cartesian3();
  this._starEnuTransform = new Matrix4();
  this._starEnuRotation = new Matrix3();
  this._showAtmosphere = true;
  this._showAerialPerspective = true;
  this._showHeightFog = true;
  this._showClouds = true;
  this._cloudPassActive = false;
  this._getTranslucentSurfaceAerialTextureCount = () => {
    const aerial = forwardAerialProgram(this);
    if (!defined(aerial) || isUnderground(this)) {
      return 0;
    }
    // The surface already supplies transmittance and irradiance.
    return aerialUsesClouds(aerial) ? 3 : 1;
  };
  this._frame = SceneGISAtmosphereReferenceFrame.createSnapshot();
  this._scratchFrame = SceneGISAtmosphereReferenceFrame.createSnapshot();
  this._frustum = new Cartesian4();
  this._cloudFrustum = new Cartesian4();
  this._cloudDepthOffset = new Cartesian2();
  this._sunDirection = new Cartesian3();
  this._moonPosition = new Cartesian3();
  this._moonDirection = new Cartesian3();
  this._primaryLightDirection = new Cartesian3(1.0, 0.0, 0.0);
  this._primaryLightScale = new Cartesian3(1.0, 1.0, 1.0);
  this._customPrimaryLight = false;
  this._secondarySunWeight = 0.0;
  this._moonIrradiance = new Cartesian3();
  this._nativeLightColor = new Color();
  this._nativeLightIntensity = 2.0;
  this._nightFactor = 0.0;
  this._moonHorizonFactor = 0.0;
  this._moonPhase = 0.0;
  this._moonContribution = 0.0;
  this._celestialFrameNumber = undefined;
  this._celestialTime = new JulianDate();
  this._celestialTimeValid = false;
  this._planarLightEnvironment = undefined;
  this._primaryLightState = {
    direction: this._primaryLightDirection,
    scale: this._primaryLightScale,
    nativeColor: this._nativeLightColor,
    nativeIntensity: this._nativeLightIntensity,
    moonContribution: 0.0,
  };
  this._cloudOffset = new Cartesian2();
  this._planarCloudMaterialOrigin = new Cartesian2();
  this._planarShadowMaterialOrigin = new Cartesian2();
  this._perspective = true;
  this._hasCurrentGlobeDepth = true;
  this._inputColorTexture = undefined;
  this._depthTexture = undefined;
  this._bloomTexture = undefined;
  this._bloomDirection = new Cartesian2();
  this._sunViewportCoordinates = new Cartesian2(0.5, 0.5);
  this._sunLensVisible = false;
  this._bloomHalfPassState = undefined;
  this._bloomFullPassState = undefined;
  this._aerialPassState = undefined;
  this._cloudPassState = undefined;
  this._cloudResolvePassState = undefined;
  this._cloudColorTexture = undefined;
  this._cloudDistanceTexture = undefined;
  this._cloudLowColorTexture = undefined;
  this._cloudLowDistanceTexture = undefined;
  this._cloudHistoryColorTexture = undefined;
  this._cloudHistoryDistanceTexture = undefined;
  this._cloudHistoryValid = false;
  this._cloudHistoryReadIndex = 0;
  this._cloudHistorySnapshot = createCloudHistorySnapshot();
  this._cloudCameraDelta = new Cartesian3();
  this._shadowOrigin = new Cartesian3();
  this._shadowOriginDelta = new Cartesian3();
  this._shadowCameraRelative = new Cartesian3();
  this._cloudHistoryWeight = 0.0;
  this._cloudHistoryStationary = false;
  this._cloudHistoryReprojection = false;
  this._cloudHistoryDiagnostics = {
    stationary: false,
    mode: "invalid-spatial-only",
    compatibility: "structured-full-attachments",
    resetReason: "initial",
    historyValid: false,
    weight: 0.0,
  };
  this._cloudHistoryPendingResetReason = "initial";
  this._cloudBufferDimensions = new Cartesian2();
  this._globeShadowResources = undefined;
  this._pendingShadowPrograms = undefined;
  this._shadowCascadeIndex = 0;
  this._shadowCascadeCount = 0;
  this._shadowNear = 0.1;
  this._shadowFar = cloudShadowMaximumDistance;
  this._shadowMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
  this._shadowPreviousMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
  this._shadowInverseMatrices = [new Matrix4(), new Matrix4(), new Matrix4()];
  this._shadowIntervals = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  this._shadowCloudSupport = new Cartesian2();
  this._shadowCloudCasterActive = false;
  this._shadowCenters = [new Cartesian3(), new Cartesian3(), new Cartesian3()];
  this._shadowHalfSizes = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  this._shadowGridCenters = [
    new Cartesian2(),
    new Cartesian2(),
    new Cartesian2(),
  ];
  this._shadowSunLocal = new Cartesian3();
  this._shadowRayDirectionWorld = new Cartesian3();
  this._shadowLightRightWorld = new Cartesian3();
  this._shadowLightUpWorld = new Cartesian3();
  this._shadowRayDirection = new Cartesian3();
  this._shadowLightRight = new Cartesian3();
  this._shadowLightUp = new Cartesian3();
  this._shadowCameraLocal = new Cartesian3();
  this._shadowDirectionLocal = new Cartesian3();
  this._shadowRightLocal = new Cartesian3();
  this._shadowUpLocal = new Cartesian3();
  this._shadowScratch0 = new Cartesian3();
  this._shadowRadiiSquared = new Cartesian3();
  this._shadowGeodeticNormal = new Cartesian3();
  this._shadowEllipsoidSurface = new Cartesian3();
  this._shadowPassState = undefined;
  this._shadowHistorySnapshot = createShadowHistorySnapshot();
  this._globeLightingRecord = undefined;

  const that = this;
  this._uniformMap = {
    u_perspective: () => that._perspective,
    u_hasCurrentGlobeDepth: () => that._hasCurrentGlobeDepth,
    u_frustum: () => that._frustum,
    u_cloudDepthOffset: () => that._cloudDepthOffset,
    u_cameraDirection: () => that._frame.cameraDirection,
    u_cameraPosition: () => that._frame.cameraPosition,
    u_surfacePosition: () => that._frame.surfacePosition,
    u_cameraRight: () => that._frame.cameraRight,
    u_cameraUp: () => that._frame.cameraUp,
    u_east: () => that._frame.east,
    u_north: () => that._frame.north,
    u_vertical: () => that._frame.vertical,
    u_sunDirection: () => that._sunDirection,
    u_primaryLightDirection: () => that._primaryLightDirection,
    u_primaryLightScale: () => that._primaryLightScale,
    u_altitude: () => that._frame.altitude,
    u_baseHeight: () => that._frame.baseHeight,
    u_ellipsoidCenter: () => that._frame.ellipsoidCenter,
    u_ellipsoidRadii: () => that._frame.ellipsoidRadii,
    u_backgroundRadianceScale: () => that._owner._backgroundRadianceScale,
    u_starIntensity: () => that._owner._starIntensity,
    u_worldToStars: () => that._worldToStars,
    u_aerialRadianceScale: () => that._owner._aerialRadianceScale,
    u_aerialPerspectiveDistanceScale: () =>
      that._owner._aerialPerspectiveDistanceScale,
    u_surfaceRadianceScale: () => that._owner._surfaceRadianceScale,
    u_nightAmbientIntensity: () => that._owner._nightAmbientIntensity,
    u_showAerialPerspective: () => that._showAerialPerspective,
    u_showHeightFog: () => that._showHeightFog,
    u_showClouds: () => that._cloudPassActive,
    u_cloudCoverage: () => that._owner._cloudCoverage,
    u_cloudDensity: () => that._owner._cloudDensity,
    u_cloudBaseHeight: () => that._owner._cloudBaseHeight,
    u_cloudThickness: () => that._owner._cloudThickness,
    u_cloudOffset: () => that._cloudOffset,
    u_planarCloudMaterialOrigin: () =>
      planarCloudMaterialOrigin(
        that._frame.cameraPosition,
        that._planarCloudMaterialOrigin,
      ),
    u_planarShadowMaterialOrigin: () =>
      planarCloudMaterialOrigin(
        that._shadowOrigin,
        that._planarShadowMaterialOrigin,
      ),
    u_cloudRadianceScale: () => that._owner._cloudRadianceScale,
    u_cloudPreset: () => cloudPresetIndices[that._owner._cloudPreset],
    u_cloudTracePhased: () => that._owner._cloudQuality === "medium",
    u_cloudStbnSlice: () => {
      const phase = that._scene.frameState.frameNumber;
      const slice = ((phase % 64) + 64) % 64;
      return (slice + 0.5) / 64.0;
    },
    // Preserve the accepted Beer atlas phase independently of view reconstruction.
    u_cloudShadowStbnSlice: () => {
      const phase =
        that._mode === SceneGISAtmosphereReferenceFrame.GLOBE
          ? that._scene.frameState.frameNumber
          : Math.floor(that._owner._cloudTime * 60.0);
      const slice = ((phase % 64) + 64) % 64;
      return (slice + 0.5) / 64.0;
    },
    u_cloudPrimarySteps: () =>
      cloudQualityProfiles[that._owner._cloudQuality].primarySteps,
    u_cloudFineSteps: () =>
      cloudQualityProfiles[that._owner._cloudQuality].fineSteps,
    u_cloudSunSteps: () =>
      cloudQualityProfiles[that._owner._cloudQuality].sunSteps,
    u_cloudUseDetail: () =>
      cloudQualityProfiles[that._owner._cloudQuality].detail,
    u_sceneGISGlobeCloudTurbulence: () => that._owner._cloudQuality === "high",
    u_cloudBufferDimensions: () => that._cloudBufferDimensions,
    u_heightFogDensity: () => that._owner._heightFogDensity,
    u_heightFogHeightFalloff: () => that._owner._heightFogHeightFalloff,
    u_heightFogBaseHeight: () => that._owner._heightFogBaseHeight,
    u_heightFogStartDistance: () => that._owner._heightFogStartDistance,
    u_heightFogMaximumOpacity: () => that._owner._heightFogMaximumOpacity,
    u_heightFogInscatteringScale: () => that._owner._heightFogInscatteringScale,
    u_heightFogDirectionalInscatteringScale: () =>
      that._owner._heightFogDirectionalInscatteringScale,
    u_heightFogDirectionalInscatteringExponent: () =>
      that._owner._heightFogDirectionalInscatteringExponent,
    u_colorTexture: () => that._inputColorTexture,
    u_depthTexture: () => that._depthTexture,
    u_linearSceneDepth: () => that._linearSceneDepth === true,
    u_sceneDepthPerspective: () => that._perspective,
    u_sceneDepthFrustum: () => that._frustum,
    u_bloomTexture: () => that._bloomTexture,
    u_bloomDirection: () => that._bloomDirection,
    u_sunViewportCoordinates: () => that._sunViewportCoordinates,
    u_sunLensVisible: () => that._sunLensVisible,
    u_showBloom: () => that._owner._showBloom,
    u_showLensFlare: () => that._owner._showLensFlare,
    u_bloomThreshold: () => that._owner._bloomThreshold,
    u_bloomIntensity: () => that._owner._bloomIntensity,
    u_lensFlareIntensity: () => that._owner._lensFlareIntensity,
    u_transmittanceTexture: () => that._resources?.transmittanceTexture,
    u_scatteringTexture: () => that._resources?.scatteringTexture,
    u_irradianceTexture: () => that._resources?.irradianceTexture,
    u_cloudShapeTexture: () => that._resources?.cloudShapeTexture,
    u_cloudOccupancyTexture: () => that._resources?.cloudOccupancyTexture,
    u_cloudOccupancyAllPositive: () =>
      that._resources?.cloudOccupancyAllPositive,
    u_cloudDetailTexture: () => that._resources?.cloudDetailTexture,
    u_cloudWeatherTexture: () => that._resources?.cloudWeatherTexture,
    u_cloudTurbulenceTexture: () => that._resources?.cloudTurbulenceTexture,
    u_cloudStbnTexture: () => that._resources?.cloudStbnTexture,
    u_cloudLowColorTexture: () => that._cloudLowColorTexture,
    u_cloudLowDistanceTexture: () => that._cloudLowDistanceTexture,
    u_cloudHistoryColorTexture: () =>
      that._cloudHistoryColorTexture ?? that._cloudLowColorTexture,
    u_cloudHistoryDistanceTexture: () =>
      that._cloudHistoryDistanceTexture ?? that._cloudLowDistanceTexture,
    u_cloudHistoryValid: () => that._cloudHistoryValid,
    u_cloudHistoryWeight: () => that._cloudHistoryWeight,
    u_cloudHistoryReprojection: () => that._cloudHistoryReprojection,
    u_cloudPreviousPerspective: () =>
      that._cloudHistorySnapshot.projection === "perspective",
    u_cloudPreviousFrustum: () => that._cloudHistorySnapshot.frustum,
    u_cloudPreviousDepthOffset: () => that._cloudHistorySnapshot.depthOffset,
    u_cloudPreviousCameraPosition: () =>
      that._cloudHistorySnapshot.frame.cameraPosition,
    u_cloudCameraDelta: () => that._cloudCameraDelta,
    u_cloudPreviousCameraDirection: () =>
      that._cloudHistorySnapshot.frame.cameraDirection,
    u_cloudPreviousCameraRight: () =>
      that._cloudHistorySnapshot.frame.cameraRight,
    u_cloudPreviousCameraUp: () => that._cloudHistorySnapshot.frame.cameraUp,
    u_cloudPreviousEast: () => that._cloudHistorySnapshot.frame.east,
    u_cloudPreviousNorth: () => that._cloudHistorySnapshot.frame.north,
    u_cloudPreviousCloudOffset: () => that._cloudHistorySnapshot.cloudOffset,
    u_cloudColorTexture: () =>
      that._cloudColorTexture ?? that._resources?.transmittanceTexture,
    u_cloudDistanceTexture: () =>
      that._cloudDistanceTexture ?? that._resources?.transmittanceTexture,
    u_sceneGISCloudShadowAtlas: () =>
      that._globeShadowResources?.outputFramebuffer?.getColorTexture(0) ??
      that._resources?.transmittanceTexture,
    u_sceneGISCloudShadowCurrentTexture: () =>
      that._globeShadowResources?.currentFramebuffer.getColorTexture(0) ??
      that._resources?.transmittanceTexture,
    u_sceneGISCloudShadowDepthVelocityTexture: () =>
      that._globeShadowResources?.currentFramebuffer.getColorTexture(1) ??
      that._resources?.transmittanceTexture,
    u_sceneGISCloudShadowHistoryTexture: () => {
      const shadow = that._globeShadowResources;
      if (!defined(shadow)) {
        return that._resources?.transmittanceTexture;
      }
      return (
        shadow.historyReadIndex === 0
          ? shadow.historyFramebuffer0
          : shadow.historyFramebuffer1
      ).getColorTexture(0);
    },
    u_sceneGISCloudShadowResolution: () =>
      that._globeShadowResources?.resolution ?? 1,
    u_sceneGISCloudShadowHistoryValid: () =>
      that._globeShadowResources?.historyValid ?? false,
    u_sceneGISCloudShadowGridLatticeCompatible: () =>
      shadowGridLatticeCompatible(that),
    u_sceneGISCloudShadowMatrices: () => that._shadowMatrices,
    u_sceneGISCloudShadowPreviousMatrices: () => that._shadowPreviousMatrices,
    u_sceneGISCloudShadowPreviousCloudOffset: () =>
      that._shadowHistorySnapshot.valid
        ? that._shadowHistorySnapshot.cloudOffset
        : that._cloudOffset,
    u_sceneGISCloudShadowInverseMatrices: () => that._shadowInverseMatrices,
    u_sceneGISCloudShadowIntervals: () => that._shadowIntervals,
    u_sceneGISCloudShadowCascadeCount: () => that._shadowCascadeCount,
    u_sceneGISShowCloudShadows: () =>
      that._showClouds &&
      that.hasCloudResources() &&
      that._owner._showCloudShadows &&
      that._shadowCloudCasterActive,
    u_sceneGISShowCrepuscularRays: () =>
      that._showClouds &&
      that.hasCloudResources() &&
      that._owner._showCrepuscularRays &&
      that._shadowCloudCasterActive,
    u_sceneGISShadowSurfacePosition: () => that._frame.surfacePosition,
    u_sceneGISShadowEast: () => that._frame.east,
    u_sceneGISShadowNorth: () => that._frame.north,
    u_sceneGISShadowVertical: () => that._frame.vertical,
    u_sceneGISShadowSunDirection: () => that._primaryLightDirection,
    u_sceneGISPrimaryLightScale: () => that._primaryLightScale,
    u_sceneGISShadowCameraPosition: () => that._frame.cameraPosition,
    u_sceneGISCloudShadowCameraRelativePosition: () =>
      that._shadowCameraRelative,
    u_sceneGISShadowCloudTop: () => that._shadowCloudSupport.y,
    u_sceneGISShadowOrigin: () => that._shadowOrigin,
    u_sceneGISShadowOriginDelta: () => that._shadowOriginDelta,
    u_sceneGISShadowCascadeIndex: () => that._shadowCascadeIndex,
    u_sceneGISShadowRayCenter: () =>
      that._shadowCenters[that._shadowCascadeIndex],
    u_sceneGISShadowRayRight: () => that._shadowLightRightWorld,
    u_sceneGISShadowRayUp: () => that._shadowLightUpWorld,
    u_sceneGISShadowRayDirection: () => that._shadowRayDirectionWorld,
    u_sceneGISShadowHalfSize: () =>
      that._shadowHalfSizes[that._shadowCascadeIndex],
    u_sceneGISShadowHalfSizes: () => that._shadowHalfSizes,
    u_sceneGISShadowGridCenter: () =>
      that._shadowGridCenters[that._shadowCascadeIndex],
    u_sceneGISShadowGridCenters: () => that._shadowGridCenters,
    u_sceneGISShadowRayOffset: () => cloudShadowMaximumDistance,
    u_sceneGISShadowFootprint: () => {
      const halfSize = that._shadowHalfSizes[that._shadowCascadeIndex];
      const resolution = that._globeShadowResources?.resolution ?? 1;
      return (Math.max(halfSize.x, halfSize.y) * 2.0) / resolution;
    },
    u_sceneGISShadowSteps: () =>
      cloudQualityProfiles[that._owner._cloudQuality].shadowSteps,
  };
}

SceneGISEnvironmentEffectsRenderer.prototype = Object.create(
  SceneGISEnvironmentEffectsPipeline.prototype,
);
SceneGISEnvironmentEffectsRenderer.prototype.constructor =
  SceneGISEnvironmentEffectsRenderer;

Object.defineProperty(
  SceneGISEnvironmentEffectsRenderer.prototype,
  "needsSceneDepth",
  {
    get: function () {
      return (
        this.enabled &&
        defined(this._resources) &&
        (this._showAerialPerspective ||
          this._showHeightFog ||
          this._showClouds ||
          this._owner._showLensFlare)
      );
    },
  },
);

SceneGISEnvironmentEffectsRenderer.prototype.publishResources = function (
  context,
  buffers,
) {
  const candidate = createResources(this, context, buffers);
  this.cancelAtmospherePreparation();
  this.cancelCloudPreparation();
  const previous = this._resources;
  releasePagedColorPreparations(this);
  this._resources = candidate;
  this.invalidateCloudHistory("generation-replacement");
  destroyResources(previous);
};

SceneGISEnvironmentEffectsRenderer.prototype.cancelAtmospherePreparation =
  function () {
    destroyResources(this._pendingAtmospherePrograms);
    this._pendingAtmospherePrograms = undefined;
  };

SceneGISEnvironmentEffectsRenderer.prototype.currentAerialProgram =
  function () {
    if (!defined(this._scene)) {
      return undefined;
    }
    return this._scene.frameState.useLogDepth
      ? this._resources?.aerialLogDepthProgram
      : this._resources?.aerialProgram;
  };

SceneGISEnvironmentEffectsRenderer.prototype.prepareAtmosphereResources =
  function (context, buffers) {
    if (defined(this.currentAerialProgram())) {
      if (defined(this._pendingAtmospherePrograms)) {
        this.cancelAtmospherePreparation();
      }
      return true;
    }
    try {
      let programs = this._pendingAtmospherePrograms;
      if (!defined(programs)) {
        programs = {};
        this._pendingAtmospherePrograms = programs;
        const globe = this._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
        if (!defined(this._resources)) {
          acquireAtmospherePrograms(context, globe, programs);
        }
        const logDepth = this._scene.frameState.useLogDepth;
        programs[logDepth ? "aerialLogDepthProgram" : "aerialProgram"] =
          acquireAerialProgram(context, globe, logDepth, false);
      }
      if (preparePrograms(programs)) {
        this._pendingAtmospherePrograms = undefined;
        if (defined(this._resources)) {
          Object.assign(this._resources, programs);
        } else {
          this._resources = createResources(this, context, buffers, programs);
          this.invalidateCloudHistory("generation-replacement");
        }
        if (defined(this.currentAerialProgram())) {
          return true;
        }
      }
      this._scene.requestRender();
      return false;
    } catch (error) {
      this.cancelAtmospherePreparation();
      throw error;
    }
  };

SceneGISEnvironmentEffectsRenderer.prototype.hasCloudResources = function () {
  const resources = this._resources;
  return (
    this.hasCloudTextures() &&
    defined(
      this._scene.frameState.useLogDepth
        ? resources.cloudLogDepthProgram
        : resources.cloudProgram,
    )
  );
};

SceneGISEnvironmentEffectsRenderer.prototype.hasCloudTextures = function () {
  return defined(this._resources?.cloudShapeTexture);
};

SceneGISEnvironmentEffectsRenderer.prototype.cloudsReady = function () {
  return (
    this.hasCloudResources() &&
    ((!this._owner._showCloudShadows && !this._owner._showCrepuscularRays) ||
      defined(this._globeShadowResources))
  );
};

SceneGISEnvironmentEffectsRenderer.prototype.cancelCloudPreparation =
  function () {
    destroyResources(this._pendingCloudResources?.resources);
    this._pendingCloudResources = undefined;
  };

SceneGISEnvironmentEffectsRenderer.prototype.prepareCloudResources = function (
  context,
  buffers,
) {
  if (this.hasCloudResources()) {
    return true;
  }
  const useLogDepth = this._scene.frameState.useLogDepth;
  let pending = this._pendingCloudResources;
  try {
    if (!defined(pending)) {
      this.cancelAtmospherePreparation();
      pending = { useLogDepth, resources: {} };
      this._pendingCloudResources = pending;
      const globe = this._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
      const defines = useLogDepth ? ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"] : [];
      const suffix = useLogDepth ? "LogDepthProgram" : "Program";
      for (const [name, source] of [
        ["cloud", cloudFragmentSource],
        ["cloudResolve", cloudResolveFragmentSource],
        ["aerial", aerialFragmentSource],
      ]) {
        pending.resources[`${name}${suffix}`] = acquireProgram(
          context,
          source,
          globe,
          defines,
        );
      }
    }
    if (!preparePrograms(pending.resources)) {
      this._scene.requestRender();
      return false;
    }
    this._pendingCloudResources = undefined;
    const resources = this._resources;
    const candidate = this.hasCloudTextures()
      ? pending.resources
      : createCloudResources(
          this,
          context,
          buffers,
          resources.vertexArray,
          pending.resources,
        );
    const aerialKey = pending.useLogDepth
      ? "aerialLogDepthProgram"
      : "aerialProgram";
    destroyResource(resources[aerialKey]);
    Object.assign(resources, candidate);
    this.invalidateCloudHistory("cloud-resources");
    if (pending.useLogDepth !== useLogDepth) {
      this._scene.requestRender();
      return false;
    }
    return true;
  } catch (error) {
    this.cancelCloudPreparation();
    throw error;
  }
};

SceneGISEnvironmentEffectsRenderer.prototype.hasResources = function () {
  return defined(this._resources);
};

SceneGISEnvironmentEffectsRenderer.prototype.prepareGlobeLighting = function (
  frameState,
  time = frameState.time,
) {
  const globe = this._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
  updateFrame(this, this._scene, frameState, time);
  if (!defined(this._resources) || !this._owner._ready) {
    this.releaseGlobeLighting();
    return;
  }
  updateGlobeCloudShadowSupport(this);
  if (!globe) {
    Cartesian3.clone(this._frame.surfacePosition, this._shadowOrigin);
    this._shadowCloudCasterActive =
      this._shadowCloudCasterActive &&
      this._primaryLightDirection.z > 0.0 &&
      Cartesian3.maximumComponent(this._primaryLightScale) > 0.0;
  }
  Cartesian3.subtract(
    this._frame.cameraPosition,
    this._shadowOrigin,
    this._shadowCameraRelative,
  );
  let shadow;
  if (!this._owner._showCloudShadows && !this._owner._showCrepuscularRays) {
    cancelShadowPreparation(this);
  }
  if (
    this._showClouds &&
    this.hasCloudResources() &&
    (this._owner._showCloudShadows || this._owner._showCrepuscularRays)
  ) {
    const profile = cloudQualityProfiles[this._owner._cloudQuality];
    shadow = ensureGlobeShadowResources(
      this,
      frameState.context,
      profile.shadowResolution,
    );
  }
  if (defined(shadow)) {
    updateGlobeShadowCascades(
      this,
      frameState,
      cloudQualityProfiles[this._owner._cloudQuality],
    );
    shadow.historyValid = shadowHistoryContinuous(this);
    Cartesian3.subtract(
      this._shadowOrigin,
      this._shadowHistorySnapshot.shadowOrigin,
      this._shadowOriginDelta,
    );
    shadow.historyWriteIndex = 1 - shadow.historyReadIndex;
    shadow.outputFramebuffer =
      shadow.historyWriteIndex === 0
        ? shadow.historyFramebuffer0
        : shadow.historyFramebuffer1;
    if (!shadow.historyValid) {
      Cartesian3.clone(Cartesian3.ZERO, this._shadowOriginDelta);
      for (let cascade = 0; cascade < 3; cascade++) {
        Matrix4.clone(
          this._shadowMatrices[cascade],
          this._shadowPreviousMatrices[cascade],
        );
      }
    }
  } else {
    this._shadowCascadeCount = 0;
    this._shadowHistorySnapshot.valid = false;
  }
  this._skyReflections ??= new SceneGISSkyReflections(this);
  const record = Object.freeze({
    active: true,
    getTranslucentSurfaceAerialTextureCount:
      this._getTranslucentSurfaceAerialTextureCount,
    whiteBalance: this._owner._whiteBalance,
    skyReflections: this._skyReflections,
    atlasTexture:
      shadow?.outputFramebuffer.getColorTexture(0) ??
      frameState.context.defaultTexture,
    transmittanceTexture: this._resources.transmittanceTexture,
    irradianceTexture: this._resources.irradianceTexture,
    matrices: this._shadowMatrices,
    inverseMatrices: this._shadowInverseMatrices,
    intervals: this._shadowIntervals,
    cascadeCount: this._shadowCascadeCount,
    near: this._shadowNear,
    far: this._shadowFar,
    showCloudShadows:
      defined(shadow) &&
      this._showClouds &&
      this.hasCloudResources() &&
      this._owner._showCloudShadows &&
      this._shadowCloudCasterActive,
    showCrepuscularRays:
      defined(shadow) &&
      this._showClouds &&
      this.hasCloudResources() &&
      this._owner._showCrepuscularRays &&
      this._shadowCloudCasterActive,
    surfaceRadianceScale: this._owner._surfaceRadianceScale,
    nightAmbientIntensity: this._owner._nightAmbientIntensity,
    surfacePosition: this._frame.surfacePosition,
    east: this._frame.east,
    north: this._frame.north,
    vertical: this._frame.vertical,
    sunDirection: this._sunDirection,
    primaryLightDirection: this._primaryLightDirection,
    primaryLightScale: this._primaryLightScale,
    secondarySunWeight: this._secondarySunWeight,
    moonIrradiance: this._moonIrradiance,
    cameraPosition: this._frame.cameraPosition,
    cloudTop: this._shadowCloudSupport.y,
    cameraRelativePosition: this._shadowCameraRelative,
    shadowOrigin: this._shadowOrigin,
  });
  this._globeLightingRecord = record;
  if (globe) {
    frameState._sceneGISGlobeLighting = record;
  } else {
    frameState._sceneGISPlanarLighting = record;
    this._planarLightEnvironment = this._world.environment;
    this._planarLightEnvironment._setAdvancedLight(
      this,
      this._primaryLightState,
    );
  }
};

SceneGISEnvironmentEffectsRenderer.prototype.getPrimaryLightState =
  function () {
    return this._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? this._primaryLightState
      : undefined;
  };

SceneGISEnvironmentEffectsRenderer.prototype.releaseGlobeLighting =
  function () {
    if (defined(this._planarLightEnvironment)) {
      this._planarLightEnvironment._clearAdvancedLight(this);
      this._planarLightEnvironment = undefined;
    }
    if (
      defined(this._scene) &&
      this._scene.frameState._sceneGISPlanarLighting ===
        this._globeLightingRecord
    ) {
      this._scene.frameState._sceneGISPlanarLighting = undefined;
    }
    if (
      defined(this._scene) &&
      this._scene.frameState._sceneGISGlobeLighting ===
        this._globeLightingRecord
    ) {
      this._scene.frameState._sceneGISGlobeLighting = undefined;
    }
    this._globeLightingRecord = undefined;
    this._skyReflections = this._skyReflections?.destroy();
    this._shadowCascadeCount = 0;
    this._shadowHistorySnapshot.valid = false;
    destroyGlobeShadowResources(this);
  };

SceneGISEnvironmentEffectsRenderer.prototype.setShow = function (
  showAtmosphere,
  showAerialPerspective,
  showHeightFog,
  showClouds,
) {
  if (this._showClouds !== showClouds) {
    this.invalidateCloudHistory("show-clouds");
  }
  if (!showClouds) {
    this.cancelCloudPreparation();
    cancelShadowPreparation(this);
  }
  this._showAtmosphere = showAtmosphere;
  this._showAerialPerspective = showAerialPerspective;
  this._showHeightFog = showHeightFog;
  this._showClouds = showClouds;
};

SceneGISEnvironmentEffectsRenderer.prototype.invalidateCloudHistory = function (
  reason = "explicit",
) {
  this._cloudHistoryValid = false;
  this._cloudHistorySnapshot.valid = false;
  this._cloudHistoryWeight = 0.0;
  this._cloudHistoryStationary = false;
  this._cloudHistoryReprojection = false;
  this._cloudHistoryDiagnostics.stationary = false;
  this._cloudHistoryDiagnostics.mode = "invalid-spatial-only";
  this._cloudHistoryDiagnostics.resetReason = reason;
  this._cloudHistoryDiagnostics.historyValid = false;
  this._cloudHistoryDiagnostics.weight = 0.0;
  this._cloudHistoryPendingResetReason = reason;
};

SceneGISEnvironmentEffectsRenderer.prototype.renderBackground = function (
  frameState,
  passState,
) {
  if (!defined(this._resources)) {
    return;
  }
  if (!this._owner._validateRenderFrame()) {
    return;
  }
  updateFrame(this, this._scene, frameState);
  if (isUnderground(this)) {
    return;
  }
  const record =
    this._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? frameState._sceneGISGlobeLighting
      : frameState._sceneGISPlanarLighting;
  if (
    defined(record) &&
    record === this._globeLightingRecord &&
    (record.showCloudShadows || record.showCrepuscularRays)
  ) {
    const shadow = this._globeShadowResources;
    shadow.command.vertexArray = this._resources.vertexArray;
    shadow.resolveCommand.vertexArray = this._resources.vertexArray;
    shadow.clearCommand.framebuffer = shadow.currentFramebuffer.framebuffer;
    shadow.clearCommand.execute(frameState.context, passState);
    shadow.command.framebuffer = shadow.currentFramebuffer.framebuffer;
    if (!defined(this._shadowPassState)) {
      this._shadowPassState = new PassState(frameState.context);
      this._shadowPassState.viewport = new BoundingRectangle();
    }
    const viewport = this._shadowPassState.viewport;
    for (let cascade = 0; cascade < this._shadowCascadeCount; cascade++) {
      this._shadowCascadeIndex = cascade;
      viewport.x = (cascade % 2) * shadow.resolution;
      viewport.y = Math.floor(cascade / 2) * shadow.resolution;
      viewport.width = shadow.resolution;
      viewport.height = shadow.resolution;
      shadow.command.execute(frameState.context, this._shadowPassState);
    }
    viewport.x = 0;
    viewport.y = 0;
    viewport.width = shadow.resolution * 2;
    viewport.height = shadow.resolution * 2;
    shadow.resolveCommand.framebuffer = shadow.outputFramebuffer.framebuffer;
    shadow.resolveCommand.execute(frameState.context, this._shadowPassState);
    shadow.historyReadIndex = shadow.historyWriteIndex;
    shadow.historyValid = true;
    for (let cascade = 0; cascade < 3; cascade++) {
      Matrix4.clone(
        this._shadowMatrices[cascade],
        this._shadowPreviousMatrices[cascade],
      );
    }
    publishShadowHistorySnapshot(this);
  }
  if (this._showAtmosphere) {
    this._resources.backgroundCommand.execute(frameState.context, passState);
    if (
      this._owner._showStars &&
      this._owner._starIntensity > 0.0 &&
      this._perspective
    ) {
      updateStarRotation(this, frameState.time);
      this._resources.starsCommand.execute(frameState.context, passState);
    }
  }
};

function ensureAerialFramebuffer(renderer, context, width, height) {
  const current = renderer._resources.aerialFramebuffer;
  if (
    defined(current) &&
    !current.isDirty(
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    )
  ) {
    return current;
  }
  const candidate = new FramebufferManager({
    depth: false,
    depthStencil: false,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    pixelFormat: PixelFormat.RGBA,
  });
  try {
    candidate.update(
      context,
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
  } catch (error) {
    candidate.destroy();
    throw error;
  }
  renderer._resources.aerialFramebuffer = candidate;
  destroyResource(current);
  return candidate;
}

function ensureCloudFramebuffer(renderer, context, width, height) {
  const current = renderer._resources.cloudFramebuffer;
  if (
    defined(current) &&
    !current.isDirty(
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    )
  ) {
    return current;
  }
  const candidate = new FramebufferManager({
    colorAttachmentsLength: 2,
    depth: false,
    depthStencil: false,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    pixelFormat: PixelFormat.RGBA,
  });
  try {
    candidate.update(
      context,
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
  } catch (error) {
    candidate.destroy();
    throw error;
  }
  renderer._resources.cloudFramebuffer = candidate;
  destroyResource(current);
  return candidate;
}

function createCloudHistoryFramebuffer(context, width, height) {
  const candidate = new FramebufferManager({
    colorAttachmentsLength: 2,
    depth: false,
    depthStencil: false,
    pixelDatatype: PixelDatatype.HALF_FLOAT,
    pixelFormat: PixelFormat.RGBA,
  });
  try {
    candidate.update(
      context,
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
  } catch (error) {
    candidate.destroy();
    throw error;
  }
  return candidate;
}

function ensureCloudHistoryFramebuffers(renderer, context, width, height) {
  const first = renderer._resources.cloudHistoryFramebuffer0;
  const second = renderer._resources.cloudHistoryFramebuffer1;
  const firstClean =
    defined(first) &&
    !first.isDirty(
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
  const secondClean =
    defined(second) &&
    !second.isDirty(
      width,
      height,
      1,
      PixelDatatype.HALF_FLOAT,
      PixelFormat.RGBA,
    );
  if (firstClean && secondClean) {
    return;
  }
  let candidate0;
  let candidate1;
  try {
    candidate0 = createCloudHistoryFramebuffer(context, width, height);
    candidate1 = createCloudHistoryFramebuffer(context, width, height);
  } catch (error) {
    destroyResource(candidate0);
    destroyResource(candidate1);
    throw error;
  }
  renderer._resources.cloudHistoryFramebuffer0 = candidate0;
  renderer._resources.cloudHistoryFramebuffer1 = candidate1;
  destroyResource(first);
  destroyResource(second);
  renderer.invalidateCloudHistory("viewport-resize");
  renderer._cloudHistoryReadIndex = 0;
}

function cloudHistoryNumber(value) {
  if (!Number.isFinite(value)) {
    return value;
  }
  const scale = Math.abs(value) <= 1.0 ? 1.0e12 : 1.0e4;
  return Math.round(value * scale) / scale;
}

function createCloudHistorySnapshot() {
  return {
    valid: false,
    mode: undefined,
    projection: undefined,
    width: 0,
    height: 0,
    quality: undefined,
    preset: undefined,
    cloudBaseHeight: 0.0,
    cloudThickness: 0.0,
    cloudCoverage: 0.0,
    cloudDensity: 0.0,
    cloudWindDirection: 0.0,
    cloudWindSpeed: 0.0,
    cloudRadianceScale: 0.0,
    useLogDepth: false,
    cloudTime: 0.0,
    frustum: new Cartesian4(),
    depthOffset: new Cartesian2(),
    cloudOffset: new Cartesian2(),
    sunDirection: new Cartesian3(),
    primaryLightScale: new Cartesian3(),
    customPrimaryLight: false,
    frame: SceneGISAtmosphereReferenceFrame.createSnapshot(),
  };
}

function cloudHistoryLightDirection(renderer) {
  return renderer._primaryLightDirection;
}

function cloudHistoryNumbersEqual(left, right) {
  return cloudHistoryNumber(left) === cloudHistoryNumber(right);
}

function cloudHistoryVectorEqual(left, right) {
  return (
    cloudHistoryNumbersEqual(left.x, right.x) &&
    cloudHistoryNumbersEqual(left.y, right.y) &&
    cloudHistoryNumbersEqual(left.z, right.z)
  );
}

function cloudHistoryVectorFinite(value) {
  return (
    Number.isFinite(value.x) &&
    Number.isFinite(value.y) &&
    Number.isFinite(value.z)
  );
}

function cloudHistoryInputsFinite(renderer) {
  const frame = renderer._frame;
  const owner = renderer._owner;
  return (
    Number.isFinite(owner._cloudBaseHeight) &&
    Number.isFinite(owner._cloudThickness) &&
    Number.isFinite(owner._cloudCoverage) &&
    Number.isFinite(owner._cloudDensity) &&
    Number.isFinite(owner._cloudWindDirection) &&
    Number.isFinite(owner._cloudWindSpeed) &&
    Number.isFinite(owner._cloudRadianceScale) &&
    Number.isFinite(owner._cloudTime) &&
    Number.isFinite(frame.altitude) &&
    Number.isFinite(frame.baseHeight) &&
    Number.isFinite(renderer._cloudFrustum.x) &&
    Number.isFinite(renderer._cloudFrustum.y) &&
    Number.isFinite(renderer._cloudFrustum.z) &&
    Number.isFinite(renderer._cloudFrustum.w) &&
    cloudHistoryVectorFinite(frame.cameraPosition) &&
    cloudHistoryVectorFinite(frame.cameraDirection) &&
    cloudHistoryVectorFinite(frame.cameraUp) &&
    cloudHistoryVectorFinite(frame.cameraRight) &&
    cloudHistoryVectorFinite(frame.surfacePosition) &&
    cloudHistoryVectorFinite(frame.east) &&
    cloudHistoryVectorFinite(frame.north) &&
    cloudHistoryVectorFinite(frame.vertical) &&
    cloudHistoryVectorFinite(frame.ellipsoidCenter) &&
    cloudHistoryVectorFinite(frame.ellipsoidRadii) &&
    cloudHistoryVectorFinite(cloudHistoryLightDirection(renderer)) &&
    cloudHistoryVectorFinite(renderer._primaryLightScale) &&
    Number.isFinite(renderer._cloudOffset.x) &&
    Number.isFinite(renderer._cloudOffset.y)
  );
}

function cloudHistoryMaterialCompatible(renderer, width, height) {
  const snapshot = renderer._cloudHistorySnapshot;
  const owner = renderer._owner;
  const frame = renderer._frame;
  return (
    snapshot.valid &&
    snapshot.mode === renderer._mode &&
    snapshot.projection === frame.projection &&
    snapshot.width === width &&
    snapshot.height === height &&
    snapshot.quality === owner._cloudQuality &&
    snapshot.preset === owner._cloudPreset &&
    cloudHistoryNumbersEqual(
      snapshot.cloudBaseHeight,
      owner._cloudBaseHeight,
    ) &&
    cloudHistoryNumbersEqual(snapshot.cloudThickness, owner._cloudThickness) &&
    cloudHistoryNumbersEqual(snapshot.cloudCoverage, owner._cloudCoverage) &&
    cloudHistoryNumbersEqual(snapshot.cloudDensity, owner._cloudDensity) &&
    cloudHistoryNumbersEqual(
      snapshot.cloudWindDirection,
      owner._cloudWindDirection,
    ) &&
    cloudHistoryNumbersEqual(snapshot.cloudWindSpeed, owner._cloudWindSpeed) &&
    cloudHistoryNumbersEqual(
      snapshot.cloudRadianceScale,
      owner._cloudRadianceScale,
    ) &&
    snapshot.useLogDepth === renderer._scene.frameState.useLogDepth &&
    snapshot.frame.mode === frame.mode &&
    cloudHistoryNumbersEqual(snapshot.frame.baseHeight, frame.baseHeight) &&
    cloudHistoryVectorEqual(
      snapshot.frame.ellipsoidCenter,
      frame.ellipsoidCenter,
    ) &&
    cloudHistoryVectorEqual(snapshot.frame.ellipsoidRadii, frame.ellipsoidRadii)
  );
}

function cloudHistoryFrustumContinuous(renderer) {
  const previous = renderer._cloudHistorySnapshot.frustum;
  const current = renderer._cloudFrustum;
  const horizontalSpan = previous.y - previous.x;
  const verticalSpan = previous.w - previous.z;
  return (
    horizontalSpan > 0.0 &&
    verticalSpan > 0.0 &&
    Math.abs(current.x - previous.x) <=
      horizontalSpan * cloudHistoryMaximumFrustumChange &&
    Math.abs(current.y - previous.y) <=
      horizontalSpan * cloudHistoryMaximumFrustumChange &&
    Math.abs(current.z - previous.z) <=
      verticalSpan * cloudHistoryMaximumFrustumChange &&
    Math.abs(current.w - previous.w) <=
      verticalSpan * cloudHistoryMaximumFrustumChange
  );
}

function cloudHistoryContinuityFailure(renderer, width, height) {
  const previous = renderer._cloudHistorySnapshot;
  const frame = renderer._frame;
  if (!cloudHistoryInputsFinite(renderer)) {
    return "nonfinite-input";
  }
  if (previous.projection !== frame.projection) {
    return "camera-projection";
  }
  if (!cloudHistoryMaterialCompatible(renderer, width, height)) {
    return "structured-compatibility";
  }
  if (!cloudHistoryAdvectionContinuous(renderer, previous)) {
    return "cloud-advection";
  }
  if (
    Cartesian3.dot(
      previous.sunDirection,
      cloudHistoryLightDirection(renderer),
    ) < cloudHistoryMinimumSunDot
  ) {
    return "sun-direction";
  }
  // A normal clock tick changes celestial irradiance continuously at twilight.
  // Authored lighting and discontinuous celestial changes still reject history.
  const lightEnergyContinuous = renderer._customPrimaryLight
    ? cloudHistoryVectorEqual(
        previous.primaryLightScale,
        renderer._primaryLightScale,
      )
    : Cartesian3.equalsEpsilon(
        previous.primaryLightScale,
        renderer._primaryLightScale,
        cloudHistoryRelativeCelestialEnergyStep,
        cloudHistoryAbsoluteCelestialEnergyStep,
      );
  if (
    previous.customPrimaryLight !== renderer._customPrimaryLight ||
    !lightEnergyContinuous
  ) {
    return "primary-light-energy";
  }
  if (
    Cartesian3.distance(previous.frame.cameraPosition, frame.cameraPosition) >
    cloudHistoryMaximumTranslation
  ) {
    return "camera-translation";
  }
  if (
    Cartesian3.dot(previous.frame.cameraDirection, frame.cameraDirection) <
      cloudHistoryMinimumOrientationDot ||
    Cartesian3.dot(previous.frame.cameraUp, frame.cameraUp) <
      cloudHistoryMinimumOrientationDot
  ) {
    return "camera-orientation";
  }
  if (!cloudHistoryFrustumContinuous(renderer)) {
    return "camera-frustum";
  }
  return undefined;
}

function cloudHistoryGeometryStationary(renderer) {
  const previous = renderer._cloudHistorySnapshot;
  const frame = renderer._frame;
  return (
    renderer._owner._cloudTime === previous.cloudTime &&
    renderer._cloudOffset.x === previous.cloudOffset.x &&
    renderer._cloudOffset.y === previous.cloudOffset.y &&
    renderer._cloudFrustum.x === previous.frustum.x &&
    renderer._cloudFrustum.y === previous.frustum.y &&
    renderer._cloudFrustum.z === previous.frustum.z &&
    renderer._cloudFrustum.w === previous.frustum.w &&
    cloudHistoryVectorEqual(
      frame.cameraPosition,
      previous.frame.cameraPosition,
    ) &&
    cloudHistoryVectorEqual(
      frame.cameraDirection,
      previous.frame.cameraDirection,
    ) &&
    cloudHistoryVectorEqual(frame.cameraUp, previous.frame.cameraUp) &&
    cloudHistoryVectorEqual(frame.cameraRight, previous.frame.cameraRight)
  );
}

function commitCloudHistorySnapshot(renderer, width, height) {
  const snapshot = renderer._cloudHistorySnapshot;
  const frame = renderer._frame;
  const owner = renderer._owner;
  snapshot.valid = true;
  snapshot.mode = renderer._mode;
  snapshot.projection = frame.projection;
  snapshot.width = width;
  snapshot.height = height;
  snapshot.quality = owner._cloudQuality;
  snapshot.preset = owner._cloudPreset;
  snapshot.cloudBaseHeight = owner._cloudBaseHeight;
  snapshot.cloudThickness = owner._cloudThickness;
  snapshot.cloudCoverage = owner._cloudCoverage;
  snapshot.cloudDensity = owner._cloudDensity;
  snapshot.cloudWindDirection = owner._cloudWindDirection;
  snapshot.cloudWindSpeed = owner._cloudWindSpeed;
  snapshot.cloudRadianceScale = owner._cloudRadianceScale;
  snapshot.useLogDepth = renderer._scene.frameState.useLogDepth;
  snapshot.cloudTime = owner._cloudTime;
  Cartesian4.clone(renderer._cloudFrustum, snapshot.frustum);
  Cartesian2.clone(renderer._cloudDepthOffset, snapshot.depthOffset);
  Cartesian2.clone(renderer._cloudOffset, snapshot.cloudOffset);
  Cartesian3.clone(cloudHistoryLightDirection(renderer), snapshot.sunDirection);
  Cartesian3.clone(renderer._primaryLightScale, snapshot.primaryLightScale);
  snapshot.customPrimaryLight = renderer._customPrimaryLight;
  snapshot.frame.mode = frame.mode;
  snapshot.frame.projection = frame.projection;
  snapshot.frame.altitude = frame.altitude;
  snapshot.frame.baseHeight = frame.baseHeight;
  Cartesian3.clone(frame.cameraPosition, snapshot.frame.cameraPosition);
  Cartesian3.clone(frame.cameraDirection, snapshot.frame.cameraDirection);
  Cartesian3.clone(frame.cameraUp, snapshot.frame.cameraUp);
  Cartesian3.clone(frame.cameraRight, snapshot.frame.cameraRight);
  Cartesian3.clone(frame.surfacePosition, snapshot.frame.surfacePosition);
  Cartesian3.clone(frame.east, snapshot.frame.east);
  Cartesian3.clone(frame.north, snapshot.frame.north);
  Cartesian3.clone(frame.vertical, snapshot.frame.vertical);
  Cartesian3.clone(frame.ellipsoidCenter, snapshot.frame.ellipsoidCenter);
  Cartesian3.clone(frame.ellipsoidRadii, snapshot.frame.ellipsoidRadii);
}

function cloudHistoryFailureIsCameraCut(reason) {
  return (
    reason === "nonfinite-input" ||
    reason === "cloud-advection" ||
    reason === "sun-direction" ||
    reason === "camera-projection" ||
    reason === "camera-translation" ||
    reason === "camera-orientation" ||
    reason === "camera-frustum"
  );
}

function executeCloudResolve(renderer, context, depthTexture) {
  const width = depthTexture.width;
  const height = depthTexture.height;
  ensureCloudHistoryFramebuffers(renderer, context, width, height);
  const previousValid = renderer._cloudHistoryValid;
  const failure = previousValid
    ? cloudHistoryContinuityFailure(renderer, width, height)
    : (renderer._cloudHistoryPendingResetReason ?? "invalid-history");
  renderer._cloudHistoryValid = previousValid && !defined(failure);
  const geometryStationary =
    renderer._cloudHistoryValid && cloudHistoryGeometryStationary(renderer);
  const previous = renderer._cloudHistorySnapshot;
  renderer._cloudHistoryStationary =
    geometryStationary &&
    cloudHistoryVectorEqual(
      cloudHistoryLightDirection(renderer),
      previous.sunDirection,
    ) &&
    cloudHistoryVectorEqual(
      renderer._primaryLightScale,
      previous.primaryLightScale,
    );
  renderer._cloudHistoryWeight = renderer._cloudHistoryValid
    ? renderer._cloudHistoryStationary
      ? 0.9
      : 0.82
    : 0.0;
  renderer._cloudHistoryReprojection =
    renderer._cloudHistoryValid && !geometryStationary;
  // Subtract in CPU double precision before publishing large Planar motion.
  Cartesian3.subtract(
    renderer._frame.cameraPosition,
    renderer._cloudHistorySnapshot.frame.cameraPosition,
    renderer._cloudCameraDelta,
  );
  renderer._cloudHistoryDiagnostics.stationary =
    renderer._cloudHistoryStationary;
  renderer._cloudHistoryDiagnostics.mode = !renderer._cloudHistoryValid
    ? previousValid && cloudHistoryFailureIsCameraCut(failure)
      ? "camera-cut-spatial-only"
      : "invalid-spatial-only"
    : renderer._cloudHistoryStationary
      ? "exact-stationary-temporal"
      : renderer._cloudHistoryReprojection
        ? "continuous-reprojected"
        : "continuous-same-uv";
  if (!renderer._cloudHistoryValid) {
    renderer._cloudHistoryDiagnostics.resetReason = failure;
  }
  renderer._cloudHistoryDiagnostics.historyValid = renderer._cloudHistoryValid;
  renderer._cloudHistoryDiagnostics.weight = renderer._cloudHistoryWeight;
  const spatialOnly = !renderer._cloudHistoryValid;
  const writeIndex = spatialOnly ? 0 : 1 - renderer._cloudHistoryReadIndex;
  const readIndex = spatialOnly ? 1 : renderer._cloudHistoryReadIndex;
  const read =
    readIndex === 0
      ? renderer._resources.cloudHistoryFramebuffer0
      : renderer._resources.cloudHistoryFramebuffer1;
  const write =
    writeIndex === 0
      ? renderer._resources.cloudHistoryFramebuffer0
      : renderer._resources.cloudHistoryFramebuffer1;
  renderer._cloudHistoryColorTexture = read.getColorTexture(0);
  renderer._cloudHistoryDistanceTexture = read.getColorTexture(1);
  const command = renderer._resources.cloudResolveCommand;
  command.shaderProgram = renderer._scene.frameState.useLogDepth
    ? renderer._resources.cloudResolveLogDepthProgram
    : renderer._resources.cloudResolveProgram;
  command.framebuffer = write.framebuffer;
  if (!defined(renderer._cloudResolvePassState)) {
    renderer._cloudResolvePassState = new PassState(context);
    renderer._cloudResolvePassState.viewport = new BoundingRectangle();
  }
  const viewport = renderer._cloudResolvePassState.viewport;
  viewport.x = 0;
  viewport.y = 0;
  viewport.width = width;
  viewport.height = height;
  command.execute(context, renderer._cloudResolvePassState);
  renderer._cloudHistoryReadIndex = writeIndex;
  commitCloudHistorySnapshot(renderer, width, height);
  renderer._cloudHistoryValid = true;
  renderer._cloudHistoryPendingResetReason = undefined;
  renderer._cloudColorTexture = write.getColorTexture(0);
  renderer._cloudDistanceTexture = write.getColorTexture(1);
}

function executeCloudPass(renderer, context, depthTexture) {
  const owner = renderer._owner;
  if (
    renderer._showClouds &&
    renderer.hasCloudTextures() &&
    !renderer.hasCloudResources()
  ) {
    // Native depth selection may change after the controller update this frame.
    renderer._scene.requestRender();
  }
  if (
    !renderer._showClouds ||
    !renderer.hasCloudResources() ||
    owner._cloudDensity <= 0.0 ||
    owner._cloudThickness <= 0.0
  ) {
    renderer._cloudColorTexture = undefined;
    renderer._cloudDistanceTexture = undefined;
    renderer._cloudLowColorTexture = undefined;
    renderer._cloudLowDistanceTexture = undefined;
    renderer.invalidateCloudHistory("inactive-cloud-pass");
    renderer._cloudPassActive = false;
    return false;
  }
  const profile = cloudQualityProfiles[owner._cloudQuality];
  const scale =
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE
      ? (profile.globeScale ?? profile.scale)
      : profile.scale;
  const width = Math.max(1, Math.ceil(depthTexture.width * scale));
  const height = Math.max(1, Math.ceil(depthTexture.height * scale));
  const framebuffer = ensureCloudFramebuffer(renderer, context, width, height);
  renderer._depthTexture = depthTexture;
  renderer._cloudBufferDimensions.x = width;
  renderer._cloudBufferDimensions.y = height;
  const command = renderer._resources.cloudCommand;
  command.shaderProgram = renderer._scene.frameState.useLogDepth
    ? renderer._resources.cloudLogDepthProgram
    : renderer._resources.cloudProgram;
  command.framebuffer = framebuffer.framebuffer;
  if (!defined(renderer._cloudPassState)) {
    renderer._cloudPassState = new PassState(context);
    renderer._cloudPassState.viewport = new BoundingRectangle();
  }
  const viewport = renderer._cloudPassState.viewport;
  viewport.x = 0;
  viewport.y = 0;
  viewport.width = width;
  viewport.height = height;
  command.execute(context, renderer._cloudPassState);
  renderer._cloudLowColorTexture = framebuffer.getColorTexture(0);
  renderer._cloudLowDistanceTexture = framebuffer.getColorTexture(1);
  executeCloudResolve(renderer, context, depthTexture);
  renderer._cloudPassActive = true;
  return true;
}

function updateSunViewportCoordinates(renderer) {
  renderer._sunLensVisible = false;
  renderer._sunViewportCoordinates.x = 0.5;
  renderer._sunViewportCoordinates.y = 0.5;
  if (
    !renderer._perspective ||
    (renderer._mode === SceneGISAtmosphereReferenceFrame.PLANAR &&
      renderer._sunDirection.z <= 0.0)
  ) {
    return;
  }
  const forward = Cartesian3.dot(
    renderer._sunDirection,
    renderer._frame.cameraDirection,
  );
  if (!(forward > 0.0)) {
    return;
  }
  const planeX =
    Cartesian3.dot(renderer._sunDirection, renderer._frame.cameraRight) /
    forward;
  const planeY =
    Cartesian3.dot(renderer._sunDirection, renderer._frame.cameraUp) / forward;
  const width = renderer._frustum.y - renderer._frustum.x;
  const height = renderer._frustum.w - renderer._frustum.z;
  if (!(width > 0.0) || !(height > 0.0)) {
    return;
  }
  const x = (planeX - renderer._frustum.x) / width;
  const y = (planeY - renderer._frustum.z) / height;
  renderer._sunViewportCoordinates.x = Math.min(Math.max(x, 0.0), 1.0);
  renderer._sunViewportCoordinates.y = Math.min(Math.max(y, 0.0), 1.0);
  renderer._sunLensVisible = x >= 0.0 && x <= 1.0 && y >= 0.0 && y <= 1.0;
}

function updateBloomPassState(passState, context, width, height) {
  if (!defined(passState)) {
    passState = new PassState(context);
    passState.viewport = new BoundingRectangle();
  }
  passState.viewport.x = 0;
  passState.viewport.y = 0;
  passState.viewport.width = width;
  passState.viewport.height = height;
  return passState;
}

function executeBloom(renderer, context, colorTexture, depthTexture) {
  const resources = ensureBloomResources(
    renderer,
    context,
    colorTexture.width,
    colorTexture.height,
  );
  renderer._bloomHalfPassState = updateBloomPassState(
    renderer._bloomHalfPassState,
    context,
    resources.halfWidth,
    resources.halfHeight,
  );
  renderer._bloomFullPassState = updateBloomPassState(
    renderer._bloomFullPassState,
    context,
    resources.width,
    resources.height,
  );
  renderer._inputColorTexture = colorTexture;
  renderer._depthTexture = depthTexture;
  updateSunViewportCoordinates(renderer);
  try {
    resources.thresholdCommand.framebuffer =
      resources.thresholdFramebuffer.framebuffer;
    resources.thresholdCommand.execute(context, renderer._bloomHalfPassState);

    for (let octave = 0; octave < 3; ++octave) {
      // Six evenly spaced axes avoid a square finite-support footprint in either
      // world, with the same covariance and pass count as the 1/2/4 H/V schedule.
      const radius = Math.sqrt(7.0);
      const angle = (octave * Math.PI) / 6.0;
      const offsetX = radius * Math.cos(angle);
      const offsetY = radius * Math.sin(angle);
      renderer._bloomTexture =
        resources.thresholdFramebuffer.getColorTexture(0);
      renderer._bloomDirection.x = offsetX;
      renderer._bloomDirection.y = offsetY;
      resources.horizontalBlurCommand.framebuffer =
        resources.blurFramebuffer.framebuffer;
      resources.horizontalBlurCommand.execute(
        context,
        renderer._bloomHalfPassState,
      );

      renderer._bloomTexture = resources.blurFramebuffer.getColorTexture(0);
      renderer._bloomDirection.x = -offsetY;
      renderer._bloomDirection.y = offsetX;
      resources.verticalBlurCommand.framebuffer =
        resources.thresholdFramebuffer.framebuffer;
      resources.verticalBlurCommand.execute(
        context,
        renderer._bloomHalfPassState,
      );
    }

    renderer._bloomTexture = resources.thresholdFramebuffer.getColorTexture(0);
    resources.compositeCommand.framebuffer =
      resources.compositeFramebuffer.framebuffer;
    resources.compositeCommand.execute(context, renderer._bloomFullPassState);
    return resources.compositeFramebuffer.getColorTexture(0);
  } finally {
    renderer._inputColorTexture = undefined;
    renderer._depthTexture = undefined;
    renderer._bloomTexture = undefined;
  }
}

// Shared physical-light uniforms keep their material bindings. Scope private
// postprocess uniforms so a transparent material can use its own u_color, etc.
function forwardUniformName(name) {
  return name.startsWith("u_sceneGIS") || name === "u_nightAmbientIntensity"
    ? name
    : name.replace("u_", "u_sgForward_");
}

function isPagedPreparationMedium(renderer, medium) {
  return (
    renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE &&
    renderer._perspective &&
    renderer._showAerialPerspective &&
    renderer._owner._aerialPerspectiveDistanceScale > 0.0 &&
    renderer._frame.altitude >= 0.0 &&
    renderer._frame.altitude < 60000.0 &&
    !renderer._showClouds &&
    medium.defines.includes("SCENEGIS_NO_CLOUDS") &&
    medium.defines.includes("COMBINED_SCATTERING_TEXTURES") &&
    !medium.defines.includes("HAS_HIGHER_ORDER_SCATTERING_TEXTURE")
  );
}

function supportsPagedColorView(scene, context) {
  return (
    scene._hdr &&
    scene.mode === SceneMode.SCENE3D &&
    scene._view === scene._defaultView &&
    !scene._environmentState.useWebVR &&
    context.webgl2
  );
}

function getPagedColorReceiver(command) {
  const receiver = command.owner?._gpu;
  if (
    command.pass === Pass.GAUSSIAN_SPLATS &&
    receiver instanceof PagedRender &&
    receiver.va === command.vertexArray
  ) {
    return receiver;
  }
}

function canUsePagedColorRange(renderer, command) {
  const scene = renderer._scene;
  const context = scene.context;
  const passState = renderer._forwardPassState;
  const { passes } = scene.frameState;
  const viewport = command.renderState.viewport ?? passState.viewport;
  return (
    supportsPagedColorView(scene, context) &&
    passes.render &&
    !passes.offscreen &&
    !command.framebuffer &&
    !passState.scissorTest?.enabled &&
    !command.renderState.scissorTest.enabled &&
    passState.blendingEnabled !== false &&
    viewport?.x === 0 &&
    viewport.y === 0 &&
    viewport.width === context.drawingBufferWidth &&
    viewport.height === context.drawingBufferHeight
  );
}

// SGP-0008 executes the returned command. Cesium treats zero instances as a
// non-instanced draw, so an empty paged range must bypass Context.draw.
class EmptyPagedForwardCommand extends DrawCommand {
  execute() {}
}

// Surface batching also uses this selection before deferred lighting is ready.
function forwardAerialProgram(renderer) {
  if (!renderer.enabled) {
    return undefined;
  }
  const aerial = renderer.currentAerialProgram();
  if (
    !defined(aerial) ||
    !(
      renderer._showHeightFog ||
      renderer._showAerialPerspective ||
      renderer._showClouds
    ) ||
    !renderer._scene._environmentState.usePostProcess
  ) {
    return undefined;
  }
  return aerial;
}

SceneGISEnvironmentEffectsRenderer.prototype.beginTranslucency = function (
  passState,
) {
  const scene = this._scene;
  if (
    this._forwardActive ||
    !defined(forwardAerialProgram(this)) ||
    !scene._sceneGISDeferred?.ready
  ) {
    return;
  }
  const { globeDepth, sceneFramebuffer } = scene._view;
  const useGlobe = scene._environmentState.useGlobeDepthFramebuffer;
  const manager = useGlobe
    ? globeDepth.colorFramebufferManager
    : sceneFramebuffer._colorFramebuffer;
  const context = scene.context;
  if (useGlobe) {
    globeDepth.prepareColorTextures(context);
  } else {
    sceneFramebuffer.prepareColorTextures(context);
  }
  this._currentFrameDepthAvailable = true;
  const source = manager.getColorTexture(0);
  const result = this.executeHdr(
    context,
    source,
    manager.getDepthStencilTexture(),
    undefined,
    true,
  );
  if (source === result) {
    return;
  }
  const resources = this._resources;
  resources.transportCopy ??= context.createViewportQuadCommand(
    "uniform sampler2D u_scene; void main() { out_FragColor = texelFetch(u_scene, ivec2(gl_FragCoord.xy), 0); }",
    {
      uniformMap: {
        u_scene: () => resources.aerialFramebuffer.getColorTexture(0),
      },
      renderState: resources.aerialCommand.renderState,
    },
  );
  resources.transportCopy.execute(context, passState);
  this._forwardPassState = passState;
  this._forwardActive = true;
};

function usesForwardOit(source) {
  return source.fragmentShaderSource.defines.includes("SCENEGIS_OIT_MATERIAL");
}

function isForwardPremultiplied(blend, oit) {
  return !oit && blend.enabled && blend.functionSourceRgb === BlendFunction.ONE;
}

function isForwardAdditive(blend, oit) {
  return (
    !oit && blend.enabled && blend.functionDestinationRgb === BlendFunction.ONE
  );
}

function aerialUsesClouds(aerial) {
  return !aerial.fragmentShaderSource.defines.includes("SCENEGIS_NO_CLOUDS");
}

function forwardProgramKey(
  renderer,
  aerial,
  oit,
  premultiplied,
  additive,
  pagedColor,
) {
  const withClouds = aerialUsesClouds(aerial);
  return `sceneGIS_forward_atmosphere_${renderer._mode}_${withClouds}_${oit}_${premultiplied}_${additive}_${pagedColor}`;
}

function getForwardProgram(
  renderer,
  source,
  aerial,
  key,
  oit,
  premultiplied,
  additive,
  pagedColor,
) {
  const context = renderer._scene.context;
  let program = context.shaderCache.getDerivedShaderProgram(source, key);
  if (!program) {
    const fs = source.fragmentShaderSource.clone();
    const medium = aerial.fragmentShaderSource;
    if (premultiplied) {
      fs.defines.push("SCENEGIS_TRANSPORT_PREMULTIPLIED");
    }
    if (additive) {
      fs.defines.push("SCENEGIS_TRANSPORT_ADDITIVE");
    }
    fs.defines.push("SCENEGIS_FORWARD_RECEIVER");
    if (pagedColor) {
      fs.defines.push("SCENEGIS_PAGED_CAPTURE_COLOR");
    }
    if (!oit) {
      fs.sources = fs.sources.map((s) =>
        ShaderSource.replaceMain(s, "sceneGISMaterialMain"),
      );
      fs.sources.push(
        "void main() { sceneGISMaterialMain(); out_FragColor.rgb = sceneGISForwardAtmosphere(out_FragColor); }",
      );
    }
    fs.sources.unshift("vec3 sceneGISForwardAtmosphere(vec4 color);");
    // Append world-specific defines after the material's own sources. A
    // material's model and log-depth variants retain their original defines.
    for (const define of medium.defines) {
      const name = define.split(" ")[0];
      if (name === "LOG_DEPTH" || name === "LOG_DEPTH_READ_ONLY") {
        continue;
      }
      fs.sources.push(`#ifndef ${name}\n#define ${define}\n#endif`);
    }
    for (const library of medium.sources) {
      let part = library.replace(/\bu_\w+/g, forwardUniformName);
      if (library === aerialFragmentSource) {
        part = ShaderSource.replaceMain(
          part,
          "sceneGISEvaluateForwardMedium",
        ).replaceAll("out_FragColor", "sceneGISForwardScatter");
      }
      fs.sources.push(part);
    }

    program = context.shaderCache.createDerivedShaderProgram(source, key, {
      vertexShaderSource: source.vertexShaderSource,
      fragmentShaderSource: fs,
      attributeLocations: source._attributeLocations,
    });
  }
  return program;
}

// Follow existing parent links back to this scene rather than scanning its collections.
function findVisibleScenePath(primitive, root, visited = new Set()) {
  if (primitive === root) {
    return root.show ? [] : undefined;
  }
  if (visited.has(primitive)) {
    return undefined;
  }
  visited.add(primitive);
  for (const { collection } of Object.values(
    primitive._external?._composites ?? {},
  )) {
    if (!collection.show) {
      continue;
    }
    const path = findVisibleScenePath(collection, root, visited);
    if (path) {
      path.push({ collection, primitive });
      return path;
    }
  }
}

// Revisit the parent links when this visible path disappears or becomes hidden.
function watchVisibleScenePath(owner, root, path, onRemoved) {
  let listeners;

  function stop() {
    const previous = listeners;
    listeners = undefined;
    for (const unsubscribe of previous ?? []) {
      unsubscribe();
    }
  }

  function refresh() {
    stop();
    path = findVisibleScenePath(owner, root);
    if (!path) {
      onRemoved();
      return false;
    }
    watch();
    return true;
  }

  function watch() {
    const current = path.map(({ collection, primitive }) =>
      collection.primitiveRemoved.addEventListener((removed) => {
        // Event can still invoke subscriptions removed during this notification.
        if (listeners === current && removed === primitive) {
          refresh();
        }
      }),
    );
    listeners = current;
  }

  watch();
  return {
    stop,
    remainsAttached() {
      return (
        !!listeners &&
        (path.every(({ collection }) => collection.show) || refresh())
      );
    },
  };
}

const parallelPagedColorSupport = new WeakMap();
const pagedColorPollWindow = 2000;

function canPreparePagedColor(renderer, context, aerial) {
  const scene = renderer._scene;
  return (
    renderer.enabled &&
    aerial &&
    scene.camera.frustum instanceof PerspectiveFrustum &&
    !scene.logarithmicDepthBuffer &&
    !scene.frameState.useLogDepth &&
    isPagedPreparationMedium(renderer, aerial.fragmentShaderSource) &&
    supportsPagedColorView(scene, context)
  );
}

function releasePagedColorPreparations(renderer) {
  for (const preparation of renderer._pagedColorPreparations ?? []) {
    preparation.release();
  }
}

SceneGISEnvironmentEffectsRenderer.prototype._startPagedColorPreparation =
  function (owner, frame) {
    const scene = this._scene;
    const context = frame.context;
    const aerial = this.currentAerialProgram();
    if (!canPreparePagedColor(this, context, aerial)) {
      return;
    }

    let supported = parallelPagedColorSupport.get(context);
    if (supported === undefined) {
      supported = !!context._gl.getExtension("KHR_parallel_shader_compile");
      parallelPagedColorSupport.set(context, supported);
    }
    if (!supported) {
      return;
    }
    const root = scene.primitives;
    const path = findVisibleScenePath(owner, root);
    if (!path) {
      return;
    }

    owner._firstColorPreparationAttempted = true;
    let base;
    let forward;
    try {
      base = acquirePagedColorProgram(context, owner._asset?.spec.shDegree);
      const hdr = DerivedCommand.createHdrCommand(
        new DrawCommand({ shaderProgram: base }),
        context,
      ).command.shaderProgram;
      const blend = BlendingState.PRE_MULTIPLIED_ALPHA_BLEND;
      const oit = usesForwardOit(hdr);
      const premultiplied = isForwardPremultiplied(blend, oit);
      const additive = isForwardAdditive(blend, oit);
      const key = forwardProgramKey(
        this,
        aerial,
        oit,
        premultiplied,
        additive,
        true,
      );
      forward = getForwardProgram(
        this,
        hdr,
        aerial,
        key,
        oit,
        premultiplied,
        additive,
        true,
      );
    } catch {
      // The original draw remains responsible for errors in its actual program.
      base?.destroy();
      return;
    }

    const renderer = this;
    const preparations = (this._pagedColorPreparations ??= new Set());
    const deadline = performance.now() + pagedColorPollWindow;
    let forwardReady = false;
    let active = true;

    function release() {
      if (!active) {
        return;
      }
      active = false;
      stopChecking();
      membership.stop();
      preparations.delete(preparation);
      owner._firstColorPreparation = undefined;
      if (!context.isDestroyed()) {
        base.destroy();
      }
    }

    function prepareForward() {
      if (forwardReady || performance.now() >= deadline) {
        return;
      }
      try {
        forwardReady ||= forward._prepare();
      } catch {
        release();
      }
    }

    function poll() {
      if (!active || !membership.remainsAttached()) {
        return;
      }
      if (
        scene.context !== context ||
        context.isDestroyed() ||
        context._gl.isContextLost() ||
        scene._sceneGISEnvironmentEffectsPipeline !== renderer ||
        renderer.currentAerialProgram() !== aerial ||
        !canPreparePagedColor(renderer, context, aerial)
      ) {
        release();
        return;
      }
      prepareForward();
    }

    const preparation = { release };
    const membership = watchVisibleScenePath(owner, root, path, release);
    const stopChecking = scene.preUpdate.addEventListener(poll);
    preparations.add(preparation);
    owner._firstColorPreparation = preparation;
    prepareForward();
  };

SceneGISEnvironmentEffectsRenderer.prototype.forwardCommand = function (
  command,
) {
  if (!this._forwardActive) {
    return command;
  }
  const source = command.shaderProgram;
  const oit = usesForwardOit(source);
  const blend = command.renderState.blending;
  const premultiplied = isForwardPremultiplied(blend, oit);
  const additive = isForwardAdditive(blend, oit);
  const cache = (this._forwardCommands ??= new WeakMap());
  let cached = cache.get(command);
  if (!cached) {
    cached = { command: new DrawCommand() };
    cache.set(command, cached);
  }
  const aerial = this.currentAerialProgram();
  const pagedReceiver = getPagedColorReceiver(command);
  const pagedColor = !!pagedReceiver;
  const key = forwardProgramKey(
    this,
    aerial,
    oit,
    premultiplied,
    additive,
    pagedColor,
  );
  if (cached.source !== source || cached.key !== key) {
    const program = getForwardProgram(
      this,
      source,
      aerial,
      key,
      oit,
      premultiplied,
      additive,
      pagedColor,
    );
    cached.source = source;
    cached.key = key;
    cached.program = program;
  }
  if (!cached.uniforms || cached.sourceUniforms !== command.uniformMap) {
    cached.sourceUniforms = command.uniformMap;
    this._forwardUniforms ??= Object.fromEntries(
      Object.entries(this._uniformMap).map(([name, value]) => [
        forwardUniformName(name),
        value,
      ]),
    );
    cached.uniforms = { ...this._forwardUniforms, ...command.uniformMap };
  }
  const range =
    pagedReceiver && canUsePagedColorRange(this, command)
      ? pagedReceiver.colorInstanceRange(
          command.instanceCount,
          this._scene.context.uniformState,
        )
      : undefined;
  const count = range ? range.end - range.start : command.instanceCount;
  const result =
    pagedReceiver && count === 0
      ? (cached.emptyPagedCommand ??= new EmptyPagedForwardCommand())
      : cached.command;
  const derived = DrawCommand.shallowClone(command, result);
  derived.instanceCount = count;
  if (range) {
    derived.vertexArray = range.vertexArray;
  }
  derived.shaderProgram = cached.program;
  derived.uniformMap = cached.uniforms;
  return derived;
};

SceneGISEnvironmentEffectsRenderer.prototype.executeHdr = function (
  context,
  colorTexture,
  depthTexture,
  idTexture,
  beforeTranslucency = false,
) {
  const bloomActive =
    !beforeTranslucency &&
    (this._owner._showBloom || this._owner._showLensFlare);
  if (
    (!this._showAerialPerspective &&
      !this._showHeightFog &&
      !this._showClouds &&
      !bloomActive) ||
    !defined(this._resources)
  ) {
    return colorTexture;
  }
  if (!this._owner._validateRenderFrame()) {
    return colorTexture;
  }
  updateFrame(this, this._scene, this._scene.frameState);
  this._hasCurrentGlobeDepth =
    this._mode !== SceneGISAtmosphereReferenceFrame.GLOBE ||
    this._currentFrameDepthAvailable;
  if (isUnderground(this)) {
    return colorTexture;
  }
  const aerialProgram = this.currentAerialProgram();
  if (!defined(aerialProgram)) {
    // The native depth mode may change after the controller update.
    this._scene.requestRender();
    return bloomActive
      ? executeBloom(this, context, colorTexture, depthTexture)
      : colorTexture;
  }
  void idTexture;
  const deferred = this._scene._sceneGISDeferred;
  this._linearSceneDepth = deferred?.ready === true;
  if (this._linearSceneDepth) {
    const temporal = this._scene._sceneGISTemporalAntialiasing?._state;
    if (temporal?.active && temporal.deferredCaptured) {
      depthTexture = temporal.depth.getColorTexture();
    } else if (this._scene.frameState._sceneGISWater?.finalDepth?.captured) {
      depthTexture =
        this._scene.frameState._sceneGISWater.finalDepth.depth.getColorTexture();
    } else if (
      this._scene.frameState._sceneGISWater?.ready &&
      !deferred._multiFrustum
    ) {
      // A single native depth buffer already contains the complete water surface.
      this._linearSceneDepth = false;
    } else {
      depthTexture = deferred.opaqueDepthTexture;
    }
  }
  if (this._forwardActive && !beforeTranslucency) {
    this._cloudColorTexture = undefined;
    this._cloudDistanceTexture = undefined;
    this._cloudPassActive = false;
    return bloomActive
      ? executeBloom(this, context, colorTexture, depthTexture)
      : colorTexture;
  }
  let cloudPassExecuted;
  let hdrTexture;
  try {
    cloudPassExecuted = executeCloudPass(this, context, depthTexture);
  } catch (error) {
    this._cloudColorTexture = undefined;
    this._cloudDistanceTexture = undefined;
    this._cloudPassActive = false;
    this.invalidateCloudHistory("cloud-pass-failure");
    this._depthTexture = undefined;
    throw error;
  }
  if (
    !cloudPassExecuted &&
    !this._showAerialPerspective &&
    !this._showHeightFog
  ) {
    return bloomActive
      ? executeBloom(this, context, colorTexture, depthTexture)
      : colorTexture;
  }
  const framebuffer = ensureAerialFramebuffer(
    this,
    context,
    colorTexture.width,
    colorTexture.height,
  );
  this._inputColorTexture = colorTexture;
  this._depthTexture = depthTexture;
  const command = this._resources.aerialCommand;
  command.shaderProgram = aerialProgram;
  command.framebuffer = framebuffer.framebuffer;
  if (!defined(this._aerialPassState)) {
    this._aerialPassState = new PassState(context);
    this._aerialPassState.viewport = new BoundingRectangle();
  }
  const viewport = this._aerialPassState.viewport;
  viewport.x = 0;
  viewport.y = 0;
  viewport.width = colorTexture.width;
  viewport.height = colorTexture.height;
  try {
    command.execute(context, this._aerialPassState);
  } finally {
    this._inputColorTexture = undefined;
    this._depthTexture = undefined;
    if (!beforeTranslucency) {
      this._cloudColorTexture = undefined;
      this._cloudDistanceTexture = undefined;
      this._cloudPassActive = false;
    }
    this._cloudLowColorTexture = undefined;
    this._cloudLowDistanceTexture = undefined;
    this._cloudHistoryColorTexture = undefined;
    this._cloudHistoryDistanceTexture = undefined;
  }
  hdrTexture = framebuffer.getColorTexture(0);
  if (bloomActive) {
    try {
      hdrTexture = executeBloom(this, context, hdrTexture, depthTexture);
    } finally {
      this._inputColorTexture = undefined;
      this._depthTexture = undefined;
      this._bloomTexture = undefined;
    }
  }
  return hdrTexture;
};

SceneGISEnvironmentEffectsRenderer.prototype.releaseResources = function () {
  releasePagedColorPreparations(this);
  this.cancelAtmospherePreparation();
  this.cancelCloudPreparation();
  this.releaseGlobeLighting();
  destroyResources(this._resources);
  destroyBloomResources(this._bloomResources);
  this._resources = undefined;
  this._bloomResources = undefined;
};

SceneGISEnvironmentEffectsRenderer.prototype.detach = function () {
  releasePagedColorPreparations(this);
  SceneGISEnvironmentEffectsPipeline.prototype.detach.call(this);
};

SceneGISEnvironmentEffectsRenderer.prototype.destroy = function () {
  this.releaseResources();
  return SceneGISEnvironmentEffectsPipeline.prototype.destroy.call(this);
};

export default SceneGISEnvironmentEffectsRenderer;
export { createProgram as createEnvironmentEffectsProgramForSpecs };
