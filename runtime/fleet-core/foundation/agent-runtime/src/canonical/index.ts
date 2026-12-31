// Host-only execution contract. Nothing here depends on a provider SDK or a Fleet role.
// A caller opens a session on a RuntimePort and reads RuntimeEvent only; which provider runs it is
// decided by the model's catalog provider, never by a branch on the event shape.

export type RuntimeId = "claude" | "antigravity" | "codex";

/** What a runtime can do. A caller hides or degrades a feature on `false`; absent means false. */
export type RuntimeCapability =
  | "replace-instructions"
  | "image-input" | "structured-output" | "turn-limit" | "budget-limit"
  | "steer" | "change-model" | "change-effort" | "command-catalog"
  | "context-breakdown" | "compact-request" | "compact-events" | "tasks" | "stop-task"
  /** Optional additions (absent means false): agent catalog, skill re-read, moving work to the background. */
  | "agent-catalog" | "skill-catalog" | "background-tasks"
  /** Every streamed text block is followed by one `text` event with `complete: true` carrying the whole block. */
  | "complete-text";
export type RuntimeCapabilities = Readonly<Partial<Record<RuntimeCapability, boolean>>>;

export type RuntimeFailureCode =
  | "unsupported" | "invalid-request" | "authentication-required"
  /** The session is already running a turn. Says nothing about the chosen model or account. */
  | "busy"
  | "rate-limited" | "context-limit" | "cancelled" | "disconnected" | "incomplete" | "failed";
export interface RuntimeFailure {
  readonly code: RuntimeFailureCode;
  /** Safe explanation only, never provider stderr, raw RPC errors, credentials, or account metadata. */
  readonly message?: string;
  /**
   * Optional provider vocabulary for a failed turn, passed through as the provider closed it (Claude: result `error`
   * or `subtype`, e.g. "authentication_failed"; "watchdog" / "incomplete" when the runtime closed the turn itself).
   */
  readonly reason?: string;
  readonly details?: string;
  /** The provider's closing text for this turn, if any. */
  readonly lastMessage?: string;
  /** The provider's API error class (Claude `api_error`, e.g. "usage_limit_reached"). */
  readonly apiError?: string;
}
export class RuntimeError extends Error implements RuntimeFailure {
  constructor(readonly code: RuntimeFailureCode, message?: string) {
    super(message ?? code);
    this.name = "RuntimeError";
  }
}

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
  /** `input` replaces the tool input (an interactive tool receives the person's answers here). */
  | { readonly decision: "allow-once"; readonly input?: Readonly<Record<string, unknown>> }
  | { readonly decision: "deny"; readonly reason?: string };
export interface RuntimePermissionRequest {
  readonly id: string;
  readonly call: RuntimeToolCall;
  readonly input?: unknown;
  readonly title?: string;
  readonly kind?: string;
}

/** An MCP server the session receives. Header/env values may carry MCP credentials, never the model provider's. */
export type RuntimeMcpEndpoint = {
  readonly name: string;
  /** Request direct tool declarations on runtimes that defer MCP servers by default. */
  readonly alwaysLoad?: boolean;
} & (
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
export type RuntimeContextSource = "measured" | "estimated";
export interface RuntimeContextUsage {
  /** Independent origins. A measured 40/500000 can have an entirely estimated split.
   * A split and all its detail rows share one source. Never mix estimates into a reported split.
   * Omitted sources on legacy reports mean measured. Missing counts remain unknown. */
  readonly totalSource?: RuntimeContextSource;
  readonly breakdownSource?: RuntimeContextSource;
  /** Context occupancy, not the sum of input tokens billed across model calls. Omitted values are unknown. */
  readonly usedTokens?: number;
  /** Host-framed reports use the host window and threshold when available. Defaults to runtime coordinates. */
  readonly windowSource?: "runtime" | "host";
  readonly windowTokens?: number;
  /** Null means automatic compaction is disabled; omitted means the threshold is unknown. */
  readonly compactAtTokens?: number | null;
  readonly breakdown?: readonly { readonly label: string; readonly tokens: number; readonly deferred?: boolean }[];
  /** Optional detail rows of the breakdown. */
  readonly memoryFiles?: readonly { readonly path: string; readonly tokens: number }[];
  readonly mcpTools?: readonly { readonly name: string; readonly server?: string; readonly tokens: number }[];
  readonly skills?: readonly { readonly name: string; readonly tokens: number; readonly source?: string; readonly plugin?: string; readonly pluginId?: string; readonly path?: string }[];
}
/** A subagent the session can delegate to. */
export interface RuntimeAgent {
  readonly name: string;
  readonly description?: string;
  /** Null follows the parent session's model. */
  readonly model?: string | null;
}
/** One row of a multi-agent task's progress (a phase header or one agent of it). */
export type RuntimeTaskStep =
  | { readonly type: "phase"; readonly title: string }
  | { readonly type: "agent"; readonly phase?: string; readonly label?: string; readonly state?: string;
      readonly tokens?: number; readonly toolCalls?: number; readonly durationMs?: number; readonly result?: string;
      /** Stable slot of this row within the task. */
      readonly index?: number; readonly agentId?: string };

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
  /** Context occupancy after the turn's last model call, when observed. */
  readonly contextTokens?: number;
}
export type RuntimeTurnResult = {
  readonly durationMs?: number;
  readonly usage?: RuntimeTurnUsage;
} & (
  | { readonly status: "success"; readonly answer?: string; readonly structuredOutput?: unknown }
  | { readonly status: "failed"; readonly failure: RuntimeFailure }
  | { readonly status: "cancelled" }
);

