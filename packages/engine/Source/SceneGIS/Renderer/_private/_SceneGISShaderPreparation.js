import RuntimeError from "../../../Core/RuntimeError.js";

function requestRender() {
  return true;
}

function requestNextFrame(frameState) {
  const callbacks = frameState.afterRender;
  if (callbacks[callbacks.length - 1] !== requestRender) {
    callbacks.push(requestRender);
  }
}

// Some drivers specialize the program for the framebuffer on its first draw.
// Link concurrently but admit a new program only after the last first draw
// has passed the GPU fence. Warm commands never wait on this fence.
function createFirstDrawGate(context) {
  const gl = context._gl;
  const parallel = _SceneGISShaderPreparation.supported(context);
  const submitted = new WeakSet();
  let frame;
  let fence;

  function finish() {
    if (!frame) {
      return false;
    }
    if (!fence) {
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) {
        frame = undefined;
        throw new RuntimeError("Could not create a first-draw fence.");
      }
    } else {
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status !== gl.TIMEOUT_EXPIRED) {
        gl.deleteSync(fence);
        fence = frame = undefined;
        if (status === gl.WAIT_FAILED) {
          throw new RuntimeError("Could not query the first-draw fence.");
        }
        return false;
      }
    }
    frame.afterRender.push(finish);
    return true;
  }

  return {
    ready(frameState, program) {
      if (!parallel || submitted.has(program)) {
        return true;
      }
      if (!_SceneGISShaderPreparation.programReady(frameState, program)) {
        return false;
      }
      if (frame) {
        requestNextFrame(frameState);
        return false;
      }
      frame = frameState;
      frame.afterRender.push(finish);
      submitted.add(program);
      return true;
    },
    destroy() {
      if (fence) {
        gl.deleteSync(fence);
      }
      fence = frame = undefined;
    },
  };
}

/**
 * Prepares only programs that have not completed native linking.
 * @private
 */
const _SceneGISShaderPreparation = {
  createFirstDrawGate,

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

  programReady(frameState, program) {
    if (program._program || program._prepare()) {
      return true;
    }
    requestNextFrame(frameState);
    return false;
  },

  readyForFrame(frameState, pending) {
    if (this.advance(pending)) {
      return true;
    }
    requestNextFrame(frameState);
    return false;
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
