import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { AVATARS_API_PATH, fallbackMongleBase, MAX_AVATAR_CLAIMS, pickMongleBase, sanitizeAvatarBook, type AvatarBook, type MongleLook } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { subscribeConsoleReconnect } from "../../../../core/client/src/integration/objective-records-sse.js";
import { refreshServerAttentionRoster } from "../../../../core/client/src/runtime/server-attention.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { getActiveServer, getBoundActiveServerAccess, requestServer, subscribeActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { isMonitoringReadOnlyError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../../core/client/src/runtime/store-classification.js";

/**
 * 몽글 아바타 책의 브라우저 쪽 — 서버가 단일 진실이다.
 *
 * 호스트와 내장 플러그인 번들은 이 모듈의 사본을 따로 가질 수 있다. 사본끼리는 모듈 상태를 나누지 않고, 서버 응답을 받은 사본이
 * 문서에 `fleet-console:avatars` 사건으로 책을 알리면 다른 사본이 그 책으로 갈아탄다. 책이 아직 없거나(불러오는 중) 읽을 수 없거나
 * 쓰기 권한이 없는 접속이면 키에서 정한 베이스(`fallbackMongleBase`)를 그리고 아무것도 저장하지 않는다.
 */

const BOOK_EVENT = "fleet-console:avatars";
const RELOAD_AFTER_MS = 60_000;

interface LoadingAvatarMeta {
  readonly generation: number;
  readonly originStore: ServerStore | null;
  readonly startedOpen: boolean;
}

let book: AvatarBook | null = null;
let loadedAt = 0;
let loading: Promise<void> | null = null;
let loadingMeta: LoadingAvatarMeta | null = null;
let reloadAfterLoading = false;
/** 쓰기가 거절된 접속(읽기 전용 원격 등)은 이번 페이지 수명 동안 배정을 다시 시도하지 않는다. */
let claimsRefused = false;
let writeChain: Promise<unknown> = Promise.resolve();
const pendingClaims = new Set<string>();
/** 서버 `canWrite`가 거절한 키(삭제 진행·종료 사령관 등) — 같은 서버 연결에서 배정 PUT을 되풀이하지 않는다. */
const refusedClaimKeys = new Set<string>();
const listeners = new Set<() => void>();
let stopReconnect: (() => void) | null = null;
let documentBound = false;
let switchGeneration = 0;
let pendingSwitchReconnect = false;
let loadedOpenInSwitch = false;

/** 서버마다 마지막으로 받은 책. 돌아오면 다시 받기 전에 먼저 그린다. */
const lastBooks = new WeakMap<ServerStore, AvatarBook>();

function publish(next: AvatarBook, announce: boolean): void {
  book = next;
  const server = getActiveServer();
  if (server) lastBooks.set(server, next);
  loadedAt = Date.now();
  for (const listener of listeners) listener();
  if (announce && typeof document !== "undefined") document.dispatchEvent(new CustomEvent(BOOK_EVENT, { detail: next }));
}

registerConnectionSwitchReset("commodore:avatar-book", () => {
  switchGeneration += 1;
  pendingSwitchReconnect = true;
  loadedOpenInSwitch = false;
  const capturedGeneration = switchGeneration;
  queueMicrotask(() => {
    // unmount 뒤 정리 초기화처럼 활성 서버 없이 끝난 경우는 전환 재연결 합류를 남기지 않는다.
    if (capturedGeneration === switchGeneration && getActiveServer() === null) {
      pendingSwitchReconnect = false;
    }
  });
  book = null;
  loadedAt = 0;
  loading = null;
  loadingMeta = null;
  reloadAfterLoading = false;
  claimsRefused = false;
  pendingClaims.clear();
  refusedClaimKeys.clear();
  writeChain = Promise.resolve();
  for (const listener of listeners) listener();
});

subscribeActiveServer((server) => {
  const kept = server ? lastBooks.get(server) : undefined;
  if (!kept || book) return;
  book = kept;
  for (const listener of listeners) listener();
});

