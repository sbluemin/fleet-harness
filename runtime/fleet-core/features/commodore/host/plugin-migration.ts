import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { NOFOLLOW_FLAG } from "@fleet-console/infra";
import { MAX_GLOBAL_PLUGINS, splitPluginId } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { inside } from "./contained-path.js";
import { COMMODORE_ID } from "./entities.js";
import { writeFileAtomic } from "./memory.js";
import { pluginIdSchema } from "./schemas/plugins.js";

/**
 * 구형 사령관별 `plugins`·`objectiveExcluded` → 전역 설치 목록(`commodore-plugins/global.json`) 기동 이관.
 *
 * - Console 슬롯 lock 아래, `migrateCommodoreIntel` 직후이자 `createCommodoreEntities` 전에 실행한다.
 * - 기존 `global.json`의 `plugins` 항목·순서는 그대로 보존하고, 이미 수록된 `same-id`·`same-name`(`@` 왼쪽) 후보는
 *   추가하지 않고 정리한다. 복수 사령관 사이의 신규 `same-name` 충돌은 정렬된 사령관 UUID → 목록 순으로 첫 후보를
 *   승격하되, 선행 후보가 미신뢰나 상한 초과로 실제 `global.json`에 들어가지 못하면 후속 동명 후보도 보존한다.
 * - 최초 자동 이전(1회 마커 `global-migration.json` 부재 + 이전·정리 항목 존재)에서만 결과 `global.json`의
 *   `objectiveExcluded`를 비워 기존 전역 포함 모든 설치 플러그인을 전원 적용 ON으로 초기화하고 마커를 남긴다.
 *   마커가 기록된 뒤 재기동에서는 사용자가 바꾼 `objectiveExcluded`를 절대 되돌리지 않으며, 후속 승격 항목만 기본 ON으로
 *   추가한다.
 * - `MAX_GLOBAL_PLUGINS`(64개) 상한을 초과한 후보는 추가하지 않고 원본 `state.json`에 보류한다.
 * - 보안 경계(비우회): `registry.json`의 `trusted`를 쓰거나 수정하지 않고, `claude` CLI를 호출하지 않으며,
 *   `keys.json`·OAuth 저장소를 읽거나 수정·노출하지 않는다. 로컬 설치본(`installed_plugins.json`)에 실행 명령
 *   (`runs`: hooks / stdio MCP / headersHelper)이 있고 `registry.json`의 `trusted[id]`와 버전이 일치하지 않으면
 *   절대 `global.json`으로 승격하지 않고 경고 로그 후 원본 `state.json`에 보류한다.
 */

const MIGRATION_MARKER_FILE = ".migration.json";
const PLUGINS_DIR = "commodore-plugins";
const GLOBAL_FILE = "global.json";
const GLOBAL_MIGRATION_MARKER_FILE = "global-migration.json";
const REGISTRY_FILE = "registry.json";
const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;

export interface CommodorePluginMigrationResult {
  readonly migratedCommodores: number;
  readonly migratedPlugins: number;
  readonly deferredPlugins: number;
  readonly unresolved: number;
}

interface CommodorePluginSource {
  readonly commodoreId: string;
  readonly dir: string;
  readonly stateFile: string;
  readonly rawRecord: Record<string, unknown>;
  readonly plugins: readonly string[];
  readonly excludedSet: ReadonlySet<string>;
}

interface GlobalRecord {
  readonly existed: boolean;
  readonly plugins: readonly string[];
  readonly objectiveExcluded: readonly string[];
  readonly admiralExcluded: readonly string[];
}

interface InstallRecord {
  readonly installPath?: string;
  readonly version?: string;
}

interface TrustCheckInput {
  readonly pluginsRoot: string;
  readonly installs: Readonly<Record<string, readonly InstallRecord[]>>;
  readonly knownMarketplaces: Readonly<Record<string, { readonly installLocation?: string }>>;
  readonly trusted: Readonly<Record<string, string>>;
}

