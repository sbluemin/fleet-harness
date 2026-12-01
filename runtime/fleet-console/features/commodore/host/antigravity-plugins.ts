import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { assertInternalMcpTokensNotShared } from "@fleet-console/agent-runtime/mcp";
import type { PluginMcpServer } from "./plugins.js";

type InternalMcpSessionToken = Parameters<typeof assertInternalMcpTokensNotShared>[1][number];

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED = /^(?:fleet(?:[-_]|$)|mcp[-_]fleet(?:[-_]|$))/i;
const BUILTIN_SKILLS = ["goal", "compact", "schedule", "browser", "plan", "grill-me", "teamwork", "learn", "boost", "agy-customizations", "antigravity-guide", "run-workflow", "swarm"];
const ROOT_VAR = "${CLAUDE_PLUGIN_ROOT}";
const HOOK_SOURCE = ".claude-plugin/plugin.json";
const SUPPORTED_PLUGIN_HOOK_EVENTS = new Set(["SessionStart", "PreToolUse", "PostToolUse", "Stop"]);
const MAX_FILES = 2048;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILE = 4 * 1024 * 1024;

interface File { readonly bytes: Buffer; readonly mode: number }
export interface PluginSnapshot {
  readonly path: string;
  readonly digest: string;
  readonly files: ReadonlyMap<string, File>;
}

/** No converter input or stage ever points into the mutable cache. Copy only bounded regular-file data. */
export function snapshotPlugin(parent: string, dir: string): PluginSnapshot {
  if (!path.isAbsolute(parent) || !path.isAbsolute(dir)) throw new Error("Plugin paths must be absolute");
  const relative = path.relative(parent, dir);
  const base = fs.realpathSync(parent);
  const root = fs.realpathSync(dir);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || root !== path.join(base, relative)) {
    throw new Error("Plugin is outside its owned root");
  }
  const files = new Map<string, File>();
  const hash = createHash("sha256");
  let entries = 0;
  let total = 0;
  function read(current: string, prefix = ""): void {
    if (fs.realpathSync(current) !== current) throw new Error("Plugin contains a linked directory");
    for (const name of fs.readdirSync(current).sort()) {
      if (name === ".git" || name === ".in_use") continue;
      if (++entries > MAX_FILES) throw new Error("Plugin exceeds the file count limit");
      const absolute = path.join(current, name);
      const file = `${prefix}${name}`;
      const before = fs.lstatSync(absolute);
      if (before.isDirectory()) { read(absolute, `${file}/`); continue; }
      if (!before.isFile() || before.nlink !== 1 || before.size > MAX_FILE || total + before.size > MAX_BYTES) throw new Error("Unsupported plugin file");
      const fd = fs.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) throw new Error("Plugin changed during scan");
        const bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
          const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
          if (count === 0) throw new Error("Plugin changed during scan");
          offset += count;
        }
        const after = fs.fstatSync(fd);
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs || fs.realpathSync(absolute) !== absolute) throw new Error("Plugin changed during scan");
        const mode = stat.mode & 0o777;
        total += bytes.length;
        files.set(file, { bytes, mode });
        hash.update(JSON.stringify([file, mode, bytes.length])).update("\0").update(bytes);
      } finally { fs.closeSync(fd); }
    }
  }
  read(root);
  return { path: root, digest: hash.digest("hex"), files };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function json(snapshot: PluginSnapshot, file: string): Record<string, unknown> {
  const data = snapshot.files.get(file);
  const value: unknown = data && JSON.parse(data.bytes.toString("utf8"));
  if (!isObject(value)) throw new Error("Invalid plugin configuration");
  return value;
}
function declaration(file: string): string {
  const trimmed = file.replace(/^\.\//, "");
  if (!trimmed || !/^[a-z0-9_.\/-]+$/i.test(trimmed) || trimmed.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Invalid plugin path declaration");
  }
  return trimmed;
}

type Hook = { readonly type: "command"; readonly command: string; readonly timeout: number };
type HookTable = Readonly<Record<string, readonly { readonly matcher?: string; readonly hooks: readonly Hook[] }[]>>;
function parseHooks(table: unknown): HookTable {
  if (!isObject(table)) throw new Error("Invalid plugin hooks");
  const groups = Object.entries(table).sort(([a], [b]) => a.localeCompare(b)).map(([event, rows]) => {
    if (!SUPPORTED_PLUGIN_HOOK_EVENTS.has(event) || !Array.isArray(rows)) throw new Error("Unsupported plugin hook event");
    return [event, rows.map((group: unknown) => {
      if (!isObject(group) || Object.keys(group).some(key => key !== "matcher" && key !== "hooks") ||
          (group.matcher !== undefined && typeof group.matcher !== "string") || !Array.isArray(group.hooks) || !group.hooks.length) throw new Error("Unsupported plugin hook group");
      const matcher = typeof group.matcher === "string" ? group.matcher : undefined;
      // Vendor tool and lifecycle names differ. Only a reviewed all-event group has a known equivalent here.
      if (matcher !== undefined && matcher !== "*") throw new Error("Unverified plugin hook matcher");
      return { ...(matcher === undefined ? {} : { matcher }), hooks: group.hooks.map((hook: unknown): Hook => {
        if (!isObject(hook) || Object.keys(hook).some(key => key !== "type" && key !== "command" && key !== "timeout") ||
            hook.type !== "command" || typeof hook.command !== "string" || !hook.command.trim() || hook.command.includes("\0")) throw new Error("Unsupported plugin hook command");
        const timeout = hook.timeout === undefined ? 60 : hook.timeout;
        if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) throw new Error("Invalid plugin hook timeout");
        return { type: "command", command: hook.command, timeout };
      }) };
    })] as const;
  });
  return Object.fromEntries(groups);
}

