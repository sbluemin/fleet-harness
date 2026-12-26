import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WorldIcon } from "../../surfaces/world-icons.js";
import { playCanyonEchoSound } from "./audio.js";
import {
  CANYON_ECHO_SPOTS,
  SHOUT_CHOICES,
  countDiscoveredEchoSpots,
  getCanyonEchoSpotById,
  getCanyonEchoSpotBySlug,
  isEchoSpotDiscovered,
  pickCanyonEchoText,
  type CanyonEchoReplyLine,
  type CanyonEchoShoutId,
  type CanyonEchoSlug,
} from "./data.js";

export interface CanyonEchoOverlayProps {
  /** Active spot slug or spotId (e.g. `"bridge_span"` or `"canyon-echo:bridge_span"`). */
  readonly spotSlug?: CanyonEchoSlug | undefined;
  readonly spotId?: string | undefined;
  /** Confirmed persisted `activityRecords` from the server (never optimistically mutated). */
  readonly records: Readonly<Record<string, number>>;
  readonly locale?: string | undefined;
  readonly muted?: boolean | undefined;
  readonly audioCtx?: AudioContext | null | undefined;
  /** Set true ONLY after `storage.mutate(...)` resolved with `{ applied: true }`. */
  readonly isNewDiscovery?: boolean | undefined;
  readonly onShout?: ((slug: CanyonEchoSlug, shoutId: CanyonEchoShoutId) => void) | undefined;
  readonly onClose: () => void;
}

