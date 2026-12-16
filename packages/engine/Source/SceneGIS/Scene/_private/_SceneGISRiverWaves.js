import destroyObject from "../../../Core/destroyObject.js";
import JulianDate from "../../../Core/JulianDate.js";
import PixelFormat from "../../../Core/PixelFormat.js";
import Framebuffer from "../../../Renderer/Framebuffer.js";
import PixelDatatype from "../../../Renderer/PixelDatatype.js";
import riverSpectrum from "./_SceneGISRiverSpectrum.js";
import WaveFFT from "./_SceneGISWaveFFT.js";

const resolution = 128;

/**
 * Two independent, vertical-only fields with a fixed seed and no foam history.
 * Speed, direction and amplitude are applied by the sampling surface.
 * @private
 */
class SceneGISRiverWaves {
  constructor(context, epoch, length) {
    this.length = length;
    this.epoch = epoch;
    this.users = 0;
    const spectrum = riverSpectrum({ resolution, seed: 12345 });
    this.initial = spectrum.bands.map(({ data }) => {
      const texture = WaveFFT.texture(context, resolution);
      texture.copyFrom({
        source: {
          width: resolution,
          height: resolution,
          arrayBufferView: data,
        },
      });
      return texture;
    });
    this.output = new Framebuffer({
      context,
      colorTextures: spectrum.bands.map(() =>
        WaveFFT.texture(
          context,
          resolution,
          PixelDatatype.HALF_FLOAT,
          PixelFormat.RED,
        ),
      ),
    });
    this.fft = new WaveFFT(
      this,
      context,
      resolution,
      {
        u_initial: () => this.initial[0],
        u_secondInitial: () => this.initial[1],
        u_seconds: () => this.seconds,
      },
      true,
    );
  }

  static updateForSurface(surface, state, frameState, sampled) {
    const length = surface.currentRippleLength;
    let field = surface._currentWaves;
    if (surface.currentRippleAmplitude === 0) {
      field?.release();
      surface._currentWaves = undefined;
      return;
    }
    if (!sampled) {
      return;
    }
    if (field?.length !== length) {
      const pool = (state.riverWaves ??= new Map());
      const epoch = surface._epoch;
      const key = `${epoch.dayNumber}/${epoch.secondsOfDay}/${length}`;
      const shared = pool.get(key);
      if (!shared && field?.users === 1) {
        // Retune a sole user's clock without reallocating its fixed spectra.
        pool.delete(field.key);
      } else {
        field?.release();
        field =
          shared ?? new SceneGISRiverWaves(frameState.context, epoch, length);
        ++field.users;
        surface._currentWaves = field;
      }
      field.key = key;
      field.pool = pool;
      field.length = length;
      pool.set(key, field);
    }
    field.update(frameState.time);
  }

  update(time) {
    const seconds =
      JulianDate.secondsDifference(time, this.epoch) *
      Math.sqrt(12 / this.length);
    if (this.seconds !== seconds) {
      this.seconds = seconds;
      this.draws = this.fft.execute(this.output);
    }
  }

  release() {
    if (--this.users === 0) {
      this.pool.delete(this.key);
      this.destroy();
    }
  }

  isDestroyed() {
    return false;
  }

  destroy() {
    this.fft.destroy();
    this.output.destroy();
    for (const texture of this.initial) {
      texture.destroy();
    }
    return destroyObject(this);
  }
}

export default SceneGISRiverWaves;
