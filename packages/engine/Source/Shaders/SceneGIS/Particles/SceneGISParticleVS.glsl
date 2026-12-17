#ifdef SCENEGIS_INDEXED_POSITION_POOL
uniform sampler2D u_sgOrder;
uniform float u_sgSeed;
#endif
in vec2 a_corner;
out vec2 v_uv;
out vec4 v_color;
void main() {
    int width = textureSize(u_sgPosition, 0).x;
    int index = gl_InstanceID;
    #ifdef SCENEGIS_INDEXED_POSITION_POOL
    index = int(texelFetch(u_sgOrder, ivec2(index % width, index / width), 0).r);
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
    #ifdef SCENEGIS_INDEXED_POSITION_POOL
    SceneGISParticle p;
    p.position = positionAge.xyz;
    p.age = positionAge.w;
    p.seed = float(index) + u_sgSeed;
    p.rotation = 0.0;
    #else
    SceneGISParticle p = sceneGISReadParticle(texel, positionAge);
    #endif
    styleParticle(p);
    v_color = p.color;
    #ifdef SCENEGIS_INDEXED_POSITION_POOL
    bool hidden = p.color.a <= 0.0;
    #else
    bool hidden = p.age < 0.0 || p.age >= p.life;
    #endif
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
