import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect, useRef, useState } from "react";

import { playDistrictHover, playDistrictSelect, playPondSplash } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  COSMETIC_UNLOCK_THRESHOLDS,
  toggleReleasedFish,
  useReleasedFishIds,
  WORLD_STAMP_IDS,
  type WorldStampId,
  type WorldUnlockableCosmeticKind,
} from "../world-store.js";
import { WORLD_PROP_SETS } from "../props/index.js";
import { WorldPlayBook, type PlayBookProps } from "./world-play-book.js";
import { WorldCollection, type CollectionActions, type CollectionPage } from "./world-collection.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";
import { useWorldPanelDismiss } from "./world-panel-controls.js";

import { MAX_RELEASED_FISH_COUNT } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { WORLD_FISH_IDS, WORLD_FISH_SPECS, fishLengthKey, type WorldFishRarity } from "../../shared/world-fish-catalog.js";
import { FISHING_SPOTS, type FishingSpot } from "../engine/regional-fishing.js";

export { WORLD_FISH_IDS, type WorldFishId, type WorldFishRarity } from "../../shared/world-fish-catalog.js";

export type WorldStampBookTab = "stamps" | "fish" | "play" | CollectionPage;

export interface WorldStampBookProps {
  readonly collection: CollectionActions;
  readonly onFishTrip?: (spot: FishingSpot) => void;
  readonly play?: PlayBookProps | undefined;
  readonly open: boolean;
  readonly unlockedStamps: readonly WorldStampId[];
  readonly caughtFishCounts?: Readonly<Record<string, number>> | undefined;
  readonly initialTab?: WorldStampBookTab | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenCustomizer?: (() => void) | undefined;
  readonly onPondSplash?: (() => void) | undefined;
  readonly onClose: () => void;
}

const STAMP_META: Readonly<Record<WorldStampId, {
  readonly titleKey: TheWorldMessageKey;
  readonly descKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}>> = {
  first_dive: {
    titleKey: "theWorld.stamps.item.first_dive.title",
    descKey: "theWorld.stamps.item.first_dive.desc",
    icon: "sparkle",
    tone: "amber",
  },
  squadron_flight: {
    titleKey: "theWorld.stamps.item.squadron_flight.title",
    descKey: "theWorld.stamps.item.squadron_flight.desc",
    icon: "mapOverview",
    tone: "cerulean",
  },
  campfire_party: {
    titleKey: "theWorld.stamps.item.campfire_party.title",
    descKey: "theWorld.stamps.item.campfire_party.desc",
    icon: "fire",
    tone: "rose",
  },
  rain_umbrella_walk: {
    titleKey: "theWorld.stamps.item.rain_umbrella_walk.title",
    descKey: "theWorld.stamps.item.rain_umbrella_walk.desc",
    icon: "rain",
    tone: "teal",
  },
  photo_snap: {
    titleKey: "theWorld.stamps.item.photo_snap.title",
    descKey: "theWorld.stamps.item.photo_snap.desc",
    icon: "camera",
    tone: "indigo",
  },
  sky_ring_combo: {
    titleKey: "theWorld.stamps.item.sky_ring_combo.title",
    descKey: "theWorld.stamps.item.sky_ring_combo.desc",
    icon: "spin",
    tone: "amber",
  },
  tier5_citadel: {
    titleKey: "theWorld.stamps.item.tier5_citadel.title",
    descKey: "theWorld.stamps.item.tier5_citadel.desc",
    icon: "crown",
    tone: "moss",
  },
  objective_celebration: {
    titleKey: "theWorld.stamps.item.objective_celebration.title",
    descKey: "theWorld.stamps.item.objective_celebration.desc",
    icon: "confetti",
    tone: "amber",
  },
};

const fishBadges: Readonly<Record<string, { icon: WorldIconName; tone: WorldIconTone }>> = {
  meadow_minnow: { icon: "leaf", tone: "cerulean" },
  golden_koi: { icon: "crown", tone: "amber" },
  starlight_trout: { icon: "sparkle", tone: "indigo" },
  cherry_loach: { icon: "sakura", tone: "rose" },
  moon_jelly: { icon: "moon", tone: "teal" },
  rainbow_carp: { icon: "rainbow", tone: "amber" },
  star_shell: { icon: "compass", tone: "cerulean" },
  message_bottle: { icon: "mail", tone: "amber" },
};

