import SceneGISRectAreaLight from "../SceneGISRectAreaLight.js";
import SceneGISSpotLight from "../SceneGISSpotLight.js";
import SceneGISStripLight from "../SceneGISStripLight.js";
import LightBounds, { blockSize } from "./_SceneGISLightBounds.js";
import Validation from "./_SceneGISLightValidation.js";

// Keep the source precision (world positions may be ECEF). Each row starts
// with emission, then ordinary lights add position and optional marker size.
function sameEmission(light, data, i) {
  const c = light.color;
  return (
    c &&
    c.red === data[i] &&
    c.green === data[i + 1] &&
    c.blue === data[i + 2] &&
    light.intensity === data[i + 3] &&
    light.range === data[i + 4] &&
    light.show === (data[i + 5] === 1)
  );
}

function writeEmission(light, data, i) {
  const c = light.color;
  data[i] = c.red;
  data[i + 1] = c.green;
  data[i + 2] = c.blue;
  data[i + 3] = light.intensity;
  data[i + 4] = light.range;
  data[i + 5] = Number(light.show);
}

function sameVector(v, data, i) {
  return v && v.x === data[i] && v.y === data[i + 1] && v.z === data[i + 2];
}

function writeVector(v, data, i) {
  data[i] = v.x;
  data[i + 1] = v.y;
  data[i + 2] = v.z;
}

function sameOrdinary(light, data, i) {
  const marker = data[i + 9];
  return (
    sameEmission(light, data, i) &&
    sameVector(light.position, data, i + 6) &&
    light.emitterPixelSize === (marker < 0 ? undefined : marker)
  );
}

function writeOrdinary(light, data, i) {
  writeEmission(light, data, i);
  writeVector(light.position, data, i + 6);
  data[i + 9] = light.emitterPixelSize ?? -1;
}

const point = {
  stride: 11,
  matches(light, data, i) {
    return sameOrdinary(light, data, i) && light.radius === data[i + 10];
  },
  capture(light, data, i) {
    Validation.point(light);
    writeOrdinary(light, data, i);
    data[i + 10] = light.radius;
  },
};

const spot = {
  stride: 16,
  matches(light, data, i) {
    return (
      point.matches(light, data, i) &&
      sameVector(light.direction, data, i + 11) &&
      light.innerConeAngle === data[i + 14] &&
      light.outerConeAngle === data[i + 15]
    );
  },
  capture(light, data, i) {
    Validation.spot(light);
    point.capture(light, data, i);
    writeVector(light.direction, data, i + 11);
    data[i + 14] = light.innerConeAngle;
    data[i + 15] = light.outerConeAngle;
  },
};

const rectangle = {
  stride: 19,
  matches(light, data, i) {
    return (
      sameOrdinary(light, data, i) &&
      sameVector(light.direction, data, i + 10) &&
      sameVector(light.up, data, i + 13) &&
      light.width === data[i + 16] &&
      light.height === data[i + 17] &&
      light.twoSided === (data[i + 18] === 1)
    );
  },
  capture(light, data, i) {
    Validation.rectangle(light);
    writeOrdinary(light, data, i);
    writeVector(light.direction, data, i + 10);
    writeVector(light.up, data, i + 13);
    data[i + 16] = light.width;
    data[i + 17] = light.height;
    data[i + 18] = Number(light.twoSided);
  },
};

const strip = {
  stride: 8,
  matches(light, data, i) {
    return (
      sameEmission(light, data, i) &&
      light.emissiveIntensity === data[i + 6] &&
      light.showEmitter === (data[i + 7] === 1)
    );
  },
  capture(light, data, i) {
    light._validate();
    writeEmission(light, data, i);
    data[i + 6] = light.emissiveIntensity;
    data[i + 7] = Number(light.showEmitter);
  },
};

const layouts = [point, spot, rectangle, strip];
export const spotKind = 1;
export const rectangleKind = 2;
export const stripKind = 3;

function luminance(color) {
  return color.red * 0.2126 + color.green * 0.7152 + color.blue * 0.0722;
}

function kindOf(light) {
  if (light instanceof SceneGISStripLight) {
    return stripKind;
  }
  if (light instanceof SceneGISRectAreaLight) {
    return rectangleKind;
  }
  return light instanceof SceneGISSpotLight ? spotKind : 0;
}

function boundsChanged(light, layout, data, i) {
  const wasEnabled = data[i + 5] === 1 && data[i + 3] > 0;
  return (
    (light.show && light.intensity > 0) !== wasEnabled ||
    light.range !== data[i + 4] ||
    (layout !== strip &&
      (!sameVector(light.position, data, i + 6) ||
        (light.emitterPixelSize === 0) !== (data[i + 9] === 0)))
  );
}

/** Collection-local snapshots of the mutable inputs borrowed from callers. @private */
class SceneGISLightInputs {
  constructor() {
    this.mainViewReady = false;
    this.length = 0;
    this.kinds = new Uint8Array(0);
    this.luminances = new Float64Array(0);
    this.blocks = [];
    this.groups = layouts.map((layout) => ({
      layout,
      sources: [],
      indices: [],
      data: new Float64Array(0),
      captured: 0,
    }));
  }

  _append(lights) {
    this.mainViewReady = false;
    if (this.kinds.length < lights.length) {
      const capacity = Math.max(lights.length, 2 * this.kinds.length);
      const kinds = new Uint8Array(capacity);
      kinds.set(this.kinds);
      this.kinds = kinds;
      const luminances = new Float64Array(capacity);
      luminances.set(this.luminances);
      this.luminances = luminances;
    }
    for (let i = this.length; i < lights.length; ++i) {
      if (i % blockSize === 0) {
        this.blocks.push(new LightBounds(i));
      }
      const light = lights[i];
      const kind = kindOf(light);
      this.kinds[i] = kind;
      this.groups[kind].sources.push(light);
      this.groups[kind].indices.push(i);
      const block = this.blocks[this.blocks.length - 1];
      block.dirty = true;
    }
    this.length = lights.length;
  }

  refresh(lights) {
    if (lights.length > this.length) {
      this._append(lights);
    }
    for (const group of this.groups) {
      const { sources, indices, layout } = group;
      const { stride, matches, capture } = layout;
      let data = group.data;
      const required = stride * sources.length;
      if (required > data.length) {
        group.data = new Float64Array(Math.max(required, data.length * 2));
        group.data.set(data);
        data = group.data;
      }
      for (let j = 0, i = 0; j < group.captured; ++j, i += stride) {
        const light = sources[j];
        if (!matches(light, data, i)) {
          // Invalidate before validation: another edit may throw partway through.
          this.mainViewReady = false;
          const index = indices[j];
          const block = this.blocks[Math.floor(index / blockSize)];
          block.dirty ||= boundsChanged(light, layout, data, i);
          capture(light, data, i);
          this.luminances[index] = luminance(light.color);
        }
      }
      while (group.captured < sources.length) {
        const j = group.captured;
        capture(sources[j], data, j * stride);
        this.luminances[indices[j]] = luminance(sources[j].color);
        ++group.captured;
      }
    }
  }
}

export default SceneGISLightInputs;
