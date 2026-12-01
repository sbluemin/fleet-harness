import path from "node:path";

import { z } from "zod";
import type { RuntimeOpenRequest, RuntimePort, RuntimeSession, RuntimeTool } from "@fleet-console/agent-runtime/canonical";
import {
  createClaudeGatewaySdk, createClaudeRuntimePort, createEmbeddedMcpServer, defineTool,
  type ClaudeGatewayExternalMcpServer, type ClaudeGatewayLocalPlugin, type ClaudeGatewayMcpServer, type ClaudeGatewaySdkOptions,
  type ClaudeGatewayServedMcpServer, type ClaudeProcessSpawner, type ClaudeRuntimeExecution,
} from "@fleet-console/agent-runtime/claude";
import { SDK_CLAUDE_SKILL_OVERRIDES } from "@fleet-console/agent-runtime/fleet";
import {
  CLAUDE_AUTO_COMPACT_RESERVE, claudeAutoCompactTarget, claudeAutoCompactWindowTokens, claudeGatewayModelPolicy,
  claudeModelAutoCompactWindows, findGatewayModel, GATEWAY_MODELS, type CompactCeiling,
} from "@fleet-console/ai-gateway";

import type { AgentToolGroup } from "../../shared/agent.js";
import { stripConsoleInternalEnv } from "../terminal/launch-env.js";

/**
 * 포트를 고르는 자리. 호출부(채팅·에이전트·상주 세션)는 여기에 **같은 정책 결과**를 넘기고 Canonical 세션만 돌려받는다.
 *
 * 무엇을 어느 런타임이 돌리는지, 그 런타임에 정책 결과를 어떤 모양으로 실을지는 여기서만 정한다. 호출부에는 런타임 이름이
 * 나오지 않는다. 오늘은 Claude 포트 하나이며, Claude 고유의 구성(SDK 옵션·홈·실행 파일·내장 MCP·권한 모드)도 여기서만 조립한다.
 */

/** Fleet MCP 도구 이름의 표시 관례 — Claude Code가 쓰는 `mcp__<서버>__<도구>`. 모든 런타임의 도구가 같은 이름으로 원장에 선다. */
export function runtimeToolName(tool: RuntimeTool): string {
  return tool.source === "mcp" ? `mcp__${tool.server}__${tool.name}` : tool.name;
}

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