/** 미이관 구형 `plugins`·`objectiveExcluded`가 남아 있는지 판정한다(`undefined`와 빈 배열 `[]`만 완료로 본다). */
export function hasPendingLegacyPlugins(record: Record<string, unknown>): boolean {
  const hasPlugins = Object.hasOwn(record, "plugins") && record.plugins !== undefined
    && !(Array.isArray(record.plugins) && record.plugins.length === 0);
  const hasExcluded = Object.hasOwn(record, "objectiveExcluded") && record.objectiveExcluded !== undefined
    && !(Array.isArray(record.objectiveExcluded) && record.objectiveExcluded.length === 0);
  return hasPlugins || hasExcluded;
}

/**
 * 일반 `store.commit`이 미이관 구형 `plugins`·`objectiveExcluded`를 실수로 덮어쓰지 않도록 디스크 원본에서 보존한다.
 * 스키마에서 `plugins`·`objectiveExcluded`가 제거된 뒤 기동 이관이 실패·보류되어 디스크에 남아 있을 때만 원시 필드를 함께 유지한다.
 */
export function preservePendingLegacyPlugins(
  stateFile: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (Object.hasOwn(payload, "plugins") || Object.hasOwn(payload, "objectiveExcluded")) return payload;
  if (!lstatOrNull(stateFile)) return payload;
  const existingRaw = readRegularContainedFile(path.dirname(stateFile), stateFile);
  const existing: unknown = JSON.parse(existingRaw);
  if (!isPlainObject(existing)) throw new Error("plugin_migration_invalid_state_record");
  if (!hasPendingLegacyPlugins(existing)) return payload;
  return {
    ...payload,
    ...(Object.hasOwn(existing, "plugins") && existing.plugins !== undefined ? { plugins: existing.plugins } : {}),
    ...(Object.hasOwn(existing, "objectiveExcluded") && existing.objectiveExcluded !== undefined ? { objectiveExcluded: existing.objectiveExcluded } : {}),
  };
}

/** 이관이 끝나 검증된 사령관의 `state.json`에서 구형 `plugins`·`objectiveExcluded` 원시 키를 제거한다. */
function clearLegacyPlugins(record: Record<string, unknown>): Record<string, unknown> {
  const { plugins: _plugins, objectiveExcluded: _excluded, ...rest } = record;
  return rest;
}

