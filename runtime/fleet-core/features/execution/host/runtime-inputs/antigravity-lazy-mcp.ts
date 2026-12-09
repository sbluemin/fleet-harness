import http from "node:http";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RuntimeEvent, RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { convertToolSchema, type McpCallToolResult } from "@fleet-console/agent-runtime/tools";

import type { AgentToolGroup } from "../../shared/agent.js";
import { inputIssues, type ConsoleMcpTool } from "../../shared/tools.js";
import { serveToolGroups } from "../admiral-mcp.js";

/** Fleet 소유 MCP 지연 로딩 대리 서버 기본 이름. agy 조립 시 세션 내 기존 서버 이름과 겹치면 대체 이름을 쓴다. */
export const FLEET_LAZY_MCP_SERVER = "fleet-tools";
const FLEET_LAZY_MCP_SERVER_FALLBACK = "fleet-lazy-tools";

/**
 * 역할 서버별로 즉시 노출을 유지할 작은 직접 도구.
 * 이 도구들도 `find_tool`/`use_tool` 카탈로그에 그대로 남아 검색·실행된다.
 * 실제 세션이 받지 못한 도구는 추가하지 않는다 — 원본 카탈로그에 있는 도구만 노출한다.
 */
const DIRECT_TOOLS_BY_SERVER: Readonly<Record<string, ReadonlySet<string>>> = {
  "fleet-commodore": new Set(["description"]),
  "fleet-commander": new Set(["objective_mine", "objective_read", "member_message"]),
  "fleet-member": new Set(["objective_mine", "objective_read", "message_commander"]),
};

/** 초기 조회 일시 실패 시에도 세션에 허용된 역할 서버의 유일 보고 도구를 식별하기 위한 보조 역인덱스. */
const UNIQUE_ROLE_TOOL_SERVER: Readonly<Record<string, string>> = {
  member_message: "fleet-commander",
  message_commander: "fleet-member",
};

const SAFE_SEGMENT = /^[a-zA-Z0-9_-]+$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const PROBE_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 6 * 60 * 1000;
const DELIVERY_FAILED_TEXT =
  "Tool result delivery failed; the tool may already have run and its effects may have occurred. Do not assume it did not execute.";
const EMPTY_ARGS_LOSS_HINT =
  'Hint: "arguments" arrived empty ({}) for a tool with required parameters. If your runtime dropped dynamic object fields, retry using "argumentsJson" with a JSON-encoded object string matching the inputSchema from find_tool.';
const COMPACT_THRESHOLD = 12;

export interface CatalogToolEntry {
  readonly server: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

type ListToolsOutcome =
  | { readonly kind: "ok"; readonly tools: readonly CatalogToolEntry[] }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "unavailable" };

interface FleetLazyBackend {
  readonly name: string;
  readonly initialTools: readonly CatalogToolEntry[];
  getInstructions(signal?: AbortSignal): Promise<string | undefined>;
  listTools(signal?: AbortSignal): Promise<ListToolsOutcome>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, toolCallId?: string): Promise<McpCallToolResult>;
}

