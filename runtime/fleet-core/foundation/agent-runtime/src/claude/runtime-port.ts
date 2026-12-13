import { randomUUID } from "node:crypto";

import {
  RuntimeError,
  type RuntimeCapabilities, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure, type RuntimeInput,
  type RuntimeOpenRequest, type RuntimePermissionDecision, type RuntimePort, type RuntimeSession, type RuntimeSessionId,
  type RuntimeTaskStep, type RuntimeTool, type RuntimeTurn, type RuntimeTurnResult, type RuntimeTurnUsage,
} from "../canonical/index.js";
import {
  CLAUDE_GATEWAY_EFFORTS,
  type ClaudeGatewayContextUsage, type ClaudeGatewayEffort, type ClaudeGatewayExternalMcpServer, type ClaudeGatewayInput,
  type ClaudeGatewayMessage, type ClaudeGatewaySdk, type ClaudeGatewaySdkOptions, type ClaudeGatewayServedMcpServer,
  type ClaudeGatewaySession, type ClaudeGatewaySessionRequest, type ClaudeGatewaySystemPrompt, type ClaudeGatewayToolPermission,
} from "./contracts.js";
import { createClaudeExecutionLoop, type ClaudeExecutionLoop, type ClaudeExecutionTurn } from "./execution-loop.js";
import type { ClaudeExecutionEvent } from "./execution-events.js";
import { createClaudeResidentLoop, type ClaudeResidentEvent, type ClaudeResidentLoop } from "./resident-loop.js";
import { createClaudeGatewaySdk } from "./sdk.js";

/**
 * How the port runs Claude. These are the three ways Fleet already ran the SDK; the port wraps each unchanged.
 *
 * - `session`: one live child per open session (`openSession`) — background work outlives a turn, input can be steered in.
 * - `loop`: one child per turn (`createClaudeExecutionLoop`), resumed between turns for `conversation`.
 * - `resident-loop`: a live, non-persisting child (`createClaudeResidentLoop`).
 */
export type ClaudeRuntimeExecution =
  | { readonly kind: "session" }
  | { readonly kind: "loop"; readonly continuation: "conversation" | "oneshot"; readonly settlement: "result" | "result-required"; readonly watchdogMs?: number }
  | { readonly kind: "resident-loop"; readonly settlement: "result" | "result-required" };

/** Claude-only session policy. Model, effort, cwd, roots, title, instructions, MCP endpoints and coordinates come from the open request. */
export type ClaudeRuntimeSessionOptions = Omit<ClaudeGatewaySessionRequest,
  "model" | "effort" | "cwd" | "additionalDirectories" | "resume" | "sessionId" | "forkSession" | "sessionName"
  | "canUseTool" | "abortController" | "maxTurns" | "maxBudgetUsd" | "outputFormat">;

