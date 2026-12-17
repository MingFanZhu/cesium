import DeveloperError from "../../../../Core/DeveloperError.js";
import Intersect from "../../../../Core/Intersect.js";
import RuntimeError from "../../../../Core/RuntimeError.js";
import Pass from "../../../../Renderer/Pass.js";
import Cesium3DTileContentState from "../../../../Scene/Cesium3DTileContentState.js";
import Cesium3DTilePass from "../../../../Scene/Cesium3DTilePass.js";
import Cesium3DTilePassState from "../../../../Scene/Cesium3DTilePassState.js";
import Cesium3DTileRefine from "../../../../Scene/Cesium3DTileRefine.js";
import Cesium3DTileset from "../../../../Scene/Cesium3DTileset.js";
import Cesium3DTilesetTraversal from "../../../../Scene/Cesium3DTilesetTraversal.js";
import Globe from "../../../../Scene/Globe.js";
import Model from "../../../../Scene/Model/Model.js";
import Primitive from "../../../../Scene/Primitive.js";
import PrimitiveCollection from "../../../../Scene/PrimitiveCollection.js";
import SceneGISPlanarPrimitive from "../../SceneGISPlanarPrimitive.js";
import SceneGISS3MLayer from "../../SceneGISS3MLayer.js";
import SceneGISGaussianPagedPrimitive from "../../SceneGISGaussianPagedPrimitive.js";
import SceneGISGaussianSegmentedPrimitive from "../../SceneGISGaussianSegmentedPrimitive.js";
import GaussianVideo from "../Gaussian/_SceneGISGaussianVideo.js";
import GlobeSelection from "./_SceneGISObserverGlobe.js";

function contains(collection, source, visibleOnly = false) {
  if (visibleOnly && !collection.show) {
    return false;
  }
  if (collection.contains(source)) {
    return true;
  }
  for (let i = 0; i < collection.length; i++) {
    const child = collection.get(i);
    if (
      child instanceof PrimitiveCollection &&
      contains(child, source, visibleOnly)
    ) {
      return true;
    }
  }
  return false;
}

function modelComplete(model) {
  return (
    model.ready &&
    (!model._loader.incrementallyLoadTextures || model._texturesLoaded)
  );
}

function contentComplete(content) {
  if (content.innerContents) {
    return content.innerContents.every(contentComplete);
  }
  return !content._model || modelComplete(content._model);
}

function appendModel(model, frameState, update) {
  if (model.minimumPixelSize !== 0) {
    throw new DeveloperError("Observer occluders require minimumPixelSize=0.");
  }
  if (update) {
    model.update(frameState);
  } else if (model.ready && model.show && !model.isInvisible()) {
    model._sceneGraph.pushDrawCommands(frameState);
  }
  return modelComplete(model);
}

function tilesetCoverage(tileset, frame, selection) {
  // Base / skip traversal do not return pass.ready; that flag is only populated
  // by the native most-detailed traversal. Check the selected SSE frontier.
  const root = tileset.root;
  if (
    !root.isVisible ||
    root.getScreenSpaceError(frame, true) <=
      tileset.memoryAdjustedScreenSpaceError
  ) {
    return true;
  }
  const { selected, stack } = selection;
  selected.clear();
  for (const tile of tileset._selectedTiles) {
    selected.add(tile);
  }
  stack.length = 0;
  stack.push(root);
  while (stack.length) {
    const tile = stack.pop();
    Cesium3DTilesetTraversal.updateTile(tile, frame);
    if (!tile.isVisible) {
      continue;
    }
    if (tile._contentState === Cesium3DTileContentState.FAILED) {
      throw new RuntimeError("A required observer tile failed to load.");
    }
    const traverse = Cesium3DTilesetTraversal.canTraverse(tile);
    if (
      !tile.hasEmptyContent &&
      !tile.hasRenderableContent &&
      !tile.contentReady
    ) {
      return false;
    }
    if (
      (!traverse || tile.refine === Cesium3DTileRefine.ADD) &&
      tile.hasRenderableContent &&
      tile.contentVisibility(frame) !== Intersect.OUTSIDE &&
      (!tile.contentReady ||
        !selected.has(tile) ||
        !contentComplete(tile.content))
    ) {
      return false;
    }
    if (traverse) {
      stack.push(...tile.children);
    }
  }
  return true;
}

