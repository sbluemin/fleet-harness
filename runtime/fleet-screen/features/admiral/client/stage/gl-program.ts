/**
 * 무대 셰이더를 창을 멈추지 않고 준비한다.
 *
 * `LINK_STATUS`를 곧바로 물으면 드라이버가 끝낼 때까지 창이 멈춘다(Windows에서 군항 여섯 개에 약 3초).
 * `KHR_parallel_shader_compile`이 있으면 다 됐는지만 프레임마다 묻고, 없으면 예전처럼 기다린다.
 */
const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });

/** `alive`가 거짓이 되거나 컨텍스트를 잃으면 null. 셰이더가 틀렸으면 던진다. */
export async function linkStageProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
  alive: () => boolean,
): Promise<WebGLProgram | null> {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const program = gl.createProgram();
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const drop = () => {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(program);
  };
  if (!program || !vs || !fs) {
    drop();
    if (gl.isContextLost()) return null;
    throw new Error("셰이더 프로그램을 만들 수 없습니다");
  }
  for (const [shader, src] of [[vs, vsSrc], [fs, fsSrc]] as const) {
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (parallel) {
    gl.flush();
    while (alive() && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      await nextFrame();
    }
  }
  if (!alive() || gl.isContextLost()) {
    drop();
    return null;
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const err = gl.getShaderInfoLog(fs) || gl.getShaderInfoLog(vs) || gl.getProgramInfoLog(program) || "링크 실패";
    drop();
    throw new Error(`셰이더 오류: ${err}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return program;
}