export interface ClaudeRuntimePortOptions {
  /** SDK instance policy (home, plugins, setting layers, executable, env, model policy). Read once per opened session. */
  readonly sdkOptions: ClaudeGatewaySdkOptions | (() => Promise<ClaudeGatewaySdkOptions>);
  /** Test seam and process-ownership seam; defaults to the real SDK. */
  readonly createSdk?: (options: ClaudeGatewaySdkOptions) => Promise<ClaudeGatewaySdk>;
  readonly execution: ClaudeRuntimeExecution;
  /** Tools, plugins, embedded/external MCP servers, permission mode. `systemPrompt` applies only when the request has no instructions. */
  readonly session?: ClaudeRuntimeSessionOptions & { readonly systemPrompt?: ClaudeGatewaySystemPrompt };
  /** The window a live occupancy reading is measured against until the child reports its own. */
  readonly contextWindow?: (model: string) => number | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANCELLED: RuntimeTurnResult = { status: "cancelled" };
/** What the child reads when a permission request outlived its turn. */
const TURN_ENDED = "The turn ended before the question was answered.";

/** Claude names MCP tools `mcp__<server>__<tool>`. The split is the inverse of that join, so the name round-trips. */
export function claudeRuntimeTool(name: string): RuntimeTool {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { source: "mcp", server: match[1]!, name: match[2]! } : { source: "builtin", name };
}

function claudeEffort(value: string): ClaudeGatewayEffort {
  if ((CLAUDE_GATEWAY_EFFORTS as readonly string[]).includes(value)) return value as ClaudeGatewayEffort;
  throw new RuntimeError("invalid-request", "Unsupported Claude effort");
}

function claudeInput(content: RuntimeInput["content"]): ClaudeGatewayInput {
  return typeof content === "string" ? content : content.map((block) => block.kind === "text"
    ? { type: "text" as const, text: block.text }
    : { type: "image" as const, source: { type: "base64" as const, media_type: block.mediaType, data: block.base64 } });
}

function contextOf(usage: ClaudeGatewayContextUsage | null): RuntimeContextUsage | undefined {
  if (!usage) return undefined;
  return {
    usedTokens: usage.total, windowTokens: usage.max, compactAtTokens: usage.compactAt,
    breakdown: usage.categories.map((row) => ({ label: row.name, tokens: row.tokens, deferred: row.deferred })),
    memoryFiles: usage.memoryFiles.map((file) => ({ ...file })),
    mcpTools: usage.mcpTools.map((tool) => ({ ...tool })),
    skills: usage.skills.map((skill) => ({ ...skill })),
  };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function taskKind(value: unknown): "agent" | "shell" | "workflow" | "other" {
  return value === "local_agent" ? "agent" : value === "local_bash" ? "shell" : value === "local_workflow" ? "workflow" : "other";
}

type Unsequenced<T = RuntimeEvent> = T extends RuntimeEvent ? Omit<T, "sequence"> : never;
function eventStream() {
  let sequence = 0;
  let ended = false;
  let consumed = false;
  const backlog: RuntimeEvent[] = [];
  let wake: (() => void) | undefined;
  return {
    get ended() { return ended; },
    emit(event: Unsequenced): void {
      if (ended) return;
      backlog.push({ ...event, sequence: ++sequence } as RuntimeEvent);
      if (event.kind === "session-ended") ended = true;
      const resume = wake;
      wake = undefined;
      resume?.();
    },
    events: { async *[Symbol.asyncIterator]() {
      if (consumed) throw new RuntimeError("invalid-request", "The runtime stream already has a consumer");
      consumed = true;
      for (;;) {
        const next = backlog.shift();
        if (next) { yield next; continue; }
        if (ended) return;
        await new Promise<void>((resolve) => { wake = resolve; });
      }
    } } satisfies AsyncIterable<RuntimeEvent>,
  };
}

/** Fleet MCP endpoints from the request, in Claude's two shapes. Names may not collide with the session's own servers. */
function bindEndpoints(request: RuntimeOpenRequest, session: ClaudeRuntimePortOptions["session"]) {
  const served: ClaudeGatewayServedMcpServer[] = [...(session?.servedMcpServers ?? [])];
  const external: Record<string, ClaudeGatewayExternalMcpServer> = { ...session?.externalMcpServers };
  for (const endpoint of request.mcp ?? []) {
    const taken = served.some((server) => server.name === endpoint.name) || Object.hasOwn(external, endpoint.name)
      || Object.hasOwn(session?.mcpServers ?? {}, endpoint.name);
    if (taken) throw new RuntimeError("invalid-request", "Duplicate MCP server name");
    if (endpoint.transport === "http") {
      served.push({ name: endpoint.name, url: endpoint.url,
        ...(endpoint.headers ? { headers: Object.entries(endpoint.headers).map(([name, value]) => ({ name, value })) } : {}) });
    } else {
      external[endpoint.name] = { type: "stdio", command: endpoint.command,
        ...(endpoint.args ? { args: [...endpoint.args] } : {}), ...(endpoint.env ? { env: { ...endpoint.env } } : {}) };
    }
  }
  return { served, external };
}

/** The Claude session policy plus the canonical request, as one Claude request without coordinates. */
function claudeRequest(options: ClaudeRuntimePortOptions, request: RuntimeOpenRequest, model: string, effort: ClaudeGatewayEffort | undefined): Omit<ClaudeGatewaySessionRequest, "resume" | "sessionId"> {
  const { systemPrompt: presetPrompt, servedMcpServers: _served, externalMcpServers: _external, ...session } = options.session ?? {};
  const { served, external } = bindEndpoints(request, options.session);
  const systemPrompt = request.instructions ? { mode: request.instructions.mode, text: request.instructions.text } : presetPrompt;
  return {
    ...session,
    model,
    ...(effort === undefined ? {} : { effort }),
    cwd: request.cwd,
    ...(request.additionalRoots === undefined ? {} : { additionalDirectories: [...request.additionalRoots] }),
    ...(request.title === undefined ? {} : { sessionName: request.title }),
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(served.length > 0 ? { servedMcpServers: served } : {}),
    ...(Object.keys(external).length > 0 ? { externalMcpServers: external } : {}),
  };
}

export function createClaudeRuntimePort(options: ClaudeRuntimePortOptions): RuntimePort {
  const kind = options.execution.kind;
  const capabilities: RuntimeCapabilities = Object.freeze({
    resume: kind === "session", "assign-session-id": kind === "session", "replace-instructions": true, "image-input": true,
    "compact-events": true, "context-breakdown": kind !== "loop",
    ...(kind === "session" ? {
      steer: true, "change-model": true, "change-effort": true, "command-catalog": true, tasks: true, "stop-task": true,
      "agent-catalog": true, "skill-catalog": true, "background-tasks": true, "complete-text": true, fork: true,
    } : kind === "resident-loop" ? { steer: true, "turn-limit": true, "budget-limit": true } : { "turn-limit": true, "budget-limit": true }),
  });
  return {
    id: "claude",
    capabilities,
    async open(request) {
      if (request.origin.mode === "load") throw new RuntimeError("unsupported", "Claude sessions resume without replay");
      if (request.signal?.aborted) throw new RuntimeError("cancelled");
      const effort = request.effort == null ? undefined : claudeEffort(request.effort);
      const sdkOptions = typeof options.sdkOptions === "function" ? await options.sdkOptions() : options.sdkOptions;
      const createSdk = () => (options.createSdk ?? createClaudeGatewaySdk)(sdkOptions);
      return kind === "session"
        ? openSession(options, request, effort, createSdk, capabilities)
        : openLoop(options, request, effort, createSdk, capabilities);
    },
  };
}

// ── session: one live child ────────────────────────────────────────────────────

async function openSession(
  options: ClaudeRuntimePortOptions, request: RuntimeOpenRequest, effort: ClaudeGatewayEffort | undefined,
  createSdk: () => Promise<ClaudeGatewaySdk>, capabilities: RuntimeCapabilities,
): Promise<RuntimeSession> {
  const origin = request.origin;
  const coordinate = origin.mode === "new" || origin.mode === "fork" ? origin.requestedId : origin.session;
  for (const value of [coordinate, origin.mode === "fork" ? origin.session : undefined]) {
    if (value && (value.runtime !== "claude" || value.id.length === 0)) throw new RuntimeError("invalid-request", "Invalid Claude session coordinate");
  }
  let id: RuntimeSessionId = coordinate ?? { runtime: "claude", id: randomUUID() };
  let model = request.model;
  const stream = eventStream();
  const emit = stream.emit;
  type Turn = { readonly id: string; started: boolean; settled?: () => void; readonly done: Promise<void> };
  let active: Turn | null = null;
  /** Inputs handed to the child (messageId → input id) until the child says started or cancelled. */
  const hosted = new Map<string, string>();
  const seen = new Set<string>();
  const permissions = new Map<string, (answer: RuntimePermissionDecision | null) => void>();
  const startedTools = new Set<string>();
  /** The API error class an assistant frame carried; the next main result reports it when its own `error` is absent. */
  let turnApiError: string | undefined;
  let lastSession: string | undefined;
  let observedWindow: number | undefined;
  let liveTokens: number | undefined;
  let closing: Promise<void> | undefined;

  const newTurn = (turnId: string): Turn => {
    let settled!: () => void;
    const done = new Promise<void>((resolve) => { settled = resolve; });
    return { id: turnId, started: false, settled, done };
  };
  /** The turn content belongs to. Content with no host turn open is a turn the child opened itself. */
  const turn = (): Turn => {
    if (active) return active;
    active = newTurn(randomUUID());
    active.started = true;
    emit({ kind: "turn-started", turnId: active.id, by: "runtime" });
    return active;
  };
  const startPrimary = (current: Turn): void => {
    if (current.started) return;
    current.started = true;
    emit({ kind: "input-started", turnId: current.id, inputId: current.id });
  };
  const endTurn = (result: RuntimeTurnResult): void => {
    const current = active;
    if (!current) return;
    for (const finish of [...permissions.values()]) finish(null);
    startPrimary(current);
    active = null;
    emit({ kind: "turn-ended", turnId: current.id, result });
    current.settled?.();
  };

  const sdk = await createSdk();
  let child: ClaudeGatewaySession;
  try {
    if (request.signal?.aborted) throw new RuntimeError("cancelled");
    child = await sdk.openSession({
      ...claudeRequest(options, request, model, effort),
      ...(origin.mode === "resume" ? { resume: id.id }
        : origin.mode === "fork" ? { resume: origin.session.id, ...(coordinate ? { sessionId: coordinate.id } : {}), forkSession: true }
          : coordinate ? { sessionId: id.id } : {}),
      canUseTool: (name, input, context) => askPermission(name, input, context),
    });
    if (request.signal?.aborted) { child.close(); throw new RuntimeError("cancelled"); }
  } catch (error) {
    await sdk.dispose().catch(() => undefined);
    if (error instanceof RuntimeError) throw error;
    throw error instanceof Error ? error : new RuntimeError("failed", "Claude runtime could not start");
  }

  async function askPermission(name: string, input: Readonly<Record<string, unknown>>,
    context: { readonly toolUseId: string; readonly signal: AbortSignal }): Promise<ClaudeGatewayToolPermission> {
    if (closing || context.signal.aborted) return { behavior: "deny", message: TURN_ENDED };
    const current = turn();
    const requestId = randomUUID();
    const answer = await new Promise<RuntimePermissionDecision | null>((resolve) => {
      const finish = (decision: RuntimePermissionDecision | null): void => {
        if (!permissions.delete(requestId)) return;
        context.signal.removeEventListener("abort", onAbort);
        emit({ kind: "permission-ended", turnId: current.id, requestId, outcome: decision ? "answered" : "cancelled" });
        resolve(decision);
      };
      const onAbort = (): void => finish(null);
      permissions.set(requestId, finish);
      context.signal.addEventListener("abort", onAbort, { once: true });
      emit({ kind: "permission-requested", turnId: current.id, request: { id: requestId, call: { id: context.toolUseId, tool: claudeRuntimeTool(name) }, input } });
    });
    if (answer?.decision === "allow-once") return { behavior: "allow", ...(answer.input ? { updatedInput: answer.input } : {}) };
    return { behavior: "deny", message: answer === null ? TURN_ENDED : answer.reason ?? "Permission denied" };
  }

  function observe(message: ClaudeGatewayMessage): void {
    if (typeof message.session_id === "string" && message.session_id.length > 0 && message.session_id !== lastSession) {
      lastSession = message.session_id;
      id = { runtime: "claude", id: message.session_id };
      emit({ kind: "session", session: id });
    }
    const parent = text(message.parent_tool_use_id);
    const withParent = parent ? { parentToolCallId: parent } : {};
    switch (message.type) {
      case "command_lifecycle": {
        const messageId = message["command_uuid"];
        const state = message["state"];
        if (typeof messageId !== "string") return;
        const inputId = hosted.get(messageId);
        if (inputId === undefined || (state !== "started" && state !== "cancelled")) return;
        hosted.delete(messageId);
        if (state === "cancelled") {
          emit({ kind: "input-cancelled", turnId: active?.id ?? inputId, inputId });
          return;
        }
        // Handed over while the turn closed: the child runs it as its own turn, and the turn carries the input's id.
        if (!active) { active = newTurn(inputId); }
        if (inputId === active.id) startPrimary(active);
        else emit({ kind: "input-started", turnId: active.id, inputId });
        return;
      }
      case "stream_event": {
        const inner = record(message.event);
        if (inner.type === "message_start") {
          if (!parent) emit({ kind: "model-request", turnId: turn().id });
        } else if (inner.type === "content_block_start") {
          const block = record(inner.content_block);
          if (block.type !== "tool_use" || !text(block.id) || !text(block.name)) return;
          startedTools.add(block.id as string);
          emit({ kind: "tool-start", turnId: turn().id, call: { id: block.id as string, tool: claudeRuntimeTool(block.name as string), ...withParent } });
        } else if (inner.type === "content_block_delta") {
          const delta = record(inner.delta);
          if (delta.type === "text_delta" && text(delta.text)) emit({ kind: "text", turnId: turn().id, text: delta.text as string, ...withParent });
          else if (delta.type === "thinking_delta" && text(delta.thinking)) emit({ kind: "thinking", turnId: turn().id, text: delta.thinking as string, ...withParent });
        } else if (inner.type === "message_delta" && !parent) {
          const used = occupiedInputTokens(inner.usage);
          if (used === undefined || used === liveTokens) return;
          liveTokens = used;
          const window = observedWindow ?? options.contextWindow?.(model);
          emit({ kind: "context", usage: { usedTokens: used, ...(window === undefined ? {} : { windowTokens: window }) } });
        }
        return;
      }
      case "system":
        observeSystem(message, withParent);
        return;
      case "conversation_reset":
        emit({ kind: "context-cleared" });
        return;
      case "assistant": {
        const error = text(message.error) ?? text(record(message.message).error);
        if (!parent && error) turnApiError = error;
        // A signed-out child's synthetic reply is not the model's text.
        if (error === "authentication_failed") return;
        const content = record(message.message).content;
        if (!Array.isArray(content)) return;
        for (const raw of content) {
          const block = record(raw);
          if (block.type === "text" && text(block.text)) {
            emit({ kind: "text", turnId: turn().id, text: block.text as string, complete: true, ...withParent });
          } else if (block.type === "tool_use" && text(block.name)) {
            const callId = text(block.id);
            if (callId && startedTools.has(callId)) emit({ kind: "tool-update", turnId: turn().id, callId, input: block.input, ...withParent });
            else {
              const generated = callId ?? randomUUID();
              startedTools.add(generated);
              emit({ kind: "tool-start", turnId: turn().id, call: { id: generated, tool: claudeRuntimeTool(block.name as string), ...withParent }, input: block.input });
            }
          }
        }
        return;
      }
      case "user": {
        const content = record(message.message).content;
        if (!Array.isArray(content)) return;
        for (const raw of content) {
          const block = record(raw);
          if (block.type !== "tool_result" || !text(block.tool_use_id)) continue;
          startedTools.delete(block.tool_use_id as string);
          emit({ kind: "tool-end", turnId: turn().id, callId: block.tool_use_id as string, status: block.is_error === true ? "failed" : "success",
            ...(block.content === undefined ? {} : { output: block.content }), ...withParent });
        }
        return;
      }
      case "result": {
        if (parent) return;
        turn();
        endTurn(resultOf(message, turnApiError));
        turnApiError = undefined;
        liveTokens = undefined;
        return;
      }
      default:
        return;
    }
  }

  function observeSystem(message: ClaudeGatewayMessage, withParent: { readonly parentToolCallId?: string }): void {
    switch (message.subtype) {
      case "init": {
        const names = (value: unknown) => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : undefined;
        const tools = names(message.tools);
        const skills = names(message.skills);
        emit({ kind: "inventory", ...(tools ? { tools } : {}), ...(skills ? { skills } : {}) });
        return;
      }
      case "commands_changed":
        emit({ kind: "commands-changed" });
        return;
      case "api_retry":
        if (!withParent.parentToolCallId) emit({ kind: "model-request", turnId: turn().id });
        return;
      case "task_started": case "task_progress": case "task_updated": case "task_notification": {
        const taskId = text(message.task_id);
        if (!taskId) return;
        emitTask(taskId, message);
        return;
      }
      case "background_tasks_changed": {
        if (!Array.isArray(message.tasks)) return;
        const tasks = message.tasks.flatMap((raw) => {
          const row = record(raw);
          const taskId = text(row.task_id);
          return taskId ? [{ taskId, ...(typeof row.task_type === "string" ? { taskKind: taskKind(row.task_type) } : {}) }] : [];
        });
        emit({ kind: "tasks", tasks });
        return;
      }
      case "status": {
        if (message.status === "compacting") { emit({ kind: "compaction", phase: "started" }); return; }
        if (message.compact_result !== "failed") return;
        const error = typeof message.compact_error === "string" && message.compact_error.trim().length > 0 ? message.compact_error : undefined;
        emit({ kind: "compaction", phase: "failed", ...(error ? { error } : {}) });
        return;
      }
      case "compact_boundary": {
        const meta = record(message.compact_metadata);
        if (typeof meta.pre_tokens !== "number") return;
        emit({ kind: "compaction", phase: "completed", beforeTokens: meta.pre_tokens,
          ...(typeof meta.post_tokens === "number" ? { afterTokens: meta.post_tokens } : {}),
          ...(typeof meta.duration_ms === "number" ? { durationMs: meta.duration_ms } : {}),
          ...(meta.trigger === "auto" || meta.trigger === "manual" ? { trigger: meta.trigger } : {}) });
        return;
      }
      case "local_command_output": {
        const content = message.content;
        if (typeof content === "string" && content.trim().length > 0) emit({ kind: "text", turnId: turn().id, text: content, complete: true });
        return;
      }
      default:
        return;
    }
  }

  function emitTask(taskId: string, message: ClaudeGatewayMessage): void {
    const usage = record(message.usage);
    const taskUsage = {
      ...(count(usage.total_tokens) === undefined ? {} : { tokens: count(usage.total_tokens)! }),
      ...(count(usage.tool_uses) === undefined ? {} : { toolCalls: count(usage.tool_uses)! }),
      ...(count(usage.duration_ms) === undefined ? {} : { durationMs: count(usage.duration_ms)! }),
    };
    const common = {
      taskId,
      ...(text(message.tool_use_id) ? { parentToolCallId: message.tool_use_id as string } : {}),
      ...(text(message.description) ? { description: message.description as string } : {}),
      ...(Object.keys(taskUsage).length > 0 ? { usage: taskUsage } : {}),
    };
    if (message.subtype === "task_started") {
      emit({ kind: "task", phase: "started", ...common, taskKind: taskKind(message.task_type),
        ...(text(message.subagent_type) ? { agent: message.subagent_type as string } : {}),
        ...(text(message.workflow_name) ? { workflow: message.workflow_name as string } : {}) });
    } else if (message.subtype === "task_progress") {
      const steps = taskSteps(message.workflow_progress);
      emit({ kind: "task", phase: "updated", ...common,
        ...(text(message.last_tool_name) ? { lastTool: message.last_tool_name as string } : {}),
        ...(steps ? { steps } : {}) });
    } else if (message.subtype === "task_updated") {
      const status = record(message.patch).status;
      const outcome = status === "completed" ? "success" : status === "failed" ? "failed" : status === "killed" ? "cancelled" : undefined;
      if (outcome) emit({ kind: "task", phase: "ended", taskId, outcome });
    } else {
      const status = message.status;
      const outcome = status === "completed" ? "success" : status === "failed" ? "failed" : status === "stopped" ? "cancelled" : undefined;
      emit({ kind: "task", phase: "ended", ...common, ...(outcome ? { outcome } : {}),
        ...(text(message.summary) ? { summary: message.summary as string } : {}),
        ...(text(message.output_file) ? { outputFile: message.output_file as string } : {}) });
    }
  }

  async function close(failure?: RuntimeFailure): Promise<void> {
    closing ??= (async () => {
      for (const finish of [...permissions.values()]) finish(null);
      if (active) endTurn({ status: "failed", failure: failure ?? { code: "disconnected", message: "Claude session closed" } });
      for (const [messageId, inputId] of hosted) { hosted.delete(messageId); emit({ kind: "input-cancelled", turnId: inputId, inputId }); }
      try { child.close(); } catch { /* close is idempotent */ }
      await sdk.dispose().catch(() => undefined);
      emit({ kind: "session-ended", ...(failure ? { failure } : {}) });
    })();
    return closing;
  }

  // Let the caller take the session before the first message is read.
  setImmediate(() => { void (async () => {
    // A thrown stream is a lost child; a stream that ended is a closed one. Either way an open turn ends disconnected.
    try { for await (const message of child) { if (closing) break; observe(message); } }
    catch { if (!closing) { await close({ code: "disconnected", message: "Claude session lost" }); return; } }
    if (!closing) await close();
  })(); });

  const send = (input: RuntimeInput, inputId: string): void => {
    const messageId = UUID.test(inputId) ? inputId : randomUUID();
    hosted.set(messageId, inputId);
    try { child.send(claudeInput(input.content), { messageId }); }
    catch (error) { hosted.delete(messageId); throw error; }
  };

  return {
    get id() { return id; },
    capabilities,
    events: stream.events,
    async send(next: RuntimeTurn) {
      if (closing || active || seen.has(next.id)) throw new RuntimeError("invalid-request", "Claude session is closed, busy, or the input id was reused");
      seen.add(next.id);
      active = newTurn(next.id);
      try { send(next, next.id); }
      catch { active = null; throw new RuntimeError("failed", "Claude rejected the input"); }
    },
    async steer(next: RuntimeInput) {
      if (closing || !active || seen.has(next.id)) throw new RuntimeError("invalid-request", "No running Claude turn, or the input id was reused");
      seen.add(next.id);
      try { send(next, next.id); }
      catch { throw new RuntimeError("failed", "Claude rejected the input"); }
    },
    async interrupt() {
      const current = active;
      for (const finish of [...permissions.values()]) finish(null);
      await child.interrupt();
      if (current) await current.done;
    },
    async respondToPermission(requestId, decision) {
      const finish = permissions.get(requestId);
      if (!finish) throw new RuntimeError("invalid-request", "No pending Claude permission matches this request");
      finish(decision);
    },
    async configure(selection) {
      if (closing) throw new RuntimeError("invalid-request", "Claude session is closed");
      if (selection.model !== model) {
        await child.setModel(selection.model);
        model = selection.model;
        observedWindow = undefined;
      }
      if (selection.effort !== undefined) await child.applySessionSettings({ effort: selection.effort === null ? null : claudeEffort(selection.effort) });
    },
    async listCommands() {
      const commands = await child.supportedCommands();
      return commands?.map((command) => ({ ...command, aliases: [...command.aliases] }));
    },
    async listAgents() {
      return (await child.supportedAgents())?.map((agent) => ({ ...agent }));
    },
    async listSkills() {
      return (await child.reloadSkills())?.map((skill) => ({ ...skill, aliases: [...skill.aliases] }));
    },
    async getContextUsage() {
      const usage = await child.getContextUsage();
      if (usage) observedWindow = usage.max;
      return contextOf(usage);
    },
    backgroundTasks: (toolCallId) => child.backgroundTasks(toolCallId),
    stopTask: (taskId) => child.stopTask(taskId),
    close: () => close(),
  };
}

function resultOf(message: ClaudeGatewayMessage, apiError: string | undefined): RuntimeTurnResult {
  const durationMs = typeof message.duration_ms === "number" && Number.isFinite(message.duration_ms) ? { durationMs: message.duration_ms } : {};
  const usage = usageOf(message);
  const extras = { ...durationMs, ...(usage ? { usage } : {}) };
  const result = message.result;
  if (message.is_error !== true) return { ...extras, status: "success", ...(typeof result === "string" ? { answer: result } : {}) };
  const reason = typeof message.error === "string" ? message.error : apiError ?? (typeof message.subtype === "string" ? message.subtype : "unknown");
  const details = typeof message.error_details === "string" ? message.error_details
    : Array.isArray(message.errors) ? message.errors.filter((value): value is string => typeof value === "string").join("\n") : undefined;
  const lastMessage = typeof message.last_assistant_message === "string" ? message.last_assistant_message : typeof result === "string" ? result : undefined;
  return { ...extras, status: "failed", failure: {
    code: reason === "authentication_failed" ? "authentication-required" : reason === "rate_limit" ? "rate-limited" : "failed",
    reason,
    ...(details === undefined ? {} : { details }),
    ...(lastMessage === undefined ? {} : { lastMessage }),
    ...(typeof message.api_error === "string" && message.api_error.length > 0 ? { apiError: message.api_error } : {}),
  } };
}

function usageOf(message: ClaudeGatewayMessage): RuntimeTurnUsage | undefined {
  const usage = record(message.usage);
  if (typeof usage.input_tokens !== "number" || typeof usage.output_tokens !== "number") return undefined;
  const cached = (count(usage.cache_read_input_tokens) ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0);
  return { inputTokens: usage.input_tokens + cached, outputTokens: usage.output_tokens,
    ...(typeof message.total_cost_usd === "number" && Number.isFinite(message.total_cost_usd) ? { costUsd: message.total_cost_usd } : {}) };
}

/** Occupied input of one model call: the three fields the child itself sums for its compaction decision. */
function occupiedInputTokens(value: unknown): number | undefined {
  const usage = record(value);
  let total = 0;
  let found = false;
  for (const field of ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]) {
    const tokens = count(usage[field]);
    if (tokens === undefined) continue;
    total += tokens;
    found = true;
  }
  return found ? total : undefined;
}

/** `task_progress.workflow_progress` rows, as observed on the wire (not in the SDK types). */
function taskSteps(value: unknown): readonly RuntimeTaskStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: RuntimeTaskStep[] = [];
  for (const raw of value) {
    const row = record(raw);
    if (row.type === "workflow_phase") {
      if (typeof row.title === "string" && row.title.length > 0) steps.push({ type: "phase", title: row.title });
    } else if (row.type === "workflow_agent") {
      steps.push({ type: "agent",
        ...(text(row.phaseTitle) ? { phase: row.phaseTitle as string } : {}),
        ...(text(row.label) ? { label: row.label as string } : {}),
        ...(text(row.state) ? { state: row.state as string } : {}),
        ...(count(row.tokens) === undefined ? {} : { tokens: count(row.tokens)! }),
        ...(count(row.toolCalls) === undefined ? {} : { toolCalls: count(row.toolCalls)! }),
        ...(count(row.durationMs) === undefined ? {} : { durationMs: count(row.durationMs)! }),
        ...(text(row.resultPreview) ? { result: row.resultPreview as string } : {}),
        ...(count(row.index) === undefined ? {} : { index: count(row.index)! }),
        ...(text(row.agentId) ? { agentId: row.agentId as string } : {}) });
    }
  }
  return steps;
}