export function pluginHooks(snapshot: PluginSnapshot): HookTable {
  const manifest = json(snapshot, HOOK_SOURCE);
  const tables: Record<string, Array<HookTable[string][number]>> = {};
  function append(value: Record<string, unknown>) {
    const raw = "hooks" in value ? value.hooks : value;
    for (const [event, groups] of Object.entries(parseHooks(raw))) (tables[event] ??= []).push(...groups);
  }
  if (manifest.hooks !== undefined) {
    for (const item of Array.isArray(manifest.hooks) ? manifest.hooks : [manifest.hooks]) {
      if (typeof item === "string") append(json(snapshot, declaration(item)));
      else if (isObject(item)) append(item);
      else throw new Error("Invalid plugin hook declaration");
    }
  }
  if (snapshot.files.has("hooks/hooks.json")) append(json(snapshot, "hooks/hooks.json"));
  return tables;
}

export type PluginExecutionTrust = "none" | "approved" | "review-required" | "uninspectable";
export type AntigravityPluginInput = { readonly id: string } & (
  | { readonly unavailable: true }
  | { readonly unavailable?: false; readonly name: string; readonly snapshot: PluginSnapshot; readonly trust: PluginExecutionTrust;
      /** Declarations only. No key-store values are read by staging. */
      readonly mcp: readonly PluginMcpServer[]; readonly executionApproval?: string }
);
type AvailablePlugin = Exclude<AntigravityPluginInput, { unavailable: true }>;
export interface PluginMcpCandidate {
  readonly pluginId: string;
  readonly name: string;
  readonly declaration: PluginMcpServer;
  readonly executionApproval?: string;
  /** Materializes only files from the exact approved installation for this physical connection. */
  readonly stageStdio?: () => Promise<{ readonly command: string; readonly args: readonly string[]; readonly cwd: string }>;
}
export type PluginMcpEndpoint = { readonly name: string } & (
  | { readonly transport: "http"; readonly url: string; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transport: "stdio"; readonly command: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> }
);
export interface PluginMcpLease {
  readonly endpoints: readonly PluginMcpEndpoint[];
  cancelPending(): Promise<void>;
  release(): Promise<void>;
}
export interface PluginMcpBindRequest {
  readonly signal: AbortSignal;
  readonly reservedNames: ReadonlySet<string>;
  readonly internalTokens: readonly InternalMcpSessionToken[];
  /** A trusted host relay may translate an approved upstream transport to its isolated HTTP endpoint. */
  readonly allowStdioRelay?: boolean;
  /** The caller MUST already be role/session scoped and confirm this exact declaration and any execution separately. */
  readonly authorizeAndBind: (candidate: PluginMcpCandidate, signal: AbortSignal) => Promise<{
    readonly endpoint: PluginMcpEndpoint;
    cancelPending(): void | Promise<void>;
    release(): void | Promise<void>;
  } | null>;
}
export type PluginStageStatus = { readonly id: string; readonly status: "staged" | "collision" | "conversion-failed" | "no-supported-content" | "unavailable"; readonly hooks: "none" | "staged" | "review-required" | "uninspectable" | "converter-mismatch" | "policy-unconfirmed" };
export interface AntigravityPluginStage {
  readonly additionalRoot?: string;
  readonly status: readonly PluginStageStatus[];
  /** No provider-shaped MCP files exist in additionalRoot. Bind fresh authority per physical connection. */
  bindMcp(options: PluginMcpBindRequest): Promise<PluginMcpLease>;
  release(): Promise<void>;
}
export interface AntigravityPluginStageOptions {
  /** A Fleet-owned mode-0700 parent; never a user/workspace plugin directory. */
  readonly stagingParent: string;
  readonly plugins: readonly AntigravityPluginInput[];
  readonly reservedPluginNames?: ReadonlySet<string>;
  readonly reservedSkillNames?: ReadonlySet<string>;
  /** Opt in for reviewed plugin hooks only; this never generates a Fleet/workspace hook. */
  readonly allowReviewedHooks?: boolean;
  readonly signal?: AbortSignal;
  /** Existing isolated conversion only. No inherited HOME/config/credentials, external fetch, login, or hook execution. */
  readonly convert: (request: {
    readonly source: string; readonly home: string; readonly outputParent: string; readonly signal: AbortSignal;
  }) => Promise<void>;
}

