import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeMessage, ClaudeSdk, ClaudeSdkOptions } from "@fleet-console/agent-runtime/claude";
import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openChatRuntime } from "../../features/execution/host/agent/runtime-port.js";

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

describe("Fleet plugin loading boundaries across agy and Claude", () => {
  it("forwards explicit Fleet plugins to Claude Chat sessions without modifying ~/.claude", async () => {
    const root = await makeTempDir("fleet-claude-chat-plugins-");
    const claudeHome = path.join(root, "agent-runtime", "claude", "accounts", "abc123");
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(root, ".claude"));
    const settingsFile = path.join(root, ".claude", "settings.json");
    writeFile(settingsFile, '{"enabledPlugins":{"user-home@m":true}}');
    const fleetPlugin = path.join(root, "fleet-data", "commodore-plugins", "claude", "fleet-tool");
    writeFile(path.join(fleetPlugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fleet-tool" }));

    let captured: { options: ClaudeSdkOptions; request: Record<string, unknown> } | undefined;
    const policy = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      pluginDirs: [fleetPlugin],
      pluginEnv: { FLEET_TOOL_KEY: "secret-chat" },
    });
    const session = await openChatRuntime({
      createSdk: async (options) => ({
        dispose: vi.fn(async () => undefined),
        openSession: vi.fn(async (request: Record<string, unknown>) => {
          captured = { options, request };
          return { send: () => undefined, close: () => undefined, interrupt: async () => undefined, async *[Symbol.asyncIterator]() { for (const m of [] as ClaudeMessage[]) yield m; } };
        }),
      } as unknown as ClaudeSdk),
      runtimes: { homes: { resolve: async () => ({ home: claudeHome }), revision: () => 0 } },
      resolveExecutablePath: async () => "/fake/claude",
      onUnavailable: () => undefined,
    }, {
      objectiveId: "obj-plugin-boundary",
      model: "sonnet",
      cwd: root,
      policy,
      inputs: async () => ({ plugins: policy.sdk.request.plugins!, env: policy.pluginEnv! }),
      label: "chat:obj-plugin-boundary",
      signal: new AbortController().signal,
    });
    await session.close();

    expect(captured?.options.home).toEqual({ kind: "subscription", configDir: claudeHome });
    expect(captured?.options.env?.FLEET_TOOL_KEY).toBe("secret-chat");
    expect(captured?.request.plugins).toEqual([{ path: fleetPlugin }]);
    expect(fs.readFileSync(settingsFile, "utf8")).toBe('{"enabledPlugins":{"user-home@m":true}}');
    expect(fs.existsSync(path.join(claudeHome, "plugins"))).toBe(false);
  });

  it("starts agy with the chosen home, without injecting a second plugin tree or Claude MCP", async () => {
    const root = await makeTempDir("fleet-agy-isolated-home-");
    const claudeDir = path.join(root, ".claude");
    const isolatedGeminiDir = path.join(root, "isolated-agy");
    const theater = path.join(root, "theater");
    const seenGeminiDirs: string[] = [];
    let newParams: Record<string, unknown> | undefined;
    const acpScript = `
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
    const paramsFile = path.join(root, "session-new-params.json");
    let session: Awaited<ReturnType<typeof openChatRuntime>> | undefined;
    try {
      vi.stubEnv("CLAUDE_CONFIG_DIR", claudeDir);
      // Claude 홈의 MCP·스킬과 추가 폴더의 .claude/skills 가 있어도 agy 로 변환해 싣지 않는다.
      await fsp.mkdir(path.join(claudeDir, "skills", "claude-only-skill"), { recursive: true });
      await fsp.writeFile(path.join(claudeDir, "skills", "claude-only-skill", "SKILL.md"), "---\nname: claude-only-skill\n---\nClaude only.\n");
      await fsp.writeFile(path.join(claudeDir, ".claude.json"), JSON.stringify({
        mcpServers: { claude_only: { type: "http", url: "https://claude-only.example/mcp" } },
      }));
      await fsp.mkdir(path.join(theater, ".claude", "skills", "theater-skill"), { recursive: true });
      await fsp.writeFile(path.join(theater, ".claude", "skills", "theater-skill", "SKILL.md"), "---\nname: theater-skill\n---\nTheater skill.\n");

      const plugin = path.join(root, "commodore-plugins", "source");
      const selectedRoot = path.join(isolatedGeminiDir, "selected");
      await fsp.mkdir(selectedRoot, { recursive: true });
      const runtimes = {
        pluginHomes: () => ({
          codexSessionPlugins: async () => { throw new Error("unexpected_codex_plugins"); },
          agySessionPlugins: async (home: string, paths: readonly string[]) => {
            expect(home).toBe(isolatedGeminiDir);
            expect(paths).toEqual([plugin]);
            return {
              additionalRoots: [selectedRoot], missing: [],
              externalMcpServers: { managed: { type: "http" as const, url: "https://managed.invalid/mcp" } },
              dispose: async () => {},
            };
          },
        }),
        homes: { resolve: async () => ({ home: isolatedGeminiDir }), revision: () => 0 },
        stdio: {
          agyExecutableOverride: () => process.execPath,
          spawnProcess: ({ args }: { readonly args: readonly string[] }) => {
            const idx = args.indexOf("--gemini-dir");
            if (idx >= 0 && args[idx + 1]) seenGeminiDirs.push(args[idx + 1]!);
            return spawn(process.execPath, ["-e", acpScript, paramsFile], { stdio: "pipe", env: {} });
          },
        },
      };
      const controller = new AbortController();
      const policy = await prepareClaudeSession({ cliId: "claude", cwd: root, pluginDirs: [plugin] });
      session = await openChatRuntime({
        createSdk: async () => { throw new Error("unexpected_claude_sdk"); },
        runtimes,
        onUnavailable: () => { throw new Error("unexpected_unavailable"); },
      }, {
        objectiveId: "obj-isolated",
        model: "antigravity--gemini-4-neon",
        cwd: root,
        policy,
        inputs: async () => ({ additionalDirectories: [theater], plugins: policy.sdk.request.plugins! }),
        label: "chat:isolated",
        signal: controller.signal,
      });

      newParams = JSON.parse(await fsp.readFile(paramsFile, "utf8")) as Record<string, unknown>;
      expect(seenGeminiDirs).toEqual([isolatedGeminiDir]);
      expect(newParams.mcpServers).toEqual([expect.objectContaining({ name: "managed", url: "https://managed.invalid/mcp" })]);
      expect(newParams.additionalDirectories).toEqual([theater, selectedRoot]);
    } finally {
      await session?.close();
    }
  });
});
