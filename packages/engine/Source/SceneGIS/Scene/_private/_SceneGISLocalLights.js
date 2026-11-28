import Cartesian3 from "../../../Core/Cartesian3.js";
import combine from "../../../Core/combine.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Matrix4 from "../../../Core/Matrix4.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import Pass from "../../../Renderer/Pass.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import SceneMode from "../../../Scene/SceneMode.js";
import localLights from "../../../Shaders/SceneGIS/Rendering/SceneGISLocalLights.js";
import localPbr from "../../../Shaders/SceneGIS/Rendering/SceneGISLocalPbr.js";
import SceneGISSpotLight from "../SceneGISSpotLight.js";
import SceneGISRectAreaLight from "../SceneGISRectAreaLight.js";
import SceneGISStripLight from "../SceneGISStripLight.js";
import LightTiles from "./_SceneGISLightTiles.js";
import Validation from "./_SceneGISLightValidation.js";

const passes = [Pass.GLOBE, Pass.CESIUM_3D_TILE, Pass.OPAQUE, Pass.TRANSLUCENT];
const phongPattern = /czm_(?:private_phong|phong|translucentPhong)\s*\(/;

function createState(collection) {
  const state = {
    count: 0,
    tiles: undefined,
    receivers: new WeakMap(),
    shaders: new WeakMap(),
    position: new Cartesian3(),
    direction: new Cartesian3(),
    right: new Cartesian3(),
    up: new Cartesian3(),
  };
  state.uniforms = {
    u_sceneGISLightCount: () => state.count,
    u_sceneGISLightTable: () => state.tiles.texture,
    u_sceneGISLightIndexRow: () => state.tiles.indexRow,
    u_sceneGISLightGrid: () => state.tiles.grid,
    u_sceneGISLightTiled: () => collection._tiled,
    u_sceneGISLightHeaderRow: () => state.tiles.headerRow,
  };
  return state;
}

function packLight(state, view, source, light, rectangle, spot, strip) {
  const data = state.tiles.parameters;
  const offset = state.count++ * 16;
  Matrix4.multiplyByPoint(view, light.position, state.position);
  data[offset] = state.position.x;
  data[offset + 1] = state.position.y;
  data[offset + 2] = state.position.z;
  data[offset + 3] = source.range * source.range;
  const color = source.color;
  data[offset + 4] = color.red * source.intensity;
  data[offset + 5] = color.green * source.intensity;
  data[offset + 6] = color.blue * source.intensity;
  data[offset + 7] = rectangle ? 0 : light.radius * light.radius;
  data[offset + 13] = strip ? light.width * 0.5 : 0;
  if (rectangle) {
    if (strip) {
      Cartesian3.clone(light.right, state.right);
      Cartesian3.clone(light.up, state.up);
    } else {
      Cartesian3.normalize(light.direction, state.direction);
      Cartesian3.normalize(light.up, state.up);
      Cartesian3.cross(state.direction, state.up, state.right);
      Cartesian3.normalize(state.right, state.right);
      Cartesian3.cross(state.right, state.direction, state.up);
    }
    Matrix4.multiplyByPointAsVector(view, state.right, state.right);
    Matrix4.multiplyByPointAsVector(view, state.up, state.up);
    const axes = LightTiles.maximumLights * 16 + (state.count - 1) * 8;
    data[axes] = state.right.x * light.width * 0.5;
    data[axes + 1] = state.right.y * light.width * 0.5;
    data[axes + 2] = state.right.z * light.width * 0.5;
    data[axes + 3] = strip ? -1 : light.twoSided ? 1 : 0;
    data[axes + 4] = state.up.x * light.height * 0.5;
    data[axes + 5] = state.up.y * light.height * 0.5;
    data[axes + 6] = state.up.z * light.height * 0.5;
    data[offset + 12] = -2;
  } else if (spot) {
    Cartesian3.normalize(light.direction, state.direction);
    Matrix4.multiplyByPointAsVector(view, state.direction, state.direction);
    const outer = Math.cos(light.outerConeAngle);
    data[offset + 8] = state.direction.x;
    data[offset + 9] = state.direction.y;
    data[offset + 10] = state.direction.z;
    data[offset + 11] = outer;
    data[offset + 12] = 1 / (Math.cos(light.innerConeAngle) - outer);
  } else {
    data[offset + 12] = -1;
  }
}

/** @private */
const SceneGISLocalLights = {};

SceneGISLocalLights.prepare = function (scene, camera = scene.camera) {
  scene.frameState._sceneGISLocalLightTextureCount = 0;
  const collection = scene._sceneGISLights;
  if (!collection) {
    return;
  }
  const state =
    collection._state ?? (collection._state = createState(collection));
  state.count = 0;
  if (typeof collection.show !== "boolean") {
    throw new DeveloperError("Light collection show must be a boolean.");
  }
  for (const [strip, emitter] of collection._emitters) {
    strip._validate();
    emitter.show = strip.showEmitter;
    const radiance = emitter.appearance.material.uniforms.radiance;
    radiance.x = strip.color.red * strip.emissiveIntensity;
    radiance.y = strip.color.green * strip.emissiveIntensity;
    radiance.z = strip.color.blue * strip.emissiveIntensity;
  }
  if (!collection.show || collection.length === 0) {
    state.tiles = state.tiles?.destroy();
    return;
  }
  if (scene.mode !== SceneMode.SCENE3D) {
    throw new DeveloperError("Local lighting requires SCENE3D.");
  }
  let rectangles = false;
  for (const light of collection._lights) {
    const strip = light instanceof SceneGISStripLight;
    const rectangle = strip || light instanceof SceneGISRectAreaLight;
    const spot = light instanceof SceneGISSpotLight;
    if (!strip) {
      if (rectangle) {
        Validation.rectangle(light);
      } else {
        Validation.point(light);
        if (spot) {
          Validation.spot(light);
        }
      }
    }
    if (!light.show || light.intensity === 0) {
      continue;
    }
    state.tiles ??= new LightTiles(scene.context);
    if (strip) {
      for (const segment of light._segments) {
        packLight(state, camera.viewMatrix, light, segment, true, false, true);
      }
    } else {
      packLight(state, camera.viewMatrix, light, light, rectangle, spot, false);
    }
    rectangles ||= rectangle;
  }
  if (state.count) {
    state.tiles.hasRectangles = rectangles;
    scene.frameState._sceneGISLocalLightTextureCount = 1;
    state.tiles.update(
      state.count,
      camera,
      scene.context.drawingBufferWidth,
      scene.context.drawingBufferHeight,
    );
  } else {
    state.tiles = state.tiles?.destroy();
  }
};

SceneGISLocalLights.receiver = function (scene, command) {
  const state = scene._sceneGISLights?._state;
  if (
    !state?.count ||
    !scene.frameState.passes.render ||
    !passes.includes(command.pass) ||
    command.owner?._sceneGISWater ||
    !command.shaderProgram
  ) {
    return command;
  }
  const shader = command.shaderProgram;
  let info = state.shaders.get(shader);
  if (!info) {
    const fs = shader.fragmentShaderSource;
    const qualifies =
      fs.sources.some((s) => s.includes("SCENEGIS_LOCAL_LIGHT_RECEIVER")) ||
      (ShaderSource.findPositionVarying(fs) !== undefined &&
        fs.sources.some((s) => phongPattern.test(s)));
    info = { qualifies, program: undefined };
    state.shaders.set(shader, info);
  }
  if (!info.qualifies) {
    return command;
  }
  let result = state.receivers.get(command);
  if (!result) {
    result = {};
    state.receivers.set(command, result);
  }
  let program = info.program;
  if (!program) {
    program = scene.context.shaderCache.getDerivedShaderProgram(
      shader,
      "sceneGIS_localLights",
    );
  }
  if (!program) {
    const fs = shader.fragmentShaderSource.clone();
    const vs = shader.vertexShaderSource.clone();
    fs.defines.push("SCENEGIS_LOCAL_LIGHTS");
    vs.defines.push("SCENEGIS_LOCAL_LIGHTS");
    const phong = fs.sources.some((s) => phongPattern.test(s));
    const model = fs.sources.some((s) => s.includes("computePbrLighting"));
    fs.sources.unshift(localLights);
    if (model) {
      fs.sources.push(localPbr);
    }
    if (phong && !fs.defines.includes("SCENEGIS_DEFERRED_PHONG_LIGHTING")) {
      const varying = ShaderSource.findPositionVarying(fs);
      fs.sources.push(`vec3 sceneGISLocalPositionEC() { return ${varying}; }`);
    }
    program = scene.context.shaderCache.createDerivedShaderProgram(
      shader,
      "sceneGIS_localLights",
      {
        vertexShaderSource: vs,
        fragmentShaderSource: fs,
        attributeLocations: shader._attributeLocations,
      },
    );
  }
  info.program = program;
  if (!result.uniformMap || result.sourceUniforms !== command.uniformMap) {
    result.sourceUniforms = command.uniformMap;
    result.uniformMap = combine(state.uniforms, command.uniformMap);
  }
  result.command = DrawCommand.shallowClone(command, result.command);
  result.command.shaderProgram = program;
  result.command.uniformMap = result.uniformMap;
  return result.command;
};

export default SceneGISLocalLights;
