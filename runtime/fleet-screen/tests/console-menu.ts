import { act } from "react";

/** Exercise the same two clicks as a person: open the app menu, then choose a console. */
export function openConsoleMenu(root: HTMLElement): HTMLElement {
  const trigger = root.querySelector<HTMLButtonElement>('.conversation-dock button[aria-haspopup="menu"]');
  if (!trigger) throw new Error("Sidebar app menu is missing");
  if (trigger.getAttribute("aria-expanded") !== "true") act(() => trigger.click());
  const menu = root.querySelector<HTMLElement>('.conversation-dock [role="menu"]');
  if (!menu) throw new Error("Sidebar app menu did not open");
  return menu;
}

export function consoleSwitchButton(root: HTMLElement, target: { id: string } | { label: string }): HTMLButtonElement {
  const match = (button: HTMLButtonElement): boolean => "id" in target
    ? (button.dataset.serverSwitch ?? button.closest<HTMLElement>("[data-server-id]")?.dataset.serverId) === target.id
    : !!button.textContent?.includes(target.label);
  const stopped = [...root.querySelectorAll<HTMLButtonElement>(".screen-status-switch-btn")].find(match);
  if (stopped) return stopped;
  const row = [...openConsoleMenu(root).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(match);
  if (!row) throw new Error(`No console destination for ${JSON.stringify(target)}`);
  return row;
}
