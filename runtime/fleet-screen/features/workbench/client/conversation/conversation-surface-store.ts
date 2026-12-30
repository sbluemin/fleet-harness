import { useSyncExternalStore } from "react";

import { getConversationMachine, moveConversation } from "../../../../core/client/src/runtime/conversation-machine.js";
import { getFleetLead, subscribeFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 가운데 칸에 선 플러그인 대화(예: 사령관). 없으면 칸은 Objective 대화를 보인다. 호스트 번들 안의 상태이고, 플러그인은
 * SDK 능력(`ctx.conversation`)으로만 여닫는다.
 * 가운데 칸은 함대에 하나라 대표에 하나만 두고, 그 대화가 어느 머신의 것인지를 함께 적는다.
 */
export const CONVERSATION_SURFACE_RETAIN_KEY = "workbench:conversation-surface";

export interface ConversationSurfaceSelection {
  readonly surfaceId: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** 같은 대화를 다시 열 때도 표면이 새 요청(예: 다른 턴 위치)을 알 수 있게 오른다. */
  readonly nonce: number;
  /** 이 대화가 사는 머신. */
  readonly server: ServerStore | null;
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

const getBucket = (): ConversationSurfaceBucket => conversationSurfaceBucket.of(getFleetLead());

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

subscribeFleetLead(emit);

export function subscribeConversationSurface(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getConversationSurface(): ConversationSurfaceSelection | null {
  return getBucket().selection;
}

export function getTaskforceOrigin(): TaskforceOrigin | null {
  return getBucket().origin;
}

export function setTaskforceOrigin(origin: TaskforceOrigin | null): void {
  getBucket().origin = origin;
  emit();
}

export function useTaskforceOrigin(): TaskforceOrigin | null {
  return useSyncExternalStore(subscribeConversationSurface, getTaskforceOrigin, () => null);
}

export function useConversationSurface(): ConversationSurfaceSelection | null {
  return useSyncExternalStore(subscribeConversationSurface, getConversationSurface, () => null);
}

/** 삭제한 대화 대신 다른 수신자를 자동으로 고르지 않는다. 명시적인 대화 열기만 이 상태를 푼다. */
export function clearConversationStage(): void {
  const bucket = getBucket();
  bucket.emptyStage = true;
  clearBucket(bucket);
}

export function isConversationStageEmpty(): boolean {
  return getBucket().emptyStage;
}

export function useConversationStageEmpty(): boolean {
  return useSyncExternalStore(subscribeConversationSurface, isConversationStageEmpty, () => false);
}

export function resumeConversationStage(): void {
  const bucket = getBucket();
  if (!bucket.emptyStage) return;
  bucket.emptyStage = false;
  emit();
}

/** `server`는 이 대화가 사는 머신이다. 생략하면 지금 대화의 머신에 연다. */
export function openConversationSurface(
  surfaceId: string,
  params: Readonly<Record<string, unknown>> = {},
  server: ServerStore | null = getConversationMachine(),
): boolean {
  moveConversation(server);
  const bucket = getBucket();
  bucket.emptyStage = false;
  bucket.origin = null;
  bucket.nonce += 1;
  bucket.selection = { surfaceId, params, nonce: bucket.nonce, server };
  emit();
  return true;
}

export function closeConversationSurface(surfaceId?: string): void {
  const bucket = getBucket();
  if (bucket.selection === null || (surfaceId !== undefined && bucket.selection.surfaceId !== surfaceId)) return;
  clearBucket(bucket);
}

function clearBucket(bucket: ConversationSurfaceBucket): void {
  bucket.origin = null;
  bucket.selection = null;
  emit();
}
