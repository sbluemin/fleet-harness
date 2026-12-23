import fs from "node:fs";
import path from "node:path";

import { compactThresholdTokens, type CompactCeiling } from "@fleet-console/models";
import type { RuntimeContextUsage } from "@fleet-console/agent-runtime/canonical";
import type { SessionInjectionManifest } from "@fleet-console/protocol/features/execution/shared/session-injection";
import type { ContextRowOrigin, ContextRowOriginKind } from "@fleet-console/protocol/features/workspace/shared/context-origin";

import { pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";
import type { AgentContextBreakdown } from "../../shared/agent.js";

/**
 * 자동 압축 예약분의 카테고리 이름과, 쓴 것이 아닌 카테고리들.
 *
 * 이름으로 가르는 것이 취약하다는 것은 안다. 다만 vendor는 이 둘을 구조적으로 구분해 주지 않으며(`isDeferred`는 다른 축이다),
 * 매칭이 어긋나면 미터가 늘 100%를 가리켜 곧바로 눈에 띈다 — 조용히 틀리는 실패가 아니다.
 */
const CONTEXT_RESERVED_NAME = "Autocompact buffer";
const CONTEXT_UNSPENT: ReadonlySet<string> = new Set([CONTEXT_RESERVED_NAME, "Free space"]);

/** Fleet 호스트가 직접 주입하는 내장 MCP 서버 이름들. */
const KNOWN_FLEET_MCP_SERVERS: ReadonlySet<string> = new Set([
  "fleet-commodore",
  "fleet-commander",
  "fleet-swarm-commander",
  "fleet-member",
  "fleet-browser",
  "fleet-chrome",
  "fleet-computer-use",
  "fleet-record",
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
  /** 이 세션에 주입된 비밀값 없는 공통 스킬·MCP 목록(경로·토큰 없음). */
  readonly injected?: SessionInjectionManifest;
  /** 사령관에 등록된 작전 구역(Theater) 폴더들. */
  readonly theaterDirs?: readonly string[];
  /** 세션의 작업 폴더(`cwd`). */
  readonly cwd?: string;
  /** `true`이면 `cwd`가 내부 관리 폴더(예: `commodore/<id>/objectives`)라 프로젝트 이름으로 쓰지 않는다. */
  readonly ignoreCwdAsProject?: boolean;
}

/**
 * 화면이 쓰는 실제 창. 토큰은 호출자가 이미 그 창의 단위로 넘긴다. 예약분은 실제 창과 실제 압축 지점의 차이다.
 */
export interface ContextFrame {
  readonly max: number;
  readonly compactAt: number;
}

export function contextFrame(max: number, ceiling: CompactCeiling | null, limit?: number): ContextFrame {
  const threshold = compactThresholdTokens(max, ceiling);
  return { max, compactAt: limit === undefined ? threshold : Math.min(limit, threshold) };
}

export type ContextMcpRow = AgentContextBreakdown["mcpTools"][number];
export type ContextSkillRow = AgentContextBreakdown["skills"][number];

const fold = (value: string): string => value.toLowerCase();
const normalizeMcpServerName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");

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
  readonly hasInjectedManifest: boolean;
  readonly fleetMcpSet: ReadonlySet<string>;
  readonly fleetPluginSet: ReadonlySet<string>;
  readonly fleetPlugins: readonly string[];
  readonly fleetPluginDirs: readonly string[];
  readonly fleetPluginMcpMap: ReadonlyMap<string, { readonly plugin: string; readonly server: string }>;
  readonly fleetSkillMap: ReadonlyMap<string, string>;
  readonly projects: readonly ProjectRootEntry[];
  /** `cwd`가 등록된 작전 구역의 외부 worktree 일 때 `cwd` 경로 → 해당 작전 구역 라벨. */
  readonly projectAliases: readonly ProjectRootEntry[];
}

function buildResolvedProvenance(provenance?: ContextProvenance): ResolvedProvenance {
  const fleetMcpSet = new Set<string>(KNOWN_FLEET_MCP_SERVERS);
  for (const name of provenance?.fleetMcpServers ?? []) fleetMcpSet.add(normalizeMcpServerName(name));

  const fleetPlugins: string[] = [];
  const fleetPluginSet = new Set<string>();
  const fleetPluginDirs: string[] = [];
  const fleetPluginMcpMap = new Map<string, { readonly plugin: string; readonly server: string }>();
  const fleetSkillMap = new Map<string, string>();

  const addFleetPlugin = (name: string) => {
    if (!name || fleetPluginSet.has(fold(name))) return;
    fleetPluginSet.add(fold(name));
    fleetPlugins.push(name);
  };
  if (provenance?.injected) {
    // 세션 목록이 있으면 기존 선언으로 빠진 항목을 다시 추가하지 않는다.
    for (const name of provenance.injected.plugins) addFleetPlugin(name);
    for (const entry of provenance.injected.skills) {
      addFleetPlugin(entry.plugin);
      if (entry.name && !fleetSkillMap.has(fold(entry.name))) fleetSkillMap.set(fold(entry.name), entry.plugin);
    }
    for (const entry of provenance.injected.mcpServers) {
      addFleetPlugin(entry.plugin);
      for (const alias of [entry.sessionName, entry.canonicalName]) {
        const key = normalizeMcpServerName(alias);
        if (!fleetPluginMcpMap.has(key)) fleetPluginMcpMap.set(key, { plugin: entry.plugin, server: entry.server });
      }
    }
    for (const rawDir of provenance.fleetPluginDirs ?? []) {
      const dir = safeRealpath(rawDir);
      const name = pluginNameOf(dir);
      if (fleetPluginSet.has(fold(name))) fleetPluginDirs.push(dir);
    }
  } else {
    for (const name of provenance?.fleetPlugins ?? []) addFleetPlugin(name);
    for (const entry of provenance?.fleetPluginMcpServers ?? []) {
      fleetPluginMcpMap.set(normalizeMcpServerName(entry.name), { plugin: entry.plugin, server: entry.server });
    }
    for (const rawDir of provenance?.fleetPluginDirs ?? []) {
      const dir = safeRealpath(rawDir);
      fleetPluginDirs.push(dir);
      const name = pluginNameOf(dir);
      addFleetPlugin(name);
      for (const server of pluginMcpServers(dir, name)) {
        const key = normalizeMcpServerName(server.name);
        if (!fleetPluginMcpMap.has(key)) fleetPluginMcpMap.set(key, { plugin: name, server: server.server });
      }
    }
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

  return {
    hasInjectedManifest: provenance?.injected !== undefined,
    fleetMcpSet,
    fleetPluginSet,
    fleetPlugins,
    fleetPluginDirs,
    fleetPluginMcpMap,
    fleetSkillMap,
    projects,
    projectAliases,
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
  resolved: ResolvedProvenance,
): ContextMcpRow {
  const { tokens } = tool;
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
  if (server.startsWith("claude_ai_") || server.startsWith("claude.ai ")) {
    return { ...base, origin: "home", originKind: "account", groupLabel: formatClaudeAiLabel(server) };
  }
  if (!resolved.hasInjectedManifest && server.startsWith("plugin_")) {
    const fleetFallback = fallbackPluginServerLabel(server, resolved.fleetPlugins);
    if (fleetFallback.matchedPlugin) {
      return { ...base, origin: "fleet_plugin", originKind: "plugin", groupLabel: fleetFallback.label };
    }
  }
  return base;
}

function classifySkill(
  skill: NonNullable<RuntimeContextUsage["skills"]>[number],
  resolved: ResolvedProvenance,
): ContextSkillRow {
  const { tokens } = skill;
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
  if (skill.plugin || skill.source === "plugin") {
    const pluginName = skill.plugin;
    const canonPath = skill.path ? safeRealpath(skill.path) : null;
    if (canonPath && resolved.fleetPluginDirs.some((dir) => isPathInside(dir, canonPath))) {
      return withOrigin("fleet_plugin", { originKind: "plugin", ...(pluginName ? { plugin: pluginName, groupLabel: pluginName } : {}) });
    }
    if (pluginName && resolved.fleetPluginSet.has(fold(pluginName))) {
      return withOrigin("fleet_plugin", { originKind: "plugin", plugin: pluginName, groupLabel: pluginName });
    }
  }
  if (!skill.source || skill.source === "plugin") {
    const injectedPlugin = resolved.fleetSkillMap.get(fold(skill.name));
    if (injectedPlugin && (!skill.plugin || fold(skill.plugin) === fold(injectedPlugin))) {
      return withOrigin("fleet_plugin", { originKind: "plugin", plugin: injectedPlugin, groupLabel: injectedPlugin });
    }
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

/** Claude 게이트웨이만 자식이 광고한 창 대신 호스트의 실제 창을 쓴다. */
export function contextWindowOf(usage: RuntimeContextUsage, frame?: ContextFrame): number | undefined {
  return frame && usage.windowSource === "host" ? frame.max : usage.windowTokens ?? frame?.max;
}

/**
 * Claude 게이트웨이에서 실제로 읽은 토큰(24,948)과 CLI가 센 로컬 배분(129,670)이 달랐다.
 * 실측 내역은 화면에 보이는 사용분의 합을 총량으로 삼는다. 추정 내역은 보고된 점유를 바꾸지 않는다.
 */
export function contextBreakdownOf(
  usage: RuntimeContextUsage,
  frame?: ContextFrame,
  provenance?: ContextProvenance,
): AgentContextBreakdown | null {
  const max = contextWindowOf(usage, frame);
  if (max === undefined || !Number.isFinite(max) || max <= 0) return null;
  const categories = usage.breakdown ?? [];
  const breakdownSource = usage.breakdownSource ?? "measured";
  const slices = categories
    .filter((category) => !category.deferred && category.tokens > 0 && !CONTEXT_UNSPENT.has(category.label))
    .map(({ label, tokens }) => ({ name: label, tokens }));
  const useSlices = slices.length > 0 && (breakdownSource === "measured" || usage.usedTokens === undefined);
  const total = useSlices ? slices.reduce((sum, slice) => sum + slice.tokens, 0) : usage.usedTokens;
  if (total === undefined || !Number.isFinite(total) || total < 0) return null;

  // Claude의 예약분은 자식 좌표에서 가져오지 않고 실제 창과 정책 지점의 차이로 바꾼다.
  const compactAt = usage.compactAtTokens == null ? null
    : frame && usage.windowSource === "host" ? frame.compactAt : usage.compactAtTokens;
  const reserved = frame
    ? (compactAt === null ? 0 : max - compactAt)
    : categories.find((category) => category.label === CONTEXT_RESERVED_NAME)?.tokens ?? 0;
  const hasBreakdown = categories.length || usage.memoryFiles?.length || usage.mcpTools?.length || usage.skills?.length;
  const resolved = buildResolvedProvenance(provenance);
  return {
    total,
    totalSource: useSlices ? breakdownSource : usage.totalSource ?? "measured",
    ...(hasBreakdown || usage.breakdownSource ? { breakdownSource } : {}),
    max,
    ...(reserved > 0 ? { reserved } : {}),
    ...(compactAt === null ? {} : { compactAt }),
    slices,
    memoryFiles: (usage.memoryFiles ?? []).map((file) => ({ name: file.path, tokens: file.tokens })),
    mcpTools: (usage.mcpTools ?? []).map((tool) => classifyMcpTool(tool, resolved)),
    skills: (usage.skills ?? []).map((skill) => classifySkill(skill, resolved)),
  };
}
