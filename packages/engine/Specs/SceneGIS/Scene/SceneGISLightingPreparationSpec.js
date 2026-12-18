import { RuntimeError } from "@cesium/core";
import { ShaderProgram } from "../../../index.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISLightingPreparation", function () {
  let scene;
  let renderer;

  beforeEach(function () {
    scene = createScene({ scene3DOnly: true });
    renderer = scene._sceneGISDeferred;
  });

  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
  });

  it("validates the target and leaves rendering alone without parallel compile support", function () {
    const gl = scene.context._gl;
    const nativeExtension = gl.getExtension.bind(gl);
    const extension = spyOn(gl, "getExtension").and.callFake((name) =>
      name === "KHR_parallel_shader_compile" ? null : nativeExtension(name),
    );
    const renderRequest = spyOn(scene, "requestRender").and.callThrough();
    const prepare = spyOn(
      ShaderProgram.prototype,
      "_prepare",
    ).and.callThrough();
    expect(() => renderer.prepareLightingPrograms()).toThrowDeveloperError();
    expect(() =>
      renderer.prepareLightingPrograms({ debugTint: 1 }),
    ).toThrowDeveloperError();
    expect(extension).not.toHaveBeenCalled();

    const request = renderer.prepareLightingPrograms({ debugTint: true });
    expect(request.status).toBe("unsupported");
    expect(request.error).toBeUndefined();
    expect(extension).toHaveBeenCalledOnceWith("KHR_parallel_shader_compile");
    expect(renderRequest).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(renderer._lightingPreparation).toBeUndefined();
    expect(scene.debugShowCommands).toBe(false);
    request.release();
    request.release();
    expect(request.status).toBe("released");
  });

  it("reuses targets, isolates a replacement from old releases and cancels on destruction", function () {
    const gl = scene.context._gl;
    if (!gl.getExtension("KHR_parallel_shader_compile")) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const renderRequest = spyOn(scene, "requestRender").and.callThrough();
    const first = renderer.prepareLightingPrograms({ debugTint: true });
    expect(first.status).toBe("pending");
    expect(renderer.prepareLightingPrograms({ debugTint: true })).toBe(first);
    expect(renderRequest).toHaveBeenCalledTimes(1);
    const next = renderer.prepareLightingPrograms({ debugTint: false });
    expect(first.status).toBe("released");
    expect(next.status).toBe("pending");
    expect(renderRequest).toHaveBeenCalledTimes(2);
    first.release();
    expect(renderer.prepareLightingPrograms({ debugTint: false })).toBe(next);

    scene.destroyForSpecs();
    scene = undefined;
    expect(next.status).toBe("released");
    expect(next.error).toBeUndefined();
    next.release();
  });

  it("submits all distinct targets, then polls only the unfinished subset", function () {
    const gl = scene.context._gl;
    if (!gl.getExtension("KHR_parallel_shader_compile")) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const calls = [];
    let done = false;
    const slow = {
      _prepare() {
        calls.push("slow");
        return done;
      },
      isDestroyed() {
        return false;
      },
    };
    const fast = {
      _prepare() {
        calls.push("fast");
        return true;
      },
      isDestroyed() {
        return false;
      },
    };
    const shared = { main: { template: {} } };
    const selection = () => [[slow], [fast], [slow]];
    const program = (_context, pass) => pass[0];
    const renderRequest = spyOn(scene, "requestRender").and.callThrough();
    const request = renderer.prepareLightingPrograms({ debugTint: true });
    request.advance(shared, selection, program);
    expect(request.status).toBe("pending");
    expect(calls).toEqual(["slow", "fast"]);
    done = true;
    request.advance(shared, selection, program);
    expect(calls).toEqual(["slow", "fast", "slow"]);
    expect(request.status).toBe("ready");
    request.advance(shared, selection, program);
    expect(renderRequest).toHaveBeenCalledTimes(2);
    expect(calls.length).toBe(3);

    request.advance(undefined, selection, program);
    expect(request.status).toBe("released");
    expect(renderer._lightingPreparation).toBeUndefined();
  });

  it("keeps the original native failure on the handle and stops preparing", async function () {
    const gl = scene.context._gl;
    if (!gl.getExtension("KHR_parallel_shader_compile")) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const program = scene.context.createViewportQuadCommand(
      "void main() { invalid_shader; }",
    ).shaderProgram;
    const nativePrepare = program._prepare;
    let original;
    spyOn(program, "_prepare").and.callFake(function () {
      try {
        return nativePrepare.call(this);
      } catch (error) {
        original = error;
        throw error;
      }
    });
    spyOn(console, "error");

    const shared = { main: { template: {} } };
    const selection = () => [[program]];
    const request = renderer.prepareLightingPrograms({ debugTint: true });
    try {
      await pollToPromise(() => {
        request.advance(shared, selection, (_context, pass) => pass[0]);
        return request.status !== "pending";
      });
      expect(request.status).toBe("failed");
      expect(request.error).toBe(original);
      expect(request.error).toBeInstanceOf(RuntimeError);
      expect(program._pendingLink).toBeUndefined();
      expect(renderer._lightingPreparation).toBeUndefined();
      expect(program._cachedShader.count).toBe(1);
      request.release();
      expect(request.status).toBe("released");
      expect(request.error).toBe(original);
    } finally {
      request.release();
      program.destroy();
    }
  });
});
