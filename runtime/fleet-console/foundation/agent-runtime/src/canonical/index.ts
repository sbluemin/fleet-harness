// Host-only execution boundary. Nothing here depends on a provider SDK or a Fleet role.

export type RuntimeId = "claude" | "antigravity";
/** Opaque provider coordinates, not Fleet conversation IDs, account IDs, or credentials. */
export interface RuntimeSessionId {
  readonly runtime: RuntimeId;
  readonly id: string;
}
export interface RuntimeModelId {
  readonly runtime: RuntimeId;
  readonly id: string;
}

export type RuntimeCapability =
  | "load" | "resume" | "assign-session-id" | "replace-instructions"
  | "image-input" | "no-tools" | "structured-output" | "turn-limit" | "budget-limit"
  | "steer" | "model-catalog" | "change-model" | "change-effort" | "command-catalog"
  | "mcp-stdio" | "mcp-http" | "context-breakdown" | "compact-request" | "compact-events"
  | "tasks" | "stop-task";
export type RuntimeSupport = "supported" | "unsupported" | "unknown";
/** Missing is unknown. This is an availability hint, never proof that a concrete policy or binding can be enforced. */
export type RuntimeCapabilities = Readonly<Partial<Record<RuntimeCapability, RuntimeSupport>>>;

export type RuntimeFailureCode =
  | "unsupported" | "invalid-request" | "policy-unavailable" | "mcp-unavailable"
  | "session-not-found" | "authentication-required" | "rate-limited" | "context-limit"
  | "cancelled" | "disconnected" | "incomplete" | "failed";
export interface RuntimeFailure {
  readonly code: RuntimeFailureCode;
  /** Safe explanation only, never provider stderr, raw RPC errors, credentials, or account metadata. */
  readonly message?: string;
}
export class RuntimeError extends Error implements RuntimeFailure {
  constructor(readonly code: RuntimeFailureCode, message?: string) {
    super(message ?? code);
    this.name = "RuntimeError";
  }
}

/** Call after any adapter negotiation and before admitting the requested operation. Unknown is not support. */
export function requireRuntimeCapabilities(capabilities: RuntimeCapabilities, ...required: readonly RuntimeCapability[]): void {
  for (const capability of required) {
    if (capabilities[capability] !== "supported") {
      throw new RuntimeError("unsupported", `Runtime does not confirm support for ${capability}`);
    }
  }
}

export type RuntimeSessionOrigin =
  | { readonly mode: "new"; readonly requestedId?: RuntimeSessionId }
  | { readonly mode: "load"; readonly session: RuntimeSessionId }
  | { readonly mode: "resume"; readonly session: RuntimeSessionId };
export type RuntimeInstructions = { readonly mode: "append" | "replace"; readonly text: string };

export type RuntimeTool =
  | { readonly source: "builtin"; readonly name: string }
  | { readonly source: "mcp"; readonly server: string; readonly name: string };
export interface RuntimeToolCall {
  /** Unique within this open session, not an authorization token. */
  readonly id: string;
  readonly tool: RuntimeTool;
  readonly parentToolCallId?: string;
}
export type RuntimePermissionDecision =
  | { readonly decision: "allow-once" }
  | { readonly decision: "deny"; readonly reason?: string };
export interface RuntimePermissionRequest {
  readonly id: string;
  readonly call: RuntimeToolCall;
  readonly input?: unknown;
  readonly title?: string;
  readonly kind?: string;
}

/** Every supplied restriction is mandatory. A prompt or an optional approval callback is not enforcement. */
export interface RuntimePolicy {
  readonly settings?: "isolated";
  readonly ambientMcp?: "deny";
  readonly tools?:
    | { readonly mode: "none" }
    /** If specified, allowBuiltins is exhaustive (even when empty). Deny takes precedence; MCP is scoped separately. */
    | { readonly mode: "restrict"; readonly allowBuiltins?: readonly string[]; readonly denyBuiltins?: readonly string[] };
  readonly beforeTool?: {
    /** Omitted means all tools, including nested invocations. */
    readonly tools?: readonly RuntimeTool[];
    /** Missing/failed decision denies. An allow never overrides other policy restrictions or approves user interaction. */
    decide(call: RuntimeToolCall & { readonly input?: unknown; readonly cwd?: string }, signal: AbortSignal):
      RuntimePermissionDecision | Promise<RuntimePermissionDecision>;
  };
}

/** Private adapter inputs. Header/env values may carry MCP credentials, never the model provider's credentials. */
export type RuntimeMcpEndpoint = { readonly name: string } & (
  | { readonly transport: "stdio"; readonly command: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> }
  | { readonly transport: "http"; readonly url: string; readonly headers?: Readonly<Record<string, string>> }
);
export interface RuntimeMcpLease {
  readonly endpoints: readonly RuntimeMcpEndpoint[];
  /** Cancel this session's in-flight calls and turn grants without invalidating its connection for the next turn. */
  cancelPending(): void | Promise<void>;
  /** Revoke this session's credentials, calls and grants. Idempotent; never closes a shared listener. */
  release(): void | Promise<void>;
}
export interface RuntimeMcpBinding {
  /** The host supplies a binder already scoped to the caller and role. A rejected bind cleans up its partial allocation. */
  bind(request: { readonly runtime: RuntimeId; readonly origin: RuntimeSessionOrigin; readonly signal: AbortSignal }): Promise<RuntimeMcpLease>;
}

