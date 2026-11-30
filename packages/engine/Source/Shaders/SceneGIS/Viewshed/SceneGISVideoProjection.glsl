uniform sampler2D colorTexture;
uniform sampler2D u_video;
uniform bool u_videoReady;
uniform float u_videoAspect;
uniform float u_frustumAspect;
uniform vec3 u_distortion;
uniform vec2 u_captureTanHalf;
uniform vec2 u_nominalTanHalf;
uniform float u_opacity;
uniform float u_feather;
uniform bool u_flipY;
uniform bool u_gaussianOnly;
in vec2 v_textureCoordinates;

void main()
{
    vec4 color = texture(colorTexture, v_textureCoordinates);
    out_FragColor = color;
    if (u_gaussianOnly) return;
    vec2 uv;
    bool visible;
    if (!u_videoReady || !sceneGIS_observerVisibility(v_textureCoordinates, uv, visible) || !visible) {
        return;
    }
    // Apply Brown-Conrady radial distortion from ideal pinhole ray coordinates to media UV.
    if (u_distortion.x != 0.0 || u_distortion.y != 0.0) {
        vec2 normCam = (uv * 2.0 - 1.0) * u_captureTanHalf;
        float r2 = dot(normCam, normCam);
        if (r2 > u_distortion.z) {
            return;
        }
        float radial = 1.0 + u_distortion.x * r2 + u_distortion.y * r2 * r2;
        if (radial <= 0.0) {
            return;
        }
        uv = ((normCam * radial) / u_nominalTanHalf) * 0.5 + 0.5;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
            return;
        }
    }
    // Contain the media in the projector rectangle; letterboxing leaves the scene intact.
    vec2 scale = vec2(max(u_frustumAspect / u_videoAspect, 1.0),
                      max(u_videoAspect / u_frustumAspect, 1.0));
    uv = (uv - 0.5) * scale + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
        return;
    }
    float alpha = u_opacity;
    if (u_feather > 0.0) {
        vec2 edge = smoothstep(vec2(0.0), vec2(u_feather), min(uv, 1.0 - uv));
        alpha *= edge.x * edge.y;
    }
    if (u_flipY) {
        uv.y = 1.0 - uv.y;
    }
    // The native display stage has already converted the scene to display RGB.
    vec3 video = texture(u_video, uv).rgb;
    out_FragColor = vec4(mix(color.rgb, video, alpha), color.a);
}