const RARITY_LABEL_KEY: Readonly<Record<WorldFishRarity, TheWorldMessageKey>> = {
  common: "theWorld.fishing.rarityCommon",
  rare: "theWorld.fishing.rarityRare",
  legendary: "theWorld.fishing.rarityLegendary",
};

const REWARD_MILESTONES: readonly {
  readonly kind: WorldUnlockableCosmeticKind;
  readonly threshold: number;
  readonly labelKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  {
    kind: "flower_crown",
    threshold: COSMETIC_UNLOCK_THRESHOLDS.flower_crown,
    labelKey: "theWorld.stamps.rewardFlowerCrown",
    icon: "sakura",
    tone: "rose",
  },
  {
    kind: "aurora",
    threshold: COSMETIC_UNLOCK_THRESHOLDS.aurora,
    labelKey: "theWorld.stamps.rewardAuroraCape",
    icon: "cape",
    tone: "cerulean",
  },
  {
    kind: "rainbow",
    threshold: COSMETIC_UNLOCK_THRESHOLDS.rainbow,
    labelKey: "theWorld.stamps.rewardRainbowTrail",
    icon: "rainbow",
    tone: "teal",
  },
];

export const WorldStampBook = memo(function WorldStampBook({
  collection,
  onFishTrip,
  play,
  open,
  unlockedStamps,
  caughtFishCounts = {},
  initialTab = "stamps",
  locale,
  onOpenCustomizer,
  onPondSplash,
  onClose,
}: WorldStampBookProps) {
  const t = getWorldT(locale);
  const releasedFishIds = useReleasedFishIds();
  const releasedSet = new Set(releasedFishIds);
  const [activeTab, setActiveTab] = useState<WorldStampBookTab>(initialTab);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [initialTab, open]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  useWorldPanelDismiss(open, panelRef, backdropRef, onClose);

  if (!open) return null;

  const showProps = activeTab === "catalog" || activeTab === "workshop";
  const unlockedSet = new Set<WorldStampId>(unlockedStamps);
  const totalStamps = WORLD_STAMP_IDS.length;
  const collectedStamps = unlockedSet.size;
  const stampProgressPct = totalStamps > 0 ? Math.min(100, Math.round((collectedStamps / totalStamps) * 100)) : 0;

  const totalFish = WORLD_FISH_IDS.length;
  let discoveredFish = 0;
  for (const fishId of WORLD_FISH_IDS) {
    if ((caughtFishCounts[fishId] ?? 0) > 0) discoveredFish += 1;
  }
  const fishProgressPct = totalFish > 0 ? Math.min(100, Math.round((discoveredFish / totalFish) * 100)) : 0;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <section
        ref={panelRef}
        className={`the-world-panel the-world-stamp-book${WORLD_PROP_SETS.length ? " has-props" : ""}${showProps ? " is-collection" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.stamps.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name={activeTab === "fish" ? "sparkle" : activeTab === "catalog" ? "hat" : activeTab === "workshop" ? "tool" : "trophy"} size={18} tone="amber" />
            </span>
            <div>
              <h2 className="the-world-dialogue-name">{t("theWorld.stamps.title")}</h2>
              <p className="the-world-dialogue-role">{activeTab === "play"
                ? (locale === "en" ? "Pick today's sailings or visit a favorite activity." : "오늘의 출항을 고르거나 좋아하는 놀이로 떠나세요.")
                : t(activeTab === "catalog" ? "theWorld.collection.subtitle" : activeTab === "workshop" ? "theWorld.collection.instructions" : "theWorld.stamps.subtitle")}</p>
            </div>
          </div>

          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.stamps.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={15} />
          </button>
        </header>

        <div className="the-world-stamp-tabs" role="tablist" aria-label={t("theWorld.fishing.tabsAria")}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "stamps"}
            className={`the-world-stamp-tab${activeTab === "stamps" ? " is-active" : ""}`}
            onClick={() => {
              playDistrictHover();
              setActiveTab("stamps");
            }}
          >
            <WorldIcon name="trophy" size={13} tone={activeTab === "stamps" ? "amber" : "cerulean"} />
            <span>{t("theWorld.fishing.tabStamps", { count: collectedStamps, total: totalStamps })}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "fish"}
            className={`the-world-stamp-tab${activeTab === "fish" ? " is-active" : ""}`}
            onClick={() => {
              playDistrictHover();
              setActiveTab("fish");
            }}
          >
            <WorldIcon name="sparkle" size={13} tone={activeTab === "fish" ? "amber" : "teal"} />
            <span>{t("theWorld.fishing.tabFish", { count: discoveredFish, total: totalFish })}</span>
          </button>
          {play && <button type="button" role="tab" aria-selected={activeTab === "play"}
            className={`the-world-stamp-tab${activeTab === "play" ? " is-active" : ""}`}
            onClick={() => { playDistrictHover(); setActiveTab("play"); }}>
            <WorldIcon name="flag" size={14} tone={activeTab === "play" ? "amber" : "teal"} />
            <span>{locale === "en" ? "Play" : "놀이"}</span>
          </button>}
          {WORLD_PROP_SETS.length > 0 && (["catalog", "workshop"] as const).map(page => (
            <button type="button" role="tab" key={page} aria-selected={page === activeTab}
              className={`the-world-stamp-tab${activeTab === page ? " is-active" : ""}`}
              onClick={() => { playDistrictHover(); setActiveTab(page); }}>
              <WorldIcon name={page === "catalog" ? "hat" : "tool"} size={14} tone={page === activeTab ? "amber" : "moss"} />
              <span>{t(`theWorld.collection.${page}`)}</span>
            </button>
          ))}
        </div>

        {activeTab === "play" && play ? (
          <WorldPlayBook {...play} />
        ) : showProps ? (
          <WorldCollection {...collection} locale={locale} page={activeTab} changePage={setActiveTab} />
        ) : activeTab === "stamps" ? (
          <div className="the-world-panel-body the-world-stamp-body">
            {/* 상단 진행도 바 */}
            <div className="the-world-stamp-progress">
              <div className="the-world-stamp-progress-head">
                <span className="the-world-stamp-progress-label">
                  <WorldIcon name="sparkle" size={13} tone="amber" />
                  <span>{t("theWorld.stamps.progressLabel", { count: collectedStamps, total: totalStamps })}</span>
                </span>
                <span className="the-world-stamp-progress-pct">{stampProgressPct}%</span>
              </div>
              <div className="the-world-stamp-progress-track" aria-hidden="true">
                <div
                  className="the-world-stamp-progress-fill"
                  style={{ width: `${stampProgressPct}%` }}
                />
              </div>
            </div>

            {/* 3단계 해금 보상 로드맵 */}
            <section className="the-world-stamp-rewards" aria-label={t("theWorld.stamps.rewardsHeading")}>
              <div className="the-world-stamp-rewards-head">
                <h3 className="the-world-qb-section-title">{t("theWorld.stamps.rewardsHeading")}</h3>
                {onOpenCustomizer ? (
                  <button
                    type="button"
                    className="the-world-stamp-customizer-btn"
                    onClick={() => {
                      playDistrictSelect();
                      onClose();
                      onOpenCustomizer();
                    }}
                  >
                    <WorldIcon name="hat" size={13} tone="amber" />
                    <span>{t("theWorld.stamps.openCustomizer")}</span>
                  </button>
                ) : null}
              </div>

              <div className="the-world-stamp-rewards-grid">
                {REWARD_MILESTONES.map((reward) => {
                  const unlocked = collectedStamps >= reward.threshold;
                  return (
                    <div
                      key={reward.kind}
                      className={`the-world-stamp-reward-card${unlocked ? " is-unlocked" : " is-locked"}`}
                    >
                      <span className="the-world-stamp-reward-icon" aria-hidden="true">
                        <WorldIcon name={reward.icon} size={16} tone={unlocked ? "amber" : reward.tone} />
                      </span>
                      <div className="the-world-stamp-reward-copy">
                        <span className="the-world-stamp-reward-name">{t(reward.labelKey)}</span>
                        <span className="the-world-stamp-reward-req">
                          {unlocked
                            ? t("theWorld.stamps.unlockedBadge")
                            : t("theWorld.stamps.unlockReq", { count: reward.threshold })}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 2×4 항해 스탬프 그리드 */}
            <div className="the-world-stamp-grid">
              {WORLD_STAMP_IDS.map((stampId) => {
                const meta = STAMP_META[stampId];
                const unlocked = unlockedSet.has(stampId);
                return (
                  <article
                    key={stampId}
                    className={`the-world-stamp-card${unlocked ? " is-unlocked" : " is-locked"}`}
                  >
                    <div className="the-world-stamp-card-top">
                      <span className="the-world-stamp-seal" aria-hidden="true">
                        <WorldIcon name={meta.icon} size={18} tone={unlocked ? "amber" : meta.tone} />
                      </span>
                      <span className={`the-world-stamp-card-badge${unlocked ? " is-unlocked" : ""}`}>
                        {unlocked ? t("theWorld.stamps.unlockedBadge") : t("theWorld.stamps.lockedBadge")}
                      </span>
                    </div>
                    <h4 className="the-world-stamp-card-title">{t(meta.titleKey)}</h4>
                    <p className="the-world-stamp-card-desc">{t(meta.descKey)}</p>
                  </article>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="the-world-panel-body the-world-stamp-body">
            {/* 어류 도감 진행도 바 + 별빛 연못 방생 카운터 */}
            <div className="the-world-stamp-progress">
              <div className="the-world-stamp-progress-head">
                <span className="the-world-stamp-progress-label">
                  <WorldIcon name="sparkle" size={13} tone="teal" />
                  <span>{t("theWorld.fishing.progressLabel", { count: discoveredFish, total: totalFish })}</span>
                </span>
                <div className="the-world-pond-head-right">
                  <span className="the-world-pond-counter">
                    <WorldIcon name="sparkle" size={11} tone="amber" />
                    <span>
                      {t("theWorld.fishing.pondCounter", { count: releasedFishIds.length, total: MAX_RELEASED_FISH_COUNT })}
                    </span>
                  </span>
                  <span className="the-world-stamp-progress-pct">{fishProgressPct}%</span>
                </div>
              </div>
              <div className="the-world-stamp-progress-track" aria-hidden="true">
                <div
                  className="the-world-stamp-progress-fill"
                  style={{ width: `${fishProgressPct}%` }}
                />
              </div>
            </div>

            {onFishTrip && <div className="the-world-fishing-trips">
              {FISHING_SPOTS.map(spot => (
                <button key={spot.id} type="button" className="the-world-stamp-customizer-btn" onClick={() => onFishTrip(spot)}>
                  <WorldIcon name="compass" size={14} tone="teal" />
                  {locale === "en" ? spot.en : spot.ko}
                </button>
              ))}
            </div>}
            <div className="the-world-fish-grid">
              {WORLD_FISH_SPECS.map(({ id: fishId, rarity }) => {
                const meta = fishBadges[fishId];
                const best = play?.storage.getRecord(fishLengthKey(fishId));
                const count = caughtFishCounts[fishId] ?? 0;
                const caught = count > 0;
                const isReleased = releasedSet.has(fishId);
                const pondBtnLabel = isReleased
                  ? t("theWorld.fishing.inPondBtn")
                  : t("theWorld.fishing.releaseToPondShort");
                return (
                  <article
                    key={fishId}
                    className={`the-world-fish-card is-${rarity}${caught ? " is-caught" : " is-locked"}${isReleased ? " is-released" : ""}`}
                  >
                    <div className="the-world-fish-card-top">
                      <span className="the-world-fish-seal" aria-hidden="true">
                        <WorldIcon name={meta?.icon ?? "rain"} size={18} tone={caught ? meta?.tone ?? "teal" : "inherit"} />
                      </span>
                      <div className="the-world-fish-badges">
                        <span className={`the-world-fish-rarity is-${rarity}`}>
                          {t(RARITY_LABEL_KEY[rarity])}
                        </span>
                        {caught ? (
                          <span className="the-world-fish-count">
                            {t("theWorld.fishing.caughtCount", { count })}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <h4 className="the-world-fish-card-title">
                      {caught ? t(`theWorld.fishing.fish.${fishId}.title`) : "???"}
                      {caught && !!best && <small> · {locale === "en" ? "Best" : "최대"} {best} cm</small>}
                    </h4>
                    <p className="the-world-fish-card-desc">
                      {t(`theWorld.fishing.fish.${fishId}.${caught ? "desc" : "hint"}`)}
                    </p>
                    {caught ? (
                      <button
                        type="button"
                        className={`the-world-fish-pond-btn${isReleased ? " is-released" : ""}`}
                        aria-pressed={isReleased}
                        disabled={!isReleased && releasedFishIds.length >= MAX_RELEASED_FISH_COUNT}
                        aria-label={pondBtnLabel}
                        onClick={() => {
                          const releasedNow = toggleReleasedFish(fishId);
                          if (releasedNow) {
                            playPondSplash();
                            onPondSplash?.();
                          } else {
                            playDistrictHover();
                          }
                        }}
                      >
                        <WorldIcon name="sparkle" size={12} tone={isReleased ? "amber" : "teal"} />
                        <span>{pondBtnLabel}</span>
                      </button>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
});
