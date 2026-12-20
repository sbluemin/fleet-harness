// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
  ADMIRAL_TASK_RECENT_MS,
  DEFAULT_ADMIRAL_STYLE,
  EMPTY_ADMIRAL_RUN_TOTALS,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralTask,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import {
  answerAdmiralAsk,
  closeAdmiralRailDrawer,
  installAdmiralState,
  isAdmiralRailVisible,
  loadAdmiralStyle,
  openAdmiralDelegationDetail,
  openAdmiralTaskDetail,
  readAdmiralSnapshot,
  readAdmiralStyle,
  sendAdmiralMessage,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  toggleAdmiralRail,
} from "../client/admiral-state.js";
import { AdmiralActivityPanel } from "../client/admiral-activity-panel.js";
import { AdmiralAvatar } from "../client/admiral-avatar.js";
import { collectAdmiralAskItems } from "../client/admiral-decision-dock.js";
import { delegationObjectives } from "../client/openui-ports.js";
import { getGlobalSettingsStoreState, hydrateGlobalSettings } from "../../settings/client/global-settings-store.js";
import { bindTestStorage } from "../../../core/client/src/runtime/fake-slots.js";
import { getWorldStoreSnapshot, setAdmiralStyle } from "../../the-world/client/world-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeState(overrides: Partial<AdmiralStateView> = {}): AdmiralStateView {
  return {
    enabled: true,
    language: "ko",
    reportLevel: "milestones",
    coordinates: null,
    defaults: ADMIRAL_DEFAULT_COORDINATES,
    star: { state: "idle", activeTasks: 0, attentionCount: 0, updatedAt: 1000 },
    run: { phase: "idle", totals: EMPTY_ADMIRAL_RUN_TOTALS },
    routines: [],
    tasks: [],
    historyCount: 0,
    lastAcknowledgedAt: 0,
    delegations: [],
    activity: [],
    commodores: [],
    clearedThrough: 0,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("admiral client state, ask answering, proactive report, and @-reference contracts", () => {
  const cleanups: (() => void)[] = [];
  const priorSettings = getGlobalSettingsStoreState().state;

  afterEach(() => {
    for (const fn of cleanups.splice(0)) fn();
    if (priorSettings) hydrateGlobalSettings(priorSettings);
  });

  function setupHarness(
    fetchImpl: (path: string, init?: RequestInit) => Promise<Response>,
  ) {
    hydrateGlobalSettings({
      experiments: { admiral: true },
    } as never);
    let channelHandler: ((event: unknown) => void) | null = null;
    const dispose = installAdmiralState({
      api: {
        fetch: (path: string, init?: RequestInit) => fetchImpl(path, init),
      } as never,
      consoleEvents: {
        subscribe: (channel: string, handler: (event: unknown) => void) => {
          if (channel === ADMIRAL_CHANNEL) channelHandler = handler;
          return () => { if (channelHandler === handler) channelHandler = null; };
        },
      } as never,
      models: {
        read: () => null,
        load: async () => null,
        subscribe: () => () => undefined,
      } as never,
    });
    cleanups.push(dispose);
    return {
      emit: (event: AdmiralEvent) => channelHandler?.(event),
    };
  }

  it("wires POST /api/v1/admiral/answer-ask and refreshes state when an ask was already settled", async () => {
    const calls: { path: string; body: unknown }[] = [];
    let answerMode: "ok" | "stale" = "ok";
    const settledState = makeState({ updatedAt: 2000 });

    setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ path, body });
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/answer-ask") {
        if (answerMode === "stale") {
          return Response.json({ error: "ask_already_answered" }, { status: 409 });
        }
        return Response.json(settledState);
      }
      return Response.json(settledState);
    });

    const result = await answerAdmiralAsk({
      delegationId: "del-1",
      askId: "ask-1",
      answers: [{ questionId: "q1", selectedOptionIds: ["opt-a"], text: "" }],
    });
    expect(result.updatedAt).toBe(2000);
    const answerCall = calls.find((c) => c.path === ADMIRAL_API_PATHS.answerAsk.replace("/api/v1", ""));
    expect(answerCall?.body).toEqual({
      delegationId: "del-1",
      askId: "ask-1",
      answers: [{ questionId: "q1", selectedOptionIds: ["opt-a"], text: "" }],
    });

    // Already-answered rejection rethrows for UI notice and triggers background state refresh
    const stateCallsBefore = calls.filter((c) => c.path === "/admiral/state").length;
    answerMode = "stale";
    await expect(answerAdmiralAsk({
      delegationId: "del-1",
      askId: "ask-1",
      answers: [{ questionId: "q1", selectedOptionIds: ["opt-a"], text: "" }],
    })).rejects.toThrow("ask_already_answered");
    await Promise.resolve();
    expect(calls.filter((c) => c.path === "/admiral/state").length).toBeGreaterThan(stateCallsBefore);
  });

  it("sends @-references with U+FFFC intact, omits empty references, isolates OpenUI replies from steerQuote, and restores quote on rejection", async () => {
    const sentBodies: Record<string, unknown>[] = [];
    let shouldFail = false;

    setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/message") {
        sentBodies.push(body);
        if (shouldFail) return Response.json({ error: "invalid_request" }, { status: 400 });
        return Response.json({ ok: true });
      }
      return Response.json(makeState());
    });

    // 1. Plain message without references omits `references` field
    expect(await sendAdmiralMessage("상태 알려줘", "ko")).toBe(true);
    expect(sentBodies[0]).toEqual({ text: "상태 알려줘", language: "ko" });
    expect("references" in sentBodies[0]!).toBe(false);

    // 2. Message with @-references preserves U+FFFC, normalizes wire references (strips plugin `label`), and strips U+FFFC from steer quote
    setAdmiralSteerQuote({ label: `보리 ${CONVERSATION_REFERENCE_MARK} 작업`, delegationId: "del-q" });
    const refText = `${CONVERSATION_REFERENCE_MARK} 와 ${CONVERSATION_REFERENCE_MARK} 그리고 ${CONVERSATION_REFERENCE_MARK} 확인해 줘`;
    expect(await sendAdmiralMessage(refText, "ko", {
      references: [
        { kind: "commodore", id: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "peerObjective", id: "11234567-89ab-cdef-0123-456789abcdef", commodoreId: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "plugin", id: "papercuts", label: "Papercuts" },
      ],
    })).toBe(true);
    expect(sentBodies[1]).toEqual({
      text: `[보리  작업]\n${refText}`,
      language: "ko",
      references: [
        { kind: "commodore", id: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "peerObjective", id: "11234567-89ab-cdef-0123-456789abcdef", commodoreId: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "plugin", id: "papercuts" },
      ],
    });
    expect(String(sentBodies[1]!.text).split(CONVERSATION_REFERENCE_MARK).length - 1).toBe(3);

    // 3. Steer quote with taskId sends top-level taskId & delegationId while preserving visible [label] text
    setAdmiralSteerQuote({ label: "🔐 인증 체계 정비", taskId: "task-1", delegationId: "del-1" });
    expect(await sendAdmiralMessage("범위 조정해 줘", "ko")).toBe(true);
    expect(sentBodies[2]).toEqual({
      text: "[🔐 인증 체계 정비]\n범위 조정해 줘",
      language: "ko",
      taskId: "task-1",
      delegationId: "del-1",
    });

    // 4. OpenUI button reply (`includeSteerQuote: false`) never gets polluted by an active steerQuote
    setAdmiralSteerQuote({ label: "보리 · 작업 조정", taskId: "task-1", delegationId: "del-1" });
    expect(await sendAdmiralMessage("옵션 A로 진행", "ko", { includeSteerQuote: false })).toBe(true);
    expect(sentBodies[3]).toEqual({ text: "옵션 A로 진행", language: "ko" });
    expect(readAdmiralSnapshot().steerQuote?.delegationId).toBe("del-1");

    // 5. Rejection restores steerQuote so user does not lose context
    shouldFail = true;
    expect(await sendAdmiralMessage("조정 요청", "ko")).toBe(false);
    expect(readAdmiralSnapshot().steerQuote?.delegationId).toBe("del-1");
  });

  it("tracks proactive report delegation IDs across live streaming and confirmed transcript, and normalizes multi-objective delegations & asks", async () => {
    const { emit } = setupHarness(async (path) => {
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      return Response.json(makeState());
    });

    // Live proactive report delta accumulates reportDelegationIds and clears once its own turn text arrives
    emit({ op: "live", event: { kind: "text-delta", turnId: "rep-1", text: "자동 보고: ", reportDelegationIds: ["del-1"] } });
    emit({ op: "live", event: { kind: "text-delta", turnId: "rep-1", text: "완료됨", reportDelegationIds: ["del-2"] } });
    expect(readAdmiralSnapshot().live).toEqual({
      text: "자동 보고: 완료됨",
      thinking: "",
      turnId: "rep-1",
      reportDelegationIds: ["del-1", "del-2"],
    });

    // Different turnId delta resets live without bleeding previous reportDelegationIds
    emit({ op: "live", event: { kind: "text-delta", turnId: "turn-active", text: "진행 중 응답 " } });
    expect(readAdmiralSnapshot().live).toEqual({
      text: "진행 중 응답 ",
      thinking: "",
      turnId: "turn-active",
    });

    // Out-of-band urgent ask report text with a different turnId must NOT wipe the active live stream
    emit({
      op: "transcript",
      entry: { seq: 5, at: 500, kind: "text", turnId: "urgent-ask", text: "긴급 확인 요청", reportDelegationIds: ["del-urgent"] },
    });
    expect(readAdmiralSnapshot().live).toEqual({
      text: "진행 중 응답 ",
      thinking: "",
      turnId: "turn-active",
    });

    // Subsequent delta for the active turn continues cleanly without reportDelegationIds contamination
    emit({ op: "live", event: { kind: "text-delta", turnId: "turn-active", text: "계속" } });
    expect(readAdmiralSnapshot().live).toEqual({
      text: "진행 중 응답 계속",
      thinking: "",
      turnId: "turn-active",
    });

    // Out-of-order seq insertion stays ordered and active turn's own final text resets live stream
    emit({ op: "transcript", entry: { seq: 4, at: 400, kind: "message", text: "요청" } });
    emit({ op: "transcript", entry: { seq: 6, at: 600, kind: "text", turnId: "turn-active", text: "진행 중 응답 계속" } });
    expect(readAdmiralSnapshot().live.text).toBe("");
    expect(readAdmiralSnapshot().live.turnId).toBeUndefined();
    expect(readAdmiralSnapshot().live.reportDelegationIds).toBeUndefined();
    expect(readAdmiralSnapshot().transcript.map((e) => e.seq)).toEqual([4, 5, 6]);

    // Multi-objective normalization and ask collection
    const delegation: AdmiralDelegation = {
      id: "del-multi",
      taskId: "task-multi",
      commodoreId: "01234567-89ab-cdef-0123-456789abcdef",
      commodoreAlias: "보리",
      objectiveId: "11111111-1111-1111-1111-111111111111",
      objectiveTitle: "목표 1",
      objectives: [
        { objectiveId: "11111111-1111-1111-1111-111111111111", title: "목표 1", status: "done", missionsDone: 2, missionsTotal: 2, updatedAt: 100 },
        { objectiveId: "22222222-2222-2222-2222-222222222222", title: "목표 2", status: "open", missionsDone: 1, missionsTotal: 3, updatedAt: 200 },
      ],
      openAsks: [
        {
          id: "ask-1",
          reason: "방향 선택 필요",
          objectiveId: "22222222-2222-2222-2222-222222222222",
          questions: [{ id: "q1", text: "어느 쪽으로 진행할까요?", options: [{ id: "a", label: "안 A" }, { id: "b", label: "안 B" }] }],
        },
      ],
      request: "두 목표 진행",
      status: "waiting_input",
      needsAttention: true,
      createdAt: 50,
      updatedAt: 200,
    };

    expect(delegationObjectives(delegation).map((o) => o.objectiveId)).toEqual([
      "11111111-1111-1111-1111-111111111111",
      "22222222-2222-2222-2222-222222222222",
    ]);
    const asks = collectAdmiralAskItems([delegation]);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.objectiveTitle).toBe("목표 2");
  });

  it("keeps Admiral activity drawer closed on narrow viewports (895px) initially and across resize while allowing explicit user open/close", () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const setViewport = (width: number, height: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
      Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
    };

    cleanups.push(() => {
      closeAdmiralRailDrawer();
      setAdmiralRailOpen(true, false);
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: originalHeight });
      window.dispatchEvent(new Event("resize"));
    });

    // Reset rail state to defaults (docked open, drawer closed)
    setAdmiralRailOpen(true, false);
    closeAdmiralRailDrawer();

    // 1. Narrow initial viewport (895x1206): drawer stays closed, docked pref remains intact
    setViewport(895, 1206);
    expect(isAdmiralRailVisible(readAdmiralSnapshot(), true)).toBe(false);
    expect(isAdmiralRailVisible(readAdmiralSnapshot(), false)).toBe(true);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    act(() => {
      root.render(createElement(AdmiralActivityPanel, { language: "ko" }));
    });
    expect(host.querySelector(".commodore-objective-panel-list")).toBeNull();

    // 2. Explicit user toggle at 895px opens the drawer without altering docked state
    act(() => { toggleAdmiralRail(true); });
    expect(readAdmiralSnapshot().railDrawerOpen).toBe(true);
    expect(readAdmiralSnapshot().railOpen).toBe(true);
    expect(host.querySelector(".commodore-objective-panel-list")).not.toBeNull();

    // 3. Explicit user close button closes the drawer cleanly
    const closeBtn = host.querySelector<HTMLButtonElement>("[data-objective-panel-close]");
    expect(closeBtn).not.toBeNull();
    act(() => { closeBtn!.click(); });
    expect(readAdmiralSnapshot().railDrawerOpen).toBe(false);

    // 4. Delegation detail request at 895px opens drawer, resizing wide -> narrow resets drawer so it does not cover composer
    act(() => { openAdmiralDelegationDetail("del-1", true); });
    expect(readAdmiralSnapshot().railDrawerOpen).toBe(true);
    setViewport(1480, 1206);
    expect(readAdmiralSnapshot().railDrawerOpen).toBe(false);
    expect(isAdmiralRailVisible(readAdmiralSnapshot(), false)).toBe(true);
    expect(host.querySelector(".commodore-objective-panel-list")).not.toBeNull();

    // Resizing back from 1480px to 895px must not auto-open the drawer overlay
    setViewport(895, 1206);
    expect(readAdmiralSnapshot().railDrawerOpen).toBe(false);
    expect(isAdmiralRailVisible(readAdmiralSnapshot(), true)).toBe(false);
  });

  it("renders task→commodore→objective hierarchy without duplicate objectives, auto-hides after 24h, reveals archived items on search, and separates summary from cleared-bounded source requests", async () => {
    vi.useFakeTimers();
    const baseNow = 1_800_000_000_000;
    vi.setSystemTime(baseNow);
    cleanups.push(() => { vi.useRealTimers(); });

    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1480 });
    cleanups.push(() => {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    });

    const objId = "33333333-3333-3333-3333-333333333333";
    const delA: AdmiralDelegation = {
      id: "del-a",
      taskId: "task-active",
      commodoreId: "comm-1",
      commodoreAlias: "보리",
      objectives: [{ objectiveId: objId, title: "인증 개편", status: "open", missionsDone: 1, missionsTotal: 3, updatedAt: baseNow - 5000 }],
      request: "인증 개편 1차",
      status: "working",
      needsAttention: false,
      createdAt: baseNow - 6000,
      updatedAt: baseNow - 5000,
    };
    const delB: AdmiralDelegation = {
      id: "del-b",
      taskId: "task-active",
      commodoreId: "comm-1",
      commodoreAlias: "보리",
      objectives: [{ objectiveId: objId, title: "인증 개편", status: "open", missionsDone: 2, missionsTotal: 3, updatedAt: baseNow - 1000 }],
      request: "인증 개편 후속",
      status: "working",
      needsAttention: false,
      createdAt: baseNow - 2000,
      updatedAt: baseNow - 1000,
    };
    const delDirect: AdmiralDelegation = {
      id: "del-direct",
      taskId: "task-recent",
      commodoreId: "comm-2",
      commodoreAlias: "토리",
      request: "배포 로그 점검",
      status: "completed",
      needsAttention: false,
      summary: "정상 배포 확인 완료",
      createdAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
      updatedAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
      completedAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
    };

    const activeTask: AdmiralTask = {
      id: "task-active",
      title: "인증 체계 정비",
      description: "보리 사령관이 인증 개편 목표를 진행 중",
      emoji: "🔐",
      delegationIds: ["del-a", "del-b"],
      sourceMessageSeqs: [2, 10],
      status: "active",
      createdAt: baseNow - 6000,
      updatedAt: baseNow - 1000,
    };
    const expiringTask: AdmiralTask = {
      id: "task-recent",
      title: "배포 로그 점검",
      description: "토리 사령관이 직접 확인 완료",
      emoji: "📦",
      delegationIds: ["del-direct"],
      sourceMessageSeqs: [11],
      status: "completed",
      createdAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
      updatedAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
      completedAt: baseNow - ADMIRAL_TASK_RECENT_MS + 3000,
    };
    const archivedTask: AdmiralTask = {
      id: "task-archived",
      title: "과거 캐시 정리",
      description: "이미 정리된 캐시 점검 태스크",
      emoji: "🧹",
      delegationIds: ["del-old-pruned"],
      sourceMessageSeqs: [10],
      status: "completed",
      createdAt: baseNow - 100_000,
      updatedAt: baseNow - 100_000,
      completedAt: baseNow - 100_000,
      archivedAt: baseNow - 50_000,
    };
    const archivedPage2Task: AdmiralTask = {
      id: "task-archived-2",
      title: "과거 캐시 정책 검토",
      description: "두 번째 페이지 과거 태스크",
      emoji: "🗂️",
      delegationIds: [],
      sourceMessageSeqs: [],
      status: "completed",
      createdAt: baseNow - 200_000,
      updatedAt: baseNow - 200_000,
      completedAt: baseNow - 200_000,
      archivedAt: baseNow - 150_000,
    };

    const historyCalls: Record<string, unknown>[] = [];
    const { emit } = setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (path === "/admiral/transcript") {
        return Response.json({
          entries: [
            { seq: 2, at: baseNow - 9000, kind: "message", text: "지워진 이전 요청" },
            { seq: 10, at: baseNow - 6000, kind: "message", text: "인증 흐름 전체 점검하고 고쳐줘" },
          ],
          hasMore: false,
          clearedThrough: 5,
        });
      }
      if (path === "/admiral/task-history") {
        historyCalls.push(body);
        if (body.delegationId === "del-old-pruned") {
          return Response.json({ tasks: [archivedTask], delegations: [] });
        }
        if (body.query === "캐시" && !body.offset) {
          // Intentionally includes activeTask to verify deduplication against local state.tasks
          return Response.json({ tasks: [activeTask, archivedTask], delegations: [], nextOffset: 20 });
        }
        if (body.query === "캐시" && body.offset === 20) {
          return Response.json({ tasks: [archivedPage2Task], delegations: [] });
        }
        return Response.json({ tasks: [], delegations: [] });
      }
      return Response.json(makeState({
        tasks: [activeTask, expiringTask],
        historyCount: 2,
        delegations: [delA, delB, delDirect],
        clearedThrough: 5,
      }));
    });

    emit({
      op: "state",
      state: makeState({
        tasks: [activeTask, expiringTask],
        historyCount: 2,
        delegations: [delA, delB, delDirect],
        clearedThrough: 5,
      }),
    });
    emit({ op: "transcript", entry: { seq: 10, at: baseNow - 6000, kind: "message", text: "인증 흐름 전체 점검하고 고쳐줘" } });

    setAdmiralRailOpen(true, false);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    act(() => {
      root.render(createElement(AdmiralActivityPanel, { language: "ko" }));
    });

    // 1. Visible by default: activeTask + expiringTask; server historyCount shown in footer hint
    expect(host.querySelector('[data-admiral-task-item="task-active"]')).not.toBeNull();
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).not.toBeNull();
    expect(host.querySelector('[data-admiral-task-item="task-archived"]')).toBeNull();
    expect(host.querySelector('[data-testid="admiral-older-footer"]')?.textContent).toContain("2");

    // 2. Deduplicates same objective under same Commodore and shows latest progress (2/3)
    const objItems = host.querySelectorAll(`[data-admiral-objective-item="${objId}"]`);
    expect(objItems).toHaveLength(1);
    expect(objItems[0]?.textContent).toContain("2/3");

    // 3. Auto-hides expiringTask once 24h elapses on an open screen
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).toBeNull();

    // 4. Debounced server history search reveals archivedTask (deduplicating activeTask) and supports Load more
    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="admiral-activity-search"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "캐시");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(host.querySelectorAll('[data-admiral-task-item="task-active"]')).toHaveLength(0);
    expect(host.querySelector('[data-admiral-task-item="task-archived"]')).not.toBeNull();

    const loadMoreBtn = host.querySelector<HTMLButtonElement>('[data-testid="admiral-history-load-more"]');
    expect(loadMoreBtn).not.toBeNull();
    await act(async () => {
      loadMoreBtn!.click();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-admiral-task-item="task-archived-2"]')).not.toBeNull();

    // 5. Clearing search drops history results cleanly
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('[data-admiral-task-item="task-archived"]')).toBeNull();

    // 6. op:"tasks" membership sync prunes dropped delegations and updates taskId
    emit({
      op: "tasks",
      historyCount: 3,
      tasks: [{ ...activeTask, delegationIds: ["del-b"] }],
      star: { state: "working", activeTasks: 1, attentionCount: 0, updatedAt: baseNow + 5000 },
    });
    expect(readAdmiralSnapshot().state?.delegations.map((d) => d.id)).toEqual(["del-b"]);
    expect(readAdmiralSnapshot().state?.historyCount).toBe(3);

    // 7. Old conversation delegation link resolves via { delegationId } and opens detail without empty delegation noise
    await act(async () => {
      openAdmiralDelegationDetail("del-old-pruned", false);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(historyCalls.some((c) => c.delegationId === "del-old-pruned")).toBe(true);
    expect(host.querySelector('[data-testid="admiral-task-summary-text"]')?.textContent).toContain("이미 정리된 캐시 점검 태스크");
    expect(host.querySelector('[data-testid="admiral-detail-delegations-list"]')).toBeNull();

    // 8. Opening active task detail separates Admiral summary from original request and respects clearedThrough
    act(() => { openAdmiralTaskDetail("task-active", false); });
    expect(host.querySelector('[data-testid="admiral-task-summary-text"]')?.textContent).toContain("보리 사령관이 인증 개편 목표를 진행 중");
    const sourceBox = host.querySelector('[data-testid="admiral-task-source-requests"]');
    expect(sourceBox?.textContent).toContain("인증 흐름 전체 점검하고 고쳐줘");
    expect(sourceBox?.textContent).not.toContain("지워진 이전 요청");
    expect(host.querySelector('[data-testid="admiral-source-cleared-note"]')).not.toBeNull();

    // 9. Excluded failed delegation stays failed in raw status but is shown as "범위에서 제외",
    // does not trigger attention or pollute latest Commodore result, links to excludedByMessageSeq,
    // and sole-excluded "closed" tasks filter as finished rather than attention.
    const delExcluded: AdmiralDelegation = {
      id: "del-excluded",
      taskId: "task-closed",
      commodoreId: "comm-3",
      commodoreAlias: "마루",
      request: "불필요한 하위 작업",
      status: "failed",
      needsAttention: false,
      attentionReason: "commodore_turn_failed",
      summary: "실패한 구 요약",
      excludedAt: baseNow + 6000,
      excludedByMessageSeq: 12,
      createdAt: baseNow,
      updatedAt: baseNow + 6000,
    };
    const closedTask: AdmiralTask = {
      id: "task-closed",
      title: "철회된 하위 점검",
      description: "사용자 요청으로 범위에서 제외됨",
      emoji: "🚫",
      delegationIds: ["del-excluded"],
      sourceMessageSeqs: [10],
      status: "closed",
      createdAt: baseNow,
      updatedAt: baseNow + 6000,
      completedAt: baseNow + 6000,
    };
    emit({ op: "transcript", entry: { seq: 12, at: baseNow + 6000, kind: "message", text: "그 작업은 빼고 진행해" } });
    emit({
      op: "state",
      state: makeState({
        tasks: [closedTask],
        historyCount: 0,
        delegations: [delExcluded],
        clearedThrough: 5,
      }),
    });
    act(() => { openAdmiralTaskDetail("task-closed", false); });
    expect(host.querySelector('[data-admiral-task-item="task-closed"]')?.classList.contains("is-attention")).toBe(false);
    expect(host.querySelector('[data-admiral-task-item="task-closed"]')?.textContent).toContain("범위에서 제외");
    expect(host.querySelector('[data-testid="admiral-excluded-badge"]')?.textContent).toBe("범위에서 제외");
    expect(host.querySelector('[data-testid="admiral-excluded-source-link-12"]')).not.toBeNull();
    expect(host.querySelector('[data-source-seq="12"]')?.textContent).toContain("그 작업은 빼고 진행해");
  });

  it("syncs shared Admiral style across The World and Console avatars, migrates legacy localStorage once, and respects explicit overrides", async () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => {
      testStorage.unbind();
    });

    // 1. One-time migration when persisted === false & legacy device storage exists (with only experiments.theWorld enabled)
    testStorage.storage.device.set(
      ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
      JSON.stringify({ tone: "cerulean", hat: "explorer", cape: "forest", trail: "sakura" }),
    );
    let serverStyle: AdmiralStyle = DEFAULT_ADMIRAL_STYLE;
    let serverPersisted = false;
    let holdNextStyleGet = false;
    let releaseHeldStyleGet: (() => void) | null = null;
    const stylePosts: Record<string, unknown>[] = [];
    let channelHandler: ((event: unknown) => void) | null = null;

    hydrateGlobalSettings({
      experiments: { admiral: false, theWorld: true },
    } as never);

    const dispose = installAdmiralState({
      api: {
        fetch: async (path: string, init?: RequestInit) => {
          if (path === "/admiral/style" && (!init?.method || init.method === "GET")) {
            if (holdNextStyleGet) {
              holdNextStyleGet = false;
              const snapshotResponse = { style: { ...serverStyle }, persisted: serverPersisted, updatedAt: 1000 };
              await new Promise<void>((resolve) => {
                releaseHeldStyleGet = resolve;
              });
              return Response.json(snapshotResponse);
            }
            return Response.json({ style: serverStyle, persisted: serverPersisted, updatedAt: 1000 });
          }
          if (path === "/admiral/style" && init?.method === "POST") {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            stylePosts.push(body);
            if (!(body.ifUnset === true && serverPersisted)) {
              serverStyle = {
                tone: (body.tone as AdmiralStyle["tone"] | undefined) ?? serverStyle.tone,
                hat: (body.hat as AdmiralStyle["hat"] | undefined) ?? serverStyle.hat,
                cape: (body.cape as AdmiralStyle["cape"] | undefined) ?? serverStyle.cape,
                trail: (body.trail as AdmiralStyle["trail"] | undefined) ?? serverStyle.trail,
              };
              serverPersisted = true;
            }
            return Response.json({ style: serverStyle, persisted: serverPersisted, updatedAt: 2000 });
          }
          return Response.json({ error: "admiral_disabled" }, { status: 403 });
        },
      } as never,
      consoleEvents: {
        subscribe: (channel: string, handler: (event: unknown) => void) => {
          if (channel === ADMIRAL_CHANNEL) channelHandler = handler;
          return () => { if (channelHandler === handler) channelHandler = null; };
        },
      } as never,
      models: {
        read: () => null,
        load: async () => null,
        subscribe: () => () => undefined,
      } as never,
    });
    cleanups.push(dispose);

    await vi.waitFor(() => {
      expect(readAdmiralStyle()).toEqual({ tone: "cerulean", hat: "explorer", cape: "forest", trail: "sakura" });
    });
    expect(stylePosts[0]).toEqual({
      tone: "cerulean",
      hat: "explorer",
      cape: "forest",
      trail: "sakura",
      ifUnset: true,
    });
    expect(testStorage.storage.device.get(ADMIRAL_STYLE_LEGACY_STORAGE_KEY)).toBeNull();
    expect(getWorldStoreSnapshot().admiralStyle).toEqual({
      tone: "cerulean",
      hat: "explorer",
      cape: "forest",
      trail: "sakura",
    });

    // 2. Mount AdmiralAvatar (default shared + explicit override) and verify live updates from World setAdmiralStyle & SSE
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });
    act(() => {
      root.render(createElement("div", null,
        createElement(AdmiralAvatar, { state: "idle", testId: "shared-avatar" }),
        createElement(AdmiralAvatar, { state: "idle", hat: "crown", tone: "rose", cape: "none", testId: "override-avatar" }),
      ));
    });

    const sharedCanvas = () => host.querySelector('[data-testid="shared-avatar"]') as HTMLElement;
    const overrideCanvas = () => host.querySelector('[data-testid="override-avatar"]') as HTMLElement;
    expect(sharedCanvas().dataset.starHat).toBe("explorer");
    expect(sharedCanvas().dataset.starTone).toBe("cerulean");
    expect(sharedCanvas().dataset.starCape).toBe("forest");
    expect(overrideCanvas().dataset.starHat).toBe("crown");
    expect(overrideCanvas().dataset.starTone).toBe("rose");
    expect(overrideCanvas().dataset.starCape).toBe("none");

    // World setAdmiralStyle updates Console avatar & POSTs to /admiral/style without reload
    await act(async () => {
      setAdmiralStyle({ hat: "flower_crown", cape: "aurora" });
      await Promise.resolve();
    });
    expect(sharedCanvas().dataset.starHat).toBe("flower_crown");
    expect(sharedCanvas().dataset.starCape).toBe("aurora");
    expect(stylePosts[stylePosts.length - 1]).toEqual({ hat: "flower_crown", cape: "aurora" });

    // Live SSE op: "style" updates both Console avatar and World store immediately
    act(() => {
      channelHandler?.({
        op: "style",
        style: { tone: "plum", hat: "none", cape: "hero", trail: "rainbow" },
        persisted: true,
        updatedAt: 3000,
      });
    });
    expect(sharedCanvas().dataset.starHat).toBe("none");
    expect(sharedCanvas().dataset.starTone).toBe("plum");
    expect(sharedCanvas().dataset.starCape).toBe("hero");
    expect(getWorldStoreSnapshot().admiralStyle).toEqual({
      tone: "plum",
      hat: "none",
      cape: "hero",
      trail: "rainbow",
    });

    // 3. When server already has persisted === true, reload adopts server value without overwriting & cleans legacy key
    serverStyle = { tone: "moss", hat: "admiral", cape: "starlight", trail: "stardust" };
    serverPersisted = true;
    testStorage.storage.device.set(
      ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
      JSON.stringify({ tone: "crimson", hat: "crown", cape: "hero", trail: "none" }),
    );
    const postCountBefore = stylePosts.length;
    await act(async () => {
      await loadAdmiralStyle();
    });
    expect(stylePosts).toHaveLength(postCountBefore);
    expect(testStorage.storage.device.get(ADMIRAL_STYLE_LEGACY_STORAGE_KEY)).toBeNull();
    expect(readAdmiralStyle()).toEqual(serverStyle);
    expect(sharedCanvas().dataset.starHat).toBe("admiral");
    expect(sharedCanvas().dataset.starTone).toBe("moss");

    // 4. Stale in-flight GET completing after a live SSE style update must NOT revert the live update
    holdNextStyleGet = true;
    const staleLoad = loadAdmiralStyle();
    await vi.waitFor(() => {
      expect(releaseHeldStyleGet).not.toBeNull();
    });
    act(() => {
      channelHandler?.({
        op: "style",
        style: { tone: "teal", hat: "explorer", cape: "forest", trail: "stardust" },
        persisted: true,
        updatedAt: 4000,
      });
    });
    await act(async () => {
      releaseHeldStyleGet?.();
      await staleLoad;
    });
    expect(readAdmiralStyle()).toEqual({ tone: "teal", hat: "explorer", cape: "forest", trail: "stardust" });
    expect(sharedCanvas().dataset.starHat).toBe("explorer");
    expect(getWorldStoreSnapshot().admiralStyle.hat).toBe("explorer");
  });
});
