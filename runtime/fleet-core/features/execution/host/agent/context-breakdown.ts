import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { RuntimeContextUsage } from "@fleet-console/agent-runtime/canonical";
import type { ContextRowOrigin, ContextRowOriginKind } from "@fleet-console/protocol/features/workspace/shared/context-origin";

import { readUserClaudeHomeProvenance, type ClaudeHomeLocation } from "../../../commodore/host/home-overlay.js";
import { pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";
import type { AgentContextBreakdown } from "../../shared/agent.js";

/**
 * 자동 압축 예약분의 카테고리 이름과, 쓴 것이 아닌 카테고리들.
 *
 * 이름으로 가르는 것이 취약하다는 것은 안다. 다만 vendor는 이 둘을 구조적으로 구분해 주지 않으며(`isDeferred`는 다른 축이다),
 * 매칭이 어긋나면 미터가 늘 100%를 가리켜 곧바로 눈에 띈다 — 조용히 틀리는 실패가 아니다.
 */
export const CONTEXT_RESERVED_NAME = "Autocompact buffer";
export const CONTEXT_UNSPENT: ReadonlySet<string> = new Set([CONTEXT_RESERVED_NAME, "Free space"]);

/** Fleet 호스트가 직접 주입하는 내장 MCP 서버 이름들. */
const KNOWN_FLEET_MCP_SERVERS: ReadonlySet<string> = new Set([
  "fleet-commodore",
  "fleet-commander",
  "fleet-member",
  "fleet-browser",
  "fleet-computer-use",
  "fleet-ai-gateway",
]);

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** 플러그인 MCP 서버 한 건의 메타(비밀·설정값 없음). */
export interface ContextPluginMcpEntry {
  readonly plugin: string;
  readonly server: string;
  /** 세션에 등록된 서버 이름(예: `plugin:<plugin>:<server>`). */
  readonly name: string;
}

/**
 * 세션이 알고 있는 MCP·스킬 출처 근거(서버 전용).
 * 여기에 들어오는 파일시스템 경로는 서버 안에서만 매칭에 쓰고 브라우저 DTO에는 절대 싣지 않는다.
 */
export interface ContextProvenance {
  /** 이 세션에 호스트가 직접 주입한 내장 MCP 서버 이름들. */
  readonly fleetMcpServers?: readonly string[];
  /** 이 세션에 실린 Fleet 플러그인 이름들(`pluginNameOf`). */
  readonly fleetPlugins?: readonly string[];
  /** 이 세션에 실린 Fleet 플러그인 폴더들 — 이름·MCP 선언·스킬 경로 판별에 쓴다. */
  readonly fleetPluginDirs?: readonly string[];
  /** 이 세션에 실린 Fleet 플러그인 MCP 선언들. */
  readonly fleetPluginMcpServers?: readonly ContextPluginMcpEntry[];
  /** 사용자 Claude 홈의 사용자 MCP 서버 이름들(`~/.claude.json`). */
  readonly homeMcpServers?: readonly string[];
  /** 사용자 Claude 홈에서 켜 둔 플러그인 이름들(`~/.claude/plugins`). */
  readonly homePlugins?: readonly string[];
  /** 사용자 Claude 홈 플러그인의 MCP 선언들. */
  readonly homePluginMcpServers?: readonly ContextPluginMcpEntry[];
  /** 사령관 홈 오버레이가 `~/.claude/skills`를 감쌀 때 쓴 합성 플러그인 이름(예: `home-skills`). */
  readonly homeSkillsPlugin?: string;
  /** 사용자 Claude 홈 설정 디렉터리(`~/.claude`). 경로 매칭·사용자 홈 읽기에 쓴다. */
  readonly claudeHomeDir?: string;
  /** 사령관에 등록된 작전 구역(Theater) 폴더들. */
  readonly theaterDirs?: readonly string[];
  /** 세션의 작업 폴더(`cwd`). */
  readonly cwd?: string;
  /** `true`이면 `cwd`가 내부 관리 폴더(예: `commodore/<id>/objectives`)라 프로젝트 이름으로 쓰지 않는다. */
  readonly ignoreCwdAsProject?: boolean;
  /** `true`이면 자식이 사용자 Claude 홈·프로젝트 `.mcp.json`을 직접 읽는 세션(지휘관·구성원)이다. */
  readonly readsUserClaudeHome?: boolean;
}

/**
 * 화면이 쓰는 실제 창. 토큰은 호출자가 이미 그 창의 단위로 넘긴다. 예약분은 실제 창과 실제 압축 지점의 차이다.
 */
export interface ContextFrame {
  readonly max: number;
  readonly compactAt: number;
  readonly unproject: (tokens: number) => number;
}

export type ContextMcpRow = AgentContextBreakdown["mcpTools"][number];
export type ContextSkillRow = AgentContextBreakdown["skills"][number];

const fold = (value: string): string => value.toLowerCase();
const normalizeMcpServerName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function safeRealpath(target: string): string {
  const resolved = path.resolve(target);
  try { return fs.realpathSync.native(resolved); }
  catch {
    const tail: string[] = [];
    let current = resolved;
    for (;;) {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.unshift(path.basename(current));
      current = parent;
      try { return path.join(fs.realpathSync.native(current), ...tail); }
      catch { /* 상위 폴더를 계속 푼다 */ }
    }
  }
}

function isPathInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function formatPluginServerLabel(plugin: string, server: string): string {
  if (!server || fold(plugin) === fold(server)) return plugin;
  return `${plugin} · ${server}`;
}

function formatClaudeAiLabel(server: string): string {
  if (server.startsWith("claude_ai_")) {
    const cleaned = server.slice("claude_ai_".length).replace(/_+/g, " ").trim();
    return cleaned || server;
  }
  if (server.startsWith("claude.ai ")) {
    const cleaned = server.slice("claude.ai ".length).trim();
    return cleaned || server;
  }
  return server;
}

/** `plugin_<X>_<Y>` 형태에서 알려진 플러그인 접두어나 동명 중복(`plugin_pdfm-mcp_pdfm-mcp`)을 정리한다. */
function fallbackPluginServerLabel(server: string, knownPlugins: readonly string[]): { readonly label: string; readonly matchedPlugin?: string } {
  if (!server.startsWith("plugin_")) return { label: server };
  const rest = server.slice("plugin_".length);
  const sorted = [...knownPlugins].sort((left, right) => right.length - left.length);
  for (const plugin of sorted) {
    const prefix = `${normalizeMcpServerName(plugin)}_`;
    if (rest.startsWith(prefix) && rest.length > prefix.length) {
      return { label: formatPluginServerLabel(plugin, rest.slice(prefix.length)), matchedPlugin: plugin };
    }
  }
  // 동명 중복 패턴 (`plugin_pdfm-mcp_pdfm-mcp` → `pdfm-mcp`)
  if (rest.length >= 3 && rest.length % 2 === 1) {
    const mid = (rest.length - 1) / 2;
    if (rest[mid] === "_" && fold(rest.slice(0, mid)) === fold(rest.slice(mid + 1))) {
      return { label: rest.slice(0, mid) };
    }
  }
  return { label: rest || server };
}

function claudeHomeFromDir(configDir: string): ClaudeHomeLocation {
  const legacy = path.join(configDir, ".config.json");
  if (fs.existsSync(legacy)) return { configDir, configFile: legacy };
  const defaultDir = path.join(os.homedir(), ".claude");
  const configFile = path.resolve(configDir) === path.resolve(defaultDir)
    ? path.join(os.homedir(), ".claude.json")
    : path.join(configDir, ".claude.json");
  return { configDir, configFile };
}

/** Git worktree 의 `.git` 파일(`gitdir: <repo>/.git/worktrees/<name>`)에서 원본 저장소 루트를 읽는다. */
function gitMainWorktreeRoot(startDir: string): string | null {
  let current = safeRealpath(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const dotGit = path.join(current, ".git");
    try {
      const stat = fs.lstatSync(dotGit);
      if (stat.isDirectory()) return current;
      if (stat.isFile() && stat.size > 0 && stat.size <= 4096) {
        const text = fs.readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)$/m.exec(text);
        if (!match) return null;
        const gitDir = safeRealpath(path.resolve(current, match[1]!.trim()));
        const worktreesDir = path.dirname(gitDir);
        const commonGitDir = path.dirname(worktreesDir);
        if (path.basename(worktreesDir) === "worktrees" && path.basename(commonGitDir) === ".git") {
          return safeRealpath(path.dirname(commonGitDir));
        }
        return null;
      }
    } catch { /* 상위 폴더를 계속 본다 */ }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

interface ProjectRootEntry {
  readonly root: string;
  readonly label: string;
}

interface ResolvedProvenance {
  readonly fleetMcpSet: ReadonlySet<string>;
  readonly fleetPluginSet: ReadonlySet<string>;
  readonly fleetPlugins: readonly string[];
  readonly fleetPluginDirs: readonly string[];
  readonly fleetPluginMcpMap: ReadonlyMap<string, { readonly plugin: string; readonly server: string }>;
  readonly homeMcpMap: ReadonlyMap<string, string>;
  readonly homePluginSet: ReadonlySet<string>;
  readonly homePlugins: readonly string[];
  readonly homePluginMcpMap: ReadonlyMap<string, { readonly plugin: string; readonly server: string }>;
  readonly projectMcpMap: ReadonlyMap<string, { readonly projectLabel?: string; readonly server: string }>;
  readonly homeSkillsPlugin?: string;
  readonly claudeHomeDir?: string;
  readonly projects: readonly ProjectRootEntry[];
  /** `cwd`가 등록된 작전 구역의 외부 worktree 일 때 `cwd` 경로 → 해당 작전 구역 라벨. */
  readonly projectAliases: readonly ProjectRootEntry[];
  readonly readsUserClaudeHome: boolean;
}

function readProjectMcpKeys(dir: string): readonly string[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, ".mcp.json"), "utf8"));
    const table = isRecord(raw) && isRecord(raw.mcpServers) ? raw.mcpServers : isRecord(raw) ? raw : null;
    if (!table) return [];
    return Object.entries(table)
      .filter(([name, value]) => name.length > 0 && isRecord(value))
      .map(([name]) => name);
  } catch {
    return [];
  }
}

