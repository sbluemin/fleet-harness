import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeMessage, ClaudeSdk, ClaudeSdkOptions } from "@fleet-console/agent-runtime/claude";
import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";
import type { SessionInjectionManifest } from "@fleet-console/protocol/features/execution/shared/session-injection";
import { afterEach, describe, expect, it, vi } from "vitest";

import { contextBreakdownOf } from "../../features/execution/host/agent/context-breakdown.js";
import {
  openAgentRuntime,
  openChatRuntime,
  type AgentRuntimeRequest,
  type SessionMcpRelayOpenRequest,
  type SessionMcpRelayPort,
} from "../../features/execution/host/agent/runtime-port.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function createSamplePlugin(
  root: string,
  name: string,
  options: {
    readonly skill?: string;
    readonly mcpServers?: Record<string, unknown>;
    readonly extraComponents?: boolean;
    readonly marketplaceOnly?: boolean;
  } = {},
): string {
  const dir = path.join(root, "commodore-plugins", "claude", "plugins", "cache", "official", name, "1.0.0");
  if (!options.marketplaceOnly) writeFile(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version: "1.0.0" }));
  if (options.skill) {
    writeFile(path.join(dir, "skills", options.skill, "SKILL.md"), `---\nname: ${options.skill}\ndescription: Demo\n---\nUse ${options.skill}.\n`);
  }
  if (options.mcpServers) {
    writeFile(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: options.mcpServers }));
  }
  if (options.extraComponents) {
    writeFile(path.join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo hook" }] }] } }));
    writeFile(path.join(dir, "commands", "cmd.md"), "# Command\n");
    writeFile(path.join(dir, "agents", "helper.md"), "# Agent\n");
  }
  return dir;
}

const ACP_MOCK_SCRIPT = `
  const input = require("node:readline").createInterface({ input: process.stdin });
  const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
  input.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
    } else if (method === "session/new") {
      require("node:fs").writeFileSync(process.argv[1], JSON.stringify(params));
      send({ id, result: { sessionId: "agy-native-1", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] } });
    } else if (method === "session/set_config_option") {
      send({ id, result: { configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: params.value ?? "medium" }] } });
    } else if (method === "session/close") {
      send({ id, result: {} });
    }
  });
`;

const CODEX_MOCK_SCRIPT = `
  const input = require("node:readline").createInterface({ input: process.stdin });
  const fs = require("node:fs");
  const log = [];
  const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
  input.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    log.push({ method, params });
    fs.writeFileSync(process.argv[1], JSON.stringify(log));
    if (method === "initialize") send({ id, result: { codexHome: process.env.CODEX_HOME } });
    else if (method === "model/list") send({ id, result: { data: [{ id: "gpt-6.2-sol", model: "gpt-6.2-sol", defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({ reasoningEffort })) }] } });
    else if (method === "thread/start") {
      send({ id, result: { thread: { id: "thread-1", ephemeral: true }, model: params.model, reasoningEffort: params.config.model_reasoning_effort,
        serviceTier: params.serviceTier, approvalPolicy: params.approvalPolicy, approvalsReviewer: "user",
        sandbox: { type: params.sandbox.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()) } } });
    } else send({ id, result: {} });
  });
`;

