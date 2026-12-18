import {
  Cartesian2,
  Cartesian3,
  Color,
  Matrix4,
  OrthographicFrustum,
  PixelDatatype,
  PolygonHierarchy,
  RuntimeError,
} from "@cesium/core";
import {
  _SceneGISDeferredLayout as DeferredLayout,
  _SceneGISLightingMrt as LightingMrt,
  ContextLimits,
  CustomShader,
  DirectionalLight,
  ImageBasedLighting,
  Model,
  SceneGISReflectionProbe,
  SceneGISReflectionProbeCollection,
  SceneGISScreenSpaceIndirectLighting,
  SceneGISScreenSpaceReflections,
  SceneGISTextureUnitInspector,
  SceneTransforms,
  UniformType,
  FramebufferManager,
  Globe,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  Transforms,
  ColorBlendMode,
  LightingModel,
  SceneGISLightCollection,
  SceneGISPointLight,
  SceneGISWaterSurface,
} from "../../../index.js";
import estimateShader from "../../../Source/Shaders/SceneGIS/IndirectLighting/SceneGISSILEstimate.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import observeLightingSnapshot from "./observeLightingSnapshot.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";
describe("SceneGIS/Scene/SceneGISScreenSpaceIndirectLighting", function () {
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
      scene.farToNearRatio = 10000;
    }
    effect = new SceneGISScreenSpaceIndirectLighting({
      scene,
      enabled: true,
      thickness: 1.0,
      radius: 8.0,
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

  async function models(clearcoat = false, unlit = false) {
    shader = new CustomShader({
      lightingModel: unlit ? LightingModel.UNLIT : LightingModel.PBR,
      uniforms: { u_metal: { type: UniformType.FLOAT, value: 0 } },
      fragmentShaderText:
        "void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial m) { m.diffuse=vec3(0.5)*(1.0-u_metal); m.specular=mix(vec3(0.04),vec3(1.0),u_metal); m.emissive=vec3(0.0); m.roughness=0.5; }",
    });
    sourceShader = new CustomShader({
      uniforms: {
        u_emission: { type: UniformType.VEC3, value: new Cartesian3(3, 0, 0) },
        u_diffuse: { type: UniformType.VEC3, value: new Cartesian3() },
      },
      fragmentShaderText:
        "void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial m) { m.diffuse=u_diffuse; m.specular=vec3(0.0); m.emissive=u_emission; }",
    });
    ibl = new ImageBasedLighting({
      imageBasedLightingFactor: new Cartesian2(0, 0),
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
        imageBasedLighting: ibl,
      }),
    );
    await pollToPromise(
      () => {
        render();
        return (
          floor.ready && box.ready && floor._drawCommandsBuilt && effect.ready
        );
      },
      { timeout: 30000 },
    );
    render();
    return { floor, box };
  }
  function output(p = point(0, 0, 0.01)) {
    return sample(effect._state.result.getColorTexture(), p);
  }
  afterEach(function () {
    scene?.destroyForSpecs();
    ibl?.destroy();
    shader?.destroy();
    sourceShader?.destroy();
    scene = ibl = shader = sourceShader = undefined;
  });
  it("defaults disabled, validates options atomically and owns its lifecycle", function () {
    scene = createScene();
    effect = new SceneGISScreenSpaceIndirectLighting({ scene });
    expect(effect.enabled).toBe(false);
    expect(effect.ready).toBe(false);
    expect(effect._state).toBeUndefined();
    expect(
      () => new SceneGISScreenSpaceIndirectLighting({ scene }),
    ).toThrowDeveloperError();
    [
      ["radius", 0],
      ["thickness", NaN],
      ["intensity", -1],
      ["directionCount", 1.5],
      ["stepCount", 17],
      ["resolutionScale", 0.25],
      ["enabled", 1],
    ].forEach(([name, value]) => {
      expect(() => {
        effect[name] = value;
      }).toThrowDeveloperError();
    });
    scene.highDynamicRange = false;
    expect(() => {
      effect.enabled = true;
    }).toThrowError(RuntimeError);
    effect.destroy();
    expect(scene._sceneGISScreenSpaceIndirectLighting).toBeUndefined();
    effect = new SceneGISScreenSpaceIndirectLighting({ scene });
    scene.destroyForSpecs();
    expect(effect.isDestroyed()).toBe(true);
    scene = undefined;
  });
  it("integrates finite angular sectors correctly on the GPU, including bit 31", function () {
    scene = createScene();
    const target = new FramebufferManager({
      pixelDatatype: PixelDatatype.FLOAT,
    });
    target.update(scene.context, 1, 1);
    const helpers = estimateShader.slice(
      0,
      estimateShader.indexOf("void main()"),
    );
    const command = scene.context.createViewportQuadCommand(
      `${helpers}void main(){uint m=sceneGISSILMask(0.1,0.8);out_FragColor=vec4(sceneGISSILCount(m),sceneGISSILCount(sceneGISSILMask(-0.8,-0.1)),sceneGISSILCount(sceneGISSILMask(-czm_piOverTwo,czm_piOverTwo)),sceneGISSILCount(m & ~m));}`,
      { framebuffer: target.framebuffer },
    );
    try {
      command.execute(scene.context);
      expect(
        Array.from(
          scene.context.readPixels({
            framebuffer: target.framebuffer,
            width: 1,
            height: 1,
          }),
        ),
      ).toEqual([7, 7, 32, 0]);
    } finally {
      command.shaderProgram.destroy();
      target.destroy();
    }
  });
  [true, false].forEach((planar) => {
    it(`${
      planar ? "planar" : "globe"
    } adds a bounded red bounce and does not feed it back`, async function () {
      setup(planar);
      if (planar) {
        scene.world.show = false;
      } else {
        scene.globe.show = false;
      }
      await models();
      const first = output();
      expect(first[0]).toBeGreaterThan(0.003);
      expect(first[1]).toBeLessThan(0.0001);
      expect(first[2]).toBeLessThan(0.0001);
      expect(first[3]).toBe(0);
      const lit = pixel(point(0, 0, 0.01));
      effect.enabled = false;
      render();
      const dark = pixel(point(0, 0, 0.01));
      expect(lit[0]).toBeGreaterThan(dark[0]);
      expect(lit[3]).toBe(dark[3]);
      effect.enabled = true;
      render();
      expect(output()).toEqualEpsilon(first, 0.00001);
      shader.setUniform("u_metal", 1);
      render();
      expect(output().slice(0, 3)).toEqualEpsilon([0, 0, 0], 0.00001);
      shader.setUniform("u_metal", 0);
      sourceShader.setUniform("u_emission", new Cartesian3(0, 0, 0));
      render();
      expect(output().slice(0, 3)).toEqualEpsilon([0, 0, 0], 0.00001);
      expect(scene._sceneGISDeferred.drawCount).toBe(2);
      expect(effect._state.mainDraws).toBe(1);
    });
  });
  it("reconstructs orthographic depth without changing camera state", async function () {
    setup(true, true);
    scene.world.show = false;
    await models();
    expect(output()[0]).toBeGreaterThan(0.003);
    expect(scene.camera.frustum.width).toBe(26);
  });
  it("captures directional and local diffuse sources without IBL or highlights", async function () {
    setup();
    scene.world.show = false;
    await models();
    sourceShader.setUniform("u_emission", new Cartesian3());
    sourceShader.setUniform("u_diffuse", new Cartesian3(0, 0.5, 0));
    scene.light.color = Color.WHITE;
    scene.light.intensity = 3;
    scene.light.direction = vector(0, 1, -1);
    const mrt = effect._state.main;
    const writes = observeLightingSnapshot(scene, () => effect._state.main);
    render();
    expect(writes).toEqual({ clears: 0, copies: 1 });
    expect(effect._state.main).toBe(mrt);
    expect(effect._state.raw).toBeUndefined();
    expect(mrt.snapshot.framebuffer.numberOfColorAttachments).toBe(1);
    const source = () =>
      sample(effect._state.main.ssil.getColorTexture(0), point(0, 2, 3));
    const directional = source();
    expect(directional[0]).toBe(0);
    expect(directional[1]).toBeGreaterThan(0.1);
    expect(output()[1]).toBeGreaterThan(0.0005);
    scene.light.color = Color.BLACK;
    render();
    expect(source().slice(0, 3)).toEqual([0, 0, 0]);
    const lights = new SceneGISLightCollection({ scene });
    lights.add(
      new SceneGISPointLight({
        position: point(0, -1, 3),
        range: 10,
        intensity: 100,
      }),
    );
    render();
    expect(source()[1]).toBeGreaterThan(0.1);
    expect(output()[1]).toBeGreaterThan(0.0005);
  });
  it("does not light unlit receivers", async function () {
    setup();
    scene.world.show = false;
    await models(false, true);
    expect(output().slice(0, 3)).toEqual([0, 0, 0]);
  });
  it("lets an unlit opaque blocker occlude an emissive source", async function () {
    setup();
    scene.world.show = false;
    await models();
    const first = output()[0];
    const matrix = Matrix4.fromScale(new Cartesian3(12, 0.2, 4));
    Matrix4.setTranslation(matrix, new Cartesian3(0, 0.8, 2), matrix);
    Matrix4.multiply(transform, matrix, matrix);
    const black = new CustomShader({
      lightingModel: LightingModel.UNLIT,
      fragmentShaderText:
        "void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial m) { m.diffuse=vec3(0.0); }",
    });
    try {
      const blocker = scene.primitives.add(
        await Model.fromGltfAsync({
          url: "./Data/Models/glTF-2.0/Box/glTF/Box.gltf",
          modelMatrix: matrix,
          customShader: black,
          imageBasedLighting: ibl,
        }),
      );
      await pollToPromise(() => {
        render();
        return blocker.ready && blocker._drawCommandsBuilt;
      });
      render();
      expect(output()[0]).toBeLessThan(first * 0.5);
    } finally {
      black.destroy();
    }
  });
  it("shares MRT with AO and SSR without a geometry prepass", async function () {
    setup();
    scene.world.show = false;
    await models();
    const first = output();
    scene.postProcessStages.ambientOcclusion.enabled = true;
    render();
    expect(output()).toEqualEpsilon(first, 0.0001);
    expect(
      scene.postProcessStages.ambientOcclusion._sceneGISAmbientOcclusion
        .prepassDraws,
    ).toBe(0);
    const ao = scene.postProcessStages.ambientOcclusion;
    const aoState = ao._sceneGISAmbientOcclusion;
    const state = effect._state;
    const borrowed = aoState.linearDepth.getColorTexture();
    const retained = state.depth.getColorTexture();
    expect(state.shared).toBe(aoState);
    expect(state.sourceDepth).toBe(borrowed);

    ao.enabled = false;
    effect.enabled = false;
    render();
    expect(effect.ready).toBe(false);
    expect(state.shared).toBeUndefined();
    expect(state.sourceDepth).toBeUndefined();
    expect(borrowed.isDestroyed()).toBe(true);
    expect(state.depth.getColorTexture()).toBe(retained);
    expect(retained.isDestroyed()).toBe(false);

    ao.enabled = true;
    effect.enabled = true;
    render();
    expect(effect.ready).toBe(true);
    expect(state.shared).toBe(aoState);
    expect(state.sourceDepth).toBe(aoState.linearDepth.getColorTexture());
    expect(state.sourceDepth).not.toBe(borrowed);
    expect(output()).toEqualEpsilon(first, 0.0001);

    const ssr = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    const prepare = spyOn(DeferredLayout, "prepareLighting").and.callThrough();
    render();
    expect(prepare).toHaveBeenCalledTimes(1);
    const layout = scene._sceneGISDeferred._lightingLayout;
    expect(
      LightingMrt.screenLayout(scene, { framebuffer: layout.framebuffer }),
    ).toBe(layout);
    expect(
      LightingMrt.screenLayout(scene, { framebuffer: undefined }),
    ).toBeUndefined();
    expect(output()).toEqualEpsilon(first, 0.0001);
    expect(ssr._state.captureDraws).toBe(0);
    expect(scene._sceneGISDeferred.drawCount).toBe(2);
    expect(ssr._state.mainDraws).toBe(1);
    expect(ssr._state.main.framebuffer.numberOfColorAttachments).toBe(7);
  });
  it("preserves finite range and linear model styling and rejects MSAA", async function () {
    setup();
    scene.world.show = false;
    const { floor } = await models();
    const original = output()[0];
    effect.radius = 0.05;
    render();
    expect(output()[0]).toBeLessThan(original * 0.05);
    effect.radius = 8;
    floor.color = new Color(0.5, 0.5, 0.5, 1);
    floor.colorBlendMode = ColorBlendMode.HIGHLIGHT;
    render();
    expect(output()[0]).toBeLessThan(original * 0.6);
    expect(output()[0]).toBeGreaterThan(original * 0.4);
    const material = effect._state.main;
    scene.msaaSamples = 4;
    expect(render).toThrowDeveloperError();
    expect(effect._state.main).toBe(material);
    scene.msaaSamples = 1;
    render();
    expect(output()[0]).toBeGreaterThan(0.001);
  });
  it("does not change pixels when disabled or intensity is zero and releases resources", async function () {
    setup();
    scene.world.show = false;
    await models();
    effect.enabled = false;
    render();
    const off = pixel(point(0, 0, 0.01));
    expect(effect.ready).toBe(false);
    effect.enabled = true;
    effect.intensity = 0;
    render();
    expect(pixel(point(0, 0, 0.01))).toEqual(off);
    const old = effect._state.estimate.getColorTexture();
    effect.resolutionScale = 1;
    render();
    expect(old.isDestroyed()).toBe(true);
    const current = effect._state.result.getColorTexture(),
      material = effect._state.main.ssil.getColorTexture();
    const renderer = scene._sceneGISDeferred;
    const geometry = renderer._framebuffer;
    const depth = effect._state.depth.getColorTexture();
    expect(renderer._linearDepth).toBe(depth);
    const destroyDepth = depth.destroy;
    const release = spyOn(depth, "destroy").and.callFake(function () {
      expect(renderer._linearDepth).toBeUndefined();
      expect(renderer.ready).toBe(false);
      expect(renderer._framebuffer).toBe(geometry);
      return destroyDepth.call(this);
    });
    effect.destroy();
    expect(release).toHaveBeenCalledTimes(1);
    expect(current.isDestroyed()).toBe(true);
    expect(material.isDestroyed()).toBe(true);
    expect(depth.isDestroyed()).toBe(true);
    render();
    expect(renderer.ready).toBe(true);
    expect(renderer._linearDepth).toBe(renderer._depth.getColorTexture());
    expect(renderer._framebuffer).toBe(geometry);
    expect(pixel(point(0, 0, 0.01))).toEqual(off);
  });
  it("switches clearcoat SSR between dedicated and original SSIL output layouts without replaying geometry", async function () {
    setup();
    scene.world.show = false;
    if (
      Math.min(
        ContextLimits.maximumDrawBuffers,
        ContextLimits.maximumColorAttachments,
      ) < 8
    ) {
      return;
    }
    await models(true);
    const ssr = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    render();
    const state = ssr._state;
    expect(state.main.split).toBe(true);
    expect(state.captureDraws).toBe(0);
    expect(state.main.framebuffer.numberOfColorAttachments).toBe(7);
    expect(state.main.auxiliaryFramebuffer.numberOfColorAttachments).toBe(2);
    expect(effect.ready).toBe(true);
    expect(output().every(Number.isFinite)).toBe(true);
    expect(output()[0]).toBeGreaterThan(0);
    expect(scene._sceneGISDeferred.drawCount).toBe(2);
    expect(scene._sceneGISDeferred.materialExtensionDrawCount).toBe(0);

    const ao = scene.postProcessStages.ambientOcclusion;
    ao.enabled = true;
    ibl.imageBasedLightingFactor = new Cartesian2(1, 1);
    const context = scene.context;
    const gl = context._gl;
    const nativeDraw = context.draw;
    const coatPrograms = {};
    spyOn(context, "draw").and.callFake(
      function (command, passState, shaderProgram) {
        const result = nativeDraw.apply(this, arguments);
        const program = shaderProgram ?? command.shaderProgram;
        if (program.fragmentShaderSource.defines.includes("USE_CLEARCOAT")) {
          if (command.framebuffer === state.main.framebuffer) {
            coatPrograms.main = program;
          } else if (command.framebuffer === state.main.auxiliaryFramebuffer) {
            coatPrograms.auxiliary = program;
          }
        }
        return result;
      },
    );

    const limit = ContextLimits._maximumDrawBuffers;
    try {
      const inspector = new SceneGISTextureUnitInspector({ scene });
      inspector.start();
      render();
      const dedicatedReport = inspector.stop();
      const main = state.main;
      const mainFramebuffer = main.framebuffer;
      const auxiliaryFramebuffer = main.auxiliaryFramebuffer;
      const source = main.ssil.getColorTexture(0);
      const response = main.ssil.getColorTexture(1);
      const indirect = main.indirect.getColorTexture();
      const snapshot = main.snapshot;
      const snapshotColor = snapshot.getColorTexture();
      const coatWeight = main.weights.getColorTexture(2);
      const { main: dedicatedMain, auxiliary: dedicatedAuxiliary } =
        coatPrograms;
      expect(mainFramebuffer.numberOfColorAttachments).toBe(8);
      expect(mainFramebuffer.getColorTexture(7)).toBe(indirect);
      expect(auxiliaryFramebuffer.numberOfColorAttachments).toBe(2);
      expect(auxiliaryFramebuffer.getColorTexture(0)).toBe(source);
      expect(auxiliaryFramebuffer.getColorTexture(1)).toBe(response);
      expect(
        gl.getFragDataLocation(
          dedicatedMain._program,
          "sceneGISSSRCoatEnvironmentOutput",
        ),
      ).toBe(6);
      expect(
        gl.getFragDataLocation(
          dedicatedMain._program,
          "sceneGISIndirectOutput",
        ),
      ).toBe(7);
      expect(
        gl.getFragDataLocation(dedicatedAuxiliary._program, "out_FragColor"),
      ).toBe(0);
      expect(
        gl.getFragDataLocation(
          dedicatedAuxiliary._program,
          "sceneGISSILResponseOutput",
        ),
      ).toBe(1);
      expect(
        gl.getFragDataLocation(
          dedicatedAuxiliary._program,
          "sceneGISIndirectOutput",
        ),
      ).toBe(-1);

      const p = point(0, 0, 0.01);
      const textures = [
        snapshotColor,
        state.rays.getColorTexture(0),
        state.rays.getColorTexture(1),
        main.weights.getColorTexture(0),
        main.weights.getColorTexture(1),
        coatWeight,
        main.weights.getColorTexture(3),
        indirect,
        source,
        response,
      ];
      const dedicatedSamples = textures.map((texture) => sample(texture, p));
      const dedicatedColor = pixel(p);
      const lightDraws = scene._sceneGISDeferred.lightDrawCount;
      expect(dedicatedSamples[7].slice(0, 3).some((value) => value > 0)).toBe(
        true,
      );
      expect(dedicatedSamples[8][3]).toBeGreaterThanOrEqual(1);

      ContextLimits._maximumDrawBuffers = 7;
      inspector.start();
      render();
      const originalReport = inspector.stop();
      const originalMain = coatPrograms.main;
      const originalAuxiliary = coatPrograms.auxiliary;
      expect(state.main).toBe(main);
      expect(mainFramebuffer.isDestroyed()).toBe(true);
      expect(auxiliaryFramebuffer.isDestroyed()).toBe(true);
      expect(main.framebuffer.numberOfColorAttachments).toBe(7);
      expect(main.auxiliaryFramebuffer.numberOfColorAttachments).toBe(4);
      expect(main.snapshot).toBe(snapshot);
      expect(main.auxiliaryFramebuffer.getColorTexture(0)).toBe(snapshotColor);
      expect(main.auxiliaryFramebuffer.getColorTexture(1)).toBe(indirect);
      expect(main.auxiliaryFramebuffer.getColorTexture(2)).toBe(source);
      expect(main.auxiliaryFramebuffer.getColorTexture(3)).toBe(response);
      expect(originalMain).not.toBe(dedicatedMain);
      expect(originalAuxiliary).not.toBe(dedicatedAuxiliary);
      expect(
        gl.getFragDataLocation(
          originalAuxiliary._program,
          "sceneGISIndirectOutput",
        ),
      ).toBe(1);
      expect(
        gl.getFragDataLocation(
          originalAuxiliary._program,
          "sceneGISSILResponseOutput",
        ),
      ).toBe(3);
      const dedicatedRecord = dedicatedReport.records.find(
        (record) => record.programId === dedicatedAuxiliary.id,
      );
      const originalRecord = originalReport.records.find(
        (record) => record.programId === originalAuxiliary.id,
      );
      expect(dedicatedRecord.role).toBe("auxiliary");
      expect(originalRecord.role).toBe("auxiliary");
      expect(dedicatedRecord.usage.bindings).toBeLessThan(
        originalRecord.usage.bindings,
      );
      expect(originalRecord.samplers.map((sampler) => sampler.name)).toContain(
        "czm_brdfLut",
      );
      expect(
        dedicatedRecord.samplers.map((sampler) => sampler.name),
      ).not.toContain("czm_brdfLut");
      expect(scene._sceneGISDeferred.lightDrawCount).toBe(lightDraws);
      expect(scene._sceneGISDeferred.drawCount).toBe(2);
      for (let index = 0; index < textures.length; ++index) {
        expect(sample(textures[index], p)).toEqualEpsilon(
          dedicatedSamples[index],
          0.0001,
        );
      }
      expect(pixel(p)).toEqual(dedicatedColor);

      ContextLimits._maximumDrawBuffers = 6;
      expect(render).toThrowDeveloperError(
        /Deferred lighting needs 10 simultaneous color outputs or split passes of 7 and 4/,
      );
      ContextLimits._maximumDrawBuffers = limit;
      render();
      expect(coatPrograms.main).toBe(dedicatedMain);
      expect(coatPrograms.auxiliary).toBe(dedicatedAuxiliary);
      expect(state.main).toBe(main);
      const stableFramebuffer = main.framebuffer;
      expect(main.snapshot).toBe(snapshot);
      const stableResolve = snapshot.framebuffer;
      const stableAuxiliary = main.auxiliaryFramebuffer;

      ao.uniforms.directionalOcclusion = true;
      render();
      expect(ao._sceneGISAmbientOcclusion.directionalReady).toBe(true);
      expect(main.framebuffer).toBe(stableFramebuffer);
      expect(main.ssil.getColorTexture(0)).toBe(source);
      expect(effect.ready).toBe(true);
      expect(output()[0]).toBeGreaterThan(0);

      const destroySource = source.destroy;
      const releaseSource = spyOn(source, "destroy").and.callFake(function () {
        expect(stableFramebuffer.isDestroyed()).toBe(true);
        expect(stableResolve.isDestroyed()).toBe(true);
        expect(stableAuxiliary.isDestroyed()).toBe(true);
        return destroySource.call(this);
      });
      scene.canvas.width = 144;
      render();
      expect(releaseSource).toHaveBeenCalledTimes(1);
      expect(snapshotColor.isDestroyed()).toBe(true);
      expect(state.main.ssil.getColorTexture(0)).not.toBe(source);
      expect(state.main.width).toBe(144);
      expect(gl.getError()).toBe(0);

      const resizedFramebuffer = state.main.framebuffer;
      const resizedAuxiliary = state.main.auxiliaryFramebuffer;
      const resizedResolve = state.main.snapshot.framebuffer;
      const resizedSource = state.main.ssil.getColorTexture(0);
      const destroyResizedSource = resizedSource.destroy;
      const releaseResizedSource = spyOn(resizedSource, "destroy").and.callFake(
        function () {
          expect(resizedFramebuffer.isDestroyed()).toBe(true);
          expect(resizedAuxiliary.isDestroyed()).toBe(true);
          expect(resizedResolve.isDestroyed()).toBe(true);
          return destroyResizedSource.call(this);
        },
      );
      inspector.destroy();
      scene.destroyForSpecs();
      scene = undefined;
      expect(releaseResizedSource).toHaveBeenCalledTimes(1);
      expect(effect.isDestroyed()).toBe(true);
    } finally {
      ContextLimits._maximumDrawBuffers = limit;
    }
  });
  it("keeps the actual SSIL-only programs through first-use probe variants and cache cleanup", async function () {
    setup();
    scene.world.show = false;
    if (
      Math.min(
        ContextLimits.maximumDrawBuffers,
        ContextLimits.maximumColorAttachments,
      ) < 8
    ) {
      return;
    }
    const { floor, box } = await models(true);
    ibl.imageBasedLightingFactor = new Cartesian2(1, 1);
    const ssr = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    scene.postProcessStages.ambientOcclusion.enabled = true;
    const probes = new SceneGISReflectionProbeCollection({
      scene,
      resolution: 32,
    });
    probes.show = false;
    probes.add(
      new SceneGISReflectionProbe({
        modelMatrix: Matrix4.multiplyByTranslation(
          transform,
          new Cartesian3(0, 0, 2),
          new Matrix4(),
        ),
        halfSize: new Cartesian3(24, 24, 16),
        maximumDistance: 60,
      }),
    );
    await pollToPromise(
      () => {
        render();
        return (
          scene.frameState._sceneGISPlanarLighting?.skyReflections?.texture &&
          floor._loader.texturesLoaded &&
          box._loader.texturesLoaded
        );
      },
      { timeout: 30000 },
    );
    const captured = probes.capture([floor, box]);
    render();
    await captured;
    spyOn(Color, "fromRandom").and.returnValue(new Color(0.8, 0.5, 0.3));
    scene.debugShowCommands = true;

    const context = scene.context;
    const gl = context._gl;
    const link = spyOn(gl, "linkProgram").and.callThrough();
    const nativeDraw = context.draw;
    let draws;
    spyOn(context, "draw").and.callFake(
      function (command, passState, override) {
        const before = link.calls.count();
        const result = nativeDraw.apply(this, arguments);
        if (!draws) {
          return result;
        }
        const mrt = ssr._state.main;
        const kind =
          command.framebuffer === mrt.framebuffer
            ? "main"
            : command.framebuffer === mrt.auxiliaryFramebuffer
              ? "auxiliary"
              : undefined;
        if (kind) {
          const program = override ?? command.shaderProgram;
          const material = program.fragmentShaderSource.defines.includes(
            "USE_CLEARCOAT",
          )
            ? "coat"
            : "base";
          draws[kind][material] = {
            program,
            links: link.calls.count() - before,
          };
        }
        return result;
      },
    );
    function lightingDraws() {
      link.calls.reset();
      draws = { main: {}, auxiliary: {} };
      render();
      const result = draws;
      draws = undefined;
      return result;
    }
    function ssilOutputs() {
      const manager = ssr._state.main.ssil;
      const { width, height } = manager.getColorTexture(0);
      const restore = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      manager.framebuffer.bindRead();
      try {
        return [0, 1].map((index) => {
          const pixels = new Float32Array(width * height * 4);
          gl.readBuffer(gl.COLOR_ATTACHMENT0 + index);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
          return pixels;
        });
      } finally {
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, restore);
      }
    }
    function probeSamplers(program) {
      return Object.keys(program._uniformsByName)
        .filter((name) => /^u_sceneGIS(?:Probe|Visibility)[01]$/.test(name))
        .sort();
    }

    expect(ssr._state.main.framebuffer.numberOfColorAttachments).toBe(8);
    expect(ssr._state.main.auxiliaryFramebuffer.numberOfColorAttachments).toBe(
      2,
    );
    const hidden = lightingDraws();
    const outputs = ssilOutputs();
    expect(
      outputs.every((pixels) => pixels.some((value) => value > 0)),
    ).toBeTrue();

    probes.occlusion = false;
    probes.show = true;
    const reflection = lightingDraws();
    expect(link).toHaveBeenCalledTimes(2);
    expect(ssilOutputs()).toEqual(outputs);
    probes.occlusion = true;
    const both = lightingDraws();
    expect(link).toHaveBeenCalledTimes(2);
    expect(ssilOutputs()).toEqual(outputs);

    for (const material of ["coat", "base"]) {
      const original = hidden.main[material].program;
      const reflected = reflection.main[material].program;
      const combined = both.main[material].program;
      expect(probeSamplers(original)).toEqual([]);
      expect(probeSamplers(reflected)).toEqual(["u_sceneGISProbe0"]);
      expect(probeSamplers(combined)).toEqual([
        "u_sceneGISProbe0",
        "u_sceneGISVisibility0",
      ]);
      expect(reflected).not.toBe(original);
      expect(combined).not.toBe(reflected);
      const diffuse = hidden.auxiliary[material].program;
      expect(probeSamplers(diffuse)).toEqual([]);
      expect(reflection.auxiliary[material]).toEqual({
        program: diffuse,
        links: 0,
      });
      expect(both.auxiliary[material]).toEqual({ program: diffuse, links: 0 });
    }

    context.shaderCache.destroyReleasedShaderPrograms();
    const inspector = new SceneGISTextureUnitInspector({ scene });
    inspector.start();
    const retained = lightingDraws();
    const report = inspector.stop();
    inspector.destroy();
    expect(link).not.toHaveBeenCalled();
    for (const material of ["coat", "base"]) {
      const diffuse = both.auxiliary[material].program;
      expect(reflection.main[material].program.isDestroyed()).toBe(true);
      expect(hidden.main[material].program.isDestroyed()).toBe(false);
      expect(retained.auxiliary[material].program).toBe(diffuse);
      expect(diffuse.isDestroyed()).toBe(false);
      expect(
        report.records.find((entry) => entry.programId === diffuse.id).role,
      ).toBe("auxiliary");
      const main = both.main[material].program;
      expect(
        report.records.find((entry) => entry.programId === main.id).role,
      ).toBe("main");
    }
    expect(ssilOutputs()).toEqual(outputs);
    expect(gl.getError()).toBe(0);

    const limit = ContextLimits._maximumDrawBuffers;
    try {
      ContextLimits._maximumDrawBuffers = 7;
      const originalSplit = lightingDraws();
      expect(
        ssr._state.main.auxiliaryFramebuffer.numberOfColorAttachments,
      ).toBe(4);
      for (const material of ["coat", "base"]) {
        const program = originalSplit.auxiliary[material].program;
        expect(probeSamplers(program)).toEqual([
          "u_sceneGISProbe0",
          "u_sceneGISVisibility0",
        ]);
      }
      expect(gl.getError()).toBe(0);
    } finally {
      ContextLimits._maximumDrawBuffers = limit;
    }

    scene.primitives.remove(floor);
    scene.primitives.remove(box);
    render();
    context.shaderCache.destroyReleasedShaderPrograms();
    for (const material of ["coat", "base"]) {
      expect(both.auxiliary[material].program.isDestroyed()).toBe(true);
      expect(both.main[material].program.isDestroyed()).toBe(true);
    }
  });
  it("keeps the active SSR targets when destroying a disabled SSIL borrower", async function () {
    setup();
    scene.world.show = false;
    await models(true);
    const ssr = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    scene.postProcessStages.ambientOcclusion.enabled = true;
    render();
    expect(effect._state.shared).toBe(ssr._state);
    const withIndirectLighting = ssr._state.main;
    const { weights, indirect, radiance, snapshot, ssil } =
      withIndirectLighting;
    const borrowed = withIndirectLighting.framebuffer;
    const auxiliary = withIndirectLighting.auxiliaryFramebuffer;
    const source = ssil.getColorTexture(0);
    const response = ssil.getColorTexture(1);
    const framebuffers = [
      weights.framebuffer,
      indirect.framebuffer,
      radiance.framebuffer,
    ];
    const textures = [
      weights.getColorTexture(0),
      weights.getColorTexture(1),
      weights.getColorTexture(2),
      weights.getColorTexture(3),
      indirect.getColorTexture(),
      radiance.getColorTexture(),
    ];
    const destroySource = source.destroy;
    const releaseSource = spyOn(source, "destroy").and.callFake(function () {
      expect(borrowed.isDestroyed()).toBe(true);
      if (auxiliary) {
        expect(auxiliary.isDestroyed()).toBe(true);
      }
      return destroySource.call(this);
    });

    effect.enabled = false;
    render();
    const main = ssr._state.main;
    expect(main).not.toBe(withIndirectLighting);
    expect(withIndirectLighting.ssil).toBeUndefined();
    expect(main.weights).toBe(weights);
    expect(main.indirect).toBe(indirect);
    expect(main.radiance).toBe(radiance);
    expect(main.snapshot).toBe(snapshot);
    expect(main.weights.framebuffer).toBe(framebuffers[0]);
    expect(main.indirect.framebuffer).toBe(framebuffers[1]);
    expect(main.radiance.framebuffer).toBe(framebuffers[2]);
    expect(main.framebuffer.getColorTexture(2)).toBe(textures[0]);
    expect(main.framebuffer.getColorTexture(3)).toBe(textures[1]);
    expect(main.framebuffer.getColorTexture(5)).toBe(textures[2]);
    expect(main.framebuffer.getColorTexture(6)).toBe(textures[3]);
    expect(main.framebuffer.getColorTexture(7)).toBe(textures[4]);
    expect(main.mask.framebuffer.getColorTexture(0)).toBe(textures[5]);
    expect(releaseSource).toHaveBeenCalledTimes(1);
    expect(response.isDestroyed()).toBe(true);
    expect(textures.every((texture) => !texture.isDestroyed())).toBeTrue();

    const renderer = scene._sceneGISDeferred;
    const geometry = renderer._framebuffer;
    const ssrDepth = ssr._state.depth.getColorTexture();
    const retainedDepth = effect._state.depth.getColorTexture();
    expect(retainedDepth).not.toBe(ssrDepth);
    expect(renderer._linearDepth).toBe(ssrDepth);
    effect.destroy();
    expect(retainedDepth.isDestroyed()).toBe(true);
    expect(ssrDepth.isDestroyed()).toBe(false);
    expect(renderer._linearDepth).toBe(ssrDepth);
    expect(renderer.ready).toBe(true);
    expect(renderer._framebuffer).toBe(geometry);
    expect(ssr._state.main).toBe(main);
    expect(textures.every((texture) => !texture.isDestroyed())).toBeTrue();

    render();
    expect(ssr.ready).toBeTrue();
    expect(ssr._state.main).toBe(main);
    expect(textures.every((texture) => !texture.isDestroyed())).toBeTrue();
    expect(scene.context._gl.getError()).toBe(0);
  });
  it("publishes standalone opaque radiance to water without replay", async function () {
    setup();
    scene.world.show = false;
    await models();
    const water = scene.primitives.add(
      new SceneGISWaterSurface({
        polygonHierarchy: new PolygonHierarchy([
          new Cartesian3(-3, -4, 0),
          new Cartesian3(3, -4, 0),
          new Cartesian3(3, 1, 0),
          new Cartesian3(-3, 1, 0),
        ]),
        modelMatrix: Matrix4.multiplyByTranslation(
          transform,
          new Cartesian3(0, 0, 0.1),
          new Matrix4(),
        ),
        waveAmplitude: 0,
        foamIntensity: 0,
      }),
    );
    await pollToPromise(() => {
      render();
      return water.ready && scene.frameState._sceneGISWater.ready;
    });
    const frame = scene.frameState._sceneGISWater;
    expect(frame.borrowed).toBe(true);
    expect(frame.raw).toBeUndefined();
    expect(frame.colorTexture).toBe(
      effect._state.main.radiance.getColorTexture(),
    );
    expect(frame.depthTexture).toBe(effect._state.depth.getColorTexture());
    expect(scene._sceneGISDeferred.drawCount).toBe(2);
    expect(effect._state.mainDraws).toBe(1);
  });
});