function buildResolvedProvenance(provenance?: ContextProvenance): ResolvedProvenance {
  const fleetMcpSet = new Set<string>(KNOWN_FLEET_MCP_SERVERS);
  for (const name of provenance?.fleetMcpServers ?? []) fleetMcpSet.add(normalizeMcpServerName(name));

  const fleetPlugins: string[] = [];
  const fleetPluginSet = new Set<string>();
  const fleetPluginDirs: string[] = [];
  const fleetPluginMcpMap = new Map<string, { readonly plugin: string; readonly server: string }>();

  const addFleetPlugin = (name: string) => {
    if (!name || fleetPluginSet.has(fold(name))) return;
    fleetPluginSet.add(fold(name));
    fleetPlugins.push(name);
  };
  for (const name of provenance?.fleetPlugins ?? []) addFleetPlugin(name);
  for (const entry of provenance?.fleetPluginMcpServers ?? []) {
    fleetPluginMcpMap.set(normalizeMcpServerName(entry.name), { plugin: entry.plugin, server: entry.server });
  }
  for (const rawDir of provenance?.fleetPluginDirs ?? []) {
    const dir = safeRealpath(rawDir);
    fleetPluginDirs.push(dir);
    const name = pluginNameOf(dir, path.basename(dir));
    addFleetPlugin(name);
    for (const server of pluginMcpServers(dir, name)) {
      const key = normalizeMcpServerName(server.name);
      if (!fleetPluginMcpMap.has(key)) fleetPluginMcpMap.set(key, { plugin: name, server: server.server });
    }
  }

  const readsUserClaudeHome = provenance?.readsUserClaudeHome === true;
  const userHome = readsUserClaudeHome && provenance?.claudeHomeDir
    ? readUserClaudeHomeProvenance(claudeHomeFromDir(provenance.claudeHomeDir))
    : null;

  const homePlugins: string[] = [];
  const homePluginSet = new Set<string>();
  const addHomePlugin = (name: string) => {
    if (!name || homePluginSet.has(fold(name))) return;
    homePluginSet.add(fold(name));
    homePlugins.push(name);
  };
  for (const name of [...(provenance?.homePlugins ?? []), ...(userHome?.homePlugins ?? [])]) addHomePlugin(name);

  const homePluginMcpMap = new Map<string, { readonly plugin: string; readonly server: string }>();
  for (const entry of [...(provenance?.homePluginMcpServers ?? []), ...(userHome?.homePluginMcpServers ?? [])]) {
    const key = normalizeMcpServerName(entry.name);
    if (!homePluginMcpMap.has(key)) homePluginMcpMap.set(key, { plugin: entry.plugin, server: entry.server });
  }

  const homeMcpMap = new Map<string, string>();
  for (const name of [...(provenance?.homeMcpServers ?? []), ...(userHome?.homeMcpServers ?? [])]) {
    const key = normalizeMcpServerName(name);
    if (!homeMcpMap.has(key)) homeMcpMap.set(key, name);
  }

  // 작전 구역(Theater) + cwd 프로젝트 루트 목록 (충돌하는 폴더명만 상위 1단계로 구분, 절대 경로 미노출)
  const rawProjectRoots: string[] = [];
  const seenRoots = new Set<string>();
  for (const dir of provenance?.theaterDirs ?? []) {
    const canon = safeRealpath(dir);
    if (!seenRoots.has(canon)) { seenRoots.add(canon); rawProjectRoots.push(canon); }
  }
  const cwdCanon = provenance?.cwd && !provenance.ignoreCwdAsProject ? safeRealpath(provenance.cwd) : null;
  let cwdMatchedRoot: string | null = null;
  if (cwdCanon) {
    cwdMatchedRoot = rawProjectRoots.find((root) => isPathInside(root, cwdCanon)) ?? null;
    if (!cwdMatchedRoot) {
      const mainRoot = gitMainWorktreeRoot(cwdCanon);
      if (mainRoot) cwdMatchedRoot = rawProjectRoots.find((root) => isPathInside(root, mainRoot)) ?? null;
    }
    if (!cwdMatchedRoot && !seenRoots.has(cwdCanon)) {
      seenRoots.add(cwdCanon);
      rawProjectRoots.push(cwdCanon);
    }
  }

  const baseCounts = new Map<string, number>();
  for (const root of rawProjectRoots) {
    const base = fold(path.basename(root));
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
  }
  const labelForRoot = (root: string): string => {
    const base = path.basename(root);
    if ((baseCounts.get(fold(base)) ?? 0) <= 1) return base;
    const parent = path.basename(path.dirname(root));
    return parent ? `${parent}/${base}` : base;
  };
  const projects: ProjectRootEntry[] = rawProjectRoots.map((root) => ({ root, label: labelForRoot(root) }));
  const projectAliases: ProjectRootEntry[] = [];
  if (cwdCanon && cwdMatchedRoot && !isPathInside(cwdMatchedRoot, cwdCanon)) {
    const matched = projects.find((entry) => entry.root === cwdMatchedRoot);
    if (matched) projectAliases.push({ root: cwdCanon, label: matched.label });
  }

  const projectMcpMap = new Map<string, { readonly projectLabel?: string; readonly server: string }>();
  if (readsUserClaudeHome) {
    // 현재 세션의 활성 프로젝트(`cwd` 및 그 소속 작전 구역)의 `.mcp.json`을 최우선으로 판별한다.
    const activeEntries: ProjectRootEntry[] = [];
    if (cwdCanon) {
      const activeProject = projects.find((entry) => entry.root === (cwdMatchedRoot ?? cwdCanon));
      if (activeProject) {
        activeEntries.push({ root: cwdCanon, label: activeProject.label });
        if (cwdCanon !== activeProject.root) activeEntries.push(activeProject);
      }
    }
    const activeRoots = new Set(activeEntries.map((entry) => entry.root));
    for (const entry of activeEntries) {
      for (const server of readProjectMcpKeys(entry.root)) {
        const key = normalizeMcpServerName(server);
        if (!projectMcpMap.has(key)) projectMcpMap.set(key, { projectLabel: entry.label, server });
      }
    }
    // 활성 프로젝트에 없는 서버는 나머지 작전 구역 중 단 하나에만 선언된 경우 그 작전 구역을 붙이고, 둘 이상에 겹치면 임의의 작전 구역을 붙이지 않는다.
    const otherCandidates = new Map<string, { readonly server: string; readonly labels: Set<string> }>();
    for (const entry of projects) {
      if (activeRoots.has(entry.root)) continue;
      for (const server of readProjectMcpKeys(entry.root)) {
        const key = normalizeMcpServerName(server);
        if (projectMcpMap.has(key)) continue;
        const held = otherCandidates.get(key);
        if (held) held.labels.add(entry.label);
        else otherCandidates.set(key, { server, labels: new Set([entry.label]) });
      }
    }
    for (const [key, candidate] of otherCandidates) {
      const projectLabel = candidate.labels.size === 1 ? [...candidate.labels][0] : undefined;
      projectMcpMap.set(key, { ...(projectLabel ? { projectLabel } : {}), server: candidate.server });
    }
  }

  return {
    fleetMcpSet,
    fleetPluginSet,
    fleetPlugins,
    fleetPluginDirs,
    fleetPluginMcpMap,
    homeMcpMap,
    homePluginSet,
    homePlugins,
    homePluginMcpMap,
    projectMcpMap,
    ...(provenance?.homeSkillsPlugin ? { homeSkillsPlugin: provenance.homeSkillsPlugin } : {}),
    ...(provenance?.claudeHomeDir ? { claudeHomeDir: safeRealpath(provenance.claudeHomeDir) } : {}),
    projects,
    projectAliases,
    readsUserClaudeHome,
  };
}

