import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isFleetChromeStatus, type FleetChromeStatus } from "@fleet-console/protocol/desktop/fleet-chrome";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { SettingsGroup, SettingsItem } from "../../settings/client/preferences-context.js";
import { SettingsReturnToWork } from "../../settings/client/settings-door.js";
import { getT as getBrowserT } from "./i18n.js";

const STATUS_ENDPOINT = "/api/v1/browser/chrome/status";
const SETUP_ENDPOINT = "/api/v1/browser/chrome/setup";
const COPY_ENDPOINT = "/api/v1/browser/chrome/copy";
const CHROME_EXTENSIONS_URL = "chrome://extensions";
const POLL_INTERVAL_MS = 1_000;
const CONNECTED_REFRESH_MS = 3_000;
const NOTICE_REFRESH_MS = 5 * 60_000;
/** 확장이 새 버전으로 다시 연결되기를 기다리는 한도. */
const UPDATE_WAIT_MS = 20_000;
const GUIDE_STEPS = [1, 2, 3, 4] as const;

export type FleetChromeGuideStep = (typeof GUIDE_STEPS)[number];

type FleetChromeFeedback =
  | { readonly kind: "setup_failed" | "copy_ok" | "copy_failed" | "url_copied" | "url_copy_failed" }
  | null;

type FleetChromeStoreState = {
  readonly status: FleetChromeStatus | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly copying: boolean;
  readonly unavailable: boolean;
  readonly guideStep: FleetChromeGuideStep | null;
  readonly feedback: FleetChromeFeedback;
};

const INITIAL_STATE: FleetChromeStoreState = {
  status: null,
  loading: false,
  busy: false,
  copying: false,
  unavailable: false,
  guideStep: null,
  feedback: null,
};

interface FleetChromeBucket {
  snapshot: FleetChromeStoreState;
  generation: number;
  readonly listeners: Set<() => void>;
}

const buckets = createServerBucket<FleetChromeBucket>({
  key: "browser:fleet-chrome",
  create: () => ({ snapshot: INITIAL_STATE, generation: 0, listeners: new Set() }),
  dispose: (bucket) => bucket.listeners.clear(),
});

function publish(bucket: FleetChromeBucket, next: FleetChromeStoreState): void {
  bucket.snapshot = next;
  for (const listener of [...bucket.listeners]) listener();
}

