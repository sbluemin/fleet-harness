// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { bindViewModeLayoutPolicy } from "../../../../core/client/src/integration/view-mode-store.js";
import { MemberPicker } from "./member-picker.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("omits group presets by default and picks only remaining members from a shared district", () => {
  // jsdom does not provide scrolling; the picker scrolls the active option into view.
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: () => {}, configurable: true });
  const anchor = document.createElement("button");
  const host = document.createElement("div");
  document.body.append(anchor, host);
  const root = createRoot(host);
  const restore = bindViewModeLayoutPolicy("compact");
  const onClose = vi.fn();
  const onPickGroup = vi.fn<(ids: readonly string[]) => void>();
  const props = {
    anchor,
    candidates: [{ id: "a", name: "Alpha", avatar: null }, { id: "b", name: "Beta", avatar: null }],
    searchPlaceholder: "Search",
    emptyText: "None",
    listLabel: "Members",
    onPick: () => {},
    onClose,
  };
  try {
    act(() => root.render(createElement(MemberPicker, props)));
    expect(document.querySelector('[data-testid="taskforce-picker-groups"]')).toBeNull();
    // Opening the phone keyboard to search must still let the user select members.
    act(() => {
      document.querySelector<HTMLInputElement>('[role="combobox"]')!.focus();
      window.dispatchEvent(new Event("resize"));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => root.render(createElement(MemberPicker, {
      ...props,
      groups: [{ id: "g1", label: "shared-kit", memberIds: ["a", "b", "already-picked"] }],
      groupsLabel: "Shared districts",
      onPickGroup,
    })));
    const groupBtn = document.querySelector<HTMLButtonElement>('[data-testid="taskforce-picker-group-btn"]');
    expect(groupBtn).not.toBeNull();
    act(() => groupBtn!.click());
    expect(onPickGroup).toHaveBeenCalledWith(["a", "b"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    restore();
    anchor.remove();
    host.remove();
    if (originalScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});
