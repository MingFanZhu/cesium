import BoundingRectangle from "../../../../Core/BoundingRectangle.js";
import Globe from "../../../../Scene/Globe.js";

/** Installs one observer for selection and drawing. @private */
const ObserverView = {
  prepare(state) {
    state.cullingVolume = state.camera.frustum.computeCullingVolume(
      state.camera.positionWC,
      state.camera.directionWC,
      state.camera.upWC,
    );
  },
  run(state, callback, selection) {
    const scene = state.scene;
    const frame = scene.frameState;
    const uniforms = scene.context.uniformState;

    const {
      camera,
      cullingVolume,
      commandList,
      pixelRatio,
      occluder,
      cameraUnderground,
      _sceneGISObserverViewport: viewport,
    } = frame;
    const { _sceneGISProjectionJitter: jitter, pass } = uniforms;
    if (state.savedFrustum?.constructor !== camera.frustum.constructor) {
      state.savedFrustum = undefined;
    }
    state.savedFrustum = frame.camera.frustum.clone(state.savedFrustum);
    state.savedFrustum.near = uniforms.currentFrustum.x;
    state.savedFrustum.far = uniforms.currentFrustum.y;
    state.savedViewport = BoundingRectangle.clone(
      uniforms.viewport,
      state.savedViewport,
    );
    try {
      frame.camera = state.camera;
      frame.cullingVolume = state.cullingVolume;
      frame.commandList = state.commands;
      frame.pixelRatio = 1;
      frame.occluder = undefined;
      frame.cameraUnderground =
        state.world instanceof Globe
          ? state.camera.positionCartographic.height < 0
          : state.camera.positionWC.z < 0;
      frame._sceneGISObserverViewport = state.resolution;
      uniforms._sceneGISProjectionJitter = undefined;
      uniforms.updateCamera(state.camera);
      return callback(state, frame, selection);
    } finally {
      frame.camera = camera;
      frame.cullingVolume = cullingVolume;
      frame.commandList = commandList;
      frame.pixelRatio = pixelRatio;
      frame.occluder = occluder;
      frame.cameraUnderground = cameraUnderground;
      frame._sceneGISObserverViewport = viewport;
      uniforms._sceneGISProjectionJitter = jitter;
      uniforms.updateCamera(camera);
      uniforms.updateFrustum(state.savedFrustum);
      uniforms.viewport = state.savedViewport;
      uniforms.updatePass(pass);
    }
  },
};
export default ObserverView;
