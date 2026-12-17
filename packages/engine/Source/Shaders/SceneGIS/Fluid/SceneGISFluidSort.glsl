uniform bool u_buildKeys;
uniform ivec2 u_sort;
uniform int u_sortStart;

vec2 fluidParticleKey(int id) {
    vec4 p = fluidRead(u_position, id);
    int key = p.w > 0.0 ? fluidKey(fluidCell(p.xyz)) : int(u_cells.x * u_cells.y * u_cells.z);
    return vec2(float(key), float(id));
}

bool fluidLess(vec2 a, vec2 b) {
    return a.x < b.x || (a.x == b.x && a.y < b.y);
}

vec4 fluidOrderPair(vec2 a, vec2 b, bool ascending) {
    return fluidLess(a, b) == ascending ? vec4(a, b) : vec4(b, a);
}

void main() {
    // Each pixel owns two adjacent lanes. The stride-one compare is local.
    int pairIndex = int(gl_FragCoord.y) * textureSize(u_sorted, 0).x + int(gl_FragCoord.x);
    int lane = pairIndex * 2;
    if (u_buildKeys) {
        int id = u_sortStart + lane;
        out_FragColor = fluidOrderPair(fluidParticleKey(id), fluidParticleKey(id + 1), (lane & 2) == 0);
        return;
    }
    vec4 a = fluidRead(u_sorted, pairIndex);
    vec4 b = fluidRead(u_sorted, pairIndex ^ (u_sort.x / 2));
    bool ascending = (lane & u_sort.y) == 0;
    bool low = ascending == ((lane & u_sort.x) == 0);
    vec2 even = fluidLess(a.xy, b.xy) == low ? a.xy : b.xy;
    vec2 odd = fluidLess(a.zw, b.zw) == low ? a.zw : b.zw;
    out_FragColor = u_sort.x == 2 ? fluidOrderPair(even, odd, ascending) : vec4(even, odd);
}
