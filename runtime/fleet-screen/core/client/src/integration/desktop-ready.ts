import { getTransitionalSlots } from "../runtime/transitional/index.js";
import { getState, subscribe } from "./store.js";

export interface AnnounceReadyOptions {
  readonly signalReady?: (() => void) | null;
  /** 연결 0개·정지 상태처럼 첫 화면이 즉시 의미 있는 프레임인 경우 true. */
  readonly immediate?: boolean;
}

/**
 * 이 화면이 처음으로 의미 있는 프레임을 칠했을 때 `slots.shell.signalReady()`를 한 번 부른다(계약 6.2).
 * 반환 함수는 마운트 해제·서버 전환 시 대기 중인 구독과 프레임을 취소한다.
 */
export function announceDesktopReady(options: AnnounceReadyOptions = {}): () => void {
  const signal = options.signalReady !== undefined
    ? options.signalReady
    : (getTransitionalSlots()?.shell.signalReady ?? null);
  if (!signal) return () => undefined;

  let announced = false;
  let cancelled = false;
  let unsubscribe: (() => void) | null = null;

  const fire = (): void => {
    if (announced || cancelled) return;
    announced = true;
    unsubscribe?.();
    unsubscribe = null;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (cancelled) return;
        requestAnimationFrame(() => {
          if (!cancelled) signal();
        });
      });
    } else {
      signal();
    }
  };

  if (options.immediate) {
    fire();
    return () => { cancelled = true; };
  }

  const check = (): void => {
    if (announced || cancelled) return;
    const state = getState();
    if (!state.bootstrapped || !state.objectiveRecordsHydrated) return;
    fire();
  };

  unsubscribe = subscribe(check);
  check();
  return () => {
    cancelled = true;
    unsubscribe?.();
    unsubscribe = null;
  };
}
