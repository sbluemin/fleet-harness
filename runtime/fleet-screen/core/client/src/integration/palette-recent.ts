/**
 * 팔레트의 「최근」 두 축.
 *
 * - 최근 실행한 명령: 기기별 저장소(`storage.device`). 명령 홈의 첫 구역이
 *   이 목록이라, 빈 첫 실행에서는 구역 자체가 서지 않는다.
 * - 최근 포커스한 Objective: 서버별 세션 메모리(`core:palette-recent`). 검색 결과의 활성 Theater 묶음 안
 *   정렬만 바꾸므로 영속할 이유가 없고, 서버마다 독립적으로 유지한다.
 */

import type { ServerStore } from "../runtime/server-store.js";
import { getTransitionalServer, getTransitionalStorage } from "../runtime/transitional/index.js";

export const PALETTE_RECENT_RETAIN_KEY = "core:palette-recent";

const RECENT_COMMANDS_KEY = "fleet.palette.recentCommands";
export const RECENT_COMMANDS_LIMIT = 5;

interface PaletteRecentBucket {
  recentObjectiveIds: readonly string[];
}

const unboundBucket: PaletteRecentBucket = { recentObjectiveIds: [] };

function getBucket(targetStore?: ServerStore | null): PaletteRecentBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<PaletteRecentBucket>(
    PALETTE_RECENT_RETAIN_KEY,
    () => ({ recentObjectiveIds: [] }),
    (bucket) => { bucket.recentObjectiveIds = []; },
  );
}

export function noteObjectiveFocused(objectiveId: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.recentObjectiveIds = [objectiveId, ...bucket.recentObjectiveIds.filter((id) => id !== objectiveId)].slice(0, 32);
}

/** 최근 포커스 순위. 모르는 Objective은 `Number.MAX_SAFE_INTEGER`라 정렬에서 뒤로 간다. */
export function recentObjectiveRank(objectiveId: string, targetStore?: ServerStore | null): number {
  const index = getBucket(targetStore).recentObjectiveIds.indexOf(objectiveId);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

export function readRecentCommandIds(storage: Pick<Storage, "getItem"> | null = defaultDeviceAdapter()): readonly string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_COMMANDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, RECENT_COMMANDS_LIMIT) : [];
  } catch {
    return [];
  }
}

export function noteCommandRun(commandId: string, storage: Pick<Storage, "getItem" | "setItem"> | null = defaultDeviceAdapter()): void {
  if (!storage) return;
  const next = [commandId, ...readRecentCommandIds(storage).filter((id) => id !== commandId)].slice(0, RECENT_COMMANDS_LIMIT);
  try {
    storage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(next));
  } catch {
    // 저장 불가(사생활 모드 등)는 조용히 넘긴다 — 최근 구역이 비는 것뿐이다.
  }
}

function defaultDeviceAdapter(): Pick<Storage, "getItem" | "setItem"> {
  const device = getTransitionalStorage().device;
  return {
    getItem: (key) => device.get(key),
    setItem: (key, value) => device.set(key, value),
  };
}
