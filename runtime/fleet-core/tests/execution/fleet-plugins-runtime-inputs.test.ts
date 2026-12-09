import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FleetPluginSessionLoad } from "../../features/commodore/host/plugins.js";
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

describe("Fleet plugin keys across sessions", () => {
  it("gives Claude and agy sessions the same Fleet plugin load: keys in the env for both, key servers over ACP only for agy", async () => {
    const root = await makeTempDir("fleet-claude-chat-plugins-");
    const claudeHome = path.join(root, ".claude");
    const settingsFile = path.join(claudeHome, "settings.json");
    writeFile(settingsFile, '{"enabledPlugins":{"user-home@m":true}}');

    // 한 세션이 받는 Fleet 플러그인 몫 — Claude 는 env 만, agy 는 env 와 키를 채운 키 서버를 싣는다.
    const load: FleetPluginSessionLoad = {
      env: { FLEET_TOOL_KEY: "secret-chat" },
      agyMcpServers: { tool_docs: { type: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer ${FLEET_TOOL_KEY}" } } },
    };
    let captured: { options: ClaudeGatewaySdkOptions; request: Record<string, unknown> } | undefined;
    const policy = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      origin: { kind: "new" },
      pluginEnv: load.env,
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
      // 채팅 세션은 런타임과 무관하게 같은 입력을 낸다 — Claude 분기가 agy 키 서버를 읽지 않아야 한다.
      inputs: async () => ({ ...(policy.pluginEnv ? { env: policy.pluginEnv } : {}), agyPluginMcpServers: load.agyMcpServers }),
      historyShown: false,
      label: "chat:obj-plugin-boundary",
      signal: new AbortController().signal,
    });
    await session.close();

    expect(captured?.options.home).toEqual({ kind: "shared", configDir: claudeHome });
    expect(captured?.options.env?.FLEET_TOOL_KEY).toBe("secret-chat");
    // 세션은 플러그인 경로를 따로 싣지 않는다 — Fleet 플러그인도 CLI 가 사람의 홈에서 싣는다.
    expect(captured?.request).not.toHaveProperty("plugins");
    expect(JSON.stringify(captured?.request)).not.toContain("tool_docs");
    expect(JSON.stringify(captured?.request)).not.toContain("secret-chat");
    expect(fs.readFileSync(settingsFile, "utf8")).toBe('{"enabledPlugins":{"user-home@m":true}}');

    // agy 는 같은 몫에서 키를 채운 `<플러그인>_<서버>` 를 ACP 로 싣는다.
    const agy = await buildAntigravityRuntimeInputs({ env: load.env, pluginMcpServers: load.agyMcpServers }, { transport: unusedTransport(), label: "chat:obj-plugin-boundary", cwd: root });
    expect(agy.mcp).toEqual([{ name: "tool_docs", transport: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer secret-chat" } }]);
    await agy.dispose();
    expect(fs.existsSync(path.join(claudeHome, "plugins"))).toBe(false);
  });
});