async function write(root: string, file: string, bytes: Buffer | string, mode = 0o600): Promise<void> {
  const target = path.join(root, declaration(file));
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fsp.writeFile(target, bytes, { mode, flag: "wx" });
}

function sourceEntries(plugin: AvailablePlugin, component: "skills" | "commands"): ReadonlyMap<string, File> {
  const manifest = json(plugin.snapshot, HOOK_SOURCE);
  const declared = manifest[component];
  const entries = Array.isArray(declared) ? declared : typeof declared === "string" ? [declared] : [];
  const roots = [component, ...entries.flatMap(item => typeof item === "string" ? [declaration(item)] : [])];
  const files = new Map<string, File>();
  for (const [file, data] of plugin.snapshot.files) {
    if (!roots.some(root => file === root || file.startsWith(`${root}/`))) continue;
    if (component === "skills" && path.posix.basename(file) === "SKILL.md" && NAME.test(path.posix.basename(path.posix.dirname(file)))) {
      files.set(`skills/${path.posix.basename(path.posix.dirname(file))}/SKILL.md`, data);
    }
    if (component === "commands" && file.endsWith(".md") && NAME.test(path.posix.basename(file, ".md"))) files.set(`commands/${path.posix.basename(file)}`, data);
  }
  return files;
}

function metadata(manifest: Record<string, unknown>, name: string) {
  return { name, ...(typeof manifest.description === "string" ? { description: manifest.description } : {}),
    ...(typeof manifest.version === "string" ? { version: manifest.version } : {}) };
}

