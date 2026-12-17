import Buffer from "../../../../Renderer/Buffer.js";
import BufferUsage from "../../../../Renderer/BufferUsage.js";
import BoundingRectangle from "../../../../Core/BoundingRectangle.js";
import ComponentDatatype from "../../../../Core/ComponentDatatype.js";
import defined from "../../../../Core/defined.js";
import BlendingState from "../../../../Scene/BlendingState.js";
import DrawCommand from "../../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../../Renderer/Framebuffer.js";
import PixelDatatype from "../../../../Renderer/PixelDatatype.js";
import PixelFormat from "../../../../Core/PixelFormat.js";
import PrimitiveType from "../../../../Core/PrimitiveType.js";
import RenderState from "../../../../Renderer/RenderState.js";
import Sampler from "../../../../Renderer/Sampler.js";
import ShaderProgram from "../../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../../Renderer/ShaderSource.js";
import Texture from "../../../../Renderer/Texture.js";
import Texture3D from "../../../../Renderer/Texture3D.js";
import TextureMagnificationFilter from "../../../../Renderer/TextureMagnificationFilter.js";
import TextureMinificationFilter from "../../../../Renderer/TextureMinificationFilter.js";
import TextureWrap from "../../../../Renderer/TextureWrap.js";
import VertexArray from "../../../../Renderer/VertexArray.js";
import brunetonCommonSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonCommon.js";
import brunetonDefinitionsSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonDefinitions.js";
import brunetonRuntimeSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonRuntime.js";
import cloudShadowSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadows.js";
import transportSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISAtmosphereTransport.js";
import forwardSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISForwardAtmosphere.js";
import screenSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsAerialFS.js";
import atmosphereSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonAtmosphere.js";
import backgroundFragmentSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBackgroundFS.js";
import diffuseIrradianceFragmentSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeDiffuseIrradianceFS.js";
import starsFragmentSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsStarsFS.js";
import starsVertexSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsStarsVS.js";
import cloudFragmentSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudFS.js";
import cloudResolveFragmentSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudResolveFS.js";
import heightFogSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISExponentialHeightFog.js";
import globeHazeSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeCloudHaze.js";
import cloudOpticsSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudOptics.js";
import cloudMaterialSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeClouds.js";
import cloudMarchSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISVolumetricClouds.js";
import planarCloudTransportSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISPlanarCloudTransport.js";
import vertexSource from "../../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsVS.js";
import SceneGISAtmosphereReferenceFrame from "./Atmosphere/_SceneGISAtmosphereReferenceFrame.js";
import ScreenPass from "./_SceneGISEnvironmentScreenPass.js";

const globeCloudSource = [globeHazeSource, cloudMaterialSource].join("\n");
const cloudSource = [cloudOpticsSource, cloudMarchSource].join("\n");
const aerialFragmentSource = [transportSource, screenSource].join("\n");
const forwardFragmentSource = [transportSource, forwardSource].join("\n");

const { attributeLocations, linearSampler, createCommand, destroyResource } =
  ScreenPass;
const starAttributeLocations = {
  position: 0,
  starDirection: 1,
  starRadiance: 2,
};
const starCount = 4096;
const fullscreenQuad = new Float32Array([
  -1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, 1.0,
]);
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
  cloudLibrarySource = fragmentSource === aerialFragmentSource
    ? cloudOpticsSource
    : cloudSource,
  globeCloudLibrarySource = fragmentSource === aerialFragmentSource
    ? globeHazeSource
    : globeCloudSource,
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

  for (const key in programs) {
    if (Object.hasOwn(programs, key)) {
      ready = programs[key]._prepare() && ready;
    }
  }
  return ready;
}

