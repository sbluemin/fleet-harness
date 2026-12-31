import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, promises as nodeFs, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";

import { chatReplayFromTranscriptLine } from "../../features/execution/host/agent/chat-events.js";
import { AgentChatRegistry, type AgentChatSessionSeed } from "../../features/execution/host/agent/chat-session.js";
import { createCliSessionStore, DEFAULT_CLI_RESUME_POLICY, evaluateResumeCandidate, sameAccountKey } from "../../features/execution/host/agent/cli-session-store.js";
import { claudeProjectKey } from "@fleet-console/agent-runtime/claude";
import { createTranscriptReplayer, readTranscriptHistory } from "../../features/execution/host/agent/chat-history/legacy.js";
import { createChatHistoryStore, type ChatHistory } from "../../features/execution/host/agent/chat-history/index.js";
import type { RuntimeHosts } from "../../features/execution/host/agent/runtime-port.js";
import type { AgentChatJournalEvent, AgentChatStreamEvent } from "../../features/execution/host/agent/chat-events.js";

const CHAT_SESSION_VECTORS = JSON.parse(
  readFileSync(
    new URL("../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-session-journals.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly chatBornLive: readonly AgentChatJournalEvent[];
  readonly chatBornRestored: readonly AgentChatJournalEvent[];
  readonly workflowActualModel: readonly AgentChatJournalEvent[];
  readonly workflowHugeTranscript: readonly AgentChatJournalEvent[];
  readonly workflowWide: readonly AgentChatJournalEvent[];
  readonly compactionMidLate: readonly AgentChatJournalEvent[];
  readonly compactionMidWatching: readonly AgentChatJournalEvent[];
  readonly compactionBoundariesLive: readonly AgentChatJournalEvent[];
  readonly compactionBoundariesLate: readonly AgentChatJournalEvent[];
  readonly acpReplayTools: readonly AgentChatJournalEvent[];
};

const FIXED_VECTOR_CLOCK = 1_800_000_000_000;

function normalizeJournalForVector(
  entries: readonly AgentChatJournalEvent[],
  windowStart: number,
  windowEnd: number,
): readonly AgentChatJournalEvent[] {
  const pin = (ms: number | undefined): number | undefined =>
    ms !== undefined && ms >= windowStart && ms <= windowEnd ? FIXED_VECTOR_CLOCK : ms;
  return entries.map((entry) => {
    const ev = entry.event as Record<string, unknown>;
    const event = typeof ev.at === "number" ? { ...ev, at: pin(ev.at) } : ev;
    return {
      seq: entry.seq,
      ...(entry.at !== undefined ? { at: pin(entry.at) } : {}),
      event,
    } as AgentChatJournalEvent;
  });
}

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

/** 원 세션 트랜스크립트 픽스처 — <홈>/projects/<인코딩 cwd>/<sid>.jsonl 모양 그대로. */
function writeTranscript(sessionId: string, lines: readonly unknown[]): string {
  const root = tempDir("chat-origin-");
  const projectDir = path.join(root, "projects", "-tmp-workspace");
  mkdirSync(projectDir, { recursive: true });
  const transcriptPath = path.join(projectDir, `${sessionId}.jsonl`);
  writeFileSync(transcriptPath, lines.map((line) => JSON.stringify(line)).join("\n"));
  return transcriptPath;
}

/** 트랜스크립트가 앉은 Claude 홈. `<홈>/projects/<프로젝트>/<sid>.jsonl`을 세 번 되짚는다. */
function homeOf(transcriptPath: string): string {
  return path.dirname(path.dirname(path.dirname(transcriptPath)));
}

type FakeTurn = {
  readonly messages: readonly Record<string, unknown>[];
  readonly failAfter?: number;
  /** 이 턴이 시작할 때 자식이 돌려줄 문맥 내역. 없으면 답하지 않는 자식이다. */
  readonly context?: unknown;
  /**
   * 이 턴이 **닫힌 뒤** 자식이 돌려줄 문맥 내역. 부재는 시작 값 그대로다.
   *
   * 실물이 그렇게 답한다(실측 2026-08-17): 턴이 끝난 뒤의 요청도 거절되지 않고, 방금 끝난 턴을
   * 포함한 값이 온다. 그것을 재현하지 않으면 턴후 스냅숏 경로가 답 없는 자식 위에서 조용히
   * 초록으로 지나간다.
   */
  readonly contextAfter?: unknown;
};

/**
 * 실 세션처럼 **close 전까지 끝나지 않는** 스트림 하나를 흉내 낸다.
 *
 * 턴 스크립트는 그대로 유지하되 소비 시점이 바뀐다: 세션은 한 번 열리고, `send()`가 불릴 때마다
 * 다음 스크립트의 메시지가 그 스트림으로 흘러든다 — 자식 하나가 여러 턴을 사는 실제 모양이다.
 */
type FakeCatalog = {
  readonly commands: readonly { readonly name: string; readonly description: string; readonly argumentHint: string; readonly aliases: readonly string[] }[];
  readonly agents: readonly { readonly name: string; readonly description: string; readonly model: string | null }[];
  readonly skills?: readonly { readonly name: string; readonly description: string; readonly argumentHint: string; readonly aliases: readonly string[] }[];
  /** 이 축이 몇 번째 요청까지 "못 물었다"(`null`)로 답하는가. 일시적 실패를 재현한다. */
  readonly failCommandsFor?: number;
};

function fakeSession(turns: FakeTurn[], hooks: { readonly onSend?: (text: string, options?: { readonly messageId?: string }) => void; readonly onInterrupt?: () => void; readonly onStopTask?: (taskId: string) => void; readonly onControl?: (control: string) => Promise<void> | void; readonly catalog?: FakeCatalog } = {}) {
  const queue: Record<string, unknown>[] = [];
  let waiting: (() => void) | null = null;
  let closed = false;
  let failing = false;
  const wake = (): void => {
    const resume = waiting;
    waiting = null;
    resume?.();
  };
  let lastConsumed: FakeTurn | null = null;
  let commandAttempts = 0;
  return {
    send(text: string, options?: { readonly messageId?: string }): void {
      hooks.onSend?.(text, options);
      const script = turns.shift() ?? { messages: [] };
      lastConsumed = script;
      const upTo = script.failAfter ?? script.messages.length;
      queue.push(...script.messages.slice(0, upTo));
      if (script.failAfter !== undefined) failing = true;
      wake();
    },
    /** 자식이 스스로 내는 프레임 — 백그라운드 완료로 모델이 다시 깨어난 자리를 재현한다. */
    emit(...messages: Record<string, unknown>[]): void {
      queue.push(...messages);
      wake();
    },
    interrupt: async (): Promise<void> => { hooks.onInterrupt?.(); },
    stopTask: async (taskId: string): Promise<void> => { hooks.onStopTask?.(taskId); },
    backgroundTasks: async (): Promise<boolean> => true,
    /**
     * 카탈로그는 세션이 열린 직후 한 번 읽힌다. `null`은 "못 물었다"이고 빈 배열은 "물었는데
     * 없다"이므로, 답하지 않는 자식을 재현하려면 `hooks.catalog`를 주지 않으면 된다.
     */
    supportedCommands: async () => {
      // 계약상 `null`은 "못 물었다"다. 그 응답이 몇 번 이어지는지를 대본이 정한다.
      if (hooks.catalog?.failCommandsFor !== undefined && commandAttempts++ < hooks.catalog.failCommandsFor) return null;
      return hooks.catalog?.commands ?? null;
    },
    supportedAgents: async () => hooks.catalog?.agents ?? null,
    /** 스킬 이름의 주 출처. 실물은 첫 턴 전에도 답한다 — init을 기다리지 않는다. */
    supportedSkills: async () => hooks.catalog?.skills ?? null,
    reloadSkills: async () => hooks.catalog?.skills ?? null,
    setModel: async (model: string): Promise<void> => { await hooks.onControl?.(`model:${model}`); },
    applySessionSettings: async (settings: { readonly effort?: string | null }): Promise<void> => {
      await hooks.onControl?.(`settings:${settings.effort ?? "default"}`);
    },
    /**
     * 실물은 턴 경계 **양쪽**에서 답한다(실측). 아직 아무것도 보내지 않았으면 다음 턴의 시작
     * 값이고, 한 번이라도 보낸 뒤에는 방금 소비한 턴의 종료 값이다 — 다음 턴의 시작 값 또한
     * 그것과 같은 순간이므로 같은 답이 옳다.
     */
    getContextUsage: async () => {
      if (lastConsumed === null) return turns[0]?.context ?? null;
      return lastConsumed.contextAfter ?? lastConsumed.context ?? null;
    },
    close(): void {
      closed = true;
      wake();
    },
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Record<string, unknown>>> {
          for (;;) {
            const next = queue.shift();
            if (next !== undefined) return { done: false, value: next };
            if (failing) {
              failing = false;
              throw new Error("provider exploded");
            }
            if (closed) return { done: true, value: undefined };
            await new Promise<void>((resolve) => { waiting = resolve; });
          }
        },
      };
    },
  };
}

/**
 * `cliSessionId`를 주면 자식이 첫 말에 앞서 init 프레임으로 그 CLI 세션 id를 알린다 — Claude 런타임은 그 id로
 * 이 세션의 부산물 폴더(서브에이전트 전사록)를 호스트에 알린다. Fleet은 그 id를 저장하거나 이어 가지 않는다.
 */
function createFakeSdkFactory(turns: FakeTurn[], catalog?: FakeCatalog, options: { readonly cliSessionId?: string } = {}) {
  const configDir = tempDir("chat-sdk-");
  const sends: string[] = [];
  // 실 SDK와 같이 슬롯은 하나다. `close()`가 불려야 자리가 돌아오며, 그전의 openSession은
  // 거절된다 — 스트림이 끝난 것과 슬롯이 반납된 것은 다른 사건이다.
  let occupied = false;
  let live: ReturnType<typeof fakeSession> | null = null;
  const openSession = vi.fn(async (_request: unknown) => {
    if (occupied) throw new Error("A turn or session is already running on this instance.");
    occupied = true;
    let announced = false;
    const session = fakeSession(turns, { onSend: (text) => {
      sends.push(text);
      if (options.cliSessionId && !announced) {
        announced = true;
        const first = turns[0];
        if (first) turns[0] = { ...first, messages: [{ type: "system", subtype: "init", session_id: options.cliSessionId }, ...first.messages] };
      }
    }, ...(catalog ? { catalog } : {}) });
    live = session;
    return {
      ...session,
      close: () => {
        occupied = false;
        session.close();
      },
    };
  });
  const dispose = vi.fn(async () => { occupied = false; });
  const factory = vi.fn(async (options: { readonly models: readonly string[] }) => ({
    configDir,
    models: options.models,
    startTurn: async () => { throw new Error("Chat Mode must run on a session, not a single turn."); },
    openSession,
    dispose,
  }));
  return { factory: factory as never, openSession, sends, dispose, configDir, liveSession: () => live };
}

/**
 * 공급자별 계정 홈과 그 판의 대역. 판을 올리면 그 공급자의 계정이 바뀐 것이다 — 채팅은 다음 턴 전에 새 CLI 세션을 연다.
 */
function fakeHomes(configDir: string) {
  const revisions: Record<string, number> = {};
  const homes = {
    resolve: async (_provider: string) => ({ home: configDir }),
    revision: (provider: string) => revisions[provider] ?? 0,
    bump: (provider: string) => { revisions[provider] = (revisions[provider] ?? 0) + 1; },
  };
  return homes;
}

function runtimesFor(configDir: string, homes = fakeHomes(configDir)): RuntimeHosts {
  return { homes: homes as unknown as NonNullable<RuntimeHosts["homes"]> };
}

/**
 * Fleet 대화 기록의 대역. 재생은 받은 이벤트를 그대로 돌려주고, 라이브 이벤트·세션 경계를 받아 적는다.
 */
function fakeHistory(past: readonly { readonly event: AgentChatStreamEvent; readonly at: number }[] = []) {
  const appended: AgentChatStreamEvent[] = [];
  const boundaries: { readonly reason: string; readonly model: string }[] = [];
  const history: ChatHistory = {
    replay: async (sink) => {
      for (const entry of past) sink(entry.event, entry.at);
      return { turns: past.filter((entry) => entry.event.kind === "dispatch").length };
    },
    append: (event) => { appended.push(event); },
    boundary: (info) => { boundaries.push({ reason: info.reason, model: info.model }); },
    page: async () => ({ entries: [], nextCursor: null, truncated: false }),
    flush: async () => {},
  } as ChatHistory;
  return { history, appended, boundaries };
}

/**
 * 실제 Fleet 대화 기록 — 이관 전 Objective이 남긴 전사록을 읽기 전용 과거로 싣는다. 세션은 그 대화를 이어 가지 않는다.
 */
function legacyHistory(objectiveId: string, transcriptPath: string): ChatHistory {
  const consoleDataDir = tempDir("chat-history-data-");
  // 대화 기록은 Objective 폴더를 만들지 않는다 — Objective 저장소가 이미 세운 자리에만 쓴다.
  mkdirSync(path.join(consoleDataDir, "commodore", "commodore-1", "objectives", objectiveId), { recursive: true });
  const store = createChatHistoryStore({
    consoleDataDir,
    resolveObjective: () => ({ commodoreId: "commodore-1" }),
    legacyProjectsDir: path.join(homeOf(transcriptPath), "projects"),
  });
  return store.open(objectiveId, { cwd: "/tmp/workspace", legacy: { transcriptPaths: [transcriptPath] } });
}

/** 채팅 세션의 시드. Fleet은 CLI 대화를 이어 가지 않으므로 시드에는 재개 좌표가 없다. */
function seedFor(transcriptPath?: string): AgentChatSessionSeed {
  // 전사록 픽스처가 있으면 그 Claude 홈이 이 계정의 홈이다 — 부산물 폴더가 같은 자리에 앉는다.
  const home = transcriptPath ? homeOf(transcriptPath) : tempDir("chat-home-");
  return {
    model: "opus[1m]",
    effort: "high",
    cwd: "/tmp/workspace",
    runtimes: runtimesFor(home),
    resolveClaudeSession: async () => fakeClaudeSession(),
    reportActivity: () => true,
    canReportActivity: () => true,
    reportAwaiting: () => {},
    reportBackgroundPending: () => {},
  };
}

/** 축이 지나간 상태들. 절대값은 같은 값으로도 다시 나가므로, 계약은 전이만 본다. */
function transitions(log: readonly boolean[]): boolean[] {
  return log.filter((value, index) => index === 0 || value !== log[index - 1]);
}

/** 백그라운드 대기 보고를 받아 적는 시드. 축에 실제로 실리는 값은 이 순서열이 전부다. */
function pendingSeedFor(transcriptPath: string, log: boolean[]): AgentChatSessionSeed {
  return { ...seedFor(transcriptPath), reportBackgroundPending: (pending) => { log.push(pending); } };
}

/** 채팅으로 태어난 세션의 시드. */
function freshSeedFor(_home?: string): AgentChatSessionSeed {
  return seedFor();
}

/**
 * admiral이 돌려주는 세션 핸들의 대역. 좌표와 능력 표면이 한 곳에서 나온다는 계약만 재현한다.
 */
function fakeClaudeSession(): ClaudeSessionHandle {
  return {
    sdk: {
      options: {
        allowAmbientMcpServers: true,
        disableBundledSkills: true,
        skillOverrides: { "plugin-authoring": "off" },
      },
      request: {
        permissionMode: "bypassPermissions",
        systemPrompt: { mode: "preset" },
      },
    },
  };
}

async function drainTurn(registry: AgentChatRegistry, objectiveId: string): Promise<void> {
  await vi.waitFor(() => {
    expect(registry.isBusy(objectiveId)).toBe(false);
  });
}

function kinds(events: readonly AgentChatJournalEvent[]): readonly string[] {
  return events.map((entry) => entry.event.kind);
}

function withoutSnapshotEnd(events: readonly AgentChatJournalEvent[]): readonly AgentChatJournalEvent[] {
  return events.filter((entry) => entry.event.kind !== "snapshot-end");
}

