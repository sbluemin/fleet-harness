import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { OwnedProcessPort } from "@fleet-console/process";
import {
  RuntimeError, checkRuntimeOpen, checkRuntimeTurn, requireRuntimeCapabilities, type RuntimeCapabilities,
  type RuntimeCommand, type RuntimeContextUsage, type RuntimeEvent, type RuntimeFailure, type RuntimeInput,
  type RuntimeMcpEndpoint, type RuntimeMcpLease, type RuntimeModel, type RuntimeModelSelection,
  type RuntimeOpenRequest, type RuntimePermissionDecision, type RuntimePort, type RuntimeSession,
  type RuntimeTool, type RuntimeToolCall, type RuntimeTurn, type RuntimeTurnResult,
} from "../canonical/index.js";
import { assertInternalMcpTokensNotShared } from "../mcp/index.js";
import { parseAntigravityModelSnapshot, type AntigravityModelSnapshot } from "./model-snapshot.js";
import { AgyAcpError, startVerifiedAgyAcp, supportsAntigravityAcpPlatform, verifyAgyHome, verifyAgyInstallation, type AgyAcpLaunch, type AgyAcpProcess } from "./process.js";
import { AcpWire, array, object, text, tokens, type Fields } from "./wire.js";

const id = "antigravity" as const;
const capabilities: RuntimeCapabilities = Object.freeze({
  load: "supported", resume: "supported", "assign-session-id": "unsupported", "replace-instructions": "unsupported",
  "no-tools": "unsupported", "structured-output": "unsupported", "turn-limit": "unsupported", "budget-limit": "unsupported",
  "image-input": "unknown", steer: "supported", "model-catalog": "supported", "change-model": "supported",
  "change-effort": "supported", "command-catalog": "supported", "mcp-stdio": "supported", "mcp-http": "supported",
  "compact-request": "unknown", "compact-events": "unsupported", "context-breakdown": "unsupported",
  tasks: "unsupported", "stop-task": "unsupported",
});
const invalid = (message: string) => new RuntimeError("invalid-request", message);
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
  /** Host-only admission for Objective commander/member. Allows project and ancestor discovery, not personal settings. */
  readonly profile?: "objective-project";
  /** Host approval of a managed cwd inside the Console data root; never applies to additional roots. */
  readonly isManagedWorkspace?: (cwd: string) => boolean;
  /** Host-owned staging admission for this exact opening signal and additional root. */
  readonly isStagedRoot?: (root: string, signal: AbortSignal) => boolean;
  /** Selected by trusted host composition, not by an open request. Applies only to ACP permission requests. */
  readonly permissionPolicy?: { readonly denyDirectEdits: true };
  /** Host supplies its existing threshold for the applicable session, not a role tag. */
  readonly compactAtTokens?: (request: RuntimeOpenRequest) => number | null | undefined;
}

export type AntigravityAvailability = { readonly available: true } | { readonly available: false; readonly failure: RuntimeFailure };

export interface AntigravityRuntimePort extends RuntimePort {
  /** Host-owned Objective scope. This filters only ACP permission requests, not vendor execution. */
  withObjectivePermissions(subagentsKept: () => boolean): RuntimePort;
  /** Eligibility of this host installation and HOME slot, not account login or model availability. */
  getAvailability(): AntigravityAvailability;
  /** Explicit host operation only. One empty ACP session, no prompt, authentication call or Fleet MCP. */
  discoverModels(signal?: AbortSignal): Promise<readonly RuntimeModel[]>;
  /** The same last successful snapshot as listModels, without starting a process. */
  readConfirmedModels(): readonly RuntimeModel[] | undefined;
  listModels(): Promise<readonly RuntimeModel[] | undefined>;
  /** Host-only persistence. Restoration checks the same installation and isolation slot. */
  captureModelSnapshot(): AntigravityModelSnapshot | undefined;
  restoreModelSnapshot(snapshot: unknown): boolean;
  /** Host calls this on account/settings changes; it also cancels an in-flight discovery. */
  invalidateModels(): void;
}