function resolveProjectLabelForPath(filePath: string, resolved: ResolvedProvenance): string | undefined {
  const canon = safeRealpath(filePath);
  const candidates = [...resolved.projects, ...resolved.projectAliases].sort((left, right) => right.root.length - left.root.length);
  for (const entry of candidates) {
    if (isPathInside(entry.root, canon)) return entry.label;
  }
  const mainRoot = gitMainWorktreeRoot(path.dirname(canon));
  if (mainRoot) {
    for (const entry of resolved.projects) {
      if (isPathInside(entry.root, mainRoot)) return entry.label;
    }
  }
  return undefined;
}

function resolveProjectLabelForSkill(
  skill: NonNullable<RuntimeContextUsage["skills"]>[number],
  resolved: ResolvedProvenance,
): string | undefined {
  if (skill.path) {
    const byPath = resolveProjectLabelForPath(skill.path, resolved);
    if (byPath) return byPath;
  }
  // 구버전 CLI 등으로 `path`가 비어 있을 때: 작전 구역의 `.claude/skills/<name>/SKILL.md` 또는 `.claude/commands/<name>.md` 존재 여부로 판별한다.
  if (SAFE_SEGMENT.test(skill.name) && (resolved.projects.length > 0 || resolved.projectAliases.length > 0)) {
    const matchedLabels = new Set<string>();
    for (const entry of [...resolved.projectAliases, ...resolved.projects]) {
      const skillFile = path.join(entry.root, ".claude", "skills", skill.name, "SKILL.md");
      const cmdFile = path.join(entry.root, ".claude", "commands", `${skill.name}.md`);
      if (fs.existsSync(skillFile) || fs.existsSync(cmdFile)) matchedLabels.add(entry.label);
    }
    if (matchedLabels.size === 1) return [...matchedLabels][0];
  }
  if (resolved.projects.length === 1) return resolved.projects[0]!.label;
  return undefined;
}

