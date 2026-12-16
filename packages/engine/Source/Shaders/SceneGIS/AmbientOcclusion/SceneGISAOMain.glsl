layout(location = SCENEGIS_AO_LOCATION) out vec4 sceneGISIndirectOutput;
vec3 sceneGISIndirect = vec3(0.0);
#ifdef SCENEGIS_SPLIT_INDIRECT
uniform highp sampler2D u_sceneGISSplitIndirect;
#endif

void sceneGISRecordIndirect(vec3 value)
{
    sceneGISIndirect += value;
}

void sceneGISScaleIndirect(vec3 value)
{
    sceneGISIndirect *= value;
}

void sceneGISWriteIndirect()
{
    #ifdef SCENEGIS_SPLIT_INDIRECT
    // The diffuse pass already applied the material and appearance scales.
    sceneGISIndirect += texelFetch(u_sceneGISSplitIndirect, ivec2(gl_FragCoord.xy), 0).rgb;
    #endif
    sceneGISIndirectOutput = vec4(sceneGISIndirect, 1.0);
}
