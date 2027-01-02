import { useEffect, useRef, useState, type KeyboardEvent } from "react";

/** 대화를 통째로 비우는 명령. 입력창에 남겨 두고 한 번 더 보내야 비운다. */
export const CLEAR_COMMAND = "/clear";

/** 대화 비우기는 두 번 묻는다. 첫 요청은 확인만 세우고, 5초 안의 다음 요청이 비운다. */
export function useClearConfirmation(run: () => Promise<unknown>, onFail?: (error: unknown) => void, onClear?: () => void) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5_000);
    return () => clearTimeout(timer);
  }, [armed]);
  const request = async () => {
    if (working.current) return false;
    if (!armed) { setArmed(true); return false; }
    working.current = true; setBusy(true); setArmed(false); onClear?.();
    try { await run(); return true; }
    catch (error) { onFail?.(error); return false; }
    finally { working.current = false; setBusy(false); }
  };
  return { armed, busy, request, arm: () => setArmed(true), disarm: () => setArmed(false) };
}

export type ClearConfirmation = ReturnType<typeof useClearConfirmation>;

/** 글리프와 /clear 모두 키를 뗀 뒤의 두 번째 입력만 확정으로 받는다. */
export function useReleasedKey() {
  const held = useRef<string | null>(null);
  return {
    down: (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return true;
      if (event.repeat || held.current === event.key) { event.preventDefault(); return false; }
      held.current = event.key;
      return true;
    },
    up: () => { held.current = null; },
  };
}
