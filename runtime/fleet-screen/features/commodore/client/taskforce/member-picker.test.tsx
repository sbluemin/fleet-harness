// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { MemberPicker } from "./member-picker.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function rect(top: number, height: number, left = 20, width = 80): DOMRect {
  return { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe("MemberPicker inside the mobile sheet", () => {
  let host: HTMLDivElement;
  let root: Root;
  let sheet: HTMLDivElement;
  let body: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let anchorTop: number;
  let onClose: Mock<() => void>;

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    // jsdom에는 scrollIntoView가 없다 — 활성 행 따라가기만 막는다.
    HTMLElement.prototype.scrollIntoView = () => {};
    sheet = document.createElement("div");
    sheet.setAttribute("data-host-surface", "mobile-sheet");
    body = document.createElement("div");
    anchor = document.createElement("button");
    body.append(anchor);
    sheet.append(body);
    host = document.createElement("div");
    document.body.append(sheet, host);
    anchorTop = 300;
    body.getBoundingClientRect = () => rect(100, 700, 0, 390);
    anchor.getBoundingClientRect = () => rect(anchorTop, 30);
    onClose = vi.fn<() => void>();
    root = createRoot(host);
    act(() => {
      root.render(createElement(MemberPicker, {
        anchor,
        candidates: [{ id: "a", name: "Alpha", avatar: null }],
        searchPlaceholder: "Search",
        emptyText: "None",
        listLabel: "Members",
        onPick: () => {},
        onClose,
      }));
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    sheet.remove();
    host.remove();
  });

  const picker = () => document.querySelector<HTMLElement>(".taskforce-picker")!;
  const scroll = (target: EventTarget) => act(() => { target.dispatchEvent(new Event("scroll")); });

  it("follows the trigger while the sheet body scrolls", () => {
    expect(picker().style.top).toBe("338px");
    anchorTop = 200;
    scroll(body);
    expect(onClose).not.toHaveBeenCalled();
    expect(picker().style.top).toBe("238px");
  });

  it("closes once the trigger scrolls out of the sheet body", () => {
    anchorTop = 60;
    scroll(body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still closes on scrolls outside the sheet", () => {
    scroll(document);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("omits group presets by default and picks remaining members when optional groups are supplied", () => {
    expect(document.querySelector('[data-testid="taskforce-picker-groups"]')).toBeNull();
    const onPickGroup = vi.fn<(ids: readonly string[]) => void>();
    act(() => {
      root.render(createElement(MemberPicker, {
        anchor,
        candidates: [
          { id: "a", name: "Alpha", avatar: null },
          { id: "b", name: "Beta", avatar: null },
        ],
        searchPlaceholder: "Search",
        emptyText: "None",
        listLabel: "Members",
        groups: [{ id: "g1", label: "shared-kit", memberIds: ["a", "b", "already-picked"] }],
        groupsLabel: "Shared districts",
        onPick: () => {},
        onPickGroup,
        onClose,
      }));
    });
    const groupBtn = document.querySelector<HTMLButtonElement>('[data-testid="taskforce-picker-group-btn"]');
    expect(groupBtn).not.toBeNull();
    act(() => { groupBtn!.click(); });
    expect(onPickGroup).toHaveBeenCalledWith(["a", "b"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
