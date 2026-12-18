import {
  BoundingRectangle,
  Cartesian3,
  Color,
  Matrix4,
  OrthographicFrustum,
  PerspectiveOffCenterFrustum,
  PixelDatatype,
} from "@cesium/core";
import {
  _SceneGISLocalLights as LocalLights,
  Camera,
  ContextLimits,
  FramebufferManager,
  RenderState,
  SceneGISLightCollection,
  SceneGISPointLight,
  SceneGISRectAreaLight,
  SceneGISSpotLight,
  SceneGISStripLight,
} from "../../../index.js";
import localLightsShader from "../../../Source/Shaders/SceneGIS/Rendering/SceneGISLocalLights.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";

describe("SceneGIS/Scene/SceneGISLightTiles", function () {
  let scene, lights, target, command;
  const width = 128;
  const height = 96;
  let depth = 12;

  beforeEach(function () {
    scene = createScene({
      canvas: createCanvas(width, height),
      scene3DOnly: true,
    });
    scene.camera.setView({
      destination: new Cartesian3(20000000, -30000000, 100),
      orientation: {
        direction: new Cartesian3(0, 0, -1),
        up: new Cartesian3(0, 1, 0),
      },
    });
    scene.camera.frustum = new OrthographicFrustum({
      width: 32,
      aspectRatio: width / height,
      near: 1,
      far: 100,
    });
    lights = new SceneGISLightCollection({ scene });
    target = new FramebufferManager({ pixelDatatype: PixelDatatype.FLOAT });
    target.update(scene.context, width, height);
    depth = 12;
    scene.renderForSpecs();
  });
  afterEach(function () {
    command?.shaderProgram.destroy();
    target?.destroy();
    scene?.destroyForSpecs();
    scene = lights = target = command = undefined;
  });
  function world(position) {
    return Matrix4.multiplyByPoint(
      scene.camera.inverseViewMatrix,
      position,
      new Cartesian3(),
    );
  }
  function add(position, range, spot = false) {
    const options = {
      position: world(position),
      range,
      radius: 0.2,
      intensity: 0.2,
      color: new Color(0.3, 0.6, 1),
    };
    if (spot) {
      options.direction = Matrix4.multiplyByPointAsVector(
        scene.camera.inverseViewMatrix,
        new Cartesian3(0.2, 0, -1),
        new Cartesian3(),
      );
      options.innerConeAngle = 0.2;
      options.outerConeAngle = 0.8;
    }
    return lights.add(
      spot ? new SceneGISSpotLight(options) : new SceneGISPointLight(options),
    );
  }
  function prepare() {
    LocalLights.prepare(scene);
    scene.context.uniformState.updateCamera(scene.camera);
  }
  function read(tiled) {
    lights._tiled = tiled;
    if (!command) {
      command = scene.context.createViewportQuadCommand(
        `${localLightsShader}
        uniform float u_depth;
        uniform mat4 u_inverse;
        void main() {
          vec2 ndc = gl_FragCoord.xy / vec2(${width}.0, ${height}.0) * 2.0 - 1.0;
          vec4 a = u_inverse * vec4(ndc, -1.0, 1.0);
          vec4 b = u_inverse * vec4(ndc, 1.0, 1.0);
          vec3 origin = a.xyz / a.w;
          vec3 ray = b.xyz / b.w - origin;
          vec3 position = origin + ray * ((-u_depth - origin.z) / ray.z);
          out_FragColor = vec4(sceneGISLocalLambert(position, vec3(0,0,1), vec3(0.5)), 1);
        }`,
        {
          framebuffer: target.framebuffer,
          renderState: RenderState.fromCache({
            viewport: new BoundingRectangle(0, 0, width, height),
          }),
          uniformMap: {
            ...lights._state.uniforms,
            u_depth: () => depth,
            u_inverse: () =>
              Matrix4.inverse(
                scene.camera.frustum.projectionMatrix,
                new Matrix4(),
              ),
          },
        },
      );
    }
    command.execute(scene.context);
    return scene.context.readPixels({
      framebuffer: target.framebuffer,
      width,
      height,
    });
  }
  function equivalent() {
    prepare();
    const reference = read(false);
    const actual = read(true);
    let maximum = 0;
    let energy = 0;
    for (let i = 0; i < actual.length; i++) {
      if (i % 4 === 3) {
        continue;
      }
      maximum = Math.max(maximum, Math.abs(actual[i] - reference[i]));
      energy += reference[i];
    }
    expect(energy).toBeGreaterThan(0.01);
    expect(maximum).toBeLessThan(0.000001);
  }

  it("reuses the main light table until a camera, target or validated input changes", function () {
    const point = add(new Cartesian3(0, 0, -8), 4);
    const spot = add(new Cartesian3(0, 0, -8), 4, true);
    prepare();
    const { selection, tiles } = lights._state;
    const select = spyOn(selection, "begin").and.callThrough();
    scene.frameState._sceneGISLocalLightTextureCount = 0;
    prepare();
    expect(select).not.toHaveBeenCalled();
    expect(scene.frameState._sceneGISLocalLightTextureCount).toBe(1);

    // A later invalid edit must not hide an earlier change on the next frame.
    point.color.red = 2;
    const direction = spot.direction;
    spot.direction = Cartesian3.ZERO;
    expect(prepare).toThrowDeveloperError();
    spot.direction = direction;
    prepare();
    expect(tiles.parameters[4]).toEqualEpsilon(2 * point.intensity, 1e-6);
    expect(select).toHaveBeenCalledTimes(1);

    scene.camera.position.x += 1;
    prepare();
    const mainX = tiles.parameters[0];
    const probe = Camera.clone(scene.camera);
    probe.position.x += 3;
    LocalLights.prepare(scene, probe, 64, 48);
    expect(tiles.parameters[0]).not.toBe(mainX);
    prepare();
    expect(tiles.parameters[0]).toBe(mainX);
    prepare();
    expect(select).toHaveBeenCalledTimes(4);
  });

  it("keeps indexed and drawn order through removals, appends and re-registration", function () {
    const position = new Cartesian3(0, 0, -8);
    const original = Array.from({ length: 80 }, () => add(position, 3));
    prepare();
    const first = lights.get(0);
    for (let i = 0; i < original.length; i += 2) {
      expect(lights.remove(original[i])).toBeTrue();
      expect(lights.contains(original[i])).toBeFalse();
    }
    expect(lights.length).toBe(40);
    expect(lights.remove(first)).toBeFalse();
    expect(lights.get(0)).toBe(original[1]);
    lights.add(first);
    lights.add(first);
    const last = add(position, 3, true);
    const expected = original.filter((_v, i) => i % 2 === 1);
    expected.push(first, last);
    expect(lights.length).toBe(expected.length);
    for (let i = 0; i < expected.length; i++) {
      expect(lights.get(i)).toBe(expected[i]);
    }
    prepare();
    const entries = lights._state.selection.entries;
    expect(entries.length).toBe(expected.length);
    for (let i = 0; i < entries.length; i++) {
      expect(entries[i].source).toBe(expected[i]);
    }
    lights.removeAll();
    lights.add(last);
    prepare();
    expect(lights.length).toBe(1);
    expect(entries[0].source).toBe(last);
  });

  it("culls offscreen groups without losing markers or lights reaching in from outside", function () {
    const outside = new Cartesian3(70, 0, -8);
    const light = add(outside, 2);
    light.emitterPixelSize = 4;
    for (let i = 1; i < 64; ++i) {
      add(outside, 2);
    }
    const selection = lights._state.selection;
    const consider = spyOn(selection, "consider").and.callThrough();
    prepare();
    expect(consider).not.toHaveBeenCalled();
    expect(lights.activeLightCount).toBe(0);
    expect(lights._pointEmitters.has(light)).toBeTrue();
    // The source stays outside the view. An in-place edit brings its sphere across the edge.
    Cartesian3.clone(world(new Cartesian3(17, 0, -8)), light.position);
    prepare();
    expect(lights.activeLightCount).toBe(1);
    expect(selection.entries[0].source).toBe(light);
    light.range = 0.1;
    prepare();
    expect(lights.activeLightCount).toBe(0);
    expect(lights.remove(light)).toBeTrue();
    expect(lights._pointBatch).toBeUndefined();
  });

  it("skips distant blocks while retaining their emitters and tracking lights that move into range", function () {
    lights.maximumLightingDistance = 15;
    const far = add(new Cartesian3(0, 0, -60), 2);
    for (let i = 1; i < 64; ++i) {
      add(new Cartesian3(0, 0, -60), 2).emitterPixelSize = 0;
    }
    const near = add(new Cartesian3(0, 0, -8), 4);
    const consider = spyOn(
      lights._state.selection,
      "consider",
    ).and.callThrough();
    prepare();
    expect(consider).toHaveBeenCalledTimes(1);
    expect(lights._state.selection.entries[0].source).toBe(near);
    expect(lights._pointEmitters.has(far)).toBe(true);

    Cartesian3.clone(near.position, far.position);
    prepare();
    expect(lights.activeLightCount).toBe(2);
    expect(lights._pointEmitters.has(far)).toBe(false);
    lights.removeAll();
    const strip = lights.add(
      new SceneGISStripLight({
        positions: [
          world(new Cartesian3(0, 0, -8)),
          world(new Cartesian3(240, 0, -8)),
        ],
        normals: [Cartesian3.UNIT_Z, Cartesian3.UNIT_Z],
        range: 3,
        showEmitter: false,
      }),
    );
    prepare();
    expect(lights.activeLightCount).toBe(1);
    expect(lights._state.selection.entries[0].source).toBe(strip);
  });

  it("uploads only changed light rows and rebuilds coverage only for spatial edits", function () {
    const light = add(new Cartesian3(0, 0, -8), 4);
    const panel = lights.add(
      new SceneGISRectAreaLight({
        position: world(new Cartesian3(0, 0, -6)),
        direction: new Cartesian3(0, 0, -1),
        up: Cartesian3.UNIT_Y,
        width: 2,
        height: 2,
        range: 6,
      }),
    );
    prepare();
    const tiles = lights._state.tiles;
    const upload = spyOn(tiles.texture, "copyFrom").and.callThrough();
    const grid = spyOn(tiles, "_updateGrid").and.callThrough();
    prepare();
    expect(upload).not.toHaveBeenCalled();
    light.color.green *= 0.5;
    prepare();
    expect(
      upload.calls
        .allArgs()
        .map(([data]) => [data.yOffset, data.source.height]),
    ).toEqual([[0, 1]]);
    upload.calls.reset();
    panel.width *= 2;
    prepare();
    expect(
      upload.calls
        .allArgs()
        .map(([data]) => [data.yOffset, data.source.height]),
    ).toEqual([[4, 1]]);
    expect(grid).not.toHaveBeenCalled();
    light.position.x += 1;
    prepare();
    expect(grid).not.toHaveBeenCalled();
    light.position.x += 9;
    prepare();
    scene.camera.frustum.width *= 2;
    prepare();
    expect(grid).toHaveBeenCalledTimes(2);
  });

  it("preserves all 256 sources and spot cones while culling outside each tile", function () {
    for (let i = 0; i < 256; i++) {
      add(
        new Cartesian3(
          (i % 16) * 2 - 15,
          Math.floor(i / 16) * 1.5 - 11.25,
          -10,
        ),
        3,
        i % 3 === 0,
      );
    }
    equivalent();
    const tiles = lights._state.tiles;
    expect(lights._state.count).toBe(256);
    expect(tiles.maximumTileCount).toBeLessThanOrEqual(80);
    expect(tiles.referenceCount).toBeLessThan(
      256 * tiles.grid.x * tiles.grid.y,
    );
    scene.camera.position.x += 0.3;
    equivalent();
  });

  it("keeps near-plane intersections and camera-inside ranges in an asymmetric perspective", function () {
    scene.camera.frustum = new PerspectiveOffCenterFrustum({
      left: -0.8,
      right: 1.2,
      bottom: -0.7,
      top: 0.8,
      near: 1,
      far: 100,
    });
    add(new Cartesian3(0, 0, 0.5), 18);
    add(new Cartesian3(1, 1, -1), 4, true);
    add(new Cartesian3(-2, 0, -3), 6);
    add(new Cartesian3(0, 0, 4), 1);
    depth = 2;
    equivalent();
    depth = 12;
    equivalent();
  });

  it("preserves mixed rectangular candidates, finite ranges and rotated wide panels", function () {
    for (let i = 0; i < 40; ++i) {
      add(new Cartesian3(i - 20, 0, -5), 7, i % 2 === 0);
      lights.add(
        new SceneGISRectAreaLight({
          position: world(new Cartesian3(i - 20, 2, -8)),
          direction: Matrix4.multiplyByPointAsVector(
            scene.camera.inverseViewMatrix,
            new Cartesian3(0.2, 0, -1),
            new Cartesian3(),
          ),
          up: Matrix4.multiplyByPointAsVector(
            scene.camera.inverseViewMatrix,
            new Cartesian3(1, 1, 0),
            new Cartesian3(),
          ),
          width: 8,
          height: 0.5,
          range: 6,
          intensity: 0.1,
        }),
      );
    }
    equivalent();
    expect(lights._state.tiles.headerRow).toBe(38);
    expect(lights._state.tiles.maximumTileCount).toBeLessThan(80);
  });

  it("lights both ends of a long facade strip using one segment", function () {
    const normal = Matrix4.multiplyByPointAsVector(
      scene.camera.inverseViewMatrix,
      Cartesian3.UNIT_Z,
      new Cartesian3(),
    );
    const positions = [-14, -7, 0, 7, 14].map((x) =>
      world(new Cartesian3(x, 0, -10)),
    );
    lights.add(
      new SceneGISStripLight({
        positions,
        normals: positions.map(() => normal),
        width: 0.5,
        range: 3,
        intensity: 20,
      }),
    );
    equivalent();
    const pixels = read(true);
    const at = (x, y) => pixels[(y * width + x) * 4];
    expect(at(12, 48)).toBeGreaterThan(0.05);
    expect(at(116, 48)).toBeGreaterThan(0.05);
    expect(at(64, 64)).toBe(0);
    expect(lights._state.count).toBe(1);
  });

  it("admits visible influence before spending slots and applies stable overflow priority", function () {
    for (let i = 0; i < 1024; ++i) {
      add(new Cartesian3(300 + i, 0, -8), 4);
    }
    const edge = add(new Cartesian3(18, 0, -8), 6);
    const first = add(new Cartesian3(0, 0, -8), 8);
    const strong = add(new Cartesian3(0, 0, -8), 8);
    lights.maximumLightsPerView = 2;
    strong.intensity = 2;
    prepare();
    const selected = () => lights._state.selection.entries.map((e) => e.source);
    expect(lights.length).toBe(1027);
    expect(selected()).toEqual([first, strong]);
    expect(lights.activeLightCount).toBe(2);
    lights.maximumLightsPerView = 3;
    prepare();
    expect(selected()).toEqual([edge, first, strong]);
    lights.maximumLightsPerView = 1;
    first.intensity = 2;
    prepare();
    expect(selected()).toEqual([first]);
    strong.intensity = 2.05;
    prepare();
    expect(selected()).toEqual([first]);
    strong.intensity = 3;
    prepare();
    expect(selected()).toEqual([strong]);
  });

  it("fades small projected lighting and uses the capture target pixel size independently", function () {
    const light = add(new Cartesian3(0, 0, -8), 1.5);
    lights.minimumLightSize = 8;
    prepare();
    // Three metres span twelve pixels in this orthographic view.
    expect(lights._state.tiles.parameters[4]).toEqualEpsilon(
      light.color.red * light.intensity * 0.5,
      1e-6,
    );
    const capture = Camera.clone(scene.camera);
    LocalLights.prepare(scene, capture, 32, 24);
    expect(lights._state.count).toBe(0);
    expect(lights.activeLightCount).toBe(1);
    expect(scene.frameState._sceneGISLocalLightTextureCount).toBe(0);
    prepare();
    expect(lights.activeLightCount).toBe(1);
    lights.minimumLightSize = 0;
    lights.maximumLightingDistance = 6;
    prepare();
    expect(lights.activeLightCount).toBe(0);
    lights.maximumLightingDistance = 6.8;
    prepare();
    const scaled =
      lights._state.tiles.parameters[4] / (light.color.red * light.intensity);
    expect(scaled).toBeGreaterThan(0);
    expect(scaled).toBeLessThan(1);
  });

  it("preserves ordered tile lists across row ends, full tiles and grid reuse", function () {
    const left = add(new Cartesian3(-8, 0, -8), 10);
    const right = add(new Cartesian3(8, 0, -8), 10);
    const top = add(new Cartesian3(0, 8, -8), 10);
    function checkGrid() {
      prepare();
      const { tiles, selection } = lights._state;
      const { entries } = selection;
      const { x: columns, y: rows } = tiles.grid;
      let references = 0;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const expected = [];
          for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (x >= e.left && x <= e.right && y >= e.bottom && y <= e.top) {
              expected.push(i);
            }
          }
          references += expected.length;
          const h = 4 * (y * columns + x);
          const start = tiles._headers[h];
          expect(tiles._headers[h + 1]).toBe(expected.length);
          if (expected.length === entries.length) {
            expect(start).toBe(0);
          } else if (expected.length > 0) {
            expect(
              Array.from(
                tiles._indices.subarray(start, start + expected.length),
              ),
            ).toEqual(expected);
          }
        }
      }
      expect(tiles.referenceCount).toBe(references);
    }
    checkGrid();
    expect(lights._state.tiles.maximumTileCount).toBe(3);
    left.range = right.range = top.range = 1;
    checkGrid();
    expect(lights._state.tiles.maximumTileCount).toBe(1);
    left.range = right.range = top.range = 80;
    checkGrid();
    expect(lights._state.tiles.referenceCount).toBe(3 * 12);
  });

  it("uses a full view list for tiles whose indices would exceed the device height", function () {
    lights.maximumLightsPerView = 512;
    for (let i = 0; i < 512; ++i) {
      add(new Cartesian3(i % 2 ? -12 : 12, 0, -8), 12);
    }
    const limit = ContextLimits._maximumTextureSize;
    try {
      // The viewport is independent of the small pixel-readback framebuffer.
      ContextLimits._maximumTextureSize = 256;
      LocalLights.prepare(scene, scene.camera, 1152, 1152);
      const tiles = lights._state.tiles;
      expect(tiles.texture.height).toBeLessThanOrEqual(256);
      expect(tiles._headers[(36 * 34 + 34) * 4 + 1]).toBe(512);
      const reference = read(false);
      const tiled = read(true);
      expect(tiled).toEqual(reference);
    } finally {
      ContextLimits._maximumTextureSize = limit;
    }
  });

  it("packs four pages into one sampler when more than ten thousand lights overlap", function () {
    lights.maximumLightsPerView = 1024;
    lights.fallbackEmitterPixelSize = 0;
    const position = new Cartesian3(0, 0, -8);
    for (let index = 0; index < 13320; ++index) {
      add(position, 80);
    }
    prepare();
    expect(lights.length).toBe(13320);
    expect(lights._state.selection.candidates).toBe(13320);
    expect(lights.activeLightCount).toBe(1024);
    expect(lights._state.tiles.maximumTileCount).toBe(1024);
    expect(lights._state.tiles.capacity).toBe(1024);
    expect(scene.frameState._sceneGISLocalLightTextureCount).toBe(1);
    equivalent();
  });

  it("does not truncate 256 overlapping lights or alter their accumulation order", function () {
    for (let i = 0; i < 256; i++) {
      add(new Cartesian3((i % 16) * 0.01, 0, -3), 80, i % 2 === 0);
    }
    equivalent();
    expect(lights._state.tiles.maximumTileCount).toBe(256);
    expect(lights._state.tiles.referenceCount).toBe(256 * 12);
  });

  it("reuses tables, replaces the grid on resize and releases empty or detached collections", function () {
    const light = add(new Cartesian3(0, 0, -8), 4);
    prepare();
    const tiles = lights._state.tiles;
    const table = tiles.texture;
    light.position.x += 0.01;
    prepare();
    expect(tiles.texture).toBe(table);
    scene.canvas.width = 256;
    prepare();
    expect(tiles.grid.x).toBe(8);
    expect(tiles.texture).toBe(table);
    for (let i = 1; i < 256; ++i) {
      add(new Cartesian3(0, 0, i < 128 ? -8 : 100), i < 128 ? 80 : 1);
    }
    prepare();
    const grown = tiles.texture;
    expect(grown).not.toBe(table);
    expect(table.isDestroyed()).toBe(true);
    lights.show = false;
    prepare();
    expect(grown.isDestroyed()).toBe(true);
    expect(table.isDestroyed()).toBe(true);
    expect(lights._state.tiles).toBeUndefined();
    lights.show = true;
    prepare();
    const recreated = lights._state.tiles.texture;
    lights.removeAll();
    prepare();
    expect(recreated.isDestroyed()).toBe(true);
    add(new Cartesian3(0, 0, -8), 4);
    prepare();
    const final = lights._state.tiles.texture;
    lights.destroy();
    expect(final.isDestroyed()).toBe(true);
  });
});
