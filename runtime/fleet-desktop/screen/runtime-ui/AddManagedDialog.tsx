import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import { tRuntimeUi, type RuntimeUiMessageKey } from "./messages.js";
import type {
  BridgeManagedFailure,
  BridgeWslDistro,
  BridgeWslInspection,
  RuntimeUiLocale,
} from "./types.js";

const EXISTING_KEYS: Partial<Record<BridgeWslInspection["existing"], RuntimeUiMessageKey>> = {
  stale: "wsl.existing.stale",
  cli: "wsl.existing.cli",
  "this-desktop": "wsl.existing.this-desktop",
  "other-desktop": "wsl.existing.other-desktop",
  unknown: "wsl.existing.unknown",
};

const FAILURE_KEYS: Record<BridgeManagedFailure, RuntimeUiMessageKey> = {
  "build-tools": "managed.failure.build-tools",
  download: "managed.failure.download",
  install: "managed.failure.install",
  start: "managed.failure.start",
  "other-owner": "managed.failure.other-owner",
  stop: "managed.failure.stop",
};

type WslDialogStep = "pick" | "checking" | "plan" | "progress";

type WslProgressStage =
  | "adding"
  | "added-ready"
  | "added-missing-tools"
  | "starting"
  | "running"
  | "failed";

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}

export interface AddManagedDialogProps {
  readonly bridge: DesktopBridgeClient;
  readonly locale: RuntimeUiLocale;
  readonly placement?: "inline" | "popup-layer";
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly initialDistro?: string;
  readonly onAdded?: (target: string) => void;
}

/**
 * Runtime-owned WSL managed Console registration dialog (`shell.managed.openAddManaged()`).
 *
 * - Listing distributions never wakes stopped distributions.
 * - Inspecting a stopped distribution explicitly warns before waking it.
 * - Registration adds the managed target without starting/installing yet; right after registration,
 *   the same card offers a primary Start action (Option A) unless build tools are missing.
 * - Displays zero server origins, hosts, ports, addresses, or fingerprints.
 */
