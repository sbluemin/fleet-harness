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
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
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
  readonly onBroadcastAll: (
    message: string,
    targetCommodoreIds?: readonly string[],
  ) => Promise<number> | number | void;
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
  onBroadcastAll,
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
  const [broadcastDraft, setBroadcastDraft] = useState("");
  const [selectedTargetIds, setSelectedTargetIds] = useState<readonly string[] | null>(null);
  const [sharedTargetQuery, setSharedTargetQuery] = useState("");
  const [sharedTargetsExpanded, setSharedTargetsExpanded] = useState(false);
  const [sending, setSending] = useState(false);
  const [rankingHasMoreBelow, setRankingHasMoreBelow] = useState(false);
  const broadcastInputRef = useRef<HTMLInputElement | null>(null);
  const atlasSearchInputRef = useRef<HTMLInputElement | null>(null);
  const commodoreSearchInputRef = useRef<HTMLInputElement | null>(null);
  const sharedSearchInputRef = useRef<HTMLInputElement | null>(null);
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
  }, [snapshot.villages.length, sortMode, viewMode, districtScope, atlasQuery, commodoreQuery, commodoreStatusFilter, topTab, updateRankingScrollHint]);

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
        if (ownerDoc.activeElement === sharedSearchInputRef.current && sharedTargetQuery.trim().length > 0) {
          setSharedTargetQuery("");
          return;
        }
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
  }, [actorByCommodoreId, commodoreStatusFilter, normalizedCommodoreQuery, pendingApprovalCountByCommodoreId, rankedVillages]);

  useEffect(() => {
    if (commodoreStatusFilter === "approval" && commodoreFilterCounts.approval === 0) {
      setCommodoreStatusFilter("all");
    }
  }, [commodoreFilterCounts.approval, commodoreStatusFilter]);

  const normalizedSharedQuery = sharedTargetQuery.trim().toLowerCase();
  const filteredSharedTargets = useMemo(() => {
    if (!normalizedSharedQuery) return theaterSummary.sharedTheaters;
    return theaterSummary.sharedTheaters.filter(
      (shared) =>
        shared.label.toLowerCase().includes(normalizedSharedQuery)
        || shared.theaterId.toLowerCase().includes(normalizedSharedQuery)
        || shared.owners.some((o) => o.commodoreName.toLowerCase().includes(normalizedSharedQuery)),
    );
  }, [normalizedSharedQuery, theaterSummary.sharedTheaters]);
  const SHARED_PREVIEW_LIMIT = 4;
  const isSharedTargetListExpanded = sharedTargetsExpanded || normalizedSharedQuery.length > 0;
  const displayedSharedTargets = isSharedTargetListExpanded
    ? filteredSharedTargets
    : filteredSharedTargets.slice(0, SHARED_PREVIEW_LIMIT);
  const hiddenSharedTargetCount = Math.max(0, filteredSharedTargets.length - displayedSharedTargets.length);

  const selectSharedTheaterBroadcastTargets = useCallback((commodoreIds: readonly string[], focusInput = false) => {
    const validIds = commodoreIds.filter((id) => allCommodoreIdSet.has(id));
    if (validIds.length === 0) return;
    playDistrictHover();
    setSelectedTargetIds((prev) => {
      if (
        !focusInput
        && prev !== null
        && prev.length === validIds.length
        && validIds.every((id) => prev.includes(id))
      ) {
        return null;
      }
      return validIds.length === allCommodoreIds.length ? null : validIds;
    });
    if (focusInput) {
      window.requestAnimationFrame(() => broadcastInputRef.current?.focus());
    }
  }, [allCommodoreIds.length, allCommodoreIdSet]);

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

          {onOpenCampaignBoard ? (
            <div className="the-world-wr-campaign-strip" data-testid="world-war-room-campaign-strip">
              <div className="the-world-wr-campaign-strip-info">
                <WorldIcon name="crew" size={14} tone="indigo" />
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
                    className={`the-world-btn${starlightArcsEnabled ? " is-active" : ""}`}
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
                  className="the-world-btn is-active"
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

          {/* 마을 발전도 랭킹 & 고유 구역 아틀라스 */}
          <section className="the-world-qb-section the-world-wr-list-section">
            <div className="the-world-wr-section-head">
              <div className="the-world-wr-head-left">
                <h3 className="the-world-qb-section-title">
                  <WorldIcon name={viewMode === "districts" ? "compass" : "trophy"} size={13} tone="amber" />
                  <span>
                    {viewMode === "districts"
                      ? t("theWorld.warRoom.districtAtlasHeading")
                      : t("theWorld.warRoom.rankingHeading")}
                  </span>
                </h3>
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
                      className={`the-world-wr-sort-btn${viewMode === "villages" ? " is-active" : ""}`}
                      onClick={() => {
                        playDistrictHover();
                        setViewMode("villages");
                      }}
                    >
                      {t("theWorld.warRoom.viewByCommodore")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "districts"}
                      className={`the-world-wr-sort-btn${viewMode === "districts" ? " is-active" : ""}`}
                      onClick={() => {
                        playDistrictHover();
                        setViewMode("districts");
                      }}
                    >
                      {t("theWorld.warRoom.viewByDistrict", { count: theaterSummary.uniqueDistrictCount })}
                    </button>
                  </div>
                ) : null}
              </div>
              {viewMode === "villages" && rankedVillages.length > 1 ? (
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
              ) : viewMode === "districts" ? (
                <div className="the-world-wr-atlas-controls">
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
                  <div className="the-world-wr-sort" role="group" aria-label={t("theWorld.warRoom.districtAtlasHeading")}>
                    <button
                      type="button"
                      className={`the-world-wr-sort-btn${districtScope === "all" ? " is-active" : ""}`}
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
                        className={`the-world-wr-sort-btn${districtScope === "shared" ? " is-active" : ""}`}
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
                      className={`the-world-wr-sort-btn${districtScope === "dirty" ? " is-active" : ""}${theaterSummary.dirtyTheaterCount > 0 ? " is-has-dirty" : ""}`}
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
            </div>
            {viewMode === "villages" && rankedVillages.length > 0 ? (
              <div className="the-world-wr-commodore-toolbar">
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
                <div
                  className="the-world-wr-sort"
                  role="group"
                  aria-label={t("theWorld.warRoom.commodoreFilterAria")}
                >
                  <button
                    type="button"
                    data-testid="world-war-room-commodore-filter-all"
                    className={`the-world-wr-sort-btn${commodoreStatusFilter === "all" ? " is-active" : ""}`}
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
                      className={`the-world-wr-sort-btn is-approval has-approval${commodoreStatusFilter === "approval" ? " is-active" : ""}`}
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
                    className={`the-world-wr-sort-btn${commodoreStatusFilter === "attention" ? " is-active" : ""}`}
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
                    className={`the-world-wr-sort-btn${commodoreStatusFilter === "working" ? " is-active" : ""}`}
                    aria-pressed={commodoreStatusFilter === "working"}
                    onClick={() => {
                      playDistrictHover();
                      setCommodoreStatusFilter("working");
                    }}
                  >
                    {t("theWorld.warRoom.commodoreFilterWorking", { count: commodoreFilterCounts.working })}
                  </button>
                </div>
              </div>
            ) : null}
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
                    const ownerIds = entry.owners.map((o) => o.commodoreId);
                    const isTargeted =
                      !isAllTargetsSelected
                      && ownerIds.length > 0
                      && effectiveTargetIds.length === ownerIds.length
                      && ownerIds.every((id) => effectiveTargetSet.has(id));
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
                    return (
                      <div
                        key={entry.theaterId}
                        className="the-world-wr-atlas-row"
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
                                  <span className="the-world-fast-travel-shared-pill">
                                    {t("theWorld.fastTravel.sharedBadge", { count: entry.owners.length })}
                                  </span>
                                ) : (
                                  <span className="the-world-fast-travel-solo-pill">
                                    {t("theWorld.fastTravel.soloBadge")}
                                  </span>
                                )}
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
                                  <span className="the-world-fast-travel-status is-attention">
                                    {t("theWorld.fastTravel.statusAttention")}
                                  </span>
                                ) : null}
                                {entry.activeWorkStep ? (
                                  <span className="the-world-fast-travel-status is-working">
                                    {t("theWorld.fastTravel.statusWorking")}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                            <span className="the-world-district-tier-pill" data-tone={entry.tone}>
                              T{entry.tier}
                            </span>
                          </button>

                          <div className="the-world-wr-atlas-actions">
                            {entry.isShared && onToggleSharedArc ? (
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
                            {entry.isShared ? (
                              <button
                                type="button"
                                className={`the-world-wr-atlas-btn${isTargeted ? " is-active" : ""}`}
                                aria-pressed={isTargeted}
                                aria-label={t("theWorld.warRoom.districtAtlasTargetAria", { name: entry.label })}
                                onClick={() => selectSharedTheaterBroadcastTargets(ownerIds, true)}
                              >
                                <WorldIcon name="mail" size={11} tone="amber" />
                                <span>{t("theWorld.warRoom.districtAtlasTargetBtn")}</span>
                              </button>
                            ) : null}
                            {entry.isShared && deps ? (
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
                            {entry.isShared && onOpenCoOwnerRoundtable && entry.owners.length >= 2 ? (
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
                            {entry.isShared && onBundleDistrictCampaign && entry.owners.length >= 2 ? (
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
                        </div>
                        <div className="the-world-wr-atlas-owners">
                          {entry.owners.map((owner) => (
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
                              <span className="the-world-tone-dot" data-tone={owner.villageTone} />
                              <span>{owner.commodoreName}</span>
                            </button>
                          ))}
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
                <span>{t("theWorld.warRoom.broadcastEmpty")}</span>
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
                            : t("theWorld.fastTravel.statusIdle");
                  const sharedDistrictCount = theaterSummary.sharedDistrictsByCommodore.get(village.commodoreId) ?? 0;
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
                        <span
                          className={`the-world-fast-travel-status is-${statusKind}`}
                          data-status-kind={statusKind}
                        >
                          {hasPendingApproval ? (
                            <span className="the-world-approval-dot" aria-hidden="true" />
                          ) : null}
                          <span>{statusLabel}</span>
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
          <section className="the-world-qb-section the-world-wr-broadcast-section">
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
                {theaterSummary.sharedTheaters.length > 0 ? (
                  <div
                    className={`the-world-wr-shared-targets${isSharedTargetListExpanded ? " is-expanded" : ""}`}
                    role="group"
                    aria-label={t("theWorld.warRoom.targetSharedGroupLabel")}
                  >
                    <div className="the-world-wr-shared-targets-head">
                      <span className="the-world-wr-shared-targets-label">
                        <WorldIcon name="crew" size={11} tone="indigo" />
                        <span>{t("theWorld.warRoom.targetSharedGroupLabel")}</span>
                        <span className="the-world-wr-shared-count">{theaterSummary.sharedTheaters.length}</span>
                      </span>
                      {theaterSummary.sharedTheaters.length > SHARED_PREVIEW_LIMIT ? (
                        <div className="the-world-wr-shared-controls">
                          <div className="the-world-wr-shared-search">
                            <WorldIcon name="inspect" size={11} tone="cerulean" />
                            <input
                              ref={sharedSearchInputRef}
                              type="text"
                              className="the-world-wr-shared-search-input"
                              value={sharedTargetQuery}
                              disabled={sending}
                              onChange={(e) => setSharedTargetQuery(e.target.value)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Escape" && sharedTargetQuery.trim().length > 0) {
                                  e.preventDefault();
                                  setSharedTargetQuery("");
                                }
                              }}
                              placeholder={t("theWorld.warRoom.sharedSearchPlaceholder")}
                              aria-label={t("theWorld.warRoom.sharedSearchAria")}
                            />
                            {sharedTargetQuery.length > 0 ? (
                              <button
                                type="button"
                                className="the-world-fast-travel-search-clear"
                                aria-label={t("theWorld.warRoom.sharedSearchClearAria")}
                                onClick={() => {
                                  setSharedTargetQuery("");
                                  sharedSearchInputRef.current?.focus();
                                }}
                              >
                                <WorldIcon name="close" size={10} />
                              </button>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className={`the-world-wr-shared-toggle${isSharedTargetListExpanded ? " is-active" : ""}`}
                            aria-expanded={isSharedTargetListExpanded}
                            disabled={sending}
                            onClick={() => {
                              playDistrictHover();
                              if (isSharedTargetListExpanded) {
                                setSharedTargetsExpanded(false);
                                setSharedTargetQuery("");
                              } else {
                                setSharedTargetsExpanded(true);
                              }
                            }}
                          >
                            <span>
                              {isSharedTargetListExpanded
                                ? t("theWorld.warRoom.sharedCollapseBtn")
                                : t("theWorld.warRoom.sharedExpandBtn", { count: theaterSummary.sharedTheaters.length })}
                            </span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                    {displayedSharedTargets.length > 0 ? (
                      <div className="the-world-wr-shared-target-chips">
                        {displayedSharedTargets.map((shared) => {
                          const ownerIds = shared.owners.map((o) => o.commodoreId);
                          const isSharedActive =
                            !isAllTargetsSelected
                            && ownerIds.length > 0
                            && effectiveTargetIds.length === ownerIds.length
                            && ownerIds.every((id) => effectiveTargetSet.has(id));
                          return (
                            <button
                              key={shared.theaterId}
                              type="button"
                              className={`the-world-wr-shared-target-chip${isSharedActive ? " is-active" : ""}`}
                              data-tone={shared.tone}
                              data-shared-target-theater-id={shared.theaterId}
                              aria-pressed={isSharedActive}
                              aria-label={t("theWorld.warRoom.targetSharedChipAria", {
                                name: shared.label,
                                count: shared.owners.length,
                              })}
                              disabled={sending}
                              onClick={() => selectSharedTheaterBroadcastTargets(ownerIds)}
                            >
                              <span className="the-world-tone-dot" data-tone={shared.tone} />
                              <span>
                                {t("theWorld.warRoom.targetSharedChip", {
                                  name: shared.label,
                                  count: shared.owners.length,
                                })}
                              </span>
                            </button>
                          );
                        })}
                        {hiddenSharedTargetCount > 0 ? (
                          <button
                            type="button"
                            className="the-world-wr-shared-more-chip"
                            disabled={sending}
                            onClick={() => {
                              playDistrictHover();
                              setSharedTargetsExpanded(true);
                            }}
                          >
                            {t("theWorld.warRoom.sharedMoreBtn", { count: hiddenSharedTargetCount })}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="the-world-wr-shared-empty">
                        {t("theWorld.warRoom.sharedSearchEmpty", { query: sharedTargetQuery.trim() })}
                      </div>
                    )}
                  </div>
                ) : null}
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
            </>
          )}
        </div>
      </section>
    </div>
  );
});
