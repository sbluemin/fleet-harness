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

  it("maps the base system prompt switch onto the SDK projection", async () => {
    const root = path.resolve("workspace-fixture");

    // 기본 프롬프트 켬: SDK는 생략 시 최소 프롬프트가 되므로 preset을 명시한다.
    const preset = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      claudeCodeSystemPrompt: "on",
    });
    expect(preset.sdk.request.systemPrompt).toEqual({ mode: "preset" });

    // 기본 프롬프트 끔: SDK는 빈 본문을 실을 수 없어 필드 생략이 그 자리다.
    const cleared = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      claudeCodeSystemPrompt: "off",
    });
    expect(cleared.sdk.request).not.toHaveProperty("systemPrompt");
  });

  it("turns gateway-disabled built-in Claude skills off", () => {
    const overrides = buildDisabledSkillOverrides(CATALOG_DISABLED_CLAUDE_SKILLS);
    expect(overrides).toEqual({ "claude-api": "off" });
    expect(buildDisabledSkillOverrides([])).toBeUndefined();
  });
});
