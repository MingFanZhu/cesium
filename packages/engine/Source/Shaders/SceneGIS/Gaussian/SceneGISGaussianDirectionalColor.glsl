vec3 decodeExtRgb(uint encoded) {
    float divisor = exp2(float(int((encoded >> 27u) & 0x1fu) - 15)) / 255.0;
    vec3 value = vec3(
        float(encoded & 0xffu),
        float((encoded >> 8u) & 0xffu),
        float((encoded >> 16u) & 0xffu)
    ) * divisor;
    return vec3(
        (encoded & 0x1000000u) != 0u ? -value.x : value.x,
        (encoded & 0x2000000u) != 0u ? -value.y : value.y,
        (encoded & 0x4000000u) != 0u ? -value.z : value.z
    );
}

vec3 evaluateSh(uvec4 sh0, uvec4 sh1, uvec4 sh2, uvec4 sh3, int degree, vec3 direction) {
    vec3 result = decodeExtRgb(sh0.x) * (-0.4886025 * direction.y)
        + decodeExtRgb(sh0.y) * (0.4886025 * direction.z)
        + decodeExtRgb(sh0.z) * (-0.4886025 * direction.x);
    if (degree >= 2) {
        result += decodeExtRgb(sh0.w) * (1.0925484 * direction.x * direction.y)
            + decodeExtRgb(sh1.x) * (-1.0925484 * direction.y * direction.z)
            + decodeExtRgb(sh1.y) * (0.3153915 * (2.0 * direction.z * direction.z - direction.x * direction.x - direction.y * direction.y))
            + decodeExtRgb(sh1.z) * (-1.0925484 * direction.x * direction.z)
            + decodeExtRgb(sh1.w) * (0.5462742 * (direction.x * direction.x - direction.y * direction.y));
    }
    if (degree >= 3) {
        float xx = direction.x * direction.x;
        float yy = direction.y * direction.y;
        float zz = direction.z * direction.z;
        float xy = direction.x * direction.y;
        result += decodeExtRgb(sh2.x) * (-0.5900436 * direction.y * (3.0 * xx - yy))
            + decodeExtRgb(sh2.y) * (2.8906114 * xy * direction.z)
            + decodeExtRgb(sh2.z) * (-0.4570458 * direction.y * (4.0 * zz - xx - yy))
            + decodeExtRgb(sh2.w) * (0.3731763 * direction.z * (2.0 * zz - 3.0 * xx - 3.0 * yy))
            + decodeExtRgb(sh3.x) * (-0.4570458 * direction.x * (4.0 * zz - xx - yy))
            + decodeExtRgb(sh3.y) * (1.4453057 * direction.z * (xx - yy))
            + decodeExtRgb(sh3.z) * (-0.5900436 * direction.x * (xx - 3.0 * yy));
    }
    return result;
}
