import path from "node:path";
import type { OwnedProcessPort } from "@fleet-console/process";
import {
  RuntimeError, checkRuntimeOpen, checkRuntimeTurn, requireRuntimeCapabilities, type RuntimeCapabilities,
  type RuntimeCommand, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure, type RuntimeInput,
  type RuntimeMcpEndpoint, type RuntimeMcpLease, type RuntimeModel, type RuntimeModelSelection,
  type RuntimeOpenRequest, type RuntimePermissionDecision, type RuntimePort, type RuntimeSession,
  type RuntimeToolCall, type RuntimeTurn, type RuntimeTurnResult,
} from "../canonical/index.js";
import { assertInternalMcpTokensNotShared } from "../mcp/index.js";
import { AgyAcpError, startAgyAcp, type AgyAcpLaunch, type AgyAcpProcess } from "./process.js";
import { allowed, checkPolicy, createPolicyBridge, matchTool, type PolicyBridge } from "./policy.js";
import { requireAgyPolicySupport } from "./policy-support.js";
import { AcpWire, array, object, text, tokens, type Fields } from "./wire.js";

const id = "antigravity" as const;
const capabilities: RuntimeCapabilities = Object.freeze({
  load: "unsupported", resume: "unsupported", "assign-session-id": "unsupported", "replace-instructions": "unsupported",
  "no-tools": "unsupported", "structured-output": "unsupported", "turn-limit": "unsupported", "budget-limit": "unsupported",
  "image-input": "unknown", steer: "supported", "model-catalog": "supported", "change-model": "supported",
  "change-effort": "supported", "command-catalog": "supported", "mcp-stdio": "supported", "mcp-http": "supported",
  "compact-request": "unknown", "compact-events": "unsupported", "context-breakdown": "unsupported",
  tasks: "unsupported", "stop-task": "unsupported",
});
const invalid = (message: string) => new RuntimeError("invalid-request", message);
const policyFailure = () => new RuntimeError("policy-unavailable", "Antigravity ACP cannot enforce the requested policy.");
const mcpFailure = () => new RuntimeError("mcp-unavailable", "Antigravity ACP could not establish or revoke the session's MCP authority.");
const disconnected = () => new RuntimeError("disconnected", "Antigravity ACP connection ended.");
const cancelled = () => new RuntimeError("cancelled", "Antigravity ACP startup was cancelled.");
const failure = (error: unknown): RuntimeFailure => error instanceof RuntimeError
  ? { code: error.code, message: error.message }
  : { code: "failed", message: "Antigravity ACP operation failed." };
const absolute = (value: string): boolean => path.isAbsolute(value) && !value.includes("\0");
const deadlineMs = 5_000;

export interface AntigravityRuntimeOptions extends Omit<AgyAcpLaunch, "cwd"> {
  readonly processes: OwnedProcessPort;
  /** Host supplies its existing threshold for the applicable session, not a role tag. */
  readonly compactAtTokens?: (request: RuntimeOpenRequest) => number | null | undefined;
}