export function createAntigravityRuntime(options: AntigravityRuntimeOptions): AntigravityRuntimePort {
  const denyDirectEdits = options.permissionPolicy?.denyDirectEdits === true;
  const profile = options.profile;
  const launch = { ...options, env: childEnv(options.env) };
  let catalogue: { readonly key: string; readonly models: readonly RuntimeModel[] } | undefined;
  let discovery: AbortController | undefined;

  function launchContext() {
    if (profile !== "objective-project") throw new RuntimeError("policy-unavailable", "This host has not approved Antigravity ACP for Objective workspaces.");
    if (!supportsAntigravityAcpPlatform()) {
      throw new RuntimeError("unsupported", "Antigravity ACP requires a supported macOS or Linux installation.");
    }
    try {
      const installed = verifyAgyInstallation(launch);
      const home = verifyAgyHome(launch.consoleDataDir, launch.env.HOME);
      const root = lstatSync(home.root, { bigint: true });
      const personal = lstatSync(home.home, { bigint: true });
      if (!root.isDirectory() || !personal.isDirectory()) throw new RuntimeError("policy-unavailable", "The Antigravity settings boundary changed.");
      // Bind to the exact resolved executable and the verified settings boundary. Directory
      // timestamps change during normal use; their device/inode/mode and paths do not.
      const key = createHash("sha256").update(JSON.stringify([
        installed.identity, home.root, `${root.dev}:${root.ino}:${root.uid}:${root.mode}`,
        home.home, `${personal.dev}:${personal.ino}:${personal.uid}:${personal.mode}`, home.geminiDir, home.personalGemini,
      ])).digest("hex");
      return { installed, home, key };
    } catch (error) { throw launchError(error); }
  }

  function readConfirmedModels(): readonly RuntimeModel[] | undefined {
    if (!catalogue) return undefined;
    try { if (catalogue.key === launchContext().key) return catalogue.models; }
    catch { /* Changed installation or unsafe layout: suppress the snapshot. */ }
    catalogue = undefined;
    return undefined;
  }

  return { id, capabilities, open,
    withObjectivePermissions(subagentsKept) {
      return { id, capabilities, async listModels() { return readConfirmedModels(); }, open: (request) => open(request, subagentsKept() === true) };
    },
    getAvailability() {
      try { launchContext(); return { available: true }; }
      catch (error) { return { available: false, failure: failure(error) }; }
    },
    readConfirmedModels,
    async listModels() { return readConfirmedModels(); },
    captureModelSnapshot() {
      const models = readConfirmedModels();
      return models && catalogue && { binding: catalogue.key, models };
    },
    restoreModelSnapshot(input) {
      if (discovery || catalogue) return false;
      const snapshot = parseAntigravityModelSnapshot(input);
      if (!snapshot) return false;
      try {
        if (launchContext().key !== snapshot.binding) return false;
        catalogue = { key: snapshot.binding, models: snapshot.models };
        return true;
      } catch { return false; }
    },
    invalidateModels() { catalogue = undefined; discovery?.abort(); },
    async discoverModels(signal) {
      if (signal?.aborted) throw cancelled();
      if (discovery) throw invalid("Antigravity ACP model discovery is already running.");
      const context = launchContext();
      catalogue = undefined;
      const controller = new AbortController();
      discovery = controller;
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      try {
        if (signal?.aborted) abort();
        const models = await discoverModelsInScratch(launch, context, controller.signal);
        if (controller.signal.aborted) throw cancelled();
        if (launchContext().key !== context.key) throw new RuntimeError("policy-unavailable", "The Antigravity executable changed during discovery.");
        const snapshot = parseAntigravityModelSnapshot({ binding: context.key, models });
        if (!snapshot) throw new RuntimeError("unsupported", "Antigravity ACP returned an invalid model catalogue.");
        catalogue = { key: snapshot.binding, models: snapshot.models };
        return snapshot.models;
      } catch (error) {
        if (controller.signal.aborted) throw cancelled();
        throw launchError(error);
      } finally {
        signal?.removeEventListener("abort", abort);
        discovery = undefined;
      }
    },
  };

  async function open(request: RuntimeOpenRequest, objectiveSubagentsKept?: boolean): Promise<RuntimeSession> {
    checkRuntimeOpen(id, { ...capabilities, "image-input": "supported", "compact-request": "supported" }, request);
    if (!absolute(request.cwd) || request.additionalRoots?.some(root => !absolute(root))) throw invalid("ACP work roots must be absolute.");
    if (!request.model.id || request.effort === null) throw invalid("ACP requires an explicit model and cannot reset effort to an unknown default.");
    if (request.policy?.settings !== "isolated" || request.policy.tools || request.policy.ambientMcp === "deny") {
      throw new RuntimeError("policy-unavailable", "This ACP profile requires isolated settings and cannot enforce mandatory tool restrictions or exclude project MCP.");
    }
    if (request.signal?.aborted) throw cancelled();
    const context = launchContext();
    const cwd = projectRoot(request.cwd, context.home, options.isManagedWorkspace);
    const staged = (root: string) => request.signal !== undefined && !request.signal.aborted && options.isStagedRoot?.(root, request.signal) === true;
    const additionalRoots = request.additionalRoots?.map(root => projectRoot(root, context.home, staged));
    if (!request.mcp) throw mcpFailure();

    let lease: RuntimeMcpLease | undefined;
    let child: AgyAcpProcess | undefined;
    let session: AcpSession | undefined;
    try {
      try { lease = await request.mcp.bind({ runtime: id, origin: request.origin, signal: request.signal ?? new AbortController().signal }); }
      catch { throw mcpFailure(); }
      if (!lease || !Array.isArray(lease.endpoints) || typeof lease.cancelPending !== "function" || typeof lease.release !== "function") throw mcpFailure();
      const wireMcp = prepareMcp(lease.endpoints, request.origin.mode !== "new");
      if (request.signal?.aborted) throw cancelled();
      const compactAt = options.compactAtTokens?.(request);
      if (compactAt != null && (!Number.isSafeInteger(compactAt) || compactAt <= 0)) throw invalid("Invalid ACP compaction threshold.");
      if (launchContext().key !== context.key || projectRoot(request.cwd, context.home, options.isManagedWorkspace) !== cwd
        || request.additionalRoots?.some((root, index) => projectRoot(root, context.home, staged) !== additionalRoots?.[index])) {
        throw new RuntimeError("policy-unavailable", "The Antigravity executable, settings slot or workspace changed before launch.");
      }
      child = startVerifiedAgyAcp(launch.processes, { ...launch, cwd, consoleDataDir: context.home.root }, context.installed);
      session = new AcpSession({ ...request, cwd, additionalRoots }, child, lease, wireMcp, compactAt, denyDirectEdits, objectiveSubagentsKept);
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
      else await Promise.allSettled([Promise.resolve().then(() => lease?.release()), child?.close()]);
      if (request.signal?.aborted) throw cancelled();
      throw launchError(error);
    }
  }
}

