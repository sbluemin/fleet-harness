import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SSE_KEEPALIVE_INTERVAL_MS } from "../../core/host/transport/http-infra.js";
import { writeAgentSessionEvents } from "../../features/execution/host/agent/observability-routes.js";
import { createConsoleObservabilityStore } from "../../features/execution/host/agent/observability-store.js";
import { createWorkspaceContextTracker, projectWorkspace } from "../../features/execution/host/agent/workspace-context.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("agent observability DTO boundary", () => {
  it("does not expose cwd, provider session, transcript, or token material in browser session DTOs", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-agent-store-"));
    tempDirs.push(cwd);
    const store = createConsoleObservabilityStore({
      canonicalizeTheaterPath: (value) => fs.realpathSync.native(value),
      workspaceHash: () => "theater-a",
    });

    const session = store.injectDormantObjective({
      sessionId: "session-a",
      theaterId: "theater-a",
      cwd,
      createdAt: 1_000,
      session: {
        harness: "claude-code",
        id: "provider-session-secret",
        transcriptPath: "/secret/transcript.jsonl",
        source: "startup",
        capturedAt: "2026-06-16T00:00:00.000Z",
      },
    });
    const serialized = JSON.stringify({ session, sessions: store.listSessions() });

    expect(session.resumeAvailable).toBe(true);
    expect(session).not.toHaveProperty("terminalSessionId");
    expect(serialized).not.toContain("terminalSessionId");
    expect(serialized).not.toContain(cwd);
    expect(serialized).not.toContain("provider-session-secret");
    expect(serialized).not.toContain("transcript");
    expect(serialized).not.toContain("providerSession");
    expect(serialized).not.toContain("token");
  });

  it("keeps shared HEAD changes live until the last session leaves and releases all watches at shutdown", async () => {
    vi.useFakeTimers();
    const root = path.resolve("theater");
    const head = path.join(root, ".git", "HEAD");
    const watchers = new Map<string, () => void>();
    const changes: string[] = [];
    let branch = "canary";
    const tracker = createWorkspaceContextTracker({
      resolveSessionTheaterPath: () => root,
      onChange: (id, workspace) => changes.push(`${id}:${workspace?.folder}:${workspace?.branch}`),
      readGit: async (args) => args.includes("--git-path") ? head : branch,
      watch: (target, notify) => {
        // 같은 HEAD에 두 번째 감시를 열 수 없는 환경에서도 모든 구독자가 갱신되어야 한다.
        if (watchers.has(target)) return null;
        watchers.set(target, notify);
        return { current: () => watchers.get(target) === notify, close: () => { watchers.delete(target); } };
      },
    });
    try {
      tracker.observe("a", "t", path.join(root, "one"));
      tracker.observe("b", "t", path.join(root, "two"));
      await vi.runAllTimersAsync();
      changes.length = 0;
      branch = "topic";
      watchers.get(head)!();
      await vi.runAllTimersAsync();
      expect(changes.sort()).toEqual(["a:one:topic", "b:two:topic"]);
      changes.length = 0;
      branch = "next";
      watchers.get(head)!();
      tracker.forget("a");
      await vi.runAllTimersAsync();
      expect(changes).toEqual(["b:two:next"]);
      expect(watchers.has(head)).toBe(true);
      // 감시가 끊긴 뒤 새 구독이 오면 남아 있던 세션도 새 감시에서 다시 갱신된다.
      watchers.delete(head);
      tracker.observe("c", "t", path.join(root, "three"));
      await vi.runAllTimersAsync();
      changes.length = 0;
      branch = "recovered";
      watchers.get(head)!();
      await vi.runAllTimersAsync();
      expect(changes.sort()).toEqual(["b:two:recovered", "c:three:recovered"]);
      tracker.dispose();
      expect(watchers.size).toBe(0);
    } finally {
      tracker.dispose();
      vi.useRealTimers();
    }
  });

  it("projects the Objective location as Theater-relative folder and branch, never an absolute path", () => {
    const root = path.join(os.tmpdir(), "fleet-theater-root");
    expect(projectWorkspace({ cwd: root, theaterRoot: root, branch: "canary" })).toEqual({ folder: null, outside: false, branch: "canary" });
    expect(projectWorkspace({ cwd: path.join(root, "runtime", "fleet-console"), theaterRoot: root, branch: "canary" }))
      .toEqual({ folder: "runtime/fleet-console", outside: false, branch: "canary" });
    // Theater 밖은 basename 하나만 남는다 — 사용자의 다른 디렉터리 구조가 브라우저로 새지 않는다.
    const outside = projectWorkspace({ cwd: path.join(os.tmpdir(), "elsewhere", "secret-project"), theaterRoot: root, branch: null });
    expect(outside).toEqual({ folder: "secret-project", outside: true, branch: null });
    expect(JSON.stringify(outside)).not.toContain(os.tmpdir());

    const store = createConsoleObservabilityStore({ workspaceHash: () => "theater-a" });
    store.createPendingSession({ sessionId: "session-a", cwd: path.join(root, "runtime"), cliId: "claude", createdAt: 1_000 });
    expect(store.getSessionInfo("session-a")).not.toHaveProperty("workspace");
    expect(store.getSessionInfo("session-a")).not.toHaveProperty("terminalSessionId");
    const withWorkspace = store.setSessionWorkspace("session-a", { folder: "runtime", outside: false, branch: "canary" });
    expect(withWorkspace).toMatchObject({ workspace: { folder: "runtime", branch: "canary" } });
    expect(JSON.stringify(withWorkspace)).not.toContain(root);
    // 옵트인을 끄면 축이 DTO에서 사라진다 — 꺼진 Console은 위치를 말하지 않는다.
    expect(store.setSessionWorkspace("session-a", null)).not.toHaveProperty("workspace");
  });
});



