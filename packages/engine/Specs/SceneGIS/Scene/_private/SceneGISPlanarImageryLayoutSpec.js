import {
  _SceneGISPlanarImageryLayout as Layout,
  ContextLimits,
  Pass,
  ShadowMode,
} from "../../../../index.js";

describe("SceneGIS/Scene/SceneGISPlanarImageryLayout", function () {
  const layer = (tileWidth, tileHeight) => ({
    imageryProvider: { tileWidth, tileHeight },
  });

  function context(maximumLayers = 32) {
    return {
      _gl: {
        MAX_TEXTURE_SIZE: 1,
        MAX_ARRAY_TEXTURE_LAYERS: 2,
        getParameter: (parameter) => (parameter === 1 ? 4096 : maximumLayers),
      },
    };
  }

  it("uses the smallest bounding rectangle for nonadjacent layers", function () {
    const layers = Array.from({ length: 11 }, () => layer(512, 512));
    layers[1] = layer(17, 31);
    layers[6] = layer(11, 9);
    layers[10] = layer(64, 64);
    const device = context();
    expect(Layout.selectPages(device, layers, 11)).toBeUndefined();
    const page = Layout.selectPages(device, layers, 10);
    expect(page.slots).toEqual([1, 6]);
    expect(page.arrayLayers).toEqual([
      -1, 0, -1, -1, -1, -1, 1, -1, -1, -1, -1,
    ]);
    expect(Layout.selectPages(device, layers, 10, page)).toBe(page);
    [layers[1], layers[10]] = [layers[10], layers[1]];
    expect(Layout.selectPages(device, layers, 10, page).slots).toEqual([6, 10]);
  });

  it("resolves identical dimensions in favor of later slots and rejects an exceeded layer limit", function () {
    const layers = Array.from({ length: 5 }, () => layer(2, 2));
    expect(Layout.selectPages(context(), layers, 3).slots).toEqual([2, 3, 4]);
    expect(() =>
      Layout.selectPages(context(2), layers, 3),
    ).toThrowDeveloperError();
  });

  it("uses the largest opaque replay and scans only same-world transparent map candidates", function () {
    const surface = {};
    const frame = {
      shadowState: { lightShadowsEnabled: true },
      _sceneGISPlanarLighting: {
        active: true,
        getTranslucentSurfaceAerialTextureCount: () => 3,
      },
      _sceneGISAmbientOcclusion: {},
      _sceneGISLocalLightTextureCount: 1,
      commandList: [
        {
          owner: { _world: { _surface: {} } },
          pass: Pass.TERRAIN_CLASSIFICATION,
        },
        { owner: { _world: { _surface: surface } }, pass: Pass.TRANSLUCENT },
      ],
    };
    const nearLimit = () =>
      Layout.getImageryCapacity(
        surface,
        frame,
        8,
        1,
        true,
        0.5,
        true,
        ShadowMode.RECEIVE_ONLY,
      );
    const limit = ContextLimits._maximumTextureImageUnits;
    try {
      ContextLimits._maximumTextureImageUnits = 16;
      expect(
        Layout.getImageryCapacity(
          surface,
          frame,
          10,
          1,
          true,
          1,
          true,
          ShadowMode.RECEIVE_ONLY,
        ),
      ).toBe(11);
      expect(nearLimit()).toBe(6);
      frame.commandList.push({
        owner: { _world: { _surface: surface } },
        pass: Pass.TERRAIN_CLASSIFICATION,
      });
      expect(nearLimit()).toBe(4);
      expect(
        Layout.getImageryCapacity(
          surface,
          frame,
          3,
          1,
          true,
          0.5,
          true,
          ShadowMode.RECEIVE_ONLY,
        ),
      ).toBe(6);
      ContextLimits._maximumTextureImageUnits = 10;
      expect(nearLimit).toThrowDeveloperError();
    } finally {
      ContextLimits._maximumTextureImageUnits = limit;
    }
  });
});
