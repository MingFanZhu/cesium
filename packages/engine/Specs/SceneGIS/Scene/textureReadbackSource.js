export default function textureReadbackSource(texture, pixel, uniforms = "") {
  const layer = texture._sceneGISArrayLayer;
  const layered = layer !== undefined;
  const coordinate = layered
    ? `ivec3(ivec2(${pixel}), ${layer})`
    : `ivec2(${pixel})`;
  return `uniform highp ${layered ? "sampler2DArray" : "sampler2D"} u_texture;
    ${uniforms}
    void main() { out_FragColor = texelFetch(u_texture, ${coordinate}, 0); }`;
}