export function createAntigravityRuntime(options: AntigravityRuntimeOptions): RuntimePort {
  return { id, capabilities, async open(request) {
    // Never send even a speculative restore: 1.5.20 can reconnect saved MCP endpoints during
    // load/resume, before we can establish replacement credentials and reapply mandatory hooks.
    checkRuntimeOpen(id, { ...capabilities, "image-input": "supported", "compact-request": "supported" }, request);
    if (!absolute(request.cwd) || request.additionalRoots?.some(root => !absolute(root))) throw invalid("ACP work roots must be absolute.");
    if (!request.model.id || request.effort === null) throw invalid("ACP requires an explicit model and cannot reset effort to an unknown default.");
    checkPolicy(request.policy);
    if (request.signal?.aborted) throw cancelled();
    requireAgyPolicySupport();

    let lease: RuntimeMcpLease | undefined;
    let bridge: PolicyBridge | undefined;
    let child: AgyAcpProcess | undefined;
    let session: AcpSession | undefined;
    try {
      const mcp = request.mcp;
      if (mcp) {
        try { lease = await mcp.bind({ runtime: id, origin: request.origin, signal: request.signal ?? new AbortController().signal }); }
        catch { throw mcpFailure(); }
        if (!lease || !Array.isArray(lease.endpoints) || typeof lease.cancelPending !== "function" || typeof lease.release !== "function") throw mcpFailure();
      }
      const wireMcp = prepareMcp(lease?.endpoints ?? []);
      bridge = await createPolicyBridge(options.consoleDataDir, [request.cwd, ...(request.additionalRoots ?? [])], request.policy, () => session?.activePolicy());
      if (request.signal?.aborted) throw cancelled();
      const compactAt = options.compactAtTokens?.(request);
      if (compactAt != null && (!Number.isSafeInteger(compactAt) || compactAt <= 0)) throw invalid("Invalid ACP compaction threshold.");
      child = startAgyAcp(options.processes, { ...options, env: childEnv(options.env), cwd: request.cwd });
      session = new AcpSession(request, child, bridge, lease, wireMcp, compactAt);
      const abort = () => { void session?.dispose(cancelled()).catch(() => {}); };
      request.signal?.addEventListener("abort", abort, { once: true });
      try {
        if (request.signal?.aborted) throw cancelled();
        await session.open();
        if (request.signal?.aborted) throw cancelled();
        return session;
      } finally { request.signal?.removeEventListener("abort", abort); }
    } catch (error) {
      if (session) await session.dispose(failure(error)).catch(() => {});
      else await Promise.allSettled([Promise.resolve().then(() => bridge?.close()), Promise.resolve().then(() => lease?.release()), child?.close()]);
      if (request.signal?.aborted) throw cancelled();
      if (error instanceof RuntimeError) throw error;
      if (error instanceof AgyAcpError) throw new RuntimeError(error.code === "unsafe-config-directory" ? "policy-unavailable" : "failed", error.message);
      throw new RuntimeError("failed", "Antigravity ACP could not start.");
    }
  } };
}

function childEnv(env: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  // The keychain needs HOME; neither agy nor its stdio grandchildren need inherited Fleet role
  // coordinates, OAuth env, loader overrides, or MCP credentials. The binder supplies its own env.
  const result: NodeJS.ProcessEnv = {};
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (env[key] !== undefined) result[key] = env[key];
  }
  result.PATH = (env.PATH ?? "").split(path.delimiter).filter(absolute).join(path.delimiter) || "/usr/bin:/bin";
  return result;
}

function entries(value: Readonly<Record<string, string>> | undefined): { name: string; value: string }[] {
  return Object.entries(value ?? {}).map(([name, value]) => ({ name, value }));
}

function prepareMcp(endpoints: readonly RuntimeMcpEndpoint[]): { names: string[]; servers: Fields[]; secrets: string[] } {
  const names = new Set<string>();
  const auth: { serverName: string; token: string }[] = [];
  const secrets = new Set<string>();
  try {
    for (const endpoint of endpoints) {
      if (!/^[a-zA-Z0-9_-]+$/.test(endpoint.name) || names.has(endpoint.name)) throw mcpFailure();
      names.add(endpoint.name);
      if (endpoint.transport === "http") {
        const url = new URL(endpoint.url);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw mcpFailure();
        for (const { name, value } of entries(endpoint.headers)) {
          if (value) secrets.add(value);
          const token = name.toLowerCase() === "authorization" && /^Bearer (\S+)$/i.exec(value)?.[1];
          if (token) { auth.push({ serverName: endpoint.name, token }); secrets.add(token); }
        }
      } else if (endpoint.transport === "stdio") {
        if (!absolute(endpoint.command)) throw mcpFailure();
        for (const { value } of entries(endpoint.env)) if (value) secrets.add(value);
      } else throw mcpFailure();
    }
    // MCP names are flattened to mcp_<server>_<tool>; a prefix collision is ambiguous authorization.
    if ([...names].some(name => [...names].some(other => other.startsWith(`${name}_`)))) throw mcpFailure();
    assertInternalMcpTokensNotShared(endpoints.flatMap(endpoint => endpoint.transport === "http"
      ? [{ name: endpoint.name, type: "http", url: endpoint.url, headers: entries(endpoint.headers) }] : []), auth);
    for (const endpoint of endpoints) {
      const outsideOwnBearer = endpoint.transport === "http"
        ? [endpoint.url, ...entries(endpoint.headers).filter(item => item.name.toLowerCase() !== "authorization").map(item => item.value)]
        : [endpoint.command, ...(endpoint.args ?? []), ...Object.values(endpoint.env ?? {})];
      if (auth.some(item => outsideOwnBearer.some(value => value.includes(item.token))) || (endpoint.transport === "http"
        && entries(endpoint.headers).some(header => header.name.toLowerCase() === "authorization"
          && auth.some(item => item.serverName !== endpoint.name && header.value.includes(item.token))))) throw mcpFailure();
    }
  } catch { throw mcpFailure(); }
  return { names: [...names], secrets: [...secrets].sort((a, b) => b.length - a.length), servers: endpoints.map(endpoint => endpoint.transport === "http"
    ? { type: "http", name: endpoint.name, url: endpoint.url, headers: entries(endpoint.headers) }
    : { name: endpoint.name, command: endpoint.command, args: [...(endpoint.args ?? [])], env: entries(endpoint.env) }) };
}