describe("AgentChatRegistry — chat-born sessions", () => {
  it("starts the first turn without a resume coordinate after an empty replay boundary", async () => {
    const windowStart = Date.now();
    const home = tempDir("chat-home-");
    const { factory, openSession, sends, liveSession } = createFakeSdkFactory([
      { messages: [{ type: "assistant", message: { content: [{ type: "tool_use", id: "read-1", name: "Read", input: { file_path: "source.ts" } }] } }] },
    ]);
    const registry = new AgentChatRegistry(factory);
    const cancelComputerUse = vi.fn();
    const session = await registry.ensure("op-1", () => ({ ...freshSeedFor(home), additionalDirectories: ["/work/a", "/work/b"], cancelComputerUse }));
    const events: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => events.push(entry));
    // 되돌릴 과거가 0턴이라는 사실도 명시적으로 닫힌 경계가 말한다.
    expect(kinds(events)).toEqual(["replay-start", "replay-end", "snapshot-end"]);

    session.send("let us talk about the render path");
    await vi.waitFor(() => expect(events.some(({ event }) => event.kind === "tool")).toBe(true));
    session.noteReceived({ id: "during", from: "commander", text: "While working." });
    liveSession()!.emit({ type: "result", subtype: "success", is_error: false, duration_ms: 10 });
    await drainTurn(registry, "op-1");
    session.noteReceived({ id: "after", from: "commander", text: "After completion." });
    expect(events.filter(({ event }) => event.kind === "received").map(({ event }) => event)).toMatchObject([
      { id: "during", inTurn: true }, { id: "after", inTurn: false },
    ]);
    const restored: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => restored.push(entry))();
    const windowEnd = Date.now();
    expect(normalizeJournalForVector(events, windowStart, windowEnd)).toEqual(CHAT_SESSION_VECTORS.chatBornLive);
    expect(normalizeJournalForVector(restored, windowStart, windowEnd)).toEqual(CHAT_SESSION_VECTORS.chatBornRestored);

    expect(cancelComputerUse).toHaveBeenCalledTimes(1);
    expect(sends).toEqual(["let us talk about the render path"]);
    const request = openSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect("resume" in request).toBe(false);
    expect(request.additionalDirectories).toEqual(["/work/a", "/work/b"]);
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" }) }));
    await registry.disposeAll();
  });

  // Console 자신이 Fleet 터미널이나 다른 목표 세션에서 떴다면 그 세션 id를 상속하고 있다.
  // 상속된 축·플러그인 덮어쓰기는 모두 차단하고, 런타임 중립 호출자 신원은 이 세션 자신의 objectiveId만 싣는다.
  it("keeps inherited session ids out and injects this session's objective id into the sdk child", async () => {
    const home = tempDir("chat-home-");
    const previous = process.env.FLEET_CONSOLE_SESSION_ID;
    const previousCaller = process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
    process.env.FLEET_CONSOLE_SESSION_ID = "someone-elses-session";
    process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = "someone-elses-objective";
    try {
      const { factory } = createFakeSdkFactory([
        { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 3 }] },
      ]);
      const registry = new AgentChatRegistry(factory);
      const session = await registry.ensure("op-env", () => ({
        ...freshSeedFor(home),
        resolveClaudeSession: async () => ({
          ...fakeClaudeSession(),
          pluginEnv: { FLEET_CONSOLE_WORKSPACE_SESSION_ID: "spoofed-by-plugin", CUSTOM_PLUGIN_KEY: "ok" },
        }),
      }));
      session.send("go");
      await drainTurn(registry, "op-env");

      const options = vi.mocked(factory as (options: Record<string, unknown>) => unknown).mock.calls[0]![0] as {
        env: NodeJS.ProcessEnv;
      };
      expect(options.env.FLEET_CONSOLE_SESSION_ID).toBeUndefined();
      // 호출자 신원은 상속값이나 플러그인 값이 아니라 이 세션 자신의 objectiveId다.
      expect(options.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe("op-env");
      expect(options.env.CUSTOM_PLUGIN_KEY).toBe("ok");
      // 외부 훅을 위한 실행 축·자격은 더 이상 자식에 실리지 않는다.
      expect(options.env.FLEET_CONSOLE_WORKSPACE_RUN_ID).toBeUndefined();
      expect(options.env.FLEET_CONSOLE_AGENT_CALL_SESSION_ID).toBeUndefined();
      expect(options.env.FLEET_MOD_BASE_URL).toBeUndefined();
      await registry.disposeAll();
    } finally {
      if (previous === undefined) delete process.env.FLEET_CONSOLE_SESSION_ID;
      else process.env.FLEET_CONSOLE_SESSION_ID = previous;
      if (previousCaller === undefined) delete process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
      else process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = previousCaller;
    }
  });

  it("opens an autonomous turn on stream_event message_start and closes a failed turn on orphan error result", async () => {
    const home = tempDir("chat-home-");
    const reports: boolean[] = [];
    const reportActivity = vi.fn((working: boolean) => { reports.push(working); return true; });
    const { factory, liveSession } = createFakeSdkFactory([
      { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ]);
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-auto", () => ({
      ...freshSeedFor(home),
      reportActivity,
    }));
    const events: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => events.push(entry));

    session.send("boot");
    await drainTurn(registry, "op-auto");
    reports.length = 0;
    const startTurnsCount = events.filter(({ event }) => event.kind === "turn-start").length;

    // 1) Idle session receives autonomous message_start on the main thread
    liveSession()!.emit({
      type: "stream_event",
      event: {
        type: "message_start",
        message: { id: "msg_auto_1", type: "message", role: "assistant", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
      },
    });

    await vi.waitFor(() => {
      expect(events.filter(({ event }) => event.kind === "turn-start")).toHaveLength(startTurnsCount + 1);
      expect(reports).toContain(true);
      expect(session.readConsoleOutput().outcome).toBe("running");
    });

    // 2) Emits text and ok result -> closes the turn without second turn-start
    liveSession()!.emit({
      type: "assistant",
      message: { content: [{ type: "text", text: "autonomous reply" }] },
    });
    liveSession()!.emit({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 10,
    });

    await vi.waitFor(() => {
      expect(events.filter(({ event }) => event.kind === "turn-start")).toHaveLength(startTurnsCount + 1);
      const ends = events.filter(({ event }) => event.kind === "turn-end");
      expect((ends[ends.length - 1]?.event as any).ok).toBe(true);
      expect(session.readConsoleOutput().outcome).toBe("succeeded");
    });

    // 3) While idle, emit orphan error_during_execution result
    liveSession()!.emit({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["failure before model request"],
      duration_ms: 5,
    });

    await vi.waitFor(() => {
      expect(events.filter(({ event }) => event.kind === "turn-start")).toHaveLength(startTurnsCount + 2);
      const ends = events.filter(({ event }) => event.kind === "turn-end");
      expect((ends[ends.length - 1]?.event as any).ok).toBe(false);
      expect(session.readConsoleOutput().outcome).toBe("failed");
      expect(session.readConsoleOutput().failure).toMatchObject({ error: "error_during_execution" });
    });

    // 3b) A provider limit rejection: the CLI's synthetic assistant message carries the API error code, the result does not.
    // The turn's failure speaks that code, as a PTY StopFailure would; the next failure without one does not inherit it.
    liveSession()!.emit({
      type: "assistant",
      error: "rate_limit",
      message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit" }] },
    });
    liveSession()!.emit({ type: "result", subtype: "success", is_error: true, api_error: "usage_limit_reached", result: "You've hit your session limit", duration_ms: 5 });
    await vi.waitFor(() => {
      expect(session.readConsoleOutput().failure).toMatchObject({ error: "rate_limit", api_error: "usage_limit_reached", last_assistant_message: "You've hit your session limit" });
    });
    // A transient 429 shares the code but the CLI names no usage-limit cause.
    liveSession()!.emit({
      type: "assistant",
      error: "rate_limit",
      message: { model: "<synthetic>", content: [{ type: "text", text: "API Error: Server is temporarily limiting requests (not your usage limit)" }] },
    });
    liveSession()!.emit({ type: "result", subtype: "success", is_error: true, result: "API Error: Server is temporarily limiting requests (not your usage limit)", duration_ms: 5 });
    await vi.waitFor(() => {
      expect(session.readConsoleOutput().failure).toMatchObject({ error: "rate_limit", last_assistant_message: expect.stringContaining("not your usage limit") });
      expect(session.readConsoleOutput().failure).not.toHaveProperty("api_error");
    });
    liveSession()!.emit({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["failure before model request"], duration_ms: 5 });
    await vi.waitFor(() => {
      expect(session.readConsoleOutput().failure).toMatchObject({ error: "error_during_execution" });
    });

    // 4) Idle auto-compaction opens one turn. The following message_start does not open another, and result closes it once.
    const compactStarts = events.filter(({ event }) => event.kind === "turn-start").length;
    const compactEnds = events.filter(({ event }) => event.kind === "turn-end").length;
    reports.length = 0;
    liveSession()!.emit({ type: "system", subtype: "status", status: "compacting" });
    await vi.waitFor(() => {
      expect(events.filter(({ event }) => event.kind === "turn-start")).toHaveLength(compactStarts + 1);
      expect(reports).toContain(true);
      expect(session.readConsoleOutput().outcome).toBe("running");
    });
    liveSession()!.emit({
      type: "stream_event",
      event: {
        type: "message_start",
        message: { id: "msg_compact_1", type: "message", role: "assistant", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
      },
    });
    liveSession()!.emit({ type: "result", subtype: "success", is_error: false, duration_ms: 8 });
    await vi.waitFor(() => {
      expect(events.filter(({ event }) => event.kind === "turn-start")).toHaveLength(compactStarts + 1);
      expect(events.filter(({ event }) => event.kind === "turn-end")).toHaveLength(compactEnds + 1);
      expect((events.filter(({ event }) => event.kind === "turn-end").at(-1)?.event as { ok?: boolean }).ok).toBe(true);
      expect(session.readConsoleOutput().outcome).toBe("succeeded");
    });

    await registry.disposeAll();
  });
});

describe("AgentChatRegistry", () => {

  // 자식이 죽으면 그 세션도 죽는다. 다음 메시지는 새 자식을 세우고 마지막 좌표로 이어붙인다 —
  // 죽은 세션을 붙들고 있으면 사용자는 다시 말할 수 없다. 새 자식은 Fleet MCP를 그때의 허용으로 다시
  // 받는다 — 첫 자식이 받은 목록을 물려 쓰면 그사이 켜거나 끈 실험 도구(Computer Use)가 따라오지 않는다.
  it("opens a fresh session after the child dies and keeps accepting sends", async () => {
    const transcriptPath = writeTranscript("sid-4", [
      { type: "user", message: { role: "user", content: "first order" } },
    ]);
    const { factory, openSession } = createFakeSdkFactory([
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "partial" }] } }], failAfter: 1 },
      { messages: [{ type: "result", subtype: "success", is_error: false }] },
    ]);
    const served = (name: string) => ({ name, url: `http://127.0.0.1:9/${name}`, headers: [] });
    const launches = [[served("fleet-objectives")], [served("fleet-objectives"), served("fleet-computer-use")]];
    const resolveFleetMcpServers = vi.fn(async () => launches.shift()!);
    const releaseFleetMcpServers = vi.fn();
    let blockSubagents = true;
    const resolveAdditionalDisallowedTools = vi.fn(() => blockSubagents ? ["Agent", "Task"] : []);
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-1", () => ({ ...seedFor(transcriptPath), resolveFleetMcpServers, releaseFleetMcpServers, resolveAdditionalDisallowedTools }));
    await session.prepare();
    expect(openSession.mock.calls[0]?.[0]).toMatchObject({ disallowedTools: ["Agent", "Task"] });
    blockSubagents = false;
    await session.prepare();
    expect(resolveAdditionalDisallowedTools).toHaveBeenCalledTimes(1);
    const events: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => events.push(entry));

    session.send("first");
    await drainTurn(registry, "op-1");
    expect(kinds(events)).toContain("error");
    expect(events.some((entry) => entry.event.kind === "turn-end" && entry.event.ok === false)).toBe(true);

    session.send("second");
    await drainTurn(registry, "op-1");
    expect(openSession).toHaveBeenCalledTimes(2);
    expect(openSession.mock.calls[1]?.[0]).not.toHaveProperty("disallowedTools");
    expect(resolveAdditionalDisallowedTools).toHaveBeenCalledTimes(2);
    expect(releaseFleetMcpServers).toHaveBeenCalledTimes(1);
    expect(resolveFleetMcpServers).toHaveBeenCalledTimes(2);
    const servedNames = (call: number) => ((openSession.mock.calls[call]![0] as { servedMcpServers?: { name: string }[] }).servedMcpServers ?? []).map((server) => server.name);
    expect(servedNames(0)).toEqual(["fleet-objectives"]);
    expect(servedNames(1)).toEqual(["fleet-objectives", "fleet-computer-use"]);
    await registry.disposeAll();
  });

  it("dispose waits for an in-flight ensure so no chat session survives it", async () => {
    const transcriptPath = writeTranscript("sid-7", [
      { type: "user", message: { role: "user", content: "first order" } },
    ]);
    const sdkDispose = vi.fn(async () => {});
    const factory = (async () => ({
      configDir: tempDir("chat-sdk-"),
      models: ["opus[1m]"],
      openSession: async () => { throw new Error("unused"); },
      dispose: sdkDispose,
    })) as never;
    const registry = new AgentChatRegistry(factory);

    const ensureFlight = registry.ensure("op-1", () => seedFor(transcriptPath));
    await registry.dispose("op-1");

    await ensureFlight.catch(() => undefined);
    expect(registry.has("op-1")).toBe(false);
    await registry.disposeAll();
  });
});

/**
 * 백그라운드 작업이 세션의 것이 되면서 생긴 계약들.
 *
 * 요점은 수명이다 — 자식이 사는 동안 잡도 살고, 자식이 사라지면 잡도 사라진다. 원장은 그
 * 두 사실을 모두 말해야 하며, 어느 쪽도 지어내지 않아야 한다.
 */
