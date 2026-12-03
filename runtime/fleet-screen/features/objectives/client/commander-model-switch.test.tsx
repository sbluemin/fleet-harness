// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelRoster } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { installLaunchRoster } from "./launch-control.js";
import { getT } from "./i18n/index.js";
import { ObjectiveDetail } from "./objectives-panel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROSTER: ModelRoster = [{
  id: "claude",
  label: "Claude",
  rows: [
    { id: "opus[1m]", label: "Opus", launch: { model: "opus[1m]" } },
    { id: "sonnet[1m]", label: "Sonnet", launch: { model: "sonnet[1m]" } },
  ],
}];

function objectiveWith(commander: Objective["commander"]): Objective {
  return {
    id: "obj-1", commodoreId: "cmd-1", theaterId: "th-1", groupId: null, title: "Objective", createdAt: 1,
    hasSession: true, commander, note: "", attachments: [], results: [], planning: false, criteriaOpen: false,
    stoppedAt: null, dueDate: null, today: false, addedBy: null, requestSource: { kind: "direct" }, done: null,
    awaitingHandoff: false, awaitingReview: false, handoff: null, extensions: [], extensionActive: false,
    criteria: [], criteriaProposals: [], members: [], missions: [], decisions: [], merged: [],
    followups: [], followupBatches: [], personHolds: [],
  } as unknown as Objective;
}

describe("Commander model switch in the mission popup", () => {
  let host: HTMLDivElement;
  let root: Root;
  let uninstallRoster: () => void;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.scrollIntoView = () => {};
    uninstallRoster = installLaunchRoster({ read: () => ROSTER, load: async () => ROSTER, subscribe: () => () => {}, refresh: () => {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    uninstallRoster();
    host.remove();
    vi.unstubAllGlobals();
  });

  it("edits a running Commander (hasSession without started), shows only API-confirmed reservation, cancels via /commander/next-cancel, and clears after turn boundary", async () => {
    const call = vi.fn(async () => null);
    const request = vi.fn(async () => null);
    const render = (commander: Objective["commander"]) => act(() => {
      const objective = objectiveWith(commander);
      root.render(createElement(ObjectiveDetail, {
        objective, t: getT("en"), language: "en", call, toast: () => {}, modeLabel: () => "Direct", stateLabel: (s) => s,
        objectiveRecordTitle: () => objective.title, objectiveRecordState: () => "running", objectiveRecordOwnState: () => "running",
        busy: true, request, tab: "crew", onTab: () => {}, sectionOpen: () => false, onToggleSection: () => {},
        highlightMission: null, detailRef: { current: null }, onToggleEdge: async () => {}, onOpenObjective: () => {}, embedded: true, compact: true,
      }));
    });
    const row = () => host.querySelector<HTMLElement>(".objectives-member.is-commander")!;
    const trigger = () => row().querySelector<HTMLButtonElement>("button.objectives-launch")!;
    const status = () => row().querySelector<HTMLElement>('[role="status"]');

    // 실행 중(hasSession=true, started=false)에서도 변경 가능하며, 서버 확인 전에는 예약 표시를 그리지 않는다.
    render({ sessionName: "s", model: "opus[1m]", started: false, next: null });
    expect(trigger().disabled).toBe(false);
    expect(trigger().textContent).toContain("Opus");
    await act(async () => { trigger().click(); });
    const sonnet = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Sonnet"));
    expect(sonnet).toBeTruthy();
    await act(async () => { sonnet!.click(); });
    expect(request).toHaveBeenCalledWith("/objective/patch", { objectiveId: "obj-1", patch: { launch: { model: "sonnet[1m]" } } });
    expect(status()).toBeNull();

    // API가 확인한 예약 프로젝션 — 트리거는 현재 실행 모델을 유지하고 예약 상태와 취소 동작만 드러낸다.
    render({ sessionName: "s", model: "opus[1m]", started: false, next: { model: "sonnet[1m]", failed: null } });
    expect(trigger().textContent).toContain("Opus");
    expect(status()?.textContent).toContain("Sonnet");
    await act(async () => { status()!.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(call).toHaveBeenCalledWith("/commander/next-cancel", { objectiveId: "obj-1" });

    // 턴 경계 적용 확인 — 현재 모델이 새 모델로 바뀌고 예약 표시가 해제된다.
    render({ sessionName: "s", model: "sonnet[1m]", started: true, next: null });
    expect(trigger().textContent).toContain("Sonnet");
    expect(status()?.textContent).not.toContain("Sonnet");
  });
});
