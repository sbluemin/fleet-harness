import crypto from "node:crypto";

import type { McpServerConfig } from "../types.js";

import {
  cleanupExecutorSession,
  installExecutorToolCallRouter,
  type McpRouterRuntime,
  registerExecutorSessionTools,
} from "./router.js";
import type { AgentToolSpec, ToolInputSchemaVariant } from "../../tools/spec.js";

export interface ExecutorMcpRouterRuntime {
  readonly name: string;
  readonly runtime: McpRouterRuntime;
}

export interface ExecutorPort {
  getScopeExternalMcpServerIds(scopeId?: string): readonly string[];
  getExecutorMcpTools(serverName: string, scopeId?: string): readonly AgentToolSpec[];
}

export interface ExecutorPortRuntime extends ExecutorPort {
  register(port: ExecutorPort): void;
  getPort(): ExecutorPort;
}

export interface ExecutorMcpRuntimeProvider {
  getExecutorMcpRouterRuntimes(): readonly ExecutorMcpRouterRuntime[];
  createExecutorMcpSession?(request: ExecutorMcpSessionRequest): Promise<ExecutorMcpSession>;
}

export interface ExecutorMcpSessionRequest {
  readonly serverName: string;
  readonly specs: readonly AgentToolSpec[];
  readonly cwd: string;
  readonly signal?: AbortSignal;
  /** 이 세션의 `tools/list`에 낼 스키마 계열. 생략은 기본 정의다. */
  readonly inputSchema?: ToolInputSchemaVariant;
}

export interface ExecutorMcpSession {
  readonly serverName: string;
  readonly token: string;
  readonly mcpServer: McpServerConfig;
  cleanup(): void;
}

export interface ExecutorMcpRuntimeProviderRuntime extends ExecutorMcpRuntimeProvider {
  register(provider: ExecutorMcpRuntimeProvider): void;
  getProvider(): ExecutorMcpRuntimeProvider;
}

export interface ExecutorServerEndpoint {
  readonly name: string;
  readonly url: string;
  /** 이 서버의 도구를 도구 검색 뒤로 미루지 않고 첫 턴부터 싣는다(vendor HTTP 서버 설정의 `alwaysLoad`). */
  readonly alwaysLoad?: boolean;
  /** 이 서버를 세션의 주 에이전트만 쓴다 — 런타임이 서브에이전트에게서 거둔다. */
  readonly mainThreadOnly?: boolean;
}

export interface ExecutorEndpoint {
  readonly servers: readonly ExecutorServerEndpoint[];
}

export interface ExecutorSessionRequest {
  readonly label: string;
  readonly cwd: string;
  readonly signal?: AbortSignal;
  /**
   * Narrows which registered agent tools this host session may call.
   * Omit to expose every registered agent tool.
   */
  readonly includeTool?: (toolId: string) => boolean;
  /** 이 세션의 `tools/list`에 낼 스키마 계열(agy 세션이면 `antigravity`). 생략은 기본 정의다. 호출 검증은 바뀌지 않는다. */
  readonly inputSchema?: ToolInputSchemaVariant;
  /** true면 이 세션 토큰의 개별 tools/call 단절·타임아웃·세션 종료를 호출별 AbortSignal로 전파한다(agy opt-in). */
  readonly abortOnCallDisconnect?: boolean;
}

export interface ExecutorServerToken {
  readonly name: string;
  readonly token: string;
}

export type CoreExecutorMcpSession = ExecutorMcpSession;
export type CoreExecutorMcpSessionRequest = ExecutorMcpSessionRequest;

export interface ExecutorSessionManager {
  getEndpoint(): Promise<ExecutorEndpoint>;
  issueSessionToken(request: ExecutorSessionRequest): readonly ExecutorServerToken[];
  createExecutorMcpSession(request: CoreExecutorMcpSessionRequest): Promise<CoreExecutorMcpSession>;
  releaseSessionToken(label: string): void;
  cleanup(): void;
}

export interface ExecutorRuntime {
  readonly name: string;
  readonly runtime: McpRouterRuntime;
}

export interface CreateExecutorSessionManagerDeps {
  readonly runtimes: readonly ExecutorRuntime[];
  readonly toolTimeoutSeconds?: number;
}

