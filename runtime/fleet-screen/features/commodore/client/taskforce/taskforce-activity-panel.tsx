import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { getT as getConsoleT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../../execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import {
  ensureFinishedObjectives,
  finishedObjectives,
  finishedObjectivesRevision,
  loadBoard,
  objectivesApi,
  subscribeFinishedObjectivesStore,
  useAllObjectives,
} from "../../../objectives/client/objectives-state.js";
import { CommandBoardCardSheet } from "../../../workspace/client/command-board/command-board-card-sheet.js";
import { classifyObjectiveColumn, type CommandBoardColumnId } from "../../../workspace/client/command-board/command-board-data.js";
import { openCommanderConversation } from "../../../workspace/client/commander-tab/commander-navigation.js";
import { commanderObjectiveId, useClusterIndex } from "../../../workspace/client/objective-clusters.js";
import {
  ClusterRowProgressRing,
  CompactObjectiveStatusChip,
  SideBarClusterRow,
  type SideBarEntry,
  type SideBarRowItem,
} from "../../../workspace/client/sidebar/side-bar-cluster-row.js";
import { COMPACT_STATUS_CHIP_KEY, objectiveChipTone, type CompactObjectiveTone } from "../../../objectives/client/objective-status-chip.js";
import { SidebarToolUseTitle } from "../../../workspace/client/sidebar/tool-use-title.js";
import { CommodoreAvatar } from "../commodore-avatar.js";
import { openCommodoreConversation } from "../commodore-conversation-nav.js";
import { useCommodoreMongleState } from "../commodore-header.js";
import { commodoreSectionLabel, useCommodoreList } from "../commodore-list.js";
import {
  CloseGlyph,
  FilterGlyph,
  ObjectivePanelShell,
  SearchGlyph,
} from "../commodore-objective-panel.js";
import { useObjectivePanelDrawerMode } from "../commodore-objective-panel-store.js";
import { loadCommodore } from "../commodore-state.js";
import { movePanelTitle, PanelFadeSwitch, panelSheetTitle, usePanelListBody } from "../panel-fade.js";
import { ObjectiveStatusSection } from "../objective-status-section.js";
import { computeTaskforceMemberStatuses, type TaskforceMemberStatusKind } from "./display-model.js";
import { taskforceT } from "./i18n.js";
import { useTaskforce, useTaskforces } from "./state.js";
import { taskforceAccent } from "./taskforce-accent.js";
import {
  closeTaskforceActivityPanelDrawer,
  isTaskforceActivityPanelVisible,
  setTaskforceActivityExpandedObjective,
  setTaskforceActivityFilter,
  setTaskforceActivityPanelOpen,
  setTaskforceActivitySearchQuery,
  toggleTaskforceActivityCompleted,
  toggleTaskforceActivityFilterOpen,
  useTaskforceActivityPanelState,
  type TaskforceActivityFilter,
} from "./taskforce-activity-panel-store.js";

export const TaskforceActivityGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 8.5h2.7l1.6-4.2 2.4 7.4 1.7-3.2H14" />
  </svg>
);

const RowChevronGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 4.2 4 3.8-4 3.8" />
  </svg>
);

export interface TaskforceActivityObjectiveItem {
  readonly objective: Objective;
  readonly column: CommandBoardColumnId;
  readonly liveItem: SideBarRowItem | null;
  readonly missionsDone: number;
  readonly missionsTotal: number;
  readonly updatedAt: number;
  readonly doneAt: number;
}

export interface TaskforceActivityCommodoreBranch {
  readonly commodoreId: string;
  readonly name: string;
  readonly openObjectives: readonly TaskforceActivityObjectiveItem[];
  readonly completedObjectives: readonly TaskforceActivityObjectiveItem[];
}

export interface TaskforceActivitySummary {
  readonly branches: readonly TaskforceActivityCommodoreBranch[];
  readonly totalCount: number;
  readonly openCount: number;
  readonly activeCount: number;
  readonly attentionCount: number;
  readonly completedCount: number;
  readonly objectiveOwnerById: ReadonlyMap<string, string>;
}

const COLUMN_PRIORITY: Readonly<Record<CommandBoardColumnId, number>> = {
  review: 0,
  active: 1,
  fresh: 2,
  done: 3,
};

function isTaskforceOwnedObjective(objective: Objective, taskforceId: string): boolean {
  return !objective.removed
    && objective.requestSource?.kind === "taskforce"
    && objective.requestSource.taskforceId === taskforceId;
}

function compareOpenObjectives(left: TaskforceActivityObjectiveItem, right: TaskforceActivityObjectiveItem): number {
  const rank = COLUMN_PRIORITY[left.column] - COLUMN_PRIORITY[right.column];
  if (rank !== 0) return rank;
  const leftRatio = left.missionsTotal > 0 ? left.missionsDone / left.missionsTotal : -1;
  const rightRatio = right.missionsTotal > 0 ? right.missionsDone / right.missionsTotal : -1;
  if (leftRatio !== rightRatio) return rightRatio - leftRatio;
  return right.updatedAt - left.updatedAt;
}