/** Host-only evidence from a built-in image read. Never forward the source to a display journal. */
export type RuntimeReadImage = { readonly base64: string } | { readonly path: string };

type TurnEvent = { readonly turnId: string } & (
  | { readonly kind: "input-started"; readonly inputId: string }
  | { readonly kind: "input-cancelled"; readonly inputId: string }
  /** A streamed chunk; with `complete` the whole block (see the "complete-text" capability). */
  | { readonly kind: "text"; readonly text: string; readonly parentToolCallId?: string; readonly complete?: true }
  | { readonly kind: "thinking"; readonly text: string; readonly parentToolCallId?: string }
  | { readonly kind: "tool-start"; readonly call: RuntimeToolCall; readonly input?: unknown; readonly title?: string }
  /** `input` arrives here when the call started before its input was complete. */
  | { readonly kind: "tool-update"; readonly callId: string; readonly status?: string; readonly title?: string; readonly diff?: string; readonly input?: unknown; readonly parentToolCallId?: string }
  | { readonly kind: "tool-end"; readonly callId: string; readonly status: "success" | "failed" | "cancelled"; readonly output?: unknown; readonly readImage?: RuntimeReadImage; readonly parentToolCallId?: string }
  | { readonly kind: "permission-requested"; readonly request: RuntimePermissionRequest }
  | { readonly kind: "permission-ended"; readonly requestId: string; readonly outcome: "answered" | "cancelled" }
  | { readonly kind: "turn-ended"; readonly result: RuntimeTurnResult }
  /** Optional: a model request began (including a retry). */
  | { readonly kind: "model-request" }
  /**
   * Optional: the runtime opened a turn the host did not send (a finished background task woke the model). Its turnId is
   * runtime-assigned and it ends with one turn-ended like any other turn.
   */
  | { readonly kind: "turn-started"; readonly by: "runtime" }
);

export type RuntimeEvent = { readonly sequence: number } & (
  | TurnEvent
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "context"; readonly usage: RuntimeContextUsage }
  | { readonly kind: "cwd"; readonly cwd: string }
  /** Live child artifacts only. Never persist this path or relay it to a client. */
  | { readonly kind: "artifacts"; readonly dir: string }
  /** Host-only provider session identity for resume/cleanup. Never relay to a client or display journal. */
  | { readonly kind: "provider-session"; readonly sessionId: string; readonly storagePath?: string }
  | { readonly kind: "commands-changed" }
  | { readonly kind: "task"; readonly taskId: string; readonly runId?: string; readonly parentToolCallId?: string;
      readonly phase: "started" | "updated" | "ended"; readonly description?: string; readonly progress?: string;
      readonly background?: boolean; readonly depth?: number; readonly agent?: string;
      readonly outcome?: "success" | "failed" | "cancelled";
      /** Optional detail: what runs the task, its workflow name, accumulated usage, last tool, final report, output file. */
      readonly taskKind?: "agent" | "shell" | "workflow" | "other"; readonly workflow?: string;
      readonly usage?: { readonly tokens?: number; readonly toolCalls?: number; readonly durationMs?: number };
      readonly lastTool?: string; readonly summary?: string; readonly outputFile?: string;
      readonly steps?: readonly RuntimeTaskStep[] }
  /** Optional: the complete list of live tasks (replaces any previous list). */
  | { readonly kind: "tasks"; readonly tasks: readonly { readonly taskId: string; readonly taskKind?: "agent" | "shell" | "workflow" | "other" }[] }
  /**
   * Optional: a subagent this session itself called, for a runtime that reports no `task` for it. `running` and `ended`
   * appear only when the CLI said so; `refused` takes back a call that never started. It does not claim background work.
   */
  | { readonly kind: "subagent"; readonly id: string; readonly phase: "called"; readonly label?: string; readonly agent?: string; readonly running?: true }
  | { readonly kind: "subagent"; readonly id: string; readonly phase: "ended"; readonly outcome: "success" | "failed" | "cancelled" }
  | { readonly kind: "subagent"; readonly id: string; readonly phase: "refused" }
  /** Optional: what the session advertised to the model (tool names, skill names). */
  | { readonly kind: "inventory"; readonly tools?: readonly string[]; readonly skills?: readonly string[] }
  /** Optional: the provider dropped the conversation context (a clear). */
  | { readonly kind: "context-cleared" }
  /** Optional: a runtime without "compact-events" never emits it. */
  | { readonly kind: "compaction"; readonly phase: "started" | "completed" | "failed";
      readonly trigger?: "auto" | "manual"; readonly beforeTokens?: number; readonly afterTokens?: number;
      readonly summary?: string; readonly durationMs?: number; readonly error?: string }
  | { readonly kind: "session-ended"; readonly failure?: RuntimeFailure }
);

