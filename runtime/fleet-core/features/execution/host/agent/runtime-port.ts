import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";
import { RuntimeError, type RuntimeEvent, type RuntimeHistoryEntry, type RuntimeModelSelection, type RuntimeOpenRequest, type RuntimePort, type RuntimeSession, type RuntimeSessionId, type RuntimeSessionOrigin } from "@fleet-console/agent-runtime/canonical";
import { createAntigravityRuntime, locateAgyExecutable, type AgyExecutable, type AgyProcessSpawner } from "@fleet-console/agent-runtime/antigravity";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import {
  createClaudeGatewaySdk, createClaudeRuntimePort, createEmbeddedMcpServer, defineTool,
  type ClaudeGatewayExternalMcpServer, type ClaudeGatewayLocalPlugin, type ClaudeGatewayMcpServer, type ClaudeGatewaySdkOptions,
  type ClaudeGatewaySdk, type ClaudeGatewayServedMcpServer, type ClaudeProcessSpawner, type ClaudeRuntimeExecution,
} from "@fleet-console/agent-runtime/claude";
import { resolveNativeClaudeModelAlias, SDK_CLAUDE_SKILL_OVERRIDES, type ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
import {
  CLAUDE_AUTO_COMPACT_RESERVE, CLAUDE_COMPAT_CONTEXT_WINDOW, CLAUDE_DEFAULT_CONTEXT_WINDOW, claudeAutoCompactTarget, claudeAutoCompactWindowTokens,
  catalogModelRuntime, claudeGatewayModelPolicy, claudeModelAutoCompactWindows, findGatewayModel, GATEWAY_MODELS, hasClaudeOneMillionMarker,
  modelSpeedLaunchEnv, runtimeNativeModel, type CompactCeiling, type ModelSpeedChoice,
} from "@fleet-console/ai-gateway";

import { FLEET_BROWSER_MCP_SERVER } from "../../../browser/host/mcp.js";
import { FLEET_COMPUTER_USE_MCP_SERVER } from "../../../computer-use/host/mcp.js";
import type { AgentToolGroup } from "../../shared/agent.js";
import type { ConsoleMcpTool } from "../../shared/tools.js";
import { buildAntigravityRuntimeInputs, type ClaudeSessionInputs } from "../runtime-inputs/antigravity.js";
import { userClaudeHome } from "../runtime-inputs/claude-user-layer.js";
import { chatChildEnv, defaultClaudeConversationAccount, defaultClaudeConversationEnv, stripConsoleInternalEnv, usesNativeClaudeModel, withCallerSessionId, type ClaudeConversationAccount } from "./launch-env.js";

export const AGENT_RESERVED_TOOL_GROUPS: readonly string[] = ["fleet-console-use", FLEET_COMPUTER_USE_MCP_SERVER, FLEET_BROWSER_MCP_SERVER];

/**
 * 포트를 고르는 자리. 호출부(채팅·에이전트·상주 세션)는 여기에 **같은 정책 결과**를 넘기고 Canonical 세션만 돌려받는다.
 *
 * 무엇을 어느 런타임이 돌리는지, 그 런타임에 정책 결과를 어떤 모양으로 실을지는 여기서만 정한다. 호출부에는 런타임 이름이
 * 나오지 않는다. 런타임은 모델의 카탈로그 공급자가 정한다(`catalogModelRuntime`) — Antigravity 모델이면 설치된 agy(`agy acp`),
 * 그 밖은 Claude Agent SDK다. 각 런타임 고유의 구성(Claude: SDK 옵션·홈·실행 파일·내장 MCP·권한 모드, agy: 실행 파일·
 * `--gemini-dir`·HTTP로 내준 도구·플러그인 변환)도 여기서만 조립한다.
 */

/**
 * 설치된 agy를 띄우는 호스트 몫. Claude 실행과 같은 owned spawner로 띄우고, 비상주 격리 세션의 디스크 쓰기는 Console 데이터
 * 폴더의 고정 자리(`--gemini-dir`) 하나에 둔다. 사령관·채팅 세션은 사용자 실제 agy 홈(`~/.gemini`)을 직접 쓴다.
 * HOME은 바꾸지 않는다 — 로그인한 계정은 사용자 HOME의 키체인에 있다.
 */
export interface AntigravityHost {
  readonly spawnProcess: AgyProcessSpawner;
  readonly geminiDir: string;
  /** 프로세스 안 도구 묶음을 HTTP MCP로 내줄 공유 transport. */
  readonly transport?: McpHttpTransport;
  /** 실행 파일 대체값(`AGY_BIN`과 같은 자리). 없으면 PATH와 설치 위치에서 찾는다. */
  readonly executableOverride?: () => string | undefined;
}

/**
 * 런타임별 호스트 몫을 한 묶음으로 — Claude 밖의 런타임이 Console에서 띄울 때 필요한 것(실행기·자리·transport). 호출부는 이 묶음을
 * 그대로 포트 고르는 자리에 넘기고, 런타임이 늘어도 이 묶음과 그 자리만 바뀐다.
 */
export interface RuntimeHosts {
  readonly antigravity?: AntigravityHost;
}

/** 실행 기능 맥락에서 런타임 호스트 묶음을 세운다. */
export function consoleRuntimeHosts(ctx: Parameters<typeof antigravityRuntimeHost>[0]): RuntimeHosts {
  return { antigravity: antigravityRuntimeHost(ctx) };
}

function userAntigravityHome(): string {
  return path.join(homedir(), ".gemini");
}

/** 실행 기능 맥락에서 agy 호스트 몫을 세운다. 실행 파일 대체값은 `AGY_BIN`이다(Claude의 `CLAUDE_BIN`과 같은 자리). */
export function antigravityRuntimeHost(ctx: {
  readonly dataDir: string;
  readonly spawnAgentProcess: AgyProcessSpawner;
  readonly host: { readonly mcpTransport?: unknown };
}): AntigravityHost {
  return {
    spawnProcess: ctx.spawnAgentProcess,
    geminiDir: path.join(ctx.dataDir, "agent-runtime", "antigravity"),
    ...(ctx.host.mcpTransport ? { transport: ctx.host.mcpTransport as McpHttpTransport } : {}),
    executableOverride: () => process.env.AGY_BIN?.trim() || undefined,
  };
}

/** 런타임이 이 세션의 Fleet MCP 도구 정의를 어떤 스키마 계열과 취소 경계로 받는가 — 발급 측(served 토큰)이 읽는다. */
export interface RuntimeInputsTarget {
  readonly inputSchema?: "antigravity";
  /** agy 세션에 한해 개별 tools/call 단절·타임아웃·세션 종료를 호출별 AbortSignal로 전파한다. */
  readonly abortOnCallDisconnect?: boolean;
}

/** 이 모델을 돌리는 런타임 — 모델의 카탈로그 공급자가 정한다. */
export function runtimeOfModel(model: string): "claude" | "antigravity" {
  // 실행 표기(Claude Code가 부르는 `claude-gateway--…` 별칭 — 라우팅·사령관 좌표가 이 표기로 온다)도 카탈로그가 그 모델로 읽는다.
  return catalogModelRuntime(model);
}

export function locateAgy(host: AntigravityHost): AgyExecutable | undefined {
  const override = host.executableOverride?.();
  return locateAgyExecutable({ env: process.env, ...(override ? { override } : {}) });
}

/**
 * agy 세션을 연다. 모델·강도는 카탈로그가 말하는 agy 값으로 옮기고(`runtimeNativeModel`), 정책 결과는 agy 입력(MCP·추가 폴더)으로
 * 옮긴다(`buildAntigravityRuntimeInputs`). 지침은 덧붙이기로만 싣는다 — 사람이 정한 방식이고 agy가 받는 유일한 방식이다.
 */
async function openAntigravity(host: AntigravityHost, executable: AgyExecutable, request: {
  readonly model: string;
  readonly effort?: string;
  readonly origin: (port: RuntimePort) => RuntimeSessionOrigin;
  readonly cwd: string;
  readonly title?: string;
  readonly instructions?: { readonly mode: "append" | "replace"; readonly text: string };
  readonly inputs: ClaudeSessionInputs;
  readonly label: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 런타임 중립 호출자 신원. agy acp 자식 환경에만 싣고, 플러그인 변환·`${VAR}` 치환에는 넘기지 않는다. */
  readonly callerSessionId?: string;
  readonly mainAgent?: string;
  readonly signal?: AbortSignal;
}): Promise<RuntimeSession> {
  const native = runtimeNativeModel(request.model, request.effort);
  if (!native) throw new RuntimeError("invalid-request", "Not an Antigravity model");
  await mkdir(host.geminiDir, { recursive: true, mode: 0o700 });
  const port = createAntigravityRuntime({ executable, spawnProcess: host.spawnProcess, geminiDir: host.geminiDir,
    env: withCallerSessionId(request.env, request.callerSessionId), ...(request.mainAgent ? { mainAgent: request.mainAgent } : {}) });
  const lifetime = new AbortController();
  const built = await buildAntigravityRuntimeInputs(request.inputs, {
    agy: { bin: executable.command, prefixArgs: executable.prefixArgs },
    transport: host.transport ?? unavailableTransport(),
    label: request.label, cwd: request.cwd,
    signal: request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal,
    env: withCallerSessionId(request.env, undefined),
  });
  const open = (origin: RuntimeSessionOrigin) => port.open({
    origin,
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
  let inner: RuntimeSession;
  try {
    const origin = request.origin(port);
    try { inner = await open(origin); }
    catch (error) {
      // 저장한 좌표를 agy가 더는 모르면 그 대화는 이어 갈 수 없다 — 새 대화로 연다(Claude 상주 루프의 깨진 resume과 같은 처리).
      if (!(error instanceof RuntimeError) || error.code !== "session-not-found" || origin.mode === "new") throw error;
      inner = await open({ mode: "new" });
    }
  } catch (error) {
    lifetime.abort();
    await built.dispose();
    throw error;
  }
  let fleetEffort = request.effort;
  return delegate(inner, {
    // agy 세션의 좌표는 열릴 때 정해진다 — 그 좌표를 첫 사건으로 알린다.
    // 도구 이름은 agy 런타임이 `call_mcp_tool`을 원래 서버·도구로 귀속해 낸다.
    events: (async function* (): AsyncIterable<RuntimeEvent> {
      yield { kind: "session", session: inner.id, sequence: 0 };
      yield* inner.events;
    })(),
    async configure(selection: RuntimeModelSelection) {
      if (runtimeOfModel(selection.model) !== "antigravity") throw new RuntimeError("unsupported", "The model runs on another runtime");
      if (!inner.configure) throw new RuntimeError("unsupported", "This session cannot change its model");
      // agy는 모델을 바꿔도 이전 강도를 이어 받는다 — 바꾸지 않은 강도도 새 모델의 값으로 다시 싣는다.
      const effort = selection.effort === undefined ? fleetEffort : selection.effort ?? undefined;
      const next = runtimeNativeModel(selection.model, effort);
      if (!next) throw new RuntimeError("invalid-request", "Not an Antigravity model");
      await inner.configure({ model: next.model, ...(next.effort === undefined ? {} : { effort: next.effort }) });
      fleetEffort = effort;
    },
    async close() {
      try { await inner.close(); }
      finally { lifetime.abort(); await built.dispose(); }
    },
  });
}

/** 프로세스 안 도구 묶음이 없는 세션은 transport를 쓰지 않는다 — 있는데 transport가 없으면 그 묶음은 싣지 못한다. */
function unavailableTransport(): McpHttpTransport {
  return new Proxy({} as McpHttpTransport, { get: () => { throw new Error("mcp_transport_unavailable"); } });
}

/** 런타임 세션 하나를 그대로 넘기되 일부 문만 갈아 끼운다. `id`는 안쪽 세션이 말하는 값을 늘 다시 읽는다. */
function delegate(inner: RuntimeSession, overrides: Partial<Pick<RuntimeSession, "events" | "configure" | "close">>): RuntimeSession {
  return {
    get id() { return inner.id; },
    get capabilities() { return inner.capabilities; },
    events: overrides.events ?? inner.events,
    send: (turn) => inner.send(turn),
    ...(inner.steer ? { steer: (input) => inner.steer!(input) } : {}),
    interrupt: () => inner.interrupt(),
    respondToPermission: (id, decision) => inner.respondToPermission(id, decision),
    ...(overrides.configure ?? inner.configure ? { configure: overrides.configure ?? ((selection) => inner.configure!(selection)) } : {}),
    ...(inner.listCommands ? { listCommands: () => inner.listCommands!() } : {}),
    ...(inner.listAgents ? { listAgents: () => inner.listAgents!() } : {}),
    ...(inner.listSkills ? { listSkills: () => inner.listSkills!() } : {}),
    ...(inner.getContextUsage ? { getContextUsage: () => inner.getContextUsage!() } : {}),
    ...(inner.stopTask ? { stopTask: (taskId) => inner.stopTask!(taskId) } : {}),
    ...(inner.backgroundTasks ? { backgroundTasks: (toolCallId) => inner.backgroundTasks!(toolCallId) } : {}),
    ...(inner.requestCompaction ? { requestCompaction: () => inner.requestCompaction!() } : {}),
    close: overrides.close ?? (() => inner.close()),
  };
}

/** Claude 세션은 Claude 모델로만 좌표를 바꾼다 — 다른 런타임의 모델이면 세션을 새로 열어야 한다. */
function claudeOnly(inner: RuntimeSession, defaultProfile = false): RuntimeSession {
  return delegate(inner, {
    async configure(selection) {
      if (runtimeOfModel(selection.model) !== "claude") throw new RuntimeError("unsupported", "The model runs on another runtime");
      // A live child cannot change profiles or read this instance's discovery cache from the default profile.
      if (defaultProfile && !usesNativeClaudeModel(selection.model)) throw new RuntimeError("invalid-request", "Start a new chat to use a gateway model from the Console profile.");
      if (!inner.configure) throw new RuntimeError("unsupported", "This session cannot change its model");
      await inner.configure(selection);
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
  readonly servedMcpServers?: readonly ClaudeGatewayServedMcpServer[];
  /** 호스트 프로세스 안에서 도는 도구 묶음. `execute`는 호출자의 가드를 이미 지난다. */
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  /** 호스트가 이미 세운 내장 서버(브라우저·컴퓨터 사용)와 그 도구 이름. */
  readonly embeddedServers?: readonly {
    readonly name: string; readonly server: ClaudeGatewayMcpServer; readonly toolNames: readonly string[];
    /** 같은 도구의 정의 목록 — 프로세스 안 서버를 받지 못하는 런타임에 HTTP로 내준다. */
    readonly tools?: readonly ConsoleMcpTool[];
    readonly instructions?: string;
  }[];
  /** 호출자가 지목한 외부 MCP 서버. 값의 `${VAR}`는 `env`로 펼친다. */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly plugins?: readonly ClaudeGatewayLocalPlugin[];
  readonly additionalDirectories?: readonly string[];
}

// ── 에이전트·상주 세션 ─────────────────────────────────────────────────────────

export interface AgentRuntimeDeps {
  readonly createSdk?: typeof createClaudeGatewaySdk;
  readonly spawnProcess?: ClaudeProcessSpawner;
  readonly resolveExecutablePath?: () => Promise<string>;
  readonly compactCeiling?: () => CompactCeiling | null | undefined;
  readonly runtimes?: RuntimeHosts;
}

export interface AgentRuntimeRequest {
  readonly model: string;
  readonly effort?: string;
  readonly sessionName?: string;
  /** Console 내부 상주 세션(사령관)의 런타임 중립 호출자 신원. 비상주 에이전트는 생략한다. */
  readonly callerSessionId?: string;
  /** 이 세션의 지시 전부 — 런타임 기본 프롬프트를 대신한다. */
  readonly instructions: string;
  readonly cwd: string;
  /** Console 내부 상주 대화. 사용자 홈과 장수 자식을 쓴다. */
  readonly resident: boolean;
  /** 비상주 단기 격리 세션 — 내장 도구와 MCP 상속을 런타임 프로필까지 닫는다. */
  readonly isolateTools?: true;
  readonly continuation: "conversation" | "oneshot";
  readonly settlement: "result" | "result-required";
  readonly timeoutMs?: number;
  readonly compactAt?: number;
  readonly autoMemoryEnabled?: boolean;
  /** 이 세션이 실을 내장 도구 이름. */
  readonly builtins: readonly string[];
  readonly inputs: RuntimeSessionInputs;
}

/** 에이전트 호스트의 세션 하나를 연다. 돌려받은 세션을 닫는 것은 호출자의 몫이다. */
export async function openAgentRuntime(baseUrl: string, deps: AgentRuntimeDeps, request: AgentRuntimeRequest): Promise<RuntimeSession> {
  if (runtimeOfModel(request.model) === "antigravity") {
    const agy = deps.runtimes?.antigravity;
    const executable = agy ? locateAgy(agy) : undefined;
    if (!agy || !executable) throw new Error("agent_cli_unavailable");
    const { inputs } = request;
    const env = { ...stripConsoleInternalEnv(process.env) };
    delete env.FLEET_CONSOLE_SESSION_ID;
    // 사령관은 실제 agy 홈을 쓰고, 비상주 격리 세션은 Console 데이터 폴더 아래 고정 자리를 유지한다.
    const host = request.resident ? { ...agy, geminiDir: userAntigravityHome() } : agy;
    const profile = request.resident
      ? await prepareAgyToolProfile(request.builtins, { prefix: "fleet-resident-", description: "Fleet resident agent tool profile.", inheritMcp: true })
      : request.isolateTools
        ? await prepareAgyToolProfile(request.builtins, { prefix: "fleet-isolated-", description: "Fleet isolated agent tool profile.", inheritMcp: false })
        : undefined;
    try {
      const session = await openAntigravity(host, executable, {
        ...(profile ? { mainAgent: profile.name } : {}),
        model: request.model,
        ...(request.effort ? { effort: request.effort } : {}),
        origin: () => ({ mode: "new" }),
        cwd: request.cwd,
        ...(request.sessionName === undefined ? {} : { title: request.sessionName }),
        // 이 세션의 지시 전부를 그대로 덧붙인다 — 대체할 수 없는 런타임에도 같은 본문이 간다.
        instructions: { mode: "replace", text: request.instructions },
        inputs: {
          embeddedToolGroups: [
            ...(inputs.embeddedToolGroups ?? []),
            ...(inputs.embeddedServers ?? []).flatMap((server) => server.tools?.length ? [{ name: server.name, tools: server.tools, ...(server.instructions ? { instructions: server.instructions } : {}) }] : []),
          ],
          ...(inputs.externalMcpServers ? { externalMcpServers: inputs.externalMcpServers } : {}),
          ...(inputs.env ? { env: inputs.env } : {}),
          ...(inputs.plugins?.length ? { plugins: inputs.plugins } : {}),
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
  const port = claudeAgentPort(baseUrl, deps, request);
  return claudeOnly(await port.open({
    origin: { mode: "new" },
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(request.inputs.additionalDirectories ? { additionalRoots: [...request.inputs.additionalDirectories] } : {}),
    ...(request.sessionName === undefined ? {} : { title: request.sessionName }),
    instructions: { mode: "replace", text: request.instructions },
  } satisfies RuntimeOpenRequest));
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

function claudeAgentPort(baseUrl: string, deps: AgentRuntimeDeps, request: AgentRuntimeRequest): RuntimePort {
  const { inputs } = request;
  const servers: Record<string, ClaudeGatewayMcpServer> = {};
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
  const account = request.resident ? defaultClaudeConversationAccount(request.model) : undefined;
  const execution: ClaudeRuntimeExecution = request.resident
    ? { kind: "resident-loop", settlement: request.settlement }
    : { kind: "loop", continuation: request.continuation, settlement: request.settlement,
        ...(request.timeoutMs === undefined ? {} : { watchdogMs: request.timeoutMs }) };
  return createClaudeRuntimePort({
    execution,
    ...(deps.createSdk ? { createSdk: deps.createSdk } : {}),
    sdkOptions: async (): Promise<ClaudeGatewaySdkOptions> => {
      const baseEnv = { ...stripConsoleInternalEnv(process.env), ...inputs.env };
      delete baseEnv.FLEET_CONSOLE_SESSION_ID;
      const env = withCallerSessionId(account ? defaultClaudeConversationEnv(process.env, account) : baseEnv, request.callerSessionId);
      const executablePath = await deps.resolveExecutablePath?.();
      if (request.resident && (typeof executablePath !== "string" || !executablePath.trim())) throw new Error("agent_cli_unavailable");
      const modelAutoCompactWindows = sessionModelAutoCompactWindows(request.model, request.compactAt, deps.compactCeiling?.() ?? null);
      return {
        ...(account ? { connection: "claude-default" as const } : { baseUrl }),
        models: [request.model], env, modelPolicy: claudeGatewayModelPolicy,
        ...(deps.spawnProcess === undefined ? {} : { spawnProcess: deps.spawnProcess }),
        ...(request.resident ? { disableBundledSkills: true as const, skillOverrides: SDK_CLAUDE_SKILL_OVERRIDES } : {}),
        ...(account ? { autoMemoryEnabled: false } : request.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: request.autoMemoryEnabled }),
        ...(request.resident ? {
          home: { kind: "shared" as const, configDir: account ? path.join(account.homedir, ".claude") : userClaudeHome(env).configDir },
          // The default-profile opt-in is for login, not for importing local hooks or ambient tools.
          settingSources: account ? [] : ["user"], allowAmbientMcpServers: !account,
        } : { tempRoot: request.cwd }), // 비상주 세션의 cwd는 호스트가 만든 전용 임시 폴더다.
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      };
    },
    session: {
      tools: [...request.builtins],
      allowedTools: [...agentAllowedTools(request)],
      mcpServers: servers,
      ...(inputs.externalMcpServers ? { externalMcpServers: { ...inputs.externalMcpServers } } : {}),
      ...(!account && inputs.plugins?.length ? { plugins: inputs.plugins.map((plugin) => ({ ...plugin })) } : {}),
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
  const windows: Record<string, number> = { ...claudeModelAutoCompactWindows(GATEWAY_MODELS, ceiling) };
  if (compactAt === undefined) return windows;
  let id: string;
  try { id = claudeGatewayModelPolicy.resolve(model).id; }
  catch { return windows; }
  const target = claudeAutoCompactTarget(id, GATEWAY_MODELS);
  const catalogWindow = target.model?.contextWindow ?? findGatewayModel(model)?.contextWindow;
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
export type CreateChatSdk = (options: ClaudeGatewaySdkOptions) => Promise<ClaudeGatewaySdk>;

/** The chat SDK factory. With Console's owned-process port, every chat CLI starts in a process group the Console owns. */
export function createChatSdkFactory(spawnProcess?: ClaudeProcessSpawner): CreateChatSdk {
  return (options) => createClaudeGatewaySdk({ ...options, modelPolicy: claudeGatewayModelPolicy, ...(spawnProcess ? { spawnProcess } : {}) });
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
  /** 이 대화가 마지막으로 쓴 provider 좌표. 같은 런타임이면 그 대화를 이어 간다. */
  readonly saved?: RuntimeSessionId;
  /** 이 프로세스가 그 대화의 지난 기록을 이미 화면에 세웠다 — 이어 갈 때 기록을 다시 받지 않는다. */
  readonly historyShown: boolean;
  /** 이 세션의 served 토큰 라벨. 프로세스 안 도구 묶음을 HTTP로 내줄 때 같은 라벨을 쓴다. */
  readonly label: string;
  /** 호스트가 더 빼는 도구(정책 핸들의 목록에 더한다). */
  readonly disallowedTools?: readonly string[];
  /** 세션이 접히면 여는 중인 자식도 접는다. */
  readonly signal: AbortSignal;
}

export interface ChatRuntimeHost {
  readonly createSdk: CreateChatSdk;
  readonly baseUrl: string;
  /** 사용자의 실제 Claude 홈 — 터미널로 띄운 CLI와 같은 트랜스크립트 자리다. */
  readonly claudeConfigDir: string;
  readonly defaultClaudeAccount?: ClaudeConversationAccount;
  readonly compactCeiling?: CompactCeiling | null;
  readonly modelSpeed?: ModelSpeedChoice;
  readonly resolveExecutablePath?: () => Promise<string>;
  readonly runtimes?: RuntimeHosts;
  /** 세션을 열기 전에 이 실행기가 선다는 것을 확인할 수 없을 때. 저널에 남길 코드를 받는다. */
  readonly onUnavailable: (code: "chat_cli_unavailable") => void;
}

/**
 * 채팅 세션 하나의 자식을 연다. 정책 핸들의 좌표가 열기 방식(새로·이어서·갈라서)을 정한다.
 *
 * 실행 파일을 찾지 못하면 `chat_cli_unavailable`을 알리고 던진다 — 그 오류 메시지가 호출자가 다시 분류하지 않게 하는 표식이다.
 */
export async function openChatRuntime(host: ChatRuntimeHost, request: ChatRuntimeRequest): Promise<RuntimeSession> {
  const account = host.defaultClaudeAccount;
  if (account && !usesNativeClaudeModel(request.model)) throw new RuntimeError("invalid-request", "The default Claude profile only supports native Claude models.");
  if (runtimeOfModel(request.model) === "antigravity") return await openAntigravityChat(host, request);
  const executablePath = await host.resolveExecutablePath?.().catch((error: unknown) => {
    host.onUnavailable("chat_cli_unavailable");
    throw error;
  });
  // 정책 핸들이 SDK 투영을 싣지 않으면(구세대 배선) 좌표 없이 새로 연다.
  const { sessionId, resume, forkSession, systemPrompt, permissionMode, disallowedTools: policyDenied } = request.policy.sdk?.request ?? {};
  const disallowedTools = request.disallowedTools?.length ? [...new Set([...(policyDenied ?? []), ...request.disallowedTools])] : policyDenied;
  const coordinate = (id: string): RuntimeSessionId => ({ runtime: "claude", id });
  const origin: RuntimeSessionOrigin = resume && forkSession ? { mode: "fork", session: coordinate(resume), ...(sessionId ? { requestedId: coordinate(sessionId) } : {}) }
    : resume ? { mode: "resume", session: coordinate(resume) }
      : { mode: "new", ...(sessionId ? { requestedId: coordinate(sessionId) } : {}) };
  const modelAutoCompactWindows = claudeModelAutoCompactWindows(GATEWAY_MODELS, host.compactCeiling ?? null);
  const inputs = await request.inputs({});
  const inherited = {
    ...chatChildEnv(process.env),
    ...(inputs.additionalDirectories === undefined ? {} : { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" }),
    // Plugin MCP ${VAR} keys stay in the child's environment, not its config file.
    ...inputs.env,
    ...(host.modelSpeed ? modelSpeedLaunchEnv(process.env, host.modelSpeed) : {}),
  };
  const port = createClaudeRuntimePort({
    execution: { kind: "session" },
    createSdk: host.createSdk,
    sdkOptions: {
      modelPolicy: claudeGatewayModelPolicy,
      ...(executablePath === undefined ? {} : { executablePath }),
      // 플러그인 트리·스킬 억제·설정 층은 admiral이 확정해 준 그대로 싣는다.
      ...request.policy.sdk?.options,
      ...(account ? { connection: "claude-default" as const } : { baseUrl: host.baseUrl }),
      models: [request.model],
      home: { kind: "shared", configDir: account ? path.join(account.homedir, ".claude") : host.claudeConfigDir },
      ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      ...(account ? { settingSources: [], allowAmbientMcpServers: false, autoMemoryEnabled: false } : {}),
      env: withCallerSessionId(account ? defaultClaudeConversationEnv(process.env, account) : inherited, request.objectiveId),
    },
    session: {
      ...(permissionMode ? { permissionMode } : {}),
      ...(systemPrompt ? { systemPrompt } : {}),
      ...(disallowedTools?.length ? { disallowedTools: [...disallowedTools] } : {}),
      ...(!account && inputs.plugins?.length ? { plugins: inputs.plugins.map((plugin) => ({ ...plugin })) } : {}),
      ...(inputs.servedMcpServers?.length ? { servedMcpServers: [...inputs.servedMcpServers] } : {}),
      // 스트리밍 감각의 근거 — 글자 단위 text_delta를 받으려면 부분 메시지가 필요하다.
      includePartialMessages: true,
    },
    contextWindow: (model) => fallbackContextWindow(model),
  });
  return claudeOnly(await port.open({
    origin,
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(inputs.additionalDirectories === undefined ? {} : { additionalRoots: [...inputs.additionalDirectories] }),
    ...(request.sessionName ? { title: request.sessionName } : {}),
    signal: request.signal,
  }), account !== undefined);
}

/**
 * Antigravity 모델의 채팅 세션. Claude 채팅과 같은 정책 결과(served Fleet MCP·플러그인·`${VAR}` 키·추가 폴더)를 agy 입력으로
 * 옮기고, 정책 핸들의 시스템 프롬프트 본문이 있으면 덧붙인다. 같은 대화를 이어 갈 때, 이 프로세스가 아직 그 기록을 세우지 않았으면
 * 기록과 함께 불러오고(load) 이미 세웠으면 기록 없이 잇는다(resume).
 */
async function openAntigravityChat(host: ChatRuntimeHost, request: ChatRuntimeRequest): Promise<RuntimeSession> {
  const agy = host.runtimes?.antigravity;
  const executable = agy ? locateAgy(agy) : undefined;
  if (!agy || !executable) {
    host.onUnavailable("chat_cli_unavailable");
    throw new Error("chat_cli_unavailable");
  }
  const inputs = await request.inputs({ inputSchema: "antigravity", abortOnCallDisconnect: true });
  const prompt = request.policy.sdk?.request?.systemPrompt;
  const saved = request.saved?.runtime === "antigravity" ? request.saved : undefined;
  return await openAntigravity({ ...agy, geminiDir: userAntigravityHome() }, executable, {
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    origin: (port) => !saved ? { mode: "new" }
      : !request.historyShown && port.capabilities.load === true ? { mode: "load", session: saved } : { mode: "resume", session: saved },
    cwd: request.cwd,
    ...(request.sessionName ? { title: request.sessionName } : {}),
    ...(prompt && prompt.mode !== "preset" && prompt.text ? { instructions: { mode: "append", text: prompt.text } } : {}),
    inputs: {
      ...(inputs.servedMcpServers?.length ? { servedMcpServers: inputs.servedMcpServers } : {}),
      ...(inputs.env ? { env: inputs.env } : {}),
      ...(inputs.plugins?.length ? { plugins: inputs.plugins } : {}),
      ...(inputs.additionalDirectories ? { additionalDirectories: inputs.additionalDirectories } : {}),
    },
    label: request.label,
    env: chatChildEnv(process.env),
    callerSessionId: request.objectiveId,
    signal: request.signal,
  });
}

/**
 * 지난 provider 좌표 하나의 대화 기록만 읽는다 — 모델 턴 없이 그 좌표를 기록과 함께 불러오고(load) 기록이 끝나면 닫는다. 기록을
 * 되돌려 주는 런타임(capability "load")의 좌표에만 답한다. Claude는 전사록 파일로 재생하므로 여기서는 답하지 않는다. 열지 못했거나
 * 런타임이 그 좌표를 모르면 `null`이다.
 */
export async function loadRuntimeHistory(
  host: Pick<ChatRuntimeHost, "runtimes">,
  session: RuntimeSessionId,
  request: { readonly model: string; readonly effort?: string; readonly cwd: string; readonly signal?: AbortSignal },
): Promise<readonly RuntimeHistoryEntry[] | null> {
  const agy = host.runtimes?.antigravity;
  if (session.runtime !== "antigravity" || !agy) return null;
  const executable = locateAgy(agy);
  if (!executable) return null;
  // 지금 좌표가 다른 런타임의 모델이면 그 런타임의 기본 모델로 연다 — 기록만 읽으므로 모델은 열기 요건일 뿐이다.
  const native = runtimeNativeModel(request.model, request.effort)
    ?? runtimeNativeModel(GATEWAY_MODELS.find((model) => runtimeOfModel(model.id) === "antigravity")?.id ?? "", undefined);
  if (!native) return null;
  const geminiDir = userAntigravityHome();
  await mkdir(geminiDir, { recursive: true, mode: 0o700 });
  const port = createAntigravityRuntime({ executable, spawnProcess: agy.spawnProcess, geminiDir, env: chatChildEnv(process.env) });
  if (port.capabilities.load !== true) return null;
  let opened: RuntimeSession;
  try {
    opened = await port.open({ origin: { mode: "load", session }, model: native.model, ...(native.effort === undefined ? {} : { effort: native.effort }), cwd: request.cwd, ...(request.signal ? { signal: request.signal } : {}) });
  } catch { return null; }
  const history: RuntimeHistoryEntry[] = [];
  try {
    for await (const event of opened.events) {
      if (event.kind === "history-message" || event.kind === "history-tool") history.push(event);
      else if (event.kind === "history-end" || event.kind === "session-ended") break;
    }
  } catch { /* 읽은 만큼만 돌려준다. */ }
  finally { await opened.close().catch(() => undefined); }
  return history;
}

/**
 * provider 좌표 하나를 Objective의 세션 기록(기존 저장 자리)에 적을 모양으로 옮긴다. Claude 세션은 공유 홈의 트랜스크립트가 있어야
 * 적고(없는 파일을 권위로 가리키지 않는다), 트랜스크립트를 남기지 않는 런타임은 좌표와 런타임만 적는다. 적을 것이 없으면 `null`.
 */
export async function providerSessionRecord(
  session: RuntimeSessionId,
  locateTranscript: (sessionId: string) => Promise<string | null>,
): Promise<{ readonly id: string; readonly runtime?: "antigravity"; readonly transcriptPath?: string } | null> {
  if (session.runtime === "antigravity") return { id: session.id, runtime: "antigravity" };
  const transcriptPath = await locateTranscript(session.id);
  return transcriptPath ? { id: session.id, transcriptPath } : null;
}