interface ActiveSession {
  readonly tokens: readonly ExecutorServerToken[];
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

const DEFAULT_TOOL_TIMEOUT_SECONDS = 1800;

export function createExecutorPortRuntime(): ExecutorPortRuntime {
  let portRef: ExecutorPort | undefined;

  function getPort(): ExecutorPort {
    if (!portRef) {
      throw new Error("Agent executor port is not registered. Register an executor policy port before executor use.");
    }

    return portRef;
  }

  return {
    register(port) {
      portRef = port;
    },
    getPort,
    getScopeExternalMcpServerIds(scopeId) {
      return getPort().getScopeExternalMcpServerIds(scopeId);
    },
    getExecutorMcpTools(serverName, scopeId) {
      return getPort().getExecutorMcpTools(serverName, scopeId);
    },
  };
}

export function createExecutorMcpRuntimeProviderRuntime(): ExecutorMcpRuntimeProviderRuntime {
  let providerRef: ExecutorMcpRuntimeProvider | undefined;

  function getProvider(): ExecutorMcpRuntimeProvider {
    if (!providerRef) {
      throw new Error("Agent executor MCP runtime provider is not registered. Register executor MCP runtimes before executor use.");
    }

    return providerRef;
  }

  return {
    register(provider) {
      providerRef = provider;
    },
    getProvider,
    getExecutorMcpRouterRuntimes() {
      return getProvider().getExecutorMcpRouterRuntimes();
    },
  };
}

// fleet-admiral과 core-agent executor engine 사이의 등록 채널이다.
export const executorPortRuntime = createExecutorPortRuntime();
export const executorMcpRuntimeProviderRuntime = createExecutorMcpRuntimeProviderRuntime();

export function createExecutorSessionManager(deps: CreateExecutorSessionManagerDeps): ExecutorSessionManager {
  const sessionTokensByLabel = new Map<string, ActiveSession>();
  const toolTimeoutSeconds = deps.toolTimeoutSeconds ?? DEFAULT_TOOL_TIMEOUT_SECONDS;

  return {
    async getEndpoint() {
      const servers = await Promise.all(
        deps.runtimes.map(async ({ name, runtime }) => ({
          name,
          url: await runtime.server.start(),
        })),
      );
      return { servers };
    },
    issueSessionToken(request) {
      return issueSessionToken(deps, sessionTokensByLabel, request);
    },
    async createExecutorMcpSession(request) {
      return createExecutorMcpSession(deps, toolTimeoutSeconds, request);
    },
    releaseSessionToken(label) {
      releaseSessionToken(deps, sessionTokensByLabel, label);
    },
    cleanup() {
      for (const session of sessionTokensByLabel.values()) {
        cleanupExecutorServerTokens(deps, session.tokens);
      }
      sessionTokensByLabel.clear();
    },
  };
}

function createExecutorMcpSession(
  deps: CreateExecutorSessionManagerDeps,
  toolTimeoutSeconds: number,
  request: CoreExecutorMcpSessionRequest,
): Promise<CoreExecutorMcpSession> {
  const runtime = findRuntime(deps, request.serverName);
  const cwd = request.cwd.trim();
  if (!cwd) {
    throw new Error("Executor session cwd is required");
  }
  assertNonEmptyExecutorTools(request.serverName, request.specs);

  const token = crypto.randomUUID();
  registerExecutorSessionTools(runtime.runtime, token, [...request.specs], request.inputSchema);
  installExecutorToolCallRouter(runtime.runtime, token, {
    cwd,
    signal: request.signal,
  });

  return runtime.runtime.server.start().then((url) => ({
    serverName: request.serverName,
    token,
    mcpServer: buildMcpServerConfig(request.serverName, url, token, toolTimeoutSeconds),
    cleanup: () => cleanupExecutorSession(runtime.runtime, token),
  }));
}

function releaseSessionToken(
  deps: CreateExecutorSessionManagerDeps,
  sessionTokensByLabel: Map<string, ActiveSession>,
  rawLabel: string,
): void {
  const label = rawLabel.trim();
  const session = sessionTokensByLabel.get(label);
  if (!session) return;
  cleanupExecutorServerTokens(deps, session.tokens);
  sessionTokensByLabel.delete(label);
}

function issueSessionToken(
  deps: CreateExecutorSessionManagerDeps,
  sessionTokensByLabel: Map<string, ActiveSession>,
  request: ExecutorSessionRequest,
): readonly ExecutorServerToken[] {
  const label = request.label.trim();
  const cwd = request.cwd.trim();
  if (!label) {
    throw new Error("Executor session label is required");
  }
  if (!cwd) {
    throw new Error("Executor session cwd is required");
  }

  const previous = sessionTokensByLabel.get(label);
  if (previous) {
    cleanupExecutorServerTokens(deps, previous.tokens);
  }

  const tokens: ExecutorServerToken[] = [];
  try {
    for (const { name, runtime } of deps.runtimes) {
      const allTools = runtime.registry.getAllAgentTools();
      const tools = request.includeTool
        ? allTools.filter((tool) => request.includeTool?.(tool.id) ?? true)
        : allTools;
      if (!runtime.resources?.length) assertNonEmptyExecutorTools(name, tools);
      const token = crypto.randomUUID();
      registerExecutorSessionTools(runtime, token, tools, request.inputSchema);
      installExecutorToolCallRouter(runtime, token, {
        cwd,
        sessionLabel: label,
        signal: request.signal,
        ...(request.abortOnCallDisconnect ? { abortOnCallDisconnect: true } : {}),
      });
      tokens.push({ name, token });
    }
  } catch (error) {
    cleanupExecutorServerTokens(deps, tokens);
    throw error;
  }

  sessionTokensByLabel.set(label, {
    tokens,
    cwd,
    signal: request.signal,
  });
  return tokens;
}

function cleanupExecutorServerTokens(
  deps: CreateExecutorSessionManagerDeps,
  tokens: readonly ExecutorServerToken[],
): void {
  for (const { name, token } of tokens) {
    const runtime = deps.runtimes.find((entry) => entry.name === name)?.runtime;
    if (runtime) cleanupExecutorSession(runtime, token);
  }
}

function findRuntime(deps: CreateExecutorSessionManagerDeps, serverName: string): ExecutorRuntime {
  const runtime = deps.runtimes.find((entry) => entry.name === serverName);
  if (!runtime) {
    throw new Error(`Executor MCP runtime not found: ${serverName}`);
  }
  return runtime;
}

function buildMcpServerConfig(
  name: string,
  url: string,
  token: string,
  toolTimeoutSeconds: number,
): McpServerConfig {
  return {
    type: "http",
    name,
    url,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    toolTimeoutSeconds,
  };
}

function assertNonEmptyExecutorTools(
  serverName: string,
  tools: readonly AgentToolSpec[],
): void {
  if (tools.length === 0) {
    throw new Error(`Executor session requires a non-empty tool snapshot for ${serverName}`);
  }
}
