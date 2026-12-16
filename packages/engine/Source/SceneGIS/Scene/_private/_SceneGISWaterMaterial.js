import Cartesian3 from "../../../Core/Cartesian3.js";
import Matrix3 from "../../../Core/Matrix3.js";
import ShaderProgram from "../../../Renderer/ShaderProgram.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import ray from "../../../Shaders/SceneGIS/Reflections/SceneGISSSRRay.js";
import vertex from "../../../Shaders/SceneGIS/Water/SceneGISWaterVS.js";
import fragment from "../../../Shaders/SceneGIS/Water/SceneGISWaterFS.js";
import optics from "../../../Shaders/SceneGIS/Water/SceneGISWaterOptics.js";
import foamMaterial from "../../../Shaders/SceneGIS/Water/SceneGISWaterFoam.js";
import WaterFrame from "./_SceneGISWaterFrame.js";
import WaterFoam from "./_SceneGISWaterFoam.js";
import waterEffects from "../../../Shaders/SceneGIS/Water/SceneGISWaterEffects.js";
import waterWaves from "../../../Shaders/SceneGIS/Water/SceneGISWaterWaves.js";
import caustics from "../../../Shaders/SceneGIS/Water/SceneGISWaterCaustics.js";
import riverFlow from "../../../Shaders/SceneGIS/Water/SceneGISRiverFlow.js";
import curvedSurface from "../../../Shaders/SceneGIS/Water/SceneGISWaterCurvedSurface.js";
import EllipsoidWaterMesh from "./_SceneGISEllipsoidWaterMesh.js";
import EnvironmentLighting from "./_SceneGISModelEnvironmentLighting.js";

function waterVertex(surface) {
  return new ShaderSource({
    defines: [...waterDefines(surface), "SCENEGIS_RIVER_VERTEX"],
    sources: [riverFlow, vertex],
  });
}
function waterDefines(surface) {
  const defines = surface._windWaves ? ["SCENEGIS_WIND_WAVES"] : [];
  if (surface._gridMesh) {
    defines.push("SCENEGIS_CURVED_WATER");
  }
  if (surface._gridMesh?.river) {
    defines.push("SCENEGIS_RIVER_WATER");
  }
  if (surface._profileWater) {
    defines.push("SCENEGIS_PROFILE_WATER");
  }
  return defines;
}
function waterAttributes(surface) {
  return surface._gridMesh
    ? EllipsoidWaterMesh.attributeLocations
    : { position: 0, waveData: 1 };
}

