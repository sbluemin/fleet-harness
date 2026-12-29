import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isolatedAgentEnv } from "@fleet-console/agent-runtime";
import { RuntimeError, type RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeExternalMcpServer, ClaudeLocalPlugin, ClaudeServedMcpServer } from "@fleet-console/agent-runtime/claude";
import { splitPluginId } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type {
  InjectedMcpEntry,
  InjectedSkillEntry,
  SessionInjectionDuplicateNotice,
  SessionInjectionManifest,
  SessionInjectionRuntime,
  SessionInjectionSkippedItem,
} from "@fleet-console/protocol/features/execution/shared/session-injection";

import { legacySkillNamespace, manifestOf, pluginInstallOf, pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";
import {
  isLoopbackHttpUrl,
  type SessionMcpRelayCandidate,
  type SessionMcpRelayLease,
  type SessionMcpRelayPort,
} from "./mcp-relay-port.js";

const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(?::-([^}]*))?\}/g;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SKIP_COPY_NAMES = new Set([".in_use", ".DS_Store"]);

export interface SessionPluginInjectionRequest {
  readonly runtime: SessionInjectionRuntime;
  readonly label: string;
  /** Allowed Console plugin directories for this session. */
  readonly plugins?: readonly ClaudeLocalPlugin[];
  /** Registered Theater roots, supplied only by Objective chat. */
  readonly theaterDirs?: readonly string[];
  /** Caller-supplied external MCP declarations (may include Commodore's `plugin:<p>:<s>` entries). */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeExternalMcpServer>>;
  /** Plugin `${VAR}` values (from `pluginEnv` / `workspace.env`). Never included in manifest. */
  readonly env?: Readonly<Record<string, string>>;
  /** Base process env fallback for `${VAR}` expansion (stripped with `isolatedAgentEnv`). */
  readonly baseEnv?: NodeJS.ProcessEnv;
  /** Reserved Fleet internal MCP server names that plugin/external MCPs must not shadow. */
  readonly reservedMcpNames?: ReadonlySet<string>;
  /** Optional session-scoped local MCP relay port. */
  readonly relay?: SessionMcpRelayPort;
  /** Duplicate Fleet plugin ids reported by `PluginHomes.prepareHome`. Excluded from injection. */
  readonly duplicates?: readonly SessionInjectionDuplicateNotice[];
  /** When true, `PluginHomes.prepareHome` failed; all Fleet plugins are excluded from injection. */
  readonly homePrepareFailed?: boolean;
  /** Session lifetime signal (aborted on close or open cancellation). */
  readonly signal?: AbortSignal;
  /** Optional temp root override for tests. */
  readonly tempRoot?: string;
}

export interface PreparedSessionPluginInjection {
  /** Skills-only staged local plugin dirs (`skipMcp: true`) for Claude sessions. */
  readonly claudePlugins: readonly ClaudeLocalPlugin[];
  /** Relayed loopback HTTP MCP endpoints for Claude (`servedMcpServers`). */
  readonly claudeServedMcpServers: readonly ClaudeServedMcpServer[];
  /** Pass-through & Claude-OAuth (e.g. Figma) external MCP servers for Claude. */
  readonly claudeExternalMcpServers: Readonly<Record<string, ClaudeExternalMcpServer>>;
  /** Relayed + expanded pass-through MCP endpoints for Codex & agy. */
  readonly stdioMcpEndpoints: readonly RuntimeMcpEndpoint[];
  /** Staged skill parent directory for Codex (`skills/extraRoots/set`). */
  readonly codexSkillRoots: readonly string[];
  readonly codexSkillFiles: ReadonlyMap<string, string>;
  /** Runtime name to original SKILL.md. Host only, never part of the public manifest. */
  readonly projectSkills: ReadonlyMap<string, string>;
  /** Staged workspace root containing `.agents/skills` for agy (`session/new.additionalDirectories`). */
  readonly agyAdditionalRoots: readonly string[];
  /** Secret-free manifest describing injected skills, MCP servers, skips, and duplicate notices. */
  readonly manifest: SessionInjectionManifest;
  /** Only staged SKILL.md files, addressed by this manifest's skill index. */
  readSkill(index: number, offset: number): Promise<{ text: string; nextOffset?: number } | null>;
  /** Idempotent cleanup: revokes relay lease and removes temporary staged skill directories. */
  dispose(): Promise<void>;
}

