import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_DEVICE_STORAGE_MAX_BYTES,
  MAX_STORAGE_KEY_LENGTH,
  computeStorageBytes,
  utf8ByteLength,
} from "../../bridge/shell.js";
import { isLoopbackConsoleOrigin } from "../console-links.js";
import {
  LegacyLevelDbError,
  readChromiumLocalStorageDirectory,
  type ChromiumOriginStorage,
} from "./leveldb-reader.js";

/** Exact key prefixes transferred verbatim from legacy `/console/` `localStorage`. */
export const LEGACY_STORAGE_ALLOWED_PREFIXES = [
  "fleet-console.",
  "fleet.",
  "fleet-plugin.",
] as const;

const FIRST_PAINT_EXACT_KEYS = new Set([
  "fleet-console.theme-hint",
  "fleet-console.glass-hint",
  "fleet-console.last-dark-theme",
  "fleet-console.browser.columnWidth",
]);

const FIRST_PAINT_PREFIXES = ["fleet-console.glass."] as const;

/** Retired prefixes excluded from legacy `/console/` `localStorage` migration. */
const RETIRED_LEGACY_STORAGE_PREFIXES = [
  "fleet-console.conversation.",
] as const;

const GROWING_KEY_PREFIXES = [
  "fleet-console.pane.width.",
  "fleet-console.canvas.",
] as const;

const MAX_CONSECUTIVE_SAME_ERROR = 3;

export interface LegacyStorageMigrationOptions {
  /** Electron `userData` directory containing `Local Storage/leveldb` and `desktop-device-storage.json`. */
  readonly userDataDir: string;
  /** Target path for `desktop-device-storage.json`. Defaults to `<userDataDir>/desktop-device-storage.json`. */
  readonly storagePath?: string;
  /** Optional path to home Console's `console.lock` for preferred-origin selection. */
  readonly consoleLockPath?: string;
  /** Maximum UTF-8 byte budget (`key + value`). Defaults to `DEFAULT_DEVICE_STORAGE_MAX_BYTES` (5 MiB). */
  readonly maxBytes?: number;
  /** Temp parent directory for the LevelDB read snapshot copy. Defaults to `os.tmpdir()`. */
  readonly tempBaseDir?: string;
  /** Single-line privacy-safe logger (never receives key names or values). */
  readonly log?: (message: string) => void;
}

export type LegacyStorageMigrationResult =
  | { readonly status: "already_migrated" }
  | { readonly status: "abandoned"; readonly errorCode: string; readonly attempts: number }
  | { readonly status: "no_legacy_data" }
  | { readonly status: "no_legacy_keys" }
  | {
      readonly status: "migrated";
      readonly selectedOrigin: string;
      readonly selectedPort: number;
      readonly discardedOrigins: number;
      readonly migratedCount: number;
      readonly droppedCount: number;
      readonly totalBytes: number;
    }
  | { readonly status: "failed"; readonly errorCode: string; readonly attempts: number };

interface FailureState {
  readonly schemaVersion: 1;
  readonly lastError: string;
  readonly count: number;
}

export function isAllowedLegacyStorageKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_STORAGE_KEY_LENGTH || key.includes("\0")) return false;
  if (RETIRED_LEGACY_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
  return LEGACY_STORAGE_ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function evictionTierOf(key: string): 1 | 2 | 3 {
  if (FIRST_PAINT_EXACT_KEYS.has(key) || FIRST_PAINT_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return 1;
  }
  if (GROWING_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
    return 3;
  }
  return 2;
}

export interface CappedStorageSelection {
  readonly entries: Record<string, string>;
  readonly keptCount: number;
  readonly droppedCount: number;
  readonly totalBytes: number;
}

/**
 * Applies the deterministic 5 MiB cap:
 * - Tier 1 (first-paint theme/appearance & browser column width) kept first
 * - Tier 2 (`fleet-plugin.*` & global `fleet-console.*` / `fleet.*` prefs/progress) kept second
 * - Tier 3 (unbounded per-surface / per-pane / per-theater keys) evicted first
 * Within each tier, smaller entries win so a single outlier never crowds out
 * normal settings; equal sizes break ties lexicographically by key.
 */
export function capLegacyStorageEntries(
  rawEntries: ReadonlyMap<string, string>,
  maxBytes: number = DEFAULT_DEVICE_STORAGE_MAX_BYTES,
): CappedStorageSelection {
  const candidates: { readonly key: string; readonly value: string; readonly bytes: number; readonly tier: 1 | 2 | 3 }[] = [];
  for (const [key, value] of rawEntries) {
    if (!isAllowedLegacyStorageKey(key)) continue;
    const bytes = utf8ByteLength(key) + utf8ByteLength(value);
    candidates.push({ key, value, bytes, tier: evictionTierOf(key) });
  }

  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.bytes !== b.bytes) return a.bytes - b.bytes;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const kept: Record<string, string> = {};
  let runningBytes = 0;
  let keptCount = 0;
  let droppedCount = 0;

  for (const item of candidates) {
    if (item.bytes > maxBytes || runningBytes + item.bytes > maxBytes) {
      droppedCount += 1;
      continue;
    }
    kept[item.key] = item.value;
    runningBytes += item.bytes;
    keptCount += 1;
  }

  return {
    entries: kept,
    keptCount,
    droppedCount,
    totalBytes: computeStorageBytes(kept),
  };
}

