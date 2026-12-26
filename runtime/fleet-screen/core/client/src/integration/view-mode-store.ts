import { useSyncExternalStore } from "react";
import {
  createLayoutPolicyStore,
  type LayoutPolicy,
  type LayoutPolicyStore,
  type ResolvedViewMode,
  type ViewModeSnapshot,
} from "../runtime/layout-policy.js";
import { createListenerSet } from "./listener-set.js";

export type { ResolvedViewMode, ViewModeSnapshot };

const listeners = createListenerSet();
let activeStore: LayoutPolicyStore = createLayoutPolicyStore("auto");
let unsubscribeActive = activeStore.subscribe(() => listeners.emit());

/**
 * `mountScreen`이 `slots.shell.layout`(`"auto" | "compact" | "wide"`)을 바인딩한다.
 * UA·플랫폼 판별 없이 자리 정책과 뷰포트 폭(auto 한정)으로만 배치를 결정한다.
 */
export function bindViewModeLayoutPolicy(policy: LayoutPolicy): () => void {
  unsubscribeActive();
  activeStore.dispose();
  activeStore = createLayoutPolicyStore(policy);
  unsubscribeActive = activeStore.subscribe(() => listeners.emit());
  listeners.emit();
  return () => {
    unsubscribeActive();
    activeStore.dispose();
    activeStore = createLayoutPolicyStore("auto");
    unsubscribeActive = activeStore.subscribe(() => listeners.emit());
    listeners.emit();
  };
}

export function getViewModeSnapshot(): ViewModeSnapshot {
  return activeStore.get();
}

export const subscribeViewMode = listeners.subscribe;

export function useViewMode(): ViewModeSnapshot {
  return useSyncExternalStore(subscribeViewMode, getViewModeSnapshot, getViewModeSnapshot);
}

/** Test-only. Overrides the viewport input; the bound layout policy still decides the layout. */
export function __setViewportNarrowForTests(viewportNarrow: boolean): void {
  activeStore.__setViewportNarrowForTests(viewportNarrow);
}

/** 좌측 사이드바가 지금 화면에 보이는가 — 사이드바는 접히지 않으므로 모바일 배치에서만 없다. */
export function useHostSideBarVisible(): boolean {
  return useViewMode().effective !== "mobile";
}
