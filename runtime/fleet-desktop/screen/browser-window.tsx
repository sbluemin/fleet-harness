// Bundled fonts required by `@fleet-console/screen/theme.css` (lane-design.md §9:
// theme.css defines @font-face / tokens only, without bundling font files).
import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource-variable/jetbrains-mono";

import "@fleet-console/screen/theme.css";
import "./base.css";
import "./browser-window.css";

import {
  mountDetachedBrowserWindow,
  resolveDetachedBrowserWindowBridge,
} from "./browser-window-entry.js";

function bootDetachedBrowserWindow(): void {
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Detached browser window mount root #app is missing.");
  }

  const resolved = resolveDetachedBrowserWindowBridge();
  const handle = mountDetachedBrowserWindow(rootEl, resolved.bridge);

  window.addEventListener(
    "pagehide",
    () => {
      handle.unmount();
    },
    { once: true },
  );
}

bootDetachedBrowserWindow();
