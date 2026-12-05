import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { findGatewayModel } from "@fleet-console/ai-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FLEET_PLUGIN_NAME } from "@fleet-console/ai-gateway";
import { GATEWAY_DISABLED_CLAUDE_SKILLS, getAgentCliIds, getAgentCliMetadata, parseAgentCliId, buildDisabledSkillOverrides, injectAgentCliProfile, prepareClaudeSession, resolveAgentCliProfile, type AgentCliProfile } from "@fleet-console/agent-runtime/fleet";
import { buildClaudeGatewayArgs } from "../../foundation/agent-runtime/src/fleet/agent-cli/builders/claude.js";
import type { AgentCliInjectionContext } from "../../foundation/agent-runtime/src/fleet/agent-cli/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});


describe("claude-gateway profile", () => {
  it("is the only published Agent CLI and normalizes exact retired aliases", () => {
    expect(getAgentCliIds()).toEqual(["claude"]);
    expect(getAgentCliMetadata()).toEqual([{ id: "claude", label: "Claude" }]);
    expect(parseAgentCliId("claude")).toBe("claude");
    expect(parseAgentCliId("claude-native")).toBe("claude");
    expect(parseAgentCliId("claude-gateway")).toBe("claude");
    expect(() => parseAgentCliId("claude-native-extra")).toThrow(/Unsupported agent CLI/);
  });

  it("uses Claude Code while preserving inherited Anthropic credentials for built-in models", async () => {
    const profile = await resolveAgentCliProfile({
      ANTHROPIC_API_KEY: "api-secret",
      ANTHROPIC_AUTH_TOKEN: "bearer-secret",
      CLAUDE_BIN: process.execPath,
      KEEP_ME: "yes",
    }, "/tmp", {
      cliId: "claude",
      model: "claude-gateway--xai--grok-4.7",
      effort: "xhigh",
    });

    expect(profile).toMatchObject({
      args: ["--model", "claude-gateway--xai--grok-4.7", "--effort", "xhigh"],
      bin: process.execPath,
      id: "claude",
      label: "Claude",
      renameCommand: "/rename",
    });
    expect(profile.env).toMatchObject({
      ANTHROPIC_API_KEY: "api-secret",
      ANTHROPIC_AUTH_TOKEN: "bearer-secret",
      KEEP_ME: "yes",
      CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1",
    });
  });

  it("keeps an explicit Claude subagent depth override", async () => {
    const profile = await resolveAgentCliProfile({ CLAUDE_BIN: process.execPath, CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "0" }, "/tmp", { cliId: "claude" });
    expect(profile.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBe("0");
  });

});

describe("claude-gateway argument composition", () => {

  it("launches Claude Code with the permission gate skipped", async () => {
    const root = createTempRoot("fleet-admiral-gateway-permission-bypass-");
    const profile = baseProfile("claude", { args: [], cwd: root, env: { HOME: root } });
    const injected = await injectAgentCliProfile(profile, baseInjectOptions(root));

    try {
      expect(injected.args).toContain("--dangerously-skip-permissions");
      expect(injected.args).not.toContain("--permission-mode");
    } finally {
      injected.cleanup?.();
    }
  });

  it("carries disabled tools on both surfaces", async () => {
    const root = createTempRoot("fleet-admiral-gateway-agent-optout-");
    const profile = baseProfile("claude", { args: [], cwd: root, env: { HOME: root } });
    const injected = await injectAgentCliProfile(profile, baseInjectOptions(root, {
      additionalDirectories: [path.join(root, "project a"), path.join(root, "project-b")],
      claudeCodeDisabledTools: ["AskUserQuestion"],
    }));

    try {
      // argv: `--settings`의 permissions.deny — 스킬 억제와 같은 JSON에 함께 실린다.
      const settings = JSON.parse(injected.args[injected.args.indexOf("--settings") + 1] ?? "{}") as {
        readonly permissions?: { readonly deny?: readonly string[] };
        readonly skillOverrides?: Record<string, string>;
      };
      expect(settings.permissions?.deny).toEqual(["AskUserQuestion"]);
      const added = injected.args.flatMap((arg, index) => arg === "--add-dir" ? [injected.args[index + 1]] : []);
      expect(added).toEqual([path.join(root, "project a"), path.join(root, "project-b")]);
      expect(settings.skillOverrides).toBeDefined();
    } finally {
      injected.cleanup?.();
    }

    // SDK: 같은 규칙이 disallowedTools로 나온다 — 한 세션의 두 얼굴이 같은 정책을 받는다.
    const session = await prepareClaudeSession({
      cliId: "claude",
      cwd: root,
      origin: { kind: "new" },
      claudeCodeDisabledTools: ["AskUserQuestion"],
    });
    expect(session.sdk.request.disallowedTools).toEqual(["AskUserQuestion"]);

    // 비활성 도구가 없으면 규칙 키 자체가 실리지 않는다.
    const untouched = await prepareClaudeSession({ cliId: "claude", cwd: root, origin: { kind: "new" } });
    expect(untouched.sdk.request).not.toHaveProperty("disallowedTools");
    expect(untouched.sdk.options.disableBundledSkills).toBe(true);
    expect(untouched.sdk.options.skillOverrides).toEqual({ "plugin-authoring": "off" });
  });

  /**
   * 한 스위치가 두 표면에서 같은 세션을 만드는지 본다.
   *
   * 두 표면의 표현이 서로 뒤집혀 있어 사상이 갈리기 쉽다: CLI는 기본 프롬프트를 쓸 때 아무
   * 플래그도 싣지 않고, SDK는 그때 `preset`을 실어야 한다(생략은 최소 프롬프트다). 실제로
   * 한 번 갈려서, Chat은 사용자가 기본 프롬프트를 껐을 때 빈 `replace`를 보내 vendor가
   * 턴마다 `TypeError`로 거절했고 화면에는 원인 없는 실패만 남았다.
   */
  it("maps the base system prompt switch onto argv and the SDK projection alike", async () => {
    const root = createTempRoot("fleet-admiral-gateway-system-prompt-");
    const profile = baseProfile("claude", { args: [], cwd: root, env: { HOME: root } });

    // 기본 프롬프트만: argv는 아무 플래그도 싣지 않고, SDK는 preset을 명시한다.
    const preset = await injectAgentCliProfile(profile, baseInjectOptions(root, { claudeCodeSystemPrompt: "on" }));
    try {
      expect(preset.args).not.toContain("--system-prompt");
      expect(preset.args).not.toContain("--append-system-prompt-file");
      expect(preset.session.sdk.request.systemPrompt).toEqual({ mode: "preset" });
    } finally {
      preset.cleanup?.();
    }

    // 끔: argv는 빈 본문으로 기본 프롬프트를 대체하고, SDK는 빈 본문을 실을 수 없어 생략이 그 자리다.
    const cleared = await injectAgentCliProfile(profile, baseInjectOptions(root, { claudeCodeSystemPrompt: "off" }));
    try {
      expect(cleared.args[cleared.args.indexOf("--system-prompt") + 1]).toBe("");
      expect(cleared.session.sdk.request).not.toHaveProperty("systemPrompt");
    } finally {
      cleared.cleanup?.();
    }
  });
});

describe("claude-gateway disabled skills", () => {
  it("turns the built-in claude-api skill off through --settings", async () => {
    const root = createTempRoot("fleet-admiral-gateway-skills-");
    const profile = baseProfile("claude", {
      args: [],
      cwd: root,
      env: { HOME: root },
    });

    const injected = await injectAgentCliProfile(profile, baseInjectOptions(root));

    const settingsIndex = injected.args.indexOf("--settings");
    expect(settingsIndex).toBeGreaterThanOrEqual(0);
    const settingsJson = injected.args[settingsIndex + 1];
    expect(typeof settingsJson).toBe("string");
    const settings = JSON.parse(settingsJson as string) as {
      skillOverrides?: Record<string, string>;
    };
    expect(settings.skillOverrides).toEqual({ "claude-api": "off" });
    // `off`만 목록과 슬래시 호출 양쪽에서 감춘다. name-only/user-invocable-only는
    // 서브에이전트에게 이름이 남거나 모델 목록에 그대로 실린다.
    for (const override of Object.values(settings.skillOverrides ?? {})) {
      expect(override).toBe("off");
    }
    // 이 설정은 Fleet이 강제하는 키만 실어야 한다. 사용자·프로젝트 설정을 이 자리에서
    // 덮으면 flag 소스가 가장 세서 되돌릴 방법이 없다.
    expect(Object.keys(settings)).toEqual(["skillOverrides"]);

    injected.cleanup?.();
  });
});

function requireGatewayModel(id: string) {
  const model = findGatewayModel(id);
  if (!model) throw new Error(`missing gateway model fixture: ${id}`);
  return model;
}

function createTempRoot(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(root);
  return root;
}

function baseProfile(
  id: AgentCliProfile["id"],
  options: {
    readonly args: readonly string[];
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
  },
): AgentCliProfile {
  return {
    args: options.args,
    bin: id,
    cwd: options.cwd,
    env: options.env,
    id,
    label: id,
    terminalName: "xterm-256color",
  };
}

function baseInjectOptions(
  root: string,
  overrides: {
    readonly claudeCodeSystemPrompt?: "on" | "off";
    readonly additionalDirectories?: readonly string[];
    readonly claudeCodeDisabledTools?: readonly string[];
  } = {},
): Parameters<typeof injectAgentCliProfile>[1] {
  return {
    ...(overrides.claudeCodeSystemPrompt ? { claudeCodeSystemPrompt: overrides.claudeCodeSystemPrompt } : {}),
    ...(overrides.additionalDirectories ? { additionalDirectories: overrides.additionalDirectories } : {}),
    ...(overrides.claudeCodeDisabledTools ? { claudeCodeDisabledTools: overrides.claudeCodeDisabledTools } : {}),
    dedicatedMcpSession: {
      async getEndpoint() {
        return { servers: [{ name: "fleet", url: "http://127.0.0.1:48123/mcp" }] };
      },
      issueSessionToken() {
        return [{ name: "fleet", token: "token-123" }];
      },
      releaseSessionToken() {},
    },
  };
}
