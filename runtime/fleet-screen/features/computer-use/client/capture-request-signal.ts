/**
 * 시간 제한(선택적으로 부모 중단 신호와 결합) `AbortSignal`을 만든다.
 * `AbortSignal.any`(iOS 17.4 미만)·`AbortSignal.timeout`(iOS 16.4 미만)이 없는 WebView에서도
 * 둘 중 먼저 끝나는 쪽에서 중단하고 `dispose()`로 타이머·리스너를 정리한다.
 */
export function createRequestSignal(
  timeoutMs: number,
  parent?: AbortSignal,
): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const hasTimeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  const hasAny = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function";
  if (!parent && hasTimeout) {
    return { signal: AbortSignal.timeout(timeoutMs), dispose: () => undefined };
  }
  if (parent && hasTimeout && hasAny) {
    return { signal: AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]), dispose: () => undefined };
  }
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, dispose: () => undefined };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!controller.signal.aborted) {
      controller.abort(parent?.reason);
    }
  };
  timer = setTimeout(() => {
    timer = null;
    parent?.removeEventListener("abort", onParentAbort);
    if (!controller.signal.aborted) {
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }
  }, timeoutMs);
  parent?.addEventListener("abort", onParentAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}
