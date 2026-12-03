import { useCallback, useSyncExternalStore } from "react";

import { getViewModeSnapshot, subscribeViewMode } from "../../../../core/client/src/integration/view-mode-store.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";

/**
 * 가운데 칸에 선 플러그인 대화(예: 사령관). 없으면 칸은 Objective 대화를 보인다. 호스트 번들 안의 상태이고, 플러그인은
 * SDK 능력(`ctx.conversation`)으로만 여닫는다. 모바일로 바뀌면 걷힌다 — 데스크톱으로 돌아왔을 때 묵은 대화가 서지 않게.
 * 서버별 `ServerStore.retain("workspace:conversation-surface")`로 분리되어 A→B→A 전환에서도 열린 대화가 유지된다.
 */
export const CONVERSATION_SURFACE_RETAIN_KEY = "workspace:conversation-surface";

export interface ConversationSurfaceSelection {
  readonly surfaceId: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** 같은 대화를 다시 열 때도 표면이 새 요청(예: 다른 턴 위치)을 알 수 있게 오른다. */
  readonly nonce: number;
}

interface ConversationSurfaceBucket {
  selection: ConversationSurfaceSelection | null;
  emptyStage: boolean;
  nonce: number;
  disposeLayoutWatch: (() => void) | null;
}

function createBucket(): ConversationSurfaceBucket {
  return {
    selection: null,
    emptyStage: false,
    nonce: 0,
    disposeLayoutWatch: null,
  };
}

function disposeBucket(bucket: ConversationSurfaceBucket): void {
  bucket.disposeLayoutWatch?.();
  bucket.disposeLayoutWatch = null;
  bucket.selection = null;
  bucket.emptyStage = false;
}

const unboundBucket: ConversationSurfaceBucket = createBucket();

function getBucket(targetStore?: ServerStore | null): ConversationSurfaceBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<ConversationSurfaceBucket>(CONVERSATION_SURFACE_RETAIN_KEY, createBucket, disposeBucket);
}

let layoutPort: { readonly onLeaveDesktop: (surface: ConversationSurfaceSelection) => void } | null = null;

/** 레지스트리와 활성 패널을 아는 호스트 합성이 배치 전환을 잇는다. 표면 저장소는 플러그인 구현을 조회하지 않는다. */
export function bindConversationSurfaceLayout(port: NonNullable<typeof layoutPort>): void {
  layoutPort = port;
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 활성 서버 전환 시 비-React 구독자(`subscribeConversationSurface`)가 새 서버의 표면을 즉시 읽도록 알린다. */
export function notifyConversationSurfaceActiveServerChanged(): void {
  emit();
}

export function subscribeConversationSurface(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getConversationSurface(targetStore?: ServerStore | null): ConversationSurfaceSelection | null {
  return getBucket(targetStore).selection;
}

export function useConversationSurface(): ConversationSurfaceSelection | null {
  const activeServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => getBucket(activeServer ?? undefined).selection,
    [activeServer],
  );
  return useSyncExternalStore(subscribeConversationSurface, getSnapshot, () => null);
}

/** 삭제한 대화 대신 다른 수신자를 자동으로 고르지 않는다. 명시적인 대화 열기만 이 상태를 푼다. */
export function clearConversationStage(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.emptyStage = true;
  clearBucket(bucket);
}

export function isConversationStageEmpty(targetStore?: ServerStore | null): boolean {
  return getBucket(targetStore).emptyStage;
}

export function useConversationStageEmpty(): boolean {
  const activeServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => getBucket(activeServer ?? undefined).emptyStage,
    [activeServer],
  );
  return useSyncExternalStore(subscribeConversationSurface, getSnapshot, () => false);
}

export function resumeConversationStage(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (!bucket.emptyStage) return;
  bucket.emptyStage = false;
  emit();
}

export function openConversationSurface(
  surfaceId: string,
  params: Readonly<Record<string, unknown>> = {},
  targetStore?: ServerStore | null,
): boolean {
  if (getViewModeSnapshot().effective !== "desktop") return false;
  const resolvedStore = targetStore === undefined ? getTransitionalServer() : targetStore;
  const bucket = getBucket(resolvedStore);
  bucket.emptyStage = false;
  bucket.nonce += 1;
  bucket.selection = { surfaceId, params, nonce: bucket.nonce };
  watchLayout(bucket, resolvedStore);
  emit();
  return true;
}

export function closeConversationSurface(surfaceId?: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.selection === null || (surfaceId !== undefined && bucket.selection.surfaceId !== surfaceId)) return;
  clearBucket(bucket);
}

function clearBucket(bucket: ConversationSurfaceBucket): void {
  bucket.selection = null;
  bucket.disposeLayoutWatch?.();
  bucket.disposeLayoutWatch = null;
  emit();
}

// 모바일로 바뀌면 선 대화를 걷는다. 대화가 서 있는 동안만 지켜본다 — 모듈을 읽는 것만으로 설정 저장소를 구독하지 않는다.
function watchLayout(bucket: ConversationSurfaceBucket, ownerStore: ServerStore | null): void {
  if (bucket.disposeLayoutWatch) return;
  bucket.disposeLayoutWatch = subscribeViewMode(() => {
    if (bucket.selection === null || getViewModeSnapshot().effective === "desktop") return;
    if (ownerStore === null || ownerStore === getTransitionalServer()) {
      try { layoutPort?.onLeaveDesktop(bucket.selection); }
      catch { /* 플러그인 착지가 실패해도 데스크톱 표면은 걷는다. */ }
    }
    clearBucket(bucket);
  });
}
