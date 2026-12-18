import { Cartesian3, JulianDate } from "@cesium/core";
import {
  ContextLimits,
  Framebuffer,
  SceneGISWindSimulation,
  _SceneGISShaderPreparation as ShaderPreparation,
  _SceneGISWindModel as model,
  _SceneGISWindSolver as Solver,
} from "../../../index.js";
import createContext from "../../../../../Specs/createContext.js";
import createFrameState from "../../../../../Specs/createFrameState.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";

describe("SceneGIS/Scene/SceneGISWindSimulation", function () {
  let context, solver, simulation;
  const periodic = {
    xMin: "periodic",
    xMax: "periodic",
    yMin: "periodic",
    yMax: "periodic",
    zMin: "periodic",
    zMax: "periodic",
  };
  function config(overrides = {}) {
    return model.configure({
      dimensions: new Cartesian3(4, 8, 4),
      cellSize: 1,
      timeStep: 1,
      kinematicViscosity: 0.1,
      initialVelocity: new Cartesian3(0.02, 0, 0),
      smagorinskyConstant: 0,
      windSpeed: 0,
      boundaryConditions: periodic,
      ...overrides,
    });
  }
  function read(texture) {
    const target = new Framebuffer({
      context,
      colorTextures: [texture],
      destroyAttachments: false,
    });
    try {
      return context.readPixels({
        framebuffer: target,
        width: texture.width,
        height: texture.height,
      });
    } finally {
      target.destroy();
    }
  }
  function pixel(x, y, z) {
    const n = solver.config.dimensions;
    return (
      x +
      (z % solver.columns) * n.x +
      solver.width * (y + Math.floor(z / solver.columns) * n.y)
    );
  }
  function equilibrium(velocity, rho = 1) {
    const u2 = velocity.reduce((s, u) => s + u * u, 0);
    return model.directions.map((c, i) => {
      const cu = c.reduce((s, v, a) => s + v * velocity[a], 0);
      return (
        model.weights[i] * (rho - 1 + rho * (3 * cu + 4.5 * cu * cu - 1.5 * u2))
      );
    });
  }
  function upload(value) {
    const n = solver.config.dimensions;
    const arrays = Array.from(
      { length: 5 },
      () => new Float32Array(solver.width * solver.height * 4),
    );
    for (let z = 0; z < n.z; z++) {
      for (let y = 0; y < n.y; y++) {
        for (let x = 0; x < n.x; x++) {
          const g = value(x, y, z);
          const index = pixel(x, y, z);
          for (let i = 0; i < 19; i++) {
            arrays[Math.floor(i / 4)][index * 4 + (i % 4)] = g[i];
          }
        }
      }
    }
    for (let i = 0; i < 5; i++) {
      const t = solver.buffers[solver.index].textures[i];
      t.copyFrom({
        source: {
          width: solver.width,
          height: solver.height,
          arrayBufferView: arrays[i],
        },
      });
    }
  }
  function createSolver(options) {
    solver = new Solver(context, options);
    solver.reset();
  }
  beforeEach(function () {
    context = createContext();
  });
  afterEach(function () {
    if (simulation && !simulation.isDestroyed()) {
      simulation.destroy();
    }
    if (solver && !solver.isDestroyed()) {
      solver.destroy();
    }
    simulation = solver = undefined;
    context.destroyForSpecs();
  });

  it("publishes all five populations on four-output contexts", function () {
    const limit = ContextLimits._maximumDrawBuffers;
    try {
      ContextLimits._maximumDrawBuffers = 4;
      createSolver(config());
    } finally {
      ContextLimits._maximumDrawBuffers = limit;
    }
    solver.step();
    expect(solver.drawCount).toBe(6);
    expect(read(solver.velocity)[0]).toEqualEpsilon(0.02, 1e-6);
    expect(read(solver.buffers[solver.index].textures[4])[0]).toEqualEpsilon(
      equilibrium([0.02, 0, 0])[16],
      1e-7,
    );
  });

  it("preserves uniform flow and the exact requested molecular viscosity", function () {
    createSolver(config());
    for (let i = 0; i < 30; i++) {
      solver.step();
    }
    const v = read(solver.velocity);
    expect(v[0]).toEqualEpsilon(0.02, 1e-6);
    expect(v[1]).toEqualEpsilon(0, 1e-7);
    expect(v[3]).toEqualEpsilon(1, 1e-6);
    expect(solver.config.viscosity).toEqual(0.1);
    expect(solver.drawCount).toEqual(31 * (solver.collideLast ? 3 : 2));
  });

  it("matches independent moment-space collision and conserves mass/momentum with LES", function () {
    createSolver(config({ smagorinskyConstant: 0.12 }));
    const input = equilibrium([0.02, 0.01, -0.005]).map(
      (v, i) => v + Math.sin(i * 1.7) * 0.0005,
    );
    const rho = 1 + input.reduce((s, v) => s + v, 0);
    const momentum = [0, 1, 2].map((a) =>
      input.reduce((s, v, i) => s + v * model.directions[i][a], 0),
    );
    const eq = equilibrium(
      momentum.map((v) => v / rho),
      rho,
    );
    const neq = input.map((v, i) => v - eq[i]);
    const stress = [0, 1, 2].map((a) =>
      [0, 1, 2].map((b) =>
        neq.reduce(
          (s, v, i) => s + v * model.directions[i][a] * model.directions[i][b],
          0,
        ),
      ),
    );
    const trace = (stress[0][0] + stress[1][1] + stress[2][2]) / 3;
    for (let a = 0; a < 3; a++) {
      stress[a][a] -= trace;
    }
    const norm = Math.sqrt(2 * stress.flat().reduce((s, v) => s + v * v, 0));
    const tau =
      (solver.config.tau +
        Math.sqrt(solver.config.tau ** 2 + (18 * 0.12 ** 2 * norm) / rho)) /
      2;
    const moments = model.matrix.map(
      (row, k) =>
        row.reduce((s, v, i) => s + v * neq[i], 0) *
        (model.shear.includes(k) ? 1 / tau : model.rates[k]),
    );
    const expected = input.map(
      (v, i) =>
        v -
        model.matrix.reduce(
          (s, row, k) => s + (row[i] * moments[k]) / model.norms[k],
          0,
        ),
    );
    upload(() => input);
    solver.step();
    const output = [];
    for (let i = 0; i < 5; i++) {
      const t = solver.buffers[solver.index].textures[i];
      output.push(...read(t).slice(0, 4));
    }
    for (let i = 0; i < 19; i++) {
      expect(output[i]).toEqualEpsilon(expected[i], 2e-7);
    }
    expect(output.slice(0, 19).reduce((s, v) => s + v, 0) + 1).toEqualEpsilon(
      rho,
      2e-7,
    );
    for (let a = 0; a < 3; a++) {
      expect(
        output
          .slice(0, 19)
          .reduce((s, v, i) => s + v * model.directions[i][a], 0),
      ).toEqualEpsilon(momentum[a], 2e-7);
    }
  });

  it("converges toward analytic viscous shear decay under grid refinement", function () {
    const errors = [];
    for (const ny of [12, 24]) {
      createSolver(
        config({
          dimensions: new Cartesian3(4, ny, 4),
          initialVelocity: Cartesian3.ZERO,
        }),
      );
      const k = (2 * Math.PI) / ny;
      upload((x, y) => equilibrium([0.01 * Math.sin(k * (y + 0.5)), 0, 0]));
      const steps = ny === 12 ? 30 : 120;
      for (let i = 0; i < steps; i++) {
        solver.step();
      }
      const actual = read(solver.velocity);
      const expected = 0.01 * Math.exp(-0.1 * k * k * steps);
      let amplitude = 0;
      for (let y = 0; y < ny; y++) {
        amplitude +=
          (actual[pixel(0, y, 0) * 4] * Math.sin(k * (y + 0.5)) * 2) / ny;
      }
      errors.push(Math.abs(amplitude / expected - 1));
      solver.destroy();
      solver = undefined;
    }
    expect(errors[0]).toBeLessThan(0.06);
    expect(errors[1]).toBeLessThan(errors[0]);
    expect(errors[1]).toBeLessThan(0.02);
  });

  it("reflects only crossed components at slip faces and corners", function () {
    const shape = [4, 8, 4];
    createSolver(
      config({
        boundaryConditions: Object.fromEntries(
          Object.keys(periodic).map((face) => [face, "slip"]),
        ),
      }),
    );
    const input = (x, y, z) =>
      model.directions.map(
        (_, i) => 0.0003 * Math.sin(0.6 * i + x + 2 * y + 3 * z),
      );
    upload(input);
    solver.step();
    const field = read(solver.velocity);
    for (const x of [0, 1, 3]) {
      for (const y of [0, 2, 7]) {
        for (const z of [0, 1, 3]) {
          const cell = [x, y, z];
          const momentum = [0, 0, 0];
          let density = 1;
          for (const c of model.directions) {
            const source = cell.map((p, a) => p - c[a]);
            const reflected = c.map((v, a) => {
              if (source[a] < 0 || source[a] >= shape[a]) {
                source[a] = cell[a];
                return -v;
              }
              return v;
            });
            const j = model.directions.findIndex((d) =>
              d.every((v, a) => v === reflected[a]),
            );
            const g = input(...source)[j];
            density += g;
            for (let a = 0; a < 3; ++a) {
              momentum[a] += g * c[a];
            }
          }
          const k = 4 * pixel(...cell);
          expect(field[k + 3]).toEqualEpsilon(density, 5e-7);
          for (let a = 0; a < 3; ++a) {
            expect(field[k + a]).toEqualEpsilon(momentum[a] / density, 2e-7);
          }
        }
      }
    }
  });

  it("accumulates both outlet fluxes from the previous cell at an edge", function () {
    createSolver(
      config({
        windSpeed: 0.025,
        windDirection: Math.PI / 6,
        boundaryConditions: { zMin: "slip", zMax: "slip" },
      }),
    );
    const input = (x, y) =>
      model.directions.map((_, i) => 0.0001 * (x * (i + 1) + y * (19 - i)));
    upload(input);
    solver.step();
    const { x, y } = solver.config.latticeWind;
    const previous = input(3, 7);
    const left = input(2, 7);
    const below = input(3, 6);
    const k = 4 * pixel(3, 7, 1);
    const components = solver.buffers[solver.index].textures.map(read);
    previous.forEach((v, i) => {
      expect(components[Math.floor(i / 4)][k + (i % 4)]).toEqualEpsilon(
        v + x * (left[i] - v) + y * (below[i] - v),
        1e-8,
      );
    });
  });

  it("preserves oblique open flow and specular top/bottom", function () {
    createSolver(
      config({
        dimensions: new Cartesian3(12, 12, 4),
        windSpeed: 0.025,
        windDirection: Math.PI / 6,
        initialVelocity: undefined,
        boundaryConditions: { zMin: "slip", zMax: "slip" },
      }),
    );
    for (let i = 0; i < 100; i++) {
      solver.step();
    }
    const v = read(solver.velocity);
    for (const cell of [
      [0, 0, 0],
      [5, 5, 2],
      [11, 11, 3],
    ]) {
      const p = 4 * pixel(...cell);
      expect(v[p]).toEqualEpsilon(0.025 * Math.cos(Math.PI / 6), 2e-6);
      expect(v[p + 1]).toEqualEpsilon(0.0125, 2e-6);
      expect(v[p + 3]).toEqualEpsilon(1, 2e-6);
    }
  });

  it("converges toward the forced Poiseuille reference with halfway no-slip walls", function () {
    const errors = [];
    for (const ny of [8, 16]) {
      const dx = 8 / ny,
        dt = dx * dx,
        force = 0.0002;
      createSolver(
        config({
          dimensions: new Cartesian3(4, ny, 4),
          cellSize: dx,
          timeStep: dt,
          acceleration: new Cartesian3(force, 0, 0),
          initialVelocity: Cartesian3.ZERO,
          boundaryConditions: { ...periodic, yMin: "wall", yMax: "wall" },
        }),
      );
      upload((x, y) => {
        const h = (y + 0.5) * dx;
        const u = (((force * h * (8 - h)) / 0.2) * dt) / dx;
        return equilibrium([u, 0, 0]).map((v, i) => {
          const c = model.directions[i],
            a = (force * dt * dt) / dx;
          return (
            v +
            0.5 *
              model.weights[i] *
              ((3 * (c[0] - u) + 9 * c[0] * u * c[0]) * a)
          );
        });
      });
      for (let i = 0; i < 300 / (dx * dx); i++) {
        solver.step();
      }
      const v = read(solver.velocity);
      let error = 0,
        denominator = 0;
      for (let y = 0; y < ny; y++) {
        const h = (y + 0.5) * dx,
          expected = (force * h * (8 - h)) / 0.2;
        error += (v[pixel(1, y, 1) * 4] - expected) ** 2;
        denominator += expected ** 2;
        expect(v[pixel(1, y, 1) * 4 + 1]).toEqualEpsilon(0, 1e-6);
      }
      errors.push(Math.sqrt(error / denominator));
      solver.destroy();
      solver = undefined;
    }
    expect(errors[0]).toBeLessThan(0.04);
    expect(errors[1]).toBeLessThan(0.012);
    expect(errors[1]).toBeLessThan(errors[0]);
    console.log("Wind Poiseuille relative L2", errors);
  });

  it("resolves a solid obstacle wake and checks downstream-buffer sensitivity", function () {
    const probes = [];
    for (const nx of [24, 32]) {
      const n = new Cartesian3(nx, 12, 8);
      const mask = new Uint8Array(nx * 12 * 8);
      for (let z = 0; z < 4; z++) {
        for (let y = 4; y < 8; y++) {
          for (let x = 7; x < 10; x++) {
            mask[x + nx * (y + 12 * z)] = 1;
          }
        }
      }
      createSolver(
        config({
          dimensions: n,
          windSpeed: 0.03,
          initialVelocity: undefined,
          kinematicViscosity: 0.04,
          solidMask: mask,
          boundaryConditions: { zMin: "wall", zMax: "slip" },
        }),
      );
      for (let i = 0; i < 500; i++) {
        solver.step();
      }
      const v = read(solver.velocity);
      expect(Array.from(v).every(Number.isFinite)).toBe(true);
      expect(
        Array.from(v.slice(4 * pixel(8, 5, 2), 4 * pixel(8, 5, 2) + 3)),
      ).toEqual([0, 0, 0]);
      const wake = v[4 * pixel(12, 5, 2)],
        side = v[4 * pixel(8, 1, 2)];
      expect(wake).toBeLessThan(side * 0.75);
      expect(side).toBeGreaterThan(0);
      probes.push(wake);
      solver.destroy();
      solver = undefined;
    }
    expect(Math.abs(probes[0] - probes[1]) / 0.03).toBeLessThan(0.08);
    console.log("Wind downstream buffer wake probes", probes);
  });

  it("publishes no field or time debt while linking and requests a normal frame", async function () {
    simulation = new SceneGISWindSimulation({
      dimensions: new Cartesian3(4, 4, 4),
    });
    const frame = createFrameState(context);
    const advance = spyOn(ShaderPreparation, "advance").and.returnValue(false);
    simulation.update(frame);
    const solver = simulation._solver;
    expect(simulation.ready).toBeFalse();
    expect(simulation.getGpuField()).toBeUndefined();
    expect(solver.drawCount).toBe(0);
    expect(frame.afterRender.pop()()).toBeTrue();
    frame.time = JulianDate.addSeconds(frame.time, 30, frame.time);
    advance.and.callThrough();
    await pollToPromise(() => {
      frame.frameNumber++;
      simulation.update(frame);
      return simulation.ready;
    });
    expect(simulation._solver).toBe(solver);
    expect(simulation.pendingTime).toBe(0);
    expect(simulation.stepsLastFrame).toBe(0);
  });

  it("initializes once on first reset and honors manual work before automatic debt", async function () {
    simulation = new SceneGISWindSimulation({
      dimensions: new Cartesian3(4, 4, 4),
      maximumStepsPerFrame: 1,
      paused: true,
    });
    const frame = createFrameState(context);
    simulation.step(5);
    simulation.reset();
    simulation.step(2);
    frame.passes.pick = true;
    simulation.update(frame);
    expect(simulation.ready).toBeFalse();
    frame.passes.pick = false;
    await pollToPromise(() => {
      frame.frameNumber++;
      simulation.update(frame);
      return simulation.ready;
    });
    const field = simulation.getGpuField();
    expect(field.generation).toBe(1);
    expect(field.version).toBe(3);
    expect(simulation._solver.drawCount).toBe(
      simulation._solver.collideLast ? 6 : 4,
    );
    expect(simulation.pendingTime).toBe(simulation.timeStep);
    simulation.paused = false;
    frame.frameNumber++;
    frame.time = JulianDate.addSeconds(frame.time, 1, frame.time);
    simulation.update(frame);
    expect(simulation.pendingTime).toEqualEpsilon(1, 1e-9);
    simulation.step(2);
    frame.frameNumber++;
    frame.time = JulianDate.addSeconds(frame.time, -1, frame.time);
    simulation.update(frame);
    expect(field.generation).toBe(2);
    expect(simulation.stepsLastFrame).toBe(0);
    expect(simulation.pendingTime).toBe(0);
  });

  it("owns fixed stepping once per normal frame and releases shared field textures", async function () {
    simulation = new SceneGISWindSimulation({
      windSpeed: 0,
      boundaryConditions: periodic,
      dimensions: new Cartesian3(4, 4, 4),
      cellSize: 1,
      timeStep: 1,
      kinematicViscosity: 0.1,
      initialVelocity: new Cartesian3(0.02, 0, 0),
      maximumStepsPerFrame: 2,
      enableGpuTiming: true,
    });
    const frame = createFrameState(context);
    const start = JulianDate.fromIso8601("2026-10-28T00:00:00Z");
    function tick(seconds, id, render = true) {
      frame.time = JulianDate.addSeconds(start, seconds, frame.time);
      frame.frameNumber = id;
      frame.passes.render = render;
      frame.passes.pick = !render;
      simulation.update(frame);
    }
    expect(simulation.getGpuField()).toBeUndefined();
    let id = 0;
    await pollToPromise(() => {
      tick(0, id--);
      return simulation.ready;
    });
    const field = simulation.getGpuField();
    const texture = field.velocityTexture;
    tick(5, 2);
    expect(simulation.simulationTime).toEqual(2);
    expect(simulation.pendingTime).toEqual(3);
    tick(5, 2);
    tick(6, 3, false);
    expect(simulation.simulationTime).toEqual(2);
    simulation.paused = true;
    tick(6, 4);
    expect(simulation.simulationTime).toEqual(2);
    simulation.step();
    tick(7, 5);
    expect(simulation.simulationTime).toEqual(3);
    const version = field.version;
    simulation.reset();
    tick(8, 6);
    expect(simulation.simulationTime).toEqual(0);
    expect(simulation.pendingTime).toEqual(0);
    expect(field.version).toBeGreaterThan(version);
    expect(field.generation).toEqual(1);
    expect(field.velocityTexture).toBe(texture);
    simulation.step(10);
    simulation.reset();
    simulation.step(2);
    tick(9, 7);
    expect(simulation.simulationTime).toEqual(2);
    expect(simulation.pendingTime).toEqual(0);
    expect(field.generation).toEqual(2);
    expect(typeof simulation.gpuTimingSupported).toEqual("boolean");
    const timer = simulation._timer;
    const owned = simulation._solver.targets.flatMap((t) =>
      Array.from({ length: t.numberOfColorAttachments }, (_, i) =>
        t.getColorTexture(i),
      ),
    );
    simulation.destroy();
    expect(timer.isDestroyed()).toBeTrue();
    expect(texture.isDestroyed()).toBe(true);
    for (const t of owned) {
      expect(t.isDestroyed()).toBe(true);
    }
  });
});