export interface FilteredOriginCandidate {
  readonly origin: string;
  readonly port: number;
  readonly lastModified: bigint;
  readonly entries: ReadonlyMap<string, string>;
}

/**
 * Option 1 (single authoritative loopback origin):
 * 1. Prefer the origin named by `preferredOrigin` (`console.lock`) if it is a candidate.
 * 2. Otherwise pick the candidate with the newest `META:<origin>` `lastModified`.
 * 3. Tie-breakers: more matching keys, then higher port number (deterministic).
 */
export function selectAuthoritativeLegacyOrigin(
  origins: ReadonlyMap<string, ChromiumOriginStorage>,
  preferredOrigin: string | null = null,
): { readonly selected: FilteredOriginCandidate; readonly discardedCount: number } | null {
  const candidates: FilteredOriginCandidate[] = [];

  for (const storage of origins.values()) {
    if (!isLoopbackConsoleOrigin(storage.origin)) continue;
    const filtered = new Map<string, string>();
    for (const [key, value] of storage.entries) {
      if (isAllowedLegacyStorageKey(key)) filtered.set(key, value);
    }
    if (filtered.size === 0) continue;
    const port = Number(new URL(storage.origin).port);
    if (!Number.isInteger(port) || port <= 0) continue;
    candidates.push({
      origin: storage.origin,
      port,
      lastModified: storage.lastModified,
      entries: filtered,
    });
  }

  if (candidates.length === 0) return null;

  if (preferredOrigin !== null) {
    const locked = candidates.find((candidate) => candidate.origin === preferredOrigin);
    if (locked) {
      return { selected: locked, discardedCount: candidates.length - 1 };
    }
  }

  candidates.sort((a, b) => {
    if (a.lastModified !== b.lastModified) return a.lastModified > b.lastModified ? -1 : 1;
    if (a.entries.size !== b.entries.size) return b.entries.size - a.entries.size;
    return b.port - a.port;
  });

  return {
    selected: candidates[0]!,
    discardedCount: candidates.length - 1,
  };
}

function readPreferredConsoleLockOrigin(consoleLockPath: string | undefined): string | null {
  if (!consoleLockPath) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(consoleLockPath, "utf8")) as { readonly endpoint?: unknown };
    if (typeof parsed.endpoint !== "string") return null;
    const origin = new URL(parsed.endpoint).origin;
    return isLoopbackConsoleOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}

function isLevelDbSnapshotFile(fileName: string): boolean {
  return (
    fileName === "CURRENT"
    || /^MANIFEST-\d+$/u.test(fileName)
    || /^\d+\.(?:ldb|sst|log)$/u.test(fileName)
  );
}

/**
 * Copies only LevelDB data files (`CURRENT`, `MANIFEST-*`, `*.ldb`, `*.sst`, `*.log`)
 * to a temporary directory before parsing so we never read Chromium's live directory
 * or trip on a Windows `LOCK` handle.
 */
function copyLevelDbSnapshot(sourceDir: string, tempBaseDir: string): string {
  const snapshotDir = fs.mkdtempSync(path.join(tempBaseDir, "fleet-legacy-ls-"));
  try {
    const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !isLevelDbSnapshotFile(entry.name)) continue;
      fs.copyFileSync(path.join(sourceDir, entry.name), path.join(snapshotDir, entry.name));
    }
    return snapshotDir;
  } catch (error) {
    try { fs.rmSync(snapshotDir, { recursive: true, force: true }); } catch { /* best effort */ }
    throw error;
  }
}

function writeDeviceStorageAtomically(storagePath: string, entries: Readonly<Record<string, string>>): void {
  const temporaryPath = `${storagePath}.migration.tmp`;
  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  fs.writeFileSync(temporaryPath, `${JSON.stringify({ schemaVersion: 1, entries })}\n`, "utf8");
  fs.renameSync(temporaryPath, storagePath);
}

function failureStatePathFor(storagePath: string): string {
  return `${storagePath}.migration-failures.json`;
}

