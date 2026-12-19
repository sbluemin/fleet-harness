import { useCallback, useSyncExternalStore } from "react";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import type { BoundedKeyMap } from "../../../../core/client/src/runtime/screen-storage.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { CommandBoardColumnId } from "./command-board-data.js";

/**
 * 목표 상세의 접힘 상태.
 * - 구역 기본값은 목표 상태(열)를 따른다. 사람이 바꾼 키(기본값과 다른 값)만 서버별 저장소에 남긴다.
 * - 기본값과 같아지면 덮어쓰기를 지워, 상태가 바뀌면 기본값이 계속 따라간다.
 * - 저장소가 없으면(단위 시험·저장 실패) 이번 화면에서만 기억한다.
 */
export const OBJECTIVE_DETAIL_FOLD_KEY = "fleet-console.objective-detail.fold";
export const OBJECTIVE_DETAIL_FOLD_MAX = 200;
const RETAIN_KEY = "workspace:objective-detail-fold";

export type DetailFoldSection = "brief" | "retroRefs" | "members" | "criteria" | "missions" | "evidence" | "followup";

export type FoldOverrides = Readonly<Record<string, boolean>>;

const SECTION_DEFAULTS: Readonly<Record<CommandBoardColumnId, Readonly<Record<DetailFoldSection, boolean>>>> = {
  active: { brief: false, retroRefs: false, members: true, criteria: false, missions: true, evidence: false, followup: true },
  review: { brief: false, retroRefs: false, members: true, criteria: true, missions: false, evidence: true, followup: true },
  fresh: { brief: true, retroRefs: true, members: true, criteria: true, missions: true, evidence: false, followup: true },
  done: { brief: false, retroRefs: false, members: true, criteria: true, missions: false, evidence: true, followup: true },
};

export function sectionFoldKey(section: DetailFoldSection): string {
  return `s:${section}`;
}

export function missionFoldKey(missionId: string): string {
  return `m:${missionId}`;
}

export function criterionFoldKey(criterionId: string): string {
  return `c:${criterionId}`;
}

export function moreFoldKey(group: string): string {
  return `more:${group}`;
}

export function foldEntryKey(commodoreId: string, objectiveId: string): string {
  return `${commodoreId}:${objectiveId}`;
}

/** 상태별 구역 기본값. 구역 키가 아닌 행·"외 N개" 키는 따로 정하지 않으면 닫힘이다. */
export function sectionFoldDefault(column: CommandBoardColumnId, section: DetailFoldSection): boolean {
  return SECTION_DEFAULTS[column][section];
}

/** 덮어쓰기가 있으면 그 값, 없으면 기본값. */
export function resolveFold(overrides: FoldOverrides, key: string, fallback: boolean): boolean {
  const value = overrides[key];
  return typeof value === "boolean" ? value : fallback;
}

/** 다음 값이 기본값과 같으면 덮어쓰기를 지우고, 다르면 남긴다. */
export function withFoldOverride(overrides: FoldOverrides, key: string, next: boolean, fallback: boolean): FoldOverrides {
  const has = Object.prototype.hasOwnProperty.call(overrides, key);
  if (next === fallback) {
    if (!has) return overrides;
    const copy = { ...overrides };
    delete copy[key];
    return copy;
  }
  if (has && overrides[key] === next) return overrides;
  return { ...overrides, [key]: next };
}

function parseOverrides(raw: string | null): FoldOverrides {
  if (!raw) return EMPTY;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY;
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return out;
  } catch {
    return EMPTY;
  }
}

const EMPTY: FoldOverrides = Object.freeze({});

interface FoldBucket {
  readonly map: BoundedKeyMap | null;
  readonly cache: Map<string, FoldOverrides>;
  readonly listeners: Set<() => void>;
}

function createBucket(server: ServerStore | null): FoldBucket {
  let map: BoundedKeyMap | null = null;
  try {
    const storage = getOptionalScreenStorage();
    if (storage && server?.storage) map = storage.boundedMap(server.storage, OBJECTIVE_DETAIL_FOLD_KEY, OBJECTIVE_DETAIL_FOLD_MAX);
  } catch {
    map = null;
  }
  return { map, cache: new Map(), listeners: new Set() };
}

const foldBucket = createServerBucket<FoldBucket>({
  key: RETAIN_KEY,
  create: createBucket,
  dispose: (bucket) => { bucket.cache.clear(); },
});

function readFrom(bucket: FoldBucket, entryKey: string): FoldOverrides {
  const cached = bucket.cache.get(entryKey);
  if (cached) return cached;
  let value: FoldOverrides = EMPTY;
  try {
    value = parseOverrides(bucket.map?.get(entryKey) ?? null);
  } catch {
    value = EMPTY;
  }
  bucket.cache.set(entryKey, value);
  return value;
}

function writeTo(bucket: FoldBucket, entryKey: string, next: FoldOverrides): void {
  if (bucket.cache.get(entryKey) === next) return;
  bucket.cache.set(entryKey, next);
  try {
    bucket.map?.set(entryKey, Object.keys(next).length > 0 ? JSON.stringify(next) : null);
  } catch {
    // 저장하지 못하면 이번 화면에서만 기억한다.
  }
  for (const notify of [...bucket.listeners]) notify();
}

export function readFoldOverrides(entryKey: string, server?: ServerStore | null): FoldOverrides {
  return readFrom(foldBucket.current(server), entryKey);
}

export function writeFoldOverrides(entryKey: string, next: FoldOverrides, server?: ServerStore | null): void {
  writeTo(foldBucket.current(server), entryKey, next);
}

/** 목표별 덮어쓰기를 구독한다. 화면에 묶인 활성 서버의 버킷을 따른다. */
export function useFoldOverrides(entryKey: string): readonly [FoldOverrides, (next: FoldOverrides) => void] {
  const bucket = foldBucket.useActive();
  const subscribe = useCallback((notify: () => void) => {
    bucket.listeners.add(notify);
    return () => { bucket.listeners.delete(notify); };
  }, [bucket]);
  const read = useCallback(() => readFrom(bucket, entryKey), [bucket, entryKey]);
  const value = useSyncExternalStore(subscribe, read, read);
  const write = useCallback((next: FoldOverrides) => writeTo(bucket, entryKey, next), [bucket, entryKey]);
  return [value, write] as const;
}