// Only unpublished sets contain programs exclusively. Once linking succeeds,
// ownership transfers to the candidate, including rollback on allocation failure.
function releasePrograms(programs) {
  if (defined(programs)) {
    for (const program of Object.values(programs)) {
      destroyResource(program);
    }
  }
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
    candidate.cloudCommand = createCommand(
      renderer,
      candidate.cloudProgram ?? candidate.cloudLogDepthProgram,
      vertexArray,
      cloudUniformMap,
    );
    candidate.cloudResolveCommand = createCommand(
      renderer,
      candidate.cloudResolveProgram ?? candidate.cloudResolveLogDepthProgram,
      vertexArray,
      cloudUniformMap,
    );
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
    candidate.backgroundCommand = createCommand(
      renderer,
      candidate.backgroundProgram,
      candidate.vertexArray,
    );
    candidate.aerialCommand = createCommand(
      renderer,
      candidate.aerialProgram ?? candidate.aerialLogDepthProgram,
      candidate.vertexArray,
    );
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

/** Owns the published generation and candidate atmosphere and cloud programs. @private */
class SceneGISEnvironmentRenderResources {
  constructor(renderer) {
    this._renderer = renderer;
    this.current = undefined;
    this._pendingCloudResources = undefined;
    this._pendingAtmospherePrograms = undefined;
  }

  cancelAtmospherePreparation() {
    releasePrograms(this._pendingAtmospherePrograms);
    this._pendingAtmospherePrograms = undefined;
  }

  cancelCloudPreparation() {
    releasePrograms(this._pendingCloudResources?.resources);
    this._pendingCloudResources = undefined;
  }

  // Keep the old generation alive until borrowed vertex arrays are rebound.
  swap(candidate) {
    this.cancelAtmospherePreparation();
    this.cancelCloudPreparation();
    const previous = this.current;
    this.current = candidate;
    return previous;
  }

  release() {
    destroyResources(this.swap(undefined));
  }

  prepareAtmosphere(context, buffers) {
    const renderer = this._renderer;
    if (defined(renderer.currentAerialProgram())) {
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
        const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
        if (!defined(this.current)) {
          acquireAtmospherePrograms(context, globe, programs);
        }
        const logDepth = renderer._scene.frameState.useLogDepth;
        programs[logDepth ? "aerialLogDepthProgram" : "aerialProgram"] =
          acquireAerialProgram(context, globe, logDepth, false);
      }
      if (preparePrograms(programs)) {
        this._pendingAtmospherePrograms = undefined;
        if (defined(this.current)) {
          Object.assign(this.current, programs);
        } else {
          this.current = createResources(renderer, context, buffers, programs);
          renderer.invalidateCloudHistory("generation-replacement");
        }
        if (defined(renderer.currentAerialProgram())) {
          return true;
        }
      }
      renderer._scene.requestRender();
      return false;
    } catch (error) {
      this.cancelAtmospherePreparation();
      throw error;
    }
  }

  prepareClouds(context, buffers) {
    const renderer = this._renderer;
    if (renderer.hasCloudResources()) {
      if (defined(this._pendingCloudResources)) {
        this.cancelCloudPreparation();
      }
      return true;
    }
    const useLogDepth = renderer._scene.frameState.useLogDepth;
    let pending = this._pendingCloudResources;
    try {
      if (!defined(pending)) {
        this.cancelAtmospherePreparation();
        pending = { useLogDepth, resources: {} };
        this._pendingCloudResources = pending;
        const globe = renderer._mode === SceneGISAtmosphereReferenceFrame.GLOBE;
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
        renderer._scene.requestRender();
        return false;
      }
      this._pendingCloudResources = undefined;
      const resources = this.current;
      const candidate = renderer.hasCloudTextures()
        ? pending.resources
        : createCloudResources(
            renderer,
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
      renderer.invalidateCloudHistory("cloud-resources");
      if (pending.useLogDepth !== useLogDepth) {
        renderer._scene.requestRender();
        return false;
      }
      return true;
    } catch (error) {
      this.cancelCloudPreparation();
      throw error;
    }
  }
}

export default SceneGISEnvironmentRenderResources;
export {
  cloudSource,
  globeCloudSource,
  aerialFragmentSource,
  forwardFragmentSource,
  acquireProgram,
  createProgram,
  preparePrograms,
  releasePrograms,
  createResources,
  destroyResources,
};
