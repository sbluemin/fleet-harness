import { act } from "react";
import { expect } from "vitest";

/** Exercise the same detail → conversation → detail → originating row path on both panels. */
export function expectObjectivePanelReturn(sheet: HTMLElement, rowSelector: string) {
  const panel = sheet.closest<HTMLElement>("[data-objective-panel]")!;
  const toggle = sheet.querySelector<HTMLButtonElement>("button.command-board-chat-toggle[aria-controls]")!;
  act(() => { toggle.click(); });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const conversation = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(conversation.closest("[inert]")).toBeNull();
  act(() => { conversation.querySelector<HTMLButtonElement>("button.command-board-chat-toggle")!.click(); });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(conversation.closest("[inert]")).not.toBeNull();
  act(() => { sheet.querySelector<HTMLButtonElement>("[data-detail-back]")!.click(); });
  const row = panel.querySelector<HTMLButtonElement>(rowSelector);
  expect(row).not.toBeNull();
  expect(row?.matches(":focus"), "focus returns to the originating objective").toBe(true);
}