describe("agent activity observability state", () => {
  function createStore() {
    const store = createConsoleObservabilityStore({ workspaceHash: () => "theater-a" });
    store.createPendingSession({ sessionId: "session-a", cwd: "/workspace/project", cliId: "claude", createdAt: 1_000 });
    return store;
  }

  it("tracks chat session activation, generation, turn step, attention, and dormant resume metadata", () => {
    const store = createStore();
    const pending = store.getSessionInfo("session-a")!;
    expect(pending.generation).toBeTruthy();
    expect(pending).not.toHaveProperty("terminalSessionId");

    const active = store.setSessionChatActive("session-a", true);
    expect(active).toMatchObject({ status: "registered", chatActive: true, generation: pending.generation });
    expect(store.setSessionChatWorking("session-a", true)).toMatchObject({ modelActivity: "working" });
    expect(store.setSessionChatStep("session-a", "read", "routes.ts")).toMatchObject({ step: "read", stepDetail: "routes.ts" });
    expect(store.setSessionChatAwaiting("session-a", true)).toMatchObject({ attentionPending: true });
    // 턴 종료는 대기와 단계를 함께 비운다.
    const ended = store.setSessionChatWorking("session-a", false);
    expect(ended).toMatchObject({ modelActivity: "not-working" });
    expect(ended).not.toHaveProperty("attentionPending");
    expect(ended).not.toHaveProperty("step");

    store.updateSessionProviderSession("session-a", {
      harness: "claude-code",
      id: "provider-session",
      capturedAt: "2026-07-25T00:00:00.000Z",
    });
    const dormant = store.setSessionChatActive("session-a", false);
    expect(dormant).toMatchObject({ status: "dormant", resumeAvailable: true });
    expect(dormant).not.toHaveProperty("generation");
    expect(dormant).not.toHaveProperty("chatActive");
  });

  it("emits named heartbeat events every 30s on /api/v1/agent/events and stops writing after close", () => {
    vi.useFakeTimers();
    try {
      const store = createStore();
      const openStream = () => {
        const req = new EventEmitter();
        const res = new EventEmitter() as EventEmitter & {
          writableEnded: boolean;
          destroyed: boolean;
          timeoutMs: number | null;
          status: number;
          headers: Record<string, string>;
          chunks: string[];
          writeHead: (status: number, headers: Record<string, string>) => void;
          write: (chunk: string) => boolean;
          setTimeout: (ms: number) => void;
        };
        res.writableEnded = false;
        res.destroyed = false;
        res.timeoutMs = null;
        res.status = 0;
        res.headers = {};
        res.chunks = [];
        res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
        res.write = (chunk) => { res.chunks.push(chunk); return true; };
        res.setTimeout = (ms) => { res.timeoutMs = ms; };
        writeAgentSessionEvents(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse, store);
        return { req, res };
      };

      const { req, res } = openStream();
      expect(res.status).toBe(200);
      expect(res.headers["Content-Type"]).toBe("text/event-stream");
      expect(res.headers["Cache-Control"]).toBe("no-store");
      expect(res.timeoutMs).toBe(0);
      expect(res.chunks).toEqual([": connected\n\n"]);

      vi.advanceTimersByTime(SSE_KEEPALIVE_INTERVAL_MS);
      expect(res.chunks.join("")).toContain("event: heartbeat\ndata: {}\n\n");
      expect(res.chunks.join("")).not.toContain(": keepalive");

      const session = store.getSessionInfo("session-a")!;
      store.notifySessionUpdated(session);
      store.notifySessionAttention(session, "permission_prompt");
      const output = res.chunks.join("");
      expect(output).toContain("event: session:updated\n");
      expect(output).toContain("event: session:attention\n");

      const countBeforeClose = res.chunks.length;
      req.emit("close");
      vi.advanceTimersByTime(SSE_KEEPALIVE_INTERVAL_MS * 2);
      store.notifySessionUpdated(session);
      expect(res.chunks.length).toBe(countBeforeClose);

      // Closing through res (e.g. socket drop) must also clear timer and unsubscribe.
      const second = openStream();
      const secondCountBeforeClose = second.res.chunks.length;
      second.res.emit("close");
      vi.advanceTimersByTime(SSE_KEEPALIVE_INTERVAL_MS * 2);
      store.notifySessionUpdated(session);
      expect(second.res.chunks.length).toBe(secondCountBeforeClose);
    } finally {
      vi.useRealTimers();
    }
  });
});