/** Console 슬롯 lock 아래, `migrateCommodoreIntel` 직후이자 `createCommodoreEntities` 전에 실행한다. */
export function migrateCommodorePlugins(dataDir: string): CommodorePluginMigrationResult {
  let migratedCommodores = 0;
  let migratedPlugins = 0;
  let deferredPlugins = 0;
  let unresolved = 0;

  try {
    const rootStat = lstatOrNull(dataDir);
    if (!rootStat) return { migratedCommodores, migratedPlugins, deferredPlugins, unresolved };
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("plugin_migration_unsafe_root");
    const root = fs.realpathSync.native(dataDir);

    const entitiesRoot = path.join(root, "commodore");
    const entitiesStat = lstatOrNull(entitiesRoot);
    if (!entitiesStat) return { migratedCommodores, migratedPlugins, deferredPlugins, unresolved };
    ensureExistingContainedDirectory(root, entitiesRoot);

    const pluginsRoot = path.join(root, PLUGINS_DIR);
    const pluginsRootStat = lstatOrNull(pluginsRoot);
    if (pluginsRootStat) ensureExistingContainedDirectory(root, pluginsRoot);

    const globalFile = path.join(pluginsRoot, GLOBAL_FILE);
    const markerFile = path.join(pluginsRoot, GLOBAL_MIGRATION_MARKER_FILE);
    const existingGlobal = pluginsRootStat
      ? readExistingGlobalRecord(pluginsRoot, globalFile)
      : { existed: false, plugins: [], objectiveExcluded: [], admiralExcluded: [] };
    const initialMigrationDone = pluginsRootStat
      ? readGlobalMigrationMarker(pluginsRoot, markerFile)
      : false;

    const sources: CommodorePluginSource[] = [];
    for (const entry of fs.readdirSync(entitiesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!COMMODORE_ID.test(entry.name)) continue;
      try {
        const source = readCommodorePluginSource(entitiesRoot, entry.name);
        if (source) sources.push(source);
      } catch (error) {
        unresolved += 1;
        console.warn(`[commodore] plugin migration ${entry.name}: ${error instanceof Error ? error.message : "plugin_migration_failed"}; source preserved`);
      }
    }

    if (sources.length === 0) return { migratedCommodores, migratedPlugins, deferredPlugins, unresolved };

    const existingGlobalSet = new Set(existingGlobal.plugins);
    const existingGlobalByName = new Map<string, string>();
    for (const id of existingGlobal.plugins) {
      const { plugin } = splitPluginId(id);
      if (!existingGlobalByName.has(plugin)) existingGlobalByName.set(plugin, id);
    }

    const settledIds = new Set<string>();
    const deferredIds = new Set<string>();
    const candidateIds: string[] = [];
    const seenCandidates = new Set<string>();

    for (const source of sources) {
      for (const pluginId of source.plugins) {
        if (existingGlobalSet.has(pluginId)) {
          settledIds.add(pluginId);
          continue;
        }
        const { plugin } = splitPluginId(pluginId);
        if (existingGlobalByName.has(plugin)) {
          settledIds.add(pluginId);
          continue;
        }
        if (seenCandidates.has(pluginId)) continue;
        seenCandidates.add(pluginId);
        candidateIds.push(pluginId);
      }
    }

    // 1단계: 기존 global.json에 없는 신규 후보 간 동명(`@` 왼쪽) 중복 — 결정적 첫 후보만 승격 후보로 삼고
    // 후속 동명 후보는 선행 후보가 실제 global.json에 승격됐을 때만 무시·정리한다.
    const firstByName = new Map<string, string>();
    const activeIds: string[] = [];
    const sameNameReplacedBy = new Map<string, string>();
    for (const pluginId of candidateIds) {
      const { plugin } = splitPluginId(pluginId);
      const winner = firstByName.get(plugin);
      if (!winner) {
        firstByName.set(plugin, pluginId);
        activeIds.push(pluginId);
      } else {
        sameNameReplacedBy.set(pluginId, winner);
      }
    }

    // 2단계: 신뢰 확인 경계 — 설치본에 실행 명령이 있고 registry.json trusted[id]와 버전이 다르면 절대 승격하지 않는다.
    const afterTrust: string[] = [];
    if (activeIds.length > 0) {
      const trustInput = pluginsRootStat
        ? readTrustCheckInput(pluginsRoot)
        : { pluginsRoot, installs: {}, knownMarketplaces: {}, trusted: {} };
      for (const pluginId of activeIds) {
        const verdict = checkPluginTrust(trustInput, pluginId);
        if (!verdict.allowed) {
          deferredIds.add(pluginId);
          console.warn(`[commodore] plugin migration held untrusted plugin ${pluginId} (${verdict.reason}); source preserved`);
          continue;
        }
        afterTrust.push(pluginId);
      }
    }

    // 3단계: MAX_GLOBAL_PLUGINS(64개) 상한 — 남은 슬롯까지만 승격하고 초과 원본은 state.json에 보류한다.
    const remainingSlots = Math.max(0, MAX_GLOBAL_PLUGINS - existingGlobal.plugins.length);
    const promoted = afterTrust.slice(0, remainingSlots);
    const overflow = afterTrust.slice(remainingSlots);
    if (overflow.length > 0) {
      for (const pluginId of overflow) deferredIds.add(pluginId);
      console.warn(`[commodore] plugin migration limit (${MAX_GLOBAL_PLUGINS}) exceeded; deferred ${overflow.length} overflow plugin(s); source preserved`);
    }

    const promotedSet = new Set(promoted);
    for (const pluginId of promotedSet) settledIds.add(pluginId);
    for (const [loser, winner] of sameNameReplacedBy) {
      if (promotedSet.has(winner)) settledIds.add(loser);
      else deferredIds.add(loser);
    }

    deferredPlugins = deferredIds.size;
    if (deferredIds.size > 0) unresolved += deferredIds.size;

    // 4단계: global.json 및 최초 1회 마커(global-migration.json)를 먼저 커밋·검증한다.
    // 최초 이전에서만 기존 전역 포함 전원 적용 ON(`objectiveExcluded` 비움)으로 초기화하고, 이후 재기동에서는 사용자 토글을 보존한다.
    const runInitialReset = !initialMigrationDone && settledIds.size > 0;
    const needsGlobalWrite = promoted.length > 0 || (runInitialReset && existingGlobal.objectiveExcluded.length > 0);

    if (needsGlobalWrite) {
      const nextPlugins = [...existingGlobal.plugins, ...promoted];
      const nextExcluded = runInitialReset ? [] : [...existingGlobal.objectiveExcluded];
      const nextBody: { version: 1; plugins: readonly string[]; objectiveExcluded?: readonly string[]; admiralExcluded?: readonly string[] } = {
        version: 1,
        plugins: nextPlugins,
        ...(nextExcluded.length > 0 ? { objectiveExcluded: nextExcluded } : {}),
        ...(existingGlobal.admiralExcluded.length > 0 ? { admiralExcluded: existingGlobal.admiralExcluded } : {}),
      };
      fs.mkdirSync(pluginsRoot, { recursive: true, mode: 0o700 });
      ensureExistingContainedDirectory(root, pluginsRoot);
      const existingGlobalStat = lstatOrNull(globalFile);
      if (existingGlobalStat && (!existingGlobalStat.isFile() || existingGlobalStat.isSymbolicLink() || !isContainedPath(pluginsRoot, globalFile))) {
        throw new Error("plugin_migration_unsafe_global_file");
      }
      writeFileAtomic(globalFile, `${JSON.stringify(nextBody, null, 2)}\n`);
      const verified = JSON.parse(readRegularContainedFile(pluginsRoot, globalFile)) as unknown;
      if (!isDeepStrictEqual(verified, nextBody)) throw new Error("plugin_migration_global_verification_failed");
      migratedPlugins = promoted.length;
    } else if (settledIds.size > 0 && existingGlobal.existed) {
      // 기존 global.json의 항목으로 대체·중복 정리할 때도 디스크 상의 global.json 존재·무결성을 재확인한다.
      const recheck = readExistingGlobalRecord(pluginsRoot, globalFile);
      if (!isDeepStrictEqual(recheck.plugins, existingGlobal.plugins)) {
        throw new Error("plugin_migration_global_verification_failed");
      }
    }

    if (runInitialReset) {
      fs.mkdirSync(pluginsRoot, { recursive: true, mode: 0o700 });
      ensureExistingContainedDirectory(root, pluginsRoot);
      const markerStat = lstatOrNull(markerFile);
      if (markerStat && (!markerStat.isFile() || markerStat.isSymbolicLink() || !isContainedPath(pluginsRoot, markerFile))) {
        throw new Error("plugin_migration_unsafe_marker");
      }
      const markerBody = { version: 1, completed: true } as const;
      writeFileAtomic(markerFile, `${JSON.stringify(markerBody, null, 2)}\n`);
      const verifiedMarker = JSON.parse(readRegularContainedFile(pluginsRoot, markerFile)) as unknown;
      if (!isDeepStrictEqual(verifiedMarker, markerBody)) throw new Error("plugin_migration_marker_verification_failed");
    }

    // 5단계: global.json과 마커가 커밋·검증된 뒤에만 이관·정리 완료된 항목을 각 사령관 state.json에서 정리한다.
    for (const source of sources) {
      const remaining = source.plugins.filter((id) => deferredIds.has(id));
      const settledCount = source.plugins.length - remaining.length;
      if (settledCount === 0) continue;
      try {
        ensureExistingContainedDirectory(entitiesRoot, source.dir);
        const stateStat = lstatOrNull(source.stateFile);
        if (!stateStat || !stateStat.isFile() || stateStat.isSymbolicLink() || !isContainedPath(source.dir, source.stateFile)) {
          throw new Error("plugin_migration_unsafe_state_file");
        }
        let nextRecord: Record<string, unknown>;
        if (remaining.length === 0) {
          nextRecord = clearLegacyPlugins(source.rawRecord);
        } else {
          const remainingExcluded = remaining.filter((id) => source.excludedSet.has(id));
          nextRecord = {
            ...clearLegacyPlugins(source.rawRecord),
            plugins: remaining,
            ...(remainingExcluded.length > 0 ? { objectiveExcluded: remainingExcluded } : {}),
          };
        }
        writeFileAtomic(source.stateFile, JSON.stringify(nextRecord));
        const written = JSON.parse(readRegularContainedFile(source.dir, source.stateFile)) as unknown;
        if (!isDeepStrictEqual(written, nextRecord)) throw new Error("plugin_migration_state_verification_failed");
        migratedCommodores += 1;
      } catch (error) {
        unresolved += 1;
        console.warn(`[commodore] plugin migration ${source.commodoreId}: ${error instanceof Error ? error.message : "plugin_migration_state_clear_failed"}; source preserved`);
      }
    }
  } catch (error) {
    unresolved += 1;
    console.warn(`[commodore] plugin migration console-data: ${error instanceof Error ? error.message : "plugin_migration_io_failed"}; source preserved`);
  }

  return { migratedCommodores, migratedPlugins, deferredPlugins, unresolved };
}