export interface RuntimeModel {
  readonly model: RuntimeModelId;
  readonly label: string;
  /** Undefined = unknown; empty = no effort options. Keys are runtime/model-specific. */
  readonly efforts?: readonly { readonly id: string; readonly label: string }[];
  readonly defaultEffort?: string;
}
export interface RuntimeModelSelection {
  readonly model: RuntimeModelId;
  /** Null explicitly resets effort to the model default. */
  readonly effort?: string | null;
}
export interface RuntimeCommand {
  readonly name: string;
  readonly description?: string;
  readonly argumentHint?: string;
  readonly aliases?: readonly string[];
}
export interface RuntimeContextUsage {
  /** Context occupancy, not the sum of input tokens billed across model calls. Omitted values are unknown. */
  readonly usedTokens?: number;
  readonly windowTokens?: number;
  /** Null means automatic compaction is disabled; omitted means the threshold is unknown. */
  readonly compactAtTokens?: number | null;
  readonly breakdown?: readonly { readonly label: string; readonly tokens: number; readonly deferred?: boolean }[];
}

export type RuntimeInputBlock =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; readonly base64: string };
export interface RuntimeInput {
  /** Host-assigned, unique in this open session. The primary input ID is also the turn ID. */
  readonly id: string;
  readonly content: string | readonly RuntimeInputBlock[];
}
export interface RuntimeTurn extends RuntimeInput {
  /** Required if specified. Do not downgrade to a textual answer; the caller owns schema/result validation. */
  readonly output?: { readonly schema: Readonly<Record<string, unknown>> };
  readonly limits?: { readonly modelTurns?: number; readonly budgetUsd?: number };
  readonly signal?: AbortSignal;
}
export interface RuntimeTurnUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}
export type RuntimeTurnResult = {
  readonly durationMs?: number;
  readonly usage?: RuntimeTurnUsage;
} & (
  | { readonly status: "success"; readonly answer?: string; readonly structuredOutput?: unknown }
  | { readonly status: "failed"; readonly failure: RuntimeFailure }
  | { readonly status: "cancelled" }
);

type TurnEvent = { readonly turnId: string } & (
  | { readonly kind: "input-started"; readonly inputId: string }
  | { readonly kind: "input-cancelled"; readonly inputId: string }
  | { readonly kind: "text"; readonly text: string; readonly parentToolCallId?: string }
  | { readonly kind: "thinking"; readonly text: string; readonly parentToolCallId?: string }
  | { readonly kind: "tool-start"; readonly call: RuntimeToolCall; readonly input?: unknown; readonly title?: string }
  | { readonly kind: "tool-update"; readonly callId: string; readonly status?: string; readonly title?: string; readonly diff?: string }
  | { readonly kind: "tool-end"; readonly callId: string; readonly status: "success" | "failed" | "cancelled"; readonly output?: unknown }
  | { readonly kind: "permission-requested"; readonly request: RuntimePermissionRequest }
  | { readonly kind: "permission-ended"; readonly requestId: string; readonly outcome: "answered" | "cancelled" }
  | { readonly kind: "turn-ended"; readonly result: RuntimeTurnResult }
);

/** Replay is transcript data only, not a source of live tools, permissions, or turn settlements. */
export type RuntimeHistoryEvent =
  | { readonly kind: "history-message"; readonly role: "user" | "assistant"; readonly content: RuntimeInput["content"] }
  | { readonly kind: "history-end" };

export type RuntimeEvent = { readonly sequence: number } & (
  | TurnEvent
  | RuntimeHistoryEvent
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "context"; readonly usage: RuntimeContextUsage }
  | { readonly kind: "cwd"; readonly cwd: string }
  | { readonly kind: "commands-changed" }
  | { readonly kind: "task"; readonly taskId: string; readonly runId?: string; readonly parentToolCallId?: string;
      readonly phase: "started" | "updated" | "ended"; readonly description?: string; readonly progress?: string;
      readonly background?: boolean; readonly depth?: number; readonly agent?: string;
      readonly outcome?: "success" | "failed" | "cancelled" }
  | { readonly kind: "compaction"; readonly phase: "started" | "completed" | "failed";
      readonly trigger?: "auto" | "manual"; readonly beforeTokens?: number; readonly afterTokens?: number;
      readonly summary?: string }
  | { readonly kind: "session-ended"; readonly failure?: RuntimeFailure }
);

export interface RuntimeOpenRequest extends RuntimeModelSelection {
  readonly origin: RuntimeSessionOrigin;
  readonly cwd: string;
  /** Additional work locations; not a filesystem sandbox. */
  readonly additionalRoots?: readonly string[];
  readonly title?: string;
  readonly instructions?: RuntimeInstructions;
  /** Reject open unless these capabilities are confirmed, in addition to those implied by the supplied options. */
  readonly requires?: readonly RuntimeCapability[];
  readonly policy?: RuntimePolicy;
  readonly mcp?: RuntimeMcpBinding;
  /** Stops startup only; closing a returned session is the caller's responsibility. */
  readonly signal?: AbortSignal;
}

