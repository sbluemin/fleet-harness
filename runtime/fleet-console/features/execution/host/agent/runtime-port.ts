import path from "node:path";

import { z } from "zod";
import type { RuntimeOpenRequest, RuntimePort, RuntimeSession, RuntimeSessionId, RuntimeSessionOrigin } from "@fleet-console/agent-runtime/canonical";
import {
  createClaudeGatewaySdk, createClaudeRuntimePort, createEmbeddedMcpServer, defineTool,
  type ClaudeGatewayExternalMcpServer, type ClaudeGatewayLocalPlugin, type ClaudeGatewayMcpServer, type ClaudeGatewaySdkOptions,
  type ClaudeGatewaySdk, type ClaudeGatewayServedMcpServer, type ClaudeProcessSpawner, type ClaudeRuntimeExecution,
} from "@fleet-console/agent-runtime/claude";
import { resolveNativeClaudeModelAlias, SDK_CLAUDE_SKILL_OVERRIDES, type ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
import {
  CLAUDE_AUTO_COMPACT_RESERVE, CLAUDE_COMPAT_CONTEXT_WINDOW, CLAUDE_DEFAULT_CONTEXT_WINDOW, claudeAutoCompactTarget, claudeAutoCompactWindowTokens,
  claudeGatewayModelPolicy, claudeModelAutoCompactWindows, findGatewayModel, GATEWAY_MODELS, hasClaudeOneMillionMarker, modelSpeedLaunchEnv,
  type CompactCeiling, type ModelSpeedChoice,
} from "@fleet-console/ai-gateway";

import type { AgentToolGroup } from "../../shared/agent.js";
import { chatChildEnv, stripConsoleInternalEnv } from "../terminal/launch-env.js";

/**
 * 포트를 고르는 자리. 호출부(채팅·에이전트·상주 세션)는 여기에 **같은 정책 결과**를 넘기고 Canonical 세션만 돌려받는다.
 *
 * 무엇을 어느 런타임이 돌리는지, 그 런타임에 정책 결과를 어떤 모양으로 실을지는 여기서만 정한다. 호출부에는 런타임 이름이
 * 나오지 않는다. 오늘은 Claude 포트 하나이며, Claude 고유의 구성(SDK 옵션·홈·실행 파일·내장 MCP·권한 모드)도 여기서만 조립한다.
 */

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
  readonly embeddedServers?: readonly { readonly name: string; readonly server: ClaudeGatewayMcpServer; readonly toolNames: readonly string[] }[];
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
}

export interface AgentRuntimeRequest {
  readonly model: string;
  readonly effort?: string;
  readonly sessionName?: string;
  /** 이 세션의 지시 전부 — 런타임 기본 프롬프트를 대신한다. */
  readonly instructions: string;
  readonly cwd: string;
  /** 대화 자리(홈·좌표)를 둘 이 세션 소유의 임시 폴더. */
  readonly scratch: string;
  /** 자식을 턴 사이에도 살려 두고 좌표를 `scratch`에 못박는다(상주 대화). */
  readonly resident: boolean;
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
  const port = claudeAgentPort(baseUrl, deps, request);
  return await port.open({
    origin: { mode: "new" },
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(request.inputs.additionalDirectories ? { additionalRoots: [...request.inputs.additionalDirectories] } : {}),
    ...(request.sessionName === undefined ? {} : { title: request.sessionName }),
    instructions: { mode: "replace", text: request.instructions },
  } satisfies RuntimeOpenRequest);
}

