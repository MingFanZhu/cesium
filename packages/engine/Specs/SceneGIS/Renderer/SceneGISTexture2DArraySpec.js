import { PixelDatatype, PixelFormat } from "@cesium/core";
import {
  _SceneGISTexture2DArray as Texture2DArray,
  Sampler,
} from "../../../index.js";
import createContext from "../../../../../Specs/createContext.js";

describe("SceneGIS/Renderer/SceneGISTexture2DArray", function () {
  let context;

  beforeEach(function () {
    context = createContext();
  });

  afterEach(function () {
    context.destroyForSpecs();
  });

  it("owns one texture and no framebuffer, even with more layers than color attachments", function () {
    const gl = context._gl;
    const layers = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) + 1;
    const createTexture = spyOn(gl, "createTexture").and.callThrough();
    const deleteTexture = spyOn(gl, "deleteTexture").and.callThrough();
    const createFramebuffer = spyOn(gl, "createFramebuffer").and.callThrough();
    const array = new Texture2DArray({
      context,
      width: 2,
      height: 3,
      layers,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      sampler: Sampler.NEAREST,
    });
    try {
      expect(array.width).toBe(2);
      expect(array.height).toBe(3);
      expect(array.layers).toBe(layers);
      expect(array.pixelFormat).toBe(PixelFormat.RGBA);
      expect(array.pixelDatatype).toBe(PixelDatatype.HALF_FLOAT);
      expect(array.sampler).toBe(Sampler.NEAREST);
      expect(array.sizeInBytes).toBe(2 * 3 * layers * 8);

      const first = array.getLayerAttachment(0);
      const last = array.getLayerAttachment(layers - 1);
      expect(array.getLayerAttachment(0)).toBe(first);
      expect(last).not.toBe(first);
      expect(last._sceneGISArrayLayer).toBe(layers - 1);
      expect(last._target).toBe(gl.TEXTURE_2D_ARRAY);
      expect(last._texture).toBe(first._texture);
      expect(createTexture).toHaveBeenCalledTimes(1);
      expect(createFramebuffer).not.toHaveBeenCalled();

      const handle = first._texture;
      last.destroy();
      expect(deleteTexture).not.toHaveBeenCalled();
      expect(last.isDestroyed()).toBeFalse();
      expect(gl.isTexture(handle)).toBeTrue();

      array.destroy();
      expect(array.isDestroyed()).toBeTrue();
      expect(first.isDestroyed()).toBeTrue();
      expect(last.isDestroyed()).toBeTrue();
      expect(last._texture).toBeUndefined();
      expect(deleteTexture).toHaveBeenCalledOnceWith(handle);
      expect(gl.isTexture(handle)).toBeFalse();
    } finally {
      if (!array.isDestroyed()) {
        array.destroy();
      }
    }
  });

  it("validates dimensions, device limits and format before allocating storage", function () {
    const gl = context._gl;
    const createTexture = spyOn(gl, "createTexture").and.callThrough();
    const valid = { context, width: 1, height: 1, layers: 1 };
    const maximumSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maximumLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);

    expect(() => new Texture2DArray()).toThrowDeveloperError();
    const invalid = [
      { context: { webgl2: false } },
      { width: 0 },
      { width: maximumSize + 1 },
      { height: 1.5 },
      { height: maximumSize + 1 },
      { layers: -1 },
      { layers: maximumLayers + 1 },
      { pixelFormat: PixelFormat.RGB },
      { pixelDatatype: PixelDatatype.FLOAT },
      { sampler: new Sampler() },
      { pixelDatatype: PixelDatatype.UNSIGNED_BYTE, sampler: Sampler.NEAREST },
    ];
    for (const override of invalid) {
      expect(
        () => new Texture2DArray({ ...valid, ...override }),
      ).toThrowDeveloperError();
    }
    expect(createTexture).not.toHaveBeenCalled();

    const array = new Texture2DArray(valid);
    try {
      for (const index of [undefined, -1, 0.5, valid.layers]) {
        expect(() => array.getLayerAttachment(index)).toThrowDeveloperError();
      }
    } finally {
      array.destroy();
    }
  });

  it("uses single-mip RGBA8 linear storage and caches the limits per context", function () {
    const other = createContext();
    const gl = context._gl;
    const otherGl = other._gl;
    const parameters = spyOn(gl, "getParameter").and.callThrough();
    const otherGetParameter = otherGl.getParameter.bind(otherGl);
    const otherParameters = spyOn(otherGl, "getParameter").and.callFake(
      (parameter) => {
        if (parameter === otherGl.MAX_TEXTURE_SIZE) {
          return 2;
        }
        if (parameter === otherGl.MAX_ARRAY_TEXTURE_LAYERS) {
          return 1;
        }
        return otherGetParameter(parameter);
      },
    );
    const storage = spyOn(gl, "texStorage3D").and.callThrough();
    const options = { context, width: 3, height: 2, layers: 2 };
    let bytes, half, otherArray;
    try {
      bytes = new Texture2DArray({
        ...options,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      });
      half = new Texture2DArray(options);
      expect(bytes.pixelFormat).toBe(PixelFormat.RGBA);
      expect(bytes.pixelDatatype).toBe(PixelDatatype.UNSIGNED_BYTE);
      expect(Sampler.equals(bytes.sampler, new Sampler())).toBeTrue();
      expect(bytes.sizeInBytes).toBe(48);
      expect(half.sampler).toBe(Sampler.NEAREST);
      expect(storage.calls.allArgs()).toEqual([
        [gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 3, 2, 2],
        [gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, 3, 2, 2],
      ]);
      expect(parameters.calls.allArgs()).toEqual([
        [gl.MAX_TEXTURE_SIZE],
        [gl.MAX_ARRAY_TEXTURE_LAYERS],
      ]);

      expect(
        () => new Texture2DArray({ ...options, context: other }),
      ).toThrowDeveloperError();
      expect(
        () => new Texture2DArray({ ...options, context: other, width: 2 }),
      ).toThrowDeveloperError();
      otherArray = new Texture2DArray({
        context: other,
        width: 2,
        height: 2,
        layers: 1,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        sampler: new Sampler(),
      });
      expect(otherParameters.calls.allArgs()).toEqual([
        [otherGl.MAX_TEXTURE_SIZE],
        [otherGl.MAX_ARRAY_TEXTURE_LAYERS],
      ]);

      gl.bindTexture(gl.TEXTURE_2D_ARRAY, bytes.getLayerAttachment(0)._texture);
      expect(
        gl.getTexParameter(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER),
      ).toBe(gl.LINEAR);
      expect(
        gl.getTexParameter(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER),
      ).toBe(gl.LINEAR);
      expect(gl.getTexParameter(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S)).toBe(
        gl.CLAMP_TO_EDGE,
      );
      expect(gl.getTexParameter(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T)).toBe(
        gl.CLAMP_TO_EDGE,
      );
      expect(gl.getError()).toBe(gl.NO_ERROR);
      expect(otherGl.getError()).toBe(otherGl.NO_ERROR);
    } finally {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      bytes?.destroy();
      half?.destroy();
      otherArray?.destroy();
      other.destroyForSpecs();
    }
  });

  it("unbinds and deletes the texture if storage allocation throws", function () {
    const gl = context._gl;
    const createTexture = spyOn(gl, "createTexture").and.callThrough();
    const deleteTexture = spyOn(gl, "deleteTexture").and.callThrough();
    const failure = new Error("Texture storage failed.");
    spyOn(gl, "texStorage3D").and.throwError(failure);

    expect(
      () => new Texture2DArray({ context, width: 1, height: 1, layers: 1 }),
    ).toThrow(failure);
    const handle = createTexture.calls.mostRecent().returnValue;
    expect(deleteTexture).toHaveBeenCalledOnceWith(handle);
    expect(gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY)).toBeNull();
    expect(gl.isTexture(handle)).toBeFalse();
  });
});
