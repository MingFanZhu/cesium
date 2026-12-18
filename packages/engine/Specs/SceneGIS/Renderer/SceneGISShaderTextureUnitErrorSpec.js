import { RuntimeError } from "@cesium/core";
import { ShaderProgram } from "../../../index.js";
import shaderTextureUnitError from "../../../Source/SceneGIS/Renderer/_private/_SceneGISShaderTextureUnitError.js";
import createContext from "../../../../../Specs/createContext.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

const fragmentLog =
  "FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)";
const vertexLog =
  "VERTEX shader texture image units count exceeds MAX_VERTEX_TEXTURE_IMAGE_UNITS(32)";
const linkPrefix = "Program failed to link.  Link log: ";
const defaultVertex = "void main() { gl_Position = vec4(0.0); }";
const defaultFragment = "void main() { out_FragColor = vec4(1.0); }";

function samplerSource(count, output) {
  const samples = Array.from(
    { length: count },
    (_, i) => `texture(u_images[${i}], vec2(0.5))`,
  ).join(" + ");
  return `uniform highp sampler2D u_images[${count}];
void main() { ${output} = ${samples}; }`;
}

function captureError(action) {
  try {
    action();
  } catch (error) {
    return error;
  }
}

function expectTextureLimit(error, log, program, stage, limitName, limit) {
  expect(error).toBeInstanceOf(RuntimeError);
  const driverMessage = `${stage.toUpperCase()} shader texture image units count exceeds ${limitName}(${limit})`;
  const suffix =
    log?.trim() === driverMessage
      ? `\nSceneGIS: Insufficient texture units in the ${stage} shader (${limitName} = ${limit}) for ShaderProgram.id ${program.id}. Reduce active sampler inputs or split the draw.`
      : "";
  expect(error?.message).toBe(linkPrefix + log + suffix);
}

