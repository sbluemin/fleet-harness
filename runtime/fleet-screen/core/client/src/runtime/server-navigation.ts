import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ConsoleManagedLifecycle } from "@fleet-console/protocol/lifecycle/management";
import type { ConnectionStatus, ScreenSlots, ServerAddResult } from "../../../../slots/index.js";
import type { CoreMessageKey } from "../i18n/index.js";
import { createListenerSet } from "../integration/listener-set.js";
import {
  getServerAttentionSnapshot,
  startServerAttention,
  subscribeServerAttention,
  type ServerAttentionSnapshot,
} from "./server-attention.js";
import type { ServerBootSnapshot } from "./server-boot.js";
import type { ServerStore, ServerStoreRegistry } from "./server-store.js";

/**
 * 다중 서버 심리스 전환·도착 이동·서버 추가 다이얼로그·비활성 서버 주의 집계 유틸리티(M2).
 *
 * - 기기 범위 일시 UI 조정 상태만 보관한다(서버 데이터 없음).
 * - 서버가 1대뿐이면 비활성 주의 구독과 요청을 일절 시작하지 않는다.
 */

export interface PendingServerJump {
  readonly serverId: string;
  readonly commodoreId: string;
  readonly commanderId: string | null;
  readonly requestedAt: number;
}

const JUMP_TTL_MS = 15_000;

let pendingJump: PendingServerJump | null = null;
const jumpListeners = createListenerSet();

export type AddServerModalStep = "choose" | "link";
export type AddServerModalFocusTarget = "wsl" | "link";

export interface OpenAddServerModalOptions {
  readonly initialStep?: AddServerModalStep;
  readonly initialFocusTarget?: AddServerModalFocusTarget;
}

export interface AddServerModalState {
  readonly open: boolean;
  readonly initialStep: AddServerModalStep;
  readonly initialFocusTarget: AddServerModalFocusTarget | null;
}

const CLOSED_ADD_SERVER_MODAL: AddServerModalState = {
  open: false,
  initialStep: "choose",
  initialFocusTarget: null,
};

let addServerModalState: AddServerModalState = CLOSED_ADD_SERVER_MODAL;
const addServerModalListeners = createListenerSet();

export type ServerAddNoticeFailure = Extract<ServerAddResult, { readonly ok: false }>;
const serverAddNoticeListeners = new Set<(result: ServerAddNoticeFailure) => void>();

export function emitServerAddNotice(result: ServerAddNoticeFailure): void {
  for (const listener of [...serverAddNoticeListeners]) listener(result);
}

export function subscribeServerAddNotice(listener: (result: ServerAddNoticeFailure) => void): () => void {
  serverAddNoticeListeners.add(listener);
  return () => { serverAddNoticeListeners.delete(listener); };
}

/**
 * 데스크톱 등 집 연결(`home`)을 둔 넓은 배치에서 비홈(WSL·원격) 서버가 활성일 때
 * 루트 셸을 덮지 않고 대화 스테이지 내부만 복구 카드로 격리하는 모드인지 판정한다.
 */
export function isNonHomeScopedRecoveryMode(
  slots: ScreenSlots | null,
  activeStore: ServerStore | null,
  isMobileLayout: boolean,
): boolean {
  if (isMobileLayout || slots === null || slots.connections.home === null || activeStore === null) return false;
  return activeStore.id !== slots.connections.home.id;
}

/**
 * 비홈 서버가 대화 스테이지에서 본문을 내리고 복구 카드를 보여야 하는 정지 상태인지 판정한다.
 * 미인증(`unauthorized`)·계약 불일치(`incompatible`)·끊김(`closed`)·연결 중(`connecting`)·
 * 관리 대상 `stopped`/`failed`(및 미개봉 `starting`)에서는 원격 본문을 일절 렌더하지 않는다.
 */
export function isServerConnectionStoppedForStage(
  status: ConnectionStatus,
  bootState: Pick<ServerBootSnapshot, "everOpened" | "settingsBooted">,
  managedLifecycle: ConsoleManagedLifecycle | null | undefined = null,
): boolean {
  if (managedLifecycle === "stopped" || managedLifecycle === "failed") return true;
  if (managedLifecycle === "starting" && !bootState.everOpened) return true;
  return status === "closed"
    || status === "unauthorized"
    || status === "incompatible"
    || status === "connecting";
}

export function requestServerJump(
  registry: ServerStoreRegistry,
  targetStore: ServerStore,
  target: { readonly commodoreId: string; readonly commanderId?: string | null },
): void {
  pendingJump = {
    serverId: targetStore.id,
    commodoreId: target.commodoreId,
    commanderId: target.commanderId ?? null,
    requestedAt: Date.now(),
  };
  if (registry.activeId.get() !== targetStore.id) {
    registry.select(targetStore.id);
  }
  jumpListeners.emit();
}

export function clearPendingServerJump(): void {
  if (pendingJump === null) return;
  pendingJump = null;
  jumpListeners.emit();
}