function readFailureState(failurePath: string): FailureState | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(failurePath, "utf8")) as Partial<FailureState>;
    if (
      parsed.schemaVersion === 1
      && typeof parsed.lastError === "string"
      && parsed.lastError.length > 0
      && typeof parsed.count === "number"
      && Number.isInteger(parsed.count)
      && parsed.count > 0
    ) {
      return { schemaVersion: 1, lastError: parsed.lastError, count: parsed.count };
    }
  } catch {
    // Missing or malformed failure counter: treat as zero prior failures.
  }
  return null;
}

function writeFailureState(failurePath: string, state: FailureState): void {
  try {
    const temporaryPath = `${failurePath}.tmp`;
    fs.mkdirSync(path.dirname(failurePath), { recursive: true });
    fs.writeFileSync(temporaryPath, `${JSON.stringify(state)}\n`, "utf8");
    fs.renameSync(temporaryPath, failurePath);
  } catch {
    // Best-effort bookkeeping; never block startup.
  }
}

function clearFailureState(failurePath: string): void {
  try {
    fs.rmSync(failurePath, { force: true });
  } catch {
    // Best effort.
  }
}

function classifyMigrationError(error: unknown): string {
  if (error instanceof LegacyLevelDbError) return error.code;
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof errno === "string" && /^[A-Z0-9_]{2,32}$/u.test(errno)) {
    return `io_${errno.toLowerCase()}`;
  }
  return "migration_unexpected_error";
}

/**
 * One-shot migration from legacy `/console/` `localStorage` (`<userData>/Local Storage/leveldb`)
 * into `<userData>/desktop-device-storage.json`.
 *
 * - Runs synchronously right after `app.whenReady()`, before `defaultSession` or screen views load.
 * - Never modifies or deletes legacy LevelDB files (safe rollback to old shell).
 * - Never throws and never logs key names or values.
 * - Stops retrying after 3 consecutive failures with the same error code.
 */
export function migrateLegacyDeviceStorage(options: LegacyStorageMigrationOptions): LegacyStorageMigrationResult {
  const storagePath = options.storagePath ?? path.join(options.userDataDir, "desktop-device-storage.json");
  const failurePath = failureStatePathFor(storagePath);

  if (fs.existsSync(storagePath)) {
    return { status: "already_migrated" };
  }

  const priorFailure = readFailureState(failurePath);
  if (priorFailure !== null && priorFailure.count >= MAX_CONSECUTIVE_SAME_ERROR) {
    return { status: "abandoned", errorCode: priorFailure.lastError, attempts: priorFailure.count };
  }

  const legacyLevelDbDir = path.join(options.userDataDir, "Local Storage", "leveldb");
  let snapshotDir: string | null = null;
  try {
    const stat = fs.statSync(legacyLevelDbDir, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) {
      writeDeviceStorageAtomically(storagePath, {});
      clearFailureState(failurePath);
      return { status: "no_legacy_data" };
    }

    snapshotDir = copyLevelDbSnapshot(legacyLevelDbDir, options.tempBaseDir ?? os.tmpdir());
    const origins = readChromiumLocalStorageDirectory(snapshotDir);
    const preferredOrigin = readPreferredConsoleLockOrigin(options.consoleLockPath);
    const picked = selectAuthoritativeLegacyOrigin(origins, preferredOrigin);

    if (picked === null) {
      writeDeviceStorageAtomically(storagePath, {});
      clearFailureState(failurePath);
      return { status: "no_legacy_keys" };
    }

    const capped = capLegacyStorageEntries(picked.selected.entries, options.maxBytes ?? DEFAULT_DEVICE_STORAGE_MAX_BYTES);
    writeDeviceStorageAtomically(storagePath, capped.entries);
    clearFailureState(failurePath);
    options.log?.(
      `legacy storage migrated: port=${picked.selected.port} discardedOrigins=${picked.discardedCount} keys=${capped.keptCount} dropped=${capped.droppedCount} bytes=${capped.totalBytes}`,
    );

    return {
      status: "migrated",
      selectedOrigin: picked.selected.origin,
      selectedPort: picked.selected.port,
      discardedOrigins: picked.discardedCount,
      migratedCount: capped.keptCount,
      droppedCount: capped.droppedCount,
      totalBytes: capped.totalBytes,
    };
  } catch (error) {
    const errorCode = classifyMigrationError(error);
    const attempts = priorFailure !== null && priorFailure.lastError === errorCode
      ? priorFailure.count + 1
      : 1;
    writeFailureState(failurePath, { schemaVersion: 1, lastError: errorCode, count: attempts });
    options.log?.(
      `legacy storage migration failed (${attempts}/${MAX_CONSECUTIVE_SAME_ERROR}): code=${errorCode}`,
    );
    return { status: "failed", errorCode, attempts };
  } finally {
    if (snapshotDir !== null) {
      try { fs.rmSync(snapshotDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
}