function compareCompletedObjectives(left: TaskforceActivityObjectiveItem, right: TaskforceActivityObjectiveItem): number {
  return (right.doneAt || right.updatedAt) - (left.doneAt || left.updatedAt);
}

function fallbackToneForColumn(column: CommandBoardColumnId): CompactObjectiveTone {
  switch (column) {
    case "done": return "done";
    case "review": return "review";
    case "active": return "running";
    case "fresh": return "idle";
  }
}

function findActivityListRowFocusTarget(listEl: HTMLElement | null, objectiveId: string): HTMLElement | null {
  if (!listEl) return null;
  for (const item of listEl.querySelectorAll<HTMLElement>("[data-taskforce-activity-item]")) {
    if (item.dataset.taskforceActivityItem === objectiveId) {
      return item.querySelector<HTMLElement>(".side-bar-cluster-row-main") ?? item;
    }
  }
  return null;
}

function activityListRowTitle(listEl: HTMLElement | null, objectiveId: string): HTMLElement | null {
  return findActivityListRowFocusTarget(listEl, objectiveId)?.querySelector<HTMLElement>(".side-bar-cluster-row-head") ?? null;
}

/**
 * 태스크포스 방의 참여 사령관 전원의 보드(진행·완료)를 누락 없이 적재·구독하고,
 * 이 방에서 생성된 목표(`requestSource.kind === "taskforce" && requestSource.taskforceId === taskforceId`)만
 * 사령관별 트리 스냅샷과 카운트로 집계한다.
 */
