uniform sampler2D u_seeds;
uniform float u_lineStep;

// Use the same local FP32 midpoint integration for direct drawing and cache fill.
vec4 windTrace(int seed, int steps) {
    vec3 p = texelFetch(u_seeds, ivec2(seed, 0), 0).xyz;
    bool valid = !sceneGISWindSolid(p);
    for (int i = 0; i < steps && valid; ++i) {
        vec3 velocity = sceneGISWindSample(p).xyz;
        float speed = length(velocity);
        if (speed < 1e-8) { valid = false; break; }
        vec3 midpoint = p + 0.5 * u_lineStep * velocity / speed;
        vec3 middleVelocity = sceneGISWindSample(midpoint).xyz;
        float middleSpeed = length(middleVelocity);
        if (middleSpeed < 1e-8) { valid = false; break; }
        p += u_lineStep * middleVelocity / middleSpeed;
        valid = !sceneGISWindSolid(p);
    }
    return vec4(p, valid ? 1.0 : 0.0);
}

#ifdef WIND_STORE
void main() {
    ivec2 cell = ivec2(gl_FragCoord.xy);
    out_FragColor = windTrace(cell.x, cell.y);
}
#endif
