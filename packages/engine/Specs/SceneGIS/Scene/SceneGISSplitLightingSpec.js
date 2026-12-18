import {
  BoxGeometry,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  JulianDate,
  Matrix4,
} from "@cesium/core";
import {
  Cesium3DTileset,
  Cesium3DTileStyle,
  ClassificationPrimitive,
  ClassificationType,
  ContextLimits,
  Model,
  Resource,
  SceneGISLightCollection,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneGISPointLight,
  SceneGISReflectionProbe,
  SceneGISReflectionProbeCollection,
  SceneGISScreenSpaceIndirectLighting,
  SceneGISScreenSpaceReflections,
  SceneGISShaderPreparation,
  SceneGISTextureUnitInspector,
  ShaderProgram,
  _SceneGISLightingMrt as LightingMrt,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

const assetUrl = "./Data/Models/glTF-2.0/BoxAnisotropy/glTF/BoxAnisotropy.gltf";

function translation(x, y, z) {
  return Matrix4.fromTranslation(new Cartesian3(x, y, z));
}

function addFeatures(gltf) {
  gltf.extensionsUsed.push("EXT_mesh_features", "EXT_structural_metadata");
  gltf.extensions = {
    EXT_structural_metadata: {
      schema: { classes: { surface: { properties: {} } } },
      propertyTables: [{ class: "surface", count: 1 }],
    },
  };
  gltf.meshes[0].primitives[0].extensions = {
    EXT_mesh_features: {
      featureIds: [{ featureCount: 1, constant: 0, propertyTable: 0 }],
    },
  };
}

function dataUri(mimeType, json) {
  return `data:${mimeType};base64,${btoa(JSON.stringify(json))}`;
}

async function addPoints(scene) {
  const url = new URL(assetUrl, window.location.href);
  const gltf = await Resource.fetchJson(url.href);
  for (const buffer of gltf.buffers) {
    buffer.uri = new URL(buffer.uri, url).href;
  }
  delete gltf.images;
  delete gltf.textures;
  delete gltf.extensionsRequired;
  gltf.extensionsUsed = [];
  const primitive = gltf.meshes[0].primitives[0];
  delete primitive.indices;
  primitive.mode = 0;
  gltf.materials = [
    { pbrMetallicRoughness: { metallicFactor: 0.1, roughnessFactor: 0.5 } },
  ];
  addFeatures(gltf);
  const tileset = scene.primitives.add(
    await Cesium3DTileset.fromUrl(
      dataUri("application/json", {
        asset: { version: "1.1" },
        geometricError: 200,
        root: {
          boundingVolume: { sphere: [0, 0, 0, 1] },
          geometricError: 0,
          refine: "ADD",
          content: { uri: dataUri("model/gltf+json", gltf) },
        },
      }),
      {
        modelMatrix: Matrix4.multiplyByUniformScale(
          translation(0, 1950, 1500),
          1250,
          new Matrix4(),
        ),
        pointCloudShading: {
          attenuation: true,
          eyeDomeLighting: true,
          maximumAttenuation: 6,
          baseResolution: 50,
        },
      },
    ),
  );
  tileset.style = new Cesium3DTileStyle({
    color: "color('red')",
    pointSize: 5,
  });
  return tileset;
}

function readAttachment(gl, framebuffer, attachment = 0) {
  const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer._framebuffer);
  const previousBuffer = gl.getParameter(gl.READ_BUFFER);
  gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
  const width = gl.drawingBufferWidth;
  const height = gl.drawingBufferHeight;
  const pixels = new Float32Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
  gl.readBuffer(previousBuffer);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
  return pixels;
}

