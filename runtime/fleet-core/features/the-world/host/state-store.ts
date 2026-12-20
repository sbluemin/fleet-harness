import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_WORLD_WEATHER_MODE,
  isWorldWeatherMode,
  THE_WORLD_STATE_VERSION,
  type TheWorldPersistedState,
  type TheWorldStatePatch,
  type TheWorldStateResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

/**
 * 「더 월드 (The World)」 전역 영속 상태 저장소 — `<consoleDataDir>/the-world/state.json`.
 *
 * - 단일 원자 쓰기(tmp -> rename, 0600)로 기존 미지 최상위 필드(2차 PR 오로라·스탬프·낚시 등)를 보존한다.
 * - 파일 누락·심볼릭 링크·경로 이탈·손상 JSON·잘못된 값 시 예외를 던지지 않고 기본 외형(`weatherMode: "clear"`)으로 안전 폴백한다.
 */

export interface TheWorldStateStoreOptions {
  readonly consoleDataDir: string;
  readonly now?: () => number;
}

function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readContainedJsonRecord(dir: string, filePath: string): Record<string, unknown> | null {
  try {
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(filePath);
    const rel = path.relative(realDir, realFile);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function createTheWorldStateStore(options: TheWorldStateStoreOptions) {
  const now = options.now ?? Date.now;
  const dir = path.join(options.consoleDataDir, "the-world");
  const stateFile = path.join(dir, "state.json");

  const loadSnapshot = (): { readonly state: TheWorldPersistedState; readonly persisted: boolean } => {
    const raw = readContainedJsonRecord(dir, stateFile);
    if (!raw || raw.version !== THE_WORLD_STATE_VERSION) {
      return {
        state: {
          version: THE_WORLD_STATE_VERSION,
          weatherMode: DEFAULT_WORLD_WEATHER_MODE,
          updatedAt: now(),
        },
        persisted: false,
      };
    }
    const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? raw.updatedAt
      : now();
    if (!isWorldWeatherMode(raw.weatherMode)) {
      return {
        state: {
          version: THE_WORLD_STATE_VERSION,
          weatherMode: DEFAULT_WORLD_WEATHER_MODE,
          updatedAt,
        },
        persisted: false,
      };
    }
    return {
      state: {
        version: THE_WORLD_STATE_VERSION,
        weatherMode: raw.weatherMode,
        updatedAt,
      },
      persisted: true,
    };
  };

  let snapshot = loadSnapshot();

  const persistState = (next: TheWorldPersistedState): void => {
    const rawDisk = readContainedJsonRecord(dir, stateFile);
    const merged: Record<string, unknown> = (
      rawDisk !== null && rawDisk.version === THE_WORLD_STATE_VERSION
    )
      ? { ...rawDisk, ...next }
      : { ...next };
    writeFileAtomic(stateFile, JSON.stringify(merged, null, 2));
    snapshot = { state: next, persisted: true };
  };

  return {
    stateFile,
    readState(): TheWorldStateResponse {
      return {
        state: snapshot.state,
        persisted: snapshot.persisted,
        updatedAt: snapshot.state.updatedAt,
      };
    },
    setState(
      patch: TheWorldStatePatch,
      setOptions?: { readonly ifUnset?: boolean },
    ): { readonly response: TheWorldStateResponse; readonly changed: boolean } {
      if (setOptions?.ifUnset && snapshot.persisted) {
        return {
          response: {
            state: snapshot.state,
            persisted: true,
            updatedAt: snapshot.state.updatedAt,
          },
          changed: false,
        };
      }
      if (patch.weatherMode === undefined || !isWorldWeatherMode(patch.weatherMode)) {
        return {
          response: {
            state: snapshot.state,
            persisted: snapshot.persisted,
            updatedAt: snapshot.state.updatedAt,
          },
          changed: false,
        };
      }
      if (snapshot.persisted && snapshot.state.weatherMode === patch.weatherMode) {
        return {
          response: {
            state: snapshot.state,
            persisted: true,
            updatedAt: snapshot.state.updatedAt,
          },
          changed: false,
        };
      }
      const at = now();
      const next: TheWorldPersistedState = {
        version: THE_WORLD_STATE_VERSION,
        weatherMode: patch.weatherMode,
        updatedAt: at,
      };
      persistState(next);
      return {
        response: {
          state: next,
          persisted: true,
          updatedAt: at,
        },
        changed: true,
      };
    },
  };
}

export type TheWorldStateStore = ReturnType<typeof createTheWorldStateStore>;
