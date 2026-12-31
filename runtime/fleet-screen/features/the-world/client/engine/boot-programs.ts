import type { Camera, Object3D, Scene, WebGLRenderer } from "three";

/**
 * 첫 장면을 준비할 때 같은 프로그램을 공유하는 재질마다 10ms 타이머를 돌리지 않는다.
 * Three r187은 compile 도중 새로 연결한 프로그램을 info.programs에 추가한다.
 * 개별 재질의 currentProgram은 다음 변형으로 바뀌므로 연결된 프로그램 자체를 추적한다.
 */
export function trackBootPrograms(renderer: WebGLRenderer) {
  const gl = renderer.getContext();
  const extension = gl.getExtension("KHR_parallel_shader_compile");
  const programs = renderer.info.programs;
  if (!extension || !programs) return null;

  // 환경맵이나 지역에서 예열을 먼저 시작한 프로그램을 재사용할 수도 있다.
  const pending = new Set(programs);
  return {
    get count() { return pending.size; },
    submit(object: Object3D, camera: Camera, scene: Scene) {
      const start = programs.length;
      renderer.compile(object, camera, scene);
      for (let i = start; i < programs.length; i++) pending.add(programs[i]!);
    },
    poll() {
      // 오래 걸리는 하나가 뒤를 막지 않게 미완료 항목은 맨 뒤로 보낸다.
      // 한 프레임에서 같은 프로그램을 두 번 묻지 않는다.
      const limit = Math.min(8, pending.size);
      let checked = 0;
      for (const entry of pending) {
        const handle = entry.program as WebGLProgram | undefined;
        pending.delete(entry);
        // Three가 재질을 해제하면 program도 지운다.
        if (handle && !gl.getProgramParameter(handle, extension.COMPLETION_STATUS_KHR)) pending.add(entry);
        if (++checked >= limit) break;
      }
    },
  };
}
