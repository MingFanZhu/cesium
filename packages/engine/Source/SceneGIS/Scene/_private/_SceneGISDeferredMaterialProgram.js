import ShaderSource from "../../../Renderer/ShaderSource.js";
import baseMaterial from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredBaseMaterial.js";
import capture from "../../../Shaders/SceneGIS/Rendering/SceneGISDeferredCapture.js";
import indirect from "../../../Shaders/SceneGIS/AmbientOcclusion/SceneGISAOMain.js";
import MaterialExtensions from "./_SceneGISDeferredMaterialExtensions.js";

const captureMain =
  "void main() { sceneGISDeferredMaterialMain(); sceneGISWriteDeferredMaterial(); }";
const combinedMain =
  "void main() { sceneGISDeferredMaterialMain(); sceneGISWriteDeferredMaterial(); sceneGISWriteExtensions(); }";
const replayMain = `${baseMaterial}
void main() {
  if (sceneGISReadDeferredSpecular(ivec2(gl_FragCoord.xy)).a != u_sceneGISDeferredGroup) { discard; }
  sceneGISDeferredMaterialMain();
  sceneGISWriteExtensions();
}`;

function geometrySources(shader, info, output, globeBlend, edl) {
  const fs = shader.fragmentShaderSource.clone();
  let vs = shader.vertexShaderSource;
  if (edl) {
    fs.defines.push("SCENEGIS_DEFERRED_POINT_EDL");
  }
  if (output.vectorDefine && !globeBlend) {
    fs.defines.push(output.vectorDefine);
  }
  fs.defines.push(...output.defines);
  if (info.model) {
    fs.defines.push(
      "SCENEGIS_DEFERRED_CAPTURE",
      "CESIUM_REDIRECTED_COLOR_OUTPUT",
    );
  } else if (info.phong) {
    fs.defines.push("SCENEGIS_DEFERRED_PHONG_CAPTURE");
  } else if (info.point) {
    fs.defines.push(
      "SCENEGIS_DEFERRED_POINT_CAPTURE",
      "SCENEGIS_DIRECT_SHADOW_RECEIVER",
    );
    vs = vs.clone();
    vs.defines.push("SCENEGIS_DEFERRED_POINT_CAPTURE");
  } else if (info.vector) {
    fs.defines.push("SCENEGIS_DEFERRED_VECTOR_CAPTURE");
  } else if (info.planar) {
    fs.defines.push("SCENEGIS_DEFERRED_PLANAR_CAPTURE");
    vs = vs.clone();
    vs.defines.push("SCENEGIS_DEFERRED_PLANAR_CAPTURE");
  } else if (info.globe) {
    fs.defines.push("SCENEGIS_DEFERRED_GLOBE_CAPTURE");
    if (globeBlend) {
      fs.defines.push("SCENEGIS_DEFERRED_GLOBE_BLEND");
    }
  } else {
    fs.defines.push("SCENEGIS_AO_MAIN", "SCENEGIS_AO_LOCATION 2");
    fs.sources.unshift(indirect);
  }
  fs.sources = fs.sources.map((source) =>
    ShaderSource.replaceMain(source, "sceneGISDeferredMaterialMain"),
  );
  fs.sources.push(capture);
  return { fs, vs };
}

function select(cache, shader, name, layout, output, info, globeBlend, edl) {
  let program = cache.getDerivedShaderProgram(shader, name);
  const replay = !layout.extensionCombined && info.extensions && layout.replay;
  const extensionName = replay ? `${name}_extensions` : undefined;
  let extensionProgram = replay
    ? cache.getDerivedShaderProgram(shader, extensionName)
    : undefined;
  if (program && (!replay || extensionProgram)) {
    return { program, extensionProgram };
  }

  const { fs, vs } = geometrySources(shader, info, output, globeBlend, edl);
  if (!program) {
    const fragment = fs.clone();
    if (layout.extensionDefine) {
      fragment.defines.push(layout.extensionDefine);
      fragment.sources.push(
        MaterialExtensions.captureSource(
          layout.extensionLayout,
          output.extension,
        ),
      );
    }
    fragment.sources.push(
      output.extension === undefined ? captureMain : combinedMain,
    );
    program = cache.createDerivedShaderProgram(shader, name, {
      vertexShaderSource: vs,
      fragmentShaderSource: fragment,
      attributeLocations: shader._attributeLocations,
    });
  }
  if (replay && !extensionProgram) {
    fs.defines.push(...replay.defines);
    fs.sources.push(
      MaterialExtensions.captureSource(
        layout.extensionLayout,
        replay.extension,
      ),
      replayMain,
    );
    extensionProgram = cache.createDerivedShaderProgram(shader, extensionName, {
      vertexShaderSource: vs,
      fragmentShaderSource: fs,
      attributeLocations: shader._attributeLocations,
    });
  }
  return { program, extensionProgram };
}

/** Native scene geometry capture and extension replay programs. @private */
const _SceneGISDeferredMaterialProgram = { select };

export default _SceneGISDeferredMaterialProgram;
