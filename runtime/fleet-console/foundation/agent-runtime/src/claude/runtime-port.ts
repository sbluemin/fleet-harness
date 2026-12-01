import { randomUUID } from "node:crypto";
import {
  checkRuntimeOpen, checkRuntimeTurn, RuntimeError,
  type RuntimeCapabilities, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure, type RuntimeInput,
  type RuntimeMcpLease, type RuntimeOpenRequest, type RuntimePermissionDecision, type RuntimePort, type RuntimeSession,
  type RuntimeTool, type RuntimeTurn, type RuntimeTurnResult,
} from "../canonical/index.js";
import { assertInternalMcpTokensNotShared } from "../mcp/served/external-catalog.js";
import {
  CLAUDE_GATEWAY_EFFORTS, type ClaudeGatewayEffort, type ClaudeGatewayExternalMcpServer, type ClaudeGatewayInput,
  type ClaudeGatewayMessage, type ClaudeGatewayRun, type ClaudeGatewaySdkOptions, type ClaudeGatewayServedMcpServer,
  type ClaudeGatewaySession, type ClaudeGatewaySessionRequest, type ClaudeGatewayToolPermission,
} from "./contracts.js";
import { createClaudeExecutionEventDecoder, type ClaudeExecutionEvent } from "./execution-events.js";
import { assertClaudeGatewayInput } from "./input.js";
import { createClaudeResidentLoop, HELD_RESULT_MS, type ClaudeResidentEvent, type ClaudeResidentLoopOptions } from "./resident-loop.js";
import { createClaudeGatewaySdk } from "./sdk.js";

/** Claude-only controls for product compatibility. These operate on the adapter's existing child. */
export type ClaudeRuntimeControl = Pick<ClaudeGatewaySession, "supportedAgents" | "reloadSkills" | "backgroundTasks" | "getContextUsage">;
export interface ClaudeRuntimeOptions {
  readonly execution: "resident" | "resident-loop" | "one-shot";
  readonly sdkOptions: ClaudeGatewaySdkOptions;
  readonly createSdk?: typeof createClaudeGatewaySdk;
  readonly sessionOptions?: Omit<ClaudeGatewaySessionRequest,
    "model" | "effort" | "cwd" | "additionalDirectories" | "resume" | "sessionId" | "forkSession" | "abortController">;
  readonly compatibility?: {
    /** Server-only ordered observer, before canonical projection. Return false to close this connection. */
    readonly onMessage?: (message: ClaudeGatewayMessage) => void | boolean | Promise<void | boolean>;
    /** Runs before the adapter reads the first message. When onMessage owns the ledger, only drain common turn events. */
    readonly onControl?: (control: ClaudeRuntimeControl) => void;
  };
  /** Defaults to draining the judge stream and preserving its conversation. Execution callers can settle at result. */
  readonly oneShot?: { readonly continuation?: "conversation" | "new"; readonly settlement?: "result" | "result-required"; readonly watchdogMs?: number };
  readonly resident?: Pick<ClaudeResidentLoopOptions, "stateFile" | "settlement"> & {
    /** Legacy execution observer, not a second owner of turn settlement. */
    readonly onEvent?: (event: ClaudeResidentEvent) => void;
    /** The detailed Claude context view, without opening a child solely to read it. */
    readonly onControl?: (control: Pick<ClaudeRuntimeControl, "getContextUsage">) => void;
  };
}

