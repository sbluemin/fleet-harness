import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";
import { RuntimeError, type RuntimeInstructions, type RuntimeModelSelection, type RuntimeOpenRequest, type RuntimePort, type RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { createAntigravityRuntime, locateAgyExecutable, type AgyExecutable, type AgyProcessSpawner, type AntigravityRuntimeOptions } from "@fleet-console/agent-runtime/antigravity";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import {
  createClaudeSdk, createClaudeRuntimePort, createEmbeddedMcpServer, defineTool,
  type ClaudeExternalMcpServer, type ClaudeLocalPlugin, type ClaudeMcpServer, type ClaudeSdkOptions,
  type ClaudeSdk, type ClaudeServedMcpServer, type ClaudeProcessSpawner, type ClaudeRuntimeExecution,
} from "@fleet-console/agent-runtime/claude";
import { resolveNativeClaudeModelAlias, SDK_CLAUDE_SKILL_OVERRIDES, type ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
import {
  CLAUDE_AUTO_COMPACT_RESERVE, CLAUDE_COMPAT_CONTEXT_WINDOW, CLAUDE_DEFAULT_CONTEXT_WINDOW, claudeAutoCompactTarget, claudeAutoCompactWindowTokens,
  catalogModelRuntime, claudeModelAutoCompactWindows, findCatalogModel, CATALOG_MODELS, hasClaudeOneMillionMarker,
  runtimeNativeModel,
  type CompactCeiling, type ModelSpeedChoice,
} from "@fleet-console/models";

import { FLEET_BROWSER_MCP_SERVER } from "../../../browser/host/mcp.js";
import { FLEET_COMPUTER_USE_MCP_SERVER } from "../../../computer-use/host/mcp.js";
import type { InjectedSkillEntry, SessionInjectionManifest } from "@fleet-console/protocol/features/execution/shared/session-injection";
export type { SessionInjectionManifest };
import type { AgentToolGroup } from "../../shared/agent.js";
import type { ConsoleMcpTool } from "../../shared/tools.js";
import { buildAntigravityRuntimeInputs, type ClaudeSessionInputs } from "../runtime-inputs/antigravity.js";
import type { RuntimeHomes } from "../../../models/host/runtime-homes.js";
import { delegate, unavailableTransport } from "./runtime-session.js";
import { withEstimatedContextSession } from "./context-estimate.js";
import { openCodex } from "./codex-runtime.js";
import { chatChildEnv, stripConsoleInternalEnv, withCallerSessionId } from "./launch-env.js";

export const AGENT_RESERVED_TOOL_GROUPS: readonly string[] = ["fleet-console-use", FLEET_COMPUTER_USE_MCP_SERVER, FLEET_BROWSER_MCP_SERVER, "fleet-record"];

/** 모델의 공급자로 실행기를 고른다. 모든 호출자는 같은 홈 선택기와 프로세스 소유권을 공유한다. */
export interface StdioHost {
  readonly spawnProcess: AgyProcessSpawner;
  /** 프로세스 안 도구 묶음을 HTTP MCP로 내줄 공유 transport. */
  readonly transport?: McpHttpTransport;
  /** 실행 파일 대체값(`AGY_BIN`과 같은 자리). 없으면 PATH와 설치 위치에서 찾는다. */
  readonly agyExecutableOverride?: () => string | undefined;
}

interface PluginHomes {
  codexSessionPlugins(home: string, paths: readonly string[]): Promise<{
    skills?: readonly InjectedSkillEntry[];
    config: { plugins: Readonly<Record<string, { enabled: boolean }>> }; missing: readonly string[];
  }>;
  agySessionPlugins(home: string, paths: readonly string[], options: { signal: AbortSignal }): Promise<{
    skills?: readonly InjectedSkillEntry[];
    additionalRoots: readonly string[]; missing: readonly string[];
    externalMcpServers?: RuntimeSessionInputs["externalMcpServers"];
    dispose(): Promise<void>;
  }>;
}

export interface RuntimeHosts {
  readonly pluginHomes?: () => PluginHomes | undefined;
  readonly stdio?: StdioHost;
  readonly homes?: Pick<RuntimeHomes, "resolve" | "revision">;
  readonly modelSpeed?: (model: string) => ModelSpeedChoice | undefined;
  readonly recordAnthropicCost?: (costUsd: number) => void;
}

export function consoleRuntimeHosts(ctx: Parameters<typeof stdioRuntimeHost>[0] & Omit<RuntimeHosts, "stdio">): RuntimeHosts {
  return { stdio: stdioRuntimeHost(ctx), ...(ctx.homes ? { homes: ctx.homes } : {}),
    ...(ctx.pluginHomes ? { pluginHomes: ctx.pluginHomes } : {}),
    ...(ctx.recordAnthropicCost ? { recordAnthropicCost: ctx.recordAnthropicCost } : {}),
    ...(ctx.modelSpeed ? { modelSpeed: ctx.modelSpeed } : {}) };
}

/** Codex와 agy는 같은 소유 프로세스 실행기와 MCP 전송 계층을 쓴다. 홈은 계정 선택기가 따로 정한다. */
export function stdioRuntimeHost(ctx: {
  readonly dataDir: string;
  readonly spawnAgentProcess: AgyProcessSpawner;
  readonly host: { readonly mcpTransport?: unknown };
}): StdioHost {
  return {
    spawnProcess: ctx.spawnAgentProcess,
    ...(ctx.host.mcpTransport ? { transport: ctx.host.mcpTransport as McpHttpTransport } : {}),
    agyExecutableOverride: () => process.env.AGY_BIN?.trim() || undefined,
  };
}

/** 런타임이 이 세션의 Fleet MCP 도구 정의를 어떤 스키마 계열과 취소 경계로 받는가 — 발급 측(served 토큰)이 읽는다. */
export interface RuntimeInputsTarget {
  readonly inputSchema?: "antigravity";
  /** agy 세션에 한해 개별 tools/call 단절·타임아웃·세션 종료를 호출별 AbortSignal로 전파한다. */
  readonly abortOnCallDisconnect?: boolean;
}

/** 이 모델을 돌리는 런타임 — 모델의 카탈로그 공급자가 정한다. */
export function runtimeOfModel(model: string): "claude" | "antigravity" | "codex" {
  return catalogModelRuntime(model);
}

export function locateAgy(host: StdioHost): AgyExecutable | undefined {
  const override = host.agyExecutableOverride?.();
  return locateAgyExecutable({ env: process.env, ...(override ? { override } : {}) });
}

export function runtimeProvider(model: string): "claude" | "anthropic" | "antigravity" | "codex" {
  const entry = findCatalogModel(model);
  if (entry) return entry.provider;
  if (resolveNativeClaudeModelAlias(model) || /^claude-(?:fable|opus|sonnet|haiku)-[\d.-]+(?:\[1m\])?$/u.test(model)) return "claude";
  throw new RuntimeError("invalid-request", "Unknown model");
}

/**
 * 카탈로그가 창을 정하는 모델(구독 Claude 밖)이면 그 실제 창(모르면 `null`), 구독 Claude 모델이면 `undefined`.
 *
 * 창은 카탈로그 조회다. 자식은 1M 좌표로 광고된 채 토큰을 실제 점유로 말하므로, 여기서 다시 스케일하지 않는다.
 */
export function catalogModelWindow(model: string): number | null | undefined {
  let provider: ReturnType<typeof runtimeProvider>;
  try { provider = runtimeProvider(model); }
  catch { return undefined; }
  // 구독 Claude 모델은 자식이 제 창을 직접 말한다.
  if (provider === "claude") return undefined;
  const window = findCatalogModel(model)?.contextWindow;
  return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : null;
}

export function runtimeRevision(runtimes: RuntimeHosts | undefined, model: string): number {
  return runtimes?.homes?.revision(runtimeProvider(model)) ?? 0;
}

function homesFor(runtimes: RuntimeHosts | undefined): NonNullable<RuntimeHosts["homes"]> {
  if (!runtimes?.homes) throw new RuntimeError("authentication-required", "No account home");
  return runtimes.homes;
}

function nativeClaude(model: string): string {
  const entry = findCatalogModel(model);
  if (entry?.provider === "anthropic") {
    if (!entry.upstreamId) throw new RuntimeError("unsupported", "Claude CLI model version unavailable");
    return entry.upstreamId;
  }
  if (runtimeProvider(model) !== "claude") throw new RuntimeError("unsupported", "Not a Claude model");
  return resolveNativeClaudeModelAlias(entry?.claudeAlias ?? model) ?? model;
}

async function claudeAccount(runtimes: RuntimeHosts | undefined, model: string) {
  const provider = runtimeProvider(model);
  if (provider !== "claude" && provider !== "anthropic") throw new RuntimeError("unsupported");
  const { home: configDir, apiKey } = await homesFor(runtimes).resolve(provider);
  const models = new Set([nativeClaude(model)]);
  for (const entry of CATALOG_MODELS) {
    if (entry.provider === provider && (entry.claudeAlias || entry.upstreamId)) models.add(nativeClaude(entry.id));
  }
  if (provider === "anthropic") {
    if (!apiKey) throw new RuntimeError("authentication-required");
    return { models: [...models], home: { kind: "api-key" as const, configDir, apiKey } };
  }
  return { models: [...models], home: { kind: "subscription" as const, configDir } };
}

/**
 * agy 세션을 연다. 모델·강도는 카탈로그가 말하는 agy 값으로 옮기고(`runtimeNativeModel`), 정책 결과는 agy 입력(MCP·추가 폴더)으로
 * 옮긴다(`buildAntigravityRuntimeInputs`). 지침은 덧붙이기로만 싣는다 — 사람이 정한 방식이고 agy가 받는 유일한 방식이다.
 */
async function openAntigravity(host: StdioHost & { readonly geminiDir: string }, executable: AgyExecutable, request: {
  readonly model: string;
  readonly effort?: string;
  readonly cwd: string;
  readonly title?: string;
  readonly instructions?: { readonly mode: "append" | "replace"; readonly text: string };
  readonly inputs: ClaudeSessionInputs;
  readonly plugins?: readonly ClaudeLocalPlugin[];
  readonly pluginHomes?: RuntimeHosts["pluginHomes"];
  readonly label: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 런타임 중립 호출자 신원. agy acp 자식 환경에만 싣고, 플러그인 변환·`${VAR}` 치환에는 넘기지 않는다. */
  readonly callerSessionId?: string;
  readonly mainAgent?: string;
  readonly autoCompact?: AntigravityRuntimeOptions["autoCompact"];
  readonly onInjectionManifest?: (manifest: SessionInjectionManifest) => void;
  readonly signal?: AbortSignal;
}): Promise<RuntimeSession> {
  const native = runtimeNativeModel(request.model, request.effort);
  if (!native) throw new RuntimeError("invalid-request", "Not an Antigravity model");
  await mkdir(host.geminiDir, { recursive: true, mode: 0o700 });
  const port = createAntigravityRuntime({ executable, spawnProcess: host.spawnProcess, geminiDir: host.geminiDir,
    ...(request.autoCompact ? { autoCompact: request.autoCompact } : {}),
    env: withCallerSessionId(request.env, request.callerSessionId), ...(request.mainAgent ? { mainAgent: request.mainAgent } : {}) });
  const lifetime = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal;
  const paths = request.plugins?.map((plugin) => plugin.path) ?? [];
  const selected = paths.length ? await agySessionPlugins(request.pluginHomes, host.geminiDir, paths, signal) : undefined;
  let built: Awaited<ReturnType<typeof buildAntigravityRuntimeInputs>> | undefined;
  const dispose = async () => {
    lifetime.abort();
    try { await built?.dispose(); } finally { await selected?.dispose(); }
  };
  let inner: RuntimeSession;
  try {
    built = await buildAntigravityRuntimeInputs({
      ...request.inputs,
      additionalDirectories: [...request.inputs.additionalDirectories ?? [], ...selected?.additionalRoots ?? []],
      externalMcpServers: { ...selected?.externalMcpServers, ...request.inputs.externalMcpServers },
    }, {
      transport: host.transport ?? unavailableTransport(), label: request.label, cwd: request.cwd, signal,
      env: withCallerSessionId(request.env, undefined),
    });
    inner = await port.open({
      model: native.model,
      ...(native.effort === undefined ? {} : { effort: native.effort }),
      cwd: request.cwd,
      ...(built.additionalRoots.length > 0 ? { additionalRoots: built.additionalRoots } : {}),
      ...(request.title ? { title: request.title } : {}),
      // 대체를 받지 않는 런타임에는 같은 본문을 덧붙인다.
      ...(request.instructions ? { instructions: {
        mode: request.instructions.mode === "replace" && port.capabilities["replace-instructions"] === true ? "replace" as const : "append" as const,
        text: request.instructions.text,
      } } : {}),
      ...(built.mcp.length > 0 ? { mcp: built.mcp } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch (error) {
    await dispose();
    throw error;
  }
  // agy는 도구 설명·스키마와 스킬 본문을 나중에 읽는다. 실제 내준 서버와 카탈로그 이름만 센다.
  const groups = new Map(request.inputs.embeddedToolGroups?.map((group) => [group.name, group.tools]));
  const served = new Set(request.inputs.servedMcpServers?.map((server) => server.name));
  const fleetMcp = built.mcp.flatMap(({ name: server }) => {
    if (served.has(server)) return [{ server, name: server, text: `# ${server}` }];
    return (groups.get(server) ?? []).map(({ name }) => ({ server, name, text: name }));
  });
  const skills = selected?.skills ?? [];
  const mcpServers = built.mcp.flatMap(({ name }) => {
    if (!selected?.externalMcpServers?.[name] || served.has(name) || groups.has(name) || request.inputs.externalMcpServers?.[name]) return [];
    const match = /^plugin:([^:]+):(.+)$/.exec(name);
    return match ? [{ plugin: match[1]!, server: match[2]!, canonicalName: name, sessionName: name, delivery: "passthrough" as const }] : [];
  });
  const injected: SessionInjectionManifest = {
    runtime: "antigravity", skills, mcpServers, plugins: [...new Set([...skills, ...mcpServers].map((entry) => entry.plugin))],
  };
  request.onInjectionManifest?.(injected);
  const estimated = withEstimatedContextSession(inner, {
    ...(request.instructions?.text ? { systemPrompt: request.instructions.text } : {}),
    mcpTools: fleetMcp, injected,
  });
  let fleetEffort = request.effort;
  return delegate(estimated, {
    async configure(selection: RuntimeModelSelection) {
      if (runtimeOfModel(selection.model) !== "antigravity") throw new RuntimeError("unsupported", "The model runs on another runtime");
      if (!estimated.configure) throw new RuntimeError("unsupported", "This session cannot change its model");
      // agy는 모델을 바꿔도 이전 강도를 이어 받는다 — 바꾸지 않은 강도도 새 모델의 값으로 다시 싣는다.
      const effort = selection.effort === undefined ? fleetEffort : selection.effort ?? undefined;
      const next = runtimeNativeModel(selection.model, effort);
      if (!next) throw new RuntimeError("invalid-request", "Not an Antigravity model");
      await estimated.configure({ model: next.model, ...(next.effort === undefined ? {} : { effort: next.effort }) });
      fleetEffort = effort;
    },
    async close() {
      try { await estimated.close(); }
      finally { await dispose(); }
    },
  });
}

/** Claude 세션은 Claude 모델로만 좌표를 바꾼다 — 다른 런타임의 모델이면 세션을 새로 열어야 한다. */
function claudeOnly(inner: RuntimeSession, model: string, hosts?: RuntimeHosts): RuntimeSession {
  const record = runtimeProvider(model) === "anthropic" ? hosts?.recordAnthropicCost : undefined;
  return delegate(inner, {
    ...(record ? { events: (async function* () {
      for await (const event of inner.events) {
        if (event.kind === "turn-ended" && event.result.usage?.costUsd !== undefined) record(event.result.usage.costUsd);
        yield event;
      }
    })() } : {}),
    async configure(selection) {
      if (runtimeProvider(selection.model) !== runtimeProvider(model)) throw new RuntimeError("unsupported", "The model runs on another runtime");
      if (!inner.configure) throw new RuntimeError("unsupported", "This session cannot change its model");
      await inner.configure({ ...selection, model: nativeClaude(selection.model) });
    },
  });
}

/** Fleet MCP 도구 이름의 표시 관례 — `mcp__<서버>__<도구>`. 모든 런타임의 도구가 같은 이름으로 원장에 선다. */
export { runtimeToolDisplayName as runtimeToolName } from "./chat-events.js";

/**
 * 세션이 런타임에 넘기는 정책 결과. 런타임과 무관하게 같은 묶음이다 — Claude 포트는 그대로 받고, 다른 런타임은 이 자리에서
 * 제 입력으로 옮긴다.
 */
export interface RuntimeSessionInputs {
  /** 호스트가 이미 서빙하는 HTTP MCP(Fleet 도구). */
  readonly servedMcpServers?: readonly ClaudeServedMcpServer[];
  /** 호스트 프로세스 안에서 도는 도구 묶음. `execute`는 호출자의 가드를 이미 지난다. */
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  /** 호스트가 이미 세운 내장 서버(브라우저·컴퓨터 사용)와 그 도구 이름. */
  readonly embeddedServers?: readonly {
    readonly name: string; readonly server: ClaudeMcpServer; readonly toolNames: readonly string[];
    /** 같은 도구의 정의 목록 — 프로세스 안 서버를 받지 못하는 런타임에 HTTP로 내준다. */
    readonly tools?: readonly ConsoleMcpTool[];
    readonly instructions?: string;
  }[];
  /** 호출자가 지목한 외부 MCP 서버. 값의 `${VAR}`는 `env`로 펼친다. */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeExternalMcpServer>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly plugins?: readonly ClaudeLocalPlugin[];
  readonly additionalDirectories?: readonly string[];
}

// ── 에이전트·상주 세션 ─────────────────────────────────────────────────────────

export interface AgentRuntimeDeps {
  readonly createSdk?: typeof createClaudeSdk;
  readonly spawnProcess?: ClaudeProcessSpawner;
  readonly resolveExecutablePath?: () => Promise<string>;
  readonly compactCeiling?: () => CompactCeiling | null | undefined;
  readonly runtimes?: RuntimeHosts;
  readonly modelSpeed?: ModelSpeedChoice;
}

export interface AgentRuntimeRequest {
  readonly onInjectionManifest?: (manifest: SessionInjectionManifest) => void;
  /** 열기가 끝날 때까지만 유효하다. 열린 세션의 턴 취소와 닫기는 호출자가 맡는다. */
  readonly signal?: AbortSignal;
  readonly model: string;
  readonly effort?: string;
  readonly sessionName?: string;
  /** Console 내부 상주 세션(사령관)의 런타임 중립 호출자 신원. 비상주 에이전트는 생략한다. */
  readonly callerSessionId?: string;
  readonly instructions: RuntimeInstructions;
  readonly cwd: string;
  /** Console 내부 상주 대화. 장수 자식을 쓴다. */
  readonly resident: boolean;
  /** 비상주 단기 격리 세션 — 내장 도구와 MCP 상속을 런타임 프로필까지 닫는다. */
  readonly isolateTools?: true;
  readonly judge?: true;
  readonly settlement: "result" | "result-required";
  readonly timeoutMs?: number;
  readonly compactAt?: number;
  readonly autoMemoryEnabled?: boolean;
  /** 이 세션이 실을 내장 도구 이름. */
  readonly builtins: readonly string[];
  readonly inputs: RuntimeSessionInputs;
}

/**
 * agy 세션에 실을 홈 설치본. 고르지 못한 플러그인은 경고만 남기고 빼며 세션은 연다 — #3369 전 agy 경로가 변환에 실패한
 * 플러그인을 건너뛰던 것과 같다. 홈 기능이 없거나 고르기가 실패하면 플러그인 없이 연다.
 */
async function agySessionPlugins(pluginHomes: RuntimeHosts["pluginHomes"], home: string, paths: readonly string[], signal: AbortSignal) {
  let selected: Awaited<ReturnType<PluginHomes["agySessionPlugins"]>> | undefined;
  try { selected = await pluginHomes?.()?.agySessionPlugins(home, paths, { signal }); }
  catch (error) { warnSkippedPlugins("antigravity", paths, error instanceof Error ? error.message : String(error)); return undefined; }
  if (!selected) warnSkippedPlugins("antigravity", paths, "plugin homes unavailable");
  else if (selected.missing.length) warnSkippedPlugins("antigravity", selected.missing, "not synced to this home");
  return selected;
}

/** Codex 세션의 `config.plugins`. 고르지 못한 플러그인은 경고만 남기고 빼며 세션은 연다 — 홈의 관리분은 언제나 꺼져 있으므로 주입이 없으면 아무것도 켜지지 않는다. */
async function codexPlugins(runtimes: RuntimeHosts, home: string, inputs: RuntimeSessionInputs) {
  const paths = inputs.plugins?.map((plugin) => plugin.path) ?? [];
  if (!runtimes.pluginHomes && !paths.length) return {};
  let selected: Awaited<ReturnType<PluginHomes["codexSessionPlugins"]>> | undefined;
  try { selected = await runtimes.pluginHomes?.()?.codexSessionPlugins(home, paths); }
  catch (error) { warnSkippedPlugins("codex", paths, error instanceof Error ? error.message : String(error)); return {}; }
  if (!selected) { warnSkippedPlugins("codex", paths, "plugin homes unavailable"); return {}; }
  if (selected.missing.length) warnSkippedPlugins("codex", selected.missing, "not synced to this home");
  return { ...selected.config, ...(selected.skills ? { skills: selected.skills } : {}) };
}

function warnSkippedPlugins(runtime: "antigravity" | "codex", paths: readonly string[], reason: string): void {
  for (const source of paths) console.warn(`[agent-runtime] ${runtime} plugin skipped (${reason}): ${source}`);
}

/** 에이전트 호스트의 세션 하나를 연다. 돌려받은 세션을 닫는 것은 호출자의 몫이다. */
export async function openAgentRuntime(deps: AgentRuntimeDeps, request: AgentRuntimeRequest): Promise<RuntimeSession> {
  if (runtimeOfModel(request.model) === "codex") {
    const host = deps.runtimes?.stdio;
    if (!host) throw new Error("agent_cli_unavailable");
    const { home } = await homesFor(deps.runtimes).resolve("codex");
    const modelSpeed = deps.modelSpeed ?? deps.runtimes?.modelSpeed?.(request.model);
    return openCodex(host, home, request, { ...await codexPlugins(deps.runtimes!, home, request.inputs), compactCeiling: deps.compactCeiling?.() ?? null,
      ...(modelSpeed ? { modelSpeed } : {}) });
  }
  if (runtimeOfModel(request.model) === "antigravity") {
    const agy = deps.runtimes?.stdio;
    const executable = agy ? locateAgy(agy) : undefined;
    if (!agy || !executable) throw new Error("agent_cli_unavailable");
    const { inputs } = request;
    const env = { ...stripConsoleInternalEnv(process.env) };
    delete env.FLEET_CONSOLE_SESSION_ID;
    const { home } = await homesFor(deps.runtimes).resolve("antigravity");
    const host = { ...agy, geminiDir: home };
    const profile = request.resident
      ? await prepareAgyToolProfile(request.builtins, { prefix: "fleet-resident-", description: "Fleet resident agent tool profile.", inheritMcp: true })
      : request.isolateTools
        ? await prepareAgyToolProfile(request.builtins, { prefix: "fleet-isolated-", description: "Fleet isolated agent tool profile.", inheritMcp: false })
        : undefined;
    try {
      const session = await openAntigravity(host, executable, {
        // 상주 세션만 실측 창의 절반과 요청한 상한 중 이른 지점에서 요약을 요청한다.
        ...(request.resident ? { autoCompact: {
          fallbackWindow: findCatalogModel(request.model)?.contextWindow,
          threshold: (size) => Math.min(Math.ceil(size / 2), request.compactAt ?? Infinity),
        } } : {}),
        ...(profile ? { mainAgent: profile.name } : {}),
        pluginHomes: deps.runtimes?.pluginHomes,
        ...(request.onInjectionManifest ? { onInjectionManifest: request.onInjectionManifest } : {}),
        ...(inputs.plugins ? { plugins: inputs.plugins } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        model: request.model,
        ...(request.effort ? { effort: request.effort } : {}),
        cwd: request.cwd,
        ...(request.sessionName === undefined ? {} : { title: request.sessionName }),
        instructions: request.instructions,
        inputs: {
          embeddedToolGroups: [
            ...(inputs.embeddedToolGroups ?? []),
            ...(inputs.embeddedServers ?? []).flatMap((server) => server.tools?.length ? [{ name: server.name, tools: server.tools, ...(server.instructions ? { instructions: server.instructions } : {}) }] : []),
          ],
          ...(inputs.externalMcpServers ? { externalMcpServers: inputs.externalMcpServers } : {}),
          ...(inputs.env ? { env: inputs.env } : {}),
          additionalDirectories: [...(inputs.additionalDirectories ?? []), ...(profile ? [profile.root] : [])],
        },
        label: `agent:${randomUUID()}`,
        env,
        ...(request.callerSessionId ? { callerSessionId: request.callerSessionId } : {}),
      });
      if (!profile) return session;
      return delegate(session, { async close() {
        try { await session.close(); }
        finally { await profile.remove(); }
      } });
    } catch (error) {
      await profile?.remove();
      throw error;
    }
  }
  const port = claudeAgentPort(deps, request);
  return claudeOnly(await port.open({
    ...(request.signal ? { signal: request.signal } : {}),
    model: nativeClaude(request.model),
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(request.inputs.additionalDirectories ? { additionalRoots: [...request.inputs.additionalDirectories] } : {}),
    ...(request.sessionName === undefined ? {} : { title: request.sessionName }),
    instructions: request.instructions,
  } satisfies RuntimeOpenRequest), request.model, deps.runtimes);
}

/**
 * Claude의 `dontAsk` 허용 목록 — 내장 도구, 지목한 외부 서버의 도구 전부, 실은 도구 묶음과 내장 서버의 도구.
 */
function agentAllowedTools(request: Pick<AgentRuntimeRequest, "builtins" | "inputs">): readonly string[] {
  const { inputs } = request;
  // 외부 서버는 이름 접두로 도구 전부를 허용한다 — 도구 목록은 서버가 정한다.
  // 도구 이름의 서버 몫은 자식이 정규화한 이름이다(`plugin:a:b` → `plugin_a_b`).
  return [
    ...request.builtins,
    ...Object.keys(inputs.externalMcpServers ?? {}).map((name) => `mcp__${mcpToolPrefix(name)}`),
    ...(inputs.embeddedToolGroups ?? []).flatMap((group) => group.tools.map((tool) => `mcp__${group.name}__${tool.name}`)),
    ...(inputs.embeddedServers ?? []).flatMap((server) => server.toolNames.map((name) => `mcp__${server.name}__${name}`)),
  ];
}

/** agy 세션의 내장 도구·MCP 상속을 임시 프로필로 제한한다. 사용자 설정 폴더에는 쓰지 않는다. */
async function prepareAgyToolProfile(
  builtins: readonly string[],
  options: { readonly prefix: string; readonly description: string; readonly inheritMcp: boolean },
): Promise<{ name: string; root: string; remove(): Promise<void> }> {
  const equivalents: Readonly<Record<string, string>> = {
    Bash: "run_command", Read: "read_file", Glob: "find_by_name", Grep: "grep_search",
    WebSearch: "search_web", WebFetch: "read_url_content",
  };
  const tools = [...new Set(builtins.flatMap((builtin) => Object.hasOwn(equivalents, builtin) ? [equivalents[builtin]!] : []))];
  const name = `${options.prefix}${randomUUID()}`;
  // agy는 session/new의 추가 폴더에서도 .agents/agents/<name>.md를 찾는다. 강제 종료돼도 사용자 설정에는 남지 않는다.
  const root = await mkdtemp(path.join(tmpdir(), "fleet-agy-profile-"));
  const remove = () => rm(root, { recursive: true, force: true });
  try {
    const dir = path.join(root, ".agents", "agents");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const contents = ["---", `name: ${name}`, `description: ${options.description}`, "mainAgent: true",
      "subagent: false", `inheritMcp: ${options.inheritMcp ? "true" : "false"}`, `tools: ${JSON.stringify(tools)}`, "---", ""].join("\n");
    await writeFile(path.join(dir, `${name}.md`), contents, { flag: "wx", mode: 0o600 });
    return { name, root, remove };
  } catch (error) { await remove(); throw error; }
}

function claudeAgentPort(deps: AgentRuntimeDeps, request: AgentRuntimeRequest): RuntimePort {
  const { inputs } = request;
  const servers: Record<string, ClaudeMcpServer> = {};
  for (const group of inputs.embeddedToolGroups ?? []) {
    const tools = group.tools.map((tool) => {
      const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
      if (!(schema instanceof z.ZodObject)) throw new Error("agent_tool_schema_must_be_object");
      return defineTool(tool.name, tool.description, schema.shape, async (args, extra) => {
        const parsed = schema.safeParse(args);
        if (!parsed.success) return { content: [{ type: "text", text: "Invalid tool arguments" }], isError: true };
        const result = await tool.execute(parsed.data, { cwd: request.cwd, toolCallId: (extra as { toolUseId?: string } | undefined)?.toolUseId });
        if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) throw new Error("agent_tool_result_invalid");
        return result as { content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean };
      });
    });
    servers[group.name] = createEmbeddedMcpServer({ name: group.name, tools, ...(group.alwaysLoad ? { alwaysLoad: true } : {}) });
  }
  for (const embedded of inputs.embeddedServers ?? []) servers[embedded.name] = embedded.server;
  const execution: ClaudeRuntimeExecution = request.resident
    ? { kind: "resident-loop", settlement: request.settlement }
    : request.judge ? { kind: "session" }
    : { kind: "loop", settlement: request.settlement,
        ...(request.timeoutMs === undefined ? {} : { watchdogMs: request.timeoutMs }) };
  return createClaudeRuntimePort({
    execution,
    ...(deps.createSdk ? { createSdk: deps.createSdk } : {}),
    sdkOptions: async (): Promise<ClaudeSdkOptions> => {
      const baseEnv = { ...stripConsoleInternalEnv(process.env), ...inputs.env };
      delete baseEnv.FLEET_CONSOLE_SESSION_ID;
      const env = withCallerSessionId(baseEnv, request.callerSessionId);
      const executablePath = await deps.resolveExecutablePath?.();
      if (request.resident && (typeof executablePath !== "string" || !executablePath.trim())) throw new Error("agent_cli_unavailable");
      const modelAutoCompactWindows = sessionModelAutoCompactWindows(request.model, request.compactAt, deps.compactCeiling?.() ?? null);
      return {
        ...await claudeAccount(deps.runtimes, request.model), env,
        ...(deps.spawnProcess === undefined ? {} : { spawnProcess: deps.spawnProcess }),
        ...(request.resident ? { disableBundledSkills: true as const, skillOverrides: SDK_CLAUDE_SKILL_OVERRIDES } : {}),
        ...(request.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: request.autoMemoryEnabled }),
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      };
    },
    session: {
      tools: [...request.builtins],
      allowedTools: [...agentAllowedTools(request)],
      mcpServers: servers,
      ...(inputs.externalMcpServers ? { externalMcpServers: { ...inputs.externalMcpServers } } : {}),
      ...(inputs.plugins?.length ? { plugins: inputs.plugins.map((plugin) => ({ ...plugin })) } : {}),
      permissionMode: "dontAsk",
      includePartialMessages: true,
    },
  });
}

/** Claude Code 가 MCP 도구 이름에 쓰는 서버 몫 — 영숫자·`_`·`-` 밖의 글자는 `_`가 된다. */
export function mcpToolPrefix(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * 카탈로그 전 모델의 자동 압축 창. 세션이 `compactAt`을 주면 그 모델만 정책 지점과 그 중 이른 쪽으로 덮는다.
 * 덮는 것은 그 모델의 모든 이름이다 — 이름마다 값이 다르면 먼저 나온 키가 이긴다.
 * `compactAt`이 없어도 정책(없으면 Auto)으로 넣는다 — env 기본 1M에 기대지 않는다.
 */
function sessionModelAutoCompactWindows(model: string, compactAt: number | undefined, ceiling: CompactCeiling | null): Readonly<Record<string, number>> {
  const windows: Record<string, number> = { ...claudeModelAutoCompactWindows(CATALOG_MODELS, ceiling) };
  if (compactAt === undefined) return windows;
  const id = nativeClaude(model);
  const target = claudeAutoCompactTarget(id, CATALOG_MODELS);
  const catalogWindow = target.model?.contextWindow ?? findCatalogModel(model)?.contextWindow;
  const override = typeof catalogWindow === "number"
    ? claudeAutoCompactWindowTokens(catalogWindow, ceiling, compactAt)
    : Math.min(1_000_000, Math.max(100_000, compactAt + CLAUDE_AUTO_COMPACT_RESERVE));
  if (override === undefined) return windows;
  for (const key of target.keys) windows[key] = override;
  return windows;
}

// ── 채팅(지휘관·구성원) ─────────────────────────────────────────────────────────

/**
 * 테스트가 실 SDK 스폰 없이 레지스트리를 돌리기 위한 주입점. 옵션은 실제 팩토리의 계약을 그대로
 * 쓴다 — 좁혀 두면 홈 정책처럼 뒤에 붙는 옵션이 주입점을 통과하지 못한다.
 */
export type CreateChatSdk = (options: ClaudeSdkOptions) => Promise<ClaudeSdk>;

/** The chat SDK factory. With Console's owned-process port, every chat CLI starts in a process group the Console owns. */
export function createChatSdkFactory(spawnProcess?: ClaudeProcessSpawner): CreateChatSdk {
  return (options) => createClaudeSdk({ ...options, ...(spawnProcess ? { spawnProcess } : {}) });
}

/**
 * 카탈로그 창이 없는 모델이 실제로 담을 수 있는 문맥 — Claude Code의 두 좌표 중 하나다. 좌표를 정하는 것은 모델 id의 `[1m]`
 * 마커이고, 그 마커를 붙이는 규칙이 곧 카탈로그 창이 1M에 닿는지 여부다.
 */
export function fallbackContextWindow(model: string): number {
  return hasClaudeOneMillionMarker(model) || resolveNativeClaudeModelAlias(model) !== undefined
    ? CLAUDE_COMPAT_CONTEXT_WINDOW
    : CLAUDE_DEFAULT_CONTEXT_WINDOW;
}

export interface ChatRuntimeRequest {
  readonly onInjectionManifest?: (manifest: SessionInjectionManifest) => void;
  /** 이 채팅 세션(지휘관·구성원·단독)의 안정 Objective id. 런타임 중립 호출자 신원으로 자식 환경에 싣는다. */
  readonly objectiveId: string;
  readonly model: string;
  readonly effort?: string;
  /** 이 세션의 실제 문맥 창(카탈로그). 없으면 모델 id가 말하는 좌표다. */
  readonly contextWindow?: number;
  readonly cwd: string;
  readonly sessionName?: string;
  /** 이 세션의 정책 핸들 — 좌표·플러그인 트리·스킬 억제·설정 층·시스템 프롬프트 정책이 한 자리에 실린다. */
  readonly policy: ClaudeSessionHandle;
  /** 정책 결과. 실행기를 확인한 뒤에 묻는다 — 발급물(세션 토큰)이 설 수 없는 세션 몫으로 남지 않게. */
  readonly inputs: (target: RuntimeInputsTarget) => Promise<RuntimeSessionInputs>;
  /** 이 세션의 served 토큰 라벨. 프로세스 안 도구 묶음을 HTTP로 내줄 때 같은 라벨을 쓴다. */
  readonly label: string;
  /** 호스트가 더 빼는 도구(정책 핸들의 목록에 더한다). */
  readonly disallowedTools?: readonly string[];
  /** 세션이 접히면 여는 중인 자식도 접는다. */
  readonly signal: AbortSignal;
}

export interface ChatRuntimeHost {
  readonly createSdk: CreateChatSdk;
  readonly compactCeiling?: CompactCeiling | null;
  readonly modelSpeed?: ModelSpeedChoice;
  readonly resolveExecutablePath?: () => Promise<string>;
  readonly runtimes?: RuntimeHosts;
  /** 세션을 열기 전에 이 실행기가 선다는 것을 확인할 수 없을 때. 저널에 남길 코드를 받는다. */
  readonly onUnavailable: (code: "chat_cli_unavailable") => void;
}

/** 채팅은 항상 새 CLI 대화로 연다. 과거 화면 기록은 실행기와 독립적이다. */
export async function openChatRuntime(host: ChatRuntimeHost, request: ChatRuntimeRequest): Promise<RuntimeSession> {
  if (runtimeOfModel(request.model) === "antigravity") return await openAntigravityChat(host, request);
  if (runtimeOfModel(request.model) === "codex") {
    const runtime = host.runtimes?.stdio;
    if (!runtime) throw new Error("chat_cli_unavailable");
    const { home } = await homesFor(host.runtimes).resolve("codex");
    const modelSpeed = host.modelSpeed ?? host.runtimes?.modelSpeed?.(request.model);
    const inputs = await request.inputs({ abortOnCallDisconnect: true });
    return openCodex(runtime, home, { ...request, inputs: async () => inputs }, {
      ...await codexPlugins(host.runtimes!, home, inputs), compactCeiling: host.compactCeiling ?? null,
      ...(modelSpeed ? { modelSpeed } : {}) });
  }
  const executablePath = await host.resolveExecutablePath?.().catch((error: unknown) => {
    host.onUnavailable("chat_cli_unavailable");
    throw error;
  });
  const { systemPrompt, permissionMode, disallowedTools: policyDenied } = request.policy.sdk?.request ?? {};
  const disallowedTools = request.disallowedTools?.length ? [...new Set([...(policyDenied ?? []), ...request.disallowedTools])] : policyDenied;
  const modelAutoCompactWindows = claudeModelAutoCompactWindows(CATALOG_MODELS, host.compactCeiling ?? null);
  const inputs = await request.inputs({});
  const port = createClaudeRuntimePort({
    execution: { kind: "session" },
    createSdk: host.createSdk,
    sdkOptions: {
      ...(executablePath === undefined ? {} : { executablePath }),
      ...request.policy.sdk?.options,
      ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      ...await claudeAccount(host.runtimes, request.model),
      env: withCallerSessionId({
        ...chatChildEnv(process.env),
        ...(inputs.additionalDirectories === undefined ? {} : { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" }),
        ...inputs.env,
      }, request.objectiveId),
    },
    session: {
      ...(permissionMode ? { permissionMode } : {}),
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(disallowedTools?.length ? { disallowedTools: [...disallowedTools] } : {}),
      ...(inputs.plugins?.length ? { plugins: inputs.plugins.map((plugin) => ({ ...plugin })) } : {}),
      ...(inputs.servedMcpServers?.length ? { servedMcpServers: [...inputs.servedMcpServers] } : {}),
      // 스트리밍 감각의 근거 — 글자 단위 text_delta를 받으려면 부분 메시지가 필요하다.
      includePartialMessages: true,
    },
    contextWindow: (model) => fallbackContextWindow(model),
  });
  return claudeOnly(await port.open({
    model: nativeClaude(request.model),
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(inputs.additionalDirectories === undefined ? {} : { additionalRoots: [...inputs.additionalDirectories] }),
    ...(request.sessionName ? { title: request.sessionName } : {}),
  }), request.model, host.runtimes);
}

async function openAntigravityChat(host: ChatRuntimeHost, request: ChatRuntimeRequest): Promise<RuntimeSession> {
  const agy = host.runtimes?.stdio;
  const executable = agy ? locateAgy(agy) : undefined;
  if (!agy || !executable) {
    host.onUnavailable("chat_cli_unavailable");
    throw new Error("chat_cli_unavailable");
  }
  const inputs = await request.inputs({ inputSchema: "antigravity", abortOnCallDisconnect: true });
  const prompt = request.policy.sdk?.request?.systemPrompt;
  const { home } = await homesFor(host.runtimes).resolve("antigravity");
  return await openAntigravity({ ...agy, geminiDir: home }, executable, {
    pluginHomes: host.runtimes?.pluginHomes,
    ...(request.onInjectionManifest ? { onInjectionManifest: request.onInjectionManifest } : {}),
    ...(inputs.plugins ? { plugins: inputs.plugins } : {}),
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(request.sessionName ? { title: request.sessionName } : {}),
    ...(prompt && prompt.mode !== "preset" && prompt.text ? { instructions: { mode: "append", text: prompt.text } } : {}),
    inputs: {
      ...(inputs.servedMcpServers?.length ? { servedMcpServers: inputs.servedMcpServers } : {}),
      ...(inputs.env ? { env: inputs.env } : {}),
      ...(inputs.additionalDirectories ? { additionalDirectories: inputs.additionalDirectories } : {}),
    },
    label: request.label,
    env: chatChildEnv(process.env),
    callerSessionId: request.objectiveId,
    signal: request.signal,
  });
}
