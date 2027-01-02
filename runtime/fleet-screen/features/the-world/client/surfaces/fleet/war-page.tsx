import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatusFromActor,
} from "../../../shared/commodore-status-projection.js";
import {
  compareVillagesByActivity,
  compareVillagesByTerritory,
  computeVillageActivityRank,
  type WorldVillageActivityRank,
} from "../../../shared/world-activity-rank.js";
import { aggregateWorldTheaters, type WorldUniqueTheaterEntry } from "../../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldDistrictSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../../standup/standup-status-adapter.js";
import { resolveVillageWorkSource } from "../../village-aura-state.js";
import {
  getWarRoomViewState,
  updateWarRoomViewState,
  usePinnedDestinations,
  type WorldWarRoomDistrictScope,
  type WorldWarRoomSortMode,
  type WorldWarRoomViewMode,
} from "../../world-store.js";
import { KitButton, KitPage, KitSeg, KitStatus } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { FleetEmpty, FleetFace, FleetMenu, FleetSearch, matchesSearch, splitSearch } from "./fleet-parts.js";

export interface WorldWarPageProps {
  readonly snapshot: WorldSnapshot;
  readonly questData?: WorldQuestBoardData | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly sharedTheaterArcId?: string | null | undefined;
  readonly onClose: () => void;
  readonly onRallyAll: () => void;
  readonly onVisitVillage: (village: WorldVillageSpec) => void;
  readonly onVisitDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onToggleSharedArc?: ((theaterId: string) => void) | undefined;
  readonly onOpenCoOwnerRoundtable?: ((sharedTheater: WorldUniqueTheaterEntry) => void) | undefined;
  readonly onChatVillage?: ((village: WorldVillageSpec) => void) | undefined;
  /** 함께 쓰는 구역의 기억을 나란히 본다. 기억 서고 화면으로 넘어간다. */
  readonly onCompareMemory?: ((theaterId: string) => void) | undefined;
}

/** 답을 기다리는 사람이 맨 위에 온다. */
const WAR_GROUPS = ["ask", "error", "work", "rest"] as const;
type WarGroup = (typeof WAR_GROUPS)[number];

interface WarRow {
  readonly village: WorldVillageSpec;
  readonly actor: WorldActorSpec | null;
  readonly activityRank: WorldVillageActivityRank;
  readonly totalEntries: number;
  readonly group: WarGroup;
  readonly line: string;
  readonly approvals: number;
}

const ROW_ATTR: Readonly<Record<WorldWarRoomViewMode, string>> = {
  villages: "data-commodore-id",
  districts: "data-warroom-theater-id",
};

/** 창이 열리며 커지는 동안에도 어긋나지 않게 화면 좌표가 아니라 놓인 자리로 잰다. */
const rowTop = (listEl: HTMLElement, rowEl: HTMLElement): number => rowEl.offsetTop - listEl.offsetTop;

const readRowOffset = (listEl: HTMLElement, rowEl: HTMLElement): number => rowTop(listEl, rowEl) - listEl.scrollTop;

function findRow(listEl: HTMLElement, attr: string, id: string): HTMLElement | null {
  return [...listEl.querySelectorAll<HTMLElement>(`[${attr}]`)].find((row) => row.getAttribute(attr) === id) ?? null;
}

function findTopVisibleRow(listEl: HTMLElement, attr: string): { readonly id: string; readonly offset: number } | null {
  for (const row of listEl.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    const id = row.getAttribute(attr);
    const offset = readRowOffset(listEl, row);
    if (id && offset + Math.max(0, row.offsetHeight - 1) >= 0) return { id, offset };
  }
  return null;
}

function restoredScrollTop(listEl: HTMLElement, rowEl: HTMLElement | null, savedOffset: number | null, fallback: number): number {
  const maxScroll = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
  const wanted = rowEl
    ? rowTop(listEl, rowEl) - Math.max(0, Math.min(listEl.clientHeight - rowEl.offsetHeight, savedOffset ?? 0))
    : fallback;
  return Math.max(0, Math.min(maxScroll, wanted));
}

/**
 * 함대 창의 상황실: 사령관과 구역을 한눈에 보고 부르거나 찾아간다.
 * 원시 파일 경로(`path`)는 어디에도 보이지 않는다.
 */
