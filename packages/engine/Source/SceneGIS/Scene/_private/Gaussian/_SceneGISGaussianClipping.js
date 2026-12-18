import Cartesian2 from "../../../../Core/Cartesian2.js";
import Cartesian4 from "../../../../Core/Cartesian4.js";
import CesiumMath from "../../../../Core/Math.js";
import Rectangle from "../../../../Core/Rectangle.js";
import Matrix4 from "../../../../Core/Matrix4.js";
import ShaderDestination from "../../../../Renderer/ShaderDestination.js";
import ClippingPolygonCollection from "../../../../Scene/ClippingPolygonCollection.js";
import vectorCommon from "../../../../Shaders/VectorCommon.js";
import clippingShader from "../../../../Shaders/SceneGIS/Gaussian/SceneGISGaussianClipping.js";
import planarShader from "../../../../Shaders/SceneGIS/PlanarSurface/SceneGISPlanarClippingFS.js";

function releaseRectangle(state) {
  if (state.data) {
    ClippingPolygonCollection.releaseRectangleData(state.data);
    state.data = undefined;
    state.packed = undefined;
  }
}

function updateRectangle(state, frameState) {
  const { polygons } = state;
  // The native owner update replaces the packed data only after a geometry edit.
  if (state.data && state.packed === polygons._vectorCollectionData) {
    return;
  }
  releaseRectangle(state);
  // All pages and segments use one stable geodetic domain, independent of LOD.
  const rectangle = Rectangle.clone(polygons.get(0).rectangle);
  for (let i = 1; i < polygons.length; ++i) {
    Rectangle.union(rectangle, polygons.get(i).rectangle, rectangle);
  }
  state.data = polygons.requestRectangleData(rectangle, frameState.context);
  state.packed = polygons._vectorCollectionData;
}

const cameraUv = new Cartesian2();
const inverseSize = new Cartesian2();

