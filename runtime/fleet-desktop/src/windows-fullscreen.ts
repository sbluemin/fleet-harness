const CHECK_TIMEOUT_MS = 1_500;

/**
 * 다른 앱이 전체 화면(영상·게임·브라우저 F11·프레젠테이션)인지 묻는다. 판정은 `native/companion-windows`가
 * 작업 스레드에서 하므로 셸이 멈춰 있어도 메인은 기다리지 않는다. 모르거나 늦으면 전체 화면이 아닌 것으로 답한다.
 */
export function createWindowsFullScreenDetector(probe: () => Promise<boolean> | undefined): () => Promise<boolean> {
  let pending = false;
  return () => {
    if (pending) return Promise.resolve(false);
    return new Promise((resolve) => {
      const answer = probe();
      if (!answer) {
        resolve(false);
        return;
      }
      pending = true;
      const timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
      void answer.then(resolve, () => resolve(false)).finally(() => {
        clearTimeout(timer);
        pending = false;
      });
    });
  };
}
