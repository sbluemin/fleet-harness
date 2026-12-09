import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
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

describe("Fleet plugin keys across sessions", () => {
  it("hands Fleet plugin keys to Claude Chat sessions through the process env only, leaving plugin loading to the CLI home", async () => {
    const root = await makeTempDir("fleet-claude-chat-plugins-");
    const claudeHome = path.join(root, ".claude");
    const settingsFile = path.join(claudeHome, "settings.json");
    writeFile(settingsFile, '{"enabledPlugins":{"user-home@m":true}}');

    let captured: { options: ClaudeGatewaySdkOptions; request: Record<string, unknown> } | undefined;
    const policy = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      origin: { kind: "new" },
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
      inputs: async () => ({ ...(policy.pluginEnv ? { env: policy.pluginEnv } : {}) }),
      historyShown: false,
      label: "chat:obj-plugin-boundary",
      signal: new AbortController().signal,
    });
    await session.close();

    expect(captured?.options.home).toEqual({ kind: "shared", configDir: claudeHome });
    expect(captured?.options.env?.FLEET_TOOL_KEY).toBe("secret-chat");
    // 세션은 플러그인 경로를 따로 싣지 않는다 — Fleet 플러그인도 CLI 가 사람의 홈에서 싣는다.
    expect(captured?.request).not.toHaveProperty("plugins");
    expect(fs.readFileSync(settingsFile, "utf8")).toBe('{"enabledPlugins":{"user-home@m":true}}');
    expect(fs.existsSync(path.join(claudeHome, "plugins"))).toBe(false);
  });
});
