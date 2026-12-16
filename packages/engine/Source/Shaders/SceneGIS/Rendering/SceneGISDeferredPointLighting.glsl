void main()
{
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    if (sceneGISReadDeferredSpecular(pixel).a != u_sceneGISDeferredGroup) {
        discard;
    }
    vec4 color = sceneGISReadDeferredDiffuse(pixel);
    vec4 normal = sceneGISReadDeferredNormal(pixel);
    if (normal.w == 0.0) {
        float strength = max(czm_getLambertDiffuse(czm_lightDirectionEC, normal.xyz), 0.4);
        color.rgb = czm_gammaCorrect(color.rgb * strength * czm_lightColor);
    }
    color.rgb *= sceneGISReadDeferredEmission(pixel).a;
    out_FragColor = color;
}