export interface CreateAntigravityLazyFleetMcpOptions {
  readonly transport: McpHttpTransport;
  readonly servedMcpServers?: readonly ClaudeGatewayServedMcpServer[];
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  readonly reservedNames?: ReadonlySet<string>;
  readonly label: string;
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

export interface AntigravityLazyMcpBinding {
  /** 이 agy 세션에 실제로 발급된 지연 로딩 대리 서버 이름(충돌 시 대체 이름 포함). */
  readonly serverName: string;
  /** 이 agy 세션에 실제로 허용·등록된 Fleet 소유 서버 이름 집합. */
  readonly admittedServers: ReadonlySet<string>;
  /** `server` 생략 호출 시 이 세션에 허용된 서버 중 도구 이름이 유일하게 속한 서버를 찾는다. */
  resolveUniqueServer(toolName: string): string | undefined;
}

export interface AntigravityLazyFleetMcp {
  readonly endpoints: readonly RuntimeMcpEndpoint[];
  readonly lazyMcp?: AntigravityLazyMcpBinding;
  dispose(): Promise<void>;
}

/**
 * 이 agy 세션에 실제 발급된 지연 로딩 대리 서버(`binding.serverName`)의 `use_tool` 호출만
 * 세션에 허용된 원본 Fleet 서버·도구 이름으로 변환한다.
 * 외부 동명 서버·비허용 서버 대상·Claude 경로는 거치지 않거나 원형 그대로 남는다.
 */
export function unwrapAntigravityLazyRuntimeEvent(
  event: RuntimeEvent,
  binding: AntigravityLazyMcpBinding,
): RuntimeEvent {
  if (event.kind !== "tool-start" && event.kind !== "history-tool") return event;
  const { tool } = event.call;
  if (tool.source !== "mcp" || tool.server !== binding.serverName || tool.name !== "use_tool") return event;
  if (!isPlainObject(event.input)) return event;
  // ACP는 도구로 보낸 인자와 별개인 표시용 toolSummary를 rawInput에 함께 돌려준다.
  const { toolSummary: _summary, ...callArgs } = event.input;
  const parsed = parseUseToolArgs(callArgs);
  if (!parsed.ok) return event;
  const { name, server: requestedServer, forwardedArgs } = parsed.value;
  if (!SAFE_SEGMENT.test(name)) return event;
  const server = requestedServer ?? binding.resolveUniqueServer(name);
  if (!server || !binding.admittedServers.has(server)) return event;
  return {
    ...event,
    call: { ...event.call, tool: { source: "mcp", server, name } },
    input: forwardedArgs,
  };
}

/**
 * 한 agy 세션의 사건 흐름에 `unwrapAntigravityLazyRuntimeEvent`를 적용하는 상태 있는 변환기.
 *
 * agy 1.5.27은 같은 이름 서버가 둘 이상 등록되면 먼저 등록된 쪽만 원래 이름을 쓰고, 나중 것에 `<이름>_<8자리 hex>`를 붙인다.
 * 홈 `mcp_config.json` 서버가 ACP로 넘긴 클라이언트 서버보다 먼저 등록된다(사전 점검 실측: 홈 `blender` + ACP `blender_9c96adbb`).
 * 그래서 이 세션에서 `<binding.serverName>_<8hex>` 서버가 한 번이라도 보이면, 원래 이름 `binding.serverName`은
 * 이 세션의 Fleet 대리 서버가 아니라 먼저 등록된 다른 서버(예: 사람 홈의 동명 서버)라는 뜻이다. 그때부터 원래 이름 호출도 풀지 않는다.
 * 접미사가 붙은 쪽은 Fleet 것일 가능성이 높지만 접미사 값을 Fleet이 계산할 수 없어 확정할 수 없으므로 풀지 않는다.
 */
export function createAntigravityLazyEventUnwrapper(binding: AntigravityLazyMcpBinding): (event: RuntimeEvent) => RuntimeEvent {
  const renamed = new RegExp(`^${escapeRegExp(binding.serverName)}_[0-9a-f]{8}$`);
  let shadowed = false;
  return (event) => {
    if (event.kind !== "tool-start" && event.kind !== "history-tool") return event;
    const { tool } = event.call;
    if (tool.source === "mcp" && renamed.test(tool.server)) shadowed = true;
    return shadowed ? event : unwrapAntigravityLazyRuntimeEvent(event, binding);
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * agy 세션에 이미 허용된 Fleet 소유 MCP 서버(`servedMcpServers` + `embeddedToolGroups`) 전체를
 * `find_tool`/`use_tool` 지연 로딩 대리 서버와 소수의 작은 직접 도구로 감싼다.
 *
 * - 소유 판별은 호출자가 분리해 넘긴 등록 출처(`servedMcpServers`·`embeddedToolGroups`)만 신뢰하며,
 *   서버명 접두사로 타사/홈 서버를 추정하거나 가로채지 않는다.
 * - 초기 조회가 일시 실패해도 허용된 서버를 영구 누락시키지 않고 다음 `find_tool`/`use_tool`에서 다시 조회한다.
 * - 원본 스키마·실행기·권한 재검사·승인 대기·취소 전파·무재실행 원칙을 그대로 보존한다.
 */
export async function createAntigravityLazyFleetMcp(
  options: CreateAntigravityLazyFleetMcpOptions,
): Promise<AntigravityLazyFleetMcp> {
  const served = options.servedMcpServers ?? [];
  const embedded = (options.embeddedToolGroups ?? []).filter((group) => group.tools.length > 0);
  if (served.length === 0 && embedded.length === 0) {
    return { endpoints: [], dispose: async () => undefined };
  }

  const controller = new AbortController();
  const lifetime = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let servedDispose: (() => Promise<void>) | null = null;
  let disposing: Promise<void> | null = null;
  const dispose = (): Promise<void> => disposing ??= (async () => {
    controller.abort();
    await servedDispose?.();
  })();

  try {
    const backends: FleetLazyBackend[] = [];
    const seen = new Set<string>();
    const pushBackend = (backend: FleetLazyBackend) => {
      if (seen.has(backend.name)) return;
      seen.add(backend.name);
      backends.push(backend);
    };

    const probedServed = await Promise.all(served.map((server) => createServedBackend(server, lifetime)));
    for (const backend of probedServed) {
      if (backend) pushBackend(backend);
    }
    for (const group of embedded) {
      pushBackend(createEmbeddedBackend(group, options.cwd, lifetime));
    }
    if (backends.length === 0) return { endpoints: [], dispose };

    const byServer = new Map(backends.map((backend) => [backend.name, backend] as const));
    const directToolsByServer = new Map<string, Set<string>>();
    for (const backend of backends) {
      const configured = DIRECT_TOOLS_BY_SERVER[backend.name];
      if (!configured) continue;
      const present = new Set(backend.initialTools.filter((tool) => configured.has(tool.name)).map((tool) => tool.name));
      if (present.size > 0) directToolsByServer.set(backend.name, present);
    }

    const serverNames = backends.map((backend) => backend.name);
    const lazyServerName = chooseLazyServerName(seen, options.reservedNames);
    const directEntries = [...directToolsByServer.entries()].flatMap(([serverName, names]) => [...names].map((name) => `${serverName}.${name}`));
    const groupsToServe: { readonly name: string; readonly tools: readonly ConsoleMcpTool[]; readonly instructions?: string; readonly rawArguments: true }[] = [];

    // 1. 역할 서버의 작은 직접 도구는 원본 서버 이름 그대로 최소 스키마만 노출한다.
    for (const [serverName, directNames] of directToolsByServer) {
      const backend = byServer.get(serverName)!;
      const directSpecs = backend.initialTools.filter((tool) => directNames.has(tool.name));
      if (directSpecs.length === 0) continue;
      const instructions = await backend.getInstructions(lifetime);
      groupsToServe.push({
        name: serverName,
        ...(instructions ? { instructions } : {}),
        rawArguments: true,
        tools: directSpecs.map((entry): ConsoleMcpTool => ({
          name: entry.name,
          description: entry.description,
          inputSchema: entry.inputSchema,
          execute: async (args, context) => {
            if (lifetime.aborted) return errorResult("Agent session is unavailable");
            if (!isPlainObject(args)) return jsonErrorResult({ error: "invalid_arguments", message: "Tool arguments must be an object." });
            return backend.callTool(entry.name, args, combineSignals(lifetime, context.signal), context.toolCallId);
          },
        })),
      });
    }

    // 2. Fleet 소유 서버 전체를 검색·실행하는 단일 지연 로딩 대리 서버(`fleet-tools`).
    const admittedListText = serverNames.join(", ");
    groupsToServe.push({
      name: lazyServerName,
      instructions: buildLazyServerInstructions(serverNames, directEntries),
      rawArguments: true,
      tools: [
        {
          name: "find_tool",
          description: `Discover Fleet tools admitted to this session (${admittedListText}). Returns exact server, tool name, description, and original inputSchema for use_tool. Small direct tools are also searchable here.`,
          inputSchema: FIND_TOOL_SCHEMA,
          execute: async (rawArgs, context) => {
            if (lifetime.aborted) return errorResult("Agent session is unavailable");
            const parsed = parseFindToolArgs(rawArgs);
            if (!parsed.ok) return jsonErrorResult(parsed.error);
            return executeFindTool(parsed.value, backends, byServer, directToolsByServer, combineSignals(lifetime, context.signal));
          },
        },
        {
          name: "use_tool",
          description: `Execute an admitted Fleet tool (${admittedListText}) discovered via find_tool. Pass exact server, name, and arguments object matching its inputSchema (or argumentsJson as a JSON object string if nested fields are dropped). Preserves original authorization, validation, and cancellation.`,
          inputSchema: USE_TOOL_SCHEMA,
          execute: async (rawArgs, context) => {
            if (lifetime.aborted) return errorResult("Agent session is unavailable");
            const parsed = parseUseToolArgs(rawArgs);
            if (!parsed.ok) return jsonErrorResult(parsed.error);
            return executeUseTool(parsed.value, backends, byServer, combineSignals(lifetime, context.signal), context.toolCallId);
          },
        },
      ],
    });

    const mounted = await serveToolGroups({
      transport: options.transport,
      groups: groupsToServe,
      label: options.label,
      cwd: options.cwd,
      signal: lifetime,
      inputSchema: "antigravity",
      abortOnCallDisconnect: true,
      ...(options.onFailure ? { onFailure: options.onFailure } : {}),
    });
    servedDispose = mounted.dispose;
    const endpoints: RuntimeMcpEndpoint[] = mounted.servers.map((server) => ({
      name: server.name,
      transport: "http",
      url: server.url,
      headers: { ...server.headers },
    }));
    const admittedServers = new Set(serverNames);
    const toolOwners = new Map<string, Set<string>>();
    for (const backend of backends) {
      for (const entry of backend.initialTools) {
        const owners = toolOwners.get(entry.name) ?? new Set<string>();
        owners.add(backend.name);
        toolOwners.set(entry.name, owners);
      }
    }
    const lazyMcp: AntigravityLazyMcpBinding = {
      serverName: lazyServerName,
      admittedServers,
      resolveUniqueServer(toolName: string) {
        const owners = toolOwners.get(toolName);
        if (owners?.size === 1) return [...owners][0];
        if (owners && owners.size > 1) return undefined;
        const fallback = UNIQUE_ROLE_TOOL_SERVER[toolName];
        return fallback && admittedServers.has(fallback) ? fallback : undefined;
      },
    };
    return { endpoints, lazyMcp, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

const FIND_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    query: { type: "string", description: "Optional keywords to match against server name, tool name, or description. Omit to list admitted Fleet tools." },
    server: { type: "string", description: "Optional exact Fleet server name to filter by." },
    name: { type: "string", description: "Optional exact tool name to fetch its full original inputSchema." },
    includeSchemas: { type: "boolean", description: "Set true to force full inputSchema output even when browsing all tools without filters." },
  },
  additionalProperties: false,
};

const USE_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    server: { type: "string", description: "Exact Fleet MCP server name from find_tool (optional only when name uniquely matches one admitted Fleet server)." },
    name: { type: "string", description: "Exact tool name from find_tool." },
    arguments: { type: "object", description: "Arguments object matching the tool's inputSchema from find_tool. Omit or pass {} when the tool takes no arguments." },
    argumentsJson: { type: "string", description: "Optional JSON-encoded object alternative to arguments for lossless nested parameters." },
  },
  required: ["name"],
  additionalProperties: false,
};

const FIND_TOOL_ALLOWED_KEYS = new Set(["query", "server", "name", "includeSchemas"]);
const USE_TOOL_ALLOWED_KEYS = new Set(["server", "name", "arguments", "argumentsJson"]);

interface FindToolArgs { readonly query?: string; readonly server?: string; readonly name?: string; readonly includeSchemas?: boolean }
interface UseToolArgs { readonly server?: string; readonly name: string; readonly forwardedArgs: Record<string, unknown>; readonly usedJson: boolean }

function parseFindToolArgs(raw: unknown): { readonly ok: true; readonly value: FindToolArgs } | { readonly ok: false; readonly error: Record<string, unknown> } {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (!isPlainObject(raw)) return { ok: false, error: { error: "invalid_arguments", message: "find_tool arguments must be an object." } };
  const unknown = Object.keys(raw).filter((key) => !FIND_TOOL_ALLOWED_KEYS.has(key));
  if (unknown.length > 0) return { ok: false, error: { error: "invalid_arguments", message: `Unknown field(s): ${unknown.join(", ")}.` } };
  const query = raw.query ?? undefined;
  const server = raw.server ?? undefined;
  const name = raw.name ?? undefined;
  const includeSchemas = raw.includeSchemas ?? undefined;
  if (query !== undefined && typeof query !== "string") return { ok: false, error: { error: "invalid_arguments", message: "query must be a string." } };
  if (server !== undefined && typeof server !== "string") return { ok: false, error: { error: "invalid_arguments", message: "server must be a string." } };
  if (name !== undefined && typeof name !== "string") return { ok: false, error: { error: "invalid_arguments", message: "name must be a string." } };
  if (includeSchemas !== undefined && typeof includeSchemas !== "boolean") return { ok: false, error: { error: "invalid_arguments", message: "includeSchemas must be a boolean." } };
  return {
    ok: true,
    value: {
      ...(query?.trim() ? { query: query.trim() } : {}),
      ...(server?.trim() ? { server: server.trim() } : {}),
      ...(name?.trim() ? { name: name.trim() } : {}),
      ...(includeSchemas !== undefined ? { includeSchemas } : {}),
    },
  };
}

function parseUseToolArgs(raw: unknown): { readonly ok: true; readonly value: UseToolArgs } | { readonly ok: false; readonly error: Record<string, unknown> } {
  if (!isPlainObject(raw)) return { ok: false, error: { error: "invalid_arguments", message: "use_tool arguments must be an object." } };
  const unknown = Object.keys(raw).filter((key) => !USE_TOOL_ALLOWED_KEYS.has(key));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: {
        error: "invalid_arguments",
        message: `Unknown top-level field(s): ${unknown.join(", ")}. Put tool parameters inside "arguments" (object) or "argumentsJson" (JSON object string).`,
      },
    };
  }
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return { ok: false, error: { error: "invalid_arguments", message: "name must be a non-empty string." } };
  const rawServer = raw.server ?? undefined;
  if (rawServer !== undefined && typeof rawServer !== "string") return { ok: false, error: { error: "invalid_arguments", message: "server must be a string." } };
  const server = rawServer?.trim() || undefined;