function useFleetChromeState(server: ServerStore | null): FleetChromeStoreState {
  const subscribe = useCallback((listener: () => void) => {
    const { listeners } = buckets.of(server);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [server]);
  const read = useCallback(() => buckets.of(server).snapshot, [server]);
  return useSyncExternalStore(subscribe, read, read);
}

async function readChromeStatus(response: Response): Promise<FleetChromeStatus> {
  if (!response.ok) throw new Error(`fleet_chrome_http_${response.status}`);
  const data: unknown = await response.json();
  if (!isFleetChromeStatus(data)) throw new Error("fleet_chrome_invalid_status");
  return data;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (!clipboard || typeof clipboard.writeText !== "function") return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function isFleetChromeUpdateAvailable(status: FleetChromeStatus): boolean {
  return status.installed && status.version !== null && status.version !== status.availableVersion;
}

export function setFleetChromeGuideStep(server: ServerStore | null, step: FleetChromeGuideStep | null): void {
  const bucket = buckets.of(server);
  publish(bucket, { ...bucket.snapshot, guideStep: step, feedback: null });
}

function sameStatus(previous: FleetChromeStatus | null, next: FleetChromeStatus): boolean {
  return previous !== null && previous.installed === next.installed && previous.connected === next.connected
    && previous.version === next.version && previous.availableVersion === next.availableVersion
    && previous.platform === next.platform && previous.activeGroup === next.activeGroup && previous.error === next.error;
}

export async function loadFleetChromeStatus(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.snapshot.busy || bucket.snapshot.copying) return;
  const current = ++bucket.generation;
  const loading = bucket.snapshot.status === null;
  if (loading !== bucket.snapshot.loading || bucket.snapshot.unavailable) {
    publish(bucket, { ...bucket.snapshot, loading, unavailable: false });
  }
  try {
    const status = await readChromeStatus(await server.request(STATUS_ENDPOINT, { cache: "no-store" }));
    if (current === bucket.generation) {
      // Immediately complete and collapse the guide once connected at any step.
      const nextStep = status.connected ? null : bucket.snapshot.guideStep;
      const nextFeedback = status.connected ? null : bucket.snapshot.feedback;
      if (nextStep === bucket.snapshot.guideStep && nextFeedback === bucket.snapshot.feedback && sameStatus(bucket.snapshot.status, status)) return;
      publish(bucket, {
        ...bucket.snapshot,
        status,
        loading: false,
        busy: false,
        unavailable: false,
        guideStep: nextStep,
        feedback: nextFeedback,
      });
    }
  } catch {
    if (current === bucket.generation) {
      publish(bucket, { ...bucket.snapshot, status: null, loading: false, busy: false, unavailable: true, feedback: null });
    }
  }
}

export async function runFleetChromeSetup(server: ServerStore | null, advanceGuide = false): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.snapshot.busy || bucket.snapshot.copying) return;
  const current = ++bucket.generation;
  publish(bucket, { ...bucket.snapshot, busy: true, feedback: null });
  try {
    const status = await readChromeStatus(await server.request(SETUP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }));
    if (current === bucket.generation) {
      const nextStep: FleetChromeGuideStep | null = status.connected
        ? null
        : advanceGuide
          ? 2
          : bucket.snapshot.guideStep;
      publish(bucket, {
        ...bucket.snapshot,
        status,
        loading: false,
        busy: false,
        unavailable: false,
        guideStep: nextStep,
        feedback: null,
      });
    }
  } catch {
    if (current === bucket.generation) {
      publish(bucket, { ...bucket.snapshot, loading: false, busy: false, feedback: { kind: "setup_failed" } });
    }
  }
}

export async function copyFleetChromeFolder(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.snapshot.copying || bucket.snapshot.busy) return;
  const current = ++bucket.generation;
  publish(bucket, { ...bucket.snapshot, copying: true, feedback: null });
  try {
    const status = await readChromeStatus(await server.request(COPY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }));
    if (current === bucket.generation) {
      const nextStep = status.connected ? null : bucket.snapshot.guideStep;
      publish(bucket, {
        ...bucket.snapshot,
        status,
        copying: false,
        unavailable: false,
        guideStep: nextStep,
        feedback: status.connected ? null : { kind: "copy_ok" },
      });
    }
  } catch {
    if (current === bucket.generation) {
      publish(bucket, { ...bucket.snapshot, copying: false, feedback: { kind: "copy_failed" } });
    }
  }
}

export async function copyChromeExtensionsUrl(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  const ok = await copyTextToClipboard(CHROME_EXTENSIONS_URL);
  publish(bucket, { ...bucket.snapshot, feedback: { kind: ok ? "url_copied" : "url_copy_failed" } });
}