/** @private */
const GaussianClipping = {
  setPolygons(primitive, polygons) {
    const previous = primitive.clippingPolygons;
    if (previous === polygons) {
      return;
    }
    ClippingPolygonCollection.setOwner(
      polygons,
      primitive,
      "_clippingPolygons",
    );
    const state = primitive._clippingState;
    releaseRectangle(state);
    state.polygons = undefined;
    state.polygonMode = "";
    // Gaussian primitives also own empty and spherical collections.
    if (previous && !previous.isDestroyed()) {
      previous.destroy();
    }
  },

  update(primitive, frameState, depthReplay = false) {
    if (!frameState.passes.render && !depthReplay) {
      return;
    }
    const planes = primitive.clippingPlanes;
    const polygons = primitive.clippingPolygons;
    const state = primitive._clippingState;
    state.planes = planes?.enabled && planes.length > 0 ? planes : undefined;
    state.polygons =
      polygons?.enabled && polygons.length > 0 ? polygons : undefined;
    state.planes?.update(frameState);
    state.polygons?.update(frameState);
    const planar = state.polygons?._sceneGISPlanarClipping;
    if (planar || !state.polygons) {
      releaseRectangle(state);
      planar?.update(frameState.context, undefined, state.polygons);
      state.polygonMode = planar ? "planar" : "";
      return;
    }
    updateRectangle(state, frameState);
    state.camera = frameState.camera;
    state.polygonMode = state.polygons.inverse ? "globe-inverse" : "globe";
  },

  configure(builder, planes, polygonMode) {
    const fragment = ShaderDestination.FRAGMENT;
    if (planes) {
      builder.addDefine(
        "SCENEGIS_GAUSSIAN_CLIPPING_PLANES",
        undefined,
        fragment,
      );
      builder.addUniform("highp sampler2D", "u_gaussianPlanes", fragment);
      builder.addUniform("int", "u_gaussianPlaneCount", fragment);
      builder.addUniform("bool", "u_gaussianPlaneUnion", fragment);
      builder.addUniform("mat4", "u_gaussianPlaneTransform", fragment);
      builder.addUniform("vec4", "u_gaussianPlaneEdgeStyle", fragment);
    }
    if (polygonMode === "planar") {
      builder.addDefine(
        "SCENEGIS_GAUSSIAN_PLANAR_POLYGONS",
        undefined,
        fragment,
      );
      builder.addDefine(
        "SCENEGIS_CLIPPING_POSITION_ARGUMENT",
        undefined,
        fragment,
      );
      builder.addUniform("mat4", "u_gaussianClippingInverseView", fragment);
      builder.addFragmentLines(planarShader);
    } else if (polygonMode) {
      builder.addDefine(
        "SCENEGIS_GAUSSIAN_GLOBE_POLYGONS",
        undefined,
        fragment,
      );
      if (polygonMode === "globe-inverse") {
        builder.addDefine("CLIPPING_INVERSE", undefined, fragment);
      }
      builder.addUniform("vec2", "u_clippingCameraUv", fragment);
      builder.addUniform("vec2", "u_clippingRectangleInverseSize", fragment);
      builder.addFragmentLines(vectorCommon);
    }
    builder.addFragmentLines(clippingShader);
  },

  uniforms(
    primitive,
    context,
    modelMatrix = () => primitive._effectiveModelMatrix,
  ) {
    const state = primitive._clippingState;
    const planeMatrix = new Matrix4();
    const planarMatrix = new Matrix4();
    const edge = new Cartesian4();
    return {
      u_gaussianPlanes: () => state.planes.texture,
      u_gaussianPlaneCount: () => state.planes.length,
      u_gaussianPlaneUnion: () => state.planes.unionClippingRegions,
      u_gaussianPlaneTransform: () => {
        Matrix4.multiplyTransformation(
          context.uniformState.view,
          modelMatrix(),
          planeMatrix,
        );
        Matrix4.multiplyTransformation(
          planeMatrix,
          state.planes.modelMatrix,
          planeMatrix,
        );
        return Matrix4.inverseTranspose(planeMatrix, planeMatrix);
      },
      u_gaussianPlaneEdgeStyle: () => {
        const planes = state.planes;
        const color = planes.edgeColor;
        return Cartesian4.fromElements(
          color.red,
          color.green,
          color.blue,
          planes.edgeWidth,
          edge,
        );
      },
      u_gaussianClippingInverseView: () => {
        const origin = state.polygons._sceneGISPlanarClipping.origin;
        Matrix4.clone(context.uniformState.inverseView, planarMatrix);
        planarMatrix[12] -= origin.x;
        planarMatrix[13] -= origin.y;
        planarMatrix[14] -= origin.z;
        return planarMatrix;
      },
      u_clippingData: () => state.polygons._sceneGISPlanarClipping.texture,
      u_clippingCounts: () => state.polygons._sceneGISPlanarClipping.counts,
      u_clippingUnion: () => false,
      u_clippingInverse: () => state.polygons._sceneGISPlanarClipping.inverse,
      u_clippingCameraUv: () => {
        const rectangle = state.data.rectangle;
        const halfWidth = rectangle.width * 0.5;
        const camera = state.camera.positionCartographic;
        const delta = CesiumMath.negativePiToPi(
          camera.longitude - (rectangle.west + halfWidth),
        );
        return Cartesian2.fromElements(
          (delta + halfWidth) / rectangle.width,
          (camera.latitude - rectangle.south) / rectangle.height,
          cameraUv,
        );
      },
      u_clippingRectangleInverseSize: () => {
        const rectangle = state.data.rectangle;
        return Cartesian2.fromElements(
          1 / rectangle.width,
          1 / rectangle.height,
          inverseSize,
        );
      },
      u_clippingEdgeTexture: () => state.data.polygonEdgeTexture,
      u_clippingEdgePrimitiveIndicesTexture: () =>
        state.data.polygonEdgePrimitiveIndicesTexture,
      u_clippingGridCellIndicesTexture: () =>
        state.data.polygonGridCellIndicesTexture,
    };
  },
};

export default GaussianClipping;