  const hasArguments = raw.arguments !== undefined && raw.arguments !== null;
  const hasArgumentsJson = raw.argumentsJson !== undefined && raw.argumentsJson !== null;
  if (hasArguments && !isPlainObject(raw.arguments)) {
    const hint = typeof raw.arguments === "string" ? ' Pass JSON strings in "argumentsJson" instead of "arguments".' : "";
    return { ok: false, error: { error: "invalid_arguments", message: `arguments must be a JSON object.${hint}` } };
  }
  if (hasArgumentsJson && typeof raw.argumentsJson !== "string") {
    return { ok: false, error: { error: "invalid_arguments", message: "argumentsJson must be a JSON string." } };
  }

  const objectArgs = hasArguments ? (raw.arguments as Record<string, unknown>) : undefined;
  const jsonText = hasArgumentsJson ? (raw.argumentsJson as string).trim() : "";
  if (jsonText && objectArgs && Object.keys(objectArgs).length > 0) {
    return { ok: false, error: { error: "invalid_arguments", message: "Pass either arguments or argumentsJson, not both." } };
  }

  if (jsonText) {
    let parsed: unknown;
    try { parsed = JSON.parse(jsonText); }
    catch { return { ok: false, error: { error: "invalid_arguments", message: "argumentsJson is not valid JSON." } }; }
    if (!isPlainObject(parsed)) return { ok: false, error: { error: "invalid_arguments", message: "argumentsJson must decode to a JSON object." } };
    return { ok: true, value: { ...(server ? { server } : {}), name, forwardedArgs: parsed, usedJson: true } };
  }
  return { ok: true, value: { ...(server ? { server } : {}), name, forwardedArgs: objectArgs ?? {}, usedJson: false } };
}