/** Scene-local scratch for a single ordered batch of observer views. @private */
class ObserverSelection {
  constructor() {
    this.owners = new Map();
    this.buckets = [];
    this.selected = new Set();
    this.stack = [];
    this.queued = undefined;
  }
  static sources(scene, sources) {
    if (!Array.isArray(sources)) {
      throw new DeveloperError(
        "sources must be an array of supported scene primitives.",
      );
    }
    for (const source of sources) {
      if (
        !(source instanceof Model) &&
        !(source instanceof Cesium3DTileset) &&
        !(source instanceof SceneGISS3MLayer) &&
        !(source instanceof Primitive) &&
        !(source instanceof SceneGISPlanarPrimitive)
      ) {
        throw new DeveloperError("Unsupported viewshed source.");
      }
    }
    const snapshot = [...new Set(sources)];
    ObserverSelection.validateSources(scene, snapshot);
    return snapshot;
  }
  static validateSources(scene, sources) {
    for (const source of sources) {
      if (source.isDestroyed() || !contains(scene.primitives, source)) {
        throw new DeveloperError(
          "Observer sources must belong to the bound Scene.",
        );
      }
    }
  }
  static gaussianTargets(scene, targets) {
    if (!Array.isArray(targets)) {
      throw new DeveloperError("gaussianTargets must be an array.");
    }

    ObserverSelection.validateGaussianTargets(scene, targets);
    return Object.freeze([...new Set(targets)]);
  }
  static validateGaussianTargets(scene, targets) {
    for (const target of targets) {
      if (
        (!(target instanceof SceneGISGaussianSegmentedPrimitive) &&
          !(target instanceof SceneGISGaussianPagedPrimitive)) ||
        target.isDestroyed() ||
        !contains(scene.primitives, target)
      ) {
        throw new DeveloperError(
          "gaussianTargets must contain live paged or segmented Gaussian members of the bound Scene.",
        );
      }
    }
  }
  static canShareDepth(sources) {
    return !sources.some((source) => source instanceof SceneGISS3MLayer);
  }

  static primitives(sources) {
    return sources.filter(
      (source) =>
        source instanceof Primitive ||
        source instanceof SceneGISPlanarPrimitive,
    );
  }
  // Only index requested owners. Preserve source order and each owner's draw order.
  index(observers, mainCommands) {
    let count = 0;
    for (const state of observers) {
      for (const source of state.primitiveSources) {
        if (!source.show || this.owners.has(source)) {
          continue;
        }
        const bucket = (this.buckets[count++] ??= []);
        this.owners.set(source, bucket);
        if (source._current) {
          this.owners.set(source._current, bucket);
        }
      }
    }
    if (count === 0) {
      return;
    }
    for (const command of mainCommands) {
      this.owners.get(command.owner)?.push(command);
    }
  }
  clear() {
    this.owners.clear();
    for (const bucket of this.buckets) {
      bucket.length = 0;
    }
    this.stack.length = 0;
    this.selected.clear();
    this.queued = undefined;
  }
  collect(state, observerFrame) {
    const scene = state.scene;
    let complete = true;
    if (state.terrain && state.world.show) {
      if (state.world instanceof Globe) {
        if (!observerFrame.globeTranslucencyState.translucent) {
          complete = GlobeSelection.collect(state, observerFrame, this);
        }
      } else if (state.world._surface._opacity >= 1) {
        complete = state.terrainView?.ready === true;
        if (state.terrainView?.error) {
          throw state.terrainView.error;
        }
        state.world._surface.appendObserverCommands(state, observerFrame);
      }
    }
    for (const source of state.sources) {
      if (!source.show) {
        continue;
      }
      if (source instanceof Cesium3DTileset) {
        if (source.debugFreezeFrame) {
          throw new DeveloperError(
            "Observer requires live tile traversal (debugFreezeFrame=false).",
          );
        }
        let passState = state.sourceStates.get(source);
        if (!passState) {
          passState = new Cesium3DTilePassState({
            pass: Cesium3DTilePass.SHADOW,
          });
          state.sourceStates.set(source, passState);
        }
        passState.camera = state.camera;
        passState.cullingVolume = state.cullingVolume;
        passState.commandList = state.commands;
        source.updateForPass(observerFrame, passState);
        complete = tilesetCoverage(source, observerFrame, this) && complete;
      } else if (source instanceof SceneGISS3MLayer) {
        const selection = state.sourceStates.get(source);
        complete = selection?.ready === true && complete;
        if (selection?.error) {
          throw selection.error;
        }
        for (const { model } of selection?.selected ?? []) {
          model.show = true;
          complete = appendModel(model, observerFrame, true) && complete;
        }
      } else if (source instanceof Model) {
        complete = appendModel(source, observerFrame, false) && complete;
      } else {
        complete = source.ready && complete;

        for (const command of this.owners.get(source)) {
          state.commands.push(command);
        }
      }
    }
    for (const command of state.commands) {
      if (command.pass === Pass.COMPUTE) {
        scene.context.uniformState.updatePass(Pass.COMPUTE);
        command.execute(scene._computeEngine);
      }
    }
    for (const target of state.gaussianTargets ?? emptyTargets) {
      if (!target.show) {
        continue;
      }
      const paged = target instanceof SceneGISGaussianPagedPrimitive;
      const updated = !paged || target._frame === observerFrame.frameNumber;
      if (!updated && !contains(scene.primitives, target, true)) {
        // The regular collection traversal skipped this target.
        continue;
      }
      if (target.error) {
        throw target.error;
      }
      if (
        !updated ||
        !(paged
          ? target._projectionCoverageReady()
          : GaussianVideo.ready(target))
      ) {
        complete = false;
        continue;
      }
      state.commands.push(
        paged
          ? target._gpu.observerDepthCommand(state, observerFrame)
          : GaussianVideo.depthCommand(target, state, observerFrame),
      );
    }

    return complete;
  }
}
const emptyTargets = Object.freeze([]);
export default ObserverSelection;
