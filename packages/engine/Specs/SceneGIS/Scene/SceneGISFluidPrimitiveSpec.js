import {
  BoxGeometry,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  JulianDate,
  Matrix4,
  OrthographicFrustum,
  PixelDatatype,
  PixelFormat,
  Quaternion,
} from "@cesium/core";
import {
  Transforms,
  Globe,
  SceneGISFluidPrimitive,
  SceneGISPlanarWorld,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  Primitive,
  PerInstanceColorAppearance,
  SceneTransforms,
  Framebuffer,
  Texture,
  SceneGISTemporalAntialiasing,
  SceneGISScreenSpaceReflections,
  Sampler,
  TextureMinificationFilter,
  TextureMagnificationFilter,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import useSynchronousShaders from "../Renderer/useSynchronousShaders.js";

describe("SceneGIS/Scene/SceneGISFluidPrimitive", function () {
  let scene, fluid, transform;
  const time = JulianDate.fromIso8601("2026-06-21T10:00:00Z");
  function point(x, y, z) {
    return Matrix4.multiplyByPoint(
      transform,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function direction(x, y, z) {
    return Matrix4.multiplyByPointAsVector(
      transform,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function render(seconds = 0) {
    scene.renderForSpecs(
      JulianDate.addSeconds(time, seconds, new JulianDate()),
    );
  }
  function box(center, dimensions, color) {
    return scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions,
            vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(color),
          },
        }),
        modelMatrix: Matrix4.multiplyByTranslation(
          transform,
          center,
          new Matrix4(),
        ),
        appearance: new PerInstanceColorAppearance({
          flat: true,
          translucent: false,
        }),
        asynchronous: false,
      }),
    );
  }
  function setup(planar = true, options = {}) {
    scene = createScene({ canvas: createCanvas(128, 128), scene3DOnly: true });
    useSynchronousShaders(scene.context);
    scene.highDynamicRange = true;
    scene.fog.enabled = false;
    scene.skyAtmosphere = scene.skyBox = scene.sun = scene.moon = undefined;
    if (planar) {
      transform = Matrix4.fromTranslation(
        new Cartesian3(20000000, -30000000, 100),
      );
      scene._initializeWorld(
        new SceneGISPlanarWorld({
          coordinateSystem: new SceneGISPlanarCoordinateSystem({
            extent: new SceneGISPlanarExtent({
              minimumX: 19999000,
              maximumX: 20001000,
              minimumY: -30001000,
              maximumY: -29999000,
            }),
          }),
          maximumLevel: 0,
        }),
      );
    } else {
      scene.globe = new Globe();
      scene.globe.showGroundAtmosphere = false;
      transform = Transforms.eastNorthUpToFixedFrame(
        Cartesian3.fromDegrees(0, 35, 100),
      );
    }
    scene.camera.setView({
      destination: point(0, -2.5, 1.8),
      orientation: {
        direction: Cartesian3.normalize(
          direction(0, 2.5, -1.6),
          new Cartesian3(),
        ),
        up: direction(0, 0, 1),
      },
    });
    scene.camera.frustum.near = 0.1;
    scene.camera.frustum.far = 100;
    box(new Cartesian3(0, 0, -0.1), new Cartesian3(4, 4, 0.1), Color.WHITE);
    fluid = scene.primitives.add(
      new SceneGISFluidPrimitive({
        modelMatrix: transform,
        maximumParticles: 256,
        initialParticles: 256,
        initialDimensions: new Cartesian3(8, 8, 4),
        initialMinimum: new Cartesian3(-0.35, -0.35, 0.05),
        particleSpacing: 0.1,
        paused: true,
        reflections: false,
        resolutionScale: 1,
        absorption: new Cartesian3(8, 0.1, 0.1),
        ...options,
      }),
    );
  }
  function read(texture) {
    const output = new Texture({
      context: scene.context,
      width: texture.width,
      height: texture.height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [output],
    });
    const command = scene.context.createViewportQuadCommand(
      "uniform sampler2D u_input; void main() { out_FragColor = vec4(texelFetch(u_input, ivec2(gl_FragCoord.xy), 0).r, 0.0, 0.0, 0.0); }",
      { uniformMap: { u_input: () => texture } },
    );
    command.framebuffer = framebuffer;
    try {
      command.execute(scene.context);
      return Array.from(
        scene.context.readPixels({
          framebuffer,
          width: texture.width,
          height: texture.height,
        }),
      );
    } finally {
      command.shaderProgram.destroy();
      framebuffer.destroy();
    }
  }
  // Capture the analytic hit before the vertical filter reuses its attachment.
  function renderWithRawDepth(surface) {
    let depth;
    const filter = surface.commands[2];
    const execute = filter.execute;
    spyOn(filter, "execute").and.callFake(function (context) {
      if (surface.direction.x === 1) {
        depth = read(surface.inputDepth);
      }
      execute.call(filter, context);
    });
    render();
    return () => depth;
  }
  function pixel(p) {
    const screen = SceneTransforms.worldToWindowCoordinates(scene, p);
    return Array.from(
      scene.context.readPixels({
        x: Math.floor(screen.x),
        y: 127 - Math.floor(screen.y),
        width: 1,
        height: 1,
      }),
    );
  }
  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
    fluid = undefined;
  });

  [true, false].forEach(function (planar) {
    it(`reconstructs visible liquid and respects opaque occlusion in ${planar ? "Planar" : "Globe"}`, function () {
      setup(planar);
      render();
      expect(fluid.ready).toBeTrue();
      const surface = fluid._surface;
      const raw = renderWithRawDepth(surface)();
      const depth = read(surface.inputDepth);
      expect(surface.byteLength).toBe(128 * 128 * 12);
      expect(Math.max(...depth)).toBeGreaterThan(1);
      expect(depth.some((v, i) => Math.abs(v - raw[i]) > 0.0001)).toBeTrue();
      expect(
        Math.max(...read(surface.targets[1].getColorTexture())),
      ).toBeGreaterThan(0.1);
      const screen = SceneTransforms.worldToWindowCoordinates(
        scene,
        point(0, 0, 0.2),
      );
      const pickedDepth = scene.pickPosition(screen);
      expect(pickedDepth).toBeDefined();
      const localDepth = Matrix4.multiplyByPoint(
        Matrix4.inverseTransformation(transform, new Matrix4()),
        pickedDepth,
        new Cartesian3(),
      );
      expect(localDepth.z).toBeGreaterThan(0.05);
      const wet = pixel(point(0, 0, 0.2));
      fluid.show = false;
      render();
      expect(pixel(point(0, 0, 0.2))).not.toEqual(wet);
      fluid.show = true;
      box(new Cartesian3(0, -0.8, 0.5), new Cartesian3(0.6, 0.2, 1), Color.RED);
      render();
      const occluded = pixel(point(0, -0.8, 0.5));
      fluid.show = false;
      render();
      expect(pixel(point(0, -0.8, 0.5))).toEqual(occluded);
      expect(scene.context._gl.getError()).toBe(0);
    });
  });

  it("keeps identical local motion through ring wrap, draining and restart in both worlds", function () {
    function simulate(planar) {
      setup(planar, {
        maximumParticles: 16,
        initialParticles: 0,
        emissionRate: 360,
        particleLifetime: 0.037,
        paused: false,
      });
      render();
      const solver = fluid._solver;
      const dt = fluid.timeStep;
      function positions() {
        return Array.from(
          scene.context.readPixels({
            framebuffer: solver.buffers[solver.index],
            width: solver.width,
            height: solver.height,
          }),
        );
      }
      render(2 * dt);
      render(3 * dt);
      const wrapped = positions();
      expect(solver.cursor).toBe(2);
      expect(wrapped[3]).toBeGreaterThan(0);
      const surface = fluid._surface;
      expect(Math.max(...read(surface.inputDepth))).toBeGreaterThan(0);

      fluid.emitting = false;
      render(5 * dt);
      render(7 * dt);
      expect(
        positions()
          .filter((_, i) => i % 4 === 3)
          .every((life) => life === 0),
      ).toBeTrue();
      expect(solver.drawCount).toBe(0);
      expect(scene.frameState._sceneGISWater.visible).toBeFalse();

      fluid.emitting = true;
      render(8 * dt);
      const restarted = positions();
      expect(
        restarted.filter((life, i) => i % 4 === 3 && life > 0).length,
      ).toBe(6);
      expect(solver.cursor).toBe(8);
      expect(fluid._surface).toBe(surface);
      expect(Math.max(...read(surface.inputDepth))).toBeGreaterThan(0);
      expect(scene.context._gl.getError()).toBe(0);
      scene.destroyForSpecs();
      scene = undefined;
      return wrapped.concat(restarted);
    }
    const planar = simulate(true);
    expect(simulate(false)).toEqualEpsilon(planar, 1e-6);
  });

  it("ignores picks and advances at most once per normal frame", function () {
    setup(true, { paused: false, emissionRate: 60 });
    fluid.reset();
    render();
    const solver = fluid._solver;
    const step = spyOn(solver, "step").and.callThrough();
    const reset = spyOn(solver, "reset").and.callThrough();
    const state = scene.frameState;
    const later = JulianDate.addSeconds(time, 1, new JulianDate());
    const update = (pick, frameNumber) =>
      fluid.update({
        ...state,
        frameNumber,
        time: later,
        passes: { render: true, pick },
        commandList: [],
      });
    update(true, state.frameNumber + 1);
    update(false, state.frameNumber);
    expect(step).not.toHaveBeenCalled();
    render(1 / 60);
    expect(step).toHaveBeenCalledTimes(1);
    render(0);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(solver.cursor).toBe(0);
  });

  it("keeps an empty emitter idle and resumes fractional births without losing older liquid", function () {
    setup(true, {
      maximumParticles: 16,
      initialParticles: 0,
      paused: false,
      emissionRate: 30,
      particleLifetime: 0.04,
    });
    render();
    const solver = fluid._solver;
    const dt = fluid.timeStep;
    const water = scene.frameState._sceneGISWater;
    render(dt);
    expect(fluid.ready).toBeTrue();
    expect(solver.drawCount).toBe(0);
    expect(fluid._surface).toBeUndefined();
    expect(water.visible).toBeFalse();
    expect(water.needsBackground).toBeFalse();
    render(2 * dt);
    const surface = fluid._surface;
    expect(water.visible).toBeTrue();
    expect(solver.cursor).toBe(1);
    fluid.particleLifetime = 0.01;
    fluid.emitting = false;
    render(3 * dt);
    expect(water.visible).toBeTrue();
    fluid.paused = true;
    render(5 * dt);
    expect(solver.activeEnd).toBeGreaterThan(0);
    fluid.paused = false;
    render(7 * dt);
    expect(solver.activeEnd).toBe(0);
    expect(water.visible).toBeFalse();
    render(8 * dt);
    expect(solver.drawCount).toBe(0);
    fluid.emitting = true;
    render(10 * dt);
    expect(solver.cursor).toBe(2);
    expect(fluid._surface).toBe(surface);
    expect(water.visible).toBeTrue();
  });

  it("steps fixed time, limits catch-up, freezes, resets and releases resources without readback", function () {
    setup(true, {
      maximumParticles: 16,
      initialParticles: 0,
      paused: false,
      emissionRate: 60,
    });
    render();
    const spy = spyOn(fluid._solver, "step").and.callThrough();
    render(1);
    expect(spy.calls.count()).toBe(2);
    expect(fluid._solver.cursor).toBe(2);
    render(1);
    expect(spy.calls.count()).toBe(2);
    fluid.paused = true;
    render(2);
    expect(spy.calls.count()).toBe(2);
    fluid.reset();
    render(2);
    expect(fluid._solver.cursor).toBe(0);
    fluid.paused = false;
    fluid.emitting = false;
    render(2 + 1 / 60);
    expect(spy.calls.count()).toBe(3);
    expect(fluid._solver.drawCount).toBe(0);
    expect(fluid._solver.cursor).toBe(0);
    const frames = fluid._solver.targets.concat(
      fluid._surface.targets.map((target) => target.framebuffer),
    );
    scene.primitives.remove(fluid);
    expect(fluid.isDestroyed()).toBeTrue();
    expect(frames.every((framebuffer) => framebuffer.isDestroyed())).toBeTrue();
  });

  [true, false].forEach(function (planar) {
    it(`renders transparent spray with opaque and liquid occlusion in ${planar ? "Planar" : "Globe"}`, function () {
      setup(planar, {
        maximumParticles: 16,
        initialParticles: 0,
        sprayIntensity: 1,
        sprayParticleRadius: 0.025,
        reflectionColor: new Cartesian3(4, 4, 4),
      });
      scene.camera.setView({
        destination: point(0, -0.5, 1),
        orientation: { direction: direction(0, 1, 0), up: direction(0, 0, 1) },
      });
      render();
      const solver = fluid._solver;
      solver.initializeSpray();
      solver.sprayTimeRemaining = 0.5;
      function upload(texture, values) {
        const array = new Float32Array(16 * 4);
        array.set(values);
        texture.copyFrom({
          source: {
            width: solver.width,
            height: solver.height,
            arrayBufferView: array,
          },
        });
      }
      upload(
        solver.spray[solver.sprayIndex].getColorTexture(0),
        [0, 0, 1, 0.5],
      );
      upload(
        solver.spray[solver.sprayIndex].getColorTexture(1),
        [0, 0, 0, 0.75],
      );
      render();
      const sprayPixel = pixel(point(0, 0, 1));
      const water = scene.frameState._sceneGISWater;
      expect(water.visible).toBeTrue();
      expect(water.needsBackground).toBeFalse();
      expect(water.needsMipmaps).toBeFalse();
      expect(solver.shape).toBeUndefined();
      expect(fluid._surface.byteLength).toBe(0);
      const command = fluid._surface.sprayCommand;
      expect(command.renderState.depthMask).toBeFalse();
      fluid.sprayIntensity = 0;
      render();
      expect(pixel(point(0, 0, 1))).not.toEqual(sprayPixel);
      const wall = box(
        new Cartesian3(0, -0.15, 1),
        new Cartesian3(0.2, 0.05, 0.2),
        Color.RED,
      );
      render();
      const blocked = pixel(point(0, 0, 1));
      fluid.sprayIntensity = 1;
      render();
      expect(pixel(point(0, 0, 1))).toEqual(blocked);
      scene.primitives.remove(wall);
      // The main reconstructed surface must also occlude a droplet behind it.
      upload(solver.position, [0, -0.15, 1, 2]);
      solver.markSlots(0, 1, 2);
      solver.surfaceDirty = true;
      solver.neighborhoodValid = false;
      render();
      const behindWater = pixel(point(0, 0, 1));
      fluid.sprayIntensity = 0;
      render();
      expect(pixel(point(0, 0, 1))).toEqual(behindWater);
      fluid.sprayIntensity = 1;
      const execute = spyOn(solver.sprayCommand, "execute").and.callThrough();
      const targets = solver.targets.slice();
      const bytes = fluid.textureMemoryInBytes;
      fluid.sprayParticleRadius = 0.01;
      render(1);
      expect(execute).not.toHaveBeenCalled();
      expect(solver.targets).toEqual(targets);
      expect(fluid.textureMemoryInBytes).toBe(bytes);
      fluid.show = false;
      render(2);
      fluid.show = true;
      render(3);
      expect(execute).not.toHaveBeenCalled();
      fluid.reset();
      render(3);
      expect(execute.calls.count()).toBe(1);
      scene.primitives.remove(fluid);
      expect(targets.every((target) => target.isDestroyed())).toBeTrue();
      expect(scene.context._gl.getError()).toBe(0);
    });
  });

  it("validates optional spray controls before allocating resources", function () {
    for (const sprayIntensity of [-1, 4.1, NaN]) {
      expect(
        () => new SceneGISFluidPrimitive({ sprayIntensity }),
      ).toThrowDeveloperError();
    }
    for (const sprayParticleRadius of [0, 0.1, NaN]) {
      expect(
        () => new SceneGISFluidPrimitive({ sprayParticleRadius }),
      ).toThrowDeveloperError();
    }
    setup();
    expect(fluid.sprayIntensity).toBe(0);
    expect(fluid.sprayParticleRadius).toEqualEpsilon(0.012, 1e-10);
    fluid.sprayIntensity = Infinity;
    expect(() => render()).toThrowDeveloperError();
    expect(fluid.ready).toBeFalse();
  });

  it("validates immutable layout and mutable rigid transforms", function () {
    expect(
      () => new SceneGISFluidPrimitive({ maximumParticles: 63 }),
    ).toThrowDeveloperError();
    expect(
      () => new SceneGISFluidPrimitive({ solverIterations: 1.5 }),
    ).toThrowDeveloperError();
    expect(
      () => new SceneGISFluidPrimitive({ initialParticles: 2 }),
    ).toThrowDeveloperError();
    setup();
    fluid.modelMatrix = Matrix4.fromUniformScale(2);
    expect(() => render()).toThrowDeveloperError();
  });

  it("owns and validates emitter orientation and the rotated disk extent", function () {
    const orientation = Quaternion.fromAxisAngle(
      Cartesian3.UNIT_Y,
      Math.PI / 2,
    );
    const options = {
      emitterPosition: new Cartesian3(0.95, 0, 1),
      emitterRadius: 0.2,
      emitterOrientation: orientation,
    };
    const primitive = new SceneGISFluidPrimitive(options);
    expect(primitive.emitterOrientation).toEqual(orientation);
    expect(primitive.emitterOrientation).not.toBe(orientation);
    primitive.destroy();
    expect(
      () =>
        new SceneGISFluidPrimitive({
          ...options,
          emitterOrientation: Quaternion.IDENTITY,
        }),
    ).toThrowDeveloperError();
    expect(
      () =>
        new SceneGISFluidPrimitive({
          ...options,
          emitterPosition: new Cartesian3(0, 0, 0.15),
        }),
    ).toThrowDeveloperError();
    [
      new Quaternion(0, 0, 0, 0),
      new Quaternion(0, 0, 0, 2),
      new Quaternion(NaN, 0, 0, 1),
    ].forEach(function (emitterOrientation) {
      expect(
        () => new SceneGISFluidPrimitive({ emitterOrientation }),
      ).toThrowDeveloperError();
    });
    setup(true, { emitterPosition: new Cartesian3(0, 0, 1) });
    render();
    const reset = spyOn(fluid._solver, "reset").and.callThrough();
    const resources = fluid._solver.targets.slice();
    Quaternion.clone(orientation, fluid.emitterOrientation);
    render();
    expect(reset).not.toHaveBeenCalled();
    expect(fluid._solver.targets).toEqual(resources);
    fluid.emitterOrientation.w = 2;
    expect(() => render()).toThrowDeveloperError();
  });

  it("changes reconstruction size while paused without resetting or reallocating", function () {
    setup(true, { renderRadius: 0.05 });
    render();
    const solver = fluid._solver;
    const frames = fluid._surface.targets.map((target) => target.framebuffer);
    const memory = fluid.textureMemoryInBytes;
    const bounds = fluid._surface.command.boundingVolume.radius;
    const before = read(fluid._surface.inputDepth).filter((v) => v > 0).length;
    const reset = spyOn(solver, "reset").and.callThrough();
    const step = spyOn(solver, "step").and.callThrough();
    fluid.renderRadius = 0.15;
    render();
    expect(fluid.renderRadius).toBe(0.15);
    expect(
      read(fluid._surface.inputDepth).filter((v) => v > 0).length,
    ).toBeGreaterThan(before);
    expect(fluid._surface.command.boundingVolume.radius).toEqualEpsilon(
      bounds + 0.1 * 1.6,
      1e-12,
    );
    expect(fluid.textureMemoryInBytes).toBe(memory);
    expect(fluid._surface.targets.map((target) => target.framebuffer)).toEqual(
      frames,
    );
    expect(reset).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
    fluid.renderRadius = 0.05;
    render();
    expect(fluid._surface.command.boundingVolume.radius).toEqualEpsilon(
      bounds,
      1e-12,
    );
    [0, NaN, 0.151].forEach(function (value) {
      expect(() => {
        fluid.renderRadius = value;
      }).toThrowDeveloperError();
      expect(fluid.renderRadius).toBe(0.05);
    });
  });

  it("simulates outside the frustum and reconstructs only the returning active rows", function () {
    setup(true, {
      initialParticles: 0,
      paused: false,
      emissionRate: 960,
      particleLifetime: 0.01,
    });
    const dt = fluid.timeStep;
    fluid.modelMatrix = Matrix4.multiplyByTranslation(
      transform,
      new Cartesian3(100, 0, 0),
      new Matrix4(),
    );
    render();
    render(dt);
    expect(fluid._solver.cursor).toBe(16);
    expect(fluid._surface).toBeUndefined();
    expect(scene.frameState._sceneGISWater.visible).toBeFalse();
    fluid.modelMatrix = Matrix4.clone(transform);
    render(2 * dt);
    const solver = fluid._solver;
    expect(solver.activeStart).toBe(16);
    expect(fluid._surface.commands[0].instanceCount).toBe(16);
    expect(fluid._surface.commands[1].instanceCount).toBe(16);
    expect(solver.shapeCommand.renderState.viewport.height).toBe(1);
    expect(Math.max(...read(fluid._surface.inputDepth))).toBeGreaterThan(0);
    expect(scene.context._gl.getError()).toBe(0);
  });

  it("changes surface shape without restarting simulation and reuses paused shape resources", function () {
    setup(true, { surfaceAnisotropy: 0 });
    render();
    expect(fluid._solver.shape).toBeUndefined();
    const bytes = fluid.textureMemoryInBytes;
    const reset = spyOn(fluid._solver, "reset").and.callThrough();
    fluid.surfaceAnisotropy = 1;
    render();
    const shape = fluid._solver.shape;
    expect(fluid.textureMemoryInBytes - bytes).toBe(
      fluid.maximumParticles * 48,
    );
    const execute = spyOn(
      fluid._solver.shapeCommand,
      "execute",
    ).and.callThrough();
    fluid.surfaceAnisotropy = 0.5;
    render();
    fluid.surfaceAnisotropy = 0;
    render();
    expect(execute).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    fluid.surfaceAnisotropy = 1;
    fluid.reset();
    render();
    expect(execute.calls.count()).toBe(1);
    expect(fluid._solver.shape).toBe(shape);
    [-0.1, 1.1, NaN].forEach(function (surfaceAnisotropy) {
      expect(
        () => new SceneGISFluidPrimitive({ surfaceAnisotropy }),
      ).toThrowDeveloperError();
    });
    scene.destroyForSpecs();
    scene = undefined;
    expect(shape.isDestroyed()).toBeTrue();
  });

  it("reconstructs analytic ray depth and clips optical thickness at opaque geometry", function () {
    setup(true, {
      initialParticles: 1,
      initialDimensions: new Cartesian3(1, 1, 1),
      initialMinimum: new Cartesian3(0, 0, 0.5),
      renderRadius: 0.08,
    });
    scene.camera.setView({
      destination: point(0, -2, 0.5),
      orientation: { direction: direction(0, 1, 0), up: direction(0, 0, 1) },
    });
    render();
    const rawDepth = renderWithRawDepth(fluid._surface);
    const tangent = Math.tan(scene.camera.frustum.fovy / 2) / 128;
    const ray = Cartesian3.normalize(
      new Cartesian3(tangent, tangent, -1),
      new Cartesian3(),
    );
    const b = 2 * ray.z;
    const half = Math.sqrt(b * b - (4 - 0.08 ** 2));
    const index = (64 * 128 + 64) * 4;
    const depth = -ray.z * (-b - half);
    const scale = 0.1 ** 3 / ((4 / 3) * Math.PI * 0.08 ** 3);
    expect(rawDepth()[index]).toEqualEpsilon(depth, 0.0001);
    expect(
      read(fluid._surface.targets[1].getColorTexture())[index],
    ).toEqualEpsilon(half * 2 * scale, 0.0002);
    box(
      new Cartesian3(0, 0.15, 0.5),
      new Cartesian3(0.5, 0.3, 0.5),
      Color.WHITE,
    );
    render();
    expect(
      read(fluid._surface.targets[1].getColorTexture())[index],
    ).toEqualEpsilon(((2 - depth) / -ray.z) * scale, 0.0002);
    scene.camera.frustum = new OrthographicFrustum({
      width: 1,
      aspectRatio: 1,
      near: 0.1,
      far: 100,
    });
    render();
    const orthoHalf = Math.sqrt(0.08 ** 2 - 2 * (0.5 / 128) ** 2);
    expect(rawDepth()[index]).toEqualEpsilon(2 - orthoHalf, 0.0001);
    expect(
      read(fluid._surface.targets[1].getColorTexture())[index],
    ).toEqualEpsilon(orthoHalf * scale, 0.0002);
    expect(scene.context._gl.getError()).toBe(0);
  });

  it("keeps separated depth layers distinct while smoothing a liquid surface", function () {
    setup(true, { renderRadius: 0.08 });
    render();
    const surface = fluid._surface;
    const values = new Float32Array(128 * 128);
    for (let i = 0; i < values.length; i++) {
      values[i] = i % 128 < 64 ? 2 : 2.1;
    }
    surface.inputDepth = surface.targets[0].getColorTexture();
    surface.inputDepth.copyFrom({
      source: { width: 128, height: 128, arrayBufferView: values },
    });
    surface.direction.x = 1;
    surface.direction.y = 0;
    surface.commands[2].framebuffer = surface.targets[2].framebuffer;
    surface.commands[2].execute(scene.context);
    const output = read(surface.targets[2].getColorTexture());
    expect(output[(64 * 128 + 63) * 4]).toEqualEpsilon(2, 0.000001);
    expect(output[(64 * 128 + 64) * 4]).toEqualEpsilon(2.1, 0.000001);
  });

  ["standalone", "shared SSR", "shared AO"].forEach(function (mode) {
    it(`transmits clear-depth background with ${mode} capture`, function () {
      setup(true, {
        absorption: Cartesian3.ZERO,
        reflectionColor: Cartesian3.ZERO,
        refractionStrength: 0,
      });
      scene.light.intensity = 0;
      scene.backgroundColor = new Color(0.8, 0.1, 0.05, 1);
      scene.camera.setView({
        destination: point(0, -2.5, 0.2),
        orientation: { direction: direction(0, 1, 0), up: direction(0, 0, 1) },
      });
      const reflections =
        mode === "shared SSR"
          ? new SceneGISScreenSpaceReflections({ scene, enabled: true })
          : undefined;
      const ao = scene.postProcessStages.ambientOcclusion;
      ao.enabled = mode === "shared AO";
      render();
      const water = scene.frameState._sceneGISWater;
      const index = (64 * 128 + 64) * 4;
      expect(read(water.depthTexture)[index]).toBe(0);
      expect(read(water.colorTexture)[index]).toBeGreaterThan(0.5);
      const wet = pixel(point(0, 0, 0.2));
      expect(wet[0]).toBeGreaterThan(100);
      expect(wet[0]).toBeGreaterThan(wet[1] + 40);
      if (reflections) {
        expect(reflections._state.main).toBeDefined();
      }
      if (ao.enabled) {
        expect(ao._sceneGISAmbientOcclusion.mainPass).toBeTrue();
        expect(ao._sceneGISAmbientOcclusion.ready).toBeTrue();
      }
      const deferred = scene._sceneGISDeferred;
      const capture = deferred._waterColor.getColorTexture();
      expect(water.borrowed).toBeTrue();
      expect(water.colorTexture).toBe(capture);
      expect(water.depthTexture).toBe(deferred._linearDepth);
      const copy = spyOn(deferred._copyWater, "execute").and.callThrough();
      const mipmap = spyOn(capture, "generateMipmap").and.callThrough();
      render(1);
      expect(copy).toHaveBeenCalledTimes(1);
      expect(mipmap).not.toHaveBeenCalled();
      expect(water.colorTexture).toBe(capture);

      fluid.reflections = true;
      render(2);
      expect(copy).toHaveBeenCalledTimes(2);
      expect(mipmap).toHaveBeenCalledTimes(1);
      expect(water.colorTexture).toBe(capture);
      expect(scene.context._gl.getError()).toBe(0);

      scene.primitives.remove(fluid);
      expect(capture.isDestroyed()).toBeFalse();
      scene.destroyForSpecs();
      scene = undefined;
      expect(capture.isDestroyed()).toBeTrue();
    });
  });

  it("publishes reconstructed final depth for TAA and releases resized screen targets", function () {
    setup();
    const taa = new SceneGISTemporalAntialiasing({ scene, enabled: true });
    render();
    const screen = SceneTransforms.worldToWindowCoordinates(
      scene,
      point(0, 0, 0.2),
    );
    const depth = read(taa._state.depth.getColorTexture());
    const index = (Math.floor(127 - screen.y) * 128 + Math.floor(screen.x)) * 4;
    const eye = Matrix4.multiplyByPoint(
      scene.camera.viewMatrix,
      scene.pickPosition(screen),
      new Cartesian3(),
    );
    expect(depth[index]).toEqualEpsilon(-eye.z, 0.05);
    const previous = fluid._surface.targets.map((target) => target.framebuffer);
    scene.canvas.width = scene.canvas.height = 64;
    render();
    expect(
      previous.every((framebuffer) => framebuffer.isDestroyed()),
    ).toBeTrue();
    expect(fluid._surface.size.x).toBe(64);
    const resources = fluid._solver.targets.slice();
    Matrix4.multiplyByTranslation(
      transform,
      new Cartesian3(0.2, 0, 0),
      fluid.modelMatrix,
    );
    render();
    expect(fluid._solver.targets).toEqual(resources);
    expect(fluid._surface.command.modelMatrix).toEqual(fluid.modelMatrix);
    expect(scene.context._gl.getError()).toBe(0);
  });

  it("reconstructs a constant plane normal across reduced-resolution texel boundaries", function () {
    setup(true, { resolutionScale: 0.75 });
    // Match the reported 1001 x 826 viewport and its 751 x 620 depth texture.
    scene.canvas.width = 1001;
    scene.canvas.height = 826;
    scene.camera.frustum.aspectRatio = 1001 / 826;
    render();
    expect(fluid._surface.size.x).toBe(751);
    const values = new Float32Array(751 * 620);
    const tangentY = Math.tan(scene.camera.frustum.fovy * 0.5);
    const tangentX = tangentY * scene.camera.frustum.aspectRatio;
    for (let y = 0; y < 620; y++) {
      for (let x = 0; x < 751; x++) {
        values[y * 751 + x] =
          3 /
          (1 -
            0.4 * ((2 * (x + 0.5)) / 751 - 1) * tangentX -
            0.5 * ((2 * (y + 0.5)) / 620 - 1) * tangentY);
      }
    }
    const plane = new Texture({
      context: scene.context,
      pixelFormat: PixelFormat.RED,
      pixelDatatype: PixelDatatype.FLOAT,
      flipY: false,
      sampler: new Sampler({
        minificationFilter: TextureMinificationFilter.NEAREST,
        magnificationFilter: TextureMagnificationFilter.NEAREST,
      }),
      source: { width: 751, height: 620, arrayBufferView: values },
    });
    const empty = new Texture({
      context: scene.context,
      pixelFormat: PixelFormat.RED,
      pixelDatatype: PixelDatatype.FLOAT,
      source: {
        width: 1001,
        height: 826,
        arrayBufferView: new Float32Array(1001 * 826),
      },
    });
    const output = new Framebuffer({
      context: scene.context,
      colorTextures: [
        new Texture({
          context: scene.context,
          width: 1001,
          height: 826,
          pixelFormat: PixelFormat.RGBA,
          pixelDatatype: PixelDatatype.FLOAT,
        }),
      ],
    });
    const source =
      fluid._surface.command.shaderProgram.fragmentShaderSource.clone();
    // Observe the production reconstructed normal before optical shading and tone mapping.
    source.sources = source.sources.map((text) =>
      text.replace(
        "out_FragColor = vec4(max(color, vec3(0.0)), 1.0);",
        "out_FragColor = vec4(normal, 1.0);",
      ),
    );
    const command = scene.context.createViewportQuadCommand(source, {
      uniformMap: {
        ...fluid._surface.uniforms,
        u_fluidDepth: () => plane,
        u_depth: () => empty,
      },
      framebuffer: output,
    });
    try {
      command.execute(scene.context);
      const pixels = scene.context.readPixels({
        framebuffer: output,
        x: 470,
        y: 200,
        width: 50,
        height: 20,
      });
      const expected = Cartesian3.normalize(
        new Cartesian3(0.4, 0.5, 1),
        new Cartesian3(),
      );
      let maximumError = 0;
      for (let y = 0; y < 20; y++) {
        for (let x = 0; x < 50; x++) {
          const offset = (y * 50 + x) * 4;
          maximumError = Math.max(
            maximumError,
            Cartesian3.distance(Cartesian3.fromArray(pixels, offset), expected),
          );
        }
      }
      expect(maximumError).toBeLessThan(0.0002);
      expect(scene.context._gl.getError()).toBe(0);
    } finally {
      command.shaderProgram.destroy();
      output.destroy();
      plane.destroy();
      empty.destroy();
    }
  });
});
