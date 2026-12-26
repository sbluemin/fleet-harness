import { useSyncExternalStore } from "react";

import { enterTheWorld, getWorldStoreSnapshot, subscribeWorldStore, suspendTheWorld } from "../../../../features/the-world/client/world-store.js";
import { getConversationSurface, subscribeConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getActiveStageViewId, subscribeStageView } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { getState, subscribe } from "../integration/store.js";
import { registerConnectionSwitchReset } from "../runtime/store-classification.js";

/** 지금 가운데에 선 화면. 사람이 그사이 다른 곳으로 옮겼는지 견준다. */
export const readCenterScreen = (): string => JSON.stringify([
  location.pathname, getActiveStageViewId(), getConversationSurface(), getState().activeObjectiveId,
]);

/**
 * 더 월드에서 연 플로우의 돌아갈 길. 창을 닫으면 월드로 돌아가지만, 그사이 콘솔의 다른 화면으로 옮겼거나
 * 스스로 월드에 들어갔으면 끌고 가지 않는다. 한 번 놓은 길은 다시 잇지 않는다.
 */
let origin: string | null = null;
let stopWatching: (() => void) | null = null;
const listeners = new Set<() => void>();

const emit = (): void => { for (const listener of [...listeners]) listener(); };

function dropWorldReturn(): void {
  if (origin === null) return;
  origin = null;
  stopWatching?.();
  stopWatching = null;
  emit();
}

registerConnectionSwitchReset("flow:world-return", dropWorldReturn);

/** 월드를 잠시 내리고 돌아갈 길을 남긴다. */
export function leaveWorldForFlow(): void {
  suspendTheWorld();
  dropWorldReturn();
  origin = readCenterScreen();
  const watch = (): void => {
    if (readCenterScreen() !== origin || getWorldStoreSnapshot().lifecycle !== "suspended") dropWorldReturn();
  };
  const stops = [subscribeConversationSurface(watch), subscribeStageView(watch), subscribe(watch), subscribeWorldStore(watch)];
  window.addEventListener("popstate", watch);
  stopWatching = () => {
    window.removeEventListener("popstate", watch);
    for (const stop of stops) stop();
  };
  emit();
}

/** 창이 다 물러난 뒤에 부른다. 돌아갈 길이 남아 있으면 월드로 돌아간다. */
export function returnToWorldFromFlow(): void {
  if (origin === null) return;
  dropWorldReturn();
  if (getWorldStoreSnapshot().lifecycle !== "suspended") return;
  enterTheWorld({ reducedMotion: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true });
}

export function useReturnsToWorld(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => origin !== null,
    () => false,
  );
}
