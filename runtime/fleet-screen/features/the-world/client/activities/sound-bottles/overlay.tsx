import { memo } from "react";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  SOUND_BOTTLES,
  SOUND_BOTTLE_BY_SLUG,
  pickSoundBottleText,
  type SoundBottleSlug,
  type SoundBottleSpec,
} from "./catalog.js";
import "./sound-bottles.css";

export interface SoundBottlesOverlayViewProps {
  readonly locale: string | undefined;
  readonly getRecord: (id: string) => number;
  readonly activeAmbientSoundId: string | null;
  readonly highlightSlug?: SoundBottleSlug | null | undefined;
  readonly onPlay: (soundId: string) => void;
  readonly onStop: () => void;
  readonly onClose: () => void;
}

function BottleIconSvg({
  spec,
  collected,
}: {
  readonly spec: SoundBottleSpec;
  readonly collected: boolean;
}) {
  return (
    <svg className="the-world-soundbottle-glyph" viewBox="0 0 36 36" width="32" height="32" aria-hidden="true">
      <rect
        x="15"
        y="4"
        width="6"
        height="4.5"
        rx="1.2"
        fill={collected ? "#d9a86c" : "currentColor"}
        fillOpacity={collected ? 0.95 : 0.25}
      />
      <path
        d="M14.2 8.5h7.6v4.2l4.4 4.2a3.2 3.2 0 0 1 1 2.3V28a3.2 3.2 0 0 1-3.2 3.2H12A3.2 3.2 0 0 1 8.8 28v-8.8a3.2 3.2 0 0 1 1-2.3l4.4-4.2V8.5Z"
        fill={collected ? spec.bottleColorCss : "currentColor"}
        fillOpacity={collected ? 0.85 : 0.22}
      />
      {collected ? (
        <path
          d="M12.5 22.5c2-1.8 4.2-1.8 6 0s4 1.8 5.2 0"
          fill="none"
          stroke="#ffffff"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeOpacity="0.88"
        />
      ) : null}
    </svg>
  );
}

export const SoundBottlesOverlayView = memo(function SoundBottlesOverlayView({
  locale,
  getRecord,
  activeAmbientSoundId,
  highlightSlug = null,
  onPlay,
  onStop,
  onClose,
}: SoundBottlesOverlayViewProps) {
  const isEn = locale === "en";
  const collectedCount = SOUND_BOTTLES.filter((b) => getRecord(b.recordId) > 0).length;
  const activeSpec = SOUND_BOTTLES.find((b) => b.soundId === activeAmbientSoundId) ?? null;
  const highlighted = highlightSlug ? SOUND_BOTTLE_BY_SLUG[highlightSlug] : null;

  return (
    <div
      className="the-world-soundbottle-backdrop"
      role="dialog"
      aria-label={isEn ? "Sound Bottle Shelf" : "소리병 선반"}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="the-world-soundbottle-sheet"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-soundbottle-header">
          <div className="the-world-soundbottle-title-group">
            <span className="the-world-soundbottle-kicker">
              <WorldIcon name="music" size={14} tone="cerulean" />
              <span>{isEn ? "WORLD SOUND BOTTLES" : "전 명소 소리병"}</span>
            </span>
            <h2 className="the-world-soundbottle-title">
              {isEn ? "Sound Bottle Shelf" : "담은 소리병 선반"}
            </h2>
          </div>
          <button
            type="button"
            className="the-world-soundbottle-close"
            aria-label={isEn ? "Close" : "닫기"}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>

        <div className="the-world-soundbottle-summary">
          <span className="the-world-soundbottle-pill">
            <WorldIcon name="sparkle" size={13} tone="amber" />
            <span>
              {isEn
                ? `Collected ${collectedCount} / ${SOUND_BOTTLES.length}`
                : `담은 소리 ${collectedCount} / ${SOUND_BOTTLES.length}종`}
            </span>
          </span>
          {activeSpec ? (
            <div className="the-world-soundbottle-now-playing">
              <WorldIcon name="soundOn" size={13} tone="cerulean" />
              <span>
                {isEn
                  ? `Playing: ${pickSoundBottleText(activeSpec.name, locale)}`
                  : `재생 중: ${pickSoundBottleText(activeSpec.name, locale)}`}
              </span>
              <button
                type="button"
                className="the-world-soundbottle-stop-btn"
                onClick={onStop}
              >
                {isEn ? "Stop" : "끄기"}
              </button>
            </div>
          ) : null}
        </div>

        {highlighted ? (
          <div className="the-world-soundbottle-banner">
            <WorldIcon name="music" size={14} tone="cerulean" />
            <span>
              {isEn
                ? `Captured ${pickSoundBottleText(highlighted.name, locale)} in a glass bottle!`
                : `${pickSoundBottleText(highlighted.name, locale)}를 유리병에 담았어요!`}
            </span>
          </div>
        ) : null}

        <div className="the-world-soundbottle-list">
          {SOUND_BOTTLES.map((spec) => {
            const collected = getRecord(spec.recordId) > 0;
            const isPlaying = activeAmbientSoundId === spec.soundId;
            const isHighlight = highlightSlug === spec.slug;
            return (
              <div
                key={spec.slug}
                className={`the-world-soundbottle-row${collected ? " is-collected" : " is-locked"}${isPlaying ? " is-playing" : ""}${isHighlight ? " is-highlight" : ""}`}
              >
                <div className="the-world-soundbottle-badge">
                  <BottleIconSvg spec={spec} collected={collected} />
                </div>
                <div className="the-world-soundbottle-meta">
                  <div className="the-world-soundbottle-name-row">
                    <span className="the-world-soundbottle-name">
                      {pickSoundBottleText(spec.name, locale)}
                    </span>
                    <span className="the-world-soundbottle-region">
                      {pickSoundBottleText(spec.regionName, locale)}
                    </span>
                  </div>
                  <span className="the-world-soundbottle-desc">
                    {pickSoundBottleText(spec.description, locale)}
                  </span>
                </div>
                <div className="the-world-soundbottle-actions">
                  {collected ? (
                    <button
                      type="button"
                      className={`the-world-soundbottle-btn${isPlaying ? " is-primary" : ""}`}
                      onClick={() => (isPlaying ? onStop() : onPlay(spec.soundId))}
                    >
                      {isPlaying
                        ? isEn
                          ? "Stop"
                          : "끄기"
                        : isEn
                          ? "Play"
                          : "틀기"}
                    </button>
                  ) : (
                    <span className="the-world-soundbottle-undiscovered">
                      {isEn ? "Uncollected" : "미수집"}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <p className="the-world-soundbottle-footer">
          {isEn
            ? "Collected sound bottles also appear at scenic spots and in the Focus Timer."
            : "담은 소리병은 명당 자리와 집중 타이머 배경음으로 언제든 틀 수 있어요."}
        </p>
      </div>
    </div>
  );
});
