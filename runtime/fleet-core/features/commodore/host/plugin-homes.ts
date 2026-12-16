import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { COMPONENT_KEYS, type PluginMcpServer } from "./plugins.js";

/** 플러그인 MCP 선언 하나(`pluginMcpServers`의 config) — 타입 이름은 plugins.ts 가 소유한다. */
type ExternalMcpServer = PluginMcpServer["config"];

/**
 * 기존 CLI 홈의 Fleet 플러그인 설치분 안전 이전·복원 및 중복 보고.
 *
 * - 새 구조에서는 `commodore-plugins`의 스킬·MCP 를 세션마다 주입하므로, Codex·agy 홈에 플러그인을 새로 변환·복사·등록하지 않는다.
 * - 기존 업그레이드 홈에 남아 있는 Fleet 소유 설치분만 **설치 기록(`fleet-plugins.json`) + 경로(링크 차단) + 내용 해시/표식**으로
 *   검증해 2단계로 전환한다:
 *   1. `prepareHome`: 검증된 Fleet 소유분만 `.fleet-plugin-migration/backups/<migrationId>/`에 백업(소유 표식 + 해시 재검증)하고
 *      홈 설정(`config.toml` / `config/config.json`) 등록을 `enabled = false`로 비활성화한다.
 *   2. `commitHome`: 세션 주입 성공 후 잔여 파일 해시와 등록 상태를 다시 확인하고(그사이 수정·재활성화됐으면 보존)
 *      파일·비활성 등록·소유 표식이 확인된 백업만 제거한다.
 *   3. `rollbackHome`: 세션 주입 실패 시 백업에서 파일·원래 설정 등록(무관한 사용자 설정 편집 보존)·`fleet-plugins.json`을 복원한다.
 *      같은 홈에서 다른 세션이 아직 준비 중(유효 lease 보유)이면 복원을 보류해 형제 세션을 방해하지 않는다.
 * - 사용자 설치분·사용자 수정본·소유 불명 항목·CLI 로그인(`auth.json` 등)·Claude/Figma 인증은 절대 수정·삭제하지 않는다.
 * - 활성/보존 항목이 Fleet 주입 대상(플러그인명·스킬명·MCP 서버명)과 겹치면 `duplicates`와 `excludePluginIds`로 보고한다.
 */

export type PluginHomeProvider = "codex" | "antigravity";

/** codex = `CODEX_HOME`, antigravity = `<root>/.gemini`(agy 의 HOME 은 그 부모). */
export interface PluginHome {
  readonly provider: PluginHomeProvider;
  readonly home: string;
}

