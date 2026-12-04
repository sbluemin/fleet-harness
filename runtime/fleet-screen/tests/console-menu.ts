import { act } from "react";

/** Open the sidebar app menu (Archive · Help · Settings) the way a person does. */
export function openConsoleMenu(root: HTMLElement): HTMLElement {
  const trigger = root.querySelector<HTMLButtonElement>('.conversation-dock button[aria-haspopup="menu"]');
  if (!trigger) throw new Error("Sidebar app menu is missing");
  if (trigger.getAttribute("aria-expanded") !== "true") act(() => trigger.click());
  const menu = root.querySelector<HTMLElement>('.conversation-dock [role="menu"]');
  if (!menu) throw new Error("Sidebar app menu did not open");
  return menu;
}

interface ScreenServers {
  readonly all: { get(): readonly { readonly id: string; readonly connection: { readonly label: { get(): string } } }[] };
  select(id: string): void;
}

/**
 * The app menu no longer lists consoles, so switch-contract tests reach the mounted screen's own
 * `runtime.servers` — the same `select` every surviving product switch path (commodore row jump,
 * Remote Access Open, mobile console list) ends in — by walking up from a rendered node to the
 * `ScreenRuntimeProvider` value. Nothing here changes product code.
 */
function mountedServers(root: HTMLElement): ScreenServers {
  const node = root.querySelector(".conversation-dock") ?? root.querySelector("*");
  if (!node) throw new Error("Screen is not mounted");
  const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
  let fiber = fiberKey ? (node as unknown as Record<string, unknown>)[fiberKey] as { return: unknown; memoizedProps?: { value?: unknown } } | null : null;
  while (fiber) {
    const value = fiber.memoizedProps?.value as { servers?: Partial<ScreenServers>; slots?: unknown } | undefined;
    if (value?.slots && typeof value.servers?.select === "function" && typeof value.servers.all?.get === "function") return value.servers as ScreenServers;
    fiber = fiber.return as typeof fiber;
  }
  throw new Error("Screen runtime is not reachable from the mounted tree");
}

export interface ConsoleSwitch {
  click(): void;
}

/**
 * A console destination: the stopped-screen switcher when it is on screen, otherwise the mounted runtime's
 * `servers.select` for the console with that id or label.
 */
export function consoleSwitchButton(root: HTMLElement, target: { id: string } | { label: string }): ConsoleSwitch {
  const match = (button: HTMLButtonElement): boolean => "id" in target
    ? button.closest<HTMLElement>("[data-server-id]")?.dataset.serverId === target.id
    : !!button.textContent?.includes(target.label);
  const stopped = [...root.querySelectorAll<HTMLButtonElement>(".screen-status-switch-btn")].find(match);
  if (stopped) return stopped;
  const servers = mountedServers(root);
  const store = servers.all.get().find((item) => "id" in target ? item.id === target.id : item.connection.label.get().includes(target.label));
  if (!store) throw new Error(`No console destination for ${JSON.stringify(target)}`);
  return { click: () => servers.select(store.id) };
}
