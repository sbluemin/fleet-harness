/**
 * 채팅 컴포저 수신함 — 다른 패널(Objective Browser)이 "이 Objective 의 입력창에 이 이미지를 붙여넣어 달라"고
 * 맡기는 자리. 컴포저는 마운트되어 있으면 즉시 꺼내 붙여넣기와 같은 길(업로드 → 칩)로 세우고, 접혀 있으면
 * 다음 마운트에서 꺼낸다. 대화 중심 화면의 그룹 입력창처럼 그 Objective 의 입력을 대신 받는 입력창은 `claimComposerInbox`
 * 로 자리를 쥔다. 보내는 일은 하지 않는다 — 발사는 언제나 사람의 Enter 다.
 */

import { createServerBucket } from "../../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../../core/client/src/runtime/server-store.js";

export const COMPOSER_INBOX_RETAIN_KEY = "execution:composer-inbox";

export interface ComposerInboxEntry {
  readonly files: readonly File[];
}

interface ComposerInboxBucket {
  readonly pending: Map<string, ComposerInboxEntry[]>;
  readonly listeners: Map<string, Set<() => void>>;
  readonly claims: Map<string, Array<(entry: ComposerInboxEntry) => void>>;
}

function createBucket(): ComposerInboxBucket {
  return {
    pending: new Map(),
    listeners: new Map(),
    claims: new Map(),
  };
}

function disposeBucket(bucket: ComposerInboxBucket): void {
  bucket.pending.clear();
  bucket.listeners.clear();
  bucket.claims.clear();
}

const composerInboxBucket = createServerBucket<ComposerInboxBucket>({
  key: COMPOSER_INBOX_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(targetStore?: ServerStore | null): ComposerInboxBucket {
  return composerInboxBucket.current(targetStore);
}

export function pushComposerInbox(objectiveId: string, entry: ComposerInboxEntry, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  // 이 Objective 의 입력창 자리를 다른 입력창이 쥐고 있으면(대화 중심 화면의 그룹 입력창) 그쪽이 받는다 — 주차된 원장 채팅의
  // 컴포저는 화면에 없으므로 거기에 쌓지 않는다.
  const stack = bucket.claims.get(objectiveId);
  const claim = stack?.[stack.length - 1];
  if (claim) { claim(entry); return; }
  const queue = bucket.pending.get(objectiveId) ?? [];
  queue.push(entry);
  bucket.pending.set(objectiveId, queue);
  for (const listener of [...(bucket.listeners.get(objectiveId) ?? [])]) listener();
}

export function drainComposerInbox(objectiveId: string, targetStore?: ServerStore | null): ComposerInboxEntry[] {
  const bucket = getBucket(targetStore);
  const queue = bucket.pending.get(objectiveId) ?? [];
  bucket.pending.delete(objectiveId);
  return queue;
}

export function clearComposerInbox(objectiveId: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.pending.delete(objectiveId);
}

export function pruneComposerInbox(liveObjectiveIds: ReadonlySet<string>, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  for (const id of [...bucket.pending.keys()]) {
    if (!liveObjectiveIds.has(id)) bucket.pending.delete(id);
  }
}

export function subscribeComposerInbox(objectiveId: string, listener: () => void, targetStore?: ServerStore | null): () => void {
  const bucket = getBucket(targetStore);
  const set = bucket.listeners.get(objectiveId) ?? new Set<() => void>();
  set.add(listener);
  bucket.listeners.set(objectiveId, set);
  return () => { set.delete(listener); if (set.size === 0) bucket.listeners.delete(objectiveId); };
}

/**
 * 이 Objective 의 입력창 자리를 쥔다 — 쥔 동안 맡겨진 첨부는 줄을 서지 않고 곧장 `receive` 로 간다(나중에 쥔 쪽이 먼저다).
 * 쥘 때 이미 쌓여 있던 것도 꺼내 준다. 돌려준 함수로 놓는다.
 */
export function claimComposerInbox(
  objectiveId: string,
  receive: (entry: ComposerInboxEntry) => void,
  targetStore?: ServerStore | null,
): () => void {
  const bucket = getBucket(targetStore);
  const stack = bucket.claims.get(objectiveId) ?? [];
  stack.push(receive);
  bucket.claims.set(objectiveId, stack);
  for (const entry of drainComposerInbox(objectiveId, targetStore)) receive(entry);
  return () => {
    const index = stack.lastIndexOf(receive);
    if (index >= 0) stack.splice(index, 1);
    if (stack.length === 0 && bucket.claims.get(objectiveId) === stack) bucket.claims.delete(objectiveId);
  };
}
