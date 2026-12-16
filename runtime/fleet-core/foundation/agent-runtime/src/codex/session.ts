import path from "node:path";
import { ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";

import {
  RuntimeError, type RuntimeCapabilities, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure,
  type RuntimeInput, type RuntimeModelSelection, type RuntimeOpenRequest, type RuntimePermissionDecision,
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
type Turn = {
  request: RuntimeTurn;
  wireId?: string;
  pending: Set<string>;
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

function inputOf(input: RuntimeInput) {
  const blocks = typeof input.content === "string" ? [{ kind: "text" as const, text: input.content }] : input.content;
  if (!blocks.length) throw invalid();
  return { clientUserMessageId: input.id, input: blocks.map((block) => block.kind === "text"
    ? { type: "text", text: block.text }
    : { type: "image", url: `data:${block.mediaType};base64,${block.base64}` }) };
}

export class CodexSession implements RuntimeSession {
  readonly capabilities = capabilities;
  private controller!: ReadableStreamDefaultController<RuntimeEvent>;
  readonly events = new ReadableStream<RuntimeEvent>({ start: (controller) => { this.controller = controller; } }).values({ preventCancel: true });
  private sequence = 0;
  private readonly wire: StdioRpc;
  private readonly models: Fields[] = [];
  private selected!: ReturnType<typeof selectModel>;
  private threadId = "";
  private active: Turn | undefined;
  private closing = false;
  private readonly approvals = new Map<string, RpcId>();
  private context: RuntimeContextUsage;
  private inputTokens = 0;
  private outputTokens = 0;

  constructor(private readonly child: StdioProcess, private readonly options: CodexRuntimeOptions) {
    this.context = { windowTokens: options.contextWindow, compactAtTokens: options.compactAt };
    this.wire = new StdioRpc(child, (method, params, id) => this.receive(method, params, id), (error) => {
      if (this.active) this.settle(this.active, this.closing ? { status: "cancelled" } : { status: "failed", failure: error });
      this.emit({ kind: "session-ended", ...(!this.closing ? { failure: error } : {}) });
      this.controller.close();
      void this.child.close();
    }, { disconnected, rpcError });
  }

  async open(request: RuntimeOpenRequest, config: Fields): Promise<void> {
    const handshake = await this.wire.call("initialize", { clientInfo: { name: "fleet", version: "1.0.0" }, capabilities: { experimentalApi: false } });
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
    const approvalPolicy = this.options.interactiveApprovals ? "on-request" : "never";
    const result = await this.wire.call("thread/start", {
      cwd: request.cwd, model, serviceTier, ephemeral: true, approvalPolicy, approvalsReviewer: "user",
      sandbox: this.options.workspaceWrite ? "workspace-write" : "read-only",
      config: { ...config, model_reasoning_effort: effort },
      ...(request.instructions?.mode === "replace" ? { baseInstructions: request.instructions.text } : { developerInstructions: request.instructions?.text }),
    });
    const thread = object(result.thread);
    if (this.wire.ended) throw disconnected();
    if (thread.ephemeral !== true || thread.path != null || !text(thread.id)) {
      throw new RuntimeError("unsupported", "This Codex CLI did not create a temporary conversation.");
    }
    if (result.model !== model || result.reasoningEffort !== effort || (result.serviceTier ?? "default") !== serviceTier) {
      throw new RuntimeError("unsupported", "Codex did not accept the selected model, reasoning effort or speed.");
    }
    const sandbox = object(result.sandbox);
    if (result.approvalPolicy !== approvalPolicy || result.approvalsReviewer !== "user"
      || sandbox.type !== (this.options.workspaceWrite ? "workspaceWrite" : "readOnly") || sandbox.networkAccess === true) {
      throw new RuntimeError("unsupported", "Codex did not apply the required permission policy.");
    }
    this.threadId = text(thread.id)!;
    this.emit({ kind: "context", usage: this.context });
  }

  private emit(event: Event): void { this.controller.enqueue({ ...event, sequence: ++this.sequence } as RuntimeEvent); }

  async configure(selection: RuntimeModelSelection): Promise<void> {
    if (this.wire.ended || this.active) throw invalid();
    // Omission changes only the model; null explicitly requests the new model's default effort.
    this.selected = selectModel(this.models, this.options, selection.effort === undefined
      ? { ...selection, effort: this.selected.effort } : selection);
  }

  async getContextUsage(): Promise<RuntimeContextUsage> { return this.context; }

  async send(request: RuntimeTurn): Promise<void> {
    if (this.wire.ended || this.active) throw invalid();
    if (request.signal?.aborted) throw new RuntimeError("cancelled");
    if (request.limits?.modelTurns != null || request.limits?.budgetUsd != null) throw new RuntimeError("unsupported", "Codex cannot enforce turn or budget limits.");
    const input = inputOf(request);
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => { finish = resolve; });
    const turn: Turn = { request, pending: new Set([request.id]), tools: new Map(), answer: "", settled, finish };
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
      if (turn.interrupting) this.stop(turn);
    }).catch(() => { /* Settled synchronously in the reply or disconnect handler. */ });
  }

  async steer(input: RuntimeInput): Promise<void> {
    const turn = this.active;
    if (!turn?.wireId || turn.interrupting || turn.pending.has(input.id)) throw invalid();
    const body = inputOf(input);
    turn.pending.add(input.id);
    void this.wire.call("turn/steer", { threadId: this.threadId, expectedTurnId: turn.wireId, ...body }).catch(() => {
      if (this.active === turn && turn.pending.delete(input.id)) this.emit({ kind: "input-cancelled", turnId: turn.request.id, inputId: input.id });
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.active;
    if (!turn) return;
    if (turn.interrupting) return turn.interrupting;
    const timer = setTimeout(() => { void this.close(); }, 5_000);
    turn.interrupting = turn.settled.finally(() => clearTimeout(timer));
    this.cancelApprovals(turn);
    if (turn.wireId) this.stop(turn);
    return turn.interrupting;
  }

  private stop(turn: Turn): void {
    void this.wire.call("turn/interrupt", { threadId: this.threadId, turnId: turn.wireId }).catch(() => {
      if (this.active === turn) void this.close();
    });
  }

  async respondToPermission(requestId: string, decision: RuntimePermissionDecision): Promise<void> {
    const turn = this.active;
    const id = this.approvals.get(requestId);
    if (!turn || id === undefined || turn.interrupting) throw invalid();
    this.approvals.delete(requestId);
    this.emit({ kind: "permission-ended", turnId: turn.request.id, requestId, outcome: "answered" });
    this.wire.respond(id, { decision: decision.decision === "allow-once" ? "accept" : "decline" });
  }

  private cancelApprovals(turn: Turn): void {
    for (const [requestId, id] of this.approvals) {
      this.approvals.delete(requestId);
      this.emit({ kind: "permission-ended", turnId: turn.request.id, requestId, outcome: "cancelled" });
      this.wire.respond(id, { decision: "decline" });
    }
  }

  close(): Promise<void> {
    this.closing = true;
    this.wire.end();
    return this.child.close();
  }

  private settle(turn: Turn, result: RuntimeTurnResult): void {
    if (this.active !== turn) return;
    if (turn.abort) turn.request.signal?.removeEventListener("abort", turn.abort);
    const turnId = turn.request.id;
    this.cancelApprovals(turn);
    for (const inputId of turn.pending) this.emit({ kind: "input-cancelled", turnId, inputId });
    for (const callId of turn.tools.keys()) this.emit({ kind: "tool-end", turnId, callId, status: "cancelled" });
    if (turn.compacting) this.emit({ kind: "compaction", phase: "failed", trigger: "auto" });
    this.active = undefined;
    this.emit({ kind: "turn-ended", turnId, result: { ...(turn.interrupting ? { status: "cancelled" as const } : result), ...(turn.usage ? { usage: turn.usage } : {}) } });
    turn.finish();
  }

  private receive(method: string, params: Fields, id?: RpcId): void {
    const turn = this.active;
    const sameThread = this.threadId && params.threadId === this.threadId;
    if (id !== undefined) {
      if (method === "item/permissions/requestApproval") { this.wire.respond(id, { permissions: {}, scope: "turn" }); return; }
      if (method === "mcpServer/elicitation/request") { this.wire.respond(id, { action: "decline" }); return; }
      if (method === "item/tool/requestUserInput") { this.wire.respond(id, { answers: {} }); return; }
      if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") { this.wire.unsupported(id); return; }
      const itemId = text(params.itemId);
      const file = method === "item/fileChange/requestApproval";
      const changes = itemId && turn?.tools.get(itemId)?.changes;
      if (!sameThread || !turn?.wireId || params.turnId !== turn.wireId || turn.interrupting || !itemId || !this.options.interactiveApprovals
        || (file ? !array(changes).length || params.grantRoot != null : !text(params.command) || params.networkApprovalContext != null)) {
        this.wire.respond(id, { decision: "decline" }); return;
      }
      const requestId = `${typeof id}:${id}`;
      this.approvals.set(requestId, id);
      this.emit({ kind: "permission-requested", turnId: turn.request.id, request: {
        id: requestId, kind: file ? "codex-file-change" : "codex-command", title: file ? "Codex file change" : "Codex command",
        call: { id: itemId, tool: { source: "builtin", name: file ? "Edit" : "Bash" } },
        input: { ...(file ? { changes } : { command: params.command }), reason: text(params.reason) },
      } });
      return;
    }
    if (!sameThread) return;
    if (method === "thread/closed") { this.wire.end(); return; }
    if (!turn?.wireId) return;
    const turnId = turn.request.id;
    if (method === "serverRequest/resolved") {
      const requestId = `${typeof params.requestId}:${params.requestId}`;
      if (this.approvals.delete(requestId)) this.emit({ kind: "permission-ended", turnId, requestId, outcome: "cancelled" });
      return;
    }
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
      case "turn/completed": {
        const ended = object(params.turn);
        if (ended.status === "interrupted") this.settle(turn, { status: "cancelled" });
        else if (ended.status !== "completed" || turn.failure) this.settle(turn, { status: "failed", failure: turn.failure ?? rpcError(object(ended.error)) });
        else if (turn.request.output) {
          try { this.settle(turn, { status: "success", answer: turn.answer, structuredOutput: JSON.parse(turn.answer) }); }
          catch { this.settle(turn, { status: "failed", failure: { code: "incomplete", message: "Codex did not return structured output." } }); }
        } else this.settle(turn, { status: "success", answer: turn.answer });
      }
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

  private item(turn: Turn, item: Fields, done: boolean): void {
    const turnId = turn.request.id;
    const id = text(item.id);
    if (!id) return;
    switch (item.type) {
      case "userMessage": {
        const inputId = text(item.clientId) ?? turnId;
        if (turn.pending.delete(inputId)) this.emit({ kind: "input-started", turnId, inputId });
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
    turn.tools.delete(id);
    const failed = item.status === "failed" || item.status === "declined" || item.error != null || object(item.result).isError === true;
    this.emit({ kind: "tool-end", turnId, callId: id, status: failed ? "failed" : "success", output: item.aggregatedOutput ?? item.result ?? item.changes });
  }
}
