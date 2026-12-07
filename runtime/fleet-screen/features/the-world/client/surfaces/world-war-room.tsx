import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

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
import { aggregateWorldTheaters, type WorldUniqueTheaterEntry } from "../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldDistrictSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
  WorldWarRoomTab,
} from "../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../standup/standup-status-adapter.js";
import type { TheWorldClientDeps } from "../deps.js";
import { usePinnedDestinations } from "../world-store.js";
import { useWorldCampaigns } from "./use-world-campaigns.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMemoryArchiveContent } from "./world-memory-archive.js";
import { WorldRoutineHubContent } from "./world-routine-board.js";

export interface WorldWarRoomProps {
  readonly snapshot: WorldSnapshot;
  readonly deps?: TheWorldClientDeps | undefined;
  readonly questData?: WorldQuestBoardData | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly initialTab?: WorldWarRoomTab | undefined;
  readonly sharedTheaterArcId?: string | null | undefined;
  readonly onClose: () => void;
  readonly onRallyAll: () => void;
  readonly onVisitVillage: (village: WorldVillageSpec) => void;
  readonly onVisitWindmill?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onVisitDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onToggleSharedArc?: ((theaterId: string) => void) | undefined;
  readonly onOpenCoOwnerRoundtable?: ((sharedTheater: WorldUniqueTheaterEntry) => void) | undefined;
  readonly onBundleDistrictCampaign?: ((sharedTheater: WorldUniqueTheaterEntry) => void) | undefined;
  readonly onOpenCampaignBoard?: (() => void) | undefined;
  readonly starlightArcsEnabled?: boolean | undefined;
  readonly onToggleStarlightArcs?: (() => void) | undefined;
  readonly onChatVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onQuoteToCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onConsolidationTriggered?: ((commodoreId: string) => void) | undefined;
}

type WarRoomSortMode = "tier" | "activity";
type WarRoomTopTab = WorldWarRoomTab;
type WarRoomViewMode = "villages" | "districts";
type WarRoomDistrictScope = "all" | "shared" | "dirty";
type WarRoomCommodoreFilter = "all" | "approval" | "attention" | "working";

interface RankedVillage {
  readonly village: WorldVillageSpec;
  readonly activityRank: WorldVillageActivityRank;
  readonly totalEntries: number;
  readonly statusPriority: number;
}

function computeVillageStatusPriority(
  village: WorldVillageSpec,
  actor: WorldActorSpec | undefined,
  hasPendingApproval: boolean,
): number {
  if (hasPendingApproval) return COMMODORE_STATUS_PRIORITY.decision + 1;
  if (actor) return resolveCommodoreStatusFromActor(actor).priority;
  if (village.needsAttention || village.openAsksCount > 0) return COMMODORE_STATUS_PRIORITY.decision;
  if (village.workStep) return COMMODORE_STATUS_PRIORITY.running;
  if (village.hasError) return COMMODORE_STATUS_PRIORITY.error;
  return COMMODORE_STATUS_PRIORITY.idle;
}

/**
 * 「함대 통합 상황실」 모달.
 *
 * 전 사령관 마을 현황 · 고유 구역 아틀라스 · 합동 캠페인 연동 ·
 * 마을 방문 및 즉시 대화 · 전 사령관 중앙 광장 긴급 소집 · 루틴 관제 · 기억 서고를 한곳에서 제어한다.
 *
 * 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 노출하지 않는다.
 */
