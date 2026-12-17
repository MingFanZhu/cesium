in float a_step;
uniform bool u_cached;
uniform sampler2D u_endpoints;
out vec4 v_windColor;

void main() {
    ivec2 cell = ivec2(gl_InstanceID, int(a_step));
    vec4 point = u_cached ? texelFetch(u_endpoints, cell, 0) : windTrace(cell.x, cell.y);
    vec4 field = sceneGISWindSample(point.xyz);
    v_windColor = vec4(windDisplayColor(field), 0.72 * point.w);
    gl_Position = czm_modelViewProjection * vec4(point.xyz, 1.0);
    czm_vertexLogDepth();
}
