import {
  RuntimeError,
  type RuntimeCapabilities, type RuntimeCommand, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure,
  type RuntimeInput, type RuntimeInputBlock, type RuntimeMcpEndpoint, type RuntimeModelSelection, type RuntimeOpenRequest,
  type RuntimeSession, type RuntimeSessionId, type RuntimeTool, type RuntimeToolCall,
  type RuntimeTurn, type RuntimeTurnResult,
} from "../canonical/index.js";
import type { AgyProcess } from "./process.js";
import { AGY_MIN_VERSION, isSupportedAgyVersion, parseAgyVersion } from "./version.js";
import { AcpWire, array, count, disconnected, object, text, type Fields, type RpcId } from "./wire.js";

type Event = RuntimeEvent extends infer E ? E extends RuntimeEvent ? Omit<E, "sequence"> : never : never;

const RUNTIME = "antigravity" as const;
const INTERRUPT_DEADLINE_MS = 10_000;
const CLOSE_RPC_DEADLINE_MS = 2_000;
/** Buffered notifications while a session is opening; a long transcript replay is large but bounded. */
const MAX_OPENING_UPDATES = 100_000;

export const invalid = (message: string): RuntimeError => new RuntimeError("invalid-request", message);
const unsupported = (message: string): RuntimeError => new RuntimeError("unsupported", message);
export const asFailure = (error: unknown): RuntimeFailure => error instanceof RuntimeError
  ? { code: error.code, message: error.message }
  : { code: "failed", message: "Antigravity ACP operation failed." };

/** One `session/prompt` on the wire. A steer adds another to the same canonical turn. */
interface Segment {
  readonly inputId: string;
  started: boolean;
  replied: boolean;
}
interface Turn {
  readonly id: string;
  readonly startedAt: number;
  readonly segments: Segment[];
  readonly calls: Map<string, { readonly call: RuntimeToolCall; ended: boolean }>;
  answer: string;
  interrupting?: Promise<void>;
  ended: boolean;
  readonly done: Promise<void>;
  readonly resolveDone: () => void;
  clearAbort?: () => void;
}

/** One open ACP session on its own `agy acp` child. */
export class AgySession implements RuntimeSession {
  private coordinate = "";
  private readonly wire: AcpWire;
  private readonly queue: RuntimeEvent[] = [];
  private wake?: () => void;
  private sequence = 0;
  private consumed = false;
  private finished = false;
  private closing?: Promise<void>;
  private opening = true;
  private readonly openingUpdates: Fields[] = [];
  private caps: Fields = {};
  private supports: Record<string, boolean> = {};
  private config: Fields[] = [];
  /** Model default effort, learned from the provider's value right after a model is selected. */
  private readonly defaultEffort = new Map<string, string | undefined>();
  private commands?: RuntimeCommand[];
  private context?: RuntimeContextUsage;
  private turn?: Turn;
  private compacting?: Promise<unknown>;
  private configuring = false;
  private readonly inputIds = new Set<string>();
  private readonly mcpServers: readonly string[];

  constructor(private readonly request: RuntimeOpenRequest, private readonly child: AgyProcess,
    private readonly clientInfo: { readonly name: string; readonly version: string }) {
    // Longest first, so `mcp_fleet_role_x` is attributed to `fleet_role` before `fleet`.
    this.mcpServers = (request.mcp ?? []).map((endpoint) => endpoint.name).sort((a, b) => b.length - a.length);
    this.wire = new AcpWire(child, (method, params, id) => this.onMessage(method, params, id),
      (error) => { void this.dispose(asFailure(error)).catch(() => {}); });
  }

  get id(): RuntimeSessionId { return { runtime: RUNTIME, id: this.coordinate }; }
  get capabilities(): RuntimeCapabilities { return { ...this.supports }; }

  // ── open ────────────────────────────────────────────────────────────────