function uniforms(surface, state, context) {
  return {
    u_pickColor: () => surface._pickId.color,
    u_depth: () => state.depthTexture ?? context.defaultTexture,
    u_color: () => state.colorTexture ?? context.defaultTexture,
    u_waterColor: () => surface.waterColor,
    u_absorption: () => surface.absorption,
    u_mediumOptics: () => surface.scattering !== undefined,
    u_scattering: () => surface.scattering ?? Cartesian3.ZERO,
    u_scatteringAnisotropy: () => surface.scatteringAnisotropy,
    u_reflectionColor: () => surface.reflectionColor,
    u_sky: () => surface._sky?.texture ?? context.defaultCubeMap,
    u_hasSky: () => !!surface._sky?.texture,
    u_skyWorldToLocal: () => surface._sky?.worldToLocal ?? Matrix3.IDENTITY,
    u_skyLod: () => surface._sky?.maximumMipmapLevel ?? 0,
    u_radianceScale: () => surface._radianceScale,
    u_roughness: () => surface.roughness,
    u_waveAmplitude: () => surface.waveAmplitude,
    u_waveLength: () => surface.waveLength,
    u_flowDirection: () =>
      surface._windWaves?.windDirection ?? surface.flowDirection,
    u_wavePeriod: () => surface._windWaves.patchLength,
    u_waveResolution: () => surface._windWaves.resolution,
    u_waveLodScale: () => surface._mesh.lodScale,
    u_waterCurvatureRadius: () => surface._gridMesh.radius,
    u_riverTime: () => surface._time % 32,
    u_currentSpeedScale: () => surface.currentSpeedScale,
    u_currentRippleLength: () => surface.currentRippleLength,
    u_currentRippleAmplitude: () => surface.currentRippleAmplitude,
    u_riverDisplacement0: () =>
      surface._currentWaves?.output.getColorTexture(0) ??
      context.defaultTexture,
    u_riverDisplacement1: () =>
      surface._currentWaves?.output.getColorTexture(1) ??
      context.defaultTexture,
    u_displacement0: () => surface._windWaves._displacement(0),
    u_displacement1: () => surface._windWaves._displacement(1),
    u_displacement2: () => surface._windWaves._displacement(2),
    u_waveNormal0: () => surface._windWaves._normal(0),
    u_waveNormal1: () => surface._windWaves._normal(1),
    u_waveNormal2: () => surface._windWaves._normal(2),
    u_time: () =>
      (surface._time * surface.flowSpeed * Math.PI * 2) / surface.waveLength,
    u_foamWidth: () => surface.foamWidth,
    u_foamIntensity: () => surface.foamIntensity,
    u_foamDetail: () => state.foamMaterial?.texture ?? context.defaultTexture,
    u_hasFoamDetail: () => !!state.foamMaterial?.texture,
    u_underwaterDepth: () => surface.underwaterDepth,
    u_cameraDepth: () =>
      surface._underwater?.active ? -surface._underwater.camera.z : 0,
    u_causticsIntensity: () => surface.causticsIntensity,
    u_refractionStrength: () => surface.refractionStrength,
    u_reflections: () => surface.reflections,
    u_maximumDistance: () => surface.maximumReflectionDistance,
    u_thickness: () => surface.reflectionThickness,
    u_maximumRoughness: () => WaterFrame.maximumRoughness,
    u_stepCount: () => surface.reflectionSteps,
    u_rayNear: () => state.near,
  };
}

function update(surface, frameState, state) {
  const c = frameState.context;
  const command = surface._command;
  const foamEnabled =
    (surface.foamIntensity > 0 && surface.foamWidth > 0) ||
    surface._windWaves?.whitecapIntensity > 0;
  if (foamEnabled) {
    state.foamMaterial ??= new WaterFoam(state.requestRender);
    state.foamMaterial.update(c);
  }

  const record = frameState._sceneGISPlanarLighting?.active
    ? frameState._sceneGISPlanarLighting
    : frameState._sceneGISGlobeLighting;
  surface._sky = record?.active ? record.skyReflections : undefined;
  surface._sky?.update(frameState);
  surface._radianceScale = record?.surfaceRadianceScale ?? 1;
  const lightingMode = record?.active
    ? frameState._sceneGISPlanarLighting?.active
      ? "planar"
      : "globe"
    : "none";
  if (surface._lightingMode !== lightingMode) {
    const source =
      lightingMode === "none"
        ? new ShaderSource()
        : EnvironmentLighting.surfaceSource(lightingMode === "planar");
    if (lightingMode !== "none") {
      source.defines.push("SCENEGIS_WATER_PHYSICAL");
      Object.assign(
        command.uniformMap,
        EnvironmentLighting.surfaceUniforms(
          frameState,
          lightingMode === "planar",
        ),
      );
    }
    source.defines.push(...waterDefines(surface));
    source.sources.push(
      curvedSurface,
      ray,
      riverFlow,
      optics,
      waterWaves,
      caustics,
      waterEffects,
      foamMaterial,
      fragment,
    );
    const previous = command.shaderProgram;
    command.shaderProgram = ShaderProgram.fromCache({
      context: c,
      vertexShaderSource: waterVertex(surface),
      fragmentShaderSource: source,
      attributeLocations: waterAttributes(surface),
    });
    previous?.destroy();
    surface._lightingMode = lightingMode;
  }
}

/** Shared water optics, wave bindings and lighting variants. @private */
const SceneGISWaterMaterial = { uniforms, update };
export default SceneGISWaterMaterial;
