import {
  ShaderProgram,
  _SceneGISShaderPreparation as ShaderPreparation,
} from "../../../index.js";
import createContext from "../../../../../Specs/createContext.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Renderer/SceneGISShaderPreparation", function () {
  let context;
  let command;

  beforeEach(function () {
    context = createContext();
    command = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }",
    );
  });

  afterEach(function () {
    command.shaderProgram.destroy();
    context.destroyForSpecs();
  });

  function holdCompletion() {
    const gl = context._gl;
    const extension = gl.getExtension("KHR_parallel_shader_compile");
    if (!extension) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const getParameter = gl.getProgramParameter.bind(gl);
    let held = true;
    const query = spyOn(gl, "getProgramParameter").and.callFake(
      function (program, name) {
        if (name === extension.COMPLETION_STATUS_KHR && held) {
          return false;
        }
        return getParameter(program, name);
      },
    );
    return {
      query,
      release: () => {
        held = false;
      },
    };
  }

  it("polls without link or reflection queries, then draws the compiled program", async function () {
    const gl = context._gl;
    const completion = holdCompletion();
    const compile = spyOn(gl, "compileShader").and.callThrough();
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const program = command.shaderProgram;
    expect(program._prepare()).toBe(false);
    expect(program._prepare()).toBe(false);
    expect(compile.calls.count()).toBe(2);
    expect(link.calls.count()).toBe(1);
    expect(
      completion.query.calls
        .allArgs()
        .some(
          (args) =>
            args[1] === gl.LINK_STATUS || args[1] === gl.ACTIVE_UNIFORMS,
        ),
    ).toBe(false);
    expect(program._program).toBeUndefined();
    completion.release();
    await pollToPromise(() => program._prepare());
    expect(program._pendingLink).toBeUndefined();
    command.execute(context);
    expect(Array.from(context.readPixels())).toEqual([0, 255, 0, 255]);
    expect(program._prepare()).toBe(true);
    expect(link.calls.count()).toBe(1);
  });

  it("preserves the current draw binding while another program finishes preparation", async function () {
    command.execute(context);
    const other = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }",
    );
    try {
      await pollToPromise(() => other.shaderProgram._prepare());
      expect(context._gl.getParameter(context._gl.CURRENT_PROGRAM)).toBe(
        command.shaderProgram._program,
      );
      command.execute(context);
      expect(Array.from(context.readPixels())).toEqual([0, 255, 0, 255]);
    } finally {
      other.shaderProgram.destroy();
    }
  });

  it("keeps warm draws live, wakes blocked draws and releases first-draw fences on cancellation", async function () {
    const completion = holdCompletion();
    const gate = ShaderPreparation.createFirstDrawGate(context);
    const frame = { afterRender: [] };
    function endFrame() {
      return frame.afterRender.splice(0).map((callback) => callback());
    }
    const gl = context._gl;
    const remove = spyOn(gl, "deleteSync").and.callThrough();
    const second = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(0.0, 0.0, 1.0, 1.0); }",
    );
    try {
      expect(gate.ready(frame, command.shaderProgram)).toBeFalse();
      expect(endFrame()).toContain(true);
      completion.release();
      await pollToPromise(
        () =>
          command.shaderProgram._prepare() && second.shaderProgram._prepare(),
      );
      expect(gate.ready(frame, command.shaderProgram)).toBeTrue();
      command.execute(context);
      expect(gate.ready(frame, second.shaderProgram)).toBeFalse();
      expect(endFrame()).toContain(true);
      expect(gate.ready(frame, command.shaderProgram)).toBeTrue();
      expect(gate.ready(frame, second.shaderProgram)).toBeFalse();
      await pollToPromise(() => {
        expect(endFrame()).toContain(true);
        return gate.ready(frame, second.shaderProgram);
      });
      expect(remove).toHaveBeenCalledTimes(1);
      second.execute(context);
      endFrame();
      gate.destroy();
      expect(remove).toHaveBeenCalledTimes(2);
      expect(endFrame()).not.toContain(true);
      expect(frame.afterRender.length).toBe(0);
    } finally {
      second.shaderProgram.destroy();
      gate.destroy();
    }
  });

  it("shares a pending cache entry and lets a synchronous bind finish it once", function () {
    holdCompletion();
    const program = command.shaderProgram;
    const create = spyOn(context._gl, "createProgram").and.callThrough();
    expect(program._prepare()).toBe(false);
    const shared = ShaderProgram.fromCache({
      context,
      vertexShaderSource: program.vertexShaderSource,
      fragmentShaderSource: program.fragmentShaderSource,
      attributeLocations: program._attributeLocations,
    });
    expect(shared).toBe(program);
    shared._bind();
    shared.destroy();
    context.shaderCache.destroyReleasedShaderPrograms();
    expect(program.isDestroyed()).toBe(false);
    expect(program._pendingLink).toBeUndefined();
    expect(program._prepare()).toBe(true);
    expect(create.calls.count()).toBe(1);
  });

  it("reclaims pending shaders and programs through cache release without querying status", function () {
    const completion = holdCompletion();
    const gl = context._gl;
    const program = command.shaderProgram;
    program._prepare();
    const pendingLink = program._pendingLink;
    const deleteShader = spyOn(gl, "deleteShader").and.callThrough();
    const deleteProgram = spyOn(gl, "deleteProgram").and.callThrough();
    completion.query.calls.reset();
    program.destroy();
    context.shaderCache.destroyReleasedShaderPrograms();
    expect(program.isDestroyed()).toBe(true);
    expect(deleteShader.calls.count()).toBe(2);
    expect(
      deleteProgram.calls
        .allArgs()
        .filter((args) => args[0] === pendingLink.program).length,
    ).toBe(1);
    expect(completion.query).not.toHaveBeenCalled();
    // The command no longer owns a cache reference after the explicit release.
    command.shaderProgram = { destroy() {} };
  });

  it("uses synchronous initialization when the extension is absent", function () {
    const gl = context._gl;
    const getExtension = gl.getExtension.bind(gl);
    spyOn(gl, "getExtension").and.callFake((name) =>
      name === "KHR_parallel_shader_compile" ? null : getExtension(name),
    );
    expect(command.shaderProgram._prepare()).toBe(true);
    expect(command.shaderProgram._pendingLink).toBeUndefined();
    command.execute(context);
    expect(Array.from(context.readPixels())).toEqual([0, 255, 0, 255]);
  });

  it("submits a batch before waiting, adopting pending programs and restoring the bound draw", function () {
    command.execute(context);
    const { shaderProgram: bound } = command;
    const gl = context._gl;
    const completion = holdCompletion();
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const first = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }",
    ).shaderProgram;
    const second = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(0.0, 0.0, 1.0, 1.0); }",
    ).shaderProgram;

    try {
      expect(first._prepare()).toBe(false);
      const originalPending = first._pendingLink.program;
      ShaderPreparation.prepareBatch(
        context,
        () => new Set([first, bound, second]),
      );

      expect(link).toHaveBeenCalledTimes(2);
      const firstWait = completion.query.calls
        .all()
        .find(({ args }) => args[1] === gl.LINK_STATUS);
      expect(link.calls.mostRecent().invocationOrder).toBeLessThan(
        firstWait.invocationOrder,
      );
      expect(first._program).toBe(originalPending);
      expect(second._program).toBe(link.calls.mostRecent().args[0]);
      expect(first._pendingLink).toBeUndefined();
      expect(second._pendingLink).toBeUndefined();
      expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(bound._program);

      completion.query.calls.reset();
      ShaderPreparation.prepareBatch(context, () => new Set([first, second]));
      expect(completion.query).not.toHaveBeenCalled();
      expect(link).toHaveBeenCalledTimes(2);
      command.execute(context);
      expect(Array.from(context.readPixels())).toEqual([0, 255, 0, 255]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  it("leaves single-program and unsupported batches to ordinary draws", function () {
    const gl = context._gl;
    const extension = gl.getExtension("KHR_parallel_shader_compile");
    const getExtension = gl.getExtension.bind(gl);
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const collect = jasmine
      .createSpy("collectPrograms")
      .and.returnValue(new Set([command.shaderProgram]));

    if (extension) {
      ShaderPreparation.prepareBatch(context, collect);
      expect(collect).toHaveBeenCalledTimes(1);
    }
    collect.calls.reset();
    spyOn(gl, "getExtension").and.callFake((name) =>
      name === "KHR_parallel_shader_compile" ? null : getExtension(name),
    );
    ShaderPreparation.prepareBatch(context, collect);
    expect(collect).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
    command.execute(context);
    expect(link).toHaveBeenCalledTimes(1);
    expect(Array.from(context.readPixels())).toEqual([0, 255, 0, 255]);
  });

  it("propagates a batch compile failure and leaves the other pending link with its cache owner", function () {
    command.execute(context);
    holdCompletion();
    const gl = context._gl;
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const deleteProgram = spyOn(gl, "deleteProgram").and.callThrough();
    const deleteShader = spyOn(gl, "deleteShader").and.callThrough();
    spyOn(console, "error");
    const failed = context.createViewportQuadCommand(
      "void main() { invalid_batch_shader; }",
    ).shaderProgram;
    const unfinished = context.createViewportQuadCommand(
      "void main() { out_FragColor = vec4(0.0, 0.0, 1.0, 1.0); }",
    ).shaderProgram;
    try {
      expect(() =>
        ShaderPreparation.prepareBatch(
          context,
          () => new Set([failed, unfinished]),
        ),
      ).toThrowError(/Fragment shader failed to compile/);
      const [failedLink, unfinishedLink] = link.calls.allArgs().map(([p]) => p);
      expect(failed._pendingLink).toBeUndefined();
      expect(unfinished._pendingLink.program).toBe(unfinishedLink);
      expect(deleteProgram.calls.allArgs()).toEqual([[failedLink]]);
      expect(deleteShader).toHaveBeenCalledTimes(2);
      expect(gl.getParameter(gl.CURRENT_PROGRAM)).toBe(
        command.shaderProgram._program,
      );
    } finally {
      failed.destroy();
      unfinished.destroy();
      context.shaderCache.destroyReleasedShaderPrograms();
    }
    expect(deleteProgram.calls.allArgs()).toEqual(link.calls.allArgs());
    expect(deleteShader).toHaveBeenCalledTimes(4);
    expect(failed.isDestroyed()).toBe(true);
    expect(unfinished.isDestroyed()).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("reports deferred link failure once and deletes pending handles", async function () {
    const completion = holdCompletion();
    command.shaderProgram.destroy();
    command = context.createViewportQuadCommand(
      "void main() { invalid_shader; }",
    );
    const program = command.shaderProgram;
    const deleteProgram = spyOn(context._gl, "deleteProgram").and.callThrough();
    spyOn(console, "error");
    expect(program._prepare()).toBe(false);
    const pendingLink = program._pendingLink;
    completion.release();
    let error;
    await pollToPromise(function () {
      try {
        program._prepare();
      } catch (caught) {
        error = caught;
      }
      return !!error;
    });
    expect(error.message).toContain("failed to compile");
    expect(program._pendingLink).toBeUndefined();
    program.destroy();
    context.shaderCache.destroyReleasedShaderPrograms();
    expect(
      deleteProgram.calls
        .allArgs()
        .filter((args) => args[0] === pendingLink.program).length,
    ).toBe(1);
    command.shaderProgram = { destroy() {} };
  });
});
