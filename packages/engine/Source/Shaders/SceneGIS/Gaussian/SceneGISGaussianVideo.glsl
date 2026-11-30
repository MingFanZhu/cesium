// Approximate receiver position: maximum Gaussian density along the display ray.
vec3 sceneGIS_gaussianVideoPosition()
{
    vec3 origin = u_gvPerspective ? vec3(0.0) : vec3(v_gvRay.xy, 0.0);
    vec3 ray = u_gvPerspective ? v_gvRay : vec3(0.0, 0.0, -1.0);
    float distanceAlongRay = dot(ray, v_gvPrecision * (v_gvCenter - origin)) /
        dot(ray, v_gvPrecision * ray);
    return origin + ray * distanceAlongRay;
}

#ifndef SCENEGIS_GAUSSIAN_VIDEO_DEPTH
vec3 sceneGIS_gaussianProjectVideo(vec3 color, vec3 position,
    sampler2D video, sampler2D depthTexture, mat4 viewToObserver, mat4 projection,
    vec4 range, vec4 media, vec4 distortion, vec4 tanHalf, bool ready)
{
    if (!ready) return color;
    vec3 observer = (viewToObserver * vec4(position, 1.0)).xyz;
    float depth = -observer.z;
    if (depth < range.x || depth > range.y || length(observer) > range.y) return color;
    vec4 clip = projection * vec4(observer, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return color;
    float stored = texture(depthTexture, uv).r;
    float blocker = exp2(stored * log2(range.y - range.x + 1.0)) + range.x - 1.0;
    if (depth > blocker + range.z) return color;
    if (distortion.x != 0.0 || distortion.y != 0.0) {
        vec2 normCam = (uv * 2.0 - 1.0) * tanHalf.xy;
        float r2 = dot(normCam, normCam);
        if (r2 > distortion.z) return color;
        float radial = 1.0 + distortion.x * r2 + distortion.y * r2 * r2;
        if (radial <= 0.0) return color;
        uv = ((normCam * radial) / tanHalf.zw) * 0.5 + 0.5;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return color;
    }
    vec2 scale = vec2(max(media.y / media.x, 1.0), max(media.x / media.y, 1.0));
    uv = (uv - 0.5) * scale + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return color;
    float alpha = media.z;
    if (range.w > 0.0) {
        vec2 edge = smoothstep(vec2(0.0), vec2(range.w), min(uv, 1.0 - uv));
        alpha *= edge.x * edge.y;
    }
    if (media.w > 0.5) uv.y = 1.0 - uv.y;
    return mix(color, texture(video, uv).rgb, alpha);
}
#endif