export function useTaskforceActivitySummary(
  taskforceId: string | null,
  explicitMembers?: readonly string[] | undefined,
  language: "ko" | "en" = "ko",
): TaskforceActivitySummary {
  const activeServer = useOptionalActiveServerStore();
  const snapshot = useTaskforce(taskforceId ?? "");
  const summaries = useTaskforces();
  const commodoreList = useCommodoreList();
  const allLiveObjectives = useAllObjectives();
  const consoleState = useConsoleState();
  const clusterIndex = useClusterIndex();
  const idleArrivalIds = useSyncExternalStore(subscribeIdleArrival, getIdleArrivalIds, getIdleArrivalIds);
  const readFinishedRev = useCallback(
    () => finishedObjectivesRevision(activeServer ?? undefined),
    [activeServer],
  );
  const finishedRev = useSyncExternalStore(subscribeFinishedObjectivesStore, readFinishedRev, () => 0);

  const memberIds = useMemo(() => {
    if (!taskforceId) return [] as readonly string[];
    const source = explicitMembers
      ?? snapshot.state?.members
      ?? summaries.find((row) => row.id === taskforceId)?.members
      ?? [];
    return [...new Set(source)];
  }, [explicitMembers, snapshot.state?.members, summaries, taskforceId]);

  const memberKey = memberIds.join(",");

  useEffect(() => {
    if (!taskforceId || !memberKey) return;
    const ids = memberKey.split(",");
    const api = objectivesApi();
    for (const commodoreId of ids) {
      void loadCommodore(commodoreId);
      if (api) void loadBoard(api, commodoreId);
      ensureFinishedObjectives(commodoreId, activeServer ?? undefined);
    }
  }, [activeServer, memberKey, taskforceId]);

  const liveObjectiveRowsById = useMemo(() => {
    const entryById = new Map<string, SideBarEntry>();
    for (const objectiveRecord of consoleState.objectiveRecords) {
      const activity = resolveObjectiveActivity(objectiveRecord, consoleState.objectiveRecordRuntime);
      entryById.set(objectiveRecord.id, {
        objectiveRecord,
        active: false,
        notificationCount: consoleState.objectiveRecordNotifications[objectiveRecord.id] ? 1 : 0,
        status: activity,
        mark: resolveObjectiveMarkVisual({ activity, objectiveId: objectiveRecord.id, idleArrivalIds }),
      });
    }
    const map = new Map<string, SideBarRowItem>();
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row || row.commodore) continue;
      const objectiveId = commanderObjectiveId(layout.cluster);
      if (!objectiveId || map.has(objectiveId)) continue;
      const fold = row.fold.flatMap((id) => {
        const entry = entryById.get(id);
        return entry ? [entry] : [];
      });
      const anchor = (layout.cluster.root !== undefined ? entryById.get(layout.cluster.root) : undefined) ?? fold[0] ?? null;
      map.set(objectiveId, { layout, row, anchor, fold });
    }
    return map;
  }, [
    clusterIndex,
    consoleState.objectiveRecords,
    consoleState.objectiveRecordNotifications,
    consoleState.objectiveRecordRuntime,
    idleArrivalIds,
  ]);

  const recordById = useMemo(
    () => new Map(consoleState.objectiveRecords.map((record) => [record.id, record] as const)),
    [consoleState.objectiveRecords],
  );

  return useMemo<TaskforceActivitySummary>(() => {
    void finishedRev;
    if (!taskforceId || memberIds.length === 0) {
      return {
        branches: [],
        totalCount: 0,
        openCount: 0,
        activeCount: 0,
        attentionCount: 0,
        completedCount: 0,
        objectiveOwnerById: new Map(),
      };
    }

    const fallbackName = language === "ko" ? "사령관" : "Commodore";
    const commodoreById = new Map(commodoreList.map((row) => [row.commodoreId, row] as const));
    const liveByCommodore = new Map<string, Objective[]>();
    for (const objective of allLiveObjectives) {
      if (!isTaskforceOwnedObjective(objective, taskforceId)) continue;
      const list = liveByCommodore.get(objective.commodoreId);
      if (list) list.push(objective);
      else liveByCommodore.set(objective.commodoreId, [objective]);
    }

    const branches: TaskforceActivityCommodoreBranch[] = [];
    const objectiveOwnerById = new Map<string, string>();
    let openCount = 0;
    let activeCount = 0;
    let attentionCount = 0;
    let completedCount = 0;

    for (const commodoreId of memberIds) {
      const row = commodoreById.get(commodoreId);
      const name = row ? commodoreSectionLabel(row, fallbackName) : fallbackName;
      const seen = new Set<string>();
      const openObjectives: TaskforceActivityObjectiveItem[] = [];
      const completedObjectives: TaskforceActivityObjectiveItem[] = [];

      const candidates: Objective[] = [
        ...(liveByCommodore.get(commodoreId) ?? []),
        ...finishedObjectives(commodoreId, activeServer ?? undefined).filter(
          (objective) => isTaskforceOwnedObjective(objective, taskforceId),
        ),
      ];

      for (const objective of candidates) {
        if (seen.has(objective.id)) continue;
        seen.add(objective.id);
        objectiveOwnerById.set(objective.id, commodoreId);

        const liveItem = liveObjectiveRowsById.get(objective.id) ?? null;
        const record = recordById.get(objective.id);
        const liveActivity = record
          ? resolveObjectiveActivity(record, consoleState.objectiveRecordRuntime)
          : undefined;
        const column = classifyObjectiveColumn(objective, liveItem?.layout.cluster ?? null, liveActivity);
        const { done: missionsDone, total: missionsTotal } = objectiveProgress(objective);
        const updatedAt = objective.boardUpdatedAt ?? objective.createdAt;
        const doneAt = objective.done?.at ?? 0;

        const item: TaskforceActivityObjectiveItem = {
          objective,
          column,
          liveItem,
          missionsDone,
          missionsTotal,
          updatedAt,
          doneAt,
        };

        if (column === "done") {
          completedObjectives.push(item);
          completedCount += 1;
        } else {
          openObjectives.push(item);
          openCount += 1;
          if (column === "review") attentionCount += 1;
          else if (column === "active") activeCount += 1;
        }
      }

      openObjectives.sort(compareOpenObjectives);
      completedObjectives.sort(compareCompletedObjectives);

      branches.push({
        commodoreId,
        name,
        openObjectives,
        completedObjectives,
      });
    }

    return {
      branches,
      totalCount: openCount + completedCount,
      openCount,
      activeCount,
      attentionCount,
      completedCount,
      objectiveOwnerById,
    };
  }, [
    activeServer,
    allLiveObjectives,
    commodoreList,
    consoleState.objectiveRecordRuntime,
    finishedRev,
    language,
    liveObjectiveRowsById,
    memberIds,
    recordById,
    taskforceId,
  ]);
}

function TaskforceActivityCommodoreRow({
  commodoreId,
  name,
  quiet,
  status,
  language,
  onOpen,
}: {
  readonly commodoreId: string;
  readonly name: string;
  readonly quiet: boolean;
  readonly status?: TaskforceMemberStatusKind | undefined;
  readonly language: "ko" | "en";
  readonly onOpen: (commodoreId: string) => void;
}) {
  const t = taskforceT(language);
  const state = useCommodoreMongleState(commodoreId);
  const statusLabel = status ? t(`taskforce.status.${status}`) : null;
  return (
    <button
      type="button"
      className={`taskforce-activity-commodore-link${quiet ? " is-quiet" : ""}`}
      data-taskforce-activity-commodore-link={commodoreId}
      aria-label={t("taskforce.activity.openCommodore", { name: statusLabel ? `${name} ${statusLabel}` : name })}
      onClick={() => onOpen(commodoreId)}
    >
      <CommodoreAvatar
        commodoreId={commodoreId}
        state={state}
        size={22}
        label={name}
        decorative
        className="taskforce-activity-commodore-avatar"
      />
      <span className="taskforce-activity-commodore-name">{name}</span>
      {statusLabel ? <span className="taskforce-activity-commodore-status">{statusLabel}</span> : null}
    </button>
  );
}