describe("SceneGIS/Renderer/SceneGISShaderTextureUnitError", function () {
  it("matches each complete driver message and preserves program id zero", function () {
    expect(shaderTextureUnitError(` \t${fragmentLog}\r\n`, 0)).toBe(
      "\nSceneGIS: Insufficient texture units in the fragment shader (MAX_TEXTURE_IMAGE_UNITS = 16) for ShaderProgram.id 0. Reduce active sampler inputs or split the draw.",
    );
    expect(shaderTextureUnitError(vertexLog, 7)).toBe(
      "\nSceneGIS: Insufficient texture units in the vertex shader (MAX_VERTEX_TEXTURE_IMAGE_UNITS = 32) for ShaderProgram.id 7. Reduce active sampler inputs or split the draw.",
    );
  });

  it("ignores unrelated, partial and contradictory logs", function () {
    for (const log of [
      undefined,
      null,
      "",
      "\n",
      "ERROR: 0:1: '[]' : array index for samplers must be constant",
      "Too many texture units",
      "FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS",
      fragmentLog.replace("16", ""),
      fragmentLog.replace("16", "16.0"),
      fragmentLog.replace(
        "MAX_TEXTURE_IMAGE_UNITS",
        "MAX_VERTEX_TEXTURE_IMAGE_UNITS",
      ),
      vertexLog.replace(
        "MAX_VERTEX_TEXTURE_IMAGE_UNITS",
        "MAX_TEXTURE_IMAGE_UNITS",
      ),
      `note: ${fragmentLog}`,
      `${fragmentLog}\n${vertexLog}`,
    ]) {
      expect(shaderTextureUnitError(log, 0)).toBe("");
    }
  });

  describe("native linking", function () {
    let context;
    let gl;
    let programs;

    beforeEach(function () {
      programs = [];
      if (window.webglStub) {
        pending("A real WebGL2 context is required");
      }
      context = createContext();
      if (!context.webgl2) {
        pending("WebGL2 is unavailable");
      }
      gl = context._gl;
      context.logShaderCompilation = false;
    });

    afterEach(function () {
      for (const program of programs) {
        program.destroy();
      }
      context?.destroyForSpecs();
      context = undefined;
    });

    function createProgram(vertex = defaultVertex, fragment = defaultFragment) {
      const program = ShaderProgram.fromCache({
        context,
        vertexShaderSource: vertex,
        fragmentShaderSource: fragment,
      });
      programs.push(program);
      return program;
    }

    it("preserves native queries at the fragment limit and annotates a synchronous failure", function () {
      const limit = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
      const valid = createProgram(
        defaultVertex,
        samplerSource(limit, "out_FragColor"),
      );
      const getParameter = spyOn(gl, "getProgramParameter").and.callThrough();
      const log = spyOn(gl, "getProgramInfoLog").and.callThrough();
      const link = spyOn(gl, "linkProgram").and.callThrough();
      valid._bind();

      expect(valid.maximumTextureUnitIndex).toBe(limit);
      expect(getParameter.calls.allArgs().map((args) => args[1])).toEqual([
        gl.LINK_STATUS,
        gl.ACTIVE_ATTRIBUTES,
        gl.ACTIVE_UNIFORMS,
      ]);
      expect(log).not.toHaveBeenCalled();
      expect(link).toHaveBeenCalledTimes(1);

      const program = createProgram(
        defaultVertex,
        samplerSource(limit + 1, "out_FragColor"),
      );
      const deleteShader = spyOn(gl, "deleteShader").and.callThrough();
      const deleteProgram = spyOn(gl, "deleteProgram").and.callThrough();
      spyOn(console, "error");
      const error = captureError(() => program._bind());
      expect(log).toHaveBeenCalledTimes(1);
      expectTextureLimit(
        error,
        log.calls.mostRecent()?.returnValue,
        program,
        "fragment",
        "MAX_TEXTURE_IMAGE_UNITS",
        limit,
      );
      expect(program._program).toBeUndefined();
      expect(program._pendingLink).toBeUndefined();
      expect(deleteShader).toHaveBeenCalledTimes(2);
      expect(deleteProgram).toHaveBeenCalledTimes(1);
      expect(link).toHaveBeenCalledTimes(2);
      expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(valid._program);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    });

    it("annotates an asynchronous vertex failure and preserves the native binding and cleanup", async function () {
      const extension = gl.getExtension("KHR_parallel_shader_compile");
      if (!extension) {
        pending("KHR_parallel_shader_compile is unavailable");
      }
      const limit = gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS);
      const valid = createProgram(samplerSource(limit, "gl_Position"));
      valid._bind();
      expect(valid.maximumTextureUnitIndex).toBe(limit);

      const program = createProgram(samplerSource(limit + 1, "gl_Position"));
      const nativeQuery = gl.getProgramParameter.bind(gl);
      const completion = extension.COMPLETION_STATUS_KHR;
      let hold = true;
      const query = spyOn(gl, "getProgramParameter").and.callFake(
        (handle, name) =>
          hold && name === completion ? false : nativeQuery(handle, name),
      );
      const log = spyOn(gl, "getProgramInfoLog").and.callThrough();
      const link = spyOn(gl, "linkProgram").and.callThrough();
      const deleteShader = spyOn(gl, "deleteShader").and.callThrough();
      const deleteProgram = spyOn(gl, "deleteProgram").and.callThrough();
      spyOn(console, "error");

      expect(program._prepare()).toBe(false);
      const handles = program._pendingLink;
      expect(program._prepare()).toBe(false);
      expect(query.calls.allArgs()).toEqual([
        [handles.program, completion],
        [handles.program, completion],
      ]);
      expect(log).not.toHaveBeenCalled();
      expect(deleteProgram).not.toHaveBeenCalled();
      expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(valid._program);

      hold = false;
      let error;
      await pollToPromise(() => {
        error = captureError(() => program._prepare());
        return error !== undefined;
      });

      expect(log).toHaveBeenCalledOnceWith(handles.program);
      expectTextureLimit(
        error,
        log.calls.mostRecent()?.returnValue,
        program,
        "vertex",
        "MAX_VERTEX_TEXTURE_IMAGE_UNITS",
        limit,
      );
      expect(program._program).toBeUndefined();
      expect(program._pendingLink).toBeUndefined();
      expect(deleteProgram).toHaveBeenCalledOnceWith(handles.program);
      expect(deleteShader.calls.allArgs()).toEqual([
        [handles.vertexShader],
        [handles.fragmentShader],
      ]);
      expect(link).toHaveBeenCalledTimes(1);
      expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(valid._program);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    });

    it("keeps unrelated native compile and link messages intact", function () {
      const shaderLog = spyOn(gl, "getShaderInfoLog").and.callThrough();
      const programLog = spyOn(gl, "getProgramInfoLog").and.callThrough();
      spyOn(console, "error");

      const compile = createProgram(
        defaultVertex,
        `
        uniform highp sampler2D u_images[2];
        uniform int u_index;
        void main() { out_FragColor = texture(u_images[u_index], vec2(0.5)); }`,
      );
      const compileError = captureError(() => compile._bind());
      expect(compileError).toBeInstanceOf(RuntimeError);
      expect(compileError?.message).toBe(
        `Fragment shader failed to compile.  Compile log: ${shaderLog.calls.mostRecent()?.returnValue}`,
      );
      expect(programLog).not.toHaveBeenCalled();

      const link = createProgram(
        "out vec3 v_link; void main() { v_link = vec3(1.0); gl_Position = vec4(0.0); }",
        "in vec4 v_link; void main() { out_FragColor = v_link; }",
      );
      const linkError = captureError(() => link._bind());
      expect(linkError).toBeInstanceOf(RuntimeError);
      expect(programLog).toHaveBeenCalledTimes(1);
      expect(linkError?.message).toBe(
        linkPrefix + programLog.calls.mostRecent()?.returnValue,
      );
    });
  });
});
