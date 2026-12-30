import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ConsoleManagedLifecycle } from "@fleet-console/protocol/lifecycle/management";
import type { ConnectionStatus, ServerAddResult, ServerSetupPlace } from "../../../../slots/index.js";
import type { CoreMessageKey } from "../i18n/index.js";
import { createListenerSet } from "../integration/listener-set.js";
import {
  getServerAttentionSnapshot,
  refreshServerAdmiralAttention,
  startServerAttention,
  subscribeServerAttention,
  type ServerAttentionSnapshot,
} from "./server-attention.js";
import { fleetLeadOf } from "./fleet.js";
import type { ServerBootSnapshot } from "./server-boot.js";
import type { ServerStore } from "./server-store.js";

/**
 * 서버 추가 다이얼로그와 서버의 연결·주의 상태를 읽는 유틸리티. 서버 자료는 두지 않는다.
 */

export type AddServerModalStep = "choose" | "link";

export interface OpenAddServerModalOptions {
  readonly initialStep?: AddServerModalStep;
  /** 이 서버의 설치 일감부터 보여 준다. 생략하면 가장 최근 일감이다. */
  readonly jobPlace?: ServerSetupPlace;
}

export interface AddServerModalState {
  readonly open: boolean;
  readonly initialStep: AddServerModalStep;
  readonly jobPlace: ServerSetupPlace | null;
}

const CLOSED_ADD_SERVER_MODAL: AddServerModalState = {
  open: false,
  initialStep: "choose",
  jobPlace: null,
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
 * 대화 스테이지에서 본문을 내리고 복구 카드를 보여야 하는 정지 상태인지 판정한다.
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

export function openAddServerModal(options?: OpenAddServerModalOptions): void {
  const nextStep: AddServerModalStep = options?.initialStep ?? "choose";
  if (
    addServerModalState.open
    && addServerModalState.initialStep === nextStep
    && addServerModalState.jobPlace === (options?.jobPlace ?? null)
  ) {
    return;
  }
  addServerModalState = {
    open: true,
    jobPlace: options?.jobPlace ?? null,
    initialStep: nextStep,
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

/** 그 서버에 사람을 기다리는 일이 있는가. 함대를 대표하는 서버면 제독의 질문과 승인도 센다. */
export function isServerWaiting(store: ServerStore, attention = getServerAttentionSnapshot(store)): boolean {
  return store.connection.status.get() === "open" && (attention.admiralWaiting && fleetLeadOf(store) === store || serverUrgentCount(attention) > 0);
}

/** 보고 있지 않은 서버들 가운데 사람을 기다리는 곳이 있는가. 목록이 비면 구독도 요청도 하지 않는다. */
export function useServersWaiting(stores: readonly ServerStore[]): boolean {
  useEffect(() => {
    const cleanups = stores.map((store) => {
      const stop = startServerAttention(store);
      refreshServerAdmiralAttention(store);
      const offStatus = store.connection.status.subscribe(() => refreshServerAdmiralAttention(store));
      return () => { stop(); offStatus(); };
    });
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [stores]);
  const subscribe = useCallback((listener: () => void) => {
    const offs = stores.flatMap((store) => [subscribeServerAttention(store, listener), store.connection.status.subscribe(listener)]);
    return () => { for (const off of offs) off(); };
  }, [stores]);
  return useSyncExternalStore(subscribe, () => stores.some((store) => isServerWaiting(store)), () => false);
}