interface DiscoveredSkill {
  readonly name: string;
  readonly sourceDir: string;
  readonly pluginDir: string;
  readonly plugin: string;
  readonly pluginId?: string;
}

interface ParsedPlugin {
  readonly dir: string;
  readonly name: string;
  readonly pluginId?: string;
}

export function normalizeSessionMcpName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function inside(root: string, relative: unknown): string | null {
  if (typeof relative !== "string" || !relative.trim() || relative.includes("\0")) return null;
  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, relative);
  const rel = path.relative(resolvedRoot, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) ? candidate : null;
}

function staysInside(root: string, target: string): boolean {
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch {
    return false;
  }
  const rel = path.relative(realRoot, realTarget);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function realOrResolved(target: string): string {
  try { return fs.realpathSync(target); } catch { return path.resolve(target); }
}

function parsePluginServerKey(key: string): { readonly plugin: string; readonly server: string } | null {
  if (!key.startsWith("plugin:")) return null;
  const rest = key.slice("plugin:".length);
  const colon = rest.indexOf(":");
  if (colon <= 0 || colon >= rest.length - 1) return null;
  return { plugin: rest.slice(0, colon), server: rest.slice(colon + 1) };
}

function matchesDuplicateId(plugin: ParsedPlugin, duplicateIds: ReadonlySet<string>): string | undefined {
  if (!duplicateIds.size) return undefined;
  if (plugin.pluginId && duplicateIds.has(plugin.pluginId)) return plugin.pluginId;
  if (duplicateIds.has(plugin.name)) return plugin.name;
  for (const id of duplicateIds) {
    if (!id.includes("@")) continue;
    const { plugin: dupName, marketplace } = splitPluginId(id);
    if (dupName !== plugin.name) continue;
    if (!plugin.pluginId) return id;
    if (splitPluginId(plugin.pluginId).marketplace === marketplace) return id;
  }
  return undefined;
}

function declaredSkillDirs(dir: string, manifest: Record<string, unknown>): string[] {
  const raw = manifest.skills;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const candidates = [path.join(dir, "skills"), ...list.map((item) => inside(dir, item)).filter((item): item is string => item !== null)];
  return [...new Set(candidates)];
}

// Never parse a Theater as a plugin. Only direct, contained skill folders qualify.
async function discoverProjectSkills(directories: readonly string[], reserved: ReadonlySet<string>) {
  const selected = new Map<string, { name: string; file: string }>();
  for (const directory of directories) {
    const root = path.join(directory, ".claude", "skills");
    if (!path.isAbsolute(directory) || !staysInside(directory, root)) continue;
    const names = await fsp.readdir(root).catch(() => []);
    for (const name of names.sort()) {
      const key = name.toLowerCase();
      if (!SAFE_SEGMENT.test(name) || reserved.has(key)) continue;
      const source = await fsp.realpath(path.join(root, name)).catch(() => null);
      if (!source || !inside(directory, source)) continue;
      const file = path.join(source, "SKILL.md");
      if (!(await fsp.lstat(file).catch(() => null))?.isFile()) continue;
      // Later registrations can override a same-named local forwarding skill.
      selected.set(key, { name, file });
    }
  }
  return [...selected.values()];
}

function discoverPluginSkills(plugin: ParsedPlugin): DiscoveredSkill[] {
  const manifest = manifestOf(plugin.dir);
  const dirs = declaredSkillDirs(plugin.dir, manifest);
  const found: DiscoveredSkill[] = [];
  const seen = new Set<string>();
  const addSkill = (name: string, sourceDir: string) => {
    if (!SAFE_SEGMENT.test(name) || seen.has(name)) return;
    const skillFile = path.join(sourceDir, "SKILL.md");
    if (!staysInside(plugin.dir, sourceDir) || !staysInside(plugin.dir, skillFile)) return;
    let stat: fs.Stats;
    try { stat = fs.statSync(skillFile); } catch { return; }
    if (!stat.isFile()) return;
    seen.add(name);
    found.push({ name, sourceDir, pluginDir: plugin.dir, plugin: plugin.name, ...(plugin.pluginId ? { pluginId: plugin.pluginId } : {}) });
  };

  for (const candidateDir of dirs) {
    if (!staysInside(plugin.dir, candidateDir)) continue;
    let stat: fs.Stats;
    try { stat = fs.statSync(candidateDir); } catch { continue; }
    if (!stat.isDirectory()) continue;
    if (fs.existsSync(path.join(candidateDir, "SKILL.md"))) {
      addSkill(path.basename(candidateDir), candidateDir);
      continue;
    }
    let entries: string[];
    try { entries = fs.readdirSync(candidateDir).sort(); } catch { continue; }
    for (const entry of entries) {
      if (entry.startsWith(".") || SKIP_COPY_NAMES.has(entry)) continue;
      const full = path.join(candidateDir, entry);
      if (!staysInside(plugin.dir, full)) continue;
      let entryStat: fs.Stats;
      try { entryStat = fs.statSync(full); } catch { continue; }
      if (entryStat.isDirectory()) addSkill(entry, full);
    }
  }
  return found;
}

async function copyContainedTree(srcDir: string, destDir: string, pluginRoot: string, visited = new Set<string>()): Promise<void> {
  if (!staysInside(pluginRoot, srcDir)) return;
  const realSrc = await fsp.realpath(srcDir);
  if (visited.has(realSrc)) return;
  visited.add(realSrc);
  await fsp.mkdir(destDir, { recursive: true, mode: 0o700 });
  const entries = await fsp.readdir(realSrc, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_COPY_NAMES.has(entry.name)) continue;
    const srcPath = path.join(realSrc, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) {
      if (!staysInside(pluginRoot, srcPath)) continue;
      let targetStat: fs.Stats;
      try { targetStat = await fsp.stat(srcPath); } catch { continue; }
      if (targetStat.isDirectory()) {
        await copyContainedTree(srcPath, destPath, pluginRoot, new Set(visited));
      } else if (targetStat.isFile()) {
        await fsp.copyFile(srcPath, destPath);
        await fsp.chmod(destPath, (targetStat.mode & 0o111) ? 0o700 : 0o600);
      }
      continue;
    }
    if (entry.isDirectory()) {
      await copyContainedTree(srcPath, destPath, pluginRoot, new Set(visited));
    } else if (entry.isFile()) {
      const stat = await fsp.stat(srcPath);
      await fsp.copyFile(srcPath, destPath);
      await fsp.chmod(destPath, (stat.mode & 0o111) ? 0o700 : 0o600);
    }
  }
}