/** Fleet 이 세션마다 주입할 원본 — `commodore-plugins` 전역 설치본(`ResolvedPlugin`의 id·이름·경로). */
export interface ManagedPluginSource {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export type PreservedReason = "user" | "modified" | "unknown";

export interface PreservedPluginItem {
  readonly id?: string;
  readonly name: string;
  readonly reason: PreservedReason;
  readonly detail: string;
}

export interface PluginHomeDuplicate {
  readonly kind: "plugin" | "skill" | "mcp";
  readonly name: string;
  /** 충돌로 인해 세션 주입에서 제외할 Fleet 전역 플러그인 id. */
  readonly fleetPluginId: string;
  readonly homeSource: "user" | "modified" | "unknown" | "fleet-active";
  /** 홈 안의 상대/논리 식별자(예: `tool@mkt`, `tool`, `config.toml:mcp_servers.foo`). */
  readonly homeItem: string;
}

export type PluginHomeMigrationPhase =
  | "clean"
  | "prepared"
  | "committed"
  | "rolled_back"
  | "busy"
  | "failed";

export interface PluginHomePrepareOptions {
  /**
   * 이 호출이 세션 주입 수명 주기(이후 `commitHome`/`rollbackHome` 호출)를 소유해 lease 를 잡을지 여부.
   * `prepareHome` 기본값은 `true`, `prepareAll`·`syncPlugins`·`syncAll`은 고아 lease 를 남기지 않기 위해 `false`다.
   */
  readonly acquireLease?: boolean;
}

export interface PluginHomeMigrationOptions {
  /** `prepareHome`이 발급한 세션 lease. 같은 홈의 동시 세션 간 복원 충돌을 막는다. */
  readonly leaseId?: string;
  /** 복구·운영 강제 복원 — 다른 활성 lease 가 있어도 즉시 복원한다. */
  readonly force?: boolean;
}

export interface PluginHomeMigrationReport {
  readonly provider: PluginHomeProvider;
  readonly home: string;
  readonly phase: PluginHomeMigrationPhase;
  /** 이번 호출이 홈에 무엇이든 썼는지. */
  readonly changed: boolean;
  /** `prepareHome`이 lease 를 발급했을 때의 토큰(`acquireLease: false` 호출에서는 생략). */
  readonly leaseId?: string;
  /** 이번 단계에서 백업 후 등록을 비활성화한 Fleet 소유 플러그인 id. */
  readonly deactivated: readonly string[];
  /** 주입 성공(`commitHome`) 후 잔여 설치분·등록을 지운 Fleet 소유 플러그인 id. */
  readonly removed: readonly string[];
  /** 주입 실패(`rollbackHome`)로 백업에서 되살린 Fleet 소유 플러그인 id. */
  readonly restored: readonly string[];
  /** 사용자 설치분·수정본·소유 불명으로 의도적으로 건드리지 않은 항목. */
  readonly preserved: readonly PreservedPluginItem[];
  /** 활성/보존 홈 항목과 Fleet 주입 대상 사이의 겹침 목록. */
  readonly duplicates: readonly PluginHomeDuplicate[];
  /** 중복 회피를 위해 세션 주입에서 제외할 Fleet 플러그인 id 목록(중복 제거·정렬). */
  readonly excludePluginIds: readonly string[];
  readonly failed: readonly { readonly id: string; readonly reason: string }[];
  readonly warnings: readonly string[];
}

/**
 * 실행기(임무 5)·통합부(임무 8)가 사용하는 이전·복원 연결 포트.
 *
 * - 세션 주입 전: `prepareHome(provider, home)` → 반환된 `leaseId`와 `excludePluginIds`를 보관.
 * - 세션 주입 성공 후: `commitHome(provider, home, { leaseId })`.
 * - 세션 주입 실패 시: `rollbackHome(provider, home, { leaseId })`.
 */
export interface PluginHomeMigrationPort {
  prepareHome(provider: PluginHomeProvider, home: string, options?: PluginHomePrepareOptions): Promise<PluginHomeMigrationReport>;
  prepareAll(): Promise<readonly PluginHomeMigrationReport[]>;
  commitHome(provider: PluginHomeProvider, home: string, options?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport>;
  rollbackHome(provider: PluginHomeProvider, home: string, options?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport>;
  inspectHome(provider: PluginHomeProvider, home: string): Promise<PluginHomeMigrationReport>;
  failures(): readonly PluginHomeMigrationReport[];
  duplicates(): readonly PluginHomeMigrationReport[];
}

/** 기존 `server.ts`의 `syncPlugins`/`syncAll` 호출부와 호환되는 보고 형태(신규 설치·갱신은 항상 빈 배열). */
export interface PluginHomeSyncReport extends PluginHomeMigrationReport {
  readonly installed: readonly string[];
  readonly updated: readonly string[];
}

/** 실행기 대체 전까지 `runtime-port.ts` 타입 호환을 유지하기 위한 스텁 반환형. */
export interface CodexSessionPlugins {
  readonly config: { readonly plugins: Readonly<Record<string, { readonly enabled: boolean }>> };
  readonly missing: readonly string[];
}

/** 실행기 대체 전까지 `runtime-port.ts` 타입 호환을 유지하기 위한 스텁 반환형. */
export interface AgySessionPlugins {
  readonly additionalRoots: readonly string[];
  readonly plugins: readonly { readonly source: string; readonly folder: string }[];
  readonly externalMcpServers?: Readonly<Record<string, ExternalMcpServer>>;
  readonly missing: readonly string[];
  dispose(): Promise<void>;
}

export interface PluginHomesOptions {
  readonly managed: () => readonly ManagedPluginSource[];
  readonly listPluginHomes: () => Promise<readonly PluginHome[]>;
  /** 원본 폴더의 MCP 선언(`pluginMcpServers`). 중복 탐지에 사용한다. */
  readonly mcpServersOf: (dir: string, pluginName: string, manifest?: Record<string, unknown>) => readonly PluginMcpServer[];
  readonly env?: () => NodeJS.ProcessEnv;
}

const STATE_FILE = "fleet-plugins.json";
const MIGRATION_DIR = ".fleet-plugin-migration";
const JOURNAL_FILE = "journal.json";
const BACKUPS_SUBDIR = "backups";
const BACKUP_MARKER_FILE = ".fleet-migration-backup.json";
const BACKUP_ALLOWED_ENTRIES = new Set([BACKUP_MARKER_FILE, STATE_FILE, "files"]);
const MIGRATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMOVING = "removing:";
const CODEX_MARKETPLACE = "fleet";
const CODEX_VERSION_DIR = "local";
const AGY_SESSION_PREFIX = "fleet--";
/** agy 설치본 안에 Fleet 이 남겼던 소유 표식(내용은 플러그인 id). 이전 버전에는 없을 수 있다. */
const AGY_OWNER_MARKER = ".fleet-plugin-id";
const SKIP_NAMES = new Set([".in_use", ".DS_Store"]);
/** 주인을 확인할 수 없는 잠금·lease 를 버려진 것으로 보는 나이. 같은 머신의 죽은 주인은 바로 회수한다. */
const LOCK_STALE_MS = 10 * 60_000;
const LOCK_OWNERLESS_MS = 10_000;
const LEASE_STALE_MS = 10 * 60_000;
const NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const PLUGIN_MANIFEST_PATHS = [
  [".claude-plugin", "plugin.json"],
  ["plugin.json"],
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
] as const;

/** Codex 변환기가 원본 대신 생성/제거하는 파일 — `installedHash` 없는 과거 기록의 원본 대조 시 예외로 둔다. */
const CODEX_GENERATED_FILES = new Set([
  ".codex-plugin/plugin.json",
  ".mcp.json",
  ".fleet-codex/hooks.json",
  "plugin.json",
]);

/** agy 변환기가 루트에 생성할 수 있는 변환 산출물 — `installedHash` 없는 과거 기록 대조 시 확인. */
const AGY_GENERATED_FILES = new Set([
  "plugin.json",
  "hooks.json",
  AGY_OWNER_MARKER,
]);

interface StateEntry {
  readonly name: string;
  readonly source: string;
  readonly sourceHash: string;
  readonly installedHash: string;
  readonly stale?: true;
}

interface HomeState {
  readonly version: 1;
  readonly plugins: Readonly<Record<string, StateEntry>>;
  readonly configHash?: string;
}

interface CodexInlineBackup {
  readonly sectionPath: readonly string[] | null;
  readonly line: string;
}

interface BackupCodexConfigItem {
  readonly kind: "codex";
  readonly pluginId: string;
  readonly pluginExisted: boolean;
  readonly pluginRawBlocks: readonly string[];
  readonly hookRawBlocks: readonly string[];
  readonly pluginInlineLines: readonly CodexInlineBackup[];
  readonly hookInlineLines: readonly CodexInlineBackup[];
}

interface BackupAgyConfigItem {
  readonly kind: "antigravity";
  readonly name: string;
  readonly existed: boolean;
  readonly value?: unknown;
}

interface MigrationItemRecord {
  readonly stateKey: string;
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly installedHash: string;
  readonly hasFiles: boolean;
  readonly backupRelDir?: string;
  readonly configBackup: BackupCodexConfigItem | BackupAgyConfigItem;
}

interface MigrationLease {
  readonly id: string;
  readonly pid: number;
  readonly host: string;
  readonly at: number;
}

type JournalStatus =
  | "backing_up"
  | "deactivating"
  | "prepared"
  | "committing"
  | "committed"
  | "rolling_back"
  | "rolled_back";

const VALID_JOURNAL_STATUSES = new Set<JournalStatus>([
  "backing_up", "deactivating", "prepared", "committing", "committed", "rolling_back", "rolled_back",
]);

interface MigrationJournal {
  readonly version: 1;
  readonly migrationId: string;
  readonly provider: PluginHomeProvider;
  readonly status: JournalStatus;
  readonly items: readonly MigrationItemRecord[];
  readonly hadStateFile: boolean;
  readonly hadConfigFile: boolean;
  readonly leases?: readonly MigrationLease[];
  readonly updatedAt: string;
}

interface BackupMarker {
  readonly version: 1;
  readonly migrationId: string;
  readonly provider: PluginHomeProvider;
  readonly createdAt: string;
}

interface ClassifiedHome {
  readonly verified: readonly MigrationItemRecord[];
  readonly preserved: readonly PreservedPluginItem[];
  readonly hadStateFile: boolean;
  readonly hadConfigFile: boolean;
}

interface MutableReport {
  readonly provider: PluginHomeProvider;
  readonly home: string;
  phase: PluginHomeMigrationPhase;
  changed: boolean;
  leaseId?: string;
  readonly deactivated: string[];
  readonly removed: string[];
  readonly restored: string[];
  readonly preserved: PreservedPluginItem[];
  readonly duplicates: PluginHomeDuplicate[];
  readonly excludePluginIds: string[];
  readonly failed: { readonly id: string; readonly reason: string }[];
  readonly warnings: string[];
}

export function createPluginHomes(options: PluginHomesOptions) {
  const queues = new Map<string, Promise<unknown>>();
  const lastFailures = new Map<string, PluginHomeMigrationReport>();
  const lastDuplicates = new Map<string, PluginHomeMigrationReport>();

  const serialHome = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    queues.set(key, settled);
    void settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return next;
  };

  const desired = (): ManagedPluginSource[] => {
    const seen = new Set<string>();
    const out: ManagedPluginSource[] = [];
    for (const plugin of options.managed()) {
      if (!plugin.path.trim() || seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      out.push({ ...plugin, path: realOrResolved(plugin.path) });
    }
    return out;
  };

  const metaRootOf = (provider: PluginHomeProvider, resolved: string): string =>
    provider === "codex" ? resolved : path.dirname(resolved);

  const backupDirOf = (migrationDir: string, migrationId: string): string => {
    if (!MIGRATION_ID_RE.test(migrationId)) throw new Error("invalid migrationId in journal");
    return path.join(migrationDir, BACKUPS_SUBDIR, migrationId);
  };

  const recordOutcome = (report: PluginHomeMigrationReport): PluginHomeMigrationReport => {
    const key = `${report.provider}:${report.home}`;
    if (report.failed.length) lastFailures.set(key, report); else lastFailures.delete(key);
    if (report.duplicates.length) lastDuplicates.set(key, report); else lastDuplicates.delete(key);
    return report;
  };

  /**
   * 같은 홈에 대한 이전·커밋·복원을 프로세스 안 줄과 잠금 폴더로 직렬화한다.
   * 홈 루트 자체가 아직 없으면 디렉터리나 잠금을 만들지 않고 즉시 `clean`으로 돌려준다.
   */
  const withHomeLock = <T>(
    provider: PluginHomeProvider,
    resolved: string,
    task: () => Promise<T>,
    busy: () => T,
    missing: () => T,
  ): Promise<T> =>
    serialHome(`${provider}:${resolved}`, async () => {
      const metaRoot = metaRootOf(provider, resolved);
      if (!fs.existsSync(metaRoot)) return missing();
      const rootStat = lstatOrNull(resolved);
      if (rootStat?.isSymbolicLink()) throw new Error("plugin home itself is a symbolic link");
      if (provider === "antigravity" && lstatOrNull(metaRoot)?.isSymbolicLink()) throw new Error("agy home parent is a symbolic link");
      const lockDir = path.join(metaRoot, `${STATE_FILE}.lock`);
      let release: (() => Promise<void>) | null;
      try { release = await acquireLock(lockDir); }
      catch (error) { release = null; console.warn(`[commodore] ${provider} plugin home lock unavailable: ${messageOf(error)}`); }
      if (!release) {
        console.warn(`[commodore] ${provider} plugin home ${resolved} is busy; migration skipped this time`);
        return busy();
      }
      try { return await task(); } finally { await release(); }
    });

  // ── 1단계: 소유권 판별 → 백업(표식·해시 검증) → 등록 비활성화 ────────────────

  async function runPrepare(provider: PluginHomeProvider, resolved: string, acquireLease: boolean): Promise<PluginHomeMigrationReport> {
    const report = newReport(provider, resolved, "clean");
    const metaRoot = metaRootOf(provider, resolved);
    const migrationDir = path.join(metaRoot, MIGRATION_DIR);
    const journalFile = path.join(migrationDir, JOURNAL_FILE);
    const backupsRoot = path.join(migrationDir, BACKUPS_SUBDIR);
    assertNoLinks(metaRoot, migrationDir);
    assertNoLinks(metaRoot, journalFile);
    assertNoLinks(metaRoot, backupsRoot);

    // `.fleet-plugin-migration`이 이미 존재하는데 저널이 없으면 사용자가 만든 폴더일 수 있으므로 건드리지 않는다.
    if (fs.existsSync(migrationDir) && !fs.existsSync(journalFile)) {
      const existingEntries = safeReaddir(migrationDir).filter((name) => !SKIP_NAMES.has(name));
      if (existingEntries.length > 0) {
        throw new Error(`${MIGRATION_DIR} already exists without a Fleet migration journal; left unchanged`);
      }
    }

    let journal = readJournal(journalFile, provider);

    // 이전 복원이 중간에 끊겼으면 먼저 복원을 마무리해 홈을 일관 상태로 되돌린 뒤 다시 분류한다.
    if (journal?.status === "rolling_back") {
      const finished = await executeRollback(provider, resolved, journal);
      if (finished.failed.length) return recordOutcome({ ...finished, provider, home: resolved });
      journal = readJournal(journalFile, provider);
    }

    // 이전 완료 후 남은 본인 소유 백업 폴더만 검증 후 조용히 걷는다.
    if (journal && (journal.status === "committed" || journal.status === "rolled_back")) {
      const oldBackup = backupDirOf(migrationDir, journal.migrationId);
      await removeOwnedBackupIfSafe(metaRoot, oldBackup, journal, report.warnings);
    }

    // 백업 도중 중단됐으면 홈은 건드리지 않은 상태이므로 본인 표식이 확인된 부분 백업만 정리하고 처음부터 다시 분류한다.
    if (journal?.status === "backing_up") {
      const partialBackup = backupDirOf(migrationDir, journal.migrationId);
      await removeOwnedBackupIfSafe(metaRoot, partialBackup, journal, report.warnings);
      journal = null;
    }

    // 이미 백업이 끝난 `deactivating` / `prepared` / `committing` 상태 — 기존 백업을 덮어쓰지 않고 등록 비활성화와 lease 만 유지한다.
    if (journal && (journal.status === "deactivating" || journal.status === "prepared" || journal.status === "committing")) {
      const backupDir = backupDirOf(migrationDir, journal.migrationId);
      assertNoLinks(metaRoot, backupDir);
      await verifyBackupIntegrity(backupDir, journal);
      const deactivatedChanged = await applyDeactivation(provider, resolved, journal.items);
      if (deactivatedChanged) report.changed = true;
      const lease = acquireLease ? newLease() : undefined;
      const nextStatus: JournalStatus = journal.status === "committing" ? "committing" : "prepared";
      const nextLeases = lease ? [...pruneLeases(journal.leases), lease] : pruneLeases(journal.leases);
      if (journal.status !== nextStatus || lease || (journal.leases?.length ?? 0) !== nextLeases.length) {
        const nextJournal: MigrationJournal = {
          ...journal,
          status: nextStatus,
          leases: nextLeases,
          updatedAt: new Date().toISOString(),
        };
        writeAtomically(journalFile, `${JSON.stringify(nextJournal, null, 2)}\n`);
      }
      const classified = await classifyHome(provider, resolved);
      report.phase = "prepared";
      if (lease) report.leaseId = lease.id;
      if (journal.status === "deactivating") report.deactivated.push(...journal.items.map((item) => item.id));
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }

    // 신규 또는 `committed` / `rolled_back` 이후 — 현재 홈에 남은 Fleet 설치분을 분류한다.
    const classified = await classifyHome(provider, resolved);
    report.preserved.push(...classified.preserved);

    if (!classified.verified.length) {
      report.phase = "clean";
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }

    // 1) 고유 migrationId 아래 새 백업 폴더를 만들고(기존 폴더와 충돌 시 즉시 중단) 표식·해시를 검증한다.
    const migrationId = randomUUID();
    const backupDir = backupDirOf(migrationDir, migrationId);
    assertNoLinks(metaRoot, backupDir);
    if (fs.existsSync(backupDir)) throw new Error("migration backup path already exists; left unchanged");

    await fsp.mkdir(backupsRoot, { recursive: true, mode: 0o700 });
    await fsp.mkdir(backupDir, { mode: 0o700 });
    const marker: BackupMarker = {
      version: 1,
      migrationId,
      provider,
      createdAt: new Date().toISOString(),
    };
    writeAtomically(path.join(backupDir, BACKUP_MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`);

    const backingUp: MigrationJournal = {
      version: 1,
      migrationId,
      provider,
      status: "backing_up",
      items: classified.verified,
      hadStateFile: classified.hadStateFile,
      hadConfigFile: classified.hadConfigFile,
      leases: [],
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(backingUp, null, 2)}\n`);

    const stateFile = path.join(metaRoot, STATE_FILE);
    if (classified.hadStateFile) {
      assertNoLinks(metaRoot, stateFile);
      const rawState = await fsp.readFile(stateFile);
      const backupStateFile = path.join(backupDir, STATE_FILE);
      await fsp.writeFile(backupStateFile, rawState, { mode: 0o600 });
      if (!rawState.equals(await fsp.readFile(backupStateFile))) throw new Error("backup verification failed for fleet-plugins.json");
    }

    for (const item of classified.verified) {
      if (!item.hasFiles || !item.backupRelDir) continue;
      const srcDir = installedDirOf(provider, resolved, item.name);
      const dstDir = path.join(backupDir, "files", item.backupRelDir);
      await fsp.mkdir(path.dirname(dstDir), { recursive: true, mode: 0o700 });
      await copyTree(srcDir, dstDir);
      const copiedHash = await hashTree(dstDir);
      if (copiedHash !== item.installedHash) {
        throw new Error(`backup verification hash mismatch for "${item.name}"`);
      }
    }

    const deactivating: MigrationJournal = {
      ...backingUp,
      status: "deactivating",
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(deactivating, null, 2)}\n`);

    // 2) 백업 검증이 끝난 뒤에만 등록을 `enabled = false`로 비활성화한다.
    await applyDeactivation(provider, resolved, classified.verified);
    report.changed = true;
    report.deactivated.push(...classified.verified.map((item) => item.id));

    const lease = acquireLease ? newLease() : undefined;
    const prepared: MigrationJournal = {
      ...deactivating,
      status: "prepared",
      leases: lease ? [lease] : [],
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(prepared, null, 2)}\n`);
    report.phase = "prepared";
    if (lease) report.leaseId = lease.id;
    attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
    return report;
  }

  // ── 2A단계: 세션 주입 성공 후 잔여 설치분·비활성 등록·백업 제거 ─────────────────

  async function runCommit(provider: PluginHomeProvider, resolved: string, _opts?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport> {
    const report = newReport(provider, resolved, "clean");
    const metaRoot = metaRootOf(provider, resolved);
    const migrationDir = path.join(metaRoot, MIGRATION_DIR);
    const journalFile = path.join(migrationDir, JOURNAL_FILE);
    assertNoLinks(metaRoot, migrationDir);
    assertNoLinks(metaRoot, journalFile);

    const journal = readJournal(journalFile, provider);
    if (!journal) {
      const classified = await classifyHome(provider, resolved);
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }
    if (journal.status === "committed") {
      await removeOwnedBackupIfSafe(metaRoot, backupDirOf(migrationDir, journal.migrationId), journal, report.warnings);
      const classified = await classifyHome(provider, resolved);
      report.phase = "committed";
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }
    if (journal.status !== "prepared" && journal.status !== "committing") {
      report.phase = journal.status === "rolled_back" ? "rolled_back" : "failed";
      if (report.phase === "failed") fail(report, "*", `cannot commit migration from status "${journal.status}"`);
      return report;
    }

    const backupDir = backupDirOf(migrationDir, journal.migrationId);
    assertNoLinks(metaRoot, backupDir);
    await verifyBackupIntegrity(backupDir, journal);

    const committing: MigrationJournal = {
      ...journal,
      status: "committing",
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(committing, null, 2)}\n`);

    const committedItems: MigrationItemRecord[] = [];
    const modifiedDuringCommit: MigrationItemRecord[] = [];

    for (const item of journal.items) {
      // prepare 와 commit 사이에 사용자가 홈 설정에서 해당 플러그인을 직접 수정·재활성화했다면 보존한다.
      if (isRegistrationModifiedByUser(provider, resolved, item)) {
        modifiedDuringCommit.push(item);
        report.preserved.push({ id: item.id, name: item.name, reason: "modified", detail: "registration was modified by user before commit; preserved" });
        continue;
      }

      if (item.hasFiles) {
        const targetDir = installedDirOf(provider, resolved, item.name);
        assertNoLinks(resolved, targetDir);
        if (fs.existsSync(targetDir)) {
          const stat = lstatOrNull(targetDir);
          if (!stat?.isDirectory()) {
            modifiedDuringCommit.push(item);
            report.preserved.push({ id: item.id, name: item.name, reason: "modified", detail: "installed directory was replaced before commit; preserved" });
            continue;
          }
          const currentHash = await hashTree(targetDir);
          if (currentHash !== item.installedHash) {
            // prepare 와 commit 사이에 사용자가 설치본을 고쳤으므로 삭제하지 않고 원래 등록까지 보존한다.
            modifiedDuringCommit.push(item);
            report.preserved.push({ id: item.id, name: item.name, reason: "modified", detail: "modified after prepare; preserved instead of deleting" });
            continue;
          }
          await removeInstalledDir(provider, resolved, item.name);
          report.changed = true;
        }
      }
      committedItems.push(item);
      if (!item.stateKey.startsWith(REMOVING)) report.removed.push(item.id);
    }

    // commit 직전 파일 수정으로 보존된 항목은(설정을 사용자가 직접 바꾼 경우가 아니면) 원래 등록을 되살린다.
    const needConfigRestore = modifiedDuringCommit.filter((item) => !isRegistrationModifiedByUser(provider, resolved, item));
    if (needConfigRestore.length) {
      await restoreConfigEntries(provider, resolved, needConfigRestore.map((item) => item.configBackup), journal.hadConfigFile);
    }

    // 실제 지운 항목들의 홈 등록을 제거한다.
    if (committedItems.length) {
      const removedConfig = await removeConfigEntries(provider, resolved, committedItems);
      if (removedConfig) report.changed = true;
    }

    // 과거 홈 배포가 남긴 빈 임시 스테이징 폴더가 있으면 함께 걷는다(링크 차단).
    const stagingDir = provider === "codex"
      ? path.join(resolved, "plugins", ".fleet-staging")
      : path.join(metaRoot, ".fleet-staging");
    if (fs.existsSync(stagingDir) && linkFree(provider === "codex" ? resolved : metaRoot, stagingDir)) {
      await fsp.rm(stagingDir, { recursive: true, force: true });
      report.changed = true;
    }

    // `fleet-plugins.json`에서 이전 완료 항목을 빼고, 남은 추적 항목이 없으면 파일 자체를 지운다.
    const stateFile = path.join(metaRoot, STATE_FILE);
    if (fs.existsSync(stateFile)) {
      assertNoLinks(metaRoot, stateFile);
      const validName = provider === "codex" ? codexNameOf : agyFolderOf;
      const currentState = readStateStrict(stateFile, validName);
      if (currentState) {
        const committedKeys = new Set(committedItems.map((item) => item.stateKey));
        const remainingEntries = Object.entries(currentState.plugins).filter(([key]) => !committedKeys.has(key));
        if (remainingEntries.length === 0) {
          await fsp.rm(stateFile, { force: true });
          report.changed = true;
        } else {
          const nextState: HomeState = { version: 1, plugins: Object.fromEntries(remainingEntries) };
          writeAtomically(stateFile, `${JSON.stringify(nextState, null, 2)}\n`);
          report.changed = true;
        }
      }
    }

    // `committed` 저널을 먼저 원자적으로 확정한 뒤 본인 소유 표식이 확인된 백업만 제거한다.
    const committed: MigrationJournal = {
      ...committing,
      status: "committed",
      items: committedItems,
      leases: [],
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(committed, null, 2)}\n`);
    await removeOwnedBackupIfSafe(metaRoot, backupDir, committed, report.warnings);

    const classified = await classifyHome(provider, resolved);
    for (const preserved of classified.preserved) {
      if (!report.preserved.some((existing) => existing.name === preserved.name && existing.reason === preserved.reason)) {
        report.preserved.push(preserved);
      }
    }
    report.phase = "committed";
    attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, report.preserved));
    return report;
  }

