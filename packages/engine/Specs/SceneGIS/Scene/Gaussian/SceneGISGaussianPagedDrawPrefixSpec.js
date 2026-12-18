import {
  BoundingRectangle,
  Cartesian3,
  Color,
  Matrix3,
  PerspectiveFrustum,
} from "@cesium/core";
import {
  Buffer,
  ClearCommand,
  PassState,
  ShaderSource,
  _SceneGISGaussianPagedDrawPrefix as pagedDrawPrefix,
  _SceneGISGaussianPagedRender as PagedRender,
  _SceneGISEnvironmentEffectsRenderer as EnvironmentRenderer,
} from "../../../../index.js";
import { pagedDrawRange } from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedDrawPrefix.js";
import sampleOrderGroups from "../../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedOrderGroups.js";
import createContext from "../../../../../../Specs/createContext.js";
import createScene from "../../../../../../Specs/createScene.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Draw prefix", function () {
  it("samples at most 64 ordered group heads using physical centers and R0 float32 keys", function () {
    const slots = Float32Array.from({ length: 190 }, (_, i) => 189 - i);
    const centers = new Float32Array(3 * slots.length + 1);
    for (let slot = 1; slot < slots.length; slot++) {
      centers[1 + 3 * slot] = 33 + (slot >= 183 ? 183 : slot) / 10;
    }
    const camera = [33, 0, 0, 1, 0, 0];
    const {
      keys,
      stride,
      camera: orderView,
    } = sampleOrderGroups(slots, centers, 1, camera);
    expect(stride).toBe(3);
    expect(keys.length).toBe(64);
    expect(Array.from(keys.subarray(0, 3))).toEqual(
      Array(3).fill(Math.fround(centers[1 + 3 * 183] - 33)),
    );
    expect(keys[3]).toBe(Math.fround(centers[1 + 3 * 180] - 33));
    expect(keys[63]).toBe(Math.fround(1e-5));
    expect(orderView).toBe(camera);
  });

  it("keeps groups tied at the float32 lower bound and falls back for an unsupported direction", function () {
    const frustum = new PerspectiveFrustum({
      near: 0.01,
      far: 100,
      fov: 1,
      aspectRatio: 1,
    });
    const state = {
      projection: frustum.projectionMatrix,
      currentFrustum: { x: frustum.near, y: frustum.far },
    };
    const render = {
      axes: Matrix3.IDENTITY,
      origin: Cartesian3.ZERO,
      eye: Cartesian3.ZERO,
    };
    const groups = {
      stride: 2,
      keys: Float32Array.of(1, 1e-5, 1e-5),
      camera: [0, 0, 0, 0, 0, -1],
    };
    expect(pagedDrawPrefix(6, groups, state, render)).toBe(6);

    frustum.near = 0.1;
    state.projection = frustum.projectionMatrix;
    state.currentFrustum.x = frustum.near;
    const epsilon = 16 * 2 ** -24;
    const z =
      -Math.fround(state.projection[14]) /
      (1 - Math.fround(state.projection[10]));
    const threshold = Math.fround(
      ((z * (1 - epsilon)) / (1 + epsilon)) * (1 - 16 * epsilon) - 0.05,
    );
    groups.keys = Float32Array.of(1, threshold, 1e-5);
    expect(pagedDrawPrefix(6, groups, state, render)).toBe(4);
    expect(
      pagedDrawPrefix(
        6,
        { ...groups, camera: [0, 0, 0, 0, 0, 1] },
        state,
        render,
      ),
    ).toBe(6);
  });

  function state(near, far) {
    const frustum = new PerspectiveFrustum({
      near,
      far,
      fov: 1,
      aspectRatio: 1,
    });
    return {
      projection: frustum.projectionMatrix,
      currentFrustum: { x: near, y: far },
    };
  }

  const identityEye = {
    axes: Matrix3.IDENTITY,
    origin: Cartesian3.ZERO,
    eye: Cartesian3.ZERO,
  };
  const orderCamera = [0, 0, 0, 0, 0, -1];

  it("only skips a group when its successor is strictly past the float32 upper bound", function () {
    const uniformState = state(1, 10);
    const epsilon = 16 * 2 ** -24;
    const a = -Math.fround(uniformState.projection[10]);
    const b = -Math.fround(uniformState.projection[14]);
    const far = Math.max(10, ((1 + epsilon) * b) / (a * (1 - epsilon) - 1));
    const tie = Math.fround((1 + 16 * epsilon) * far + 0.05);
    const keys = Float32Array.of(40, tie, 3, 0.2);
    const groups = { keys, stride: 1, camera: orderCamera };
    const range = {};
    pagedDrawRange(4, groups, uniformState, identityEye, 1, range);
    expect(range).toEqual({ start: 0, end: 3 });
    // Increase exactly one Float32 ULP, even if the double bound rounds up.
    new Uint32Array(keys.buffer)[1]++;
    pagedDrawRange(4, groups, uniformState, identityEye, 1, range);
    expect(range).toEqual({ start: 1, end: 3 });
    expect(pagedDrawPrefix(4, groups, uniformState, identityEye)).toBe(3);
    keys.set([40, 35, 30, 25]);
    pagedDrawRange(4, groups, uniformState, identityEye, 1, range);
    expect(range).toEqual({ start: 3, end: 4 });
  });

  it("uses the published camera and rounds down by the budget step independently of the group stride", function () {
    const groups = {
      stride: 2,
      keys: Float32Array.of(140, 132, 120, 106, 100.5),
      camera: [0, 0, 100, 0, 0, -1],
    };
    const uniformState = state(1, 10);
    const range = {};
    pagedDrawRange(10, groups, uniformState, identityEye, 3, range);
    expect(range).toEqual({ start: 3, end: 8 });
    pagedDrawRange(10, groups, uniformState, identityEye, 5, range);
    expect(range).toEqual({ start: 0, end: 8 });
    expect(pagedDrawPrefix(10, groups, uniformState, identityEye)).toBe(8);
  });

  it("retains the original tail without a finite upper bound or with flattened centers", function () {
    const groups = {
      stride: 1,
      keys: Float32Array.of(2e9, 1e9, 2, 0.2),
      camera: orderCamera,
    };
    const range = { start: 2 };
    const distant = state(1, 1e8);
    pagedDrawRange(4, groups, distant, identityEye, 1, range);
    expect(range).toEqual({ start: 0, end: 3 });
    const local = state(1, 10);
    const flattened = {
      ...identityEye,
      geometry: { flatten: {} },
      _depthAllowance: 0.5,
    };
    const prefix = pagedDrawPrefix(4, groups, local, flattened);
    pagedDrawRange(4, groups, local, flattened, 1, range);
    expect(range).toEqual({ start: 0, end: prefix });
    const wrongDirection = { ...groups, camera: [0, 0, 0, 0, 0, 1] };
    pagedDrawRange(4, wrongDirection, local, identityEye, 1, range);
    expect(range).toEqual({ start: 0, end: 4 });
    local.projection[8] = 0.2;
    pagedDrawRange(4, groups, local, identityEye, 1, range);
    expect(range).toEqual({ start: 0, end: 4 });
  });

  it("draws identical pixels with a shared offset VAO, then restores the original and skips empty commands", function () {
    const scene = createScene({
      canvas: createCanvas(48, 48),
      scene3DOnly: true,
      msaaSamples: 1,
    });
    const context = scene.context;
    const gl = context._gl;
    const renderer = new EnvironmentRenderer({ mode: "globe" });
    let render;
    try {
      expect(context.webgl2).toBeTrue();
      scene.highDynamicRange = true;
      scene.updateFrameState();
      scene.frameState.passes.render = true;
      renderer.attach(scene);
      renderer._forwardActive = true;
      const pass = new PassState(context);
      pass.viewport = new BoundingRectangle(
        0,
        0,
        context.drawingBufferWidth,
        context.drawingBufferHeight,
      );
      renderer._forwardPassState = pass;
      // Omit atmosphere resources while exercising the actual forward command
      // derivation, paged vertex shader, and WebGL2 instanced color draw.
      spyOn(renderer, "currentAerialProgram").and.returnValue({
        fragmentShaderSource: new ShaderSource({
          defines: ["SCENEGIS_NO_CLOUDS"],
          sources: [
            "vec3 sceneGISForwardAtmosphere(vec4 color) { return color.rgb; }",
          ],
        }),
      });
      const owner = { color: Color.WHITE, falloff: 1, _transformRevision: 1 };
      render = new PagedRender(owner, scene.frameState, 1024, 128, 0);
      owner._gpu = render;
      Matrix3.clone(Matrix3.IDENTITY, render.axes);
      const depths = [40, 30, 20, 8, 6, 4];
      const centers = new Float32Array(3 * depths.length);
      const words = new Uint32Array(8 * depths.length);
      for (let i = 0; i < depths.length; ++i) {
        centers.set([i % 2 ? -0.6 : 0.6, 0, -depths[i]], 3 * i);
        new Float32Array(words.buffer, 32 * i, 3).set(
          centers.subarray(3 * i, 3 * i + 3),
        );
        words.set(
          [
            0xe0080200,
            0xc000ae66,
            0x00ffae66,
            i % 2 ? 0x75ff0000 : 0x750000ff,
            0xffffffff,
          ],
          8 * i + 3,
        );
      }
      const ids = Float32Array.of(0, 1, 2, 3, 4, 5);
      render.upload(0, words);
      render.publish(ids, sampleOrderGroups(ids, centers, 0, orderCamera), 1);
      const command = render.command;
      const original = command.vertexArray;
      const corners = render.corners;
      const indices = render.indices;
      const instanced = spyOn(
        context,
        "glDrawArraysInstanced",
      ).and.callThrough();
      const upload = spyOn(indices, "copyFromArrayView").and.callThrough();
      const clear = new ClearCommand({ color: Color.BLACK, depth: 1 });
      const frustum = new PerspectiveFrustum({
        near: 1,
        far: 10,
        fov: 1,
        aspectRatio: 1,
      });
      function draw() {
        context.uniformState.updateFrustum(frustum);
        clear.execute(context, pass);
        const derived = renderer.forwardCommand(command);
        derived.execute(context, pass);
        return derived.vertexArray;
      }

      // Full normal publication with an incompatible transform for culling.
      owner._transformRevision = 2;
      expect(draw()).toBe(original);
      expect(instanced.calls.mostRecent().args[3]).toBe(6);
      const pixels = context.readPixels();
      expect(pixels.some((value, i) => i % 4 !== 3 && value > 0)).toBeTrue();
      owner._transformRevision = 1;
      const alias = draw();
      expect(alias).not.toBe(original);
      expect(instanced.calls.mostRecent().args).toEqual([
        gl.TRIANGLE_STRIP,
        0,
        4,
        4,
      ]);
      expect(alias.getAttribute(0).vertexBuffer).toBe(corners);
      expect(alias.getAttribute(1).vertexBuffer).toBe(indices);
      expect(alias.getAttribute(1).offsetInBytes).toBe(8);
      expect(alias.getAttribute(1).instanceDivisor).toBe(1);
      expect(context.readPixels()).toEqual(pixels);
      expect(draw()).toBe(alias);

      scene.frameState.passes.offscreen = true;
      expect(draw()).toBe(original);
      expect(context.readPixels()).toEqual(pixels);
      scene.frameState.passes.offscreen = false;
      frustum.far = 5;
      const secondAlias = draw();
      expect(secondAlias).not.toBe(alias);
      expect(secondAlias.getAttribute(1).vertexBuffer).toBe(indices);
      expect(secondAlias.getAttribute(1).offsetInBytes).toBe(16);
      expect(instanced.calls.mostRecent().args[3]).toBe(2);

      frustum.far = 100;
      expect(draw()).toBe(original);
      expect(instanced.calls.mostRecent().args[3]).toBe(6);
      frustum.near = 50;
      frustum.far = 200;
      const drawCount = instanced.calls.count();
      expect(draw()).toBe(original);
      expect(instanced.calls.count()).toBe(drawCount);
      frustum.near = 1;
      frustum.far = 10;
      expect(draw()).toBe(alias);
      expect(context.readPixels()).toEqual(pixels);
      expect(command.vertexArray).toBe(original);
      expect(command.instanceCount).toBe(6);
      expect(command.offset).toBe(0);
      expect(upload).not.toHaveBeenCalled();

      const deleteBuffer = spyOn(gl, "deleteBuffer").and.callThrough();
      const deleteVertexArray = spyOn(
        context,
        "glDeleteVertexArray",
      ).and.callThrough();
      render.destroy();
      render = undefined;
      expect(deleteVertexArray).toHaveBeenCalledTimes(3);
      expect(deleteBuffer).toHaveBeenCalledTimes(2);
      expect(original.isDestroyed()).toBeTrue();
      expect(alias.isDestroyed()).toBeTrue();
      expect(secondAlias.isDestroyed()).toBeTrue();
      expect(corners.isDestroyed()).toBeTrue();
      expect(indices.isDestroyed()).toBeTrue();
    } finally {
      render?.destroy();
      renderer.destroy();
      scene.destroyForSpecs();
    }
  });

  it("releases the integer texture and an allocated buffer if initialization stops before the VAO", function () {
    const context = createContext();
    const gl = context._gl;
    const deleteTexture = spyOn(gl, "deleteTexture").and.callThrough();
    const create = Buffer.createVertexBuffer;
    const failure = new Error("Vertex buffer allocation failed");
    let firstBuffer;
    spyOn(Buffer, "createVertexBuffer").and.callFake(function (options) {
      if (firstBuffer) {
        throw failure;
      }
      firstBuffer = create(options);
      return firstBuffer;
    });
    try {
      expect(() => new PagedRender({}, { context }, 1024, 128, 0)).toThrow(
        failure,
      );
      expect(firstBuffer.isDestroyed()).toBeTrue();
      expect(deleteTexture).toHaveBeenCalledTimes(1);
    } finally {
      context.destroyForSpecs();
    }
  });
});
