import { describe, expect, it } from "vitest";

import { claudeGatewayLaunchEnv, claudeGatewayModelCache } from "../../foundation/agent-runtime/src/claude/launch-env.js";

describe("Claude SDK gateway launch environment", () => {
  it("sets isolated config dir and clears keychain suffix while stripping conflicting auth and model env", () => {
    const env = claudeGatewayLaunchEnv({
      ANTHROPIC_AUTH_TOKEN: "stale-token",
      ANTHROPIC_API_KEY: "stale-key",
      ANTHROPIC_MODEL: "stale-model",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000",
      KEEP_ME: "yes",
    }, {
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      configDir: "/tmp/fleet-isolated-claude",
      homeKind: "isolated",
    });

    expect(env).toMatchObject({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:4310/api/v1/ai-gateway",
      CLAUDE_CONFIG_DIR: "/tmp/fleet-isolated-claude",
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "",
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
      ENABLE_TOOL_SEARCH: "true",
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1",
      KEEP_ME: "yes",
    });
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_MODEL).toBeUndefined();
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
  });

  it("leaves inherited keychain config env untouched for shared native Claude home and preserves explicit spawn depth", () => {
    const env = claudeGatewayLaunchEnv({
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "0",
      HOME: "/Users/example",
    }, {
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      configDir: "/Users/example/.claude",
      homeKind: "shared",
    });

    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBeUndefined();
    expect(env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBe("0");
    expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4310/api/v1/ai-gateway");
  });

  it("builds the gateway model discovery cache filtered to Claude/Anthropic-prefixed ids", () => {
    const cache = claudeGatewayModelCache({
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      fetchedAt: 1_700_000_000_000,
      models: [
        { id: "claude-gateway--codex--gpt-6.2-sol[1m]", display_name: "GPT 6.2 Sol" },
        { id: "anthropic-custom", display_name: "Anthropic Custom" },
        { id: "non-claude-model", display_name: "Filtered" },
      ],
    });

    expect(cache).toEqual({
      baseUrl: "http://127.0.0.1:4310/api/v1/ai-gateway",
      fetchedAt: 1_700_000_000_000,
      models: [
        { id: "claude-gateway--codex--gpt-6.2-sol[1m]", display_name: "GPT 6.2 Sol" },
        { id: "anthropic-custom", display_name: "Anthropic Custom" },
      ],
    });
  });
});