  async open(): Promise<void> {
    const request = this.request;
    const init = await this.wire.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: this.clientInfo,
    });
    if (init.protocolVersion !== 1) throw unsupported("The installed agy does not speak ACP protocol version 1.");
    // agy older than AGY_MIN_VERSION lacks what Fleet relies on (older than 1.5.27 even drops tools from a large client tool
    // list). A version agy does not report is let through.
    const reported = text(object(init.agentInfo).version);
    const version = reported === undefined ? null : parseAgyVersion(reported);
    if (version && !isSupportedAgyVersion(version)) throw unsupported(`The installed agy is ${reported}; Fleet needs agy ${AGY_MIN_VERSION} or later.`);
    this.caps = object(init.agentCapabilities);
    const sessionCaps = object(this.caps.sessionCapabilities);
    const promptCaps = object(this.caps.promptCapabilities);
    const appendable = object(object(object(this.caps._meta).antigravity).systemPrompt).append === true;
    this.supports = {
      load: this.caps.loadSession === true, resume: "resume" in sessionCaps,
      "image-input": promptCaps.image === true, steer: true, "change-model": true, "change-effort": true,
      "command-catalog": true, "compact-request": true, "compact-events": false,
      "assign-session-id": false, "replace-instructions": false, "structured-output": false, "turn-limit": false,
      "budget-limit": false, "context-breakdown": false, tasks: false, "stop-task": false,
    };

    const origin = request.origin;
    if (origin.mode !== "new" && !this.supports[origin.mode]) throw unsupported(`The installed agy cannot ${origin.mode} a saved session.`);
    if (request.additionalRoots?.length && !("additionalDirectories" in sessionCaps)) {
      throw unsupported("The installed agy does not accept additional work directories.");
    }
    if (request.instructions && !appendable) throw unsupported("The installed agy does not accept appended instructions.");

    const saved = origin.mode === "new" ? undefined : origin.session.id;
    let replayEnd = 0;
    const opened = await this.wire.call(`session/${origin.mode}`, {
      ...(saved === undefined ? {} : { sessionId: saved }),
      cwd: request.cwd,
      ...(request.additionalRoots?.length ? { additionalDirectories: [...request.additionalRoots] } : {}),
      mcpServers: (request.mcp ?? []).map(wireMcp),
      ...(request.instructions ? { _meta: { antigravity: { systemPrompt: { append: request.instructions.text } } } } : {}),
    }, () => { replayEnd = this.openingUpdates.length; });
    const coordinate = saved ?? text(opened.sessionId);
    if (!coordinate) throw disconnected();
    this.coordinate = coordinate;
    this.readConfig(opened.configOptions);
    const current = this.currentModel();
    if (current !== undefined && !this.defaultEffort.has(current) && origin.mode === "new") {
      this.defaultEffort.set(current, text(this.option("thought_level")?.currentValue));
    }

    const buffered = this.openingUpdates.splice(0);
    if (origin.mode === "load") this.replay(buffered.slice(0, replayEnd));
    this.opening = false;
    for (const update of buffered) this.onUpdate(update, true);
    await this.applySelection(request);
  }

  /** Load streams transcript snapshots before its reply. Keep each call at its first appearance, with its final data. */
  private replay(updates: readonly Fields[]): void {
    const tools = new Map<string, { row: Fields; status: ReturnType<typeof toolOutcome> }>();
    for (const update of updates) {
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") continue;
      const id = text(update.toolCallId);
      if (!id) continue;
      const previous = tools.get(id);
      const row = previous ? { ...previous.row, ...update } : update;
      const status = toolOutcome(update.status) ?? previous?.status;
      tools.set(id, { row, status });
    }

    let role: "user" | "assistant" | undefined;
    let blocks: RuntimeInputBlock[] = [];
    const flush = (): void => {
      if (role && blocks.length) {
        const content = blocks.every((block) => block.kind === "text")
          ? blocks.map((block) => (block as { text: string }).text).join("")
          : mergeText(blocks);
        this.emit({ kind: "history-message", role, content });
      }
      blocks = [];
    };
    for (const update of updates) {
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        const id = text(update.toolCallId);
        if (!id) continue;
        const saved = tools.get(id);
        if (!saved) continue;
        tools.delete(id);
        flush();
        const { row, status } = saved;
        const result = status && { status, ...optional("output", row.rawOutput ?? contentText(array(row.content))) };
        const { tool, input } = this.describeTool(row);
        this.emit({ kind: "history-tool", call: { id, tool },
          ...optional("input", input), ...optional("result", result) });
        continue;
      }
      const next = update.sessionUpdate === "user_message_chunk" ? "user"
        : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
      if (!next) continue;
      const block = inputBlock(object(update.content));
      if (!block) continue;
      if (next !== role) { flush(); role = next; }
      blocks.push(block);
    }
    flush();
    this.emit({ kind: "history-end" });
  }

  // ── events ──────────────────────────────────────────────────────────────

  get events(): AsyncIterable<RuntimeEvent> {
    if (this.consumed) throw invalid("Antigravity session events have a single consumer.");
    this.consumed = true;
    return this.read();
  }

  private async *read(): AsyncIterable<RuntimeEvent> {
    while (true) {
      const event = this.queue.shift();
      if (event) yield event;
      else if (this.finished) return;
      else await new Promise<void>((resolve) => { this.wake = resolve; });
    }
  }

  private emit(event: Event): void {
    if (this.finished) return;
    this.queue.push({ ...event, sequence: ++this.sequence } as RuntimeEvent);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  // ── turns ───────────────────────────────────────────────────────────────

  async send(turn: RuntimeTurn): Promise<void> {
    if (turn.output) throw unsupported("Antigravity does not return structured output.");
    if (turn.limits) throw unsupported("Antigravity does not accept turn or budget limits.");
    if (this.compacting) await this.compacting.catch(() => {});
    this.ensureIdle();
    if (turn.signal?.aborted) throw new RuntimeError("cancelled", "The turn was cancelled before it started.");
    const prompt = this.prompt(turn);
    this.reserve(turn.id);
    let resolveDone!: () => void;
    const state: Turn = {
      id: turn.id, startedAt: Date.now(), segments: [], calls: new Map(), answer: "",
      ended: false, done: new Promise<void>((resolve) => { resolveDone = resolve; }), resolveDone: () => resolveDone(),
    };
    this.turn = state;
    if (turn.signal) {
      const abort = (): void => { void this.interrupt().catch(() => {}); };
      turn.signal.addEventListener("abort", abort, { once: true });
      state.clearAbort = () => turn.signal?.removeEventListener("abort", abort);
    }
    this.dispatch(state, turn.id, prompt);
  }

  /**
   * agy has no steer request: a second `session/prompt` while one runs closes the first early with `end_turn` and the
   * running agent takes both instructions. Both prompts belong to one canonical turn, which ends once — on the reply to
   * the latest prompt.
   */
  async steer(input: RuntimeInput): Promise<void> {
    this.ensureOpen();
    const turn = this.turn;
    if (!turn || turn.ended || turn.interrupting) throw invalid("There is no running turn to steer.");
    const prompt = this.prompt(input);
    this.reserve(input.id);
    this.dispatch(turn, input.id, prompt);
  }

  private dispatch(turn: Turn, inputId: string, prompt: Fields[]): void {
    const segment: Segment = { inputId, started: false, replied: false };
    turn.segments.push(segment);
    void this.wire.call("session/prompt", { sessionId: this.coordinate, prompt }, (error, reply) => {
      segment.replied = true;
      if (turn.ended) return;
      const stop = text(reply?.stopReason);
      if (segment !== turn.segments.at(-1)) {
        // An earlier prompt displaced by a steer: its early close is the evidence it was taken in.
        if (!error) this.started(turn, segment);
        return;
      }
      const usage = turnUsage(object(reply?.usage));
      if (turn.interrupting || stop === "cancelled") this.settle(turn, { status: "cancelled", ...usage });
      else if (error) this.settle(turn, { status: "failed", failure: asFailure(error) });
      else if (stop === "end_turn") {
        this.started(turn, segment);
        this.settle(turn, { status: "success", answer: turn.answer, ...usage });
      } else {
        this.started(turn, segment);
        this.settle(turn, { status: "failed", failure: { code: stop === "max_tokens" ? "context-limit" : "incomplete",
          message: "Antigravity stopped before completing the turn." }, ...usage });
      }
    }).catch(() => { /* Settled in the reply callback. */ });
  }

  interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn || turn.ended) return Promise.resolve();
    return turn.interrupting ??= (async () => {
      this.wire.notify("session/cancel", { sessionId: this.coordinate });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = await Promise.race([
        turn.done.then(() => false),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), INTERRUPT_DEADLINE_MS); }),
      ]);
      clearTimeout(timer);
      if (late) await this.dispose({ code: "disconnected", message: "Antigravity did not stop the turn in time." }).catch(() => {});
      else if (this.closing) await this.closing.catch(() => {});
      await turn.done;
    })();
  }

  async respondToPermission(): Promise<void> {
    throw unsupported("Antigravity handles tool permissions itself.");
  }

  private started(turn: Turn, segment: Segment): void {
    if (segment.started) return;
    segment.started = true;
    this.emit({ kind: "input-started", turnId: turn.id, inputId: segment.inputId });
  }

  /** Updates carry no prompt id; they belong to the oldest prompt that has not replied yet. */
  private evidence(turn: Turn): void {
    const active = turn.segments.find((segment) => !segment.replied) ?? turn.segments.at(-1);
    if (active) this.started(turn, active);
  }

  private settle(turn: Turn, result: RuntimeTurnResult): void {
    if (turn.ended) return;
    turn.ended = true;
    for (const segment of turn.segments) {
      if (!segment.started) this.emit({ kind: "input-cancelled", turnId: turn.id, inputId: segment.inputId });
    }
    this.emit({ kind: "turn-ended", turnId: turn.id, result: { ...result, durationMs: Date.now() - turn.startedAt } });
    turn.clearAbort?.();
    if (this.turn === turn) this.turn = undefined;
    turn.resolveDone();
  }

  // ── model, commands, context ────────────────────────────────────────────

  async configure(selection: RuntimeModelSelection): Promise<void> {
    if (this.compacting) await this.compacting.catch(() => {});
    this.ensureIdle();
    await this.applySelection(selection);
  }

  /**
   * Model first, then `thought_level` — only when the selected model offers one (Orchestrator models offer none, so
   * nothing is sent for them). agy keeps the previous thought_level across a model switch when the new model offers
   * it, so the value after a switch is not the model's default: a default is known only from `session/new`.
   * A failed selection restores the previous model and effort, so a rejected configure changes nothing.
   */
  private async applySelection(selection: RuntimeModelSelection): Promise<void> {
    this.configuring = true;
    const before = { model: this.currentModel(), effort: text(this.option("thought_level")?.currentValue) };
    try {
      if (selection.model && before.model !== selection.model) await this.setOption("model", selection.model);
      if (selection.effort === undefined) return;
      const effort = this.option("thought_level");
      if (!effort) {
        if (selection.effort === null) return;
        throw invalid(`The Antigravity model ${this.currentModel() ?? selection.model} has no effort levels.`);
      }
      let wanted = selection.effort;
      if (wanted === null) {
        const model = this.currentModel() ?? selection.model;
        wanted = this.defaultEffort.get(model) ?? null;
        if (wanted === null) throw unsupported(`Antigravity does not report the default effort of ${model}; select one explicitly.`);
      }
      if (effort.currentValue !== wanted) await this.setOption("thought_level", wanted);
    } catch (error) {
      await this.restore(before).catch(() => {});
      throw error;
    } finally { this.configuring = false; }
  }

  private async restore(before: { readonly model?: string; readonly effort?: string }): Promise<void> {
    if (this.wire.ended) return;
    if (before.model !== undefined && this.currentModel() !== before.model) await this.setOption("model", before.model);
    if (before.effort !== undefined && this.option("thought_level") && text(this.option("thought_level")?.currentValue) !== before.effort) {
      await this.setOption("thought_level", before.effort);
    }
  }

  async listCommands(): Promise<readonly RuntimeCommand[] | undefined> { return this.commands; }
  async getContextUsage(): Promise<RuntimeContextUsage | undefined> { return this.context; }

  /** Sends `/compact` as agy's own command. agy reports neither start nor completion, so nothing is synthesized. */
  async requestCompaction(): Promise<void> {
    this.ensureIdle();
    const pending = this.wire.call("session/prompt", { sessionId: this.coordinate, prompt: [{ type: "text", text: "/compact" }] });
    this.compacting = pending;
    void pending.catch(() => {}).finally(() => { if (this.compacting === pending) this.compacting = undefined; });
  }

  private currentModel(): string | undefined { return text(this.option("model")?.currentValue); }
  private option(id: string): Fields | undefined { return this.config.find((entry) => entry.id === id || entry.category === id); }
  private readConfig(value: unknown): void { if (Array.isArray(value)) this.config = value.map(object); }
  private async setOption(id: string, value: string): Promise<void> {
    const configId = text(this.option(id)?.id);
    if (!configId) throw unsupported(`The installed agy does not offer a ${id} setting.`);
    const result = await this.wire.call("session/set_config_option", { sessionId: this.coordinate, configId, value });
    this.readConfig(result.configOptions);
  }

  // ── lifecycle ───────────────────────────────────────────────────────────

  close(): Promise<void> { return this.dispose(); }

  dispose(failure?: RuntimeFailure): Promise<void> {
    return this.closing ??= (async () => {
      const turn = this.turn;
      if (turn && !turn.ended) {
        this.settle(turn, failure && !turn.interrupting ? { status: "failed", failure } : { status: "cancelled" });
      }
      if (!this.wire.ended && this.coordinate && "close" in object(this.caps.sessionCapabilities)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          this.wire.call("session/close", { sessionId: this.coordinate }).catch(() => {}),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, CLOSE_RPC_DEADLINE_MS); }),
        ]);
        clearTimeout(timer);
      }
      this.wire.end();
      await this.child.close().catch(() => {});
      this.emit({ kind: "session-ended", ...(failure ? { failure } : {}) });
      this.finished = true;
      const wake = this.wake;
      this.wake = undefined;
      wake?.();
    })();
  }

  // ── inbound ─────────────────────────────────────────────────────────────

  private onMessage(method: string, params: Fields, id?: RpcId): void {
    if (id !== undefined) { this.wire.unsupported(id); return; }
    if (method !== "session/update") return;
    const update = object(params.update);
    if (this.opening) {
      const origin = this.request.origin;
      if (origin.mode === "load" && params.sessionId !== origin.session.id) return;
      if (this.openingUpdates.length >= MAX_OPENING_UPDATES) { this.wire.end(disconnected()); return; }
      this.openingUpdates.push(update);
      return;
    }
    if (params.sessionId === this.coordinate && !this.closing) this.onUpdate(update, false);
  }

  private onUpdate(row: Fields, duringOpen: boolean): void {
    switch (row.sessionUpdate) {
      case "usage_update": {
        this.context = { ...optional("usedTokens", count(row.used)), ...optional("windowTokens", count(row.size)) };
        this.emit({ kind: "context", usage: this.context });
        return;
      }
      case "session_info_update": {
        const title = text(row.title);
        if (title) this.emit({ kind: "title", title });
        return;
      }
      case "available_commands_update": {
        this.commands = array(row.availableCommands).flatMap((entry) => {
          const item = object(entry);
          const name = text(item.name);
          if (!name) return [];
          return [{ name, ...optional("description", text(item.description)), ...optional("argumentHint", text(object(item.input).hint)) }];
        });
        this.emit({ kind: "commands-changed" });
        return;
      }
      case "config_option_update": this.readConfig(row.configOptions); return;
    }
    if (duringOpen) return; // Replay and pre-open chunks are never live turn events.
    const turn = this.turn;
    if (!turn || turn.ended) return; // e.g. `/compact` output: not a turn.
    switch (row.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = object(row.content);
        const chunk = text(content.text);
        if (content.type !== "text" || !chunk) return;
        this.evidence(turn);
        if (row.sessionUpdate === "agent_message_chunk") {
          turn.answer += chunk;
          this.emit({ kind: "text", turnId: turn.id, text: chunk });
        } else this.emit({ kind: "thinking", turnId: turn.id, text: chunk });
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const callId = text(row.toolCallId);
        if (!callId) return;
        this.evidence(turn);
        const known = turn.calls.has(callId);
        this.toolStart(turn, callId, row);
        const seen = turn.calls.get(callId);
        if (!seen || seen.ended) return;
        const status = text(row.status);
        const diff = renderDiff(array(row.content));
        if (known || row.sessionUpdate === "tool_call_update" || diff) {
          this.emit({ kind: "tool-update", turnId: turn.id, callId, ...optional("status", status), ...optional("title", text(row.title)), ...optional("diff", diff) });
        }
        const outcome = toolOutcome(status);
        if (outcome) {
          seen.ended = true;
          this.emit({ kind: "tool-end", turnId: turn.id, callId, status: outcome,
            ...optional("output", row.rawOutput ?? contentText(array(row.content))) });
        }
        return;
      }
    }
  }

  private toolStart(turn: Turn, callId: string, row: Fields): RuntimeToolCall {
    const seen = turn.calls.get(callId);
    if (seen) return seen.call;
    const { tool, input } = this.describeTool(row);
    const call: RuntimeToolCall = { id: callId, tool };
    turn.calls.set(callId, { call, ended: false });
    this.emit({ kind: "tool-start", turnId: turn.id, call, ...optional("input", input), ...optional("title", text(row.title)) });
    return call;
  }

  /**
   * The tool a row names and the input to show for it. agy reaches MCP tools two ways:
   * - lazily, through its own `call_mcp_tool` with `{ ServerName, ToolName, Arguments }`: the call is the wrapped tool
   *   and its input is `Arguments`. A row of any other shape stays the builtin `call_mcp_tool` with its raw input;
   * - eagerly, as `mcp_<server>_<tool>`. Everything else (including `invoke_subagent`) is its own tool.
   * When a second server with the same name is loaded (a home `mcp_config.json` server, or another session in the same
   * process), agy registers the later one as `<server>_<8 hex>`. That name is kept as the server, so two servers that
   * share a name never collapse into one.
   */
  private describeTool(row: Fields): { tool: RuntimeTool; input: unknown } {
    const name = toolName(row);
    if (name === LAZY_MCP_TOOL) {
      const lazy = lazyMcpCall(row.rawInput);
      if (lazy) return lazy;
      return { tool: { source: "builtin", name }, input: row.rawInput };
    }
    for (const server of this.mcpServers) {
      const prefix = `mcp_${server}_`;
      if (!name.startsWith(prefix) || name.length === prefix.length) continue;
      const rest = name.slice(prefix.length);
      const suffixed = SUFFIXED_TOOL.exec(rest);
      const tool: RuntimeTool = suffixed
        ? { source: "mcp", server: `${server}_${suffixed[1]}`, name: suffixed[2]! }
        : { source: "mcp", server, name: rest };
      return { tool, input: row.rawInput };
    }
    return { tool: { source: "builtin", name }, input: row.rawInput };
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  private prompt(input: RuntimeInput): Fields[] {
    const blocks = typeof input.content === "string" ? [{ kind: "text" as const, text: input.content }] : input.content;
    if (!blocks.length) throw invalid("Antigravity needs a nonempty input.");
    return blocks.map((block) => {
      if (block.kind === "text") return { type: "text", text: block.text };
      if (!this.supports["image-input"]) throw unsupported("The installed agy does not accept image input.");
      return { type: "image", data: block.base64, mimeType: block.mediaType };
    });
  }

  private reserve(inputId: string): void {
    if (!inputId || this.inputIds.has(inputId)) throw invalid("Input ids must be unique within a session.");
    this.inputIds.add(inputId);
  }
  private ensureOpen(): void { if (this.closing || this.finished || this.wire.ended) throw disconnected(); }
  private ensureIdle(): void {
    this.ensureOpen();
    if (this.turn || this.compacting || this.configuring) throw invalid("The Antigravity session is busy.");
  }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function wireMcp(endpoint: RuntimeMcpEndpoint): Fields {
  const pairs = (value: Readonly<Record<string, string>> | undefined) => Object.entries(value ?? {}).map(([name, v]) => ({ name, value: v }));
  return endpoint.transport === "http"
    ? { type: "http", name: endpoint.name, url: endpoint.url, headers: pairs(endpoint.headers) }
    : { name: endpoint.name, command: endpoint.command, args: [...(endpoint.args ?? [])], env: pairs(endpoint.env) };
}

function toolOutcome(status: unknown): "success" | "failed" | "cancelled" | undefined {
  return status === "completed" ? "success" : status === "failed" || status === "cancelled" ? status : undefined;
}

/** agy's lazy MCP entry point (1.5.27+): the model calls a client MCP tool through it. */
const LAZY_MCP_TOOL = "call_mcp_tool";
/** The tool part of `mcp_<server>_<8 hex>_<tool>`, where agy renamed a second same-named server. */
const SUFFIXED_TOOL = /^([0-9a-f]{8})_(.+)$/;

function lazyMcpCall(rawInput: unknown): { tool: RuntimeTool; input: unknown } | undefined {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return undefined;
  const { ServerName: server, ToolName: name, Arguments: args } = rawInput as Fields;
  if (typeof server !== "string" || !server || typeof name !== "string" || !name) return undefined;
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args))) return undefined;
  return { tool: { source: "mcp", server, name }, input: args ?? {} };
}

