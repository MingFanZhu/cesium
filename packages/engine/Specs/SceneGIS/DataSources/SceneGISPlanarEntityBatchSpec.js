import {
  BoundingSphere,
  Cartesian3,
  Color,
  DistanceDisplayCondition,
  JulianDate,
  PolygonHierarchy,
} from "@cesium/core";
import {
  _SceneGISPlanarAreaVisualizer as AreaVisualizer,
  _SceneGISPlanarPolygonVisualizer as PolygonVisualizer,
  _SceneGISPlanarPolylineVisualizer as PolylineVisualizer,
  _SceneGISPlanarRouteVisualizer as RouteVisualizer,
  _SceneGISPlanarSolidVisualizer as SolidVisualizer,
  BoundingSphereState,
  CallbackProperty,
  CheckerboardMaterialProperty,
  EntityCollection,
  HeightReference,
  PrimitiveCollection,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarExtent,
  SceneGISPlanarGroundPrimitive,
  SceneGISPlanarPrimitive,
  SceneGISPlanarWorld,
  SceneTransforms,
} from "../../../index.js";
import createCanvas from "../../../../../Specs/createCanvas.js";
import createScene from "../../../../../Specs/createScene.js";

describe("SceneGIS/DataSources/SceneGISPlanarEntityBatch", function () {
  const time = JulianDate.fromIso8601("2026-12-16T00:00:00Z");
  let world, scene, entities, target, visualizer;
  function ring(x) {
    return [
      new Cartesian3(x - 6, -6, 4),
      new Cartesian3(x + 6, -6, 4),
      new Cartesian3(x + 6, 6, 4),
      new Cartesian3(x - 6, 6, 4),
    ];
  }
  beforeEach(function () {
    world = new SceneGISPlanarWorld({
      coordinateSystem: new SceneGISPlanarCoordinateSystem({
        extent: new SceneGISPlanarExtent({
          minimumX: -100000,
          minimumY: -100000,
          maximumX: 100000,
          maximumY: 100000,
        }),
      }),
      maximumLevel: 0,
      baseColor: Color.BLACK,
    });
    scene = createScene({ canvas: createCanvas(128, 128), scene3DOnly: true });
    scene._initializeWorld(world);
    scene.camera.setView({
      destination: new Cartesian3(0, 0, 70),
      orientation: {
        direction: new Cartesian3(0, 0, -1),
        up: Cartesian3.UNIT_Y,
      },
    });
    scene.camera.frustum.near = 0.1;
    entities = new EntityCollection();
    target = scene.primitives.add(
      new PrimitiveCollection({ destroyPrimitives: false }),
    );
  });
  afterEach(function () {
    visualizer?.destroy();
    visualizer = undefined;
    expect(target.length).toBe(0);
    scene.destroyForSpecs();
  });
  function start(Type) {
    visualizer = new Type(world, scene, entities, target);
  }
  function draw() {
    visualizer.update(time);
    scene.renderForSpecs(time);
  }
  function pick(x, z) {
    return scene.pick(
      SceneTransforms.worldToWindowCoordinates(scene, new Cartesian3(x, 0, z)),
      1,
      1,
    )?.id;
  }
  function addPolygon(x, options = {}) {
    return entities.add({
      polygon: { hierarchy: ring(x), height: 4, ...options },
    });
  }
  [false, true].forEach(function (ground) {
    [false, true].forEach(function (line) {
      const name = line ? "polyline" : "polygon";
      it(`shares actual ${name} draws and keeps instance attributes independent (ground=${ground})`, function () {
        start(line ? PolylineVisualizer : PolygonVisualizer);
        function add(x, material) {
          const style = {
            material,
            distanceDisplayCondition: new DistanceDisplayCondition(0, 500),
          };
          return line
            ? entities.add({
                polyline: {
                  ...style,
                  width: 6,
                  positions: [
                    new Cartesian3(x - 6, 0, 4),
                    new Cartesian3(x + 6, 0, 4),
                  ],
                  clampToGround: ground,
                },
              })
            : addPolygon(x, {
                ...style,
                heightReference: ground
                  ? HeightReference.CLAMP_TO_GROUND
                  : HeightReference.NONE,
              });
        }
        const a = add(-15, Color.RED);
        const b = add(15, Color.BLUE);
        const z = ground ? 0 : 4;
        draw();
        expect(target.length).toBe(1);
        const primitive = target.get(0);
        expect(primitive).toBeInstanceOf(
          ground ? SceneGISPlanarGroundPrimitive : SceneGISPlanarPrimitive,
        );
        const commands = scene.frameState.commandList.filter(
          (c) => c.owner === primitive || c.owner === primitive._current,
        );
        expect(commands.length).toBe(ground && !line ? 2 : 1);
        const va = primitive._current._va[0];
        expect(primitive._current._va.length).toBe(1);
        expect(pick(-15, z)).toBe(a);
        expect(pick(15, z)).toBe(b);
        const sphere = new BoundingSphere();
        expect(visualizer.getBoundingSphere(b, sphere)).toBe(
          BoundingSphereState.DONE,
        );
        expect(sphere.center.x).toBeCloseTo(15, 4);
        a.show = false;
        b[name].material = Color.LIME;
        draw();
        const pixel = SceneTransforms.worldToDrawingBufferCoordinates(
          scene,
          new Cartesian3(15, 0, z),
        );
        const rgba = scene.context.readPixels({
          x: Math.floor(pixel.x),
          y: scene.drawingBufferHeight - 1 - Math.floor(pixel.y),
          width: 1,
          height: 1,
        });
        expect(rgba[1]).toBeGreaterThan(100);
        expect(rgba[2]).toBeLessThan(50);
        expect(visualizer.getBoundingSphere(a, sphere)).toBe(
          BoundingSphereState.FAILED,
        );
        expect(pick(-15, z)).toBeUndefined();
        expect(pick(15, z)).toBe(b);
        expect(
          Array.from(primitive.getGeometryInstanceAttributes(b).color),
        ).toEqual([0, 255, 0, 255]);
        const condition = new DistanceDisplayCondition(0, 1);
        b[name].distanceDisplayCondition = new CallbackProperty(
          () => condition,
          false,
        );
        a.show = true;
        draw();
        expect(pick(-15, z)).toBe(a);
        expect(pick(15, z)).toBeUndefined();
        condition.far = 500;
        draw();
        expect(pick(15, z)).toBe(b);
        expect(target.get(0)).toBe(primitive);
        expect(primitive._current._va[0]).toBe(va);
        entities.remove(a);
        draw();
        expect(primitive.isDestroyed()).toBeTrue();
        expect(pick(-15, z)).toBeUndefined();
        expect(pick(15, z)).toBe(b);
      });
    });
  });

  it("keeps overlapping ground picks in order across a hidden member and rebuild", function () {
    start(PolygonVisualizer);
    const ground = { heightReference: HeightReference.CLAMP_TO_GROUND };
    const a = addPolygon(0, { ...ground, material: Color.RED });
    const b = addPolygon(0, { ...ground, material: Color.BLUE });
    draw();
    expect(target.length).toBe(1);
    expect(pick(0, 0)).toBe(b);
    b.show = false;
    addPolygon(15, ground);
    draw();
    expect(target.length).toBe(1);
    expect(pick(0, 0)).toBe(a);
    b.show = true;
    draw();
    expect(pick(0, 0)).toBe(b);
    entities.remove(b);
    const replacement = entities.add({
      id: b.id,
      polygon: { hierarchy: ring(-15), ...ground },
    });
    draw();
    expect(visualizer.getBoundingSphere(b, new BoundingSphere())).toBe(
      BoundingSphereState.FAILED,
    );
    expect(pick(-15, 0)).toBe(replacement);
    expect(pick(0, 0)).toBe(a);
  });

  it("isolates changing geometry, caps batches and preserves unrelated regions during edits", function () {
    start(PolygonVisualizer);
    const local = Array.from({ length: 257 }, (_, i) => addPolygon(i));
    addPolygon(12000);
    addPolygon(12030);
    let x = -15;
    addPolygon(x, {
      hierarchy: new CallbackProperty(
        () => new PolygonHierarchy(ring(x)),
        false,
      ),
    });
    visualizer.update(time);
    expect(target.length).toBe(4);
    const first = target.get(0);
    const distant = target.get(2);
    const dynamic = target.get(3);
    expect(first._batch.instances.length).toBe(256);
    x = -20;
    visualizer.update(time);
    expect(dynamic.isDestroyed()).toBeTrue();
    expect(first.isDestroyed()).toBeFalse();
    local[0].polygon.hierarchy = ring(4);
    visualizer.update(time);
    expect(first.isDestroyed()).toBeTrue();
    expect(distant.isDestroyed()).toBeFalse();
    expect(target.length).toBe(4);
  });

  it("publishes fill and outline atomically and retries a failed replacement", function () {
    start(PolygonVisualizer);
    const a = addPolygon(-15, { outline: true, outlineWidth: 3 });
    const b = addPolygon(15, { outline: true, outlineWidth: 3 });
    draw();
    const fill = target.get(0);
    const outline = target.get(1);
    expect(target.length).toBe(2);
    expect(pick(-15, 4)).toBe(a);
    expect(pick(9, 4)).toBe(b);
    let count = 0;
    const stop = target.primitiveAdded.addEventListener(() => {
      if (++count === 2) {
        throw new Error("insertion failed");
      }
    });
    b.polygon.hierarchy = ring(20);
    expect(() => visualizer.update(time)).toThrowError("insertion failed");
    stop();
    expect(target.length).toBe(2);
    expect(target.get(0)).toBe(fill);
    expect(target.get(1)).toBe(outline);
    draw();
    expect(fill.isDestroyed()).toBeTrue();
    expect(outline.isDestroyed()).toBeTrue();
    expect(pick(20, 4)).toBe(b);
  });

  it("isolates animated texture rotation from static geometry", function () {
    start(PolygonVisualizer);
    addPolygon(-15);
    addPolygon(15);
    let angle = 0;
    addPolygon(0, { stRotation: new CallbackProperty(() => angle, false) });
    draw();
    expect(target.length).toBe(2);
    const fixed = target.get(0);
    const rotating = target.get(1);
    angle = 0.5;
    draw();
    expect(target.get(0)).toBe(fixed);
    expect(rotating.isDestroyed()).toBeTrue();
  });

  it("groups equivalent native materials and splits diverging uniforms", function () {
    start(PolygonVisualizer);
    const a = addPolygon(-15, { material: new CheckerboardMaterialProperty() });
    const b = addPolygon(15, { material: new CheckerboardMaterialProperty() });
    draw();
    expect(target.length).toBe(1);
    const material = target.get(0).appearance.material;
    b.polygon.material.evenColor = Color.BLUE;
    draw();
    expect(target.length).toBe(2);
    expect(material.isDestroyed()).toBeTrue();
    expect(pick(-15, 4)).toBe(a);
    expect(pick(15, 4)).toBe(b);
    b.polygon.material = new CheckerboardMaterialProperty();
    draw();
    expect(target.length).toBe(1);
    expect(pick(-15, 4)).toBe(a);
    expect(pick(15, 4)).toBe(b);
  });

  [
    ["box", SolidVisualizer],
    ["ellipse", AreaVisualizer],
    ["corridor", RouteVisualizer],
  ].forEach(function ([name, Type]) {
    it(`batches ${name} and preserves the original pick ids`, function () {
      start(Type);
      const pair = [-15, 15].map((x) =>
        entities.add({
          position: new Cartesian3(x, 0, 5),
          [name]:
            name === "box"
              ? { dimensions: new Cartesian3(10, 8, 6) }
              : name === "ellipse"
                ? { semiMajorAxis: 6, semiMinorAxis: 4, height: 4 }
                : {
                    positions: [
                      new Cartesian3(x - 6, 0, 0),
                      new Cartesian3(x + 6, 0, 0),
                    ],
                    width: 8,
                    height: 4,
                  },
        }),
      );
      draw();
      expect(target.length).toBe(1);
      expect(pick(-15, 4)).toBe(pair[0]);
      expect(pick(15, 4)).toBe(pair[1]);
    });
  });
});
