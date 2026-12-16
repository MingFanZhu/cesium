const textureUnitLimit =
  /^(FRAGMENT|VERTEX) shader texture image units count exceeds (MAX_TEXTURE_IMAGE_UNITS|MAX_VERTEX_TEXTURE_IMAGE_UNITS)\(([0-9]+)\)$/;

/**
 * Adds context to a confirmed driver texture unit link error.
 * @private
 */
function _SceneGISShaderTextureUnitError(log, id) {
  const match = typeof log === "string" && textureUnitLimit.exec(log.trim());
  if (!match) {
    return "";
  }
  const [, stage, limitName, limit] = match;
  const expectedLimit =
    stage === "FRAGMENT"
      ? "MAX_TEXTURE_IMAGE_UNITS"
      : "MAX_VERTEX_TEXTURE_IMAGE_UNITS";
  if (limitName !== expectedLimit) {
    return "";
  }
  return `\nSceneGIS: Insufficient texture units in the ${stage.toLowerCase()} shader (${limitName} = ${limit}) for ShaderProgram.id ${id}. Reduce active sampler inputs or split the draw.`;
}

export default _SceneGISShaderTextureUnitError;
