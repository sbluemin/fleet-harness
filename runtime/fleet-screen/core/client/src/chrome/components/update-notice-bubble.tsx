import { useEffect, useRef, useState } from "react";
import { isUpdateId, isUpdateVersion } from "@fleet-console/protocol/features/updates/shared/contract";
import { useOptionalActiveServerStore, useOptionalScreenRuntime } from "../../runtime/screen-context.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getScreenStorage } from "../../runtime/screen-runtime.js";
import { requestDesktopShellUpdate, useDesktopShellUpdate, type DesktopShellUpdate } from "../../integration/desktop-shell-update.js";
import { useDesktopHomeOrigin } from "../../integration/desktop-shell.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { getServerConsoleState, openWhatsNew } from "../../integration/store.js";
import { getServerUpdateStore, useUpdateProgress } from "../../../../../features/updates/client/update-progress-store.js";
import { useFleetChromeUpdateNotice, type FleetChromeUpdateNotice } from "../../../../../features/browser/client/fleet-chrome-card.js";
import { openFleetChromeSettings } from "../../../../../features/browser/client/fleet-chrome-recovery.js";
import { usePluginUpdateNotice, type PluginUpdateNotice } from "../../../../../features/commodore/client/plugin-update-notice.js";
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
  const plugins = usePluginUpdateNotice(store);
  const chrome = useFleetChromeUpdateNotice(store);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const storage = getScreenStorage();
  const device = storage.boundedMap(storage.device, "fleet-console.update-notices", 32);
  const keyFor = (version: string | null) => `console:${store?.id}:${state.updateServerId}:${version}`;
  const app = shellUpdate.version ?? shellUpdate.stage;
  const visible = (token: string) => !dismissed.includes(token) && device.get(token) !== "dismissed";
  const consoleKey = keyFor(state.latestVersion);
  const appKey = `desktop:${app}`;
  const showConsole = !!store && !update.watching && !update.minimized
    && (update.error || update.outcome === "failed" || state.updateAvailable && visible(consoleKey));
  const showDesktop = shellUpdate.stage !== "idle" && visible(appKey);
  // 앱 업데이트가 먼저다 — 새 Desktop 이 새 플릿 크롬을 함께 싣는다. 나머지는 하나씩 보이고, 누른 것은 끝날 때까지 자리를 지킨다.
  const chromeKey = `fleet-chrome:${chrome.availableVersion}`;
  const appShown = showConsole || showDesktop;
  const showChrome = !appShown && chrome.visible && plugins.stage !== "updating" && (chrome.stage !== "ready" || visible(chromeKey));
  const showPlugins = !appShown && !showChrome && plugins.visible;
  if (suppressed || (!appShown && !showChrome && !showPlugins)) return null;
  const dismiss = (key: string) => {
    if (key === consoleKey && store) getServerUpdateStore(store).dismiss();
    setDismissed((prev) => [...prev, key]);
    device.set(key, "dismissed");
  };
  // 미뤘던 버전을 직접 설치했다가 실패한 뒤 다시 확인하면 그 후보의 동의 버튼도 다시 연다.
  const resumeOffer = () => {
    const key = keyFor(update.targetVersion ?? state.latestVersion);
    device.delete(key);
    setDismissed(prev => prev.filter(token => token !== key));
  };
  return <div className="command-band-update-bubble" role="status" aria-live="polite">
    {showConsole && store ? <UpdateNoticeBubble key={store.id} store={store} onRetry={resumeOffer} onDismiss={() => dismiss(consoleKey)} onEscape={onEscape} /> : null}
    {showDesktop ? <DesktopNotice update={shellUpdate} onDismiss={() => dismiss(appKey)} onEscape={onEscape} /> : null}
    {showChrome ? <FleetChromeNotice notice={chrome} onDismiss={() => dismiss(chromeKey)} onEscape={onEscape} /> : null}
    {showPlugins ? <PluginsNotice notice={plugins} onDismiss={plugins.dismiss} onEscape={onEscape} /> : null}
  </div>;
}

