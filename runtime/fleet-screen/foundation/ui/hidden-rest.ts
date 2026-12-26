/**
 * 문서가 이만큼 숨어 있으면 미리 그려 둔 그림을 놓는다. 컴패니언으로 바꾸거나 창을 닫아 둔 동안 아무도 보지 않는 그림이
 * 수백 MB까지 남는다. 잠깐 숨겼다 여는 동안에는 그대로 두어 몇 초씩 다시 그리지 않는다.
 */
export const HIDDEN_REST_MS = 30_000;

/** 문서가 `HIDDEN_REST_MS` 동안 이어서 숨어 있으면 `release`를 한 번 부른다. 다시 보였다가 숨으면 새로 센다. */
export function onHiddenRest(release: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const update = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = document.hidden ? setTimeout(() => {
      timer = null;
      // 숨은 문서의 타이머는 늦게 깨어난다. 그사이 다시 보였으면 놓지 않는다.
      if (document.hidden) release();
    }, HIDDEN_REST_MS) : null;
  };
  document.addEventListener("visibilitychange", update);
  update();
  return () => {
    document.removeEventListener("visibilitychange", update);
    if (timer !== null) clearTimeout(timer);
  };
}
