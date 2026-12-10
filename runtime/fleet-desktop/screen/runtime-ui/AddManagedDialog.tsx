import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useEffect, useId, useRef, useState } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import { tRuntimeUi, type RuntimeUiMessageKey } from "./messages.js";
import type { BridgeWslDistro, BridgeWslInspection, RuntimeUiLocale } from "./types.js";

const EXISTING_KEYS: Partial<Record<BridgeWslInspection["existing"], RuntimeUiMessageKey>> = {
  stale: "wsl.existing.stale",
  cli: "wsl.existing.cli",
  "this-desktop": "wsl.existing.this-desktop",
  "other-desktop": "wsl.existing.other-desktop",
  unknown: "wsl.existing.unknown",
};

export interface AddManagedDialogProps {
  readonly bridge: DesktopBridgeClient;
  readonly locale: RuntimeUiLocale;
  readonly placement?: "inline" | "popup-layer";
  readonly onClose: () => void;
  readonly onAdded?: (target: string) => void;
}

/**
 * Runtime-owned WSL managed Console registration dialog (`shell.managed.openAddManaged()`).
 *
 * - Listing distributions never wakes stopped distributions.
 * - Inspecting a stopped distribution explicitly warns before waking it.
 * - Registration adds the managed target without starting/installing yet (install & start happen
 *   from the Console's own start/details controls).
 * - Displays zero server origins, hosts, ports, addresses, or fingerprints.
 */
