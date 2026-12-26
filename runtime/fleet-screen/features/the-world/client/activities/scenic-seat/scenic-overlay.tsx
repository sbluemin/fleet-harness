import { memo } from "react";

import { WorldIcon, type WorldIconName, type WorldIconTone } from "../../surfaces/world-icons.js";
import { pickActivityText, type WorldActivityOverlayProps } from "../activity-contract.js";
import {
  SCENIC_SEATS,
  SCENIC_SEATS_BY_ID,
  SCENIC_TIME_PHASE_LABELS,
  countVisitedScenicSeats,
  resolveScenicTimePhase,
  type ScenicTimePhase,
} from "./scenic-data.js";
import "./scenic-seat.css";

const PHASE_ORDER: readonly ScenicTimePhase[] = ["day", "sunset", "night"];

const PHASE_ICON: Readonly<Record<ScenicTimePhase, { readonly name: WorldIconName; readonly tone: WorldIconTone }>> = {
  day: { name: "sun", tone: "amber" },
  sunset: { name: "sunset", tone: "rose" },
  night: { name: "moon", tone: "indigo" },
};

export const ScenicSeatOverlay = memo(function ScenicSeatOverlay({
  session,
  ctx,
  onClose,
}: WorldActivityOverlayProps) {
  const payloadSeatId =
    typeof session.payload === "object" && session.payload !== null && "seatId" in session.payload
      ? String((session.payload as { seatId?: unknown }).seatId ?? "")
      : "";
  const seatId = payloadSeatId || ctx.activeSeat?.id || session.spotId || SCENIC_SEATS[0]!.seatId;
  const seat = SCENIC_SEATS_BY_ID[seatId] ?? SCENIC_SEATS[0]!;
  const currentPhase = resolveScenicTimePhase(ctx.timeMode, ctx.nightFactor);
  const visitedCount = countVisitedScenicSeats(ctx.storage.records);

  return (
    <section
      className="the-world-scenic-card"
      role="dialog"
      aria-label={pickActivityText(seat.name, ctx.locale)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-scenic-header">
        <div className="the-world-scenic-heading">
          <div className="the-world-scenic-title-row">
            <WorldIcon name="compass" size={15} tone="amber" />
            <h3 className="the-world-scenic-title">{pickActivityText(seat.name, ctx.locale)}</h3>
          </div>
          <span className="the-world-scenic-phase-badge">
            <WorldIcon name={PHASE_ICON[currentPhase].name} size={12} tone={PHASE_ICON[currentPhase].tone} />
            <span>
              {pickActivityText(
                {
                  ko: `지금 경치 · ${SCENIC_TIME_PHASE_LABELS[currentPhase].ko}`,
                  en: `Now · ${SCENIC_TIME_PHASE_LABELS[currentPhase].en}`,
                },
                ctx.locale,
              )}
            </span>
          </span>
        </div>
        <button
          type="button"
          className="the-world-scenic-close"
          aria-label={pickActivityText({ ko: "닫기", en: "Close" }, ctx.locale)}
          onClick={onClose}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </div>

      <div className="the-world-scenic-views">
        {PHASE_ORDER.map((phase) => {
          const view = seat.views[phase];
          const isCurrent = phase === currentPhase;
          return (
            <div
              key={phase}
              className={`the-world-scenic-view-row${isCurrent ? " is-current" : ""}`}
            >
              <div className="the-world-scenic-view-head">
                <span className="the-world-scenic-view-phase">
                  <WorldIcon name={PHASE_ICON[phase].name} size={12} tone={PHASE_ICON[phase].tone} />
                  <span>{pickActivityText(SCENIC_TIME_PHASE_LABELS[phase], ctx.locale)}</span>
                </span>
                <span className="the-world-scenic-view-title">{pickActivityText(view.title, ctx.locale)}</span>
              </div>
              <p className="the-world-scenic-view-line">{pickActivityText(view.line, ctx.locale)}</p>
            </div>
          );
        })}
      </div>

      <div className="the-world-scenic-progress">
        <div className="the-world-scenic-progress-head">
          <span>{pickActivityText({ ko: "여덟 명당 자리 기록", en: "Scenic Seats Visited" }, ctx.locale)}</span>
          <strong>{visitedCount} / {SCENIC_SEATS.length}</strong>
        </div>
        <div className="the-world-scenic-grid">
          {SCENIC_SEATS.map((item) => {
            const visited = ctx.storage.getRecord(item.recordId) > 0;
            const active = item.seatId === seat.seatId;
            return (
              <div
                key={item.seatId}
                className={`the-world-scenic-spot-item${visited ? " is-visited" : ""}${active ? " is-active" : ""}`}
              >
                <span className="the-world-scenic-spot-dot" aria-hidden="true" />
                <span className="the-world-scenic-spot-name">{pickActivityText(item.name, ctx.locale)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
});
