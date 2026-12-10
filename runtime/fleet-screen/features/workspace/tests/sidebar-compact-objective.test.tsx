// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDeviceLocale } from "../../../core/client/src/i18n/index.js";
import { bindTestStorage, type BoundTestStorage } from "../../../core/client/src/runtime/fake-slots.js";
import type { ObjectiveClusterRow } from "../../objectives/shared/objective-clusters.js";
import {
  SideBarClusterRow,
  type SideBarRowItem,
} from "../client/sidebar/side-bar-cluster-row.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
let testStorage: BoundTestStorage | null = null;

beforeEach(() => {
  testStorage = bindTestStorage();
  setDeviceLocale("ko");
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  testStorage?.unbind();
  testStorage = null;
});

function buildRowItem(overrides: {
  readonly id?: string;
  readonly title?: string;
  readonly row?: Partial<ObjectiveClusterRow>;
} = {}): SideBarRowItem {
  const id = overrides.id ?? "obj-1";
  const row: ObjectiveClusterRow = {
    order: 0,
    fold: [id],
    progress: { done: 3, total: 4 },
    ...overrides.row,
  };
  return {
    layout: {
      cluster: {
        id: `cluster:${id}`,
        theaterId: "t1",
        commodoreId: "c1",
        root: row.commodore ? undefined : id,
        title: overrides.title ?? "Compact Objective",
        members: [],
        row,
      },
      members: [],
    },
    row,
    anchor: null,
    fold: [],
  } as unknown as SideBarRowItem;
}

function renderRow(props: Parameters<typeof SideBarClusterRow>[0]): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  act(() => {
    root.render(createElement("ol", null, createElement(SideBarClusterRow, props)));
  });
  return host;
}

describe("compact objective sidebar row", () => {
  it("shows the blocking status while preserving the mission popup and status narration", () => {
    const onFocus = vi.fn();
    const onProgress = vi.fn();
    const onAvatar = vi.fn();
    const item = buildRowItem({
      title: "사이드바 개편",
      row: {
        progress: { done: 3, total: 4 },
        notes: [{ kind: "stalled", text: "정체", tone: "warn" }],
      },
    });

    const host = renderRow({
      item,
      selected: true,
      compactObjective: true,
      onFocus,
      presentation: { state: "running", avatar: createElement("span", null, "av"), activity: "background", toolUse: null },
      rowGlyphs: createElement("span", { className: "commander-row-glyphs" }, "glyphs"),
      popups: {
        onAvatar,
        onProgress,
        avatarLabel: "목표 열기",
        progressLabel: (done, total) => `임무 ${done}/${total}`,
      },
    });

    const li = host.querySelector<HTMLLIElement>("li.side-bar-cluster-row")!;
    expect(li.querySelector(".side-bar-cluster-row-status-chip")?.textContent).toBe("정체");
    const progressButton = li.querySelector<HTMLButtonElement>("button[aria-label='임무 3/4']")!;
    // 임무 버튼 클릭은 행 본문 선택과 분리되어 임무 팝업만 연다.
    act(() => { progressButton.click(); });
    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onFocus).not.toHaveBeenCalled();

    // 비색상 대안: 본문 버튼 aria-label이 상태·분수·정체 메모를 보존한다.
    const main = li.querySelector<HTMLButtonElement>("button.side-bar-cluster-row-main")!;
    const aria = main.getAttribute("aria-label") ?? "";
    expect(aria).toContain("사이드바 개편");
    expect(aria).toContain("3/4");
    expect(aria).toContain("정체");
  });

  it("aligns active, unseen, and fresh compact chips with board status without asking for a reply on unread", () => {
    const base = { compactObjective: true, selected: false, onFocus: vi.fn() } as const;
    const unread = renderRow({
      ...base,
      item: buildRowItem(),
      presentation: { state: "unseen", avatar: null, activity: null, toolUse: null },
    });
    const unreadChip = unread.querySelector(".side-bar-cluster-row-status-chip");
    expect(unreadChip?.textContent).toBe("진행");
    expect(unreadChip?.getAttribute("title")).toContain("새 답");
    expect(unread.querySelector(".side-bar-cluster-row-main")?.getAttribute("aria-label")).toContain("새 답");

    const resting = renderRow({
      ...base,
      item: buildRowItem(),
      presentation: { state: "idle", avatar: null, activity: null, toolUse: null },
    });
    expect(resting.querySelector(".side-bar-cluster-row-status-chip")?.textContent).toBe("진행");

    const ended = renderRow({
      ...base,
      item: buildRowItem(),
      presentation: { state: "ended", avatar: null, activity: null, toolUse: null },
    });
    expect(ended.querySelector(".side-bar-cluster-row-status-chip")?.textContent).toBe("진행");

    const fresh = renderRow({
      ...base,
      item: buildRowItem({ row: { glyph: "fresh" } }),
      presentation: { state: "fresh", avatar: null, activity: null, toolUse: null },
    });
    expect(fresh.querySelector(".side-bar-cluster-row-status-chip")?.textContent).toBe("대기");

    const asked = renderRow({
      ...base,
      item: buildRowItem({ row: { personTurnAt: 1 } }),
      presentation: { state: "unseen", avatar: null, activity: null, toolUse: null },
    });
    expect(asked.querySelector(".side-bar-cluster-row-status-chip")?.textContent).toBe("응답");
  });
});
