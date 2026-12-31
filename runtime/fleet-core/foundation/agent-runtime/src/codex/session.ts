import path from "node:path";
import { ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";

import {
  RuntimeError, type RuntimeCapabilities, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure,
  type RuntimeInput, type RuntimeModelSelection, type RuntimeOpenRequest,
  type RuntimeSession, type RuntimeTurn, type RuntimeTurnResult, type RuntimeTurnUsage,
} from "../canonical/index.js";
import type { StdioProcess } from "../stdio/process.js";
import { array, count, object, StdioRpc, text, type Fields, type RpcId } from "../stdio/wire.js";
import { selectModel, type CodexRuntimeOptions } from "./settings.js";

export const capabilities: RuntimeCapabilities = {
  "replace-instructions": true, "image-input": true, "structured-output": true, steer: true,
  "change-model": true, "change-effort": true, "complete-text": true, "compact-events": true,
};

type Event = RuntimeEvent extends infer E ? E extends RuntimeEvent ? Omit<E, "sequence"> : never : never;
type Steer = { readonly input: RuntimeInput; readonly taken: () => void; readonly unread: (error: RuntimeError) => void; accepted?: true };
type Turn = {
  request: RuntimeTurn;
  wireId?: string;
  /** Sent to Codex and not read yet. The turn's own input has no steer. */
  pending: Map<string, Steer | undefined>;
  /** Steered before `turn/start` answered or after the turn ended. None of it has left for Codex. */
  waiting: Steer[];
  /** `turn/completed` arrived while Codex still owed an answer to a `turn/steer`. */
  ended?: Fields;
  tools: Map<string, Fields>;
  answer: string;
  usage?: RuntimeTurnUsage;
  abort?: () => void;
  interrupting?: Promise<void>;
  settled: Promise<void>;
  finish: () => void;
  compacting?: boolean;
  failure?: RuntimeFailure;
};

const disconnected = () => new RuntimeError("disconnected", "The Codex app-server connection ended.");
const invalid = () => new RuntimeError("invalid-request", "The Codex session is not in the requested state.");

/** Never copy provider error text, stderr, account coordinates or diagnostics into the event stream. */
function rpcError(error: Fields): RuntimeError {
  const info = error.codexErrorInfo ?? object(error.data).codexErrorInfo;
  if (info === "unauthorized" || error.code === 401) return new RuntimeError("authentication-required", "Sign in to Codex to continue.");
  if (info === "contextWindowExceeded") return new RuntimeError("context-limit", "The Codex context window was exceeded.");
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded" || error.code === 429) return new RuntimeError("rate-limited", "Codex usage is limited.");
  if (info === "modelNotFound" || error.code === -32601) return new RuntimeError("unsupported", "Codex does not support this request.");
  if (error.code === -32602 || info === "badRequest") return new RuntimeError("invalid-request", "Codex rejected a request parameter.");
  return new RuntimeError("failed", "Codex could not complete the request.");
}

function inputOf(input: RuntimeInput, skills: ReadonlyMap<string, string>) {
  const blocks = typeof input.content === "string" ? [{ kind: "text" as const, text: input.content }] : input.content;
  if (!blocks.length) throw invalid();
  const first = blocks[0];
  const name = first?.kind === "text" && /^\/([^\s/]+)(?=\s|$)/.exec(first.text)?.[1];
  const skill = name && skills.get(name);
  return { clientUserMessageId: input.id, input: [
    ...(skill ? [{ type: "skill", name, path: skill }] : []),
    ...blocks.map((block) => block.kind === "text"
      ? { type: "text", text: block.text }
      : { type: "image", url: `data:${block.mediaType};base64,${block.base64}` }),
  ] };
}

export class CodexSession implements RuntimeSession {
  readonly capabilities: RuntimeCapabilities;
  private readonly skills = new Map<string, string>();
  private controller!: ReadableStreamDefaultController<RuntimeEvent>;
  readonly events = new ReadableStream<RuntimeEvent>({ start: (controller) => { this.controller = controller; } }).values({ preventCancel: true });
  private sequence = 0;
  private readonly wire: StdioRpc;
  private readonly models: Fields[] = [];
  private selected!: ReturnType<typeof selectModel>;
  private threadId = "";
  private active: Turn | undefined;
  private closing = false;
  private context: RuntimeContextUsage;
  private inputTokens = 0;
  private outputTokens = 0;

  constructor(private readonly child: StdioProcess, private readonly options: CodexRuntimeOptions) {
    this.capabilities = options.skillFiles?.size ? { ...capabilities, "skill-catalog": true } : capabilities;
    this.context = { windowTokens: options.contextWindow, compactAtTokens: options.compactAt };
    this.wire = new StdioRpc(child, (method, params, id) => this.receive(method, params, id), (error) => {
      if (this.active) this.settle(this.active, this.closing ? { status: "cancelled" } : { status: "failed", failure: error });
      this.emit({ kind: "session-ended", ...(!this.closing ? { failure: error } : {}) });
      this.controller.close();
      void this.child.close();
    }, { disconnected, rpcError });
  }

  async open(request: RuntimeOpenRequest, config: Fields): Promise<void> {
    // Codex replaces the default workspace roots when the experimental field is present.
    const roots = [...new Set([request.cwd, ...(request.additionalRoots ?? [])])];
    const multiRoot = roots.length > 1;
    if (multiRoot && roots.some((root) => !path.isAbsolute(root))) throw invalid();
    const handshake = await this.wire.call("initialize", {
      clientInfo: { name: "fleet", version: "1.0.0" }, capabilities: { experimentalApi: multiRoot },
    });
    const home = text(handshake.codexHome);
    if (!home || !path.isAbsolute(home) || path.relative(this.options.codexHome, home)) {
      throw new RuntimeError("failed", "Codex did not open the selected account home.");
    }
    this.wire.notify("initialized");
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.wire.call("model/list", { includeHidden: true, cursor });
      this.models.push(...array(page.data).map(object));
      cursor = text(page.nextCursor);
      if (cursor && seen.has(cursor)) throw invalid();
      if (cursor) seen.add(cursor);
    } while (cursor);
    this.selected = selectModel(this.models, this.options, request);
    const { model, effort, serviceTier } = this.selected;
    if (request.skillRoots?.length) {
      const extraRoots = [...new Set(request.skillRoots.map((root) => path.resolve(root)))];
      await this.wire.call("skills/extraRoots/set", { extraRoots });
      const listed = await this.wire.call("skills/list", { cwds: [request.cwd], forceReload: true });
      for (const group of array(listed.data)) {
        for (const entry of array(object(group).skills).map(object)) {
          const name = text(entry.name), file = text(entry.path);
          if (name && file && entry.enabled === true && this.options.skillFiles?.get(name) === file) {
            this.skills.set(name, file);
          }
        }
      }
    }
    // Never route an approval to the person or to Codex's reviewer agent: Fleet answers none of them.
    const persist = request.persistSession === true;
    const resuming = typeof request.resumeSessionId === "string" && request.resumeSessionId.length > 0;
    const sharedParams = {
      cwd: request.cwd, model, serviceTier, approvalPolicy: "never", approvalsReviewer: "user",
      ...(multiRoot ? { runtimeWorkspaceRoots: roots } : {}),
      sandbox: this.options.fullAccess ? "danger-full-access" : "read-only",
      config: { ...config, model_reasoning_effort: effort },
      ...(request.instructions?.mode === "replace" ? { baseInstructions: request.instructions.text } : request.instructions ? { developerInstructions: request.instructions.text } : {}),
    };
    const result = resuming
      ? await this.wire.call("thread/resume", { threadId: request.resumeSessionId, ...sharedParams })
      : await this.wire.call("thread/start", { ...sharedParams, ephemeral: !persist });
    const thread = object(result.thread);
    if (this.wire.ended) throw disconnected();
    const id = text(thread.id);
    if (!id) throw new RuntimeError("unsupported", "Codex did not return a thread id.");
    if (!resuming && !persist && (thread.ephemeral !== true || thread.path != null)) {
      throw new RuntimeError("unsupported", "This Codex CLI did not create a temporary conversation.");
    }
    if (!resuming && persist && thread.ephemeral === true) {
      throw new RuntimeError("unsupported", "This Codex CLI did not create a persisted conversation.");
    }
    if (result.model !== model || result.reasoningEffort !== effort || (result.serviceTier ?? "default") !== serviceTier) {
      throw new RuntimeError("unsupported", "Codex did not accept the selected model, reasoning effort or speed.");
    }
    if (multiRoot) {
      const applied = array(result.runtimeWorkspaceRoots).filter((value): value is string => typeof value === "string" && path.isAbsolute(value));
      if (roots.some((root) => !applied.some((value) => !path.relative(root, value)))) {
        throw new RuntimeError("unsupported", "Codex did not apply the requested workspace roots.");
      }
    }
    const sandbox = object(result.sandbox);
    if (result.approvalPolicy !== "never" || result.approvalsReviewer !== "user"
      || sandbox.type !== (this.options.fullAccess ? "dangerFullAccess" : "readOnly") || (!this.options.fullAccess && sandbox.networkAccess === true)) {
      throw new RuntimeError("unsupported", "Codex did not apply the required permission policy.");
    }
    this.threadId = id;
    if (persist || resuming) {
      const storagePath = text(thread.path);
      this.emit({ kind: "provider-session", sessionId: this.threadId, ...(storagePath ? { storagePath } : {}) });
    }
    this.emit({ kind: "context", usage: this.context });
  }

  private emit(event: Event): void { this.controller.enqueue({ ...event, sequence: ++this.sequence } as RuntimeEvent); }

  async configure(selection: RuntimeModelSelection): Promise<void> {
    if (this.wire.ended || this.active) throw invalid();
    // Omission changes only the model; null explicitly requests the new model's default effort.
    this.selected = selectModel(this.models, this.options, selection.effort === undefined
      ? { ...selection, effort: this.selected.effort } : selection);
  }

  async listSkills() { return [...this.skills.keys()].map((name) => ({ name })); }
  async listCommands() { return this.listSkills(); }

  async getContextUsage(): Promise<RuntimeContextUsage> { return this.context; }

  async send(request: RuntimeTurn): Promise<void> {
    if (this.wire.ended || this.active) throw invalid();
    if (request.signal?.aborted) throw new RuntimeError("cancelled");
    if (request.limits?.modelTurns != null || request.limits?.budgetUsd != null) throw new RuntimeError("unsupported", "Codex cannot enforce turn or budget limits.");
    const input = inputOf(request, this.skills);
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => { finish = resolve; });
    const turn: Turn = { request, pending: new Map([[request.id, undefined]]), waiting: [], tools: new Map(), answer: "", settled, finish };
    this.active = turn;
    if (request.signal) {
      turn.abort = () => { void this.interrupt(); };
      request.signal.addEventListener("abort", turn.abort, { once: true });
    }
    // A reply and the first notifications can share a read. Bind the id before dispatching later frames.
    void this.wire.call("turn/start", { threadId: this.threadId, ...input, ...this.selected, outputSchema: request.output?.schema }, (error, result) => {
      if (this.active !== turn) return;
      const wireId = text(object(result?.turn).id);
      if (error || !wireId) { this.settle(turn, { status: "failed", failure: error ?? invalid() }); return; }
      turn.wireId = wireId;
      if (turn.interrupting) { this.stop(turn); return; }
      for (let next = turn.waiting.shift(); next; next = turn.waiting.shift()) {
        this.forward(turn, next);
      }
    }).catch(() => { /* Settled synchronously in the reply or disconnect handler. */ });
  }

  /** Not `async`: a rejection must reach the caller before the events of the turn that ended. */
  steer(input: RuntimeInput): Promise<void> {
    const turn = this.active;
    if (!turn || turn.interrupting || !input.content.length || turn.pending.has(input.id) || turn.waiting.some((entry) => entry.input.id === input.id)) return Promise.reject(invalid());
    return new Promise((taken, unread) => {
      const steer: Steer = { input, taken, unread };
      // Codex refuses `turn/steer` without the turn id that only the `turn/start` reply carries, and after the turn ended.
      if (!turn.wireId || turn.ended) turn.waiting.push(steer);
      else this.forward(turn, steer);
    });
  }

  private forward(turn: Turn, steer: Steer): void {
    const { input } = steer;
    turn.pending.set(input.id, steer);
    void this.wire.call("turn/steer", { threadId: this.threadId, expectedTurnId: turn.wireId, ...inputOf(input, this.skills) }, (error) => {
      // A disconnect settles the turn first, so an error here is Codex's own refusal: it never took the input.
      if (this.active !== turn) return;
      if (!error) steer.accepted = true;
      else if (turn.pending.delete(input.id)) steer.unread(error);
      if (turn.ended) this.complete(turn, turn.ended);
    }).catch(() => { /* Settled synchronously in the reply or disconnect handler. */ });
  }

  /** The turn will not take the input still waiting for it. */
  private release(turn: Turn): void {
    for (const entry of turn.waiting.splice(0)) entry.unread(invalid());
  }

  async interrupt(): Promise<void> {
    const turn = this.active;
    if (!turn) return;
    if (turn.interrupting) return turn.interrupting;
    const timer = setTimeout(() => { void this.close(); }, 5_000);
    turn.interrupting = turn.settled.finally(() => clearTimeout(timer));
    if (!turn.wireId) this.release(turn);
    else if (!turn.ended) this.stop(turn);
    return turn.interrupting;
  }

  private stop(turn: Turn): void {
    void this.wire.call("turn/interrupt", { threadId: this.threadId, turnId: turn.wireId }).catch(() => {
      if (this.active === turn) void this.close();
    });
  }

  /** Codex runs with approval policy "never": no permission request reaches the host. */
  async respondToPermission(): Promise<void> {
    throw new RuntimeError("unsupported", "Codex sessions do not ask for permission.");
  }

  close(): Promise<void> {
    this.closing = true;
    this.wire.end();
    return this.child.close();
  }

  /** Codex can refuse a steer after it reports the end of the turn. Hear every answer before ending the turn here. */
  private complete(turn: Turn, ended: Fields): void {
    turn.ended = ended;
    if ([...turn.pending.values()].some((steer) => steer && !steer.accepted)) return;
    if (ended.status === "interrupted") {
      // Codex 0.180.0 drops accepted input that a stopped turn had not read: it reaches neither the history nor a later turn.
      for (const [inputId, steer] of turn.pending) if (steer) { turn.pending.delete(inputId); steer.unread(invalid()); }
      this.settle(turn, { status: "cancelled" });
    } else if (ended.status !== "completed" || turn.failure) this.settle(turn, { status: "failed", failure: turn.failure ?? rpcError(object(ended.error)) });
    else if (turn.request.output) {
      try { this.settle(turn, { status: "success", answer: turn.answer, structuredOutput: JSON.parse(turn.answer) }); }
      catch { this.settle(turn, { status: "failed", failure: { code: "incomplete", message: "Codex did not return structured output." } }); }
    } else this.settle(turn, { status: "success", answer: turn.answer });
  }

  private settle(turn: Turn, result: RuntimeTurnResult): void {
    if (this.active !== turn) return;
    if (turn.abort) turn.request.signal?.removeEventListener("abort", turn.abort);
    this.release(turn);
    const turnId = turn.request.id;
    for (const [inputId, steer] of turn.pending) { this.emit({ kind: "input-cancelled", turnId, inputId }); steer?.taken(); }
    for (const callId of turn.tools.keys()) this.emit({ kind: "tool-end", turnId, callId, status: "cancelled" });
    if (turn.compacting) this.emit({ kind: "compaction", phase: "failed", trigger: "auto" });
    this.active = undefined;
    this.emit({ kind: "turn-ended", turnId, result: { ...(turn.interrupting ? { status: "cancelled" as const } : result), ...(turn.usage ? { usage: turn.usage } : {}) } });
    turn.finish();
  }

  private receive(method: string, params: Fields, id?: RpcId): void {
    const turn = this.active;
    const sameThread = this.threadId && params.threadId === this.threadId;
    if (id !== undefined) { this.answer(method, params, id); return; }
    if (!sameThread) return;
    if (method === "thread/closed") { this.wire.end(); return; }
    // A subagent can finish between turns, so its rows are read before the turn gate.
    if (method === "item/started" || method === "item/completed") this.subagent(object(params.item), method === "item/completed");
    if (!turn?.wireId) return;
    const turnId = turn.request.id;
    if ((params.turnId ?? object(params.turn).id) !== turn.wireId) return;
    switch (method) {
      case "turn/started": this.emit({ kind: "model-request", turnId }); break;
      case "item/agentMessage/delta": this.emit({ kind: "text", turnId, text: text(params.delta) ?? "" }); break;
      case "item/reasoning/textDelta": case "item/reasoning/summaryTextDelta": this.emit({ kind: "thinking", turnId, text: text(params.delta) ?? "" }); break;
      case "item/started": case "item/completed": this.item(turn, object(params.item), method === "item/completed"); break;
      case "item/mcpToolCall/progress": case "item/commandExecution/outputDelta": case "item/fileChange/outputDelta": {
        const callId = text(params.itemId);
        if (callId && turn.tools.has(callId)) this.emit({ kind: "tool-update", turnId, callId, status: text(params.message ?? params.delta) ?? "" });
        break;
      }
      case "thread/tokenUsage/updated": this.updateUsage(turn, object(params.tokenUsage)); break;
      case "model/rerouted": this.wire.end(new RuntimeError("unsupported", "Codex switched away from the selected model.")); break;
      case "error": if (!params.willRetry) turn.failure = rpcError(object(params.error)); break;
      case "turn/completed": this.complete(turn, object(params.turn)); break;
    }
  }

  /**
   * Approval policy "never" keeps Codex from asking. Should a request still arrive, answer it as
   * Claude's `bypassPermissions` would: allow what the sandbox already allows, approve MCP tool calls,
   * and decline questions meant for the person (Fleet disables Claude's question tools too).
   */
  private answer(method: string, params: Fields, id: RpcId): void {
    const full = !!this.options.fullAccess;
    switch (method) {
      case "item/commandExecution/requestApproval": case "item/fileChange/requestApproval":
        this.wire.respond(id, { decision: full ? "accept" : "decline" }); return;
      case "item/permissions/requestApproval": {
        const requested = object(params.permissions);
        this.wire.respond(id, { permissions: full ? Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null)) : {}, scope: "turn" });
        return;
      }
      case "mcpServer/elicitation/request":
        this.wire.respond(id, object(params._meta).codex_approval_kind === "mcp_tool_call"
          ? { action: "accept", content: null, _meta: null } : { action: "decline", content: null, _meta: null });
        return;
      case "item/tool/requestUserInput": {
        // Codex can also ask for an MCP tool approval as a question whose id carries this prefix.
        const approvals = array(params.questions).map(object).flatMap((question) => {
          const questionId = text(question.id);
          return questionId?.startsWith("mcp_tool_call_approval") ? [[questionId, { answers: ["Allow"] }]] : [];
        });
        this.wire.respond(id, { answers: Object.fromEntries(approvals) });
        return;
      }
      default: this.wire.unsupported(id);
    }
  }

  private updateUsage(turn: Turn, usage: Fields): void {
    const total = object(usage.total);
    const input = count(total.inputTokens) ?? this.inputTokens;
    const output = count(total.outputTokens) ?? this.outputTokens;
    const usedTokens = count(object(usage.last).totalTokens);
    const windowTokens = Math.min(this.options.contextWindow, count(usage.modelContextWindow) ?? this.options.contextWindow);
    turn.usage = {
      inputTokens: (turn.usage?.inputTokens ?? 0) + Math.max(0, input - this.inputTokens),
      outputTokens: (turn.usage?.outputTokens ?? 0) + Math.max(0, output - this.outputTokens),
      ...(usedTokens === undefined ? {} : { contextTokens: usedTokens }),
    };
    this.inputTokens = input;
    this.outputTokens = output;
    this.context = { windowTokens, compactAtTokens: Math.min(windowTokens, this.options.compactAt), ...(usedTokens === undefined ? {} : { usedTokens }) };
    this.emit({ kind: "context", usage: this.context });
  }

  /**
   * Codex names a subagent by its thread. Current versions report `subAgentActivity` rows; older ones a `collabAgentToolCall`
   * whose spawn says nothing reliable about the agent's later state, so that one is only counted as called.
   */
  private subagent(item: Fields, done: boolean): void {
    if (item.type === "subAgentActivity") {
      const id = text(item.agentThreadId);
      if (!id) return;
      if (item.kind === "started") {
        const label = text(item.agentPath)?.split("/").filter(Boolean).at(-1);
        this.emit({ kind: "subagent", id, phase: "called", ...(label ? { label } : {}), running: true });
      } else if (item.kind === "completed") this.emit({ kind: "subagent", id, phase: "ended", outcome: "success" });
      else if (item.kind === "interrupted") this.emit({ kind: "subagent", id, phase: "ended", outcome: "cancelled" });
      return;
    }
    if (item.type !== "collabAgentToolCall" || !done) return;
    if (item.tool === "spawnAgent" && item.status === "completed") {
      const id = text(array(item.receiverThreadIds)[0]) ?? text(item.id);
      const label = text(item.prompt);
      if (id) this.emit({ kind: "subagent", id, phase: "called", ...(label ? { label } : {}) });
    }
    for (const [id, state] of Object.entries(object(item.agentsStates))) {
      const status = object(state).status;
      const outcome = status === "completed" ? "success" as const : status === "errored" ? "failed" as const : status === "interrupted" || status === "shutdown" ? "cancelled" as const : undefined;
      if (outcome) this.emit({ kind: "subagent", id, phase: "ended", outcome });
    }
  }

  private item(turn: Turn, item: Fields, done: boolean): void {
    const turnId = turn.request.id;
    const id = text(item.id);
    if (!id) return;
    switch (item.type) {
      case "userMessage": {
        const inputId = text(item.clientId) ?? turnId;
        const steer = turn.pending.get(inputId);
        if (turn.pending.delete(inputId)) this.emit({ kind: "input-started", turnId, inputId });
        steer?.taken();
        return;
      }
      case "agentMessage":
        if (done) {
          turn.answer = text(item.text) ?? "";
          this.emit({ kind: "text", turnId, text: turn.answer, complete: true });
        }
        return;
      case "contextCompaction":
        turn.compacting = !done;
        this.emit({ kind: "compaction", phase: done ? "completed" : "started", trigger: "auto" });
        return;
    }
    const builtin = ({ commandExecution: "Bash", fileChange: "Edit", webSearch: "WebSearch", collabAgentToolCall: "Agent", imageView: "Read" } as Record<string, string>)[String(item.type)];
    const tool = item.type === "mcpToolCall" ? { source: "mcp" as const, server: text(item.server) ?? "", name: text(item.tool) ?? "" }
      : builtin ? { source: "builtin" as const, name: builtin } : undefined;
    if (!tool) return;
    if (!turn.tools.has(id)) {
      turn.tools.set(id, item);
      const input = item.arguments ?? (item.type === "commandExecution" ? { command: item.command } : item.type === "fileChange" ? { changes: item.changes } : { query: item.query, prompt: item.prompt });
      this.emit({ kind: "tool-start", turnId, call: { id, tool }, input });
    }
    if (!done) return;
    const imagePath = item.type === "imageView" ? text(item.path) ?? text(turn.tools.get(id)?.path) : undefined;
    turn.tools.delete(id);
    const failed = item.status === "failed" || item.status === "declined" || item.error != null || object(item.result).isError === true;
    this.emit({ kind: "tool-end", turnId, callId: id, status: failed ? "failed" : "success", output: item.aggregatedOutput ?? item.result ?? item.changes,
      ...(!failed && imagePath ? { readImage: { path: imagePath } } : {}) });
  }
}
