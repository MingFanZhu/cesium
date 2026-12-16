import {
  _SceneGISPlanarImageryPages as ImageryPages,
  Framebuffer,
  Texture,
} from "../../../../index.js";
import createContext from "../../../../../../Specs/createContext.js";

describe("SceneGIS/Scene/SceneGISPlanarImageryPages", function () {
  it("releases incompatible pages before allocating either replacement", function () {
    const context = createContext();
    const gl = context._gl;
    const pages = new ImageryPages(context);
    const sources = Array.from(
      { length: 3 },
      () => new Texture({ context, width: 2, height: 2 }),
    );
    const first = {
      _imagerySlots: [sources[0], sources[1]].map((texture) => ({ texture })),
    };
    const second = {
      _imagerySlots: [sources[0], sources[2]].map((texture) => ({ texture })),
    };
    const tiles = [first, second];
    try {
      pages.update(tiles, [0, 1]);
      const old = tiles.map((tile) => tile._imageryPage.texture);
      const operations = [];
      const deleteTexture = gl.deleteTexture.bind(gl);
      const reserve = gl.texStorage3D.bind(gl);
      spyOn(gl, "deleteTexture").and.callFake((handle) => {
        operations.push(handle);
        deleteTexture(handle);
      });
      spyOn(gl, "texStorage3D").and.callFake((...args) => {
        expect(tiles.every((tile) => !tile._imageryPage)).toBeTrue();
        operations.push(args[5]);
        reserve(...args);
      });
      const previousHandles = old.map((texture) => texture._texture);
      pages.update(tiles, [1]);
      expect(operations).toEqual([...previousHandles, 1, 1]);
      expect(old.every((texture) => texture.isDestroyed())).toBeTrue();
      expect(
        tiles.map((tile) => tile._imageryPage.texture.sizeInBytes),
      ).toEqual([16, 16]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      pages.destroy();
      for (const source of sources) {
        source.destroy();
      }
      context.destroyForSpecs();
    }
  });

  it("shares source sequences, then reuses only arrays without another reader", function () {
    const context = createContext();
    const manager = new ImageryPages(context);
    const textures = [];
    const blits = spyOn(context._gl, "blitFramebuffer").and.callThrough();
    const source = (width, height, value) => {
      const texture = new Texture({
        context,
        width,
        height,
        source: {
          arrayBufferView: new Uint8Array(width * height * 4).fill(value),
        },
      });
      textures.push(texture);
      return texture;
    };
    const tile = (...sources) => ({
      _imagerySlots: sources.map((texture) => ({ texture })),
    });
    function read(texture, layer) {
      const framebuffer = new Framebuffer({
        context,
        colorTextures: [texture.getLayerAttachment(layer)],
        destroyAttachments: false,
      });
      try {
        return context.readPixels({ framebuffer, width: 1, height: 1 })[0];
      } finally {
        framebuffer.destroy();
      }
    }

    try {
      const a = source(2, 3, 30);
      const b = source(1, 2, 90);
      const c = source(1, 1, 120);
      const first = tile(a, b);
      const shared = tile(a, b);
      const tiles = [first, shared];
      const slots = [0, 1];
      manager.update(tiles, slots);
      const original = first._imageryPage.texture;
      expect(shared._imageryPage.texture).toBe(original);
      expect(original.sizeInBytes).toBe(48);
      expect(blits).toHaveBeenCalledTimes(2);

      manager.update(tiles, slots);
      expect(blits).toHaveBeenCalledTimes(2);
      first._imagerySlots[1].texture = c;
      manager.update(tiles, slots);
      const changed = first._imageryPage.texture;
      expect(changed).not.toBe(original);
      expect(shared._imageryPage.texture).toBe(original);
      expect(read(original, 1)).toBe(90);
      expect(read(changed, 1)).toBe(120);
      expect(blits).toHaveBeenCalledTimes(4);

      first._imagerySlots[1].texture = b;
      shared._imagerySlots[1].texture = c;
      manager.update(tiles, slots);
      expect(first._imageryPage.texture).toBe(original);
      expect(shared._imageryPage.texture).toBe(changed);
      expect(blits).toHaveBeenCalledTimes(4);

      const d = source(2, 2, 140);
      const e = source(1, 2, 160);
      first._imagerySlots[1].texture = d;
      shared._imagerySlots[1].texture = e;
      manager.update([shared, first], slots);
      expect(first._imageryPage.texture).toBe(original);
      expect(shared._imageryPage.texture).toBe(changed);
      expect(blits).toHaveBeenCalledTimes(6);

      first._imagerySlots[1].texture = e;
      manager.update([first], slots);
      expect(first._imageryPage.texture).toBe(changed);
      expect(shared._imageryPage).toBeUndefined();
      expect(original.isDestroyed()).toBeTrue();
      expect(blits).toHaveBeenCalledTimes(6);

      first._imagerySlots[1].texture = b;
      manager.update([first], slots);
      expect(first._imageryPage.texture).toBe(changed);
      expect(read(changed, 1)).toBe(90);
      expect(blits).toHaveBeenCalledTimes(7);
      expect(textures.every((texture) => !texture.isDestroyed())).toBeTrue();
    } finally {
      manager.destroy();
      for (const texture of textures) {
        texture.destroy();
      }
      context.destroyForSpecs();
    }
  });
});
