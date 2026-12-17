uniform sampler2D u_f0;
uniform sampler2D u_f1;
uniform sampler2D u_f2;
uniform sampler2D u_f3;
uniform sampler2D u_f4;
uniform sampler2D u_solid;
uniform vec3 u_dimensions;
uniform float u_columns;
uniform vec3 u_initial;
uniform float u_tau;
uniform float u_cs;
uniform float u_velocityScale;
uniform sampler2D u_velocity;
uniform vec3 u_wind;
uniform vec3 u_acceleration;
uniform vec3 u_boundaryMin;
uniform vec3 u_boundaryMax;

ivec2 windPixel(ivec3 p) {
    int columns = int(u_columns);
    return ivec2(p.x + (p.z % columns) * int(u_dimensions.x),
                 p.y + (p.z / columns) * int(u_dimensions.y));
}
ivec3 windCell() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec3 n = ivec3(u_dimensions);
    return ivec3(p.x % n.x, p.y % n.y, p.x / n.x + (p.y / n.y) * int(u_columns));
}
float windRead(int i, ivec3 p) {
    ivec2 uv = windPixel(p);
    vec4 v;
    if (i < 4) v = texelFetch(u_f0, uv, 0);
    else if (i < 8) v = texelFetch(u_f1, uv, 0);
    else if (i < 12) v = texelFetch(u_f2, uv, 0);
    else if (i < 16) v = texelFetch(u_f3, uv, 0);
    else v = texelFetch(u_f4, uv, 0);
    return v[i % 4];
}
bool windSolid(ivec3 p) { return texelFetch(u_solid, windPixel(p), 0).r > 0.5; }

#ifndef WIND_MACRO
float windEquilibrium(int i, float rho, vec3 velocity) {
    float cu = dot(vec3(WIND_C[i]), velocity);
    return WIND_W[i] * (rho - 1.0 + rho * (3.0 * cu + 4.5 * cu * cu - 1.5 * dot(velocity, velocity)));
}

float windForce(int i, float rho, vec3 velocity) {
    vec3 c = vec3(WIND_C[i]);
    return WIND_W[i] * rho * dot(3.0*(c-velocity)+9.0*dot(c,velocity)*c, u_acceleration);
}

// D3Q19 flattened with x as the fastest axis. Corners cannot be reached
// by reflecting a lattice velocity, which has at most two nonzero axes.
const int WIND_DIRECTION[27] = int[27](
    -1, 18, -1, 14, 6, 13, -1, 17, -1,
    10,  4,  9,  2, 0,  1,  8,  3,  7,
    -1, 16, -1, 12, 5, 11, -1, 15, -1);

ivec3 windSelect(ivec3 a, ivec3 b, bvec3 mask) {
    return ivec3(mask.x ? b.x : a.x, mask.y ? b.y : a.y, mask.z ? b.z : a.z);
}

float windPull(int i, ivec3 p, ivec3 inward, ivec3 mode) {
    ivec3 c = WIND_C[i];
    ivec3 q = p - c;
    int source = i;
    bvec3 crossing = equal(c, inward);
    if (any(crossing)) {
        ivec3 boundary = windSelect(ivec3(-1), mode, crossing);
        if (any(equal(boundary, ivec3(1)))) return windRead(WIND_OPP[i], p);
        q += windSelect(ivec3(0), c * ivec3(u_dimensions), equal(boundary, ivec3(0)));
        bvec3 slip = equal(boundary, ivec3(2));
        if (any(slip)) {
            q += windSelect(ivec3(0), c, slip);
            ivec3 r = windSelect(c, -c, slip);
            source = WIND_DIRECTION[13 + r.x + 3 * r.y + 9 * r.z];
        }
    }
    if (windSolid(q)) return windRead(WIND_OPP[i], p);
    return windRead(source, q);
}

// Each open axis contributes its own one-sided flux, in x/y/z order.
float windOutlet(int i, ivec3 p, ivec3 offset) {
    float previous = windRead(i, p);
    float value = previous;
    for (int a = 0; a < 3; ++a) {
        if (offset[a] != 0) {
            ivec3 q = p;
            q[a] += offset[a];
            value += abs(u_wind[a]) * (windRead(i, q) - previous);
        }
    }
    return value;
}
#endif
