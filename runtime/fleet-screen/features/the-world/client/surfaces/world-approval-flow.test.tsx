// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots } from "../../../../core/client/src/runtime/fake-slots.js";
import type { TheWorldClientDeps } from "../deps.js";
import type { WorldActorSpec, WorldApprovalDecision, WorldQuestApprovalSummary, WorldQuestBoardData, WorldSnapshot } from "../../shared/world-types.js";
import { buildStandupEntries, hasStandupAgenda } from "../standup/standup-status-adapter.js";
import { WorldApprovalCard } from "./world-approval-card.js";
import { WorldHud } from "./world-hud.js";
import { WorldQuestPage } from "./fleet/quest-page.js";
import { KitWindow } from "./kit/world-kit.js";
import { WorldStandupOverlay } from "./world-standup-overlay.js";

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

function makeDeps(answerApproval: (id: string, decision: WorldApprovalDecision) => Promise<void>): TheWorldClientDeps {
  const renderApprovalDiff: NonNullable<TheWorldClientDeps["renderApprovalDiff"]> = ({
    now,
    after,
    nowLabel,
    afterLabel,
    none,
  }) => (
    <div className="approval-diff" data-testid="rendered-approval-diff">
      <div className="approval-diff-line">
        <span className="approval-diff-tag">{nowLabel}</span>
        <span className="approval-diff-body">{now ?? none}</span>
      </div>
      <div className="approval-diff-line is-after">
        <span className="approval-diff-tag">{afterLabel}</span>
        <span className="approval-diff-body">{after ?? none}</span>
      </div>
    </div>
  );

  const renderApprovalLifeRing: NonNullable<TheWorldClientDeps["renderApprovalLifeRing"]> = ({ seconds }) => (
    <span className="approval-life" data-testid="rendered-life-ring" data-seconds={seconds} />
  );

  return {
    commodore: {
      language: () => "ko",
    } as TheWorldClientDeps["commodore"],
    answerApproval,
    renderApprovalDiff,
    renderApprovalLifeRing,
  } as unknown as TheWorldClientDeps;
}

