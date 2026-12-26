import { memo } from "react";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  MUSHROOM_SPECIES,
  MUSHROOM_SPECIES_BY_SLUG,
  isMushroomNight,
  pickMushroomText,
  type MushroomSlug,
  type MushroomSpecies,
} from "./catalog.js";
import "./mushroom-codex.css";

export interface MushroomCodexOverlayViewProps {
  readonly locale: string | undefined;
  readonly nightFactor: number;
  readonly timeMode: string;
  readonly getItemCount: (id: string) => number;
  readonly getRecord: (id: string) => number;
  readonly highlightSlug?: MushroomSlug | null | undefined;
  readonly onClose: () => void;
}

function MushroomBadgeSvg({
  species,
  discovered,
}: {
  readonly species: MushroomSpecies;
  readonly discovered: boolean;
}) {
  return (
    <svg
      className="the-world-mushroom-glyph"
      viewBox="0 0 40 40"
      width="36"
      height="36"
      aria-hidden="true"
    >
      <path
        d="M16 21h8l1.2 12a2 2 0 0 1-2 2.2h-6.4a2 2 0 0 1-2-2.2L16 21Z"
        fill={discovered ? "#f8e8c8" : "currentColor"}
        fillOpacity={discovered ? 0.95 : 0.24}
      />
      <path
        d="M6.5 22.5C6.5 13 12.4 7.5 20 7.5s13.5 5.5 13.5 15c0 1.4-1.1 2.2-2.6 2.2H9.1c-1.5 0-2.6-.8-2.6-2.2Z"
        fill={discovered ? species.capColorCss : "currentColor"}
        fillOpacity={discovered ? 1 : 0.28}
      />
      {discovered ? (
        <>
          <circle cx="14.5" cy="15.5" r="2.2" fill={species.spotColorCss} fillOpacity="0.92" />
          <circle cx="22.5" cy="13.2" r="1.9" fill={species.spotColorCss} fillOpacity="0.92" />
          <circle cx="26.2" cy="18.6" r="1.6" fill={species.spotColorCss} fillOpacity="0.86" />
        </>
      ) : null}
    </svg>
  );
}

export const MushroomCodexOverlayView = memo(function MushroomCodexOverlayView({
  locale,
  nightFactor,
  timeMode,
  getItemCount,
  getRecord,
  highlightSlug = null,
  onClose,
}: MushroomCodexOverlayViewProps) {
  const isEn = locale === "en";
  const nightOpen = isMushroomNight(nightFactor, timeMode);
  const discoveredCount = MUSHROOM_SPECIES.filter((s) => getRecord(s.codexRecordId) > 0).length;
  const totalBagCount = MUSHROOM_SPECIES.reduce((acc, s) => acc + getItemCount(s.itemId), 0);
  const highlighted = highlightSlug ? MUSHROOM_SPECIES_BY_SLUG[highlightSlug] : null;

  return (
    <div
      className="the-world-mushroom-backdrop"
      role="dialog"
      aria-label={isEn ? "Springs Mushroom Codex" : "온천 버섯 도감"}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="the-world-mushroom-sheet"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-mushroom-header">
          <div className="the-world-mushroom-title-group">
            <span className="the-world-mushroom-kicker">
              <WorldIcon name="leaf" size={14} tone="moss" />
              <span>{isEn ? "HOT SPRINGS MUSHROOM GROVE" : "온천 버섯숲 도감"}</span>
            </span>
            <h2 className="the-world-mushroom-title">
              {isEn ? "Mushroom Field Guide" : "빛깔별 버섯 도감"}
            </h2>
          </div>
          <button
            type="button"
            className="the-world-mushroom-close"
            aria-label={isEn ? "Close" : "닫기"}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>

        <div className="the-world-mushroom-summary">
          <span className="the-world-mushroom-pill">
            <WorldIcon name="sparkle" size={13} tone="amber" />
            <span>
              {isEn
                ? `Discovered ${discoveredCount} / ${MUSHROOM_SPECIES.length}`
                : `발견 ${discoveredCount} / ${MUSHROOM_SPECIES.length}종`}
            </span>
          </span>
          <span className="the-world-mushroom-pill">
            <WorldIcon name="crate" size={13} tone="moss" />
            <span>
              {isEn ? `In pouch: ${totalBagCount}` : `보유 재료 ${totalBagCount}개`}
            </span>
          </span>
          <span className={`the-world-mushroom-pill${nightOpen ? " is-night" : ""}`}>
            <WorldIcon name={nightOpen ? "moon" : "sun"} size={13} tone={nightOpen ? "cerulean" : "amber"} />
            <span>
              {nightOpen
                ? isEn
                  ? "Night — glowing species blooming"
                  : "밤 — 야광 버섯 채집 가능"
                : isEn
                  ? "Day — glowing species bloom at night"
                  : "낮 — 야광 종은 밤에만 피어남"}
            </span>
          </span>
        </div>

        {highlighted ? (
          <div className="the-world-mushroom-banner">
            <WorldIcon name="sparkle" size={14} tone="amber" />
            <span>
              {isEn
                ? `New discovery recorded: ${pickMushroomText(highlighted.name, locale)}!`
                : `새 버섯을 도감에 기록했어요: ${pickMushroomText(highlighted.name, locale)}`}
            </span>
          </div>
        ) : null}

        <div className="the-world-mushroom-grid">
          {MUSHROOM_SPECIES.map((species) => {
            const foundCount = getRecord(species.codexRecordId);
            const bagCount = getItemCount(species.itemId);
            const discovered = foundCount > 0;
            const isHighlighted = highlightSlug === species.slug;
            return (
              <div
                key={species.slug}
                className={`the-world-mushroom-card${discovered ? " is-discovered" : " is-locked"}${isHighlighted ? " is-highlight" : ""}`}
              >
                <div className="the-world-mushroom-card-head">
                  <div className="the-world-mushroom-badge">
                    <MushroomBadgeSvg species={species} discovered={discovered} />
                  </div>
                  <div className="the-world-mushroom-meta">
                    <div className="the-world-mushroom-name-row">
                      <span className="the-world-mushroom-name">
                        {discovered
                          ? pickMushroomText(species.name, locale)
                          : isEn
                            ? "Undiscovered species"
                            : "아직 찾지 못한 버섯"}
                      </span>
                      <span className={`the-world-mushroom-time-tag${species.nightOnly ? " is-night-only" : ""}`}>
                        {species.nightOnly
                          ? isEn
                            ? "Night"
                            : "밤 전용"
                          : isEn
                            ? "Anytime"
                            : "상시"}
                      </span>
                    </div>
                    <div className="the-world-mushroom-counts">
                      <span>
                        {isEn ? `Bag ${bagCount}` : `보유 ${bagCount}개`}
                      </span>
                      <span>·</span>
                      <span>
                        {isEn ? `Picked ${foundCount}` : `채집 ${foundCount}회`}
                      </span>
                    </div>
                  </div>
                </div>
                <p className="the-world-mushroom-note">
                  {discovered
                    ? pickMushroomText(species.flavorNote, locale)
                    : pickMushroomText(species.habitat, locale)}
                </p>
              </div>
            );
          })}
        </div>

        <p className="the-world-mushroom-footer">
          {isEn
            ? "Mushrooms you gather can be used as ingredients at the plaza campfire."
            : "채집한 버섯은 광장 모닥불 간식 재료로 쓸 수 있어요."}
        </p>
      </div>
    </div>
  );
});