function classifyMcpTool(
  tool: NonNullable<RuntimeContextUsage["mcpTools"]>[number],
  tokens: number,
  resolved: ResolvedProvenance,
): ContextMcpRow {
  const server = tool.server ?? "";
  const base = { name: tool.name, tokens, ...(server ? { server } : {}) };
  if (!server) return base;
  const norm = normalizeMcpServerName(server);

  if (resolved.fleetMcpSet.has(norm)) {
    return { ...base, origin: "fleet", groupLabel: server };
  }
  const fleetPluginMcp = resolved.fleetPluginMcpMap.get(norm);
  if (fleetPluginMcp) {
    return { ...base, origin: "fleet_plugin", originKind: "plugin", groupLabel: formatPluginServerLabel(fleetPluginMcp.plugin, fleetPluginMcp.server) };
  }
  const homePluginMcp = resolved.homePluginMcpMap.get(norm);
  if (homePluginMcp) {
    return { ...base, origin: "home", originKind: "plugin", groupLabel: formatPluginServerLabel(homePluginMcp.plugin, homePluginMcp.server) };
  }
  if (server.startsWith("claude_ai_") || server.startsWith("claude.ai ")) {
    return { ...base, origin: "home", originKind: "account", groupLabel: formatClaudeAiLabel(server) };
  }
  const projectMcp = resolved.projectMcpMap.get(norm);
  if (projectMcp) {
    return { ...base, origin: "project", groupLabel: projectMcp.projectLabel ? `${projectMcp.projectLabel} · ${projectMcp.server}` : projectMcp.server };
  }
  const homeMcp = resolved.homeMcpMap.get(norm);
  if (homeMcp) {
    return { ...base, origin: "home", originKind: "user", groupLabel: homeMcp };
  }
  if (server.startsWith("plugin_")) {
    const fleetFallback = fallbackPluginServerLabel(server, resolved.fleetPlugins);
    if (fleetFallback.matchedPlugin) {
      return { ...base, origin: "fleet_plugin", originKind: "plugin", groupLabel: fleetFallback.label };
    }
    const homeFallback = fallbackPluginServerLabel(server, resolved.homePlugins);
    return { ...base, origin: "home", originKind: "plugin", groupLabel: homeFallback.label };
  }
  return base;
}

