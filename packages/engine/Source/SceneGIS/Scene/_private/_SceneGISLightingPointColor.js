import combine from "../../../Core/combine.js";
import ShaderSource from "../../../Renderer/ShaderSource.js";
import baseMaterial from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredBaseMaterial.js";
import pointColor from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPointColor.js";
import pointEDL from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredPointEDL.js";
import composite from "../../../Shaders/SceneGIS/Reflections/SceneGISSSRComposite.js";
import MaterialExtensions from "./_SceneGISDeferredMaterialExtensions.js";

function createCommand(
  context,
  extensionLayout,
  compositeCommand,
  targetUniforms,
  source,
  debug,
) {
  const flags = source.shaderProgram.fragmentShaderSource.defines;
  const defines =
    compositeCommand.shaderProgram.fragmentShaderSource.defines.concat(
      "HDR",
      "SCENEGIS_POINT_COLOR_CORRECTION",
      flags.filter((name) =>
        [
          "HAS_MODEL_COLOR",
          "HAS_PRIMITIVE_OUTLINE",
          "SCENEGIS_DEFERRED_FEATURE_STYLE",
          "SCENEGIS_DEFERRED_OUTLINE_STYLE",
          "SCENEGIS_DEFERRED_POINT_EDL",
        ].includes(name),
      ),
    );
  defines.push("SCENEGIS_POINT_EDL_FUNCTION_ONLY");
  if (debug) {
    defines.push("SCENEGIS_DEFERRED_DEBUG_TINT");
  }
  return context.createViewportQuadCommand(
    new ShaderSource({
      defines,
      sources: [
        MaterialExtensions.lightingSource(extensionLayout),
        flags.includes("SCENEGIS_DEFERRED_POINT_EDL") ? pointEDL : "",
        baseMaterial,
        pointColor,
        composite,
      ],
    }),
    {
      renderState: compositeCommand.renderState,
      uniformMap: combine(source.uniformMap, targetUniforms),
    },
  );
}

/**
 * Owns the point-color commands and ordered sources for one main lighting layout.
 * @private
 */
class _SceneGISLightingPointColor {
  constructor(composite, opaqueColor) {
    this.sources = [];
    this._commands = new Map();
    this._round = 0;
    this._composite = composite;
    this._targetUniforms = combine(composite.uniformMap, {
      u_sceneGISPointLitColor: opaqueColor,
    });
  }

  static eligible(source) {
    const flags = source.shaderProgram.fragmentShaderSource.defines;
    return (
      flags.includes("HAS_POINT_CLOUD_COLOR_STYLE") &&
      flags.includes("LIGHTING_PBR") &&
      flags.includes("HAS_NORMALS")
    );
  }

  begin() {
    this.sources.length = 0;
    ++this._round;
  }

  create(context, extensionLayout, source, debug, appearanceUniforms) {
    return createCommand(
      context,
      extensionLayout,
      this._composite,
      combine(this._targetUniforms, appearanceUniforms),
      source,
      debug,
    );
  }

  command(context, extensionLayout, source, debug, appearanceUniforms) {
    let entry = this._commands.get(source);
    if (entry && entry.debug !== debug) {
      this._retire(source, entry);
      entry = undefined;
    }
    if (!entry) {
      const command = this.create(
        context,
        extensionLayout,
        source,
        debug,
        appearanceUniforms,
      );
      entry = { command, debug, round: undefined };
      this._commands.set(source, entry);
    }
    return entry;
  }

  submitted(entry) {
    entry.round = this._round;
  }

  retireUnused() {
    for (const [source, entry] of this._commands) {
      if (entry.round !== this._round) {
        this._retire(source, entry);
      }
    }
  }

  _retire(source, entry) {
    this._commands.delete(source);
    entry.command.shaderProgram.destroy();
  }

  release() {
    this.sources.length = 0;
    for (const [source, entry] of this._commands) {
      this._retire(source, entry);
    }
    this._composite = this._targetUniforms = undefined;
  }
}

export default _SceneGISLightingPointColor;