describe("AgentChatRegistry — background jobs", () => {
  it("shows a workflow agent's actual response model, not the requested pin", async () => {
    const windowStart = Date.now();
    const sessionId = "6d693441-b72e-5d66-a2b0-c1b0c35cfa1e";
    const transcriptPath = writeTranscript(sessionId, []);
    const agentId = "a1b2c3d4e5f6a7b8";
    const childDir = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1");
    mkdirSync(childDir, { recursive: true });
    writeFileSync(path.join(childDir, `agent-${agentId}.jsonl`), [
      JSON.stringify({ type: "user", message: { role: "user", content: "probe" } }),
      JSON.stringify({
        type: "assistant",
        message: {
          model: "claude-gateway--codex--gpt-6.3-astra",
          content: [{ type: "text", text: "done" }],
        },
      }),
    ].join("\n"));
    const requested = "claude-gateway--codex--gpt-6";
    const { factory } = createFakeSdkFactory([{
      messages: [
        {
          type: "system",
          subtype: "task_started",
          task_id: "wf-1",
          task_type: "local_workflow",
          description: "native-browser-feasibility",
          workflow_name: "probe",
        },
        {
          type: "system",
          subtype: "task_progress",
          task_id: "wf-1",
          description: "running",
          usage: { total_tokens: 12, tool_uses: 1, duration_ms: 40 },
          workflow_progress: [
            { type: "workflow_phase", title: "Measure" },
            {
              type: "workflow_agent",
              index: 1,
              label: "codex-run",
              phaseTitle: "Measure",
              agentId,
              model: requested,
              state: "done",
              tokens: 12,
              toolCalls: 1,
              durationMs: 40,
            },
            {
              type: "workflow_agent",
              index: 2,
              label: "pending-run",
              phaseTitle: "Measure",
              model: requested,
              state: "start",
            },
          ],
        },
        {
          type: "system",
          subtype: "task_notification",
          task_id: "wf-1",
          status: "completed",
          summary: "measured",
        },
        { type: "result", subtype: "success", is_error: false, duration_ms: 50 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-1", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run the workflow");
    await drainTurn(registry, "op-wf-1");

    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event).toMatchObject({
        kind: "job-progress",
        id: "wf-1",
        stages: [{
          title: "Measure",
          agents: [
            { label: "codex-run", model: "claude-gateway--codex--gpt-6.3-astra", state: "done" },
            { label: "pending-run", state: "start" },
          ],
        }],
      });
    });
    for (const entry of seen) {
      if (entry.event.kind !== "job-progress" || entry.event.stages === undefined) continue;
      for (const stage of entry.event.stages) {
        for (const agent of stage.agents) {
          expect(agent.model).not.toBe(requested);
        }
      }
    }

    const restored: AgentChatJournalEvent[] = [];
    const unsubscribe = session.subscribe((entry) => restored.push(entry));
    unsubscribe();
    const replayed = restored.find((entry) => entry.event.kind === "job-progress");
    expect(replayed?.event).toMatchObject({
      kind: "job-progress",
      stages: [{
        agents: [
          { label: "codex-run", model: "claude-gateway--codex--gpt-6.3-astra" },
          { label: "pending-run", state: "start" },
        ],
      }],
    });
    expect(replayed?.event.kind === "job-progress" ? replayed.event.stages?.[0]?.agents[1]?.model : "missing").toBeUndefined();

    expect(normalizeJournalForVector(seen, windowStart, Date.now())).toEqual(CHAT_SESSION_VECTORS.workflowActualModel);
    await registry.disposeAll();
  });

  it("replaces a workflow model when the child transcript later names a different one", async () => {
    const sessionId = "8d737155-ed72-5cb2-8b02-7b7d55c90d39";
    const transcriptPath = writeTranscript(sessionId, []);
    const agentId = "b1c2d3e4f5a6b7c8";
    const childFile = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1", `agent-${agentId}.jsonl`);
    mkdirSync(path.dirname(childFile), { recursive: true });
    writeFileSync(childFile, `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--codex--gpt-6.3-astra", content: [{ type: "text", text: "first" }] },
    })}\n`);
    const progress = {
      type: "system",
      subtype: "task_progress",
      task_id: "wf-2",
      description: "running",
      usage: { total_tokens: 3, tool_uses: 0, duration_ms: 10 },
      workflow_progress: [{
        type: "workflow_agent",
        index: 1,
        label: "fallback-run",
        phaseTitle: "Measure",
        agentId,
        model: "claude-gateway--codex--gpt-6",
        state: "running",
      }],
    };
    const { factory, liveSession } = createFakeSdkFactory([{
      messages: [
        { type: "system", subtype: "task_started", task_id: "wf-2", task_type: "local_workflow", description: "fallback" },
        progress,
        { type: "result", subtype: "success", is_error: false, duration_ms: 20 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-2", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run");
    await drainTurn(registry, "op-wf-2");
    await vi.waitFor(() => {
      const progressEvent = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progressEvent?.event).toMatchObject({
        kind: "job-progress",
        stages: [{ agents: [{ model: "claude-gateway--codex--gpt-6.3-astra" }] }],
      });
    });

    // CLI 2.1.278: 한도 대기 overlay는 같은 type:index 행을 agentId 없이 통째로 갈아 끼운다.
    liveSession()!.emit({
      ...progress,
      workflow_progress: [{
        type: "workflow_agent",
        index: 1,
        label: "fallback-run",
        phaseTitle: "Measure",
        model: "claude-gateway--codex--gpt-6",
        state: "start",
        tokens: 3,
        toolCalls: 0,
      }],
    });
    await vi.waitFor(() => {
      const progressEvent = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progressEvent?.event).toMatchObject({
        kind: "job-progress",
        stages: [{ agents: [{ label: "fallback-run", model: "claude-gateway--codex--gpt-6.3-astra" }] }],
      });
    });

    appendFileSync(childFile, `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--deepseek--v3.1", content: [{ type: "text", text: "retried" }] },
    })}\n`);
    liveSession()!.emit(progress);
    await vi.waitFor(() => {
      const progressEvent = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progressEvent?.event).toMatchObject({
        kind: "job-progress",
        stages: [{ agents: [{ model: "claude-gateway--deepseek--v3.1" }] }],
      });
    });
    await registry.disposeAll();
  });

  it("keeps workflow models by CLI agent index when a later stage inserts a row", async () => {
    const sessionId = "ed191f1c-6a6e-55d1-bba0-e70919294a15";
    const transcriptPath = writeTranscript(sessionId, []);
    const childDir = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1");
    mkdirSync(childDir, { recursive: true });
    writeFileSync(path.join(childDir, "agent-a1b2c3d4e5f6a7b1.jsonl"), `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--codex--gpt-6.3-astra", content: [{ type: "text", text: "a1" }] },
    })}\n`);
    writeFileSync(path.join(childDir, "agent-a1b2c3d4e5f6b7c1.jsonl"), `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--deepseek--v3.1", content: [{ type: "text", text: "b1" }] },
    })}\n`);
    const first = [
      { type: "workflow_agent", index: 1, label: "A1", phaseTitle: "Alpha", agentId: "a1b2c3d4e5f6a7b1", model: "claude-gateway--codex--gpt-6", state: "done" },
      { type: "workflow_agent", index: 2, label: "B1", phaseTitle: "Bravo", agentId: "a1b2c3d4e5f6b7c1", model: "claude-gateway--codex--gpt-6", state: "done" },
    ];
    const inserted = [
      { type: "workflow_agent", index: 1, label: "A1", phaseTitle: "Alpha", agentId: "a1b2c3d4e5f6a7b1", model: "claude-gateway--codex--gpt-6", state: "done" },
      { type: "workflow_agent", index: 3, label: "A2", phaseTitle: "Alpha", model: "claude-gateway--codex--gpt-6", state: "start" },
      { type: "workflow_agent", index: 2, label: "B1", phaseTitle: "Bravo", model: "claude-gateway--codex--gpt-6", state: "done" },
    ];
    const { factory, liveSession } = createFakeSdkFactory([{
      messages: [
        { type: "system", subtype: "task_started", task_id: "wf-int", task_type: "local_workflow", description: "interleave" },
        {
          type: "system",
          subtype: "task_progress",
          task_id: "wf-int",
          description: "running",
          usage: { total_tokens: 2, tool_uses: 0, duration_ms: 10 },
          workflow_progress: first,
        },
        { type: "result", subtype: "success", is_error: false, duration_ms: 20 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-int", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run");
    await drainTurn(registry, "op-wf-int");
    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event).toMatchObject({
        kind: "job-progress",
        stages: [
          { title: "Alpha", agents: [{ label: "A1", model: "claude-gateway--codex--gpt-6.3-astra" }] },
          { title: "Bravo", agents: [{ label: "B1", model: "claude-gateway--deepseek--v3.1" }] },
        ],
      });
    });
    liveSession()!.emit({
      type: "system",
      subtype: "task_progress",
      task_id: "wf-int",
      description: "running",
      usage: { total_tokens: 3, tool_uses: 0, duration_ms: 20 },
      workflow_progress: inserted,
    });
    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event).toMatchObject({
        kind: "job-progress",
        stages: [
          {
            title: "Alpha",
            agents: [
              { label: "A1", model: "claude-gateway--codex--gpt-6.3-astra" },
              { label: "A2", state: "start" },
            ],
          },
          { title: "Bravo", agents: [{ label: "B1", model: "claude-gateway--deepseek--v3.1" }] },
        ],
      });
      if (progress?.event.kind !== "job-progress") return;
      expect(progress.event.stages?.[0]?.agents[1]?.model).toBeUndefined();
    });
    await registry.disposeAll();
  });

  it("reads the actual model when the last assistant record is larger than the first tail window", async () => {
    const windowStart = Date.now();
    const sessionId = "65147e32-1711-5e4f-8c76-a80819e4eea1";
    const transcriptPath = writeTranscript(sessionId, []);
    const agentId = "c1d2e3f4a5b6c7d8";
    const childFile = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1", `agent-${agentId}.jsonl`);
    mkdirSync(path.dirname(childFile), { recursive: true });
    writeFileSync(childFile, `${JSON.stringify({
      type: "assistant",
      message: {
        model: "claude-gateway--codex--gpt-6.3-astra",
        content: [{ type: "text", text: "x".repeat(300_000) }],
      },
    })}\n`);
    const { factory } = createFakeSdkFactory([{
      messages: [
        { type: "system", subtype: "task_started", task_id: "wf-huge", task_type: "local_workflow", description: "huge" },
        {
          type: "system",
          subtype: "task_progress",
          task_id: "wf-huge",
          description: "running",
          usage: { total_tokens: 1, tool_uses: 1, duration_ms: 10 },
          workflow_progress: [{
            type: "workflow_agent",
            index: 1,
            label: "huge-run",
            phaseTitle: "Measure",
            agentId,
            model: "claude-gateway--codex--gpt-6",
            state: "done",
          }],
        },
        { type: "system", subtype: "task_notification", task_id: "wf-huge", status: "completed", summary: "huge" },
        { type: "result", subtype: "success", is_error: false, duration_ms: 20 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-huge", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run");
    await drainTurn(registry, "op-wf-huge");
    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event).toMatchObject({
        kind: "job-progress",
        stages: [{ agents: [{ model: "claude-gateway--codex--gpt-6.3-astra" }] }],
      });
    });
    expect(normalizeJournalForVector(seen, windowStart, Date.now())).toEqual(CHAT_SESSION_VECTORS.workflowHugeTranscript);
    await registry.disposeAll();
  });

  it("keeps every agent model in a workflow larger than the job-kind cap", async () => {
    const windowStart = Date.now();
    const sessionId = "034cc8d4-1a64-5126-b8be-43af6b698b04";
    const transcriptPath = writeTranscript(sessionId, []);
    const childDir = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1");
    mkdirSync(childDir, { recursive: true });
    const agentCount = 201;
    const requested = "claude-gateway--codex--gpt-6";
    const agents = Array.from({ length: agentCount }, (_, index) => {
      const agentId = `ag${String(index).padStart(3, "0")}`;
      const model = `claude-gateway--codex--observed-${index}`;
      writeFileSync(path.join(childDir, `agent-${agentId}.jsonl`), `${JSON.stringify({
        type: "assistant",
        message: { model, content: [{ type: "text", text: "ok" }] },
      })}\n`);
      return {
        type: "workflow_agent",
        index: index + 1,
        label: `run-${index}`,
        phaseTitle: `Stage-${Math.floor(index / 64)}`,
        agentId,
        model: requested,
        state: "done",
      };
    });
    const { factory } = createFakeSdkFactory([{
      messages: [
        { type: "system", subtype: "task_started", task_id: "wf-wide", task_type: "local_workflow", description: "wide" },
        {
          type: "system",
          subtype: "task_progress",
          task_id: "wf-wide",
          description: "running",
          usage: { total_tokens: agentCount, tool_uses: 0, duration_ms: 10 },
          workflow_progress: agents,
        },
        { type: "system", subtype: "task_notification", task_id: "wf-wide", status: "completed", summary: "wide" },
        { type: "result", subtype: "success", is_error: false, duration_ms: 20 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const open = nodeFs.open.bind(nodeFs);
    const stat = nodeFs.stat.bind(nodeFs);
    let inflight = 0;
    let maxInflight = 0;
    const track = async <T,>(work: () => Promise<T>): Promise<T> => {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      try {
        return await work();
      } finally {
        inflight -= 1;
      }
    };
    const openSpy = vi.spyOn(nodeFs, "open").mockImplementation((...args) => track(() => open(...args)));
    const statSpy = vi.spyOn(nodeFs, "stat").mockImplementation((...args) => track(() => stat(...args)));
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-wide", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run");
    await drainTurn(registry, "op-wf-wide");
    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event.kind).toBe("job-progress");
      if (progress?.event.kind !== "job-progress") return;
      const painted = progress.event.stages?.flatMap((stage) => stage.agents) ?? [];
      expect(painted).toHaveLength(agentCount);
      expect(painted[0]?.model).toBe("claude-gateway--codex--observed-0");
      expect(painted[200]?.model).toBe("claude-gateway--codex--observed-200");
      expect(painted.some((agent) => agent.model === undefined || agent.model === requested)).toBe(false);
    });
    expect(maxInflight).toBeLessThanOrEqual(4);
    expect(normalizeJournalForVector(seen, windowStart, Date.now())).toEqual(CHAT_SESSION_VECTORS.workflowWide);
    openSpy.mockRestore();
    statSpy.mockRestore();
    await registry.disposeAll();
  });

  it("keeps models when stage titles are absolute paths the abbreviator would collapse", async () => {
    const sessionId = "9b867510-0c10-57f9-ab9d-6b7818a199df";
    const transcriptPath = writeTranscript(sessionId, []);
    const childDir = path.join(path.dirname(transcriptPath), sessionId, "subagents", "workflows", "run1");
    mkdirSync(childDir, { recursive: true });
    writeFileSync(path.join(childDir, "agent-a1b2c3d4e5f6a7b1.jsonl"), `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--codex--gpt-6.3-astra", content: [{ type: "text", text: "a1" }] },
    })}\n`);
    writeFileSync(path.join(childDir, "agent-a1b2c3d4e5f6b7c1.jsonl"), `${JSON.stringify({
      type: "assistant",
      message: { model: "claude-gateway--deepseek--v3.1", content: [{ type: "text", text: "b1" }] },
    })}\n`);
    const { factory } = createFakeSdkFactory([{
      messages: [
        { type: "system", subtype: "task_started", task_id: "wf-paths", task_type: "local_workflow", description: "paths" },
        {
          type: "system",
          subtype: "task_progress",
          task_id: "wf-paths",
          description: "running",
          usage: { total_tokens: 3, tool_uses: 0, duration_ms: 10 },
          workflow_progress: [
            { type: "workflow_agent", index: 1, label: "A1", phaseTitle: "/one/common/stage", agentId: "a1b2c3d4e5f6a7b1", model: "claude-gateway--codex--gpt-6", state: "done" },
            { type: "workflow_agent", index: 2, label: "B1", phaseTitle: "/two/common/stage", agentId: "a1b2c3d4e5f6b7c1", model: "claude-gateway--codex--gpt-6", state: "done" },
            { type: "workflow_agent", index: 3, label: "A2", phaseTitle: "/one/common/stage", model: "claude-gateway--codex--gpt-6", state: "start" },
          ],
        },
        { type: "system", subtype: "task_notification", task_id: "wf-paths", status: "completed", summary: "paths" },
        { type: "result", subtype: "success", is_error: false, duration_ms: 20 },
      ],
    }], undefined, { cliSessionId: sessionId });
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-wf-paths", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));
    session.send("run");
    await drainTurn(registry, "op-wf-paths");
    await vi.waitFor(() => {
      const progress = [...seen].reverse().find((entry) => entry.event.kind === "job-progress");
      expect(progress?.event).toMatchObject({
        kind: "job-progress",
        stages: [
          {
            title: "/one/common/stage",
            agents: [
              { label: "A1", model: "claude-gateway--codex--gpt-6.3-astra" },
              { label: "A2", state: "start" },
            ],
          },
          { title: "/two/common/stage", agents: [{ label: "B1", model: "claude-gateway--deepseek--v3.1" }] },
        ],
      });
      if (progress?.event.kind !== "job-progress") return;
      expect(progress.event.stages?.[0]?.agents[1]?.model).toBeUndefined();
    });
    await registry.disposeAll();
  });
});

/**
 * 사용자가 도는 턴을 끊는 자리.
 *
 * 이 축의 요점은 결말의 이름이다 — 중지는 실패가 아니다. 원장이 둘을 같은 자리에 두면 사용자가
 * 자기가 누른 버튼의 결과를 고장으로 읽는다.
 */
describe("AgentChatRegistry — stopping a turn", () => {
  /** 스스로 아무 말도 하지 않는 자식. 중지가 유일한 탈출구인 상태를 그대로 만든다. */
  function createHangingSdkFactory() {
    const configDir = tempDir("chat-stop-");
    const interrupts: string[] = [];
    const sends: string[] = [];
    const openSession = vi.fn(async () => fakeSession([], {
      onSend: (text) => sends.push(text),
      onInterrupt: () => interrupts.push("interrupt"),
    }));
    const factory = vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir,
      models,
      openSession,
      dispose: vi.fn(async () => {}),
    }));
    return { factory: factory as never, openSession, interrupts, sends };
  }

  it("interrupts the child and closes the turn as stopped, not failed", async () => {
    const transcriptPath = writeTranscript("sess-stop", []);
    const { factory, interrupts } = createHangingSdkFactory();
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-stop-1", () => seedFor(transcriptPath));

    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));

    session.send("go");
    await vi.waitFor(() => { expect(kinds(seen)).toContain("turn-start"); });

    expect(session.stopTurn()).toBe(true);
    await drainTurn(registry, "op-stop-1");

    // 중지는 턴만 끊는다 — 자식은 살아 있고, 그래서 이미 태어난 백그라운드 작업도 산다.
    await vi.waitFor(() => { expect(interrupts).toHaveLength(1); });
    const end = seen.map((entry) => entry.event).find((event) => event.kind === "turn-end");
    expect(end).toEqual({ kind: "turn-end", ok: false, stopped: true });
    // 중지는 오류 줄을 세우지 않는다 — 사용자가 스스로 한 일에 고장 표식을 붙이지 않는다.
    expect(kinds(seen)).not.toContain("error");
    await registry.disposeAll();

    // 콘솔 정지(interruptForConsole)로 자식이 cancelled 결과로 닫혀도 실패(turn_failed/cancelled)가 아니라 중단(stopped/interrupted)으로 정산한다.
    const cancelTranscript = writeTranscript("sess-stop-console", []);
    const cancelOutcomes: string[] = [];
    const cancelSeen: AgentChatJournalEvent[] = [];
    let cancelChild: ReturnType<typeof fakeSession> | null = null;
    const cancelRegistry = new AgentChatRegistry(vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir: tempDir("chat-stop-console-"),
      models,
      openSession: vi.fn(async () => {
        cancelChild = fakeSession([], {
          onInterrupt: () => { cancelChild?.emit({ type: "result", subtype: "cancelled", is_error: true, duration_ms: 1200 }); },
        });
        return cancelChild;
      }),
      dispose: vi.fn(async () => {}),
    })) as never);
    const cancelSession = await cancelRegistry.ensure("op-stop-console", () => ({
      ...seedFor(cancelTranscript),
      onTurnEnd: (output) => { cancelOutcomes.push(output.outcome); },
    }));
    cancelSession.subscribe((entry) => cancelSeen.push(entry));
    cancelSession.send("go");
    await vi.waitFor(() => { expect(kinds(cancelSeen)).toContain("turn-start"); });
    expect(await cancelSession.interruptForConsole()).toBe(true);
    expect(cancelSeen.map((entry) => entry.event).find((event) => event.kind === "turn-end")).toMatchObject({ kind: "turn-end", ok: false, stopped: true });
    expect(cancelOutcomes).toEqual(["interrupted"]);
    expect(kinds(cancelSeen)).not.toContain("error");
    await cancelRegistry.disposeAll();

    // 콘솔 종료·재시작(dispose)으로 열린 턴이 끊길 때도 사유 없는 실패(unknown)가 아니라 중단(stopped/interrupted)으로 닫는다.
    const disposeTranscript = writeTranscript("sess-stop-dispose", []);
    const disposeOutcomes: string[] = [];
    const disposeSeen: AgentChatJournalEvent[] = [];
    const { factory: disposeFactory } = createHangingSdkFactory();
    const disposeRegistry = new AgentChatRegistry(disposeFactory);
    const disposeSession = await disposeRegistry.ensure("op-stop-dispose", () => ({
      ...seedFor(disposeTranscript),
      onTurnEnd: (output) => { disposeOutcomes.push(output.outcome); },
    }));
    disposeSession.subscribe((entry) => disposeSeen.push(entry));
    disposeSession.send("go");
    await vi.waitFor(() => { expect(kinds(disposeSeen)).toContain("turn-start"); });
    await disposeRegistry.dispose("op-stop-dispose");
    expect(disposeSeen.map((entry) => entry.event).find((event) => event.kind === "turn-end")).toMatchObject({ kind: "turn-end", ok: false, stopped: true });
    expect(disposeOutcomes).toEqual(["interrupted"]);
  });

  /** 마지막으로 실린 예약 전량. REPLACE 시맨틱이라 최신 하나가 곧 지금의 사정이다. */
  function latestQueue(events: readonly AgentChatJournalEvent[]): readonly { readonly id: string; readonly text: string }[] {
    const queue = events.map((entry) => entry.event).filter((event) => event.kind === "queue");
    return queue.at(-1)?.entries ?? [];
  }

  it("refuses when there is no turn to stop", async () => {
    // 끊을 것이 없는데 성공을 돌려주면 화면이 멈춤을 그리고 아무 일도 일어나지 않는다.
    const transcriptPath = writeTranscript("sess-stop-idle", []);
    const { factory } = createHangingSdkFactory();
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-stop-3", () => seedFor(transcriptPath));
    expect(session.stopTurn()).toBe(false);
    await registry.disposeAll();
  });

  /**
   * 턴이 도는 동안 보낸 말은 그 턴이 집어간다 — Claude Code CLI와 같은 자리다.
   *
   * 이 셋이 한 계약이다: 말은 **기다리지 않고** 자식에게 건너가고, 자식이 집어갔다고 말하기
   * 전까지는 **원장에 서지 않으며**, 건넨 뒤에는 **거둘 수 없다**. 마지막 하나가 특히 중요하다 —
   * 칩만 지우고 성공을 돌려주면 화면은 거뒀다고 말하고 모델은 그 말을 읽는다.
   */
  it("hands a mid-turn message to the child at once and seats it inside the running turn", async () => {
    const transcriptPath = writeTranscript("sess-inject", []);
    const configDir = tempDir("chat-inject-");
    const sends: { readonly text: string; readonly messageId?: string }[] = [];
    let child: ReturnType<typeof fakeSession> | null = null;
    const openSession = vi.fn(async () => {
      child = fakeSession([], { onSend: (text, options) => sends.push({ text, ...(options?.messageId ? { messageId: options.messageId } : {}) }) });
      return child;
    });
    const factory = vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir,
      models,
      openSession,
      dispose: vi.fn(async () => {}),
    }));
    const registry = new AgentChatRegistry(factory as never);
    const session = await registry.ensure("op-inject-1", () => seedFor(transcriptPath));

    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));

    session.send("첫 지시");
    // 자식에게 닿은 뒤라야 "도는 턴"이다 — 닿기 전의 턴은 아직 건넬 자리가 없다.
    await vi.waitFor(() => {
      expect(kinds(seen)).toContain("turn-start");
      expect(sends).toHaveLength(1);
    });

    const clientSendId = "a06b670d-0142-4235-94e2-4397404175ad";
    session.send("방향을 바꿔줘", { clientSendId, queueId: "receipt-2" });
    // 앞 턴이 닫히기를 기다리지 않는다. 기다리면 사용자가 고쳐 준 말이 이미 끝난 일에 도착한다.
    await vi.waitFor(() => { expect(sends).toHaveLength(2); });
    expect(sends[1]?.text).toBe("방향을 바꿔줘");
    // 좌표 없이 건네면 자식이 그 말의 행방을 말해 줄 길이 없다.
    const messageId = sends[1]?.messageId;
    expect(typeof messageId).toBe("string");
    // 아직 원장에는 서지 않는다 — 도는 턴이 집어갈지 제 턴으로 설지는 자식만 안다.
    expect(kinds(seen)).not.toContain("turn-inject");
    // 건넨 말은 거둘 수 없다. 칩 좌표가 있어도 취소는 거절이어야 한다 — 칩만 지우고 성공을
    // 돌려주면 화면은 거뒀다고 말하고 모델은 그 말을 읽는다.
    const queued = latestQueue(seen);
    expect(queued).toHaveLength(1);
    expect(seen.at(-1)?.event).toMatchObject({ kind: "queue", receipt: { clientSendId, entryId: queued[0]!.id } });
    // 같은 예약을 보는 늦은 구독자는 원래 입력창의 일회성 접수증을 받지 않는다.
    const replay: AgentChatJournalEvent[] = [];
    const off = session.subscribe((entry) => replay.push(entry));
    off();
    expect(latestQueue(replay)).toEqual(queued);
    expect(JSON.stringify(replay)).not.toContain(clientSendId);
    expect(session.cancelQueued(queued[0]!.id)).toBe(false);

    // 자식이 집어갔다고 말한다. 이제서야 원장에 서고, 새 턴은 열리지 않는다.
    child!.emit({ type: "command_lifecycle", state: "started", command_uuid: messageId });
    await vi.waitFor(() => {
      expect(seen.find(({ event }) => event.kind === "turn-inject")?.event).toMatchObject({ queueId: queued[0]!.id });
    });
    expect(kinds(seen).filter((kind) => kind === "turn-start")).toHaveLength(1);
    expect(latestQueue(seen)).toHaveLength(0);

    await registry.disposeAll();
  });

  /** 턴이 끝난 뒤에도 백그라운드 서브에이전트의 프레임은 흐른다. 그 출력이 부모의 턴을 열면 다음 말이 "도는 중"으로 거절된다. */
  it("delivers a new message while a background subagent keeps working after the turn ended", async () => {
    const transcriptPath = writeTranscript("sess-bg-subagent", []);
    const done = { type: "result", is_error: false, result: "ok" };
    const { factory, sends, liveSession } = createFakeSdkFactory([{ messages: [done] }, { messages: [done] }]);
    const registry = new AgentChatRegistry(factory);
    const session = await registry.ensure("op-bg-subagent", () => seedFor(transcriptPath));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));

    session.send("작업자를 띄워줘");
    await vi.waitFor(() => { expect(kinds(seen).filter((kind) => kind === "turn-end")).toHaveLength(1); });
    const parent_tool_use_id = "toolu_agent";
    liveSession()!.emit(
      { type: "assistant", parent_tool_use_id, message: { content: [{ type: "tool_use", id: "toolu_child", name: "Bash", input: { command: "ls" } }] } },
      { type: "user", parent_tool_use_id, message: { content: [{ type: "tool_result", tool_use_id: "toolu_child", content: "ok" }] } },
      { type: "system", subtype: "task_progress", task_id: "bg-1", description: "still working" },
    );
    await vi.waitFor(() => { expect(kinds(seen)).toContain("job-progress"); });

    session.send("방향을 바꿔줘");
    await vi.waitFor(() => { expect(kinds(seen).filter((kind) => kind === "turn-end")).toHaveLength(2); });
    expect(sends).toHaveLength(2);
    expect(kinds(seen)).not.toContain("error");
    expect(seen.at(-1)?.event).toMatchObject({ kind: "turn-end", ok: true });

    await registry.disposeAll();
  });

  /**
   * 채팅 중 모델·강도 변경은 자식을 살려 둔 채 적용된다. 턴이 도는 동안 고른 값은 그 턴의 경계로
   * 미뤄진다 — 턴 도중에는 자식이 control 채널을 닫아 둘 수 있고, 한 답이 두 모델에 걸치면 그 답을
   * 누가 했는지 말할 수 없다. 그리고 적용하는 사이 보낸 말은 적용이 끝난 **뒤에** 자식에게 가야
   * 한다: 먼저 가면 그 말은 바꾸기 전의 모델로 답해진다. 적용된 좌표는 재개·터미널이 읽는 payload로
   * 나간다. (턴 **도중** 보낸 말은 이와 다르다 — 도는 턴이 곧바로 집어가므로 그 턴의 모델로 답한다.)
   */
  it("defers a mid-turn model change to the turn boundary and applies it before the next message", async () => {
    const transcriptPath = writeTranscript("sess-coord", []);
    const configDir = tempDir("chat-coord-");
    const wire: string[] = [];
    // 자식이 모델 변경에 답하기까지의 창. 이 창 안에 도착한 말이 경합의 주인공이다.
    let releaseModel: () => void = () => {};
    const modelHeld = new Promise<void>((resolve) => { releaseModel = resolve; });
    let child: ReturnType<typeof fakeSession> | null = null;
    const openSession = vi.fn(async () => {
      child = fakeSession([], {
        onSend: (text) => wire.push(`send:${text}`),
        onControl: async (control) => {
          wire.push(control);
          if (control.startsWith("model:")) await modelHeld;
        },
      });
      return child;
    });
    const factory = vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir,
      models,
      openSession,
      dispose: vi.fn(async () => {}),
    }));
    const applied: { readonly model: string; readonly effort: string | null }[] = [];
    const registry = new AgentChatRegistry(factory as never);
    const session = await registry.ensure("op-coord-1", () => ({
      ...seedFor(transcriptPath),
      onCoordinatesApplied: (coordinates) => { applied.push(coordinates); },
    }));
    const seen: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => seen.push(entry));

    session.send("first");
    await vi.waitFor(() => { expect(wire).toEqual(["send:first"]); });

    // 턴이 도는 중이다 — 자식에 손대지 않고 예약만 선다.
    await expect(session.changeCoordinates("sonnet", "medium")).resolves.toEqual({ ok: true, applied: "scheduled" });
    expect(wire).toEqual(["send:first"]);
    expect(applied).toEqual([]);

    // 턴이 닫히는 경계에서 적용이 시작된다. 자식이 답하기 전에 다음 말이 도착한다.
    child!.emit({ type: "result", subtype: "success", is_error: false, duration_ms: 5 });
    await vi.waitFor(() => { expect(wire).toContain("model:sonnet[1m]"); });
    session.send("second");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wire).toEqual(["send:first", "model:sonnet[1m]"]);

    releaseModel();
    await vi.waitFor(() => { expect(wire).toContain("send:second"); });
    expect(wire).toEqual(["send:first", "model:sonnet[1m]", "settings:medium", "send:second"]);
    expect(applied).toEqual([{ model: "sonnet[1m]", effort: "medium" }]);
    const change = seen.map((entry) => entry.event).find((event) => event.kind === "coordinates");
    expect(change).toMatchObject({ model: "sonnet[1m]", effort: "medium", from: { model: "opus[1m]", effort: "high" } });
    const pending = seen.map((entry) => entry.event).filter((event) => event.kind === "coordinates-pending");
    expect(pending.at(-1)).toEqual({ kind: "coordinates-pending", pending: null });

    // 유휴에서 곧바로 바꾸다 자식이 거절하면 실패 코드와 함께 원 예외를 자르지 않고 돌려준다 — 같은 코드 뒤의 원인을 가르는 근거다.
    child!.emit({ type: "result", subtype: "success", is_error: false, duration_ms: 5 });
    await vi.waitFor(() => { expect(session.readConsoleOutput().outcome).toBe("succeeded"); });
    // SDK 가 붙이는 분류·종료 좌표도 함께 싣고, 공급자 본문이 되울린 자격 증명 모양만 치환한다 — 나머지 원문은 바이트 그대로다.
    const refusal = Object.assign(new Error(`Provider refused the session: key=sk-ant-api03-${"A".repeat(32)} ${"원문 ".repeat(2_000)}END`), { code: "seat_limit", errorClass: "process_exited_nonzero", exitCode: 1 });
    const onControl = vi.spyOn(child!, "setModel").mockRejectedValueOnce(refusal);
    await expect(session.changeCoordinates("opus[1m]", null)).resolves.toEqual({
      ok: false, error: "coordinates_apply_failed",
      cause: { message: `Provider refused the session: key=sk-… ${"원문 ".repeat(2_000)}END`, name: "Error", code: "seat_limit", errorClass: "process_exited_nonzero", exitCode: 1 },
    });
    expect(onControl).toHaveBeenCalledTimes(1);

    // 좌표 조회도 그 거절을 사유째 들고 있다 — 턴 경계에서 거절된 예약의 사유를 플러그인이 읽는 자리다.
    expect(session.readCoordinates()).toEqual({ model: "sonnet[1m]", effort: "medium", pending: null,
      refused: { model: "opus[1m]", effort: null, cause: { message: `Provider refused the session: key=sk-… ${"원문 ".repeat(2_000)}END`, name: "Error", code: "seat_limit", errorClass: "process_exited_nonzero", exitCode: 1 } } });
    // 새 시도는 지난 거절을 거둔다 — 같은 좌표를 다시 고른 예약이 다른 까닭으로 사라져도 옛 원 예외를 그 예약의 거절로 읽지 않게.
    session.send("third");
    await vi.waitFor(() => { expect(wire).toContain("send:third"); });
    await expect(session.changeCoordinates("opus[1m]", null)).resolves.toEqual({ ok: true, applied: "scheduled" });
    expect(session.readCoordinates()).not.toHaveProperty("refused");

    await registry.disposeAll();
  });

  /**
   * 압축 도중 새로 붙은 화면(구성원 탭 전환·재접속)도 그 줄을 도는 중으로 받아야 한다.
   * 정비 줄은 `turnOpen`을 세우지 않으므로, 재생 경계 안에 들어가면 클라이언트의 replay-end가
   * 숫자 없는 「완료」로 닫고, 뒤늦은 경계가 같은 줄을 덮어쓴다.
   */
  it("keeps a running compaction live for a view that subscribes mid-compaction", async () => {
    const windowStart = Date.now();
    const transcriptPath = writeTranscript("sess-compact-resub", []);
    const configDir = tempDir("chat-compact-");
    let child: ReturnType<typeof fakeSession> | null = null;
    const openSession = vi.fn(async () => {
      child = fakeSession([], {});
      return child;
    });
    const factory = vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir,
      models,
      openSession,
      dispose: vi.fn(async () => {}),
    }));
    const registry = new AgentChatRegistry(factory as never);
    const session = await registry.ensure("op-compact-1", () => seedFor(transcriptPath));
    session.subscribe(() => {});

    session.send("/compact");
    await vi.waitFor(() => { expect(child).not.toBeNull(); });
    child!.emit({ type: "system", subtype: "status", status: "compacting" });

    const late: AgentChatJournalEvent[] = [];
    await vi.waitFor(() => {
      late.length = 0;
      session.subscribe((entry) => late.push(entry))();
      expect(late.some((entry) => entry.event.kind === "command-progress" && entry.event.phase === "compacting")).toBe(true);
    });
    expect(normalizeJournalForVector(late, windowStart, Date.now())).toEqual(CHAT_SESSION_VECTORS.compactionMidLate);

    const watching: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => watching.push(entry));
    child!.emit({ type: "system", subtype: "compact_boundary", compact_metadata: { pre_tokens: 342_000, post_tokens: 6_000, duration_ms: 90_000 } });
    child!.emit({ type: "result", subtype: "success", is_error: false, result: "", num_turns: 0, duration_ms: 1 });
    await drainTurn(registry, "op-compact-1");
    expect(normalizeJournalForVector(watching, windowStart, Date.now())).toEqual(CHAT_SESSION_VECTORS.compactionMidWatching);
    await registry.disposeAll();
  });

  /**
   * 압축 경계는 라이브에서도, 재접속에서도, 세션을 다시 열어 트랜스크립트를 재생할 때도 한 번씩 선다.
   * 라이브에서는 명령 턴이 없다는 이유로 버려졌고, 재접속한 화면은 모든 턴을 닫힌 것으로 다시 세우므로
   * 경계를 둘 턴을 상태로 추측하면 엉뚱한 줄에 붙는다. 재생은 system 줄을 통째로 버렸다. 재생된 경계는
   * 턴을 열거나 턴의 시간을 늘리지 않고, 플러그인의 압축은 메인 대화가 아니므로 서지 않는다.
   */
  it("draws each compaction boundary once — live, after resubscribe, and replayed from the transcript", async () => {
    const windowStart = Date.now();
    const stamp = (second: number) => new Date(Date.UTC(2026, 9, 6, 0, 0, second)).toISOString();
    // 실제 CLI 트랜스크립트의 줄 순서다(키만 읽어 확인). 자동 압축은 그것이 끊은 프롬프트 뒤에 경계를 적고
    // 첨부·요약을 거쳐 응답으로 이어지며, `/compact`는 경계·요약이 운반체 줄보다 먼저 적힌다.
    const transcriptPath = writeTranscript("sess-compact-auto", [
      { type: "user", message: { role: "user", content: "replayed ask" }, timestamp: stamp(0) },
      { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preTokens: 150_000, postTokens: 9_000, durationMs: 2_000 }, timestamp: stamp(1) },
      { type: "attachment", attachment: { type: "todo_reminder" }, timestamp: stamp(2) },
      { type: "user", isCompactSummary: true, message: { role: "user", content: "summary" }, timestamp: stamp(3) },
      { type: "attachment", attachment: { type: "todo_reminder" }, timestamp: stamp(4) },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "replayed working" }] }, timestamp: stamp(5) },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "replayed answer" }] }, timestamp: stamp(6) },
      { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "manual", preTokens: 60_000, postTokens: 5_000 }, timestamp: stamp(10) },
      { type: "user", isCompactSummary: true, message: { role: "user", content: "summary" }, timestamp: stamp(11) },
      { type: "user", isMeta: true, message: { role: "user", content: "<local-command-caveat>Caveat</local-command-caveat>" }, timestamp: stamp(12) },
      { type: "user", message: { role: "user", content: "<command-name>/compact</command-name>" }, timestamp: stamp(13) },
      { type: "user", message: { role: "user", content: "<local-command-stdout>Compacted</local-command-stdout>" }, timestamp: stamp(14) },
      { type: "system", subtype: "compact_boundary", isSidechain: true, compactMetadata: { trigger: "auto", preTokens: 40_000 }, timestamp: stamp(15) },
    ]);
    const configDir = tempDir("chat-compact-auto-");
    let child: ReturnType<typeof fakeSession> | null = null;
    const openSession = vi.fn(async () => {
      child = fakeSession([], {});
      return child;
    });
    const factory = vi.fn(async ({ models }: { readonly models: readonly string[] }) => ({
      configDir,
      models,
      openSession,
      dispose: vi.fn(async () => {}),
    }));
    const registry = new AgentChatRegistry(factory as never);
    const session = await registry.ensure("op-compact-auto", () => ({ ...seedFor(), history: legacyHistory("op-compact-auto", transcriptPath) }));
    const live: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => live.push(entry));

    session.send("keep going");
    await vi.waitFor(() => { expect(child).not.toBeNull(); });
    child!.emit({ type: "assistant", message: { content: [{ type: "text", text: "before" }] } });
    child!.emit({ type: "system", subtype: "status", status: "compacting" });
    child!.emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 120_000, post_tokens: 8_000, duration_ms: 1_500 } });
    child!.emit({ type: "assistant", message: { content: [{ type: "text", text: "after" }] } });
    child!.emit({ type: "result", subtype: "success", is_error: false, result: "after", num_turns: 1, duration_ms: 1 });
    await drainTurn(registry, "op-compact-auto");

    const late: AgentChatJournalEvent[] = [];
    session.subscribe((entry) => late.push(entry))();
    // 재생 턴 수와 시간은 경계가 없던 때와 같다 — 경계 줄은 턴을 열지 않고 첫 턴의 끝을 늘리지 않는다.
    expect(live.find(({ event }) => event.kind === "replay-end")?.event).toMatchObject({ turns: 1 });
    expect(live.find(({ event }) => event.kind === "turn-end")?.event).toMatchObject({ durationMs: 6_000 });
    const windowEnd = Date.now();
    expect(normalizeJournalForVector(live, windowStart, windowEnd)).toEqual(CHAT_SESSION_VECTORS.compactionBoundariesLive);
    expect(normalizeJournalForVector(late, windowStart, windowEnd)).toEqual(CHAT_SESSION_VECTORS.compactionBoundariesLate);
    await registry.disposeAll();
  });
});