async function executeFindTool(
  args: FindToolArgs,
  backends: readonly FleetLazyBackend[],
  byServer: ReadonlyMap<string, FleetLazyBackend>,
  directToolsByServer: ReadonlyMap<string, ReadonlySet<string>>,
  signal?: AbortSignal,
): Promise<McpCallToolResult> {
  const admittedServers = backends.map((backend) => backend.name);
  if (args.server && !byServer.has(args.server)) {
    return jsonErrorResult({ error: "server_not_admitted", server: args.server, admittedServers, message: `Server "${args.server}" is not admitted to this session.` });
  }

  const targetBackends = args.server ? [byServer.get(args.server)!] : backends;
  const listed = await Promise.all(targetBackends.map(async (backend) => ({
    backend,
    outcome: await backend.listTools(signal),
    instructions: await backend.getInstructions(signal),
  })));
  const unavailableServers: { readonly server: string; readonly reason: string }[] = [];
  const allEntries: CatalogToolEntry[] = [];
  for (const { backend, outcome } of listed) {
    if (outcome.kind === "ok") allEntries.push(...outcome.tools);
    else unavailableServers.push({ server: backend.name, reason: outcome.kind });
  }

  let matched = allEntries;
  if (args.name) {
    const exact = args.name;
    matched = matched.filter((entry) => entry.name === exact || `${entry.server}.${entry.name}` === exact || `mcp__${entry.server}__${entry.name}` === exact);
  }
  if (args.query) matched = rankQueryMatches(matched, args.query);

  const narrowed = Boolean(args.query || args.server || args.name);
  const includeSchemas = args.includeSchemas ?? (narrowed || matched.length <= COMPACT_THRESHOLD);
  const matchedServerNames = new Set(matched.map((entry) => entry.server));
  const serverInstructions: Record<string, string> = {};
  for (const { backend, instructions } of listed) {
    if (instructions && (matchedServerNames.has(backend.name) || args.server === backend.name || !narrowed)) {
      serverInstructions[backend.name] = instructions;
    }
  }

  const tools = matched.map((entry) => ({
    server: entry.server,
    name: entry.name,
    description: entry.description,
    ...(directToolsByServer.get(entry.server)?.has(entry.name) ? { direct: true } : {}),
    ...(includeSchemas ? { inputSchema: entry.inputSchema } : { hasSchema: true }),
  }));

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        admittedServers,
        totalMatches: tools.length,
        schemasIncluded: includeSchemas,
        ...(Object.keys(serverInstructions).length > 0 ? { serverInstructions } : {}),
        ...(unavailableServers.length > 0 ? { unavailableServers } : {}),
        tools,
        ...(!includeSchemas && tools.length > 0
          ? { hint: "Call find_tool with server, name, query, or includeSchemas: true to inspect exact inputSchemas before calling use_tool." }
          : {}),
      }),
    }],
    isError: false,
  };
}

