import fs from "node:fs/promises";
import path from "node:path";
import { RuntimeError, type RuntimeMcpBinding, type RuntimeMcpEndpoint, type RuntimeMcpLease, type RuntimeOpenRequest, type RuntimePort, type RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import { objectiveSessionPlugins } from "../shared/contracts/plugins.js";
import { stageAntigravityHomeSkills, type StagedAntigravityHomeSkills } from "./antigravity-home-skills.js";
import { prepareAntigravityPlugins, type AntigravityPluginStage, type AntigravityPluginStageOptions, type PluginMcpBindRequest, type PluginMcpCandidate } from "./antigravity-plugins.js";
import type { CommodorePlugins } from "./plugins.js";

interface ObjectiveScope {
  readonly objectiveId: string;
  readonly commodoreId: string;
  readonly cwd: string;
  readonly role: "commander" | "member";
}
type Turn = { settle(): void; cancel(): void };
interface TurnScopedMcp extends RuntimeMcpBinding { beginTurn(): Turn; cancelComputerUse?(): void }
interface Selection {
  readonly global: readonly string[];
  readonly own: readonly string[];
  readonly globalExcluded?: readonly string[];
  readonly ownExcluded?: readonly string[];
}
interface PluginMcpAuthority {
  /** Existing, host-owned HTTP origin only. A raw remote URL or a vendor-spawned stdio command has no Fleet turn gate. */
  readonly origin: string;
  readonly reservedNames?: ReadonlySet<string>;
  /** Validate role, selection and the exact declaration explicitly. The served relay must check acquireToolCallSignal on each call. */
  readonly authorizeAndBind: (input: {
    readonly scope: ObjectiveScope;
    readonly candidate: PluginMcpCandidate;
    readonly acquireToolCallSignal: () => AbortSignal | undefined;
    readonly opening: AbortSignal;
  }) => ReturnType<PluginMcpBindRequest["authorizeAndBind"]>;
}
export interface ObjectiveAntigravityExtensionsOptions {
  readonly scope: ObjectiveScope;
  readonly runtime: RuntimePort;
  readonly baseMcp: TurnScopedMcp;
  /** The same persisted selection fields as the Claude Objective launcher, read on each connection; absent means scope no longer exists. */
  readonly readSelection: () => Selection | undefined;
  readonly plugins: Pick<CommodorePlugins, "antigravityInputs">;
  readonly stagingParent: string;
  /** Authorize only newly staged roots, for the duration of this runtime open. */
  readonly admitRoots?: (signal: AbortSignal, roots: readonly string[]) => () => void;
  /** Explicit official path only; omitted does not consult HOME or any user settings. */
  readonly homeSkillsDirectory?: string;
  readonly fleetSkillNames?: readonly string[];
  readonly reservedPluginNames?: ReadonlySet<string>;
  readonly pluginMcp?: PluginMcpAuthority;
  /** Deliver hooks only from the selected, exact Fleet-reviewed plugin snapshot. */
  readonly allowReviewedHooks?: boolean;
  /** No process is started by this module. The fallback transforms vetted static input only. */
  readonly convert?: AntigravityPluginStageOptions["convert"];
}

const wrongScope = () => new RuntimeError("invalid-request", "Objective Antigravity extension scope does not match the connection.");
const unavailable = () => new RuntimeError("mcp-unavailable", "Objective tool authority could not be established or revoked.");
const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

async function clean(...steps: Array<() => void | Promise<void>>): Promise<void> {
  const settled = await Promise.allSettled(steps.map(step => Promise.resolve().then(step)));
  if (settled.some(result => result.status === "rejected")) throw unavailable();
}

async function namesOfStagedSkills(root: string | undefined): Promise<readonly string[]> {
  if (!root) return [];
  const parent = path.join(root, ".agents", "plugins");
  const names = new Set<string>();
  for (const plugin of await fs.readdir(parent, { withFileTypes: true })) {
    if (!plugin.isDirectory()) continue;
    const skills = await fs.readdir(path.join(parent, plugin.name, "skills"), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []; // A reviewed plugin may contain hooks but no skills.
      throw error;
    });
    for (const skill of skills) if (skill.isDirectory()) names.add(skill.name);
  }
  return [...names];
}

