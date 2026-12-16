#define SCENEGIS_LOCAL_LIGHT_RECEIVER

vec3 sceneGISLocalPositionEC()
{
    float depth = texelFetch(u_linearDepth, ivec2(gl_FragCoord.xy), 0).r;
    return sceneGISAOPosition(gl_FragCoord.xy, depth);
}

void main()
{
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    vec4 specular = sceneGISReadDeferredSpecular(pixel);
    if (specular.a != u_sceneGISDeferredGroup) {
        discard;
    }
    vec4 diffuse = sceneGISReadDeferredDiffuse(pixel);
    vec4 normal = sceneGISReadDeferredNormal(pixel);
    czm_material material;
    material.diffuse = diffuse.rgb;
    material.alpha = diffuse.a;
    material.normal = normalize(normal.xyz);
    material.shininess = normal.w;
    material.specular = specular.r;
    material.emission = sceneGISReadDeferredEmission(pixel).rgb;
    #ifdef ONLY_SUN_LIGHTING
    out_FragColor = czm_private_phong(normalize(-sceneGISLocalPositionEC()), material, czm_sunDirectionEC);
    #else
    out_FragColor = czm_phong(normalize(-sceneGISLocalPositionEC()), material, czm_lightDirectionEC);
    #endif
}
