import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useRef } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  WorldActorSpec,
  WorldAdmiralCape,
  WorldAdmiralHat,
  WorldAdmiralStyle,
  WorldAdmiralTrail,
} from "../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  COSMETIC_UNLOCK_THRESHOLDS,
  isCosmeticUnlocked,
  setAdmiralCustomizerFocusCommodoreId,
  setAdmiralCustomizerTab,
  setCommodoreGift,
  setStampBookOpen,
  useWorldStore,
} from "../world-store.js";
import { WORLD_PROP_SETS } from "../props/index.js";
import { WorldOutfit, type OutfitActions } from "./world-outfit.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

export interface WorldAdmiralCustomizerProps {
  readonly outfit?: OutfitActions | undefined;
  readonly style: WorldAdmiralStyle;
  readonly locale: ConsoleLocale | undefined;
  readonly onChangeStyle: (patch: Partial<WorldAdmiralStyle>) => void;
  readonly onPreviewChange?: ((view?: "front" | "back") => void) | undefined;
  readonly onClose: () => void;
  /** 시즌2: 사령관 선물 탭에 표시할 사령관 액터 목록. */
  readonly commodores?: readonly WorldActorSpec[] | undefined;
  /** 시즌2: 사령관별 선물 모자 상태 (미전달 시 스토어 `commodoreGifts` 사용). */
  readonly commodoreGifts?: Readonly<Record<string, WorldAdmiralHat>> | undefined;
  /** 시즌2: 사령관 모자 선물 콜백 (미전달 시 스토어 `setCommodoreGift` 직접 호출). */
  readonly onGiftHat?: ((commodoreId: string, hat: WorldAdmiralHat | null, commodoreName: string) => void) | undefined;
  /** Sprint 21: 미해금 외형 클릭 시 항해 수첩 안내 토스트 콜백. */
  readonly onLockedHint?: ((msg: string) => void) | undefined;
  /** Sprint 21: 항해 수첩 모달 열기 콜백. */
  readonly onOpenStampBook?: (() => void) | undefined;
}


const ADMIRAL_TONES: readonly IdentityTone[] = [
  "crimson",
  "amber",
  "moss",
  "teal",
  "cerulean",
  "indigo",
  "plum",
  "rose",
];

const ADMIRAL_TONE_LABEL_KEYS: Readonly<Record<IdentityTone, TheWorldMessageKey>> = {
  crimson: "theWorld.admiral.tone.crimson",
  amber: "theWorld.admiral.tone.amber",
  moss: "theWorld.admiral.tone.moss",
  teal: "theWorld.admiral.tone.teal",
  cerulean: "theWorld.admiral.tone.cerulean",
  indigo: "theWorld.admiral.tone.indigo",
  plum: "theWorld.admiral.tone.plum",
  rose: "theWorld.admiral.tone.rose",
};

interface CosmeticOption<T extends string> {
  readonly id: T;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly requiredStamps?: number | undefined;
}

const ADMIRAL_HATS: readonly CosmeticOption<WorldAdmiralHat>[] = [
  { id: "admiral", key: "theWorld.admiral.hat.admiral", icon: "hat", tone: "cerulean" },
  { id: "crown", key: "theWorld.admiral.hat.crown", icon: "crown", tone: "amber" },
  { id: "explorer", key: "theWorld.admiral.hat.explorer", icon: "compass", tone: "moss" },
  {
    id: "flower_crown",
    key: "theWorld.admiral.hat.flower_crown",
    icon: "sakura",
    tone: "rose",
    requiredStamps: COSMETIC_UNLOCK_THRESHOLDS.flower_crown,
  },
  { id: "none", key: "theWorld.admiral.hat.none", icon: "close", tone: "inherit" },
];

const ADMIRAL_CAPES: readonly CosmeticOption<WorldAdmiralCape>[] = [
  { id: "starlight", key: "theWorld.admiral.cape.starlight", icon: "cape", tone: "indigo" },
  { id: "hero", key: "theWorld.admiral.cape.hero", icon: "cape", tone: "rose" },
  { id: "forest", key: "theWorld.admiral.cape.forest", icon: "cape", tone: "moss" },
  {
    id: "aurora",
    key: "theWorld.admiral.cape.aurora",
    icon: "rainbow",
    tone: "cerulean",
    requiredStamps: COSMETIC_UNLOCK_THRESHOLDS.aurora,
  },
  { id: "none", key: "theWorld.admiral.cape.none", icon: "close", tone: "inherit" },
];