function classifySkill(
  skill: NonNullable<RuntimeContextUsage["skills"]>[number],
  tokens: number,
  resolved: ResolvedProvenance,
): ContextSkillRow {
  const withOrigin = (
    origin: ContextRowOrigin,
    extra: { readonly originKind?: ContextRowOriginKind; readonly groupLabel?: string; readonly plugin?: string } = {},
  ): ContextSkillRow => ({
    name: skill.name,
    tokens,
    ...(skill.source ? { source: skill.source } : {}),
    ...(extra.plugin ? { plugin: extra.plugin } : {}),
    origin,
    ...(extra.originKind ? { originKind: extra.originKind } : {}),
    ...(extra.groupLabel ? { groupLabel: extra.groupLabel } : {}),
  });

  if (skill.source === "syncedSkills") {
    return withOrigin("home", { originKind: "account" });
  }
  if (resolved.homeSkillsPlugin && skill.plugin && fold(skill.plugin) === fold(resolved.homeSkillsPlugin)) {
    // 합성 `home-skills` 플러그인 이름은 내부 구현이므로 브라우저 DTO에 싣지 않는다.
    return withOrigin("home", { originKind: "user" });
  }
  if (skill.plugin || skill.source === "plugin") {
    const pluginName = skill.plugin;
    const canonPath = skill.path ? safeRealpath(skill.path) : null;
    if (canonPath && resolved.fleetPluginDirs.some((dir) => isPathInside(dir, canonPath))) {
      return withOrigin("fleet_plugin", { originKind: "plugin", ...(pluginName ? { plugin: pluginName, groupLabel: pluginName } : {}) });
    }
    if (canonPath && resolved.claudeHomeDir && isPathInside(resolved.claudeHomeDir, canonPath)) {
      return withOrigin("home", { originKind: "plugin", ...(pluginName ? { plugin: pluginName, groupLabel: pluginName } : {}) });
    }
    if (pluginName && resolved.fleetPluginSet.has(fold(pluginName))) {
      return withOrigin("fleet_plugin", { originKind: "plugin", plugin: pluginName, groupLabel: pluginName });
    }
    if (pluginName && resolved.homePluginSet.has(fold(pluginName))) {
      return withOrigin("home", { originKind: "plugin", plugin: pluginName, groupLabel: pluginName });
    }
    const fallbackOrigin: ContextRowOrigin = resolved.readsUserClaudeHome ? "home" : "fleet_plugin";
    return withOrigin(fallbackOrigin, { originKind: "plugin", ...(pluginName ? { plugin: pluginName, groupLabel: pluginName } : {}) });
  }
  if (skill.source === "userSettings") {
    return withOrigin("home", { originKind: "user" });
  }
  if (skill.source === "projectSettings" || skill.source === "localSettings") {
    const projectLabel = resolveProjectLabelForSkill(skill, resolved);
    return withOrigin("project", {
      ...(skill.source === "localSettings" ? { originKind: "local" } : {}),
      ...(projectLabel ? { groupLabel: projectLabel } : {}),
    });
  }
  if (skill.source === "policySettings") {
    return withOrigin("managed");
  }
  if (skill.source === "built-in" || skill.source === "bundled") {
    return withOrigin("builtin");
  }
  return {
    name: skill.name,
    tokens,
    ...(skill.source ? { source: skill.source } : {}),
    ...(skill.plugin ? { plugin: skill.plugin } : {}),
  };
}

