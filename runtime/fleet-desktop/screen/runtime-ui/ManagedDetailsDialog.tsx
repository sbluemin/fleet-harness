import {
  managedDisplayState,
  type ConsoleManagedDisplayState,
} from "@fleet-console/protocol/lifecycle/management";
import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import { BUILD_TOOLS_INSTALL_COMMAND, CommandCopy } from "./CommandCopy.js";
import { tRuntimeUi, type RuntimeUiMessageKey } from "./messages.js";
import type {
  BridgeManagedConsoleDetails,
  BridgeManagedFailure,
  BridgeManagedPath,
  BridgeManagedRelation,
  BridgeOsPermissionStatus,
  RuntimeUiLocale,
} from "./types.js";

type ConfirmableAction = "restart" | "stop" | "takeover" | "update" | "unmanage";

const DISPLAY_STATE_KEYS: Record<ConsoleManagedDisplayState, RuntimeUiMessageKey> = {
  running: "managed.lifecycle.running",
  stopped: "managed.lifecycle.stopped",
  starting: "managed.lifecycle.starting",
  stopping: "managed.lifecycle.stopping",
  restarting: "managed.lifecycle.restarting",
  failed: "managed.lifecycle.failed",
  installing: "managed.lifecycle.installing",
  updating: "managed.lifecycle.updating",
};

const MANAGEMENT_KEYS: Record<
  BridgeManagedRelation,
  readonly [RuntimeUiMessageKey, RuntimeUiMessageKey | null]
> = {
  "this-desktop": ["managed.management.this-desktop", null],
  "other-desktop": ["managed.management.other-desktop", "managed.management.other-desktop.note"],
  cli: ["managed.management.cli", null],
  unknown: ["managed.management.unknown", null],
};

const PATH_KEYS: Record<BridgeManagedPath, RuntimeUiMessageKey> = {
  loopback: "managed.path.loopback",
  wsl: "managed.path.wsl",
};

const FAILURE_KEYS: Record<BridgeManagedFailure, RuntimeUiMessageKey> = {
  "build-tools": "managed.failure.build-tools",
  download: "managed.failure.download",
  install: "managed.failure.install",
  start: "managed.failure.start",
  "other-owner": "managed.failure.other-owner",
  stop: "managed.failure.stop",
};

const PERMISSION_STATUS_KEYS: Record<BridgeOsPermissionStatus, RuntimeUiMessageKey> = {
  granted: "managed.permissions.status.granted",
  denied: "managed.permissions.status.denied",
  "not-determined": "managed.permissions.status.not-determined",
  restricted: "managed.permissions.status.restricted",
  "not-applicable": "managed.permissions.status.not-applicable",
};

function isBusyDisplayState(state: ConsoleManagedDisplayState | null): boolean {
  return (
    state === "installing"
    || state === "starting"
    || state === "stopping"
    || state === "restarting"
    || state === "updating"
  );
}

function stateToneClass(state: ConsoleManagedDisplayState | null): string {
  if (state === "running") return " is-running";
  if (state === "failed") return " is-failed";
  if (isBusyDisplayState(state)) return " is-busy";
  return "";
}

