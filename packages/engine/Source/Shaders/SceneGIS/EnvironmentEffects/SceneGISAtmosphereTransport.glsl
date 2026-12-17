precision highp float;
precision highp sampler3D;

uniform bool u_perspective;
uniform vec4 u_frustum;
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

void sceneGISMediumRay(
    vec2 uv, vec3 worldOriginOffset, vec3 worldDirection,
    out vec3 rayOrigin, out vec3 viewDirection, out vec3 sunDirection,
    out float shadowLength)
{
    rayOrigin = vec3(
        dot(worldOriginOffset, u_east),
        dot(worldOriginOffset, u_north),
        u_altitude + dot(worldOriginOffset, u_vertical));
    shadowLength = 0.0;
    #ifndef SCENEGIS_NO_CLOUDS
    if (u_showClouds && u_sceneGISShowCrepuscularRays) {
        bool unusedShadowSampleValid;
        sceneGISDecodeCloudShadowLength(
            texture(u_cloudDistanceTexture,
                uv - u_cloudDepthOffset).a,
            unusedShadowSampleValid,
            shadowLength);
    }
    #endif
    viewDirection = normalize(vec3(
        dot(worldDirection, u_east),
        dot(worldDirection, u_north),
        dot(worldDirection, u_vertical)));
    sunDirection = normalize(vec3(
        dot(u_sunDirection, u_east),
        dot(u_sunDirection, u_north),
        dot(u_sunDirection, u_vertical)));
}

// Return the radiance reaching the camera and the transmission for the
// material contribution. Transparent receivers supply zero incident color.
vec3 sceneGISTransportMedium(
    vec2 uv, vec3 inputRadiance, bool isClearDepth, float distanceToPoint,
    vec3 rayOrigin, vec3 viewDirection, vec3 sunDirection, float shadowLength,
    out vec3 transmission)
{
    transmission = vec3(1.0);
    vec3 sceneLinearRadiance = inputRadiance;
    #ifdef SCENEGIS_GLOBE
    float globeAtmosphereRadianceScale =
        sceneGISGlobeAtmosphereRadianceScale();
    #endif
    vec4 cloudColor = vec4(0.0, 0.0, 0.0, 1.0);
    float cloudMeanDistance = 0.0;
    float hazeCloudFrontDistance = 0.0;
    float cloudShadowLength = 0.0;
    bool cloudVisible = false;
    if (u_showClouds) {
        cloudVisible = sceneGISSelectCloudSample(
            uv, distanceToPoint, isClearDepth, cloudColor, cloudMeanDistance,
            hazeCloudFrontDistance, cloudShadowLength);
    }
    float hazeCloudOpacity = cloudVisible ? 1.0 - cloudColor.a : 0.0;

    // Evaluate the receiver and the visible cloud at their own endpoints.
    // A clear pixel already has sky radiance. Keep one copy of the expensive
    // atmosphere and fog evaluation in the loop, including for OIT materials.
    int layerCount = cloudVisible ? 2 : 1;
    for (int layer = isClearDepth ? 1 : 0; layer < layerCount; ++layer) {
        bool cloud = layer == 1;
        float layerDistance = cloud ? cloudMeanDistance : distanceToPoint;
        float layerShadow = cloud ? cloudShadowLength : shadowLength;
        float opacity = cloud ? hazeCloudOpacity : 1.0;
        vec3 layerRadiance = cloud ? cloudColor.rgb : inputRadiance;
        vec3 layerTransmission = vec3(1.0);
        bool applyAerial = u_showAerialPerspective;
        #ifdef SCENEGIS_PAGED_CAPTURE_COLOR
        applyAerial = applyAerial && cloud;
        #endif
        if (applyAerial) {
            vec3 transmittance;
            #ifdef SCENEGIS_GLOBE
            vec3 radiance = sceneGISGlobeAerialRadianceToPoint(
                    u_transmittanceTexture,
                    u_scatteringTexture,
                    rayOrigin,
                    viewDirection,
                    sunDirection,
                    layerDistance,
                    layerShadow,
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
                    layerDistance,
                    false,
                    intersectsAtmosphere,
                    transmittance);
            radiance = max(radiance - sceneGISPlanarCloudShadowRadiance(
                u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
                rayOrigin, viewDirection, sunDirection, layerDistance, layerShadow), vec3(0.0));
            #endif
            layerTransmission = transmittance;
            layerRadiance = layerRadiance * transmittance +
                radiance * (u_backgroundRadianceScale * u_aerialRadianceScale) * opacity;
        }
        if (u_showHeightFog) {
            layerRadiance /= opacity;
            float fogTransmission;
            layerRadiance = sceneGISApplyExponentialHeightFog(
                u_transmittanceTexture, u_irradianceTexture,
                layerRadiance,
                rayOrigin,
                viewDirection,
                sunDirection,
                layerDistance,
                layerShadow,
                u_heightFogDensity,
                u_heightFogHeightFalloff,
                u_heightFogBaseHeight,
                u_heightFogStartDistance,
                u_heightFogMaximumOpacity,
                u_backgroundRadianceScale,
                u_heightFogInscatteringScale,
                u_heightFogDirectionalInscatteringScale,
                u_heightFogDirectionalInscatteringExponent, fogTransmission);
            layerRadiance *= opacity;
            layerTransmission *= fogTransmission;
        }
        if (cloud) {
            transmission *= cloudColor.a;
            sceneLinearRadiance = sceneLinearRadiance * cloudColor.a + layerRadiance;
        } else {
            transmission = layerTransmission;
            sceneLinearRadiance = layerRadiance;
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
        #ifdef SCENEGIS_GLOBE
        vec3 hazeRayOrigin = rayOrigin + viewDirection * hazeCameraNear;
        float hazeMaximumDistance = sceneGISGlobeCloudHazeRayDistance(
            hazeRayOrigin,
            viewDirection,
            max(distanceToPoint - hazeCameraNear, 0.0));
        if (hazeCloudOpacity > 0.0) {
            hazeMaximumDistance = sceneGISGlobeCloudHazeClampToCloudFront(
                hazeMaximumDistance,
                hazeCloudFrontDistance,
                hazeCameraNear,
                hazeCloudOpacity);
        }
        vec4 cloudHaze = sceneGISGlobeCloudHaze(
            u_transmittanceTexture,
            u_irradianceTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            hazeMaximumDistance,
            shadowLength,
            u_cloudCoverage);
        transmission *= 1.0 - cloudHaze.a;
        sceneLinearRadiance =
            sceneLinearRadiance * (1.0 - cloudHaze.a) +
            cloudHaze.rgb * globeAtmosphereRadianceScale;
        #else
        vec4 cloudHaze = sceneGISPlanarCloudHaze(
            u_transmittanceTexture, u_irradianceTexture,
            rayOrigin, viewDirection, sunDirection,
            distanceToPoint, shadowLength, u_cloudCoverage,
            hazeCameraNear, hazeCloudFrontDistance, hazeCloudOpacity);
        transmission *= 1.0 - cloudHaze.a;
        sceneLinearRadiance = sceneLinearRadiance * (1.0 - cloudHaze.a) +
            cloudHaze.rgb * (u_backgroundRadianceScale * u_aerialRadianceScale);
        #endif
    }
    return sceneGISGuardHdrStorage(sceneLinearRadiance);
}
