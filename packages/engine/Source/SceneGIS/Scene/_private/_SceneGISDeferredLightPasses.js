import combine from "../../../Core/combine.js";
import DrawCommand from "../../../Renderer/DrawCommand.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import classification from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredClassification.js";
import DeferredDebug from "./_SceneGISDeferredDebug.js";
import LightingMrt from "./_SceneGISLightingMrt.js";

function classificationProgram(context, shader) {
  const name = "sceneGIS_deferred_classification";
  let program = context.shaderCache.getDerivedShaderProgram(shader, name);
  if (!program) {
    const fs = shader.fragmentShaderSource.clone();
    fs.sources = fs.sources.map((source) =>
      ShaderSource.replaceMain(source, "sceneGISClassifiedLightingMain"),
    );
    fs.sources.push(classification);
    program = context.shaderCache.createDerivedShaderProgram(shader, name, {
      vertexShaderSource: shader.vertexShaderSource,
      fragmentShaderSource: fs,
      attributeLocations: shader._attributeLocations,
    });
  }
  return program;
}

/** Chooses the shared appearance and output for deferred light passes. @private */
class _SceneGISDeferredLightPasses {
  #classificationCommands = new WeakMap();
  #classificationTexture;

  constructor(classificationTexture) {
    this.#classificationTexture = classificationTexture;
  }

  release() {
    this.#classificationCommands = new WeakMap();
  }

  #classificationCommand(context, command) {
    const shader = command.shaderProgram;
    let cached = this.#classificationCommands.get(command);
    if (
      !cached ||
      cached.shader !== shader ||
      cached.sourceUniforms !== command.uniformMap
    ) {
      cached = {
        shader,
        program: classificationProgram(context, shader),
        sourceUniforms: command.uniformMap,
        command: new DrawCommand(),
        uniformMap: combine(
          { u_sceneGISClassification: this.#classificationTexture },
          command.uniformMap,
        ),
      };
      this.#classificationCommands.set(command, cached);
    }
    const derived = DrawCommand.shallowClone(command, cached.command);
    derived.shaderProgram = cached.program;
    derived.uniformMap = cached.uniformMap;
    return derived;
  }

  static #appearance(context, source, debug, classified, commands) {
    if (debug) {
      source = commands
        ? DeferredDebug.lighting(context, source, debug)
        : DeferredDebug.lightingProgram(context, source);
    }
    if (classified) {
      source = commands
        ? commands.#classificationCommand(context, source)
        : classificationProgram(context, source);
    }
    return source;
  }

  static #output(context, source, pass, scene, shared, split) {
    if (!pass) {
      return source;
    }
    return scene
      ? LightingMrt.command(scene, shared, source, pass, split)
      : LightingMrt.program(context, source, pass);
  }

  appearance(context, command, debugState, classified) {
    return _SceneGISDeferredLightPasses.#appearance(
      context,
      command,
      debugState,
      classified,
      this,
    );
  }

  static output(scene, shared, command, pass, split) {
    return _SceneGISDeferredLightPasses.#output(
      scene.context,
      command,
      pass,
      scene,
      shared,
      split,
    );
  }

  static program(context, [shader, pass, debug, classified]) {
    const source = _SceneGISDeferredLightPasses.#appearance(
      context,
      shader,
      debug,
      classified,
    );
    return _SceneGISDeferredLightPasses.#output(context, source, pass);
  }
}

export default _SceneGISDeferredLightPasses;
