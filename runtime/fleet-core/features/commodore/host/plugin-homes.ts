import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isolatedAgentEnv } from "@fleet-console/agent-runtime";
import { locateAgyExecutable, withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import { locateCodexExecutable } from "@fleet-console/agent-runtime/codex";
import { withHidden } from "@fleet-console/process";

import type { InjectedSkillEntry } from "@fleet-console/protocol/features/execution/shared/session-injection";
import { COMPONENT_KEYS, pluginSkillCatalog, type PluginMcpServer } from "./plugins.js";

/** 플러그인 MCP 선언 하나(`pluginMcpServers`의 config) — 타입 이름은 plugins.ts 가 소유한다. */
type ExternalMcpServer = PluginMcpServer["config"];

/**
 * 홈별 플러그인 맞추기 — commodore-plugins 의 전역 설치본(Claude 형식 원본)을 Codex·agy 계정 홈에 실복사로 맞춘다.
 * Claude 는 홈 설치 없이 원본 경로를 세션에 넘기므로 여기서 다루지 않는다.
 *
 * - Codex: `<CODEX_HOME>/plugins/cache/fleet/<이름>/local` 에 변환본을 두고 `config.toml` 의 `[plugins."<이름>@fleet"]`는
 *   언제나 `enabled = false` 로 둔다. 세션은 `codexSessionPlugins` 가 만든 `thread/start` `config.plugins` 로 허용분만 켠다.
 *   주입이 빠지면 아무것도 노출되지 않는다. MCP 의 `${CLAUDE_PLUGIN_ROOT}`는 Codex 가 펼치지 않으므로 절대 경로로 바꿔 쓰고
 *   `${VAR}` 키는 값이 아니라 이름만 Codex 네이티브 필드(`env_vars`·`bearer_token_env_var`·`env_http_headers`)로 옮긴다.
 *   훅은 신뢰 우회 없이 Fleet 관리 플러그인 훅만 app-server `hooks/list` 의 currentHash 로 `hooks.state` 에 기록한다.
 * - agy: `<root>/.gemini/config/plugins/<폴더>` 에 `agy plugin install` 변환본을 두고 `config/config.json` 에서 언제나
 *   비활성으로 둔다. `plugin.json` 없이 `.claude-plugin/marketplace.json` 루트 항목만 둔 설치본과 `name` 없는 `plugin.json`은
 *   임시 사본에 쓸 수 있는 `plugin.json`을 세워 변환기에 넘긴다(`prepareMarketplacePlugin`). 세션은 `agySessionPlugins` 가 허용분만 세션 폴더의 다른 이름(`fleet--<폴더>`)으로 복사해 추가 폴더로
 *   싣는다(같은 폴더 이름은 홈의 비활성 상태에 막힌다 — agy 1.5.31 실측). 변환본의 `mcp_config.json`은 지우고 MCP 는 원본에서
 *   뽑아 세션 스코프로 넘긴다.
 *
 * 원본·설치본 지문과 소유 목록은 홈 밖이 아닌 Fleet 기록(`fleet-plugins.json`)에 둔다 — agy 재설치는 플러그인 폴더를 통째로
 * 바꾸므로 폴더 안 표식은 남지 않는다. 같은 홈은 프로세스 안 줄과 잠금 폴더로 직렬화하고, 차이가 없으면 쓰지도 CLI 를
 * 띄우지도 않는다. 비관리 항목은 건드리지 않는다. 중간 실패는 기록을 옛 값으로 남겨 다음 맞추기가 다시 시도한다.
 */

export type PluginHomeProvider = "codex" | "antigravity";

/** codex = `CODEX_HOME`, antigravity = `<root>/.gemini`(agy 의 HOME 은 그 부모). */
export interface PluginHome {
  readonly provider: PluginHomeProvider;
  readonly home: string;
}

/** 맞출 원본 — commodore-plugins 전역 설치본(`ResolvedPlugin`의 id·이름·경로). */
export interface ManagedPluginSource {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface PluginHomeSyncReport {
  readonly provider: PluginHomeProvider;
  readonly home: string;
  /** 이번 맞추기가 홈에 무엇이든 썼는지. */
  readonly changed: boolean;
  readonly installed: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
  readonly failed: readonly { readonly id: string; readonly reason: string }[];
  /** 설치는 됐지만 Codex 로 옮기지 못한 MCP 서버 등. */
  readonly warnings: readonly string[];
}

export interface CodexSessionPlugins {
  readonly skills?: readonly InjectedSkillEntry[];
  /** `thread/start` `config`에 병합한다. 허용한 Fleet 관리분만 true, 나머지 관리분·비관리 설치분은 false. */
  readonly config: { readonly plugins: Readonly<Record<string, { readonly enabled: boolean }>> };
  /** allow 중 이 홈에 설치되지 않은 경로. */
  readonly missing: readonly string[];
}

export interface AgySessionPlugins {
  readonly skills?: readonly InjectedSkillEntry[];
  /** `session/new.additionalDirectories`에 더한다. */
  readonly additionalRoots: readonly string[];
  readonly plugins: readonly { readonly source: string; readonly folder: string }[];
  /** 허용 플러그인 원본의 MCP 선언(`plugin:<플러그인>:<서버>`). `${VAR}` 채우기와 이름 충돌 처리는 세션 쪽이 한다. */
  readonly externalMcpServers?: Readonly<Record<string, ExternalMcpServer>>;
  readonly missing: readonly string[];
  /** 세션을 닫은 뒤 부른다. 여러 번 불러도 된다. */
  dispose(): Promise<void>;
}

/** Codex app-server 의 설정 창구 — 테스트는 가짜를 넣는다. */
export interface CodexConfigPort {
  hooks(): Promise<readonly { readonly key: string; readonly pluginId: string | null; readonly currentHash: string; readonly trustStatus: string }[]>;
  read(): Promise<Record<string, unknown>>;
  write(edits: readonly { readonly keyPath: string; readonly value: unknown }[]): Promise<void>;
  close(): Promise<void>;
}

export interface PluginHomesOptions {
  readonly managed: () => readonly ManagedPluginSource[];
  readonly listPluginHomes: () => Promise<readonly PluginHome[]>;
  /** 원본 폴더의 MCP 선언(`pluginMcpServers`). `${CLAUDE_PLUGIN_ROOT}`는 넘긴 폴더로 펼친다. */
  /** `manifest`를 주면 폴더의 plugin.json 대신 그것에서 MCP 선언을 읽는다(plugin.json 없는 마켓 설치본의 합성 매니페스트). */
  readonly mcpServersOf: (dir: string, pluginName: string, manifest?: Record<string, unknown>) => readonly PluginMcpServer[];
  /** 자식 기반 환경. 생략하면 Console 프로세스 환경이다. 언제나 `isolatedAgentEnv`로 인증을 걷는다. */
  readonly env?: () => NodeJS.ProcessEnv;
  /** 테스트 주입. 생략하면 `codex app-server`를 그 홈으로 띄운다. */
  readonly openCodexConfig?: (home: string, enableIds: readonly string[]) => Promise<CodexConfigPort | null>;
  /** 테스트 주입. 생략하면 `agy plugin install`을 임시 HOME 에서 돌린다. 결과 폴더는 `<tempHome>/.gemini/config/plugins/<이름>`. */
  readonly agyConvert?: (source: string, tempHome: string) => Promise<{ readonly ok: boolean; readonly output: string }>;
}

const STATE_FILE = "fleet-plugins.json";
const REMOVING = "removing:";
const CODEX_MARKETPLACE = "fleet";
const CODEX_VERSION_DIR = "local";
/** 변환 규칙이 바뀌면 올린다 — `sourceHash`에 들어가 이미 설치된 변환본도 다음 맞추기에서 다시 변환된다. codex-2: 루트 `plugin.json`을 뺀다. */
const CODEX_CONVERTER = "codex-2";
const AGY_CONVERTER = "agy-1";
const AGY_SESSION_PREFIX = "fleet--";
/** agy 설치본 안에 Fleet 이 남기는 소유 표식(내용은 플러그인 id). 기록을 잃어도 다음 맞추기가 자기 설치본을 알아본다. */
const AGY_OWNER_MARKER = ".fleet-plugin-id";
const SKIP_NAMES = new Set([".in_use", ".DS_Store"]);
const CLI_TIMEOUT_MS = 60_000;
/** 주인을 확인할 수 없는 잠금(다른 머신·표식 없음)을 버려진 것으로 보는 나이. 같은 머신의 죽은 주인은 바로 회수한다. */
const LOCK_STALE_MS = 10 * 60_000;
/** `mkdir` 직후 주인 표식을 쓰기 전의 잠금은 이만큼 지나야 버려진 것으로 본다. */
const LOCK_OWNERLESS_MS = 10_000;
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(?::-[^}]*)?\}/g;
const ONLY_PLACEHOLDER = /^\$\{([A-Za-z_][A-Za-z0-9_]{0,127})\}$/;
const BEARER_PLACEHOLDER = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]{0,127})\}$/;
const NAME_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** agy 변환기가 플러그인 구조로 알아보는 매니페스트 자리. 하나라도 있으면 원본을 그대로 넘긴다. */
const PLUGIN_MANIFEST_PATHS = [
  [".claude-plugin", "plugin.json"],
  ["plugin.json"],
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
] as const;