function expandExternalEndpoint(
  name: string,
  config: ClaudeExternalMcpServer,
  keys: Readonly<Record<string, string>>,
  base: NodeJS.ProcessEnv,
): { readonly endpoint: RuntimeMcpEndpoint } | { readonly reason: string } {
  const fill = (value: string) => value.replace(PLACEHOLDER, (match, key: string, fallback: string | undefined) => keys[key] ?? base[key] ?? fallback ?? match);
  const mapRecord = (record: Readonly<Record<string, string>> | undefined) =>
    record ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fill(value)])) : undefined;
  if (config.type === "stdio") {
    const childEnv = mapRecord(config.env);
    return {
      endpoint: {
        name,
        transport: "stdio",
        command: fill(config.command),
        ...(config.args?.length ? { args: config.args.map(fill) } : {}),
        ...(childEnv ? { env: childEnv } : {}),
      },
    };
  }
  if (config.type !== "http") return { reason: `unsupported_transport_${config.type}` };
  if (config.headersHelper) return { reason: "unsupported_headers_helper" };
  const headers = mapRecord(config.headers);
  return {
    endpoint: {
      name,
      transport: "http",
      url: fill(config.url),
      ...(headers ? { headers } : {}),
    },
  };
}

/**
 * Prepares per-session skills-only and MCP-only injection from the Console `plugins/` directory for Claude, Codex, or agy.
 *
 * - Extracts ONLY verified `SKILL.md` skills (never hooks, commands, or agents) into a `0o700` temp directory.
 * - Routes plugin MCP candidates through the optional session-scoped `relay` port, preventing caller `plugin:`
 *   `externalMcpServers` from overwriting or duplicating relayed endpoints.
 * - Preserves Claude native OAuth pass-through servers (e.g. Figma) on Claude while skipping them on Codex/agy.
 * - Produces a secret-free `SessionInjectionManifest` for context breakdown provenance.
 */
