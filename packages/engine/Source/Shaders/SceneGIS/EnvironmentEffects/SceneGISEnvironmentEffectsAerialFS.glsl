precision highp float;
precision highp sampler3D;

#ifndef SCENEGIS_FORWARD_RECEIVER
in vec2 v_textureCoordinates;
uniform sampler2D u_colorTexture;
uniform sampler2D u_depthTexture;
#endif
uniform bool u_perspective;
uniform vec4 u_frustum;
#ifdef SCENEGIS_GLOBE
uniform bool u_hasCurrentGlobeDepth;
#endif
uniform vec3 u_cameraDirection;
uniform vec3 u_cameraRight;
uniform vec3 u_cameraUp;
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec3 u_vertical;
uniform vec3 u_sunDirection;
uniform float u_altitude;
uniform float u_aerialRadianceScale;
uniform float u_aerialPerspectiveDistanceScale;
uniform float u_backgroundRadianceScale;
uniform bool u_showAerialPerspective;
uniform bool u_showHeightFog;
#ifdef SCENEGIS_NO_CLOUDS
const bool u_showClouds = false;
#else
uniform bool u_showClouds;
#endif
uniform float u_cloudCoverage;
uniform float u_heightFogDensity;
uniform float u_heightFogHeightFalloff;
uniform float u_heightFogBaseHeight;
uniform float u_heightFogStartDistance;
uniform float u_heightFogMaximumOpacity;
uniform float u_heightFogInscatteringScale;
uniform float u_heightFogDirectionalInscatteringScale;
uniform float u_heightFogDirectionalInscatteringExponent;
#if defined(SCENEGIS_FORWARD_RECEIVER) && ((defined(SCENEGIS_PLANAR_SURFACE) && defined(SCENEGIS_ADVANCED_LIGHTING)) || defined(SCENEGIS_GLOBE_SURFACE_LIGHTING))
#define u_transmittanceTexture u_sceneGISTransmittanceTexture
#define u_irradianceTexture u_sceneGISIrradianceTexture
#else
uniform sampler2D u_transmittanceTexture;
uniform sampler2D u_irradianceTexture;
#endif
uniform sampler3D u_scatteringTexture;
uniform sampler2D u_cloudColorTexture;
uniform sampler2D u_cloudDistanceTexture;
uniform vec2 u_cloudDepthOffset;

bool sceneGISSelectCloudTexel(
    vec2 textureCoordinates,
    float sceneDistance,
    bool clearDepth,
    out vec4 cloudColor,
    out float meanDistance,
    out float frontDistance,
    out float shadowLength)
{
    float encodedSceneDistance = clamp(
        sceneDistance / SCENEGIS_CLOUD_DISTANCE_ENCODING, 0.0, 1.0);
    vec4 distances = texture(u_cloudDistanceTexture, textureCoordinates);
    bool cloudValid;
    sceneGISDecodeCloudShadowLength(
        distances.a,
        cloudValid,
        shadowLength);

    float frontDelta = encodedSceneDistance - distances.y;
    // Filter uncertainty in the reconstructed cloud front, not discontinuities
    // in opaque depth. A sky/terrain boundary behind an opaque cloud must not
    // make that cloud transparent along the horizon.
    float reconstructionFootprint =
        fwidth(distances.y) + 1.0 / SCENEGIS_CLOUD_DISTANCE_ENCODING;
    if (!cloudValid) {
        cloudColor = vec4(0.0, 0.0, 0.0, 1.0);
        meanDistance = 0.0;
        frontDistance = 0.0;
        return false;
    }
    cloudColor = texture(u_cloudColorTexture, textureCoordinates);
    if (!clearDepth) {
        float visibility = smoothstep(
            -reconstructionFootprint,
            reconstructionFootprint,
            frontDelta);
        cloudColor.rgb *= visibility;
        cloudColor.a = mix(1.0, cloudColor.a, visibility);
    }
    meanDistance = distances.x * SCENEGIS_CLOUD_DISTANCE_ENCODING;
    frontDistance = distances.y * SCENEGIS_CLOUD_DISTANCE_ENCODING;
    return cloudColor.a < 1.0 - 1.0e-6;
}

