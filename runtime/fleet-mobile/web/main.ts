import type { MountScreen, OpenedSocket, ScreenHandle, ScreenSlots } from "@fleet-console/screen/slots";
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
    kind: "terminal" | "chat",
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
 * Mount the shared screen into [root] with the mobile slots once `mountScreen` is wired in.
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

/**
 * Document boot entry (mobile-internal-spec v1.1 §4.1 / §7).
 * Once `@fleet-console/screen` exports `mountScreen` (handoff 7), pass it here so the shared screen
 * mounts into `#root` and calls `slots.shell.signalReady()`. Until then, when executed inside a
 * WebView document with `#root`, initializes the mobile runtime and signals `ready` once.
 */
export function bootMobileDocument(mountScreen?: MountScreen): ScreenHandle | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const root = document.getElementById("root") ?? document.body;
  if (!root) return null;
  if (mountScreen) {
    return mountMobileConsole(root, mountScreen);
  }
  const runtime = createMobileEntryRuntime();
  runtime.slots.shell.signalReady?.();
  return {
    unmount(): void {
      runtime.dispose();
    },
  };
}

// Auto-boot only when loaded as the embedded WebView document (skipped in Node/Vitest imports).
if (typeof window !== "undefined" && typeof document !== "undefined" && document.getElementById("root") !== null) {
  bootMobileDocument();
}
