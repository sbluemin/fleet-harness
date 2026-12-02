import { useCallback, useSyncExternalStore } from "react";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { KeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { subscribeTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";

import { createServerSyncedValue, type ServerSyncedValue } from "../commander-tab/commander-server-sync.js";

/**
 * 사이드바에서 지휘관 목록이 펼쳐진 사령관 묶음 — 서버별 저장소(`server.storage`)에 기억해 새로고침·재시작·서버 전환 뒤에도 유지한다.
 * 사령관을 옮길 때마다(`noteCommanderNavigated`) 정해지고, 자기 대화가 서 있는 활성 사령관을 다시 누르면(`reselectCommander`) 접힌다.
 * 저장이 막히면 이번 화면에서만 기억한다.
 */
export const COMMANDER_EXPANSION_RETAIN_KEY = "workspace:commander-expansion";
const OPEN_KEY = "fleet-console.sidebar.commanderExpanded";
// 사령관별 접힘 아코디언이 쓰던 키 — 읽는 김에 지운다. 값은 따로 쓰지 않는다.
const LEGACY_SECTIONS_KEY = "fleet-console.sidebar.commanderSections.collapsed";
const KEEP_KEY = "fleet-console.commanderTab.keepExpanded";

// ── 펼침 유지(옵트인) — 정렬·접힘·배치와 같은 서버별 글로벌 설정이다 ──────────────────────────────────
// 서버별 저장소(`server.storage`)는 첫 그리기용 캐시로만 쓰고, 원천은 해당 서버의 settings.json(`general.commanderKeepExpanded`)이다.

function parseKeep(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function readKeepCache(storage: KeyValueStore | null): boolean {
  try {
    return (storage?.get(KEEP_KEY) ?? null) === "true";
  } catch {
    return false;
  }
}

function writeKeepCache(storage: KeyValueStore | null, next: boolean): void {
  try {
    storage?.set(KEEP_KEY, next ? "true" : "false");
  } catch {
    // 저장하지 못하면 이번 화면에서만 기억한다.
  }
}

function readOpen(storage: KeyValueStore | null): ReadonlySet<string> {
  try {
    if (!storage) return new Set();
    if (storage.get(LEGACY_SECTIONS_KEY) !== null) {
      storage.set(LEGACY_SECTIONS_KEY, null);
    }
    const raw = storage.get(OPEN_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

interface CommanderExpansionBucket {
  readonly server: ServerStore | null;
  readonly storage: KeyValueStore | null;
  readonly syncedKeep: ServerSyncedValue<boolean>;
  readonly unsubscribeKeep: () => void;
  open: ReadonlySet<string>;
}

const keepListeners = new Set<() => void>();
const openListeners = new Set<() => void>();
let activeServer: ServerStore | null = null;

function emitKeep(): void {
  for (const listener of [...keepListeners]) listener();
}

function emitOpen(): void {
  for (const listener of [...openListeners]) listener();
}

function createBucket(server: ServerStore | null): CommanderExpansionBucket {
  const storage = server?.storage ?? null;
  const syncedKeep = createServerSyncedValue<boolean>({
    field: "commanderKeepExpanded",
    server,
    isActive: () => server === activeServer,
    defaultValue: false,
    readCache: () => readKeepCache(storage),
    writeCache: (next) => writeKeepCache(storage, next),
    parseServerValue: parseKeep,
    equal: (left, right) => left === right,
    isDefault: (value) => !value,
  });
  const unsubscribeKeep = syncedKeep.subscribe(() => {
    if (server === activeServer) emitKeep();
  });
  return {
    server,
    storage,
    syncedKeep,
    unsubscribeKeep,
    open: readOpen(storage),
  };
}

function disposeBucket(bucket: CommanderExpansionBucket): void {
  bucket.unsubscribeKeep();
  bucket.syncedKeep.dispose();
  bucket.open = new Set();
}

const unboundBucket = createBucket(null);

function resolveBucket(target?: ServerStore | null): CommanderExpansionBucket {
  const server = target === undefined ? activeServer : target;
  if (!server) return unboundBucket;
  return server.retain(COMMANDER_EXPANSION_RETAIN_KEY, () => createBucket(server), disposeBucket);
}

subscribeTransitionalServer((nextStore) => {
  if (activeServer !== nextStore) {
    activeServer = nextStore;
    emitKeep();
    emitOpen();
  }
});

function subscribeKeep(listener: () => void): () => void {
  keepListeners.add(listener);
  return () => { keepListeners.delete(listener); };
}

function subscribeOpen(listener: () => void): () => void {
  openListeners.add(listener);
  return () => { openListeners.delete(listener); };
}

/** 동기 읽기 — 서버 값을 받기 전·실패 시에는 같은 서버 캐시(기본 꺼짐)를 돌려준다. */
export function readCommanderKeepExpanded(server?: ServerStore | null): boolean {
  return resolveBucket(server).syncedKeep.get();
}

export function setCommanderKeepExpanded(next: boolean, server?: ServerStore | null): void {
  resolveBucket(server).syncedKeep.set(next);
}

export function useCommanderKeepExpanded(): boolean {
  const contextServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => resolveBucket(contextServer ?? undefined).syncedKeep.get(),
    [contextServer],
  );
  return useSyncExternalStore(subscribeKeep, getSnapshot, getSnapshot);
}

// ── 펼침 묶음 ──────────────────────────────────────────────────────────────────────────────────────

function commitOpen(bucket: CommanderExpansionBucket, next: ReadonlySet<string>): void {
  if (next.size === bucket.open.size && [...next].every((id) => bucket.open.has(id))) return;
  bucket.open = next;
  try {
    bucket.storage?.set(OPEN_KEY, JSON.stringify([...next]));
  } catch {
    // 저장하지 못하면 이번 화면에서만 기억한다.
  }
  if (bucket.server === activeServer) emitOpen();
}

/**
 * 활성 사령관이 바뀌었다(이동). 펼침 유지가 켜져 있으면 이동한 사령관을 묶음에 더하고 나머지는 그대로 둔다.
 * 꺼져 있으면 이동한 사령관만 펼친다. 이미 그 묶음이면 바뀌는 것이 없다.
 */
export function noteCommanderNavigated(
  commodoreId: string,
  keepExpanded: boolean,
  server?: ServerStore | null,
): void {
  const bucket = resolveBucket(server);
  commitOpen(bucket, keepExpanded ? new Set([...bucket.open, commodoreId]) : new Set([commodoreId]));
}

/**
 * 자기 대화가 서 있는 활성 사령관을 한 번 더 눌렀다. 펼침 유지가 켜져 있으면 그 사령관만 접고(접혀 있으면 다시 펼친다 — 활성인데 열 길이 없는
 * 막다른 상태를 만들지 않는다), 꺼져 있으면 접지 않는다. 지휘관 대화를 보다가 머리를 눌러 돌아오는 이동은 부르는 쪽이 먼저 걸러 펼침을 둔다.
 */
export function reselectCommander(
  commodoreId: string,
  keepExpanded: boolean,
  server?: ServerStore | null,
): void {
  const bucket = resolveBucket(server);
  if (!keepExpanded) {
    if (!bucket.open.has(commodoreId)) commitOpen(bucket, new Set([commodoreId]));
    return;
  }
  const next = new Set(bucket.open);
  if (next.has(commodoreId)) next.delete(commodoreId);
  else next.add(commodoreId);
  commitOpen(bucket, next);
}

/** 그 사령관의 목록을 펼친다 — 다른 사령관은 건드리지 않는다. 목록을 왼쪽으로 옮겼을 때 옮겨 간 목록이 바로 보이게 한다. */
export function ensureCommanderExpanded(commodoreId: string, server?: ServerStore | null): void {
  const bucket = resolveBucket(server);
  if (bucket.open.has(commodoreId)) return;
  commitOpen(bucket, new Set([...bucket.open, commodoreId]));
}

export function readCommanderExpanded(server?: ServerStore | null): ReadonlySet<string> {
  return resolveBucket(server).open;
}

export function useCommanderExpanded(): ReadonlySet<string> {
  const contextServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => resolveBucket(contextServer ?? undefined).open,
    [contextServer],
  );
  return useSyncExternalStore(subscribeOpen, getSnapshot, getSnapshot);
}