interface StateEntry {
  /** Codex 플러그인 이름 또는 agy 폴더 이름. */
  readonly name: string;
  readonly source: string;
  readonly sourceHash: string;
  readonly installedHash: string;
  /** 마지막 맞추기가 이 플러그인을 원본대로 맞추지 못했다. 세션에 내지 않고 다음 맞추기가 다시 한다. */
  readonly stale?: true;
}

interface WorkItem {
  readonly plugin: ManagedPluginSource;
  readonly name: string;
  readonly sourceHash: string;
  readonly kind: "install" | "update";
}

interface HomeState {
  readonly version: 1;
  readonly plugins: Readonly<Record<string, StateEntry>>;
  /** 마지막으로 맞춘 직후의 설정 파일 지문(codex `config.toml`, agy `config/config.json`). */
  readonly configHash?: string;
}

export function createPluginHomes(options: PluginHomesOptions) {
  const queues = new Map<string, Promise<unknown>>();
  const lastFailures = new Map<string, PluginHomeSyncReport>();
  // 실행 파일 찾기는 걷기 전 환경(`CODEX_BIN`·`AGY_BIN` 대체값 포함)으로 하고, 자식에게는 인증을 걷은 환경만 준다.
  const rawEnv = () => options.env?.() ?? process.env;
  const baseEnv = () => isolatedAgentEnv(rawEnv());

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

  /**
   * 지우는 중인 Fleet 설치분은 정리(캐시·설정·훅 신뢰)가 끝날 때까지 `removing:<이름>` 키로 기록에 남긴다 — 중간에 실패해도
   * 다음 맞추기가 다시 지우고, 같은 id 가 새 이름으로 다시 쓰여도 옛 이름의 소유가 사라지지 않는다.
   */
  const preserveRemoved = (removed: readonly (readonly [string, StateEntry])[]): Record<string, StateEntry> =>
    Object.fromEntries(removed.map(([, entry]) => [`${REMOVING}${entry.name}`, { ...entry, stale: true as const }]));

  /**
   * 파일을 바꾸기 전에 쓰는 기록 — 바꿀 항목은 이름을 소유한 채 stale 로, 지울 항목은 `removing:`으로 남긴다. 이후 어느 단계가
   * 실패해도(마지막 기록 쓰기 포함) 다음 맞추기는 그 자리를 비관리로 오인하지 않고, 세션은 바꾸는 중인 설치본을 내지 않는다.
   */
  const pendingState = (stateFile: string, state: HomeState, next: Record<string, StateEntry>, work: readonly WorkItem[], removed: readonly (readonly [string, StateEntry])[]): Record<string, StateEntry> => {
    const pending: Record<string, StateEntry> = { ...next, ...preserveRemoved(removed) };
    for (const item of work) {
      const previous = state.plugins[item.plugin.id];
      pending[item.plugin.id] = { name: item.name, source: item.plugin.path, sourceHash: previous?.sourceHash ?? "", installedHash: previous?.installedHash ?? "", stale: true };
    }
    writeAtomically(stateFile, `${JSON.stringify({ version: 1, plugins: pending } satisfies HomeState, null, 2)}\n`);
    return pending;
  };

  async function syncCodex(home: string): Promise<PluginHomeSyncReport> {
    const report = newReport("codex", home);
    const stateFile = path.join(home, STATE_FILE);
    const configFile = path.join(home, "config.toml");
    const cacheRoot = path.join(home, "plugins", "cache", CODEX_MARKETPLACE);
    const stagingRoot = path.join(home, "plugins", ".fleet-staging");
    for (const target of [stateFile, configFile, cacheRoot, stagingRoot]) assertNoLinks(home, target);
    const state = readState(stateFile, codexNameOf);
    const owned = new Set(Object.values(state.plugins).map((entry) => entry.name));
    // 같은 이름의 비관리 캐시(사용자 마켓 `fleet` 등)는 건드리지 않는다.
    const plan = planNames(desired(), (plugin) => codexNameOf(plugin.name), report).filter(({ plugin, name }) => {
      if (!owned.has(name) && fs.existsSync(path.join(cacheRoot, name))) { fail(report, plugin.id, `an unmanaged Codex plugin cache "${name}" already exists`); return false; }
      return true;
    });
    const next: Record<string, StateEntry> = {};
    const work: WorkItem[] = [];
    for (const { plugin, name } of plan) {
      const sourceHash = `${CODEX_CONVERTER}:${await hashTree(plugin.path)}`;
      const current = state.plugins[plugin.id];
      const dest = path.join(cacheRoot, name, CODEX_VERSION_DIR);
      assertNoLinks(home, dest);
      const installedHash = await hashTree(dest).catch(() => null);
      if (current && !current.stale && current.name === name && current.source === plugin.path && current.sourceHash === sourceHash && current.installedHash === installedHash) {
        next[plugin.id] = current;
        continue;
      }
      work.push({ plugin, name, sourceHash, kind: current ? "update" : "install" });
    }
    const planned = new Map(plan.map(({ plugin, name }) => [plugin.id, name]));
    const plannedNames = new Set(planned.values());
    // 원본이 빠졌거나 이름이 바뀐 Fleet 설치분. 새 이름이 같은 자리를 쓰면 폴더는 맞추기가 덮어쓴다.
    const removed = Object.entries(state.plugins).filter(([id, entry]) => planned.get(id) !== entry.name && !report.failed.some((row) => row.id === id));
    for (const [id, entry] of Object.entries(state.plugins)) if (!planned.has(id) && report.failed.some((row) => row.id === id)) next[id] = { ...entry, stale: true };
    const configHash = hashText(readText(configFile));
    if (!work.length && !removed.length && (!plan.length || state.configHash === configHash)) return finish(stateFile, report, { version: 1, plugins: next, ...(state.configHash ? { configHash: state.configHash } : {}) });

    if (work.length && !options.openCodexConfig && !locateCodex(rawEnv())) {
      for (const item of work) { fail(report, item.plugin.id, "codex_unavailable"); keepStale(next, state, item.plugin.id); }
      return finish(stateFile, report, { version: 1, plugins: { ...next, ...preserveRemoved(removed) }, ...(state.configHash ? { configHash: state.configHash } : {}) });
    }
    const pending = pendingState(stateFile, state, next, work, removed);
    // 새 이름은 파일을 넣기 전에 꺼 둔다 — 설정 항목이 없는 캐시가 켜진 채 보이는 틈을 두지 않는다.
    const missingHeaders = work.map(({ name }) => `${name}@${CODEX_MARKETPLACE}`).filter((id) => !hasTomlTable(readText(configFile), `plugins."${id}"`));
    if (missingHeaders.length) {
      await fsp.mkdir(home, { recursive: true });
      const body = missingHeaders.map((id) => `\n[plugins."${id}"]\nenabled = false\n`).join("");
      await fsp.appendFile(configFile, body, { mode: 0o600 });
      report.changed = true;
    }
    const touched = new Set<string>();
    for (const item of work) {
      const dest = path.join(cacheRoot, item.name, CODEX_VERSION_DIR);
      try {
        await installAtomically(stagingRoot, dest, async (staging) => {
          await copyTree(item.plugin.path, staging);
          report.warnings.push(...await convertForCodex(staging, dest, item.plugin, item.name, options.mcpServersOf));
        });
        next[item.plugin.id] = { name: item.name, source: item.plugin.path, sourceHash: item.sourceHash, installedHash: await hashTree(dest) };
        touched.add(item.plugin.id);
        (item.kind === "install" ? report.installed : report.updated).push(item.plugin.id);
        report.changed = true;
      } catch (error) {
        fail(report, item.plugin.id, messageOf(error));
        next[item.plugin.id] = pending[item.plugin.id]!;
      }
    }
    for (const [id, entry] of removed) {
      if (!plannedNames.has(entry.name)) {
        assertNoLinks(home, path.join(cacheRoot, entry.name));
        await fsp.rm(path.join(cacheRoot, entry.name), { recursive: true, force: true });
        report.changed = true;
      }
      if (!planned.has(id) && !id.startsWith(REMOVING)) report.removed.push(id);
    }

    const removedIds = removed.filter(([, entry]) => !plannedNames.has(entry.name)).map(([, entry]) => `${entry.name}@${CODEX_MARKETPLACE}`);
    const installedIds = [...new Set(Object.values(next).filter((entry) => plannedNames.has(entry.name)).map((entry) => `${entry.name}@${CODEX_MARKETPLACE}`))];
    let port: CodexConfigPort | null = null;
    try {
      port = options.openCodexConfig ? await options.openCodexConfig(home, installedIds) : await openCodexAppServer(home, installedIds, locateCodex(rawEnv()), baseEnv());
      if (!port) throw new Error("codex_unavailable");
      const config = await port.read();
      const plugins = isRecord(config.plugins) ? config.plugins : {};
      const hookState = isRecord(config.hooks) && isRecord(config.hooks.state) ? config.hooks.state : {};
      const listed = (await port.hooks()).filter((hook) => hook.pluginId !== null && installedIds.includes(hook.pluginId));
      const edits: { keyPath: string; value: unknown }[] = [];
      for (const id of installedIds) {
        const row = plugins[id];
        if (!isRecord(row) || row.enabled !== false) edits.push({ keyPath: `plugins.${tomlKey(id)}.enabled`, value: false });
      }
      for (const hook of listed) {
        const row = hookState[hook.key];
        if (hook.trustStatus !== "trusted" || !isRecord(row) || row.trusted_hash !== hook.currentHash) edits.push({ keyPath: `hooks.state.${tomlKey(hook.key)}.trusted_hash`, value: hook.currentHash });
      }
      const liveKeys = new Set(listed.map((hook) => hook.key));
      const ownedPrefixes = [...installedIds, ...removedIds].map((id) => `${id}:`);
      for (const key of Object.keys(hookState)) {
        if (ownedPrefixes.some((prefix) => key.startsWith(prefix)) && !liveKeys.has(key)) edits.push({ keyPath: `hooks.state.${tomlKey(key)}`, value: null });
      }
      for (const id of removedIds) if (plugins[id] !== undefined) edits.push({ keyPath: `plugins.${tomlKey(id)}`, value: null });
      if (edits.length) { assertNoLinks(home, configFile); await port.write(edits); report.changed = true; }
      return finish(stateFile, report, { version: 1, plugins: next, configHash: hashText(readText(configFile)) });
    } catch (error) {
      // 이번에 바꾼 설치본은 설정·훅 신뢰를 확인하지 못했으므로 세션에 내지 않고(stale) 다음 맞추기가 다시 한다.
      for (const id of touched) { fail(report, id, `config: ${messageOf(error)}`); next[id] = { ...next[id]!, stale: true }; }
      if (!touched.size) fail(report, "*", `config: ${messageOf(error)}`);
      return finish(stateFile, report, { version: 1, plugins: { ...next, ...preserveRemoved(removed) } });
    } finally {
      await port?.close().catch(() => undefined);
    }
  }

  async function syncAgy(home: string): Promise<PluginHomeSyncReport> {
    const report = newReport("antigravity", home);
    const agyHome = path.dirname(home);
    const stateFile = path.join(agyHome, STATE_FILE);
    const pluginsDir = path.join(home, "config", "plugins");
    const configFile = path.join(home, "config", "config.json");
    const staging = path.join(agyHome, ".fleet-staging");
    for (const target of [pluginsDir, configFile]) assertNoLinks(home, target);
    for (const target of [stateFile, staging]) assertNoLinks(agyHome, target);
    // 읽을 수 없는 config.json 은 빈 설정으로 덮지 않는다 — 사람·agy 의 설정을 지키고 실패로 알린다.
    const config = readJsonStrict(configFile);
    if (!config) throw new Error("agy config/config.json is not a JSON object; left unchanged");
    const state = readState(stateFile, agyFolderOf);
    const owned = new Set(Object.values(state.plugins).map((entry) => entry.name));
    const plan = planNames(desired(), (plugin) => agyFolderOf(plugin.name), report).filter(({ plugin, name }) => {
      if (!owned.has(name) && fs.existsSync(path.join(pluginsDir, name)) && readText(path.join(pluginsDir, name, AGY_OWNER_MARKER)) !== plugin.id) { fail(report, plugin.id, `an unmanaged agy plugin "${name}" already exists`); return false; }
      return true;
    });
    const next: Record<string, StateEntry> = {};
    const work: WorkItem[] = [];
    for (const { plugin, name } of plan) {
      const sourceHash = `${AGY_CONVERTER}:${await hashTree(plugin.path)}`;
      const current = state.plugins[plugin.id];
      const dest = path.join(pluginsDir, name);
      assertNoLinks(home, dest);
      const installedHash = await hashTree(dest).catch(() => null);
      if (current && !current.stale && current.name === name && current.source === plugin.path && current.sourceHash === sourceHash && current.installedHash === installedHash) { next[plugin.id] = current; continue; }
      work.push({ plugin, name, sourceHash, kind: current ? "update" : "install" });
    }
    const planned = new Map(plan.map(({ plugin, name }) => [plugin.id, name]));
    const removed = Object.entries(state.plugins).filter(([id, entry]) => planned.get(id) !== entry.name && !report.failed.some((row) => row.id === id));
    for (const [id, entry] of Object.entries(state.plugins)) if (!planned.has(id) && report.failed.some((row) => row.id === id)) next[id] = { ...entry, stale: true };
    const enabledMap = isRecord(config.plugins) ? config.plugins : {};
    const disabledOk = plan.every(({ name }) => isRecord(enabledMap[name]) && enabledMap[name].enabled === false);
    if (!work.length && !removed.length && disabledOk) return finish(stateFile, report, { version: 1, plugins: next });

    const agy = work.length && !options.agyConvert ? locateAgy(rawEnv()) : undefined;
    if (work.length && !options.agyConvert && !agy) for (const item of work.splice(0)) { fail(report, item.plugin.id, "agy_unavailable"); keepStale(next, state, item.plugin.id); }
    const pending = pendingState(stateFile, state, next, work, removed);
    // 비활성 표시를 먼저 쓴다 — 폴더가 들어온 순간에도 홈 단위로는 꺼져 있게.
    const wantDisabled = plan.filter(({ plugin }) => next[plugin.id] || work.some((item) => item.plugin.id === plugin.id)).map(({ name }) => name);
    const wantRemoved = removed.map(([, entry]) => entry.name).filter((name) => !wantDisabled.includes(name));
    if (writeAgyConfig(configFile, wantDisabled, [])) report.changed = true;
    for (const item of work) {
      const dest = path.join(pluginsDir, item.name);
      try {
        await installAtomically(staging, dest, async (target) => {
          const tempHome = await fsp.mkdtemp(path.join(staging, "home-"));
          try {
            const { dir: converted, warnings } = await convertWithAgy(item.plugin, tempHome, agy, options.agyConvert, baseEnv());
            report.warnings.push(...warnings.map((line) => `${item.plugin.id}: ${line}`));
            // 변환기가 정한 폴더 이름은 쓰지 않는다 — 자리는 언제나 Fleet 이름(`item.name`)이다.
            await fsp.rm(path.join(converted, "mcp_config.json"), { force: true });
            await fsp.writeFile(path.join(converted, AGY_OWNER_MARKER), item.plugin.id, { mode: 0o600 });
            await rewriteJsonPaths(path.join(converted, "hooks.json"), converted, dest);
            await fsp.rename(converted, target);
          } finally {
            await fsp.rm(tempHome, { recursive: true, force: true });
          }
        });
        next[item.plugin.id] = { name: item.name, source: item.plugin.path, sourceHash: item.sourceHash, installedHash: await hashTree(dest) };
        (item.kind === "install" ? report.installed : report.updated).push(item.plugin.id);
        report.changed = true;
      } catch (error) {
        fail(report, item.plugin.id, messageOf(error));
        next[item.plugin.id] = pending[item.plugin.id]!;
      }
    }
    for (const [id, entry] of removed) {
      if (!wantDisabled.includes(entry.name)) {
        assertNoLinks(home, path.join(pluginsDir, entry.name));
        await fsp.rm(path.join(pluginsDir, entry.name), { recursive: true, force: true });
        report.changed = true;
      }
      if (!planned.has(id) && !id.startsWith(REMOVING)) report.removed.push(id);
    }
    let dropped = true;
    try { if (writeAgyConfig(configFile, [], wantRemoved)) report.changed = true; }
    catch (error) { dropped = false; fail(report, "*", messageOf(error)); }
    return finish(stateFile, report, { version: 1, plugins: dropped ? next : { ...next, ...preserveRemoved(removed) } });
  }

  /** 이 프로세스의 마지막 맞추기가 홈 전체를 맞추지 못했다(링크·깨진 설정 등). 그 홈의 Fleet 설치분은 세션에 내지 않는다. */
  const homeBroken = (provider: PluginHomeProvider, home: string): boolean =>
    lastFailures.get(`${provider}:${home}`)?.failed.some((row) => row.id === "*") ?? false;

  /**
   * 같은 홈의 맞추기와 세션 선택을 프로세스 안 줄과 잠금 폴더로 한 줄에 세운다 — 세션은 바꾸는 중인 설치본을 읽지 않는다.
   * 살아 있는 다른 프로세스가 잠금을 쥐었거나 잠금을 잡을 수 없으면 기다리지 않고 `busy`로 이번 몫만 건너뛴다(세션은 연다).
   */
  const withHome = <T>(provider: PluginHomeProvider, resolved: string, task: () => Promise<T>, busy: () => T): Promise<T> =>
    serialHome(`${provider}:${resolved}`, async () => {
      let release: (() => Promise<void>) | null;
      try { release = await acquireLock(path.join(provider === "codex" ? resolved : path.dirname(resolved), `${STATE_FILE}.lock`)); }
      catch (error) { release = null; console.warn(`[commodore] ${provider} plugin home lock unavailable: ${messageOf(error)}`); }
      if (!release) {
        console.warn(`[commodore] ${provider} plugin home ${resolved} is busy; its Fleet plugins are skipped this time`);
        return busy();
      }
      try { return await task(); } finally { await release(); }
    });

  const syncPlugins = (provider: PluginHomeProvider, home: string): Promise<PluginHomeSyncReport> => {
    const resolved = path.resolve(home);
    const key = `${provider}:${resolved}`;
    return withHome(provider, resolved, async () => {
      try {
        const report = provider === "codex" ? await syncCodex(resolved) : await syncAgy(resolved);
        if (report.failed.length) lastFailures.set(key, report); else lastFailures.delete(key);
        return report;
      } catch (error) {
        const report = newReport(provider, resolved);
        report.failed.push({ id: "*", reason: messageOf(error) });
        lastFailures.set(key, report);
        return report;
      }
    }, () => {
      const report = newReport(provider, resolved);
      report.warnings.push("plugin home is busy; sync skipped");
      return report;
    });
  };

  return {
    syncPlugins,
    /** 등록된 모든 홈을 맞춘다. 홈마다 따로 돌고, 실패는 보고와 경고 로그로 남긴다(던지지 않는다). */
    async syncAll(): Promise<readonly PluginHomeSyncReport[]> {
      let homes: readonly PluginHome[] = [];
      try { homes = await options.listPluginHomes(); } catch (error) { console.warn(`[commodore] plugin homes unavailable: ${messageOf(error)}`); return []; }
      const reports = await Promise.all(homes.map((home) => syncPlugins(home.provider, home.home)));
      for (const report of reports) for (const failure of report.failed) console.warn(`[commodore] ${report.provider} plugin home sync failed for ${failure.id}: ${failure.reason}`);
      return reports;
    },
    /** 마지막 맞추기가 실패를 남긴 홈들 — 화면·API 가 무음 누락 없이 보여 줄 수 있게. */
    failures(): readonly PluginHomeSyncReport[] {
      return [...lastFailures.values()];
    },
    codexSessionPlugins(home: string, allow: readonly string[]): Promise<CodexSessionPlugins> {
      const resolved = path.resolve(home);
      // 바쁜 홈에서도 관리분·비관리분을 모두 끈 설정은 낸다(기록·설정은 원자적으로 쓰이므로 읽기만은 안전하다).
      return withHome("codex", resolved, async () => codexSession(resolved, allow), () => {
        const { config } = codexSession(resolved, []);
        return { config, missing: [...new Set(allow.map(realOrResolved))] };
      });
    },
    agySessionPlugins(home: string, allow: readonly string[], sessionOptions: { readonly tempRoot?: string; readonly signal?: AbortSignal } = {}): Promise<AgySessionPlugins> {
      const resolved = path.resolve(home);
      return withHome("antigravity", resolved, () => agySession(resolved, allow, sessionOptions),
        () => ({ additionalRoots: [], plugins: [], missing: [...new Set(allow.map(realOrResolved))], dispose: async () => undefined }));
    },
  };

  function codexSession(resolved: string, allow: readonly string[]): CodexSessionPlugins {
    const stateFile = path.join(resolved, STATE_FILE);
    const state = linkFree(resolved, stateFile) ? readState(stateFile, codexNameOf) : { version: 1 as const, plugins: {} };
    const allowSet = new Set(allow.map(realOrResolved));
    const broken = homeBroken("codex", resolved);
    const plugins: Record<string, { enabled: boolean }> = {};
    for (const id of unmanagedCodexIds(resolved)) plugins[id] = { enabled: false };
    const matched = new Set<string>();
    const skills: InjectedSkillEntry[] = [];
    for (const entry of Object.values(state.plugins)) {
      const dir = path.join(resolved, "plugins", "cache", CODEX_MARKETPLACE, entry.name, CODEX_VERSION_DIR);
      // 맞추기에 실패한 이전 설치본(stale)과 링크로 바뀐 자리는 내지 않는다 — allow 에 있어도 missing 으로 알린다.
      const enabled = !broken && allowSet.has(entry.source) && !entry.stale && linkFree(resolved, dir) && fs.existsSync(dir);
      if (enabled) {
        matched.add(entry.source);
        const manifest = path.join(dir, ".codex-plugin", "plugin.json");
        if (linkFree(dir, manifest)) {
          const declared = readJsonObject(manifest).skills;
          for (const name of pluginSkillCatalog(dir, declared)) skills.push({ name, plugin: entry.name });
        }
      }
      plugins[`${entry.name}@${CODEX_MARKETPLACE}`] = { enabled };
    }
    return { config: { plugins }, ...(skills.length ? { skills } : {}), missing: [...allowSet].filter((source) => !matched.has(source)) };
  }

  async function agySession(resolved: string, allow: readonly string[], sessionOptions: { readonly tempRoot?: string; readonly signal?: AbortSignal }): Promise<AgySessionPlugins> {
    const stateFile = path.join(path.dirname(resolved), STATE_FILE);
    const state = linkFree(path.dirname(resolved), stateFile) ? readState(stateFile, agyFolderOf) : { version: 1 as const, plugins: {} };
    const allowSet = new Set(allow.map(realOrResolved));
    const broken = homeBroken("antigravity", resolved);
    const entries = Object.values(state.plugins).filter((entry) => {
      const dir = path.join(resolved, "config", "plugins", entry.name);
      return !broken && allowSet.has(entry.source) && !entry.stale && linkFree(resolved, dir) && fs.existsSync(dir);
    });
    const missing = [...allowSet].filter((source) => !entries.some((entry) => entry.source === source));
    if (!entries.length) return { additionalRoots: [], plugins: [], missing, dispose: async () => undefined };
    const temp = await fsp.mkdtemp(path.join(sessionOptions.tempRoot ?? os.tmpdir(), "fleet-agy-session-plugins-"));
    let released: Promise<void> | null = null;
    const dispose = () => released ??= fsp.rm(temp, { recursive: true, force: true });
    try {
      await fsp.chmod(temp, 0o700);
      const base = await fsp.realpath(temp);
      const root = path.join(base, "workspace");
      const target = path.join(root, ".agents", "plugins");
      await fsp.mkdir(target, { recursive: true });
      const plugins: { source: string; folder: string }[] = [];
      const skills: InjectedSkillEntry[] = [];
      const mcp: Record<string, ExternalMcpServer> = {};
      for (const entry of entries) {
        if (sessionOptions.signal?.aborted) break;
        const from = path.join(resolved, "config", "plugins", entry.name);
        const folder = `${AGY_SESSION_PREFIX}${entry.name}`;
        await copyTree(from, path.join(target, folder));
        await rewriteJsonPaths(path.join(target, folder, "hooks.json"), from, path.join(target, folder));
        plugins.push({ source: entry.source, folder });
        for (const name of pluginSkillCatalog(path.join(target, folder))) skills.push({ name, plugin: entry.name });
        for (const server of options.mcpServersOf(entry.source, entry.name, marketplaceManifest(entry.source, entry.name) ?? undefined)) if (!(server.name in mcp)) mcp[server.name] = server.config;
      }
      return { additionalRoots: [root], plugins, ...(skills.length ? { skills } : {}), ...(Object.keys(mcp).length ? { externalMcpServers: mcp } : {}), missing, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }
}

export type PluginHomes = ReturnType<typeof createPluginHomes>;

function newReport(provider: PluginHomeProvider, home: string) {
  return { provider, home, changed: false, installed: [] as string[], updated: [] as string[], removed: [] as string[], failed: [] as { id: string; reason: string }[], warnings: [] as string[] };
}

function fail(report: ReturnType<typeof newReport>, id: string, reason: string): void {
  report.failed.push({ id, reason: reason.slice(0, 500) });
}

function finish(stateFile: string, report: ReturnType<typeof newReport>, state: HomeState): PluginHomeSyncReport {
  const before = readText(stateFile);
  const body = `${JSON.stringify(state, null, 2)}\n`;
  // 맡은 것이 없던 홈에는 기록 파일도 만들지 않는다.
  if (before !== body && (before || Object.keys(state.plugins).length || state.configHash)) writeAtomically(stateFile, body);
  return report;
}

/** 이름이 겹치는 원본은 id 순서로 먼저 온 것만 둔다. 쓸 수 없는 이름은 실패로 남긴다. */
function planNames(plugins: readonly ManagedPluginSource[], nameOf: (plugin: ManagedPluginSource) => string | null, report: ReturnType<typeof newReport>) {
  const taken = new Map<string, string>();
  const plan: { plugin: ManagedPluginSource; name: string }[] = [];
  for (const plugin of [...plugins].sort((a, b) => a.id.localeCompare(b.id))) {
    const name = nameOf(plugin);
    if (!name) { fail(report, plugin.id, `plugin name "${plugin.name}" can't be used`); continue; }
    const owner = taken.get(name);
    if (owner) { fail(report, plugin.id, `plugin name "${name}" is already used by ${owner}`); continue; }
    taken.set(name, plugin.id);
    plan.push({ plugin, name });
  }
  return plan;
}

function codexNameOf(name: string): string | null {
  const converted = name.replace(/\./g, "-");
  return NAME_SEGMENT.test(converted) ? converted : null;
}

function agyFolderOf(name: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && !name.startsWith(AGY_SESSION_PREFIX) ? name : null;
}

function idOfCodexName(state: Readonly<Record<string, StateEntry>>, codexId: string): string | undefined {
  return Object.entries(state).find(([, entry]) => `${entry.name}@${CODEX_MARKETPLACE}` === codexId)?.[0];
}

/** Codex 홈의 Fleet 밖 플러그인 id — `config.toml`의 표 머리와 캐시 폴더에서 읽는다. 제한 세션에서 함께 끈다. */
function unmanagedCodexIds(home: string): string[] {
  const ids = new Set<string>();
  for (const match of readText(path.join(home, "config.toml")).matchAll(/^\s*\[plugins\."([^"\n]+)"\]/gm)) ids.add(match[1]!);
  const cache = path.join(home, "plugins", "cache");
  for (const marketplace of safeReaddir(cache)) {
    if (marketplace === CODEX_MARKETPLACE || marketplace.startsWith(".")) continue;
    for (const plugin of safeReaddir(path.join(cache, marketplace))) if (!plugin.startsWith(".")) ids.add(`${plugin}@${marketplace}`);
  }
  for (const id of [...ids]) if (id.endsWith(`@${CODEX_MARKETPLACE}`)) ids.delete(id);
  return [...ids];
}

/**
 * Claude 형식 사본을 Codex 플러그인으로 — `.codex-plugin/plugin.json`을 세우고 `.claude-plugin`과 루트 `plugin.json`을 걷는다. MCP 는 원본 선언을
 * 최종 위치 절대 경로로 펼쳐 루트 `.mcp.json`에 다시 쓴다. 옮길 수 없는 서버는 빼고 경고로 돌려준다(값은 기록하지 않는다).
 */
async function convertForCodex(staging: string, finalRoot: string, plugin: ManagedPluginSource, name: string, mcpServersOf: PluginHomesOptions["mcpServersOf"]): Promise<string[]> {
  const warnings: string[] = [];
  const manifest = readJsonObject(path.join(staging, ".claude-plugin", "plugin.json"));
  const codex: Record<string, unknown> = { name, version: typeof manifest.version === "string" ? manifest.version : "0.0.0" };
  if (typeof manifest.description === "string") codex.description = manifest.description;
  const firstPath = (value: unknown): string | undefined => typeof value === "string" ? value : Array.isArray(value) ? value.find((item): item is string => typeof item === "string") : undefined;
  const skills = firstPath(manifest.skills) ?? (fs.existsSync(path.join(staging, "skills")) ? "./skills/" : undefined);
  if (skills) codex.skills = skills;
  const declaredHooks = manifest.hooks;
  if (isRecord(declaredHooks)) {
    const file = path.join(staging, ".fleet-codex", "hooks.json");
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, `${JSON.stringify(isRecord(declaredHooks.hooks) ? declaredHooks : { hooks: declaredHooks }, null, 2)}\n`);
    codex.hooks = "./.fleet-codex/hooks.json";
  } else {
    const hooks = firstPath(declaredHooks) ?? (fs.existsSync(path.join(staging, "hooks", "hooks.json")) ? "./hooks/hooks.json" : undefined);
    if (hooks) codex.hooks = hooks;
  }
  const servers: Record<string, Record<string, unknown>> = {};
  for (const { server, config } of mcpServersOf(plugin.path, plugin.name)) {
    const relocated = relocate(config, plugin.path, finalRoot) as ExternalMcpServer;
    const converted = codexMcpServer(relocated);
    if ("reason" in converted) warnings.push(`${plugin.id}: MCP server "${server}" not carried to Codex (${converted.reason})`);
    else servers[server] = converted.value;
  }
  await fsp.rm(path.join(staging, ".mcp.json"), { force: true });
  if (Object.keys(servers).length) {
    await fsp.writeFile(path.join(staging, ".mcp.json"), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, { mode: 0o600 });
    codex.mcpServers = "./.mcp.json";
  }
  await fsp.rm(path.join(staging, ".claude-plugin"), { recursive: true, force: true });
  // 루트 `plugin.json`(Agent Plugins 매니페스트)이 있으면 Codex 는 플러그인을 Agent Plugins 형식으로 읽어 `.codex-plugin`의
  // `mcpServers`를 버리고 루트 `mcp.json`만 본다 — 그 파일이 Agent Plugins MCP 형식이 아니면 MCP 가 하나도 붙지 않는다.
  await fsp.rm(path.join(staging, "plugin.json"), { force: true });
  await fsp.mkdir(path.join(staging, ".codex-plugin"), { recursive: true });
  await fsp.writeFile(path.join(staging, ".codex-plugin", "plugin.json"), `${JSON.stringify(codex, null, 2)}\n`);
  return warnings;
}

/** Codex 는 MCP 선언의 `${VAR}`를 펼치지 않는다 — 이름만 네이티브 필드로 옮기고, 그 밖의 자리표시가 남으면 뺀다. */
export function codexMcpServer(config: ExternalMcpServer): { readonly value: Record<string, unknown> } | { readonly reason: string } {
  const hasPlaceholder = (text: string) => new RegExp(PLACEHOLDER.source).test(text);
  if (config.type === "stdio") {
    if (hasPlaceholder(config.command) || (config.args ?? []).some(hasPlaceholder)) return { reason: "a ${VAR} in its command or arguments" };
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(config.env ?? {})) {
      const only = ONLY_PLACEHOLDER.exec(value);
      if (only && only[1] === key) { envVars.push(key); continue; }
      if (hasPlaceholder(value)) return { reason: `environment ${key} maps another variable` };
      env[key] = value;
    }
    return { value: { command: config.command, ...(config.args?.length ? { args: [...config.args] } : {}), ...(Object.keys(env).length ? { env } : {}), ...(envVars.length ? { env_vars: envVars } : {}) } };
  }
  if (config.type !== "http") return { reason: `no ${config.type} transport` };
  if (config.headersHelper) return { reason: "a headersHelper" };
  if (hasPlaceholder(config.url)) return { reason: "a ${VAR} in its URL" };
  const value: Record<string, unknown> = { url: config.url };
  const headers: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  for (const [header, raw] of Object.entries(config.headers ?? {})) {
    const bearer = header.toLowerCase() === "authorization" ? BEARER_PLACEHOLDER.exec(raw) : null;
    if (bearer) { value.bearer_token_env_var = bearer[1]; continue; }
    const only = ONLY_PLACEHOLDER.exec(raw);
    if (only) { envHeaders[header] = only[1]!; continue; }
    if (hasPlaceholder(raw)) return { reason: `header ${header} mixes text and a variable` };
    headers[header] = raw;
  }
  if (Object.keys(headers).length) value.http_headers = headers;
  if (Object.keys(envHeaders).length) value.env_http_headers = envHeaders;
  return { value };
}

function relocate(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") return value.split(from).join(to);
  if (Array.isArray(value)) return value.map((item) => relocate(item, from, to));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, relocate(item, from, to)]));
  return value;
}

