// Host-only execution contract. Nothing here depends on a provider SDK or a Fleet role.
// A caller opens a session on a RuntimePort and reads RuntimeEvent only; which provider runs it is
// decided by the model's catalog provider, never by a branch on the event shape.

export type RuntimeId = "claude" | "antigravity";

/** Opaque provider coordinate, not a Fleet conversation ID, account ID, or credential. */
export interface RuntimeSessionId {
  readonly runtime: RuntimeId;
  readonly id: string;
}

/** What a runtime can do. A caller hides or degrades a feature on `false`; absent means false. */
export type RuntimeCapability =
  | "load" | "resume" | "assign-session-id" | "replace-instructions"
  | "image-input" | "structured-output" | "turn-limit" | "budget-limit"
  | "steer" | "change-model" | "change-effort" | "command-catalog"
  | "context-breakdown" | "compact-request" | "compact-events" | "tasks" | "stop-task";
export type RuntimeCapabilities = Readonly<Partial<Record<RuntimeCapability, boolean>>>;

export type RuntimeFailureCode =
  | "unsupported" | "invalid-request" | "session-not-found" | "authentication-required"
  | "rate-limited" | "context-limit" | "cancelled" | "disconnected" | "incomplete" | "failed";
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

export type RuntimeSessionOrigin =
  | { readonly mode: "new"; readonly requestedId?: RuntimeSessionId }
  /** Restore a saved session and replay its transcript as history events. */
  | { readonly mode: "load"; readonly session: RuntimeSessionId }
  /** Restore a saved session without replay. */
  | { readonly mode: "resume"; readonly session: RuntimeSessionId };
export type RuntimeInstructions = { readonly mode: "append" | "replace"; readonly text: string };

export type RuntimeTool =
  | { readonly source: "builtin"; readonly name: string }
  | { readonly source: "mcp"; readonly server: string; readonly name: string };
export interface RuntimeToolCall {
  /** Unique within this open session. */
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

/** An MCP server the session receives. Header/env values may carry MCP credentials, never the model provider's. */
export type RuntimeMcpEndpoint = { readonly name: string } & (
  | { readonly transport: "stdio"; readonly command: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> }
  | { readonly transport: "http"; readonly url: string; readonly headers?: Readonly<Record<string, string>> }
);

/** `model` and `effort` are the runtime's own ids; the catalog (models.json) is where they are declared. */
export interface RuntimeModelSelection {
  readonly model: string;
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
  /** Optional: a runtime without "compact-events" never emits it. */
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
  readonly mcp?: readonly RuntimeMcpEndpoint[];
  /** Stops startup only; closing a returned session is the caller's responsibility. */
  readonly signal?: AbortSignal;
}

export interface RuntimeSession {
  readonly id: RuntimeSessionId;
  readonly capabilities: RuntimeCapabilities;
  /**
   * Single-consumer, strictly increasing sequence for this open connection. Load buffers replay as a prefix
   * and ends it with exactly one history-end even when empty; new/resume never emit history. In live turns,
   * input-started means consumption is evidenced, not queued. Every admitted input receives exactly one
   * started/cancelled event. There is one turn-ended per admitted primary turn, including on disconnect, and
   * no later events for that turn. Context and task notifications can outlive it. Session-ended is last.
   */
  readonly events: AsyncIterable<RuntimeEvent>;
  /** Admits one primary turn while idle; completion arrives only via events. */
  send(turn: RuntimeTurn): Promise<void>;
  /** Admits input into the active turn, not a second logical turn. A displaced wire request must not end the turn twice. */
  steer?(input: RuntimeInput): Promise<void>;
  /** Stops the active turn, cancels its pending permissions, and waits for turn settlement. */
  interrupt(): Promise<void>;
  /** Accepts an answer only for a still-pending request in this session. */
  respondToPermission(requestId: string, decision: RuntimePermissionDecision): Promise<void>;
  /** Changes model/effort only while idle. */
  configure?(selection: RuntimeModelSelection): Promise<void>;
  /** Slash commands the provider advertises for this session. */
  listCommands?(): Promise<readonly RuntimeCommand[] | undefined>;
  getContextUsage?(): Promise<RuntimeContextUsage | undefined>;
  stopTask?(taskId: string): Promise<void>;
  /** Acknowledges a request, not completion. Without a confirmed signal, never synthesize a completed event. */
  requestCompaction?(): Promise<void>;
  /** Closes this connection without deleting saved history or closing other sessions. Idempotent. */
  close(): Promise<void>;
}

export interface RuntimePort {
  readonly id: RuntimeId;
  readonly capabilities: RuntimeCapabilities;
  /**
   * Never silently substitute a runtime, model, open mode, or instruction mode: an unsupported request rejects
   * with RuntimeError("unsupported"). A failed open closes any partial session it created.
   */
  open(request: RuntimeOpenRequest): Promise<RuntimeSession>;
}