function launchError(error: unknown): RuntimeError {
  if (error instanceof RuntimeError) return error;
  if (error instanceof AgyAcpError) {
    const code = error.code === "unsafe-config-directory" || error.code === "executable-changed" ? "policy-unavailable"
      : error.code === "unsupported-platform" || error.code === "executable-unavailable" ? "unsupported" : "failed";
    return new RuntimeError(code, error.message);
  }
  return new RuntimeError("failed", "Antigravity ACP could not start.");
}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function projectRoot(input: string, home: ReturnType<typeof verifyAgyHome>, admitsInternalRoot?: (root: string) => boolean): string {
  try {
    const resolved = realpathSync(input);
    // Managed workspaces and staged extensions must be explicitly admitted in their own roles.
    // Never accept an alias into the managed namespace or a root overlapping the settings slot.
    if (!statSync(resolved).isDirectory() || within(resolved, home.home) || within(home.personalGemini, resolved)
      || within(resolved, home.personalGemini) || within(home.geminiDir, resolved) || within(resolved, home.geminiDir)
      || (within(home.root, resolved) && (input !== resolved || !admitsInternalRoot?.(resolved)))) throw new Error();
    return resolved;
  } catch { throw new RuntimeError("policy-unavailable", "Antigravity ACP requires project roots separate from personal and Console settings."); }
}

async function initialize(wire: AcpWire): Promise<Fields> {
  const init = await wire.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "fleet-console", version: "1" } });
  if (init.protocolVersion !== 1) {
    throw new RuntimeError("unsupported", "The installed Antigravity CLI does not support ACP protocol version 1.");
  }
  return object(init.agentCapabilities);
}

