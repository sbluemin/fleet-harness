import { describe, expect, it, vi } from "vitest";
import { RuntimeError } from "@fleet-console/agent-runtime/canonical";

import { AgentChatRegistry, type AgentChatSessionSeed } from "../../features/execution/host/agent/chat-session.js";
import { chatReplayFromTranscriptLine } from "../../features/execution/host/agent/chat-events.js";
import type { AgentChatStreamEvent } from "../../features/execution/host/agent/chat-events.js";

function baseSeed(overrides: Partial<AgentChatSessionSeed> = {}): AgentChatSessionSeed {
  return {
    cwd: "/tmp/workspace",
    model: "claude-opus-4-6",
    runtimes: { homes: { resolve: async () => ({ home: "/tmp/claude-home" }), revision: () => 0 } as never },
    reportActivity: () => true,
    canReportActivity: () => true,
    reportAwaiting: () => {},
    reportBackgroundPending: () => {},
    resolveClaudeSession: async () => ({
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
    expect(events.find((event) => event.kind === "turn-end")).toMatchObject({ failure: { error: "chat_cli_unavailable" } });
    unsub();
    await registry.disposeAll();
  });

  it("names a runtime refusal of the chosen model or account instead of a generic turn failure", async () => {
    // 고른 Codex 모델·강도·속도를 그 계정이 받지 않거나 계정 홈에 로그인이 없으면 세션이 열리지 않는다 — 사람이 고칠 수 있는 사유다.
    for (const [refusal, code] of [
      [new RuntimeError("unsupported", "This Codex model does not support the selected reasoning effort."), "chat_model_unsupported"],
      [new RuntimeError("authentication-required", "Sign in to Codex to continue."), "chat_cli_signed_out"],
      [new RuntimeError("busy", "A Claude turn is already running"), "chat_turn_failed"],
    ] as const) {
      const events: AgentChatStreamEvent[] = [];
      const registry = new AgentChatRegistry(vi.fn() as never);
      const session = await registry.ensure("obj-refused", () => baseSeed({
        model: "codex--gpt-6.2-sol",
        runtimes: { stdio: {} as never, homes: { resolve: async () => { throw refusal; }, revision: () => 0 } as never },
      }));
      const unsub = session.subscribe((entry) => { events.push(entry.event); });
      session.send("hello");
      await vi.waitFor(() => expect(events.some((event) => event.kind === "turn-end")).toBe(true));
      expect(events.filter((event) => event.kind === "error").map((event) => (event as { code: string }).code)).toEqual([code]);
      expect(events.find((event) => event.kind === "turn-end")).toMatchObject({ ok: false, failure: { error_details: refusal.message } });
      unsub();
      await registry.disposeAll();
    }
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
});