type Event = RuntimeEvent extends infer E ? E extends RuntimeEvent ? Omit<E, "sequence"> : never : never;
type RpcId = string | number;
interface InputWire { readonly id: string; started: boolean; output: boolean }
interface TurnState {
  readonly id: string;
  readonly startedAt: number;
  readonly inputIds: Set<string>;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  readonly finished: () => void;
  readonly permissions: Map<string, { wireId: RpcId; deny?: string; allow?: string }>;
  readonly calls: Map<string, { call: RuntimeToolCall; ended: boolean }>;
  current: InputWire;
  incoming?: InputWire;
  steerTimer?: ReturnType<typeof setTimeout>;
  interrupting?: Promise<void>;
  settling?: boolean;
  clearAbort?: () => void;
  answer: string;
  tails: { text: string; thinking: string };
}

class AcpSession implements RuntimeSession {
  private coordinate = "";
  get id() { return { runtime: id, id: this.coordinate }; }
  private supports = { ...capabilities };
  get capabilities(): RuntimeCapabilities { return { ...this.supports }; }
  private readonly wire: AcpWire;
  private readonly queue: RuntimeEvent[] = [];
  private wake?: () => void;
  private sequence = 0;
  private reading = false;
  private ended = false;
  private closing?: Promise<void>;
  private turn?: TurnState;
  private opening = true;
  private readonly updates: { sessionId: string; update: Fields }[] = [];
  private config: Fields[] = [];
  private models: RuntimeModel[] = [];
  private commands?: RuntimeCommand[];
  private onCommands?: () => void;
  private context?: RuntimeContextUsage;
  private compacting?: Promise<Fields>;
  private thresholdReached = false;
  private configuring = false;
  private nextPermission = 0;
  private readonly inputIds = new Set<string>();

  constructor(private readonly request: RuntimeOpenRequest, private readonly child: AgyAcpProcess,
    private readonly bridge: PolicyBridge, private readonly lease: RuntimeMcpLease | undefined,
    private readonly mcp: ReturnType<typeof prepareMcp>, private readonly compactAt: number | null | undefined) {
    this.wire = new AcpWire(child, (method, params, rpcId) => this.message(method, params, rpcId), err => {
      void this.dispose(err).catch(() => {});
    });
  }