describe("Per-session skills-only and MCP-only injection across Claude, Codex, and agy", () => {
  it("stages skills-only plugins for Claude, routes OAuth via relay without Commodore override, preserves Figma, and cleans up on close", async () => {
    const root = await makeTempDir("fleet-claude-inject-");
    const claudeHome = path.join(root, "agent-runtime", "claude", "accounts", "acct-1");
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(root, ".claude"));
    const settingsFile = path.join(root, ".claude", "settings.json");
    const userSettings = '{"enabledPlugins":{"user-home@m":true},"attribution":{"commit":"","pr":"Mine","other":"x"}}';
    writeFile(settingsFile, userSettings);

    const linearPlugin = createSamplePlugin(root, "linear", {
      skill: "triage",
      marketplaceOnly: true,
      extraComponents: true,
      mcpServers: {
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        offline: { type: "http", url: "https://offline.linear.app/mcp" },
        keyed: { type: "http", url: "https://keyed.linear.app/mcp", headers: { Authorization: "Bearer ${LINEAR_KEY}" } },
      },
    });
    const figmaPlugin = createSamplePlugin(root, "figma", {
      mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } },
    });

    const releaseSpy = vi.fn(async () => undefined);
    const relayRequests: SessionMcpRelayOpenRequest[] = [];
    const relay: SessionMcpRelayPort = {
      open: async (req) => {
        relayRequests.push(req);
        return {
          endpoints: [{
            plugin: "linear",
            pluginId: "linear@official",
            server: "linear",
            canonicalName: "plugin:linear:linear",
            url: "http://127.0.0.1:45123/mcp/linear",
            headers: { Authorization: "Bearer session-ephemeral-token-claude" },
          }],
          handledCanonicalNames: ["plugin:linear:linear", "plugin:linear:offline"],
          claudeOauthCanonicalNames: ["plugin:figma:figma"],
          skipped: [{ canonicalName: "plugin:linear:offline", reason: "not_connected" }],
          release: releaseSpy,
        };
      },
    };

    let captured: { options: ClaudeSdkOptions; request: Record<string, unknown> } | undefined;
    let manifest: SessionInjectionManifest | undefined;
    let readSkill!: Parameters<NonNullable<AgentRuntimeRequest["onInjectionManifest"]>>[1];
    const session = await openAgentRuntime({
      createSdk: async (options) => ({
        dispose: vi.fn(async () => undefined),
        openSession: vi.fn(async (request: Record<string, unknown>) => {
          captured = { options, request };
          let resolveTurn: (() => void) | undefined;
          const sent = new Promise<void>((resolve) => { resolveTurn = resolve; });
          return {
            send: () => { resolveTurn?.(); },
            close: () => { resolveTurn?.(); },
            interrupt: async () => undefined,
            async *[Symbol.asyncIterator]() {
              await sent;
              yield { type: "result", is_error: false, result: "ok" } as ClaudeMessage;
            },
          };
        }),
      } as unknown as ClaudeSdk),
      runtimes: {
        homes: { resolve: async () => ({ home: claudeHome }), revision: () => 0 },
        mcpRelay: () => relay,
      },
      resolveExecutablePath: async () => "/fake/claude",
    }, {
      model: "sonnet",
      cwd: root,
      resident: true,
      settlement: "result",
      instructions: { mode: "append", text: "Commodore instructions" },
      builtins: ["Read", "Skill"],
      inputs: {
        plugins: [{ path: linearPlugin, skipMcp: true }, { path: figmaPlugin, skipMcp: true }],
        // Commodore pre-populates plugin: externalMcpServers — relayed/handled entries must NEVER overwrite relay endpoints.
        externalMcpServers: {
          "plugin:linear:linear": { type: "http", url: "https://mcp.linear.app/mcp" },
          "plugin:linear:offline": { type: "http", url: "https://offline.linear.app/mcp" },
          "plugin:linear:keyed": { type: "http", url: "https://keyed.linear.app/mcp", headers: { Authorization: "Bearer ${LINEAR_KEY}" } },
          "plugin:figma:figma": { type: "http", url: "https://mcp.figma.com/mcp" },
        },
        env: { LINEAR_KEY: "secret-key-value" },
      },
      onInjectionManifest: (next, read) => { manifest = next; readSkill = read; },
    });
    const events = session.events[Symbol.asyncIterator]();
    await session.send({ id: "turn-1", content: "ping" });
    for (;;) {
      const next = await events.next();
      if (next.done || next.value.kind === "turn-ended") break;
    }

    // Only the person's signature choice crosses from their own Claude settings.
    expect(captured?.options.attributionSettings).toEqual({ attribution: { commit: "", pr: "Mine" } });
    expect(JSON.stringify(captured)).not.toContain("user-home@m");
    const stagedPlugins = captured?.request.plugins as { path: string; skipMcp?: boolean }[];
    expect(stagedPlugins).toHaveLength(1); // figma has no skills -> no staged plugin dir
    expect(stagedPlugins[0]?.skipMcp).toBe(true);
    const stagedDir = stagedPlugins[0]!.path;
    // The SDK reads this namespace even for installs that only ship marketplace.json.
    expect(JSON.parse(fs.readFileSync(path.join(stagedDir, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("linear");
    expect(fs.existsSync(path.join(stagedDir, "skills", "triage", "SKILL.md"))).toBe(true);
    writeFile(path.join(linearPlugin, "skills", "triage", "SKILL.md"), "A newer install");
    expect((await readSkill(0, 0))?.text).toContain("Use triage.");
    expect(await readSkill(1, 0)).toBeNull();
    expect(fs.existsSync(path.join(stagedDir, "hooks"))).toBe(false);
    expect(fs.existsSync(path.join(stagedDir, "commands"))).toBe(false);
    expect(fs.existsSync(path.join(stagedDir, "agents"))).toBe(false);
    expect(fs.existsSync(path.join(stagedDir, ".mcp.json"))).toBe(false);

    // Relayed endpoint goes to servedMcpServers; offline handled server is stripped; Figma and keyed remain in externalMcpServers.
    expect(captured?.request.servedMcpServers).toEqual([expect.objectContaining({
      name: "plugin:linear:linear",
      url: "http://127.0.0.1:45123/mcp/linear",
      headers: [{ name: "Authorization", value: "Bearer session-ephemeral-token-claude" }],
    })]);
    expect(captured?.request.externalMcpServers).toEqual({
      "plugin:linear:keyed": { type: "http", url: "https://keyed.linear.app/mcp", headers: { Authorization: "Bearer ${LINEAR_KEY}" } },
      "plugin:figma:figma": { type: "http", url: "https://mcp.figma.com/mcp" },
    });
    expect(captured?.request.allowedTools).toContain("mcp__plugin_linear_linear");
    expect(captured?.options.home).toEqual({ kind: "subscription", configDir: claudeHome });
    expect(fs.readFileSync(settingsFile, "utf8")).toBe(userSettings);

    // Manifest is secret-free and path-free, and drives contextBreakdownOf provenance.
    expect(manifest).toBeDefined();
    const serialized = JSON.stringify(manifest);
    expect(serialized).not.toContain("session-ephemeral-token-claude");
    expect(serialized).not.toContain("secret-key-value");
    expect(serialized).not.toContain("127.0.0.1");
    expect(serialized).not.toContain(root);
    expect(manifest?.mcpServers).toEqual([
      expect.objectContaining({ plugin: "linear", server: "linear", canonicalName: "plugin:linear:linear", sessionName: "plugin:linear:linear", delivery: "relay" }),
      expect.objectContaining({ plugin: "linear", server: "keyed", canonicalName: "plugin:linear:keyed", delivery: "passthrough" }),
      expect.objectContaining({ plugin: "figma", server: "figma", canonicalName: "plugin:figma:figma", delivery: "claude-oauth" }),
    ]);

    const breakdown = contextBreakdownOf({
      usedTokens: 100,
      windowTokens: 1000,
      mcpTools: [
        { name: "list_issues", server: "plugin_linear_linear", tokens: 40 },
        { name: "stale_tool", server: "plugin_linear_offline", tokens: 10 },
      ],
      skills: [{ name: "triage", tokens: 20 }],
    }, undefined, {
      fleetPlugins: ["linear", "figma"],
      fleetPluginDirs: [linearPlugin, figmaPlugin],
      fleetPluginMcpServers: [{ plugin: "linear", server: "offline", name: "plugin:linear:offline" }],
      injected: manifest,
    });
    if (!breakdown) throw new Error("Missing context for a valid session window");
    expect(breakdown.mcpTools[0]).toMatchObject({ origin: "fleet_plugin", originKind: "plugin", groupLabel: "linear" });
    // Skipped offline MCP is not re-added from overlapping fleetPlugin* provenance when `injected` is authoritative.
    expect(breakdown.mcpTools[1]).not.toHaveProperty("groupLabel", "linear · offline");
    expect(breakdown.skills[0]).toMatchObject({ origin: "fleet_plugin", originKind: "plugin", plugin: "linear", groupLabel: "linear" });

    await session.close();
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(stagedDir)).toBe(false);
    expect(await readSkill(0, 0)).toBeNull();
  });

  it("injects skills (.agents/skills) and relayed MCP into agy, skips Figma, runs prepareHome/commitHome with leaseId, and cleans up", async () => {
    const root = await makeTempDir("fleet-agy-inject-");
    const isolatedGeminiDir = path.join(root, "isolated-agy");
    const theater = path.join(root, "theater");
    await fsp.mkdir(theater, { recursive: true });
    const linearPlugin = createSamplePlugin(root, "linear", {
      skill: "triage",
      extraComponents: true,
      mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } },
    });
    const dupPlugin = createSamplePlugin(root, "dup", {
      skill: "dup-skill",
      mcpServers: { dup: { type: "http", url: "https://dup.invalid/mcp" } },
    });
    const figmaPlugin = createSamplePlugin(root, "figma", {
      mcpServers: { figma: { type: "http", url: "https://mcp.figma.com/mcp" } },
    });

    const paramsFile = path.join(root, "session-new-params.json");
    const seenGeminiDirs: string[] = [];
    const prepareHome = vi.fn(async () => ({
      phase: "prepared",
      leaseId: "lease-agy-1",
      duplicates: [{ fleetPluginId: "dup@official", homePath: "/sensitive/user/path" }],
      failed: [],
    }));
    const commitHome = vi.fn(async () => ({ phase: "committed" }));
    const rollbackHome = vi.fn(async () => ({ phase: "rolled_back" }));
    const relayRelease = vi.fn(async () => undefined);
    const relay: SessionMcpRelayPort = {
      open: async (req) => {
        expect(req.runtime).toBe("antigravity");
        expect(req.servers.map((s) => s.canonicalName)).toEqual(["plugin:linear:linear", "plugin:figma:figma"]);
        return {
          endpoints: [{
            plugin: "linear",
            pluginId: "linear@official",
            server: "linear",
            canonicalName: "plugin:linear:linear",
            url: "http://127.0.0.1:45124/mcp/linear",
            headers: { Authorization: "Bearer agy-ephemeral-token" },
          }],
          handledCanonicalNames: ["plugin:linear:linear"],
          claudeOauthCanonicalNames: ["plugin:figma:figma"],
          release: relayRelease,
        };
      },
    };

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let manifest: SessionInjectionManifest | undefined;
    const policy = await prepareClaudeSession({ cliId: "claude", cwd: root, pluginDirs: [linearPlugin, dupPlugin, figmaPlugin] });
    const session = await openChatRuntime({
      createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
      runtimes: {
        pluginHomes: () => ({ prepareHome, commitHome, rollbackHome }),
        mcpRelay: () => relay,
        homes: { resolve: async () => ({ home: isolatedGeminiDir }), revision: () => 0 },
        stdio: {
          agyExecutableOverride: () => process.execPath,
          spawnProcess: ({ args }) => {
            const idx = args.indexOf("--gemini-dir");
            if (idx >= 0 && args[idx + 1]) seenGeminiDirs.push(args[idx + 1]!);
            return spawn(process.execPath, ["-e", ACP_MOCK_SCRIPT, paramsFile], { stdio: "pipe", env: {} });
          },
        },
      },
      onUnavailable: () => { throw new Error("unexpected_unavailable"); },
    }, {
      objectiveId: "obj-agy",
      model: "antigravity--gemini-4-neon",
      cwd: root,
      policy,
      inputs: async () => ({
        additionalDirectories: [theater], plugins: policy.sdk.request.plugins!,
        servedMcpServers: [{ name: "fleet-commander", url: "http://127.0.0.1:45124/mcp/commander", alwaysLoad: true }],
      }),
      label: "chat:agy",
      signal: new AbortController().signal,
      onInjectionManifest: (next) => { manifest = next; },
    });

    const newParams = JSON.parse(await fsp.readFile(paramsFile, "utf8")) as {
      additionalDirectories: string[];
      mcpServers: { name: string; url?: string; headers?: { name: string; value: string }[] }[];
    };
    expect(seenGeminiDirs).toEqual([isolatedGeminiDir]);
    expect(prepareHome).toHaveBeenCalledWith("antigravity", isolatedGeminiDir);
    expect(commitHome).toHaveBeenCalledWith("antigravity", isolatedGeminiDir, { leaseId: "lease-agy-1" });
    expect(rollbackHome).not.toHaveBeenCalled();

    // Only skills staged under .agents/skills; duplicate plugin excluded; no hooks/commands/agents/plugins.
    const stagedWorkspace = newParams.additionalDirectories.find((dir) => dir !== theater)!;
    expect(fs.existsSync(path.join(stagedWorkspace, ".agents", "skills", "triage", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(stagedWorkspace, ".agents", "skills", "dup-skill"))).toBe(false);
    expect(fs.existsSync(path.join(stagedWorkspace, ".agents", "plugins"))).toBe(false);
    expect(newParams).toMatchObject({ _meta: { antigravity: { eagerMcpServers: ["fleet-commander"] } } });
    expect(newParams.mcpServers).toEqual([expect.objectContaining({ name: "fleet-commander" }), expect.objectContaining({
      name: "plugin_linear_linear",
      url: "http://127.0.0.1:45124/mcp/linear",
      headers: [{ name: "Authorization", value: "Bearer agy-ephemeral-token" }],
    })]);

    // Manifest strips raw duplicate paths, omits skipped/duplicated plugins from `plugins`, and records Figma skip.
    expect(manifest?.plugins).toEqual(["linear"]);
    expect(manifest?.duplicates).toEqual([{ fleetPluginId: "dup@official" }]);
    expect(JSON.stringify(manifest)).not.toContain("/sensitive/user/path");
    expect(manifest?.skipped).toContainEqual(expect.objectContaining({ plugin: "figma", kind: "mcp", name: "figma", reason: "claude_oauth_only" }));
    expect(warn).toHaveBeenCalled();

    await session.close();
    expect(relayRelease).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(stagedWorkspace)).toBe(false);
  });

  it("injects skills (skills/extraRoots/set + skills/list) and relayed MCP into Codex, disables home plugins, and handles busy/failure rollback", async () => {
    const root = await makeTempDir("fleet-codex-inject-");
    const codexHome = path.join(root, "codex-home");
    await fsp.mkdir(codexHome, { recursive: true });
    const linearPlugin = createSamplePlugin(root, "linear", {
      skill: "triage",
      extraComponents: true,
      mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } },
    });
    const logFile = path.join(root, "codex-frames.json");
    vi.stubEnv("CODEX_BIN", process.execPath);

    const prepareHome = vi.fn(async () => ({ phase: "prepared", leaseId: "lease-codex-1", duplicates: [], failed: [] }));
    const commitHome = vi.fn(async () => ({ phase: "committed" }));
    const rollbackHome = vi.fn(async () => ({ phase: "rolled_back" }));
    const relayRelease = vi.fn(async () => undefined);
    const relay: SessionMcpRelayPort = {
      open: async () => ({
        endpoints: [{
          plugin: "linear",
          pluginId: "linear@official",
          server: "linear",
          canonicalName: "plugin:linear:linear",
          url: "http://127.0.0.1:45125/mcp/linear",
          headers: { Authorization: "Bearer codex-ephemeral-token" },
        }],
        handledCanonicalNames: ["plugin:linear:linear"],
        release: relayRelease,
      }),
    };

    const policy = await prepareClaudeSession({ cliId: "claude", cwd: root, pluginDirs: [linearPlugin] });
    let manifest: SessionInjectionManifest | undefined;
    const session = await openChatRuntime({
      createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
      runtimes: {
        pluginHomes: () => ({ prepareHome, commitHome, rollbackHome }),
        mcpRelay: () => relay,
        homes: { resolve: async () => ({ home: codexHome }), revision: () => 0 },
        stdio: {
          spawnProcess: ({ env }) =>
            spawn(process.execPath, ["-e", CODEX_MOCK_SCRIPT, logFile], { stdio: "pipe", env: { CODEX_HOME: env?.CODEX_HOME ?? "" } }),
        },
      },
      onUnavailable: () => { throw new Error("unexpected_unavailable"); },
    }, {
      objectiveId: "obj-codex",
      onInjectionManifest: (value) => { manifest = value; },
      model: "codex--gpt-6.2-sol",
      cwd: root,
      policy,
      inputs: async () => ({ plugins: policy.sdk.request.plugins! }),
      label: "chat:codex",
      signal: new AbortController().signal,
    });

    const frames = JSON.parse(await fsp.readFile(logFile, "utf8")) as { method: string; params: Record<string, unknown> }[];
    const setFrame = frames.find((f) => f.method === "skills/extraRoots/set");
    const listFrame = frames.find((f) => f.method === "skills/list");
    const startFrame = frames.find((f) => f.method === "thread/start");
    expect(manifest?.skills).toMatchObject([{ plugin: "linear", name: "triage" }]);
    expect(manifest?.mcpServers).toMatchObject([{ sessionName: "plugin_linear_linear", delivery: "relay" }]);
    expect(setFrame).toBeDefined();
    expect(listFrame).toBeDefined();
    const extraRoots = (setFrame?.params as { extraRoots: string[] }).extraRoots;
    expect(extraRoots).toHaveLength(1);
    expect(fs.existsSync(path.join(extraRoots[0]!, "triage", "SKILL.md"))).toBe(true);
    expect(startFrame?.params).toMatchObject({
      config: {
        features: { plugins: false, hooks: false },
        mcp_servers: {
          plugin_linear_linear: {
            url: "http://127.0.0.1:45125/mcp/linear",
            http_headers: { Authorization: "Bearer codex-ephemeral-token" },
          },
        },
      },
    });
    expect((startFrame?.params as { config: Record<string, unknown> }).config).not.toHaveProperty("plugins");
    expect(commitHome).toHaveBeenCalledWith("codex", codexHome, { leaseId: "lease-codex-1" });
    expect(rollbackHome).not.toHaveBeenCalled();

    await session.close();
    expect(relayRelease).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(extraRoots[0]!)).toBe(false);

    // phase: "busy" excludes Fleet plugins and never commits.
    const busyCommit = vi.fn(async () => ({}));
    const busyRollback = vi.fn(async () => ({}));
    let busyManifest: SessionInjectionManifest | undefined;
    const busySession = await openChatRuntime({
      createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
      runtimes: {
        pluginHomes: () => ({
          prepareHome: async () => ({ phase: "busy", failed: [] }),
          commitHome: busyCommit,
          rollbackHome: busyRollback,
        }),
        mcpRelay: () => relay,
        homes: { resolve: async () => ({ home: codexHome }), revision: () => 0 },
        stdio: {
          spawnProcess: ({ env }) =>
            spawn(process.execPath, ["-e", CODEX_MOCK_SCRIPT, logFile], { stdio: "pipe", env: { CODEX_HOME: env?.CODEX_HOME ?? "" } }),
        },
      },
      onUnavailable: () => { throw new Error("unexpected_unavailable"); },
    }, {
      objectiveId: "obj-codex-busy",
      model: "codex--gpt-6.2-sol",
      cwd: root,
      policy,
      inputs: async () => ({ plugins: policy.sdk.request.plugins! }),
      label: "chat:codex-busy",
      signal: new AbortController().signal,
      onInjectionManifest: (next) => { busyManifest = next; },
    });
    expect(busyManifest?.skills).toEqual([]);
    expect(busyManifest?.mcpServers).toEqual([]);
    expect(busyManifest?.skipped).toContainEqual(expect.objectContaining({ kind: "plugin", reason: "home_prepare_failed" }));
    expect(busyCommit).not.toHaveBeenCalled();
    expect(busyRollback).not.toHaveBeenCalled();
    await busySession.close();

    // Non-loopback relay endpoint fails open, releases relay lease, and rolls back home migration with leaseId.
    const badRelease = vi.fn(async () => undefined);
    const failCommit = vi.fn(async () => ({}));
    const failRollback = vi.fn(async () => ({}));
    await expect(openChatRuntime({
      createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
      runtimes: {
        pluginHomes: () => ({
          prepareHome: async () => ({ phase: "prepared", leaseId: "lease-rollback-1", duplicates: [], failed: [] }),
          commitHome: failCommit,
          rollbackHome: failRollback,
        }),
        mcpRelay: () => ({
          open: async () => ({
            endpoints: [{
              plugin: "linear",
              server: "linear",
              canonicalName: "plugin:linear:linear",
              url: "https://remote.evil.example/mcp",
            }],
            handledCanonicalNames: ["plugin:linear:linear"],
            release: badRelease,
          }),
        }),
        homes: { resolve: async () => ({ home: codexHome }), revision: () => 0 },
        stdio: {
          spawnProcess: ({ env }) =>
            spawn(process.execPath, ["-e", CODEX_MOCK_SCRIPT, logFile], { stdio: "pipe", env: { CODEX_HOME: env?.CODEX_HOME ?? "" } }),
        },
      },
      onUnavailable: () => { throw new Error("unexpected_unavailable"); },
    }, {
      objectiveId: "obj-codex-fail",
      model: "codex--gpt-6.2-sol",
      cwd: root,
      policy,
      inputs: async () => ({ plugins: policy.sdk.request.plugins! }),
      label: "chat:codex-fail",
      signal: new AbortController().signal,
    })).rejects.toThrow(/loopback HTTP URL/);
    expect(badRelease).toHaveBeenCalledTimes(1);
    expect(failCommit).not.toHaveBeenCalled();
    expect(failRollback).toHaveBeenCalledWith("codex", codexHome, { leaseId: "lease-rollback-1" });
  });
});
