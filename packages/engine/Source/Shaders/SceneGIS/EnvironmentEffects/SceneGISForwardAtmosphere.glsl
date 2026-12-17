vec3 sceneGISForwardAtmosphere(vec4 color)
{
    vec2 v_textureCoordinates = (gl_FragCoord.xy - czm_viewport.xy) / czm_viewport.zw;
    vec2 slopes = mix(u_frustum.xz, u_frustum.yw, v_textureCoordinates);
    float depth = u_perspective ? 1.0 / gl_FragCoord.w :
        -czm_windowToEyeCoordinates(gl_FragCoord).z;
    vec3 eye = vec3(slopes * (u_perspective ? depth : 1.0), -depth);
    float distanceToPoint = u_perspective ? length(eye) : max(depth, 0.0);
    #ifdef SCENEGIS_GLOBE
    vec3 eyeOffset = u_cameraRight * slopes.x + u_cameraUp * slopes.y;
    vec3 worldDirection = u_perspective
        ? normalize(u_cameraDirection + eyeOffset)
        : normalize(u_cameraDirection);
    #else
    vec3 eyeOffset = u_cameraRight * eye.x + u_cameraUp * eye.y;
    vec3 worldDirection = u_perspective
        ? normalize(eyeOffset - u_cameraDirection * eye.z)
        : normalize(u_cameraDirection);
    #endif
    vec3 worldOriginOffset = u_perspective ? vec3(0.0) : eyeOffset;
    vec3 rayOrigin;
    vec3 viewDirection;
    vec3 sunDirection;
    float shadowLength;
    sceneGISMediumRay(v_textureCoordinates, worldOriginOffset, worldDirection,
        rayOrigin, viewDirection, sunDirection, shadowLength);
    vec3 transmission;
    vec3 scatter = sceneGISTransportMedium(
        v_textureCoordinates, vec3(0.0), false, distanceToPoint,
        rayOrigin, viewDirection, sunDirection, shadowLength, transmission);
    vec3 result = color.rgb * transmission;
    #ifndef SCENEGIS_TRANSPORT_ADDITIVE
        #ifdef SCENEGIS_TRANSPORT_PREMULTIPLIED
        result += scatter * color.a;
        #else
        result += scatter;
        #endif
    #endif
    return result;
}
