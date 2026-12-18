import {
  Cartesian2,
  Cartesian3,
  Color,
  HeadingPitchRange,
  JulianDate,
} from "@cesium/core";
import {
  BlendOption,
  BufferPoint,
  BufferPointCollection,
  Cesium3DTileColorBlendMode,
  Cesium3DTileStyle,
  CircleVectorPrimitive,
  ContextLimits,
  DirectionalLight,
  ImageBasedLighting,
} from "../../../index.js";
import Cesium3DTilesTester from "../../../../../Specs/Cesium3DTilesTester.js";
import createScene from "../../../../../Specs/createScene.js";

describe("SceneGIS/Scene/SceneGISDeferredDisplay", function () {
  let scene;
  let lighting;
  const center = Cartesian3.fromRadians(-1.31968, 0.698874);
  const time = new JulianDate(2457522);

  beforeEach(function () {
    scene = createScene();
  });

  afterEach(function () {
    scene.destroyForSpecs();
    lighting?.destroy();
    lighting = undefined;
  });

  function pixel() {
    scene.renderForSpecs(time);
    return Array.from(scene.context.readPixels({ width: 1, height: 1 }));
  }

  [false, true].forEach((useCallback) => {
    it(`composites circle alpha before display gamma with a ${useCallback ? "callback" : "constant"} color`, function () {
      const collection = new BufferPointCollection({ allowPicking: true });
      try {
        collection.add(
          { position: new Cartesian3(0, -1000, 0) },
          new BufferPoint(),
        );
        const color = Color.RED.withAlpha(0.6);
        const primitive = scene.primitives.add(
          new CircleVectorPrimitive({
            collection,
            color: useCallback ? () => color : color,
            blendOption: BlendOption.TRANSLUCENT,
          }),
        );
        const red = Math.round(255 * Math.pow(color.alpha, 1 / scene.gamma));
        expect(pixel()).toEqual([red, 0, 0, 255]);
        primitive.blendOption = BlendOption.OPAQUE;
        expect(pixel()).toEqual([255, 0, 0, 255]);
        primitive.blendOption = BlendOption.TRANSLUCENT;
        expect(pixel()).toEqual([red, 0, 0, 255]);
      } finally {
        scene.primitives.removeAll();
        collection.destroy();
      }
    });
  });

  it("keeps the neutral reflection separate from styled point diffuse color", async function () {
    scene.camera.lookAt(center, new HeadingPitchRange(0, -1.57, 5));
    const tileset = await Cesium3DTilesTester.loadTileset(
      scene,
      "./Data/Cesium3DTiles/PointCloud/PointCloudNormals/tileset.json",
    );
    function styled(color) {
      tileset.style = new Cesium3DTileStyle({
        color: `color('${color}')`,
        pointSize: 5,
      });
      return pixel();
    }
    const original = pixel();
    const black = styled("black");
    const white = styled("white");
    expect(black[0]).toBeGreaterThan(0);
    expect(black).toEqual([black[0], black[0], black[0], 255]);
    expect(white[0]).toBeGreaterThan(black[0]);
    expect(white[0]).toBeLessThan(255);
    expect(styled("red")).toEqual([white[0], black[1], black[2], 255]);
    scene.light.color = Color.BLACK;
    const indirect = pixel();
    expect(indirect[0]).toBeGreaterThan(0);
    expect(indirect[0]).toBeLessThan(white[0]);
    expect(indirect.slice(1)).toEqual([0, 0, 255]);
    scene.light.color = Color.WHITE;
    tileset.style = undefined;
    expect(pixel()).toEqual(original);
  });

  const modes = Cesium3DTileColorBlendMode;
  async function checkBlending(kind) {
    const range = kind.startsWith("Instanced/") ? 30 : 15;
    scene.camera.lookAt(center, new HeadingPitchRange(0, -1.57, range));
    // Keep the endpoints below the display clamp so a linear mix can be recovered.
    scene.light = new DirectionalLight({
      direction: Cartesian3.clone(scene.camera.directionWC),
      intensity: 1,
    });
    lighting = new ImageBasedLighting({
      imageBasedLightingFactor: Cartesian2.ZERO,
    });
    const tileset = await Cesium3DTilesTester.loadTileset(
      scene,
      `./Data/Cesium3DTiles/${kind}/tileset.json`,
      { imageBasedLighting: lighting },
    );
    const source = pixel();
    expect(source[0]).toBeGreaterThan(source[1]);
    expect(source[0]).toBeLessThan(255);
    expect(source[1]).toBeGreaterThan(0);
    expect(source[2]).toBe(source[1]);
    expect(source[3]).toBe(255);

    tileset.style = new Cesium3DTileStyle({ color: "rgb(128, 128, 0)" });
    tileset.colorBlendMode = modes.HIGHLIGHT;
    expect(pixel()).toEqualEpsilon(
      [(source[0] * 128) / 255, (source[1] * 128) / 255, 0, 255],
      1,
    );
    tileset.colorBlendMode = modes.REPLACE;
    const replacement = pixel();
    expect(replacement[0]).toBeLessThan(source[0]);
    expect(replacement[1]).toBeGreaterThan(source[1]);
    expect(replacement).toEqual([
      replacement[0],
      replacement[0],
      source[2],
      255,
    ]);

    tileset.colorBlendMode = modes.MIX;
    const gamma = scene.gamma;
    for (const amount of [0, 0.25, 0.5, 1]) {
      tileset.colorBlendAmount = amount;
      const expected = source.slice(0, 3).map((value, i) => {
        const a = Math.pow(value / 255, gamma);
        const b = Math.pow(replacement[i] / 255, gamma);
        return Math.round(255 * Math.pow(a + (b - a) * amount, 1 / gamma));
      });
      expect(pixel())
        .withContext(`mix ${amount}`)
        .toEqualEpsilon([...expected, 255], 1);
    }

    tileset.style = new Cesium3DTileStyle({ color: "rgba(255, 255, 0, 0.5)" });
    tileset.colorBlendAmount = 0.5;
    tileset.colorBlendMode = modes.HIGHLIGHT;
    const highlight = pixel();
    expect(highlight[0]).toBeLessThan(source[0]);
    expect(highlight[0]).toBeGreaterThan(highlight[1]);
    expect(highlight[1]).toBeGreaterThan(0);
    expect(highlight.slice(2)).toEqual([0, 255]);
    tileset.colorBlendMode = modes.REPLACE;
    const yellow = pixel();
    expect(yellow[0]).toBe(yellow[1]);
    expect(yellow[2]).toBeGreaterThan(0);
    expect(yellow[2]).toBeLessThan(source[2]);
    tileset.colorBlendMode = modes.MIX;
    const mix = pixel();
    expect(mix[1]).toBeGreaterThan(highlight[1]);
    expect(mix[1]).toBeLessThan(yellow[1]);
    expect(mix).toEqual([yellow[0], mix[1], yellow[2], 255]);
  }

  for (const kind of [
    "Batched/BatchedColors",
    "Batched/BatchedTextured",
    "Batched/BatchedWithVertexColors",
    "Instanced/InstancedRedMaterial",
  ]) {
    it(`blends features in linear space for ${kind}`, () =>
      checkBlending(kind));
  }

  it("blends features without vertex texture fetch", async function () {
    const limit = ContextLimits._maximumVertexTextureImageUnits;
    try {
      ContextLimits._maximumVertexTextureImageUnits = 0;
      await checkBlending("Batched/BatchedColors");
    } finally {
      ContextLimits._maximumVertexTextureImageUnits = limit;
    }
  });
});