export const WorldWarPage = memo(function WorldWarPage({
  snapshot,
  questData,
  locale,
  sharedTheaterArcId = null,
  onClose,
  onRallyAll,
  onVisitVillage,
  onVisitDistrict,
  onToggleSharedArc,
  onOpenCoOwnerRoundtable,
  onChatVillage,
  onCompareMemory,
}: WorldWarPageProps) {
  const t = getWorldT(locale);
  const pinned = usePinnedDestinations();
  const initialViewState = useMemo(() => getWarRoomViewState(), []);
  const [viewMode, setViewMode] = useState<WorldWarRoomViewMode>(initialViewState.viewMode);
  const [districtScope, setDistrictScope] = useState<WorldWarRoomDistrictScope>(initialViewState.districtScope);
  const [atlasQuery, setAtlasQuery] = useState(initialViewState.atlasQuery);
  const [commodoreQuery, setCommodoreQuery] = useState(initialViewState.commodoreQuery);
  const [sortMode, setSortMode] = useState<WorldWarRoomSortMode>(initialViewState.sortMode);

  const listRef = useRef<HTMLDivElement | null>(null);
  const restoredForRef = useRef<WorldWarRoomViewMode | null>(null);
  const expectedScrollTopRef = useRef<number | null>(null);

  useEffect(() => {
    updateWarRoomViewState({ viewMode, districtScope, atlasQuery, commodoreQuery, sortMode });
  }, [viewMode, districtScope, atlasQuery, commodoreQuery, sortMode]);

  const rememberScroll = useCallback((mode: WorldWarRoomViewMode, scrollTop: number, id: string | null, offset: number | null) => {
    updateWarRoomViewState(mode === "villages"
      ? { villageScrollTop: scrollTop, focusedCommodoreId: id, focusedCommodoreOffset: offset }
      : { districtScrollTop: scrollTop, focusedTheaterId: id, focusedTheaterOffset: offset });
  }, []);

  const scrollToTop = useCallback((mode: WorldWarRoomViewMode) => {
    rememberScroll(mode, 0, null, null);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [rememberScroll]);

  const changeCommodoreQuery = useCallback((next: string) => { setCommodoreQuery(next); scrollToTop("villages"); }, [scrollToTop]);
  const changeAtlasQuery = useCallback((next: string) => { setAtlasQuery(next); scrollToTop("districts"); }, [scrollToTop]);
  const changeSort = (next: WorldWarRoomSortMode) => { setSortMode(next); scrollToTop("villages"); };
  const changeScope = (next: WorldWarRoomDistrictScope) => { setDistrictScope(next); scrollToTop("districts"); };

  /** 다녀와서 다시 열면 보던 줄이 같은 높이에 있게 한다. */
  const rememberRow = (id: string) => {
    const listEl = listRef.current;
    const rowEl = listEl ? findRow(listEl, ROW_ATTR[viewMode], id) : null;
    rememberScroll(viewMode, listEl?.scrollTop ?? 0, id, listEl && rowEl ? readRowOffset(listEl, rowEl) : null);
  };

  const handleScroll = () => {
    const listEl = listRef.current;
    if (!listEl) return;
    if (expectedScrollTopRef.current !== null) {
      const settled = Math.abs(listEl.scrollTop - expectedScrollTopRef.current) <= 1;
      expectedScrollTopRef.current = null;
      if (settled) return;
    }
    const top = findTopVisibleRow(listEl, ROW_ATTR[viewMode]);
    rememberScroll(viewMode, listEl.scrollTop, top?.id ?? null, top?.offset ?? null);
  };

  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);
  const approvalCounts = useMemo(() => countPendingApprovalsByCommodore(questData?.pendingApprovals), [questData?.pendingApprovals]);
  const theaters = useMemo(() => aggregateWorldTheaters(snapshot.villages), [snapshot.villages]);

  const rows = useMemo<readonly WarRow[]>(() => {
    const tr = getWorldT(locale);
    return snapshot.villages.map((village): WarRow => {
      const actor = actorByCommodoreId.get(village.commodoreId) ?? null;
      const activityRank = computeVillageActivityRank(village, questData);
      const approvals = approvalCounts.get(village.commodoreId) ?? 0;
      const status = actor ? resolveCommodoreStatusFromActor(actor) : null;
      const workSource = resolveVillageWorkSource(village, snapshot.actors);
      const isError = status?.kind === "error" || village.hasError || village.isRetrying === true;
      const isAsk = status?.kind === "decision" || village.needsAttention || village.openAsksCount > 0 || activityRank.reviewCount > 0;
      const group: WarGroup = approvals > 0 ? "ask"
        : isError ? "error"
          : isAsk ? "ask"
            : status?.kind === "running" || workSource !== "none" ? "work" : "rest";

      let line = "";
      if (group === "ask") {
        const waits = [
          ...(approvals > 0 ? [tr("theWorld.fleet2.war.approvals", { count: approvals })] : []),
          ...(activityRank.openAsksCount > 0 ? [tr("theWorld.fleet2.war.asks", { count: activityRank.openAsksCount })] : []),
          ...(activityRank.reviewCount > 0 ? [tr("theWorld.fleet2.war.reviews", { count: activityRank.reviewCount })] : []),
        ];
        const ask = approvals === 0 && activityRank.openAsksCount === 1
          ? questData?.asks.find((item) => item.commodoreId === village.commodoreId)
          : undefined;
        line = ask?.firstQuestion || ask?.reason || waits.join(", ") || tr("theWorld.fleet2.war.needsYou");
      } else if (group === "error") {
        line = formatCommodoreStatusLabel(
          status?.kind === "error" ? status : { kind: "error", step: null, isRetrying: village.isRetrying === true },
          locale,
        );
      } else if (group === "work") {
        line = questData?.activeMissions.find((mission) => mission.commodoreId === village.commodoreId)?.title
          ?? (status?.kind === "running" ? formatCommodoreStatusLabel(status, locale) : tr("theWorld.fleet2.war.teamWorking"));
      } else if (status?.kind === "queued") {
        line = formatCommodoreStatusLabel(status, locale);
      }
      return {
        village,
        actor,
        activityRank,
        totalEntries: village.districts.reduce((sum, district) => sum + district.totalEntries, 0),
        group,
        line: line || village.districts.map((district) => district.label).join(", "),
        approvals,
      };
    }).sort(sortMode === "activity" ? compareVillagesByActivity : compareVillagesByTerritory);
  }, [actorByCommodoreId, approvalCounts, locale, questData, snapshot.actors, snapshot.villages, sortMode]);

  const commodoreTokens = useMemo(() => splitSearch(commodoreQuery), [commodoreQuery]);
  const visibleRows = useMemo(
    () => rows.filter((row) => matchesSearch([row.village.label, ...row.village.districts.map((district) => district.label)], commodoreTokens)),
    [commodoreTokens, rows],
  );

  const atlasTokens = useMemo(() => splitSearch(atlasQuery), [atlasQuery]);
  const visibleTheaters = useMemo(() => {
    const scoped = districtScope === "shared"
      ? theaters.sharedTheaters
      : districtScope === "dirty"
        ? theaters.uniqueTheaters.filter((entry) => entry.git?.state === "git" && entry.git.dirtyCount > 0)
        : theaters.uniqueTheaters;
    return scoped.filter((entry) => matchesSearch(
      [entry.label, entry.git?.state === "git" ? entry.git.branch : null, ...entry.owners.map((owner) => owner.commodoreName)],
      atlasTokens,
    ));
  }, [atlasTokens, districtScope, theaters.sharedTheaters, theaters.uniqueTheaters]);

  useEffect(() => {
    if (viewMode === "districts" && theaters.uniqueDistrictCount === 0) setViewMode("villages");
  }, [theaters.uniqueDistrictCount, viewMode]);
  useEffect(() => {
    if (districtScope === "shared" && theaters.sharedTheaterCount === 0) setDistrictScope("all");
  }, [districtScope, theaters.sharedTheaterCount]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || restoredForRef.current === viewMode) return;
    restoredForRef.current = viewMode;
    const saved = getWarRoomViewState();
    const villages = viewMode === "villages";
    const id = villages ? saved.focusedCommodoreId : saved.focusedTheaterId;
    const rowEl = id ? findRow(listEl, ROW_ATTR[viewMode], id) : null;
    const scrollTop = restoredScrollTop(
      listEl,
      rowEl,
      villages ? saved.focusedCommodoreOffset : saved.focusedTheaterOffset,
      villages ? saved.villageScrollTop : saved.districtScrollTop,
    );
    // 보던 줄이 그사이 목록에서 빠졌으면 자리만 지키고 줄은 잊는다.
    if (id && !rowEl) rememberScroll(viewMode, scrollTop, null, null);
    expectedScrollTopRef.current = listEl.scrollTop === scrollTop ? null : scrollTop;
    listEl.scrollTop = scrollTop;
  }, [rememberScroll, viewMode, visibleRows.length, visibleTheaters.length]);

  const isPinned = (village: WorldVillageSpec) =>
    pinned.includes(`v:${village.commodoreId}`) || village.districts.some((district) => pinned.includes(`d:${district.id}`));

  const visit = (village: WorldVillageSpec) => {
    playDistrictSelect();
    rememberRow(village.commodoreId);
    onVisitVillage(village);
    onClose();
  };
  const chat = (village: WorldVillageSpec) => {
    if (!onChatVillage) return visit(village);
    playDistrictSelect();
    rememberRow(village.commodoreId);
    onClose();
    onChatVillage(village);
  };
  const visitDistrict = (theaterId: string, district: WorldDistrictSpec, village: WorldVillageSpec) => {
    playDistrictSelect();
    rememberRow(theaterId);
    if (onVisitDistrict) onVisitDistrict(district, village);
    else onVisitVillage(village);
    onClose();
  };

  const villages = viewMode === "villages";
  const menuGroups = villages
    ? [{
        id: "sort",
        label: t("theWorld.fleet2.war.sort"),
        items: (["activity", "tier"] as const).map((mode) => ({
          id: mode,
          label: t(`theWorld.fleet2.war.sort.${mode}`),
          checked: sortMode === mode,
          testId: `world-war-room-sort-${mode}`,
          onSelect: () => changeSort(mode),
        })),
      }]
    : [{
        id: "scope",
        label: t("theWorld.fleet2.war.scope"),
        items: ([
          ["all", theaters.uniqueDistrictCount],
          ...(theaters.sharedTheaterCount > 0 ? [["shared", theaters.sharedTheaterCount] as const] : []),
          ["dirty", theaters.dirtyTheaterCount],
        ] as const).map(([scope, count]) => ({
          id: scope,
          label: t(`theWorld.fleet2.war.scope.${scope}`),
          count,
          checked: districtScope === scope,
          testId: `world-war-room-scope-${scope}`,
          onSelect: () => changeScope(scope),
        })),
      }];

  return (
    <KitPage
      tools={(
        <>
          {theaters.uniqueDistrictCount > 0 ? (
            <KitSeg
              label={t("theWorld.fleet2.war.view")}
              value={viewMode}
              options={[
                { value: "villages", label: t("theWorld.fleet2.war.commodores") },
                { value: "districts", label: t("theWorld.fleet2.war.districts") },
              ]}
              testId={(value) => `world-war-room-view-${value}`}
              onChange={(next) => { playDistrictHover(); setViewMode(next); }}
            />
          ) : null}
          {villages ? (
            <FleetSearch
              key="villages"
              value={commodoreQuery}
              onChange={changeCommodoreQuery}
              label={t("theWorld.fleet2.war.findCommodore")}
              clearLabel={t("theWorld.fleet2.clearSearch")}
              count={visibleRows.length}
              testId="world-war-room-commodore-search"
            />
          ) : (
            <FleetSearch
              key="districts"
              value={atlasQuery}
              onChange={changeAtlasQuery}
              label={t("theWorld.fleet2.war.findDistrict")}
              clearLabel={t("theWorld.fleet2.clearSearch")}
              count={visibleTheaters.length}
              testId="world-war-room-atlas-search"
            />
          )}
          <FleetMenu
            icon="filter"
            label={t(villages ? "theWorld.fleet2.war.sort" : "theWorld.fleet2.war.scope")}
            groups={menuGroups}
            on={villages ? sortMode !== "activity" : districtScope !== "all"}
            testId="world-war-room-view-menu"
          />
          <KitButton className="twk-fleet-rally" icon="rally" title={t("theWorld.fleet2.war.rally")} aria-label={t("theWorld.warRoom.rallyAria")} disabled={snapshot.villages.length === 0} onClick={onRallyAll}>
            <span>{t("theWorld.fleet2.war.rally")}</span>
          </KitButton>
        </>
      )}
    >
      <div ref={listRef} className="twk-body twk-scroll" data-testid="world-war-room-list" onScroll={handleScroll}>
        {villages ? (
          rows.length === 0 ? <FleetEmpty>{t("theWorld.fleet2.war.empty")}</FleetEmpty>
            : visibleRows.length === 0 ? <FleetEmpty>{t("theWorld.fleet2.war.noCommodore", { query: commodoreQuery.trim() })}</FleetEmpty>
              : WAR_GROUPS.map((group) => {
                const members = visibleRows.filter((row) => row.group === group);
                if (members.length === 0) return null;
                return (
                  <section key={group} aria-label={t(`theWorld.fleet2.war.group.${group}`)}>
                    <div className="twk-cap" aria-hidden="true">{t(`theWorld.fleet2.war.group.${group}`)} {members.length}</div>
                    {members.map(({ village, actor, activityRank, totalEntries, line, approvals }) => (
                      <div
                        key={village.id}
                        className="twk-row"
                        data-commodore-id={village.commodoreId}
                        data-pending-approval={approvals > 0 ? String(approvals) : undefined}
                        onMouseEnter={playDistrictHover}
                      >
                        <button type="button" className="twk-row-hit" aria-label={onChatVillage ? t("theWorld.warRoom.chatAria", { name: village.label }) : t("theWorld.warRoom.visitAria", { name: village.label })} onClick={() => chat(village)}>
                          <FleetFace actor={actor} tone={village.tone} size={32} />
                          <span className="twk-main">
                            <span className="twk-fleet-name">
                              <b className="twk-one">{village.label}</b>
                              {isPinned(village) ? (
                                <span role="img" aria-label={t("theWorld.warRoom.pinnedBadgeAria")} title={t("theWorld.warRoom.pinnedBadgeAria")}><WorldIcon name="pin" size={12} /></span>
                              ) : null}
                            </span>
                            <span className="twk-sub twk-fleet-line">{line}</span>
                          </span>
                        </button>
                        <span className="twk-acts">
                          <KitButton size="sm" aria-label={t("theWorld.warRoom.visitAria", { name: village.label })} onClick={() => visit(village)}>{t("theWorld.fleet2.go")}</KitButton>
                          {onChatVillage ? (
                            <KitButton size="sm" data-testid="world-war-room-chat" aria-label={t("theWorld.warRoom.chatAria", { name: village.label })} onClick={() => chat(village)}>{t("theWorld.fleet2.talk")}</KitButton>
                          ) : null}
                        </span>
                        {sortMode === "activity" ? (
                          <>
                            <span className="twk-dim twk-fleet-num">{t("theWorld.fleet2.war.districtCount", { count: village.districts.length })}</span>
                            <b
                              className="twk-dim twk-fleet-level"
                              title={t("theWorld.fleet2.war.levelTitle", {
                                score: activityRank.score,
                                done: activityRank.completedCount,
                                open: activityRank.activeCount + activityRank.reviewCount,
                              })}
                            >
                              {t("theWorld.fleet2.war.level", { level: activityRank.level })}
                            </b>
                          </>
                        ) : (
                          <>
                            <span className="twk-dim twk-fleet-num">{t("theWorld.fleet2.war.files", { count: totalEntries.toLocaleString() })}</span>
                            <b className="twk-dim twk-fleet-level">{t("theWorld.fleet2.war.size", { tier: village.overallTier })}</b>
                          </>
                        )}
                      </div>
                    ))}
                  </section>
                );
              })
        ) : visibleTheaters.length === 0 ? (
          <FleetEmpty>
            {atlasTokens.length > 0
              ? t("theWorld.fleet2.war.noDistrict", { query: atlasQuery.trim() })
              : t(districtScope === "dirty" ? "theWorld.fleet2.war.noDirty" : "theWorld.fastTravel.districtAtlasEmpty")}
          </FleetEmpty>
        ) : visibleTheaters.map((entry) => {
          const primary = entry.owners[0];
          if (!primary) return null;
          const arcActive = sharedTheaterArcId === entry.theaterId;
          const git = entry.git?.state === "git" ? entry.git : null;
          const line = [
            git ? (git.detached ? ["HEAD", git.branch].filter(Boolean).join(" ") : git.branch ?? "HEAD") : null,
            git && git.dirtyCount > 0 ? t("theWorld.fleet2.war.dirty", { count: git.dirtyCount }) : null,
            git && git.worktreeCount > 0 ? t("theWorld.fleet2.war.worktrees", { count: git.worktreeCount }) : null,
            entry.linkedObjectives.length > 0 ? t("theWorld.fleet2.war.goals", { count: entry.linkedObjectives.length }) : null,
            entry.totalEntries > 0 ? t("theWorld.fleet2.war.files", { count: entry.totalEntries.toLocaleString() }) : null,
          ].filter(Boolean).join(", ");
          return (
            <div
              key={entry.theaterId}
              className={`twk-row${arcActive ? " is-on" : ""}`}
              data-warroom-theater-id={entry.theaterId}
              data-warroom-theater-dirty={git?.dirtyCount}
              onMouseEnter={playDistrictHover}
            >
              <button type="button" className="twk-row-hit" title={line || undefined} onClick={() => visitDistrict(entry.theaterId, primary.district, primary.village)}>
                <span className="twk-fleet-face" style={{ width: 24 }}><WorldIcon name="questMap" size={18} /></span>
                <span className="twk-main">
                  <b className="twk-one twk-main">{entry.label}</b>
                  {line ? <span className="twk-sub twk-fleet-line">{line}</span> : null}
                </span>
              </button>
              {entry.isShared ? (
                <span className="twk-acts">
                  {onToggleSharedArc ? (
                    <KitButton size="sm" aria-pressed={arcActive} aria-label={t("theWorld.district.sharedArcToggleAria", { name: entry.label })} onClick={() => { playDistrictSelect(); rememberRow(entry.theaterId); onToggleSharedArc(entry.theaterId); }}>
                      {t(arcActive ? "theWorld.fleet2.war.arcOff" : "theWorld.fleet2.war.arcOn")}
                    </KitButton>
                  ) : null}
                  {onCompareMemory ? (
                    <KitButton size="sm" data-testid="world-war-room-atlas-memory-btn" data-theater-id={entry.theaterId} aria-label={t("theWorld.warRoom.districtAtlasMemoryCompareAria", { name: entry.label })} onClick={() => { playDistrictSelect(); rememberRow(entry.theaterId); onCompareMemory(entry.theaterId); }}>
                      {t("theWorld.fleet2.war.memory")}
                    </KitButton>
                  ) : null}
                  {onOpenCoOwnerRoundtable && entry.owners.length >= 2 ? (
                    <KitButton size="sm" data-testid="world-war-room-atlas-roundtable-btn" data-theater-id={entry.theaterId} aria-label={t("theWorld.warRoom.districtAtlasRoundtableAria", { name: entry.label })} onClick={() => { playDistrictSelect(); rememberRow(entry.theaterId); onOpenCoOwnerRoundtable(entry); }}>
                      {t("theWorld.fleet2.war.meet")}
                    </KitButton>
                  ) : null}
                </span>
              ) : null}
              {entry.needsAttention ? <KitStatus kind="ask">{t("theWorld.fleet2.war.status.ask")}</KitStatus>
                : entry.activeWorkStep ? <KitStatus kind="work">{t("theWorld.fleet2.war.status.work")}</KitStatus> : null}
              <span className="twk-fleet-faces">
                {entry.owners.map((owner) => (
                  <button
                    key={owner.commodoreId}
                    type="button"
                    title={owner.commodoreName}
                    aria-label={t("theWorld.fastTravel.districtAtlasVisitOwnerAria", { commodore: owner.commodoreName, district: entry.label })}
                    onClick={() => visitDistrict(entry.theaterId, owner.district, owner.village)}
                  >
                    <FleetFace actor={actorByCommodoreId.get(owner.commodoreId)} tone={owner.villageTone} size={24} />
                  </button>
                ))}
              </span>
              <span className="twk-dim twk-one twk-fleet-owner">
                {entry.isShared ? t("theWorld.fleet2.war.together", { count: entry.owners.length }) : primary.commodoreName}
              </span>
            </div>
          );
        })}
      </div>
    </KitPage>
  );
});