describe("in-world permission approval flow", () => {
  it("shows requested tools and target before allow on computer.use and submits always/declined", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onOpenDrawer = vi.fn();
    const onFocusActor = vi.fn();
    const deps = makeDeps(answerApproval);

    const computerApproval: WorldQuestApprovalSummary = {
      id: "appr-comp-1",
      type: "computer.use",
      createdAt: Date.now() - 5_000,
      expiresAt: Date.now() + 95_000,
      actorId: "commander:obj-1",
      objectiveId: "obj-1",
      subjectName: "데스크톱 UI 점검",
      tools: ["computer_state", "computer_action"],
      requestedBy: ["지휘관 알파"],
    };

    render(
      <WorldApprovalCard
        approvals={[computerApproval]}
        deps={deps}
        onOpenDrawer={onOpenDrawer}
        onFocusActor={onFocusActor}
      />,
    );

    const card = container.querySelector('[data-testid="world-approval-mini-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("데스크톱 UI 점검");
    expect(card?.textContent).toContain("computer_state");
    expect(card?.textContent).toContain("computer_action");
    expect(card?.textContent).toContain("지휘관 알파");
    expect(card?.querySelector('[data-testid="rendered-life-ring"]')).not.toBeNull();

    const allowBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-allow"]');
    const denyBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-deny"]');
    expect(allowBtn).not.toBeNull();
    expect(denyBtn).not.toBeNull();

    await act(async () => {
      allowBtn!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-comp-1", "always");

    await act(async () => {
      denyBtn!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-comp-1", "declined");
  });

  it("shows before/after description diff with unified labels on commodore.description and submits approve/reject or focuses actor", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onOpenDrawer = vi.fn();
    const onFocusActor = vi.fn();
    const deps = makeDeps(answerApproval);

    const descApproval: WorldQuestApprovalSummary = {
      id: "appr-desc-1",
      type: "commodore.description",
      createdAt: Date.now() - 2_000,
      actorId: "commodore:cmd-b",
      proposerId: "cmd-a",
      proposerName: "알파 사령관",
      targetId: "cmd-b",
      targetName: "베타 사령관",
      currentText: "기존 프론트엔드 담당",
      proposedText: "프론트엔드 및 인월드 UI 총괄",
      replaced: true,
    };

    render(
      <WorldApprovalCard
        approvals={[descApproval]}
        deps={deps}
        onOpenDrawer={onOpenDrawer}
        onFocusActor={onFocusActor}
      />,
    );

    const card = container.querySelector('[data-testid="world-approval-mini-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("알파 사령관 → 베타 사령관");
    expect(card?.textContent).toContain("지금");
    expect(card?.textContent).toContain("바뀐 뒤");
    expect(card?.textContent).toContain("기존 프론트엔드 담당");
    expect(card?.textContent).toContain("프론트엔드 및 인월드 UI 총괄");
    expect(card?.querySelector('[data-testid="rendered-approval-diff"]')).not.toBeNull();
    expect(card?.querySelector('[data-testid="world-approval-replaced"]')).not.toBeNull();

    const focusBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-focus-actor"]');
    const allowBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-allow"]');
    const denyBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-deny"]');
    expect(focusBtn?.textContent).toContain("이동");
    expect(allowBtn?.textContent).toContain("승인");
    expect(denyBtn?.textContent).toContain("거절");

    await act(async () => {
      focusBtn!.click();
    });
    expect(onFocusActor).toHaveBeenCalledWith("commodore:cmd-b");

    await act(async () => {
      allowBtn!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-desc-1", "approve");

    await act(async () => {
      denyBtn!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-desc-1", "reject");
  });

  it("cycles multiple approvals with prev/next buttons and collapses temporarily via header control", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onOpenDrawer = vi.fn();
    const onCollapse = vi.fn();
    const deps = makeDeps(answerApproval);

    const first: WorldQuestApprovalSummary = {
      id: "appr-1",
      type: "commodore.description",
      createdAt: Date.now() - 3_000,
      proposerName: "토리",
      targetName: "꽃이",
      currentText: "기존 A",
      proposedText: "제안 A",
    };
    const second: WorldQuestApprovalSummary = {
      id: "appr-2",
      type: "commodore.description",
      createdAt: Date.now() - 1_000,
      proposerName: "도리",
      targetName: "돌이",
      currentText: "기존 B",
      proposedText: "제안 B",
    };

    render(
      <WorldApprovalCard
        approvals={[first, second]}
        deps={deps}
        onOpenDrawer={onOpenDrawer}
        onCollapse={onCollapse}
      />,
    );

    expect(container.querySelector('[data-testid="world-approval-counter"]')?.textContent).toBe("1 / 2");
    expect(container.querySelector('[data-testid="world-approval-mini-card"]')?.textContent).toContain("토리 → 꽃이");

    expect(container.querySelector<HTMLButtonElement>('[data-testid="world-approval-next"]')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="world-approval-prev"]')).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="world-approval-collapse"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-approval-next"]')!.click();
    });
    expect(container.querySelector('[data-testid="world-approval-counter"]')?.textContent).toBe("2 / 2");
    expect(container.querySelector('[data-testid="world-approval-mini-card"]')?.textContent).toContain("도리 → 돌이");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-approval-prev"]')!.click();
    });
    expect(container.querySelector('[data-testid="world-approval-counter"]')?.textContent).toBe("1 / 2");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-approval-collapse"]')!.click();
    });
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("filters urgent items by type and commodore and submits inline approval decisions without closing the quest board", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const baseDeps = makeDeps(answerApproval);
    const deps = {
      ...baseDeps,
      renderCommodoreAsks: (commodoreId: string) => <div data-testid={`ask-inline-${commodoreId}`}>ask-{commodoreId}</div>,
      openObjectiveInConsole: vi.fn(),
      isReducedMotion: () => false,
    } as unknown as TheWorldClientDeps;

    const actors: WorldActorSpec[] = [
      { id: "commodore:tori", commodoreId: "tori", name: "토리", role: "commodore", baseId: 1, shape: "bang", tone: "amber", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z1", homeX: 0, homeZ: 0, needsAttention: true, summaryLines: [] },
      { id: "commodore:bori", commodoreId: "bori", name: "보리", role: "commodore", baseId: 2, shape: "bang", tone: "teal", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z2", homeX: 1, homeZ: 1, needsAttention: true, summaryLines: [] },
      { id: "commodore:dori", commodoreId: "dori", name: "도리", role: "commodore", baseId: 3, shape: "bang", tone: "indigo", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z3", homeX: 2, homeZ: 2, needsAttention: false, summaryLines: [] },
    ];

    const approvals: WorldQuestApprovalSummary[] = [
      {
        id: "appr-tori",
        type: "commodore.description",
        createdAt: Date.now() - 3_000,
        actorId: "commodore:kkoti",
        commodoreId: "kkoti",
        proposerId: "tori",
        proposerName: "토리",
        targetId: "kkoti",
        targetName: "꽃이",
        currentText: "기존 꽃이 설명",
        proposedText: "새 꽃이 설명",
      },
      {
        id: "appr-dori",
        type: "commodore.description",
        createdAt: Date.now() - 1_000,
        actorId: "commodore:dori-pebble",
        commodoreId: "dori-pebble",
        proposerId: "dori",
        proposerName: "도리",
        targetId: "dori-pebble",
        targetName: "돌이",
        currentText: "기존 돌이 설명",
        proposedText: "새 돌이 설명",
      },
    ];

    const data: WorldQuestBoardData = {
      asks: [
        { id: "ask-1", askId: "ask-1", commodoreId: "tori", commodoreActorId: "commodore:tori", commodoreName: "토리", commodoreTone: "amber", reason: "검색 범위", firstQuestion: "검색 범위?", questionCount: 1, at: Date.now() - 2_000, objectiveId: "obj-1" },
        { id: "ask-2", askId: "ask-2", commodoreId: "bori", commodoreActorId: "commodore:bori", commodoreName: "보리", commodoreTone: "teal", reason: "재시도 정책", firstQuestion: "재시도 정책?", questionCount: 1, at: Date.now() - 1_500, objectiveId: "obj-2" },
      ],
      pendingApprovalsCount: approvals.length,
      pendingApprovals: approvals,
      reviewMissions: [
        { id: "rev-1", objectiveId: "obj-1", title: "WCAG 검수", commodoreId: "tori", commodoreActorId: "commodore:tori", commodoreName: "토리", commodoreTone: "amber", status: "review", progressDone: 1, progressTotal: 1, personWaiting: true, activityAt: Date.now(), doneAt: null },
        { id: "rev-2", objectiveId: "obj-2", title: "결제 점검", commodoreId: "bori", commodoreActorId: "commodore:bori", commodoreName: "보리", commodoreTone: "teal", status: "review", progressDone: 1, progressTotal: 1, personWaiting: true, activityAt: Date.now(), doneAt: null },
      ],
      activeMissions: [],
      completedMissions: [],
      totalUrgentCount: 6,
    };

    render(
      <KitWindow title="함대" sections={[{ id: "quest", icon: "questBoard", label: "퀘스트", hue: 25 }]} current="quest" onSelect={vi.fn()} onClose={onClose} closeLabel="닫기">
        <WorldQuestPage
          data={data}
          actors={actors}
          deps={deps}
          onClose={onClose}
          onVisitCommodore={vi.fn()}
          onOpenDialogue={vi.fn()}
          onInspectObjective={vi.fn()}
        />
      </KitWindow>,
    );
    const expand = async (approvalId: string) => {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`[data-testid="world-quest-approval-item-${approvalId}"] > .twk-row-hit`)!.click();
      });
    };

    // Expanding a request shows requester & diff before decision without redirecting away; only one stays open
    await expand("appr-dori");
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-dori"]')?.textContent).toContain("도리 → 돌이");
    await expand("appr-tori");
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-tori"]')?.textContent).toContain("토리 → 꽃이");
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-tori"]')?.textContent).toContain("새 꽃이 설명");
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-dori"]')?.textContent).not.toContain("도리 → 돌이");

    const chooseFilterOption = async (optionTestId: string) => {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="world-quest-filter"]')!.click();
      });
      await act(async () => {
        document.querySelector<HTMLElement>(`[data-testid="${optionTestId}"]`)!.click();
      });
    };

    // Type filter isolates reviews without scrolling past asks
    await chooseFilterOption("world-quest-filter-type-reviews");
    expect(container.querySelector('[data-testid="world-quest-urgent-approvals"]')).toBeNull();
    expect(container.querySelector('[data-testid="world-quest-urgent-asks"]')).toBeNull();
    expect(container.querySelector('[data-testid="world-quest-urgent-reviews"]')).not.toBeNull();

    // Switch to approvals + commodore filter isolates single requester
    await chooseFilterOption("world-quest-filter-type-approvals");
    await chooseFilterOption("world-quest-filter-commodore-dori");
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-tori"]')).toBeNull();
    expect(container.querySelector('[data-testid="world-quest-approval-item-appr-dori"]')).not.toBeNull();

    // Inline reject submits decision without closing the window
    await expand("appr-dori");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-quest-approval-deny-appr-dori"]')!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-dori", "reject");
    expect(onClose).not.toHaveBeenCalled();

    // Reset commodore filter and inline approve the other request without closing the window
    await chooseFilterOption("world-quest-filter-commodore-all");
    await expand("appr-tori");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-quest-approval-allow-appr-tori"]')!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-tori", "approve");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("includes approval-only and mixed commodores in morning standup agenda and submits inline approvals", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const baseDeps = makeDeps(answerApproval);
    const deps = {
      ...baseDeps,
      commodore: {
        language: () => "ko",
        read: (commodoreId: string) => ({
          view: null,
          asks: commodoreId === "tori"
            ? [{ id: "ask-1", reason: "검색 범위", questions: [{ text: "검색 범위?" }] }]
            : [],
        }),
      },
      renderCommodoreAsks: (commodoreId: string) => <div data-testid={`standup-ask-${commodoreId}`}>ask-{commodoreId}</div>,
      openCreateCommodore: vi.fn(),
    } as unknown as TheWorldClientDeps;

    const actors: WorldActorSpec[] = [
      { id: "commodore:tori", commodoreId: "tori", name: "토리", role: "commodore", baseId: 1, shape: "bang", tone: "amber", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z1", homeX: 0, homeZ: 0, needsAttention: true, summaryLines: [] },
      { id: "commodore:bori", commodoreId: "bori", name: "보리", role: "commodore", baseId: 2, shape: "bang", tone: "teal", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z2", homeX: 1, homeZ: 1, needsAttention: false, summaryLines: [] },
      { id: "commodore:dori", commodoreId: "dori", name: "도리", role: "commodore", baseId: 3, shape: "bang", tone: "indigo", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z3", homeX: 2, homeZ: 2, needsAttention: false, summaryLines: [] },
      { id: "commodore:mongi", commodoreId: "mongi", name: "몽이", role: "commodore", baseId: 4, shape: "bang", tone: "cerulean", quaker: null, hat: null, state: "idle", activity: null, subtitle: "", zoneId: "z4", homeX: 3, homeZ: 3, needsAttention: false, summaryLines: [] },
    ];

    const approvals: WorldQuestApprovalSummary[] = [
      {
        id: "appr-tori",
        type: "commodore.description",
        createdAt: Date.now() - 3_000,
        actorId: "commodore:kkoti",
        commodoreId: "kkoti",
        proposerId: "tori",
        proposerName: "토리",
        targetId: "kkoti",
        targetName: "꽃이",
        currentText: "기존 꽃이 설명",
        proposedText: "새 꽃이 설명",
      },
      {
        id: "appr-dori",
        type: "commodore.description",
        createdAt: Date.now() - 2_000,
        actorId: "commodore:dori-pebble",
        commodoreId: "dori-pebble",
        proposerId: "dori",
        proposerName: "도리",
        targetId: "dori-pebble",
        targetName: "돌이",
        currentText: "기존 돌이 설명",
        proposedText: "새 돌이 설명",
      },
      {
        id: "appr-bori-cu",
        type: "computer.use",
        createdAt: Date.now() - 1_000,
        expiresAt: Date.now() + 120_000,
        actorId: "commander:obj-cu",
        commodoreId: "bori",
        objectiveId: "obj-cu",
        subjectName: "화면 확인 점검",
        tools: ["computer_state"],
        requestedBy: ["지휘관 보리"],
      },
    ];

    const snapshot = { actors, villages: [] } as unknown as WorldSnapshot;
    const questBoardData: WorldQuestBoardData = {
      asks: [
        { id: "ask-1", askId: "ask-1", commodoreId: "tori", commodoreActorId: "commodore:tori", commodoreName: "토리", commodoreTone: "amber", reason: "검색 범위", firstQuestion: "검색 범위?", questionCount: 1, at: Date.now() - 2_000, objectiveId: "obj-1" },
      ],
      pendingApprovalsCount: approvals.length,
      pendingApprovals: approvals,
      reviewMissions: [],
      activeMissions: [],
      completedMissions: [],
      totalUrgentCount: 4,
    };

    const entries = buildStandupEntries({ snapshot, deps, questBoardData, locale: "ko" });
    const agendaEntries = entries.filter(hasStandupAgenda);
    expect(agendaEntries.map((e) => [e.commodoreId, e.attentionCount, e.pendingApprovalsCount])).toEqual([
      ["tori", 2, 1],
      ["dori", 1, 1],
      ["bori", 1, 1],
    ]);

    const renderStandup = (focusedCommodoreId: string) => {
      render(
        <WorldStandupOverlay
          open
          sessionOpen
          entries={agendaEntries}
          allEntries={entries}
          filterMode="agenda"
          agendaCount={agendaEntries.length}
          agendaApprovalsCount={approvals.length}
          agendaAttentionItemsCount={1}
          totalCommodoreCount={entries.length}
          focusedCommodoreId={focusedCommodoreId}
          clearedIds={new Set()}
          celebratedCommodoreId={null}
          deps={deps}
          locale="ko"
          onChangeFilter={vi.fn()}
          onSelectCommodore={vi.fn()}
          onStepCommodore={vi.fn()}
          onCheckOffCommodore={vi.fn()}
          onOpenChat={vi.fn()}
          onOpenObjective={vi.fn()}
          onResetCleared={vi.fn()}
          onClose={onClose}
        />,
      );
    };

    // Approval-only commodore (도리) renders inline diff, supports defer -> answer -> approve without double-counting, and submits approve/reject
    renderStandup("dori");
    expect(container.querySelector('[data-standup-approval-items="3"]')).not.toBeNull();
    expect(container.querySelector('[data-standup-commodore="dori"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-standup-approval-item-appr-dori"]')?.textContent).toContain("도리 → 돌이");
    expect(container.querySelector('[data-testid="world-standup-approval-item-appr-dori"]')?.textContent).toContain("새 돌이 설명");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-standup-defer-key="approval:appr-dori"]')!.click();
    });
    expect(container.querySelector('[data-standup-deferred-key="approval:appr-dori"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-standup-answer-key="approval:appr-dori"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-standup-approval-allow-appr-dori"]')!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-dori", "approve");
    expect(container.querySelector('[data-standup-deferred-key="approval:appr-dori"]')).toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>(".the-world-standup-close-btn")!.click();
    });
    expect(container.querySelector('[data-standup-summary-handled="1"]')).not.toBeNull();
    expect(container.querySelector('[data-standup-summary-deferred="0"]')).not.toBeNull();

    // Return to standup and verify reject + computer.use approval flow
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".the-world-standup-finale-actions .the-world-standup-secondary-btn")!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-standup-approval-deny-appr-dori"]')!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-dori", "reject");

    // computer.use approval inside standup renders tool summary and submits always/declined
    renderStandup("bori");
    expect(container.querySelector('[data-testid="world-standup-approval-item-appr-bori-cu"]')?.textContent).toContain("computer_state");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-standup-approval-allow-appr-bori-cu"]')!.click();
    });
    expect(answerApproval).toHaveBeenCalledWith("appr-bori-cu", "always");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("delivers morning standup muster notes to selected commodores from the full roster with cancel, Escape isolation, and double-click lock", async () => {
    const { render, mountNode: container } = setupMount();
    const onClose = vi.fn();
    const onOpenChat = vi.fn();
    let releaseFirstSend: (() => void) | null = null;
    const sendMessageToCommodore = vi.fn<(commodoreId: string, text: string) => Promise<{ ok: boolean; error?: string }>>(
      (commodoreId) => {
        if (commodoreId === "tori") {
          return new Promise((resolve) => {
            releaseFirstSend = () => resolve({ ok: true });
          });
        }
        return Promise.resolve({ ok: true });
      },
    );

    const allCommodores = [
      { commodoreId: "tori", alias: "토리", label: "토리", theaters: [], active: true, run: { status: "idle" } },
      { commodoreId: "bori", alias: "보리", label: "보리", theaters: [], active: true, run: { status: "idle" } },
      { commodoreId: "mongi", alias: "몽이", label: "몽이", theaters: [], active: true, run: { status: "idle" } },
    ] as unknown as ReturnType<TheWorldClientDeps["readCommodores"]>;

    const agendaOnlyEntries = [
      {
        commodoreId: "tori",
        actorId: "commodore:tori",
        villageId: "v1",
        name: "토리",
        tone: "amber" as const,
        status: "decision" as const,
        statusLabel: "확인 필요",
        statusTone: "amber" as const,
        stepLabel: null,
        modelDisplayLabel: null,
        modelRawTitle: null,
        doneCount: 0,
        inProgressCount: 0,
        attentionCount: 1,
        pendingApprovalsCount: 0,
        pendingApprovals: [],
        openAsksCount: 1,
        askIds: [],
        reviewObjectives: [],
        report: { goal: null, progress: null, blocker: null, activity: [] },
        summaryLine: "질문 있음",
      },
    ];

    const deps = {
      ...makeDeps(vi.fn().mockResolvedValue(undefined)),
      renderCommodoreAsks: () => null,
      openCreateCommodore: vi.fn(),
      readCommodores: () => allCommodores,
      subscribeCommodores: () => () => {},
      sendMessageToCommodore,
    } as unknown as TheWorldClientDeps;

    render(
      <WorldStandupOverlay
        open
        sessionOpen
        entries={agendaOnlyEntries}
        allEntries={agendaOnlyEntries}
        filterMode="agenda"
        agendaCount={1}
        totalCommodoreCount={allCommodores.length}
        focusedCommodoreId="tori"
        clearedIds={new Set()}
        celebratedCommodoreId={null}
        deps={deps}
        locale="ko"
        onChangeFilter={vi.fn()}
        onSelectCommodore={vi.fn()}
        onStepCommodore={vi.fn()}
        onCheckOffCommodore={vi.fn()}
        onOpenChat={onOpenChat}
        onOpenObjective={vi.fn()}
        onResetCleared={vi.fn()}
        onClose={onClose}
      />,
    );

    // Open muster note and verify full roster (all 3 commodores, not only the 1 agenda entry)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-open"]')!.click();
    });
    expect(container.querySelector('[data-testid="world-muster-note-recipient-tori"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-recipient-bori"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-recipient-mongi"]')).not.toBeNull();

    // Deselect bori so only tori and mongi are targeted
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="world-muster-note-recipient-bori"] input')!.click();
    });

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="world-muster-note-textarea"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "오늘 오후 3시까지 PR 정리");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Review -> Escape returns to compose without sending or closing standup
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-review"]')!.click();
    });
    expect(container.querySelector('[data-testid="world-muster-note-confirm-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-confirm-target-bori"]')).toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-confirm-message"]')?.textContent).toBe("오늘 오후 3시까지 PR 정리");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-testid="world-muster-note-confirm-panel"]')).toBeNull();
    expect(sendMessageToCommodore).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Confirm again and trigger two synchronous clicks on send: immediate lock must prevent duplicate dispatch
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-review"]')!.click();
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-confirm-send"]')!;
    await act(async () => {
      sendBtn.click();
      sendBtn.click();
    });
    expect(sendMessageToCommodore).toHaveBeenCalledTimes(1);
    expect(sendMessageToCommodore).toHaveBeenCalledWith("tori", "오늘 오후 3시까지 PR 정리");

    // Finish in-flight delivery and verify each selected commodore got exactly 1 message, unselected got 0
    await act(async () => {
      releaseFirstSend?.();
      await Promise.resolve();
    });
    expect(sendMessageToCommodore).toHaveBeenCalledTimes(2);
    expect(sendMessageToCommodore).toHaveBeenNthCalledWith(1, "tori", "오늘 오후 3시까지 PR 정리");
    expect(sendMessageToCommodore).toHaveBeenNthCalledWith(2, "mongi", "오늘 오후 3시까지 PR 정리");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-tori"]')?.getAttribute("data-delivery-status")).toBe("sent");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-mongi"]')?.getAttribute("data-delivery-status")).toBe("sent");

    // Follow-up opens existing chat with actorId ("commodore:<id>")
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-open-chat-mongi"]')!.click();
    });
    expect(onOpenChat).toHaveBeenCalledWith("commodore:mongi");
  });

  it("retries only definitively failed recipients without resending to sent or uncertain recipients", async () => {
    const { render, mountNode: container } = setupMount();
    const onOpenChat = vi.fn();
    let boriAttempts = 0;
    const sendMessageToCommodore = vi.fn<(commodoreId: string, text: string) => Promise<{ ok: boolean; error?: string }>>(
      async (commodoreId) => {
        if (commodoreId === "tori") return { ok: true };
        if (commodoreId === "bori") {
          boriAttempts += 1;
          return boriAttempts === 1 ? { ok: false, error: "commodore_inactive" } : { ok: true };
        }
        return { ok: false, error: "http_502" };
      },
    );

    const allCommodores = [
      { commodoreId: "tori", alias: "토리", label: "토리", theaters: [], active: true, run: { status: "idle" } },
      { commodoreId: "bori", alias: "보리", label: "보리", theaters: [], active: true, run: { status: "idle" } },
      { commodoreId: "dori", alias: "도리", label: "도리", theaters: [], active: true, run: { status: "idle" } },
    ] as unknown as ReturnType<TheWorldClientDeps["readCommodores"]>;

    const deps = {
      ...makeDeps(vi.fn().mockResolvedValue(undefined)),
      renderCommodoreAsks: () => null,
      openCreateCommodore: vi.fn(),
      readCommodores: () => allCommodores,
      subscribeCommodores: () => () => {},
      sendMessageToCommodore,
    } as unknown as TheWorldClientDeps;

    const renderStandup = (open: boolean) => {
      render(
        <WorldStandupOverlay
          open={open}
          sessionOpen={open}
          entries={[]}
          allEntries={[]}
          filterMode="all"
          agendaCount={0}
          totalCommodoreCount={allCommodores.length}
          focusedCommodoreId={null}
          clearedIds={new Set()}
          celebratedCommodoreId={null}
          deps={deps}
          locale="ko"
          onChangeFilter={vi.fn()}
          onSelectCommodore={vi.fn()}
          onStepCommodore={vi.fn()}
          onCheckOffCommodore={vi.fn()}
          onOpenChat={onOpenChat}
          onOpenObjective={vi.fn()}
          onResetCleared={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    };

    renderStandup(true);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-open"]')!.click();
    });
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="world-muster-note-textarea"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "긴급 점검 공지");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-review"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-confirm-send"]')!.click();
    });

    expect(container.querySelector('[data-testid="world-muster-note-result-row-tori"]')?.getAttribute("data-delivery-status")).toBe("sent");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-bori"]')?.getAttribute("data-delivery-status")).toBe("failed");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-dori"]')?.getAttribute("data-delivery-status")).toBe("uncertain");
    expect(sendMessageToCommodore).toHaveBeenCalledTimes(3);

    // Open follow-up chat for uncertain recipient -> standup hides (open=false) -> returns (open=true)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-open-chat-dori"]')!.click();
    });
    expect(onOpenChat).toHaveBeenCalledWith("commodore:dori");

    renderStandup(false);
    expect(container.querySelector('[data-testid="world-muster-note-result-panel"]')).toBeNull();

    renderStandup(true);
    expect(container.querySelector('[data-testid="world-muster-note-result-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-result-row-tori"]')?.getAttribute("data-delivery-status")).toBe("sent");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-bori"]')?.getAttribute("data-delivery-status")).toBe("failed");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-dori"]')?.getAttribute("data-delivery-status")).toBe("uncertain");

    // Retry failed after restoring from chat: must call ONLY bori, never tori (sent) or dori (uncertain)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-retry-failed"]')!.click();
    });

    expect(sendMessageToCommodore).toHaveBeenCalledTimes(4);
    expect(sendMessageToCommodore).toHaveBeenLastCalledWith("bori", "긴급 점검 공지");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-bori"]')?.getAttribute("data-delivery-status")).toBe("sent");
    expect(container.querySelector('[data-testid="world-muster-note-result-row-dori"]')?.getAttribute("data-delivery-status")).toBe("uncertain");
    expect(container.querySelector('[data-testid="world-muster-note-retry-failed"]')).toBeNull();

    // Explicit close clears preserved result so next open starts fresh in compose phase
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-done"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-muster-note-open"]')!.click();
    });
    expect(container.querySelector('[data-testid="world-muster-note-textarea"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="world-muster-note-result-panel"]')).toBeNull();
  });

  it("reuses Console renderApprovalCard in floating WorldApprovalCard for approvals and browser handoffs", async () => {
    const { render, mountNode: container } = setupMount();
    const renderApprovalCard = vi.fn(({ approvalId, actions }: {
      readonly approvalId: string;
      readonly actions?: React.ReactNode;
    }) => (
      <article className="approval-card" data-testid={`shared-card-${approvalId}`}>
        <span>{approvalId}</span>
        {actions}
      </article>
    ));
    const onCollapse = vi.fn();
    const onFocusActor = vi.fn();
    const deps = {
      ...makeDeps(vi.fn().mockResolvedValue(undefined)),
      renderApprovalCard,
    } as unknown as TheWorldClientDeps;

    const handoff: WorldQuestApprovalSummary = {
      id: "browser:space-1",
      type: "browser.handoff",
      createdAt: Date.now() - 4_000,
      expiresAt: Date.now() + 90_000,
      actorId: "commodore:tori",
      commodoreId: "tori",
      subjectName: "토리",
      browserSpaceId: "space-1",
      browserTabTitle: "로그인 페이지",
      browserReason: "2단계 인증 완료 후 반환해 주세요",
    };

    render(
      <WorldApprovalCard
        approvals={[handoff]}
        deps={deps}
        onOpenDrawer={vi.fn()}
        onFocusActor={onFocusActor}
        onCollapse={onCollapse}
      />,
    );

    expect(container.querySelector('[data-testid="shared-card-browser:space-1"]')).not.toBeNull();
    expect(container.querySelector(".the-world-approval-card.is-shared-card")).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-approval-focus-actor"]')!.click();
    });
    expect(onFocusActor).toHaveBeenCalledWith("commodore:tori");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="world-approval-collapse"]')!.click();
    });
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("shows countdown and <=30s low warning on collapsed WorldHud approval chip", () => {
    vi.useFakeTimers();
    const baseNow = 1_770_000_000_000;
    vi.setSystemTime(baseNow);
    try {
      const { render, mountNode: container } = setupMount();
      const snapshot = {
        actors: [],
        villages: [],
        attentionCount: 0,
      } as unknown as WorldSnapshot;
      const renderApprovalLifeRing = ({ seconds }: { readonly seconds?: number }) => (
        <span className="approval-life" data-testid="hud-life-ring" data-seconds={seconds} />
      );

      const renderHud = (expiresAt: number) => {
        render(
          <WorldHud
            snapshot={snapshot}
            locale="ko"
            reducedMotion={false}
            toastMessage={null}
            hideBottom={false}
            pendingApprovalsCount={2}
            soonestApprovalExpiresAt={expiresAt}
            renderApprovalLifeRing={renderApprovalLifeRing}
            approvalCardCollapsed
            onStatusBanner={vi.fn()}
          />,
        );
      };

      // Normal countdown (> 30s)
      renderHud(baseNow + 95_000);
      const chip = container.querySelector<HTMLButtonElement>('[data-hud-entry="approvals"]');
      expect(chip).not.toBeNull();
      expect(chip?.getAttribute("data-approval-collapsed")).toBe("true");
      expect(chip?.getAttribute("data-approval-low")).toBe("false");
      expect(chip?.classList.contains("is-low")).toBe(false);
      expect(container.querySelector('[data-testid="world-hud-approval-timer"]')?.textContent).toBe("1:35");
      expect(container.querySelector('[data-testid="hud-life-ring"]')).not.toBeNull();

      // Low warning (<= 30s)
      renderHud(baseNow + 24_000);
      const lowChip = container.querySelector<HTMLButtonElement>('[data-hud-entry="approvals"]');
      expect(lowChip?.getAttribute("data-approval-low")).toBe("true");
      expect(lowChip?.classList.contains("is-low")).toBe(true);
      expect(container.querySelector(".the-world-bar.is-status-bar.is-approval-low")).not.toBeNull();
      expect(container.querySelector('[data-testid="world-hud-approval-timer"]')?.classList.contains("is-low")).toBe(true);
      expect(container.querySelector('[data-testid="world-hud-approval-timer"]')?.textContent).toBe("0:24");
    } finally {
      vi.useRealTimers();
    }
  });
});
