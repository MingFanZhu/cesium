uniform float u_sgSeed;
uniform bool u_sgReset;
uniform float u_sgDeltaTime;

// Stable slot IDs make velocity, drift and appearance reproducible without
// storing the programmable particle system's additional three attachments.
void main() {
    ivec2 texel = ivec2(gl_FragCoord.xy);
    float seed = u_sgSeed + float(texel.y * textureSize(u_sgPosition, 0).x + texel.x);
    vec4 previous = texelFetch(u_sgPosition, texel, 0);
    if (u_sgReset) {
        previous.xyz = (vec3(sceneGISParticleRandom(seed, 0.0),
            sceneGISParticleRandom(seed, 1.0), sceneGISParticleRandom(seed, 2.0)) * 2.0 - 1.0) * u_radius;
        previous.w = 0.0;
    }
    float age = previous.w + u_sgDeltaTime;
    vec3 position = (u_updateTransform * vec4(previous.xyz, 1.0)).xyz;
    position += weatherVelocity(seed) * u_sgDeltaTime;
    position.xy += weatherDrift(age, seed) - weatherDrift(age - u_sgDeltaTime, seed);
    out_FragColor = vec4(weatherWrap(position), age);
}
