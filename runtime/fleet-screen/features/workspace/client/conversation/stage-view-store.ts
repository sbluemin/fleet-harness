import { useCallback, useSyncExternalStore } from "react";

import { getViewModeSnapshot, subscribeViewMode } from "../../../../core/client/src/integration/view-mode-store.js";
import { getActiveServer, subscribeActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { setContextFlyout } from "./context-rail/store.js";
import { getConversationSurface, subscribeConversationSurface } from "./conversation-surface-store.js";

/**
 * 좌측 내비 오른쪽 메인 스테이지를 단독으로 차지하는 기능 화면(예: 플러그인 허브)의 활성 상태.
 *
 * - 데스크톱 전용이다. 모바일 배치에서는 열리지 않고, 데스크톱→모바일 전환 시 자동으로 닫힌다.
 * - `openStageView(id)`는 멱등적이다 — 이미 같은 화면이 열려 있으면 그대로 유지한다.
 * - 활성 서버 전환, 새 대화 표면 열림, 명시적 닫기(다른 본문·대화 이동) 시 닫힌다.
 * - 대화 표면·활성 Objective 선택과 우측 사이드바 기억은 건드리지 않으므로 이탈 시 원래 상태가 보존된다.
 */

let activeStageId: string | null = null;
let lastSurfaceNonce = getConversationSurface(getActiveServer())?.nonce ?? 0;
const listeners = new Set<() => void>();
const enterHooks = new Set<(stageId: string) => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function runEnterHooks(stageId: string): void {
  for (const hook of [...enterHooks]) {
    try {
      hook(stageId);
    } catch {
      // 개별 훅 오류가 스테이지 진입 자체를 막지 않는다.
    }
  }
}

subscribeActiveServer((nextStore, reason, previousStore) => {
  if (reason === "initial" || previousStore === nextStore) return;
  lastSurfaceNonce = getConversationSurface(nextStore)?.nonce ?? 0;
  if (activeStageId !== null) {
    activeStageId = null;
    emit();
  }
}, { immediate: false });

subscribeViewMode(() => {
  if (activeStageId !== null && getViewModeSnapshot().effective === "mobile") {
    activeStageId = null;
    emit();
  }
});

// 사령관·TF·시작 전 목표 등 대화 표면이 같은 서버에서 새로 열리면 독립 스테이지를 닫아 대화가 바로 보이게 한다.
subscribeConversationSurface(() => {
  const current = getConversationSurface(getActiveServer());
  const nextNonce = current?.nonce ?? 0;
  const openedNewSurface = current !== null && nextNonce !== lastSurfaceNonce;
  lastSurfaceNonce = nextNonce;
  if (openedNewSurface && activeStageId !== null) {
    activeStageId = null;
    emit();
  }
});

export function getActiveStageViewId(): string | null {
  return activeStageId;
}

export function isStageViewOpen(stageId?: string): boolean {
  return stageId === undefined ? activeStageId !== null : activeStageId === stageId;
}

export function subscribeStageView(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 다른 배타적 본문(목표 보드·더 월드 등)이 스테이지 진입 시 스스로 닫히도록 훅을 등록한다. */
export function onStageViewOpen(listener: (stageId: string) => void): () => void {
  enterHooks.add(listener);
  return () => { enterHooks.delete(listener); };
}

export function useActiveStageViewId(): string | null {
  return useSyncExternalStore(subscribeStageView, getActiveStageViewId, () => null);
}

export function useStageViewOpen(stageId?: string): boolean {
  const getSnapshot = useCallback(
    () => (stageId === undefined ? activeStageId !== null : activeStageId === stageId),
    [stageId],
  );
  return useSyncExternalStore(subscribeStageView, getSnapshot, () => false);
}

/** 멱등적 진입: 데스크톱에서만 열며, 이미 같은 스테이지가 활성이면 닫지 않고 유지한다. */
export function openStageView(stageId: string): boolean {
  if (getViewModeSnapshot().effective === "mobile") return false;
  setContextFlyout(null);
  runEnterHooks(stageId);
  lastSurfaceNonce = getConversationSurface(getActiveServer())?.nonce ?? 0;
  if (activeStageId === stageId) return true;
  activeStageId = stageId;
  emit();
  return true;
}

export function closeStageView(stageId?: string): void {
  if (activeStageId === null) return;
  if (stageId !== undefined && activeStageId !== stageId) return;
  activeStageId = null;
  emit();
}

/** 테스트 격리용 초기화. */
export function __resetStageViewStoreForTests(): void {
  lastSurfaceNonce = getConversationSurface(getActiveServer())?.nonce ?? 0;
  if (activeStageId === null) return;
  activeStageId = null;
  emit();
}
