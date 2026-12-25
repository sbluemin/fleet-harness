// Bundled fonts matching `DESKTOP_BUNDLED_FONTS` (available immediately inside `fleet-desktop://app`).
import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";

import "./base.css";
import "./companion-chat.css";

import {
  mountDesktopCompanionChat,
  resolveCompanionChatBridge,
} from "./companion-chat-entry.js";
import { installAppOriginFetch, isWkWebView } from "./slots/app-fetch.js";
import { installUserFonts } from "./slots/user-fonts.js";
import { installWindowDragRegion } from "./slots/window-drag.js";
import { installWkClipboardFallback } from "./slots/wk-clipboard.js";

function bootCompanionChat(): void {
  const wk = isWkWebView();
  if (wk) {
    installAppOriginFetch();
    installUserFonts();
  }
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Companion chat mount root #app is missing.");
  }

  const resolved = resolveCompanionChatBridge();
  const rawShell = (window.fleetDesktop as {
    readonly shell?: {
      readonly windowStartDrag?: () => Promise<unknown>;
      readonly clipboardWrite?: (input: { readonly text: string } | { readonly pngBytes: Uint8Array }) => Promise<{ readonly ok: boolean }>;
    };
  } | undefined)?.shell;
  if (wk && typeof rawShell?.clipboardWrite === "function") {
    installWkClipboardFallback((input) => rawShell.clipboardWrite!(input));
  }
  const disposeWindowDrag = wk && typeof rawShell?.windowStartDrag === "function"
    ? installWindowDragRegion({ startDrag: () => { void rawShell.windowStartDrag?.().catch(() => {}); } })
    : () => {};
  const handle = mountDesktopCompanionChat(rootEl, resolved.bridge);

  window.addEventListener(
    "pagehide",
    () => {
      disposeWindowDrag();
      handle.unmount();
    },
    { once: true },
  );
}

bootCompanionChat();