const ADMIRAL_TRAILS: readonly CosmeticOption<WorldAdmiralTrail>[] = [
  { id: "stardust", key: "theWorld.admiral.trail.stardust", icon: "sparkle", tone: "amber" },
  { id: "sakura", key: "theWorld.admiral.trail.sakura", icon: "sakura", tone: "rose" },
  {
    id: "rainbow",
    key: "theWorld.admiral.trail.rainbow",
    icon: "rainbow",
    tone: "teal",
    requiredStamps: COSMETIC_UNLOCK_THRESHOLDS.rainbow,
  },
  { id: "none", key: "theWorld.admiral.trail.none", icon: "close", tone: "inherit" },
];

const GIFT_HAT_OPTIONS: readonly {
  readonly id: WorldAdmiralHat | null;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "crown", key: "theWorld.admiral.hat.crown", icon: "crown", tone: "amber" },
  { id: "explorer", key: "theWorld.admiral.hat.explorer", icon: "compass", tone: "moss" },
  { id: "admiral", key: "theWorld.admiral.hat.admiral", icon: "hat", tone: "cerulean" },
  { id: null, key: "theWorld.admiral.giftDefault", icon: "close", tone: "inherit" },
];

/** 제독 외형과 사령관 선물, 수집한 소품을 한 자리에서 미리 본다. */
export const WorldAdmiralCustomizer = memo(function WorldAdmiralCustomizer({
  outfit,
  style,
  locale,
  onChangeStyle,
  onPreviewChange,
  onClose,
  commodores = [],
  commodoreGifts: commodoreGiftsProp,
  onGiftHat,
  onLockedHint,
  onOpenStampBook,
}: WorldAdmiralCustomizerProps) {
  const store = useWorldStore();
  const tab = store.admiralCustomizerTab;
  const focusedCommodoreId = store.admiralCustomizerFocusCommodoreId;
  const focusedGiftCardRef = useRef<HTMLDivElement | null>(null);
  const t = getWorldT(locale);
  const unlockedStampCount = store.unlockedStamps.length;
  const activeHatMeta = ADMIRAL_HATS.find((h) => h.id === style.hat) ?? ADMIRAL_HATS[0]!;
  const effectiveGifts = commodoreGiftsProp ?? store.commodoreGifts;
  const giftableCommodores = commodores.filter(
    (actor): actor is WorldActorSpec & { readonly commodoreId: string } =>
      actor.role === "commodore" && typeof actor.commodoreId === "string" && actor.commodoreId.length > 0,
  );

  useEffect(() => {
    if (tab !== "gifts") return;
    if (!focusedCommodoreId && giftableCommodores[0]) {
      setAdmiralCustomizerFocusCommodoreId(giftableCommodores[0].commodoreId);
      return;
    }
    if (!focusedCommodoreId) return;
    const id = window.requestAnimationFrame(() => {
      focusedGiftCardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(id);
  }, [focusedCommodoreId, giftableCommodores, tab]);

  const handleLockedCosmeticClick = (requiredCount: number) => {
    playDistrictHover();
    onLockedHint?.(t("theWorld.stamps.lockedHint", { count: requiredCount }));
    if (onOpenStampBook) {
      onOpenStampBook();
    } else {
      onClose();
      setStampBookOpen(true);
    }
  };

  const sheetRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: sheetRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  function renderCosmetics<T extends string>(
    label: TheWorldMessageKey,
    groupAria: TheWorldMessageKey,
    options: readonly CosmeticOption<T>[],
    selected: T,
    onSelect: (id: T) => void,
  ) {
    return (
      <div className="the-world-admiral-section">
        <span className="the-world-district-section-label">{t(label)}</span>
        <div
          className="the-world-admiral-hats"
          role="group"
          aria-label={t(groupAria)}
        >
          {options.map((option) => {
            const active = selected === option.id;
            const locked = !isCosmeticUnlocked(unlockedStampCount, option.id);
            const lockedHint = locked && option.requiredStamps
              ? t("theWorld.stamps.lockedHint", { count: option.requiredStamps })
              : undefined;
            return (
              <button
                key={option.id}
                type="button"
                className={`the-world-admiral-hat-pill${active ? " is-active" : ""}${locked ? " is-locked" : ""}`}
                aria-pressed={active}
                aria-label={lockedHint ? `${t(option.key)} · ${lockedHint}` : undefined}
                title={lockedHint}
                onClick={() => {
                  if (locked && option.requiredStamps) {
                    handleLockedCosmeticClick(option.requiredStamps);
                    return;
                  }
                  playDistrictSelect();
                  onSelect(option.id);
                }}
              >
                <WorldIcon name={option.icon} size={14} tone={active ? "amber" : option.tone} />
                <span className="the-world-admiral-hat-label">{t(option.key)}</span>
                {locked && option.requiredStamps ? (
                  <span className="the-world-admiral-lock-badge" aria-hidden="true">
                    <WorldIcon name="trophy" size={10} tone="amber" />
                    <span>{Math.min(unlockedStampCount, option.requiredStamps)}/{option.requiredStamps}</span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const handleGiftSelect = (commodoreId: string, hat: WorldAdmiralHat | null, commodoreName: string) => {
    playDistrictSelect();
    setAdmiralCustomizerFocusCommodoreId(commodoreId);
    if (onGiftHat) {
      onGiftHat(commodoreId, hat, commodoreName);
    } else {
      setCommodoreGift(commodoreId, hat);
    }
  };

  return (
    <aside
      ref={sheetRef}
      className="the-world-customizer-sheet"
      data-tone={style.tone}
      role="dialog"
      aria-label={t("theWorld.admiral.aria")}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="the-world-drawer-crest" aria-hidden="true" />

      <header className="the-world-drawer-head">
        <div className="the-world-dialogue-speaker">
          <span className="the-world-qb-emblem" aria-hidden="true">
            <WorldIcon name={tab === "gifts" ? "gift" : "hat"} size={17} tone="amber" />
          </span>
          <div>
            <h2 className="the-world-dialogue-name">{t(tab === "props" ? "theWorld.collection.customTitle" : "theWorld.admiral.title")}</h2>
            <p className="the-world-dialogue-role">{t(tab === "props" ? "theWorld.collection.outfitHint" : "theWorld.admiral.subtitle")}</p>
          </div>
        </div>

        <button
          type="button"
          className="the-world-btn is-icon-only"
          aria-label={t("theWorld.admiral.closeAria")}
          onClick={onClose}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <div className="the-world-customizer-tabs" role="tablist" aria-label={t("theWorld.admiral.tabsAria")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "self"}
          className={`the-world-customizer-tab${tab === "self" ? " is-active" : ""}`}
          onClick={() => {
            playDistrictHover();
            setAdmiralCustomizerTab("self");
          }}
        >
          <WorldIcon name="hat" size={13} tone={tab === "self" ? "amber" : "cerulean"} />
          <span>{t("theWorld.admiral.tabSelf")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "gifts"}
          className={`the-world-customizer-tab${tab === "gifts" ? " is-active" : ""}`}
          onClick={() => {
            playDistrictHover();
            setAdmiralCustomizerTab("gifts");
          }}
        >
          <WorldIcon name="gift" size={13} tone={tab === "gifts" ? "amber" : "rose"} />
          <span>{t("theWorld.admiral.tabGifts")}</span>
          {giftableCommodores.length > 0 ? (
            <span className="the-world-customizer-tab-count">{giftableCommodores.length}</span>
          ) : null}
        </button>
        {outfit && WORLD_PROP_SETS.length > 0 && (
          <button type="button" role="tab" aria-selected={tab === "props"}
            className={`the-world-customizer-tab${tab === "props" ? " is-active" : ""}`}
            onClick={() => { playDistrictHover(); setAdmiralCustomizerTab("props"); }}>
            <WorldIcon name="crate" size={13} tone="teal" />{t("theWorld.collection.wardrobe")}
          </button>
        )}
      </div>

      {tab === "props" && outfit ? (
        <WorldOutfit {...outfit} locale={locale} />
      ) : tab === "self" ? (
        <div className="the-world-customizer-body">
          {/* 실시간 3D 제독 회전 안내 칩 */}
          <div className="the-world-customizer-hint">
            <WorldIcon name="cameraOrbit" size={13} tone="amber" />
            <span className="the-world-customizer-hint-text">{t("theWorld.admiral.dragHint")}</span>
            <span className="the-world-customizer-hat-chip">
              <WorldIcon name={activeHatMeta.icon} size={11} tone="amber" />
              <span>{t(activeHatMeta.key)}</span>
            </span>
          </div>

          {/* 8색 톤 스와치 */}
          <div className="the-world-admiral-section">
            <span className="the-world-district-section-label">{t("theWorld.admiral.toneLabel")}</span>
            <div
              className="the-world-admiral-swatches"
              role="group"
              aria-label={t("theWorld.admiral.toneGroupAria")}
            >
              {ADMIRAL_TONES.map((tone) => {
                const active = style.tone === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    className={`the-world-admiral-swatch${active ? " is-active" : ""}`}
                    data-tone={tone}
                    aria-label={t("theWorld.admiral.toneOptionAria", { tone: t(ADMIRAL_TONE_LABEL_KEYS[tone]) })}
                    aria-pressed={active}
                    onClick={() => {
                      playDistrictHover();
                      onChangeStyle({ tone });
                      onPreviewChange?.("front");
                    }}
                  >
                    <span className="the-world-admiral-swatch-dot" data-tone={tone} />
                  </button>
                );
              })}
            </div>
          </div>

          {/* 모자 선택 (스탬프 보상 들꽃 화관 포함) */}
          {renderCosmetics(
            "theWorld.admiral.hatLabel",
            "theWorld.admiral.hatGroupAria",
            ADMIRAL_HATS,
            style.hat,
            (hat) => {
              onChangeStyle({ hat });
              onPreviewChange?.("front");
            },
          )}

          {/* 망토 선택 (스탬프 보상 오로라 망토 포함) */}
          {renderCosmetics(
            "theWorld.admiral.capeLabel",
            "theWorld.admiral.capeGroupAria",
            ADMIRAL_CAPES,
            style.cape,
            (cape) => {
              onChangeStyle({ cape });
              onPreviewChange?.("back");
            },
          )}

          {/* 발걸음 궤적 선택 (스탬프 보상 무지개 별똥별 포함) */}
          {renderCosmetics(
            "theWorld.admiral.trailLabel",
            "theWorld.admiral.trailGroupAria",
            ADMIRAL_TRAILS,
            style.trail,
            (trail) => {
              onChangeStyle({ trail });
              onPreviewChange?.();
            },
          )}
        </div>
      ) : (
        <div className="the-world-customizer-body">
          <div className="the-world-customizer-hint">
            <WorldIcon name="gift" size={13} tone="rose" />
            <span className="the-world-customizer-hint-text">{t("theWorld.admiral.giftsHint")}</span>
          </div>

          {giftableCommodores.length === 0 ? (
            <div className="the-world-gazette-empty">
              <WorldIcon name="commodore" size={14} tone="cerulean" />
              <span>{t("theWorld.admiral.giftsEmpty")}</span>
            </div>
          ) : (
            <div className="the-world-gift-list">
              {giftableCommodores.map((actor) => {
                const currentGift = effectiveGifts[actor.commodoreId] ?? null;
                const isFocused = focusedCommodoreId === actor.commodoreId;
                return (
                  <div
                    key={actor.id}
                    ref={isFocused ? focusedGiftCardRef : undefined}
                    className={`the-world-gift-card${isFocused ? " is-focused" : ""}`}
                    data-tone={actor.tone}
                  >
                    <div className="the-world-gift-card-head">
                      <button
                        type="button"
                        className="the-world-gift-card-head-btn"
                        aria-label={t("theWorld.admiral.giftFocusAria", { name: actor.name })}
                        aria-pressed={isFocused}
                        onClick={() => {
                          playDistrictHover();
                          setAdmiralCustomizerFocusCommodoreId(actor.commodoreId);
                        }}
                      >
                        <span className="the-world-gazette-tone-dot" data-tone={actor.tone} aria-hidden="true" />
                        <span className="the-world-gift-card-name">{actor.name}</span>
                      </button>
                    </div>
                    <div
                      className="the-world-gift-pills"
                      role="group"
                      aria-label={t("theWorld.admiral.giftGroupAria", { name: actor.name })}
                    >
                      {GIFT_HAT_OPTIONS.map((opt) => {
                        const active = currentGift === opt.id;
                        return (
                          <button
                            key={opt.id ?? "default"}
                            type="button"
                            className={`the-world-gift-pill${active ? " is-active" : ""}`}
                            aria-pressed={active}
                            onClick={() => handleGiftSelect(actor.commodoreId, opt.id, actor.name)}
                          >
                            <WorldIcon name={opt.icon} size={12} tone={active ? "amber" : opt.tone} />
                            <span>{t(opt.key)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </aside>
  );
});
