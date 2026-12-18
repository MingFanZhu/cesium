import { Cartesian2, Cartesian3, JulianDate, Matrix4 } from "@cesium/core";
import {
  Model,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneGISReflectionProbe,
  SceneGISReflectionProbeCollection,
  SceneGISShaderPreparation,
  SceneGISTextureUnitInspector,
  ShaderProgram,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

const time = JulianDate.fromIso8601("2026-06-21T12:00:00Z");

function options(occlusion) {
  return { reflectionProbes: { occlusion } };
}

describe("SceneGIS/Scene/SceneGISShaderPreparation", function () {
  let scene;

  beforeEach(function () {
    scene = createScene({ canvas: createCanvas(80, 64), scene3DOnly: true });
  });

  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
  });

  function prepare(occlusion) {
    return SceneGISShaderPreparation.prepare(scene, options(occlusion));
  }

  function render() {
    scene.renderForSpecs(time);
  }

  it("validates the exact options and settles without creating an absent collection", async function () {
    const prepare = SceneGISShaderPreparation.prepare;
    expect(() => prepare({}, options(false))).toThrowDeveloperError();
    const liveScene = scene;
    for (const invalid of [
      undefined,
      {},
      { reflectionProbes: { occlusion: "false" } },
      { reflectionProbes: { occlusion: false, show: false } },
      { ...options(false), unexpected: true },
    ]) {
      expect(() => prepare(liveScene, invalid)).toThrowDeveloperError();
    }
    const ext = spyOn(scene.context._gl, "getExtension").and.callThrough();
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    const request = prepare(scene, options(false));
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.keys(request).sort()).toEqual([
      "error",
      "readyPromise",
      "release",
      "status",
    ]);
    expect(await request.readyPromise).toBeUndefined();
    expect(request.status).toBe("released");
    expect(request.error).toBeUndefined();
    request.release();
    request.release();
    expect(scene._sceneGISReflectionProbes).toBeUndefined();
    expect(requestRender).not.toHaveBeenCalled();
    expect(ext).not.toHaveBeenCalled();
  });

  it("prepares the nonrepresentative receiver when the target splits an ordinary HDR group", async function () {
    const context = scene.context;
    const gl = context._gl;
    if (
      !context.webgl2 ||
      !context.colorBufferHalfFloat ||
      !context.textureHalfFloatLinear ||
      !gl.getExtension("KHR_parallel_shader_compile")
    ) {
      pending("Local probes and KHR_parallel_shader_compile are required");
    }
    scene.highDynamicRange = true;
    scene._initializeWorld(
      new SceneGISPlanarWorld({
        coordinateSystem: new SceneGISPlanarCoordinateSystem({
          extent: new SceneGISPlanarExtent({
            minimumX: -10000,
            minimumY: -10000,
            maximumX: 10000,
            maximumY: 10000,
          }),
        }),
        maximumLevel: 0,
        enableLighting: true,
      }),
    );
    scene.camera.setView({
      destination: new Cartesian3(0, -25, 8),
      orientation: {
        direction: Cartesian3.normalize(
          new Cartesian3(0, 25, -5),
          new Cartesian3(),
        ),
        up: Cartesian3.UNIT_Z,
      },
    });
    async function addModel(x, enabled, specular = 0.0, asset = "Box") {
      const model = scene.primitives.add(
        await Model.fromGltfAsync({
          url: `./Data/Models/glTF-2.0/${asset}/glTF/${asset}.gltf`,
          incrementallyLoadTextures: false,
          modelMatrix: Matrix4.fromTranslation(new Cartesian3(x, 0, 3)),
          scale: 3,
          environmentMapOptions: { enabled },
        }),
      );
      model.imageBasedLighting.imageBasedLightingFactor = new Cartesian2(
        1.0,
        specular,
      );
      return model;
    }
    const source = await addModel(0, true, 1.0);
    const collection = new SceneGISReflectionProbeCollection({
      scene,
      resolution: 32,
    });
    collection.reflections = false;
    collection.occlusion = false;
    const probe = collection.add(
      new SceneGISReflectionProbe({
        modelMatrix: Matrix4.fromTranslation(new Cartesian3(1, -4, 4)),
        halfSize: new Cartesian3(32, 32, 32),
        maximumDistance: 60,
      }),
    );

    expect(prepare(true).status).toBe("released");
    await pollToPromise(
      () => {
        render();
        return (
          source.ready &&
          scene.frameState._sceneGISPlanarLighting?.skyReflections?.texture
        );
      },
      { timeout: 30000 },
    );
    const captured = collection.capture([source]);
    render();
    await captured;
    scene.primitives.remove(source);

    // Load the receiver pair after the physical environment is active so the
    // eligible receiver does not build a different procedural specular atlas.
    const noProbe = await addModel(-3, false);
    const receiver = await addModel(3, true);
    const clearcoat = await addModel(0, true, 0.0, "BoxClearcoat");
    await pollToPromise(
      () => {
        render();
        return noProbe.ready && receiver.ready && clearcoat.ready;
      },
      { timeout: 30000 },
    );
    render();

    const renderer = scene._sceneGISDeferred;
    function group(model) {
      for (const variant of renderer._modelGroups._variants.values()) {
        if (variant.models.has(model)) {
          return variant.models.get(model);
        }
      }
    }
    expect(group(receiver)).toBe(group(noProbe));
    expect(group(receiver).representative).toBe(noProbe);
    const maps = probe._maps;
    const inspector = new SceneGISTextureUnitInspector({ scene });
    const extension = gl.getExtension.bind(gl);
    const support = spyOn(gl, "getExtension").and.callFake((name) =>
      name === "KHR_parallel_shader_compile" ? null : extension(name),
    );
    const unsupported = prepare(true);
    expect(unsupported.status).toBe("unsupported");
    await unsupported.readyPromise;
    expect(renderer._lightingPreparation).toBeUndefined();
    support.and.callThrough();

    function inspect() {
      inspector.start();
      render();
      const report = inspector.stop();
      expect(report.lastFailure).toBeNull();
      return report.records.filter((entry) => entry.role === "main");
    }
    const baseline = inspect();
    const pixels = context.readPixels({ width: 80, height: 64 });
    const nativePrepare = ShaderProgram.prototype._prepare;
    const advance = spyOn(
      ShaderProgram.prototype,
      "_prepare",
    ).and.callThrough();
    const link = spyOn(gl, "linkProgram").and.callThrough();
    scene.requestRenderMode = true;
    scene.requestRender();
    render();
    expect(advance).not.toHaveBeenCalled();
    const target = options(true);
    const request = SceneGISShaderPreparation.prepare(scene, target);
    target.reflectionProbes.occlusion = false;
    expect(request.status).toBe("pending");
    expect(() =>
      SceneGISShaderPreparation.prepare(scene, { reflectionProbes: {} }),
    ).toThrowDeveloperError();
    expect(prepare(true)).toBe(request);
    expect(scene._renderRequested).toBe(true);
    await pollToPromise(
      () => {
        const current = inspect();
        expect(current.map((entry) => entry.programId)).toEqual(
          baseline.map((entry) => entry.programId),
        );
        return request.status !== "pending";
      },
      { timeout: 20000 },
    );
    await request.readyPromise;
    expect(request.status).toBe("ready");
    expect(collection.occlusion).toBe(false);
    expect(probe._maps).toBe(maps);
    expect(group(receiver)).toBe(group(noProbe));
    expect(context.readPixels({ width: 80, height: 64 })).toEqual(pixels);
    expect(scene._renderRequested).toBe(false);

    const programs = [
      ...new Set(advance.calls.all().map((call) => call.object)),
    ];
    const targetPrograms = programs.filter((program) =>
      program.fragmentShaderSource.defines.includes(
        "SCENEGIS_PROBE_VISIBILITY",
      ),
    );
    expect(targetPrograms.length).toBe(2);
    const counts = targetPrograms.map((program) => program._cachedShader.count);
    expect(counts).toEqual([1, 1]);
    const receiverGroup = group(receiver);
    const clearcoatGroup = group(clearcoat);
    expect(receiverGroup.id).toBeLessThan(clearcoatGroup.id);

    link.calls.reset();
    scene.primitives.lowerToBottom(clearcoat);
    scene.requestRender();
    const reordered = inspect();
    expect(group(receiver)).toBe(receiverGroup);
    expect(group(clearcoat)).toBe(clearcoatGroup);
    expect(clearcoatGroup.id).toBeLessThan(receiverGroup.id);
    expect(reordered.map((entry) => entry.programId).sort()).toEqual(
      baseline.map((entry) => entry.programId).sort(),
    );
    expect(request.status).toBe("ready");
    expect(collection.occlusion).toBe(false);
    expect(link).not.toHaveBeenCalled();
    expect(
      targetPrograms.map((program) => program._cachedShader.count),
    ).toEqual(counts);

    context.shaderCache.destroyReleasedShaderPrograms();
    for (const program of targetPrograms) {
      expect(program.isDestroyed()).toBe(false);
    }
    collection.occlusion = true;
    scene.postRender.raiseEvent(scene, time);
    expect(
      targetPrograms.map((program) => program._cachedShader.count),
    ).toEqual(counts);

    link.calls.reset();
    const applied = inspect();
    expect(group(receiver)).not.toBe(group(noProbe));
    for (const program of targetPrograms) {
      const record = applied.find((entry) => entry.programId === program.id);
      expect(record).toBeDefined();
      expect(
        record?.samplers.some(
          (sampler) => sampler.name === "u_sceneGISVisibility0",
        ),
      ).toBe(true);
      expect(program._cachedShader.count).toBe(1);
    }
    expect(renderer._lightingPreparation).toBeUndefined();
    expect(request.status).toBe("ready");
    expect(link).not.toHaveBeenCalled();

    const targetProgram = group(receiver).probeVariant.program;
    const clearcoatProgram = group(clearcoat).probeVariant.program;
    expect(targetPrograms.includes(targetProgram)).toBe(true);
    expect(targetPrograms.includes(clearcoatProgram)).toBe(true);
    scene.primitives.raiseToTop(clearcoat);
    const current = prepare(true);
    expect(current.status).toBe("pending");
    advance.calls.reset();
    inspect();
    await current.readyPromise;
    expect(current.status).toBe("ready");
    expect(advance).not.toHaveBeenCalled();
    expect(renderer._lightingPreparation).toBeUndefined();

    const back = prepare(false);
    await pollToPromise(() => {
      render();
      return back.status !== "pending";
    });
    await back.readyPromise;
    expect(back.status).toBe("ready");
    collection.occlusion = false;
    link.calls.reset();
    expect(inspect().map((entry) => entry.programId)).toEqual(
      baseline.map((entry) => entry.programId),
    );
    expect(group(receiver)).toBe(group(noProbe));
    expect(link).not.toHaveBeenCalled();
    expect(probe._maps).toBe(maps);
    expect(gl.getError()).toBe(gl.NO_ERROR);

    const invalidated = prepare(true);
    render();
    expect(targetProgram._cachedShader.count).toBe(1);
    receiver.show = false;
    scene.requestRender();
    render();
    await invalidated.readyPromise;
    expect(invalidated.status).toBe("released");
    expect(targetProgram._cachedShader.count).toBe(0);
    expect(clearcoatProgram._cachedShader.count).toBe(0);
    receiver.show = true;

    const cancelled = prepare(true);
    render();
    const replacement = prepare(false);
    await cancelled.readyPromise;
    expect(cancelled.status).toBe("released");
    cancelled.release();
    expect(prepare(false)).toBe(replacement);
    replacement.release();
    await replacement.readyPromise;
    expect(replacement.status).toBe("released");

    const original = new Error("Candidate preparation failed");
    advance.and.callFake(function () {
      if (
        this.fragmentShaderSource.defines.includes("SCENEGIS_PROBE_VISIBILITY")
      ) {
        throw original;
      }
      return nativePrepare.call(this);
    });
    const failed = prepare(true);
    const failure = expectAsync(failed.readyPromise).toBeRejectedWith(original);
    render();
    await failure;
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe(original);
    expect(renderer._lightingPreparation).toBeUndefined();
    expect(collection.occlusion).toBe(false);
    advance.and.callThrough();

    const destroyed = prepare(true);
    collection.destroy();
    await destroyed.readyPromise;
    expect(destroyed.status).toBe("released");
    inspector.destroy();
  }, 75000);
});
