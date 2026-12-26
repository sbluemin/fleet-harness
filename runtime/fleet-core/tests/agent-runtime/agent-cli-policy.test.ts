import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  CATALOG_DISABLED_CLAUDE_SKILLS,
  buildDisabledSkillOverrides,
  getAgentCliIds,
  getAgentCliMetadata,
  parseAgentCliId,
  prepareClaudeSession,
  sanitizeAgentMessageText,
  sanitizeLaunchPrompt,
} from "@fleet-console/agent-runtime/fleet";

import { withHiddenMcpCredentials } from "../../core/host/bootstrap/agent-process.js";

describe("agent CLI registry and message sanitization", () => {
  it("exposes claude as the sole Agent CLI and normalizes exact retired aliases", () => {
    expect(getAgentCliIds()).toEqual(["claude"]);
    expect(getAgentCliMetadata()).toEqual([{ id: "claude", label: "Claude" }]);
    expect(parseAgentCliId("claude")).toBe("claude");
    expect(parseAgentCliId("claude-native")).toBe("claude");
    expect(parseAgentCliId("claude-gateway")).toBe("claude");
    expect(() => parseAgentCliId("claude-native-extra")).toThrow(/Unsupported agent CLI/);
  });

  it("strips C0/DEL/C1 control characters from chat messages while preserving input whitespace", () => {
    expect(sanitizeAgentMessageText("a\x00b\tc\nd\re\x7Ff\x9Fg")).toBe("ab\tc\nd\refg");
    expect(sanitizeAgentMessageText("\u0007\u0000")).toBe("");
    expect(sanitizeAgentMessageText("  keep leading/trailing  ")).toBe("  keep leading/trailing  ");
  });

  it("normalizes line endings, strips control characters, and trims launch prompts", () => {
    expect(sanitizeLaunchPrompt("  hello\r\n\x00world\r\t  ")).toBe("hello\nworld");
    expect(sanitizeLaunchPrompt("\x00\x07   ")).toBeUndefined();
    expect(sanitizeLaunchPrompt(undefined)).toBeUndefined();
  });
});

describe("prepareClaudeSession SDK projection", () => {
  it("projects disabled tools, skill overrides, and local plugins onto the SDK request", async () => {
    const root = path.resolve("workspace-fixture");
    const pluginA = path.join(root, "plugins", "alpha");
    const pluginB = path.join(root, "plugins", "beta");

    const session = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      claudeCodeDisabledTools: ["AskUserQuestion", "AskUserQuestion"],
      pluginDirs: [pluginA, pluginB, pluginA],
      pluginEnv: { PLUGIN_TOKEN: "secret-val" },
    });

    expect(session.sdk.request.permissionMode).toBe("bypassPermissions");
    expect(session.sdk.request.disallowedTools).toEqual(["AskUserQuestion"]);
    expect(session.sdk.request.plugins).toEqual([{ path: pluginA }, { path: pluginB }]);
    expect(session.pluginDirs).toEqual([pluginA, pluginB]);
    expect(session.pluginEnv).toEqual({ PLUGIN_TOKEN: "secret-val" });
    expect(session.sdk.options).not.toHaveProperty("settingSources");
    expect(session.sdk.options.allowAmbientMcpServers).toBe(true);
    expect(session.sdk.options.disableBundledSkills).toBe(true);
    expect(session.sdk.options.skillOverrides).toEqual({ "plugin-authoring": "off" });

    const untouched = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      pluginEnv: { IGNORED_WITHOUT_PLUGINS: "1" },
    });
    expect(untouched.sdk.request).not.toHaveProperty("disallowedTools");
    expect(untouched.sdk.request).not.toHaveProperty("plugins");
    expect(untouched.pluginEnv).toBeUndefined();
    // Fleet은 CLI 대화를 이어 가지 않는다 — 세션 좌표를 정하지도, 이어 붙이거나 갈라 내지도 않는다.
    for (const key of ["sessionId", "resume", "forkSession"]) expect(untouched.sdk.request).not.toHaveProperty(key);
  });

  it("turns gateway-disabled built-in Claude skills off", () => {
    const overrides = buildDisabledSkillOverrides(CATALOG_DISABLED_CLAUDE_SKILLS);
    expect(overrides).toEqual({ "claude-api": "off" });
    expect(buildDisabledSkillOverrides([])).toBeUndefined();
  });
});

it("keeps Fleet's own MCP credentials off the command line other accounts can read", () => {
  const config = JSON.stringify({ mcpServers: {
    fleet: { type: "http", url: "http://127.0.0.1:4400/mcp/id", headers: { Authorization: "Bearer session-secret" } },
    remote: { type: "http", url: "https://mcp.example.test/", headers: { Authorization: "Bearer person-owned" } },
  } });
  const hidden = withHiddenMcpCredentials({ command: "claude", args: ["--mcp-config", config, "--strict-mcp-config"], env: { HOME: "/home/dev" } });
  expect(hidden.args.join(" ")).not.toContain("session-secret");
  const { mcpServers } = JSON.parse(hidden.args[1]!) as { mcpServers: Record<string, { headers: { Authorization: string } }> };
  const name = /^\$\{(\w+)\}$/u.exec(mcpServers.fleet!.headers.Authorization)?.[1];
  expect(hidden.env).toEqual({ HOME: "/home/dev", [name!]: "Bearer session-secret" });
  // Claude Code keys a person's stored sign-in by the exact header text, so servers elsewhere stay as declared.
  expect(mcpServers.remote!.headers.Authorization).toBe("Bearer person-owned");
});
