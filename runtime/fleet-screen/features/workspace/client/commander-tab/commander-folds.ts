import { useCallback, useSyncExternalStore } from "react";
import type { KeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import { createServerBucket, getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

import { createServerSyncedValue, type ServerSyncedValue } from "./commander-server-sync.js";

/** 시작 전·완료 구역의 접힘 — 데스크톱 통합 목록의 settled 구역도 같은 서버별 저장소에 둔다. */
export type CommanderFold = "fresh" | "done" | "settled";

type FoldMap = Readonly<Record<CommanderFold, boolean>>;

export const COMMANDER_FOLDS_RETAIN_KEY = "workspace:commander-folds";
// 서버별 저장소(`server.storage`)는 첫 그리기용 캐시로만 쓰고, 원천은 해당 서버의 settings.json(`general.commanderFolds`)이다.
const FOLD_KEY = "fleet-console.commanderTab.folds";
const OPEN: FoldMap = { fresh: false, done: false, settled: false };

/** 서버·캐시값을 읽는다. 형태가 틀리면 null이다. */
function parseFolds(value: unknown): FoldMap | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const candidate = value as Partial<Record<CommanderFold, boolean>>;
  const fresh = candidate.fresh;
  const done = candidate.done;
  const settled = candidate.settled;
  if (typeof fresh !== "boolean" || typeof done !== "boolean" || typeof settled !== "boolean") return null;
  return { fresh, done, settled };
}

function equalFolds(left: FoldMap, right: FoldMap): boolean {
  return left.fresh === right.fresh && left.done === right.done && left.settled === right.settled;
}

function readCache(storage: KeyValueStore | null): FoldMap {
  try {
    const raw = storage?.get(FOLD_KEY) ?? null;
    if (raw === null) return OPEN;
    return parseFolds(JSON.parse(raw)) ?? OPEN;
  } catch {
    return OPEN;
  }
}

function writeCache(storage: KeyValueStore | null, next: FoldMap): void {
  try {
    storage?.set(FOLD_KEY, JSON.stringify(next));
  } catch {
    // 저장하지 못하면 이번 화면에서만 기억한다.
  }
}

interface CommanderFoldsBucket {
  readonly synced: ServerSyncedValue<FoldMap>;
  readonly unsubscribe: () => void;
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function createBucket(server: ServerStore | null): CommanderFoldsBucket {
  const storage = server?.storage ?? null;
  const synced = createServerSyncedValue({
    field: "commanderFolds",
    server,
    defaultValue: OPEN,
    readCache: () => readCache(storage),
    writeCache: (next) => writeCache(storage, next),
    parseServerValue: parseFolds,
    equal: equalFolds,
    isDefault: (value) => equalFolds(value, OPEN),
  });
  const unsubscribe = synced.subscribe(() => {
    if (server === getActiveServer()) emit();
  });
  return { synced, unsubscribe };
}

function disposeBucket(bucket: CommanderFoldsBucket): void {
  bucket.unsubscribe();
  bucket.synced.dispose();
}

const commanderFoldsBucket = createServerBucket<CommanderFoldsBucket>({
  key: COMMANDER_FOLDS_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function resolveBucket(target?: ServerStore | null): CommanderFoldsBucket {
  return commanderFoldsBucket.current(target);
}

commanderFoldsBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason !== "initial" && previousStore !== nextStore) {
    emit();
  }
});

function subscribeFolds(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 동기 읽기 — 서버 값을 받기 전·실패 시에는 같은 서버 캐시(기본 펼침)를 돌려준다. */
export function readFolds(server?: ServerStore | null): FoldMap {
  return resolveBucket(server).synced.get();
}

export function setFold(id: CommanderFold, collapsed: boolean, server?: ServerStore | null): void {
  const bucket = resolveBucket(server);
  bucket.synced.set({ ...bucket.synced.get(), [id]: collapsed });
}

export function toggleFold(id: CommanderFold, server?: ServerStore | null): void {
  const folds = readFolds(server);
  setFold(id, !folds[id], server);
}

export function useCommanderFolds(): FoldMap {
  const bucket = commanderFoldsBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.synced.get(),
    [bucket],
  );
  return useSyncExternalStore(subscribeFolds, getSnapshot, getSnapshot);
}
