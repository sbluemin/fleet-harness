import "@fleet-console/screen/fonts";
import { mountScreen } from "@fleet-console/screen";
import type { MountScreen, ScreenHandle } from "@fleet-console/screen/slots";
import {
  mountMobileConsole,
  type CreateMobileEntryRuntimeOptions,
} from "./mobile-runtime.js";

export * from "./mobile-runtime.js";

/**
 * Document boot entry (mobile-internal-spec v1.1 §4.1 / §7).
 * Mounts the shared `@fleet-console/screen` tree into `#app` (fallback `#root`) with the
 * assembled mobile slots; `mountScreen` calls `slots.shell.signalReady()` on first meaningful paint.
 */
export function bootMobileDocument(
  mount: MountScreen = mountScreen,
  options: CreateMobileEntryRuntimeOptions = {},
): ScreenHandle | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const root =
    document.getElementById("app") ??
    document.getElementById("root") ??
    document.body;
  if (!root) return null;
  return mountMobileConsole(root, mount, options);
}

// Auto-boot only when loaded as the embedded WebView document (skipped in Node/Vitest imports).
if (
  typeof window !== "undefined" &&
  typeof document !== "undefined" &&
  (document.getElementById("app") !== null || document.getElementById("root") !== null)
) {
  bootMobileDocument();
}