async function executeUseTool(
  args: UseToolArgs,
  backends: readonly FleetLazyBackend[],
  byServer: ReadonlyMap<string, FleetLazyBackend>,
  signal?: AbortSignal,
  toolCallId?: string,
): Promise<McpCallToolResult> {
  const admittedServers = backends.map((backend) => backend.name);
  let targetBackend: FleetLazyBackend;
  let targetEntry: CatalogToolEntry;

  if (args.server) {
    const backend = byServer.get(args.server);
    if (!backend) {
      return jsonErrorResult({ error: "server_not_admitted", server: args.server, name: args.name, admittedServers, message: `Server "${args.server}" is not admitted to this session.` });
    }
    const outcome = await backend.listTools(signal);
    if (outcome.kind === "unauthorized") {
      return jsonErrorResult({ error: "mcp_unauthorized", server: args.server, name: args.name, message: `Upstream Fleet MCP session for "${args.server}" is no longer authorized.` });
    }
    if (outcome.kind === "unavailable") {
      return jsonErrorResult({ error: "server_temporarily_unavailable", server: args.server, name: args.name, message: `Fleet server "${args.server}" is temporarily unavailable; retry find_tool/use_tool.` });
    }
    const found = outcome.tools.find((tool) => tool.name === args.name);
    if (!found) {
      return jsonErrorResult({ error: "tool_not_available", server: args.server, name: args.name, message: `Tool "${args.name}" is not available on "${args.server}" for this session.` });
    }
    targetBackend = backend;
    targetEntry = found;
  } else {
    const matches: { readonly backend: FleetLazyBackend; readonly entry: CatalogToolEntry }[] = [];
    const unavailable: string[] = [];
    await Promise.all(backends.map(async (backend) => {
      const outcome = await backend.listTools(signal);
      if (outcome.kind === "unavailable") { unavailable.push(backend.name); return; }
      if (outcome.kind !== "ok") return;
      const found = outcome.tools.find((tool) => tool.name === args.name);
      if (found) matches.push({ backend, entry: found });
    }));
    if (matches.length === 0) {
      if (unavailable.length > 0) {
        return jsonErrorResult({ error: "server_temporarily_unavailable", name: args.name, unavailableServers: unavailable, message: `Could not verify "${args.name}" because admitted Fleet server(s) were temporarily unavailable.` });
      }
      return jsonErrorResult({ error: "tool_not_available", name: args.name, admittedServers, message: `Tool "${args.name}" is not available in any Fleet server admitted to this session.` });
    }
    if (matches.length > 1 || unavailable.length > 0) {
      return jsonErrorResult({
        error: "ambiguous_tool",
        name: args.name,
        servers: matches.map((m) => m.backend.name),
        ...(unavailable.length > 0 ? { unavailableServers: unavailable } : {}),
        message: unavailable.length > 0
          ? `Cannot confirm that "${args.name}" is unique while admitted server(s) (${unavailable.join(", ")}) are temporarily unavailable; specify server explicitly.`
          : `Tool "${args.name}" exists on multiple servers; specify server explicitly.`,
      });
    }
    targetBackend = matches[0]!.backend;
    targetEntry = matches[0]!.entry;
  }

  const result = await targetBackend.callTool(args.name, args.forwardedArgs, signal, toolCallId);
  if (
    result.isError
    && !args.usedJson
    && Object.keys(args.forwardedArgs).length === 0
    && hasRequiredFields(targetEntry.inputSchema)
    && isArgumentValidationFailure(result)
  ) {
    return { ...result, content: [...result.content, { type: "text", text: EMPTY_ARGS_LOSS_HINT }] };
  }
  return result;
}