function readGlobalMigrationMarker(pluginsRoot: string, markerFile: string): boolean {
  if (!lstatOrNull(markerFile)) return false;
  const raw = JSON.parse(readRegularContainedFile(pluginsRoot, markerFile)) as unknown;
  if (!isPlainObject(raw) || raw.version !== 1 || raw.completed !== true) {
    throw new Error("plugin_migration_invalid_marker");
  }
  return true;
}

function readExistingGlobalRecord(pluginsRoot: string, globalFile: string): GlobalRecord {
  if (!lstatOrNull(globalFile)) return { existed: false, plugins: [], objectiveExcluded: [], admiralExcluded: [] };
  const raw = JSON.parse(readRegularContainedFile(pluginsRoot, globalFile)) as unknown;
  if (!isPlainObject(raw) || raw.version !== 1 || !Array.isArray(raw.plugins)) {
    throw new Error("plugin_migration_invalid_global_record");
  }
  const plugins: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.plugins) {
    if (typeof item !== "string" || !pluginIdSchema.safeParse(item).success) {
      throw new Error("plugin_migration_invalid_global_record");
    }
    if (seen.has(item)) continue;
    seen.add(item);
    plugins.push(item);
  }
  if (plugins.length > MAX_GLOBAL_PLUGINS) throw new Error("plugin_migration_invalid_global_record");

  const excluded = (value: unknown): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !pluginIdSchema.safeParse(item).success)) {
      throw new Error("plugin_migration_invalid_global_record");
    }
    return [...new Set(value as string[])];
  };
  return { existed: true, plugins, objectiveExcluded: excluded(raw.objectiveExcluded), admiralExcluded: excluded(raw.admiralExcluded) };
}

