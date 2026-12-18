import Color from "../../../Core/Color.js";
import combine from "../../../Core/combine.js";
import destroyObject from "../../../Core/destroyObject.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import PrimitiveType from "../../../Core/PrimitiveType.js";
import ClearCommand from "../../../Renderer/ClearCommand.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import FramebufferManager from "../../../Renderer/FramebufferManager.js";
import Pass from "../../../Renderer/Pass.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import RenderState from "../../../Renderer/RenderState.js";
import ShaderBuilder from "../../../Renderer/ShaderBuilder.js";
import ShaderDestination from "../../../Renderer/ShaderDestination.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import ImageBasedLightingPipelineStage from "../../../Scene/Model/ImageBasedLightingPipelineStage.js";
import LightingPipelineStage from "../../../Scene/Model/LightingPipelineStage.js";
import ModelColorPipelineStage from "../../../Scene/Model/ModelColorPipelineStage.js";
import LightingModel from "../../../Scene/Model/LightingModel.js";
import SpecularEnvironmentCubeMap from "../../../Scene/SpecularEnvironmentCubeMap.js";
import StencilConstants from "../../../Scene/StencilConstants.js";
import StencilFunction from "../../../Scene/StencilFunction.js";
import StencilOperation from "../../../Scene/StencilOperation.js";
import baseMaterial from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredBaseMaterial.js";
import inputs from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredInputs.js";
import lighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredLighting.js";
import phongLighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPhongLighting.js";
import pointLighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPointLighting.js";
import planarLighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPlanarLighting.js";
import vectorLighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredVectorLighting.js";
import VectorEnvironmentResources from "../../Renderer/_private/_SceneGISVectorEnvironmentResources.js";
import globeLighting from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredGlobeLighting.js";
import globeOcean from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredGlobeOcean.js";
import restoreDepth from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredRestoreDepth.js";
import pickDepthSource from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPickDepth.js";
import globeSurfaceLighting from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeSurfaceLighting.js";
import brunetonDefinitions from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonDefinitions.js";
import brunetonCommon from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonCommon.js";
import brunetonRuntime from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonRuntime.js";
import brunetonAtmosphere from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonAtmosphere.js";
import cloudShadows from "../../../Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadows.js";
import depth from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAODepth.js";
import common from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOCommon.js";
import DeferredLayout from "./_SceneGISDeferredLayout.js";
import DeferredFixedGroups from "./_SceneGISDeferredFixedGroups.js";
import DeferredModelGroups, {
  releaseModelGroup,
} from "./_SceneGISDeferredModelGroups.js";
import GeometryLayout from "./_SceneGISDeferredGeometryLayout.js";
import MaterialProgram from "./_SceneGISDeferredMaterialProgram.js";
import shaderInfo from "./_SceneGISDeferredShaderInfo.js";
import VectorOverlays from "./_SceneGISDeferredVectorOverlays.js";
import PlanarVectorOverlays from "./_SceneGISPlanarVectorOverlays.js";
import Annotations from "./_SceneGISDeferredAnnotations.js";
import VectorSymbolOcclusion from "./_SceneGISVectorSymbolOcclusion.js";
import VectorSymbolPicking from "./_SceneGISVectorSymbolPicking.js";
import MaterialExtensions from "./_SceneGISDeferredMaterialExtensions.js";
import DepthFunction from "../../../Scene/DepthFunction.js";
import DeferredInverse from "./_SceneGISDeferredInverse.js";
import LightingMrt from "./_SceneGISLightingMrt.js";
import LightingPointColor from "./_SceneGISLightingPointColor.js";
import LightPasses from "./_SceneGISDeferredLightPasses.js";
import LightingPreparation from "./_SceneGISLightingPreparation.js";
import ShaderPreparation from "../../Renderer/_private/_SceneGISShaderPreparation.js";
import AmbientOcclusion from "./_SceneGISAmbientOcclusion.js";
import LocalLights from "./_SceneGISLocalLights.js";
import SurfaceWeather from "./_SceneGISSurfaceWeather.js";
import PlanarEnvironmentLighting from "./_SceneGISPlanarEnvironmentLighting.js";
import WaterFrame from "./_SceneGISWaterFrame.js";
import PointEDL from "./_SceneGISDeferredPointEDL.js";
import MaterialArray from "../../Renderer/_SceneGISMaterialArray.js";
import DeferredDebug from "./_SceneGISDeferredDebug.js";
import ReflectionProbes from "./_SceneGISReflectionProbes.js";

const { opaquePasses, classificationPasses, eligible } = DeferredLayout;

function executeVoxel(renderer, command, passState) {
  const context = renderer._scene.context;
  const cache = (renderer._voxelCommands ??= new WeakMap());
  let cached = cache.get(command);
  if (!cached) {
    cached = { command: new DrawCommand() };
    cache.set(command, cached);
  }
  const source = command.shaderProgram;
  const key = "sceneGIS_voxel_linear_depth";
  let shader = context.shaderCache.getDerivedShaderProgram(source, key);
  if (!shader) {
    const fs = source.fragmentShaderSource.clone();
    fs.defines.push("SCENEGIS_DEFERRED_VOXEL_DEPTH");
    shader = context.shaderCache.createDerivedShaderProgram(source, key, {
      vertexShaderSource: source.vertexShaderSource,
      fragmentShaderSource: fs,
      attributeLocations: source._attributeLocations,
    });
  }
  const derived = DrawCommand.shallowClone(command, cached.command);
  if (cached.sourceUniforms !== command.uniformMap) {
    cached.uniformMap = combine(command.uniformMap, {
      u_sceneGISVoxelDepth: () => {
        const scene = renderer._scene;
        const temporal = scene._sceneGISTemporalAntialiasing?._state;
        if (temporal?.active && temporal.deferredCaptured) {
          return temporal.depth.getColorTexture();
        }
        const water = scene.frameState._sceneGISWater?.finalDepth;
        return water?.captured
          ? water.depth.getColorTexture()
          : renderer.opaqueDepthTexture;
      },
    });
    cached.sourceUniforms = command.uniformMap;
  }
  derived.shaderProgram = shader;
  derived.uniformMap = cached.uniformMap;
  DeferredDebug.receiver(renderer._scene, derived).execute(context, passState);
}

function sharedState(scene) {
  return [
    scene._sceneGISScreenSpaceReflections?._state,
    scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion,
    scene._sceneGISScreenSpaceIndirectLighting?._state,
  ].find((state) => state?.mainActive);
}

function probeLighting(scene, group) {
  const { command, probeLayout } = group;
  if (!probeLayout?.count) {
    return command;
  }

  const variant = (group.probeVariant ??=
    ReflectionProbes.createDeferredVariant(
      scene,
      command.shaderProgram,
      probeLayout,
    ));
  const derived = DrawCommand.shallowClone(command, variant.command);
  if (variant.sourceUniforms !== command.uniformMap) {
    variant.sourceUniforms = command.uniformMap;
    variant.uniformMap = combine(variant.uniforms, command.uniformMap);
  }
  derived.shaderProgram = variant.program;
  derived.uniformMap = variant.uniformMap;
  return derived;
}

function detachGeometryFramebuffer(renderer) {
  renderer._framebuffer = renderer._framebuffer?.destroy();
  renderer._attachedDepth = undefined;
}

function releaseOwnedDepth(renderer) {
  const depth = renderer._depth;
  if (depth) {
    renderer._detachLinearDepth(depth.getColorTexture());
    depth.destroy();
    renderer._depth = undefined;
  }
}