/** Project sanitized Markdown and already-reviewed hook data; never stage MCP config or start a converter. */
const staticPluginConversion: AntigravityPluginStageOptions["convert"] = async ({ source, outputParent, signal }) => {
  const name = path.basename(source);
  if (!SKILL_NAME.test(name)) throw wrongScope();
  const output = path.join(outputParent, name);
  const written = new Set<string>();
  const children = (root: string) => fs.readdir(root, { withFileTypes: true }).then(entries => entries.sort((a, b) => a.name.localeCompare(b.name))).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const copy = async (candidate: string, file: string) => {
    signal.throwIfAborted();
    if (!SKILL_NAME.test(candidate) || written.has(candidate.toLowerCase())) return;
    const text = (await fs.readFile(file, "utf8")).replaceAll("\r\n", "\n");
    const header = /^---\n[\s\S]*?^---[ \t]*\n/m.exec(text);
    const body = (header?.index === 0 ? text.slice(header[0].length) : text).trimEnd();
    if (!body || /!\s*`/.test(body)) return;
    const dir = path.join(output, "skills", candidate);
    await fs.mkdir(dir, { mode: 0o700, recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), `---\nname: ${candidate}\n---\n${body}\n`, { flag: "wx", mode: 0o600 });
    written.add(candidate.toLowerCase());
  };
  await fs.mkdir(output, { mode: 0o700 });
  await fs.writeFile(path.join(output, "plugin.json"), JSON.stringify({ name }), { flag: "wx", mode: 0o600 });
  for (const entry of await children(path.join(source, "skills"))) {
    if (entry.isDirectory() && SKILL_NAME.test(entry.name)) await copy(entry.name, path.join(source, "skills", entry.name, "SKILL.md"));
  }
  for (const entry of await children(path.join(source, "commands"))) {
    if (entry.isFile() && entry.name.endsWith(".md")) await copy(`${name}-cmd-${entry.name.slice(0, -3)}`, path.join(source, "commands", entry.name));
  }
  // The stage supplies this private input only after reviewing the exact installed bytes.
  // It independently revalidates this intermediate shape and serializes the vendor file.
  const hooks = await fs.readFile(path.join(source, "hooks", "hooks.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (hooks !== undefined) {
    signal.throwIfAborted();
    await fs.writeFile(path.join(output, "hooks.json"), JSON.stringify({ [name]: JSON.parse(hooks).hooks }), { flag: "wx", mode: 0o600 });
  }
};

function relayOrigin(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.origin !== value) throw wrongScope();
  return parsed.origin;
}
function loopbackEndpoint(endpoint: RuntimeMcpEndpoint, origin: string): boolean {
  if (endpoint.transport !== "http") return false;
  try {
    const url = new URL(endpoint.url);
    return url.origin === origin && !url.username && !url.password && !url.search && !url.hash && url.pathname.startsWith("/mcp/");
  } catch { return false; }
}
function baseTokens(endpoints: readonly RuntimeMcpEndpoint[], origin: string): PluginMcpBindRequest["internalTokens"] {
  return endpoints.map(endpoint => {
    if (endpoint.transport !== "http" || !loopbackEndpoint(endpoint, origin)) throw unavailable();
    const auth = Object.entries(endpoint.headers ?? {}).filter(([key]) => key.toLowerCase() === "authorization");
    const token = auth.length === 1 && /^Bearer (\S+)$/i.exec(auth[0]![1])?.[1];
    if (!token) throw unavailable();
    return { serverName: endpoint.name, token };
  });
}
function collides(name: string, used: ReadonlySet<string>): boolean {
  return [...used].some(other => name === other || name.startsWith(`${other}_`) || other.startsWith(`${name}_`));
}

/** Replace the Objective seed's port and MCP together. Neither is shared between Objectives. */
export function composeObjectiveAntigravityRuntime(options: ObjectiveAntigravityExtensionsOptions): { readonly port: RuntimePort; readonly mcp: TurnScopedMcp } {
  const { runtime, baseMcp, pluginMcp } = options;
  const scope = Object.freeze({ ...options.scope });
  if (runtime.id !== "antigravity" || (scope.role !== "commander" && scope.role !== "member") || !scope.objectiveId || !scope.commodoreId || !path.isAbsolute(scope.cwd)) throw wrongScope();
  const origin = pluginMcp && relayOrigin(pluginMcp.origin);
  type Connection = ReturnType<typeof connectionFor>;
  let active: Connection | undefined;
  let poisoned = false;

  const mcp: TurnScopedMcp = {
    async bind() { throw wrongScope(); }, // The runtime receives a connection-specific binder in open().
    beginTurn() {
      if (!active) throw unavailable();
      return active.begin();
    },
    ...(baseMcp.cancelComputerUse ? { cancelComputerUse: baseMcp.cancelComputerUse.bind(baseMcp) } : {}),
  };
  const port: RuntimePort = {
    id: runtime.id, capabilities: runtime.capabilities,
    ...(runtime.listModels ? { listModels: runtime.listModels.bind(runtime) } : {}),
    async open(request) {
      if (request.mcp !== mcp || request.model.runtime !== "antigravity" || request.cwd !== scope.cwd || active
        || request.policy?.settings !== "isolated" || request.policy.tools?.mode === "none") throw wrongScope();
      if (poisoned) throw unavailable();
      const owned = connectionFor(request);
      active = owned;
      return owned.open();
    },
  };
  return { port, mcp };

  function connectionFor(request: RuntimeOpenRequest) {
    const closing = new AbortController();
    const stagingSignal = request.signal ? AbortSignal.any([request.signal, closing.signal]) : closing.signal;
    let plugin: AntigravityPluginStage | undefined;
    let home: StagedAntigravityHomeSkills | undefined;
    let tools: RuntimeMcpLease | undefined;
    let pluginTools: Awaited<ReturnType<AntigravityPluginStage["bindMcp"]>> | undefined;
    let session: RuntimeSession | undefined;
    let bound = false;
    let credentialCleanup: Promise<void> | undefined;
    let cleanup: Promise<void> | undefined;
    type ActiveTurn = { readonly signal: AbortController; readonly base: Turn; completion?: Promise<void> };
    let turn: ActiveTurn | undefined;

    function finish(current: ActiveTurn | undefined, method: keyof Turn): Promise<void> {
      if (!current) return Promise.resolve();
      return current.completion ??= (async () => {
        current.signal.abort();
        try {
          // The base binder settles synchronously. Only an installed relay might need to drain.
          if (!pluginTools) current.base[method]();
          else await clean(() => current.base[method](), () => pluginTools?.cancelPending());
        } finally { if (turn === current) turn = undefined; }
      })();
    }
    function releaseCredentials(): Promise<void> {
      return credentialCleanup ??= (async () => {
        try { await finish(turn, "cancel"); }
        finally { await clean(() => tools?.release(), () => pluginTools?.release()); }
      })();
    }
    function close(): Promise<void> {
      return cleanup ??= Promise.resolve().then(async () => {
        try {
          try { await session?.close(); }
          finally { await clean(releaseCredentials, () => plugin?.release(), () => home?.release()); }
        } catch (error) { poisoned = true; throw error; }
        finally {
          // Let explicit lease release report errors before abort listeners silently attempt revocation.
          closing.abort();
          if (active === connection) active = undefined;
        }
      });
    }
    const connection = {
      async bind(input: Parameters<RuntimeMcpBinding["bind"]>[0]): Promise<RuntimeMcpLease> {
        if (!plugin || bound || closing.signal.aborted || input.runtime !== "antigravity" || input.origin !== request.origin) throw wrongScope();
        bound = true;
        const opening = AbortSignal.any([input.signal, stagingSignal]);
        opening.throwIfAborted();
        try {
          tools = await baseMcp.bind({ ...input, signal: opening });
          if (pluginMcp && origin) {
            const reserved = new Set([...(pluginMcp.reservedNames ?? []), ...tools.endpoints.map(endpoint => endpoint.name)].map(name => name.toLowerCase()));
            const occupied = new Set(tools.endpoints.flatMap(endpoint => endpoint.transport === "http" ? [new URL(endpoint.url).href] : []));
            pluginTools = await plugin.bindMcp({
              signal: opening, reservedNames: reserved, internalTokens: baseTokens(tools.endpoints, origin), allowStdioRelay: true,
              authorizeAndBind: async (candidate, signal) => {
                const name = candidate.name.toLowerCase();
                const selectedNow = () => {
                  try {
                    const selection = options.readSelection();
                    return selection !== undefined && objectiveSessionPlugins(selection.global, selection.own, selection.globalExcluded, selection.ownExcluded).includes(candidate.pluginId);
                  } catch { return false; }
                };
                if (collides(name, reserved) || !selectedNow() || (candidate.declaration.config.type !== "http" && !candidate.stageStdio)) return null;
                const authority = await pluginMcp.authorizeAndBind({ scope, candidate, opening: signal,
                  acquireToolCallSignal: () => !cleanup && !credentialCleanup && turn && !turn.signal.signal.aborted && selectedNow() ? turn.signal.signal : undefined });
                if (!authority) return null;
                const endpoint = authority.endpoint;
                const release = async () => {
                  try { await authority.release(); }
                  catch { poisoned = true; throw unavailable(); }
                };
                if (endpoint.name !== candidate.name || endpoint.transport !== "http" || !loopbackEndpoint(endpoint, origin) || occupied.has(new URL(endpoint.url).href)) {
                  await release();
                  throw unavailable();
                }
                occupied.add(new URL(endpoint.url).href);
                reserved.add(name);
                return { endpoint, release, cancelPending: () => authority.cancelPending() };
              },
            });
          }
          opening.throwIfAborted();
          return {
            endpoints: [...tools.endpoints, ...pluginTools?.endpoints ?? []],
            cancelPending: () => finish(turn, "settle"), release: releaseCredentials,
          };
        } catch { await releaseCredentials(); throw unavailable(); }
      },
      begin(): Turn {
        if (!session || !tools || cleanup || credentialCleanup || turn) throw unavailable();
        const current = { signal: new AbortController(), base: baseMcp.beginTurn() };
        turn = current;
        const stop = (method: keyof Turn) => { void finish(current, method).catch(() => { void close().catch(() => undefined); }); };
        return { settle: () => stop("settle"), cancel: () => stop("cancel") };
      },
      async open(): Promise<RuntimeSession> {
        try {
          stagingSignal.throwIfAborted();
          const selected = options.readSelection();
          if (!selected) throw wrongScope();
          const ids = objectiveSessionPlugins(selected.global, selected.own, selected.globalExcluded, selected.ownExcluded);
          const ownNames = options.fleetSkillNames ?? [];
          const stagingParent = await fs.realpath(options.stagingParent);
          if (!(await fs.lstat(options.stagingParent)).isDirectory()) throw wrongScope();
          plugin = await prepareAntigravityPlugins({
            stagingParent, plugins: options.plugins.antigravityInputs(ids), signal: stagingSignal,
            reservedSkillNames: new Set(ownNames), allowReviewedHooks: options.allowReviewedHooks,
            ...(options.reservedPluginNames ? { reservedPluginNames: options.reservedPluginNames } : {}),
            convert: options.convert ?? staticPluginConversion,
          });
          if (options.homeSkillsDirectory) home = await stageAntigravityHomeSkills({
            skillsDirectory: options.homeSkillsDirectory,
            fleetSkillNames: [...ownNames, ...await namesOfStagedSkills(plugin.additionalRoot)], signal: stagingSignal,
          }, stagingParent);
          stagingSignal.throwIfAborted();
          const staged = [plugin.additionalRoot, home?.additionalDirectory].filter((root): root is string => Boolean(root));
          const additionalRoots = [...new Set([...request.additionalRoots ?? [], ...staged])];
          const revoke = staged.length ? options.admitRoots?.(stagingSignal, staged) : undefined;
          try { session = await runtime.open({ ...request, additionalRoots, mcp: { bind: connection.bind }, signal: stagingSignal }); }
          finally { revoke?.(); }
          if (!bound || !tools || credentialCleanup || session.id.runtime !== "antigravity") throw unavailable();
          stagingSignal.throwIfAborted();
          return wrapSession(session, close);
        } catch (error) {
          await close();
          if (error instanceof RuntimeError) throw error;
          if (request.signal?.aborted) throw new RuntimeError("cancelled");
          throw new RuntimeError("failed", "Objective Antigravity extensions could not be prepared.");
        }
      },
    };
    return connection;
  }
}

function wrapSession(session: RuntimeSession, close: () => Promise<void>): RuntimeSession {
  return {
    id: session.id, capabilities: session.capabilities,
    events: { async *[Symbol.asyncIterator]() {
      let ended = false;
      try {
        for await (const event of session.events) {
          if (event.kind !== "session-ended") { yield event; continue; }
          ended = true;
          const cleanupFailure = await close().then(() => undefined, () => unavailable());
          yield cleanupFailure && !event.failure ? { ...event, failure: { code: cleanupFailure.code, message: cleanupFailure.message } } : event;
          return;
        }
      } finally { if (!ended) await close(); }
    } },
    send: session.send.bind(session), interrupt: session.interrupt.bind(session),
    respondToPermission: session.respondToPermission.bind(session), close,
    ...(session.steer ? { steer: session.steer.bind(session) } : {}),
    ...(session.configure ? { configure: session.configure.bind(session) } : {}),
    ...(session.listModels ? { listModels: session.listModels.bind(session) } : {}),
    ...(session.listCommands ? { listCommands: session.listCommands.bind(session) } : {}),
    ...(session.getContextUsage ? { getContextUsage: session.getContextUsage.bind(session) } : {}),
    ...(session.stopTask ? { stopTask: session.stopTask.bind(session) } : {}),
    ...(session.requestCompaction ? { requestCompaction: session.requestCompaction.bind(session) } : {}),
  };
}