  async open(): Promise<void> {
    const init = await this.wire.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "fleet-console", version: "1" } });
    const caps = object(init.agentCapabilities);
    const meta = object(object(caps._meta).antigravity);
    if (init.protocolVersion !== 1 || typeof object(caps.sessionCapabilities).additionalDirectories !== "object"
      || object(caps.sessionCapabilities).additionalDirectories === null) throw policyFailure();
    if (this.request.instructions && object(meta.systemPrompt).append !== true) throw new RuntimeError("unsupported", "ACP did not confirm append instructions.");
    this.supports["image-input"] = object(caps.promptCapabilities).image === true ? "supported" : "unsupported";
    const compactRequired = this.request.requires?.includes("compact-request");
    const requires = this.request.requires?.filter(cap => cap !== "compact-request");
    if (requires) requireRuntimeCapabilities(this.supports, ...requires);
    this.bridge.check();
    const opened = await this.wire.call("session/new", {
      cwd: this.request.cwd, additionalDirectories: [this.bridge.root, ...(this.request.additionalRoots ?? [])], mcpServers: this.mcp.servers,
      ...(this.request.instructions && { _meta: { antigravity: { systemPrompt: { append: this.request.instructions.text } } } }),
    });
    const coordinate = text(opened.sessionId);
    if (!coordinate || this.redact(coordinate) !== coordinate || this.closing) throw disconnected();
    this.coordinate = coordinate;
    this.models = array(object(opened.models).availableModels).flatMap(value => {
      const row = object(value);
      return typeof row.modelId === "string" && this.redact(row.modelId) === row.modelId && typeof row.name === "string"
        ? [{ model: { runtime: id, id: row.modelId }, label: this.redact(row.name) }] : [];
    });
    this.readConfig(opened.configOptions);
    this.emit({ kind: "cwd", cwd: this.request.cwd });
    if (this.request.title) this.emit({ kind: "title", title: this.redact(this.request.title) });
    this.opening = false;
    for (const update of this.updates.splice(0)) if (update.sessionId === coordinate) this.update(update.update);
    await this.configure(this.request);
    if (compactRequired) {
      if (!this.commands && !this.closing) await new Promise<void>(resolve => {
        const timer = setTimeout(() => this.onCommands?.(), deadlineMs);
        this.onCommands = () => { clearTimeout(timer); this.onCommands = undefined; resolve(); };
      });
      this.ensureOpen();
      requireRuntimeCapabilities(this.supports, "compact-request");
    }
    this.bridge.check();
    this.ensureOpen();
    this.maybeCompact();
  }

  activePolicy() {
    const turn = this.turn;
    return !this.closing && turn && !turn.settling && !turn.interrupting && !turn.controller.signal.aborted
      ? { sessionId: this.coordinate, servers: this.mcp.names, signal: turn.controller.signal } : undefined;
  }

  get events(): AsyncIterable<RuntimeEvent> { return this.readEvents(); }
  private async *readEvents(): AsyncIterable<RuntimeEvent> {
    if (this.reading) throw invalid("ACP events have a single consumer.");
    this.reading = true;
    while (true) {
      const event = this.queue.shift();
      if (event) yield event;
      else if (this.ended) return;
      else await new Promise<void>(resolve => { this.wake = resolve; });
    }
  }

  private emit(event: Event): void {
    if (this.ended) return;
    this.queue.push({ ...event, sequence: ++this.sequence });
    this.wake?.();
    this.wake = undefined;
  }

  async send(turn: RuntimeTurn): Promise<void> {
    this.ensureIdle();
    checkRuntimeTurn(this.supports, turn);
    if (turn.signal?.aborted) throw cancelled();
    const prompt = this.prompt(turn);
    await this.checkBridge();
    this.ensureIdle(); // checkBridge may yield while another send/configuration enters.
    if (turn.signal?.aborted) throw cancelled();
    this.reserve(turn.id);
    let finished!: () => void;
    const state: TurnState = {
      id: turn.id, startedAt: Date.now(), inputIds: new Set([turn.id]), controller: new AbortController(),
      done: new Promise<void>(resolve => { finished = resolve; }), finished: () => finished(),
      current: { id: turn.id, started: false, output: false }, permissions: new Map(), calls: new Map(), answer: "", tails: { text: "", thinking: "" },
    };
    this.turn = state;
    const abort = () => { void this.interrupt().catch(() => {}); };
    turn.signal?.addEventListener("abort", abort, { once: true });
    state.clearAbort = () => turn.signal?.removeEventListener("abort", abort);
    this.dispatch(state, state.current, prompt);
  }

  async steer(input: RuntimeInput): Promise<void> {
    this.ensureOpen();
    const turn = this.turn;
    if (!turn || turn.incoming || turn.current.output || turn.permissions.size || turn.interrupting || turn.settling) {
      throw invalid("ACP can steer only before the active request has emitted turn output or permissions.");
    }
    const prompt = this.prompt(input);
    await this.checkBridge();
    if (this.turn !== turn || turn.incoming || turn.current.output || turn.permissions.size || turn.interrupting || turn.settling) throw invalid("ACP steering window ended.");
    this.reserve(input.id);
    turn.inputIds.add(input.id);
    const next: InputWire = { id: input.id, started: false, output: false };
    turn.incoming = next;
    turn.steerTimer = setTimeout(() => this.wire.end(disconnected()), deadlineMs);
    this.dispatch(turn, next, prompt);
  }

  private dispatch(turn: TurnState, input: InputWire, prompt: Fields[]): void {
    const pending = this.wire.call("session/prompt", { sessionId: this.coordinate, prompt }, (error, reply) => {
      if (this.turn !== turn || this.closing || turn.interrupting) return;
      const stop = text(reply?.stopReason);
      if (turn.incoming) {
        // Observed handoff is a reply to the old request, end_turn with no output, before
        // any replacement reply. Other orderings cannot safely be attributed in ACP v1.
        if (turn.incoming === input || error || stop !== "end_turn" || input.output) { this.wire.end(disconnected()); return; }
        clearTimeout(turn.steerTimer);
        this.started(turn, input); // absorbed into replacement, not a separate logical turn
        turn.current = turn.incoming;
        turn.incoming = undefined;
        return;
      }
      if (error) this.settle(turn, { status: "failed", failure: failure(error) });
      else if (stop === "cancelled") this.settle(turn, { status: "cancelled" });
      else {
        this.started(turn, input);
        this.streamText(turn, "text", "", true);
        this.streamText(turn, "thinking", "", true);
        const usage = object(reply?.usage);
        const meter = { inputTokens: tokens(usage.inputTokens), outputTokens: tokens(usage.outputTokens) };
        if (stop === "end_turn") this.settle(turn, { status: "success", answer: turn.answer, usage: meter });
        else this.settle(turn, { status: "failed", failure: { code: "incomplete", message: "Antigravity ACP stopped before completing the turn." }, usage: meter });
      }
    });
    this.inFlight.set(input, pending);
    void pending.then(() => this.inFlight.delete(input), () => this.inFlight.delete(input));
  }

  interrupt(): Promise<void> {
    const turn = this.turn;
    if (!turn) return Promise.resolve();
    if (turn.interrupting) return turn.interrupting;
    if (turn.settling) return turn.done;
    // Install the operation before notifying the provider. The turn can't finish on a late
    // normal reply when its cancellation and MCP call/grant cleanup are still in progress.
    turn.interrupting = Promise.resolve().then(async () => {
      turn.controller.abort();
      this.clearPermissions(turn);
      const pending = [...this.wirePrompts(turn)];
      this.wire.notify("session/cancel", { sessionId: this.coordinate });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all([Promise.resolve().then(() => this.lease?.cancelPending()), ...pending]),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(disconnected()), deadlineMs); }),
        ]);
        if (!this.closing) this.finish(turn, { status: "cancelled" });
      } catch { await this.dispose(disconnected()).catch(() => {}); }
      finally { clearTimeout(timer); }
      await turn.done;
    });
    return turn.interrupting;
  }

  private readonly inFlight = new Map<InputWire, Promise<Fields>>();
  private *wirePrompts(turn: TurnState): Iterable<Promise<unknown>> {
    for (const input of [turn.current, turn.incoming]) {
      if (!input) continue;
      const pending = this.inFlight.get(input);
      if (pending) yield pending.catch(() => {});
    }
  }

  async respondToPermission(requestId: string, decision: RuntimePermissionDecision): Promise<void> {
    const turn = this.turn;
    const pending = turn?.permissions.get(requestId);
    if (!turn || !pending || turn.interrupting || this.closing) throw invalid("ACP permission request is no longer pending.");
    if (decision.decision === "allow-once") await this.checkBridge();
    if (this.turn !== turn || turn.permissions.get(requestId) !== pending || turn.interrupting || this.closing) throw invalid("ACP permission request is no longer pending.");
    turn.permissions.delete(requestId);
    const option = decision.decision === "allow-once" ? pending.allow : pending.deny;
    this.permissionReply(pending.wireId, option);
    this.emit({ kind: "permission-ended", turnId: turn.id, requestId, outcome: option ? "answered" : "cancelled" });
  }

  async configure(selection: RuntimeModelSelection): Promise<void> {
    this.ensureIdle();
    if (selection.model.runtime !== id || !selection.model.id || selection.effort === null) throw invalid("ACP model tag is invalid or the requested effort reset is unsupported.");
    this.configuring = true;
    let changed = false;
    try {
      const model = this.option("model");
      const wanted = selection.model.id;
      if (model.currentValue !== wanted) {
        if (!choices(model).some(option => option.id === wanted)) throw invalid("ACP does not offer the selected model.");
        changed = true;
        await this.setOption(model, wanted);
      }
      if (selection.effort !== undefined) {
        const effort = this.option("thought_level");
        if (effort.currentValue !== selection.effort) {
          if (!choices(effort).some(option => option.id === selection.effort)) throw invalid("ACP does not offer that effort for the selected model.");
          changed = true;
          await this.setOption(effort, selection.effort);
        }
      }
    } catch (error) {
      if (changed) await this.dispose(failure(error)).catch(() => {});
      throw error;
    } finally { this.configuring = false; }
  }

  async listModels(): Promise<readonly RuntimeModel[]> {
    const select = this.option("model");
    const modelOptions = choices(select).filter(option => this.redact(option.id) === option.id);
    const efforts = choices(this.option("thought_level")).filter(option => this.redact(option.id) === option.id)
      .map(option => ({ ...option, label: this.redact(option.label) }));
    const result = modelOptions.map(option => ({ model: { runtime: id, id: option.id }, label: this.redact(option.label),
      ...(select.currentValue === option.id ? { efforts } : {}) }));
    // The model select is authoritative for IDs that can actually be configured. The wire's
    // availableModels also contains effort variants which it does not advertise as selectable.
    return modelOptions.length ? result : [...this.models];
  }
  async listCommands(): Promise<readonly RuntimeCommand[] | undefined> { return this.commands; }
  async getContextUsage(): Promise<RuntimeContextUsage | undefined> { return this.context; }

  async requestCompaction(): Promise<void> {
    this.ensureIdle();
    requireRuntimeCapabilities(this.supports, "compact-request");
    await this.checkBridge();
    this.ensureIdle();
    this.startCompaction();
  }

  close(): Promise<void> { return this.dispose(); }

  dispose(reason?: RuntimeFailure): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      this.onCommands?.();
      const turn = this.turn;
      turn?.controller.abort();
      if (turn) this.clearPermissions(turn);
      this.wire.end();
      const results = await Promise.allSettled([
        this.child.close(), Promise.resolve().then(() => this.bridge.close()), Promise.resolve().then(() => this.lease?.release()),
      ]);
      const cleanup = results[2].status === "rejected" ? mcpFailure() : results.some(result => result.status === "rejected") ? disconnected() : undefined;
      const endReason = reason ?? (cleanup && failure(cleanup));
      if (turn && this.turn === turn) this.finish(turn, reason && !turn.interrupting
        ? { status: "failed", failure: reason } : { status: "cancelled" });
      this.emit({ kind: "session-ended", ...(endReason && { failure: endReason }) });
      this.ended = true;
      if (cleanup) throw cleanup;
    });
  }

  private reserve(inputId: string): void {
    if (!inputId || this.inputIds.has(inputId)) throw invalid("ACP input IDs must be unique.");
    this.inputIds.add(inputId);
  }
  private ensureOpen(): void { if (this.closing || this.ended) throw disconnected(); }
  private ensureIdle(): void {
    this.ensureOpen();
    if (this.turn || this.compacting || this.configuring) throw invalid("ACP session is busy.");
  }
  private async checkBridge(): Promise<void> {
    try { this.bridge.check(); }
    catch { const error = policyFailure(); await this.dispose(error).catch(() => {}); throw error; }
  }
  private prompt(input: RuntimeInput): Fields[] {
    const blocks = typeof input.content === "string" ? [{ kind: "text" as const, text: input.content }] : input.content;
    if (blocks.length === 0) throw invalid("ACP requires a nonempty input.");
    if (blocks.some(block => block.kind === "image")) requireRuntimeCapabilities(this.supports, "image-input");
    // The provider's slash commands can launch autonomous workflows or mutate session settings.
    // The only command this adapter admits is the controlled compaction request below.
    if (blocks.some(block => block.kind === "text" && block.text.trimStart().startsWith("/"))) throw invalid("Use the runtime's supported command operation, not an ACP slash prompt.");
    return blocks.map(block => block.kind === "text" ? { type: "text", text: block.text }
      : { type: "image", data: block.base64, mimeType: block.mediaType });
  }
  private started(turn: TurnState, input: InputWire): void {
    if (!input.started && turn.inputIds.delete(input.id)) {
      input.started = true;
      this.emit({ kind: "input-started", turnId: turn.id, inputId: input.id });
    }
  }
  private settle(turn: TurnState, result: RuntimeTurnResult): void {
    if (turn.settling) return;
    turn.settling = true;
    turn.controller.abort();
    this.clearPermissions(turn);
    if (!this.lease) { this.finish(turn, result); return; }
    // A final provider reply doesn't itself revoke turn-scoped authority on the host.
    const timer = setTimeout(() => { void this.dispose(mcpFailure()).catch(() => {}); }, deadlineMs);
    void Promise.resolve().then(() => this.lease?.cancelPending()).then(() => {
      if (!this.closing) this.finish(turn, result);
    }, () => { void this.dispose(mcpFailure()).catch(() => {}); });
    void turn.done.then(() => clearTimeout(timer));
  }
  private finish(turn: TurnState, result: RuntimeTurnResult): void {
    if (this.turn !== turn) return;
    clearTimeout(turn.steerTimer);
    this.turn = undefined;
    turn.controller.abort();
    turn.clearAbort?.();
    this.clearPermissions(turn);
    for (const inputId of turn.inputIds) this.emit({ kind: "input-cancelled", turnId: turn.id, inputId });
    turn.inputIds.clear();
    this.emit({ kind: "turn-ended", turnId: turn.id, result: { ...result, durationMs: Date.now() - turn.startedAt } });
    turn.finished();
    this.maybeCompact();
  }
  private clearPermissions(turn: TurnState): void {
    for (const [requestId, pending] of turn.permissions) {
      this.permissionReply(pending.wireId);
      this.emit({ kind: "permission-ended", turnId: turn.id, requestId, outcome: "cancelled" });
    }
    turn.permissions.clear();
  }
  private permissionReply(wireId: RpcId, optionId?: string): void {
    this.wire.reply(wireId, { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
  }
  private option(name: string): Fields { return this.config.find(item => item.id === name || item.category === name) ?? {}; }
  private readConfig(value: unknown): void { if (Array.isArray(value)) this.config = value.map(object); }
  private async setOption(option: Fields, value: string): Promise<void> {
    const configId = text(option.id);
    if (!configId) throw new RuntimeError("unsupported", "ACP did not advertise a selectable configuration option.");
    const result = await this.wire.call("session/set_config_option", { sessionId: this.coordinate, configId, value });
    this.readConfig(result.configOptions);
    if (this.option(configId).currentValue !== value) throw new RuntimeError("failed", "ACP did not confirm the selected configuration.");
  }

  private message(method: string, params: Fields, rpcId?: RpcId): void {
    if (method === "session/request_permission" && rpcId !== undefined) {
      this.permission(params, rpcId);
    } else if (rpcId !== undefined) this.wire.unknown(rpcId);
    else if (method === "session/update" && typeof params.sessionId === "string") {
      if (this.opening) {
        if (this.updates.length >= 100) { this.wire.end(disconnected()); return; }
        this.updates.push({ sessionId: params.sessionId, update: object(params.update) });
      } else if (!this.closing && params.sessionId === this.coordinate) this.update(object(params.update));
    }
  }
  private permission(params: Fields, rpcId: RpcId): void {
    const options = array(params.options).map(object);
    const deny = text(options.find(item => item.kind === "reject_once")?.optionId);
    const allow = text(options.find(item => item.kind === "allow_once")?.optionId);
    const turn = this.turn;
    const row = object(params.toolCall);
    const tool = matchTool(text(row.name), this.mcp.names);
    const toolCallId = text(row.toolCallId);
    if (this.closing || !turn || turn.interrupting || turn.settling || turn.incoming || params.sessionId !== this.coordinate || !tool || !toolCallId
      || this.redact(toolCallId) !== toolCallId || this.redact(tool.name) !== tool.name
      || !allowed(tool, this.request.policy) || row.parentToolCallId !== undefined || !allow || !deny || allow === deny) {
      this.permissionReply(rpcId, deny); return;
    }
    this.started(turn, turn.current);
    turn.current.output = true;
    const requestId = String(++this.nextPermission);
    const call = { id: toolCallId, tool };
    turn.permissions.set(requestId, { wireId: rpcId, allow, deny });
    this.emit({ kind: "permission-requested", turnId: turn.id, request: {
      id: requestId, call, input: this.safe(row.rawInput), title: this.maybeRedact(row.title), kind: this.maybeRedact(row.kind),
    } });
  }
  private update(row: Fields): void {
    switch (row.sessionUpdate) {
      case "usage_update": {
        this.context = { usedTokens: tokens(row.used), windowTokens: tokens(row.size), compactAtTokens: this.compactAt };
        this.emit({ kind: "context", usage: this.context });
        if (this.compactAt != null && this.context.usedTokens !== undefined && this.context.usedTokens < this.compactAt) this.thresholdReached = false;
        this.maybeCompact(); return;
      }
      case "session_info_update": {
        const title = this.maybeRedact(row.title);
        if (title !== undefined) this.emit({ kind: "title", title });
        return;
      }
      case "available_commands_update": {
        const compact = array(row.availableCommands).map(object).find(command => command.name === "compact");
        this.commands = compact ? [{ name: "compact", description: this.maybeRedact(compact.description) }] : [];
        this.supports["compact-request"] = compact ? "supported" : "unsupported";
        this.onCommands?.();
        this.emit({ kind: "commands-changed" });
        this.maybeCompact(); return;
      }
      case "config_option_update": this.readConfig(row.configOptions); return;
    }
    const turn = this.turn;
    if (!turn || turn.interrupting || turn.settling) return; // e.g. compaction output, never live turn events
    if (row.sessionUpdate === "agent_message_chunk" || row.sessionUpdate === "agent_thought_chunk") {
      const entry = object(row.content);
      if (entry.type !== "text" || typeof entry.text !== "string") return;
      if (turn.incoming) { this.wire.end(disconnected()); return; }
      this.started(turn, turn.current);
      turn.current.output = true;
      this.streamText(turn, row.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", entry.text);
      return;
    }
    if (row.sessionUpdate !== "tool_call" && row.sessionUpdate !== "tool_call_update") return;
    if (turn.incoming) { this.wire.end(disconnected()); return; }
    const callId = text(row.toolCallId);
    if (!callId || this.redact(callId) !== callId) return;
    this.started(turn, turn.current);
    turn.current.output = true;
    let seen = turn.calls.get(callId);
    if (!seen) {
      const toolName = this.maybeRedact(row.name);
      const tool = matchTool(toolName, this.mcp.names) ?? { source: "builtin", name: toolName ?? "unknown" };
      seen = { call: { id: callId, tool }, ended: false };
      turn.calls.set(callId, seen);
      this.emit({ kind: "tool-start", turnId: turn.id, call: seen.call, input: this.safe(row.rawInput), title: this.maybeRedact(row.title) });
    }
    if (seen.ended) return;
    const status = text(row.status);
    const diff = array(row.content).map(object).find(item => item.type === "diff");
    const changes = diff && [text(diff.oldText), text(diff.newText)].filter(value => value !== undefined).join("\n→\n");
    if (row.sessionUpdate === "tool_call_update" || changes) this.emit({ kind: "tool-update", turnId: turn.id, callId,
      status: this.maybeRedact(status), title: this.maybeRedact(row.title), diff: this.maybeRedact(changes) });
    if (status === "completed" || status === "failed" || status === "cancelled") {
      seen.ended = true;
      this.emit({ kind: "tool-end", turnId: turn.id, callId, status: status === "completed" ? "success" : status, output: this.safe(row.rawOutput) });
    }
  }
  private maybeCompact(): void {
    if (this.opening || this.closing || this.turn || this.compacting || this.configuring || this.thresholdReached || this.compactAt == null
      || (this.context?.usedTokens ?? -1) < this.compactAt || this.supports["compact-request"] !== "supported") return;
    // Set before writing; do not loop while high after an unconfirmed compaction.
    this.thresholdReached = true;
    try { this.bridge.check(); }
    catch { void this.dispose(policyFailure()).catch(() => {}); return; }
    this.startCompaction();
  }
  private startCompaction(): void {
    this.compacting = this.wire.call("session/prompt", { sessionId: this.coordinate, prompt: [{ type: "text", text: "/compact" }] });
    const deadline = setTimeout(() => this.wire.end(disconnected()), 60_000);
    void this.compacting.then(() => {}, () => {}).finally(() => {
      clearTimeout(deadline);
      this.compacting = undefined;
      // Prompt completion is not evidence of compaction. Only genuine used updates are reported.
    });
  }
  private streamText(turn: TurnState, kind: "text" | "thinking", next: string, flush = false): void {
    let output = this.redact(turn.tails[kind] + next);
    let hold = 0;
    // ACP can split a bearer across adjacent chunks. Delay only suffixes that might grow
    // into a complete secret; never emit a known secret to text/thinking subscribers.
    if (!flush) for (const secret of this.mcp.secrets) {
      for (let size = Math.min(secret.length - 1, output.length); size > hold; size -= 1) {
        if (output.endsWith(secret.slice(0, size))) { hold = size; break; }
      }
    }
    turn.tails[kind] = hold ? output.slice(-hold) : "";
    if (hold) output = output.slice(0, -hold);
    if (!output) return;
    if (kind === "text") turn.answer += output;
    this.emit({ kind, turnId: turn.id, text: output });
  }
  private redact(value: string): string {
    for (const secret of this.mcp.secrets) value = value.replaceAll(secret, "[redacted]");
    return value;
  }
  private maybeRedact(value: unknown): string | undefined { return typeof value === "string" ? this.redact(value) : undefined; }
  private safe(value: unknown): unknown {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map(item => this.safe(item));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.redact(key), this.safe(item)]));
    return value;
  }
}

function choices(config: Fields): { id: string; label: string }[] {
  return array(config.options).flatMap(entry => {
    const row = object(entry);
    const key = text(row.value);
    return key ? [{ id: key, label: text(row.name) ?? key }] : [];
  });
}