function release(renderer) {
  renderer._lightingPreparation?.release();
  DeferredDebug.release(renderer);
  PointEDL.release(renderer);
  renderer._planarVectors?.destroy();
  renderer._planarVectors = undefined;
  renderer._vectorOverlays?.destroy();
  renderer._vectorOverlays = undefined;
  Annotations.release(renderer);
  VectorSymbolOcclusion.release(renderer);
  VectorSymbolPicking.release(renderer);
  WaterFrame.releaseFinalDepth(renderer._scene);
  renderer._inverse?.destroy();
  renderer._inverse = undefined;
  detachGeometryFramebuffer(renderer);
  renderer._source = undefined;
  renderer._globeBlend?.destroy();
  renderer._globeBlend = undefined;
  renderer._classificationView?.destroy();
  renderer._classificationView = undefined;
  renderer._classification?.destroy();
  renderer._classification = undefined;
  renderer._markUnclassified?.shaderProgram.destroy();
  renderer._markUnclassified = undefined;
  renderer._extensionView?.destroy();
  renderer._extensionView = undefined;
  renderer._extensions?.destroy();
  renderer._extensions = undefined;
  renderer._allocatedGeometry = undefined;
  renderer._raw?.destroy();
  renderer._raw = undefined;
  renderer._style?.destroy();
  renderer._style = undefined;
  renderer._ocean?.destroy();
  renderer._ocean = undefined;
  releaseOwnedDepth(renderer);
  renderer._linearDepth = undefined;
  renderer._copyDepth?.shaderProgram.destroy();
  renderer._copyDepth = undefined;
  renderer._restoreDepth?.shaderProgram.destroy();
  renderer._restoreDepth = undefined;
  renderer._pickDepthCopy?.shaderProgram.destroy();
  renderer._pickDepthCopy = undefined;
  renderer._waterColor?.destroy();
  renderer._waterColor = undefined;
  renderer._copyWater?.shaderProgram.destroy();
  renderer._copyWater = undefined;
  renderer._waterReady = false;
  renderer._modelGroups.release();
  renderer._globeBatches.clear();
  renderer._groups.length = 0;
  renderer._commands = new WeakMap();
  renderer._classificationCommands = new WeakMap();
  renderer._lightPasses.release();
  renderer._fixedGroups.release();
  renderer._active = renderer._ready = false;
  renderer.byteLength = 0;
}

function updateGeometryStorage(renderer, context, source, width, height) {
  renderer._raw ??= new MaterialArray(GeometryLayout.baseCount);
  const geometry = renderer._geometry;
  const { style, ocean, classification } = geometry.main;
  const styleChanged = (style !== undefined) !== !!renderer._style;
  const oceanChanged = (ocean !== undefined) !== !!renderer._ocean;
  const classificationChanged =
    (classification !== undefined) !== !!renderer._classification;
  const vector = renderer._vectorOverlays;
  let vectorTexture = vector?.raw.getColorTexture();
  const vectorChanged =
    vector?.raw.isDirty(width, height) ||
    renderer._allocatedVectorTarget !== vectorTexture ||
    renderer._allocatedVectorCombined !== vector?.combined;
  const rebuild =
    renderer._source !== source ||
    renderer._raw.isDirty(width, height) ||
    renderer._allocatedGeometry !== geometry ||
    styleChanged ||
    classificationChanged ||
    oceanChanged ||
    vectorChanged;
  if (rebuild) {
    renderer._source = undefined;
    detachGeometryFramebuffer(renderer);
    renderer._globeBlend?.destroy();
    renderer._globeBlend = undefined;
    renderer._classificationView?.destroy();
    renderer._classificationView = undefined;
    renderer._extensionView = renderer._extensionView?.destroy();
    vector?.raw.update(context, width, height);
    vectorTexture = vector?.raw.getColorTexture();
    renderer._raw.update(context, width, height);
    const extensionCount = geometry.extensionLayout.count;
    if (renderer._extensions?._colorAttachmentsLength !== extensionCount) {
      renderer._extensions?.destroy();
      renderer._extensions = undefined;
    }
    if (extensionCount) {
      renderer._extensions ??= new MaterialArray(extensionCount);
      renderer._extensions.update(context, width, height);
      renderer._extensionView = new Framebuffer({
        context,
        colorTextures: GeometryLayout.colorAttachments(geometry.replay, {
          extensions: renderer._extensions,
        }),
        depthStencilTexture: source.depthStencilTexture,
        destroyAttachments: false,
      });
    }
    if (style !== undefined) {
      renderer._style ??= new FramebufferManager({
        pixelDatatype: PixelDatatype.HALF_FLOAT,
      });
      renderer._style.update(context, width, height);
    } else {
      renderer._style?.destroy();
      renderer._style = undefined;
    }
    if (ocean !== undefined) {
      renderer._ocean ??= new FramebufferManager({
        pixelDatatype: PixelDatatype.HALF_FLOAT,
      });
      renderer._ocean.update(context, width, height);
    } else {
      renderer._ocean?.destroy();
      renderer._ocean = undefined;
    }
    if (classification !== undefined) {
      renderer._classification ??= new FramebufferManager({
        pixelDatatype: PixelDatatype.HALF_FLOAT,
      });
      renderer._classification.update(context, width, height);
      const overlay = renderer._classification.getColorTexture();
      renderer._classificationView = new Framebuffer({
        context,
        colorTextures: vectorTexture ? [overlay, vectorTexture] : [overlay],
        depthStencilTexture: source.depthStencilTexture,
        destroyAttachments: false,
      });
    } else {
      renderer._classification?.destroy();
      renderer._classification = undefined;
    }
  }
  const globe = renderer._fixedGroups.get("globe");
  if (globe && !renderer._globeBlend) {
    renderer._globeBlend = new Framebuffer({
      context,
      colorTextures: [renderer._raw.getColorTexture(0)],
      depthStencilTexture: source.depthStencilTexture,
      destroyAttachments: false,
    });
  } else if (!globe) {
    renderer._globeBlend?.destroy();
    renderer._globeBlend = undefined;
  }
  if (rebuild) {
    renderer._allocatedGeometry = geometry;
    renderer._allocatedVectorTarget = vectorTexture;
    renderer._allocatedVectorCombined = vector?.combined;
    renderer._source = source;
  }
}

function bindGeometryFramebuffer(renderer, depthStencilTexture, linearDepth) {
  if (renderer._framebuffer && renderer._attachedDepth === linearDepth) {
    return;
  }

  detachGeometryFramebuffer(renderer);
  try {
    const colors = GeometryLayout.colorAttachments(renderer._geometry.main, {
      raw: renderer._raw,
      extensions: renderer._extensions,
      style: renderer._style?.getColorTexture(),
      ocean: renderer._ocean?.getColorTexture(),
      classification: renderer._classification?.getColorTexture(),
      depth: linearDepth,
      vector: renderer._vectorOverlays?.raw.getColorTexture(),
    });
    renderer._framebuffer = new Framebuffer({
      context: renderer._scene.context,
      colorTextures: colors,
      depthStencilTexture,
      destroyAttachments: false,
    });
  } catch (error) {
    renderer._active = renderer._ready = false;
    throw error;
  }
  renderer._attachedDepth = linearDepth;
}

function allocate(renderer, manager) {
  const { context, frameState } = renderer._scene;
  const width = context.drawingBufferWidth;
  const height = context.drawingBufferHeight;
  const source = manager.framebuffer;
  updateGeometryStorage(renderer, context, source, width, height);
  if (!renderer._multiFrustum) {
    bindGeometryFramebuffer(renderer, source.depthStencilTexture);
  }
  renderer.byteLength =
    renderer._raw.texture.sizeInBytes +
    (renderer._extensions?.texture.sizeInBytes ?? 0) +
    width *
      height *
      ((renderer._hasStyleTarget ? 8 : 0) +
        (renderer._hasOcean ? 8 : 0) +
        (renderer._hasClassification ? 8 : 0) +
        (renderer._vectorOverlays ? 8 : 0)) +
    (renderer._planarVectors?.byteLength ?? 0);
  const logDepth = frameState.useLogDepth;
  if (!renderer._copyDepth || renderer._logDepth !== logDepth) {
    renderer._copyDepth?.shaderProgram.destroy();
    renderer._copyDepth = context.createViewportQuadCommand(
      new ShaderSource({
        defines: [
          "SCENEGIS_DEFERRED_SURFACE_DEPTH",
          ...(logDepth ? ["LOG_DEPTH_READ_ONLY"] : []),
        ],
        sources: [baseMaterial, depth],
      }),
      {
        uniformMap: {
          u_depth: () => renderer._source.depthStencilTexture,
          u_sceneGISDeferredBaseMaterial: () => renderer._raw.texture,
          u_sceneGISDeferredSkipGlobe: () => renderer._preservedGlobeDepth,
        },
      },
    );
    renderer._logDepth = logDepth;
  }
}