describe("SceneGIS/Scene/SceneGISSplitLighting", function () {
  let scene;
  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
  });

  it("submits split EDL and clearcoat groups to borrowed attachments and keeps ordinary groups", async function () {
    scene = createScene({ canvas: createCanvas(192, 128), scene3DOnly: true });
    if (
      !scene.context.webgl2 ||
      Math.min(
        ContextLimits.maximumDrawBuffers,
        ContextLimits.maximumColorAttachments,
      ) < 8
    ) {
      return;
    }
    scene.highDynamicRange = true;
    scene._initializeWorld(
      new SceneGISPlanarWorld({
        coordinateSystem: new SceneGISPlanarCoordinateSystem({
          extent: new SceneGISPlanarExtent({
            minimumX: -100000,
            maximumX: 100000,
            minimumY: -100000,
            maximumY: 100000,
          }),
        }),
        maximumLevel: 0,
        enableLighting: true,
      }),
    );
    scene.camera.setView({
      destination: new Cartesian3(0, -13000, 2700),
      orientation: {
        direction: Cartesian3.normalize(
          new Cartesian3(0, 22000, -2200),
          new Cartesian3(),
        ),
        up: Cartesian3.UNIT_Z,
      },
    });
    const time = JulianDate.fromIso8601("2026-03-20T04:00:00Z");
    const render = () => scene.renderForSpecs(time);
    const ssr = new SceneGISScreenSpaceReflections({ scene, enabled: true });
    const ssil = new SceneGISScreenSpaceIndirectLighting({
      scene,
      enabled: true,
    });
    const ao = scene.postProcessStages.ambientOcclusion;
    ao.enabled = true;
    ao.uniforms.directionalOcclusion = true;
    const lights = new SceneGISLightCollection({ scene });
    lights.add(
      new SceneGISPointLight({
        position: new Cartesian3(-3000, 3000, 2000),
        range: 6000,
        intensity: 5000000,
      }),
    );
    const coat = scene.primitives.add(
      await Model.fromGltfAsync({
        url: assetUrl,
        modelMatrix: translation(-3200, 3000, 700),
        scale: 1400,
        gltfCallback(gltf) {
          gltf.extensionsUsed = [
            "KHR_materials_clearcoat",
            "KHR_materials_anisotropy",
          ];
          gltf.materials[0].extensions = {
            KHR_materials_clearcoat: {
              clearcoatFactor: 0.8,
              clearcoatRoughnessFactor: 0.3,
            },
            KHR_materials_anisotropy: { anisotropyStrength: 0.7 },
          };
          addFeatures(gltf);
        },
      }),
    );
    coat.style = new Cesium3DTileStyle({ color: "color('orange')" });
    const points = await addPoints(scene);
    const renderer = scene._sceneGISDeferred;
    await pollToPromise(
      () => {
        render();
        return (
          coat.ready &&
          coat._loader.texturesLoaded &&
          scene.frameState._sceneGISPlanarLighting?.skyReflections?.texture &&
          renderer.pointEDLDrawCount > 0 &&
          ssil.ready
        );
      },
      { timeout: 30000 },
    );

    const probes = new SceneGISReflectionProbeCollection({
      scene,
      resolution: 32,
    });
    for (const x of [-900, 900]) {
      probes.add(
        new SceneGISReflectionProbe({
          modelMatrix: translation(x, 1800, 1300),
          halfSize: new Cartesian3(5000, 5000, 5000),
          maximumDistance: 13000,
        }),
      );
    }
    const captured = probes.capture([coat]);
    render();
    await captured;
    const state = ssr._state;
    const first = state.main;
    expect(first.splitLighting).toBeUndefined();
    const draws = renderer.lightDrawCount;
    const classification = scene.primitives.add(
      new ClassificationPrimitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(3600, 3900, 3250),
          }),
          modelMatrix: translation(0, 1950, 1500),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              new Color(0, 0, 1, 0.5),
            ),
          },
        }),
        classificationType: ClassificationType.CESIUM_3D_TILE,
        asynchronous: false,
      }),
    );
    spyOn(Color, "fromRandom").and.returnValue(new Color(0.8, 0.5, 0.3));
    scene.debugShowCommands = true;
    const inspector = new SceneGISTextureUnitInspector({ scene });
    const gl = scene.context._gl;
    function examine() {
      inspector.start();
      render();
      const report = inspector.stop();
      expect(report.lastFailure).toBeNull();
      return report.records.filter(
        ({ role }) => role === "main" || role === "auxiliary",
      );
    }
    let resolvedColor;
    let mainCopies = 0;
    const nativeBlit = gl.blitFramebuffer;
    const blit = spyOn(gl, "blitFramebuffer").and.callFake(function (...args) {
      nativeBlit.apply(this, args);
      if (
        args[8] === gl.COLOR_BUFFER_BIT &&
        gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) ===
          first.framebuffer._framebuffer &&
        gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ===
          first.snapshot.framebuffer._framebuffer &&
        gl.getParameter(gl.READ_BUFFER) === gl.COLOR_ATTACHMENT0
      ) {
        ++mainCopies;
        const main = readAttachment(gl, first.framebuffer);
        const resolved = readAttachment(gl, first.snapshot.framebuffer);
        resolvedColor = {
          matches: main.every((value, index) => value === resolved[index]),
          visible: resolved.some(
            (value, index) => index % 4 !== 3 && value > 0,
          ),
        };
      }
    });
    const records = examine();
    blit.and.callThrough();
    expect(mainCopies).toBe(1);
    expect(resolvedColor).toEqual({ matches: true, visible: true });
    const color = first.snapshot.getColorTexture();
    expect(first.mask.uniformMap.u_color()).toBe(color);
    const split = first.splitLighting.framebuffer;
    const samplers = (record) => record.samplers.map(({ name }) => name);
    const pairs = records
      .map((record, index) => ({ record, index }))
      .filter(({ record }) =>
        samplers(record).includes("u_sceneGISSplitColor"),
      );
    expect(pairs.length).toBe(2);
    expect(renderer.colorCorrectionDrawCount).toBe(1);
    const bindings = pairs.map(({ record: main, index }) => {
      const diffuse = records[index - 1];
      expect(diffuse.role).toBe("auxiliary");
      expect(main.role).toBe("main");
      const kinds = (record) =>
        samplers(record).filter((name) =>
          /^u_sceneGIS(?:Probe|Visibility)[01]$/.test(name),
        );
      expect(kinds(diffuse)).toEqual([
        "u_sceneGISVisibility0",
        "u_sceneGISVisibility1",
      ]);
      expect(kinds(main)).toEqual(["u_sceneGISProbe0", "u_sceneGISProbe1"]);
      expect(main.drawCount).toBe(1);
      expect(diffuse.drawCount).toBe(1);
      expect(samplers(diffuse)).not.toContain("u_sceneGISSplitColor");
      const edl = samplers(main).includes("u_sceneGISPointDepth");
      return [edl, diffuse.usage.bindings, main.usage.bindings];
    });
    expect(bindings.some(([edl]) => edl)).toBe(true);
    expect(bindings.some(([edl]) => !edl)).toBe(true);
    for (const [, diffuse, specular] of bindings) {
      expect(diffuse).toBeLessThanOrEqual(16);
      expect(specular).toBeLessThanOrEqual(16);
    }
    expect(
      records.some(
        (record) =>
          record.role === "main" &&
          !samplers(record).includes("u_sceneGISSplitColor"),
      ),
    ).toBe(true);
    expect(renderer.lightDrawCount).toBe(draws);
    expect(state.main).toBe(first);
    expect(split.destroyAttachments).toBe(false);
    expect(split.numberOfColorAttachments).toBe(3);
    expect(split.getColorTexture(0)).toBe(color);
    expect(split.getColorTexture(1)).toBe(first.ssil.getColorTexture(0));
    expect(split.getColorTexture(2)).toBe(first.ssil.getColorTexture(1));
    expect(first.framebuffer.numberOfColorAttachments).toBe(8);
    expect(first.framebuffer.getColorTexture(0)).not.toBe(color);
    expect(first.snapshot.framebuffer.getColorTexture(0)).toBe(color);
    expect(first.snapshot.framebuffer.numberOfColorAttachments).toBe(1);
    for (const [framebuffer, index] of [
      [first.framebuffer, 1],
      [first.framebuffer, 4],
      [first.ssil.framebuffer, 0],
      [first.ssil.framebuffer, 1],
    ]) {
      const pixels = readAttachment(gl, framebuffer, index);
      expect(
        pixels.some((value, offset) => offset % 4 === 3 && value > 0),
      ).toBe(true);
      expect(pixels.every(Number.isFinite)).toBe(true);
    }
    const link = spyOn(gl, "linkProgram").and.callThrough();
    expect(examine().map(({ programId }) => programId)).toEqual(
      records.map(({ programId }) => programId),
    );
    expect(link).not.toHaveBeenCalled();
    expect(first.splitLighting.framebuffer).toBe(split);
    scene.debugShowCommands = false;
    scene.primitives.remove(classification);
    expect(
      examine().some((record) =>
        samplers(record).includes("u_sceneGISSplitColor"),
      ),
    ).toBe(false);
    expect(first.splitLighting.framebuffer).toBe(split);
    expect(renderer.lightDrawCount).toBe(draws);
    scene.debugShowCommands = true;
    const source = first.ssil.getColorTexture(0);
    const release = source.destroy;
    spyOn(source, "destroy").and.callFake(function () {
      expect(split.isDestroyed()).toBe(true);
      return release.call(this);
    });
    const releaseColor = color.destroy;
    spyOn(color, "destroy").and.callFake(function () {
      expect(split.isDestroyed()).toBe(true);
      return releaseColor.call(this);
    });
    scene.canvas.width = 200;
    render();
    expect(color.isDestroyed()).toBe(true);
    expect(source.isDestroyed()).toBe(true);
    const resized = state.main.splitLighting.framebuffer;
    expect(resized).not.toBe(split);

    const withSsil = state.main;
    ao.uniforms.directionalOcclusion = false;
    function splitRecords(records) {
      return records.filter((record) =>
        samplers(record).includes("u_sceneGISSplitColor"),
      );
    }
    expect(splitRecords(examine())).toEqual([]);
    expect(withSsil.splitLighting.framebuffer).toBe(resized);
    const radiance = withSsil.radiance.getColorTexture();
    const mipmaps = spyOn(radiance, "generateMipmap").and.callThrough();
    scene.primitives.add(
      new ClassificationPrimitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(100, 100, 100),
          }),
          modelMatrix: translation(3200, 1950, 1500),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              new Color(0, 0, 1, 0.5),
            ),
          },
        }),
        classificationType: ClassificationType.CESIUM_3D_TILE,
        asynchronous: false,
      }),
    );
    let scratchIndirect;
    blit.and.callFake(function (...args) {
      nativeBlit.apply(this, args);
      if (
        !scratchIndirect &&
        gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ===
          withSsil.snapshot.framebuffer._framebuffer &&
        gl.getParameter(gl.READ_BUFFER) === gl.COLOR_ATTACHMENT0
      ) {
        scratchIndirect = readAttachment(gl, withSsil.radiance.framebuffer);
      }
    });

    function verifyOrdinary(expectedDraws, attachments) {
      const records = examine();
      const selected = splitRecords(records);
      expect(selected.length).toBe(1);
      const specular = selected[0];
      expect(samplers(specular)).toContain("u_sceneGISPointDepth");
      expect(samplers(specular)).toContain("u_sceneGISSplitIndirect");
      expect(samplers(specular)).toContain("u_sceneGISProbe0");
      expect(samplers(specular)).not.toContain("u_sceneGISVisibility0");
      const diffuse = records[records.indexOf(specular) - 1];
      expect(diffuse.role).toBe("auxiliary");
      expect(samplers(diffuse)).toContain("u_sceneGISVisibility0");
      expect(samplers(diffuse)).not.toContain("u_sceneGISProbe0");
      expect(renderer.lightDrawCount).toBe(expectedDraws);
      const mrt = state.main;
      const borrowed = mrt.splitLighting.framebuffer;
      expect(borrowed.numberOfColorAttachments).toBe(attachments);
      expect(borrowed.getColorTexture(0)).toBe(mrt.snapshot.getColorTexture());
      expect(borrowed.getColorTexture(1)).toBe(mrt.radiance.getColorTexture());
      expect(mrt.indirect.getColorTexture()).toBe(
        mrt.framebuffer.getColorTexture(7),
      );
      return borrowed;
    }

    const ordinarySsil = verifyOrdinary(draws, 4);
    blit.and.callThrough();
    expect(state.main).toBe(withSsil);
    expect(resized.isDestroyed()).toBe(true);
    expect(ordinarySsil.getColorTexture(2)).toBe(
      withSsil.ssil.getColorTexture(0),
    );
    expect(ordinarySsil.getColorTexture(3)).toBe(
      withSsil.ssil.getColorTexture(1),
    );
    expect(mipmaps).toHaveBeenCalledTimes(1);
    const merged = readAttachment(gl, withSsil.indirect.framebuffer);
    const rewritten = readAttachment(gl, withSsil.radiance.framebuffer);
    const material = readAttachment(gl, renderer._raw.framebuffer, 2);
    const pointGroup = renderer._groups.find((group) => group.edl).id;
    let diffuseChannels = 0;
    let combinedChannels = 0;
    let rewrittenChannels = 0;
    for (let i = 0; i < material.length; i += 4) {
      if (material[i + 3] !== pointGroup) {
        continue;
      }
      for (let channel = i; channel < i + 3; ++channel) {
        if (scratchIndirect[channel] > 0) {
          ++diffuseChannels;
          expect(merged[channel]).toBeGreaterThanOrEqual(
            scratchIndirect[channel],
          );
        }
        combinedChannels += Number(merged[channel] > scratchIndirect[channel]);
        rewrittenChannels += Number(
          rewritten[channel] !== scratchIndirect[channel],
        );
      }
    }
    expect(diffuseChannels).toBeGreaterThan(0);
    expect(combinedChannels).toBeGreaterThan(0);
    expect(rewrittenChannels).toBeGreaterThan(0);

    const previousRadiance = withSsil.radiance;
    const previousSnapshot = withSsil.snapshot;
    ssil.enabled = false;
    const ordinarySingle = verifyOrdinary(draws / 2 + 1, 2);
    expect(ordinarySsil.isDestroyed()).toBe(true);
    const withoutSsil = state.main;
    expect(withoutSsil).not.toBe(withSsil);
    expect(withSsil.radiance).toBeUndefined();
    expect(withSsil.snapshot).toBeUndefined();
    expect(withoutSsil.radiance).toBe(previousRadiance);
    expect(withoutSsil.radiance.getColorTexture()).toBe(radiance);
    expect(withoutSsil.snapshot).toBe(previousSnapshot);
    expect(ordinarySingle.getColorTexture(1)).toBe(radiance);
    expect(withoutSsil.ssil).toBeUndefined();
    expect(withoutSsil.auxiliaryFramebuffer).toBeUndefined();
    const ordinaryProgram = splitRecords(examine())[0].programId;
    expect(withoutSsil.splitLighting.framebuffer).toBe(ordinarySingle);

    ao.uniforms.directionalOcclusion = true;
    const directional = splitRecords(examine());
    expect(directional.length).toBe(2);
    expect(
      directional.every(
        (record) =>
          !samplers(record).includes("u_sceneGISSplitIndirect") &&
          record.programId !== ordinaryProgram,
      ),
    ).toBe(true);
    expect(renderer.lightDrawCount).toBe(draws / 2 + 2);
    expect(state.main).toBe(withoutSsil);
    expect(ordinarySingle.isDestroyed()).toBe(true);
    const directionalSingle = withoutSsil.splitLighting.framebuffer;
    expect(directionalSingle.numberOfColorAttachments).toBe(1);

    ssil.enabled = true;
    expect(splitRecords(examine()).length).toBe(2);
    expect(renderer.lightDrawCount).toBe(draws);
    expect(directionalSingle.isDestroyed()).toBe(true);
    const restored = state.main.splitLighting.framebuffer;
    expect(restored.numberOfColorAttachments).toBe(3);

    if (gl.getExtension("KHR_parallel_shader_compile")) {
      const mrtCommand = spyOn(LightingMrt, "command").and.callThrough();
      function examineLightCommands(previous) {
        mrtCommand.calls.reset();
        const records = examine();
        const calls = mrtCommand.calls.allArgs();
        const inputs = calls.map(([, , command]) => [
          command,
          command.uniformMap,
        ]);
        expect(calls.length).toBe(renderer.lightDrawCount);
        calls.forEach(([, , command, pass, split], index) => {
          if (split && pass === split.diffuse) {
            expect(calls[index + 1][2]).toBe(command);
            expect(calls[index + 1][3]).toBe(split.specular);
          }
        });
        if (previous) {
          expect(inputs.length).toBe(previous.length);
          inputs.forEach(([command, uniforms], index) => {
            expect(command).toBe(previous[index][0]);
            expect(uniforms).toBe(previous[index][1]);
          });
        }
        return { records, inputs };
      }

      ao.uniforms.directionalOcclusion = false;
      const old = examineLightCommands();
      const oldRecords = old.records;
      const mrt = state.main;
      const oldSplit = mrt.splitLighting.framebuffer;
      const oldSnapshot = mrt.snapshot;
      const oldAuxiliary = mrt.auxiliaryFramebuffer;
      const oldPoint = [...mrt.pointColor._commands.values()][0].command
        .shaderProgram;
      const oldPixels = scene.context.readPixels({
        width: scene.drawingBufferWidth,
        height: scene.drawingBufferHeight,
      });
      const prepare = spyOn(
        ShaderProgram.prototype,
        "_prepare",
      ).and.callThrough();
      examine();
      expect(prepare).not.toHaveBeenCalled();
      const request = renderer.prepareLightingPrograms({ debugTint: false });
      expect(request.status).toBe("pending");
      await pollToPromise(
        () => {
          const { records: during } = examineLightCommands(old.inputs);
          expect(during.map(({ programId }) => programId)).toEqual(
            oldRecords.map(({ programId }) => programId),
          );
          expect(renderer.lightDrawCount).toBe(draws);
          expect(state.main).toBe(mrt);
          expect(mrt.splitLighting.framebuffer).toBe(oldSplit);
          expect(mrt.snapshot).toBe(oldSnapshot);
          expect(mrt.auxiliaryFramebuffer).toBe(oldAuxiliary);
          expect(
            [...mrt.pointColor._commands.values()][0].command.shaderProgram,
          ).toBe(oldPoint);
          return request.status !== "pending";
        },
        { timeout: 30000 },
      );
      expect(request.status).toBe("ready");
      expect(scene.debugShowCommands).toBe(true);
      const duringPixels = scene.context.readPixels({
        width: scene.drawingBufferWidth,
        height: scene.drawingBufferHeight,
      });
      expect(duringPixels.every((channel, i) => channel === oldPixels[i])).toBe(
        true,
      );

      function preparedPrograms() {
        return [...new Set(prepare.calls.all().map(({ object }) => object))];
      }
      function isPointCorrection(program) {
        return program.fragmentShaderSource.defines.includes(
          "SCENEGIS_POINT_COLOR_CORRECTION",
        );
      }
      function preparedPoint(programs) {
        return programs.find(isPointCorrection);
      }
      function expectPreparedOrder(records, programs) {
        const actual = new Set(records.map(({ programId }) => programId));
        const planned = programs.filter(
          (program) => !isPointCorrection(program),
        );
        expect([...actual]).toEqual(planned.map(({ id }) => id));
      }
      const programs = preparedPrograms();
      const point = preparedPoint(programs);
      const count = point._cachedShader.count;
      scene.context.shaderCache.destroyReleasedShaderPrograms();
      expect(point.isDestroyed()).toBe(false);
      scene.debugShowCommands = false;
      const { records: applied } = examineLightCommands();
      expect(splitRecords(applied)).toEqual([]);
      expect(
        applied.every(({ programId }) =>
          programs.some((program) => program.id === programId),
        ),
      ).toBe(true);
      expectPreparedOrder(applied, programs);
      expect(
        [...mrt.pointColor._commands.values()][0].command.shaderProgram,
      ).toBe(point);
      expect(point._cachedShader.count).toBe(count + 1);
      request.release();
      request.release();
      expect(point._cachedShader.count).toBe(count);
      expect(renderer._lightingPreparation).toBeUndefined();

      scene.canvas.width = 202;
      render();
      const single = state.main;
      expect(single.splitLighting).toBeUndefined();
      prepare.calls.reset();
      const reverse = renderer.prepareLightingPrograms({ debugTint: true });
      let unsplitInputs;
      await pollToPromise(
        () => {
          const { records, inputs } = examineLightCommands(unsplitInputs);
          unsplitInputs ??= inputs;
          expect(splitRecords(records)).toEqual([]);
          expect(single.splitLighting).toBeUndefined();
          return reverse.status !== "pending";
        },
        { timeout: 30000 },
      );
      expect(reverse.status).toBe("ready");
      const reversePrograms = preparedPrograms();
      const reversePoint = preparedPoint(reversePrograms);
      scene.debugShowCommands = true;
      const { records: reversed } = examineLightCommands();
      expect(splitRecords(reversed).length).toBe(1);
      expect(
        reversed.every(({ programId }) =>
          reversePrograms.some((program) => program.id === programId),
        ),
      ).toBe(true);
      expectPreparedOrder(reversed, reversePrograms);
      expect(
        [...single.pointColor._commands.values()][0].command.shaderProgram,
      ).toBe(reversePoint);
      reverse.release();
      expect(reversePoint._cachedShader.count).toBe(1);

      prepare.calls.reset();
      const cancelled = renderer.prepareLightingPrograms({ debugTint: false });
      render();
      const cancelledPoint = preparedPoint(preparedPrograms());
      expect(cancelledPoint._cachedShader.count).toBe(1);
      scene.canvas.width = 204;
      render();
      expect(cancelled.status).toBe("released");
      expect(cancelledPoint._cachedShader.count).toBe(0);

      const current = state.main;
      const correction = [...current.pointColor._commands.values()][0].command
        .shaderProgram;
      const referenceCount = correction._cachedShader.count;
      const occupied = current.splitLighting.framebuffer;
      const before = examine().map(({ programId }) => programId);
      const beforePixels = scene.context.readPixels({
        width: scene.drawingBufferWidth,
        height: scene.drawingBufferHeight,
      });
      prepare.calls.reset();
      const occlusionRequest = SceneGISShaderPreparation.prepare(scene, {
        reflectionProbes: { occlusion: false },
      });
      await pollToPromise(
        () => {
          const { records } = examineLightCommands();
          expect(records.map(({ programId }) => programId)).toEqual(before);
          expect(current.splitLighting.framebuffer).toBe(occupied);
          expect(probes.occlusion).toBe(true);
          return occlusionRequest.status !== "pending";
        },
        { timeout: 30000 },
      );
      await occlusionRequest.readyPromise;
      expect(occlusionRequest.status).toBe("ready");
      const waiting = scene.context.readPixels({
        width: scene.drawingBufferWidth,
        height: scene.drawingBufferHeight,
      });
      expect(waiting.every((channel, i) => channel === beforePixels[i])).toBe(
        true,
      );
      expect(correction._cachedShader.count).toBe(referenceCount + 1);
      const prepared = preparedPrograms();
      scene.context.shaderCache.destroyReleasedShaderPrograms();
      expect(prepared.every((program) => !program.isDestroyed())).toBe(true);

      const internalRequest = renderer._lightingPreparation;
      const complete = spyOn(
        internalRequest,
        "completeProbeFrame",
      ).and.callThrough();
      const pointCommand = [...current.pointColor._commands.values()][0]
        .command;
      const failure = new Error("Point color submission failed");
      const submitPoint = spyOn(pointCommand, "execute").and.callFake(() => {
        expect(renderer._lightingPreparation).toBe(internalRequest);
        expect(correction._cachedShader.count).toBe(referenceCount + 1);
        expect(pointCommand.uniformMap.u_occlusion()).toBe(
          ao._sceneGISAmbientOcclusion.filtered.getColorTexture(),
        );
        expect(pointCommand.uniformMap.u_ssil()).toBe(
          ssil._state.result.getColorTexture(),
        );
        throw failure;
      });
      probes.occlusion = false;
      link.calls.reset();
      expect(render).toThrow(failure);
      expect(submitPoint).toHaveBeenCalledTimes(1);
      expect(renderer.colorCorrectionDrawCount).toBe(0);
      expect([...current.pointColor._commands.values()][0].command).toBe(
        pointCommand,
      );
      expect(renderer._lightingPreparation).toBe(internalRequest);
      expect(correction._cachedShader.count).toBe(referenceCount + 1);
      expect(complete).not.toHaveBeenCalled();
      expect(current.pointColor.sources.length).toBe(0);
      expect(pointCommand.uniformMap.u_occlusion()).toBeUndefined();
      expect(pointCommand.uniformMap.u_ssil()).toBeUndefined();
      expect(pointCommand.uniformMap.u_directionalOcclusion()).toBeUndefined();
      expect(link).not.toHaveBeenCalled();

      submitPoint.and.callThrough();
      const { records: occlusionDraws } = examineLightCommands();
      expect(submitPoint).toHaveBeenCalledTimes(2);
      expect(renderer.colorCorrectionDrawCount).toBe(1);
      expect(complete).toHaveBeenCalledOnceWith(current, new Set([correction]));
      expect(splitRecords(occlusionDraws)).toEqual([]);
      expect(
        occlusionDraws
          .filter(({ programId }) => !before.includes(programId))
          .every(({ programId }) =>
            prepared.some((program) => program.id === programId),
          ),
      ).toBe(true);
      expect(state.main).toBe(current);
      expect(
        [...current.pointColor._commands.values()][0].command.shaderProgram,
      ).toBe(correction);
      expect(correction._cachedShader.count).toBe(referenceCount);
      expect(renderer._lightingPreparation).toBeUndefined();
      expect(link).not.toHaveBeenCalled();
      occlusionRequest.release();
    }

    // With neither SSIL nor styled-point correction, the split itself
    // requires the final colors to overwrite its intermediate result.
    ssil.enabled = false;
    ao.uniforms.directionalOcclusion = true;
    probes.occlusion = true;
    points.show = false;
    scene.debugShowCommands = false;
    const oldSnapshotColor = state.main.snapshot.getColorTexture();
    // Resize releases the retained snapshot and makes this a cold preparation.
    scene.canvas.width += 2;
    expect(splitRecords(examine())).toEqual([]);
    const cold = state.main;
    expect(oldSnapshotColor.isDestroyed()).toBe(true);
    expect(cold.snapshot).toBeUndefined();
    if (gl.getExtension("KHR_parallel_shader_compile")) {
      const candidate = renderer.prepareLightingPrograms({ debugTint: true });
      await pollToPromise(() => {
        expect(splitRecords(examine())).toEqual([]);
        expect(cold.snapshot).toBeUndefined();
        expect(cold.splitLighting).toBeUndefined();
        return candidate.status !== "pending";
      });
      expect(candidate.status).toBe("ready");
      candidate.release();
    }

    scene.debugShowCommands = true;
    mainCopies = 0;
    blit.and.callFake(function (...args) {
      const mrt = state.main;
      if (
        args[8] === gl.COLOR_BUFFER_BIT &&
        gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) ===
          mrt.framebuffer._framebuffer &&
        gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ===
          mrt.snapshot?.framebuffer._framebuffer &&
        gl.getParameter(gl.READ_BUFFER) === gl.COLOR_ATTACHMENT0
      ) {
        ++mainCopies;
      }
      return nativeBlit.apply(this, args);
    });
    const context = scene.context;
    const nativeDraw = context.draw;
    let splitDraws = 0;
    spyOn(context, "draw").and.callFake(function (command, ...args) {
      const target = cold.splitLighting?.framebuffer;
      if (target && command.framebuffer === target) {
        expect(target.getColorTexture(0)).toBe(cold.snapshot.getColorTexture());
        expect(mainCopies).toBe(0);
        ++splitDraws;
      }
      return nativeDraw.call(this, command, ...args);
    });
    expect(splitRecords(examine()).length).toBeGreaterThan(0);
    expect(state.main).toBe(cold);
    expect(splitDraws).toBeGreaterThan(0);
    expect(renderer.colorCorrectionDrawCount).toBe(0);
    expect(state.main.ssil).toBeUndefined();
    expect(mainCopies).toBe(1);
    const finalSplit = state.main.splitLighting.framebuffer;
    const retainedSnapshot = state.main.snapshot;
    probes.occlusion = false;
    mainCopies = 0;
    expect(splitRecords(examine())).toEqual([]);
    expect(state.main.splitLighting.framebuffer).toBe(finalSplit);
    expect(state.main.snapshot).toBe(retainedSnapshot);
    expect(state.main.mask.uniformMap.u_color()).toBe(
      state.main.framebuffer.getColorTexture(0),
    );
    expect(mainCopies).toBe(0);
    expect(gl.getError()).toBe(0);
    scene.destroyForSpecs();
    scene = undefined;
    expect(finalSplit.isDestroyed()).toBe(true);
    expect(inspector.isDestroyed()).toBe(true);
  }, 250000);
});
