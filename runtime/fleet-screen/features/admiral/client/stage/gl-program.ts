/**
 * 무대 셰이더를 창을 멈추지 않고 준비한다.
 *
 * `LINK_STATUS`를 곧바로 물으면 드라이버가 끝낼 때까지 창이 멈춘다(Windows에서 군항 여섯 개에 약 3초).
 * `KHR_parallel_shader_compile`이 있으면 다 됐는지만 프레임마다 묻고, 없으면 예전처럼 기다린다.
 *
 * 확장은 모두 링크한 뒤에 켠다. 켠 뒤에 링크한 프로그램은 Chromium(Windows, 150에서 확인)의 디스크 캐시에
 * 남지 않아, 앱을 켤 때마다 처음부터 다시 준비하게 된다. 그래서 한 컨텍스트의 셰이더는 한 번에 맡긴다.
 *
 * 여럿을 한 번에 맡기면 코어가 적은 PC에서 화면이 끊긴다. 그래서 먼저 임시 컨텍스트에서 하나씩 준비해
 * 캐시에 남기고, 쓸 컨텍스트에서는 그 결과를 읽는다.
 */
const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });

export type StageProgramSource = readonly [vertex: string, fragment: string];

/** 맡긴 순서대로 돌려준다. `alive`가 거짓이 되거나 컨텍스트를 잃으면 null. 셰이더가 틀렸으면 던진다. */
export async function linkStagePrograms(
  gl: WebGL2RenderingContext,
  sources: readonly StageProgramSource[],
  alive: () => boolean,
): Promise<WebGLProgram[] | null> {
  if (sources.length > 1 && canPoll(gl)) {
    for (const source of sources) {
      if (!alive() || gl.isContextLost()) return null;
      await cacheStageProgram(gl.getContextAttributes() ?? undefined, source, alive);
    }
  }
  return linkTogether(gl, sources, alive);
}

const canPoll = (gl: WebGL2RenderingContext) => gl.getSupportedExtensions()?.includes("KHR_parallel_shader_compile") ?? false;

/**
 * 임시 컨텍스트에서 준비해 캐시에만 남긴다. 멈추지 않고 할 수 없으면 하지 않는다.
 * 실패해도 넘어간다. 쓸 컨텍스트에서 다시 링크하며, 틀린 셰이더도 거기서 드러난다.
 *
 * @param attributes 쓸 컨텍스트와 같아야 한다. 그래픽카드가 다르면 캐시가 맞지 않는다.
 */
export async function cacheStageProgram(
  attributes: WebGLContextAttributes | undefined,
  source: StageProgramSource,
  alive: () => boolean,
): Promise<void> {
  let spare: WebGL2RenderingContext | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    spare = canvas.getContext("webgl2", attributes);
    if (spare && canPoll(spare)) await linkTogether(spare, [source], alive);
  } catch {
    // 아래에서 정리한다
  } finally {
    spare?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

async function linkTogether(
  gl: WebGL2RenderingContext,
  sources: readonly StageProgramSource[],
  alive: () => boolean,
): Promise<WebGLProgram[] | null> {
  const programs: WebGLProgram[] = [];
  const shaders: WebGLShader[] = [];
  const dropShaders = () => shaders.forEach((shader) => gl.deleteShader(shader));
  const drop = () => {
    dropShaders();
    programs.forEach((program) => gl.deleteProgram(program));
  };
  for (const source of sources) {
    const program = gl.createProgram();
    if (program) programs.push(program);
    const pair = [gl.createShader(gl.VERTEX_SHADER), gl.createShader(gl.FRAGMENT_SHADER)].filter((shader) => shader !== null);
    shaders.push(...pair);
    if (!program || pair.length < 2) {
      drop();
      if (gl.isContextLost()) return null;
      throw new Error("셰이더 프로그램을 만들 수 없습니다");
    }
    pair.forEach((shader, index) => {
      gl.shaderSource(shader, source[index]!);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
  }
  gl.flush();
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  for (const [index, program] of programs.entries()) {
    while (parallel && alive() && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      await nextFrame();
    }
    if (!alive() || gl.isContextLost()) {
      drop();
      return null;
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const err = gl.getShaderInfoLog(shaders[index * 2 + 1]!) || gl.getShaderInfoLog(shaders[index * 2]!) || gl.getProgramInfoLog(program) || "링크 실패";
      drop();
      throw new Error(`셰이더 오류: ${err}`);
    }
  }
  dropShaders();
  return programs;
}
