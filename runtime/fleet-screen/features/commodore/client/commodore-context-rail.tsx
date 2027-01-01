import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { useAvatarAccent } from "./avatars/avatar-accent.js";
import { openCommandBoard } from "../../flow/client/command-board-store.js";
import { CommandBoardGlyph } from "../../flow/client/command-board-glyph.js";
import { openCommanderConversation } from "../../objectives/client/commanders/commander-navigation.js";
import { registerContextRailProvider, type ContextRailProvider } from "../../workbench/client/conversation/context-rail/registry.js";
import type { ContextRailExtraItem, ContextRailSession } from "../../workbench/shared/context-rail.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { commodoreContextSession } from "./commodore-context.js";
import { isRunningObjective, useObjectiveTheater } from "./board.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { commodoreConsultationCutoff } from "./commodore-chat.js";
import { CommodoreComposerSettings } from "./commodore-composer-settings.js";
import { reportCommodoreSettingsOutcome } from "./commodore-settings-outcome.js";
import { COMMODORE_SURFACE_ID, openCommodoreConversation } from "./commodore-conversation-nav.js";
import { CommodoreMapToggle } from "./commodore-map/map-toggle.js";
import { nextRoutineWord, useCommodoreMongleState } from "./commodore-header.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import {
  hasActiveCommanderSession,
  isObjectivePanelVisible,
  toggleObjectivePanel,
  useObjectivePanelDrawerMode,
  useObjectivePanelState,
} from "./commodore-objective-panel-store.js";
import { hasObjectiveUnread, projectCommodoreObjectiveSplit } from "./commodore-objective-timeline.js";
import { useCommodoreObjectiveIndex } from "./commodore-reference-input.js";
import { commodoreName, commodoreTasksList, loadCommodore, readCommodore, subscribeCommodore, useCommodoreRecord, useCommodoreName } from "./commodore-state.js";
import { TASKFORCE_SURFACE_ID, taskforceRailCards } from "./taskforce/taskforce.js";
import { taskforceT } from "./taskforce/i18n.js";
import { useTaskforce } from "./taskforce/state.js";
import { taskforceAccent } from "./taskforce/taskforce-accent.js";
import { TaskforceActivityFlyout, TaskforceActivityGlyph, useTaskforceActivitySummary } from "./taskforce/taskforce-activity-panel.js";
import {
  isTaskforceActivityPanelVisible,
  toggleTaskforceActivityPanel,
  useTaskforceActivityPanelState,
} from "./taskforce/taskforce-activity-panel-store.js";
import { getT } from "./i18n/index.js";
import { CommodorePanelHostContext } from "./commodore-panel-host.js";

const GoalsChipGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <circle cx="8" cy="8" r="2.3" />
  </svg>
);

const RoutinesChipGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M13 8a5 5 0 1 1-1.45-3.55" />
    <path d="M13 3.2v2.7h-2.7" />
  </svg>
);

/** 더 월드 등 임베드 호스트가 우측 엣지 카드의 목표·지휘 보드 탐색을 자체 경로로 가로챌 때 쓰는 선택적 컨텍스트. */
export interface CommodoreContextRailNavigation {
  readonly onOpenObjective?: (objectiveId: string) => void;
  readonly onOpenCommandBoard?: (commodoreId?: string) => void;
}

export const CommodoreContextRailNavigationContext = createContext<CommodoreContextRailNavigation | null>(null);

/**
 * 사령관 대화의 우측 부유 엣지 스택 제공자. 컨텍스트 창 링 칩 아래에 신경망·목표·루틴 미니 칩을 세로로 적층한다.
 * 사령관의 75% 요약·이어 가기 같은 내부 정책은 호스트가 그대로 쥐고 있고, 여기는 보이는 방식만 통일한다.
 * 사령관 기록을 읽기 전용으로 보는 목표 화면에서는 그리지 않는다.
 */