bool sceneGISSelectCloudSample(
    vec2 textureCoordinates,
    float sceneDistance,
    bool clearDepth,
    out vec4 cloudColor,
    out float meanDistance,
    out float frontDistance,
    out float shadowLength)
{
    // Cloud history uses a stable grid. Translate its resolved radiance into
    // the scene's jittered grid before the final TAA reconstruction.
    vec2 cloudCoordinates = textureCoordinates - u_cloudDepthOffset;
    if (all(equal(u_cloudDepthOffset, vec2(0.0)))) {
        return sceneGISSelectCloudTexel(cloudCoordinates, sceneDistance,
            clearDepth, cloudColor, meanDistance, frontDistance, shadowLength);
    }
    vec2 dimensions = vec2(textureSize(u_cloudColorTexture, 0));
    vec2 position = cloudCoordinates * dimensions - 0.5;
    vec2 base = floor(position);
    vec2 fraction = fract(position);
    cloudColor = vec4(0.0);
    meanDistance = 0.0;
    frontDistance = 0.0;
    shadowLength = 0.0;
    float distanceWeight = 0.0;
    for (int y = 0; y < 2; ++y) {
        for (int x = 0; x < 2; ++x) {
            vec2 corner = vec2(float(x), float(y));
            vec2 weights = mix(vec2(1.0) - fraction, fraction, corner);
            float weight = weights.x * weights.y;
            vec2 sampleCoordinates = (clamp(base + corner,
                vec2(0.0), dimensions - 1.0) + 0.5) / dimensions;
            vec4 sampleColor;
            float sampleMean;
            float sampleFront;
            float sampleShadow;
            bool visible = sceneGISSelectCloudTexel(sampleCoordinates,
                sceneDistance, clearDepth, sampleColor, sampleMean,
                sampleFront, sampleShadow);
            // Apply each tap's foreground visibility before filtering optical
            // values. Decode distance validity; never interpolate packed alpha.
            cloudColor += sampleColor * weight;
            float opticalWeight = visible ? weight * (1.0 - sampleColor.a) : 0.0;
            meanDistance += sampleMean * opticalWeight;
            frontDistance += sampleFront * opticalWeight;
            shadowLength += sampleShadow * opticalWeight;
            distanceWeight += opticalWeight;
        }
    }
    if (distanceWeight > 0.0) {
        meanDistance /= distanceWeight;
        frontDistance /= distanceWeight;
        shadowLength /= distanceWeight;
    }
    return cloudColor.a < 1.0 - 1.0e-6;
}

float sceneGISGlobeAtmosphereRadianceScale()
{
    return u_backgroundRadianceScale * u_aerialRadianceScale;
}

#ifdef SCENEGIS_FORWARD_RECEIVER
vec3 sceneGISForwardTransmission;
vec4 sceneGISForwardScatter;
#endif