/**
 * 자식의 문맥 내역을 화면 좌표의 내역으로 옮긴다. 총량은 vendor의 `total`이 아니라 카테고리 합이다 — 내역과 총량이
 * 같은 셈을 써야 한 화면에서 모순이 드러나지 않는다(채팅의 문맥 표시와 같은 규율).
 */
export function contextBreakdownOf(
  usage: RuntimeContextUsage,
  frame?: ContextFrame,
  provenance?: ContextProvenance,
): AgentContextBreakdown {
  const real = (tokens: number) => frame ? frame.unproject(tokens) : tokens;
  const categories = usage.breakdown ?? [];
  const spent = categories.filter((category) => !category.deferred && category.tokens > 0 && !CONTEXT_UNSPENT.has(category.label));
  const usageCompactAt = usage.compactAtTokens ?? null;
  const reserved = frame
    ? (usageCompactAt !== null && frame.max > frame.compactAt ? frame.max - frame.compactAt : 0)
    : categories.find((category) => category.label === CONTEXT_RESERVED_NAME)?.tokens ?? 0;
  const compactAt = usageCompactAt === null ? null : frame ? frame.compactAt : usageCompactAt;
  const slices = spent.map((category) => ({ name: category.label, tokens: real(category.tokens) }));
  const resolved = buildResolvedProvenance(provenance);
  return {
    total: slices.reduce((sum, slice) => sum + slice.tokens, 0),
    max: frame ? frame.max : usage.windowTokens ?? 0,
    ...(reserved > 0 ? { reserved } : {}),
    ...(compactAt === null ? {} : { compactAt }),
    slices,
    memoryFiles: (usage.memoryFiles ?? []).map((file) => ({ name: file.path, tokens: real(file.tokens) })),
    mcpTools: (usage.mcpTools ?? []).map((tool) => classifyMcpTool(tool, real(tool.tokens), resolved)),
    skills: (usage.skills ?? []).map((skill) => classifySkill(skill, real(skill.tokens), resolved)),
  };
}