const VALIDATION_ERROR_CODES = new Set([
  "Invalid MCP arguments",
  "invalid_arguments",
  "browser_arguments_invalid",
  "invalid_params",
]);

function isArgumentValidationFailure(result: McpCallToolResult): boolean {
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") return false;
  const text = first.text.trim();
  if (text === "Computer Use arguments invalid" || text.startsWith("error invalid_params:")) return true;
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) && typeof parsed.error === "string" && VALIDATION_ERROR_CODES.has(parsed.error);
  } catch {
    return false;
  }
}

function hasRequiredFields(schema: Record<string, unknown>): boolean {
  return Array.isArray(schema.required) && schema.required.some((item) => typeof item === "string" && item.length > 0);
}

function rankQueryMatches(entries: readonly CatalogToolEntry[], rawQuery: string): CatalogToolEntry[] {
  const lowered = rawQuery.trim().toLowerCase();
  const tokens = lowered.split(/[\s,/|]+/).filter(Boolean);
  if (tokens.length === 0) return [...entries];

  const exactMatches: CatalogToolEntry[] = [];
  const allTokenMatches: { readonly entry: CatalogToolEntry; readonly score: number }[] = [];
  const anyTokenMatches: { readonly entry: CatalogToolEntry; readonly score: number }[] = [];

  for (const entry of entries) {
    const serverLower = entry.server.toLowerCase();
    const nameLower = entry.name.toLowerCase();
    const descLower = entry.description.toLowerCase();
    if (nameLower === lowered || `${serverLower}.${nameLower}` === lowered || `mcp__${serverLower}__${nameLower}` === lowered || serverLower === lowered) {
      exactMatches.push(entry);
      continue;
    }
    const haystack = `${serverLower} ${nameLower} ${descLower}`;
    let matchedCount = 0;
    let score = 0;
    for (const token of tokens) {
      if (nameLower === token) { matchedCount += 1; score += 100; }
      else if (nameLower.includes(token)) { matchedCount += 1; score += 40; }
      else if (serverLower === token || serverLower.includes(token)) { matchedCount += 1; score += 25; }
      else if (haystack.includes(token)) { matchedCount += 1; score += 10; }
    }
    if (matchedCount === tokens.length) allTokenMatches.push({ entry, score });
    else if (matchedCount > 0 && tokens.length > 1) anyTokenMatches.push({ entry, score: matchedCount * 1000 + score });
  }

  allTokenMatches.sort((a, b) => b.score - a.score);
  if (exactMatches.length > 0 || allTokenMatches.length > 0) return [...exactMatches, ...allTokenMatches.map((item) => item.entry)];
  anyTokenMatches.sort((a, b) => b.score - a.score);
  return anyTokenMatches.map((item) => item.entry);
}

