import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import { useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { openCommandBoard } from "../../workspace/client/command-board/command-board-store.js";
import { useCommandBoardEnabled } from "../../workspace/client/command-board/command-board-experiment.js";
import { openCommanderConversation } from "../../workspace/client/commander-tab/commander-navigation.js";
import { registerContextRailProvider, type ContextRailProvider } from "../../workspace/client/conversation/context-rail/registry.js";
import type { ContextRailExtraItem, ContextRailMeasure } from "../../workspace/shared/context-rail.js";
import { commodoreAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { CommodoreRunStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { isRunningObjective, useObjectiveTheater } from "./board.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { commodoreConsultationCutoff } from "./commodore-chat.js";
import { CommodoreComposerSettings } from "./commodore-composer-settings.js";
import { reportCommodoreSettingsOutcome } from "./commodore-settings-outcome.js";
import { COMMODORE_SURFACE_ID } from "./commodore-conversation.js";
import { CommodoreMapToggle } from "./commodore-map/map-toggle.js";
import { nextRoutineWord } from "./commodore-header.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import {
  hasActiveCommanderSession,
  isObjectivePanelVisible,
  OBJECTIVE_PANEL_DRAWER_PX,
  toggleObjectivePanel,
  useObjectivePanelState,
} from "./commodore-objective-panel-store.js";
import { hasObjectiveUnread, projectCommodoreObjectiveSplit } from "./commodore-objective-timeline.js";
import { useCommodoreObjectiveIndex } from "./commodore-reference-input.js";
import { commodoreName, commodoreTasksList, loadCommodore, readCommodore, subscribeCommodore, useCommodore, useCommodoreName } from "./commodore-state.js";
import { TASKFORCE_SURFACE_ID, taskforceRailCards } from "./taskforce/taskforce.js";
import { useTaskforce } from "./taskforce/state.js";
import { getT } from "./i18n/index.js";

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

const CommandBoardLinkGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="3.2" height="11" rx="1" />
    <rect x="6.4" y="2.5" width="3.2" height="7.5" rx="1" />
    <rect x="10.8" y="2.5" width="3.2" height="9.2" rx="1" />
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
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const t = getT(language);
  const commodoreId = scope.kind === "surface" && scope.surfaceId === COMMODORE_SURFACE_ID && scope.params.readOnly !== true && typeof scope.params.commodoreId === "string"
    ? scope.params.commodoreId
    : null;
  const { view, entries, live, hasMore, transcriptLoaded, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const index = useCommodoreObjectiveIndex(commodoreId ?? "");
  const name = useCommodoreName(commodoreId ?? "", t);
  const accent = useAvatarAccent(commodoreId ? commodoreAvatarKey(commodoreId) : null);
  const tasks = commodoreTasksList();
  const commandBoardEnabled = useCommandBoardEnabled();
  const desktop = useViewMode().effective !== "mobile";
  const areaWidth = useConsoleAreaRect().width;
  const panelState = useObjectivePanelState(commodoreId);
  // 일반 보드에는 보관되지 않은 목표가 있다. finishedObjectives는 보관함용이다.
  const allGoals = useMemo(() => board.objectives.filter((objective) => objective.removed === null), [board.objectives]);
  const onOpenObjective = scope.kind === "surface" && typeof scope.params.onOpenObjective === "function"
    ? (scope.params.onOpenObjective as (ownerCommodoreId: string, objectiveId: string) => void)
    : null;
  const usesObjectivePanel = desktop && nav === null && onOpenObjective === null;
  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const hasPanelUnread = useMemo(() => {
    if (!usesObjectivePanel || commodoreId === null) return false;
    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId,
      entries,
      live,
      objectives: allGoals,
      asks: view?.state.asks,
      finished: index.finished,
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
  }, [usesObjectivePanel, commodoreId, t, entries, live, allGoals, view?.state.asks, index.finished, name, consultationCutoff, panelState.readWatermarks]);
  if (commodoreId === null) return null;

  const measure = measureOf(view?.run?.context);
  // 사령관은 대화가 창의 일정 비율에 닿으면 요약해 같은 세션에서 이어 간다 — 그 정책은 그대로이고 꼬리 문구가 말한다.
  const footnote = measure?.compactAt !== undefined ? t("commodore.context.foot", { percent: Math.round((measure.compactAt / measure.max) * 100) }) : undefined;

  const openGoals = allGoals.filter((objective) => objective.done === null);
  const activeGoals = openGoals.filter((objective) => objective.commenced || isRunningObjective(objective));
  const leadGoal = activeGoals[0] ?? null;
  const leadProgress = leadGoal && leadGoal.missions.length > 0
    ? ` (${leadGoal.missions.filter((mission) => mission.done !== null).length}/${leadGoal.missions.length})`
    : "";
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
  const isDrawerViewport = areaWidth > 0 && areaWidth < OBJECTIVE_PANEL_DRAWER_PX;
  const panelOpen = usesObjectivePanel && isObjectivePanelVisible(commodoreId, hasActiveSession, isDrawerViewport);
  const extras: ContextRailExtraItem[] = [];
  if (usesObjectivePanel) {
    extras.push({
      id: "goals",
      label: panelOpen ? t("commodore.panel.closeToggle") : t("commodore.panel.openToggle"),
      icon: <GoalsChipGlyph />,
      value: t("commodore.tasks.goals"),
      dot: hasPanelUnread || activeGoals.length > 0,
      pressed: panelOpen,
      onPress: () => toggleObjectivePanel(commodoreId, hasActiveSession, isDrawerViewport),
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
        <div className="commodore-edge-panel commodore-edge-panel--goals workspace-avatar-panel" style={accent ?? undefined}>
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
      panelFooter: commandBoardEnabled && !hideCommandBoard ? (close) => (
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
            <CommandBoardLinkGlyph />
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
    label: t("commodore.edge.routinesAria", { summary: routinesBubbleTitle }),
    icon: <RoutinesChipGlyph />,
    value: t("commodore.tasks.routines"),
    dot: enabledRoutines > 0,
    bubbleTitle: routinesBubbleTitle,
    bubbleDetail: routinesBubbleDetail,
    panelTitle: t("commodore.tasks.routines"),
    panelSubtitle: name,
    render: () => (
      <div className="commodore-edge-panel workspace-avatar-panel" style={accent ?? undefined}>
        <CommodoreRoutines commodoreId={commodoreId} language={language} />
      </div>
    ),
  });

  return <>{children([{
    id: commodoreId,
    name,
    role: "commodore",
    measure,
    focus: true,
    avatar: <CommodoreAvatar commodoreId={commodoreId} state={railMongleState(view)} size={26} label="" decorative />,
    ...(footnote ? { footnote } : {}),
  }], extras, {
    control: <CommodoreMapToggle commodoreId={commodoreId} language={language} placement="rail" />,
    // 데스크톱은 입력창 위 줄 대신 레일이 이 사령관의 설정 묶음과 공급자별 쿼터 링(브라우저 칩 아래)을 싣는다. 폰은 지금 자리를 쓴다.
    ...(desktop && view ? {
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
    quota: desktop,
  })}</>;
};

/**
 * 사령관 합동 채팅(TaskForce)의 컨텍스트 레일 제공자. 참여 사령관마다 카드 한 장이고, 내용은 사령관 대화의 카드와 같다.
 * 참여자 수가 달라지므로 훅을 사령관마다 부를 수 없다 — 사령관 상태의 변화를 한 번호로 구독해 한꺼번에 읽는다.
 */
const TaskforceContextRail: ContextRailProvider = ({ scope, children }) => {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const desktop = useViewMode().effective !== "mobile";
  const taskforceId = scope.kind === "surface" && scope.surfaceId === TASKFORCE_SURFACE_ID && typeof scope.params.taskforceId === "string" ? scope.params.taskforceId : null;
  const { state } = useTaskforce(taskforceId ?? "");
  const members = state?.members;
  // 참여 사령관의 상태가 아직 읽히지 않았으면 읽는다 — 이 대화를 연 사람이 그 사령관들을 따로 연 적이 없을 수 있다.
  useEffect(() => { for (const id of members ?? []) void loadCommodore(id); }, [members]);
  const revision = useSyncExternalStore(subscribeCommodoreRevision, getCommodoreRevision, getCommodoreRevision);
  const sessions = useMemo(() => {
    const t = getT(language);
    return (members ?? []).map((id) => {
      const view = readCommodore(id).view;
      return {
        id,
        name: commodoreName(id, t),
        role: "commodore" as const,
        measure: measureOf(view?.run?.context),
        focus: false,
        avatar: <CommodoreAvatar commodoreId={id} state={railMongleState(view)} size={26} label="" decorative />,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision 이 사령관 상태의 변화를 알린다.
  }, [members, revision, language]);
  if (taskforceId === null || !state) return null;
  const onOpenCommodore = scope.kind === "surface" && typeof scope.params.onOpenCommodore === "function"
    ? (scope.params.onOpenCommodore as (commodoreId: string) => void)
    : undefined;
  // TaskForce에는 설정 묶음이 없고 공급자별 쿼터 링만 브라우저 칩 아래에 선다(데스크톱).
  return <>{children(sessions, taskforceRailCards(taskforceId, state.name, language, { onOpenCommodore }), { quota: desktop })}</>;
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

/** 칩 얼굴의 상태. 턴이면 작업 중, 실패·재시도면 오류, 아니면 쉼이다. */
function railMongleState(view: { readonly run: { readonly phase: string } } | null | undefined): MongleState {
  if (!view) return "idle";
  if (view.run.phase === "error" || view.run.phase === "retrying") return "error";
  if (view.run.phase === "turn") return "running";
  return "idle";
}

/** 호스트가 알려 준 컨텍스트를 레일 카드의 측정으로. 내역을 얻지 못한 세션(창을 모르는 Gateway 모델 등)은 총량만 그린다. */
export function measureOf(context: CommodoreRunStatus["context"]): ContextRailMeasure | null {
  if (!context) return null;
  const detail = context.detail;
  // 내역이 있으면 카드의 합계와 칩·비율이 같은 수여야 한다 — 마지막 호출의 입력은 같은 창을 다른 자로 잰 값이다.
  const occupied = detail ? detail.total : context.inputTokens;
  if (context.window <= 0 || occupied <= 0) return null;
  return {
    occupied,
    max: context.window,
    ...(context.compactAt !== undefined ? { compactAt: context.compactAt } : {}),
    ...(detail?.reserved !== undefined ? { reserved: detail.reserved } : {}),
    slices: detail?.slices ?? [],
    memoryFiles: detail?.memoryFiles ?? [],
    mcpTools: detail?.mcpTools ?? [],
    skills: detail?.skills ?? [],
  };
}

export function registerCommodoreContextRail(): () => void {
  const offs = [registerContextRailProvider(CommodoreContextRail), registerContextRailProvider(TaskforceContextRail)];
  return () => { for (const off of offs) off(); };
}
