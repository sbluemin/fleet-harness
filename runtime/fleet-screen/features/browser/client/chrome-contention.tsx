import { useEffect, useState } from "react";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getT } from "./i18n.js";

export function isChromeContention(code?: string): code is "tab_in_use" | "chrome_shared_in_use" {
  return code === "chrome_shared_in_use" || code === "tab_in_use";
}

type State = "offer" | "waiting" | "returned" | "desktop" | "checking" | "expired" | "failed";

export function ChromeContention({ language, code, scope, at }: {
  language: "en" | "ko" | undefined;
  code: string;
  scope: string;
  at: number | null;
}) {
  const server = useOptionalActiveServerStore();
  const shared = code === "chrome_shared_in_use";
  const [state, setState] = useState<State>("checking");
  const t = getT(language);
  useEffect(() => {
    if (!shared || (state !== "checking" && state !== "waiting")) return;
    if (!server || !at) { setState("desktop"); return; }
    const remaining = at + 600_000 - Date.now();
    if (remaining <= 0) { setState("expired"); return; }
    const controller = new AbortController();
    const query = new URLSearchParams({ scope, at: String(Math.floor(at)) });
    let timer: ReturnType<typeof setTimeout>;
    const deadline = setTimeout(() => { controller.abort(); setState("expired"); }, remaining);
    const check = async () => {
      try {
        const response = await server.request("/api/v1/browser/chrome/shared-notice?" + query, {
          signal: controller.signal, cache: "no-store",
        });
        if (controller.signal.aborted) return;
        if ([401, 403, 404].includes(response.status)) { setState("desktop"); return; }
        if (response.status === 410) { setState("expired"); return; }
        if (!response.ok) { setState("failed"); return; }
        const { available } = await response.json();
        if (controller.signal.aborted) return;
        if (available === true) setState("returned");
        else if (available !== false) setState("failed");
        else if (state === "checking") setState("offer");
        else timer = setTimeout(check, 2000);
      } catch {
        if (!controller.signal.aborted) setState("failed");
      }
    };
    void check();
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(deadline); };
  }, [shared, state, scope, at, server]);

  const label = !shared ? "tab" : state === "checking" ? "offer" : state;
  return (
    <div className="group-chat-line group-chat-note fc-chrome-recovery-note" role="status">
      <span className="group-chat-note-text">{t(`terminal.browser.chrome.notice.${label}`)}</span>
      {shared && server && at != null && (state === "offer" || state === "waiting" || state === "failed") &&
        <button type="button" className="fc-chrome-recovery-link" onClick={() => setState(state === "waiting" ? "offer" : "waiting")}>
          {t(state === "waiting" ? "terminal.browser.chrome.notice.cancel" : "terminal.browser.chrome.notice.subscribe")}
        </button>}
    </div>
  );
}