function createGroup(renderer, model, key, family, edl) {
  const scene = renderer._scene;
  const builder = new ShaderBuilder();
  const fragment = ShaderDestination.FRAGMENT;
  builder.setPositionAttribute("vec4", "position");
  builder.addVertexLines("void main() { gl_Position = position; }");
  builder.addDefine("HDR", undefined, fragment);
  builder.addDefine("SCENEGIS_DEFERRED_LIGHTING", undefined, fragment);
  builder.addDefine("SCENEGIS_GEOMETRY_SHADOW", undefined, fragment);
  builder.addFragmentLines([baseMaterial, inputs, common]);
  let materialUniforms;
  if (model) {
    for (const define of [
      "HAS_POINT_CLOUD_COLOR_STYLE",
      "PRIMITIVE_TYPE_POINTS",
      "USE_SPECULAR",
      "USE_CLEARCOAT",
      "USE_ANISOTROPY",
      "HAS_PRIMITIVE_OUTLINE",
    ]) {
      if (key.includes(define)) {
        builder.addDefine(define, undefined, fragment);
      }
    }
    if (key.includes("HAS_PRIMITIVE_OUTLINE")) {
      builder.addUniform("vec4", "model_outlineColor", fragment);
      if (renderer._extensionLayout.outlineInStyle) {
        builder.addDefine(
          "SCENEGIS_DEFERRED_OUTLINE_STYLE",
          undefined,
          fragment,
        );
      }
    }
    if (renderer._extensionLayout.count) {
      builder.addDefine("SCENEGIS_DEFERRED_EXTENSIONS", undefined, fragment);
      builder.addFragmentLines(
        MaterialExtensions.lightingSource(renderer._extensionLayout),
      );
    }
    const resources = {
      model,
      shaderBuilder: builder,
      _sceneGISDeferredLighting: true,
      uniformMap: {},
      renderStateOptions: {},
      alphaOptions: {},
      lightingOptions: {
        lightingModel: key.includes("LIGHTING_PBR")
          ? LightingModel.PBR
          : LightingModel.UNLIT,
      },
    };
    if (key.includes("HAS_NORMALS")) {
      builder.addDefine("HAS_NORMALS", undefined, fragment);
    }
    if (key.includes("USE_IBL_LIGHTING")) {
      ImageBasedLightingPipelineStage.process(
        resources,
        model,
        scene.frameState,
      );
    }
    LightingPipelineStage.process(resources, undefined, scene.frameState);
    if (key.includes("HAS_MODEL_COLOR")) {
      ModelColorPipelineStage.process(resources, model, scene.frameState);
    }
    if (key.includes("HAS_SELECTED_FEATURE_ID")) {
      builder.addDefine("SCENEGIS_DEFERRED_FEATURE_STYLE", undefined, fragment);
    }
    // Procedural IBL can finish between native model preparation and lighting
    // preparation. Pair this generated lighting variant with its own uniforms.
    materialUniforms = resources.uniformMap;
  } else if (family === "phong") {
    builder.addDefine("SCENEGIS_DEFERRED_PHONG_LIGHTING", undefined, fragment);
    if (key === "sun") {
      builder.addDefine("ONLY_SUN_LIGHTING", undefined, fragment);
    }
  } else if (family === "point") {
    builder.addDefine("SCENEGIS_DEFERRED_POINT_LIGHTING", undefined, fragment);
  } else if (family === "planar") {
    for (const define of key) {
      builder.addDefine(define, undefined, fragment);
    }
    if (key.includes("SCENEGIS_ADVANCED_LIGHTING")) {
      builder.addFragmentLines(PlanarEnvironmentLighting.source);
    }
  } else if (family === "vector") {
    for (const define of key) {
      builder.addDefine(define, undefined, fragment);
    }
    if (key.includes("SCENEGIS_VECTOR_ENVIRONMENT")) {
      builder.addFragmentLines(
        VectorEnvironmentResources.lightingSource(
          key.includes("SCENEGIS_GLOBE"),
        ),
      );
    }
  } else if (family === "globe") {
    builder.addDefine("SCENEGIS_DEFERRED_GLOBE_LIGHTING", undefined, fragment);
    for (const define of key) {
      builder.addDefine(define, undefined, fragment);
    }
    if (key.includes("SCENEGIS_DEFERRED_GLOBE_WATER")) {
      builder.addFragmentLines(globeOcean);
    }
    if (key.includes("SCENEGIS_GLOBE_SURFACE_LIGHTING")) {
      builder.addFragmentLines([
        brunetonDefinitions,
        brunetonCommon,
        brunetonRuntime,
        brunetonAtmosphere,
        cloudShadows,
        globeSurfaceLighting,
      ]);
    }
  } else {
    builder.addDefine("SCENEGIS_DEFERRED_PASSTHROUGH", undefined, fragment);
  }
  let lightingSource =
    family === "globe"
      ? globeLighting
      : family === "phong"
        ? phongLighting
        : family === "point"
          ? pointLighting
          : family === "planar"
            ? planarLighting
            : family === "vector"
              ? vectorLighting
              : lighting;
  if (edl) {
    builder.addDefine("SCENEGIS_DEFERRED_POINT_EDL", undefined, fragment);
    lightingSource = ShaderSource.replaceMain(
      lightingSource,
      "sceneGISPointLitMain",
    );
  }
  builder.addFragmentLines(lightingSource);
  if (edl) {
    builder.addFragmentLines(PointEDL.lighting);
  }
  const group = {
    id: -1,
    sourceUniforms: undefined,
    extensionKey: renderer._extensionLayout.key,
    edl,
    splitLighting: !!model && (!!edl || key.includes("USE_CLEARCOAT")),
  };
  const source = () => renderer._lightingInputs ?? renderer;
  group.uniforms = {
    u_sceneGISDeferredBaseMaterial: () => source()._raw.texture,
    u_sceneGISDeferredStyle: () => source()._style.getColorTexture(),
    u_sceneGISDeferredOcean: () => renderer._ocean.getColorTexture(),
    u_linearDepth: () => source()._linearDepth,
    u_sceneGISDeferredGroup: () => group.id,
  };
  group.uniforms.u_sceneGISExtensions = () => source()._extensions.texture;
  group.uniforms = combine(group.uniforms, materialUniforms);
  if (edl) {
    group.uniforms = PointEDL.uniforms(edl, group.uniforms);
  }
  if (family === "globe") {
    // The first tile in a group may be a loaded tile without a fill-color uniform.
    group.uniforms.u_fillHighlightColor = () => scene.globe.fillHighlightColor;
  }
  group.command = new DrawCommand({
    owner: renderer,
    vertexArray: scene.context.getViewportQuadVertexArray(),
    primitiveType: PrimitiveType.TRIANGLES,
    shaderProgram: builder.buildShaderProgram(scene.context),
    uniformMap: group.uniforms,
    renderState: RenderState.fromCache({ depthMask: false }),
    pass: Pass.OPAQUE,
  });
  group.pointColor = LightingPointColor.eligible(group.command);
  return group;
}