it("reports an agy 400 once, accepts a quoted warning and preserves the objective caller across fresh sessions", async () => {
  const cwd = tempDir("chat-agy-caller-");
  const methodsLog = path.join(cwd, "methods.log");
  const warning = "\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n";
  const script = `
    const input = require('node:readline').createInterface({ input: process.stdin });
    let nextId = 0;
    input.on('line', (line) => {
      const { id, method, params } = JSON.parse(line);
      require('node:fs').appendFileSync(${JSON.stringify(methodsLog)}, method + '\\n');
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
      if (method === 'session/new') send({ id, result: { sessionId: 'agy-sess-' + (++nextId), configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'medium' }] } });
      if (method === 'session/load' || method === 'session/resume') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'medium' }] } });
      if (method === 'session/set_config_option') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: params.value ?? 'medium' }] } });
      if (method === 'session/prompt') {
        const warning = ${JSON.stringify(warning)};
        const chunks = params.prompt[0].text.includes('turn 1') ? [warning.slice(0, 12), warning.slice(12)] : ['Example:', warning];
        for (const text of chunks) send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
        send({ id, result: { stopReason: 'end_turn' } });
      }
      if (method === 'session/close') send({ id, result: {} });
    });
  `;
  const agyEnvs: Readonly<Record<string, string | undefined>>[] = [];
  const spawnProcess = vi.fn(({ env }: { readonly env: Readonly<Record<string, string | undefined>> }) => {
    agyEnvs.push(env);
    return spawn(process.execPath, ["-e", script], { stdio: "pipe" });
  });
  const { factory } = createFakeSdkFactory([
    { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
  ]);
  const previousCaller = process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
  process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = "parent-objective-must-not-leak";
  const objectiveId = "obj-runtime-neutral";
  const registry = new AgentChatRegistry(factory);
  try {
    const makeSeed = (model: string): AgentChatSessionSeed => ({
      ...seedFor(),
      cwd,
      model,
      effort: undefined,
      runtimes: { ...runtimesFor(cwd), stdio: { spawnProcess, agyExecutableOverride: () => process.execPath } },
    });
    const first = await registry.ensure(objectiveId, () => makeSeed("antigravity--gemini-4-neon"));
    const events: AgentChatJournalEvent[] = [];
    first.subscribe((entry) => events.push(entry));
    first.send("turn 1");
    await drainTurn(registry, objectiveId);
    const endings = () => events.filter(({ event }) => event.kind === "turn-end").map(({ event }) => event);
    const [end] = endings();
    expect(end).toMatchObject({ ok: false, failure: { error: "invalid-request", api_error: "INVALID_ARGUMENT" } });
    expect(end).not.toHaveProperty("answer");
    expect(events.some(({ event }) => event.kind === "text" && event.text === warning)).toBe(true);
    first.send("quote");
    await drainTurn(registry, objectiveId);
    expect(endings()).toMatchObject([end, { ok: true, answer: `Example:${warning}` }]);
    expect(agyEnvs[0]?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe(objectiveId);
    await registry.dispose(objectiveId);

    // 재기동은 지난 CLI 대화를 이어 가지 않는다 — 불러오기·재개 없이 새 세션을 연다.
    const reopened = await registry.ensure(objectiveId, () => makeSeed("antigravity--gemini-4-neon"));
    reopened.send("turn 2");
    await drainTurn(registry, objectiveId);
    expect(agyEnvs[1]?.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe(objectiveId);
    await registry.dispose(objectiveId);
    const methods = readFileSync(methodsLog, "utf8").split("\n");
    expect(methods.filter((method) => method === "session/prompt")).toHaveLength(3);
    expect(methods.filter((method) => method === "session/new")).toHaveLength(2);
    expect(methods).not.toContain("session/load");
    expect(methods).not.toContain("session/resume");

    const switched = await registry.ensure(objectiveId, () => makeSeed("opus[1m]"));
    switched.send("turn 3");
    await drainTurn(registry, objectiveId);
    const claudeOptions = vi.mocked(factory as (options: Record<string, unknown>) => unknown).mock.calls[0]![0] as { env: NodeJS.ProcessEnv };
    expect(claudeOptions.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID).toBe(objectiveId);
  } finally {
    if (previousCaller === undefined) delete process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID;
    else process.env.FLEET_CONSOLE_WORKSPACE_SESSION_ID = previousCaller;
    await registry.disposeAll();
  }
});

describe("dormant transcript history", () => {
  it("keeps an objective message tool and its result, and drops other tools", async () => {
    // 기록은 실경로의 전사록만 읽는다(링크로 바꿔치기한 파일을 따라가지 않는다).
    const dir = realpathSync(tempDir("chat-history-"));
    const file = path.join(dir, "t.jsonl");
    const lines = [
      { type: "assistant", timestamp: "2026-11-04T00:00:00.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "send-1", name: "mcp__fleet-objectives__message", input: { to: "Verifier", text: "Review this" } }] } },
      { type: "user", timestamp: "2026-11-04T00:00:01.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "send-1", content: "delivered" }] } },
      { type: "assistant", timestamp: "2026-11-04T00:00:02.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "bash-1", name: "Bash", input: { command: "ls" } }] } },
      { type: "user", timestamp: "2026-11-04T00:00:03.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "bash-1", content: "x" }] } },
    ];
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
    const history = await readTranscriptHistory(file, { limit: 50, maxBytes: 1_000_000 });
    const names = history?.entries.map((entry) => entry.event.kind === "tool" ? `tool:${entry.event.name}` : entry.event.kind) ?? [];
    expect(names).toEqual(["tool:mcp__fleet-objectives__message", "tool-result"]);
  });

  it("opens a replay turn for a roster delivery without a user bubble", () => {
    const member = "11111111-2222-3333-4444-555555555555";
    const relay = (id: string) => `[message from member Verifier (${member}) — reply with the fleet-member message tool, to: "${member}"]\nmessageId: ${id}\n\nReview this`;
    const lines = [
      { type: "user", timestamp: "2026-11-04T00:00:00.000Z", message: { role: "user", content: relay("m-1") } },
      { type: "assistant", timestamp: "2026-11-04T00:00:05.000Z", message: { role: "assistant", content: [{ type: "text", text: "Done" }] } },
      { type: "user", timestamp: "2026-11-04T00:01:00.000Z", message: { role: "user", content: relay("m-2") } },
      { type: "assistant", timestamp: "2026-11-04T00:01:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "Again" }] } },
    ];
    const emitted: string[] = [];
    const replayer = createTranscriptReplayer((raw) => chatReplayFromTranscriptLine(raw), (event) => {
      emitted.push(event.kind === "turn-end" && "durationMs" in event ? `turn-end:${event.durationMs}` : event.kind);
    });
    for (const line of lines) replayer.line(JSON.stringify(line));
    replayer.end();
    expect(replayer.turns()).toBe(2);
    expect(emitted).toEqual(["turn-start", "received", "text", "turn-end:5000", "turn-start", "received", "text", "turn-end:4000"]);
    expect(emitted).not.toContain("dispatch");
  });
});

describe("AgentChatRegistry — idle child eviction", () => {
  it("reclaims an idle Claude child without dropping subscribers and reopens every child as a new CLI session", async () => {
    const openRequests: Record<string, unknown>[] = [];
    const releasedTokens: number[] = [];
    const { factory, openSession } = createFakeSdkFactory([
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "first" }] } }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "second" }] } }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
      { messages: [{ type: "conversation_reset" }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "after clear" }] } }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ]);
    const recordingFactory = vi.fn(async (options: Record<string, unknown>) => {
      const sdk = await (factory as (opts: Record<string, unknown>) => Promise<{ openSession: (req: Record<string, unknown>) => Promise<unknown> }>)(options);
      return {
        ...sdk,
        openSession: vi.fn(async (req: Record<string, unknown>) => {
          openRequests.push(req);
          return sdk.openSession(req);
        }),
      };
    }) as never;
    const recorded = fakeHistory();

    const registry = new AgentChatRegistry(recordingFactory, { idleTtlMs: 50 });
    try {
      const chat = await registry.ensure("claude-idle", () => ({
        ...seedFor(),
        history: recorded.history,
        releaseFleetMcpServers: () => { releasedTokens.push(releasedTokens.length + 1); },
      }));
      const liveEvents: AgentChatJournalEvent[] = [];
      chat.subscribe((entry) => liveEvents.push(entry));

      // prepare-only 자식도 유휴면 회수하고 토큰을 돌려준다.
      const gen0 = chat.sessionGeneration;
      await chat.prepare();
      expect(chat.hasChild).toBe(true);
      expect(chat.sessionGeneration).toBe(gen0);
      await vi.waitFor(() => expect(chat.hasChild).toBe(false));
      expect(releasedTokens.length).toBe(1);

      const seenGenerations = new Set([gen0]);
      for (const text of ["turn 1", "turn 2"]) {
        chat.send(text);
        await drainTurn(registry, "claude-idle");
        seenGenerations.add(chat.sessionGeneration);
        await vi.waitFor(() => expect(chat.hasChild).toBe(false));
      }
      chat.send("/clear");
      await drainTurn(registry, "claude-idle");
      seenGenerations.add(chat.sessionGeneration);
      await vi.waitFor(() => expect(chat.hasChild).toBe(false));
      chat.send("after clear");
      await drainTurn(registry, "claude-idle");
      seenGenerations.add(chat.sessionGeneration);
      // 유휴 회수 뒤 새 자식과 `/clear` 경계마다 sessionGeneration이 갱신된다.
      expect(seenGenerations.size).toBe(5);

      // 어느 자식도 지난 CLI 대화를 잇거나 갈라 내거나 좌표를 못박지 않는다 — 회수 뒤의 자식은 늘 새 세션이다.
      expect(openSession).toHaveBeenCalledTimes(5);
      for (const request of openRequests) {
        for (const key of ["resume", "sessionId", "forkSession", "continue"]) expect(request).not.toHaveProperty(key);
      }
      // 기존 구독자는 자식이 바뀌어도 같은 원장을 계속 받는다.
      expect(liveEvents.some((entry) => entry.event.kind === "text" && entry.event.text === "second")).toBe(true);
      expect(liveEvents.some((entry) => entry.event.kind === "error" && entry.event.code === "chat_session_lost")).toBe(false);
      // 새 CLI 세션마다 대화 기록에 경계가 서고, 라이브 대화는 기록에 남는다.
      expect(recorded.boundaries.map((boundary) => boundary.reason)).toEqual(["open", "open", "open", "open", "clear", "open"]);
      expect(recorded.appended.some((event) => event.kind === "dispatch" && event.text === "turn 2")).toBe(true);
    } finally {
      await registry.disposeAll();
    }
  });

  it("finishes the running turn on the old account and opens a new CLI session before the next turn after an account or provider switch", async () => {
    const home = tempDir("chat-switch-");
    const homes = fakeHomes(home);
    const { factory, openSession, liveSession } = createFakeSdkFactory([
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "one" }] } }] },
      { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
      { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ]);
    const recorded = fakeHistory();
    const registry = new AgentChatRegistry(factory);
    try {
      const chat = await registry.ensure("switch", () => ({ ...seedFor(), runtimes: runtimesFor(home, homes), history: recorded.history }));
      chat.send("first");
      await vi.waitFor(() => expect(registry.isBusy("switch")).toBe(true));
      await vi.waitFor(() => expect(openSession).toHaveBeenCalledTimes(1));
      // 턴이 도는 사이 계정이 바뀌어도 그 턴은 연 세션에서 끝난다.
      homes.bump("claude");
      liveSession()!.emit({ type: "result", subtype: "success", is_error: false, duration_ms: 1 });
      await drainTurn(registry, "switch");
      expect(openSession).toHaveBeenCalledTimes(1);

      // 다음 턴 전에 새 CLI 세션을 연다.
      const genBeforeSwitch = chat.sessionGeneration;
      chat.send("second");
      await drainTurn(registry, "switch");
      expect(openSession).toHaveBeenCalledTimes(2);
      const genAfterSwitch = chat.sessionGeneration;
      expect(genAfterSwitch).not.toBe(genBeforeSwitch);

      // 판이 그대로면 같은 자식을 쓴다.
      chat.send("third");
      await drainTurn(registry, "switch");
      expect(openSession).toHaveBeenCalledTimes(2);
      expect(chat.sessionGeneration).toBe(genAfterSwitch);
      expect(recorded.boundaries.map((boundary) => boundary.reason)).toEqual(["open", "account-switch"]);
    } finally {
      await registry.disposeAll();
    }
  });

  it("never sends new input on the previous account while its background work lives, and switches once that work ends", async () => {
    const home = tempDir("chat-switch-bg-");
    const homes = fakeHomes(home);
    const { factory, openSession, sends, liveSession } = createFakeSdkFactory([
      { messages: [
        { type: "system", subtype: "task_started", task_id: "shell-a", task_type: "local_bash", description: "watch on account A" },
        { type: "result", subtype: "success", is_error: false, duration_ms: 1 },
      ] },
      { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ]);
    const registry = new AgentChatRegistry(factory, { idleTtlMs: null });
    try {
      const chat = await registry.ensure("switch-bg", () => ({ ...seedFor(), runtimes: runtimesFor(home, homes) }));
      const events: AgentChatStreamEvent[] = [];
      chat.subscribe((entry) => events.push(entry.event));
      chat.send("start job on A");
      await drainTurn(registry, "switch-bg");

      // 계정 B를 고르고(A 로그아웃 포함) 새 말을 보낸다. A의 작업이 살아 있으므로 A 자식에 보내지도, 몰래 접지도 않고 거절한다.
      homes.bump("claude");
      chat.send("on account B");
      await drainTurn(registry, "switch-bg");
      expect(sends).toEqual(["start job on A"]);
      expect(openSession).toHaveBeenCalledTimes(1);
      expect(events.filter((event) => event.kind === "error").map((event) => (event as { code: string }).code)).toContain("chat_account_switch_pending");
      expect(events.findLast((event) => event.kind === "turn-end")).toMatchObject({ ok: false, failure: { error: "account_switch_pending" } });

      // A의 작업이 끝나면 다음 말은 새 CLI 세션(계정 B)에서 돈다.
      liveSession()!.emit({ type: "system", subtype: "task_notification", task_id: "shell-a", status: "completed", summary: "done" });
      await vi.waitFor(() => expect(events.some((event) => event.kind === "job-end")).toBe(true));
      chat.send("on account B again");
      await drainTurn(registry, "switch-bg");
      expect(openSession).toHaveBeenCalledTimes(2);
      expect(sends).toEqual(["start job on A", "on account B again"]);
    } finally {
      await registry.disposeAll();
    }
  });

  it("re-checks the account right before sending when it changes while the child is opening", async () => {
    const home = tempDir("chat-switch-open-");
    const homes = fakeHomes(home);
    const { factory, sends } = createFakeSdkFactory([
      { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ]);
    let opens = 0;
    const switchingFactory = vi.fn(async (options: Record<string, unknown>) => {
      const sdk = await (factory as (opts: Record<string, unknown>) => Promise<{ openSession: (req: Record<string, unknown>) => Promise<unknown> }>)(options);
      return {
        ...sdk,
        openSession: vi.fn(async (req: Record<string, unknown>) => {
          const opened = await sdk.openSession(req);
          // 첫 자식이 열리는 사이 사람이 계정을 바꾼다.
          if (opens++ === 0) homes.bump("claude");
          return opened;
        }),
      };
    }) as never;
    const recorded = fakeHistory();
    const registry = new AgentChatRegistry(switchingFactory);
    try {
      const chat = await registry.ensure("switch-open", () => ({ ...seedFor(), runtimes: runtimesFor(home, homes), history: recorded.history }));
      chat.send("hello");
      await drainTurn(registry, "switch-open");
      // 이전 계정으로 연 자식에는 보내지 않고, 새 계정의 자식이 그 말을 한 번만 받는다.
      expect(opens).toBe(2);
      expect(sends).toEqual(["hello"]);
      expect(recorded.boundaries.map((boundary) => boundary.reason)).toEqual(["open", "account-switch"]);
    } finally {
      await registry.disposeAll();
    }
  });

  it("reclaims an idle Antigravity child and reopens it as a new ACP session without loading history", async () => {
    const cwd = tempDir("chat-idle-agy-");
    const methodLog = path.join(cwd, "methods.log");
    const script = `
      const fs = require('node:fs');
      const input = require('node:readline').createInterface({ input: process.stdin });
      input.on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        fs.appendFileSync(${JSON.stringify(methodLog)}, JSON.stringify({ method, sessionId: params?.sessionId ?? null }) + '\\n');
        const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
        if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
        if (method === 'session/new') send({ id, result: { sessionId: 'agy-idle-1', configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'medium' }] } });
        if (method === 'session/resume') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'medium' }] } });
        if (method === 'session/set_config_option') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: params.value ?? 'medium' }] } });
        if (method === 'session/prompt') {
          send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply:' + params.sessionId } } } });
          send({ id, result: { stopReason: 'end_turn' } });
        }
        if (method === 'session/close') send({ id, result: {} });
      });
    `;
    const spawnProcess = vi.fn(() => spawn(process.execPath, ["-e", script], { stdio: "pipe" }));
    const { factory } = createFakeSdkFactory([]);
    const registry = new AgentChatRegistry(factory, { idleTtlMs: 80 });
    try {
      const chat = await registry.ensure("agy-idle", () => ({
        ...seedFor(),
        cwd,
        model: "antigravity--gemini-4-neon",
        effort: undefined,
        runtimes: { ...runtimesFor(cwd), stdio: { spawnProcess, agyExecutableOverride: () => process.execPath } },
      }));
      const liveEvents: AgentChatJournalEvent[] = [];
      chat.subscribe((entry) => liveEvents.push(entry));

      chat.send("first agy turn");
      await drainTurn(registry, "agy-idle");
      expect(chat.hasChild).toBe(true);

      await vi.waitFor(() => expect(chat.hasChild).toBe(false));
      expect(liveEvents.some((entry) => entry.event.kind === "error" && entry.event.code === "chat_session_lost")).toBe(false);

      chat.send("second agy turn");
      await drainTurn(registry, "agy-idle");
      expect(spawnProcess).toHaveBeenCalledTimes(2);
      const calls = readFileSync(methodLog, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method: string; sessionId: string | null });
      expect(calls.filter((call) => call.method === "session/new")).toHaveLength(2);
      expect(calls.filter((call) => call.method === "session/close")).toHaveLength(1);
      expect(calls.filter((call) => call.method === "session/resume")).toEqual([]);
      expect(calls.filter((call) => call.method === "session/load")).toEqual([]);
      expect(liveEvents.filter((entry) => entry.event.kind === "text" && entry.event.text === "reply:agy-idle-1")).toHaveLength(2);
    } finally {
      await registry.disposeAll();
    }
  });

  it("protects active turns, background jobs, and scheduled wakeups from idle eviction, then reclaims once idle", async () => {
    const claudeHome = tempDir("chat-idle-protect-");
    const { factory, liveSession } = createFakeSdkFactory([
      // Turn 1은 수동으로 열릴 때까지 진행 중 상태를 유지하고, 끝날 때 백그라운드 잡을 남긴다.
      { messages: [{ type: "system", subtype: "init", session_id: "sid-prot" }] },
    ]);
    const registry = new AgentChatRegistry(factory, { idleTtlMs: 50 });
    try {
      const chat = await registry.ensure("protected", () => freshSeedFor(claudeHome));
      chat.send("long turn");
      await vi.waitFor(() => expect(liveSession()).not.toBeNull());
      const live = liveSession()!;

      // 진행 중 턴은 유휴 TTL을 넘겨도 회수되지 않는다.
      await new Promise((resolve) => setTimeout(resolve, 110));
      expect(chat.hasChild).toBe(true);

      // 백그라운드 잡이 살아 있는 채로 턴이 닫혀도 회수되지 않는다.
      live.emit(
        { type: "system", subtype: "task_started", task_id: "bg-1", task_type: "local_agent", description: "bg worker" },
        { type: "result", subtype: "success", is_error: false, duration_ms: 5 },
      );
      await drainTurn(registry, "protected");
      await new Promise((resolve) => setTimeout(resolve, 110));
      expect(chat.hasChild).toBe(true);

      // 백그라운드 잡이 끝나면 유휴 만료로 회수된다.
      live.emit({ type: "system", subtype: "task_notification", task_id: "bg-1", status: "completed", summary: "done" });
      await vi.waitFor(() => expect(chat.hasChild).toBe(false));

      // ScheduleWakeup 성공 뒤에는 예약 깨움 대기 중이므로 회수되지 않고, 다음 턴이 끝나면 회수된다.
      const wakeFactory = createFakeSdkFactory([
        {
          messages: [
            { type: "assistant", message: { content: [{ type: "tool_use", id: "w-1", name: "ScheduleWakeup", input: { delaySeconds: 30 } }] } },
            { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w-1", content: "scheduled", is_error: false }] } },
            { type: "result", subtype: "success", is_error: false, duration_ms: 2 },
          ],
        },
        { messages: [{ type: "result", subtype: "success", is_error: false, duration_ms: 2 }] },
      ]);
      const wakeRegistry = new AgentChatRegistry(wakeFactory.factory, { idleTtlMs: 50 });
      try {
        const wakeChat = await wakeRegistry.ensure("scheduled", () => freshSeedFor(claudeHome));
        wakeChat.send("schedule wake");
        await drainTurn(wakeRegistry, "scheduled");
        await new Promise((resolve) => setTimeout(resolve, 110));
        expect(wakeChat.hasChild).toBe(true);

        wakeChat.send("after wake");
        await drainTurn(wakeRegistry, "scheduled");
        await vi.waitFor(() => expect(wakeChat.hasChild).toBe(false));
      } finally {
        await wakeRegistry.disposeAll();
      }
    } finally {
      await registry.disposeAll();
    }
  });

  it("serializes a send racing with in-flight idle eviction without double-opening or losing the turn", async () => {
    const claudeHome = tempDir("chat-idle-race-");
    const projectDir = path.join(claudeHome, "projects", "-tmp-workspace");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, "sid-race.jsonl"), JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "t1" }] } }) + "\n");

    let occupied = false;
    let releaseClose: (() => void) | null = null;
    let closeStarted!: () => void;
    const closeStartedPromise = new Promise<void>((resolve) => { closeStarted = resolve; });
    const openRequests: Record<string, unknown>[] = [];
    const turns: FakeTurn[] = [
      { messages: [{ type: "system", subtype: "init", session_id: "sid-race" }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
      { messages: [{ type: "assistant", message: { content: [{ type: "text", text: "raced ok" }] } }, { type: "result", subtype: "success", is_error: false, duration_ms: 1 }] },
    ];
    let opens = 0;
    let disposes = 0;
    const openSession = vi.fn(async (request: Record<string, unknown>) => {
      if (occupied) throw new Error("A turn or session is already running on this instance.");
      occupied = true;
      opens += 1;
      openRequests.push(request);
      const inner = fakeSession(turns);
      return {
        ...inner,
        close: () => {
          inner.close();
        },
      };
    });
    const factory = (async ({ models }: { readonly models: readonly string[] }) => ({
      configDir: claudeHome,
      models,
      startTurn: async () => { throw new Error("session only"); },
      openSession,
      dispose: async () => {
        disposes += 1;
        if (disposes === 1) {
          closeStarted();
          await new Promise<void>((resolve) => { releaseClose = resolve; });
        }
        occupied = false;
      },
    })) as never;

    const registry = new AgentChatRegistry(factory, { idleTtlMs: 40 });
    try {
      const chat = await registry.ensure("race", () => freshSeedFor(claudeHome));
      const events: AgentChatJournalEvent[] = [];
      chat.subscribe((entry) => events.push(entry));
      chat.send("turn 1");
      await drainTurn(registry, "race");

      // 유휴 회수가 close()를 진행하는 도중에 새 입력이 도착한다.
      await closeStartedPromise;
      expect(chat.hasChild).toBe(true);
      chat.send("racing turn");
      await new Promise((resolve) => setTimeout(resolve, 20));
      // 이전 자식 종료가 끝나기 전에는 두 번째 openSession을 호출하지 않는다.
      expect(openSession).toHaveBeenCalledTimes(1);

      releaseClose!();
      await drainTurn(registry, "race");
      expect(openSession).toHaveBeenCalledTimes(2);
      // 회수 뒤의 자식은 지난 CLI 대화를 잇지 않는 새 세션이다.
      expect(openRequests[1]).not.toHaveProperty("resume");
      expect(events.some((entry) => entry.event.kind === "text" && entry.event.text === "raced ok")).toBe(true);
    } finally {
      await registry.disposeAll();
    }
  });

  it("keeps a background shell job reported as idle alive on atomic ifIdle dispose, reclaims after job end, and preserves forced dispose", async () => {
    const claudeHome = tempDir("chat-ifidle-shell-");
    const workingLog: boolean[] = [];
    const bgLog: boolean[] = [];
    const { factory, liveSession } = createFakeSdkFactory([
      {
        messages: [
          { type: "system", subtype: "init", session_id: "sid-shell" },
          { type: "system", subtype: "task_started", task_id: "shell-1", task_type: "local_bash", description: "build watcher" },
          { type: "result", subtype: "success", is_error: false, duration_ms: 2 },
        ],
      },
      {
        messages: [
          { type: "system", subtype: "init", session_id: "sid-force" },
          { type: "system", subtype: "task_started", task_id: "shell-2", task_type: "local_bash", description: "forced stop job" },
          { type: "result", subtype: "success", is_error: false, duration_ms: 2 },
        ],
      },
    ]);
    const registry = new AgentChatRegistry(factory, { idleTtlMs: null });
    try {
      const chat = await registry.ensure("shell-bg", () => ({
        ...freshSeedFor(claudeHome),
        reportActivity: (working) => { workingLog.push(working); return true; },
        reportBackgroundPending: (pending) => { bgLog.push(pending); },
      }));
      chat.send("start background shell");
      await drainTurn(registry, "shell-bg");
      // 활동 보고는 idle이고 백그라운드 대기 배지도 false(셸 잡)지만 liveJobs는 살아 있다.
      expect(workingLog.at(-1)).toBe(false);
      expect(bgLog.every((pending) => pending === false)).toBe(true);

      const genBefore = registry.generation("shell-bg");
      await registry.dispose("shell-bg", { ifIdle: true });
      expect(registry.has("shell-bg")).toBe(true);
      expect(chat.hasChild).toBe(true);
      expect(registry.generation("shell-bg")).toBe(genBefore);

      // 셸 잡이 종료되면 유휴 전용 dispose가 즉시 회수한다.
      liveSession()!.emit({ type: "system", subtype: "task_notification", task_id: "shell-1", status: "completed", summary: "done" });
      await vi.waitFor(async () => {
        await registry.dispose("shell-bg", { ifIdle: true });
        expect(chat.hasChild).toBe(false);
      });
      expect(registry.get("shell-bg")).toBe(chat);

      // 기존 강제 dispose(stop/archive 경로)는 셸 잡이 있어도 즉시 회수한다.
      const forced = await registry.ensure("shell-force", () => freshSeedFor(claudeHome));
      forced.send("start another shell");
      await drainTurn(registry, "shell-force");
      await registry.dispose("shell-force");
      expect(registry.has("shell-force")).toBe(false);
      expect(forced.hasChild).toBe(false);
    } finally {
      await registry.disposeAll();
    }
  });

  it("invalidates cached chat catalog when retiring a session across runtime switches", async () => {
    const claudeHome = tempDir("chat-retire-catalog-");
    let openCount = 0;
    let activeSession: ReturnType<typeof fakeSession> | null = null;
    const catalogs: FakeCatalog[] = [
      {
        commands: [
          { name: "compact", description: "Compact", argumentHint: "", aliases: [] },
          { name: "claude-only", description: "Claude command", argumentHint: "", aliases: [] },
        ],
        agents: [{ name: "claude-agent", description: "Claude agent", model: null }],
        skills: [{ name: "claude-only", description: "Claude command", argumentHint: "", aliases: [] }],
      },
      {
        commands: [{ name: "agy-cmd", description: "Agy command", argumentHint: "", aliases: [] }],
        agents: [{ name: "agy-agent", description: "Agy agent", model: null }],
        skills: [],
      },
    ];
    const openSession = vi.fn(async () => {
      const catalog = catalogs[Math.min(openCount++, catalogs.length - 1)]!;
      const session = fakeSession([], { catalog });
      activeSession = session;
      return session;
    });
    const factory = vi.fn(async (options: { readonly models: readonly string[] }) => ({
      configDir: claudeHome,
      models: options.models,
      startTurn: async () => { throw new Error("unused"); },
      openSession,
      dispose: async () => {},
    }));
    const registry = new AgentChatRegistry(factory as never, { idleTtlMs: null });
    try {
      const chat = await registry.ensure("catalog-retire", () => freshSeedFor(claudeHome));
      const first = await chat.readCatalog();
      expect(first?.skills.map((entry) => entry.name)).toContain("claude-only");
      expect(first?.agents.map((entry) => entry.name)).toEqual(["claude-agent"]);

      // 세션 퇴역(런타임 전환·자식 종료) 시 이전 카탈로그 캐시가 무효화된다.
      activeSession!.close();
      await vi.waitFor(() => expect(chat.hasChild).toBe(false));

      const second = await chat.readCatalog();
      expect(openSession).toHaveBeenCalledTimes(2);
      expect(second?.skills.map((entry) => entry.name)).not.toContain("claude-only");
      expect(second?.unclassified).toContain("agy-cmd");
      expect(second?.agents.map((entry) => entry.name)).toEqual(["agy-agent"]);
    } finally {
      await registry.disposeAll();
    }
  });

  it("resumes the latest same-account CLI session after idle eviction with board delta, resets on A->B->A switch, and honors cold/stale limits", async () => {
    const dataDir = tempDir("chat-resume-store-");
    const cwd = path.join(dataDir, "work");
    const homeA = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-a");
    const homeB = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-b");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(homeA, { recursive: true });
    mkdirSync(homeB, { recursive: true });

    let now = 1_700_000_000_000;
    let activeAccount: "a" | "b" = "a";
    let revision = 0;
    let boardUpdatedAt = now - 10_000;
    const store = createCliSessionStore({ consoleDataDir: dataDir, now: () => now });

    const sid1 = "11111111-1111-4111-8111-111111111111";
    const sid2 = "22222222-2222-4222-8222-222222222222";
    const sid3 = "33333333-3333-4333-8333-333333333333";
    const writeTranscript = (home: string, sid: string) => {
      const dir = path.join(home, "projects", claudeProjectKey(cwd));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${sid}.jsonl`), `${JSON.stringify({ type: "user", text: "ok" })}\n`);
    };

    const openedRequests: Record<string, unknown>[] = [];
    const receivedPrompts: string[] = [];
    const sessionIds = [sid1, sid1, sid2, sid3];
    let openIdx = 0;
    const factory = (async ({ models, home }: { readonly models: readonly string[]; readonly home: { readonly configDir: string } }) => ({
      configDir: home.configDir,
      models,
      startTurn: async () => { throw new Error("unused"); },
      openSession: async (request: Record<string, unknown>) => {
        openedRequests.push(request);
        const sid = (typeof request.resume === "string" ? request.resume : sessionIds[openIdx]) ?? sid3;
        openIdx += 1;
        writeTranscript(home.configDir, sid);
        const queue: Record<string, unknown>[] = [];
        let wake: (() => void) | null = null;
        let closed = false;
        const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
        return {
          send: (text: string) => {
            receivedPrompts.push(text);
            push(
              { type: "system", subtype: "init", session_id: sid },
              { type: "assistant", message: { content: [{ type: "text", text: `ok:${sid}` }] } },
              { type: "result", subtype: "success", is_error: false, duration_ms: 5, result: `ok:${sid}` },
            );
          },
          interrupt: async () => {},
          stopTask: async () => {},
          backgroundTasks: async () => false,
          getContextUsage: async () => ({ total: 20_000, max: 200_000, model: "opus", compactAt: null, categories: [], memoryFiles: [], mcpTools: [], skills: [] }),
          supportedCommands: async () => [],
          supportedAgents: async () => [],
          reloadSkills: async () => [],
          setModel: async () => {},
          applySessionSettings: async () => {},
          close: () => { closed = true; wake?.(); wake = null; },
          async *[Symbol.asyncIterator]() {
            while (!closed || queue.length > 0) {
              if (queue.length > 0) { yield queue.shift()!; continue; }
              await new Promise<void>((resolve) => { wake = resolve; });
            }
          },
        };
      },
      dispose: async () => {},
    }));

    const objectiveId = "obj-resume-1";
    const registry = new AgentChatRegistry(factory as never, { idleTtlMs: null });
    try {
      const chat = await registry.ensure(objectiveId, () => ({
        ...seedFor(),
        cwd,
        runtimes: {
          homes: {
            resolve: async () => activeAccount === "a"
              ? { home: homeA, accountId: "acct-a", accountKey: "claude:acct-a:k1" }
              : { home: homeB, accountId: "acct-b", accountKey: "claude:acct-b:k2" },
            revision: () => revision,
          },
        },
        cliSession: {
          role: () => "commander",
          readBoardUpdatedAt: () => boardUpdatedAt,
          evaluate: (req) => store.evaluate(objectiveId, req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record(objectiveId, s),
          trackOwned: (a) => store.trackOwned(objectiveId, a),
          clearCurrent: () => store.clearCurrent(objectiveId),
          decorateOpeningPrompt: (opening, prompt) => opening.mode === "resumed"
            ? (boardUpdatedAt > (opening.lastBoardUpdatedAt ?? 0) ? `[DELTA]\n${prompt}` : prompt)
            : (opening.hadPriorSession ? `[FRESH]\n${prompt}` : prompt),
        },
      }));

      // Turn 1 on Account A -> persists sid1 with boardUpdatedAt frozen at turn-end
      chat.send("turn 1");
      await drainTurn(registry, objectiveId);
      expect(openedRequests[0]).toMatchObject({ persistSession: true });
      expect(openedRequests[0]?.resume).toBeUndefined();

      // Board changes BEFORE idle eviction (Turn 1 end -> board edit -> reclaimIdleChild):
      // reclaimIdleChild must NOT overwrite lastBoardUpdatedAt with the unseen board edit.
      now += 30_000;
      boardUpdatedAt = now;
      await chat.reclaimIdleChild();
      now += 30_000;
      chat.send("turn 2");
      await drainTurn(registry, objectiveId);
      expect(openedRequests[1]).toMatchObject({ persistSession: true, resume: sid1 });
      expect(receivedPrompts[1]).toContain("[DELTA]");
      expect(receivedPrompts[1]).not.toContain("[FRESH]");

      // Switch Account A -> B -> opens fresh sid2 (clears A as current)
      activeAccount = "b";
      revision += 1;
      now += 60_000;
      chat.send("turn 3 on B");
      await drainTurn(registry, objectiveId);
      expect(openedRequests[2]?.resume).toBeUndefined();
      expect(receivedPrompts[2]).toContain("[FRESH]");

      // Switch Account B -> A -> must NOT resurrect stale A (sid1); opens fresh sid3
      activeAccount = "a";
      revision += 1;
      now += 60_000;
      chat.send("turn 4 back on A");
      await drainTurn(registry, objectiveId);
      expect(openedRequests[3]?.resume).toBeUndefined();
      expect(receivedPrompts[3]).toContain("[FRESH]");

      // Verify strict account matching (no wildcard antigravity:default/empty) and measured cache-cost limits
      expect(sameAccountKey("antigravity:default", "antigravity:abc123")).toBe(false);
      expect(sameAccountKey("antigravity:abc123", "antigravity:default")).toBe(false);
      expect(sameAccountKey("", "")).toBe(false);
      expect(sameAccountKey("antigravity:abc123", "antigravity:abc123")).toBe(true);
      expect(sameAccountKey("antigravity:abc123", "antigravity:def456")).toBe(false);

      const saved = (await store.read(objectiveId))!.current!;
      const req = {
        runtime: "claude" as const,
        provider: "claude" as const,
        accountKey: "claude:acct-a:k1",
        home: homeA,
        cwd,
        role: "commander" as const,
        model: saved.model,
        instructionsHash: saved.instructionsHash,
        targetContextWindow: 1_000_000,
      };
      // Warm cap: 140k on Claude, 200k on Codex and Antigravity.
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 140_000, lastActiveAt: now - 120_000 }, { ...req, now }, DEFAULT_CLI_RESUME_POLICY)).toMatchObject({ eligible: true, tier: "warm" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 140_001, lastActiveAt: now - 120_000 }, { ...req, now }, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "warm_context_too_large" });
      for (const runtime of ["codex", "antigravity"] as const) {
        const otherSaved = { ...saved, runtime, provider: runtime, accountKey: `${runtime}:acct-a` };
        const otherReq = { ...req, runtime, provider: runtime, accountKey: `${runtime}:acct-a`, now };
        expect(evaluateResumeCandidate({ ...otherSaved, lastContextTokens: 200_000, lastActiveAt: now - 120_000 }, otherReq, DEFAULT_CLI_RESUME_POLICY)).toMatchObject({ eligible: true, tier: "warm" });
        expect(evaluateResumeCandidate({ ...otherSaved, lastContextTokens: 200_001, lastActiveAt: now - 120_000 }, otherReq, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "warm_context_too_large" });
      }
      // Within 5 min, a changed model or instructionsHash invalidates the prompt cache -> cold cap (120k) applies.
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 130_000, lastActiveAt: now - 120_000 }, { ...req, model: "sonnet[1m]", now }, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "cold_context_too_large" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 88_000, lastActiveAt: now - 120_000 }, { ...req, model: "sonnet[1m]", now }, DEFAULT_CLI_RESUME_POLICY)).toMatchObject({ eligible: true, tier: "cold" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 130_000, lastActiveAt: now - 120_000 }, { ...req, instructionsHash: "different-hash", now }, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "cold_context_too_large" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 88_000, lastActiveAt: now - 120_000 }, { ...req, instructionsHash: "different-hash", now }, DEFAULT_CLI_RESUME_POLICY)).toMatchObject({ eligible: true, tier: "cold" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 88_000, lastActiveAt: now - 15 * 60_000 }, { ...req, now }, DEFAULT_CLI_RESUME_POLICY)).toMatchObject({ eligible: true, tier: "cold" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 130_000, lastActiveAt: now - 15 * 60_000 }, { ...req, now }, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "cold_context_too_large" });
      expect(evaluateResumeCandidate({ ...saved, lastContextTokens: 20_000, lastActiveAt: now - 3 * 60 * 60_000 }, { ...req, now }, DEFAULT_CLI_RESUME_POLICY)).toEqual({ eligible: false, reason: "stale" });
    } finally {
      await registry.disposeAll();
    }
  });

  it("clears prior current session when a new fresh session starts work and crashes mid-turn, preventing resurrection while tracking cleanup", async () => {
    const dataDir = tempDir("chat-crash-no-resurrect-");
    const cwd = path.join(dataDir, "work");
    const homeA = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-a");
    const homeB = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-b");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(homeA, { recursive: true });
    mkdirSync(homeB, { recursive: true });

    const sid1 = "66666666-6666-4666-8666-666666666666";
    const sid2 = "77777777-7777-4777-8777-777777777777";
    const sid3 = "88888888-8888-4888-8888-888888888888";
    const writeTranscript = (home: string, sid: string) => {
      const dir = path.join(home, "projects", claudeProjectKey(cwd));
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${sid}.jsonl`), `${JSON.stringify({ type: "user", text: "ok" })}\n`);
    };

    let activeAccount: "a" | "b" = "a";
    let revision = 0;
    const store = createCliSessionStore({ consoleDataDir: dataDir });
    const opened: Record<string, unknown>[] = [];
    let call = 0;
    const factory = (async ({ models, home }: { readonly models: readonly string[]; readonly home: { readonly configDir: string } }) => ({
      configDir: home.configDir,
      models,
      startTurn: async () => { throw new Error("unused"); },
      openSession: async (request: Record<string, unknown>) => {
        opened.push(request);
        call += 1;
        const myCall = call;
        const sid = myCall === 1 ? sid1 : myCall === 2 ? sid2 : sid3;
        writeTranscript(home.configDir, sid);
        const queue: Record<string, unknown>[] = [];
        let wake: (() => void) | null = null;
        let closed = false;
        const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
        return {
          send: () => {
            if (myCall === 2) {
              // Emit init + partial text, then crash mid-turn without a result
              push(
                { type: "system", subtype: "init", session_id: sid2 },
                { type: "assistant", message: { content: [{ type: "text", text: "partial before crash" }] } },
              );
              closed = true;
              wake?.();
              return;
            }
            push(
              { type: "system", subtype: "init", session_id: sid },
              { type: "assistant", message: { content: [{ type: "text", text: `ok:${sid}` }] } },
              { type: "result", subtype: "success", is_error: false, duration_ms: 4, result: `ok:${sid}` },
            );
          },
          interrupt: async () => {},
          stopTask: async () => {},
          backgroundTasks: async () => false,
          getContextUsage: async () => null,
          supportedCommands: async () => [],
          supportedAgents: async () => [],
          reloadSkills: async () => [],
          setModel: async () => {},
          applySessionSettings: async () => {},
          close: () => { closed = true; wake?.(); wake = null; },
          async *[Symbol.asyncIterator]() {
            while (!closed || queue.length > 0) {
              if (queue.length > 0) { yield queue.shift()!; continue; }
              await new Promise<void>((resolve) => { wake = resolve; });
            }
          },
        };
      },
      dispose: async () => {},
    }));

    const objectiveId = "obj-crash-guard";
    const registry = new AgentChatRegistry(factory as never, { idleTtlMs: null });
    try {
      const chat = await registry.ensure(objectiveId, () => ({
        ...seedFor(),
        cwd,
        runtimes: {
          homes: {
            resolve: async () => activeAccount === "a"
              ? { home: homeA, accountId: "acct-a", accountKey: "claude:acct-a:k1" }
              : { home: homeB, accountId: "acct-b", accountKey: "claude:acct-b:k2" },
            revision: () => revision,
          },
        },
        cliSession: {
          role: () => "commander",
          evaluate: (req) => store.evaluate(objectiveId, req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record(objectiveId, s),
          trackOwned: (a) => store.trackOwned(objectiveId, a),
          clearCurrent: () => store.clearCurrent(objectiveId),
        },
      }));

      // Turn 1 on A completes -> current = sid1
      chat.send("turn 1 on A");
      await drainTurn(registry, objectiveId);
      expect((await store.read(objectiveId))?.current?.sessionId).toBe(sid1);

      // Switch to B, start Turn 2 (fresh sid2), and crash mid-turn before result
      activeAccount = "b";
      revision += 1;
      chat.send("turn 2 on B crashes");
      await drainTurn(registry, objectiveId);
      const afterCrash = await store.read(objectiveId);
      expect(afterCrash?.current).toBeNull();
      expect(afterCrash?.owned.map((a) => a.sessionId)).toEqual(expect.arrayContaining([sid1, sid2]));

      // Switch back to A -> sid1 MUST NOT resurrect; opens fresh sid3
      activeAccount = "a";
      revision += 1;
      chat.send("turn 3 back on A");
      await drainTurn(registry, objectiveId);
      expect(opened[2]?.resume).toBeUndefined();
      expect((await store.read(objectiveId))?.current?.sessionId).toBe(sid3);

      // Now turn 4 on the SAME child (sid3) crashes mid-turn, followed by dispose():
      // dispose() must NOT re-persist the invalidated sid3 back into current.
      await registry.dispose(objectiveId);
      let sameChildTurn = 0;
      const crashOnSecondTurnFactory = (async ({ models, home }: { readonly models: readonly string[]; readonly home: { readonly configDir: string } }) => ({
        configDir: home.configDir,
        models,
        startTurn: async () => { throw new Error("unused"); },
        openSession: async () => {
          writeTranscript(home.configDir, sid3);
          const queue: Record<string, unknown>[] = [];
          let wake: (() => void) | null = null;
          let closed = false;
          const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
          return {
            send: () => {
              sameChildTurn += 1;
              if (sameChildTurn === 1) {
                push(
                  { type: "system", subtype: "init", session_id: sid3 },
                  { type: "assistant", message: { content: [{ type: "text", text: "ok1" }] } },
                  { type: "result", subtype: "success", is_error: false, duration_ms: 3, result: "ok1" },
                );
                return;
              }
              push({ type: "assistant", message: { content: [{ type: "text", text: "partial before disconnect" }] } });
              closed = true;
              wake?.();
            },
            interrupt: async () => {},
            stopTask: async () => {},
            backgroundTasks: async () => false,
            getContextUsage: async () => null,
            supportedCommands: async () => [],
            supportedAgents: async () => [],
            reloadSkills: async () => [],
            setModel: async () => {},
            applySessionSettings: async () => {},
            close: () => { closed = true; wake?.(); wake = null; },
            async *[Symbol.asyncIterator]() {
              while (!closed || queue.length > 0) {
                if (queue.length > 0) { yield queue.shift()!; continue; }
                await new Promise<void>((resolve) => { wake = resolve; });
              }
            },
          };
        },
        dispose: async () => {},
      }));
      const reg2 = new AgentChatRegistry(crashOnSecondTurnFactory as never, { idleTtlMs: null });
      try {
        const chat2 = await reg2.ensure(objectiveId, () => ({
          ...seedFor(),
          cwd,
          runtimes: { homes: { resolve: async () => ({ home: homeA, accountId: "acct-a", accountKey: "claude:acct-a:k1" }), revision: () => 0 } },
          cliSession: {
            role: () => "commander",
            evaluate: (req) => store.evaluate(objectiveId, req),
            preflight: (s) => store.preflight(s),
            record: (s) => store.record(objectiveId, s),
            trackOwned: (a) => store.trackOwned(objectiveId, a),
            clearCurrent: () => store.clearCurrent(objectiveId),
          },
        }));
        chat2.send("t1 ok");
        await drainTurn(reg2, objectiveId);
        expect((await store.read(objectiveId))?.current?.sessionId).toBe(sid3);
        chat2.send("t2 disconnects mid-turn");
        await drainTurn(reg2, objectiveId);
        expect((await store.read(objectiveId))?.current).toBeNull();
        await reg2.dispose(objectiveId);
        expect((await store.read(objectiveId))?.current).toBeNull();
      } finally {
        await reg2.disposeAll();
      }

      // Permanent purge deletes all three (including crashed sid2!)
      await store.purgeObjective(objectiveId);
      expect(existsSync(path.join(homeA, "projects", claudeProjectKey(cwd), `${sid1}.jsonl`))).toBe(false);
      expect(existsSync(path.join(homeB, "projects", claudeProjectKey(cwd), `${sid2}.jsonl`))).toBe(false);
      expect(existsSync(path.join(homeA, "projects", claudeProjectKey(cwd), `${sid3}.jsonl`))).toBe(false);
    } finally {
      await registry.disposeAll();
    }
  });

  it("falls back losslessly to a fresh session on lazy resume rejection without losing or duplicating the human message", async () => {
    const dataDir = tempDir("chat-resume-fallback-");
    const cwd = path.join(dataDir, "work");
    const home = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-a");
    const sid = "44444444-4444-4444-8444-444444444444";
    const freshSid = "55555555-5555-4555-8555-555555555555";
    mkdirSync(cwd, { recursive: true });
    const projDir = path.join(home, "projects", claudeProjectKey(cwd));
    mkdirSync(projDir, { recursive: true });
    writeFileSync(path.join(projDir, `${sid}.jsonl`), `${JSON.stringify({ type: "user", text: "prior" })}\n`);

    const now = 1_700_000_000_000;
    const store = createCliSessionStore({ consoleDataDir: dataDir, now: () => now });
    const objectiveId = "obj-fallback-1";
    await store.record(objectiveId, {
      runtime: "claude", provider: "claude", accountKey: "claude:acct-a:k1", home, cwd, role: "commander",
      sessionId: sid, model: "opus[1m]", effort: null, instructionsHash: "preset", lastActiveAt: now - 30_000, turns: 1,
    });

    const received: { resume: unknown; prompt: string }[] = [];
    const steered: string[] = [];
    let releaseLazyFailure: (() => void) | null = null;
    const factory = (async ({ models }: { readonly models: readonly string[] }) => ({
      configDir: home,
      models,
      startTurn: async () => { throw new Error("unused"); },
      openSession: async (request: Record<string, unknown>) => {
        const queue: Record<string, unknown>[] = [];
        let wake: (() => void) | null = null;
        let closed = false;
        const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
        return {
          send: (text: string) => {
            received.push({ resume: request.resume, prompt: text });
            if (request.resume === sid) {
              // Hold the lazy startup rejection briefly so a follow-up message arrives before output.
              releaseLazyFailure = () => {
                push({
                  type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0,
                  startup_failure_reason: "resume_target_not_found",
                  errors: [`No conversation found with session ID: ${sid}`],
                });
                closed = true;
                wake?.();
              };
              return;
            }
            push(
              { type: "system", subtype: "init", session_id: freshSid },
              { type: "assistant", message: { content: [{ type: "text", text: `recovered:${text}` }] } },
              { type: "result", subtype: "success", is_error: false, duration_ms: 4, result: `recovered:${text}` },
            );
          },
          sendCommand: (text: string) => { steered.push(text); },
          interrupt: async () => {},
          stopTask: async () => {},
          backgroundTasks: async () => false,
          getContextUsage: async () => null,
          supportedCommands: async () => [],
          supportedAgents: async () => [],
          reloadSkills: async () => [],
          setModel: async () => {},
          applySessionSettings: async () => {},
          close: () => { closed = true; wake?.(); wake = null; },
          async *[Symbol.asyncIterator]() {
            while (!closed || queue.length > 0) {
              if (queue.length > 0) { yield queue.shift()!; continue; }
              await new Promise<void>((resolve) => { wake = resolve; });
            }
          },
        };
      },
      dispose: async () => {},
    }));

    const registry = new AgentChatRegistry(factory as never, { idleTtlMs: null });
    try {
      const chat = await registry.ensure(objectiveId, () => ({
        ...seedFor(),
        cwd,
        runtimes: { homes: { resolve: async () => ({ home, accountId: "acct-a", accountKey: "claude:acct-a:k1" }), revision: () => 0 } },
        cliSession: {
          role: () => "commander",
          evaluate: (req) => store.evaluate(objectiveId, req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record(objectiveId, s),
          clearCurrent: () => store.clearCurrent(objectiveId),
          decorateOpeningPrompt: (opening, prompt) => opening.mode === "fresh" && opening.hadPriorSession ? `[FRESH-FALLBACK]\n${prompt}` : prompt,
        },
      }));
      const events: AgentChatJournalEvent[] = [];
      chat.subscribe((entry) => events.push(entry));

      const followUpOutcomes: string[] = [];
      chat.send("human important message");
      await vi.waitFor(() => expect(releaseLazyFailure).not.toBeNull());
      // Send a second message before the resumed child emits any output: must NOT be dropped via steer/unknown.
      chat.send("follow-up during startup", {}, (outcome) => followUpOutcomes.push(outcome));
      releaseLazyFailure!();
      await drainTurn(registry, objectiveId);

      // Resumed attempt failed at startup -> fell back to fresh session with [FRESH-FALLBACK],
      // and follow-up message was queued cleanly and delivered on the fresh session without loss.
      expect(steered).toEqual([]);
      expect(received).toHaveLength(3);
      expect(received[0]?.resume).toBe(sid);
      expect(received[1]?.resume).toBeUndefined();
      expect(received[1]?.prompt).toContain("[FRESH-FALLBACK]");
      expect(received[1]?.prompt).toContain("human important message");
      expect(received[2]?.resume).toBeUndefined();
      expect(received[2]?.prompt).toBe("follow-up during startup");
      expect(followUpOutcomes).toEqual(["succeeded"]);
      // Display journal recorded each user message once and NO chat_session_lost error
      expect(events.filter((e) => e.event.kind === "dispatch")).toHaveLength(2);
      expect(events.some((e) => e.event.kind === "error" && e.event.code === "chat_session_lost")).toBe(false);
      expect((await store.read(objectiveId))?.current?.sessionId).toBe(freshSid);

      // Stop overlapping with lazy resume fallback must retire the dead child so the next message opens fresh.
      await registry.dispose(objectiveId);
      const stopSid = "45454545-4545-4545-8545-454545454545";
      const afterStopSid = "56565656-5656-4565-8565-565656565656";
      writeFileSync(path.join(projDir, `${stopSid}.jsonl`), `${JSON.stringify({ type: "user", text: "prior" })}\n`);
      await store.record(objectiveId, {
        runtime: "claude", provider: "claude", accountKey: "claude:acct-a:k1", home, cwd, role: "commander",
        sessionId: stopSid, model: "opus[1m]", effort: null, instructionsHash: "preset", lastActiveAt: now - 10_000, turns: 1,
      });
      let triggerStopRace: (() => void) | null = null;
      const stopReceived: { resume: unknown; prompt: string }[] = [];
      const stopFactory = (async ({ models }: { readonly models: readonly string[] }) => ({
        configDir: home,
        models,
        startTurn: async () => { throw new Error("unused"); },
        openSession: async (request: Record<string, unknown>) => {
          const queue: Record<string, unknown>[] = [];
          let wake: (() => void) | null = null;
          let closed = false;
          const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
          return {
            send: (text: string) => {
              stopReceived.push({ resume: request.resume, prompt: text });
              if (request.resume === stopSid) {
                triggerStopRace = () => {
                  push({
                    type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0,
                    startup_failure_reason: "resume_target_not_found",
                  });
                  closed = true;
                  wake?.();
                };
                return;
              }
              push(
                { type: "system", subtype: "init", session_id: afterStopSid },
                { type: "assistant", message: { content: [{ type: "text", text: "fresh after stop" }] } },
                { type: "result", subtype: "success", is_error: false, duration_ms: 4, result: "fresh after stop" },
              );
            },
            interrupt: async () => {},
            stopTask: async () => {},
            backgroundTasks: async () => false,
            getContextUsage: async () => null,
            supportedCommands: async () => [],
            supportedAgents: async () => [],
            reloadSkills: async () => [],
            setModel: async () => {},
            applySessionSettings: async () => {},
            close: () => { closed = true; wake?.(); wake = null; },
            async *[Symbol.asyncIterator]() {
              while (!closed || queue.length > 0) {
                if (queue.length > 0) { yield queue.shift()!; continue; }
                await new Promise<void>((resolve) => { wake = resolve; });
              }
            },
          };
        },
        dispose: async () => {},
      }));
      const stopRegistry = new AgentChatRegistry(stopFactory as never, { idleTtlMs: null });
      try {
        let stopOnFallback = true;
        const stopChat = await stopRegistry.ensure(objectiveId, () => ({
          ...seedFor(),
          cwd,
          runtimes: { homes: { resolve: async () => ({ home, accountId: "acct-a", accountKey: "claude:acct-a:k1" }), revision: () => 0 } },
          cliSession: {
            role: () => "commander",
            evaluate: (req) => store.evaluate(objectiveId, req),
            preflight: (s) => store.preflight(s),
            record: (s) => store.record(objectiveId, s),
            clearCurrent: async () => {
              await store.clearCurrent(objectiveId);
              // Simulate stopTurn() arriving right after lazy fallback triggered (after reader skipped retireSession).
              if (stopOnFallback) {
                stopOnFallback = false;
                stopChat.stopTurn();
              }
            },
          },
        }));
        stopChat.send("first turn stopped during fallback");
        await vi.waitFor(() => expect(triggerStopRace).not.toBeNull());
        triggerStopRace!();
        await drainTurn(stopRegistry, objectiveId);
        expect(stopChat.hasChild).toBe(false);
        // Next message must open a fresh child and deliver cleanly (never stuck on dead child / settlingStoppedTurn).
        stopChat.send("next message after stop");
        await drainTurn(stopRegistry, objectiveId);
        expect(stopReceived).toEqual([
          { resume: stopSid, prompt: "first turn stopped during fallback" },
          { resume: undefined, prompt: "next message after stop" },
        ]);
        expect((await store.read(objectiveId))?.current?.sessionId).toBe(afterStopSid);
      } finally {
        await stopRegistry.disposeAll();
      }
    } finally {
      await registry.disposeAll();
    }
  });

  it("purges only owned CLI session records inside Fleet agent-runtime homes without touching home settings or outside paths", async () => {
    const dataDir = tempDir("chat-purge-");
    const outsideDir = tempDir("user-terminal-home-");
    const cwd = path.join(dataDir, "work");
    mkdirSync(cwd, { recursive: true });

    const claudeHome = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-1");
    const codexHome = path.join(dataDir, "agent-runtime", "codex", "accounts", "acct-2");
    const agyHome = path.join(dataDir, "agent-runtime", "antigravity", ".gemini");
    const claudeSid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const siblingSid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const codexSid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const agySid = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const claudeProj = path.join(claudeHome, "projects", claudeProjectKey(cwd));
    mkdirSync(path.join(claudeProj, claudeSid), { recursive: true });
    writeFileSync(path.join(claudeProj, `${claudeSid}.jsonl`), "{}\n");
    writeFileSync(path.join(claudeProj, `${siblingSid}.jsonl`), "{}\n");
    writeFileSync(path.join(claudeHome, "settings.json"), "{\"theme\":\"dark\"}");

    const codexRollout = path.join(codexHome, "sessions", "2026", "12", "24", `rollout-${codexSid}.jsonl`);
    mkdirSync(path.dirname(codexRollout), { recursive: true });
    writeFileSync(codexRollout, "{}\n");
    writeFileSync(path.join(codexHome, "auth.json"), "{\"keep\":true}");

    const agyBrain = path.join(agyHome, "antigravity-cli", "brain", agySid);
    const agyConv = path.join(agyHome, "antigravity-cli", "conversations", `${agySid}.pb`);
    mkdirSync(agyBrain, { recursive: true });
    mkdirSync(path.dirname(agyConv), { recursive: true });
    writeFileSync(path.join(agyBrain, "log.jsonl"), "{}\n");
    writeFileSync(agyConv, "pb");
    writeFileSync(path.join(agyHome, "antigravity-cli", "installation_id"), "keep");

    // Simulated user terminal conversation outside Fleet's agent-runtime root (must NEVER be deleted)
    const userTerminalProj = path.join(outsideDir, "projects", claudeProjectKey(cwd));
    mkdirSync(userTerminalProj, { recursive: true });
    const userTerminalFile = path.join(userTerminalProj, `${claudeSid}.jsonl`);
    writeFileSync(userTerminalFile, "{}\n");

    const deletedCodex: string[] = [];
    const store = createCliSessionStore({
      consoleDataDir: dataDir,
      deleteCodexThread: async ({ threadId }) => { deletedCodex.push(threadId); return true; },
    });
    const base = { cwd, role: "commander" as const, model: "m", instructionsHash: "h", lastActiveAt: Date.now(), turns: 1 };
    await store.record("obj-purge", { ...base, runtime: "claude", provider: "claude", accountKey: "c:1", home: claudeHome, sessionId: claudeSid });
    await store.record("obj-purge", { ...base, runtime: "codex", provider: "codex", accountKey: "x:2", home: codexHome, sessionId: codexSid, storagePath: codexRollout });
    await store.record("obj-purge", { ...base, runtime: "antigravity", provider: "antigravity", accountKey: "a:1", home: agyHome, sessionId: agySid });
    await store.record("obj-purge", { ...base, runtime: "claude", provider: "claude", accountKey: "outside", home: outsideDir, sessionId: claudeSid });

    await store.purgeObjective("obj-purge");

    expect(existsSync(path.join(claudeProj, `${claudeSid}.jsonl`))).toBe(false);
    expect(existsSync(path.join(claudeProj, claudeSid))).toBe(false);
    expect(existsSync(codexRollout)).toBe(false);
    expect(deletedCodex).toEqual([codexSid]);
    expect(existsSync(agyBrain)).toBe(false);
    expect(existsSync(agyConv)).toBe(false);
    expect(await store.read("obj-purge")).toBeNull();

    // Preserved: sibling session, home configs, and outside user terminal home
    expect(existsSync(path.join(claudeProj, `${siblingSid}.jsonl`))).toBe(true);
    expect(existsSync(path.join(claudeHome, "settings.json"))).toBe(true);
    expect(existsSync(path.join(codexHome, "auth.json"))).toBe(true);
    expect(existsSync(path.join(agyHome, "antigravity-cli", "installation_id"))).toBe(true);
    expect(existsSync(userTerminalFile)).toBe(true);

    // Evicting older owned artifacts beyond maxOwnedArtifacts deletes them on disk so purge never orphans files.
    const capStore = createCliSessionStore({ consoleDataDir: dataDir, maxOwnedArtifacts: 2 });
    const s1 = "10101010-1010-4010-8010-101010101010";
    const s2 = "20202020-2020-4020-8020-202020202020";
    const s3 = "30303030-3030-4030-8030-303030303030";
    for (const sid of [s1, s2, s3]) writeFileSync(path.join(claudeProj, `${sid}.jsonl`), "{}\n");
    await capStore.record("obj-cap", { ...base, runtime: "claude", provider: "claude", accountKey: "c:1", home: claudeHome, sessionId: s1 });
    await capStore.record("obj-cap", { ...base, runtime: "claude", provider: "claude", accountKey: "c:1", home: claudeHome, sessionId: s2 });
    await capStore.record("obj-cap", { ...base, runtime: "claude", provider: "claude", accountKey: "c:1", home: claudeHome, sessionId: s3 });
    expect(existsSync(path.join(claudeProj, `${s1}.jsonl`))).toBe(false);
    expect(existsSync(path.join(claudeProj, `${s2}.jsonl`))).toBe(true);
    expect(existsSync(path.join(claudeProj, `${s3}.jsonl`))).toBe(true);
    await capStore.purgeObjective("obj-cap");
    expect(existsSync(path.join(claudeProj, `${s2}.jsonl`))).toBe(false);
    expect(existsSync(path.join(claudeProj, `${s3}.jsonl`))).toBe(false);
  });

  it("delivers a person's and a member's words once when they arrive as a Codex turn starts or ends", async () => {
    const dataDir = tempDir("chat-codex-start-");
    const log = path.join(dataDir, "wire.log");
    // turn/start is answered only once the gate file exists, so words land in the gap a busy host leaves open.
    // "late" and "unread" replay a real account on Codex 0.180.0: a steer refused after the turn ended, and one accepted
    // but dropped because the turn was stopped before reading it.
    const script = `
      const fs = require('node:fs');
      const input = require('node:readline').createInterface({ input: process.stdin });
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      let seq = 0;
      const said = (params) => params.input.map((block) => block.text).join('');
      const record = (line) => fs.appendFileSync(${JSON.stringify(log)}, line + '\\n');
      input.on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const event = (method, rest) => send({ method, params: { threadId: 'thread', turnId: 'turn-' + seq, ...rest } });
        const done = (status) => event('turn/completed', { turn: { id: 'turn-' + seq, status, items: [], error: null } });
        const picked = () => event('item/started', { item: { type: 'userMessage', id: 'user-' + params.clientUserMessageId, clientId: params.clientUserMessageId } });
        if (method === 'initialize') send({ id, result: { codexHome: process.env.CODEX_HOME } });
        else if (method === 'model/list') send({ id, result: { data: [{ id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }] } });
        else if (method === 'thread/start') send({ id, result: { thread: { id: 'thread', ephemeral: true }, model: params.model, reasoningEffort: params.config.model_reasoning_effort, serviceTier: params.serviceTier, approvalPolicy: params.approvalPolicy, approvalsReviewer: 'user', sandbox: { type: params.sandbox.replace(/-([a-z])/g, (_, c) => c.toUpperCase()) } } });
        else if (method === 'turn/start') {
          seq += 1;
          record('start:' + said(params));
          const first = seq === 1;
          const answer = () => {
            if (first && process.env.START === 'fail') { send({ id, error: { code: -32603, message: 'no turn' } }); return; }
            send({ id, result: { turn: { id: 'turn-' + seq, status: 'inProgress', items: [], error: null } } });
            picked();
            if (!first) done('completed');
          };
          if (!first) answer();
          else { const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(path.join(dataDir, "gate"))})) { clearInterval(timer); answer(); } }, 5); }
        } else if (method === 'turn/steer' && process.env.START === 'late') {
          record('steer:' + said(params));
          if (said(params).includes('person')) done('completed');
          send({ id, error: { code: -32600, message: 'no active turn to steer' } });
        } else if (method === 'turn/steer' && ['unread', 'halt'].includes(process.env.START)) { record('steer:' + said(params)); send({ id, result: { turnId: 'turn-' + seq } }); }
        else if (method === 'turn/steer') { record('steer:' + said(params)); send({ id, result: {} }); picked(); if (said(params).includes('member')) done('completed'); }
        else if (method === 'turn/interrupt') { send({ id, result: {} }); done('interrupted'); }
        else send({ id, result: {} });
      });
    `;
    const prevCodexBin = process.env.CODEX_BIN;
    process.env.CODEX_BIN = process.execPath;
    const member = { kind: "objectiveRecord" as const, objectiveId: "member-1", title: "Worker", roster: true as const };
    try {
      for (const start of ["ok", "fail", "stop", "dispose", "late", "unread", "halt"] as const) {
        rmSync(log, { force: true }); rmSync(path.join(dataDir, "gate"), { force: true });
        const registry = new AgentChatRegistry(createFakeSdkFactory([]).factory, { idleTtlMs: null });
        const id = `obj-codex-${start}`;
        const chat = await registry.ensure(id, () => ({
          ...seedFor(), cwd: dataDir, model: "codex--gpt-6.2-sol", effort: undefined,
          runtimes: {
            homes: { resolve: async () => ({ home: dataDir, accountId: "a", accountKey: "codex:a:k1" }), revision: () => 0 },
            stdio: { spawnProcess: ({ env }: { readonly env: Readonly<Record<string, string | undefined>> }) => spawn(process.execPath, ["-e", script], { stdio: "pipe", env: { ...env, START: start } }) },
          },
        }));
        const wire = (): readonly string[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
        const settled: string[] = [];
        chat.send("go");
        await vi.waitFor(() => { expect(wire()).toHaveLength(1); });
        const ending = start === "late" || start === "unread" || start === "halt";
        if (ending) { writeFileSync(path.join(dataDir, "gate"), ""); await new Promise((resolve) => setTimeout(resolve, 50)); }
        chat.send("person", {}, (outcome) => settled.push(`person:${outcome}`));
        chat.send("member", { display: "member" }, (outcome) => settled.push(`member:${outcome}`), member);
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (start === "unread") {
          await vi.waitFor(() => { expect(wire()).toHaveLength(3); });
          expect(chat.stopTurn()).toBe(true);
          chat.send("after", {}, (outcome) => settled.push(`after:${outcome}`));
        }
        if (start === "halt") {
          // 목표 중지는 이 대화를 곧 접는다. 다른 대상의 중지를 기다리는 동안에도 돌아온 말로 새 턴을 열지 않는다.
          await vi.waitFor(() => { expect(wire()).toHaveLength(3); });
          expect(await chat.interruptForConsole({ closing: true })).toBe(true);
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(wire()).toHaveLength(3);
          expect(settled).toEqual([]);
          await registry.dispose(id, { clearResume: true });
          expect(settled).toEqual(["person:undelivered", "member:undelivered"]);
          expect(wire()).toHaveLength(3);
          continue;
        }
        if (start === "stop") expect(chat.stopTurn()).toBe(true);
        if (start === "dispose") await registry.dispose(id);
        writeFileSync(path.join(dataDir, "gate"), "");
        if (start === "dispose") {
          // Codex가 받지 못한 말은 전달되지 않았다고 말한다. 부른 쪽이 기록을 되돌릴 근거다.
          expect(settled).toEqual(["person:undelivered", "member:undelivered"]);
          expect(wire()).toHaveLength(1);
          continue;
        }
        await vi.waitFor(() => { expect(settled).toEqual(["person:succeeded", "member:succeeded", ...(start === "unread" ? ["after:succeeded"] : [])]); });
        await drainTurn(registry, id);
        const via = start === "ok" ? "steer" : "start";
        expect(wire().map((line) => line.replace(/:.*(go|person|member|after).*/, ":$1"))).toEqual(["start:go",
          ...(ending ? ["steer:person", "steer:member"] : []), `${via}:person`, `${via}:member`, ...(start === "unread" ? ["start:after"] : [])]);
        await registry.disposeAll();
      }
    } finally {
      if (prevCodexBin === undefined) delete process.env.CODEX_BIN;
      else process.env.CODEX_BIN = prevCodexBin;
    }
  });

  it("keeps plugin MCP relay leases alive past resumeOpenTimeoutMs after successful resume across Claude, Codex, and Antigravity", async () => {
    const dataDir = tempDir("chat-resume-lease-");
    const cwd = path.join(dataDir, "work");
    const pluginDir = path.join(dataDir, "plugins", "linear");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(path.join(pluginDir, ".claude-plugin"), { recursive: true });
    writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "linear" }));
    writeFileSync(path.join(pluginDir, ".mcp.json"), JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } }));

    const claudeHome = path.join(dataDir, "agent-runtime", "claude", "accounts", "acct-1");
    const codexHome = path.join(dataDir, "agent-runtime", "codex", "accounts", "acct-1");
    const agyHome = path.join(dataDir, "agent-runtime", "antigravity", ".gemini");
    const claudeSid = "12121212-1212-4121-8121-121212121212";
    const codexSid = "23232323-2323-4232-8232-232323232323";
    const agySid = "34343434-3434-4343-8343-343434343434";

    const claudeProj = path.join(claudeHome, "projects", claudeProjectKey(cwd));
    mkdirSync(claudeProj, { recursive: true });
    writeFileSync(path.join(claudeProj, `${claudeSid}.jsonl`), `${JSON.stringify({ type: "user", text: "hi" })}\n`);
    const codexRollout = path.join(codexHome, "sessions", "2026", "12", "24", `rollout-${codexSid}.jsonl`);
    mkdirSync(path.dirname(codexRollout), { recursive: true });
    writeFileSync(codexRollout, `${JSON.stringify({ type: "session_meta" })}\n`);
    mkdirSync(path.join(agyHome, "antigravity-cli", "brain", agySid), { recursive: true });

    const now = Date.now();
    const store = createCliSessionStore({ consoleDataDir: dataDir, now: () => now });
    const RESUME_TIMEOUT_MS = 250;

    const makeRelayTracker = () => {
      const state = { opened: 0, aborted: false, released: false };
      const relay = {
        open: async (req: { readonly signal?: AbortSignal }) => {
          state.opened += 1;
          req.signal?.addEventListener("abort", () => {
            state.aborted = true;
            state.released = true;
          }, { once: true });
          return {
            endpoints: [{
              plugin: "linear",
              server: "linear",
              canonicalName: "plugin:linear:linear",
              url: "http://127.0.0.1:45123/mcp/linear",
              headers: { Authorization: "Bearer test-ephemeral-token" },
            }],
            handledCanonicalNames: ["plugin:linear:linear"],
            release: () => { state.released = true; },
          };
        },
      };
      return { state, relay };
    };

    const seedWithPlugin = (base: AgentChatSessionSeed): AgentChatSessionSeed => ({
      ...base,
      resolveClaudeSession: async () => {
        const inner = await base.resolveClaudeSession!();
        return {
          ...inner,
          sdk: {
            ...inner.sdk,
            request: {
              ...inner.sdk.request,
              plugins: [{ path: pluginDir, skipMcp: true }],
            },
          },
        };
      },
    });

    // 1. Claude runtime
    await store.record("obj-lease-claude", {
      runtime: "claude", provider: "claude", accountKey: "claude:a:k1", home: claudeHome, cwd, role: "commander",
      sessionId: claudeSid, model: "opus[1m]", effort: null, instructionsHash: "preset", lastActiveAt: now - 5_000, turns: 1,
    });
    const claudeRelay = makeRelayTracker();
    const claudeFactory = (async ({ models }: { readonly models: readonly string[] }) => ({
      configDir: claudeHome,
      models,
      startTurn: async () => { throw new Error("unused"); },
      openSession: async (request: Record<string, unknown>) => {
        expect(request.resume).toBe(claudeSid);
        const queue: Record<string, unknown>[] = [];
        let wake: (() => void) | null = null;
        let closed = false;
        const push = (...msgs: Record<string, unknown>[]) => { queue.push(...msgs); wake?.(); wake = null; };
        return {
          send: (text: string) => {
            push(
              { type: "system", subtype: "init", session_id: claudeSid },
              { type: "assistant", message: { content: [{ type: "text", text: `claude:${text}` }] } },
              { type: "result", subtype: "success", is_error: false, duration_ms: 2, result: `claude:${text}` },
            );
          },
          interrupt: async () => {},
          stopTask: async () => {},
          backgroundTasks: async () => false,
          getContextUsage: async () => null,
          supportedCommands: async () => [],
          supportedAgents: async () => [],
          reloadSkills: async () => [],
          setModel: async () => {},
          applySessionSettings: async () => {},
          close: () => { closed = true; wake?.(); wake = null; },
          async *[Symbol.asyncIterator]() {
            while (!closed || queue.length > 0) {
              if (queue.length > 0) { yield queue.shift()!; continue; }
              await new Promise<void>((resolve) => { wake = resolve; });
            }
          },
        };
      },
      dispose: async () => {},
    }));
    const claudeReg = new AgentChatRegistry(claudeFactory as never, { idleTtlMs: null });
    try {
      const chat = await claudeReg.ensure("obj-lease-claude", () => seedWithPlugin({
        ...seedFor(),
        cwd,
        runtimes: {
          homes: { resolve: async () => ({ home: claudeHome, accountId: "a", accountKey: "claude:a:k1" }), revision: () => 0 },
          mcpRelay: () => claudeRelay.relay,
        },
        cliSession: {
          role: () => "commander",
          resumeOpenTimeoutMs: RESUME_TIMEOUT_MS,
          evaluate: (req) => store.evaluate("obj-lease-claude", req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record("obj-lease-claude", s),
          clearCurrent: () => store.clearCurrent("obj-lease-claude"),
        },
      }));
      chat.send("ping 1");
      await drainTurn(claudeReg, "obj-lease-claude");
      await new Promise((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS + 120));
      expect(claudeRelay.state).toEqual({ opened: 1, aborted: false, released: false });
      chat.send("ping 2");
      await drainTurn(claudeReg, "obj-lease-claude");
      expect(claudeRelay.state.released).toBe(false);
    } finally {
      await claudeReg.disposeAll();
    }
    expect(claudeRelay.state.released).toBe(true);

    // 2. Codex runtime
    await store.record("obj-lease-codex", {
      runtime: "codex", provider: "codex", accountKey: "codex:a:k1", home: codexHome, cwd, role: "commander",
      sessionId: codexSid, storagePath: codexRollout, model: "codex--gpt-6.2-sol", effort: null, instructionsHash: "preset", lastActiveAt: now - 5_000, turns: 1,
    });
    const codexRelay = makeRelayTracker();
    const codexScript = `
      const input = require('node:readline').createInterface({ input: process.stdin });
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      let turnSeq = 0;
      input.on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        if (method === 'initialize') send({ id, result: { codexHome: process.env.CODEX_HOME } });
        else if (method === 'model/list') send({ id, result: { data: [{ id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }] } });
        else if (method === 'thread/resume') {
          send({ id, result: { thread: { id: params.threadId, path: ${JSON.stringify(codexRollout)}, ephemeral: false }, model: params.model, reasoningEffort: params.config.model_reasoning_effort, serviceTier: params.serviceTier, approvalPolicy: params.approvalPolicy, approvalsReviewer: 'user', sandbox: { type: params.sandbox.replace(/-([a-z])/g, (_, c) => c.toUpperCase()) } } });
        } else if (method === 'turn/start') {
          const turnId = 'turn-' + (++turnSeq);
          send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [], error: null } } });
          send({ method: 'item/completed', params: { threadId: params.threadId, turnId, item: { type: 'agentMessage', id: 'msg-' + turnSeq, text: 'codex-ok' } } });
          send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: turnId, status: 'completed', items: [], error: null } } });
        } else send({ id, result: {} });
      });
    `;
    const prevCodexBin = process.env.CODEX_BIN;
    process.env.CODEX_BIN = process.execPath;
    const codexReg = new AgentChatRegistry(createFakeSdkFactory([]).factory, { idleTtlMs: null });
    try {
      const spawnProcess = vi.fn(({ env }: { readonly env: Readonly<Record<string, string | undefined>> }) => spawn(process.execPath, ["-e", codexScript], { stdio: "pipe", env }));
      const chat = await codexReg.ensure("obj-lease-codex", () => seedWithPlugin({
        ...seedFor(),
        cwd,
        model: "codex--gpt-6.2-sol",
        effort: undefined,
        runtimes: {
          homes: { resolve: async () => ({ home: codexHome, accountId: "a", accountKey: "codex:a:k1" }), revision: () => 0 },
          stdio: { spawnProcess },
          mcpRelay: () => codexRelay.relay,
        },
        cliSession: {
          role: () => "commander",
          resumeOpenTimeoutMs: RESUME_TIMEOUT_MS,
          evaluate: (req) => store.evaluate("obj-lease-codex", req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record("obj-lease-codex", s),
          clearCurrent: () => store.clearCurrent("obj-lease-codex"),
        },
      }));
      chat.send("codex ping 1");
      await drainTurn(codexReg, "obj-lease-codex");
      await new Promise((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS + 120));
      expect(codexRelay.state).toEqual({ opened: 1, aborted: false, released: false });
      chat.send("codex ping 2");
      await drainTurn(codexReg, "obj-lease-codex");
      expect(codexRelay.state.released).toBe(false);
    } finally {
      await codexReg.disposeAll();
      if (prevCodexBin === undefined) delete process.env.CODEX_BIN;
      else process.env.CODEX_BIN = prevCodexBin;
    }
    expect(codexRelay.state.released).toBe(true);

    // 3. Antigravity runtime
    await store.record("obj-lease-agy", {
      runtime: "antigravity", provider: "antigravity", accountKey: "antigravity:abcd1234", home: agyHome, cwd, role: "commander",
      sessionId: agySid, model: "antigravity--gemini-4-neon", effort: null, instructionsHash: "preset", lastActiveAt: now - 5_000, turns: 1,
    });
    const agyRelay = makeRelayTracker();
    const agyScript = `
      const input = require('node:readline').createInterface({ input: process.stdin });
      const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      input.on('line', (line) => {
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
        else if (method === 'session/resume') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'medium' }] } });
        else if (method === 'session/set_config_option') send({ id, result: { configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: params.value ?? 'medium' }] } });
        else if (method === 'session/prompt') {
          send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'agy-ok' } } } });
          send({ id, result: { stopReason: 'end_turn' } });
        } else if (method === 'session/close') send({ id, result: {} });
      });
    `;
    const agyReg = new AgentChatRegistry(createFakeSdkFactory([]).factory, { idleTtlMs: null });
    try {
      const spawnProcess = vi.fn(({ env }: { readonly env: Readonly<Record<string, string | undefined>> }) => spawn(process.execPath, ["-e", agyScript], { stdio: "pipe", env }));
      const chat = await agyReg.ensure("obj-lease-agy", () => seedWithPlugin({
        ...seedFor(),
        cwd,
        model: "antigravity--gemini-4-neon",
        effort: undefined,
        runtimes: {
          homes: { resolve: async () => ({ home: agyHome, accountKey: "antigravity:abcd1234" }), revision: () => 0 },
          stdio: { spawnProcess, agyExecutableOverride: () => process.execPath },
          mcpRelay: () => agyRelay.relay,
        },
        cliSession: {
          role: () => "commander",
          resumeOpenTimeoutMs: RESUME_TIMEOUT_MS,
          evaluate: (req) => store.evaluate("obj-lease-agy", req),
          preflight: (s) => store.preflight(s),
          record: (s) => store.record("obj-lease-agy", s),
          clearCurrent: () => store.clearCurrent("obj-lease-agy"),
        },
      }));
      chat.send("agy ping 1");
      await drainTurn(agyReg, "obj-lease-agy");
      await new Promise((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS + 120));
      expect(agyRelay.state).toEqual({ opened: 1, aborted: false, released: false });
      chat.send("agy ping 2");
      await drainTurn(agyReg, "obj-lease-agy");
      expect(agyRelay.state.released).toBe(false);
    } finally {
      await agyReg.disposeAll();
    }
    expect(agyRelay.state.released).toBe(true);
  });
});

