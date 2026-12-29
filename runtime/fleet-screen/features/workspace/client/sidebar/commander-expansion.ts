import { useCallback, useSyncExternalStore } from "react";
import type { KeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 사이드바에서 지휘관 목록이 펼쳐진 사령관 묶음 — 서버별 저장소(`server.storage`)에 기억해 새로고침·재시작·서버 전환 뒤에도 유지한다.
 * 다른 사령관으로 옮겨도 이미 펼친 목록은 유지하고(`noteCommanderNavigated`), 자기 대화가 서 있는 활성 사령관을 다시 누르면(`reselectCommander`) 그 사령관만 접거나 펼친다.
 * 저장이 막히면 이번 화면에서만 기억한다.
 */
export const COMMANDER_EXPANSION_RETAIN_KEY = "workspace:commander-expansion";
const OPEN_KEY = "fleet-console.sidebar.commanderExpanded";
// 사령관별 접힘 아코디언이 쓰던 키 — 읽는 김에 지운다. 값은 따로 쓰지 않는다.
const LEGACY_SECTIONS_KEY = "fleet-console.sidebar.commanderSections.collapsed";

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
  open: ReadonlySet<string>;
}

const openListeners = new Set<() => void>();

function emitOpen(): void {
  for (const listener of [...openListeners]) listener();
}

function createBucket(server: ServerStore | null): CommanderExpansionBucket {
  const storage = server?.storage ?? null;
  return {
    server,
    storage,
    open: readOpen(storage),
  };
}

function disposeBucket(bucket: CommanderExpansionBucket): void {
  bucket.open = new Set();
}

const commanderExpansionBucket = createServerBucket<CommanderExpansionBucket>({
  key: COMMANDER_EXPANSION_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function resolveBucket(target?: ServerStore | null): CommanderExpansionBucket {
  return commanderExpansionBucket.current(target);
}

commanderExpansionBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason !== "initial" && previousStore !== nextStore) {
    emitOpen();
  }
});

function subscribeOpen(listener: () => void): () => void {
  openListeners.add(listener);
  return () => { openListeners.delete(listener); };
}

function commitOpen(bucket: CommanderExpansionBucket, next: ReadonlySet<string>): void {
  if (next.size === bucket.open.size && [...next].every((id) => bucket.open.has(id))) return;
  bucket.open = next;
  try {
    bucket.storage?.set(OPEN_KEY, JSON.stringify([...next]));
  } catch {
    // 저장하지 못하면 이번 화면에서만 기억한다.
  }
  emitOpen();
}

/**
 * 활성 사령관이 바뀌었다(이동). 이동한 사령관을 묶음에 더하고 이미 펼친 다른 사령관은 유지한다.
 */
export function noteCommanderNavigated(
  commodoreId: string,
  server?: ServerStore | null,
): void {
  const bucket = resolveBucket(server);
  if (bucket.open.has(commodoreId)) return;
  commitOpen(bucket, new Set([...bucket.open, commodoreId]));
}

/**
 * 자기 대화가 서 있는 활성 사령관을 한 번 더 눌렀다. 그 사령관만 접고, 접혀 있으면 다시 펼친다.
 * 지휘관 대화를 보다가 머리를 눌러 돌아오는 이동은 부르는 쪽이 먼저 걸러 펼침을 둔다.
 */
export function reselectCommander(
  commodoreId: string,
  server?: ServerStore | null,
): void {
  const bucket = resolveBucket(server);
  const next = new Set(bucket.open);
  if (next.has(commodoreId)) next.delete(commodoreId);
  else next.add(commodoreId);
  commitOpen(bucket, next);
}

/** 그 사령관의 목록을 펼친다 — 다른 사령관은 건드리지 않는다. */
export function ensureCommanderExpanded(commodoreId: string, server?: ServerStore | null): void {
  const bucket = resolveBucket(server);
  if (bucket.open.has(commodoreId)) return;
  commitOpen(bucket, new Set([...bucket.open, commodoreId]));
}

export function readCommanderExpanded(server?: ServerStore | null): ReadonlySet<string> {
  return resolveBucket(server).open;
}

/** `server` 를 주면 화면의 서버가 아니어도 그 서버에서 펼쳐 둔 목록을 읽는다. */
export function useCommanderExpanded(server?: ServerStore | null): ReadonlySet<string> {
  const active = commanderExpansionBucket.useActive();
  const bucket = server ? commanderExpansionBucket.forServer(server) : active;
  const getSnapshot = useCallback(
    () => bucket.open,
    [bucket],
  );
  return useSyncExternalStore(subscribeOpen, getSnapshot, getSnapshot);
}
