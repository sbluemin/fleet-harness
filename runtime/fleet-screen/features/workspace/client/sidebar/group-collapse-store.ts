import type { KeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { subscribeTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";

/**
 * 그룹 접힘(대화 순환 순서가 읽는다).
 * 영속 키는 서버별 저장소(`server.storage`)에 예전 캔버스 접두(`fleet-console.canvas.<theaterId>`)로 유지하고,
 * 퇴역한 `minimized` 필드는 읽기 시 지연 무시한다(모듈 로드 시 전체 `window.localStorage`·`sessionStorage` 스캔 없음).
 */
export const GROUP_COLLAPSE_RETAIN_KEY = "workspace:group-collapse";
const STORAGE_KEY_PREFIX = "fleet-console.canvas.";

export interface GroupCollapseSlice {
  readonly collapsedGroups: readonly string[];
}

const EMPTY_SLICE: GroupCollapseSlice = { collapsedGroups: [] };

interface GroupCollapseBucket {
  readonly storage: KeyValueStore | null;
}

const UNBOUND_BUCKET: GroupCollapseBucket = { storage: null };
let activeServer: ServerStore | null = null;

function resolveBucket(target?: ServerStore | null): GroupCollapseBucket {
  const server = target === undefined ? activeServer : target;
  if (!server) return UNBOUND_BUCKET;
  return server.retain(GROUP_COLLAPSE_RETAIN_KEY, () => ({ storage: server.storage }));
}

subscribeTransitionalServer((nextStore) => {
  activeServer = nextStore;
});

/** 서버별·Theater별 그룹 접힘 표시 상태를 읽는다. */
export function getTheaterGroupCollapse(theaterId: string, server?: ServerStore | null): GroupCollapseSlice {
  return readSlice(resolveBucket(server).storage, theaterId);
}

export function forgetTheaterGroupCollapse(theaterId: string, server?: ServerStore | null): void {
  try {
    resolveBucket(server).storage?.set(storageKey(theaterId), null);
  } catch {
    // 보기 선호의 실패는 삭제를 막지 않는다.
  }
}

function storageKey(theaterId: string): string {
  return `${STORAGE_KEY_PREFIX}${theaterId}`;
}

function readSlice(storage: KeyValueStore | null, theaterId: string): GroupCollapseSlice {
  const parsed = readRaw(storage, theaterId);
  if (!parsed) return EMPTY_SLICE;
  return {
    collapsedGroups: normalizeStringArray(parsed.collapsedGroups),
  };
}

function readRaw(storage: KeyValueStore | null, theaterId: string): Record<string, unknown> | null {
  if (!storage) return null;
  try {
    const stored = storage.get(storageKey(theaterId));
    if (!stored) return null;
    const parsed: unknown = JSON.parse(stored);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
