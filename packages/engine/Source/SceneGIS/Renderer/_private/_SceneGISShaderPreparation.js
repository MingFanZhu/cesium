/**
 * Prepares only programs that have not completed native linking.
 * @private
 */
const _SceneGISShaderPreparation = {
  supported(context) {
    return !!context._gl.getExtension("KHR_parallel_shader_compile");
  },

  advance(pending) {
    for (const program of pending) {
      if (program._prepare()) {
        pending.delete(program);
      }
    }
    return pending.size === 0;
  },

  prepareBatch(context, collectPrograms) {
    if (!this.supported(context)) {
      return;
    }
    const pending = collectPrograms();
    for (const program of pending) {
      if (program._program) {
        pending.delete(program);
      }
    }
    if (pending.size < 2 || this.advance(pending)) {
      return;
    }

    const gl = context._gl;
    const currentProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    try {
      for (const program of pending) {
        // Native synchronous initialization finishes the already submitted link.
        void program.allUniforms;
      }
    } finally {
      gl.useProgram(currentProgram);
    }
  },
};

export default _SceneGISShaderPreparation;