function readCommodorePluginSource(entitiesRoot: string, commodoreId: string): CommodorePluginSource | null {
  const dir = path.join(entitiesRoot, commodoreId);
  ensureExistingContainedDirectory(entitiesRoot, dir);
  // workspace → UUID 이주가 아직 진행 중인 디렉터리는 건너뛴다.
  if (lstatOrNull(path.join(dir, MIGRATION_MARKER_FILE)) !== null) return null;

  const stateFile = path.join(dir, "state.json");
  if (!lstatOrNull(stateFile)) return null;
  const rawStateText = readRegularContainedFile(dir, stateFile);
  let parsedRaw: unknown;
  try { parsedRaw = JSON.parse(rawStateText); } catch { return null; }
  if (!isPlainObject(parsedRaw)) return null;
  if (!hasPendingLegacyPlugins(parsedRaw)) return null;

  // 한 항목이라도 규격 밖이면 조용히 누락하지 않고 이 사령관의 이관을 보류한다(fail-closed).
  const rawPlugins = parsedRaw.plugins;
  if (!Array.isArray(rawPlugins) || rawPlugins.length === 0) {
    throw new Error("plugin_migration_invalid_plugins_field");
  }
  const plugins: string[] = [];
  const seen = new Set<string>();
  for (const item of rawPlugins) {
    if (typeof item !== "string" || !pluginIdSchema.safeParse(item).success) {
      throw new Error("plugin_migration_invalid_plugin_id");
    }
    if (seen.has(item)) continue;
    seen.add(item);
    plugins.push(item);
  }

  const excludedSet = new Set<string>();
  if (Object.hasOwn(parsedRaw, "objectiveExcluded") && parsedRaw.objectiveExcluded !== undefined) {
    if (!Array.isArray(parsedRaw.objectiveExcluded)) throw new Error("plugin_migration_invalid_excluded_field");
    for (const item of parsedRaw.objectiveExcluded) {
      if (typeof item !== "string" || !pluginIdSchema.safeParse(item).success) {
        throw new Error("plugin_migration_invalid_excluded_id");
      }
      if (seen.has(item)) excludedSet.add(item);
    }
  }

  return { commodoreId, dir, stateFile, rawRecord: parsedRaw, plugins, excludedSet };
}

