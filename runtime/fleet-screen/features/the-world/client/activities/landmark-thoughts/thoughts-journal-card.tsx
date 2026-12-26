import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  LANDMARK_THOUGHT_REGION_ORDER,
  LANDMARK_THOUGHTS,
  pickThoughtText,
} from "./thoughts-catalog.js";
import "./landmark-thoughts.css";

export interface LandmarkThoughtsJournalCardProps {
  readonly currentRegionId: WorldRegionId;
  readonly speakerName: string;
  readonly quoteText: string;
  readonly heardRegions: Readonly<Record<WorldRegionId, number>>;
  readonly canListenAnother: boolean;
  readonly locale: string | undefined;
  readonly onListenAgain: () => void;
  readonly onClose: () => void;
}

export function LandmarkThoughtsJournalCard({
  currentRegionId,
  speakerName,
  quoteText,
  heardRegions,
  canListenAnother,
  locale,
  onListenAgain,
  onClose,
}: LandmarkThoughtsJournalCardProps) {
  const isEn = locale === "en";
  const discoveredCount = LANDMARK_THOUGHT_REGION_ORDER.filter(
    (id) => (heardRegions[id] ?? 0) > 0,
  ).length;
  const currentSpec = LANDMARK_THOUGHTS[currentRegionId];

  return (
    <div
      className="the-world-landmark-thoughts-card"
      role="dialog"
      aria-label={isEn ? "Landmark Inner Thoughts" : "명소 속마음"}
    >
      <div className="the-world-landmark-thoughts-head">
        <h3 className="the-world-landmark-thoughts-title">
          <WorldIcon name="sparkle" tone="amber" size={16} />
          <span>{isEn ? "Landmark Thoughts" : "명소 속마음"}</span>
        </h3>
        <span className="the-world-landmark-thoughts-count">
          {discoveredCount} / {LANDMARK_THOUGHT_REGION_ORDER.length}
        </span>
      </div>

      <div className="the-world-landmark-thoughts-quote">
        <div className="the-world-landmark-thoughts-speaker">
          {speakerName} · {pickThoughtText(currentSpec.title, locale)}
        </div>
        <p className="the-world-landmark-thoughts-line">“{quoteText}”</p>
      </div>

      <div className="the-world-landmark-thoughts-grid">
        {LANDMARK_THOUGHT_REGION_ORDER.map((regionId) => {
          const spec = LANDMARK_THOUGHTS[regionId];
          const count = heardRegions[regionId] ?? 0;
          const discovered = count > 0;
          const isCurrent = regionId === currentRegionId;
          return (
            <div
              key={regionId}
              className={`the-world-landmark-thoughts-cell${discovered ? " is-discovered" : ""}${isCurrent ? " is-current" : ""}`}
            >
              <span>{pickThoughtText(spec.title, locale)}</span>
              <span>{discovered ? "✓" : "·"}</span>
            </div>
          );
        })}
      </div>

      <div className="the-world-landmark-thoughts-actions">
        <button type="button" className="the-world-landmark-thoughts-btn" onClick={onListenAgain}>
          {canListenAnother
            ? isEn
              ? "Hear another companion"
              : "다른 동행 속마음 듣기"
            : isEn
              ? "Listen again"
              : "다시 듣기"}
        </button>
        <button
          type="button"
          className="the-world-landmark-thoughts-btn is-primary"
          onClick={onClose}
        >
          {isEn ? "Close" : "닫기"}
        </button>
      </div>
    </div>
  );
}