/** MCP 도구와 스킬 목록을 한 번의 출처 해석으로 같이 분류한다. */
export function contextDetailRowsOf(
  usage: RuntimeContextUsage,
  real: (tokens: number) => number = (tokens) => tokens,
  provenance?: ContextProvenance,
): { readonly mcpTools: AgentContextBreakdown["mcpTools"]; readonly skills: AgentContextBreakdown["skills"] } {
  const resolved = buildResolvedProvenance(provenance);
  return {
    mcpTools: (usage.mcpTools ?? []).map((tool) => classifyMcpTool(tool, real(tool.tokens), resolved)),
    skills: (usage.skills ?? []).map((skill) => classifySkill(skill, real(skill.tokens), resolved)),
  };
}

/** MCP 도구 목록의 행. 채팅 원장과 상주 세션이 같은 출처 분류를 쓴다. */
export function mcpToolRowsOf(
  usage: RuntimeContextUsage,
  real: (tokens: number) => number = (tokens) => tokens,
  provenance?: ContextProvenance,
): AgentContextBreakdown["mcpTools"] {
  const resolved = buildResolvedProvenance(provenance);
  return (usage.mcpTools ?? []).map((tool) => classifyMcpTool(tool, real(tool.tokens), resolved));
}

/** 스킬 목록의 행. 채팅 원장과 상주 세션이 같은 출처 분류를 쓴다. */
export function skillRowsOf(
  usage: RuntimeContextUsage,
  real: (tokens: number) => number = (tokens) => tokens,
  provenance?: ContextProvenance,
): AgentContextBreakdown["skills"] {
  const resolved = buildResolvedProvenance(provenance);
  return (usage.skills ?? []).map((skill) => classifySkill(skill, real(skill.tokens), resolved));
}
