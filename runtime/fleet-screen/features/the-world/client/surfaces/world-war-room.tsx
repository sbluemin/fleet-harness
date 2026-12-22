import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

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
import {
  formatWorldItemsCount,
  formatWorldPeopleCount,
  getWorldT,
} from "../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../standup/standup-status-adapter.js";
import { resolveVillageWorkSource } from "../village-aura-state.js";
import type { TheWorldClientDeps } from "../deps.js";
import {
  getWarRoomViewState,
  resolveWorldActorEffectiveHat,
  updateWarRoomViewState,
  usePinnedDestinations,
  useWorldWeatherMode,
  type WorldWarRoomCommodoreFilter,
  type WorldWarRoomDistrictScope,
  type WorldWarRoomSortMode,
  type WorldWarRoomViewMode,
} from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMemoryArchiveContent } from "./world-memory-archive.js";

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
  readonly onChatVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onQuoteToCommodore?: ((commodoreId: string) => void) | undefined;
  readonly onConsolidationTriggered?: ((commodoreId: string) => void) | undefined;
}

type WarRoomSortMode = WorldWarRoomSortMode;
type WarRoomTopTab = WorldWarRoomTab;
type WarRoomViewMode = WorldWarRoomViewMode;
type WarRoomDistrictScope = WorldWarRoomDistrictScope;
type WarRoomCommodoreFilter = WorldWarRoomCommodoreFilter;

function readRowOffsetInList(listEl: HTMLElement, rowEl: HTMLElement): number {
  const listRect = listEl.getBoundingClientRect();
  const rowRect = rowEl.getBoundingClientRect();
  if (listRect.height === 0 && rowRect.height === 0) {
    return rowEl.offsetTop - listEl.scrollTop;
  }
  return rowRect.top - listRect.top;
}

function findRowByAttr(listEl: HTMLElement, attr: string, id: string): HTMLElement | null {
  const rows = listEl.querySelectorAll<HTMLElement>(`[${attr}]`);
  for (const row of rows) {
    if (row.getAttribute(attr) === id) return row;
  }
  return null;
}

function findTopVisibleRow(
  listEl: HTMLElement,
  attr: string,
): { readonly id: string; readonly offset: number } | null {
  const listRect = listEl.getBoundingClientRect();
  const rows = listEl.querySelectorAll<HTMLElement>(`[${attr}]`);
  if (listRect.height === 0) {
    for (const row of rows) {
      const id = row.getAttribute(attr);
      if (!id) continue;
      const offset = row.offsetTop - listEl.scrollTop;
      if (offset >= 0) return { id, offset };
    }
    return null;
  }
  for (const row of rows) {
    const id = row.getAttribute(attr);
    if (!id) continue;
    const rowRect = row.getBoundingClientRect();
    if (rowRect.bottom > listRect.top + 1) {
      return { id, offset: rowRect.top - listRect.top };
    }
  }
  return null;
}

function computeRestoredScrollTop(
  listEl: HTMLElement,
  rowEl: HTMLElement | null,
  savedOffset: number | null,
  fallbackScrollTop: number,
): number {
  const hasLayoutBounds = listEl.scrollHeight > 0 || listEl.clientHeight > 0;
  const maxScroll = hasLayoutBounds
    ? Math.max(0, listEl.scrollHeight - listEl.clientHeight)
    : Number.POSITIVE_INFINITY;
  const clamp = (value: number) => Math.max(0, Math.min(maxScroll, value));
  if (!rowEl) return clamp(fallbackScrollTop);

  const listRect = listEl.getBoundingClientRect();
  const rowRect = rowEl.getBoundingClientRect();
  const hasRects = listRect.height > 0 || rowRect.height > 0;
  const rowContentTop = hasRects
    ? rowRect.top - listRect.top + listEl.scrollTop
    : rowEl.offsetTop;
  if (savedOffset === null) return clamp(rowContentTop);
  const maxOffset = hasRects && listRect.height > rowRect.height
    ? listRect.height - rowRect.height
    : savedOffset;
  const targetOffset = hasRects ? Math.max(0, Math.min(maxOffset, savedOffset)) : savedOffset;
  return clamp(rowContentTop - targetOffset);
}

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
  if (hasPendingApproval) return COMMODORE_STATUS_PRIORITY.error + 1;
  if (actor) return resolveCommodoreStatusFromActor(actor).priority;
  if (village.hasError || village.isRetrying) return COMMODORE_STATUS_PRIORITY.error;
  if (village.needsAttention || village.openAsksCount > 0) return COMMODORE_STATUS_PRIORITY.decision;
  if (resolveVillageWorkSource(village) !== "none") return COMMODORE_STATUS_PRIORITY.running;
  if (village.commodoreQueued) return COMMODORE_STATUS_PRIORITY.queued;
  return COMMODORE_STATUS_PRIORITY.idle;
}

