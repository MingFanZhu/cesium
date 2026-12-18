const lightingDefine =
  /^(PRIMITIVE_TYPE_POINTS$|HAS_POINT_CLOUD_COLOR_STYLE$|HAS_PRIMITIVE_OUTLINE$|USE_CLEARCOAT$|USE_ANISOTROPY$|USE_SPECULAR$|LIGHTING_|HAS_MODEL_COLOR$|HAS_SELECTED_FEATURE_ID$|HAS_NORMALS$|USE_IBL_LIGHTING$|USE_CUSTOM_LIGHT_COLOR$|DIFFUSE_IBL$|SPECULAR_IBL$|CUSTOM_SPHERICAL_HARMONICS$|CUSTOM_SPECULAR_IBL$|SCENEGIS_MODEL_|SCENEGIS_SKY_REFLECTIONS$|SCENEGIS_GLOBE$)/;
const pendingGlobeBranches = ["TRANSLUCENT"];

/** Static material declarations cached by the owning deferred renderer. @private */
export default function shaderInfo(renderer, command) {
  const shader = command.shaderProgram;
  let info = renderer._shaders.get(shader);
  if (!info) {
    const fs = shader.fragmentShaderSource;
    const pointPosition =
      fs.defines.includes("PRIMITIVE_TYPE_POINTS") &&
      fs.defines.includes("LIGHTING_PBR") &&
      fs.defines.includes("HAS_NORMALS");
    const extensionDefines = fs.defines.filter(
      (name) =>
        [
          "USE_SPECULAR",
          "USE_CLEARCOAT",
          "USE_ANISOTROPY",
          "HAS_PRIMITIVE_OUTLINE",
        ].includes(name) ||
        (pointPosition && name === "PRIMITIVE_TYPE_POINTS"),
    );
    info = {
      model: fs.sources.some((source) =>
        source.includes("SCENEGIS_GBUFFER_MODEL"),
      ),
      phong: fs.sources.some((source) =>
        source.includes("#define SCENEGIS_DEFERRED_PHONG_MATERIAL"),
      ),
      sunPhong: fs.defines.includes("ONLY_SUN_LIGHTING"),
      point: fs.sources.some((source) =>
        source.includes("#define SCENEGIS_DEFERRED_POINT_MATERIAL"),
      ),
      featureStyle: fs.defines.includes("HAS_SELECTED_FEATURE_ID"),
      extensionDefines,
      extensions: extensionDefines.length > 0,
      unlitOverlay: fs.defines.some(
        (name) =>
          name === "HAS_CLIPPING_PLANES" ||
          name === "HAS_SILHOUETTE" ||
          name === "HAS_EDGE_VISIBILITY",
      ),
      planar: fs.sources.some((source) =>
        source.includes("#define SCENEGIS_DEFERRED_PLANAR_MATERIAL"),
      ),
      vector: fs.sources.some((source) =>
        source.includes("#define SCENEGIS_DEFERRED_VECTOR_MATERIAL"),
      ),
      vectorDefines: fs.defines.filter((define) =>
        /^(SCENEGIS_VECTOR_ENVIRONMENT$|SCENEGIS_VECTOR_SHADOWS$|SCENEGIS_VECTOR_SHADOW_CASCADES$|USE_SHADOW_DEPTH_TEXTURE$|USE_SOFT_SHADOWS$|SCENEGIS_GLOBE$|COMBINED_SCATTERING_TEXTURES$|TRANSMITTANCE_TEXTURE_|SCATTERING_TEXTURE_|IRRADIANCE_TEXTURE_)/.test(
          define,
        ),
      ),
      planarDefines: ["SCENEGIS_ADVANCED_LIGHTING"].filter((name) =>
        fs.sources.some((source) => source.includes(`#define ${name}`)),
      ),
      globe: fs.sources.some((source) =>
        source.includes("#define SCENEGIS_DEFERRED_GLOBE_MATERIAL"),
      ),
      globeDefines: fs.defines.filter((define) =>
        /^(HIGHLIGHT_FILL_TILE$|UNDERGROUND_COLOR$|SCENEGIS_GLOBE$|SCENEGIS_GLOBE_SURFACE_LIGHTING$|COMBINED_SCATTERING_TEXTURES$|TRANSMITTANCE_TEXTURE_|SCATTERING_TEXTURE_|IRRADIANCE_TEXTURE_)/.test(
          define,
        ),
      ),
      globeWater:
        fs.defines.includes("HAS_WATER_MASK") &&
        (fs.defines.includes("SHOW_REFLECTIVE_OCEAN") ||
          fs.defines.includes("APPLY_MATERIAL")),
      globeOceanFabric:
        fs.defines.includes("SHOW_REFLECTIVE_OCEAN") &&
        fs.defines.includes("APPLY_MATERIAL"),
      globeVector: fs.defines.includes("HAS_VECTOR_LAYER"),
      modelVector: fs.defines.includes("HAS_VECTOR_LOOKUP"),
      pendingGlobeBranch: pendingGlobeBranches.find((name) =>
        fs.defines.includes(name),
      ),
      key: fs.defines
        .filter((define) => lightingDefine.test(define))
        .sort()
        .join(";"),
    };
    renderer._shaders.set(shader, info);
  }
  return info;
}
