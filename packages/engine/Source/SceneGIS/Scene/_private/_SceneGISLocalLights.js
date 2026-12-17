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
import LightInputs, {
  rectangleKind,
  spotKind,
  stripKind,
} from "./_SceneGISLightInputs.js";
import LightTiles from "./_SceneGISLightTiles.js";
import LightSelection from "./_SceneGISLightSelection.js";

const passes = [Pass.GLOBE, Pass.CESIUM_3D_TILE, Pass.OPAQUE, Pass.TRANSLUCENT];
const phongPattern = /czm_(?:private_phong|phong|translucentPhong)\s*\(/;

function createState(collection) {
  const state = {
    count: 0,
    tiles: undefined,
    receivers: new WeakMap(),
    shaders: new WeakMap(),
    selection: new LightSelection(),
    mainCount: 0,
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

function packLight(state, view, entry) {
  const { source, shape: light, rectangle, spot } = entry;
  const strip = source !== light;
  const data = state.tiles.parameters;
  const offset = state.count++ * 16;
  data[offset] = entry.x;
  data[offset + 1] = entry.y;
  data[offset + 2] = entry.z;
  data[offset + 3] = source.range * source.range;
  const color = source.color;
  const intensity = source.intensity * entry.fade;
  data[offset + 4] = color.red * intensity;
  data[offset + 5] = color.green * intensity;
  data[offset + 6] = color.blue * intensity;
  data[offset + 7] = rectangle ? 0 : light.radius * light.radius;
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
    const axes = state.tiles.capacity * 16 + (state.count - 1) * 8;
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

function prepareBlock(
  collection,
  lights,
  inputs,
  block,
  selection,
  main,
  direct,
) {
  const length = direct ? block.end - block.start : block.emitters.length;
  for (let j = 0; j < length; ++j) {
    const i = direct ? block.start + j : block.emitters[j];
    const light = lights[i];
    const kind = inputs.kinds[i];
    if (kind === stripKind) {
      if (main) {
        collection._updateStripEmitter(light);
      }
      if (direct && light.show && light.intensity > 0) {
        for (const segment of light._segments) {
          selection.consider(light, segment, true, false, inputs.luminances[i]);
        }
      }
      continue;
    }
    if (main && light.emitterPixelSize > 0) {
      collection._updatePointEmitter(light, light.emitterPixelSize, 1);
    }
    if (!collection.show || !light.show || light.intensity === 0) {
      continue;
    }
    if (direct) {
      selection.consider(
        light,
        light,
        kind === rectangleKind,
        kind === spotKind,
        inputs.luminances[i],
      );
    } else if (light.emitterPixelSize === undefined) {
      selection.considerEmitter(light, inputs.luminances[i]);
    }
  }
}

SceneGISLocalLights.prepare = function (
  scene,
  camera = scene.camera,
  width = scene.context.drawingBufferWidth,
  height = scene.context.drawingBufferHeight,
) {
  scene.frameState._sceneGISLocalLightTextureCount = 0;
  const collection = scene._sceneGISLights;
  if (!collection) {
    return;
  }
  const state =
    collection._state ?? (collection._state = createState(collection));
  const main = camera === scene.camera;
  const selection = state.selection;
  collection._validateBudget();
  if (typeof collection.show !== "boolean") {
    throw new DeveloperError("Light collection show must be a boolean.");
  }
  if (
    scene.mode !== SceneMode.SCENE3D &&
    collection.show &&
    collection.length
  ) {
    throw new DeveloperError("Local lighting requires SCENE3D.");
  }
  const inputs = collection._inputs ?? (collection._inputs = new LightInputs());
  const lights = collection._getLights();
  inputs.refresh(lights);
  if (
    main &&
    inputs.mainViewReady &&
    selection.matchesView(collection, camera, width, height)
  ) {
    scene.frameState._sceneGISLocalLightTextureCount = state.count > 0 ? 1 : 0;
    return;
  }
  // A probe borrows the same table. Only a successfully prepared main view can be reused.
  inputs.mainViewReady = false;
  state.count = 0;
  if (main) {
    state.mainCount = 0;
    ++collection._pointFrame;
  }
  selection.begin(collection, camera, width, height);
  const lighting = collection.show && collection.maximumLightsPerView > 0;
  const distance = collection.maximumLightingDistance;
  const position = camera.positionWC;
  let hasEnabledSources = false;
  for (const block of inputs.blocks) {
    if (block.dirty) {
      block.update(lights);
    }
    const enabled = lighting && block.hasEnabledSources;
    hasEnabledSources ||= enabled;
    const direct =
      enabled &&
      (distance === Infinity || !block.beyond(position, distance)) &&
      selection.intersectsBlock(block);
    if (direct || main) {
      prepareBlock(collection, lights, inputs, block, selection, main, direct);
    }
  }
  selection.finish();
  if (main) {
    collection._finishPointEmitters(selection);
  }
  const entries = selection.entries;
  if (!entries.length) {
    if (!hasEnabledSources) {
      state.tiles = state.tiles?.destroy();
    }
  } else {
    if (!state.tiles || entries.length > state.tiles.capacity) {
      state.tiles?.destroy();
      state.tiles = new LightTiles(scene.context, entries.length);
    }
    state.tiles.hasRectangles = false;
    const view = camera.viewMatrix;
    for (const entry of entries) {
      packLight(state, view, entry);
      state.tiles.hasRectangles ||= entry.rectangle;
    }
    state.tiles.update(entries, width, height);
    scene.frameState._sceneGISLocalLightTextureCount = 1;
  }
  if (main) {
    state.mainCount = state.count;
    inputs.mainViewReady = true;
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
