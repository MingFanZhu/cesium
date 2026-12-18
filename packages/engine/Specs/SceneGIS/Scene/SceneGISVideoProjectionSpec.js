import { Cartesian3, Color, Matrix4 } from "@cesium/core";
import {
  Framebuffer,
  Globe,
  Model,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneGISVideoProjection,
  SceneGISViewshed,
  Transforms,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISVideoProjection", function () {
  let scene, world, frame, projection;
  const media = [];
  function setup(globe = false) {
    scene = createScene({ canvas: createCanvas(64, 64) });
    world = globe
      ? new Globe()
      : new SceneGISPlanarWorld({
          coordinateSystem: new SceneGISPlanarCoordinateSystem({
            extent: new SceneGISPlanarExtent({
              minimumX: -64,
              minimumY: -64,
              maximumX: 64,
              maximumY: 64,
            }),
          }),
          maximumLevel: 0,
        });
    scene._initializeWorld(world);
    world.show = false;
    scene.postProcessStages.fxaa.enabled = false;
    frame = globe
      ? Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(118, 32, 50))
      : Matrix4.IDENTITY;
    scene.camera.setView({
      destination: point(0, 0, 10),
      orientation: {
        direction: vector(0, 0, -1),
        up: vector(0, 1, 0),
      },
    });
    scene.camera.frustum.fov = Math.PI / 2;
    scene.camera.frustum.aspectRatio = 1;
    scene.camera.frustum.near = 0.1;
    scene.camera.frustum.far = 1000;
  }
  function point(x, y, z) {
    return Matrix4.multiplyByPoint(
      frame,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function vector(x, y, z) {
    return Matrix4.multiplyByPointAsVector(
      frame,
      new Cartesian3(x, y, z),
      new Cartesian3(),
    );
  }
  function render() {
    scene.renderForSpecs();
  }
  function until(condition) {
    return pollToPromise(
      () => {
        render();
        if (projection?.error) {
          throw projection.error;
        }
        return condition();
      },
      { timeout: 20000 },
    );
  }
  function pixel(x = 32, y = 32, framebuffer) {
    return Array.from(
      scene.context.readPixels({ x, y, width: 1, height: 1, framebuffer }),
    );
  }
  function probeProjectionInput(stage) {
    const execute = stage.execute;
    let sample;
    let input;
    spyOn(stage, "execute").and.callFake(
      function (context, colorTexture, depthTexture, idTexture) {
        if (sample) {
          const framebuffer = new Framebuffer({
            context,
            colorTextures: [colorTexture],
            destroyAttachments: false,
          });
          try {
            input = pixel(sample.x, sample.y, framebuffer);
          } finally {
            framebuffer.destroy();
          }
        }
        execute.call(this, context, colorTexture, depthTexture, idTexture);
      },
    );
    return function (x, y) {
      sample = { x, y };
      input = undefined;
      try {
        render();
        return input;
      } finally {
        sample = undefined;
      }
    };
  }
  function imageUrl(width, height, content) {
    return `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`,
    )}`;
  }
  async function box(x, y, z, scale) {
    const matrix = Matrix4.multiply(
      frame,
      Matrix4.fromTranslation(new Cartesian3(x, y, z)),
      new Matrix4(),
    );
    Matrix4.multiplyByScale(matrix, scale, matrix);
    const model = scene.primitives.add(
      await Model.fromGltfAsync({
        url: "./Data/Models/glTF-2.0/BoxClearcoat/glTF/BoxClearcoat.gltf",
        modelMatrix: matrix,
        incrementallyLoadTextures: false,
      }),
    );
    await until(() => model.ready);
    return model;
  }
  async function video(width = 64, height = 32, color) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    for (const [i, c] of [
      "red",
      "lime",
      "blue",
      "rgb(128,128,128)",
    ].entries()) {
      context.fillStyle = color ?? c;
      context.fillRect(
        ((i % 2) * width) / 2,
        (Math.floor(i / 2) * height) / 2,
        width / 2,
        height / 2,
      );
    }
    const stream = canvas.captureStream(0);
    const element = document.createElement("video");
    element.muted = true;
    element.playsInline = true;
    element.srcObject = stream;
    const fixture = {
      element,
      stream,
      canvas,
      context,
      track: stream.getVideoTracks()[0],
    };
    media.push(fixture);
    const presented = new Promise((resolve) =>
      element.requestVideoFrameCallback(resolve),
    );
    fixture.track.requestFrame();
    await element.play();
    await presented;
    element.pause();
    return fixture;
  }
  function add(element, sources, options = {}) {
    projection = scene.postProcessStages.add(
      new SceneGISVideoProjection({
        scene,
        world,
        video: element,
        position: point(0, 0, 10),
        direction: vector(0, 0, -1),
        up: vector(0, 1, 0),
        distance: 100,
        horizontalAngle: Math.PI / 2,
        verticalAngle: Math.PI / 2,
        resolution: 128,
        terrain: false,
        sources,
        ...options,
      }),
    );
    return projection;
  }
  afterEach(function () {
    scene?.destroyForSpecs();
    scene = undefined;
    projection = undefined;
    for (const fixture of media.splice(0)) {
      fixture.element.pause();
      fixture.stream?.getTracks().forEach((track) => track.stop());
      fixture.element.removeAttribute("src");
      fixture.element.srcObject = null;
      fixture.element.load();
    }
  });

  [false, true].forEach((globe) => {
    it(`projects a static image at its natural size in ${globe ? "Globe" : "Planar"}`, async function () {
      setup(globe);
      if (scene.environmentEffects) {
        scene.environmentEffects.enabled = false;
      }
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const image = new Image();
      image.width = 13;
      const stage = add(undefined, [floor], { image });
      expect(stage.image).toBe(image);
      expect(stage.video).toBeUndefined();
      expect(stage.status).toBe("loading-image");
      render();
      expect(stage.imageReady).toBe(false);
      expect(stage.statistics.imageUploads).toBe(0);

      image.src = imageUrl(
        64,
        32,
        '<rect width="64" height="16" fill="red"/><rect y="16" width="64" height="16" fill="blue"/>',
      );
      await until(() => stage.projectionReady && stage.ready);
      const sampleInput = probeProjectionInput(stage);
      const outside = sampleInput(16, 56);
      expect(stage.imageReady).toBe(true);
      expect(stage.videoReady).toBe(false);
      expect(pixel(16, 40)).toEqualEpsilon([255, 0, 0, 255], 3);
      expect(pixel(16, 24)).toEqualEpsilon([0, 0, 255, 255], 3);
      expect(pixel(16, 56)).toEqual(outside);
      expect(stage.statistics.imageUploadBytes).toBe(64 * 32 * 4);

      stage.enabled = false;
      render();
      stage.enabled = true;
      stage.flipY = true;
      await until(() => stage.projectionReady);
      expect(pixel(16, 40)).toEqualEpsilon([0, 0, 255, 255], 3);
      expect(stage.statistics.imageUploads).toBe(1);
      expect(stage.statistics.videoUploads).toBe(0);
      const duplicate = add(undefined, [floor], { image });
      render();
      expect(duplicate.imageReady).toBe(true);
      expect(duplicate._observer.media.texture).toBe(
        stage._observer.media.texture,
      );
      expect(duplicate.statistics.imageUploads).toBe(0);
    });

    it(`contains oriented SDR frames and preserves color in HDR/LDR in ${globe ? "Globe" : "Planar"}`, async function () {
      setup(globe);
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const fixture = await video();
      add(fixture.element, [floor]);
      await until(() => projection.projectionReady && projection.ready);
      const sampleInput = probeProjectionInput(projection);
      for (const hdr of [false, true]) {
        scene.highDynamicRange = hdr;
        scene.postProcessStages.exposure = 2;
        const bar = sampleInput(16, 56);
        expect(pixel(16, 40)).toEqualEpsilon([255, 0, 0, 255], 3);
        expect(pixel(48, 40)).toEqualEpsilon([0, 255, 0, 255], 3);
        expect(pixel(16, 24)).toEqualEpsilon([0, 0, 255, 255], 3);
        expect(pixel(48, 24)).toEqualEpsilon([128, 128, 128, 255], 3);
        expect(pixel(16, 56)).toEqual(bar);
      }
      render();
      const texture = projection._observer.media.texture;
      const uploads = projection.statistics.videoUploads;
      for (let i = 0; i < 5; i++) {
        render();
      }
      expect(projection.statistics.videoUploads).toBe(uploads);
      projection.flipY = true;
      render();
      expect(pixel(16, 40)).toEqualEpsilon([0, 0, 255, 255], 3);
      projection.opacity = 0;
      render();
      const original = pixel(16, 40);
      projection.opacity = 0.5;
      render();
      expect(pixel(16, 40)).toEqualEpsilon(
        original.map((v, i) => (i === 3 ? v : (v + [0, 0, 255][i]) / 2)),
        3,
      );
      const black = await video(32, 32, "black");
      projection.video = black.element;
      projection.opacity = 1;
      expect(projection.videoReady).toBe(false);
      await until(() => projection.projectionReady);
      expect(pixel()).toEqual([0, 0, 0, 255]);
      expect(texture.isDestroyed()).toBe(true);
      const current = projection._observer.media.texture;
      const cancel = spyOn(
        black.element,
        "cancelVideoFrameCallback",
      ).and.callThrough();
      scene.postProcessStages.remove(projection);
      projection = undefined;
      expect(current.isDestroyed()).toBe(true);
      expect(cancel).toHaveBeenCalled();
      expect(black.track.readyState).toBe("live");
      expect(floor.isDestroyed()).toBe(false);
    });

    it(`keeps video frozen while offscreen occluders move and coexists with analysis in ${globe ? "Globe" : "Planar"}`, async function () {
      setup(globe);
      const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
      const wall = await box(0, -5, 3, new Cartesian3(4, 1, 6));
      const fixture = await video(32, 32, "red");
      const original = pixel();
      const shadow = scene.shadowMap;
      shadow.enabled = true;
      const p = add(fixture.element, [floor, wall], {
        position: point(0, -10, 2),
        direction: vector(0, 1, 0),
        up: vector(0, 0, 1),
      });
      const analysis = scene.postProcessStages.add(
        new SceneGISViewshed({
          scene,
          world,
          position: point(0, -10, 2),
          direction: vector(0, 1, 0),
          up: vector(0, 0, 1),
          terrain: false,
          sources: [floor, wall],
          resolution: 32,
          distance: 100,
          visibleColor: Color.TRANSPARENT,
          hiddenColor: Color.TRANSPARENT,
        }),
      );
      await until(() => p.projectionReady && p.ready && analysis.ready);
      const sampleInput = probeProjectionInput(p);
      const unprojected = sampleInput(32, 32);
      expect(unprojected).not.toEqual([255, 0, 0, 255]);
      expect(pixel()).toEqual(unprojected);
      const uploads = p.statistics.videoUploads;
      wall.show = false;
      render();
      expect(pixel()).toEqualEpsilon([255, 0, 0, 255], 3);
      expect(p.statistics.videoUploads).toBe(uploads);
      expect(p._observer.depth.texture).not.toBe(
        analysis._observer.depth.texture,
      );
      expect(scene.shadowMap).toBe(shadow);
      expect(scene.frameState.camera).toBe(scene.camera);
      expect(original[3]).toBe(255);
      wall.show = true;
      const blocked = sampleInput(32, 32);
      expect(pixel()).toEqual(blocked);
      p.enabled = false;
      render();
      expect(p.status).toBe("disabled");
      expect(p._observer.media._resource._callback).toBeUndefined();
    });
  });

  it("shares a notification and texture per element and releases only the last binding", async function () {
    setup();
    const fixture = await video(32, 32, "red");
    const request = spyOn(
      fixture.element,
      "requestVideoFrameCallback",
    ).and.callThrough();
    const first = add(fixture.element, []);
    const second = add(fixture.element, [], {
      flipY: true,
      opacity: 0.5,
      position: point(1, 0, 10),
    });
    await until(() => first.projectionReady && second.projectionReady);
    const texture = first._observer.media.texture;
    expect(second._observer.media.texture).toBe(texture);
    expect(second._observer.depth).not.toBe(first._observer.depth);
    expect(request).toHaveBeenCalledTimes(1);
    expect(first.statistics.videoUploads + second.statistics.videoUploads).toBe(
      1,
    );
    const cancel = spyOn(
      fixture.element,
      "cancelVideoFrameCallback",
    ).and.callThrough();
    first.enabled = false;
    render();
    expect(cancel).not.toHaveBeenCalled();
    expect(second.projectionReady).toBe(true);
    second.enabled = false;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(texture.isDestroyed()).toBe(false);
    first.enabled = true;
    second.enabled = true;
    render();
    expect(request).toHaveBeenCalledTimes(2);
    const firstError = jasmine.createSpy("first"),
      secondError = jasmine.createSpy("second");
    first.errorEvent.addEventListener(firstError);
    second.errorEvent.addEventListener(secondError);
    fixture.element.dispatchEvent(new Event("error"));
    expect(firstError).toHaveBeenCalledTimes(1);
    expect(secondError).toHaveBeenCalledTimes(1);
    fixture.element.dispatchEvent(new Event("loadeddata"));
    expect(first.videoReady).toBe(false);
    fixture.element.dispatchEvent(new Event("loadstart"));
    render();
    expect(second.videoReady).toBe(true);
    first.image = new Image();
    render();
    expect(texture.isDestroyed()).toBe(false);
    expect(second.projectionReady).toBe(true);
    scene.postProcessStages.remove(first);
    expect(texture.isDestroyed()).toBe(false);
    scene.postProcessStages.remove(second);
    expect(texture.isDestroyed()).toBe(true);
    expect(fixture.track.readyState).toBe("live");
  });

  it("keeps an equivalent analysis paired until the capture frustum changes", async function () {
    setup();
    const fixture = await video(32, 32, "red");
    const first = add(fixture.element, []);
    const second = add(fixture.element, [], { depthBias: 0.5 });
    await until(() => first.projectionReady && second.projectionReady);
    const depth = first._observer.depth;
    expect(second._observer.depth).toBe(depth);
    second.distortion = { k1: -0.05 };
    render();
    const expanded = second._observer.depth;
    expect(expanded).not.toBe(depth);
    second.distortion = undefined;
    render();
    expect(expanded.isDestroyed()).toBe(true);
    expect(second._observer.depth).toBe(depth);
    const texture = second._observer.media.texture;
    scene.postProcessStages.remove(first);
    render();
    expect(second.projectionReady).toBe(true);
    expect(depth.isDestroyed()).toBe(false);
    expect(texture.isDestroyed()).toBe(false);
    scene.postProcessStages.remove(second);
    expect(depth.isDestroyed()).toBe(true);
    expect(texture.isDestroyed()).toBe(true);
  });

  it("switches the borrowed media and recovers from a failed image load", async function () {
    setup();
    const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
    const fixture = await video(32, 32, "red");
    const image = new Image();
    expect(() => add(undefined, [floor])).toThrowDeveloperError();
    expect(() =>
      add(fixture.element, [floor], { image }),
    ).toThrowDeveloperError();
    const stage = add(fixture.element, [floor]);
    await until(() => stage.projectionReady && stage.ready);
    const videoTexture = stage._observer.media.texture;
    const errors = jasmine.createSpy("image error");
    stage.errorEvent.addEventListener(errors);

    stage.image = image;
    expect(stage.video).toBeUndefined();
    expect(stage.imageReady).toBe(false);
    expect(stage.projectionReady).toBe(false);
    expect(() => (stage.image = fixture.element)).toThrowDeveloperError();
    expect(stage.image).toBe(image);
    expect(fixture.element.srcObject).toBe(fixture.stream);
    expect(fixture.track.readyState).toBe("live");
    image.src = "data:image/png;base64,AA==";
    await pollToPromise(() => stage.status === "error");
    expect(stage.projectionReady).toBe(false);
    expect(errors).toHaveBeenCalledTimes(1);

    image.src = imageUrl(16, 16, '<rect width="16" height="16" fill="lime"/>');
    await image.decode();
    await pollToPromise(() => !stage.error);
    await until(() => stage.projectionReady);
    expect(pixel()).toEqualEpsilon([0, 255, 0, 255], 3);
    expect(videoTexture.isDestroyed()).toBe(true);
    const imageTexture = stage._observer.media.texture;
    expect(stage.statistics.imageUploads).toBe(1);

    stage.video = fixture.element;
    image.dispatchEvent(new Event("error"));
    expect(errors).toHaveBeenCalledTimes(1);
    await until(() => stage.projectionReady);
    expect(stage.image).toBeUndefined();
    expect(stage.imageReady).toBe(false);
    expect(stage.videoReady).toBe(true);
    expect(pixel()).toEqualEpsilon([255, 0, 0, 255], 3);
    expect(stage.statistics.imageUploads).toBe(1);
    expect(stage.statistics.videoUploads).toBe(2);
    expect(imageTexture.isDestroyed()).toBe(true);
    const lastTexture = stage._observer.media.texture;
    scene.postProcessStages.remove(stage);
    expect(lastTexture.isDestroyed()).toBe(true);
    expect(fixture.track.readyState).toBe("live");
  });

  it("requests a render per new frame, skips duplicate uploads and cancels obsolete media callbacks", async function () {
    setup();
    const fixture = await video(32, 32, "red");
    const callbacks = [];
    const nativeRequest = fixture.element.requestVideoFrameCallback.bind(
      fixture.element,
    );
    spyOn(fixture.element, "requestVideoFrameCallback").and.callFake(
      (callback) => {
        callbacks.push(callback);
        return nativeRequest(callback);
      },
    );
    add(fixture.element, []);
    await until(() => projection.videoReady);
    const uploads = projection.statistics.videoUploads;
    const request = spyOn(scene, "requestRender").and.callThrough();
    const framePresented = new Promise((resolve) => nativeRequest(resolve));
    const playing = fixture.element.play();
    fixture.context.fillStyle = "blue";
    fixture.context.fillRect(0, 0, 32, 32);
    fixture.track.requestFrame();
    await playing;
    await framePresented;
    fixture.element.pause();
    expect(request).toHaveBeenCalled();
    expect(projection.statistics.videoUploads).toBe(uploads);
    render();
    expect(projection.statistics.videoUploads).toBe(uploads + 1);
    for (let i = 0; i < 5; i++) {
      render();
    }
    expect(projection.statistics.videoUploads).toBe(uploads + 1);
    const obsolete = callbacks[callbacks.length - 1];
    const second = await video(16, 16, "black");
    projection.video = second.element;
    await until(() => projection.videoReady);
    const currentUploads = projection.statistics.videoUploads;
    obsolete();
    render();
    expect(projection.statistics.videoUploads).toBe(currentUploads);
    const owner = projection._observer.media;
    scene.postProcessStages.remove(projection);
    projection = undefined;
    expect(owner.isDestroyed()).toBe(true);
    expect(() => obsolete()).not.toThrow();
    expect(fixture.track.readyState).toBe("live");
    expect(second.track.readyState).toBe("live");
  });

  it("invalidates callbacks and texture dimensions when the same video element changes stream", async function () {
    setup();
    const first = await video(32, 32, "red");
    const callbacks = [];
    const request = first.element.requestVideoFrameCallback.bind(first.element);
    spyOn(first.element, "requestVideoFrameCallback").and.callFake(
      (callback) => {
        callbacks.push(callback);
        return request(callback);
      },
    );
    add(first.element, []);
    await until(() => projection.videoReady);
    const oldTexture = projection._observer.media.texture;
    const obsolete = callbacks[callbacks.length - 1];
    const second = await video(64, 32, "blue");
    first.element.srcObject = second.stream;
    const playing = first.element.play();
    second.track.requestFrame();
    await playing;
    await until(
      () =>
        projection.videoReady &&
        projection._observer.media.texture.width === 64,
    );
    first.element.pause();
    expect(oldTexture.isDestroyed()).toBe(true);
    expect(projection.video).toBe(first.element);
    const currentCallback = projection._observer.media._resource._callback;
    obsolete();
    expect(projection._observer.media._resource._callback).toBe(
      currentCallback,
    );
    expect(projection.error).toBeUndefined();
  });

  it("defines transparent foreground as a display overlay and preserves the scene outside projection", async function () {
    setup();
    const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
    const glass = await box(0, 0, 3, new Cartesian3(8, 8, 1));
    glass.color = Color.BLUE.withAlpha(0.5);
    const fixture = await video(32, 32, "red");
    add(fixture.element, [floor, glass]);
    await until(() => projection.projectionReady && projection.ready);
    expect(pixel()).toEqualEpsilon([255, 0, 0, 255], 3);
    projection.setView({
      position: point(100, 0, 10),
      direction: vector(0, 0, -1),
      up: vector(0, 1, 0),
    });
    render();
    const outside = pixel();
    projection.enabled = false;
    render();
    expect(pixel()).toEqual(outside);
    expect(outside).not.toEqual([255, 0, 0, 255]);
  });

  it("invalidates seeking and source reload, reports media errors and validates bindings", async function () {
    setup();
    const element = document.createElement("video");
    element.muted = true;
    media.push({ element });
    element.src = "./Data/Videos/big-buck-bunny-trailer-small.webm";
    add(element, []);
    expect(projection.videoReady).toBe(false);
    await until(() => projection.videoReady);
    const errors = jasmine.createSpy("mediaError");
    projection.errorEvent.addEventListener(errors);
    element.currentTime = 1;
    render();
    expect(projection.videoReady).toBe(false);
    await until(() => !element.seeking && projection.videoReady);
    const uploads = projection.statistics.videoUploads;
    render();
    render();
    expect(projection.statistics.videoUploads).toBe(uploads);
    element.load();
    render();
    expect(projection.videoReady).toBe(false);
    await until(() => projection.videoReady);
    element.dispatchEvent(new Event("error"));
    expect(projection.status).toBe("error");
    expect(errors).toHaveBeenCalledTimes(1);
    expect(() => {
      projection.video = {};
    }).toThrowDeveloperError();
    expect(projection.video).toBe(element);
    expect(() => {
      projection.opacity = 2;
    }).toThrowDeveloperError();
    expect(() => {
      projection.flipY = 1;
    }).toThrowDeveloperError();
    const otherWorld = new Globe();
    expect(() =>
      add(element, [], { world: otherWorld }),
    ).toThrowDeveloperError();
    otherWorld.destroy();
  });

  it("supports Brown-Conrady radial distortion, expands capture coverage and blocks fold-back ghosting", async function () {
    setup(false);
    if (scene.environmentEffects) {
      scene.environmentEffects.enabled = false;
    }
    // View a [-16, 16] floor region from z=16 so both expanded barrel edges and fold-back rays are visible.
    scene.camera.setView({
      destination: point(0, 0, 16),
      orientation: {
        direction: vector(0, 0, -1),
        up: vector(0, 1, 0),
      },
    });
    const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "rgb(255, 0, 0)";
    ctx.fillRect(0, 0, 32, 32);
    const img = new Image();
    img.src = canvas.toDataURL("image/png");
    await img.decode();

    const nominalAngle = 2 * Math.atan(0.6);
    add(undefined, [floor], {
      video: undefined,
      image: img,
      position: point(0, 0, 10),
      horizontalAngle: nominalAngle,
      verticalAngle: nominalAngle,
      distortion: { k1: 0, k2: 0 },
    });
    await until(() => projection.projectionReady && projection.ready);
    expect(projection.distortion).toEqual({ k1: 0, k2: 0 });

    // Screen x=32 -> world x=0; x=46 -> world x=+7.0 (x_n=0.70 > 0.6); x=56 -> world x=+12.0 (x_n=1.20 fold-back).
    expect(pixel(32, 32)).toEqualEpsilon([255, 0, 0, 255], 3);
    const outsidePinhole = pixel(46, 32);
    expect(outsidePinhole).not.toEqual([255, 0, 0, 255]);

    projection.distortion = { k1: -0.35, k2: 0 };
    expect(projection.distortion).toEqual({ k1: -0.35, k2: 0 });
    expect(projection.analysisReady).toBe(false);
    await until(() => projection.projectionReady && projection.ready);

    // Center remains projected; x_n=0.70 maps to x_d=0.580 < 0.60 and becomes red via expanded capture frustum.
    expect(pixel(32, 32)).toEqualEpsilon([255, 0, 0, 255], 3);
    expect(pixel(46, 32)).toEqualEpsilon([255, 0, 0, 255], 3);
    // x_n=1.20 exceeds monotonic limit (r^2=1.44 > 0.905) and must NOT fold back into red.
    expect(pixel(56, 32)).not.toEqual([255, 0, 0, 255]);

    // setView({ distortion }) updates and validates finite numbers.
    projection.setView({
      position: point(0, 0, 10),
      direction: vector(0, 0, -1),
      up: vector(0, 1, 0),
      distortion: { k1: -0.2, k2: 0.05 },
    });
    expect(projection.distortion).toEqual({ k1: -0.2, k2: 0.05 });
    expect(() => {
      projection.distortion = { k1: Number.NaN };
    }).toThrowDeveloperError();
    expect(() => {
      projection.distortion = "invalid";
    }).toThrowDeveloperError();
  });

  it("supports edge feathering and viewCamera flyTo with projector fallback", async function () {
    setup(false);
    if (scene.environmentEffects) {
      scene.environmentEffects.enabled = false;
    }
    const floor = await box(0, 0, -0.2, new Cartesian3(50, 50, 0.2));
    floor.color = Color.BLUE;
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "rgb(255, 0, 0)";
    ctx.fillRect(0, 0, 32, 32);
    const img = new Image();
    img.src = canvas.toDataURL("image/png");
    await img.decode();

    add(undefined, [floor], {
      video: undefined,
      image: img,
      position: point(0, 0, 10),
      horizontalAngle: Math.PI / 2,
      verticalAngle: Math.PI / 2,
      feather: 0,
    });
    await until(() => projection.projectionReady && projection.ready);
    // Near the right border (x=61, uv.x ~ 0.96), zero feather renders full red.
    expect(pixel(32, 32)).toEqualEpsilon([255, 0, 0, 255], 3);
    const sharpEdge = pixel(61, 32);
    expect(sharpEdge[0]).toBeGreaterThan(240);

    projection.feather = 0.25;
    render();
    const featheredCenter = pixel(32, 32);
    const featheredEdge = pixel(61, 32);
    expect(featheredCenter[0]).toBeGreaterThan(240);
    // Feathered border blends toward the underlying scene rather than full red.
    expect(featheredEdge[0]).toBeLessThan(sharpEdge[0] - 40);

    // Without viewCamera, flyTo falls back to the projector camera pose & FOV
    // and records the original camera pose & FOV for restoreView().
    const origPos = point(20, 20, 30);
    const origFov = Math.PI / 4;
    scene.camera.setView({
      destination: origPos,
      orientation: { direction: vector(0, 0, -1), up: vector(0, 1, 0) },
    });
    scene.camera.frustum.fov = origFov;
    expect(projection.hasSavedView).toBe(false);
    expect(projection.restoreView({ duration: 0 })).toBe(false);

    projection.flyTo({ duration: 0 });
    expect(projection.hasSavedView).toBe(true);
    expect(
      Cartesian3.distance(scene.camera.positionWC, point(0, 0, 10)),
    ).toBeLessThan(1e-4);
    expect(scene.camera.frustum.fov).toEqualEpsilon(Math.PI / 2, 1e-6);

    // With viewCamera configured, a second flyTo targets viewCamera pose & FOV without
    // invalidating coverage or overwriting the original pre-entry saved camera state.
    const viewPos = point(0, -4, 14);
    const viewDir = Cartesian3.normalize(vector(0, 0.3, -1), new Cartesian3());
    const viewUp = vector(0, 1, 0);
    const viewFov = (78 * Math.PI) / 180;
    projection.viewCamera = {
      position: viewPos,
      direction: viewDir,
      up: viewUp,
      fov: viewFov,
    };
    expect(projection.analysisReady).toBe(true);
    expect(
      Cartesian3.distance(projection.viewCamera.position, viewPos),
    ).toBeLessThan(1e-6);
    expect(projection.viewCamera.fov).toEqualEpsilon(viewFov, 1e-6);

    const onComplete = jasmine.createSpy("flyComplete");
    projection.flyTo({ duration: 0, complete: onComplete });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(Cartesian3.distance(scene.camera.positionWC, viewPos)).toBeLessThan(
      1e-4,
    );
    expect(scene.camera.frustum.fov).toEqualEpsilon(viewFov, 1e-6);

    // restoreView brings back the original pre-entry position and FOV, then clears saved state.
    const onRestore = jasmine.createSpy("restoreComplete");
    expect(projection.restoreView({ duration: 0, complete: onRestore })).toBe(
      true,
    );
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(projection.hasSavedView).toBe(false);
    expect(Cartesian3.distance(scene.camera.positionWC, origPos)).toBeLessThan(
      1e-4,
    );
    expect(scene.camera.frustum.fov).toEqualEpsilon(origFov, 1e-6);
    expect(projection.restoreView({ duration: 0 })).toBe(false);

    // restoreView({ restorePose: false }) restores only FOV in place.
    projection.flyTo({ duration: 0 });
    expect(scene.camera.frustum.fov).toEqualEpsilon(viewFov, 1e-6);
    expect(projection.restoreView({ duration: 0, restorePose: false })).toBe(
      true,
    );
    expect(Cartesian3.distance(scene.camera.positionWC, viewPos)).toBeLessThan(
      1e-4,
    );
    expect(scene.camera.frustum.fov).toEqualEpsilon(origFov, 1e-6);

    expect(() => {
      projection.feather = 0.6;
    }).toThrowDeveloperError();
    expect(() => {
      projection.viewCamera = {
        position: point(0, 0, 10),
        direction: vector(0, 0, -1),
        up: vector(0, 0, -1),
      };
    }).toThrowDeveloperError();
    expect(() => {
      projection.flyTo({ duration: -1 });
    }).toThrowDeveloperError();
    expect(() => {
      projection.restoreView({ duration: -1 });
    }).toThrowDeveloperError();
  });
});
