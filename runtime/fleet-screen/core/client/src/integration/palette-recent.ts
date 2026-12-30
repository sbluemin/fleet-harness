/**
 * 최근 실행한 명령. 기기별 저장소(`storage.device`)에 둔다. 명령 홈의 첫 구역이
 * 이 목록이라, 빈 첫 실행에서는 구역 자체가 서지 않는다.
 */

import { getScreenStorage } from "../runtime/screen-runtime.js";

const RECENT_COMMANDS_KEY = "fleet.palette.recentCommands";
export const RECENT_COMMANDS_LIMIT = 5;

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
  const device = getScreenStorage().device;
  return {
    getItem: (key) => device.get(key),
    setItem: (key, value) => device.set(key, value),
  };
}
