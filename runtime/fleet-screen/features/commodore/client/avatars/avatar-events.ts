import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { AVATARS_API_PATH, fallbackMongleBase, MAX_AVATAR_CLAIMS, pickMongleBase, sanitizeAvatarBook, type AvatarBook, type MongleLook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { subscribeLiveConsoleReconnect } from "../../../../core/client/src/integration/objective-records-sse.js";
import { getFleetMachines, requestTo } from "../../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { refreshServerAttentionRoster } from "../../../../core/client/src/runtime/server-attention.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import { isMonitoringReadOnlyError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 몽글 아바타 책의 브라우저 쪽 — 머신마다 한 권이고, 그 머신의 서버가 단일 진실이다.
 * 책이 아직 없거나(불러오는 중) 읽을 수 없거나 쓰기 권한이 없는 접속이면 키에서 정한 베이스(`fallbackMongleBase`)를 그리고
 * 아무것도 저장하지 않는다.
 */

const RELOAD_AFTER_MS = 60_000;

interface AvatarBucket {
  book: AvatarBook | null;
  loadedAt: number;
  loading: Promise<void> | null;
  reloadAfterLoading: boolean;
  /** 쓰기가 거절된 접속(읽기 전용 원격 등)은 이번 페이지 수명 동안 배정을 다시 시도하지 않는다. */
  claimsRefused: boolean;
  writeChain: Promise<unknown>;
  readonly pendingClaims: Set<string>;
  /** 서버 `canWrite`가 거절한 키(삭제 진행·종료 사령관 등) — 같은 서버 연결에서 배정 PUT을 되풀이하지 않는다. */
  readonly refusedClaimKeys: Set<string>;
}

const buckets = createServerBucket<AvatarBucket>({
  key: "commodore:avatar-book",
  create: () => ({
    book: null, loadedAt: 0, loading: null, reloadAfterLoading: false,
    claimsRefused: false, writeChain: Promise.resolve(), pendingClaims: new Set(), refusedClaimKeys: new Set(),
  }),
});
const listeners = new Set<() => void>();
let stopReconnect: (() => void) | null = null;
let documentBound = false;

function publish(server: ServerStore, next: AvatarBook): void {
  const bucket = buckets.of(server);
  bucket.book = next;
  bucket.loadedAt = Date.now();
  for (const listener of [...listeners]) listener();
}

function bindDocument(): void {
  if (documentBound || typeof document === "undefined") return;
  documentBound = true;
  // 다른 기기·창이 바꾼 것은 사건으로 오지 않는다 — 다시 보일 때 오래됐으면 새로 읽는다.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const server of getFleetMachines()) if (Date.now() - buckets.of(server).loadedAt > RELOAD_AFTER_MS) void load(server, true);
  });
}

async function readBook(response: Response): Promise<AvatarBook | null> {
  if (!response.ok) return null;
  try {
    const payload = await response.json() as { avatars?: unknown };
    return sanitizeAvatarBook(payload?.avatars);
  } catch {
    return null;
  }
}

function load(server: ServerStore | null, force = false): Promise<void> {
  bindDocument();
  if (!server || !isServerBootAuthorized(server)) return Promise.resolve();
  const bucket = buckets.of(server);
  if (bucket.loading) {
    // 연결 복귀 신호가 진행 중인 옛 요청과 겹치면 끝난 뒤 한 번 더 읽는다.
    if (force) bucket.reloadAfterLoading = true;
    return bucket.loading;
  }
  if (bucket.book && !force) return Promise.resolve();
  const task = (async () => {
    try {
      const next = await readBook(await requestTo(server, AVATARS_API_PATH, { headers: { Accept: "application/json" } }));
      if (next) publish(server, next);
    } catch {
      // 읽지 못하면 키에서 정한 베이스로 그린다 — 다음 표시 때 다시 읽는다.
    } finally {
      bucket.loading = null;
      if (bucket.reloadAfterLoading) {
        bucket.reloadAfterLoading = false;
        void load(server, true);
      }
    }
  })();
  bucket.loading = task;
  return task;
}

/** 진행 중인 읽기와 쓰기가 끝난 뒤 그 머신의 책을 다시 읽는다. */
export async function refreshAvatarBook(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  await bucket.loading;
  await bucket.writeChain;
  await load(server, true);
}

/** 어느 머신의 책이든 바뀌면 부른다. */
export function subscribeAvatarBooks(listener: () => void): () => void {
  listeners.add(listener);
  stopReconnect ??= subscribeLiveConsoleReconnect((server) => { void load(server, true); });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopReconnect?.();
    stopReconnect = null;
  };
}

/** 그 머신에서 마지막으로 받은 책. */
export const avatarBookOf = (server: ServerStore | null): AvatarBook | null => buckets.of(server).book;
export const loadAvatarBookOf = (server: ServerStore): Promise<void> => load(server);

/** 이어지지 않은 머신의 줄처럼 책 대신 명부의 얼굴로 서게 한다. */
export const AvatarBookScope = createContext<AvatarBook | null>(null);

/** 가장 가까운 `MachineScope`의 책. 아직 못 읽었으면 null 이고, 읽기를 시작한다. */
export function useAvatarBook(): AvatarBook | null {
  const scoped = useContext(AvatarBookScope);
  const server = useMachine();
  const read = () => avatarBookOf(server);
  const current = useSyncExternalStore(subscribeAvatarBooks, read, read);
  useEffect(() => { void load(server); }, [server]);
  return scoped ?? current;
}