export function useFleetChromeStatus(): FleetChromeStoreState {
  const machine = useMachine();
  const state = useFleetChromeState(machine);

  useEffect(() => {
    const refresh = () => { void loadFleetChromeStatus(machine); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [machine]);

  // Poll at 1s across ALL guide steps (1-4) so connecting at any step immediately completes the guide.
  const guidePolling = state.guideStep !== null && !state.status?.connected && !state.unavailable;
  // Gently refresh while connected so activeGroup and disconnect state stay current without focus changes.
  const connectedPolling = state.status?.installed === true || state.unavailable;

  useEffect(() => {
    if (!guidePolling && !connectedPolling) return;
    const interval = guidePolling ? POLL_INTERVAL_MS : CONNECTED_REFRESH_MS;
    const timer = window.setInterval(() => {
      void loadFleetChromeStatus(machine);
    }, interval);
    return () => window.clearInterval(timer);
  }, [guidePolling, connectedPolling, machine]);

  return state;
}

export interface FleetChromeUpdateNotice {
  readonly visible: boolean;
  readonly version: string;
  readonly availableVersion: string;
  readonly stage: "ready" | "updating" | "failed";
  readonly apply: () => void;
}

/**
 * 플릿 크롬 새 버전 알림. 연결돼 있을 때만 알린다 — 끊긴 확장에는 새 버전을 불러오라고 시킬 수 없다.
 * 원격 접속에는 이 경로가 없으므로 읽지 않는다.
 */
export function useFleetChromeUpdateNotice(store: ServerStore | null): FleetChromeUpdateNotice {
  const { status } = useFleetChromeState(store);
  const open = useOptionalSlotValue(store?.connection.status ?? null, null) === "open";
  const local = store !== null && store.connection.accessPath !== "remote";
  const [progress, setProgress] = useState<{ readonly store: ServerStore; readonly stage: "updating" | "failed"; readonly from: string; readonly to: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!local || !open) return;
    const refresh = () => { void loadFleetChromeStatus(store); };
    refresh();
    const timer = window.setInterval(refresh, NOTICE_REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [store, local, open]);

  const outdated = status !== null && isFleetChromeUpdateAvailable(status);
  const mine = progress !== null && progress.store === store ? progress : null;
  const updating = mine?.stage === "updating";
  const failed = mine?.stage === "failed" && outdated;

  const apply = () => {
    if (store === null || status === null || updating) return;
    const attempt = { store, from: status.version ?? "", to: status.availableVersion };
    const bucket = buckets.of(store);
    setProgress({ ...attempt, stage: "updating" });
    void (async () => {
      await runFleetChromeSetup(store);
      const deadline = Date.now() + UPDATE_WAIT_MS;
      while (mounted.current && bucket.snapshot.feedback?.kind !== "setup_failed") {
        if (bucket.snapshot.status?.connected && !isFleetChromeUpdateAvailable(bucket.snapshot.status)) { setProgress(null); return; }
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => { window.setTimeout(resolve, POLL_INTERVAL_MS); });
        if (mounted.current) await loadFleetChromeStatus(store);
      }
      if (mounted.current) setProgress({ ...attempt, stage: "failed" });
    })();
  };

  return {
    visible: local && (updating || failed || (outdated && status.connected)),
    version: updating ? mine.from : status?.version ?? "",
    availableVersion: updating ? mine.to : status?.availableVersion ?? "",
    stage: updating ? "updating" : failed ? "failed" : "ready",
    apply,
  };
}

function renderKeyHint(text: string, keys: string) {
  const [before = "", after = ""] = text.split("{keys}");
  return (
    <>
      {before}
      <kbd className="fc-chrome-kbd">{keys}</kbd>
      {after}
    </>
  );
}

export function FleetChromeCard() {
  const t = getBrowserT(useConsoleLocale());
  const machine = useMachine();
  const { status, loading, busy, copying, unavailable, guideStep, feedback } = useFleetChromeStatus();
  const returnToWork = useContext(SettingsReturnToWork);
  const returnRef = useRef<HTMLButtonElement | null>(null);

  const updateAvailable = status !== null && isFleetChromeUpdateAvailable(status);
  const isConnected = status?.connected === true;

  // 다시 연결되는 순간 안내가 접히며 그 안의 포커스가 사라진다 — 같은 자리의 「작업으로 돌아가기」로 옮겨 한 번에 돌아가게 한다.
  const wasConnected = useRef(isConnected);
  useEffect(() => {
    if (isConnected && !wasConnected.current) returnRef.current?.focus({ preventScroll: true });
    wasConnected.current = isConnected;
  }, [isConnected]);
  const returnButton = isConnected && returnToWork ? (
    <button ref={returnRef} type="button" className="fc-chrome-primary-btn" onClick={returnToWork}>
      {t("terminal.browser.chrome.action.returnToWork")}
    </button>
  ) : null;
  const connectedClean = isConnected && !updateAvailable;
  const activeStep: FleetChromeGuideStep | null = isConnected ? null : guideStep;

  const stepTitle = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    stepTitle.current?.focus();
  }, [activeStep]);

  function openFolderStep() {
    setFleetChromeGuideStep(machine, 3);
    void copyFleetChromeFolder(machine);
  }

  let statusText: string;
  if (loading) statusText = t("terminal.browser.chrome.status.loading");
  else if (unavailable || status === null) statusText = t("terminal.browser.chrome.status.unavailable");
  else if (activeStep !== null) statusText = t("terminal.browser.chrome.status.settingUp");
  else if (updateAvailable) {
    statusText = t(
      isConnected
        ? "terminal.browser.chrome.status.connectedUpdateAvailable"
        : "terminal.browser.chrome.status.updateAvailable",
      {
        version: status.version ?? "",
        availableVersion: status.availableVersion,
      },
    );
  } else if (isConnected) statusText = t("terminal.browser.chrome.status.connected");
  else if (status.installed && status.version) statusText = t("terminal.browser.chrome.status.installedDisconnected");
  else statusText = t("terminal.browser.chrome.status.notInstalled");

  const metaParts: string[] = [];
  if (status !== null) {
    if (status.version !== null) metaParts.push(t("terminal.browser.chrome.version", { version: status.version }));
    if (status.activeGroup !== null) metaParts.push(t("terminal.browser.chrome.activeGroup", { group: status.activeGroup }));
  }
  const hint = isConnected || activeStep !== null
    ? metaParts.join(" · ")
    : [t(updateAvailable ? "terminal.browser.chrome.reconnect.update" : "terminal.browser.chrome.intro"), ...metaParts].join(" · ");

  const feedbackText = feedback === null
    ? null
    : feedback.kind === "setup_failed"
      ? t("terminal.browser.chrome.feedback.setupFailed")
      : feedback.kind === "copy_ok"
        ? t("terminal.browser.chrome.feedback.copyOk")
        : feedback.kind === "copy_failed"
          ? t("terminal.browser.chrome.feedback.copyFailed")
          : feedback.kind === "url_copied"
            ? t("terminal.browser.chrome.feedback.urlCopied")
            : t("terminal.browser.chrome.feedback.urlCopyFailed");
  const feedbackIsError =
    feedback?.kind === "setup_failed" || feedback?.kind === "copy_failed" || feedback?.kind === "url_copy_failed";

  // Preparing or updating while disconnected also lets another profile connect, so name the button shown now.
  const errorText = status?.error !== "multi_profile_conflict"
    ? status?.error
    : isConnected
      ? t("terminal.browser.chrome.error.profileConflictConnected")
      : t("terminal.browser.chrome.error.profileConflictDisconnected", {
          action: activeStep === null && updateAvailable
            ? t("terminal.browser.chrome.error.profileConflictUpdate", { update: t("terminal.browser.chrome.action.update") })
            : t("terminal.browser.chrome.error.profileConflictSetup", {
                start: t("terminal.browser.chrome.action.startSetup"),
                prepare: t("terminal.browser.chrome.action.prepare"),
              }),
        });

  const platform = status?.platform === "win32" ? "win32" : "darwin";
  const step3Template = t(platform === "win32" ? "terminal.browser.chrome.guide.step3.win32" : "terminal.browser.chrome.guide.step3.darwin");
  const step3Keys = platform === "win32" ? "Enter" : "⌘⇧G";

  const renderPrimaryControl = () => {
    if (activeStep !== null) {
      return (
        <button
          type="button"
          className="fc-chrome-link-btn"
          disabled={busy}
          onClick={() => setFleetChromeGuideStep(machine, null)}
        >
          {t("terminal.browser.chrome.action.cancel")}
        </button>
      );
    }
    if (connectedClean) {
      return (
        <>
          <button
            type="button"
            className="settings-device-fonts-button"
            disabled={copying || loading}
            onClick={() => { void copyFleetChromeFolder(machine); }}
          >
            {t("terminal.browser.chrome.action.copyFolder")}
          </button>
          {returnButton}
        </>
      );
    }
    if (updateAvailable) {
      return (
        <>
          {isConnected ? (
            <button
              type="button"
              className="fc-chrome-secondary-btn"
              disabled={copying || loading || busy}
              onClick={() => { void copyFleetChromeFolder(machine); }}
            >
              {t("terminal.browser.chrome.action.copyFolder")}
            </button>
          ) : null}
          <button
            type="button"
            className="fc-chrome-primary-btn"
            disabled={busy || loading || unavailable}
            onClick={() => { void runFleetChromeSetup(machine, false); }}
          >
            {t("terminal.browser.chrome.action.update")}
          </button>
          {returnButton}
        </>
      );
    }
    if (status?.installed && !status.connected && status.version) {
      return (
        <>
          <button
            type="button"
            className="fc-chrome-secondary-btn"
            disabled={busy || loading || unavailable}
            onClick={() => setFleetChromeGuideStep(machine, 1)}
          >
            {t("terminal.browser.chrome.action.startSetup")}
          </button>
          <button
            type="button"
            className="fc-chrome-primary-btn"
            disabled={busy || loading || unavailable}
            onClick={() => {
              setFleetChromeGuideStep(machine, 4);
              void loadFleetChromeStatus(machine);
            }}
          >
            {t("terminal.browser.chrome.action.reconnect")}
          </button>
        </>
      );
    }
    return (
      <button
        type="button"
        className="fc-chrome-primary-btn"
        disabled={busy || loading || unavailable}
        onClick={() => setFleetChromeGuideStep(machine, 1)}
      >
        {t("terminal.browser.chrome.action.startSetup")}
      </button>
    );
  };

  return (
    <SettingsGroup title={t("terminal.browser.chrome.title")} ariaLabel={t("terminal.browser.chrome.title")}>
      <SettingsItem itemId="browser-fleet-chrome" label={statusText} hint={hint}>
        {renderPrimaryControl()}
      </SettingsItem>

      {activeStep !== null ? (
        <div className="fc-chrome-guide" aria-label={t("terminal.browser.chrome.guide.aria")}>
          <div className="fc-chrome-progress">
            {activeStep > 1 ? (
              <button
                type="button"
                className="fc-chrome-link-btn"
                disabled={busy}
                onClick={() => setFleetChromeGuideStep(machine, (activeStep - 1) as FleetChromeGuideStep)}
              >
                {t("terminal.browser.chrome.action.back")}
              </button>
            ) : null}
            <div className="fc-chrome-progress-track">
              {GUIDE_STEPS.map((step) => {
                const isDone = step < activeStep;
                const isCurrent = step === activeStep;
                return (
                  <button
                    key={step}
                    type="button"
                    className={`fc-chrome-segment${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`}
                    aria-label={t("terminal.browser.chrome.guide.stepCount", { current: step, total: GUIDE_STEPS.length })}
                    aria-current={isCurrent ? "step" : undefined}
                    disabled={!isDone}
                    onClick={() => { if (isDone) setFleetChromeGuideStep(machine, step); }}
                  />
                );
              })}
            </div>
            <span className="fc-chrome-step-count">
              {t("terminal.browser.chrome.guide.stepCount", { current: activeStep, total: GUIDE_STEPS.length })}
            </span>
          </div>

          <div className="fc-chrome-step-copy">
            <h4 ref={stepTitle} tabIndex={-1} className="fc-chrome-step-title">
              {activeStep === 4 ? <span className="fc-chrome-status-dot is-waiting" aria-hidden="true" /> : null}
              {t(`terminal.browser.chrome.guide.step${activeStep}.title`)}
            </h4>
            <p className="fc-chrome-step-hint">
              {activeStep === 3
                ? renderKeyHint(step3Template, step3Keys)
                : t(`terminal.browser.chrome.guide.step${activeStep}.hint`)}
            </p>
          </div>

          {activeStep === 4 ? (
            <ol className="fc-chrome-checklist" aria-label={t("terminal.browser.chrome.reconnect.aria")}>
              <li>{t("terminal.browser.chrome.reconnect.check1")}</li>
              <li>{t("terminal.browser.chrome.reconnect.check2")}</li>
              <li>
                <span>{t("terminal.browser.chrome.reconnect.check3")}</span>
                <button
                  type="button"
                  className="fc-chrome-secondary-btn"
                  onClick={() => { void copyChromeExtensionsUrl(machine); }}
                >
                  {t("terminal.browser.chrome.action.copyExtensionsUrl")}
                </button>
              </li>
            </ol>
          ) : null}

          {activeStep === 4 ? (
            <div className="fc-chrome-missing">
              <span>{t("terminal.browser.chrome.reconnect.missing")}</span>
              <button
                type="button"
                className="fc-chrome-secondary-btn"
                disabled={copying || busy}
                onClick={openFolderStep}
              >
                {t("terminal.browser.chrome.action.recopyFolder")}
              </button>
            </div>
          ) : null}

          {feedbackText !== null ? (
            <p className={`fc-chrome-feedback${feedbackIsError ? " is-error" : ""}`} role={feedbackIsError ? "alert" : "status"}>
              {feedbackText}
            </p>
          ) : null}

          <div className="fc-chrome-guide-foot">
            <div className="fc-chrome-guide-actions">
              {activeStep === 1 ? (
                <button
                  type="button"
                  className="fc-chrome-primary-btn"
                  disabled={busy || unavailable}
                  onClick={() => { void runFleetChromeSetup(machine, true); }}
                >
                  {t(feedback?.kind === "setup_failed" ? "terminal.browser.chrome.action.retry" : "terminal.browser.chrome.action.prepare")}
                </button>
              ) : null}

              {activeStep === 2 ? (
                <>
                  <button
                    type="button"
                    className="fc-chrome-secondary-btn"
                    onClick={() => { void copyChromeExtensionsUrl(machine); }}
                  >
                    {t("terminal.browser.chrome.action.copyExtensionsUrl")}
                  </button>
                  <button
                    type="button"
                    className="fc-chrome-primary-btn"
                    onClick={openFolderStep}
                  >
                    {t("terminal.browser.chrome.action.devModeDone")}
                  </button>
                </>
              ) : null}

              {activeStep === 3 ? (
                <>
                  <button
                    type="button"
                    className="fc-chrome-secondary-btn"
                    disabled={copying || busy}
                    onClick={() => { void copyFleetChromeFolder(machine); }}
                  >
                    {t("terminal.browser.chrome.action.copyFolder")}
                  </button>
                  <button
                    type="button"
                    className="fc-chrome-primary-btn"
                    onClick={() => {
                      setFleetChromeGuideStep(machine, 4);
                      void loadFleetChromeStatus(machine);
                    }}
                  >
                    {t("terminal.browser.chrome.action.loadedDone")}
                  </button>
                </>
              ) : null}

              {activeStep === 4 ? (
                <button
                  type="button"
                  className="fc-chrome-secondary-btn"
                  disabled={busy || loading}
                  onClick={() => { void loadFleetChromeStatus(machine); }}
                >
                  {t("terminal.browser.chrome.action.retry")}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {activeStep === null && feedbackText !== null ? (
        <p className={`fc-chrome-feedback${feedbackIsError ? " is-error" : ""}`} role={feedbackIsError ? "alert" : "status"}>
          {feedbackText}
        </p>
      ) : null}
      {errorText ? <p className="settings-password-error" role="alert">{errorText}</p> : null}
    </SettingsGroup>
  );
}