async function rewriteJsonPaths(file: string, from: string, to: string): Promise<void> {
  let parsed: unknown;
  try { parsed = JSON.parse(await fsp.readFile(file, "utf8")); } catch { return; }
  const next = relocate(parsed, from, to);
  if (JSON.stringify(next) === JSON.stringify(parsed)) return;
  await fsp.writeFile(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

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

async function convertWithAgy(plugin: ManagedPluginSource, tempHome: string, agy: { command: string; prefixArgs: readonly string[] } | undefined, inject: PluginHomesOptions["agyConvert"], env: Record<string, string>): Promise<{ readonly dir: string; readonly warnings: readonly string[] }> {
  const installed = path.join(tempHome, ".gemini", "config", "plugins");
  await fsp.mkdir(installed, { recursive: true });
  // agy 는 `plugin.json` 없는 마켓 설치본을 알아보지 못한다("could not detect plugin structure") — 임시 사본에 세워 넘긴다.
  const source = await prepareMarketplacePlugin(plugin, path.join(tempHome, "prepared")) ?? plugin.path;
  const result = inject
    ? await inject(source, tempHome)
    : await runCli(agy!.command, [...agy!.prefixArgs, "plugin", "install", source], withAgyAutoUpdateDisabled({ ...env, HOME: tempHome, USERPROFILE: tempHome }) as NodeJS.ProcessEnv, tempHome);
  if (!result.ok) throw new Error(`agy plugin conversion failed: ${result.output.trim().split(/\r?\n/).slice(-1)[0] ?? ""}`);
  const produced = await fsp.readdir(installed);
  if (produced.length !== 1) throw new Error("the agy converter produced no usable plugin folder");
  // 변환기가 건너뛴 몫(`⚠` 줄, 예: agy 에 없는 훅 이벤트)은 보고에 남긴다.
  const warnings = result.output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith("⚠")).map((line) => line.replace(/^⚠\s*/, "").slice(0, 300));
  return { dir: path.join(installed, produced[0]!), warnings };
}

/**
 * `plugin.json` 없이 `.claude-plugin/marketplace.json`의 루트 항목(같은 이름, `source: "./"` 또는 `"."`)만 둔 설치본을
 * agy 변환기용 임시 사본으로 준비한다. `name` 없는 plugin.json 은 Fleet 이름을 채운다. 원본은 건드리지 않고, `dereference: false`로
 * 복사해 밖으로 나가는 링크는 agy 가 그대로 거부하게 둔다. 둘 다 아니면 null — 원본을 그대로 넘긴다.
 */
async function prepareMarketplacePlugin(plugin: ManagedPluginSource, preparedDir: string): Promise<string | null> {
  const manifest = marketplaceManifest(plugin.path, plugin.name) ?? unnamedManifest(plugin.path, plugin.name);
  if (!manifest) return null;
  await copyTree(plugin.path, preparedDir);
  const metaDir = path.join(preparedDir, ".claude-plugin");
  await fsp.rm(path.join(metaDir, "marketplace.json"), { force: true });
  await fsp.rm(path.join(metaDir, "plugin.json"), { force: true });
  await fsp.writeFile(path.join(metaDir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return preparedDir;
}

/** `name` 없는 `.claude-plugin/plugin.json` — agy 는 거부하므로 Fleet 이름(`pluginNameOf`)을 채운 매니페스트. 해당하지 않으면 null. */
function unnamedManifest(source: string, name: string): Record<string, unknown> | null {
  const metaSource = path.join(source, ".claude-plugin");
  const file = path.join(metaSource, "plugin.json");
  if (!fs.lstatSync(metaSource, { throwIfNoEntry: false })?.isDirectory() || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  const manifest = readJsonStrict(file);
  return manifest && !(typeof manifest.name === "string" && manifest.name) ? { ...manifest, name } : null;
}

/** plugin.json 없는 설치본의 `.claude-plugin/marketplace.json` 루트 항목(같은 이름, `source: "./"`·`"."`)으로 만든 매니페스트. 해당하지 않으면 null. */
function marketplaceManifest(source: string, name: string): Record<string, unknown> | null {
  for (const parts of PLUGIN_MANIFEST_PATHS) if (fs.lstatSync(path.join(source, ...parts), { throwIfNoEntry: false })) return null;
  const metaSource = path.join(source, ".claude-plugin");
  const catalogFile = path.join(metaSource, "marketplace.json");
  if (!fs.lstatSync(metaSource, { throwIfNoEntry: false })?.isDirectory() || !fs.lstatSync(catalogFile, { throwIfNoEntry: false })?.isFile()) return null;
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

/** 새 사본을 옆에서 만든 뒤 자리를 바꾼다. 실패하면 옛 설치본이 그대로 남는다. */
async function installAtomically(stagingRoot: string, dest: string, build: (staging: string) => Promise<void>): Promise<void> {
  await fsp.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  const staging = path.join(stagingRoot, randomUUID());
  const old = path.join(stagingRoot, `${randomUUID()}-old`);
  try {
    await build(staging);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    let moved = false;
    try { await fsp.rename(dest, old); moved = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    try { await fsp.rename(staging, dest); }
    catch (error) { if (moved) await fsp.rename(old, dest).catch(() => undefined); throw error; }
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.rm(old, { recursive: true, force: true });
  }
}

async function copyTree(from: string, to: string): Promise<void> {
  const stat = await fsp.lstat(from);
  if (!stat.isDirectory()) throw new Error("plugin source is not a directory");
  await fsp.cp(from, to, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (item) => !SKIP_NAMES.has(path.basename(item)) });
}

/** 폴더 내용 지문 — 상대 경로·종류·실행 비트·내용·링크 대상. */
async function hashTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true })).filter((entry) => !SKIP_NAMES.has(entry.name)).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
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

/** 같은 머신에서 주인 pid 가 없거나, 주인이 살아 보여도 오래된 잠금. 이전 형식(pid 한 줄)은 같은 머신으로 본다. */
async function lockAbandoned(lockDir: string): Promise<boolean> {
  const stat = await fsp.stat(lockDir).catch(() => null);
  if (!stat) return true;
  const age = Date.now() - stat.mtimeMs;
  const [pidText, host] = readText(path.join(lockDir, "owner")).split(/\r?\n/);
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0) return age > LOCK_OWNERLESS_MS;
  // 같은 머신의 다른 pid 가 없으면 바로 회수한다. 다른 머신·이 프로세스 자신(해제 실패)·살아 있는 pid(재사용됐을 수 있다)는 나이로 판단한다.
  if ((!host || host === os.hostname()) && pid !== process.pid) {
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; }
  }
  return age > LOCK_STALE_MS;
}