function prepareGroups(renderer, ranges, extensionLayout) {
  const scene = renderer._scene;
  const frameState = scene.frameState;
  const request = renderer._lightingPreparation;
  const probeFrame =
    request?.collection &&
    scene._view === scene._defaultView &&
    !frameState.passes.offscreen
      ? request.beginProbeFrame(frameState)
      : undefined;
  renderer._probeLightingFrame = probeFrame;
  const probeCount = ReflectionProbes.prepareDeferred(frameState);
  const iblSupported = SpecularEnvironmentCubeMap.isSupported(
    frameState.context,
  );
  renderer._extensionLayout = extensionLayout;
  renderer._hasInverseClassification =
    renderer._scene._environmentState.useInvertClassification &&
    ranges.some((range) => range.indices[Pass.CESIUM_3D_TILE] > 0);
  renderer._hasClassification =
    renderer._hasInverseClassification ||
    ranges.some((range) =>
      classificationPasses.some((pass) => range.indices[pass] > 0),
    );
  const modelGroups = renderer._modelGroups;
  modelGroups.begin();
  const modelFrame = {
    extensionKey: extensionLayout.key,
    frameState,
    probeFrame,
    probeCount,
    iblSupported,
    output: renderer._groups,
  };
  renderer._groups.length = 0;
  renderer._globeBatches.clear();
  renderer._hasOcean = false;
  let hasOceanFabric = false;
  let hasPassthrough = false;
  let hasPhong = false;
  let hasSunPhong = false;
  let hasPoint = false;
  let planarCommand;
  let planarDefines;
  let vectorCommand;
  let vectorDefines;
  let globeCommand;
  const globeDefines = new Set();
  for (const range of ranges) {
    for (const pass of opaquePasses) {
      for (let i = 0; i < range.indices[pass]; ++i) {
        const command = range.commands[pass][i];
        if (!eligible(command)) {
          continue;
        }
        const info = shaderInfo(renderer, command);
        renderer._hasClassification ||= info.modelVector;
        const edl = renderer._pointEDLOwners.get(command.owner);
        if (info.point && !edl) {
          hasPoint = true;
          continue;
        }
        if (info.vector) {
          if (!vectorCommand) {
            vectorCommand = command;
            vectorDefines = info.vectorDefines;
          }
          continue;
        }
        if (info.planar) {
          if (!planarCommand) {
            planarCommand = command;
            planarDefines = info.planarDefines;
          }
          continue;
        }
        if (info.globe) {
          if (info.pendingGlobeBranch) {
            throw new DeveloperError(
              `Deferred Globe material integration has not yet qualified ${info.pendingGlobeBranch}.`,
            );
          }
          globeCommand ??= command;
          renderer._hasClassification ||= info.globeVector;
          renderer._hasOcean ||= info.globeWater;
          hasOceanFabric ||= info.globeOceanFabric;
          renderer._globeBatches.set(
            command.owner,
            command.uniformMap.properties,
          );
          info.globeDefines.forEach((define) => globeDefines.add(define));
          continue;
        }
        if (info.phong) {
          if (info.sunPhong) {
            hasSunPhong = true;
          } else {
            hasPhong = true;
          }
          continue;
        }
        if (!info.model && !edl) {
          hasPassthrough = true;
          continue;
        }
        hasPassthrough ||= info.unlitOverlay && !edl;
        modelGroups.select(
          command.owner,
          info,
          edl,
          command.uniformMap,
          modelFrame,
        );
      }
    }
  }
  modelGroups.finish();
  const fixed = renderer._fixedGroups;
  const groups = renderer._groups;
  fixed.prepare(groups, hasPassthrough, hasPhong, hasPoint, hasSunPhong);
  fixed.prepareSurface(
    groups,
    "planar",
    planarDefines,
    planarCommand?.uniformMap,
  );
  fixed.prepareSurface(
    groups,
    "vector",
    vectorDefines,
    vectorCommand?.uniformMap,
  );
  if (globeCommand) {
    if (renderer._hasOcean) {
      globeDefines.add("SCENEGIS_DEFERRED_GLOBE_WATER");
    }
    if (hasOceanFabric) {
      globeDefines.add("SCENEGIS_DEFERRED_GLOBE_FABRIC");
    }
  }
  fixed.prepareSurface(
    groups,
    "globe",
    globeCommand ? [...globeDefines].sort() : undefined,
    globeCommand?.uniformMap,
  );
  renderer._hasStyleTarget = modelGroups.hasFeatureStyle || hasOceanFabric;
  renderer.groupCount = renderer._groups.length;
}

function splitLightingPasses(renderer, group, template, debug, directional) {
  const layouts = template?.splitLighting;
  const probes = group.probeLayout;
  const classification = renderer._hasClassification;
  if (
    !layouts ||
    !group.splitLighting ||
    probes?.count !== 2 ||
    !probes.radiance ||
    !probes.visibility ||
    !(debug || classification)
  ) {
    return;
  }
  const ao = renderer._scene.postProcessStages.ambientOcclusion;
  if (!(directional ?? ao._sceneGISAmbientOcclusion.directionalReady)) {
    return group.edl && debug && classification ? layouts.ordinary : undefined;
  }
  if (template.auxiliary || group.edl || (debug && classification)) {
    return layouts.directional;
  }
}

function collectLightingPasses(renderer, shared, debugTint, directional) {
  const preparation = { debugTint, directional, passes: [] };
  renderer._lightMain(undefined, shared, preparation);
  return preparation.passes;
}

function createProbeGroups(renderer, targets, owned) {
  return targets.map(({ material, key, family, edl, layout }) => {
    const group = createGroup(renderer, material, key, family, edl);
    owned.push({ destroy: () => releaseModelGroup(group) });
    group.probeLayout = layout;
    return group;
  });
}

function collectProbePasses(renderer, shared, groups) {
  const selection = { debugTint: !!renderer._debugTint, passes: [] };
  for (const group of groups) {
    renderer._drawLight(group, undefined, shared, false, selection);
  }
  return selection.passes;
}

function addLightingPrograms(renderer, shared, programs, directional) {
  const context = renderer._scene.context;
  const passes = collectLightingPasses(
    renderer,
    shared,
    !!renderer._debugTint,
    directional,
  );
  for (const pass of passes) {
    programs.add(LightPasses.program(context, pass));
  }
}

function prepareAoLighting(renderer, shared, ao, directionalMode) {
  const scene = renderer._scene;
  const mrt = shared?.main;
  const attempted = directionalMode
    ? "directionalPreparationAttempted"
    : "ordinaryPreparationAttempted";
  if (
    !mrt?.ao ||
    mrt[attempted] ||
    mrt.template.storage.ssil ||
    renderer._inverse ||
    scene._view !== scene._defaultView ||
    scene.frameState.passes.offscreen
  ) {
    return;
  }

  mrt[attempted] = true;
  const context = scene.context;
  ShaderPreparation.prepareBatch(context, () => {
    if (!directionalMode) {
      // With shared SSR depth, the AO resolve will update these targets.
      AmbientOcclusion.prepareEstimateCommands(ao, context);
    }
    const estimate = ao.estimateCommand.shaderProgram;
    const filter = ao.filterCommand.shaderProgram;
    const programs = new Set();
    if (directionalMode) {
      programs.add(estimate).add(filter);
    }
    addLightingPrograms(renderer, shared, programs, directionalMode);
    if (!directionalMode) {
      programs.add(estimate).add(filter);
    }
    const mask = mrt.mask?.shaderProgram;
    const reflections = mrt.template.storage.reflections;
    if (mask && reflections) {
      programs.add(mask);
    }
    programs.add(mrt.composite.shaderProgram);
    if (mask && !reflections) {
      programs.add(mask);
    }
    const postProcess = AmbientOcclusion.postProcessProgram(scene);
    if (postProcess) {
      programs.add(postProcess);
    }
    return programs;
  });
}

function prepareStandaloneLighting(renderer) {
  const scene = renderer._scene;
  if (
    renderer._groups.length < 2 ||
    renderer._multiFrustum ||
    renderer._inverse ||
    scene._view !== scene._defaultView ||
    scene.frameState.passes.offscreen ||
    scene._sceneGISScreenSpaceReflections?.enabled ||
    scene.postProcessStages.ambientOcclusion.enabled ||
    scene._sceneGISScreenSpaceIndirectLighting?.enabled
  ) {
    return;
  }

  ShaderPreparation.prepareBatch(scene.context, () => {
    const programs = new Set();
    addLightingPrograms(renderer, undefined, programs);
    return programs;
  });
}

