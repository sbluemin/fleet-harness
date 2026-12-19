import { useEffect, useSyncExternalStore } from "react";
import { isFleetChromeStatus, type FleetChromeStatus } from "@fleet-console/protocol/desktop/fleet-chrome";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { SettingsGroup, SettingsItem } from "../../settings/client/preferences-context.js";
import { getT as getBrowserT } from "./i18n.js";

const STATUS_ENDPOINT = "/api/v1/browser/chrome/status";
const SETUP_ENDPOINT = "/api/v1/browser/chrome/setup";

type FleetChromeStoreState = {
  readonly status: FleetChromeStatus | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly unavailable: boolean;
  readonly setupMessage: "success" | "failed" | null;
};

const INITIAL_STATE: FleetChromeStoreState = {
  status: null,
  loading: false,
  busy: false,
  unavailable: false,
  setupMessage: null,
};

const listeners = new Set<() => void>();
let snapshot: FleetChromeStoreState = INITIAL_STATE;
let snapshotServerId: string | null = null;
let generation = 0;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => snapshot;
function publish(next: FleetChromeStoreState) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function resetFleetChromeForSwitch(): void {
  snapshotServerId = getActiveServer()?.id ?? null;
  ++generation;
  if (snapshot !== INITIAL_STATE) publish(INITIAL_STATE);
}

registerConnectionSwitchReset("browser:fleet-chrome", resetFleetChromeForSwitch);

function syncServerScope() {
  const activeServer = getActiveServer();
  const activeId = activeServer?.id ?? null;
  if (activeId !== snapshotServerId) resetFleetChromeForSwitch();
  return activeServer;
}

async function readChromeStatus(response: Response): Promise<FleetChromeStatus> {
  if (!response.ok) throw new Error(`fleet_chrome_http_${response.status}`);
  const data: unknown = await response.json();
  if (!isFleetChromeStatus(data)) throw new Error("fleet_chrome_invalid_status");
  return data;
}

export async function loadFleetChromeStatus(): Promise<void> {
  const activeServer = syncServerScope();
  if (activeServer === null || snapshot.busy) return;
  const activeId = activeServer.id;
  const current = ++generation;
  publish({ ...snapshot, loading: snapshot.status === null, unavailable: false });
  try {
    const status = await readChromeStatus(await activeServer.request(STATUS_ENDPOINT, { cache: "no-store" }));
    if (current === generation && getActiveServer()?.id === activeId) {
      publish({ status, loading: false, busy: false, unavailable: false, setupMessage: snapshot.setupMessage });
    }
  } catch {
    if (current === generation && getActiveServer()?.id === activeId) {
      publish({ status: null, loading: false, busy: false, unavailable: true, setupMessage: null });
    }
  }
}

export async function runFleetChromeSetup(): Promise<void> {
  const activeServer = syncServerScope();
  if (activeServer === null || snapshot.busy) return;
  const activeId = activeServer.id;
  const current = ++generation;
  publish({ ...snapshot, busy: true, setupMessage: null });
  try {
    const status = await readChromeStatus(await activeServer.request(SETUP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }));
    if (current === generation && getActiveServer()?.id === activeId) {
      publish({ status, loading: false, busy: false, unavailable: false, setupMessage: "success" });
    }
  } catch {
    if (current === generation && getActiveServer()?.id === activeId) {
      publish({ ...snapshot, loading: false, busy: false, setupMessage: "failed" });
    }
  }
}

export function useFleetChromeStatus(): FleetChromeStoreState {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const serverId = (useOptionalActiveServerStore() ?? getActiveServer())?.id ?? null;
  useEffect(() => {
    if (serverId === null) return;
    void loadFleetChromeStatus();
    const refresh = () => { void loadFleetChromeStatus(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [serverId]);
  return state;
}

export function isFleetChromeUpdateAvailable(status: FleetChromeStatus): boolean {
  return status.installed && status.version !== null && status.version !== status.availableVersion;
}

export function FleetChromeCard() {
  const t = getBrowserT(useConsoleLocale());
  const { status, loading, busy, unavailable, setupMessage } = useFleetChromeStatus();

  const updateAvailable = status !== null && isFleetChromeUpdateAvailable(status);
  let statusText: string;
  if (loading) statusText = t("terminal.browser.chrome.status.loading");
  else if (unavailable || status === null) statusText = t("terminal.browser.chrome.status.unavailable");
  else if (updateAvailable) statusText = t("terminal.browser.chrome.status.updateAvailable", { version: status.version ?? "", availableVersion: status.availableVersion });
  else if (status.connected) statusText = t("terminal.browser.chrome.status.connected");
  else if (status.installed) statusText = t("terminal.browser.chrome.status.installedDisconnected");
  else statusText = t("terminal.browser.chrome.status.notInstalled");

  const actionLabel = status === null || !status.installed
    ? t("terminal.browser.chrome.action.setup")
    : updateAvailable
      ? t("terminal.browser.chrome.action.update")
      : status.connected
        ? t("terminal.browser.chrome.action.open")
        : t("terminal.browser.chrome.action.recover");

  const metaParts: string[] = [];
  if (status !== null) {
    if (status.version !== null) metaParts.push(t("terminal.browser.chrome.version", { version: status.version }));
    else metaParts.push(t("terminal.browser.chrome.availableVersion", { version: status.availableVersion }));
    if (status.activeGroup !== null) metaParts.push(t("terminal.browser.chrome.activeGroup", { group: status.activeGroup }));
  }
  const hint = [t("terminal.browser.chrome.intro"), ...metaParts].join(" · ");

  return (
    <SettingsGroup title={t("terminal.browser.chrome.title")} ariaLabel={t("terminal.browser.chrome.title")}>
      <SettingsItem itemId="browser-fleet-chrome" label={statusText} hint={hint}>
        <button
          type="button"
          className="settings-device-fonts-button"
          disabled={busy || loading || unavailable}
          onClick={() => { void runFleetChromeSetup(); }}
        >
          {actionLabel}
        </button>
      </SettingsItem>
      {status?.error ? <p className="settings-password-error" role="alert">{status.error}</p> : null}
      {setupMessage === "success" ? <p className="settings-hint" role="status">{t("terminal.browser.chrome.setupSuccess")}</p> : null}
      {setupMessage === "failed" ? <p className="settings-password-error" role="alert">{t("terminal.browser.chrome.setupFailed")}</p> : null}
      {status !== null && (!status.installed || !status.connected) ? (
        <div className="settings-hint">
          <p>{t("terminal.browser.chrome.stepsTitle")}</p>
          <ol>
            <li>{t("terminal.browser.chrome.step1")}</li>
            <li>{t("terminal.browser.chrome.step2")}</li>
            <li>{t("terminal.browser.chrome.step3")}</li>
            <li>{t(status.platform === "win32" ? "terminal.browser.chrome.step4.win32" : "terminal.browser.chrome.step4.darwin")}</li>
          </ol>
        </div>
      ) : null}
      {status !== null ? (
        <p className="settings-hint">
          {updateAvailable || status.connected ? t("terminal.browser.chrome.updateHint") : t("terminal.browser.chrome.recoveryHint")}
        </p>
      ) : null}
    </SettingsGroup>
  );
}