// ── loop / resident-loop: the existing execution loops ─────────────────────────

async function openLoop(
  options: ClaudeRuntimePortOptions, request: RuntimeOpenRequest, effort: ClaudeGatewayEffort | undefined,
  createSdk: () => Promise<ClaudeGatewaySdk>, capabilities: RuntimeCapabilities,
): Promise<RuntimeSession> {
  const execution = options.execution;
  if (execution.kind === "session") throw new RuntimeError("invalid-request");
  if (request.origin.mode !== "new" || request.origin.requestedId) throw new RuntimeError("unsupported", "This Claude execution assigns its own coordinate");
  const stream = eventStream();
  const emit = stream.emit;
  const base = claudeRequest(options, request, request.model, effort);
  let limits: RuntimeTurn["limits"];
  const build = (): ClaudeExecutionTurn => ({
    ...base,
    ...(limits?.modelTurns === undefined ? {} : { maxTurns: limits.modelTurns }),
    ...(limits?.budgetUsd === undefined ? {} : { maxBudgetUsd: limits.budgetUsd }),
  });
  type Turn = { readonly id: string; started: boolean; result?: RuntimeTurnResult; cancelled: boolean; readonly tools: Map<string, string> };
  let active: Turn | null = null;
  const seen = new Set<string>();
  let closing: Promise<void> | undefined;
  let sessionEnded = false;

  const observe = (event: ClaudeExecutionEvent | ClaudeResidentEvent): void => {
    const current = active;
    if (event.kind === "session-ended") {
      sessionEnded = true;
      if (!active) emit({ kind: "session-ended" });
      return;
    }
    if (event.kind === "input-started" || event.kind === "input-cancelled") {
      emit({ kind: event.kind, turnId: current?.id ?? event.id, inputId: event.id });
      return;
    }
    if (event.kind === "task-started") {
      emit({ kind: "task", phase: "started", taskId: event.taskId });
      return;
    }
    if (event.kind === "task-ended") {
      emit({ kind: "task", phase: "ended", taskId: event.taskId });
      return;
    }
    if (event.kind === "tasks") {
      emit({ kind: "tasks", tasks: event.taskIds.map((taskId) => ({ taskId })) });
      return;
    }
    if (event.kind === "compacted") {
      emit({ kind: "compaction", phase: "completed", trigger: event.trigger, beforeTokens: event.preTokens,
        ...(event.postTokens === undefined ? {} : { afterTokens: event.postTokens }) });
      return;
    }
    if (event.kind === "compact-failed") { emit({ kind: "compaction", phase: "failed" }); return; }
    if (!current) return;
    if (!current.started) { current.started = true; emit({ kind: "input-started", turnId: current.id, inputId: current.id }); }
    switch (event.kind) {
      case "text": case "thinking":
        emit({ kind: event.kind, turnId: current.id, text: event.text });
        return;
      case "tool-start": {
        const callId = event.id ?? randomUUID();
        current.tools.set(callId, event.name);
        emit({ kind: "tool-start", turnId: current.id, call: { id: callId, tool: claudeRuntimeTool(event.name) }, input: event.input });
        return;
      }
      case "tool-end":
        if (event.id === undefined) return;
        emit({ kind: "tool-end", turnId: current.id, callId: event.id, status: event.isError ? "failed" : "success" });
        return;
      case "result": {
        const usage = event.usage ? { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens,
          ...(event.usage.costUsd === undefined ? {} : { costUsd: event.usage.costUsd }),
          ...(event.usage.contextTokens === undefined ? {} : { contextTokens: event.usage.contextTokens }) } : undefined;
        current.result = !event.isError && event.source === "message"
          ? { status: "success", ...(event.detail === undefined ? {} : { answer: event.detail }), ...(usage ? { usage } : {}) }
          : { status: "failed", ...(usage ? { usage } : {}), failure: {
              code: event.source === "message" ? "failed" : "incomplete",
              ...(event.source === "message" ? {} : { reason: event.source }),
              ...(event.detail === undefined ? {} : { lastMessage: event.detail }),
            } };
        return;
      }
    }
  };

  const createLoop = (): ClaudeExecutionLoop | ClaudeResidentLoop => execution.kind === "resident-loop"
    ? createClaudeResidentLoop({ createSdk, buildSession: build, settlement: execution.settlement, onEvent: observe })
    : createClaudeExecutionLoop({
        createSdk, buildTurn: build,
        continuation: { kind: execution.continuation === "conversation" ? "resume-child" : "oneshot" },
        settlement: execution.settlement === "result-required" ? { kind: "result-required", watchdogMs: execution.watchdogMs } : { kind: "result" },
        onEvent: observe,
      });
  const loop = createLoop();
  try { await loop.start(); }
  catch (error) { await loop.dispose().catch(() => undefined); throw error; }
  const resident = execution.kind === "resident-loop" ? loop as ClaudeResidentLoop : null;
  const id: RuntimeSessionId = { runtime: "claude", id: randomUUID() };

  const settle = (current: Turn, result: RuntimeTurnResult): void => {
    if (active !== current) return;
    active = null;
    if (!current.started && result.status !== "success") emit({ kind: "input-cancelled", turnId: current.id, inputId: current.id });
    else if (!current.started) emit({ kind: "input-started", turnId: current.id, inputId: current.id });
    emit({ kind: "turn-ended", turnId: current.id, result });
    if (sessionEnded) emit({ kind: "session-ended" });
  };

  return {
    id,
    capabilities,
    events: stream.events,
    async send(next) {
      if (sessionEnded) throw new RuntimeError("disconnected", "agent_session_ended");
      if (closing || active || seen.has(next.id)) throw new RuntimeError("invalid-request", "Claude session is closed, busy, or the input id was reused");
      seen.add(next.id);
      limits = next.limits;
      const current: Turn = { id: next.id, started: false, cancelled: false, tools: new Map() };
      active = current;
      void loop.run(claudeInput(next.content)).then(
        // A loop that closed without any result (settlement "result") reports nothing; the turn is incomplete without a reason.
        () => settle(current, current.cancelled ? CANCELLED : current.result ?? { status: "failed", failure: { code: "incomplete" } }),
        (error: unknown) => settle(current, current.cancelled ? CANCELLED : { status: "failed", failure: {
          code: "failed", reason: "error", ...(error instanceof Error ? { message: error.message } : {}) } }),
      );
    },
    ...(resident ? {
      async steer(next: RuntimeInput) {
        if (closing || !active || active.cancelled || seen.has(next.id)) throw new RuntimeError("invalid-request", "No running Claude turn");
        if (!resident.steer(claudeInput(next.content), next.id)) throw new RuntimeError("invalid-request", "Claude turn cannot accept input");
        seen.add(next.id);
      },
      async getContextUsage() {
        return contextOf(await resident.contextUsage());
      },
    } : {}),
    async interrupt() {
      if (!active) return;
      active.cancelled = true;
      loop.cancel();
    },
    async respondToPermission() {
      throw new RuntimeError("invalid-request", "This Claude execution asks no permissions");
    },
    close() {
      closing ??= (async () => {
        if (active) active.cancelled = true;
        await loop.dispose().catch(() => undefined);
        if (active) settle(active, CANCELLED);
        emit({ kind: "session-ended" });
      })();
      return closing;
    },
  };
}

export type { ClaudeGatewaySdkOptions };
