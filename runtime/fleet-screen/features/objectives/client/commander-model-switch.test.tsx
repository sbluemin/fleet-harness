// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { bindFleetForTest } from "../../../core/client/src/runtime/fleet.js";
import { createFakeDeviceStorage, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { loadModelRoster } from "../../models/client/model-roster-store.js";
import { getT } from "./i18n/index.js";
import { MemberRoster } from "./member-roster.js";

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
    id: "obj-1", commodoreId: "cmd-1", theaterId: "th-1", title: "Objective", createdAt: 1,
    hasSession: true, commander, note: "", attachments: [], results: [], planning: false, criteriaOpen: false,
    stoppedAt: null, dueDate: null, today: false, addedBy: null, requestSource: { kind: "direct" }, done: null,
    awaitingHandoff: false, awaitingReview: false, handoff: null, extensions: [], extensionActive: false,
    criteria: [], criteriaProposals: [], members: [], missions: [], decisions: [], merged: [],
    followups: [], followupBatches: [], personHolds: [],
  } as unknown as Objective;
}

describe("Commander model switch in objective details", () => {
  let host: HTMLDivElement;
  let root: Root;
  let release: () => void;

  beforeEach(async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.scrollIntoView = () => {};
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const server = createServerStore({ connection: createFakeServerConnection({ onRequest: () => Response.json({ roster: ROSTER }) }), screenStorage: storage });
    const unbind = bindFleetForTest(server);
    release = () => { unbind(); server.dispose(); storage.dispose(); };
    await loadModelRoster("launch", server);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    release();
    host.remove();
    vi.unstubAllGlobals();
  });

  it("edits a running Commander (hasSession without started), shows only API-confirmed reservation, cancels via /commander/next-cancel, and clears after turn boundary", async () => {
    const call = vi.fn(async () => null);
    const request = vi.fn(async () => null);
    const render = (commander: Objective["commander"]) => act(() => {
      const objective = objectiveWith(commander);
      root.render(createElement(MemberRoster, {
        objective, t: getT("en"), call, request, touchable: true,
        objectiveRecordState: () => "running", objectiveRecordOwnState: () => "running",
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
    const sonnet = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) => el.textContent?.includes("Sonnet"));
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