/** 신뢰 확인용 메타데이터를 읽기 전용으로 적재한다(`keys.json`·OAuth는 절대 읽지 않는다). */
function readTrustCheckInput(pluginsRoot: string): TrustCheckInput {
  let trusted: Record<string, string> = {};
  const registryFile = path.join(pluginsRoot, REGISTRY_FILE);
  if (lstatOrNull(registryFile)) {
    const raw = JSON.parse(readRegularContainedFile(pluginsRoot, registryFile)) as unknown;
    if (!isPlainObject(raw) || raw.version !== 1) throw new Error("plugin_migration_invalid_registry");
    if (raw.trusted !== undefined) {
      if (!isPlainObject(raw.trusted)) throw new Error("plugin_migration_invalid_registry");
      trusted = Object.fromEntries(Object.entries(raw.trusted).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  }

  let installs: Record<string, readonly InstallRecord[]> = {};
  let knownMarketplaces: Record<string, { readonly installLocation?: string }> = {};
  const claudeDir = path.join(pluginsRoot, "claude");
  if (lstatOrNull(claudeDir)) {
    ensureExistingContainedDirectory(pluginsRoot, claudeDir);
    const claudePluginsDir = path.join(claudeDir, "plugins");
    if (lstatOrNull(claudePluginsDir)) {
      ensureExistingContainedDirectory(pluginsRoot, claudePluginsDir);
      const installedFile = path.join(claudePluginsDir, "installed_plugins.json");
      if (lstatOrNull(installedFile)) {
        const raw = JSON.parse(readRegularContainedFile(pluginsRoot, installedFile)) as unknown;
        if (!isPlainObject(raw) || !isPlainObject(raw.plugins)) throw new Error("plugin_migration_invalid_installed_plugins");
        installs = raw.plugins as Record<string, readonly InstallRecord[]>;
      }
      const knownFile = path.join(claudePluginsDir, "known_marketplaces.json");
      if (lstatOrNull(knownFile)) {
        const raw = JSON.parse(readRegularContainedFile(pluginsRoot, knownFile)) as unknown;
        if (!isPlainObject(raw)) throw new Error("plugin_migration_invalid_known_marketplaces");
        knownMarketplaces = raw as Record<string, { readonly installLocation?: string }>;
      }
    }
  }

  return { pluginsRoot, installs, knownMarketplaces, trusted };
}

/**
 * 로컬 설치본에 실행 명령(hooks / stdio MCP / headersHelper)이 있는지 검사하고,
 * 실행 명령이 있으면 `registry.json`의 `trusted[id]`와 버전이 정확히 일치할 때만 승격을 허용한다.
 * 컨테인먼트 위반·깨진 매니페스트 등 판정 불가 상태는 fail-closed(보류)로 처리한다.
 */
function checkPluginTrust(
  input: TrustCheckInput,
  pluginId: string,
): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } {
  const records = input.installs[pluginId];
  if (records === undefined) return { allowed: true };
  if (!Array.isArray(records) || records.length === 0) return { allowed: true };
  const install = records[0];
  if (!isPlainObject(install)) return { allowed: false, reason: "invalid_install_record" };
  if (typeof install.installPath !== "string" || !install.installPath.trim()) return { allowed: true };

  const installStat = lstatOrNull(install.installPath);
  if (!installStat) return { allowed: true };
  if (!installStat.isDirectory() || installStat.isSymbolicLink() || !isContainedPath(input.pluginsRoot, install.installPath)) {
    return { allowed: false, reason: "unsafe_install_path" };
  }

  try {
    const realInstallDir = fs.realpathSync.native(install.installPath);
    const { inspectDir, manifest } = resolveInstalledManifest(input, pluginId, realInstallDir);
    const hasRuns = inspectHasExecutableRuns(inspectDir, manifest);
    if (!hasRuns) return { allowed: true };

    const manifestVersion = typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : undefined;
    const installVersion = typeof install.version === "string" && install.version.trim() ? install.version.trim() : undefined;
    const version = manifestVersion ?? installVersion ?? "unversioned";
    if (input.trusted[pluginId] === version) return { allowed: true };
    return { allowed: false, reason: `untrusted_version:${version}` };
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : "trust_inspection_failed" };
  }
}

