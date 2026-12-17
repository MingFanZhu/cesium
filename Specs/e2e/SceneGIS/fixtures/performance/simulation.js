import * as C from "/Build/CesiumUnminified/index.js";
import { setup } from "./measure.js";
import { atmosphere } from "./city.js";
const V = C.Cartesian3;
export default async function simulation({ frames, world = "planar" }) {
  const { viewer, scene, sample, report, render, until, close } = setup(world);
  const M = C.Matrix4;
  const modelMatrix =
    world === "planar"
      ? M.IDENTITY
      : C.Transforms.eastNorthUpToFixedFrame(V.fromDegrees(30, 32, 100));
  const vector = (v) => M.multiplyByPointAsVector(modelMatrix, v, new V());
  const point = (v) => M.multiplyByPoint(modelMatrix, v, new V());
  const controllers = [];
  try {
    scene.highDynamicRange = true;
    scene.camera.setView({
      destination: point(new V(0, -3, 1.8)),
      orientation: {
        direction: vector(V.normalize(new V(0, 3, -1.6), new V())),
        up: vector(V.UNIT_Z),
      },
    });
    scene.camera.frustum.near = 0.1;
    const effects = atmosphere(viewer, world, controllers);
    render();
    await until(() => effects.ready);
    const add = (value) => scene.primitives.add(value);
    const water = add(
      new C.SceneGISWaterSurface({
        modelMatrix,
        polygonHierarchy: new C.PolygonHierarchy([
          new V(-10, 0.6, 0),
          new V(10, 0.6, 0),
          new V(10, 15, 0),
          new V(-10, 15, 0),
        ]),
        waveAmplitude: 0.05,
        reflections: true,
      }),
    );
    const fluid = add(
      new C.SceneGISFluidPrimitive({
        modelMatrix,
        maximumParticles: 256,
        initialParticles: 256,
        initialDimensions: new V(8, 8, 4),
        initialMinimum: new V(-0.35, -0.35, 0.05),
        particleSpacing: 0.1,
        paused: false,
        sprayIntensity: 0.5,
        reflections: true,
        resolutionScale: 0.5,
      }),
    );
    const wind = add(
      new C.SceneGISWindSimulation({
        modelMatrix,
        dimensions: new V(32, 32, 8),
        cellSize: 1,
        windSpeed: 1,
      }),
    );
    const particles = add(
      new C.SceneGISGpuParticleSystem({
        modelMatrix,
        maximumParticles: 512,
        initialParticles: 64,
        emissionRate: 64,
        boundingSphere: new C.BoundingSphere(V.ZERO, 6),
        simulationShader: `
    void initializeParticle(inout SceneGISParticle p) {
      p.velocity=vec3(sceneGISParticleRandom(p.seed,0.0),0.0,0.7);
      p.life=2.0;
      p.size=vec2(3.0);
      p.color=vec4(1.0,0.75,0.4,0.8);
    }
    void updateParticle(inout SceneGISParticle p,float dt) {
      p.position+=p.velocity*dt;
    }`,
      }),
    );
    const weather = add(
      new C.SceneGISWeather({
        mode: world,
        scene,
        environmentEffects: effects,
        type: "rain",
        quality: "low",
        intensity: 0.5,
        transitionDuration: 0,
      }),
    );
    // Observe the commands that reached the Context after all derivations.
    const origin = V.clone(scene.camera.position);
    const shift = vector(new V(0.01, 0, 0));
    const programs = new Map();
    const drawn = new Set();
    const context = scene.context;
    const draw = context.draw;
    context.draw = function (command, ...args) {
      if (
        command.pass === C.Pass.OPAQUE ||
        command.pass === C.Pass.TRANSLUCENT
      ) {
        drawn.add(command.owner);
        if (
          command.owner === particles ||
          weather._layers?.includes(command.owner)
        ) {
          programs.set(command.owner, command.shaderProgram);
        }
      }
      return draw.call(this, command, ...args);
    };
    try {
      await sample(
        "rainStart",
        frames,
        (i) => {
          drawn.clear();
          programs.clear();
          V.add(origin, i % 2 ? shift : V.ZERO, scene.camera.position);
        },
        () =>
          wind.ready &&
          drawn.has(water) &&
          drawn.has(fluid) &&
          drawn.has(fluid._surface) &&
          drawn.has(particles) &&
          weather.rainLens.ready &&
          weather._layers?.every((layer) => drawn.has(layer)),
      );
    } finally {
      context.draw = draw;
      V.clone(origin, scene.camera.position);
    }
    report.particleDraws = programs.size;
    report.particlePrograms = new Set(programs.values()).size;
    await sample("rain", frames);
    report.textures = {
      fluid: fluid.textureMemoryInBytes,
      particles: particles.textureMemoryInBytes,
      wind: wind.textureByteLength,
    };
    report.sharedWater = scene.frameState._sceneGISWater.surfaces.length;
    const start = fluid._solver.sprayStep;
    render(30);
    report.fluidSteps = fluid._solver.sprayStep - start;
    report.windSteps = wind.stepsLastFrame;
    report.debt = wind.pendingTime;
    const snapshot = () => [
      wind.simulationTime,
      fluid._solver.sprayStep,
      particles._state.index,
      particles._serial,
    ];
    report.beforePick = snapshot();
    scene.pick(
      new C.Cartesian2(
        scene.canvas.clientWidth / 2,
        scene.canvas.clientHeight / 2,
      ),
    );
    report.afterPick = snapshot();
    weather.type = "snow";
    await sample("snowRecovery", frames);
    report.pending = wind.pendingTime;
    report.snow = weather._snow;
    wind.paused = fluid.paused = particles.paused = true;
    report.paused = snapshot();
    render(30);
    report.afterPause = snapshot();
    report.pausedDebt = wind.pendingTime;
    // The stress sprites cover the near field. Show the water and fluid separately.
    particles.show = false;
    fluid.reset();
    render(0);
    report.preview = scene.canvas.toDataURL();
    // Include the large stress sprites at a readable scale against the sky.
    scene.camera.setView({
      destination: point(new V(0, -16, 2.5)),
      orientation: {
        direction: vector(V.normalize(new V(0, 16, -1.5), new V())),
        up: vector(V.UNIT_Z),
      },
    });
    particles.show = true;
    render(0);
    report.overview = scene.canvas.toDataURL();
    scene.primitives.remove(weather);
  } finally {
    for (const controller of controllers.reverse()) {
      viewer.removeController(controller);
    }
    close();
  }
  return report;
}