export interface RuntimeSession {
  readonly id: RuntimeSessionId;
  readonly capabilities: RuntimeCapabilities;
  /**
   * Single-consumer, strictly increasing sequence for this open connection. Load buffers replay as a prefix
   * and ends it with exactly one history-end even when empty; new/resume never emit history. Replay does not
   * reopen old permission requests. In live turns, input-started means consumption is evidenced, not queued.
   * Every admitted input receives exactly one started/cancelled event. Started precedes that input's output;
   * pending permissions and unstarted inputs are settled before turn-ended. A tool-end follows its tool-start
   * when a result is known (interrupted or disconnected tools may have only a start).
   * There is one turn-ended per admitted primary turn, including on disconnect; no later events for that turn.
   * Background, context and task notifications can outlive it. Session-ended is last, after cleanup.
   */
  readonly events: AsyncIterable<RuntimeEvent>;
  /** Admits one primary turn while idle; completion arrives only via events. Reject unsupported required options before admission. */
  send(turn: RuntimeTurn): Promise<void>;
  /** Admits input into the active turn, not a second logical turn. A displaced wire request must not end the turn twice. */
  steer?(input: RuntimeInput): Promise<void>;
  /** Stops the active turn, cancels pending permissions/calls/grants, and waits for turn settlement. */
  interrupt(): Promise<void>;
  /** Accepts an answer only for a still-pending request in this session; never grants standing permission. */
  respondToPermission(requestId: string, decision: RuntimePermissionDecision): Promise<void>;
  /** Changes model/effort only while idle. */
  configure?(selection: RuntimeModelSelection): Promise<void>;
  listModels?(): Promise<readonly RuntimeModel[] | undefined>;
  listCommands?(): Promise<readonly RuntimeCommand[] | undefined>;
  getContextUsage?(): Promise<RuntimeContextUsage | undefined>;
  stopTask?(taskId: string): Promise<void>;
  /** Acknowledges a request, not completion. Without a confirmed signal, never synthesize a completed event. */
  requestCompaction?(): Promise<void>;
  /** Closes this connection and releases its MCP lease, without deleting saved history or closing other sessions. Idempotent. */
  close(): Promise<void>;
}

export interface RuntimePort {
  readonly id: RuntimeId;
  readonly capabilities: RuntimeCapabilities;
  /** Undefined is unknown, not an empty roster. Some runtimes discover models only on an open session. */
  listModels?(): Promise<readonly RuntimeModel[] | undefined>;
  /**
   * Reject mismatched model/session tags or unsupported requested behavior; never silently substitute a runtime,
   * model, open mode, instruction mode or security policy. Establish mandatory policy before any tool execution.
   * Bind fresh MCP authority on each new connection, including load/resume and adapter-internal reconnects.
   * Revoke the previous lease before activating another one. If a provider open would restore stale authority
   * or bypass current policy, do not attempt it. Without a binder
   * there is no Fleet MCP authority. If required policy or bindings cannot be applied, reject with
   * policy-unavailable or mcp-unavailable, close any partial session and release acquired resources.
   * Keep endpoint secrets out of events, errors and Fleet persistence; release the lease on close, failure or process loss.
   */
  open(request: RuntimeOpenRequest): Promise<RuntimeSession>;
}

/** Shared preflight after runtime negotiation, before creating or restoring a provider session. */
export function checkRuntimeOpen(runtime: RuntimeId, capabilities: RuntimeCapabilities, request: RuntimeOpenRequest): void {
  const coordinate = request.origin.mode === "new" ? request.origin.requestedId : request.origin.session;
  if (request.model.runtime !== runtime || (coordinate && coordinate.runtime !== runtime)) {
    throw new RuntimeError("invalid-request", "Model or session belongs to another runtime");
  }
  if (request.policy?.tools?.mode === "none" && request.mcp) {
    throw new RuntimeError("invalid-request", "A tool-free session cannot bind MCP servers");
  }
  const required = new Set(request.requires);
  if (request.origin.mode !== "new") required.add(request.origin.mode);
  else if (request.origin.requestedId) required.add("assign-session-id");
  if (request.instructions?.mode === "replace") required.add("replace-instructions");
  if (request.policy?.tools?.mode === "none") required.add("no-tools");
  requireRuntimeCapabilities(capabilities, ...required);
}

/** Shared preflight for requested turn behavior; the adapter still validates its input and enforces its limits. */
export function checkRuntimeTurn(capabilities: RuntimeCapabilities, turn: RuntimeTurn): void {
  const required: RuntimeCapability[] = [];
  if (turn.output) required.push("structured-output");
  if (turn.limits?.modelTurns !== undefined) required.push("turn-limit");
  if (turn.limits?.budgetUsd !== undefined) required.push("budget-limit");
  if (typeof turn.content !== "string" && turn.content.some(block => block.kind === "image")) required.push("image-input");
  requireRuntimeCapabilities(capabilities, ...required);
}
