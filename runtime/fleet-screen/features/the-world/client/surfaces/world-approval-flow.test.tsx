// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots } from "../../../../core/client/src/runtime/fake-slots.js";
import type { TheWorldClientDeps } from "../deps.js";
import type { WorldApprovalDecision, WorldQuestApprovalSummary } from "../../shared/world-types.js";
import { WorldApprovalCard } from "./world-approval-card.js";
import { WorldApprovalDrawer } from "./world-approval-drawer.js";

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

  it("shows before/after description diff before allow on commodore.description and submits approve/reject", async () => {
    const { render, mountNode: container } = setupMount();
    const answerApproval = vi.fn<(id: string, decision: WorldApprovalDecision) => Promise<void>>().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const deps = makeDeps(answerApproval);

    const descApproval: WorldQuestApprovalSummary = {
      id: "appr-desc-1",
      type: "commodore.description",
      createdAt: Date.now() - 2_000,
      proposerId: "cmd-a",
      proposerName: "알파 사령관",
      targetId: "cmd-b",
      targetName: "베타 사령관",
      currentText: "기존 프론트엔드 담당",
      proposedText: "프론트엔드 및 인월드 UI 총괄",
      replaced: true,
    };

    render(
      <WorldApprovalDrawer
        approvals={[descApproval]}
        deps={deps}
        onClose={onClose}
      />,
    );

    const drawer = container.querySelector('[data-testid="world-approval-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("알파 사령관 → 베타 사령관");
    expect(drawer?.textContent).toContain("기존 프론트엔드 담당");
    expect(drawer?.textContent).toContain("프론트엔드 및 인월드 UI 총괄");
    expect(drawer?.querySelector('[data-testid="rendered-approval-diff"]')).not.toBeNull();
    expect(drawer?.querySelector('[data-testid="world-approval-replaced"]')).not.toBeNull();

    const allowBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-drawer-allow-appr-desc-1"]');
    const denyBtn = container.querySelector<HTMLButtonElement>('[data-testid="world-approval-drawer-deny-appr-desc-1"]');
    expect(allowBtn).not.toBeNull();
    expect(denyBtn).not.toBeNull();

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
});