/** `CODEX_BIN`이 있으면 그것만 쓴다(`locateCodexExecutable` 기본값). */
function locateCodex(env: NodeJS.ProcessEnv) {
  return locateCodexExecutable({ env });
}

/** `AGY_BIN`이 있으면 그것만 쓴다 — 세션 실행(`agyExecutableOverride`)과 같은 자리. */
function locateAgy(env: NodeJS.ProcessEnv) {
  const override = env.AGY_BIN?.trim() || undefined;
  return locateAgyExecutable({ env, ...(override ? { override } : {}) });
}

/**
 * 그 홈의 `codex app-server`를 잠깐 띄운다. Fleet 관리 플러그인은 `-c`로 이 프로세스에서만 켜 `hooks/list`가 훅을 보이게
 * 한다(스레드를 열지 않으므로 MCP 는 뜨지 않는다 — 0.177.4 실측). 설정은 `config/batchWrite`로만 고친다.
 */
async function openCodexAppServer(home: string, enableIds: readonly string[], codex: ReturnType<typeof locateCodex>, env: Record<string, string>): Promise<CodexConfigPort | null> {
  if (!codex) return null;
  const args = [...codex.prefixArgs, "app-server", ...enableIds.flatMap((id) => ["-c", `plugins.${id}.enabled=true`])];
  const child: ChildProcess = spawn(codex.command, args, withHidden({ env: { ...env, CODEX_HOME: home }, cwd: home, stdio: ["pipe", "pipe", "ignore"] as ("pipe" | "ignore")[] }));
  let nextId = 0;
  let buffer = "";
  let exited: Error | null = null;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const failAll = (error: Error) => { exited = error; for (const waiter of pending.values()) waiter.reject(error); pending.clear(); };
  child.on("error", (error) => failAll(error));
  child.on("exit", (code, signal) => failAll(new Error(`codex app-server exited (${code ?? signal})`)));
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      let message: { id?: number; method?: string; result?: unknown; error?: { message?: string } };
      try { message = JSON.parse(line); } catch { continue; }
      if (message.method !== undefined && message.id !== undefined) {
        child.stdin?.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: "not supported" } })}\n`);
        continue;
      }
      if (typeof message.id !== "number") continue;
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message ?? "codex app-server error"));
      else waiter.resolve(message.result);
    }
  });
  const call = (method: string, params: unknown): Promise<unknown> => new Promise((resolve, reject) => {
    if (exited) { reject(exited); return; }
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`codex ${method} timed out`)); }, CLI_TIMEOUT_MS);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
    child.stdin?.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  const close = async () => {
    child.stdin?.end();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  };
  try {
    await call("initialize", { clientInfo: { name: "fleet-plugin-sync", version: "1" }, capabilities: { experimentalApi: false } });
    child.stdin?.write(`${JSON.stringify({ method: "initialized", params: {} })}\n`);
  } catch (error) {
    await close();
    throw error;
  }
  return {
    async hooks() {
      const result = await call("hooks/list", { cwds: [home] }) as { data?: { hooks?: { key: string; pluginId: string | null; currentHash: string; trustStatus: string }[] }[] };
      return (result.data ?? []).flatMap((entry) => entry.hooks ?? []);
    },
    async read() {
      const result = await call("config/read", {}) as { config?: Record<string, unknown> };
      return isRecord(result.config) ? result.config : {};
    },
    async write(edits) {
      await call("config/batchWrite", { edits: edits.map((edit) => ({ keyPath: edit.keyPath, value: edit.value, mergeStrategy: "replace" })), reloadUserConfig: false });
    },
    close,
  };
}

function runCli(command: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Promise<{ readonly ok: boolean; readonly output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], withHidden({ env, cwd, stdio: ["ignore", "pipe", "pipe"] as ("pipe" | "ignore")[] }));
    let output = "";
    const append = (chunk: Buffer | string) => { if (output.length < 1 << 16) output += chunk.toString(); };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => child.kill("SIGTERM"), CLI_TIMEOUT_MS);
    child.on("error", (error) => { clearTimeout(timer); resolve({ ok: false, output: error.message }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, output }); });
  });
}

/** TOML 키 한 마디 — 점·따옴표가 있으면 큰따옴표로 감싼다. app-server `keyPath`가 그렇게 받는다. */
function tomlKey(segment: string): string {
  return /^[A-Za-z0-9_@-]+$/.test(segment) ? segment : `"${segment.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function hasTomlTable(text: string, header: string): boolean {
  return text.split(/\r?\n/).some((line) => line.trim() === `[${header}]`);
}