interface NoticeProps { onDismiss: () => void; onEscape: () => void }
function Notice({ title, detail, onDismiss, onEscape, children }: NoticeProps & { title: string; detail: React.ReactNode; children: React.ReactNode }) {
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

export function UpdateNoticeBubble({ store, onRetry, ...props }: NoticeProps & { store: ServerStore; onRetry?: () => void }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const action = useConsoleUpdateAction(store);
  const { active, managed, contract, version, targetVersion, policy, block, update } = action.profile;
  const controls = runtime?.slots.shell.managed;
  const offerId = policy?.offerId;
  const localWsl = active && runtime?.slots.shell.screenSource === "bundled" && controls && managed.isManaged
    && (store.connection.accessPath === "wsl" && policy?.installation === "desktop-wsl" || store.connection.accessPath === "ssh" && policy?.installation === "desktop-unknown");
  // 후보를 미리 보여 주되, 클릭 전에는 확인 요청도 보내지 않는다.
  if (localWsl && !block && !action.busy && !update.error && !update.outcome
    && managed.state?.management === "this-desktop" && managed.lifecycle === "running" && !managed.state.unverified
    && action.profile.access === "full" && contract && version === contract.server.version
    && policy.manager === "ready" && !policy.requiresHostRestartAck && !policy.operationId
    && isUpdateId(offerId) && isUpdateVersion(targetVersion) && version !== targetVersion) {
    const confirm = () => {
      if (runtime.servers.getActive() !== store || !controls.targets.get().includes(store.id)
        || controls.states.get().get(store.id) !== managed.state || store.connection.access.get() !== "full"
        || getServerConsoleState(store).updatePolicy !== policy) return;
      void getServerUpdateStore(store).requestConsoleUpdate({
        contract, offerId, targetVersion, requestId: crypto.randomUUID(), remoteAck: false,
      });
    };
    return <Notice {...props} title={action.profile.title} detail={<>
      Console {action.versions}
      <span className="wsl-update-warning">{t("chrome.updateNotice.wslImpact")}</span>
    </>}>
      <div className="wsl-update-actions">
        <button type="button" onClick={props.onDismiss}>{t("chrome.updateNotice.later")}</button>
        <button type="button" className="is-primary" onClick={confirm}>{t("chrome.target.apply")}</button>
      </div>
    </Notice>;
  }
  return <Notice {...props} title={action.profile.title} detail={`${action.versions} · ${action.detail}`}>
    <button type="button" className="command-band-update-bubble-link" onClick={action.armed ? action.cancel : () => openWhatsNew()}>
      {t(action.armed ? "common.cancel" : "chrome.updateNotice.releaseNotes")}
    </button>
    <button type="button" className="command-band-update-bubble-action" disabled={action.disabled}
      onClick={localWsl ? () => {
        if (update.outcome === "failed" || update.error) onRetry?.();
        void getServerUpdateStore(store).refresh(true);
      } : action.apply}>
      {localWsl && !action.busy ? t("screen.status.checkAgain") : action.label}
    </button>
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

function FleetChromeNotice({ notice, ...props }: NoticeProps & { notice: FleetChromeUpdateNotice }) {
  const t = useT();
  const failed = notice.stage === "failed";
  return <Notice {...props} title={failed ? t("chrome.updateNotice.fleetChromeFailed") : t("chrome.updateNotice.fleetChromeAvailable", { version: notice.availableVersion })}
    detail={`v${notice.version} → v${notice.availableVersion}`}>
    <button type="button" className="command-band-update-bubble-action" disabled={notice.stage === "updating"}
      onClick={failed ? () => openFleetChromeSettings(null) : notice.apply}>
      {t(failed ? "chrome.updateNotice.openSettings" : notice.stage === "updating" ? "chrome.updateNotice.updating" : "chrome.updateNotice.update")}
    </button>
  </Notice>;
}

const NAMED_PLUGINS = 2;

function PluginsNotice({ notice, ...props }: NoticeProps & { notice: PluginUpdateNotice }) {
  const t = useT();
  const { updates, stage } = notice;
  const head = updates.slice(0, NAMED_PLUGINS).map((update) => update.name).join(", ");
  const names = updates.length > NAMED_PLUGINS ? t("chrome.updateNotice.pluginsMore", { names: head, count: updates.length - NAMED_PLUGINS }) : head;
  const title = stage === "review" ? t("chrome.updateNotice.pluginsReview")
    : stage === "failed" ? t("chrome.updateNotice.pluginsFailed") : t("chrome.updateNotice.pluginsAvailable", { count: updates.length });
  const direct = stage === "ready" || stage === "updating";
  return <Notice {...props} title={title} detail={stage === "review" ? t("chrome.updateNotice.pluginsReviewDetail", { names }) : names}>
    {direct ? <button type="button" className="command-band-update-bubble-link" onClick={notice.open}>{t("chrome.updateNotice.pluginsOpen")}</button> : null}
    <button type="button" className="command-band-update-bubble-action" disabled={stage === "updating"} onClick={direct ? notice.apply : notice.open}>
      {t(stage === "review" ? "chrome.updateNotice.review" : stage === "failed" ? "chrome.updateNotice.pluginsOpen"
        : stage === "updating" ? "chrome.updateNotice.updating" : "chrome.updateNotice.update")}
    </button>
  </Notice>;
}