async function discoverModelsInScratch(launch: AntigravityRuntimeOptions,
  context: { readonly installed: ReturnType<typeof verifyAgyInstallation>; readonly home: ReturnType<typeof verifyAgyHome> }, signal: AbortSignal): Promise<readonly RuntimeModel[]> {
  // Workspace discovery can walk to a repository root. A clean child folder in a repo
  // is not an empty discovery workspace; require an out-of-repo Console data slot.
  for (let root = context.home.root; ; root = path.dirname(root)) {
    if (lstatSync(path.join(root, ".git"), { throwIfNoEntry: false })) {
      throw new RuntimeError("policy-unavailable", "Antigravity model discovery requires a Console data slot outside a Git workspace.");
    }
    if (path.dirname(root) === root) break;
  }
  if (signal.aborted) throw cancelled();
  const scratch = mkdtempSync(path.join(context.home.root, "agy-discovery-"));
  let child: AgyAcpProcess | undefined;
  let wire: AcpWire | undefined;
  const abort = () => wire?.end(cancelled());
  try {
    const cwd = path.join(scratch, "workspace");
    mkdirSync(cwd, { mode: 0o700 });
    child = startVerifiedAgyAcp(launch.processes, { ...launch, cwd, consoleDataDir: scratch }, context.installed);
    wire = new AcpWire(child, (method, _params, rpcId) => {
      if (rpcId === undefined) return;
      if (method === "session/request_permission") wire?.reply(rpcId, { outcome: { outcome: "cancelled" } });
      else wire?.unknown(rpcId);
    }, () => {});
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) throw cancelled();
    const caps = await initialize(wire);
    const opened = await wire.call("session/new", { cwd, mcpServers: [] });
    const sessionId = text(opened.sessionId);
    if (!sessionId) throw disconnected();
    const invalidConfig = () => new RuntimeError("unsupported", "Antigravity ACP did not confirm the complete model and effort catalogue.");
    const config = (value: unknown, name: string) => {
      if (!Array.isArray(value)) throw invalidConfig();
      const matches = value.map(object).filter(option => option.id === name || option.category === name);
      if (matches.length > 1) throw invalidConfig();
      return matches[0];
    };
    const selectOptions = (option: Fields, limit: number) => {
      if (!Array.isArray(option.options) || option.options.length > limit) throw invalidConfig();
      return option.options.map(value => {
        const row = object(value);
        if (typeof row.value !== "string" || !row.value || typeof row.name !== "string" || !row.name) throw invalidConfig();
        return { id: row.value, label: row.name };
      });
    };
    const select = config(opened.configOptions, "model");
    const configId = text(select?.id);
    if (!select || !configId) throw invalidConfig();
    const modelOptions = selectOptions(select, 128);
    if (!modelOptions.length || !modelOptions.some(option => option.id === select.currentValue)
      || new Set(modelOptions.map(option => option.id)).size !== modelOptions.length) throw invalidConfig();
    const models: RuntimeModel[] = [];
    let current = opened.configOptions;
    for (const option of modelOptions) {
      if (signal.aborted) throw cancelled();
      if (config(current, "model")?.currentValue !== option.id) {
        const selected = await wire.call("session/set_config_option", { sessionId, configId, value: option.id });
        current = selected.configOptions;
      }
      const returnedModel = config(current, "model");
      if (returnedModel?.id !== configId || returnedModel.currentValue !== option.id) throw invalidConfig();
      const thought = config(current, "thought_level");
      const efforts = thought ? selectOptions(thought, 32) : [];
      // Only the provider's value in a fresh session with no thought_level changes.
      // Do not infer a default from the order of the choices.
      const defaultEffort = text(thought?.currentValue);
      if (thought && (!efforts.length || !efforts.some(effort => effort.id === defaultEffort))) throw invalidConfig();
      models.push({ model: { runtime: id, id: option.id }, label: option.label, efforts,
        ...(defaultEffort !== undefined && { defaultEffort }) });
    }
    if (object(caps.sessionCapabilities).close) await wire.call("session/close", { sessionId });
    return models;
  } finally {
    signal.removeEventListener("abort", abort);
    wire?.end();
    // Do not remove files underneath a process whose exit the Console has not confirmed.
    await child?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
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

function prepareMcp(endpoints: readonly RuntimeMcpEndpoint[], restoring: boolean): { names: ReadonlyMap<string, string>; servers: Fields[]; secrets: string[] } {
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
  // Some providers also reconnect persisted servers. A fresh wire name cannot collide with
  // the persisted Fleet descriptor; canonical tool names still use the stable server name.
  const connection = restoring ? `fleet-${randomUUID().replaceAll("-", "")}` : undefined;
  const aliases = new Map<string, string>();
  const servers = endpoints.map((endpoint, index) => {
    const name = connection && endpoint.rotateOnRestore ? `${connection}-${index}` : endpoint.name;
    aliases.set(name, endpoint.name);
    return endpoint.transport === "http"
      ? { type: "http", name, url: endpoint.url, headers: entries(endpoint.headers) }
      : { name, command: endpoint.command, args: [...(endpoint.args ?? [])], env: entries(endpoint.env) };
  });
  return { names: aliases, servers, secrets: [...secrets].sort((a, b) => b.length - a.length) };
}

type Event = RuntimeEvent extends infer E ? E extends RuntimeEvent ? Omit<E, "sequence"> : never : never;
type RpcId = string | number;
const commandToken = /^[A-Za-z0-9:_-]{1,128}$/;
const promptCommand = /^\s*\/([A-Za-z0-9:_-]{1,128})(?:\s|$)/;
interface InputWire { readonly id: string; started: boolean }
interface TurnState {
  readonly id: string;
  readonly command?: string;
  readonly startedAt: number;
  readonly inputIds: Set<string>;
  readonly done: Promise<void>;
  readonly finished: () => void;
  readonly permissions: Map<string, { wireId: RpcId; deny?: string; allow?: string }>;
  readonly calls: Map<string, { call: RuntimeToolCall; ended: boolean }>;
  readonly toolOwners: Map<string, InputWire>;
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
  private updateBytes = 0;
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
    private readonly lease: RuntimeMcpLease | undefined, private readonly mcp: ReturnType<typeof prepareMcp>,
    private readonly compactAt: number | null | undefined, private readonly denyDirectEdits: boolean,
    private readonly objectiveSubagentsKept?: boolean) {
    this.wire = new AcpWire(child, (method, params, rpcId) => this.message(method, params, rpcId), err => {
      void this.dispose(err).catch(() => {});
    });
  }

  async open(): Promise<void> {
    const caps = await initialize(this.wire);
    const meta = object(object(caps._meta).antigravity);
    const extra = this.request.additionalRoots ?? [];
    const directories = object(caps.sessionCapabilities).additionalDirectories;
    if (extra.length && (!directories || typeof directories !== "object" || Array.isArray(directories))) {
      throw new RuntimeError("unsupported", "ACP did not confirm additional work directories.");
    }
    if (this.request.instructions && object(meta.systemPrompt).append !== true) throw new RuntimeError("unsupported", "ACP did not confirm append instructions.");
    const sessionCaps = object(caps.sessionCapabilities);
    this.supports.load = caps.loadSession === true ? "supported" : "unsupported";
    this.supports.resume = sessionCaps.resume && typeof sessionCaps.resume === "object" && !Array.isArray(sessionCaps.resume) ? "supported" : "unsupported";
    this.supports["image-input"] = object(caps.promptCapabilities).image === true ? "supported" : "unsupported";
    const compactRequired = this.request.requires?.includes("compact-request");
    const requires = this.request.requires?.filter(cap => cap !== "compact-request");
    if (requires) requireRuntimeCapabilities(this.supports, ...requires);
    const origin = this.request.origin;
    const saved = origin.mode === "new" ? undefined : origin.session.id;
    if (origin.mode !== "new") {
      requireRuntimeCapabilities(this.supports, origin.mode);
      if (!saved || this.redact(saved) !== saved) throw invalid("Invalid saved ACP session coordinate.");
    }
    let replayBoundary = 0;
    const opened = await this.wire.call(`session/${origin.mode}`, {
      ...(saved !== undefined ? { sessionId: saved } : {}),
      cwd: this.request.cwd, ...(extra.length ? { additionalDirectories: extra } : {}), mcpServers: this.mcp.servers,
      ...(this.request.instructions && { _meta: { antigravity: { systemPrompt: { append: this.request.instructions.text } } } }),
    }, () => { replayBoundary = this.updates.length; });
    const coordinate = saved ?? text(opened.sessionId);
    if (!coordinate || this.redact(coordinate) !== coordinate || this.closing
      || (saved !== undefined && opened.sessionId !== undefined && opened.sessionId !== saved)) throw disconnected();
    this.coordinate = coordinate;
    this.models = array(object(opened.models).availableModels).flatMap(value => {
      const row = object(value);
      return typeof row.modelId === "string" && this.redact(row.modelId) === row.modelId && typeof row.name === "string"
        ? [{ model: { runtime: id, id: row.modelId }, label: this.redact(row.name) }] : [];
    });
    this.readConfig(opened.configOptions);
    const startup = this.updates.splice(0);
    if (origin.mode === "load") this.replay(startup.slice(0, replayBoundary).filter(update => update.sessionId === coordinate));
    if (this.request.title) this.emit({ kind: "title", title: this.redact(this.request.title) });
    for (const update of startup) if (update.sessionId === coordinate) this.update(update.update);
    // Opening also buffers config/usage notifications emitted alongside setup. Replay is already sealed.
    await this.configure(this.request);
    this.opening = false;
    for (const update of this.updates.splice(0)) if (update.sessionId === coordinate) this.update(update.update);
    if (compactRequired) {
      if (!this.commands && !this.closing) await new Promise<void>(resolve => {
        const timer = setTimeout(() => this.onCommands?.(), deadlineMs);
        this.onCommands = () => { clearTimeout(timer); this.onCommands = undefined; resolve(); };
      });
      this.ensureOpen();
      requireRuntimeCapabilities(this.supports, "compact-request");
    }
    this.ensureOpen();
    this.maybeCompact();
  }

  private replay(updates: readonly { update: Fields }[]): void {
    let role: "user" | "assistant" | undefined;
    let chunks: string[] = [];
    const flush = () => {
      if (role && chunks.length) this.emit({ kind: "history-message", role, content: this.redact(chunks.join("")) });
      chunks = [];
    };
    for (const { update } of updates) {
      const next = update.sessionUpdate === "user_message_chunk" ? "user" : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
      const content = object(update.content);
      if (!next || content.type !== "text" || typeof content.text !== "string") continue;
      if (next !== role) { flush(); role = next; }
      chunks.push(content.text);
    }
    flush();
    this.emit({ kind: "history-end" });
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
    const { blocks, command } = this.prompt(turn, true);
    this.reserve(turn.id);
    if (command === "compact") this.thresholdReached = true; // don't immediately repeat it as an automatic request
    let finished!: () => void;
    const state: TurnState = {
      id: turn.id, ...(command ? { command } : {}), startedAt: Date.now(), inputIds: new Set([turn.id]),
      done: new Promise<void>(resolve => { finished = resolve; }), finished: () => finished(),
      current: { id: turn.id, started: false }, permissions: new Map(), calls: new Map(), toolOwners: new Map(), answer: "", tails: { text: "", thinking: "" },
    };
    this.turn = state;
    const abort = () => { void this.interrupt().catch(() => {}); };
    turn.signal?.addEventListener("abort", abort, { once: true });
    state.clearAbort = () => turn.signal?.removeEventListener("abort", abort);
    this.dispatch(state, state.current, blocks);
  }

  async steer(input: RuntimeInput): Promise<void> {
    this.ensureOpen();
    const turn = this.turn;
    if (!turn || turn.incoming || turn.command || turn.interrupting || turn.settling) {
      throw invalid("ACP requires an active ordinary turn without a pending handoff.");
    }
    const { blocks } = this.prompt(input, false);
    this.reserve(input.id);
    turn.inputIds.add(input.id);
    const next: InputWire = { id: input.id, started: false };
    turn.incoming = next;
    turn.steerTimer = setTimeout(() => this.wire.end(disconnected()), deadlineMs);
    this.dispatch(turn, next, blocks);
  }

  private dispatch(turn: TurnState, input: InputWire, prompt: Fields[]): void {
    const pending = this.wire.call("session/prompt", { sessionId: this.coordinate, prompt }, (error, reply) => {
      if (this.turn !== turn || this.closing || turn.interrupting) return;
      const stop = text(reply?.stopReason);
      if (turn.incoming) {
        // The provider's reply to the previous prompt is the wire boundary. ACP v1
        // updates don't carry a prompt ID: before this reply they belong to the old
        // segment, after it to the replacement. A reversed reply is ambiguous.
        if (turn.incoming === input || error || (stop !== "end_turn" && stop !== "cancelled")) { this.wire.end(disconnected()); return; }
        clearTimeout(turn.steerTimer);
        this.clearPermissions(turn); // requests from the old prompt cannot authorize its replacement
        if (stop === "end_turn") this.started(turn, input);
        else if (turn.inputIds.delete(input.id)) this.emit({ kind: "input-cancelled", turnId: turn.id, inputId: input.id });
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
        if (stop === "end_turn" && turn.command === "compact") {
          // ACP's prompt reply acknowledges the command; it has no compaction result.
          this.settle(turn, { status: "failed", failure: { code: "incomplete", message: "Antigravity ACP did not confirm compaction." }, usage: meter });
        } else if (stop === "end_turn") this.settle(turn, { status: "success", answer: turn.answer, usage: meter });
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
    if (!turn || !pending || turn.interrupting || turn.settling || this.closing) throw invalid("ACP permission request is no longer pending.");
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
    this.startCompaction();
  }

  close(): Promise<void> { return this.dispose(); }

  dispose(reason?: RuntimeFailure): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      this.onCommands?.();
      const turn = this.turn;
      if (turn) this.clearPermissions(turn);
      this.wire.end();
      const [processClose, leaseRelease] = await Promise.allSettled([
        this.child.close(), Promise.resolve().then(() => this.lease?.release()),
      ]);
      const cleanup = leaseRelease.status === "rejected" ? mcpFailure() : processClose.status === "rejected" ? disconnected() : undefined;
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
  private prompt(input: RuntimeInput, primary: boolean): { blocks: Fields[]; command?: string } {
    const inputBlocks = typeof input.content === "string" ? [{ kind: "text" as const, text: input.content }] : input.content;
    if (inputBlocks.length === 0) throw invalid("ACP requires a nonempty input.");
    if (inputBlocks.some(block => block.kind === "image")) requireRuntimeCapabilities(this.supports, "image-input");
    let command: string | undefined;
    const blocks = inputBlocks.map(block => {
      if (block.kind !== "text") return { type: "image", data: block.base64, mimeType: block.mediaType };
      const name = promptCommand.exec(block.text)?.[1];
      if (!name) return { type: "text", text: block.text };
      if (!primary || inputBlocks.length !== 1 || !this.commands?.some(entry => entry.name === name)) {
        throw invalid("ACP slash command is not advertised for this input.");
      }
      command = name;
      return { type: "text", text: block.text.trimStart() };
    });
    return { blocks, ...(command ? { command } : {}) };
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
        const update = object(params.update);
        const loads = this.request.origin.mode === "load";
        if (loads) this.updateBytes += Buffer.byteLength(JSON.stringify(update));
        if (this.updates.length >= (loads ? 16_384 : 100) || this.updateBytes > 32 * 1024 * 1024) {
          this.wire.end(disconnected()); return;
        }
        this.updates.push({ sessionId: params.sessionId, update });
      } else if (!this.closing && params.sessionId === this.coordinate) this.update(object(params.update));
    }
  }
  private permission(params: Fields, rpcId: RpcId): void {
    const options = array(params.options).map(object);
    const deny = onceOption(options, "reject_once");
    const allow = onceOption(options, "allow_once");
    const turn = this.turn;
    const row = object(params.toolCall);
    const tool = matchTool(text(row.name), this.mcp.names, this.objectiveSubagentsKept !== undefined);
    const toolCallId = text(row.toolCallId);
    const owner = toolCallId && turn?.toolOwners.get(toolCallId);
    if (this.closing || !turn || turn.interrupting || turn.settling || params.sessionId !== this.coordinate || !tool || !toolCallId
      || (owner && owner !== turn.current) || this.redact(toolCallId) !== toolCallId || this.redact(tool.name) !== tool.name || !allow || !deny
      || (this.denyDirectEdits && tool.source === "builtin" && (tool.name === "write_file" || row.kind === "edit"))
      || (this.objectiveSubagentsKept === false && tool.source === "builtin" && isSubagentRequest(tool.name, row.kind))) {
      this.permissionReply(rpcId, deny); return;
    }
    // This mediates permission requests, not tool execution. Never infer a shell approval
    // from the role's edit policy or from the provider's reported tool kind.
    turn.toolOwners.set(toolCallId, turn.current);
    this.started(turn, turn.current);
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
        const commands = new Map<string, RuntimeCommand>();
        for (const candidate of array(row.availableCommands)) {
          const item = object(candidate);
          const name = text(item.name);
          if (!name || !commandToken.test(name) || this.redact(name) !== name || commands.has(name)) continue;
          const description = this.maybeRedact(item.description);
          const argumentHint = this.maybeRedact(object(item.input).hint);
          commands.set(name, { name, ...(description === undefined ? {} : { description }), ...(argumentHint === undefined ? {} : { argumentHint }) });
        }
        this.commands = [...commands.values()];
        this.supports["compact-request"] = commands.has("compact") ? "supported" : "unsupported";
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
      this.started(turn, turn.current);
      this.streamText(turn, row.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", entry.text);
      return;
    }
    if (row.sessionUpdate !== "tool_call" && row.sessionUpdate !== "tool_call_update") return;
    const callId = text(row.toolCallId);
    if (!callId || this.redact(callId) !== callId) return;
    const owner = turn.toolOwners.get(callId) ?? turn.current;
    turn.toolOwners.set(callId, owner);
    // A late tool update still belongs to its original segment, so it cannot
    // acknowledge consumption of the replacement input.
    this.started(turn, owner);
    let seen = turn.calls.get(callId);
    if (!seen) {
      const toolName = this.maybeRedact(row.name);
      const tool = matchTool(toolName, this.mcp.names, this.objectiveSubagentsKept !== undefined) ?? { source: "builtin", name: toolName ?? "unknown" };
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

function onceOption(options: Fields[], kind: "allow_once" | "reject_once"): string | undefined {
  const matching = options.filter(option => option.kind === kind);
  const optionId = matching.length === 1 && text(matching[0].optionId);
  // Never select an ID also advertised as a standing approval or competing choice.
  return optionId && options.filter(option => option.optionId === optionId).length === 1 ? optionId : undefined;
}

const knownBuiltins = new Set(["read_file", "write_file", "run_command"]);
const toolNamePattern = /^[a-z][a-z0-9_.:-]{0,127}$/i;
function matchTool(name: string | undefined, servers: ReadonlyMap<string, string>, objective: boolean): RuntimeTool | undefined {
  if (!name) return;
  for (const [wire, server] of servers) {
    const prefix = `mcp_${wire}_`;
    if (name.startsWith(prefix) && name.length > prefix.length) return { source: "mcp", server, name: name.slice(prefix.length) };
  }
  // A non-leased MCP namespace is not an ordinary provider tool; host MCP still authorizes each call.
  if (knownBuiltins.has(name) || (objective && toolNamePattern.test(name) && !/^mcp(?:[_.:-]|$)/i.test(name))) return { source: "builtin", name };
}

function isSubagentRequest(name: string, kind: unknown): boolean {
  // Request-level fallback only: the vendor can run previously allowed tools without asking.
  const normalize = (value: string) => value.toLowerCase().replace(/[-_.:]/g, "");
  return ["agent", "task", "subagent", "invokesubagent", "spawnagent", "spawnsubagent", "runsubagent", "delegatetoagent"].includes(normalize(name))
    || (typeof kind === "string" && normalize(kind) === "subagent");
}

function choices(config: Fields): { id: string; label: string }[] {
  return array(config.options).flatMap(entry => {
    const row = object(entry);
    const key = text(row.value);
    return key ? [{ id: key, label: text(row.name) ?? key }] : [];
  });
}
