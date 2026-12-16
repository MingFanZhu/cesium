uniform float u_sceneGISDeferredGroup;
#if defined(SCENEGIS_DEFERRED_FEATURE_STYLE) || defined(SCENEGIS_DEFERRED_GLOBE_FABRIC) || defined(SCENEGIS_DEFERRED_OUTLINE_STYLE)
uniform sampler2D u_sceneGISDeferredStyle;
#endif

float sceneGISGeometryShadow()
{
    return sceneGISReadDeferredEmission(ivec2(gl_FragCoord.xy)).a;
}
