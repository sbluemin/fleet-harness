import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultClaudeChatAccount, defaultClaudeConversationAccount, defaultClaudeConversationEnv, ownedDefaultClaudeTranscript } from "../../features/execution/host/agent/launch-env.js";
import { openAgentRuntime } from "../../features/execution/host/agent/runtime-port.js";

import { AgentChatRegistry, type AgentChatSessionSeed, type CreateChatSdk } from "../../features/execution/host/agent/chat-session.js";
import { chatReplayFromTranscriptLine } from "../../features/execution/host/agent/chat-events.js";
import { probeClaudeAuth } from "../../features/execution/host/agent/claude-auth-status.js";
import type { AgentChatStreamEvent } from "../../features/execution/host/agent/chat-events.js";

function baseSeed(overrides: Partial<AgentChatSessionSeed> = {}): AgentChatSessionSeed {
  return {
    baseUrl: "http://127.0.0.1:9/gateway",
    cwd: "/tmp/workspace",
    claudeConfigDir: "/tmp/claude-home",
    model: "claude-opus-4-6",
    origin: { kind: "fresh" },
    reportActivity: () => true,
    canReportActivity: () => true,
    reportAwaiting: () => {},
    reportBackgroundPending: () => {},
    onProviderSessionUpdate: () => undefined,
    resolveClaudeSession: async () => ({
      sessionId: "sid-auth",
      coordinate: { kind: "new", sessionId: "sid-auth" },
      claudeCodeSystemPrompt: "off",
      sdk: { options: {} },
      pluginEnv: {},
    }) as never,
    ...overrides,
  };
}

