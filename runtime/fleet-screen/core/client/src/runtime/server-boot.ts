import { useSyncExternalStore } from "react";
import { createListenerSet } from "../integration/listener-set.js";
import type { ServerStore } from "./server-store.js";

/**
 * 서버별 부팅 상태(`core:boot`) 및 단일 부팅 훅 등록 자리.
 *
 * 규율(`design.md` 1.5절·2.3절):
 * - 전역 설정·스냅숏·SSE·보관함·릴리스 노트·사령관 목록·기능 부팅 훅(`hydrateUpdateProgress` 등)은
 *   모두 이 자리의 허가 판정(`isServerBootAuthorized`)을 통과한 뒤에만 실행한다.
 * - `closed`·`unauthorized`·`incompatible`·`connecting` 상태의 미개봉 서버에서는 0건 실행해
 *   불필요한 HTTP 요청·SSE 열기·오류 토스트를 원천 차단한다.
 * - `everOpened`는 이 세션에서 한 번이라도 `open` + `settingsBooted`를 지난 서버를 기록하며,
 *   M1-다의 덮기(Overlay) vs 내리기(Unmount) 판정과 `incompatible` 재부팅에 쓰인다.
 */

export const SERVER_BOOT_RETAIN_KEY = "core:boot";

export interface ServerBootSnapshot {
  readonly everOpened: boolean;
  readonly settingsBooted: boolean;
  readonly bootedHooks: readonly string[];
}

export type ServerBootHookCleanup = () => void;
export type ServerBootHook = (store: ServerStore, signal: AbortSignal) => void | ServerBootHookCleanup | Promise<void>;

interface ServerBootRecord {
  everOpened: boolean;
  settingsBooted: boolean;
  snapshots: unknown;
  readonly ranHooks: Set<string>;
  readonly hookCleanups: Map<string, ServerBootHookCleanup>;
  abortController: AbortController;
  readonly listeners: ReturnType<typeof createListenerSet>;
  snapshot: ServerBootSnapshot;
}

const registeredHooks = new Map<string, ServerBootHook>();

function buildSnapshot(record: Pick<ServerBootRecord, "everOpened" | "settingsBooted" | "ranHooks">): ServerBootSnapshot {
  return {
    everOpened: record.everOpened,
    settingsBooted: record.settingsBooted,
    bootedHooks: [...record.ranHooks],
  };
}

function getOrCreateRecord(store: ServerStore): ServerBootRecord {
  return store.retain<ServerBootRecord>(
    SERVER_BOOT_RETAIN_KEY,
    () => {
      const ranHooks = new Set<string>();
      const record: ServerBootRecord = {
        everOpened: false,
        settingsBooted: false,
        snapshots: null,
        ranHooks,
        hookCleanups: new Map(),
        abortController: new AbortController(),
        listeners: createListenerSet(),
        snapshot: { everOpened: false, settingsBooted: false, bootedHooks: [] },
      };
      return record;
    },
    (record) => {
      disposeRecordHooks(record);
      record.snapshots = null;
      record.listeners.clear();
    },
  );
}

function disposeRecordHooks(record: ServerBootRecord): void {
  if (!record.abortController.signal.aborted) {
    record.abortController.abort();
  }
  record.abortController = new AbortController();
  for (const cleanup of record.hookCleanups.values()) {
    try {
      cleanup();
    } catch {
      /* ignore hook cleanup errors */
    }
  }
  record.hookCleanups.clear();
  record.ranHooks.clear();
}

function publish(record: ServerBootRecord): void {
  record.snapshot = buildSnapshot(record);
  record.listeners.emit();
}

/**
 * 그 서버가 지금 부팅 훅·스냅숏·초기 조회를 실행할 수 있는 상태인가.
 * `open` 또는 `reconnecting`일 때만 참이다. `closed`·`unauthorized`·`incompatible`·`connecting`은 늘 거짓.
 */
export function isServerBootAuthorized(store: ServerStore | null): boolean {
  if (store === null) return false;
  const status = store.connection.status.get();
  return status === "open" || status === "reconnecting";
}

export function getServerBootState(store: ServerStore): ServerBootSnapshot {
  return getOrCreateRecord(store).snapshot;
}