function formatElapsed(startedAt: number, nowMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function isActionAllowed(
  details: BridgeManagedConsoleDetails | null | undefined,
  action: ConfirmableAction,
): boolean {
  if (!details) return false;
  if (action === "takeover") return details.takeover;
  if (action === "update") return details.maintenance !== null;
  if (action === "unmanage") return details.unmanage === "allowed";
  return details.actions.includes(action);
}

export interface ManagedDetailsDialogProps {
  readonly bridge: DesktopBridgeClient;
  readonly target: string;
  readonly locale: RuntimeUiLocale;
  readonly placement?: "inline" | "popup-layer";
  readonly onClose: () => void;
}

/**
 * Runtime-owned managed Console details & controls dialog (`shell.managed.openDetails(target)`).
 *
 * Security invariant: renders ZERO server origins, hosts, ports, addresses, runtime directories,
 * or fingerprints. Uses the single `managedDisplayState` rule shared with the sidebar card,
 * inline confirmation (no stacked modal scrim), single-cause callout card, command copy for
 * missing build tools, live elapsed timer from `phaseStartedAt`, and monotonic `revision` guard.
 */
export function ManagedDetailsDialog({
  bridge,
  target,
  locale,
  placement = "popup-layer",
  onClose,
}: ManagedDetailsDialogProps) {
  const titleId = useId();
  const layerId = usePopupLayerId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const cancelConfirmRef = useRef<HTMLButtonElement>(null);
  const latestRevisionRef = useRef<number>(-1);
  const latestHasFailureRef = useRef<boolean>(false);

  const [details, setDetails] = useState<BridgeManagedConsoleDetails | null | undefined>(undefined);
  const [confirming, setConfirming] = useState<ConfirmableAction | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unmanagedLabel, setUnmanagedLabel] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const t = (key: RuntimeUiMessageKey, params?: Readonly<Record<string, string>>): string =>
    tRuntimeUi(locale, key, params);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: () => {
      if (busyAction) return;
      if (confirming) {
        setConfirming(null);
        return;
      }
      onClose();
    },
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    initialFocusRef: closeRef,
    trapTab: true,
    restoreFocus: true,
  });

  useEffect(() => {
    let active = true;
    latestRevisionRef.current = -1;
    latestHasFailureRef.current = false;
    setDetails(undefined);
    setConfirming(null);
    setActionError(null);
    setUnmanagedLabel(null);

    const applySnapshot = (next: BridgeManagedConsoleDetails | null): void => {
      if (!active) return;
      if (next === null) {
        latestHasFailureRef.current = false;
        setDetails(null);
        return;
      }
      if (next.revision <= latestRevisionRef.current) return;
      latestRevisionRef.current = next.revision;
      latestHasFailureRef.current = next.failure !== null || managedDisplayState(next) === "failed";
      setDetails(next);
      setActionError(null);
    };

    const load = async (): Promise<void> => {
      if (!bridge.shell.managedGetDetails) {
        if (active) setDetails(null);
        return;
      }
      try {
        const res = await bridge.shell.managedGetDetails({ target });
        applySnapshot(res.details);
      } catch {
        if (active) setDetails(null);
      }
    };
    void load();

    const unsub = bridge.on.managedDetailsChanged((ev) => {
      if (ev.target === target) {
        applySnapshot(ev.details);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [bridge, target]);

  // Dismiss any pending confirmation if live state makes that action no longer allowed.
  useEffect(() => {
    if (confirming && !isActionAllowed(details, confirming)) {
      setConfirming(null);
    }
  }, [details, confirming]);

  // Move focus to the Cancel button when inline confirmation opens.
  useEffect(() => {
    if (confirming) {
      cancelConfirmRef.current?.focus();
    }
  }, [confirming]);

  const displayState = details ? managedDisplayState(details) : null;
  const isBusy = isBusyDisplayState(displayState);
  const phaseStartedAt = details?.phaseStartedAt ?? null;

  // Tick elapsed display every second while in a busy phase with a known start timestamp.
  useEffect(() => {
    if (!isBusy || phaseStartedAt === null || unmanagedLabel !== null) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [isBusy, phaseStartedAt, unmanagedLabel]);

  const runDirectStart = async (): Promise<void> => {
    if (!details || busyAction) return;
    setBusyAction("start");
    setActionError(null);
    try {
      const res = await bridge.shell.managedRun({ target: details.target, action: "start" });
      if (!res.ok && !latestHasFailureRef.current) setActionError(t("managed.actionFailed"));
    } catch {
      if (!latestHasFailureRef.current) setActionError(t("managed.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecheck = async (): Promise<void> => {
    if (!details || busyAction || !bridge.shell.managedCheckTools) return;
    setBusyAction("recheck");
    setActionError(null);
    try {
      const res = await bridge.shell.managedCheckTools({ target: details.target });
      if (!res.ok) setActionError(t("managed.actionFailed"));
    } catch {
      setActionError(t("managed.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const runConfirmedAction = async (action: ConfirmableAction): Promise<void> => {
    if (!details || busyAction) return;
    setBusyAction(action);
    setActionError(null);
    try {
      let ok = false;
      if (action === "restart" || action === "stop") {
        const res = await bridge.shell.managedRun({ target: details.target, action });
        ok = res.ok;
      } else if (action === "takeover") {
        const res = bridge.shell.managedTakeOver
          ? await bridge.shell.managedTakeOver({ target: details.target })
          : { ok: false };
        ok = res.ok;
      } else if (action === "update") {
        const res = details.maintenance
          ? await bridge.shell.managedMaintenance({ target: details.target, kind: details.maintenance.kind })
          : { ok: false };
        ok = res.ok;
      } else if (action === "unmanage") {
        const res = bridge.shell.managedRemove
          ? await bridge.shell.managedRemove({ target: details.target })
          : { ok: false };
        ok = res.ok;
      }

      setConfirming(null);
      if (ok) {
        if (action === "unmanage") {
          setUnmanagedLabel(details.label);
        }
      } else if (!latestHasFailureRef.current) {
        setActionError(t("managed.actionFailed"));
      }
    } catch {
      setConfirming(null);
      if (!latestHasFailureRef.current) setActionError(t("managed.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRequestPermission = async (kind: "screen-recording" | "accessibility"): Promise<void> => {
    if (!details || busyAction) return;
    setBusyAction(`perm:${kind}`);
    try {
      await bridge.shell.managedRequestPermission({ target: details.target, kind });
    } catch {
      setActionError(t("managed.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenLogsFolder = async (): Promise<void> => {
    if (!bridge.shell.managedOpenLogsFolder) return;
    try {
      await bridge.shell.managedOpenLogsFolder({ target });
    } catch {
      setActionError(t("managed.actionFailed"));
    }
  };

  const management = details ? MANAGEMENT_KEYS[details.management] : null;
  const showPermissions =
    details?.permissions !== undefined
    && (details.permissions.screenRecording !== "not-applicable"
      || details.permissions.accessibility !== "not-applicable");

  const pathTag = details
    ? details.path === "wsl"
      ? t("managed.platform.wsl")
      : bridge.bootstrap.platform === "win32"
        ? t("managed.platform.windows")
        : bridge.bootstrap.platform === "darwin"
          ? t("managed.platform.macos")
          : t("managed.path.loopback")
    : null;

  const missingTools = details?.missingTools ?? null;
  const hasMissingTools = missingTools !== null && missingTools.length > 0;
  const isFailed = displayState === "failed";
  const isBuildToolsFailure = isFailed && details?.failure === "build-tools" && !details.unverified;
  const needCheck = (displayState === "stopped" && hasMissingTools) || isBuildToolsFailure;
  const hasFailureCard = isFailed || (!isBusy && details?.failure !== null && details?.failure !== undefined);

  const confirmQuestionKey: Record<ConfirmableAction, RuntimeUiMessageKey> = {
    restart: "managed.restartConfirm",
    stop: "managed.stopConfirm",
    takeover: "managed.takeoverConfirm",
    update: "managed.updateConfirm",
    unmanage: "managed.unmanageConfirm",
  };

  const confirmLabelKey: Record<ConfirmableAction, RuntimeUiMessageKey> = {
    restart: "managed.restart",
    stop: "managed.stop",
    takeover: "managed.takeover",
    update: "managed.update",
    unmanage: "managed.unmanage",
  };

  const renderElapsed = () =>
    phaseStartedAt !== null ? (
      <span className="rtui-progress-elapsed" data-testid="rtui-progress-elapsed">
        {t("managed.elapsed", { time: formatElapsed(phaseStartedAt, nowMs) })}
      </span>
    ) : null;

  const renderCard = () => {
    if (!details) return null;

    if (isBusy && displayState) {
      if (displayState === "stopping" || displayState === "updating") {
        return (
          <ul className="rtui-progress" data-testid="rtui-managed-progress">
            <li className="is-on">
              <span className="rtui-progress-mark">
                <span className="rtui-spin" aria-hidden="true" />
              </span>
              <span>{t(DISPLAY_STATE_KEYS[displayState])}</span>
              {renderElapsed()}
            </li>
          </ul>
        );
      }
      if (displayState === "restarting") {
        return (
          <>
            <ul className="rtui-progress" data-testid="rtui-managed-progress">
              <li className="is-on">
                <span className="rtui-progress-mark">
                  <span className="rtui-spin" aria-hidden="true" />
                </span>
                <span>{t("managed.lifecycle.restarting")}</span>
                {renderElapsed()}
              </li>
            </ul>
            <p className="rtui-lede rtui-lede--sm">{t("managed.progress.backgroundNote")}</p>
          </>
        );
      }
      const isInstalling = displayState === "installing";
      const isStarting = displayState === "starting";
      return (
        <>
          <ul className="rtui-progress" data-testid="rtui-managed-progress">
            <li className={isInstalling ? "is-on" : "is-ok"}>
              <span className="rtui-progress-mark">
                {isInstalling ? (
                  <span className="rtui-spin" aria-hidden="true" />
                ) : (
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3.5 8.5l3 3 6-7" />
                  </svg>
                )}
              </span>
              <span>{isInstalling ? t("managed.lifecycle.installing") : t("managed.progress.installDone")}</span>
              {isInstalling ? renderElapsed() : null}
            </li>
            <li className={isStarting ? "is-on" : undefined}>
              <span className="rtui-progress-mark">
                {isStarting ? (
                  <span className="rtui-spin" aria-hidden="true" />
                ) : (
                  <span className="rtui-progress-dot" aria-hidden="true" />
                )}
              </span>
              <span>{t("managed.lifecycle.starting")}</span>
              {isStarting ? renderElapsed() : null}
            </li>
          </ul>
          <p className="rtui-lede rtui-lede--sm">{t("managed.progress.backgroundNote")}</p>
        </>
      );
    }

    if (hasFailureCard) {
      const buildTools = details.failure === "build-tools" && !details.unverified;
      const bodyKey: RuntimeUiMessageKey = details.unverified
        ? "managed.failure.unverified"
        : details.failure
          ? FAILURE_KEYS[details.failure]
          : "managed.actionFailed";
      return (
        <div className="rtui-callout rtui-callout--fail" role="alert" data-testid="rtui-managed-failure">
          <span className="rtui-callout-title">
            {t(buildTools ? "managed.failureTitle.build-tools" : "managed.failureTitle")}
          </span>
          <p>{t(bodyKey)}</p>
          {buildTools ? (
            <CommandCopy
              command={BUILD_TOOLS_INSTALL_COMMAND}
              copyLabel={t("common.copy")}
              copiedLabel={t("common.copied")}
              testId="rtui-build-tools-cmd"
            />
          ) : null}
          <div className="rtui-callout-links">
            <button
              type="button"
              className="rtui-btn rtui-btn--quiet rtui-btn--sm"
              disabled={busyAction !== null}
              onClick={() => { void handleOpenLogsFolder(); }}
              data-testid="rtui-action-open-logs"
            >
              {t("managed.openLogs")}
            </button>
          </div>
        </div>
      );
    }

    if (actionError) {
      return (
        <div className="rtui-callout rtui-callout--fail" role="alert" data-testid="rtui-managed-action-error">
          <p>{actionError}</p>
        </div>
      );
    }

    if (displayState === "stopped" && hasMissingTools) {
      return (
        <div className="rtui-callout rtui-callout--warn" data-testid="rtui-managed-tools-needed">
          <span className="rtui-callout-title">{t("managed.toolsNeeded.title")}</span>
          <p>{t("managed.toolsNeeded.body", { tools: missingTools.join(", ") })}</p>
          <CommandCopy
            command={BUILD_TOOLS_INSTALL_COMMAND}
            copyLabel={t("common.copy")}
            copiedLabel={t("common.copied")}
            testId="rtui-build-tools-cmd"
          />
        </div>
      );
    }

    if (details.maintenance) {
      return (
        <div className="rtui-callout rtui-callout--info" data-testid="rtui-managed-update-section">
          <span className="rtui-callout-title">{t("managed.updateTitle")}</span>
          <p>{t("managed.updateLede")}</p>
          <dl className="rtui-meta">
            <dt>{t(details.maintenance.kind === "node-only" ? "managed.updateNode" : "managed.migrateLegacy")}</dt>
            <dd>{t("managed.updateArrow", { installed: details.maintenance.installed, target: details.maintenance.target })}</dd>
          </dl>
        </div>
      );
    }

    if (details.takeover) {
      return (
        <div className="rtui-callout rtui-callout--warn" data-testid="rtui-managed-takeover-callout">
          <span className="rtui-callout-title">{t("managed.takeoverTitle")}</span>
          <p>{t("managed.takeoverBody")}</p>
        </div>
      );
    }

    return null;
  };

  const renderActions = () => {
    if (!details) return null;

    if (confirming) {
      const isDanger = confirming === "stop" || confirming === "unmanage";
      return (
        <div
          className="rtui-inline-confirm"
          role="alertdialog"
          aria-label={t("common.confirm")}
          data-testid="rtui-inline-confirm"
        >
          <p>{t(confirmQuestionKey[confirming])}</p>
          <div className="rtui-actions">
            <button
              ref={cancelConfirmRef}
              type="button"
              className="rtui-btn rtui-btn--quiet"
              disabled={busyAction !== null}
              onClick={() => { setConfirming(null); }}
              data-testid="rtui-confirm-cancel"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className={isDanger ? "rtui-btn rtui-btn--danger" : "rtui-btn rtui-btn--primary"}
              disabled={busyAction !== null}
              onClick={() => { void runConfirmedAction(confirming); }}
              data-testid="rtui-confirm-ok"
            >
              {t(confirmLabelKey[confirming])}
            </button>
          </div>
        </div>
      );
    }

    if (isBusy) return null;

    const buttons: ReactNode[] = [];

    if (needCheck) {
      buttons.push(
        <button
          key="recheck"
          type="button"
          className="rtui-btn rtui-btn--primary"
          disabled={busyAction !== null}
          onClick={() => { void handleRecheck(); }}
          data-testid="rtui-action-recheck"
        >
          {busyAction === "recheck" ? <span className="rtui-spin" aria-hidden="true" /> : null}
          {t("managed.recheck")}
        </button>,
        <button
          key="start-blocked"
          type="button"
          className="rtui-btn"
          disabled
          title={t("managed.startNeedsBuildTools")}
          data-testid="rtui-action-start"
        >
          {t("managed.start")}
        </button>,
      );
    } else if (details.maintenance) {
      buttons.push(
        <button
          key="update"
          type="button"
          className="rtui-btn rtui-btn--primary"
          disabled={busyAction !== null}
          onClick={() => { setActionError(null); setConfirming("update"); }}
          data-testid="rtui-action-update"
        >
          {t("managed.update")}
        </button>,
      );
    } else if (details.takeover) {
      buttons.push(
        <button
          key="takeover"
          type="button"
          className="rtui-btn rtui-btn--primary"
          disabled={busyAction !== null}
          onClick={() => { setActionError(null); setConfirming("takeover"); }}
          data-testid="rtui-action-takeover"
        >
          {t("managed.takeover")}
        </button>,
      );
    } else if ((displayState === "stopped" || displayState === "failed") && details.actions.includes("start")) {
      buttons.push(
        <button
          key="start"
          type="button"
          className="rtui-btn rtui-btn--primary"
          disabled={busyAction !== null}
          onClick={() => { void runDirectStart(); }}
          data-testid="rtui-action-start"
        >
          {t(displayState === "failed" ? "managed.retryStart" : "managed.start")}
        </button>,
      );
    }

    if (displayState === "running" && !details.takeover) {
      if (details.actions.includes("restart")) {
        buttons.push(
          <button
            key="restart"
            type="button"
            className="rtui-btn"
            disabled={busyAction !== null}
            onClick={() => { setActionError(null); setConfirming("restart"); }}
            data-testid="rtui-action-restart"
          >
            {t("managed.restart")}
          </button>,
        );
      }
      if (details.actions.includes("stop")) {
        buttons.push(
          <button
            key="stop"
            type="button"
            className="rtui-btn"
            disabled={busyAction !== null}
            onClick={() => { setActionError(null); setConfirming("stop"); }}
            data-testid="rtui-action-stop"
          >
            {t("managed.stop")}
          </button>,
        );
      }
    }

    if (buttons.length === 0) return null;

    return (
      <div className="rtui-actions" data-testid="rtui-managed-actions">
        {buttons}
      </div>
    );
  };

  const showFooterLogs = !hasFailureCard;
  const showFooterUnmanage = details !== null && details !== undefined && details.unmanage !== null;
  const showFooter = unmanagedLabel === null && (showFooterLogs || showFooterUnmanage);

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="rtui-scrim" role="presentation" data-testid="rtui-managed-details-scrim" data-placement={placement}>
        <div
          ref={cardRef}
          className="rtui-dialog rtui-dialog--managed"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid="rtui-managed-details-dialog"
          data-target={target}
          data-locale={locale}
        >
          <div className="rtui-mhead">
            <div className="rtui-mhead-top">
              <h2 id={titleId} className="rtui-mhead-title">
                <span>{unmanagedLabel ?? details?.label ?? t("managed.title")}</span>
                {unmanagedLabel === null && pathTag ? (
                  <span className="rtui-ptag" data-testid="rtui-managed-path-tag">{pathTag}</span>
                ) : null}
              </h2>
              <button
                ref={closeRef}
                type="button"
                className="rtui-close"
                aria-label={t("common.close")}
                disabled={busyAction !== null}
                onClick={onClose}
                data-testid="rtui-close-btn"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
            {unmanagedLabel === null && details && (displayState || details.version) ? (
              <div className="rtui-big-state" data-testid="rtui-managed-subtitle">
                {displayState ? (
                  <span className={`rtui-state${stateToneClass(displayState)}`} data-testid="rtui-managed-lifecycle">
                    {isBusy ? (
                      <span className="rtui-spin" aria-hidden="true" />
                    ) : (
                      <span className="rtui-state-dot" aria-hidden="true" />
                    )}
                    {t(DISPLAY_STATE_KEYS[displayState])}
                  </span>
                ) : null}
                {details.version ? (
                  <span className="rtui-ver" data-testid="rtui-managed-version">v{details.version}</span>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="rtui-body">
            {unmanagedLabel !== null ? (
              <>
                <div className="rtui-callout rtui-callout--done" data-testid="rtui-managed-unmanaged">
                  <span className="rtui-callout-title">{t("managed.unmanaged.title")}</span>
                  <p>{t("managed.unmanaged.body", { label: unmanagedLabel })}</p>
                </div>
                <div className="rtui-actions" data-testid="rtui-managed-actions">
                  <button
                    type="button"
                    className="rtui-btn rtui-btn--primary"
                    onClick={onClose}
                    data-testid="rtui-action-close-done"
                  >
                    {t("common.close")}
                  </button>
                </div>
              </>
            ) : details === undefined ? (
              <p className="rtui-note" data-testid="rtui-managed-loading">{t("common.loading")}</p>
            ) : details === null ? (
              <p className="rtui-lede" data-testid="rtui-managed-gone">{t("managed.gone")}</p>
            ) : (
              <>
                {renderCard()}

                <dl className="rtui-meta" data-testid="rtui-managed-relations">
                  <dt>{t("managed.relation.management")}</dt>
                  <dd>
                    {management ? (
                      <>
                        {t(management[0])}
                        {management[1] ? <small>{t(management[1])}</small> : null}
                      </>
                    ) : null}
                  </dd>
                  <dt>{t("managed.relation.path")}</dt>
                  <dd>{t(PATH_KEYS[details.path])}</dd>
                </dl>

                {showPermissions && details.permissions ? (
                  <div className="rtui-section" data-testid="rtui-managed-permissions">
                    <h3 className="rtui-section-title">{t("managed.permissions.heading")}</h3>
                    {details.permissions.screenRecording !== "not-applicable" ? (
                      <div className="rtui-perm-row" data-testid="rtui-perm-screen-recording">
                        <div className="rtui-perm-info">
                          <span className="rtui-perm-name">{t("managed.permissions.screenRecording")}</span>
                          <span
                            className={`rtui-perm-status${details.permissions.screenRecording === "granted" ? " is-granted" : ""}`}
                          >
                            {t(PERMISSION_STATUS_KEYS[details.permissions.screenRecording])} — {t("managed.permissions.screenRecordingHint")}
                          </span>
                        </div>
                        {bridge.bootstrap.managed.canRequestPermission
                          && details.permissions.screenRecording !== "granted" ? (
                          <button
                            type="button"
                            className="rtui-btn"
                            disabled={busyAction !== null}
                            onClick={() => { void handleRequestPermission("screen-recording"); }}
                            data-testid="rtui-perm-screen-recording-btn"
                          >
                            {t("managed.permissions.openSettings")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {details.permissions.accessibility !== "not-applicable" ? (
                      <div className="rtui-perm-row" data-testid="rtui-perm-accessibility">
                        <div className="rtui-perm-info">
                          <span className="rtui-perm-name">{t("managed.permissions.accessibility")}</span>
                          <span
                            className={`rtui-perm-status${details.permissions.accessibility === "granted" ? " is-granted" : ""}`}
                          >
                            {t(PERMISSION_STATUS_KEYS[details.permissions.accessibility])} — {t("managed.permissions.accessibilityHint")}
                          </span>
                        </div>
                        {bridge.bootstrap.managed.canRequestPermission
                          && details.permissions.accessibility !== "granted" ? (
                          <button
                            type="button"
                            className="rtui-btn"
                            disabled={busyAction !== null}
                            onClick={() => { void handleRequestPermission("accessibility"); }}
                            data-testid="rtui-perm-accessibility-btn"
                          >
                            {t("managed.permissions.request")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {renderActions()}
              </>
            )}
          </div>

          {showFooter ? (
            <div className="rtui-more" data-testid="rtui-managed-footer">
              {showFooterLogs ? (
                <button
                  type="button"
                  className="rtui-btn rtui-btn--quiet"
                  disabled={busyAction !== null}
                  onClick={() => { void handleOpenLogsFolder(); }}
                  data-testid="rtui-action-open-logs"
                >
                  {t("managed.openLogs")}
                </button>
              ) : null}
              <span className="rtui-more-spacer" />
              {showFooterUnmanage && details ? (
                <>
                  {details.unmanage === "stop-first" && !isBusy ? (
                    <span className="rtui-more-why" data-testid="rtui-unmanage-why">
                      {t("managed.unmanageStopFirst")}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="rtui-btn rtui-btn--danger-text"
                    disabled={details.unmanage !== "allowed" || confirming !== null || busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("unmanage"); }}
                    data-testid="rtui-action-unmanage"
                  >
                    {t("managed.unmanage")}
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </PopupPortal>
  );
}