describe("commander chat CLI failure classification", () => {
  it("keeps chat_cli_unavailable without overwriting it with chat_turn_failed", async () => {
    const events: AgentChatStreamEvent[] = [];
    const registry = new AgentChatRegistry(vi.fn() as never);
    const session = await registry.ensure("obj-missing", () => baseSeed({
      resolveExecutablePath: async () => { throw new Error("chat_cli_unavailable"); },
    }));
    const unsub = session.subscribe((entry) => { events.push(entry.event); });

    session.send("hello");
    await vi.waitFor(() => {
      expect(events.some((event) => event.kind === "turn-end" && event.ok === false)).toBe(true);
    });

    const errors = events.filter((event): event is Extract<AgentChatStreamEvent, { kind: "error" }> => event.kind === "error");
    expect(errors.map((event) => event.code)).toEqual(["chat_cli_unavailable"]);
    unsub();
    await registry.disposeAll();
  });

  it("emits chat_cli_signed_out when a turn ends with authentication_failed", async () => {
    const events: AgentChatStreamEvent[] = [];
    const queue: Record<string, unknown>[] = [];
    let waiting: ((value: IteratorResult<Record<string, unknown>>) => void) | null = null;
    let closed = false;
    const pushMessage = (msg: Record<string, unknown>) => {
      if (waiting) { const resolve = waiting; waiting = null; resolve({ value: msg, done: false }); }
      else queue.push(msg);
    };
    const endStream = () => {
      closed = true;
      if (waiting) { const resolve = waiting; waiting = null; resolve({ value: undefined, done: true }); }
    };
    const fakeSession = {
      send: () => {
        pushMessage({
          type: "assistant",
          session_id: "sid-auth",
          error: "authentication_failed",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "<synthetic>",
            content: [{ type: "text", text: "Not logged in · Please run /login" }],
          },
        });
        pushMessage({
          type: "result",
          subtype: "success",
          is_error: true,
          session_id: "sid-auth",
          result: "Not logged in · Please run /login",
          errors: ["Not logged in · Please run /login"],
          num_turns: 1,
          duration_ms: 5,
        });
      },
      interrupt: async () => undefined,
      supportedCommands: async () => null,
      supportedAgents: async () => null,
      supportedSkills: async () => null,
      reloadSkills: async () => null,
      setModel: async () => undefined,
      applySessionSettings: async () => undefined,
      getContextUsage: async () => null,
      close: () => { endStream(); },
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
          if (closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise<IteratorResult<Record<string, unknown>>>((resolve) => { waiting = resolve; });
        },
      }),
    };
    const registry = new AgentChatRegistry((async (options: { readonly models: readonly string[] }) => ({
      configDir: "/tmp/claude-home",
      models: options.models,
      startTurn: async () => { throw new Error("unexpected"); },
      openSession: async () => fakeSession,
      dispose: async () => undefined,
    })) as never);
    const session = await registry.ensure("obj-signedout", () => baseSeed({
      resolveExecutablePath: async () => "/fake/claude",
    }));
    const unsub = session.subscribe((entry) => { events.push(entry.event); });

    session.send("hello signed out");
    await vi.waitFor(() => {
      expect(events.some((event) => event.kind === "turn-end")).toBe(true);
    });
    expect(events.filter((event) => event.kind === "error" || event.kind === "turn-end")).toEqual([
      expect.objectContaining({ kind: "turn-end", ok: false }),
      { kind: "error", code: "chat_cli_signed_out" },
    ]);
    // 합성 원문 "Not logged in · Please run /login"은 지휘관 말풍선(text)으로 방출되지 않는다.
    expect(events.filter((event) => event.kind === "text")).toEqual([]);

    unsub();
    await registry.disposeAll();
  });

  it("uses the same default login for an opted-in native chat and its status probe, without moving Console state", async () => {
    const account = { ...userInfo(), uid: 1001 };
    const active = { HOME: account.homedir, USER: account.username, LOGNAME: account.username, CLAUDE_CONFIG_DIR: "/fixture/console/claude",
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "/fixture/console/key", CLAUDE_CODE_OAUTH_TOKEN: "not-an-account-token", FLEET_CONSOLE_DATA_DIR: "/fixture/console",
      CLAUDE_CODE_TMPDIR: "/fixture/console/claude-tmp", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    const opted = { ...active, FLEET_CONSOLE_CLAUDE_PROFILE: "user-default" };
    for (const [key, value] of Object.entries(opted)) vi.stubEnv(key, value);
    try {
      expect(defaultClaudeConversationAccount("opus[1m]", active)).toBeUndefined();
      expect(defaultClaudeConversationAccount("opus[1m]", { ...opted, HOME: "/elsewhere" })).toBeUndefined();
      expect(defaultClaudeConversationAccount("claude-gateway--codex--gpt-5.5", opted)).toBeUndefined();
      expect(defaultClaudeChatAccount("opus[1m]", { source: "chat-mode", transcriptPath: `${account.homedir}/.claude/projects/claimed.jsonl` })).toBeUndefined();
      const selected = defaultClaudeConversationAccount("opus[1m]", opted, () => account);
      expect(selected?.username).toBe(account.username);
      const env = defaultClaudeConversationEnv(opted, selected!);
      let probed: NodeJS.ProcessEnv | undefined;
      const status = await probeClaudeAuth("/fixture/claude", { home: "shared", env, run: async (_bin, _args, childEnv) => {
        probed = childEnv;
        return { stdout: JSON.stringify({ loggedIn: !childEnv.CLAUDE_CONFIG_DIR }) };
      } });
      expect(status).toBe("ready");
      const createSdk = vi.fn<CreateChatSdk>(async () => { throw new Error("Stop before spawning any provider process"); });
      const registry = new AgentChatRegistry(createSdk);
      try {
        const session = await registry.ensure("obj-default-login", () => baseSeed({ defaultClaudeAccount: selected!, claudeConfigDir: active.CLAUDE_CONFIG_DIR }));
        session.send("synthetic");
        await vi.waitFor(() => expect(createSdk).toHaveBeenCalledOnce());
        expect(createSdk).toHaveBeenCalledWith(expect.objectContaining({
          connection: "claude-default", home: { kind: "shared", configDir: path.join(account.homedir, ".claude") },
          env: expect.objectContaining({ HOME: probed?.HOME, USER: probed?.USER, LOGNAME: probed?.LOGNAME, FLEET_CONSOLE_DATA_DIR: active.FLEET_CONSOLE_DATA_DIR }),
          settingSources: [], allowAmbientMcpServers: false, autoMemoryEnabled: false,
        }));
        expect(await session.changeCoordinates("claude-gateway--codex--gpt-6-luna", null)).toMatchObject({ ok: false, error: "coordinates_apply_failed" });
        const sdkEnv = createSdk.mock.lastCall?.[0].env;
        expect(sdkEnv).toBeDefined();
        for (const key of ["CLAUDE_CODE_TMPDIR", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] as const) {
          expect(probed?.[key]).toBe(active[key]);
          expect(sdkEnv?.[key]).toBe(active[key]);
        }
        for (const key of ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "FLEET_CONSOLE_CLAUDE_PROFILE"]) {
          expect(probed?.[key]).toBeUndefined(); expect(sdkEnv?.[key]).toBeUndefined();
        }
        expect(process.env.CLAUDE_CONFIG_DIR).toBe(active.CLAUDE_CONFIG_DIR);
      } finally { await registry.disposeAll(); }
    } finally { vi.unstubAllEnvs(); }
  });

  it.skipIf(userInfo().uid <= 0)("leaves nonresident and Gateway sessions isolated from the opt-in", async () => {
    const user = userInfo();
    const configDir = path.resolve("fixture-instance-config");
    const baseUrl = "http://127.0.0.1:9/gateway";
    for (const [key, value] of Object.entries({ HOME: user.homedir, USER: user.username, LOGNAME: user.username,
      FLEET_CONSOLE_CLAUDE_PROFILE: "user-default", CLAUDE_CONFIG_DIR: configDir })) vi.stubEnv(key, value);
    try {
      for (const [resident, model] of [[false, "opus[1m]"], [true, "claude-gateway--codex--gpt-6-luna"], [true, "opus[1m]"]] as const) {
        const stop = new Error("Stop before spawning any provider process");
        const createSdk = vi.fn<CreateChatSdk>(async () => { throw stop; });
        await expect(openAgentRuntime(baseUrl, { createSdk, resolveExecutablePath: async () => "/fixture/claude" }, {
          model, instructions: "fixture", cwd: configDir, resident, continuation: resident ? "conversation" : "oneshot",
          settlement: "result-required", builtins: [], inputs: { env: { ANTHROPIC_BASE_URL: "https://fixture.invalid" } },
        })).rejects.toThrow(stop.message);
        const options = createSdk.mock.lastCall?.[0];
        if (!resident) {
          expect(options).toMatchObject({ baseUrl, tempRoot: configDir });
          expect(options?.home).toBeUndefined();
        } else if (model.startsWith("claude-gateway")) {
          expect(options).toMatchObject({ baseUrl, home: { kind: "shared", configDir }, settingSources: ["user"] });
        } else {
          expect(options).toMatchObject({ connection: "claude-default", home: { kind: "shared" }, settingSources: [] });
          expect(options?.env).not.toHaveProperty("ANTHROPIC_BASE_URL");
        }
        expect(options?.env).not.toHaveProperty("FLEET_CONSOLE_CLAUDE_PROFILE");
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it.skipIf(process.platform === "win32")("checks only the Console-owned workspace file and rejects links and path coordinates", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "fleet-profile-fixture-")));
    try {
      const account = { ...userInfo(), homedir: root };
      const cwd = path.join(root, "workspace");
      const other = path.join(root, "unrelated");
      const project = path.join(root, ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      await Promise.all([cwd, other, project].map((dir) => mkdir(dir, { recursive: true })));
      const id = randomUUID();
      const own = path.join(project, `${id}.jsonl`);
      const unrelated = path.join(other, `${id}.jsonl`);
      await writeFile(unrelated, "unrelated fixture");
      expect(await ownedDefaultClaudeTranscript(account, cwd, unrelated)).toBeNull();
      expect(await ownedDefaultClaudeTranscript(account, cwd, id)).toBeNull();
      await symlink(unrelated, own);
      expect(await ownedDefaultClaudeTranscript(account, cwd, id)).toBeNull();
      await rm(own);
      await link(unrelated, own);
      expect(await ownedDefaultClaudeTranscript(account, cwd, id)).toBeNull();
      await rm(own);
      await writeFile(own, "owned fixture");
      expect(await ownedDefaultClaudeTranscript(account, cwd, id)).toBe(own);
      expect(await ownedDefaultClaudeTranscript(account, other, id)).toBeNull();

      const openSession = vi.fn(async () => { throw new Error("Stop at SDK handoff"); });
      const registry = new AgentChatRegistry(async () => ({
        configDir: path.join(root, ".claude"), models: ["opus[1m]"], openSession,
        startTurn: async () => { throw new Error("Not a turn fixture"); }, dispose: async () => {},
      }));
      try {
        for (const [key, origin] of [["fresh", { kind: "fresh" }], ["owned", { kind: "resume", transcriptPath: own }]] as const) {
          const session = await registry.ensure(key, () => baseSeed({ cwd, origin, defaultClaudeAccount: account,
            resolveClaudeSession: async () => ({ sdk: { request: { resume: id, permissionMode: "bypassPermissions" } } }) as never,
          }));
          await expect(session.prepare()).rejects.toThrow("Stop at SDK handoff");
        }
        expect(openSession).toHaveBeenNthCalledWith(1, expect.objectContaining({ sessionId: expect.any(String) }));
        expect(openSession).not.toHaveBeenNthCalledWith(1, expect.objectContaining({ resume: id }));
        expect(openSession).toHaveBeenNthCalledWith(2, expect.objectContaining({ resume: id }));
      } finally { await registry.disposeAll(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("replays synthetic authentication_failed assistant lines as chat_cli_signed_out instead of raw text", () => {
    const line = JSON.stringify({
      type: "assistant",
      error: "authentication_failed",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Not logged in · Please run /login" }],
      },
    });
    expect(chatReplayFromTranscriptLine(line).events).toEqual([{ kind: "error", code: "chat_cli_signed_out" }]);
  });

  // 지휘관 채팅 자식(공유 홈)은 두 변수를 상속 그대로 둔다. 판정이 기본 홈 경로라도 명시로 세우면 macOS keychain 항목이
  // 갈려 로그인된 사람을 미로그인으로 본다 — 상속이 없으면 없는 대로, 있으면(Linux/WSL 사용자 지정 홈) 있는 그대로 둔다.
  it("probes the inherited shared home like the Commander chat child, without a temp dir or config-dir overrides", async () => {
    const createConfigDir = vi.fn();
    const removeConfigDir = vi.fn();
    const seen: NodeJS.ProcessEnv[] = [];
    const probe = (env: NodeJS.ProcessEnv) => probeClaudeAuth("/fake/claude", {
      home: "shared",
      env,
      createConfigDir,
      removeConfigDir,
      run: async (_bin, _args, childEnv) => {
        seen.push(childEnv);
        return { stdout: JSON.stringify({ loggedIn: true }) };
      },
    });
    expect(await probe({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "secret" })).toBe("ready");
    expect(await probe({ PATH: "/usr/bin", CLAUDE_CONFIG_DIR: "/home/u/.claude-work" })).toBe("ready");
    expect(createConfigDir).not.toHaveBeenCalled();
    expect(removeConfigDir).not.toHaveBeenCalled();
    expect("CLAUDE_CONFIG_DIR" in seen[0]!).toBe(false);
    expect("CLAUDE_SECURESTORAGE_CONFIG_DIR" in seen[0]!).toBe(false);
    expect(seen[0]?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seen[1]?.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-work");
    expect("CLAUDE_SECURESTORAGE_CONFIG_DIR" in seen[1]!).toBe(false);
  });
});
