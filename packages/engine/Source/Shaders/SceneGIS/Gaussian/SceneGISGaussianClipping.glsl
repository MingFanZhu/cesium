void sceneGISClipGaussian(vec3 positionEC, inout vec3 color)
{
#ifdef SCENEGIS_GAUSSIAN_CLIPPING_PLANES
    bool clipped = !u_gaussianPlaneUnion;
    float edgeDistance = u_gaussianPlaneUnion ? czm_infinity : 0.0;
    int width = textureSize(u_gaussianPlanes, 0).x;
    for (int i = 0; i < u_gaussianPlaneCount; ++i) {
        vec4 plane = texelFetch(u_gaussianPlanes, ivec2(i % width, i / width), 0);
        plane = czm_transformPlane(plane, u_gaussianPlaneTransform);
        float distance = dot(plane.xyz, positionEC) + plane.w;
        if (u_gaussianPlaneUnion) {
            clipped = clipped || distance <= 0.0;
            edgeDistance = min(edgeDistance, distance);
        } else {
            clipped = clipped && distance <= 0.0;
            edgeDistance = max(edgeDistance, distance);
        }
    }
    if (clipped) {
        discard;
    }
    if (u_gaussianPlaneEdgeStyle.w > 0.0 &&
        edgeDistance < u_gaussianPlaneEdgeStyle.w * czm_metersPerPixel(vec4(positionEC, 1.0))) {
        color = u_gaussianPlaneEdgeStyle.rgb;
    }
#endif
#ifdef SCENEGIS_GAUSSIAN_PLANAR_POLYGONS
    sceneGISClipPosition((u_gaussianClippingInverseView * vec4(positionEC, 1.0)).xyz);
#endif
#ifdef SCENEGIS_GAUSSIAN_GLOBE_POLYGONS
    vec2 delta = czm_eyeToCartographicDelta(positionEC).xy;
    vec2 uv = u_clippingCameraUv + delta * u_clippingRectangleInverseSize;
    // The native tile lookup clamps UV. Splats can lie outside the union bounds.
    bool inside = all(greaterThanEqual(uv, vec2(0.0))) &&
        all(lessThanEqual(uv, vec2(1.0))) && vectorClip(uv);
#ifdef CLIPPING_INVERSE
    if (!inside) {
#else
    if (inside) {
#endif
        discard;
    }
#endif
}
