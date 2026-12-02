// Bundled fonts matching `DESKTOP_BUNDLED_FONTS` (available immediately inside `fleet-desktop://app`).
import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";

import "@fleet-console/screen/theme.css";
import "./base.css";

import { resolveDesktopBridge } from "./bridge-client.js";
import { createDiagnosticMountScreen } from "./diagnostic/diagnostic-app.js";
import type { MountScreen } from "./slots/contract.js";
import { createDesktopScreenSlots } from "./slots/index.js";

function bootDesktopScreen(): void {
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Desktop screen mount root #app is missing.");
  }

  const resolved = resolveDesktopBridge();
  const slotsHandle = createDesktopScreenSlots(resolved.bridge);
  slotsHandle.retireLegacyStorageKeys();

  // Single-line swap point: replace with `mountScreen` imported from `@fleet-console/screen`
  // once the shared screen package is available in the buildable baseline.
  const mountActiveScreen: MountScreen = createDiagnosticMountScreen(resolved);
  const screenHandle = mountActiveScreen(rootEl, slotsHandle.slots);

  let tornDown = false;
  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    screenHandle.unmount();
    slotsHandle.dispose();
  };

  window.addEventListener("pagehide", teardown, { once: true });
}

bootDesktopScreen();