function claudeAgentPort(baseUrl: string, deps: AgentRuntimeDeps, request: AgentRuntimeRequest): RuntimePort {
  const { inputs } = request;
  const servers: Record<string, ClaudeGatewayMcpServer> = {};
  // 외부 서버는 이름 접두로 도구 전부를 허용한다 — 도구 목록은 서버가 정하고 dontAsk는 목록에 없는 도구를 거절한다.
  // 도구 이름의 서버 몫은 자식이 정규화한 이름이다(`plugin:a:b` → `plugin_a_b`).
  const allowed: string[] = [...request.builtins, ...Object.keys(inputs.externalMcpServers ?? {}).map((name) => `mcp__${mcpToolPrefix(name)}`)];
  for (const group of inputs.embeddedToolGroups ?? []) {
    const tools = group.tools.map((tool) => {
      const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
      if (!(schema instanceof z.ZodObject)) throw new Error("agent_tool_schema_must_be_object");
      allowed.push(`mcp__${group.name}__${tool.name}`);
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
  for (const embedded of inputs.embeddedServers ?? []) {
    servers[embedded.name] = embedded.server;
    allowed.push(...embedded.toolNames.map((name) => `mcp__${embedded.name}__${name}`));
  }
  const execution: ClaudeRuntimeExecution = request.resident
    ? { kind: "resident-loop", stateFile: path.join(request.scratch, "session.json"), settlement: request.settlement }
    : { kind: "loop", continuation: request.continuation, settlement: request.settlement,
        ...(request.timeoutMs === undefined ? {} : { watchdogMs: request.timeoutMs }) };
  return createClaudeRuntimePort({
    execution,
    ...(deps.createSdk ? { createSdk: deps.createSdk } : {}),
    sdkOptions: async (): Promise<ClaudeGatewaySdkOptions> => {
      const env = { ...stripConsoleInternalEnv(process.env), ...inputs.env };
      delete env.FLEET_CONSOLE_SESSION_ID;
      const executablePath = await deps.resolveExecutablePath?.();
      if (request.resident && (typeof executablePath !== "string" || !executablePath.trim())) throw new Error("agent_cli_unavailable");
      const modelAutoCompactWindows = sessionModelAutoCompactWindows(request.model, request.compactAt, deps.compactCeiling?.() ?? null);
      return {
        baseUrl, models: [request.model], env, modelPolicy: claudeGatewayModelPolicy,
        ...(deps.spawnProcess === undefined ? {} : { spawnProcess: deps.spawnProcess }),
        ...(request.resident ? { disableBundledSkills: true as const, skillOverrides: SDK_CLAUDE_SKILL_OVERRIDES } : {}),
        ...(request.autoMemoryEnabled === undefined ? {} : { autoMemoryEnabled: request.autoMemoryEnabled }),
        // 상주 대화의 홈은 scratch 안에서만 살아 있고, 세션 폐기가 scratch 전체를 회수한다.
        ...(request.resident ? { home: { kind: "persistent" as const, configDir: path.join(request.scratch, "claude") } } : { tempRoot: request.scratch }),
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      };
    },
    session: {
      tools: [...request.builtins],
      allowedTools: allowed,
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
  readonly model: string;
  readonly effort?: string;
  /** 이 세션의 실제 문맥 창(카탈로그). 없으면 모델 id가 말하는 좌표다. */
  readonly contextWindow?: number;
  readonly cwd: string;
  readonly sessionName?: string;
  /** 이 세션의 정책 핸들 — 좌표·플러그인 트리·스킬 억제·설정 층·시스템 프롬프트 정책이 한 자리에 실린다. */
  readonly policy: ClaudeSessionHandle;
  /** 정책 결과. 실행기를 확인한 뒤에 묻는다 — 발급물(세션 토큰)이 설 수 없는 세션 몫으로 남지 않게. */
  readonly inputs: () => Promise<RuntimeSessionInputs>;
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
  readonly compactCeiling?: CompactCeiling | null;
  readonly modelSpeed?: ModelSpeedChoice;
  readonly resolveExecutablePath?: () => Promise<string>;
  /** 세션을 열기 전에 이 실행기가 선다는 것을 확인할 수 없을 때. 저널에 남길 코드를 받는다. */
  readonly onUnavailable: (code: "chat_cli_unavailable") => void;
}

/**
 * 채팅 세션 하나의 자식을 연다. 정책 핸들의 좌표가 열기 방식(새로·이어서·갈라서)을 정한다.
 *
 * 실행 파일을 찾지 못하면 `chat_cli_unavailable`을 알리고 던진다 — 그 오류 메시지가 호출자가 다시 분류하지 않게 하는 표식이다.
 */
export async function openChatRuntime(host: ChatRuntimeHost, request: ChatRuntimeRequest): Promise<RuntimeSession> {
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
  const inputs = await request.inputs();
  const port = createClaudeRuntimePort({
    execution: { kind: "session" },
    createSdk: host.createSdk,
    sdkOptions: {
      modelPolicy: claudeGatewayModelPolicy,
      ...(executablePath === undefined ? {} : { executablePath }),
      baseUrl: host.baseUrl,
      models: [request.model],
      // 공유 홈이다 — 이 세션의 트랜스크립트는 터미널이 읽는 그 파일이고, 옮겨 올 사본이 없다.
      home: { kind: "shared", configDir: host.claudeConfigDir },
      // 플러그인 트리·스킬 억제·설정 층은 admiral이 확정해 준 그대로 싣는다. 여기서 다시
      // 조립하면 PTY 런치와 갈리고, 그 차이는 화면 어디에도 드러나지 않는다.
      ...request.policy.sdk?.options,
      ...(Object.keys(modelAutoCompactWindows).length > 0 ? { modelAutoCompactWindows } : {}),
      env: {
        ...chatChildEnv(process.env),
        ...(inputs.additionalDirectories === undefined ? {} : { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" }),
        // 사령관 플러그인 MCP 의 `${VAR}` 키 — 자식이 플러그인 MCP 를 읽으며 이 환경으로 펼친다.
        ...inputs.env,
        ...(host.modelSpeed ? modelSpeedLaunchEnv(process.env, host.modelSpeed) : {}),
      },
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
  return await port.open({
    origin,
    model: request.model,
    ...(request.effort ? { effort: request.effort } : {}),
    cwd: request.cwd,
    ...(inputs.additionalDirectories === undefined ? {} : { additionalRoots: [...inputs.additionalDirectories] }),
    ...(request.sessionName ? { title: request.sessionName } : {}),
    signal: request.signal,
  });
}
