import { act } from "react";
import type { ScreenTestMount } from "../core/client/src/app/mount-screen.js";

/** Open the sidebar app menu (Archive · Help · Settings) the way a person does. */
export function openConsoleMenu(root: HTMLElement): HTMLElement {
  const trigger = root.querySelector<HTMLButtonElement>('.conversation-dock button[aria-haspopup="menu"]');
  if (!trigger) throw new Error("Sidebar app menu is missing");
  if (trigger.getAttribute("aria-expanded") !== "true") act(() => trigger.click());
  const menu = root.querySelector<HTMLElement>('.conversation-dock [role="menu"]');
  if (!menu) throw new Error("Sidebar app menu did not open");
  return menu;
}

/** The console of a test mount with that id or (part of its) label. */
export function consoleId(mount: ScreenTestMount | null, target: { id: string } | { label: string }): string {
  if (!mount) throw new Error("Screen is not mounted with mountScreenForTest");
  const store = mount.servers.all.get().find((item) => "id" in target ? item.id === target.id : item.connection.label.get().includes(target.label));
  if (!store) throw new Error(`No console for ${JSON.stringify(target)}`);
  return store.id;
}

/**
 * Switch-contract fixtures select the active console through the mount's own server registry, the runtime call
 * every product switch path ends in. Tests of the switching UI itself click the real control (a commodore row,
 * the stopped-screen switcher, the mobile console list) instead.
 */
export function selectConsole(mount: ScreenTestMount | null, target: { id: string } | { label: string }): void {
  const id = consoleId(mount, target);
  act(() => mount!.servers.select(id));
}
