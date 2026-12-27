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

import "./companion-chat.css";
import { createDesktopWindowHost } from "./window-host.js";
import { mountScreen } from "@fleet-console/screen";
import { createElement } from "react";
import { createRoot } from "react-dom/client";

import { resolveDesktopBridge } from "./bridge-client.js";
import { RuntimeUiHost } from "./runtime-ui/index.js";
import type { ScreenHandle } from "./slots/contract.js";
import { createDesktopScreenSlots } from "./slots/index.js";

function bootDesktopScreen(): void {
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Desktop screen mount root #app is missing.");
  }

  const resolved = resolveDesktopBridge();
  const slotsHandle = createDesktopScreenSlots(resolved.bridge);
  slotsHandle.retireLegacyStorageKeys();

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
  let unbind: (() => void) | undefined;
  let tornDown = false;

  if (isDiagnosticMode) {
    void import("./diagnostic/diagnostic-app.js").then(({ createDiagnosticMountScreen }) => {
      if (tornDown) return;
      screenHandle = createDiagnosticMountScreen(resolved)(rootEl, slotsHandle.slots);
    });
  } else {
    const { bootstrap, companion, on } = resolved.bridge;
    const { host, bind } = createDesktopWindowHost({
      bootstrap: {
        ...bootstrap.companionChat,
        platform: bootstrap.platform,
        locale: bootstrap.locale,
        theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
      },
      companion,
      on,
      ...(resolved.bridge.getZoomFactor ? { getZoomFactor: resolved.bridge.getZoomFactor } : {}),
    }, slotsHandle.slots.connections);
    const handle = mountScreen(rootEl, slotsHandle.slots, host);
    screenHandle = handle;
    unbind = bind(handle);
  }

  const teardown = (): void => {
    if (tornDown) return;
    tornDown = true;
    unbind?.();
    screenHandle?.unmount();
    screenHandle = null;
    runtimeUiRoot.unmount();
    runtimeUiMount.remove();
    slotsHandle.dispose();
  };

  window.addEventListener("pagehide", teardown, { once: true });
}

bootDesktopScreen();
