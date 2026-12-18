import {
  BoundingRectangle,
  BoundingSphere,
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Cartesian4,
  Color,
  ColorGeometryInstanceAttribute,
  Ellipsoid,
  GeometryInstance,
  JulianDate,
  Math as CesiumMath,
  Matrix3,
  Matrix4,
  OrthographicFrustum,
  PerspectiveFrustum,
  PixelDatatype,
  PixelFormat,
} from "@cesium/core";
import {
  Buffer,
  _SceneGISEnvironmentEffectsRenderer as SceneGISEnvironmentEffectsRenderer,
  ShaderProgram,
  _SceneGISAtmosphereReferenceFrame as ReferenceFrame,
  _SceneGISGaussianPagedRender as PagedRender,
  _SceneGISGlobeMaterial,
  VectorProvider,
  ClearCommand,
  ContextLimits,
  DirectionalLight,
  Framebuffer,
  Globe,
  Material,
  Model,
  Moon,
  PassState,
  PerInstanceColorAppearance,
  Primitive,
  PrimitiveCollection,
  Resource,
  Sampler,
  SceneTransforms,
  SceneGISEnvironmentEffects,
  SceneGISGaussianPagedPrimitive,
  SceneGISPlanarCoordinateSystem,
  SceneGISPlanarEnvironment,
  SceneGISPlanarExtent,
  SceneGISPlanarWorld,
  SceneGISTemporalAntialiasing,
  SceneGISWeather,
  ShadowMode,
  Texture,
  TextureMagnificationFilter,
  Transforms,
  Simon1994PlanetaryPositions,
  SunLight,
} from "../../../index.js";
import createScene from "../../../../../Specs/createScene.js";
import pollToPromise from "../../../../../Specs/pollToPromise.js";
import DrawCommand from "../../../Source/Renderer/DrawCommand.js";
import Pass from "../../../Source/Renderer/Pass.js";
import DerivedCommand from "../../../Source/Scene/DerivedCommand.js";
import { acquirePagedColorProgram } from "../../../Source/SceneGIS/Scene/_private/Gaussian/Paged/_SceneGISGaussianPagedRender.js";
import ShaderSource from "../../../Source/Renderer/ShaderSource.js";
import TextureWrap from "../../../Source/Renderer/TextureWrap.js";
import TextureMinificationFilter from "../../../Source/Renderer/TextureMinificationFilter.js";
import { createEnvironmentEffectsProgramForSpecs } from "../../../Source/SceneGIS/Scene/_private/Environment/_SceneGISEnvironmentEffectsRenderer.js";
import {
  aerialFragmentSource,
  cloudSource,
  globeCloudSource,
  forwardFragmentSource,
} from "../../../Source/SceneGIS/Scene/_private/Environment/_SceneGISEnvironmentRenderResources.js";
import atmosphereSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonAtmosphere.js";
import brunetonCommonSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonCommon.js";
import brunetonDefinitionsSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonDefinitions.js";
import brunetonRuntimeSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISBrunetonRuntime.js";
import backgroundFragmentSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsBackgroundFS.js";
import cloudFragmentSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudFS.js";
import cloudResolveFragmentSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISEnvironmentEffectsCloudResolveFS.js";
import cloudShadowFragmentSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowFS.js";
import cloudShadowSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadows.js";
import cloudShadowResolveSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISCloudShadowResolveFS.js";
import globeSurfaceLightingSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISGlobeSurfaceLighting.js";
import heightFogSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISExponentialHeightFog.js";
import planarLighting from "../../../Source/SceneGIS/Scene/_private/_SceneGISPlanarEnvironmentLighting.js";
import planarCloudTransportSource from "../../../Source/Shaders/SceneGIS/EnvironmentEffects/SceneGISPlanarCloudTransport.js";

// Independent reference from the pinned AtmosphereParameters.ts preset.
const spectralLuminanceUnit = 40000.0;
const sunToScene = [98242.786222, 69954.398112, 66475.012354].map(
  (value) => value / spectralLuminanceUnit,
);
const skyToScene = [114974.916437, 71305.954816, 65310.548555].map(
  (value) => value / spectralLuminanceUnit,
);

const globeShapeDetailLodMutationSource = globeCloudSource
  .replace(
    /float shape = texture\([\s\S]*?SCENEGIS_GLOBE_CLOUD_SHAPE_SCALE\)\.r;/,
    `float shape = textureLod(
        shapeTexture,
        shapePosition / SCENEGIS_GLOBE_CLOUD_SHAPE_SCALE,
        materialMipLevel + 2.0).r;`,
  )
  .replace(
    /float detail = texture\([\s\S]*?SCENEGIS_GLOBE_CLOUD_DETAIL_SCALE\)\.r;/,
    `float detail = textureLod(
            detailTexture,
            (globePosition + turbulence) / SCENEGIS_GLOBE_CLOUD_DETAIL_SCALE,
            materialMipLevel + 2.0).r;`,
  );

const cloudShadowTestSource = `
#define SCENEGIS_GLOBE
const float SCENEGIS_BOTTOM_RADIUS = 6360000.0;
${cloudShadowSource}`;

const cloudReplaySentinelFragmentSource = `
precision highp float;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
void main()
{
    out_FragData_0 = vec4(0.125, 0.25, 0.5, 0.75);
    out_FragData_1 = vec4(0.0625, 0.1875, 0.375, 1.0);
}`;

const cloudLightingComponentFragmentSource = `
precision highp float;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
uniform sampler2D u_transmittanceTexture;
uniform sampler2D u_irradianceTexture;
uniform float u_baseHeight;
uniform float u_cloudBaseHeight;
uniform float u_cloudThickness;
uniform int u_cloudPreset;
void main()
{
    #ifdef SCENEGIS_READABLE_NIGHT_PROBE
    vec3 sunDirection = vec3(-1.0, 0.0, 0.0);
    #else
    vec3 sunDirection = vec3(0.0, 0.0, 1.0);
    #endif
    vec3 actualSunDirection = sunDirection;
    vec3 primaryLightDirection = sunDirection;
    vec3 primaryLightScale = vec3(1.0);
    #ifdef SCENEGIS_PRIMARY_MOON_PROBE
    actualSunDirection = vec3(0.0, 0.0, -1.0);
    primaryLightDirection = vec3(0.0, 0.0, 1.0);
    primaryLightScale = vec3(0.12, 0.16, 0.22) /
        sceneGISSunRadianceToScene(SCENEGIS_SOLAR_IRRADIANCE);
    #endif
    vec3 globePrimaryLightDirection = primaryLightDirection;
    #if defined(SCENEGIS_PRIMARY_MOON_PROBE) && defined(SCENEGIS_GLOBE)
    // This probe's virtual Globe point is on +X; local zenith remains +Z.
    actualSunDirection = vec3(-1.0, 0.0, 0.0);
    globePrimaryLightDirection = vec3(1.0, 0.0, 0.0);
    #endif
    #ifdef SCENEGIS_ZERO_PRIMARY_LIGHT_PROBE
    primaryLightScale = vec3(0.0);
    #endif
    vec3 sampleLocal = vec3(
        0.0,
        0.0,
        u_baseHeight + u_cloudBaseHeight +
            SCENEGIS_CLOUD_PROBE_HEIGHT_FRACTION * u_cloudThickness);
    vec3 sampleGlobePosition = vec3(
        SCENEGIS_BOTTOM_RADIUS + sampleLocal.z,
        0.0,
        0.0);
    vec3 atmosphereSun;
    vec3 skyIrradiance;
    sceneGISCloudIncidentIrradiance(
        u_transmittanceTexture,
        u_irradianceTexture,
        sampleLocal,
        sampleGlobePosition,
        actualSunDirection,
        globePrimaryLightDirection,
        primaryLightScale,
        atmosphereSun,
        skyIrradiance);
    float viewCosine = SCENEGIS_CLOUD_PROBE_VIEW_COSINE;
    vec3 localRayDirection = vec3(
        sqrt(max(1.0 - viewCosine * viewCosine, 0.0)),
        0.0,
        viewCosine);
    vec3 solarScattering;
    vec3 skySource;
    float localPowder;
    vec3 totalSource;
    sceneGISCloudLightingComponents(
        u_transmittanceTexture,
        u_irradianceTexture,
        sampleLocal,
        sampleGlobePosition,
        localRayDirection,
        primaryLightDirection,
        globePrimaryLightDirection,
        actualSunDirection,
        primaryLightScale,
        atmosphereSun,
        skyIrradiance,
        SCENEGIS_CLOUD_PROBE_OPTICAL_DEPTH,
        80.0,
        1.0,
        SCENEGIS_CLOUD_PROBE_HEIGHT_GRADIENT,
        SCENEGIS_CLOUD_PROBE_LOCAL_EXTINCTION,
        solarScattering,
        skySource,
        localPowder,
        totalSource);
    #ifdef SCENEGIS_CLOUD_PROBE_TOTAL
    out_FragData_0 = vec4(totalSource, 1.0);
    out_FragData_1 = vec4(solarScattering + skySource, 1.0);
    #elif defined(SCENEGIS_CLOUD_PROBE_INCIDENT)
    out_FragData_0 = vec4(atmosphereSun, 1.0);
    out_FragData_1 = vec4(skyIrradiance, 1.0);
    #else
    out_FragData_0 = vec4(solarScattering, localPowder);
    out_FragData_1 = vec4(skySource, 1.0);
    #endif
}`;

const globeCloudReferenceFragmentSource = `
precision highp float;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
uniform sampler2D u_transmittanceTexture;
uniform sampler2D u_irradianceTexture;
uniform sampler3D u_cloudShapeTexture;
uniform sampler3D u_cloudDetailTexture;
uniform sampler2D u_cloudWeatherTexture;
uniform sampler2D u_cloudTurbulenceTexture;
uniform float u_cloudBaseHeight;
uniform float u_cloudThickness;
uniform float u_cloudCoverage;
uniform float u_cloudDensity;
uniform int u_cloudPreset;
#ifndef SCENEGIS_GLOBE_REFERENCE_HEIGHT_OFFSET
#define SCENEGIS_GLOBE_REFERENCE_HEIGHT_OFFSET 800.0
#endif
void main()
{
    vec3 sampleLocal = vec3(
        0.0,
        0.0,
        u_cloudBaseHeight + SCENEGIS_GLOBE_REFERENCE_HEIGHT_OFFSET);
    vec3 globePosition = vec3(
        SCENEGIS_BOTTOM_RADIUS + sampleLocal.z,
        0.0,
        0.0);
    float heightGradient;
    float density = sceneGISGlobeCloudDensitySample(
        u_cloudShapeTexture,
        u_cloudDetailTexture,
        u_cloudWeatherTexture,
        u_cloudTurbulenceTexture,
        globePosition,
        vec3(0.0),
        vec2(0.0),
        u_cloudBaseHeight,
        u_cloudThickness,
        u_cloudCoverage,
        u_cloudPreset,
        0.0,
        0.0,
        0.5,
        heightGradient);
    float opticalDepth = density * u_cloudDensity;
    float transmittance = exp(-opticalDepth);
    vec3 sunDirection = vec3(0.0, 0.0, 1.0);
    #ifdef SCENEGIS_GLOBE_REFERENCE_SECONDARY
    float coveredDistance;
    float secondaryOpticalDepth = sceneGISGlobeCloudLocalSunOpticalDepth(
        u_cloudShapeTexture,
        u_cloudDetailTexture,
        u_cloudWeatherTexture,
        u_cloudTurbulenceTexture,
        sampleLocal,
        vec3(SCENEGIS_BOTTOM_RADIUS, 0.0, 0.0),
        vec3(0.0, 1.0, 0.0),
        vec3(0.0, 0.0, 1.0),
        vec3(1.0, 0.0, 0.0),
        vec3(0.0),
        vec3(SCENEGIS_BOTTOM_RADIUS),
        vec2(0.0),
        sunDirection,
        vec2(0.0),
        u_cloudBaseHeight,
        u_cloudThickness,
        u_cloudCoverage,
        u_cloudDensity,
        u_cloudPreset,
        4,
        0.0,
        0.0,
        0.5,
        coveredDistance);
    out_FragData_0 = vec4(
        secondaryOpticalDepth,
        coveredDistance,
        exp(-secondaryOpticalDepth),
        1.0);
    out_FragData_1 = vec4(0.0);
    return;
    #endif
    vec3 sunIncident;
    vec3 skyIrradiance;
    sceneGISCloudIncidentIrradiance(
        u_transmittanceTexture,
        u_irradianceTexture,
        sampleLocal,
        globePosition,
        sunDirection,
        sunDirection,
        vec3(1.0),
        sunIncident,
        skyIrradiance);
    vec3 solar;
    vec3 sky;
    float powder;
    vec3 total;
    sceneGISCloudLightingComponents(
        u_transmittanceTexture,
        u_irradianceTexture,
        sampleLocal,
        globePosition,
        vec3(1.0, 0.0, 0.0),
        sunDirection,
        sunDirection,
        sunDirection,
        vec3(1.0),
        sunIncident,
        skyIrradiance,
        opticalDepth,
        0.25,
        u_cloudCoverage,
        heightGradient,
        density * u_cloudDensity,
        solar,
        sky,
        powder,
        total);
    #ifdef SCENEGIS_GLOBE_REFERENCE_COMPONENTS
    out_FragData_0 = vec4(solar, powder);
    out_FragData_1 = vec4(sky, heightGradient);
    #else
    float opacity = 1.0 - transmittance;
    out_FragData_0 = vec4(
        density,
        opticalDepth,
        transmittance,
        heightGradient);
    out_FragData_1 = vec4(total * opacity, opacity);
    #endif
}`;

const globeCloudCoordinateFragmentSource = `
precision highp float;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
void main()
{
    vec3 direction = vec3(
        SCENEGIS_GLOBE_COORDINATE_X,
        SCENEGIS_GLOBE_COORDINATE_Y,
        SCENEGIS_GLOBE_COORDINATE_Z);
    vec2 uv = sceneGISGlobeCloudCubeSphereUv(direction);
    out_FragData_0 = vec4(uv, fract(uv * 100.0));
    out_FragData_1 = vec4(0.0);
}`;

const cloudAngularPhaseFragmentSource = `
precision highp float;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
uniform vec2 u_cloudBufferDimensions;
void main()
{
    float cosineTheta = -1.0 +
        2.0 * gl_FragCoord.x / u_cloudBufferDimensions.x;
    float phase = sceneGISCloudDualPhase(
        cosineTheta, SCENEGIS_CLOUD_PROBE_PHASE_ATTENUATION);
    vec4 phaseReport = vec4(
        phase,
        sceneGISCloudDualPhase(
            -1.0, SCENEGIS_CLOUD_PROBE_PHASE_ATTENUATION),
        sceneGISCloudDualPhase(
            0.0, SCENEGIS_CLOUD_PROBE_PHASE_ATTENUATION),
        sceneGISCloudDualPhase(
            1.0, SCENEGIS_CLOUD_PROBE_PHASE_ATTENUATION));
    out_FragData_0 = phaseReport;
    out_FragData_1 = phaseReport;
}`;

const cloudReplayRayFragmentSource = `
precision highp float;
precision highp sampler3D;
layout (location = 0) out vec4 out_FragData_0;
layout (location = 1) out vec4 out_FragData_1;
uniform sampler2D u_depthTexture;
uniform sampler3D u_cloudStbnTexture;
uniform bool u_perspective;
uniform vec4 u_frustum;
uniform vec3 u_cameraDirection;
uniform vec3 u_cameraRight;
uniform vec3 u_cameraUp;
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec3 u_vertical;
uniform float u_altitude;
uniform float u_baseHeight;
uniform float u_cloudBaseHeight;
uniform float u_cloudThickness;
uniform int u_cloudPreset;
uniform float u_cloudStbnSlice;
uniform vec2 u_cloudBufferDimensions;
void main()
{
    vec2 cloudPixel = gl_FragCoord.xy;
    vec2 cloudCoordinates = cloudPixel / u_cloudBufferDimensions;
    vec2 plane = mix(u_frustum.xz, u_frustum.yw, cloudCoordinates);
    vec3 eyeOffset = u_cameraRight * plane.x + u_cameraUp * plane.y;
    vec3 worldOriginOffset = u_perspective ? vec3(0.0) : eyeOffset;
    vec3 worldRayDirection = u_perspective
        ? normalize(u_cameraDirection + eyeOffset)
        : normalize(u_cameraDirection);
    vec3 localRayOrigin = vec3(
        dot(worldOriginOffset, u_east),
        dot(worldOriginOffset, u_north),
        u_altitude + dot(worldOriginOffset, u_vertical));
    vec3 localRayDirection = normalize(vec3(
        dot(worldRayDirection, u_east),
        dot(worldRayDirection, u_north),
        dot(worldRayDirection, u_vertical)));
    float supportBaseHeight;
    float supportThickness;
    sceneGISCloudPresetSupport(
        u_cloudPreset,
        u_baseHeight + u_cloudBaseHeight,
        u_cloudThickness,
        supportBaseHeight,
        supportThickness);
    float segmentStart;
    float segmentEnd;
    bool hit = sceneGISCloudSegment(
        localRayOrigin,
        localRayDirection,
        SCENEGIS_PLANAR_BACKGROUND_DISTANCE,
        supportBaseHeight,
        supportThickness,
        segmentStart,
        segmentEnd);
    vec2 fullPixel =
        cloudCoordinates * vec2(textureSize(u_depthTexture, 0));
    ivec3 stbnSize = textureSize(u_cloudStbnTexture, 0);
    ivec2 stbnPixel = ivec2(mod(floor(fullPixel), vec2(stbnSize.xy)));
    int stbnSlice = clamp(
        int(floor(u_cloudStbnSlice * float(stbnSize.z))),
        0,
        stbnSize.z - 1);
    float dither = texelFetch(
        u_cloudStbnTexture,
        ivec3(stbnPixel, stbnSlice),
        0).r;
    out_FragData_0 = vec4(localRayDirection * 0.5 + 0.5, dither);
    out_FragData_1 = hit
        ? vec4(
            segmentStart / SCENEGIS_CLOUD_DISTANCE_ENCODING,
            segmentEnd / SCENEGIS_CLOUD_DISTANCE_ENCODING,
            (segmentEnd - segmentStart) /
                SCENEGIS_CLOUD_DISTANCE_ENCODING,
            1.0)
        : vec4(0.0);
}`;

describe("SceneGIS/Scene/SceneGISEnvironmentEffects", function () {
  let scene;
  let effects;
  let environment;

  function createWorld() {
    return new SceneGISPlanarWorld({
      coordinateSystem: new SceneGISPlanarCoordinateSystem({
        extent: new SceneGISPlanarExtent({
          minimumX: -1000000.0,
          minimumY: -1000000.0,
          maximumX: 1000000.0,
          maximumY: 1000000.0,
        }),
      }),
      maximumLevel: 0,
    });
  }

  function hideNativeEnvironment(targetScene) {
    if (targetScene.skyAtmosphere) {
      targetScene.skyAtmosphere.show = false;
    }
    if (targetScene.skyBox) {
      targetScene.skyBox.show = false;
    }
    if (targetScene.sun) {
      targetScene.sun.show = false;
    }
    if (targetScene.moon) {
      targetScene.moon.show = false;
    }
    targetScene.sunBloom = false;
    targetScene.fog.enabled = false;
    if (targetScene.globe) {
      targetScene.globe.showGroundAtmosphere = false;
      targetScene.globe.enableLighting = false;
    }
  }

  function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise(function (resolvePromise, rejectPromise) {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  function connectGlobeWithDeferredAssets(reusePendingRequests = false) {
    scene = createScene();
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    const requests = Array.from({ length: 8 }, createDeferred);
    let requestIndex = 0;
    spyOn(Resource, "fetchArrayBuffer").and.callFake(function () {
      const request = requests[requestIndex++];
      if (request !== undefined) {
        return request.promise;
      }
      return reusePendingRequests
        ? requests[requestIndex % requests.length].promise
        : request.promise;
    });
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
      showHeightFog: false,
      showClouds: false,
    });
    effects.connectedCallback({});
    return requests;
  }

  it("reuses the observer frame across stages while following jitter, ephemeris time and camera changes", function () {
    connectGlobeWithDeferredAssets();
    const time = JulianDate.fromIso8601("2026-07-02T00:00:00Z");
    scene.updateFrameState();
    effects.firstUpdate(scene, time);
    const renderer = effects._pipeline;
    const frame = scene.frameState;
    const publish = spyOn(ReferenceFrame, "publish").and.callThrough();
    const computeSun = spyOn(
      Simon1994PlanetaryPositions,
      "computeSunPositionInEarthInertialFrame",
    ).and.callThrough();
    const computeMoon = spyOn(
      Simon1994PlanetaryPositions,
      "computeMoonPositionInEarthInertialFrame",
    ).and.callThrough();
    const previousMoon = Cartesian3.clone(renderer._moonDirection);
    scene.camera.setView({ destination: Cartesian3.fromDegrees(12, 30, 5000) });
    renderer.prepareGlobeLighting(frame, time);
    expect(renderer._moonDirection).not.toEqual(previousMoon);
    expect(renderer.getPrimaryLightState().moonContribution).toBeGreaterThan(
      0.0,
    );
    effects.moonlightIntensity = 0;
    renderer.prepareGlobeLighting(frame, time);
    expect(renderer.getPrimaryLightState().moonContribution).toBe(0);
    expect(computeMoon).not.toHaveBeenCalled();
    expect(computeSun).not.toHaveBeenCalled();
    const sun = Cartesian3.clone(renderer._sunDirection);
    const frustum = Cartesian4.clone(renderer._frustum);
    scene.context.uniformState._sceneGISProjectionJitter = new Cartesian2(
      0.01,
      0,
    );
    renderer.prepareGlobeLighting(frame, time);
    expect(renderer._frustum.x).not.toBe(frustum.x);
    renderer.prepareGlobeLighting(
      frame,
      JulianDate.addHours(time, 2, new JulianDate()),
    );
    expect(renderer._sunDirection).not.toEqual(sun);
    expect(computeMoon).toHaveBeenCalledTimes(1);
    expect(computeSun).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    scene.camera.setView({ destination: Cartesian3.fromDegrees(45, 30, 5000) });
    renderer.prepareGlobeLighting(frame, time);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(renderer._frame.cameraPosition).toEqual(scene.camera.positionWC);
  });

  function connectPlanar(options) {
    scene = createScene({ scene3DOnly: true, ...options });
    const world = createWorld();
    scene._initializeWorld(world);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    environment = new SceneGISPlanarEnvironment({
      world,
      showAtmosphere: false,
      showSun: false,
      showMoon: false,
      sunDirection: new Cartesian3(1.0, 0.0, 1.0),
      moonDirection: new Cartesian3(-1.0, 0.0, 1.0),
    });
    environment.connectedCallback({});
    environment.firstUpdate(scene, scene.frameState.time);
    effects = new SceneGISEnvironmentEffects({
      mode: "planar",
      world,
      enabled: true,
      showHeightFog: false,
      showClouds: false,
      // These fixtures isolate physical media; HDR artifacts have their own fixture.
      showBloom: false,
      showLensFlare: false,
    });
    effects.connectedCallback({});
    return world;
  }

  async function publishPlanarResources(warmBothDepths = false) {
    // These existing medium fixtures exercise warm cloud resources. Cold loading
    // is covered by SceneGISDefaultEnvironmentSpec.
    const showClouds = effects.showClouds;
    effects.showClouds = true;
    scene.updateFrameState();
    effects.firstUpdate(scene, scene.frameState.time);
    await pollToPromise(
      function () {
        effects.update(scene, scene.frameState.time);
        return effects.ready;
      },
      { timeout: 60000 },
    );
    if (warmBothDepths) {
      const initialDepth = scene.frameState.useLogDepth;
      scene.frameState.useLogDepth = !initialDepth;
      await pollToPromise(
        () => {
          effects.update(scene, scene.frameState.time);
          return effects.ready;
        },
        { timeout: 60000 },
      );
      scene.frameState.useLogDepth = initialDepth;
    }
    effects.showClouds = showClouds;
  }

  function createLutBuffers() {
    return {
      transmittance: new ArrayBuffer(256 * 64 * 4 * 2),
      scattering: new ArrayBuffer(256 * 128 * 32 * 4 * 2),
      irradiance: new ArrayBuffer(64 * 16 * 4 * 2),
      cloudShape: new ArrayBuffer(128 * 128 * 128),
      cloudDetail: new ArrayBuffer(32 * 32 * 32),
      cloudWeather: new ArrayBuffer(512 * 512 * 4),
      cloudTurbulence: new ArrayBuffer(128 * 128 * 4),
      cloudStbn: new ArrayBuffer(128 * 128 * 64),
    };
  }

  it("identifies paged capture color separately and executes the actual frustum prefix", function () {
    connectGlobeWithDeferredAssets();
    const context = scene.context;
    if (!context.webgl2 || !context.colorBufferFloat) {
      return;
    }
    scene.camera.setView({ destination: Cartesian3.fromDegrees(12, 30, 10) });
    scene.updateFrameState();
    effects.firstUpdate(scene, scene.frameState.time);
    const renderer = effects._pipeline;
    const { transmittance, scattering, irradiance } = createLutBuffers();
    renderer.publishResources(context, {
      transmittance,
      scattering,
      irradiance,
    });
    renderer.prepareGlobeLighting(scene.frameState, scene.frameState.time);
    scene.frameState.passes.render = true;
    renderer._forwardActive = true;
    const pass = new PassState(context);
    pass.viewport = new BoundingRectangle(
      0,
      0,
      context.drawingBufferWidth,
      context.drawingBufferHeight,
    );
    renderer._forwardPassState = pass;
    const draw = spyOn(context, "draw").and.callThrough();
    const instanced = spyOn(context, "glDrawArraysInstanced").and.callThrough();
    const ordinary = spyOn(context._gl, "drawArrays").and.callThrough();
    const collection = scene.primitives.add(
      new PrimitiveCollection({ destroyPrimitives: false }),
    );
    const owners = [0, 1].map(() => {
      const owner = collection.add(
        new SceneGISGaussianPagedPrimitive({
          url: "entry.json",
          modelMatrix: Matrix4.IDENTITY,
          requestRender: () => scene.requestRender(),
        }),
      );
      owner._gpu = new PagedRender(owner, scene.frameState, 1024, 4);
      return owner;
    });
    const [first, second] = owners;
    const gpu = first._gpu;
    const other = second._gpu;
    const captureColor = "SCENEGIS_PAGED_CAPTURE_COLOR";
    const defines = (command) =>
      command.shaderProgram.fragmentShaderSource.defines;
    try {
      const paged = renderer.forwardCommand(gpu.command);
      expect(defines(paged)).toContain(captureColor);
      expect(defines(paged)).toContain("SCENEGIS_TRANSPORT_PREMULTIPLIED");
      const unrelated = DrawCommand.shallowClone(gpu.command);
      unrelated.owner = {};
      const fullMedium = renderer.forwardCommand(unrelated);
      expect(fullMedium.shaderProgram).not.toBe(paged.shaderProgram);
      expect(defines(fullMedium)).toContain("SCENEGIS_FORWARD_RECEIVER");
      expect(defines(fullMedium)).not.toContain(captureColor);
      const wrongVao = DrawCommand.shallowClone(gpu.command);
      wrongVao.vertexArray = other.va;
      expect(renderer.forwardCommand(wrongVao).shaderProgram).toBe(
        fullMedium.shaderProgram,
      );
      const wrongPass = DrawCommand.shallowClone(gpu.command);
      wrongPass.pass = Pass.TRANSLUCENT;
      expect(renderer.forwardCommand(wrongPass).shaderProgram).toBe(
        fullMedium.shaderProgram,
      );
      expect(draw).not.toHaveBeenCalled();
      expect(renderer._gaussianCameraScattering).toBeUndefined();

      Matrix3.clone(Matrix3.IDENTITY, gpu.axes);
      const ids = Float32Array.of(0, 1, 2, 3);
      const groups = {
        camera: [0, 0, 0, 0, 0, -1],
        stride: 1,
        keys: Float32Array.of(150, 100, 50, 1e-5),
      };
      gpu.publish(ids, groups, first._transformRevision);
      const frustum = new PerspectiveFrustum({
        near: 99.99,
        far: 1000,
        fov: 1,
        aspectRatio: 1,
      });

      function drawFrustum(near) {
        frustum.near = near;
        context.uniformState.updateFrustum(frustum);
        const command = renderer.forwardCommand(gpu.command);
        command.execute(context, pass);
        return command;
      }

      const derived = drawFrustum(99.99);
      expect(instanced.calls.mostRecent().args[3]).toBe(2);
      const gl = context._gl;
      const current = gl.getParameter(gl.CURRENT_PROGRAM);
      expect(
        gl.getUniformLocation(current, "u_sgForward_showHeightFog"),
      ).not.toBeNull();
      expect(derived.uniformMap.u_sgForward_showAerialPerspective()).toBeTrue();
      expect(
        gl.getUniformLocation(current, "u_sgForward_cameraScattering"),
      ).toBeNull();
      expect(drawFrustum(0.1)).toBe(derived);
      expect(instanced.calls.mostRecent().args[3]).toBe(3);
      const empty = drawFrustum(170);
      expect(empty.instanceCount).toBe(0);
      expect(instanced).toHaveBeenCalledTimes(2);
      expect(draw).toHaveBeenCalledTimes(2);
      expect(ordinary).not.toHaveBeenCalled();

      frustum.xOffset = 0.2;
      expect(drawFrustum(99.99)).toBe(derived);
      expect(instanced.calls.mostRecent().args[3]).toBe(4);
      frustum.xOffset = 0;
      first._transformRevision++;
      drawFrustum(99.99);
      expect(instanced.calls.mostRecent().args[3]).toBe(4);
      const resorted = { ...groups, keys: Float32Array.of(150, 80, 50, 1e-5) };
      gpu.publish(ids, resorted, first._transformRevision);
      expect(drawFrustum(99.99)).toBe(derived);
      expect(instanced.calls.mostRecent().args[3]).toBe(1);

      unrelated.instanceCount = 4;
      renderer.forwardCommand(unrelated).execute(context, pass);
      expect(instanced.calls.mostRecent().args[3]).toBe(4);
      expect(
        gl.getUniformLocation(
          gl.getParameter(gl.CURRENT_PROGRAM),
          "u_sgForward_aerialPerspectiveDistanceScale",
        ),
      ).not.toBeNull();

      other.publish(ids);
      renderer.forwardCommand(other.command).execute(context, pass);
      expect(instanced.calls.mostRecent().args[3]).toBe(4);
      expect(gpu.command.instanceCount).toBe(4);
      expect(renderer._gaussianCameraScattering).toBeUndefined();

      expect(collection.remove(first)).toBeTrue();
      expect(first.isDestroyed()).toBeFalse();
      expect(gpu.texture.isDestroyed()).toBeFalse();
      collection.add(first);
      expect(drawFrustum(99.99)).toBe(derived);
      expect(instanced.calls.mostRecent().args[3]).toBe(1);
    } finally {
      for (const owner of owners) {
        collection.remove(owner);
        owner.destroy();
      }
    }
  });

  function setupPagedColorStartup(hasParallelCompile) {
    connectGlobeWithDeferredAssets();
    const context = scene.context;
    if (!context.webgl2 || !context.colorBufferFloat) {
      return;
    }
    scene.highDynamicRange = false;
    scene.logarithmicDepthBuffer = false;
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(12, 30, 10),
    });
    scene.updateFrameState();
    const frame = scene.frameState;
    effects.firstUpdate(scene, frame.time);
    const renderer = effects._pipeline;
    const { transmittance, scattering, irradiance } = createLutBuffers();
    renderer.publishResources(context, {
      transmittance,
      scattering,
      irradiance,
    });
    renderer.prepareGlobeLighting(frame, frame.time);
    frame.passes.render = true;
    const pass = new PassState(context);
    pass.viewport = new BoundingRectangle(
      0,
      0,
      context.drawingBufferWidth,
      context.drawingBufferHeight,
    );
    renderer._forwardActive = true;
    renderer._forwardPassState = pass;

    const gl = context._gl;
    const getExtension = gl.getExtension.bind(gl);
    const extension = spyOn(gl, "getExtension").and.callFake((name) =>
      name === "KHR_parallel_shader_compile"
        ? hasParallelCompile
          ? {}
          : null
        : getExtension(name),
    );
    const probes = [];
    const shaderPrototype = Object.getPrototypeOf(
      renderer.currentAerialProgram(),
    );
    const prepare = spyOn(shaderPrototype, "_prepare").and.callFake(
      function () {
        probes.push(this);
        return false;
      },
    );
    const workers = [];
    spyOn(window, "Worker").and.callFake(function () {
      const worker = {
        postMessage: jasmine.createSpy(),
        terminate: jasmine.createSpy(),
      };
      workers.push(worker);
      return worker;
    });
    function addOwner(...parents) {
      const owner = new SceneGISGaussianPagedPrimitive({
        url: "entry.json",
        modelMatrix: Matrix4.IDENTITY,
        requestRender: () => scene.requestRender(),
      });
      for (const parent of parents.length ? parents : [scene.primitives]) {
        parent.add(owner);
      }
      owner.update(frame);
      expect(owner.state).toBe("loading");
      if (hasParallelCompile) {
        expect(scene._sceneGISEnvironmentEffectsPipeline).toBe(renderer);
        expect(renderer.currentAerialProgram()).toBeDefined();
        expect(scene.logarithmicDepthBuffer).toBeFalsy();
        expect(frame.useLogDepth).toBeFalsy();
        expect(renderer._perspective).toBeTrue();
        expect(owner._firstColorPreparationAttempted).toBeTrue();
      }
      return owner;
    }
    function drawFirst(owner, makeViewportIneligible = false) {
      // Let the real render and publication paths run with a one-root asset.
      owner._asset = {
        spec: { roots: 1, nodes: 1 },
        raw: new Uint32Array(8),
        centers: new Float32Array(3),
      };
      owner._bounds = new BoundingSphere(Cartesian3.ZERO, 2);
      owner._state = "preparing";
      frame.frameNumber++;
      owner.update(frame);
      const coordinator = workers.at(-1);
      coordinator.onmessage({ data: { type: "coordinatorReady" } });
      coordinator.onmessage({ data: { type: "ready" } });
      frame.frameNumber++;
      owner.update(frame);
      coordinator.onmessage({
        data: {
          type: "order",
          id: owner._flight.id,
          base: 0,
          target: 1,
          ids: Float32Array.of(0),
        },
      });
      frame.frameNumber++;
      owner.update(frame);
      expect(owner.ready).toBeTrue();
      expect(frame.commandList).toContain(owner._gpu.command);
      expect(scene.highDynamicRange).toBeFalse();
      expect(scene._hdr).toBeTrue();

      if (makeViewportIneligible) {
        pass.viewport.width--;
      }
      context.uniformState.update(frame);
      const hdr = DerivedCommand.createHdrCommand(
        owner._gpu.command,
        context,
      ).command;
      renderer._forwardActive = true;
      renderer._forwardPassState = pass;
      const color = renderer.forwardCommand(hdr);
      const draw = spyOn(context, "glDrawArraysInstanced").and.callThrough();
      color.execute(context, pass);
      expect(draw).toHaveBeenCalledTimes(1);
      expect(draw.calls.mostRecent().args[3]).toBe(1);
      return color.shaderProgram;
    }
    return {
      addOwner,
      context,
      frame,
      probes,
      prepare,
      renderer,
      drawFirst,
      extension,
    };
  }

  it("polls paged color startup on idle ticks and uses the prepared program immediately in the actual draw", function () {
    const setup = setupPagedColorStartup(true);
    if (!setup) {
      return;
    }
    const { addOwner, frame, probes, prepare, renderer, drawFirst } = setup;
    scene.requestRenderMode = true;
    scene.maximumRenderTimeChange = Infinity;
    scene.globe.show = false;
    scene.render(frame.time);
    const owner = addOwner();
    expect(probes.length).toBe(1);
    expect(frame.afterRender.length).toBe(0);
    const [forward] = probes;
    prepare.and.callFake(function () {
      probes.push(this);
      return true;
    });

    const frameNumber = frame.frameNumber;
    const postRender = jasmine.createSpy("postRender");
    scene.postRender.addEventListener(postRender);
    scene.render(frame.time);
    scene.render(frame.time);
    expect(probes).toEqual([forward, forward]);
    expect(frame.frameNumber).toBe(frameNumber);
    expect(postRender).not.toHaveBeenCalled();
    expect(renderer._gaussianCameraScattering).toBeUndefined();
    expect(owner._gpu).toBeUndefined();
    const actual = drawFirst(owner);
    expect(actual).toBe(forward);
    expect(renderer._gaussianCameraScattering).toBeUndefined();
    expect(forward.fragmentShaderSource.defines).toContain("HDR");
    expect(forward.fragmentShaderSource.defines).toContain(
      "SCENEGIS_PAGED_CAPTURE_COLOR",
    );
    for (const callback of frame.afterRender.splice(0)) {
      callback();
    }
    expect(owner._firstColorPreparation).toBeUndefined();
    expect(owner._gpu.program._cachedShader.count).toBe(1);
    expect(renderer._pagedColorPreparations.size).toBe(0);
  });

  it("releases shared paged color startup references on leaving or invalidating the view", function () {
    const setup = setupPagedColorStartup(true);
    if (!setup) {
      return;
    }
    const { addOwner, context, frame, probes, renderer } = setup;
    const parent = scene.primitives.add(
      new PrimitiveCollection({ destroyPrimitives: false }),
    );
    const first = addOwner(parent);
    const second = addOwner();
    const [forward] = probes;
    try {
      expect(probes).toEqual([forward, forward]);
      const base = acquirePagedColorProgram(context);
      base.destroy();
      expect(base._cachedShader.count).toBe(2);

      expect(parent.remove(first)).toBeTrue();
      expect(first.isDestroyed()).toBeFalse();
      expect(first._firstColorPreparation).toBeUndefined();
      expect(base._cachedShader.count).toBe(1);
      expect(renderer._pagedColorPreparations.size).toBe(1);
      const afterDeadline = performance.now() + 2001;
      const clock = spyOn(performance, "now").and.returnValue(afterDeadline);
      scene.preUpdate.raiseEvent(scene, frame.time);
      expect(probes.length).toBe(2);
      expect(frame.afterRender.length).toBe(0);
      clock.and.callThrough();

      // The scene still owns the other loading primitive, but the predicted
      // program is invalid as soon as the view changes its depth encoding.
      scene.logarithmicDepthBuffer = true;
      scene.preUpdate.raiseEvent(scene, frame.time);
      expect(second._firstColorPreparation).toBeUndefined();
      expect(base._cachedShader.count).toBe(0);
      expect(renderer._pagedColorPreparations.size).toBe(0);
      expect(frame.afterRender.length).toBe(0);
      context.shaderCache.destroyReleasedShaderPrograms();
      expect(base.isDestroyed()).toBeTrue();
      expect(forward.isDestroyed()).toBeTrue();

      scene.logarithmicDepthBuffer = false;
      const third = addOwner();
      expect(third._firstColorPreparation).toBeDefined();
      renderer.detach();
      expect(third._firstColorPreparation).toBeUndefined();
      expect(renderer._pagedColorPreparations.size).toBe(0);
    } finally {
      first.destroy();
    }
  });

  it("keeps paged color startup on any visible collection path", function () {
    const setup = setupPagedColorStartup(true);
    if (!setup) {
      return;
    }
    const { addOwner, context, frame, probes } = setup;
    const hidden = scene.primitives.add(
      new PrimitiveCollection({ show: false, destroyPrimitives: false }),
    );
    const visible = scene.primitives.add(
      new PrimitiveCollection({ destroyPrimitives: false }),
    );
    const owner = addOwner(hidden, visible);
    try {
      expect(probes.length).toBe(1);
      const base = acquirePagedColorProgram(context);
      base.destroy();
      expect(base._cachedShader.count).toBe(1);
      const preparation = owner._firstColorPreparation;
      scene.preUpdate.raiseEvent(scene, frame.time);
      expect(owner._firstColorPreparation).toBe(preparation);

      hidden.show = true;
      visible.show = false;
      scene.preUpdate.raiseEvent(scene, frame.time);
      expect(owner._firstColorPreparation).toBe(preparation);
      expect(visible.primitiveRemoved.numberOfListeners).toBe(0);
      expect(hidden.primitiveRemoved.numberOfListeners).toBe(1);
      expect(visible.remove(owner)).toBeTrue();
      expect(owner._firstColorPreparation).toBe(preparation);

      hidden.show = false;
      scene.preUpdate.raiseEvent(scene, frame.time);
      expect(hidden.contains(owner)).toBeTrue();
      expect(owner.isDestroyed()).toBeFalse();
      expect(owner._firstColorPreparation).toBeUndefined();
      expect(base._cachedShader.count).toBe(0);
      expect(hidden.primitiveRemoved.numberOfListeners).toBe(0);
    } finally {
      visible.remove(owner);
      hidden.remove(owner);
      owner.destroy();
    }
  });

  it("does not reattach a stopped paged color startup listener during removal", function () {
    const setup = setupPagedColorStartup(true);
    if (!setup) {
      return;
    }
    const { addOwner, context, probes } = setup;
    const hidden = scene.primitives.add(
      new PrimitiveCollection({ show: false, destroyPrimitives: false }),
    );
    const visible = scene.primitives.add(
      new PrimitiveCollection({ destroyPrimitives: false }),
    );
    // This listener runs first. Event still calls the stopped listener in the
    // same dispatch, while the owner is already reachable by another path.
    visible.primitiveRemoved.addEventListener((removed) => {
      removed.show = false;
    });
    const owner = addOwner(hidden, visible);
    try {
      expect(probes.length).toBe(1);
      const base = acquirePagedColorProgram(context);
      base.destroy();
      expect(base._cachedShader.count).toBe(1);
      hidden.show = true;
      expect(visible.remove(owner)).toBeTrue();
      expect(owner._firstColorPreparation).toBeUndefined();
      expect(base._cachedShader.count).toBe(0);
      expect(hidden.primitiveRemoved.numberOfListeners).toBe(0);
    } finally {
      hidden.remove(owner);
      owner.destroy();
    }
  });

  it("keeps the real paged color path when startup has no parallel extension", function () {
    const setup = setupPagedColorStartup(false);
    if (!setup) {
      return;
    }
    const { addOwner, extension, frame, prepare, drawFirst, renderer } = setup;
    const owner = addOwner();
    frame.frameNumber++;
    owner.update(frame);
    expect(
      extension.calls
        .allArgs()
        .filter(([name]) => name === "KHR_parallel_shader_compile").length,
    ).toBe(1);
    expect(prepare).not.toHaveBeenCalled();
    expect(owner._firstColorPreparation).toBeUndefined();
    expect(frame.afterRender.length).toBe(0);
    const actual = drawFirst(owner);
    expect(actual.fragmentShaderSource.defines).toContain(
      "SCENEGIS_PAGED_CAPTURE_COLOR",
    );
    expect(renderer._gaussianCameraScattering).toBeUndefined();
  });

  it("uses the prepared paged receiver even when the viewport disables the prefix", function () {
    const setup = setupPagedColorStartup(true);
    if (!setup) {
      return;
    }
    const { addOwner, frame, probes, drawFirst, renderer } = setup;
    const owner = addOwner();
    const [expectedForward] = probes;
    const actual = drawFirst(owner, true);
    expect(actual).toBe(expectedForward);
    expect(owner.error).toBeUndefined();
    expect(owner.ready).toBeTrue();
    expect(renderer._gaussianCameraScattering).toBeUndefined();
    for (const callback of frame.afterRender.splice(0)) {
      callback();
    }
    expect(owner._firstColorPreparation).toBeUndefined();
    expect(owner._gpu.program._cachedShader.count).toBe(1);
  });

  function createThinCloudBuffers(mode) {
    const buffers = createLutBuffers(mode);
    const channels = 1;
    const shape = new Uint8Array(buffers.cloudShape);
    for (let z = 0; z < 128; z++) {
      for (let y = 0; y < 128; y++) {
        if (y % 20 >= 8) {
          continue;
        }
        for (let x = 0; x < 128; x++) {
          const offset = ((z * 128 + y) * 128 + x) * channels;
          shape.fill(255, offset, offset + channels);
        }
      }
    }
    new Uint8Array(buffers.cloudDetail).fill(255);
    new Uint8Array(buffers.cloudWeather).fill(255);
    new Uint8Array(buffers.cloudTurbulence).fill(128);
    return buffers;
  }

  function readCenterPixel() {
    return Array.from(scene.context.readPixels({ width: 1, height: 1 }));
  }

  function readFramePixels() {
    return Array.from(
      scene.context.readPixels({
        width: scene.context.drawingBufferWidth,
        height: scene.context.drawingBufferHeight,
      }),
    );
  }

  function maximumRgbDelta(left, right) {
    let maximum = 0;
    for (let index = 0; index < left.length; index += 4) {
      maximum = Math.max(
        maximum,
        Math.abs(left[index] - right[index]) +
          Math.abs(left[index + 1] - right[index + 1]) +
          Math.abs(left[index + 2] - right[index + 2]),
      );
    }
    return maximum;
  }

  function rgbEnergy(pixel) {
    return pixel[0] + pixel[1] + pixel[2];
  }

  function decodeFloat16(bits) {
    const sign = bits & 0x8000 ? -1.0 : 1.0;
    const exponent = (bits >>> 10) & 0x1f;
    const fraction = bits & 0x3ff;
    if (exponent === 0) {
      return sign * Math.pow(2.0, -14.0) * (fraction / 1024.0);
    }
    if (exponent === 0x1f) {
      return fraction === 0 ? sign * Infinity : Number.NaN;
    }
    return sign * Math.pow(2.0, exponent - 15.0) * (1.0 + fraction / 1024.0);
  }

  function encodeFloat16(value) {
    const clamped = Math.min(Math.max(value, -65504.0), 65504.0);
    const float = new Float32Array([clamped]);
    const bits = new Uint32Array(float.buffer)[0];
    const sign = (bits >>> 16) & 0x8000;
    let exponent = ((bits >>> 23) & 0xff) - 127 + 15;
    let mantissa = bits & 0x7fffff;
    if (exponent <= 0) {
      if (exponent < -10) {
        return sign;
      }
      mantissa = (mantissa | 0x800000) >>> (1 - exponent);
      return sign | ((mantissa + 0x1000) >>> 13);
    }
    if (exponent >= 31) {
      return sign | 0x7bff;
    }
    mantissa += 0x1000;
    if (mantissa & 0x800000) {
      mantissa = 0;
      exponent++;
    }
    return sign | (Math.min(exponent, 30) << 10) | (mantissa >>> 13);
  }

  function copyConstantHalfTexture(texture, value) {
    const values = new Uint16Array(texture.width * texture.height * 4);
    const encoded = value.map(encodeFloat16);
    for (let index = 0; index < values.length; index += 4) {
      values.set(encoded, index);
    }
    texture.copyFrom({
      source: {
        width: texture.width,
        height: texture.height,
        arrayBufferView: values,
      },
    });
  }

  function expectFiniteHdrStorage(pixel) {
    for (let channel = 0; channel < 3; channel++) {
      expect(Number.isFinite(pixel[channel])).toBe(true);
      expect(Math.abs(pixel[channel])).toBeLessThanOrEqual(65504.0);
    }
  }

  function readHalfTexturePixel(texture, x, y) {
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [texture],
      destroyAttachments: false,
    });
    try {
      return Array.from(
        scene.context.readPixels({ framebuffer, x, y, width: 1, height: 1 }),
        decodeFloat16,
      );
    } finally {
      framebuffer.destroy();
    }
  }

  function readHalfTexturePixels(texture) {
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [texture],
      destroyAttachments: false,
    });
    try {
      const values = Array.from(
        scene.context.readPixels({
          framebuffer,
          x: 0,
          y: 0,
          width: texture.width,
          height: texture.height,
        }),
        decodeFloat16,
      );
      const pixels = [];
      for (let offset = 0; offset < values.length; offset += 4) {
        pixels.push(values.slice(offset, offset + 4));
      }
      return pixels;
    } finally {
      framebuffer.destroy();
    }
  }

  function readHalfTextureRawBits(texture) {
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [texture],
      destroyAttachments: false,
    });
    try {
      return Uint16Array.from(
        scene.context.readPixels({
          framebuffer,
          width: texture.width,
          height: texture.height,
        }),
      );
    } finally {
      framebuffer.destroy();
    }
  }

  function executeHalfFloatQuad(sources, options = {}) {
    const materialIndex = sources.findIndex((source) =>
      source.includes("float sceneGISCloudDensitySample("),
    );
    if (
      materialIndex >= 0 &&
      !sources.some((source) =>
        source.includes("vec4 sceneGISGlobeCloudLayerDescriptor("),
      )
    ) {
      sources = [...sources];
      sources.splice(materialIndex, 0, globeCloudSource);
    }
    const width = options.width ?? 1;
    const height = options.height ?? 1;
    const texture = new Texture({
      context: scene.context,
      width,
      height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [texture],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(0, 0, width, height);
    const command = scene.context.createViewportQuadCommand(
      new ShaderSource({
        defines: options.defines ?? [],
        sources,
      }),
      {
        uniformMap: {
          u_nightAmbientIntensity: () => effects?.nightAmbientIntensity ?? 1,
          ...options.uniformMap,
        },
        framebuffer,
      },
    );
    try {
      command.execute(scene.context, passState);
      return readHalfTexturePixels(texture);
    } finally {
      command.shaderProgram.destroy();
      framebuffer.destroy();
      texture.destroy();
    }
  }

  function readCloudMrtRawBits() {
    const framebuffer = effects._pipeline._resources.cloudFramebuffer;
    return {
      color: readHalfTextureRawBits(framebuffer.getColorTexture(0)),
      distance: readHalfTextureRawBits(framebuffer.getColorTexture(1)),
    };
  }

  function readTexture3DMip(texture, lod, size) {
    const output = new Texture({
      context: scene.context,
      width: size,
      height: size * size,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [output],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(0, 0, size, size * size);
    const command = scene.context.createViewportQuadCommand(
      `precision highp float;
      precision highp sampler3D;
      uniform sampler3D u_texture;
      uniform float u_lod;
      uniform int u_size;
      void main() {
        ivec2 pixel = ivec2(gl_FragCoord.xy);
        int y = pixel.y % u_size;
        int z = pixel.y / u_size;
        vec3 coordinate =
          (vec3(float(pixel.x), float(y), float(z)) + 0.5) /
          float(u_size);
        float value = textureLod(u_texture, coordinate, u_lod).r;
        out_FragColor = vec4(value, value, value, 1.0);
      }`,
      {
        uniformMap: {
          u_texture: () => texture,
          u_lod: () => lod,
          u_size: () => size,
        },
        framebuffer,
      },
    );
    try {
      command.execute(scene.context, passState);
      const pixels = scene.context.readPixels({
        framebuffer,
        width: size,
        height: size * size,
      });
      return Array.from(
        { length: size * size * size },
        (_, index) => pixels[index * 4],
      );
    } finally {
      command.shaderProgram.destroy();
      framebuffer.destroy();
      output.destroy();
    }
  }

  function readResolvedDepthEvidence(depthTexture, useLogDepth) {
    const output = new Texture({
      context: scene.context,
      width: depthTexture.width,
      height: depthTexture.height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [output],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(
      0,
      0,
      depthTexture.width,
      depthTexture.height,
    );
    const fragmentShaderSource = new ShaderSource({
      defines: useLogDepth ? ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"] : [],
      sources: [
        `precision highp float;
      in vec2 v_textureCoordinates;
      uniform sampler2D u_depthTexture;
      void main() {
        float rawDepth = texture(u_depthTexture, v_textureCoordinates).r;
        float resolvedDepth = czm_readDepth(
          u_depthTexture, v_textureCoordinates);
        bool clearDepth = rawDepth == 0.0 || rawDepth == 1.0;
        float distanceToGeometry = 0.0;
        if (!clearDepth) {
          vec4 eye = czm_windowToEyeCoordinates(
            vec4(gl_FragCoord.xy, resolvedDepth, 1.0));
          eye /= eye.w;
          distanceToGeometry = length(eye.xyz);
        }
        out_FragColor = vec4(
          (1.0 - rawDepth) * 1.0e7,
          (1.0 - resolvedDepth) * 1.0e7,
          distanceToGeometry / 1.0e6,
          clearDepth ? 0.0 : 1.0);
      }`,
      ],
    });
    const command = scene.context.createViewportQuadCommand(
      fragmentShaderSource,
      {
        uniformMap: {
          u_depthTexture: () => depthTexture,
        },
        framebuffer,
      },
    );
    try {
      command.execute(scene.context, passState);
      return readHalfTexturePixels(output);
    } finally {
      command.shaderProgram.destroy();
      framebuffer.destroy();
      output.destroy();
    }
  }

  function readDirectDepthEvidence(depthTexture, useLogDepth) {
    const output = new Texture({
      context: scene.context,
      width: depthTexture.width,
      height: depthTexture.height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [output],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(
      0,
      0,
      depthTexture.width,
      depthTexture.height,
    );
    const fragmentShaderSource = new ShaderSource({
      defines: useLogDepth ? ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"] : [],
      sources: [
        `precision highp float;
      in vec2 v_textureCoordinates;
      uniform sampler2D u_depthTexture;
      void main() {
        float rawDepth = texture(u_depthTexture, v_textureCoordinates).r;
        float resolvedDepth = czm_readDepth(
          u_depthTexture, v_textureCoordinates);
        bool clearDepth = rawDepth == 0.0 || rawDepth == 1.0;
        float distanceToGeometry = 0.0;
        if (!clearDepth) {
          vec4 eye = czm_windowToEyeCoordinates(
            vec4(gl_FragCoord.xy, resolvedDepth, 1.0));
          eye /= eye.w;
          distanceToGeometry = length(eye.xyz);
        }
        out_FragColor = vec4(
          rawDepth,
          resolvedDepth,
          distanceToGeometry / 1.0e6,
          clearDepth ? 0.0 : 1.0);
      }`,
      ],
    });
    const command = scene.context.createViewportQuadCommand(
      fragmentShaderSource,
      {
        uniformMap: {
          u_depthTexture: () => depthTexture,
        },
        framebuffer,
      },
    );
    try {
      command.execute(scene.context, passState);
      return readHalfTexturePixels(output);
    } finally {
      command.shaderProgram.destroy();
      framebuffer.destroy();
      output.destroy();
    }
  }

  function createCloudReplayTarget(width, height) {
    const color = new Texture({
      context: scene.context,
      width,
      height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const distance = new Texture({
      context: scene.context,
      width,
      height,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [color, distance],
      destroyAttachments: false,
    });
    return {
      framebuffer,
      read() {
        return {
          color: readHalfTextureRawBits(color),
          distance: readHalfTextureRawBits(distance),
        };
      },
      destroy() {
        framebuffer.destroy();
        color.destroy();
        distance.destroy();
      },
    };
  }

  function expectCloudReplayStagesExact(
    globe,
    renderDepth,
    depthTexture,
    context,
  ) {
    const resources = effects._pipeline._resources;
    const command = resources.cloudCommand;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const definitions = scene.frameState.useLogDepth
      ? ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"]
      : [];
    const stages = [
      {
        name: "sentinel",
        source: cloudReplaySentinelFragmentSource,
        defines: definitions,
      },
      {
        name: "ray",
        source: cloudReplayRayFragmentSource,
        defines: definitions,
      },
      {
        name: "density",
        source: cloudFragmentSource,
        defines: [...definitions, "SCENEGIS_CLOUD_REPLAY_DENSITY_ONLY"],
      },
      {
        name: "full",
        program: scene.frameState.useLogDepth
          ? originalLogarithmic
          : originalLinear,
      },
    ];
    try {
      for (const stage of stages) {
        const ownsProgram = !stage.program;
        const program =
          stage.program ??
          createEnvironmentEffectsProgramForSpecs(
            scene.context,
            stage.source,
            globe,
            stage.defines,
          );
        let targetA;
        let targetB;
        let ownerFramebuffer;
        try {
          resources.cloudProgram = program;
          resources.cloudLogDepthProgram = program;
          effects._pipeline.invalidateCloudHistory("spec-replay-stage");
          renderDepth(1.0);
          const ownerA = readCloudMrtRawBits();
          renderDepth(1.0);
          const ownerB = readCloudMrtRawBits();
          expect(ownerB.color)
            .withContext(`${context}/${stage.name}/owner/color`)
            .toEqual(ownerA.color);
          expect(ownerB.distance)
            .withContext(`${context}/${stage.name}/owner/distance`)
            .toEqual(ownerA.distance);

          ownerFramebuffer = command.framebuffer;
          const width = resources.cloudFramebuffer.getColorTexture(0).width;
          const height = resources.cloudFramebuffer.getColorTexture(0).height;
          targetA = createCloudReplayTarget(width, height);
          targetB = createCloudReplayTarget(width, height);
          effects._pipeline._depthTexture = depthTexture;
          command.framebuffer = targetA.framebuffer;
          command.execute(
            scene.context,
            effects._pipeline._cloudPass._tracePassState,
          );
          const independentA = targetA.read();
          command.framebuffer = targetB.framebuffer;
          command.execute(
            scene.context,
            effects._pipeline._cloudPass._tracePassState,
          );
          const independentB = targetB.read();
          effects._pipeline._depthTexture = undefined;
          command.framebuffer = ownerFramebuffer;
          expect(independentB.color)
            .withContext(`${context}/${stage.name}/independent/color`)
            .toEqual(independentA.color);
          expect(independentB.distance)
            .withContext(`${context}/${stage.name}/independent/distance`)
            .toEqual(independentA.distance);
        } finally {
          command.framebuffer = ownerFramebuffer;
          effects._pipeline._depthTexture = undefined;
          targetA?.destroy();
          targetB?.destroy();
          if (ownsProgram) {
            program.destroy();
          }
        }
      }
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
    }
  }

  function installSolidCloudTestTextures() {
    installControlledCloudTestTextures("planar");
  }

  function installSolidCloudOccupancy() {
    const texture = effects._pipeline._resources.cloudOccupancyTexture;
    texture.copyFrom({
      source: {
        width: texture.width,
        height: texture.height,
        depth: texture.depth,
        arrayBufferView: new Uint8Array(
          texture.width * texture.height * texture.depth,
        ).fill(255),
      },
    });
    // A constant base remains the same under averaging, so this test-only
    // replacement updates every allocated level without raw GL access.
    texture.generateMipmap();
  }

  function installControlledAtmosphereTextures(
    mode,
    incidents = { sun: [0.8, 0.7, 0.6], sky: [0.1, 0.12, 0.16] },
  ) {
    const resources = effects._pipeline._resources;
    const sunIncident = incidents.sun;
    const skyIncident = incidents.sky;
    const solar = [1.474, 1.8504, 1.91198];
    copyConstantHalfTexture(resources.transmittanceTexture, [
      ...sunIncident,
      1.0,
    ]);
    const irradiance = skyIncident.map(function (value, channel) {
      const direct = mode === "planar" ? sunIncident[channel] : 0.0;
      return solar[channel] * (value + direct);
    });
    copyConstantHalfTexture(resources.irradianceTexture, [...irradiance, 1.0]);
    return { sunIncident, skyIncident };
  }

  function installFixedCloudStbn() {
    const texture = effects._pipeline._resources.cloudStbnTexture;
    texture.copyFrom({
      source: {
        width: texture.width,
        height: texture.height,
        depth: texture.depth,
        arrayBufferView: new Uint8Array(
          texture.width * texture.height * texture.depth,
        ),
      },
    });
  }

  function installCloudWeatherRamp() {
    const texture = effects._pipeline._resources.cloudWeatherTexture;
    const values = new Uint8Array(texture.width * texture.height * 4);
    for (let y = 0; y < texture.height; y++) {
      for (let x = 0; x < texture.width; x++) {
        const value = Math.round((255.0 * x) / (texture.width - 1));
        values.fill(
          value,
          (y * texture.width + x) * 4,
          (y * texture.width + x + 1) * 4,
        );
      }
    }
    texture.copyFrom({
      source: {
        width: texture.width,
        height: texture.height,
        arrayBufferView: values,
      },
    });
  }

  function installControlledCloudTestTextures(mode, ramp = false) {
    const resources = effects._pipeline._resources;
    const fillTexture = function (texture, kind) {
      const depth = texture.depth ?? 1;
      const channels = texture.pixelFormat === PixelFormat.RED ? 1 : 4;
      const values = new Uint8Array(
        texture.width * texture.height * depth * channels,
      );
      for (let z = 0; z < depth; z++) {
        for (let y = 0; y < texture.height; y++) {
          for (let x = 0; x < texture.width; x++) {
            const offset =
              ((z * texture.height + y) * texture.width + x) * channels;
            const value = ramp
              ? Math.round(96 + (159 * x) / Math.max(texture.width - 1, 1))
              : kind === "turbulence"
                ? 128
                : 255;
            values.fill(value, offset, offset + channels);
          }
        }
      }
      const source = {
        width: texture.width,
        height: texture.height,
        arrayBufferView: values,
      };
      if (texture.depth !== undefined) {
        source.depth = texture.depth;
      }
      texture.copyFrom({
        source,
      });
      texture.generateMipmap();
    };
    fillTexture(resources.cloudShapeTexture, "shape");
    installSolidCloudOccupancy();
    fillTexture(resources.cloudDetailTexture, "detail");
    fillTexture(resources.cloudTurbulenceTexture, "turbulence");
    const weather = new Uint8Array(
      resources.cloudWeatherTexture.width *
        resources.cloudWeatherTexture.height *
        4,
    );
    for (let y = 0; y < resources.cloudWeatherTexture.height; y++) {
      for (let x = 0; x < resources.cloudWeatherTexture.width; x++) {
        const value = ramp
          ? Math.round(
              96 +
                (159 * x) /
                  Math.max(resources.cloudWeatherTexture.width - 1, 1),
            )
          : 255;
        weather.fill(
          value,
          (y * resources.cloudWeatherTexture.width + x) * 4,
          (y * resources.cloudWeatherTexture.width + x + 1) * 4,
        );
      }
    }
    resources.cloudWeatherTexture.copyFrom({
      source: {
        width: resources.cloudWeatherTexture.width,
        height: resources.cloudWeatherTexture.height,
        arrayBufferView: weather,
      },
    });
    resources.cloudStbnTexture.copyFrom({
      source: {
        width: resources.cloudStbnTexture.width,
        height: resources.cloudStbnTexture.height,
        depth: resources.cloudStbnTexture.depth,
        arrayBufferView: new Uint8Array(
          resources.cloudStbnTexture.width *
            resources.cloudStbnTexture.height *
            resources.cloudStbnTexture.depth,
        ),
      },
    });
    return installControlledAtmosphereTextures(mode);
  }

  function installMipSensitiveGlobeCloudTextures() {
    const resources = effects._pipeline._resources;
    const fillVolume = function (texture, blockSize, invert) {
      const values = new Uint8Array(
        texture.width * texture.height * texture.depth,
      );
      for (let z = 0; z < texture.depth; z++) {
        for (let y = 0; y < texture.height; y++) {
          for (let x = 0; x < texture.width; x++) {
            const high =
              (Math.floor(x / blockSize) +
                Math.floor(y / blockSize) +
                Math.floor(z / blockSize)) %
                2 ===
              0;
            values[(z * texture.height + y) * texture.width + x] =
              high !== invert ? 255 : 32;
          }
        }
      }
      texture.copyFrom({
        source: {
          width: texture.width,
          height: texture.height,
          depth: texture.depth,
          arrayBufferView: values,
        },
      });
      texture.generateMipmap();
    };
    fillVolume(resources.cloudShapeTexture, 4, false);
    fillVolume(resources.cloudDetailTexture, 2, true);
    installSolidCloudOccupancy();
    installCloudWeatherRamp();
    installFixedCloudStbn();
  }

  function createMipWitnessTexture(mipmapped, invert) {
    const resources = effects._pipeline._resources;
    const size = 8;
    const base = new Uint8Array(size * size * size * 4);
    for (let z = 0; z < size; z++) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const high =
            (Math.floor(x / 2) + Math.floor(y / 2) + Math.floor(z / 2)) % 2 ===
            0;
          const value = high !== invert ? 255 : 32;
          base.fill(
            value,
            ((z * size + y) * size + x) * 4,
            ((z * size + y) * size + x + 1) * 4,
          );
        }
      }
    }
    const mipLevels = [];
    for (const levelSize of [4, 2, 1]) {
      mipLevels.push(
        new Uint8Array(levelSize * levelSize * levelSize * 4).fill(96),
      );
    }
    const RuntimeTexture3D = resources.cloudShapeTexture.constructor;
    return new RuntimeTexture3D({
      context: scene.context,
      width: size,
      height: size,
      depth: size,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: mipmapped
        ? { arrayBufferView: base, mipLevels }
        : { arrayBufferView: base },
      sampler: new Sampler({
        wrapS: TextureWrap.REPEAT,
        wrapT: TextureWrap.REPEAT,
        wrapR: TextureWrap.REPEAT,
        minificationFilter: mipmapped
          ? TextureMinificationFilter.LINEAR_MIPMAP_LINEAR
          : TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
      }),
      flipY: false,
    });
  }

  async function connectControlledCloudMode(mode, beforeFirstUpdate) {
    if (mode === "planar") {
      connectPlanar();
      environment.sunDirection = Cartesian3.UNIT_Z;
      effects.showAtmosphere = false;
      effects.showAerialPerspective = false;
      effects.showHeightFog = false;
      effects.showClouds = true;
      effects.cloudCoverage = 1.0;
      effects.cloudDensity = 0.001;
      await publishPlanarResources();
      return;
    }
    scene = createScene({ orderIndependentTranslucency: false });
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
      showAtmosphere: false,
      showAerialPerspective: false,
      showHeightFog: false,
      showClouds: true,
      cloudCoverage: 1.0,
      cloudDensity: 0.001,
      // Keep the controlled fixture's historical 1500-6000 m shell explicit.
      // The product Globe default follows the pinned reference at 750 m.
      cloudBaseHeight: 1500.0,
    });
    effects.connectedCallback({});
    if (typeof beforeFirstUpdate === "function") {
      beforeFirstUpdate();
    }
    scene.updateFrameState();
    effects.firstUpdate(scene, scene.frameState.time);
    await pollToPromise(
      function () {
        effects.update(scene, scene.frameState.time);
        return effects.ready;
      },
      { timeout: 60000 },
    );
  }

  function disconnectControlledCloudMode() {
    if (effects?._element) {
      effects.disconnectedCallback(effects._element);
    }
    if (environment?._element) {
      environment.disconnectedCallback(environment._element);
    }
    if (scene && !scene.isDestroyed()) {
      scene.destroyForSpecs();
    }
    scene = undefined;
    effects = undefined;
    environment = undefined;
  }

  function renderControlledCloudSample(
    mode,
    materialPhase,
    orthographic,
    logarithmicDepth,
    localDirection = Cartesian3.UNIT_Z,
    farDistance = 20000.0,
    cameraHeight = 1000.0,
  ) {
    const phase =
      typeof materialPhase === "number"
        ? { x: materialPhase, y: 0.0 }
        : materialPhase;
    const longitude = CesiumMath.toDegrees(phase.x / 6360000.0);
    const latitude = CesiumMath.toDegrees(phase.y / 6360000.0);
    const normalizedLocalDirection = Cartesian3.normalize(
      localDirection,
      new Cartesian3(),
    );
    const localRight = Cartesian3.cross(
      normalizedLocalDirection,
      Cartesian3.UNIT_Z,
      new Cartesian3(),
    );
    if (Cartesian3.magnitudeSquared(localRight) < 1.0e-8) {
      Cartesian3.clone(Cartesian3.UNIT_X, localRight);
    } else {
      Cartesian3.normalize(localRight, localRight);
    }
    const localUp = Cartesian3.normalize(
      Cartesian3.cross(localRight, normalizedLocalDirection, new Cartesian3()),
      new Cartesian3(),
    );
    if (mode === "globe") {
      const destination = Cartesian3.fromDegrees(
        longitude,
        latitude,
        cameraHeight,
      );
      const frame = Transforms.eastNorthUpToFixedFrame(destination);
      const direction = Cartesian3.normalize(
        Matrix4.multiplyByPointAsVector(
          frame,
          normalizedLocalDirection,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      const up = Cartesian3.normalize(
        Matrix4.multiplyByPointAsVector(frame, localUp, new Cartesian3()),
        new Cartesian3(),
      );
      scene.camera.setView({ destination, orientation: { direction, up } });
    } else {
      scene.camera.setView({
        destination: new Cartesian3(phase.x, phase.y, cameraHeight),
        orientation: {
          direction: normalizedLocalDirection,
          up: localUp,
        },
      });
    }
    if (orthographic) {
      scene.camera.switchToOrthographicFrustum();
      scene.camera.frustum.width = 8000.0;
    } else {
      scene.camera.switchToPerspectiveFrustum();
    }
    scene.camera.frustum.near = 1.0;
    scene.camera.frustum.far = farDistance;
    scene.logarithmicDepthBuffer = logarithmicDepth;
    effects._pipeline._uniformMap.u_sunDirection = () =>
      effects._pipeline._frame.vertical;
    effects._pipeline._uniformMap.u_primaryLightDirection = () =>
      effects._pipeline._frame.vertical;
    effects._pipeline._uniformMap.u_primaryLightScale = () => Cartesian3.ONE;
    scene.renderForSpecs();
    effects._pipeline.invalidateCloudHistory();
    const liveFramebuffer = effects._pipeline._resources.cloudFramebuffer;
    const liveWidth = liveFramebuffer.getColorTexture(0).width;
    const liveHeight = liveFramebuffer.getColorTexture(0).height;
    const liveX = Math.floor(liveFramebuffer.getColorTexture(0).width * 0.5);
    const liveY = Math.floor(liveFramebuffer.getColorTexture(0).height * 0.5);
    const liveColor = readHalfTexturePixel(
      liveFramebuffer.getColorTexture(0),
      liveX,
      liveY,
    );
    const liveDistances = readHalfTexturePixel(
      liveFramebuffer.getColorTexture(1),
      liveX,
      liveY,
    );
    const liveColors = readHalfTexturePixels(
      liveFramebuffer.getColorTexture(0),
    );
    const liveDistancePixels = readHalfTexturePixels(
      liveFramebuffer.getColorTexture(1),
    );
    const liveRaw = readCloudMrtRawBits();
    const inputTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: { arrayBufferView: new Uint8Array(4) },
    });
    const depthTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.DEPTH_COMPONENT,
      pixelDatatype: PixelDatatype.UNSIGNED_INT,
    });
    const depthColor = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
    });
    const depthFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [depthColor],
      depthTexture,
      destroyAttachments: false,
    });
    const clear = new ClearCommand({
      color: Color.BLACK,
      depth: 1.0,
      framebuffer: depthFramebuffer,
    });
    try {
      clear.execute(scene.context);
      effects._pipeline.executeHdr(
        scene.context,
        inputTexture,
        depthTexture,
        scene.context.defaultTexture,
      );
      const framebuffer = effects._pipeline._resources.cloudFramebuffer;
      return {
        liveWidth,
        liveHeight,
        liveColor,
        liveDistances,
        liveSamples: liveColors.map((color, index) => ({
          color,
          distances: liveDistancePixels[index],
        })),
        liveRaw,
        color: readHalfTexturePixel(framebuffer.getColorTexture(0), 0, 0),
        distances: readHalfTexturePixel(framebuffer.getColorTexture(1), 0, 0),
      };
    } finally {
      depthFramebuffer.destroy();
      depthColor.destroy();
      depthTexture.destroy();
      inputTexture.destroy();
    }
  }

  function renderCloudLightingComponentProbe(
    mode,
    sample,
    cloudLibrarySource = cloudSource,
  ) {
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const definitions = [
      `SCENEGIS_CLOUD_PROBE_HEIGHT_FRACTION ${sample.heightFraction}`,
      `SCENEGIS_CLOUD_PROBE_OPTICAL_DEPTH ${sample.opticalDepth}`,
      `SCENEGIS_CLOUD_PROBE_VIEW_COSINE ${sample.viewCosine}`,
      `SCENEGIS_CLOUD_PROBE_HEIGHT_GRADIENT ${sample.heightGradient}`,
      `SCENEGIS_CLOUD_PROBE_LOCAL_EXTINCTION ${sample.localExtinction}`,
      ...(sample.readableNight ? ["SCENEGIS_READABLE_NIGHT_PROBE"] : []),
      ...(sample.primaryMoon ? ["SCENEGIS_PRIMARY_MOON_PROBE"] : []),
      ...(sample.zeroPrimaryLight ? ["SCENEGIS_ZERO_PRIMARY_LIGHT_PROBE"] : []),
    ];
    const directProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      cloudLightingComponentFragmentSource,
      mode === "globe",
      definitions,
      cloudLibrarySource,
    );
    const totalProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      cloudLightingComponentFragmentSource,
      mode === "globe",
      [...definitions, "SCENEGIS_CLOUD_PROBE_TOTAL"],
      cloudLibrarySource,
    );
    const incidentProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      cloudLightingComponentFragmentSource,
      mode === "globe",
      [...definitions, "SCENEGIS_CLOUD_PROBE_INCIDENT"],
      cloudLibrarySource,
    );
    try {
      resources.cloudProgram = directProgram;
      resources.cloudLogDepthProgram = directProgram;
      const directResult = renderControlledCloudSample(mode, 0.0, false, false);
      resources.cloudProgram = totalProgram;
      resources.cloudLogDepthProgram = totalProgram;
      const totalResult = renderControlledCloudSample(mode, 0.0, false, false);
      resources.cloudProgram = incidentProgram;
      resources.cloudLogDepthProgram = incidentProgram;
      const incidentResult = renderControlledCloudSample(
        mode,
        0.0,
        false,
        false,
      );
      return {
        solar: directResult.color.slice(0, 3),
        powder: directResult.color[3],
        sky: directResult.distances.slice(0, 3),
        total: totalResult.color.slice(0, 3),
        unpowdered: totalResult.distances.slice(0, 3),
        sunIncident: incidentResult.color.slice(0, 3),
        skyIncident: incidentResult.distances.slice(0, 3),
      };
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      directProgram.destroy();
      totalProgram.destroy();
      incidentProgram.destroy();
    }
  }

  function renderGlobeCloudReferenceProbe(
    components,
    heightOffset = 800.0,
    globeCloudLibrarySource = globeCloudSource,
    cloudLibrarySource = cloudSource,
    secondary = false,
  ) {
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      globeCloudReferenceFragmentSource,
      true,
      [
        ...(components ? ["SCENEGIS_GLOBE_REFERENCE_COMPONENTS"] : []),
        ...(secondary ? ["SCENEGIS_GLOBE_REFERENCE_SECONDARY"] : []),
        `SCENEGIS_GLOBE_REFERENCE_HEIGHT_OFFSET ${heightOffset.toFixed(1)}`,
      ],
      cloudLibrarySource,
      globeCloudLibrarySource,
    );
    try {
      resources.cloudProgram = program;
      resources.cloudLogDepthProgram = program;
      const rendered = renderControlledCloudSample("globe", 0.0, false, false);
      return {
        color: rendered.color,
        distance: rendered.distances,
      };
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      program.destroy();
    }
  }

  function renderGlobeCloudCoordinateProbe(
    direction,
    globeCloudLibrarySource = globeCloudSource,
  ) {
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const definitions = [
      `SCENEGIS_GLOBE_COORDINATE_X ${direction.x}`,
      `SCENEGIS_GLOBE_COORDINATE_Y ${direction.y}`,
      `SCENEGIS_GLOBE_COORDINATE_Z ${direction.z}`,
    ];
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      globeCloudCoordinateFragmentSource,
      true,
      definitions,
      cloudSource,
      globeCloudLibrarySource,
    );
    try {
      resources.cloudProgram = program;
      resources.cloudLogDepthProgram = program;
      const coordinate = renderControlledCloudSample(
        "globe",
        0.0,
        false,
        false,
      );
      return {
        uv: coordinate.color.slice(0, 2),
        periodic: coordinate.color.slice(2, 4),
      };
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      program.destroy();
    }
  }

  function renderCloudAngularPhaseProbe(
    mode,
    phaseAttenuation = "1.0",
    cloudLibrarySource = cloudSource,
  ) {
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      cloudAngularPhaseFragmentSource,
      mode === "globe",
      [`SCENEGIS_CLOUD_PROBE_PHASE_ATTENUATION ${phaseAttenuation}`],
      cloudLibrarySource,
    );
    try {
      resources.cloudProgram = program;
      resources.cloudLogDepthProgram = program;
      const rendered = renderControlledCloudSample(mode, 0.0, false, false);
      const width = rendered.liveWidth;
      const phases = rendered.liveSamples
        .slice(0, width)
        .map((sample) => sample.color[0]);
      return {
        integral:
          (4.0 * Math.PI * phases.reduce((sum, phase) => sum + phase, 0.0)) /
          width,
        minimum: Math.min(...phases),
        maximum: Math.max(...phases),
        backward: rendered.liveSamples[0].color[1],
        side: rendered.liveSamples[0].color[2],
        forward: rendered.liveSamples[0].color[3],
        sampleCount: width,
      };
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      program.destroy();
    }
  }

  function computeLiveCloudRay(x, y, width, height, perspective) {
    const frame = effects._pipeline._frame;
    const frustum = scene.camera.frustum;
    const ndcX = ((x + 0.5) / width) * 2.0 - 1.0;
    const ndcY = ((y + 0.5) / height) * 2.0 - 1.0;
    let origin = Cartesian3.clone(frame.cameraPosition);
    let direction;
    if (perspective) {
      const halfHeight = Math.tan(frustum.fovy * 0.5) * frustum.near;
      const halfWidth = halfHeight * frustum.aspectRatio;
      direction = Cartesian3.normalize(
        Cartesian3.add(
          frame.cameraDirection,
          Cartesian3.add(
            Cartesian3.multiplyByScalar(
              frame.cameraRight,
              (ndcX * halfWidth) / frustum.near,
              new Cartesian3(),
            ),
            Cartesian3.multiplyByScalar(
              frame.cameraUp,
              (ndcY * halfHeight) / frustum.near,
              new Cartesian3(),
            ),
            new Cartesian3(),
          ),
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
    } else {
      const halfWidth = frustum.width * 0.5;
      const halfHeight = halfWidth / frustum.aspectRatio;
      const offset = Cartesian3.add(
        Cartesian3.multiplyByScalar(
          frame.cameraRight,
          ndcX * halfWidth,
          new Cartesian3(),
        ),
        Cartesian3.multiplyByScalar(
          frame.cameraUp,
          ndcY * halfHeight,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      origin = Cartesian3.add(origin, offset, origin);
      direction = Cartesian3.clone(frame.cameraDirection);
    }
    const originOffset = Cartesian3.subtract(
      origin,
      frame.cameraPosition,
      new Cartesian3(),
    );
    return {
      origin: new Cartesian3(
        Cartesian3.dot(originOffset, frame.east),
        Cartesian3.dot(originOffset, frame.north),
        frame.altitude + Cartesian3.dot(originOffset, frame.vertical),
      ),
      direction: Cartesian3.normalize(
        new Cartesian3(
          Cartesian3.dot(direction, frame.east),
          Cartesian3.dot(direction, frame.north),
          Cartesian3.dot(direction, frame.vertical),
        ),
        new Cartesian3(),
      ),
    };
  }

  function computeCloudSegment(mode, ray) {
    const maximumDistance = 5000000.0;
    const bottom = 1500.0;
    const top = 6000.0;
    let start;
    let end;
    if (mode === "planar") {
      if (Math.abs(ray.direction.z) < 1.0e-7) {
        if (ray.origin.z < bottom || ray.origin.z > top) {
          return undefined;
        }
        start = 0.0;
        end = maximumDistance;
      } else {
        const first = (bottom - ray.origin.z) / ray.direction.z;
        const second = (top - ray.origin.z) / ray.direction.z;
        start = Math.max(Math.min(first, second), 0.0);
        end = Math.min(Math.max(first, second), maximumDistance);
      }
    } else {
      const virtualOrigin = new Cartesian3(
        ray.origin.x,
        ray.origin.y,
        6360000.0 + ray.origin.z,
      );
      const sphereInterval = function (radius) {
        const projected = Cartesian3.dot(virtualOrigin, ray.direction);
        const discriminant =
          projected * projected -
          Cartesian3.dot(virtualOrigin, virtualOrigin) +
          radius * radius;
        if (discriminant < 0.0) {
          return undefined;
        }
        const root = Math.sqrt(Math.max(discriminant, 0.0));
        const interval = [-projected - root, -projected + root];
        return interval[1] > 0.0 ? interval : undefined;
      };
      const outer = sphereInterval(6360000.0 + top);
      if (!outer) {
        return undefined;
      }
      start = Math.max(outer[0], 0.0);
      end = Math.min(outer[1], maximumDistance);
      const inner = sphereInterval(6360000.0 + bottom);
      if (inner) {
        if (Cartesian3.magnitude(virtualOrigin) < 6360000.0 + bottom) {
          start = Math.max(start, inner[1]);
        } else if (inner[0] > start) {
          end = Math.min(end, inner[0]);
        }
      }
    }
    end = Math.min(end, start + 300000.0);
    return end > start ? { start, end } : undefined;
  }

  function expectRawCloudSamplesMatchLiveSegments(
    samples,
    mode,
    perspective,
    requireEveryHit = true,
  ) {
    const width = 4;
    const height = 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const sample = samples[y * width + x];
        const ray = computeLiveCloudRay(x, y, width, height, perspective);
        const segment = computeCloudSegment(mode, ray);
        expect(segment)
          .withContext(
            `${mode} ${perspective ? "perspective" : "orthographic"} ${x},${y}`,
          )
          .toBeDefined();
        const stepLength = (segment.end - segment.start) / 48.0;
        const front = sample.distances[1] * 1000000.0;
        const mean = sample.distances[0] * 1000000.0;
        if (!requireEveryHit && sample.distances[3] <= 0.5) {
          continue;
        }
        expect(sample.distances[3]).toBeGreaterThan(0.5);
        expect(front).toBeGreaterThanOrEqual(segment.start - 8.0);
        expect(front).toBeLessThanOrEqual(
          segment.start + 135.0 + stepLength * 1.5 + 8.0,
        );
        expect(mean).toBeGreaterThanOrEqual(front - 8.0);
        expect(mean).toBeLessThanOrEqual(segment.end + 8.0);
        if (x === width - 1 && y === height - 1) {
          const legacyRay = computeLiveCloudRay(
            (x + 0.5) * 2.0 - 0.5,
            (y + 0.5) * 2.0 - 0.5,
            width,
            height,
            perspective,
          );
          const legacySegment = computeCloudSegment(mode, legacyRay);
          if (legacySegment) {
            const legacyStep = (legacySegment.end - legacySegment.start) / 48.0;
            const legacyLower = legacySegment.start - 8.0;
            const legacyUpper = legacySegment.start + legacyStep * 1.5 + 8.0;
            expect(front < legacyLower || front > legacyUpper).toBe(true);
          }
        }
      }
    }
  }

  function renderBackgroundHalfFloat() {
    const colorTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [colorTexture],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(0, 0, 1, 1);
    const command = effects._pipeline._resources.backgroundCommand;

    try {
      command.framebuffer = framebuffer;
      effects._pipeline.renderBackground(scene.frameState, passState);
      return Array.from(
        scene.context.readPixels({ framebuffer, width: 1, height: 1 }),
        decodeFloat16,
      );
    } finally {
      command.framebuffer = undefined;
      framebuffer.destroy();
      colorTexture.destroy();
    }
  }

  afterEach(function () {
    if (effects?._element) {
      effects.disconnectedCallback(effects._element);
    }
    if (environment?._element) {
      environment.disconnectedCallback(environment._element);
    }
    if (scene && !scene.isDestroyed()) {
      scene.destroyForSpecs();
    }
    scene = undefined;
    effects = undefined;
    environment = undefined;
  });

  ["globe", "planar"].forEach(function (mode) {
    [false, true].forEach(function (orthographic) {
      it(`registers cloud rays and history with TAA (${mode}, ${orthographic ? "orthographic" : "perspective"})`, async function () {
        const buffers = Object.values(createLutBuffers());
        let assetIndex = 0;
        spyOn(Resource, "fetchArrayBuffer").and.callFake(() =>
          Promise.resolve(buffers[assetIndex++]),
        );
        await connectControlledCloudMode(mode);
        scene.canvas.width = 96;
        scene.canvas.height = 64;
        scene.msaaSamples = 1;
        scene.postProcessStages.fxaa.enabled = false;
        effects.cloudQuality = "medium";
        effects.showAtmosphere = true;
        effects.showBloom = false;
        effects.showLensFlare = false;
        effects.showCloudShadows = false;
        effects.showCrepuscularRays = false;
        scene.camera.setView({
          destination:
            mode === "globe"
              ? Cartesian3.fromDegrees(118, 32, 200)
              : new Cartesian3(0, 0, 200),
          orientation: { heading: 0, pitch: 0.1, roll: 0 },
        });
        if (orthographic) {
          scene.camera.frustum = new OrthographicFrustum({
            width: 3000,
            aspectRatio: 1.5,
            near: 1,
            far: 100000,
          });
        }
        if (orthographic) {
          // Select the linear-depth variant after switching the projection.
          scene.updateFrameState();
          await pollToPromise(
            () => {
              effects.update(scene, scene.frameState.time);
              return effects.ready;
            },
            { timeout: 60000 },
          );
        }
        const taa = new SceneGISTemporalAntialiasing({ scene });
        const time = JulianDate.fromIso8601("2026-06-21T02:30:00Z");
        function render() {
          effects.update(scene, time);
          scene.renderForSpecs(time);
        }
        const renderer = effects._pipeline;
        const resources = renderer._resources;
        let previousFrustum;
        let previousDepthOffset;
        let moving = false;
        let traces = 0;
        let resolves = 0;
        const context = scene.context;
        const draw = context.draw;
        spyOn(context, "draw").and.callFake(function (command, ...args) {
          if (command === resources.cloudCommand) {
            ++traces;
            const frustum = command.uniformMap.u_frustum();
            const offset = command.uniformMap.u_cloudDepthOffset();
            // Invert the actual geometry projection independently of the cloud
            // ray construction, at an off-center sample in both projections.
            const point = Matrix4.multiplyByVector(
              Matrix4.inverse(context.uniformState.projection, new Matrix4()),
              new Cartesian4(-0.6 + 2 * offset.x, 0.4 + 2 * offset.y, 0, 1),
              new Cartesian4(),
            );
            const divisor = orthographic ? point.w : -point.z;
            expect(frustum.x + 0.2 * (frustum.y - frustum.x))
              .withContext("cloud/depth horizontal registration")
              .toEqualEpsilon(point.x / divisor, 1e-9);
            expect(frustum.z + 0.7 * (frustum.w - frustum.z))
              .withContext("cloud/depth vertical registration")
              .toEqualEpsilon(point.y / divisor, 1e-9);
          }
          if (command === resources.cloudResolveCommand) {
            ++resolves;
            if (previousFrustum) {
              expect(command.uniformMap.u_cloudHistoryValid()).toBe(true);
              expect(command.uniformMap.u_cloudPreviousFrustum())
                .withContext("history must retain the stable cloud projection")
                .toEqual(previousFrustum);
              expect(command.uniformMap.u_cloudPreviousDepthOffset()).toEqual(
                previousDepthOffset,
              );
              expect(renderer._cloudFrustum).toEqual(previousFrustum);
              expect(command.uniformMap.u_cloudHistoryReprojection()).toBe(
                moving,
              );
            }
            previousFrustum = Cartesian4.clone(renderer._cloudFrustum);
            previousDepthOffset = Cartesian2.clone(renderer._cloudDepthOffset);
          }
          return draw.call(context, command, ...args);
        });
        render();
        const projection = Matrix4.clone(scene.camera.frustum.projectionMatrix);
        const history0 = resources.cloudHistoryFramebuffer0;
        const history1 = resources.cloudHistoryFramebuffer1;
        const historyTexture0 = history0.getColorTexture(0);
        const historyTexture1 = history1.getColorTexture(0);
        taa.enabled = true;
        for (let i = 0; i < 8; ++i) {
          render();
          expect(scene.camera.frustum.projectionMatrix).toEqual(projection);
          expect(
            context.uniformState._sceneGISProjectionJitter,
          ).toBeUndefined();
        }
        taa.enabled = false;
        render();
        render();
        expect(traces).toBe(11);
        expect(resolves).toBe(11);
        expect(renderer._cloudPass._historyStationary).toBe(true);
        moving = true;
        taa.enabled = true;
        scene.camera.moveRight(1);
        if (orthographic) {
          // Cesium's Globe move() also fits orthographic width to altitude.
          // Keep this check a continuous translation, not a projection cut.
          scene.camera.frustum.width = 3000;
        }
        render();
        expect(renderer._cloudPass._historyStationary).toBe(false);
        expect(resources.cloudHistoryFramebuffer0).toBe(history0);
        expect(resources.cloudHistoryFramebuffer1).toBe(history1);
        effects.disconnectedCallback(effects._element);
        expect(historyTexture0.isDestroyed()).toBe(true);
        expect(historyTexture1.isDestroyed()).toBe(true);
      });
    });
  });

  it("resamples stable cloud radiance into the TAA grid without foreground leaks", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    function texture(values) {
      return new Texture({
        context: scene.context,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        sampler: Sampler.NEAREST,
        source: {
          width: 2,
          height: 1,
          arrayBufferView: Uint16Array.from(values.map(encodeFloat16)),
        },
      });
    }
    const color = texture([1, 0, 0, 0.5, 0, 0, 1, 0.5]);
    const distance = texture([0.003, 0.002, 1, 1, 0.009, 0.008, 1, 1]);
    const invalidDistance = texture([0.003, 0.002, 1, 1, 0.009, 0.008, 1, 0]);
    let activeDistance = distance;
    let clearDepth = true;
    const offset = new Cartesian2(0.125, 0);
    const sample = new Cartesian2(0.5, 0.5);
    const sources = [
      cloudShadowTestSource,
      "const float SCENEGIS_CLOUD_DISTANCE_ENCODING = 1000000.0;",
      aerialFragmentSource.slice(
        0,
        aerialFragmentSource.indexOf(
          "float sceneGISGlobeAtmosphereRadianceScale",
        ),
      ),
      `uniform bool u_testClearDepth;
      uniform vec2 u_testSample;
      void main() {
        vec4 color;
        float meanDistance; float frontDistance; float shadowLength;
        sceneGISSelectCloudSample(u_testSample, 5000.0, u_testClearDepth,
            color, meanDistance, frontDistance, shadowLength);
        out_FragColor = color;
      }`,
    ];
    function draw() {
      return executeHalfFloatQuad(sources, {
        width: 2,
        height: 2,
        uniformMap: {
          u_cloudColorTexture: () => color,
          u_cloudDistanceTexture: () => activeDistance,
          u_cloudDepthOffset: () => offset,
          u_testSample: () => sample,
          u_testClearDepth: () => clearDepth,
        },
      })[0];
    }
    try {
      expect(draw()).toEqualEpsilon([0.75, 0, 0.25, 0.5], 0.001);
      clearDepth = false;
      expect(draw()).toEqualEpsilon([0.75, 0, 0, 0.625], 0.001);
      clearDepth = true;
      activeDistance = invalidDistance;
      expect(draw()).toEqualEpsilon([0.75, 0, 0, 0.625], 0.001);
      activeDistance = distance;
      offset.x = 0;
      sample.x = 0.75;
      expect(draw()).toEqualEpsilon([0, 0, 1, 0.5], 0.001);
    } finally {
      color.destroy();
      distance.destroy();
      invalidDistance.destroy();
    }
  });

  it("retains jittered cloud history over a sloped receiver without accepting a depth discontinuity", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.camera.frustum = new OrthographicFrustum({
      width: 5,
      aspectRatio: 1,
      near: 100,
      far: 20000,
    });
    scene.renderForSpecs();
    scene.context.uniformState.updateCamera(scene.camera);
    scene.context.uniformState.updateFrustum(scene.camera.frustum);
    const textures = [];
    function depthTexture(sample) {
      const values = Array.from({ length: 25 }, (_, i) => {
        const distance = sample(i % 5, Math.floor(i / 5));
        return [distance === 0 ? 1 : (distance - 100) / 19900, 0, 0, 1];
      }).flat();
      const texture = new Texture({
        context: scene.context,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.FLOAT,
        sampler: Sampler.NEAREST,
        source: {
          width: 5,
          height: 5,
          arrayBufferView: new Float32Array(values),
        },
      });
      textures.push(texture);
      return texture;
    }
    let depth = depthTexture((x, y) => 10000 + 400 * (x - 2) + 200 * (y - 2));
    const offset = new Cartesian2(0.05, 0.1);
    let moving = false;
    const sources = [
      `precision highp float;
      uniform sampler2D u_depthTexture;
      uniform sampler2D u_cloudHistoryDistanceTexture;
      uniform bool u_perspective;
      uniform bool u_cloudTracePhased;
      uniform bool u_cloudPreviousPerspective;
      uniform vec4 u_cloudPreviousFrustum;
      uniform vec2 u_cloudDepthOffset;
      uniform vec2 u_cloudPreviousDepthOffset;
      uniform bool u_cloudHistoryReprojection;
      uniform bool u_linearSceneDepth;
      uniform bool u_sceneDepthPerspective;
      uniform vec4 u_sceneDepthFrustum;
      const float SCENEGIS_CLOUD_DISTANCE_ENCODING = 1000000.0;
      bool sceneGISCloudUsesSupportedHistory() { return u_cloudTracePhased; }`,
      cloudSource.slice(
        cloudSource.indexOf("bool sceneGISIsClearResolvedDepth"),
        cloudSource.indexOf("const int SCENEGIS_CLOUD_PRIMARY_MAX_STEPS"),
      ),
      cloudResolveFragmentSource.slice(
        cloudResolveFragmentSource.indexOf("float sceneGISCloudHalfFloatUlp"),
        cloudResolveFragmentSource.indexOf("// Mean/sigma AABB clipping"),
      ),
      `void main() {
        vec2 pixel = vec2(2.5);
        vec2 size = vec2(5.0);
        float footprint = sceneGISCloudReceiverJitterFootprint(pixel, size, 10000.0);
        bool slope = sceneGISCloudSceneHistoryCompatible(false, 0.0098, 0.01,
            vec3(0.0, 0.0, -9800.0), vec3(0.0, 0.0, -10000.0), pixel, size, 10000.0, vec3(0.0));
        bool changedReceiver = sceneGISCloudSceneHistoryCompatible(false, 0.005, 0.01,
            vec3(0.0, 0.0, -5000.0), vec3(0.0, 0.0, -10000.0), pixel, size, 10000.0, vec3(0.0));
        bool clearMismatch = sceneGISCloudSceneHistoryCompatible(true, 0.005, 1.0,
            vec3(0.0), vec3(0.0), pixel, size, 10000.0, vec3(0.0));
        out_FragColor = vec4(footprint / 1000.0, slope ? 1.0 : 0.0,
            changedReceiver ? 1.0 : 0.0, clearMismatch ? 1.0 : 0.0);
      }`,
    ];
    function draw() {
      return executeHalfFloatQuad(sources, {
        width: 5,
        height: 5,
        uniformMap: {
          u_depthTexture: () => depth,
          u_cloudHistoryDistanceTexture: () => depth,
          u_perspective: () => false,
          u_cloudTracePhased: () => true,
          u_cloudPreviousPerspective: () => false,
          u_cloudPreviousFrustum: () => new Cartesian4(-2.5, 2.5, -2.5, 2.5),
          u_cloudDepthOffset: () => offset,
          u_cloudPreviousDepthOffset: () => Cartesian2.ZERO,
          u_cloudHistoryReprojection: () => moving,
          u_linearSceneDepth: () => false,
          u_sceneDepthPerspective: () => false,
          u_sceneDepthFrustum: () => new Cartesian4(-2.5, 2.5, -2.5, 2.5),
        },
      })[12];
    }
    try {
      expect(draw()).toEqualEpsilon([0.2, 1, 0, 0], 0.001);
      moving = true;
      expect(draw()).toEqual([0, 0, 0, 0]);
      moving = false;
      offset.x = offset.y = 0;
      expect(draw()).toEqual([0, 0, 0, 0]);
      offset.x = 0.05;
      offset.y = 0.1;
      // The near side and sky must not widen tolerance at a receiver edge.
      depth = depthTexture((x, y) => (x < 2 ? 1000 : y < 2 ? 0 : 10000));
      expect(draw()).toEqual([0, 0, 0, 0]);
    } finally {
      textures.forEach((texture) => texture.destroy());
    }
  });

  function checkCloudReceiverReconstruction(motion) {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.renderForSpecs();
    const context = scene.context;
    const cameraFrustum = scene.camera.frustum;
    cameraFrustum.near = 10;
    cameraFrustum.far = 50000;
    cameraFrustum.fov = 0.4;
    cameraFrustum.aspectRatio = 1;
    context.uniformState.updateCamera(scene.camera);
    context.uniformState.updateFrustum(cameraFrustum);
    const f = cameraFrustum._offCenterFrustum;
    const frustum = new Cartesian4(
      f.left / 10,
      f.right / 10,
      f.bottom / 10,
      f.top / 10,
    );
    const textures = [];
    function texture(
      width,
      height,
      sample,
      datatype = PixelDatatype.HALF_FLOAT,
    ) {
      const values = Array.from({ length: width * height }, (_, i) =>
        sample(i % width, Math.floor(i / width)),
      ).flat();
      const result = new Texture({
        context,
        width,
        height,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: datatype,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: {
          arrayBufferView:
            datatype === PixelDatatype.FLOAT
              ? new Float32Array(values)
              : Uint16Array.from(values.map(encodeFloat16)),
        },
      });
      textures.push(result);
      return result;
    }
    const receiverZ = (x, y) =>
      !motion && y >= 3 ? undefined : x < 2 ? 100 : 10000;
    const depth = texture(
      8,
      8,
      (x, y) => {
        const z = receiverZ(x, y);
        return [
          z === undefined ? 1 : (50000 * (z - 10)) / (z * 49990),
          0,
          0,
          1,
        ];
      },
      PixelDatatype.FLOAT,
    );
    const color = [0.25, 0.5, 0.75, 0.25];
    const empty = [0, 0, 0, 1];
    const dummy = texture(1, 1, () => empty);
    let phase = 0;
    let lowColor;
    let lowDistance;
    let historyColor = dummy;
    let historyDistance = dummy;
    const previousCamera = new Cartesian3();
    const uniforms = {
      u_depthTexture: () => depth,
      u_cloudLowColorTexture: () => lowColor,
      u_cloudLowDistanceTexture: () => lowDistance,
      u_cloudHistoryColorTexture: () => historyColor,
      u_cloudHistoryDistanceTexture: () => historyDistance,
      u_cloudTracePhased: () => true,
      u_linearSceneDepth: () => false,
      u_sceneDepthPerspective: () => true,
      u_sceneDepthFrustum: () => frustum,
      u_cloudStbnSlice: () => (phase + 0.5) / 64,
      u_cloudHistoryValid: () => motion,
      u_cloudHistoryWeight: () => (motion ? 0.82 : 0),
      u_cloudHistoryReprojection: () => motion,
      u_hasCurrentGlobeDepth: () => true,
      u_perspective: () => true,
      u_cloudPreviousPerspective: () => true,
      u_frustum: () => frustum,
      u_cloudPreviousFrustum: () => frustum,
      u_cloudDepthOffset: () => Cartesian2.ZERO,
      u_cloudPreviousDepthOffset: () => Cartesian2.ZERO,
      u_cameraPosition: () => Cartesian3.ZERO,
      u_cloudPreviousCameraPosition: () => previousCamera,
      u_cloudCameraDelta: () =>
        Cartesian3.negate(previousCamera, new Cartesian3()),
      u_cameraDirection: () => new Cartesian3(0, 0, -1),
      u_cloudPreviousCameraDirection: () => new Cartesian3(0, 0, -1),
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cloudPreviousCameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Y,
      u_cloudPreviousCameraUp: () => Cartesian3.UNIT_Y,
      u_east: () => Cartesian3.UNIT_X,
      u_cloudPreviousEast: () => Cartesian3.UNIT_X,
      u_north: () => Cartesian3.UNIT_Y,
      u_cloudPreviousNorth: () => Cartesian3.UNIT_Y,
      u_cloudOffset: () => Cartesian2.ZERO,
      u_cloudPreviousCloudOffset: () => Cartesian2.ZERO,
    };
    function draw(globe, source = cloudResolveFragmentSource) {
      const output = texture(8, 8, () => empty);
      const distances = texture(8, 8, () => empty);
      const framebuffer = new Framebuffer({
        context,
        colorTextures: [output, distances],
        destroyAttachments: false,
      });
      const program = createEnvironmentEffectsProgramForSpecs(
        context,
        source,
        globe,
      );
      const command = context.createViewportQuadCommand(
        program._fragmentShaderSource,
        {
          framebuffer,
          uniformMap: uniforms,
        },
      );
      const passState = new PassState(context);
      passState.viewport = new BoundingRectangle(0, 0, 8, 8);
      try {
        command.execute(context, passState);
        return readHalfTexturePixels(output);
      } finally {
        command.shaderProgram.destroy();
        program.destroy();
        framebuffer.destroy();
      }
    }
    const legacy = cloudResolveFragmentSource
      .replace(
        "    vec3 receiverNormal = vec3(0.0);",
        "    vec3 legacyNormal = cross(dFdx(targetScene), dFdy(targetScene));\n    vec3 receiverNormal = vec3(0.0);",
      )
      .replace(
        "receiverNormal = u_cameraRight * normalEC.x +\n            u_cameraUp * normalEC.y - u_cameraDirection * normalEC.z;",
        "receiverNormal = legacyNormal;",
      );
    let legacyGaps = 0;
    const phases = [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ];
    try {
      if (motion) {
        previousCamera.x = -175;
        lowColor = texture(4, 4, (x, y) =>
          x === 0
            ? empty
            : [0.5 + ((x + y) % 2 === 0 ? 0.4 : 0), 0.5, 0.75, 0.25],
        );
        lowDistance = texture(4, 4, (x, y) => {
          const planeX =
            frustum.x + ((frustum.y - frustum.x) * (2 * x + 0.5)) / 8;
          const planeY =
            frustum.z + ((frustum.w - frustum.z) * (2 * y + 0.5)) / 8;
          const distance =
            (receiverZ(2 * x, 2 * y) * Math.hypot(planeX, planeY, 1)) / 1e6;
          return x === 0 ? [0, 0, distance, 0] : [0.002, 0.001, distance, 1];
        });
        historyColor = texture(8, 8, (x) => [0.5 + x * 0.05, 0.5, 0.75, 0.25]);
        function history(sceneZ, mean = 2000) {
          return texture(8, 8, (x, y) => {
            const planeX =
              frustum.x + ((frustum.y - frustum.x) * (x + 0.5)) / 8;
            const planeY =
              frustum.z + ((frustum.w - frustum.z) * (y + 0.5)) / 8;
            return [
              mean / 1e6,
              0.001,
              (sceneZ(x) * Math.hypot(planeX, planeY, 1)) / 1e6,
              1,
            ];
          });
        }
        // Pixel (4, 2) reprojects to a fractional texel along the same
        // receiver plane. Its receiver point moves much farther than tolerance.
        const planeX = frustum.x + ((frustum.y - frustum.x) * 4.5) / 8;
        const planeY = frustum.z + ((frustum.w - frustum.z) * 2.5) / 8;
        const shift =
          (175 * Math.hypot(planeX, planeY, 1) * 8) /
          (2000 * (frustum.y - frustum.x));
        const filtered = 0.7 + 0.05 * shift;
        for (const globe of [true, false]) {
          historyDistance = history(() => 10000);
          const result = draw(globe)[2 * 8 + 4];
          expect(result[0])
            .withContext("subpixel history on the same receiver plane")
            .toEqualEpsilon(0.5 * 0.18 + filtered * 0.82, 0.002);
          const nearestSource = cloudResolveFragmentSource.replace(
            "if (supportedHistory && u_cloudHistoryReprojection && currentValid) {",
            "if (false) {",
          );
          expect(draw(globe, nearestSource)[2 * 8 + 4][0])
            .withContext("nearest history loses fractional motion")
            .toEqualEpsilon(0.5 * 0.18 + 0.8 * 0.82, 0.002);
          const formerReceiver = nearestSource.replace(
            "if (sceneGISCloudUsesSupportedHistory() && u_cloudHistoryReprojection) {",
            "if (false) {",
          );
          expect(draw(globe, formerReceiver)[2 * 8 + 4][0])
            .withContext(
              "former receiver point equality rejects valid parallax",
            )
            .toEqualEpsilon(0.5, 0.001);
          historyDistance = history((x) => (x >= 6 ? 100 : 10000));
          expect(draw(globe)[2 * 8 + 4][0])
            .withContext(
              "foreground history tap excluded and support weight reduced",
            )
            .toEqualEpsilon(0.5 + (0.75 - 0.5) * 0.82 * (2 - shift), 0.002);
          historyDistance = history(() => 5000);
          expect(draw(globe)[2 * 8 + 4][0])
            .withContext("changed receiver rejects all history")
            .toEqualEpsilon(0.5, 0.001);
          historyDistance = history(() => 10000, 8000);
          expect(draw(globe)[2 * 8 + 4][0])
            .withContext("unsupported cloud distance rejects history")
            .toEqualEpsilon(0.5, 0.001);
          expect(draw(globe)[0])
            .withContext("current foreground remains empty")
            .toEqual(empty);
        }
        return;
      }
      for (phase = 0; phase < phases.length; phase++) {
        const [dx, dy] = phases[phase];
        lowColor = texture(4, 4, (x, y) =>
          receiverZ(x * 2 + dx, y * 2 + dy) === 100 ? empty : color,
        );
        lowDistance = texture(4, 4, (x, y) => {
          const px = x * 2 + dx;
          const py = y * 2 + dy;
          const z = receiverZ(px, py);
          const planeX = frustum.x + ((frustum.y - frustum.x) * (px + 0.5)) / 8;
          const planeY = frustum.z + ((frustum.w - frustum.z) * (py + 0.5)) / 8;
          const distance =
            z === undefined ? 1 : (z * Math.hypot(planeX, planeY, 1)) / 1e6;
          return z === 100 ? [0, 0, distance, 0] : [0.002, 0.001, distance, 1];
        });
        for (const globe of [true, false]) {
          const pixels = draw(globe);
          expect(pixels[2 * 8 + 4])
            .withContext(`horizon, globe=${globe}, phase=${phase}`)
            .toEqualEpsilon(color, 0.001);
          expect(pixels[4 * 8 + 4])
            .withContext("clear sky cloud")
            .toEqualEpsilon(color, 0.001);
          // The normalized sum of transparent samples can round to the
          // adjacent half below one. No radiance may cross the foreground.
          expect(pixels[0].slice(0, 3))
            .withContext("near opaque blocker")
            .toEqual(empty.slice(0, 3));
          expect(pixels[0][3]).toEqualEpsilon(1, 2 ** -11);
        }
        if (draw(true, legacy)[2 * 8 + 4][3] > 0.9) {
          legacyGaps++;
        }
      }
      expect(legacyGaps).toBeGreaterThan(0);
    } finally {
      textures.forEach((value) => value.destroy());
    }
  }

  it("preserves cloud coverage across a horizon in every reconstruction phase", function () {
    checkCloudReceiverReconstruction(false);
  });

  it("reconstructs moving cloud history across receiver parallax without foreground leaks", function () {
    checkCloudReceiverReconstruction(true);
  });

  it("does not soften opaque clouds at a terrain-to-sky depth discontinuity", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const textures = [];
    function texture(values) {
      const result = new Texture({
        context: scene.context,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        sampler: Sampler.NEAREST,
        source: {
          width: 1,
          height: 1,
          arrayBufferView: Uint16Array.from(values.map(encodeFloat16)),
        },
      });
      textures.push(result);
      return result;
    }
    const color = texture([0.25, 0.5, 0.75, 0]);
    const distances = texture([0.003, 0.002, 1, 1]);
    const prefix = aerialFragmentSource.slice(
      0,
      aerialFragmentSource.indexOf(
        "float sceneGISGlobeAtmosphereRadianceScale",
      ),
    );
    function draw(source) {
      return executeHalfFloatQuad(
        [
          cloudShadowTestSource,
          "const float SCENEGIS_CLOUD_DISTANCE_ENCODING = 1000000.0;",
          source,
          `void main() {
          bool clearDepth = gl_FragCoord.y > 3.0;
          float distance = clearDepth ? 1000000.0 : (gl_FragCoord.x < 2.0 ? 100.0 : 10000.0);
          vec4 cloud; float meanDistance; float frontDistance; float shadowLength;
          sceneGISSelectCloudSample(v_textureCoordinates, distance, clearDepth,
              cloud, meanDistance, frontDistance, shadowLength);
          out_FragColor = cloud;
        }`,
        ],
        {
          width: 4,
          height: 4,
          uniformMap: {
            u_cloudColorTexture: () => color,
            u_cloudDistanceTexture: () => distances,
            u_cloudDepthOffset: () => Cartesian2.ZERO,
          },
        },
      );
    }
    try {
      const pixels = draw(prefix);
      expect(pixels[2 * 4 + 2]).toEqual([0.25, 0.5, 0.75, 0]);
      expect(pixels[3 * 4 + 2]).toEqual([0.25, 0.5, 0.75, 0]);
      expect(pixels[2 * 4]).toEqual([0, 0, 0, 1]);
      const legacy = draw(
        prefix.replace("fwidth(distances.y)", "fwidth(frontDelta)"),
      );
      expect(legacy[2 * 4 + 2][3]).toBeGreaterThan(0.4);
    } finally {
      textures.forEach((value) => value.destroy());
    }
  });

  it("validates the frozen constructor contract", function () {
    const world = createWorld();
    expect(function () {
      return new SceneGISEnvironmentEffects({});
    }).toThrowDeveloperError();
    expect(function () {
      return new SceneGISEnvironmentEffects({ mode: "earth" });
    }).toThrowDeveloperError();
    expect(function () {
      return new SceneGISEnvironmentEffects({ mode: "globe", world });
    }).toThrowDeveloperError();
    expect(function () {
      return new SceneGISEnvironmentEffects({ mode: "planar" });
    }).toThrowDeveloperError();
    for (const property of [
      "backgroundRadianceScale",
      "aerialRadianceScale",
      "surfaceRadianceScale",
      "bloomIntensity",
      "lensFlareIntensity",
      "moonlightIntensity",
    ]) {
      for (const value of [-1.0, 64.1, Number.NaN, Infinity]) {
        expect(function () {
          return new SceneGISEnvironmentEffects({
            mode: "globe",
            [property]: value,
          });
        }).toThrowDeveloperError();
      }
    }
    const fogRanges = {
      heightFogDensity: [0.0, 0.001],
      heightFogHeightFalloff: [0.0, 0.001],
      heightFogBaseHeight: [-60000.0, 60000.0],
      heightFogStartDistance: [0.0, 300000.0],
      heightFogMaximumOpacity: [0.0, 1.0],
      heightFogInscatteringScale: [0.0, 64.0],
      heightFogDirectionalInscatteringScale: [0.0, 64.0],
      heightFogDirectionalInscatteringExponent: [1.0, 128.0],
      cloudCoverage: [0.0, 1.0],
      cloudDensity: [0.0, 64.0],
      cloudBaseHeight: [-500.0, 20000.0],
      cloudThickness: [0.0, 20000.0],
      cloudWindDirection: [-Math.PI, Math.PI],
      cloudWindSpeed: [0.0, 200.0],
      cloudTime: [-1000000000.0, 1000000000.0],
      cloudRadianceScale: [0.0, 64.0],
      bloomThreshold: [0.0, 65504.0],
    };
    for (const [property, range] of Object.entries(fogRanges)) {
      for (const value of [
        range[0] - 1.0,
        range[1] + 1.0,
        Number.NaN,
        Infinity,
      ]) {
        expect(function () {
          return new SceneGISEnvironmentEffects({
            mode: "globe",
            [property]: value,
          });
        }).toThrowDeveloperError();
      }
    }
    for (const cloudQuality of ["", "ultra", 1, undefined]) {
      if (cloudQuality === undefined) {
        continue;
      }
      expect(function () {
        return new SceneGISEnvironmentEffects({
          mode: "globe",
          cloudQuality,
        });
      }).toThrowDeveloperError();
    }
    for (const cloudPreset of ["", "storm", 1]) {
      expect(function () {
        return new SceneGISEnvironmentEffects({ mode: "globe", cloudPreset });
      }).toThrowDeveloperError();
    }

    effects = new SceneGISEnvironmentEffects({ mode: "globe" });
    expect(effects.mode).toBe("globe");
    expect(effects.world).toBeUndefined();
    expect(effects.enabled).toBe(false);
    expect(effects.showAtmosphere).toBe(true);
    expect(effects.showAerialPerspective).toBe(true);
    expect(effects.showHeightFog).toBe(true);
    expect(effects.showClouds).toBe(true);
    expect(effects.showCloudShadows).toBe(true);
    expect(effects.showCrepuscularRays).toBe(true);
    expect(effects.showBloom).toBe(true);
    expect(effects.showLensFlare).toBe(true);
    expect(effects.showMoonlight).toBe(true);
    expect("showMoonShadows" in effects).toBe(false);
    expect("showShadows" in effects).toBe(false);
    expect(effects.moonlightIntensity).toBe(1.0);
    expect(effects.cloudQuality).toBe("high");
    expect(effects.cloudPreset).toBe("cumulus");
    expect(effects.cloudCoverage).toBe(0.3);
    expect(effects.cloudDensity).toBe(1.0);
    expect(effects.cloudBaseHeight).toBe(750.0);
    expect(effects.cloudThickness).toBe(4500.0);
    expect(effects.cloudWindDirection).toBe(0.785398);
    expect(effects.cloudWindSpeed).toBe(20.0);
    expect(effects.cloudTime).toBe(0.0);
    expect(effects.cloudRadianceScale).toBe(1.0);
    expect(effects.backgroundRadianceScale).toBe(2.5);
    expect(effects.aerialRadianceScale).toBe(1.0);
    expect(effects.surfaceRadianceScale).toBe(1.2);
    expect(effects.bloomThreshold).toBe(10.0);
    expect(effects.bloomIntensity).toBe(0.005);
    expect(effects.lensFlareIntensity).toBe(5.0);
    expect(effects.heightFogDensity).toBe(0.000008);
    expect(effects.heightFogHeightFalloff).toBe(0.0002);
    expect(effects.heightFogBaseHeight).toBe(0.0);
    expect(effects.heightFogStartDistance).toBe(250.0);
    expect(effects.heightFogMaximumOpacity).toBe(0.7);
    expect(effects.heightFogInscatteringScale).toBe(0.35);
    expect(effects.heightFogDirectionalInscatteringScale).toBe(0.15);
    expect(effects.heightFogDirectionalInscatteringExponent).toBe(8.0);
    expect("radianceScale" in effects).toBe(false);
    expect(effects.ready).toBe(false);
    expect(effects.errorEvent).toBeDefined();

    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      backgroundRadianceScale: 3.0,
      aerialRadianceScale: 0.5,
      surfaceRadianceScale: 4.0,
      showHeightFog: false,
      heightFogDensity: 0.0001,
      heightFogHeightFalloff: 0.0,
      heightFogBaseHeight: 100.0,
      heightFogStartDistance: 500.0,
      heightFogMaximumOpacity: 0.5,
      heightFogInscatteringScale: 0.7,
      heightFogDirectionalInscatteringScale: 0.3,
      heightFogDirectionalInscatteringExponent: 16.0,
      showClouds: false,
      showCloudShadows: false,
      showCrepuscularRays: false,
      showBloom: false,
      showLensFlare: false,
      showMoonlight: false,
      moonlightIntensity: 2.0,
      bloomThreshold: 12.0,
      bloomIntensity: 0.1,
      lensFlareIntensity: 2.0,
      cloudQuality: "high",
      cloudCoverage: 0.6,
      cloudDensity: 0.002,
      cloudBaseHeight: 2000.0,
      cloudThickness: 5000.0,
      cloudWindDirection: -0.5,
      cloudWindSpeed: 30.0,
      cloudTime: -50.0,
      cloudRadianceScale: 2.0,
    });
    expect(effects.backgroundRadianceScale).toBe(3.0);
    expect(effects.aerialRadianceScale).toBe(0.5);
    expect(effects.surfaceRadianceScale).toBe(4.0);
    expect(effects.showHeightFog).toBe(false);
    expect(effects.heightFogDensity).toBe(0.0001);
    expect(effects.heightFogHeightFalloff).toBe(0.0);
    expect(effects.heightFogBaseHeight).toBe(100.0);
    expect(effects.heightFogStartDistance).toBe(500.0);
    expect(effects.heightFogMaximumOpacity).toBe(0.5);
    expect(effects.heightFogInscatteringScale).toBe(0.7);
    expect(effects.heightFogDirectionalInscatteringScale).toBe(0.3);
    expect(effects.heightFogDirectionalInscatteringExponent).toBe(16.0);
    expect(effects.showClouds).toBe(false);
    expect(effects.showCloudShadows).toBe(false);
    expect(effects.showCrepuscularRays).toBe(false);
    expect(effects.showBloom).toBe(false);
    expect(effects.showLensFlare).toBe(false);
    expect(effects.showMoonlight).toBe(false);
    expect(effects.moonlightIntensity).toBe(2.0);
    expect(effects.bloomThreshold).toBe(12.0);
    expect(effects.bloomIntensity).toBe(0.1);
    expect(effects.lensFlareIntensity).toBe(2.0);
    expect(effects.cloudQuality).toBe("high");
    expect(effects.cloudCoverage).toBe(0.6);
    expect(effects.cloudDensity).toBe(0.002);
    expect(effects.cloudBaseHeight).toBe(2000.0);
    expect(effects.cloudThickness).toBe(5000.0);
    expect(effects.cloudWindDirection).toBe(-0.5);
    expect(effects.cloudWindSpeed).toBe(30.0);
    expect(effects.cloudTime).toBe(-50.0);
    expect(effects.cloudRadianceScale).toBe(2.0);
    world.destroy();
  });

  it("keeps default disabled registration mutation-free", function () {
    scene = createScene();
    effects = new SceneGISEnvironmentEffects({ mode: "globe" });
    const fetch = spyOn(Resource, "fetchArrayBuffer").and.callThrough();
    const requestRender = spyOn(scene, "requestRender").and.callThrough();

    effects.connectedCallback({});

    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(requestRender).not.toHaveBeenCalled();
    expect(effects.ready).toBe(false);
  });

  it("round-trips the packed cloud shadow length on the actual GPU", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const pixels = executeHalfFloatQuad(
      [
        cloudShadowTestSource,
        `precision highp float;
        void main() {
          int sampleIndex = int(gl_FragCoord.x);
          bool valid = sampleIndex != 0;
          float shadowLength = sampleIndex < 2
            ? 0.0
            : (sampleIndex == 2 ? 100000.0 : 250000.0);
          float packed = sceneGISEncodeCloudShadowLength(
            valid, shadowLength);
          bool decodedValid;
          float decodedLength;
          sceneGISDecodeCloudShadowLength(
            packed, decodedValid, decodedLength);
          out_FragColor = vec4(
            packed,
            decodedLength / SCENEGIS_CLOUD_SHADOW_MAX_LENGTH,
            decodedValid ? 1.0 : 0.0,
            0.75);
        }`,
      ],
      { width: 4 },
    );
    expect(pixels[0][0]).toBe(0.0);
    expect(pixels[1][0]).toBe(1.0);
    expect(pixels[0][1]).toBe(0.0);
    expect(pixels[1][1]).toBe(0.0);
    expect(pixels[2][1]).toEqualEpsilon(0.5, 0.001);
    expect(pixels[3][1]).toBe(1.0);
    expect(pixels[0][2]).toBe(0.0);
    expect(pixels[1][2]).toBe(1.0);
    expect(pixels[2][2]).toBe(1.0);
    expect(pixels[3][2]).toBe(1.0);
    for (const pixel of pixels) {
      expect(pixel[3]).toBe(0.75);
    }
  });

  it("marches raw progressive Globe shadow length outside cloud support on the actual GPU", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const atlasSize = 16;
    const atlasValues = new Uint16Array(atlasSize * atlasSize * 4);
    for (let offset = 0; offset < atlasValues.length; offset += 4) {
      atlasValues[offset] = encodeFloat16(0.0);
      atlasValues[offset + 1] = encodeFloat16(1.0);
      atlasValues[offset + 2] = encodeFloat16(0.0);
      atlasValues[offset + 3] = encodeFloat16(0.0);
    }
    for (let y = 0; y < atlasSize; y++) {
      for (let x = 0; x < atlasSize; x++) {
        if (x !== 2 && x !== 5) {
          atlasValues[(y * atlasSize + x) * 4 + 2] = encodeFloat16(4.0);
        }
      }
    }
    const atlas = new Texture({
      context: scene.context,
      width: atlasSize,
      height: atlasSize,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      sampler: new Sampler({
        minificationFilter: TextureMinificationFilter.NEAREST,
        magnificationFilter: TextureMagnificationFilter.NEAREST,
      }),
      source: {
        width: atlasSize,
        height: atlasSize,
        arrayBufferView: atlasValues,
      },
    });
    const filteredUniformMutationSource = cloudSource.replace(
      `    float shadowLength = 0.0;
    float intervalStart = shadowSegmentStart;
    float intervalLength = 50.0;
    for (int step = 0;
         step < SCENEGIS_CLOUD_SHADOW_VIEW_MAX_STEPS;
         ++step) {
        if (intervalStart >= shadowSegmentEnd) {
            break;
        }
        float intervalEnd = min(
            intervalStart + intervalLength,
            shadowSegmentEnd);
        float actualIntervalLength = intervalEnd - intervalStart;
        float viewDistance = intervalStart + actualIntervalLength * 0.5;
        vec3 midpoint =
            globeRayOrigin + globeRayDirection * viewDistance;
        float opticalDepth = sceneGISCloudShadowRawOpticalDepth(
            midpoint,
            viewDistance * viewProjection);
        shadowLength +=
            (1.0 - exp(-min(opticalDepth, 80.0))) *
            actualIntervalLength;
        intervalStart = intervalEnd;
        intervalLength *= 1.01;
    }`,
      `    float shadowLength = 0.0;
    float intervalLength =
        (shadowSegmentEnd - shadowSegmentStart) / 64.0;
    for (int step = 0; step < 64; ++step) {
        float viewDistance =
            shadowSegmentStart + (float(step) + 0.5) * intervalLength;
        vec3 midpoint =
            globeRayOrigin + globeRayDirection * viewDistance;
        float opticalDepth = sceneGISCloudShadowOpticalDepth(
            midpoint,
            viewDistance * viewProjection);
        shadowLength +=
            (1.0 - exp(-min(opticalDepth, 80.0))) * intervalLength;
    }`,
    );
    expect(filteredUniformMutationSource).not.toBe(cloudSource);
    const fragment = `precision highp float;
      void main() {
        vec3 origin = vec3(0.0, 0.0, 20000.0);
        vec3 direction = vec3(0.0, 0.0, 1.0);
        vec3 globeOrigin = vec3(SCENEGIS_BOTTOM_RADIUS + 20000.0, 0.0, 0.0);
        vec3 globeDirection = vec3(1.0, 0.0, 0.0);
        float cloudStart;
        float cloudEnd;
        bool cloudHit = sceneGISCloudSegment(
          origin, direction, 10000.0, 1500.0, 4500.0,
          cloudStart, cloudEnd);
        float shadowStart;
        float shadowEnd;
        bool shadowHit = sceneGISCloudShadowViewSegment(
          globeOrigin, globeDirection, 10000.0, shadowStart, shadowEnd);
        float shadowLength = sceneGISCloudShadowViewLength(
          origin,
          direction,
          vec3(SCENEGIS_BOTTOM_RADIUS, 0.0, 0.0),
          vec3(0.0, 1.0, 0.0),
          vec3(0.0, 0.0, 1.0),
          vec3(1.0, 0.0, 0.0),
          vec3(0.0),
          vec3(SCENEGIS_BOTTOM_RADIUS),
          globeDirection,
          10000.0);
        float rawOpticalDepth = sceneGISCloudShadowRawOpticalDepth(
          globeOrigin + globeDirection * 25.0, 25.0);
        out_FragColor = vec4(
          shadowLength / SCENEGIS_CLOUD_SHADOW_MAX_LENGTH,
          shadowHit ? 1.0 : 0.0,
          rawOpticalDepth / 4.0,
          cloudHit ? 1.0 : 0.0);
      }`;
    const matrices = [
      Matrix4.fromScale(Cartesian3.ZERO, new Matrix4()),
      Matrix4.clone(Matrix4.IDENTITY),
      Matrix4.clone(Matrix4.IDENTITY),
    ];
    const intervals = [
      new Cartesian2(0.0, 10000.0),
      new Cartesian2(0.0, 0.0),
      new Cartesian2(0.0, 0.0),
    ];
    const render = (librarySource) =>
      executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          globeCloudSource,
          librarySource,
          fragment,
        ],
        {
          defines: [
            "SCENEGIS_GLOBE",
            "COMBINED_SCATTERING_TEXTURES",
            "TRANSMITTANCE_TEXTURE_WIDTH 256",
            "TRANSMITTANCE_TEXTURE_HEIGHT 64",
            "SCATTERING_TEXTURE_R_SIZE 32",
            "SCATTERING_TEXTURE_MU_SIZE 128",
            "SCATTERING_TEXTURE_MU_S_SIZE 32",
            "SCATTERING_TEXTURE_NU_SIZE 8",
            "IRRADIANCE_TEXTURE_WIDTH 64",
            "IRRADIANCE_TEXTURE_HEIGHT 16",
          ],
          uniformMap: {
            u_sceneGISCloudShadowAtlas: () => atlas,
            u_sceneGISCloudShadowMatrices: () => matrices,
            u_sceneGISCloudShadowIntervals: () => intervals,
            u_sceneGISCloudShadowCascadeCount: () => 1,
            u_sceneGISShowCrepuscularRays: () => true,
            u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_Z,
            u_sceneGISShadowCloudTop: () => 30000.0,
          },
        },
      )[0];
    try {
      const actual = render(cloudSource);
      const filteredUniformMutation = render(filteredUniformMutationSource);
      let cpuIntervalStart = 0.0;
      let cpuIntervalLength = 50.0;
      let expectedLength = 0.0;
      for (let step = 0; step < 384 && cpuIntervalStart < 10000.0; step++) {
        const intervalEnd = Math.min(
          cpuIntervalStart + cpuIntervalLength,
          10000.0,
        );
        expectedLength +=
          (1.0 - Math.exp(-4.0)) * (intervalEnd - cpuIntervalStart);
        cpuIntervalStart = intervalEnd;
        cpuIntervalLength *= 1.01;
      }
      expect(cpuIntervalStart).toBe(10000.0);
      expect(actual[0]).toEqualEpsilon(expectedLength / 200000.0, 0.0002);
      expect(actual[1]).toBe(1.0);
      expect(actual[2]).toBe(1.0);
      expect(filteredUniformMutation[0]).toBeLessThan(actual[0] * 0.9);
      expect(filteredUniformMutation[1]).toBe(1.0);
      expect(filteredUniformMutation[2]).toBe(1.0);
      expect(actual[3]).toBe(0.0);
      expect(filteredUniformMutation[3]).toBe(0.0);
    } finally {
      atlas.destroy();
    }
  });

  it("integrates Planar P10 fixed-Z shadow length independently of cloud hits on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const atlas = new Texture({
      context: scene.context,
      width: 2,
      height: 2,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      sampler: Sampler.NEAREST,
      source: {
        arrayBufferView: new Uint16Array(
          Array(4).fill([0, 1, 4, 0]).flat().map(encodeFloat16),
        ),
      },
    });
    let origin = new Cartesian3(0, 0, 1000);
    let direction = Cartesian3.UNIT_X;
    let distance = 10000;
    let enabled = true;
    let relative = new Cartesian3(12000, -45000, 1000);
    const matrix = Matrix4.fromScale(
      new Cartesian3(0.00001, 0.00001, 0),
      new Matrix4(),
    );
    matrix[12] = -0.12;
    matrix[13] = 0.45;
    const matrices = [matrix, matrix, matrix];
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_origin: () => origin,
      u_direction: () => direction,
      u_distance: () => distance,
      u_sceneGISCloudShadowAtlas: () => atlas,
      u_sceneGISCloudShadowMatrices: () => matrices,
      u_sceneGISCloudShadowIntervals: () => [
        new Cartesian2(0, 300000),
        new Cartesian2(),
        new Cartesian2(),
      ],
      u_sceneGISCloudShadowCascadeCount: () => 1,
      u_sceneGISShowCrepuscularRays: () => enabled,
      u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_Z,
      u_sceneGISShadowCloudTop: () => 3000,
      u_sceneGISCloudShadowCameraRelativePosition: () => relative,
    };
    const fragment = `uniform vec3 u_origin;
      uniform vec3 u_direction;
      uniform float u_distance;
      void main() {
        float start; float end;
        bool hit = sceneGISCloudShadowViewSegment(u_origin, u_direction, u_distance, start, end);
        float length = sceneGISCloudShadowViewLength(u_origin, u_direction,
          vec3(0), vec3(1,0,0), vec3(0,1,0), vec3(0,0,1), vec3(0), vec3(1),
          u_direction, u_distance);
        out_FragColor = vec4(length / 200000.0, hit ? start / 200000.0 : -1.0,
          hit ? end / 200000.0 : -1.0, sceneGISEncodeCloudShadowLength(false, length));
      }`;
    const render = () =>
      executeHalfFloatQuad(
        [atmosphereSource, cloudShadowSource, cloudSource, fragment],
        { uniformMap: uniforms },
      )[0];
    try {
      const horizontal = render();
      expect(horizontal[0]).toEqualEpsilon(
        (10000 * (1 - Math.exp(-4))) / 200000,
        0.0001,
      );
      expect(horizontal[3]).toBeGreaterThan(0);
      expect(horizontal[3]).toBeLessThan(0.5);
      direction = Cartesian3.UNIT_Z;
      const up = render();
      expect(up[0]).toEqualEpsilon(
        (2000 * (1 - Math.exp(-4))) / 200000,
        0.0001,
      );
      expect(up[2]).toEqualEpsilon(0.01, 0.00001);
      origin = new Cartesian3(0, 0, 5000);
      direction = new Cartesian3(0, 0, -1);
      const above = render();
      expect(above[1]).toEqualEpsilon(0.01, 0.00001);
      expect(above[2]).toEqualEpsilon(0.025, 0.00003);
      expect(above[0]).toEqualEpsilon(
        (3000 * (1 - Math.exp(-4))) / 200000,
        0.0001,
      );
      distance = 1000;
      expect(render()[0]).toBe(0);
      distance = 10000;
      enabled = false;
      expect(render()[0]).toBe(0);
      enabled = true;
      relative = new Cartesian3(1e8, 1e8, 1000);
      expect(render()[0]).toBe(0);

      // A real cloud-body miss must publish length through the distance MRT.
      relative = new Cartesian3(12000, -45000, 1000);
      Object.assign(
        effects._pipeline._uniformMap,
        Object.fromEntries(
          Object.entries(uniforms).filter(([key]) =>
            key.startsWith("u_sceneGIS"),
          ),
        ),
      );
      effects.cloudCoverage = 0;
      const sample = renderControlledCloudSample(
        "planar",
        0,
        true,
        false,
        Cartesian3.UNIT_X,
      );
      expect(sample.color[3]).toBe(1);
      expect(sample.distances[3]).toBeGreaterThan(0);
      expect(sample.distances[3]).toBeLessThan(0.5);
    } finally {
      atlas.destroy();
      disconnectControlledCloudMode();
    }
  });

  it("transports Planar P10 shadow prefixes through atmosphere fog and cloud haze on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    installControlledAtmosphereTextures("planar", {
      sun: [1, 1, 1],
      sky: [0.1, 0.1, 0.1],
    });
    const resources = effects._pipeline._resources;
    const scattering = resources.scatteringTexture;
    scattering.copyFrom({
      source: {
        width: scattering.width,
        height: scattering.height,
        depth: scattering.depth,
        arrayBufferView: new Uint16Array(
          scattering.width * scattering.height * scattering.depth * 4,
        ).fill(encodeFloat16(0.5)),
      },
    });
    let cameraNear = 0;
    let shadowLength = 0;
    let component = 0;
    let height = 1000;
    let direction = Cartesian3.UNIT_X;
    let ambient = 0;
    let directional = 1;
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_testNear: () => cameraNear,
      u_testLength: () => shadowLength,
      u_testComponent: () => component,
      u_testHeight: () => height,
      u_testDirection: () => direction,
      u_testAmbient: () => ambient,
      u_testDirectional: () => directional,
      u_sceneGISShadowSunDirection: () =>
        component === 1 ? direction : Cartesian3.UNIT_Z,
      u_sceneGISShadowCloudTop: () => 3000,
    };
    const fragment = `uniform sampler2D u_transmittanceTexture;
      uniform sampler3D u_scatteringTexture;
      uniform sampler2D u_irradianceTexture;
      uniform float u_testNear; uniform float u_testLength; uniform int u_testComponent;
      uniform float u_testHeight; uniform vec3 u_testDirection;
      uniform float u_testAmbient; uniform float u_testDirectional;
      void main() {
        vec3 origin = vec3(0,0,u_testHeight);
        vec3 direction = u_testDirection;
        if (u_testComponent == 0) {
          out_FragColor = sceneGISPlanarCloudHaze(u_transmittanceTexture, u_irradianceTexture,
            origin, direction, vec3(0,0,1), 10000.0, u_testLength, 0.4, u_testNear, 0.0, 0.0);
        } else if (u_testComponent == 1) {
          out_FragColor = vec4(sceneGISApplyExponentialHeightFog(u_transmittanceTexture, u_irradianceTexture,
            vec3(0), origin, direction, direction, 10000.0, u_testLength,
            0.00004, 0.0002, 0.0, 250.0, 1.0, 1.0, u_testAmbient, u_testDirectional, 8.0), 1);
        } else {
          bool hit; vec3 transmittance;
          vec3 radiance = sceneGISPlanarRadianceToPoint(u_transmittanceTexture,
            u_scatteringTexture, u_irradianceTexture, origin, direction, vec3(0,0,1),
            10000.0, false, hit, transmittance);
          vec3 removed = sceneGISPlanarCloudShadowRadiance(u_transmittanceTexture,
            u_scatteringTexture, u_irradianceTexture, origin, direction, vec3(0,0,1), 10000.0, u_testLength);
          out_FragColor = vec4(radiance - removed, transmittance.r);
        }
      }`;
    const render = () =>
      executeHalfFloatQuad(
        [
          atmosphereSource,
          cloudShadowSource,
          heightFogSource,
          cloudSource,
          planarCloudTransportSource,
          fragment,
        ],
        { uniformMap: uniforms },
      )[0];
    try {
      const lit = render();
      shadowLength = 2500;
      const shadowed = render();
      const opacity = 1 - Math.exp(-3e-5 * Math.exp(-1) * 10000);
      expect(lit[3]).toEqualEpsilon(opacity, 0.0001);
      expect(shadowed[3]).toBe(lit[3]);
      for (let c = 0; c < 3; c++) {
        expect(shadowed[c]).toBeLessThan(lit[c]);
      }
      // A prefix hidden behind the near plane cannot shadow the visible path.
      cameraNear = 2500;
      const clipped = render();
      shadowLength = 0;
      expect(render()).toEqual(clipped);
      expect(clipped[3]).toEqualEpsilon(
        1 - Math.exp(-3e-5 * Math.exp(-1) * 7500),
        0.0001,
      );
      cameraNear = 0;
      shadowLength = 2500;
      copyConstantHalfTexture(resources.transmittanceTexture, [0, 0, 0, 1]);
      const ambientShadow = render();
      shadowLength = 0;
      expect(render()).toEqual(ambientShadow);
      installControlledAtmosphereTextures("planar", {
        sun: [1, 1, 1],
        sky: [0.1, 0.1, 0.1],
      });
      direction = Cartesian3.UNIT_Z;
      height = 5000;
      expect(render()).toEqual([0, 0, 0, 0]);
      direction = new Cartesian3(0, 0, -1);
      expect(render()[3]).toBeGreaterThan(0);
      height = 1000;
      direction = Cartesian3.normalize(
        new Cartesian3(1, 0, 0.1),
        new Cartesian3(),
      );
      component = 1;
      const fogLit = render();
      shadowLength = 10000;
      expect(render().slice(0, 3)).toEqual([0, 0, 0]);
      ambient = 1;
      directional = 0;
      const fogAmbient = render();
      shadowLength = 0;
      expect(render()).toEqual(fogAmbient);
      expect(fogLit[0]).toBeGreaterThan(0);
      component = 2;
      direction = Cartesian3.UNIT_X;
      const atmosphereLit = render();
      shadowLength = 2500;
      const atmosphereShadow = render();
      expect(atmosphereShadow[3]).toBe(atmosphereLit[3]);
      const densityR = Math.exp(-1000 / 8000);
      const densityM = Math.exp(-1000 / 1200);
      const extinction = 5.802e-6 * densityR + 4.44e-6 * densityM;
      expect(atmosphereShadow[0]).toEqualEpsilon(
        skyToScene[0] *
          0.5 *
          (Math.exp(-extinction * 2500) - Math.exp(-extinction * 10000)),
        0.0002,
      );
      shadowLength = 10000;
      expect(render().slice(0, 3)).toEqual([0, 0, 0]);

      // Clear-depth Aerial applies fog once, then shadow length changes the
      // transported sky even without a visible cloud hit.
      const temporary = [];
      const tex = (values) => {
        const texture = new Texture({
          context: scene.context,
          width: 1,
          height: 1,
          pixelFormat: PixelFormat.RGBA,
          pixelDatatype: PixelDatatype.HALF_FLOAT,
          source: {
            arrayBufferView: new Uint16Array(values.map(encodeFloat16)),
          },
        });
        temporary.push(texture);
        return texture;
      };
      const input = tex([0.25, 0.25, 0.25, 1]);
      const clearDepth = tex([1, 0, 0, 0]);
      const noCloud = tex([0, 0, 0, 1]);
      let packedDistance = tex([0, 0, 1, 0]);
      let clearFogAmbient = 0;
      const aerialUniforms = {
        ...uniforms,
        u_colorTexture: () => input,
        u_depthTexture: () => clearDepth,
        u_linearSceneDepth: () => false,
        u_cloudDepthOffset: () => Cartesian2.ZERO,
        u_cloudColorTexture: () => noCloud,
        u_cloudDistanceTexture: () => packedDistance,
        u_showClouds: () => true,
        u_sceneGISShowCrepuscularRays: () => true,
        u_cloudCoverage: () => 0,
        u_showAerialPerspective: () => true,
        u_showHeightFog: () => true,
        u_perspective: () => true,
        u_cameraDirection: () => Cartesian3.UNIT_Z,
        u_cameraRight: () => Cartesian3.UNIT_X,
        u_cameraUp: () => Cartesian3.UNIT_Y,
        u_altitude: () => 1000,
        u_sunDirection: () => Cartesian3.UNIT_Z,
        u_heightFogInscatteringScale: () => clearFogAmbient,
        u_heightFogDirectionalInscatteringScale: () => 0,
        u_heightFogDensity: () => 0.000008,
        u_heightFogHeightFalloff: () => 0.0002,
        u_heightFogStartDistance: () => 0,
      };
      const aerial = () =>
        executeHalfFloatQuad(
          [
            atmosphereSource,
            cloudShadowSource,
            heightFogSource,
            globeCloudSource,
            cloudSource,
            planarCloudTransportSource,
            aerialFragmentSource,
          ],
          { uniformMap: aerialUniforms },
        )[0];
      try {
        const litClear = aerial();
        const verticalFogDepth =
          (0.000008 / 0.0002) * (Math.exp(-0.2) - Math.exp(-12));
        expect(litClear).toEqualEpsilon(
          [...Array(3).fill(0.25 * Math.exp(-verticalFogDepth)), 1],
          0.001,
        );
        packedDistance = tex([0, 0, 1, 10 / 2048]);
        const shadowedClear = aerial();
        expect(shadowedClear[0]).toBeLessThan(litClear[0]);
        clearFogAmbient = 1;
        expect(aerial()[0]).toBeGreaterThan(shadowedClear[0]);
      } finally {
        temporary.forEach((texture) => texture.destroy());
      }
    } finally {
      disconnectControlledCloudMode();
    }
  });

  it("renders the full clear-depth Globe fog medium with physical directional Sun on the actual GPU", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const makeTexture = (values) =>
      new Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        source: {
          width: 1,
          height: 1,
          arrayBufferView: new Uint16Array(values.map(encodeFloat16)),
        },
      });
    const transmittanceTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 1,
        height: 1,
        arrayBufferView: new Uint16Array([
          encodeFloat16(1.0),
          encodeFloat16(1.0),
          encodeFloat16(1.0),
          encodeFloat16(1.0),
        ]),
      },
    });
    const noSunTransmittanceTexture = makeTexture([0.0, 0.0, 0.0, 1.0]);
    const irradianceTexture = resources.irradianceTexture;
    const colorTexture = makeTexture([0.05, 0.05, 0.05, 1.0]);
    const depthTexture = makeTexture([1.0, 0.0, 0.0, 1.0]);
    const finiteDepthTexture = makeTexture([0.5, 0.0, 0.0, 1.0]);
    const cloudColorTexture = makeTexture([0.0, 0.0, 0.0, 1.0]);
    const selectedCloudColorTexture = makeTexture([0.0, 0.0, 0.0, 0.1]);
    const cloudDistanceZeroTexture = makeTexture([0.0, 0.0, 0.0, 0.0]);
    const shadowLength = 20000.0;
    const shadowCode = Math.round((shadowLength / 200000.0) * 1023.0);
    const cloudDistanceShadowTexture = makeTexture([
      0.5,
      0.0,
      0.0,
      shadowCode / 2048.0,
    ]);
    const cloudDistanceAt = (meanDistance, frontDistance) =>
      makeTexture([
        meanDistance / 2000000.0,
        frontDistance / 2000000.0,
        5000.0 / 2000000.0,
        1.0,
      ]);
    const cloudMeanFourFrontOneTexture = cloudDistanceAt(4000.0, 1000.0);
    const cloudMeanEightFrontOneTexture = cloudDistanceAt(8000.0, 1000.0);
    const cloudMeanFourFrontFarTexture = cloudDistanceAt(4000.0, 100000.0);
    const deltaOnlyAerialSource = aerialFragmentSource
      .replace(
        `if (isClearDepth && !u_showClouds && !u_showHeightFog)`,
        `if (isClearDepth && !u_showClouds)`,
      )
      .replace(
        `    if (isClearDepth && u_showHeightFog) {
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
    }`,
        `    if (isClearDepth && u_showHeightFog && shadowLength > 0.0) {
        vec3 clearFogBase = sceneLinearRadiance;
        vec3 shadowedFog = sceneGISApplyExponentialHeightFog(
            u_transmittanceTexture, u_irradianceTexture,
            clearFogBase,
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
        vec3 unshadowedFog = sceneGISApplyExponentialHeightFog(
            u_transmittanceTexture, u_irradianceTexture,
            clearFogBase,
            rayOrigin,
            viewDirection,
            sunDirection,
            distanceToPoint,
            0.0,
            u_heightFogDensity,
            u_heightFogHeightFalloff,
            u_heightFogBaseHeight,
            u_heightFogStartDistance,
            u_heightFogMaximumOpacity,
            u_backgroundRadianceScale,
            u_heightFogInscatteringScale,
            u_heightFogDirectionalInscatteringScale,
            u_heightFogDirectionalInscatteringExponent);
        sceneLinearRadiance += shadowedFog - unshadowedFog;
    }`,
      );
    expect(deltaOnlyAerialSource).not.toBe(aerialFragmentSource);
    const normalizedSunFogSource = heightFogSource.replace(
      `    return numerator;`,
      `    float denominator = sceneGISHeightFogMaxComponent(
        SCENEGIS_SOLAR_IRRADIANCE);
    return numerator / max(denominator, 1.0e-8);`,
    );
    expect(normalizedSunFogSource).not.toBe(heightFogSource);
    const finitePointAerialSource = aerialFragmentSource
      .replace(
        `vec3 clearRadiance = sceneGISGlobeSkyRadiance(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            shadowLength,
            clearTransmittance);`,
        `vec3 clearRadiance = sceneGISGlobeSkyRadianceToPoint(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            distanceToPoint,
            shadowLength,
            clearTransmittance);`,
      )
      .replace(
        `vec3 unshadowedRadiance = sceneGISGlobeSkyRadiance(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            0.0,
            unshadowedTransmittance);`,
        `vec3 unshadowedRadiance = sceneGISGlobeSkyRadianceToPoint(
            u_transmittanceTexture,
            u_scatteringTexture,
            rayOrigin,
            viewDirection,
            sunDirection,
            distanceToPoint,
            0.0,
            unshadowedTransmittance);`,
      );
    expect(finitePointAerialSource).not.toBe(aerialFragmentSource);
    const doubleWeightedHazeAerialSource = aerialFragmentSource.replace(
      `        sceneLinearRadiance =
            sceneLinearRadiance * (1.0 - cloudHaze.a) +
            cloudHaze.rgb * globeAtmosphereRadianceScale;`,
      `        sceneLinearRadiance = mix(
            sceneLinearRadiance,
            cloudHaze.rgb * globeAtmosphereRadianceScale,
            cloudHaze.a);`,
    );
    expect(doubleWeightedHazeAerialSource).not.toBe(aerialFragmentSource);
    const unscaledHazeAerialSource = aerialFragmentSource.replace(
      "cloudHaze.rgb * globeAtmosphereRadianceScale",
      "cloudHaze.rgb",
    );
    expect(unscaledHazeAerialSource).not.toBe(aerialFragmentSource);
    const defines = [
      "SCENEGIS_GLOBE",
      "COMBINED_SCATTERING_TEXTURES",
      "TRANSMITTANCE_TEXTURE_WIDTH 256",
      "TRANSMITTANCE_TEXTURE_HEIGHT 64",
      "SCATTERING_TEXTURE_R_SIZE 32",
      "SCATTERING_TEXTURE_MU_SIZE 128",
      "SCATTERING_TEXTURE_MU_S_SIZE 32",
      "SCATTERING_TEXTURE_NU_SIZE 8",
      "IRRADIANCE_TEXTURE_WIDTH 64",
      "IRRADIANCE_TEXTURE_HEIGHT 16",
    ];
    const renderAerial = ({
      aerialSource = aerialFragmentSource,
      fogSource = heightFogSource,
      lengthTexture = cloudDistanceZeroTexture,
      sampledDepthTexture = depthTexture,
      sampledCloudColorTexture = cloudColorTexture,
      showClouds = true,
      cloudCoverage = 0.65,
      showAerialPerspective = false,
      showHeightFog = true,
      ambientScale = 0.0,
      directionalScale = 1.0,
      backgroundScale = 10.0,
    } = {}) =>
      executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          fogSource,
          globeCloudSource,
          cloudSource,
          aerialSource,
        ],
        {
          defines,
          uniformMap: {
            u_colorTexture: () => colorTexture,
            u_depthTexture: () => sampledDepthTexture,
            u_linearSceneDepth: () => false,
            u_sceneDepthPerspective: () => false,
            u_sceneDepthFrustum: () => new Cartesian4(-1, 1, -1, 1),
            u_cloudDepthOffset: () => Cartesian2.ZERO,
            u_perspective: () => false,
            u_frustum: () => ({ x: -1.0, y: 1.0, z: -1.0, w: 1.0 }),
            u_hasCurrentGlobeDepth: () => true,
            u_cameraDirection: () => Cartesian3.UNIT_Z,
            u_cameraRight: () => Cartesian3.UNIT_X,
            u_cameraUp: () => Cartesian3.UNIT_Y,
            u_east: () => Cartesian3.UNIT_X,
            u_north: () => Cartesian3.UNIT_Y,
            u_vertical: () => Cartesian3.UNIT_Z,
            u_sunDirection: () => Cartesian3.UNIT_Z,
            u_altitude: () => 1000.0,
            u_aerialRadianceScale: () => 1.0,
            u_backgroundRadianceScale: () => backgroundScale,
            u_aerialPerspectiveDistanceScale: () => 1.0,
            u_showAerialPerspective: () => showAerialPerspective,
            u_showHeightFog: () => showHeightFog,
            u_showClouds: () => showClouds,
            u_heightFogDensity: () => 0.001,
            u_heightFogHeightFalloff: () => 0.00002,
            u_heightFogBaseHeight: () => 0.0,
            u_heightFogStartDistance: () => 0.0,
            u_heightFogMaximumOpacity: () => 1.0,
            u_heightFogInscatteringScale: () => ambientScale,
            u_heightFogDirectionalInscatteringScale: () => directionalScale,
            u_heightFogDirectionalInscatteringExponent: () => 1.0,
            u_transmittanceTexture: () => transmittanceTexture,
            u_scatteringTexture: () => resources.scatteringTexture,
            u_irradianceTexture: () => irradianceTexture,
            u_cloudColorTexture: () => sampledCloudColorTexture,
            u_cloudDistanceTexture: () => lengthTexture,
            u_cloudCoverage: () => cloudCoverage,
            u_sceneGISShowCrepuscularRays: () => true,
            u_sceneGISShadowCloudTop: () => 6000.0,
          },
        },
      )[0];
    const hazeFragment = `precision highp float;
      uniform sampler2D u_transmittanceTexture;
      uniform sampler2D u_irradianceTexture;
      uniform float u_testShadowLength;
      void main() {
        vec3 cameraPosition = vec3(0.0, 0.0, 1000.0);
        vec3 direction = vec3(0.0, 0.0, 1.0);
        vec3 intervalOrigin = cameraPosition + direction * 100.0;
        float rayDistance = sceneGISGlobeCloudHazeRayDistance(
          intervalOrigin, direction, 10000.0);
        out_FragColor = sceneGISGlobeCloudHaze(
          u_transmittanceTexture,
          u_irradianceTexture,
          cameraPosition,
          direction,
          direction,
          rayDistance,
          u_testShadowLength,
          0.65);
      }`;
    const renderHaze = (sunTexture, testShadowLength) =>
      executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          globeCloudSource,
          cloudSource,
          hazeFragment,
        ],
        {
          defines,
          uniformMap: {
            u_transmittanceTexture: () => sunTexture,
            u_irradianceTexture: () => resources.irradianceTexture,
            u_testShadowLength: () => testShadowLength,
            u_sceneGISShadowCloudTop: () => 6000.0,
          },
        },
      )[0];
    const irradianceFragment = `precision highp float;
      uniform sampler2D u_transmittanceTexture;
      uniform sampler2D u_irradianceTexture;
      void main() {
        AtmosphereParameters atmosphere = sceneGISAtmosphereParameters();
        vec3 skyIrradiance;
        vec3 sunIrradiance = sceneGISGlobeSunAndSkyScalarIrradiance(
          atmosphere,
          u_transmittanceTexture,
          u_irradianceTexture,
          vec3(0.0, 0.0, SCENEGIS_BOTTOM_RADIUS + 1000.0) * 0.001,
          vec3(0.0, 0.0, 1.0),
          skyIrradiance);
        out_FragColor = gl_FragCoord.x < 1.5
          ? vec4(sunIrradiance, 1.0)
          : vec4(skyIrradiance, 1.0);
      }`;
    const sampledIrradiance = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        irradianceFragment,
      ],
      {
        width: 2,
        defines,
        uniformMap: {
          u_transmittanceTexture: () => resources.transmittanceTexture,
          u_irradianceTexture: () => resources.irradianceTexture,
        },
      },
    );
    const skyWrapperFragment = `precision highp float;
      uniform sampler2D u_transmittanceTexture;
      uniform sampler3D u_scatteringTexture;
      void main() {
        vec3 zeroTransmittance;
        vec3 shadowedTransmittance;
        vec3 zeroRadiance = sceneGISGlobeSkyRadiance(
          u_transmittanceTexture,
          u_scatteringTexture,
          vec3(0.0, 0.0, 1000.0),
          vec3(0.0, 0.0, 1.0),
          vec3(0.0, 0.0, 1.0),
          0.0,
          zeroTransmittance);
        vec3 shadowedRadiance = sceneGISGlobeSkyRadiance(
          u_transmittanceTexture,
          u_scatteringTexture,
          vec3(0.0, 0.0, 1000.0),
          vec3(0.0, 0.0, 1.0),
          vec3(0.0, 0.0, 1.0),
          20000.0,
          shadowedTransmittance);
        vec3 difference = abs(shadowedRadiance - zeroRadiance);
        out_FragColor = vec4(
          difference,
          max(difference.r, max(difference.g, difference.b)));
      }`;
    const skyDifference = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        skyWrapperFragment,
      ],
      {
        defines,
        uniformMap: {
          u_transmittanceTexture: () => transmittanceTexture,
          u_scatteringTexture: () => resources.scatteringTexture,
        },
      },
    )[0];
    try {
      const clearZero = renderAerial({ showClouds: false });
      const clearShadowed = renderAerial({
        lengthTexture: cloudDistanceShadowTexture,
      });
      const ambientZero = renderAerial({
        showClouds: false,
        cloudCoverage: 0.0,
        ambientScale: 1.0,
        directionalScale: 0.0,
      });
      const ambientShadowed = renderAerial({
        lengthTexture: cloudDistanceShadowTexture,
        cloudCoverage: 0.0,
        ambientScale: 1.0,
        directionalScale: 0.0,
      });
      const deltaOnlyZero = renderAerial({
        aerialSource: deltaOnlyAerialSource,
        showClouds: false,
      });
      const normalizedSunZero = renderAerial({
        fogSource: normalizedSunFogSource,
        showClouds: false,
      });
      const infiniteSkyShadowed = renderAerial({
        lengthTexture: cloudDistanceShadowTexture,
        showAerialPerspective: true,
        showHeightFog: false,
      });
      const finitePointSkyShadowed = renderAerial({
        aerialSource: finitePointAerialSource,
        lengthTexture: cloudDistanceShadowTexture,
        showAerialPerspective: true,
        showHeightFog: false,
      });
      const hazeZero = renderHaze(resources.transmittanceTexture, 0.0);
      const hazeShadowed = renderHaze(resources.transmittanceTexture, 2500.0);
      const ambientHazeZero = renderHaze(noSunTransmittanceTexture, 0.0);
      const ambientHazeShadowed = renderHaze(noSunTransmittanceTexture, 2500.0);
      const integratedHazeZero = renderAerial({
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const doubleWeightedIntegratedHazeZero = renderAerial({
        aerialSource: doubleWeightedHazeAerialSource,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const unscaledIntegratedHazeZero = renderAerial({
        aerialSource: unscaledHazeAerialSource,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const hazeDomainZero = renderAerial({
        showAerialPerspective: false,
        showHeightFog: false,
        backgroundScale: 0.0,
      });
      const hazeDomainOne = renderAerial({
        showAerialPerspective: false,
        showHeightFog: false,
        backgroundScale: 1.0,
      });
      const integratedHazeShadowed = renderAerial({
        lengthTexture: cloudDistanceShadowTexture,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const finiteNoCloud = renderAerial({
        sampledDepthTexture: finiteDepthTexture,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const frontOneMeanFour = renderAerial({
        lengthTexture: cloudMeanFourFrontOneTexture,
        sampledCloudColorTexture: selectedCloudColorTexture,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const frontOneMeanEight = renderAerial({
        lengthTexture: cloudMeanEightFrontOneTexture,
        sampledCloudColorTexture: selectedCloudColorTexture,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const frontFarMeanFour = renderAerial({
        lengthTexture: cloudMeanFourFrontFarTexture,
        sampledCloudColorTexture: selectedCloudColorTexture,
        showAerialPerspective: false,
        showHeightFog: false,
      });
      const fogDomainZero = renderAerial({
        showClouds: false,
        backgroundScale: 0.0,
      });
      const fogDomainOne = renderAerial({
        showClouds: false,
        backgroundScale: 1.0,
      });
      const fogDomainTen = renderAerial({
        showClouds: false,
        backgroundScale: 10.0,
      });
      expect(clearZero[0]).toBeGreaterThan(0.05);
      for (let channel = 0; channel < 3; channel++) {
        expect(deltaOnlyZero[channel]).toEqualEpsilon(0.05, 0.001);
        expect(clearShadowed[channel]).toBeLessThan(clearZero[channel]);
        expect(ambientShadowed[channel]).toBe(ambientZero[channel]);
      }
      expect(clearZero[0]).toBeGreaterThan(normalizedSunZero[0]);
      expect(skyDifference.every(Number.isFinite)).toBe(true);
      expect(skyDifference[3]).toBeGreaterThan(0.0);
      expect(infiniteSkyShadowed.every(Number.isFinite)).toBe(true);
      expect(
        Math.max(
          ...infiniteSkyShadowed
            .slice(0, 3)
            .map((value) => Math.abs(value - 0.05)),
        ),
      ).toBeGreaterThan(0.0);
      expect(
        Math.max(
          ...finitePointSkyShadowed
            .slice(0, 3)
            .map((value, channel) => Math.abs(value - 0.05)),
        ),
      ).toBeLessThan(skyDifference[3]);
      const hazeDensity = 3.0e-5 * Math.exp(-1.0);
      const hazeAngle = 1.0;
      const hazeExponent = hazeAngle * 1.0e-3;
      const hazeLinearTerm = hazeDensity / 1.0e-3 / hazeAngle;
      const hazeExpTerm = 1.0 - Math.exp(-4900.0 * hazeExponent);
      const hazeShadowExpTerm = 1.0 - Math.exp(-2500.0 * hazeExponent);
      const hazeOpticalDepth = hazeExpTerm * hazeLinearTerm;
      const hazeDirectionalOpticalDepth =
        (hazeExpTerm - hazeShadowExpTerm) * hazeLinearTerm;
      const hazeOpacity = 1.0 - Math.exp(-hazeOpticalDepth);
      const hazeDirectionalOpacity =
        1.0 - Math.exp(-hazeDirectionalOpticalDepth);
      const hazeCosineTheta = 1.0;
      const henyeyGreensteinAtCosine = (anisotropy) =>
        (1.0 - anisotropy * anisotropy) /
        (4.0 * Math.PI) /
        Math.pow(
          1.0 + anisotropy * anisotropy - 2.0 * anisotropy * hazeCosineTheta,
          1.5,
        );
      const hazePhase =
        0.5 * (henyeyGreensteinAtCosine(0.7) + henyeyGreensteinAtCosine(-0.2));
      const solarIrradiance = sampledIrradiance[0];
      const skyIrradiance = sampledIrradiance[1];
      for (let channel = 0; channel < 3; channel++) {
        const expectedShadowedHaze =
          (solarIrradiance[channel] * hazePhase * hazeDirectionalOpacity +
            (skyIrradiance[channel] / (4.0 * Math.PI)) * hazeOpacity) *
          (0.9 / 1.4);
        expect(hazeShadowed[channel]).toEqualEpsilon(
          expectedShadowedHaze,
          0.004,
        );
        expect(hazeShadowed[channel]).toBeLessThan(hazeZero[channel]);
        expect(ambientHazeShadowed[channel]).toBe(ambientHazeZero[channel]);
        expect(integratedHazeZero[channel]).not.toBe(0.05);
        expect(integratedHazeZero[channel]).toBeGreaterThan(
          doubleWeightedIntegratedHazeZero[channel],
        );
        expect(integratedHazeZero[channel]).toBeGreaterThan(
          unscaledIntegratedHazeZero[channel],
        );
        expect(
          integratedHazeZero[channel] - hazeDomainZero[channel],
        ).toEqualEpsilon(
          10.0 * (hazeDomainOne[channel] - hazeDomainZero[channel]),
          0.02,
        );
        expect(integratedHazeShadowed[channel]).toBeLessThan(
          integratedHazeZero[channel],
        );
        expect(finiteNoCloud[channel]).toEqualEpsilon(0.05, 0.001);
        expect(frontOneMeanFour[channel]).toEqualEpsilon(
          frontOneMeanEight[channel],
          0.001,
        );
        expect(frontFarMeanFour[channel]).not.toBe(frontOneMeanFour[channel]);
        expect(fogDomainTen[channel] - fogDomainZero[channel]).toEqualEpsilon(
          10.0 * (fogDomainOne[channel] - fogDomainZero[channel]),
          0.02,
        );
      }
      expect(hazeZero.every(Number.isFinite)).toBe(true);
      expect(hazeShadowed.every(Number.isFinite)).toBe(true);
      expect(hazeZero[3]).toEqualEpsilon(hazeOpacity, 0.001);
      expect(hazeShadowed[3]).toBe(hazeZero[3]);
      expect(ambientHazeShadowed[3]).toBe(ambientHazeZero[3]);
      expect(heightFogSource).toContain("segmentStart + clampedShadowLength");
    } finally {
      transmittanceTexture.destroy();
      noSunTransmittanceTexture.destroy();
      colorTexture.destroy();
      depthTexture.destroy();
      finiteDepthTexture.destroy();
      cloudColorTexture.destroy();
      selectedCloudColorTexture.destroy();
      cloudDistanceZeroTexture.destroy();
      cloudDistanceShadowTexture.destroy();
      cloudMeanFourFrontOneTexture.destroy();
      cloudMeanEightFrontOneTexture.destroy();
      cloudMeanFourFrontFarTexture.destroy();
    }
  });

  it("fades producer-covered Beer cascades in transmittance space on the actual GPU", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const atlasValues = new Uint16Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const cascade = x < 2 ? 0 : 1;
        const values = [
          10.0 / 200000.0,
          cascade === 0 ? 0.001 : 0.002,
          10.0,
          0.0,
        ];
        const offset = (y * 4 + x) * 4;
        for (let channel = 0; channel < 4; channel++) {
          atlasValues[offset + channel] = encodeFloat16(values[channel]);
        }
      }
    }
    const atlas = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 4,
        height: 4,
        arrayBufferView: atlasValues,
      },
    });
    const globeSurface = new Cartesian3(6360000.0, 0.0, 0.0);
    const globeSurfaceToOrigin = Matrix4.fromTranslation(
      Cartesian3.negate(globeSurface, new Cartesian3()),
    );
    const matrices = [
      Matrix4.clone(globeSurfaceToOrigin),
      Matrix4.clone(globeSurfaceToOrigin),
      Matrix4.clone(globeSurfaceToOrigin),
    ];
    const intervals = [
      new Cartesian2(0.0, 100.0),
      new Cartesian2(100.0, 200.0),
      new Cartesian2(0.0, 0.0),
    ];
    const hardCascadeLibrary = cloudShadowSource.replace(
      /void sceneGISCloudShadowCascadeTransition\([\s\S]*?\n\}/,
      `void sceneGISCloudShadowCascadeTransition(
    float viewDistance,
    out int firstCascade,
    out int secondCascade,
    out float secondWeight)
{
    firstCascade = sceneGISCloudShadowCascade(viewDistance);
    secondCascade = -1;
    secondWeight = 0.0;
}`,
    );
    expect(hardCascadeLibrary).not.toBe(cloudShadowSource);
    const hardCascadeTestSource = `
#define SCENEGIS_GLOBE
const float SCENEGIS_BOTTOM_RADIUS = 6360000.0;
${hardCascadeLibrary}`;
    const distances = [90.0, 99.9, 100.1, 110.0];
    const fadeHalfWidth = 12.5;
    const expectedOpticalDepth = function (viewDistance) {
      const weight = CesiumMath.clamp(
        (viewDistance - (100.0 - fadeHalfWidth)) / (2.0 * fadeHalfWidth),
        0.0,
        1.0,
      );
      return -Math.log(
        (1.0 - weight) * Math.exp(-1.0) + weight * Math.exp(-2.0),
      );
    };
    const fragmentSource = `precision highp float;
          void main() {
            vec3 position = vec3(6360000.0, 0.0, 0.0);
            out_FragColor = vec4(
              sceneGISCloudShadowOpticalDepth(position, 90.0),
              sceneGISCloudShadowOpticalDepth(position, 99.9),
              sceneGISCloudShadowOpticalDepth(position, 100.1),
              sceneGISCloudShadowOpticalDepth(position, 110.0));
          }`;
    try {
      const uniformMap = {
        u_sceneGISCloudShadowAtlas: () => atlas,
        u_sceneGISCloudShadowMatrices: () => matrices,
        u_sceneGISCloudShadowIntervals: () => intervals,
        u_sceneGISCloudShadowCascadeCount: () => 2,
        u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_X,
        u_sceneGISShadowCloudTop: () => 1010.0,
      };
      const pixel = executeHalfFloatQuad(
        [cloudShadowTestSource, fragmentSource],
        { uniformMap },
      )[0];
      const hardCascadePixel = executeHalfFloatQuad(
        [hardCascadeTestSource, fragmentSource],
        { uniformMap },
      )[0];
      for (let channel = 0; channel < distances.length; channel++) {
        expect(pixel[channel]).toEqualEpsilon(
          expectedOpticalDepth(distances[channel]),
          0.004,
        );
      }
      expect(pixel[2] - pixel[1]).toBeLessThan(0.01);
      expect(hardCascadePixel[2] - hardCascadePixel[1]).toBeGreaterThan(0.9);
    } finally {
      atlas.destroy();
    }
  });

  it("filters Globe cloud shadows in Beer space without crossing atlas tiles on the actual GPU", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const atlasValues = new Uint16Array(16 * 16 * 4);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const inFirstTile = x < 8;
        const opticalDepth = inFirstTile ? (x < 4 ? 0.0 : 4.0) : 80.0;
        const values = [
          0.0,
          1.0,
          opticalDepth,
          opticalDepth > 0.0 && opticalDepth < 80.0 ? 0.5 : 0.0,
        ];
        const offset = (y * 16 + x) * 4;
        for (let channel = 0; channel < 4; channel++) {
          atlasValues[offset + channel] = encodeFloat16(values[channel]);
        }
      }
    }
    const atlas = new Texture({
      context: scene.context,
      width: 16,
      height: 16,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 16,
        height: 16,
        arrayBufferView: atlasValues,
      },
    });
    try {
      const pixels = executeHalfFloatQuad(
        [
          cloudShadowTestSource,
          `precision highp float;
          void main() {
            float x = gl_FragCoord.x < 1.5
              ? -0.75
              : (gl_FragCoord.x < 2.5 ? -0.4375 :
                (gl_FragCoord.x < 3.5 ? 0.0 :
                  (gl_FragCoord.x < 4.5 ? 0.4375 : 1.0)));
            float opticalDepth = sceneGISCloudShadowCascadeOpticalDepth(
              vec3(x, 0.0, 0.0), 0);
            out_FragColor = vec4(
              opticalDepth,
              exp(-opticalDepth),
              0.0,
              1.0);
          }`,
        ],
        {
          width: 5,
          uniformMap: {
            u_sceneGISCloudShadowAtlas: () => atlas,
            u_sceneGISCloudShadowMatrices: () => [
              Matrix4.IDENTITY,
              Matrix4.IDENTITY,
              Matrix4.IDENTITY,
            ],
            u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_Z,
            u_sceneGISShadowCloudTop: () => 100.0,
          },
        },
      );
      expect(pixels[0][1]).toEqualEpsilon(1.0, 0.001);
      expect(pixels[1][1]).toBeLessThan(1.0);
      expect(pixels[1][1]).toBeGreaterThan(pixels[2][1]);
      expect(pixels[2][1]).toBeGreaterThan(pixels[3][1]);
      expect(pixels[4][0]).toEqualEpsilon(4.5, 0.01);
      expect(pixels[4][1]).toEqualEpsilon(Math.exp(-4.5), 0.001);

      const globalSunHeightMutationSource = cloudShadowTestSource.replace(
        `float localSunElevation = dot(
        normalize(globePosition),
        normalize(u_sceneGISShadowSunDirection));`,
        "float localSunElevation = u_sceneGISShadowSunDirection.z;",
      );
      expect(globalSunHeightMutationSource).not.toBe(cloudShadowTestSource);
      const receiverElevationFragment = `precision highp float;
          void main() {
            vec3 highReceiver = vec3(0.0, 0.0, 1.0);
            vec3 lowReceiver = vec3(0.0, 1.0, 0.0);
            out_FragColor = vec4(
              sceneGISCloudBodyShadowCascadeOpticalDepth(
                highReceiver, 0, 0.0),
              sceneGISCloudBodyShadowCascadeOpticalDepth(
                lowReceiver, 0, 0.0),
              dot(normalize(highReceiver),
                normalize(u_sceneGISShadowSunDirection)),
              dot(normalize(lowReceiver),
                normalize(u_sceneGISShadowSunDirection)));
          }`;
      const receiverElevationUniformMap = {
        u_sceneGISCloudShadowAtlas: () => atlas,
        u_sceneGISCloudShadowMatrices: () => [
          Matrix4.IDENTITY,
          Matrix4.IDENTITY,
          Matrix4.IDENTITY,
        ],
        u_sceneGISShadowSunDirection: () =>
          Cartesian3.normalize(
            new Cartesian3(0.9799, 0.0, 0.2),
            new Cartesian3(),
          ),
        u_sceneGISShadowCloudTop: () => 100.0,
      };
      const receiverElevationPixel = executeHalfFloatQuad(
        [cloudShadowTestSource, receiverElevationFragment],
        { uniformMap: receiverElevationUniformMap },
      )[0];
      const globalSunHeightMutationPixel = executeHalfFloatQuad(
        [globalSunHeightMutationSource, receiverElevationFragment],
        { uniformMap: receiverElevationUniformMap },
      )[0];
      expect(receiverElevationPixel[2]).toBeGreaterThan(0.1);
      expect(receiverElevationPixel[3]).toBeLessThan(0.1);
      expect(receiverElevationPixel[0])
        .withContext("ordinary local Sun elevation selects raw BSM")
        .not.toBe(receiverElevationPixel[1]);
      expect(globalSunHeightMutationPixel[0])
        .withContext("global Sun-z mutation ignores receiver normal")
        .toBe(globalSunHeightMutationPixel[1]);

      const sunDirection = Cartesian3.normalize(
        new Cartesian3(0.9799, 0.0, 0.2),
        new Cartesian3(),
      );
      const bottomRadius = 6360000.0;
      const cloudTop = 6000.0;
      const globePosition = new Cartesian3(bottomRadius, 100000.0, 0.0);
      const projected = Cartesian3.dot(globePosition, sunDirection);
      const virtualRadiusSquared = Cartesian3.magnitudeSquared(globePosition);
      const topRadius = bottomRadius + cloudTop;
      const exactDistance =
        -projected +
        Math.sqrt(
          projected * projected - virtualRadiusSquared + topRadius * topRadius,
        );
      const planarDistance = cloudTop / sunDirection.z;
      const distancePixel = executeHalfFloatQuad(
        [
          cloudShadowTestSource,
          `precision highp float;
          void main() {
            vec3 position = vec3(6360000.0, 100000.0, 0.0);
            float exactDistance = sceneGISCloudShadowDistanceToTop(position);
            float planarDistance = u_sceneGISShadowCloudTop /
              max(u_sceneGISShadowSunDirection.z, 1.0e-3);
            out_FragColor = vec4(
              exactDistance,
              planarDistance,
              planarDistance - exactDistance,
              1.0) / 10000.0;
          }`,
        ],
        {
          uniformMap: {
            u_sceneGISShadowSunDirection: () => sunDirection,
            u_sceneGISShadowCloudTop: () => cloudTop,
          },
        },
      )[0];
      expect(distancePixel[0]).toEqualEpsilon(exactDistance / 10000.0, 0.004);
      expect(distancePixel[1]).toEqualEpsilon(planarDistance / 10000.0, 0.004);
      expect(distancePixel[2]).toBeGreaterThan(0.1);
    } finally {
      atlas.destroy();
    }
  });

  it("renders Planar P2 Beer shadows on the real surface with fixed Z, large XY, warm history and exact atlas lifetime", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.canvas.width = 16;
    scene.canvas.height = 16;
    scene.world.baseColor = new Color(0.4, 0.4, 0.4, 1);
    effects.cloudQuality = "low";
    effects.cloudDensity = 1.0;
    effects.surfaceRadianceScale = 1;
    installSolidCloudTestTextures();
    installControlledAtmosphereTextures("planar");
    const time = JulianDate.fromIso8601("2026-06-21T12:00:00Z");
    const pipeline = effects._pipeline;
    function render(x = 200000, y = 100000, z = 500) {
      scene.camera.setView({
        destination: new Cartesian3(x, y, z),
        orientation: {
          direction: new Cartesian3(0, 0, -1),
          up: Cartesian3.UNIT_Y,
        },
      });
      environment.update(scene, time);
      effects.update(scene, time);
      scene.renderForSpecs(time);
      return readCenterPixel();
    }
    effects.showCloudShadows = false;
    const lit = render();
    scene.camera.setView({
      destination: new Cartesian3(200000, 100000, 500),
      orientation: {
        direction: new Cartesian3(0, 0.87, -0.493),
        up: new Cartesian3(0, 0.493, 0.87),
      },
    });
    environment.update(scene, time);
    effects.update(scene, time);
    scene.renderForSpecs(time);
    expect(readCenterPixel()).toEqualEpsilon(lit, 1);
    render();
    expect(scene.world.enableLighting).toBe(false);
    const record = scene.frameState._sceneGISPlanarLighting;
    expect(record.active).toBe(true);
    expect(record.cameraRelativePosition).toEqual(new Cartesian3(0, 0, 500));
    const surfaceProgram = scene.frameState.commandList.find((command) =>
      command.shaderProgram?._fragmentShaderSource.sources.some((source) =>
        source.includes("SCENEGIS_ADVANCED_LIGHTING"),
      ),
    ).shaderProgram;
    const shadow = pipeline._cloudShadowPass._atlas;
    const producer = spyOn(shadow.command, "execute").and.callThrough();
    const resolve = spyOn(shadow.resolveCommand, "execute").and.callThrough();
    effects.showCloudShadows = true;
    const dark = render();
    expect(dark[0]).toBeLessThan(lit[0]);
    expect(dark[0]).toBeGreaterThan(0);
    expect(producer).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledTimes(1);
    // Direct scene renders may share a lighting publication. The completed
    // output is now the read atlas, so another shadow resolve would alias it.
    scene.renderForSpecs(time);
    expect(producer).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(pipeline._cloudShadowPass._atlas).toBe(shadow);

    function receiverHeights() {
      return executeHalfFloatQuad(
        [
          planarLighting.source,
          `
        void main() {
          float height = gl_FragCoord.x < 1.0 ? 0.0 : 10000.0;
          float opticalDepth = sceneGISCloudShadowOpticalDepth(vec3(0.0, 0.0, height), 500.0);
          out_FragColor = vec4(opticalDepth, exp(-opticalDepth), 0.0, 1.0);
        }`,
        ],
        {
          width: 2,
          uniformMap: planarLighting.createUniformMap(
            () => scene.frameState._sceneGISPlanarLighting,
          ),
        },
      );
    }
    const heights = receiverHeights();
    expect(heights[0][0]).toBeGreaterThan(0.1);
    expect(heights[1][0]).toBe(0);
    expect(heights[1][1]).toBe(1);
    const material = Material.fromType(Material.ColorType, {
      color: Color.RED,
    });
    scene.world.material = material;
    const styled = render();
    expect(styled[0]).toBeGreaterThan(0);
    expect(styled[1]).toBe(0);
    // Material preflight eagerly compiles both geometric and smooth variants.
    const surface = scene.world._surface;
    expect(surface._materialShaderSources.size).toBe(2);
    const priorCommands = surface._renderCommands.slice();
    const priorRecord = surface._environmentLighting;
    const samplerLimit = ContextLimits._maximumTextureImageUnits;
    try {
      ContextLimits._maximumTextureImageUnits = 2;
      const frame = {
        ...scene.frameState,
        frameNumber: scene.frameState.frameNumber + 1,
        passes: { render: true },
        commandList: [],
      };
      scene.world.beginFrame(frame);
      expect(() => scene.world.render(frame)).toThrowDeveloperError();
      expect(surface._renderCommands).toEqual(priorCommands);
      expect(surface._environmentLighting).toBe(priorRecord);
      expect(frame.commandList).toEqual([]);
    } finally {
      ContextLimits._maximumTextureImageUnits = samplerLimit;
      scene.world.material = undefined;
      material.destroy();
    }

    render(20000000, -30000000);
    expect(receiverHeights()[0][0]).toBeGreaterThan(0.1);
    effects.cloudTime = 0.5;
    render(20000001, -30000000);
    expect(shadow.historyValid).toBe(true);
    expect(pipeline._cloudShadowPass._originDelta).toEqual(
      new Cartesian3(1, 0, 0),
    );
    expect(receiverHeights()[0].every(Number.isFinite)).toBe(true);
    const velocity = executeHalfFloatQuad(
      [
        `uniform sampler2D u_velocity;
      void main() {out_FragColor = texture(u_velocity, vec2(0.25));}`,
      ],
      {
        uniformMap: {
          u_velocity: () => shadow.currentFramebuffer.getColorTexture(1),
        },
      },
    )[0];
    expect(velocity.every(Number.isFinite)).toBe(true);
    expect(Math.abs(velocity[1]) + Math.abs(velocity[2])).toBeGreaterThan(0);

    effects.cloudPreset = "cirrus";
    render();
    expect(scene.frameState._sceneGISPlanarLighting.showCloudShadows).toBe(
      false,
    );
    expect(pipeline._cloudShadowPass._atlas).toBe(shadow);
    const shadowFramebuffers = [
      shadow.currentFramebuffer,
      shadow.historyFramebuffer0,
      shadow.historyFramebuffer1,
    ].map((manager) => manager.framebuffer);
    const shadowTextures = [
      shadow.currentFramebuffer.getColorTexture(0),
      shadow.currentFramebuffer.getColorTexture(1),
      shadow.historyFramebuffer0.getColorTexture(0),
      shadow.historyFramebuffer1.getColorTexture(0),
    ];
    expect(
      shadowTextures.reduce((sum, texture) => sum + texture.sizeInBytes, 0),
    ).toBe(8388608);
    effects.enabled = false;
    expect(scene.frameState._sceneGISPlanarLighting).toBeUndefined();
    shadowFramebuffers.forEach((framebuffer) =>
      expect(framebuffer.isDestroyed()).toBe(true),
    );
    shadowTextures.forEach((texture) =>
      expect(texture.isDestroyed()).toBe(true),
    );
    scene.renderForSpecs(time);
    expect(
      scene.frameState.commandList.some(
        (command) => command.shaderProgram === surfaceProgram,
      ),
    ).toBe(false);
    expect(pipeline._resources.transmittanceTexture.isDestroyed()).toBe(false);
  }, 120000);

  it("marches controlled cloud density into the bounded Beer atlas on the actual GPU", async function () {
    await connectControlledCloudMode("globe", function () {
      const callerMoon = new Moon();
      callerMoon.textureUrl = "caller-owned-moon.webp";
      scene.moon = callerMoon;
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.canvas.width = 64;
    scene.canvas.height = 64;
    installMipSensitiveGlobeCloudTextures();
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(0.0, 0.0, 10000.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-35.0),
        roll: 0.0,
      },
    });
    effects.cloudQuality = "low";
    effects.cloudPreset = "cumulus";
    effects.cloudCoverage = 1.0;
    effects.cloudDensity = 0.001;
    const fixedTime = JulianDate.fromIso8601("2026-06-21T10:30:00Z");
    scene.frameState.time = fixedTime;
    effects._pipeline._celestialFrameNumber = undefined;
    effects.update(scene, fixedTime);
    const shadow = effects._pipeline._cloudShadowPass._atlas;
    const execute = spyOn(shadow.command, "execute").and.callThrough();
    const resolve = spyOn(shadow.resolveCommand, "execute").and.callThrough();
    scene.renderForSpecs(fixedTime);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(shadow.historyValid).toBe(true);
    const texture = shadow.outputFramebuffer.getColorTexture(0);
    const atlasPixels = readHalfTexturePixels(texture);
    let firstIndex = -1;
    let firstX = -1;
    let firstY = -1;
    let closestCenterDistance = Number.POSITIVE_INFINITY;
    for (let y = 0; y < shadow.resolution; y++) {
      for (let x = 0; x < shadow.resolution; x++) {
        const index = y * texture.width + x;
        const centerDistance =
          (x + 0.5 - shadow.resolution * 0.5) ** 2 +
          (y + 0.5 - shadow.resolution * 0.5) ** 2;
        if (
          atlasPixels[index][2] > 0.0 &&
          centerDistance < closestCenterDistance
        ) {
          firstIndex = index;
          firstX = x;
          firstY = y;
          closestCenterDistance = centerDistance;
        }
      }
    }
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    const first = atlasPixels[firstIndex];
    expect(first.every(Number.isFinite)).toBe(true);
    expect(first[0]).toBeGreaterThanOrEqual(0.0);
    expect(first[0]).toBeLessThanOrEqual(1.0);
    expect(first[1]).toBeGreaterThan(0.0);
    expect(first[2]).toBeGreaterThan(0.0);
    expect(first[2]).toBeLessThanOrEqual(80.0);
    expect(first[3]).toBeGreaterThanOrEqual(0.0);
    expect(first[3]).toBeLessThanOrEqual(80.0);

    const shadowLayerAuthoritySource = globeCloudSource.match(
      /vec4 sceneGISGlobeCloudLayerDescriptor[\s\S]*?void sceneGISGlobeCloudShadowPresetSupport\([\s\S]*?\n\}/,
    )[0];
    const shadowSupports = executeHalfFloatQuad(
      [
        shadowLayerAuthoritySource,
        `precision highp float;
        void main() {
          int preset = int(gl_FragCoord.x - 0.5);
          float supportBase;
          float supportThickness;
          sceneGISGlobeCloudShadowPresetSupport(
            preset, 1500.0, 4500.0, supportBase, supportThickness);
          out_FragColor = vec4(
            supportBase,
            supportBase + supportThickness,
            supportThickness,
            float(supportThickness > 0.0));
        }`,
      ],
      { width: 4 },
    );
    expect(shadowSupports).toEqual([
      [1500.0, 2950.0, 1450.0, 1.0],
      [1750.0, 2950.0, 1200.0, 1.0],
      [1500.0, 1500.0, 0.0, 0.0],
      [1500.0, 2950.0, 1450.0, 1.0],
    ]);

    const temporalWidth = 4;
    const temporalHeight = 4;
    const createTemporalTexture = function (values, sampler) {
      const encoded = new Uint16Array(values.length);
      for (let index = 0; index < values.length; index++) {
        encoded[index] = encodeFloat16(values[index]);
      }
      return new Texture({
        context: scene.context,
        width: temporalWidth,
        height: temporalHeight,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        sampler,
        source: {
          width: temporalWidth,
          height: temporalHeight,
          arrayBufferView: encoded,
        },
      });
    };
    const currentValues = [];
    const depthVelocityValues = [];
    const historyValues = [];
    for (let pixel = 0; pixel < temporalWidth * temporalHeight; pixel++) {
      const x = pixel % temporalWidth;
      currentValues.push(1.0 + x, 0.25, 0.5, 0.0);
      depthVelocityValues.push(0.1, -0.5, 0.0, 1.0);
      historyValues.push(1.0 + x, 0.25, 0.5, 0.0);
    }
    const currentTexture = createTemporalTexture(currentValues);
    const depthVelocityTexture = createTemporalTexture(depthVelocityValues);
    const historyTexture = createTemporalTexture(
      historyValues,
      new Sampler({
        minificationFilter: TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
      }),
    );
    const temporalUniformMap = {
      u_sceneGISCloudShadowCurrentTexture: () => currentTexture,
      u_sceneGISCloudShadowDepthVelocityTexture: () => depthVelocityTexture,
      u_sceneGISCloudShadowHistoryTexture: () => historyTexture,
      u_sceneGISCloudShadowResolution: () => 2.0,
      u_sceneGISCloudShadowCascadeCount: () => 1,
      u_sceneGISCloudShadowHistoryValid: () => true,
    };
    const nonTemporalMutationSource = cloudShadowResolveSource.replace(
      "out_FragColor = mix(history, current, 0.01);",
      "out_FragColor = current;",
    );
    expect(nonTemporalMutationSource).not.toBe(cloudShadowResolveSource);
    const temporalPixels = executeHalfFloatQuad([cloudShadowResolveSource], {
      width: temporalWidth,
      height: temporalHeight,
      uniformMap: temporalUniformMap,
    });
    const nonTemporalPixels = executeHalfFloatQuad(
      [nonTemporalMutationSource],
      {
        width: temporalWidth,
        height: temporalHeight,
        uniformMap: temporalUniformMap,
      },
    );
    const sameUvHistoryMutationSource = cloudShadowResolveSource.replace(
      `vec2 previousLocalUv = currentLocalUv -
        closest.gb / u_sceneGISCloudShadowResolution;`,
      "vec2 previousLocalUv = currentLocalUv;",
    );
    expect(sameUvHistoryMutationSource).not.toBe(cloudShadowResolveSource);
    const sameUvHistoryMutationPixels = executeHalfFloatQuad(
      [sameUvHistoryMutationSource],
      {
        width: temporalWidth,
        height: temporalHeight,
        uniformMap: temporalUniformMap,
      },
    );
    expect(temporalPixels[0][0])
      .withContext("reprojected neighborhood-clipped BSM history")
      .toBeGreaterThan(nonTemporalPixels[0][0]);
    expect(nonTemporalPixels[0][0]).toBe(1.0);
    expect(temporalPixels[2]).toEqual(nonTemporalPixels[2]);
    expect(
      sameUvHistoryMutationPixels.some(
        (pixel, index) => pixel[0] !== temporalPixels[index][0],
      ),
    )
      .withContext("same-UV BSM history mutation")
      .toBe(true);
    const publishedValues = temporalPixels.flat();
    const publishedHistoryTexture = createTemporalTexture(
      publishedValues,
      new Sampler({
        minificationFilter: TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
      }),
    );
    temporalUniformMap.u_sceneGISCloudShadowHistoryTexture = () =>
      publishedHistoryTexture;
    const secondPublication = executeHalfFloatQuad([cloudShadowResolveSource], {
      width: temporalWidth,
      height: temporalHeight,
      uniformMap: temporalUniformMap,
    });
    expect(secondPublication[0][0]).toBeGreaterThan(nonTemporalPixels[0][0]);
    temporalUniformMap.u_sceneGISCloudShadowHistoryValid = () => false;
    const cutPublication = executeHalfFloatQuad([cloudShadowResolveSource], {
      width: temporalWidth,
      height: temporalHeight,
      uniformMap: temporalUniformMap,
    });
    expect(cutPublication).toEqual(nonTemporalPixels);

    const tileCurrentValues = [];
    const tileDepthVelocityValues = [];
    const tileHistoryValues = [];
    for (let pixel = 0; pixel < temporalWidth * temporalHeight; pixel++) {
      const x = pixel % temporalWidth;
      // Texture source rows are flipped by the renderer upload path. Repeat
      // the controlled horizontal tile boundary in both atlas rows so the
      // resolve assertion is independent of framebuffer row orientation.
      const firstTile = x < 2;
      tileCurrentValues.push(firstTile && x === 1 ? 80.0 : 0.0, 0.0, 0.0, 0.0);
      tileDepthVelocityValues.push(
        firstTile ? (x === 1 ? 0.01 : 0.1) : 1.0,
        firstTile && x === 1 ? -0.25 : 0.0,
        0.0,
        firstTile ? 1.0 : 0.0,
      );
      tileHistoryValues.push(firstTile ? 8.0 : 40.0, 0.0, 0.0, 0.0);
    }
    const tileCurrentTexture = createTemporalTexture(tileCurrentValues);
    const tileDepthVelocityTexture = createTemporalTexture(
      tileDepthVelocityValues,
    );
    const tileHistoryTexture = createTemporalTexture(
      tileHistoryValues,
      new Sampler({
        minificationFilter: TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
      }),
    );
    const tileUniformMap = {
      ...temporalUniformMap,
      u_sceneGISCloudShadowCurrentTexture: () => tileCurrentTexture,
      u_sceneGISCloudShadowDepthVelocityTexture: () => tileDepthVelocityTexture,
      u_sceneGISCloudShadowHistoryTexture: () => tileHistoryTexture,
      u_sceneGISCloudShadowHistoryValid: () => true,
    };
    const tileCurrentPixels = readHalfTexturePixels(tileCurrentTexture);
    const tileDepthVelocityPixels = readHalfTexturePixels(
      tileDepthVelocityTexture,
    );
    expect(tileCurrentPixels[1][0]).toBe(80.0);
    expect(tileDepthVelocityPixels[1][3]).toBe(1.0);
    const unclampedTileMutation = cloudShadowResolveSource.replace(
      / {4}vec2 tileHalfTexel =[\s\S]*?vec2\(1\.0\) - tileHalfTexel\);\n/,
      "",
    );
    expect(unclampedTileMutation).not.toBe(cloudShadowResolveSource);
    const tileIsolated = executeHalfFloatQuad([cloudShadowResolveSource], {
      width: temporalWidth,
      height: temporalHeight,
      uniformMap: tileUniformMap,
    });
    const tileBleedMutation = executeHalfFloatQuad([unclampedTileMutation], {
      width: temporalWidth,
      height: temporalHeight,
      uniformMap: tileUniformMap,
    });
    expect(tileIsolated[1][0])
      .withContext(
        `history remains inside the selected atlas tile: ${JSON.stringify({
          isolated: tileIsolated[1],
          mutation: tileBleedMutation[1],
          current: tileCurrentPixels[1],
          depthVelocity: tileDepthVelocityPixels[1],
        })}`,
      )
      .toBeLessThan(tileBleedMutation[1][0]);
    currentTexture.destroy();
    depthVelocityTexture.destroy();
    historyTexture.destroy();
    publishedHistoryTexture.destroy();
    tileCurrentTexture.destroy();
    tileDepthVelocityTexture.destroy();
    tileHistoryTexture.destroy();

    const virtualCameraPosition = function () {
      const cameraPosition = effects._pipeline._frame.cameraPosition;
      const surface = Ellipsoid.WGS84.scaleToGeodeticSurface(
        cameraPosition,
        new Cartesian3(),
      );
      const normal = Ellipsoid.WGS84.geodeticSurfaceNormal(
        surface,
        new Cartesian3(),
      );
      const height = Cartesian3.dot(
        Cartesian3.subtract(cameraPosition, surface, new Cartesian3()),
        normal,
      );
      return Cartesian3.multiplyByScalar(
        normal,
        6360000.0 + height,
        new Cartesian3(),
      );
    };
    const receiverClipX = ((firstX + 0.5) / shadow.resolution) * 2.0 - 1.0;
    const receiverClipY = ((firstY + 0.5) / shadow.resolution) * 2.0 - 1.0;
    const producerRayOrigin = Matrix4.multiplyByPoint(
      effects._pipeline._cloudShadowPass._inverseMatrices[0],
      new Cartesian3(receiverClipX, receiverClipY, -1.0),
      new Cartesian3(),
    );
    const producerRayDirection =
      effects._pipeline._cloudShadowPass._rayDirectionWorld;
    const receiverQuadraticB =
      2.0 * Cartesian3.dot(producerRayOrigin, producerRayDirection);
    const receiverQuadraticC =
      Cartesian3.magnitudeSquared(producerRayOrigin) - 6360000.0 ** 2;
    const receiverDiscriminant =
      receiverQuadraticB * receiverQuadraticB - 4.0 * receiverQuadraticC;
    expect(receiverDiscriminant).toBeGreaterThanOrEqual(0.0);
    const receiverGroundDistance =
      (-receiverQuadraticB - Math.sqrt(receiverDiscriminant)) * 0.5;
    expect(receiverGroundDistance).toBeGreaterThan(0.0);
    const fixedReceiver = Cartesian3.add(
      producerRayOrigin,
      Cartesian3.multiplyByScalar(
        producerRayDirection,
        receiverGroundDistance,
        new Cartesian3(),
      ),
      new Cartesian3(),
    );
    const projectedReceiver = Matrix4.multiplyByPoint(
      effects._pipeline._cloudShadowPass._matrices[0],
      fixedReceiver,
      new Cartesian3(),
    );
    expect(Math.abs(projectedReceiver.x)).toBeLessThanOrEqual(1.0);
    expect(Math.abs(projectedReceiver.y)).toBeLessThanOrEqual(1.0);
    const receiverViewDepth = function () {
      return Math.max(
        Cartesian3.dot(
          Cartesian3.subtract(
            fixedReceiver,
            virtualCameraPosition(),
            new Cartesian3(),
          ),
          effects._pipeline._frame.cameraDirection,
        ),
        0.0,
      );
    };
    const receiverFragmentSource = `precision highp float;
        uniform vec3 u_testReceiver;
        uniform float u_testViewDepth;
        uniform float u_testMutationViewDepth;
        uniform float u_testMutationEuclideanDepth;
        void main() {
          float opticalDepth = sceneGISCloudShadowOpticalDepth(
            u_testReceiver, u_testViewDepth);
          out_FragColor = vec4(
            opticalDepth,
            exp(-opticalDepth),
            float(sceneGISCloudShadowCascade(u_testViewDepth)),
            float(sceneGISCloudShadowCascade(u_testMutationEuclideanDepth)));
        }`;
    let receiverAtlasTexture = shadow.outputFramebuffer.getColorTexture(0);
    let receiverCloudTop =
      effects._pipeline._uniformMap.u_sceneGISShadowCloudTop();
    const receiverOverride = { value: undefined };
    const receiverViewDepthOverride = { value: undefined };
    const receiverUniformMap = {
      u_sceneGISCloudShadowAtlas: () => receiverAtlasTexture,
      u_sceneGISCloudShadowMatrices: () =>
        effects._pipeline._cloudShadowPass._matrices,
      u_sceneGISCloudShadowIntervals: () =>
        effects._pipeline._cloudShadowPass._intervals,
      u_sceneGISCloudShadowCascadeCount: () =>
        effects._pipeline._cloudShadowPass._cascadeCount,
      u_sceneGISShadowSunDirection: () =>
        effects._pipeline._primaryLightDirection,
      u_sceneGISPrimaryLightDirection: () =>
        effects._pipeline._primaryLightDirection,
      u_sceneGISActualSunDirection: () => effects._pipeline._sunDirection,
      u_sceneGISPrimaryLightScale: () => Cartesian3.ONE,
      u_sceneGISShadowCloudTop: () => receiverCloudTop,
      u_testReceiver: () => receiverOverride.value ?? fixedReceiver,
      u_testViewDepth: () =>
        receiverViewDepthOverride.value !== undefined
          ? receiverViewDepthOverride.value()
          : receiverViewDepth(),
      u_testMutationViewDepth: () =>
        effects._pipeline._cloudShadowPass._intervals[0].y * 0.9,
      u_testMutationEuclideanDepth: () =>
        effects._pipeline._cloudShadowPass._intervals[0].y * 1.8,
    };
    const receiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      {
        uniformMap: receiverUniformMap,
      },
    )[0];
    expect(receiverPixel.slice(0, 2).every(Number.isFinite)).toBe(true);
    expect(receiverPixel[2]).toBe(
      effects._pipeline._uniformMap.u_sceneGISCloudShadowCascadeCount() > 1 &&
        receiverViewDepth() > effects._pipeline._cloudShadowPass._intervals[0].y
        ? 1.0
        : 0.0,
    );
    expect(receiverPixel[3])
      .withContext("Euclidean cascade selection mutation")
      .not.toBe(receiverPixel[2]);
    const originalReceiverOpticalDepth = receiverPixel[0];
    expect(originalReceiverOpticalDepth).toBeGreaterThan(0.0);
    const receiverWindow = SceneTransforms.worldToWindowCoordinates(
      scene,
      fixedReceiver,
      new Cartesian2(),
    );
    expect(receiverWindow.x).toBeGreaterThanOrEqual(0.0);
    expect(receiverWindow.x).toBeLessThanOrEqual(scene.canvas.clientWidth);
    expect(receiverWindow.y).toBeGreaterThanOrEqual(0.0);
    expect(receiverWindow.y).toBeLessThanOrEqual(scene.canvas.clientHeight);
    receiverAtlasTexture = shadow.currentFramebuffer.getColorTexture(0);
    const producerReceiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    receiverAtlasTexture = shadow.outputFramebuffer.getColorTexture(0);
    expect(producerReceiverPixel[0])
      .withContext("current-frame BSM producer reaches the fixed receiver")
      .toBeGreaterThan(0.0);
    const surfaceReceiverFragment = `precision highp float;
        uniform vec3 u_testReceiverEcef;
        uniform vec3 u_testReceiverNormal;
        void main() {
          out_FragColor = vec4(sceneGISGlobeSurfaceLighting(
            vec3(0.5),
            u_testReceiverEcef,
            u_testReceiverNormal, vec3(0.0), 0.0), 1.0);
        }`;
    const surfaceReceiverDefines = [
      "SCENEGIS_GLOBE",
      "COMBINED_SCATTERING_TEXTURES",
      "TRANSMITTANCE_TEXTURE_WIDTH 256",
      "TRANSMITTANCE_TEXTURE_HEIGHT 64",
      "SCATTERING_TEXTURE_R_SIZE 32",
      "SCATTERING_TEXTURE_MU_SIZE 128",
      "SCATTERING_TEXTURE_MU_S_SIZE 32",
      "SCATTERING_TEXTURE_NU_SIZE 8",
      "IRRADIANCE_TEXTURE_WIDTH 64",
      "IRRADIANCE_TEXTURE_HEIGHT 16",
    ];
    const surfaceReceiverUniformMap = {
      ...receiverUniformMap,
      u_sceneGISTransmittanceTexture: () =>
        effects._pipeline._resources.transmittanceTexture,
      u_sceneGISIrradianceTexture: () =>
        effects._pipeline._resources.irradianceTexture,
      u_sceneGISShowCloudShadows: () => true,
      u_surfaceRadianceScale: () => effects.surfaceRadianceScale,
      u_testReceiverEcef: () => surfaceReceiverEcef,
      u_testReceiverNormal: () => surfaceReceiverNormal,
    };
    const fixedReceiverNormal = Cartesian3.normalize(
      fixedReceiver,
      new Cartesian3(),
    );
    let surfaceReceiverEcef = Cartesian3.fromRadians(
      Math.atan2(fixedReceiverNormal.y, fixedReceiverNormal.x),
      Math.asin(fixedReceiverNormal.z),
      Cartesian3.magnitude(fixedReceiver) - 6360000.0,
      Ellipsoid.WGS84,
      new Cartesian3(),
    );
    let surfaceReceiverNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
      surfaceReceiverEcef,
      new Cartesian3(),
    );
    const renderSurfaceReceiver = function () {
      return executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          globeSurfaceLightingSource,
          surfaceReceiverFragment,
        ],
        {
          defines: surfaceReceiverDefines,
          uniformMap: surfaceReceiverUniformMap,
        },
      )[0];
    };
    receiverAtlasTexture = shadow.outputFramebuffer.getColorTexture(0);
    const originalSurfaceReceiver = renderSurfaceReceiver();
    const legacyReceiverCloudTop =
      effects._pipeline._frame.baseHeight +
      effects.cloudBaseHeight +
      effects.cloudThickness;
    receiverCloudTop = legacyReceiverCloudTop;
    const legacyOriginalReceiver = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    const legacyOriginalSurfaceReceiver = renderSurfaceReceiver();
    receiverCloudTop = effects._pipeline._cloudShadowPass._cloudSupport.y;
    const wrongReceiverFragmentSource = receiverFragmentSource.replace(
      "u_testReceiver, u_testViewDepth",
      "u_testReceiver + vec3(50000.0, 0.0, 0.0), u_testViewDepth",
    );
    expect(wrongReceiverFragmentSource).not.toBe(receiverFragmentSource);
    const wrongReceiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, wrongReceiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    expect(Math.abs(wrongReceiverPixel[0] - originalReceiverOpticalDepth))
      .withContext("wrong receiver ECEF coordinate mutation")
      .toBeGreaterThan(0.001);

    const transitionNearDepth =
      effects._pipeline._cloudShadowPass._intervals[0].y * 0.5;
    const transitionFarDepth =
      effects._pipeline._cloudShadowPass._intervals[0].y * 1.8;
    const transitionDirection = Cartesian3.clone(
      effects._pipeline._frame.cameraDirection,
      new Cartesian3(),
    );
    const setReceiverViewDepth = function (viewDepth) {
      const destination = Cartesian3.subtract(
        fixedReceiver,
        Cartesian3.multiplyByScalar(
          transitionDirection,
          viewDepth,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      const surfaceNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
        destination,
        new Cartesian3(),
      );
      let right = Cartesian3.cross(
        transitionDirection,
        surfaceNormal,
        new Cartesian3(),
      );
      if (Cartesian3.magnitudeSquared(right) < CesiumMath.EPSILON12) {
        right = Cartesian3.clone(Cartesian3.UNIT_X, right);
      } else {
        Cartesian3.normalize(right, right);
      }
      const up = Cartesian3.normalize(
        Cartesian3.cross(right, transitionDirection, new Cartesian3()),
        new Cartesian3(),
      );
      scene.camera.setView({
        destination,
        orientation: {
          direction: transitionDirection,
          up,
        },
      });
      effects.update(scene, fixedTime);
      scene.renderForSpecs(fixedTime);
    };
    for (const cascade of [0, 1]) {
      const transitionClip = Matrix4.multiplyByPoint(
        effects._pipeline._cloudShadowPass._matrices[cascade],
        fixedReceiver,
        new Cartesian3(),
      );
      expect(Math.abs(transitionClip.x))
        .withContext(`cascade ${cascade} producer-covered transition x`)
        .toBeLessThanOrEqual(1.0);
      expect(Math.abs(transitionClip.y))
        .withContext(`cascade ${cascade} producer-covered transition y`)
        .toBeLessThanOrEqual(1.0);
    }
    setReceiverViewDepth(transitionNearDepth);
    const transitionNearPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    setReceiverViewDepth(transitionFarDepth);
    const transitionFarPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    expect(transitionNearPixel[2]).toBe(0.0);
    expect(transitionFarPixel[2]).toBe(1.0);
    const transitionTexelFootprint =
      (2.0 * effects._pipeline._cloudShadowPass._halfSizes[1].x) /
      shadow.resolution;
    const receiverRadius = Cartesian3.magnitude(fixedReceiver);
    const shadowTopRadius =
      effects._pipeline._uniformMap.u_sceneGISShadowCloudTop();
    const shadowRayDirection = effects._pipeline._primaryLightDirection;
    const shadowB = Cartesian3.dot(fixedReceiver, shadowRayDirection);
    const shadowC = receiverRadius * receiverRadius - shadowTopRadius ** 2;
    const shadowDistanceToTop = Math.max(
      -shadowB + Math.sqrt(Math.max(shadowB * shadowB - shadowC, 0.0)),
      0.0,
    );
    const structuredShadowStep = CesiumMath.clamp(
      shadowDistanceToTop / 25.0,
      100.0,
      1000.0,
    );
    const transitionTolerance =
      effects.cloudDensity * (transitionTexelFootprint + structuredShadowStep) +
      Math.max(Math.abs(transitionNearPixel[0]), 1.0) / 1024.0;
    const fixedReceiverAtlasTolerance = transitionTolerance;
    expect(transitionFarPixel[0])
      .withContext("producer-covered cascade transition Beer OD")
      .toEqualEpsilon(transitionNearPixel[0], transitionTolerance);
    scene.camera.lookRight(CesiumMath.toRadians(15.0));
    effects.update(scene, fixedTime);
    expect(shadow.historyValid).toBe(true);
    scene.renderForSpecs(fixedTime);
    expect(shadow.historyReadIndex).toBe(shadow.historyWriteIndex);
    const rotatedReceiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    expect(rotatedReceiverPixel[0]).toEqualEpsilon(
      originalReceiverOpticalDepth,
      fixedReceiverAtlasTolerance,
    );

    const previousOrbitDirection = Cartesian3.clone(
      effects._pipeline._frame.cameraDirection,
      new Cartesian3(),
    );
    const orbitDestination = Cartesian3.add(
      effects._pipeline._frame.cameraPosition,
      Cartesian3.multiplyByScalar(
        effects._pipeline._frame.cameraRight,
        1000.0,
        new Cartesian3(),
      ),
      new Cartesian3(),
    );
    const orbitDirection = Cartesian3.normalize(
      Cartesian3.subtract(fixedReceiver, orbitDestination, new Cartesian3()),
      new Cartesian3(),
    );
    const orbitSurfaceNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
      orbitDestination,
      new Cartesian3(),
    );
    const orbitRight = Cartesian3.normalize(
      Cartesian3.cross(orbitDirection, orbitSurfaceNormal, new Cartesian3()),
      new Cartesian3(),
    );
    const orbitUp = Cartesian3.normalize(
      Cartesian3.cross(orbitRight, orbitDirection, new Cartesian3()),
      new Cartesian3(),
    );
    scene.camera.setView({
      destination: orbitDestination,
      orientation: {
        direction: orbitDirection,
        up: orbitUp,
      },
    });
    effects.update(scene, fixedTime);
    expect(
      Cartesian3.dot(
        previousOrbitDirection,
        effects._pipeline._frame.cameraDirection,
      ),
    )
      .withContext("substantial rotation exceeds the former global cut")
      .toBeLessThan(0.984807753);
    expect(shadow.historyValid)
      .withContext("ECEF reprojection remains available through rotation")
      .toBe(true);
    const previousReceiverClip = Matrix4.multiplyByPoint(
      effects._pipeline._cloudShadowPass._previousMatrices[0],
      fixedReceiver,
      new Cartesian3(),
    );
    const currentReceiverClip = Matrix4.multiplyByPoint(
      effects._pipeline._cloudShadowPass._matrices[0],
      fixedReceiver,
      new Cartesian3(),
    );
    const previousReceiverTexel = Math.floor(
      (previousReceiverClip.x * 0.5 + 0.5) * shadow.resolution,
    );
    const currentReceiverTexel = Math.floor(
      (currentReceiverClip.x * 0.5 + 0.5) * shadow.resolution,
    );
    expect(Math.abs(previousReceiverClip.x)).toBeLessThanOrEqual(1.0);
    expect(Math.abs(currentReceiverClip.x)).toBeLessThanOrEqual(1.0);
    expect(currentReceiverTexel)
      .withContext("fixed ECEF receiver crosses atlas texels")
      .not.toBe(previousReceiverTexel);
    scene.renderForSpecs(fixedTime);
    const orbitedReceiverWindow = SceneTransforms.worldToWindowCoordinates(
      scene,
      fixedReceiver,
      new Cartesian2(),
    );
    expect(orbitedReceiverWindow.x).toBeGreaterThanOrEqual(0.0);
    expect(orbitedReceiverWindow.x).toBeLessThanOrEqual(
      scene.canvas.clientWidth,
    );
    expect(orbitedReceiverWindow.y).toBeGreaterThanOrEqual(0.0);
    expect(orbitedReceiverWindow.y).toBeLessThanOrEqual(
      scene.canvas.clientHeight,
    );
    const orbitedReceiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    receiverAtlasTexture = shadow.currentFramebuffer.getColorTexture(0);
    const orbitedRawReceiverPixel = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    receiverAtlasTexture = shadow.outputFramebuffer.getColorTexture(0);
    const orbitedSurfaceReceiver = renderSurfaceReceiver();
    receiverCloudTop = legacyReceiverCloudTop;
    const legacyOrbitedReceiver = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    const legacyOrbitedSurfaceReceiver = renderSurfaceReceiver();
    receiverCloudTop = effects._pipeline._cloudShadowPass._cloudSupport.y;
    const receiverTexelFootprint =
      (2.0 * effects._pipeline._cloudShadowPass._halfSizes[0].x) /
      shadow.resolution;
    const receiverBinary16Tolerance =
      Math.max(Math.abs(originalReceiverOpticalDepth), 1.0) / 1024.0;
    const receiverOpticalDepthTolerance =
      effects.cloudDensity * (receiverTexelFootprint + structuredShadowStep) +
      receiverBinary16Tolerance;
    expect(orbitedReceiverPixel[0]).toEqualEpsilon(
      rotatedReceiverPixel[0],
      receiverOpticalDepthTolerance,
    );
    const pitchWitness = {
      raw: [producerReceiverPixel[0], orbitedRawReceiverPixel[0]],
      resolved: [originalReceiverOpticalDepth, orbitedReceiverPixel[0]],
      surface: [originalSurfaceReceiver, orbitedSurfaceReceiver],
      legacyResolved: [legacyOriginalReceiver[0], legacyOrbitedReceiver[0]],
      legacySurface: [
        legacyOriginalSurfaceReceiver,
        legacyOrbitedSurfaceReceiver,
      ],
      window: [receiverWindow, orbitedReceiverWindow],
    };
    expect(Math.abs(orbitedRawReceiverPixel[0] - producerReceiverPixel[0]))
      .withContext(
        `fixed-ECEF raw BSM pitch witness ${JSON.stringify(pitchWitness)}`,
      )
      .toBeLessThanOrEqual(receiverOpticalDepthTolerance);
    expect(Math.abs(orbitedReceiverPixel[0] - originalReceiverOpticalDepth))
      .withContext(
        `fixed-ECEF resolved BSM pitch witness ${JSON.stringify(pitchWitness)}`,
      )
      .toBeLessThanOrEqual(receiverOpticalDepthTolerance);
    expect(
      [...originalSurfaceReceiver, ...orbitedSurfaceReceiver].every(
        Number.isFinite,
      ),
    )
      .withContext(`finite surface witness ${JSON.stringify(pitchWitness)}`)
      .toBe(true);

    scene.camera.moveRight(30000.0);
    effects.update(scene, fixedTime);
    expect(shadow.historyValid)
      .withContext("camera cut rejects BSM history before sampling")
      .toBe(false);
    scene.renderForSpecs(fixedTime);

    effects.cloudCoverage = 0.75;
    effects.update(scene, fixedTime);
    expect(shadow.historyValid)
      .withContext("BSM material changes invalidate history")
      .toBe(false);

    const structuredScheduleFragment = `precision highp float;
        void main() {
          float period = sceneGISCloudShadowStructuredSamplePeriod(
            100000.0, 50);
          float distance = sceneGISCloudShadowTemporalRayDistance(
            750.0, 1200.0, 0.25);
          out_FragColor = vec4(period, distance, 0.0, 1.0);
        }`;
    const legacyStructuredShadowSource = cloudShadowTestSource
      .replace(
        /float sceneGISCloudShadowStructuredSamplePeriod\([\s\S]*?\n\}/,
        `float sceneGISCloudShadowStructuredSamplePeriod(
    float maximumRayDistance,
    int iterations)
{
    return maximumRayDistance / float(max(iterations, 1));
}`,
      )
      .replace(
        /float sceneGISCloudShadowTemporalRayDistance\([\s\S]*?\n\}/,
        `float sceneGISCloudShadowTemporalRayDistance(
    float structuredDistance,
    float stepSize,
    float jitter)
{
    return structuredDistance;
}`,
      );
    expect(legacyStructuredShadowSource).not.toBe(cloudShadowTestSource);
    const structuredSchedule = executeHalfFloatQuad(
      [cloudShadowTestSource, structuredScheduleFragment],
      {},
    )[0];
    const legacyStructuredSchedule = executeHalfFloatQuad(
      [legacyStructuredShadowSource, structuredScheduleFragment],
      {},
    )[0];
    expect(structuredSchedule[0]).toBe(1000.0);
    expect(structuredSchedule[1]).toBe(450.0);
    expect(legacyStructuredSchedule[0]).toBe(2000.0);
    expect(legacyStructuredSchedule[1]).toBe(750.0);

    const wrongProducerCoordinateSource = cloudShadowFragmentSource.replace(
      / {12}globePosition,\n {12}globeOffset,\n {12}u_cloudOffset,/,
      `            globePosition + vec3(50000.0, 0.0, 0.0),
            globeOffset,
            u_cloudOffset,`,
    );
    const legacyStructuredProducerSource = cloudShadowFragmentSource
      .replace(
        /float samplePeriod = sceneGISCloudShadowStructuredSamplePeriod\([\s\S]*?u_sceneGISShadowSteps\);/,
        `float samplePeriod = segmentLength /
        float(max(u_sceneGISShadowSteps, 1));`,
      )
      .replace(
        /stepOffset = sceneGISCloudShadowTemporalRayDistance\([\s\S]*?jitter\);/,
        "stepOffset = stepOffset;",
      );
    const allVisualLayersGlobeSource = globeCloudSource.replace(
      /bool sceneGISGlobeCloudLayerCastsShadow\([\s\S]*?\n\}/,
      `bool sceneGISGlobeCloudLayerCastsShadow(int preset, int layer)
{
    return true;
}`,
    );
    expect(wrongProducerCoordinateSource).not.toBe(cloudShadowFragmentSource);
    expect(legacyStructuredProducerSource).not.toBe(cloudShadowFragmentSource);
    expect(allVisualLayersGlobeSource).not.toBe(globeCloudSource);
    expect(globeShapeDetailLodMutationSource).not.toBe(globeCloudSource);
    const wrongProducerCoordinateProgram =
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        wrongProducerCoordinateSource,
        true,
      );
    const legacyStructuredProducerProgram =
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        legacyStructuredProducerSource,
        true,
      );
    const shapeDetailLodProducerProgram =
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudShadowFragmentSource,
        true,
        undefined,
        cloudSource,
        globeShapeDetailLodMutationSource,
      );
    const allVisualLayersProducerProgram =
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudShadowFragmentSource,
        true,
        undefined,
        cloudSource,
        allVisualLayersGlobeSource,
      );
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(0.0, 0.0, 10000.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-35.0),
        roll: 0.0,
      },
    });
    effects.cloudPreset = "cumulus";
    effects.cloudCoverage = 1.0;
    effects.cloudDensity = 0.001;
    effects.update(scene, fixedTime);
    scene.renderForSpecs(fixedTime);
    const productWorldShadowProgram = shadow.command.shaderProgram;
    const originalShapeTexture = effects._pipeline._resources.cloudShapeTexture;
    const originalDetailTexture =
      effects._pipeline._resources.cloudDetailTexture;
    const mippedShapeTexture = createMipWitnessTexture(true, false);
    const mippedDetailTexture = createMipWitnessTexture(true, true);
    const renderCurrentShadow = function (
      program,
      shapeTexture,
      detailTexture,
    ) {
      shadow.command.shaderProgram = program;
      effects._pipeline._resources.cloudShapeTexture = shapeTexture;
      effects._pipeline._resources.cloudDetailTexture = detailTexture;
      shadow.clearCommand.framebuffer = shadow.currentFramebuffer.framebuffer;
      shadow.clearCommand.execute(
        scene.context,
        effects._pipeline._cloudShadowPass._passState,
      );
      shadow.command.framebuffer = shadow.currentFramebuffer.framebuffer;
      const viewport = effects._pipeline._cloudShadowPass._passState.viewport;
      for (
        let cascade = 0;
        cascade < effects._pipeline._cloudShadowPass._cascadeCount;
        cascade++
      ) {
        effects._pipeline._cloudShadowPass._cascadeIndex = cascade;
        viewport.x = (cascade % 2) * shadow.resolution;
        viewport.y = Math.floor(cascade / 2) * shadow.resolution;
        viewport.width = shadow.resolution;
        viewport.height = shadow.resolution;
        shadow.command.execute(
          scene.context,
          effects._pipeline._cloudShadowPass._passState,
        );
      }
      return readHalfTextureRawBits(
        shadow.currentFramebuffer.getColorTexture(0),
      );
    };
    const productWorldShadow = renderCurrentShadow(
      productWorldShadowProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    const wrongProducerWorldShadow = renderCurrentShadow(
      wrongProducerCoordinateProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    const legacyStructuredWorldShadow = renderCurrentShadow(
      legacyStructuredProducerProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    const mippedShapeDetailWorldShadow = renderCurrentShadow(
      shapeDetailLodProducerProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    effects.cloudPreset = "mixed";
    effects.cloudCoverage = 1.0;
    effects.update(scene, fixedTime);
    scene.renderForSpecs(fixedTime);
    const expectedShadowBottom =
      effects._pipeline._frame.baseHeight + effects.cloudBaseHeight;
    const expectedShadowTop = expectedShadowBottom + 1450.0;
    expect(effects._pipeline._cloudShadowPass._cloudSupport.x).toBe(
      expectedShadowBottom,
    );
    expect(effects._pipeline._cloudShadowPass._cloudSupport.y).toBe(
      expectedShadowTop,
    );
    expect(effects._pipeline._globeLightingRecord.cloudTop).toBe(
      expectedShadowTop,
    );
    const mixedLowOnlyShadow = renderCurrentShadow(
      productWorldShadowProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    const mixedAllVisualLayersShadow = renderCurrentShadow(
      allVisualLayersProducerProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    expect(
      mixedAllVisualLayersShadow.some(
        (value, index) => value !== mixedLowOnlyShadow[index],
      ),
    )
      .withContext("mixed BSM excludes the visual-only high layer")
      .toBe(true);
    renderCurrentShadow(
      productWorldShadowProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    receiverAtlasTexture = shadow.currentFramebuffer.getColorTexture(0);
    receiverCloudTop = expectedShadowTop;
    const mixedReceiver = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    receiverCloudTop = expectedShadowBottom + effects.cloudThickness;
    const legacyTopReceiver = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverFragmentSource],
      { uniformMap: receiverUniformMap },
    )[0];
    const receiverTopDistanceFragment = `precision highp float;
        uniform vec3 u_testReceiver;
        void main() {
          float distanceToTop = sceneGISCloudShadowDistanceToTop(
            u_testReceiver);
          out_FragColor = vec4(distanceToTop, 0.0, 0.0, 1.0);
        }`;
    receiverCloudTop = expectedShadowTop;
    const mixedTopDistance = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverTopDistanceFragment],
      { uniformMap: receiverUniformMap },
    )[0];
    receiverCloudTop = expectedShadowBottom + effects.cloudThickness;
    const legacyTopDistance = executeHalfFloatQuad(
      [cloudShadowTestSource, receiverTopDistanceFragment],
      { uniformMap: receiverUniformMap },
    )[0];
    expect(legacyTopDistance[0])
      .withContext(
        `legacy base-plus-thickness receiver top ${JSON.stringify({ mixedReceiver, legacyTopReceiver })}`,
      )
      .toBeGreaterThan(mixedTopDistance[0]);
    receiverCloudTop = expectedShadowTop;
    receiverAtlasTexture = shadow.outputFramebuffer.getColorTexture(0);
    effects.cloudPreset = "cirrus";
    effects.update(scene, fixedTime);
    expect(effects._pipeline._cloudShadowPass._cloudCasterActive).toBe(false);
    expect(effects._pipeline._globeLightingRecord.showCloudShadows).toBe(false);
    expect(effects._pipeline._globeLightingRecord.showCrepuscularRays).toBe(
      false,
    );
    const cirrusShadow = renderCurrentShadow(
      productWorldShadowProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    expect(cirrusShadow.every((value, index) => index % 4 === 0 || value === 0))
      .withContext("cirrus-only preset has no BSM caster support")
      .toBe(true);
    expect(
      wrongProducerWorldShadow.some(
        (value, index) => value !== productWorldShadow[index],
      ),
    )
      .withContext("wrong producer ECEF coordinate mutation")
      .toBe(true);
    expect(
      legacyStructuredWorldShadow.some(
        (value, index) => value !== productWorldShadow[index],
      ),
    )
      .withContext("legacy uniform/no-offset structured march mutation")
      .toBe(true);
    expect(
      mippedShapeDetailWorldShadow.some(
        (value, index) => value !== productWorldShadow[index],
      ),
    )
      .withContext("BSM producer rejects shape/detail cascade LOD")
      .toBe(true);
    renderCurrentShadow(
      productWorldShadowProgram,
      mippedShapeTexture,
      mippedDetailTexture,
    );
    shadow.command.shaderProgram = productWorldShadowProgram;
    effects._pipeline._resources.cloudShapeTexture = originalShapeTexture;
    effects._pipeline._resources.cloudDetailTexture = originalDetailTexture;
    mippedShapeTexture.destroy();
    mippedDetailTexture.destroy();
    wrongProducerCoordinateProgram.destroy();
    legacyStructuredProducerProgram.destroy();
    shapeDetailLodProducerProgram.destroy();
    allVisualLayersProducerProgram.destroy();

    scene.camera.setView({
      destination: Cartesian3.fromDegrees(0.0, 0.0, 10000.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-35.0),
        roll: 0.0,
      },
    });
    effects.update(scene, fixedTime);
    scene.renderForSpecs(fixedTime);
    installCloudWeatherRamp();
    const stbnTexture = effects._pipeline._resources.cloudStbnTexture;
    const stbnValues = new Uint8Array(
      stbnTexture.width * stbnTexture.height * stbnTexture.depth,
    );
    for (let z = 0; z < stbnTexture.depth; z++) {
      const sliceOffset = z * stbnTexture.width * stbnTexture.height;
      for (let y = 0; y < stbnTexture.height; y++) {
        for (let x = 0; x < stbnTexture.width; x++) {
          stbnValues[sliceOffset + y * stbnTexture.width + x] =
            z % 2 === 0 ? 120 : 136;
        }
      }
    }
    stbnTexture.copyFrom({
      source: {
        width: stbnTexture.width,
        height: stbnTexture.height,
        depth: stbnTexture.depth,
        arrayBufferView: stbnValues,
      },
    });
    const miniColorTexture = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const miniDepthVelocityTexture = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const miniFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [miniColorTexture, miniDepthVelocityTexture],
      destroyAttachments: false,
    });
    const miniPassState = new PassState(scene.context);
    miniPassState.viewport = new BoundingRectangle(0, 0, 4, 4);
    const originalShadowFramebuffer = shadow.command.framebuffer;
    const originalShadowStepsUniform =
      effects._pipeline._uniformMap.u_sceneGISShadowSteps;
    const originalShadowResolutionUniform =
      effects._pipeline._uniformMap.u_sceneGISCloudShadowResolution;
    const originalShadowInverseMatricesUniform =
      effects._pipeline._uniformMap.u_sceneGISCloudShadowInverseMatrices;
    const originalShadowPreviousMatricesUniform =
      effects._pipeline._uniformMap.u_sceneGISCloudShadowPreviousMatrices;
    const originalStbnSliceUniform =
      effects._pipeline._uniformMap.u_cloudStbnSlice;
    let controlledStbnSlice = 0.5 / stbnTexture.depth;
    effects._pipeline._uniformMap.u_sceneGISShadowSteps = () => 25;
    effects._pipeline._uniformMap.u_sceneGISCloudShadowResolution = () => 2.0;
    const miniClipTransform = Matrix4.fromRowMajorArray([
      0.001, 0.0, 0.0, 0.0, 0.0, 0.001, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
      0.0, 1.0,
    ]);
    const miniInverseMatrix = Matrix4.multiply(
      effects._pipeline._cloudShadowPass._inverseMatrices[0],
      miniClipTransform,
      new Matrix4(),
    );
    const miniMatrix = Matrix4.inverse(miniInverseMatrix, new Matrix4());
    const miniInverseMatrices = [
      miniInverseMatrix,
      miniInverseMatrix,
      miniInverseMatrix,
    ];
    const miniMatrices = [miniMatrix, miniMatrix, miniMatrix];
    effects._pipeline._uniformMap.u_sceneGISCloudShadowInverseMatrices = () =>
      miniInverseMatrices;
    effects._pipeline._uniformMap.u_sceneGISCloudShadowPreviousMatrices = () =>
      miniMatrices;
    effects._pipeline._uniformMap.u_cloudStbnSlice = () => controlledStbnSlice;
    effects._pipeline._cloudShadowPass._cascadeIndex = 0;
    shadow.command.framebuffer = miniFramebuffer;
    const controlledStbnSource = cloudShadowFragmentSource.replace(
      / {8}float normalizedDensity = sceneGISGlobeCloudShadowDensitySample\([\s\S]*? {12}unusedHeightGradient\);/,
      `        float normalizedDensity = jitter *
            (0.75 + 0.25 * v_textureCoordinates.x);`,
    );
    const controlledStbnProducerSource = controlledStbnSource.replace(
      /vec3 sceneGISCloudShadowRayOrigin\([\s\S]*?\n\}/,
      `vec3 sceneGISCloudShadowRayOrigin(
          float originRadius,
          vec2 gridCoordinate,
          int cascadeIndex)
      {
          vec2 clip = v_textureCoordinates * 2.0 - 1.0;
          vec4 reconstructed =
              u_sceneGISCloudShadowInverseMatrices[
                  u_sceneGISShadowCascadeIndex] *
              vec4(clip, -1.0, 1.0);
          return reconstructed.xyz / reconstructed.w;
      }`,
    );
    expect(controlledStbnProducerSource).not.toBe(cloudShadowFragmentSource);
    const productShadowProgram = shadow.command.shaderProgram;
    const controlledStbnProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      controlledStbnProducerSource,
      true,
    );
    shadow.command.shaderProgram = controlledStbnProgram;
    shadow.command.execute(scene.context, miniPassState);
    const stationaryRawFirst = readHalfTextureRawBits(miniColorTexture);
    controlledStbnSlice = 1.5 / stbnTexture.depth;
    shadow.command.execute(scene.context, miniPassState);
    const stationaryRawSecond = readHalfTextureRawBits(miniColorTexture);
    expect(
      stationaryRawSecond.some(
        (value, index) => value !== stationaryRawFirst[index],
      ),
    )
      .withContext("frame-sliced STBN changes stationary raw Beer samples")
      .toBe(true);

    const stationaryCurrentTexture = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 4,
        height: 4,
        arrayBufferView: stationaryRawSecond,
      },
    });
    const stationaryDepthVelocityTexture = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 4,
        height: 4,
        arrayBufferView: readHalfTextureRawBits(miniDepthVelocityTexture),
      },
    });
    const stationaryHistoryTexture = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      sampler: new Sampler({
        minificationFilter: TextureMinificationFilter.LINEAR,
        magnificationFilter: TextureMagnificationFilter.LINEAR,
      }),
      source: {
        width: 4,
        height: 4,
        arrayBufferView: stationaryRawFirst,
      },
    });
    const stationaryCurrentPixels = readHalfTexturePixels(
      stationaryCurrentTexture,
    );
    const stationaryResolvedSecond = executeHalfFloatQuad(
      [cloudShadowResolveSource],
      {
        width: 4,
        height: 4,
        uniformMap: {
          u_sceneGISCloudShadowCurrentTexture: () => stationaryCurrentTexture,
          u_sceneGISCloudShadowDepthVelocityTexture: () =>
            stationaryDepthVelocityTexture,
          u_sceneGISCloudShadowHistoryTexture: () => stationaryHistoryTexture,
          u_sceneGISCloudShadowResolution: () => 2.0,
          u_sceneGISCloudShadowCascadeCount: () => 3,
          u_sceneGISCloudShadowHistoryValid: () => true,
        },
      },
    );
    expect(
      stationaryResolvedSecond.some((value, index) =>
        value.some(
          (channel, channelIndex) =>
            channel !== stationaryCurrentPixels[index][channelIndex],
        ),
      ),
    )
      .withContext("stationary resolve accumulates prior Beer history")
      .toBe(true);
    for (const value of stationaryResolvedSecond.flat()) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0.0);
      expect(value).toBeLessThanOrEqual(80.0);
    }

    const fixedSliceSource = controlledStbnProducerSource.replace(
      / {4}int stbnSlice = clamp\([\s\S]*?stbnSize\.z - 1\);/,
      "    int stbnSlice = 0;",
    );
    expect(fixedSliceSource).not.toBe(cloudShadowFragmentSource);
    const fixedSliceProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      fixedSliceSource,
      true,
    );
    shadow.command.shaderProgram = fixedSliceProgram;
    controlledStbnSlice = 0.5 / stbnTexture.depth;
    shadow.command.execute(scene.context, miniPassState);
    const fixedSliceRawFirst = readHalfTextureRawBits(miniColorTexture);
    controlledStbnSlice = 1.5 / stbnTexture.depth;
    shadow.command.execute(scene.context, miniPassState);
    const fixedSliceRawSecond = readHalfTextureRawBits(miniColorTexture);
    expect(fixedSliceRawSecond)
      .withContext("fixed-slice mutation preserves one blocky raw phase")
      .toEqual(fixedSliceRawFirst);
    shadow.command.shaderProgram = productShadowProgram;
    fixedSliceProgram.destroy();
    controlledStbnProgram.destroy();
    shadow.command.framebuffer = originalShadowFramebuffer;
    effects._pipeline._uniformMap.u_sceneGISShadowSteps =
      originalShadowStepsUniform;
    effects._pipeline._uniformMap.u_sceneGISCloudShadowResolution =
      originalShadowResolutionUniform;
    effects._pipeline._uniformMap.u_sceneGISCloudShadowInverseMatrices =
      originalShadowInverseMatricesUniform;
    effects._pipeline._uniformMap.u_sceneGISCloudShadowPreviousMatrices =
      originalShadowPreviousMatricesUniform;
    effects._pipeline._uniformMap.u_cloudStbnSlice = originalStbnSliceUniform;
    miniFramebuffer.destroy();
    miniColorTexture.destroy();
    miniDepthVelocityTexture.destroy();
    stationaryCurrentTexture.destroy();
    stationaryDepthVelocityTexture.destroy();
    stationaryHistoryTexture.destroy();

    const ownerGroundReceiver = Cartesian3.multiplyByScalar(
      Ellipsoid.WGS84.geodeticSurfaceNormal(
        new Cartesian3(
          4352476.185340091,
          1172518.5091243372,
          4497274.005433526,
        ),
        new Cartesian3(),
      ),
      6360000.0,
      new Cartesian3(),
    );
    const ownerCameras = [
      {
        position: new Cartesian3(
          4354436.818278835,
          1173922.5375887349,
          4500681.013014186,
        ),
        direction: new Cartesian3(
          -0.4697143765025789,
          -0.33636706887560774,
          -0.8162264388531076,
        ),
        up: new Cartesian3(
          0.8240153603511509,
          -0.49883762549448873,
          -0.2686255931522222,
        ),
      },
      {
        position: new Cartesian3(
          4353915.805284615,
          1174256.8444827723,
          4500794.221288271,
        ),
        direction: new Cartesian3(
          -0.34387918563737385,
          -0.4162576921133372,
          -0.8417105437392685,
        ),
        up: new Cartesian3(
          0.8776368090046363,
          -0.46123052445872564,
          -0.13046085538462696,
        ),
      },
    ];
    const mappedFrustumGeometry = function (camera, near, far) {
      void camera.frustum.projectionMatrix;
      const frustum = camera.frustum.offCenterFrustum ?? camera.frustum;
      const corners = [];
      for (const distance of [near, far]) {
        const scale = distance / frustum.near;
        for (const horizontal of [
          frustum.left * scale,
          frustum.right * scale,
        ]) {
          for (const vertical of [
            frustum.bottom * scale,
            frustum.top * scale,
          ]) {
            const corner = Cartesian3.add(
              camera.positionWC,
              Cartesian3.multiplyByScalar(
                camera.directionWC,
                distance,
                new Cartesian3(),
              ),
              new Cartesian3(),
            );
            Cartesian3.add(
              corner,
              Cartesian3.multiplyByScalar(
                camera.rightWC,
                horizontal,
                new Cartesian3(),
              ),
              corner,
            );
            Cartesian3.add(
              corner,
              Cartesian3.multiplyByScalar(
                camera.upWC,
                vertical,
                new Cartesian3(),
              ),
              corner,
            );
            const normal = Ellipsoid.WGS84.geodeticSurfaceNormal(
              corner,
              new Cartesian3(),
            );
            const surface = Ellipsoid.WGS84.scaleToGeodeticSurface(
              corner,
              new Cartesian3(),
            );
            const height = Cartesian3.dot(
              Cartesian3.subtract(corner, surface, new Cartesian3()),
              normal,
            );
            corners.push(
              Cartesian3.multiplyByScalar(
                normal,
                6360000.0 + height,
                new Cartesian3(),
              ),
            );
          }
        }
      }
      const center = new Cartesian3();
      for (const corner of corners) {
        Cartesian3.add(center, corner, center);
      }
      Cartesian3.multiplyByScalar(center, 1.0 / corners.length, center);
      let radiusSquared = 0.0;
      for (const corner of corners) {
        radiusSquared = Math.max(
          radiusSquared,
          Cartesian3.distanceSquared(corner, center),
        );
      }
      return {
        center,
        corners,
        radius: Math.sqrt(radiusSquared) * 1.05,
      };
    };
    const texelPhase = function (coordinate) {
      return coordinate - Math.floor(coordinate);
    };
    const shadowGridPhase = function (radius, resolution) {
      const texelSize = (2.0 * radius) / resolution;
      return [
        texelPhase(
          Cartesian3.dot(
            ownerGroundReceiver,
            effects._pipeline._cloudShadowPass._lightRightWorld,
          ) / texelSize,
        ),
        texelPhase(
          Cartesian3.dot(
            ownerGroundReceiver,
            effects._pipeline._cloudShadowPass._lightUpWorld,
          ) / texelSize,
        ),
      ];
    };
    const virtualGroundToEcef = function (position) {
      const normal = Cartesian3.normalize(position, new Cartesian3());
      return Cartesian3.fromRadians(
        Math.atan2(normal.y, normal.x),
        Math.asin(normal.z),
        Cartesian3.magnitude(position) - 6360000.0,
        Ellipsoid.WGS84,
        new Cartesian3(),
      );
    };
    const setOwnerCamera = function (camera, time) {
      const celestialTimeChanged = !JulianDate.equals(
        scene.frameState.time,
        time,
      );
      scene.camera.setView({
        destination: camera.position,
        orientation: {
          direction: camera.direction,
          up: camera.up,
        },
      });
      scene.frameState.time = time;
      if (celestialTimeChanged) {
        effects._pipeline._celestialFrameNumber = undefined;
      }
      effects.update(scene, time);
      scene.context.uniformState.updateCamera(scene.camera);
    };
    const producerBounds = function (cascade) {
      const interval = effects._pipeline._cloudShadowPass._intervals[cascade];
      const near = effects._pipeline._cloudShadowPass._near;
      const far = effects._pipeline._cloudShadowPass._far;
      const fade = function (split) {
        return 0.25 * (split / far) ** 2 * (far - near);
      };
      return {
        near: Math.max(near, interval.x - fade(interval.x)),
        far: Math.min(far, interval.y + fade(interval.y)),
      };
    };
    const buildLegacyShadowMatrix = function (geometry, resolution) {
      const right = effects._pipeline._cloudShadowPass._lightRightWorld;
      const up = effects._pipeline._cloudShadowPass._lightUpWorld;
      const ray = effects._pipeline._cloudShadowPass._rayDirectionWorld;
      const texel = (2.0 * geometry.radius) / resolution;
      const snappedX =
        Math.round(Cartesian3.dot(geometry.center, right) / texel) * texel;
      const snappedY =
        Math.round(Cartesian3.dot(geometry.center, up) / texel) * texel;
      const centerDepth = Cartesian3.dot(geometry.center, ray);
      const center = Cartesian3.add(
        Cartesian3.multiplyByScalar(right, snappedX, new Cartesian3()),
        Cartesian3.multiplyByScalar(up, snappedY, new Cartesian3()),
        new Cartesian3(),
      );
      Cartesian3.add(
        center,
        Cartesian3.multiplyByScalar(ray, centerDepth, new Cartesian3()),
        center,
      );
      return Matrix4.fromRowMajorArray([
        right.x / geometry.radius,
        right.y / geometry.radius,
        right.z / geometry.radius,
        -Cartesian3.dot(right, center) / geometry.radius,
        up.x / geometry.radius,
        up.y / geometry.radius,
        up.z / geometry.radius,
        -Cartesian3.dot(up, center) / geometry.radius,
        ray.x / 200000.0,
        ray.y / 200000.0,
        ray.z / 200000.0,
        -Cartesian3.dot(ray, center) / 200000.0,
        0.0,
        0.0,
        0.0,
        1.0,
      ]);
    };
    effects.cloudQuality = "high";
    effects.cloudPreset = "mixed";
    effects.cloudCoverage = 0.24;
    effects.cloudDensity = 4.39;
    effects.cloudTime = 0.0;
    installFixedCloudStbn();
    const ownerTime = JulianDate.fromIso8601("2026-06-21T10:30:00Z");
    setOwnerCamera(ownerCameras[0], ownerTime);
    const ownerShadow = effects._pipeline._cloudShadowPass._atlas;
    const receiverTexel =
      (2.0 * effects._pipeline._cloudShadowPass._halfSizes[0].x) /
      ownerShadow.resolution;
    const ownerReceivers = [-4.0, 0.0, 4.0].map((offset) =>
      Cartesian3.multiplyByScalar(
        Cartesian3.normalize(
          Cartesian3.add(
            ownerGroundReceiver,
            Cartesian3.multiplyByScalar(
              effects._pipeline._cloudShadowPass._lightRightWorld,
              offset * receiverTexel,
              new Cartesian3(),
            ),
            new Cartesian3(),
          ),
          new Cartesian3(),
        ),
        6360000.0,
        new Cartesian3(),
      ),
    );
    receiverViewDepthOverride.value = function () {
      return Math.max(
        Cartesian3.dot(
          Cartesian3.subtract(
            receiverOverride.value,
            virtualCameraPosition(),
            new Cartesian3(),
          ),
          effects._pipeline._frame.cameraDirection,
        ),
        0.0,
      );
    };
    const sampleOwnerReceivers = function () {
      return ownerReceivers.map((receiver) => {
        receiverOverride.value = receiver;
        surfaceReceiverEcef = virtualGroundToEcef(receiver);
        surfaceReceiverNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
          surfaceReceiverEcef,
          new Cartesian3(),
        );
        receiverAtlasTexture =
          ownerShadow.currentFramebuffer.getColorTexture(0);
        const raw = executeHalfFloatQuad(
          [cloudShadowTestSource, receiverFragmentSource],
          { uniformMap: receiverUniformMap },
        )[0];
        receiverAtlasTexture = ownerShadow.outputFramebuffer.getColorTexture(0);
        const resolved = executeHalfFloatQuad(
          [cloudShadowTestSource, receiverFragmentSource],
          { uniformMap: receiverUniformMap },
        )[0];
        return {
          raw,
          resolved,
          surface: renderSurfaceReceiver(),
        };
      });
    };
    const producerResidualSource = cloudShadowFragmentSource.replace(
      /void main\(\)\n\{[\s\S]*\}\s*$/,
      `uniform vec3 u_testFixedAnchor;
      uniform vec2 u_testFixedLightPlane;
      uniform vec2 u_testFixedGridCoordinate;
      void main()
      {
          vec3 rayDirection = normalize(u_sceneGISShadowRayDirection);
          float supportBaseHeight;
          float supportThickness;
          sceneGISGlobeCloudShadowPresetSupport(
              u_cloudPreset,
              u_baseHeight + u_cloudBaseHeight,
              u_cloudThickness,
              supportBaseHeight,
              supportThickness);
          int cascadeIndex;
          vec2 gridCoordinate = sceneGISCloudShadowGridCoordinate(
              cascadeIndex);
          vec3 rayOrigin = sceneGISCloudShadowRayOrigin(
              SCENEGIS_BOTTOM_RADIUS + supportBaseHeight + supportThickness,
              gridCoordinate,
              cascadeIndex);
          float topNear;
          float topFar;
          sceneGISCloudSphereInterval(
              rayOrigin,
              rayDirection,
              SCENEGIS_BOTTOM_RADIUS + supportBaseHeight + supportThickness,
              topNear,
              topFar);
          float segmentStart = max(topNear, 0.0);
          float bottomNear;
          float bottomFar;
          float segmentEnd = min(topFar, SCENEGIS_CLOUD_SHADOW_MAX_LENGTH);
          if (sceneGISCloudSphereInterval(
                  rayOrigin,
                  rayDirection,
                  SCENEGIS_BOTTOM_RADIUS + supportBaseHeight,
                  bottomNear,
                  bottomFar) && bottomNear > segmentStart) {
              segmentEnd = min(segmentEnd, bottomNear);
          }
          vec3 segmentOriginWorld = rayOrigin + rayDirection * segmentStart;
          float samplePeriod = sceneGISCloudShadowStructuredSamplePeriod(
              segmentEnd - segmentStart,
              u_sceneGISShadowSteps);
          vec3 structureNormal = sceneGISShadowStructureNormal(
              rayDirection,
              0.0);
          float stepOffset;
          float stepSize;
          sceneGISShadowStructuredPlanes(
              structureNormal,
              segmentOriginWorld,
              rayDirection,
              samplePeriod,
              stepOffset,
              stepSize);
          vec3 anchorResidual = segmentOriginWorld - u_testFixedAnchor;
          float resolution = u_sceneGISCloudShadowResolution;
          vec2 halfSize =
              u_sceneGISShadowHalfSizes[cascadeIndex];
          float footprint = 2.0 * halfSize.x / max(resolution, 1.0);
          vec2 lightPlane = gridCoordinate * footprint;
          out_FragData_0 = vec4(
              gridCoordinate - u_testFixedGridCoordinate,
              (lightPlane - u_testFixedLightPlane) / 1000.0);
          out_FragData_1 = vec4(
              dot(anchorResidual, rayDirection) / 1000.0,
              stepOffset / max(stepSize, 1.0),
              stepSize / 1000.0,
              1.0);
      }`,
    );
    const fixedDensitySource = cloudShadowFragmentSource.replace(
      /void main\(\)\n\{[\s\S]*\}\s*$/,
      `uniform vec3 u_testDensityPosition;
      void main()
      {
          vec3 globeOffset = sceneGISGlobeCloudOffset(
              u_testDensityPosition,
              u_cloudOffset);
          float heightGradient;
          float density = sceneGISGlobeCloudShadowDensitySample(
              u_cloudShapeTexture,
              u_cloudDetailTexture,
              u_cloudWeatherTexture,
              u_cloudTurbulenceTexture,
              u_testDensityPosition,
              globeOffset,
              u_cloudOffset,
              u_baseHeight + u_cloudBaseHeight,
              u_cloudThickness,
              u_cloudCoverage,
              u_cloudPreset,
              u_cloudUseDetail ? 1.0 : 0.0,
              0.0,
              0.0,
              heightGradient);
          out_FragData_0 = vec4(density, heightGradient, 0.0, 1.0);
          out_FragData_1 = vec4(0.0);
      }`,
    );
    expect(producerResidualSource).not.toBe(cloudShadowFragmentSource);
    expect(fixedDensitySource).not.toBe(cloudShadowFragmentSource);
    const analyticDensitySource = cloudShadowFragmentSource.replace(
      / {8}float normalizedDensity = sceneGISGlobeCloudShadowDensitySample\([\s\S]*? {12}unusedHeightGradient\);/,
      `        float normalizedDensity = 0.5 + 0.5 * sin(
            dot(globePosition, vec3(0.37, 0.53, 0.77)) * 0.01);`,
    );
    expect(analyticDensitySource).not.toBe(cloudShadowFragmentSource);
    const inverseRayFunction = `vec3 sceneGISCloudShadowRayOrigin(
        float originRadius,
        vec2 gridCoordinate,
        int cascadeIndex)
    {
        vec2 clip = v_textureCoordinates * 2.0 - 1.0;
        vec4 reconstructed =
            u_sceneGISCloudShadowInverseMatrices[
                cascadeIndex] *
            vec4(clip, -1.0, 1.0);
        return reconstructed.xyz / reconstructed.w + vec3(500.0, 0.0, 0.0);
    }`;
    const inverseRayResidualSource = producerResidualSource.replace(
      /vec3 sceneGISCloudShadowRayOrigin\([\s\S]*?\n\}/,
      inverseRayFunction,
    );
    expect(inverseRayResidualSource).not.toBe(producerResidualSource);
    const inverseAnalyticDensitySource = analyticDensitySource.replace(
      /vec3 sceneGISCloudShadowRayOrigin\([\s\S]*?\n\}/,
      inverseRayFunction,
    );
    expect(inverseAnalyticDensitySource).not.toBe(analyticDensitySource);
    const shadowTexelWitness = function (receiver) {
      const matrix = effects._pipeline._cloudShadowPass._matrices[0];
      const inverse = effects._pipeline._cloudShadowPass._inverseMatrices[0];
      const clip = Matrix4.multiplyByPoint(matrix, receiver, new Cartesian3());
      const pixelX = Math.floor((clip.x * 0.5 + 0.5) * ownerShadow.resolution);
      const pixelY = Math.floor((clip.y * 0.5 + 0.5) * ownerShadow.resolution);
      const texelClip = new Cartesian3(
        ((pixelX + 0.5) / ownerShadow.resolution) * 2.0 - 1.0,
        ((pixelY + 0.5) / ownerShadow.resolution) * 2.0 - 1.0,
        -1.0,
      );
      const rayOrigin = Matrix4.multiplyByPoint(
        inverse,
        texelClip,
        new Cartesian3(),
      );
      return {
        clip: [clip.x, clip.y],
        pixel: [pixelX, pixelY],
        rayPlane: [
          Cartesian3.dot(
            rayOrigin,
            effects._pipeline._cloudShadowPass._lightRightWorld,
          ),
          Cartesian3.dot(
            rayOrigin,
            effects._pipeline._cloudShadowPass._lightUpWorld,
          ),
        ],
      };
    };
    const fixedLightPlane = new Cartesian2(
      Cartesian3.dot(
        ownerReceivers[0],
        effects._pipeline._cloudShadowPass._lightRightWorld,
      ),
      Cartesian3.dot(
        ownerReceivers[0],
        effects._pipeline._cloudShadowPass._lightUpWorld,
      ),
    );
    const fixedGridCoordinate = new Cartesian2(6418.5, 26021.5);
    const fixedDensityPosition = Cartesian3.multiplyByScalar(
      Cartesian3.normalize(ownerReceivers[0], new Cartesian3()),
      6360000.0 +
        effects._pipeline._uniformMap.u_cloudBaseHeight() +
        effects._pipeline._uniformMap.u_cloudThickness() * 0.5,
      new Cartesian3(),
    );
    effects._pipeline._uniformMap.u_testFixedAnchor = () => ownerReceivers[0];
    effects._pipeline._uniformMap.u_testFixedLightPlane = () => fixedLightPlane;
    effects._pipeline._uniformMap.u_testFixedGridCoordinate = () =>
      fixedGridCoordinate;
    effects._pipeline._uniformMap.u_testDensityPosition = () =>
      fixedDensityPosition;
    const producerResidualProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      producerResidualSource,
      true,
    );
    const fixedDensityProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      fixedDensitySource,
      true,
    );
    const inverseRayResidualProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      inverseRayResidualSource,
      true,
    );
    const analyticDensityProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      analyticDensitySource,
      true,
    );
    const inverseAnalyticDensityProgram =
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        inverseAnalyticDensitySource,
        true,
      );
    const ownerProductShadowProgram = ownerShadow.command.shaderProgram;
    const runProducerProbe = function (program) {
      const values = [];
      ownerShadow.historyValid = false;
      effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
      ownerShadow.command.shaderProgram = program;
      for (const ownerCamera of ownerCameras) {
        setOwnerCamera(ownerCamera, ownerTime);
        ownerShadow.historyValid = false;
        effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
        effects._pipeline.renderBackground(
          scene.frameState,
          new PassState(scene.context),
        );
        const texel = shadowTexelWitness(ownerReceivers[0]);
        const index =
          texel.pixel[1] *
            ownerShadow.currentFramebuffer.getColorTexture(0).width +
          texel.pixel[0];
        values.push({
          color: readHalfTexturePixels(
            ownerShadow.currentFramebuffer.getColorTexture(0),
          )[index],
          auxiliary: readHalfTexturePixels(
            ownerShadow.currentFramebuffer.getColorTexture(1),
          )[index],
        });
      }
      ownerShadow.command.shaderProgram = ownerProductShadowProgram;
      return values;
    };
    const runOwnerPair = function (
      legacyRadiusMutation,
      producerProgram = ownerProductShadowProgram,
    ) {
      const witness = [];
      ownerShadow.command.shaderProgram = producerProgram;
      effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
      ownerShadow.historyValid = false;
      for (
        let cameraIndex = 0;
        cameraIndex < ownerCameras.length;
        cameraIndex++
      ) {
        const ownerCamera = ownerCameras[cameraIndex];
        setOwnerCamera(ownerCamera, ownerTime);
        if (cameraIndex === 0) {
          effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
          ownerShadow.historyValid = false;
        }
        const coverage = [];
        const legacyRadii = [];
        for (
          let cascade = 0;
          cascade < effects._pipeline._cloudShadowPass._cascadeCount;
          cascade++
        ) {
          const bounds = producerBounds(cascade);
          const geometry = mappedFrustumGeometry(
            scene.camera,
            bounds.near,
            bounds.far,
          );
          let maximumClip = 0.0;
          for (const corner of geometry.corners) {
            const clip = Matrix4.multiplyByPoint(
              effects._pipeline._cloudShadowPass._matrices[cascade],
              corner,
              new Cartesian3(),
            );
            maximumClip = Math.max(
              maximumClip,
              Math.abs(clip.x),
              Math.abs(clip.y),
            );
          }
          coverage.push(maximumClip);
          legacyRadii.push(geometry.radius);
          if (legacyRadiusMutation && cascade === 0) {
            const legacyMatrix = buildLegacyShadowMatrix(
              geometry,
              ownerShadow.resolution,
            );
            Matrix4.clone(
              legacyMatrix,
              effects._pipeline._cloudShadowPass._matrices[cascade],
            );
            Matrix4.inverse(
              legacyMatrix,
              effects._pipeline._cloudShadowPass._inverseMatrices[cascade],
            );
            effects._pipeline._cloudShadowPass._halfSizes[cascade].x =
              geometry.radius;
            effects._pipeline._cloudShadowPass._halfSizes[cascade].y =
              geometry.radius;
            if (!ownerShadow.historyValid) {
              Matrix4.clone(
                legacyMatrix,
                effects._pipeline._cloudShadowPass._previousMatrices[cascade],
              );
            }
          }
        }
        const productRadius =
          effects._pipeline._cloudShadowPass._halfSizes[0].x;
        const productPhase = shadowGridPhase(
          productRadius,
          ownerShadow.resolution,
        );
        const historyValidBeforeRender = ownerShadow.historyValid;
        effects._pipeline.renderBackground(
          scene.frameState,
          new PassState(scene.context),
        );
        const texels = ownerReceivers.map(shadowTexelWitness);
        const rawPixels = readHalfTexturePixels(
          ownerShadow.currentFramebuffer.getColorTexture(0),
        );
        const displacementPixels = readHalfTexturePixels(
          ownerShadow.currentFramebuffer.getColorTexture(1),
        );
        const atlasWidth = ownerShadow.resolution * 2;
        witness.push({
          historyValidBeforeRender,
          coverage,
          radius: productRadius,
          legacyRadius: legacyRadii[0],
          phase: productPhase,
          rayDirection: Cartesian3.clone(
            effects._pipeline._cloudShadowPass._rayDirectionWorld,
          ),
          texels,
          rawTexel: texels.map(
            (texel) => rawPixels[texel.pixel[1] * atlasWidth + texel.pixel[0]],
          ),
          displacement: texels.map((texel) => {
            const value =
              displacementPixels[texel.pixel[1] * atlasWidth + texel.pixel[0]];
            return [value[1], value[2]];
          }),
          samples: sampleOwnerReceivers(),
        });
      }
      ownerShadow.command.shaderProgram = ownerProductShadowProgram;
      return witness;
    };
    const ownerWitness = runOwnerPair(false);
    const legacyOwnerWitness = runOwnerPair(true);
    const analyticDensityWitness = runOwnerPair(false, analyticDensityProgram);
    const inverseAnalyticDensityWitness = runOwnerPair(
      false,
      inverseAnalyticDensityProgram,
    );
    const producerResiduals = runProducerProbe(producerResidualProgram);
    const fixedDensity = runProducerProbe(fixedDensityProgram);
    const inverseRayResiduals = runProducerProbe(inverseRayResidualProgram);
    const unconditionalRoundSource = cloudShadowFragmentSource.replace(
      "if (u_sceneGISCloudShadowGridLatticeCompatible && all(equal(",
      "if (all(equal(",
    );
    expect(unconditionalRoundSource).not.toBe(cloudShadowFragmentSource);
    const unconditionalRoundProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      unconditionalRoundSource,
      true,
    );
    const originalFov = scene.camera.frustum.fov;
    const runScaleTransition = function (program) {
      scene.camera.frustum.fov = originalFov;
      setOwnerCamera(ownerCameras[0], ownerTime);
      effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
      ownerShadow.historyValid = false;
      ownerShadow.command.shaderProgram = ownerProductShadowProgram;
      effects._pipeline.renderBackground(
        scene.frameState,
        new PassState(scene.context),
      );
      const previousRadius = effects._pipeline._cloudShadowPass._halfSizes[0].x;
      scene.camera.frustum.fov = originalFov * 1.1;
      effects.update(scene, ownerTime);
      scene.context.uniformState.updateCamera(scene.camera);
      const currentRadius = effects._pipeline._cloudShadowPass._halfSizes[0].x;
      const historyValidBeforeRender = ownerShadow.historyValid;
      const gridLatticeCompatible =
        effects._pipeline._uniformMap.u_sceneGISCloudShadowGridLatticeCompatible();
      ownerShadow.command.shaderProgram = program;
      effects._pipeline.renderBackground(
        scene.frameState,
        new PassState(scene.context),
      );
      const texels = ownerReceivers.map(shadowTexelWitness);
      const atlasWidth = ownerShadow.resolution * 2;
      const displacementPixels = readHalfTexturePixels(
        ownerShadow.currentFramebuffer.getColorTexture(1),
      );
      return {
        previousRadius,
        currentRadius,
        historyValidBeforeRender,
        gridLatticeCompatible,
        displacement: texels.map((texel) => {
          const value =
            displacementPixels[texel.pixel[1] * atlasWidth + texel.pixel[0]];
          return [value[1], value[2]];
        }),
        samples: sampleOwnerReceivers(),
      };
    };
    const scaleTransitionWitness = runScaleTransition(
      ownerProductShadowProgram,
    );
    const unconditionalRoundWitness = runScaleTransition(
      unconditionalRoundProgram,
    );
    const sunTransitionTime = JulianDate.addSeconds(
      ownerTime,
      30.0,
      new JulianDate(),
    );
    const runSunTransition = function (program) {
      scene.camera.frustum.fov = originalFov;
      setOwnerCamera(ownerCameras[0], ownerTime);
      effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
      ownerShadow.historyValid = false;
      ownerShadow.command.shaderProgram = ownerProductShadowProgram;
      effects._pipeline.renderBackground(
        scene.frameState,
        new PassState(scene.context),
      );
      const previousRadius = effects._pipeline._cloudShadowPass._halfSizes[0].x;
      const previousSunDirection = Cartesian3.clone(
        effects._pipeline._primaryLightDirection,
      );
      setOwnerCamera(ownerCameras[0], sunTransitionTime);
      const currentRadius = effects._pipeline._cloudShadowPass._halfSizes[0].x;
      const currentSunDirection = Cartesian3.clone(
        effects._pipeline._primaryLightDirection,
      );
      const historyValidBeforeRender = ownerShadow.historyValid;
      const gridLatticeCompatible =
        effects._pipeline._uniformMap.u_sceneGISCloudShadowGridLatticeCompatible();
      ownerShadow.command.shaderProgram = program;
      effects._pipeline.renderBackground(
        scene.frameState,
        new PassState(scene.context),
      );
      const texels = ownerReceivers.map(shadowTexelWitness);
      const atlasWidth = ownerShadow.resolution * 2;
      const displacementPixels = readHalfTexturePixels(
        ownerShadow.currentFramebuffer.getColorTexture(1),
      );
      return {
        previousRadius,
        currentRadius,
        sunDot: Cartesian3.dot(previousSunDirection, currentSunDirection),
        historyValidBeforeRender,
        gridLatticeCompatible,
        displacement: texels.map((texel) => {
          const value =
            displacementPixels[texel.pixel[1] * atlasWidth + texel.pixel[0]];
          return [value[1], value[2]];
        }),
      };
    };
    const sunTransitionWitness = runSunTransition(ownerProductShadowProgram);
    const unconditionalSunRoundWitness = runSunTransition(
      unconditionalRoundProgram,
    );

    const inflatedOriginSource = cloudShadowFragmentSource.replace(
      `SCENEGIS_BOTTOM_RADIUS + supportBaseHeight + supportThickness,
        gridCoordinate,`,
      `SCENEGIS_BOTTOM_RADIUS + supportBaseHeight + supportThickness +
        u_sceneGISShadowRayOffset * 0.5,
        gridCoordinate,`,
    );
    expect(inflatedOriginSource).not.toBe(cloudShadowFragmentSource);
    const inflatedOriginProgram = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      inflatedOriginSource,
      true,
    );
    const fixedOwnerUp = Ellipsoid.WGS84.geodeticSurfaceNormal(
      Cartesian3.fromDegrees(15.0, 45.0, 0.0),
      new Cartesian3(),
    );
    const shadowLengthCode = function (packedAlpha) {
      return Math.round(
        (packedAlpha >= 0.5 ? 1.0 - packedAlpha : packedAlpha) * 2048.0,
      );
    };
    const runLowAngleEndpoint = function (time, program, collectConsumers) {
      setOwnerCamera(ownerCameras[0], time);
      ownerShadow.command.shaderProgram = program;
      effects._pipeline._cloudShadowPass._historySnapshot.valid = false;
      ownerShadow.historyValid = false;
      scene.renderForSpecs(time);
      const rawTexture = ownerShadow.currentFramebuffer.getColorTexture(0);
      const rawBits = readHalfTextureRawBits(rawTexture);
      let positiveCount = 0;
      let maximumOpticalDepth = 0.0;
      let maximumX = -1;
      let maximumY = -1;
      for (let y = 0; y < ownerShadow.resolution; y++) {
        for (let x = 0; x < ownerShadow.resolution; x++) {
          const offset = (y * rawTexture.width + x) * 4;
          const opticalDepth = decodeFloat16(rawBits[offset + 2]);
          if (opticalDepth > 0.0) {
            positiveCount++;
          }
          if (opticalDepth > maximumOpticalDepth) {
            maximumOpticalDepth = opticalDepth;
            maximumX = x;
            maximumY = y;
          }
        }
      }
      const result = {
        elevation: CesiumMath.toDegrees(
          Math.asin(
            CesiumMath.clamp(
              Cartesian3.dot(
                effects._pipeline._primaryLightDirection,
                fixedOwnerUp,
              ),
              -1.0,
              1.0,
            ),
          ),
        ),
        positiveCount,
        maximumOpticalDepth,
        receiverOpticalDepth: 0.0,
        maximumShadowLengthCode: 0,
      };
      if (!collectConsumers || maximumX < 0) {
        return result;
      }

      const gridCoordinate = new Cartesian2(
        effects._pipeline._cloudShadowPass._gridCenters[0].x +
          maximumX +
          0.5 -
          ownerShadow.resolution * 0.5,
        effects._pipeline._cloudShadowPass._gridCenters[0].y +
          maximumY +
          0.5 -
          ownerShadow.resolution * 0.5,
      );
      const halfSize = effects._pipeline._cloudShadowPass._halfSizes[0];
      const footprint = (2.0 * halfSize.x) / ownerShadow.resolution;
      const lightPlane = Cartesian3.add(
        Cartesian3.multiplyByScalar(
          effects._pipeline._cloudShadowPass._lightRightWorld,
          gridCoordinate.x * footprint,
          new Cartesian3(),
        ),
        Cartesian3.multiplyByScalar(
          effects._pipeline._cloudShadowPass._lightUpWorld,
          gridCoordinate.y * footprint,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      const cloudTopRadius =
        6360000.0 + effects._pipeline._cloudShadowPass._cloudSupport.y;
      const rayDirection =
        effects._pipeline._cloudShadowPass._rayDirectionWorld;
      const rayOrigin = Cartesian3.add(
        lightPlane,
        Cartesian3.multiplyByScalar(
          rayDirection,
          -Math.sqrt(
            Math.max(
              cloudTopRadius * cloudTopRadius -
                Cartesian3.magnitudeSquared(lightPlane),
              0.0,
            ),
          ),
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      const groundQuadraticB = 2.0 * Cartesian3.dot(rayOrigin, rayDirection);
      const groundQuadraticC =
        Cartesian3.magnitudeSquared(rayOrigin) - 6360000.0 ** 2;
      const groundDistance =
        (-groundQuadraticB -
          Math.sqrt(
            groundQuadraticB * groundQuadraticB - 4.0 * groundQuadraticC,
          )) *
        0.5;
      receiverOverride.value = Cartesian3.add(
        rayOrigin,
        Cartesian3.multiplyByScalar(
          rayDirection,
          groundDistance,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      surfaceReceiverEcef = virtualGroundToEcef(receiverOverride.value);
      surfaceReceiverNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
        surfaceReceiverEcef,
        new Cartesian3(),
      );
      receiverAtlasTexture = ownerShadow.outputFramebuffer.getColorTexture(0);
      result.receiverOpticalDepth = executeHalfFloatQuad(
        [cloudShadowTestSource, receiverFragmentSource],
        { uniformMap: receiverUniformMap },
      )[0][0];

      const cloudDistances = readHalfTexturePixels(
        effects._pipeline._resources.cloudFramebuffer.getColorTexture(1),
      );
      for (const distance of cloudDistances) {
        result.maximumShadowLengthCode = Math.max(
          result.maximumShadowLengthCode,
          shadowLengthCode(distance[3]),
        );
      }
      return result;
    };
    const lowSunTime = JulianDate.fromIso8601("2026-06-21T16:00:00Z");
    const moonEndpointTime = JulianDate.fromIso8601("2026-07-02T00:00:00Z");
    const lowSunEndpoint = runLowAngleEndpoint(
      lowSunTime,
      ownerProductShadowProgram,
      true,
    );
    const inflatedLowSunMutation = runLowAngleEndpoint(
      lowSunTime,
      inflatedOriginProgram,
      false,
    );
    const moonEndpoint = runLowAngleEndpoint(
      moonEndpointTime,
      ownerProductShadowProgram,
      true,
    );
    expect(lowSunEndpoint.elevation).toEqualEpsilon(27.019736617450597, 1.0e-9);
    expect(lowSunEndpoint.positiveCount).toBeGreaterThan(0);
    expect(lowSunEndpoint.maximumOpticalDepth).toBeGreaterThan(0.0);
    expect(lowSunEndpoint.receiverOpticalDepth).toBeGreaterThan(0.0);
    expect(lowSunEndpoint.maximumShadowLengthCode).toBeGreaterThan(0);
    expect(inflatedLowSunMutation.positiveCount)
      .withContext("inflated pre-cloud origin exhausts the 200 km ray budget")
      .toBe(0);
    expect(moonEndpoint.elevation).toEqualEpsilon(21.467, 0.01);
    expect(moonEndpoint.positiveCount).toBeGreaterThan(0);
    expect(moonEndpoint.maximumOpticalDepth).toBeGreaterThan(0.0);
    expect(moonEndpoint.receiverOpticalDepth).toBeGreaterThan(0.0);
    expect(moonEndpoint.maximumShadowLengthCode).toBeGreaterThan(0);
    inflatedOriginProgram.destroy();

    scene.camera.frustum.fov = originalFov;
    setOwnerCamera(ownerCameras[0], ownerTime);
    ownerShadow.command.shaderProgram = ownerProductShadowProgram;
    unconditionalRoundProgram.destroy();
    producerResidualProgram.destroy();
    fixedDensityProgram.destroy();
    inverseRayResidualProgram.destroy();
    analyticDensityProgram.destroy();
    inverseAnalyticDensityProgram.destroy();
    expect(producerResiduals[1])
      .withContext(
        `stable light-grid producer residuals ${JSON.stringify(producerResiduals)}`,
      )
      .toEqual(producerResiduals[0]);
    expect(fixedDensity[1])
      .withContext(
        `fixed-position density authority ${JSON.stringify(fixedDensity)}`,
      )
      .toEqual(fixedDensity[0]);
    expect(inverseRayResiduals[1].auxiliary[1])
      .withContext(
        `camera-derived inverse mutation ${JSON.stringify(inverseRayResiduals)}`,
      )
      .not.toBe(inverseRayResiduals[0].auxiliary[1]);
    expect(analyticDensityWitness[1].rawTexel)
      .withContext(
        `world-fixed analytic density march ${JSON.stringify(analyticDensityWitness)}`,
      )
      .toEqual(analyticDensityWitness[0].rawTexel);
    expect(inverseAnalyticDensityWitness[1].rawTexel)
      .withContext(
        `inverse analytic density mutation ${JSON.stringify(inverseAnalyticDensityWitness)}`,
      )
      .not.toEqual(inverseAnalyticDensityWitness[0].rawTexel);
    const ownerContext = JSON.stringify({ ownerWitness, legacyOwnerWitness });
    expect(ownerWitness[0].historyValidBeforeRender).toBe(false);
    expect(ownerWitness[1].historyValidBeforeRender).toBe(true);
    expect(ownerWitness[1].radius)
      .withContext(`pose-invariant cascade radius ${ownerContext}`)
      .toEqualEpsilon(ownerWitness[0].radius, 1.0e-7);
    for (const displacement of ownerWitness[1].displacement) {
      expect(displacement[0]).toBe(Math.round(displacement[0]));
      expect(displacement[1]).toBe(Math.round(displacement[1]));
    }
    expect(scaleTransitionWitness.historyValidBeforeRender).toBe(true);
    expect(scaleTransitionWitness.gridLatticeCompatible).toBe(false);
    expect(scaleTransitionWitness.currentRadius).not.toBe(
      scaleTransitionWitness.previousRadius,
    );
    expect(
      scaleTransitionWitness.displacement.some((displacement) =>
        displacement.some(
          (component) => Math.abs(component - Math.round(component)) > 0.001,
        ),
      ),
    )
      .withContext(
        `fractional scale-changing BSM reprojection ${JSON.stringify(scaleTransitionWitness)}`,
      )
      .toBe(true);
    expect(
      unconditionalRoundWitness.displacement.every((displacement) =>
        displacement.every((component) => component === Math.round(component)),
      ),
    ).toBe(true);
    expect(unconditionalRoundWitness.displacement)
      .withContext("unconditional-round scale mutation")
      .not.toEqual(scaleTransitionWitness.displacement);
    expect(sunTransitionWitness.historyValidBeforeRender).toBe(true);
    expect(sunTransitionWitness.sunDot).toBeGreaterThanOrEqual(0.99999);
    expect(sunTransitionWitness.currentRadius).toBe(
      sunTransitionWitness.previousRadius,
    );
    expect(sunTransitionWitness.gridLatticeCompatible).toBe(false);
    expect(
      sunTransitionWitness.displacement.some((displacement) =>
        displacement.some(
          (component) => Math.abs(component - Math.round(component)) > 0.001,
        ),
      ),
    )
      .withContext(
        `fractional Sun-rotated BSM reprojection ${JSON.stringify(sunTransitionWitness)}`,
      )
      .toBe(true);
    expect(
      unconditionalSunRoundWitness.displacement.every((displacement) =>
        displacement.every((component) => component === Math.round(component)),
      ),
    ).toBe(true);
    expect(unconditionalSunRoundWitness.displacement)
      .withContext("unconditional-round Sun-basis mutation")
      .not.toEqual(sunTransitionWitness.displacement);
    for (const witness of ownerWitness) {
      for (const maximumClip of witness.coverage) {
        expect(maximumClip)
          .withContext(`analytic radius producer coverage ${ownerContext}`)
          .toBeLessThanOrEqual(1.0);
      }
    }
    const rawContrast =
      Math.max(...ownerWitness[0].samples.map((sample) => sample.raw[0])) -
      Math.min(...ownerWitness[0].samples.map((sample) => sample.raw[0]));
    expect(rawContrast)
      .withContext(`nontrivial fixed-world shadow contrast ${ownerContext}`)
      .toBeGreaterThan(0.02);
    const productPhaseError = Math.max(
      ...ownerWitness[1].phase.map((value, axis) =>
        Math.abs(value - ownerWitness[0].phase[axis]),
      ),
    );
    const producerStep = Math.min(
      1000.0,
      Math.max(
        100.0,
        (effects._pipeline._cloudShadowPass._cloudSupport.y -
          effects._pipeline._cloudShadowPass._cloudSupport.x) /
          effects._pipeline._uniformMap.u_sceneGISShadowSteps(),
      ),
    );
    const spatialFraction = (productPhaseError * receiverTexel) / producerStep;
    const stageDeltas = {
      raw: [],
      resolved: [],
      surface: [],
    };
    const legacyStageDeltas = {
      raw: [],
      resolved: [],
      surface: [],
    };
    for (let sample = 0; sample < ownerReceivers.length; sample++) {
      for (const stage of ["raw", "resolved", "surface"]) {
        const channels = stage === "surface" ? 3 : 1;
        for (let channel = 0; channel < channels; channel++) {
          const first = ownerWitness[0].samples[sample][stage][channel];
          const second = ownerWitness[1].samples[sample][stage][channel];
          const binary16Tolerance =
            (2.0 * Math.max(Math.abs(first), Math.abs(second), 1.0)) / 1024.0;
          const tolerance =
            binary16Tolerance +
            spatialFraction * Math.max(Math.abs(first), Math.abs(second), 1.0) +
            (stage === "resolved"
              ? Math.max(Math.abs(first), Math.abs(second), 1.0) / 128.0
              : 0.0);
          const delta = Math.abs(second - first);
          stageDeltas[stage].push(delta);
          expect(delta)
            .withContext(
              `${stage} fixed-world A/B invariance tolerance=${tolerance} ${ownerContext}`,
            )
            .toBeLessThanOrEqual(tolerance);
          const legacyFirst =
            legacyOwnerWitness[0].samples[sample][stage][channel];
          const legacySecond =
            legacyOwnerWitness[1].samples[sample][stage][channel];
          legacyStageDeltas[stage].push(Math.abs(legacySecond - legacyFirst));
        }
      }
    }
    for (const stage of ["raw", "resolved", "surface"]) {
      expect(Math.max(...legacyStageDeltas[stage]))
        .withContext(
          `mapped-radius ${stage} mutation must fail ${JSON.stringify({ stageDeltas, legacyStageDeltas, ownerContext })}`,
        )
        .toBeGreaterThan(Math.max(...stageDeltas[stage]) + 0.002);
    }
  });

  it("provides read-only capability preflight", function () {
    scene = createScene();
    const fetch = spyOn(Resource, "fetchArrayBuffer").and.callThrough();
    const requestRender = spyOn(scene, "requestRender").and.callThrough();

    expect(typeof SceneGISEnvironmentEffects.isSupported(scene)).toBe(
      "boolean",
    );
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(requestRender).not.toHaveBeenCalled();
    expect(function () {
      SceneGISEnvironmentEffects.isSupported({});
    }).toThrowDeveloperError();
  });

  it("accepts caller-owned Globe Moon and gated native environment flags", function () {
    connectGlobeWithDeferredAssets();
    const moon = {
      show: true,
      isDestroyed: function () {
        return false;
      },
      destroy: function () {
        return undefined;
      },
    };
    scene.moon = moon;
    const conflictCases = [
      {
        enable: () => (scene.skyAtmosphere = { show: true }),
        disable: () => (scene.skyAtmosphere = undefined),
      },
      {
        enable: () => (scene.skyBox = { show: true }),
        disable: () => (scene.skyBox = undefined),
      },
      {
        enable: () => (scene.sun = { show: true }),
        disable: () => (scene.sun = undefined),
      },
      {
        enable: () => (scene.sunBloom = true),
        disable: () => (scene.sunBloom = false),
      },
      {
        enable: () => (scene.fog.enabled = true),
        disable: () => (scene.fog.enabled = false),
      },
      {
        enable: () => (scene.globe.showGroundAtmosphere = true),
        disable: () => (scene.globe.showGroundAtmosphere = false),
      },
    ];
    const firstUpdate = function () {
      effects.firstUpdate(scene, scene.frameState.time);
    };

    for (const conflict of conflictCases) {
      conflict.enable();
      expect(firstUpdate).not.toThrow();
      expect(scene._sceneGISEnvironmentEffectsPipeline).toBe(effects._pipeline);
      conflict.disable();
    }
    expect(Resource.fetchArrayBuffer).toHaveBeenCalledTimes(3);
    expect(scene.moon).toBe(moon);
    expect(scene.moon.show).toBe(true);
  });

  it("rejects duplicate bloom while allowing custom primary and gated Globe lighting", function () {
    scene = createScene();
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.globe.enableLighting = true;
    scene.highDynamicRange = true;
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
    });
    effects.connectedCallback({});
    const fetch = spyOn(Resource, "fetchArrayBuffer").and.callThrough();

    scene.postProcessStages.bloom.enabled = true;
    expect(function () {
      effects.firstUpdate(scene, scene.frameState.time);
    }).toThrowDeveloperError();
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
    expect(effects._pipeline).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    scene.postProcessStages.bloom.enabled = false;

    const customLight = new DirectionalLight({
      direction: Cartesian3.UNIT_X,
    });
    scene.light = customLight;
    expect(() =>
      effects.firstUpdate(scene, scene.frameState.time),
    ).not.toThrow();
    expect(scene.light).toBe(customLight);
    expect(scene.globe.enableLighting).toBe(true);
  });

  it("keeps Globe shadow toggles warm and releases the exact atlas lifecycle", async function () {
    const fetchArrayBuffer = Resource.fetchArrayBuffer;
    let acquiredBeforeResourceRequest = false;
    const requestedAssetUrls = [];
    await connectControlledCloudMode("globe", function () {
      scene.moon = new Moon();
      scene.moon.show = false;
      scene.moon.textureUrl = "caller-moon.webp";
      spyOn(Resource, "fetchArrayBuffer").and.callFake(function (...args) {
        acquiredBeforeResourceRequest =
          scene.globe.depthTestAgainstTerrain === true;
        requestedAssetUrls.push(String(args[0]));
        return fetchArrayBuffer.apply(Resource, args);
      });
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const callerLight = effects._celestialPreviousLight;
    const callerMoonTextureUrl = effects._celestialPreviousMoonTextureUrl;
    expect(callerLight instanceof SunLight).toBe(true);
    expect(acquiredBeforeResourceRequest).toBe(true);
    expect(scene.light instanceof DirectionalLight).toBe(true);
    expect(scene.light).toBe(effects._directionalLight);
    expect(scene.moon.textureUrl).toContain(
      "Assets/SceneGIS/Environment/Moon/color_large.webp",
    );
    expect(scene.globe.depthTestAgainstTerrain).toBe(true);
    expect(requestedAssetUrls.length).toBe(8);
    expect(
      requestedAssetUrls.some((url) => url.endsWith("globe-shape.bin")),
    ).toBe(true);
    expect(
      requestedAssetUrls.some((url) => url.endsWith("globe-detail.bin")),
    ).toBe(true);
    expect(
      requestedAssetUrls.some((url) => url.endsWith("globe-weather.bin")),
    ).toBe(true);
    expect(
      requestedAssetUrls.some((url) => url.endsWith("globe-turbulence.bin")),
    ).toBe(true);
    expect(
      requestedAssetUrls.some((url) => url.endsWith("globe-stbn.bin")),
    ).toBe(true);
    expect(requestedAssetUrls.some((url) => /[/\\]shape\.bin$/.test(url))).toBe(
      false,
    );
    const pipeline = effects._pipeline;
    const cloudResources = pipeline._resources;
    expect(cloudResources.cloudShapeTexture.sizeInBytes).toBe(2097152);
    expect(cloudResources.cloudOccupancyTexture.sizeInBytes).toBe(2396745);
    expect(cloudResources.cloudDetailTexture.sizeInBytes).toBe(32768);
    expect(cloudResources.cloudWeatherTexture.sizeInBytes).toBe(1398101);
    expect(cloudResources.cloudTurbulenceTexture.sizeInBytes).toBe(87381);
    expect(cloudResources.cloudStbnTexture.sizeInBytes).toBe(1048576);
    expect(cloudResources.cloudShapeTexture.sampler.minificationFilter).toBe(
      TextureMinificationFilter.LINEAR,
    );
    expect(cloudResources.cloudDetailTexture.sampler.minificationFilter).toBe(
      TextureMinificationFilter.LINEAR,
    );
    expect(cloudResources.cloudWeatherTexture.sampler.minificationFilter).toBe(
      TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
    );
    expect(
      cloudResources.cloudTurbulenceTexture.sampler.minificationFilter,
    ).toBe(TextureMinificationFilter.LINEAR_MIPMAP_LINEAR);
    expect(pipeline._bloomPass._targets).toBeUndefined();
    const highShadow = pipeline._cloudShadowPass._atlas;
    const texture = highShadow.currentFramebuffer.getColorTexture(0);
    expect(texture.width).toBe(1536);
    expect(texture.height).toBe(1536);
    expect(texture.width * texture.height * 4 * 2).toBe(18874368);
    expect(highShadow.currentFramebuffer.getColorTexture(1).sizeInBytes).toBe(
      18874368,
    );
    expect(highShadow.historyFramebuffer0.getColorTexture(0).sizeInBytes).toBe(
      18874368,
    );
    expect(highShadow.historyFramebuffer1.getColorTexture(0).sizeInBytes).toBe(
      18874368,
    );
    expect(4 * texture.width * texture.height * 4 * 2).toBe(75497472);
    expect(highShadow.resolveProgram).toBeDefined();
    expect(highShadow.resolveCommand).toBeDefined();
    expect(pipeline._cloudShadowPass._cascadeCount).toBe(3);
    expect(pipeline._uniformMap.u_cloudPrimarySteps()).toBe(64);
    expect(pipeline._uniformMap.u_cloudFineSteps()).toBe(4);
    expect(pipeline._uniformMap.u_cloudSunSteps()).toBe(4);
    expect(pipeline._uniformMap.u_cloudUseDetail()).toBe(true);
    expect(pipeline._uniformMap.u_sceneGISShadowSteps()).toBe(50);
    const stablePosition = Cartesian3.fromDegrees(15.0, 45.0, 500.0);
    scene.camera.setView({
      destination: stablePosition,
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-20.0),
        roll: 0.0,
      },
    });
    effects.update(scene, scene.frameState.time);
    function expectWorldAnchoredShadowGrid() {
      for (
        let cascade = 0;
        cascade < pipeline._cloudShadowPass._cascadeCount;
        cascade++
      ) {
        const center = pipeline._cloudShadowPass._centers[cascade];
        const texel =
          (pipeline._cloudShadowPass._halfSizes[cascade].x * 2.0) /
          pipeline._cloudShadowPass._atlas.resolution;
        const projectedX =
          Cartesian3.dot(center, pipeline._cloudShadowPass._lightRightWorld) /
          texel;
        const projectedY =
          Cartesian3.dot(center, pipeline._cloudShadowPass._lightUpWorld) /
          texel;
        expect(projectedX).toEqualEpsilon(Math.round(projectedX), 1.0e-6);
        expect(projectedY).toEqualEpsilon(Math.round(projectedY), 1.0e-6);
        const clipCenter = Matrix4.multiplyByPoint(
          pipeline._cloudShadowPass._matrices[cascade],
          center,
          new Cartesian3(),
        );
        const reconstructedCenter = Matrix4.multiplyByPoint(
          pipeline._cloudShadowPass._inverseMatrices[cascade],
          clipCenter,
          new Cartesian3(),
        );
        expect(clipCenter.x).toEqualEpsilon(0.0, 1.0e-9);
        expect(clipCenter.y).toEqualEpsilon(0.0, 1.0e-9);
        expect(clipCenter.z).toEqualEpsilon(0.0, 1.0e-9);
        expect(Cartesian3.equalsEpsilon(center, reconstructedCenter, 1.0e-9))
          .withContext("full ECEF shadow forward/inverse agreement")
          .toBe(true);
      }
    }
    expectWorldAnchoredShadowGrid();
    pipeline._cloudShadowPass._halfSizes.forEach(function (halfSize) {
      expect(halfSize.x).toBe(halfSize.y);
    });
    scene.camera.setView({
      destination: stablePosition,
      orientation: {
        heading: CesiumMath.PI_OVER_TWO,
        pitch: CesiumMath.toRadians(-20.0),
        roll: 0.0,
      },
    });
    effects.update(scene, scene.frameState.time);
    expectWorldAnchoredShadowGrid();
    const stableShadowRightWorld = Cartesian3.clone(
      pipeline._cloudShadowPass._lightRightWorld,
    );
    const stableShadowUpWorld = Cartesian3.clone(
      pipeline._cloudShadowPass._lightUpWorld,
    );
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(20.0, 45.0, 500.0),
      orientation: {
        heading: CesiumMath.PI_OVER_TWO,
        pitch: CesiumMath.toRadians(-20.0),
        roll: 0.0,
      },
    });
    effects.update(scene, scene.frameState.time);
    expectWorldAnchoredShadowGrid();
    expect(
      Cartesian3.equalsEpsilon(
        pipeline._cloudShadowPass._lightRightWorld,
        stableShadowRightWorld,
        1.0e-12,
      ),
    )
      .withContext("fixed ECEF light-right basis across camera motion")
      .toBe(true);
    expect(
      Cartesian3.equalsEpsilon(
        pipeline._cloudShadowPass._lightUpWorld,
        stableShadowUpWorld,
        1.0e-12,
      ),
    )
      .withContext("fixed ECEF light-up basis across camera motion")
      .toBe(true);
    const resourceKeys = Object.keys(pipeline._resources).sort();
    effects.cloudQuality = "low";
    effects.update(scene, scene.frameState.time);
    const lowShadow = pipeline._cloudShadowPass._atlas;
    const lowTexture = lowShadow.currentFramebuffer.getColorTexture(0);
    expect(lowShadow).not.toBe(highShadow);
    expect(lowTexture.width).toBe(512);
    expect(lowTexture.height).toBe(512);
    expect(lowTexture.width * lowTexture.height * 4 * 2).toBe(2097152);
    expect(3 * lowTexture.width * lowTexture.height * 4 * 2).toBe(6291456);
    expect(4 * lowTexture.width * lowTexture.height * 4 * 2).toBe(8388608);
    expect(pipeline._cloudShadowPass._cascadeCount).toBe(2);
    expect(pipeline._uniformMap.u_cloudPrimarySteps()).toBe(32);
    expect(pipeline._uniformMap.u_cloudFineSteps()).toBe(1);
    expect(pipeline._uniformMap.u_cloudSunSteps()).toBe(2);
    expect(pipeline._uniformMap.u_cloudUseDetail()).toBe(false);
    expect(pipeline._uniformMap.u_sceneGISShadowSteps()).toBe(25);
    effects.cloudQuality = "medium";
    effects.update(scene, scene.frameState.time);
    const mediumShadow = pipeline._cloudShadowPass._atlas;
    const mediumTexture = mediumShadow.currentFramebuffer.getColorTexture(0);
    expect(mediumShadow).not.toBe(highShadow);
    expect(mediumShadow).not.toBe(lowShadow);
    expect(mediumTexture.width).toBe(1024);
    expect(mediumTexture.height).toBe(1024);
    expect(mediumTexture.width * mediumTexture.height * 4 * 2).toBe(8388608);
    expect(3 * mediumTexture.width * mediumTexture.height * 4 * 2).toBe(
      25165824,
    );
    expect(4 * mediumTexture.width * mediumTexture.height * 4 * 2).toBe(
      33554432,
    );
    expect(pipeline._cloudShadowPass._cascadeCount).toBe(3);
    expect(pipeline._uniformMap.u_cloudPrimarySteps()).toBe(64);
    expect(pipeline._uniformMap.u_cloudFineSteps()).toBe(4);
    expect(pipeline._uniformMap.u_cloudSunSteps()).toBe(3);
    expect(pipeline._uniformMap.u_cloudUseDetail()).toBe(true);
    expect(pipeline._uniformMap.u_sceneGISShadowSteps()).toBe(50);
    expect(Object.keys(pipeline._resources).sort()).toEqual(resourceKeys);
    const shadow = mediumShadow;
    const requestRender = spyOn(scene, "requestRender").and.callThrough();

    effects.showCloudShadows = false;
    effects.showCrepuscularRays = false;
    effects.update(scene, scene.frameState.time);
    expect(pipeline._cloudShadowPass._atlas).toBe(shadow);
    expect(scene.frameState._sceneGISGlobeLighting.showCloudShadows).toBe(
      false,
    );
    expect(scene.frameState._sceneGISGlobeLighting.showCrepuscularRays).toBe(
      false,
    );
    effects.surfaceRadianceScale = 4.0;
    effects.update(scene, scene.frameState.time);
    expect(pipeline._cloudShadowPass._atlas).toBe(shadow);
    expect(pipeline._uniformMap.u_surfaceRadianceScale()).toBe(4.0);
    expect(scene.frameState._sceneGISGlobeLighting.surfaceRadianceScale).toBe(
      4.0,
    );
    expect(requestRender).toHaveBeenCalledTimes(3);

    requestRender.calls.reset();
    effects.showCloudShadows = false;
    effects.showCrepuscularRays = false;
    effects.surfaceRadianceScale = 4.0;
    expect(requestRender).not.toHaveBeenCalled();

    const moonHistoryReason =
      pipeline._cloudPass._historyDiagnostics.resetReason;
    effects.showMoonlight = false;
    effects.moonlightIntensity = 2.0;
    effects.update(scene, scene.frameState.time);
    expect(requestRender).toHaveBeenCalledTimes(2);
    expect(pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
      moonHistoryReason,
    );
    expect(scene.light).toBe(effects._directionalLight);

    effects.showCloudShadows = true;
    effects.showCrepuscularRays = true;
    effects.showClouds = false;
    effects.update(scene, scene.frameState.time);
    expect(scene.frameState._sceneGISGlobeLighting.showCloudShadows).toBe(
      false,
    );
    expect(scene.frameState._sceneGISGlobeLighting.showCrepuscularRays).toBe(
      false,
    );

    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showBloom = false;
    effects.showLensFlare = false;
    const input = scene.context.defaultTexture;
    const resetReason = pipeline._cloudPass._historyDiagnostics.resetReason;
    expect(pipeline.executeHdr(scene.context, input, input, input)).toBe(input);
    expect(pipeline._bloomPass._targets).toBeUndefined();
    expect(pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
      resetReason,
    );

    effects.showBloom = true;
    const bloomOutput = pipeline.executeHdr(scene.context, input, input, input);
    const bloomResources = pipeline._bloomPass._targets;
    const thresholdFramebuffer =
      bloomResources.thresholdFramebuffer.framebuffer;
    const blurFramebuffer = bloomResources.blurFramebuffer.framebuffer;
    const compositeFramebuffer =
      bloomResources.compositeFramebuffer.framebuffer;
    expect(bloomOutput).toBe(
      bloomResources.compositeFramebuffer.getColorTexture(0),
    );
    expect(bloomResources.thresholdFramebuffer.depthStencilTexture).toBe(
      undefined,
    );
    expect(bloomResources.blurFramebuffer.depthStencilTexture).toBeUndefined();
    expect(
      bloomResources.compositeFramebuffer.depthStencilTexture,
    ).toBeUndefined();
    expect(
      bloomResources.width * bloomResources.height * 8 +
        bloomResources.halfWidth * bloomResources.halfHeight * 16,
    ).toBe(
      8 * input.width * input.height +
        16 * Math.ceil(input.width / 2) * Math.ceil(input.height / 2),
    );
    expect(bloomResources.thresholdProgram).toBeDefined();
    expect(bloomResources.blurProgram).toBeDefined();
    expect(bloomResources.compositeProgram).toBeDefined();
    expect(bloomResources.thresholdCommand).toBeDefined();
    expect(bloomResources.horizontalBlurCommand).toBeDefined();
    expect(bloomResources.verticalBlurCommand).toBeDefined();
    expect(bloomResources.compositeCommand).toBeDefined();

    const bloomErrors = [];
    const removeBloomErrorListener = effects.errorEvent.addEventListener(
      function (controller, error) {
        bloomErrors.push({ controller, error });
      },
    );
    scene.postProcessStages.bloom.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(bloomErrors.length).toBe(1);
    expect(bloomErrors[0].error.message).toContain("post-process bloom");
    expect(pipeline._bloomPass._targets).toBe(bloomResources);
    scene.postProcessStages.bloom.enabled = false;
    removeBloomErrorListener();

    effects.enabled = false;
    expect(pipeline._bloomPass._targets).toBe(bloomResources);
    expect(pipeline._cloudShadowPass._atlas).toBeUndefined();
    expect(scene.frameState._sceneGISGlobeLighting).toBeUndefined();
    expect(scene.globe.depthTestAgainstTerrain).toBe(false);
    expect(scene.light).toBe(callerLight);
    expect(scene.moon.textureUrl).toBe(callerMoonTextureUrl);

    scene.globe.depthTestAgainstTerrain = true;
    effects.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(scene.globe.depthTestAgainstTerrain).toBe(true);
    effects.enabled = false;
    expect(scene.globe.depthTestAgainstTerrain).toBe(true);

    scene.globe.depthTestAgainstTerrain = false;
    effects.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(scene.globe.depthTestAgainstTerrain).toBe(true);
    const errors = [];
    effects.errorEvent.addEventListener(function (controller, error) {
      errors.push({ controller, error });
    });
    scene.globe.depthTestAgainstTerrain = false;
    effects.update(scene, scene.frameState.time);
    expect(errors.length).toBe(1);
    expect(errors[0].controller).toBe(effects);
    expect(errors[0].error.message).toContain("depthTestAgainstTerrain");
    expect(scene.globe.depthTestAgainstTerrain).toBe(false);

    effects.enabled = false;
    effects.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(scene.globe.depthTestAgainstTerrain).toBe(true);
    effects.disconnectedCallback(effects._element);
    expect(scene.globe.depthTestAgainstTerrain).toBe(false);
    expect(pipeline._bloomPass._targets).toBeUndefined();
    expect(thresholdFramebuffer.isDestroyed()).toBe(true);
    expect(blurFramebuffer.isDestroyed()).toBe(true);
    expect(compositeFramebuffer.isDestroyed()).toBe(true);
  });

  it("keeps the actual Moon direction through the Nanjing dawn transition", async function () {
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
      scene.camera.setView({
        destination: Cartesian3.fromDegrees(118.77857, 32.03584, 321),
        orientation: { heading: 0.0, pitch: -0.15, roll: 0.0 },
      });
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const pipeline = effects._pipeline;
    const resources = pipeline._resources;
    const reference = pipeline._frame.vertical;
    const receiverDirections = [];
    for (const minute of [49, 50, 51]) {
      const time = JulianDate.fromIso8601(`2026-11-24T21:${minute}:00Z`);
      scene.renderForSpecs(time);
      effects.update(scene, time);
      expect(Cartesian3.dot(reference, pipeline._sunDirection)).toBeLessThan(
        0.0,
      );
      expect(
        Cartesian3.dot(reference, pipeline._moonDirection),
      ).toBeGreaterThan(0.2);
      expect(pipeline._primaryLightDirection).toEqual(pipeline._moonDirection);
      expect(pipeline._secondarySunWeight).toBe(1.0 - pipeline._nightFactor);
      expect(pipeline._secondarySunWeight).toBeGreaterThan(0.0);
      expect(pipeline._primaryLightScale.x).toEqualEpsilon(
        pipeline._moonIrradiance.x / (1.474 * sunToScene[0]),
        1.0e-12,
      );
      receiverDirections.push(
        Cartesian3.clone(pipeline._primaryLightDirection),
      );
    }
    expect(
      Cartesian3.angleBetween(receiverDirections[0], receiverDirections[2]),
    ).toBeLessThan(0.01);
    expect(pipeline._resources).toBe(resources);

    scene.light = new DirectionalLight({ direction: Cartesian3.UNIT_Z });
    effects.update(scene, scene.frameState.time);
    expect(pipeline._primaryLightDirection).toEqual(
      new Cartesian3(0.0, 0.0, -1.0),
    );
    expect(pipeline._secondarySunWeight).toBe(0.0);
  });

  it("keeps the actual Moon direction during Planar twilight", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const time = scene.frameState.time;
    const pipeline = effects._pipeline;
    const twilightSunZ = Math.sin(CesiumMath.toRadians(-11.1));
    environment.sunDirection = new Cartesian3(
      Math.sqrt(1.0 - twilightSunZ * twilightSunZ),
      0.0,
      twilightSunZ,
    );
    environment.moonDirection = new Cartesian3(-Math.sqrt(0.9375), 0.0, 0.25);
    environment.update(scene, time);
    effects.update(scene, time);
    expect(pipeline._nightFactor).toBeLessThan(1.0);
    expect(pipeline._moonContribution).toBeGreaterThan(0.0);
    expect(pipeline._primaryLightDirection).toEqual(environment.moonDirection);
  });

  it("publishes Planar P11 Moon phase and primary light with stable ownership and warm history", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const time = scene.frameState.time;
    const pipeline = effects._pipeline;
    const resources = pipeline._resources;
    const light = scene.light;
    const callerLight = environment._capturedLight;
    const dayColor = Color.clone(light.color);
    const dayIntensity = light.intensity;
    const update = () => {
      environment.update(scene, time);
      effects.update(scene, time);
    };
    expect(pipeline._primaryLightScale).toEqual(Cartesian3.ONE);
    environment.sunDirection = new Cartesian3(0, 0, -1);
    environment.moonDirection = Cartesian3.UNIT_Z;
    update();
    expect(pipeline._nightFactor).toBe(1);
    expect(pipeline._moonPhase).toBe(1);
    expect(pipeline._moonContribution).toBe(1);
    expect(pipeline._moonIrradiance).toEqual(new Cartesian3(0.12, 0.16, 0.22));
    expect(pipeline._primaryLightScale).toEqualEpsilon(
      new Cartesian3(
        0.12 / (1.474 * sunToScene[0]),
        0.16 / (1.8504 * sunToScene[1]),
        0.22 / (1.91198 * sunToScene[2]),
      ),
      1e-12,
    );
    expect(scene.light).toBe(light);
    expect(light.direction).toEqual(new Cartesian3(0, 0, -1));
    expect(light.color).toEqual(new Color(0.12, 0.16, 0.22, 1));
    environment.update(scene, time);
    expect(light.color).toEqual(new Color(0.12, 0.16, 0.22, 1));
    expect(scene.frameState._sceneGISPlanarLighting.showCloudShadows).toBe(
      true,
    );
    expect(scene.frameState._sceneGISPlanarLighting.showCrepuscularRays).toBe(
      true,
    );
    scene.camera.setView({
      destination: new Cartesian3(2e7, -3e7, 1000),
      orientation: {
        direction: new Cartesian3(0, 0.95, 0.3122499),
        up: new Cartesian3(0, -0.3122499, 0.95),
      },
    });
    update();
    expect(pipeline._moonContribution).toBe(1);
    scene.renderForSpecs(time);
    scene.renderForSpecs(time);
    expect(pipeline._cloudPass._historyValid).toBe(true);
    const history = resources.cloudHistoryFramebuffer0;
    const shadow = pipeline._cloudShadowPass._atlas;
    effects.moonlightIntensity = 2;
    update();
    scene.renderForSpecs(time);
    expect(pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
      "primary-light-energy",
    );
    expect(pipeline._moonContribution).toBe(2);
    expect(pipeline._resources).toBe(resources);
    expect(resources.cloudHistoryFramebuffer0).toBe(history);
    expect(pipeline._cloudShadowPass._atlas).toBe(shadow);
    effects.showMoonlight = false;
    update();
    expect(pipeline._primaryLightScale).toEqual(Cartesian3.ZERO);
    expect(scene.frameState._sceneGISPlanarLighting.showCloudShadows).toBe(
      false,
    );
    expect(scene.frameState._sceneGISPlanarLighting.showCrepuscularRays).toBe(
      false,
    );
    expect(light.color).toEqual(Color.BLACK);
    effects.showMoonlight = true;
    effects.moonlightIntensity = 1;
    environment.sunDirection = new Cartesian3(-0.6, 0, -0.8);
    environment.moonDirection = new Cartesian3(-0.8, 0, 0.6);
    update();
    expect(pipeline._moonPhase).toEqualEpsilon(1 / Math.PI, 1e-12);
    expect(pipeline._primaryLightDirection).toEqualEpsilon(
      environment.moonDirection,
      1e-12,
    );
    environment.moonDirection = Cartesian3.UNIT_X;
    update();
    expect(pipeline._moonContribution).toBe(0);
    environment.moonDirection = environment.sunDirection;
    update();
    expect(pipeline._moonPhase).toEqualEpsilon(0, 1e-12);
    environment.moonDirection = Cartesian3.UNIT_Z;
    environment.sunDirection = Cartesian3.UNIT_Z;
    update();
    expect(pipeline._primaryLightScale).toEqual(Cartesian3.ONE);
    expect(light.color).toEqual(dayColor);
    expect(light.intensity).toBe(dayIntensity);
    environment.sunDirection = new Cartesian3(0, 0, -1);
    update();
    effects.enabled = false;
    expect(scene.light).toBe(light);
    expect(light.color).toEqual(dayColor);
    expect(light.direction).toEqual(Cartesian3.UNIT_Z);
    effects.enabled = true;
    update();
    expect(light.color).toEqual(new Color(0.12, 0.16, 0.22, 1));
    expect(scene.shadowMap.enabled).toBe(false);
    effects.disconnectedCallback(effects._element);
    expect(environment._advancedLightState).toBeUndefined();
    expect(light.color).toEqual(dayColor);
    environment.disconnectedCallback(environment._element);
    expect(scene.light).toBe(callerLight);
  });

  it("lights Planar P11 surface clouds fog and haze from the Moon on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const pipeline = effects._pipeline;
    environment.sunDirection = new Cartesian3(0, 0, -1);
    environment.moonDirection = Cartesian3.UNIT_Z;
    const time = scene.frameState.time;
    const update = () => {
      environment.update(scene, time);
      effects.update(scene, time);
    };
    update();
    copyConstantHalfTexture(
      pipeline._resources.transmittanceTexture,
      [1, 1, 1, 1],
    );
    copyConstantHalfTexture(
      pipeline._resources.irradianceTexture,
      [0, 0, 0, 1],
    );
    let length = 0;
    const fragment = `void main() {
      vec3 sun = u_sceneGISActualSunDirection;
      vec3 primary = normalize(u_sceneGISShadowSunDirection);
      vec3 position = vec3(0,0,1000);
      vec3 beam; vec3 sky; vec3 result;
      if (gl_FragCoord.x < 2.0) {
        sceneGISPlanarSurfaceIrradiance(position.z, beam, sky);
        result = gl_FragCoord.x < 1.0 ? beam * u_sceneGISPrimaryLightScale : sky;
      } else if (gl_FragCoord.x < 4.0) {
        sceneGISCloudIncidentIrradiance(u_sceneGISTransmittanceTexture,
          u_sceneGISIrradianceTexture, position, vec3(0), sun, primary,
          u_sceneGISPrimaryLightScale, beam, sky);
        result = gl_FragCoord.x < 3.0 ? beam : sky;
      } else if (gl_FragCoord.x < 5.0) {
        result = sceneGISApplyExponentialHeightFog(u_sceneGISTransmittanceTexture, u_sceneGISIrradianceTexture,
          vec3(0), position, primary, sun, 1000.0, u_testLength,
          0.0001, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 8.0);
      } else {
        out_FragColor = sceneGISPlanarCloudHaze(u_sceneGISTransmittanceTexture,
          u_sceneGISIrradianceTexture, position, primary, sun, 1000.0, u_testLength, 0.4,
          0.0, 0.0, 0.0);
        return;
      }
      out_FragColor = vec4(result, 1);
    }`;
    const render = () =>
      executeHalfFloatQuad(
        [
          planarLighting.source,
          heightFogSource,
          cloudSource,
          planarCloudTransportSource,
          "uniform float u_testLength;",
          fragment,
        ],
        {
          width: 6,
          uniformMap: {
            ...planarLighting.createUniformMap(
              () => scene.frameState._sceneGISPlanarLighting,
            ),
            u_testLength: () => length,
          },
        },
      );
    const lit = render();
    for (const index of [0, 2]) {
      expect(lit[index].slice(0, 3)).toEqualEpsilon([0.12, 0.16, 0.22], 0.0002);
    }
    expect(lit[1].slice(0, 3)).toEqualEpsilon([0.02, 0.036, 0.06], 0.00005);
    expect(lit[3]).toEqual(lit[1]);
    expect(rgbEnergy(lit[4])).toBeGreaterThan(0);
    length = 1000;
    const shadowed = render();
    expect(shadowed[4].slice(0, 3)).toEqual([0, 0, 0]);
    expect(rgbEnergy(shadowed[5])).toBeLessThan(rgbEnergy(lit[5]));
    expect(shadowed[5][3]).toBe(lit[5][3]);
    effects.showMoonlight = false;
    update();
    length = 0;
    const off = render();
    for (const index of [0, 2, 4]) {
      expect(off[index].slice(0, 3)).toEqual([0, 0, 0]);
    }
    expect(off[1]).toEqual(lit[1]);
    expect(off[3]).toEqual(lit[3]);
    expect(off[5]).toEqual(shadowed[5]);
    // Real receiver and Beer producer exercise the CPU/shader connection.
    effects.showMoonlight = true;
    effects.surfaceRadianceScale = 10;
    effects.cloudDensity = 1;
    effects.cloudQuality = "low";
    installSolidCloudTestTextures();
    scene.canvas.width = 16;
    scene.canvas.height = 16;
    scene.world.baseColor = new Color(0.4, 0.4, 0.4, 1);
    scene.camera.setView({
      destination: new Cartesian3(200000, 100000, 500),
      orientation: {
        direction: new Cartesian3(0, 0, -1),
        up: Cartesian3.UNIT_Y,
      },
    });
    const surface = () => {
      update();
      scene.renderForSpecs(time);
      return readCenterPixel();
    };
    effects.showCloudShadows = false;
    const surfaceLit = surface();
    effects.showCloudShadows = true;
    const surfaceShadow = surface();
    expect(rgbEnergy(surfaceShadow)).toBeLessThan(rgbEnergy(surfaceLit));
    effects.showMoonlight = false;
    const ambient = surface();
    expect(rgbEnergy(ambient)).toBeGreaterThan(0);
    expect(rgbEnergy(ambient)).toBeLessThan(rgbEnergy(surfaceLit));
    effects.showCloudShadows = false;
    expect(surface()).toEqual(ambient);
  });

  it("uses one camera-independent Globe primary light and leaves native shadows caller-owned", function () {
    connectGlobeWithDeferredAssets(true);
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const callerMoon = new Moon();
    callerMoon.textureUrl = "caller-owned-moon.webp";
    scene.moon = callerMoon;
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(15.0, 45.0, 500.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-20.0),
        roll: 0.0,
      },
    });

    const dayTime = JulianDate.fromIso8601("2026-06-21T10:30:00Z");
    const callerShadowEnabled = scene.shadowMap.enabled;
    const callerGlobeShadows = scene.globe.shadows;
    effects.firstUpdate(scene, dayTime);
    const capturedMoon = scene.moon;
    const callerMoonTextureUrl = effects._celestialPreviousMoonTextureUrl;
    const callerLight = effects._celestialPreviousLight;
    const pipeline = effects._pipeline;
    const day = pipeline.getPrimaryLightState();
    expect(effects.ready).toBe(false);
    expect(pipeline._nightFactor).toBe(0.0);
    expect(day.moonContribution).toBe(0.0);
    expect(day.scale.x).toEqualEpsilon(1.0, 1.0e-12);
    expect(day.scale.y).toEqualEpsilon(1.0, 1.0e-12);
    expect(day.scale.z).toEqualEpsilon(1.0, 1.0e-12);

    const nightTime = JulianDate.fromIso8601("2026-07-02T00:00:00Z");
    effects.update(scene, nightTime);
    const nightDirection = Cartesian3.clone(
      pipeline.getPrimaryLightState().direction,
    );
    const night = pipeline.getPrimaryLightState();
    expect(pipeline._nightFactor).toBe(1.0);
    expect(night.moonContribution).toBeGreaterThan(0.0);
    expect(Cartesian3.maximumComponent(night.scale)).toBeGreaterThan(0.0);
    expect(scene.shadowMap.enabled).toBe(callerShadowEnabled);
    expect(scene.globe.shadows).toBe(callerGlobeShadows);
    expect(
      Cartesian3.equalsEpsilon(
        scene.light.direction,
        Cartesian3.negate(nightDirection, new Cartesian3()),
        1.0e-12,
      ),
    ).toBe(true);

    const fixedTransform = Transforms.computeIcrfToCentralBodyFixedMatrix(
      nightTime,
      new Matrix3(),
    );
    const sunInertial =
      Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(
        nightTime,
        new Cartesian3(),
      );
    const moonInertial =
      Simon1994PlanetaryPositions.computeMoonPositionInEarthInertialFrame(
        nightTime,
        new Cartesian3(),
      );
    const sunFixed = Matrix3.multiplyByVector(
      fixedTransform,
      sunInertial,
      new Cartesian3(),
    );
    const moonFixed = Matrix3.multiplyByVector(
      fixedTransform,
      moonInertial,
      new Cartesian3(),
    );
    const surfacePosition = Ellipsoid.WGS84.scaleToGeodeticSurface(
      scene.camera.positionWC,
      new Cartesian3(),
    );
    const lambertPhase = function (observer, light, moon) {
      const toObserver = Cartesian3.normalize(
        Cartesian3.subtract(observer, moon, new Cartesian3()),
        new Cartesian3(),
      );
      const toLight = Cartesian3.normalize(
        Cartesian3.subtract(light, moon, new Cartesian3()),
        new Cartesian3(),
      );
      const angle = Math.acos(
        CesiumMath.clamp(Cartesian3.dot(toObserver, toLight), -1.0, 1.0),
      );
      return (Math.sin(angle) + (Math.PI - angle) * Math.cos(angle)) / Math.PI;
    };
    const fixedPhase = lambertPhase(surfacePosition, sunFixed, moonFixed);
    const mixedFrameMutation = lambertPhase(
      surfacePosition,
      sunInertial,
      moonFixed,
    );
    const lambertEndpoint = function (angle) {
      return (Math.sin(angle) + (Math.PI - angle) * Math.cos(angle)) / Math.PI;
    };
    expect(lambertEndpoint(0.0)).toBe(1.0);
    expect(lambertEndpoint(Math.PI)).toEqualEpsilon(0.0, 1.0e-15);
    // The live transform may be ICRF or its documented TEME fallback.
    // Compare in one inertial frame instead of baking a readiness-dependent
    // ECEF observer phase into an epoch golden.
    const observerInertial = Matrix3.multiplyByVector(
      Matrix3.transpose(fixedTransform, new Matrix3()),
      surfacePosition,
      new Cartesian3(),
    );
    const inertialPhase = lambertPhase(
      observerInertial,
      sunInertial,
      moonInertial,
    );
    expect(fixedPhase).toEqualEpsilon(inertialPhase, 1.0e-12);
    expect(mixedFrameMutation).not.toEqualEpsilon(inertialPhase, 1.0e-6);
    expect(pipeline._moonPhase).toEqualEpsilon(fixedPhase, 1.0e-12);
    expect(pipeline._moonPhase).not.toEqualEpsilon(mixedFrameMutation, 1.0e-6);

    const belowHorizonTime = JulianDate.addHours(
      nightTime,
      12.0,
      new JulianDate(),
    );
    effects.update(scene, belowHorizonTime);
    expect(pipeline._moonHorizonFactor).toBe(0.0);
    expect(pipeline.getPrimaryLightState().moonContribution).toBe(0.0);
    effects.update(scene, nightTime);
    expect(pipeline._moonHorizonFactor).toBe(1.0);
    expect(pipeline.getPrimaryLightState().moonContribution).toEqualEpsilon(
      pipeline._moonPhase * effects.moonlightIntensity,
      1.0e-12,
    );

    scene.camera.setView({
      destination: scene.camera.positionWC,
      orientation: {
        heading: CesiumMath.PI_OVER_TWO,
        pitch: CesiumMath.toRadians(-45.0),
        roll: 0.0,
      },
    });
    effects.update(scene, nightTime);
    expect(
      Cartesian3.equalsEpsilon(
        pipeline.getPrimaryLightState().direction,
        nightDirection,
        1.0e-12,
      ),
    ).toBe(true);

    const lifecycleErrors = [];
    effects.errorEvent.addEventListener(function (controller, error) {
      lifecycleErrors.push({ controller, error });
    });
    capturedMoon.textureUrl = "external-moon.webp";
    effects.update(scene, nightTime);
    expect(lifecycleErrors.length).toBe(1);
    expect(lifecycleErrors[0].controller).toBe(effects);
    effects.enabled = false;
    expect(capturedMoon.textureUrl).toBe("external-moon.webp");

    capturedMoon.textureUrl = callerMoonTextureUrl;
    effects.enabled = true;
    effects.update(scene, nightTime);
    const ownedMoonTextureUrl = capturedMoon.textureUrl;
    const replacementLight = new DirectionalLight({
      direction: Cartesian3.UNIT_Y,
    });
    scene.light = replacementLight;
    effects.update(scene, nightTime);
    expect(lifecycleErrors.length).toBe(1);
    expect(pipeline.getPrimaryLightState().direction).toEqual(
      Cartesian3.negate(replacementLight.direction, new Cartesian3()),
    );
    effects.enabled = false;
    expect(scene.light).toBe(replacementLight);
    expect(capturedMoon.textureUrl).toBe(callerMoonTextureUrl);

    scene.light = callerLight;
    effects.enabled = true;
    effects.update(scene, nightTime);
    const replacementMoon = new Moon();
    replacementMoon.textureUrl = ownedMoonTextureUrl;
    scene.moon = replacementMoon;
    effects.update(scene, nightTime);
    expect(lifecycleErrors.length).toBe(2);
    expect(lifecycleErrors[1].error.message).toContain("scene.moon");
    effects.enabled = false;
    expect(scene.moon).toBe(replacementMoon);
    expect(replacementMoon.textureUrl).toBe(ownedMoonTextureUrl);
    expect(capturedMoon.textureUrl).toBe(callerMoonTextureUrl);

    scene.moon = capturedMoon;
    effects.enabled = true;
    effects.update(scene, nightTime);
    scene.shadowMap.enabled = false;
    effects.update(scene, nightTime);
    expect(lifecycleErrors.length).toBe(2);
    effects.enabled = false;
    expect(scene.shadowMap.enabled).toBe(false);

    scene.globe.shadows = callerGlobeShadows;
    effects.enabled = true;
    effects.update(scene, nightTime);
    scene.globe.shadows = ShadowMode.RECEIVE_ONLY;
    effects.update(scene, nightTime);
    expect(lifecycleErrors.length).toBe(2);
    effects.enabled = false;
    expect(scene.globe.shadows).toBe(ShadowMode.RECEIVE_ONLY);

    scene.shadowMap.enabled = true;
    scene.globe.shadows = ShadowMode.ENABLED;
    effects.enabled = true;
    effects.update(scene, nightTime);
    effects.update(scene, dayTime);
    expect(scene.shadowMap.enabled).toBe(true);
    expect(scene.globe.shadows).toBe(ShadowMode.ENABLED);
    effects.showMoonlight = false;
    effects.update(scene, nightTime);
    expect(scene.shadowMap.enabled).toBe(true);
    expect(lifecycleErrors.length).toBe(2);
    effects.enabled = false;
    expect(scene.shadowMap.enabled).toBe(true);
    expect(scene.globe.shadows).toBe(ShadowMode.ENABLED);

    scene.shadowMap.enabled = false;
    scene.globe.shadows = callerGlobeShadows;
    effects.enabled = true;
    effects.update(scene, nightTime);
    effects.disconnectedCallback(effects._element);
    expect(scene.light).toBe(callerLight);
    expect(scene.moon).toBe(capturedMoon);
    expect(capturedMoon.textureUrl).toBe(callerMoonTextureUrl);
    expect(scene.shadowMap.enabled).toBe(callerShadowEnabled);
    expect(scene.globe.shadows).toBe(callerGlobeShadows);
  });

  it("skips inactive HDR work and reuses compatible bloom targets across resize and replacement", async function () {
    connectPlanar();
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showLensFlare = true;
    environment.sunDirection = new Cartesian3(0, 0, -1);
    environment.update(scene, scene.frameState.time);
    await publishPlanarResources();
    const pipeline = effects._pipeline;
    const context = scene.context;
    const small = new Texture({
      context,
      width: 5,
      height: 3,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const large = new Texture({
      context,
      width: 6,
      height: 4,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    function draw(input) {
      return pipeline.executeHdr(context, input, context.defaultTexture);
    }
    try {
      expect(draw(small) === small).toBeTrue();
      expect(pipeline._bloomPass._targets === undefined).toBeTrue();
      effects.showBloom = true;
      const first = draw(small);
      const bloom = pipeline._bloomPass._targets;
      const threshold = bloom.thresholdFramebuffer;
      const blur = bloom.blurFramebuffer;
      const drawThreshold = spyOn(
        bloom.thresholdCommand,
        "execute",
      ).and.callThrough();
      effects.bloomIntensity = 0;
      expect(draw(small) === small).toBeTrue();
      expect(drawThreshold).not.toHaveBeenCalled();
      effects.bloomIntensity = 0.2;
      const next = draw(large);
      expect(first.isDestroyed()).toBeTrue();
      expect(next.width).toBe(6);
      expect(threshold === bloom.thresholdFramebuffer).toBeTrue();
      expect(blur === bloom.blurFramebuffer).toBeTrue();
      const previous = pipeline._resources.vertexArray;
      const buffers = createLutBuffers();
      buffers.cloudShape = undefined;
      pipeline.publishResources(context, buffers);
      expect(previous.isDestroyed()).toBeTrue();
      for (const command of [
        bloom.thresholdCommand,
        bloom.horizontalBlurCommand,
        bloom.verticalBlurCommand,
        bloom.compositeCommand,
      ]) {
        expect(
          command.vertexArray === pipeline._resources.vertexArray,
        ).toBeTrue();
      }
      expect(draw(large) === next).toBeTrue();
    } finally {
      small.destroy();
      large.destroy();
    }
  });

  it("drops transient cloud textures after a failed resolve and resumes with clean history", async function () {
    await connectControlledCloudMode("planar");
    const pipeline = effects._pipeline;
    const context = scene.context;
    const source = context.defaultTexture;
    const resolve = spyOn(
      pipeline._resources.cloudResolveCommand,
      "execute",
    ).and.throwError("resolve failed");
    function render() {
      pipeline.executeHdr(context, source, source);
    }
    expect(render).toThrowError("resolve failed");
    expect(pipeline._cloudPass._lowColorTexture === undefined).toBeTrue();
    expect(pipeline._cloudPass._lowDistanceTexture === undefined).toBeTrue();
    expect(pipeline._cloudPass._historyColorTexture === undefined).toBeTrue();
    expect(
      pipeline._cloudPass._historyDistanceTexture === undefined,
    ).toBeTrue();
    expect(pipeline._depthTexture).toBeUndefined();
    expect(pipeline._cloudPass._historyValid).toBeFalse();
    resolve.and.callThrough();
    render();
    expect(pipeline._cloudPass._historyValid).toBeTrue();
  });

  it("keeps Planar P3 HDR lazy and warm, gates below-plane Sun, rejects native conflict and releases resized resources", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showBloom = true;
    scene.postProcessStages.bloom.enabled = true;
    expect(() =>
      effects.firstUpdate(scene, scene.frameState.time),
    ).toThrowDeveloperError();
    expect(effects._pipeline).toBeUndefined();
    expect(scene.postProcessStages.bloom.enabled).toBe(true);
    scene.postProcessStages.bloom.enabled = false;
    effects.showBloom = false;
    await publishPlanarResources();
    const pipeline = effects._pipeline;
    const input = scene.context.defaultTexture;
    expect(pipeline.executeHdr(scene.context, input, input, input)).toBe(input);
    expect(pipeline._bloomPass._targets).toBeUndefined();

    const resizeInput = new Texture({
      context: scene.context,
      width: 5,
      height: 3,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    try {
      effects.showLensFlare = true;
      environment.sunDirection = Cartesian3.UNIT_Z;
      environment.update(scene, scene.frameState.time);
      scene.camera.setView({
        destination: new Cartesian3(20000000, -30000000, 500),
        orientation: { direction: Cartesian3.UNIT_Z, up: Cartesian3.UNIT_Y },
      });
      const first = pipeline.executeHdr(scene.context, input, input, input);
      expect(first).not.toBe(input);
      expect(pipeline._bloomPass._sunLensVisible).toBe(true);
      const resources = pipeline._bloomPass._targets;
      const firstFbos = [
        resources.thresholdFramebuffer.framebuffer,
        resources.blurFramebuffer.framebuffer,
        resources.compositeFramebuffer.framebuffer,
      ];
      const resizeResult = pipeline.executeHdr(
        scene.context,
        resizeInput,
        input,
        input,
      );
      expect(resizeResult.width).toBe(5);
      expect(resizeResult.height).toBe(3);
      expect(pipeline._bloomPass._targets).toBe(resources);
      firstFbos.forEach((framebuffer) =>
        expect(framebuffer.isDestroyed()).toBe(true),
      );
      const textures = [
        resources.thresholdFramebuffer.getColorTexture(0),
        resources.blurFramebuffer.getColorTexture(0),
        resources.compositeFramebuffer.getColorTexture(0),
      ];
      expect(
        textures.reduce((bytes, texture) => bytes + texture.sizeInBytes, 0),
      ).toBe(216);
      const originalReason =
        pipeline._cloudPass._historyDiagnostics.resetReason;
      effects.showBloom = true;
      effects.bloomIntensity = 0.2;
      effects.lensFlareIntensity = 2;
      expect(pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
        originalReason,
      );
      environment.sunDirection = new Cartesian3(0, 0, -1);
      environment.update(scene, scene.frameState.time);
      scene.camera.setView({
        destination: new Cartesian3(20000000, -30000000, 500),
        orientation: {
          direction: new Cartesian3(0, 0, -1),
          up: Cartesian3.UNIT_Y,
        },
      });
      pipeline.executeHdr(scene.context, resizeInput, input, input);
      expect(pipeline._bloomPass._sunLensVisible).toBe(false);
      effects.showBloom = false;
      effects.showLensFlare = false;
      expect(
        pipeline.executeHdr(scene.context, resizeInput, input, input),
      ).toBe(resizeInput);
      expect(pipeline._bloomPass._targets).toBe(resources);
      effects.enabled = false;
      expect(pipeline._bloomPass._targets).toBe(resources);
      effects.disconnectedCallback(effects._element);
      textures.forEach((texture) => expect(texture.isDestroyed()).toBe(true));
      expect(resizeInput.isDestroyed()).toBe(false);
    } finally {
      resizeInput.destroy();
    }
  });

  async function verifyHdrArtifacts(mode) {
    await connectControlledCloudMode(mode);
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = false;
    effects.showBloom = false;
    effects.showLensFlare = true;
    effects.bloomThreshold = 10.0;
    effects.bloomIntensity = 0.05;
    effects.lensFlareIntensity = 64.0;
    effects.update(scene, scene.frameState.time);

    const width = 32;
    const height = 16;
    function makeTexture(valueOrCallback) {
      const values = new Uint16Array(width * height * 4);
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) {
          const value =
            typeof valueOrCallback === "function"
              ? valueOrCallback(x, y)
              : valueOrCallback;
          values.set(value.map(encodeFloat16), (y * width + x) * 4);
        }
      }
      return new Texture({
        context: scene.context,
        width,
        height,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        source: { arrayBufferView: values },
      });
    }

    const dimmed = makeTexture([8.0, 8.0, 8.0, 0.25]);
    const clearDepth = makeTexture([1.0, 1.0, 1.0, 1.0]);
    const finiteDepth = makeTexture([0.5, 0.5, 0.5, 1.0]);
    const linearClearDepth = makeTexture([0.0, 0.0, 0.0, 1.0]);
    const pipeline = effects._pipeline;
    pipeline.executeHdr(scene.context, dimmed, clearDepth, clearDepth);
    const sunDirection = Cartesian3.clone(pipeline._sunDirection);
    const referenceUp =
      Math.abs(Cartesian3.dot(sunDirection, Cartesian3.UNIT_Z)) < 0.9
        ? Cartesian3.UNIT_Z
        : Cartesian3.UNIT_Y;
    const right = Cartesian3.normalize(
      Cartesian3.cross(sunDirection, referenceUp, new Cartesian3()),
      new Cartesian3(),
    );
    const viewDirection = Cartesian3.normalize(
      Cartesian3.add(
        sunDirection,
        Cartesian3.multiplyByScalar(right, 0.35, new Cartesian3()),
        new Cartesian3(),
      ),
      new Cartesian3(),
    );
    const viewRight = Cartesian3.normalize(
      Cartesian3.cross(viewDirection, referenceUp, new Cartesian3()),
      new Cartesian3(),
    );
    const viewUp = Cartesian3.normalize(
      Cartesian3.cross(viewRight, viewDirection, new Cartesian3()),
      new Cartesian3(),
    );
    Cartesian3.clone(viewDirection, scene.camera.direction);
    Cartesian3.clone(viewUp, scene.camera.up);
    Cartesian3.clone(viewRight, scene.camera.right);
    pipeline.executeHdr(scene.context, dimmed, clearDepth, clearDepth);
    const sunUv = Cartesian2.clone(pipeline._bloomPass._sunViewportCoordinates);
    const sourceX = Math.min(
      width - 2,
      Math.max(0, Math.floor(sunUv.x * width)),
    );
    const sourceY = Math.min(
      height - 2,
      Math.max(0, Math.floor(sunUv.y * height)),
    );
    const bright = makeTexture((x, y) =>
      x >= sourceX && x <= sourceX + 1 && y >= sourceY && y <= sourceY + 1
        ? [4096.0, 3072.0, 2048.0, 0.25]
        : [0.0, 0.0, 0.0, 0.25],
    );

    function executeAndRead(color, depth) {
      const output = pipeline.executeHdr(scene.context, color, depth, depth);
      return readHalfTexturePixels(output);
    }

    try {
      const clearLens = executeAndRead(bright, clearDepth);
      const finiteLens = executeAndRead(bright, finiteDepth);
      const dimmedLens = executeAndRead(dimmed, clearDepth);
      const dimmedPixel = dimmedLens[0];
      expect(pipeline._bloomPass._sunLensVisible).toBe(true);
      const sourceUv = new Cartesian2(
        (sourceX + 1.0) / width,
        (sourceY + 1.0) / height,
      );
      const ghostOffset = -1.5;
      const ghostUv = new Cartesian2(
        (sourceUv.x - 1.0 + 0.5 * ghostOffset) / (ghostOffset - 1.0),
        (sourceUv.y - 1.0 + 0.5 * ghostOffset) / (ghostOffset - 1.0),
      );
      const ghostX = Math.round(ghostUv.x * (width - 1));
      const ghostY = Math.round(ghostUv.y * (height - 1));
      let separatedArtifactDelta = 0.0;
      for (
        let y = Math.max(0, ghostY - 1);
        y <= Math.min(height - 1, ghostY + 1);
        ++y
      ) {
        for (
          let x = Math.max(0, ghostX - 1);
          x <= Math.min(width - 1, ghostX + 1);
          ++x
        ) {
          if (Math.abs(x - sourceX) <= 1 && Math.abs(y - sourceY) <= 1) {
            continue;
          }
          const index = y * width + x;
          separatedArtifactDelta = Math.max(
            separatedArtifactDelta,
            clearLens[index][0] - finiteLens[index][0],
            clearLens[index][1] - finiteLens[index][1],
            clearLens[index][2] - finiteLens[index][2],
          );
        }
      }
      expect(separatedArtifactDelta).toBeGreaterThan(0.0);
      expect(dimmedPixel[0]).toBeCloseTo(8.0, 2);
      expect(dimmedPixel[1]).toBeCloseTo(8.0, 2);
      expect(clearLens.every((pixel) => pixel[3] === 0.25)).toBe(true);
      expect(finiteLens.every((pixel) => pixel[3] === 0.25)).toBe(true);
      clearLens.forEach(expectFiniteHdrStorage);

      // Linear eye depth clears at zero; a surface one meter away still occludes the Sun.
      const compositeUniforms =
        pipeline._bloomPass._targets.compositeCommand.uniformMap;
      const originalLinearDepth = compositeUniforms.u_linearSceneDepth;
      compositeUniforms.u_linearSceneDepth = () => true;
      try {
        expect(executeAndRead(bright, linearClearDepth)).toEqual(clearLens);
        expect(executeAndRead(bright, clearDepth)).toEqual(finiteLens);
      } finally {
        compositeUniforms.u_linearSceneDepth = originalLinearDepth;
      }

      effects.showLensFlare = false;
      effects.showBloom = true;
      const horizontalCommand =
        pipeline._bloomPass._targets.horizontalBlurCommand;
      const verticalCommand = pipeline._bloomPass._targets.verticalBlurCommand;
      const originalHorizontalExecute = horizontalCommand.execute;
      const originalVerticalExecute = verticalCommand.execute;
      const horizontalExecute = spyOn(
        horizontalCommand,
        "execute",
      ).and.callThrough();
      const verticalExecute = spyOn(
        verticalCommand,
        "execute",
      ).and.callThrough();
      const linearBloom = executeAndRead(bright, finiteDepth);
      expect(horizontalExecute).toHaveBeenCalledTimes(3);
      expect(verticalExecute).toHaveBeenCalledTimes(3);
      const thresholdTexture =
        pipeline._bloomPass._targets.thresholdFramebuffer.getColorTexture(0);
      const blurTexture =
        pipeline._bloomPass._targets.blurFramebuffer.getColorTexture(0);
      expect(thresholdTexture.sampler.minificationFilter).toBe(
        TextureMinificationFilter.LINEAR,
      );
      expect(thresholdTexture.sampler.magnificationFilter).toBe(
        TextureMagnificationFilter.LINEAR,
      );
      expect(blurTexture.sampler.minificationFilter).toBe(
        TextureMinificationFilter.LINEAR,
      );
      expect(blurTexture.sampler.magnificationFilter).toBe(
        TextureMagnificationFilter.LINEAR,
      );
      const thresholdSampler = thresholdTexture.sampler;
      const blurSampler = blurTexture.sampler;
      thresholdTexture.sampler = Sampler.NEAREST;
      blurTexture.sampler = Sampler.NEAREST;
      const nearestBloom = executeAndRead(bright, finiteDepth);
      thresholdTexture.sampler = thresholdSampler;
      blurTexture.sampler = blurSampler;
      expect(
        Math.max(
          ...linearBloom.map((pixel, index) =>
            Math.max(
              Math.abs(pixel[0] - nearestBloom[index][0]),
              Math.abs(pixel[1] - nearestBloom[index][1]),
              Math.abs(pixel[2] - nearestBloom[index][2]),
            ),
          ),
        ),
      ).toBeGreaterThan(0.0);
      expect(
        linearBloom.some(
          (pixel, index) =>
            pixel[0] > finiteLens[index][0] ||
            pixel[1] > finiteLens[index][1] ||
            pixel[2] > finiteLens[index][2],
        ),
      ).toBe(true);
      expect(linearBloom.every((pixel) => pixel[3] === 0.25)).toBe(true);
      linearBloom.forEach(expectFiniteHdrStorage);

      horizontalExecute.calls.reset();
      verticalExecute.calls.reset();
      horizontalExecute.and.callFake(function (context, passState) {
        if (horizontalExecute.calls.count() === 1) {
          originalHorizontalExecute.call(this, context, passState);
        }
      });
      verticalExecute.and.callFake(function (context, passState) {
        if (verticalExecute.calls.count() === 1) {
          originalVerticalExecute.call(this, context, passState);
        }
      });
      const singleOctaveBloom = executeAndRead(bright, finiteDepth);
      expect(horizontalExecute).toHaveBeenCalledTimes(3);
      expect(verticalExecute).toHaveBeenCalledTimes(3);
      let extendedSmoothSupport = false;
      for (let y = 1; y < height - 1 && !extendedSmoothSupport; ++y) {
        for (let x = 1; x < width - 1; ++x) {
          if (Math.abs(x - sourceX) <= 8 && Math.abs(y - sourceY) <= 8) {
            continue;
          }
          const index = y * width + x;
          const productEnergy = Math.max(...linearBloom[index].slice(0, 3));
          const formerEnergy = Math.max(
            ...singleOctaveBloom[index].slice(0, 3),
          );
          const horizontalNeighbor = Math.max(
            ...linearBloom[index + 1].slice(0, 3),
          );
          const verticalNeighbor = Math.max(
            ...linearBloom[index + width].slice(0, 3),
          );
          if (
            formerEnergy === 0.0 &&
            productEnergy > 0.0 &&
            horizontalNeighbor > 0.0 &&
            verticalNeighbor > 0.0
          ) {
            extendedSmoothSupport = true;
            break;
          }
        }
      }
      expect(extendedSmoothSupport).toBe(true);
    } finally {
      bright.destroy();
      dimmed.destroy();
      clearDepth.destroy();
      finiteDepth.destroy();
      linearClearDepth.destroy();
    }
  }

  for (const mode of ["globe", "planar"]) {
    it(`applies ${mode} HDR bloom and Sun-gated lens artifacts on the actual GPU`, () =>
      verifyHdrArtifacts(mode));
  }

  async function verifyRoundBloom(mode) {
    await connectControlledCloudMode(mode);
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = false;
    effects.showLensFlare = false;
    effects.showBloom = true;
    effects.bloomThreshold = 10;
    effects.bloomIntensity = 0.05;
    const size = 256;
    const center = (size - 1) * 0.5;
    const values = new Uint16Array(size * size * 4);
    for (let y = 0; y < size; ++y) {
      for (let x = 0; x < size; ++x) {
        const bright = Math.hypot(x - center, y - center) <= 4.5;
        values.set(
          [
            bright ? 32768 : 0,
            bright ? 32768 : 0,
            bright ? 32768 : 0,
            0.25,
          ].map(encodeFloat16),
          (y * size + x) * 4,
        );
      }
    }
    const input = new Texture({
      context: scene.context,
      width: size,
      height: size,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: { arrayBufferView: values },
    });
    try {
      const pipeline = effects._pipeline;
      const result = pipeline.executeHdr(scene.context, input, input, input);
      const pixels = readHalfTexturePixels(result);
      function sample(x, y) {
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        const fx = x - ix;
        const fy = y - iy;
        return CesiumMath.lerp(
          CesiumMath.lerp(
            pixels[iy * size + ix][0],
            pixels[iy * size + ix + 1][0],
            fx,
          ),
          CesiumMath.lerp(
            pixels[(iy + 1) * size + ix][0],
            pixels[(iy + 1) * size + ix + 1][0],
            fx,
          ),
          fy,
        );
      }
      // Measure visible isophotes, not just the blur's nonzero support.
      // The field is wide enough that none of these rays reaches a texture edge.
      for (const level of [0.1, 1.0]) {
        const radii = [];
        for (let direction = 0; direction < 24; ++direction) {
          const angle = (direction * Math.PI) / 12;
          let previous = sample(
            center + 8 * Math.cos(angle),
            center + 8 * Math.sin(angle),
          );
          for (let radius = 8.5; radius < 100; radius += 0.5) {
            const current = sample(
              center + radius * Math.cos(angle),
              center + radius * Math.sin(angle),
            );
            if (current < level) {
              radii.push(
                radius -
                  0.5 +
                  (0.5 * (previous - level)) / (previous - current),
              );
              break;
            }
            previous = current;
          }
        }
        expect(radii.length).toBe(24);
        const mean =
          radii.reduce((sum, radius) => sum + radius, 0) / radii.length;
        expect((Math.max(...radii) - Math.min(...radii)) / mean)
          .withContext(`${mode} isophote ${level}: ${JSON.stringify(radii)}`)
          .toBeLessThan(0.06);
      }
      expect(pixels.every((pixel) => pixel[3] === 0.25)).toBe(true);

      // Normalized optical spread must not change a constant bright field's gain.
      copyConstantHalfTexture(input, [32, 32, 32, 0.25]);
      const uniform = pipeline.executeHdr(scene.context, input, input, input);
      const pixel = readHalfTexturePixel(uniform, 128, 128);
      expect(pixel[0]).toBeCloseTo(32 * 1.05, 1);
      expect(pixel[3]).toBe(0.25);
    } finally {
      input.destroy();
    }
  }

  for (const mode of ["globe", "planar"]) {
    it(`keeps a round high-radiance bloom footprint in ${mode}`, () =>
      verifyRoundBloom(mode));
  }

  it("reserves physical lighting for draped picks after the native vector budget", function () {
    const vector = { show: false, hasPolylines: true, hasPolygons: true };
    const frame = {
      passes: { render: true },
      globeTranslucencyState: { translucent: false },
      _sceneGISGlobeLighting: { active: true },
    };
    const capacity = () =>
      _SceneGISGlobeMaterial(
        16 - VectorProvider.getTextureCount(vector),
        undefined,
        true,
        vector,
        frame,
      );
    expect(capacity()).toBe(16);
    vector.show = true;
    expect(capacity()).toBe(4);
    frame.passes.render = false;
    expect(capacity()).toBe(4);
    frame._sceneGISGlobeLighting.active = false;
    expect(capacity()).toBe(7);
    vector.hasPolylines = false;
    expect(capacity()).toBe(11);
    vector.hasPolylines = true;
    vector.hasPolygons = false;
    expect(capacity()).toBe(10);
  });

  it("compiles the frame-local Globe surface variant and restores the native variant", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(15.0, 45.0, 12000.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-45.0),
        roll: 0.0,
      },
    });
    const shaderSet = scene.globe._surfaceShaderSet;
    const getShaderProgram = spyOn(
      shaderSet,
      "getShaderProgram",
    ).and.callThrough();
    let surfaceShaders;
    await pollToPromise(function () {
      scene.renderForSpecs();
      surfaceShaders = Object.values(shaderSet._shadersByTexturesFlags).flatMap(
        (byFlags) => Object.values(byFlags ?? {}),
      );
      return surfaceShaders.length > 0;
    });
    const sceneGISVariant = surfaceShaders.find(
      (surfaceShader) =>
        Math.floor(surfaceShader.flags / 0x8000000000) % 2 === 1,
    );
    expect(sceneGISVariant)
      .withContext(
        JSON.stringify(
          surfaceShaders.map((surfaceShader) => surfaceShader.flags),
        ),
      )
      .toBeDefined();
    const defines = sceneGISVariant.shaderProgram._fragmentShaderSource.defines;
    expect(defines).toContain("SCENEGIS_GLOBE_SURFACE_LIGHTING");
    expect(defines).toContain("SCENEGIS_GLOBE");
    expect(defines).not.toContain("SCENEGIS_GLOBE_SURFACE_TERRAIN_NORMAL");

    const geodeticOptions = getShaderProgram.calls.mostRecent().args[0];
    const terrainProgram = shaderSet.getShaderProgram({
      ...geodeticOptions,
      hasVertexNormals: true,
    });
    terrainProgram._bind();
    expect(terrainProgram._fragmentShaderSource.defines).toContain(
      "SCENEGIS_GLOBE_SURFACE_TERRAIN_NORMAL",
    );
    expect(terrainProgram._vertexShaderSource.defines).toContain(
      "GENERATE_POSITION_AND_NORMAL",
    );

    effects.enabled = false;
    scene.renderForSpecs();
    const allSurfaceShaders = Object.values(
      shaderSet._shadersByTexturesFlags,
    ).flatMap((byFlags) => Object.values(byFlags ?? {}));
    expect(
      allSurfaceShaders.some(
        (surfaceShader) =>
          Math.floor(surfaceShader.flags / 0x8000000000) % 2 === 0,
      ),
    ).toBe(true);
    expect(scene.frameState._sceneGISGlobeLighting).toBeUndefined();
  });

  ["globe", "planar"].forEach((mode) => {
    it(`converts ${mode} spectral sources into one linear RGB unit without recoloring RGB lights`, async function () {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        return;
      }
      const pipeline = effects._pipeline;
      const resources = pipeline._resources;
      scene.light = new DirectionalLight({
        direction: new Cartesian3(0, 0, -1),
        color: new Color(0.25, 0.5, 0.75),
        intensity: 1.7,
      });
      effects.update(scene, scene.frameState.time);
      const program = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittance;
        uniform sampler2D u_irradiance;
        uniform sampler3D u_scattering;
        uniform vec3 u_rgbLightScale;
        void main() {
          int i = int(gl_FragCoord.x);
          vec3 sun = normalize(vec3(0.6, 0.0, 0.8));
          vec3 point = vec3(0.0, 0.0, 6360.1);
          vec3 rawSky;
          vec3 rawBeam;
          vec3 sky;
          vec3 beam;
          #ifdef SCENEGIS_GLOBE
          rawBeam = GetSunAndSkyIrradiance(sceneGISAtmosphereParameters(),
              u_transmittance, u_irradiance, point, vec3(0,0,1), sun, rawSky);
          rawSky = sceneGISGlobeDirectionalSkyIrradiance(
              u_irradiance, point, vec3(0,0,1), sun);
          beam = sceneGISGlobeSunAndSkyIrradiance(sceneGISAtmosphereParameters(),
              u_transmittance, u_irradiance, point, vec3(0,0,1), sun, sky);
          #else
          rawBeam = SCENEGIS_SOLAR_IRRADIANCE * sceneGISPlanarTransmittanceToBoundary(
              u_transmittance, 100.0, sun.z);
          rawSky = sceneGISPlanarSkyIrradiance(u_irradiance, 100.0, sun.z);
          beam = sceneGISPlanarSunAndSkyIrradiance(
              u_transmittance, u_irradiance, 100.0, sun.z, sky);
          #endif
          vec3 result = i == 0 ? sceneGISSunRadianceToScene(vec3(1)) :
              i == 1 ? sceneGISSkyRadianceToScene(vec3(1)) :
              i == 2 ? beam / rawBeam : sky / rawSky;
          if (i == 4) {
            // Cloud incidence uses scalar irradiance rather than surface cosine.
            vec3 cloudBeam;
            vec3 cloudSky;
            sceneGISCloudIncidentIrradiance(u_transmittance, u_irradiance,
                vec3(0,0,100), point * 1000.0, sun, sun, vec3(1), cloudBeam, cloudSky);
            result = cloudBeam / (beam / sun.z);
            #ifndef SCENEGIS_GLOBE
            result = cloudBeam / beam;
            #endif
          }
          if (i == 5) {
            #ifdef SCENEGIS_GLOBE
            vec3 transmission;
            vec3 raw = GetSkyRadiance(sceneGISAtmosphereParameters(),
                u_transmittance, u_scattering, u_scattering, point,
                vec3(0,0,1), 0.0, sun, true, transmission);
            result = sceneGISGlobeSkyRadiance(u_transmittance, u_scattering,
                vec3(0,0,100), vec3(0,0,1), sun, 0.0, transmission) / raw;
            #else
            vec3 transmission;
            bool intersects;
            vec3 withGround = sceneGISPlanarRadianceToPoint(u_transmittance,
                u_scattering, u_irradiance, vec3(0,0,100), vec3(0,0,-1),
                sun, 100.0, true, intersects, transmission);
            vec3 withoutGround = sceneGISPlanarRadianceToPoint(u_transmittance,
                u_scattering, u_irradiance, vec3(0,0,100), vec3(0,0,-1),
                sun, 100.0, false, intersects, transmission);
            vec3 groundSky;
            vec3 groundBeam = sceneGISPlanarSunAndSkyIrradiance(
                u_transmittance, u_irradiance, 0.0, sun.z, groundSky);
            result = (withGround - withoutGround) /
                (transmission * SCENEGIS_GROUND_ALBEDO *
                 (groundBeam * sun.z + groundSky) / czm_pi);
            #endif
          }
          if (i == 6) {
            result = sceneGISSunRadianceToScene(SCENEGIS_SOLAR_IRRADIANCE) * u_rgbLightScale;
          }
          if (i == 7) {
            result = sceneGISApplySunDisk(vec3(0), sun, sun, vec3(1)) *
                (czm_pi * SCENEGIS_SUN_ANGULAR_RADIUS * SCENEGIS_SUN_ANGULAR_RADIUS) /
                SCENEGIS_SOLAR_IRRADIANCE;
          }
          out_FragColor = vec4(result, 1);
        }`,
        mode === "globe",
      );
      let pixels;
      try {
        pixels = executeHalfFloatQuad(program.fragmentShaderSource.sources, {
          width: 8,
          defines: program.fragmentShaderSource.defines,
          uniformMap: {
            u_transmittance: () => resources.transmittanceTexture,
            u_irradiance: () => resources.irradianceTexture,
            u_scattering: () => resources.scatteringTexture,
            u_rgbLightScale: () => pipeline._primaryLightScale,
          },
        });
      } finally {
        program.destroy();
      }
      // Pinned spectral conversion with the fixed daylight scene reference.
      for (let channel = 0; channel < 3; channel++) {
        for (const i of [0, 2, 7]) {
          expect(pixels[i][channel]).toEqualEpsilon(sunToScene[channel], 0.002);
        }
        for (const i of [1, 3]) {
          expect(pixels[i][channel]).toEqualEpsilon(skyToScene[channel], 0.002);
        }
        expect(pixels[4][channel]).toEqualEpsilon(1, 0.002);
        expect(pixels[5][channel]).toEqualEpsilon(
          mode === "globe" ? skyToScene[channel] : 1,
          0.002,
        );
        expect(pixels[6][channel]).toEqualEpsilon(
          [0.425, 0.85, 1.275][channel],
          0.002,
        );
      }
    });
  });

  it("integrates directional Globe sky diffuse across surface orientations and twilight", async function () {
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
    });
    const resources = effects._pipeline._resources;
    const atlas = resources.irradianceTexture;
    expect(atlas.width).toBe(649);
    expect(atlas.height).toBe(272);
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      `precision highp float;
       precision highp sampler3D;
       uniform sampler2D u_transmittance;
       uniform sampler2D u_irradiance;
       uniform sampler3D u_scattering;
       void main() {
         int i = int(gl_FragCoord.x) / 2;
         float elevation = i < 3 || i > 8 ? 81.31 : i < 5 ? 30.0 :
             i == 5 ? 5.0 : i == 6 ? -3.0 : i == 7 ? -6.0 : -9.0;
         float height = i == 4 ? 5.0 : i == 10 ? 60.0 : 0.001;
         float tilt = i == 0 ? 0.0 : i == 2 ? 135.0 : i == 9 ? 180.0 : 90.0;
         float azimuth = i == 3 ? 180.0 : 0.0;
         vec3 sun = vec3(cos(radians(elevation)), 0.0, sin(radians(elevation)));
         vec3 normal = vec3(sin(radians(tilt)) * cos(radians(azimuth)),
             sin(radians(tilt)) * sin(radians(azimuth)), cos(radians(tilt)));
         vec3 point = vec3(0.0, 0.0, 6360.0 + height);
         vec3 sky = vec3(0.0);
         if (int(gl_FragCoord.x) % 2 == 0) {
           // Cyclic coordinate permutation is a rigid world rotation.
           sky = i == 11 ? sceneGISGlobeDirectionalSkyIrradiance(
               u_irradiance, point.zxy, normal.zxy, sun.zxy) :
               sceneGISGlobeDirectionalSkyIrradiance(u_irradiance, point, normal, sun);
         } else {
           // Independent dense angular quadrature, without the product atlas.
           for (int m = 0; m < 64; ++m) {
             float mu = (float(m) + 0.5) / 64.0;
             float sine = sqrt(1.0 - mu * mu);
             for (int a = 0; a < 128; ++a) {
               float phi = (float(a) + 0.5) * czm_twoPi / 128.0;
               vec3 ray = vec3(sine * cos(phi), sine * sin(phi), mu);
               vec3 transmittance;
               vec3 radiance = GetSkyRadiance(sceneGISAtmosphereParameters(),
                   u_transmittance, u_scattering, u_scattering,
                   point, ray, 0.0, sun, true, transmittance);
               sky += max(radiance, vec3(0.0)) * max(dot(normal, ray), 0.0);
             }
           }
           sky *= czm_twoPi / (64.0 * 128.0);
         }
         out_FragColor = vec4(sceneGISSkyRadianceToScene(sky), 1.0);
       }`,
      true,
    );
    try {
      const pixels = executeHalfFloatQuad(
        program.fragmentShaderSource.sources,
        {
          width: 24,
          defines: program.fragmentShaderSource.defines,
          uniformMap: {
            u_transmittance: () => resources.transmittanceTexture,
            u_irradiance: () => atlas,
            u_scattering: () => resources.scatteringTexture,
          },
        },
      );
      const luminance = (p) =>
        (p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722) * 40000.0;
      for (let i = 0; i < 12; ++i) {
        const actual = luminance(pixels[i * 2]);
        const expected = luminance(pixels[i * 2 + 1]);
        expect(Math.abs(actual - expected))
          .withContext(`case ${i}: ${actual} lux vs ${expected} lux`)
          .toBeLessThan(Math.max(1.0, expected * 0.08));
      }
      expect(pixels[22]).toEqual(pixels[2]);
      // The former hemisphere factor yields only about 4013 lux on this wall.
      expect(luminance(pixels[2])).toBeGreaterThan(5900.0);
      expect(luminance(pixels[2])).toBeLessThan(6600.0);
      effects.update(scene, scene.frameState.time);
      expect(effects._pipeline._resources.irradianceTexture).toBe(atlas);
    } finally {
      program.destroy();
    }
    effects.disconnectedCallback(effects._element);
    expect(atlas.isDestroyed()).toBe(true);
  });

  it("calibrates frozen Globe daylight to diffuse white and 18 percent gray", async function () {
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
    });
    const resources = effects._pipeline._resources;
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      `uniform sampler2D u_transmittance;
       uniform sampler2D u_irradiance;
       void main() {
         vec3 sky;
         vec3 sun = sceneGISGlobeSunAndSkyIrradiance(
             sceneGISAtmosphereParameters(), u_transmittance, u_irradiance,
             vec3(0.0, 0.0, 6360.001), vec3(0.0, 0.0, 1.0),
             vec3(0.0, 0.0, 1.0), sky);
         float reflectance = gl_FragCoord.x < 1.0 ? 1.0 : 0.18;
         out_FragColor = vec4(reflectance * (sun + sky) / czm_pi, 1.0);
       }`,
      true,
    );
    try {
      const pixels = executeHalfFloatQuad(
        program.fragmentShaderSource.sources,
        {
          width: 2,
          defines: program.fragmentShaderSource.defines,
          uniformMap: {
            u_transmittance: () => resources.transmittanceTexture,
            u_irradiance: () => resources.irradianceTexture,
          },
        },
      );
      const luminance = (pixel) =>
        pixel[0] * 0.2126 + pixel[1] * 0.7152 + pixel[2] * 0.0722;
      // Acceptance is reflectance placement, independent of conversion factors.
      // The former storage divisor produces white 0.523 and gray 0.094 here.
      expect(luminance(pixels[0])).toEqualEpsilon(1.0, 0.025);
      expect(luminance(pixels[1])).toEqualEpsilon(0.18, 0.005);
      expect(luminance(pixels[1]) / luminance(pixels[0])).toEqualEpsilon(
        0.18,
        0.001,
      );
      expect(scene.postProcessStages._sceneGISAutoExposure).toBeUndefined();
    } finally {
      program.destroy();
    }
  });

  it("recovers Planar diffuse irradiance on the frozen LUT grid without subtracting sky energy", async function () {
    connectPlanar();
    effects.firstUpdate(scene, scene.frameState.time);
    await pollToPromise(() => {
      effects.update(scene, scene.frameState.time);
      return effects.ready;
    });
    const resources = effects._pipeline._resources;
    const pixels = executeHalfFloatQuad(
      [
        atmosphereSource,
        `uniform sampler2D u_transmittance;
       uniform sampler2D u_irradiance;
       void main() {
         int i = int(gl_FragCoord.x);
         vec2 samplePoint = i == 0 ? vec2(0.0, 1.0) :
             i == 1 ? vec2(100.0, 0.8) :
             i == 2 ? vec2(5000.0, 0.25) : vec2(0.0, -0.1);
         vec3 sky;
         vec3 beam = sceneGISPlanarSunAndSkyIrradiance(u_transmittance,
             u_irradiance, samplePoint.x, samplePoint.y, sky);
         out_FragColor = vec4(sky, 1.0);
       }`,
      ],
      {
        width: 4,
        uniformMap: {
          u_transmittance: () => resources.transmittanceTexture,
          u_irradiance: () => resources.irradianceTexture,
        },
      },
    );
    // Independent CPU reference: decode the frozen binary16 total-irradiance
    // version 5 asset, subtract analytic direct light at each stored sample,
    // then bilinearly interpolate. The old endpoint subtraction erased red sky.
    const expected = [
      [0.0444151131, 0.1117372858, 0.2498293666],
      [0.0426464153, 0.1060962784, 0.2362275816],
      [0.0179771201, 0.0464247415, 0.1133264532],
      [0, 0, 0],
    ];
    for (let i = 0; i < expected.length; i++) {
      for (let channel = 0; channel < 3; channel++) {
        expect(pixels[i][channel]).toEqualEpsilon(
          expected[i][channel] * skyToScene[channel],
          0.0003,
        );
      }
    }
  });

  it("scales Globe surface radiance and matches aerial extinction endpoints on the actual GPU", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const surfacePosition = Cartesian3.fromDegrees(15.0, 45.0, 0.0);
    const vertical = Ellipsoid.WGS84.geodeticSurfaceNormal(
      surfacePosition,
      new Cartesian3(),
    );
    const eastNorthUp = Transforms.eastNorthUpToFixedFrame(surfacePosition);
    const east = Matrix4.getColumn(eastNorthUp, 0, new Cartesian3());
    const north = Matrix4.getColumn(eastNorthUp, 1, new Cartesian3());
    const renderSurface = function (scale) {
      effects.surfaceRadianceScale = scale;
      return executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          globeSurfaceLightingSource,
          `precision highp float;
          void main() {
            vec3 radiance = sceneGISGlobeSurfaceLighting(
              vec3(0.5),
              u_sceneGISShadowSurfacePosition,
              u_sceneGISShadowVertical, vec3(0.0), 0.0);
            out_FragColor = vec4(radiance, 1.0);
          }`,
        ],
        {
          defines: [
            "SCENEGIS_GLOBE",
            "COMBINED_SCATTERING_TEXTURES",
            "TRANSMITTANCE_TEXTURE_WIDTH 256",
            "TRANSMITTANCE_TEXTURE_HEIGHT 64",
            "SCATTERING_TEXTURE_R_SIZE 32",
            "SCATTERING_TEXTURE_MU_SIZE 128",
            "SCATTERING_TEXTURE_MU_S_SIZE 32",
            "SCATTERING_TEXTURE_NU_SIZE 8",
            "IRRADIANCE_TEXTURE_WIDTH 64",
            "IRRADIANCE_TEXTURE_HEIGHT 16",
          ],
          uniformMap: {
            u_sceneGISTransmittanceTexture: () =>
              resources.transmittanceTexture,
            u_sceneGISIrradianceTexture: () => resources.irradianceTexture,
            u_surfaceRadianceScale: () => effects.surfaceRadianceScale,
            u_sceneGISPrimaryLightDirection: () => Cartesian3.UNIT_Z,
            u_sceneGISActualSunDirection: () => Cartesian3.UNIT_Z,
            u_sceneGISPrimaryLightScale: () => Cartesian3.ONE,
            u_sceneGISSecondarySunWeight: () => 0.0,
            u_sceneGISShowCloudShadows: () => false,
            u_sceneGISShowCrepuscularRays: () => false,
            u_sceneGISCloudShadowAtlas: () =>
              effects._pipeline._cloudShadowPass._atlas.outputFramebuffer.getColorTexture(
                0,
              ),
            u_sceneGISCloudShadowMatrices: () =>
              effects._pipeline._cloudShadowPass._matrices,
            u_sceneGISCloudShadowIntervals: () =>
              effects._pipeline._cloudShadowPass._intervals,
            u_sceneGISCloudShadowCascadeCount: () =>
              effects._pipeline._cloudShadowPass._cascadeCount,
            u_sceneGISShadowSurfacePosition: () => surfacePosition,
            u_sceneGISShadowEast: () => east,
            u_sceneGISShadowNorth: () => north,
            u_sceneGISShadowVertical: () => vertical,
            u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_Z,
            u_sceneGISShadowCameraPosition: () => surfacePosition,
            u_sceneGISShadowCloudTop: () => 6000.0,
          },
        },
      )[0];
    };
    const surfaceZero = renderSurface(0.0);
    const surfaceOne = renderSurface(1.0);
    const surfaceTen = renderSurface(10.0);
    expect(surfaceZero.slice(0, 3)).toEqual([0.0, 0.0, 0.0]);
    let positiveChannels = 0;
    for (let channel = 0; channel < 3; channel++) {
      if (surfaceOne[channel] > 0.0) {
        positiveChannels++;
        expect(surfaceTen[channel] / surfaceOne[channel]).toEqualEpsilon(
          10.0,
          0.03,
        );
      }
      expect(Number.isFinite(surfaceTen[channel])).toBe(true);
      expect(surfaceTen[channel]).toBeLessThan(65504.0);
    }
    expect(positiveChannels).toBeGreaterThan(0);

    const helperStart = aerialFragmentSource.indexOf(
      "float sceneGISGlobeAtmosphereRadianceScale",
    );
    const helperEnd = aerialFragmentSource.indexOf(
      "void sceneGISMediumRay",
      helperStart,
    );
    const aerialDomain = executeHalfFloatQuad(
      [
        `precision highp float;
        uniform float u_backgroundRadianceScale;
        uniform float u_aerialRadianceScale;
        uniform float u_surfaceRadianceScale;`,
        aerialFragmentSource.slice(helperStart, helperEnd),
        `void main() {
          vec3 transmittance = vec3(0.35);
          float sharedScale = sceneGISGlobeAtmosphereRadianceScale();
          float rejectedScale = mix(
            u_aerialRadianceScale,
            u_surfaceRadianceScale,
            1.0 - max(
              transmittance.r,
              max(transmittance.g, transmittance.b)));
          out_FragColor = vec4(
            sharedScale,
            rejectedScale,
            transmittance.r,
            1.0);
        }`,
      ],
      {
        defines: ["SCENEGIS_GLOBE"],
        uniformMap: {
          u_backgroundRadianceScale: () => 4.0,
          u_aerialRadianceScale: () => 1.5,
          u_surfaceRadianceScale: () => 10.0,
        },
      },
    )[0];
    expect(aerialDomain[0]).toEqualEpsilon(6.0, 0.004);
    expect(aerialDomain[1]).toEqualEpsilon(7.025, 0.01);
    expect(aerialDomain[2]).toEqualEpsilon(0.35, 0.001);
    expect(aerialDomain[0]).not.toEqualEpsilon(aerialDomain[1], 0.01);
    expect(aerialFragmentSource).not.toContain(
      "sceneGISGlobeEffectiveAerialScale",
    );
    expect(aerialFragmentSource).not.toContain("u_surfaceRadianceScale");
  });

  it("adds configurable Globe night ambient irradiance only to ambient domains on the actual GPU", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const shaderDefines = [
      "SCENEGIS_GLOBE",
      "COMBINED_SCATTERING_TEXTURES",
      "TRANSMITTANCE_TEXTURE_WIDTH 256",
      "TRANSMITTANCE_TEXTURE_HEIGHT 64",
      "SCATTERING_TEXTURE_R_SIZE 32",
      "SCATTERING_TEXTURE_MU_SIZE 128",
      "SCATTERING_TEXTURE_MU_S_SIZE 32",
      "SCATTERING_TEXTURE_NU_SIZE 8",
      "IRRADIANCE_TEXTURE_WIDTH 64",
      "IRRADIANCE_TEXTURE_HEIGHT 16",
    ];

    const factorPixel = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        `precision highp float;
        vec3 sunAtCosine(float cosineValue) {
          return vec3(
            sqrt(max(1.0 - cosineValue * cosineValue, 0.0)),
            0.0,
            cosineValue);
        }
        void main() {
          vec3 up = vec3(0.0, 0.0, 1.0);
          out_FragColor = vec4(
            sceneGISReadableNightFactor(
              up, sunAtCosine(-0.1045284633)),
            sceneGISReadableNightFactor(up, sunAtCosine(-0.15)),
            sceneGISReadableNightFactor(
              up, sunAtCosine(-0.2079116908)),
            sceneGISReadableNightFactor(up, sunAtCosine(-0.3)));
        }`,
      ],
      { defines: shaderDefines },
    )[0];
    expect(factorPixel[0]).toBe(0.0);
    expect(factorPixel[1]).toBeGreaterThan(0.0);
    expect(factorPixel[1]).toBeLessThan(1.0);
    expect(factorPixel[2]).toBe(1.0);
    expect(factorPixel[3]).toBe(1.0);

    const surfacePosition = Cartesian3.fromDegrees(15.0, 45.0, 0.0);
    const radialUp = Ellipsoid.WGS84.geodeticSurfaceNormal(
      surfacePosition,
      new Cartesian3(),
    );
    const nightSun = Cartesian3.negate(radialUp, new Cartesian3());
    const lunarPrimaryScale = new Cartesian3(
      0.12 / (1.474 * sunToScene[0]),
      0.16 / (1.8504 * sunToScene[1]),
      0.22 / (1.91198 * sunToScene[2]),
    );
    const zeroMatrix = Matrix4.fromScale(Cartesian3.ZERO, new Matrix4());
    const atlasValues = new Uint16Array(4 * 4 * 4);
    for (let offset = 0; offset < atlasValues.length; offset += 4) {
      atlasValues[offset] = encodeFloat16(0.0);
      // Zenith OD is about 0.6 over 6 km, not 60 (half-float zero T).
      // The opposite-direction mutation still reaches the bounded OD cap.
      atlasValues[offset + 1] = encodeFloat16(0.0001);
      atlasValues[offset + 2] = encodeFloat16(40.0);
      atlasValues[offset + 3] = encodeFloat16(40.0);
    }
    const shadowAtlas = new Texture({
      context: scene.context,
      width: 4,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
      source: {
        width: 4,
        height: 4,
        arrayBufferView: atlasValues,
      },
    });
    const surfaceWithoutNight = globeSurfaceLightingSource.replace(
      `    float skyHemisphere = 0.5 *
        (1.0 + dot(globeNormal, geodeticNormal));
    skyIrradiance += sceneGISNightAmbientIrradiance(
        skyIrradiance, skyHemisphere);
`,
      "",
    );
    expect(surfaceWithoutNight).not.toBe(globeSurfaceLightingSource);
    function renderSurface(
      source,
      sunDirection,
      albedo,
      scale,
      showCloudShadows,
      primaryLightScale = Cartesian3.ONE,
      shadowDirection = sunDirection,
      actualSunDirection = sunDirection,
    ) {
      return executeHalfFloatQuad(
        [
          brunetonDefinitionsSource,
          brunetonCommonSource,
          brunetonRuntimeSource,
          atmosphereSource,
          cloudShadowSource,
          source,
          `precision highp float;
          uniform float u_testAlbedo;
          void main() {
            out_FragColor = vec4(sceneGISGlobeSurfaceLighting(
              vec3(u_testAlbedo),
              u_sceneGISShadowSurfacePosition,
              u_sceneGISShadowVertical, vec3(0.0), 0.0), 1.0);
          }`,
        ],
        {
          defines: shaderDefines,
          uniformMap: {
            u_testAlbedo: () => albedo,
            u_sceneGISTransmittanceTexture: () =>
              resources.transmittanceTexture,
            u_sceneGISIrradianceTexture: () => resources.irradianceTexture,
            u_surfaceRadianceScale: () => scale,
            u_sceneGISPrimaryLightDirection: () => sunDirection,
            u_sceneGISActualSunDirection: () => actualSunDirection,
            u_sceneGISPrimaryLightScale: () => primaryLightScale,
            u_sceneGISSecondarySunWeight: () => 0.0,
            u_sceneGISShowCloudShadows: () => showCloudShadows,
            u_sceneGISShowCrepuscularRays: () => false,
            u_sceneGISCloudShadowAtlas: () => shadowAtlas,
            u_sceneGISCloudShadowMatrices: () => [
              zeroMatrix,
              zeroMatrix,
              zeroMatrix,
            ],
            u_sceneGISCloudShadowIntervals: () => [
              new Cartesian2(0.0, 10000000.0),
              new Cartesian2(0.0, 0.0),
              new Cartesian2(0.0, 0.0),
            ],
            u_sceneGISCloudShadowCascadeCount: () => 1,
            u_sceneGISShadowSurfacePosition: () => surfacePosition,
            u_sceneGISShadowEast: () => Cartesian3.UNIT_X,
            u_sceneGISShadowNorth: () => Cartesian3.UNIT_Y,
            u_sceneGISShadowVertical: () => radialUp,
            u_sceneGISShadowSunDirection: () => shadowDirection,
            u_sceneGISShadowCameraPosition: () => surfacePosition,
            u_sceneGISShadowCloudTop: () => 6000.0,
          },
        },
      )[0];
    }
    try {
      const nightSurface = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.5,
        10.0,
        false,
        lunarPrimaryScale,
        radialUp,
        nightSun,
      );
      const nightSurfaceShadowed = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.5,
        10.0,
        true,
        lunarPrimaryScale,
        radialUp,
        nightSun,
      );
      const splitDirectionMutation = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.5,
        10.0,
        true,
        lunarPrimaryScale,
        nightSun,
        nightSun,
      );
      const nightSurfaceHalfAlbedo = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.25,
        10.0,
        false,
        lunarPrimaryScale,
        radialUp,
        nightSun,
      );
      const nightSurfaceHalfScale = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.5,
        5.0,
        false,
        lunarPrimaryScale,
        radialUp,
        nightSun,
      );
      expectFiniteHdrStorage(nightSurface);
      expect(nightSurface[0]).toBeGreaterThan(0.0);
      expect(nightSurface[2]).toBeGreaterThan(nightSurface[1]);
      expect(nightSurface[1]).toBeGreaterThan(nightSurface[0]);
      expect(rgbEnergy(nightSurfaceShadowed)).toBeLessThan(
        rgbEnergy(nightSurface),
      );
      expect(splitDirectionMutation).not.toEqual(nightSurfaceShadowed);
      for (let channel = 0; channel < 3; channel++) {
        expect(nightSurfaceHalfAlbedo[channel]).toEqualEpsilon(
          nightSurface[channel] * 0.5,
          0.002,
        );
        expect(nightSurfaceHalfScale[channel]).toEqualEpsilon(
          nightSurface[channel] * 0.5,
          0.002,
        );
      }

      const daySurface = renderSurface(
        globeSurfaceLightingSource,
        radialUp,
        0.5,
        10.0,
        false,
      );
      const daySurfaceWithoutNight = renderSurface(
        surfaceWithoutNight,
        radialUp,
        0.5,
        10.0,
        false,
      );
      expect(daySurface).toEqual(daySurfaceWithoutNight);
    } finally {
      shadowAtlas.destroy();
    }

    const nightSample = {
      heightFraction: "0.5",
      heightGradient: "0.75",
      opticalDepth: "1.2",
      viewCosine: "0.0",
      localExtinction: "0.001",
      readableNight: true,
      primaryMoon: true,
    };
    const undersideSample = {
      ...nightSample,
      heightFraction: "0.0",
      heightGradient: "0.5",
      opticalDepth: "4.0",
      localExtinction: "0.01",
    };
    const cloudWithoutNight = cloudSource.replace(
      `    skyIrradiance = max(skyIrradiance, vec3(0.0)) +
        sceneGISNightAmbientIrradiance(skyIrradiance, 1.0);`,
      "    skyIrradiance = max(skyIrradiance, vec3(0.0));",
    );
    expect(cloudWithoutNight).not.toBe(cloudSource);
    const nightCloud = renderCloudLightingComponentProbe("globe", nightSample);
    const undersideCloud = renderCloudLightingComponentProbe(
      "globe",
      undersideSample,
    );
    const cloudMutation = renderCloudLightingComponentProbe(
      "globe",
      nightSample,
      cloudWithoutNight,
    );
    const zeroPrimaryCloud = renderCloudLightingComponentProbe("globe", {
      ...nightSample,
      zeroPrimaryLight: true,
    });
    expectFiniteHdrStorage([...nightCloud.total, 1.0]);
    expect(rgbEnergy(nightCloud.total)).toBeGreaterThan(0.0);
    expect(nightCloud.total[2]).toBeGreaterThan(nightCloud.total[0]);
    expect(rgbEnergy(nightCloud.total)).toBeGreaterThan(
      rgbEnergy(cloudMutation.total),
    );
    expect(rgbEnergy(nightCloud.solar)).toBeGreaterThan(
      rgbEnergy(zeroPrimaryCloud.solar),
    );
    expect(rgbEnergy(nightCloud.total)).not.toEqualEpsilon(
      rgbEnergy(undersideCloud.total),
      0.00025,
    );

    const fogFragment = `precision highp float;
      uniform sampler2D u_transmittanceTexture;
      uniform sampler2D u_irradianceTexture;
      uniform float u_testAmbientScale;
      uniform float u_testDirectionalScale;
      void main() {
        out_FragColor = vec4(sceneGISApplyExponentialHeightFog(
          u_transmittanceTexture, u_irradianceTexture,
          vec3(0.0),
          vec3(0.0),
          vec3(0.0, 1.0, 0.0),
          vec3(0.0, 0.0, -1.0),
          10000.0,
          0.0,
          3.0e-5,
          1.0e-3,
          0.0,
          0.0,
          1.0,
          1.0,
          u_testAmbientScale,
          u_testDirectionalScale,
          4.0), 1.0);
      }`;
    function renderFog(
      readableAtmosphereSource,
      globe,
      ambientScale,
      directionalScale,
    ) {
      return executeHalfFloatQuad(
        globe
          ? [
              brunetonDefinitionsSource,
              brunetonCommonSource,
              brunetonRuntimeSource,
              readableAtmosphereSource,
              heightFogSource,
              fogFragment,
            ]
          : [
              readableAtmosphereSource,
              cloudShadowSource,
              heightFogSource,
              fogFragment,
            ],
        {
          defines: globe ? shaderDefines : [],
          uniformMap: {
            u_transmittanceTexture: () => resources.transmittanceTexture,
            u_irradianceTexture: () => resources.irradianceTexture,
            u_testAmbientScale: () => ambientScale,
            u_testDirectionalScale: () => directionalScale,
            u_sceneGISShadowSunDirection: () => new Cartesian3(0, 0, -1),
            u_sceneGISPrimaryLightScale: () => Cartesian3.ZERO,
            u_sceneGISSecondarySunWeight: () => 0.0,
            u_sceneGISShadowCloudTop: () => 6000,
          },
        },
      )[0];
    }
    const nightFogAmbient = renderFog(atmosphereSource, true, 1.0, 0.0);
    const nightFogDirectional = renderFog(atmosphereSource, true, 0.0, 1.0);
    expectFiniteHdrStorage(nightFogAmbient);
    expect(rgbEnergy(nightFogAmbient)).toBeGreaterThan(0.0);
    expect(nightFogAmbient[2]).toBeGreaterThan(nightFogAmbient[0]);
    expect(nightFogDirectional.slice(0, 3)).toEqual([0.0, 0.0, 0.0]);

    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = false;
    effects.showBloom = false;
    effects.showLensFlare = false;
    const nativeShadowTime = JulianDate.fromIso8601("2026-07-02T00:00:00Z");
    // Native geometry shadows are explicitly enabled by this caller-owned fixture.
    scene.shadowMap.enabled = true;
    scene.globe.shadows = ShadowMode.ENABLED;
    effects.update(scene, nativeShadowTime);
    const nativeShadowMap = scene.shadowMap;
    const globeLighting = scene.frameState._sceneGISGlobeLighting;
    expect(nativeShadowMap.enabled).toBe(true);
    expect(scene.globe.shadows).toBe(ShadowMode.ENABLED);
    expect(
      Cartesian3.equals(
        effects._pipeline._uniformMap.u_sceneGISShadowSunDirection(),
        globeLighting.primaryLightDirection,
      ),
    ).toBe(true);
    expect(
      Cartesian3.dot(
        globeLighting.sunDirection,
        globeLighting.primaryLightDirection,
      ),
    ).toBeLessThan(0.999);

    const receiverOrigin = Cartesian3.fromDegrees(15.0, 45.0, 20.0);
    const receiverFrame = Transforms.eastNorthUpToFixedFrame(receiverOrigin);
    const receiverUp = Matrix4.getColumn(receiverFrame, 2, new Cartesian3());
    const receiverNorth = Matrix4.getColumn(receiverFrame, 1, new Cartesian3());
    const casterOrigin = Cartesian3.add(
      receiverOrigin,
      Cartesian3.multiplyByScalar(receiverUp, 150.0, new Cartesian3()),
      new Cartesian3(),
    );
    const casterFrame = Transforms.eastNorthUpToFixedFrame(casterOrigin);
    const casterModelMatrix = Matrix4.multiplyByUniformScale(
      casterFrame,
      50.0,
      new Matrix4(),
    );
    const receiver = scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(800.0, 800.0, 5.0),
            vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
          }),
          modelMatrix: receiverFrame,
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(Color.WHITE),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          translucent: false,
          closed: true,
        }),
        asynchronous: false,
        shadows: ShadowMode.ENABLED,
      }),
    );
    const caster = scene.primitives.add(
      await Model.fromGltfAsync({
        url: "./Data/Models/glTF-2.0/Box/glTF/Box.gltf",
        modelMatrix: casterModelMatrix,
        shadows: ShadowMode.ENABLED,
      }),
    );
    const lightDirection = Cartesian3.normalize(
      scene.light.direction,
      new Cartesian3(),
    );
    const shadowDistance =
      -Cartesian3.dot(
        Cartesian3.subtract(casterOrigin, receiverOrigin, new Cartesian3()),
        receiverUp,
      ) / Cartesian3.dot(lightDirection, receiverUp);
    const shadowReceiver = Cartesian3.add(
      casterOrigin,
      Cartesian3.multiplyByScalar(
        lightDirection,
        shadowDistance,
        new Cartesian3(),
      ),
      new Cartesian3(),
    );
    const cameraPosition = Cartesian3.add(
      shadowReceiver,
      Cartesian3.multiplyByScalar(receiverUp, 1000.0, new Cartesian3()),
      new Cartesian3(),
    );
    const setShadowCamera = function (position, cameraUp) {
      scene.camera.setView({
        destination: position,
        orientation: {
          direction: Cartesian3.normalize(
            Cartesian3.subtract(shadowReceiver, position, new Cartesian3()),
            new Cartesian3(),
          ),
          up: cameraUp,
        },
      });
    };
    setShadowCamera(cameraPosition, receiverNorth);
    await pollToPromise(function () {
      scene.renderForSpecs(nativeShadowTime);
      return caster.ready && receiver.ready;
    });
    const renderNativeShadow = function () {
      let result;
      expect({
        scene,
        time: nativeShadowTime,
        primeShadowMap: true,
      }).toRenderAndCall(function (rgba) {
        result = rgba;
      });
      return result;
    };
    caster.shadows = ShadowMode.DISABLED;
    const unshadowedReceiver = renderNativeShadow();
    caster.shadows = ShadowMode.ENABLED;
    const shadowedReceiver = renderNativeShadow();
    expect(shadowedReceiver).not.toEqual(unshadowedReceiver);
    expect(scene.shadowMap).toBe(nativeShadowMap);
    expect(receiver.shadows).toBe(ShadowMode.ENABLED);
    expect(caster.shadows).toBe(ShadowMode.ENABLED);
    const receiverEast = Matrix4.getColumn(receiverFrame, 0, new Cartesian3());
    const firstCameraPosition = Cartesian3.clone(scene.camera.positionWC);
    const firstCameraDirection = Cartesian3.clone(scene.camera.directionWC);
    const offsetCameraPosition = Cartesian3.add(
      cameraPosition,
      Cartesian3.multiplyByScalar(receiverEast, 250.0, new Cartesian3()),
      new Cartesian3(),
    );
    setShadowCamera(offsetCameraPosition, receiverNorth);
    expect(scene.camera.positionWC).not.toEqual(firstCameraPosition);
    expect(scene.camera.directionWC).not.toEqual(firstCameraDirection);
    caster.shadows = ShadowMode.DISABLED;
    const movedUnshadowedReceiver = renderNativeShadow();
    caster.shadows = ShadowMode.ENABLED;
    const movedShadowedReceiver = renderNativeShadow();
    expect(movedShadowedReceiver).not.toEqual(movedUnshadowedReceiver);
    expect(scene.shadowMap).toBe(nativeShadowMap);
    const primaryBeforeTimeChange = Cartesian3.clone(
      effects._pipeline._primaryLightDirection,
    );
    effects.update(
      scene,
      JulianDate.addHours(nativeShadowTime, 1.0, new JulianDate()),
    );
    expect(scene.shadowMap).toBe(nativeShadowMap);
    expect(effects._pipeline._primaryLightDirection).not.toEqual(
      primaryBeforeTimeChange,
    );

    // P4 extends the same source to fixed-Z ambient, never directional fog.
    const planarFog = renderFog(atmosphereSource, false, 1.0, 0.0);
    expect(rgbEnergy(planarFog)).toBeGreaterThan(0.0);
    expect(renderFog(atmosphereSource, false, 0.0, 1.0).slice(0, 3)).toEqual([
      0.0, 0.0, 0.0,
    ]);
  }, 90000);

  it("keeps Planar aerial scattering continuous across the horizon on the actual GPU", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const pixels = executeHalfFloatQuad(
      [
        atmosphereSource,
        `uniform sampler2D u_transmittanceTexture;
        uniform sampler3D u_scatteringTexture;
        uniform sampler2D u_irradianceTexture;
        void main() {
          float mu = (floor(gl_FragCoord.x) - 1.0) * 0.001;
          vec3 direction = vec3(0.0, sqrt(1.0 - mu * mu), mu);
          vec3 sun = normalize(vec3(0.4, 0.2, 0.89));
          bool intersects;
          vec3 transmittance;
          vec3 radiance = sceneGISPlanarRadianceToPoint(
            u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
            vec3(0.0, 0.0, 600.0), direction, sun, 20500.0, false,
            intersects, transmittance);
          out_FragColor = vec4(gl_FragCoord.y < 1.0 ? radiance : transmittance, 1.0);
        }`,
      ],
      { width: 3, height: 2, uniformMap: effects._pipeline._uniformMap },
    );
    pixels.forEach(expectFiniteHdrStorage);
    expect(rgbEnergy(pixels[1])).toBeGreaterThan(0.01);
    for (const column of [0, 2]) {
      for (let channel = 0; channel < 3; channel++) {
        expect(
          Math.abs(pixels[column][channel] / pixels[1][channel] - 1.0),
        ).toBeLessThan(0.02);
        expect(
          Math.abs(pixels[3 + column][channel] - pixels[4][channel]),
        ).toBeLessThan(0.001);
      }
    }
  });

  it("keeps Planar atmosphere invariant across a long vacuum entry", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const width = 256;
    const pixels = executeHalfFloatQuad(
      [
        atmosphereSource,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittanceTexture;
        uniform sampler3D u_scatteringTexture;
        uniform sampler2D u_irradianceTexture;
        void main() {
          vec3 direction = normalize(vec3(
              (gl_FragCoord.x - 128.0) / 128.0, 0.37, -1.0));
          float height = mod(floor(gl_FragCoord.y), 2.0) < 0.5
              ? 60000.0 : 250000000.0;
          bool intersects;
          vec3 transmittance;
          vec3 radiance = sceneGISPlanarRadianceToPoint(
              u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
              vec3(0.0, 0.0, height), direction,
              normalize(vec3(0.4, 0.2, 0.89)), 1000000000.0,
              gl_FragCoord.y < 2.0, intersects, transmittance);
          out_FragColor = vec4(radiance, transmittance.r);
        }`,
      ],
      { width, height: 4, uniformMap: effects._pipeline._uniformMap },
    );
    let maximumDelta = 0;
    let minimumGroundContribution = Infinity;
    for (let x = 0; x < width; x++) {
      for (const row of [0, 2]) {
        const reference = pixels[row * width + x];
        const distant = pixels[(row + 1) * width + x];
        expectFiniteHdrStorage(reference);
        expectFiniteHdrStorage(distant);
        expect(rgbEnergy(reference)).toBeGreaterThan(0.01);
        expect(reference[3]).toBeGreaterThan(0.1);
        expect(reference[3]).toBeLessThan(1.0);
        for (let channel = 0; channel < 4; channel++) {
          maximumDelta = Math.max(
            maximumDelta,
            Math.abs(reference[channel] - distant[channel]),
          );
        }
      }
      minimumGroundContribution = Math.min(
        minimumGroundContribution,
        rgbEnergy(pixels[x]) - rgbEnergy(pixels[2 * width + x]),
      );
    }
    expect(minimumGroundContribution).toBeGreaterThan(0.01);
    // The optical segment is identical; allow only the half-float output ULP.
    expect(maximumDelta).toBeLessThan(0.001);
  });

  it("preserves finite Planar atmosphere endpoints and slab exits", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const pixels = executeHalfFloatQuad(
      [
        atmosphereSource,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittanceTexture;
        uniform sampler3D u_scatteringTexture;
        uniform sampler2D u_irradianceTexture;
        void main() {
          float index = floor(gl_FragCoord.x);
          bool alternate = gl_FragCoord.y > 1.0;
          float height = alternate ? 250000000.0 : 60000.0;
          float distance = height - (index < 1.0 ? 10000.0 : 0.0);
          vec3 direction = vec3(0.0, 0.0, -1.0);
          if (index > 1.0 && index < 3.0) {
            height = 10000.0;
            direction.z = 1.0;
            distance = alternate ? 1000000000.0 : 50000.0;
          }
          if (index > 2.0) {
            height = 250000000.0;
            direction.z = alternate ? -1.0 : 1.0;
            distance = 1000.0;
          }
          if (index > 3.0) {
            height = 1000.0;
            direction = normalize(vec3(1.0, 0.0, alternate ? 0.001 : 0.0));
            distance = 20.0;
          }
          bool intersects;
          vec3 transmittance;
          vec3 radiance = sceneGISPlanarRadianceToPoint(
              u_transmittanceTexture, u_scatteringTexture, u_irradianceTexture,
              vec3(0.0, 0.0, height), direction,
              normalize(vec3(0.4, 0.2, 0.89)), distance, true,
              intersects, transmittance);
          out_FragColor = vec4(radiance, transmittance.b);
        }`,
      ],
      { width: 5, height: 2, uniformMap: effects._pipeline._uniformMap },
    );
    for (const x of [0, 1, 2, 4]) {
      expectFiniteHdrStorage(pixels[x]);
      expectFiniteHdrStorage(pixels[x + 5]);
      expect(rgbEnergy(pixels[x])).toBeGreaterThan(0.0);
      expect(pixels[x + 5]).toEqualEpsilon(pixels[x], 0.001);
    }
    // A receiver inside the slab must not acquire the ground contribution.
    expect(pixels[0][3]).toBeGreaterThan(pixels[1][3]);
    expect(pixels[3]).toEqual([0, 0, 0, 1]);
    expect(pixels[8]).toEqual([0, 0, 0, 1]);
    // A short shallow ray must not become an empty optical path.
    expect(pixels[9][3]).toBeLessThan(1.0);
  });

  it("keeps a real Planar opaque face continuous across the horizon", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    scene.canvas.width = 256;
    scene.canvas.height = 256;
    scene.camera.frustum.aspectRatio = 1;
    scene.camera.frustum.near = 1;
    scene.camera.frustum.far = 100000;
    scene.camera.setView({
      destination: new Cartesian3(0, 0, 600),
      orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
    });
    scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(2400, 1200, 1200),
            vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
          }),
          modelMatrix: Matrix4.fromTranslation(new Cartesian3(0, 7000, 600)),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromBytes(80, 20, 20, 255),
            ),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          flat: true,
          translucent: false,
          closed: true,
        }),
        asynchronous: false,
      }),
    );
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.89),
      new Cartesian3(),
    );
    const time = JulianDate.fromIso8601("2026-06-21T02:30:00Z");
    environment.update(scene, time);
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.backgroundRadianceScale = 10;
    effects.update(scene, time);
    scene.renderForSpecs(time);
    const identity = readFramePixels();
    effects.showAerialPerspective = true;
    effects.update(scene, time);
    scene.renderForSpecs(time);
    const aerial = readFramePixels();
    let maximumStep = 0;
    for (let y = 124; y <= 132; y++) {
      const pixel = (y * 256 + 128) * 4;
      expect(identity[pixel]).toBeGreaterThan(20);
      for (let channel = 0; channel < 3; channel++) {
        maximumStep = Math.max(
          maximumStep,
          Math.abs(aerial[pixel + channel] - aerial[pixel - 256 * 4 + channel]),
        );
      }
    }
    expect(maximumStep).toBeLessThan(4);
    expect(maximumRgbDelta(identity, aerial)).toBeGreaterThan(12);
  });

  it("keeps Planar P5 far transport complete and aerial sources continuous on the actual GPU", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const paths = executeHalfFloatQuad(
      [
        atmosphereSource,
        `void main() {
        float index = floor(gl_FragCoord.x);
        float distance = index < 1.0 ? 100000.0 : index < 2.0 ? 300000.0 :
          index < 3.0 ? 600000.0 : index < 4.0 ? 1000000.0 :
          index < 5.0 ? 3000000.0 : 20000000.0;
        vec3 origin = vec3(0.0, 0.0, 10000.0);
        vec3 direction = vec3(0.0, sqrt(1.0 - 1.0e8 / (distance * distance)),
          -10000.0 / distance);
        if (gl_FragCoord.y > 1.0) {
          direction = vec3(0.0, 1.0, 0.0);
        }
        float start;
        float end;
        sceneGISPlanarSlabSegment(origin, direction, distance, start, end);
        out_FragColor = vec4(sceneGISPlanarSegmentTransmittance(
          origin.z, direction.z, end - start), (end - start) / distance);
      }`,
      ],
      { width: 6, height: 2 },
    );
    paths.forEach(expectFiniteHdrStorage);
    const distances = [100000, 300000, 600000, 1000000, 3000000, 20000000];
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < distances.length; i++) {
        const pixel = paths[row * 6 + i];
        expect(pixel[3]).toEqualEpsilon(1, 0.001);
        // Closed-form column density for the independently specified geometry.
        const rayleigh =
          row === 0 ? (8000 * (1 - Math.exp(-1.25))) / 10000 : Math.exp(-1.25);
        const mie =
          row === 0
            ? (1200 * (1 - Math.exp(-10000 / 1200))) / 10000
            : Math.exp(-10000 / 1200);
        const red = Math.exp(
          -distances[i] * (5.802e-6 * rayleigh + 4.44e-6 * mie),
        );
        expect(pixel[0]).toEqualEpsilon(red, 0.0005);
        if (i > 0) {
          expect(pixel[0]).toBeLessThanOrEqual(paths[row * 6 + i - 1][0]);
        }
      }
    }
    scene.logarithmicDepthBuffer = false;
    scene.camera.switchToOrthographicFrustum();
    scene.camera.frustum.width = 2;
    scene.camera.frustum.near = 1;
    scene.camera.frustum.far = 40000000;
    scene.camera.setView({
      destination: new Cartesian3(800000, 600000, 10000),
      orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
    });
    environment.sunDirection = Cartesian3.UNIT_Z;
    environment.update(scene, scene.frameState.time);
    effects.update(scene, scene.frameState.time);
    scene.context.uniformState.updateCamera(scene.camera);
    scene.context.uniformState.updateFrustum(scene.camera.frustum);
    const textures = [];
    function constant(value) {
      const texture = new Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
      });
      copyConstantHalfTexture(texture, value);
      textures.push(texture);
      return texture;
    }
    const input = constant([0.25, 0.5, 0.75, 1]);
    const depth = constant([0.5, 0, 0, 1]);
    const cloud = constant([0, 0, 0, 0]);
    const cloudDistance = constant([0.1, 0.1, 0.1, 1]);
    let showClouds = false;
    let backgroundScale = 10;
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_colorTexture: () => input,
      u_depthTexture: () => depth,
      u_cloudColorTexture: () => cloud,
      u_cloudDistanceTexture: () => cloudDistance,
      u_showAerialPerspective: () => true,
      u_showClouds: () => showClouds,
      u_showHeightFog: () => false,
      u_backgroundRadianceScale: () => backgroundScale,
      u_aerialRadianceScale: () => 1,
    };
    const sources = [
      atmosphereSource,
      cloudShadowSource,
      heightFogSource,
      cloudSource,
      planarCloudTransportSource,
    ];
    function render(fragment) {
      return executeHalfFloatQuad([...sources, fragment], {
        uniformMap: uniforms,
      })[0];
    }
    try {
      const background = render(backgroundFragmentSource);
      const distant = render(aerialFragmentSource);
      expectFiniteHdrStorage(distant);
      expect(rgbEnergy(background)).toBeGreaterThan(0.1);
      expect(distant).toEqualEpsilon(background, 0.002);
      // A fully absorbing test cloud isolates its additive aerial source.
      showClouds = true;
      copyConstantHalfTexture(depth, [1, 0, 0, 1]);
      const cloudAerial = render(aerialFragmentSource);
      backgroundScale = 5;
      expect(render(aerialFragmentSource).slice(0, 3)).toEqualEpsilon(
        cloudAerial.slice(0, 3).map((value) => value * 0.5),
        0.002,
      );
    } finally {
      textures.forEach((texture) => texture.destroy());
    }
  });

  it("adds irradiance-driven Planar night ambient to fixed-Z ambient consumers on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.canvas.width = 16;
    scene.canvas.height = 16;
    scene.world.baseColor = new Color(0.4, 0.4, 0.4, 1);
    effects.showClouds = false;
    effects.surfaceRadianceScale = 10;
    const time = JulianDate.fromIso8601("2026-06-21T12:00:00Z");
    const resources = effects._pipeline._resources;
    // Zero physical LUTs isolate the ambient source from precomputed twilight.
    copyConstantHalfTexture(resources.transmittanceTexture, [0, 0, 0, 1]);
    copyConstantHalfTexture(resources.irradianceTexture, [0, 0, 0, 1]);
    function renderSurface(x, sunZ) {
      environment.sunDirection = new Cartesian3(
        Math.sqrt(1 - sunZ * sunZ),
        0,
        sunZ,
      );
      scene.camera.setView({
        destination: new Cartesian3(x, 100000, 500),
        orientation: {
          direction: new Cartesian3(0, 0, -1),
          up: Cartesian3.UNIT_Y,
        },
      });
      environment.update(scene, time);
      effects.update(scene, time);
      scene.renderForSpecs(time);
      return readCenterPixel();
    }
    const night = renderSurface(200000, -1);
    expect(night[0]).toBeGreaterThan(0);
    expect(night[2]).toBeGreaterThan(night[0]);
    expect(renderSurface(-200000, -1)).toEqual(night);
    effects.showCloudShadows = false;
    expect(renderSurface(200000, -1)).toEqual(night);
    // A black physical sky requires fill even with a positive Sun elevation.
    expect(renderSurface(200000, 1)).toEqual(night);
    effects.nightAmbientIntensity = 0;
    expect(renderSurface(200000, -1).slice(0, 3)).toEqual([0, 0, 0]);
    effects.nightAmbientIntensity = 1;
    renderSurface(200000, -1);
    expect(effects._pipeline._resources).toBe(resources);
    expect(scene.shadowMap.enabled).toBe(false);

    const record = { ...scene.frameState._sceneGISPlanarLighting };
    let position = new Cartesian3(0, 0, 2500);
    function probe(sunZ, intensity = 1) {
      record.nightAmbientIntensity = intensity;
      record.sunDirection = new Cartesian3(Math.sqrt(1 - sunZ * sunZ), 0, sunZ);
      return executeHalfFloatQuad(
        [
          planarLighting.source,
          heightFogSource,
          cloudSource,
          `precision highp float;
        precision highp sampler3D;
        uniform vec3 u_testPosition;
        void main() {
          vec3 sun = u_sceneGISActualSunDirection;
          vec3 beam;
          vec3 sky;
          vec3 result;
          if (gl_FragCoord.x < 2.0) {
            sceneGISPlanarSurfaceIrradiance(u_testPosition.z, beam, sky);
            result = gl_FragCoord.x < 1.0 ? beam : sky;
          } else if (gl_FragCoord.x < 4.0) {
            sceneGISCloudIncidentIrradiance(u_sceneGISTransmittanceTexture,
              u_sceneGISIrradianceTexture, u_testPosition, vec3(0.0), sun,
              sun, vec3(1.0), beam, sky);
            result = gl_FragCoord.x < 3.0 ? beam : sky;
          } else {
            bool ambient = gl_FragCoord.x < 5.0;
            result = sceneGISApplyExponentialHeightFog(
              u_sceneGISTransmittanceTexture, u_sceneGISIrradianceTexture, vec3(0.0), u_testPosition,
              vec3(0.0, 1.0, 0.0), sun, 10000.0, 0.0,
              3.0e-5, 1.0e-3, 0.0, 0.0, 1.0, 1.0,
              ambient ? 1.0 : 0.0, ambient ? 0.0 : 1.0, 4.0);
          }
          out_FragColor = vec4(result, 1.0);
        }`,
        ],
        {
          width: 6,
          uniformMap: {
            ...planarLighting.createUniformMap(() => record),
            u_testPosition: () => position,
          },
        },
      );
    }
    const fullNight = probe(-1);
    fullNight.forEach(expectFiniteHdrStorage);
    const canonical = [0.02, 0.036, 0.06];
    expect(fullNight[1].slice(0, 3)).toEqualEpsilon(canonical, 0.00005);
    expect(fullNight[3].slice(0, 3)).toEqualEpsilon(canonical, 0.00005);
    expect(rgbEnergy(fullNight[4])).toBeGreaterThan(0);
    for (const index of [0, 2, 5]) {
      expect(fullNight[index].slice(0, 3)).toEqual([0, 0, 0]);
    }
    expect(probe(-0.2079116908)).toEqual(fullNight);
    const twilight = probe(-0.15);
    const dark = probe(-1, 0);
    for (const index of [1, 3, 4]) {
      expect(rgbEnergy(twilight[index])).toBeGreaterThan(0);
      expect(twilight[index]).toEqual(fullNight[index]);
      expect(dark[index].slice(0, 3)).toEqual([0, 0, 0]);
    }
    position = new Cartesian3(20000000, -30000000, 2500);
    expect(probe(-1)).toEqual(fullNight);
    // Nonzero physical sources prove day identity beyond a black-LUT fixture.
    copyConstantHalfTexture(resources.transmittanceTexture, [0.2, 0.2, 0.2, 1]);
    copyConstantHalfTexture(resources.irradianceTexture, [2, 2, 2, 1]);
    for (const sunZ of [1, -0.1045284633]) {
      expect(probe(sunZ)).toEqual(probe(sunZ, 0));
    }
  }, 90000);

  it("uses the WGS84 geodetic fallback normal at mid latitude on the actual GPU", function () {
    scene = createScene();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const helperEnd = globeSurfaceLightingSource.indexOf(
      "vec3 sceneGISGlobeSurfaceLighting",
    );
    const helperSource = globeSurfaceLightingSource.slice(0, helperEnd);
    const surfacePosition = Cartesian3.fromDegrees(15.0, 45.0, 0.0);
    const expected = Ellipsoid.WGS84.geodeticSurfaceNormal(
      surfacePosition,
      new Cartesian3(),
    );
    const pixel = executeHalfFloatQuad(
      [
        helperSource,
        `precision highp float;
        uniform vec3 u_testSurfacePosition;
        void main() {
          vec3 normal = sceneGISGlobeGeodeticSurfaceNormal(
            u_testSurfacePosition);
          out_FragColor = vec4(
            normal * 0.5 + 0.5,
            normal.z == 0.0 ? 0.0 : normal.x / normal.z);
        }`,
      ],
      {
        uniformMap: {
          u_testSurfacePosition: () => surfacePosition,
        },
      },
    )[0];
    expect(pixel[0]).toEqualEpsilon(expected.x * 0.5 + 0.5, 0.001);
    expect(pixel[1]).toEqualEpsilon(expected.y * 0.5 + 0.5, 0.001);
    expect(pixel[2]).toEqualEpsilon(expected.z * 0.5 + 0.5, 0.001);
    expect(pixel[3]).toEqualEpsilon(expected.x / expected.z, 0.001);
    expect(pixel[3]).not.toEqualEpsilon(
      surfacePosition.x / surfacePosition.z,
      0.001,
    );
  });

  it("fails deterministic planar native conflicts before attachment", function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.moon = {
      show: true,
      isDestroyed: function () {
        return false;
      },
      destroy: function () {
        return undefined;
      },
    };

    expect(function () {
      effects.firstUpdate(scene, scene.frameState.time);
    }).toThrowDeveloperError();
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
    expect(effects._pipeline).toBeUndefined();
  });

  it("publishes planar Texture3D resources, toggles warm, and re-registers", async function () {
    const fetchArrayBuffer = Resource.fetchArrayBuffer;
    const fetch = spyOn(Resource, "fetchArrayBuffer").and.callFake(
      function (url) {
        return fetchArrayBuffer(url);
      },
    );
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }

    await publishPlanarResources(true);
    expect(fetch).toHaveBeenCalledTimes(8);
    const assetUrls = fetch.calls.all().map((call) => String(call.args[0]));
    for (const url of assetUrls.slice(0, 3)) {
      expect(url).toContain("Assets/SceneGIS/Environment/PlanarEarth/");
      expect(url).not.toContain("BrunetonEarth");
    }
    for (const url of assetUrls.slice(3)) {
      expect(url).toContain("Assets/SceneGIS/Environment/CloudCore/");
    }
    expect(effects.ready).toBe(true);
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBe(effects._pipeline);
    const resources = effects._pipeline._resources;
    expect(resources.transmittanceTexture.sizeInBytes).toBe(131072);
    expect(resources.scatteringTexture.width).toBe(256);
    expect(resources.scatteringTexture.height).toBe(128);
    expect(resources.scatteringTexture.depth).toBe(32);
    expect(resources.scatteringTexture.sizeInBytes).toBe(8388608);
    expect(resources.irradianceTexture.sizeInBytes).toBe(8192);
    expect(resources.vertexArray).toBeDefined();
    expect(resources.backgroundProgram).toBeDefined();
    expect(resources.aerialProgram).toBeDefined();
    expect(resources.aerialLogDepthProgram).toBeDefined();
    expect(resources.aerialLogDepthProgram).not.toBe(resources.aerialProgram);
    expect(resources.cloudProgram).toBeDefined();
    expect(resources.cloudLogDepthProgram).toBeDefined();
    expect(resources.cloudLogDepthProgram).not.toBe(resources.cloudProgram);
    expect(resources.cloudResolveProgram).toBeDefined();
    expect(resources.cloudResolveLogDepthProgram).toBeDefined();
    // Planar uses the pinned reference cloud assets with mip chains.
    expect(resources.cloudShapeTexture.sizeInBytes).toBe(2396745);
    expect(resources.cloudOccupancyTexture.sizeInBytes).toBe(2396745);
    expect(resources.cloudDetailTexture.sizeInBytes).toBe(37449);
    expect(resources.cloudWeatherTexture.sizeInBytes).toBe(1398101);
    expect(resources.cloudTurbulenceTexture.sizeInBytes).toBe(87381);
    expect(resources.cloudStbnTexture.sizeInBytes).toBe(1048576);
    for (const texture of [
      resources.cloudShapeTexture,
      resources.cloudDetailTexture,
      resources.cloudTurbulenceTexture,
    ]) {
      expect(texture.sampler.wrapS).toBe(TextureWrap.REPEAT);
      expect(texture.sampler.wrapT).toBe(TextureWrap.REPEAT);
      expect(texture.sampler.wrapR).toBe(TextureWrap.REPEAT);
      expect(texture.sampler.minificationFilter).toBe(
        TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
      );
    }
    expect(resources.cloudOccupancyTexture.sampler.wrapS).toBe(
      TextureWrap.REPEAT,
    );
    expect(resources.cloudOccupancyTexture.sampler.wrapT).toBe(
      TextureWrap.REPEAT,
    );
    expect(resources.cloudOccupancyTexture.sampler.wrapR).toBe(
      TextureWrap.REPEAT,
    );
    expect(resources.cloudOccupancyTexture.sampler.minificationFilter).toBe(
      TextureMinificationFilter.NEAREST_MIPMAP_NEAREST,
    );
    expect(resources.cloudStbnTexture.sampler.wrapR).toBe(TextureWrap.REPEAT);
    const destroyAerialProgram = spyOn(
      resources.aerialProgram,
      "destroy",
    ).and.callThrough();
    const destroyAerialLogDepthProgram = spyOn(
      resources.aerialLogDepthProgram,
      "destroy",
    ).and.callThrough();

    effects.enabled = false;
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
    expect(effects.ready).toBe(true);
    effects.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(effects._pipeline._resources).toBe(resources);

    const element = effects._element;
    effects.disconnectedCallback(element);
    expect(effects.ready).toBe(false);
    expect(resources.vertexArray.isDestroyed()).toBe(true);
    expect(resources.transmittanceTexture.isDestroyed()).toBe(true);
    expect(resources.scatteringTexture.isDestroyed()).toBe(true);
    expect(resources.irradianceTexture.isDestroyed()).toBe(true);
    expect(resources.cloudShapeTexture.isDestroyed()).toBe(true);
    expect(resources.cloudOccupancyTexture.isDestroyed()).toBe(true);
    expect(resources.cloudDetailTexture.isDestroyed()).toBe(true);
    expect(resources.cloudWeatherTexture.isDestroyed()).toBe(true);
    expect(resources.cloudTurbulenceTexture.isDestroyed()).toBe(true);
    expect(resources.cloudStbnTexture.isDestroyed()).toBe(true);
    expect(destroyAerialProgram).toHaveBeenCalledTimes(1);
    expect(destroyAerialLogDepthProgram).toHaveBeenCalledTimes(1);
    effects.connectedCallback(element);
    await publishPlanarResources();
    // Two cold shader generations must finish before Jasmine tears down the scene.
  }, 120000);

  it("keeps hidden Planar medium passes idle while physical lighting is ready and allocates aerial HDR only on demand", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    await publishPlanarResources();
    expect(effects.ready).toBe(true);
    expect(scene.frameState._sceneGISPlanarLighting.active).toBe(true);
    const resources = effects._pipeline._resources;
    expect(resources.aerialFramebuffer).toBeUndefined();
    expect(resources.cloudFramebuffer).toBeUndefined();

    effects.showAtmosphere = true;
    await pollToPromise(function () {
      effects.update(scene, scene.frameState.time);
      return effects.ready;
    });
    scene.renderForSpecs();
    expect(effects._pipeline._resources).toBe(resources);
    expect(effects._pipeline._resources.aerialFramebuffer).toBeUndefined();

    effects.showAerialPerspective = true;
    scene.renderForSpecs();
    const firstAerialFramebuffer =
      effects._pipeline._resources.aerialFramebuffer;
    expect(firstAerialFramebuffer).toBeDefined();
    const firstFramebuffer = firstAerialFramebuffer.framebuffer;
    scene.canvas.width += 1;
    scene.canvas.height += 1;
    scene.renderForSpecs();
    expect(effects._pipeline._resources.aerialFramebuffer).not.toBe(
      firstAerialFramebuffer,
    );
    expect(firstFramebuffer.isDestroyed()).toBe(true);
  });

  it("keys the aerial pass viewport to an input-sized texture", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const command = effects._pipeline._resources.aerialCommand;
    const execute = spyOn(command, "execute");
    const input = scene.context.defaultTexture;
    scene.canvas.width = 4;
    scene.canvas.height = 3;

    effects._pipeline.executeHdr(scene.context, input, input, input);

    expect(input.width).not.toBe(scene.context.drawingBufferWidth);
    const passState = execute.calls.mostRecent().args[1];
    expect(passState.viewport.x).toBe(0);
    expect(passState.viewport.y).toBe(0);
    expect(passState.viewport.width).toBe(input.width);
    expect(passState.viewport.height).toBe(input.height);
    expect(
      effects._pipeline._resources.aerialFramebuffer.getColorTexture(0).width,
    ).toBe(input.width);
  });

  it("selects precompiled linear and log-depth aerial variants without resource churn", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources(true);
    effects.update(scene, scene.frameState.time);
    const resources = effects._pipeline._resources;
    const command = resources.aerialCommand;
    const input = scene.context.defaultTexture;
    const fetch = spyOn(Resource, "fetchArrayBuffer");
    const compile = spyOn(ShaderProgram, "fromCache");

    scene.frameState.useLogDepth = false;
    effects._pipeline.executeHdr(scene.context, input, input, input);
    expect(command.shaderProgram).toBe(resources.aerialProgram);

    scene.frameState.useLogDepth = true;
    effects._pipeline.executeHdr(scene.context, input, input, input);
    expect(command.shaderProgram).toBe(resources.aerialLogDepthProgram);

    scene.frameState.useLogDepth = false;
    effects._pipeline.executeHdr(scene.context, input, input, input);
    expect(command.shaderProgram).toBe(resources.aerialProgram);
    expect(effects._pipeline._resources).toBe(resources);
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();

    const lighting = scene.frameState._sceneGISPlanarLighting;
    const query = lighting.getTranslucentSurfaceAerialTextureCount;
    const selection = spyOn(
      effects._pipeline,
      "currentAerialProgram",
    ).and.callThrough();
    const view = scene._environmentState;
    const previousPostProcess = view.usePostProcess;
    view.usePostProcess = true;
    try {
      expect(effects._pipeline._showClouds).toBe(false);
      for (const logDepth of [false, true]) {
        scene.frameState.useLogDepth = logDepth;
        const program = logDepth
          ? resources.aerialLogDepthProgram
          : resources.aerialProgram;
        expect(program.fragmentShaderSource.defines).not.toContain(
          "SCENEGIS_NO_CLOUDS",
        );
        expect(query()).toBe(3);
        expect(selection.calls.mostRecent().returnValue).toBe(program);
      }

      // Feed the actual published program's demand into the Globe budget.
      const limit = ContextLimits.maximumTextureImageUnits;
      const budgetFrame = {
        passes: { render: true },
        globeTranslucencyState: { translucent: true },
        shadowState: { shadowsEnabled: true },
        _sceneGISGlobeLighting: lighting,
      };
      const globeCapacity = (afterNative) =>
        _SceneGISGlobeMaterial(
          afterNative,
          undefined,
          true,
          undefined,
          budgetFrame,
        );
      const firstBatch = globeCapacity(limit - 2);
      expect(firstBatch).toBe(limit - 7);
      if (limit === 16) {
        expect([firstBatch, 14 - firstBatch]).toEqual([9, 5]);
      }
      budgetFrame.shadowState.shadowsEnabled = false;
      expect(globeCapacity(limit - 1)).toBe(firstBatch);

      view.usePostProcess = false;
      expect(query()).toBe(0);
      budgetFrame.shadowState.shadowsEnabled = true;
      expect(globeCapacity(limit - 2)).toBe(limit - 5);
      expect(fetch).not.toHaveBeenCalled();
      expect(compile).not.toHaveBeenCalled();
    } finally {
      view.usePostProcess = previousPostProcess;
    }
  });

  it("reconstructs immutable linear and log depth exactly across both worlds", async function () {
    const inputPixelBits = Uint16Array.from(
      [0.25, 0.5, 0.75, 1.0],
      encodeFloat16,
    );
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      effects.showClouds = false;
      effects.showHeightFog = false;
      effects.showAerialPerspective = true;
      effects.update(scene, scene.frameState.time);
      scene.canvas.width = 4;
      scene.canvas.height = 1;
      scene.camera.switchToPerspectiveFrustum();
      scene.camera.frustum.near = 1.0;
      scene.camera.frustum.far = 1000000.0;
      if (mode === "planar") {
        scene.camera.setView({
          destination: new Cartesian3(0.0, 0.0, 1000.0),
          orientation: {
            direction: Cartesian3.UNIT_Y,
            up: Cartesian3.UNIT_Z,
          },
        });
      } else {
        const destination = Cartesian3.fromDegrees(0.0, 0.0, 1000.0);
        const frame = Transforms.eastNorthUpToFixedFrame(destination);
        scene.camera.setView({
          destination,
          orientation: {
            direction: Matrix4.multiplyByPointAsVector(
              frame,
              Cartesian3.UNIT_Y,
              new Cartesian3(),
            ),
            up: Matrix4.multiplyByPointAsVector(
              frame,
              Cartesian3.UNIT_Z,
              new Cartesian3(),
            ),
          },
        });
      }
      scene.renderForSpecs();
      scene.context.uniformState.updateCamera(scene.camera);
      scene.context.uniformState.updateFrustum(scene.camera.frustum);

      const inputValues = new Uint16Array(4 * 4);
      for (let pixel = 0; pixel < 4; pixel++) {
        inputValues.set(inputPixelBits, pixel * 4);
      }
      const inputTexture = new Texture({
        context: scene.context,
        width: 4,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        source: { arrayBufferView: inputValues },
      });
      const depthTexture = new Texture({
        context: scene.context,
        width: 4,
        height: 1,
        pixelFormat: PixelFormat.DEPTH_COMPONENT,
        pixelDatatype: PixelDatatype.UNSIGNED_INT,
      });
      const depthColor = new Texture({
        context: scene.context,
        width: 4,
        height: 1,
      });
      const depthFramebuffer = new Framebuffer({
        context: scene.context,
        colorTextures: [depthColor],
        depthTexture,
        destroyAttachments: false,
      });
      const depthPassState = new PassState(scene.context);
      depthPassState.framebuffer = depthFramebuffer;
      try {
        for (const [column, depth] of [0.0, 0.25, 0.75, 1.0].entries()) {
          depthPassState.scissorTest = {
            enabled: true,
            rectangle: new BoundingRectangle(column, 0, 1, 1),
          };
          new ClearCommand({
            depth,
            framebuffer: depthFramebuffer,
          }).execute(scene.context, depthPassState);
        }
        const results = { linear: [], log: [] };
        for (const useLogDepth of [false, true, false, true]) {
          scene.frameState.useLogDepth = useLogDepth;
          const evidence = readDirectDepthEvidence(depthTexture, useLogDepth);
          const output = effects._pipeline.executeHdr(
            scene.context,
            inputTexture,
            depthTexture,
            scene.context.defaultTexture,
          );
          const outputBits = readHalfTextureRawBits(output);
          const resources = effects._pipeline._resources;
          const selectedProgram = resources.aerialCommand.shaderProgram;
          const expectedProgram = useLogDepth
            ? resources.aerialLogDepthProgram
            : resources.aerialProgram;
          expect(selectedProgram).withContext(mode).toBe(expectedProgram);
          const shaderText = selectedProgram._fragmentShaderText;
          if (useLogDepth) {
            expect(shaderText).toContain("#define LOG_DEPTH");
            expect(shaderText).toContain("#define LOG_DEPTH_READ_ONLY");
          } else {
            expect(shaderText).not.toContain("#define LOG_DEPTH");
            expect(shaderText).not.toContain("#define LOG_DEPTH_READ_ONLY");
          }
          expect(evidence[0][3]).withContext(`${mode} clear zero`).toBe(0.0);
          expect(evidence[3][3]).withContext(`${mode} clear one`).toBe(0.0);
          expect(Array.from(outputBits.slice(0, 4)))
            .withContext(`${mode} clear zero identity`)
            .toEqual(Array.from(inputPixelBits));
          expect(Array.from(outputBits.slice(12, 16)))
            .withContext(`${mode} clear one identity`)
            .toEqual(Array.from(inputPixelBits));
          for (const index of [1, 2]) {
            expect(evidence[index][3])
              .withContext(`${mode} finite ${index}`)
              .toBe(1.0);
            expect(Number.isFinite(evidence[index][2])).toBe(true);
            expect(evidence[index][2]).toBeGreaterThan(0.0);
          }
          expect(evidence[2][2])
            .withContext(`${mode} ordered logarithmicDepth=${useLogDepth}`)
            .toBeGreaterThan(evidence[1][2]);
          if (useLogDepth) {
            expect(evidence[1][1]).not.toBe(evidence[1][0]);
            expect(evidence[2][1]).not.toBe(evidence[2][0]);
          } else {
            expect(evidence[1][1]).toBe(evidence[1][0]);
            expect(evidence[2][1]).toBe(evidence[2][0]);
          }
          results[useLogDepth ? "log" : "linear"].push(outputBits);
        }
        expect(results.linear[1])
          .withContext(`${mode} linear order independence`)
          .toEqual(results.linear[0]);
        expect(results.log[1])
          .withContext(`${mode} log order independence`)
          .toEqual(results.log[0]);
      } finally {
        depthFramebuffer.destroy();
        depthColor.destroy();
        depthTexture.destroy();
        inputTexture.destroy();
        disconnectControlledCloudMode();
      }
    }
  });

  ["globe", "planar"].forEach((mode) => {
    it(`keeps ${mode} twilight ambient above the night floor without adding daylight energy`, async function () {
      await connectControlledCloudMode(mode, () => {
        effects.showClouds = false;
      });
      const program = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        `precision highp float;
       uniform sampler2D u_irradianceTexture;
       void main() {
         float x = floor(gl_FragCoord.x);
         float hemisphere = floor(gl_FragCoord.y) * 0.5;
         vec3 floorValue = SCENEGIS_READABLE_NIGHT_SKY_IRRADIANCE * hemisphere;
         // Synthetic input isolates the transition, including both C1 joins.
         vec3 sky = floorValue * (x / 40.0);
         if (x >= 81.0) {
           float elevation = radians(x - 111.0);
           vec3 sun = vec3(cos(elevation), 0.0, sin(elevation));
           vec3 normal = vec3(sqrt(max(1.0-pow(2.0*hemisphere-1.0,2.0),0.0)),
               0.0, 2.0*hemisphere-1.0);
           #ifdef SCENEGIS_GLOBE
           sky = sceneGISSkyRadianceToScene(sceneGISGlobeDirectionalSkyIrradiance(
               u_irradianceTexture, vec3(0,0,6360), normal, sun));
           #else
           sky = sceneGISSkyRadianceToScene(sceneGISPlanarSkyIrradiance(
               u_irradianceTexture, 0.0, sun.z)) * hemisphere;
           #endif
         }
         out_FragColor = vec4(sky + sceneGISNightAmbientIrradiance(sky, hemisphere), 1);
       }`,
        mode === "globe",
      );
      try {
        const options = {
          defines: program.fragmentShaderSource.defines,
          width: 142,
          height: 3,
          uniformMap: effects._pipeline._uniformMap,
        };
        effects.nightAmbientIntensity = 0;
        const physical = executeHalfFloatQuad(
          program.fragmentShaderSource.sources,
          options,
        );
        effects.nightAmbientIntensity = 1;
        const filled = executeHalfFloatQuad(
          program.fragmentShaderSource.sources,
          options,
        );
        const reference = [0.02, 0.036, 0.06];
        for (let row = 0; row < 3; row++) {
          for (let x = 0; x < 142; x++) {
            const i = row * 142 + x;
            for (let c = 0; c < 3; c++) {
              const floor = reference[c] * row * 0.5;
              expect(filled[i][c]).toBeGreaterThanOrEqual(floor - 0.00005);
              expect(filled[i][c]).toBeGreaterThanOrEqual(
                physical[i][c] - 0.00005,
              );
              if (physical[i][c] >= 1.25 * floor || row === 0) {
                expect(filled[i][c]).toBe(physical[i][c]);
              }
              if (x <= 30) {
                expect(filled[i][c]).toEqualEpsilon(floor, 0.00005);
              }
              if (x > 0 && x <= 80) {
                expect(filled[i][c]).toBeGreaterThanOrEqual(filled[i - 1][c]);
                expect(filled[i][c] - filled[i - 1][c]).toBeLessThan(0.002);
              }
            }
          }
        }
      } finally {
        program.destroy();
      }
    });

    it(`validates ${mode} night ambient intensity and solar white balance as warm state`, async function () {
      await connectControlledCloudMode(mode, () => {
        effects.showClouds = false;
      });
      expect(effects.nightAmbientIntensity).toBe(1.0);
      expect(effects.whiteBalance).toBe(true);
      const options = {
        mode,
        world: mode === "planar" ? scene.world : undefined,
      };
      expect(
        new SceneGISEnvironmentEffects({
          ...options,
          nightAmbientIntensity: 0.5,
        }).nightAmbientIntensity,
      ).toBe(0.5);
      expect(
        new SceneGISEnvironmentEffects({ ...options, whiteBalance: false })
          .whiteBalance,
      ).toBe(false);
      expect(
        () => new SceneGISEnvironmentEffects({ ...options, whiteBalance: 1 }),
      ).toThrowDeveloperError();
      expect(() => {
        effects.whiteBalance = 1;
      }).toThrowDeveloperError();
      [-0.1, 8.1, NaN, Infinity, "0.5"].forEach((value) => {
        expect(
          () =>
            new SceneGISEnvironmentEffects({
              ...options,
              nightAmbientIntensity: value,
            }),
        ).toThrowDeveloperError();
        expect(() => {
          effects.nightAmbientIntensity = value;
        }).toThrowDeveloperError();
      });
      const resources = effects._pipeline._resources;
      const request = spyOn(scene, "requestRender");
      const fetch = spyOn(Resource, "fetchArrayBuffer");
      const compile = spyOn(ShaderProgram, "fromCache");
      for (const value of [0, 0.5, 8, 1]) {
        effects.nightAmbientIntensity = value;
        expect(effects._pipeline._uniformMap.u_nightAmbientIntensity()).toBe(
          value,
        );
        effects.update(scene, scene.frameState.time);
        expect(
          scene.frameState[
            mode === "globe"
              ? "_sceneGISGlobeLighting"
              : "_sceneGISPlanarLighting"
          ].nightAmbientIntensity,
        ).toBe(value);
      }
      effects.nightAmbientIntensity = 1;
      const history = spyOn(effects._pipeline, "invalidateCloudHistory");
      for (const value of [false, true, true]) {
        effects.whiteBalance = value;
        effects.update(scene, scene.frameState.time);
        expect(
          scene.frameState[
            mode === "globe"
              ? "_sceneGISGlobeLighting"
              : "_sceneGISPlanarLighting"
          ].whiteBalance,
        ).toBe(value);
      }
      expect(history).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(6);
      expect(fetch).not.toHaveBeenCalled();
      expect(compile).not.toHaveBeenCalled();
      expect(effects._pipeline._resources).toBe(resources);
    });
  });

  it("validates Globe aerial distance scaling and keeps it a warm uniform", async function () {
    const defaults = new SceneGISEnvironmentEffects({ mode: "globe" });
    expect(defaults.aerialPerspectiveDistanceScale).toBe(0.5);
    for (const value of [0, 1]) {
      const explicit = new SceneGISEnvironmentEffects({
        mode: "globe",
        backgroundRadianceScale: value,
        surfaceRadianceScale: value,
        aerialPerspectiveDistanceScale: value,
      });
      expect(explicit.backgroundRadianceScale).toBe(value);
      expect(explicit.surfaceRadianceScale).toBe(value);
      expect(explicit.aerialPerspectiveDistanceScale).toBe(value);
    }
    for (const value of [-0.1, 8.1, NaN, Infinity, "0.5"]) {
      expect(
        () =>
          new SceneGISEnvironmentEffects({
            mode: "globe",
            aerialPerspectiveDistanceScale: value,
          }),
      ).toThrowDeveloperError();
      expect(() => {
        defaults.aerialPerspectiveDistanceScale = value;
      }).toThrowDeveloperError();
    }
    const world = connectPlanar();
    expect(effects.aerialPerspectiveDistanceScale).toBe(1.0);
    expect(() => {
      effects.aerialPerspectiveDistanceScale = 0.5;
    }).toThrowDeveloperError();
    expect(
      () =>
        new SceneGISEnvironmentEffects({
          mode: "planar",
          world,
          aerialPerspectiveDistanceScale: 0.5,
        }),
    ).toThrowDeveloperError();
    disconnectControlledCloudMode();
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
    });
    const resources = effects._pipeline._resources;
    const request = spyOn(scene, "requestRender");
    const fetch = spyOn(Resource, "fetchArrayBuffer");
    const compile = spyOn(ShaderProgram, "fromCache");
    for (const value of [0, 0.5, 8, 1]) {
      effects.aerialPerspectiveDistanceScale = value;
      expect(
        effects._pipeline._uniformMap.u_aerialPerspectiveDistanceScale(),
      ).toBe(value);
    }
    effects.aerialPerspectiveDistanceScale = 1;
    expect(request).toHaveBeenCalledTimes(4);
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
    expect(effects._pipeline._resources).toBe(resources);
  });

  it("scales Globe aerial distance with paired transport and excludes initial vacuum", async function () {
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
    });
    const program = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      `precision highp float;
       precision highp sampler3D;
       uniform sampler2D u_transmittanceTexture;
       uniform sampler3D u_scatteringTexture;
       void main() {
         int i = int(gl_FragCoord.x) / 4;
         int kind = int(gl_FragCoord.x) % 4;
         float scale = i == 0 ? 0.0 : i == 1 ? 1.0 : i == 2 ? 2.0 : 0.5;
         bool space = i >= 4 && i <= 6;
         vec3 origin = vec3(0, 0, space ? 100000.0 : 1000.0);
         vec3 direction = space ? vec3(0,0,-1) : vec3(0,1,0);
         float distance = i == 4 ? 90000.0 : i == 5 ? 20000.0 : 20000.0;
         if (i == 6) { direction = vec3(0,0,1); }
         float shadowLength = i == 7 ? 4000.0 : 0.0;
         vec3 sun = normalize(vec3(0.0, 0.3, 1.0));
         vec3 t;
         vec3 s;
         if (kind < 2) {
           s = sceneGISGlobeAerialRadianceToPoint(u_transmittanceTexture,
               u_scatteringTexture, origin, direction, sun, distance,
               shadowLength, scale, t);
         } else if (i == 0 || i == 5 || i == 6) {
           t = vec3(1); s = vec3(0);
         } else {
           // Independent reference endpoints: 40 km vacuum precedes the
           // 50 km atmosphere segment in case 4; its half path is 25 km.
           vec3 referenceOrigin = i == 4 ? vec3(0,0,60000) : origin;
           float referenceDistance = i == 4 ? 25000.0 :
               i == 1 ? 20000.0 : i == 2 ? 40000.0 : 10000.0;
           s = sceneGISGlobeSkyRadianceToPoint(u_transmittanceTexture,
               u_scatteringTexture, referenceOrigin, direction, sun,
               referenceDistance, i == 7 ? 2000.0 : 0.0, t);
         }
         out_FragColor = vec4(kind % 2 == 0 ? s : t, 1);
       }`,
      true,
    );
    try {
      const pixels = executeHalfFloatQuad(
        program.fragmentShaderSource.sources,
        {
          width: 32,
          defines: program.fragmentShaderSource.defines,
          uniformMap: effects._pipeline._uniformMap,
        },
      );
      for (let i = 0; i < 8; i++) {
        expect(pixels[i * 4])
          .withContext(`scattering ${i}`)
          .toEqualEpsilon(pixels[i * 4 + 2], 0.001);
        expect(pixels[i * 4 + 1])
          .withContext(`transmittance ${i}`)
          .toEqualEpsilon(pixels[i * 4 + 3], 0.001);
      }
      for (let channel = 0; channel < 3; channel++) {
        expect(pixels[12][channel]).toBeLessThan(pixels[4][channel]);
        expect(pixels[13][channel]).toBeGreaterThan(pixels[5][channel]);
      }
      expect(pixels[0]).toEqual([0, 0, 0, 1]);
      expect(pixels[1]).toEqual([1, 1, 1, 1]);
    } finally {
      program.destroy();
    }
  });

  it("applies Globe aerial distance to geometry and clouds without changing visibility", async function () {
    await connectControlledCloudMode("globe", () => {
      effects.showClouds = false;
    });
    const textures = [];
    function constant(value) {
      const texture = new Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
      });
      copyConstantHalfTexture(texture, value);
      textures.push(texture);
      return texture;
    }
    const input = constant([0.25, 0.5, 0.75, 1]);
    const depth = constant([20000, 0, 0, 1]);
    const cloud = constant([0.125, 0.25, 0.375, 0.5]);
    const cloudDepth = constant([0.015625, 0.0078125, 1, 1]);
    let distance = 20000;
    let clouds = false;
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_colorTexture: () => input,
      u_depthTexture: () => depth,
      u_cloudColorTexture: () => cloud,
      u_cloudDistanceTexture: () => cloudDepth,
      u_perspective: () => false,
      u_frustum: () => new Cartesian4(-1, 1, -1, 1),
      u_cameraDirection: () => Cartesian3.UNIT_Y,
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Z,
      u_east: () => Cartesian3.UNIT_X,
      u_north: () => Cartesian3.UNIT_Y,
      u_vertical: () => Cartesian3.UNIT_Z,
      u_sunDirection: () => Cartesian3.UNIT_Z,
      u_altitude: () => 1000,
      u_hasCurrentGlobeDepth: () => true,
      u_linearSceneDepth: () => true,
      u_sceneDepthPerspective: () => false,
      u_sceneDepthFrustum: () => new Cartesian4(-1, 1, -1, 1),
      u_showAerialPerspective: () => true,
      u_showHeightFog: () => false,
      u_showClouds: () => clouds,
      u_cloudCoverage: () => 0,
      u_sceneGISShowCrepuscularRays: () => false,
      u_cloudDepthOffset: () => Cartesian2.ZERO,
      u_backgroundRadianceScale: () => 1,
      u_aerialRadianceScale: () => 1,
      u_distance: () => distance,
    };
    const actual = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      aerialFragmentSource,
      true,
    );
    const expected = createEnvironmentEffectsProgramForSpecs(
      scene.context,
      `uniform sampler2D u_transmittanceTexture;
       uniform sampler3D u_scatteringTexture;
       uniform float u_aerialPerspectiveDistanceScale;
       uniform float u_distance;
       uniform bool u_showClouds;
       void main() {
         vec3 t;
         vec3 s = sceneGISGlobeSkyRadianceToPoint(u_transmittanceTexture,
             u_scatteringTexture, vec3(0,0,1000), vec3(0,1,0), vec3(0,0,1),
             u_distance * u_aerialPerspectiveDistanceScale, 0.0, t);
         vec3 color = u_distance == 0.0 ? vec3(0.25,0.5,0.75) :
             vec3(0.25,0.5,0.75) * t + s;
         if (u_showClouds && u_distance > 7812.5) {
           s = sceneGISGlobeSkyRadianceToPoint(u_transmittanceTexture,
               u_scatteringTexture, vec3(0,0,1000), vec3(0,1,0), vec3(0,0,1),
               15625.0 * u_aerialPerspectiveDistanceScale, 0.0, t);
           color = color * 0.5 + vec3(0.125,0.25,0.375) * t + s * 0.5;
         }
         out_FragColor = vec4(color,1);
       }`,
      true,
    );
    function render(program) {
      return executeHalfFloatQuad(program.fragmentShaderSource.sources, {
        defines: program.fragmentShaderSource.defines,
        uniformMap: uniforms,
      })[0];
    }
    try {
      for (const scale of [0, 0.5, 1, 2]) {
        effects.aerialPerspectiveDistanceScale = scale;
        for (const entry of [
          [20000, false],
          [20000, true],
          [5000, true],
          [0, false],
        ]) {
          [distance, clouds] = entry;
          copyConstantHalfTexture(depth, [distance, 0, 0, 1]);
          expect(render(actual))
            .withContext(`${scale}/${distance}/${clouds}`)
            .toEqualEpsilon(render(expected), 0.003);
        }
      }
    } finally {
      actual.destroy();
      expected.destroy();
      textures.forEach((texture) => texture.destroy());
    }
  });

  it("updates both radiance scales as independent warm uniforms only", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const resources = effects._pipeline._resources;
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    const fetch = spyOn(Resource, "fetchArrayBuffer");
    const compile = spyOn(ShaderProgram, "fromCache");

    requestRender.calls.reset();
    for (const entry of [
      {
        property: "backgroundRadianceScale",
        uniform: "u_backgroundRadianceScale",
      },
      {
        property: "aerialRadianceScale",
        uniform: "u_aerialRadianceScale",
      },
    ]) {
      for (const scale of [0.0, 1.0, 2.0, 64.0]) {
        effects[entry.property] = scale;
        expect(effects._pipeline._uniformMap[entry.uniform]()).toBe(scale);
      }
    }

    expect(requestRender).toHaveBeenCalledTimes(8);
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
    expect(effects._pipeline._resources).toBe(resources);
    expect(effects._pipeline.currentAerialProgram().isDestroyed()).toBe(false);
    function setCalibrationScale(property, value) {
      effects[property] = value;
    }
    for (const property of ["backgroundRadianceScale", "aerialRadianceScale"]) {
      for (const value of [-1.0, 64.1, Number.NaN, Infinity]) {
        expect(
          setCalibrationScale.bind(undefined, property, value),
        ).toThrowDeveloperError();
      }
    }
  });

  it("updates all height-fog controls as warm uniforms only", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const resources = effects._pipeline._resources;
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    const fetch = spyOn(Resource, "fetchArrayBuffer");
    const compile = spyOn(ShaderProgram, "fromCache");
    const entries = [
      ["heightFogDensity", "u_heightFogDensity", 0.00008],
      ["heightFogHeightFalloff", "u_heightFogHeightFalloff", 0.0001],
      ["heightFogBaseHeight", "u_heightFogBaseHeight", 500.0],
      ["heightFogStartDistance", "u_heightFogStartDistance", 1000.0],
      ["heightFogMaximumOpacity", "u_heightFogMaximumOpacity", 0.5],
      ["heightFogInscatteringScale", "u_heightFogInscatteringScale", 0.7],
      [
        "heightFogDirectionalInscatteringScale",
        "u_heightFogDirectionalInscatteringScale",
        0.4,
      ],
      [
        "heightFogDirectionalInscatteringExponent",
        "u_heightFogDirectionalInscatteringExponent",
        16.0,
      ],
    ];

    requestRender.calls.reset();
    effects.showHeightFog = true;
    for (const [property, uniform, value] of entries) {
      effects[property] = value;
      expect(effects._pipeline._uniformMap[uniform]()).toBe(value);
    }
    expect(effects._pipeline._uniformMap.u_showHeightFog()).toBe(true);
    expect(requestRender).toHaveBeenCalledTimes(9);
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
    expect(effects._pipeline._resources).toBe(resources);

    requestRender.calls.reset();
    effects.showHeightFog = true;
    for (const [property, , value] of entries) {
      effects[property] = value;
    }
    expect(requestRender).not.toHaveBeenCalled();

    effects.enabled = false;
    requestRender.calls.reset();
    effects.heightFogDensity = 0.00009;
    effects.showHeightFog = false;
    expect(requestRender).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
    expect(effects._pipeline._resources).toBe(resources);
  });

  it("updates all cloud controls warmly without resource regeneration", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const resources = effects._pipeline._resources;
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    const fetch = spyOn(Resource, "fetchArrayBuffer");
    const compile = spyOn(ShaderProgram, "fromCache");
    const updates = [
      ["cloudCoverage", 0.7],
      ["cloudDensity", 0.002],
      ["cloudBaseHeight", 2500.0],
      ["cloudThickness", 6000.0],
      ["cloudWindDirection", -0.25],
      ["cloudWindSpeed", 35.0],
      ["cloudTime", -100.0],
      ["cloudRadianceScale", 2.0],
    ];

    requestRender.calls.reset();
    effects.showClouds = true;
    effects.cloudQuality = "high";
    effects.cloudPreset = "mixed";
    for (const [property, value] of updates) {
      effects[property] = value;
      expect(effects[property]).toBe(value);
    }
    expect(effects._pipeline._uniformMap.u_cloudPreset()).toBe(3);
    expect(requestRender).toHaveBeenCalledTimes(11);
    expect(fetch).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();
    expect(effects._pipeline._resources).toBe(resources);

    requestRender.calls.reset();
    effects.showClouds = true;
    effects.cloudQuality = "high";
    effects.cloudPreset = "mixed";
    for (const [property, value] of updates) {
      effects[property] = value;
    }
    expect(requestRender).not.toHaveBeenCalled();
  });

  it("executes one lazy cloud MRT and resizes only for quality", async function () {
    const world = connectPlanar();
    function render() {
      // This fixture connects controllers directly rather than through the host.
      effects.update(scene, scene.frameState.time);
      scene.renderForSpecs();
    }
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = true;
    effects.cloudCoverage = 1.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -10000.0, 1000.0),
      orientation: {
        direction: new Cartesian3(0.0, 0.95, 0.3122499),
        up: new Cartesian3(0.0, -0.3122499, 0.95),
      },
    });
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.9),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);
    await publishPlanarResources();
    const resources = effects._pipeline._resources;
    installSolidCloudTestTextures();
    // Compare Sun states on the same integration ray and stochastic sample.
    effects._pipeline._uniformMap.u_cloudStbnSlice = () => 0.5 / 64;
    expect(resources.cloudFramebuffer).toBeUndefined();
    const cloudExecute = spyOn(
      resources.cloudCommand,
      "execute",
    ).and.callThrough();
    const aerialExecute = spyOn(
      resources.aerialCommand,
      "execute",
    ).and.callThrough();
    const resolveHistoryValidity = [];
    const originalResolveExecute = resources.cloudResolveCommand.execute;
    const resolveExecute = spyOn(
      resources.cloudResolveCommand,
      "execute",
    ).and.callFake(function () {
      resolveHistoryValidity.push(effects._pipeline._cloudPass._historyValid);
      return originalResolveExecute.apply(this, arguments);
    });

    render();
    const mediumFramebuffer = resources.cloudFramebuffer;
    expect(mediumFramebuffer).toBeDefined();
    expect(mediumFramebuffer.getColorTexture(0).width).toBe(
      Math.ceil(scene.context.drawingBufferWidth * 0.5),
    );
    expect(mediumFramebuffer.getColorTexture(0).pixelDatatype).toBe(
      PixelDatatype.HALF_FLOAT,
    );
    expect(mediumFramebuffer.getColorTexture(1)).toBeDefined();
    expect(cloudExecute).toHaveBeenCalledTimes(1);
    expect(resolveExecute).toHaveBeenCalledTimes(1);
    expect(resolveHistoryValidity).toEqual([false]);
    expect(aerialExecute).toHaveBeenCalledTimes(1);
    expect(resources.cloudHistoryFramebuffer0).toBeDefined();
    expect(resources.cloudHistoryFramebuffer1).toBeDefined();
    expect(effects._pipeline._cloudPass._historyValid).toBe(true);
    expect(resources.cloudCommand.shaderProgram).toBe(
      scene.frameState.useLogDepth
        ? resources.cloudLogDepthProgram
        : resources.cloudProgram,
    );
    function readCloudAttachment(texture) {
      const framebuffer = new Framebuffer({
        context: scene.context,
        colorTextures: [texture],
        destroyAttachments: false,
      });
      try {
        return Array.from(
          scene.context.readPixels({
            framebuffer,
            x: Math.floor(texture.width * 0.5),
            y: Math.floor(texture.height * 0.5),
            width: 1,
            height: 1,
          }),
          decodeFloat16,
        );
      } finally {
        framebuffer.destroy();
      }
    }
    const cloudColor = readCloudAttachment(
      mediumFramebuffer.getColorTexture(0),
    );
    const cloudDistances = readCloudAttachment(
      mediumFramebuffer.getColorTexture(1),
    );
    expectFiniteHdrStorage(cloudColor);
    expect(cloudColor[3]).toBeGreaterThanOrEqual(0.0);
    expect(cloudColor[3]).toBeLessThan(1.0);
    // Validity occupies the upper half; P10 also packs shadow length.
    expect(cloudDistances[3]).toBeGreaterThanOrEqual(0.5);
    expect(cloudDistances[3]).toBeGreaterThanOrEqual(0.0);
    expect(cloudDistances[3]).toBeLessThanOrEqual(1.0);

    render();
    expect(resolveHistoryValidity.at(-1)).toBe(true);

    // The constant daytime LUT includes direct solar irradiance. Supply the
    // corresponding night LUT instead of reinterpreting daytime energy as sky.
    copyConstantHalfTexture(resources.irradianceTexture, [0, 0, 0, 1]);
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(-0.4, -0.2, -0.9),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);
    render();
    expect(resolveHistoryValidity.at(-1)).toBe(false);
    const nightCloudColor = readCloudAttachment(
      mediumFramebuffer.getColorTexture(0),
    );
    expectFiniteHdrStorage(nightCloudColor);
    expect(nightCloudColor[3]).toBeLessThan(1.0);
    expect(rgbEnergy(nightCloudColor)).toBeLessThan(rgbEnergy(cloudColor));
    installControlledAtmosphereTextures("planar");
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.9),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);

    const initialUseLogDepth = scene.logarithmicDepthBuffer;
    scene.logarithmicDepthBuffer = !initialUseLogDepth;
    scene.updateFrameState();
    await pollToPromise(
      function () {
        effects.update(scene, scene.frameState.time);
        return effects.ready;
      },
      { timeout: 60000 },
    );
    render();
    expect(resolveHistoryValidity.at(-1)).toBe(false);
    expect(resources.cloudCommand.shaderProgram).toBe(
      scene.frameState.useLogDepth
        ? resources.cloudLogDepthProgram
        : resources.cloudProgram,
    );
    expect(resources.cloudFramebuffer).toBe(mediumFramebuffer);
    expect(resources.cloudResolveCommand.shaderProgram).toBe(
      scene.frameState.useLogDepth
        ? resources.cloudResolveLogDepthProgram
        : resources.cloudResolveProgram,
    );
    scene.logarithmicDepthBuffer = initialUseLogDepth;

    const destroyMedium = spyOn(mediumFramebuffer, "destroy").and.callThrough();
    effects.cloudQuality = "low";
    scene.canvas.width = 4;
    scene.canvas.height = 4;
    render();
    expect(resolveHistoryValidity.at(-1)).toBe(false);
    expect(effects._pipeline._cloudPass._historyValid).toBe(true);
    const lowFramebuffer = resources.cloudFramebuffer;
    expect(lowFramebuffer).not.toBe(mediumFramebuffer);
    expect(lowFramebuffer.getColorTexture(0).width).toBe(
      Math.ceil(scene.context.drawingBufferWidth * 0.375),
    );
    expect(effects._pipeline._uniformMap.u_cloudPrimarySteps()).toBe(32);
    expect(effects._pipeline._uniformMap.u_cloudSunSteps()).toBe(2);
    expect(effects._pipeline._uniformMap.u_cloudUseDetail()).toBe(false);
    expect(destroyMedium).toHaveBeenCalledTimes(1);
    const destroyLow = spyOn(lowFramebuffer, "destroy").and.callThrough();
    effects.cloudQuality = "high";
    render();
    expect(resources.cloudFramebuffer).not.toBe(lowFramebuffer);
    expect(resources.cloudFramebuffer.getColorTexture(0).width).toBe(
      Math.ceil(scene.context.drawingBufferWidth * 0.75),
    );
    expect(effects._pipeline._uniformMap.u_cloudPrimarySteps()).toBe(64);
    expect(effects._pipeline._uniformMap.u_cloudSunSteps()).toBe(4);
    expect(effects._pipeline._uniformMap.u_cloudUseDetail()).toBe(true);
    expect(destroyLow).toHaveBeenCalledTimes(1);
    expect(cloudExecute).toHaveBeenCalledTimes(6);
    expect(resolveExecute).toHaveBeenCalledTimes(6);
    expect(aerialExecute).toHaveBeenCalledTimes(6);
    expect(world.isDestroyed()).toBe(false);

    disconnectControlledCloudMode();
    await connectControlledCloudMode("globe", function () {
      effects.cloudQuality = "medium";
    });
    scene.canvas.width = 9;
    scene.canvas.height = 5;
    const globeRenderer = effects._pipeline;
    const globeResources = globeRenderer._resources;
    const globeCloud = spyOn(
      globeResources.cloudCommand,
      "execute",
    ).and.callThrough();
    const globeResolve = spyOn(
      globeResources.cloudResolveCommand,
      "execute",
    ).and.callThrough();
    render();
    const medium = globeResources.cloudFramebuffer;
    const histories = [
      globeResources.cloudHistoryFramebuffer0,
      globeResources.cloudHistoryFramebuffer1,
    ];
    expect([
      medium.getColorTexture(0).width,
      medium.getColorTexture(0).height,
    ]).toEqual([5, 3]);
    expect(globeRenderer._uniformMap.u_cloudTracePhased()).toBe(true);
    for (const history of histories) {
      expect([
        history.getColorTexture(0).width,
        history.getColorTexture(0).height,
      ]).toEqual([9, 5]);
      expect(history.getColorTexture(1)).toBeDefined();
    }
    render();
    expect(globeResources.cloudFramebuffer).toBe(medium);
    effects.cloudQuality = "high";
    render();
    expect(globeRenderer._uniformMap.u_cloudTracePhased()).toBe(false);
    expect([
      globeResources.cloudFramebuffer.getColorTexture(0).width,
      globeResources.cloudFramebuffer.getColorTexture(0).height,
    ]).toEqual([9, 5]);
    expect(globeResources.cloudHistoryFramebuffer0).toBe(histories[0]);
    expect(globeResources.cloudHistoryFramebuffer1).toBe(histories[1]);
    expect(globeCloud).toHaveBeenCalledTimes(3);
    expect(globeResolve).toHaveBeenCalledTimes(3);
    expect(globeRenderer._cloudPass._historyDiagnostics.historyValid).toBe(
      false,
    );
    disconnectControlledCloudMode();
  }, 120000);

  it("renders Planar P1 clouds above 100 km without a camera-distance density fade", async function () {
    await connectControlledCloudMode("planar");
    try {
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        return;
      }
      scene.canvas.width = 9;
      scene.canvas.height = 5;
      installSolidCloudTestTextures();
      for (const orthographic of [false, true]) {
        const sample = renderControlledCloudSample(
          "planar",
          { x: 20000000.0, y: -17000000.0 },
          orthographic,
          !orthographic,
          new Cartesian3(0.0, 0.0, -1.0),
          1000000.0,
          120000.0,
        );
        expect(sample.color[3]).toBeLessThan(0.99);
        expect(sample.distances[3]).toBe(1.0);
        expect(sample.distances[0] * 1000000.0).toBeGreaterThan(110000.0);
        expect(sample.distances[0] * 1000000.0).toBeLessThan(125000.0);
        expectFiniteHdrStorage(sample.color);
      }
    } finally {
      disconnectControlledCloudMode();
    }
  });

  it("reprojects Planar P1 cloud history with metric camera and wind motion and rejects foreground history", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const context = scene.context;
    const width = 9;
    const height = 5;
    const textures = [];
    scene.canvas.width = width;
    scene.canvas.height = height;
    scene.camera.switchToOrthographicFrustum();
    scene.camera.frustum.width = 900.0;
    scene.camera.frustum.aspectRatio = width / height;
    scene.camera.frustum.near = 100.0;
    scene.camera.frustum.far = 20000.0;
    scene.renderForSpecs();
    context.uniformState.updateCamera(scene.camera);
    context.uniformState.updateFrustum(scene.camera.frustum);
    const frustum = new Cartesian4(-450.0, 450.0, -250.0, 250.0);
    function texture(get, datatype = PixelDatatype.HALF_FLOAT) {
      const values = Array.from({ length: width * height }, (_, i) =>
        get(i % width, Math.floor(i / width)),
      ).flat();
      const result = new Texture({
        context,
        width,
        height,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: datatype,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: {
          arrayBufferView:
            datatype === PixelDatatype.FLOAT
              ? new Float32Array(values)
              : new Uint16Array(values.map(encodeFloat16)),
        },
      });
      textures.push(result);
      return result;
    }
    let depth = texture(() => [1, 0, 0, 0], PixelDatatype.FLOAT);
    let lowColor = texture((x) => [0.2 + x * 0.02, 0.1, 0.05, 0.6]);
    let lowDistance = texture(() => [0.005, 0.004, 1, 1]);
    let historyColor = lowColor;
    let historyDistance = lowDistance;
    let historyValid = false;
    let cameraDelta = new Cartesian3();
    let windDelta = new Cartesian2();
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_cloudTracePhased: () => false,
      u_depthTexture: () => depth,
      u_perspective: () => false,
      u_frustum: () => frustum,
      u_cameraPosition: () => new Cartesian3(1.0e12, -1.0e12, 12000),
      u_cameraDirection: () => new Cartesian3(0, 0, -1),
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Y,
      u_east: () => Cartesian3.UNIT_X,
      u_north: () => Cartesian3.UNIT_Y,
      u_cloudOffset: () => windDelta,
      u_cloudCameraDelta: () => cameraDelta,
      u_cloudLowColorTexture: () => lowColor,
      u_cloudLowDistanceTexture: () => lowDistance,
      u_cloudHistoryColorTexture: () => historyColor,
      u_cloudHistoryDistanceTexture: () => historyDistance,
      u_cloudHistoryValid: () => historyValid,
      u_cloudHistoryWeight: () => (historyValid ? 0.82 : 0.0),
      u_cloudHistoryReprojection: () => true,
      u_cloudPreviousPerspective: () => false,
      u_cloudPreviousFrustum: () => frustum,
      u_cloudPreviousCameraPosition: () =>
        new Cartesian3(1.0e12, -1.0e12, 12000),
      u_cloudPreviousCameraDirection: () => new Cartesian3(0, 0, -1),
      u_cloudPreviousCameraRight: () => Cartesian3.UNIT_X,
      u_cloudPreviousCameraUp: () => Cartesian3.UNIT_Y,
      u_cloudPreviousEast: () => Cartesian3.UNIT_X,
      u_cloudPreviousNorth: () => Cartesian3.UNIT_Y,
      u_cloudPreviousCloudOffset: () => Cartesian2.ZERO,
    };
    function draw() {
      const outputColor = texture(() => [0, 0, 0, 0]);
      const outputDistance = texture(() => [0, 0, 0, 0]);
      const framebuffer = new Framebuffer({
        context,
        colorTextures: [outputColor, outputDistance],
        destroyAttachments: false,
      });
      const program = createEnvironmentEffectsProgramForSpecs(
        context,
        cloudResolveFragmentSource,
        false,
      );
      const command = context.createViewportQuadCommand(
        program._fragmentShaderSource,
        { framebuffer, uniformMap: uniforms },
      );
      const passState = new PassState(context);
      passState.viewport = new BoundingRectangle(0, 0, width, height);
      try {
        command.execute(context, passState);
        return {
          color: readHalfTexturePixels(outputColor),
          distance: readHalfTexturePixels(outputDistance),
        };
      } finally {
        command.shaderProgram.destroy();
        program.destroy();
        framebuffer.destroy();
      }
    }
    try {
      const spatial = draw();
      historyValid = true;
      const samePosition = draw();
      cameraDelta = new Cartesian3(100, 0, 0);
      const cameraMoved = draw();
      expect(cameraMoved.color[22][0]).toBeGreaterThan(
        samePosition.color[22][0] + 0.003,
      );
      cameraDelta = new Cartesian3();
      windDelta = new Cartesian2(100, 0);
      expect(draw().color[22]).toEqual(cameraMoved.color[22]);
      historyDistance = texture(() => [0.005, 0.004, 0.004, 1]);
      expect(draw().color[22]).toEqual(spatial.color[22]);
      historyDistance = lowDistance;
      historyColor = texture(() => [8, 8, 8, 0.6]);
      const clipped = draw().color[22];
      expect(clipped[0]).toBeLessThanOrEqual(0.321);
      expect(clipped[1]).toEqualEpsilon(0.1, 0.001);
      expect(clipped[2]).toEqualEpsilon(0.05, 0.001);

      // A receiver in front of the cloud rejects both spatial cloud samples
      // and stale history. Native linear depth encodes a 1 km receiver.
      depth = texture(
        () => [(1000 - 100) / (20000 - 100), 0, 0, 0],
        PixelDatatype.FLOAT,
      );
      lowDistance = texture(() => [0.005, 0.004, 0.001, 1]);
      expect(draw().color[22]).toEqual([0, 0, 0, 1]);
      depth = texture(() => [1, 0, 0, 0], PixelDatatype.FLOAT);
      lowColor = texture(() => [0, 0, 0, 1]);
      lowDistance = texture(() => [0, 0, 1, 0]);
      expect(draw().color[22]).toEqualEpsilon([0, 0, 0, 1], 0.0005);
    } finally {
      textures.forEach((t) => t.destroy());
      disconnectControlledCloudMode();
    }
  });

  ["globe", "planar"].forEach(function (mode) {
    it(`retains accelerated cloud and shadow history by advection (${mode})`, async function () {
      const buffers = Object.values(createLutBuffers());
      let assetIndex = 0;
      spyOn(Resource, "fetchArrayBuffer").and.callFake(() =>
        Promise.resolve(buffers[assetIndex++]),
      );
      await connectControlledCloudMode(mode);
      scene.canvas.width = 96;
      scene.canvas.height = 64;
      scene.msaaSamples = 1;
      scene.postProcessStages.fxaa.enabled = false;
      effects.cloudQuality = "medium";
      effects.cloudWindSpeed = 20;
      effects.showAtmosphere = true;
      effects.showBloom = false;
      effects.showLensFlare = false;
      effects.showCloudShadows = true;
      effects.showCrepuscularRays = false;
      scene.camera.setView({
        destination:
          mode === "globe"
            ? Cartesian3.fromDegrees(118, 32, 2000)
            : new Cartesian3(0, 0, 2000),
        orientation: { heading: 0, pitch: -0.1, roll: 0 },
      });
      const time = JulianDate.fromIso8601("2026-06-21T02:30:00Z");
      const renderer = effects._pipeline;
      const resources = renderer._resources;
      function render(cloudTime) {
        effects.cloudTime = cloudTime;
        effects.update(scene, time);
        scene.renderForSpecs(time);
      }
      render(0);
      const shadow = renderer._cloudShadowPass._atlas;
      const cloudHistory = resources.cloudHistoryFramebuffer0;
      const cloudTexture = cloudHistory.getColorTexture(0);
      const shadowHistory = shadow.historyFramebuffer0;
      const shadowTexture = shadowHistory.getColorTexture(0);
      let shadowHistoryUsed;
      const resolve = shadow.resolveCommand.execute;
      spyOn(shadow.resolveCommand, "execute").and.callFake(function () {
        shadowHistoryUsed = shadow.historyValid;
        return resolve.apply(this, arguments);
      });
      function expectHistory(cloudTime, valid) {
        shadowHistoryUsed = undefined;
        render(cloudTime);
        expect(renderer._cloudPass._historyDiagnostics.historyValid)
          .withContext(`cloud history at ${cloudTime} s`)
          .toBe(valid);
        expect(shadowHistoryUsed)
          .withContext(`shadow history at ${cloudTime} s`)
          .toBe(valid);
        if (!valid) {
          expect(renderer._cloudPass._historyDiagnostics.resetReason).toBe(
            "cloud-advection",
          );
        }
        expect(resources.cloudHistoryFramebuffer0).toBe(cloudHistory);
        expect(shadow.historyFramebuffer0).toBe(shadowHistory);
      }

      // At 60x and 30 fps, each rendered frame advances two simulation seconds.
      expectHistory(2, true);
      expectHistory(4, true);
      expectHistory(2, true);
      // Reject a 40 km seek and an entire 200 km period even at matching offsets.
      expectHistory(2002, false);
      expectHistory(12002, false);
      expectHistory(9999.5, false);
      // A short step across the published offset's wrap is still discontinuous.
      expectHistory(10000.5, false);
      expectHistory(10002.5, true);
      expectHistory(10000.5, true);
      expectHistory(9999.5, false);
      effects.cloudWindSpeed = 0;
      render(0);
      // With fixed lighting and no wind, time alone does not change this field.
      expectHistory(1000000, true);
      effects.disconnectedCallback(effects._element);
      expect(cloudTexture.isDestroyed()).toBe(true);
      expect(shadowTexture.isDestroyed()).toBe(true);
    });
  });

  it("keeps twilight cloud history while rain advances the scene clock", async function () {
    const buffers = Object.values(createLutBuffers());
    let assetIndex = 0;
    spyOn(Resource, "fetchArrayBuffer").and.callFake(() =>
      Promise.resolve(buffers[assetIndex++]),
    );
    await connectControlledCloudMode("globe", () => {
      effects.showStars = false;
      scene.camera.setView({
        destination: Cartesian3.fromDegrees(118.78211, 32.02791, 25),
        orientation: {
          heading: 5.641990059823285,
          pitch: 0.020247288285332843,
          roll: 0.0,
        },
      });
    });
    scene.primitives.add(
      new SceneGISWeather({ mode: "globe", type: "rain", quality: "low" }),
    );
    const start = JulianDate.fromIso8601("2026-11-26T09:43:35.082Z");
    const time = new JulianDate();
    const pipeline = effects._pipeline;
    function render(seconds) {
      JulianDate.addSeconds(start, seconds, time);
      effects.update(scene, time);
      scene.renderForSpecs(time);
    }

    render(0);
    const energy = pipeline._primaryLightScale.x;
    const history = pipeline._resources.cloudHistoryFramebuffer0;
    const diagnostics = pipeline._cloudPass._historyDiagnostics;
    render(1.0 / 60.0);
    expect(pipeline._primaryLightScale.x).not.toBe(energy);
    expect(diagnostics.historyValid).toBe(true);
    expect(diagnostics.mode).toBe("continuous-same-uv");
    expect(diagnostics.weight).toBe(0.82);
    expect(pipeline._cloudPass._historyReprojection).toBe(false);

    render(20);
    expect(diagnostics.historyValid).toBe(false);
    expect(diagnostics.resetReason).toBe("primary-light-energy");
    render(20 + 1.0 / 60.0);
    expect(diagnostics.historyValid).toBe(true);

    const light = new DirectionalLight({
      direction: Cartesian3.negate(
        pipeline._primaryLightDirection,
        new Cartesian3(),
      ),
    });
    scene.light = light;
    render(20);
    render(20);
    expect(diagnostics.historyValid).toBe(true);
    light.intensity += 0.00001;
    render(20);
    expect(diagnostics.historyValid).toBe(false);
    expect(diagnostics.resetReason).toBe("primary-light-energy");
    expect(pipeline._resources.cloudHistoryFramebuffer0).toBe(history);
  });

  it("invalidates cloud history for every warm discontinuity", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = true;
    effects.cloudCoverage = 1.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -10000.0, 1000.0),
      orientation: {
        direction: new Cartesian3(0.0, 0.95, 0.3122499),
        up: new Cartesian3(0.0, -0.3122499, 0.95),
      },
    });
    await publishPlanarResources(true);
    const observed = [];
    const weights = [];
    const command = effects._pipeline._resources.cloudResolveCommand;
    const execute = command.execute;
    spyOn(command, "execute").and.callFake(function () {
      observed.push(effects._pipeline._cloudPass._historyValid);
      weights.push(effects._pipeline._cloudPass._historyWeight);
      return execute.apply(this, arguments);
    });

    scene.renderForSpecs();
    const firstPhase = effects._pipeline._uniformMap.u_cloudStbnSlice();
    const firstHistoryIndex = effects._pipeline._cloudPass._historyReadIndex;
    const firstHistory = effects._pipeline._resources.cloudHistoryFramebuffer0;
    scene.renderForSpecs();
    expect(effects._pipeline._uniformMap.u_cloudStbnSlice()).not.toBe(
      firstPhase,
    );
    expect(effects._pipeline._cloudPass._historyReadIndex).not.toBe(
      firstHistoryIndex,
    );
    expect(effects._pipeline._resources.cloudHistoryFramebuffer0).toBe(
      firstHistory,
    );
    expect(effects._pipeline._uniformMap.u_cloudHistoryValid()).toBe(true);
    expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
      "exact-stationary-temporal",
    );
    effects.cloudTime = 0.5;
    scene.renderForSpecs();
    effects.cloudTime = 2000.0;
    scene.renderForSpecs();
    effects.cloudPreset = "stratus";
    scene.renderForSpecs();
    scene.logarithmicDepthBuffer = !scene.logarithmicDepthBuffer;
    scene.renderForSpecs();
    scene.camera.moveRight(1.0);
    scene.renderForSpecs();
    expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
      "continuous-reprojected",
    );
    effects.cloudRadianceScale = 2.0;
    scene.renderForSpecs();
    scene.camera.frustum.fov *= 0.95;
    scene.renderForSpecs();
    effects.showClouds = false;
    expect(effects._pipeline._cloudPass._historyValid).toBe(false);
    expect(effects._pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
      "show-clouds",
    );
    effects.showClouds = true;
    scene.renderForSpecs();
    effects.enabled = false;
    expect(effects._pipeline._cloudPass._historyValid).toBe(false);
    expect(effects._pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
      "disable",
    );

    expect(observed).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
      true,
      false,
      true,
      false,
    ]);
    expect(weights).toEqual([
      0.0, 0.9, 0.82, 0.0, 0.0, 0.0, 0.82, 0.0, 0.82, 0.0,
    ]);
  });

  async function checkPhasedCloudReconstruction(mode) {
    await connectControlledCloudMode(mode, function () {
      effects.cloudQuality = "medium";
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const context = scene.context;
    const width = 9;
    const height = 5;
    const textures = [];
    scene.canvas.width = width;
    scene.canvas.height = height;
    scene.renderForSpecs();
    scene.camera.frustum.near = 100.0;
    scene.camera.frustum.far = 20000.0;
    scene.camera.frustum.aspectRatio = width / height;
    scene.camera.frustum.fov = 0.4;
    context.uniformState.updateCamera(scene.camera);
    context.uniformState.updateFrustum(scene.camera.frustum);
    const offCenter = scene.camera.frustum._offCenterFrustum;
    const frustum = new Cartesian4(
      offCenter.left / 100,
      offCenter.right / 100,
      offCenter.bottom / 100,
      offCenter.top / 100,
    );
    const offsets = [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ];
    const camera = new Cartesian3();
    const direction = new Cartesian3(0, 0, -1);
    const right = new Cartesian3(1, 0, 0);
    const up = new Cartesian3(0, 1, 0);
    let phase = 0;
    let perspective = true;
    let historyValid = false;
    let reproject = false;
    let previousCamera = Cartesian3.clone(camera);
    let previousDirection = Cartesian3.clone(direction);
    let previousRight = Cartesian3.clone(right);
    let cloudOffset = new Cartesian2();
    let previousOffset = new Cartesian2();
    function texture(w, h, values, datatype = PixelDatatype.HALF_FLOAT) {
      const data =
        datatype === PixelDatatype.FLOAT
          ? new Float32Array(values.flat())
          : new Uint16Array(values.flat().map(encodeFloat16));
      const result = new Texture({
        context,
        width: w,
        height: h,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: datatype,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: { arrayBufferView: data },
      });
      textures.push(result);
      return result;
    }
    function image(w, h, get) {
      return Array.from({ length: w * h }, (_, i) =>
        get(i % w, Math.floor(i / w)),
      );
    }
    const clear = texture(
      width,
      height,
      image(width, height, () => [1, 0, 0, 0]),
      PixelDatatype.FLOAT,
    );
    let depth = clear;
    let lowColor;
    let lowDistance;
    let historyColor = clear;
    let historyDistance = clear;
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_cloudTracePhased: () => true,
      u_cloudStbnSlice: () => (phase + 0.5) / 64,
      u_cloudBufferDimensions: () => new Cartesian2(5, 3),
      // These synthetic inputs encode raw frustum depth, including LOG_DEPTH variants.
      u_linearSceneDepth: () => false,
      u_depthTexture: () => depth,
      u_hasCurrentGlobeDepth: () => true,
      u_perspective: () => perspective,
      u_frustum: () => frustum,
      u_cameraPosition: () => camera,
      u_cameraDirection: () => direction,
      u_cameraRight: () => right,
      u_cameraUp: () => up,
      u_east: () => Cartesian3.UNIT_X,
      u_north: () => Cartesian3.UNIT_Y,
      u_vertical: () => Cartesian3.UNIT_Z,
      u_cloudOffset: () => cloudOffset,
      u_cloudLowColorTexture: () => lowColor,
      u_cloudLowDistanceTexture: () => lowDistance,
      u_cloudHistoryColorTexture: () => historyColor,
      u_cloudHistoryDistanceTexture: () => historyDistance,
      u_cloudHistoryValid: () => historyValid,
      u_cloudHistoryWeight: () => (historyValid ? (reproject ? 0.82 : 0.9) : 0),
      u_cloudHistoryReprojection: () => reproject,
      u_cloudPreviousPerspective: () => perspective,
      u_cloudPreviousFrustum: () => frustum,
      u_cloudCameraDelta: () =>
        Cartesian3.subtract(camera, previousCamera, new Cartesian3()),
      u_cloudPreviousCameraPosition: () => previousCamera,
      u_cloudPreviousCameraDirection: () => previousDirection,
      u_cloudPreviousCameraRight: () => previousRight,
      u_cloudPreviousCameraUp: () => up,
      u_cloudPreviousEast: () => Cartesian3.UNIT_X,
      u_cloudPreviousNorth: () => Cartesian3.UNIT_Y,
      u_cloudPreviousCloudOffset: () => previousOffset,
    };
    function draw(
      source,
      w = width,
      h = height,
      defines = [],
      library = cloudSource,
    ) {
      const outputColor = texture(
        w,
        h,
        image(w, h, () => [0, 0, 0, 0]),
      );
      const outputDistance = texture(
        w,
        h,
        image(w, h, () => [0, 0, 0, 0]),
      );
      const framebuffer = new Framebuffer({
        context,
        colorTextures: [outputColor, outputDistance],
        destroyAttachments: false,
      });
      const program = createEnvironmentEffectsProgramForSpecs(
        context,
        source,
        mode === "globe",
        defines,
        library,
      );
      // Reuse the live environment quad and bind this probe's actual program.
      // Compiling the same fragment again with a second vertex shader doubles
      // the cost of the controlled shader variants on a cold driver.
      const command = DrawCommand.shallowClone(
        effects._pipeline._resources.cloudResolveCommand,
      );
      command.shaderProgram = program;
      command.framebuffer = framebuffer;
      command.uniformMap = uniforms;
      const passState = new PassState(context);
      passState.viewport = new BoundingRectangle(0, 0, w, h);
      try {
        command.execute(context, passState);
        return {
          color: readHalfTexturePixels(outputColor),
          distance: readHalfTexturePixels(outputDistance),
          colorTexture: outputColor,
          distanceTexture: outputDistance,
        };
      } finally {
        program.destroy();
        framebuffer.destroy();
      }
    }
    function ray(x, y, origin = camera, forward = direction, across = right) {
      const px = frustum.x + ((frustum.y - frustum.x) * (x + 0.5)) / width;
      const py = frustum.z + ((frustum.w - frustum.z) * (y + 0.5)) / height;
      const vector = Cartesian3.add(
        Cartesian3.multiplyByScalar(across, px, new Cartesian3()),
        Cartesian3.multiplyByScalar(up, py, new Cartesian3()),
        new Cartesian3(),
      );
      return {
        origin: perspective
          ? Cartesian3.clone(origin)
          : Cartesian3.add(origin, vector, new Cartesian3()),
        direction: perspective
          ? Cartesian3.normalize(
              Cartesian3.add(forward, vector, vector),
              vector,
            )
          : Cartesian3.clone(forward),
      };
    }
    function planeDistances(
      x,
      y,
      origin = camera,
      forward = direction,
      across = right,
    ) {
      const r = ray(x, y, origin, forward, across);
      return [
        (-1000 - r.origin.z) / r.direction.z / 1000000,
        (-800 - r.origin.z) / r.direction.z / 1000000,
        1,
        1,
      ];
    }
    function fillLow(
      getDistance = planeDistances,
      getColor = (x) => [0.15 + x * 0.02, 0.2, 0.3, 0.75],
    ) {
      const sample = (get) =>
        image(5, 3, (x, y) =>
          get(
            Math.min(x * 2 + offsets[phase][0], width - 1),
            Math.min(y * 2 + offsets[phase][1], height - 1),
          ),
        );
      lowColor = texture(5, 3, sample(getColor));
      lowDistance = texture(5, 3, sample(getDistance));
    }
    function spatialCenter() {
      historyValid = false;
      const center = draw(cloudResolveFragmentSource).color[22];
      historyValid = true;
      return center;
    }
    function closeHalf(actual, expected) {
      const rounded = decodeFloat16(encodeFloat16(expected));
      const ulp =
        2 **
        Math.max(
          -24,
          Math.floor(Math.log2(Math.max(Math.abs(expected), 2 ** -14))) - 10,
        );
      expect(actual).toEqualEpsilon(rounded, ulp);
    }
    // ADR-0048 keeps the planar tent. On the globe a direct center sample
    // supplies 75% of the current estimate. Interpolated phases refresh 1/4.
    const globe = mode === "globe";
    const sigmaScale = globe ? 1.75 : 1;
    function stationaryEstimate(spatial, direct, previous) {
      const current =
        globe && phase === 0 ? spatial * 0.25 + direct * 0.75 : spatial;
      const refresh = globe && phase !== 0 ? 0.025 : 0.1;
      return current * refresh + previous * (1 - refresh);
    }
    const producerPrefix = cloudFragmentSource.slice(
      0,
      cloudFragmentSource.indexOf("    float cloudBase ="),
    );
    const probeSource = `${producerPrefix}
      out_FragData_0 = vec4(cloudCoordinates, distanceToGeometry / SCENEGIS_CLOUD_DISTANCE_ENCODING, rawDepth);
      out_FragData_1 = vec4(worldRayDirection, 1.0);
    }`;
    const wrongGrid = cloudSource.replace(
      "2 * lowPixel + sceneGISCloudTracePhase(stbnSlice)",
      "2 * lowPixel",
    );
    expect(wrongGrid).not.toBe(cloudSource);
    try {
      const rawFor = (x, y) =>
        (20000 / 19900) * (1 - 100 / (4000 + x * 100 + y * 200));
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => [rawFor(x, y), 0, 0, 0]),
        PixelDatatype.FLOAT,
      );
      for (phase = 0; phase < 4; phase++) {
        // Yield between synchronous GPU batches so Karma can service its
        // heartbeat. This does not render or settle an additional frame.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const traced = draw(probeSource, 5, 3);
        for (let y = 0; y < 3; y++) {
          for (let x = 0; x < 5; x++) {
            const px = Math.min(x * 2 + offsets[phase][0], width - 1);
            const py = Math.min(y * 2 + offsets[phase][1], height - 1);
            const i = y * 5 + x;
            const r = ray(px, py);
            closeHalf(traced.color[i][0], (px + 0.5) / width);
            closeHalf(traced.color[i][1], (py + 0.5) / height);
            closeHalf(
              traced.color[i][2],
              (4000 + px * 100 + py * 200) / -r.direction.z / 1000000,
            );
            closeHalf(traced.color[i][3], rawFor(px, py));
            closeHalf(traced.distance[i][0], r.direction.x);
          }
        }
        if (phase === 1) {
          expect(draw(probeSource, 5, 3, [], wrongGrid).color).not.toEqual(
            traced.color,
          );
        }
        depth = clear;
        fillLow(planeDistances, () => [0.25, 0.25, 0.25, 0.75]);
        const first = draw(cloudResolveFragmentSource);
        for (let i = 0; i < width * height; i++) {
          first.color[i].forEach((value, channel) =>
            closeHalf(value, channel === 3 ? 0.75 : 0.25),
          );
          expect(first.distance[i][3]).toBe(1);
          expect(first.distance[i][2]).toBe(1);
          expect(first.distance[i][0]).toBeGreaterThan(first.distance[i][1]);
        }
        depth = texture(
          width,
          height,
          image(width, height, (x, y) => [rawFor(x, y), 0, 0, 0]),
          PixelDatatype.FLOAT,
        );
      }

      // Production invalid-cloud publication retains the sampled scene endpoint.
      phase = 1;
      const savedDensity = uniforms.u_cloudDensity;
      uniforms.u_cloudDensity = () => 0;
      const invalidProducer = draw(cloudFragmentSource, 5, 3);
      const producerProbe = draw(probeSource, 5, 3);
      invalidProducer.distance.forEach((value, i) => {
        expect(value[2]).toBe(producerProbe.color[i][2]);
        expect(value[3]).toBeLessThanOrEqual(0.5);
      });
      uniforms.u_cloudDensity = savedDensity;

      // A small native near plane must not lose a distant sloped receiver
      // through a log-to-window-depth round trip before inverse projection.
      scene.camera.frustum.near = 0.1;
      scene.camera.frustum.far = 708391.926050005;
      context.uniformState.updateCamera(scene.camera);
      context.uniformState.updateFrustum(scene.camera.frustum);
      const logNear = scene.camera.frustum.near;
      const logFar = scene.camera.frustum.far;
      const logPlanes = scene.camera.frustum._offCenterFrustum;
      Cartesian4.fromElements(
        logPlanes.left / logNear,
        logPlanes.right / logNear,
        logPlanes.bottom / logNear,
        logPlanes.top / logNear,
        frustum,
      );
      const receiverDistance = (x, y) => {
        const r = ray(x, y);
        return -24000 / (r.direction.z + 2 * r.direction.y);
      };
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => [
          Math.log2(
            receiverDistance(x, y) * -ray(x, y).direction.z - logNear + 1,
          ) / Math.log2(logFar - logNear + 1),
          0,
          0,
          0,
        ]),
        PixelDatatype.FLOAT,
      );
      const logDefines = ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"];
      const controlledProducer = `${producerPrefix}
        out_FragData_0 = vec4(0.25, 0.25, 0.25, 0.75);
        out_FragData_1 = vec4(
          vec2(-1000.0, -800.0) / worldRayDirection.z / SCENEGIS_CLOUD_DISTANCE_ENCODING,
          distanceToGeometry / SCENEGIS_CLOUD_DISTANCE_ENCODING, 1.0);
      }`;
      const oldProducerDepth = controlledProducer.replaceAll(
        "sceneGISScreenToEyeCoordinates(depthCoordinates, rawDepth)",
        "czm_screenToEyeCoordinates(vec4(depthCoordinates, czm_reverseLogDepth(rawDepth), 1.0))",
      );
      const oldResolveDepth = cloudResolveFragmentSource.replaceAll(
        /sceneGISWindowToEyeCoordinates\(\s*depthPixel,\s*rawDepth\)/g,
        "czm_windowToEyeCoordinates(vec4(depthPixel, czm_reverseLogDepth(rawDepth), 1.0))",
      );
      expect(oldProducerDepth).not.toBe(controlledProducer);
      expect(oldResolveDepth).not.toBe(cloudResolveFragmentSource);
      let oldDepthMismatch = false;
      for (phase = 0; phase < 4; phase++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const produced = draw(controlledProducer, 5, 3, logDefines);
        lowColor = produced.colorTexture;
        lowDistance = produced.distanceTexture;
        const reconstructed = draw(
          cloudResolveFragmentSource,
          width,
          height,
          logDefines,
        );
        const oldProduced = draw(oldProducerDepth, 5, 3, logDefines);
        lowColor = oldProduced.colorTexture;
        lowDistance = oldProduced.distanceTexture;
        const oldReconstructed = draw(
          oldResolveDepth,
          width,
          height,
          logDefines,
        );
        for (let y = 0; y < 3; y++) {
          for (let x = 0; x < 5; x++) {
            const px = Math.min(x * 2 + offsets[phase][0], width - 1);
            const py = Math.min(y * 2 + offsets[phase][1], height - 1);
            const encoded = receiverDistance(px, py) / 1000000;
            closeHalf(produced.distance[y * 5 + x][2], encoded);
            const ulp = 2 ** (Math.floor(Math.log2(encoded)) - 10);
            oldDepthMismatch ||=
              Math.abs(
                oldProduced.distance[y * 5 + x][2] -
                  decodeFloat16(encodeFloat16(encoded)),
              ) > ulp;
          }
        }
        for (let i = 0; i < width * height; i++) {
          closeHalf(
            reconstructed.distance[i][2],
            receiverDistance(i % width, Math.floor(i / width)) / 1000000,
          );
          reconstructed.color[i].forEach((value, channel) =>
            closeHalf(value, channel === 3 ? 0.75 : 0.25),
          );
          expect(reconstructed.distance[i][3]).toBe(1);
          expect(reconstructed.distance[i][0]).toBeGreaterThan(
            reconstructed.distance[i][1],
          );
        }
        expect(oldReconstructed.distance).not.toEqual(reconstructed.distance);
      }
      expect(oldDepthMismatch).toBe(true);

      perspective = false;
      scene.camera.switchToOrthographicFrustum();
      scene.camera.frustum.width = 1800;
      scene.camera.frustum.aspectRatio = width / height;
      scene.camera.frustum.near = 100;
      scene.camera.frustum.far = 20000;
      context.uniformState.updateCamera(scene.camera);
      context.uniformState.updateFrustum(scene.camera.frustum);
      const ortho = scene.camera.frustum._offCenterFrustum;
      Cartesian4.fromElements(
        ortho.left,
        ortho.right,
        ortho.bottom,
        ortho.top,
        frustum,
      );
      depth = texture(
        width,
        height,
        image(width, height, (x) => [
          (4000 + x * 100 - 100) / (20000 - 100),
          0,
          0,
          0,
        ]),
        PixelDatatype.FLOAT,
      );
      phase = 1;
      const orthographic = draw(probeSource, 5, 3);
      orthographic.color.forEach((value, i) =>
        closeHalf(
          value[2],
          (4000 + Math.min((i % 5) * 2 + 1, 8) * 100) / 1000000,
        ),
      );
      depth = texture(1, 1, [[1, 0, 0, 0]], PixelDatatype.FLOAT);
      const one = draw(probeSource, 1, 1);
      expect(one.color[0].slice(0, 2)).toEqual([0.5, 0.5]);

      perspective = true;
      scene.camera.switchToPerspectiveFrustum();
      scene.camera.frustum.near = 100;
      scene.camera.frustum.far = 20000;
      scene.camera.frustum.aspectRatio = width / height;
      scene.camera.frustum.fov = 0.4;
      context.uniformState.updateCamera(scene.camera);
      context.uniformState.updateFrustum(scene.camera.frustum);
      const restored = scene.camera.frustum._offCenterFrustum;
      Cartesian4.fromElements(
        restored.left / 100,
        restored.right / 100,
        restored.bottom / 100,
        restored.top / 100,
        frustum,
      );
      depth = clear;
      // Fixed radial volume: retain the product progressive integration,
      // first-density front and opacity-weighted mean, replacing inputs only.
      const stochasticVolume = cloudSource
        .replace(
          /bool hasCloudSegment = sceneGISCloudSegment\([\s\S]*?segmentEnd\);/,
          "segmentStart = 1000.0; segmentEnd = 3000.0; bool hasCloudSegment = true;",
        )
        .replace(
          /float occupancy = sceneGISCloudOccupancyBound\([\s\S]*?coarseFootprint\);/,
          "float occupancy = 1.0;",
        )
        .replace(
          /float normalizedDensity = sceneGISCloudDensitySample\([\s\S]*?activeLayerHeightGradient\) \* visibility;/,
          "activeLayerHeightGradient = 0.75; float normalizedDensity = 0.2 + 0.8 * pow(sin(distance / 90.0), 2.0);",
        );
      expect(stochasticVolume).not.toBe(cloudSource);
      const stochasticOutputs = [];
      const savedStochasticDensity = uniforms.u_cloudDensity;
      uniforms.u_cloudDensity = () => 0.002;
      for (const jitter of [1 / 8, 3 / 8, 5 / 8, 7 / 8]) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const stochasticProducer = cloudFragmentSource.replace(
          /float dither = texelFetch\([\s\S]*?0\)\.r;/,
          `float dither = ${jitter};`,
        );
        expect(stochasticProducer).not.toBe(cloudFragmentSource);
        stochasticOutputs.push(
          draw(stochasticProducer, 5, 3, [], stochasticVolume),
        );
      }
      uniforms.u_cloudDensity = savedStochasticDensity;
      const stochasticDistances = stochasticOutputs.map(
        (output) => output.distance[7],
      );
      expect(new Set(stochasticDistances.map((value) => value[1])).size).toBe(
        4,
      );
      stochasticDistances.forEach((value, i) => {
        expect(value[3]).toBeGreaterThan(0.5);
        expect(value[0]).toBeGreaterThan(value[1]);
        closeHalf(
          value[1],
          (1000 + (mode === "globe" ? 120 : 50) * ((i * 2 + 1) / 8)) / 1000000,
        );
      });
      const oldCloudPointGate = cloudResolveFragmentSource.replace(
        "if (supportedHistory) {\n        vec2 precisionRadius",
        "if (false) {\n        vec2 precisionRadius",
      );
      expect(oldCloudPointGate).not.toBe(cloudResolveFragmentSource);
      const knownRed = 0.27;
      historyColor = texture(
        width,
        height,
        image(width, height, () => [0.8, 0.2, 0.3, 0.75]),
      );
      for (phase = 0; phase < 4; phase++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        fillLow();
        lowDistance = stochasticOutputs[phase].distanceTexture;
        historyDistance = texture(
          width,
          height,
          image(width, height, () => stochasticDistances[3]),
        );
        historyValid = false;
        const current = draw(cloudResolveFragmentSource);
        historyValid = true;
        const accumulated = draw(cloudResolveFragmentSource);
        const pointGated = draw(oldCloudPointGate);
        const phaseOffset = offsets[phase][0];
        const reds = [2, 4, 6].map((x) =>
          decodeFloat16(encodeFloat16(0.15 + (x + phaseOffset) * 0.02)),
        );
        const mean = reds.reduce((sum, value) => sum + value, 0) / 3;
        const sigma =
          sigmaScale *
          Math.sqrt(
            reds.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 3,
          );
        const clipped = Math.min(Math.max(...reds), mean + sigma);
        closeHalf(
          accumulated.color[22][0],
          stationaryEstimate(current.color[22][0], reds[1], clipped),
        );
        expect(Math.abs(accumulated.color[22][0] - knownRed)).toBeLessThan(
          Math.abs(current.color[22][0] - knownRed),
        );
        expect(accumulated.distance[22].slice(0, 3)).toEqual(
          current.distance[22].slice(0, 3),
        );
        if (phase === 0 && mode === "globe") {
          // A 90 m stochastic front shift exceeds the unchanged storage/ray
          // precision allowance at this fixed camera, with exact clear scene.
          expect(
            (stochasticDistances[3][1] - stochasticDistances[0][1]) * 1000000,
          ).toBeGreaterThan(mode === "globe" ? 80 : 30);
          expect(pointGated.color[22]).toEqual(current.color[22]);
          expect(Math.abs(accumulated.color[22][0] - knownRed)).toBeLessThan(
            Math.abs(pointGated.color[22][0] - knownRed),
          );
        }
      }
      phase = 0;
      const baseEstimate = stochasticDistances[0];
      // During advection, current volume support must still qualify history.
      reproject = true;
      cloudOffset.x = 1;
      const shiftedEstimate = baseEstimate.map((value, channel) =>
        channel < 2 ? value + 400 / 1000000 : value,
      );
      const supportedHistory = baseEstimate.map((value, channel) =>
        channel < 2 ? value + 350 / 1000000 : value,
      );
      historyDistance = texture(
        width,
        height,
        image(width, height, () => supportedHistory),
      );
      fillLow((x, y) => (x === 6 && y === 2 ? shiftedEstimate : baseEstimate));
      historyValid = false;
      const zeroTentSpatial = draw(cloudResolveFragmentSource);
      historyValid = true;
      const zeroTentSupport = draw(cloudResolveFragmentSource);
      expect(zeroTentSupport.color[22][0]).toBeGreaterThan(
        zeroTentSpatial.color[22][0],
      );
      fillLow((x, y) =>
        x === 6 && y === 2
          ? [shiftedEstimate[0], shiftedEstimate[1], 1, 0]
          : baseEstimate,
      );
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(
        zeroTentSpatial.color[22],
      );
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => [
          x === 6 && y === 2 ? rawFor(x, y) : 1,
          0,
          0,
          0,
        ]),
        PixelDatatype.FLOAT,
      );
      fillLow((x, y) => (x === 6 && y === 2 ? shiftedEstimate : baseEstimate));
      // Excluding the finite receiver also changes the globe Gaussian sum.
      // A rejected history must equal spatial-only output at the same depth.
      const isolatedReceiver = spatialCenter();
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(
        isolatedReceiver,
      );
      depth = clear;
      fillLow(() => baseEstimate);
      historyDistance = texture(
        width,
        height,
        image(width, height, () => [
          baseEstimate[0] + 0.001,
          baseEstimate[1] + 0.001,
          1,
          1,
        ]),
      );
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(
        zeroTentSpatial.color[22],
      );

      // Qualified zero-tent support reaches beyond this finite receiver, but
      // historical foreground still uses precision only, not cloud uncertainty.
      // This rejection also applies to identical stationary integration rays.
      reproject = false;
      cloudOffset.x = 0;
      depth = texture(
        width,
        height,
        image(width, height, () => [
          (20000 / 19900) * (1 - 100 / 2000),
          0,
          0,
          0,
        ]),
        PixelDatatype.FLOAT,
      );
      fillLow((x, y) => {
        const forward = -ray(x, y).direction.z;
        return x === 6 && y === 2
          ? [
              1995 / forward / 1000000,
              1990 / forward / 1000000,
              2000 / forward / 1000000,
              1,
            ]
          : [baseEstimate[0], baseEstimate[1], 2000 / forward / 1000000, 1];
      });
      historyDistance = texture(
        width,
        height,
        image(width, height, (x, y) => [
          0.00212,
          0.00212,
          2000 / -ray(x, y).direction.z / 1000000,
          1,
        ]),
      );
      historyValid = false;
      const finiteSpatial = draw(cloudResolveFragmentSource);
      historyValid = true;
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(
        finiteSpatial.color[22],
      );
      // Independent projected support at the zero-tent neighbor contains 2120 m.
      const supportRay = ray(6, 2).direction;
      expect(
        1990 + 2 * (50 + 0.01 * (1990 / -supportRay.z)) * -supportRay.z,
      ).toBeGreaterThan(2120);
      historyValid = false;
      depth = clear;
      const oldStatisticsSource = cloudResolveFragmentSource.replace(
        `                // Statistics use all geometrically qualified neighbors, not
                // just the phase-dependent interpolation support.
                spatialColorMinimum = min(spatialColorMinimum, colorSample);
                spatialColorMaximum = max(spatialColorMaximum, colorSample);
                spatialColorRangeValid = true;
                spatialColorMoment1 += colorSample;
                spatialColorMoment2 += colorSample * colorSample;
                spatialColorSampleCount += 1.0;`,
        `                if (weight > 0.0) {
                    spatialColorMinimum = min(spatialColorMinimum, colorSample);
                    spatialColorMaximum = max(spatialColorMaximum, colorSample);
                    spatialColorRangeValid = true;
                    spatialColorMoment1 += colorSample * weight;
                    spatialColorMoment2 += colorSample * colorSample * weight;
                    spatialColorSampleCount += weight;
                }`,
      );
      expect(oldStatisticsSource).not.toBe(cloudResolveFragmentSource);
      historyDistance = texture(
        width,
        height,
        image(width, height, planeDistances),
      );
      historyColor = texture(
        width,
        height,
        image(width, height, () => [0.26, 0.2, 0.3, 0.75]),
      );
      for (phase = 0; phase < 4; phase++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        fillLow();
        historyValid = false;
        const spatial = draw(cloudResolveFragmentSource);
        const oldSpatial = draw(oldStatisticsSource);
        expect(oldSpatial.color).toEqual(spatial.color);
        expect(oldSpatial.distance).toEqual(spatial.distance);
        historyValid = true;
        const filtered = draw(cloudResolveFragmentSource);
        const oldFiltered = draw(oldStatisticsSource);
        for (const publication of [
          spatial,
          oldSpatial,
          filtered,
          oldFiltered,
        ]) {
          for (const pixel of publication.color.concat(publication.distance)) {
            expectFiniteHdrStorage(pixel);
            expect(Number.isFinite(pixel[3])).toBe(true);
            expect(Math.abs(pixel[3])).toBeLessThanOrEqual(65504.0);
          }
        }
        // Each of these three columns occurs three times in the qualified
        // 3x3 statistics; current tent interpolation is independently tested above.
        const statisticalOffset = offsets[phase][0];
        const statisticalRed = [2, 4, 6].map((x) =>
          decodeFloat16(encodeFloat16(0.15 + (x + statisticalOffset) * 0.02)),
        );
        const mean = statisticalRed.reduce((sum, value) => sum + value, 0) / 3;
        const sigma =
          sigmaScale *
          Math.sqrt(
            statisticalRed.reduce(
              (sum, value) => sum + (value - mean) ** 2,
              0,
            ) / 3,
          );
        const lower = Math.max(Math.min(...statisticalRed), mean - sigma);
        const upper = Math.min(Math.max(...statisticalRed), mean + sigma);
        const clippedRed = Math.min(
          upper,
          Math.max(lower, decodeFloat16(encodeFloat16(0.26))),
        );
        expect(filtered.color[22][0])
          .withContext(`history phase ${phase}`)
          .toBeGreaterThan(spatial.color[22][0]);
        expect(filtered.color[22][0]).toBeLessThanOrEqual(
          Math.max(...statisticalRed),
        );
        closeHalf(
          filtered.color[22][0],
          stationaryEstimate(
            spatial.color[22][0],
            statisticalRed[1],
            clippedRed,
          ),
        );
        if (!globe && phase === 0) {
          // Only the tent has zero weight at the neighboring rays.
          expect(oldFiltered.color[22]).toEqual(spatial.color[22]);
        }
      }

      // At center (4,2), (6,2) has zero tent weight and the wrong depth class.
      // Its color must affect neither interpolation nor clipping statistics.
      phase = 0;
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => [
          x === 6 && y === 2 ? rawFor(x, y) : 1,
          0,
          0,
          0,
        ]),
        PixelDatatype.FLOAT,
      );
      const edgeDistances = (x, y) => {
        const value = planeDistances(x, y);
        if (x === 6 && y === 2) {
          value[2] =
            (4000 + x * 100 + y * 200) / -ray(x, y).direction.z / 1000000;
        }
        return value;
      };
      historyColor = texture(
        width,
        height,
        image(width, height, () => [0.8, 0.2, 0.3, 0.75]),
      );
      fillLow(edgeDistances);
      const qualifiedEdge = draw(cloudResolveFragmentSource);
      fillLow(edgeDistances, (x, y) => [
        x === 6 && y === 2 ? 0.8 : 0.15 + x * 0.02,
        0.2,
        0.3,
        0.75,
      ]);
      const excludedOutlier = draw(cloudResolveFragmentSource);
      expect(excludedOutlier.color[22]).toEqual(qualifiedEdge.color[22]);
      expect(excludedOutlier.distance[22]).toEqual(qualifiedEdge.distance[22]);
      expect(excludedOutlier.color[22][0]).toBeLessThanOrEqual(
        decodeFloat16(encodeFloat16(0.27)),
      );
      historyValid = false;
      depth = clear;
      phase = 0;
      fillLow();
      const previous = draw(cloudResolveFragmentSource);
      // Independent world-plane oracle; source distances vary with ray angle.
      const targetX = 3;
      const targetY = 2;
      const targetRay = ray(targetX, targetY);
      const sourceLeft = ray(2, targetY);
      const sourceRight = ray(4, targetY);
      const expectedMean = [sourceLeft, sourceRight].reduce(
        (sum, r) =>
          sum +
          Cartesian3.dot(
            Cartesian3.multiplyByScalar(
              r.direction,
              decodeFloat16(encodeFloat16(-1000 / r.direction.z / 1000000)) *
                1000000,
              new Cartesian3(),
            ),
            targetRay.direction,
          ) /
            2 /
            1000000,
        0,
      );
      closeHalf(previous.distance[targetY * width + targetX][0], expectedMean);
      historyColor = texture(
        width,
        height,
        previous.color.map((c) => [c[0] + 0.01, c[1], c[2], c[3]]),
      );
      historyDistance = previous.distanceTexture;
      historyValid = true;
      phase = 1;
      fillLow();
      const stationary = draw(cloudResolveFragmentSource);
      historyValid = false;
      const stationarySpatial = draw(cloudResolveFragmentSource);
      expect(stationary.color[22][0]).toBeGreaterThan(
        stationarySpatial.color[22][0],
      );
      expect(stationary.distance.map((v) => v.slice(0, 3))).toEqual(
        stationarySpatial.distance.map((v) => v.slice(0, 3)),
      );

      historyValid = true;
      reproject = true;
      historyColor = stationary.colorTexture;
      historyDistance = stationary.distanceTexture;
      camera.x = 100;
      direction.x = Math.sin(0.05);
      direction.z = -Math.cos(0.05);
      right.x = Math.cos(0.05);
      right.z = Math.sin(0.05);
      cloudOffset = new Cartesian2(6, 0);
      phase = 2;
      fillLow();
      const moved = draw(cloudResolveFragmentSource);
      historyValid = false;
      const movedSpatial = draw(cloudResolveFragmentSource);
      expect(moved.color[22][0] - movedSpatial.color[22][0]).toBeGreaterThan(0);
      // Interpolation uses columns 3/5; qualified statistics also use column 7.
      expect(moved.color[22][0]).toBeLessThanOrEqual(
        decodeFloat16(encodeFloat16(0.29)),
      );
      expect(moved.distance.map((v) => v.slice(0, 3))).toEqual(
        movedSpatial.distance.map((v) => v.slice(0, 3)),
      );
      const sameUvSource = cloudResolveFragmentSource.replace(
        "    vec2 continuousHistoryCoordinates = historyCoordinates;",
        "    historyCoordinates = v_textureCoordinates;\n    vec2 continuousHistoryCoordinates = historyCoordinates;",
      );
      historyValid = true;
      expect(draw(sameUvSource).color).not.toEqual(moved.color);
      previousCamera = Cartesian3.clone(camera);
      previousDirection = Cartesian3.clone(direction);
      previousRight = Cartesian3.clone(right);
      previousOffset = Cartesian2.clone(cloudOffset);
      historyColor = moved.colorTexture;
      historyDistance = moved.distanceTexture;
      camera.x += 10;
      direction.x = Math.sin(0.055);
      direction.z = -Math.cos(0.055);
      right.x = Math.cos(0.055);
      right.z = Math.sin(0.055);
      cloudOffset.x = 6.24;
      phase = 1;
      fillLow();
      const second = draw(cloudResolveFragmentSource);
      historyValid = false;
      const secondSpatial = draw(cloudResolveFragmentSource);
      expect(second.color[22][0] - secondSpatial.color[22][0]).toBeGreaterThan(
        0,
      );
      expect(second.color[22][0]).toBeLessThanOrEqual(
        decodeFloat16(encodeFloat16(0.29)),
      );
      expect(second.distance.map((v) => v.slice(0, 3))).toEqual(
        secondSpatial.distance.map((v) => v.slice(0, 3)),
      );
      historyValid = true;
      historyDistance = texture(
        width,
        height,
        image(width, height, () => [0.05, 0.04, 1, 1]),
      );
      const rejectedHistory = draw(cloudResolveFragmentSource);
      for (const publication of [
        stationary,
        stationarySpatial,
        moved,
        movedSpatial,
        second,
        secondSpatial,
        rejectedHistory,
      ]) {
        for (const pixel of publication.color.concat(publication.distance)) {
          expectFiniteHdrStorage(pixel);
          expect(Number.isFinite(pixel[3])).toBe(true);
          expect(Math.abs(pixel[3])).toBeLessThanOrEqual(65504.0);
        }
      }
      rejectedHistory.color.forEach((value, i) => {
        expect(value)
          .withContext(`rejected history pixel ${i}`)
          .toEqual(secondSpatial.color[i]);
      });

      // Exact depth classes and no eligible support must not borrow history.
      reproject = false;
      phase = 0;
      Cartesian3.clone(Cartesian3.ZERO, camera);
      Cartesian3.fromElements(0, 0, -1, direction);
      Cartesian3.fromElements(1, 0, 0, right);
      depth = texture(
        width,
        height,
        image(width, height, (x) => [x === 3 ? rawFor(0, 0) : 1, 0, 0, 0]),
        PixelDatatype.FLOAT,
      );
      fillLow();
      const edge = draw(cloudResolveFragmentSource);
      expect(edge.color[21]).toEqual([0, 0, 0, 1]);
      expect(edge.distance[21][3]).toBe(0);
      closeHalf(edge.distance[21][2], 4000 / -ray(3, 2).direction.z / 1000000);
      historyValid = false;
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => [rawFor(x, y), 0, 0, 0]),
        PixelDatatype.FLOAT,
      );
      fillLow((x, y) => {
        const value = planeDistances(x, y);
        value[2] =
          (4000 + x * 100 + y * 200) / -ray(x, y).direction.z / 1000000;
        return value;
      });
      const finiteScene = draw(cloudResolveFragmentSource);
      finiteScene.distance.forEach((value, i) => {
        const x = i % width;
        const y = Math.floor(i / width);
        closeHalf(
          value[2],
          (4000 + x * 100 + y * 200) / -ray(x, y).direction.z / 1000000,
        );
      });
      fillLow((x, y) => [
        0.02,
        0.019,
        (4000 + x * 100 + y * 200) / -ray(x, y).direction.z / 1000000,
        1,
      ]);
      const behind = draw(cloudResolveFragmentSource);
      behind.color.forEach((value) => expect(value).toEqual([0, 0, 0, 1]));

      // The analytic receiver z + 6*y + 6000 = 0 has a continuous range
      // gradient; the existing cloud planes at z=-1000/-800 are in front.
      function obliqueSceneDistance(x, y) {
        const r = ray(x, y);
        return -6000 / (r.direction.z + 6 * r.direction.y);
      }
      depth = texture(
        width,
        height,
        image(width, height, (x, y) => {
          const axialDistance =
            obliqueSceneDistance(x, y) * -ray(x, y).direction.z;
          return [(20000 / 19900) * (1 - 100 / axialDistance), 0, 0, 0];
        }),
        PixelDatatype.FLOAT,
      );
      fillLow(
        (x, y) => {
          const value = planeDistances(x, y);
          value[2] = obliqueSceneDistance(x, y) / 1000000;
          return value;
        },
        () => [0.25, 0.25, 0.25, 0.75],
      );
      const oblique = draw(cloudResolveFragmentSource);
      oblique.color.forEach((value, i) => {
        expectFiniteHdrStorage(value);
        expect(Number.isFinite(value[3])).toBe(true);
        expect(Math.abs(value[3])).toBeLessThanOrEqual(65504.0);
        const distance = oblique.distance[i];
        expectFiniteHdrStorage(distance);
        expect(Number.isFinite(distance[3])).toBe(true);
        expect(Math.abs(distance[3])).toBeLessThanOrEqual(65504.0);
        if (Math.floor(i / width) % 2 === 1 || (i % width) % 2 === 1) {
          expect(value[0])
            .withContext(`untraced plane pixel ${i}`)
            .toBeGreaterThan(0);
          expect(value[3]).toBeLessThan(1);
          expect(distance[3]).toBe(1);
        }
      });
      const oldFootprintSource = cloudResolveFragmentSource.replace(
        `                    if (!(receiverNormalMagnitude > 0.0) ||
                        isinf(receiverNormalMagnitude) || isnan(receiverNormalMagnitude) ||
                        abs(dot(receiverNormal, sourceScene - targetScene)) >
                        receiverNormalMagnitude *`,
        `                    float footprint = distance(targetScene,
                        sourceOrigin + sourceDirection * sceneDistanceMeters);
                    if (distance(sourceScene, targetScene) > footprint +`,
      );
      expect(oldFootprintSource).not.toBe(cloudResolveFragmentSource);
      const oldFootprint = draw(oldFootprintSource);
      const untracedPlanePixel = width + 4;
      expect(oldFootprint.color[untracedPlanePixel]).toEqual([0, 0, 0, 1]);
      expect(oldFootprint.distance[untracedPlanePixel][3]).toBe(0);
      expect(oblique.color[untracedPlanePixel][0]).toBeGreaterThan(0);
      depth = clear;
      historyValid = false;
      {
        const packedInvalid = 100 / 2048;
        fillLow(
          () => [0, 0, 1, packedInvalid],
          () => [0, 0, 0, 1],
        );
        const shadow = draw(cloudResolveFragmentSource);
        shadow.distance.forEach((v) => expect(v[3]).toBe(packedInvalid));
        expect(shadow.color[22].slice(0, 3)).toEqual([0, 0, 0]);
        closeHalf(shadow.color[22][3], 1);
        if (mode === "planar") {
          uniforms.u_cloudTracePhased = () => false;
          const unphasedShadow = draw(cloudResolveFragmentSource);
          unphasedShadow.distance.forEach((v) =>
            expect(v[3]).toBe(packedInvalid),
          );
          uniforms.u_cloudTracePhased = () => true;
        }
        const priorReproject = reproject;
        reproject = false;
        historyValid = true;
        historyColor = shadow.colorTexture;
        historyDistance = texture(
          width,
          height,
          image(width, height, () => [0, 0, 1, 101 / 2048]),
        );
        const shadowHistory = draw(cloudResolveFragmentSource);
        shadowHistory.distance.forEach((v) => expect(v[3]).toBe(101 / 2048));
        historyValid = false;
        reproject = priorReproject;

        // Length changes cannot veto otherwise reusable cloud RGB.
        phase = 1;
        fillLow((x, y) => {
          const value = planeDistances(x, y);
          value[3] = 1 - 100 / 2048;
          return value;
        });
        previousCamera = Cartesian3.clone(camera);
        previousDirection = Cartesian3.clone(direction);
        previousRight = Cartesian3.clone(right);
        historyColor = texture(
          width,
          height,
          stationarySpatial.color.map((c) => [c[0] + 0.01, c[1], c[2], c[3]]),
        );
        historyDistance = stationarySpatial.distanceTexture;
        historyValid = true;
        const changedLength = draw(cloudResolveFragmentSource);
        historyValid = false;
        const noHistory = draw(cloudResolveFragmentSource);
        expect(changedLength.color[22][0]).toBeGreaterThan(
          noHistory.color[22][0],
        );
        expect(changedLength.distance[22][3]).toBe(noHistory.distance[22][3]);
        expect(draw(cloudResolveFragmentSource).color).toEqual(noHistory.color);
      }

      // Transparent volume estimates must participate in temporal coverage.
      // The traced center alternates hit/miss while a nearby cloud column
      // supplies a current, geometrically qualified reconstruction anchor.
      Cartesian3.clone(Cartesian3.ZERO, camera);
      Cartesian3.clone(new Cartesian3(0, 0, -1), direction);
      Cartesian3.clone(Cartesian3.UNIT_X, right);
      previousCamera = Cartesian3.clone(camera);
      previousDirection = Cartesian3.clone(direction);
      previousRight = Cartesian3.clone(right);
      cloudOffset = new Cartesian2();
      previousOffset = new Cartesian2();
      reproject = false;
      perspective = true;
      phase = 0;
      depth = clear;
      historyValid = false;
      fillLow(
        () => [0, 0, 1, 0],
        () => [0, 0, 0, 1],
      );
      let coverageHistory = draw(cloudResolveFragmentSource);
      const spatialAlphas = [];
      const filteredAlphas = [];
      const hitOnlySource = cloudResolveFragmentSource
        .replace("cloudAnchorCount > 0.0", "cloudAnchorCount < 0.0")
        .replace(
          "cloudPresenceCompatible = currentValid;",
          "cloudPresenceCompatible = currentValid && previousValid;",
        )
        .replace(
          "transmittanceCompatible = true;",
          "transmittanceCompatible = abs(clippedHistoryColor.a - spatialColor.a) <= 0.08;",
        );
      expect(hitOnlySource).not.toBe(cloudResolveFragmentSource);
      for (let frame = 0; frame < 8; frame++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const hits = (x, y) =>
          x === 2 || (x === 4 && y === 2 && frame % 2 === 0);
        fillLow(
          (x, y) => (hits(x, y) ? planeDistances(x, y) : [0, 0, 1, 0]),
          (x, y) => (hits(x, y) ? [0.16, 0.08, 0.04, 0.6] : [0, 0, 0, 1]),
        );
        historyValid = false;
        const current = draw(cloudResolveFragmentSource);
        historyColor = coverageHistory.colorTexture;
        historyDistance = coverageHistory.distanceTexture;
        historyValid = true;
        const filtered = draw(cloudResolveFragmentSource);
        if (frame === 0 || (!globe && frame === 1)) {
          expect(draw(hitOnlySource).color[22]).toEqual(current.color[22]);
          expect(filtered.color[22]).not.toEqual(current.color[22]);
        }
        const alpha = filtered.color[22][3];
        spatialAlphas.push(current.color[22][3]);
        filteredAlphas.push(alpha);
        const direct = frame % 2 === 0 ? [0.16, 0.08, 0.04, 0.6] : [0, 0, 0, 1];
        for (let channel = 0; channel < 4; channel++) {
          closeHalf(
            filtered.color[22][channel],
            stationaryEstimate(
              current.color[22][channel],
              decodeFloat16(encodeFloat16(direct[channel])),
              coverageHistory.color[22][channel],
            ),
          );
        }
        expect(filtered.distance[22][3]).toBe(1);
        expect(filtered.distance[22].slice(0, 3)).toEqual(
          current.distance[22].slice(0, 3),
        );
        closeHalf(filtered.distance[22][0], 0.001);
        closeHalf(filtered.distance[22][1], 0.0008);
        if (frame % 2 === 1) {
          if (globe) {
            // The deterministic kernel approximates exp(-r²/(2σ²)) with
            // (1+r²/(32σ²))^-16. The covered column has one axial tap and
            // two diagonal taps. The approximation is not separable.
            const weight = (r2) => (1 + r2 / (32 * 1.5 ** 2)) ** -16;
            const axis = weight(4);
            const diagonal = weight(8);
            const fraction =
              (axis + 2 * diagonal) / (1 + 4 * axis + 4 * diagonal);
            closeHalf(
              current.color[22][0],
              decodeFloat16(encodeFloat16(0.16)) * fraction,
            );
          } else {
            expect(current.color[22]).toEqual([0, 0, 0, 1]);
          }
          expect(alpha).toBeLessThan(1);
          expect(filtered.color[22][0]).toBeGreaterThan(0);
        }
        coverageHistory = filtered;
      }
      const temporalVariation = (values) =>
        values
          .slice(1)
          .reduce((sum, value, i) => sum + Math.abs(value - values[i]), 0);
      expect(temporalVariation(filteredAlphas)).toBeLessThan(
        temporalVariation(spatialAlphas) * 0.15,
      );

      // HDR history already inside the qualified clipping interval must not
      // be rejected by a second fixed radiance-difference threshold.
      fillLow(
        (x, y) => (x === 2 || x === 6 ? planeDistances(x, y) : [0, 0, 1, 0]),
        (x) => (x === 2 || x === 6 ? [4, 4, 4, 0.6] : [0, 0, 0, 1]),
      );
      historyColor = texture(
        width,
        height,
        image(width, height, () => [3.5, 3.5, 3.5, 0.8]),
      );
      historyDistance = texture(
        width,
        height,
        image(width, height, planeDistances),
      );
      const hdrSpatial = spatialCenter();
      const hdrFiltered = draw(cloudResolveFragmentSource);
      closeHalf(
        hdrFiltered.color[22][0],
        stationaryEstimate(hdrSpatial[0], 0, 3.5),
      );
      closeHalf(
        hdrFiltered.color[22][3],
        stationaryEstimate(hdrSpatial[3], 1, 0.8),
      );
      const fixedRgbGate = cloudResolveFragmentSource.replace(
        "        radianceCompatible = true;",
        "",
      );
      expect(fixedRgbGate).not.toBe(cloudResolveFragmentSource);
      expect(draw(fixedRgbGate).color[22]).toEqual(hdrSpatial);

      // A fixed ray integrates the same volume despite stochastic distances.
      // The same unsupported history is rejected once the volume advects.
      historyDistance = texture(
        width,
        height,
        image(width, height, () => [0.005, 0.0048, 1, 1]),
      );
      const fixedRay = draw(cloudResolveFragmentSource);
      expect(fixedRay.color[22]).toEqual(hdrFiltered.color[22]);
      expect(fixedRay.distance[22]).toEqual(hdrFiltered.distance[22]);
      const intervalOnFixedRay = cloudResolveFragmentSource.replace(
        "!u_cloudHistoryReprojection || (",
        "false || (",
      );
      expect(intervalOnFixedRay).not.toBe(cloudResolveFragmentSource);
      expect(draw(intervalOnFixedRay).color[22]).toEqual(hdrSpatial);
      reproject = true;
      cloudOffset.x = 1;
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(hdrSpatial);

      // A transparent current sample still uses the cloud/advection anchor
      // during motion; a previous scene-depth disagreement cannot leak color.
      reproject = true;
      camera.x = 4;
      cloudOffset.x = 2;
      fillLow(
        (x, y) => (x === 2 ? planeDistances(x, y) : [0, 0, 1, 0]),
        (x) => (x === 2 ? [0.16, 0.08, 0.04, 0.6] : [0, 0, 0, 1]),
      );
      historyColor = coverageHistory.colorTexture;
      historyDistance = coverageHistory.distanceTexture;
      const movedSpatialOnly = spatialCenter();
      const movedCoverage = draw(cloudResolveFragmentSource);
      expect(movedCoverage.color[22][3]).toBeLessThan(1);
      expect(movedCoverage.distance[22][3]).toBe(1);
      historyDistance = texture(
        width,
        height,
        coverageHistory.distance.map((v) => [v[0], v[1], 0.004, v[3]]),
      );
      expect(draw(cloudResolveFragmentSource).color[22]).toEqual(
        movedSpatialOnly,
      );

      // No local volume support immediately removes history, including its
      // anchor; isolated old clouds must not persist as trails.
      historyDistance = coverageHistory.distanceTexture;
      fillLow(
        () => [0, 0, 1, 0],
        () => [0, 0, 0, 1],
      );
      const removedCoverage = draw(cloudResolveFragmentSource);
      expect(removedCoverage.color[22].slice(0, 3)).toEqual([0, 0, 0]);
      closeHalf(removedCoverage.color[22][3], 1);
      expect(removedCoverage.distance[22]).toEqual([0, 0, 1, 0]);

      const cutTime = JulianDate.fromIso8601("2026-06-21T10:30:00Z");
      const cutDestination = Cartesian3.fromDegrees(15, 45, 6000);
      scene.camera.setView({
        destination: cutDestination,
        orientation: {
          direction: Cartesian3.normalize(
            Cartesian3.negate(cutDestination, new Cartesian3()),
            new Cartesian3(),
          ),
          up: Cartesian3.UNIT_Z,
        },
      });
      effects.update(scene, cutTime);
      scene.renderForSpecs(cutTime);
      scene.camera.moveRight(26001.0);
      scene.renderForSpecs(cutTime);
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "camera-cut-spatial-only",
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
        "camera-translation",
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.weight).toBe(0);
      const cutResources = effects._pipeline._resources;
      expect(effects._pipeline._uniformMap.u_cloudTracePhased()).toBe(true);
      const cutCurrent = cutResources.cloudFramebuffer.getColorTexture(0);
      expect([cutCurrent.width, cutCurrent.height]).toEqual([5, 3]);
      for (const history of [
        cutResources.cloudHistoryFramebuffer0,
        cutResources.cloudHistoryFramebuffer1,
      ]) {
        for (let attachment = 0; attachment < 2; attachment++) {
          const target = history.getColorTexture(attachment);
          expect([target.width, target.height]).toEqual([width, height]);
        }
      }
      const cutManager =
        effects._pipeline._cloudPass._historyReadIndex === 0
          ? cutResources.cloudHistoryFramebuffer0
          : cutResources.cloudHistoryFramebuffer1;
      const cut = cutManager.getColorTexture(0);
      expect([cut.width, cut.height]).toEqual([width, height]);
      for (let attachment = 0; attachment < 2; attachment++) {
        readHalfTexturePixels(cutManager.getColorTexture(attachment)).forEach(
          (value) => {
            expectFiniteHdrStorage(value);
            expect(Number.isFinite(value[3])).toBe(true);
            expect(Math.abs(value[3])).toBeLessThanOrEqual(65504.0);
          },
        );
      }
    } finally {
      textures.forEach((t) => t.destroy());
      disconnectControlledCloudMode();
    }
  }

  it("reconstructs phased Globe medium clouds across depth and camera transitions", async function () {
    await checkPhasedCloudReconstruction("globe");
  }, 300000);

  it("keeps Planar P12 clouds continuous beyond packed receiver range and across silhouettes on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const context = scene.context;
    const width = 8;
    const height = 8;
    const textures = [];
    scene.canvas.width = width;
    scene.canvas.height = height;
    scene.renderForSpecs();
    scene.camera.setView({
      destination: new Cartesian3(0, 0, 1000),
      orientation: {
        direction: new Cartesian3(0, 0, -1),
        up: Cartesian3.UNIT_Y,
      },
    });
    const cameraFrustum = scene.camera.frustum;
    cameraFrustum.near = 0.1;
    cameraFrustum.far = 1e10;
    cameraFrustum.fov = 0.4;
    cameraFrustum.aspectRatio = 1;
    context.uniformState.updateCamera(scene.camera);
    context.uniformState.updateFrustum(cameraFrustum);
    const f = cameraFrustum._offCenterFrustum;
    const frustum = new Cartesian4(
      f.left / 0.1,
      f.right / 0.1,
      f.bottom / 0.1,
      f.top / 0.1,
    );
    const phases = [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ];
    let phase = 0;
    let phased = true;
    let depth;
    let lowColor;
    let lowDistance;
    const color = [0.25, 0.5, 0.75, 0.25];
    const clearColor = [0, 0, 0, 1];
    function texture(w, h, get, datatype = PixelDatatype.HALF_FLOAT) {
      const values = Array.from({ length: w * h }, (_, i) =>
        get(i % w, Math.floor(i / w)),
      ).flat();
      const result = new Texture({
        context,
        width: w,
        height: h,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: datatype,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: {
          arrayBufferView:
            datatype === PixelDatatype.FLOAT
              ? new Float32Array(values)
              : new Uint16Array(values.map(encodeFloat16)),
        },
      });
      textures.push(result);
      return result;
    }
    const dummy = texture(1, 1, () => clearColor);
    const uniforms = {
      ...effects._pipeline._uniformMap,
      // The synthetic depth texture uses log depth even with deferred rendering.
      u_linearSceneDepth: () => false,
      u_depthTexture: () => depth,
      u_cloudLowColorTexture: () => lowColor,
      u_cloudLowDistanceTexture: () => lowDistance,
      u_cloudHistoryColorTexture: () => dummy,
      u_cloudHistoryDistanceTexture: () => dummy,
      u_cloudHistoryValid: () => false,
      u_cloudHistoryWeight: () => 0,
      u_cloudTracePhased: () => phased,
      u_cloudStbnSlice: () => (phase + 0.5) / 64,
      u_perspective: () => true,
      u_frustum: () => frustum,
      u_cameraDirection: () => new Cartesian3(0, 0, -1),
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Y,
    };
    function draw(source = cloudResolveFragmentSource) {
      const outputColor = texture(width, height, () => clearColor);
      const outputDistance = texture(width, height, () => clearColor);
      const framebuffer = new Framebuffer({
        context,
        colorTextures: [outputColor, outputDistance],
        destroyAttachments: false,
      });
      const program = createEnvironmentEffectsProgramForSpecs(
        context,
        source,
        false,
        ["LOG_DEPTH_READ_ONLY"],
      );
      const command = context.createViewportQuadCommand(
        program._fragmentShaderSource,
        { framebuffer, uniformMap: uniforms },
      );
      const passState = new PassState(context);
      passState.viewport = new BoundingRectangle(0, 0, width, height);
      try {
        command.execute(context, passState);
        return readHalfTexturePixels(outputColor);
      } finally {
        command.shaderProgram.destroy();
        program.destroy();
        framebuffer.destroy();
      }
    }
    const packedMutation = cloudResolveFragmentSource.replace(
      "(u_perspective ? length(sourceEye) : max(-sourceEye.z, 0.0))",
      "(distanceSample.z * SCENEGIS_CLOUD_DISTANCE_ENCODING)",
    );
    const quadMutation = cloudResolveFragmentSource
      .replace(
        "    vec3 receiverNormal = vec3(0.0);",
        "    vec3 legacyReceiverNormal = cross(dFdx(targetScene), dFdy(targetScene));\n    vec3 receiverNormal = vec3(0.0);",
      )
      .replace(
        "receiverNormal = u_cameraRight * normalEC.x +\n            u_cameraUp * normalEC.y - u_cameraDirection * normalEC.z;",
        "receiverNormal = legacyReceiverNormal;",
      );
    expect(packedMutation).not.toBe(cloudResolveFragmentSource);
    expect(quadMutation).not.toBe(cloudResolveFragmentSource);
    try {
      for (const scenario of ["far", "edge", "foreground"]) {
        const z = (x, y) =>
          scenario === "far"
            ? 2e6
            : y >= 3
              ? undefined
              : x < 3
                ? scenario === "foreground"
                  ? 100
                  : 4000
                : 8000;
        depth = texture(
          width,
          height,
          (x, y) => {
            const distance = z(x, y);
            return [
              distance === undefined
                ? 1
                : Math.log2(distance - 0.1 + 1) / Math.log2(1e10 - 0.1 + 1),
              0,
              0,
              0,
            ];
          },
          PixelDatatype.FLOAT,
        );
        for (phased of [true, false]) {
          for (phase = 0; phase < (phased ? 4 : 1); phase++) {
            const offset = phased ? phases[phase] : [1, 1];
            const sample = (get) => (x, y) =>
              get(x * 2 + offset[0], y * 2 + offset[1]);
            lowColor = texture(
              4,
              4,
              sample((x, y) => (z(x, y) === 100 ? clearColor : color)),
            );
            lowDistance = texture(
              4,
              4,
              sample((x, y) => {
                const distance = z(x, y);
                const px =
                  frustum.x + ((frustum.y - frustum.x) * (x + 0.5)) / width;
                const py =
                  frustum.z + ((frustum.w - frustum.z) * (y + 0.5)) / height;
                const receiver =
                  distance === undefined
                    ? 1
                    : Math.min((distance * Math.hypot(px, py, 1)) / 1e6, 1);
                return distance === 100
                  ? [0, 0, receiver, 0]
                  : [0.0005, 0.0003, receiver, 0.5];
              }),
            );
            const actual = draw();
            for (let y = 0; y < height; y++) {
              for (let x = 0; x < width; x++) {
                expect(actual[y * width + x])
                  .withContext(
                    `${scenario} phased=${phased} phase=${phase} pixel=${x},${y}`,
                  )
                  .toEqualEpsilon(z(x, y) === 100 ? clearColor : color, 0.002);
              }
            }
            if (phased && phase === 1 && scenario !== "foreground") {
              const old = draw(
                scenario === "far" ? packedMutation : quadMutation,
              );
              expect(old.filter((pixel) => pixel[3] === 1).length)
                .withContext(scenario)
                .toBeGreaterThan(0);
            }
          }
        }
      }
    } finally {
      textures.forEach((value) => value.destroy());
      disconnectControlledCloudMode();
    }
  });

  it("reconstructs Planar P9 phased clouds and accumulates transparent edges without foreground leaks", async function () {
    await checkPhasedCloudReconstruction("planar");
  }, 300000);

  it("isolates cloud radiance scale transitions from temporal history", async function () {
    expect(cloudResolveFragmentSource).toContain(
      "if (!u_cloudHistoryValid || u_cloudHistoryWeight <= 0.0)",
    );
    expect(cloudResolveFragmentSource).not.toContain(
      "u_cloudHistoryStationary",
    );
    expect(cloudResolveFragmentSource).toContain(
      "sceneGISCloudDeterministicExp2Negative",
    );
    expect(cloudResolveFragmentSource).not.toContain("exp2(");
    expect(cloudResolveFragmentSource).toContain(
      "out_FragData_0 = spatialColor",
    );
    expect(cloudResolveFragmentSource).toContain(
      "sceneGISCloudHistoryCoordinates",
    );
    expect(cloudResolveFragmentSource).toContain(
      "u_cloudPreviousCameraPosition",
    );
    expect(cloudResolveFragmentSource).toContain(
      "sceneGISDecodeCloudShadowLength",
    );
    expect(cloudResolveFragmentSource).toContain(
      "abs(clippedHistoryColor.a - spatialColor.a)",
    );
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = true;
    effects.cloudCoverage = 1.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -10000.0, 1000.0),
      orientation: {
        direction: new Cartesian3(0.0, 0.95, 0.3122499),
        up: new Cartesian3(0.0, -0.3122499, 0.95),
      },
    });
    await publishPlanarResources();
    // Isolate invalidation from the independently tested rendered sampling phase.
    effects._pipeline._uniformMap.u_cloudStbnSlice = () => 0.5 / 64;
    // The trace command owns a separate uniform map from the composition pass.
    effects._pipeline._resources.cloudCommand.uniformMap.u_cloudStbnSlice =
      () => 0.5 / 64;
    const validity = [];
    const resolveCommand = effects._pipeline._resources.cloudResolveCommand;
    const execute = resolveCommand.execute;
    spyOn(resolveCommand, "execute").and.callFake(function () {
      validity.push(effects._pipeline._cloudPass._historyValid);
      return execute.apply(this, arguments);
    });

    function readResolvedColor() {
      const pipeline = effects._pipeline;
      const framebufferManager =
        pipeline._cloudPass._historyReadIndex === 0
          ? pipeline._resources.cloudHistoryFramebuffer0
          : pipeline._resources.cloudHistoryFramebuffer1;
      const texture = framebufferManager.getColorTexture(0);
      const framebuffer = new Framebuffer({
        context: scene.context,
        colorTextures: [texture],
        destroyAttachments: false,
      });
      try {
        return Array.from(
          scene.context.readPixels({
            framebuffer,
            width: texture.width,
            height: texture.height,
          }),
        );
      } finally {
        framebuffer.destroy();
      }
    }

    scene.renderForSpecs();
    scene.renderForSpecs();
    expect(validity).toEqual([false, true]);

    for (const scale of [0.0, 1.0, 64.0]) {
      effects.cloudRadianceScale = scale;
      scene.renderForSpecs();
      const transition = readResolvedColor();
      expect(validity.at(-1)).toBe(false);
      expect(effects._pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
        "structured-compatibility",
      );
      effects._pipeline.invalidateCloudHistory();
      scene.renderForSpecs();
      const spatialOnly = readResolvedColor();
      expect(validity.at(-1)).toBe(false);
      expect(transition).toEqual(spatialOnly);
      scene.renderForSpecs();
      expect(validity.at(-1)).toBe(true);
      expect(readResolvedColor()).toEqual(spatialOnly);
      expect(effects._pipeline._cloudPass._historyDiagnostics.stationary).toBe(
        true,
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "exact-stationary-temporal",
      );
      expect(
        effects._pipeline._cloudPass._historyDiagnostics.compatibility,
      ).toBe("structured-full-attachments");
      if (scale === 0.0) {
        for (let offset = 0; offset < transition.length; offset += 4) {
          expect(decodeFloat16(transition[offset])).toBe(0.0);
          expect(decodeFloat16(transition[offset + 1])).toBe(0.0);
          expect(decodeFloat16(transition[offset + 2])).toBe(0.0);
        }
      }
    }

    disconnectControlledCloudMode();
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    scene.canvas.width = 16;
    scene.canvas.height = 8;
    effects.cloudQuality = "high";
    installSolidCloudTestTextures();
    effects.cloudTime = 0.0;
    const previousDestination = Cartesian3.fromDegrees(15.0, 45.0, 6000.0);
    const previousDirection = Cartesian3.normalize(
      Cartesian3.negate(previousDestination, new Cartesian3()),
      new Cartesian3(),
    );
    const previousRight = Cartesian3.normalize(
      Cartesian3.cross(previousDirection, Cartesian3.UNIT_Z, new Cartesian3()),
      new Cartesian3(),
    );
    const previousUp = Cartesian3.normalize(
      Cartesian3.cross(previousRight, previousDirection, new Cartesian3()),
      new Cartesian3(),
    );
    const fixedTime = JulianDate.fromIso8601("2026-06-21T10:30:00Z");
    const resources = effects._pipeline._resources;
    const productCloud = resources.cloudProgram;
    const productCloudLogarithmic = resources.cloudLogDepthProgram;
    // This controlled fixture switches to an orthographic, linear-depth view.
    // Prepare that resolve variant explicitly before replacing the producer.
    const productResolve =
      resources.cloudResolveProgram ??
      createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudResolveFragmentSource,
        true,
      );
    resources.cloudResolveProgram = productResolve;
    const productResolveLogarithmic = resources.cloudResolveLogDepthProgram;

    function historyManager() {
      return effects._pipeline._cloudPass._historyReadIndex === 0
        ? resources.cloudHistoryFramebuffer0
        : resources.cloudHistoryFramebuffer1;
    }

    function readResolvedPixel() {
      const manager = historyManager();
      const texture = manager.getColorTexture(0);
      const x = Math.floor(texture.width * 0.5);
      const y = Math.floor(texture.height * 0.5);
      return {
        x,
        y,
        color: readHalfTexturePixel(texture, x, y),
        distance: readHalfTexturePixel(manager.getColorTexture(1), x, y),
      };
    }

    function copyHistory(colorForPixel, distanceForPixel) {
      const manager = historyManager();
      for (let attachment = 0; attachment < 2; attachment++) {
        const texture = manager.getColorTexture(attachment);
        const values = new Uint16Array(texture.width * texture.height * 4);
        for (let y = 0; y < texture.height; y++) {
          for (let x = 0; x < texture.width; x++) {
            const value =
              attachment === 0
                ? colorForPixel(x, y, texture.width, texture.height)
                : distanceForPixel(x, y, texture.width, texture.height);
            const offset = (y * texture.width + x) * 4;
            values[offset] = encodeFloat16(value[0]);
            values[offset + 1] = encodeFloat16(value[1]);
            values[offset + 2] = encodeFloat16(value[2]);
            values[offset + 3] = encodeFloat16(value[3]);
          }
        }
        texture.copyFrom({
          source: {
            width: texture.width,
            height: texture.height,
            arrayBufferView: values,
          },
        });
      }
    }

    function cloudSentinelProgram(colorStatement, distance) {
      const source = cloudReplaySentinelFragmentSource
        .replace(
          "out_FragData_0 = vec4(0.125, 0.25, 0.5, 0.75);",
          colorStatement,
        )
        .replace(
          "vec4(0.0625, 0.1875, 0.375, 1.0)",
          `vec4(${distance.join(", ")})`,
        );
      return createEnvironmentEffectsProgramForSpecs(
        scene.context,
        source,
        true,
      );
    }

    function resetPreviousCamera(orthographic) {
      if (orthographic) {
        scene.camera.switchToOrthographicFrustum();
        scene.camera.frustum.width = 10000.0;
      } else {
        scene.camera.switchToPerspectiveFrustum();
      }
      scene.camera.setView({
        destination: previousDestination,
        orientation: { direction: previousDirection, up: previousUp },
      });
      effects.cloudTime = 0.0;
      effects._pipeline.invalidateCloudHistory("spec-semantic-history");
      // This fixture connects the controller directly, without ControllerHost.
      // Publish its fixed celestial time as well as the Scene render time.
      effects.update(scene, fixedTime);
      scene.renderForSpecs(fixedTime);
    }

    function beginPerspectiveMotion() {
      scene.camera.moveRight(100.0);
      scene.camera.lookRight(0.1);
      effects.cloudTime = 0.25;
    }

    const activePrograms = [];
    try {
      resetPreviousCamera(false);
      const stationarySlice = effects._pipeline._uniformMap.u_cloudStbnSlice();
      const stationaryReadIndex =
        effects._pipeline._cloudPass._historyReadIndex;
      scene.renderForSpecs(fixedTime);
      expect(effects._pipeline._uniformMap.u_cloudStbnSlice()).not.toBe(
        stationarySlice,
      );
      expect(effects._pipeline._cloudPass._historyReadIndex).not.toBe(
        stationaryReadIndex,
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.stationary).toBe(
        true,
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "exact-stationary-temporal",
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.weight).toBe(0.9);

      const cleanColor = [0.125, 0.25, 0.375, 0.75];
      const noisyColor = [0.5, 0.4375, 0.46875, 0.6875];
      const noisyProgram = cloudSentinelProgram(
        "bool outlier = all(equal(ivec2(gl_FragCoord.xy), ivec2(9, 5))); out_FragData_0 = outlier ? vec4(0.5, 0.4375, 0.46875, 0.6875) : vec4(0.125, 0.25, 0.375, 0.75);",
        [0.025, 0.0245, 1.0, 1.0],
      );
      const extremaOnlySource = cloudResolveFragmentSource.replace(
        /sceneGISCloudVarianceClip\(\s*historyColor,[\s\S]*?spatialColorMaximum\)/,
        "clamp(historyColor, spatialColorMinimum, spatialColorMaximum)",
      );
      expect(extremaOnlySource).not.toBe(cloudResolveFragmentSource);
      const extremaOnlyProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        extremaOnlySource,
        true,
      );
      const clippedProbeSource = cloudResolveFragmentSource.replace(
        "bool previousValid;",
        "out_FragData_0 = clippedHistoryColor; out_FragData_1 = spatialDistance; return; bool previousValid;",
      );
      expect(clippedProbeSource).not.toBe(cloudResolveFragmentSource);
      const clippedProbeProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        clippedProbeSource,
        true,
      );
      activePrograms.push(
        noisyProgram,
        extremaOnlyProgram,
        clippedProbeProgram,
      );
      resources.cloudProgram = noisyProgram;
      resources.cloudLogDepthProgram = noisyProgram;
      resetPreviousCamera(false);
      const noisySpatial = readResolvedPixel();
      copyHistory(
        () => noisyColor,
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      const varianceResolved = readResolvedPixel();

      resources.cloudResolveProgram = clippedProbeProgram;
      resources.cloudResolveLogDepthProgram = clippedProbeProgram;
      copyHistory(
        () => noisyColor,
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      const varianceClipped = readResolvedPixel();
      const independentFraction = (1.0 + Math.sqrt(8.0)) / 9.0;
      for (let channel = 0; channel < 4; channel++) {
        const expected =
          cleanColor[channel] +
          (noisyColor[channel] - cleanColor[channel]) * independentFraction;
        expect(varianceClipped.color[channel]).toEqualEpsilon(expected, 0.0005);
        expect(varianceResolved.color[channel]).toEqualEpsilon(
          noisySpatial.color[channel] * 0.1 + expected * 0.9,
          0.0005,
        );
      }
      expect(varianceResolved.distance).toEqual(noisySpatial.distance);

      resources.cloudResolveProgram = extremaOnlyProgram;
      resources.cloudResolveLogDepthProgram = extremaOnlyProgram;
      copyHistory(
        () => noisyColor,
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      const extremaResolved = readResolvedPixel();
      const varianceError = Math.abs(varianceResolved.color[0] - cleanColor[0]);
      const extremaError = Math.abs(extremaResolved.color[0] - cleanColor[0]);
      expect(varianceError).toBeLessThan(extremaError);

      const uniformProgram = cloudSentinelProgram(
        "out_FragData_0 = vec4(0.125, 0.25, 0.375, 0.75);",
        [0.025, 0.0245, 1.0, 1.0],
      );
      activePrograms.push(uniformProgram);
      resources.cloudProgram = uniformProgram;
      resources.cloudLogDepthProgram = uniformProgram;
      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;
      resetPreviousCamera(false);
      const uniformSpatial = readResolvedPixel();
      copyHistory(
        () => cleanColor,
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      expect(readResolvedPixel()).toEqual(uniformSpatial);

      const constantAlphaProgram = cloudSentinelProgram(
        "float value = 0.125 + 0.125 * mod(floor(gl_FragCoord.x), 3.0); out_FragData_0 = vec4(vec3(value), 0.75);",
        [0.025, 0.0245, 1.0, 1.0],
      );
      activePrograms.push(constantAlphaProgram);
      resources.cloudProgram = constantAlphaProgram;
      resources.cloudLogDepthProgram = constantAlphaProgram;
      resetPreviousCamera(false);
      const constantAlphaSpatial = readResolvedPixel();
      copyHistory(
        () => [0.3125, 0.3125, 0.3125, 0.75048828125],
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      const constantAlphaResolved = readResolvedPixel();
      for (let channel = 0; channel < 3; channel++) {
        expect(constantAlphaResolved.color[channel]).toEqualEpsilon(
          constantAlphaSpatial.color[channel] * 0.1 + 0.3125 * 0.9,
          0.0005,
        );
      }
      resources.cloudResolveProgram = clippedProbeProgram;
      resources.cloudResolveLogDepthProgram = clippedProbeProgram;
      copyHistory(
        () => [0.3125, 0.3125, 0.3125, 0.75048828125],
        () => [0.025, 0.0245, 1.0, 1.0],
      );
      scene.renderForSpecs(fixedTime);
      expect(readResolvedPixel().color).toEqual([0.3125, 0.3125, 0.3125, 0.75]);
      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;

      // A cloud/clear silhouette retains bounded transparent history only
      // where the current neighborhood still supports a cloud anchor.
      const edgeProgram = cloudSentinelProgram(
        "out_FragData_0 = gl_FragCoord.x < 8.0 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.125, 0.25, 0.375, 0.75);",
        [0.025, 0.0245, 1.0, "step(8.0, gl_FragCoord.x)"],
      );
      activePrograms.push(edgeProgram);
      resources.cloudProgram = edgeProgram;
      resources.cloudLogDepthProgram = edgeProgram;
      resetPreviousCamera(false);
      const edgeSpatial = readResolvedPixel();
      const clearSpatial = readHalfTexturePixel(
        historyManager().getColorTexture(0),
        6,
        4,
      );
      expect(clearSpatial.slice(0, 3)).toEqual([0.0, 0.0, 0.0]);
      copyHistory(
        () => [0.0, 0.0, 0.0, 1.0],
        () => [0.0, 0.0, 1.0, 0.0],
      );
      scene.renderForSpecs(fixedTime);
      const edgeResolved = readResolvedPixel().color;
      expect(edgeResolved[0]).toBeLessThan(edgeSpatial.color[0]);
      expect(edgeResolved[3]).toBeGreaterThan(edgeSpatial.color[3]);
      expect(
        readHalfTexturePixel(historyManager().getColorTexture(0), 6, 4),
      ).toEqual(clearSpatial);
      console.info("A12 variance clipping", {
        clipped: varianceClipped.color,
        varianceError,
        extremaError,
      });

      const currentProgram = cloudSentinelProgram(
        "float stripe = step(1.0, mod(floor(gl_FragCoord.x), 2.0)); out_FragData_0 = vec4(mix(vec3(0.125), vec3(0.25), stripe), 0.75);",
        [0.025, 0.0245, 1.0, 1.0],
      );
      activePrograms.push(currentProgram);
      resources.cloudProgram = currentProgram;
      resources.cloudLogDepthProgram = currentProgram;
      resetPreviousCamera(false);
      beginPerspectiveMotion();
      const probeSource = cloudResolveFragmentSource.replace(
        "historyWeight *= reprojectedPositionValid ? 1.0 : 0.0;",
        "vec3 probePreviousOrigin; vec3 probePreviousDirection; sceneGISCloudResolveRay(historyCoordinates, u_cloudPreviousPerspective, u_cloudPreviousFrustum, vec3(0.0), u_cloudPreviousCameraDirection, u_cloudPreviousCameraRight, u_cloudPreviousCameraUp, probePreviousOrigin, probePreviousDirection); vec3 probeSemanticDistances = vec3(dot(currentMeanAnchor - probePreviousOrigin, probePreviousDirection), dot(currentFrontAnchor - probePreviousOrigin, probePreviousDirection), dot(currentSceneAnchor - probePreviousOrigin, probePreviousDirection)) / SCENEGIS_CLOUD_DISTANCE_ENCODING; out_FragData_0 = vec4(historyCoordinates, probeSemanticDistances.xy); out_FragData_1 = vec4(probeSemanticDistances.z, reprojectedPositionValid ? 1.0 : 0.0, v_textureCoordinates); return;",
      );
      expect(probeSource).not.toBe(cloudResolveFragmentSource);
      const probeProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        probeSource,
        true,
      );
      activePrograms.push(probeProgram);
      resources.cloudResolveProgram = probeProgram;
      resources.cloudResolveLogDepthProgram = probeProgram;
      scene.renderForSpecs(fixedTime);
      const probe = readResolvedPixel();
      expect(probe.color[0]).toBeGreaterThan(0.0);
      expect(probe.color[0]).toBeLessThan(1.0);
      expect(probe.color[1]).toBeGreaterThan(0.0);
      expect(probe.color[1]).toBeLessThan(1.0);
      expect(Math.abs(probe.color[0] - probe.distance[2])).toBeGreaterThan(
        1.0e-4,
      );
      expect(probe.color[2]).toBeGreaterThan(0.0);
      expect(probe.color[3]).toBeGreaterThan(0.0);
      expect(probe.distance[1]).toBe(1.0);
      const semanticDistances = [
        probe.color[2],
        probe.color[3],
        probe.distance[0],
      ];
      const historyDistanceTexture = historyManager().getColorTexture(1);
      const projectedTexelX = Math.min(
        historyDistanceTexture.width - 1,
        Math.floor(probe.color[0] * historyDistanceTexture.width),
      );
      const currentTexelX = Math.min(
        historyDistanceTexture.width - 1,
        Math.floor(probe.distance[2] * historyDistanceTexture.width),
      );
      expect(projectedTexelX).not.toBe(currentTexelX);
      const projectedTexelCenter =
        (projectedTexelX + 0.5) / historyDistanceTexture.width;
      function semanticDistanceForPixel(x, width, packedAlpha) {
        const coordinate = (x + 0.5) / width;
        const delta = coordinate - projectedTexelCenter;
        return [
          semanticDistances[0] + 0.002 * delta,
          semanticDistances[1] - 0.002 * delta,
          // Clear depth is a class sentinel, not a reprojected surface point.
          1.0,
          packedAlpha,
        ];
      }
      expect(
        Math.abs(
          semanticDistanceForPixel(
            projectedTexelX,
            historyDistanceTexture.width,
            1.0,
          )[0] -
            semanticDistanceForPixel(
              currentTexelX,
              historyDistanceTexture.width,
              1.0,
            )[0],
        ) * 200000.0,
      ).toBeGreaterThan(16.0);

      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;
      resetPreviousCamera(false);
      beginPerspectiveMotion();
      copyHistory(
        function () {
          return [0.5, 0.5, 0.5, 0.75];
        },
        function (x, y, width) {
          return semanticDistanceForPixel(x, width, 0.75);
        },
      );
      scene.renderForSpecs(fixedTime);
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "continuous-reprojected",
      );
      const clampedHistory = readResolvedPixel();
      expect(clampedHistory.color[0]).toBeLessThanOrEqual(0.2501);
      expect(clampedHistory.color[1]).toBeLessThanOrEqual(0.2501);
      expect(clampedHistory.color[2]).toBeLessThanOrEqual(0.2501);
      expect(clampedHistory.distance[3]).toBe(1.0);
      effects._pipeline.invalidateCloudHistory("spec-current-metadata");
      scene.renderForSpecs(fixedTime);
      expect(clampedHistory.distance.slice(0, 3)).toEqual(
        readResolvedPixel().distance.slice(0, 3),
      );
      expect(clampedHistory.distance[2]).toBe(1.0);

      const secondCurrentProgram = cloudSentinelProgram(
        "float stripe = step(1.0, mod(floor(gl_FragCoord.x), 2.0)); out_FragData_0 = vec4(mix(vec3(0.15), vec3(0.275), stripe), 0.75);",
        [0.025, 0.0245, 1.0, 1.0],
      );
      activePrograms.push(secondCurrentProgram);
      resources.cloudProgram = secondCurrentProgram;
      resources.cloudLogDepthProgram = secondCurrentProgram;
      scene.camera.moveRight(100.0);
      scene.camera.lookRight(0.1);
      effects.cloudTime = 0.26;
      scene.renderForSpecs(fixedTime);
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "continuous-reprojected",
      );
      const secondTransition = readResolvedPixel();
      expect(secondTransition.distance[2]).toBe(1.0);

      effects._pipeline.invalidateCloudHistory("spec-spatial-baseline");
      scene.renderForSpecs(fixedTime);
      const spatialOnly = readResolvedPixel();
      expect(secondTransition.distance.slice(0, 3)).toEqual(
        spatialOnly.distance.slice(0, 3),
      );
      expect(secondTransition.color).not.toEqual(spatialOnly.color);

      resetPreviousCamera(false);
      beginPerspectiveMotion();
      copyHistory(
        function (x, y, width) {
          const value = 0.125 + (0.125 * x) / Math.max(width - 1, 1);
          return [value, value, value, 0.75];
        },
        function (x, y, width) {
          return semanticDistanceForPixel(x, width, 1.0);
        },
      );
      scene.renderForSpecs(fixedTime);
      const reprojected = readResolvedPixel();

      const sameUvSource = cloudResolveFragmentSource.replace(
        /(reprojectedPositionValid = sceneGISCloudHistoryCoordinates\([\s\S]*?currentSceneAnchor\);)/,
        "$1 historyCoordinates = v_textureCoordinates;",
      );
      expect(sameUvSource).not.toBe(cloudResolveFragmentSource);
      const sameUvProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        sameUvSource,
        true,
      );
      activePrograms.push(sameUvProgram);
      resetPreviousCamera(false);
      beginPerspectiveMotion();
      copyHistory(
        function (x, y, width) {
          const value = 0.125 + (0.125 * x) / Math.max(width - 1, 1);
          return [value, value, value, 0.75];
        },
        function (x, y, width) {
          return semanticDistanceForPixel(x, width, 1.0);
        },
      );
      resources.cloudResolveProgram = sameUvProgram;
      resources.cloudResolveLogDepthProgram = sameUvProgram;
      scene.renderForSpecs(fixedTime);
      expect(readResolvedPixel().color).not.toEqual(reprojected.color);

      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;
      resetPreviousCamera(false);
      scene.camera.moveRight(30000.0);
      scene.renderForSpecs(fixedTime);
      expect(effects._pipeline._cloudPass._historyDiagnostics.mode).toBe(
        "camera-cut-spatial-only",
      );
      expect(effects._pipeline._cloudPass._historyDiagnostics.resetReason).toBe(
        "camera-translation",
      );

      const invalidProgram = cloudSentinelProgram(
        "out_FragData_0 = vec4(0.0);",
        [0.0, 0.0, 0.0, 102.0 / 2048.0],
      );
      activePrograms.push(invalidProgram);
      resources.cloudProgram = invalidProgram;
      resources.cloudLogDepthProgram = invalidProgram;
      resetPreviousCamera(true);
      copyHistory(
        function () {
          return [0.0, 0.0, 0.0, 1.0];
        },
        function (x) {
          return [0.0, 0.0, 1.0, (100.0 + (x % 5)) / 2048.0];
        },
      );
      scene.camera.moveRight(500.0);
      scene.renderForSpecs(fixedTime);
      const orthographicProduct = readResolvedPixel();

      resetPreviousCamera(true);
      copyHistory(
        function () {
          return [0.0, 0.0, 0.0, 1.0];
        },
        function (x) {
          return [0.0, 0.0, 1.0, (100.0 + (x % 5)) / 2048.0];
        },
      );
      resources.cloudResolveProgram = sameUvProgram;
      resources.cloudResolveLogDepthProgram = sameUvProgram;
      scene.camera.moveRight(500.0);
      scene.renderForSpecs(fixedTime);
      expect(readResolvedPixel().distance).not.toEqual(
        orthographicProduct.distance,
      );

      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;
      resetPreviousCamera(true);
      copyHistory(
        function () {
          return [0.0, 0.0, 0.0, 1.0];
        },
        function () {
          return [0.0, 0.0, 0.25, 100.0 / 2048.0];
        },
      );
      scene.camera.moveRight(500.0);
      scene.renderForSpecs(fixedTime);
      expect(Math.round(readResolvedPixel().distance[3] * 2048.0)).toBe(102);
    } finally {
      resources.cloudProgram = productCloud;
      resources.cloudLogDepthProgram = productCloudLogarithmic;
      resources.cloudResolveProgram = productResolve;
      resources.cloudResolveLogDepthProgram = productResolveLogarithmic;
      for (const program of activePrograms) {
        program.destroy();
      }
      disconnectControlledCloudMode();
    }
    // Both physical-sky variants can compile beyond Jasmine's default timeout.
  }, 120000);

  it("calibrates only intrinsic raw cloud MRT radiance across both worlds", async function () {
    function alphaBits(color) {
      const result = [];
      for (let offset = 3; offset < color.length; offset += 4) {
        result.push(color[offset]);
      }
      return result;
    }

    function expectFiniteEncodedAttachments(capture, context) {
      for (let offset = 0; offset < capture.color.length; offset += 4) {
        const pixel = offset / 4;
        for (let channel = 0; channel < 4; channel++) {
          const value = decodeFloat16(capture.color[offset + channel]);
          expect(Number.isFinite(value))
            .withContext(`${context}/color pixel=${pixel} channel=${channel}`)
            .toBe(true);
          if (channel < 3) {
            expect(Math.abs(value))
              .withContext(
                `${context}/RGB guard pixel=${pixel} channel=${channel}`,
              )
              .toBeLessThan(65504.0);
          } else {
            expect(value)
              .withContext(`${context}/alpha lower pixel=${pixel}`)
              .toBeGreaterThanOrEqual(0.0);
            expect(value)
              .withContext(`${context}/alpha upper pixel=${pixel}`)
              .toBeLessThanOrEqual(1.0);
          }
        }
        for (let channel = 0; channel < 4; channel++) {
          const value = decodeFloat16(capture.distance[offset + channel]);
          expect(Number.isFinite(value))
            .withContext(
              `${context}/distance pixel=${pixel} channel=${channel}`,
            )
            .toBe(true);
          expect(value)
            .withContext(
              `${context}/distance lower pixel=${pixel} channel=${channel}`,
            )
            .toBeGreaterThanOrEqual(0.0);
          expect(value)
            .withContext(
              `${context}/distance upper pixel=${pixel} channel=${channel}`,
            )
            .toBeLessThanOrEqual(1.0);
          if (channel === 3) {
            expect(value === 0.0 || value === 1.0)
              .withContext(`${context}/validity pixel=${pixel}`)
              .toBe(true);
          }
        }
      }
    }

    function captureIncidentInputs() {
      const uniformMap = effects._pipeline._uniformMap;
      const sunDirection = uniformMap.u_sunDirection();
      return {
        transmittance: uniformMap.u_transmittanceTexture(),
        scattering: uniformMap.u_scatteringTexture(),
        irradiance: uniformMap.u_irradianceTexture(),
        sunDirection: [sunDirection.x, sunDirection.y, sunDirection.z],
      };
    }

    function expectIncidentInputsUnchanged(before, context) {
      const after = captureIncidentInputs();
      expect(after.transmittance)
        .withContext(`${context}/transmittance`)
        .toBe(before.transmittance);
      expect(after.scattering)
        .withContext(`${context}/scattering`)
        .toBe(before.scattering);
      expect(after.irradiance)
        .withContext(`${context}/irradiance`)
        .toBe(before.irradiance);
      expect(after.sunDirection)
        .withContext(`${context}/sun direction`)
        .toEqual(before.sunDirection);
    }

    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      installControlledCloudTestTextures(mode, false);
      scene.canvas.width = 8;
      scene.canvas.height = 4;
      try {
        for (const logarithmicDepth of [false, true]) {
          const captures = {};
          renderControlledCloudSample(mode, 0.0, false, logarithmicDepth);
          const incidentInputs = captureIncidentInputs();
          const backgroundScale = effects.backgroundRadianceScale;
          const aerialScale = effects.aerialRadianceScale;
          for (const scale of [0.0, 1.0, 48.0]) {
            effects.cloudRadianceScale = scale;
            const sample = renderControlledCloudSample(
              mode,
              0.0,
              false,
              logarithmicDepth,
            );
            const resources = effects._pipeline._resources;
            expect(resources.cloudCommand.shaderProgram)
              .withContext(`${mode}/${logarithmicDepth}/program`)
              .toBe(
                scene.frameState.useLogDepth
                  ? resources.cloudLogDepthProgram
                  : resources.cloudProgram,
              );
            captures[scale] = sample.liveRaw;
            expectIncidentInputsUnchanged(
              incidentInputs,
              `${mode}/${logarithmicDepth}/scale=${scale}`,
            );
            expect(effects.backgroundRadianceScale).toBe(backgroundScale);
            expect(effects.aerialRadianceScale).toBe(aerialScale);
          }

          const zero = captures[0.0];
          const reference = captures[1.0];
          const calibrated = captures[48.0];
          for (const scale of [0.0, 1.0, 48.0]) {
            expectFiniteEncodedAttachments(
              captures[scale],
              `${mode}/${logarithmicDepth}/scale=${scale}`,
            );
          }
          expect(alphaBits(zero.color))
            .withContext(`${mode}/${logarithmicDepth}/zero alpha`)
            .toEqual(alphaBits(reference.color));
          expect(alphaBits(calibrated.color))
            .withContext(`${mode}/${logarithmicDepth}/calibrated alpha`)
            .toEqual(alphaBits(reference.color));
          expect(zero.distance)
            .withContext(`${mode}/${logarithmicDepth}/zero distances`)
            .toEqual(reference.distance);
          expect(calibrated.distance)
            .withContext(`${mode}/${logarithmicDepth}/calibrated distances`)
            .toEqual(reference.distance);

          let activeChannels = 0;
          for (let offset = 0; offset < reference.color.length; offset += 4) {
            for (let channel = 0; channel < 3; channel++) {
              const zeroValue = decodeFloat16(zero.color[offset + channel]);
              const referenceValue = decodeFloat16(
                reference.color[offset + channel],
              );
              const calibratedValue = decodeFloat16(
                calibrated.color[offset + channel],
              );
              const context = `${mode}/${logarithmicDepth}/pixel=${
                offset / 4
              }/channel=${channel}`;
              expect(zeroValue).withContext(`${context}/zero`).toBe(0.0);
              expect(Number.isFinite(referenceValue))
                .withContext(`${context}/reference finite`)
                .toBe(true);
              expect(Number.isFinite(calibratedValue))
                .withContext(`${context}/calibrated finite`)
                .toBe(true);
              expect(Math.abs(calibratedValue))
                .withContext(`${context}/RGBA16F guard`)
                .toBeLessThan(65504.0);
              if (referenceValue !== 0.0) {
                activeChannels++;
                const expected = referenceValue * 48.0;
                const tolerance = Math.max(0.00025, Math.abs(expected) * 0.005);
                expect(Math.abs(calibratedValue - expected))
                  .withContext(`${context}/48x`)
                  .toBeLessThanOrEqual(tolerance);
              } else {
                expect(calibratedValue)
                  .withContext(`${context}/inactive`)
                  .toBe(0.0);
              }
            }
          }
          expect(activeChannels)
            .withContext(`${mode}/${logarithmicDepth}/active channels`)
            .toBeGreaterThan(0);

          effects.cloudRadianceScale = 48.0;
          const isolatedBaseline = renderControlledCloudSample(
            mode,
            0.0,
            false,
            logarithmicDepth,
          ).liveRaw;
          const isolatedInputs = captureIncidentInputs();
          effects.backgroundRadianceScale = 3.0;
          effects.aerialRadianceScale = 0.5;
          const isolatedCalibration = renderControlledCloudSample(
            mode,
            0.0,
            false,
            logarithmicDepth,
          ).liveRaw;
          for (
            let offset = 0;
            offset < isolatedBaseline.color.length;
            offset += 4
          ) {
            for (let channel = 0; channel < 3; channel++) {
              const baselineValue = decodeFloat16(
                isolatedBaseline.color[offset + channel],
              );
              const calibratedValue = decodeFloat16(
                isolatedCalibration.color[offset + channel],
              );
              const expected = baselineValue * (3.0 / backgroundScale);
              expect(Math.abs(calibratedValue - expected))
                .withContext(
                  `${mode}/${logarithmicDepth}/background domain pixel=${
                    offset / 4
                  } channel=${channel}`,
                )
                .toBeLessThanOrEqual(
                  Math.max(0.00025, Math.abs(expected) * 0.005),
                );
            }
          }
          expect(alphaBits(isolatedCalibration.color)).toEqual(
            alphaBits(isolatedBaseline.color),
          );
          expect(isolatedCalibration.distance)
            .withContext(`${mode}/${logarithmicDepth}/distance isolation`)
            .toEqual(isolatedBaseline.distance);
          expectIncidentInputsUnchanged(
            isolatedInputs,
            `${mode}/${logarithmicDepth}/public calibration isolation`,
          );
          expect(effects.cloudRadianceScale).toBe(48.0);
          expect(effects.backgroundRadianceScale).toBe(3.0);
          expect(effects.aerialRadianceScale).toBe(0.5);
          effects.backgroundRadianceScale = backgroundScale;
          effects.aerialRadianceScale = aerialScale;
        }
      } finally {
        disconnectControlledCloudMode();
      }
    }
  });

  it("matches reference-audited cloud lighting on the actual GPU", async function () {
    function henyeyGreenstein(anisotropy, cosineTheta) {
      const anisotropySquared = anisotropy * anisotropy;
      return (
        (1.0 - anisotropySquared) /
        (4.0 * Math.PI) /
        Math.pow(
          Math.max(
            1.0 +
              anisotropySquared -
              2.0 * anisotropy * Math.min(Math.max(cosineTheta, -1.0), 1.0),
            1.0e-4,
          ),
          1.5,
        )
      );
    }

    function dualPhase(cosineTheta, phaseAttenuation) {
      return (
        0.5 *
        (henyeyGreenstein(0.7 * phaseAttenuation, cosineTheta) +
          henyeyGreenstein(-0.2 * phaseAttenuation, cosineTheta))
      );
    }

    function solarScattering(sun, opticalDepth, cosineTheta) {
      const result = [0.0, 0.0, 0.0];
      let contribution = 1.0;
      let extinctionAttenuation = 1.0;
      let phaseAttenuation = 1.0;
      for (let octave = 0; octave < 8; octave++) {
        const weight =
          contribution *
          Math.exp(-opticalDepth * extinctionAttenuation) *
          dualPhase(cosineTheta, phaseAttenuation);
        for (let channel = 0; channel < 3; channel++) {
          result[channel] += sun[channel] * weight;
        }
        contribution *= 0.5;
        extinctionAttenuation *= 0.5;
        phaseAttenuation *= 0.5;
      }
      return result;
    }

    function lightingReference(incident, sample) {
      const solarIrradiance = [1.474, 1.8504, 1.91198];
      incident = {
        sun: incident.sun.map((value, c) => value * solarIrradiance[c]),
        sky: incident.sky.map((value, c) => value * solarIrradiance[c]),
      };
      const solar = solarScattering(
        incident.sun,
        sample.opticalDepth,
        sample.viewCosine,
      );
      const sky = incident.sky.map(
        (value) => value * sample.heightGradient * (1.0 / (4.0 * Math.PI)),
      );
      const powder = 1.0 - 0.8 * Math.exp(-sample.localExtinction * 150.0);
      const total = solar.map(
        (value, channel) => (value + sky[channel]) * powder,
      );
      return { solar, sky, powder, total };
    }

    function expectVectorNear(actual, expected, context) {
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(actual[channel] - expected[channel]))
          .withContext(`${context}/${channel}`)
          .toBeLessThanOrEqual(
            Math.max(0.002, Math.abs(expected[channel]) * 0.003),
          );
      }
    }

    const reports = {};
    const combinedIncident = {
      sun: [0.8, 0.7, 0.6],
      sky: [0.1, 0.12, 0.16],
    };
    const samples = [
      {
        name: "backwardTop",
        heightFraction: "1.0",
        heightGradient: "1.0",
        opticalDepth: "0.15",
        viewCosine: "-1.0",
        localExtinction: "0.00001",
      },
      {
        name: "sideTop",
        heightFraction: "1.0",
        heightGradient: "1.0",
        opticalDepth: "0.15",
        viewCosine: "0.0",
        localExtinction: "0.0001",
      },
      {
        name: "forwardTop",
        heightFraction: "1.0",
        heightGradient: "1.0",
        opticalDepth: "0.15",
        viewCosine: "1.0",
        localExtinction: "0.001",
      },
      {
        name: "sideMiddle",
        heightFraction: "0.5",
        heightGradient: "0.75",
        opticalDepth: "1.2",
        viewCosine: "0.0",
        localExtinction: "0.001",
      },
      {
        name: "sideUnderside",
        heightFraction: "0.0",
        heightGradient: "0.5",
        opticalDepth: "4.0",
        viewCosine: "0.0",
        localExtinction: "0.01",
      },
      {
        name: "powderLow",
        heightFraction: "0.5",
        heightGradient: "0.75",
        opticalDepth: "1.2",
        viewCosine: "0.0",
        localExtinction: "0.00001",
      },
      {
        name: "powderMiddleLow",
        heightFraction: "0.5",
        heightGradient: "0.75",
        opticalDepth: "1.2",
        viewCosine: "0.0",
        localExtinction: "0.0001",
      },
      {
        name: "powderHigh",
        heightFraction: "0.5",
        heightGradient: "0.75",
        opticalDepth: "1.2",
        viewCosine: "0.0",
        localExtinction: "0.01",
      },
    ];

    // Globe physical A2 Sun/sky/ground units are covered by the adjacent
    // reference-derived core fixture. This matrix validates Planar physical
    // incident units and the shared scattering equations.
    for (const mode of ["planar"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      scene.canvas.width = 512;
      scene.canvas.height = 4;
      effects.cloudPreset = "cumulus";
      installControlledCloudTestTextures(mode, false);

      const angular = {};
      for (const phaseAttenuation of ["1.0", "0.5", "0.25", "0.125"]) {
        const result = renderCloudAngularPhaseProbe(mode, phaseAttenuation);
        angular[phaseAttenuation] = result;
        expect(Number.isFinite(result.integral))
          .withContext(`${mode}/phase/${phaseAttenuation}`)
          .toBe(true);
        expect(Math.abs(result.integral - 1.0))
          .withContext(`${mode}/phase integral/${phaseAttenuation}`)
          .toBeLessThanOrEqual(0.01);
        expect(result.minimum)
          .withContext(`${mode}/phase nonnegative/${phaseAttenuation}`)
          .toBeGreaterThanOrEqual(0.0);
      }
      expect(angular["1.0"].forward)
        .withContext(`${mode}/dual-HG forward peak`)
        .toBeGreaterThan(angular["1.0"].side);
      expect(angular["1.0"].backward)
        .withContext(`${mode}/dual-HG backward lobe`)
        .toBeGreaterThan(angular["1.0"].side);

      installControlledAtmosphereTextures(mode, combinedIncident);
      const componentMatrix = {};
      for (const sample of samples) {
        const gpu = renderCloudLightingComponentProbe(mode, sample);
        const cpu = lightingReference(
          combinedIncident,
          Object.fromEntries(
            Object.entries(sample).map(([key, value]) => [
              key,
              key === "name" ? value : Number(value),
            ]),
          ),
        );
        componentMatrix[sample.name] = gpu;
        expectVectorNear(gpu.solar, cpu.solar, `${mode}/${sample.name}/solar`);
        expectVectorNear(gpu.sky, cpu.sky, `${mode}/${sample.name}/sky`);
        expect(Math.abs(gpu.powder - cpu.powder))
          .withContext(`${mode}/${sample.name}/powder`)
          .toBeLessThanOrEqual(0.002);
        expectVectorNear(gpu.total, cpu.total, `${mode}/${sample.name}/total`);
        expectVectorNear(
          gpu.unpowdered,
          gpu.solar.map((value, channel) => value + gpu.sky[channel]),
          `${mode}/${sample.name}/component sum`,
        );
      }

      const powderValues = [
        componentMatrix.powderLow.powder,
        componentMatrix.powderMiddleLow.powder,
        componentMatrix.forwardTop.powder,
        componentMatrix.powderHigh.powder,
      ];
      expect(powderValues[0])
        .withContext(`${mode}/powder baseline`)
        .toBeGreaterThanOrEqual(0.2);
      expect(powderValues.at(-1))
        .withContext(`${mode}/powder dense limit`)
        .toBeGreaterThan(0.8);
      for (let index = 1; index < powderValues.length; index++) {
        expect(powderValues[index])
          .withContext(`${mode}/powder monotone/${index}`)
          .toBeGreaterThan(powderValues[index - 1]);
      }

      const separationSample = samples.find(
        (sample) => sample.name === "sideMiddle",
      );
      const incidents = {
        sunOnly: { sun: combinedIncident.sun, sky: [0.0, 0.0, 0.0] },
        skyOnly: { sun: [0.0, 0.0, 0.0], sky: combinedIncident.sky },
        combined: combinedIncident,
      };
      const separated = {};
      for (const [name, incident] of Object.entries(incidents)) {
        installControlledAtmosphereTextures(mode, incident);
        separated[name] = renderCloudLightingComponentProbe(
          mode,
          separationSample,
        );
      }
      expectVectorNear(
        separated.combined.solar,
        separated.sunOnly.solar,
        `${mode}/incident solar separation`,
      );
      expectVectorNear(
        separated.combined.sky,
        separated.skyOnly.sky,
        `${mode}/incident sky separation`,
      );
      expect(separated.sunOnly.sky.every((value) => value <= 0.001))
        .withContext(`${mode}/sun-only sky zero`)
        .toBe(true);
      expect(separated.skyOnly.solar.every((value) => value <= 0.001))
        .withContext(`${mode}/sky-only solar zero`)
        .toBe(true);

      const overfilledSkySource = cloudSource.replace(
        "skyIrradiance *\n        (1.0 / (4.0 * czm_pi)) * heightGradient",
        "skyIrradiance / czm_pi",
      );
      const isotropicHigherOrdersSource = cloudSource.replace(
        "sceneGISCloudDualPhase(cosineTheta, phaseAttenuation);",
        "(octave == 0 ? sceneGISCloudDualPhase(cosineTheta, phaseAttenuation) : (1.0 / (4.0 * czm_pi)));",
      );
      const sunPathPowderSource = cloudSource.replace(
        "localPowder = sceneGISCloudLocalPowder(localExtinction);",
        "localPowder = 1.0 + (1.0 - exp(-sunOpticalDepth));",
      );
      for (const [name, mutation] of Object.entries({
        overfilledSkySource,
        isotropicHigherOrdersSource,
        sunPathPowderSource,
      })) {
        expect(mutation).withContext(`${name}/applied`).not.toBe(cloudSource);
      }

      installControlledAtmosphereTextures(mode, combinedIncident);
      const overfilledSky = renderCloudLightingComponentProbe(
        mode,
        separationSample,
        overfilledSkySource,
      );
      expect(overfilledSky.sky[1])
        .withContext(`${mode}/overfilled sky mutation rejected`)
        .toBeGreaterThan(componentMatrix.sideMiddle.sky[1] * 4.0);
      const isotropicHigherOrders = renderCloudLightingComponentProbe(
        mode,
        samples.find((sample) => sample.name === "forwardTop"),
        isotropicHigherOrdersSource,
      );
      expect(
        Math.abs(
          isotropicHigherOrders.solar[1] - componentMatrix.forwardTop.solar[1],
        ),
      )
        .withContext(`${mode}/isotropic higher orders mutation rejected`)
        .toBeGreaterThan(0.01);
      const sunPathPowder = renderCloudLightingComponentProbe(
        mode,
        separationSample,
        sunPathPowderSource,
      );
      expect(sunPathPowder.powder)
        .withContext(`${mode}/Sun-path powder mutation rejected`)
        .toBeGreaterThan(1.0);

      installControlledAtmosphereTextures(mode, combinedIncident);
      const product = renderControlledCloudSample(mode, 0.0, false, false);
      const opacity = 1.0 - product.liveColor[3];
      reports[mode] = {
        angular,
        componentMatrix,
        separated,
        mutations: {
          overfilledSky,
          isotropicHigherOrders,
          sunPathPowder,
        },
        densityIntegral: -Math.log(product.liveColor[3]) / 0.001,
        cloudMrtSource: product.liveColor
          .slice(0, 3)
          .map((value) => value / Math.max(opacity, 1.0e-8)),
      };
      disconnectControlledCloudMode();
    }

    for (const [mode, report] of Object.entries(reports)) {
      expect(Number.isFinite(report.densityIntegral))
        .withContext(`${mode}/integrated density finite`)
        .toBe(true);
      expect(report.densityIntegral)
        .withContext(`${mode}/integrated density nonnegative`)
        .toBeGreaterThanOrEqual(0.0);
      expect(report.cloudMrtSource.every(Number.isFinite))
        .withContext(`${mode}/integrated source finite`)
        .toBe(true);
    }
  });
  it("matches the reference-derived Globe cloud core on the actual GPU", async function () {
    const uniformHeightCoverageSource = globeCloudSource.replace(
      /float sceneGISGlobeCloudShapeAltering\([\s\S]*?\n\}/,
      `float sceneGISGlobeCloudShapeAltering(
    float heightFraction,
    float bias)
{
    return 1.0;
}`,
    );
    const normalizedCoefficientSource = uniformHeightCoverageSource.replace(
      "density * densityScales *",
      "density * clamp(densityScales / 0.2, 0.0, 1.0) *",
    );
    const customSecondaryScheduleSource = cloudSource.replace(
      "int referenceSunSteps = sunSteps >= 3 ? 2 : 1;",
      "int referenceSunSteps = sunSteps;",
    );
    expect(uniformHeightCoverageSource).not.toBe(globeCloudSource);
    expect(normalizedCoefficientSource).not.toBe(uniformHeightCoverageSource);
    expect(customSecondaryScheduleSource).not.toBe(cloudSource);
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    try {
      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 1.0;
      effects.cloudDensity = 1.0;
      scene.canvas.width = 64;
      scene.canvas.height = 32;
      const resources = effects._pipeline._resources;
      const originalLinear = resources.cloudProgram;
      const originalLogarithmic = resources.cloudLogDepthProgram;
      const localSunAsGlobeMutationSource = cloudFragmentSource.replace(
        "        globeSunDirection,\n        primaryLightScale,",
        "        localSunDirection,\n        primaryLightScale,",
      );
      expect(localSunAsGlobeMutationSource).not.toBe(cloudFragmentSource);
      const localSunAsGlobeMutationProgram =
        createEnvironmentEffectsProgramForSpecs(
          scene.context,
          localSunAsGlobeMutationSource,
          true,
        );
      effects.cloudPreset = "mixed";
      effects.cloudCoverage = 0.4;
      effects.cloudDensity = 0.5;
      effects.cloudTime = 0.0;
      effects.cloudRadianceScale = 2.0;
      effects.backgroundRadianceScale = 4.0;
      effects.showCloudShadows = false;
      effects.showCrepuscularRays = false;
      renderControlledCloudSample(
        "globe",
        { x: 150000.0, y: 80000.0 },
        false,
        false,
        Cartesian3.normalize(new Cartesian3(0.15, 0.1, -1.0), new Cartesian3()),
        200000.0,
        8000.0,
      );
      const baseEast = Cartesian3.clone(
        effects._pipeline._frame.east,
        new Cartesian3(),
      );
      const baseNorth = Cartesian3.clone(
        effects._pipeline._frame.north,
        new Cartesian3(),
      );
      const baseVertical = Cartesian3.clone(
        effects._pipeline._frame.vertical,
        new Cartesian3(),
      );
      const rotatedEast = Cartesian3.clone(baseNorth, new Cartesian3());
      const rotatedNorth = Cartesian3.negate(baseEast, new Cartesian3());
      let testEast = baseEast;
      let testNorth = baseNorth;
      const originalEastUniform = effects._pipeline._uniformMap.u_east;
      const originalNorthUniform = effects._pipeline._uniformMap.u_north;
      const originalVerticalUniform = effects._pipeline._uniformMap.u_vertical;
      const originalSunUniform = effects._pipeline._uniformMap.u_sunDirection;
      const originalStbnSliceUniform =
        effects._pipeline._uniformMap.u_cloudStbnSlice;
      effects._pipeline._uniformMap.u_east = () => testEast;
      effects._pipeline._uniformMap.u_north = () => testNorth;
      effects._pipeline._uniformMap.u_vertical = () => baseVertical;
      let testGlobeSun = baseVertical;
      effects._pipeline._uniformMap.u_sunDirection = () => testGlobeSun;
      effects._pipeline._uniformMap.u_cloudStbnSlice = () => 0.5 / 64.0;
      const renderSunFrameAuthority = function (program, east, north) {
        resources.cloudProgram = program;
        resources.cloudLogDepthProgram = program;
        testEast = east;
        testNorth = north;
        effects._pipeline.invalidateCloudHistory();
        scene.renderForSpecs();
        return readCloudMrtRawBits();
      };
      for (const elevationDegrees of [47.046, 2.175]) {
        const elevation = CesiumMath.toRadians(elevationDegrees);
        testGlobeSun = Cartesian3.normalize(
          Cartesian3.add(
            Cartesian3.multiplyByScalar(
              baseNorth,
              Math.cos(elevation),
              new Cartesian3(),
            ),
            Cartesian3.multiplyByScalar(
              baseVertical,
              Math.sin(elevation),
              new Cartesian3(),
            ),
            new Cartesian3(),
          ),
          new Cartesian3(),
        );
        const productBase = renderSunFrameAuthority(
          originalLinear,
          baseEast,
          baseNorth,
        );
        const productRotated = renderSunFrameAuthority(
          originalLinear,
          rotatedEast,
          rotatedNorth,
        );
        expect(
          productRotated.color.every((value, index) => {
            const rotated = decodeFloat16(value);
            const baseline = decodeFloat16(productBase.color[index]);
            return (
              Math.abs(rotated - baseline) <=
              Math.max(0.002, Math.abs(baseline) * 0.02)
            );
          }),
        )
          .withContext(
            `ECEF incident Sun is invariant to ENU presentation at ${elevationDegrees} degrees`,
          )
          .toBe(true);
        expect(
          productRotated.distance.every(
            (value, index) => value === productBase.distance[index],
          ),
        ).toBe(true);
        const mutationRotated = renderSunFrameAuthority(
          localSunAsGlobeMutationProgram,
          rotatedEast,
          rotatedNorth,
        );
        expect(
          mutationRotated.color.some(
            (value, index) => value !== productRotated.color[index],
          ),
        )
          .withContext(
            `local ENU Sun interpreted as ECEF mutation at ${elevationDegrees} degrees`,
          )
          .toBe(true);
      }
      effects._pipeline._uniformMap.u_east = originalEastUniform;
      effects._pipeline._uniformMap.u_north = originalNorthUniform;
      effects._pipeline._uniformMap.u_vertical = originalVerticalUniform;
      effects._pipeline._uniformMap.u_sunDirection = originalSunUniform;
      effects._pipeline._uniformMap.u_cloudStbnSlice = originalStbnSliceUniform;
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      localSunAsGlobeMutationProgram.destroy();
      effects.showCloudShadows = true;
      effects.showCrepuscularRays = true;
      effects.cloudDensity = 1.0;
      const entryMutationSource = globeCloudSource.replace(
        "return exp2(mipLevel);",
        "return 1.0;",
      );
      expect(entryMutationSource).not.toBe(globeCloudSource);
      const entryMutationProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudFragmentSource,
        true,
        undefined,
        cloudSource,
        entryMutationSource,
      );
      const highAltitudeDirection = Cartesian3.normalize(
        new Cartesian3(0.15, 0.2, -0.968),
        new Cartesian3(),
      );
      effects.cloudPreset = "mixed";
      effects.cloudCoverage = 0.3;
      effects.cloudQuality = "high";
      const productHighAltitude = renderControlledCloudSample(
        "globe",
        { x: 120000.0, y: 60000.0 },
        false,
        false,
        highAltitudeDirection,
        300000.0,
        100000.0,
      );
      resources.cloudProgram = entryMutationProgram;
      resources.cloudLogDepthProgram = entryMutationProgram;
      const distanceOnlyHighAltitude = renderControlledCloudSample(
        "globe",
        { x: 120000.0, y: 60000.0 },
        false,
        false,
        highAltitudeDirection,
        300000.0,
        100000.0,
      );
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      entryMutationProgram.destroy();
      expect(
        productHighAltitude.liveRaw.color.some(
          (value, index) =>
            value !== distanceOnlyHighAltitude.liveRaw.color[index],
        ),
      )
        .withContext("production high-altitude entry-footprint mutation")
        .toBe(true);

      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 1.0;
      installControlledCloudTestTextures("globe", false);
      const footprintIncidentFragment = `precision highp float;
        uniform sampler2D u_transmittanceTexture;
        uniform sampler2D u_irradianceTexture;
        void main() {
          vec3 globePosition = normalize(vec3(
            1.0,
            (gl_FragCoord.x - 0.5) * 0.02,
            0.1)) * (SCENEGIS_BOTTOM_RADIUS + 2000.0);
          vec3 sunDirection = normalize(vec3(0.8, 0.1, 0.6));
          float actualFootprint = sceneGISGlobeCloudEntryTexelsPerPixel(
            globePosition,
            vec2(9.0, 3.0),
            vec2(17.0, 5.0),
            100000.0,
            6250.0);
          vec3 actualSun;
          vec3 actualSky;
          sceneGISCloudIncidentIrradiance(
            u_transmittanceTexture,
            u_irradianceTexture,
            vec3(0.0, 0.0, 2000.0),
            globePosition,
            sunDirection,
            sunDirection,
            vec3(1.0),
            actualSun,
            actualSky);
          AtmosphereParameters atmosphere = sceneGISAtmosphereParameters();
          vec3 expectedSky;
          vec3 expectedSun = sceneGISGlobeSunAndSkyScalarIrradiance(
            atmosphere,
            u_transmittanceTexture,
            u_irradianceTexture,
            globePosition * 0.001,
            sunDirection,
            expectedSky);
          float incidentError = max(
            max(abs(actualSun.r - expectedSun.r),
                abs(actualSun.g - expectedSun.g)),
            max(abs(actualSun.b - expectedSun.b),
                max(abs(actualSky.r - expectedSky.r),
                    max(abs(actualSky.g - expectedSky.g),
                        abs(actualSky.b - expectedSky.b)))));
          vec3 ground = sceneGISGlobeCloudGroundSource(
            u_transmittanceTexture,
            u_irradianceTexture,
            globePosition,
            sunDirection,
            sunDirection,
            vec3(1.0),
            1.0,
            0.25);
          vec3 surfaceNormal = normalize(globePosition);
          float height = length(globePosition) - SCENEGIS_BOTTOM_RADIUS;
          vec3 groundPoint =
            (globePosition - surfaceNormal * height) * 0.001;
          vec3 expectedGroundSky;
          vec3 expectedGroundSun = sceneGISGlobeSunAndSkyIrradiance(
            atmosphere,
            u_transmittanceTexture,
            u_irradianceTexture,
            groundPoint,
            surfaceNormal,
            sunDirection,
            expectedGroundSky);
          vec3 expectedGround = 0.3 / czm_pi *
            (expectedGroundSky + (1.0 - 1.0) * expectedGroundSun) *
            exp(-0.25) * (1.0 / (4.0 * czm_pi));
          float groundError = max(
            abs(ground.r - expectedGround.r),
            max(abs(ground.g - expectedGround.g),
                abs(ground.b - expectedGround.b)));
          out_FragColor = vec4(
            actualFootprint,
            incidentError,
            groundError,
            1.0);
        }`;
      const normalizedIncidentMutationSource = cloudSource.replace(
        "vec3 point = globePosition * 0.001;",
        "vec3 point = globePosition * 0.001; sunIrradiance = vec3(1.0); skyIrradiance = vec3(0.0); return;",
      );
      expect(entryMutationSource).not.toBe(globeCloudSource);
      expect(normalizedIncidentMutationSource).not.toBe(cloudSource);
      const renderFootprintIncident = function (globeLibrary, cloudLibrary) {
        return executeHalfFloatQuad(
          [
            brunetonDefinitionsSource,
            brunetonCommonSource,
            brunetonRuntimeSource,
            atmosphereSource,
            cloudShadowSource,
            globeLibrary,
            cloudLibrary,
            footprintIncidentFragment,
          ],
          {
            width: 9,
            height: 3,
            defines: [
              "SCENEGIS_GLOBE",
              "COMBINED_SCATTERING_TEXTURES",
              "TRANSMITTANCE_TEXTURE_WIDTH 256",
              "TRANSMITTANCE_TEXTURE_HEIGHT 64",
              "SCATTERING_TEXTURE_R_SIZE 32",
              "SCATTERING_TEXTURE_MU_SIZE 128",
              "SCATTERING_TEXTURE_MU_S_SIZE 32",
              "SCATTERING_TEXTURE_NU_SIZE 8",
              "IRRADIANCE_TEXTURE_WIDTH 64",
              "IRRADIANCE_TEXTURE_HEIGHT 16",
            ],
            uniformMap: {
              u_transmittanceTexture: () =>
                effects._pipeline._resources.transmittanceTexture,
              u_irradianceTexture: () =>
                effects._pipeline._resources.irradianceTexture,
            },
          },
        );
      };
      const footprintIncident = renderFootprintIncident(
        globeCloudSource,
        cloudSource,
      );
      const entryMutation = renderFootprintIncident(
        entryMutationSource,
        cloudSource,
      );
      const incidentMutation = renderFootprintIncident(
        globeCloudSource,
        normalizedIncidentMutationSource,
      );
      const cubeSphereUv = function (x) {
        const length = Math.hypot(1.0, x * 0.02, 0.1);
        const faceX = (x * 0.02) / length;
        const faceY = 0.1 / length;
        const squaredX = faceX * faceX;
        const squaredY = faceY * faceY;
        const q = -2.0 * squaredX + 2.0 * squaredY - 3.0;
        let mappedX = Math.sqrt(
          Math.max(
            1.5 +
              squaredX -
              squaredY -
              0.5 * Math.sqrt(Math.max(-24.0 * squaredX + q * q, 0.0)),
            0.0,
          ),
        );
        mappedX *= faceX > 0.0 ? 1.0 : -1.0;
        const mappedY =
          Math.sqrt(
            Math.max(6.0 / Math.max(3.0 - mappedX * mappedX, 1.0e-4), 0.0),
          ) * faceY;
        return [(mappedX * 0.5 + 0.5) * 2000.0, (mappedY * 0.5 + 0.5) * 800.0];
      };
      const referenceFootprints = [];
      for (let x = 0; x < 8; x += 2) {
        const firstUv = cubeSphereUv(x);
        const secondUv = cubeSphereUv(x + 1);
        const derivativeX = [
          (secondUv[0] - firstUv[0]) * 1.8,
          (secondUv[1] - firstUv[1]) * 1.8,
        ];
        const maximumDeltaSquared =
          (derivativeX[0] * derivativeX[0] + derivativeX[1] * derivativeX[1]) *
          0.1;
        const referenceMip =
          Math.max(0.0, 0.5 * Math.log2(Math.max(1.0, maximumDeltaSquared))) *
          0.25;
        const footprint = 2 ** referenceMip;
        referenceFootprints.push(footprint, footprint);
      }
      for (let index = 0; index < footprintIncident.length; index++) {
        const x = index % 9;
        if (x === 8) {
          continue;
        }
        const pixel = footprintIncident[index];
        expect(pixel[0])
          .withContext(`independent quarter-rate footprint pixel ${index}`)
          .toEqualEpsilon(referenceFootprints[x], 0.01);
        expect(pixel[1]).toEqualEpsilon(0.0, 0.002);
        expect(pixel[2]).toEqualEpsilon(0.0, 0.002);
      }
      expect(
        entryMutation.some((pixel, index) => {
          const x = index % 9;
          return x < 8 && Math.abs(pixel[0] - referenceFootprints[x]) > 0.01;
        }),
      )
        .withContext("distance-only entry-footprint mutation")
        .toBe(true);
      expect(incidentMutation.some((pixel) => pixel[1] > 0.01))
        .withContext("normalized incident-source mutation")
        .toBe(true);

      expect(globeShapeDetailLodMutationSource).not.toBe(globeCloudSource);
      const mippedShapeTexture = createMipWitnessTexture(true, false);
      const mippedDetailTexture = createMipWitnessTexture(true, true);
      const originalShapeTexture = resources.cloudShapeTexture;
      const originalDetailTexture = resources.cloudDetailTexture;
      effects.cloudPreset = "mixed";
      effects.cloudCoverage = 1.0;
      effects.cloudQuality = "high";
      resources.cloudShapeTexture = mippedShapeTexture;
      resources.cloudDetailTexture = mippedDetailTexture;
      const productSamplingVisible = renderControlledCloudSample(
        "globe",
        { x: 120000.0, y: 60000.0 },
        false,
        false,
        highAltitudeDirection,
        300000.0,
        100000.0,
      );
      const shapeDetailLodMutationProgram =
        createEnvironmentEffectsProgramForSpecs(
          scene.context,
          cloudFragmentSource,
          true,
          undefined,
          cloudSource,
          globeShapeDetailLodMutationSource,
        );
      resources.cloudShapeTexture = mippedShapeTexture;
      resources.cloudDetailTexture = mippedDetailTexture;
      resources.cloudProgram = shapeDetailLodMutationProgram;
      resources.cloudLogDepthProgram = shapeDetailLodMutationProgram;
      const mippedVisible = renderControlledCloudSample(
        "globe",
        { x: 120000.0, y: 60000.0 },
        false,
        false,
        highAltitudeDirection,
        300000.0,
        100000.0,
      );
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      resources.cloudShapeTexture = originalShapeTexture;
      resources.cloudDetailTexture = originalDetailTexture;
      shapeDetailLodMutationProgram.destroy();
      mippedShapeTexture.destroy();
      mippedDetailTexture.destroy();
      expect(
        productSamplingVisible.liveRaw.color.some(
          (value, index) => value !== mippedVisible.liveRaw.color[index],
        ),
      )
        .withContext("visible CloudFS rejects shape/detail material LOD")
        .toBe(true);
      installControlledCloudTestTextures("globe", false);
      const integrated = renderGlobeCloudReferenceProbe(false);
      const components = renderGlobeCloudReferenceProbe(true);
      const secondary = renderGlobeCloudReferenceProbe(
        false,
        800.0,
        globeCloudSource,
        cloudSource,
        true,
      );
      const customSecondary = renderGlobeCloudReferenceProbe(
        false,
        800.0,
        globeCloudSource,
        customSecondaryScheduleSource,
        true,
      );

      const referenceLayerHeightFraction = 550.0 / 1200.0;
      const density = 0.2 * (0.75 * referenceLayerHeightFraction + 0.25);
      const heightGradient = 0.5 + 0.5 * referenceLayerHeightFraction;
      const opticalDepth = density * effects.cloudDensity;
      const transmittance = Math.exp(-opticalDepth);
      const opacity = 1.0 - transmittance;
      const powder =
        1.0 - 0.8 * Math.exp(-density * effects.cloudDensity * 150.0);
      const expectNear = function (actual, expected, context) {
        expect(Math.abs(actual - expected))
          .withContext(context)
          .toBeLessThanOrEqual(Math.max(0.002, Math.abs(expected) * 0.004));
      };

      const overlapHeight = 550.0;
      const firstHeightFraction = overlapHeight / 650.0;
      const secondHeightFraction = (overlapHeight - 250.0) / 1200.0;
      const firstDensity = 0.2 * (0.75 * firstHeightFraction + 0.25);
      const secondDensity = 0.2 * (0.75 * secondHeightFraction + 0.25);
      const overlapDensity = firstDensity + secondDensity;
      const overlapGradient =
        (firstDensity * (0.5 + 0.5 * firstHeightFraction) +
          secondDensity * (0.5 + 0.5 * secondHeightFraction)) /
        overlapDensity;
      const overlap = renderGlobeCloudReferenceProbe(
        false,
        overlapHeight,
        uniformHeightCoverageSource,
      );
      const normalizedCoefficient = renderGlobeCloudReferenceProbe(
        false,
        overlapHeight,
        normalizedCoefficientSource,
      );
      const densityAtSecondaryDistance = function (distance) {
        const heightFraction = (550.0 + distance) / 1200.0;
        return 0.2 * (0.75 * heightFraction + 0.25);
      };
      const referenceSecondaryOpticalDepth =
        densityAtSecondaryDistance(25.0) * 50.0 +
        densityAtSecondaryDistance(75.0) * 100.0;

      expectNear(integrated.color[0], density, "density");
      expectNear(integrated.color[1], opticalDepth, "optical depth");
      expectNear(integrated.color[2], transmittance, "transmittance");
      expectNear(integrated.color[3], heightGradient, "height gradient");
      expectNear(integrated.distance[3], opacity, "integrated opacity");
      expectNear(components.color[3], powder, "local powder");
      expectNear(components.distance[3], heightGradient, "component gradient");
      expectNear(overlap.color[0], overlapDensity, "overlapping layer density");
      expectNear(
        overlap.color[1],
        overlapDensity * effects.cloudDensity,
        "overlapping layer optical depth",
      );
      expectNear(
        overlap.color[3],
        overlapGradient,
        "overlapping layer height gradient",
      );
      expect(normalizedCoefficient.color[0])
        .withContext("normalized 0.005-era coefficient mutation")
        .toBeGreaterThan(overlap.color[0] * 4.0);
      expectNear(
        secondary.color[0],
        referenceSecondaryOpticalDepth,
        "reference 50 + 100 metre Sun schedule",
      );
      expectNear(secondary.color[1], 75.0, "reference Sun covered distance");
      expect(customSecondary.color[0])
        .withContext("pre-A8 custom secondary schedule mutation")
        .toBeGreaterThan(secondary.color[0] * 2.0);
      for (let channel = 0; channel < 3; channel++) {
        expect(Number.isFinite(components.color[channel])).toBe(true);
        expect(Number.isFinite(components.distance[channel])).toBe(true);
        expect(Number.isFinite(integrated.distance[channel])).toBe(true);
        expect(components.color[channel]).toBeGreaterThanOrEqual(0.0);
        expect(components.distance[channel]).toBeGreaterThanOrEqual(0.0);
        expect(integrated.distance[channel]).toBeGreaterThanOrEqual(0.0);
      }
    } finally {
      disconnectControlledCloudMode();
    }
  });
  it("uses pinned Globe reference textures and isolates radiance calibration on the actual GPU", async function () {
    const percentile = function (values, fraction) {
      if (values.length === 0) {
        return 0.0;
      }
      const sorted = values.slice().sort((left, right) => left - right);
      return sorted[Math.floor((sorted.length - 1) * fraction)];
    };
    const summarize = function (rendered) {
      const width = rendered.liveWidth;
      const height = rendered.liveHeight;
      const activeMask = new Uint8Array(width * height);
      const sourceLuminance = new Float64Array(width * height);
      const opacityValues = [];
      const rawLuminance = [];
      let maximumRgb = 0.0;
      let meanSource = [0.0, 0.0, 0.0];
      let sourceWeight = 0.0;
      for (let index = 0; index < rendered.liveSamples.length; index++) {
        const color = rendered.liveSamples[index].color;
        const opacity = 1.0 - color[3];
        opacityValues.push(opacity);
        for (let channel = 0; channel < 3; channel++) {
          maximumRgb = Math.max(maximumRgb, Math.abs(color[channel]));
        }
        if (opacity <= 0.25) {
          continue;
        }
        activeMask[index] = 1;
        const source = color.slice(0, 3).map((value) => value / opacity);
        const rawY =
          0.2126 * source[0] + 0.7152 * source[1] + 0.0722 * source[2];
        sourceLuminance[index] = rawY;
        rawLuminance.push(rawY);
        for (let channel = 0; channel < 3; channel++) {
          meanSource[channel] += source[channel] * opacity;
        }
        sourceWeight += opacity;
      }
      let interiorPixels = 0;
      let gradientEnergy = 0.0;
      let laplacianEnergy = 0.0;
      let highPassEnergy = 0.0;
      for (let y = 1; y + 1 < height; y++) {
        for (let x = 1; x + 1 < width; x++) {
          const index = y * width + x;
          let interior = true;
          let neighborhood = 0.0;
          for (let offsetY = -1; offsetY <= 1; offsetY++) {
            for (let offsetX = -1; offsetX <= 1; offsetX++) {
              const neighbor = index + offsetY * width + offsetX;
              interior &&= activeMask[neighbor] !== 0;
              neighborhood += sourceLuminance[neighbor];
            }
          }
          if (!interior) {
            continue;
          }
          const center = sourceLuminance[index];
          const left = sourceLuminance[index - 1];
          const right = sourceLuminance[index + 1];
          const down = sourceLuminance[index - width];
          const up = sourceLuminance[index + width];
          gradientEnergy +=
            0.5 * (Math.abs(right - left) + Math.abs(up - down));
          laplacianEnergy += Math.abs(4.0 * center - left - right - down - up);
          highPassEnergy += Math.abs(center - neighborhood / 9.0);
          interiorPixels++;
        }
      }
      let transitions = 0;
      let edges = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = y * width + x;
          if (x + 1 < width) {
            transitions += activeMask[index] !== activeMask[index + 1] ? 1 : 0;
            edges++;
          }
          if (y + 1 < height) {
            transitions +=
              activeMask[index] !== activeMask[index + width] ? 1 : 0;
            edges++;
          }
        }
      }
      const visited = new Uint8Array(activeMask.length);
      const componentAreas = [];
      for (let start = 0; start < activeMask.length; start++) {
        if (activeMask[start] === 0 || visited[start] !== 0) {
          continue;
        }
        const queue = [start];
        visited[start] = 1;
        let area = 0;
        while (queue.length > 0) {
          const index = queue.pop();
          area++;
          const x = index % width;
          const y = Math.floor(index / width);
          for (const adjacent of [
            x > 0 ? index - 1 : -1,
            x + 1 < width ? index + 1 : -1,
            y > 0 ? index - width : -1,
            y + 1 < height ? index + width : -1,
          ]) {
            if (
              adjacent >= 0 &&
              activeMask[adjacent] !== 0 &&
              visited[adjacent] === 0
            ) {
              visited[adjacent] = 1;
              queue.push(adjacent);
            }
          }
        }
        componentAreas.push(area);
      }
      const activePixels = activeMask.reduce((sum, value) => sum + value, 0);
      const largestBody =
        componentAreas.length > 0 ? Math.max(...componentAreas) : 0;
      meanSource = meanSource.map(
        (value) => value / Math.max(sourceWeight, 1.0e-8),
      );
      const x =
        0.4124564 * meanSource[0] +
        0.3575761 * meanSource[1] +
        0.1804375 * meanSource[2];
      const y =
        0.2126729 * meanSource[0] +
        0.7151522 * meanSource[1] +
        0.072175 * meanSource[2];
      const z =
        0.0193339 * meanSource[0] +
        0.119192 * meanSource[1] +
        0.9503041 * meanSource[2];
      const xyz = x + y + z;
      return {
        width,
        height,
        activePixels,
        opacity: [0.1, 0.5, 0.9].map((fraction) =>
          percentile(opacityValues, fraction),
        ),
        transitionDensity: transitions / Math.max(edges, 1),
        connectedBodies: componentAreas.length,
        largestBodyFraction: largestBody / Math.max(activePixels, 1),
        rawY: [0.1, 0.5, 0.9].map((fraction) =>
          percentile(rawLuminance, fraction),
        ),
        interiorPixels,
        interiorGradientEnergy: gradientEnergy / Math.max(interiorPixels, 1),
        interiorLaplacianEnergy: laplacianEnergy / Math.max(interiorPixels, 1),
        interiorHighPassEnergy: highPassEnergy / Math.max(interiorPixels, 1),
        d65Distance: Math.hypot(
          x / Math.max(xyz, 1.0e-8) - 0.3127,
          y / Math.max(xyz, 1.0e-8) - 0.329,
        ),
        maximumRgb,
      };
    };

    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const phase = {
      x: CesiumMath.toRadians(15.0) * 6360000.0,
      y: CesiumMath.toRadians(45.0) * 6360000.0,
    };
    const direction = Cartesian3.normalize(
      new Cartesian3(0.1, 0.98, 0.18),
      new Cartesian3(),
    );
    const render = function (radianceScale) {
      effects.cloudRadianceScale = radianceScale;
      effects._pipeline.invalidateCloudHistory("spec-a8-ar-010-reference");
      return summarize(
        renderControlledCloudSample(
          "globe",
          phase,
          false,
          false,
          direction,
          100000.0,
        ),
      );
    };
    try {
      scene.canvas.width = 64;
      scene.canvas.height = 32;
      effects.cloudQuality = "high";
      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 0.45;
      effects.cloudDensity = 1.0;
      effects.cloudTime = 0.0;
      installFixedCloudStbn();
      const radiance = {};
      for (const scale of [0, 1, 48]) {
        radiance[scale] = render(scale);
      }
      const reference = radiance[1];
      expect(reference.width).toBe(scene.context.drawingBufferWidth);
      expect(reference.height).toBe(scene.context.drawingBufferHeight);
      expect(resources.cloudShapeTexture.width).toBe(128);
      expect(resources.cloudShapeTexture.depth).toBe(128);
      expect(resources.cloudShapeTexture.pixelFormat).toBe(PixelFormat.RED);
      expect(resources.cloudDetailTexture.width).toBe(32);
      expect(resources.cloudDetailTexture.depth).toBe(32);
      expect(resources.cloudDetailTexture.pixelFormat).toBe(PixelFormat.RED);
      expect(resources.cloudWeatherTexture.width).toBe(512);
      expect(resources.cloudWeatherTexture.height).toBe(512);
      expect(reference.activePixels).toBeGreaterThan(0);
      expect(reference.transitionDensity).toBeGreaterThan(0.0);
      expect(reference.connectedBodies).toBeGreaterThan(0);
      expect(reference.largestBodyFraction).toBeGreaterThan(0.0);
      expect(reference.opacity[2]).toBeGreaterThan(0.0);
      expect(reference.maximumRgb).toBeLessThan(65504.0);
      for (const scale of [48]) {
        expect(radiance[scale].activePixels).toBe(radiance[1].activePixels);
        expect(radiance[scale].opacity).toEqual(radiance[1].opacity);
        expect(radiance[scale].transitionDensity).toBe(
          radiance[1].transitionDensity,
        );
        expect(radiance[scale].connectedBodies).toBe(
          radiance[1].connectedBodies,
        );
        expect(radiance[scale].largestBodyFraction).toBe(
          radiance[1].largestBodyFraction,
        );
        expect(Math.abs(radiance[scale].d65Distance - radiance[1].d65Distance))
          .withContext(`radiance ${scale} chroma isolation`)
          .toBeLessThan(0.00002);
        for (let percentileIndex = 0; percentileIndex < 3; percentileIndex++) {
          expect(
            Math.abs(
              radiance[scale].rawY[percentileIndex] /
                radiance[1].rawY[percentileIndex] -
                scale,
            ),
          )
            .withContext(`radiance ${scale} raw linearity/${percentileIndex}`)
            .toBeLessThan(0.03);
        }
        expect(radiance[scale].maximumRgb).toBeLessThan(65504.0);
      }
      expect(radiance[0].rawY).toEqual([0.0, 0.0, 0.0]);
      expect(Number.isFinite(reference.d65Distance)).toBe(true);
      expect(reference.interiorPixels).toBeGreaterThan(0);
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      disconnectControlledCloudMode();
    }
  });
  it("matches reference cube-face ties on the actual GPU", async function () {
    function referenceUv(direction) {
      const magnitude = Math.hypot(direction.x, direction.y, direction.z);
      const normal = {
        x: direction.x / magnitude,
        y: direction.y / magnitude,
        z: direction.z / magnitude,
      };
      const absolute = {
        x: Math.abs(normal.x),
        y: Math.abs(normal.y),
        z: Math.abs(normal.z),
      };
      const maximum = Math.max(absolute.x, absolute.y, absolute.z);
      const cube = {
        x: normal.x / maximum,
        y: normal.y / maximum,
        z: normal.z / maximum,
      };
      let face;
      if (absolute.y >= absolute.x && absolute.y >= absolute.z) {
        face =
          cube.y > 0.0
            ? { x: -normal.x, y: normal.z }
            : { x: normal.x, y: normal.z };
      } else if (absolute.x >= absolute.y && absolute.x >= absolute.z) {
        face =
          cube.x > 0.0
            ? { x: normal.y, y: normal.z }
            : { x: -normal.y, y: normal.z };
      } else {
        face =
          cube.z > 0.0
            ? { x: normal.x, y: normal.y }
            : { x: normal.x, y: -normal.y };
      }
      const squaredX = face.x * face.x;
      const squaredY = face.y * face.y;
      const q = -2.0 * squaredX + 2.0 * squaredY - 3.0;
      let x = Math.sqrt(
        Math.max(
          1.5 +
            squaredX -
            squaredY -
            0.5 * Math.sqrt(Math.max(-24.0 * squaredX + q * q, 0.0)),
          0.0,
        ),
      );
      x *= face.x > 0.0 ? 1.0 : -1.0;
      const y =
        Math.sqrt(Math.max(6.0 / Math.max(3.0 - x * x, 1.0e-4), 0.0)) * face.y;
      return [(x + 1.0) * 0.5, (y + 1.0) * 0.5];
    }

    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    try {
      installControlledCloudTestTextures("globe", false);
      const epsilon = 0.00001;
      const boundaries = [
        {
          name: "xy",
          tie: new Cartesian3(1.0, 1.0, 0.0),
          lower: new Cartesian3(1.0 + epsilon, 1.0, 0.0),
          upper: new Cartesian3(1.0, 1.0 + epsilon, 0.0),
        },
        {
          name: "yz",
          tie: new Cartesian3(0.0, 1.0, 1.0),
          lower: new Cartesian3(0.0, 1.0 + epsilon, 1.0),
          upper: new Cartesian3(0.0, 1.0, 1.0 + epsilon),
        },
        {
          name: "xz",
          tie: new Cartesian3(1.0, 0.0, 1.0),
          lower: new Cartesian3(1.0 + epsilon, 0.0, 1.0),
          upper: new Cartesian3(1.0, 0.0, 1.0 + epsilon),
        },
      ];
      const strictTieSource = globeCloudSource
        .replace(
          "absoluteNormal.y >= absoluteNormal.x &&\n        absoluteNormal.y >= absoluteNormal.z",
          "all(greaterThan(absoluteNormal.yy, absoluteNormal.xz))",
        )
        .replace(
          "absoluteNormal.x >= absoluteNormal.y &&\n        absoluteNormal.x >= absoluteNormal.z",
          "all(greaterThan(absoluteNormal.xx, absoluteNormal.yz))",
        );
      expect(strictTieSource).not.toBe(globeCloudSource);
      const circularDistance = (left, right) => {
        const difference = Math.abs(left - right);
        return Math.min(difference, 1.0 - difference);
      };
      let maximumMutationDelta = 0.0;
      for (const boundary of boundaries) {
        const probes = {};
        for (const key of ["tie", "lower", "upper"]) {
          const direction = boundary[key];
          const probe = renderGlobeCloudCoordinateProbe(direction);
          probes[key] = probe;
          const expected = referenceUv(direction);
          for (let channel = 0; channel < 2; channel++) {
            expect(Math.abs(probe.uv[channel] - expected[channel]))
              .withContext(`${boundary.name}/${key}/uv/${channel}`)
              .toBeLessThanOrEqual(0.002);
          }
        }
        for (const adjacent of [probes.lower, probes.upper]) {
          for (let channel = 0; channel < 2; channel++) {
            expect(
              circularDistance(
                adjacent.periodic[channel],
                probes.tie.periodic[channel],
              ),
            )
              .withContext(`${boundary.name}/periodic/${channel}`)
              .toBeLessThanOrEqual(0.01);
          }
        }
        const mutation = renderGlobeCloudCoordinateProbe(
          boundary.tie,
          strictTieSource,
        );
        maximumMutationDelta = Math.max(
          maximumMutationDelta,
          Math.hypot(
            mutation.uv[0] - probes.tie.uv[0],
            mutation.uv[1] - probes.tie.uv[1],
          ),
        );
      }
      expect(maximumMutationDelta)
        .withContext("strict tie mutation rejected by boundary matrix")
        .toBeGreaterThan(0.1);
    } finally {
      disconnectControlledCloudMode();
    }
  });
  it("matches integrated mid-latitude Globe reference coordinates on the actual GPU", async function () {
    const exhaustiveCloudSource = cloudSource
      .replace("if (occupancy <= 1.0e-5) {", "if (false) {")
      .replace(
        "progressiveDistance += nextProgressiveStepLength;",
        `if (occupancy <= 1.0e-5) {
            progressiveDistance = coarseEndDistance;
        } else {
            progressiveDistance += nextProgressiveStepLength;
        }`,
      );
    const cameraRelativeCloudSource = cloudSource.replace(
      `    vec3 worldPosition = surfacePosition +
        east * localPosition.x +
        north * localPosition.y +
        vertical * localPosition.z;
    vec3 centeredPosition = worldPosition - ellipsoidCenter;
    vec3 radiiSquared = ellipsoidRadii * ellipsoidRadii;
    vec3 geodeticNormal = normalize(centeredPosition / radiiSquared);
    float surfaceScale = inversesqrt(dot(
        radiiSquared,
        geodeticNormal * geodeticNormal));
    vec3 ellipsoidSurface =
        radiiSquared * geodeticNormal * surfaceScale;
    float height = dot(
        centeredPosition - ellipsoidSurface,
        geodeticNormal);
    return geodeticNormal * (SCENEGIS_BOTTOM_RADIUS + height);`,
      `    return normalize(vertical) * SCENEGIS_BOTTOM_RADIUS +
        east * localPosition.x +
        north * localPosition.y +
        vertical * localPosition.z;`,
    );
    expect(exhaustiveCloudSource).not.toBe(cloudSource);
    expect(cloudSource).not.toContain("SCENEGIS_CLOUD_ENTRY_FADE");
    expect(cameraRelativeCloudSource).not.toBe(cloudSource);

    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const resources = effects._pipeline._resources;
    const originalLinear = resources.cloudProgram;
    const originalLogarithmic = resources.cloudLogDepthProgram;
    const createPair = function (librarySource) {
      return {
        linear: createEnvironmentEffectsProgramForSpecs(
          scene.context,
          cloudFragmentSource,
          true,
          [],
          librarySource,
        ),
        logarithmic: createEnvironmentEffectsProgramForSpecs(
          scene.context,
          cloudFragmentSource,
          true,
          ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"],
          librarySource,
        ),
      };
    };
    const exhaustivePrograms = createPair(exhaustiveCloudSource);
    const cameraRelativePrograms = createPair(cameraRelativeCloudSource);
    try {
      scene.canvas.width = 64;
      scene.canvas.height = 32;
      effects.cloudQuality = "high";
      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 0.45;
      effects.cloudDensity = 0.001;
      installControlledCloudTestTextures("globe", true);
      installControlledAtmosphereTextures("globe");
      const bottomRadius = 6360000.0;
      const phase = {
        x: CesiumMath.toRadians(15.0) * bottomRadius,
        y: CesiumMath.toRadians(45.0) * bottomRadius,
      };
      const localDirection = Cartesian3.normalize(
        new Cartesian3(0.15, 0.25, 0.956),
        new Cartesian3(),
      );
      let maximumMutationDelta = 0;
      for (const logarithmicDepth of [false, true]) {
        resources.cloudProgram = originalLinear;
        resources.cloudLogDepthProgram = originalLogarithmic;
        const accelerated = renderControlledCloudSample(
          "globe",
          phase,
          false,
          logarithmicDepth,
          localDirection,
        );
        const surface = effects._pipeline._frame.surfacePosition;
        const liveNormal = effects._pipeline._frame.vertical;
        const ellipsoidNormal = Ellipsoid.WGS84.geodeticSurfaceNormal(
          surface,
          new Cartesian3(),
        );
        expect(Cartesian3.equalsEpsilon(liveNormal, ellipsoidNormal, 1.0e-12))
          .withContext(`live geodetic normal/${logarithmicDepth}`)
          .toBe(true);
        const referenceAnchor = Cartesian3.multiplyByScalar(
          ellipsoidNormal,
          bottomRadius,
          new Cartesian3(),
        );
        const referenceCenter = Cartesian3.subtract(
          surface,
          referenceAnchor,
          new Cartesian3(),
        );
        const correctedAnchor = Cartesian3.negate(
          referenceCenter,
          new Cartesian3(),
        );
        Cartesian3.add(correctedAnchor, surface, correctedAnchor);
        expect(
          Cartesian3.distance(referenceAnchor, correctedAnchor),
        ).toBeLessThanOrEqual(1.0e-6);
        const geocentricAnchor = Cartesian3.multiplyByScalar(
          Cartesian3.normalize(surface, new Cartesian3()),
          bottomRadius,
          new Cartesian3(),
        );
        expect(Cartesian3.distance(referenceAnchor, geocentricAnchor))
          .withContext(`45-degree geocentric error/${logarithmicDepth}`)
          .toBeGreaterThan(20000.0);

        resources.cloudProgram = exhaustivePrograms.linear;
        resources.cloudLogDepthProgram = exhaustivePrograms.logarithmic;
        const exhaustive = renderControlledCloudSample(
          "globe",
          phase,
          false,
          logarithmicDepth,
          localDirection,
        );
        expect(accelerated.liveRaw.color)
          .withContext(`accelerated/exhaustive color/${logarithmicDepth}`)
          .toEqual(exhaustive.liveRaw.color);
        expect(accelerated.liveRaw.distance)
          .withContext(`accelerated/exhaustive distance/${logarithmicDepth}`)
          .toEqual(exhaustive.liveRaw.distance);

        resources.cloudProgram = cameraRelativePrograms.linear;
        resources.cloudLogDepthProgram = cameraRelativePrograms.logarithmic;
        const cameraRelative = renderControlledCloudSample(
          "globe",
          phase,
          false,
          logarithmicDepth,
          localDirection,
        );
        for (let index = 0; index < accelerated.liveRaw.color.length; index++) {
          maximumMutationDelta = Math.max(
            maximumMutationDelta,
            Math.abs(
              accelerated.liveRaw.color[index] -
                cameraRelative.liveRaw.color[index],
            ),
          );
        }
        const active = accelerated.liveSamples.filter(
          ({ distances }) => distances[3] > 0.5,
        );
        const clear = accelerated.liveSamples.filter(
          ({ color, distances }) =>
            distances[3] === 0.0 &&
            color[0] === 0.0 &&
            color[1] === 0.0 &&
            color[2] === 0.0 &&
            color[3] === 1.0,
        );
        expect(active.length)
          .withContext(`mid-latitude active/${logarithmicDepth}`)
          .toBeGreaterThan(0);
        expect(clear.length)
          .withContext(`mid-latitude exact clear/${logarithmicDepth}`)
          .toBeGreaterThan(0);
        for (const { color, distances } of accelerated.liveSamples) {
          expect(color.every(Number.isFinite)).toBe(true);
          expect(distances.every(Number.isFinite)).toBe(true);
        }
      }
      installControlledCloudTestTextures("globe");
      scene.canvas.width = 65;
      scene.canvas.height = 33;
      const horizonDirection = Cartesian3.clone(Cartesian3.UNIT_Y);
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      const horizon = renderControlledCloudSample(
        "globe",
        phase,
        false,
        false,
        horizonDirection,
        200000.0,
      );
      expect(1.0 - horizon.liveColor[3]).toBeGreaterThan(0.05);
      expect(horizon.liveColor.every(Number.isFinite)).toBe(true);
      expect(maximumMutationDelta)
        .withContext("camera-relative cloud-material mutation rejected")
        .toBeGreaterThan(0);
    } finally {
      resources.cloudProgram = originalLinear;
      resources.cloudLogDepthProgram = originalLogarithmic;
      exhaustivePrograms.linear.destroy();
      exhaustivePrograms.logarithmic.destroy();
      cameraRelativePrograms.linear.destroy();
      cameraRelativePrograms.logarithmic.destroy();
      disconnectControlledCloudMode();
    }
  });
  it("keeps compiled Globe and adapted Planar cloud material valid under controlled incidents", async function () {
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      for (const ramp of [false, true]) {
        installControlledCloudTestTextures(mode, ramp);
        const phaseMeters = ramp ? 175500.0 : 0.0;
        for (const orthographic of [false, true]) {
          for (const logarithmicDepth of [false, true]) {
            const sample = renderControlledCloudSample(
              mode,
              phaseMeters,
              orthographic,
              logarithmicDepth,
            );
            const context = `${mode}/${ramp ? "ramp" : "constant"}/${
              orthographic ? "orthographic" : "perspective"
            }/${logarithmicDepth ? "log" : "linear"}`;
            expect(sample.liveDistances[3])
              .withContext(`${context}/live`)
              .toBeGreaterThan(0.5);
            expect(sample.liveColor[3])
              .withContext(`${context}/live`)
              .toBeLessThan(1.0);
            expect(sample.distances[3])
              .withContext(context)
              .toBeGreaterThan(0.5);
            expect(sample.color[3]).withContext(context).toBeGreaterThan(0.0);
            expect(sample.color[3]).withContext(context).toBeLessThan(1.0);
            expectFiniteHdrStorage(sample.color);
            const transmittance = sample.liveColor[3];
            const opticalDepth = -Math.log(transmittance);
            const opacity = 1.0 - transmittance;
            const sourceRgb = sample.liveColor
              .slice(0, 3)
              .map((value) => value / Math.max(opacity, 1.0e-8));
            const frontDistance = sample.liveDistances[1] * 1000000.0;
            const meanDistance = sample.liveDistances[0] * 1000000.0;
            expect(frontDistance)
              .withContext(context)
              .toBeGreaterThanOrEqual(490.0);
            expect(frontDistance).withContext(context).toBeLessThan(1000.0);
            expect(meanDistance)
              .withContext(context)
              .toBeGreaterThan(frontDistance);
            expect(meanDistance).withContext(context).toBeLessThan(5005.0);
            expect(opticalDepth).withContext(context).toBeGreaterThan(0.0);
            expect(sourceRgb.every(Number.isFinite))
              .withContext(`${context}/source finite`)
              .toBe(true);
          }
        }
      }
      disconnectControlledCloudMode();
    }
  });

  it("keeps compiled coverage monotonic and isolates material density from extinction", async function () {
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      installControlledCloudTestTextures(mode, false);
      installCloudWeatherRamp();
      const phase = { x: 120000.0, y: 60000.0 };
      const opacities = [];
      for (const coverage of [0.0, 0.25, 0.45, 0.75, 1.0]) {
        effects.cloudCoverage = coverage;
        const sample = renderControlledCloudSample(mode, phase, false, false);
        if (coverage === 0.0) {
          expect(sample.color).withContext(mode).toEqual([0.0, 0.0, 0.0, 1.0]);
          expect(sample.distances)
            .withContext(mode)
            .toEqual([0.0, 0.0, 0.0, 0.0]);
        }
        opacities.push(1.0 - sample.color[3]);
      }
      for (let index = 1; index < opacities.length; index++) {
        expect(opacities[index])
          .withContext(`${mode} coverage index ${index}`)
          .toBeGreaterThanOrEqual(opacities[index - 1]);
      }
      expect(opacities[3]).withContext(mode).toBeGreaterThan(opacities[2]);
      expect(opacities[4]).withContext(mode).toBeGreaterThan(0.0);

      effects.cloudCoverage = 1.0;
      const densityIntegrals = [];
      const frontDistances = [];
      for (const density of [0.0001, 0.0002, 0.0004]) {
        effects.cloudDensity = density;
        const sample = renderControlledCloudSample(mode, phase, false, false);
        densityIntegrals.push(-Math.log(sample.color[3]) / density);
        frontDistances.push(sample.distances[1] * 1000000.0);
      }
      const densityMinimum = Math.min(...densityIntegrals);
      const densityMaximum = Math.max(...densityIntegrals);
      expect((densityMaximum - densityMinimum) / densityMaximum)
        .withContext(`${mode} ${JSON.stringify(densityIntegrals)}`)
        .toBeLessThanOrEqual(0.02);
      expect(Math.max(...frontDistances) - Math.min(...frontDistances))
        .withContext(`${mode} ${JSON.stringify(frontDistances)}`)
        .toBeLessThanOrEqual(24.0);
      if (mode === "globe") {
        const earlyReturn = `    if (all(equal(weatherDensity, vec4(0.0)))) {
        activeLayerHeightGradient = 0.5;
        return 0.0;
    }
`;
        const fullEvaluation = globeCloudSource.replace(earlyReturn, "");
        expect(fullEvaluation).not.toBe(globeCloudSource);
        const temporaryTextures = [];
        try {
          const RuntimeTexture3D =
            effects._pipeline._resources.cloudShapeTexture.constructor;
          const solidShape = new RuntimeTexture3D({
            context: scene.context,
            width: 2,
            height: 2,
            depth: 2,
            pixelFormat: PixelFormat.RGBA,
            pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
            source: { arrayBufferView: new Uint8Array(32).fill(255) },
            sampler: new Sampler({
              minificationFilter: TextureMinificationFilter.LINEAR,
              magnificationFilter: TextureMagnificationFilter.LINEAR,
            }),
          });
          temporaryTextures.push(solidShape);
          const weather = new Texture({
            context: scene.context,
            width: 1,
            height: 1,
            pixelFormat: PixelFormat.RGBA,
            pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
            source: {
              width: 1,
              height: 1,
              arrayBufferView: new Uint8Array(4),
            },
          });
          temporaryTextures.push(weather);
          // At h=.5 with zero weather texels, weatherDensity is
          // (coverage*heightScale-.4)/.6. Construct 2^-12 without a sweep.
          const heightScale = 1.0 - (Math.pow(0.5, 0.35) * 2.0 - 1.0) ** 2;
          const smallWeatherDensity = 1.0 / 4096.0;
          const smallCoverage = (0.4 + 0.6 * smallWeatherDensity) / heightScale;
          const fragment = `precision highp float;
            precision highp sampler3D;
            uniform sampler3D u_testShape;
            uniform sampler2D u_testWeather;
            uniform float u_testSmallCoverage;
            void main() {
              int pixel = int(gl_FragCoord.x);
              float coverage = pixel == 0 || pixel == 2 ? 0.0 :
                (pixel == 3 ? u_testSmallCoverage : 1.0);
              vec3 position = vec3(SCENEGIS_BOTTOM_RADIUS + 850.0, 0.0, 0.0);
              float gradient;
              float shadowGradient;
              float density = sceneGISGlobeCloudDensitySample(
                u_testShape, u_testShape, u_testWeather, u_testWeather,
                position, vec3(0.0), vec2(0.0), 0.0, 4500.0,
                coverage, 1, 1.0, 0.0, 0.5, gradient);
              float shadowDensity = sceneGISGlobeCloudShadowDensitySample(
                u_testShape, u_testShape, u_testWeather, u_testWeather,
                position, vec3(0.0), vec2(0.0), 0.0, 4500.0,
                coverage, 1, 1.0, 0.0, 0.5, shadowGradient);
              out_FragColor = vec4(density, gradient,
                shadowDensity, shadowGradient);
            }`;
          const context = scene.context;
          const renderDensity = (library) => {
            const program = createEnvironmentEffectsProgramForSpecs(
              context,
              fragment,
              true,
              undefined,
              cloudSource,
              library,
            );
            try {
              return executeHalfFloatQuad(
                program._fragmentShaderSource.sources,
                {
                  width: 4,
                  height: 2,
                  defines: program._fragmentShaderSource.defines,
                  uniformMap: {
                    u_testShape: () => solidShape,
                    u_testWeather: () => weather,
                    u_testSmallCoverage: () => smallCoverage,
                    u_sceneGISGlobeCloudTurbulence: () => true,
                  },
                },
              );
            } finally {
              program.destroy();
            }
          };
          const product = renderDensity(globeCloudSource);
          const complete = renderDensity(fullEvaluation);
          expect(product).toEqual(complete);
          expect(product[0]).toEqual([0.0, 0.5, 0.0, 0.5]);
          expect(product[2]).toEqual(product[0]);
          expect(product[1][0]).toBeGreaterThan(0.0);
          expect(product[1][1]).toBe(0.75);
          expect(product[1][2]).toBe(product[1][0]);
          // Shape=detail=1: density=2*weatherDensity*.2*(.5*.75+.25).
          const expectedSmallDensity = smallWeatherDensity * 0.25;
          expect(product[3][0]).toBeGreaterThan(0.0);
          expect(product[3][0]).toEqualEpsilon(expectedSmallDensity, 1.0e-7);
          expect(product[3][2]).toBe(product[3][0]);
          expect(product[3][1]).toBe(0.75);
          expect(product[3][3]).toBe(0.75);
        } finally {
          temporaryTextures.forEach((texture) => texture.destroy());
        }
      }
      disconnectControlledCloudMode();
    }
  });

  it("preserves thin sub-cell support with the conservative occupancy hierarchy", async function () {
    const shallowDirection = new Cartesian3(0.0, 0.998987, 0.044999);
    const reports = {};
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      effects.cloudQuality = "high";
      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 1.0;
      effects.cloudDensity = 0.001;
      effects._pipeline.publishResources(
        scene.context,
        createThinCloudBuffers(mode),
      );
      installControlledAtmosphereTextures(mode);
      scene.canvas.width = 64;
      scene.canvas.height = 32;
      const sample = renderControlledCloudSample(
        mode,
        { x: 0.0, y: 0.0 },
        false,
        false,
        shallowDirection,
      );
      const strongestSample = sample.liveSamples.reduce(
        (strongest, current) =>
          current.color[3] < strongest.color[3] ? current : strongest,
        sample.liveSamples[0],
      );
      const transmittance = strongestSample.color[3];
      const segment = computeCloudSegment(mode, {
        origin: new Cartesian3(0.0, 0.0, 1000.0),
        direction: Cartesian3.normalize(shallowDirection, new Cartesian3()),
      });
      const coarseStep = (segment.end - segment.start) / 64.0;
      const intervalFineSteps = Math.min(
        4,
        Math.max(1, Math.ceil(coarseStep / 450.0)),
      );
      reports[mode] = {
        segmentLength: segment.end - segment.start,
        coarseStep,
        intervalFineSteps,
        legacyCenterHits: Array.from({ length: 64 }, (_, step) => {
          const distance = segment.start + (step + 0.5) * coarseStep;
          const voxelPhase =
            ((((distance * shallowDirection.y) / (10000.0 / 128.0)) % 20.0) +
              20.0) %
            20.0;
          return voxelPhase < 8.0;
        }).filter(Boolean).length,
        transmittance,
        activeSamples: sample.liveSamples.filter(
          ({ distances }) => distances[3] > 0.5,
        ).length,
        front: strongestSample.distances[1] * 1000000.0,
        mean: strongestSample.distances[0] * 1000000.0,
      };
      expect(coarseStep).withContext(mode).toBeGreaterThan(900.0);
      expect(intervalFineSteps).withContext(mode).toBeGreaterThanOrEqual(3);
      expect(reports[mode].activeSamples)
        .withContext(JSON.stringify(reports[mode]))
        .toBeGreaterThan(0);
      expect(transmittance).withContext(mode).toBeGreaterThan(0.0);
      expect(transmittance).withContext(mode).toBeLessThan(1.0);
      expect(reports[mode].front).withContext(mode).toBeGreaterThan(0.0);
      expect(reports[mode].mean)
        .withContext(mode)
        .toBeGreaterThanOrEqual(reports[mode].front);
      disconnectControlledCloudMode();
    }
    expect(reports.planar.legacyCenterHits).toBe(0);
    // The legacy center-density authority sampled only the gap in every
    // Planar coarse interval. Even its footprint average was bounded by the
    // 625/1562.5 m duty ratio, below cumulus' 0.56 shape threshold.
    expect(8.0 / 20.0).toBeLessThan(0.56);
  });

  it("uploads conservative occupancy mips and matches exhaustive density support", async function () {
    const exhaustiveCloudSource = cloudSource
      .replace("if (occupancy <= 1.0e-5) {", "if (false) {")
      .replace(
        "progressiveDistance += nextProgressiveStepLength;",
        `if (occupancy <= 1.0e-5) {
            progressiveDistance = coarseEndDistance;
        } else {
            progressiveDistance += nextProgressiveStepLength;
        }`,
      );
    expect(exhaustiveCloudSource).not.toBe(cloudSource);
    const shallowDirection = new Cartesian3(0.0, 0.998987, 0.044999);
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }

      const uploadedLevels = [];
      const renderer = effects._pipeline;
      expect(renderer._resources.cloudOccupancyAllPositive).toBe(true);
      expect(renderer._uniformMap.u_cloudOccupancyAllPositive()).toBe(true);
      for (const lod of [5, 6, 7]) {
        const size = 1 << (7 - lod);
        uploadedLevels.push(
          readTexture3DMip(
            effects._pipeline._resources.cloudOccupancyTexture,
            lod,
            size,
          ),
        );
      }
      for (let level = 0; level < uploadedLevels.length; level++) {
        expect(Math.min(...uploadedLevels[level]))
          .withContext(`${mode} occupancy LOD ${level + 5}`)
          .toBeGreaterThan(0);
      }
      for (let level = 0; level < uploadedLevels.length - 1; level++) {
        const children = uploadedLevels[level];
        const parents = uploadedLevels[level + 1];
        const childSize = 1 << (2 - level);
        const parentSize = childSize / 2;
        for (let z = 0; z < childSize; z++) {
          for (let y = 0; y < childSize; y++) {
            for (let x = 0; x < childSize; x++) {
              const child = children[(z * childSize + y) * childSize + x];
              const parent =
                parents[
                  (Math.floor(z / 2) * parentSize + Math.floor(y / 2)) *
                    parentSize +
                    Math.floor(x / 2)
                ];
              expect(parent)
                .withContext(
                  `${mode} occupancy LOD ${level + 6} parent of ${x},${y},${z}`,
                )
                .toBeGreaterThanOrEqual(child);
            }
          }
        }
      }

      if (mode === "globe") {
        const positive = createLutBuffers(mode);
        new Uint8Array(positive.cloudShape).fill(1);
        renderer.publishResources(scene.context, positive);
        expect(renderer._resources.cloudOccupancyAllPositive).toBe(true);
        expect(renderer._uniformMap.u_cloudOccupancyAllPositive()).toBe(true);
        const forcedQuery = cloudSource.replace(
          "if (u_cloudOccupancyAllPositive) {",
          "if (false) {",
        );
        expect(forcedQuery).not.toBe(cloudSource);
        const fragment = `precision highp float;
          precision highp sampler3D;
          uniform sampler3D u_cloudOccupancyTexture;
          void main() {
            int column = int(gl_FragCoord.x);
            float height = column == 0 ? 850.0 :
              (column == 1 ? -100.0 : 10000.0);
            float bound = sceneGISCloudOccupancyBound(
              u_cloudOccupancyTexture,
              vec3(0.0, 0.0, height), vec3(0.0, 0.0, height + 10.0),
              vec3(6378137.0, 0.0, 0.0),
              vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0),
              vec3(1.0, 0.0, 0.0), vec3(0.0),
              vec3(6378137.0, 6378137.0, 6356752.314245),
              vec2(0.0), vec2(0.0), 0.0, 4500.0, 1, 10.0, 1.0);
            out_FragColor = vec4(bound);
          }`;
        const context = scene.context;
        const probe = function (library) {
          const program = createEnvironmentEffectsProgramForSpecs(
            context,
            fragment,
            true,
            [],
            library,
          );
          try {
            return executeHalfFloatQuad(program._fragmentShaderSource.sources, {
              width: 3,
              defines: program._fragmentShaderSource.defines,
              uniformMap: renderer._uniformMap,
            });
          } finally {
            program.destroy();
          }
        };
        const bounds = probe(cloudSource);
        expect(bounds).toEqual(probe(forcedQuery));
        expect(bounds).toEqual([
          [1.0, 1.0, 1.0, 1.0],
          [0.0, 0.0, 0.0, 0.0],
          [0.0, 0.0, 0.0, 0.0],
        ]);
        new Uint8Array(positive.cloudShape)[17] = 0;
        renderer.publishResources(context, positive);
        expect(renderer._resources.cloudOccupancyAllPositive).toBe(false);
        expect(renderer._uniformMap.u_cloudOccupancyAllPositive()).toBe(false);
        new Uint8Array(positive.cloudShape)[17] = 1;
        renderer.publishResources(context, positive);
        expect(renderer._resources.cloudOccupancyAllPositive).toBe(true);
        expect(renderer._uniformMap.u_cloudOccupancyAllPositive()).toBe(true);
      }
      effects.cloudQuality = "high";
      effects.cloudPreset = "cumulus";
      effects.cloudCoverage = 1.0;
      effects.cloudDensity = 0.001;
      effects._pipeline.publishResources(
        scene.context,
        createThinCloudBuffers(mode),
      );
      expect(renderer._resources.cloudOccupancyAllPositive).toBe(false);
      expect(renderer._uniformMap.u_cloudOccupancyAllPositive()).toBe(false);
      installControlledAtmosphereTextures(mode);
      scene.canvas.width = 64;
      scene.canvas.height = 32;
      const phase = { x: 0.0, y: 0.0 };
      const product = renderControlledCloudSample(
        mode,
        phase,
        false,
        false,
        shallowDirection,
      );
      const resources = effects._pipeline._resources;
      const originalLinear = resources.cloudProgram;
      const originalLogarithmic = resources.cloudLogDepthProgram;
      const exhaustiveProgram = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudFragmentSource,
        mode === "globe",
        [],
        exhaustiveCloudSource,
      );
      try {
        resources.cloudProgram = exhaustiveProgram;
        resources.cloudLogDepthProgram = exhaustiveProgram;
        const exhaustive = renderControlledCloudSample(
          mode,
          phase,
          false,
          false,
          shallowDirection,
        );
        let differingPixels = 0;
        let maximumColorDelta = 0.0;
        let maximumTransmittanceDelta = 0.0;
        let firstDifference;
        for (let index = 0; index < product.liveSamples.length; index++) {
          const productColor = product.liveSamples[index].color;
          const exhaustiveColor = exhaustive.liveSamples[index].color;
          let differs = false;
          for (let channel = 0; channel < 4; channel++) {
            const delta = Math.abs(
              productColor[channel] - exhaustiveColor[channel],
            );
            maximumColorDelta = Math.max(maximumColorDelta, delta);
            differs ||= delta > 0.0;
            if (channel === 3) {
              maximumTransmittanceDelta = Math.max(
                maximumTransmittanceDelta,
                delta,
              );
            }
          }
          if (differs) {
            differingPixels++;
            firstDifference ??= {
              index,
              productColor,
              exhaustiveColor,
              productDistances: product.liveSamples[index].distances,
              exhaustiveDistances: exhaustive.liveSamples[index].distances,
            };
          }
        }
        const occupancyComparison = JSON.stringify({
          mode,
          differingPixels,
          maximumColorDelta,
          maximumTransmittanceDelta,
          firstDifference,
        });
        expect(maximumColorDelta)
          .withContext(
            `${mode} occupancy color versus exhaustive density ${occupancyComparison}`,
          )
          .toBeLessThanOrEqual(0.0005);
        expect(maximumTransmittanceDelta)
          .withContext(
            `${mode} occupancy transmittance versus exhaustive density ${occupancyComparison}`,
          )
          .toBe(0.0);
        expect(product.liveRaw.distance)
          .withContext(`${mode} occupancy distance versus exhaustive density`)
          .toEqual(exhaustive.liveRaw.distance);
        let supportedPixels = 0;
        let attenuatedSupportedPixels = 0;
        for (let index = 0; index < exhaustive.liveSamples.length; index++) {
          const reference = exhaustive.liveSamples[index];
          if (reference.distances[3] <= 0.5) {
            continue;
          }
          supportedPixels++;
          const accelerated = product.liveSamples[index];
          expect(accelerated.distances[3])
            .withContext(`${mode} support pixel ${index}`)
            .toBeGreaterThan(0.5);
          expect(accelerated.distances[1])
            .withContext(`${mode} front pixel ${index}`)
            .toBeGreaterThan(0.0);
          if (accelerated.color[3] < 1.0) {
            attenuatedSupportedPixels++;
          }
        }
        expect(supportedPixels).withContext(mode).toBeGreaterThan(0);
        expect(attenuatedSupportedPixels).withContext(mode).toBeGreaterThan(0);
      } finally {
        resources.cloudProgram = originalLinear;
        resources.cloudLogDepthProgram = originalLogarithmic;
        exhaustiveProgram.destroy();
        disconnectControlledCloudMode();
      }
    }
  });

  it("replays sixteen compiled real-asset material phases in Globe and adapted Planar", async function () {
    const localDirection = new Cartesian3(0.0, 0.94, 0.342);
    const phases = [];
    for (const y of [0.0, 60000.0, 120000.0, 180000.0]) {
      for (const x of [0.0, 60000.0, 120000.0, 180000.0]) {
        phases.push({ x, y });
      }
    }
    const results = { globe: [], planar: [] };
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      scene.canvas.width = 96;
      scene.canvas.height = 64;
      effects.cloudCoverage = 0.45;
      installFixedCloudStbn();
      const liveAtmospherePhase = { x: 90000.0, y: 30000.0 };
      const liveAtmosphereA = renderControlledCloudSample(
        mode,
        liveAtmospherePhase,
        false,
        false,
        localDirection,
      );
      const liveAtmosphereB = renderControlledCloudSample(
        mode,
        liveAtmospherePhase,
        false,
        false,
        localDirection,
      );
      expect(liveAtmosphereB.liveRaw.color)
        .withContext(`${mode} real assets + live A2 atmosphere color`)
        .toEqual(liveAtmosphereA.liveRaw.color);
      expect(liveAtmosphereB.liveRaw.distance)
        .withContext(`${mode} real assets + live A2 atmosphere distance`)
        .toEqual(liveAtmosphereA.liveRaw.distance);
      installControlledAtmosphereTextures(mode);
      for (const phase of phases) {
        const sample = renderControlledCloudSample(
          mode,
          phase,
          false,
          false,
          localDirection,
        );
        const replay = renderControlledCloudSample(
          mode,
          phase,
          false,
          false,
          localDirection,
        );
        expect(replay.liveRaw.color)
          .withContext(`${mode} real-asset color phase=${phase.x},${phase.y}`)
          .toEqual(sample.liveRaw.color);
        expect(replay.liveRaw.distance)
          .withContext(
            `${mode} real-asset distance phase=${phase.x},${phase.y}`,
          )
          .toEqual(sample.liveRaw.distance);
        results[mode].push(
          sample.liveSamples.map(({ color, distances }) => {
            const transmittance = color[3];
            const opacity = 1.0 - transmittance;
            return {
              active: distances[3] > 0.5 && opacity > 0.0,
              opacity,
              radianceRgb: color.slice(0, 3),
              densityIntegral:
                -Math.log(Math.max(transmittance, 1.0e-8)) / 0.001,
              sourceRgb: color
                .slice(0, 3)
                .map((value) => value / Math.max(opacity, 1.0e-8)),
              frontDistance: distances[1] * 1000000.0,
              meanDistance: distances[0] * 1000000.0,
            };
          }),
        );
      }
      disconnectControlledCloudMode();
    }

    let activePhases = 0;
    const activeSamples = { planar: [], globe: [] };
    for (let index = 0; index < phases.length; index++) {
      const planarSamples = results.planar[index];
      const globeSamples = results.globe[index];
      const phaseContext = `phase=${phases[index].x},${phases[index].y}`;
      expect(planarSamples.length).withContext(phaseContext).toBeGreaterThan(0);
      expect(globeSamples.length).withContext(phaseContext).toBeGreaterThan(0);
      let phaseActive = false;
      for (const mode of ["planar", "globe"]) {
        const samples = results[mode][index];
        for (let pixel = 0; pixel < samples.length; pixel++) {
          const sample = samples[pixel];
          if (!sample.active) {
            continue;
          }
          phaseActive = true;
          const context = `${phaseContext}/pixel=${pixel}/${mode}`;
          expect(sample.densityIntegral)
            .withContext(context)
            .toBeGreaterThan(0.0);
          expect(sample.frontDistance)
            .withContext(context)
            .toBeGreaterThanOrEqual(500.0);
          expect(sample.meanDistance)
            .withContext(context)
            .toBeGreaterThanOrEqual(sample.frontDistance);
          expect(sample.meanDistance)
            .withContext(context)
            .toBeLessThanOrEqual(1000000.0);
          activeSamples[mode].push(sample);
        }
      }
      if (phaseActive) {
        activePhases++;
      }
    }
    expect(activePhases).toBeGreaterThanOrEqual(4);
    expect(activePhases).toBeLessThanOrEqual(16);
    expect(activeSamples.planar.length).toBeGreaterThan(0);
    expect(activeSamples.globe.length).toBeGreaterThan(0);
    const mean = (values) =>
      values.reduce((sum, value) => sum + value, 0.0) / values.length;
    const distribution = function (mode) {
      const samples = activeSamples[mode];
      const totalOpacity = samples.reduce(
        (sum, sample) => sum + sample.opacity,
        0.0,
      );
      const sourceRgb = [0, 1, 2].map(
        (channel) =>
          samples.reduce(
            (sum, sample) => sum + sample.radianceRgb[channel],
            0.0,
          ) / Math.max(totalOpacity, 1.0e-8),
      );
      return {
        densityIntegral: mean(samples.map((sample) => sample.densityIntegral)),
        sourceRgb,
        frontDistance: mean(samples.map((sample) => sample.frontDistance)),
        meanDistance: mean(samples.map((sample) => sample.meanDistance)),
      };
    };
    const planarDistribution = distribution("planar");
    const globeDistribution = distribution("globe");
    for (const [mode, distribution] of Object.entries({
      planar: planarDistribution,
      globe: globeDistribution,
    })) {
      expect(distribution.densityIntegral)
        .withContext(`${mode}/real-asset density`)
        .toBeGreaterThan(0.0);
      expect(distribution.sourceRgb.every(Number.isFinite))
        .withContext(`${mode}/real-asset source`)
        .toBe(true);
      expect(distribution.frontDistance)
        .withContext(`${mode}/real-asset front`)
        .toBeGreaterThan(0.0);
      expect(distribution.meanDistance)
        .withContext(`${mode}/real-asset mean`)
        .toBeGreaterThanOrEqual(distribution.frontDistance);
    }
  });

  it("adapts P8 authored density, fixed-Z phases and shadow layers on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const renderer = effects._pipeline;
    const resources = renderer._resources;
    try {
      expect(
        new SceneGISEnvironmentEffects({
          mode: "planar",
          world: effects._world,
        }).cloudDensity,
      ).toBe(1.0);
      installControlledCloudTestTextures("planar");
      let origin = new Cartesian2(17, 23);
      let local = new Cartesian3(0, 0, 1800);
      const offset = new Cartesian2();
      let coverage = 1.0;
      let preset = 0;
      let footprint = 1.0;
      const fragment = `precision highp float;
        precision highp sampler3D;
        uniform sampler3D u_cloudShapeTexture;
        uniform sampler3D u_cloudDetailTexture;
        uniform sampler2D u_cloudWeatherTexture;
        uniform sampler2D u_cloudTurbulenceTexture;
        uniform vec2 u_specOrigin;
        uniform vec2 u_specOffset;
        uniform vec3 u_specLocal;
        uniform float u_specCoverage;
        uniform float u_specFootprint;
        uniform int u_specPreset;
        void main() {
          float gradient;
          float density = sceneGISCloudDensitySample(
            u_cloudShapeTexture, u_cloudDetailTexture,
            u_cloudWeatherTexture, u_cloudTurbulenceTexture,
            u_specLocal, vec3(0.0), vec3(0.0), u_specOrigin, u_specOffset,
            1500.0, 4500.0, u_specCoverage, u_specPreset, 1.0,
            u_specFootprint, 0.5, gradient);
          float bottom; float thickness;
          sceneGISCloudPresetSupport(u_specPreset, 1500.0, 4500.0, bottom, thickness);
          out_FragColor = vec4(density, gradient, bottom / 10000.0, thickness / 10000.0);
        }`;
      const uniformMap = {
        ...renderer._uniformMap,
        u_specOrigin: () => origin,
        u_specOffset: () => offset,
        u_specLocal: () => local,
        u_specCoverage: () => coverage,
        u_specFootprint: () => footprint,
        u_specPreset: () => preset,
      };
      const probe = (shadow = false) =>
        executeHalfFloatQuad(
          [atmosphereSource, cloudShadowSource, cloudSource, fragment],
          { uniformMap, defines: shadow ? ["SCENEGIS_CLOUD_SHADOW_PASS"] : [] },
        )[0];
      // A solid authored stratus sample halfway up its sole layer has sigma
      // 0.2 * (0.5 * 0.75 + 0.25), independently of the public multiplier.
      preset = 1;
      local.z = 2350;
      expect(probe()[0]).toBeCloseTo(0.125, 3);
      expect(probe()[1]).toBeCloseTo(0.75, 3);
      expect(probe(true).slice(0, 2)).toEqual(probe().slice(0, 2));
      coverage = 0;
      expect(probe()[0]).toBe(0);
      coverage = 1;
      local.z = 1750;
      expect(probe()[0]).toBe(0);
      local.z = 2950;
      expect(probe()[0]).toBe(0);
      preset = 2;
      local.z = 8500;
      expect(probe()[0]).toBeCloseTo(0.003 * 0.625, 5);
      expect(probe(true)[0]).toBe(0);
      preset = 3;
      expect(probe(true)[0]).toBe(0);
      local.z = 2100;
      expect(probe()[0]).toBeGreaterThan(0.125);
      expect(probe(true).slice(0, 2)).toEqual(probe().slice(0, 2));
      expect(probe(true)[2]).toBeCloseTo(0.15, 3);
      expect(probe(true)[3]).toBeCloseTo(0.145, 3);

      // A periodic R8 volume: the CPU phase reduction must preserve sub-metre
      // motion at large custom XY, and shadow/cloud adapters must agree.
      renderer.publishResources(
        scene.context,
        createThinCloudBuffers("planar"),
      );
      preset = 1;
      local = new Cartesian3(11.25, 0.5, 2350);
      Cartesian3.fromElements(
        2000000017.25,
        -1700000023.5,
        99,
        renderer._frame.cameraPosition,
      );
      const phase = renderer._uniformMap.u_planarCloudMaterialOrigin();
      expect(renderer._uniformMap.u_planarCloudMaterialOrigin()).toBe(phase);
      Cartesian3.clone(
        renderer._frame.cameraPosition,
        renderer._cloudShadowPass._origin,
      );
      expect(renderer._uniformMap.u_planarShadowMaterialOrigin()).toEqual(
        phase,
      );
      expect(phase.x).toBe(80017.25);
      expect(phase.y).toBe(159976.5);
      origin = Cartesian2.clone(phase);
      const large = probe();
      renderer._frame.cameraPosition.x += 0.25;
      origin = Cartesian2.clone(
        renderer._uniformMap.u_planarCloudMaterialOrigin(),
      );
      local.x -= 0.25;
      expect(probe()).toEqual(large);
      origin.x += 125;
      offset.x -= 125;
      expect(probe()).toEqual(large);
      expect(probe(true).slice(0, 2)).toEqual(probe().slice(0, 2));
      footprint = 5000;
      expect(probe().every(Number.isFinite)).toBe(true);

      const current = renderer._resources;
      // A below-horizon Sun selects LUT texels without a direct beam.
      // A separate zenith primary probes the direct spectral conversion.
      const transmission = [0.8, 0.7, 0.6];
      const diffuse = [0.1, 0.12, 0.16];
      copyConstantHalfTexture(current.transmittanceTexture, [
        ...transmission,
        1,
      ]);
      copyConstantHalfTexture(current.irradianceTexture, [...diffuse, 1]);
      const incidentFragment = `precision highp float;
        uniform sampler2D u_transmittanceTexture;
        uniform sampler2D u_irradianceTexture;
        void main() {
          vec3 sun; vec3 sky;
          sceneGISCloudIncidentIrradiance(u_transmittanceTexture,
            u_irradianceTexture, vec3(0.0, 0.0, 2000.0), vec3(0.0),
            vec3(0.0, 0.0, -1.0), vec3(0.0, 0.0, 1.0), vec3(1.0), sun, sky);
          out_FragColor = vec4(gl_FragCoord.x < 1.0 ? sun : sky, 1.0);
        }`;
      const incidents = executeHalfFloatQuad(
        [atmosphereSource, cloudShadowSource, cloudSource, incidentFragment],
        {
          width: 2,
          uniformMap: {
            ...renderer._uniformMap,
            u_nightAmbientIntensity: () => 0,
          },
        },
      );
      const solar = [1.474, 1.8504, 1.91198];
      for (let c = 0; c < 3; c++) {
        expect(incidents[0][c]).toBeCloseTo(
          transmission[c] * solar[c] * sunToScene[c],
          2,
        );
        expect(incidents[1][c]).toBeCloseTo(diffuse[c] * skyToScene[c], 2);
      }

      // Current formats and mip budget are asserted on the actual resources.
      expect(current.cloudShapeTexture.pixelFormat).toBe(PixelFormat.RED);
      expect(current.cloudShapeTexture.sizeInBytes).toBe(2396745);
      expect(current.cloudDetailTexture.sizeInBytes).toBe(37449);
      expect(current.cloudWeatherTexture.sizeInBytes).toBe(1398101);
      expect(current.cloudTurbulenceTexture.sizeInBytes).toBe(87381);
      expect(current.cloudTurbulenceTexture.depth).toBeUndefined();
      expect(current.cloudStbnTexture.sizeInBytes).toBe(1048576);
      expect(resources.cloudShapeTexture.isDestroyed()).toBe(true);
      const textures = [
        current.cloudShapeTexture,
        current.cloudOccupancyTexture,
        current.cloudDetailTexture,
        current.cloudWeatherTexture,
        current.cloudTurbulenceTexture,
        current.cloudStbnTexture,
      ];
      disconnectControlledCloudMode();
      for (const texture of textures) {
        expect(texture.isDestroyed()).toBe(true);
      }
    } finally {
      if (scene !== undefined) {
        disconnectControlledCloudMode();
      }
    }
  });

  it("integrates Planar P6 thin near clouds and the complete far segment on the actual GPU", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    // Isolate quadrature from texture authoring with an analytic density box.
    // The actual product march, slab clipping, jitter and Beer integration run.
    const analyticSource = `uniform vec2 u_specDensityRange;\n${cloudSource}`
      .replace(
        /float occupancy = sceneGISCloudOccupancyBound\([\s\S]*?coarseFootprint\);/,
        "float occupancy = 1.0;",
      )
      .replace(
        /float normalizedDensity = sceneGISCloudDensitySample\([\s\S]*?\) \* visibility;/,
        `float normalizedDensity = distance >= u_specDensityRange.x &&
            distance < u_specDensityRange.y ? 1.0 : 0.0;`,
      );
    const legacySource = analyticSource.replace(
      "bool planarProgressive = fineSteps > 1;",
      "bool planarProgressive = false;",
    );
    expect(analyticSource).not.toBe(cloudSource);
    expect(legacySource).not.toBe(analyticSource);
    const probeFragment =
      `uniform float u_specDistance;\n${cloudFragmentSource}`
        .replace(
          "    sceneGISMarchClouds(",
          `    localRayOrigin = vec3(0.0, 0.0, 1600.0);
    localRayDirection = vec3(1.0, 0.0, 0.0);
    distanceToGeometry = u_specDistance;
    dither = 0.5;
    sceneGISMarchClouds(`,
        )
        .replace(
          "out_FragData_0 = cloudColor;",
          "out_FragData_0 = vec4(cloudColor.a, cloudSamplingDiagnostics.xyz);",
        );
    let maximumDistance = 300000.0;
    let densityRange = new Cartesian2(100.0, 300.0);
    let density = 0.001;
    let fineSteps = 4;
    const uniformMap = {
      ...effects._pipeline._uniformMap,
      u_depthTexture: () => scene.context.defaultTexture,
      u_cloudBufferDimensions: () => new Cartesian2(1.0, 1.0),
      u_cloudDensity: () => density,
      u_cloudPrimarySteps: () => (fineSteps === 1 ? 32 : 64),
      u_cloudFineSteps: () => fineSteps,
      u_specDistance: () => maximumDistance,
      u_specDensityRange: () => densityRange,
    };
    const probe = (library = analyticSource) =>
      executeHalfFloatQuad(
        [atmosphereSource, cloudShadowSource, library, probeFragment],
        {
          defines: ["SCENEGIS_CLOUD_REPLAY_DENSITY_ONLY"],
          uniformMap,
        },
      )[0];
    try {
      const thin = probe();
      expect(Math.abs(thin[0] - Math.exp(-0.2)))
        .withContext("200 m near support within a 300 km horizontal path")
        .toBeLessThan(0.012);
      expect(Math.abs(probe(legacySource)[0] - Math.exp(-0.2)))
        .withContext("legacy kilometre steps miss the entire near cloud")
        .toBeGreaterThan(0.15);
      expect(thin[1]).toBeGreaterThan(256);
      expect(thin[1]).toBeLessThanOrEqual(512);

      // Constant density measures every metre, including the last interval.
      densityRange = new Cartesian2(0.0, 1000000.0);
      density = 0.000001;
      for (const length of [125.0, 20333.0, 300000.0, 600000.0]) {
        maximumDistance = length;
        const value = probe();
        expect(
          Math.abs(value[0] - Math.exp(-Math.min(length, 300000) * density)),
        )
          .withContext(`complete clipped length ${length}`)
          .toBeLessThan(0.001);
        expect(value[1]).toBeLessThanOrEqual(512);
      }
      fineSteps = 1;
      const low = probe();
      expect(low[1]).toBe(32);
      expect(Math.abs(low[0] - Math.exp(-0.3))).toBeLessThan(0.001);
    } finally {
      disconnectControlledCloudMode();
    }
  });

  it("preserves resolved Planar P7 cloud solar extinction independently of the secondary step length", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    try {
      // A single occupied texel per period isolates projected-footprint loss.
      const buffers = createThinCloudBuffers("planar");
      const shape = new Uint8Array(buffers.cloudShape);
      for (let z = 0; z < 128; z++) {
        for (let y = 0; y < 128; y++) {
          shape.fill(
            y % 20 === 0 ? 255 : 0,
            (z * 128 + y) * 128,
            (z * 128 + y + 1) * 128,
          );
        }
      }
      effects._pipeline.publishResources(scene.context, buffers);
      const fragment = `precision highp float;
        precision highp sampler3D;
        uniform sampler3D u_cloudShapeTexture;
        uniform sampler3D u_cloudDetailTexture;
        uniform sampler2D u_cloudWeatherTexture;
        uniform sampler2D u_cloudTurbulenceTexture;
        uniform float u_specFootprint;
        uniform float u_specThickness;
        void main() {
          float coveredDistance;
          float tau = sceneGISCloudSunOpticalDepth(
            u_cloudShapeTexture, u_cloudDetailTexture,
            u_cloudWeatherTexture, u_cloudTurbulenceTexture,
            vec3(0.0, 0.0, 1000.0), vec3(0.0),
            vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0),
            vec3(0.0, 0.0, 1.0), vec3(0.0), vec3(1.0),
            vec2(0.0, 13.020833), vec3(0.0, 0.0, 1.0), vec2(0.0),
            0.0, u_specThickness, 0.45, 0.001, 0, 3, 1.0,
            u_specFootprint, coveredDistance);
          out_FragColor = vec4(tau, coveredDistance, 0.0, 1.0);
        }`;
      const oldFootprint = cloudSource.replace(
        "            footprintMeters,\n            0.5,\n            unusedHeightGradient)",
        "            (segmentEnd - segmentStart) / float(max(sunSteps, 1)),\n            0.5,\n            unusedHeightGradient)",
      );
      expect(oldFootprint).not.toBe(cloudSource);
      let footprint = 10.0;
      let thickness = 4500.0;
      const probe = (library) =>
        executeHalfFloatQuad(
          [atmosphereSource, cloudShadowSource, library, fragment],
          {
            uniformMap: {
              ...effects._pipeline._uniformMap,
              u_specFootprint: () => footprint,
              u_specThickness: () => thickness,
            },
          },
        )[0];
      const local = probe(cloudSource);
      expect(local[0])
        .withContext(
          "resolvable occupied column casts internal solar extinction",
        )
        .toBeGreaterThan(0.005);
      expect(Math.abs(local[1] - 700.0 / 3.0)).toBeLessThan(0.2);
      expect(probe(oldFootprint)[0])
        .withContext(
          "old kilometre integration footprint erases the same column",
        )
        .toBeLessThan(0.001);
      footprint = 5000.0;
      expect(probe(cloudSource)[0])
        .withContext("actual subpixel detail still receives mip filtering")
        .toBeLessThan(0.001);
      thickness = 3000.0;
      expect(probe(cloudSource)[1])
        .withContext("clip local coverage to layer top")
        .toBeCloseTo(50.0, 1);
      thickness = 500.0;
      expect(probe(cloudSource)[1])
        .withContext("no upward intersection")
        .toBe(0.0);
    } finally {
      disconnectControlledCloudMode();
    }
  });

  it("combines Planar P7 local solar depth with the origin-relative Beer remainder", async function () {
    await connectControlledCloudMode("planar");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      disconnectControlledCloudMode();
      return;
    }
    const renderer = effects._pipeline;
    expect(
      renderer._uniformMap.u_sceneGISCloudShadowCameraRelativePosition(),
    ).toBe(renderer._cloudShadowPass._cameraRelative);
    const atlas = new Texture({
      context: scene.context,
      width: 2,
      height: 2,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.HALF_FLOAT,
    });
    const matrix = Matrix4.clone(Matrix4.IDENTITY);
    matrix[0] = 0.1;
    matrix[5] = 0.1;
    matrix[12] = -2.0;
    matrix[13] = 1.9;
    const relativeCamera = new Cartesian3(17.0, -23.0, 9876.0);
    let shadowTop = 3000.0;
    const shadowUniforms = {
      u_sceneGISCloudShadowAtlas: () => atlas,
      u_sceneGISCloudShadowMatrices: () => [matrix, matrix, matrix],
      u_sceneGISCloudShadowIntervals: () => [
        new Cartesian2(0.0, 10000.0),
        new Cartesian2(10000.0, 20000.0),
        new Cartesian2(20000.0, 30000.0),
      ],
      u_sceneGISCloudShadowCascadeCount: () => 1,
      u_sceneGISShadowSunDirection: () => Cartesian3.UNIT_Z,
      u_sceneGISShadowCloudTop: () => shadowTop,
      u_sceneGISCloudShadowCameraRelativePosition: () => relativeCamera,
    };
    // Cloud tracing owns a copy of the uniform map with a stable frustum.
    const traceUniforms = renderer._resources.cloudCommand.uniformMap;
    const originalUniforms = { ...traceUniforms };
    const logDepth = scene.frameState.useLogDepth;
    try {
      copyConstantHalfTexture(atlas, [0.0, 0.002, 80.0, 0.0]);
      const values = executeHalfFloatQuad(
        [
          cloudShadowSource,
          `
        void main() {
          int column = int(gl_FragCoord.x);
          vec3 position = vec3(column == 3 ? 1000.0 : 3.0, 4.0, 1500.0);
          float distance = column == 2 ? 20000.0 : 1000.0;
          float covered = column == 1 ? 200.0 : 0.0;
          out_FragColor = vec4(sceneGISPlanarCloudBodyShadowOpticalDepth(
              position, distance, covered));
        }`,
        ],
        { width: 4, uniformMap: shadowUniforms },
      );
      expect(Math.abs(values[0][0] - 3.0))
        .withContext("relative XY and absolute Z")
        .toBeLessThan(0.005);
      expect(Math.abs(values[1][0] - 2.6))
        .withContext("exclude the entire local covered distance")
        .toBeLessThan(0.005);
      expect(values[2][0]).withContext("outside cascade distance").toBe(0.0);
      expect(values[3][0]).withContext("outside shadow UV").toBe(0.0);

      // Exercise the actual CloudFS call site; only intrinsic RGB can respond.
      installSolidCloudTestTextures();
      installControlledAtmosphereTextures("planar");
      scene.canvas.width = 8;
      scene.canvas.height = 8;
      shadowTop = 10000.0;
      matrix[0] = matrix[5] = matrix[12] = matrix[13] = 0.0;
      Object.assign(traceUniforms, shadowUniforms);
      traceUniforms.u_sceneGISShowCloudShadows = () => false;
      const local = renderControlledCloudSample("planar", 0.0, false, logDepth);
      traceUniforms.u_sceneGISShowCloudShadows = () => true;
      const combined = renderControlledCloudSample(
        "planar",
        0.0,
        false,
        logDepth,
      );
      expect(rgbEnergy(combined.color)).toBeLessThan(
        rgbEnergy(local.color) * 0.95,
      );
      expect(combined.color[3]).toBe(local.color[3]);
      expect(combined.distances).toEqual(local.distances);
    } finally {
      Object.assign(traceUniforms, originalUniforms);
      atlas.destroy();
      disconnectControlledCloudMode();
    }
  });

  it("reports bounded conservative cloud sampling across both worlds and every preset", async function () {
    const localDirection = new Cartesian3(0.0, 0.94, 0.342);
    const phases = [
      { x: 0.0, y: 0.0 },
      { x: 60000.0, y: 120000.0 },
      { x: 120000.0, y: 60000.0 },
      { x: 180000.0, y: 180000.0 },
    ];
    const presets = ["cumulus", "stratus", "cirrus", "mixed"];
    const reports = {};

    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      scene.canvas.width = 32;
      scene.canvas.height = 16;
      effects.cloudCoverage = 0.45;
      effects.cloudQuality = "high";
      installControlledAtmosphereTextures(mode);
      installFixedCloudStbn();
      const resources = effects._pipeline._resources;
      const originalLinear = resources.cloudProgram;
      const originalLogarithmic = resources.cloudLogDepthProgram;
      const diagnosticLinear = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudFragmentSource,
        mode === "globe",
        ["SCENEGIS_CLOUD_SAMPLING_DIAGNOSTICS"],
      );
      const diagnosticLogarithmic = createEnvironmentEffectsProgramForSpecs(
        scene.context,
        cloudFragmentSource,
        mode === "globe",
        [
          "LOG_DEPTH",
          "LOG_DEPTH_READ_ONLY",
          "SCENEGIS_CLOUD_SAMPLING_DIAGNOSTICS",
        ],
      );
      resources.cloudProgram = diagnosticLinear;
      resources.cloudLogDepthProgram = diagnosticLogarithmic;
      reports[mode] = {};
      try {
        for (const preset of presets) {
          effects.cloudPreset = preset;
          const samples = [];
          for (let index = 0; index < phases.length; index++) {
            const rendered = renderControlledCloudSample(
              mode,
              phases[index],
              index % 2 === 1,
              index >= 2,
              localDirection,
            );
            samples.push(
              ...rendered.liveSamples
                .map(({ color }) => color)
                .filter((value) => value[0] > 0.0),
            );
          }
          const summary = samples.reduce(
            (result, value) => {
              result.rays++;
              result.coarse += value[0];
              result.fine += value[1];
              result.skipped += value[2];
              result.earlyOut += value[3] > 0.5 ? 1 : 0;
              result.maxCoarse = Math.max(result.maxCoarse, value[0]);
              return result;
            },
            {
              rays: 0,
              coarse: 0,
              fine: 0,
              skipped: 0,
              earlyOut: 0,
              maxCoarse: 0,
            },
          );
          reports[mode][preset] = summary;
          const context = JSON.stringify({ mode, preset, summary });
          expect(summary.rays).withContext(context).toBeGreaterThan(0);
          expect(summary.coarse)
            .withContext(context)
            .toBeLessThanOrEqual(summary.rays * (mode === "globe" ? 500 : 512));
          expect(summary.fine).withContext(context).toBeGreaterThan(0);
          expect(summary.fine)
            .withContext(context)
            .toBeLessThanOrEqual(summary.coarse - summary.skipped);
          expect(summary.skipped)
            .withContext(context)
            .toBeLessThan(summary.coarse);
          expect(summary.earlyOut)
            .withContext(context)
            .toBeLessThanOrEqual(summary.rays);
        }
        expect(
          Object.values(reports[mode]).reduce(
            (sum, value) => sum + value.skipped,
            0,
          ),
        )
          .withContext(JSON.stringify(reports[mode]))
          .toBeGreaterThan(0);
        const maximumCoarse = Math.max(
          ...Object.values(reports[mode]).map((value) => value.maxCoarse),
        );
        if (mode === "globe") {
          expect(maximumCoarse)
            .withContext("Globe progressive schedule exceeds the old ceiling")
            .toBeGreaterThan(64);
        } else {
          expect(maximumCoarse)
            .withContext("Planar progressive schedule exceeds the old ceiling")
            .toBeGreaterThan(64);
        }
      } finally {
        resources.cloudProgram = originalLinear;
        resources.cloudLogDepthProgram = originalLogarithmic;
        diagnosticLinear.destroy();
        diagnosticLogarithmic.destroy();
        disconnectControlledCloudMode();
      }
    }
  });

  it("matches the real A2 atmosphere adapters under controlled cloud material", async function () {
    const results = {};
    const localDirection = new Cartesian3(0.0, 0.94, 0.342);
    for (const mode of ["planar", "globe"]) {
      await connectControlledCloudMode(mode);
      if (!SceneGISEnvironmentEffects.isSupported(scene)) {
        disconnectControlledCloudMode();
        return;
      }
      effects.cloudCoverage = 1.0;
      installControlledCloudTestTextures(mode, false);
      const sample = renderControlledCloudSample(
        mode,
        { x: 60000.0, y: 0.0 },
        false,
        false,
        localDirection,
      );
      const transmittance = sample.liveColor[3];
      const opacity = 1.0 - transmittance;
      results[mode] = {
        transmittance,
        densityIntegral:
          -Math.log(Math.max(transmittance, 1.0e-8)) / effects.cloudDensity,
        sourceRgb: sample.liveColor
          .slice(0, 3)
          .map((value) => value / Math.max(opacity, 1.0e-8)),
        frontDistance: sample.liveDistances[1] * 1000000.0,
        meanDistance: sample.liveDistances[0] * 1000000.0,
      };
      expect(sample.distances[3]).withContext(mode).toBeGreaterThan(0.5);
      disconnectControlledCloudMode();
    }

    const report = JSON.stringify(results);
    for (const [mode, result] of Object.entries(results)) {
      expect(result.densityIntegral)
        .withContext(`${mode}/${report}`)
        .toBeGreaterThan(0.0);
      expect(result.sourceRgb.every(Number.isFinite))
        .withContext(`${mode}/${report}`)
        .toBe(true);
    }
    expect(results.planar.frontDistance)
      .withContext(report)
      .toBeGreaterThanOrEqual(500.0);
    expect(results.globe.frontDistance)
      .withContext(report)
      .toBeGreaterThanOrEqual(500.0);
    expect(results.planar.meanDistance)
      .withContext(report)
      .toBeGreaterThanOrEqual(results.planar.frontDistance);
    expect(results.globe.meanDistance)
      .withContext(report)
      .toBeGreaterThanOrEqual(results.globe.frontDistance);
  });

  it("renders off-center planar cloud MRT through both frusta and depth variants", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = true;
    effects.cloudCoverage = 1.0;
    effects.cloudDensity = 0.003;
    scene.canvas.width = 16;
    scene.canvas.height = 8;
    await publishPlanarResources();
    installSolidCloudTestTextures();
    // This oracle measures the nonphased grid; P9 covers all full-pixel phases.
    effects._pipeline._uniformMap.u_cloudTracePhased = () => false;

    const inputTexture = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: { arrayBufferView: new Uint8Array(8 * 4 * 4) },
    });
    const depthTexture = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
      pixelFormat: PixelFormat.DEPTH_COMPONENT,
      pixelDatatype: PixelDatatype.UNSIGNED_INT,
    });
    const depthColor = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
    });
    const depthFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [depthColor],
      depthTexture,
      destroyAttachments: false,
    });
    const clear = new ClearCommand({
      color: Color.BLACK,
      depth: 1.0,
      framebuffer: depthFramebuffer,
    });

    function renderDepth(rawDepth) {
      clear.depth = rawDepth;
      clear.execute(scene.context);
      effects._pipeline.executeHdr(
        scene.context,
        inputTexture,
        depthTexture,
        scene.context.defaultTexture,
      );
      const framebuffer = effects._pipeline._resources.cloudFramebuffer;
      const color = framebuffer.getColorTexture(0);
      const distances = framebuffer.getColorTexture(1);
      expect(color.width).toBe(4);
      expect(color.height).toBe(2);
      const samples = [];
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 4; x++) {
          samples.push({
            color: readHalfTexturePixel(color, x, y),
            distances: readHalfTexturePixel(distances, x, y),
          });
        }
      }
      return samples;
    }

    try {
      for (const orthographic of [false, true]) {
        if (orthographic) {
          scene.camera.switchToOrthographicFrustum();
          scene.camera.frustum.width = 8000.0;
        } else {
          scene.camera.switchToPerspectiveFrustum();
        }
        scene.camera.frustum.near = 1.0;
        scene.camera.frustum.far = 20000.0;
        const direction = Cartesian3.normalize(
          new Cartesian3(0.2, 0.3, 0.9327),
          new Cartesian3(),
        );
        const right = Cartesian3.normalize(
          Cartesian3.cross(direction, Cartesian3.UNIT_Z, new Cartesian3()),
          new Cartesian3(),
        );
        const up = Cartesian3.normalize(
          Cartesian3.cross(right, direction, new Cartesian3()),
          new Cartesian3(),
        );
        scene.camera.setView({
          destination: new Cartesian3(0.0, 0.0, 1000.0),
          orientation: { direction, up },
        });
        for (const logarithmicDepth of [false, true]) {
          scene.logarithmicDepthBuffer = logarithmicDepth;
          scene.renderForSpecs();
          for (const preset of ["cumulus", "stratus", "cirrus", "mixed"]) {
            effects.cloudPreset = preset;
            expectCloudReplayStagesExact(
              false,
              renderDepth,
              depthTexture,
              `planar/orthographic=${orthographic}/log=${logarithmicDepth}/preset=${preset}`,
            );
          }
          effects.cloudPreset = "cumulus";
          const near = renderDepth(0.001);
          const nearThresholdGeometry = renderDepth(5.0e-8);
          const far = renderDepth(0.9999);
          const farRaw = readCloudMrtRawBits();
          renderDepth(0.9999);
          const farReplayRaw = readCloudMrtRawBits();
          expect(farReplayRaw.color)
            .withContext(
              `planar owner MRT color orthographic=${orthographic} log=${logarithmicDepth}`,
            )
            .toEqual(farRaw.color);
          expect(farReplayRaw.distance)
            .withContext(
              `planar owner MRT distance orthographic=${orthographic} log=${logarithmicDepth}`,
            )
            .toEqual(farRaw.distance);
          const farThresholdGeometry = renderDepth(1.0 - 2.0e-7);
          const clearDepth = renderDepth(1.0);
          const reverseClearDepth = renderDepth(0.0);
          expect(reverseClearDepth).toEqual(clearDepth);
          expectRawCloudSamplesMatchLiveSegments(
            far,
            "planar",
            !orthographic,
            false,
          );
          expectRawCloudSamplesMatchLiveSegments(
            clearDepth,
            "planar",
            !orthographic,
          );
          const visibleSamples = [...far, ...clearDepth];
          for (const sample of visibleSamples) {
            expectFiniteHdrStorage(sample.color);
          }
          const cloudHits = visibleSamples.filter(
            (sample) => sample.distances[3] > 0.5,
          );
          expect(cloudHits.length)
            .withContext(
              `orthographic=${orthographic} logarithmicDepth=${logarithmicDepth}`,
            )
            .toBeGreaterThan(0);
          for (const sample of cloudHits) {
            expect(sample.distances[0]).toBeGreaterThanOrEqual(
              sample.distances[1],
            );
            expect(sample.color[3]).toBeLessThan(1.0);
          }
          for (const sample of near) {
            expect(sample.distances.slice(0, 2)).toEqual([0.0, 0.0]);
            // Empty cloud pixels retain the finite receiver for P10 reconstruction.
            expect(sample.distances[2]).toBeGreaterThan(0.0);
            expect(sample.distances[2]).toBeLessThan(1.0);
            expect(sample.distances[3]).toBe(0.0);
            expect(sample.color).toEqual([0.0, 0.0, 0.0, 1.0]);
          }
          for (const sample of nearThresholdGeometry) {
            expect(sample.distances.slice(0, 2)).toEqual([0.0, 0.0]);
            // Empty cloud pixels retain the finite receiver for P10 reconstruction.
            expect(sample.distances[2]).toBeGreaterThan(0.0);
            expect(sample.distances[2]).toBeLessThan(1.0);
            expect(sample.distances[3]).toBe(0.0);
            expect(sample.color).toEqual([0.0, 0.0, 0.0, 1.0]);
          }
          expect(
            farThresholdGeometry.some((sample) => sample.distances[3] > 0.5),
          )
            .withContext(
              `finite far geometry orthographic=${orthographic} logarithmicDepth=${logarithmicDepth}`,
            )
            .toBe(true);
          expect(effects._pipeline._resources.cloudCommand.shaderProgram).toBe(
            scene.frameState.useLogDepth
              ? effects._pipeline._resources.cloudLogDepthProgram
              : effects._pipeline._resources.cloudProgram,
          );
        }
      }
    } finally {
      depthFramebuffer.destroy();
      depthColor.destroy();
      depthTexture.destroy();
      inputTexture.destroy();
    }
  });

  it("renders off-center Globe shell MRT through both frusta and depth variants", async function () {
    scene = createScene({ orderIndependentTranslucency: false });
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
      showAtmosphere: false,
      showAerialPerspective: false,
      showHeightFog: false,
      showClouds: true,
      cloudCoverage: 1.0,
      cloudDensity: 0.003,
      // This MRT geometry fixture evaluates the legacy 1500-6000 m shell.
      cloudBaseHeight: 1500.0,
    });
    effects.connectedCallback({});
    effects.firstUpdate(scene, scene.frameState.time);
    await pollToPromise(function () {
      effects.update(scene, scene.frameState.time);
      return effects.ready;
    });
    scene.canvas.width = 16;
    scene.canvas.height = 8;
    installSolidCloudTestTextures();

    const inputTexture = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: { arrayBufferView: new Uint8Array(8 * 4 * 4) },
    });
    const depthTexture = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
      pixelFormat: PixelFormat.DEPTH_COMPONENT,
      pixelDatatype: PixelDatatype.UNSIGNED_INT,
    });
    const depthColor = new Texture({
      context: scene.context,
      width: 8,
      height: 4,
    });
    const depthFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [depthColor],
      depthTexture,
      destroyAttachments: false,
    });
    const clear = new ClearCommand({
      color: Color.BLACK,
      depth: 1.0,
      framebuffer: depthFramebuffer,
    });

    function renderDepth(rawDepth) {
      clear.depth = rawDepth;
      clear.execute(scene.context);
      effects._pipeline._currentFrameDepthAvailable = true;
      effects._pipeline.executeHdr(
        scene.context,
        inputTexture,
        depthTexture,
        scene.context.defaultTexture,
      );
      const framebuffer = effects._pipeline._resources.cloudFramebuffer;
      const samples = [];
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 4; x++) {
          samples.push({
            color: readHalfTexturePixel(framebuffer.getColorTexture(0), x, y),
            distances: readHalfTexturePixel(
              framebuffer.getColorTexture(1),
              x,
              y,
            ),
          });
        }
      }
      return samples;
    }

    try {
      const destination = Cartesian3.fromDegrees(-75.0, 40.0, 1000.0);
      const localDirection = Cartesian3.normalize(
        new Cartesian3(0.3, 0.4, 0.866),
        new Cartesian3(),
      );
      const localRight = Cartesian3.normalize(
        Cartesian3.cross(localDirection, Cartesian3.UNIT_Z, new Cartesian3()),
        new Cartesian3(),
      );
      const localUp = Cartesian3.normalize(
        Cartesian3.cross(localRight, localDirection, new Cartesian3()),
        new Cartesian3(),
      );
      const localFrame = Transforms.eastNorthUpToFixedFrame(destination);
      const globeDirection = Cartesian3.normalize(
        Matrix4.multiplyByPointAsVector(
          localFrame,
          localDirection,
          new Cartesian3(),
        ),
        new Cartesian3(),
      );
      const globeUp = Cartesian3.normalize(
        Matrix4.multiplyByPointAsVector(localFrame, localUp, new Cartesian3()),
        new Cartesian3(),
      );
      for (const orthographic of [false, true]) {
        if (orthographic) {
          scene.camera.switchToOrthographicFrustum();
          scene.camera.frustum.width = 8000.0;
        } else {
          scene.camera.switchToPerspectiveFrustum();
        }
        scene.camera.frustum.near = 1.0;
        scene.camera.frustum.far = 20000.0;
        scene.camera.setView({
          destination,
          orientation: { direction: globeDirection, up: globeUp },
        });
        for (const logarithmicDepth of [false, true]) {
          scene.logarithmicDepthBuffer = logarithmicDepth;
          scene.renderForSpecs();
          for (const preset of ["cumulus", "stratus", "cirrus", "mixed"]) {
            effects.cloudPreset = preset;
            expectCloudReplayStagesExact(
              true,
              renderDepth,
              depthTexture,
              `globe/orthographic=${orthographic}/log=${logarithmicDepth}/preset=${preset}`,
            );
          }
          effects.cloudPreset = "cumulus";
          const near = renderDepth(0.001);
          const nearThresholdGeometry = renderDepth(5.0e-8);
          const far = renderDepth(0.9999);
          const farRaw = readCloudMrtRawBits();
          renderDepth(0.9999);
          const farReplayRaw = readCloudMrtRawBits();
          expect(farReplayRaw.color)
            .withContext(
              `globe owner MRT color orthographic=${orthographic} log=${logarithmicDepth}`,
            )
            .toEqual(farRaw.color);
          expect(farReplayRaw.distance)
            .withContext(
              `globe owner MRT distance orthographic=${orthographic} log=${logarithmicDepth}`,
            )
            .toEqual(farRaw.distance);
          const farThresholdGeometry = renderDepth(1.0 - 2.0e-7);
          const clearDepth = renderDepth(1.0);
          const reverseClearDepth = renderDepth(0.0);
          expect(reverseClearDepth).toEqual(clearDepth);
          expectRawCloudSamplesMatchLiveSegments(
            far,
            "globe",
            !orthographic,
            false,
          );
          expectRawCloudSamplesMatchLiveSegments(
            clearDepth,
            "globe",
            !orthographic,
          );
          const visibleSamples = [...far, ...clearDepth];
          for (const sample of visibleSamples) {
            expectFiniteHdrStorage(sample.color);
          }
          const cloudHits = visibleSamples.filter(
            (sample) => sample.distances[3] > 0.5,
          );
          expect(cloudHits.length)
            .withContext(
              `orthographic=${orthographic} logarithmicDepth=${logarithmicDepth}`,
            )
            .toBeGreaterThan(0);
          for (const sample of cloudHits) {
            expect(sample.distances[0]).toBeGreaterThanOrEqual(
              sample.distances[1],
            );
            expect(sample.color[3]).toBeLessThan(1.0);
          }
          for (const sample of near) {
            expect(sample.distances).toEqual([0.0, 0.0, 0.0, 0.0]);
            expect(sample.color).toEqual([0.0, 0.0, 0.0, 1.0]);
          }
          for (const sample of nearThresholdGeometry) {
            expect(sample.distances).toEqual([0.0, 0.0, 0.0, 0.0]);
            expect(sample.color).toEqual([0.0, 0.0, 0.0, 1.0]);
          }
          expect(
            farThresholdGeometry.some((sample) => sample.distances[3] > 0.5),
          )
            .withContext(
              `finite far geometry orthographic=${orthographic} logarithmicDepth=${logarithmicDepth}`,
            )
            .toBe(true);
          expect(effects._pipeline._resources.cloudCommand.shaderProgram).toBe(
            scene.frameState.useLogDepth
              ? effects._pipeline._resources.cloudLogDepthProgram
              : effects._pipeline._resources.cloudProgram,
          );
        }
      }
    } finally {
      depthFramebuffer.destroy();
      depthColor.destroy();
      depthTexture.destroy();
      inputTexture.destroy();
    }
  });

  it("retains the last-good cloud MRT when a quality resize fails", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showClouds = true;
    effects.cloudCoverage = 1.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -10000.0, 1000.0),
      orientation: {
        direction: new Cartesian3(0.0, 0.95, 0.3122499),
        up: new Cartesian3(0.0, -0.3122499, 0.95),
      },
    });
    await publishPlanarResources();
    scene.renderForSpecs();
    const resources = effects._pipeline._resources;
    const lastGood = resources.cloudFramebuffer;
    const managerPrototype = Object.getPrototypeOf(lastGood);
    const destroyLastGood = spyOn(lastGood, "destroy").and.callThrough();
    const expectedError = new Error("injected cloud framebuffer failure");
    const originalManagerUpdate = managerPrototype.update;
    const updateManager = spyOn(managerPrototype, "update").and.throwError(
      expectedError,
    );
    effects.cloudQuality = "high";
    scene.canvas.width = 4;
    scene.canvas.height = 4;

    expect(function () {
      scene.renderForSpecs();
    }).toThrow(expectedError);
    expect(resources.cloudFramebuffer).toBe(lastGood);
    expect(destroyLastGood).not.toHaveBeenCalled();
    updateManager.and.callThrough();
    disconnectControlledCloudMode();
    await connectControlledCloudMode("globe");
    scene.canvas.width = 9;
    scene.canvas.height = 5;
    effects.cloudQuality = "high";
    scene.renderForSpecs();
    const globeResources = effects._pipeline._resources;
    const globeGood = globeResources.cloudFramebuffer;
    const globeGoodFramebuffer = globeGood.framebuffer;
    const globeGoodColor = globeGood.getColorTexture(0);
    const globeGoodDistance = globeGood.getColorTexture(1);
    const history0 = globeResources.cloudHistoryFramebuffer0;
    const history1 = globeResources.cloudHistoryFramebuffer1;
    const destroyCandidate = spyOn(
      managerPrototype,
      "destroy",
    ).and.callThrough();
    let selectedCandidate;
    let interceptedUpdates = 0;
    updateManager.and.callFake(function (...args) {
      const [, width, height, numSamples, pixelDatatype, pixelFormat] = args;
      if (
        width === 5 &&
        height === 3 &&
        numSamples === 1 &&
        pixelDatatype === PixelDatatype.HALF_FLOAT &&
        pixelFormat === PixelFormat.RGBA &&
        this._colorAttachmentsLength === 2 &&
        !this._depth &&
        !this._depthStencil &&
        this !== globeGood &&
        this !== history0 &&
        this !== history1
      ) {
        selectedCandidate = this;
        interceptedUpdates++;
        throw expectedError;
      }
      return originalManagerUpdate.apply(this, args);
    });
    effects.cloudQuality = "medium";
    try {
      expect(function () {
        scene.renderForSpecs();
      }).toThrow(expectedError);
      expect(globeResources.cloudFramebuffer).toBe(globeGood);
      expect(globeGood.framebuffer).toBe(globeGoodFramebuffer);
      expect(globeGood.getColorTexture(0)).toBe(globeGoodColor);
      expect(globeGood.getColorTexture(1)).toBe(globeGoodDistance);
      expect(globeGoodFramebuffer.isDestroyed()).toBe(false);
      expect(globeGoodColor.isDestroyed()).toBe(false);
      expect(globeGoodDistance.isDestroyed()).toBe(false);
      expect(globeResources.cloudHistoryFramebuffer0).toBe(history0);
      expect(globeResources.cloudHistoryFramebuffer1).toBe(history1);
      expect(selectedCandidate).toBeDefined();
      expect(interceptedUpdates).toBe(1);
      expect(selectedCandidate).not.toBe(globeGood);
      expect(
        destroyCandidate.calls
          .all()
          .filter((call) => call.object === selectedCandidate).length,
      ).toBe(1);
      expect(selectedCandidate.framebuffer).toBeUndefined();
      expect(selectedCandidate.getColorTexture(0)).toBeUndefined();
      expect(selectedCandidate.getColorTexture(1)).toBeUndefined();
    } finally {
      updateManager.and.callThrough();
      disconnectControlledCloudMode();
    }
  });

  it("keeps cloud loops, MRT outputs, depth clipping, and A2/A3 composition bounded", function () {
    expect(cloudSource).toContain("SCENEGIS_CLOUD_PRIMARY_MAX_STEPS = 64");
    expect(cloudSource).toContain("SCENEGIS_CLOUD_FINE_MAX_STEPS = 4");
    expect(cloudSource).toContain("SCENEGIS_CLOUD_SUN_MAX_STEPS = 4");
    expect(cloudSource).toContain("SCENEGIS_GLOBE_CLOUD_MARCH_MAX_STEPS = 500");
    expect(cloudSource).toContain("SCENEGIS_GLOBE_CLOUD_LOW_MARCH_STEPS = 200");
    expect(cloudSource).toContain("SCENEGIS_CLOUD_MAX_DISTANCE = 300000.0");
    expect(cloudSource).toContain("accumulatedTransmittance <= 0.01");
    expect(cloudSource).toContain("if (occupancy <= 1.0e-5)");
    expect(cloudSource).toContain("sceneGISCloudOccupancyBound");
    expect(cloudSource).toContain("sampler3D occupancyTexture");
    expect(cloudSource).toContain("ceil(log2(max(");
    expect(cloudSource).toContain("minimumRetainedFeature * 0.5");
    expect(cloudSource).toContain("fineStep >= intervalFineSteps");
    expect(globeCloudSource).toMatch(/textureLod\(\s*shapeTexture/);
    expect(globeCloudSource).toMatch(/textureLod\(\s*detailTexture/);
    expect(globeCloudSource).toMatch(/textureLod\(\s*turbulenceTexture/);
    expect(globeCloudSource).toMatch(/textureLod\(\s*weatherTexture/);
    expect(cloudSource.match(/float radialDelta =/g).length).toBe(1);
    expect(globeCloudSource).toContain(
      "length(globePosition) - SCENEGIS_BOTTOM_RADIUS",
    );
    expect(cloudSource).not.toContain(") -\n        SCENEGIS_BOTTOM_RADIUS");
    expect(cloudSource).toContain("distance * rayAngularFootprint");
    expect(cloudSource).toContain("1.0 - stepTransmittance");
    expect(cloudSource).toContain("sampler2D weatherTexture");
    expect(cloudSource).not.toContain("SCENEGIS_CLOUD_ENTRY_FADE");
    expect(cloudSource).toContain("SCENEGIS_CLOUD_WEATHER_SCALE = 240000.0");
    expect(cloudSource).toContain("sceneGISCloudLayerDescriptor");
    expect(cloudSource).toContain("sceneGISCloudPresetSupport");
    expect(
      cloudSource.match(/supportBaseHeight,/g).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      cloudSource.match(/supportThickness,/g).length,
    ).toBeGreaterThanOrEqual(2);
    expect(globeCloudSource).toContain("weatherDensity[layer]");
    expect(cloudSource).toContain("octave < 8");
    expect(cloudSource).toContain("sceneGISCloudSolarScattering");
    expect(cloudSource).not.toContain("threshold = 1.11 - cloudCoverage");
    expect(cloudFragmentSource).toContain("layout (location = 1) out vec4");
    expect(cloudFragmentSource).toContain("u_cloudOccupancyTexture");
    expect(cloudFragmentSource).toContain("distanceToGeometry");
    expect(cloudFragmentSource).toContain("vec2 cloudPixel = gl_FragCoord.xy");
    expect(cloudFragmentSource).toContain(
      "vec2 cloudCoordinates = cloudPixel / u_cloudBufferDimensions",
    );
    expect(cloudFragmentSource).toContain("if (!isClearDepth)");
    expect(cloudSource).toContain(
      "return rawDepth == 0.0 || (!u_linearSceneDepth && rawDepth == 1.0)",
    );
    expect(cloudSource).not.toContain("resolvedDepth == 0.0");
    expect(cloudFragmentSource).toContain(
      "sceneGISIsClearResolvedDepth(rawDepth)",
    );
    expect(cloudFragmentSource).toContain(
      "gl_FragCoord.xy + u_cloudDepthOffset * u_cloudBufferDimensions, rawDepth",
    );
    expect(cloudFragmentSource).toContain("ivec2 stbnPixel");
    expect(cloudFragmentSource).toMatch(/texelFetch\(\s*u_cloudStbnTexture/);
    expect(cloudFragmentSource).not.toContain("LOG_DEPTH");
    expect(cloudResolveFragmentSource).toContain(
      "float rawDepth = texture(u_depthTexture, depthCoordinates).r",
    );
    expect(cloudResolveFragmentSource).toContain(
      "sceneGISIsClearResolvedDepth(rawDepth)",
    );
    expect(cloudResolveFragmentSource).toContain("float sceneDistance = 1.0");
    expect(cloudResolveFragmentSource).toContain("if (!isClearDepth)");
    expect(cloudResolveFragmentSource).toContain("depthPixel, rawDepth");
    expect(cloudResolveFragmentSource).toContain("distanceWeightSum");
    expect(cloudResolveFragmentSource).toContain(
      "spatialDistance.a = sceneGISEncodeCloudShadowLength(",
    );
    expect(aerialFragmentSource).toContain("sceneGISSelectCloudSample");
    expect(aerialFragmentSource).toContain(
      "sceneGISIsClearResolvedDepth(rawDepth)",
    );
    expect(aerialFragmentSource).toContain("gl_FragCoord.xy, rawDepth");
    expect(aerialFragmentSource).toContain("fwidth(distances.y)");
    const cloudSelectionSource = aerialFragmentSource.slice(
      aerialFragmentSource.indexOf("bool sceneGISSelectCloudTexel"),
      aerialFragmentSource.indexOf("bool sceneGISSelectCloudSample"),
    );
    expect(cloudSelectionSource.indexOf("fwidth(distances.y)"))
      .withContext("derivative precedes invalid-distance branch")
      .toBeLessThan(cloudSelectionSource.indexOf("if (!cloudValid)"));
    expect(cloudSelectionSource.indexOf("fwidth(distances.y)"))
      .withContext("derivative precedes clear-depth branch")
      .toBeLessThan(cloudSelectionSource.indexOf("if (!clearDepth)"));
    expect(cloudSelectionSource.indexOf("fwidth(distances.y)"))
      .withContext("derivative precedes first early return")
      .toBeLessThan(cloudSelectionSource.indexOf("return false"));
    expect(aerialFragmentSource).toContain(
      "cloudColor.a = mix(1.0, cloudColor.a, visibility)",
    );
    expect(aerialFragmentSource).not.toContain("distances.y + 0.00025");
    for (const source of [
      aerialFragmentSource,
      cloudFragmentSource,
      cloudResolveFragmentSource,
    ]) {
      expect(source).not.toContain("rawDepth <= 1.0e-7");
      expect(source).not.toContain("1.0 - 5.0e-7");
    }
    expect(aerialFragmentSource).toContain(
      "sceneLinearRadiance * cloudColor.a + layerRadiance",
    );
    expect(aerialFragmentSource).toContain("layerRadiance /= opacity");
    expect(aerialFragmentSource).toContain("layerRadiance *= opacity");
    expect(cloudSource).not.toContain("backgroundRadianceScale");
    expect(cloudSource).not.toContain("aerialRadianceScale");
    expect(cloudSource).not.toContain("heightFogInscatteringScale");
  });

  it("matches bounded cloud support and energy-conserving segment references", function () {
    function planarSegment(originZ, directionZ, maximumDistance, base, top) {
      if (Math.abs(directionZ) < 1.0e-7) {
        return originZ >= base && originZ <= top
          ? [0.0, Math.min(maximumDistance, 300000.0)]
          : undefined;
      }
      const first = (base - originZ) / directionZ;
      const second = (top - originZ) / directionZ;
      const start = Math.max(Math.min(first, second), 0.0);
      const end = Math.min(
        Math.max(first, second),
        maximumDistance,
        start + 300000.0,
      );
      return end > start ? [start, end] : undefined;
    }
    expect(planarSegment(1000.0, 1.0, 10000.0, 1500.0, 6000.0)).toEqual([
      500.0, 5000.0,
    ]);
    expect(planarSegment(3000.0, 0.0, 500000.0, 1500.0, 6000.0)).toEqual([
      0.0, 300000.0,
    ]);
    expect(planarSegment(120000.0, -0.2, 1000000.0, 1500.0, 6000.0)).toEqual([
      570000.0, 592500.0,
    ]);
    expect(
      planarSegment(120000.0, 0.2, 1000000.0, 1500.0, 6000.0),
    ).toBeUndefined();

    let transmittance = 1.0;
    let radiance = 0.0;
    let weightedDistance = 0.0;
    let weight = 0.0;
    let front;
    const extinction = 0.001;
    const sourceRadiance = 2.5;
    const stepLength = 250.0;
    for (let step = 0; step < 16; step++) {
      const stepTransmittance = Math.exp(-extinction * stepLength);
      const opacityContribution = transmittance * (1.0 - stepTransmittance);
      front ??= (step + 0.5) * stepLength;
      radiance += opacityContribution * sourceRadiance;
      transmittance *= stepTransmittance;
      weightedDistance += opacityContribution * (step + 0.5) * stepLength;
      weight += opacityContribution;
    }
    expect(transmittance).toEqualEpsilon(Math.exp(-4.0), 1.0e-14);
    expect(radiance).toEqualEpsilon(
      sourceRadiance * (1.0 - Math.exp(-4.0)),
      1.0e-14,
    );
    expect(weightedDistance / weight).toBeGreaterThan(front);
    expect(weightedDistance / weight).toBeLessThan(4000.0);
  });

  it("shares authored preset morphology while retaining lighting contrast", function () {
    expect(cloudSource).toContain("return sceneGISGlobeCloudLayerDescriptor");
    expect(cloudSource).not.toContain("sceneGISCloudMorphologyParameters");
    expect(globeCloudSource).toContain("float height = globePosition.z");
    expect(globeCloudSource).toContain("float shape = textureLod(shapeTexture");
    expect(cloudResolveFragmentSource).toContain(
      "float spatialSharpness = lowDimensions.x / max(fullDimensions.x, 1.0) > 0.6",
    );
    expect(cloudSource).toContain("sceneGISCloudLightingComponents");
    expect(cloudSource).toContain("sceneGISCloudDualPhase");
    expect(cloudSource).toContain(
      "solarScattering = sceneGISCloudSolarScattering",
    );
    expect(cloudSource).toContain("(1.0 / (4.0 * czm_pi)) * heightGradient");
    expect(cloudSource).toContain(
      "totalSource = (solarScattering + groundSource + skySource) * localPowder",
    );
  });

  it("matches off-center Perspective and Orthographic cloud support for both worlds", function () {
    const bottomRadius = 6360000.0;
    const cloudBase = 1500.0;
    const cloudTop = 6000.0;

    function normalize(vector) {
      const length = Math.hypot(...vector);
      return vector.map((component) => component / length);
    }

    function offCenterRay(uv, orthographic) {
      const ndc = [uv[0] * 2.0 - 1.0, uv[1] * 2.0 - 1.0];
      return orthographic
        ? {
            origin: [ndc[0] * 4000.0, ndc[1] * 2000.0, 0.0],
            direction: [0.0, 0.0, 1.0],
          }
        : {
            origin: [0.0, 0.0, 0.0],
            direction: normalize([ndc[0], ndc[1] * 0.5, 1.0]),
          };
    }

    function planarSegment(origin, direction, maximumDistance) {
      if (Math.abs(direction[2]) < 1.0e-12) {
        return undefined;
      }
      const first = (cloudBase - origin[2]) / direction[2];
      const second = (cloudTop - origin[2]) / direction[2];
      const start = Math.max(Math.min(first, second), 0.0);
      const end = Math.min(Math.max(first, second), maximumDistance);
      return end > start ? [start, end] : undefined;
    }

    function sphereInterval(origin, direction, radius) {
      const projected = origin.reduce(
        (sum, component, index) => sum + component * direction[index],
        0.0,
      );
      const radiusSquared = origin.reduce(
        (sum, component) => sum + component * component,
        0.0,
      );
      const discriminant =
        projected * projected - radiusSquared + radius * radius;
      if (discriminant < 0.0) {
        return undefined;
      }
      const root = Math.sqrt(discriminant);
      return [-projected - root, -projected + root];
    }

    function globeSegment(height, direction, maximumDistance) {
      const origin = [0.0, 0.0, bottomRadius + height];
      const outer = sphereInterval(origin, direction, bottomRadius + cloudTop);
      if (!outer || outer[1] <= 0.0) {
        return undefined;
      }
      let start = Math.max(outer[0], 0.0);
      let end = Math.min(outer[1], maximumDistance);
      const inner = sphereInterval(origin, direction, bottomRadius + cloudBase);
      if (inner) {
        if (bottomRadius + height < bottomRadius + cloudBase) {
          start = Math.max(start, inner[1]);
        } else if (inner[0] > start) {
          end = Math.min(end, inner[0]);
        }
      }
      return end > start ? [start, end] : undefined;
    }

    for (const orthographic of [false, true]) {
      const left = offCenterRay([0.2, 0.65], orthographic);
      const right = offCenterRay([0.8, 0.65], orthographic);
      if (orthographic) {
        expect(left.origin).not.toEqual(right.origin);
        expect(left.direction).toEqual(right.direction);
      } else {
        expect(left.origin).toEqual(right.origin);
        expect(left.direction).not.toEqual(right.direction);
      }
      for (const ray of [left, right]) {
        const segment = planarSegment(ray.origin, ray.direction, 300000.0);
        expect(segment).toBeDefined();
        expect(segment[0]).toBeGreaterThanOrEqual(0.0);
        expect(segment[1]).toBeGreaterThan(segment[0]);
      }
    }

    const outward = [0.0, 0.0, 1.0];
    const inward = [0.0, 0.0, -1.0];
    expect(globeSegment(0.0, outward, 300000.0)).toEqual([1500.0, 6000.0]);
    expect(globeSegment(3000.0, outward, 300000.0)).toEqual([0.0, 3000.0]);
    const above = globeSegment(10000.0, inward, 300000.0);
    expect(above[0]).toEqualEpsilon(4000.0, 1.0e-8);
    expect(above[1]).toEqualEpsilon(8500.0, 1.0e-8);
    expect(globeSegment(120000.0, [1.0, 0.0, 0.0], 300000.0)).toBeUndefined();
    const spaceIntersect = globeSegment(120000.0, inward, 300000.0);
    expect(spaceIntersect[0]).toEqualEpsilon(114000.0, 1.0e-8);
    expect(spaceIntersect[1]).toEqualEpsilon(118500.0, 1.0e-8);

    for (const segmentFunction of [
      (maximum) => planarSegment([0.0, 0.0, 1000.0], outward, maximum),
      (maximum) => globeSegment(1000.0, outward, maximum),
    ]) {
      expect(segmentFunction(250.0)).toBeUndefined();
      const far = segmentFunction(10000.0);
      expect(far[1]).toBeGreaterThan(far[0]);
    }
  });

  it("keeps height fog bounded, atmosphere-aware, and calibration-isolated in shader source", function () {
    expect(heightFogSource).toContain(
      "SCENEGIS_HEIGHT_FOG_GLOBE_SAMPLE_COUNT = 16",
    );
    expect(heightFogSource).toContain("for (int i = 0; i < 8; ++i)");
    expect(heightFogSource).toContain("sceneGISHeightFogPlanarOpticalDepth");
    expect(heightFogSource).toContain(
      "sceneGISHeightFogExponentialIntegralRatio",
    );
    expect(heightFogSource).toContain("absoluteX < 1.0e-2");
    expect(heightFogSource).not.toContain("startDensity - endDensity");
    expect(heightFogSource).not.toContain("abs(viewDirection.z) <= 1.0e-7");
    expect(heightFogSource).toContain("sceneGISHeightFogGlobeOpticalDepth");
    expect(heightFogSource).toContain("GetTransmittanceToSun");
    expect(heightFogSource).toContain("sceneGISPlanarSegmentTransmittance");
    expect(heightFogSource).toContain("sceneGISHeightFogAmbientSource");
    expect(heightFogSource).toContain("sceneGISHeightFogDirectionalSource");
    expect(heightFogSource).toContain("SCENEGIS_SOLAR_IRRADIANCE * scattering");
    expect(heightFogSource).not.toContain("sceneGISHeightFogChromaticity");
    expect(heightFogSource).not.toContain("SCENEGIS_HEIGHT_FOG_MAX_DISTANCE");
    expect(heightFogSource).not.toContain("backgroundRadianceScale");
    expect(heightFogSource).not.toContain("aerialRadianceScale");
    expect(backgroundFragmentSource).not.toContain(
      "sceneGISApplyExponentialHeightFog",
    );
    expect(aerialFragmentSource).toContain("sceneGISApplyExponentialHeightFog");
    expect(aerialFragmentSource.indexOf("u_aerialRadianceScale")).toBeLessThan(
      aerialFragmentSource.indexOf("sceneGISApplyExponentialHeightFog"),
    );
    expect(
      aerialFragmentSource.indexOf("sceneGISApplyExponentialHeightFog"),
    ).toBeLessThan(
      aerialFragmentSource.indexOf(
        "sceneGISGuardHdrStorage(sceneLinearRadiance)",
      ),
    );
  });

  it("keeps the planar analytic fog integral stable in shader-equivalent float32 arithmetic", function () {
    const f32 = Math.fround;

    function referenceIntegral(
      startHeight,
      vertical,
      distance,
      density,
      falloff,
    ) {
      const startDensity = density * Math.exp(-falloff * startHeight);
      const x = falloff * vertical * distance;
      const ratio = x === 0.0 ? 1.0 : -Math.expm1(-x) / x;
      return Math.min(startDensity * distance * ratio, 80.0);
    }

    function shaderRatio(value) {
      const x = f32(value);
      if (Math.abs(x) < 1.0e-2) {
        const xSquared = f32(x * x);
        return f32(
          f32(f32(1.0 - f32(0.5 * x)) + f32(xSquared / 6.0)) -
            f32(f32(xSquared * x) / 24.0),
        );
      }
      if (x > 0.0) {
        return f32(f32(1.0 - f32(Math.exp(-Math.min(x, 80.0)))) / x);
      }
      return f32(f32(f32(Math.exp(Math.min(-x, 80.0))) - 1.0) / f32(-x));
    }

    function shaderIntegral(startHeight, vertical, distance, density, falloff) {
      const localDistance = f32(distance);
      const localFalloff = f32(falloff);
      const localDensity = f32(density);
      const exponent = Math.max(
        -80.0,
        Math.min(80.0, f32(-f32(localFalloff * f32(startHeight)))),
      );
      const startDensity = f32(localDensity * f32(Math.exp(exponent)));
      if (localFalloff <= 1.0e-10) {
        return Math.min(f32(startDensity * localDistance), 80.0);
      }
      const x = f32(f32(localFalloff * f32(vertical)) * localDistance);
      const scaledDistance = f32(localDistance * shaderRatio(x));
      if (startDensity >= f32(80.0 / Math.max(scaledDistance, 1.0e-30))) {
        return 80.0;
      }
      return f32(startDensity * scaledDistance);
    }

    const cases = [];
    for (const density of [0.000008, 0.001]) {
      for (const distance of [250.0, 1000.0]) {
        for (const vertical of [-1.01e-7, -0.99e-7, 0.0, 0.99e-7, 1.01e-7]) {
          cases.push({ density, distance, vertical, falloff: 0.0002 });
        }
      }
    }
    cases.push({
      density: 0.001,
      distance: 1000.0,
      vertical: 1.01e-7,
      falloff: 0.0,
    });

    for (const testCase of cases) {
      const actual = shaderIntegral(
        1000.0,
        testCase.vertical,
        testCase.distance,
        testCase.density,
        testCase.falloff,
      );
      const expected = referenceIntegral(
        1000.0,
        testCase.vertical,
        testCase.distance,
        testCase.density,
        testCase.falloff,
      );
      expect(Number.isFinite(actual)).toBe(true);
      expect(actual).toBeGreaterThan(0.0);
      expect(Math.abs(actual - expected) / expected).toBeLessThan(2.0e-6);
    }

    for (const distance of [250.0, 1000.0]) {
      const below = shaderIntegral(1000.0, 0.99e-7, distance, 0.001, 0.0002);
      const above = shaderIntegral(1000.0, 1.01e-7, distance, 0.001, 0.0002);
      expect(Math.abs(above - below) / Math.max(above, below)).toBeLessThan(
        1.0e-6,
      );
    }
  });

  it("keeps the fixed-reference fog source bounded and preserves Sun transmittance magnitude", function () {
    const solarIrradiance = [1.474, 1.8504, 1.91198];
    const rayleigh = [5.802e-6, 1.3558e-5, 3.31e-5];
    const mieScattering = [3.996e-6, 3.996e-6, 3.996e-6];
    const scattering = rayleigh.map(
      (component, index) => component + mieScattering[index],
    );
    const ambientReference = solarIrradiance.map(
      (component, index) => component * scattering[index],
    );
    const ambientDenominator = Math.max(...ambientReference);
    const directionalDenominator = Math.max(...solarIrradiance);

    function sources(transmittance) {
      const sunColor = solarIrradiance.map(
        (component) => component * transmittance,
      );
      return {
        ambient: sunColor.map(
          (component, index) =>
            (component * scattering[index]) / ambientDenominator,
        ),
        directional: sunColor.map(
          (component) => component / directionalDenominator,
        ),
      };
    }

    const unattenuated = sources(1.0);
    expect(Math.max(...unattenuated.ambient)).toBeLessThanOrEqual(1.0);
    expect(Math.max(...unattenuated.directional)).toBeLessThanOrEqual(1.0);
    expect(Math.max(...unattenuated.ambient)).toBeCloseTo(1.0, 14);
    expect(Math.max(...unattenuated.directional)).toBeCloseTo(1.0, 14);

    const attenuated = sources(0.25);
    expect(Math.max(...attenuated.ambient)).toBeCloseTo(0.25, 14);
    expect(Math.max(...attenuated.directional)).toBeCloseTo(0.25, 14);
    expect(Math.max(...attenuated.ambient)).toBeLessThan(
      Math.max(...unattenuated.ambient),
    );
    expect(Math.max(...attenuated.directional)).toBeLessThan(
      Math.max(...unattenuated.directional),
    );

    const occluded = sources(0.0);
    expect(occluded.ambient).toEqual([0.0, 0.0, 0.0]);
    expect(occluded.directional).toEqual([0.0, 0.0, 0.0]);
  });

  it("keeps the corrected default near fog unsaturated, strengthens distance, and honors the opacity cap", function () {
    const density = 0.000008;
    const startDistance = 250.0;
    const maximumOpacity = 0.7;
    function fogAmount(distance) {
      const opticalDepth = density * Math.max(distance - startDistance, 0.0);
      return Math.min(1.0 - Math.exp(-opticalDepth), maximumOpacity);
    }

    const near = fogAmount(105000.0);
    const far = fogAmount(300000.0);
    const beyondCap = fogAmount(1000000.0);
    expect(near).toBeGreaterThan(0.0);
    expect(near).toBeLessThan(maximumOpacity);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThanOrEqual(maximumOpacity);
    expect(beyondCap).toBe(maximumOpacity);
  });

  it("matches planar analytic and Globe 16-sample fog integrals to CPU references", function () {
    const density = 0.00004;
    const falloff = 0.0002;
    const bottomRadius = 6360000.0;
    const nodes = [
      0.0950125098, 0.2816035508, 0.4580167777, 0.6178762444, 0.7554044083,
      0.8656312024, 0.9445750231, 0.9894009349,
    ];
    const weights = [
      0.1894506105, 0.182603415, 0.1691565194, 0.1495959888, 0.1246289713,
      0.0951585117, 0.0622535239, 0.0271524594,
    ];

    function planarIntegral(startHeight, vertical, distance, localFalloff) {
      const startDensity = density * Math.exp(-localFalloff * startHeight);
      const x = localFalloff * vertical * distance;
      const ratio = x === 0.0 ? 1.0 : -Math.expm1(-x) / x;
      return startDensity * distance * ratio;
    }

    expect(planarIntegral(1000.0, 0.0, 50000.0, falloff)).toBeCloseTo(
      density * Math.exp(-falloff * 1000.0) * 50000.0,
      12,
    );
    expect(planarIntegral(1000.0, 1.0, 59000.0, 0.0)).toBeCloseTo(
      density * 59000.0,
      12,
    );
    const shallow = [50000.0, 150000.0, 300000.0].map((distance) =>
      planarIntegral(1000.0, 0.001, distance, falloff),
    );
    expect(shallow[1]).toBeGreaterThan(shallow[0]);
    expect(shallow[2]).toBeGreaterThan(shallow[1]);

    function globeDensity(origin, direction, distance) {
      const x = origin[0] + direction[0] * distance;
      const y = origin[1] + direction[1] * distance;
      const z = origin[2] + direction[2] * distance;
      const height = Math.sqrt(x * x + y * y + z * z) - bottomRadius;
      return density * Math.exp(-falloff * height);
    }

    function gaussIntegral(origin, direction, start, end) {
      const midpoint = 0.5 * (start + end);
      const halfLength = 0.5 * (end - start);
      let sum = 0.0;
      for (let i = 0; i < nodes.length; i++) {
        const offset = halfLength * nodes[i];
        sum +=
          weights[i] *
          (globeDensity(origin, direction, midpoint - offset) +
            globeDensity(origin, direction, midpoint + offset));
      }
      return halfLength * sum;
    }

    function simpson(origin, direction, start, end, tolerance, depth) {
      function value(distance) {
        return globeDensity(origin, direction, distance);
      }
      function recurse(
        left,
        right,
        leftValue,
        middleValue,
        rightValue,
        whole,
        localTolerance,
        remaining,
      ) {
        const middle = 0.5 * (left + right);
        const leftMiddle = 0.5 * (left + middle);
        const rightMiddle = 0.5 * (middle + right);
        const leftMiddleValue = value(leftMiddle);
        const rightMiddleValue = value(rightMiddle);
        const leftArea =
          ((middle - left) / 6.0) *
          (leftValue + 4.0 * leftMiddleValue + middleValue);
        const rightArea =
          ((right - middle) / 6.0) *
          (middleValue + 4.0 * rightMiddleValue + rightValue);
        const delta = leftArea + rightArea - whole;
        if (remaining === 0 || Math.abs(delta) <= 15.0 * localTolerance) {
          return leftArea + rightArea + delta / 15.0;
        }
        return (
          recurse(
            left,
            middle,
            leftValue,
            leftMiddleValue,
            middleValue,
            leftArea,
            localTolerance * 0.5,
            remaining - 1,
          ) +
          recurse(
            middle,
            right,
            middleValue,
            rightMiddleValue,
            rightValue,
            rightArea,
            localTolerance * 0.5,
            remaining - 1,
          )
        );
      }
      const middle = 0.5 * (start + end);
      const leftValue = value(start);
      const middleValue = value(middle);
      const rightValue = value(end);
      const whole =
        ((end - start) / 6.0) * (leftValue + 4.0 * middleValue + rightValue);
      return recurse(
        start,
        end,
        leftValue,
        middleValue,
        rightValue,
        whole,
        tolerance,
        depth,
      );
    }

    for (const testCase of [
      {
        origin: [0.0, 0.0, bottomRadius + 100.0],
        direction: [1.0, 0.0, 0.0],
        end: 300000.0,
      },
      {
        origin: [0.0, 0.0, bottomRadius + 10000.0],
        direction: [0.6, 0.0, 0.8],
        end: 50000.0,
      },
      {
        origin: [0.0, 0.0, bottomRadius + 60000.0],
        direction: [0.4, 0.0, -Math.sqrt(0.84)],
        end: 65000.0,
      },
    ]) {
      const actual = gaussIntegral(
        testCase.origin,
        testCase.direction,
        0.0,
        testCase.end,
      );
      const reference = simpson(
        testCase.origin,
        testCase.direction,
        0.0,
        testCase.end,
        1.0e-10,
        20,
      );
      const relativeError = Math.abs(actual - reference) / reference;
      const fogAmountError = Math.abs(
        1.0 - Math.exp(-actual) - (1.0 - Math.exp(-reference)),
      );
      expect(relativeError).toBeLessThanOrEqual(0.02);
      expect(fogAmountError).toBeLessThanOrEqual(0.005);
    }
  });

  it("keeps orthographic origins and complete analytic atmosphere slab paths", function () {
    expect(backgroundFragmentSource).toContain(
      "u_cameraRight * plane.x + u_cameraUp * plane.y",
    );
    expect(backgroundFragmentSource).toContain(
      "u_altitude + dot(worldOriginOffset, u_vertical)",
    );
    expect(aerialFragmentSource).toContain(
      "u_perspective ? length(eye.xyz) : max(-eye.z, 0.0)",
    );
    expect(aerialFragmentSource).toContain(": normalize(u_cameraDirection)");
    expect(backgroundFragmentSource).toContain(
      "physicalRadiance * u_backgroundRadianceScale",
    );
    expect(backgroundFragmentSource).not.toContain("u_aerialRadianceScale");
    expect(aerialFragmentSource).toContain(
      "u_backgroundRadianceScale * u_aerialRadianceScale",
    );
    expect(backgroundFragmentSource).not.toContain("u_radianceScale");
    expect(aerialFragmentSource).not.toContain("u_radianceScale");
    expect(atmosphereSource).toContain("SCENEGIS_HDR_MAX = 65504.0");
    expect(backgroundFragmentSource).toContain(
      "sceneGISGuardHdrStorage(sceneLinearRadiance)",
    );
    expect(aerialFragmentSource).toContain(
      "sceneGISGuardHdrStorage(sceneLinearRadiance)",
    );
    expect(atmosphereSource).toContain(
      "sceneGISSunRadianceToScene(SCENEGIS_SOLAR_IRRADIANCE) /",
    );
    expect(atmosphereSource).toContain(
      "czm_pi * SCENEGIS_SUN_ANGULAR_RADIUS * SCENEGIS_SUN_ANGULAR_RADIUS",
    );
    expect(atmosphereSource).not.toContain("* 20.0");
    expect(atmosphereSource).toContain("sceneGISPlanarSlabSegment");
    expect(atmosphereSource).toContain(
      "float distanceLimit = max(maximumDistance, 0.0)",
    );
    expect(atmosphereSource).toContain(
      "startRadiance - transmittance * endRadiance",
    );
    expect(atmosphereSource).toContain("sceneGISPlanarSegmentTransmittance");
    expect(atmosphereSource).toContain("segmentEnd - segmentStart");
    expect(atmosphereSource).not.toContain(
      "startTransmittance / max(endTransmittance",
    );
    expect(atmosphereSource).toContain("sceneGISPlanarScatteringToBoundary");
    expect(atmosphereSource).not.toContain("SCENEGIS_PLANAR_VIEW_SAMPLES");
    expect(atmosphereSource).not.toContain("clamp(altitude");
  });

  it("guards Sun-aligned Globe background radiance in raw RGBA16F storage", async function () {
    scene = createScene({ orderIndependentTranslucency: false });
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
    });
    effects.connectedCallback({});
    const time = JulianDate.fromIso8601("2026-06-21T16:00:00Z");
    effects.firstUpdate(scene, time);
    await pollToPromise(function () {
      effects.update(scene, time);
      return effects.ready;
    });

    const destination = Cartesian3.fromDegrees(-75.0, 40.0, 2000.0);
    scene.camera.setView({ destination });
    scene.renderForSpecs(time);
    const sunDirection = Cartesian3.clone(
      scene.context.uniformState.sunDirectionWC,
    );
    const radial = Cartesian3.normalize(destination, new Cartesian3());
    expect(Cartesian3.dot(radial, sunDirection)).toBeGreaterThan(0.0);
    const right = Cartesian3.normalize(
      Cartesian3.cross(sunDirection, radial, new Cartesian3()),
      new Cartesian3(),
    );
    const up = Cartesian3.normalize(
      Cartesian3.cross(right, sunDirection, new Cartesian3()),
      new Cartesian3(),
    );
    scene.camera.setView({
      destination,
      orientation: { direction: sunDirection, up },
    });
    scene.renderForSpecs(time);
    expect(
      Cartesian3.dot(
        effects._pipeline._frame.cameraDirection,
        effects._pipeline._sunDirection,
      ),
    ).toBeGreaterThan(0.99999);

    effects.backgroundRadianceScale = 10.0;
    effects.aerialRadianceScale = 0.0;
    const aerialZero = renderBackgroundHalfFloat();
    effects.aerialRadianceScale = 64.0;
    expect(renderBackgroundHalfFloat()).toEqual(aerialZero);

    for (const scale of [10.0, 64.0]) {
      effects.backgroundRadianceScale = scale;
      const pixel = renderBackgroundHalfFloat();
      expectFiniteHdrStorage(pixel);
      expect(Math.max(pixel[0], pixel[1], pixel[2])).toBe(65504.0);
    }
  });

  it("guards Sun-aligned Planar background radiance in raw RGBA16F storage", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.89),
      new Cartesian3(),
    );
    environment.sunDirection = sunDirection;
    environment.update(scene, scene.frameState.time);
    const right = Cartesian3.normalize(
      Cartesian3.cross(sunDirection, Cartesian3.UNIT_Z, new Cartesian3()),
      new Cartesian3(),
    );
    const up = Cartesian3.normalize(
      Cartesian3.cross(right, sunDirection, new Cartesian3()),
      new Cartesian3(),
    );
    scene.camera.setView({
      destination: new Cartesian3(0.0, 0.0, 1000.0),
      orientation: { direction: sunDirection, up },
    });
    scene.renderForSpecs();
    expect(
      Cartesian3.dot(
        effects._pipeline._frame.cameraDirection,
        effects._pipeline._sunDirection,
      ),
    ).toBeGreaterThan(0.99999);

    effects.backgroundRadianceScale = 10.0;
    effects.aerialRadianceScale = 0.0;
    const aerialZero = renderBackgroundHalfFloat();
    effects.aerialRadianceScale = 64.0;
    expect(renderBackgroundHalfFloat()).toEqual(aerialZero);

    for (const scale of [10.0, 64.0]) {
      effects.backgroundRadianceScale = scale;
      const pixel = renderBackgroundHalfFloat();
      expectFiniteHdrStorage(pixel);
      expect(Math.max(pixel[0], pixel[1], pixel[2])).toBe(65504.0);
    }
  });

  it("isolates cloud history, shadow matrices and pending programs per renderer", function () {
    const create = (mode) =>
      new SceneGISEnvironmentEffectsRenderer({ mode, owner: {} });
    const planar = create("planar");
    const globe = create("globe");
    const release = jasmine.createSpy("release");
    globe._renderResources._pendingAtmospherePrograms = {
      backgroundProgram: { destroy: release },
    };
    planar.invalidateCloudHistory("planar-only");
    const planarMap = planar._uniformMap;
    const globeMap = globe._uniformMap;
    expect(globe._cloudPass._historyDiagnostics.resetReason).toBe("initial");
    expect(planarMap.u_cloudBufferDimensions()).not.toBe(
      globeMap.u_cloudBufferDimensions(),
    );
    expect(planarMap.u_sceneGISCloudShadowMatrices()[0]).not.toBe(
      globeMap.u_sceneGISCloudShadowMatrices()[0],
    );
    expect(planarMap.u_bloomDirection()).not.toBe(globeMap.u_bloomDirection());
    planar.destroy();
    expect(release).not.toHaveBeenCalled();
    globe.destroy();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("destroys a candidate vertex buffer when VertexArray construction fails", function () {
    scene = createScene();
    const expectedError = new Error("injected vertex array failure");
    let destroyed = false;
    const candidateBuffer = {
      vertexArrayDestroyable: true,
      isDestroyed: function () {
        return destroyed;
      },
      destroy: jasmine
        .createSpy("destroyCandidateBuffer")
        .and.callFake(function () {
          destroyed = true;
        }),
      _getBuffer: function () {
        throw expectedError;
      },
    };
    spyOn(Buffer, "createVertexBuffer").and.returnValue(candidateBuffer);
    const renderer = new SceneGISEnvironmentEffectsRenderer({
      mode: "planar",
      owner: {},
    });

    expect(function () {
      renderer.publishResources(scene.context, createLutBuffers());
    }).toThrow(expectedError);
    expect(candidateBuffer.destroy).toHaveBeenCalledTimes(1);
    expect(renderer._resources).toBeUndefined();
    renderer.destroy();
  });

  it("releases a shader cache reference when eager compilation fails", function () {
    scene = createScene();
    scene.renderForSpecs();
    const expectedError = new Error("injected shader compilation failure");
    let destroyed = false;
    const candidateProgram = {
      _bind: function () {
        throw expectedError;
      },
      isDestroyed: function () {
        return destroyed;
      },
      destroy: jasmine
        .createSpy("destroyCandidateProgram")
        .and.callFake(function () {
          destroyed = true;
        }),
    };
    spyOn(ShaderProgram, "fromCache").and.returnValue(candidateProgram);
    const renderer = new SceneGISEnvironmentEffectsRenderer({
      mode: "planar",
      owner: {},
    });

    expect(function () {
      renderer.publishResources(scene.context, createLutBuffers());
    }).toThrow(expectedError);
    expect(candidateProgram.destroy).toHaveBeenCalledTimes(1);
    expect(renderer._resources).toBeUndefined();
    renderer.destroy();
  });

  // The planar generation owns background and stars, followed by the
  // ordinary and log-depth variants of aerial, cloud and cloud resolve.
  [
    ["aerial", 4],
    ["cloud", 6],
    ["resolve", 8],
  ].forEach(function ([stage, count]) {
    it(`destroys every candidate program when ${stage} log-depth compilation fails`, function () {
      scene = createScene();
      scene.renderForSpecs();
      const expectedError = new Error(`injected ${stage} compilation failure`);
      const candidates = [];
      spyOn(ShaderProgram, "fromCache").and.callFake(function () {
        const index = candidates.length;
        const candidate = {
          _bind() {
            if (index === count - 1) {
              throw expectedError;
            }
          },
          destroy: jasmine.createSpy(`destroyCandidateProgram${index}`),
        };
        candidates.push(candidate);
        return candidate;
      });
      const renderer = new SceneGISEnvironmentEffectsRenderer({
        mode: "planar",
        owner: {},
      });
      try {
        expect(() =>
          renderer.publishResources(scene.context, createLutBuffers()),
        ).toThrow(expectedError);
        expect(candidates.length).toBe(count);
        for (const candidate of candidates) {
          expect(candidate.destroy).toHaveBeenCalledTimes(1);
        }
        expect(renderer._resources).toBeUndefined();
      } finally {
        renderer.destroy();
      }
    });
  });

  it("destroys candidate 3D textures when cloud mip generation fails", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const publishedResources = effects._pipeline._resources;
    const publishedResourceValues = Object.values(publishedResources).filter(
      (resource) => typeof resource?.isDestroyed === "function",
    );
    const expectedError = new Error("injected cloud mipmap failure");
    const runtimeTexture3DPrototype = Object.getPrototypeOf(
      publishedResources.cloudShapeTexture,
    );
    expect(runtimeTexture3DPrototype.generateMipmap).toEqual(
      jasmine.any(Function),
    );
    expect(runtimeTexture3DPrototype.destroy).toEqual(jasmine.any(Function));
    const runtimeMipmap = spyOn(
      runtimeTexture3DPrototype,
      "generateMipmap",
    ).and.throwError(expectedError);
    const texture3DDestroy = spyOn(
      runtimeTexture3DPrototype,
      "destroy",
    ).and.callThrough();
    const texture2DDestroy = spyOn(
      Object.getPrototypeOf(publishedResources.transmittanceTexture),
      "destroy",
    ).and.callThrough();
    const programDestroy = spyOn(
      Object.getPrototypeOf(publishedResources.backgroundProgram),
      "destroy",
    ).and.callThrough();
    const vertexArrayDestroy = spyOn(
      Object.getPrototypeOf(publishedResources.vertexArray),
      "destroy",
    ).and.callThrough();
    const publishedVertexBuffer =
      publishedResources.vertexArray._attributes[0].vertexBuffer;
    const vertexBufferDestroy = spyOn(
      Object.getPrototypeOf(publishedVertexBuffer),
      "destroy",
    ).and.callThrough();

    expect(function () {
      effects._pipeline.publishResources(scene.context, createLutBuffers());
    }).toThrow(expectedError);
    expect(runtimeMipmap).toHaveBeenCalledTimes(1);
    expect(texture3DDestroy).toHaveBeenCalledTimes(2);
    expect(texture2DDestroy).toHaveBeenCalledTimes(2);
    expect(programDestroy).toHaveBeenCalledTimes(8);
    expect(vertexArrayDestroy).toHaveBeenCalledTimes(1);
    expect(vertexBufferDestroy).toHaveBeenCalledTimes(1);
    expect(effects._pipeline._resources).toBe(publishedResources);
    for (const resource of publishedResourceValues) {
      expect(resource.isDestroyed()).withContext(resource._id).toBe(false);
    }

    runtimeMipmap.and.callThrough();
    disconnectControlledCloudMode();
    await connectControlledCloudMode("globe");
    const renderer = effects._pipeline;
    const positive = createLutBuffers("globe");
    new Uint8Array(positive.cloudShape).fill(1);
    renderer.publishResources(scene.context, positive);
    const globeResources = renderer._resources;
    const globeResourceValues = Object.values(globeResources).filter(
      (resource) => typeof resource?.isDestroyed === "function",
    );
    const publishedTexture = globeResources.cloudOccupancyTexture;
    const proofUniform = renderer._uniformMap.u_cloudOccupancyAllPositive;
    expect(globeResources.cloudOccupancyAllPositive).toBe(true);
    expect(proofUniform()).toBe(true);
    const weatherMipmap = spyOn(
      Object.getPrototypeOf(globeResources.cloudWeatherTexture),
      "generateMipmap",
    ).and.throwError(expectedError);
    texture3DDestroy.calls.reset();
    texture2DDestroy.calls.reset();
    programDestroy.calls.reset();
    vertexArrayDestroy.calls.reset();
    vertexBufferDestroy.calls.reset();
    new Uint8Array(positive.cloudShape)[17] = 0;
    try {
      expect(function () {
        renderer.publishResources(scene.context, positive);
      }).toThrow(expectedError);
      expect(weatherMipmap).toHaveBeenCalledTimes(1);
      expect(texture3DDestroy).toHaveBeenCalledTimes(4);
      // Globe also bakes directional irradiance and releases its source and program.
      expect(texture2DDestroy).toHaveBeenCalledTimes(4);
      expect(programDestroy).toHaveBeenCalledTimes(9);
      expect(vertexArrayDestroy).toHaveBeenCalledTimes(1);
      expect(vertexBufferDestroy).toHaveBeenCalledTimes(1);
      expect(renderer._resources).toBe(globeResources);
      expect(renderer._resources.cloudOccupancyTexture).toBe(publishedTexture);
      expect(renderer._resources.cloudOccupancyAllPositive).toBe(true);
      expect(renderer._uniformMap.u_cloudOccupancyAllPositive).toBe(
        proofUniform,
      );
      expect(proofUniform()).toBe(true);
      expect(renderer._uniformMap.u_cloudOccupancyTexture()).toBe(
        publishedTexture,
      );
      for (const resource of globeResourceValues) {
        expect(resource.isDestroyed()).withContext(resource._id).toBe(false);
      }
      for (const call of [
        ...texture3DDestroy.calls.all(),
        ...texture2DDestroy.calls.all(),
      ]) {
        expect(globeResourceValues).not.toContain(call.object);
        expect(call.object.isDestroyed()).toBe(true);
      }
    } finally {
      weatherMipmap.and.callThrough();
      disconnectControlledCloudMode();
    }
  });

  it("renders the planar day-night, height, orthographic, and underground matrix", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const poses = [
      {
        name: "ground day",
        position: new Cartesian3(0.0, -20000.0, 100.0),
        sun: new Cartesian3(0.5, 0.2, 0.84),
      },
      {
        name: "air night",
        position: new Cartesian3(0.0, -50000.0, 30000.0),
        sun: new Cartesian3(-0.8, 0.0, -0.2),
      },
      {
        name: "outside slab sunset",
        position: new Cartesian3(0.0, -100000.0, 120000.0),
        sun: new Cartesian3(0.9, 0.0, 0.1),
      },
    ];
    const backgroundExecute = spyOn(
      effects._pipeline._resources.backgroundCommand,
      "execute",
    ).and.callThrough();
    const poseStates = {};
    for (const pose of poses) {
      scene.camera.setView({
        destination: pose.position,
        orientation: {
          direction: new Cartesian3(0.0, 0.8, -0.6),
          up: new Cartesian3(0.0, 0.6, 0.8),
        },
      });
      environment.sunDirection = Cartesian3.normalize(
        pose.sun,
        new Cartesian3(),
      );
      environment.update(scene, scene.frameState.time);
      scene.renderForSpecs();
      poseStates[pose.name] = {
        altitude: effects._pipeline._frame.altitude,
        sunZ: effects._pipeline._sunDirection.z,
        pixel: readCenterPixel(),
      };
    }
    expect(backgroundExecute).toHaveBeenCalledTimes(3);
    expect(poseStates["ground day"].altitude).toBe(100.0);
    expect(poseStates["ground day"].sunZ).toBeGreaterThan(0.0);
    expect(poseStates["air night"].altitude).toBe(30000.0);
    expect(poseStates["air night"].sunZ).toBeLessThan(0.0);
    expect(poseStates["outside slab sunset"].altitude).toBe(120000.0);
    expect(poseStates["outside slab sunset"].sunZ).toBeGreaterThan(0.0);
    expect(rgbEnergy(poseStates["ground day"].pixel)).toBeGreaterThan(0);
    expect(rgbEnergy(poseStates["outside slab sunset"].pixel)).toBeGreaterThan(
      0,
    );

    scene.camera.switchToOrthographicFrustum();
    scene.camera.frustum.width = 60000.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -50000.0, 30000.0),
      orientation: {
        direction: Cartesian3.UNIT_Y,
        up: Cartesian3.UNIT_Z,
      },
    });
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.5, 0.2, 0.84),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);
    scene.canvas.width = 4;
    scene.canvas.height = 4;
    scene.renderForSpecs();
    expect(effects._pipeline._uniformMap.u_perspective()).toBe(false);
    expect(effects._pipeline._frustum.z).not.toBe(effects._pipeline._frustum.w);
    expect(
      Cartesian3.dot(
        effects._pipeline._frame.cameraUp,
        effects._pipeline._frame.vertical,
      ),
    ).toBeGreaterThan(0.99);

    scene.camera.switchToPerspectiveFrustum();
    effects.showClouds = false;
    effects.update(scene, scene.frameState.time);
    expect(effects._pipeline._showClouds).toBe(false);
    expect(effects._pipeline._uniformMap.u_showClouds()).toBe(false);
    scene.camera.setView({
      destination: new Cartesian3(0.0, 0.0, 1000.0),
      orientation: {
        direction: Cartesian3.UNIT_Z,
        up: Cartesian3.UNIT_Y,
      },
    });
    let capturedColorTexture;
    let capturedDepthTexture;
    const executeHdr = effects._pipeline.executeHdr;
    effects._pipeline.executeHdr = function (
      context,
      colorTexture,
      depthTexture,
      idTexture,
    ) {
      capturedColorTexture = colorTexture;
      capturedDepthTexture = depthTexture;
      return executeHdr.call(
        this,
        context,
        colorTexture,
        depthTexture,
        idTexture,
      );
    };
    for (const logarithmicDepth of [false, true]) {
      scene.logarithmicDepthBuffer = logarithmicDepth;
      scene.renderForSpecs();
      effects.showAerialPerspective = false;
      scene.renderForSpecs();
      scene.renderForSpecs();
      const clearDepthWithoutAerial = Array.from(
        scene.context.readPixels({ width: 1, height: 1 }),
      );
      const disabledInputColor = readHalfTexturePixel(
        capturedColorTexture,
        0,
        0,
      );
      const disabledDepthEvidence = readResolvedDepthEvidence(
        capturedDepthTexture,
        scene.frameState.useLogDepth,
      )[0];
      effects.showAerialPerspective = true;
      scene.renderForSpecs();
      scene.renderForSpecs();
      const clearDepthWithAerial = Array.from(
        scene.context.readPixels({ width: 1, height: 1 }),
      );
      const enabledInputColor = readHalfTexturePixel(
        capturedColorTexture,
        0,
        0,
      );
      const enabledDepthEvidence = readResolvedDepthEvidence(
        capturedDepthTexture,
        scene.frameState.useLogDepth,
      )[0];
      const selectedProgram =
        effects._pipeline._resources.aerialCommand.shaderProgram;
      const diagnostic = {
        logarithmicDepth,
        useLogDepth: scene.frameState.useLogDepth,
        selectedProgram:
          selectedProgram === effects._pipeline._resources.aerialLogDepthProgram
            ? "log"
            : selectedProgram === effects._pipeline._resources.aerialProgram
              ? "linear"
              : "foreign",
        showClouds: effects._pipeline._uniformMap.u_showClouds(),
        showAerialPerspective:
          effects._pipeline._uniformMap.u_showAerialPerspective(),
        disabledDepthEvidence,
        enabledDepthEvidence,
        disabledInputColor,
        enabledInputColor,
        inputPixel: clearDepthWithoutAerial,
        outputPixel: clearDepthWithAerial,
      };
      expect(clearDepthWithAerial)
        .withContext(JSON.stringify(diagnostic))
        .toEqual(clearDepthWithoutAerial);
    }
    effects._pipeline.executeHdr = executeHdr;

    backgroundExecute.calls.reset();
    const aerial = spyOn(
      effects._pipeline._resources.aerialCommand,
      "execute",
    ).and.callThrough();
    scene.camera.setView({
      destination: new Cartesian3(0.0, 0.0, -10.0),
      orientation: {
        direction: Cartesian3.UNIT_Y,
        up: Cartesian3.UNIT_Z,
      },
    });
    scene.renderForSpecs();
    expect(backgroundExecute).not.toHaveBeenCalled();
    expect(aerial).not.toHaveBeenCalled();
  });

  it("proves outside-slab intersecting and nonintersecting identity pixels in both projections", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    effects.showAerialPerspective = false;
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.89),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);
    scene.canvas.width = 8;
    scene.canvas.height = 8;
    const colorTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
    });
    const framebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [colorTexture],
      destroyAttachments: false,
    });
    const passState = new PassState(scene.context);
    passState.framebuffer = framebuffer;
    passState.viewport = new BoundingRectangle(0, 0, 1, 1);
    const clear = new ClearCommand({
      color: new Color(0.2, 0.4, 0.6, 1.0),
      framebuffer,
    });
    const identityPixel = [51, 102, 153, 255];

    function renderBackgroundPixel() {
      scene.renderForSpecs();
      clear.execute(scene.context);
      effects._pipeline._resources.backgroundCommand.framebuffer = framebuffer;
      effects._pipeline.renderBackground(scene.frameState, passState);
      return Array.from(
        scene.context.readPixels({ framebuffer, width: 1, height: 1 }),
      );
    }

    try {
      for (const orthographic of [false, true]) {
        environment.sunDirection = Cartesian3.normalize(
          new Cartesian3(0.4, 0.2, 0.89),
          new Cartesian3(),
        );
        environment.update(scene, scene.frameState.time);
        if (orthographic) {
          scene.camera.switchToOrthographicFrustum();
          scene.camera.frustum.width = 10000.0;
        } else {
          scene.camera.switchToPerspectiveFrustum();
        }
        scene.camera.setView({
          destination: new Cartesian3(0.0, -100000.0, 120000.0),
          orientation: {
            direction: Cartesian3.normalize(
              new Cartesian3(0.0, 0.98, -0.2),
              new Cartesian3(),
            ),
            up: Cartesian3.UNIT_Z,
          },
        });
        const intersecting = renderBackgroundPixel();
        expect(effects._pipeline._frame.altitude).toBe(120000.0);
        expect(
          Cartesian3.dot(
            effects._pipeline._frame.cameraDirection,
            effects._pipeline._frame.vertical,
          ),
        ).toBeLessThan(-0.19);
        expect(effects._pipeline._sunDirection.z).toBeGreaterThan(0.8);
        expect(
          Cartesian3.dot(
            effects._pipeline._frame.cameraDirection,
            effects._pipeline._sunDirection,
          ),
        ).toBeGreaterThan(-0.1);
        expect(intersecting).not.toEqual(identityPixel);
        expect(rgbEnergy(intersecting)).toBeGreaterThan(0);

        const lightingPixels = [];
        for (const sun of [
          new Cartesian3(0.4, 0.2, 0.89),
          new Cartesian3(0.99, 0.0, 0.03),
          new Cartesian3(0.4, 0.2, -0.89),
        ]) {
          environment.sunDirection = Cartesian3.normalize(
            sun,
            new Cartesian3(),
          );
          environment.update(scene, scene.frameState.time);
          lightingPixels.push(renderBackgroundPixel());
        }
        expect(lightingPixels[0]).not.toEqual(lightingPixels[2]);
        expect(lightingPixels[1]).not.toEqual(lightingPixels[2]);

        scene.camera.setView({
          destination: new Cartesian3(0.0, -100000.0, 120000.0),
          orientation: {
            direction: Cartesian3.UNIT_Y,
            up: Cartesian3.UNIT_Z,
          },
        });
        expect(renderBackgroundPixel()).toEqual(identityPixel);
      }
    } finally {
      effects._pipeline._resources.backgroundCommand.framebuffer = undefined;
      framebuffer.destroy();
      colorTexture.destroy();
    }
  });

  it("keeps screen depth and sky composition out of forward transport", function () {
    expect(forwardFragmentSource).toContain("sceneGISTransportMedium(");
    expect(forwardFragmentSource).toContain("1.0 / gl_FragCoord.w");
    expect(forwardFragmentSource).not.toContain("u_depthTexture");
    expect(forwardFragmentSource).not.toContain("sceneGISGlobeSkyRadiance(");
    expect(forwardFragmentSource).not.toContain("out_FragColor");
    expect(aerialFragmentSource).not.toContain("sceneGISForwardAtmosphere");
  });

  [false, true].forEach((oit) => {
    it(`transports near and far transparent layers at their own distances (OIT ${oit})`, async function () {
      connectPlanar({ orderIndependentTranslucency: oit });
      await publishPlanarResources();
      scene.highDynamicRange = false;
      scene.backgroundColor = Color.BLUE;
      scene.camera.frustum.near = 0.1;
      scene.camera.setView({
        destination: new Cartesian3(0, 0, 10),
        orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_Z },
      });
      effects.showAtmosphere = false;
      effects.showAerialPerspective = false;
      effects.heightFogStartDistance = 250;
      effects.heightFogDensity = 0.001;
      effects.heightFogMaximumOpacity = 1;
      effects.heightFogInscatteringScale = 0;
      effects.heightFogDirectionalInscatteringScale = 0;
      function addLayer(distance, color) {
        return scene.primitives.add(
          new Primitive({
            geometryInstances: new GeometryInstance({
              geometry: BoxGeometry.fromDimensions({
                dimensions: new Cartesian3(distance * 3, 0.01, distance * 3),
                vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
              }),
              modelMatrix: Matrix4.fromTranslation(
                new Cartesian3(0, distance, 10),
              ),
              attributes: {
                color: ColorGeometryInstanceAttribute.fromColor(color),
              },
            }),
            appearance: new PerInstanceColorAppearance({
              flat: true,
              translucent: true,
              closed: true,
            }),
            asynchronous: false,
          }),
        );
      }
      addLayer(5000, new Color(0, 1, 0, 0.5));
      addLayer(2, new Color(1, 0, 0, 0.5));
      function render(fog) {
        effects.showHeightFog = fog;
        effects.update(scene, scene.frameState.time);
        scene.renderForSpecs();
        return Array.from(
          scene.context.readPixels({
            x: Math.floor(scene.drawingBufferWidth / 2),
            y: Math.floor(scene.drawingBufferHeight / 2),
            width: 1,
            height: 1,
          }),
        );
      }
      const clear = render(false);
      const fog = render(true);
      expect(scene._environmentState.useOIT).toBe(oit);
      expect(effects._pipeline._forwardActive).toBe(true);
      expect(clear[0]).toBeGreaterThan(30);
      expect(clear[1]).toBeGreaterThan(30);
      expect(clear[2]).toBeGreaterThan(30);
      expect(Math.abs(fog[0] - clear[0])).toBeLessThanOrEqual(2);
      expect(fog[1]).toBeLessThan(clear[1] * 0.5);
      expect(fog[2]).toBeLessThan(clear[2] * 0.5);
      const libraries = effects._pipeline
        .currentAerialProgram()
        .fragmentShaderSource.sources.join("\n");
      expect(libraries).toContain("sceneGISCloudDualPhase");
      expect(libraries).not.toContain("sceneGISMarchClouds");
      expect(libraries).not.toContain("sceneGISGlobeCloudDensitySample");
      const copy = effects._pipeline._resources.transportCopy.shaderProgram;
      expect(render(false)).toEqual(clear);
      effects.disconnectedCallback(effects._element);
      expect(copy._cachedShader.count).toBe(0);
    });
  });

  it("transports a Globe translucent glTF at its material depth", async function () {
    const center = Cartesian3.fromDegrees(0, 0, 1000);
    await connectControlledCloudMode("globe", () => {
      effects.cloudQuality = "low";
      effects.showCloudShadows = false;
      effects.showCrepuscularRays = false;
      effects.showBloom = false;
      effects.showLensFlare = false;
      effects.showAerialPerspective = true;
      effects.showHeightFog = true;
      effects.heightFogStartDistance = 250;
      scene.globe.show = false;
      scene.camera.setView({
        destination: Cartesian3.add(
          center,
          new Cartesian3(0, -3, 0),
          new Cartesian3(),
        ),
        orientation: { direction: Cartesian3.UNIT_Y, up: Cartesian3.UNIT_X },
      });
    });
    const time = JulianDate.fromIso8601("2026-03-20T12:00:00Z");
    const model = scene.primitives.add(
      await Model.fromGltfAsync({
        url: "./Data/Models/glTF-2.0/BoxInterleavedTranslucent/glTF/BoxInterleavedTranslucent.gltf",
        modelMatrix: Transforms.eastNorthUpToFixedFrame(center),
      }),
    );
    await pollToPromise(
      () => {
        effects.update(scene, time);
        scene.renderForSpecs(time);
        return model.ready;
      },
      { timeout: 60000 },
    );
    function centerPixel() {
      scene.renderForSpecs(time);
      return Array.from(
        scene.context.readPixels({
          x: Math.floor(scene.drawingBufferWidth / 2),
          y: Math.floor(scene.drawingBufferHeight / 2),
          width: 1,
          height: 1,
        }),
      );
    }
    const withModel = centerPixel();
    expect(effects._pipeline._forwardActive).toBe(true);
    model.show = false;
    const background = centerPixel();
    // The half-transparent red material absorbs the background's green light.
    expect(withModel[1]).toBeLessThan(background[1]);
    expect(withModel[1]).toBeGreaterThan(0);
  }, 120000);

  it("keeps Planar horizon fog and cloud haze continuous across finite and clear depth on the actual GPU", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    let showFog = false;
    const textures = [];
    const texture = (values, datatype = PixelDatatype.HALF_FLOAT) => {
      const result = new Texture({
        context: scene.context,
        width: 1,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: datatype,
        source: {
          width: 1,
          height: 1,
          arrayBufferView:
            datatype === PixelDatatype.FLOAT
              ? new Float32Array(values)
              : new Uint16Array(values.map(encodeFloat16)),
        },
      });
      textures.push(result);
      return result;
    };
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_perspective: () => true,
      u_sceneDepthPerspective: () => true,
      u_frustum: () => Cartesian4.ZERO,
      u_sceneDepthFrustum: () => Cartesian4.ZERO,
      u_linearSceneDepth: () => true,
      u_cameraDirection: () => Cartesian3.UNIT_Y,
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Z,
      u_altitude: () => 2213,
      u_sunDirection: () => Cartesian3.UNIT_Z,
      u_showAerialPerspective: () => false,
      u_showHeightFog: () => showFog,
      u_showClouds: () => false,
      u_heightFogDensity: () => 0.000008,
      u_heightFogHeightFalloff: () => 0.0002,
      u_heightFogStartDistance: () => 250,
      u_heightFogMaximumOpacity: () => 0.7,
      // Pure absorption isolates composition from the authored fog light.
      u_heightFogInscatteringScale: () => 0,
      u_heightFogDirectionalInscatteringScale: () => 0,
    };
    const library = [
      atmosphereSource,
      cloudShadowSource,
      heightFogSource,
      cloudSource,
      planarCloudTransportSource,
    ];
    const background = () =>
      executeHalfFloatQuad([...library, backgroundFragmentSource], {
        uniformMap: uniforms,
      })[0];
    try {
      const clearBackground = background();
      showFog = true;
      const fogBackground = background();
      expect(fogBackground).toEqual(clearBackground);
      const clearDepth = texture([0, 0, 0, 1], PixelDatatype.FLOAT);
      const finiteDepth = texture([1000000, 0, 0, 1], PixelDatatype.FLOAT);
      for (const coverage of [0, 0.5, 1]) {
        const color = texture([
          ...fogBackground
            .slice(0, 3)
            .map((c) => c * (1 - coverage) + 0.5 * coverage),
          0.375,
        ]);
        for (const depth of [clearDepth, finiteDepth]) {
          const render = () =>
            executeHalfFloatQuad([...library, aerialFragmentSource], {
              defines: ["SCENEGIS_NO_CLOUDS"],
              uniformMap: {
                ...uniforms,
                u_colorTexture: () => color,
                u_depthTexture: () => depth,
              },
            })[0];
          showFog = false;
          const unattenuated = render();
          showFog = true;
          const fogged = render();
          for (let c = 0; c < 3; ++c) {
            expect(fogged[c])
              .withContext(
                `coverage ${coverage}, clear ${depth === clearDepth}`,
              )
              .toEqualEpsilon(unattenuated[c] * 0.3, 0.001);
          }
          expect(fogged[3]).toBe(0.375);
        }
      }

      // No cloud body intersects this horizontal ray. A distant receiver and
      // clear sky share the full haze path, but nearby geometry clips it.
      const white = texture([1, 1, 1, 0.375]);
      const emptyCloud = texture([0, 0, 0, 1]);
      const noHit = texture([0, 0, 1, 0]);
      const nearDepth = texture([1000, 0, 0, 1], PixelDatatype.FLOAT);
      const haze = (depth, coverage, cloud) =>
        executeHalfFloatQuad([...library, aerialFragmentSource], {
          uniformMap: {
            ...uniforms,
            u_altitude: () => (cloud ? 2000 : 600),
            u_showHeightFog: () => false,
            u_showClouds: () => true,
            u_sceneGISShowCrepuscularRays: () => false,
            u_sceneGISShadowCloudTop: () => 3000,
            u_cloudCoverage: () => coverage,
            u_backgroundRadianceScale: () => 0,
            u_colorTexture: () => white,
            u_depthTexture: () => depth,
            u_cloudDistanceTexture: () => cloud?.distances ?? noHit,
            u_cloudColorTexture: () => cloud?.color ?? emptyCloud,
          },
        })[0];
      const sky = haze(clearDepth, 0.45);
      const ground = haze(finiteDepth, 0.45);
      const foreground = haze(nearDepth, 0.45);
      expect(sky[0]).toEqualEpsilon(
        Math.exp(-3.0e-5 * Math.exp(-0.6) * 200000),
        0.001,
      );
      expect(ground).toEqualEpsilon(sky, 0.001);
      expect(foreground[0]).toBeGreaterThan(0.98);
      expect(foreground[0]).toBeLessThan(1.0);
      expect(foreground[3]).toBe(0.375);
      expect(haze(finiteDepth, 0)).toEqual([1, 1, 1, 0.375]);

      // The same nearly opaque cloud spans both sides of the skyline.
      // Only the bounded haze interval may contribute behind its front.
      const transmission = 1 / 128;
      const opacity = 1 - transmission;
      const front = 1 / 512;
      const cloud = {
        distances: texture([2 * front, front, 1, 1]),
        color: texture([opacity, opacity, opacity, transmission]),
      };
      const cloudSky = haze(clearDepth, 0.35, cloud);
      const cloudGround = haze(finiteDepth, 0.35, cloud);
      const path = opacity * front * 1e6 + transmission * 200000;
      expect(cloudSky[0]).toEqualEpsilon(
        Math.exp(-2.25e-5 * Math.exp(-2) * path),
        0.001,
      );
      expect(cloudGround).toEqualEpsilon(cloudSky, 0.001);

      // The light sample must approach the same height from either side of
      // the horizon. A geometric midpoint jumps toward the 60 km slab top.
      const horizonFog = executeHalfFloatQuad(
        [
          ...library,
          `uniform sampler2D u_transmittanceTexture;
          uniform sampler2D u_irradianceTexture;
          void main() {
            float mu = (floor(gl_FragCoord.x) - 1.0) * 0.0001;
            out_FragColor = vec4(sceneGISApplyExponentialHeightFog(
              u_transmittanceTexture, u_irradianceTexture, vec3(0.0),
              vec3(0.0, 0.0, 2213.0), normalize(vec3(0.0, 1.0, mu)),
              normalize(vec3(0.0, 0.6, 0.8)), 1.0e9, 0.0,
              0.000008, 0.0002, 0.0, 250.0, 0.7, 2.5, 0.35, 0.0, 8.0), 1.0);
          }`,
        ],
        { width: 3, uniformMap: uniforms },
      );
      for (const side of [0, 2]) {
        for (let c = 0; c < 3; ++c) {
          expect(horizonFog[side][c])
            .withContext(`horizon side ${side}, channel ${c}`)
            .toEqualEpsilon(horizonFog[1][c], horizonFog[1][c] * 0.02);
        }
      }
      const quantiles = executeHalfFloatQuad(
        [
          ...library,
          `void main() {
            float index = floor(gl_FragCoord.x);
            float mu = index < 3.0 ? (index - 1.0) * 0.0001 : (index == 3.0 ? 0.3 : -0.3);
            float falloff = index == 0.0 ? 0.0 : 0.0002;
            float density = index == 3.0 ? 0.0000001 : 0.000008;
            vec3 origin = vec3(0.0, 0.0, 2213.0);
            vec3 direction = normalize(vec3(0.0, 1.0, mu));
            float start; float end;
            sceneGISHeightFogPlanarSegment(origin, direction, 1.0e6, 250.0, start, end);
            float tau = sceneGISHeightFogPlanarOpticalDepth(origin, direction, start, end, density, falloff, 0.0);
            float sampleDistance = sceneGISHeightFogPlanarSampleDistance(origin, direction, start, end, tau, density, falloff, 0.0);
            float prefix = sceneGISHeightFogPlanarOpticalDepth(origin, direction, start, sampleDistance, density, falloff, 0.0);
            out_FragColor = vec4((1.0-exp(-prefix))/(1.0-exp(-tau)),
              float(sampleDistance >= start && sampleDistance <= end), 0.0, 1.0);
          }`,
        ],
        { width: 5, uniformMap: uniforms },
      );
      for (const pixel of quantiles) {
        expect(pixel).toEqualEpsilon([0.5, 1, 0, 1], 0.003);
      }
    } finally {
      textures.forEach((value) => value.destroy());
    }
  });

  it("qualifies the Planar final medium composition on immutable HDR inputs", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();

    const width = 4;
    const alpha = 0.375;
    const makeHalfTexture = (pixels) =>
      new Texture({
        context: scene.context,
        width,
        height: 1,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.HALF_FLOAT,
        source: {
          width,
          height: 1,
          arrayBufferView: new Uint16Array(pixels.flat().map(encodeFloat16)),
        },
      });
    const makeDepthTexture = (depth) => {
      const depthTexture = new Texture({
        context: scene.context,
        width,
        height: 1,
        pixelFormat: PixelFormat.DEPTH_COMPONENT,
        pixelDatatype: PixelDatatype.UNSIGNED_INT,
      });
      const colorTexture = new Texture({
        context: scene.context,
        width,
        height: 1,
      });
      const framebuffer = new Framebuffer({
        context: scene.context,
        colorTextures: [colorTexture],
        depthTexture,
        destroyAttachments: false,
      });
      try {
        new ClearCommand({
          color: Color.BLACK,
          depth,
          framebuffer,
        }).execute(scene.context);
      } finally {
        framebuffer.destroy();
        colorTexture.destroy();
      }
      return depthTexture;
    };

    scene.logarithmicDepthBuffer = false;
    scene.camera.switchToPerspectiveFrustum();
    scene.camera.frustum.near = 1.0;
    scene.camera.frustum.far = 100000.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, -10000.0, 30000.0),
      orientation: {
        direction: Cartesian3.normalize(
          new Cartesian3(0.0, 1.0, -0.2),
          new Cartesian3(),
        ),
        up: Cartesian3.normalize(
          new Cartesian3(0.0, 0.2, 1.0),
          new Cartesian3(),
        ),
      },
    });
    scene.renderForSpecs();
    scene.context.uniformState.updateCamera(scene.camera);
    scene.context.uniformState.updateFrustum(scene.camera.frustum);

    const inputPixels = Array.from({ length: width }, () => [
      0.2,
      0.3,
      0.4,
      alpha,
    ]);
    const inputTexture = makeHalfTexture(inputPixels);
    const cloudColorTexture = makeHalfTexture([
      [0.0, 0.0, 0.0, 1.0],
      [0.4, 0.2, 0.1, 0.5],
      [0.1, 0.35, 0.15, 0.65],
      [0.25, 0.15, 0.35, 0.4],
    ]);
    const encodeDistance = (distance) => distance / 1000000.0;
    const cloudDistanceTexture = makeHalfTexture([
      [0.0, 0.0, 0.0, 0.0],
      [encodeDistance(6000.0), encodeDistance(4000.0), 1.0, 1.0],
      [encodeDistance(95000.0), encodeDistance(90000.0), 1.0, 1.0],
      [encodeDistance(98000.0), encodeDistance(90000.0), 1.0, 1.0],
    ]);
    const clearDepthTexture = makeDepthTexture(1.0);
    const finiteDistance = 20000.0;
    const near = scene.camera.frustum.near;
    const far = scene.camera.frustum.far;
    const finiteDepth =
      (far * (finiteDistance - near)) / (finiteDistance * (far - near));
    const finiteDepthTexture = makeDepthTexture(finiteDepth);
    const resources = effects._pipeline._resources;
    const states = {
      baseline: [false, false, false],
      aerial: [true, false, false],
      fog: [false, true, false],
      aerialFog: [true, true, false],
      cloud: [false, false, true],
      combined: [true, true, true],
    };
    const render = (
      depthTexture,
      state,
      colorTexture = inputTexture,
      sourceScale = 10.0,
      cloudTexture = cloudColorTexture,
    ) =>
      executeHalfFloatQuad(
        [
          atmosphereSource,
          cloudShadowSource,
          heightFogSource,
          cloudSource,
          planarCloudTransportSource,
          aerialFragmentSource,
        ],
        {
          width,
          uniformMap: {
            ...effects._pipeline._uniformMap,
            u_colorTexture: () => colorTexture,
            u_depthTexture: () => depthTexture,
            u_linearSceneDepth: () => false,
            u_cloudDepthOffset: () => Cartesian2.ZERO,
            u_perspective: () => true,
            u_cameraDirection: () => scene.camera.directionWC,
            u_cameraRight: () => scene.camera.rightWC,
            u_cameraUp: () => scene.camera.upWC,
            u_east: () => Cartesian3.UNIT_X,
            u_north: () => Cartesian3.UNIT_Y,
            u_vertical: () => Cartesian3.UNIT_Z,
            u_sunDirection: () =>
              Cartesian3.normalize(
                new Cartesian3(0.4, 0.2, 0.89),
                new Cartesian3(),
              ),
            u_altitude: () => 30000.0,
            u_aerialRadianceScale: () => 1.0,
            u_backgroundRadianceScale: () => sourceScale,
            u_showAerialPerspective: () => state[0],
            u_showHeightFog: () => state[1],
            u_showClouds: () => state[2],
            // This fixture supplies resolved cloud pixels, without local haze.
            u_cloudCoverage: () => 0.0,
            u_heightFogDensity: () => 0.00003,
            u_heightFogHeightFalloff: () => 0.0001,
            u_heightFogBaseHeight: () => 0.0,
            u_heightFogStartDistance: () => 0.0,
            u_heightFogMaximumOpacity: () => 1.0,
            u_heightFogInscatteringScale: () => 1.0,
            u_heightFogDirectionalInscatteringScale: () => 0.6,
            u_heightFogDirectionalInscatteringExponent: () => 4.0,
            u_transmittanceTexture: () => resources.transmittanceTexture,
            u_scatteringTexture: () => resources.scatteringTexture,
            u_irradianceTexture: () => resources.irradianceTexture,
            u_cloudColorTexture: () => cloudTexture,
            u_cloudDistanceTexture: () => cloudDistanceTexture,
          },
        },
      );

    try {
      // Black inputs isolate fog source energy from independently authored surface/cloud colors.
      const blackInput = makeHalfTexture(
        inputPixels.map(() => [0, 0, 0, alpha]),
      );
      const blackCloud = makeHalfTexture([
        [0, 0, 0, 1],
        [0, 0, 0, 0.5],
        [0, 0, 0, 0.65],
        [0, 0, 0, 0.4],
      ]);
      try {
        for (const [depth, state, index, label] of [
          [finiteDepthTexture, states.fog, 0, "finite fog"],
          [clearDepthTexture, states.fog, 0, "clear fog"],
          [clearDepthTexture, [false, true, true], 1, "cloud fog"],
        ]) {
          const one = render(depth, state, blackInput, 1, blackCloud)[index];
          const scaled = render(depth, state, blackInput, 2.5, blackCloud)[
            index
          ];
          expect(rgbEnergy(one)).toBeGreaterThan(0);
          for (let channel = 0; channel < 3; channel++) {
            expect(scaled[channel])
              .withContext(label)
              .toEqualEpsilon(one[channel] * 2.5, 0.003);
          }
          expect(scaled[3]).toBe(alpha);
        }
        const background = (scale) =>
          executeHalfFloatQuad(
            [
              atmosphereSource,
              cloudShadowSource,
              heightFogSource,
              backgroundFragmentSource,
            ],
            {
              uniformMap: {
                ...effects._pipeline._uniformMap,
                u_perspective: () => true,
                u_frustum: () => new Cartesian4(0, 0, 0, 0),
                u_cameraDirection: () => Cartesian3.UNIT_Y,
                u_cameraRight: () => Cartesian3.UNIT_X,
                u_cameraUp: () => Cartesian3.UNIT_Z,
                u_altitude: () => 706,
                u_sunDirection: () => Cartesian3.UNIT_Z,
                u_showHeightFog: () => true,
                u_backgroundRadianceScale: () => scale,
              },
            },
          )[0];
        const one = background(1);
        const scaled = background(2.5);
        for (let channel = 0; channel < 3; channel++) {
          expect(scaled[channel])
            .withContext("physical background")
            .toEqualEpsilon(one[channel] * 2.5, 0.003);
        }
        const directional = executeHalfFloatQuad(
          [
            atmosphereSource,
            cloudShadowSource,
            heightFogSource,
            `void main() { out_FragColor = vec4(sceneGISHeightFogDirectionalSource(vec3(0.7, 0.8, 0.9)), 1.0); }`,
          ],
          { uniformMap: effects._pipeline._uniformMap },
        )[0];
        expect(directional).toEqualEpsilon([0.7, 0.8, 0.9, 1.0], 0.001);
      } finally {
        blackInput.destroy();
        blackCloud.destroy();
      }
      const clear = {};
      const finite = {};
      for (const [name, state] of Object.entries(states)) {
        clear[name] = render(clearDepthTexture, state);
        finite[name] = render(finiteDepthTexture, state);
        for (const pixel of [...clear[name], ...finite[name]]) {
          expect(pixel.every(Number.isFinite)).toBe(true);
          expect(pixel.slice(0, 3).every((value) => value >= 0.0)).toBe(true);
          expectFiniteHdrStorage(pixel);
          expect(pixel[3]).toBe(alpha);
        }
      }

      const storedInput = inputPixels[0].map((value) =>
        decodeFloat16(encodeFloat16(value)),
      );
      for (const pixel of [...clear.baseline, ...finite.baseline]) {
        expect(pixel).toEqual(storedInput);
      }
      expect(clear.aerial[0]).toEqual(clear.baseline[0]);
      expect(clear.fog[0]).not.toEqual(clear.baseline[0]);
      expect(clear.combined[0]).toEqual(clear.fog[0]);
      expect(finite.aerial[0]).not.toEqual(finite.baseline[0]);
      expect(finite.fog[0]).not.toEqual(finite.baseline[0]);
      expect(rgbEnergy(finite.combined[0])).toBeGreaterThan(0.0);

      // Separate passes establish atmosphere-before-fog order independently
      // of the production combined branch, allowing one half-float rounding.
      const aerialInput = makeHalfTexture(finite.aerial);
      try {
        const sequential = render(finiteDepthTexture, states.fog, aerialInput);
        for (let x = 0; x < width; x++) {
          expect(finite.aerialFog[x]).toEqualEpsilon(sequential[x], 0.002);
        }
      } finally {
        aerialInput.destroy();
      }

      // Empty and occluded cloud samples preserve the complete opaque medium
      // result, while a visible foreground cloud must change it.
      for (const x of [0, 2, 3]) {
        expect(finite.combined[x]).toEqual(finite.aerialFog[x]);
      }
      expect(finite.combined[1]).not.toEqual(finite.aerialFog[1]);

      expect(clear.cloud[0]).toEqual(clear.baseline[0]);
      expect(clear.cloud[1]).not.toEqual(clear.baseline[1]);
      expect(clear.cloud[1]).not.toEqual(clear.cloud[2]);
      expect(clear.cloud[2]).not.toEqual(clear.cloud[3]);
      expect(finite.cloud[0]).toEqual(finite.baseline[0]);
      expect(finite.cloud[1]).not.toEqual(finite.baseline[1]);
      expect(finite.cloud[2]).toEqual(finite.baseline[2]);
      expect(finite.cloud[3]).toEqual(finite.baseline[3]);
      const storedClouds = readHalfTexturePixels(cloudColorTexture);
      for (let x = 1; x < width; x++) {
        for (let channel = 0; channel < 3; channel++) {
          const expected =
            storedInput[channel] * storedClouds[x][3] +
            storedClouds[x][channel];
          expect(clear.cloud[x][channel]).toEqualEpsilon(expected, 0.001);
        }
      }
      for (const pixel of [...clear.cloud, ...finite.cloud]) {
        expect(Math.max(...pixel.slice(0, 3))).toBeLessThan(2.0);
      }

      // The native Planar page uses a 0.1 m near plane over a continental
      // extent. Expose the production distance before medium composition.
      scene.camera.frustum.near = 0.1;
      scene.camera.frustum.far = 30000000.0;
      scene.context.uniformState.updateFrustum(scene.camera.frustum);
      const farForwardDistance = 200000.0;
      const logDepth =
        Math.log2(farForwardDistance - scene.camera.frustum.near + 1.0) /
        Math.log2(scene.camera.frustum.far - scene.camera.frustum.near + 1.0);
      const farDepthTexture = makeDepthTexture(logDepth);
      const distancePrefix =
        aerialFragmentSource.slice(
          0,
          aerialFragmentSource.indexOf("void sceneGISMediumRay"),
        ) +
        aerialFragmentSource.slice(
          aerialFragmentSource.indexOf("in vec2 v_textureCoordinates;"),
          aerialFragmentSource.indexOf("    vec3 rayOrigin;"),
        );
      const producerPrefix = cloudFragmentSource
        .slice(0, cloudFragmentSource.indexOf("    float cloudBase ="))
        .replace(/layout \(location = [01]\) out vec4 out_FragData_[01];/g, "");
      const resolvePrefix = cloudResolveFragmentSource
        .slice(0, cloudResolveFragmentSource.indexOf("    vec4 colorSum ="))
        .replace(/layout \(location = [01]\) out vec4 out_FragData_[01];/g, "");
      const lossyPrefix = distancePrefix.replaceAll(
        "sceneGISWindowToEyeCoordinates(gl_FragCoord.xy, rawDepth)",
        "czm_windowToEyeCoordinates(vec4(gl_FragCoord.xy, czm_readDepth(u_depthTexture, v_textureCoordinates), 1.0))",
      );
      expect(lossyPrefix).not.toBe(distancePrefix);
      const projectionX = scene.camera.frustum.projectionMatrix[0];
      function maximumDistanceError(prefix, value, targetWidth) {
        const dimensions = new Cartesian2(targetWidth, 1);
        const distances = executeHalfFloatQuad(
          [
            atmosphereSource,
            cloudShadowSource,
            cloudSource,
            `${prefix}
    out_FragColor = vec4(${value} / 1000000.0, 0.0, 0.0, 1.0);
}`,
          ],
          {
            width: targetWidth,
            defines: ["LOG_DEPTH", "LOG_DEPTH_READ_ONLY"],
            uniformMap: {
              ...effects._pipeline._uniformMap,
              u_linearSceneDepth: () => false,
              u_cloudTracePhased: () => false,
              u_cloudDepthOffset: () => Cartesian2.ZERO,
              u_colorTexture: () => inputTexture,
              u_depthTexture: () => farDepthTexture,
              u_cloudLowDistanceTexture: () => cloudDistanceTexture,
              u_cloudBufferDimensions: () => dimensions,
              u_perspective: () => true,
              u_showClouds: () => true,
              u_cameraDirection: () => scene.camera.directionWC,
              u_cameraRight: () => scene.camera.rightWC,
              u_cameraUp: () => scene.camera.upWC,
            },
          },
        );
        let maximumError = 0;
        for (let x = 0; x < targetWidth; x++) {
          const eyeX = ((2.0 * (x + 0.5)) / targetWidth - 1.0) / projectionX;
          const expected = farForwardDistance * Math.hypot(eyeX, 1.0);
          expect(distances[x].every(Number.isFinite)).toBe(true);
          maximumError = Math.max(
            maximumError,
            Math.abs(distances[x][0] * 1000000.0 - expected),
          );
        }
        return maximumError;
      }
      try {
        for (const [name, prefix, value, targetWidth] of [
          ["aerial", distancePrefix, "distanceToPoint", width],
          ["producer", producerPrefix, "distanceToGeometry", width / 2],
          ["resolve", resolvePrefix, "sceneDistanceMeters", width],
        ]) {
          expect(maximumDistanceError(prefix, value, targetWidth))
            .withContext(`Planar log-depth ${name}`)
            .toBeLessThan(260.0);
        }
        expect(maximumDistanceError(lossyPrefix, "distanceToPoint", width))
          .withContext("old Planar inverse-projection precision loss")
          .toBeGreaterThan(1000.0);
      } finally {
        farDepthTexture.destroy();
      }
    } finally {
      inputTexture.destroy();
      cloudColorTexture.destroy();
      cloudDistanceTexture.destroy();
      clearDepthTexture.destroy();
      finiteDepthTexture.destroy();
    }
  });

  it("proves planar aerial near-far and day-sunset-night pixel deltas", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    effects.showAtmosphere = false;
    scene.logarithmicDepthBuffer = false;
    scene.camera.switchToOrthographicFrustum();
    scene.camera.frustum.width = 1000.0;
    scene.camera.frustum.near = 1.0;
    scene.camera.frustum.far = 100000.0;
    scene.camera.setView({
      destination: new Cartesian3(0.0, 0.0, 30000.0),
      orientation: {
        direction: Cartesian3.negate(Cartesian3.UNIT_Z, new Cartesian3()),
        up: Cartesian3.UNIT_Y,
      },
    });
    scene.renderForSpecs();
    scene.context.uniformState.updateCamera(scene.camera);
    scene.context.uniformState.updateFrustum(scene.camera.frustum);

    const inputTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: {
        arrayBufferView: new Uint8Array([128, 112, 96, 255]),
      },
    });
    const depthTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.DEPTH_COMPONENT,
      pixelDatatype: PixelDatatype.UNSIGNED_INT,
    });
    const depthColorTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
    });
    const depthFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [depthColorTexture],
      depthTexture,
      destroyAttachments: false,
    });
    const depthClear = new ClearCommand({
      color: Color.BLACK,
      depth: 1.0,
      framebuffer: depthFramebuffer,
    });

    function depthForDistance(distance) {
      const near = scene.camera.frustum.near;
      const far = scene.camera.frustum.far;
      return (distance - near) / (far - near);
    }

    function renderAerial(distance) {
      depthClear.depth =
        distance === undefined ? 1.0 : depthForDistance(distance);
      depthClear.execute(scene.context);
      effects._pipeline.executeHdr(
        scene.context,
        inputTexture,
        depthTexture,
        scene.context.defaultTexture,
      );
      return Array.from(
        scene.context.readPixels({
          framebuffer:
            effects._pipeline._resources.aerialFramebuffer.framebuffer,
          width: 1,
          height: 1,
        }),
        decodeFloat16,
      );
    }

    try {
      const nearPixel = renderAerial(5000.0);
      const farPixel = renderAerial(29000.0);
      const inputPixel = [128 / 255, 112 / 255, 96 / 255, 1.0];
      expect(nearPixel).not.toEqual(inputPixel);
      expect(farPixel).not.toEqual(inputPixel);
      const nearDelta = rgbEnergy(
        nearPixel.map((value, index) => Math.abs(value - inputPixel[index])),
      );
      const farDelta = rgbEnergy(
        farPixel.map((value, index) => Math.abs(value - inputPixel[index])),
      );
      expect(farDelta).toBeGreaterThan(nearDelta);

      const scaled = [];
      for (const scale of [0.0, 1.0, 2.0]) {
        effects.aerialRadianceScale = scale;
        scaled.push(renderAerial(29000.0));
      }
      effects.aerialRadianceScale = 0.0;
      expect(renderAerial(29000.0)).toEqual(scaled[0]);
      let scaledChannels = 0;
      for (let channel = 0; channel < 3; channel++) {
        const firstRadiance = scaled[1][channel] - scaled[0][channel];
        const secondRadiance = scaled[2][channel] - scaled[0][channel];
        scaledChannels += Math.abs(firstRadiance) > 1.0e-5 ? 1 : 0;
        expect(Math.abs(secondRadiance - firstRadiance * 2.0)).toBeLessThan(
          0.005,
        );
      }
      expect(scaledChannels).toBeGreaterThan(0);

      effects.aerialRadianceScale = 1.0;
      effects.backgroundRadianceScale = 0.0;
      const backgroundZero = renderAerial(29000.0);
      effects.backgroundRadianceScale = 64.0;
      expect(renderAerial(29000.0)).toEqual(backgroundZero);

      effects.aerialRadianceScale = 64.0;
      expectFiniteHdrStorage(renderAerial(29000.0));
      effects.aerialRadianceScale = 1.0;

      const lightingPixels = [];
      for (const sun of [
        new Cartesian3(0.4, 0.2, 0.89),
        new Cartesian3(0.99, 0.0, 0.03),
        new Cartesian3(0.4, 0.2, -0.89),
      ]) {
        environment.sunDirection = Cartesian3.normalize(sun, new Cartesian3());
        environment.update(scene, scene.frameState.time);
        lightingPixels.push(renderAerial(29000.0));
      }
      expect(lightingPixels[0]).not.toEqual(lightingPixels[1]);
      expect(lightingPixels[1]).not.toEqual(lightingPixels[2]);

      effects.showAerialPerspective = false;
      effects.showHeightFog = true;
      environment.sunDirection = Cartesian3.normalize(
        new Cartesian3(0.4, 0.2, 0.89),
        new Cartesian3(),
      );
      environment.update(scene, scene.frameState.time);
      effects.backgroundRadianceScale = 0.0;
      effects.aerialRadianceScale = 0.0;
      const fogOnly = renderAerial(29000.0);
      const clearFog = renderAerial(undefined);
      expect(fogOnly).not.toEqual(clearFog);
      expect(fogOnly[3]).toBe(clearFog[3]);

      effects.backgroundRadianceScale = 64.0;
      effects.aerialRadianceScale = 64.0;
      expect(renderAerial(29000.0)).toEqual(fogOnly);

      effects.heightFogInscatteringScale = 64.0;
      effects.heightFogDirectionalInscatteringScale = 64.0;
      expectFiniteHdrStorage(renderAerial(29000.0));
    } finally {
      depthFramebuffer.destroy();
      depthColorTexture.destroy();
      depthTexture.destroy();
      inputTexture.destroy();
    }
  });

  it("proves horizontal shallow and high-outside planar aerial pixels in both projections", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    effects.showAtmosphere = false;
    scene.logarithmicDepthBuffer = false;
    scene.canvas.width = 8;
    scene.canvas.height = 8;
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.89),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);

    const inputTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.RGBA,
      pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
      source: {
        arrayBufferView: new Uint8Array([128, 112, 96, 255]),
      },
    });
    const depthTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
      pixelFormat: PixelFormat.DEPTH_COMPONENT,
      pixelDatatype: PixelDatatype.UNSIGNED_INT,
    });
    const depthColorTexture = new Texture({
      context: scene.context,
      width: 1,
      height: 1,
    });
    const depthFramebuffer = new Framebuffer({
      context: scene.context,
      colorTextures: [depthColorTexture],
      depthTexture,
      destroyAttachments: false,
    });
    const depthClear = new ClearCommand({
      color: Color.BLACK,
      depth: 1.0,
      framebuffer: depthFramebuffer,
    });

    function configureCamera(orthographic, position, direction) {
      if (orthographic) {
        scene.camera.switchToOrthographicFrustum();
        scene.camera.frustum.width = 1000.0;
      } else {
        scene.camera.switchToPerspectiveFrustum();
      }
      scene.camera.frustum.near = 1.0;
      scene.camera.frustum.far = 1000000.0;
      scene.camera.setView({
        destination: position,
        orientation: {
          direction,
          up: Cartesian3.UNIT_Z,
        },
      });
      scene.renderForSpecs();
      scene.context.uniformState.updateCamera(scene.camera);
      scene.context.uniformState.updateFrustum(scene.camera.frustum);
    }

    function depthForDistance(distance, orthographic) {
      const near = scene.camera.frustum.near;
      const far = scene.camera.frustum.far;
      return orthographic
        ? (distance - near) / (far - near)
        : (far * (distance - near)) / (distance * (far - near));
    }

    function renderAerial(distance, orthographic) {
      depthClear.depth =
        distance === undefined ? 1.0 : depthForDistance(distance, orthographic);
      depthClear.execute(scene.context);
      effects._pipeline.executeHdr(
        scene.context,
        inputTexture,
        depthTexture,
        scene.context.defaultTexture,
      );
      return Array.from(
        scene.context.readPixels({
          framebuffer:
            effects._pipeline._resources.aerialFramebuffer.framebuffer,
          width: 1,
          height: 1,
        }),
        decodeFloat16,
      );
    }

    function deltaEnergy(pixel, identity) {
      return rgbEnergy(
        pixel.map((value, index) => Math.abs(value - identity[index])),
      );
    }

    try {
      const distances = [50000.0, 150000.0, 300000.0];
      for (const orthographic of [false, true]) {
        configureCamera(
          orthographic,
          new Cartesian3(0.0, 0.0, 1000.0),
          Cartesian3.UNIT_Y,
        );
        const horizontalIdentity = renderAerial(undefined, orthographic);
        const horizontalDeltas = distances.map((distance) =>
          deltaEnergy(renderAerial(distance, orthographic), horizontalIdentity),
        );
        expect(horizontalDeltas[0]).toBeGreaterThan(0.0);
        expect(horizontalDeltas[1]).toBeGreaterThan(horizontalDeltas[0]);
        expect(horizontalDeltas[2]).toBeGreaterThan(horizontalDeltas[1]);

        configureCamera(
          orthographic,
          new Cartesian3(0.0, 0.0, 30000.0),
          Cartesian3.normalize(
            new Cartesian3(0.0, Math.sqrt(1.0 - 0.05 * 0.05), 0.05),
            new Cartesian3(),
          ),
        );
        const shallowIdentity = renderAerial(undefined, orthographic);
        const shallowDeltas = distances.map((distance) =>
          deltaEnergy(renderAerial(distance, orthographic), shallowIdentity),
        );
        expect(shallowDeltas[0]).toBeGreaterThan(0.0);
        expect(shallowDeltas[1]).toBeGreaterThan(shallowDeltas[0]);
        expect(shallowDeltas[2]).toBeGreaterThan(shallowDeltas[1]);

        configureCamera(
          orthographic,
          new Cartesian3(0.0, -100000.0, 120000.0),
          Cartesian3.normalize(
            new Cartesian3(0.0, 0.98, -0.2),
            new Cartesian3(),
          ),
        );
        const beforeSlab = renderAerial(250000.0, orthographic);
        const insideSlab = renderAerial(450000.0, orthographic);
        expect(effects._pipeline._frame.altitude).toBe(120000.0);
        expect(insideSlab).not.toEqual(beforeSlab);
        expect(deltaEnergy(insideSlab, beforeSlab)).toBeGreaterThan(0.0);

        effects.showAerialPerspective = false;
        effects.showHeightFog = true;
        const fogClear = renderAerial(undefined, orthographic);
        expect(renderAerial(250000.0, orthographic)).toEqual(fogClear);
        const fogInsideSlab = renderAerial(450000.0, orthographic);
        expect(fogInsideSlab).not.toEqual(fogClear);
        expect(deltaEnergy(fogInsideSlab, fogClear)).toBeGreaterThan(0.0);

        configureCamera(
          orthographic,
          new Cartesian3(0.0, -100000.0, 120000.0),
          Cartesian3.UNIT_Y,
        );
        const nonintersectingClear = renderAerial(undefined, orthographic);
        expect(renderAerial(450000.0, orthographic)).toEqual(
          nonintersectingClear,
        );
        effects.showHeightFog = false;
        effects.showAerialPerspective = true;
      }
    } finally {
      depthFramebuffer.destroy();
      depthColorTexture.destroy();
      depthTexture.destroy();
      inputTexture.destroy();
    }
  });

  it("renders real opaque planar depth through linear and log aerial variants", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources(true);
    effects.showAtmosphere = false;
    effects.aerialRadianceScale = 10.0;
    environment.sunDirection = Cartesian3.normalize(
      new Cartesian3(0.4, 0.2, 0.89),
      new Cartesian3(),
    );
    environment.update(scene, scene.frameState.time);
    // Publish the current Sun and cloud state before rendering.
    effects.update(scene, scene.frameState.time);
    scene.canvas.width = 64;
    scene.canvas.height = 64;
    let capturedDepthTexture;
    const executeHdr = effects._pipeline.executeHdr;
    effects._pipeline.executeHdr = function (
      context,
      colorTexture,
      depthTexture,
      idTexture,
    ) {
      capturedDepthTexture = depthTexture;
      return executeHdr.call(
        this,
        context,
        colorTexture,
        depthTexture,
        idTexture,
      );
    };
    const depthPrimitive = scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(150000.0, 150000.0, 100000.0),
            vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
          }),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromBytes(80, 96, 112, 255),
            ),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          flat: true,
          translucent: false,
          closed: true,
        }),
        asynchronous: false,
      }),
    );

    const direction = Cartesian3.normalize(
      new Cartesian3(0.0, 1.0, -0.2),
      new Cartesian3(),
    );
    const up = Cartesian3.normalize(
      new Cartesian3(0.0, 0.2, 1.0),
      new Cartesian3(),
    );
    try {
      for (const projection of ["perspective", "orthographic"]) {
        if (projection === "perspective") {
          scene.camera.switchToPerspectiveFrustum();
        } else {
          scene.camera.switchToOrthographicFrustum();
          scene.camera.frustum.width = 200000.0;
        }
        scene.camera.frustum.near = projection === "perspective" ? 0.5 : 1.0;
        scene.camera.frustum.far = 1000000.0;
        scene.camera.setView({
          destination: new Cartesian3(0.0, 0.0, 120000.0),
          orientation: { direction, up },
        });
        for (const logarithmicDepth of [false, true]) {
          depthPrimitive.modelMatrix = Matrix4.fromTranslation(
            new Cartesian3(
              0.0,
              projection === "perspective" && logarithmicDepth
                ? 650000.0
                : 120000.0,
              0.0,
            ),
            new Matrix4(),
          );
          scene.logarithmicDepthBuffer = logarithmicDepth;
          effects.showAerialPerspective = false;
          scene.render();
          const identity = readFramePixels();
          const depthEvidence = readResolvedDepthEvidence(
            capturedDepthTexture,
            scene.frameState.useLogDepth,
          );
          const geometryDepth = depthEvidence.filter((pixel) => pixel[3] > 0.5);
          const depthReport = JSON.stringify({
            rawZero: depthEvidence.filter((pixel) => pixel[0] > 60000.0).length,
            rawOne: depthEvidence.filter((pixel) => pixel[0] === 0.0).length,
            finite: geometryDepth.length,
          });
          if (projection === "perspective" && logarithmicDepth) {
            expect(geometryDepth.length)
              .withContext(
                `${projection} logarithmicDepth=${logarithmicDepth} geometry depth ${depthReport}`,
              )
              .toBeGreaterThan(16);
          }
          for (const pixel of geometryDepth) {
            expect(Number.isFinite(pixel[2])).toBe(true);
            expect(pixel[2]).toBeGreaterThan(0.0);
          }
          effects.showAerialPerspective = true;
          scene.render();
          const aerial = readFramePixels();
          effects.showAerialPerspective = false;
          effects.showHeightFog = true;
          scene.render();
          const fogOnly = readFramePixels();
          const actualLogDepth = scene.frameState.useLogDepth;
          if (projection === "perspective" && logarithmicDepth) {
            expect(maximumRgbDelta(aerial, identity))
              .withContext("perspective integrated log depth")
              .toBeGreaterThan(0);
            expect(maximumRgbDelta(fogOnly, identity))
              .withContext("perspective integrated log-depth fog")
              .toBeGreaterThan(0);
          }
          expect(effects._pipeline._resources.aerialCommand.shaderProgram).toBe(
            actualLogDepth
              ? effects._pipeline._resources.aerialLogDepthProgram
              : effects._pipeline._resources.aerialProgram,
          );
          effects.showHeightFog = false;
        }
      }
    } finally {
      effects._pipeline.executeHdr = executeHdr;
    }
  });

  it("preserves far Globe cloud depth and continuous coverage with a small near plane", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const context = scene.context;
    const width = 24;
    const height = 48;
    const textures = [];
    scene.canvas.width = width;
    scene.canvas.height = height;
    scene.renderForSpecs();
    let perspective = true;
    let depth;
    let cloudDistance;
    let frustum;
    const dimensions = new Cartesian2(width, height);
    function texture(get) {
      const values = Array.from({ length: width * height }, (_, i) =>
        get(i % width, Math.floor(i / width)),
      );
      const result = new Texture({
        context,
        width,
        height,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.FLOAT,
        sampler: Sampler.NEAREST,
        flipY: false,
        source: { arrayBufferView: new Float32Array(values.flat()) },
      });
      textures.push(result);
      return result;
    }
    const input = texture(() => [0.2, 0.3, 0.4, 1]);
    const cloudColor = texture(() => [0.3, 0.2, 0.1, 0.5]);
    const uniforms = {
      ...effects._pipeline._uniformMap,
      u_perspective: () => perspective,
      u_frustum: () => frustum,
      u_cameraDirection: () => new Cartesian3(0, 0, -1),
      u_cameraRight: () => Cartesian3.UNIT_X,
      u_cameraUp: () => Cartesian3.UNIT_Y,
      u_east: () => Cartesian3.UNIT_X,
      u_north: () => Cartesian3.UNIT_Y,
      u_vertical: () => Cartesian3.UNIT_Z,
      u_altitude: () => 200000,
      u_hasCurrentGlobeDepth: () => true,
      u_depthTexture: () => depth,
      u_colorTexture: () => input,
      u_cloudColorTexture: () => cloudColor,
      u_cloudDistanceTexture: () => cloudDistance,
      u_cloudLowDistanceTexture: () => cloudDistance,
      u_cloudTracePhased: () => false,
      u_cloudBufferDimensions: () => dimensions,
      u_showClouds: () => true,
      u_showAerialPerspective: () => false,
      u_showHeightFog: () => false,
      u_sceneGISShowCrepuscularRays: () => false,
      u_cloudCoverage: () => 0,
    };
    function draw(source, defines) {
      const program = createEnvironmentEffectsProgramForSpecs(
        context,
        source,
        true,
        defines,
      );
      try {
        return executeHalfFloatQuad(program._fragmentShaderSource.sources, {
          width,
          height,
          defines: program._fragmentShaderSource.defines,
          uniformMap: uniforms,
        });
      } finally {
        program.destroy();
      }
    }
    function depthProbe(source, boundary, distanceExpression) {
      // Preserve the product's complete ray/depth block, exposing its result
      // before unrelated marching/reconstruction work in a single attachment.
      const prefix = source
        .slice(0, source.indexOf(boundary))
        .replace(/layout \(location = [01]\) out vec4 out_FragData_[01];/g, "");
      return `${prefix}
        out_FragColor = vec4(${distanceExpression} / 1000000.0, 0.0, 0.0, 1.0);
      }`;
    }
    const producerProbe = depthProbe(
      cloudFragmentSource,
      "    float cloudBase =",
      "distanceToGeometry",
    );
    const resolveProbe = depthProbe(
      cloudResolveFragmentSource,
      "    vec4 colorSum =",
      "sceneDistanceMeters",
    );
    const oldAerial = aerialFragmentSource.replace(
      "gl_FragCoord.xy, rawDepth",
      "vec4(gl_FragCoord.xy, czm_readDepth(u_depthTexture, v_textureCoordinates), 1.0)",
    );
    expect(oldAerial).not.toBe(aerialFragmentSource);
    try {
      for (const logarithmicDepth of [true, false]) {
        perspective = logarithmicDepth;
        if (perspective) {
          scene.camera.switchToPerspectiveFrustum();
          scene.camera.frustum.fov = 0.5;
        } else {
          scene.camera.switchToOrthographicFrustum();
          scene.camera.frustum.width = 120000;
        }
        const cameraFrustum = scene.camera.frustum;
        cameraFrustum.near = 0.1;
        cameraFrustum.far = 1000000;
        cameraFrustum.aspectRatio = width / height;
        context.uniformState.updateCamera(scene.camera);
        context.uniformState.updateFrustum(cameraFrustum);
        const offCenter = cameraFrustum._offCenterFrustum;
        const divisor = perspective ? cameraFrustum.near : 1;
        frustum = new Cartesian4(
          offCenter.left / divisor,
          offCenter.right / divisor,
          offCenter.bottom / divisor,
          offCenter.top / divisor,
        );
        function forwardDistance(y) {
          return 180000 + (y + 0.5) * 4000;
        }
        const currentFrustum = frustum;
        const isPerspective = perspective;
        function distance(x, y) {
          const px =
            currentFrustum.x +
            ((x + 0.5) / width) * (currentFrustum.y - currentFrustum.x);
          const py =
            currentFrustum.z +
            ((y + 0.5) / height) * (currentFrustum.w - currentFrustum.z);
          return (
            forwardDistance(y) * (isPerspective ? Math.hypot(px, py, 1) : 1)
          );
        }
        depth = texture((x, y) => {
          const near = cameraFrustum.near;
          const far = cameraFrustum.far;
          const z = forwardDistance(y);
          return [
            logarithmicDepth
              ? Math.log2(z - near + 1) / Math.log2(far - near + 1)
              : (z - near) / (far - near),
            0,
            0,
            0,
          ];
        });
        cloudDistance = texture((x, y) => {
          const receiver = distance(x, y);
          const cloud = receiver + (x < width / 2 ? 5000 : -2000);
          return [cloud / 1000000, cloud / 1000000, receiver / 1000000, 1];
        });
        const defines = logarithmicDepth ? ["LOG_DEPTH_READ_ONLY"] : [];
        const producer = draw(producerProbe, defines);
        const resolve = draw(resolveProbe, defines);
        const composite = draw(aerialFragmentSource, defines);
        let maximumDepthError = 0;
        let maximumColorError = 0;
        for (let y = 1; y < height - 1; y++) {
          for (let x = 2; x < width - 2; x++) {
            const index = y * width + x;
            for (const sample of [producer[index], resolve[index]]) {
              maximumDepthError = Math.max(
                maximumDepthError,
                Math.abs(sample[0] * 1000000 - distance(x, y)),
              );
            }
            // Exclude the two-pixel derivative footprint at the deliberate
            // foreground discontinuity; all other rows must remain continuous.
            if (Math.abs(x + 0.5 - width / 2) < 2) {
              continue;
            }
            const expected = x < width / 2 ? [0.2, 0.3, 0.4] : [0.4, 0.35, 0.3];
            for (let channel = 0; channel < 3; channel++) {
              maximumColorError = Math.max(
                maximumColorError,
                Math.abs(composite[index][channel] - expected[channel]),
              );
            }
          }
        }
        // Half-float diagnostic output contributes at most half an ULP here.
        expect(maximumDepthError)
          .withContext(`log=${logarithmicDepth}`)
          .toBeLessThan(260);
        expect(maximumColorError)
          .withContext(`log=${logarithmicDepth}`)
          .toBeLessThan(0.002);
        if (logarithmicDepth) {
          const oldComposite = draw(oldAerial, defines);
          const missing = oldComposite.filter(
            (pixel, index) => index % width > width / 2 + 2 && pixel[0] < 0.3,
          );
          expect(missing.length).toBeGreaterThan(height);
        }
      }
    } finally {
      for (const value of textures) {
        value.destroy();
      }
      disconnectControlledCloudMode();
    }
  }, 120000);

  it("keeps short Globe aerial rays continuous across the horizon", async function () {
    await connectControlledCloudMode("globe", function () {
      effects.showClouds = false;
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const pixels = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittance;
        uniform sampler3D u_scattering;
        void main() {
          float mu = (gl_FragCoord.x - 128.0) * 0.00025;
          vec3 direction = vec3(-sqrt(1.0 - mu * mu), 0.0, mu);
          vec3 sun = normalize(vec3(-0.98876, -0.11645, 0.09376));
          vec3 transmittance;
          vec3 radiance = sceneGISGlobeSkyRadianceToPoint(
              u_transmittance, u_scattering, vec3(0.0, 0.0, 4.938666),
              direction, sun, 20.0, 0.0, transmittance);
          out_FragColor = vec4(radiance, transmittance.r);
        }`,
      ],
      {
        width: 256,
        defines: resources.aerialProgram.fragmentShaderSource.defines,
        uniformMap: {
          u_transmittance: () => resources.transmittanceTexture,
          u_scattering: () => resources.scatteringTexture,
        },
      },
    );
    // A 20 m ray at street height has a nonzero, smoothly varying optical source
    // on both sides of the horizon. Exposure must not reveal a boundary on a wall.
    let maximumStep = 0;
    let maximumHorizonStep = 0;
    for (let i = 0; i < pixels.length; i++) {
      expect(pixels[i][0] / skyToScene[0]).toBeGreaterThan(0.00005);
      expect(pixels[i][0] / skyToScene[0]).toBeLessThan(0.0005);
      expect(pixels[i][3]).toBeGreaterThan(0.999);
      expect(pixels[i][3]).toBeLessThanOrEqual(1.0);
      if (i > 0) {
        for (let channel = 0; channel < 3; channel++) {
          maximumStep = Math.max(
            maximumStep,
            Math.abs(pixels[i][channel] - pixels[i - 1][channel]) /
              skyToScene[channel],
          );
          if (i >= 112 && i <= 144) {
            maximumHorizonStep = Math.max(
              maximumHorizonStep,
              Math.abs(pixels[i][channel] - pixels[i - 1][channel]) /
                skyToScene[channel],
            );
          }
        }
      }
    }
    // Compare in the original spectral unit so the color conversion does not
    // relax the reproduced horizon edge's half-float LUT error budget.
    expect(maximumHorizonStep).toBeLessThan(0.00003);
    expect(maximumStep).toBeLessThan(0.0001);
  }, 120000);

  it("clips Globe height fog at ground before or at the fog start distance on the actual GPU", async function () {
    await connectControlledCloudMode("globe", function () {
      effects.showClouds = false;
      effects.showHeightFog = true;
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const pixels = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        heightFogSource,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittance;
        uniform sampler2D u_irradiance;
        void main() {
          int i = int(gl_FragCoord.x);
          vec3 origin = vec3(0.0, 0.0, 128.0);
          vec3 direction = vec3(0.0, 0.0, -1.0);
          float distance = 1.0e9;
          float startDistance = 250.0;
          if (i == 1) { distance = 5000.0; }
          if (i == 2) { distance = 50.0; }
          if (i == 3) { startDistance = 128.0; }
          if (i == 4) { startDistance = 64.0; }
          if (i == 5) { direction.z = 1.0; distance = 1000.0; }
          if (i == 6) { origin.z = 0.0; startDistance = 0.0; }
          float segmentStart;
          float segmentEnd;
          bool intersects = sceneGISHeightFogGlobeSegment(
              origin, direction, distance, startDistance,
              segmentStart, segmentEnd);
          vec3 color = sceneGISApplyExponentialHeightFog(
              u_transmittance, u_irradiance, vec3(0.25, 0.5, 0.75),
              origin, direction, vec3(0.0, 0.0, 1.0), distance, 0.0,
              0.001, 0.0, 0.0, startDistance, 1.0, 1.0, 0.0, 0.0, 8.0);
          out_FragColor = vec4(color, float(intersects));
        }`,
      ],
      {
        width: 7,
        defines:
          effects._pipeline.currentAerialProgram().fragmentShaderSource.defines,
        uniformMap: {
          u_transmittance: () => resources.transmittanceTexture,
          u_irradiance: () => resources.irradianceTexture,
        },
      },
    );
    // Clear depth, a deep receiver, a near receiver, equality, and a surface
    // origin all have no visible medium when ground is at or before fog start.
    for (const i of [0, 1, 2, 3, 6]) {
      expect(pixels[i]).withContext(`ray ${i}`).toEqual([0.25, 0.5, 0.75, 0.0]);
    }
    // A constant density gives an independent Beer-Lambert reference for the
    // remaining above-ground segment and an upward finite ray.
    for (const [i, distance] of [
      [4, 64.0],
      [5, 750.0],
    ]) {
      const transmittance = Math.exp(-0.001 * distance);
      expect(pixels[i])
        .withContext(`ray ${i}`)
        .toEqualEpsilon(
          [
            0.25 * transmittance,
            0.5 * transmittance,
            0.75 * transmittance,
            1.0,
          ],
          0.001,
        );
    }
  }, 120000);

  it("clips finite Globe aerial rays at the atmosphere boundaries", async function () {
    await connectControlledCloudMode("globe", function () {
      effects.showClouds = false;
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const resources = effects._pipeline._resources;
    const pixels = executeHalfFloatQuad(
      [
        brunetonDefinitionsSource,
        brunetonCommonSource,
        brunetonRuntimeSource,
        atmosphereSource,
        `precision highp float;
        precision highp sampler3D;
        uniform sampler2D u_transmittance;
        uniform sampler3D u_scattering;
        void main() {
          int i = int(gl_FragCoord.x);
          float height = 5.0;
          float distance = 0.0;
          vec3 direction = vec3(0.0, 0.0, 1.0);
          if (i == 1) { height = -10.0; distance = 5.0; }
          if (i == 2) { height = -10.0; distance = 20.0; }
          if (i == 3) { height = 0.0; distance = 10.0; }
          if (i == 4 || i == 5) {
            distance = i == 4 ? 20.0 : 5.0;
            direction.z = -1.0;
          }
          if (i >= 6 && i <= 8) {
            height = 70000.0;
            distance = i == 8 ? 20000.0 : 5000.0;
            direction.z = i == 6 ? 1.0 : -1.0;
          }
          if (i == 9) {
            height = 60000.0; distance = 10000.0; direction.z = -1.0;
          }
          if (i == 10) { distance = 20.0; direction = vec3(1.0, 0.0, 0.0); }
          vec3 transmittance;
          vec3 radiance = sceneGISGlobeSkyRadianceToPoint(
              u_transmittance, u_scattering, vec3(0.0, 0.0, height),
              direction, normalize(vec3(0.2, 0.0, 1.0)), distance,
              i == 10 ? distance : 0.0, transmittance);
          out_FragColor = vec4(radiance, transmittance.r);
        }`,
      ],
      {
        width: 11,
        defines:
          effects._pipeline.currentAerialProgram().fragmentShaderSource.defines,
        uniformMap: {
          u_transmittance: () => resources.transmittanceTexture,
          u_scattering: () => resources.scatteringTexture,
        },
      },
    );
    for (const pixel of pixels) {
      expect(pixel.every(Number.isFinite)).toBe(true);
    }
    for (const i of [0, 1, 6, 7]) {
      expect(pixels[i]).toEqual([0.0, 0.0, 0.0, 1.0]);
    }
    for (const [clipped, boundary] of [
      [2, 3],
      [4, 5],
      [8, 9],
    ]) {
      // Preserve the original spectral error budget across display-unit changes.
      for (let channel = 0; channel < 3; channel++) {
        expect(pixels[clipped][channel] / skyToScene[channel]).toEqualEpsilon(
          pixels[boundary][channel] / skyToScene[channel],
          0.00001,
        );
      }
      expect(pixels[clipped][3]).toEqualEpsilon(pixels[boundary][3], 0.00001);
      expect(Math.max(...pixels[boundary].slice(0, 3))).toBeGreaterThan(0.0);
    }
    expect(pixels[10].slice(0, 3)).toEqual([0.0, 0.0, 0.0]);
  }, 120000);

  it("keeps Globe aerial color continuous across an elevated opaque receiver", async function () {
    await connectControlledCloudMode("globe", function () {
      effects.showClouds = false;
    });
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.globe.show = false;
    scene.canvas.width = 256;
    scene.canvas.height = 256;
    scene.camera.frustum.aspectRatio = 1.0;
    scene.camera.frustum.near = 1.0;
    scene.camera.frustum.far = 1000000.0;
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(118.8406, 32.01, 600.0),
      orientation: {
        heading: 0.0,
        pitch: CesiumMath.toRadians(-5.0),
        roll: 0.0,
      },
    });
    const localFrame = Transforms.eastNorthUpToFixedFrame(
      Cartesian3.fromDegrees(118.8406, 32.01, 0.0),
    );
    scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(3000.0, 1000.0, 3000.0),
            vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
          }),
          modelMatrix: Matrix4.multiply(
            localFrame,
            Matrix4.fromTranslation(
              new Cartesian3(0.0, 20500.0, 1500.0),
              new Matrix4(),
            ),
            new Matrix4(),
          ),
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromBytes(80, 20, 20, 255),
            ),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          flat: true,
          translucent: false,
          closed: true,
        }),
        asynchronous: false,
      }),
    );
    effects.backgroundRadianceScale = 4.0;
    const time = JulianDate.fromIso8601("2026-06-21T02:30:00Z");
    effects.update(scene, time);
    scene.renderForSpecs(time);
    const identity = readFramePixels();
    const rows = [];
    for (let y = 1; y < 255; y++) {
      const offset = (y * 256 + 128) * 4;
      if (identity[offset] > 20) {
        rows.push(y);
      }
    }
    expect(rows.length).toBeGreaterThan(20);
    effects.showAerialPerspective = true;
    effects.update(scene, time);
    scene.renderForSpecs(time);
    const aerial = readFramePixels();
    let maximumStep = 0;
    for (let i = 2; i < rows.length - 2; i++) {
      const previous = (rows[i - 1] * 256 + 128) * 4;
      const current = (rows[i] * 256 + 128) * 4;
      for (let channel = 0; channel < 3; channel++) {
        maximumStep = Math.max(
          maximumStep,
          Math.abs(aerial[current + channel] - aerial[previous + channel]),
        );
      }
    }
    // A smooth face at nearly constant depth must not acquire a horizontal edge.
    expect(maximumStep).toBeLessThan(12);
    expect(maximumRgbDelta(aerial, identity)).toBeGreaterThan(12);
  });

  it("renders every far opaque Globe pixel through linear and log aerial variants", async function () {
    await connectControlledCloudMode("globe");
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    effects.showClouds = false;
    effects.showAtmosphere = false;
    effects.showAerialPerspective = false;
    effects.showHeightFog = false;
    effects.showBloom = false;
    effects.showLensFlare = false;
    effects.aerialRadianceScale = 10.0;
    scene.globe.show = false;
    scene.canvas.width = 64;
    scene.canvas.height = 64;
    let capturedDepthTexture;
    const executeHdr = effects._pipeline.executeHdr;
    effects._pipeline.executeHdr = function (
      context,
      colorTexture,
      depthTexture,
      idTexture,
    ) {
      capturedDepthTexture = depthTexture;
      return executeHdr.call(
        this,
        context,
        colorTexture,
        depthTexture,
        idTexture,
      );
    };

    const anchor = Cartesian3.fromDegrees(-75.0, 40.0, 0.0);
    const localFrame = Transforms.eastNorthUpToFixedFrame(anchor);
    const modelMatrix = Matrix4.multiply(
      localFrame,
      Matrix4.fromTranslation(
        new Cartesian3(0.0, 250000.0, 0.0),
        new Matrix4(),
      ),
      new Matrix4(),
    );
    scene.primitives.add(
      new Primitive({
        geometryInstances: new GeometryInstance({
          geometry: BoxGeometry.fromDimensions({
            dimensions: new Cartesian3(120000.0, 50000.0, 120000.0),
            vertexFormat: PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
          }),
          modelMatrix,
          attributes: {
            color: ColorGeometryInstanceAttribute.fromColor(
              Color.fromBytes(80, 96, 112, 255),
            ),
          },
        }),
        appearance: new PerInstanceColorAppearance({
          flat: true,
          translucent: false,
          closed: true,
        }),
        asynchronous: false,
      }),
    );

    const localDirection = Cartesian3.normalize(
      new Cartesian3(0.0, 0.9, -0.43),
      new Cartesian3(),
    );
    const localUp = Cartesian3.normalize(
      new Cartesian3(0.0, 0.43, 0.9),
      new Cartesian3(),
    );
    const direction = Cartesian3.normalize(
      Matrix4.multiplyByPointAsVector(
        localFrame,
        localDirection,
        new Cartesian3(),
      ),
      new Cartesian3(),
    );
    const up = Cartesian3.normalize(
      Matrix4.multiplyByPointAsVector(localFrame, localUp, new Cartesian3()),
      new Cartesian3(),
    );
    scene.camera.switchToPerspectiveFrustum();
    scene.camera.frustum.near = 1.0;
    scene.camera.frustum.far = 1000000.0;
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(-75.0, 40.0, 120000.0),
      orientation: { direction, up },
    });

    try {
      for (const logarithmicDepth of [false, true]) {
        scene.logarithmicDepthBuffer = logarithmicDepth;
        scene.render();
        const identity = readFramePixels();
        const depthEvidence = readResolvedDepthEvidence(
          capturedDepthTexture,
          scene.frameState.useLogDepth,
        );
        const geometryDepth = depthEvidence.filter((pixel) => pixel[3] > 0.5);
        expect(geometryDepth.length)
          .withContext(`globe logarithmicDepth=${logarithmicDepth} depth`)
          .toBeGreaterThan(16);
        for (const pixel of geometryDepth) {
          expect(Number.isFinite(pixel[2])).toBe(true);
          expect(pixel[2]).toBeGreaterThan(0.0);
        }
        effects.showAerialPerspective = true;
        scene.render();
        const aerial = readFramePixels();
        effects.showAerialPerspective = false;
        effects.showHeightFog = true;
        scene.render();
        const fogOnly = readFramePixels();
        const context = `globe logarithmicDepth=${logarithmicDepth}`;
        expect(maximumRgbDelta(aerial, identity))
          .withContext(`${context} aerial`)
          .toBeGreaterThan(0);
        expect(maximumRgbDelta(fogOnly, identity))
          .withContext(`${context} fog`)
          .toBeGreaterThan(0);
        expect(effects._pipeline._resources.aerialCommand.shaderProgram).toBe(
          scene.frameState.useLogDepth
            ? effects._pipeline._resources.aerialLogDepthProgram
            : effects._pipeline._resources.aerialProgram,
        );
        effects.showHeightFog = false;
      }

      const clearDepthTexture = new Texture({
        context: scene.context,
        width: capturedDepthTexture.width,
        height: capturedDepthTexture.height,
        pixelFormat: PixelFormat.DEPTH_COMPONENT,
        pixelDatatype: PixelDatatype.UNSIGNED_INT,
      });
      const clearDepthColorTexture = new Texture({
        context: scene.context,
        width: capturedDepthTexture.width,
        height: capturedDepthTexture.height,
      });
      const stableInputValues = new Uint8Array(
        capturedDepthTexture.width * capturedDepthTexture.height * 4,
      );
      for (let index = 0; index < stableInputValues.length; index += 4) {
        stableInputValues[index] = 96;
        stableInputValues[index + 1] = 112;
        stableInputValues[index + 2] = 128;
        stableInputValues[index + 3] = 255;
      }
      const stableInputTexture = new Texture({
        context: scene.context,
        width: capturedDepthTexture.width,
        height: capturedDepthTexture.height,
        pixelFormat: PixelFormat.RGBA,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        source: {
          width: capturedDepthTexture.width,
          height: capturedDepthTexture.height,
          arrayBufferView: stableInputValues,
        },
      });
      const clearDepthFramebuffer = new Framebuffer({
        context: scene.context,
        colorTextures: [clearDepthColorTexture],
        depthTexture: clearDepthTexture,
        destroyAttachments: false,
      });
      new ClearCommand({
        color: Color.BLACK,
        depth: 1.0,
        framebuffer: clearDepthFramebuffer,
      }).execute(scene.context);
      const staleSceneDepthTexture = capturedDepthTexture;
      const currentFrustums = scene._view.frustumCommandsList.slice();
      try {
        effects.showAerialPerspective = false;
        effects.showHeightFog = true;
        scene._view.frustumCommandsList.length = 0;
        const staleDepthOutput = effects._pipeline._executeHdr(
          scene,
          scene.context,
          stableInputTexture,
          staleSceneDepthTexture,
          scene.context.defaultTexture,
        );
        const staleDepthBits = readHalfTextureRawBits(staleDepthOutput);
        expect(effects._pipeline._uniformMap.u_hasCurrentGlobeDepth()).toBe(
          false,
        );
        const clearDepthOutput = effects._pipeline._executeHdr(
          scene,
          scene.context,
          stableInputTexture,
          clearDepthTexture,
          scene.context.defaultTexture,
        );
        const clearDepthBits = readHalfTextureRawBits(clearDepthOutput);
        const staleClearDifferenceCount = Array.from(staleDepthBits).reduce(
          (count, value, index) =>
            count + (value === clearDepthBits[index] ? 0 : 1),
          0,
        );
        expect(staleClearDifferenceCount).toBe(0);

        scene._view.frustumCommandsList.push(...currentFrustums);
        const currentDepthOutput = effects._pipeline._executeHdr(
          scene,
          scene.context,
          stableInputTexture,
          staleSceneDepthTexture,
          scene.context.defaultTexture,
        );
        expect(effects._pipeline._uniformMap.u_hasCurrentGlobeDepth()).toBe(
          true,
        );
        const currentDepthBits = readHalfTextureRawBits(currentDepthOutput);
        const currentStaleDifferenceCount = Array.from(staleDepthBits).reduce(
          (count, value, index) =>
            count + (value === currentDepthBits[index] ? 0 : 1),
          0,
        );
        expect(currentStaleDifferenceCount).toBeGreaterThan(0);
      } finally {
        scene._view.frustumCommandsList.length = 0;
        scene._view.frustumCommandsList.push(...currentFrustums);
        clearDepthFramebuffer.destroy();
        clearDepthColorTexture.destroy();
        clearDepthTexture.destroy();
        stableInputTexture.destroy();
      }
    } finally {
      effects._pipeline.executeHdr = executeHdr;
    }
  });

  it("fails closed once on a late planar authority conflict and retries explicitly", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const errors = [];
    effects.errorEvent.addEventListener(function (controller, error) {
      errors.push({ controller, error });
    });
    await publishPlanarResources();
    environment.enabled = false;

    effects.update(scene, scene.frameState.time);
    effects.update(scene, scene.frameState.time);
    expect(errors.length).toBe(1);
    expect(errors[0].controller).toBe(effects);
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();

    environment.enabled = true;
    environment.update(scene, scene.frameState.time);
    effects.enabled = false;
    effects.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBe(effects._pipeline);
    expect(effects.ready).toBe(true);
  });

  it("fails closed once when a Globe asset request fails", async function () {
    scene = createScene();
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const expectedError = new Error("injected LUT fetch failure");
    spyOn(Resource, "fetchArrayBuffer").and.returnValue(
      Promise.reject(expectedError),
    );
    const errors = [];
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
    });
    effects.errorEvent.addEventListener(function (controller, error) {
      errors.push({ controller, error });
    });
    effects.connectedCallback({});
    effects.firstUpdate(scene, scene.frameState.time);

    await pollToPromise(function () {
      return errors.length === 1;
    });
    effects.update(scene, scene.frameState.time);
    expect(errors.length).toBe(1);
    expect(errors[0].controller).toBe(effects);
    expect(errors[0].error).toBe(expectedError);
    expect(effects.ready).toBe(false);
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
  });

  it("isolates late Globe asset promises after disconnect", async function () {
    scene = createScene();
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const requests = Array.from({ length: 8 }, createDeferred);
    let requestIndex = 0;
    spyOn(Resource, "fetchArrayBuffer").and.callFake(function () {
      return requests[requestIndex++].promise;
    });
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
    });
    const element = {};
    effects.connectedCallback(element);
    effects.firstUpdate(scene, scene.frameState.time);
    const detachedPipeline = effects._pipeline;
    effects.disconnectedCallback(element);

    requests.forEach(function (request) {
      request.resolve(new ArrayBuffer(0));
    });
    await Promise.all(requests.map((request) => request.promise));
    await Promise.resolve();

    expect(detachedPipeline.isDestroyed()).toBe(true);
    expect(effects._pipeline).toBeUndefined();
    expect(effects.ready).toBe(false);
    expect(scene._sceneGISEnvironmentEffectsPipeline).toBeUndefined();
  });

  it("ignores late Globe resolve and reject without requesting after disable", async function () {
    const requests = connectGlobeWithDeferredAssets();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    effects.firstUpdate(scene, scene.frameState.time);
    effects.enabled = false;
    requestRender.calls.reset();

    requests[0].reject(new Error("late disabled rejection"));
    requests.slice(1).forEach(function (request) {
      request.resolve(new ArrayBuffer(0));
    });
    await Promise.allSettled(requests.map((request) => request.promise));
    await Promise.resolve();

    expect(requestRender).not.toHaveBeenCalled();
    expect(effects._pendingBuffers).toBeUndefined();
    expect(effects.ready).toBe(false);
  });

  it("drops late Globe buffers after a conflict latches the generation", async function () {
    const requests = connectGlobeWithDeferredAssets();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    const requestRender = spyOn(scene, "requestRender").and.callThrough();
    const errors = [];
    effects.errorEvent.addEventListener(function (controller, error) {
      errors.push({ controller, error });
    });
    effects.firstUpdate(scene, scene.frameState.time);
    scene.postProcessStages.bloom.enabled = true;
    effects.update(scene, scene.frameState.time);
    expect(errors.length).toBe(1);
    requestRender.calls.reset();

    requests.forEach(function (request) {
      request.resolve(new ArrayBuffer(1024));
    });
    await Promise.all(requests.map((request) => request.promise));
    await Promise.resolve();

    expect(effects._pendingBuffers).toBeUndefined();
    expect(requestRender).not.toHaveBeenCalled();
    expect(effects.ready).toBe(false);
    scene.postProcessStages.bloom.enabled = false;
  });

  it("preserves foreign A1 authority during disconnect", async function () {
    connectPlanar();
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    await publishPlanarResources();
    const resources = effects._pipeline._resources;
    const foreign = { destroy: jasmine.createSpy("destroyForeign") };
    scene._sceneGISEnvironmentEffectsPipeline = foreign;

    effects.disconnectedCallback(effects._element);

    expect(scene._sceneGISEnvironmentEffectsPipeline).toBe(foreign);
    expect(foreign.destroy).not.toHaveBeenCalled();
    expect(resources.vertexArray.isDestroyed()).toBe(true);
  });

  it("loads exact Globe assets and publishes the height/time/projection render matrix", async function () {
    scene = createScene({ orderIndependentTranslucency: false });
    scene.globe = new Globe(Ellipsoid.WGS84);
    hideNativeEnvironment(scene);
    scene.highDynamicRange = true;
    if (!SceneGISEnvironmentEffects.isSupported(scene)) {
      return;
    }
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(-75.0, 40.0, 2000.0),
      orientation: {
        direction: Cartesian3.negate(
          Cartesian3.normalize(
            Cartesian3.fromDegrees(-75.0, 40.0, 2000.0),
            new Cartesian3(),
          ),
          new Cartesian3(),
        ),
        up: Cartesian3.UNIT_Z,
      },
    });
    effects = new SceneGISEnvironmentEffects({
      mode: "globe",
      enabled: true,
    });
    effects.connectedCallback({});
    effects.firstUpdate(scene, scene.frameState.time);

    await pollToPromise(function () {
      effects.update(scene, scene.frameState.time);
      return effects.ready;
    });
    expect(effects._pipeline._resources.transmittanceTexture.sizeInBytes).toBe(
      131072,
    );
    expect(effects._pipeline._resources.scatteringTexture.sizeInBytes).toBe(
      8388608,
    );
    expect(effects._pipeline._resources.irradianceTexture.sizeInBytes).toBe(
      8192,
    );
    const times = [
      JulianDate.fromIso8601("2026-06-21T04:00:00Z"),
      JulianDate.fromIso8601("2026-06-21T16:00:00Z"),
    ];
    const backgroundExecute = spyOn(
      effects._pipeline._resources.backgroundCommand,
      "execute",
    ).and.callThrough();
    const aerialExecute = spyOn(
      effects._pipeline._resources.aerialCommand,
      "execute",
    ).and.callThrough();
    const matrixSunDirections = [];
    for (const altitude of [1.0, 30000.0, 10000000.0]) {
      const destination = Cartesian3.fromDegrees(-75.0, 40.0, altitude);
      scene.camera.setView({
        destination,
        orientation: {
          direction: Cartesian3.negate(
            Cartesian3.normalize(destination, new Cartesian3()),
            new Cartesian3(),
          ),
          up: Cartesian3.UNIT_Z,
        },
      });
      for (const time of times) {
        effects.update(scene, time);
        scene.renderForSpecs(time);
        expect(effects._pipeline._frame.altitude).toEqualEpsilon(
          altitude,
          1.0e-5,
        );
        expect(effects._pipeline._perspective).toBe(true);
        matrixSunDirections.push(
          Cartesian3.clone(effects._pipeline._sunDirection),
        );
      }
    }
    expect(backgroundExecute).toHaveBeenCalledTimes(6);
    expect(aerialExecute).toHaveBeenCalledTimes(6);
    expect(matrixSunDirections[0]).not.toEqual(matrixSunDirections[1]);
    scene.camera.switchToOrthographicFrustum();
    effects.update(scene, times[0]);
    scene.renderForSpecs(times[0]);
    expect(effects._pipeline._perspective).toBe(false);
    expect(backgroundExecute).toHaveBeenCalledTimes(7);
    expect(aerialExecute).toHaveBeenCalledTimes(7);
  });
});