function bindDocument(): void {
  if (documentBound || typeof document === "undefined") return;
  documentBound = true;
  document.addEventListener(BOOK_EVENT, (event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (detail === book) return;
    publish(sanitizeAvatarBook(detail), false);
  });
  // 다른 기기·창이 바꾼 것은 사건으로 오지 않는다 — 다시 보일 때 오래됐으면 새로 읽는다.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - loadedAt > RELOAD_AFTER_MS) void load(true);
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

function load(force = false): Promise<void> {
  bindDocument();
  const originStore = getActiveServer();
  if (originStore !== null && !isServerBootAuthorized(originStore)) return Promise.resolve();
  if (loading) {
    // 연결 복귀·전환 중 재조회 신호가 진행 중인 옛 요청과 겹치면 끝난 뒤 한 번 더 읽는다.
    if (force) reloadAfterLoading = true;
    return loading;
  }
  if (book && !force) return Promise.resolve();
  const capturedGeneration = switchGeneration;
  const startedOpen = originStore === null || originStore.connection.status.get() === "open";
  let task: Promise<void> | null = null;
  task = (async () => {
    try {
      const next = await readBook(await requestServer(AVATARS_API_PATH, { headers: { Accept: "application/json" } }, originStore));
      if (next && capturedGeneration === switchGeneration && originStore === getActiveServer()) {
        if (startedOpen && pendingSwitchReconnect) loadedOpenInSwitch = true;
        publish(next, true);
      }
    } catch {
      // 읽지 못하면 키에서 정한 베이스로 그린다 — 다음 표시 때 다시 읽는다.
    } finally {
      if (loading === task) {
        loading = null;
        loadingMeta = null;
        if (reloadAfterLoading && capturedGeneration === switchGeneration && originStore === getActiveServer()) {
          reloadAfterLoading = false;
          void load(true);
        }
      }
    }
  })();
  loading = task;
  loadingMeta = { generation: capturedGeneration, originStore, startedOpen };
  return task;
}

export async function refreshAvatarBook(): Promise<void> {
  await loading;
  await writeChain.catch(() => undefined);
  await load(true);
}

function handleConsoleReconnect(): void {
  const coalescingSwitch = pendingSwitchReconnect;
  pendingSwitchReconnect = false;
  const skipLoaded = coalescingSwitch && loadedOpenInSwitch;
  loadedOpenInSwitch = false;
  if (listeners.size === 0 || skipLoaded) return;
  const activeStore = getActiveServer();
  // 페인트 전 리마운트가 같은 전환 세대에서 이미 연 요청에는 합류만 하고 중복 재조회를 예약하지 않는다.
  if (coalescingSwitch && loading && loadingMeta && loadingMeta.generation === switchGeneration && loadingMeta.originStore === activeStore && loadingMeta.startedOpen) {
    return;
  }
  void load(true);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // 전환 reset이 book을 비우므로 언마운트되지 않는 소비자를 위해 재연결 알림에서 다시 읽는다.
  if (stopReconnect === null) {
    stopReconnect = subscribeConsoleReconnect(handleConsoleReconnect);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stopReconnect !== null) {
      stopReconnect();
      stopReconnect = null;
    }
  };
}

const getBook = () => book;

/** 그 서버에서 마지막으로 받은 책. 화면이 옮겨 가는 사이에도 비지 않는다. */
export const avatarBookOf = (server: ServerStore): AvatarBook | null => lastBooks.get(server) ?? null;
export const subscribeAvatarBooks = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function keepOther(server: ServerStore, next: AvatarBook): void {
  // 읽는 사이 화면이 그 머신으로 옮겨 갔으면 화면의 책은 스스로 읽는다.
  if (server === getActiveServer()) return;
  lastBooks.set(server, next);
  for (const listener of listeners) listener();
}

/** 보고 있지 않은 머신의 책을 한 번 읽어 둔다. 화면의 책은 바꾸지 않는다. */
export async function loadAvatarBookOf(server: ServerStore): Promise<void> {
  if (server === getActiveServer() || !isServerBootAuthorized(server)) return;
  try {
    const next = await readBook(await server.request(AVATARS_API_PATH, { headers: { Accept: "application/json" } }));
    if (next) keepOther(server, next);
  } catch {
    // 읽지 못하면 명부의 얼굴로 그린다.
  }
}

/** 다른 머신의 줄이 그 머신의 얼굴로 서게 한다. 없으면 화면의 서버의 책을 읽는다. */
export const AvatarBookScope = createContext<AvatarBook | null>(null);

