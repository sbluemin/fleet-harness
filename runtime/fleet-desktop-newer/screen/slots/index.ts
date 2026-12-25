import type { DesktopBridgeClient } from "../bridge-client.js";
import { createRuntimeUiController, type RuntimeUiController } from "../runtime-ui/index.js";
import type { ScreenSlots } from "./contract.js";
import { createConnectionSlot, type ConnectionSlotOptions } from "./connections.js";
import { createFontSlot, type DeviceFontsPermissionState, type FontSlotOptions } from "./fonts.js";
import { createPageSlot, type PageSlotOptions } from "./pages.js";
import { createPopupLayerSlot, type PopupLayerSlotOptions } from "./popups.js";
import { createShellSlot, type ShellSlotOptions } from "./shell.js";
import { createUpdateSlot } from "./updates.js";
import type { SlotValue } from "./contract.js";

export interface DesktopScreenSlotsOptions {
  readonly connections?: ConnectionSlotOptions;
  readonly shell?: ShellSlotOptions;
  readonly popups?: PopupLayerSlotOptions;
  readonly pages?: PageSlotOptions;
  readonly fonts?: FontSlotOptions;
  readonly runtimeUi?: RuntimeUiController;
}

export interface DesktopScreenSlotsHandle {
  readonly slots: ScreenSlots;
  readonly runtimeUi: RuntimeUiController;
  readonly deviceFontsPermission: SlotValue<DeviceFontsPermissionState>;
  readonly retireLegacyStorageKeys: () => void;
  readonly dispose: () => void;
}

export function createDesktopScreenSlots(
  bridge: DesktopBridgeClient,
  options: DesktopScreenSlotsOptions = {},
): DesktopScreenSlotsHandle {
  const runtimeUi = options.runtimeUi ?? createRuntimeUiController(bridge.bootstrap.locale);
  const connections = createConnectionSlot(bridge, options.connections);
  const shell = createShellSlot(bridge, {
    ...options.shell,
    onOpenAddManaged(openOptions) {
      runtimeUi.openAddManaged(openOptions);
      options.shell?.onOpenAddManaged?.(openOptions);
    },
    onOpenManagedDetails(target) {
      runtimeUi.openDetails(target);
      options.shell?.onOpenManagedDetails?.(target);
    },
    onSetLocale(locale) {
      runtimeUi.setLocale(locale);
      connections.setLocale(locale);
      options.shell?.onSetLocale?.(locale);
    },
  });
  const popups = createPopupLayerSlot(bridge, options.popups);
  const pages = createPageSlot(bridge, { popups: popups.slot, chromePool: popups.chromePool, ...options.pages });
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
    runtimeUi,
    deviceFontsPermission: fonts.deviceFonts,
    retireLegacyStorageKeys: shell.retireLegacyKeys,
    dispose() {
      runtimeUi.close();
      updates.dispose();
      fonts.dispose();
      pages.dispose();
      popups.dispose();
      shell.dispose();
      connections.dispose();
    },
  };
}
