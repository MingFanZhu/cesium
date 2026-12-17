in vec2 v_textureCoordinates;
uniform sampler2D u_colorTexture;
uniform sampler2D u_depthTexture;
#ifdef SCENEGIS_GLOBE
uniform bool u_hasCurrentGlobeDepth;
#endif

void main()
{
    vec4 inputColor = texture(u_colorTexture, v_textureCoordinates);
    float rawDepth = texture(u_depthTexture, v_textureCoordinates).r;
    bool isClearDepth = sceneGISIsClearResolvedDepth(rawDepth);
    #ifdef SCENEGIS_GLOBE
    isClearDepth = isClearDepth || !u_hasCurrentGlobeDepth;
    #endif
    if (isClearDepth && !u_showClouds && !u_showHeightFog) {
        out_FragColor = inputColor;
        return;
    }
    #ifdef SCENEGIS_GLOBE
    vec2 plane = mix(u_frustum.xz, u_frustum.yw, v_textureCoordinates);
    vec3 eyeOffset = u_cameraRight * plane.x + u_cameraUp * plane.y;
    vec3 worldOriginOffset = u_perspective ? vec3(0.0) : eyeOffset;
    float distanceToPoint = SCENEGIS_PLANAR_BACKGROUND_DISTANCE;
    if (!isClearDepth) {
        // Avoid a lossy log-to-perspective-depth round trip at distant receivers.
        vec4 eye = sceneGISWindowToEyeCoordinates(
            gl_FragCoord.xy, rawDepth);
        eye /= eye.w;
        distanceToPoint = u_perspective
            ? length(eye.xyz)
            : max(-eye.z, 0.0);
    }
    vec3 worldDirection = u_perspective
        ? normalize(u_cameraDirection + eyeOffset)
        : normalize(u_cameraDirection);
    #else
    // A clear deferred depth is zero, not a surface at the camera origin.
    // Build sky rays from the frustum; only reconstruct actual receivers.
    vec2 plane = mix(u_frustum.xz, u_frustum.yw, v_textureCoordinates);
    vec4 eye = vec4(plane, -1.0, 1.0);
    if (!isClearDepth) {
        // Preserve native log-depth precision across large Planar extents.
        eye = sceneGISWindowToEyeCoordinates(gl_FragCoord.xy, rawDepth);
        eye /= eye.w;
    }
    vec3 eyeOffset = u_cameraRight * eye.x + u_cameraUp * eye.y;
    vec3 worldOriginOffset = u_perspective ? vec3(0.0) : eyeOffset;
    float distanceToPoint = isClearDepth
        ? SCENEGIS_PLANAR_BACKGROUND_DISTANCE
        : (u_perspective ? length(eye.xyz) : max(-eye.z, 0.0));
    vec3 worldDirection = u_perspective
        ? normalize(eyeOffset - u_cameraDirection * eye.z)
        : normalize(u_cameraDirection);
    #endif
    vec3 rayOrigin;
    vec3 viewDirection;
    vec3 sunDirection;
    float shadowLength;
    sceneGISMediumRay(v_textureCoordinates, worldOriginOffset, worldDirection,
        rayOrigin, viewDirection, sunDirection, shadowLength);
    vec3 sceneLinearRadiance = inputColor.rgb;
    #ifdef SCENEGIS_GLOBE
    float globeAtmosphereRadianceScale =
        sceneGISGlobeAtmosphereRadianceScale();
    if (isClearDepth && u_showAerialPerspective && shadowLength > 0.0) {
        vec3 clearTransmittance;
        vec3 unshadowedTransmittance;
        vec3 clearRadiance = sceneGISGlobeSkyRadiance(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            shadowLength,
            clearTransmittance);
        vec3 unshadowedRadiance = sceneGISGlobeSkyRadiance(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            0.0,
            unshadowedTransmittance);
        sceneLinearRadiance +=
            (clearRadiance - unshadowedRadiance) *
            globeAtmosphereRadianceScale;
    }
    #else
    if (isClearDepth && u_showAerialPerspective && shadowLength > 0.0) {
        sceneLinearRadiance -= sceneGISPlanarCloudShadowRadiance(
            u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
            rayOrigin, viewDirection, sunDirection, distanceToPoint, shadowLength) *
            (u_backgroundRadianceScale * u_aerialRadianceScale);
    }
    #endif
    // Apply fog after background, stars and fractional scene coverage in both
    // worlds. Pre-fogging the background leaves clear-depth glyph edges unfogged.
    if (isClearDepth && u_showHeightFog) {
        sceneLinearRadiance = sceneGISApplyExponentialHeightFog(
            u_transmittanceTexture, u_irradianceTexture,
            sceneLinearRadiance,
            rayOrigin,
            viewDirection,
            sunDirection,
            distanceToPoint,
            shadowLength,
            u_heightFogDensity,
            u_heightFogHeightFalloff,
            u_heightFogBaseHeight,
            u_heightFogStartDistance,
            u_heightFogMaximumOpacity,
            u_backgroundRadianceScale,
            u_heightFogInscatteringScale,
            u_heightFogDirectionalInscatteringScale,
            u_heightFogDirectionalInscatteringExponent);
    }
    vec3 transmission;
    sceneLinearRadiance = sceneGISTransportMedium(
        v_textureCoordinates, sceneLinearRadiance, isClearDepth, distanceToPoint,
        rayOrigin, viewDirection, sunDirection, shadowLength, transmission);
    out_FragColor = vec4(sceneLinearRadiance, inputColor.a);
}
