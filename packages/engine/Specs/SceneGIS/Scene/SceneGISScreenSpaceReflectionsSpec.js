import {
  Cartesian2,
  Cartesian3,
  Color,
  Matrix4,
  OrthographicFrustum,
  PixelDatatype,
  PixelFormat,
  RuntimeError,
} from "@cesium/core";
import {
  ColorBlendMode,
  ContextLimits,
  CustomShader,
  DirectionalLight,
  ImageBasedLighting,
  Model,
  SceneGISScreenSpaceReflections,
  SceneGISTemporalAntialiasing,
  SceneTransforms,
  UniformType,
  FramebufferManager,
  Globe,
  Sampler,
  Texture,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  ShadowMode,
  Transforms,
  _SceneGISLightingTargets as LightingTargets,
  _SceneGISReflectionTracing as ReflectionTracing,
  _SceneGISShaderPreparation as ShaderPreparation,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import observeLightingSnapshot from "./observeLightingSnapshot.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISScreenSpaceReflections", function () {
  let scene, effect, shader, sourceShader, ibl, transform;
  function point(x, y, z) {
    return Matrix4.multiplyByPoint(
      transform,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function vector(x, y, z) {
    return Matrix4.multiplyByPointAsVector(
      transform,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function setup(planar = true, orthographic = false) {
    scene = createScene({ canvas: createCanvas(128, 128), scene3DOnly: true });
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
      scene.globe.depthTestAgainstTerrain = true;
      scene.globe.showGroundAtmosphere = false;
      transform = Transforms.eastNorthUpToFixedFrame(
        Cartesian3.fromDegrees(0, 35, 100),
      );
    }
    scene.light = new DirectionalLight({
      direction: vector(0, 0, -1),
      color: Color.BLACK,
    });
    scene.camera.setView({
      destination: point(0, -15, 10),
      orientation: {
        direction: Cartesian3.normalize(vector(0, 19, -10), new Cartesian3()),
        up: vector(0, 0, 1),
      },
    });
    scene.camera.frustum.near = 0.1;
    scene.camera.frustum.far = 200;
    if (orthographic) {
      scene.camera.frustum = new OrthographicFrustum({
        width: 26,
        aspectRatio: 1,
        near: 0.1,
        far: 200,
      });
      scene.logarithmicDepthBuffer = false;
      scene.farToNearRatio = 2;
    }
    effect = new SceneGISScreenSpaceReflections({
      scene,
      enabled: true,
      thickness: 0.5,
    });
  }
  function render() {
    scene.renderForSpecs();
  }
  function pixel(position) {
    const p = SceneTransforms.worldToWindowCoordinates(scene, position);
    return Array.from(
      scene.context.readPixels({
        x: Math.floor(p.x),
        y: 127 - Math.floor(p.y),
        width: 1,
        height: 1,
      }),
    );
  }
  function sample(texture, position) {
    const p = SceneTransforms.worldToWindowCoordinates(scene, position);
    const target = new FramebufferManager({
      pixelDatatype: PixelDatatype.FLOAT,
    });
    target.update(scene.context, 1, 1);
    const command = scene.context.createViewportQuadCommand(
      "uniform sampler2D u_texture; uniform vec2 u_pixel; void main() { out_FragColor = texelFetch(u_texture, ivec2(u_pixel), 0); }",
      {
        uniformMap: {
          u_texture: () => texture,
          u_pixel: () => new Cartesian2(Math.floor(p.x), 127 - Math.floor(p.y)),
        },
        framebuffer: target.framebuffer,
      },
    );
    try {
      command.execute(scene.context);
      return Array.from(
        scene.context.readPixels({
          framebuffer: target.framebuffer,
          width: 1,
          height: 1,
        }),
      );
    } finally {
      command.shaderProgram.destroy();
      target.destroy();
    }
  }
  async function models(clearcoat = false, environmentMapOptions) {
    shader = new CustomShader({
      uniforms: { u_roughness: { type: UniformType.FLOAT, value: 0.03 } },
      fragmentShaderText: `void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) { material.diffuse = vec3(0.0); material.specular = vec3(1.0); material.roughness = u_roughness; ${clearcoat ? "material.clearcoatNormal = normalize(material.normalEC + vec3(0.2, 0.0, 0.0)); material.clearcoatRoughness = 0.25; material.clearcoatFactor = 1.0;" : ""} }`,
    });
    sourceShader = new CustomShader({
      fragmentShaderText:
        "void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) { material.diffuse = vec3(0.0); material.specular = vec3(0.0); material.emissive = vec3(3.0, 0.0, 0.0); }",
    });
    ibl = new ImageBasedLighting({
      imageBasedLightingFactor: new Cartesian2(0, 1),
      specularEnvironmentMaps:
        "./Data/EnvironmentMap/kiara_6_afternoon_2k_ibl.ktx2",
    });
    const floorMatrix = Matrix4.fromScale(new Cartesian3(30, 30, 0.2));
    Matrix4.setTranslation(
      floorMatrix,
      new Cartesian3(0, 0, -0.1),
      floorMatrix,
    );
    Matrix4.multiply(transform, floorMatrix, floorMatrix);
    const floor = scene.primitives.add(
      await Model.fromGltfAsync({
        url: clearcoat
          ? "./Data/Models/glTF-2.0/BoxClearcoat/glTF/BoxClearcoat.gltf"
          : "./Data/Models/glTF-2.0/Box/glTF/Box.gltf",
        modelMatrix: floorMatrix,
        customShader: shader,
        imageBasedLighting: ibl,
        environmentMapOptions,
      }),
    );
    const boxMatrix = Matrix4.fromScale(new Cartesian3(4, 4, 6));
    Matrix4.setTranslation(boxMatrix, new Cartesian3(0, 4, 3), boxMatrix);
    Matrix4.multiply(transform, boxMatrix, boxMatrix);
    const box = scene.primitives.add(
      await Model.fromGltfAsync({
        url: "./Data/Models/glTF-2.0/Box/glTF/Box.gltf",
        modelMatrix: boxMatrix,
        customShader: sourceShader,
        environmentMapOptions,
      }),
    );
    await pollToPromise(
      () => {
        render();
        return (
          floor.ready && box.ready && ibl.specularEnvironmentCubeMap?.ready
        );
      },
      { timeout: 30000 },
    );
    render();
    return { floor, box };
  }
  afterEach(function () {
    ibl?.destroy();
    ibl = undefined;
    scene?.destroyForSpecs();
    scene = undefined;
    shader?.destroy();
    shader = undefined;
    sourceShader?.destroy();
    sourceShader = undefined;
  });
  it("hits a distant perspective plane at its analytic reflection distance", function () {
    const width = 512;
    const height = 32;
    const x = 256;
    const y = 16;
    const receiverDepth = 5000;
    const planeDepth = 5025;
    const fov = Math.PI / 3.0;
    scene = createScene({
      canvas: createCanvas(width, height),
      scene3DOnly: true,
    });
    const context = scene.context;
    scene.highDynamicRange = true;
    if (!context.webgl2 || !context.colorBufferFloat) {
      pending("WebGL2 float color targets are required.");
    }
    const gl = context._gl;
    const frustum = scene.camera.frustum;
    frustum.fov = fov;
    frustum.aspectRatio = width / height;
    frustum.far = 20000.0;
    effect = new SceneGISScreenSpaceReflections({
      scene,
      enabled: true,
      resolutionScale: 1.0,
      temporalFiltering: false,
      maximumDistance: 100.0,
      thickness: 0.5,
      maximumRoughness: 0.6,
      stepCount: 96,
    });

    const index = y * width + x;
    const depths = new Float32Array(width * height).fill(planeDepth);
    depths[index] = receiverDepth;
    const direction = new Cartesian3(Math.sqrt(0.75), 0.0, -0.5);
    const rays = new Float32Array(width * height * 4);
    rays.set([direction.x, direction.y, direction.z, 0.1], index * 4);
    const depth = new Texture({
      context,
      pixelFormat: PixelFormat.RED,
      pixelDatatype: PixelDatatype.FLOAT,
      sampler: Sampler.NEAREST,
      flipY: false,
      source: { width, height, arrayBufferView: depths },
    });
    const ray = new Texture({
      context,
      pixelDatatype: PixelDatatype.FLOAT,
      sampler: Sampler.NEAREST,
      flipY: false,
      source: { width, height, arrayBufferView: rays },
    });
    const radianceTexture = new Texture({
      context,
      source: {
        width: 1,
        height: 1,
        arrayBufferView: new Uint8Array([255, 255, 255, 255]),
      },
    });
    const result = new FramebufferManager({
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const state = {
      coat: false,
      depth: { getColorTexture: () => depth },
      rays: { getColorTexture: () => ray },
      radianceTexture,
      result,
    };

    // At this pixel center the half-pixel ray bias and the eye-space X/Y
    // coordinates have the same magnitude.
    const bias = (receiverDepth * Math.tan(fov * 0.5)) / width;
    const origin = new Cartesian3(bias, bias, -receiverDepth);
    const normal = Cartesian3.normalize(origin, new Cartesian3());
    Cartesian3.subtract(direction, normal, normal);
    Cartesian3.normalize(normal, normal);
    const offset = Cartesian3.multiplyByScalar(normal, bias, new Cartesian3());
    const t = (planeDepth - receiverDepth + offset.z) / -direction.z;
    const displacement = Cartesian3.multiplyByScalar(
      direction,
      t,
      new Cartesian3(),
    );
    const expected = Cartesian3.magnitude(
      Cartesian3.add(displacement, offset, displacement),
    );

    try {
      result.update(context, width, height);
      ReflectionTracing.allocate(effect, scene, state);
      const tracing = state.tracing;
      const program = tracing.trace.shaderProgram;
      const metadata = new Float32Array(4);
      for (const near of [0.1, 1.0, 10.0]) {
        frustum.near = near;
        context.uniformState.updateFrustum(frustum);
        ReflectionTracing.execute(scene, state);
        expect(tracing.trace.shaderProgram).toBe(program);

        const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, tracing.raw._framebuffer);
        const readBuffer = gl.getParameter(gl.READ_BUFFER);
        try {
          gl.readBuffer(gl.COLOR_ATTACHMENT1);
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, metadata);
        } finally {
          gl.readBuffer(readBuffer);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
        }
        expect(Math.abs(metadata[0] - expected))
          .withContext(
            `near ${near}: distance ${metadata[0]}, expected ${expected}`,
          )
          .toBeLessThan(0.01);
      }
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      ReflectionTracing.destroy(state);
      result.destroy();
      radianceTexture.destroy();
      ray.destroy();
      depth.destroy();
    }
  });

  [true, false].forEach(function (planar) {
    it(`reflects ${planar ? "Planar" : "Globe"} opaque geometry using evaluated roughness and preserves IBL on misses`, async function () {
      setup(planar);
      const { box } = await models();
      expect(effect._state.mainPass).toBe(true);
      expect(effect._state.captureDraws).toBe(0);
      expect(effect._state.mainDraws).toBeGreaterThan(0);
      if (!planar) {
        scene.globe.depthTestAgainstTerrain = false;
        render();
        expect(effect._state.mainPass).toBe(true);
        scene.globe.depthTestAgainstTerrain = true;
        render();
        expect(effect._state.mainPass).toBe(true);
      }
      const receiver = point(0, -0.4, 0);
      const hit = pixel(receiver);
      effect.enabled = false;
      render();
      const environment = pixel(receiver);
      expect(hit[0]).toBeGreaterThan(hit[1] + 60);
      expect(hit[0] - hit[1]).toBeGreaterThan(
        environment[0] - environment[1] + 30,
      );
      effect.enabled = true;
      shader.setUniform("u_roughness", 0.8);
      render();
      const rough = pixel(receiver);
      effect.enabled = false;
      render();
      expect(pixel(receiver)).toEqual(rough);
      shader.setUniform("u_roughness", 0.03);
      box.show = false;
      effect.enabled = true;
      render();
      const miss = pixel(receiver);
      effect.enabled = false;
      render();
      expect(pixel(receiver)).toEqual(miss);
    });
  });
  it("avoids source-key lookups on warm draws and refreshes changed SSR shaders", async function () {
    setup();
    // The fixture uses an authored specular map and an emissive source.
    const { box } = await models(false, { enabled: false });
    const lookup = spyOn(
      scene.context.shaderCache,
      "getDerivedShaderProgram",
    ).and.callThrough();
    const ssrLookups = () =>
      lookup.calls
        .allArgs()
        .filter((args) => /sceneGIS_(SSR|lighting)_/.test(args[1]));
    const receiver = point(0, -0.4, 0);
    const reflected = pixel(receiver);
    const gl = scene.context._gl;
    const snapshotWrites = observeLightingSnapshot(
      scene,
      () => effect._state.main,
    );
    const mrt = effect._state.main;
    const source = mrt.framebuffer.getColorTexture(0);
    const mask = mrt.mask;
    const stableFramebuffer = mrt.framebuffer;
    const { weights, radiance } = mrt;
    const weightsFramebuffer = weights.framebuffer;
    const radianceFramebuffer = radiance.framebuffer;
    const setColor = spyOn(mask.uniformMap, "u_color").and.callThrough();
    const executeMask = mask.execute;
    function readColor(framebuffer) {
      const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer._framebuffer);
      const pixels = new Float32Array(mrt.width * mrt.height * 4);
      gl.readPixels(0, 0, mrt.width, mrt.height, gl.RGBA, gl.FLOAT, pixels);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
      return pixels;
    }
    let coveredPixels = 0;
    spyOn(mask, "execute").and.callFake(function (...args) {
      const input = readColor(mrt.framebuffer);
      expect(effect._state.radianceTexture).toBeUndefined();
      executeMask.apply(this, args);
      const output = readColor(mask.framebuffer);
      let matches = true;
      for (let i = 0; i < output.length; i += 4) {
        if (output[i + 3] === 1.0) {
          coveredPixels += Number(output[i] > 0.0);
          matches &&=
            output[i] === input[i] &&
            output[i + 1] === input[i + 1] &&
            output[i + 2] === input[i + 2];
        }
      }
      expect(matches).toBe(true);
    });
    const { drawCount, lightDrawCount } = scene._sceneGISDeferred;
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const allocateTargets = spyOn(
      LightingTargets,
      "allocate",
    ).and.callThrough();
    const createTexture = spyOn(gl, "createTexture").and.callThrough();
    const createFramebuffer = spyOn(gl, "createFramebuffer").and.callThrough();
    const deleteTexture = spyOn(gl, "deleteTexture").and.callThrough();
    const deleteFramebuffer = spyOn(gl, "deleteFramebuffer").and.callThrough();
    render();
    expect(snapshotWrites).toEqual({ clears: 0, copies: 0 });
    expect(setColor.calls.count()).toBe(1);
    expect(setColor.calls.mostRecent().returnValue).toBe(source);
    expect(mrt.snapshot).toBeUndefined();
    expect(effect._state.rays.framebuffer.numberOfColorAttachments).toBe(1);
    expect(mrt.framebuffer.getColorTexture(1)).toBe(
      effect._state.rays.getColorTexture(),
    );
    expect(mask.framebuffer.getColorTexture(0)).not.toBe(source);
    expect(coveredPixels).toBeGreaterThan(0);
    expect(scene._sceneGISDeferred.drawCount).toBe(drawCount);
    expect(scene._sceneGISDeferred.lightDrawCount).toBe(lightDrawCount);
    expect(link).not.toHaveBeenCalled();
    expect(allocateTargets).not.toHaveBeenCalled();
    expect(effect._state.main).toBe(mrt);
    expect(mrt.framebuffer).toBe(stableFramebuffer);
    expect(weights.framebuffer).toBe(weightsFramebuffer);
    expect(radiance.framebuffer).toBe(radianceFramebuffer);
    expect(ssrLookups().length).toBe(0);
    expect(pixel(receiver)).toEqual(reflected);

    const state = effect._state;
    const baseWeight = weights.getColorTexture(0);
    const environment = weights.getColorTexture(1);
    const radianceColor = radiance.getColorTexture();
    const rays = state.rays.getColorTexture();
    const history = state.tracing.history.slice();
    const mipmap = spyOn(radianceColor, "generateMipmap").and.callThrough();

    function expectRetained(main) {
      expect(main.weights).toBe(weights);
      expect(main.radiance).toBe(radiance);
      expect(main.weights.framebuffer).toBe(weightsFramebuffer);
      expect(main.radiance.framebuffer).toBe(radianceFramebuffer);
      expect(main.framebuffer.getColorTexture(2)).toBe(baseWeight);
      expect(main.framebuffer.getColorTexture(3)).toBe(environment);
      expect(main.mask.framebuffer).toBe(radianceFramebuffer);
      expect(main.composite.uniformMap.u_baseWeight()).toBe(baseWeight);
      expect(main.composite.uniformMap.u_baseEnvironment()).toBe(environment);
      expect(state.radianceTexture).toBe(radianceColor);
      expect(state.rays.getColorTexture()).toBe(rays);
      expect(state.tracing.history.length).toBe(history.length);
      expect(
        state.tracing.history.every((target, i) => target === history[i]),
      ).toBe(true);
      expect(main.snapshot).toBeUndefined();
    }

    const ao = scene.postProcessStages.ambientOcclusion;
    const beforeAo = mrt.framebuffer;
    ao.enabled = true;
    render();
    const shared = state.main;
    expect(shared).not.toBe(mrt);
    expect(beforeAo.isDestroyed()).toBe(true);
    expect(mrt.weights).toBeUndefined();
    expect(mrt.radiance).toBeUndefined();
    expectRetained(shared);
    const removedIndirect = shared.indirect.getColorTexture();
    const removedIndirectFramebuffer = shared.indirect.framebuffer;
    expect(shared.framebuffer.getColorTexture(4)).toBe(removedIndirect);
    expect(shared.mask.uniformMap.u_indirect()).toBe(removedIndirect);
    expect(shared.composite.uniformMap.u_indirect()).toBe(removedIndirect);
    expect(
      createTexture.calls
        .all()
        .some((call) => call.returnValue === removedIndirect._texture),
    ).toBe(true);
    expect(
      createFramebuffer.calls
        .all()
        .some(
          (call) =>
            call.returnValue === removedIndirectFramebuffer._framebuffer,
        ),
    ).toBe(true);
    expect(mipmap).toHaveBeenCalledTimes(1);
    expect(shared.snapshot).toBeUndefined();
    expect(shared.mask.uniformMap.u_color()).toBe(
      shared.framebuffer.getColorTexture(0),
    );
    expect(effect._state.radianceTexture).toBe(
      shared.radiance.getColorTexture(),
    );
    expect(snapshotWrites).toEqual({ clears: 0, copies: 0 });
    expect(ssrLookups().length).toBeGreaterThan(0);

    const indirectTextureHandle = removedIndirect._texture;
    const indirectFramebufferHandle = removedIndirectFramebuffer._framebuffer;
    const sharedFramebuffer = shared.framebuffer;
    const oldMask = shared.mask;
    const oldComposite = shared.composite;
    const populated = readColor(radianceFramebuffer);
    box.show = false;
    ao.enabled = false;
    render();
    const back = state.main;
    expect(back).not.toBe(shared);
    expect(back.mask).not.toBe(oldMask);
    expect(back.composite).not.toBe(oldComposite);
    expect(sharedFramebuffer.isDestroyed()).toBe(true);
    expect(shared.indirect).toBeUndefined();
    expect(back.indirect).toBeUndefined();
    expect(removedIndirect.isDestroyed()).toBe(true);
    expect(removedIndirectFramebuffer.isDestroyed()).toBe(true);
    expect(
      deleteTexture.calls
        .allArgs()
        .some(([handle]) => handle === indirectTextureHandle),
    ).toBe(true);
    expect(
      deleteFramebuffer.calls
        .allArgs()
        .some(([handle]) => handle === indirectFramebufferHandle),
    ).toBe(true);
    expectRetained(back);
    const vacated = readColor(radianceFramebuffer);
    const pixelIndex = populated.findIndex(
      (value, i) => i % 4 === 0 && value - vacated[i] > 1.0,
    );
    expect(pixelIndex).toBeGreaterThanOrEqual(0);

    const backFramebuffer = back.framebuffer;
    box.show = true;
    ao.enabled = true;
    ao.uniforms.directionalOcclusion = true;
    render();
    const reopened = state.main;
    expect(reopened).not.toBe(back);
    expect(backFramebuffer.isDestroyed()).toBe(true);
    expectRetained(reopened);
    expect(reopened.indirect.getColorTexture()).not.toBe(removedIndirect);
    expect(reopened.framebuffer.getColorTexture(4)).toBe(
      reopened.indirect.getColorTexture(),
    );
    expect(readColor(radianceFramebuffer)[pixelIndex]).toBe(
      populated[pixelIndex],
    );
    expect(mipmap).toHaveBeenCalledTimes(3);
    const deletedTextures = deleteTexture.calls
      .allArgs()
      .map(([handle]) => handle);
    expect(deletedTextures.includes(baseWeight._texture)).toBe(false);
    expect(deletedTextures.includes(environment._texture)).toBe(false);
    expect(deletedTextures.includes(radianceColor._texture)).toBe(false);
    const deletedFbos = deleteFramebuffer.calls
      .allArgs()
      .map(([handle]) => handle);
    expect(deletedFbos.includes(weightsFramebuffer._framebuffer)).toBe(false);
    expect(deletedFbos.includes(radianceFramebuffer._framebuffer)).toBe(false);

    const resolvedSources = new Set(ssrLookups().map((args) => args[0]));
    const capture = effect._state.rays.getColorTexture();
    lookup.calls.reset();
    shader.setUniform("u_roughness", 0.8);
    render();
    expect(ssrLookups().every((args) => !resolvedSources.has(args[0]))).toBe(
      true,
    );
    expect(effect._state.rays.getColorTexture()).toBe(capture);
    const rough = pixel(receiver);
    expect(rough).not.toEqual(reflected);
    effect.enabled = false;
    render();
    expect(pixel(receiver)).toEqual(rough);
    effect.enabled = true;
    ao.uniforms.directionalOcclusion = true;
    render();
    expect(ao._sceneGISAmbientOcclusion.directionalReady).toBe(true);
    expect(snapshotWrites).toEqual({ clears: 0, copies: 0 });
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
  async function verifyAoPreparation(initialDirectional) {
    setup();
    const { floor } = await models();
    effect.temporalFiltering = false;
    const { context } = scene;
    const gl = context._gl;
    if (!ShaderPreparation.supported(context)) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const ao = scene.postProcessStages.ambientOcclusion;
    const aoState = ao._sceneGISAmbientOcclusion;
    const aoPostProcess = ao.get(0);
    const draws = [];
    const batches = [];
    const draw = context.draw;
    const prepareBatch = ShaderPreparation.prepareBatch;
    spyOn(context, "draw").and.callFake(function (command, passState, shader) {
      draws.push({
        command,
        framebuffer: command.framebuffer ?? passState?.framebuffer,
        program: shader ?? command.shaderProgram,
        directionalReady: aoState.directionalReady,
        sourceDepth: aoState.sourceDepth,
      });
      return draw.apply(this, arguments);
    });
    spyOn(ShaderPreparation, "prepareBatch").and.callFake(
      function (context, collectPrograms) {
        const before = draws.length;
        const sourceDepth = aoState.sourceDepth;
        let programs;
        let commands;
        const cold = [];
        prepareBatch.call(this, context, () => {
          expect(aoState.ready).toBe(false);
          expect(aoState.directionalReady).toBe(false);
          const selected = collectPrograms();
          commands = [aoState.estimateCommand, aoState.filterCommand];
          if (!initialDirectional && batches.length === 0) {
            expect(aoState.estimate.framebuffer).toBeUndefined();
            expect(aoState.filtered.framebuffer).toBeUndefined();
            expect(aoState.estimate.getColorTexture()).toBeUndefined();
            expect(aoState.filtered.getColorTexture()).toBeUndefined();
            expect(aoState.linearDepth).toBeUndefined();
            expect(sourceDepth).toBeUndefined();
            expect(aoState.sourceDepth).toBe(sourceDepth);
          }
          programs = Array.from(selected);
          for (const program of programs) {
            if (!program._program) {
              cold.push(program);
            }
          }
          return selected;
        });
        expect(draws.length).toBe(before);
        expect(aoState.estimatePasses).toBe(0);
        expect(cold.length).toBeGreaterThan(1);
        expect(cold.every((program) => program._program)).toBe(true);
        batches.push({ before, programs, cold, commands });
      },
    );
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const getExtension = spyOn(gl, "getExtension").and.callThrough();
    const renderer = scene._sceneGISDeferred;
    const receiver = Matrix4.getTranslation(
      floor.modelMatrix,
      new Cartesian3(),
    );
    const geometryDraws = renderer.drawCount;
    const lightingDraws = renderer.lightDrawCount;

    function lightingSubmissions(mrt) {
      return draws.filter(
        ({ command, framebuffer }) =>
          command === aoState.estimateCommand ||
          command === aoState.filterCommand ||
          command === aoPostProcess._command ||
          command === mrt.mask ||
          command === mrt.composite ||
          framebuffer === mrt.framebuffer,
      );
    }

    function verifyFirstAndStableFrame(
      getMrt,
      getDepth,
      directional,
      coldCount,
    ) {
      draws.length = 0;
      link.calls.reset();
      render();
      const mrt = getMrt();
      const { before, programs, cold, commands } = batches[batches.length - 1];
      if (coldCount !== undefined) {
        expect(cold.length).toBe(coldCount);
      }
      const relevant = lightingSubmissions(mrt);
      const used = new Set(relevant.map(({ program }) => program));
      const estimateIndex = directional ? 0 : lightingDraws;
      expect(relevant[estimateIndex].command).toBe(aoState.estimateCommand);
      expect(relevant[estimateIndex + 1].command).toBe(aoState.filterCommand);
      expect(commands[0]).toBe(aoState.estimateCommand);
      expect(commands[1]).toBe(aoState.filterCommand);
      const estimateDraws = relevant.slice(estimateIndex, estimateIndex + 2);
      for (const submission of estimateDraws) {
        expect(submission.directionalReady).toBe(false);
        expect(submission.sourceDepth).toBe(getDepth());
      }
      expect(
        relevant
          .slice(estimateIndex + 2)
          .every(({ directionalReady }) => directionalReady === directional),
      ).toBe(true);
      if (!directional) {
        expect(
          relevant
            .slice(0, estimateIndex)
            .every(
              ({ framebuffer, directionalReady }) =>
                framebuffer === mrt.framebuffer && !directionalReady,
            ),
        ).toBe(true);
      }
      expect(aoState.estimatePasses).toBe(1);
      expect(draws.indexOf(relevant[0])).toBe(before);
      expect(Array.from(programs, (program) => program.id)).toEqual(
        Array.from(used, (program) => program.id),
      );
      expect(used.has(aoPostProcess._command.shaderProgram)).toBe(true);
      const handles = link.calls.allArgs().map(([handle]) => handle);
      for (const program of cold) {
        expect(
          handles.filter((handle) => handle === program._program).length,
        ).toBe(1);
      }

      const filtered = aoState.filtered.getColorTexture();
      const firstOcclusion = sample(filtered, receiver);
      draws.length = 0;
      link.calls.reset();
      getExtension.calls.reset();
      const preparations = batches.length;
      render();
      expect(batches.length).toBe(preparations);
      // Compare this batch's draws and links independently of native environment-map work.
      expect(lightingSubmissions(mrt).map(({ program }) => program.id)).toEqual(
        relevant.map(({ program }) => program.id),
      );
      const usedHandles = new Set(
        Array.from(used, (program) => program._program),
      );
      expect(
        link.calls.allArgs().some(([handle]) => usedHandles.has(handle)),
      ).toBe(false);
      expect(
        getExtension.calls
          .allArgs()
          .some(([name]) => name === "KHR_parallel_shader_compile"),
      ).toBe(false);
      expect(getMrt()).toBe(mrt);
      expect(aoState.estimatePasses).toBe(1);
      expect(aoState.directionalReady).toBe(directional);
      expect(renderer.drawCount).toBe(geometryDraws);
      expect(renderer.lightDrawCount).toBe(lightingDraws);
      expect(aoState.filtered.getColorTexture()).toBe(filtered);
      expect(sample(filtered, receiver)).toEqual(firstOcclusion);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }

    ao.enabled = true;
    ao.uniforms.directionalOcclusion = initialDirectional;
    verifyFirstAndStableFrame(
      () => effect._state.main,
      () => effect._state.depth.getColorTexture(),
      initialDirectional,
      8,
    );
    expect(batches.length).toBe(1);
    const filtered = aoState.filtered.getColorTexture();

    effect.destroy();
    const getMrt = () => aoState.main;
    const getDepth = () => aoState.linearDepth.getColorTexture();
    verifyFirstAndStableFrame(getMrt, getDepth, initialDirectional, 4);
    expect(batches.length).toBe(2);
    expect(aoState.filtered.getColorTexture()).toBe(filtered);

    if (!initialDirectional) {
      const mrt = getMrt();
      ao.uniforms.directionalOcclusion = true;
      verifyFirstAndStableFrame(getMrt, getDepth, true);
      expect(batches.length).toBe(3);
      expect(getMrt()).toBe(mrt);
      expect(filtered.isDestroyed()).toBe(true);
      const directionalTarget = aoState.filtered.getColorTexture();

      ao.uniforms.directionalOcclusion = false;
      render();
      expect(batches.length).toBe(3);
      expect(getMrt()).toBe(mrt);
      expect(directionalTarget.isDestroyed()).toBe(true);
      expect(aoState.directionalReady).toBe(false);
      expect(aoState.estimatePasses).toBe(1);
      expect(aoState.sourceDepth).toBe(getDepth());
      expect(renderer.drawCount).toBe(geometryDraws);
      expect(renderer.lightDrawCount).toBe(lightingDraws);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    }
  }

  it("prepares the actual directional AO programs before estimation when enabling AO and disabling SSR", function () {
    return verifyAoPreparation(true);
  });

  it("prepares the actual ordinary AO programs when enabling AO, disabling SSR and changing modes", function () {
    return verifyAoPreparation(false);
  });

  it("prepares the actual standalone lighting programs before the first draw after disabling SSR", async function () {
    setup();
    await models();
    const { context } = scene;
    if (!ShaderPreparation.supported(context)) {
      pending("KHR_parallel_shader_compile is unavailable");
    }
    const gl = context._gl;
    const renderer = scene._sceneGISDeferred;
    const { drawCount, lightDrawCount } = renderer;
    expect(renderer._groups.length).toBeGreaterThan(1);
    expect(renderer._multiFrustum).toBe(false);
    expect(renderer._depth).toBeUndefined();
    const sharedDepth = effect._state.depth.getColorTexture();
    expect(renderer._linearDepth).toBe(sharedDepth);

    const used = [];
    let depthCopies = 0;
    const draw = context.draw;
    spyOn(context, "draw").and.callFake(function (command, passState, shader) {
      if (command === renderer._copyDepth) {
        ++depthCopies;
      }
      if (command.owner === renderer) {
        used.push(shader ?? command.shaderProgram);
      }
      return draw.apply(this, arguments);
    });

    let collected;
    let cold;
    const prepareBatch = ShaderPreparation.prepareBatch;
    const batch = spyOn(ShaderPreparation, "prepareBatch").and.callFake(
      function (context, collectPrograms) {
        expect(depthCopies).toBe(1);
        expect(used.length).toBe(0);
        prepareBatch.call(this, context, () => {
          const programs = collectPrograms();
          collected = Array.from(programs);
          cold = collected.filter((program) => !program._program);
          return programs;
        });
        expect(cold.length).toBeGreaterThan(1);
        expect(cold.every((program) => program._program)).toBe(true);
        expect(used.length).toBe(0);
      },
    );
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const getExtension = spyOn(gl, "getExtension").and.callThrough();

    effect.destroy();
    render();
    expect(batch).toHaveBeenCalledTimes(1);
    expect(depthCopies).toBe(1);
    expect(renderer.drawCount).toBe(drawCount);
    expect(renderer.lightDrawCount).toBe(lightDrawCount);
    expect(used.length).toBe(lightDrawCount);
    expect(Array.from(new Set(used))).toEqual(collected);
    const handles = link.calls.allArgs().map(([handle]) => handle);
    for (const program of cold) {
      expect(
        handles.filter((handle) => handle === program._program).length,
      ).toBe(1);
    }

    expect(sharedDepth.isDestroyed()).toBe(true);
    const manager = renderer._depth;
    const depth = manager.getColorTexture();
    expect(renderer._linearDepth).toBe(depth);
    const receiver = point(0, -0.4, 0);
    const firstColor = pixel(receiver);
    const firstDepth = sample(depth, receiver)[0];
    expect(firstColor[0]).toBeGreaterThan(0);
    expect(firstDepth).toBeGreaterThan(0);

    const firstPrograms = used.slice();
    used.length = 0;
    depthCopies = 0;
    link.calls.reset();
    getExtension.calls.reset();
    render();
    expect(batch).toHaveBeenCalledTimes(1);
    expect(depthCopies).toBe(1);
    expect(renderer._depth).toBe(manager);
    expect(renderer._linearDepth).toBe(depth);
    expect(renderer.drawCount).toBe(drawCount);
    expect(renderer.lightDrawCount).toBe(lightDrawCount);
    expect(used).toEqual(firstPrograms);
    expect(
      link.calls
        .allArgs()
        .some(([handle]) =>
          firstPrograms.some((program) => program._program === handle),
        ),
    ).toBe(false);
    expect(
      getExtension.calls
        .allArgs()
        .some(([name]) => name === "KHR_parallel_shader_compile"),
    ).toBe(false);
    expect(pixel(receiver)).toEqual(firstColor);
    expect(sample(depth, receiver)[0]).toBe(firstDepth);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("withdraws only matching AO depth when retiring a shared SSR source", function () {
    setup();
    const ao = scene.postProcessStages.ambientOcclusion;
    const state = ao._sceneGISAmbientOcclusion;
    ao.enabled = true;
    render();
    const initialDepth = effect._state.depth.getColorTexture();
    expect(state.sourceDepth).toBe(initialDepth);

    ao.enabled = false;
    render();
    expect(state.sourceDepth).toBeUndefined();
    expect(initialDepth.isDestroyed()).toBe(false);
    effect.destroy();
    expect(initialDepth.isDestroyed()).toBe(true);

    ao.enabled = true;
    render();
    const independent = state.linearDepth.getColorTexture();
    const oldDestroy = independent.destroy;
    const independentRelease = spyOn(independent, "destroy").and.callFake(
      function () {
        expect(state.depth).toBeUndefined();
        expect(state.linearDepth).toBeUndefined();
        expect(state.sourceDepth).not.toBe(independent);
        return oldDestroy.call(this);
      },
    );
    effect = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    render();
    const shared = effect._state.depth.getColorTexture();
    expect(independentRelease).toHaveBeenCalledTimes(1);
    expect(state.sourceDepth).toBe(shared);
    const filtered = state.filtered.getColorTexture();
    const destroyShared = shared.destroy;
    const sharedRelease = spyOn(shared, "destroy").and.callFake(function () {
      expect(state.sourceDepth).toBeUndefined();
      expect(state.ready).toBe(true);
      expect(filtered.isDestroyed()).toBe(false);
      return destroyShared.call(this);
    });
    effect.destroy();
    expect(sharedRelease).toHaveBeenCalledTimes(1);
    expect(shared.isDestroyed()).toBe(true);
    render();
    expect(state.sourceDepth).toBe(state.linearDepth.getColorTexture());
    expect(state.sourceDepth.isDestroyed()).toBe(false);

    effect = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    render();
    const unused = effect._state.depth.getColorTexture();
    effect.enabled = false;
    render();
    const current = state.linearDepth.getColorTexture();
    expect(state.sourceDepth).toBe(current);
    effect.destroy();
    expect(unused.isDestroyed()).toBe(true);
    expect(current.isDestroyed()).toBe(false);
    expect(state.sourceDepth).toBe(current);
    expect(state.ready).toBe(true);
    expect(scene.context._gl.getError()).toBe(0);
  });

  it("cleans up ordinary AO commands and empty targets after a shared preparation failure", function () {
    setup();
    const ao = scene.postProcessStages.ambientOcclusion;
    ao.enabled = true;
    const state = ao._sceneGISAmbientOcclusion;
    const failure = new RuntimeError("Shared ordinary AO preparation failure");
    let observedError;
    scene.renderError.addEventListener((_scene, error) => {
      observedError = error;
    });
    let estimateProgram, filterProgram, destroyEstimate, destroyFiltered;
    spyOn(ShaderPreparation, "prepareBatch").and.callFake(
      function (_context, collectPrograms) {
        const selected = collectPrograms();
        estimateProgram = state.estimateCommand.shaderProgram;
        filterProgram = state.filterCommand.shaderProgram;
        expect(selected.has(estimateProgram)).toBe(true);
        expect(selected.has(filterProgram)).toBe(true);
        expect(state.sourceDepth).toBeUndefined();
        expect(state.estimate.framebuffer).toBeUndefined();
        expect(state.filtered.framebuffer).toBeUndefined();
        destroyEstimate = spyOn(state.estimate, "destroy").and.callThrough();
        destroyFiltered = spyOn(state.filtered, "destroy").and.callThrough();
        throw failure;
      },
    );

    expect(render).toThrow(failure);
    expect(observedError).toBe(failure);
    expect(state.ready).toBe(false);
    expect(state.directionalReady).toBe(false);
    expect(state.estimatePasses).toBe(0);
    expect(scene._sceneGISDeferred.lightDrawCount).toBe(0);

    scene.destroyForSpecs();
    scene = undefined;
    expect(destroyEstimate).toHaveBeenCalledTimes(1);
    expect(destroyFiltered).toHaveBeenCalledTimes(1);
    expect(state.estimateCommand).toBeUndefined();
    expect(state.filterCommand).toBeUndefined();
    expect(estimateProgram.isDestroyed()).toBe(true);
    expect(filterProgram.isDestroyed()).toBe(true);
  });

  it("releases transferred and new targets when a changed lighting layout fails to assemble", async function () {
    setup();
    await models();
    const state = effect._state;
    const previous = state.main;
    const borrowed = previous.framebuffer;
    const viewColor = borrowed.getColorTexture(0);
    const ray = state.rays.getColorTexture();
    const weights = previous.weights;
    const radiance = previous.radiance;
    const transferredTextures = [
      weights.getColorTexture(0),
      weights.getColorTexture(1),
      radiance.getColorTexture(),
    ];
    const transferredFramebuffers = [weights.framebuffer, radiance.framebuffer];

    let replacement, indirect, indirectFramebuffer, failedBinding, releaseMask;
    const nativeAllocate = LightingTargets.allocate;
    const allocate = spyOn(LightingTargets, "allocate").and.callFake(
      function (context, mrt, storage) {
        nativeAllocate(context, mrt, storage);
        replacement = mrt;
        indirect = mrt.indirect.getColorTexture();
        indirectFramebuffer = mrt.indirect.framebuffer;
      },
    );
    const context = scene.context;
    const nativeQuad = context.createViewportQuadCommand;
    const failure = new Error("Could not assemble the AO lighting composite");
    const createQuad = spyOn(context, "createViewportQuadCommand").and.callFake(
      function (...args) {
        if (releaseMask) {
          throw failure;
        }
        const command = nativeQuad.apply(this, args);
        if (replacement && args[1]?.framebuffer === radiance.framebuffer) {
          expect(state.main).toBeUndefined();
          expect(borrowed.isDestroyed()).toBe(true);
          expect(previous.weights).toBeUndefined();
          expect(previous.radiance).toBeUndefined();
          expect(replacement.weights).toBe(weights);
          expect(replacement.radiance).toBe(radiance);
          failedBinding = replacement.framebuffer;
          releaseMask = spyOn(
            command.shaderProgram,
            "destroy",
          ).and.callThrough();
        }
        return command;
      },
    );

    scene.postProcessStages.ambientOcclusion.enabled = true;
    let error;
    try {
      render();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBe(failure);
    expect(state.main).toBeUndefined();
    expect(state.radianceTexture).toBeUndefined();
    expect(effect.ready).toBe(false);
    expect(releaseMask).toHaveBeenCalledTimes(1);
    expect(failedBinding.isDestroyed()).toBe(true);
    expect(replacement.weights).toBeUndefined();
    expect(replacement.radiance).toBeUndefined();
    expect(replacement.indirect).toBeUndefined();
    expect(transferredTextures.every((texture) => texture.isDestroyed())).toBe(
      true,
    );
    expect(
      transferredFramebuffers.every((framebuffer) => framebuffer.isDestroyed()),
    ).toBe(true);
    expect(indirect.isDestroyed()).toBe(true);
    expect(indirectFramebuffer.isDestroyed()).toBe(true);
    expect(viewColor.isDestroyed()).toBe(false);
    expect(ray.isDestroyed()).toBe(false);

    allocate.and.callThrough();
    createQuad.and.callThrough();
    render();
    expect(effect.ready).toBe(true);
    expect(state.main).not.toBe(replacement);
    expect(state.main.weights.getColorTexture(0)).not.toBe(
      transferredTextures[0],
    );
    expect(state.main.indirect.getColorTexture()).not.toBe(indirect);
    expect(state.rays.getColorTexture()).toBe(ray);
    expect(context._gl.getError()).toBe(0);
  });
  it("reports the split output requirements when clearcoat exceeds MRT capacity", async function () {
    setup();
    scene.postProcessStages.ambientOcclusion.enabled = true;
    await models(true);
    const state = effect._state;
    const main = state.main;
    expect(main.snapshot).toBeUndefined();
    const writes = observeLightingSnapshot(scene, () => state.main);
    const context = scene.context;
    const nativeDraw = context.draw;
    let auxiliaryDraws = 0;
    spyOn(context, "draw").and.callFake(function (command, ...args) {
      if (command.framebuffer === main.framebuffer && auxiliaryDraws === 0) {
        expect(main.snapshot).toBeUndefined();
      } else if (
        main.auxiliaryFramebuffer &&
        command.framebuffer === main.auxiliaryFramebuffer
      ) {
        // A color-writing auxiliary pass acquires and clears before it draws.
        expect(main.auxiliaryFramebuffer.getColorTexture(0)).toBe(
          main.snapshot.getColorTexture(),
        );
        expect(writes).toEqual({ clears: 1, copies: 0 });
        ++auxiliaryDraws;
      }
      return nativeDraw.call(this, command, ...args);
    });
    const previous = ContextLimits._maximumDrawBuffers;
    try {
      ContextLimits._maximumDrawBuffers = 7;
      render();
      expect(state.main).toBe(main);
      expect(auxiliaryDraws).toBeGreaterThan(0);
      expect(main.snapshot.framebuffer.numberOfColorAttachments).toBe(1);
      expect(writes).toEqual({ clears: 1, copies: 0 });
      expect(main.mask.uniformMap.u_color()).toBe(
        main.framebuffer.getColorTexture(0),
      );
      expect(context._gl.getError()).toBe(0);

      ContextLimits._maximumDrawBuffers = 4;
      expect(render).toThrowError(
        /split passes of 7 and 2 .*MAX_DRAW_BUFFERS=4/,
      );
    } finally {
      ContextLimits._maximumDrawBuffers = previous;
    }
  });
  it("removes unused clearcoat inputs and invalidates only layout-dependent histories", async function () {
    setup();
    const { floor } = await models(true);
    const s = effect._state;
    const t = s.tracing;
    const level = t.levels[0].getColorTexture();
    const oldHistory = t.history.slice();
    const coatTemporal = t.temporal;
    const coatProgram = coatTemporal.shaderProgram;
    expect(coatProgram.allUniforms.u_historyCoat).toBeDefined();
    const destroyHistory = oldHistory[0].destroy;
    spyOn(oldHistory[0], "destroy").and.callFake(function () {
      expect(t.temporal).not.toBe(coatTemporal);
      expect(coatTemporal.framebuffer).toBeUndefined();
      expect(t.temporal.framebuffer).toBeUndefined();
      expect(t.filtered).toBeUndefined();
      expect(t.valid).toBe(false);
      return destroyHistory.call(this);
    });
    floor.show = false;
    render();
    expect(s.rays.framebuffer.numberOfColorAttachments).toBe(1);
    expect(s.result.framebuffer.numberOfColorAttachments).toBe(1);
    expect(t.raw.numberOfColorAttachments).toBe(2);
    expect(
      t.history.every((buffer) => buffer.numberOfColorAttachments === 2),
    ).toBeTrue();
    expect(t.trace.shaderProgram.allUniforms.u_coatRay).toBeUndefined();
    expect(t.temporal.shaderProgram.allUniforms.u_historyCoat).toBeUndefined();
    expect(t.reconstruct.shaderProgram.allUniforms.u_coat).toBeUndefined();
    expect(oldHistory.every((buffer) => buffer.isDestroyed())).toBeTrue();
    const baseTemporal = t.temporal;
    const baseHistory = t.history.slice();
    expect(baseHistory).toContain(baseTemporal.framebuffer);
    expect(coatTemporal.framebuffer).toBeUndefined();
    floor.show = true;
    render();
    expect(s.rays.framebuffer.numberOfColorAttachments).toBe(2);
    expect(t.raw.numberOfColorAttachments).toBe(3);
    expect(t.temporal.shaderProgram).toBe(coatProgram);
    expect(t.temporal).toBe(coatTemporal);
    expect(baseHistory.every((buffer) => buffer.isDestroyed())).toBeTrue();
    expect(baseTemporal.framebuffer).toBeUndefined();
    expect(t.levels[0].getColorTexture()).toBe(level);
  });
  [false, true].forEach(function (directional) {
    it(`captures independent clearcoat and custom material directions after native evaluation (directional=${directional})`, async function () {
      setup();
      scene.postProcessStages.ambientOcclusion.enabled = true;
      scene.postProcessStages.ambientOcclusion.uniforms.directionalOcclusion =
        directional;
      await models(true);
      expect(effect._state.mainPass).toBe(true);
      expect(effect._state.main.framebuffer.numberOfColorAttachments).toBe(8);
      expect(effect._state.captureDraws).toBe(0);
      const receiver = point(0, -0.4, 0.4);
      const base = sample(effect._state.rays.getColorTexture(0), receiver);
      const coat = sample(effect._state.rays.getColorTexture(1), receiver);
      expect(base[3]).toEqualEpsilon(0.03, 0.001);
      expect(coat[3]).toEqualEpsilon(0.25, 0.001);
      expect(Math.abs(base[0] - coat[0])).toBeGreaterThan(0.05);
    });
    it(`supports orthographic multi-frustum depth, native AO/shadows and picking without changing capture (directional=${directional})`, async function () {
      setup(true, true);
      const { box, floor } = await models();
      floor.shadows = box.shadows = ShadowMode.ENABLED;
      scene.shadowMap.enabled = true;
      scene.postProcessStages.ambientOcclusion.enabled = true;
      scene.postProcessStages.ambientOcclusion.uniforms.directionalOcclusion =
        directional;
      render();
      expect(effect.ready).toBe(true);
      expect(scene._view.frustumCommandsList.length).toBeGreaterThan(1);
      expect(effect._state.mainPass).toBe(true);
      expect(effect._state.captureDraws).toBe(0);
      const receiver = point(0, -1, 0);
      const depth = sample(effect._state.depth.getColorTexture(), receiver)[0];
      expect(depth).toBeGreaterThan(10);
      expect(depth).toBeLessThan(40);
      const before = pixel(receiver);
      const captures = effect._state.captureDraws;
      const p = SceneTransforms.worldToWindowCoordinates(scene, point(0, 4, 6));
      expect(scene.pick(p)).toBeDefined();
      expect(effect._state.captureDraws).toBe(captures);
      render();
      expect(pixel(receiver)).toEqual(before);
    });
  });
  it("validates attachment, reuses disabled resources, replaces resized targets and releases Scene-owned resources", function () {
    setup();
    const gl = scene.context._gl;
    const clear = gl.clear;
    let rayClears = 0;
    spyOn(gl, "clear").and.callFake(function (mask) {
      const rays = effect._state?.rays.framebuffer;
      if (
        rays &&
        mask === gl.COLOR_BUFFER_BIT &&
        gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === rays._framebuffer
      ) {
        ++rayClears;
      }
      return clear.call(this, mask);
    });
    render();
    expect(effect.ready).toBe(true);
    expect(rayClears).toBe(1);
    expect(effect._state.main.snapshot).toBeUndefined();
    expect(
      () => new SceneGISScreenSpaceReflections({ scene }),
    ).toThrowDeveloperError();
    expect(() => {
      effect.stepCount = 0;
    }).toThrowDeveloperError();
    expect(() => {
      effect.maximumDistance = NaN;
    }).toThrowDeveloperError();
    const texture = effect._state.rays.getColorTexture();
    expect(gl.isTexture(texture._texture)).toBe(true);
    const oldMain = effect._state.main.framebuffer;
    const oldColor = oldMain.getColorTexture(0);
    const sampler = oldColor.sampler;
    expect(effect._state.main.mask.uniformMap.u_color()).toBe(oldColor);
    effect.enabled = false;
    render();
    expect(effect.ready).toBe(false);
    expect(effect._state.rays.getColorTexture()).toBe(texture);
    effect.enabled = true;
    render();
    expect(effect._state.rays.getColorTexture()).toBe(texture);
    expect(oldColor.sampler).toBe(sampler);
    scene.canvas.width = 160;
    render();
    expect(texture.isDestroyed()).toBe(true);
    expect(oldMain.isDestroyed()).toBe(true);
    const main = effect._state.main;
    const newColor = main.framebuffer.getColorTexture(0);
    expect(main.snapshot).toBeUndefined();
    expect(newColor).not.toBe(oldColor);
    expect(main.mask.uniformMap.u_color()).toBe(newColor);
    expect(main.framebuffer.destroyAttachments).toBe(false);
    const resized = effect._state.result.getColorTexture();
    scene.destroyForSpecs();
    scene = undefined;
    expect(effect.isDestroyed()).toBe(true);
    expect(resized.isDestroyed()).toBe(true);
  });
  it("keeps material-weighted responses when inverse classification is enabled", async function () {
    setup();
    scene.msaaSamples = 1;
    const { floor } = await models(true);
    ibl.imageBasedLightingFactor = new Cartesian2(0, 0.35);
    floor.color = new Color(0.6, 0.9, 0.8, 1.0);
    floor.colorBlendMode = ColorBlendMode.HIGHLIGHT;
    scene.postProcessStages.ambientOcclusion.enabled = true;
    render();
    const receiver = point(0, -0.4, 0.4);
    const main = pixel(receiver);
    expect(effect._state.mainPass).toBe(true);
    expect(effect._state.main.framebuffer.numberOfColorAttachments).toBe(8);
    const ao =
      scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion;
    expect(ao.mainPass).toBe(true);
    expect(ao.prepassDraws).toBe(0);
    expect(ao.rawDepth).toBeUndefined();
    // Ordinary models retain the same shared outputs when inverse classification is enabled.
    scene.invertClassification = true;
    render();
    expect(effect._state.mainPass).toBe(true);
    expect(effect._state.captureDraws).toBe(0);
    expect(ao.prepassDraws).toBe(0);
    expect(pixel(receiver)).toEqualEpsilon(main, 3);
    scene.invertClassification = false;
    render();
    expect(effect._state.mainPass).toBe(true);
    expect(effect._state.captureDraws).toBe(0);
    expect(ao.prepassDraws).toBe(0);
    expect(pixel(receiver)).toEqual(main);
  });
  it("preserves model color response and rejects MSAA without allocating replacement targets", async function () {
    setup();
    const { floor } = await models();
    const raw = effect._state.rays.getColorTexture();
    scene.msaaSamples = 4;
    expect(render).toThrowDeveloperError();
    expect(effect._state.rays.getColorTexture()).toBe(raw);
    scene.msaaSamples = 1;
    render();
    const receiver = point(0, -0.4, 0);
    const state = effect._state;
    expect(state.mainPass).toBe(true);
    expect(state.rays.getDepthStencilTexture()).toBeUndefined();
    expect(state.captureDraws).toBe(0);
    scene.backgroundColor = Color.BLUE;
    render();
    expect(
      Array.from(
        scene.context.readPixels({
          framebuffer: state.main.radiance.framebuffer,
          x: 5,
          y: 123,
          width: 1,
          height: 1,
        }),
      ),
    ).toEqual([0, 0, 0, 0]);
    expect(pixel(receiver)[0]).toBeGreaterThan(pixel(receiver)[1] + 60);
    floor.color = Color.BLUE;
    floor.colorBlendMode = ColorBlendMode.REPLACE;
    render();
    const replaced = pixel(receiver);
    expect(replaced[2]).toBeGreaterThan(replaced[0] + 60);
    expect(state.mainPass).toBe(true);
    effect.enabled = false;
    render();
    expect(pixel(receiver)).toEqual(replaced);
    effect.enabled = true;
    floor.color = Color.WHITE;
    floor.colorBlendMode = ColorBlendMode.HIGHLIGHT;
    render();
    expect(pixel(receiver)[0]).toBeGreaterThan(pixel(receiver)[1] + 60);

    const nativeColor =
      scene._view.globeDepth.colorFramebufferManager.getColorTexture();
    const nativeDepth = state.main.source.depthStencilTexture;
    const auxiliary = state.main.weights.getColorTexture();
    const framebuffer = state.main.framebuffer;
    effect.destroy();
    expect(framebuffer.isDestroyed()).toBe(true);
    expect(auxiliary.isDestroyed()).toBe(true);
    expect(nativeColor.isDestroyed()).toBe(false);
    expect(nativeDepth.isDestroyed()).toBe(false);
    render();
  });
  it("allocates lazily, rejects non-HDR activation and detaches on explicit destroy", function () {
    scene = createScene({ canvas: createCanvas(32, 32) });
    scene.highDynamicRange = false;
    expect(
      () => new SceneGISScreenSpaceReflections({ scene, enabled: true }),
    ).toThrowError(RuntimeError);
    expect(scene._sceneGISScreenSpaceReflections).toBeUndefined();
    effect = new SceneGISScreenSpaceReflections({ scene });
    expect(effect._state).toBeUndefined();
    expect(() => {
      effect.enabled = true;
    }).toThrowError(RuntimeError);
    expect(effect.enabled).toBe(false);
    effect.destroy();
    expect(scene._sceneGISScreenSpaceReflections).toBeUndefined();
    expect(effect.isDestroyed()).toBe(true);
    effect = new SceneGISScreenSpaceReflections({ scene });
    expect(effect.enabled).toBe(false);
  });
  it("validates trace quality controls and owns reduced-resolution history across resize and disable", async function () {
    setup();
    expect(effect.resolutionScale).toBe(0.5);
    expect(effect.temporalFiltering).toBe(true);
    [0, 0.25, 0.75, 2, NaN].forEach(function (value) {
      expect(() => {
        effect.resolutionScale = value;
      }).toThrowDeveloperError();
    });
    expect(() => {
      effect.temporalFiltering = 1;
    }).toThrowDeveloperError();
    await models();
    const t = effect._state.tracing;
    expect(t.raw.getColorTexture(0).width).toBe(64);
    const raw = t.raw;
    const history = t.history.slice();
    effect.enabled = false;
    effect.temporalFiltering = false;
    render();
    expect(raw.isDestroyed()).toBe(false);
    expect(t.valid).toBe(false);
    expect(t.history).toEqual(history);
    expect(history.every((buffer) => !buffer.isDestroyed())).toBe(true);
    effect.temporalFiltering = true;
    effect.enabled = true;
    render();
    expect(t.raw).toBe(raw);
    expect(t.history).toEqual(history);
    effect.resolutionScale = 1;
    render();
    expect(raw.isDestroyed()).toBe(true);
    expect(history.every((buffer) => buffer.isDestroyed())).toBe(true);
    expect(t.raw.getColorTexture(0).width).toBe(128);
    scene.canvas.width = 131;
    scene.canvas.height = 129;
    effect.resolutionScale = 0.5;
    render();
    expect(t.raw.getColorTexture(0).width).toBe(66);
    expect(t.raw.getColorTexture(0).height).toBe(65);
    expect(t.levels[5].getColorTexture().width).toBe(3);
    const resources = [
      t.raw,
      ...t.history,
      ...t.levels.map((level) => level.getColorTexture()),
    ];
    effect.destroy();
    expect(resources.every((resource) => resource.isDestroyed())).toBe(true);
    expect(t.temporal.framebuffer).toBeUndefined();
    expect(t.filtered).toBeUndefined();
    expect(t.history.length).toBe(0);
  });
  it("uses reflection history only across complete compatible renders and resets explicitly", async function () {
    setup();
    await models();
    const state = effect._state;
    const t = state.tracing;
    const history = t.history.slice();
    const textures = history.flatMap((buffer) => [
      buffer.getColorTexture(0),
      buffer.getColorTexture(1),
    ]);
    const textureHandles = textures.map((texture) => texture._texture);
    const framebufferHandles = history.map((buffer) => buffer._framebuffer);
    const values = [];
    const read = t.temporal.uniformMap.u_valid;
    t.temporal.uniformMap.u_valid = () => {
      const valid = read();
      values.push(valid);
      return valid;
    };
    render();
    expect(values.pop()).toBe(true);
    effect.reset();
    render();
    expect(values.pop()).toBe(false);
    expect(t.history).toEqual(history);
    render();
    expect(values.pop()).toBe(true);
    effect.temporalFiltering = false;
    effect.temporalFiltering = true;
    expect(t.history).toEqual(history);
    render();
    expect(values.pop()).toBe(false);
    expect(t.history).toEqual(history);
    scene.camera.frustum.fov *= 0.9;
    render();
    expect(values.pop()).toBe(false);

    const receiver = point(0, -0.4, 0);
    const gl = scene.context._gl;
    const raw = t.raw;
    const { trace, temporal, reconstruct } = t;
    const result = state.result.getColorTexture();
    const levels = t.levels.map((level) => level.getColorTexture());
    const main = state.main;
    const { drawCount, lightDrawCount } = scene._sceneGISDeferred;
    const createTexture = spyOn(gl, "createTexture").and.callThrough();
    const createFramebuffer = spyOn(gl, "createFramebuffer").and.callThrough();
    const deleteTexture = spyOn(gl, "deleteTexture").and.callThrough();
    const deleteFramebuffer = spyOn(gl, "deleteFramebuffer").and.callThrough();
    // Count resource changes inside tracing allocation, independently of the native view.
    const resourceCalls = [
      createTexture,
      createFramebuffer,
      deleteTexture,
      deleteFramebuffer,
    ];
    const resourceChanges = [];
    const allocate = ReflectionTracing.allocate;
    spyOn(ReflectionTracing, "allocate").and.callFake(function (...args) {
      const before = resourceCalls.map((spy) => spy.calls.count());
      allocate.apply(this, args);
      resourceChanges.push(
        resourceCalls.map((spy, i) => spy.calls.count() - before[i]),
      );
    });
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const traceDraw = spyOn(trace, "execute").and.callThrough();
    const temporalDraw = spyOn(temporal, "execute").and.callThrough();
    const reconstructDraw = spyOn(reconstruct, "execute").and.callThrough();
    effect.temporalFiltering = false;
    scene.pick(SceneTransforms.worldToWindowCoordinates(scene, receiver));
    expect(resourceChanges.length).toBe(0);
    expect(t.history).toEqual(history);
    expect(textures.every((texture) => !texture.isDestroyed())).toBe(true);
    link.calls.reset();
    render();

    expect(t.valid).toBe(false);
    expect(t.filtered).toBe(raw);
    expect(t.history.length).toBe(0);
    expect(temporal.framebuffer).toBeUndefined();
    expect(traceDraw).toHaveBeenCalledTimes(1);
    expect(temporalDraw).not.toHaveBeenCalled();
    expect(reconstructDraw).toHaveBeenCalledTimes(1);
    expect(values.length).toBe(0);
    expect(history.every((buffer) => buffer.isDestroyed())).toBe(true);
    expect(textures.every((texture) => texture.isDestroyed())).toBe(true);
    const countDeletes = (spy, handle) =>
      spy.calls.allArgs().filter(([deleted]) => deleted === handle).length;
    expect(
      textureHandles.map((handle) => countDeletes(deleteTexture, handle)),
    ).toEqual([1, 1, 1, 1]);
    expect(
      framebufferHandles.map((handle) =>
        countDeletes(deleteFramebuffer, handle),
      ),
    ).toEqual([1, 1]);
    expect(link).not.toHaveBeenCalled();

    const firstPixel = pixel(receiver);
    render();
    expect(t.filtered).toBe(raw);
    expect(pixel(receiver)).toEqual(firstPixel);

    effect.temporalFiltering = true;
    render();
    expect(values.pop()).toBe(false);
    expect(t.filtered).not.toBe(raw);
    expect(t.history.length).toBe(2);
    expect(t.history.every((buffer) => !history.includes(buffer))).toBe(true);
    expect(link).not.toHaveBeenCalled();

    const rebuilt = t.history.slice();
    const lastFiltered = t.filtered;
    render();
    expect(values.pop()).toBe(true);
    expect(t.history).toEqual(rebuilt);
    expect(t.filtered).not.toBe(lastFiltered);
    expect(rebuilt).toContain(t.filtered);
    expect(t.raw).toBe(raw);
    expect(t.trace).toBe(trace);
    expect(t.temporal).toBe(temporal);
    expect(t.reconstruct).toBe(reconstruct);
    expect(state.result.getColorTexture()).toBe(result);
    expect(t.levels.map((level) => level.getColorTexture())).toEqual(levels);
    expect(state.main).toBe(main);
    expect(scene._sceneGISDeferred.drawCount).toBe(drawCount);
    expect(scene._sceneGISDeferred.lightDrawCount).toBe(lightDrawCount);
    expect(resourceChanges).toEqual([
      [0, 0, 4, 2], // Close
      [0, 0, 0, 0], // Remain closed
      [4, 2, 0, 0], // Reopen
      [0, 0, 0, 0], // Remain open
    ]);
    expect(traceDraw).toHaveBeenCalledTimes(4);
    expect(temporalDraw).toHaveBeenCalledTimes(2);
    expect(reconstructDraw).toHaveBeenCalledTimes(4);
    expect(link).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
  [true, false].forEach(function (planar) {
    it(`keeps moving ${planar ? "Planar" : "Globe"} reflections aligned with current geometry under TAA and clears disappearing sources`, async function () {
      setup(planar);
      const { box } = await models();
      const taa = new SceneGISTemporalAntialiasing({ scene, enabled: true });
      const receiver = point(0, -0.4, 0);
      for (let i = 0; i < 8; ++i) {
        scene.camera.moveRight(0.08);
        scene.camera.moveForward(0.06);
        render();
        const reflection = sample(
          effect._state.result.getColorTexture(),
          receiver,
        );
        expect(reflection[0]).toBeGreaterThan(2.8);
        expect(reflection[1]).toBeLessThan(0.01);
        expect(reflection[3]).toBeGreaterThan(0.8);
      }
      box.show = false;
      render();
      expect(taa.ready).toBe(true);
      expect(sample(effect._state.result.getColorTexture(), receiver)[3]).toBe(
        0,
      );
    });
  });
});