export function peekPendingServerJump(serverId: string | null): PendingServerJump | null {
  if (pendingJump === null || serverId === null) return null;
  if (Date.now() - pendingJump.requestedAt > JUMP_TTL_MS) {
    pendingJump = null;
    return null;
  }
  return pendingJump.serverId === serverId ? pendingJump : null;
}

export function consumePendingServerJump(serverId: string | null): PendingServerJump | null {
  const next = peekPendingServerJump(serverId);
  if (next === null) return null;
  pendingJump = null;
  jumpListeners.emit();
  return next;
}

export const subscribePendingServerJump = jumpListeners.subscribe;

export function usePendingServerJump(serverId: string | null): PendingServerJump | null {
  return useSyncExternalStore(
    subscribePendingServerJump,
    () => peekPendingServerJump(serverId),
    () => null,
  );
}

export function openAddServerModal(options?: OpenAddServerModalOptions): void {
  const nextStep: AddServerModalStep = options?.initialStep ?? "choose";
  const nextFocus: AddServerModalFocusTarget | null = options?.initialFocusTarget ?? null;
  if (
    addServerModalState.open
    && addServerModalState.initialStep === nextStep
    && addServerModalState.initialFocusTarget === nextFocus
  ) {
    return;
  }
  addServerModalState = {
    open: true,
    initialStep: nextStep,
    initialFocusTarget: nextFocus,
  };
  addServerModalListeners.emit();
}

export function closeAddServerModal(): void {
  if (!addServerModalState.open) return;
  addServerModalState = CLOSED_ADD_SERVER_MODAL;
  addServerModalListeners.emit();
}

export function useAddServerModalState(): AddServerModalState {
  return useSyncExternalStore(
    addServerModalListeners.subscribe,
    () => addServerModalState,
    () => CLOSED_ADD_SERVER_MODAL,
  );
}

export function useAddServerModalOpen(): boolean {
  return useAddServerModalState().open;
}

export function serverUrgentCount(attention: ServerAttentionSnapshot): number {
  return attention.pendingApprovals + attention.pendingUseRequests + attention.awaitingInput;
}

export function serverStatusMessageKey(status: ConnectionStatus): CoreMessageKey {
  switch (status) {
    case "open": return "screen.status.open";
    case "reconnecting": return "screen.status.reconnecting";
    case "connecting": return "screen.status.connecting";
    case "closed": return "screen.status.closed";
    case "unauthorized": return "screen.status.unauthorized";
    case "incompatible": return "screen.status.incompatible";
  }
}

export interface OtherServersAttentionSummary {
  readonly urgentCount: number;
  readonly unreadCount: number;
  readonly workingCount: number;
}

const ZERO_SUMMARY: OtherServersAttentionSummary = { urgentCount: 0, unreadCount: 0, workingCount: 0 };

/**
 * 현재 보이지 않는(비활성) 서버들의 주의 표시 합계를 구독한다.
 * 서버가 1대뿐이면 구독과 네트워크 요청을 0건으로 유지한다.
 */
export function useOtherServersAttentionSummary(
  stores: readonly ServerStore[],
  activeId: string | null,
): OtherServersAttentionSummary {
  const inactiveStores = stores.length > 1
    ? stores.filter((store) => store.id !== activeId)
    : [];
  const inactiveKey = inactiveStores.map((store) => store.id).join("\0");
  const storesRef = useRef<readonly ServerStore[]>(inactiveStores);
  storesRef.current = inactiveStores;

  useEffect(() => {
    const current = storesRef.current;
    if (current.length === 0) return undefined;
    const cleanups = current.map((store) => startServerAttention(store));
    return () => {
      for (const stop of cleanups) stop();
    };
  }, [inactiveKey]);

  const cachedRef = useRef<OtherServersAttentionSummary>(ZERO_SUMMARY);
  const readSummary = (): OtherServersAttentionSummary => {
    const current = storesRef.current;
    if (current.length === 0) return ZERO_SUMMARY;
    let urgentCount = 0;
    let unreadCount = 0;
    let workingCount = 0;
    for (const store of current) {
      if (store.connection.status.get() !== "open") continue;
      const snap = getServerAttentionSnapshot(store);
      urgentCount += serverUrgentCount(snap);
      unreadCount += snap.unread;
      workingCount += snap.working;
    }
    const prev = cachedRef.current;
    if (prev.urgentCount === urgentCount && prev.unreadCount === unreadCount && prev.workingCount === workingCount) {
      return prev;
    }
    const next: OtherServersAttentionSummary = { urgentCount, unreadCount, workingCount };
    cachedRef.current = next;
    return next;
  };

  return useSyncExternalStore(
    (listener) => {
      const current = storesRef.current;
      if (current.length === 0) return () => undefined;
      const unsubs = current.map((store) => {
        const offAtt = subscribeServerAttention(store, listener);
        const offStatus = store.connection.status.subscribe(listener);
        return () => { offAtt(); offStatus(); };
      });
      return () => {
        for (const off of unsubs) off();
      };
    },
    readSummary,
    () => ZERO_SUMMARY,
  );
}