/** Fleet 기록 — 이름이 그 공급자에서 쓸 수 없거나 원본이 절대 경로가 아닌 항목은 Fleet 소유로 보지 않는다(지우지도 쓰지도 않는다). */
function readState(file: string, validName: (name: string) => string | null): HomeState {
  const raw = readJsonObject(file);
  if (raw.version !== 1 || !isRecord(raw.plugins)) return { version: 1, plugins: {} };
  const plugins: Record<string, StateEntry> = {};
  for (const [id, entry] of Object.entries(raw.plugins)) {
    if (!isRecord(entry) || typeof entry.name !== "string" || validName(entry.name) !== entry.name) continue;
    if (typeof entry.source !== "string" || !path.isAbsolute(entry.source) || typeof entry.sourceHash !== "string" || typeof entry.installedHash !== "string") continue;
    plugins[id] = { name: entry.name, source: entry.source, sourceHash: entry.sourceHash, installedHash: entry.installedHash, ...(entry.stale === true ? { stale: true as const } : {}) };
  }
  return { version: 1, plugins, ...(typeof raw.configHash === "string" ? { configHash: raw.configHash } : {}) };
}

function keepStale(next: Record<string, StateEntry>, state: HomeState, id: string): void {
  const previous = state.plugins[id];
  if (previous) next[id] = { ...previous, stale: true };
}

/**
 * 홈 아래 경로의 이미 있는 마디가 하나도 링크가 아닌지 — 링크를 따라 홈 밖(또는 다른 홈)을 지우거나 쓰지 않게 한다.
 * 홈 자체는 Fleet 가 정한 경로라 검사하지 않는다.
 */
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

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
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
