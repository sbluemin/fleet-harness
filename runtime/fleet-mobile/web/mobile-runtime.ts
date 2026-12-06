import type { MountScreen, OpenedSocket, ScreenHandle, ScreenSlots, SocketKind } from "@fleet-console/screen/slots";
import type { MobileBridgeWindow } from "./bridge.js";
import type { MobileSocketPrimitives } from "./mobile-transport.js";
import { createMobileServerRuntime, type MobileServerRuntime } from "./server-runtime.js";
import { createMobileShellSlots, type MobileShellSlotsBundle } from "./shell-slot.js";

export * from "./bridge.js";
export * from "./device-storage.js";
export * from "./mobile-transport.js";
export * from "./multiplexed-events.js";
export * from "./server-runtime.js";
export * from "./shell-slot.js";
export * from "./slot-value.js";

export interface MobileEntryRuntime {
  readonly slots: ScreenSlots;
  readonly shellBundle: MobileShellSlotsBundle;
  readonly serverRuntime: MobileServerRuntime;
  dispose(): void;
}

export interface CreateMobileEntryRuntimeOptions {
  readonly win?: MobileBridgeWindow;
  readonly doc?: Document | null;
  readonly popupRoot?: HTMLElement | null;
  readonly bundledFonts?: readonly string[];
  readonly openSocket?: (
    primitives: MobileSocketPrimitives,
    kind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ) => Promise<OpenedSocket>;
}

/**
 * Assemble the complete mobile `ScreenSlots` object ready for `mountScreen(root, slots)`.
 */
export function createMobileEntryRuntime(
  options: CreateMobileEntryRuntimeOptions = {},
): MobileEntryRuntime {
  const shellBundle = createMobileShellSlots({
    ...(options.win ? { win: options.win } : {}),
    ...(options.doc !== undefined ? { doc: options.doc } : {}),
    ...(options.popupRoot !== undefined ? { popupRoot: options.popupRoot } : {}),
    ...(options.bundledFonts ? { bundledFonts: options.bundledFonts } : {}),
  });

  const serverRuntime = createMobileServerRuntime({
    ...(options.win ? { win: options.win } : {}),
    storage: shellBundle.storage,
    ...(options.openSocket ? { openSocket: options.openSocket } : {}),
  });

  const slots: ScreenSlots = {
    connections: serverRuntime.connectionSlot,
    shell: shellBundle.shell,
    popups: shellBundle.popups,
    pages: shellBundle.pages,
    fonts: shellBundle.fonts,
    updates: shellBundle.updates,
  };

  return {
    slots,
    shellBundle,
    serverRuntime,
    dispose(): void {
      serverRuntime.dispose();
      shellBundle.dispose();
    },
  };
}

/**
 * Mount the shared `@fleet-console/screen` tree into `root` using mobile slots.
 */
export function mountMobileConsole(
  root: HTMLElement,
  mountScreen: MountScreen,
  options: CreateMobileEntryRuntimeOptions = {},
): ScreenHandle {
  const runtime = createMobileEntryRuntime(options);
  const screenHandle = mountScreen(root, runtime.slots);
  return {
    unmount(): void {
      try {
        screenHandle.unmount();
      } finally {
        runtime.dispose();
      }
    },
  };
}
