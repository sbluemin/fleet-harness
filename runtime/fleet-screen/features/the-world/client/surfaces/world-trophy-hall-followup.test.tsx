// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import {
  renderFollowupBatchResultsInWorld,
  renderFollowupDiscardButtonInWorld,
} from "../../../../core/client/src/integration/world-bridge.js";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots } from "../../../../core/client/src/runtime/fake-slots.js";
import {
  applyObjectiveResponse,
  findAnyObjective,
  installObjectiveState,
} from "../../../objectives/client/objectives-state.js";
import type { TheWorldClientDeps } from "../deps.js";
import type { WorldActorSpec, WorldQuestBoardData } from "../../shared/world-types.js";
import { WorldTrophyHall } from "./world-trophy-hall.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

function setupMount() {
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  const render = (node: React.ReactNode) => {
    act(() => {
      root!.render(
        <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>
          {node}
        </PopupLayerProvider>,
      );
    });
  };

  return { render, mountNode };
}

const COMMODORE_ACTOR: WorldActorSpec = {
  id: "commodore:cmd-1",
  role: "commodore",
  commodoreId: "cmd-1",
  name: "토리",
  subtitle: "사령관",
  zoneId: "zone-1",
  homeX: 0,
  homeZ: 0,
  state: "idle",
  activity: null,
  needsAttention: false,
  tone: "moss",
  baseId: 16,
} as WorldActorSpec;

function makeObjectiveWithBatches(): Objective {
  const now = Date.now();
  return {
    id: "obj-source-1",
    commodoreId: "cmd-1",
    theaterId: "th-1",
    title: "원본 완료 목표",
    brief: "",
    createdAt: now - 60_000,
    boardUpdatedAt: now - 10_000,
    done: { at: now - 10_000, by: "human" },
    archived: false,
    removed: false,
    awaitingReview: false,
    awaitingHandoff: false,
    planning: false,
    criteria: [],
    criteriaProposals: [],
    missions: [],
    members: [],
    commander: { started: true, state: "idle" },
    results: [],
    personHolds: [],
    consultations: [],
    followups: [
      {
        id: "cand-open-1",
        rev: 2,
        state: "open",
        title: "중복 제목 후속 작업",
        summary: "열린 후보 요약",
        userImpact: "사용자 영향",
        fromMission: "m-1",
        brief: "후속 브리핑",
        evidence: [],
        at: now - 20_000,
        updatedAt: now - 20_000,
        batchId: null,
        discarded: null,
      },
    ],
    followupBatches: [
      {
        id: "batch-1",
        at: now - 5_000,
        items: [
          {
            candidateId: "cand-created",
            rev: 1,
            snapshot: {
              title: "중복 제목 후속 작업",
              summary: "생성 완료",
              userImpact: "",
              fromMission: "m-1",
              brief: "",
              evidence: [],
            },
            state: "created",
            objectiveId: "obj-real-created-id",
            error: null,
            attempts: 1,
            settledAt: now - 3_000,
          },
          {
            candidateId: "cand-failed",
            rev: 1,
            snapshot: {
              title: "실패한 후속 안건",
              summary: "실패 요약",
              userImpact: "",
              fromMission: "m-1",
              brief: "",
              evidence: [],
            },
            state: "failed",
            objectiveId: null,
            error: "launch_failed",
            attempts: 1,
            settledAt: now - 2_000,
          },
          {
            candidateId: "cand-confirming",
            rev: 1,
            snapshot: {
              title: "확인 중인 후속 안건",
              summary: "확인 요약",
              userImpact: "",
              fromMission: "m-1",
              brief: "",
              evidence: [],
            },
            state: "confirming",
            objectiveId: null,
            error: "request_timeout",
            attempts: 1,
            settledAt: now - 1_000,
          },
        ],
      },
    ],
  } as unknown as Objective;
}

