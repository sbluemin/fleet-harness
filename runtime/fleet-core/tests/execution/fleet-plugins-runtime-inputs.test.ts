import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCommodorePlugins } from "../../features/commodore/host/plugins.js";
import { openChatRuntime } from "../../features/execution/host/agent/runtime-port.js";
import { buildAntigravityRuntimeInputs } from "../../features/execution/host/runtime-inputs/antigravity.js";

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

const unusedTransport = (): McpHttpTransport =>
  new Proxy({} as McpHttpTransport, { get: () => { throw new Error("unexpected_transport_use"); } });

describe("Fleet plugin loading boundaries across agy and Claude", () => {
  it("stages explicit Fleet plugins directly for agy, routes all plugin MCPs through ACP, and never touches CLI homes", async () => {
    const realRoot = await fsp.realpath(await makeTempDir("fleet-agy-plugins-"));
    const userHome = path.join(realRoot, "user-home");
    const geminiConfig = path.join(userHome, ".gemini", "config", "config.json");
    const claudeSettings = path.join(userHome, ".claude", "settings.json");
    writeFile(geminiConfig, '{"plugins":{"user-agy":{"enabled":true}}}');
    writeFile(claudeSettings, '{"enabledPlugins":{"home-only@m":true}}');

    const fleetRoot = path.join(realRoot, "fleet-data", "commodore-plugins");
    // 1) Chat .mcp.json plugin (stdio + headersHelper + hooks)
    const alpha = path.join(fleetRoot, "claude", "alpha");
    writeFile(path.join(alpha, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "alpha" }));
    writeFile(path.join(alpha, ".mcp.json"), JSON.stringify({
      mcpServers: {
        svc: { command: "${CLAUDE_PLUGIN_ROOT}/bin/run.sh", args: ["${FLEET_TOKEN}", "${OPT:-fallback}"], env: { BASE: "${BASE_KEY}" } },
        dynamic: { type: "http", url: "https://dynamic.invalid/mcp", headersHelper: "./auth.sh" },
      },
    }));
    writeFile(path.join(alpha, "hooks", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/bin/run.sh" }] }] } }));

    // 2) Marketplace-only package without plugin.json & strict omitted (taste-skill 2.5.1 shape):
    //    Claude resolve() must keep the original cache path (and strict:false must still use loaded/); only agy stages a compat manifest.
    const tasteCache = path.join(fleetRoot, "claude", "plugins", "cache", "taste-skill", "taste-skill", "2.5.1");
    const tasteMarketplaceJson = JSON.stringify({
      name: "taste-skill",
      plugins: [
        {
          name: "taste-skill",
          source: "./",
          skills: ["./skills/taste-skill"],
          mcpServers: {
            svc: { type: "http", url: "https://taste.invalid/mcp", headers: { "X-Key": "${INLINE_TOKEN}" } },
            stream: { type: "sse", url: "https://taste.invalid/sse" },
          },
        },
        { name: "escaping", source: "./" },
        { name: "strictfalse", source: "./plugins/strictfalse", strict: false, skills: ["./skills/sf"] },
      ],
    });
    writeFile(path.join(tasteCache, ".claude-plugin", "marketplace.json"), tasteMarketplaceJson);
    writeFile(path.join(tasteCache, "skills", "taste-skill", "SKILL.md"), "---\nname: taste-skill\ndescription: Taste\n---\nBody\n");
    const marketDir = path.join(fleetRoot, "claude", "plugins", "marketplaces", "taste-skill");
    writeFile(path.join(marketDir, ".claude-plugin", "marketplace.json"), tasteMarketplaceJson);
    writeFile(path.join(fleetRoot, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ "taste-skill": { installLocation: marketDir } }));
    const sfCache = path.join(fleetRoot, "claude", "plugins", "cache", "taste-skill", "strictfalse", "1.0.0");
    writeFile(path.join(sfCache, "skills", "sf", "SKILL.md"), "---\nname: sf\n---\nBody\n");

    // 3) Commodore skipMcp plugin + marketplace-only escaping-symlink plugin (must not be dereferenced)
    const gamma = path.join(fleetRoot, "claude", "gamma");
    writeFile(path.join(gamma, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "gamma" }));
    writeFile(path.join(gamma, ".mcp.json"), JSON.stringify({ mcpServers: { svc: { type: "http", url: "https://gamma.invalid/mcp" } } }));

    const outsideSecret = path.join(realRoot, "outside.txt");
    writeFile(outsideSecret, "OUTSIDE_SECRET");
    const escapingCache = path.join(fleetRoot, "claude", "plugins", "cache", "taste-skill", "escaping", "1.0.0");
    writeFile(path.join(escapingCache, ".claude-plugin", "marketplace.json"), tasteMarketplaceJson);
    writeFile(path.join(escapingCache, ".mcp.json"), JSON.stringify({ mcpServers: { bad: { type: "http", url: "https://bad.invalid/mcp" } } }));
    fs.symlinkSync(outsideSecret, path.join(escapingCache, "leak.txt"));

    writeFile(path.join(fleetRoot, "claude", "plugins", "installed_plugins.json"), JSON.stringify({
      plugins: {
        "taste-skill@taste-skill": [{ installPath: tasteCache, version: "2.5.1" }],
        "escaping@taste-skill": [{ installPath: escapingCache, version: "1.0.0" }],
        "strictfalse@taste-skill": [{ installPath: sfCache, version: "1.0.0" }],
      },
    }));
    const commodorePlugins = createCommodorePlugins({ root: fleetRoot, executable: async () => "unused" });
    const [resolvedTaste, resolvedEscaping, resolvedSf] = commodorePlugins.resolve([
      "taste-skill@taste-skill", "escaping@taste-skill", "strictfalse@taste-skill",
    ]);
    // Claude resolve contract preserved: omitted-strict stays on original cache path; explicit strict:false stays on loaded/.
    expect(resolvedTaste!.path).toBe(tasteCache);
    expect(resolvedEscaping!.path).toBe(escapingCache);
    expect(resolvedSf!.path).toBe(path.join(fleetRoot, "loaded", "taste-skill", "strictfalse", "1.0.0"));

    // Minimal `agy plugin install` stub verifying argv/env isolation and native escaping-symlink rejection.
    const callsLog = path.join(realRoot, "calls.jsonl");
    const fakeAgy = path.join(realRoot, "fake-agy.mjs");
    writeFile(fakeAgy, `
import fs from "node:fs"; import path from "node:path";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({
  args, home: process.env.HOME, userprofile: process.env.USERPROFILE,
  rel: process.env.ANTIGRAVITY_CONFIG_REL_DIR ?? null, noUpd: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
}) + "\\n");
const src = args[2], realSrc = fs.realpathSync(src);
for (const e of fs.readdirSync(realSrc, { withFileTypes: true })) {
  if (e.isSymbolicLink() && !fs.realpathSync(path.join(realSrc, e.name)).startsWith(realSrc + path.sep)) process.exit(1);
}
const { name } = JSON.parse(fs.readFileSync(path.join(src, ".claude-plugin", "plugin.json"), "utf8"));
const dest = path.join(process.env.HOME, ".gemini", "config", "plugins", name);
fs.mkdirSync(dest, { recursive: true });
fs.writeFileSync(path.join(dest, "plugin.json"), JSON.stringify({ name }));
if (fs.existsSync(path.join(src, ".mcp.json"))) fs.writeFileSync(path.join(dest, "mcp_config.json"), "{}");
const hooks = path.join(src, "hooks", "hooks.json");
if (fs.existsSync(hooks)) fs.writeFileSync(path.join(dest, "hooks.json"), fs.readFileSync(hooks, "utf8").replaceAll("\${CLAUDE_PLUGIN_ROOT}", dest));
`);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const built = await buildAntigravityRuntimeInputs({
      plugins: [{ path: alpha }, { path: alpha }, { path: tasteCache }, { path: gamma, skipMcp: true }, { path: escapingCache }],
      externalMcpServers: { "plugin:gamma:svc": { type: "http", url: "https://gamma.invalid/mcp", headers: { "X-Gamma": "${GAMMA_KEY}" } } },
      env: { FLEET_TOKEN: "tok-a", INLINE_TOKEN: "tok-b", GAMMA_KEY: "tok-g" },
    }, {
      agy: { bin: process.execPath, prefixArgs: [fakeAgy] },
      transport: unusedTransport(),
      label: "test",
      cwd: realRoot,
      tempRoot: realRoot,
      env: { PATH: process.env.PATH, HOME: userHome, USERPROFILE: userHome, home: userHome, antigravity_config_rel_dir: ".custom", BASE_KEY: "base-val" },
    });

    try {
      const stagedPluginsDir = path.join(built.additionalRoots[0]!, ".agents", "plugins");
      expect(fs.readdirSync(stagedPluginsDir).sort()).toEqual(["alpha", "gamma", "taste-skill"]);

      const calls = fs.readFileSync(callsLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; home: string; userprofile: string; rel: string | null; noUpd: string | null });
      // Standard plugins pass original paths directly; marketplace-only installs use an isolated ephemeral prepared copy (dereference: false).
      expect(calls[0]!.args).toEqual(["plugin", "install", alpha]);
      expect(calls[1]!.args[2]).not.toBe(tasteCache);
      expect(calls[2]!.args).toEqual(["plugin", "install", gamma]);
      expect(calls[3]!.args[2]).not.toBe(escapingCache);
      // Original marketplace-only cache stayed completely immutable.
      expect(fs.existsSync(path.join(tasteCache, ".claude-plugin", "plugin.json"))).toBe(false);
      expect(fs.readFileSync(path.join(tasteCache, ".claude-plugin", "marketplace.json"), "utf8")).toBe(tasteMarketplaceJson);
      for (const call of calls) {
        expect(call.home).not.toBe(userHome);
        expect(call.userprofile).toBe(call.home);
        expect(call.rel).toBeNull();
        expect(call.noUpd).toBe("true");
      }

      // `mcp_config.json` is never left on disk; hooks.json is rebased to the staged plugin directory.
      for (const name of ["alpha", "gamma", "taste-skill"]) expect(fs.existsSync(path.join(stagedPluginsDir, name, "mcp_config.json"))).toBe(false);
      expect(fs.readFileSync(path.join(stagedPluginsDir, "alpha", "hooks.json"), "utf8")).toContain(path.join(stagedPluginsDir, "alpha", "bin", "run.sh"));

      // All Fleet plugin MCPs (Commodore external + Chat .mcp.json + marketplace-only entry) use unified ACP `plugin:<name>:<server>`.
      expect(built.mcp).toEqual([
        { name: "plugin:gamma:svc", transport: "http", url: "https://gamma.invalid/mcp", headers: { "X-Gamma": "tok-g" } },
        { name: "plugin:alpha:svc", transport: "stdio", command: path.join(alpha, "bin", "run.sh"), args: ["tok-a", "fallback"], env: { BASE: "base-val" } },
        { name: "plugin:taste-skill:svc", transport: "http", url: "https://taste.invalid/mcp", headers: { "X-Key": "tok-b" } },
      ]);

      // User CLI homes remained untouched and unmixed.
      expect(fs.readFileSync(geminiConfig, "utf8")).toBe('{"plugins":{"user-agy":{"enabled":true}}}');
      expect(fs.existsSync(path.join(userHome, ".gemini", "config", "plugins"))).toBe(false);
      expect(fs.readFileSync(claudeSettings, "utf8")).toBe('{"enabledPlugins":{"home-only@m":true}}');
    } finally {
      await built.dispose();
    }
    expect(fs.existsSync(built.additionalRoots[0]!)).toBe(false);
  });

  it("forwards explicit Fleet plugins to Claude Chat sessions without modifying ~/.claude", async () => {
    const root = await makeTempDir("fleet-claude-chat-plugins-");
    const claudeHome = path.join(root, ".claude");
    const settingsFile = path.join(claudeHome, "settings.json");
    writeFile(settingsFile, '{"enabledPlugins":{"user-home@m":true}}');
    const fleetPlugin = path.join(root, "fleet-data", "commodore-plugins", "claude", "fleet-tool");
    writeFile(path.join(fleetPlugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fleet-tool" }));

    let captured: { options: ClaudeGatewaySdkOptions; request: Record<string, unknown> } | undefined;
    const policy = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      origin: { kind: "new" },
      pluginDirs: [fleetPlugin],
      pluginEnv: { FLEET_TOOL_KEY: "secret-chat" },
    });
    const session = await openChatRuntime({
      createSdk: async (options) => ({
        dispose: vi.fn(async () => undefined),
        openSession: vi.fn(async (request: Record<string, unknown>) => {
          captured = { options, request };
          return { send: () => undefined, close: () => undefined, interrupt: async () => undefined, async *[Symbol.asyncIterator]() { for (const m of [] as ClaudeGatewayMessage[]) yield m; } };
        }),
      } as unknown as ClaudeGatewaySdk),
      baseUrl: "http://127.0.0.1:1",
      claudeConfigDir: claudeHome,
      resolveExecutablePath: async () => "/fake/claude",
      onUnavailable: () => undefined,
    }, {
      objectiveId: "obj-plugin-boundary",
      model: "sonnet",
      cwd: root,
      policy,
      inputs: async () => ({ plugins: policy.sdk.request.plugins, env: policy.pluginEnv }),
      historyShown: false,
      label: "chat:obj-plugin-boundary",
      signal: new AbortController().signal,
    });
    await session.close();

    expect(captured?.options.home).toEqual({ kind: "shared", configDir: claudeHome });
    expect(captured?.options.env?.FLEET_TOOL_KEY).toBe("secret-chat");
    expect(captured?.request.plugins).toEqual([{ path: fleetPlugin }]);
    expect(fs.readFileSync(settingsFile, "utf8")).toBe('{"enabledPlugins":{"user-home@m":true}}');
    expect(fs.existsSync(path.join(claudeHome, "plugins"))).toBe(false);
  });
});