function TaskforceCompactObjectiveRow({
  item,
  language,
  onSelect,
}: {
  readonly item: TaskforceActivityObjectiveItem;
  readonly language: "ko" | "en";
  readonly onSelect: (objectiveId: string) => void;
}) {
  const t = taskforceT(language);
  const consoleT = getConsoleT(language);
  const { objective, column, liveItem, missionsDone, missionsTotal } = item;

  const trailingChevron = (
    <span className="commodore-objective-panel-row-trail">
      <span className="commodore-objective-panel-chevron" aria-hidden="true">
        <RowChevronGlyph />
      </span>
    </span>
  );

  if (liveItem) {
    return (
      <div
        className="taskforce-activity-objective-item"
        data-taskforce-activity-item={objective.id}
        data-objective-column={column}
      >
        <ol className="taskforce-activity-row-list side-bar-group-chips">
          <SideBarClusterRow
            item={liveItem}
            selected={false}
            showCommanderAvatar={false}
            compactObjective
            trailing={trailingChevron}
            onFocus={() => onSelect(objective.id)}
          />
        </ol>
      </div>
    );
  }

  const title = objective.title.trim() || t("taskforce.activity.openObjective");
  const tone = objectiveChipTone(objective, fallbackToneForColumn(column));
  const chipLabel = consoleT(COMPACT_STATUS_CHIP_KEY[tone]);
  const progress = missionsTotal > 0 ? { done: missionsDone, total: missionsTotal } : null;
  const ariaLabel = [
    title,
    chipLabel,
    progress ? `${progress.done}/${progress.total}` : "",
  ].filter(Boolean).join(", ");

  return (
    <div
      className="taskforce-activity-objective-item"
      data-taskforce-activity-item={objective.id}
      data-objective-column={column}
    >
      <ol className="taskforce-activity-row-list side-bar-group-chips">
        <li
          className="side-bar-cluster-row side-bar-cluster-row--conversation side-bar-cluster-row--compact-objective"
          data-cluster-row-id={objective.id}
          data-compact-tone={tone}
          onClick={(event) => {
            if ((event.target as Element).closest("button, input, a")) return;
            onSelect(objective.id);
          }}
        >
          <button
            type="button"
            className="side-bar-cluster-row-main"
            aria-label={ariaLabel}
            onClick={() => onSelect(objective.id)}
          >
            <span className="side-bar-cluster-row-head">
              <CompactObjectiveStatusChip tone={tone} label={chipLabel} />
              <span className="side-bar-cluster-row-title-slot">
                <SidebarToolUseTitle
                  text={<><SwarmGlyph mode={objective.executionMode} />{title}</>}
                  toolUsing={false}
                  titleClassName="side-bar-cluster-row-title"
                />
              </span>
            </span>
          </button>
          <span className="side-bar-cluster-row-aside" aria-hidden="true">
            {progress ? (
              <span className="side-bar-cluster-row-progress-static">
                <ClusterRowProgressRing progress={progress} />
              </span>
            ) : null}
            {trailingChevron}
          </span>
        </li>
      </ol>
    </div>
  );
}

function objectiveMatchesFilter(item: TaskforceActivityObjectiveItem, filter: TaskforceActivityFilter): boolean {
  if (filter === "all") return true;
  if (filter === "waiting") return item.column === "review";
  if (filter === "active") return item.column === "active" || item.column === "review";
  return item.column === "done";
}

function objectiveMatchesQuery(item: TaskforceActivityObjectiveItem, query: string): boolean {
  if (!query) return true;
  if (item.objective.title.toLowerCase().includes(query)) return true;
  if (item.objective.note.toLowerCase().includes(query)) return true;
  return false;
}

/**
 * 더 월드 등 우측 인-패널이 없는 임베드 호스트에서 `활동` 칩 플라이아웃으로 그리는 경량 활동 트리.
 */
