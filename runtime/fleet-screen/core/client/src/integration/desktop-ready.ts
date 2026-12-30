import { getScreenSlots } from "../runtime/screen-runtime.js";
import { getFleetLead } from "../runtime/fleet.js";
import { getServerConsoleState, subscribeServerConsoleState } from "./store.js";

export interface AnnounceReadyOptions {
  readonly signalReady?: (() => void) | null;
  /** 연결 0개·정지 상태처럼 첫 화면이 즉시 의미 있는 프레임인 경우 true. */
  readonly immediate?: boolean;
  /**
   * 숨겨진 창에서 rAF가 멈추거나 지연될 때를 대비한
   * 상한 폴백 허용 여부. 보이는 데스크톱 창은 기존 2-rAF 의미를 그대로 유지한다.
   */
  readonly allowHiddenFallback?: boolean;
}

const HIDDEN_RAF_FALLBACK_MS = 64;

/**
 * 이 화면이 처음으로 의미 있는 프레임을 칠했을 때 `slots.shell.signalReady()`를 한 번 부른다(계약 6.2).
 * 반환 함수는 마운트 해제나 다른 함대로 갈 때 대기 중인 구독과 프레임을 취소한다.
 */
export function announceDesktopReady(options: AnnounceReadyOptions = {}): () => void {
  const signal = options.signalReady !== undefined
    ? options.signalReady
    : (getScreenSlots()?.shell.signalReady ?? null);
  if (!signal) return () => undefined;

  let announced = false;
  let cancelled = false;
  let unsubscribe: (() => void) | null = null;
  let rafId: number | null = null;
  let innerRafId: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPending = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    if (innerRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(innerRafId);
    }
    rafId = null;
    innerRafId = null;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const deliver = (): void => {
    clearPending();
    if (!cancelled) signal();
  };

  const fire = (): void => {
    if (announced || cancelled) return;
    announced = true;
    unsubscribe?.();
    unsubscribe = null;
    // Windows는 시작 가림막에 덮인 문서를 hidden으로 두어 rAF가 돌지 않는다. 기다리면 메인이 제한 시간 3초를 다 쓴다.
    const docHidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (options.allowHiddenFallback || docHidden) {
      if (!docHidden && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(deliver);
        fallbackTimer = setTimeout(deliver, HIDDEN_RAF_FALLBACK_MS);
      } else if (typeof setTimeout === "function") {
        fallbackTimer = setTimeout(deliver, 0);
      } else {
        signal();
      }
      return;
    }
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (cancelled) return;
        innerRafId = requestAnimationFrame(() => {
          innerRafId = null;
          if (!cancelled) signal();
        });
      });
    } else {
      signal();
    }
  };

  if (options.immediate) {
    fire();
    return () => {
      cancelled = true;
      clearPending();
    };
  }

  const check = (): void => {
    if (announced || cancelled) return;
    const state = getServerConsoleState(getFleetLead());
    if (!state.bootstrapped || !state.objectiveRecordsHydrated) return;
    fire();
  };

  unsubscribe = subscribeServerConsoleState(getFleetLead(), check);
  check();
  return () => {
    cancelled = true;
    unsubscribe?.();
    unsubscribe = null;
    clearPending();
  };
}
