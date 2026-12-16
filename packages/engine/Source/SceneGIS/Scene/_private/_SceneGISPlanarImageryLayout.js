import ContextLimits from "../../../Renderer/ContextLimits.js";
import DeveloperError from "../../../Core/DeveloperError.js";
import Heap from "../../../Core/Heap.js";
import ShadowMode from "../../../Scene/ShadowMode.js";
import Texture2DArray from "../../Renderer/_SceneGISTexture2DArray.js";
import PlanarVectorOverlays from "./_SceneGISPlanarVectorOverlays.js";

function getImageryCapacity(
  surface,
  frameState,
  layerCount,
  material,
  enableLighting,
  opacity,
  clipping,
  shadows,
) {
  const limit = ContextLimits.maximumTextureImageUnits;
  const translucent = opacity < 1.0;
  const lighting = frameState._sceneGISPlanarLighting;
  const advanced = lighting?.active === true;
  const environment = advanced ? 3 : 0;
  const shadow =
    frameState.shadowState?.lightShadowsEnabled &&
    ShadowMode.receiveShadows(shadows)
      ? 1
      : 0;
  const localLights =
    translucent && (enableLighting || advanced)
      ? (frameState._sceneGISLocalLightTextureCount ?? 0)
      : 0;
  const aerial =
    translucent && advanced
      ? (lighting.getTranslucentSurfaceAerialTextureCount?.() ?? 0)
      : 0;
  // The opaque capture omits surface lighting. The original, shadow and
  // picking programs do not need both environment and shadow samplers.
  const lightingUnits = translucent
    ? environment + shadow + localLights + aerial
    : Math.max(environment, shadow);
  const available = limit - material - Number(clipping) - lightingUnits;
  const map =
    translucent &&
    layerCount + 2 > available &&
    PlanarVectorOverlays.hasMapCandidate(surface, frameState.commandList)
      ? 2
      : 0;
  const capacity = available - map;
  if (capacity < 0 || (capacity === 0 && layerCount > 0)) {
    const minimum = limit - capacity + Number(layerCount > 0);
    throw new DeveloperError(
      `Planar surface requires ${minimum} fragment texture units (imagery=${layerCount}, Material=${material}, environment=${environment}, localLights=${localLights}, shadows=${shadow}, clipping=${Number(clipping)}, aerial=${aerial}, map=${map}). maximumTextureImageUnits=${limit}.`,
    );
  }
  return capacity;
}

function tallerFirst(left, right) {
  return right.height - left.height || left.index - right.index;
}

function chooseSlots(dimensions, count) {
  const byWidth = dimensions
    .slice()
    .sort((left, right) => left.width - right.width);
  const shortest = new Heap({ comparator: tallerFirst });
  let bestArea = Infinity;
  let bestWidth;
  let bestHeight;
  for (const candidate of byWidth) {
    if (shortest.length < count) {
      shortest.insert(candidate);
    } else if (tallerFirst(candidate, shortest.internalArray[0]) > 0) {
      shortest.pop();
      shortest.insert(candidate);
    }
    if (shortest.length === count) {
      const height = shortest.internalArray[0].height;
      const area = candidate.width * height;
      if (area < bestArea) {
        bestArea = area;
        bestWidth = candidate.width;
        bestHeight = height;
      }
    }
  }

  // Resolve equal heights in favor of later slots, then restore imagery order.
  return dimensions
    .filter(({ width, height }) => width <= bestWidth && height <= bestHeight)
    .sort((left, right) => tallerFirst(right, left))
    .slice(0, count)
    .map(({ index }) => index)
    .sort((left, right) => left - right);
}

function selectPages(context, layers, capacity, previous) {
  if (layers.length <= capacity) {
    return undefined;
  }
  const count = layers.length - capacity + 1;
  const maximumLayers = Texture2DArray.getMaximumLayers(context);
  if (count > maximumLayers) {
    throw new DeveloperError(
      `Planar surface requires ${count} imagery array layers for ${layers.length} displayed layers and ${capacity} available fragment texture units. maximumArrayTextureLayers=${maximumLayers}.`,
    );
  }
  if (
    previous?.slots.length === count &&
    previous.dimensions.length === layers.length &&
    previous.dimensions.every(({ width, height }, i) => {
      const provider = layers[i].imageryProvider;
      return width === provider.tileWidth && height === provider.tileHeight;
    })
  ) {
    return previous;
  }

  const dimensions = layers.map(({ imageryProvider }, index) => ({
    width: imageryProvider.tileWidth,
    height: imageryProvider.tileHeight,
    index,
  }));
  const slots = chooseSlots(dimensions, count);
  const arrayLayers = new Array(layers.length).fill(-1);
  for (let i = 0; i < slots.length; ++i) {
    arrayLayers[slots[i]] = i;
  }
  return {
    key: `${layers.length}/${slots.join(",")}`,
    dimensions,
    slots,
    arrayLayers,
  };
}

/** Chooses the sampler allocation for Planar imagery and its replays. @private */
const _SceneGISPlanarImageryLayout = { getImageryCapacity, selectPages };

export default _SceneGISPlanarImageryLayout;
