import type { CommodoreAliasEditor } from "../shared/console-state.js";
import { useViewedTheaterId } from "../../../core/client/src/integration/viewed-theater.js";
import { useHostCapabilities } from "../../../core/client/src/integration/use-host-capabilities.js";
import { pluginRuntimeState } from "../../execution/client/objective-activity.js";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";

import { fetchObjectiveRecords, renameObjective } from "../../../core/client/src/integration/api.js";
import { archiveObjectiveFromUi, type ArchiveOutcome } from "../../../core/client/src/integration/objective-actions.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { consumeObjectiveFocus, hydrateObjectiveRecords, requestObjectiveKeyboardFocus, revealObjectiveStage, setActiveObjective } from "../../../core/client/src/integration/store.js";
import type { ConsoleState, ObjectiveGeometry, ObjectiveRecord } from "../../../core/client/src/integration/types.js";
import { MobileShell } from "../../../core/client/src/chrome/mobile/mobile-shell.js";
import { setMobileDestination, takeMobileConversationDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { ObjectiveBodyPool, type ObjectiveBodyConfig } from "../../../core/client/src/chrome/pane/objective-body-pool.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { resolveConsoleLanguage } from "../../updates/client/whatsnew-i18n.js";
import { closeConversationSurface } from "./conversation/conversation-surface-store.js";
import { closeStageView } from "./conversation/stage-view-store.js";
import { setConversationObjectiveRename } from "./conversation/conversation-slots.js";
import type { ObjectiveRecordsDesktopProps } from "./objective-records-desktop.js";

const DEFAULT_SHELL_WIDTH = 560;
const DEFAULT_SHELL_HEIGHT = 360;

type DesktopComponent = ComponentType<ObjectiveRecordsDesktopProps>;
let desktopPromise: Promise<DesktopComponent> | null = null;
let loadedDesktopComponent: DesktopComponent | null = null;

/** 데스크톱·와이드 배치에서만 사이드바·대화 셸·오른쪽 레일 청크를 선로드한다(모바일 compact 초기 청크 제외). */
export function preloadObjectiveRecordsDesktop(): Promise<DesktopComponent> {
  if (loadedDesktopComponent) return Promise.resolve(loadedDesktopComponent);
  desktopPromise ??= import("./objective-records-desktop.js")
    .then((mod) => {
      loadedDesktopComponent = mod.ObjectiveRecordsDesktop;
      return mod.ObjectiveRecordsDesktop;
    })
    .catch((err: unknown) => {
      desktopPromise = null;
      throw err;
    });
  return desktopPromise;
}

const LazyObjectiveRecordsDesktop = lazy(() =>
  preloadObjectiveRecordsDesktop().then((Component) => ({ default: Component })),
);

/** 처음 설 때 고른 쪽을 끝까지 쓴다. 불러온 뒤 다른 쪽으로 바꾸면 React가 화면 전체를 새로 세워, 끌던 창이 멈춘다. */
function DesktopShell(props: ObjectiveRecordsDesktopProps) {
  const [Loaded] = useState(() => loadedDesktopComponent);
  return Loaded ? <Loaded {...props} /> : <Suspense fallback={null}><LazyObjectiveRecordsDesktop {...props} /></Suspense>;
}

interface ObjectiveRecordsProps {
  readonly aliasEditor: CommodoreAliasEditor;
  readonly state: ConsoleState;
  readonly onArchived: (outcome: ArchiveOutcome) => void;
  readonly deletionToast?: ReactNode;
}

export function ObjectiveRecords({ aliasEditor, state, onArchived, deletionToast }: ObjectiveRecordsProps) {
  const viewedTheaterId = useViewedTheaterId();
  const registry = useFeatureRegistry();
  const viewMode = useViewMode();
  const displaySettings = useDeviceDisplaySettingsStore();
  const language = resolveConsoleLanguage(displaySettings.state?.language ?? "auto");
  const [mutationError, setMutationError] = useState<{ readonly retry: () => void } | null>(null);

  // 검색·ALERTS 등에서 들어온 일회성 이동 요청을 처리한다.
  useEffect(() => {
    const objectiveId = state.pendingObjectiveFocus;
    if (objectiveId === null) return;
    if (viewMode.effective === "mobile") {
      const objectiveRecord = state.objectiveRecords.find((candidate) => candidate.id === objectiveId);
      if (objectiveRecord) {
        // 플러그인 화면(목표 상세 등)에서 세션 행을 눌러 온 요청이면 그 화면 대신 Objective이 서야 한다.
        // 대화 탭으로 착지하라는 요청(`mobile.conversationPane`)이 이 대화에 걸려 있으면 그 정보 화면이 선다.
        setMobileDestination(takeMobileConversationDestination(objectiveId));
        const url = new URL(window.location.href);
        url.searchParams.set("op", objectiveId);
        // Objective끼리의 이동은 history를 늘리지 않는다 — 뒤로는 홈(대화 목록)이 받는다(S-51).
        if (new URL(window.location.href).searchParams.get("op") !== objectiveId) {
          window.history.replaceState({ ...window.history.state, fleetMobileObjective: true }, "", url);
        }
        window.dispatchEvent(new Event("popstate"));
      }
      consumeObjectiveFocus();
      return;
    }
    const objectiveRecord = state.objectiveRecords.find((candidate) => candidate.id === objectiveId);
    if (objectiveRecord) focusConversationObjective(objectiveRecord);
    consumeObjectiveFocus();
  }, [viewedTheaterId, state.objectiveRecords, state.pendingObjectiveFocus, viewMode.effective]);

  const theaterObjectiveRecords = state.objectiveRecords;
  const pooledObjectiveRecords = useMemo(() => [...state.objectiveRecords, ...state.nestedObjectiveRecords], [state.objectiveRecords, state.nestedObjectiveRecords]);

  const runMutation = useCallback((task: () => Promise<void>, rollback: () => Promise<void>) => {
    const attempt = () => {
      void task()
        .then(() => setMutationError(null))
        .catch(() => {
          void rollback().finally(() => setMutationError({ retry: attempt }));
        });
    };
    attempt();
  }, []);

  const refreshObjectiveRecords = useCallback(
    () => fetchObjectiveRecords(null).then(hydrateObjectiveRecords),
    [],
  );

  const handleRename = useCallback((objectiveId: string, title: string) => {
    runMutation(
      () => renameObjective(objectiveId, title).then(refreshObjectiveRecords),
      refreshObjectiveRecords,
    );
  }, [refreshObjectiveRecords, runMutation]);

  useEffect(() => setConversationObjectiveRename(handleRename), [handleRename]);

  const handleClose = useCallback((objectiveId: string) => {
    void archiveObjectiveFromUi(objectiveId).then((outcome) => { if (outcome) onArchived(outcome); });
  }, [onArchived]);

  const poolCapabilities = useHostCapabilities(() => {
    void fetchObjectiveRecords(null).then(hydrateObjectiveRecords).catch(() => {});
  });
  const defaultBodyConfig = useCallback((objectiveRecord: ObjectiveRecord): ObjectiveBodyConfig => ({
    active: state.activeObjectiveId === objectiveRecord.id,
    geometry: ensurePluginGeometry(objectiveRecord),
    objectiveRecord,
    runtimeState: pluginRuntimeState(state.objectiveRecordRuntime, state.objectiveRecordRuntimeHydration, objectiveRecord.id),
    bodyLive: false,
    theme: state.activeTheme,
    language,
    zoom: 1,
    onActivate: () => setActiveObjective(objectiveRecord.id),
    onClose: () => handleClose(objectiveRecord.id),
    onGeometryChange: () => {},
    onRequestCompanions: () => {},
    companionsOpen: false,
    hiddenCompanionPanelIds: [],
    onSetCompanionPanelVisible: () => {},
  }), [handleClose, language, state.activeObjectiveId, state.activeTheme]);

  const desktopProps: ObjectiveRecordsDesktopProps = {
    aliasEditor,
    state,
    language,
    deletionToast,
    mutationError,
    runMutation,
    refreshObjectiveRecords,
    onClose: handleClose,
  };
  const shell = viewMode.effective === "mobile" ? (
    <MobileShell
      objectiveRecords={theaterObjectiveRecords}
      activeObjectiveId={state.activeObjectiveId}
      objectiveRecordRuntime={state.objectiveRecordRuntime}
      objectiveRecordRuntimeHydration={state.objectiveRecordRuntimeHydration}
      objectiveRecordNotifications={state.objectiveRecordNotifications}
      theme={state.activeTheme}
      language={language}
      objectiveRecordKinds={registry.objectiveRecordKinds}
      capabilities={poolCapabilities}
      onSelectObjective={setActiveObjective}
      onCloseObjective={handleClose}
    />
  ) : <DesktopShell {...desktopProps} />;
  return (
    <ObjectiveBodyPool
      releaseParkedBodies={viewMode.effective !== "mobile"}
      objectiveRecords={pooledObjectiveRecords}
      objectiveRecordKinds={registry.objectiveRecordKinds}
      capabilities={poolCapabilities}
      defaultConfig={defaultBodyConfig}
    >
      {shell}
    </ObjectiveBodyPool>
  );
}

function focusConversationObjective(objectiveRecord: ObjectiveRecord): void {
  revealObjectiveStage();
  closeStageView();
  closeConversationSurface();
  setActiveObjective(objectiveRecord.id);
  requestObjectiveKeyboardFocus(objectiveRecord.id);
}

function ensurePluginGeometry(_objectiveRecord: ObjectiveRecord): ObjectiveGeometry {
  return { x: 0, y: 0, width: DEFAULT_SHELL_WIDTH, height: DEFAULT_SHELL_HEIGHT, zIndex: 0 };
}