  // ── 2B단계: 세션 주입 실패 시 백업에서 복원 ────────────────────────────────────

  async function runRollback(provider: PluginHomeProvider, resolved: string, opts?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport> {
    const report = newReport(provider, resolved, "clean");
    const metaRoot = metaRootOf(provider, resolved);
    const migrationDir = path.join(metaRoot, MIGRATION_DIR);
    const journalFile = path.join(migrationDir, JOURNAL_FILE);
    assertNoLinks(metaRoot, migrationDir);
    assertNoLinks(metaRoot, journalFile);

    const journal = readJournal(journalFile, provider);
    if (!journal) {
      const classified = await classifyHome(provider, resolved);
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }
    if (journal.status === "committed") {
      const classified = await classifyHome(provider, resolved);
      report.phase = "committed";
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }
    if (journal.status === "rolled_back") {
      await removeOwnedBackupIfSafe(metaRoot, backupDirOf(migrationDir, journal.migrationId), journal, report.warnings);
      const classified = await classifyHome(provider, resolved);
      report.phase = "rolled_back";
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }
    if (journal.status === "backing_up") {
      const backupDir = backupDirOf(migrationDir, journal.migrationId);
      const done: MigrationJournal = { ...journal, status: "rolled_back", leases: [], updatedAt: new Date().toISOString() };
      writeAtomically(journalFile, `${JSON.stringify(done, null, 2)}\n`);
      await removeOwnedBackupIfSafe(metaRoot, backupDir, done, report.warnings);
      const classified = await classifyHome(provider, resolved);
      report.phase = "rolled_back";
      report.preserved.push(...classified.preserved);
      attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
      return report;
    }

    // 동시 세션 lease 확인 — 다른 세션이 아직 이 홈에서 준비·주입 중이면 복원을 보류해 형제 세션을 방해하지 않는다.
    if (!opts?.force && journal.status !== "rolling_back") {
      const active = pruneLeases(journal.leases);
      if (opts?.leaseId) {
        const remaining = active.filter((lease) => lease.id !== opts.leaseId);
        if (remaining.length > 0) {
          const updated: MigrationJournal = { ...journal, leases: remaining, updatedAt: new Date().toISOString() };
          writeAtomically(journalFile, `${JSON.stringify(updated, null, 2)}\n`);
          const classified = await classifyHome(provider, resolved);
          report.phase = "prepared";
          report.preserved.push(...classified.preserved);
          report.warnings.push("rollback deferred while another session is active on this home");
          attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
          return report;
        }
      } else if (active.length > 1) {
        const classified = await classifyHome(provider, resolved);
        report.phase = "prepared";
        report.preserved.push(...classified.preserved);
        report.warnings.push("rollback deferred while multiple sessions hold active migration leases");
        attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
        return report;
      }
    }

    return executeRollback(provider, resolved, journal);
  }

  async function executeRollback(
    provider: PluginHomeProvider,
    resolved: string,
    journal: MigrationJournal,
  ): Promise<PluginHomeMigrationReport> {
    const report = newReport(provider, resolved, "rolled_back");
    const metaRoot = metaRootOf(provider, resolved);
    const migrationDir = path.join(metaRoot, MIGRATION_DIR);
    const journalFile = path.join(migrationDir, JOURNAL_FILE);
    const backupDir = backupDirOf(migrationDir, journal.migrationId);
    assertNoLinks(metaRoot, backupDir);

    const rollingBack: MigrationJournal = {
      ...journal,
      status: "rolling_back",
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(rollingBack, null, 2)}\n`);

    await verifyBackupIntegrity(backupDir, journal);

    const restoredConfigs: (BackupCodexConfigItem | BackupAgyConfigItem)[] = [];
    for (const item of journal.items) {
      if (item.hasFiles && item.backupRelDir) {
        const targetDir = installedDirOf(provider, resolved, item.name);
        const backupItemDir = path.join(backupDir, "files", item.backupRelDir);
        assertNoLinks(resolved, targetDir);
        const exists = fs.existsSync(targetDir);
        let shouldRestoreFiles = !exists;
        if (exists) {
          const stat = lstatOrNull(targetDir);
          const currentHash = stat?.isDirectory() ? await hashTree(targetDir).catch(() => null) : null;
          if (currentHash !== item.installedHash) {
            if (journal.status === "committing" || journal.status === "rolling_back") {
              shouldRestoreFiles = true;
            } else {
              // prepare 상태에서 사용자가 직접 수정한 파일은 백업으로 덮지 않고 보존한다.
              report.warnings.push(`skipped overwriting user-modified plugin "${item.name}" during rollback`);
              report.preserved.push({ id: item.id, name: item.name, reason: "modified", detail: "modified after prepare; kept during rollback" });
              continue;
            }
          }
        }
        if (shouldRestoreFiles) {
          await restoreDirAtomically(migrationDir, backupItemDir, targetDir);
          const restoredHash = await hashTree(targetDir);
          if (restoredHash !== item.installedHash) {
            throw new Error(`restored hash mismatch for "${item.name}"`);
          }
          report.changed = true;
        }
      }
      // 작업 중 사용자가 해당 플러그인 설정을 직접 바꾼 경우(예: 직접 다시 켠 경우)는 사용자 설정을 보존한다.
      if (!isRegistrationModifiedByUser(provider, resolved, item)) {
        restoredConfigs.push(item.configBackup);
      }
      report.restored.push(item.id);
    }

    if (restoredConfigs.length) {
      const configChanged = await restoreConfigEntries(provider, resolved, restoredConfigs, journal.hadConfigFile);
      if (configChanged) report.changed = true;
    }

    const stateFile = path.join(metaRoot, STATE_FILE);
    const backupStateFile = path.join(backupDir, STATE_FILE);
    if (journal.hadStateFile && fs.existsSync(backupStateFile)) {
      assertNoLinks(metaRoot, stateFile);
      const raw = await fsp.readFile(backupStateFile, "utf8");
      if (readText(stateFile) !== raw) {
        writeAtomically(stateFile, raw);
        report.changed = true;
      }
    }

    const rolledBack: MigrationJournal = {
      ...rollingBack,
      status: "rolled_back",
      leases: [],
      updatedAt: new Date().toISOString(),
    };
    writeAtomically(journalFile, `${JSON.stringify(rolledBack, null, 2)}\n`);
    await removeOwnedBackupIfSafe(metaRoot, backupDir, rolledBack, report.warnings);

    const classified = await classifyHome(provider, resolved);
    for (const preserved of classified.preserved) {
      if (!report.preserved.some((existing) => existing.name === preserved.name && existing.reason === preserved.reason)) {
        report.preserved.push(preserved);
      }
    }
    attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, report.preserved));
    return report;
  }

  // ── 읽기 전용 검사 ────────────────────────────────────────────────────────────

  async function runInspect(provider: PluginHomeProvider, resolved: string): Promise<PluginHomeMigrationReport> {
    const report = newReport(provider, resolved, "clean");
    const metaRoot = metaRootOf(provider, resolved);
    if (!fs.existsSync(metaRoot)) return report;
    const rootStat = lstatOrNull(resolved);
    if (rootStat?.isSymbolicLink()) throw new Error("plugin home itself is a symbolic link");
    const journalFile = path.join(metaRoot, MIGRATION_DIR, JOURNAL_FILE);
    const journal = linkFree(metaRoot, journalFile) ? readJournal(journalFile, provider) : null;
    const classified = await classifyHome(provider, resolved);
    report.preserved.push(...classified.preserved);
    if (journal?.status === "prepared" || journal?.status === "committing" || journal?.status === "deactivating") {
      report.phase = "prepared";
    } else if (journal?.status === "committed" && !classified.verified.length) {
      report.phase = "committed";
    } else if (journal?.status === "rolled_back" && !classified.verified.length) {
      report.phase = "rolled_back";
    } else {
      report.phase = "clean";
    }
    attachDuplicates(report, scanDuplicates(provider, resolved, desired(), options.mcpServersOf, classified.preserved));
    return report;
  }

  const runGuarded = (
    provider: PluginHomeProvider,
    home: string,
    op: (resolved: string) => Promise<PluginHomeMigrationReport>,
    busyWarning: string,
  ): Promise<PluginHomeMigrationReport> => {
    const resolved = path.resolve(home);
    return withHomeLock(
      provider,
      resolved,
      async () => {
        try { return recordOutcome(await op(resolved)); }
        catch (error) {
          const report = newReport(provider, resolved, "failed");
          fail(report, "*", messageOf(error));
          return recordOutcome(report);
        }
      },
      () => {
        const report = newReport(provider, resolved, "busy");
        report.warnings.push(busyWarning);
        return report;
      },
      () => newReport(provider, resolved, "clean"),
    );
  };

  const prepareHome = (provider: PluginHomeProvider, home: string, opts?: PluginHomePrepareOptions): Promise<PluginHomeMigrationReport> =>
    runGuarded(provider, home, (resolved) => runPrepare(provider, resolved, opts?.acquireLease ?? true), "plugin home is busy; migration prepare skipped");

  const commitHome = (provider: PluginHomeProvider, home: string, opts?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport> =>
    runGuarded(provider, home, (resolved) => runCommit(provider, resolved, opts), "plugin home is busy; migration commit skipped");

  const rollbackHome = (provider: PluginHomeProvider, home: string, opts?: PluginHomeMigrationOptions): Promise<PluginHomeMigrationReport> =>
    runGuarded(provider, home, (resolved) => runRollback(provider, resolved, opts), "plugin home is busy; migration rollback skipped");

  const inspectHome = (provider: PluginHomeProvider, home: string): Promise<PluginHomeMigrationReport> => {
    const resolved = path.resolve(home);
    return serialHome(`${provider}:${resolved}`, async () => {
      try { return await runInspect(provider, resolved); }
      catch (error) {
        const report = newReport(provider, resolved, "failed");
        fail(report, "*", messageOf(error));
        return report;
      }
    });
  };

  const prepareAll = async (): Promise<readonly PluginHomeMigrationReport[]> => {
    let homes: readonly PluginHome[] = [];
    try { homes = await options.listPluginHomes(); } catch (error) { console.warn(`[commodore] plugin homes unavailable: ${messageOf(error)}`); return []; }
    // `prepareAll`은 특정 세션 주입 수명 주기에 묶이지 않으므로 lease 를 열어두지 않는다.
    const reports = await Promise.all(homes.map((home) => prepareHome(home.provider, home.home, { acquireLease: false })));
    for (const report of reports) {
      for (const failure of report.failed) console.warn(`[commodore] ${report.provider} plugin home migration failed for ${failure.id}: ${failure.reason}`);
      for (const dup of report.duplicates) console.warn(`[commodore] ${report.provider} plugin home duplicate ${dup.kind} "${dup.name}" (${dup.homeSource}: ${dup.homeItem}) overlaps ${dup.fleetPluginId}`);
    }
    return reports;
  };

  const toSyncReport = (report: PluginHomeMigrationReport): PluginHomeSyncReport => ({
    ...report,
    installed: [],
    updated: [],
  });

  return {
    prepareHome,
    prepareAll,
    commitHome,
    rollbackHome,
    inspectHome,
    failures(): readonly PluginHomeMigrationReport[] {
      return [...lastFailures.values()];
    },
    duplicates(): readonly PluginHomeMigrationReport[] {
      return [...lastDuplicates.values()];
    },

    // ── 기존 호출부(`server.ts`·`runtime-port.ts`) 무수정 호환 브리지 ───────────
    // 홈 설치·변환·등록은 중단되었으며 `syncPlugins`/`syncAll`은 고아 lease 없이 1단계 안전 이전만 수행한다.
    async syncPlugins(provider: PluginHomeProvider, home: string): Promise<PluginHomeSyncReport> {
      return toSyncReport(await prepareHome(provider, home, { acquireLease: false }));
    },
    async syncAll(): Promise<readonly PluginHomeSyncReport[]> {
      return (await prepareAll()).map(toSyncReport);
    },
    async codexSessionPlugins(_home: string, allow: readonly string[]): Promise<CodexSessionPlugins> {
      return { config: { plugins: {} }, missing: [...new Set(allow.map(realOrResolved))] };
    },
    async agySessionPlugins(_home: string, allow: readonly string[], _sessionOptions?: { readonly tempRoot?: string; readonly signal?: AbortSignal }): Promise<AgySessionPlugins> {
      return { additionalRoots: [], plugins: [], missing: [...new Set(allow.map(realOrResolved))], dispose: async () => undefined };
    },
  };
}

export type PluginHomes = ReturnType<typeof createPluginHomes>;

// ── 소유권 판별 (기록 + 경로 + 내용) ───────────────────────────────────────────

async function classifyHome(provider: PluginHomeProvider, resolved: string): Promise<ClassifiedHome> {
  return provider === "codex" ? classifyCodexHome(resolved) : classifyAgyHome(resolved);
}

async function classifyCodexHome(resolved: string): Promise<ClassifiedHome> {
  const stateFile = path.join(resolved, STATE_FILE);
  const configFile = path.join(resolved, "config.toml");
  const cacheRoot = path.join(resolved, "plugins", "cache");
  const fleetCacheRoot = path.join(cacheRoot, CODEX_MARKETPLACE);
  for (const target of [stateFile, configFile, cacheRoot, fleetCacheRoot]) assertNoLinks(resolved, target);

  const hadStateFile = fs.existsSync(stateFile);
  const hadConfigFile = fs.existsSync(configFile);
  const configText = hadConfigFile ? fs.readFileSync(configFile, "utf8") : "";
  // 쓰기 전 검증 — 손상된 `config.toml`이나 닫히지 않은 다중행 문자열이면 안전하게 중단한다.
  if (hadConfigFile) parseTomlDocumentStrict(configText);

  const state = hadStateFile ? readStateStrict(stateFile, codexNameOf) : { version: 1 as const, plugins: {} };
  if (hadStateFile && !state) throw new Error("fleet-plugins.json is unreadable or invalid; home preserved");

  const verified: MigrationItemRecord[] = [];
  const preserved: PreservedPluginItem[] = [];
  const trackedNames = new Set<string>();

  for (const [stateKey, entry] of Object.entries(state?.plugins ?? {})) {
    trackedNames.add(entry.name);
    const nameDir = path.join(fleetCacheRoot, entry.name);
    const localDir = path.join(nameDir, CODEX_VERSION_DIR);
    assertNoLinks(resolved, nameDir);
    assertNoLinks(resolved, localDir);

    const pluginId = `${entry.name}@${CODEX_MARKETPLACE}`;
    const configBackup = captureCodexConfig(configText, pluginId);
    const hasDir = fs.existsSync(nameDir);

    if (!hasDir) {
      verified.push({
        stateKey,
        id: stateKey,
        name: entry.name,
        source: entry.source,
        installedHash: entry.installedHash,
        hasFiles: false,
        configBackup,
      });
      continue;
    }

    // `plugins/cache/fleet/<name>` 안에 `local` 외에 사용자가 둔 형제 항목이 섞여 있으면 보존한다.
    const siblings = safeReaddir(nameDir).filter((item) => !SKIP_NAMES.has(item));
    if (siblings.some((item) => item !== CODEX_VERSION_DIR)) {
      preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: "extra user entries exist beside local cache" });
      continue;
    }

    const localStat = lstatOrNull(localDir);
    if (!localStat?.isDirectory()) {
      preserved.push({ id: stateKey, name: entry.name, reason: "unknown", detail: "expected local plugin directory is missing" });
      continue;
    }

    const codexManifestFile = path.join(localDir, ".codex-plugin", "plugin.json");
    if (!linkFree(localDir, codexManifestFile) || !lstatOrNull(codexManifestFile)?.isFile()) {
      preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: "missing .codex-plugin/plugin.json marker" });
      continue;
    }
    const codexManifest = readJsonStrict(codexManifestFile);
    if (!codexManifest || codexManifest.name !== entry.name) {
      preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: ".codex-plugin/plugin.json name does not match record" });
      continue;
    }

    const actualHash = await hashTree(localDir);
    if (entry.installedHash) {
      if (actualHash !== entry.installedHash) {
        preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: "installed files differ from recorded installedHash" });
        continue;
      }
    } else {
      const fallback = await verifyCodexAgainstSource(localDir, entry.source, entry.sourceHash);
      if (fallback !== "verified") {
        preserved.push({
          id: stateKey,
          name: entry.name,
          reason: fallback === "modified" ? "modified" : "unknown",
          detail: fallback === "modified" ? "installed files differ from plugin source" : "missing installedHash and source cannot be verified",
        });
        continue;
      }
    }

    verified.push({
      stateKey,
      id: stateKey,
      name: entry.name,
      source: entry.source,
      installedHash: actualHash,
      hasFiles: true,
      backupRelDir: entry.name,
      configBackup,
    });
  }

  const unknownFleetNames = new Set<string>();
  for (const name of safeReaddir(fleetCacheRoot)) {
    if (name.startsWith(".") || trackedNames.has(name)) continue;
    unknownFleetNames.add(name);
  }
  for (const row of listCodexConfigPlugins(configText)) {
    if (row.id.endsWith(`@${CODEX_MARKETPLACE}`)) {
      const name = row.id.slice(0, -(CODEX_MARKETPLACE.length + 1));
      if (!trackedNames.has(name)) unknownFleetNames.add(name);
    }
  }
  for (const name of [...unknownFleetNames].sort()) {
    preserved.push({ name, reason: "unknown", detail: `untracked Codex "${name}@${CODEX_MARKETPLACE}" installation` });
  }

  const userIds = new Set<string>();
  for (const marketplace of safeReaddir(cacheRoot)) {
    if (marketplace === CODEX_MARKETPLACE || marketplace.startsWith(".")) continue;
    for (const name of safeReaddir(path.join(cacheRoot, marketplace))) {
      if (!name.startsWith(".")) userIds.add(`${name}@${marketplace}`);
    }
  }
  for (const row of listCodexConfigPlugins(configText)) {
    if (!row.id.endsWith(`@${CODEX_MARKETPLACE}`)) userIds.add(row.id);
  }
  for (const id of [...userIds].sort()) {
    preserved.push({ id, name: id.split("@")[0] ?? id, reason: "user", detail: `user Codex plugin "${id}"` });
  }

  return { verified, preserved, hadStateFile, hadConfigFile };
}

async function classifyAgyHome(resolved: string): Promise<ClassifiedHome> {
  const agyRoot = path.dirname(resolved);
  const stateFile = path.join(agyRoot, STATE_FILE);
  const pluginsDir = path.join(resolved, "config", "plugins");
  const configFile = path.join(resolved, "config", "config.json");
  assertNoLinks(agyRoot, stateFile);
  assertNoLinks(resolved, pluginsDir);
  assertNoLinks(resolved, configFile);

  const hadConfigFile = fs.existsSync(configFile);
  const config = readJsonStrict(configFile);
  if (!config) throw new Error("agy config/config.json is not a JSON object; left unchanged");
  const configPlugins = isRecord(config.plugins) ? config.plugins : {};

  const hadStateFile = fs.existsSync(stateFile);
  const state = hadStateFile ? readStateStrict(stateFile, agyFolderOf) : { version: 1 as const, plugins: {} };
  if (hadStateFile && !state) throw new Error("fleet-plugins.json is unreadable or invalid; home preserved");

  const verified: MigrationItemRecord[] = [];
  const preserved: PreservedPluginItem[] = [];
  const trackedNames = new Set<string>();

  for (const [stateKey, entry] of Object.entries(state?.plugins ?? {})) {
    trackedNames.add(entry.name);
    const dest = path.join(pluginsDir, entry.name);
    assertNoLinks(resolved, dest);

    const existedInConfig = Object.prototype.hasOwnProperty.call(configPlugins, entry.name);
    const configBackup: BackupAgyConfigItem = {
      kind: "antigravity",
      name: entry.name,
      existed: existedInConfig,
      ...(existedInConfig ? { value: structuredClone(configPlugins[entry.name]) } : {}),
    };

    if (!fs.existsSync(dest)) {
      verified.push({
        stateKey,
        id: stateKey,
        name: entry.name,
        source: entry.source,
        installedHash: entry.installedHash,
        hasFiles: false,
        configBackup,
      });
      continue;
    }

    const destStat = lstatOrNull(dest);
    if (!destStat?.isDirectory()) {
      preserved.push({ id: stateKey, name: entry.name, reason: "unknown", detail: "expected agy plugin directory is not a directory" });
      continue;
    }

    const markerFile = path.join(dest, AGY_OWNER_MARKER);
    const markerStat = lstatOrNull(markerFile);
    let markerId: string | null = null;
    if (markerStat) {
      if (!markerStat.isFile()) {
        preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: ".fleet-plugin-id is not a regular file" });
        continue;
      }
      markerId = readText(markerFile).trim();
      const markerMatches = stateKey.startsWith(REMOVING) ? markerId.length > 0 : markerId === stateKey;
      if (!markerMatches) {
        preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: ".fleet-plugin-id does not match Fleet record" });
        continue;
      }
    }

    const actualHash = await hashTree(dest);
    if (entry.installedHash) {
      if (actualHash !== entry.installedHash) {
        preserved.push({ id: stateKey, name: entry.name, reason: "modified", detail: "installed files differ from recorded installedHash" });
        continue;
      }
    } else {
      if (!markerId) {
        preserved.push({ id: stateKey, name: entry.name, reason: "unknown", detail: "missing installedHash and .fleet-plugin-id marker" });
        continue;
      }
      const fallback = await verifyAgyAgainstSource(dest, entry.source, entry.sourceHash);
      if (fallback !== "verified") {
        preserved.push({
          id: stateKey,
          name: entry.name,
          reason: fallback === "modified" ? "modified" : "unknown",
          detail: fallback === "modified" ? "installed files differ from plugin source" : "missing installedHash and source cannot be verified",
        });
        continue;
      }
    }

    verified.push({
      stateKey,
      id: stateKey.startsWith(REMOVING) && markerId ? markerId : stateKey,
      name: entry.name,
      source: entry.source,
      installedHash: actualHash,
      hasFiles: true,
      backupRelDir: entry.name,
      configBackup,
    });
  }

  const seenUnmanaged = new Set<string>();
  for (const name of safeReaddir(pluginsDir)) {
    if (name.startsWith(".") || trackedNames.has(name)) continue;
    seenUnmanaged.add(name);
    const markerFile = path.join(pluginsDir, name, AGY_OWNER_MARKER);
    if (lstatOrNull(markerFile)) {
      preserved.push({ name, reason: "unknown", detail: "agy plugin has .fleet-plugin-id without fleet-plugins.json record" });
    } else {
      preserved.push({ name, reason: "user", detail: `user agy plugin "${name}"` });
    }
  }
  for (const name of Object.keys(configPlugins).sort()) {
    if (trackedNames.has(name) || seenUnmanaged.has(name)) continue;
    preserved.push({ name, reason: "user", detail: `user agy plugin registration "${name}"` });
  }

  return { verified, preserved, hadStateFile, hadConfigFile };
}

/** `installedHash` 없는 과거 Codex 기록 — 원본 트리와 양방향 대조해 무수정 변환본인지 판별한다. */
async function verifyCodexAgainstSource(localDir: string, sourceDir: string, sourceHash: string): Promise<"verified" | "modified" | "unknown"> {
  if (!sourceDir || !path.isAbsolute(sourceDir)) return "unknown";
  const srcStat = lstatOrNull(sourceDir);
  if (!srcStat?.isDirectory() || srcStat.isSymbolicLink()) return "unknown";
  if (fs.existsSync(path.join(localDir, ".claude-plugin"))) return "modified";

  const expectedSourceHex = extractHashHex(sourceHash);
  if (expectedSourceHex) {
    const actualSourceHex = await hashTree(sourceDir).catch(() => null);
    if (actualSourceHex !== expectedSourceHex) return "unknown";
  }

  const installedFiles = await listRelativeEntries(localDir);
  const sourceFiles = await listRelativeEntries(sourceDir);
  const sourceMap = new Map(sourceFiles.map((entry) => [entry.rel, entry]));
  const installedMap = new Map(installedFiles.map((entry) => [entry.rel, entry]));

  let comparedAny = false;
  for (const entry of installedFiles) {
    if (entry.kind === "dir") continue;
    if (CODEX_GENERATED_FILES.has(entry.rel)) continue;
    const match = sourceMap.get(entry.rel);
    if (!match) return "modified";
    if (!(await sameEntry(localDir, sourceDir, entry, match))) return "modified";
    comparedAny = true;
  }
  for (const entry of sourceFiles) {
    if (entry.kind === "dir") continue;
    if (entry.rel.startsWith(".claude-plugin/") || CODEX_GENERATED_FILES.has(entry.rel)) continue;
    if (!installedMap.has(entry.rel)) return "modified";
  }
  return comparedAny ? "verified" : "unknown";
}

/** `installedHash` 없는 과거 agy 기록 — 원본의 스킬·파일과 대조해 무수정 설치본인지 판별한다. */
async function verifyAgyAgainstSource(destDir: string, sourceDir: string, sourceHash: string): Promise<"verified" | "modified" | "unknown"> {
  if (!sourceDir || !path.isAbsolute(sourceDir)) return "unknown";
  const srcStat = lstatOrNull(sourceDir);
  if (!srcStat?.isDirectory() || srcStat.isSymbolicLink()) return "unknown";

  const expectedSourceHex = extractHashHex(sourceHash);
  if (expectedSourceHex) {
    const actualSourceHex = await hashTree(sourceDir).catch(() => null);
    if (actualSourceHex !== expectedSourceHex) return "unknown";
  }

  const installedFiles = await listRelativeEntries(destDir);
  const sourceFiles = await listRelativeEntries(sourceDir);
  const sourceMap = new Map(sourceFiles.map((entry) => [entry.rel, entry]));
  const installedMap = new Map(installedFiles.map((entry) => [entry.rel, entry]));

  let comparedAny = false;
  for (const entry of installedFiles) {
    if (entry.kind === "dir") continue;
    if (AGY_GENERATED_FILES.has(entry.rel)) continue;
    const match = sourceMap.get(entry.rel);
    if (!match) return "modified";
    if (!(await sameEntry(destDir, sourceDir, entry, match))) return "modified";
    comparedAny = true;
  }
  for (const entry of sourceFiles) {
    if (entry.kind === "dir") continue;
    if (!entry.rel.startsWith("skills/")) continue;
    if (!installedMap.has(entry.rel)) return "modified";
  }
  return comparedAny ? "verified" : "unknown";
}

function extractHashHex(recorded: string): string | null {
  if (!recorded) return null;
  const idx = recorded.indexOf(":");
  const hex = idx >= 0 ? recorded.slice(idx + 1) : recorded;
  return /^[0-9a-f]{64}$/i.test(hex) ? hex.toLowerCase() : null;
}

interface RelativeEntry {
  readonly rel: string;
  readonly kind: "file" | "dir" | "symlink";
}

async function listRelativeEntries(root: string): Promise<RelativeEntry[]> {
  const out: RelativeEntry[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true }))
      .filter((entry) => !SKIP_NAMES.has(entry.name))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.push({ rel: relPath, kind: "symlink" });
      else if (entry.isDirectory()) { out.push({ rel: relPath, kind: "dir" }); await walk(path.join(dir, entry.name), relPath); }
      else if (entry.isFile()) out.push({ rel: relPath, kind: "file" });
    }
  };
  await walk(root, "");
  return out;
}

async function sameEntry(rootA: string, rootB: string, a: RelativeEntry, b: RelativeEntry): Promise<boolean> {
  if (a.kind !== b.kind) return false;
  const fullA = path.join(rootA, a.rel);
  const fullB = path.join(rootB, b.rel);
  if (a.kind === "symlink") return (await fsp.readlink(fullA)) === (await fsp.readlink(fullB));
  if (a.kind === "file") {
    const [statA, statB] = await Promise.all([fsp.stat(fullA), fsp.stat(fullB)]);
    if (Boolean(statA.mode & 0o111) !== Boolean(statB.mode & 0o111) || statA.size !== statB.size) return false;
    const [bufA, bufB] = await Promise.all([fsp.readFile(fullA), fsp.readFile(fullB)]);
    return bufA.equals(bufB);
  }
  return true;
}

// ── 백업 소유 확인 · 무결성 · 파일 복원/삭제 ───────────────────────────────────

function verifyBackupMarker(backupDir: string, journal: MigrationJournal): boolean {
  const markerFile = path.join(backupDir, BACKUP_MARKER_FILE);
  const stat = lstatOrNull(markerFile);
  if (!stat?.isFile()) return false;
  const raw = readJsonStrict(markerFile);
  return Boolean(raw && raw.version === 1 && raw.migrationId === journal.migrationId && raw.provider === journal.provider);
}

/**
 * 본인 소유 표식(`BACKUP_MARKER_FILE`)과 허용 엔트리만 확인된 백업 폴더만 안전하게 지운다.
 * 사용자가 만든 폴더이거나 예상 밖 파일이 섞여 있으면 절대 통째로 삭제하지 않고 보존한다.
 */
async function removeOwnedBackupIfSafe(metaRoot: string, backupDir: string, journal: MigrationJournal, warnings: string[]): Promise<void> {
  if (!fs.existsSync(backupDir)) return;
  if (!linkFree(metaRoot, backupDir)) {
    warnings.push("skipped removing symlinked backup directory");
    return;
  }
  if (!verifyBackupMarker(backupDir, journal)) {
    warnings.push("skipped removing unverified backup directory without matching Fleet marker");
    return;
  }
  const entries = safeReaddir(backupDir).filter((name) => !SKIP_NAMES.has(name));
  const unexpected = entries.filter((name) => !BACKUP_ALLOWED_ENTRIES.has(name));
  if (unexpected.length > 0) {
    warnings.push(`preserved backup directory containing unexpected entries (${unexpected.join(", ")})`);
    return;
  }
  await fsp.rm(backupDir, { recursive: true, force: true });
}

async function verifyBackupIntegrity(backupDir: string, journal: MigrationJournal): Promise<void> {
  if (!fs.existsSync(backupDir)) throw new Error("migration backup directory is missing");
  if (!verifyBackupMarker(backupDir, journal)) throw new Error("migration backup marker is missing or does not match journal");
  if (journal.hadStateFile && !fs.existsSync(path.join(backupDir, STATE_FILE))) {
    throw new Error("migration backup is missing fleet-plugins.json");
  }
  for (const item of journal.items) {
    if (!item.hasFiles || !item.backupRelDir) continue;
    const dir = path.join(backupDir, "files", item.backupRelDir);
    if (!fs.existsSync(dir)) throw new Error(`migration backup is missing files for "${item.name}"`);
    const hash = await hashTree(dir);
    if (hash !== item.installedHash) throw new Error(`migration backup hash mismatch for "${item.name}"`);
  }
}

function installedDirOf(provider: PluginHomeProvider, resolved: string, name: string): string {
  return provider === "codex"
    ? path.join(resolved, "plugins", "cache", CODEX_MARKETPLACE, name, CODEX_VERSION_DIR)
    : path.join(resolved, "config", "plugins", name);
}

async function removeInstalledDir(provider: PluginHomeProvider, resolved: string, name: string): Promise<void> {
  if (provider === "codex") {
    const fleetCacheRoot = path.join(resolved, "plugins", "cache", CODEX_MARKETPLACE);
    const nameDir = path.join(fleetCacheRoot, name);
    const localDir = path.join(nameDir, CODEX_VERSION_DIR);
    assertNoLinks(resolved, localDir);
    await fsp.rm(localDir, { recursive: true, force: true });
    const remaining = safeReaddir(nameDir).filter((entry) => !SKIP_NAMES.has(entry));
    if (remaining.length === 0) await fsp.rm(nameDir, { recursive: true, force: true });
    const fleetRemaining = safeReaddir(fleetCacheRoot).filter((entry) => !SKIP_NAMES.has(entry));
    if (fleetRemaining.length === 0) await fsp.rm(fleetCacheRoot, { recursive: true, force: true }).catch(() => undefined);
  } else {
    const dest = path.join(resolved, "config", "plugins", name);
    assertNoLinks(resolved, dest);
    await fsp.rm(dest, { recursive: true, force: true });
  }
}

async function restoreDirAtomically(migrationDir: string, backupItemDir: string, targetDir: string): Promise<void> {
  const staging = path.join(migrationDir, `restore-${randomUUID()}`);
  const old = path.join(migrationDir, `restore-old-${randomUUID()}`);
  try {
    await copyTree(backupItemDir, staging);
    await fsp.mkdir(path.dirname(targetDir), { recursive: true });
    let moved = false;
    try { await fsp.rename(targetDir, old); moved = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    try { await fsp.rename(staging, targetDir); }
    catch (error) { if (moved) await fsp.rename(old, targetDir).catch(() => undefined); throw error; }
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.rm(old, { recursive: true, force: true });
  }
}

// ── 설정 비활성화 / 사용자 재변경 감지 / 제거 / 복원 ───────────────────────────

/** prepare 가 `enabled = false`로 내려 둔 뒤 사용자가 해당 플러그인 설정을 직접 수정·재활성화했는지 확인한다. */
function isRegistrationModifiedByUser(provider: PluginHomeProvider, resolved: string, item: MigrationItemRecord): boolean {
  if (provider === "codex") {
    const configFile = path.join(resolved, "config.toml");
    if (!fs.existsSync(configFile)) return false;
    const text = fs.readFileSync(configFile, "utf8");
    const targetId = `${item.name}@${CODEX_MARKETPLACE}`;
    const row = listCodexConfigPlugins(text).find((entry) => entry.id === targetId);
    if (row?.enabled === true) return true;
    // 사용자가 `[plugins."<name>@fleet"]` 표 안에 `enabled` 외의 새 키를 직접 넣었는지 확인한다.
    const { blocks } = parseTomlDocumentStrict(text);
    const backup = item.configBackup.kind === "codex" ? item.configBackup : null;
    const backupKeys = new Set<string>(["enabled"]);
    if (backup) {
      for (const raw of backup.pluginRawBlocks) {
        for (const line of raw.split(/\r?\n/).slice(1)) {
          const assign = parseTomlAssignment(line);
          if (assign) backupKeys.add(assign.keyPath.join("."));
        }
      }
    }
    for (const block of blocks) {
      if (!isPluginBlock(block, targetId)) continue;
      for (let i = 1; i < block.lines.length; i++) {
        const entry = block.lines[i]!;
        if (entry.insideMultiline) continue;
        const assign = parseTomlAssignment(entry.text);
        if (assign && !backupKeys.has(assign.keyPath.join("."))) return true;
      }
    }
    return false;
  }
  const configFile = path.join(resolved, "config", "config.json");
  if (!fs.existsSync(configFile)) return false;
  const config = readJsonStrict(configFile);
  if (!config || !isRecord(config.plugins)) return false;
  const row = config.plugins[item.name];
  if (!isRecord(row)) return false;
  if (row.enabled === true) return true;
  const backup = item.configBackup.kind === "antigravity" && isRecord(item.configBackup.value) ? item.configBackup.value : {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "enabled") continue;
    if (JSON.stringify(backup[key]) !== JSON.stringify(value)) return true;
  }
  return false;
}

async function applyDeactivation(provider: PluginHomeProvider, resolved: string, items: readonly MigrationItemRecord[]): Promise<boolean> {
  if (!items.length) return false;
  if (provider === "codex") {
    const configFile = path.join(resolved, "config.toml");
    assertNoLinks(resolved, configFile);
    const before = readText(configFile);
    const next = deactivateCodexConfig(before, items.map((item) => ({
      pluginId: `${item.name}@${CODEX_MARKETPLACE}`,
      hasFiles: item.hasFiles && fs.existsSync(installedDirOf(provider, resolved, item.name)),
    })));
    if (!next.changed) return false;
    writeAtomically(configFile, next.text);
    return true;
  }
  const configFile = path.join(resolved, "config", "config.json");
  assertNoLinks(resolved, configFile);
  return writeAgyConfig(configFile, items.map((item) => item.name), []);
}

async function removeConfigEntries(provider: PluginHomeProvider, resolved: string, items: readonly MigrationItemRecord[]): Promise<boolean> {
  if (!items.length) return false;
  if (provider === "codex") {
    const configFile = path.join(resolved, "config.toml");
    if (!fs.existsSync(configFile)) return false;
    assertNoLinks(resolved, configFile);
    const before = fs.readFileSync(configFile, "utf8");
    const next = removeCodexConfig(before, items.map((item) => `${item.name}@${CODEX_MARKETPLACE}`));
    if (!next.changed) return false;
    writeAtomically(configFile, next.text);
    return true;
  }
  const configFile = path.join(resolved, "config", "config.json");
  if (!fs.existsSync(configFile)) return false;
  assertNoLinks(resolved, configFile);
  return writeAgyConfig(configFile, [], items.map((item) => item.name));
}

async function restoreConfigEntries(
  provider: PluginHomeProvider,
  resolved: string,
  backups: readonly (BackupCodexConfigItem | BackupAgyConfigItem)[],
  hadConfigFile: boolean,
): Promise<boolean> {
  if (!backups.length) return false;
  if (provider === "codex") {
    const configFile = path.join(resolved, "config.toml");
    assertNoLinks(resolved, configFile);
    const codexBackups = backups.filter((item): item is BackupCodexConfigItem => item.kind === "codex");
    const existedNow = fs.existsSync(configFile);
    const before = existedNow ? fs.readFileSync(configFile, "utf8") : "";
    const next = restoreCodexConfig(before, codexBackups);
    if (!hadConfigFile && next.text.trim() === "") {
      if (existedNow) { await fsp.rm(configFile, { force: true }); return true; }
      return false;
    }
    if (!next.changed && existedNow) return false;
    writeAtomically(configFile, next.text);
    return true;
  }

  const configFile = path.join(resolved, "config", "config.json");
  assertNoLinks(resolved, configFile);
  const agyBackups = backups.filter((item): item is BackupAgyConfigItem => item.kind === "antigravity");
  const existedNow = fs.existsSync(configFile);
  const config = readJsonStrict(configFile);
  if (!config) throw new Error("agy config/config.json is not a JSON object; cannot restore");
  const plugins: Record<string, unknown> = isRecord(config.plugins) ? { ...config.plugins } : {};
  let changed = false;
  for (const item of agyBackups) {
    if (item.existed) {
      if (JSON.stringify(plugins[item.name]) !== JSON.stringify(item.value)) {
        plugins[item.name] = structuredClone(item.value);
        changed = true;
      }
    } else if (item.name in plugins) {
      delete plugins[item.name];
      changed = true;
    }
  }
  if (!changed) return false;
  const nextConfig: Record<string, unknown> = { ...config };
  if (Object.keys(plugins).length || isRecord(config.plugins)) nextConfig.plugins = plugins;
  if (!hadConfigFile && Object.keys(nextConfig).length === 1 && isRecord(nextConfig.plugins) && Object.keys(nextConfig.plugins).length === 0) {
    if (existedNow) { await fsp.rm(configFile, { force: true }); return true; }
    return false;
  }
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  writeAtomically(configFile, `${JSON.stringify(nextConfig, null, 2)}\n`);
  return true;
}

// ── 중복 탐지 (플러그인명 · 스킬명 · MCP 서버명) ───────────────────────────────

function scanDuplicates(
  provider: PluginHomeProvider,
  resolved: string,
  managed: readonly ManagedPluginSource[],
  mcpServersOf: PluginHomesOptions["mcpServersOf"],
  preserved: readonly PreservedPluginItem[],
): PluginHomeDuplicate[] {
  if (!managed.length) return [];

  const managedInfo = managed.map((plugin) => {
    const manifest = marketplaceManifest(plugin.path, plugin.name) ?? undefined;
    const skills = discoverSkillNames(plugin.path, manifest);
    const mcps = mcpServersOf(plugin.path, plugin.name, manifest);
    const providerName = provider === "codex" ? codexNameOf(plugin.name) : agyFolderOf(plugin.name);
    return {
      plugin,
      pluginNames: new Set([plugin.name.toLowerCase(), ...(providerName ? [providerName.toLowerCase()] : [])]),
      skills: new Map(skills.map((name) => [name.toLowerCase(), name])),
      mcps: new Map(mcps.flatMap((row) => [
        [row.server.toLowerCase(), row.server] as const,
        [row.name.toLowerCase(), row.name] as const,
      ])),
    };
  });

  const duplicates: PluginHomeDuplicate[] = [];
  const seen = new Set<string>();
  const addDup = (dup: PluginHomeDuplicate) => {
    const key = `${dup.kind}\0${dup.name.toLowerCase()}\0${dup.fleetPluginId}\0${dup.homeItem}`;
    if (seen.has(key)) return;
    seen.add(key);
    duplicates.push(dup);
  };

  const preservedByKey = new Map<string, PreservedReason>();
  for (const item of preserved) {
    if (item.id) preservedByKey.set(item.id, item.reason);
    preservedByKey.set(item.name, item.reason);
  }

  const checkPluginOverlap = (homePluginName: string, homeDir: string | null, homeSource: PluginHomeDuplicate["homeSource"], homeItem: string) => {
    const lowerPlugin = homePluginName.toLowerCase();
    const homeSkills = homeDir ? discoverSkillNames(homeDir) : [];
    const homeMcps = homeDir ? discoverHomePluginMcps(homeDir) : [];
    for (const target of managedInfo) {
      if (target.pluginNames.has(lowerPlugin)) {
        addDup({ kind: "plugin", name: homePluginName, fleetPluginId: target.plugin.id, homeSource, homeItem });
      }
      for (const skill of homeSkills) {
        if (target.skills.has(skill.toLowerCase())) {
          addDup({ kind: "skill", name: skill, fleetPluginId: target.plugin.id, homeSource, homeItem });
        }
      }
      for (const server of homeMcps) {
        if (target.mcps.has(server.toLowerCase())) {
          addDup({ kind: "mcp", name: server, fleetPluginId: target.plugin.id, homeSource, homeItem });
        }
      }
    }
  };

  if (provider === "codex") {
    const configText = readText(path.join(resolved, "config.toml"));
    const configPlugins = new Map(safeListCodexConfigPlugins(configText).map((row) => [row.id, row.enabled]));
    const cacheRoot = path.join(resolved, "plugins", "cache");
    const visitedIds = new Set<string>();

    for (const marketplace of safeReaddir(cacheRoot)) {
      if (marketplace.startsWith(".")) continue;
      for (const name of safeReaddir(path.join(cacheRoot, marketplace))) {
        if (name.startsWith(".")) continue;
        const id = `${name}@${marketplace}`;
        visitedIds.add(id);
        const enabled = configPlugins.get(id);
        if (enabled === false) continue;
        const pluginRoot = findCodexPluginContentDir(path.join(cacheRoot, marketplace, name));
        const homeSource: PluginHomeDuplicate["homeSource"] = marketplace === CODEX_MARKETPLACE
          ? (preservedByKey.get(name) ?? "fleet-active")
          : (preservedByKey.get(id) ?? "user");
        checkPluginOverlap(name, pluginRoot, homeSource, id);
      }
    }

    for (const [id, enabled] of configPlugins) {
      if (visitedIds.has(id) || enabled === false) continue;
      const [name, marketplace] = id.split("@");
      if (!name) continue;
      const homeSource: PluginHomeDuplicate["homeSource"] = marketplace === CODEX_MARKETPLACE
        ? (preservedByKey.get(name) ?? "fleet-active")
        : (preservedByKey.get(id) ?? "user");
      checkPluginOverlap(name, null, homeSource, id);
    }

    const skillsDir = path.join(resolved, "skills");
    if (linkFree(resolved, skillsDir)) {
      for (const skill of discoverSkillsUnderDir(skillsDir)) {
        for (const target of managedInfo) {
          if (target.skills.has(skill.toLowerCase())) {
            addDup({ kind: "skill", name: skill, fleetPluginId: target.plugin.id, homeSource: "user", homeItem: `skills/${skill}` });
          }
        }
      }
    }

    for (const server of safeListCodexConfigMcpServers(configText)) {
      if (server.enabled === false) continue;
      for (const target of managedInfo) {
        if (target.mcps.has(server.name.toLowerCase())) {
          addDup({ kind: "mcp", name: server.name, fleetPluginId: target.plugin.id, homeSource: "user", homeItem: `config.toml:mcp_servers.${server.name}` });
        }
      }
    }
  } else {
    const configFile = path.join(resolved, "config", "config.json");
    const config = readJsonObject(configFile);
    const configPlugins = isRecord(config.plugins) ? config.plugins : {};
    const pluginsDir = path.join(resolved, "config", "plugins");
    const visited = new Set<string>();

    for (const name of safeReaddir(pluginsDir)) {
      if (name.startsWith(".")) continue;
      visited.add(name);
      const entry = configPlugins[name];
      if (isRecord(entry) && entry.enabled === false) continue;
      const dir = path.join(pluginsDir, name);
      const homeSource: PluginHomeDuplicate["homeSource"] = preservedByKey.get(name) ?? "fleet-active";
      checkPluginOverlap(name, linkFree(resolved, dir) ? dir : null, homeSource, name);
    }

    for (const [name, entry] of Object.entries(configPlugins)) {
      if (visited.has(name)) continue;
      if (isRecord(entry) && entry.enabled === false) continue;
      const homeSource: PluginHomeDuplicate["homeSource"] = preservedByKey.get(name) ?? "user";
      checkPluginOverlap(name, null, homeSource, name);
    }

    for (const rel of ["skills", path.join("antigravity", "skills")]) {
      const skillsDir = path.join(resolved, rel);
      if (!linkFree(resolved, skillsDir)) continue;
      for (const skill of discoverSkillsUnderDir(skillsDir)) {
        for (const target of managedInfo) {
          if (target.skills.has(skill.toLowerCase())) {
            addDup({ kind: "skill", name: skill, fleetPluginId: target.plugin.id, homeSource: "user", homeItem: `${rel.replace(/\\/g, "/")}/${skill}` });
          }
        }
      }
    }

    const homeMcpFiles: [string, Record<string, unknown>][] = [
      ["config/config.json", isRecord(config.mcpServers) ? config.mcpServers : {}],
    ];
    for (const rel of ["mcp_config.json", path.join("antigravity", "mcp_config.json")]) {
      const full = path.join(resolved, rel);
      if (!linkFree(resolved, full)) continue;
      const raw = readJsonObject(full);
      if (isRecord(raw.mcpServers)) homeMcpFiles.push([rel.replace(/\\/g, "/"), raw.mcpServers]);
    }
    for (const [label, table] of homeMcpFiles) {
      for (const [name, row] of Object.entries(table)) {
        if (isRecord(row) && row.disabled === true) continue;
        for (const target of managedInfo) {
          if (target.mcps.has(name.toLowerCase())) {
            addDup({ kind: "mcp", name, fleetPluginId: target.plugin.id, homeSource: "user", homeItem: `${label}:${name}` });
          }
        }
      }
    }
  }

  return duplicates;
}

function attachDuplicates(report: MutableReport, duplicates: readonly PluginHomeDuplicate[]): void {
  report.duplicates.push(...duplicates);
  const exclude = [...new Set(duplicates.map((item) => item.fleetPluginId))].sort();
  report.excludePluginIds.push(...exclude);
}

function findCodexPluginContentDir(pluginNameDir: string): string | null {
  const local = path.join(pluginNameDir, CODEX_VERSION_DIR);
  if (lstatOrNull(local)?.isDirectory()) return local;
  for (const child of safeReaddir(pluginNameDir)) {
    if (child.startsWith(".")) continue;
    const full = path.join(pluginNameDir, child);
    if (lstatOrNull(full)?.isDirectory()) return full;
  }
  return lstatOrNull(pluginNameDir)?.isDirectory() ? pluginNameDir : null;
}

function discoverSkillNames(pluginDir: string, manifestOverride?: Record<string, unknown>): string[] {
  const manifest = manifestOverride
    ?? readFirstManifest(pluginDir)
    ?? {};
  const declared = manifest.skills;
  const dirs = new Set<string>([
    path.join(pluginDir, "skills"),
    path.join(pluginDir, ".agents", "skills"),
  ]);
  for (const item of Array.isArray(declared) ? declared : typeof declared === "string" ? [declared] : []) {
    if (typeof item !== "string") continue;
    const candidate = path.resolve(pluginDir, item);
    const rel = path.relative(pluginDir, candidate);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) dirs.add(candidate);
  }
  const names = new Set<string>();
  for (const dir of dirs) {
    for (const name of discoverSkillsUnderDir(dir)) names.add(name);
  }
  return [...names];
}

function discoverSkillsUnderDir(dir: string): string[] {
  const stat = lstatOrNull(dir);
  if (!stat) return [];
  const names = new Set<string>();
  const directSkill = path.join(dir, "SKILL.md");
  if (fs.existsSync(directSkill)) {
    names.add(skillNameFromFile(directSkill) ?? path.basename(dir));
    return [...names];
  }
  for (const entry of safeReaddir(dir)) {
    if (entry.startsWith(".")) continue;
    const skillMd = path.join(dir, entry, "SKILL.md");
    if (fs.existsSync(skillMd)) names.add(skillNameFromFile(skillMd) ?? entry);
  }
  return [...names];
}

function skillNameFromFile(file: string): string | null {
  const text = readText(file);
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return null;
  const line = /^name\s*:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(fm[1]!);
  return line?.[1]?.trim() || null;
}

function discoverHomePluginMcps(pluginDir: string): string[] {
  const names = new Set<string>();
  const absorb = (value: unknown) => {
    const table = isRecord(value) && isRecord(value.mcpServers) ? value.mcpServers : value;
    if (!isRecord(table)) return;
    for (const [key, row] of Object.entries(table)) {
      if (isRecord(row)) names.add(key);
    }
  };
  for (const rel of [".mcp.json", "mcp.json", "mcp_config.json"]) {
    const full = path.join(pluginDir, rel);
    if (lstatOrNull(full)?.isFile()) absorb(readJsonObject(full));
  }
  const manifest = readFirstManifest(pluginDir);
  if (manifest && isRecord(manifest.mcpServers)) absorb(manifest.mcpServers);
  return [...names];
}

function readFirstManifest(pluginDir: string): Record<string, unknown> | null {
  for (const parts of [[".codex-plugin", "plugin.json"], ...PLUGIN_MANIFEST_PATHS] as const) {
    const file = path.join(pluginDir, ...parts);
    if (lstatOrNull(file)?.isFile()) return readJsonStrict(file);
  }
  return null;
}

// ── Codex `config.toml` 엄격 검증 + 외과적 편집기 ──────────────────────────────
// 다중행 문자열·다중행 배열·괄호 불균형·손상된 구문을 줄 단위로 검증하며, 해석이 불확실하면 절대 쓰지 않고 중단한다.

interface TomlLineEntry {
  text: string;
  /** 이 줄이 시작될 때 다중행 문자열/배열/인라인표 안이었는지 — 그렇다면 키·헤더로 해석하지 않는다. */
  readonly insideMultiline: boolean;
  /** 이 줄에서 시작해 다음 줄까지 이어지는 다중행 값을 열었는지. */
  readonly opensMultiline: boolean;
}

interface TomlBlock {
  readonly headerPath: readonly string[] | null;
  readonly isArrayTable: boolean;
  readonly lines: TomlLineEntry[];
}

interface TomlScanState {
  multiline: '"""' | "'''" | null;
  bracketDepth: number;
  braceDepth: number;
}

function parseTomlDocumentStrict(text: string): { readonly eol: "\r\n" | "\n"; readonly blocks: TomlBlock[] } {
  const eol: "\r\n" | "\n" = text.includes("\r\n") ? "\r\n" : "\n";
  if (!text) return { eol, blocks: [{ headerPath: null, isArrayTable: false, lines: [] }] };
  const rawLines = text.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();

  const blocks: TomlBlock[] = [{ headerPath: null, isArrayTable: false, lines: [] }];
  const state: TomlScanState = { multiline: null, bracketDepth: 0, braceDepth: 0 };

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const line = rawLines[lineIdx]!;
    const insideMultiline = state.multiline !== null || state.bracketDepth > 0 || state.braceDepth > 0;
    const trimmed = line.trim();

    if (!insideMultiline) {
      if (trimmed === "" || trimmed.startsWith("#")) {
        blocks[blocks.length - 1]!.lines.push({ text: line, insideMultiline: false, opensMultiline: false });
        continue;
      }
      if (trimmed.startsWith("[")) {
        const header = parseTomlHeaderLine(line);
        if (!header) throw new Error(`config.toml has malformed table header at line ${lineIdx + 1}; left unchanged`);
        blocks.push({
          headerPath: header.path,
          isArrayTable: header.isArray,
          lines: [{ text: line, insideMultiline: false, opensMultiline: false }],
        });
        continue;
      }
      const assign = parseTomlAssignment(line);
      if (!assign) throw new Error(`config.toml has invalid syntax at line ${lineIdx + 1}; left unchanged`);
      scanTomlValueStrict(assign.rhs, state, lineIdx + 1);
      const opensMultiline = state.multiline !== null || state.bracketDepth > 0 || state.braceDepth > 0;
      blocks[blocks.length - 1]!.lines.push({ text: line, insideMultiline: false, opensMultiline });
      continue;
    }

    scanTomlValueStrict(line, state, lineIdx + 1);
    blocks[blocks.length - 1]!.lines.push({ text: line, insideMultiline: true, opensMultiline: false });
  }

  if (state.multiline !== null) throw new Error("config.toml has an unclosed multiline string; left unchanged");
  if (state.bracketDepth !== 0 || state.braceDepth !== 0) throw new Error("config.toml has unbalanced brackets or braces; left unchanged");

  return { eol, blocks };
}

function scanTomlValueStrict(segment: string, state: TomlScanState, lineNumber: number): void {
  let inDouble = false;
  let inSingle = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (state.multiline === '"""') {
      if (ch === "\\") { i++; continue; }
      if (segment.startsWith('"""', i)) {
        // TOML 스펙: 닫는 `"""` 앞에 1~2개의 추가 `"`가 올 수 있다(`"""""` 등).
        let run = 0;
        while (i + run < segment.length && segment[i + run] === '"') run++;
        if (run > 5) throw new Error(`config.toml has invalid multiline basic string at line ${lineNumber}; left unchanged`);
        i += run - 1;
        state.multiline = null;
      }
      continue;
    }
    if (state.multiline === "'''") {
      if (segment.startsWith("'''", i)) {
        let run = 0;
        while (i + run < segment.length && segment[i + run] === "'") run++;
        if (run > 5) throw new Error(`config.toml has invalid multiline literal string at line ${lineNumber}; left unchanged`);
        i += run - 1;
        state.multiline = null;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        if (i + 1 >= segment.length) throw new Error(`config.toml has trailing escape at line ${lineNumber}; left unchanged`);
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "#") break;
    if (segment.startsWith('"""', i)) { state.multiline = '"""'; i += 2; continue; }
    if (segment.startsWith("'''", i)) { state.multiline = "'''"; i += 2; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "[") { state.bracketDepth++; continue; }
    if (ch === "]") {
      state.bracketDepth--;
      if (state.bracketDepth < 0) throw new Error(`config.toml has unexpected "]" at line ${lineNumber}; left unchanged`);
      continue;
    }
    if (ch === "{") { state.braceDepth++; continue; }
    if (ch === "}") {
      state.braceDepth--;
      if (state.braceDepth < 0) throw new Error(`config.toml has unexpected "}" at line ${lineNumber}; left unchanged`);
      continue;
    }
  }

  if (inDouble || inSingle) throw new Error(`config.toml has an unclosed string literal at line ${lineNumber}; left unchanged`);
}

function parseTomlHeaderLine(line: string): { readonly path: string[]; readonly isArray: boolean } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[")) return null;
  const isArray = trimmed.startsWith("[[");
  const start = isArray ? 2 : 1;
  const endToken = isArray ? "]]" : "]";
  let inDouble = false;
  let inSingle = false;
  let closeIdx = -1;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (inDouble) { if (ch === "\\") { i++; continue; } if (ch === '"') inDouble = false; continue; }
    if (inSingle) { if (ch === "'") inSingle = false; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "#") break;
    if (trimmed.startsWith(endToken, i)) { closeIdx = i; break; }
  }
  if (closeIdx < 0) return null;
  const trailing = trimmed.slice(closeIdx + endToken.length).trim();
  if (trailing && !trailing.startsWith("#")) return null;
  const keyPath = parseTomlKeyPath(trimmed.slice(start, closeIdx));
  return keyPath ? { path: keyPath, isArray } : null;
}

function parseTomlKeyPath(raw: string): string[] | null {
  const parts: string[] = [];
  let i = 0;
  const skipWs = () => { while (i < raw.length && (raw[i] === " " || raw[i] === "\t")) i++; };
  while (true) {
    skipWs();
    if (i >= raw.length) return null;
    if (raw[i] === '"') {
      i++;
      let value = "";
      let closed = false;
      while (i < raw.length) {
        const ch = raw[i++]!;
        if (ch === "\\") {
          if (i >= raw.length) return null;
          const esc = raw[i++]!;
          if (esc === '"' || esc === "\\") value += esc;
          else if (esc === "n") value += "\n";
          else if (esc === "r") value += "\r";
          else if (esc === "t") value += "\t";
          else value += esc;
          continue;
        }
        if (ch === '"') { closed = true; break; }
        value += ch;
      }
      if (!closed) return null;
      parts.push(value);
    } else if (raw[i] === "'") {
      i++;
      const end = raw.indexOf("'", i);
      if (end < 0) return null;
      parts.push(raw.slice(i, end));
      i = end + 1;
    } else {
      const start = i;
      while (i < raw.length && /[A-Za-z0-9_-]/.test(raw[i]!)) i++;
      if (i === start) return null;
      parts.push(raw.slice(start, i));
    }
    skipWs();
    if (i >= raw.length) break;
    if (raw[i] !== ".") return null;
    i++;
  }
  return parts.length ? parts : null;
}

function parseTomlAssignment(line: string): { readonly keyPath: string[]; readonly rhs: string; readonly eqIndex: number } | null {
  let inDouble = false;
  let inSingle = false;
  let eqIndex = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inDouble) { if (ch === "\\") { i++; continue; } if (ch === '"') inDouble = false; continue; }
    if (inSingle) { if (ch === "'") inSingle = false; continue; }
    if (ch === "#") break;
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "=") { eqIndex = i; break; }
  }
  if (eqIndex < 0) return null;
  const keyPath = parseTomlKeyPath(line.slice(0, eqIndex));
  if (!keyPath) return null;
  const rhs = line.slice(eqIndex + 1);
  if (!stripTomlComment(rhs) && !rhs.trim()) return null;
  return { keyPath, rhs, eqIndex };
}

function stripTomlComment(rhs: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < rhs.length; i++) {
    const ch = rhs[i]!;
    if (inDouble) { if (ch === "\\") { i++; continue; } if (ch === '"') inDouble = false; continue; }
    if (inSingle) { if (ch === "'") inSingle = false; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "#") return rhs.slice(0, i).trim();
  }
  return rhs.trim();
}

function isPluginBlock(block: TomlBlock, pluginId: string): boolean {
  return !block.isArrayTable && block.headerPath !== null && block.headerPath.length >= 2
    && block.headerPath[0] === "plugins" && block.headerPath[1] === pluginId;
}

function isHookStateBlock(block: TomlBlock, pluginId: string): boolean {
  return !block.isArrayTable && block.headerPath !== null && block.headerPath.length >= 3
    && block.headerPath[0] === "hooks" && block.headerPath[1] === "state"
    && (block.headerPath[2]?.startsWith(`${pluginId}:`) ?? false);
}

function assertBlockHasNoMultiline(block: TomlBlock, label: string): void {
  if (block.lines.some((entry) => entry.insideMultiline || entry.opensMultiline)) {
    throw new Error(`config.toml contains multiline values inside Fleet block "${label}"; left unchanged`);
  }
}

function serializeTomlBlocks(blocks: readonly TomlBlock[], eol: "\r\n" | "\n"): string {
  const lines = blocks.flatMap((block) => block.lines);
  const compacted: string[] = [];
  let blankRun = 0;
  for (const entry of lines) {
    // 다중행 문자열 안의 빈 줄은 그대로 보존해야 한다!
    if (!entry.insideMultiline && entry.text.trim() === "") {
      if (compacted.length === 0) continue;
      blankRun++;
      if (blankRun <= 1) compacted.push(entry.text);
    } else {
      blankRun = 0;
      compacted.push(entry.text);
    }
  }
  while (compacted.length > 0 && compacted[compacted.length - 1]!.trim() === "") compacted.pop();
  return compacted.length ? `${compacted.join(eol)}${eol}` : "";
}

function captureCodexConfig(text: string, pluginId: string): BackupCodexConfigItem {
  const { eol, blocks } = parseTomlDocumentStrict(text);
  const pluginRawBlocks: string[] = [];
  const hookRawBlocks: string[] = [];
  const pluginInlineLines: CodexInlineBackup[] = [];
  const hookInlineLines: CodexInlineBackup[] = [];

  for (const block of blocks) {
    if (isPluginBlock(block, pluginId)) {
      assertBlockHasNoMultiline(block, pluginId);
      pluginRawBlocks.push(trimBlockLines(block.lines.map((entry) => entry.text)).join(eol));
      continue;
    }
    if (isHookStateBlock(block, pluginId)) {
      assertBlockHasNoMultiline(block, pluginId);
      hookRawBlocks.push(trimBlockLines(block.lines.map((entry) => entry.text)).join(eol));
      continue;
    }
    if (block.isArrayTable) continue;
    const prefix = block.headerPath ?? [];
    for (let i = block.headerPath ? 1 : 0; i < block.lines.length; i++) {
      const entry = block.lines[i]!;
      if (entry.insideMultiline) continue;
      const assign = parseTomlAssignment(entry.text);
      if (!assign) continue;
      const full = [...prefix, ...assign.keyPath];
      if (full[0] === "plugins" && full[1] === pluginId) {
        if (entry.opensMultiline) throw new Error(`config.toml has multiline assignment for "${pluginId}"; left unchanged`);
        pluginInlineLines.push({ sectionPath: block.headerPath ? [...block.headerPath] : null, line: entry.text });
      } else if (full[0] === "hooks" && full[1] === "state" && full[2]?.startsWith(`${pluginId}:`)) {
        if (entry.opensMultiline) throw new Error(`config.toml has multiline hook assignment for "${pluginId}"; left unchanged`);
        hookInlineLines.push({ sectionPath: block.headerPath ? [...block.headerPath] : null, line: entry.text });
      }
    }
  }

  return {
    kind: "codex",
    pluginId,
    pluginExisted: pluginRawBlocks.length > 0 || pluginInlineLines.length > 0,
    pluginRawBlocks,
    hookRawBlocks,
    pluginInlineLines,
    hookInlineLines,
  };
}

function trimBlockLines(lines: readonly string[]): string[] {
  const out = [...lines];
  while (out.length > 1 && out[out.length - 1]!.trim() === "") out.pop();
  return out;
}

function deactivateCodexConfig(text: string, targets: readonly { readonly pluginId: string; readonly hasFiles: boolean }[]): { readonly text: string; readonly changed: boolean } {
  const { eol, blocks } = parseTomlDocumentStrict(text);
  let changed = false;

  for (const target of targets) {
    let found = false;
    for (const block of blocks) {
      if (isPluginBlock(block, target.pluginId) && block.headerPath?.length === 2) {
        assertBlockHasNoMultiline(block, target.pluginId);
        found = true;
        let enabledIdx = -1;
        for (let i = 1; i < block.lines.length; i++) {
          const entry = block.lines[i]!;
          if (entry.insideMultiline) continue;
          const assign = parseTomlAssignment(entry.text);
          if (assign && assign.keyPath.length === 1 && assign.keyPath[0] === "enabled") { enabledIdx = i; break; }
        }
        if (enabledIdx >= 0) {
          const val = stripTomlComment(parseTomlAssignment(block.lines[enabledIdx]!.text)!.rhs);
          if (val !== "false") {
            block.lines[enabledIdx] = { text: "enabled = false", insideMultiline: false, opensMultiline: false };
            changed = true;
          }
        } else {
          block.lines.splice(1, 0, { text: "enabled = false", insideMultiline: false, opensMultiline: false });
          changed = true;
        }
        continue;
      }
      if (block.isArrayTable) continue;
      const prefix = block.headerPath ?? [];
      for (let i = block.headerPath ? 1 : 0; i < block.lines.length; i++) {
        const entry = block.lines[i]!;
        if (entry.insideMultiline) continue;
        const assign = parseTomlAssignment(entry.text);
        if (!assign) continue;
        const full = [...prefix, ...assign.keyPath];
        if (full[0] !== "plugins" || full[1] !== target.pluginId) continue;
        if (entry.opensMultiline) throw new Error(`config.toml has multiline assignment for "${target.pluginId}"; left unchanged`);
        found = true;
        if (full.length === 3 && full[2] === "enabled") {
          if (stripTomlComment(assign.rhs) !== "false") {
            block.lines[i] = { text: `${entry.text.slice(0, assign.eqIndex + 1)} false`, insideMultiline: false, opensMultiline: false };
            changed = true;
          }
        } else if (full.length === 2) {
          const val = stripTomlComment(assign.rhs);
          if (!val.startsWith("{") || !val.endsWith("}")) {
            throw new Error(`unsupported inline plugin table for "${target.pluginId}" in config.toml`);
          }
          const rewritten = disableInlineTable(val);
          if (rewritten !== val) {
            block.lines[i] = { text: `${entry.text.slice(0, assign.eqIndex + 1)} ${rewritten}`, insideMultiline: false, opensMultiline: false };
            changed = true;
          }
        }
      }
    }

    if (!found && target.hasFiles) {
      blocks.push({
        headerPath: ["plugins", target.pluginId],
        isArrayTable: false,
        lines: [
          { text: "", insideMultiline: false, opensMultiline: false },
          { text: `[plugins.${tomlKey(target.pluginId)}]`, insideMultiline: false, opensMultiline: false },
          { text: "enabled = false", insideMultiline: false, opensMultiline: false },
        ],
      });
      changed = true;
    }
  }

  return { text: changed ? serializeTomlBlocks(blocks, eol) : text, changed };
}

function disableInlineTable(inline: string): string {
  const inner = inline.slice(1, -1).trim();
  if (!inner) return "{ enabled = false }";
  if (/\benabled\s*=\s*false\b/.test(inner)) return inline;
  if (/\benabled\s*=\s*true\b/.test(inner)) return inline.replace(/\benabled\s*=\s*true\b/, "enabled = false");
  return `{ ${inner}, enabled = false }`;
}

function removeCodexConfig(text: string, pluginIds: readonly string[]): { readonly text: string; readonly changed: boolean } {
  const idSet = new Set(pluginIds);
  const { eol, blocks } = parseTomlDocumentStrict(text);
  const kept: TomlBlock[] = [];
  let changed = false;

  for (const block of blocks) {
    const matchedId = [...idSet].find((id) => isPluginBlock(block, id) || isHookStateBlock(block, id));
    if (matchedId) {
      assertBlockHasNoMultiline(block, matchedId);
      changed = true;
      continue;
    }
    if (block.isArrayTable) { kept.push(block); continue; }
    const prefix = block.headerPath ?? [];
    const nextLines: TomlLineEntry[] = [];
    for (let i = 0; i < block.lines.length; i++) {
      const entry = block.lines[i]!;
      if ((block.headerPath && i === 0) || entry.insideMultiline) { nextLines.push(entry); continue; }
      const assign = parseTomlAssignment(entry.text);
      if (assign) {
        const full = [...prefix, ...assign.keyPath];
        if ((full[0] === "plugins" && full[1] && idSet.has(full[1]))
          || (full[0] === "hooks" && full[1] === "state" && full[2] && [...idSet].some((id) => full[2]!.startsWith(`${id}:`)))) {
          if (entry.opensMultiline) throw new Error("config.toml has multiline Fleet entry; left unchanged");
          changed = true;
          continue;
        }
      }
      nextLines.push(entry);
    }
    kept.push({ ...block, lines: nextLines });
  }

  return { text: changed ? serializeTomlBlocks(kept, eol) : text, changed };
}

function restoreCodexConfig(text: string, backups: readonly BackupCodexConfigItem[]): { readonly text: string; readonly changed: boolean } {
  const cleaned = removeCodexConfig(text, backups.map((item) => item.pluginId));
  const { eol, blocks } = parseTomlDocumentStrict(cleaned.text);

  const plainLine = (line: string): TomlLineEntry => ({ text: line, insideMultiline: false, opensMultiline: false });

  const insertInline = (entry: CodexInlineBackup) => {
    const match = blocks.find((block) => !block.isArrayTable && samePath(block.headerPath, entry.sectionPath));
    if (match) {
      match.lines.push(plainLine(entry.line));
      return;
    }
    if (entry.sectionPath) {
      const header = `[${entry.sectionPath.map(tomlKey).join(".")}]`;
      blocks.push({ headerPath: entry.sectionPath, isArrayTable: false, lines: [plainLine(""), plainLine(header), plainLine(entry.line)] });
    } else {
      blocks[0]!.lines.push(plainLine(entry.line));
    }
  };

  for (const backup of backups) {
    for (const raw of backup.pluginRawBlocks) {
      blocks.push({ headerPath: ["plugins", backup.pluginId], isArrayTable: false, lines: [plainLine(""), ...raw.split(/\r?\n/).map(plainLine)] });
    }
    for (const raw of backup.hookRawBlocks) {
      blocks.push({ headerPath: ["hooks", "state", `${backup.pluginId}:restored`], isArrayTable: false, lines: [plainLine(""), ...raw.split(/\r?\n/).map(plainLine)] });
    }
    for (const inline of backup.pluginInlineLines) insertInline(inline);
    for (const inline of backup.hookInlineLines) insertInline(inline);
  }

  const nextText = serializeTomlBlocks(blocks, eol);
  return { text: nextText, changed: nextText !== text };
}

function samePath(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

function listCodexConfigPlugins(text: string): { readonly id: string; readonly enabled: boolean }[] {
  const { blocks } = parseTomlDocumentStrict(text);
  const status = new Map<string, boolean>();
  for (const block of blocks) {
    if (block.isArrayTable) continue;
    if (block.headerPath?.length === 2 && block.headerPath[0] === "plugins") {
      const id = block.headerPath[1]!;
      let enabled = true;
      for (let i = 1; i < block.lines.length; i++) {
        const entry = block.lines[i]!;
        if (entry.insideMultiline) continue;
        const assign = parseTomlAssignment(entry.text);
        if (assign && assign.keyPath.length === 1 && assign.keyPath[0] === "enabled") {
          enabled = stripTomlComment(assign.rhs) !== "false";
        }
      }
      status.set(id, enabled);
      continue;
    }
    const prefix = block.headerPath ?? [];
    for (let i = block.headerPath ? 1 : 0; i < block.lines.length; i++) {
      const entry = block.lines[i]!;
      if (entry.insideMultiline) continue;
      const assign = parseTomlAssignment(entry.text);
      if (!assign) continue;
      const full = [...prefix, ...assign.keyPath];
      if (full[0] !== "plugins" || !full[1]) continue;
      const rhs = stripTomlComment(assign.rhs);
      if (full.length === 3 && full[2] === "enabled") {
        status.set(full[1], rhs !== "false");
      } else if (full.length === 2 && rhs.startsWith("{")) {
        status.set(full[1], !/\benabled\s*=\s*false\b/.test(rhs));
      }
    }
  }
  return [...status.entries()].map(([id, enabled]) => ({ id, enabled }));
}

function safeListCodexConfigPlugins(text: string): { readonly id: string; readonly enabled: boolean }[] {
  try { return listCodexConfigPlugins(text); } catch { return []; }
}

function listCodexConfigMcpServers(text: string): { readonly name: string; readonly enabled: boolean }[] {
  const { blocks } = parseTomlDocumentStrict(text);
  const status = new Map<string, boolean>();
  for (const block of blocks) {
    if (block.isArrayTable) continue;
    if (block.headerPath?.length === 2 && block.headerPath[0] === "mcp_servers") {
      const name = block.headerPath[1]!;
      let enabled = true;
      for (let i = 1; i < block.lines.length; i++) {
        const entry = block.lines[i]!;
        if (entry.insideMultiline) continue;
        const assign = parseTomlAssignment(entry.text);
        if (assign && assign.keyPath.length === 1 && assign.keyPath[0] === "enabled") {
          enabled = stripTomlComment(assign.rhs) !== "false";
        }
      }
      status.set(name, enabled);
    }
  }
  return [...status.entries()].map(([name, enabled]) => ({ name, enabled }));
}

function safeListCodexConfigMcpServers(text: string): { readonly name: string; readonly enabled: boolean }[] {
  try { return listCodexConfigMcpServers(text); } catch { return []; }
}

// ── agy `config/config.json` 편집 ─────────────────────────────────────────────

/** agy `config/config.json`의 `plugins` 표만 고친다. 다른 키는 보존한다. 바뀌었으면 true. */
function writeAgyConfig(file: string, disable: readonly string[], drop: readonly string[]): boolean {
  if (!disable.length && !drop.length) return false;
  const config = readJsonStrict(file);
  if (!config) throw new Error("agy config/config.json is not a JSON object; left unchanged");
  const plugins: Record<string, unknown> = isRecord(config.plugins) ? { ...config.plugins } : {};
  let changed = false;
  for (const name of disable) {
    const row = plugins[name];
    if (isRecord(row) && row.enabled === false) continue;
    plugins[name] = { ...(isRecord(row) ? row : {}), enabled: false };
    changed = true;
  }
  for (const name of drop) if (name in plugins) { delete plugins[name]; changed = true; }
  if (!changed) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomically(file, `${JSON.stringify({ ...config, plugins }, null, 2)}\n`);
  return true;
}

// ── 매니페스트·기록·저널·잠금·유틸 ────────────────────────────────────────────

function newReport(provider: PluginHomeProvider, home: string, phase: PluginHomeMigrationPhase): MutableReport {
  return {
    provider,
    home,
    phase,
    changed: false,
    deactivated: [],
    removed: [],
    restored: [],
    preserved: [],
    duplicates: [],
    excludePluginIds: [],
    failed: [],
    warnings: [],
  };
}

function fail(report: MutableReport, id: string, reason: string): void {
  report.failed.push({ id, reason: reason.slice(0, 500) });
}

function newLease(): MigrationLease {
  return { id: randomUUID(), pid: process.pid, host: os.hostname(), at: Date.now() };
}

function pruneLeases(leases: readonly MigrationLease[] | undefined): MigrationLease[] {
  if (!leases?.length) return [];
  const now = Date.now();
  const host = os.hostname();
  return leases.filter((lease) => {
    if (!lease || typeof lease.id !== "string" || typeof lease.pid !== "number" || typeof lease.at !== "number") return false;
    if (now - lease.at > LEASE_STALE_MS) return false;
    if ((!lease.host || lease.host === host) && lease.pid !== process.pid) {
      try { process.kill(lease.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
    }
    return true;
  });
}

function readJournal(file: string, expectedProvider: PluginHomeProvider): MigrationJournal | null {
  if (!fs.existsSync(file)) return null;
  const raw = readJsonStrict(file);
  if (!raw || raw.version !== 1 || raw.provider !== expectedProvider
    || typeof raw.migrationId !== "string" || !MIGRATION_ID_RE.test(raw.migrationId)
    || typeof raw.status !== "string" || !VALID_JOURNAL_STATUSES.has(raw.status as JournalStatus)
    || typeof raw.hadStateFile !== "boolean" || typeof raw.hadConfigFile !== "boolean"
    || !Array.isArray(raw.items)) {
    throw new Error("migration journal is corrupted; home preserved");
  }
  const validName = expectedProvider === "codex" ? codexNameOf : agyFolderOf;
  for (const item of raw.items) {
    if (!isRecord(item) || typeof item.stateKey !== "string" || typeof item.id !== "string"
      || typeof item.name !== "string" || validName(item.name) !== item.name
      || typeof item.source !== "string" || !path.isAbsolute(item.source)
      || typeof item.installedHash !== "string" || typeof item.hasFiles !== "boolean"
      || !isRecord(item.configBackup) || item.configBackup.kind !== expectedProvider) {
      throw new Error("migration journal contains an invalid item record; home preserved");
    }
    if (item.backupRelDir !== undefined && (typeof item.backupRelDir !== "string" || item.backupRelDir !== item.name)) {
      throw new Error("migration journal contains an unsafe backupRelDir; home preserved");
    }
  }
  return raw as unknown as MigrationJournal;
}

/**
 * Fleet 기록 읽기 — JSON 자체가 깨졌으면 `null`(호출자가 fail-closed 로 홈을 보존).
 * 과거 버전 호환을 위해 `installedHash`/`sourceHash`가 비어 있는 항목도 읽어 원본 대조 단계로 넘긴다.
 * 이름이 공급자 규칙 밖이거나 `source`가 절대 경로가 아닌 항목은 소유로 보지 않는다.
 */
function readStateStrict(file: string, validName: (name: string) => string | null): HomeState | null {
  const raw = readJsonStrict(file);
  if (!raw) return null;
  if (raw.version !== 1 || !isRecord(raw.plugins)) return null;
  const plugins: Record<string, StateEntry> = {};
  for (const [id, entry] of Object.entries(raw.plugins)) {
    if (!isRecord(entry) || typeof entry.name !== "string" || validName(entry.name) !== entry.name) continue;
    if (typeof entry.source !== "string" || !path.isAbsolute(entry.source)) continue;
    const sourceHash = typeof entry.sourceHash === "string" ? entry.sourceHash : "";
    const installedHash = typeof entry.installedHash === "string" ? entry.installedHash : "";
    plugins[id] = {
      name: entry.name,
      source: entry.source,
      sourceHash,
      installedHash,
      ...(entry.stale === true ? { stale: true as const } : {}),
    };
  }
  return { version: 1, plugins, ...(typeof raw.configHash === "string" ? { configHash: raw.configHash } : {}) };
}

function codexNameOf(name: string): string | null {
  const converted = name.replace(/\./g, "-");
  return NAME_SEGMENT.test(converted) ? converted : null;
}

function agyFolderOf(name: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && !name.startsWith(AGY_SESSION_PREFIX) ? name : null;
}

function tomlKey(segment: string): string {
  return /^[A-Za-z0-9_-]+$/.test(segment) ? segment : `"${segment.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** plugin.json 없는 설치본의 `.claude-plugin/marketplace.json` 루트 항목으로 만든 매니페스트. 해당하지 않으면 null. */
function marketplaceManifest(source: string, name: string): Record<string, unknown> | null {
  for (const parts of PLUGIN_MANIFEST_PATHS) if (lstatOrNull(path.join(source, ...parts))) return null;
  const metaSource = path.join(source, ".claude-plugin");
  const catalogFile = path.join(metaSource, "marketplace.json");
  if (!lstatOrNull(metaSource)?.isDirectory() || !lstatOrNull(catalogFile)?.isFile()) return null;
  const catalog = readJsonObject(catalogFile);
  const matches = (Array.isArray(catalog.plugins) ? catalog.plugins : []).filter((entry): entry is Record<string, unknown> =>
    isRecord(entry) && entry.name === name && (entry.source === "./" || entry.source === "."));
  if (matches.length !== 1) return null;
  const entry = matches[0]!;
  const manifest: Record<string, unknown> = { name: entry.name };
  if (typeof entry.version === "string") manifest.version = entry.version;
  if (typeof entry.description === "string") manifest.description = entry.description;
  for (const key of COMPONENT_KEYS) if (entry[key] !== undefined) manifest[key] = entry[key];
  return manifest;
}

async function copyTree(from: string, to: string): Promise<void> {
  const stat = await fsp.lstat(from);
  if (!stat.isDirectory()) throw new Error("plugin source is not a directory");
  await fsp.cp(from, to, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (item) => !SKIP_NAMES.has(path.basename(item)) });
}

/** 폴더 내용 지문 — 상대 경로·종류·실행 비트·내용·링크 대상. 기존 `plugin-homes.ts`와 100% 동일한 규칙. */
async function hashTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true }))
      .filter((entry) => !SKIP_NAMES.has(entry.name))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) hash.update(`l\0${relPath}\0${await fsp.readlink(full)}\0`);
      else if (entry.isDirectory()) { hash.update(`d\0${relPath}\0`); await walk(full, relPath); }
      else if (entry.isFile()) {
        const stat = await fsp.stat(full);
        hash.update(`f\0${relPath}\0${stat.mode & 0o111 ? "x" : "-"}\0${stat.size}\0`);
        hash.update(await fsp.readFile(full));
      }
    }
  };
  if (!(await fsp.lstat(root)).isDirectory()) throw new Error("not a directory");
  await walk(root, "");
  return hash.digest("hex");
}

