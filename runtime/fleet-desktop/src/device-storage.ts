import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_DEVICE_STORAGE_MAX_BYTES,
  MAX_STORAGE_KEY_LENGTH,
  computeStorageBytes,
  utf8ByteLength,
  type BridgeStorageEntry,
  type BridgeStorageSetResult,
} from "../bridge/shell.js";

/** 화면이 마지막에 보인 서버의 연결 id를 적는 키 (`fleet-screen`의 `screen-storage.ts`와 같은 값). */
export const ACTIVE_CONNECTION_STORAGE_KEY = "fleet-console.active-connection";

export interface DeviceStorageFileSystem {
  readFileSync(filePath: string, encoding: "utf8"): string;
  mkdirSync(dirPath: string, options: { recursive: true }): unknown;
  writeFileSync(filePath: string, content: string, encoding: "utf8"): void;
  renameSync(oldPath: string, newPath: string): void;
}

export interface DeviceStorageOptions {
  readonly maxBytes?: number;
  readonly flushDelayMs?: number;
  readonly fileSystem?: DeviceStorageFileSystem;
  readonly setTimeout?: typeof globalThis.setTimeout;
  readonly clearTimeout?: typeof globalThis.clearTimeout;
}

export interface DeviceStorageSnapshot {
  readonly entries: Readonly<Record<string, string>>;
  readonly maxBytes: number;
}

export interface DeviceStorage {
  snapshot(): DeviceStorageSnapshot;
  get(key: string): string | null;
  applyEntries(entries: readonly BridgeStorageEntry[]): BridgeStorageSetResult;
  /** 연결을 잊을 때 `c:<connectionId>:` 접두 키를 일괄 삭제하고 지운 건수를 돌려준다. */
  removePrefix(prefix: string): number;
  flush(): void;
}

const DEFAULT_FLUSH_DELAY_MS = 200;

/**
 * `shell.storage`의 메인 프로세스 영속 저장소.
 *
 * - 화면 문서를 싣기 전에 파일 전체를 읽어 초기 값으로 내린다.
 * - 전체 UTF-8 바이트 수(`key + value`)가 `maxBytes`를 넘으면 상태를 바꾸지 않고
 *   `{ ok: false, reason: "quota_exceeded" }`로 거절한다.
 * - 쓰기는 디바운스해 임시 파일 + `renameSync`로 원자적으로 저장한다.
 */
export function createDeviceStorage(
  storagePath: string,
  options: DeviceStorageOptions = {},
): DeviceStorage {
  const maxBytes = options.maxBytes ?? DEFAULT_DEVICE_STORAGE_MAX_BYTES;
  const flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const fileSystem = options.fileSystem ?? fs;
  const schedule = options.setTimeout ?? globalThis.setTimeout;
  const cancelSchedule = options.clearTimeout ?? globalThis.clearTimeout;
  const temporaryPath = `${storagePath}.tmp`;

  const data = new Map<string, string>();
  let totalBytes = 0;
  let dirty = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const loadFromDisk = (): void => {
    try {
      const parsed: unknown = JSON.parse(fileSystem.readFileSync(storagePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      const entries = (parsed as { entries?: unknown }).entries;
      if (typeof entries !== "object" || entries === null || Array.isArray(entries)) return;
      let runningBytes = 0;
      for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
        if (key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH || key.includes("\0")) continue;
        if (typeof value !== "string") continue;
        const delta = utf8ByteLength(key) + utf8ByteLength(value);
        if (runningBytes + delta > maxBytes) continue;
        data.set(key, value);
        runningBytes += delta;
      }
      totalBytes = runningBytes;
    } catch {
      // 첫 실행이거나 손상된 파일이면 빈 저장소에서 시작한다.
    }
  };

  loadFromDisk();

  const flush = (): void => {
    if (flushTimer !== null) {
      cancelSchedule(flushTimer);
      flushTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    const entries: Record<string, string> = {};
    for (const [key, value] of data) entries[key] = value;
    try {
      fileSystem.mkdirSync(path.dirname(storagePath), { recursive: true });
      fileSystem.writeFileSync(
        temporaryPath,
        `${JSON.stringify({ schemaVersion: 1, entries })}\n`,
        "utf8",
      );
      fileSystem.renameSync(temporaryPath, storagePath);
    } catch {
      // 읽기 전용 userData가 화면 기동을 멈추게 하지 않는다.
    }
  };

  const scheduleFlush = (): void => {
    dirty = true;
    if (flushTimer !== null) return;
    flushTimer = schedule(() => {
      flushTimer = null;
      flush();
    }, flushDelayMs);
  };

  return {
    snapshot(): DeviceStorageSnapshot {
      const entries: Record<string, string> = {};
      for (const [key, value] of data) entries[key] = value;
      return { entries, maxBytes };
    },

    get(key: string): string | null {
      return data.get(key) ?? null;
    },

    applyEntries(entries: readonly BridgeStorageEntry[]): BridgeStorageSetResult {
      if (entries.length === 0) return { ok: false, reason: "invalid" };
      // 사본에서 먼저 계산해 상한 초과 시 원본 상태를 전혀 건드리지 않는다.
      const next = new Map(data);
      for (const { key, value } of entries) {
        if (key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH || key.includes("\0")) {
          return { ok: false, reason: "invalid" };
        }
        if (value === null) {
          next.delete(key);
        } else {
          next.set(key, value);
        }
      }
      const nextRecord: Record<string, string> = {};
      for (const [key, value] of next) nextRecord[key] = value;
      const nextBytes = computeStorageBytes(nextRecord);
      if (nextBytes > maxBytes) {
        return { ok: false, reason: "quota_exceeded" };
      }

      data.clear();
      for (const [key, value] of next) data.set(key, value);
      totalBytes = nextBytes;
      scheduleFlush();
      return { ok: true };
    },

    removePrefix(prefix: string): number {
      if (prefix.length === 0) return 0;
      let removed = 0;
      for (const key of [...data.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const val = data.get(key);
        data.delete(key);
        if (val !== undefined) {
          totalBytes = Math.max(0, totalBytes - utf8ByteLength(key) - utf8ByteLength(val));
        }
        removed += 1;
      }
      if (removed > 0) scheduleFlush();
      return removed;
    },

    flush,
  };
}