async function createServedBackend(server: ClaudeGatewayServedMcpServer, lifetime: AbortSignal): Promise<FleetLazyBackend | null> {
  const parsedUrl = parseLoopbackHttpUrl(server.url);
  if (!parsedUrl) return null;
  const headers = Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value]));
  let initialized = false;
  let cachedInstructions: string | undefined;

  const ensureInstructions = async (signal?: AbortSignal): Promise<string | undefined> => {
    if (initialized) return cachedInstructions;
    const init = await postLoopbackJsonRpc(parsedUrl, headers, {
      jsonrpc: "2.0", id: `init-${randomUUID()}`, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fleet-agy-lazy-mcp", version: "1.0.0" } },
    }, PROBE_TIMEOUT_MS, combineSignals(lifetime, signal));
    if (init.ok) {
      initialized = true;
      if (isPlainObject(init.result) && typeof init.result.instructions === "string" && init.result.instructions.trim()) {
        cachedInstructions = init.result.instructions;
      }
    }
    return cachedInstructions;
  };

  const [, initialOutcome] = await Promise.all([
    ensureInstructions(lifetime),
    fetchUpstreamTools(parsedUrl, headers, server.name, lifetime),
  ]);
  if (initialOutcome.kind === "unauthorized") return null;
  if (initialOutcome.kind === "unavailable") {
    console.warn(`[antigravity-lazy-mcp] Initial probe for Fleet server "${server.name}" failed; keeping server registered for retry on find_tool/use_tool`);
  }
  const initialTools = initialOutcome.kind === "ok" ? initialOutcome.tools : [];

  return {
    name: server.name,
    initialTools,
    getInstructions: ensureInstructions,
    listTools: (signal) => fetchUpstreamTools(parsedUrl, headers, server.name, combineSignals(lifetime, signal)),
    callTool: async (name, args, signal) => {
      const effectiveSignal = combineSignals(lifetime, signal);
      if (effectiveSignal?.aborted) return jsonErrorResult({ error: "tool_call_cancelled", message: "The tool call was cancelled." });
      // 재시도하지 않는다 — 한 번 보낸 tools/call 의 중복 실행을 막는다.
      const response = await postLoopbackJsonRpc(parsedUrl, headers, {
        jsonrpc: "2.0", id: `call-${randomUUID()}`, method: "tools/call", params: { name, arguments: args },
      }, CALL_TIMEOUT_MS, effectiveSignal);
      if (response.cancelled) return jsonErrorResult({ error: "tool_call_cancelled", message: "The tool call was cancelled." });
      if (!response.ok) {
        if (response.rpcError) return jsonErrorResult({ error: "mcp_rpc_error", code: response.rpcError.code, message: response.rpcError.message });
        if (response.status === 401) return jsonErrorResult({ error: "mcp_unauthorized", message: "Upstream Fleet MCP session is no longer authorized." });
        return errorResult(DELIVERY_FAILED_TEXT);
      }
      return normalizeMcpCallResult(response.result);
    },
  };
}

async function fetchUpstreamTools(
  url: URL,
  headers: Readonly<Record<string, string>>,
  serverName: string,
  signal?: AbortSignal,
): Promise<ListToolsOutcome> {
  const response = await postLoopbackJsonRpc(url, headers, {
    jsonrpc: "2.0", id: `list-${randomUUID()}`, method: "tools/list", params: {},
  }, PROBE_TIMEOUT_MS, signal);
  if (!response.ok) return response.status === 401 ? { kind: "unauthorized" } : { kind: "unavailable" };
  if (!isPlainObject(response.result) || !Array.isArray(response.result.tools)) return { kind: "unavailable" };
  const tools: CatalogToolEntry[] = [];
  for (const raw of response.result.tools) {
    if (!isPlainObject(raw) || typeof raw.name !== "string" || !raw.name) continue;
    tools.push({
      server: serverName,
      name: raw.name,
      description: typeof raw.description === "string" ? raw.description : "",
      inputSchema: isPlainObject(raw.inputSchema) ? raw.inputSchema : { type: "object", properties: {} },
    });
  }
  return { kind: "ok", tools };
}