/** Scene-owned native-material deferred lighting. @private */
class _SceneGISDeferredLighting {
  constructor(scene) {
    if (!scene || scene.isDestroyed() || scene._sceneGISDeferred) {
      throw new DeveloperError(
        "Deferred lighting requires an unbound live Scene.",
      );
    }
    this._scene = scene;
    this._active = this._ready = false;
    this._modelGroups = new DeferredModelGroups((model, key, family, edl) =>
      createGroup(this, model, key, family, edl),
    );
    this._fixedGroups = new DeferredFixedGroups((key, family) =>
      createGroup(this, undefined, key, family),
    );
    this._extensionLayouts = new Map();
    this._globeBatches = new Map();
    this._groups = [];
    this._commands = new WeakMap();
    this._classificationCommands = new WeakMap();
    this._lightPasses = new LightPasses(() =>
      this._classification.getColorTexture(),
    );
    this._pointColorUniforms = {
      u_sceneGISPointClassified: () => this._hasClassification,
      u_sceneGISClassification: () =>
        this._hasClassification
          ? this._classification.getColorTexture()
          : this._scene.context.defaultTexture,
      u_sceneGISDebugTint: () => this._debugTint.target.getColorTexture(),
    };
    this._shaders = new WeakMap();
    this._clear = new ClearCommand({ color: Color.TRANSPARENT });
    this.annotationDrawCount = this.annotationDepthCopyCount = 0;
    this.drawCount =
      this.materialExtensionDrawCount =
      this.colorCorrectionDrawCount =
      this.classificationDrawCount =
      this.groupCount =
      this.lightDrawCount =
      this.byteLength =
        0;
    scene._sceneGISDeferred = this;
  }

  get ready() {
    return this._ready;
  }

  get opaqueDepthTexture() {
    return this._annotations?.ready
      ? this._annotations.depth.getColorTexture()
      : this._linearDepth;
  }

  prepareAnnotationCommands() {
    Annotations.prepareCommands(this);
  }

  preparePlanarVectors(passState) {
    PlanarVectorOverlays.prepare(this, passState);
  }

  classifyPlanarVectors(range, passState, executeCommand) {
    if (!this._planarVectors) {
      return false;
    }
    this._planarVectors.classify(range, passState, executeCommand);
    return true;
  }

  drawPlanarVectors(range, passState, executePass) {
    if (!this._planarVectors || this._scene.frameState.passes.pick) {
      return false;
    }
    this._planarVectors.translucent(range, passState, executePass);
    return true;
  }

  prepareAnnotations(passState) {
    Annotations.captureDepth(this, passState);
  }

  debugCommand(command) {
    return DeferredDebug.receiver(this._scene, command);
  }

  clear(command, passState) {
    const passes = this._scene.frameState.passes;
    if (
      !this._active ||
      !this._inverse ||
      !passes.render ||
      passes.pick ||
      passes.depth ||
      command.pass !== Pass.CESIUM_3D_TILE ||
      command.framebuffer !== undefined
    ) {
      return false;
    }
    const original = passState.framebuffer;
    try {
      passState.framebuffer = this._inverse.framebuffer;
      command.execute(this._scene.context, passState);
    } finally {
      passState.framebuffer = original;
    }
    return true;
  }

  drawDebugOverlays(range, passState, executeCommand) {
    this._drawingDebugOverlays = true;
    try {
      const pass = Pass.OPAQUE;
      for (let i = 0; i < range.indices[pass]; ++i) {
        const command = range.commands[pass][i];
        if (DeferredLayout.isDebugOverlay(command)) {
          executeCommand(command, this._scene, passState);
        }
      }
    } finally {
      this._drawingDebugOverlays = false;
    }
  }

  drawAnnotations(range, index, passState, executeCommand) {
    Annotations.draw(this, range, index, passState, executeCommand);
  }

  drawVectorAnnotations(passState, frustum, executeCommand) {
    Annotations.drawVectors(this, passState, frustum, executeCommand);
  }

  drawVectorMaterials(range, passState, executeCommand) {
    const scene = this._scene;
    if (!scene.frameState.passes.pick && !scene.frameState.passes.depth) {
      if (!this._active) {
        return;
      }
      VectorSymbolOcclusion.capture(this, passState);
    }
    scene.context.uniformState.updatePass(Pass.SCENEGIS_VECTOR);
    for (let i = 0; i < range.indices[Pass.SCENEGIS_VECTOR]; ++i) {
      const command = range.commands[Pass.SCENEGIS_VECTOR][i];
      if (
        this._vectorSymbolPicking?.active &&
        command.shaderProgram.fragmentShaderSource.defines.includes(
          "SCENEGIS_VECTOR_SYMBOL",
        )
      ) {
        continue;
      }
      executeCommand(command, scene, passState);
    }
  }

  drawVectorSymbolPicks(passState, frustum) {
    VectorSymbolPicking.draw(this, passState, frustum);
  }

  prepareVectorPicks(passState) {
    VectorSymbolPicking.begin(this, passState);
  }

  drawVectorPickObject(command, passState) {
    return VectorSymbolPicking.object(this, command, passState, shaderInfo);
  }

  get handlesInvertClassification() {
    return (
      this._active && this._scene._environmentState.useInvertClassification
    );
  }

  get inverseClassification() {
    return this.ready && this._inverse?._blendLayer ? this._inverse : undefined;
  }

  get tilesDepthTexture() {
    return this._inverse?._raw.getDepthStencilTexture();
  }

  applyInvertClassification(passState, range, executeCommand) {
    if (!this.handlesInvertClassification || !this._hasInverseClassification) {
      return;
    }
    const scene = this._scene;
    const context = scene.context;
    const pass = context.uniformState.pass;
    const original = passState.framebuffer;
    const ignoreShow = Pass.CESIUM_3D_TILE_CLASSIFICATION_IGNORE_SHOW;
    try {
      if (this._inverse) {
        passState.framebuffer = this._inverse.framebuffer;
      }
      context.uniformState.updatePass(ignoreShow);
      for (let i = 0; i < range.indices[ignoreShow]; ++i) {
        executeCommand(range.commands[ignoreShow][i], scene, passState);
        ++this.classificationDrawCount;
      }
      if (this._inverse) {
        passState.framebuffer = original;
        this._inverse.merge(this, passState);
        this.classificationDrawCount += 2;
        if (this._multiFrustum) {
          this._lightInverse(passState);
        }
        return;
      }
      this._markUnclassified ??= context.createViewportQuadCommand(
        "void main() { out_FragColor = vec4(czm_invertClassificationColor.rgb, -1.0); }",
        {
          renderState: RenderState.fromCache({
            depthMask: false,
            stencilMask: 0,
            stencilTest: {
              enabled: true,
              frontFunction: StencilFunction.EQUAL,
              backFunction: StencilFunction.EQUAL,
              reference: StencilConstants.CESIUM_3D_TILE_MASK,
              mask:
                StencilConstants.CESIUM_3D_TILE_MASK |
                StencilConstants.CLASSIFICATION_MASK,
              frontOperation: {
                fail: StencilOperation.KEEP,
                zFail: StencilOperation.KEEP,
                zPass: StencilOperation.KEEP,
              },
              backOperation: {
                fail: StencilOperation.KEEP,
                zFail: StencilOperation.KEEP,
                zPass: StencilOperation.KEEP,
              },
            },
          }),
        },
      );
      passState.framebuffer = this._classificationView;
      this._markUnclassified.execute(context, passState);
      ++this.classificationDrawCount;
      // Preserve the Tiles bit for the ordinary classification commands.
      scene._classificationStencilClearCommand.execute(context, passState);
    } finally {
      passState.framebuffer = original;
      context.uniformState.updatePass(pass);
    }
  }

  prepareLightingPrograms(options) {
    return LightingPreparation.request(this, options);
  }

  prepare() {
    const scene = this._scene;
    DeferredLayout.validateScene(scene);
    LightingMrt.releaseResized(scene);
  }