export function TaskforceActivityFlyout({
  id,
  language,
  onOpenCommodore,
  onOpenObjective,
}: {
  readonly id: string;
  readonly language: "ko" | "en";
  readonly onOpenCommodore: (commodoreId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
}) {
  const t = taskforceT(language);
  const sectionIdBase = useId();
  const summary = useTaskforceActivitySummary(id, undefined, language);
  const [expandedCompleted, setExpandedCompleted] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setExpandedCompleted(new Set());
  }, [id]);

  const toggleCompleted = useCallback((commodoreId: string) => {
    setExpandedCompleted((current) => {
      const next = new Set(current);
      if (next.has(commodoreId)) next.delete(commodoreId);
      else next.add(commodoreId);
      return next;
    });
  }, []);

  if (summary.branches.length === 0) {
    return (
      <div className="taskforce-activity-flyout workspace-avatar-panel" style={taskforceAccent}>
        <p className="commodore-objective-panel-empty">{t("taskforce.activity.emptyMembers")}</p>
      </div>
    );
  }
  return (
    <div className="taskforce-activity-flyout workspace-avatar-panel" style={taskforceAccent}>
      <ul className="taskforce-activity-tree" aria-label={t("taskforce.activity.treeAria")}>
        {summary.branches.map((branch) => {
          const hasBranchContent = branch.openObjectives.length > 0 || branch.completedObjectives.length > 0;
          return (
            <li
              key={branch.commodoreId}
              className={`taskforce-activity-branch${!hasBranchContent ? " is-empty" : ""}`}
              data-taskforce-activity-commodore={branch.commodoreId}
            >
              <TaskforceActivityCommodoreRow
                commodoreId={branch.commodoreId}
                name={branch.name}
                quiet={!hasBranchContent}
                language={language}
                onOpen={onOpenCommodore}
              />
              {hasBranchContent ? (
                <div className="taskforce-activity-branch-body">
                  {branch.openObjectives.length > 0 ? (
                    <ul className="taskforce-activity-objectives">
                      {branch.openObjectives.map((item) => (
                        <li key={item.objective.id} className="taskforce-activity-objective-li">
                          <TaskforceCompactObjectiveRow
                            item={item}
                            language={language}
                            onSelect={(objectiveId) => onOpenObjective(branch.commodoreId, objectiveId)}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {branch.completedObjectives.length > 0 ? (
                    <div
                      className="taskforce-activity-completed"
                      data-taskforce-activity-completed={branch.commodoreId}
                    >
                      <ObjectiveStatusSection
                        section={`completed-${branch.commodoreId}`}
                        idBase={sectionIdBase}
                        label={t("taskforce.activity.completedSection", { n: branch.completedObjectives.length })}
                        open={expandedCompleted.has(branch.commodoreId)}
                        onToggle={() => toggleCompleted(branch.commodoreId)}
                      >
                        <ul className="taskforce-activity-objectives">
                          {branch.completedObjectives.map((item) => (
                            <li key={item.objective.id} className="taskforce-activity-objective-li">
                              <TaskforceCompactObjectiveRow
                                item={item}
                                language={language}
                                onSelect={(objectiveId) => onOpenObjective(branch.commodoreId, objectiveId)}
                              />
                            </li>
                          ))}
                        </ul>
                      </ObjectiveStatusSection>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * 태스크포스 우측 활동 패널 — `ObjectivePanelShell`과 `CommandBoardCardSheet`를 공용으로 사용한다.
 * 발언 여부와 무관하게 참여 사령관 전원을 표시하고, 각 사령관 아래에 이 방에서 생성된 목표만 트리로 보여 준다.
 */
export function TaskforceActivityPanel({
  id,
  language,
}: {
  readonly id: string;
  readonly language: "ko" | "en";
}) {
  const t = taskforceT(language);
  const { isDrawer: isDrawerViewport, dockStageWidth, areaWidth } = useObjectivePanelDrawerMode();
  const panelState = useTaskforceActivityPanelState(id);
  const {
    searchQuery: query,
    filter,
    filterOpen,
    expandedCompletedCommodores,
    searchCompletedOpenOverrides,
    expandedObjectiveId,
  } = panelState;
  const visible = isTaskforceActivityPanelVisible(isDrawerViewport);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const sectionIdBase = useId();
  const summary = useTaskforceActivitySummary(id, undefined, language);

  const { state, entries, judging, reviewing, outcomes } = useTaskforce(id);
  const memberStatuses = useMemo(() => {
    const statuses = computeTaskforceMemberStatuses({
      members: state?.members ?? [],
      entries,
      judging,
      reviewing,
      outcomes,
      chainPaused: state?.chain?.paused === true,
    });
    return new Map(statuses.map(({ commodoreId, kind }) => [commodoreId, kind] as const));
  }, [state?.members, state?.chain?.paused, entries, judging, reviewing, outcomes]);

  const normalizedQuery = query.trim().toLowerCase();
  const searchActive = normalizedQuery.length > 0;

  const { visibleBranches, visibleObjectiveCount } = useMemo(() => {
    const branches: {
      readonly commodoreId: string;
      readonly name: string;
      readonly openObjectives: readonly TaskforceActivityObjectiveItem[];
      readonly completedObjectives: readonly TaskforceActivityObjectiveItem[];
      readonly hasAnyRoomObjectives: boolean;
    }[] = [];
    let objectiveTotal = 0;

    for (const branch of summary.branches) {
      const nameMatches = searchActive && branch.name.toLowerCase().includes(normalizedQuery);
      const matchingOpen = branch.openObjectives.filter(
        (item) => objectiveMatchesFilter(item, filter) && (nameMatches || objectiveMatchesQuery(item, normalizedQuery)),
      );
      const matchingCompleted = branch.completedObjectives.filter(
        (item) => (filter === "all" || filter === "done") && (nameMatches || objectiveMatchesQuery(item, normalizedQuery)),
      );

      // 답변 검토와 목표 진행은 별개다. 답을 마친 사령관의 진행 목표도 계속 보여 준다.
      if (filter === "active" && matchingOpen.length === 0 && memberStatuses.get(branch.commodoreId) !== "reviewing") continue;
      const showBranch = filter === "done"
        ? matchingCompleted.length > 0
        : (!searchActive && (filter === "all" || filter === "active"))
          || nameMatches
          || matchingOpen.length > 0
          || matchingCompleted.length > 0;

      if (showBranch) {
        branches.push({
          commodoreId: branch.commodoreId,
          name: branch.name,
          openObjectives: matchingOpen,
          completedObjectives: matchingCompleted,
          hasAnyRoomObjectives: branch.openObjectives.length > 0 || branch.completedObjectives.length > 0,
        });
        objectiveTotal += matchingOpen.length + matchingCompleted.length;
      }
    }

    if (filter === "done") {
      branches.sort((left, right) => {
        const leftLatest = left.completedObjectives[0]?.doneAt ?? left.completedObjectives[0]?.updatedAt ?? 0;
        const rightLatest = right.completedObjectives[0]?.doneAt ?? right.completedObjectives[0]?.updatedAt ?? 0;
        return rightLatest - leftLatest;
      });
    }

    return {
      visibleBranches: branches,
      visibleObjectiveCount: objectiveTotal,
    };
  }, [filter, memberStatuses, normalizedQuery, searchActive, summary.branches]);

  const lastRowRef = useRef<string | null>(null);
  const detailOpen = expandedObjectiveId !== null;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const showList = usePanelListBody(id, detailOpen, listRef);
  const listScroll = useRef({ id, top: 0 });

  const [detailAutoFocus, setDetailAutoFocus] = useState<{
    readonly id: string;
    readonly expandedId: string | null;
    readonly active: boolean;
  }>(() => ({ id, expandedId: expandedObjectiveId, active: false }));
  if (
    detailAutoFocus.id !== id
    || detailAutoFocus.expandedId !== expandedObjectiveId
    || (!visible && detailAutoFocus.active)
  ) {
    setDetailAutoFocus({
      id,
      expandedId: expandedObjectiveId,
      active: visible && detailAutoFocus.id === id && expandedObjectiveId !== null,
    });
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    if (listScroll.current.id !== id) {
      listScroll.current = { id, top: 0 };
      lastRowRef.current = null;
    }
    if (expandedObjectiveId) {
      if (lastRowRef.current !== expandedObjectiveId) lastRowRef.current = null;
      if (list?.firstElementChild) listScroll.current.top = list.scrollTop;
      if (lastRowRef.current) movePanelTitle(activityListRowTitle(list, expandedObjectiveId), panelSheetTitle(stageRef.current, false));
      return;
    }
    if (list) list.scrollTop = listScroll.current.top;
    if (lastRowRef.current) {
      movePanelTitle(panelSheetTitle(stageRef.current, true), activityListRowTitle(list, lastRowRef.current));
      findActivityListRowFocusTarget(list, lastRowRef.current)?.focus({ preventScroll: true });
      lastRowRef.current = null;
    }
  }, [expandedObjectiveId, id]);

  const handleClosePanel = useCallback(() => {
    if (isDrawerViewport) closeTaskforceActivityPanelDrawer();
    else setTaskforceActivityPanelOpen(false, false);
  }, [isDrawerViewport]);

  const handleCloseDrawer = useCallback(() => {
    closeTaskforceActivityPanelDrawer();
  }, []);

  const handleEscape = useCallback((event: globalThis.KeyboardEvent) => {
    event.preventDefault();
    if (expandedObjectiveId) {
      event.stopPropagation();
      setTaskforceActivityExpandedObjective(id, null);
      return;
    }
    if (isDrawerViewport) {
      event.stopPropagation();
      closeTaskforceActivityPanelDrawer();
    } else {
      setTaskforceActivityPanelOpen(false, false);
    }
  }, [expandedObjectiveId, id, isDrawerViewport]);

  const handleOpenCommodore = useCallback((commodoreId: string) => {
    if (isDrawerViewport) closeTaskforceActivityPanelDrawer();
    openCommodoreConversation(commodoreId);
  }, [isDrawerViewport]);

  const handleSelectObjective = useCallback((objectiveId: string) => {
    lastRowRef.current = objectiveId;
    setTaskforceActivityExpandedObjective(id, objectiveId);
  }, [id]);

  const handleBackToList = useCallback(() => {
    setTaskforceActivityExpandedObjective(id, null);
  }, [id]);

  const shownOwnerCommodoreId = expandedObjectiveId ? (summary.objectiveOwnerById.get(expandedObjectiveId) ?? null) : null;

  const handleOpenSheetObjective = useCallback(() => {
    if (!expandedObjectiveId || !shownOwnerCommodoreId) return;
    if (isDrawerViewport) closeTaskforceActivityPanelDrawer();
    openCommanderConversation(shownOwnerCommodoreId, expandedObjectiveId);
  }, [isDrawerViewport, expandedObjectiveId, shownOwnerCommodoreId]);

  const handleOpenSheetCommodore = useCallback(() => {
    if (isDrawerViewport) closeTaskforceActivityPanelDrawer();
  }, [isDrawerViewport]);

  const handleSelectRelatedObjective = useCallback((targetId: string) => {
    if (!summary.objectiveOwnerById.has(targetId)) return false;
    setTaskforceActivityExpandedObjective(id, targetId);
    return true;
  }, [id, summary.objectiveOwnerById]);

  const filterLabel = (option: TaskforceActivityFilter) => (
    option === "all"
      ? t("taskforce.activity.filterAll")
      : option === "waiting"
        ? t("taskforce.activity.filterWaiting")
        : option === "active"
          ? t("taskforce.activity.filterActive")
          : t("taskforce.activity.filterDone")
  );

  const hasEmptyMembers = summary.branches.length === 0;
  const hasVisibleContent = visibleBranches.length > 0;

  return (
    <ObjectivePanelShell
      contextKey={`taskforce:${id}`}
      visible={visible}
      isDrawerViewport={isDrawerViewport}
      dockStageWidth={dockStageWidth}
      areaWidth={areaWidth}
      language={language}
      accent={taskforceAccent}
      panelMode={detailOpen ? "detail" : "list"}
      closeButtonRef={closeButtonRef}
      onCloseDrawer={handleCloseDrawer}
      onEscape={handleEscape}
      tab={{
        id: "activity",
        label: t("taskforce.activity.title"),
        icon: <TaskforceActivityGlyph />,
        tabsAriaLabel: t("taskforce.activity.tabsAria"),
      }}
      returnFocusSelector='[data-edge-chip="activity"]'
      testId="taskforce-activity-panel"
      renderBody={() => (
        <>
          <div className="commodore-objective-panel-search-wrap taskforce-activity-search">
            <div className="commodore-objective-panel-top-row">
              <div className="commodore-objective-panel-search">
                <span className="commodore-objective-panel-search-icon" aria-hidden="true"><SearchGlyph /></span>
                <input
                  type="search"
                  className="commodore-objective-panel-search-input"
                  value={query}
                  onChange={(event) => setTaskforceActivitySearchQuery(event.target.value)}
                  placeholder={t("taskforce.activity.searchPlaceholder")}
                  aria-label={t("taskforce.activity.searchPlaceholder")}
                  data-testid="taskforce-activity-search"
                />
                <button
                  type="button"
                  className={`commodore-objective-panel-filter-btn${filter !== "all" || filterOpen ? " is-active" : ""}`}
                  data-filter-active={filter !== "all" ? filter : undefined}
                  aria-label={t("taskforce.activity.filterAria")}
                  aria-pressed={filterOpen || filter !== "all"}
                  title={t("taskforce.activity.filterAria")}
                  onClick={() => toggleTaskforceActivityFilterOpen()}
                >
                  <FilterGlyph />
                  {filter !== "all" ? <span className="commodore-objective-panel-filter-dot" aria-hidden="true" /> : null}
                </button>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className="commodore-objective-panel-close-btn"
                data-objective-panel-close=""
                aria-label={t("taskforce.activity.closeToggle")}
                title={t("taskforce.activity.closeToggle")}
                onClick={handleClosePanel}
              >
                <CloseGlyph />
              </button>
            </div>
            {filterOpen ? (
              <div className="commodore-objective-panel-filters" role="group" aria-label={t("taskforce.activity.filterAria")}>
                {(["all", "waiting", "active", "done"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`commodore-objective-panel-filter-chip${filter === option ? " is-active" : ""}`}
                    aria-pressed={filter === option}
                    onClick={() => setTaskforceActivityFilter(option)}
                  >
                    {filterLabel(option)}
                  </button>
                ))}
              </div>
            ) : filter !== "all" ? (
              <div className="commodore-objective-panel-active-filter">
                <button
                  type="button"
                  className="commodore-objective-panel-active-filter-chip"
                  data-active-filter-chip={filter}
                  aria-label={`${filterLabel(filter)} · ${t("taskforce.activity.clearFilter")}`}
                  onClick={() => setTaskforceActivityFilter("all")}
                >
                  <span>{t("taskforce.activity.activeFilterSummary", {
                    filter: filterLabel(filter),
                    shown: filter === "active" ? visibleBranches.length : visibleObjectiveCount,
                    total: filter === "active" ? summary.branches.length : summary.totalCount,
                  })}</span>
                  <span className="commodore-objective-panel-active-filter-x" aria-hidden="true"><CloseGlyph /></span>
                </button>
              </div>
            ) : null}
          </div>

          <div key={id} ref={stageRef} className="commodore-objective-panel-stage">
            <div
              ref={listRef}
              className="commodore-objective-panel-list panel-fade"
              inert={detailOpen}
              data-hidden={detailOpen}
            >
              {showList ? (
                <div className="commodore-objective-panel-list-content">
                  {hasEmptyMembers ? (
                    <p className="commodore-objective-panel-empty">{t("taskforce.activity.emptyMembers")}</p>
                  ) : !hasVisibleContent ? (
                    <p className="commodore-objective-panel-empty">
                      {filter === "done" && !searchActive
                        ? t("taskforce.activity.emptyDone")
                        : t("taskforce.activity.emptyFiltered")}
                    </p>
                  ) : (
                    <ul className="taskforce-activity-tree" aria-label={t("taskforce.activity.treeAria")}>
                      {visibleBranches.map((branch) => {
                        const hasBranchContent = branch.openObjectives.length > 0 || branch.completedObjectives.length > 0;
                        const completedOpen = searchActive
                          ? (searchCompletedOpenOverrides.get(branch.commodoreId) ?? true)
                          : expandedCompletedCommodores.has(branch.commodoreId);
                        return (
                          <li
                            key={branch.commodoreId}
                            className={`taskforce-activity-branch${!hasBranchContent ? " is-empty" : ""}`}
                            data-taskforce-activity-commodore={branch.commodoreId}
                          >
                            <TaskforceActivityCommodoreRow
                              commodoreId={branch.commodoreId}
                              name={branch.name}
                              quiet={!branch.hasAnyRoomObjectives}
                              status={memberStatuses.get(branch.commodoreId)}
                              language={language}
                              onOpen={handleOpenCommodore}
                            />
                            {hasBranchContent ? (
                              <div className="taskforce-activity-branch-body">
                                {branch.openObjectives.length > 0 ? (
                                  <ul className="taskforce-activity-objectives">
                                    {branch.openObjectives.map((item) => (
                                      <li key={item.objective.id} className="taskforce-activity-objective-li">
                                        <TaskforceCompactObjectiveRow
                                          item={item}
                                          language={language}
                                          onSelect={handleSelectObjective}
                                        />
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                                {branch.completedObjectives.length > 0 ? (
                                  filter === "done" ? (
                                    <ul className="taskforce-activity-objectives">
                                      {branch.completedObjectives.map((item) => (
                                        <li key={item.objective.id} className="taskforce-activity-objective-li">
                                          <TaskforceCompactObjectiveRow
                                            item={item}
                                            language={language}
                                            onSelect={handleSelectObjective}
                                          />
                                        </li>
                                      ))}
                                    </ul>
                                  ) : (
                                    <div
                                      className="taskforce-activity-completed"
                                      data-taskforce-activity-completed={branch.commodoreId}
                                    >
                                      <ObjectiveStatusSection
                                        section={`completed-${branch.commodoreId}`}
                                        idBase={sectionIdBase}
                                        label={t("taskforce.activity.completedSection", { n: branch.completedObjectives.length })}
                                        open={completedOpen}
                                        onToggle={() => toggleTaskforceActivityCompleted(id, branch.commodoreId, searchActive)}
                                      >
                                        <ul className="taskforce-activity-objectives">
                                          {branch.completedObjectives.map((item) => (
                                            <li key={item.objective.id} className="taskforce-activity-objective-li">
                                              <TaskforceCompactObjectiveRow
                                                item={item}
                                                language={language}
                                                onSelect={handleSelectObjective}
                                              />
                                            </li>
                                          ))}
                                        </ul>
                                      </ObjectiveStatusSection>
                                    </div>
                                  )
                                ) : null}
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>

            <PanelFadeSwitch className="commodore-objective-panel-detail">
              {expandedObjectiveId ? (
                <CommandBoardCardSheet
                  key={expandedObjectiveId}
                  objectiveId={expandedObjectiveId}
                  accent={taskforceAccent}
                  closing={!visible}
                  language={language}
                  resolveTimeline
                  backLabel={t("taskforce.activity.backToList")}
                  autoFocusClose={detailAutoFocus.active}
                  onClose={handleBackToList}
                  onOpenCommodore={handleOpenSheetCommodore}
                  onOpenObjective={shownOwnerCommodoreId ? handleOpenSheetObjective : undefined}
                  onSelectObjective={handleSelectRelatedObjective}
                />
              ) : null}
            </PanelFadeSwitch>
          </div>
        </>
      )}
    />
  );
}
