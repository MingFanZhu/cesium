// Shared authored cloud material with explicit Globe/Planar coordinates.
// Cloud density structure adapted from:
// yuwoniu03/cesium-clouds-atmosphere
// commit 1f38602b84ab5c3f2bc289f9e4464df3db917155,
// src/ThreeGeospatialPipeline.js, and its upstream source:
// takram-design-engineering/three-geospatial
// commit b012ad06d858fc035d88aacfd73f092f93c994e4,
// packages/clouds/src/shaders/{clouds.glsl,clouds.frag}.
//
// Copyright (c) 2024 Shota Matsuda
// Copyright (c) 2026 cesium-clouds-atmosphere contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
// DEALINGS IN THE SOFTWARE.

bool sceneGISCloudSphereInterval(
    vec3 rayOrigin,
    vec3 rayDirection,
    float radius,
    out float intervalStart,
    out float intervalEnd);

float sceneGISCloudDualPhase(
    float cosineTheta,
    float phaseAttenuation);

float sceneGISGlobeCloudRemap(
    float value,
    float minimum,
    float maximum);

#ifdef SCENEGIS_GLOBE
float sceneGISGlobeCloudHazeRayDistance(
    vec3 rayOrigin,
    vec3 rayDirection,
    float maximumDistance)
{
    vec3 virtualOrigin = vec3(
        rayOrigin.xy, SCENEGIS_BOTTOM_RADIUS + rayOrigin.z);
    float topNear;
    float topFar;
    float rayDistance = max(maximumDistance, 0.0);
    if (!sceneGISCloudSphereInterval(
            virtualOrigin,
            rayDirection,
            SCENEGIS_BOTTOM_RADIUS + u_sceneGISShadowCloudTop,
            topNear,
            topFar)) {
        return 0.0;
    }
    rayDistance = min(rayDistance, max(topFar, 0.0));
    float groundNear;
    float groundFar;
    if (sceneGISCloudSphereInterval(
            virtualOrigin,
            rayDirection,
            SCENEGIS_BOTTOM_RADIUS,
            groundNear,
            groundFar) &&
        groundNear > 0.0) {
        rayDistance = min(rayDistance, groundNear);
    }
    return max(rayDistance, 0.0);
}

#endif

float sceneGISGlobeCloudHazeClampToCloudFront(
    float rayDistance,
    float cloudFrontDistance,
    float cameraNear,
    float cloudOpacity)
{
    float frontDistance = max(cloudFrontDistance - cameraNear, 0.0);
    return mix(
        rayDistance,
        min(frontDistance, rayDistance),
        clamp(cloudOpacity, 0.0, 1.0));
}

#ifdef SCENEGIS_GLOBE
vec4 sceneGISGlobeCloudHaze(
    sampler2D transmittanceTexture,
    sampler2D irradianceTexture,
    vec3 cameraPosition,
    vec3 rayDirection,
    vec3 sunDirection,
    float maximumDistance,
    float shadowLength,
    float cloudCoverage)
{
    const float hazeDensityScale = 3.0e-5;
    const float hazeExponent = 1.0e-3;
    const float hazeSkyScale = 1.0;
    const float hazeScattering = 0.9;
    const float hazeAbsorption = 0.5;
    float modulation = sceneGISGlobeCloudRemap(
        cloudCoverage, 0.2, 0.4);
    vec3 virtualCameraPosition = vec3(
        cameraPosition.xy,
        SCENEGIS_BOTTOM_RADIUS + cameraPosition.z);
    float cameraHeight =
        length(virtualCameraPosition) - SCENEGIS_BOTTOM_RADIUS;
    if (cameraHeight * modulation < 0.0) {
        return vec4(0.0);
    }
    float density = modulation * hazeDensityScale *
        exp(-cameraHeight * hazeExponent);
    if (density < 1.0e-7) {
        return vec4(0.0);
    }

    vec3 normalAtOrigin = normalize(virtualCameraPosition);
    vec3 normalAtHorizon = (
        virtualCameraPosition -
        dot(virtualCameraPosition, rayDirection) * rayDirection) /
        SCENEGIS_BOTTOM_RADIUS;
    float normalBlend = sceneGISGlobeCloudRemap(
        dot(normalAtOrigin, normalAtHorizon), 0.9, 1.0);
    vec3 normal = mix(normalAtOrigin, normalAtHorizon, normalBlend);
    float angle = max(dot(normal, rayDirection), 1.0e-5);
    float exponent = angle * hazeExponent;
    float linearTerm = density / hazeExponent / angle;
    float expTerm = 1.0 - exp(-max(maximumDistance, 0.0) * exponent);
    float shadowExpTerm = 1.0 - exp(
        -min(max(maximumDistance, 0.0), max(shadowLength, 0.0)) *
            exponent);
    float opticalDepth = expTerm * linearTerm;
    float directionalOpticalDepth = max(
        (expTerm - shadowExpTerm) * linearTerm,
        0.0);
    float opacity = clamp(1.0 - exp(-opticalDepth), 0.0, 1.0);
    float directionalOpacity = clamp(
        1.0 - exp(-directionalOpticalDepth),
        0.0,
        1.0);

    AtmosphereParameters atmosphere = sceneGISAtmosphereParameters();
    vec3 skyIrradiance;
    vec3 sunIrradiance = sceneGISGlobeSunAndSkyScalarIrradiance(
        atmosphere,
        transmittanceTexture,
        irradianceTexture,
        virtualCameraPosition * 0.001,
        sunDirection,
        skyIrradiance);
    skyIrradiance += sceneGISNightAmbientIrradiance(skyIrradiance, 1.0);
    float cosineTheta = dot(sunDirection, rayDirection);
    vec3 inscatter = sunIrradiance *
        sceneGISCloudDualPhase(cosineTheta, 1.0) * directionalOpacity;
    inscatter += skyIrradiance * (1.0 / (4.0 * czm_pi)) *
        hazeSkyScale * opacity;
    inscatter *= hazeScattering / (hazeAbsorption + hazeScattering);
    return vec4(max(inscatter, vec3(0.0)), opacity);
}

#endif

float sceneGISGlobeCloudRemap(float value, float minimum, float maximum)
{
    // Descending height profiles must retain the sign of their range.
    float range = maximum - minimum;
    float denominator = range < 0.0 ? min(range, -1.0e-4) : max(range, 1.0e-4);
    return clamp(
        (value - minimum) / denominator,
        0.0,
        1.0);
}