function makeQuestBoardData(): WorldQuestBoardData {
  const now = Date.now();
  return {
    asks: [],
    pendingApprovalsCount: 0,
    pendingApprovals: [],
    reviewMissions: [],
    activeMissions: [],
    dormantMissions: [
      {
        id: "dormant-same-name",
        objectiveId: "obj-wrong-same-name-dormant",
        title: "중복 제목 후속 작업",
        commodoreId: "cmd-1",
        commodoreActorId: "commodore:cmd-1",
        commodoreName: "토리",
        commodoreTone: "moss",
        status: "dormant",
        progressDone: 0,
        progressTotal: 0,
        personWaiting: false,
        activityAt: now - 100_000,
        doneAt: null,
      },
    ],
    completedMissions: [],
    totalUrgentCount: 0,
    trophyHall: {
      loading: false,
      objectives: [
        {
          objectiveId: "obj-source-1",
          title: "원본 완료 목표",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "토리",
          commodoreTone: "moss",
          theaterId: "th-1",
          theaterLabel: "starlight-atlas",
          doneAt: now - 10_000,
          activityAt: now - 10_000,
          archived: false,
          done: true,
          awaitingReview: false,
          progressDone: 1,
          progressTotal: 1,
          prs: [],
          evidences: [],
          artifacts: [],
          openFollowups: [],
        },
      ],
      prs: [],
      evidences: [],
      artifacts: [
        {
          id: "art-1",
          objectiveId: "obj-source-1",
          objectiveTitle: "원본 완료 목표",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "토리",
          commodoreTone: "moss",
          theaterId: "th-1",
          theaterLabel: "starlight-atlas",
          url: "https://example.com/artifact",
          label: "외부 산출물",
          note: null,
          addedAt: now - 9_000,
        },
      ],
      openFollowups: [
        {
          id: "cand-open-1",
          rev: 2,
          objectiveId: "obj-source-1",
          objectiveTitle: "원본 완료 목표",
          objectiveDone: true,
          objectiveAwaitingReview: false,
          canAdopt: true,
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "토리",
          commodoreTone: "moss",
          theaterId: "th-1",
          theaterLabel: "starlight-atlas",
          title: "중복 제목 후속 작업",
          summary: "열린 후보 요약",
          userImpact: "사용자 영향",
          brief: "후속 브리핑",
          evidenceCount: 0,
          evidence: [],
          at: now - 20_000,
          updatedAt: now - 20_000,
        },
      ],
      followupBatchGroups: [
        {
          objectiveId: "obj-source-1",
          objectiveTitle: "원본 완료 목표",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "토리",
          commodoreTone: "moss",
          theaterId: "th-1",
          theaterLabel: "starlight-atlas",
          latestAt: now - 5_000,
          itemCount: 3,
          items: [
            { candidateId: "cand-created", title: "중복 제목 후속 작업", summary: "생성 완료", userImpact: "", state: "created", objectiveId: "obj-real-created-id", error: null },
            { candidateId: "cand-failed", title: "실패한 후속 안건", summary: "실패 요약", userImpact: "", state: "failed", objectiveId: null, error: "launch_failed" },
            { candidateId: "cand-confirming", title: "확인 중인 후속 안건", summary: "확인 요약", userImpact: "", state: "confirming", objectiveId: null, error: "request_timeout" },
          ],
          historyBatchCount: 0,
        },
      ],
      byCommodoreId: {},
      totalCompletedCount: 1,
      totalPrCount: 0,
      totalMergedPrCount: 0,
      totalEvidenceCount: 0,
      totalOpenFollowupCount: 1,
    },
  };
}

