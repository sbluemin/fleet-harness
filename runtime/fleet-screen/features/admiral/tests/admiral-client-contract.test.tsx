// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  EMPTY_ADMIRAL_RUN_TOTALS,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralStateView,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import {
  answerAdmiralAsk,
  closeAdmiralRailDrawer,
  installAdmiralState,
  isAdmiralRailVisible,
  openAdmiralDelegationDetail,
  readAdmiralSnapshot,
  sendAdmiralMessage,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  toggleAdmiralRail,
} from "../client/admiral-state.js";
import { AdmiralActivityPanel } from "../client/admiral-activity-panel.js";
import { collectAdmiralAskItems } from "../client/admiral-decision-dock.js";
import { delegationObjectives } from "../client/openui-ports.js";
import { getGlobalSettingsStoreState, hydrateGlobalSettings } from "../../settings/client/global-settings-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeState(overrides: Partial<AdmiralStateView> = {}): AdmiralStateView {
  return {
    enabled: true,
    language: "ko",
    coordinates: null,
    defaults: ADMIRAL_DEFAULT_COORDINATES,
    star: { state: "idle", activeDelegations: 0, attentionCount: 0, updatedAt: 1000 },
    run: { phase: "idle", totals: EMPTY_ADMIRAL_RUN_TOTALS },
    routines: [],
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

    // 3. OpenUI button reply (`includeSteerQuote: false`) never gets polluted by an active steerQuote
    setAdmiralSteerQuote({ label: "보리 · 작업 조정", delegationId: "del-1" });
    expect(await sendAdmiralMessage("옵션 A로 진행", "ko", { includeSteerQuote: false })).toBe(true);
    expect(sentBodies[2]).toEqual({ text: "옵션 A로 진행", language: "ko" });
    expect(readAdmiralSnapshot().steerQuote?.delegationId).toBe("del-1");

    // 4. Rejection restores steerQuote so user does not lose context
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
});