export const WorldWarRoom = memo(function WorldWarRoom({
  snapshot,
  deps,
  questData,
  locale,
  initialTab = "overview",
  sharedTheaterArcId = null,
  onClose,
  onRallyAll,
  onVisitVillage,
  onVisitWindmill,
  onVisitDistrict,
  onToggleSharedArc,
  onOpenCoOwnerRoundtable,
  onBundleDistrictCampaign,
  onOpenCampaignBoard,
  starlightArcsEnabled = true,
  onToggleStarlightArcs,
  onChatVillage,
  onQuoteToCommodore,
  onConsolidationTriggered,
}: WorldWarRoomProps) {
  const t = getWorldT(locale);
  const pinnedDestinations = usePinnedDestinations();
  const pinnedSet = useMemo(() => new Set(pinnedDestinations), [pinnedDestinations]);
  const campaignState = useWorldCampaigns(deps);
  const campaignCounts = useMemo(() => {
    let active = 0;
    let drafts = 0;
    for (const c of campaignState.campaigns) {
      if (c.status === "active") active += 1;
      else if (c.status === "draft") drafts += 1;
    }
    return { active, drafts, playbooks: campaignState.playbooks.length };
  }, [campaignState.campaigns, campaignState.playbooks.length]);

  const [topTab, setTopTab] = useState<WarRoomTopTab>(initialTab);
  useEffect(() => {
    setTopTab(initialTab);
  }, [initialTab]);
  const [viewMode, setViewMode] = useState<WarRoomViewMode>("villages");
  const [districtScope, setDistrictScope] = useState<WarRoomDistrictScope>("all");
  const [atlasQuery, setAtlasQuery] = useState("");
  const [commodoreQuery, setCommodoreQuery] = useState("");
  const [commodoreStatusFilter, setCommodoreStatusFilter] = useState<WarRoomCommodoreFilter>("all");
  const [memoryDeepLink, setMemoryDeepLink] = useState<{
    readonly mode: "search" | "compare";
    readonly theaterId: string;
    readonly nonce: number;
  } | null>(null);
  const [sortMode, setSortMode] = useState<WarRoomSortMode>("activity");
  const [rankingHasMoreBelow, setRankingHasMoreBelow] = useState(false);

  const atlasSearchInputRef = useRef<HTMLInputElement | null>(null);
  const commodoreSearchInputRef = useRef<HTMLInputElement | null>(null);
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
    if (rankingListRef.current) {
      rankingListRef.current.scrollTop = 0;
    }
    const id = window.requestAnimationFrame(updateRankingScrollHint);
    return () => window.cancelAnimationFrame(id);
  }, [
    snapshot.villages.length,
    sortMode,
    viewMode,
    districtScope,
    atlasQuery,
    commodoreQuery,
    commodoreStatusFilter,
    topTab,
    updateRankingScrollHint,
  ]);

  useEffect(() => {
    const el = rankingListRef.current;
    const onResize = () => updateRankingScrollHint();
    window.addEventListener("resize", onResize);
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(onResize);
      observer.observe(el);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [viewMode, topTab, updateRankingScrollHint]);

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
        if (ownerDoc.activeElement === commodoreSearchInputRef.current && commodoreQuery.trim().length > 0) {
          setCommodoreQuery("");
          return;
        }
        if (ownerDoc.activeElement === atlasSearchInputRef.current && atlasQuery.trim().length > 0) {
          setAtlasQuery("");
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

  const pendingApprovalCountByCommodoreId = useMemo(
    () => countPendingApprovalsByCommodore(questData?.pendingApprovals),
    [questData?.pendingApprovals],
  );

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
        statusPriority: computeVillageStatusPriority(
          village,
          actorByCommodoreId.get(village.commodoreId),
          (pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0) > 0,
        ),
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
  }, [actorByCommodoreId, pendingApprovalCountByCommodoreId, questData, snapshot.villages, sortMode]);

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

  const scopedAtlasTheaters = useMemo(() => {
    if (districtScope === "shared") return theaterSummary.sharedTheaters;
    if (districtScope === "dirty") {
      return theaterSummary.uniqueTheaters.filter(
        (entry) => entry.git?.state === "git" && entry.git.dirtyCount > 0,
      );
    }
    return theaterSummary.uniqueTheaters;
  }, [districtScope, theaterSummary.sharedTheaters, theaterSummary.uniqueTheaters]);

  const normalizedAtlasQuery = atlasQuery.trim().toLowerCase();
  const visibleAtlasTheaters = useMemo(() => {
    if (!normalizedAtlasQuery) return scopedAtlasTheaters;
    return scopedAtlasTheaters.filter(
      (entry) =>
        entry.label.toLowerCase().includes(normalizedAtlasQuery)
        || (entry.git?.state === "git"
          && Boolean(entry.git.branch)
          && entry.git.branch!.toLowerCase().includes(normalizedAtlasQuery))
        || entry.owners.some((o) => o.commodoreName.toLowerCase().includes(normalizedAtlasQuery)),
    );
  }, [normalizedAtlasQuery, scopedAtlasTheaters]);

  const normalizedCommodoreQuery = commodoreQuery.trim().toLowerCase();
  const {
    filteredRankedVillages,
    commodoreFilterCounts,
  } = useMemo(() => {
    let approvalCount = 0;
    let attentionCount = 0;
    let workingCount = 0;
    const rows: { readonly entry: RankedVillage; readonly rankIndex: number }[] = [];
    for (let idx = 0; idx < rankedVillages.length; idx += 1) {
      const entry = rankedVillages[idx]!;
      const { village } = entry;
      const actor = actorByCommodoreId.get(village.commodoreId);
      const resolved = actor ? resolveCommodoreStatusFromActor(actor) : null;
      const hasPendingApproval = (pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0) > 0;
      const isAttention =
        village.needsAttention
        || village.openAsksCount > 0
        || Boolean(resolved?.needsAttention);
      const isWorking =
        Boolean(village.workStep)
        || village.districts.some((d) => Boolean(d.activeWorkStep))
        || Boolean(resolved?.isRunning || resolved?.isQueued);
      if (hasPendingApproval) approvalCount += 1;
      if (isAttention) attentionCount += 1;
      if (isWorking) workingCount += 1;
      if (commodoreStatusFilter === "approval" && !hasPendingApproval) continue;
      if (commodoreStatusFilter === "attention" && !isAttention) continue;
      if (commodoreStatusFilter === "working" && !isWorking) continue;
      if (normalizedCommodoreQuery) {
        const matchesName = village.label.toLowerCase().includes(normalizedCommodoreQuery);
        const matchesDistrict = village.districts.some((d) => d.label.toLowerCase().includes(normalizedCommodoreQuery));
        if (!matchesName && !matchesDistrict) continue;
      }
      rows.push({ entry, rankIndex: idx });
    }
    return {
      filteredRankedVillages: rows,
      commodoreFilterCounts: {
        all: rankedVillages.length,
        approval: approvalCount,
        attention: attentionCount,
        working: workingCount,
      },
    };
  }, [
    actorByCommodoreId,
    commodoreStatusFilter,
    normalizedCommodoreQuery,
    pendingApprovalCountByCommodoreId,
    rankedVillages,
  ]);

  useEffect(() => {
    if (commodoreStatusFilter === "approval" && commodoreFilterCounts.approval === 0) {
      setCommodoreStatusFilter("all");
    }
  }, [commodoreFilterCounts.approval, commodoreStatusFilter]);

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

        {deps ? (
          <div className="the-world-panel-tabs" role="tablist" aria-label={t("theWorld.warRoom.topTabsAria")}>
            <button
              type="button"
              role="tab"
              aria-selected={topTab === "overview"}
              data-testid="world-war-room-tab-overview"
              className={`the-world-panel-tab${topTab === "overview" ? " is-active" : ""}`}
              onClick={() => {
                playDistrictHover();
                setTopTab("overview");
              }}
            >
              <WorldIcon name="warRoom" size={14} tone={topTab === "overview" ? "inherit" : "amber"} />
              <span>{t("theWorld.warRoom.topTabOverview")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={topTab === "routines"}
              data-testid="world-war-room-tab-routines"
              className={`the-world-panel-tab${topTab === "routines" ? " is-active" : ""}`}
              onClick={() => {
                playDistrictHover();
                setTopTab("routines");
              }}
            >
              <WorldIcon name="windmill" size={14} tone={topTab === "routines" ? "inherit" : "amber"} />
              <span>{t("theWorld.warRoom.topTabRoutines")}</span>
              <span
                className={`the-world-qb-tab-count${(snapshot.routines ?? []).some((r) => r.needsAttention) ? " is-urgent" : ""}`}
              >
                {(snapshot.routines ?? []).length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={topTab === "memory"}
              data-testid="world-war-room-tab-memory"
              className={`the-world-panel-tab${topTab === "memory" ? " is-active" : ""}`}
              onClick={() => {
                playDistrictHover();
                setTopTab("memory");
              }}
            >
              <WorldIcon name="memory" size={14} tone={topTab === "memory" ? "inherit" : "teal"} />
              <span>{t("theWorld.warRoom.topTabMemory")}</span>
            </button>
          </div>
        ) : null}

        <div className="the-world-panel-body the-world-wr-body">
          {topTab === "memory" && deps ? (
            <WorldMemoryArchiveContent
              snapshot={snapshot}
              deps={deps}
              locale={locale}
              initialMode={memoryDeepLink?.mode}
              initialSharedTheaterId={memoryDeepLink?.theaterId}
              deepLinkNonce={memoryDeepLink?.nonce}
              onQuoteToCommodore={onQuoteToCommodore}
              onConsolidationTriggered={onConsolidationTriggered}
            />
          ) : topTab === "routines" && deps ? (
            <WorldRoutineHubContent
              snapshot={snapshot}
              deps={deps}
              locale={locale}
              onVisitVillage={(village) => {
                onClose();
                (onVisitWindmill ?? onVisitVillage)(village);
              }}
              onOpenDialogue={
                onChatVillage
                  ? (actorId) => {
                      const cid = actorId.replace(/^commodore:/, "");
                      const v = snapshot.villages.find((item) => item.commodoreId === cid);
                      if (v) {
                        onClose();
                        onChatVillage(v);
                      }
                    }
                  : undefined
              }
            />
          ) : (
            <>
              {/* 단일 반투명 글래스 요약 리본 */}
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

              {/* 통합 명령 바: 합동 캠페인 연동(좌) + 전 사령관 긴급 소집(우) */}
              <div className="the-world-wr-command-bar">
                {onOpenCampaignBoard ? (
                  <div className="the-world-wr-campaign-strip" data-testid="world-war-room-campaign-strip">
                    <div className="the-world-wr-campaign-strip-info">
                      <WorldIcon name="crew" size={13} tone="indigo" />
                      <span className="the-world-wr-campaign-strip-title">{t("theWorld.campaign.title")}</span>
                      <span className="the-world-wr-campaign-strip-meta">
                        {t("theWorld.campaign.warRoomSummary", {
                          active: campaignCounts.active,
                          drafts: campaignCounts.drafts,
                          playbooks: campaignCounts.playbooks,
                        })}
                      </span>
                    </div>
                    <div className="the-world-wr-campaign-strip-actions">
                      {onToggleStarlightArcs ? (
                        <button
                          type="button"
                          className={`the-world-wr-ghost-btn${starlightArcsEnabled ? " is-active" : ""}`}
                          aria-pressed={starlightArcsEnabled}
                          data-testid="world-war-room-campaign-arc-toggle"
                          onClick={() => {
                            playDistrictSelect();
                            onToggleStarlightArcs();
                          }}
                        >
                          <WorldIcon name="sparkle" size={11} tone={starlightArcsEnabled ? "amber" : "cerulean"} />
                          <span>
                            {starlightArcsEnabled
                              ? t("theWorld.campaign.arcToggleOn")
                              : t("theWorld.campaign.arcToggleOff")}
                          </span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="the-world-wr-ghost-btn is-accent"
                        data-testid="world-war-room-open-campaigns"
                        onClick={() => {
                          playDistrictSelect();
                          onOpenCampaignBoard();
                        }}
                      >
                        <WorldIcon name="questMap" size={11} tone="amber" />
                        <span>{t("theWorld.campaign.openControlBoard")}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                <button
                  type="button"
                  className="the-world-wr-rally-btn"
                  aria-label={t("theWorld.warRoom.rallyAria")}
                  disabled={snapshot.villages.length === 0}
                  onClick={() => {
                    onRallyAll();
                  }}
                >
                  <WorldIcon name="rally" size={14} tone="amber" />
                  <span>{t("theWorld.warRoom.rallyBtn")}</span>
                </button>
              </div>

              {/* 사령관 현황 & 고유 구역 아틀라스 */}
              <section
                className="the-world-qb-section the-world-wr-list-section"
                aria-label={
                  viewMode === "districts"
                    ? t("theWorld.warRoom.districtAtlasHeading")
                    : t("theWorld.warRoom.rankingHeading")
                }
              >
                {/* 1차 툴바: 보기 전환(좌) + 검색(우) */}
                <div className="the-world-wr-section-head">
                  {theaterSummary.uniqueDistrictCount > 0 ? (
                    <div
                      className="the-world-wr-view-tabs"
                      role="tablist"
                      aria-label={t("theWorld.warRoom.viewModeAria")}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === "villages"}
                        className={`the-world-wr-view-tab${viewMode === "villages" ? " is-active" : ""}`}
                        onClick={() => {
                          playDistrictHover();
                          setViewMode("villages");
                        }}
                      >
                        <span>{t("theWorld.warRoom.viewByCommodore")}</span>
                        <span className="the-world-wr-view-count">({snapshot.villages.length})</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === "districts"}
                        className={`the-world-wr-view-tab${viewMode === "districts" ? " is-active" : ""}`}
                        onClick={() => {
                          playDistrictHover();
                          setViewMode("districts");
                        }}
                      >
                        <span>{t("theWorld.warRoom.viewByDistrict", { count: theaterSummary.uniqueDistrictCount })}</span>
                      </button>
                    </div>
                  ) : (
                    <h3 className="the-world-qb-section-title">
                      <WorldIcon name="trophy" size={13} tone="amber" />
                      <span>{t("theWorld.warRoom.rankingHeading")}</span>
                    </h3>
                  )}

                  {viewMode === "villages" && rankedVillages.length > 0 ? (
                    <div className="the-world-wr-atlas-search the-world-wr-commodore-search">
                      <WorldIcon name="inspect" size={11} tone="cerulean" />
                      <input
                        ref={commodoreSearchInputRef}
                        type="text"
                        className="the-world-wr-atlas-search-input"
                        data-testid="world-war-room-commodore-search"
                        value={commodoreQuery}
                        onChange={(e) => setCommodoreQuery(e.target.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Escape" && commodoreQuery.trim().length > 0) {
                            e.preventDefault();
                            setCommodoreQuery("");
                          }
                        }}
                        placeholder={t("theWorld.warRoom.commodoreSearchPlaceholder")}
                        aria-label={t("theWorld.warRoom.commodoreSearchAria")}
                      />
                      {normalizedCommodoreQuery.length > 0 ? (
                        <span className="the-world-wr-atlas-search-count" aria-live="polite">
                          {filteredRankedVillages.length}
                        </span>
                      ) : null}
                      {commodoreQuery.length > 0 ? (
                        <button
                          type="button"
                          className="the-world-fast-travel-search-clear"
                          aria-label={t("theWorld.warRoom.commodoreSearchClearAria")}
                          onClick={() => {
                            setCommodoreQuery("");
                            commodoreSearchInputRef.current?.focus();
                          }}
                        >
                          <WorldIcon name="close" size={10} />
                        </button>
                      ) : null}
                    </div>
                  ) : viewMode === "districts" ? (
                    <div className="the-world-wr-atlas-search">
                      <WorldIcon name="inspect" size={11} tone="cerulean" />
                      <input
                        ref={atlasSearchInputRef}
                        type="text"
                        className="the-world-wr-atlas-search-input"
                        data-testid="world-war-room-atlas-search"
                        value={atlasQuery}
                        onChange={(e) => setAtlasQuery(e.target.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Escape" && atlasQuery.trim().length > 0) {
                            e.preventDefault();
                            setAtlasQuery("");
                          }
                        }}
                        placeholder={t("theWorld.warRoom.districtAtlasSearchPlaceholder")}
                        aria-label={t("theWorld.warRoom.districtAtlasSearchAria")}
                      />
                      {normalizedAtlasQuery.length > 0 ? (
                        <span className="the-world-wr-atlas-search-count" aria-live="polite">
                          {visibleAtlasTheaters.length}
                        </span>
                      ) : null}
                      {atlasQuery.length > 0 ? (
                        <button
                          type="button"
                          className="the-world-fast-travel-search-clear"
                          aria-label={t("theWorld.warRoom.districtAtlasSearchClearAria")}
                          onClick={() => {
                            setAtlasQuery("");
                            atlasSearchInputRef.current?.focus();
                          }}
                        >
                          <WorldIcon name="close" size={10} />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* 2차 툴바: 상태/범위 필터(좌) + 정렬 전환(우) */}
                {viewMode === "villages" && rankedVillages.length > 0 ? (
                  <div className="the-world-wr-commodore-toolbar">
                    <div
                      className="the-world-wr-filter-strip"
                      role="group"
                      aria-label={t("theWorld.warRoom.commodoreFilterAria")}
                    >
                      <button
                        type="button"
                        data-testid="world-war-room-commodore-filter-all"
                        className={`the-world-wr-filter-pill${commodoreStatusFilter === "all" ? " is-active" : ""}`}
                        aria-pressed={commodoreStatusFilter === "all"}
                        onClick={() => {
                          playDistrictHover();
                          setCommodoreStatusFilter("all");
                        }}
                      >
                        {t("theWorld.warRoom.commodoreFilterAll", { count: commodoreFilterCounts.all })}
                      </button>
                      {commodoreFilterCounts.approval > 0 ? (
                        <button
                          type="button"
                          data-testid="world-war-room-commodore-filter-approval"
                          className={`the-world-wr-filter-pill is-approval has-approval${commodoreStatusFilter === "approval" ? " is-active" : ""}`}
                          aria-pressed={commodoreStatusFilter === "approval"}
                          onClick={() => {
                            playDistrictHover();
                            setCommodoreStatusFilter("approval");
                          }}
                        >
                          <span className="the-world-approval-dot" aria-hidden="true" />
                          <span>{t("theWorld.warRoom.commodoreFilterApproval", { count: commodoreFilterCounts.approval })}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid="world-war-room-commodore-filter-attention"
                        className={`the-world-wr-filter-pill is-attention${commodoreStatusFilter === "attention" ? " is-active" : ""}`}
                        aria-pressed={commodoreStatusFilter === "attention"}
                        onClick={() => {
                          playDistrictHover();
                          setCommodoreStatusFilter("attention");
                        }}
                      >
                        {t("theWorld.warRoom.commodoreFilterAttention", { count: commodoreFilterCounts.attention })}
                      </button>
                      <button
                        type="button"
                        data-testid="world-war-room-commodore-filter-working"
                        className={`the-world-wr-filter-pill is-working${commodoreStatusFilter === "working" ? " is-active" : ""}`}
                        aria-pressed={commodoreStatusFilter === "working"}
                        onClick={() => {
                          playDistrictHover();
                          setCommodoreStatusFilter("working");
                        }}
                      >
                        {t("theWorld.warRoom.commodoreFilterWorking", { count: commodoreFilterCounts.working })}
                      </button>
                    </div>

                    {rankedVillages.length > 1 ? (
                      <div className="the-world-wr-sort-inline" role="group" aria-label={t("theWorld.warRoom.sortAria")}>
                        <button
                          type="button"
                          className={`the-world-wr-sort-link${sortMode === "activity" ? " is-active" : ""}`}
                          aria-pressed={sortMode === "activity"}
                          onClick={() => {
                            playDistrictHover();
                            setSortMode("activity");
                          }}
                        >
                          {t("theWorld.warRoom.sortActivity")}
                        </button>
                        <span className="the-world-wr-sort-sep" aria-hidden="true">·</span>
                        <button
                          type="button"
                          className={`the-world-wr-sort-link${sortMode === "tier" ? " is-active" : ""}`}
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
                ) : viewMode === "districts" ? (
                  <div className="the-world-wr-commodore-toolbar">
                    <div
                      className="the-world-wr-filter-strip"
                      role="group"
                      aria-label={t("theWorld.warRoom.districtAtlasHeading")}
                    >
                      <button
                        type="button"
                        className={`the-world-wr-filter-pill${districtScope === "all" ? " is-active" : ""}`}
                        data-warroom-atlas-filter="all"
                        aria-pressed={districtScope === "all"}
                        onClick={() => {
                          playDistrictHover();
                          setDistrictScope("all");
                        }}
                      >
                        {t("theWorld.warRoom.districtAtlasAll", { count: theaterSummary.uniqueDistrictCount })}
                      </button>
                      {theaterSummary.sharedTheaterCount > 0 ? (
                        <button
                          type="button"
                          className={`the-world-wr-filter-pill is-shared${districtScope === "shared" ? " is-active" : ""}`}
                          data-warroom-atlas-filter="shared"
                          aria-pressed={districtScope === "shared"}
                          onClick={() => {
                            playDistrictHover();
                            setDistrictScope("shared");
                          }}
                        >
                          {t("theWorld.warRoom.districtAtlasSharedOnly", { count: theaterSummary.sharedTheaterCount })}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`the-world-wr-filter-pill is-dirty${districtScope === "dirty" ? " is-active" : ""}${theaterSummary.dirtyTheaterCount > 0 ? " is-has-dirty" : ""}`}
                        data-warroom-atlas-filter="dirty"
                        data-dirty-count={theaterSummary.dirtyTheaterCount}
                        aria-pressed={districtScope === "dirty"}
                        onClick={() => {
                          playDistrictHover();
                          setDistrictScope("dirty");
                        }}
                      >
                        {t("theWorld.warRoom.districtAtlasDirtyOnly", { count: theaterSummary.dirtyTheaterCount })}
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* 목록 본문 */}
                {viewMode === "districts" ? (
                  visibleAtlasTheaters.length === 0 ? (
                    <div className="the-world-wr-atlas-empty" role="status">
                      <WorldIcon name="inspect" size={16} tone="cerulean" />
                      <span>
                        {normalizedAtlasQuery.length > 0
                          ? t("theWorld.warRoom.districtAtlasSearchEmpty", { query: atlasQuery.trim() })
                          : districtScope === "dirty"
                            ? t("theWorld.warRoom.districtAtlasDirtyEmpty")
                            : t("theWorld.fastTravel.districtAtlasEmpty")}
                      </span>
                    </div>
                  ) : (
                    <div className={`the-world-wr-ranking-wrap${rankingHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
                      <div
                        ref={rankingListRef}
                        className="the-world-wr-ranking is-atlas-mode"
                        onScroll={updateRankingScrollHint}
                      >
                        {visibleAtlasTheaters.map((entry) => {
                          const primary = entry.owners[0];
                          if (!primary) return null;
                          const arcActive = sharedTheaterArcId === entry.theaterId;
                          const metaParts = [
                            ...(entry.linkedObjectives.length > 0
                              ? [t("theWorld.warRoom.activeObjectivesCount", { count: entry.linkedObjectives.length })]
                              : []),
                            ...(entry.totalEntries > 0
                              ? [t("theWorld.warRoom.entriesCount", { count: entry.totalEntries.toLocaleString() })]
                              : []),
                          ];
                          const gitPulse = entry.git?.state === "git" ? entry.git : null;
                          const gitBranchDisplay = gitPulse
                            ? (gitPulse.detached
                              ? (gitPulse.branch ? `HEAD · ${gitPulse.branch}` : "HEAD")
                              : (gitPulse.branch ?? "HEAD"))
                            : null;
                          const hasSharedActions =
                            entry.isShared
                            && Boolean(
                              onToggleSharedArc
                              || deps
                              || (onOpenCoOwnerRoundtable && entry.owners.length >= 2)
                              || (onBundleDistrictCampaign && entry.owners.length >= 2),
                            );
                          return (
                            <div
                              key={entry.theaterId}
                              className={`the-world-wr-atlas-row${arcActive ? " is-arc-active" : ""}`}
                              data-tone={entry.tone}
                              data-warroom-theater-id={entry.theaterId}
                              data-warroom-theater-dirty={gitPulse ? gitPulse.dirtyCount : undefined}
                            >
                              <div className="the-world-wr-atlas-main">
                                <button
                                  type="button"
                                  className="the-world-wr-atlas-visit"
                                  onMouseEnter={() => playDistrictHover()}
                                  onClick={() => {
                                    playDistrictSelect();
                                    if (onVisitDistrict) {
                                      onVisitDistrict(primary.district, primary.village);
                                    } else {
                                      onVisitVillage(primary.village);
                                    }
                                    onClose();
                                  }}
                                >
                                  <span className="the-world-tone-dot" data-tone={entry.tone} />
                                  <span className="the-world-wr-atlas-name-col">
                                    <span className="the-world-wr-atlas-title-line">
                                      <span className="the-world-wr-rank-name">{entry.label}</span>
                                      {entry.isShared ? (
                                        <span className="the-world-wr-shared-tag">
                                          {t("theWorld.fastTravel.sharedBadge", { count: entry.owners.length })}
                                        </span>
                                      ) : null}
                                      {gitPulse && gitBranchDisplay ? (
                                        <span className="the-world-wr-atlas-git-badges" data-warroom-git-pulse="git">
                                          <span
                                            className={`the-world-wr-git-pill is-branch${gitPulse.detached ? " is-detached" : ""}`}
                                            title={gitBranchDisplay}
                                          >
                                            {gitBranchDisplay}
                                          </span>
                                          {gitPulse.dirtyCount > 0 ? (
                                            <span
                                              className="the-world-wr-git-pill is-dirty"
                                              data-warroom-git-dirty={gitPulse.dirtyCount}
                                            >
                                              {t("theWorld.warRoom.districtAtlasDirtyBadge", { count: gitPulse.dirtyCount })}
                                            </span>
                                          ) : null}
                                          {gitPulse.worktreeCount > 0 ? (
                                            <span
                                              className="the-world-wr-git-pill is-worktree"
                                              data-warroom-git-worktrees={gitPulse.worktreeCount}
                                            >
                                              {t("theWorld.warRoom.districtAtlasWorktreeBadge", { count: gitPulse.worktreeCount })}
                                            </span>
                                          ) : null}
                                        </span>
                                      ) : null}
                                    </span>
                                    {metaParts.length > 0 ? (
                                      <span className="the-world-wr-rank-meta">{metaParts.join(" · ")}</span>
                                    ) : null}
                                  </span>
                                  {entry.needsAttention || entry.activeWorkStep ? (
                                    <span className="the-world-fast-travel-status-group">
                                      {entry.needsAttention ? (
                                        <span className="the-world-wr-status is-attention">
                                          <span className="the-world-wr-status-dot" aria-hidden="true" />
                                          <span>{t("theWorld.fastTravel.statusAttention")}</span>
                                        </span>
                                      ) : null}
                                      {entry.activeWorkStep ? (
                                        <span className="the-world-wr-status is-working">
                                          <span className="the-world-wr-status-dot" aria-hidden="true" />
                                          <span>{t("theWorld.fastTravel.statusWorking")}</span>
                                        </span>
                                      ) : null}
                                    </span>
                                  ) : null}
                                  <span className="the-world-wr-metric-tier" data-tone={entry.tone}>
                                    T{entry.tier}
                                  </span>
                                </button>
                              </div>

                              <div className="the-world-wr-atlas-foot">
                                <div className="the-world-wr-atlas-owners">
                                  {entry.owners.map((owner) => {
                                    const ownerActor = actorByCommodoreId.get(owner.commodoreId);
                                    return (
                                      <button
                                        key={owner.commodoreId}
                                        type="button"
                                        className="the-world-fast-travel-owner-chip"
                                        data-tone={owner.villageTone}
                                        aria-label={t("theWorld.fastTravel.districtAtlasVisitOwnerAria", {
                                          commodore: owner.commodoreName,
                                          district: entry.label,
                                        })}
                                        onClick={() => {
                                          playDistrictSelect();
                                          if (onVisitDistrict) {
                                            onVisitDistrict(owner.district, owner.village);
                                          } else {
                                            onVisitVillage(owner.village);
                                          }
                                          onClose();
                                        }}
                                      >
                                        {ownerActor ? (
                                          <MongleAvatar
                                            base={ownerActor.baseId}
                                            tone={ownerActor.tone}
                                            role={ownerActor.role}
                                            state={ownerActor.state}
                                            activity={ownerActor.activity}
                                            size={18}
                                            label={ownerActor.name}
                                            hideBadge
                                            decorative
                                          />
                                        ) : (
                                          <span className="the-world-tone-dot" data-tone={owner.villageTone} />
                                        )}
                                        <span>{owner.commodoreName}</span>
                                      </button>
                                    );
                                  })}
                                </div>

                                {hasSharedActions ? (
                                  <div className="the-world-wr-atlas-actions">
                                    {onToggleSharedArc ? (
                                      <button
                                        type="button"
                                        className={`the-world-wr-atlas-btn${arcActive ? " is-active" : ""}`}
                                        aria-pressed={arcActive}
                                        aria-label={t("theWorld.district.sharedArcToggleAria", { name: entry.label })}
                                        onClick={() => {
                                          playDistrictSelect();
                                          onToggleSharedArc(entry.theaterId);
                                        }}
                                      >
                                        <WorldIcon name="sparkle" size={11} tone={arcActive ? "amber" : "cerulean"} />
                                        <span>
                                          {arcActive
                                            ? t("theWorld.district.sharedArcToggleOff")
                                            : t("theWorld.district.sharedArcToggleOn")}
                                        </span>
                                      </button>
                                    ) : null}
                                    {deps ? (
                                      <button
                                        type="button"
                                        className="the-world-wr-atlas-btn is-memory"
                                        data-testid="world-war-room-atlas-memory-btn"
                                        data-theater-id={entry.theaterId}
                                        aria-label={t("theWorld.warRoom.districtAtlasMemoryCompareAria", { name: entry.label })}
                                        onClick={() => {
                                          playDistrictSelect();
                                          setMemoryDeepLink((prev) => ({
                                            mode: "compare",
                                            theaterId: entry.theaterId,
                                            nonce: (prev?.nonce ?? 0) + 1,
                                          }));
                                          setTopTab("memory");
                                        }}
                                      >
                                        <WorldIcon name="memory" size={11} tone="teal" />
                                        <span>{t("theWorld.warRoom.districtAtlasMemoryCompareBtn")}</span>
                                      </button>
                                    ) : null}
                                    {onOpenCoOwnerRoundtable && entry.owners.length >= 2 ? (
                                      <button
                                        type="button"
                                        className="the-world-wr-atlas-btn is-roundtable"
                                        data-testid="world-war-room-atlas-roundtable-btn"
                                        data-theater-id={entry.theaterId}
                                        aria-label={t("theWorld.warRoom.districtAtlasRoundtableAria", { name: entry.label })}
                                        onClick={() => {
                                          playDistrictSelect();
                                          onOpenCoOwnerRoundtable(entry);
                                        }}
                                      >
                                        <WorldIcon name="crew" size={11} tone="indigo" />
                                        <span>{t("theWorld.warRoom.districtAtlasRoundtableBtn")}</span>
                                      </button>
                                    ) : null}
                                    {onBundleDistrictCampaign && entry.owners.length >= 2 ? (
                                      <button
                                        type="button"
                                        className="the-world-wr-atlas-btn is-campaign"
                                        data-testid="world-war-room-atlas-campaign-btn"
                                        data-theater-id={entry.theaterId}
                                        aria-label={`${entry.label} — ${t("theWorld.campaign.bundleAction")}`}
                                        onClick={() => {
                                          playDistrictSelect();
                                          onBundleDistrictCampaign(entry);
                                        }}
                                      >
                                        <WorldIcon name="questMap" size={11} tone="amber" />
                                        <span>{t("theWorld.campaign.bundleAction")}</span>
                                      </button>
                                    ) : null}
                                  </div>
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
                  )
                ) : rankedVillages.length === 0 ? (
                  <div className="the-world-qb-empty">
                    <WorldIcon name="warRoom" size={20} tone="cerulean" />
                    <span>{t("theWorld.warRoom.emptyVillages")}</span>
                  </div>
                ) : filteredRankedVillages.length === 0 ? (
                  <div className="the-world-wr-atlas-empty" role="status">
                    <WorldIcon name="inspect" size={16} tone="cerulean" />
                    <span>
                      {normalizedCommodoreQuery.length > 0
                        ? t("theWorld.warRoom.commodoreSearchEmpty", { query: commodoreQuery.trim() })
                        : t("theWorld.warRoom.commodoreFilterEmpty")}
                    </span>
                  </div>
                ) : (
                  <div className={`the-world-wr-ranking-wrap${rankingHasMoreBelow ? " is-scrollable-bottom" : ""}`}>
                    <div
                      ref={rankingListRef}
                      className="the-world-wr-ranking is-ranking-mode"
                      onScroll={updateRankingScrollHint}
                    >
                      {filteredRankedVillages.map(({ entry: { village, activityRank, totalEntries: vEntries }, rankIndex: idx }) => {
                        const actor = actorByCommodoreId.get(village.commodoreId) ?? null;
                        const pendingApprovalCount = pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0;
                        const hasPendingApproval = pendingApprovalCount > 0;
                        const resolvedStatus = actor ? resolveCommodoreStatusFromActor(actor) : null;
                        const statusKind = hasPendingApproval
                          ? "approval"
                          : resolvedStatus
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
                        const statusLabel = hasPendingApproval
                          ? (pendingApprovalCount > 1
                              ? t("theWorld.fastTravel.statusApprovalCount", { count: pendingApprovalCount })
                              : t("theWorld.fastTravel.statusApproval"))
                          : resolvedStatus
                            ? formatCommodoreStatusLabel(resolvedStatus, locale)
                            : statusKind === "attention"
                              ? t("theWorld.fastTravel.statusAttention")
                              : statusKind === "working"
                                ? t("theWorld.fastTravel.statusWorking")
                                : statusKind === "error"
                                  ? t("theWorld.fastTravel.statusError")
                                  : null;
                        const totalOpenObjectives = activityRank.activeCount + activityRank.reviewCount;
                        const metaParts = [
                          ...(activityRank.completedCount > 0
                            ? [t("theWorld.warRoom.completedCount", { count: activityRank.completedCount })]
                            : []),
                          ...(totalOpenObjectives > 0
                            ? [
                                activityRank.reviewCount > 0
                                  ? t("theWorld.warRoom.objectivesCountWithReview", {
                                      count: totalOpenObjectives,
                                      review: activityRank.reviewCount,
                                    })
                                  : t("theWorld.warRoom.activeObjectivesCount", { count: totalOpenObjectives }),
                              ]
                            : []),
                          ...(activityRank.openAsksCount > 0
                            ? [t("theWorld.warRoom.asksCount", { count: activityRank.openAsksCount })]
                            : []),
                          village.districts.length === 1
                            ? t("theWorld.warRoom.districtsCountOne")
                            : t("theWorld.warRoom.districtsCount", { count: village.districts.length }),
                          ...(vEntries > 0
                            ? [t("theWorld.warRoom.entriesCount", { count: vEntries.toLocaleString() })]
                            : []),
                        ];
                        const rankTooltip = t("theWorld.activityRank.tooltip", {
                          level: activityRank.level,
                          score: activityRank.score,
                          completed: activityRank.completedCount,
                          active: totalOpenObjectives,
                        });
                        return (
                          <div
                            key={village.id}
                            className={`the-world-wr-rank-row${hasPendingApproval ? " is-approval" : ""}`}
                            data-tone={village.tone}
                            data-commodore-id={village.commodoreId}
                            data-pending-approval={hasPendingApproval ? String(pendingApprovalCount) : undefined}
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
                                  size={28}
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
                              {statusKind !== "idle" && statusLabel ? (
                                <span
                                  className={`the-world-wr-status is-${statusKind}`}
                                  data-status-kind={statusKind}
                                >
                                  <span
                                    className={hasPendingApproval ? "the-world-approval-dot" : "the-world-wr-status-dot"}
                                    aria-hidden="true"
                                  />
                                  <span>{statusLabel}</span>
                                </span>
                              ) : null}
                              <span className="the-world-wr-rank-metrics" title={rankTooltip}>
                                <span
                                  className="the-world-wr-metric-activity"
                                  data-level={activityRank.level}
                                >
                                  Lv.{activityRank.level}
                                </span>
                                <span className="the-world-wr-metric-sep" aria-hidden="true">·</span>
                                <span className="the-world-wr-metric-tier" data-tone={village.tone}>
                                  T{village.overallTier}
                                </span>
                              </span>
                            </button>

                            {onChatVillage ? (
                              <div className="the-world-wr-rank-actions">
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
                              </div>
                            ) : null}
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
            </>
          )}
        </div>
      </section>
    </div>
  );
});
