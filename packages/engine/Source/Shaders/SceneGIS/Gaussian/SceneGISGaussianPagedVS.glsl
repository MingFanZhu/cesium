uniform vec3 u_originLocal;
uniform mat3 u_localToEye;
uniform vec3 u_originEye;
uniform vec4 u_color;
#if !defined(SCENEGIS_GAUSSIAN_CLIPPING) && !defined(SCENEGIS_GAUSSIAN_FLATTEN) && !defined(SCENEGIS_GAUSSIAN_VIDEO)
in float cornerId;
in float recordSlot;
#endif
uniform highp usampler2D u_records;
#ifdef SCENEGIS_PAGED_SH_DEGREE
uniform highp usampler2D u_pagedSh;
uniform int u_pagedShSlotsPerRow;

vec3 pagedDirectionalColor(vec3 color, vec3 direction) {
    int slot = int(recordSlot);
#if SCENEGIS_PAGED_SH_DEGREE == 1
    const int stride = 1;
#elif SCENEGIS_PAGED_SH_DEGREE == 2
    const int stride = 3;
#else
    const int stride = 4;
#endif
    ivec2 coord = ivec2(stride * (slot % u_pagedShSlotsPerRow),
        slot / u_pagedShSlotsPerRow);
    uvec4 first = texelFetch(u_pagedSh, coord, 0);
    uvec4 sh0 = uvec4(first.yzw, 0u);
    uvec4 sh1 = uvec4(0u), sh2 = uvec4(0u), sh3 = uvec4(0u);
#if SCENEGIS_PAGED_SH_DEGREE >= 2
    uvec4 second = texelFetch(u_pagedSh, coord + ivec2(1, 0), 0);
    uvec4 third = texelFetch(u_pagedSh, coord + ivec2(2, 0), 0);
    sh0.w = second.x;
    sh1 = uvec4(second.yzw, third.x);
#endif
#if SCENEGIS_PAGED_SH_DEGREE == 3
    uvec4 fourth = texelFetch(u_pagedSh, coord + ivec2(3, 0), 0);
    sh2 = uvec4(third.yzw, fourth.x);
    sh3 = uvec4(fourth.yzw, 0u);
#endif
    return color + decodeExtRgb(first.x) +
        evaluateSh(sh0, sh1, sh2, sh3, SCENEGIS_PAGED_SH_DEGREE, direction);
}
#endif
out vec2 kernel;
out vec4 tint;
vec3 turn(vec4 q, vec3 v) {
    return v + 2.0 * cross(q.xyz, cross(q.xyz,v) + q.w*v);
}
void main() {
    int addr=int(recordSlot)*2;
    ivec2 pos=ivec2(addr&2047,addr>>11);
    uvec4 first=texelFetch(u_records,pos,0), second=texelFetch(u_records,pos+ivec2(1,0),0);
    vec3 center=uintBitsToFloat(first.xyz);
    vec2 rotationBits=vec2(first.w&65535u, first.w>>16u);
    vec3 scaleBits=vec3(second.x&65535u,second.x>>16u,second.y&65535u);
    float opacityByte=float((second.y>>16u)&255u);
    vec3 rgb=vec3(second.z&255u,(second.z>>8u)&255u,(second.z>>16u)&255u);
    uint packedQ = uint(rotationBits.x) | (uint(rotationBits.y)<<16u);
    int omitted = int(packedQ >> 30u);
    vec3 stored = (vec3(float(packedQ&1023u), float((packedQ>>10u)&1023u), float((packedQ>>20u)&1023u))/1023.0-.5)*sqrt(2.0);
    float largest = sqrt(max(0.0,1.0-dot(stored,stored)));
    vec4 q;
    for (int i=0;i<4;i++) {
        if (i==omitted) q[i]=largest;
        else q[i]=stored[i-int(i>omitted)];
    }
    vec3 scale = exp(vec3(unpackHalf2x16(uint(scaleBits.x)).x,unpackHalf2x16(uint(scaleBits.y)).x,unpackHalf2x16(uint(scaleBits.z)).x));
    tint = vec4(rgb,opacityByte)/255.0 * u_color;
#ifdef SCENEGIS_GAUSSIAN_FLATTEN
    vec3 local = (u_gaussianSourceToFlatten * vec4(center, 1.0)).xyz;
    bool flattened = sgFlattenContains(local.xy) != u_sgFlattenInverse;
    vec3 normal = vec3(u_gaussianSourceToFlatten[0][2],
        u_gaussianSourceToFlatten[1][2], u_gaussianSourceToFlatten[2][2]);
    if (flattened) {
        center += normal * (u_sgFlattenHeight - local.z);
    }
#endif
    vec3 eye = u_localToEye * (center - u_originLocal) + u_originEye;
    vec4 clip = czm_projection * vec4(eye,1.0);
    gl_Position = vec4(0.,0.,2.,1.);
    if (clip.w<=0.0 || abs(clip.z)>=clip.w || any(greaterThan(abs(clip.xy),vec2(1.2*clip.w)))) return;
    mat3 worldAxes = mat3(turn(q,vec3(scale.x,0,0)),turn(q,vec3(0,scale.y,0)),turn(q,vec3(0,0,scale.z)));
#ifdef SCENEGIS_GAUSSIAN_FLATTEN
    if (flattened) {
        worldAxes -= outerProduct(normal, transpose(worldAxes) * normal);
    }
#endif
    mat3 eyeAxes = u_localToEye * worldAxes;
    vec2 focal = .5*czm_viewport.zw*vec2(czm_projection[0][0],czm_projection[1][1]);
    vec3 ux = (vec3(1.,0.,-eye.x/eye.z)*eyeAxes)*focal.x/eye.z;
    vec3 uy = (vec3(0.,1.,-eye.y/eye.z)*eyeAxes)*focal.y/eye.z;
    float a=dot(ux,ux)+.6, b=dot(ux,uy), d=dot(uy,uy)+.6;
    float det=a*d-b*b;
    tint.a*=sqrt(clamp(((a-.3)*(d-.3)-b*b)/max(det,1e-6),0.,1.));
    if(tint.a<1./255.) return;
#ifdef SCENEGIS_PAGED_SH_DEGREE
    tint.rgb = pagedDirectionalColor(rgb / 255.0, normalize(center - u_originLocal)) * u_color.rgb;
#endif
    float mid=.5*(a+d), delta=sqrt(max(0.,mid*mid-det));
    vec2 axis=abs(b)>.001?normalize(vec2(b,mid+delta-a)):(a>=d?vec2(1,0):vec2(0,1));
    int id=int(cornerId);
    kernel=2.*(vec2((id<<1)&2,id&2)-1.);
    vec2 pixels=mat2(axis,vec2(axis.y,-axis.x))*(kernel*min(vec2(512.),sqrt(max(vec2(0.),vec2(mid+delta,mid-delta)))));
    gl_Position=vec4(clip.xy+2.*pixels/czm_viewport.zw*clip.w,clip.zw);
#if defined(SCENEGIS_GAUSSIAN_CLIPPING) || defined(SCENEGIS_GAUSSIAN_VIDEO)
    // Keep the precision matrix well-conditioned without changing the footprint.
    mat3 covariance = eyeAxes * transpose(eyeAxes);
    float variance = max(covariance[0][0], max(covariance[1][1], covariance[2][2]));
    v_sectionPrecision = inverse(covariance / variance + mat3(1.0e-6));
    v_sectionCenter = eye;
    vec4 ray = czm_inverseProjection * vec4(gl_Position.xyz / gl_Position.w, 1.0);
    v_sectionRay = ray.xyz / ray.w;
#endif
}
