/**
 * Counts clears and copies for the current main lighting snapshot. Other
 * rendering targets may be allocated or written in the same frame.
 */
export default function observeLightingSnapshot(scene, main) {
  const gl = scene.context._gl;
  const counts = { clears: 0, copies: 0 };
  const clear = gl.clear;
  const blit = gl.blitFramebuffer;
  spyOn(gl, "clear").and.callFake(function (mask) {
    const destination = main()?.snapshot?.framebuffer;
    if (
      destination &&
      mask === gl.COLOR_BUFFER_BIT &&
      gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === destination._framebuffer
    ) {
      ++counts.clears;
    }
    return clear.call(this, mask);
  });
  spyOn(gl, "blitFramebuffer").and.callFake(function (...args) {
    const mrt = main();
    const destination = mrt?.snapshot?.framebuffer;
    if (
      destination &&
      args[8] === gl.COLOR_BUFFER_BIT &&
      gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) ===
        mrt.framebuffer._framebuffer &&
      gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) ===
        destination._framebuffer &&
      gl.getParameter(gl.READ_BUFFER) === gl.COLOR_ATTACHMENT0
    ) {
      ++counts.copies;
    }
    return blit.apply(this, args);
  });
  return counts;
}