const CommodoreContextRail: ContextRailProvider = ({ scope, children }) => {
  const nav = useContext(CommodoreContextRailNavigationContext);
  const panelHost = useContext(CommodorePanelHostContext);
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = getT(language);
  const commodoreId = scope.kind === "surface" && scope.surfaceId === COMMODORE_SURFACE_ID && scope.params.readOnly !== true && typeof scope.params.commodoreId === "string"
    ? scope.params.commodoreId
    : null;
  const { view, entries, hasMore, transcriptLoaded, clearedAt } = useCommodoreRecord(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const index = useCommodoreObjectiveIndex(commodoreId ?? "");
  const name = useCommodoreName(commodoreId ?? "", t);
  const accent = useAvatarAccent(commodoreId ? commodoreAvatarKey(commodoreId) : null);
  const tasks = commodoreTasksList();
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const panelState = useObjectivePanelState(commodoreId);
  // 일반 보드에는 보관되지 않은 목표가 있다. finishedObjectives는 보관함용이다.
  const allGoals = useMemo(() => board.objectives.filter((objective) => objective.removed === null), [board.objectives]);
  const onOpenObjective = scope.kind === "surface" && typeof scope.params.onOpenObjective === "function"
    ? (scope.params.onOpenObjective as (ownerCommodoreId: string, objectiveId: string) => void)
    : null;
  const usesObjectivePanel = nav === null && onOpenObjective === null;
  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const hasPanelUnread = useMemo(() => {
    if (!usesObjectivePanel || commodoreId === null) return false;
    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId,
      entries,
      live: [],
      objectives: allGoals,
      asks: view?.state.asks,
      finished: index.finished,
      archived: index.archived,
      name,
      clearedAt: consultationCutoff,
    });
    const doneById = new Map(allGoals.map((goal) => [goal.id, goal.done !== null] as const));
    for (const [objectiveId, timeline] of split.byObjective) {
      if (hasObjectiveUnread(timeline, panelState.readWatermarks.get(objectiveId) ?? 0, doneById.get(objectiveId) === true)) {
        return true;
      }
    }
    return false;
  }, [usesObjectivePanel, commodoreId, t, entries, allGoals, view?.state.asks, index.finished, index.archived, name, consultationCutoff, panelState.readWatermarks]);
  if (commodoreId === null) return null;

  const openGoals = allGoals.filter((objective) => objective.done === null);
  const activeGoals = openGoals.filter((objective) => objective.commenced || isRunningObjective(objective));
  const leadGoal = activeGoals[0] ?? null;
  const leadCount = leadGoal ? objectiveProgress(leadGoal) : null;
  const leadProgress = leadCount?.total ? ` (${leadCount.done}/${leadCount.total})` : "";
  const goalsBubbleTitle = openGoals.length > 0 ? t("commodore.edge.goalsCount", { n: openGoals.length }) : t("commodore.tasks.goals");
  const goalsBubbleDetail = leadGoal
    ? t("commodore.edge.goalsRunning", { title: `${leadGoal.title}${leadProgress}` })
    : openGoals.length > 0
      ? t("commodore.edge.goalsIdle")
      : t("commodore.edge.goalsEmpty");
  const freshGoalsCount = openGoals.length - activeGoals.length;
  const hasGoalsOrLoading = allGoals.length > 0 || !board.loaded;
  const footerSummary = freshGoalsCount > 0 ? t("commodore.edge.settledFresh", { n: freshGoalsCount }) : null;

  const routines = view?.state.routines ?? [];
  const enabledRoutines = routines.filter((routine) => routine.enabled).length;
  const nextRoutine = nextRoutineWord(t, view);
  const routinesBubbleTitle = routines.length > 0
    ? t("commodore.routines.count", { n: enabledRoutines, total: routines.length })
    : t("commodore.tasks.routines");
  const routinesBubbleDetail = nextRoutine ?? t("commodore.edge.routinesEmpty");

  const hideCommandBoard = scope.kind === "surface" && scope.params.hideCommandBoard === true;
  const alwaysRenderTasksList = scope.kind === "surface" && scope.params.alwaysRenderTasksList === true;
  const hasActiveSession = hasActiveCommanderSession(allGoals);
  const panelOpen = panelHost ? panelHost.open : usesObjectivePanel && isObjectivePanelVisible(commodoreId, hasActiveSession, isDrawerViewport);
  const extras: ContextRailExtraItem[] = [];
  if (usesObjectivePanel) {
    extras.push({
      id: "goals",
      label: panelOpen ? t("commodore.panel.closeToggle") : t("commodore.panel.openToggle"),
      icon: <GoalsChipGlyph />,
      value: t("commodore.tasks.goals"),
      dot: hasPanelUnread || activeGoals.length > 0,
      pressed: panelOpen,
      onPress: () => {
        if (panelHost) panelHost.setOpen(!panelHost.open);
        else toggleObjectivePanel(commodoreId, hasActiveSession, isDrawerViewport);
      },
      bubbleTitle: goalsBubbleTitle,
      bubbleDetail: goalsBubbleDetail,
      panelTitle: t("commodore.tasks.goals"),
      render: () => null,
    });
  } else if (tasks !== null) {
    extras.push({
      id: "goals",
      label: t("commodore.edge.goalsAria", { summary: goalsBubbleTitle }),
      icon: <GoalsChipGlyph />,
      value: t("commodore.tasks.goals"),
      dot: activeGoals.length > 0,
      bubbleTitle: goalsBubbleTitle,
      bubbleDetail: goalsBubbleDetail,
      panelTitle: t("commodore.tasks.goals"),
      panelSubtitle: name,
      panelFlush: true,
      render: (close) => (
        <div className="commodore-edge-panel commodore-edge-panel--goals workbench-avatar-panel" style={accent ?? undefined}>
          {hasGoalsOrLoading || alwaysRenderTasksList ? (
            <tasks.List
              commodoreId={commodoreId}
              selectedId={null}
              heading={null}
              showBar={false}
              flat
              compactObjective
              onSelect={({ objectiveId, open }) => {
                close();
                if (objectiveId !== null) {
                  if (onOpenObjective) onOpenObjective(commodoreId, objectiveId);
                  else if (nav?.onOpenObjective) nav.onOpenObjective(objectiveId);
                  else openCommanderConversation(commodoreId, objectiveId);
                } else {
                  open?.();
                }
              }}
            />
          ) : (
            <p className="commodore-edge-empty">{t("commodore.edge.goalsEmptyBody")}</p>
          )}
        </div>
      ),
      panelFooter: !hideCommandBoard ? (close) => (
        <button
          type="button"
          className="commodore-edge-board-link"
          onClick={() => {
            close();
            if (nav?.onOpenCommandBoard) nav.onOpenCommandBoard();
            else openCommandBoard({ clearCommodoreFilter: true });
          }}
        >
          <span className="commodore-edge-board-link-main">
            <CommandBoardGlyph />
            <span>{t("commodore.edge.openCommandBoard")}</span>
          </span>
          <span className="commodore-edge-board-link-meta">
            {footerSummary ? <span>{footerSummary}</span> : null}
            <span aria-hidden="true">→</span>
          </span>
        </button>
      ) : undefined,
    });
  }
  extras.push({
    id: "routines",
    label: t("commodore.edge.routinesAria", { summary: routines.length > 0 ? routinesBubbleTitle : routinesBubbleDetail }),
    icon: <RoutinesChipGlyph />,
    value: t("commodore.tasks.routines"),
    dot: enabledRoutines > 0,
    bubbleTitle: routinesBubbleTitle,
    bubbleDetail: routinesBubbleDetail,
    panelTitle: t("commodore.tasks.routines"),
    panelSubtitle: name,
    render: () => (
      <div className="commodore-edge-panel workbench-avatar-panel" style={accent ?? undefined}>
        <CommodoreRoutines commodoreId={commodoreId} language={language} />
      </div>
    ),
  });

  return <>{children([{
    ...commodoreContextSession(commodoreId, name, view?.run?.context, t),
    avatar: <CommodoreRailAvatar commodoreId={commodoreId} />,
  }], extras, {
    accent,
    control: <CommodoreMapToggle commodoreId={commodoreId} language={language} placement="rail" />,
    // 레일이 이 사령관의 설정 묶음과 공급자별 쿼터 링(브라우저 칩 아래)을 싣는다.
    ...(view ? {
      settings: (
        <CommodoreComposerSettings
          t={t}
          commodoreId={commodoreId}
          view={view}
          rail
          onFail={(error) => reportCommodoreSettingsOutcome(commodoreId, error)}
          onClear={() => reportCommodoreSettingsOutcome(commodoreId, null)}
        />
      ),
    } : {}),
    quota: true,
  })}</>;
};

