import Cartesian3 from "../../../Core/Cartesian3.js";
import SceneGISStripLight from "../SceneGISStripLight.js";

// Consecutive registrations preserve the original priority and summation order.
// Buildings loaded together usually occupy a compact region.
export const blockSize = 16;

function extend(bounds, p, range) {
  const min = bounds.minimum;
  const max = bounds.maximum;
  min.x = Math.min(min.x, p.x - range);
  min.y = Math.min(min.y, p.y - range);
  min.z = Math.min(min.z, p.z - range);
  max.x = Math.max(max.x, p.x + range);
  max.y = Math.max(max.y, p.y + range);
  max.z = Math.max(max.z, p.z + range);
}

/** World-space bounds of a block of direct lights and its independent emitters. @private */
class SceneGISLightBounds {
  constructor(start) {
    this.start = start;
    this.end = start;
    this.minimum = new Cartesian3();
    this.maximum = new Cartesian3();
    this.center = new Cartesian3();
    this.halfSize = new Cartesian3();
    this.emitters = [];
    this.hasEnabledSources = false;
    this.dirty = true;
  }

  update(lights) {
    Cartesian3.fromElements(Infinity, Infinity, Infinity, this.minimum);
    Cartesian3.fromElements(-Infinity, -Infinity, -Infinity, this.maximum);
    this.end = Math.min(this.start + blockSize, lights.length);
    this.emitters.length = 0;
    this.hasEnabledSources = false;
    for (let i = this.start; i < this.end; ++i) {
      const light = lights[i];
      const strip = light instanceof SceneGISStripLight;
      if (strip || light.emitterPixelSize !== 0) {
        this.emitters.push(i);
      }
      if (!light.show || light.intensity === 0) {
        continue;
      }
      this.hasEnabledSources = true;
      if (strip) {
        // Every simplified light segment joins two of the original path points.
        for (const p of light._points) {
          extend(this, p, light.range);
        }
      } else {
        extend(this, light.position, light.range);
      }
    }
    if (this.hasEnabledSources) {
      const min = this.minimum,
        max = this.maximum;
      const center = Cartesian3.midpoint(min, max, this.center);
      // Enclose the original bounds even when subtracting large ECEF coordinates.
      const margin =
        16 *
        Number.EPSILON *
        Math.max(1, Math.abs(center.x), Math.abs(center.y), Math.abs(center.z));
      Cartesian3.fromElements(
        (max.x - min.x) * 0.5 + margin,
        (max.y - min.y) * 0.5 + margin,
        (max.z - min.z) * 0.5 + margin,
        this.halfSize,
      );
    }
    this.dirty = false;
  }

  beyond(position, distance) {
    const min = this.minimum;
    const max = this.maximum;
    const dx = Math.max(0, min.x - position.x, position.x - max.x);
    const dy = Math.max(0, min.y - position.y, position.y - max.y);
    const dz = Math.max(0, min.z - position.z, position.z - max.z);
    return dx * dx + dy * dy + dz * dz > distance * distance;
  }
}

export default SceneGISLightBounds;
