// Bundled fonts matching `DESKTOP_BUNDLED_FONTS` (available immediately inside `fleet-desktop://app`).
import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";

// Import Desktop base slot styles before `@fleet-console/screen` so shared `theme.css` / `layout.css`
// remain authoritative for `html`, `body`, and `#app`.
import "./base.css";
// Match Electron's `index.html` CSS cascade order, where `fleet-desktop` imported
// `@fleet-console/ui/mongle-avatar.css` in a chunk after `fleet-screen`'s shared/feature CSS
// so `.mongle-avatar { width: var(--mongle-size) }` beats bare (0,1,0) size defaults like
// `.objectives-avatar { width: 20px }` without affecting `companion-chat.html`.
import "@fleet-console/ui/mongle-avatar.css";

import { mountScreen } from "@fleet-console/screen";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

import { resolveDesktopBridge } from "./bridge-client.js";
import { RuntimeUiHost } from "./runtime-ui/index.js";
import { installAppOriginFetch, isWkWebView } from "./slots/app-fetch.js";
import type { ScreenHandle } from "./slots/contract.js";
import { setDesktopExternalOpener } from "./slots/external-open.js";
import { createDesktopScreenSlots } from "./slots/index.js";
import { installUserFonts } from "./slots/user-fonts.js";
import { installWindowDragRegion } from "./slots/window-drag.js";
import { installWkClipboardFallback } from "./slots/wk-clipboard.js";
import { installWkDocumentHelpers } from "./slots/wk-document.js";

function bootDesktopScreen(): void {
  const wk = isWkWebView();
  if (wk) {
    installAppOriginFetch();
    installUserFonts();
  }
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Desktop screen mount root #app is missing.");
  }

  const resolved = resolveDesktopBridge();
  if (wk) {
    installWkClipboardFallback((input) => resolved.bridge.shell.clipboardWrite(input));
  }
  const slotsHandle = createDesktopScreenSlots(resolved.bridge);
  slotsHandle.retireLegacyStorageKeys();
  setDesktopExternalOpener((url) => slotsHandle.slots.shell.openExternal(url));
  const disposeWkDocument = wk ? installWkDocumentHelpers() : () => {};
  const disposeWindowDrag = wk
    ? installWindowDragRegion({
      startDrag: () => { void resolved.bridge.shell.windowStartDrag().catch(() => {}); },
      toggleMaximize: () => { void resolved.bridge.shell.windowToggleMaximize().catch(() => {}); },
    })
    : () => {};

  // Mount Desktop's runtime-owned management dialogs (`openAddManaged`, `openDetails`)
  // in their own sibling React root rendering into `slots.popups` (`hold()`).
  const runtimeUiMount = document.createElement("div");
  runtimeUiMount.dataset.fleetRuntimeUiHost = "true";
  document.body.appendChild(runtimeUiMount);
  const runtimeUiRoot = createRoot(runtimeUiMount);
  runtimeUiRoot.render(
    createElement(RuntimeUiHost, {
      bridge: resolved.bridge,
      popups: slotsHandle.slots.popups,
      controller: slotsHandle.runtimeUi,
      screenRoot: rootEl,
    }),
  );

  const isDiagnosticMode = new URLSearchParams(window.location.search).get("diagnostic") === "1";
  let screenHandle: ScreenHandle | null = null;
  let tornDown = false;

  if (isDiagnosticMode) {
    void import("./diagnostic/diagnostic-app.js").then(({ createDiagnosticMountScreen }) => {
      if (tornDown) return;
      screenHandle = createDiagnosticMountScreen(resolved)(rootEl, slotsHandle.slots);
    });
  } else {
    screenHandle = mountScreen(rootEl, slotsHandle.slots);
  }

  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    disposeWkDocument();
    disposeWindowDrag();
    setDesktopExternalOpener(null);
    screenHandle?.unmount();
    screenHandle = null;
    runtimeUiRoot.unmount();
    runtimeUiMount.remove();
    slotsHandle.dispose();
  };

  window.addEventListener("pagehide", teardown, { once: true });
}

bootDesktopScreen();
