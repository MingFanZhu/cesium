import { Color, PixelDatatype, PixelFormat, RuntimeError } from "@cesium/core";
import {
  _SceneGISTexture2DArray as Texture2DArray,
  _SceneGISTextureLayerCopy as TextureLayerCopy,
  ClearCommand,
  Framebuffer,
  Texture,
} from "../../../index.js";
import createContext from "../../../../../Specs/createContext.js";

describe("SceneGIS/Renderer/SceneGISTextureLayerCopy", function () {
  let context, otherContext, gl, copier, resources;

  beforeEach(function () {
    context = createContext();
    gl = context._gl;
    copier = new TextureLayerCopy(context);
    resources = [];
  });

  afterEach(function () {
    if (!copier.isDestroyed()) {
      copier.destroy();
    }
    for (const resource of resources.reverse()) {
      if (!resource.isDestroyed()) {
        resource.destroy();
      }
    }
    otherContext?.destroyForSpecs();
    otherContext = undefined;
    context.destroyForSpecs();
  });

  function own(resource) {
    resources.push(resource);
    return resource;
  }

  function texture(width, height, pixels, options) {
    return own(
      new Texture({
        context,
        width,
        height,
        flipY: false,
        source: pixels
          ? { arrayBufferView: new Uint8Array(pixels) }
          : undefined,
        ...options,
      }),
    );
  }

  function array(width, height, layers, options) {
    return own(
      new Texture2DArray({
        context,
        width,
        height,
        layers,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        ...options,
      }),
    );
  }

  function framebuffer(color) {
    return own(
      new Framebuffer({
        context,
        colorTextures: [color],
        destroyAttachments: false,
      }),
    );
  }

  function readLayer(target, layer) {
    const attachment = framebuffer(target.getLayerAttachment(layer));
    return Array.from(
      context.readPixels({
        framebuffer: attachment,
        width: target.width,
        height: target.height,
      }),
    );
  }

  function attachmentParameter(binding, parameter) {
    return gl.getFramebufferAttachmentParameter(
      binding,
      gl.COLOR_ATTACHMENT0,
      parameter,
    );
  }

  it("copies byte textures in order across reused framebuffers without changing uncovered pixels", function () {
    const seedPixel = [10, 20, 30, 40];
    const seed = texture(3, 2, [
      ...seedPixel,
      ...seedPixel,
      ...seedPixel,
      ...seedPixel,
      ...seedPixel,
      ...seedPixel,
    ]);
    const rgb = texture(
      2,
      2,
      [11, 22, 33, 44, 55, 66, 77, 88, 99, 111, 122, 133],
      {
        pixelFormat: PixelFormat.RGB,
      },
    );
    const rgbaPixels = [35, 46, 57, 64, 95, 106, 117, 128];
    const rgba = texture(1, 2, rgbaPixels);
    const target = array(3, 2, 3);
    const other = array(1, 2, 1);
    const create = spyOn(gl, "createFramebuffer").and.callThrough();
    const release = spyOn(gl, "deleteFramebuffer").and.callThrough();
    const bind = spyOn(gl, "bindFramebuffer").and.callThrough();
    const parameters = spyOn(gl, "getParameter").and.callThrough();
    const enabled = spyOn(gl, "isEnabled").and.callThrough();
    const blit = spyOn(gl, "blitFramebuffer").and.callThrough();

    copier.copy([]);
    expect(create).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
    expect(parameters).not.toHaveBeenCalled();
    expect(enabled).not.toHaveBeenCalled();
    expect(blit).not.toHaveBeenCalled();

    copier.copy([
      { source: seed, target, layer: 0 },
      { source: rgb, target, layer: 0 },
      { source: rgba, target, layer: 2 },
    ]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(parameters.calls.allArgs()).toEqual([
      [gl.READ_FRAMEBUFFER_BINDING],
      [gl.DRAW_FRAMEBUFFER_BINDING],
    ]);
    expect(enabled).toHaveBeenCalledOnceWith(gl.SCISSOR_TEST);

    copier.copy([{ source: rgba, target: other, layer: 0 }]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(parameters.calls.allArgs()).toEqual([
      [gl.READ_FRAMEBUFFER_BINDING],
      [gl.DRAW_FRAMEBUFFER_BINDING],
      [gl.READ_FRAMEBUFFER_BINDING],
      [gl.DRAW_FRAMEBUFFER_BINDING],
    ]);
    expect(enabled.calls.allArgs()).toEqual([
      [gl.SCISSOR_TEST],
      [gl.SCISSOR_TEST],
    ]);
    const rectangle = (width, height) => [
      0,
      0,
      width,
      height,
      0,
      0,
      width,
      height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    ];
    expect(blit.calls.allArgs()).toEqual([
      rectangle(3, 2),
      rectangle(2, 2),
      rectangle(1, 2),
      rectangle(1, 2),
    ]);
    expect(release).not.toHaveBeenCalled();

    const handles = create.calls.all().map(({ returnValue }) => returnValue);
    expect(handles.every((handle) => gl.isFramebuffer(handle))).toBeTrue();
    copier.destroy();
    expect(copier.isDestroyed()).toBeTrue();
    expect(release.calls.allArgs()).toEqual(handles.map((handle) => [handle]));
    expect(handles.some((handle) => gl.isFramebuffer(handle))).toBeFalse();
    for (const source of [seed, rgb, rgba, target, other]) {
      expect(source.isDestroyed()).toBeFalse();
      expect(gl.isTexture(source._texture)).toBeTrue();
    }
    expect(readLayer(target, 0)).toEqual([
      11,
      22,
      33,
      255,
      44,
      55,
      66,
      255,
      ...seedPixel,
      77,
      88,
      99,
      255,
      111,
      122,
      133,
      255,
      ...seedPixel,
    ]);
    const layer = readLayer(target, 2);
    expect(layer.slice(0, 4)).toEqual(rgbaPixels.slice(0, 4));
    expect(layer.slice(12, 16)).toEqual(rgbaPixels.slice(4));
    expect(readLayer(other, 0)).toEqual(rgbaPixels);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("samples between copied texels on the selected RGBA8 layer", function () {
    const gradient = texture(2, 1, [0, 0, 0, 64, 240, 160, 80, 192]);
    const solid = texture(2, 1, [32, 24, 16, 160, 32, 24, 16, 160]);
    const target = array(2, 1, 2);
    copier.copy([
      { source: solid, target, layer: 0 },
      { source: gradient, target, layer: 1 },
    ]);
    const output = framebuffer(texture(1, 1));
    let layer = 1;
    const read = context.createViewportQuadCommand(
      "uniform highp sampler2DArray u_layers; uniform float u_layer; void main() { out_FragColor = texture(u_layers, vec3(0.5, 0.5, u_layer)); }",
      {
        framebuffer: output,
        uniformMap: { u_layers: () => target, u_layer: () => layer },
      },
    );
    try {
      read.execute(context);
      expect(
        Array.from(
          context.readPixels({ framebuffer: output, width: 1, height: 1 }),
        ),
      ).toEqual([120, 80, 40, 128]);
      layer = 0;
      read.execute(context);
      expect(
        Array.from(
          context.readPixels({ framebuffer: output, width: 1, height: 1 }),
        ),
      ).toEqual([32, 24, 16, 160]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      read.shaderProgram.destroy();
    }
  });

  it("detaches borrowed textures and restores separate caller bindings and scissor after errors", function () {
    const pixels = [
      10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160,
    ];
    const source = texture(2, 2, pixels);
    const target = array(2, 2, 2);
    const callerColorRead = texture(2, 2);
    const callerColorDraw = texture(2, 2);
    const callerRead = framebuffer(callerColorRead);
    const callerDraw = framebuffer(callerColorDraw);
    const clear = new ClearCommand({
      color: Color.BLACK,
      framebuffer: callerDraw,
    });
    clear.execute(context);
    callerRead.bindRead();
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(1, 1, 1, 1);
    gl.viewport(0, 0, 1, 1);
    gl.colorMask(false, true, false, true);
    gl.depthMask(false);

    function expectRestoredState() {
      expect(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)).toBe(
        callerRead._framebuffer,
      );
      expect(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)).toBe(
        callerDraw._framebuffer,
      );
      expect(context._currentFramebuffer).toBe(callerDraw);
      expect(
        attachmentParameter(
          gl.READ_FRAMEBUFFER,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME,
        ),
      ).toBe(callerColorRead._texture);
      expect(
        attachmentParameter(
          gl.DRAW_FRAMEBUFFER,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME,
        ),
      ).toBe(callerColorDraw._texture);
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBeTrue();
      expect(Array.from(gl.getParameter(gl.SCISSOR_BOX))).toEqual([1, 1, 1, 1]);
      expect(Array.from(gl.getParameter(gl.VIEWPORT))).toEqual([0, 0, 1, 1]);
      expect(Array.from(gl.getParameter(gl.COLOR_WRITEMASK))).toEqual([
        false,
        true,
        false,
        true,
      ]);
      expect(gl.getParameter(gl.DEPTH_WRITEMASK)).toBeFalse();

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, copier._readFramebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, copier._drawFramebuffer);
      expect(
        attachmentParameter(
          gl.READ_FRAMEBUFFER,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE,
        ),
      ).toBe(gl.NONE);
      expect(
        attachmentParameter(
          gl.DRAW_FRAMEBUFFER,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE,
        ),
      ).toBe(gl.NONE);
      callerRead.bindRead();
      callerDraw.bindDraw();
    }

    const first = { source, target, layer: 0 };
    const second = { source, target, layer: 1 };
    copier.copy([first]);
    expectRestoredState();

    const failure = new Error("Layer copy failed.");
    const originalBlit = gl.blitFramebuffer.bind(gl);
    let copies = 0;
    const blit = spyOn(gl, "blitFramebuffer").and.callFake((...args) => {
      if (++copies === 2) {
        throw failure;
      }
      originalBlit(...args);
    });
    let caught;
    try {
      copier.copy([first, second]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expectRestoredState();

    blit.and.callThrough();
    copier.copy([second]);
    expectRestoredState();
    expect(readLayer(target, 0)).toEqual(pixels);
    expect(readLayer(target, 1)).toEqual(pixels);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("rejects invalid textures, context ownership, layer and size before blitting", function () {
    otherContext = createContext();
    const source = texture(2, 2);
    const target = array(2, 2, 2);
    const deadSource = texture(2, 2);
    const deadTarget = array(2, 2, 2);
    deadSource.destroy();
    deadTarget.destroy();
    const invalid = [
      { source: deadSource },
      { source: texture(2, 2, undefined, { context: otherContext }) },
      { source: texture(2, 2, undefined, { pixelFormat: PixelFormat.RED }) },
      {
        source: texture(2, 2, undefined, {
          pixelDatatype: PixelDatatype.FLOAT,
        }),
      },
      { source: target },
      { target: deadTarget },
      { target: array(2, 2, 2, { context: otherContext }) },
      { target: array(2, 2, 2, { pixelDatatype: PixelDatatype.HALF_FLOAT }) },
      { target: source },
      { target: array(1, 2, 2) },
      { target: array(2, 1, 2) },
      { layer: -1 },
      { layer: 0.5 },
      { layer: target.layers },
    ];
    const blit = spyOn(gl, "blitFramebuffer").and.callThrough();
    expect(
      () => new TextureLayerCopy({ webgl2: false }),
    ).toThrowDeveloperError();
    expect(() => copier.copy()).toThrowDeveloperError();
    expect(() => copier.copy([null])).toThrowDeveloperError();
    for (const override of invalid) {
      const transfers = [{ source, target, layer: 0, ...override }];
      expect(copier.copy.bind(copier, transfers)).toThrowDeveloperError();
    }
    expect(blit).not.toHaveBeenCalled();
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });

  it("releases a partially allocated framebuffer pair and can copy on the next call", function () {
    const pixels = [26, 52, 78, 104];
    const source = texture(1, 1, pixels);
    const target = array(1, 1, 1);
    const transfer = { source, target, layer: 0 };
    const partial = gl.createFramebuffer();
    const create = spyOn(gl, "createFramebuffer").and.returnValues(
      partial,
      null,
    );
    const release = spyOn(gl, "deleteFramebuffer").and.callThrough();
    const bind = spyOn(gl, "bindFramebuffer").and.callThrough();
    expect(() => copier.copy([transfer])).toThrowError(
      RuntimeError,
      "Unable to create a texture layer copy framebuffer.",
    );
    expect(release).toHaveBeenCalledOnceWith(partial);
    expect(bind).not.toHaveBeenCalled();

    create.and.callThrough();
    copier.copy([transfer]);
    expect(readLayer(target, 0)).toEqual(pixels);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  });
});