function resolveInstalledManifest(
  input: TrustCheckInput,
  pluginId: string,
  realInstallDir: string,
): { readonly inspectDir: string; readonly manifest: Record<string, unknown> } {
  const ownMetaDir = path.join(realInstallDir, ".claude-plugin");
  const ownManifestFile = path.join(ownMetaDir, "plugin.json");
  if (lstatOrNull(ownMetaDir)) {
    ensureExistingContainedDirectory(realInstallDir, ownMetaDir);
    if (lstatOrNull(ownManifestFile)) {
      const raw = JSON.parse(readRegularContainedFile(realInstallDir, ownManifestFile)) as unknown;
      if (!isPlainObject(raw)) throw new Error("invalid_plugin_manifest");
      return { inspectDir: realInstallDir, manifest: raw };
    }
  }

  // strict:false 플러그인의 자립 사본(`loaded/`)이 이미 있으면 그쪽 매니페스트를 읽는다.
  const { plugin, marketplace } = splitPluginId(pluginId);
  const loadedDir = path.join(input.pluginsRoot, "loaded", marketplace, plugin, path.basename(realInstallDir));
  const loadedStat = lstatOrNull(loadedDir);
  if (loadedStat) {
    ensureExistingContainedDirectory(input.pluginsRoot, loadedDir);
    const realLoadedDir = fs.realpathSync.native(loadedDir);
    const loadedMetaDir = path.join(realLoadedDir, ".claude-plugin");
    const loadedManifestFile = path.join(loadedMetaDir, "plugin.json");
    if (lstatOrNull(loadedMetaDir)) {
      ensureExistingContainedDirectory(realLoadedDir, loadedMetaDir);
      if (lstatOrNull(loadedManifestFile)) {
        const raw = JSON.parse(readRegularContainedFile(realLoadedDir, loadedManifestFile)) as unknown;
        if (!isPlainObject(raw)) throw new Error("invalid_loaded_manifest");
        return { inspectDir: realLoadedDir, manifest: raw };
      }
    }
  }

  // 아직 `loaded/` 사본이 없는 strict:false 플러그인은 마켓플레이스 선언에서 구성 요소를 읽는다.
  const marketplaceEntry = readStrictFalseMarketplaceEntry(input, marketplace, plugin);
  if (marketplaceEntry) return { inspectDir: realInstallDir, manifest: marketplaceEntry };
  return { inspectDir: realInstallDir, manifest: {} };
}

function readStrictFalseMarketplaceEntry(
  input: TrustCheckInput,
  marketplace: string,
  plugin: string,
): Record<string, unknown> | null {
  const location = input.knownMarketplaces[marketplace]?.installLocation;
  if (typeof location !== "string" || !location.trim()) return null;
  const locStat = lstatOrNull(location);
  if (!locStat) return null;
  if (locStat.isSymbolicLink() || !isContainedPath(input.pluginsRoot, location)) {
    throw new Error("unsafe_marketplace_location");
  }

  let file = location;
  if (locStat.isDirectory()) {
    const metaDir = path.join(location, ".claude-plugin");
    if (!lstatOrNull(metaDir)) return null;
    ensureExistingContainedDirectory(input.pluginsRoot, metaDir);
    file = path.join(metaDir, "marketplace.json");
  }
  if (!lstatOrNull(file)) return null;
  const raw = JSON.parse(readRegularContainedFile(input.pluginsRoot, file)) as unknown;
  if (!isPlainObject(raw) || !Array.isArray(raw.plugins)) return null;
  const entry = raw.plugins.find((item) => isPlainObject(item) && item.name === plugin);
  if (!isPlainObject(entry) || entry.strict !== false) return null;
  return entry;
}