function toolName(row: Fields): string {
  const meta = object(object(row._meta).antigravity);
  return text(row.name) ?? text(meta.toolName) ?? text(meta.name) ?? text(row.kind) ?? "unknown";
}

function inputBlock(content: Fields): RuntimeInputBlock | undefined {
  if (content.type === "text" && typeof content.text === "string") return { kind: "text", text: content.text };
  const mediaType = text(content.mimeType);
  if (content.type === "image" && typeof content.data === "string"
    && (mediaType === "image/png" || mediaType === "image/jpeg" || mediaType === "image/gif" || mediaType === "image/webp")) {
    return { kind: "image", mediaType, base64: content.data };
  }
  return undefined;
}

function mergeText(blocks: readonly RuntimeInputBlock[]): RuntimeInputBlock[] {
  const merged: RuntimeInputBlock[] = [];
  for (const block of blocks) {
    const last = merged.at(-1);
    if (block.kind === "text" && last?.kind === "text") merged[merged.length - 1] = { kind: "text", text: last.text + block.text };
    else merged.push(block);
  }
  return merged;
}

function renderDiff(content: readonly unknown[]): string | undefined {
  const parts = content.map(object).filter((item) => item.type === "diff").map((item) => {
    const file = text(item.path) ?? "";
    const before = text(item.oldText);
    const after = text(item.newText) ?? "";
    const lines = (value: string, mark: string) => value === "" ? [] : value.split("\n").map((line) => `${mark}${line}`);
    return [`--- ${before === undefined ? "/dev/null" : file}`, `+++ ${file}`, ...lines(before ?? "", "-"), ...lines(after, "+")].join("\n");
  });
  return parts.length ? parts.join("\n") : undefined;
}

function contentText(content: readonly unknown[]): string | undefined {
  const parts = content.map(object).flatMap((item) => {
    const inner = object(item.content);
    return item.type === "content" && inner.type === "text" && typeof inner.text === "string" ? [inner.text] : [];
  });
  return parts.length ? parts.join("") : undefined;
}

function turnUsage(usage: Fields): { usage?: { inputTokens?: number; outputTokens?: number } } {
  const inputTokens = count(usage.inputTokens);
  const outputTokens = count(usage.outputTokens);
  return inputTokens === undefined && outputTokens === undefined ? {}
    : { usage: { ...optional("inputTokens", inputTokens), ...optional("outputTokens", outputTokens) } };
}
