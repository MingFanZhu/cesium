const float SCENEGIS_CLOUD_DISTANCE_ENCODING = 1000000.0;
bool sceneGISCloudSphereInterval(
    vec3 rayOrigin,
    vec3 rayDirection,
    float radius,
    out float nearDistance,
    out float farDistance)
{
    float projected = dot(rayOrigin, rayDirection);
    float discriminant = projected * projected - dot(rayOrigin, rayOrigin) + radius * radius;
    if (discriminant < 0.0) {
        return false;
    }
    float root = sqrt(max(discriminant, 0.0));
    nearDistance = -projected - root;
    farDistance = -projected + root;
    return farDistance > 0.0;
}

float sceneGISCloudHenyeyGreenstein(float anisotropy, float cosineTheta)
{
    float anisotropySquared = anisotropy * anisotropy;
    return (1.0 - anisotropySquared) / (4.0 * czm_pi) /
        pow(max(
            1.0 + anisotropySquared -
                2.0 * anisotropy * clamp(cosineTheta, -1.0, 1.0),
            1.0e-4), 1.5);
}

float sceneGISCloudDualPhase(
    float cosineTheta,
    float phaseAttenuation)
{
    return 0.5 * (
        sceneGISCloudHenyeyGreenstein(
            0.7 * phaseAttenuation, cosineTheta) +
        sceneGISCloudHenyeyGreenstein(
            -0.2 * phaseAttenuation, cosineTheta));
}

void sceneGISCloudIncidentIrradiance(
    sampler2D transmittanceTexture,
    sampler2D irradianceTexture,
    vec3 localPosition,
    vec3 globePosition,
    vec3 sunDirection,
    vec3 primaryLightDirection,
    vec3 primaryLightScale,
    out vec3 sunIrradiance,
    out vec3 skyIrradiance)
{
    #ifdef SCENEGIS_GLOBE
    AtmosphereParameters atmosphere = sceneGISAtmosphereParameters();
    vec3 point = globePosition * 0.001;
    vec3 unusedSunIrradiance = sceneGISGlobeSunAndSkyScalarIrradiance(
        atmosphere,
        transmittanceTexture,
        irradianceTexture,
        point,
        sunDirection,
        skyIrradiance);
    vec3 unusedPrimarySkyIrradiance;
    sunIrradiance = max(sceneGISGlobeSunAndSkyScalarIrradiance(
        atmosphere,
        transmittanceTexture,
        irradianceTexture,
        point,
        primaryLightDirection,
        unusedPrimarySkyIrradiance) * primaryLightScale, vec3(0.0));
    skyIrradiance = max(skyIrradiance, vec3(0.0)) +
        sceneGISNightAmbientIrradiance(skyIrradiance, 1.0);
    #else
    vec3 unusedSolarBeam = sceneGISPlanarSunAndSkyIrradiance(
        transmittanceTexture, irradianceTexture, localPosition.z,
        sunDirection.z, skyIrradiance);
    skyIrradiance += sceneGISNightAmbientIrradiance(skyIrradiance, 1.0);
    sunIrradiance = vec3(0.0);
    if (primaryLightDirection.z > 0.0 && localPosition.z >= 0.0 &&
        localPosition.z <= SCENEGIS_PLANAR_TOP) {
        sunIrradiance = max(sceneGISPlanarTransmittanceToBoundary(
            transmittanceTexture, localPosition.z, primaryLightDirection.z), vec3(0.0)) *
            sceneGISSunRadianceToScene(SCENEGIS_SOLAR_IRRADIANCE) * primaryLightScale;
    }
    #endif
}

uniform bool u_linearSceneDepth;
uniform bool u_sceneDepthPerspective;
uniform vec4 u_sceneDepthFrustum;

bool sceneGISIsClearResolvedDepth(float rawDepth)
{
    return rawDepth == 0.0 || (!u_linearSceneDepth && rawDepth == 1.0);
}

vec4 sceneGISScreenToEyeCoordinates(vec2 coordinates, float depth)
{
    if (!u_linearSceneDepth) {
        return czm_screenToEyeCoordinates(coordinates, depth);
    }
    // Full-camera planes include scene jitter, independently of the stable cloud grid.
    vec2 plane = mix(u_sceneDepthFrustum.xz, u_sceneDepthFrustum.yw, coordinates);
    return vec4(plane * (u_sceneDepthPerspective ? depth : 1.0), -depth, 1.0);
}

vec4 sceneGISWindowToEyeCoordinates(vec2 coordinates, float depth)
{
    if (!u_linearSceneDepth) {
        return czm_windowToEyeCoordinates(coordinates, depth);
    }
    return sceneGISScreenToEyeCoordinates(
        (coordinates - czm_viewport.xy) / czm_viewport.zw, depth);
}
