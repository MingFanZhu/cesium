uniform highp sampler2DArray u_sceneGISDeferredBaseMaterial;

vec4 sceneGISReadDeferredDiffuse(ivec2 pixel)
{
    return texelFetch(u_sceneGISDeferredBaseMaterial, ivec3(pixel, 0), 0);
}

vec4 sceneGISReadDeferredNormal(ivec2 pixel)
{
    return texelFetch(u_sceneGISDeferredBaseMaterial, ivec3(pixel, 1), 0);
}

vec4 sceneGISReadDeferredSpecular(ivec2 pixel)
{
    return texelFetch(u_sceneGISDeferredBaseMaterial, ivec3(pixel, 2), 0);
}

vec4 sceneGISReadDeferredEmission(ivec2 pixel)
{
    return texelFetch(u_sceneGISDeferredBaseMaterial, ivec3(pixel, 3), 0);
}