function createEmbeddedBackend(group: AgentToolGroup, cwd: string, lifetime: AbortSignal): FleetLazyBackend {
  const compiled = new Map<string, { readonly tool: ConsoleMcpTool; readonly schema: z.ZodType; readonly entry: CatalogToolEntry }>();
  const initialTools: CatalogToolEntry[] = [];
  for (const tool of group.tools) {
    const schema = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
    const entry: CatalogToolEntry = {
      server: group.name,
      name: tool.name,
      description: tool.description,
      inputSchema: convertToolSchema(tool.antigravityInputSchema ?? tool.inputSchema),
    };
    compiled.set(tool.name, { tool, schema, entry });
    initialTools.push(entry);
  }
  return {
    name: group.name,
    initialTools,
    getInstructions: async () => group.instructions,
    listTools: async () => (lifetime.aborted ? { kind: "unauthorized" } : { kind: "ok", tools: initialTools }),
    callTool: async (name, args, signal, toolCallId) => {
      const effectiveSignal = combineSignals(lifetime, signal);
      if (effectiveSignal?.aborted) return errorResult("Agent session is unavailable");
      const found = compiled.get(name);
      if (!found) return jsonErrorResult({ error: "tool_not_available", server: group.name, name });
      const parsed = found.schema.safeParse(args);
      if (!parsed.success) return jsonErrorResult({ error: "Invalid MCP arguments", issues: inputIssues(parsed.error.issues) });
      const raw = await found.tool.execute(parsed.data, { cwd, signal: effectiveSignal ?? lifetime, ...(toolCallId ? { toolCallId } : {}) });
      return normalizeMcpCallResult(raw);
    },
  };
}

function chooseLazyServerName(fleetNames: ReadonlySet<string>, reserved?: ReadonlySet<string>): string {
  const taken = (candidate: string) => fleetNames.has(candidate) || reserved?.has(candidate) === true;
  if (!taken(FLEET_LAZY_MCP_SERVER)) return FLEET_LAZY_MCP_SERVER;
  if (!taken(FLEET_LAZY_MCP_SERVER_FALLBACK)) return FLEET_LAZY_MCP_SERVER_FALLBACK;
  return `${FLEET_LAZY_MCP_SERVER_FALLBACK}-${randomUUID().slice(0, 6)}`;
}

function buildLazyServerInstructions(serverNames: readonly string[], directTools: readonly string[]): string {
  const parts = [
    `Fleet tools admitted to this session are provided through find_tool and use_tool across: ${serverNames.join(", ")}.`,
    "Call find_tool to search or inspect exact original inputSchemas (including direct tools), then call use_tool with server, name, and arguments matching that schema (or argumentsJson as a JSON object string).",
  ];
  if (directTools.length > 0) parts.push(`Frequently used small tools also exposed directly: ${directTools.join(", ")}.`);
  return parts.join(" ");
}

function parseLoopbackHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) ? parsed : null;
  } catch { return null; }
}

interface JsonRpcCallOutcome {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly status?: number;
  readonly cancelled?: boolean;
  readonly rpcError?: { readonly code: number; readonly message: string };
}

function postLoopbackJsonRpc(
  url: URL,
  headers: Readonly<Record<string, string>>,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<JsonRpcCallOutcome> {
  if (signal?.aborted) return Promise.resolve({ ok: false, cancelled: true });
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  return new Promise<JsonRpcCallOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: JsonRpcCallOutcome) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const req = http.request({
      protocol: url.protocol, hostname: url.hostname, port: url.port ? Number(url.port) : 80,
      path: `${url.pathname}${url.search}`, method: "POST",
      headers: { ...headers, "Content-Type": "application/json", "Content-Length": String(body.byteLength) },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) { finish({ ok: false, status }); return; }
        try {
          const decoded = JSON.parse(Buffer.concat(chunks).toString("utf8").trim()) as {
            readonly result?: unknown;
            readonly error?: { readonly code?: unknown; readonly message?: unknown };
          };
          if (decoded.error && typeof decoded.error === "object") {
            finish({ ok: false, status, rpcError: { code: typeof decoded.error.code === "number" ? decoded.error.code : -32000, message: typeof decoded.error.message === "string" ? decoded.error.message : "MCP error" } });
            return;
          }
          finish({ ok: true, status, result: decoded.result });
        } catch { finish({ ok: false, status }); }
      });
      res.on("error", () => finish({ ok: false, ...(signal?.aborted ? { cancelled: true } : {}) }));
    });
    const onAbort = () => { req.destroy(); finish({ ok: false, cancelled: true }); };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => { req.destroy(); finish({ ok: false }); });
    req.on("error", () => finish({ ok: false, ...(signal?.aborted ? { cancelled: true } : {}) }));
    req.end(body);
  });
}

function normalizeMcpCallResult(raw: unknown): McpCallToolResult {
  if (isPlainObject(raw) && Array.isArray(raw.content)) {
    return { ...raw, content: raw.content as McpCallToolResult["content"], isError: raw.isError === true } as McpCallToolResult;
  }
  if (typeof raw === "string") return { content: [{ type: "text", text: raw }], isError: false };
  return { content: [{ type: "text", text: JSON.stringify(raw ?? {}) }], isError: false };
}

function combineSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (a && b) return AbortSignal.any([a, b]);
  return a ?? b;
}

function errorResult(text: string): McpCallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function jsonErrorResult(payload: Record<string, unknown>): McpCallToolResult {
  return errorResult(JSON.stringify(payload));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