void main()
{
    #ifdef SCENEGIS_FORWARD_RECEIVER
    vec2 v_textureCoordinates = (gl_FragCoord.xy - czm_viewport.xy) / czm_viewport.zw;
    vec2 slopes = mix(u_frustum.xz, u_frustum.yw, v_textureCoordinates);
    float depth = u_perspective ? 1.0 / gl_FragCoord.w :
        -czm_windowToEyeCoordinates(gl_FragCoord).z;
    vec4 receiverEye = vec4(slopes * (u_perspective ? depth : 1.0), -depth, 1.0);
    vec4 inputColor = vec4(0.0);
    bool isClearDepth = false;
    sceneGISForwardTransmission = vec3(1.0);
    #else
    vec4 inputColor = texture(u_colorTexture, v_textureCoordinates);
    float rawDepth = texture(u_depthTexture, v_textureCoordinates).r;
    bool isClearDepth = sceneGISIsClearResolvedDepth(rawDepth);
    #ifdef SCENEGIS_GLOBE
    isClearDepth = isClearDepth || !u_hasCurrentGlobeDepth;
    #endif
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
        #ifdef SCENEGIS_FORWARD_RECEIVER
        vec4 eye = receiverEye;
        #else
        vec4 eye = sceneGISWindowToEyeCoordinates(
            gl_FragCoord.xy, rawDepth);
        eye /= eye.w;
        #endif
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
        #ifdef SCENEGIS_FORWARD_RECEIVER
        eye = receiverEye;
        #else
        eye = sceneGISWindowToEyeCoordinates(gl_FragCoord.xy, rawDepth);
        eye /= eye.w;
        #endif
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
    vec3 rayOrigin = vec3(
        dot(worldOriginOffset, u_east),
        dot(worldOriginOffset, u_north),
        u_altitude + dot(worldOriginOffset, u_vertical));
    float shadowLength = 0.0;
    #ifndef SCENEGIS_NO_CLOUDS
    if (u_showClouds && u_sceneGISShowCrepuscularRays) {
        bool unusedShadowSampleValid;
        sceneGISDecodeCloudShadowLength(
            texture(u_cloudDistanceTexture,
                v_textureCoordinates - u_cloudDepthOffset).a,
            unusedShadowSampleValid,
            shadowLength);
    }
    #endif
    vec3 viewDirection = normalize(vec3(
        dot(worldDirection, u_east),
        dot(worldDirection, u_north),
        dot(worldDirection, u_vertical)));
    vec3 sunDirection = normalize(vec3(
        dot(u_sunDirection, u_east),
        dot(u_sunDirection, u_north),
        dot(u_sunDirection, u_vertical)));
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
    // Keep the receiver guard shared by both medium contributions. Repeating
    // it in chained conditions can lose the combined result on ANGLE/D3D11.
    if (!isClearDepth) {
        #ifndef SCENEGIS_PAGED_CAPTURE_COLOR
        if (u_showAerialPerspective) {
            vec3 transmittance;
            #ifdef SCENEGIS_GLOBE
            vec3 radiance = sceneGISGlobeAerialRadianceToPoint(
                    u_transmittanceTexture,
                    u_scatteringTexture,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    distanceToPoint,
                    shadowLength,
                    u_aerialPerspectiveDistanceScale,
                    transmittance);
            #else
            bool intersectsAtmosphere;
            vec3 radiance = sceneGISPlanarRadianceToPoint(
                    u_transmittanceTexture,
                    u_scatteringTexture,
                    u_irradianceTexture,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    distanceToPoint,
                    false,
                    intersectsAtmosphere,
                    transmittance);
            radiance = max(radiance - sceneGISPlanarCloudShadowRadiance(
                u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
                rayOrigin, viewDirection, sunDirection, distanceToPoint, shadowLength), vec3(0.0));
            #endif
            #ifdef SCENEGIS_FORWARD_RECEIVER
            sceneGISForwardTransmission *= transmittance;
            #endif
            #ifdef SCENEGIS_GLOBE
            sceneLinearRadiance =
                inputColor.rgb * transmittance +
                radiance * globeAtmosphereRadianceScale;
            #else
            sceneLinearRadiance =
                inputColor.rgb * transmittance +
                radiance * (u_backgroundRadianceScale * u_aerialRadianceScale);
            #endif
        }
        #endif
        if (u_showHeightFog) {
            float fogTransmission;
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
                u_heightFogDirectionalInscatteringExponent, fogTransmission);
            #ifdef SCENEGIS_FORWARD_RECEIVER
            sceneGISForwardTransmission *= fogTransmission;
            #endif
        }
    }
    float hazeCloudFrontDistance = 0.0;
    float hazeCloudOpacity = 0.0;
    if (u_showClouds) {
        vec4 cloudColor;
        float cloudMeanDistance;
        float cloudFrontDistance;
        float cloudShadowLength;
        if (sceneGISSelectCloudSample(
                v_textureCoordinates,
                distanceToPoint,
                isClearDepth,
                cloudColor,
                cloudMeanDistance,
                cloudFrontDistance,
                cloudShadowLength)) {
            float cloudOpacity = 1.0 - cloudColor.a;
            hazeCloudFrontDistance = cloudFrontDistance;
            hazeCloudOpacity = cloudOpacity;
            vec3 cloudOptical = cloudColor.rgb;
            if (u_showAerialPerspective) {
                vec3 cloudTransmittance;
                #ifdef SCENEGIS_GLOBE
                vec3 cloudAtmosphere = sceneGISGlobeAerialRadianceToPoint(
                    u_transmittanceTexture,
                    u_scatteringTexture,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    cloudMeanDistance,
                    cloudShadowLength,
                    u_aerialPerspectiveDistanceScale,
                    cloudTransmittance);
                #else
                bool cloudIntersectsAtmosphere;
                vec3 cloudAtmosphere = sceneGISPlanarRadianceToPoint(
                    u_transmittanceTexture,
                    u_scatteringTexture,
                    u_irradianceTexture,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    cloudMeanDistance,
                    false,
                    cloudIntersectsAtmosphere,
                    cloudTransmittance);
                cloudAtmosphere = max(cloudAtmosphere - sceneGISPlanarCloudShadowRadiance(
                    u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
                    rayOrigin, viewDirection, sunDirection, cloudMeanDistance, cloudShadowLength), vec3(0.0));
                #endif
                #ifdef SCENEGIS_GLOBE
                cloudOptical = cloudOptical * cloudTransmittance +
                    cloudAtmosphere * globeAtmosphereRadianceScale *
                    cloudOpacity;
                #else
                cloudOptical = cloudOptical * cloudTransmittance +
                    cloudAtmosphere * (u_backgroundRadianceScale * u_aerialRadianceScale) *
                    cloudOpacity;
                #endif
            }
            if (u_showHeightFog && cloudOpacity > 1.0e-6) {
                cloudOptical = sceneGISApplyExponentialHeightFog(
                    u_transmittanceTexture, u_irradianceTexture,
                    cloudOptical / cloudOpacity,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    cloudMeanDistance,
                    cloudShadowLength,
                    u_heightFogDensity,
                    u_heightFogHeightFalloff,
                    u_heightFogBaseHeight,
                    u_heightFogStartDistance,
                    u_heightFogMaximumOpacity,
                    u_backgroundRadianceScale,
                    u_heightFogInscatteringScale,
                    u_heightFogDirectionalInscatteringScale,
                    u_heightFogDirectionalInscatteringExponent) * cloudOpacity;
            }
            #ifdef SCENEGIS_FORWARD_RECEIVER
            sceneGISForwardTransmission *= cloudColor.a;
            #endif
            sceneLinearRadiance =
                sceneLinearRadiance * cloudColor.a + cloudOptical;
        }
    }
    #ifdef SCENEGIS_GLOBE
    bool applyCloudHaze = isClearDepth || hazeCloudOpacity > 0.0;
    #else
    // A fixed-Z ray below the deck still traverses haze. Finite depth clips
    // the path at the receiver, without removing the medium at the skyline.
    bool applyCloudHaze = u_cloudCoverage > SCENEGIS_PLANAR_HAZE_MIN_COVERAGE;
    #endif
    if (u_showClouds && applyCloudHaze) {
        float hazeCameraNear = max(czm_currentFrustum.x, 0.0);
        vec3 hazeRayOrigin = rayOrigin + viewDirection * hazeCameraNear;
        #ifdef SCENEGIS_GLOBE
        float hazeMaximumDistance = sceneGISGlobeCloudHazeRayDistance(
            hazeRayOrigin,
            viewDirection,
            max(distanceToPoint - hazeCameraNear, 0.0));
        #else
        float hazeMaximumDistance = max(distanceToPoint - hazeCameraNear, 0.0);
        #endif
        if (hazeCloudOpacity > 0.0) {
            hazeMaximumDistance = sceneGISGlobeCloudHazeClampToCloudFront(
                hazeMaximumDistance,
                hazeCloudFrontDistance,
                hazeCameraNear,
                hazeCloudOpacity);
        }
        #ifdef SCENEGIS_GLOBE
        vec4 cloudHaze = sceneGISGlobeCloudHaze(
            u_transmittanceTexture,
            u_irradianceTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            hazeMaximumDistance,
            shadowLength,
            u_cloudCoverage);
        #ifdef SCENEGIS_FORWARD_RECEIVER
        sceneGISForwardTransmission *= 1.0 - cloudHaze.a;
        #endif
        sceneLinearRadiance =
            sceneLinearRadiance * (1.0 - cloudHaze.a) +
            cloudHaze.rgb * globeAtmosphereRadianceScale;
        #else
        float shadowStart;
        float shadowEnd;
        float hazeShadowLength = shadowLength;
        if (shadowLength > 0.0 && sceneGISPlanarCloudShadowSegment(rayOrigin, viewDirection,
                distanceToPoint, shadowStart, shadowEnd)) {
            hazeShadowLength = max(shadowLength - max(hazeCameraNear - shadowStart, 0.0), 0.0);
        }
        vec4 cloudHaze = sceneGISPlanarCloudHaze(
            u_transmittanceTexture, u_irradianceTexture,
            hazeRayOrigin, viewDirection, sunDirection,
            hazeMaximumDistance, hazeShadowLength, u_cloudCoverage);
        #ifdef SCENEGIS_FORWARD_RECEIVER
        sceneGISForwardTransmission *= 1.0 - cloudHaze.a;
        #endif
        sceneLinearRadiance = sceneLinearRadiance * (1.0 - cloudHaze.a) +
            cloudHaze.rgb * (u_backgroundRadianceScale * u_aerialRadianceScale);
        #endif
    }
    out_FragColor = vec4(
        sceneGISGuardHdrStorage(sceneLinearRadiance), inputColor.a);
}

#ifdef SCENEGIS_FORWARD_RECEIVER
vec3 sceneGISForwardAtmosphere(vec4 color)
{
    sceneGISEvaluateForwardMedium();
    vec3 result = color.rgb * sceneGISForwardTransmission;
    #ifndef SCENEGIS_TRANSPORT_ADDITIVE
        #ifdef SCENEGIS_TRANSPORT_PREMULTIPLIED
        result += sceneGISForwardScatter.rgb * color.a;
        #else
        result += sceneGISForwardScatter.rgb;
        #endif
    #endif
    return result;
}
#endif