export interface RuntimeOpenRequest extends RuntimeModelSelection {
  readonly cwd: string;
  /** Additional work locations; not a filesystem sandbox. */
  readonly additionalRoots?: readonly string[];
  /** Additional skill parent directories (`<root>/<skill-name>/SKILL.md`) for runtimes with native extra skill roots (e.g. Codex). */
  readonly skillRoots?: readonly string[];
  readonly title?: string;
  readonly instructions?: RuntimeInstructions;
  readonly mcp?: readonly RuntimeMcpEndpoint[];
  /** Persist the provider CLI session in the isolated account home so a later child may resume it. Defaults to false. */
  readonly persistSession?: boolean;
  /** Attempt to resume this provider session id inside the selected account home instead of starting a fresh one. */
  readonly resumeSessionId?: string;
  /** Opt out of provider-side system prompt snapshotting on resume when instructions changed. */
  readonly systemPromptSnapshot?: boolean;
  /** Stops startup only; closing a returned session is the caller's responsibility. */
  readonly signal?: AbortSignal;
}

export interface RuntimeSession {
  readonly capabilities: RuntimeCapabilities;
  /**
   * Single-consumer, strictly increasing sequence for this open connection. In live turns,
   * input-started means consumption is evidenced, not queued. Every admitted input receives exactly one
   * started/cancelled event. There is one turn-ended per admitted primary turn, including on disconnect, and
   * no later events for that turn. Context and task notifications can outlive it. Session-ended is last.
   */
  readonly events: AsyncIterable<RuntimeEvent>;
  /** Admits one primary turn while idle; completion arrives only via events. */
  send(turn: RuntimeTurn): Promise<void>;
  /**
   * Admits input into the active turn, not a second logical turn. A displaced wire request must not end the turn twice.
   * Resolves once the input is the provider's to account for. A rejection means the model will never see it, so the
   * caller still owns it and no input-started or input-cancelled event follows.
   */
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
  /** Subagents this session can delegate to; undefined when the runtime could not answer now. */
  listAgents?(): Promise<readonly RuntimeAgent[] | undefined>;
  /** Re-reads skills from disk and lists them; undefined when the runtime could not answer now. */
  listSkills?(): Promise<readonly RuntimeCommand[] | undefined>;
  /** Moves running foreground work (one call, or all) to the background. Resolves whether anything moved. */
  backgroundTasks?(toolCallId?: string): Promise<boolean>;
  /** Acknowledges a request, not completion. Without a confirmed signal, never synthesize a completed event. */
  requestCompaction?(): Promise<void>;
  /** Closes this connection without deleting saved history or closing other sessions. Idempotent. */
  close(): Promise<void>;
}

export interface RuntimePort {
  readonly id: RuntimeId;
  readonly capabilities: RuntimeCapabilities;
  /**
   * Never silently substitute a runtime, model or instruction mode: an unsupported request rejects
   * with RuntimeError("unsupported"). A failed open closes any partial session it created.
   */
  open(request: RuntimeOpenRequest): Promise<RuntimeSession>;
}
