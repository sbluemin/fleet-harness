import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PlayCard, PlayRow } from "../../surfaces/acts/play-card.js";
import { KitButton } from "../../surfaces/kit/world-kit.js";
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

  const call = pickCanyonEchoText(activeShoutChoice.label, locale);
  const fresh = isNewDiscovery && currentConfirmedDiscovered;
  return (
    <PlayCard locale={isEn ? "en" : "ko"} icon={spot.icon} name={pickCanyonEchoText(spot.name, locale)} onClose={onClose}
      line={(
        <>
          {pickCanyonEchoText(spot.subtitle, locale)}
          {fresh ? <b> {spot.isHidden ? (isEn ? "You found a hidden spot!" : "숨은 자리를 찾았어요!") : isEn ? "New spot!" : "새로 찾은 자리예요!"}</b> : null}
        </>
      )}
      action={<KitButton size="lg" tone="pri" onClick={() => triggerShout(selectedShout)}>{isEn ? "Shout again" : "한 번 더 외치기"}</KitButton>}>
      <div className="twk-acts-wrap" role="group" aria-label={isEn ? "Choose a shout" : "외칠 말 고르기"}>
        {SHOUT_CHOICES.map((choice) => (
          <KitButton key={choice.id} tone="soft" on={choice.id === selectedShout} aria-pressed={choice.id === selectedShout} onClick={() => triggerShout(choice.id)}>
            {pickCanyonEchoText(choice.label, locale)}
          </KitButton>
        ))}
      </div>
      <p className="twk-acts-echo twk-acts-pad" aria-live="polite" key={echoPulseKey}>
        <b>{call}</b>
        {visibleReplies.map((reply, index) => <span key={index} data-depth={Math.min(4, index)}>{reply.text}</span>)}
      </p>
      <PlayRow art={<WorldIcon name={journalOpen ? "chevronUp" : "chevronDown"} size={14} />} name={isEn ? "Spots you found" : "찾은 자리"} note={`${discoveredCount}/${totalSpots}`}
        aria-expanded={journalOpen} onPress={() => setJournalOpen((open) => !open)} />
      {journalOpen ? CANYON_ECHO_SPOTS.map((entry) => {
        const found = isEchoSpotDiscovered(records, entry.slug);
        return (
          <PlayRow key={entry.slug} done={found} on={entry.slug === spot.slug}
            name={found || !entry.isHidden ? pickCanyonEchoText(entry.name, locale) : isEn ? "Hidden spot" : "숨은 자리"}
            sub={pickCanyonEchoText(found ? entry.subtitle : entry.hint, locale)} />
        );
      }) : null}
    </PlayCard>
  );
}