/** 잠금을 잡으면 해제 함수, 살아 있는 다른 주인이 쥐고 있으면 null. 죽은 주인의 잠금은 기다리지 않고 회수한다. */
async function acquireLock(lockDir: string): Promise<(() => Promise<void>) | null> {
  await fsp.mkdir(path.dirname(lockDir), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fsp.mkdir(lockDir);
      await fsp.writeFile(path.join(lockDir, "owner"), `${process.pid}\n${os.hostname()}\n`).catch(() => undefined);
      return () => fsp.rm(lockDir, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!await lockAbandoned(lockDir)) return null;
      await fsp.rm(lockDir, { recursive: true, force: true });
    }
  }
  return null;
}

async function lockAbandoned(lockDir: string): Promise<boolean> {
  const stat = await fsp.stat(lockDir).catch(() => null);
  if (!stat) return true;
  const age = Date.now() - stat.mtimeMs;
  const [pidText, host] = readText(path.join(lockDir, "owner")).split(/\r?\n/);
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0) return age > LOCK_OWNERLESS_MS;
  if ((!host || host === os.hostname()) && pid !== process.pid) {
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; }
  }
  return age > LOCK_STALE_MS;
}

/** 홈 아래 경로의 이미 있는 마디가 하나도 링크가 아닌지 확인한다. */
function assertNoLinks(base: string, target: string): void {
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("plugin path escapes its home");
  let current = base;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(current); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (stat.isSymbolicLink()) throw new Error(`${path.relative(base, current)} is a symbolic link`);
  }
}

function linkFree(base: string, target: string): boolean {
  try { assertNoLinks(base, target); return true; } catch { return false; }
}

function lstatOrNull(target: string): fs.Stats | null {
  try { return fs.lstatSync(target); } catch { return null; }
}

/** 없으면 빈 객체, 있는데 JSON 객체가 아니면 null. */
function readJsonStrict(file: string): Record<string, unknown> | null {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; return null; }
  try { const parsed: unknown = JSON.parse(text); return isRecord(parsed) ? parsed : null; } catch { return null; }
}

function readJsonObject(file: string): Record<string, unknown> {
  try { const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8")); return isRecord(parsed) ? parsed : {}; } catch { return {}; }
}

function readText(file: string): string {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

function writeAtomically(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function safeReaddir(dir: string): string[] {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function realOrResolved(target: string): string {
  const resolved = path.resolve(target);
  try { return fs.realpathSync.native(resolved); } catch { return resolved; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
