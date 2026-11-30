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
    vec3 positionWC = (czm_inverseView * vec4(positionEC, 1.0)).xyz;
    vec2 spherical = czm_approximateSphericalCoordinates(positionWC);
    spherical.y = spherical.y < czm_pi ? spherical.y : spherical.y - czm_twoPi;
    vec2 regionUv = vec2(0.0);
    int region = -1;
    for (int i = 0; i < u_gaussianPolygonCount; ++i) {
        vec4 extents = czm_unpackClippingExtents(u_gaussianPolygonExtents, i);
        vec2 uv = (spherical.yx - extents.yx) * extents.wz;
        if (all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)))) {
            regionUv = uv;
            region = i;
            break;
        }
    }
    czm_clipPolygons(u_gaussianPolygonDistance, u_gaussianPolygonCount, regionUv, region);
#endif
}
