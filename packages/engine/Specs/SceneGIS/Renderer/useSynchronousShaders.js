// Exercise exact frame-by-frame simulation on the synchronous WebGL path.
export default function useSynchronousShaders(context) {
  const gl = context._gl;
  const getExtension = gl.getExtension.bind(gl);
  spyOn(gl, "getExtension").and.callFake((name) =>
    name === "KHR_parallel_shader_compile" ? null : getExtension(name),
  );
}