function markdown(bytes: Buffer, converted = false): { body: string; description: string } | undefined {
  const text = bytes.toString("utf8").replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)^---[ \t]*\n([\s\S]*)/m.exec(text);
  if (converted && match?.index !== 0) return undefined;
  const body = (match?.index === 0 ? match[2]! : text).trimEnd();
  if (!body || /!\s*`/.test(body)) return undefined;
  const description = match?.index === 0 ? /^description:[ \t]*([^\n]*)/m.exec(match[1]!)?.[1]?.trim() ?? "" : "";
  return { body, description };
}

function verifiedHooks(source: HookTable, output: HookTable, locations: readonly string[]): boolean {
  if (Object.keys(source).length !== Object.keys(output).length) return false;
  return Object.entries(source).every(([event, groups]) => groups.length === output[event]?.length && groups.every((group, index) => {
    const converted = output[event]![index]!;
    return group.matcher === converted.matcher && group.hooks.length === converted.hooks.length && group.hooks.every((hook, i) => {
      const observed = converted.hooks[i]!;
      return observed.timeout <= hook.timeout && (observed.command === hook.command || locations.some(root => observed.command === hook.command.replaceAll(ROOT_VAR, root)));
    });
  }));
}

function hookScriptPaths(table: HookTable, snapshot: PluginSnapshot): readonly string[] {
  const files = new Set<string>();
  for (const group of Object.values(table).flat()) for (const hook of group.hooks) {
    const matches = [...hook.command.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([a-z0-9_.\/-]+)/gi)];
    if (hook.command.includes("$CLAUDE_PLUGIN_ROOT") || matches.length !== hook.command.split(ROOT_VAR).length - 1) throw new Error("Uninspectable plugin script reference");
    for (const match of matches) {
      const file = declaration(match[1]!);
      if (file.split("/").some(part => part.startsWith(".")) || !/\.(?:sh|bash|py|js|cjs|mjs|rb|pl)$/i.test(file) || !snapshot.files.has(file)) throw new Error("Uninspectable plugin script");
      files.add(file);
    }
  }
  return [...files];
}

async function stageOne(plugin: AvailablePlugin, options: AntigravityPluginStageOptions, scratch: string, target: string, skillNames: Set<string>, signal: AbortSignal): Promise<PluginStageStatus> {
  let hooks: PluginStageStatus["hooks"] = plugin.trust === "approved" ? "policy-unconfirmed" : plugin.trust;
  const dest = path.join(target, plugin.name);
  try {
    const source = path.join(scratch, "source", plugin.name);
    const home = path.join(scratch, "home");
    const outputParent = path.join(home, ".gemini", "config", "plugins");
    await fsp.mkdir(outputParent, { recursive: true, mode: 0o700 });
    const manifest = metadata(json(plugin.snapshot, HOOK_SOURCE), plugin.name);
    await write(source, HOOK_SOURCE, JSON.stringify(manifest));
    const documents = new Map<string, string>();
    for (const component of ["skills", "commands"] as const) for (const [file, data] of sourceEntries(plugin, component)) {
      const doc = markdown(data.bytes);
      if (!doc) continue;
      documents.set(doc.body, doc.description);
      await write(source, file, data.bytes);
    }
    let approved: HookTable | undefined;
    let scripts: readonly string[] = [];
    if (plugin.trust === "approved" && options.allowReviewedHooks === true) {
      try {
        const table = pluginHooks(plugin.snapshot);
        scripts = hookScriptPaths(table, plugin.snapshot);
        approved = table;
        await write(source, "hooks/hooks.json", JSON.stringify({ hooks: table }));
      } catch { hooks = "uninspectable"; }
    }
    signal.throwIfAborted();
    await options.convert({ source, home, outputParent, signal });
    signal.throwIfAborted();
    if (await fsp.realpath(outputParent) !== outputParent || (await fsp.readdir(outputParent)).join("\0") !== plugin.name) throw new Error("Unexpected converter output");
    const output = snapshotPlugin(outputParent, path.join(outputParent, plugin.name));
    if (json(output, "plugin.json").name !== plugin.name) throw new Error("Unexpected converted plugin identity");
    const stagedSkills: string[] = [];
    for (const [file, data] of output.files) {
      const name = /^skills\/([^/]+)\/SKILL\.md$/.exec(file)?.[1];
      if (!name || !NAME.test(name) || RESERVED.test(name) || skillNames.has(name.toLowerCase())) continue;
      const doc = markdown(data.bytes, true);
      const description = doc && documents.get(doc.body);
      if (doc && description !== undefined) {
        // Do not stage invented prompt bodies, executable frontmatter, or converter metadata beyond the safe name.
        await write(dest, file, `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${doc.body}\n`);
        stagedSkills.push(name.toLowerCase());
      }
    }
    if (approved) {
      try {
        const outputHooks = json(output, "hooks.json");
        if (Object.keys(outputHooks).length !== 1 || !Object.hasOwn(outputHooks, plugin.name)) throw new Error("Unexpected converted hooks owner");
        const parsed = parseHooks(outputHooks[plugin.name]);
        if (!verifiedHooks(approved, parsed, [output.path, source])) throw new Error("Converted hooks changed execution scope");
        const scriptsRoot = path.join(scratch, "approved-scripts");
        for (const file of scripts) {
          const data = plugin.snapshot.files.get(file)!;
          await write(scriptsRoot, file, data.bytes, data.mode & 0o100 ? 0o700 : 0o600);
        }
        const remap = (command: string) => command.includes(ROOT_VAR) ? `export CLAUDE_PLUGIN_ROOT='${scriptsRoot.replaceAll("'", "'\\''")}';\n${command}` : command;
        const scoped = Object.fromEntries(Object.entries(approved).map(([event, groups]) => {
          const mapped = groups.map((group, i) => ({ matcher: group.matcher ?? "*",
            hooks: group.hooks.map((hook, j) => ({ ...hook, timeout: parsed[event]![i]!.hooks[j]!.timeout, command: remap(hook.command) })),
          }));
          // Antigravity uses matcher groups for tool events and direct handlers for lifecycle events.
          return [event, event === "PreToolUse" || event === "PostToolUse" ? mapped : mapped.flatMap(group => group.hooks)];
        }));
        await write(dest, "hooks.json", JSON.stringify({ [plugin.name]: scoped }));
        hooks = "staged";
      } catch { hooks = "converter-mismatch"; }
    } else if (output.files.has("hooks.json") && hooks === "none") hooks = "converter-mismatch";
    if (!stagedSkills.length && hooks !== "staged") return { id: plugin.id, status: "no-supported-content", hooks };
    await write(dest, "plugin.json", JSON.stringify(manifest));
    for (const key of stagedSkills) skillNames.add(key);
    return { id: plugin.id, status: "staged", hooks };
  } catch {
    await fsp.rm(dest, { recursive: true, force: true });
    signal.throwIfAborted();
    return { id: plugin.id, status: "conversion-failed", hooks };
  } finally {
    // Keep only the reviewed scripts a staged hook may reference; never keep converter or source files around.
    const temporary = hooks === "staged" ? ["home", "source"] : ["home", "source", "approved-scripts"];
    await Promise.all(temporary.map(dir => fsp.rm(path.join(scratch, dir), { recursive: true, force: true })));
  }
}

export function pluginMcpLoopbackUrl(config: PluginMcpServer["config"]): URL | undefined {
  if (config.type !== "http" || config.headersHelper !== undefined || Object.keys(config.headers ?? {}).length > 0) return;
  try {
    const url = new URL(config.url);
    if (url.protocol === "http:" && url.hostname === "127.0.0.1" && !url.username && !url.password && !url.search && !url.hash && !config.url.includes("${")) return url;
  } catch { /* Unsupported address. */ }
}

export function pluginMcpExecutable(snapshot: PluginSnapshot, config: PluginMcpServer["config"]): string | undefined {
  if (config.type !== "stdio" || Object.keys(config.env ?? {}).length > 0) return;
  const prefix = `${snapshot.path}${path.sep}`;
  const values = [config.command, ...(config.args ?? [])];
  if (values.some(value => value.includes("${") || value.includes("\0")) || !config.command.startsWith(prefix)) return;
  const relative = config.command.slice(prefix.length).split(path.sep).join("/");
  const executable = snapshot.files.get(relative);
  if (executable && (executable.mode & 0o100)) return relative;
}

function reviewedStdio(plugin: AvailablePlugin, mcp: PluginMcpServer, root: string, signal: AbortSignal): PluginMcpCandidate["stageStdio"] {
  const config = mcp.config;
  if (!plugin.executionApproval || config.type !== "stdio") return undefined;
  const relative = pluginMcpExecutable(plugin.snapshot, config);
  if (!relative) return undefined;
  const sourcePrefix = `${plugin.snapshot.path}${path.sep}`;
  return async () => {
    signal.throwIfAborted();
    // A retired child could have modified its private copy. A new lease never executes that copy again.
    const cwd = await fsp.mkdtemp(`${root}-`);
    for (const [file, data] of plugin.snapshot.files) {
      signal.throwIfAborted();
      await write(cwd, file, data.bytes, data.mode & 0o100 ? 0o700 : 0o600);
    }
    return { cwd, command: path.join(cwd, relative), args: (config.args ?? []).map(value => value.replaceAll(sourcePrefix, `${cwd}${path.sep}`)) };
  };
}

function validateEndpoints(endpoints: readonly PluginMcpEndpoint[], tokens: readonly InternalMcpSessionToken[]): void {
  const http = endpoints.flatMap(endpoint => endpoint.transport === "http" ? [{ name: endpoint.name, type: "http" as const, url: endpoint.url,
    headers: Object.entries(endpoint.headers ?? {}).map(([name, value]) => ({ name, value })) }] : []);
  assertInternalMcpTokensNotShared(http, tokens);
  for (const endpoint of endpoints) {
    const values = endpoint.transport === "http" ? [endpoint.url, ...Object.values(endpoint.headers ?? {})]
      : [endpoint.command, ...(endpoint.args ?? []), ...Object.values(endpoint.env ?? {})];
    if (tokens.some(({ token }) => !token || values.some(value => value.includes(token)))) throw new Error("Internal MCP authority cannot be used by a plugin");
  }
}

export async function prepareAntigravityPlugins(options: AntigravityPluginStageOptions): Promise<AntigravityPluginStage> {
  if (!path.isAbsolute(options.stagingParent)) throw new Error("Invalid plugin staging parent");
  const stat = await fsp.lstat(options.stagingParent);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) throw new Error("Invalid plugin staging parent");
  const parent = await fsp.realpath(options.stagingParent);
  const lifecycle = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, lifecycle.signal]) : lifecycle.signal;
  signal.throwIfAborted();
  const root = await fsp.mkdtemp(path.join(parent, "agy-plugins-"));
  const additionalRoot = path.join(root, "workspace");
  const target = path.join(additionalRoot, ".agents", "plugins");
  const statuses: PluginStageStatus[] = [];
  const used = new Set([...options.reservedPluginNames ?? []].map(name => name.toLowerCase()));
  const skillNames = new Set([...BUILTIN_SKILLS, ...options.reservedSkillNames ?? []].map(name => name.toLowerCase()));
  const candidates: PluginMcpCandidate[] = [];
  let active: PluginMcpLease | undefined;
  let binding: Promise<PluginMcpLease> | undefined;
  let released: Promise<void> | undefined;
  const release = () => released ??= (async () => {
    lifecycle.abort();
    try {
      await binding?.catch(() => undefined);
      await active?.release();
    } finally { await fsp.rm(root, { recursive: true, force: true }); }
  })();
  try {
    for (const [index, plugin] of options.plugins.entries()) {
      signal.throwIfAborted();
      if (plugin.unavailable) { statuses.push({ id: plugin.id, status: "unavailable", hooks: "uninspectable" }); continue; }
      const key = plugin.name.toLowerCase();
      if (!NAME.test(plugin.name) || RESERVED.test(key) || used.has(key)) { statuses.push({ id: plugin.id, status: "collision", hooks: "none" }); continue; }
      used.add(key); // First selected installation owns the namespace even if its conversion fails.
      statuses.push(await stageOne(plugin, options, path.join(root, `convert-${index}`), target, skillNames, signal));
      for (const mcp of plugin.mcp) {
        if (!NAME.test(mcp.server) || RESERVED.test(mcp.server) || (mcp.config.type !== "stdio" && (mcp.config.type !== "http" || mcp.config.headersHelper !== undefined))) continue;
        const name = `plugin-${key}-${mcp.server.toLowerCase()}`;
        const stageStdio = reviewedStdio(plugin, mcp, path.join(root, `mcp-${candidates.length}`), signal);
        candidates.push({ pluginId: plugin.id, name, declaration: mcp, executionApproval: plugin.executionApproval, stageStdio });
      }
    }
    signal.throwIfAborted();
  } catch (error) { await release(); throw error; }
  return {
    ...(statuses.some(item => item.status === "staged") ? { additionalRoot } : {}), status: statuses, release,
    async bindMcp(request) {
      if (binding) throw new Error("Plugin MCP binding is already in progress");
      const opening = AbortSignal.any([signal, request.signal]);
      opening.throwIfAborted();
      const work = (async (): Promise<PluginMcpLease> => {
        await active?.release();
        opening.throwIfAborted();
        const reserved = new Set([...request.reservedNames, ...request.internalTokens.map(token => token.serverName)].map(name => name.toLowerCase()));
        const own: NonNullable<Awaited<ReturnType<PluginMcpBindRequest["authorizeAndBind"]>>>[] = [];
        let closed: Promise<void> | undefined;
        const settle = async (operation: "release" | "cancelPending") => {
          const results = await Promise.allSettled(own.map(lease => Promise.resolve().then(() => lease[operation]())));
          if (results.some(result => result.status === "rejected")) throw new Error("Plugin MCP lease cleanup failed");
        };
        const discard = () => closed ??= settle("release");
        try {
          for (const candidate of candidates) {
            if (reserved.has(candidate.name)) continue;
            reserved.add(candidate.name);
            const bound = await request.authorizeAndBind(candidate, opening);
            if (bound) {
              own.push(bound);
              const relayedStdio = request.allowStdioRelay && candidate.stageStdio && bound.endpoint.transport === "http";
              if (bound.endpoint.name !== candidate.name || (bound.endpoint.transport !== candidate.declaration.config.type && !relayedStdio)) throw new Error("Role binder widened a plugin declaration");
              validateEndpoints([bound.endpoint], request.internalTokens);
            }
            opening.throwIfAborted();
          }
          const lease = { endpoints: own.map(item => item.endpoint), cancelPending: () => closed ?? settle("cancelPending"), release: discard };
          active = lease;
          return lease;
        } catch (error) { await discard(); throw error; }
      })();
      binding = work;
      try { return await work; } finally { if (binding === work) binding = undefined; }
    },
  };
}
