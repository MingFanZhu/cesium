import {
  BoundingSphere,
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  Matrix4,
} from "@cesium/core";
import {
  PerInstanceColorAppearance,
  Primitive,
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneTransforms,
} from "../../../../index.js";
import createCanvas from "../../../../../../Specs/createCanvas.js";
import createScene from "../../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../../Specs/pollToPromise.js";
import createPagedSceneFixture from "./createPagedSceneFixture.js";

describe("SceneGIS/Scene/SceneGISGaussianPagedPrimitive/Appearance", function () {
  it("uses owned color, validates falloff on construction and assignment, and wakes only while shown", function () {
    const wake = jasmine.createSpy("requestRender");
    const options = {
      url: "entry.json",
      modelMatrix: Matrix4.IDENTITY,
      requestRender: wake,
    };
    const defaults = new SceneGISGaussianPagedPrimitive(options);
    expect(defaults.color).toEqual(Color.WHITE);
    expect(defaults.color).not.toBe(Color.WHITE);
    expect(defaults.falloff).toBe(1);
    expect(defaults.boundingSphere).toBeUndefined();
    defaults.destroy();
    const color = Color.CORAL.withAlpha(0.6);
    const primitive = new SceneGISGaussianPagedPrimitive({
      ...options,
      color,
      falloff: 2,
    });
    expect(primitive.color).toEqual(color);
    expect(primitive.color).not.toBe(color);
    color.red = 0.1;
    expect(primitive.color.red).toBe(Color.CORAL.red);
    primitive.color = color;
    primitive.falloff = 0.5;
    expect(wake).toHaveBeenCalledTimes(2);
    color.alpha = 0.2;
    expect(primitive.color.alpha).toBe(0.6);
    expect(primitive.falloff).toBe(0.5);
    for (const value of [0, -1, Infinity, NaN, null, "1"]) {
      expect(
        () =>
          new SceneGISGaussianPagedPrimitive({ ...options, falloff: value }),
      ).toThrowDeveloperError();
      expect(() => {
        primitive.falloff = value;
      }).toThrowDeveloperError();
    }
    expect(() => {
      primitive.color = undefined;
    }).toThrowDeveloperError();
    expect(primitive.falloff).toBe(0.5);
    primitive.show = false;
    wake.calls.reset();
    primitive.color = Color.GREEN;
    primitive.falloff = 1;
    expect(wake).not.toHaveBeenCalled();
    primitive.destroy();
  });

  it("shades and picks one published root with the same opacity and falloff", async function () {
    const scene = createScene({
      canvas: createCanvas(128, 128),
      scene3DOnly: true,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      msaaSamples: 1,
    });
    const root = new Uint32Array(8);
    new Float32Array(root.buffer, 0, 3).set([1.5, 3, 1.5]);
    root[3] = 0xe0080200;
    root[4] = 0xc000ae66;
    root[5] = 0x00ffae66;
    root[6] = 0x75ffffff;
    root[7] = 0xffffffff;
    const { url, release } = await createPagedSceneFixture([root]);
    try {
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
      scene.world.show = false;
      scene.environmentEffects.enabled = false;
      scene.backgroundColor = Color.BLACK;
      scene.logarithmicDepthBuffer = false;
      scene.postProcessStages.fxaa.enabled = false;
      scene.pickTranslucentDepth = true;
      const placement = Matrix4.fromTranslation(
        new Cartesian3(20000000, -30000000, 200),
      );
      const point = (x, y, z) =>
        Matrix4.multiplyByPoint(
          placement,
          new Cartesian3(x, y, z),
          new Cartesian3(),
        );
      scene.camera.setView({
        destination: point(1.5, -5, 1.5),
        orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
      });
      scene.camera.frustum.fov = 0.75;
      scene.camera.frustum.near = 0.1;
      scene.camera.frustum.far = 35;
      const plate = scene.primitives.add(
        new Primitive({
          asynchronous: false,
          geometryInstances: new GeometryInstance({
            geometry: BoxGeometry.fromDimensions({
              dimensions: new Cartesian3(20, 0.25, 20),
              vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
            }),
            modelMatrix: Matrix4.fromTranslation(point(1.5, 10, 1.5)),
            attributes: {
              color: ColorGeometryInstanceAttribute.fromColor(Color.BLACK),
            },
          }),
          appearance: new PerInstanceColorAppearance({
            flat: true,
            translucent: false,
          }),
        }),
      );
      const p = scene.primitives.add(
        new SceneGISGaussianPagedPrimitive({
          url,
          modelMatrix: placement,
          maximumSelectedSplats: 1,
          requestRender: () => scene.requestRender(),
        }),
      );
      expect(p.boundingSphere).toBeUndefined();
      scene.renderForSpecs();
      await pollToPromise(
        () => {
          if (p.error) {
            throw p.error;
          }
          return p.boundingSphere !== undefined;
        },
        { timeout: 12000 },
      );
      expect(p.ready).toBeFalse();
      expect(p.boundingSphere.radius).toBeGreaterThan(0);
      const center = point(1.5, 3, 1.5);
      expect(
        Cartesian3.distance(p.boundingSphere.center, center),
      ).toBeLessThanOrEqual(p.boundingSphere.radius);
      await pollToPromise(
        () => {
          scene.renderForSpecs();
          if (p.error) {
            throw p.error;
          }
          return (
            p.settled && plate.ready && !scene.defaultView._cameraStartFired
          );
        },
        { timeout: 12000 },
      );
      const sphere = BoundingSphere.clone(p.boundingSphere);
      expect(p.boundingSphere).not.toBe(p._gpu.command.boundingVolume);
      const translation = new Cartesian3(16, -8, 1);
      p.modelMatrix = Matrix4.multiplyByTranslation(
        placement,
        translation,
        new Matrix4(),
      );
      expect(p.boundingSphere.center).toEqual(
        Cartesian3.add(sphere.center, translation, new Cartesian3()),
      );
      expect(p.boundingSphere.radius).toBe(sphere.radius);
      p.modelMatrix = placement;
      scene.renderForSpecs();
      scene.renderForSpecs();
      const restingFrame = scene.frameState.frameNumber;
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBe(restingFrame);

      const position = SceneTransforms.worldToWindowCoordinates(scene, center);
      const centerPixel = new Cartesian2(
        Math.floor(position.x),
        Math.floor(position.y),
      );
      const edgePixel = new Cartesian2(centerPixel.x + 22, centerPixel.y);
      const read = ({ x, y }) => [
        ...scene.context.readPixels({
          x,
          y: scene.drawingBufferHeight - y - 1,
          width: 1,
          height: 1,
        }),
      ];
      const depth = (px) => {
        const hit = scene.pickPosition(px);
        expect(hit).toBeDefined();
        return hit.y - placement[13];
      };
      const target = p._gpu.command.shaderProgram;
      const pool = p._gpu.texture;
      const baseline = p.statistics;
      const sourceImage = scene.context.readPixels();
      const source = read(centerPixel);
      const defaultEdge = read(edgePixel)[0];
      expect(source[0]).toBeGreaterThan(230);
      expect(defaultEdge).toBeGreaterThan(70);
      expect(depth(edgePixel)).toEqualEpsilon(3, 0.12);

      p.color = Color.LIME;
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBeGreaterThan(restingFrame);
      const green = read(centerPixel);
      expect(green.slice(0, 3)).toEqual([0, source[1], 0]);
      p.color = Color.WHITE.withAlpha(0.5);
      scene.renderForSpecs();
      const half = Math.pow(0.5, 1 / scene.gamma);
      expect(read(centerPixel)[0]).toEqualEpsilon(source[0] * half, 1);
      p.color = Color.WHITE;
      p.falloff = 0.5;
      scene.renderForSpecs();
      expect(read(centerPixel)).toEqual(source);
      expect(read(edgePixel)[0]).toBeGreaterThan(defaultEdge + 35);
      p.falloff = 2;
      scene.renderForSpecs();
      expect(read(centerPixel)[0]).toEqualEpsilon(source[0], 2);
      expect(read(edgePixel)[0]).toBe(0);
      expect(depth(edgePixel)).toEqualEpsilon(9.875, 0.12);
      expect(depth(centerPixel)).toEqualEpsilon(3, 0.12);
      p.falloff = Number.MAX_VALUE;
      scene.renderForSpecs();
      expect(p.falloff).toBe(Number.MAX_VALUE);
      expect(read(edgePixel)[0]).toBe(0);
      p.falloff = 2;
      p.color = Color.WHITE.withAlpha(0);
      scene.renderForSpecs();
      expect(read(centerPixel)[0]).toBe(0);
      expect(depth(centerPixel)).toEqualEpsilon(9.875, 0.12);
      p.color = Color.WHITE;
      p.falloff = 1;
      scene.renderForSpecs();
      expect(scene.context.readPixels()).toEqual(sourceImage);
      expect(p.boundingSphere).toEqual(sphere);
      expect(p._gpu.texture).toBe(pool);
      expect(p._gpu.command.shaderProgram).toBe(target);
      for (const key of [
        "activeCount",
        "attributeUploadBytes",
        "collectionVersion",
        "orderVersion",
        "indexUploadBytes",
        "evaluations",
        "responses",
        "responseBytes",
      ]) {
        expect(p.statistics[key]).withContext(key).toBe(baseline[key]);
      }
      const restoredFrame = scene.frameState.frameNumber;
      scene.renderForSpecs();
      expect(scene.frameState.frameNumber).toBe(restoredFrame);
      expect(scene.primitives.remove(p)).toBeTrue();
      expect(p.boundingSphere).toBeUndefined();
    } finally {
      release();
      scene.destroyForSpecs();
    }
  });
});
