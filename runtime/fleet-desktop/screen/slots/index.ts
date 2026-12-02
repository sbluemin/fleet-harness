import type { DesktopBridgeClient } from "../bridge-client.js";
import type { OpenedSocket, ScreenSlots, ServerConnection } from "./contract.js";
import { createConnectionSlot, type ConnectionSlotOptions } from "./connections.js";
import { createFontSlot, type FontSlotOptions } from "./fonts.js";
import { createPageSlot, type PageSlotOptions } from "./pages.js";
import { createPopupLayerSlot, type PopupLayerSlotOptions } from "./popups.js";
import { createShellSlot, type ShellSlotOptions } from "./shell.js";
import { createUpdateSlot } from "./updates.js";

// Re-export slot types referenced by the verbatim temporary copy `screen/.connection-contract/transport.ts`
// (`import type { OpenedSocket, ServerConnection } from "../slots/index.js"`).
export type { OpenedSocket, ServerConnection };

export interface DesktopScreenSlotsOptions {
  readonly connections?: ConnectionSlotOptions;
  readonly shell?: ShellSlotOptions;
  readonly popups?: PopupLayerSlotOptions;
  readonly pages?: PageSlotOptions;
  readonly fonts?: FontSlotOptions;
}

export interface DesktopScreenSlotsHandle {
  readonly slots: ScreenSlots;
  readonly retireLegacyStorageKeys: () => void;
  readonly dispose: () => void;
}

export function createDesktopScreenSlots(
  bridge: DesktopBridgeClient,
  options: DesktopScreenSlotsOptions = {},
): DesktopScreenSlotsHandle {
  const connections = createConnectionSlot(bridge, options.connections);
  const shell = createShellSlot(bridge, options.shell);
  const popups = createPopupLayerSlot(bridge, options.popups);
  const pages = createPageSlot(bridge, { popups: popups.slot, ...options.pages });
  const fonts = createFontSlot(bridge, options.fonts);
  const updates = createUpdateSlot(bridge);

  const slots: ScreenSlots = {
    connections: connections.slot,
    shell: shell.slot,
    popups: popups.slot,
    pages: pages.slot,
    fonts: fonts.slot,
    updates: updates.slot,
  };

  return {
    slots,
    retireLegacyStorageKeys: shell.retireLegacyKeys,
    dispose() {
      updates.dispose();
      fonts.dispose();
      pages.dispose();
      popups.dispose();
      shell.dispose();
      connections.dispose();
    },
  };
}