  begin(passState) {
    this._active = this._ready = this._waterReady = false;
    this._linearDepth = undefined;
    this._lightingLayout = undefined;
    this._preservedGlobeDepth = false;
    this.annotationDrawCount = this.annotationDepthCopyCount = 0;
    this.drawCount =
      this.materialExtensionDrawCount =
      this.colorCorrectionDrawCount =
      this.classificationDrawCount =
      this.lightDrawCount =
      this.groupCount =
        0;
    if (!this._scene.frameState.passes.render) {
      return;
    }
    const scene = this._scene;
    const ranges = scene._view.frustumCommandsList;
    WaterFrame.updateVisibility(scene);
    this._multiFrustum = ranges.length > 1;
    if (
      ranges.length ||
      scene._sceneGISScreenSpaceReflections?.enabled ||
      scene.postProcessStages.ambientOcclusion.enabled
    ) {
      this._lightingLayout = DeferredLayout.prepareLighting(scene, passState);
    }
    if (ranges.length === 0) {
      release(this);
      return;
    }
    const layout = this._lightingLayout;
    if (!layout) {
      throw new DeveloperError(
        "Deferred lighting requires a supported opaque lighting layout.",
      );
    }
    PointEDL.prepare(this, ranges);
    prepareGroups(this, ranges, layout.extensionLayout);
    VectorOverlays.prepare(this, ranges);
    const required = GeometryLayout.required(
      this._hasStyleTarget,
      this._hasOcean,
      this._hasClassification,
      this._multiFrustum,
    );
    this._geometry = GeometryLayout.select(
      this._geometry,
      DeferredLayout.geometryCapacity(),
      required,
      this._extensionLayout,
      !!this._vectorOverlays,
    );
    if (this._vectorOverlays) {
      this._vectorOverlays.combined = this._geometry.main.vector !== undefined;
    }
    allocate(this, layout.manager);
    DeferredDebug.update(this, ranges, passState);
    PointEDL.draw(this, passState);
    this.byteLength += this.pointEDLByteLength;
    Annotations.update(this, ranges);
    VectorSymbolOcclusion.update(this, ranges, passState, eligible, shaderInfo);
    WaterFrame.updateFinalDepth(scene);
    if (
      this._hasInverseClassification &&
      scene.frameState.invertClassificationColor.alpha < 1
    ) {
      this._inverse ??= new DeferredInverse(scene);
      this._inverse.update(this, passState);
      this.byteLength += this._inverse.byteLength;
      if (this._debugTint) {
        this.debugTintByteLength +=
          scene.drawingBufferWidth * scene.drawingBufferHeight * 4;
      }
    } else {
      this._inverse?.destroy();
      this._inverse = undefined;
    }
    const original = passState.framebuffer;
    try {
      // Clear owned colors only; native Scene owns the shared depth clear.
      passState.framebuffer = this._raw.framebuffer;
      this._clear.execute(scene.context, passState);
      if (this._extensions) {
        passState.framebuffer = this._extensions.framebuffer;
        this._clear.execute(scene.context, passState);
      }
      if (this._style) {
        passState.framebuffer = this._style.framebuffer;
        this._clear.execute(scene.context, passState);
      }
      if (this._ocean) {
        passState.framebuffer = this._ocean.framebuffer;
        this._clear.execute(scene.context, passState);
      }
      if (this._classification) {
        passState.framebuffer = this._classification.framebuffer;
        this._clear.execute(scene.context, passState);
      }
      if (this._vectorOverlays) {
        passState.framebuffer = this._vectorOverlays.raw.framebuffer;
        this._clear.execute(scene.context, passState);
      }
    } finally {
      passState.framebuffer = original;
    }
    this._active = true;
  }

  _detachLinearDepth(depth) {
    if (!depth) {
      return;
    }
    if (this._attachedDepth === depth) {
      detachGeometryFramebuffer(this);
    }
    if (this._linearDepth === depth) {
      this._linearDepth = undefined;
      this._ready = false;
    }
  }

  beginFrustum(index, passState) {
    this._frustumTag = index + 1;
    this._inverse?.beginFrustum(index, passState);
    if (!this._multiFrustum || this._linearDepth) {
      return;
    }
    const scene = this._scene;
    const shared = sharedState(scene);
    let target;
    if (shared) {
      releaseOwnedDepth(this);
      target = shared.depth;
    } else {
      this._depth ??= new FramebufferManager({
        pixelFormat: PixelFormat.RG,
        pixelDatatype: PixelDatatype.FLOAT,
      });
      this._depth.update(
        scene.context,
        scene.drawingBufferWidth,
        scene.drawingBufferHeight,
        1,
        PixelDatatype.FLOAT,
        PixelFormat.RG,
      );
      target = this._depth;
      this.byteLength +=
        scene.drawingBufferWidth * scene.drawingBufferHeight * 8;
    }
    const linearDepth = target.getColorTexture();
    bindGeometryFramebuffer(
      this,
      this._source.depthStencilTexture,
      linearDepth,
    );
    this._linearDepth = linearDepth;
    target.clear(scene.context, this._clear, passState);
  }

  restoreFrustumDepth(index, passState) {
    const scene = this._scene;
    this._frustumTag = index + 1;
    this._inverse?.selectFrustum(index);
    if (
      !this._restoreDepth ||
      this._restoreLogDepth !== scene.frameState.useLogDepth
    ) {
      this._restoreDepth?.shaderProgram.destroy();
      this._restoreDepth = scene.context.createViewportQuadCommand(
        new ShaderSource({
          defines: scene.frameState.useLogDepth ? ["LOG_DEPTH_READ_ONLY"] : [],
          sources: [baseMaterial, restoreDepth],
        }),
        {
          uniformMap: {
            u_linearDepth: () => this.opaqueDepthTexture,
            u_sceneGISDeferredBaseMaterial: () => this._raw.texture,
            u_frustumTag: () => this._frustumTag,
            u_clearGlobeDepth: () => scene._environmentState.clearGlobeDepth,
          },
          renderState: RenderState.fromCache({
            colorMask: { red: false, green: false, blue: false, alpha: false },
            depthTest: { enabled: true },
            depthMask: true,
          }),
        },
      );
      this._restoreLogDepth = scene.frameState.useLogDepth;
    }
    this._restoreDepth.execute(scene.context, passState);
  }

  copyPickDepth(pickDepth, depthTexture, index, passState) {
    const scene = this._scene;
    const passes = scene.frameState.passes;
    if (!this._multiFrustum || !passes.render || passes.pick || passes.depth) {
      return false;
    }
    if (
      !this._pickDepthCopy ||
      this._pickDepthLog !== scene.frameState.useLogDepth
    ) {
      this._pickDepthCopy?.shaderProgram.destroy();
      this._pickDepthCopy = scene.context.createViewportQuadCommand(
        new ShaderSource({
          defines: scene.frameState.useLogDepth ? ["LOG_DEPTH_READ_ONLY"] : [],
          sources: [pickDepthSource],
        }),
        {
          uniformMap: {
            u_currentDepth: () => this._pickDepthSource,
            u_linearDepth: () => this.opaqueDepthTexture,
            u_frustumTag: () => this._pickDepthTag,
            u_pickNear: () => this._pickDepthNear,
          },
          renderState: RenderState.fromCache(),
        },
      );
      this._pickDepthLog = scene.frameState.useLogDepth;
    }
    this._pickDepthSource = depthTexture;
    this._pickDepthTag = index + 1;
    this._pickDepthNear =
      scene._view.frustumCommandsList[index].near *
      (index === 0 ? 1 : scene.opaqueFrustumNearOffset);
    this._pickDepthCopy.framebuffer = pickDepth.framebuffer;
    this._pickDepthCopy.execute(scene.context, passState);
    return true;
  }

