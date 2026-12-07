/**
 * C1: 1-line cross-space handoff banner shown directly beneath the address bar whenever
 * another browser space (`space.id !== state.spaceId`) is waiting for user action
 * (`control === "user"`). Works identically in docked and detached windows.
 */

import { useEffect, useState, type ReactElement } from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import type { ChromeTranslator } from "./messages.js";
import type { CrossSpaceHandoffModel } from "./model.js";

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, seconds);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, "0")}`;
}

export interface CrossSpaceHandoffBannerProps {
  readonly state: ChromeSnapshot;
  readonly handoff: CrossSpaceHandoffModel;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly onOpenSpaces?: () => void;
}

export function CrossSpaceHandoffBanner({
  state,
  handoff,
  t,
  actions,
  onOpenSpaces,
}: CrossSpaceHandoffBannerProps): ReactElement {
  const [now, setNow] = useState(() => Date.now());
  const hasCountdown = handoff.expiresAt !== null;

  useEffect(() => {
    if (!hasCountdown) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [hasCountdown]);

  const secondsLeft = handoff.expiresAt !== null
    ? Math.max(0, Math.ceil((handoff.expiresAt - now) / 1_000))
    : null;
  const isExpired = secondsLeft !== null && secondsLeft <= 0;
  const isLowTime = !isExpired && secondsLeft !== null && secondsLeft <= 30;
  const disabled = state.chrome !== null && !state.chrome.available && state.viewOnly === null;

  const summaryParts = [
    handoff.actor && handoff.actor !== handoff.spaceName ? handoff.actor : null,
    handoff.spaceName,
  ].filter(Boolean);
  const summaryText = summaryParts.join(" · ");
  const fullTitle = [summaryText, handoff.reason].filter(Boolean).join(" — ");
  const extraPending = Math.max(0, handoff.pendingCount - 1);

  const handleJump = (): void => {
    if (handoff.targetTabId) {
      void actions.selectTab({ surface: state.surface, tabId: handoff.targetTabId });
    } else {
      void actions.selectSpace({ surface: state.surface, spaceId: handoff.spaceId });
    }
  };

  return (
    <div
      className={`fc-handoff-banner${isExpired ? " is-expired" : isLowTime ? " is-low-time" : ""}`}
      role="region"
      aria-label={t("handoffBanner.aria", { space: handoff.spaceName })}
      data-space-id={handoff.spaceId}
      data-pending-count={handoff.pendingCount}
    >
      <span className="fc-handoff-banner-dot" aria-hidden="true" />
      <span className="fc-handoff-banner-text" title={fullTitle}>
        <span className="fc-handoff-banner-summary">{summaryText}</span>
        {handoff.reason && (
          <span className="fc-handoff-banner-reason">{` · ${handoff.reason}`}</span>
        )}
      </span>
      {extraPending > 0 && (
        <button
          className="fc-handoff-banner-more"
          type="button"
          disabled={disabled || !onOpenSpaces}
          aria-label={t("handoffBanner.morePendingAria", { count: String(handoff.pendingCount) })}
          title={t("handoffBanner.morePendingAria", { count: String(handoff.pendingCount) })}
          onClick={() => onOpenSpaces?.()}
        >
          {t("handoffBanner.morePending", { count: String(extraPending) })}
        </button>
      )}
      {secondsLeft !== null && (
        <span className={`fc-handoff-banner-countdown${isExpired ? " is-expired" : isLowTime ? " is-low" : ""}`}>
          {isExpired ? t("handoffBanner.expired") : formatCountdown(secondsLeft)}
        </span>
      )}
      <button
        className="fc-handoff-banner-go"
        type="button"
        disabled={disabled}
        onClick={handleJump}
      >
        {t("handoffBanner.goToTab")}
      </button>
    </div>
  );
}
