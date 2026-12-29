import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  OBJECTIVE_PHONE_HANDOFF_SEND_PATH,
  OBJECTIVE_PHONE_HANDOFF_TARGETS_PATH,
  isPhoneHandoffDeviceKind,
  type ObjectivePhoneHandoffErrorCode,
  type ObjectivePhoneHandoffSendSuccess,
  type ObjectivePhoneHandoffTarget,
} from "@fleet-console/protocol/features/objectives/shared/phone-handoff";
import { PopupPortal, usePopupDismiss, usePopupLayerId, type PopupDismissReason } from "@fleet-console/ui/popup-layer";
import { useViewportFit } from "@fleet-console/ui/react";

import { useT } from "../../../core/client/src/i18n/index.js";
import { getServerStorePresence } from "../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { objectivesApi } from "../../objectives/client/objectives-state.js";
import { CaptionTipHost } from "@fleet-console/ui/caption-actions";
import { PresenceDeviceGlyph } from "../../workbench/client/sidebar/sidebar-presence-avatars.js";

const subscribeNone = () => () => {};
const noSnapshot = () => null;

const PhoneContinueGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4.2" y="1.8" width="7.6" height="12.4" rx="1.7" />
    <path d="M7.1 11.8h1.8" />
    <path d="M6.6 6.8h3.1M8.4 5.3l1.5 1.5-1.5 1.5" />
  </svg>
);

function parseTargets(raw: unknown): readonly ObjectivePhoneHandoffTarget[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const list = (raw as { readonly targets?: unknown }).targets;
  if (!Array.isArray(list)) return [];
  const parsed: ObjectivePhoneHandoffTarget[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.deviceId === "string"
      && item.deviceId.length > 0
      && typeof item.name === "string"
      && item.name.trim().length > 0
      && isPhoneHandoffDeviceKind(item.kind)
    ) {
      parsed.push({ deviceId: item.deviceId, name: item.name, kind: item.kind });
    }
  }
  return parsed;
}

function parseSendSuccess(raw: unknown, target: ObjectivePhoneHandoffTarget): ObjectivePhoneHandoffSendSuccess | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.ok !== true) return null;
  if (record.deviceId !== target.deviceId) return null;
  if (record.kind !== target.kind) return null;
  if (typeof record.handoffId !== "string" || record.handoffId.length === 0) return null;
  if (typeof record.deviceName !== "string" || record.deviceName.trim().length === 0) return null;
  if (typeof record.sentAt !== "number" || !Number.isSafeInteger(record.sentAt) || record.sentAt < 1) return null;
  return {
    ok: true,
    handoffId: record.handoffId,
    deviceId: target.deviceId,
    deviceName: record.deviceName,
    kind: target.kind,
    sentAt: record.sentAt,
  };
}

function serverAllowsHandoff(activeServer: ServerStore | null): boolean {
  if (!activeServer) return true;
  return activeServer.isOpen() && !activeServer.isReadOnly();
}

async function postPhoneHandoff(
  activeServer: ServerStore | null,
  fullPath: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response | null> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  };
  if (activeServer) {
    if (!activeServer.isOpen() || activeServer.isReadOnly()) return null;
    return activeServer.request(fullPath, init);
  }
  const api = objectivesApi();
  if (!api) return null;
  const relative = fullPath.startsWith("/api/v1") ? fullPath.slice("/api/v1".length) : fullPath;
  return api.fetch(relative, init);
}

interface HandoffFeedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

export interface CommandBoardPhoneHandoffProps {
  readonly commodoreId: string;
  readonly objectiveId: string;
  readonly activeServer: ServerStore | null;
}

/**
 * Shared "Continue on phone" entry point rendered inside `CommandBoardCardSheet`'s topbar.
 * Lists only eligible online full-control phones connected to THIS Console and closes
 * cleanly without closing the underlying Objective Detail sheet (including narrow drawers).
 */