/**
 * 태스크포스에 있는 사령관마다의 컨텍스트. 레일과 이름표가 함께 쓴다.
 * 참여자 수가 달라지므로 훅을 사령관마다 부를 수 없다 — 사령관 상태의 변화를 한 번호로 구독해 한꺼번에 읽는다.
 */
export function useTaskforceContextSessions(members: readonly string[] | undefined, language: "ko" | "en", openMember: ((commodoreId: string) => void) | undefined): readonly ContextRailSession[] {
  const chromeT = useT();
  // 참여 사령관의 상태가 아직 읽히지 않았으면 읽는다 — 이 대화를 연 사람이 그 사령관들을 따로 연 적이 없을 수 있다.
  useEffect(() => { for (const id of members ?? []) void loadCommodore(id); }, [members]);
  const revision = useSyncExternalStore(subscribeCommodoreRevision, getCommodoreRevision, getCommodoreRevision);
  return useMemo(() => {
    const t = getT(language);
    return (members ?? []).map((id) => {
      const view = readCommodore(id).view;
      const base = commodoreContextSession(id, commodoreName(id, t), view?.run?.context, t);
      return {
        ...base,
        focus: false,
        avatar: <CommodoreRailAvatar commodoreId={id} />,
        actions: [{
          id: "open-commodore",
          label: chromeT("conversation.rail.openCommodore"),
          onPress: () => {
            if (openMember) openMember(id);
            else openCommodoreConversation(id);
          },
        }],
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision 이 사령관 상태의 변화를 알린다.
  }, [members, revision, language, openMember, chromeT]);
}

/**
 * 사령관 합동 채팅(TaskForce)의 컨텍스트 레일 제공자. 참여 사령관마다 카드 한 장이고, 내용은 사령관 대화의 카드와 같다.
 */
const TaskforceContextRail: ContextRailProvider = ({ scope, children }) => {
  const chromeT = useT();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const taskforceId = scope.kind === "surface" && scope.surfaceId === TASKFORCE_SURFACE_ID && typeof scope.params.taskforceId === "string" ? scope.params.taskforceId : null;
  const { state } = useTaskforce(taskforceId ?? "");
  const members = state?.members;
  const panelHost = useContext(CommodorePanelHostContext);
  const onOpenCommodore = scope.kind === "surface" && typeof scope.params.onOpenCommodore === "function"
    ? (scope.params.onOpenCommodore as (commodoreId: string) => void)
    : undefined;
  const openMember = onOpenCommodore ?? panelHost?.openCommodore;
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const activityPanelState = useTaskforceActivityPanelState(taskforceId);
  const activity = useTaskforceActivitySummary(taskforceId, members, language);
  const sessions = useTaskforceContextSessions(members, language, openMember);
  if (taskforceId === null || !state) return null;

  const tfT = taskforceT(language);
  const usesActivityPanel = !onOpenCommodore;
  void activityPanelState;
  const activityVisible = panelHost ? panelHost.open : usesActivityPanel && isTaskforceActivityPanelVisible(isDrawerViewport);
  const activityBubbleTitle = activity.totalCount > 0
    ? tfT("taskforce.activity.bubbleCount", { n: activity.totalCount })
    : tfT("taskforce.activity.title");
  const activityBubbleDetail = activity.attentionCount > 0
    ? tfT("taskforce.activity.bubbleAttention", { n: activity.attentionCount })
    : activity.activeCount > 0
      ? tfT("taskforce.activity.bubbleWorking", { n: activity.activeCount })
      : activity.totalCount > 0
        ? tfT("taskforce.activity.bubbleIdle")
        : tfT("taskforce.activity.bubbleEmpty");

  const activityCard: ContextRailExtraItem = usesActivityPanel
    ? {
      id: "activity",
      label: activityVisible ? tfT("taskforce.activity.closeToggle") : tfT("taskforce.activity.openToggle"),
      icon: <TaskforceActivityGlyph />,
      value: tfT("taskforce.activity.title"),
      badge: activity.attentionCount > 0 ? activity.attentionCount : undefined,
      dot: activity.attentionCount === 0 && activity.activeCount > 0,
      pressed: activityVisible,
      onPress: () => {
        if (panelHost) panelHost.setOpen(!panelHost.open);
        else toggleTaskforceActivityPanel(isDrawerViewport);
      },
      separateFromSessions: true,
      bubbleTitle: activityBubbleTitle,
      bubbleDetail: activityBubbleDetail,
      panelTitle: tfT("taskforce.activity.title"),
      render: () => null,
    }
    : {
      id: "activity",
      label: tfT("taskforce.activity.title"),
      icon: <TaskforceActivityGlyph />,
      value: tfT("taskforce.activity.title"),
      badge: activity.attentionCount > 0 ? activity.attentionCount : undefined,
      dot: activity.attentionCount === 0 && activity.activeCount > 0,
      separateFromSessions: true,
      bubbleTitle: activityBubbleTitle,
      bubbleDetail: activityBubbleDetail,
      panelTitle: tfT("taskforce.activity.title"),
      panelSubtitle: state.name,
      render: (close) => (
        <TaskforceActivityFlyout
          id={taskforceId}
          language={language}
          onOpenCommodore={(member) => { close(); onOpenCommodore(member); }}
          onOpenObjective={(member, objectiveId) => {
            close();
            if (panelHost) panelHost.openObjective(objectiveId, member);
            else openCommanderConversation(member, objectiveId);
          }}
        />
      ),
    };

  const extras: ContextRailExtraItem[] = [
    activityCard,
    ...taskforceRailCards(taskforceId, state.name, language, { onOpenCommodore: openMember, separateFromSessions: false }),
  ];

  // TaskForce에는 설정 묶음이 없고 공급자별 쿼터 링만 브라우저 칩 아래에 선다(데스크톱).
  return <>{children(sessions, extras, { accent: taskforceAccent, quota: true })}</>;
};

let commodoreRevision = 0;
const commodoreRevisionListeners = new Set<() => void>();
let stopCommodoreRevision: (() => void) | null = null;
function subscribeCommodoreRevision(listener: () => void): () => void {
  commodoreRevisionListeners.add(listener);
  stopCommodoreRevision ??= subscribeCommodore(() => { commodoreRevision += 1; for (const each of commodoreRevisionListeners) each(); });
  return () => {
    commodoreRevisionListeners.delete(listener);
    if (commodoreRevisionListeners.size === 0) { stopCommodoreRevision?.(); stopCommodoreRevision = null; }
  };
}
const getCommodoreRevision = () => commodoreRevision;

function CommodoreRailAvatar({ commodoreId }: { readonly commodoreId: string }) {
  const state = useCommodoreMongleState(commodoreId);
  return <CommodoreAvatar commodoreId={commodoreId} state={state} size={26} label="" decorative />;
}

export function registerCommodoreContextRail(): () => void {
  const offs = [registerContextRailProvider(CommodoreContextRail), registerContextRailProvider(TaskforceContextRail)];
  return () => { for (const off of offs) off(); };
}
