import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import {
  COMMODORE_STATUS_PRIORITY,
  formatCommodoreStatusLabel,
  resolveCommodoreStatusFromActor,
} from "../../shared/commodore-status-projection.js";
import {
  compareVillagesByActivity,
  compareVillagesByTerritory,
  computeVillageActivityRank,
  type WorldVillageActivityRank,
} from "../../shared/world-activity-rank.js";
import { aggregateWorldTheaters } from "../../shared/world-theater-aggregation.js";
import type { WorldActorSpec, WorldQuestBoardData, WorldSnapshot, WorldVillageSpec } from "../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { usePinnedDestinations } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldWarRoomProps {
  readonly snapshot: WorldSnapshot;
  readonly questData?: WorldQuestBoardData | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onClose: () => void;
  readonly onRallyAll: () => void;
  readonly onVisitVillage: (village: WorldVillageSpec) => void;
  readonly onChatVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onBroadcastAll: (
    message: string,
    targetCommodoreIds?: readonly string[],
  ) => Promise<number> | number | void;
}

type WarRoomSortMode = "tier" | "activity";

interface RankedVillage {
  readonly village: WorldVillageSpec;
  readonly activityRank: WorldVillageActivityRank;
  readonly totalEntries: number;
  readonly statusPriority: number;
}

const BROADCAST_PRESETS: readonly {
  readonly id: string;
  readonly labelKey: TheWorldMessageKey;
  readonly textKey: TheWorldMessageKey;
}[] = [
  {
    id: "standup",
    labelKey: "theWorld.warRoom.broadcastPresetStandupLabel",
    textKey: "theWorld.warRoom.broadcastPresetStandupText",
  },
  {
    id: "goals",
    labelKey: "theWorld.warRoom.broadcastPresetGoalsLabel",
    textKey: "theWorld.warRoom.broadcastPresetGoalsText",
  },
  {
    id: "blockers",
    labelKey: "theWorld.warRoom.broadcastPresetBlockersLabel",
    textKey: "theWorld.warRoom.broadcastPresetBlockersText",
  },
];

function computeVillageStatusPriority(
  village: WorldVillageSpec,
  actor: WorldActorSpec | undefined,
): number {
  if (actor) return resolveCommodoreStatusFromActor(actor).priority;
  if (village.needsAttention || village.openAsksCount > 0) return COMMODORE_STATUS_PRIORITY.decision;
  if (village.workStep) return COMMODORE_STATUS_PRIORITY.running;
  if (village.hasError) return COMMODORE_STATUS_PRIORITY.error;
  return COMMODORE_STATUS_PRIORITY.idle;
}

/**
 * 다크 크리스탈 「함대 통합 상황실」 모달.
 *
 * 전 사령관 마을 발전도 KPI · 실시간 운영 상태(발전도순 / 활동 우선 정렬) ·
 * 랭킹 워프 · 즉시 대화 · 전 사령관 중앙 광장 긴급 소집 ·
 * 원클릭 프리셋 포함 `@all` 전체 사령관 공지 브로드캐스트를 한곳에서 제어한다.
 *
 * 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 노출하지 않는다.
 */
