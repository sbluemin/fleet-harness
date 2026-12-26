import { useCallback, useSyncExternalStore } from "react";

import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 가운데 칸에 선 플러그인 대화(예: 사령관). 없으면 칸은 Objective 대화를 보인다. 호스트 번들 안의 상태이고, 플러그인은
 * SDK 능력(`ctx.conversation`)으로만 여닫는다.
 * 서버별 `ServerStore.retain("workspace:conversation-surface")`로 분리되어 A→B→A 전환에서도 열린 대화가 유지된다.
 */
export const CONVERSATION_SURFACE_RETAIN_KEY = "workspace:conversation-surface";

export interface ConversationSurfaceSelection {
  readonly surfaceId: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** 같은 대화를 다시 열 때도 표면이 새 요청(예: 다른 턴 위치)을 알 수 있게 오른다. */
  readonly nonce: number;
}

interface TaskforceOrigin {
  readonly taskforceId: string;
  readonly seq: number;
  readonly objectiveId: string;
}

interface ConversationSurfaceBucket {
  origin: TaskforceOrigin | null;
  selection: ConversationSurfaceSelection | null;
  emptyStage: boolean;
  nonce: number;
}

function createBucket(): ConversationSurfaceBucket {
  return {
    selection: null,
    origin: null,
    emptyStage: false,
    nonce: 0,
  };
}

function disposeBucket(bucket: ConversationSurfaceBucket): void {
  bucket.origin = null;
  bucket.selection = null;
  bucket.emptyStage = false;
}

const conversationSurfaceBucket = createServerBucket<ConversationSurfaceBucket>({
  key: CONVERSATION_SURFACE_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(targetStore?: ServerStore | null): ConversationSurfaceBucket {
  return conversationSurfaceBucket.current(targetStore);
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

export function getTaskforceOrigin(): TaskforceOrigin | null {
  return getBucket().origin;
}

export function setTaskforceOrigin(origin: TaskforceOrigin | null): void {
  getBucket().origin = origin;
  emit();
}

export function useTaskforceOrigin(): TaskforceOrigin | null {
  const bucket = conversationSurfaceBucket.useActive();
  return useSyncExternalStore(subscribeConversationSurface, () => bucket.origin, () => null);
}

export function useConversationSurface(): ConversationSurfaceSelection | null {
  const bucket = conversationSurfaceBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.selection,
    [bucket],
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
  const bucket = conversationSurfaceBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.emptyStage,
    [bucket],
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
  const { bucket } = conversationSurfaceBucket.resolve(targetStore);
  bucket.emptyStage = false;
  bucket.origin = null;
  bucket.nonce += 1;
  bucket.selection = { surfaceId, params, nonce: bucket.nonce };
  emit();
  return true;
}

export function closeConversationSurface(surfaceId?: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.selection === null || (surfaceId !== undefined && bucket.selection.surfaceId !== surfaceId)) return;
  clearBucket(bucket);
}

function clearBucket(bucket: ConversationSurfaceBucket): void {
  bucket.origin = null;
  bucket.selection = null;
  emit();
}