/** 그릴 모습. 저장값이 없으면 키에서 정한 베이스와 원래 색이다(저장하지 않는다). */
export interface ResolvedMongleLook {
  readonly base: number;
  readonly tone: IdentityTone | null;
  /** 처음 뽑힌 베이스. 저장값이 없으면 지금 베이스다. */
  readonly origin: number;
  /** 저장소에 있는 값인가. */
  readonly stored: boolean;
}

export function resolveMongleLook(current: AvatarBook | null, key: string): ResolvedMongleLook {
  const look: MongleLook | undefined = current?.[key];
  if (look) return { ...look, stored: true };
  const base = fallbackMongleBase(key);
  return { base, tone: null, origin: base, stored: false };
}

/** 이 책에 없는 얼굴은 다른 머신의 사령관일 수 있다. 키는 함대에서 겹치지 않는다. */
export function withOtherBooks(current: AvatarBook | null, key: string): AvatarBook | null {
  if (!current || current[key]) return current;
  return getFleetMachines().map(avatarBookOf).find((other) => other?.[key]) ?? current;
}

export function useMongleLook(key: string): ResolvedMongleLook {
  const current = useAvatarBook();
  const read = () => withOtherBooks(current, key);
  return resolveMongleLook(useSyncExternalStore(subscribeAvatarBooks, read, read), key);
}

function enqueue<T>(server: ServerStore | null, task: () => Promise<T>): Promise<T> {
  const bucket = buckets.of(server);
  const run = bucket.writeChain.then(task, task);
  bucket.writeChain = run.catch(() => undefined);
  return run;
}

async function write(server: ServerStore, body: unknown): Promise<AvatarBook | null> {
  const bucket = buckets.of(server);
  let response: Response;
  try {
    response = await requestTo(server, AVATARS_API_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (isMonitoringReadOnlyError(error)) bucket.claimsRefused = true;
    throw error;
  }
  if (response.status === 401 || response.status === 403) bucket.claimsRefused = true;
  const next = await readBook(response);
  if (next) publish(server, next);
  // 얼굴이 바뀐 것은 사건으로 오지 않는다. 명부도 새 얼굴을 알아야 이 머신이 끊긴 뒤 줄의 얼굴이 되돌아가지 않는다.
  if (next) refreshServerAttentionRoster(server);
  return next;
}

/**
 * 아직 모습이 없는 키에 베이스를 뽑아 저장한다. 묶음 하나(같은 Theater 의 사령관·지휘관, 같은 목표의 구성원)는 순서대로 뽑고,
 * 이미 저장된 형제와 이번에 먼저 뽑힌 형제의 베이스는 피한다. 서버는 비어 있는 키만 받으므로 두 창이 동시에 뽑아도 먼저 닿은 쪽이 남는다.
 */
export function claimMongleLooks(groups: readonly (readonly string[])[], server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (!server || bucket.claimsRefused) return Promise.resolve();
  return enqueue(server, async () => {
    await load(server);
    const { book } = bucket;
    if (!book || bucket.claimsRefused) return;
    const entries: { key: string; base: number }[] = [];
    for (const group of groups) {
      const taken = new Set<number>();
      for (const key of group) {
        const stored = book[key];
        if (stored) taken.add(stored.base);
      }
      for (const key of group) {
        if (book[key] || bucket.pendingClaims.has(key) || bucket.refusedClaimKeys.has(key) || entries.length >= MAX_AVATAR_CLAIMS) continue;
        const base = pickMongleBase(taken);
        taken.add(base);
        entries.push({ key, base });
      }
    }
    if (entries.length === 0) return;
    for (const entry of entries) bucket.pendingClaims.add(entry.key);
    try {
      const next = await write(server, { mode: "claim", entries });
      if (next) for (const entry of entries) if (!next[entry.key]) bucket.refusedClaimKeys.add(entry.key);
    } catch {
      // 저장하지 못하면 키에서 정한 베이스로 그린다 — 다음 표시 때 다시 뽑는다.
    } finally {
      for (const entry of entries) bucket.pendingClaims.delete(entry.key);
    }
  });
}

/** 편집기의 「적용」 — 그 머신의 책에서 베이스와 색을 덮어쓴다. 처음 뽑힌 베이스(origin)는 서버가 지킨다. */
export function setMongleLook(key: string, base: number, tone: IdentityTone | null, server: ServerStore | null): Promise<boolean> {
  return enqueue(server, async () => {
    try {
      const next = server && await write(server, { mode: "set", key, base, tone });
      return !!next && next[key]?.base === base && (next[key]?.tone ?? null) === tone;
    } catch {
      return false;
    }
  });
}

/** 형제가 쓰지 않은 베이스 하나 — 편집기의 「다시 뽑기」. 저장하지 않는다. */
export function drawMongleBase(current: AvatarBook | null, siblingKeys: readonly string[], exclude: number): number {
  const taken = new Set<number>([exclude]);
  for (const key of siblingKeys) {
    const look = current?.[key];
    taken.add(look ? look.base : fallbackMongleBase(key));
  }
  return pickMongleBase(taken);
}