/** 지금 아는 책. 아직 못 읽었으면 null 이고, 읽기를 시작한다. */
export function useAvatarBook(): AvatarBook | null {
  const scoped = useContext(AvatarBookScope);
  const current = useSyncExternalStore(subscribe, getBook, getBook);
  useEffect(() => { void load(); }, []);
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

/** 화면의 책에 없는 얼굴은 다른 머신의 사령관일 수 있다. 키는 콘솔을 넘어 겹치지 않는다. */
export function withOtherBooks(current: AvatarBook | null, key: string): AvatarBook | null {
  if (!current || current[key]) return current;
  return getBoundActiveServerAccess().all().map(avatarBookOf).find((other) => other?.[key]) ?? current;
}

export function useMongleLook(key: string): ResolvedMongleLook {
  const current = useAvatarBook();
  const read = () => withOtherBooks(current, key);
  return resolveMongleLook(useSyncExternalStore(subscribeAvatarBooks, read, read), key);
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task);
  writeChain = run.catch(() => undefined);
  return run;
}

async function write(body: unknown): Promise<AvatarBook | null> {
  const capturedGeneration = switchGeneration;
  const originStore = getActiveServer();
  let response: Response;
  try {
    response = await requestServer(AVATARS_API_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }, originStore);
  } catch (error) {
    if (capturedGeneration === switchGeneration && originStore === getActiveServer() && isMonitoringReadOnlyError(error)) claimsRefused = true;
    throw error;
  }
  if (capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return null;
  if (response.status === 401 || response.status === 403) claimsRefused = true;
  const next = await readBook(response);
  if (next && capturedGeneration === switchGeneration && originStore === getActiveServer()) publish(next, true);
  // 얼굴이 바뀐 것은 사건으로 오지 않는다. 명부도 새 얼굴을 알아야 이 서버를 떠날 때 줄의 얼굴이 되돌아가지 않는다.
  if (next && originStore) refreshServerAttentionRoster(originStore);
  return next;
}

/**
 * 아직 모습이 없는 키에 베이스를 뽑아 저장한다. 묶음 하나(같은 Theater 의 사령관·지휘관, 같은 목표의 구성원)는 순서대로 뽑고,
 * 이미 저장된 형제와 이번에 먼저 뽑힌 형제의 베이스는 피한다. 서버는 비어 있는 키만 받으므로 두 창이 동시에 뽑아도 먼저 닿은 쪽이 남는다.
 */
export function claimMongleLooks(groups: readonly (readonly string[])[]): Promise<void> {
  if (claimsRefused) return Promise.resolve();
  const capturedGeneration = switchGeneration;
  const originStore = getActiveServer();
  return enqueue(async () => {
    if (capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    await load();
    if (!book || claimsRefused || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    const entries: { key: string; base: number }[] = [];
    for (const group of groups) {
      const taken = new Set<number>();
      for (const key of group) {
        const stored = book[key];
        if (stored) taken.add(stored.base);
      }
      for (const key of group) {
        if (book[key] || pendingClaims.has(key) || refusedClaimKeys.has(key) || entries.length >= MAX_AVATAR_CLAIMS) continue;
        const base = pickMongleBase(taken);
        taken.add(base);
        entries.push({ key, base });
      }
    }
    if (entries.length === 0) return;
    for (const entry of entries) pendingClaims.add(entry.key);
    try {
      const next = await write({ mode: "claim", entries });
      if (next && capturedGeneration === switchGeneration && originStore === getActiveServer()) {
        for (const entry of entries) {
          if (!next[entry.key]) refusedClaimKeys.add(entry.key);
        }
      }
    } catch {
      // 저장하지 못하면 키에서 정한 베이스로 그린다 — 다음 표시 때 다시 뽑는다.
    } finally {
      for (const entry of entries) pendingClaims.delete(entry.key);
    }
  });
}

async function writeOther(server: ServerStore, body: unknown): Promise<AvatarBook | null> {
  const next = await readBook(await server.request(AVATARS_API_PATH, {
    method: "PUT", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body),
  }));
  if (next) keepOther(server, next);
  refreshServerAttentionRoster(server);
  return next;
}

/** 편집기의 「적용」 — 베이스와 색을 덮어쓴다. 처음 뽑힌 베이스(origin)는 서버가 지킨다. `server`를 주면 그 머신의 책에 쓴다. */
export function setMongleLook(key: string, base: number, tone: IdentityTone | null, server?: ServerStore | null): Promise<boolean> {
  const body = { mode: "set", key, base, tone };
  return enqueue(async () => {
    try {
      const next = server && server !== getActiveServer() ? await writeOther(server, body) : await write(body);
      return next !== null && next[key]?.base === base && (next[key]?.tone ?? null) === tone;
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