/**
 * 「함대 통합 상황실」 모달.
 *
 * 전 사령관 마을 현황 · 고유 구역 아틀라스 ·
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
  onVisitWindmill: _onVisitWindmill,
  onVisitDistrict,
  onToggleSharedArc,
  onOpenCoOwnerRoundtable,
  onChatVillage,
  onQuoteToCommodore,
  onConsolidationTriggered,
}: WorldWarRoomProps) {
  const t = getWorldT(locale);
  const weatherMode = useWorldWeatherMode();
  const pinnedDestinations = usePinnedDestinations();
  const pinnedSet = useMemo(() => new Set(pinnedDestinations), [pinnedDestinations]);

  const [topTab, setTopTab] = useState<WarRoomTopTab>(initialTab);
  useEffect(() => {
    setTopTab(initialTab);
  }, [initialTab]);
  const initialViewState = useMemo(() => getWarRoomViewState(), []);
  const [viewMode, setViewMode] = useState<WarRoomViewMode>(initialViewState.viewMode);
  const [districtScope, setDistrictScope] = useState<WarRoomDistrictScope>(initialViewState.districtScope);
  const [atlasQuery, setAtlasQuery] = useState(initialViewState.atlasQuery);
  const [commodoreQuery, setCommodoreQuery] = useState(initialViewState.commodoreQuery);
  const [commodoreStatusFilter, setCommodoreStatusFilter] = useState<WarRoomCommodoreFilter>(
    initialViewState.commodoreStatusFilter,
  );
  const [memoryDeepLink, setMemoryDeepLink] = useState<{
    readonly mode: "search" | "compare";
    readonly theaterId: string;
    readonly nonce: number;
  } | null>(null);
  const [sortMode, setSortMode] = useState<WarRoomSortMode>(initialViewState.sortMode);
  const [rankingHasMoreBelow, setRankingHasMoreBelow] = useState(false);

  const atlasSearchInputRef = useRef<HTMLInputElement | null>(null);
  const commodoreSearchInputRef = useRef<HTMLInputElement | null>(null);
  const rankingListRef = useRef<HTMLDivElement | null>(null);
  const restoringScrollRef = useRef(false);
  const expectedRestoredScrollTopRef = useRef<number | null>(null);
  const restoredForSurfaceRef = useRef<string | null>(null);

  const updateRankingScrollHint = useCallback(() => {
    const el = rankingListRef.current;
    if (!el) {
      setRankingHasMoreBelow(false);
      return;
    }
    setRankingHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  useEffect(() => {
    updateWarRoomViewState({
      viewMode,
      districtScope,
      atlasQuery,
      commodoreQuery,
      commodoreStatusFilter,
      sortMode,
    });
  }, [viewMode, districtScope, atlasQuery, commodoreQuery, commodoreStatusFilter, sortMode]);

  const resetVillageScrollPosition = useCallback(() => {
    updateWarRoomViewState({
      villageScrollTop: 0,
      focusedCommodoreId: null,
      focusedCommodoreOffset: null,
    });
    const listEl = rankingListRef.current;
    if (listEl && viewMode === "villages") {
      restoringScrollRef.current = true;
      expectedRestoredScrollTopRef.current = 0;
      listEl.scrollTop = 0;
      window.requestAnimationFrame(() => {
        restoringScrollRef.current = false;
        expectedRestoredScrollTopRef.current = null;
        updateRankingScrollHint();
      });
    }
  }, [updateRankingScrollHint, viewMode]);

  const resetDistrictScrollPosition = useCallback(() => {
    updateWarRoomViewState({
      districtScrollTop: 0,
      focusedTheaterId: null,
      focusedTheaterOffset: null,
    });
    const listEl = rankingListRef.current;
    if (listEl && viewMode === "districts") {
      restoringScrollRef.current = true;
      expectedRestoredScrollTopRef.current = 0;
      listEl.scrollTop = 0;
      window.requestAnimationFrame(() => {
        restoringScrollRef.current = false;
        expectedRestoredScrollTopRef.current = null;
        updateRankingScrollHint();
      });
    }
  }, [updateRankingScrollHint, viewMode]);

  const handleCommodoreFilterChange = useCallback((next: WarRoomCommodoreFilter) => {
    setCommodoreStatusFilter(next);
    updateWarRoomViewState({ commodoreStatusFilter: next });
    resetVillageScrollPosition();
  }, [resetVillageScrollPosition]);

  const handleCommodoreQueryChange = useCallback((next: string) => {
    setCommodoreQuery(next);
    updateWarRoomViewState({ commodoreQuery: next });
    resetVillageScrollPosition();
  }, [resetVillageScrollPosition]);

  const handleSortModeChange = useCallback((next: WarRoomSortMode) => {
    setSortMode(next);
    updateWarRoomViewState({ sortMode: next });
    resetVillageScrollPosition();
  }, [resetVillageScrollPosition]);

  const handleDistrictScopeChange = useCallback((next: WarRoomDistrictScope) => {
    setDistrictScope(next);
    updateWarRoomViewState({ districtScope: next });
    resetDistrictScrollPosition();
  }, [resetDistrictScrollPosition]);

  const handleAtlasQueryChange = useCallback((next: string) => {
    setAtlasQuery(next);
    updateWarRoomViewState({ atlasQuery: next });
    resetDistrictScrollPosition();
  }, [resetDistrictScrollPosition]);

  const rememberVillageRow = useCallback((commodoreId: string, eventTarget?: EventTarget | null) => {
    const listEl = rankingListRef.current;
    const rowEl = (eventTarget instanceof HTMLElement
      ? eventTarget.closest<HTMLElement>("[data-commodore-id]")
      : null) ?? (listEl ? findRowByAttr(listEl, "data-commodore-id", commodoreId) : null);
    const scrollTop = listEl ? listEl.scrollTop : getWarRoomViewState().villageScrollTop;
    const offset = listEl && rowEl ? readRowOffsetInList(listEl, rowEl) : null;
    updateWarRoomViewState({
      villageScrollTop: scrollTop,
      focusedCommodoreId: commodoreId,
      focusedCommodoreOffset: offset,
    });
  }, []);

  const rememberDistrictRow = useCallback((theaterId: string, eventTarget?: EventTarget | null) => {
    const listEl = rankingListRef.current;
    const rowEl = (eventTarget instanceof HTMLElement
      ? eventTarget.closest<HTMLElement>("[data-warroom-theater-id]")
      : null) ?? (listEl ? findRowByAttr(listEl, "data-warroom-theater-id", theaterId) : null);
    const scrollTop = listEl ? listEl.scrollTop : getWarRoomViewState().districtScrollTop;
    const offset = listEl && rowEl ? readRowOffsetInList(listEl, rowEl) : null;
    updateWarRoomViewState({
      districtScrollTop: scrollTop,
      focusedTheaterId: theaterId,
      focusedTheaterOffset: offset,
    });
  }, []);

  const handleRankingScroll = useCallback(() => {
    updateRankingScrollHint();
    const listEl = rankingListRef.current;
    if (!listEl) return;
    if (restoringScrollRef.current) {
      if (
        expectedRestoredScrollTopRef.current !== null
        && Math.abs(listEl.scrollTop - expectedRestoredScrollTopRef.current) <= 1
      ) {
        return;
      }
      restoringScrollRef.current = false;
      expectedRestoredScrollTopRef.current = null;
    }
    if (viewMode === "villages") {
      const topRow = findTopVisibleRow(listEl, "data-commodore-id");
      updateWarRoomViewState({
        villageScrollTop: listEl.scrollTop,
        focusedCommodoreId: topRow?.id ?? null,
        focusedCommodoreOffset: topRow?.offset ?? null,
      });
    } else {
      const topRow = findTopVisibleRow(listEl, "data-warroom-theater-id");
      updateWarRoomViewState({
        districtScrollTop: listEl.scrollTop,
        focusedTheaterId: topRow?.id ?? null,
        focusedTheaterOffset: topRow?.offset ?? null,
      });
    }
  }, [updateRankingScrollHint, viewMode]);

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
          handleCommodoreQueryChange("");
          return;
        }
        if (ownerDoc.activeElement === atlasSearchInputRef.current && atlasQuery.trim().length > 0) {
          handleAtlasQueryChange("");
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
  } = useMemo(() => {
    const summary = aggregateWorldTheaters(snapshot.villages);
    const ranked: RankedVillage[] = snapshot.villages.map((village) => {
      let villageEntries = 0;
      for (const d of village.districts) {
        villageEntries += d.totalEntries;
      }
      const activityRank = computeVillageActivityRank(village, questData);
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
    let approvalItemsCount = 0;
    let errorCount = 0;
    let attentionCount = 0;
    let attentionItemsCount = 0;
    let workingCount = 0;
    const rows: { readonly entry: RankedVillage; readonly rankIndex: number }[] = [];
    for (let idx = 0; idx < rankedVillages.length; idx += 1) {
      const entry = rankedVillages[idx]!;
      const { village, activityRank } = entry;
      const actor = actorByCommodoreId.get(village.commodoreId);
      const resolved = actor ? resolveCommodoreStatusFromActor(actor) : null;
      const pendingApprovalsForVillage = pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0;
      const hasPendingApproval = pendingApprovalsForVillage > 0;
      const isError =
        village.hasError
        || village.isRetrying === true
        || Boolean(resolved?.isError);
      const villageAttentionItems = activityRank.openAsksCount + activityRank.reviewCount;
      const isAttention =
        village.needsAttention
        || village.openAsksCount > 0
        || villageAttentionItems > 0
        || Boolean(resolved?.needsAttention);
      const isWorking = resolveVillageWorkSource(village, snapshot.actors) !== "none";
      if (hasPendingApproval) {
        approvalCount += 1;
        approvalItemsCount += pendingApprovalsForVillage;
      }
      if (isError) errorCount += 1;
      if (isAttention) {
        attentionCount += 1;
        attentionItemsCount += villageAttentionItems;
      }
      if (isWorking) workingCount += 1;
      if (commodoreStatusFilter === "approval" && !hasPendingApproval) continue;
      if (commodoreStatusFilter === "error" && !isError) continue;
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
        approvalItems: approvalItemsCount,
        error: errorCount,
        attention: attentionCount,
        attentionItems: attentionItemsCount,
        working: workingCount,
      },
    };
  }, [
    actorByCommodoreId,
    commodoreStatusFilter,
    normalizedCommodoreQuery,
    pendingApprovalCountByCommodoreId,
    rankedVillages,
    snapshot.actors,
  ]);

  useEffect(() => {
    if (viewMode === "districts" && theaterSummary.uniqueDistrictCount === 0) {
      setViewMode("villages");
    }
  }, [theaterSummary.uniqueDistrictCount, viewMode]);

  useEffect(() => {
    if (districtScope === "shared" && theaterSummary.sharedTheaterCount === 0) {
      handleDistrictScopeChange("all");
    }
  }, [districtScope, handleDistrictScopeChange, theaterSummary.sharedTheaterCount]);

  useEffect(() => {
    if (commodoreStatusFilter === "approval" && commodoreFilterCounts.approval === 0) {
      handleCommodoreFilterChange("all");
    } else if (commodoreStatusFilter === "error" && commodoreFilterCounts.error === 0) {
      handleCommodoreFilterChange("all");
    }
  }, [
    commodoreFilterCounts.approval,
    commodoreFilterCounts.error,
    commodoreStatusFilter,
    handleCommodoreFilterChange,
  ]);

  useLayoutEffect(() => {
    const listEl = rankingListRef.current;
    const surfaceKey = `${topTab}:${viewMode}`;
    if (topTab !== "overview" || !listEl) {
      if (topTab !== "overview") {
        restoredForSurfaceRef.current = null;
      }
      updateRankingScrollHint();
      return;
    }
    if (restoredForSurfaceRef.current === surfaceKey) {
      const id = window.requestAnimationFrame(updateRankingScrollHint);
      return () => window.cancelAnimationFrame(id);
    }
    restoredForSurfaceRef.current = surfaceKey;
    const saved = getWarRoomViewState();
    const isVillages = viewMode === "villages";
    const attr = isVillages ? "data-commodore-id" : "data-warroom-theater-id";
    const focusedId = isVillages ? saved.focusedCommodoreId : saved.focusedTheaterId;
    const focusedOffset = isVillages ? saved.focusedCommodoreOffset : saved.focusedTheaterOffset;
    const fallbackScrollTop = isVillages ? saved.villageScrollTop : saved.districtScrollTop;
    const rowEl = focusedId ? findRowByAttr(listEl, attr, focusedId) : null;
    const targetScrollTop = computeRestoredScrollTop(listEl, rowEl, focusedOffset, fallbackScrollTop);

    if (focusedId && !rowEl) {
      // 보던 행이 처리 완료 등으로 최신 목록에서 빠진 경우, 앵커만 비우고 현재 위치(클램프)를 유지한다.
      if (isVillages) {
        updateWarRoomViewState({
          villageScrollTop: targetScrollTop,
          focusedCommodoreId: null,
          focusedCommodoreOffset: null,
        });
      } else {
        updateWarRoomViewState({
          districtScrollTop: targetScrollTop,
          focusedTheaterId: null,
          focusedTheaterOffset: null,
        });
      }
    }

    restoringScrollRef.current = true;
    expectedRestoredScrollTopRef.current = targetScrollTop;
    listEl.scrollTop = targetScrollTop;
    const rafId = window.requestAnimationFrame(() => {
      restoringScrollRef.current = false;
      expectedRestoredScrollTopRef.current = null;
      updateRankingScrollHint();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    topTab,
    viewMode,
    filteredRankedVillages.length,
    visibleAtlasTheaters.length,
    updateRankingScrollHint,
  ]);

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
        aria-label={topTab === "memory" ? t("theWorld.memory.aria") : t("theWorld.warRoom.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head is-inline-tabs-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon
                name={topTab === "memory" ? "memory" : "warRoom"}
                size={18}
                tone={topTab === "memory" ? "teal" : "amber"}
              />
            </span>
            <h2 className="the-world-dialogue-name">
              {topTab === "memory" ? t("theWorld.memory.title") : t("theWorld.warRoom.title")}
            </h2>
          </div>

          {deps ? (
            <div
              className="the-world-panel-tabs is-inline-head"
              role="tablist"
              aria-label={t("theWorld.warRoom.topTabsAria")}
            >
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
                <WorldIcon name="warRoom" size={13} tone={topTab === "overview" ? "inherit" : "amber"} />
                <span>{t("theWorld.warRoom.topTabOverview")}</span>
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
                <WorldIcon name="memory" size={13} tone={topTab === "memory" ? "inherit" : "teal"} />
                <span>{t("theWorld.warRoom.topTabMemory")}</span>
              </button>
            </div>
          ) : null}

          <div className="the-world-wr-head-actions">
            {topTab === "overview" ? (
              <button
                type="button"
                className="the-world-wr-rally-btn"
                aria-label={t("theWorld.warRoom.rallyAria")}
                disabled={snapshot.villages.length === 0}
                onClick={() => {
                  onRallyAll();
                }}
              >
                <WorldIcon name="rally" size={13} tone="amber" />
                <span>{t("theWorld.warRoom.rallyBtn")}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-chat-icon-btn"
              aria-label={t("theWorld.warRoom.closeAria")}
              onClick={onClose}
            >
              <WorldIcon name="close" size={15} />
            </button>
          </div>
        </header>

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
          ) : (
            <>
              {/* 사령관 현황 & 고유 구역 아틀라스 */}
              <section
                className="the-world-qb-section the-world-wr-list-section"
                aria-label={
                  viewMode === "districts"
                    ? t("theWorld.warRoom.districtAtlasHeading")
                    : t("theWorld.warRoom.rankingHeading")
                }
              >
                {/* 통합 1행 툴바: 보기 전환 + 상태/범위 필터 + 검색 + 정렬 */}
                <div className="the-world-wr-unified-toolbar">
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
                        <span className="the-world-wr-view-count">{snapshot.villages.length}</span>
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
                  ) : null}

                  {viewMode === "villages" && rankedVillages.length > 0 ? (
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
                          handleCommodoreFilterChange("all");
                        }}
                      >
                        {t("theWorld.warRoom.commodoreFilterAll", {
                          people: formatWorldPeopleCount(locale, commodoreFilterCounts.all),
                        })}
                      </button>
                      {commodoreFilterCounts.approval > 0 ? (
                        <button
                          type="button"
                          data-testid="world-war-room-commodore-filter-approval"
                          data-war-room-approval-people={commodoreFilterCounts.approval}
                          data-war-room-approval-items={commodoreFilterCounts.approvalItems}
                          className={`the-world-wr-filter-pill is-approval has-approval${commodoreStatusFilter === "approval" ? " is-active" : ""}`}
                          aria-pressed={commodoreStatusFilter === "approval"}
                          onClick={() => {
                            playDistrictHover();
                            handleCommodoreFilterChange("approval");
                          }}
                        >
                          <span className="the-world-approval-dot" aria-hidden="true" />
                          <span>
                            {commodoreFilterCounts.approvalItems > 0
                              ? t("theWorld.warRoom.commodoreFilterApprovalWithItems", {
                                people: formatWorldPeopleCount(locale, commodoreFilterCounts.approval),
                                items: formatWorldItemsCount(locale, commodoreFilterCounts.approvalItems),
                              })
                              : t("theWorld.warRoom.commodoreFilterApproval", {
                                people: formatWorldPeopleCount(locale, commodoreFilterCounts.approval),
                              })}
                          </span>
                        </button>
                      ) : null}
                      {commodoreFilterCounts.error > 0 ? (
                        <button
                          type="button"
                          data-testid="world-war-room-commodore-filter-error"
                          className={`the-world-wr-filter-pill is-error has-error${commodoreStatusFilter === "error" ? " is-active" : ""}`}
                          aria-pressed={commodoreStatusFilter === "error"}
                          onClick={() => {
                            playDistrictHover();
                            handleCommodoreFilterChange("error");
                          }}
                        >
                          {t("theWorld.warRoom.commodoreFilterError", {
                            people: formatWorldPeopleCount(locale, commodoreFilterCounts.error),
                          })}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid="world-war-room-commodore-filter-attention"
                        data-war-room-attention-people={commodoreFilterCounts.attention}
                        data-war-room-attention-items={commodoreFilterCounts.attentionItems}
                        className={`the-world-wr-filter-pill is-attention${commodoreStatusFilter === "attention" ? " is-active" : ""}`}
                        aria-pressed={commodoreStatusFilter === "attention"}
                        onClick={() => {
                          playDistrictHover();
                          handleCommodoreFilterChange("attention");
                        }}
                      >
                        {commodoreFilterCounts.attentionItems > 0
                          ? t("theWorld.warRoom.commodoreFilterAttentionWithItems", {
                            people: formatWorldPeopleCount(locale, commodoreFilterCounts.attention),
                            items: formatWorldItemsCount(locale, commodoreFilterCounts.attentionItems),
                          })
                          : t("theWorld.warRoom.commodoreFilterAttention", {
                            people: formatWorldPeopleCount(locale, commodoreFilterCounts.attention),
                          })}
                      </button>
                      <button
                        type="button"
                        data-testid="world-war-room-commodore-filter-working"
                        className={`the-world-wr-filter-pill is-working${commodoreStatusFilter === "working" ? " is-active" : ""}`}
                        aria-pressed={commodoreStatusFilter === "working"}
                        onClick={() => {
                          playDistrictHover();
                          handleCommodoreFilterChange("working");
                        }}
                      >
                        {t("theWorld.warRoom.commodoreFilterWorking", {
                          people: formatWorldPeopleCount(locale, commodoreFilterCounts.working),
                        })}
                      </button>
                    </div>
                  ) : viewMode === "districts" ? (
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
                          handleDistrictScopeChange("all");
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
                            handleDistrictScopeChange("shared");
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
                          handleDistrictScopeChange("dirty");
                        }}
                      >
                        {t("theWorld.warRoom.districtAtlasDirtyOnly", { count: theaterSummary.dirtyTheaterCount })}
                      </button>
                    </div>
                  ) : null}

                  <div className="the-world-wr-toolbar-right">
                    {viewMode === "villages" && rankedVillages.length > 0 ? (
                      <div className="the-world-wr-atlas-search the-world-wr-commodore-search">
                        <WorldIcon name="inspect" size={11} tone="cerulean" />
                        <input
                          ref={commodoreSearchInputRef}
                          type="text"
                          className="the-world-wr-atlas-search-input"
                          data-testid="world-war-room-commodore-search"
                          value={commodoreQuery}
                          onChange={(e) => handleCommodoreQueryChange(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Escape" && commodoreQuery.trim().length > 0) {
                              e.preventDefault();
                              handleCommodoreQueryChange("");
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
                              handleCommodoreQueryChange("");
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
                          onChange={(e) => handleAtlasQueryChange(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Escape" && atlasQuery.trim().length > 0) {
                              e.preventDefault();
                              handleAtlasQueryChange("");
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
                              handleAtlasQueryChange("");
                              atlasSearchInputRef.current?.focus();
                            }}
                          >
                            <WorldIcon name="close" size={10} />
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {viewMode === "villages" && rankedVillages.length > 1 ? (
                      <div className="the-world-wr-sort-inline" role="group" aria-label={t("theWorld.warRoom.sortAria")}>
                        <button
                          type="button"
                          className={`the-world-wr-sort-link${sortMode === "activity" ? " is-active" : ""}`}
                          aria-pressed={sortMode === "activity"}
                          onClick={() => {
                            playDistrictHover();
                            handleSortModeChange("activity");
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
                            handleSortModeChange("tier");
                          }}
                        >
                          {t("theWorld.warRoom.sortTier")}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>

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
                        onScroll={handleRankingScroll}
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
                              || (onOpenCoOwnerRoundtable && entry.owners.length >= 2),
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
                                  onClick={(e) => {
                                    playDistrictSelect();
                                    rememberDistrictRow(entry.theaterId, e.currentTarget);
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
                                        onClick={(e) => {
                                          playDistrictSelect();
                                          rememberDistrictRow(entry.theaterId, e.currentTarget);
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
                                            hat={resolveWorldActorEffectiveHat(ownerActor, weatherMode)}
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
                                        onClick={(e) => {
                                          playDistrictSelect();
                                          rememberDistrictRow(entry.theaterId, e.currentTarget);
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
                                        onClick={(e) => {
                                          playDistrictSelect();
                                          rememberDistrictRow(entry.theaterId, e.currentTarget);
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
                                        onClick={(e) => {
                                          playDistrictSelect();
                                          rememberDistrictRow(entry.theaterId, e.currentTarget);
                                          onOpenCoOwnerRoundtable(entry);
                                        }}
                                      >
                                        <WorldIcon name="crew" size={11} tone="indigo" />
                                        <span>{t("theWorld.warRoom.districtAtlasRoundtableBtn")}</span>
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
                        <div className="the-world-scroll-hint-footer">
                          <button
                            type="button"
                            className="the-world-fast-travel-fade"
                            onClick={() => {
                              rankingListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                            }}
                          >
                            <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                          </button>
                        </div>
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
                      onScroll={handleRankingScroll}
                    >
                      {filteredRankedVillages.map(({ entry: { village, activityRank, totalEntries: vEntries }, rankIndex: idx }) => {
                        const actor = actorByCommodoreId.get(village.commodoreId) ?? null;
                        const pendingApprovalCount = pendingApprovalCountByCommodoreId.get(village.commodoreId) ?? 0;
                        const hasPendingApproval = pendingApprovalCount > 0;
                        const resolvedStatus = actor ? resolveCommodoreStatusFromActor(actor) : null;
                        const workSource = resolveVillageWorkSource(village, snapshot.actors);
                        const isErrorState =
                          resolvedStatus?.kind === "error"
                          || village.hasError
                          || village.isRetrying === true;
                        const statusKind = hasPendingApproval
                          ? "approval"
                          : isErrorState
                            ? "error"
                            : resolvedStatus?.kind === "decision"
                              || village.needsAttention
                              || village.openAsksCount > 0
                              || activityRank.reviewCount > 0
                              ? "attention"
                              : resolvedStatus?.kind === "running" || workSource !== "none"
                                ? "working"
                                : "idle";
                        const statusLabel = hasPendingApproval
                          ? (pendingApprovalCount > 1
                              ? t("theWorld.fastTravel.statusApprovalCount", { count: pendingApprovalCount })
                              : t("theWorld.fastTravel.statusApproval"))
                          : isErrorState
                            ? formatCommodoreStatusLabel(
                                resolvedStatus?.kind === "error"
                                  ? resolvedStatus
                                  : { kind: "error", step: null, isRetrying: village.isRetrying === true },
                                locale,
                              )
                            : statusKind === "attention"
                              ? t("theWorld.fastTravel.statusAttention")
                              : resolvedStatus?.kind === "running"
                                ? formatCommodoreStatusLabel(resolvedStatus, locale)
                                : workSource === "team"
                                  ? t("theWorld.fastTravel.statusTeamWorking")
                                  : resolvedStatus?.kind === "queued"
                                    ? formatCommodoreStatusLabel(resolvedStatus, locale)
                                    : null;
                        const totalOpenObjectives = activityRank.activeCount + activityRank.reviewCount;
                        const metaParts = [
                          ...(sortMode === "tier" && vEntries > 0
                            ? [t("theWorld.warRoom.territoryEntries", { count: vEntries.toLocaleString() })]
                            : []),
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
                        ];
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
                              onClick={(e) => {
                                playDistrictSelect();
                                rememberVillageRow(village.commodoreId, e.currentTarget);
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
                                  hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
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
                              <span className="the-world-wr-rank-metrics">
                                {sortMode === "activity" ? (
                                  <span
                                    className="the-world-wr-metric-activity"
                                    data-level={activityRank.level}
                                    title={t("theWorld.activityRank.tooltip", {
                                      level: activityRank.level,
                                      score: activityRank.score,
                                      completed: activityRank.completedCount,
                                      active: totalOpenObjectives,
                                    })}
                                  >
                                    Lv.{activityRank.level}
                                  </span>
                                ) : (
                                  <span className="the-world-wr-metric-tier" data-tone={village.tone}>
                                    T{village.overallTier}
                                  </span>
                                )}
                              </span>
                            </button>

                            {onChatVillage ? (
                              <div className="the-world-wr-rank-actions">
                                <button
                                  type="button"
                                  className="the-world-wr-rank-chat-btn"
                                  aria-label={t("theWorld.warRoom.chatAria", { name: village.label })}
                                  title={t("theWorld.warRoom.chatBtn")}
                                  onClick={(e) => {
                                    playDistrictSelect();
                                    rememberVillageRow(village.commodoreId, e.currentTarget);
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
                      <div className="the-world-scroll-hint-footer">
                        <button
                          type="button"
                          className="the-world-fast-travel-fade"
                          onClick={() => {
                            rankingListRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                          }}
                        >
                          <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
                        </button>
                      </div>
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