const START_FAILURE: RuntimeFailure = { code: "failed", message: "Claude runtime could not start" };
const TURN_FAILURE: RuntimeFailure = { code: "failed", message: "Claude turn failed" };
const INCOMPLETE: RuntimeFailure = { code: "incomplete", message: "Claude returned no turn result" };
const CANCELLED: RuntimeTurnResult = { status: "cancelled" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICY_FAILURE = () => new RuntimeError("policy-unavailable", "Claude cannot enforce the requested policy");
const MCP_FAILURE = () => new RuntimeError("mcp-unavailable", "Claude could not bind the requested MCP servers");
const INVALID_EFFORT = () => new RuntimeError("invalid-request", "Unsupported Claude effort");

function effort(value: string): ClaudeGatewayEffort {
  if (CLAUDE_GATEWAY_EFFORTS.includes(value as ClaudeGatewayEffort)) return value as ClaudeGatewayEffort;
  throw INVALID_EFFORT();
}
function input(value: RuntimeInput["content"]): ClaudeGatewayInput {
  const result: ClaudeGatewayInput = typeof value === "string" ? value : value.map(block =>
    block.kind === "text" ? { type: "text", text: block.text } : {
      type: "image", source: { type: "base64", media_type: block.mediaType, data: block.base64 },
    });
  try { assertClaudeGatewayInput(result); }
  catch { throw new RuntimeError("invalid-request", "Invalid Claude input"); }
  return result;
}
function classifyTool(name: string, servers: readonly string[]): RuntimeTool {
  const server = servers.find(candidate => name.startsWith(`mcp__${candidate}__`));
  return server === undefined ? { source: "builtin", name } : { source: "mcp", server, name: name.slice(server.length + 7) };
}
function context(usage: Awaited<ReturnType<ClaudeGatewaySession["getContextUsage"]>>): RuntimeContextUsage | undefined {
  if (!usage) return undefined;
  return {
    usedTokens: usage.total, windowTokens: usage.max, compactAtTokens: usage.compactAt,
    breakdown: usage.categories.map(row => ({ label: row.name, tokens: row.tokens, deferred: row.deferred })),
  };
}

function turnResult(decoded: Extract<ClaudeExecutionEvent, { kind: "result" }>, message?: ClaudeGatewayMessage): RuntimeTurnResult {
  const durationMs = message?.duration_ms;
  const extras = { ...(typeof durationMs === "number" ? { durationMs } : {}), ...(decoded.usage ? { usage: decoded.usage } : {}) };
  if (decoded.isError || (message?.subtype !== undefined && message.subtype !== "success")) {
    const code = decoded.source === "incomplete" || decoded.source === "watchdog" ? "incomplete"
      : decoded.detail === "authentication_failed" ? "authentication-required" : decoded.detail === "rate_limit" ? "rate-limited" : "failed";
    return { ...extras, status: "failed", failure: { code, message: TURN_FAILURE.message } };
  }
  return { ...extras, status: "success", ...(decoded.detail === undefined ? {} : { answer: decoded.detail }),
    ...(message?.structured_output === undefined ? {} : { structuredOutput: message.structured_output }) };
}

type Unsequenced<T = RuntimeEvent> = T extends RuntimeEvent ? Omit<T, "sequence"> : never;
function eventStream() {
  let sequence = 0;
  let ended = false;
  const backlog: RuntimeEvent[] = [];
  let consumed = false;
  let wake: (() => void) | undefined;
  return {
    emit(event: Unsequenced) {
      if (ended) return;
      backlog.push({ ...event, sequence: ++sequence });
      if (event.kind === "session-ended") ended = true;
      wake?.();
    },
    events: { async *[Symbol.asyncIterator]() {
      if (consumed) throw new RuntimeError("invalid-request", "The runtime stream already has a consumer");
      consumed = true;
      while (!ended || backlog.length) {
        const next = backlog.shift();
        if (next) yield next;
        else await new Promise<void>(resolve => { wake = resolve; }).finally(() => { wake = undefined; });
      }
    } },
  };
}

export function createClaudeRuntimePort(options: ClaudeRuntimeOptions): RuntimePort {
  const oneShot = options.execution === "one-shot";
  const legacyResident = options.execution === "resident-loop";
  const capabilities: RuntimeCapabilities = Object.freeze({
    load: "unsupported", resume: "supported", "assign-session-id": "supported", "replace-instructions": "supported",
    "image-input": "supported", "no-tools": "supported",
    "mcp-stdio": options.execution === "resident" ? "supported" : "unsupported",
    "mcp-http": options.execution === "resident" ? "supported" : "unsupported",
    "context-breakdown": "supported", "compact-events": "supported",
    ...(oneShot ? { "structured-output": "supported" as const, "turn-limit": "supported" as const, "budget-limit": "supported" as const }
      : { steer: "supported" as const, ...(!legacyResident ? {
        "change-model": "supported" as const, "change-effort": "supported" as const, "command-catalog": "supported" as const,
        tasks: "supported" as const, "stop-task": "supported" as const,
      } : {}) }),
  });
  return { id: "claude", capabilities, async open(request) {
    checkRuntimeOpen("claude", capabilities, request);
    // One-shot and legacy resident-loop create new children behind the connection façade.
    // Only a direct resident child can guarantee one fresh Fleet lease per physical connection.
    if (options.execution !== "resident" && request.mcp) throw MCP_FAILURE();
    if (legacyResident && !options.resident) throw new RuntimeError("invalid-request", "Claude resident state file is required");
    return openClaudeRuntime(options, request, capabilities);
  } };
}

async function openClaudeRuntime(options: ClaudeRuntimeOptions, request: RuntimeOpenRequest, capabilities: RuntimeCapabilities): Promise<RuntimeSession> {
  const lifecycle = new AbortController();
  const openingSignal = request.signal ?? new AbortController().signal;
  if (openingSignal.aborted) throw new RuntimeError("cancelled");
  const legacy = options.sessionOptions;
  const policy = request.policy;
  const noTools = policy?.tools?.mode === "none";
  const allowed = policy?.tools?.mode === "restrict" ? policy.tools.allowBuiltins : undefined;
  const guard = policy?.beforeTool;
  if (guard && (!guard.tools?.length || guard.tools.some(tool => tool.source !== "builtin" || (tool.name !== "Agent" && tool.name !== "Task")))) {
    throw POLICY_FAILURE(); // The existing SDK hook only covers Agent/Task.
  }
  if (noTools && (Object.keys(legacy?.mcpServers ?? {}).length || legacy?.servedMcpServers?.length ||
      Object.keys(legacy?.externalMcpServers ?? {}).length || legacy?.plugins?.length || legacy?.canUseTool ||
      Object.keys(options.sdkOptions.agents ?? {}).length)) throw POLICY_FAILURE();
  if (allowed && (legacy?.servedMcpServers?.length || Object.keys(legacy?.externalMcpServers ?? {}).length ||
      legacy?.plugins?.length || request.mcp || (options.sdkOptions.allowAmbientMcpServers && policy?.ambientMcp !== "deny"))) throw POLICY_FAILURE();

  const coordinate = request.origin.mode === "new" ? request.origin.requestedId : request.origin.session;
  if (coordinate && !UUID.test(coordinate.id)) throw new RuntimeError("invalid-request", "Invalid Claude session coordinate");
  let id = coordinate ?? { runtime: "claude" as const, id: randomUUID() };
  const selectedEffort = request.effort == null ? undefined : effort(request.effort);
  const stream = eventStream();
  const emit = stream.emit;
  let lease: RuntimeMcpLease | undefined;
  const served = [...(legacy?.servedMcpServers ?? [])];
  const external = { ...legacy?.externalMcpServers };
  if (request.mcp) {
    try {
      lease = await request.mcp.bind({ runtime: "claude", origin: request.origin, signal: openingSignal });
      for (const endpoint of lease.endpoints) {
        if (endpoint.transport === "http") {
          if (served.some(server => server.name === endpoint.name)) throw MCP_FAILURE();
          served.push({ name: endpoint.name, url: endpoint.url,
            ...(endpoint.headers ? { headers: Object.entries(endpoint.headers).map(([name, value]) => ({ name, value })) } : {}) });
        } else {
          if (Object.hasOwn(external, endpoint.name) || endpoint.name === "__proto__") throw MCP_FAILURE();
          const { name, transport: _transport, ...stdio } = endpoint;
          external[name] = { ...stdio, type: "stdio" };
        }
      }
      assertMcpBinding(served, external, Object.keys(legacy?.mcpServers ?? {}));
    } catch {
      await Promise.resolve().then(() => lease?.release()).catch(() => undefined);
      throw MCP_FAILURE();
    }
  }
  const servers = [...served.map(server => server.name), ...Object.keys(external), ...Object.keys(legacy?.mcpServers ?? {})].sort((a, b) => b.length - a.length);
  const hooks = options.sdkOptions.hooks;
  let child: ClaudeGatewaySession | undefined;
  let resident: ReturnType<typeof createClaudeResidentLoop> | undefined;
  let closing: Promise<void> | undefined;
  type ActiveTurn = {
    turn: RuntimeTurn; controller: AbortController; done: Promise<void>; finish: () => void;
    decoder: ReturnType<typeof createClaudeExecutionEventDecoder>; pending: Map<string, string>; tools: Set<string>;
    started: boolean; run?: ClaudeGatewayRun; result?: RuntimeTurnResult; settling?: Promise<void>;
    heldTimer?: ReturnType<typeof setTimeout>; authorityCleanup?: Promise<void>;
  };
  let active: ActiveTurn | undefined;
  const seenInputs = new Set<string>();
  const permissions = new Map<string, (answer: RuntimePermissionDecision | null) => void>();
  let childCost = 0;
  const makeSdk = options.createSdk ?? createClaudeGatewaySdk;
  let sdk: Awaited<ReturnType<typeof createClaudeGatewaySdk>> | undefined;

  function connectionOptions(): ClaudeGatewaySessionRequest {
    const base: ClaudeGatewaySessionRequest = {
      ...legacy, model: request.model.id, cwd: request.cwd,
      ...(request.additionalRoots === undefined ? {} : { additionalDirectories: request.additionalRoots }),
      ...(request.title === undefined ? {} : { sessionName: request.title }),
      ...(selectedEffort === undefined ? {} : { effort: selectedEffort }),
      ...(request.instructions === undefined ? {} : { systemPrompt: request.instructions }),
      ...(served.length ? { servedMcpServers: served } : {}),
      ...(Object.keys(external).length ? { externalMcpServers: external } : {}),
      ...(policy?.tools?.mode === "restrict" && policy.tools.denyBuiltins !== undefined ? {
        disallowedTools: [...new Set([...(legacy?.disallowedTools ?? []), ...policy.tools.denyBuiltins])],
      } : {}),
      ...(allowed ? { tools: legacy?.tools?.filter(tool => allowed.includes(tool)) ?? allowed } : {}),
      ...(noTools ? { tools: [], permissionMode: "dontAsk" } : {}),
      ...(!noTools && !legacy?.canUseTool && options.execution === "resident" ? { canUseTool: askPermission } : {}),
    };
    return base;
  }

  async function askPermission(name: string, payload: Readonly<Record<string, unknown>>,
    { toolUseId, signal }: { toolUseId: string; signal: AbortSignal }): Promise<ClaudeGatewayToolPermission> {
    const turn = active;
    if (!turn || signal.aborted || turn.controller.signal.aborted) return { behavior: "deny", message: "Turn ended" };
    startInput(turn, turn.turn.id);
    const id = randomUUID();
    const decision = await new Promise<RuntimePermissionDecision | null>((resolve) => {
      const finish = (answer: RuntimePermissionDecision | null) => {
        if (!permissions.delete(id)) return;
        signal.removeEventListener("abort", onAbort);
        emit({ kind: "permission-ended", turnId: turn.turn.id, requestId: id, outcome: answer ? "answered" : "cancelled" });
        resolve(answer);
      };
      const onAbort = () => finish(null);
      permissions.set(id, finish);
      signal.addEventListener("abort", onAbort, { once: true });
      emit({ kind: "permission-requested", turnId: turn.turn.id, request: { id, call: { id: toolUseId, tool: classifyTool(name, servers) }, input: payload } });
    });
    return decision?.decision === "allow-once" ? { behavior: "allow" } : { behavior: "deny", message: decision?.reason ?? "Permission denied" };
  }

  async function createOwnedSdk() {
    return makeSdk({
      ...options.sdkOptions,
      ...(policy?.settings === "isolated" || noTools ? { settingSources: [] } : {}),
      ...(policy?.ambientMcp === "deny" || request.mcp || noTools ? { allowAmbientMcpServers: false } : {}),
      ...((options.execution !== "one-shot" || hooks || guard) ? { hooks: {
        ...hooks,
        observeCwd(observation) { emit({ kind: "cwd", cwd: observation.cwd }); hooks?.observeCwd?.(observation); },
        compact(event) {
          if (event.phase === "pre") emit({ kind: "compaction", phase: "started", ...(event.trigger === "auto" || event.trigger === "manual" ? { trigger: event.trigger } : {}) });
          hooks?.compact?.(event);
        },
        ...(guard && { async preToolUse(event) {
          if (guard.tools?.some(tool => tool.name === event.toolName)) {
            const decision = await guard.decide({ id: event.toolUseId, tool: { source: "builtin", name: event.toolName }, input: event.toolInput }, active?.controller.signal ?? lifecycle.signal);
            if (decision?.decision !== "allow-once") return { denyReason: decision?.decision === "deny" ? decision.reason ?? "Tool blocked by policy" : "Tool blocked by policy" };
          }
          return hooks?.preToolUse?.(event);
        } }),
      } } : {}),
    });
  }

  function startInput(turn: NonNullable<typeof active>, inputId: string) {
    if (inputId === turn.turn.id) {
      if (turn.started) return;
      turn.started = true;
    }
    emit({ kind: "input-started", turnId: turn.turn.id, inputId });
  }

  function cancelTurnAuthority(turn: ActiveTurn): Promise<void> {
    return turn.authorityCleanup ??= Promise.resolve().then(() => lease?.cancelPending()).catch(() => undefined);
  }

  async function endTurn(turn: ActiveTurn, result: RuntimeTurnResult): Promise<void> {
    if (turn.settling) return turn.settling;
    turn.settling = (async () => {
      if (turn.heldTimer !== undefined) clearTimeout(turn.heldTimer);
      for (const finish of permissions.values()) finish(null);
      if (lease) await cancelTurnAuthority(turn);
      if (!turn.started) emit({ kind: "input-cancelled", turnId: turn.turn.id, inputId: turn.turn.id });
      for (const id of turn.pending.values()) {
        if (id !== turn.turn.id) emit({ kind: "input-cancelled", turnId: turn.turn.id, inputId: id });
      }
      turn.pending.clear();
      emit({ kind: "turn-ended", turnId: turn.turn.id, result });
      if (active === turn) active = undefined;
      turn.finish();
    })();
    return turn.settling;
  }

  async function close(failure?: RuntimeFailure): Promise<void> {
    closing ??= (async () => {
      lifecycle.abort();
      const turn = active;
      if (turn) turn.controller.abort();
      try { child?.close(); } catch { /* SDK dispose is still required. */ }
      try { turn?.run?.close(); } catch { /* SDK dispose is still required. */ }
      if (turn) await endTurn(turn, failure ? { status: "failed", failure } : CANCELLED);
      await resident?.dispose().catch(() => undefined);
      await sdk?.dispose().catch(() => undefined);
      await Promise.resolve().then(() => lease?.release()).catch(() => undefined);
      emit({ kind: "session-ended", ...(failure ? { failure } : {}) });
    })();
    return closing;
  }

  function decode(event: ClaudeExecutionEvent, turn: typeof active, message?: ClaudeGatewayMessage): void {
    if (event.kind === "compacted") {
      emit({ kind: "compaction", phase: "completed", trigger: event.trigger, beforeTokens: event.preTokens,
        ...(event.postTokens === undefined ? {} : { afterTokens: event.postTokens }) });
    } else if (event.kind === "compact-failed") emit({ kind: "compaction", phase: "failed" });
    else if (turn && !turn.settling) {
      const turnId = turn.turn.id;
      const parent = typeof message?.parent_tool_use_id === "string" ? message.parent_tool_use_id : undefined;
      switch (event.kind) {
        case "text": case "thinking":
          startInput(turn, turnId);
          emit({ kind: event.kind, turnId, text: event.text, ...(parent ? { parentToolCallId: parent } : {}) });
          break;
        case "tool-start":
          startInput(turn, turnId);
          if (!event.id || turn.tools.has(event.id)) break;
          turn.tools.add(event.id);
          emit({ kind: "tool-start", turnId, call: { id: event.id, tool: classifyTool(event.name, servers), ...(parent ? { parentToolCallId: parent } : {}) }, input: event.input });
          break;
        case "tool-end": {
          if (!event.id || !turn.tools.delete(event.id)) break;
          const content = (message?.message as { content?: readonly { tool_use_id?: string; content?: unknown }[] } | undefined)?.content;
          const output = Array.isArray(content) ? content.find(block => block?.tool_use_id === event.id)?.content : undefined;
          emit({ kind: "tool-end", turnId, callId: event.id, status: event.isError ? "failed" : "success", ...(output === undefined ? {} : { output }) });
          break;
        }
        case "result": {
          if (parent) break;
          if (event.usage?.contextTokens !== undefined) emit({ kind: "context", usage: { usedTokens: event.usage.contextTokens } });
          let result = turnResult(event, message);
          const cost = result.usage?.costUsd;
          if (child && cost !== undefined && result.usage) {
            result = { ...result, usage: { ...result.usage, costUsd: Math.max(0, cost - childCost) } };
            childCost = Math.max(cost, childCost);
          }
          if (result.status === "success") startInput(turn, turnId);
          if (turn.turn.output && result.status === "success" && result.structuredOutput === undefined) {
            result = { status: "failed", failure: { code: "incomplete", message: "Routing model returned no structured result" } };
          }
          turn.result = turn.controller.signal.aborted ? CANCELLED : result;
          break;
        }
      }
    }
  }

  async function observe(message: ClaudeGatewayMessage, turn: typeof active): Promise<void> {
    if (closing) return;
    if (await options.compatibility?.onMessage?.(message) === false) {
      await close({ code: "disconnected", message: "Claude session rejected by its host" });
      return;
    }
    if (closing) return;
    if (message.type === "command_lifecycle" && turn) {
      const key = message.command_uuid;
      const id = typeof key === "string" && turn.pending.get(key);
      if (id && (message.state === "started" || message.state === "cancelled")) {
        turn.pending.delete(key as string);
        if (message.state === "started") {
          if (id !== turn.turn.id) {
            turn.result = undefined; // A previously held result belongs to the preceding wire turn.
            if (turn.heldTimer !== undefined) clearTimeout(turn.heldTimer);
            turn.heldTimer = undefined;
          }
          startInput(turn, id);
        } else if (id !== turn.turn.id) emit({ kind: "input-cancelled", turnId: turn.turn.id, inputId: id });
      }
    }
    if (message.type === "system") {
      if (message.subtype === "commands_changed") emit({ kind: "commands-changed" });
      if (typeof message.task_id === "string" && (message.subtype === "task_started" || message.subtype === "task_updated" || message.subtype === "task_progress" || message.subtype === "task_notification")) {
        const phase = message.subtype === "task_started" ? "started" : message.subtype === "task_notification" ? "ended" : "updated";
        emit({ kind: "task", phase, taskId: message.task_id,
          ...(typeof message.run_id === "string" ? { runId: message.run_id } : {}),
          ...(typeof message.tool_use_id === "string" ? { parentToolCallId: message.tool_use_id } : {}),
          ...(typeof message.description === "string" ? { description: message.description } : {}),
          ...(typeof message.summary === "string" ? { progress: message.summary } : {}),
          ...(typeof message.is_backgrounded === "boolean" ? { background: message.is_backgrounded } : {}),
          ...(typeof message.spawn_depth === "number" ? { depth: message.spawn_depth } : {}),
          ...(typeof message.subagent_type === "string" ? { agent: message.subagent_type } : {}),
          ...(message.status === "completed" ? { outcome: "success" } : message.status === "failed" ? { outcome: "failed" } : message.status === "stopped" ? { outcome: "cancelled" } : {}),
        });
      }
    }
    if (turn && !turn.settling) {
      for (const event of turn.decoder.decode(message)) decode(event, turn, message);
    } else if (message.type === "system" && (message.subtype === "compact_boundary" || message.subtype === "status")) {
      for (const event of createClaudeExecutionEventDecoder().decode(message)) decode(event, undefined, message);
    }
    if (child && turn?.result) {
      if (![...turn.pending.values()].some(id => id !== turn.turn.id)) await endTurn(turn, turn.result);
      else if (turn.heldTimer === undefined) {
        turn.heldTimer = setTimeout(() => { if (turn.result) void endTurn(turn, turn.result); }, HELD_RESULT_MS);
        turn.heldTimer.unref?.();
      }
    }
  }

  function observeLegacy(event: ClaudeResidentEvent): void {
    try { options.resident?.onEvent?.(event); } catch { /* Compatibility observation only. */ }
    const turn = active;
    if (event.kind === "input-started" || event.kind === "input-cancelled") {
      if (!turn?.pending.delete(event.id)) return;
      if (event.kind === "input-started") startInput(turn, event.id);
      else emit({ kind: "input-cancelled", turnId: turn.turn.id, inputId: event.id });
    } else decode(event, turn);
  }

  let oneShotRuns = 0;
  async function runOneShot(turn: ActiveTurn, prompt: ClaudeGatewayInput) {
    let failure: RuntimeFailure | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let iterator: AsyncIterator<ClaudeGatewayMessage> | undefined;
    try {
      const { output, limits } = turn.turn;
      const discard = options.oneShot?.continuation === "new" && oneShotRuns > 0;
      if (discard) id = { runtime: "claude", id: randomUUID() };
      turn.run = await sdk!.startTurn({ ...connectionOptions(), prompt, abortController: turn.controller,
        ...(!discard && (request.origin.mode === "resume" || oneShotRuns > 0) ? { resume: id.id } : { sessionId: id.id }),
        ...(output ? { outputFormat: { type: "json_schema", schema: { ...output.schema } } } : {}),
        ...(limits?.modelTurns === undefined ? {} : { maxTurns: limits.modelTurns }),
        ...(limits?.budgetUsd === undefined ? {} : { maxBudgetUsd: limits.budgetUsd }),
      });
      oneShotRuns++;
      const ms = options.oneShot?.watchdogMs;
      if (options.oneShot?.settlement === "result-required" && ms !== undefined && Number.isFinite(ms) && ms > 0) {
        watchdog = setTimeout(() => {
          if (active !== turn || turn.settling) return;
          turn.controller.abort();
          try { turn.run?.close(); } catch { /* SDK disposal owns process cleanup. */ }
          void endTurn(turn, { status: "failed", failure: { code: "incomplete", message: "Claude turn watchdog expired" } });
        }, ms);
        watchdog.unref?.();
      }
      if (!turn.controller.signal.aborted) {
        iterator = turn.run[Symbol.asyncIterator]();
        while (!turn.settling && !turn.controller.signal.aborted) {
          const message = await iterator.next();
          if (message.done || turn.settling || turn.controller.signal.aborted) break;
          await observe(message.value, turn);
          if (options.oneShot?.settlement && turn.result) break;
        }
      }
    } catch { failure = TURN_FAILURE; }
    finally {
      if (watchdog !== undefined) clearTimeout(watchdog);
      try { turn.run?.close(); } catch { /* See close(). */ }
      try { void iterator?.return?.().catch(() => undefined); } catch { /* Iterator cleanup is not a settlement gate. */ }
    }
    await endTurn(turn, turn.controller.signal.aborted ? CANCELLED : failure ? { status: "failed", failure } : turn.result ?? { status: "failed", failure: INCOMPLETE });
  }

  try {
    if (options.execution === "resident-loop") {
      const residentOptions = options.resident!;
      resident = createClaudeResidentLoop({
        ...residentOptions, createSdk: createOwnedSdk, buildSession: connectionOptions, onEvent: observeLegacy,
        ...(coordinate ? { coordinate: { id: id.id, mode: request.origin.mode === "resume" ? "resume" : "new" } } : {}),
      });
      await resident.start();
      id = { runtime: "claude", id: resident.sessionId ?? id.id };
      const owner = resident;
      residentOptions.onControl?.({ getContextUsage: () => owner.contextUsage() });
    } else {
      sdk = await createOwnedSdk();
      if (openingSignal.aborted) throw new RuntimeError("cancelled");
      if (options.execution === "resident") {
        child = await sdk.openSession({ ...connectionOptions(), ...(request.origin.mode === "resume" ? { resume: id.id } : { sessionId: id.id }) });
      }
    }
    if (openingSignal.aborted) throw new RuntimeError("cancelled");
    if (child) {
      const owner = child;
      options.compatibility?.onControl?.({ supportedAgents: () => owner.supportedAgents(), reloadSkills: () => owner.reloadSkills(),
        backgroundTasks: toolUseId => owner.backgroundTasks(toolUseId),
        getContextUsage: () => closing ? Promise.resolve(null) : owner.getContextUsage(),
      });
      // Let the caller install the returned connection before the first compatibility notification.
      setImmediate(() => { void (async () => {
        if (closing) return;
        try { for await (const message of owner) { if (closing) break; await observe(message, active); } }
        catch { /* The normalized disconnect below is the only public failure. */ }
        if (!closing) await close({ code: "disconnected", message: "Claude session ended" });
      })(); });
    }
  } catch (error) {
    await close();
    if (error instanceof RuntimeError) throw error;
    throw new RuntimeError(START_FAILURE.code, START_FAILURE.message);
  }

  async function interrupt(): Promise<void> {
    const turn = active;
    if (!turn) return;
    for (const promise of permissions.values()) promise(null);
    if (!turn.controller.signal.aborted) turn.controller.abort();
    if (lease) void cancelTurnAuthority(turn);
    if (resident) {
      resident.cancel();
      await endTurn(turn, CANCELLED);
    } else if (child) {
      // Keep the resident child. Do not admit the next turn before this child's terminal result.
      try { await child.interrupt(); }
      catch { await close({ code: "disconnected", message: "Could not interrupt the Claude child" }); }
    } else if (turn.run) {
      try { turn.run.close(); } catch { /* The turn's AbortController also owns cancellation. */ }
      await endTurn(turn, CANCELLED); // A child that ignores close cannot hold the canonical turn open.
    }
    await turn.done;
  }

  const session: RuntimeSession = {
    get id() { return resident?.sessionId ? { runtime: "claude" as const, id: resident.sessionId } : id; }, capabilities, events: stream.events,
    async send(turn) {
      if (closing || active || seenInputs.has(turn.id)) throw new RuntimeError("invalid-request", "Claude session is closed, busy, or input ID was reused");
      if (turn.signal?.aborted) throw new RuntimeError("cancelled");
      checkRuntimeTurn(capabilities, turn);
      const prompt = input(turn.content);
      const controller = new AbortController();
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      const abort = () => { if (active === owner) void interrupt(); };
      const owner: ActiveTurn = { turn, controller, done,
        finish() { turn.signal?.removeEventListener("abort", abort); finish(); },
        decoder: createClaudeExecutionEventDecoder(), pending: new Map(), tools: new Set(), started: false,
      };
      active = owner;
      seenInputs.add(turn.id);
      turn.signal?.addEventListener("abort", abort, { once: true });
      if (child) {
        const messageId = UUID.test(turn.id) ? turn.id : randomUUID();
        owner.pending.set(messageId, turn.id);
        try { child.send(prompt, { messageId }); }
        catch { await endTurn(owner, { status: "failed", failure: TURN_FAILURE }); }
      } else if (resident) {
        void resident.run(prompt).then(
          () => endTurn(owner, owner.result ?? { status: "failed", failure: INCOMPLETE }),
          () => endTurn(owner, { status: "failed", failure: TURN_FAILURE }),
        );
      } else void runOneShot(owner, prompt);
    },
    ...(child || resident ? { async steer(next: RuntimeInput) {
      const turn = active;
      if (!turn || turn.result || closing || turn.controller.signal.aborted || seenInputs.has(next.id)) throw new RuntimeError("invalid-request", "No steerable Claude turn or input ID was reused");
      checkRuntimeTurn(capabilities, next);
      const prompt = input(next.content);
      if (child) {
        const messageId = UUID.test(next.id) ? next.id : randomUUID();
        turn.pending.set(messageId, next.id);
        try { child.send(prompt, { messageId }); } catch { turn.pending.delete(messageId); throw new RuntimeError("failed", "Claude rejected steering input"); }
      } else {
        if (!resident!.steer(prompt, next.id)) throw new RuntimeError("invalid-request", "Claude turn cannot accept steering input");
        turn.pending.set(next.id, next.id);
      }
      seenInputs.add(next.id);
    } } : {}),
    interrupt,
    async respondToPermission(requestId, decision) {
      const settle = permissions.get(requestId);
      if (!settle) throw new RuntimeError("invalid-request", "No pending Claude permission matches this request");
      settle(decision);
    },
    ...(child ? {
      async configure(selection) {
        if (active || closing || selection.model.runtime !== "claude") throw new RuntimeError("invalid-request", "Cannot change the Claude session configuration");
        const nextEffort = selection.effort == null ? selection.effort : effort(selection.effort);
        if (selection.model.id !== currentModel) {
          await child!.setModel(selection.model.id);
          currentModel = selection.model.id;
        }
        if (nextEffort !== undefined) await child!.applySessionSettings({ effort: nextEffort });
      },
      async listCommands() { return await child!.supportedCommands() ?? undefined; },
      async stopTask(taskId) { await child!.stopTask(taskId); },
    } satisfies Pick<RuntimeSession, "configure" | "listCommands" | "stopTask"> : {}),
    async getContextUsage() { return context(await (child?.getContextUsage() ?? resident?.contextUsage() ?? active?.run?.getContextUsage() ?? null)); },
    close: () => close(),
  };
  let currentModel = request.model.id;
  return session;
}

function assertMcpBinding(served: readonly ClaudeGatewayServedMcpServer[], external: Record<string, ClaudeGatewayExternalMcpServer>, embedded: readonly string[]): void {
  const names = [...served.map(server => server.name), ...Object.keys(external), ...embedded];
  if (new Set(names).size !== names.length) throw MCP_FAILURE();
  const tokens = served.flatMap(server => (server.headers ?? []).flatMap(header => {
    const token = header.name.toLowerCase() === "authorization" ? /^Bearer (.+)$/i.exec(header.value)?.[1] : undefined;
    return token ? [{ serverName: server.name, token }] : [];
  }));
  const externalConfigs = Object.entries(external).flatMap(([name, server]) => server.type === "stdio" ? [] : [{
    name, type: "http" as const, url: server.url,
    headers: Object.entries(server.headers ?? {}).map(([name, value]) => ({ name, value })),
  }]);
  assertInternalMcpTokensNotShared(externalConfigs, tokens);
  for (const server of Object.values(external)) {
    if (server.type !== "stdio") continue;
    if (tokens.some(({ token }) => [server.command, ...(server.args ?? []), ...Object.values(server.env ?? {})].some(value => value.includes(token)))) throw MCP_FAILURE();
  }
}
