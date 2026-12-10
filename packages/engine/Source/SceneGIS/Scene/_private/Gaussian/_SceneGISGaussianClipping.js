import Cartesian4 from "../../../../Core/Cartesian4.js";
import Matrix4 from "../../../../Core/Matrix4.js";
import ShaderDestination from "../../../../Renderer/ShaderDestination.js";
import clippingShader from "../../../../Shaders/SceneGIS/Gaussian/SceneGISGaussianClipping.js";
import planarShader from "../../../../Shaders/SceneGIS/PlanarSurface/SceneGISPlanarClippingFS.js";

/** @private */
const GaussianClipping = {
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
    if (planar && depthReplay) {
      // Native planar queuing only uploads the edge table in a render pass.
      planar.update(frameState.context, undefined, state.polygons);
    } else {
      state.polygons?.queueCommands(frameState);
    }
    state.polygonMode = planar
      ? "planar"
      : state.polygons?.extentsCount > 0
        ? state.polygons.inverse
          ? "globe-inverse"
          : "globe"
        : "";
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
      builder.addUniform(
        "highp sampler2D",
        "u_gaussianPolygonDistance",
        fragment,
      );
      builder.addUniform(
        "highp sampler2D",
        "u_gaussianPolygonExtents",
        fragment,
      );
      builder.addUniform("int", "u_gaussianPolygonCount", fragment);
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
      u_gaussianPolygonDistance: () => state.polygons.clippingTexture,
      u_gaussianPolygonExtents: () => state.polygons.extentsTexture,
      u_gaussianPolygonCount: () => state.polygons.extentsCount,
    };
  },
};

export default GaussianClipping;