export function CommandBoardPhoneHandoff({
  commodoreId,
  objectiveId,
  activeServer,
}: CommandBoardPhoneHandoffProps) {
  const t = useT();
  const menuId = useId();
  const layerId = usePopupLayerId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const fetchSeqRef = useRef(0);
  const sendSeqRef = useRef(0);
  const sendAbortRef = useRef<AbortController | null>(null);
  const scrimSuppressCleanupRef = useRef<(() => void) | null>(null);
  const contextRef = useRef({ activeServer, commodoreId, objectiveId });
  contextRef.current = { activeServer, commodoreId, objectiveId };

  const subscribeConnection = useCallback((listener: () => void) => {
    if (!activeServer) return () => {};
    const offStatus = activeServer.connection.status.subscribe(listener);
    const offAccess = activeServer.connection.access?.subscribe(listener);
    return () => {
      offStatus();
      offAccess?.();
    };
  }, [activeServer]);
  const connectionAllowed = useSyncExternalStore(
    subscribeConnection,
    () => serverAllowsHandoff(activeServer),
    () => serverAllowsHandoff(activeServer),
  );

  const presenceClient = useMemo(() => (activeServer ? getServerStorePresence(activeServer) : null), [activeServer]);
  const presenceSnapshot = useSyncExternalStore(
    presenceClient?.subscribe ?? subscribeNone,
    presenceClient?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );

  const onlineMobileKey = useMemo(() => {
    if (!presenceSnapshot?.supported) return null;
    return presenceSnapshot.devices
      .filter((device) => isPhoneHandoffDeviceKind(device.kind) && device.state === "online")
      .map((device) => `${device.id}:${device.name}`)
      .sort()
      .join("|");
  }, [presenceSnapshot]);

  const [targets, setTargets] = useState<readonly ObjectivePhoneHandoffTarget[]>([]);
  const [open, setOpen] = useState(false);
  const [sendingDeviceId, setSendingDeviceId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<HandoffFeedback | null>(null);
  const [anchorPos, setAnchorPos] = useState<{ readonly top: number; readonly left: number } | null>(null);

  const clearScrimSuppressor = useCallback(() => {
    scrimSuppressCleanupRef.current?.();
    scrimSuppressCleanupRef.current = null;
  }, []);

  useEffect(() => () => {
    clearScrimSuppressor();
    sendAbortRef.current?.abort();
    sendAbortRef.current = null;
  }, [clearScrimSuppressor]);

  const refreshTargets = useCallback(async (signal?: AbortSignal) => {
    const seq = ++fetchSeqRef.current;
    const expectedServer = activeServer;
    if (!serverAllowsHandoff(expectedServer)) {
      if (contextRef.current.activeServer === expectedServer) setTargets([]);
      return;
    }
    try {
      const response = await postPhoneHandoff(expectedServer, OBJECTIVE_PHONE_HANDOFF_TARGETS_PATH, {}, signal);
      if (seq !== fetchSeqRef.current || signal?.aborted || contextRef.current.activeServer !== expectedServer) return;
      if (!response || !response.ok) {
        setTargets([]);
        return;
      }
      const data: unknown = await response.json();
      if (seq !== fetchSeqRef.current || signal?.aborted || contextRef.current.activeServer !== expectedServer) return;
      setTargets(parseTargets(data));
    } catch {
      if (seq === fetchSeqRef.current && !signal?.aborted && contextRef.current.activeServer === expectedServer) {
        setTargets([]);
      }
    }
  }, [activeServer]);

  // Clear targets immediately when switching consoles or losing permission/connection.
  useEffect(() => {
    fetchSeqRef.current += 1;
    setTargets([]);
  }, [activeServer, connectionAllowed]);

  // Isolate transient picker & send state across console / objective changes and cancel in-flight sends.
  useEffect(() => {
    sendSeqRef.current += 1;
    sendAbortRef.current?.abort();
    sendAbortRef.current = null;
    setOpen(false);
    setSendingDeviceId(null);
    setFeedback(null);
  }, [activeServer, connectionAllowed, commodoreId, objectiveId]);

  // Sync eligible targets when presence reports online mobile devices (or fallback without presence client).
  useEffect(() => {
    if (!connectionAllowed) {
      fetchSeqRef.current += 1;
      setTargets([]);
      return;
    }
    if (presenceClient && onlineMobileKey === "") {
      fetchSeqRef.current += 1;
      setTargets([]);
      return;
    }
    const controller = new AbortController();
    void refreshTargets(controller.signal);
    return () => { controller.abort(); };
  }, [activeServer, connectionAllowed, onlineMobileKey, presenceClient, refreshTargets]);

  useEffect(() => {
    if (!open || !connectionAllowed) return;
    const controller = new AbortController();
    void refreshTargets(controller.signal);
    return () => { controller.abort(); };
  }, [open, connectionAllowed, refreshTargets]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 248;
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1024;
    const left = Math.max(8, Math.min(rect.right - menuWidth, viewportWidth - menuWidth - 8));
    setAnchorPos({ top: Math.round(rect.bottom + 6), left: Math.round(left) });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const onResize = () => updatePosition();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, updatePosition]);

  useViewportFit(popoverRef, open);

  useLayoutEffect(() => {
    if (!open) return;
    const firstItem = popoverRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    (firstItem ?? popoverRef.current)?.focus({ preventScroll: true });
  }, [open]);

  const handleDismiss = useCallback((reason: PopupDismissReason, event?: Event) => {
    setOpen(false);
    if (reason === "escape") {
      triggerRef.current?.focus({ preventScroll: true });
      return;
    }
    if (reason === "outside") {
      // In narrow drawer mode, clicking the drawer scrim should close ONLY this picker,
      // never cascade into the scrim's click handler and close the Objective Detail sheet.
      const doc = event?.target instanceof Node ? event.target.ownerDocument : document;
      if (doc) {
        clearScrimSuppressor();
        const onCaptureClick = (clickEvent: MouseEvent) => {
          const target = clickEvent.target instanceof Element ? clickEvent.target : null;
          if (target?.closest(".commodore-objective-panel-scrim") !== null) {
            clickEvent.preventDefault();
            clickEvent.stopPropagation();
          }
          clearScrimSuppressor();
        };
        const timer = window.setTimeout(clearScrimSuppressor, 400);
        doc.addEventListener("click", onCaptureClick, true);
        scrimSuppressCleanupRef.current = () => {
          window.clearTimeout(timer);
          doc.removeEventListener("click", onCaptureClick, true);
        };
      }
    }
  }, [clearScrimSuppressor]);

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: popoverRef,
    anchorRefs: [triggerRef],
    outsidePolicy: "topmost",
    dismissOnEscape: true,
    dismissOnOutsidePointer: true,
    onDismiss: handleDismiss,
  });

  const errorMessageFor = useCallback((code: string | undefined): string => {
    switch (code as ObjectivePhoneHandoffErrorCode | undefined) {
      case "target_offline":
        return t("commandBoard.phoneHandoff.errorOffline");
      case "target_unauthorized":
        return t("commandBoard.phoneHandoff.errorUnauthorized");
      case "target_unsupported":
        return t("commandBoard.phoneHandoff.errorUnsupported");
      case "unknown_objective":
        return t("commandBoard.phoneHandoff.errorObjective");
      default:
        return t("commandBoard.phoneHandoff.errorFailed");
    }
  }, [t]);

  const handleSend = useCallback(async (target: ObjectivePhoneHandoffTarget) => {
    if (sendingDeviceId !== null || !serverAllowsHandoff(activeServer)) return;
    const sendSeq = ++sendSeqRef.current;
    sendAbortRef.current?.abort();
    const controller = new AbortController();
    sendAbortRef.current = controller;
    const expectedServer = activeServer;
    const expectedCommodoreId = commodoreId;
    const expectedObjectiveId = objectiveId;
    const isCurrent = () => (
      sendSeqRef.current === sendSeq
      && !controller.signal.aborted
      && contextRef.current.activeServer === expectedServer
      && contextRef.current.commodoreId === expectedCommodoreId
      && contextRef.current.objectiveId === expectedObjectiveId
      && serverAllowsHandoff(expectedServer)
    );

    setSendingDeviceId(target.deviceId);
    setFeedback(null);
    try {
      const response = await postPhoneHandoff(expectedServer, OBJECTIVE_PHONE_HANDOFF_SEND_PATH, {
        objectiveId: expectedObjectiveId,
        commodoreId: expectedCommodoreId,
        deviceId: target.deviceId,
      }, controller.signal);
      if (!isCurrent()) return;
      if (!response) {
        setFeedback({ tone: "error", text: errorMessageFor("delivery_failed") });
        void refreshTargets();
        return;
      }
      let payload: unknown = null;
      let jsonValid = true;
      try {
        payload = await response.json();
      } catch {
        jsonValid = false;
      }
      if (!isCurrent()) return;
      if (!response.ok) {
        const errorCode = jsonValid && payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as { readonly error?: unknown }).error
          : undefined;
        setFeedback({ tone: "error", text: errorMessageFor(typeof errorCode === "string" ? errorCode : undefined) });
        void refreshTargets();
        return;
      }
      const confirmed = jsonValid ? parseSendSuccess(payload, target) : null;
      if (!confirmed) {
        setFeedback({ tone: "error", text: errorMessageFor("delivery_failed") });
        void refreshTargets();
        return;
      }
      setFeedback({ tone: "ok", text: t("commandBoard.phoneHandoff.sent", { name: confirmed.deviceName }) });
    } catch {
      if (!isCurrent()) return;
      setFeedback({ tone: "error", text: errorMessageFor("delivery_failed") });
      void refreshTargets();
    } finally {
      if (sendSeqRef.current === sendSeq) {
        if (sendAbortRef.current === controller) sendAbortRef.current = null;
        setSendingDeviceId(null);
      }
    }
  }, [activeServer, commodoreId, errorMessageFor, objectiveId, refreshTargets, sendingDeviceId, t]);

  const handleMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const buttons = Array.from(
      popoverRef.current?.querySelectorAll<HTMLButtonElement>(".command-board-phone-handoff-item:not(:disabled)") ?? [],
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    const activeIndex = buttons.findIndex((button) => button === button.ownerDocument.activeElement);
    if (event.key === "Home") {
      buttons[0]?.focus();
      return;
    }
    if (event.key === "End") {
      buttons[buttons.length - 1]?.focus();
      return;
    }
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = activeIndex === -1
      ? (delta > 0 ? 0 : buttons.length - 1)
      : (activeIndex + delta + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  }, []);

  if (!connectionAllowed || (!open && targets.length === 0)) {
    return null;
  }

  const label = t("commandBoard.phoneHandoff.label");

  return (
    <>
      <CaptionTipHost label={label}>
        <button
          ref={triggerRef}
          type="button"
          className="command-board-icon-btn command-board-phone-handoff-btn"
          data-testid="command-board-phone-handoff-trigger"
          data-objective-id={objectiveId}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => {
            setFeedback(null);
            setOpen((current) => !current);
          }}
        >
          <PhoneContinueGlyph />
        </button>
      </CaptionTipHost>
      <PopupPortal open={open} mode="modal" layerId={layerId}>
        <div
          id={menuId}
          ref={popoverRef}
          className="command-board-phone-handoff-popover"
          data-testid="command-board-phone-handoff-popover"
          role="menu"
          tabIndex={-1}
          aria-label={label}
          style={anchorPos ? { top: `${anchorPos.top}px`, left: `${anchorPos.left}px` } : undefined}
          onKeyDown={handleMenuKeyDown}
        >
          <div className="command-board-phone-handoff-head">{label}</div>
          {targets.length > 0 ? (
            <div className="command-board-phone-handoff-list">
              {targets.map((target) => {
                const busy = sendingDeviceId === target.deviceId;
                const kindLabel = t(`chrome.presence.kind.${target.kind}`);
                return (
                  <button
                    key={target.deviceId}
                    type="button"
                    role="menuitem"
                    className="command-board-phone-handoff-item"
                    data-testid={`command-board-phone-handoff-device-${target.deviceId}`}
                    data-device-kind={target.kind}
                    disabled={sendingDeviceId !== null}
                    onClick={() => { void handleSend(target); }}
                  >
                    <span className="command-board-phone-handoff-icon" aria-hidden="true">
                      <PresenceDeviceGlyph kind={target.kind} />
                    </span>
                    <span className="command-board-phone-handoff-info">
                      <span className="command-board-phone-handoff-name">{target.name}</span>
                      <span className="command-board-phone-handoff-meta">
                        {busy ? t("commandBoard.phoneHandoff.sending") : kindLabel}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="command-board-phone-handoff-empty">{t("commandBoard.phoneHandoff.empty")}</p>
          )}
          {feedback ? (
            <p
              className={`command-board-phone-handoff-status is-${feedback.tone}`}
              role={feedback.tone === "error" ? "alert" : "status"}
            >
              {feedback.text}
            </p>
          ) : null}
        </div>
      </PopupPortal>
    </>
  );
}
