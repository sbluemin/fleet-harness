// @vitest-environment jsdom
import { expectObjectivePanelReturn } from "../../../tests/objective-panel.js";
import { readAnswerFlow, staleAnswerSeqs } from "../client/admiral-answers.js";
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
  type AdmiralApproval,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralTask,
  type AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import {
  answerAdmiralAsk,
  clearAdmiralLastRecall,
  closeAdmiralRailDrawer,
  decideAdmiralApproval,
  editAdmiralPlan,
  enterAdmiralPlanning,
  hasVisibleAdmiralTranscript,
  installAdmiralState,
  isAdmiralRailVisible,
  launchAdmiralPlan,
  loadAdmiralStyle,
  openAdmiralDelegationInRail,
  readAdmiralSettled,
  readAdmiralSnapshot,
  readAdmiralStyle,
  recallAdmiralOperation,
  sendAdmiralMessage,
  setAdmiralCommandMode,
  setAdmiralRailOpen,
  toggleAdmiralRail,
} from "../client/admiral-state.js";
import { AdmiralActivityPanel, buildTaskCommodoreBranches } from "../client/admiral-activity-panel.js";
import { AdmiralConversationBody } from "../client/admiral-conversation.js";
import { AdmiralDeck } from "../client/deck/admiral-deck.js";
import { formatAdmiralAttentionReason, formatAdmiralTurnFailure } from "../client/i18n.js";
import { readAdmiralDraft } from "../client/admiral-draft.js";
import { AdmiralNavigationContext } from "../client/admiral-nav-context.js";
import { applyObjectiveResponse } from "../../objectives/client/objectives-state.js";
import { CommodorePanelHostContext, type CommodorePanelHost } from "../../commodore/client/commodore-panel-host.js";
import { objectiveSummaryChipTone } from "../../objectives/client/objective-status-chip.js";
import { AdmiralAvatar } from "../client/admiral-avatar.js";
import { collectAdmiralAskItems } from "../client/admiral-decision-dock.js";
import { delegationObjectives } from "../client/openui-ports.js";
import { hydrateGlobalSettings } from "../../settings/client/global-settings-store.js";
import { createServerStore, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { ensureServerSseConnected } from "../../../core/client/src/integration/objective-records-sse.js";
import { createScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { bindFleetForTest, bindTestStorage, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { ADMIRAL_ACTIVITY_SECTIONS_KEY } from "../../../core/client/src/runtime/screen-storage.js";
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

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
  });

  type FetchImpl = (path: string, init?: RequestInit) => Promise<Response>;

  /** 가짜 콘솔 하나. 제독의 요청은 `/api/v1`을 떼고 `fetchImpl`이 받는다. */
  function createConsole(fetchImpl: FetchImpl, id = "home") {
    const connection = createFakeServerConnection({ id, status: "open", onRequest: async (path, init) => path.endsWith("/message-receipt")
      ? Response.json({ status: (JSON.parse(String(init!.body)) as { prepare?: boolean }).prepare ? "missing" : "accepted" })
      : fetchImpl(path.replace(/^\/api\/v1/, ""), init) });
    const server = createServerStore({ connection, screenStorage: getOptionalScreenStorage() ?? createScreenStorage({ backend: null }) });
    cleanups.push(() => server.dispose());
    return { server, emit: (event: unknown) => { for (const stream of connection.openStreams) (stream as unknown as { emit(channel: string, data: string): void }).emit(ADMIRAL_CHANNEL, JSON.stringify(event)); } };
  }

  /** 그 함대의 대표에 제독을 세운다. */
  function mountAdmiral(server: ServerStore, experiments: Record<string, boolean> = { admiral: true }): void {
    hydrateGlobalSettings({ experiments } as never, server);
    const unbind = bindFleetForTest(server);
    ensureServerSseConnected(server);
    const dispose = installAdmiralState({ models: { read: () => null, load: async () => null, subscribe: () => () => undefined } as never });
    cleanups.push(() => { dispose(); unbind(); });
  }

  function setupHarness(fetchImpl: FetchImpl) {
    const { server, emit } = createConsole(fetchImpl);
    mountAdmiral(server);
    return { server, emit: (event: AdmiralEvent) => emit(event) };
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

  it("sends @-references with U+FFFC intact and omits empty references", async () => {
    const sentBodies: Record<string, unknown>[] = [];

    setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/message") {
        sentBodies.push(body);
        return Response.json({ ok: true });
      }
      return Response.json(makeState());
    });

    // 1. Plain message without references omits `references` field
    expect(await sendAdmiralMessage("상태 알려줘", "ko")).toBe(true);
    expect(sentBodies[0]).toEqual({ text: "상태 알려줘", language: "ko" });
    expect("references" in sentBodies[0]!).toBe(false);

    // 2. Message with @-references preserves U+FFFC and normalizes wire references (strips plugin `label`)
    const refText = `${CONVERSATION_REFERENCE_MARK} 와 ${CONVERSATION_REFERENCE_MARK} 그리고 ${CONVERSATION_REFERENCE_MARK} 확인해 줘`;
    expect(await sendAdmiralMessage(refText, "ko", {
      references: [
        { kind: "commodore", id: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "peerObjective", id: "11234567-89ab-cdef-0123-456789abcdef", commodoreId: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "plugin", id: "papercuts", label: "Papercuts" },
      ],
    })).toBe(true);
    expect(sentBodies[1]).toEqual({
      text: refText,
      language: "ko",
      references: [
        { kind: "commodore", id: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "peerObjective", id: "11234567-89ab-cdef-0123-456789abcdef", commodoreId: "01234567-89ab-cdef-0123-456789abcdef" },
        { kind: "plugin", id: "papercuts" },
      ],
    });
    expect(String(sentBodies[1]!.text).split(CONVERSATION_REFERENCE_MARK).length - 1).toBe(3);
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

    // 완료 후 보관한 목표는 작업 카드에서 「보관」 칩으로 서고, 복원 스냅샷이 오면 원래 「완료」로 돌아온다.
    const doneId = "11111111-1111-1111-1111-111111111111";
    const task: AdmiralTask = {
      id: "task-multi", title: "두 목표", description: "", emoji: "", delegationIds: [delegation.id], sourceMessageSeqs: [1],
      status: "active", createdAt: 50, updatedAt: 200,
    };
    const chipTones = (archived: boolean) => {
      const summary = { ...delegation.objectives![0]!, ...(archived ? { archived: true } : {}) };
      const branches = buildTaskCommodoreBranches(task, new Map([[delegation.id, delegation]]), new Map([[doneId, summary]]), new Map());
      return branches[0]!.objectives.map((objective) => objectiveSummaryChipTone(objective));
    };
    expect(chipTones(true)).toEqual(["archived", "running"]);
    expect(chipTones(false)).toEqual(["done", "running"]);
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
      const testStorage = bindTestStorage();
    cleanups.push(() => {
      testStorage.unbind();
    });

    setAdmiralRailOpen(true, false);
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: originalHeight });
      window.dispatchEvent(new Event("resize"));
    });

    // Reset rail state to defaults (docked open, drawer closed)
    const testStorage = bindTestStorage();
    cleanups.push(() => {
      testStorage.unbind();
    });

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

    // 4. Delegation rail request at 895px opens drawer, resizing wide -> narrow resets drawer so it does not cover composer
    act(() => { openAdmiralDelegationInRail("del-1", true); });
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

  it("renders task→commodore→objective hierarchy without duplicate objectives, focuses a task on click, auto-hides after 24h, and reveals archived items on search", async () => {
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

    const testStorage = bindTestStorage();
    cleanups.push(() => {
      testStorage.unbind();
    });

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

    // 1. Visible by default: activeTask + expiringTask; server historyCount surfaced in search placeholder
    expect(host.querySelector('[data-admiral-task-item="task-active"]')).not.toBeNull();
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).not.toBeNull();
    expect(host.querySelector('[data-admiral-task-item="task-archived"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[data-testid="admiral-activity-search"]')?.placeholder).toContain("2");

    // A single report can cover two delegations in one operation and a third in another.
    const combined = {
      turnId: "combined", reportDelegationIds: [delA.id, delB.id, delDirect.id],
      text: "두 점검을 마쳤어요.\n\n추가 조치가 필요 없어요.",
    };
    const active = host.querySelector('[data-admiral-task-item="task-active"]')!;
    const recent = host.querySelector('[data-admiral-task-item="task-recent"]')!;
    act(() => {
      emit({ op: "transcript", entry: { kind: "text", seq: 13, at: baseNow, ...combined } });
      emit({ op: "transcript", entry: {
        kind: "text", seq: 14, at: baseNow, text: "배포 기록도 보관했어요.\n\n| 기록 | 자리 |\n|---|---|\n| 배포 | 보관함 |", reportDelegationIds: [delDirect.id],
      } });
    });
    // The full report stays in the chat. The panel keeps a short summary and the way back to it.
    expect(active.textContent + recent.textContent!).not.toContain("추가 조치가 필요 없어요.");
    const rowOf = (item: Element) => item.querySelector<HTMLButtonElement>('[data-testid="admiral-task-row"]')!;
    act(() => { rowOf(recent).click(); });
    expect(recent.textContent).toContain("배포 기록도 보관했어요.");
    expect(recent.textContent).not.toContain("보관함");
    act(() => { recent.querySelector<HTMLButtonElement>('[data-testid="admiral-task-report-task-recent"]')!.click(); });
    expect(readAdmiralSnapshot().requestedReport?.seq).toBe(14);
    // Opening another operation folds this one.
    act(() => { rowOf(active).click(); });
    expect([rowOf(active), rowOf(recent)].map((row) => row.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    act(() => { active.querySelector<HTMLButtonElement>('[data-testid="admiral-task-report-task-active"]')!.click(); });
    expect(readAdmiralSnapshot().requestedReport?.seq).toBe(13);
    act(() => { rowOf(active).click(); });

    // 2. Deduplicates same objective under same Commodore and shows latest progress (2/3)
    const activeRowBtn = host.querySelector<HTMLButtonElement>('[data-admiral-task-item="task-active"] [data-testid="admiral-task-row"]')!;
    expect(activeRowBtn.getAttribute("aria-expanded")).toBe("false");
    act(() => { activeRowBtn.click(); });
    const objItems = host.querySelectorAll(`[data-admiral-objective-item="${objId}"]`);
    expect(objItems).toHaveLength(1);
    expect(objItems[0]?.textContent).toContain("2/3");

    // 3. Auto-hides expiringTask once 24h elapses on an open screen, and delegation reveal still surfaces it
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).toBeNull();
    act(() => { openAdmiralDelegationInRail("del-direct", false); });
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).not.toBeNull();

    // 4. Debounced server history search reveals archivedTask (deduplicating activeTask) and supports Load more
    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="admiral-activity-search"]')!;
    // A phrase found only in the original request still matches its operation.
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "고쳐줘");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('[data-admiral-task-item="task-active"]')).not.toBeNull();
    expect(host.querySelector('[data-admiral-task-item="task-recent"]')).toBeNull();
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

    // 7. A delegation link clears search and focuses its owning task.
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "매칭안됨");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('[data-admiral-task-item="task-active"]')).toBeNull();
    act(() => { openAdmiralDelegationInRail("del-b", false); });
    act(() => { vi.advanceTimersByTime(32); });
    const focusedTask = host.querySelector('[data-admiral-task-item="task-active"]');
    expect(focusedTask?.querySelector('[data-testid="admiral-task-row"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(focusedTask?.querySelector('[data-admiral-branch-commodore]')).not.toBeNull();
    // 7b. Section accordion collapse ("active" & "recent") persists to device storage,
    // survives unmount/remount, and delegation reveal expands only the owning section.
    const freshCompletedTask: AdmiralTask = {
      ...expiringTask,
      id: "task-recent-fresh",
      completedAt: baseNow + 4500,
      updatedAt: baseNow + 4500,
    };
    act(() => {
      emit({
        op: "tasks",
        historyCount: 3,
        tasks: [{ ...activeTask, delegationIds: ["del-b"] }, freshCompletedTask],
        star: { state: "working", activeTasks: 1, attentionCount: 0, updatedAt: baseNow + 5000 },
      });
    });
    const recentToggle = host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')!;
    const activeToggle = host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="active"]')!;
    expect(recentToggle.getAttribute("aria-expanded")).toBe("true");
    expect(activeToggle.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      recentToggle.click();
      activeToggle.click();
    });
    expect(recentToggle.getAttribute("aria-expanded")).toBe("false");
    expect(activeToggle.getAttribute("aria-expanded")).toBe("false");
    expect(JSON.parse(testStorage.storage.device.get(ADMIRAL_ACTIVITY_SECTIONS_KEY) ?? "{}")).toEqual({
      attention: false,
      active: true,
      recent: true,
    });

    // Unmount and remount preserves collapsed state
    act(() => { root.unmount(); });
    const remountedRoot = createRoot(host);
    cleanups.push(() => {
      act(() => { remountedRoot.unmount(); });
    });
    act(() => {
      remountedRoot.render(createElement(AdmiralActivityPanel, { language: "ko" }));
    });
    expect(
      host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="active"]')?.getAttribute("aria-expanded"),
    ).toBe("false");

    // Delegation reveal expands only the owning section ("active") without uncollapsing "recent"
    act(() => { openAdmiralDelegationInRail("del-b", false); });
    expect(
      host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="active"]')?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')?.getAttribute("aria-expanded"),
    ).toBe("false");

    // Re-expand recent before step 8 so step 8 sees the closed task row
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')!.click();
    });

    // 8. Excluded failed delegation stays failed in raw status but is shown as non-interactive "범위에서 제외",
    // does not trigger attention, and sole-excluded "closed" tasks filter as finished rather than attention.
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
    act(() => {
      emit({
        op: "state",
        state: makeState({
          tasks: [closedTask],
          historyCount: 0,
          delegations: [delExcluded],
          clearedThrough: 5,
        }),
      });
    });
    expect(host.querySelector('[data-admiral-task-item="task-closed"]')?.classList.contains("is-attention")).toBe(false);
    act(() => { host.querySelector<HTMLButtonElement>('[data-admiral-task-item="task-closed"] [data-testid="admiral-task-row"]')!.click(); });
    const directPreview = host.querySelector('[data-admiral-task-item="task-closed"] .admiral-task-direct-preview');
    expect(directPreview?.tagName).toBe("SPAN");
    expect(directPreview?.textContent).toBe("범위에서 제외");
    expect(historyCalls.every((c) => !("delegationId" in c))).toBe(true);
  });

  it("lets a hosting window open and close Admiral activity without reading or changing the Console's own panel", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    cleanups.push(() => vi.unstubAllGlobals());
    const testStorage = bindTestStorage();
    cleanups.push(() => { testStorage.unbind(); });
    const { emit } = setupHarness(async (path) => Response.json(path === "/admiral/transcript"
      ? { entries: [], hasMore: false, clearedThrough: 0 }
      : makeState()));
    const task: AdmiralTask = {
      id: "task-host", title: "결정을 기다리는 작전", description: "", emoji: "🌊",
      delegationIds: ["del-host"], sourceMessageSeqs: [1], status: "active", createdAt: 1000, updatedAt: 1000,
    };
    const delegation: AdmiralDelegation = {
      id: "del-host", taskId: task.id, commodoreId: "comm-host", commodoreAlias: "보리", request: "목표 실행",
      status: "waiting_input", needsAttention: true, createdAt: 1000, updatedAt: 1000,
      openAsks: [{ id: "ask-host", reason: "방향 선택 필요", questions: [{ id: "q1", text: "어느 쪽으로 할까요?", options: [{ id: "a", label: "가" }, { id: "b", label: "나" }] }] }],
      objectives: [{ objectiveId: "obj-host", commodoreId: "comm-host", title: "호스트 목표", status: "open", missionsDone: 0, missionsTotal: 1, updatedAt: 1000 }],
    };
    // 콘솔에서는 패널을 열어 두었고 창은 닫아 두었다.
    setAdmiralRailOpen(true, false);
    setAdmiralRailOpen(false, true);
    const consolePanel = () => { const { railOpen, railDrawerOpen } = readAdmiralSnapshot(); return { railOpen, railDrawerOpen }; };
    const setOpen = vi.fn();
    const panelHost: CommodorePanelHost = {
      open: true, setOpen, isDrawer: false, dockStageWidth: 1480, areaWidth: 1480, widthKey: "test-width", openObjective: vi.fn(), openCommodore: vi.fn(),
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => { act(() => { root.unmount(); }); host.remove(); });
    const render = (open: boolean) => act(() => {
      root.render(createElement(CommodorePanelHostContext.Provider, { value: { ...panelHost, open } }, createElement(AdmiralActivityPanel, { language: "ko" })));
    });
    act(() => emit({ op: "state", state: makeState({ tasks: [task], delegations: [delegation] }) }));
    render(false);
    expect(host.querySelector(".commodore-objective-panel-list")).toBeNull();
    render(true);
    const panel = host.querySelector<HTMLElement>('[data-testid="admiral-activity-panel"]')!;
    expect(panel.getAttribute("data-panel-mode")).toBe("list");

    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="admiral-task-decide-ask-host"]')!.click(); });
    expect(readAdmiralSnapshot().requestedAsk).toMatchObject({ delegationId: "del-host", askId: "ask-host" });
    expect(setOpen).not.toHaveBeenCalled();

    expect(host.querySelector<HTMLButtonElement>("[data-objective-panel-close]")).toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(setOpen).toHaveBeenLastCalledWith(false);
    expect(consolePanel()).toEqual({ railOpen: true, railDrawerOpen: false });
  });

  it("slides into reused objective detail without chat jump links and restores accordion and scroll on panel back", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    cleanups.push(() => vi.unstubAllGlobals());
    const testStorage = bindTestStorage();
    cleanups.push(() => { testStorage.unbind(); });

    const baseNow = Date.now();
    const openObjectiveSpy = vi.fn();
    const { emit, server } = setupHarness(async (path) => {
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      return Response.json(makeState());
    });

    applyObjectiveResponse({
      id: "obj-slide",
      commodoreId: "comm-slide",
      theaterId: "th-slide",
      title: "슬라이드 대상 목표",
      brief: "패널 내부에서 바로 확인하는 목표 상세",
      createdAt: baseNow,
      updatedAt: baseNow,
      boardUpdatedAt: baseNow,
      removed: null,
      done: null,
      archived: false,
      commenced: true,
      pending: false,
      missions: [],
      criteria: [],
      results: [],
      consultations: [],
      members: [],
    } as never, server);

    const activeTask: AdmiralTask = {
      id: "task-slide-active",
      title: "진행 중 태스크",
      description: "하위 목표를 눌러 패널 상세로 진입",
      emoji: "🌊",
      delegationIds: ["del-slide-1"],
      sourceMessageSeqs: [1],
      status: "active",
      createdAt: baseNow,
      updatedAt: baseNow,
    };
    const recentTask: AdmiralTask = {
      id: "task-slide-recent",
      title: "최근 완료 태스크",
      description: "아코디언 접힘 상태 유지 검증",
      emoji: "⭐",
      delegationIds: [],
      sourceMessageSeqs: [2],
      status: "completed",
      createdAt: baseNow - 1000,
      updatedAt: baseNow - 500,
      completedAt: baseNow - 500,
    };
    const delegation: AdmiralDelegation = {
      id: "del-slide-1",
      taskId: "task-slide-active",
      commodoreId: "comm-slide",
      commodoreAlias: "보리",
      request: "목표 실행",
      status: "working",
      needsAttention: false,
      objectives: [{
        objectiveId: "obj-slide",
        commodoreId: "comm-slide",
        title: "슬라이드 대상 목표",
        status: "open",
        missionsDone: 1,
        missionsTotal: 2,
        updatedAt: baseNow,
      }],
      createdAt: baseNow,
      updatedAt: baseNow,
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    act(() => {
      emit({
        op: "state",
        state: makeState({
          tasks: [activeTask, recentTask],
          delegations: [delegation],
        }),
      });
      root.render(
        createElement(
          AdmiralNavigationContext.Provider,
          { value: { openObjective: openObjectiveSpy } },
          createElement(AdmiralActivityPanel, { language: "ko" }),
        ),
      );
    });

    const panel = host.querySelector<HTMLElement>('[data-testid="admiral-activity-panel"]')!;
    const listEl = host.querySelector<HTMLElement>(".commodore-objective-panel-list")!;
    const recentToggle = host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')!;
    expect(panel.getAttribute("data-panel-mode")).toBe("list");

    // Collapse "recent" accordion and set list scrollTop before clicking the objective row
    act(() => { recentToggle.click(); });
    expect(recentToggle.getAttribute("aria-expanded")).toBe("false");
    listEl.scrollTop = 180;

    const taskRowBtn = host.querySelector<HTMLButtonElement>('[data-admiral-task-item="task-slide-active"] [data-testid="admiral-task-row"]')!;
    act(() => { taskRowBtn.click(); });
    const historyLenBefore = window.history.length;
    const objBtn = host.querySelector<HTMLButtonElement>('[data-admiral-objective-item="obj-slide"] .side-bar-cluster-row-main')!;
    act(() => { objBtn.click(); });

    expect(openObjectiveSpy).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLenBefore);
    expect(panel.getAttribute("data-panel-mode")).toBe("detail");
    const sheet = host.querySelector<HTMLElement>('[data-command-board-sheet="obj-slide"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.querySelector(".command-board-sheet-open-link")).toBeNull();
    expect(sheet?.querySelector(".command-board-sheet-mainref-btn")).toBeNull();

    // Panel back button returns to list while preserving collapsed accordion & scrollTop
    const backBtn = sheet!.querySelector<HTMLButtonElement>('button[aria-label="작전 목록으로 돌아가기"]')!;
    expect(backBtn).not.toBeNull();
    expectObjectivePanelReturn(sheet!, '[data-admiral-objective-item="obj-slide"] .side-bar-cluster-row-main');

    expect(panel.getAttribute("data-panel-mode")).toBe("list");
    expect(host.querySelector<HTMLButtonElement>('[data-objective-panel-section-toggle="recent"]')?.getAttribute("aria-expanded")).toBe("false");
    expect(listEl.scrollTop).toBe(180);

    const restoredTask = host.querySelector<HTMLButtonElement>('[data-admiral-task-item="task-slide-active"] [data-testid="admiral-task-row"]');
    expect(restoredTask?.getAttribute("aria-expanded")).toBe("true");
  });

  it("syncs shared Admiral style across The World and Console avatars, migrates legacy localStorage once, and respects explicit overrides", async () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => {
      testStorage.unbind();
    });

    // 1. One-time migration when persisted === false & legacy device storage exists
    testStorage.storage.device.set(
      ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
      JSON.stringify({ tone: "cerulean", hat: "explorer", cape: "forest", trail: "sakura" }),
    );
    let serverStyle: AdmiralStyle = DEFAULT_ADMIRAL_STYLE;
    let serverPersisted = false;
    let holdNextStyleGet = false;
    let releaseHeldStyleGet: (() => void) | null = null;
    const stylePosts: Record<string, unknown>[] = [];
    const { server, emit } = createConsole(async (path, init) => {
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
    });
    mountAdmiral(server, { theWorld: true });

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
      emit({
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
      emit({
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

  it("formats Admiral own turn failures with known error copy and never exposes raw detail, paths, or accounts", () => {
    // Known causes from detail map to existing KO/EN error messages
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "authentication-required", "ko")).toBe("Claude에 로그인되지 않았어요");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "Not logged in · Please run /login (/Users/alice/.claude)", "en")).toBe("Not signed in to Claude");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "agent_cli_unavailable", "ko")).toBe("선택한 모델의 에이전트 CLI를 쓸 수 없어요");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "spawn /Users/alice/.local/bin/claude ENOENT", "en")).toBe("The agent CLI for the selected model is unavailable");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "API Error: 429 usage limit reached", "ko")).toBe("요청 한도");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "API Error: 429 rate limit exceeded", "en")).toBe("rate limit");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "network", "ko")).toBe("네트워크");
    expect(formatAdmiralTurnFailure("admiral_turn_failed", "network", "en")).toBe("network");

    // Unknown details containing file paths or accounts fall back to safe default copy without leaking raw text
    const leaked = "TypeError: failed reading /Users/alice/private/token.json for alice@example.com";
    const fallbackKo = formatAdmiralTurnFailure("admiral_turn_failed", leaked, "ko");
    const fallbackEn = formatAdmiralTurnFailure("admiral_turn_failed", leaked, "en");
    expect(fallbackKo).toBe("제독이 응답하는 중 오류가 발생했어요.");
    expect(fallbackEn).toBe("Admiral ran into an error while responding.");
    expect(fallbackKo).not.toContain("admiral_turn_failed");
    expect(fallbackKo).not.toContain("/Users/alice");
    expect(fallbackKo).not.toContain("alice@example.com");
    expect(fallbackEn).not.toContain("TypeError");

    // formatAdmiralAttentionReason shares the same default copy and auth mapping
    expect(formatAdmiralAttentionReason("admiral_turn_failed", "ko")).toBe("제독이 응답하는 중 오류가 발생했어요.");
    expect(formatAdmiralAttentionReason("admiral_turn_failed", "en")).toBe("Admiral ran into an error while responding.");
    expect(formatAdmiralAttentionReason("authentication-required", "ko")).toBe("Claude에 로그인되지 않았어요");
    expect(formatAdmiralAttentionReason("authentication-required", "en")).toBe("Not signed in to Claude");

    // 사령관의 글에 섞인 식별자와 알려진 오류 이름은 보일 때만 걷어 내고, 링크와 모르는 이름은 건드리지 않는다.
    const id = "d0f9465c-1b2a-4c3d-8e4f-0123456789ab";
    expect(formatAdmiralAttentionReason(`ask(a_${id}) 답변(기준 선택)을 기다립니다.`, "ko")).toBe("질문 답변(기준 선택)을 기다립니다.");
    expect(formatAdmiralAttentionReason("`ask(a_d0f9465c-…)`에 답해 주세요", "ko")).toBe("질문에 답해 주세요");
    expect(formatAdmiralAttentionReason(`목표 ${id}를 열었지만 멈췄습니다 (gateway_models_unavailable, objectiveId: ${id}).`, "ko")).toBe("목표를 열었지만 멈췄습니다 (“모델 목록을 쓸 수 없어요”).");
    expect(formatAdmiralAttentionReason("Stopped: gateway_models_unavailable", "en")).toBe("Stopped: “The model list is unavailable”");
    const kept = `See https://example.com/${id} and the user_id column`;
    expect(formatAdmiralAttentionReason(kept, "en")).toBe(kept);
  });

  it("handles operation planning events, planId live stream isolation, option edits, 409 plan_changed launch guard, and stage enter/leave", async () => {
    const calls: { path: string; body: Record<string, unknown> }[] = [];
    const basePlan = {
      id: "plan-1",
      rev: 2,
      name: "새벽 항로",
      aim: "결제 흐름 정리",
      ships: [{
        id: "s1",
        commodoreId: "comm-1",
        goal: "결제 완성",
        items: ["체크아웃 정리"],
        why: "결제 담당",
        wave: 1,
      }],
      aside: [],
      moves: [],
      talk: [],
      consults: [],
      createdAt: 1000,
      updatedAt: 1000,
    };
    let launchConflict = true;
    let commandFails = true;
    let messageFails = true;

    const { emit } = setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ path, body });
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/command") {
        if (body.mode === "ask" && commandFails) return Response.json({ error: "admiral_stopping" }, { status: 503 });
        return Response.json(makeState({ command: body.mode as "ask" | "full" }));
      }
      if (path === "/admiral/message") {
        return messageFails ? Response.json({ error: "admiral_stopping" }, { status: 503 }) : Response.json({ ok: true });
      }
      if (path === "/admiral/plan-edit") {
        return Response.json({ error: "proposal_expired" }, { status: 409 });
      }
      if (path === "/admiral/plan-launch") {
        if (launchConflict) {
          return Response.json({ error: "plan_changed" }, { status: 409 });
        }
        return Response.json({ taskId: "task_plan-1", state: makeState() });
      }
      return Response.json(makeState({ planning: basePlan }));
    });

    // 1. Start from an empty transcript and switch command mode via POST /admiral/command
    emit({ op: "cleared", clearedThrough: 0, star: makeState().star });
    expect(await setAdmiralCommandMode("full")).toBe(true);
    expect(readAdmiralSnapshot().state?.command).toBe("full");

    // Choosing planning turns full command off; if that fails, planning is not entered while authority is still full
    expect(await enterAdmiralPlanning()).toBe(false);
    expect(readAdmiralSnapshot()).toMatchObject({ composing: "chat", error: "admiral_stopping", state: { command: "full" } });
    commandFails = false;
    expect(await enterAdmiralPlanning()).toBe(true);
    expect(readAdmiralSnapshot()).toMatchObject({ composing: "plan", state: { command: "ask" } });

    // 2. A first message that fails leaves the choice and says why where it was written
    expect(await sendAdmiralMessage("결제 열어 줘", "ko", { plan: true })).toBe(false);
    expect(readAdmiralSnapshot()).toMatchObject({ composing: "plan", planError: null, error: expect.any(String) });
    emit({ op: "plan", plan: { ...basePlan, id: "plan-other" } });
    expect(readAdmiralSnapshot().state?.planning?.id).toBe("plan-other");
    emit({ op: "plan", plan: null });

    // Sending the first planning message sends plan: true
    messageFails = false;
    calls.length = 0;
    expect(await sendAdmiralMessage("결제 열어 줘", "ko", { plan: true })).toBe(true);
    const msgCall = calls.find((c) => c.path === "/admiral/message");
    expect(msgCall?.body).toEqual({ text: "결제 열어 줘", language: "ko", plan: true });

    // 3. op:"plan" hydrates state.planning; live delta with planId stays isolated from normal chat visibility
    emit({ op: "plan", plan: basePlan });
    expect(readAdmiralSnapshot()).toMatchObject({ state: { planning: { id: "plan-1" } } });
    emit({ op: "live", event: { kind: "text-delta", turnId: "t-plan", planId: "plan-1", text: "함대를 편성했어요" } });
    expect(readAdmiralSnapshot().live.planId).toBe("plan-1");
    expect(hasVisibleAdmiralTranscript(readAdmiralSettled())).toBe(false);

    // 4. Closing the Admiral screen never closes the plan
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => { root.render(createElement(AdmiralConversationBody, { language: "ko" })); });
    act(() => { root.unmount(); });
    expect(readAdmiralSnapshot().state?.planning?.id).toBe("plan-1");
    expect(await enterAdmiralPlanning()).toBe(true);

    // 5. Option edit sends single plan-edit call and records 409 proposal_expired cleanly
    const editRes = await editAdmiralPlan("plan-1", 2, { op: "option", proposalId: "p1", optionId: "o1" });
    expect(editRes).toEqual({ ok: false, error: "proposal_expired" });
    expect(readAdmiralSnapshot().planError).toBe("proposal_expired");

    // 6. Launch rejects 409 plan_changed without clearing planning, then succeeds on matching rev
    const conflictRes = await launchAdmiralPlan("plan-1", 1);
    expect(conflictRes).toEqual({ ok: false, error: "plan_changed" });
    expect(readAdmiralSnapshot().state?.planning?.id).toBe("plan-1");

    launchConflict = false;
    const okRes = await launchAdmiralPlan("plan-1", 2);
    expect(okRes).toEqual({ ok: true, taskId: "task_plan-1" });
    expect(readAdmiralSnapshot().state?.planning).toBeUndefined();
    expect(readAdmiralSnapshot()).toMatchObject({ planWaitingSince: null, composing: "chat" });
  });

  it("handles approvals events, approval decisions/limits, recall results (including 0/0), and delegation_recalled copy", async () => {
    const approvalItem = {
      id: "apr-1",
      at: 2000,
      title: "결제 점검",
      description: "소금에게 맡기기",
      emoji: "⚓",
      items: [{ commodoreId: "comm-1", alias: "소금", request: "결제 로그 확인" }],
    };
    let approveFail: string | null = "approval_limit";
    let beforeReply = () => {};

    const { emit, server } = setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/approval") {
        beforeReply();
        if (approveFail) return Response.json({ error: approveFail }, { status: 409 });
        return Response.json(makeState({ approvals: [] }));
      }
      if (path === "/admiral/recall") {
        expect(body).toEqual({ taskId: "task-1" });
        return Response.json({
          cancelled: 0,
          stopped: 0,
          posted: ["결제TF"],
          objectives: [{ objectiveId: "obj-1", title: "결제 정비", status: "open", missionsDone: 0, missionsTotal: 2, updatedAt: 3000 }],
        });
      }
      return Response.json(makeState({ approvals: [approvalItem] }));
    });

    await vi.waitFor(() => expect(readAdmiralSnapshot().state).not.toBeNull());

    // 1. op:"approvals" updates pending approvals and attention star
    emit({
      op: "approvals",
      approvals: [approvalItem],
      star: { state: "attention", reason: "task_attention", activeTasks: 0, attentionCount: 1, updatedAt: 2000 },
    });
    expect(readAdmiralSnapshot().state?.approvals).toHaveLength(1);
    expect(readAdmiralSnapshot().state?.star.state).toBe("attention");

    // 2. Approval error preserves code (e.g. approval_limit); approval success clears card
    expect(await decideAdmiralApproval("apr-1", true)).toEqual({ ok: false, error: "approval_limit" });
    approveFail = null;
    expect(await decideAdmiralApproval("apr-1", true)).toEqual({ ok: true });
    expect(readAdmiralSnapshot().state?.approvals).toEqual([]);

    // A stopped turn can return its card before the original approval response arrives.
    const restored = { op: "approvals", approvals: [approvalItem], star: makeState().star } as const;
    emit(restored);
    beforeReply = () => {
      emit({ ...restored, approvals: [] });
      emit({ ...restored, approvals: [approvalItem] });
    };
    expect(await decideAdmiralApproval("apr-1", true)).toEqual({ ok: true });
    expect(readAdmiralSnapshot().state?.approvals).toEqual([approvalItem]);

    // 3. Recall succeeds even when cancelled === 0 and stopped === 0, preserving posted rooms and open objectives
    const recallRes = await recallAdmiralOperation("task-1");
    expect(recallRes.ok).toBe(true);
    expect(readAdmiralSnapshot().lastRecall?.result).toEqual({
      cancelled: 0,
      stopped: 0,
      posted: ["결제TF"],
      objectives: [{ objectiveId: "obj-1", title: "결제 정비", status: "open", missionsDone: 0, missionsTotal: 2, updatedAt: 3000 }],
    });
    clearAdmiralLastRecall();
    expect(readAdmiralSnapshot().lastRecall).toBeNull();

    // A reply that lands after going to another fleet stays with the fleet it was asked in.
    const elsewhere = createConsole(async () => Response.json({ error: "admiral_disabled" }, { status: 403 }), "other-fleet").server;
    // The recall above reads the state again.
    await new Promise((resolve) => setTimeout(resolve));
    let comeBack = () => {};
    beforeReply = () => { comeBack = bindFleetForTest(elsewhere); };
    expect(await decideAdmiralApproval("apr-1", true)).toEqual({ ok: true });
    expect(readAdmiralSnapshot()).toMatchObject({ state: null, error: null });
    comeBack();
    beforeReply = () => {};
    const back = bindFleetForTest(server);
    cleanups.push(back);
    expect(readAdmiralSnapshot().state?.approvals).toEqual([]);

    // 4. commodore.errorCode.delegation_recalled resolves in both KO and EN
    expect(formatAdmiralAttentionReason("delegation_recalled", "ko")).toBe("제독의 위임이 거둬들여졌어요");
    expect(formatAdmiralAttentionReason("delegation_recalled", "en")).toBe("The Admiral delegation was recalled");

    // 5. AdmiralApprovalDeck renders structured titles (Goal, Context, Person's words, Constraints) and omits blank optionals
    const structuredApproval: AdmiralApproval = {
      id: "apr-structured",
      at: 2500,
      title: "결제 점검",
      description: "결제 흐름 점검",
      emoji: "⚓",
      items: [
        {
          commodoreId: "c1",
          alias: "보리",
          request: "# Goal\n결제 오류 확인\n- 로그 점검\n- 재현 확인\n\n# Context\n승인 지연 발생\n\n# Person's words\n결제 오류만 먼저 봐줘",
          fields: {
            goal: "결제 오류 확인\n- 로그 점검\n- 재현 확인",
            context: "승인 지연 발생",
            personWords: "결제 오류만 먼저 봐줘",
          },
        },
        {
          commodoreId: "c2",
          alias: "토리",
          request: "기존 평문 요청\n두 번째 줄",
        },
      ],
    };
    emit({
      op: "state",
      state: makeState({
        approvals: [structuredApproval],
        star: { state: "attention", reason: "task_attention", activeTasks: 0, attentionCount: 1, updatedAt: 2500 },
      }),
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    act(() => {
      root.render(<AdmiralConversationBody language="ko" />);
    });
    const koTerms = [...host.querySelectorAll(".admiral-approval-field dt")].map((el) => el.textContent);
    expect(koTerms).toEqual(["목표", "배경", "사람 원문"]);
    expect(host.querySelector(".admiral-approval-request")?.textContent).toBe("기존 평문 요청\n두 번째 줄");
    act(() => {
      root.render(<AdmiralConversationBody language="en" />);
    });
    const enTerms = [...host.querySelectorAll(".admiral-approval-field dt")].map((el) => el.textContent);
    expect(enTerms).toEqual(["Goal", "Context", "Person's words"]);
  });

  it("renders held operation reason, upcoming waves, advance action, and Operation copy in AdmiralActivityPanel", async () => {
    const testStorage = bindTestStorage();
    cleanups.push(() => { testStorage.unbind(); });
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1480 });
    cleanups.push(() => {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    });

    const advanceCalls: string[] = [];
    const heldTask: AdmiralTask = {
      id: "task-held",
      title: "결제 개편 작전",
      description: "2진이 앞 진 완료를 기다려요",
      emoji: "⚓",
      delegationIds: [],
      sourceMessageSeqs: [],
      status: "attention",
      createdAt: 1000,
      updatedAt: 2000,
      hold: { reason: "delegation_cancelled", at: 2000 },
      upcoming: [{
        id: "s2",
        commodoreId: "comm-2",
        goal: "요금 안내 화면",
        items: ["표 정리"],
        why: "프론트 담당",
        wave: 2,
      }],
    };
    const { emit } = setupHarness(async (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      if (path === "/admiral/advance") {
        advanceCalls.push(String(body.taskId ?? ""));
        return Response.json(makeState({ tasks: [{ ...heldTask, status: "active", hold: undefined }] }));
      }
      return Response.json(makeState({
        tasks: [heldTask],
        commodores: [{
          commodoreId: "comm-2",
          alias: "물결",
          label: "물결",
          phase: "idle",
          openAsks: 0,
          activeDelegationCount: 0,
          needsAttention: false,
          theaters: [],
          objectives: [],
        }],
      }));
    });

    emit({
      op: "state",
      state: makeState({
        tasks: [heldTask],
        commodores: [{
          commodoreId: "comm-2",
          alias: "물결",
          label: "물결",
          phase: "idle",
          openAsks: 0,
          activeDelegationCount: 0,
          needsAttention: false,
          theaters: [],
          objectives: [],
        }],
      }),
    });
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

    const rowBtn = host.querySelector<HTMLButtonElement>('[data-admiral-task-item="task-held"] [data-testid="admiral-task-row"]')!;
    const held = rowBtn.closest("[data-admiral-task-item]")!;
    // The reason and the action stay visible while the row is folded.
    expect(rowBtn.getAttribute("aria-expanded")).toBe("false");
    expect(held.textContent).toContain("앞 진 위임이 취소됨");
    const advanceBtn = held.querySelector<HTMLButtonElement>('[data-testid="admiral-advance-btn-task-held"]')!;
    expect(advanceBtn).not.toBeNull();
    act(() => { rowBtn.click(); });
    expect(held.textContent).toContain("다음 진 대기");
    expect(held.textContent).toContain("물결");
    expect(held.textContent).toContain("요금 안내 화면");

    await act(async () => {
      advanceBtn.click();
      await Promise.resolve();
    });
    expect(advanceCalls).toEqual(["task-held"]);
    expect(readAdmiralSnapshot().state?.tasks[0]?.hold).toBeUndefined();

    // A question written only in the report is answered from the folded row, against this operation's own delegation.
    const stopped = (id: string, taskId: string): AdmiralDelegation => ({
      id, taskId, commodoreId: "comm-2", commodoreAlias: "물결", request: "시안", status: "failed", needsAttention: true,
      attentionReason: "시안 · stopped", createdAt: 1000, updatedAt: 3000,
    });
    const stoppedTask: AdmiralTask = {
      id: "task-stopped", title: "알림 화면", description: "시안", emoji: "🔔", delegationIds: ["del-stopped"],
      sourceMessageSeqs: [], status: "attention", createdAt: 1000, updatedAt: 3000,
    };
    act(() => {
      emit({ op: "state", state: makeState({
        tasks: [{ ...stoppedTask, id: "task-other", delegationIds: ["del-other"] }, stoppedTask],
        delegations: [stopped("del-other", "task-other"), stopped("del-stopped", "task-stopped")],
      }) });
      emit({ op: "transcript", entry: {
        kind: "text", seq: 21, at: 3000, text: "두 시안을 골라 주세요.", reportDelegationIds: ["del-other", "del-stopped"],
      } });
    });
    const draft = readAdmiralDraft();
    draft.set({ text: "쓰던 글", references: [] });
    cleanups.push(() => {
      draft.setReport(null);
      draft.set({ text: "", references: [] });
    });
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="admiral-task-reply-task-stopped"]')!.click(); });
    expect(draft.read()).toMatchObject({ text: "쓰던 글", report: { seq: 21, delegationId: "del-stopped", title: "알림 화면" } });

    // When Admiral cannot write, the server lists `name · status` before each reason. Rows show the reason, never that header.
    act(() => {
      setAdmiralRailOpen(true, false);
      emit({ op: "state", state: makeState({
        tasks: [stoppedTask, { ...stoppedTask, id: "task-done", delegationIds: ["del-done"], status: "completed", completedAt: Date.now(), updatedAt: Date.now() }],
        delegations: [
          { ...stopped("del-stopped", "task-stopped"), attentionReason: "agent_signed_out" },
          { ...stopped("del-done", "task-done"), status: "completed", needsAttention: false, attentionReason: undefined, summary: "표 정리를 마쳤어요.", completedAt: Date.now() },
        ],
      }) });
      emit({ op: "transcript", entry: {
        kind: "text", seq: 22, at: 3000, text: "물결 · 실패\n\n로그인되지 않았어요", reportDelegationIds: ["del-stopped"],
      } });
      emit({ op: "transcript", entry: {
        kind: "text", seq: 23, at: 3000, text: "물결 · 완료\n\n표 정리를 마쳤어요.\n\n시안 · done", reportDelegationIds: ["del-done"],
      } });
    });
    const need = host.querySelector('[data-admiral-task-item="task-stopped"] .admiral-task-need > p');
    expect(need?.textContent).toBe(formatAdmiralAttentionReason("agent_signed_out", "ko"));
    for (const id of ["task-stopped", "task-done"]) {
      act(() => { host.querySelector<HTMLButtonElement>(`[data-admiral-task-item="${id}"] [data-testid="admiral-task-row"]`)!.click(); });
    }
    expect(host.querySelector('[data-admiral-task-item="task-done"] .admiral-task-summary')?.textContent).toBe("표 정리를 마쳤어요.");
  });

  it("hands planning over via nav.openPlanning, never as a second screen inside the conversation, and offers to resume it", async () => {
    const openPlanningSpy = vi.fn();
    const activePlan = {
      id: "plan-world-1",
      rev: 1,
      name: "항로 정비",
      aim: "지휘실에서 이어 가기",
      ships: [{
        id: "s1",
        commodoreId: "comm-1",
        goal: "정비",
        items: ["확인"],
        why: "담당",
        wave: 1,
      }],
      aside: [],
      moves: [],
      talk: [],
      consults: [],
      createdAt: 1000,
      updatedAt: 1000,
    };

    const paths: string[] = [];
    const { emit } = setupHarness(async (path) => {
      paths.push(path);
      if (path === "/admiral/transcript") {
        return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      }
      return Response.json(makeState({ planning: activePlan }));
    });
    emit({ op: "state", state: makeState({ planning: activePlan }) });

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    act(() => {
      root.render(
        createElement(
          AdmiralNavigationContext.Provider,
          { value: { openPlanning: openPlanningSpy } },
          createElement(AdmiralConversationBody, { language: "ko" }),
        ),
      );
    });

    // The resume line above the composer delegates to openPlanning
    const resumeBtn = host.querySelector<HTMLButtonElement>('[data-testid="admiral-plan-resume-btn"]');
    expect(resumeBtn).not.toBeNull();
    expect(resumeBtn?.textContent).toContain("이어서 입안하기");
    await act(async () => { resumeBtn!.click(); });
    expect(openPlanningSpy).toHaveBeenCalledTimes(1);

    // Selecting "작전 입안" mode in composer also delegates to openPlanning
    const planModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="admiral-mode-plan"]');
    expect(planModeBtn).not.toBeNull();
    await act(async () => { planModeBtn!.click(); });
    expect(openPlanningSpy).toHaveBeenCalledTimes(2);

    // Arrow keys only move focus: passing over full command must never grant it.
    const askModeBtn = host.querySelector<HTMLButtonElement>('[data-testid="admiral-mode-ask"]')!;
    askModeBtn.focus();
    for (const mode of ["full", "plan"]) {
      act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
      expect(document.activeElement?.getAttribute("data-testid")).toBe(`admiral-mode-${mode}`);
    }
    expect(paths.some((path) => path.endsWith("/command"))).toBe(false);
    expect(openPlanningSpy).toHaveBeenCalledTimes(2);
  });

  it("launches only after the person holds through, sends words to the Commodore they opened, and folds without closing the plan", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    cleanups.push(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    cleanups.push(() => context.mockRestore());
    const planning = {
      id: "plan-deck", rev: 4, name: "항로 정비", aim: "막힌 곳을 연다",
      ships: [{ id: "s1", commodoreId: "comm-1", goal: "정비", items: ["확인"], why: "담당", wave: 1 }],
      aside: [], moves: [], consults: [], createdAt: 1000, updatedAt: 1000,
      talk: [{ id: "l1", at: 1000, by: "admiral" as const, text: "떠날 수 있어요." }],
    };
    const sent: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
    const { emit } = setupHarness(async (path, init) => {
      if (path === "/admiral/transcript") return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      if (init?.method === "POST" && path !== "/admiral/state") sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : {} });
      return Response.json(makeState(path === "/admiral/plan-launch" ? {} : { planning }));
    });
    emit({ op: "state", state: makeState({ planning }) });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => { act(() => { root.unmount(); }); host.remove(); });
    const talked: string[] = [];
    act(() => {
      root.render(createElement(AdmiralDeck, {
        language: "ko", tone: "dark", open: true, area: { width: 1200, height: 800 }, anchor: { x: 900, y: 500 },
        onTalk: (event) => talked.push(event.type), onGone: () => undefined,
      }));
    });
    const find = <T extends HTMLElement>(id: string): T => host.querySelector<T>(`[data-testid="${id}"]`)!;
    const pointer = (target: HTMLElement, type: string) => act(() => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 })); });
    const launches = () => sent.filter(({ path }) => path === "/admiral/plan-launch");
    const sail = find<HTMLButtonElement>("admiral-deck-sail");

    // A click, a slip, and a hold let go early must not launch. Launching cannot be taken back.
    act(() => { sail.click(); });
    pointer(sail, "pointerdown");
    act(() => { vi.advanceTimersByTime(700); });
    pointer(sail, "pointerup");
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(launches()).toEqual([]);

    // Words typed with a Commodore opened go to that Commodore.
    act(() => { find("admiral-deck-crew-comm-1").click(); });
    act(() => { readAdmiralDraft().set({ text: "먼저 무엇을 볼까요?", references: [] }); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="admiral-send-button"]')!.click(); });
    expect(sent.find(({ path }) => path === "/admiral/plan-say")?.body).toMatchObject({ planId: "plan-deck", commodoreId: "comm-1", text: "먼저 무엇을 볼까요?" });

    // Folding only puts the deck away. Nothing is sent to the server.
    const before = sent.length;
    act(() => { find("admiral-deck-fold").click(); });
    expect(talked).toEqual(["close"]);
    expect(sent.length).toBe(before);

    pointer(sail, "pointerdown");
    await act(async () => { vi.advanceTimersByTime(1_300); });
    expect(launches().map(({ body }) => body)).toEqual([{ planId: "plan-deck", rev: 4 }]);
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(talked).toEqual(["close", "launched"]);
  });

  it("sends as a plan while full command is still being turned off, never as work that needs no approval", async () => {
    const messages: unknown[] = [];
    const { emit } = setupHarness(async (path, init) => {
      if (path === "/admiral/transcript") return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      if (path === "/admiral/command") return new Promise<Response>(() => {});
      if (path === "/admiral/message") {
        messages.push(JSON.parse(String(init!.body)));
        return Response.json({ ok: true });
      }
      return Response.json(makeState({ command: "full" }));
    });
    emit({ op: "state", state: makeState({ command: "full" }) });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    await act(async () => { root.render(createElement(AdmiralConversationBody, { language: "ko" })); });
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="admiral-mode-plan"]')!.click(); });
    act(() => { readAdmiralDraft().set({ text: "결제 열어 줘", references: [] }); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="admiral-send-button"]')!.click(); });
    expect(messages).toEqual([expect.objectContaining({ text: "결제 열어 줘", plan: true })]);
  });

  it("keeps what is typed and attached while a message is sending, and never takes the cursor back", async () => {
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    cleanups.push(() => vi.unstubAllGlobals());
    const messages: Array<Record<string, unknown>> = [];
    let answer!: (ok: boolean) => void;
    const { emit } = setupHarness(async (path, init) => {
      if (path === "/admiral/transcript") return Response.json({ entries: [], hasMore: false, clearedThrough: 0 });
      if (path !== "/admiral/message") return Response.json(makeState());
      messages.push(JSON.parse(String(init!.body)));
      const ok = await new Promise<boolean>((resolve) => { answer = resolve; });
      if (!ok && messages.length === 1) throw new Error("lost_response");
      return ok ? Response.json({ ok: true }) : Response.json({ error: "admiral_stopping" }, { status: 409 });
    });
    emit({ op: "state", state: makeState() });
    const host = document.createElement("div");
    const elsewhere = document.createElement("input");
    document.body.append(host, elsewhere);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
      elsewhere.remove();
      readAdmiralDraft().set({ text: "", references: [] });
      readAdmiralDraft().attachments.discardAll();
    });
    await act(async () => { root.render(createElement(AdmiralConversationBody, { language: "ko" })); });
    const M = CONVERSATION_REFERENCE_MARK;
    const bori = { id: "c-1", title: "보리", kind: "commodore" as const };
    const mir = { id: "c-2", title: "미르", kind: "commodore" as const };
    const draft = readAdmiralDraft();
    const input = () => host.querySelector<HTMLElement>('[data-testid="admiral-composer-input"]')!;
    const enter = () => act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    const settle = (ok: boolean) => act(async () => { answer(ok); await new Promise((resolve) => setTimeout(resolve, 20)); });

    // The next text and image wait for the next message; Enter again sends nothing
    const report = { seq: 12, delegationId: "report-a", title: "Review" };
    act(() => { draft.setReport(report); });
    draft.attachments.restore([{ id: "first", name: "a.png", previewUrl: "blob:a" }]);
    act(() => { draft.set({ text: `${M} 먼저`, references: [bori] }); });
    await enter();
    expect(document.activeElement).toBe(input());
    expect(draft.read()).toMatchObject({ text: "", sending: true });
    act(() => {
      draft.set({ text: `${M}${M} 다음`, references: [mir, bori] });
      draft.attachments.restore([{ id: "second", name: "b.png", previewUrl: "blob:b" }]);
    });
    await enter();
    expect(messages).toEqual([expect.objectContaining({ attachmentIds: ["first"], reportRef: { seq: 12, delegationId: "report-a" } })]);
    expect(draft.read().report).toBeNull();

    // Clicking a card, another field or the World while waiting keeps the cursor out of the composer
    elsewhere.focus();
    await settle(false);
    expect(document.activeElement).toBe(elsewhere);
    expect(draft.read()).toMatchObject({ text: `${M}${M} 다음`, references: [mir, bori], sending: true });
    expect(draft.attachments.ids()).toEqual(["first", "second"]);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(messages).toHaveLength(1);
    expect(draft.read()).toMatchObject({ text: `${M}${M} 다음`, references: [mir, bori], sending: false });
    expect(draft.attachments.ids()).toEqual(["second"]);

    // Success removes only what was sent
    await enter();
    expect(messages[1]).not.toHaveProperty("reportRef");
    act(() => {
      draft.set({ text: "또 다음", references: [] });
      draft.attachments.restore([{ id: "third", name: "c.png", previewUrl: "blob:c" }]);
    });
    act(() => { input().blur(); });
    await settle(true);
    expect(document.activeElement).toBe(document.body);
    expect(draft.read().text).toBe("또 다음");
    expect(draft.attachments.ids()).toEqual(["third"]);

    // A failure during Hangul composition leaves the composer alone until the syllable is finished
    act(() => {
      draft.setReport(report);
      draft.set({ text: `${M} 또 다음`, references: [bori] });
    });
    await enter();
    act(() => {
      input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input().textContent = "하";
      input().dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    await settle(false);
    expect(input().textContent).toBe("하");
    await act(async () => {
      input().textContent = "한";
      input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(draft.read().text).toBe("한");
    expect(host.textContent).toContain("또 다음");

    // Sending the newer draft cannot consume the refused message or its linked context.
    await enter();
    await settle(true);
    expect(messages.at(-1)).toMatchObject({ text: "한" });
    expect(messages.at(-1)).not.toHaveProperty("reportRef");
    act(() => { draft.set({ text: "작성 중", references: [] }); });
    const restore = [...host.querySelectorAll("button")].find(button => button.textContent === "불러오기");
    await act(async () => { restore!.click(); });
    expect(draft.read()).toMatchObject({ text: `${M} 또 다음`, references: [bori], report });
    act(() => { draft.set({ text: `${M} 고친 글`, references: [bori] }); });
    await enter();
    await settle(true);
    expect(messages.at(-1)).toMatchObject({
      text: `${M} 고친 글`, references: [{ id: bori.id, kind: "commodore" }],
      reportRef: { seq: report.seq, delegationId: report.delegationId },
    });
    expect(messages.at(-1)!.receiptKey).not.toBe(messages[2]!.receiptKey);
    expect(draft.read()).toMatchObject({ text: "작성 중", references: [], report: null });
    expect(host.textContent).not.toContain("또 다음");
  });

  it("links questions to one lasting answer and leaves older records as they were", () => {
    const at = 0;
    const text = (seq: number, body: object): AdmiralTranscriptEntry => ({ seq, at, kind: "text", text: `t${seq}`, ...body });
    const said = (seq: number): AdmiralTranscriptEntry => ({ seq, at, kind: "message", text: `m${seq}` });
    const asked = (seq: number, questionId: string, messageSeq: number, extra: object = {}): AdmiralTranscriptEntry =>
      ({ seq, at, kind: "question", questionId, commodoreId: questionId, commodoreAlias: questionId, question: "?", messageSeq, ...extra });
    const old = [said(1), text(2, { turnId: "t" }), text(3, { turnId: "u" })];
    const both = [{ seq: 4, text: "m4" }, { seq: 8, text: "m8" }];
    const waiting = [...old, said(4), asked(5, "mail", 4), asked(6, "page", 4), text(7, { messageSeq: 4 }), said(8), asked(9, "mail", 8, { joined: true }), text(10, { messageSeq: 8 })];
    expect(readAnswerFlow(waiting).lines.get(7)?.map((line) => line.state)).toEqual(["waiting", "waiting"]);
    expect(staleAnswerSeqs(waiting).size).toBe(0);

    // 한 명이 답하지 못한 것만으로는 첫 답을 대신하지 않는다.
    const failed = [...waiting, text(11, { answer: { questionIds: ["page"], failedIds: ["page"], asked: both } })];
    expect(staleAnswerSeqs(failed).size).toBe(0);
    expect(readAnswerFlow(failed).unanswered.has(11)).toBe(true);

    // 받은 답은 두 말의 첫 답을 모두 대신하고, 사이에 나눈 말이 없으면 앞 답의 자리를 이어받는다.
    const answered = [...failed, text(12, { answer: { questionIds: ["mail"], asked: both, replaces: 11 } })];
    const flow = readAnswerFlow(answered);
    expect([...staleAnswerSeqs(answered)].sort((a, b) => a - b)).toEqual([7, 10, 11]);
    expect(flow.hidden.has(11)).toBe(true);
    expect(flow.lines.get(12)?.map((line) => [line.questionId, line.state])).toEqual([["page", "failed"]]);

    // 전하지 못했다는 알림은 이미 받은 답을 가리거나 첫 답의 자리를 가로채지 않는다.
    const lost = [...answered, asked(13, "page2", 4, { retryOf: "page" }), text(14, { answer: { questionIds: ["page2"], failedIds: ["page2"], asked: both } })];
    const kept = readAnswerFlow(lost);
    expect(kept.hidden.has(12) || kept.replacedBy.has(12)).toBe(false);
    expect(kept.replacedBy.get(7)?.seq).toBe(12);
    expect(kept.lines.get(7)?.map((line) => [line.state, line.answerSeq])).toEqual([["answered", 12], ["failed", undefined]]);
    expect(kept.lines.has(12)).toBe(false);
    expect(kept.lines.get(14)?.map((line) => line.state)).toEqual(["failed"]);

    // 다시 물은 뒤 말을 나눴으면 새 답은 끝에 서고 앞 답은 줄로 남는다.
    const later = [...answered, asked(13, "page2", 4, { retryOf: "page" }), said(14), text(15, { answer: { questionIds: ["page2"], asked: both, replaces: 12 } })];
    const end = readAnswerFlow(later);
    expect(end.replacedBy.get(7)?.seq).toBe(15);
    expect(end.replacedBy.get(12)?.seq).toBe(15);
    expect(end.hidden.has(12)).toBe(false);
    expect(end.lines.get(7)?.map((line) => line.state)).toEqual(["answered", "answered"]);
    expect(end.lines.has(15)).toBe(false);
    for (const seq of [2, 3]) expect(end.replacedBy.has(seq) || end.lines.has(seq)).toBe(false);
  });
});
