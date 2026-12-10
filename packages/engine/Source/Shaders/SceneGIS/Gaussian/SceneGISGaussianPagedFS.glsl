in vec2 kernel;
in vec4 tint;
uniform float u_falloff;
void main(){
    float r=dot(kernel,kernel);
    float alpha=tint.a*exp(-.5*r);
    if(u_falloff!=1.0) alpha=tint.a+(alpha-tint.a)*u_falloff;
    if(r>4. || alpha<1./255.) discard;
    vec3 color=tint.rgb;
#if defined(SCENEGIS_GAUSSIAN_CLIPPING) || defined(SCENEGIS_GAUSSIAN_VIDEO)
    vec3 weightedRay = v_sectionPrecision * v_sectionRay;
    float distanceAlongRay = dot(weightedRay, v_sectionCenter) / dot(weightedRay, v_sectionRay);
    vec3 receiverPosition = v_sectionRay * distanceAlongRay;
#endif
#ifdef SCENEGIS_GAUSSIAN_CLIPPING
    sceneGISClipGaussian(receiverPosition, color);
#endif
#ifdef SCENEGIS_GAUSSIAN_VIDEO
#ifdef SCENEGIS_GAUSSIAN_VIDEO_DEPTH
    sceneGIS_gaussianWriteObserverDepth(receiverPosition, alpha);
#else
    color = sceneGIS_gaussianVideoColor(color, receiverPosition);
#endif
#endif
#ifdef HDR
#ifdef SCENEGIS_PAGED_SH_DEGREE
    color=czm_srgbToLinear(max(color, vec3(0.0)));
#else
    color=czm_srgbToLinear(color);
#endif
#endif
    out_FragColor=vec4(color*alpha,alpha);
}