/** `plugins.ts`의 `describe`/`hookCommands`/`mcpDeclarations`와 동일한 실행 명령 판정(읽기 전용·컨테인먼트 강제). */
function inspectHasExecutableRuns(dir: string, manifest: Record<string, unknown>): boolean {
  const readContainedManifestJson = (relative: string): unknown => {
    const lexical = inside(dir, relative);
    if (!lexical) throw new Error("unsafe_plugin_reference");
    if (!lstatOrNull(lexical)) return undefined;
    return JSON.parse(readRegularContainedFile(dir, lexical));
  };

  // 1) hooks 검사: manifest.hooks + hooks/hooks.json
  const hasHookCommand = (value: unknown): boolean => {
    const table = isPlainObject(value) && isPlainObject(value.hooks) ? value.hooks : value;
    if (!isPlainObject(table)) return false;
    for (const groups of Object.values(table)) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
        for (const hook of group.hooks) {
          if (isPlainObject(hook) && typeof hook.command === "string") return true;
        }
      }
    }
    return false;
  };

  const declaredHooks = manifest.hooks;
  for (const item of Array.isArray(declaredHooks) ? declaredHooks : [declaredHooks]) {
    if (typeof item === "string") {
      if (hasHookCommand(readContainedManifestJson(item))) return true;
    } else if (hasHookCommand(item)) {
      return true;
    }
  }
  const hooksDir = path.join(dir, "hooks");
  if (lstatOrNull(hooksDir)) {
    ensureExistingContainedDirectory(dir, hooksDir);
    const hooksFile = path.join(hooksDir, "hooks.json");
    if (lstatOrNull(hooksFile)) {
      if (hasHookCommand(JSON.parse(readRegularContainedFile(dir, hooksFile)))) return true;
    }
  }

  // 2) MCP 검사: manifest.mcpServers + .mcp.json (stdio command / headersHelper)
  const hasMcpExecution = (value: unknown): boolean => {
    const table = isPlainObject(value) && isPlainObject(value.mcpServers) ? value.mcpServers : value;
    if (!isPlainObject(table)) return false;
    for (const [name, config] of Object.entries(table)) {
      if (!isPlainObject(config) || !SEGMENT.test(name)) continue;
      if (typeof config.command === "string" && config.command.trim()) return true;
      if (typeof config.headersHelper === "string" && config.headersHelper.trim()) return true;
    }
    return false;
  };

  const declaredMcp = manifest.mcpServers;
  for (const item of Array.isArray(declaredMcp) ? declaredMcp : [declaredMcp]) {
    if (typeof item === "string") {
      if (hasMcpExecution(readContainedManifestJson(item))) return true;
    } else if (hasMcpExecution(item)) {
      return true;
    }
  }
  const mcpFile = path.join(dir, ".mcp.json");
  if (lstatOrNull(mcpFile)) {
    if (hasMcpExecution(JSON.parse(readRegularContainedFile(dir, mcpFile)))) return true;
  }

  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function lstatOrNull(target: string): fs.Stats | null {
  try { return fs.lstatSync(target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function isContainedPath(root: string, target: string): boolean {
  try {
    const realRoot = fs.realpathSync.native(root);
    const realTarget = fs.realpathSync.native(target);
    const relative = path.relative(realRoot, realTarget);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function ensureExistingContainedDirectory(root: string, dir: string): void {
  const stat = lstatOrNull(dir);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || !isContainedPath(root, dir)) {
    throw new Error("plugin_migration_unsafe_directory");
  }
}

function readRegularContainedFile(root: string, file: string): string {
  const stat = lstatOrNull(file);
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || !isContainedPath(root, file)) {
    throw new Error("plugin_migration_unsafe_file");
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}