export function CanyonEchoOverlay({
  spotSlug,
  spotId,
  records,
  locale,
  muted = false,
  audioCtx,
  isNewDiscovery = false,
  onShout,
  onClose,
}: CanyonEchoOverlayProps) {
  const isEn = Boolean(locale?.toLowerCase().startsWith("en"));

  const spot = useMemo(() => {
    if (spotSlug) {
      const found = getCanyonEchoSpotBySlug(spotSlug);
      if (found) return found;
    }
    if (spotId) {
      const found = getCanyonEchoSpotById(spotId);
      if (found) return found;
    }
    return CANYON_ECHO_SPOTS[0]!;
  }, [spotId, spotSlug]);

  const [selectedShout, setSelectedShout] = useState<CanyonEchoShoutId>("yahoo");
  const [visibleReplies, setVisibleReplies] = useState<readonly CanyonEchoReplyLine[]>([]);
  const [echoPulseKey, setEchoPulseKey] = useState(0);
  const [journalOpen, setJournalOpen] = useState(false);
  const timersRef = useRef<number[]>([]);

  const clearScheduledReplies = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const triggerShout = useCallback(
    (shoutId: CanyonEchoShoutId) => {
      clearScheduledReplies();
      setSelectedShout(shoutId);
      setVisibleReplies([]);
      setEchoPulseKey((prev) => prev + 1);

      playCanyonEchoSound(spot.acousticProfile, shoutId, { audioCtx, muted });
      onShout?.(spot.slug, shoutId);

      const replies = spot.renderEchoReplies(shoutId, locale);
      for (const reply of replies) {
        const timerId = window.setTimeout(() => {
          setVisibleReplies((prev) => [...prev, reply]);
        }, reply.delayMs);
        timersRef.current.push(timerId);
      }
    },
    [audioCtx, clearScheduledReplies, locale, muted, onShout, spot],
  );

  // Immediately hear & see the spot's echo when opening or switching spots.
  useEffect(() => {
    triggerShout("yahoo");
    return () => {
      clearScheduledReplies();
    };
  }, [clearScheduledReplies, spot.slug, triggerShout]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const discoveredCount = countDiscoveredEchoSpots(records);
  const totalSpots = CANYON_ECHO_SPOTS.length;
  const currentConfirmedDiscovered = isEchoSpotDiscovered(records, spot.slug);
  const activeShoutChoice =
    SHOUT_CHOICES.find((choice) => choice.id === selectedShout) ?? SHOUT_CHOICES[0]!;

  return (
    <aside
      className="the-world-canyon-echo"
      role="dialog"
      aria-modal="false"
      aria-label={isEn ? "Canyon Echo Spot" : "붉은 협곡 메아리 자리"}
    >
      <header className="the-world-canyon-echo-header">
        <div className="the-world-canyon-echo-title-wrap">
          <span className="the-world-canyon-echo-icon">
            <WorldIcon name={spot.icon} size={16} tone={spot.tone} />
          </span>
          <div className="the-world-canyon-echo-heading">
            <div className="the-world-canyon-echo-title-row">
              <h2 className="the-world-canyon-echo-title">
                {pickCanyonEchoText(spot.name, locale)}
              </h2>
              {spot.isHidden ? (
                <span className="the-world-canyon-echo-badge is-hidden-spot">
                  {isEn ? "Hidden" : "숨은 자리"}
                </span>
              ) : null}
              {isNewDiscovery && currentConfirmedDiscovered ? (
                <span className="the-world-canyon-echo-badge is-new">
                  {isEn ? "Discovered" : "새로 찾음"}
                </span>
              ) : null}
            </div>
            <p className="the-world-canyon-echo-subtitle">
              {pickCanyonEchoText(spot.subtitle, locale)}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="the-world-canyon-echo-close"
          onClick={onClose}
          aria-label={isEn ? "Close echo panel" : "메아리 창 닫기"}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <div className="the-world-canyon-echo-wave-box" aria-live="polite">
        <div className="the-world-canyon-echo-call-line" key={`call-${echoPulseKey}`}>
          <span className="the-world-canyon-echo-call-label">
            {isEn ? "You" : "외침"}
          </span>
          <span className="the-world-canyon-echo-call-text">
            {pickCanyonEchoText(activeShoutChoice.label, locale)}
          </span>
        </div>

        <ol className="the-world-canyon-echo-replies">
          {visibleReplies.map((reply, index) => (
            <li
              key={`${echoPulseKey}-${index}`}
              className="the-world-canyon-echo-reply"
              data-depth={Math.min(4, index)}
            >
              <span className="the-world-canyon-echo-reply-dot" aria-hidden="true" />
              <span className="the-world-canyon-echo-reply-text">{reply.text}</span>
            </li>
          ))}
        </ol>
      </div>

      <div
        className="the-world-canyon-echo-shouts"
        role="group"
        aria-label={isEn ? "Choose a shout" : "외칠 말 고르기"}
      >
        {SHOUT_CHOICES.map((choice) => {
          const isSelected = choice.id === selectedShout;
          return (
            <button
              key={choice.id}
              type="button"
              className={`the-world-canyon-echo-shout-btn${isSelected ? " is-selected" : ""}`}
              onClick={() => triggerShout(choice.id)}
            >
              {pickCanyonEchoText(choice.label, locale)}
            </button>
          );
        })}
      </div>

      <div className="the-world-canyon-echo-footer">
        <button
          type="button"
          className="the-world-canyon-echo-journal-toggle"
          aria-expanded={journalOpen}
          onClick={() => setJournalOpen((open) => !open)}
        >
          <WorldIcon name="compass" size={14} tone="amber" />
          <span className="the-world-canyon-echo-journal-label">
            {isEn ? "Echo Spots" : "메아리 자리 기록"}
          </span>
          <span className="the-world-canyon-echo-journal-count">
            {discoveredCount} / {totalSpots}
          </span>
          <WorldIcon name={journalOpen ? "chevronUp" : "chevronDown"} size={13} />
        </button>
      </div>

      {journalOpen ? (
        <ul className="the-world-canyon-echo-journal-list">
          {CANYON_ECHO_SPOTS.map((entry) => {
            const found = isEchoSpotDiscovered(records, entry.slug);
            const isCurrent = entry.slug === spot.slug;
            return (
              <li
                key={entry.slug}
                className={`the-world-canyon-echo-journal-item${found ? " is-found" : ""}${isCurrent ? " is-current" : ""}`}
              >
                <div className="the-world-canyon-echo-journal-row">
                  <span className="the-world-canyon-echo-journal-icon">
                    <WorldIcon
                      name={found ? entry.icon : "question"}
                      size={13}
                      tone={found ? entry.tone : "inherit"}
                    />
                  </span>
                  <span className="the-world-canyon-echo-journal-name">
                    {found || !entry.isHidden
                      ? pickCanyonEchoText(entry.name, locale)
                      : isEn
                        ? "Hidden Echo Spot"
                        : "숨은 메아리 자리"}
                  </span>
                  <span className="the-world-canyon-echo-journal-status">
                    {found
                      ? isEn
                        ? "Heard"
                        : "울림"
                      : entry.isHidden
                        ? isEn
                          ? "Hidden"
                          : "숨음"
                        : isEn
                          ? "Unheard"
                          : "미발견"}
                  </span>
                </div>
                <p className="the-world-canyon-echo-journal-note">
                  {found
                    ? pickCanyonEchoText(entry.subtitle, locale)
                    : pickCanyonEchoText(entry.hint, locale)}
                </p>
              </li>
            );
          })}
        </ul>
      ) : null}
    </aside>
  );
}
