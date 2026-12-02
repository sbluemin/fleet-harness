import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { ConfirmDialog } from "@fleet-console/ui/react";
import { useEffect, useId, useRef, useState } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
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

const MANAGEMENT_KEYS: Record<
  BridgeManagedRelation,
  readonly [RuntimeUiMessageKey, RuntimeUiMessageKey | null]
> = {
  "this-desktop": ["managed.management.this-desktop", "managed.management.this-desktop.note"],
  "other-desktop": ["managed.management.other-desktop", "managed.management.other-desktop.note"],
  cli: ["managed.management.cli", "managed.management.cli.note"],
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

function lifecycleBadge(
  details: BridgeManagedConsoleDetails,
): { readonly key: RuntimeUiMessageKey; readonly modifier: string } | null {
  if (details.updating) return { key: "managed.lifecycle.updating", modifier: "updating" };
  if (details.installing) return { key: "managed.lifecycle.installing", modifier: "installing" };
  if (details.lifecycle === "running") return { key: "managed.lifecycle.running", modifier: "running" };
  if (details.lifecycle === "stopped") return { key: "managed.lifecycle.stopped", modifier: "stopped" };
  if (details.lifecycle === "starting") return { key: "managed.lifecycle.starting", modifier: "starting" };
  if (details.lifecycle === "stopping") return { key: "managed.lifecycle.stopping", modifier: "stopping" };
  if (details.lifecycle === "failed") return { key: "managed.lifecycle.failed", modifier: "failed" };
  return null;
}

function isActionAllowed(
  details: BridgeManagedConsoleDetails | null | undefined,
  action: ConfirmableAction,
): boolean {
  if (!details) return false;
  if (action === "takeover") return details.takeover;
  if (action === "update") return details.update !== null;
  if (action === "unmanage") return details.removable;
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
 * Security invariant: renders ZERO server origins, hosts, ports, addresses, or fingerprints.
 * Displays lifecycle, version, management/path relations, runtime update version diff, failure
 * alerts, lifecycle/takeover/update/unmanage actions (with nested `@fleet-console/ui/react`
 * `ConfirmDialog`), macOS OS permissions guidance (`managedRequestPermission`), and logs folder.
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

  const [details, setDetails] = useState<BridgeManagedConsoleDetails | null | undefined>(undefined);
  const [confirming, setConfirming] = useState<ConfirmableAction | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const t = (key: RuntimeUiMessageKey, params?: Readonly<Record<string, string>>): string =>
    tRuntimeUi(locale, key, params);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: () => {
      if (!busyAction) onClose();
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
    setDetails(undefined);
    setConfirming(null);
    setActionError(null);

    const load = async (): Promise<void> => {
      if (!bridge.shell.managedGetDetails) {
        if (active) setDetails(null);
        return;
      }
      try {
        const res = await bridge.shell.managedGetDetails({ target });
        if (active) setDetails(res.details);
      } catch {
        if (active) setDetails(null);
      }
    };
    void load();

    const unsub = bridge.on.managedDetailsChanged?.((ev) => {
      if (ev.target === target && active) {
        setDetails(ev.details);
      }
    });

    return () => {
      active = false;
      unsub?.();
    };
  }, [bridge, target]);

  // Dismiss any pending confirmation if live state makes that action no longer allowed.
  useEffect(() => {
    if (confirming && !isActionAllowed(details, confirming)) {
      setConfirming(null);
    }
  }, [details, confirming]);

  const runDirectStart = async (): Promise<void> => {
    if (!details || busyAction) return;
    setBusyAction("start");
    setActionError(null);
    try {
      const res = await bridge.shell.managedRun({ target: details.target, action: "start" });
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
        const res = bridge.shell.managedUpdate
          ? await bridge.shell.managedUpdate({ target: details.target })
          : { ok: false };
        ok = res.ok;
      } else if (action === "unmanage") {
        const res = bridge.shell.managedRemove
          ? await bridge.shell.managedRemove({ target: details.target })
          : { ok: false };
        ok = res.ok;
      }

      if (ok) {
        setConfirming(null);
        if (action === "unmanage") onClose();
      } else {
        setActionError(t("managed.actionFailed"));
      }
    } catch {
      setActionError(t("managed.actionFailed"));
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

  const badge = details ? lifecycleBadge(details) : null;
  const management = details ? MANAGEMENT_KEYS[details.management] : null;
  const showPermissions =
    details?.permissions !== undefined
    && (details.permissions.screenRecording !== "not-applicable"
      || details.permissions.accessibility !== "not-applicable");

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

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="rtui-scrim" role="presentation" data-testid="rtui-managed-details-scrim" data-placement={placement}>
        <div
          ref={cardRef}
          className="rtui-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid="rtui-managed-details-dialog"
          data-target={target}
          data-locale={locale}
        >
          <div className="rtui-head">
            <div className="rtui-title-group">
              <h2 id={titleId} className="rtui-title">
                {details?.label ?? t("managed.title")}
              </h2>
              {details && (badge || details.version) ? (
                <p className="rtui-subtitle" data-testid="rtui-managed-subtitle">
                  {badge ? (
                    <span className={`rtui-lifecycle is-${badge.modifier}`} data-testid="rtui-managed-lifecycle">
                      {t(badge.key)}
                    </span>
                  ) : null}
                  {badge && details.version ? <span aria-hidden="true">·</span> : null}
                  {details.version ? (
                    <span data-testid="rtui-managed-version">v{details.version}</span>
                  ) : null}
                </p>
              ) : null}
            </div>
            <button
              ref={closeRef}
              type="button"
              className="rtui-close"
              aria-label={t("common.close")}
              disabled={busyAction !== null}
              onClick={onClose}
              data-testid="rtui-close-btn"
            >
              ×
            </button>
          </div>

          {details === undefined ? (
            <p className="rtui-note" data-testid="rtui-managed-loading">{t("common.loading")}</p>
          ) : details === null ? (
            <p className="rtui-lede" data-testid="rtui-managed-gone">{t("managed.gone")}</p>
          ) : (
            <>
              <dl className="rtui-dl" data-testid="rtui-managed-relations">
                <dt>{t("managed.relation.management")}</dt>
                <dd>
                  {management ? (
                    <>
                      {t(management[0])}
                      {management[1] && (details.management !== "this-desktop" || details.lifecycle === "running") ? (
                        <small>{t(management[1])}</small>
                      ) : null}
                    </>
                  ) : null}
                </dd>
                <dt>{t("managed.relation.path")}</dt>
                <dd>{t(PATH_KEYS[details.path])}</dd>
              </dl>

              {details.update ? (
                <div className="rtui-section" data-testid="rtui-managed-update-section">
                  <p className="rtui-lede">{t("managed.updateAvailable")}</p>
                  <dl className="rtui-dl">
                    <dt>Node</dt>
                    <dd>{t("managed.updateVersions", details.update.node)}</dd>
                    <dt>Console</dt>
                    <dd>{t("managed.updateVersions", details.update.console)}</dd>
                  </dl>
                </div>
              ) : null}

              {details.failure ? (
                <p className="rtui-error" role="alert" data-testid="rtui-managed-failure">
                  {t(details.unverified ? "managed.failure.unverified" : FAILURE_KEYS[details.failure])}
                </p>
              ) : null}

              {actionError && !confirming ? (
                <p className="rtui-error" role="alert" data-testid="rtui-managed-action-error">
                  {actionError}
                </p>
              ) : null}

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

              <div className="rtui-actions" data-testid="rtui-managed-actions">
                {details.update ? (
                  <button
                    type="button"
                    className="rtui-btn rtui-btn--primary"
                    disabled={busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("update"); }}
                    data-testid="rtui-action-update"
                  >
                    {t("managed.update")}
                  </button>
                ) : null}
                {details.actions.includes("start") ? (
                  <button
                    type="button"
                    className="rtui-btn rtui-btn--primary"
                    disabled={busyAction !== null}
                    onClick={() => { void runDirectStart(); }}
                    data-testid="rtui-action-start"
                  >
                    {t("managed.start")}
                  </button>
                ) : null}
                {details.actions.includes("restart") ? (
                  <button
                    type="button"
                    className="rtui-btn"
                    disabled={busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("restart"); }}
                    data-testid="rtui-action-restart"
                  >
                    {t("managed.restart")}
                  </button>
                ) : null}
                {details.actions.includes("stop") ? (
                  <button
                    type="button"
                    className="rtui-btn"
                    disabled={busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("stop"); }}
                    data-testid="rtui-action-stop"
                  >
                    {t("managed.stop")}
                  </button>
                ) : null}
                {details.takeover ? (
                  <button
                    type="button"
                    className="rtui-btn"
                    disabled={busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("takeover"); }}
                    data-testid="rtui-action-takeover"
                  >
                    {t("managed.takeover")}
                  </button>
                ) : null}
                {details.removable ? (
                  <button
                    type="button"
                    className="rtui-btn rtui-btn--quiet"
                    disabled={busyAction !== null}
                    onClick={() => { setActionError(null); setConfirming("unmanage"); }}
                    data-testid="rtui-action-unmanage"
                  >
                    {t("managed.unmanage")}
                  </button>
                ) : null}
              </div>

              {details.home && details.management === "this-desktop" ? (
                <p className="rtui-note" data-testid="rtui-home-stop-note">{t("managed.homeStopNote")}</p>
              ) : null}
            </>
          )}

          <div className="rtui-footer">
            <button
              type="button"
              className="rtui-btn"
              disabled={busyAction !== null}
              onClick={() => { void handleOpenLogsFolder(); }}
              data-testid="rtui-action-open-logs"
            >
              {t("managed.openLogs")}
            </button>
          </div>
        </div>
      </div>

      {confirming ? (
        <ConfirmDialog
          question={t(confirmQuestionKey[confirming])}
          cancelLabel={t("common.cancel")}
          confirmLabel={t(confirmLabelKey[confirming])}
          danger={confirming === "stop" || confirming === "unmanage"}
          busy={busyAction !== null}
          error={actionError}
          onCancel={() => {
            setActionError(null);
            setConfirming(null);
          }}
          onConfirm={() => {
            void runConfirmedAction(confirming);
          }}
        />
      ) : null}
    </PopupPortal>
  );
}
