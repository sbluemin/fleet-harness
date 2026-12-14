import { useEffect, useRef, useState } from "react";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getScreenStorage } from "../../runtime/screen-runtime.js";
import { requestDesktopShellUpdate, useDesktopShellUpdate, type DesktopShellUpdate } from "../../integration/desktop-shell-update.js";
import { useDesktopHomeOrigin } from "../../integration/desktop-shell.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { openWhatsNew } from "../../integration/store.js";
import { getServerUpdateStore, useUpdateProgress } from "../../../../../features/updates/client/update-progress-store.js";
import { useConsoleUpdateAction } from "./console-update-action.js";

export function useUpdateSignals(reloadToken: number, available: boolean) {
  const shell = useDesktopHomeOrigin(reloadToken);
  const shellUpdate = useDesktopShellUpdate(reloadToken);
  return { shell, shellUpdate, updateReady: available || shellUpdate.stage !== "idle" };
}

export function ConsoleUpdateNotice({ suppressed, onEscape }: { suppressed: boolean; onEscape: () => void }) {
  const store = useOptionalActiveServerStore();
  const state = useConsoleState();
  const { shellUpdate } = useUpdateSignals(0, state.updateAvailable);
  const update = useUpdateProgress(store);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const storage = getScreenStorage();
  const device = storage.boundedMap(storage.device, "fleet-console.update-notices", 32);
  const candidate = `${state.updateServerId}:${state.latestVersion}`;
  const app = shellUpdate.version ?? shellUpdate.stage;
  const visible = (token: string) => !dismissed.includes(token) && device.get(token) !== "dismissed";
  const consoleKey = `console:${store?.id}:${candidate}`;
  const appKey = `desktop:${app}`;
  const showConsole = !!store && !update.watching && !update.minimized
    && (update.error || update.outcome === "failed" || state.updateAvailable && visible(consoleKey));
  const showDesktop = shellUpdate.stage !== "idle" && visible(appKey);
  if (suppressed || (!showConsole && !showDesktop)) return null;
  const dismiss = (key: string) => {
    if (key === consoleKey && store) getServerUpdateStore(store).dismiss();
    setDismissed((prev) => [...prev, key]);
    device.set(key, "dismissed");
  };
  return <div className="command-band-update-bubble" role="status" aria-live="polite">
    {showConsole && store ? <UpdateNoticeBubble key={store.id} store={store} onDismiss={() => dismiss(consoleKey)} onEscape={onEscape} /> : null}
    {showDesktop ? <DesktopNotice update={shellUpdate} onDismiss={() => dismiss(appKey)} onEscape={onEscape} /> : null}
  </div>;
}

interface NoticeProps { onDismiss: () => void; onEscape: () => void }
function Notice({ title, detail, onDismiss, onEscape, children }: NoticeProps & { title: string; detail: string; children: React.ReactNode }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Node)) return;
      if (!root.current?.contains(event.target) && event.target !== root.current?.parentElement?.parentElement?.querySelector("button")) return;
      event.preventDefault();
      onDismiss();
      onEscape();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [onDismiss, onEscape]);
  return <div ref={root}>
    <div className="command-band-update-bubble-head">
      <span className="command-band-update-bubble-title">{title}</span>
      <button type="button" className="command-band-update-bubble-close" onClick={onDismiss} aria-label={t("chrome.toast.dismissNotification")}>×</button>
    </div>
    <p className="command-band-update-bubble-detail">{detail}</p>
    <div className="command-band-update-bubble-row">{children}</div>
  </div>;
}

export function UpdateNoticeBubble({ store, ...props }: NoticeProps & { store: ServerStore }) {
  const t = useT();
  const action = useConsoleUpdateAction(store);
  return <Notice {...props} title={action.profile.title} detail={`${action.versions} · ${action.detail}`}>
    <button type="button" className="command-band-update-bubble-link" onClick={action.armed ? action.cancel : () => openWhatsNew()}>
      {t(action.armed ? "common.cancel" : "chrome.updateNotice.releaseNotes")}
    </button>
    <button type="button" className="command-band-update-bubble-action" disabled={action.disabled} onClick={action.apply}>{action.label}</button>
  </Notice>;
}

function DesktopNotice({ update, ...props }: NoticeProps & { update: DesktopShellUpdate }) {
  const t = useT();
  const { stage, version } = update;
  const [failed, setFailed] = useState(false);
  const title = stage === "error" ? t("chrome.updateNotice.desktopFailed") : t(stage === "downloading" ? "chrome.updateNotice.desktopDownloading"
    : stage === "ready" ? "chrome.updateNotice.desktopReady" : "chrome.updateNotice.desktopAvailable", { version: version ?? "" });
  const detail = t(failed || stage === "error" ? "chrome.updateNotice.desktopFailedDetail" : stage === "downloading" ? "chrome.updateNotice.keepWorking" : "chrome.updateNotice.desktopOnlyThisMachine");
  return <Notice {...props} title={title} detail={detail}>
    {stage === "downloading" ? <span className="command-band-update-bubble-progress" aria-hidden="true"><span style={{ transform: `scaleX(${(update.percent ?? 0) / 100})` }} /></span>
      : <button type="button" className="command-band-update-bubble-action" onClick={() => void requestDesktopShellUpdate(stage === "ready" ? "restart" : "download").then(ok => setFailed(!ok))}>
        {t(stage === "ready" ? "chrome.updateNotice.restart" : stage === "error" ? "common.retry" : "chrome.updateNotice.update")}
      </button>}
  </Notice>;
}