export async function prepareSessionPluginInjection(
  request: SessionPluginInjectionRequest,
): Promise<PreparedSessionPluginInjection> {
  const cleanups: (() => Promise<void>)[] = [];
  let disposing: Promise<void> | null = null;
  const dispose = () => disposing ??= Promise.allSettled(cleanups.splice(0).reverse().map((fn) => fn())).then(() => undefined);

  const skipped: SessionInjectionSkippedItem[] = [];
  const duplicates = (request.duplicates ?? [])
    .filter((item): item is { readonly fleetPluginId: string } => typeof item?.fleetPluginId === "string" && item.fleetPluginId.length > 0)
    .map(({ fleetPluginId }) => ({ fleetPluginId }));
  const duplicateIds = new Set(duplicates.map((item) => item.fleetPluginId));
  const excludedPluginNames = new Set<string>();
  const includedPluginNames: string[] = [];
  const seenPluginNames = new Set<string>();
  const recordPluginName = (name: string) => {
    if (!name || seenPluginNames.has(name.toLowerCase())) return;
    seenPluginNames.add(name.toLowerCase());
    includedPluginNames.push(name);
  };

  try {
    // 1. Parse and filter allowed Console plugin directories.
    const parsedPlugins: ParsedPlugin[] = [];
    const seenDirs = new Set<string>();
    for (const pluginRef of request.plugins ?? []) {
      const resolved = realOrResolved(pluginRef.path);
      if (seenDirs.has(resolved)) continue;
      seenDirs.add(resolved);
      const fallbackName = path.basename(resolved) || "plugin";
      let stat: fs.Stats | null = null;
      try { stat = fs.statSync(resolved); } catch { stat = null; }
      if (!stat?.isDirectory()) {
        skipped.push({ kind: "plugin", name: fallbackName, reason: "source_missing" });
        continue;
      }
      const install = pluginInstallOf(resolved);
      const pluginId = install?.id;
      const name = pluginNameOf(resolved, install?.plugin ?? fallbackName);
      const parsed: ParsedPlugin = { dir: resolved, name, ...(pluginId ? { pluginId } : {}) };
      if (request.homePrepareFailed) {
        excludedPluginNames.add(name.toLowerCase());
        skipped.push({ plugin: name, kind: "plugin", name: pluginId ?? name, reason: "home_prepare_failed" });
        continue;
      }
      const dupMatch = matchesDuplicateId(parsed, duplicateIds);
      if (dupMatch) {
        excludedPluginNames.add(name.toLowerCase());
        skipped.push({ plugin: name, kind: "plugin", name: dupMatch, reason: "home_duplicate" });
        continue;
      }
      parsedPlugins.push(parsed);
    }

    // 2. Collect skills (skills-only; hooks, commands, and agents are never staged).
    const allSkills: DiscoveredSkill[] = [];
    const takenGlobalSkills = new Set<string>();
    for (const plugin of parsedPlugins) {
      for (const skill of discoverPluginSkills(plugin)) {
        if (request.runtime !== "claude") {
          const key = skill.name.toLowerCase();
          if (takenGlobalSkills.has(key)) {
            skipped.push({ plugin: skill.plugin, kind: "skill", name: skill.name, reason: "name_collision" });
            continue;
          }
          takenGlobalSkills.add(key);
        }
        allSkills.push(skill);
      }
    }

    // 3. Collect plugin MCP candidates + non-plugin external MCP declarations.
    const candidates: SessionMcpRelayCandidate[] = [];
    const candidatePrefixes = new Set<string>();
    const nonPluginExternal: Record<string, ClaudeExternalMcpServer> = {};

    const addCandidate = (candidate: SessionMcpRelayCandidate) => {
      const prefix = normalizeSessionMcpName(candidate.canonicalName);
      if (candidatePrefixes.has(prefix)) return;
      candidatePrefixes.add(prefix);
      candidates.push(candidate);
    };

    for (const plugin of parsedPlugins) {
      for (const server of pluginMcpServers(plugin.dir, plugin.name)) {
        addCandidate({
          plugin: plugin.name,
          ...(plugin.pluginId ? { pluginId: plugin.pluginId } : {}),
          server: server.server,
          canonicalName: server.name,
          config: server.config,
        });
      }
    }

    for (const [name, config] of Object.entries(request.externalMcpServers ?? {})) {
      const parsedKey = parsePluginServerKey(name);
      if (!parsedKey) {
        nonPluginExternal[name] = config;
        continue;
      }
      if (request.homePrepareFailed) {
        if (!excludedPluginNames.has(parsedKey.plugin.toLowerCase())) {
          excludedPluginNames.add(parsedKey.plugin.toLowerCase());
          skipped.push({ plugin: parsedKey.plugin, kind: "plugin", name: parsedKey.plugin, reason: "home_prepare_failed" });
        }
        continue;
      }
      if (excludedPluginNames.has(parsedKey.plugin.toLowerCase()) || matchesDuplicateId({ dir: "", name: parsedKey.plugin }, duplicateIds)) {
        continue;
      }
      addCandidate({
        plugin: parsedKey.plugin,
        server: parsedKey.server,
        canonicalName: name,
        config,
      });
    }

    // 4. Open session-scoped relay lease for plugin MCP candidates.
    let lease: SessionMcpRelayLease | undefined;
    if (request.relay && candidates.length > 0) {
      if (request.signal?.aborted) throw new RuntimeError("cancelled", "Session open was cancelled.");
      lease = await request.relay.open({
        sessionId: randomUUID(),
        label: request.label,
        runtime: request.runtime,
        servers: candidates,
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const activeLease = lease;
      cleanups.push(async () => { await activeLease.release(); });
      if (request.signal?.aborted) throw new RuntimeError("cancelled", "Session open was cancelled.");
      for (const endpoint of lease.endpoints) {
        if (!isLoopbackHttpUrl(endpoint.url)) {
          throw new RuntimeError("invalid-request", "Relay MCP endpoint must use a loopback HTTP URL.");
        }
      }
    }

    // 5. Route MCP servers to Claude or Codex/agy without overwriting relayed servers.
    const takenPrefixes = new Set<string>([...(request.reservedMcpNames ?? [])].map(normalizeSessionMcpName));
    const claudeServedMcpServers: ClaudeServedMcpServer[] = [];
    const claudeExternalMcpServers: Record<string, ClaudeExternalMcpServer> = {};
    const stdioMcpEndpoints: RuntimeMcpEndpoint[] = [];
    const manifestMcp: InjectedMcpEntry[] = [];

    const handledCanonical = new Set<string>(lease?.handledCanonicalNames ?? []);
    const claudeOauthCanonical = new Set<string>(lease?.claudeOauthCanonicalNames ?? []);
    const envKeys = request.env ?? {};
    const isolatedBase = isolatedAgentEnv(request.baseEnv ?? process.env);

    for (const endpoint of lease?.endpoints ?? []) {
      handledCanonical.add(endpoint.canonicalName);
      const sessionName = request.runtime === "claude" ? endpoint.canonicalName : normalizeSessionMcpName(endpoint.canonicalName);
      const prefix = normalizeSessionMcpName(sessionName);
      if (takenPrefixes.has(prefix)) {
        skipped.push({ plugin: endpoint.plugin, kind: "mcp", name: endpoint.server, reason: "name_collision" });
        continue;
      }
      takenPrefixes.add(prefix);
      recordPluginName(endpoint.plugin);
      if (request.runtime === "claude") {
        const headers = endpoint.headers ? Object.entries(endpoint.headers).map(([name, value]) => ({ name, value })) : undefined;
        claudeServedMcpServers.push({
          name: sessionName,
          url: endpoint.url,
          ...(headers?.length ? { headers } : {}),
          ...(endpoint.toolTimeoutSeconds !== undefined ? { toolTimeoutSeconds: endpoint.toolTimeoutSeconds } : {}),
          ...(endpoint.alwaysLoad !== undefined ? { alwaysLoad: endpoint.alwaysLoad } : {}),
        });
      } else {
        stdioMcpEndpoints.push({
          name: sessionName,
          transport: "http",
          url: endpoint.url,
          ...(endpoint.headers ? { headers: { ...endpoint.headers } } : {}),
        });
      }
      manifestMcp.push({
        plugin: endpoint.plugin,
        ...(endpoint.pluginId ? { pluginId: endpoint.pluginId } : {}),
        server: endpoint.server,
        canonicalName: endpoint.canonicalName,
        sessionName,
        delivery: "relay",
      });
    }

    for (const notice of lease?.skipped ?? []) {
      const candidate = candidates.find((item) => item.canonicalName === notice.canonicalName);
      skipped.push({
        ...(candidate ? { plugin: candidate.plugin } : {}),
        kind: "mcp",
        name: candidate?.server ?? notice.canonicalName,
        reason: notice.reason,
      });
    }

    for (const candidate of candidates) {
      if (handledCanonical.has(candidate.canonicalName)) continue;
      const isClaudeOauth = claudeOauthCanonical.has(candidate.canonicalName);
      if (isClaudeOauth && request.runtime !== "claude") {
        skipped.push({ plugin: candidate.plugin, kind: "mcp", name: candidate.server, reason: "claude_oauth_only" });
        continue;
      }
      const sessionName = request.runtime === "claude" ? candidate.canonicalName : normalizeSessionMcpName(candidate.canonicalName);
      const prefix = normalizeSessionMcpName(sessionName);
      if (takenPrefixes.has(prefix)) {
        skipped.push({ plugin: candidate.plugin, kind: "mcp", name: candidate.server, reason: "name_collision" });
        continue;
      }
      if (request.runtime === "claude") {
        takenPrefixes.add(prefix);
        claudeExternalMcpServers[sessionName] = candidate.config;
        manifestMcp.push({
          plugin: candidate.plugin,
          ...(candidate.pluginId ? { pluginId: candidate.pluginId } : {}),
          server: candidate.server,
          canonicalName: candidate.canonicalName,
          sessionName,
          delivery: isClaudeOauth ? "claude-oauth" : "passthrough",
        });
      } else {
        const expanded = expandExternalEndpoint(sessionName, candidate.config, envKeys, isolatedBase);
        if ("reason" in expanded) {
          console.warn(`[session-injection] ${request.runtime} MCP server "${candidate.canonicalName}" skipped: ${expanded.reason}`);
          skipped.push({ plugin: candidate.plugin, kind: "mcp", name: candidate.server, reason: expanded.reason });
          continue;
        }
        takenPrefixes.add(prefix);
        stdioMcpEndpoints.push(expanded.endpoint);
        manifestMcp.push({
          plugin: candidate.plugin,
          ...(candidate.pluginId ? { pluginId: candidate.pluginId } : {}),
          server: candidate.server,
          canonicalName: candidate.canonicalName,
          sessionName,
          delivery: "passthrough",
        });
      }
    }

    for (const [name, config] of Object.entries(nonPluginExternal)) {
      const sessionName = request.runtime === "codex" ? normalizeSessionMcpName(name) : name;
      const prefix = normalizeSessionMcpName(sessionName);
      if (takenPrefixes.has(prefix)) {
        skipped.push({ kind: "mcp", name, reason: "name_collision" });
        continue;
      }
      if (request.runtime === "claude") {
        takenPrefixes.add(prefix);
        claudeExternalMcpServers[sessionName] = config;
      } else {
        const expanded = expandExternalEndpoint(sessionName, config, envKeys, isolatedBase);
        if ("reason" in expanded) {
          console.warn(`[session-injection] ${request.runtime} MCP server "${name}" skipped: ${expanded.reason}`);
          skipped.push({ kind: "mcp", name, reason: expanded.reason });
          continue;
        }
        takenPrefixes.add(prefix);
        stdioMcpEndpoints.push(expanded.endpoint);
      }
    }

    // 6. Stage ONLY verified skills into a per-session 0o700 temp directory.
    const claudePlugins: ClaudeLocalPlugin[] = [];
    const codexSkillRoots: string[] = [];
    const codexSkillFiles = new Map<string, string>();
    const agyAdditionalRoots: string[] = [];

    const stagedFiles = new Map<DiscoveredSkill, string>();
    const stageSkill = async (skill: DiscoveredSkill, skillsRoot: string) => {
      const destination = path.join(skillsRoot, skill.name);
      await copyContainedTree(skill.sourceDir, destination, skill.pluginDir);
      stagedFiles.set(skill, path.join(destination, "SKILL.md"));
    };
    const projectSkills = new Map<string, string>();
    const projects = request.runtime === "antigravity" ? [] : await discoverProjectSkills(
      request.theaterDirs ?? [], new Set(allSkills.map(({ name }) => name.toLowerCase())),
    );
    // Keep supporting files and parent-relative links at the original location.
    // The session owns the links, never the project or its settings.
    const linkProjects = async (root: string, prefix = "") => {
      for (const { name, file } of projects) {
        await fsp.symlink(path.dirname(file), path.join(root, name), process.platform === "win32" ? "junction" : "dir");
        projectSkills.set(prefix + name, file);
      }
    };
    if (allSkills.length || projects.length) {
      const tempDir = await fsp.mkdtemp(path.join(request.tempRoot ?? os.tmpdir(), `fleet-${request.runtime}-skills-`));
      cleanups.push(() => fsp.rm(tempDir, { recursive: true, force: true }));
      await fsp.chmod(tempDir, 0o700);
      const realTemp = await fsp.realpath(tempDir);

      if (request.runtime === "claude") {
        if (projects.length) {
          const used = new Set(parsedPlugins.map(({ name }) => name.toLowerCase()));
          let namespace = "project";
          for (let i = 2; used.has(namespace); i++) namespace = `project-${i}`;
          const root = path.join(realTemp, namespace);
          await fsp.mkdir(path.join(root, ".claude-plugin"), { recursive: true });
          await fsp.writeFile(path.join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: namespace }));
          await fsp.mkdir(path.join(root, "skills"));
          await linkProjects(path.join(root, "skills"), `${namespace}:`);
          claudePlugins.push({ path: root, skipMcp: true });
        }
        const byPlugin = new Map<string, { readonly plugin: ParsedPlugin; readonly skills: DiscoveredSkill[] }>();
        for (const skill of allSkills) {
          const owner = parsedPlugins.find((p) => p.dir === skill.pluginDir);
          if (!owner) continue;
          const bucket = byPlugin.get(owner.dir) ?? { plugin: owner, skills: [] };
          bucket.skills.push(skill);
          byPlugin.set(owner.dir, bucket);
        }
        let index = 0;
        for (const { plugin, skills } of byPlugin.values()) {
          const safeName = normalizeSessionMcpName(plugin.name).slice(0, 64) || "plugin";
          const stagedRoot = path.join(realTemp, `${index}-${safeName}`);
          index += 1;
          const metaDir = path.join(stagedRoot, ".claude-plugin");
          const skillsDir = path.join(stagedRoot, "skills");
          await fsp.mkdir(metaDir, { recursive: true, mode: 0o700 });
          await fsp.mkdir(skillsDir, { recursive: true, mode: 0o700 });
          await fsp.writeFile(
            path.join(metaDir, "plugin.json"),
            `${JSON.stringify({ name: plugin.name, skills: "./skills" }, null, 2)}\n`,
            { mode: 0o600 },
          );
          for (const skill of skills) {
            await stageSkill(skill, skillsDir);
          }
          const legacy = legacySkillNamespace(plugin.dir);
          claudePlugins.push({
            path: stagedRoot, skipMcp: true,
            ...(legacy ? { skillNamespaces: { current: plugin.name, legacy } } : {}),
          });
        }
      } else if (request.runtime === "codex") {
        const skillsRoot = path.join(realTemp, "skills");
        await fsp.mkdir(skillsRoot, { recursive: true, mode: 0o700 });
        for (const skill of allSkills) await stageSkill(skill, skillsRoot);
        await linkProjects(skillsRoot);
        for (const [skill, file] of stagedFiles) codexSkillFiles.set(skill.name, file);
        for (const [name, file] of projectSkills) codexSkillFiles.set(name, file);
        codexSkillRoots.push(skillsRoot);
      } else {
        const workspaceRoot = path.join(realTemp, "workspace");
        const skillsRoot = path.join(workspaceRoot, ".agents", "skills");
        await fsp.mkdir(skillsRoot, { recursive: true, mode: 0o700 });
        for (const skill of allSkills) await stageSkill(skill, skillsRoot);
        agyAdditionalRoots.push(workspaceRoot);
      }
    }

    const manifestSkills: InjectedSkillEntry[] = allSkills.map(({ name, plugin, pluginId }) => {
      recordPluginName(plugin);
      return {
        name,
        plugin,
        ...(pluginId ? { pluginId } : {}),
      };
    });
    for (const entry of manifestMcp) recordPluginName(entry.plugin);

    const manifest: SessionInjectionManifest = {
      runtime: request.runtime,
      plugins: includedPluginNames,
      skills: manifestSkills,
      mcpServers: manifestMcp,
      ...(skipped.length ? { skipped } : {}),
      ...(duplicates.length ? { duplicates } : {}),
    };

    return {
      claudePlugins,
      claudeServedMcpServers,
      claudeExternalMcpServers,
      stdioMcpEndpoints,
      codexSkillRoots,
      codexSkillFiles,
      projectSkills,
      agyAdditionalRoots,
      manifest,
      async readSkill(index, offset) {
        const skill = allSkills[index];
        const file = skill && stagedFiles.get(skill);
        if (!file || disposing || !Number.isSafeInteger(offset) || offset < 0) return null;
        try {
          // The staging root is real, and copies contain no symlinks. Reject replacements.
          if (await fsp.realpath(file) !== file) return null;
          const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          try {
            const stat = await handle.stat();
            if (!stat.isFile() || offset > stat.size) return null;
            const buffer = Buffer.alloc(32 * 1024);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
            const more = offset + bytesRead < stat.size;
            const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
              .decode(buffer.subarray(0, bytesRead), { stream: more });
            return more ? { text, nextOffset: offset + Buffer.byteLength(text) } : { text };
          } finally {
            await handle.close();
          }
        } catch { return null; }
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