export function AddManagedDialog({
  bridge,
  locale,
  placement = "popup-layer",
  onClose,
  onAdded,
}: AddManagedDialogProps) {
  const titleId = useId();
  const layerId = usePopupLayerId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [listFailed, setListFailed] = useState(false);
  const [distros, setDistros] = useState<readonly BridgeWslDistro[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [inspection, setInspection] = useState<BridgeWslInspection | null>(null);
  const [busy, setBusy] = useState<"inspect" | "add" | null>(null);
  const [error, setError] = useState<"unusable" | "failed" | null>(null);

  const t = (key: RuntimeUiMessageKey, params?: Readonly<Record<string, string>>): string =>
    tRuntimeUi(locale, key, params);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: () => {
      if (!busy) onClose();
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
    setLoading(true);
    setListFailed(false);
    setError(null);
    setPicked(null);
    setInspection(null);
    const load = async (): Promise<void> => {
      if (!bridge.shell.managedWslList) {
        if (active) {
          setDistros([]);
          setListFailed(true);
          setError("failed");
          setLoading(false);
        }
        return;
      }
      try {
        const res = await bridge.shell.managedWslList();
        if (!active) return;
        if (res.ok) {
          setDistros(res.distros);
          setListFailed(false);
          setError(null);
        } else {
          setDistros([]);
          setListFailed(true);
          setError("failed");
        }
      } catch {
        if (!active) return;
        setDistros([]);
        setListFailed(true);
        setError("failed");
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [bridge, loadAttempt]);

  const selectedDistro = distros.find((item) => item.name === picked) ?? null;
  const seen = inspection && inspection.distro === picked ? inspection : null;
  const existingKey = seen ? EXISTING_KEYS[seen.existing] : undefined;

  const handleSelectDistro = (name: string): void => {
    if (busy) return;
    setPicked(name);
    setError(null);
  };

  const handleInspect = async (): Promise<void> => {
    if (!selectedDistro || busy || !bridge.shell.managedWslInspect) return;
    setBusy("inspect");
    setError(null);
    try {
      const res = await bridge.shell.managedWslInspect({ distro: selectedDistro.name });
      if (res.ok) {
        setInspection(res.inspection);
      } else {
        setInspection(null);
        setError(res.error);
      }
    } catch {
      setInspection(null);
      setError("failed");
    } finally {
      setBusy(null);
    }
  };

  const handleAdd = async (): Promise<void> => {
    if (!seen || busy || !bridge.shell.managedWslAdd) return;
    setBusy("add");
    setError(null);
    try {
      const res = await bridge.shell.managedWslAdd({ distro: seen.distro });
      if (res.ok) {
        onAdded?.(res.target);
        onClose();
      } else {
        setError(res.error);
      }
    } catch {
      setError("failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="rtui-scrim" role="presentation" data-testid="rtui-add-managed-scrim" data-placement={placement}>
        <div
          ref={cardRef}
          className="rtui-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid="rtui-add-managed-dialog"
          data-locale={locale}
        >
          <div className="rtui-head">
            <div className="rtui-title-group">
              <h2 id={titleId} className="rtui-title">{t("wsl.title")}</h2>
            </div>
            <button
              ref={closeRef}
              type="button"
              className="rtui-close"
              aria-label={t("common.close")}
              disabled={busy !== null}
              onClick={onClose}
              data-testid="rtui-close-btn"
            >
              ×
            </button>
          </div>

          <p className="rtui-lede">{t("wsl.lede")}</p>

          {loading ? (
            <p className="rtui-note" data-testid="rtui-wsl-loading">{t("common.loading")}</p>
          ) : listFailed ? null : distros.length === 0 ? (
            <p className="rtui-note" data-testid="rtui-wsl-empty">{t("wsl.empty")}</p>
          ) : (
            <ul className="rtui-wsl-list" data-testid="rtui-wsl-list">
              {distros.map((item) => {
                const isPicked = item.name === picked;
                const statusLabel = item.managed
                  ? t("wsl.managed")
                  : item.running
                    ? t("wsl.running")
                    : t("wsl.stopped");
                const versionLabel = item.version === null ? "WSL" : `WSL ${item.version}`;
                return (
                  <li key={item.name}>
                    <button
                      type="button"
                      className={`rtui-wsl-row${isPicked ? " is-picked" : ""}`}
                      aria-pressed={isPicked}
                      disabled={item.managed || busy !== null}
                      onClick={() => handleSelectDistro(item.name)}
                      data-testid={`rtui-wsl-distro-${item.name}`}
                    >
                      <b>{item.name}</b>
                      <small>{versionLabel} · {statusLabel}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {selectedDistro && !seen ? (
            <div className="rtui-step" data-testid="rtui-wsl-inspect-step">
              {!selectedDistro.running ? (
                <p className="rtui-note" data-testid="rtui-wsl-wake-note">{t("wsl.wakeNote")}</p>
              ) : null}
              <div className="rtui-actions">
                <button
                  type="button"
                  className="rtui-btn"
                  disabled={busy !== null}
                  onClick={() => { void handleInspect(); }}
                  data-testid="rtui-wsl-inspect-btn"
                >
                  {busy === "inspect"
                    ? t("wsl.checking")
                    : selectedDistro.running
                      ? t("wsl.check")
                      : t("wsl.checkWake")}
                </button>
              </div>
            </div>
          ) : null}

          {seen ? (
            <div className="rtui-step" data-testid="rtui-wsl-plan">
              <dl className="rtui-dl">
                <dt>{t("wsl.user")}</dt>
                <dd data-testid="rtui-wsl-user">{seen.user}</dd>
                <dt>{t("wsl.runtime")}</dt>
                <dd>
                  {seen.runtime === "ready" ? t("wsl.runtimeReady") : seen.runtimeDirectory
                    ? t("wsl.runtimeMissingAt", { path: seen.runtimeDirectory })
                    : t("wsl.runtimeMissing")}
                  {seen.runtime === "missing" && seen.missingTools.length > 0 ? (
                    <small className="rtui-warn" data-testid="rtui-wsl-missing-tools">
                      {t("wsl.tools", { tools: seen.missingTools.join(", ") })}
                    </small>
                  ) : null}
                </dd>
                {existingKey || seen.ownFleet ? (
                  <>
                    <dt>{t("wsl.found")}</dt>
                    <dd>
                      {existingKey ? t(existingKey) : null}
                      {seen.ownFleet ? <small>{t("wsl.ownFleet")}</small> : null}
                    </dd>
                  </>
                ) : null}
              </dl>
              <div className="rtui-actions">
                <button
                  type="button"
                  className="rtui-btn rtui-btn--primary"
                  disabled={busy !== null}
                  onClick={() => { void handleAdd(); }}
                  data-testid="rtui-wsl-add-btn"
                >
                  {busy === "add" ? t("wsl.adding") : t("wsl.add")}
                </button>
              </div>
            </div>
          ) : null}

          {error ? (
            <p className="rtui-error" role="alert" data-testid="rtui-wsl-error">
              {t(error === "unusable" ? "wsl.errorUnusable" : "wsl.errorFailed")}
            </p>
          ) : null}

          {!loading && listFailed ? (
            <div className="rtui-actions">
              <button
                type="button"
                className="rtui-btn"
                disabled={busy !== null}
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                data-testid="rtui-wsl-retry-btn"
              >
                {t("wsl.retry")}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </PopupPortal>
  );
}
