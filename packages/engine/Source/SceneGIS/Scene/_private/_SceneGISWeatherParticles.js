import BoundingSphere from "../../../Core/BoundingSphere.js";
import Cartesian3 from "../../../Core/Cartesian3.js";
import destroyObject from "../../../Core/destroyObject.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Matrix4 from "../../../Core/Matrix4.js";
import RuntimeError from "../../../Core/RuntimeError.js";
import Transforms from "../../../Core/Transforms.js";
import SceneMode from "../../../Scene/SceneMode.js";
import ParticleResources from "./_SceneGISParticleResources.js";
import weatherCommon from "../../../Shaders/SceneGIS/Particles/SceneGISWeatherCommon.js";
import weatherSimulation from "../../../Shaders/SceneGIS/Particles/SceneGISWeatherSimulation.js";

const budgets = Object.freeze({ low: 16384, medium: 32768, high: 65536 });
const simulationShader = `${weatherCommon}\n${weatherSimulation}`;

const bucketCount = 256;

// High eight bits of the 24-bit sceneGISParticleRandom(seed, 3.0) value.
function bucket(seed) {
  let x = seed ^ Math.imul(3, 1597334677);
  x ^= x >>> 16;
  x = Math.imul(x, 2246822519);
  x ^= x >>> 13;
  x = Math.imul(x, 3266489917);
  x ^= x >>> 16;
  return (x >>> 16) & 255;
}

// Count once at creation. Only the last submitted bucket can straddle
// the threshold; the shader still applies the exact original fade.
function buildOrder(count, seed, ends) {
  const order = new Float32Array(count);
  for (let id = 0; id < count; id++) {
    ends[bucket(id + seed)]++;
  }
  let start = 0;
  for (let i = 0; i < bucketCount; i++) {
    const size = ends[i];
    ends[i] = start;
    start += size;
  }
  for (let id = 0; id < count; id++) {
    order[ends[bucket(id + seed)]++] = id;
  }
  return order;
}

function WeatherLayer(weather, context, i, nearRadius) {
  const radius = i === 0 ? nearRadius : weather.radius;
  const count = budgets[weather.quality] / 2;
  this._sceneGISParticleDraw = true;
  this.maximumParticles = count;
  this.seed = i * 100000;
  this.simulationShader = simulationShader;
  this.boundingSphere = new BoundingSphere(Cartesian3.ZERO, radius * 2 + 60);
  this.uniformMap = {
    u_updateTransform: () => weather._updateTransform,
    u_renderTransform: () => weather._renderTransform,
    u_radius: () => radius,
    u_innerRadius: () => (i === 0 ? 0 : nearRadius * 0.75),
    u_wind: () => weather._currentWind,
    u_snow: () => weather._snow,
    u_intensity: () => weather._currentIntensity,
    u_particleSize: () => weather.particleSize,
    u_cameraHeight: () => weather._cameraHeight,
    u_ceilingHeight: () => weather.ceilingHeight,
    u_color: () => weather.color,
  };
  this.ends = new Uint32Array(bucketCount);
  const order = buildOrder(count, this.seed, this.ends);
  this._state = ParticleResources.create(this, context, order);
  this._state.used = count;
  this.textureMemoryInBytes = this._state.bytes;
}

WeatherLayer.prototype.isDestroyed = function () {
  return false;
};

WeatherLayer.prototype.destroy = function () {
  ParticleResources.release(this._state);
  return destroyObject(this);
};

function releasePools(weather) {
  if (weather._layers) {
    for (const layer of weather._layers) {
      layer.destroy();
    }
    weather._layers = undefined;
  }
}

function createPools(weather, context) {
  const nearRadius = Math.min(60, weather.radius * 0.18);
  weather._layers = [];
  for (let i = 0; i < 2; i++) {
    weather._layers.push(new WeatherLayer(weather, context, i, nearRadius));
  }
  weather._allocatedQuality = weather.quality;
  weather._allocatedRadius = weather.radius;
  weather._resetParticles = true;
}

function update(weather, frameState, dt) {
  if (dt < 0) {
    weather._resetParticles = true;
  }
  const camera = frameState.camera;
  if (weather.mode === "globe") {
    const ellipsoid = frameState.mapProjection.ellipsoid;
    Transforms.eastNorthUpToFixedFrame(
      camera.positionWC,
      ellipsoid,
      weather._matrix,
    );
    weather._cameraHeight = ellipsoid.cartesianToCartographic(
      camera.positionWC,
      weather._cartographic,
    ).height;
  } else {
    Matrix4.fromTranslation(camera.positionWC, weather._matrix);
    weather._cameraHeight = camera.positionWC.z;
  }
  const visible =
    weather._currentIntensity > 0 &&
    weather._cameraHeight < weather.ceilingHeight + weather.radius;
  if (
    weather._layers &&
    (weather._allocatedQuality !== weather.quality ||
      weather._allocatedRadius !== weather.radius)
  ) {
    releasePools(weather);
  }
  if (!visible || (!weather._layers && weather.paused)) {
    return;
  }
  if (frameState.mode !== SceneMode.SCENE3D) {
    throw new RuntimeError("Weather particles support SCENE3D only.");
  }
  if (
    weather._layers &&
    weather._layers[0]._state.context !== frameState.context
  ) {
    throw new DeveloperError(
      "Weather particles belong to one rendering context.",
    );
  }
  try {
    if (!weather._layers) {
      createPools(weather, frameState.context);
    }
    if (
      weather._resetParticles &&
      weather._layers.some((layer) => layer._state.pendingPrograms)
    ) {
      if (
        weather.paused ||
        !weather._layers.every((layer) =>
          ParticleResources.ready(layer._state, frameState),
        )
      ) {
        return;
      }
    }
    const reset = weather._resetParticles && !weather.paused;
    const advance = !weather.paused && (reset || dt > 0);
    if (reset) {
      Matrix4.clone(weather._matrix, weather._stateMatrix);
    }
    Matrix4.inverseTransformation(weather._matrix, weather._inverse);
    Matrix4.multiply(
      weather._inverse,
      weather._stateMatrix,
      weather._updateTransform,
    );
    Matrix4.clone(
      advance ? Matrix4.IDENTITY : weather._updateTransform,
      weather._renderTransform,
    );
    const lastBucket = Math.ceil(weather._currentIntensity * bucketCount) - 1;
    for (const layer of weather._layers) {
      const state = layer._state;
      if (advance) {
        state.reset = reset;
        state.deltaTime = reset ? 0 : dt;
        ParticleResources.simulate(state);
      }
      const count = layer.ends[lastBucket];
      if (count > 0) {
        const command = state.drawCommand;
        command.instanceCount = count;
        command.modelMatrix = weather._matrix;
        BoundingSphere.transform(
          layer.boundingSphere,
          weather._matrix,
          command.boundingVolume,
        );
        frameState.commandList.push(command);
      }
    }
    if (advance) {
      weather._resetParticles = false;
      Matrix4.clone(weather._matrix, weather._stateMatrix);
    }
  } catch (error) {
    releasePools(weather);
    throw error;
  }
}

/**
 * Fixed-population precipitation, independent of effect composition.
 * @private
 */
const SceneGISWeatherParticles = { budgets, update, release: releasePools };
export default SceneGISWeatherParticles;