/**
 * 잡 상세를 읽는 자리.
 *
 * 셸 출력의 좌표는 우리가 재구성할 수 없다 — 실측에서 그 파일은 격리 config dir이 아니라 CLI가
 * 고른 **별개의 임시 뿌리** 아래 앉았다. `task_notification.output_file`이 알려 주는 경로가
 * 유일한 권위이고, 그 경로는 호스트 절대 경로라 브라우저로 나가서는 안 된다.
 */

/**
 * 큰 출력 파일.
 *
 * 돌려주는 값이 작아도 파일 전체를 문자열로 올리면 그 순간의 메모리와 이벤트 루프는 파일
 * 크기만큼을 진다 — 실측에서 백그라운드 셸 출력은 이미 438KB까지 자랐고, 빌드를 백그라운드로
 * 돌리면 수십 MB가 정상 범위다.
 */

/**
 * 창보다 큰 줄 하나.
 *
 * 앞선 경계-읽기 수정이 만든 결함이다: 줄 경계에 맞추려고 첫 개행까지를 버리는데, 마지막 한
 * 줄이 창보다 크면 개행이 창의 맨 끝에만 있거나 아예 없어서 버퍼 전체가 사라진다. 화면은 그때
 * 빈 꼬리를 보인다 — 잘린 줄 하나가 빈 화면보다 정직하다.
 */