export const WorldWarRoom = memo(function WorldWarRoom({
  snapshot,
  questData,
  locale,
  onClose,
  onRallyAll,
  onVisitVillage,
  onChatVillage,
  onBroadcastAll,
}: WorldWarRoomProps) {
  const t = getWorldT(locale);
  const pinnedDestinations = usePinnedDestinations();
  const pinnedSet = useMemo(() => new Set(pinnedDestinations), [pinnedDestinations]);
  const [sortMode, setSortMode] = useState<WarRoomSortMode>("activity");
  const [broadcastDraft, setBroadcastDraft] = useState("");
  const [selectedTargetIds, setSelectedTargetIds] = useState<readonly string[] | null>(null);
  const [sending, setSending] = useState(false);
  const [rankingHasMoreBelow, setRankingHasMoreBelow] = useState(false);
  const broadcastInputRef = useRef<HTMLInputElement | null>(null);
  const rankingListRef = useRef<HTMLDivElement | null>(null);

  const updateRankingScrollHint = useCallback(() => {
    const el = rankingListRef.current;
    if (!el) {
      setRankingHasMoreBelow(false);
      return;
    }
    setRankingHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  useEffect(() => {
    const id = window.requestAnimationFrame(updateRankingScrollHint);
    return () => window.cancelAnimationFrame(id);
  }, [snapshot.villages.length, sortMode, updateRankingScrollHint]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === backdropRef.current) onClose();
        return;
      }
      if (reason === "escape") {
        const ownerDoc = panelRef.current?.ownerDocument ?? document;
        if (ownerDoc.activeElement === broadcastInputRef.current && broadcastDraft.trim().length > 0) {
          setBroadcastDraft("");
          return;
        }
      }
      onClose();
    },
  });

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, (typeof snapshot.actors)[number]>();
    for (const actor of snapshot.actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [snapshot.actors]);

  const {
    rankedVillages,
    theaterSummary,
    topActivityLevel,
  } = useMemo(() => {
    const summary = aggregateWorldTheaters(snapshot.villages);
    let maxActivityLevel = 0;
    const ranked: RankedVillage[] = snapshot.villages.map((village) => {
      let villageEntries = 0;
      for (const d of village.districts) {
        villageEntries += d.totalEntries;
      }
      const activityRank = computeVillageActivityRank(village, questData);
      if (activityRank.level > maxActivityLevel) maxActivityLevel = activityRank.level;
      return {
        village,
        activityRank,
        totalEntries: villageEntries,
        statusPriority: computeVillageStatusPriority(village, actorByCommodoreId.get(village.commodoreId)),
      };
    });
    ranked.sort((a, b) =>
      sortMode === "activity"
        ? compareVillagesByActivity(a, b)
        : compareVillagesByTerritory(a, b),
    );
    return {
      rankedVillages: ranked,
      theaterSummary: summary,
      topActivityLevel: maxActivityLevel,
    };
  }, [actorByCommodoreId, questData, snapshot.villages, sortMode]);

  const allCommodoreIds = useMemo(
    () => rankedVillages.map((item) => item.village.commodoreId),
    [rankedVillages],
  );
  const allCommodoreIdSet = useMemo(() => new Set(allCommodoreIds), [allCommodoreIds]);
  const pinnedCommodoreIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const { village } of rankedVillages) {
      if (
        pinnedSet.has(`v:${village.commodoreId}`)
        || village.districts.some((d) => pinnedSet.has(`d:${d.id}`))
      ) {
        set.add(village.commodoreId);
      }
    }
    return set;
  }, [pinnedSet, rankedVillages]);
  const pinnedCommodoreIds = useMemo(
    () => allCommodoreIds.filter((id) => pinnedCommodoreIdSet.has(id)),
    [allCommodoreIds, pinnedCommodoreIdSet],
  );
  const activeCommodoreIds = useMemo(
    () => rankedVillages.filter((item) => item.statusPriority > 0).map((item) => item.village.commodoreId),
    [rankedVillages],
  );
  const effectiveTargetIds = useMemo(
    () => (
      selectedTargetIds === null
        ? allCommodoreIds
        : selectedTargetIds.filter((id) => allCommodoreIdSet.has(id))
    ),
    [allCommodoreIds, allCommodoreIdSet, selectedTargetIds],
  );
  const effectiveTargetSet = useMemo(() => new Set(effectiveTargetIds), [effectiveTargetIds]);
  const isAllTargetsSelected = allCommodoreIds.length > 0 && effectiveTargetIds.length === allCommodoreIds.length;
  const isPinnedSubsetActive =
    !isAllTargetsSelected
    && pinnedCommodoreIds.length > 0
    && effectiveTargetIds.length === pinnedCommodoreIds.length
    && pinnedCommodoreIds.every((id) => effectiveTargetSet.has(id));
  const isActiveSubsetActive =
    !isAllTargetsSelected
    && activeCommodoreIds.length > 0
    && effectiveTargetIds.length === activeCommodoreIds.length
    && activeCommodoreIds.every((id) => effectiveTargetSet.has(id));

  const toggleTargetCommodore = (commodoreId: string) => {
    playDistrictHover();
    setSelectedTargetIds((prev) => {
      const current = prev === null ? allCommodoreIds : prev.filter((id) => allCommodoreIdSet.has(id));
      const next = current.includes(commodoreId)
        ? current.filter((id) => id !== commodoreId)
        : [...current, commodoreId];
      if (next.length === allCommodoreIds.length) return null;
      return next;
    });
  };

  const handleSubmitBroadcast = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = broadcastDraft.trim();
    if (!trimmed || sending || effectiveTargetIds.length === 0) return;
    setSending(true);
    try {
      await onBroadcastAll(trimmed, isAllTargetsSelected ? undefined : effectiveTargetIds);
      setBroadcastDraft("");
    } finally {
      setSending(false);
    }
  };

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
        className="the-world-panel the-world-war-room"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.warRoom.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="warRoom" size={18} tone="amber" />
            </span>
            <div>
              <h2 className="the-world-dialogue-name">{t("theWorld.warRoom.title")}</h2>
              <p className="the-world-dialogue-role">{t("theWorld.warRoom.subtitle")}</p>
            </div>
          </div>

          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.warRoom.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={15} />
          </button>
        </header>

        <div className="the-world-panel-body the-world-wr-body">
          {/* 상단 KPI 4종 요약 */}
          <div className="the-world-wr-kpis">
            <div className="the-world-wr-kpi">
              <span className="the-world-wr-kpi-label">{t("theWorld.warRoom.kpiVillages")}</span>
              <span className="the-world-wr-kpi-val">{snapshot.villages.length}</span>
            </div>
            <div className="the-world-wr-kpi">
              <span className="the-world-wr-kpi-label">{t("theWorld.warRoom.kpiDistricts")}</span>
              <span className="the-world-wr-kpi-val">{theaterSummary.uniqueDistrictCount}</span>
              {theaterSummary.hasSharedTheaters ? (
                <span className="the-world-wr-kpi-sub">
                  {t("theWorld.warRoom.kpiDistrictsSharedSub", {
                    unique: theaterSummary.uniqueDistrictCount,
                    assigned: theaterSummary.assignedDistrictCount,
                  })}
                </span>
              ) : null}
            </div>
            <div className="the-world-wr-kpi">
              <span className="the-world-wr-kpi-label">{t("theWorld.warRoom.kpiEntries")}</span>
              <span className="the-world-wr-kpi-val">
                {t("theWorld.warRoom.entriesCount", { count: theaterSummary.uniqueTotalEntries.toLocaleString() })}
              </span>
              {theaterSummary.hasSharedTheaters ? (
                <span className="the-world-wr-kpi-sub">
                  {t("theWorld.warRoom.kpiEntriesSharedSub", { count: theaterSummary.sharedTheaterCount })}
                </span>
              ) : null}
            </div>
            <div className="the-world-wr-kpi is-emphasis">
              <span className="the-world-wr-kpi-label">{t("theWorld.warRoom.kpiTopActivity")}</span>
              <span className="the-world-wr-kpi-val">
                {topActivityLevel > 0 ? t("theWorld.activityRank.badge", { level: topActivityLevel }) : "—"}
              </span>
            </div>
          </div>

          {/* 전 사령관 긴급 소집 버튼 */}
          <button
            type="button"
            className="the-world-wr-rally-btn"
            aria-label={t("theWorld.warRoom.rallyAria")}
            disabled={snapshot.villages.length === 0}
            onClick={() => {
              onRallyAll();
            }}
          >
            <WorldIcon name="rally" size={16} tone="amber" />
            <span>{t("theWorld.warRoom.rallyBtn")}</span>
          </button>

          {/* 마을 발전도 랭킹 & 실시간 운영 현황 리스트 */}
          <section className="the-world-qb-section">
            <div className="the-world-wr-section-head">
              <h3 className="the-world-qb-section-title">
                <WorldIcon name="trophy" size={13} tone="amber" />
                <span>{t("theWorld.warRoom.rankingHeading")}</span>
              </h3>
              {rankedVillages.length > 1 ? (
                <div className="the-world-wr-sort" role="group" aria-label={t("theWorld.warRoom.sortAria")}>
                  <button
                    type="button"
                    className={`the-world-wr-sort-btn${sortMode === "activity" ? " is-active" : ""}`}
                    aria-pressed={sortMode === "activity"}
                    onClick={() => {
                      playDistrictHover();
                      setSortMode("activity");
                    }}
                  >
                    {t("theWorld.warRoom.sortActivity")}
                  </button>
                  <button
                    type="button"
                    className={`the-world-wr-sort-btn${sortMode === "tier" ? " is-active" : ""}`}
                    aria-pressed={sortMode === "tier"}
                    onClick={() => {
                      playDistrictHover();
                      setSortMode("tier");
                    }}
                  >
                    {t("theWorld.warRoom.sortTier")}
                  </button>
                </div>
              ) : null}
            </div>
            {rankedVillages.length === 0 ? (
              <div className="the-world-qb-empty">
                <WorldIcon name="warRoom" size={20} tone="cerulean" />
                <span>{t("theWorld.warRoom.broadcastEmpty")}</span>
              </div>
            ) : (
              <div className={`the-world-wr-ranking-wrap${rankingHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
              <div
                ref={rankingListRef}
                className="the-world-wr-ranking"
                onScroll={updateRankingScrollHint}
              >
                {rankedVillages.map(({ village, activityRank, totalEntries: vEntries }, idx) => {
                  const actor = actorByCommodoreId.get(village.commodoreId) ?? null;
                  const resolvedStatus = actor ? resolveCommodoreStatusFromActor(actor) : null;
                  const statusKind = resolvedStatus
                    ? (resolvedStatus.kind === "decision"
                        ? "attention"
                        : resolvedStatus.kind === "running" || resolvedStatus.kind === "queued"
                          ? "working"
                          : resolvedStatus.kind === "error"
                            ? "error"
                            : "idle")
                    : village.needsAttention || village.openAsksCount > 0
                      ? "attention"
                      : village.workStep
                        ? "working"
                        : village.hasError
                          ? "error"
                          : "idle";
                  const statusLabel = resolvedStatus
                    ? formatCommodoreStatusLabel(resolvedStatus, locale)
                    : statusKind === "attention"
                      ? t("theWorld.fastTravel.statusAttention")
                      : statusKind === "working"
                        ? t("theWorld.fastTravel.statusWorking")
                        : statusKind === "error"
                          ? t("theWorld.fastTravel.statusError")
                          : t("theWorld.fastTravel.statusIdle");
                  const sharedDistrictCount = theaterSummary.sharedDistrictsByCommodore.get(village.commodoreId) ?? 0;
                  const metaParts = [
                    ...(activityRank.completedCount > 0
                      ? [t("theWorld.warRoom.completedCount", { count: activityRank.completedCount })]
                      : []),
                    ...(activityRank.activeCount > 0
                      ? [t("theWorld.warRoom.activeObjectivesCount", { count: activityRank.activeCount })]
                      : []),
                    ...(activityRank.openAsksCount > 0
                      ? [t("theWorld.warRoom.asksCount", { count: activityRank.openAsksCount })]
                      : []),
                    village.districts.length === 1
                      ? t("theWorld.warRoom.districtsCountOne")
                      : t("theWorld.warRoom.districtsCount", { count: village.districts.length }),
                    ...(sharedDistrictCount > 0
                      ? [t("theWorld.warRoom.sharedDistrictsCount", { count: sharedDistrictCount })]
                      : []),
                    ...(vEntries > 0
                      ? [t("theWorld.warRoom.entriesCount", { count: vEntries.toLocaleString() })]
                      : []),
                  ];
                  const rankTooltip = t("theWorld.activityRank.tooltip", {
                    level: activityRank.level,
                    score: activityRank.score,
                    completed: activityRank.completedCount,
                    active: activityRank.activeCount,
                  });
                  return (
                    <div
                      key={village.id}
                      className="the-world-wr-rank-row"
                      data-tone={village.tone}
                    >
                      <button
                        type="button"
                        className="the-world-wr-rank-visit"
                        aria-label={t("theWorld.warRoom.visitAria", { name: village.label })}
                        onMouseEnter={() => playDistrictHover()}
                        onClick={() => {
                          playDistrictSelect();
                          onVisitVillage(village);
                          onClose();
                        }}
                      >
                        <span className={`the-world-wr-rank-num${idx === 0 ? " is-first" : ""}`}>
                          #{idx + 1}
                        </span>
                        {actor ? (
                          <MongleAvatar
                            base={actor.baseId}
                            tone={actor.tone}
                            role={actor.role}
                            state={actor.state}
                            activity={actor.activity}
                            size={26}
                            label={actor.name}
                            decorative
                          />
                        ) : (
                          <span className="the-world-tone-dot" data-tone={village.tone} />
                        )}
                        <div className="the-world-wr-rank-main">
                          <span className="the-world-wr-rank-name">
                            <span>{village.label}</span>
                            {pinnedCommodoreIdSet.has(village.commodoreId) ? (
                              <span
                                className="the-world-wr-rank-pin"
                                aria-label={t("theWorld.warRoom.pinnedBadgeAria")}
                                title={t("theWorld.warRoom.pinnedBadgeAria")}
                              >
                                <WorldIcon name="pin" size={11} tone="amber" />
                              </span>
                            ) : null}
                          </span>
                          <span className="the-world-wr-rank-meta">
                            {metaParts.join(" · ")}
                          </span>
                        </div>
                        <span className={`the-world-fast-travel-status is-${statusKind}`}>
                          {statusLabel}
                        </span>
                        <span className="the-world-wr-rank-badges">
                          <span
                            className="the-world-activity-rank-pill"
                            data-level={activityRank.level}
                            title={rankTooltip}
                          >
                            {t("theWorld.activityRank.badge", { level: activityRank.level })}
                          </span>
                          <span className="the-world-district-tier-pill" data-tone={village.tone}>
                            {t("theWorld.territory.badge", { tier: village.overallTier })}
                          </span>
                        </span>
                      </button>

                      <div className="the-world-wr-rank-actions">
                        {onChatVillage ? (
                          <button
                            type="button"
                            className="the-world-wr-rank-chat-btn"
                            aria-label={t("theWorld.warRoom.chatAria", { name: village.label })}
                            title={t("theWorld.warRoom.chatBtn")}
                            onClick={() => {
                              playDistrictSelect();
                              onClose();
                              onChatVillage(village);
                            }}
                          >
                            <WorldIcon name="chat" size={12} tone="amber" />
                            <span>{t("theWorld.warRoom.chatBtn")}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              {rankingHasMoreBelow ? (
                <button
                  type="button"
                  className="the-world-fast-travel-fade"
                  onClick={() => {
                    rankingListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                  }}
                >
                  <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                </button>
              ) : null}
              </div>
            )}
          </section>

          {/* 전체 또는 선택 사령관 공지·지시 브로드캐스트 폼 */}
          <section className="the-world-qb-section">
            <h3 className="the-world-qb-section-title">
              <WorldIcon name="mail" size={13} tone="cerulean" />
              <span>
                {isAllTargetsSelected
                  ? t("theWorld.warRoom.broadcastHeading")
                  : t("theWorld.warRoom.broadcastHeadingSelective")}
              </span>
            </h3>
            {rankedVillages.length > 1 ? (
              <div
                className="the-world-wr-targets"
                role="group"
                aria-label={t("theWorld.warRoom.broadcastTargetsAria")}
              >
                <div className="the-world-wr-target-presets">
                  <button
                    type="button"
                    className={`the-world-wr-broadcast-chip${isAllTargetsSelected ? " is-active" : ""}`}
                    aria-pressed={isAllTargetsSelected}
                    disabled={sending}
                    onClick={() => {
                      playDistrictHover();
                      setSelectedTargetIds(null);
                    }}
                  >
                    {t("theWorld.warRoom.targetAll", { count: allCommodoreIds.length })}
                  </button>
                  {pinnedCommodoreIds.length > 0 && pinnedCommodoreIds.length < allCommodoreIds.length ? (
                    <button
                      type="button"
                      className={`the-world-wr-broadcast-chip${isPinnedSubsetActive ? " is-active" : ""}`}
                      aria-pressed={isPinnedSubsetActive}
                      disabled={sending}
                      onClick={() => {
                        playDistrictHover();
                        setSelectedTargetIds(pinnedCommodoreIds);
                      }}
                    >
                      <WorldIcon name="pin" size={10} tone="amber" />
                      <span>{t("theWorld.warRoom.targetPinned", { count: pinnedCommodoreIds.length })}</span>
                    </button>
                  ) : null}
                  {activeCommodoreIds.length > 0 && activeCommodoreIds.length < allCommodoreIds.length ? (
                    <button
                      type="button"
                      className={`the-world-wr-broadcast-chip${isActiveSubsetActive ? " is-active" : ""}`}
                      aria-pressed={isActiveSubsetActive}
                      disabled={sending}
                      onClick={() => {
                        playDistrictHover();
                        setSelectedTargetIds(activeCommodoreIds);
                      }}
                    >
                      {t("theWorld.warRoom.targetActive", { count: activeCommodoreIds.length })}
                    </button>
                  ) : null}
                </div>
                <div className="the-world-wr-target-chips">
                  {rankedVillages.map(({ village }) => {
                    const selected = effectiveTargetSet.has(village.commodoreId);
                    return (
                      <button
                        key={village.commodoreId}
                        type="button"
                        className={`the-world-wr-target-chip${selected ? " is-selected" : ""}`}
                        data-tone={village.tone}
                        aria-pressed={selected}
                        aria-label={t("theWorld.warRoom.targetToggleAria", { name: village.label })}
                        disabled={sending}
                        onClick={() => toggleTargetCommodore(village.commodoreId)}
                      >
                        <span className="the-world-tone-dot" data-tone={village.tone} />
                        <span>{village.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {snapshot.villages.length > 0 ? (
              <div
                className="the-world-wr-broadcast-presets"
                role="group"
                aria-label={t("theWorld.warRoom.broadcastPresetsAria")}
              >
                {BROADCAST_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="the-world-wr-broadcast-chip"
                    disabled={sending}
                    onClick={() => {
                      playDistrictHover();
                      setBroadcastDraft(t(preset.textKey));
                      broadcastInputRef.current?.focus();
                    }}
                  >
                    {t(preset.labelKey)}
                  </button>
                ))}
              </div>
            ) : null}
            <form className="the-world-wr-broadcast" onSubmit={handleSubmitBroadcast}>
              <input
                ref={broadcastInputRef}
                type="text"
                className="the-world-wr-broadcast-input"
                value={broadcastDraft}
                onChange={(e) => setBroadcastDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                    e.preventDefault();
                  }
                }}
                placeholder={
                  effectiveTargetIds.length === 0
                    ? t("theWorld.warRoom.broadcastSelectOneHint")
                    : isAllTargetsSelected
                      ? t("theWorld.warRoom.broadcastPlaceholder")
                      : t("theWorld.warRoom.broadcastPlaceholderSelective", { count: effectiveTargetIds.length })
                }
                aria-label={t("theWorld.warRoom.broadcastHeading")}
                maxLength={280}
                disabled={sending || snapshot.villages.length === 0}
              />
              <button
                type="submit"
                className="the-world-primary-action"
                disabled={sending || !broadcastDraft.trim() || effectiveTargetIds.length === 0}
              >
                <WorldIcon name="rally" size={13} tone="amber" />
                <span>
                  {effectiveTargetIds.length === 0
                    ? t("theWorld.warRoom.broadcastSend")
                    : isAllTargetsSelected
                      ? t("theWorld.warRoom.broadcastSendCount", { count: effectiveTargetIds.length })
                      : t("theWorld.warRoom.broadcastSendSelected", { count: effectiveTargetIds.length })}
                </span>
              </button>
            </form>
          </section>
        </div>
      </section>
    </div>
  );
});
