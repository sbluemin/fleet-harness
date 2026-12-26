import { memo, useEffect, useState } from "react";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  BATH_POOL_SPOTS,
  BATH_SALTS,
  mixBathSaltColors,
  pickBathSaltText,
  type BathSaltSlug,
} from "./catalog.js";
import {
  getActiveBathPoolSnapshot,
  type ActiveBathPoolSnapshot,
} from "./stage.js";
import "./bath-salts.css";

export interface BathSaltsOverlayViewProps {
  readonly locale: string | undefined;
  readonly poolIndex: number;
  readonly getItemCount: (id: string) => number;
  readonly busy: boolean;
  readonly onPour: (poolIndex: number, slugs: readonly BathSaltSlug[]) => void;
  readonly onGatherAssortment: () => void;
  readonly onGatherOne: (slug: BathSaltSlug) => void;
  readonly onClose: () => void;
}

function SaltSwatchSvg({ colorCss }: { readonly colorCss: string }) {
  return (
    <svg className="the-world-bathsalt-swatch" viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
      <circle cx="14" cy="14" r="11" fill={colorCss} />
      <circle cx="10.5" cy="10.5" r="3.4" fill="#ffffff" fillOpacity="0.42" />
    </svg>
  );
}

export const BathSaltsOverlayView = memo(function BathSaltsOverlayView({
  locale,
  poolIndex,
  getItemCount,
  busy,
  onPour,
  onGatherAssortment,
  onGatherOne,
  onClose,
}: BathSaltsOverlayViewProps) {
  const isEn = locale === "en";
  const [mixMode, setMixMode] = useState(false);
  const [selectedPair, setSelectedPair] = useState<readonly BathSaltSlug[]>([]);
  const [poolSnapshot, setPoolSnapshot] = useState<ActiveBathPoolSnapshot | null>(() =>
    getActiveBathPoolSnapshot(poolIndex),
  );

  useEffect(() => {
    setPoolSnapshot(getActiveBathPoolSnapshot(poolIndex));
    const timer = window.setInterval(() => {
      setPoolSnapshot(getActiveBathPoolSnapshot(poolIndex));
    }, 500);
    return () => {
      window.clearInterval(timer);
    };
  }, [poolIndex]);

  const poolSpot = BATH_POOL_SPOTS[poolIndex] ?? BATH_POOL_SPOTS[0]!;
  const poolName = pickBathSaltText(poolSpot.poolName, locale);
  const mixPreview = selectedPair.length === 2 ? mixBathSaltColors(selectedPair) : null;

  const toggleMixChoice = (slug: BathSaltSlug) => {
    setSelectedPair((prev) => {
      if (prev.includes(slug)) return prev.filter((item) => item !== slug);
      if (prev.length >= 2) return [prev[1]!, slug];
      return [...prev, slug];
    });
  };

  return (
    <div
      className="the-world-bathsalt-backdrop"
      role="dialog"
      aria-label={isEn ? "Onsen Bath Salts" : "온천 입욕제"}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="the-world-bathsalt-sheet"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-bathsalt-header">
          <div className="the-world-bathsalt-title-group">
            <span className="the-world-bathsalt-kicker">
              <WorldIcon name="sparkle" size={14} tone="plum" />
              <span>{poolName}</span>
            </span>
            <h2 className="the-world-bathsalt-title">
              {isEn ? "Onsen Bath Salts" : "온천 입욕제 선반"}
            </h2>
          </div>
          <button
            type="button"
            className="the-world-bathsalt-close"
            aria-label={isEn ? "Close" : "닫기"}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>

        <div className="the-world-bathsalt-status">
          {poolSnapshot ? (
            <>
              <SaltSwatchSvg colorCss={poolSnapshot.mixed.swatchCss} />
              <div className="the-world-bathsalt-status-copy">
                <strong>{pickBathSaltText(poolSnapshot.mixed.label, locale)}</strong>
                <span>
                  {isEn
                    ? `${Math.ceil(poolSnapshot.remainingSec)}s left — add another salt to blend colors`
                    : `${Math.ceil(poolSnapshot.remainingSec)}초 동안 물빛·김 유지 · 다른 입욕제를 넣으면 색이 섞여요`}
                </span>
              </div>
            </>
          ) : (
            <div className="the-world-bathsalt-status-copy">
              <strong>{isEn ? "Natural Turquoise Spring" : "맑은 기본 온천수"}</strong>
              <span>
                {isEn
                  ? "Toss in a bath salt to tint the water and steam, or mix two colors together."
                  : "입욕제를 넣으면 물빛과 김이 잠시 바뀌었다가 서서히 돌아와요."}
              </span>
            </div>
          )}
        </div>

        <div className="the-world-bathsalt-toolbar">
          <div className="the-world-bathsalt-mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={!mixMode}
              className={`the-world-bathsalt-tab${!mixMode ? " is-active" : ""}`}
              onClick={() => {
                setMixMode(false);
                setSelectedPair([]);
              }}
            >
              {isEn ? "Single Pour" : "하나씩 넣기"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mixMode}
              className={`the-world-bathsalt-tab${mixMode ? " is-active" : ""}`}
              onClick={() => setMixMode(true)}
            >
              {isEn ? "Mix 2 Colors" : "두 색 섞기"}
            </button>
          </div>

          <button
            type="button"
            className="the-world-bathsalt-refill-btn"
            disabled={busy}
            onClick={onGatherAssortment}
          >
            <WorldIcon name="gift" size={13} tone="amber" />
            <span>{isEn ? "Take 1 of each" : "선반에서 모듬 챙기기"}</span>
          </button>
        </div>

        <div className="the-world-bathsalt-list">
          {BATH_SALTS.map((salt) => {
            const count = getItemCount(salt.itemId);
            const isPicked = selectedPair.includes(salt.slug);
            return (
              <div
                key={salt.slug}
                className={`the-world-bathsalt-row${isPicked ? " is-selected" : ""}`}
              >
                <SaltSwatchSvg colorCss={salt.swatchCss} />
                <div className="the-world-bathsalt-row-info">
                  <div className="the-world-bathsalt-row-head">
                    <span className="the-world-bathsalt-row-name">
                      {pickBathSaltText(salt.name, locale)}
                    </span>
                    <span className="the-world-bathsalt-count">
                      {isEn ? `×${count}` : `보유 ${count}개`}
                    </span>
                  </div>
                  <span className="the-world-bathsalt-row-note">
                    {pickBathSaltText(salt.scentNote, locale)}
                  </span>
                </div>

                <div className="the-world-bathsalt-row-actions">
                  {count <= 0 ? (
                    <button
                      type="button"
                      className="the-world-bathsalt-btn"
                      disabled={busy}
                      onClick={() => onGatherOne(salt.slug)}
                    >
                      {isEn ? "Take +2" : "챙기기 +2"}
                    </button>
                  ) : mixMode ? (
                    <button
                      type="button"
                      className={`the-world-bathsalt-btn${isPicked ? " is-primary" : ""}`}
                      disabled={busy}
                      onClick={() => toggleMixChoice(salt.slug)}
                    >
                      {isPicked
                        ? isEn
                          ? "Selected"
                          : "선택됨"
                        : isEn
                          ? "Pick"
                          : "고르기"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="the-world-bathsalt-btn is-primary"
                      disabled={busy}
                      onClick={() => onPour(poolIndex, [salt.slug])}
                    >
                      {poolSnapshot && poolSnapshot.mixed.slugs[0] !== salt.slug
                        ? isEn
                          ? "Mix in"
                          : "색 섞어 넣기"
                        : isEn
                          ? "Pour in"
                          : "탕에 넣기"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {mixMode ? (
          <div className="the-world-bathsalt-mix-bar">
            {mixPreview ? (
              <>
                <SaltSwatchSvg colorCss={mixPreview.swatchCss} />
                <span className="the-world-bathsalt-mix-label">
                  {pickBathSaltText(mixPreview.label, locale)}
                </span>
                <button
                  type="button"
                  className="the-world-bathsalt-btn is-primary"
                  disabled={busy}
                  onClick={() => {
                    onPour(poolIndex, selectedPair);
                    setSelectedPair([]);
                  }}
                >
                  {isEn ? "Pour mixed bath" : "섞어서 넣기"}
                </button>
              </>
            ) : (
              <span className="the-world-bathsalt-mix-hint">
                {isEn
                  ? `Select ${2 - selectedPair.length} more salt(s) to blend colors.`
                  : `서로 다른 입욕제 ${2 - selectedPair.length}가지를 더 골라 주세요.`}
              </span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
});