  draw(command, passState) {
    const scene = this._scene;
    const passes = scene.frameState.passes;
    if (
      this._ready &&
      passes.render &&
      !passes.pick &&
      !passes.depth &&
      !passes.pickVoxel &&
      command.pass === Pass.VOXELS
    ) {
      executeVoxel(this, command, passState);
      return true;
    }
    if (
      passes.render &&
      !passes.pick &&
      !passes.depth &&
      !passes.pickVoxel &&
      DeferredLayout.isDebugOverlay(command)
    ) {
      if (this._drawingDebugOverlays) {
        DeferredDebug.receiver(scene, command).execute(
          scene.context,
          passState,
        );
      }
      return true;
    }
    if (
      passes.render &&
      !passes.pick &&
      !passes.depth &&
      !passes.pickVoxel &&
      DeferredLayout.isAnnotation(command)
    ) {
      if (this._annotations?.drawing) {
        Annotations.execute(this, command, passState);
      }
      return true;
    }
    if (
      !this._active ||
      !passes.render ||
      passes.pick ||
      passes.depth ||
      passes.pickVoxel
    ) {
      return false;
    }
    if (
      (passState.framebuffer !== this._source &&
        (command.pass === Pass.GLOBE ||
          command.pass === Pass.TERRAIN_CLASSIFICATION)) ||
      (command.pass === Pass.TERRAIN_CLASSIFICATION &&
        this._directSurfaceOverlays?.has(command.owner))
    ) {
      // Native translucent classification owns its depth peel and color target.
      DeferredDebug.receiver(scene, command).execute(scene.context, passState);
      return true;
    }
    if (classificationPasses.includes(command.pass)) {
      command = DeferredDebug.receiver(scene, command);
      if (this._vectorOverlays) {
        this._vectorOverlays.draw(command, passState);
        ++this.classificationDrawCount;
        return true;
      }
      const derived = DrawCommand.shallowClone(
        command,
        this._classificationCommands.get(command),
      );
      this._classificationCommands.set(command, derived);
      derived.framebuffer = this._classificationView;
      derived.execute(scene.context, passState);
      ++this.classificationDrawCount;
      return true;
    }
    if (!opaquePasses.includes(command.pass) || !eligible(command)) {
      return false;
    }
    const info = shaderInfo(this, command);
    const model = info.model;
    const globeBlend = info.globe && command.renderState.blending.enabled;
    const finalGlobeBatch =
      info.globe &&
      this._globeBatches.get(command.owner) === command.uniformMap.properties;
    const edl = this._pointEDLOwners.get(command.owner);
    const group =
      model || edl
        ? this._modelGroups.get(command.owner, info, edl)
        : this._fixedGroups.forCommand(info);
    if (
      scene.frameState.shadowState.lightShadowsEnabled &&
      command.receiveShadows &&
      command.derivedCommands.shadows
    ) {
      command = command.derivedCommands.shadows.receiveCommand;
    }
    if (
      !model &&
      !info.phong &&
      !info.point &&
      !info.globe &&
      !info.planar &&
      !info.vector
    ) {
      command = LocalLights.receiver(scene, command);
    }
    if (!info.globe && !info.planar && !info.vector) {
      command = SurfaceWeather.receiver(scene, command);
    }
    const shader = command.shaderProgram;
    const inverseMaterial =
      !!this._inverse && command.pass === Pass.CESIUM_3D_TILE;
    const layout = this._geometry;
    const output = inverseMaterial ? layout.inverse : layout.main;
    const name = output.programNames[(globeBlend ? 2 : 0) + Number(!!edl)];
    let cached = this._commands.get(command);
    if (
      !cached ||
      cached.shader !== shader ||
      cached.name !== name ||
      cached.sourceUniforms !== command.uniformMap
    ) {
      const { program, extensionProgram } = MaterialProgram.select(
        scene.context.shaderCache,
        shader,
        name,
        layout,
        output,
        info,
        globeBlend,
        !!edl,
      );
      cached = {
        name,
        extensionProgram,
        extensionCommand: new DrawCommand(),
        shader,
        sourceUniforms: command.uniformMap,
        uniformMap: combine(
          {
            u_sceneGISDeferredGroup: () => cached.group.id,
            u_sceneGISDeferredBaseMaterial: () =>
              (this._inverse && command.pass === Pass.CESIUM_3D_TILE
                ? this._inverse
                : this
              )._raw.texture,
            u_sceneGISFinalImageryBatch: () => cached.finalGlobeBatch,
            u_sceneGISDeferredFrustumTag: () => this._frustumTag,
            u_sceneGISPlanarFillDepth: () =>
              scene._view.planarFillIdFramebuffer.depthStencilTexture,
            u_sceneGISRasterSubpixelSize: () =>
              (this._rasterSubpixelSize ??=
                2 **
                -scene.context._gl.getParameter(
                  scene.context._gl.SUBPIXEL_BITS,
                )),
          },
          command.uniformMap,
        ),
        command: new DrawCommand(),
        program,
      };
      this._commands.set(command, cached);
    }
    cached.group = group ?? this._fixedGroups.get("passthrough");
    cached.finalGlobeBatch = finalGlobeBatch;
    const derived = DrawCommand.shallowClone(command, cached.command);
    derived.shaderProgram = cached.program;
    derived.uniformMap = cached.uniformMap;
    const inverse = this._inverse && command.pass === Pass.CESIUM_3D_TILE;
    derived.framebuffer = inverse
      ? this._inverse.framebuffer
      : globeBlend
        ? this._globeBlend
        : this._framebuffer;
    if (inverse) {
      this._inverse.groups.add(cached.group);
      if (info.unlitOverlay && !edl) {
        this._inverse.groups.add(this._fixedGroups.get("passthrough"));
      }
    }
    derived.execute(scene.context, passState);
    if (!globeBlend || finalGlobeBatch) {
      DeferredDebug.capture(this, derived, command, !!inverse, passState);
    }
    if (this._vectorOverlays && !globeBlend) {
      this._vectorOverlays.dirty = true;
    }
    ++this.drawCount;
    if (
      cached.extensionProgram &&
      !command.uniformMap.model_silhouettePass?.()
    ) {
      const extra = DrawCommand.shallowClone(derived, cached.extensionCommand);
      extra.shaderProgram = cached.extensionProgram;
      if (cached.sourceRenderState !== derived.renderState) {
        const state = RenderState.getState(derived.renderState);
        state.depthTest = { enabled: true, func: DepthFunction.EQUAL };
        state.depthMask = false;
        state.stencilTest.enabled = false;
        state.stencilMask = 0;
        state.blending.enabled = false;
        cached.extensionRenderState = RenderState.fromCache(state);
        cached.sourceRenderState = derived.renderState;
      }
      extra.renderState = cached.extensionRenderState;
      extra.framebuffer = inverse
        ? this._inverse._extensionView
        : this._extensionView;
      extra.execute(scene.context, passState);
      ++this.materialExtensionDrawCount;
    }
    return true;
  }

  preserveGlobeDepth(passState) {
    if (this._active) {
      VectorSymbolOcclusion.capture(this, passState, true);
    }
    if (
      this._active &&
      !this._multiFrustum &&
      this._scene._environmentState.clearGlobeDepth
    ) {
      this._captureDepth(passState);
      this._preservedGlobeDepth = true;
    }
  }

  _captureDepth(passState) {
    const scene = this._scene;
    const shared = sharedState(scene);
    if (this._multiFrustum) {
      return shared;
    }
    let target;
    if (shared) {
      // The lighting-MRT owner retains lifetime responsibility for this target.
      releaseOwnedDepth(this);
      target = shared.depth;
    } else {
      this._depth ??= new FramebufferManager({
        pixelFormat: PixelFormat.RED,
        pixelDatatype: PixelDatatype.FLOAT,
      });
      this._depth.update(
        scene.context,
        scene.drawingBufferWidth,
        scene.drawingBufferHeight,
        1,
        PixelDatatype.FLOAT,
        PixelFormat.RED,
      );
      target = this._depth;
      if (!this._linearDepth) {
        this.byteLength +=
          scene.drawingBufferWidth * scene.drawingBufferHeight * 4;
      }
    }
    const original = passState.framebuffer;
    try {
      passState.framebuffer = target.framebuffer;
      // Clear once per frame; preserve terrain across the native depth clear.
      if (!this._linearDepth) {
        this._clear.execute(scene.context, passState);
      }
      this._linearDepth = target.getColorTexture();
      this._copyDepth.execute(scene.context, passState);
    } finally {
      passState.framebuffer = original;
    }
    return shared;
  }

  _decorateLight(group, command, inverse, directional) {
    const scene = this._scene;
    if (
      group === this._fixedGroups.get("globe") ||
      group === this._fixedGroups.get("planar")
    ) {
      command = SurfaceWeather.receiver(scene, command);
    }
    command = LocalLights.receiver(scene, command);
    if (inverse) {
      return this._inverse.lightCommand(command);
    }
    return AmbientOcclusion.receiver(scene, command, directional);
  }

  _submitLight(command, passState, submitted) {
    command.execute(this._scene.context, passState);
    submitted?.add(command.shaderProgram);
    ++this.lightDrawCount;
  }

