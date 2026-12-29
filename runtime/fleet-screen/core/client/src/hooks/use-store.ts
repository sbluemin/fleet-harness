import { useCallback, useSyncExternalStore } from "react";

import { getServerConsoleState, getState, subscribe, subscribeServerConsoleState } from "../integration/store.js";
import { useOtherServer } from "../runtime/other-server.js";
import { subscribeViewedTheater } from "../integration/viewed-theater.js";
import { theaterLabelOrNull } from "../../../../features/commodore/client/theater-owner.js";
import type { ConsoleState } from "../integration/types.js";

export function useConsoleState(): ConsoleState {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** `ServerScope` 안에서는 그 머신의 상태를 읽는다. */
export function useScopedConsoleState(): ConsoleState {
  const other = useOtherServer();
  const on = useCallback((listener: () => void) => other ? subscribeServerConsoleState(other, listener) : subscribe(listener), [other]);
  const read = useCallback(() => other ? getServerConsoleState(other) : getState(), [other]);
  return useSyncExternalStore(on, read, read);
}

/**
 * Theater 이름 하나만 구독한다 — 칩마다 전체 상태를 구독하면 무관한 변화에도 목록이 통째로 다시 그려진다.
 * 스냅샷이 문자열이라 값이 그대로면 React가 렌더를 건너뛴다.
 */
export function useTheaterLabel(theaterId: string | null | undefined): string | null {
  return useSyncExternalStore(
    subscribeViewedTheater,
    () => (theaterId ? theaterLabelOrNull(null, theaterId) : null),
    () => null,
  );
}
