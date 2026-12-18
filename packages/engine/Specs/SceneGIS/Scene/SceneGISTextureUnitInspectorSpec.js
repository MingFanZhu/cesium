import { RuntimeError } from "@cesium/core";
import {
  DrawCommand,
  Pass,
  Scene,
  SceneGISTextureUnitInspector,
  ShaderProgram,
  SharedContext,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";

const zeroFragment = "void main() { out_FragColor = vec4(1.0); }";
const singleFragment =
  "uniform sampler2D u_image; void main() { out_FragColor = texture(u_image, vec2(0.5)); }";

describe(
  "SceneGIS/Scene/SceneGISTextureUnitInspector",
  function () {
    let scene;
    let context;
    let inspector;
    let programs;

    beforeEach(function () {
      scene = createScene();
      context = scene.context;
      programs = [];
    });

    afterEach(function () {
      for (const program of programs) {
        program.destroy();
      }
      if (!scene.isDestroyed()) {
        scene.destroyForSpecs();
      }
      inspector = undefined;
    });

    function quad(fragment, overrides) {
      const command = context.createViewportQuadCommand(fragment, overrides);
      programs.push(command.shaderProgram);
      return command;
    }

    function newInspector(options) {
      inspector = new SceneGISTextureUnitInspector({ scene, ...options });
      return inspector;
    }

    it("restores the original entry, isolates snapshots and follows Context lifetime", function () {
      const draw = context.draw;
      const request = spyOn(scene, "requestRender");
      expect(() => new SceneGISTextureUnitInspector()).toThrowDeveloperError();
      for (const maxRecords of [null, 0, 1.5, Infinity]) {
        expect(() => newInspector({ maxRecords })).toThrowDeveloperError();
      }
      const capture = newInspector();
      expect(capture.active).toBe(false);
      expect(context.draw).toBe(draw);
      expect(capture.getReport()).toBeUndefined();
      expect(capture.stop()).toBeUndefined();
      expect(() => newInspector()).toThrowDeveloperError();
      expect(() => capture.start(null)).toThrowDeveloperError();

      const other = createScene();
      try {
        const otherDraw = other.context.draw;
        const second = new SceneGISTextureUnitInspector({ scene: other });
        capture.start("first");
        expect(context.draw).not.toBe(draw);
        expect(other.context.draw).toBe(otherDraw);
        expect(second.active).toBe(false);
        expect(() => capture.start("overwrite")).toThrowDeveloperError();
        expect(request).not.toHaveBeenCalled();
        const snapshot = capture.getReport();
        expect(snapshot.summary.attemptedDraws).toBe(0);
        expect(snapshot.peaks).toEqual({
          vertex: null,
          fragment: null,
          combined: null,
          bindings: null,
        });
        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(Object.isFrozen(snapshot.records)).toBe(true);
        expect(Object.isFrozen(snapshot.summary)).toBe(true);
        expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
        const final = capture.stop();
        expect(capture.getReport()).toBe(final);
        expect(capture.stop()).toBe(final);
        expect(context.draw).toBe(draw);
        expect(Object.hasOwn(context, "draw")).toBe(false);

        capture.start("second");
        expect(capture.getReport().label).toBe("second");
        expect(final.label).toBe("first");
        capture.destroy();
        expect(capture.isDestroyed()).toBe(true);
        expect(() => capture.active).toThrowDeveloperError();
        expect(() => capture.getReport()).toThrowDeveloperError();
        expect(context.draw).toBe(draw);

        const replacement = newInspector();
        replacement.start();
        scene.destroyForSpecs();
        expect(replacement.isDestroyed()).toBe(true);
        expect(second.isDestroyed()).toBe(false);
        expect(() => newInspector()).toThrowDeveloperError();
      } finally {
        other.destroyForSpecs();
      }
    });

    it("registers one inspector for two scenes sharing a backing Context", function () {
      const shared = new SharedContext();
      const firstCanvas = createCanvas(4, 4);
      const secondCanvas = createCanvas(4, 4);
      const first = new Scene({ canvas: firstCanvas, contextOptions: shared });
      const second = new Scene({
        canvas: secondCanvas,
        contextOptions: shared,
      });
      try {
        const draw = second.context.draw;
        const capture = new SceneGISTextureUnitInspector({ scene: first });
        expect(
          () => new SceneGISTextureUnitInspector({ scene: second }),
        ).toThrowDeveloperError();
        capture.start();
        expect(first.context.draw).toBe(second.context.draw);
        expect(second.context.draw).not.toBe(draw);
        first.destroy();
        expect(capture.isDestroyed()).toBe(false);
        expect(capture.stop().summary.attemptedDraws).toBe(0);
        expect(second.context.draw).toBe(draw);
        second.destroy();
        expect(capture.isDestroyed()).toBe(true);
      } finally {
        if (!first.isDestroyed()) {
          first.destroy();
        }
        if (!second.isDestroyed()) {
          second.destroy();
        }
        firstCanvas.remove();
        secondCanvas.remove();
      }
    });

    it("observes the explicit program with identical pixels, GL calls and native return across activation", function () {
      const nativeDraw = spyOn(context, "draw").and.callThrough();
      const command = quad(zeroFragment, { pass: Pass.OPAQUE });
      const chosen = quad(singleFragment).shaderProgram;
      const gl = context._gl;
      const capture = newInspector();
      const uniform = jasmine
        .createSpy("uniform")
        .and.callFake(() => context.defaultTexture);
      const uniformMap = { u_image: uniform };
      const args = [command, undefined, chosen, uniformMap];
      const expectedResult = context.draw(...args);
      expect(expectedResult).toBeUndefined();
      expect(command.shaderProgram._program).toBeUndefined();
      expect(chosen._program).toBeDefined();

      const keys = [
        "drawArrays",
        "drawElements",
        "getParameter",
        "getProgramParameter",
        "getActiveUniform",
        "getUniformLocation",
        "linkProgram",
        "useProgram",
      ];
      const glSpies = keys.map((name) => spyOn(gl, name).and.callThrough());
      function drawSample() {
        glSpies.forEach((spy) => spy.calls.reset());
        uniform.calls.reset();
        const result = context.draw(...args);
        expect(result).toBe(expectedResult);
        expect(nativeDraw.calls.mostRecent().object).toBe(context);
        expect(nativeDraw.calls.mostRecent().args).toEqual(args);
        expect(uniform).toHaveBeenCalledTimes(1);
        return {
          calls: glSpies.map((spy) => spy.calls.count()),
          pixels: Array.from(context.readPixels({ width: 1, height: 1 })),
        };
      }

      const before = drawSample();
      expect(before.calls[0] + before.calls[1]).toBe(1);
      // WebGL validation makes the native draw query VALIDATE_STATUS.
      expect(before.calls.slice(2, 7)).toEqual([
        0,
        Number(context.validateShaderProgram),
        0,
        0,
        0,
      ]);
      expect(before.pixels).toEqual([255, 255, 255, 255]);
      capture.start();
      const reads = jasmine.createSpy("fragment text reads");
      const fragment = chosen._fragmentShaderText;
      Object.defineProperty(chosen, "_fragmentShaderText", {
        configurable: true,
        get() {
          reads();
          return fragment;
        },
      });
      expect(drawSample()).toEqual(before);
      const early = capture.getReport();
      expect(drawSample()).toEqual(before);
      const final = capture.stop();

      expect(early.records[0].drawCount).toBe(1);
      expect(final.records[0]).toEqual(
        jasmine.objectContaining({
          programId: chosen.id,
          pass: Pass.OPAQUE,
          role: "unknown",
          drawCount: 2,
          usage: { vertex: 0, fragment: 1, combined: 1, bindings: 1 },
          samplers: [
            {
              name: "u_image",
              bindingName: "u_image",
              type: "sampler2D",
              stage: "fragment",
              firstUnit: 0,
              count: 1,
              automatic: false,
            },
          ],
        }),
      );
      expect(reads).toHaveBeenCalledTimes(1);
      expect(Object.isFrozen(final.records[0].samplers[0])).toBe(true);
      expect(Object.isFrozen(final.peaks.bindings.samplerNames)).toBe(true);
      expect(context.draw).toBe(nativeDraw);
      expect(drawSample()).toEqual(before);
      expect(nativeDraw).toHaveBeenCalledTimes(5);
      expect(gl.getError()).toBe(0);
    });

    it("distinguishes zero bindings from uncertain stage attribution and keeps pass groups separate", function () {
      const constant = quad(zeroFragment);
      const shared = ShaderProgram.fromCache({
        context,
        vertexShaderSource: `
          in vec4 position;
          uniform highp sampler2D u_shared;
          void main() {
            gl_Position = vec4(position.xyz * texture(u_shared, vec2(0.5)).r, position.w);
          }`,
        fragmentShaderSource: `
          uniform highp sampler2D u_shared;
          void main() { out_FragColor = texture(u_shared, vec2(0.5)); }`,
        attributeLocations: { position: 0 },
      });
      programs.push(shared);
      const sharedCommand = DrawCommand.shallowClone(constant);
      sharedCommand.shaderProgram = shared;
      sharedCommand.pass = Pass.OPAQUE;
      sharedCommand.uniformMap = { u_shared: () => context.defaultTexture };

      const capture = newInspector();
      capture.start();
      constant.execute(context);
      sharedCommand.execute(context);
      sharedCommand.pass = Pass.TRANSLUCENT;
      sharedCommand.execute(context);
      const report = capture.stop();
      const [zero, opaque, translucent] = report.records;
      expect(zero.usage).toEqual({
        vertex: 0,
        fragment: 0,
        combined: 0,
        bindings: 0,
      });
      expect(opaque.usage).toEqual({
        vertex: null,
        fragment: null,
        combined: null,
        bindings: 1,
      });
      expect(opaque.samplers[0].stage).toBe("unknown");
      expect(opaque.linkId).toBe(translucent.linkId);
      expect(opaque.pass).toBe(Pass.OPAQUE);
      expect(translucent.pass).toBe(Pass.TRANSLUCENT);
      expect(report.summary.unresolvedDraws).toBe(2);
      expect(report.peaks.fragment.value).toBe(0);
      expect(report.peaks.bindings.value).toBe(1);
    });

    it("keeps the late peak and both original failure paths after the regular records fill", function () {
      const capture = newInspector({ maxRecords: 1 });
      const constant = quad(zeroFragment);
      const sampler = quad(
        `uniform sampler2D u_images[2];
         void main() { out_FragColor = 0.5 * (texture(u_images[0], vec2(0.5)) + texture(u_images[1], vec2(0.5))); }`,
        {
          uniformMap: {
            u_images: () => [context.defaultTexture, context.defaultTexture],
          },
        },
      );
      const invalid = quad(
        "uniform sampler2D u_unlinked; void main() { invalid GLSL; }",
      );
      spyOn(console, "error");
      const failure = new Error(`sentinel ${"x".repeat(600)}`);
      const gl = context._gl;
      const submit = spyOn(gl, "drawElements").and.callThrough();

      capture.start("bounded");
      constant.execute(context);
      sampler.execute(context);
      constant.execute(context);
      expect(() => invalid.execute(context)).toThrowError(RuntimeError);
      const unlinked = capture.getReport().lastFailure;
      expect(unlinked).toEqual(
        jasmine.objectContaining({
          linkId: null,
          programId: invalid.shaderProgram.id,
          linkStatus: "unconfirmed",
          candidateNames: ["u_unlinked"],
        }),
      );

      const throwingUniform = jasmine
        .createSpy("throwing uniform")
        .and.callFake(() => {
          throw failure;
        });
      expect(() =>
        context.draw(sampler, undefined, undefined, {
          u_images: throwingUniform,
        }),
      ).toThrow(failure);
      expect(throwingUniform).toHaveBeenCalledTimes(1);
      expect(submit).toHaveBeenCalledTimes(3);
      const report = capture.stop();
      expect(report.records.length).toBe(1);
      expect(report.records[0].drawCount).toBe(2);
      expect(report.peaks.fragment).toEqual(
        jasmine.objectContaining({
          value: 2,
          programId: sampler.shaderProgram.id,
          samplerNames: ["u_images"],
        }),
      );
      expect(report.lastFailure).toEqual(
        jasmine.objectContaining({
          linkId: report.peaks.fragment.linkId,
          programId: sampler.shaderProgram.id,
          linkStatus: "linked",
          candidateNames: ["u_images"],
          errorName: "Error",
          message: failure.message.slice(0, 512),
        }),
      );
      expect(report.summary).toEqual({
        attemptedDraws: 5,
        returnedDraws: 3,
        failedDraws: 2,
        unresolvedDraws: 0,
        omittedDraws: 1,
      });
      expect(gl.getError()).toBe(0);
    });

    it("observes SpectorJS relinks as separate groups without changing the first report", function () {
      const hadSpector = Object.hasOwn(globalThis, "spector");
      const previousSpector = globalThis.spector;
      globalThis.spector = {};
      try {
        const command = quad(singleFragment, {
          uniformMap: {
            u_image: () => context.defaultTexture,
            u_relinked: () => context.defaultTexture,
          },
        });
        const capture = newInspector();
        capture.start();
        command.execute(context);
        const before = capture.getReport();

        const program = command.shaderProgram;
        const rebuilt = jasmine.createSpy("relinked");
        const error = jasmine.createSpy("link error");
        program._program.__SPECTOR_rebuildProgram(
          program._vertexShaderText,
          program._fragmentShaderText.replaceAll("u_image", "u_relinked"),
          rebuilt,
          error,
        );
        expect(rebuilt).toHaveBeenCalledOnceWith(program._program);
        expect(error).not.toHaveBeenCalled();

        command.execute(context);
        const report = capture.stop();
        const [oldLink, newLink] = report.records;
        expect(oldLink).toEqual(before.records[0]);
        expect(oldLink.programId).toBe(newLink.programId);
        expect(oldLink.linkId).not.toBe(newLink.linkId);
        expect(oldLink.samplers[0].name).toBe("u_image");
        expect(newLink.samplers[0].name).toBe("u_relinked");
      } finally {
        if (hadSpector) {
          globalThis.spector = previousSpector;
        } else {
          delete globalThis.spector;
        }
      }
    });

    it("leaves program preparation pending until native draw needs it", function () {
      const gl = context._gl;
      const extension = gl.getExtension("KHR_parallel_shader_compile");
      if (!extension) {
        return;
      }
      const link = spyOn(gl, "linkProgram").and.callThrough();
      const queryParameter = gl.getProgramParameter.bind(gl);
      const query = spyOn(gl, "getProgramParameter").and.callFake(
        (program, parameter) =>
          parameter === extension.COMPLETION_STATUS_KHR
            ? false
            : queryParameter(program, parameter),
      );
      const command = quad(zeroFragment);
      const program = command.shaderProgram;
      expect(program._prepare()).toBe(false);
      const pendingLink = program._pendingLink;
      const queries = query.calls.count();
      const capture = newInspector();
      capture.start();
      expect(capture.getReport().summary.attemptedDraws).toBe(0);
      expect(query.calls.count()).toBe(queries);
      expect(program._pendingLink).toBe(pendingLink);
      query.and.callThrough();
      command.execute(context);
      expect(capture.stop().records[0].usage.bindings).toBe(0);
      expect(link).toHaveBeenCalledTimes(1);
      expect(gl.getError()).toBe(0);
    });
  },
  "WebGL",
);