export function AddManagedDialog({
  bridge,
  locale,
  placement = "popup-layer",
  onClose,
  onBack,
  initialDistro,
  onAdded,
}: AddManagedDialogProps) {
  const titleId = useId();
  const layerId = usePopupLayerId();
  const cardRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const aliveRef = useRef(true);
  const loadSeqRef = useRef(0);
  const startInitiatedRef = useRef(false);
  const isRunningRef = useRef(false);

  const [step, setStep] = useState<WslDialogStep>("pick");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [distros, setDistros] = useState<readonly BridgeWslDistro[]>([]);
  const [wsl2Unavailable, setWsl2Unavailable] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [inspection, setInspection] = useState<BridgeWslInspection | null>(null);
  const [busy, setBusy] = useState<"inspect" | "add" | "start" | null>(null);
  const [error, setError] = useState<"unusable" | "failed" | null>(null);

  const [addedTarget, setAddedTarget] = useState<string | null>(null);
  const [progressStage, setProgressStage] = useState<WslProgressStage>("adding");
  const [progressPhase, setProgressPhase] = useState<number>(0);
  const [startFailure, setStartFailure] = useState<BridgeManagedFailure | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const t = (key: RuntimeUiMessageKey, params?: Readonly<Record<string, string>>): string =>
    tRuntimeUi(locale, key, params);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const canDismiss = step === "progress" || busy === null;

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: () => {
      if (canDismiss) onClose();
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

  const fetchDistros = useCallback(
    async (mode: "initial" | "refresh"): Promise<void> => {
      const seq = ++loadSeqRef.current;
      if (mode === "initial") {
        setLoading(true);
        setListFailed(false);
        setError(null);
        setPicked(null);
        setInspection(null);
      } else {
        setRefreshing(true);
        setError(null);
      }

      if (!bridge.shell.managedWslList) {
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        setDistros([]);
        setWsl2Unavailable(false);
        setListFailed(true);
        setError("failed");
        setPicked(null);
        setInspection(null);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      try {
        const res = await bridge.shell.managedWslList();
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        if (res.ok) {
          setDistros(res.distros);
          setWsl2Unavailable(res.wsl2Unavailable === true);
          setListFailed(false);
          setError(null);
          if (mode === "initial" && res.distros.some((distro) => distro.name === initialDistro && !distro.managed)) setPicked(initialDistro!);
          if (mode === "refresh") {
            setPicked((prev) => {
              if (!prev) return null;
              const match = res.distros.find((d) => d.name === prev);
              return match && !match.managed ? prev : null;
            });
          }
        } else {
          setDistros([]);
          setWsl2Unavailable(false);
          setListFailed(true);
          setError("failed");
          setPicked(null);
          setInspection(null);
        }
      } catch {
        if (!aliveRef.current || seq !== loadSeqRef.current) return;
        setDistros([]);
        setWsl2Unavailable(false);
        setListFailed(true);
        setError("failed");
        setPicked(null);
        setInspection(null);
      } finally {
        if (aliveRef.current && seq === loadSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [bridge, initialDistro],
  );

  useEffect(() => {
    void fetchDistros("initial");
  }, [fetchDistros]);

  useEffect(() => {
    if (!addedTarget) return;
    const unsub = bridge.on.managedDetailsChanged((ev) => {
      if (!aliveRef.current || ev.target !== addedTarget || !ev.details) return;
      const details = ev.details;
      if (details.lifecycle === "running") {
        isRunningRef.current = true;
        setProgressPhase(3);
        setProgressStage("running");
        setStartFailure(null);
        return;
      }
      if (!startInitiatedRef.current) return;
      if (details.lifecycle === "failed" || details.failure !== null) {
        setStartFailure(details.failure);
        setProgressStage("failed");
      } else if (details.installing) {
        setProgressPhase(1);
        setProgressStage("starting");
      } else if (details.lifecycle === "starting") {
        setProgressPhase(2);
        setProgressStage("starting");
      }
    });
    return () => {
      unsub();
    };
  }, [bridge, addedTarget]);

  const isProgressActive =
    step === "progress" && (progressStage === "adding" || progressStage === "starting");

  useEffect(() => {
    if (!isProgressActive) {
      setElapsedSeconds(0);
      return;
    }
    setElapsedSeconds(0);
    const id = window.setInterval(() => {
      if (aliveRef.current) {
        setElapsedSeconds((prev) => prev + 1);
      }
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [isProgressActive, progressPhase, progressStage]);

  const selectedDistro = distros.find((item) => item.name === picked) ?? null;
  const seen = inspection && inspection.distro === picked ? inspection : null;
  const existingKey = seen ? EXISTING_KEYS[seen.existing] : undefined;

  const handleBack = (): void => {
    if (busy !== null || !onBack) return;
    onClose();
    onBack();
  };

  const handleRefresh = (): void => {
    if (loading || refreshing || busy !== null) return;
    void fetchDistros("refresh");
  };

  const handleSelectDistro = (name: string): void => {
    if (busy !== null) return;
    setPicked(name);
    setInspection(null);
    setError(null);
  };

  const handleInspect = async (): Promise<void> => {
    if (!selectedDistro || busy !== null || refreshing || !bridge.shell.managedWslInspect) return;
    setBusy("inspect");
    setStep("checking");
    setError(null);
    try {
      const res = await bridge.shell.managedWslInspect({ distro: selectedDistro.name });
      if (!aliveRef.current) return;
      if (res.ok) {
        setInspection(res.inspection);
        setStep("plan");
      } else {
        setInspection(null);
        setError(res.error);
        setStep("pick");
      }
    } catch {
      if (!aliveRef.current) return;
      setInspection(null);
      setError("failed");
      setStep("pick");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const handleAdd = async (): Promise<void> => {
    if (!seen || busy !== null || !bridge.shell.managedWslAdd) return;
    setBusy("add");
    setError(null);
    setStep("progress");
    setProgressStage("adding");
    setProgressPhase(0);
    try {
      const res = await bridge.shell.managedWslAdd({ distro: seen.distro });
      if (!aliveRef.current) return;
      if (res.ok) {
        onAdded?.(res.target);
        setAddedTarget(res.target);
        setProgressPhase(1);
        const needsToolsToInstall = seen.runtime === "missing" && seen.missingTools.length > 0;
        setProgressStage(needsToolsToInstall ? "added-missing-tools" : "added-ready");
      } else {
        setStep("plan");
        setError(res.error);
      }
    } catch {
      if (!aliveRef.current) return;
      setStep("plan");
      setError("failed");
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const handleStart = async (): Promise<void> => {
    if (!addedTarget || progressStage !== "added-ready" || busy !== null) return;
    startInitiatedRef.current = true;
    setBusy("start");
    setStartFailure(null);
    setProgressStage("starting");
    setProgressPhase(seen?.runtime === "ready" ? 2 : 1);
    let runFailed = false;
    try {
      const res = await bridge.shell.managedRun({ target: addedTarget, action: "start" });
      if (!aliveRef.current) return;
      if (!res.ok) {
        runFailed = true;
      }
    } catch {
      if (!aliveRef.current) return;
      runFailed = true;
    }

    let reconciled = false;
    if (!isRunningRef.current && bridge.shell.managedGetDetails) {
      try {
        const res = await bridge.shell.managedGetDetails({ target: addedTarget });
        if (!aliveRef.current) return;
        const details = res.details;
        if (details && !isRunningRef.current) {
          if (details.lifecycle === "running") {
            isRunningRef.current = true;
            setProgressPhase(3);
            setProgressStage("running");
            setStartFailure(null);
            reconciled = true;
          } else if (details.lifecycle === "failed" || details.failure !== null) {
            setStartFailure(details.failure);
            setProgressStage("failed");
            reconciled = true;
          } else if (details.installing) {
            setProgressPhase(1);
            setProgressStage("starting");
          } else if (details.lifecycle === "starting") {
            setProgressPhase(2);
            setProgressStage("starting");
          }
        }
      } catch {
        if (!aliveRef.current) return;
      }
    }

    if (!aliveRef.current) return;
    if (runFailed && !reconciled && !isRunningRef.current) {
      setProgressStage("failed");
    }
    setBusy(null);
  };

  const showBack = Boolean(onBack) && step === "pick";
  const isEmpty = !loading && !listFailed && distros.length === 0;
  const showSteps = !(step === "pick" && !loading && (isEmpty || listFailed));
  const stepIndex = step === "pick" ? 0 : step === "checking" ? 1 : step === "plan" ? 2 : 3;
  const showWsl2Unavailable =
    wsl2Unavailable && distros.length > 0 && distros.every((d) => d.version !== 2);

  const stepLabels: readonly string[] = [
    t("wsl.step.pick"),
    t("wsl.step.check"),
    t("wsl.step.add"),
  ];

  const progressItems: readonly {
    readonly active: string;
    readonly done: string;
  }[] = [
    { active: t("wsl.progress.adding"), done: t("wsl.progress.added") },
    { active: t("wsl.progress.installing"), done: t("wsl.progress.installed") },
    { active: t("wsl.progress.starting"), done: t("wsl.progress.started") },
    { active: t("wsl.progress.running"), done: t("wsl.progress.running") },
  ];

  const showOnlyAddProgress =
    progressStage === "adding"
    || progressStage === "added-ready"
    || progressStage === "added-missing-tools";
  const visibleProgressItems = showOnlyAddProgress ? progressItems.slice(0, 1) : progressItems;
  const isProgressDone =
    progressStage === "added-ready"
    || progressStage === "added-missing-tools"
    || progressStage === "running";

  const selectedVersionLabel = selectedDistro
    ? selectedDistro.version === null
      ? "WSL"
      : `WSL ${selectedDistro.version}`
    : null;

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div
        className="rtui-scrim rtui-scrim--add"
        role="presentation"
        data-testid="rtui-add-managed-scrim"
        data-placement={placement}
      >
        <div
          ref={cardRef}
          className="rtui-dialog rtui-dialog--add"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid="rtui-add-managed-dialog"
          data-locale={locale}
        >
          <div className="rtui-add-head">
            {showBack ? (
              <button
                type="button"
                className="rtui-add-icon-btn"
                aria-label={t("common.back")}
                disabled={busy !== null}
                onClick={handleBack}
                data-testid="rtui-back-btn"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 3.5L5.5 8l4.5 4.5" />
                </svg>
              </button>
            ) : null}
            <h2 id={titleId} className="rtui-add-title">{t("wsl.title")}</h2>
            <button
              ref={closeRef}
              type="button"
              className="rtui-add-icon-btn"
              aria-label={t("common.close")}
              disabled={!canDismiss}
              onClick={onClose}
              data-testid="rtui-close-btn"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>

          <div className="rtui-add-body">
            {showSteps ? (
              <ol className="rtui-add-steps" aria-label={t("wsl.stepsLabel")} data-testid="rtui-wsl-steps">
                {stepLabels.map((label, idx) => {
                  const statusClass = idx < stepIndex ? "is-done" : idx === stepIndex ? "is-cur" : "";
                  return (
                    <li
                      key={label}
                      className={statusClass}
                      aria-current={idx === stepIndex ? "step" : undefined}
                    >
                      <span className="rtui-add-step-num" aria-hidden="true">{idx + 1}</span>
                      {label}
                    </li>
                  );
                })}
              </ol>
            ) : null}

            {(step === "pick" || step === "checking") ? (
              loading ? (
                <p className="rtui-note" data-testid="rtui-wsl-loading">{t("common.loading")}</p>
              ) : listFailed ? (
                error ? (
                  <p className="rtui-error" role="alert" data-testid="rtui-wsl-error">
                    {t(error === "unusable" ? "wsl.errorUnusable" : "wsl.errorFailed")}
                  </p>
                ) : null
              ) : isEmpty ? (
                <div className="rtui-add-callout is-info" data-testid="rtui-wsl-empty">
                  <span className="rtui-add-callout-title">{t("wsl.empty")}</span>
                  <p>{t("wsl.emptyBody")}</p>
                </div>
              ) : (
                <>
                  <div className="rtui-add-listhead">
                    <span>{t("wsl.listHeading")}</span>
                    <button
                      type="button"
                      className="rtui-add-icon-btn"
                      aria-label={t("wsl.refreshAria")}
                      title={t("wsl.refreshAria")}
                      disabled={busy !== null || refreshing}
                      onClick={handleRefresh}
                      data-testid="rtui-wsl-refresh-btn"
                    >
                      {refreshing ? (
                        <span className="rtui-add-spin" aria-hidden="true" />
                      ) : (
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M13 8a5 5 0 1 1-1.4-3.5M13 2.5v2.6h-2.6" />
                        </svg>
                      )}
                    </button>
                  </div>

                  <ul
                    className="rtui-add-choices"
                    role="radiogroup"
                    aria-label={t("wsl.listHeading")}
                    data-testid="rtui-wsl-list"
                  >
                    {distros.map((item) => {
                      const isPicked = item.name === picked;
                      const statusLabel = item.managed
                        ? t("wsl.managed")
                        : item.running
                          ? t("wsl.running")
                          : t("wsl.stopped");
                      const versionLabel = item.version === null ? "WSL" : `WSL ${item.version}`;
                      const isCheckingThis = isPicked && step === "checking";
                      return (
                        <li key={item.name}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={isPicked}
                            className={`rtui-add-distro${isPicked ? " is-picked" : ""}`}
                            disabled={item.managed || busy !== null}
                            onClick={() => handleSelectDistro(item.name)}
                            data-testid={`rtui-wsl-distro-${item.name}`}
                          >
                            <span className="rtui-add-radio" aria-hidden="true" />
                            <span className="rtui-add-distro-main">
                              <b>{item.name}</b>
                              <small>{versionLabel}</small>
                            </span>
                            {isCheckingThis ? (
                              <span className="rtui-add-state is-busy">
                                <span className="rtui-add-spin" aria-hidden="true" />
                                {t("wsl.checking")}
                              </span>
                            ) : (
                              <span className={`rtui-add-state${item.running && !item.managed ? " is-run" : ""}`}>
                                <i aria-hidden="true" />
                                {statusLabel}
                              </span>
                            )}
                            {isPicked && !item.running && step === "pick" ? (
                              <span className="rtui-add-inline-note" data-testid="rtui-wsl-wake-note">
                                {t("wsl.wakeNote")}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  {showWsl2Unavailable ? (
                    <p className="rtui-add-note-sm" data-testid="rtui-wsl-wsl2-unavailable">
                      {t("wsl.wsl2Unavailable")}
                    </p>
                  ) : null}

                  {error ? (
                    <p className="rtui-error" role="alert" data-testid="rtui-wsl-error">
                      {t(error === "unusable" ? "wsl.errorUnusable" : "wsl.errorFailed")}
                    </p>
                  ) : null}
                </>
              )
            ) : null}

            {step === "plan" && seen ? (
              <div className="rtui-add-plan" data-testid="rtui-wsl-plan">
                <dl className="rtui-add-facts">
                  <div>
                    <dt>{t("wsl.distro")}</dt>
                    <dd data-testid="rtui-wsl-distro-fact">
                      {seen.distro}
                      {selectedVersionLabel ? <small>{selectedVersionLabel}</small> : null}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("wsl.user")}</dt>
                    <dd data-testid="rtui-wsl-user">
                      {seen.user}
                      {seen.user === "root" ? (
                        <small className="rtui-add-warn" data-testid="rtui-wsl-root-warning">
                          {t("wsl.rootWarning")}
                        </small>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("wsl.runtime")}</dt>
                    <dd>
                      {seen.runtime === "ready" ? (
                        t("wsl.runtimeReady")
                      ) : (
                        <>
                          {t("wsl.runtimeMissingShort")}
                          <small>{t("wsl.runtimeMissingDuration")}</small>
                          {seen.runtimeDirectory ? (
                            <span className="rtui-add-path" data-testid="rtui-wsl-runtime-path">
                              {seen.runtimeDirectory}
                            </span>
                          ) : null}
                        </>
                      )}
                      {seen.runtime === "missing" && seen.missingTools.length > 0 ? (
                        <small className="rtui-add-warn" data-testid="rtui-wsl-missing-tools">
                          {t("wsl.tools", { tools: seen.missingTools.join(", ") })}
                        </small>
                      ) : null}
                    </dd>
                  </div>
                  {existingKey || seen.ownFleet ? (
                    <div>
                      <dt>{t("wsl.found")}</dt>
                      <dd>
                        {existingKey ? t(existingKey) : null}
                        {seen.ownFleet ? <small>{t("wsl.ownFleet")}</small> : null}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                {error ? (
                  <p className="rtui-error" role="alert" data-testid="rtui-wsl-error">
                    {t(error === "unusable" ? "wsl.errorUnusable" : "wsl.errorFailed")}
                  </p>
                ) : null}
              </div>
            ) : null}

            {step === "progress" ? (
              <div className="rtui-add-progress-wrap" data-testid="rtui-wsl-progress">
                <ul className="rtui-add-progress">
                  {visibleProgressItems.map((item, idx) => {
                    const ok = idx < progressPhase || isProgressDone;
                    const on = idx === progressPhase && !ok && progressStage !== "failed";
                    return (
                      <li key={item.done} className={ok ? "is-ok" : on ? "is-on" : ""}>
                        <span className="rtui-add-mk" aria-hidden="true">
                          {ok ? (
                            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M3.5 8.5l3 3 6-7" />
                            </svg>
                          ) : on ? (
                            <span className="rtui-add-spin" />
                          ) : (
                            <span className="rtui-add-dot" />
                          )}
                        </span>
                        <span>{ok ? item.done : item.active}</span>
                        {on ? (
                          <span className="rtui-add-elapsed" data-testid="rtui-wsl-elapsed">
                            {t("wsl.progress.elapsed", { time: formatElapsed(elapsedSeconds) })}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>

                {progressStage === "added-ready" ? (
                  <div className="rtui-add-callout is-done" data-testid="rtui-wsl-added-ready">
                    <span className="rtui-add-callout-title">{t("wsl.addedReadyTitle")}</span>
                    <p>{t("wsl.addedReadyBody")}</p>
                  </div>
                ) : progressStage === "added-missing-tools" ? (
                  <div className="rtui-add-callout is-warn" data-testid="rtui-wsl-added-missing-tools">
                    <span className="rtui-add-callout-title">{t("wsl.addedMissingToolsTitle")}</span>
                  </div>
                ) : progressStage === "running" ? (
                  <div className="rtui-add-callout is-done" data-testid="rtui-wsl-running">
                    <span className="rtui-add-callout-title">{t("wsl.runningTitle")}</span>
                    <p>{t("wsl.runningBody")}</p>
                  </div>
                ) : progressStage === "failed" ? (
                  <p className="rtui-error" role="alert" data-testid="rtui-wsl-start-error">
                    {t(startFailure ? FAILURE_KEYS[startFailure] : "managed.actionFailed")}
                  </p>
                ) : (
                  <p className="rtui-add-note-sm" data-testid="rtui-wsl-background-note">
                    {t("wsl.progress.backgroundNote")}
                  </p>
                )}
              </div>
            ) : null}
          </div>

          <div className="rtui-add-foot">
            <span className="rtui-add-grow" />
            {(step === "pick" || step === "checking") ? (
              loading ? (
                <button
                  type="button"
                  className="rtui-add-btn rtui-add-btn--quiet"
                  onClick={onClose}
                >
                  {t("common.close")}
                </button>
              ) : listFailed ? (
                <>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--quiet"
                    disabled={busy !== null}
                    onClick={onClose}
                  >
                    {t("common.close")}
                  </button>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--primary"
                    disabled={busy !== null}
                    onClick={() => { void fetchDistros("initial"); }}
                    data-testid="rtui-wsl-retry-btn"
                  >
                    {t("wsl.retry")}
                  </button>
                </>
              ) : isEmpty ? (
                <>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--quiet"
                    onClick={onClose}
                  >
                    {t("common.close")}
                  </button>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--primary"
                    disabled={refreshing}
                    onClick={handleRefresh}
                    data-testid="rtui-wsl-empty-refresh-btn"
                  >
                    {refreshing ? <span className="rtui-add-spin" aria-hidden="true" /> : null}
                    {t("wsl.refresh")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--quiet"
                    disabled={busy !== null}
                    onClick={onClose}
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    className="rtui-add-btn rtui-add-btn--primary"
                    disabled={!selectedDistro || busy !== null || refreshing}
                    onClick={() => { void handleInspect(); }}
                    data-testid="rtui-wsl-inspect-btn"
                  >
                    {busy === "inspect" ? (
                      <>
                        <span className="rtui-add-spin" aria-hidden="true" />
                        {t("wsl.checking")}
                      </>
                    ) : selectedDistro && !selectedDistro.running ? (
                      t("wsl.checkWake")
                    ) : (
                      t("wsl.check")
                    )}
                  </button>
                </>
              )
            ) : step === "plan" ? (
              <>
                <button
                  type="button"
                  className="rtui-add-btn rtui-add-btn--quiet"
                  disabled={busy !== null}
                  onClick={onClose}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="rtui-add-btn rtui-add-btn--primary"
                  disabled={busy !== null}
                  onClick={() => { void handleAdd(); }}
                  data-testid="rtui-wsl-add-btn"
                >
                  {busy === "add" ? t("wsl.adding") : t("wsl.add")}
                </button>
              </>
            ) : progressStage === "added-ready" ? (
              <>
                <button
                  type="button"
                  className="rtui-add-btn rtui-add-btn--quiet"
                  disabled={busy !== null}
                  onClick={onClose}
                  data-testid="rtui-wsl-done-close-btn"
                >
                  {t("common.close")}
                </button>
                <button
                  type="button"
                  className="rtui-add-btn rtui-add-btn--primary"
                  disabled={busy !== null}
                  onClick={() => { void handleStart(); }}
                  data-testid="rtui-wsl-start-btn"
                >
                  {t("managed.start")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className={`rtui-add-btn ${isProgressDone || progressStage === "failed" ? "rtui-add-btn--primary" : "rtui-add-btn--quiet"}`}
                onClick={onClose}
                data-testid="rtui-wsl-done-close-btn"
              >
                {t("common.close")}
              </button>
            )}
          </div>
        </div>
      </div>
    </PopupPortal>
  );
}