describe("WorldTrophyHall shared follow-up lifecycle (B1/F1)", () => {
  it("requires shared 2-step discard confirmation and keeps all/evidences/followups tab counts consistent", async () => {
    const { render, mountNode: container } = setupMount();
    const discardObjectiveFollowup = vi.fn().mockResolvedValue({ ok: true });
    const deps = {
      commodore: { language: () => "ko" },
      adoptObjectiveFollowup: vi.fn().mockResolvedValue({ ok: true }),
      discardObjectiveFollowup,
      retryObjectiveFollowup: vi.fn().mockResolvedValue({ ok: true }),
      renderFollowupDiscardButton: renderFollowupDiscardButtonInWorld,
      renderFollowupBatchResults: renderFollowupBatchResultsInWorld,
      openObjectiveInConsole: vi.fn(),
    } as unknown as TheWorldClientDeps;

    render(
      <WorldTrophyHall
        data={makeQuestBoardData()}
        actors={[COMMODORE_ACTOR]}
        deps={deps}
        initialSection="followups"
        onVisitCommodore={vi.fn()}
        onOpenDialogue={vi.fn()}
        onInspectObjective={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Tab counts: 1 objective + 0 PR + 1 artifact + 1 open followup + 3 batch items = 6 total; evidences = 1; followups = 4.
    const tabCount = (sec: string) =>
      container.querySelector(`[data-trophy-section-tab="${sec}"] .the-world-th-chip-count`)?.textContent;
    expect(tabCount("all")).toBe("6");
    expect(tabCount("prs")).toBe("0");
    expect(tabCount("evidences")).toBe("1");
    expect(tabCount("followups")).toBe("4");

    const discardBtn = container.querySelector<HTMLButtonElement>(".objectives-followup-discard");
    expect(discardBtn).not.toBeNull();
    expect(discardBtn?.textContent).toBe("폐기");

    // First click arms only — never discards immediately.
    act(() => {
      discardBtn!.click();
    });
    expect(discardObjectiveFollowup).not.toHaveBeenCalled();
    expect(discardBtn?.textContent).toBe("한 번 더 눌러 폐기");
    expect(discardBtn?.classList.contains("is-armed")).toBe(true);

    // Second click confirms discard.
    await act(async () => {
      discardBtn!.click();
    });
    expect(discardObjectiveFollowup).toHaveBeenCalledTimes(1);
    expect(discardObjectiveFollowup).toHaveBeenCalledWith("obj-source-1", "cand-open-1", "ko");
  });

  it("shares source-objective followupBatches for retry/confirm and navigates to authoritative created objectiveId", async () => {
    const disposeObjectives = installObjectiveState({
      api: {
        fetch: vi.fn(() => Promise.resolve(new Response(JSON.stringify({ objectives: [], launch: { available: false } }), { status: 200 }))),
      },
      consoleEvents: { subscribe: () => () => undefined },
      consoleState: {
        getObjectiveRecords: () => [],
        getActiveObjectiveId: () => null,
        subscribe: () => () => undefined,
      },
      objectiveRecords: { focus: () => undefined },
      rail: { open: () => undefined },
    } as never);
    cleanups.push(disposeObjectives);

    applyObjectiveResponse(makeObjectiveWithBatches(), null);

    const { render, mountNode: container } = setupMount();
    const retryObjectiveFollowup = vi.fn().mockResolvedValue({ ok: true });
    const onInspectObjective = vi.fn();
    const deps = {
      commodore: { language: () => "ko" },
      adoptObjectiveFollowup: vi.fn().mockResolvedValue({ ok: true }),
      discardObjectiveFollowup: vi.fn().mockResolvedValue({ ok: true }),
      retryObjectiveFollowup,
      renderFollowupDiscardButton: renderFollowupDiscardButtonInWorld,
      renderFollowupBatchResults: renderFollowupBatchResultsInWorld,
      openObjectiveInConsole: vi.fn(),
    } as unknown as TheWorldClientDeps;

    const onOpenObjectiveDetail = vi.fn();

    render(
      <WorldTrophyHall
        data={makeQuestBoardData()}
        actors={[COMMODORE_ACTOR]}
        deps={deps}
        initialSection="followups"
        onVisitCommodore={vi.fn()}
        onOpenDialogue={vi.fn()}
        onInspectObjective={onInspectObjective}
        onOpenObjectiveDetail={onOpenObjectiveDetail}
        onClose={vi.fn()}
      />,
    );

    const batchGroup = container.querySelector('[data-trophy-followup-batch-group="obj-source-1"]');
    expect(batchGroup).not.toBeNull();
    const buttons = [...batchGroup!.querySelectorAll<HTMLButtonElement>(".objectives-followup-rstat button")];
    const openTargetBtn = buttons.find((b) => b.textContent?.includes("목표로 이동"));
    const retryBtn = buttons.find((b) => b.textContent?.includes("다시 시도"));
    const recheckBtn = buttons.find((b) => b.textContent?.includes("다시 확인"));
    expect(openTargetBtn).toBeDefined();
    expect(retryBtn).toBeDefined();
    expect(recheckBtn).toBeDefined();
    expect(openTargetBtn!.getAttribute("data-world-detail-opener")).toBe("th:fub-target:obj-real-created-id");

    // Clicking "목표로 이동 ↗" navigates to the authoritative batch objectiveId with a matching return-focus openerKey.
    act(() => {
      openTargetBtn!.click();
    });
    expect(onOpenObjectiveDetail).toHaveBeenCalledWith(expect.objectContaining({
      objectiveId: "obj-real-created-id",
      commodoreId: "cmd-1",
      section: "brief",
      intent: "detail",
      openerKey: "th:fub-target:obj-real-created-id",
      returnToWorld: true,
    }));

    await act(async () => {
      retryBtn!.click();
    });
    expect(retryObjectiveFollowup).toHaveBeenCalledWith("obj-source-1", "batch-1", "cand-failed", "ko");

    await act(async () => {
      recheckBtn!.click();
    });
    expect(retryObjectiveFollowup).toHaveBeenCalledWith("obj-source-1", "batch-1", "cand-confirming", "ko");
  });

  it("never regresses an SSE-settled followup batch item back to creating when a stale HTTP response resolves later", () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const disposeObjectives = installObjectiveState({
      api: {
        fetch: vi.fn(() => Promise.resolve(new Response(JSON.stringify({ objectives: [], launch: { available: false } }), { status: 200 }))),
      },
      consoleEvents: {
        subscribe: (channel: string, handler: (payload: unknown) => void) => {
          handlers.set(channel, handler);
          return () => handlers.delete(channel);
        },
      },
      consoleState: {
        getObjectiveRecords: () => [],
        getActiveObjectiveId: () => null,
        subscribe: () => () => undefined,
      },
      objectiveRecords: { focus: () => undefined },
      rail: { open: () => undefined },
    } as never);
    cleanups.push(disposeObjectives);

    const base = makeObjectiveWithBatches();
    applyObjectiveResponse(base, null);

    // 1. Adopt race (same millisecond): SSE settles creating(attempts=0) -> created(attempts=1) before HTTP response applies.
    const sameMs = 2_000_000;
    const adoptBatchItemBase = {
      candidateId: "cand-adopt-race",
      rev: 1,
      snapshot: {
        title: "채택 경합 항목",
        summary: "채택 경합 요약",
        userImpact: "즉시 생성됨 표시",
        fromMission: "m1",
        brief: "브리프",
        evidence: [],
      },
    };
    const sseSettledAdopt: Objective = {
      ...base,
      boardUpdatedAt: sameMs,
      followupBatches: [
        {
          id: "batch-adopt-race",
          at: sameMs,
          items: [{ ...adoptBatchItemBase, state: "created", objectiveId: "obj-adopt-child", error: null, attempts: 1, settledAt: sameMs }],
        },
        ...base.followupBatches,
      ],
    };
    const staleHttpAdopt: Objective = {
      ...base,
      boardUpdatedAt: sameMs,
      followupBatches: [
        {
          id: "batch-adopt-race",
          at: sameMs,
          items: [{ ...adoptBatchItemBase, state: "creating", objectiveId: null, error: null, attempts: 0, settledAt: null }],
        },
        ...base.followupBatches,
      ],
    };

    act(() => {
      handlers.get("objectives:objective")?.({
        op: "upsert",
        commodoreId: base.commodoreId,
        objectiveId: base.id,
        objective: sseSettledAdopt,
      });
    });
    applyObjectiveResponse(staleHttpAdopt, null);

    const afterAdopt = findAnyObjective(base.id, null);
    const adoptItem = afterAdopt?.followupBatches.find((b) => b.id === "batch-adopt-race")?.items[0];
    expect(adoptItem?.state).toBe("created");
    expect(adoptItem?.objectiveId).toBe("obj-adopt-child");

    // 2. Legitimate retry (failed attempts=1 -> creating attempts=1) DOES apply when HTTP arrives before SSE settlement.
    const failedItem = base.followupBatches[0]!.items.find((i) => i.candidateId === "cand-failed")!;
    const retryInFlight: Objective = {
      ...sseSettledAdopt,
      boardUpdatedAt: sameMs + 10,
      followupBatches: sseSettledAdopt.followupBatches.map((batch) =>
        batch.id !== "batch-1"
          ? batch
          : {
              ...batch,
              items: batch.items.map((item) =>
                item.candidateId === "cand-failed"
                  ? { ...failedItem, state: "creating", error: null, attempts: 1, settledAt: null }
                  : item,
              ),
            },
      ),
    };
    applyObjectiveResponse(retryInFlight, null);
    expect(
      findAnyObjective(base.id, null)?.followupBatches.find((b) => b.id === "batch-1")?.items.find((i) => i.candidateId === "cand-failed")?.state,
    ).toBe("creating");

    // 3. Retry race: SSE settles to created(attempts=2) before stale HTTP retry response(creating, attempts=1) applies.
    const sseSettledRetry: Objective = {
      ...retryInFlight,
      boardUpdatedAt: sameMs + 10,
      followupBatches: retryInFlight.followupBatches.map((batch) =>
        batch.id !== "batch-1"
          ? batch
          : {
              ...batch,
              items: batch.items.map((item) =>
                item.candidateId === "cand-failed"
                  ? { ...failedItem, state: "created", objectiveId: "obj-retry-child", error: null, attempts: 2, settledAt: sameMs + 10 }
                  : item,
              ),
            },
      ),
    };
    act(() => {
      handlers.get("objectives:objective")?.({
        op: "upsert",
        commodoreId: base.commodoreId,
        objectiveId: base.id,
        objective: sseSettledRetry,
      });
    });
    applyObjectiveResponse(retryInFlight, null);

    const retriedItem = findAnyObjective(base.id, null)
      ?.followupBatches.find((b) => b.id === "batch-1")
      ?.items.find((i) => i.candidateId === "cand-failed");
    expect(retriedItem?.state).toBe("created");
    expect(retriedItem?.objectiveId).toBe("obj-retry-child");
    expect(retriedItem?.attempts).toBe(2);
  });
});
