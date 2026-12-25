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
import { installAppOriginFetch } from "./slots/app-fetch.js";

function bootCompanionChat(): void {
  installAppOriginFetch();
  const rootEl = document.getElementById("app");
  if (!rootEl) {
    throw new Error("Companion chat mount root #app is missing.");
  }

  const resolved = resolveCompanionChatBridge();
  const handle = mountDesktopCompanionChat(rootEl, resolved.bridge);

  window.addEventListener(
    "pagehide",
    () => {
      handle.unmount();
    },
    { once: true },
  );
}

bootCompanionChat();
