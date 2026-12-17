#ifdef SCENEGIS_BUILTIN_PARTICLE_STYLE
uniform bool u_sgIndexed;
uniform float u_sgSeed;
#endif
in vec2 a_corner;
out vec2 v_uv;
out vec4 v_color;
void main() {
    int width = textureSize(u_sgPosition, 0).x;
    int index = gl_InstanceID;
    #ifdef SCENEGIS_BUILTIN_PARTICLE_STYLE
    if (u_sgIndexed) {
        index = int(texelFetch(u_sgStyle, ivec2(index % width, index / width), 0).r);
    }
    #endif
    ivec2 texel = ivec2(index % width, index / width);
    vec4 positionAge = texelFetch(u_sgPosition, texel, 0);
    vec2 corner = a_corner * 0.5;
    v_uv = corner + 0.5;
    if (positionAge.w < 0.0) {
        v_color = vec4(0.0);
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    SceneGISParticle p;
    bool hidden;
    #ifdef SCENEGIS_BUILTIN_PARTICLE_STYLE
    if (u_sgIndexed) {
        p.position = positionAge.xyz;
        p.age = positionAge.w;
        p.seed = float(index) + u_sgSeed;
        p.rotation = 0.0;
        styleParticle(p);
        hidden = p.color.a <= 0.0;
    } else
    #endif
    {
        p = sceneGISReadParticle(texel, positionAge);
        #ifndef SCENEGIS_BUILTIN_PARTICLE_STYLE
        styleParticle(p);
        #endif
        hidden = p.age < 0.0 || p.age >= p.life;
    }
    v_color = p.color;
    if (hidden) {
        v_color = vec4(0.0);
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    float c = cos(p.rotation), s = sin(p.rotation);
    vec2 offset = mat2(c, s, -s, c) * (corner * p.size);
    vec4 eye = czm_modelView * vec4(p.position, 1.0);
    eye.xy += offset;
    gl_Position = czm_projection * eye;
}