  _visitLightPass(
    command,
    passState,
    shared,
    pass,
    split,
    passes,
    debug,
    classified,
    submitted,
  ) {
    if (passes) {
      passes.push([command.shaderProgram, pass, debug, classified]);
      return;
    }
    const output = LightPasses.output(
      this._scene,
      shared,
      command,
      pass,
      split,
    );
    this._submitLight(output, passState, submitted);
  }

  _drawLight(
    group,
    passState,
    shared,
    inverse = false,
    preparation,
    submitted,
  ) {
    const scene = this._scene;
    const source = probeLighting(scene, group);
    const appearance = !inverse && !group.vectorOverlay;
    const passes = preparation?.passes;
    const directional = preparation?.directional;
    const debugTint = preparation?.debugTint ?? !!this._debugTint;
    const debug = appearance && debugTint;
    const classified = appearance && this._hasClassification;
    const applyAppearance = !passes && (debug || classified);
    const debugState = debug ? this._debugTint : undefined;
    let decorated = this._decorateLight(group, source, inverse, directional);
    if (applyAppearance) {
      decorated = this._lightPasses.appearance(
        scene.context,
        decorated,
        debugState,
        classified,
      );
    }
    const template = shared?.main.template;
    const split = splitLightingPasses(
      this,
      group,
      template,
      debugTint,
      directional,
    );
    if (split) {
      this._visitLightPass(
        decorated,
        passState,
        shared,
        split.diffuse,
        split,
        passes,
        debug,
        classified,
        submitted,
      );
      this._visitLightPass(
        decorated,
        passState,
        shared,
        split.specular,
        split,
        passes,
        debug,
        classified,
        submitted,
      );
      return;
    }
    this._visitLightPass(
      decorated,
      passState,
      shared,
      template?.main,
      undefined,
      passes,
      debug,
      classified,
      submitted,
    );
    const auxiliaryPass = template?.auxiliary;
    if (auxiliaryPass) {
      let auxiliarySource = decorated;
      // Keep the diffuse-only pass on the stable, probe-free material chain.
      if (
        source !== group.command &&
        !auxiliaryPass.inputs.includes("modelIbl")
      ) {
        auxiliarySource = this._decorateLight(
          group,
          group.command,
          false,
          directional,
        );
        if (applyAppearance) {
          auxiliarySource = this._lightPasses.appearance(
            scene.context,
            auxiliarySource,
            debugState,
            classified,
          );
        }
      }
      this._visitLightPass(
        auxiliarySource,
        passState,
        shared,
        auxiliaryPass,
        undefined,
        passes,
        debug,
        classified,
        submitted,
      );
    }
  }

  _lightMain(passState, shared, preparation, submitted) {
    const passthrough = this._fixedGroups.activePassthrough;
    if (passthrough) {
      this._drawLight(
        passthrough,
        passState,
        shared,
        false,
        preparation,
        submitted,
      );
    }
    // Publish one source after all of a group's lighting passes succeed.
    const pointColor = preparation ? undefined : shared?.main.pointColor;
    for (const group of this._groups) {
      this._drawLight(group, passState, shared, false, preparation, submitted);
      if (pointColor && group.pointColor) {
        pointColor.sources.push(group.command);
      }
    }
    if (this._vectorOverlays) {
      this._drawLight(
        this._vectorOverlays.group,
        passState,
        shared,
        false,
        preparation,
        submitted,
      );
    }
  }

  _composeLighting(mrt, passState) {
    const context = this._scene.context;
    mrt.composite.execute(context, passState);

    const pointColor = mrt.pointColor;
    const request = this._lightingPreparation;
    const submitted = request?.pointColorSubmissions(mrt);
    const debugTint = !!this._debugTint;
    for (const source of pointColor.sources) {
      const entry = pointColor.command(
        context,
        this._extensionLayout,
        source,
        debugTint,
        this._pointColorUniforms,
      );
      const command = entry.command;
      command.execute(context, passState);
      ++this.colorCorrectionDrawCount;
      pointColor.submitted(entry);
      submitted?.add(command.shaderProgram);
    }
    pointColor.retireUnused();
    request?.completeProbeFrame(mrt, submitted);
  }

  _lightInverse(passState) {
    const scene = this._scene;
    const original = passState.framebuffer;
    const pass = scene.context.uniformState.pass;
    try {
      passState.framebuffer = this._inverse.prepareLight(passState);
      this._lightingInputs = this._inverse;
      scene.context.uniformState.updatePass(Pass.OPAQUE);
      for (const group of this._inverse.groups) {
        this._drawLight(group, passState, undefined, true);
      }
    } finally {
      this._lightingInputs = undefined;
      passState.framebuffer = original;
      scene.context.uniformState.updatePass(pass);
    }
  }

  light(passState) {
    if (!this._active) {
      return;
    }
    const scene = this._scene;
    const original = passState.framebuffer;
    const pass = scene.context.uniformState.pass;
    try {
      const needsStandaloneDepth = !this._depth;
      const shared = this._captureDepth(passState);
      const ao = AmbientOcclusion.prepareLighting(scene, this._linearDepth);
      if (ao) {
        const directionalMode = ao.values.directionalOcclusion;
        prepareAoLighting(this, shared, ao, directionalMode);
        if (directionalMode) {
          AmbientOcclusion.estimateDirectional(ao, passState);
        }
      }
      scene.context.uniformState.updatePass(Pass.OPAQUE);
      if (this._inverse && !this._multiFrustum) {
        this._lightInverse(passState);
      }
      const preparation = this._lightingPreparation;
      const isMainPreparation =
        preparation &&
        scene._view === scene._defaultView &&
        !scene.frameState.passes.offscreen;
      const probeFrame =
        isMainPreparation && this._probeLightingFrame?.request === preparation
          ? this._probeLightingFrame
          : undefined;
      if (needsStandaloneDepth && !shared && this._depth) {
        prepareStandaloneLighting(this);
      }
      this._lightMain(passState, shared, undefined, probeFrame?.submitted);
      if (probeFrame) {
        preparation.advanceProbe(
          shared,
          probeFrame,
          createProbeGroups,
          collectProbePasses,
          LightPasses.program,
        );
      } else if (isMainPreparation && preparation.occlusion === undefined) {
        preparation.advance(
          shared,
          collectLightingPasses,
          LightPasses.program,
          shared?.main.pointColor.sources,
        );
      }
      const water = scene.frameState._sceneGISWater;
      this._waterBackground = water.needsBackground;
      // Shared lighting radiance excludes clear depth. Suspended fluid also needs
      // the actual background already rendered into the main HDR color target.
      if (water.visible && (!shared || this._waterBackground)) {
        this._waterColor ??= new FramebufferManager({
          pixelDatatype: PixelDatatype.HALF_FLOAT,
        });
        this._waterColor.update(
          scene.context,
          scene.drawingBufferWidth,
          scene.drawingBufferHeight,
        );
        this._copyWater ??= scene.context.createViewportQuadCommand(
          "uniform sampler2D u_color; uniform sampler2D u_depth; uniform bool u_background; void main() { ivec2 p=ivec2(gl_FragCoord.xy); out_FragColor=u_background || texelFetch(u_depth,p,0).r>0.0 ? vec4(texelFetch(u_color,p,0).rgb,1.0) : vec4(0.0); }",
          {
            uniformMap: {
              u_color: () => this._source.getColorTexture(0),
              u_depth: () => this._linearDepth,
              u_background: () => this._waterBackground,
            },
          },
        );
        passState.framebuffer = this._waterColor.framebuffer;
        this._copyWater.execute(scene.context, passState);
        WaterFrame.prepareDeferredColor(
          this._waterColor.getColorTexture(),
          water.needsMipmaps,
        );
        this._waterReady = true;
      }
      this._ready = true;
    } finally {
      this._lightingInputs = undefined;
      this._active = false;
      passState.framebuffer = original;
      scene.context.uniformState.updatePass(pass);
    }
    return true;
  }

  isDestroyed() {
    return false;
  }
  destroy() {
    release(this);
    const displayHdr = this._scene.highDynamicRange;
    this._scene._sceneGISDeferred = undefined;
    this._scene.highDynamicRange = displayHdr;
    this._scene.requestRender();
    this._scene = undefined;
    return destroyObject(this);
  }
}

export default _SceneGISDeferredLighting;
