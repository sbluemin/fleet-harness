import { useCallback, useSyncExternalStore } from "react";

import { getChromeState, getServerConsoleState, subscribeChromeState, subscribeServerConsoleState, type ChromeState } from "../integration/store.js";
import { useMachine } from "../runtime/machine-scope.js";
import { subscribeViewedTheater } from "../integration/viewed-theater.js";
import { theaterLabelOrNull } from "../../../../features/commodore/client/theater-owner.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { ConsoleState } from "../integration/types.js";

/** 정해진 머신의 상태. `null`이면 빈 상태다. */
export function useConsoleStateOf(server: ServerStore | null): ConsoleState {
  const on = useCallback((listener: () => void) => subscribeServerConsoleState(server, listener), [server]);
  const read = useCallback(() => getServerConsoleState(server), [server]);
  return useSyncExternalStore(on, read, read);
}

/** 가장 가까운 `MachineScope`의 머신이 가진 상태. 감싼 것이 없으면 함대의 대표다. */
export const useConsoleState = (): ConsoleState => useConsoleStateOf(useMachine());

/** 테마와 열린 창처럼 어느 머신의 것도 아닌 상태. */
export function useChromeState(): ChromeState {
  return useSyncExternalStore(subscribeChromeState, getChromeState, getChromeState);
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
