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
import { ObjectiveBodyPool, type ObjectiveBodyConfig } from "../../../core/client/src/chrome/pane/objective-body-pool.js";
import { resolveConsoleLanguage } from "../../updates/client/whatsnew-i18n.js";
import { closeCommandBoard } from "./command-board/command-board-store.js";
import { closeConversationSurface } from "./conversation/conversation-surface-store.js";
import { closeStageView } from "./conversation/stage-view-store.js";
import { setConversationObjectiveRename } from "./conversation/conversation-slots.js";
import type { ObjectiveRecordsDesktopProps } from "./objective-records-desktop.js";

const DEFAULT_SHELL_WIDTH = 560;
const DEFAULT_SHELL_HEIGHT = 360;

type DesktopComponent = ComponentType<ObjectiveRecordsDesktopProps>;
let desktopPromise: Promise<DesktopComponent> | null = null;
let loadedDesktopComponent: DesktopComponent | null = null;

/** 사이드바·대화 셸·오른쪽 레일 청크를 선로드한다. */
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

interface ObjectiveRecordsProps {
  readonly aliasEditor: CommodoreAliasEditor;
  readonly state: ConsoleState;
  readonly onArchived: (outcome: ArchiveOutcome) => void;
  readonly deletionToast?: ReactNode;
}

export function ObjectiveRecords({ aliasEditor, state, onArchived, deletionToast }: ObjectiveRecordsProps) {
  const viewedTheaterId = useViewedTheaterId();
  const registry = useFeatureRegistry();
  const displaySettings = useDeviceDisplaySettingsStore();
  const language = resolveConsoleLanguage(displaySettings.state?.language ?? "auto");
  const [mutationError, setMutationError] = useState<{ readonly retry: () => void } | null>(null);

  // 검색·ALERTS 등에서 들어온 일회성 이동 요청을 처리한다.
  useEffect(() => {
    const objectiveId = state.pendingObjectiveFocus;
    if (objectiveId === null) return;
    const objectiveRecord = state.objectiveRecords.find((candidate) => candidate.id === objectiveId);
    if (objectiveRecord) focusConversationObjective(objectiveRecord);
    consumeObjectiveFocus();
  }, [viewedTheaterId, state.objectiveRecords, state.pendingObjectiveFocus]);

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

  const LoadedDesktop = loadedDesktopComponent;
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
  const shell = LoadedDesktop ? (
    <LoadedDesktop {...desktopProps} />
  ) : (
    <Suspense fallback={null}>
      <LazyObjectiveRecordsDesktop {...desktopProps} />
    </Suspense>
  );
  return (
    <ObjectiveBodyPool
      releaseParkedBodies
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
  closeCommandBoard();
  closeStageView();
  closeConversationSurface();
  setActiveObjective(objectiveRecord.id);
  requestObjectiveKeyboardFocus(objectiveRecord.id);
}

function ensurePluginGeometry(_objectiveRecord: ObjectiveRecord): ObjectiveGeometry {
  return { x: 0, y: 0, width: DEFAULT_SHELL_WIDTH, height: DEFAULT_SHELL_HEIGHT, zIndex: 0 };
}