export function subscribeServerBoot(store: ServerStore, listener: () => void): () => void {
  return getOrCreateRecord(store).listeners.subscribe(listener);
}

export function useServerBootState(store: ServerStore | null): ServerBootSnapshot {
  return useSyncExternalStore(
    (listener) => (store ? subscribeServerBoot(store, listener) : () => undefined),
    () => (store ? getServerBootState(store) : IDLE_BOOT_SNAPSHOT),
    () => IDLE_BOOT_SNAPSHOT,
  );
}

const IDLE_BOOT_SNAPSHOT: ServerBootSnapshot = {
  everOpened: false,
  settingsBooted: false,
  bootedHooks: [],
};

/**
 * 해당 서버의 초기 전역 설정 부팅이 끝났음을 기록한다.
 * 서버가 `open`·`reconnecting` 상태라면 `everOpened`도 함께 참으로 세운다.
 */
export function markServerSettingsBooted(store: ServerStore): void {
  const record = getOrCreateRecord(store);
  const nextEverOpened = record.everOpened || isServerBootAuthorized(store);
  if (record.settingsBooted && record.everOpened === nextEverOpened) return;
  record.settingsBooted = true;
  record.everOpened = nextEverOpened;
  publish(record);
}

/**
 * `incompatible` 진입 등 서버 계약이 바뀐 경우 부팅 상태와 훅 실행 기록을 초기화한다.
 * 사람 초안 등 다른 `ServerStore.retain` 슬롯은 건드리지 않는다.
 */
export function resetServerBootState(store: ServerStore): void {
  const record = getOrCreateRecord(store);
  disposeRecordHooks(record);
  record.everOpened = false;
  record.settingsBooted = false;
  record.snapshots = null;
  publish(record);
}

/** `boot-schedule.ts` 내부 전용 — 서버별 부팅 스냅숏 약속 슬롯을 읽는다. */
export function getServerBootSnapshotsSlot<T>(store: ServerStore): T | null {
  return (getOrCreateRecord(store).snapshots as T | null) ?? null;
}

/** `boot-schedule.ts` 내부 전용 — 서버별 부팅 스냅숏 약속 슬롯을 기록한다. */
export function setServerBootSnapshotsSlot<T>(store: ServerStore, snapshots: T | null): void {
  getOrCreateRecord(store).snapshots = snapshots;
}

/**
 * 서버별 부팅 훅을 단일 자리에 등록한다.
 * 같은 키로 다시 등록하면 새 훅으로 교체한다. 돌려준 함수로 등록을 해제한다.
 */
export function registerServerBootHook(key: string, run: ServerBootHook): () => void {
  registeredHooks.set(key, run);
  return () => {
    if (registeredHooks.get(key) === run) registeredHooks.delete(key);
  };
}

export function listRegisteredServerBootHooks(): readonly string[] {
  return [...registeredHooks.keys()];
}

/**
 * 등록된 부팅 훅 가운데 이 서버에서 아직 돌지 않은 것만 실행한다.
 * `isServerBootAuthorized(store)`가 거짓(`closed`·`unauthorized`·`incompatible`·`connecting`)이면
 * 단 1건도 실행하지 않는다.
 */
export function runServerBootHooks(store: ServerStore): void {
  if (!isServerBootAuthorized(store)) return;
  const record = getOrCreateRecord(store);
  let ranAny = false;
  for (const [key, run] of registeredHooks) {
    if (record.ranHooks.has(key)) continue;
    record.ranHooks.add(key);
    ranAny = true;
    try {
      const result = run(store, record.abortController.signal);
      if (typeof result === "function") {
        record.hookCleanups.set(key, result);
      } else if (result && typeof (result as Promise<unknown>).catch === "function") {
        void (result as Promise<unknown>).catch((error: unknown) => {
          console.error(`[fleet-screen] server boot hook "${key}" rejected`, error);
        });
      }
    } catch (error) {
      console.error(`[fleet-screen] server boot hook "${key}" threw`, error);
    }
  }
  if (ranAny) publish(record);
}

/** 테스트 전용 — 전역 부팅 훅 등록부를 비운다. */
export function resetRegisteredServerBootHooksForTest(): void {
  registeredHooks.clear();
}
