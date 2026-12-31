import type { CommodoreAliasEditor } from "../shared/console-state.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { MachineScope } from "../../../core/client/src/runtime/machine-scope.js";
import { pluginRuntimeState } from "../../execution/client/objective-activity.js";
import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType, type ReactNode } from "react";

import { fetchObjectiveRecords, renameObjective } from "../../../core/client/src/integration/api.js";
import { archiveObjectiveFromUi, type ArchiveOutcome } from "../../../core/client/src/integration/objective-actions.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { consumeObjectiveFocus, hydrateServerObjectiveRecords, machineOfObjective, setActiveObjective } from "../../../core/client/src/integration/store.js";
import type { ConsoleState, ObjectiveGeometry, ObjectiveRecord } from "../../../core/client/src/integration/types.js";
import { MobileShell } from "../../../core/client/src/chrome/mobile/mobile-shell.js";
import { setMobileDestination, takeMobileConversationDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { DesktopFlowPopup } from "../../../core/client/src/app/desktop-flow-popup.js";
import { DesktopRoomUnread } from "../../../core/client/src/app/desktop-room-unread.js";
import { DesktopSidePanel } from "../../../core/client/src/app/desktop-side-panel.js";
import { ObjectiveBodyPool, type ObjectiveBodyConfig } from "../../../core/client/src/chrome/pane/objective-body-pool.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { resolveConsoleLanguage } from "../../updates/client/whatsnew-i18n.js";
import { focusConversationObjective } from "../../objectives/client/commanders/commander-navigation.js";
import { setConversationObjectiveRename } from "./conversation/conversation-slots.js";
import type { ObjectiveRecordsDesktopProps } from "./workbench-desktop.js";

const DEFAULT_SHELL_WIDTH = 560;
const DEFAULT_SHELL_HEIGHT = 360;

type DesktopComponent = ComponentType<ObjectiveRecordsDesktopProps>;
let desktopPromise: Promise<DesktopComponent> | null = null;
let loadedDesktopComponent: DesktopComponent | null = null;

/** 데스크톱·와이드 배치에서만 사이드바·대화 셸·오른쪽 레일 청크를 선로드한다(모바일 compact 초기 청크 제외). */
export function preloadObjectiveRecordsDesktop(): Promise<DesktopComponent> {
  if (loadedDesktopComponent) return Promise.resolve(loadedDesktopComponent);
  desktopPromise ??= import("./workbench-desktop.js")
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
  const machines = useFleetMachines();
  const registry = useFeatureRegistry();
  const mobile = useViewMode().effective === "mobile";
  const displaySettings = useDeviceDisplaySettingsStore();
  const language = resolveConsoleLanguage(displaySettings.state?.language ?? "auto");
  const [mutationError, setMutationError] = useState<{ readonly retry: () => void } | null>(null);

  const handleRename = useCallback((objectiveId: string, title: string) => {
    const server = machineOfObjective(objectiveId);
    const refresh = async (): Promise<void> => {
      if (server) hydrateServerObjectiveRecords(server, await fetchObjectiveRecords(null, undefined, server));
    };
    const attempt = () => {
      void renameObjective(objectiveId, title, undefined, server).then(refresh)
        .then(() => setMutationError(null))
        .catch(() => {
          void refresh().finally(() => setMutationError({ retry: attempt }));
        });
    };
    attempt();
  }, []);

  useEffect(() => setConversationObjectiveRename(handleRename), [handleRename]);

  const handleClose = useCallback((objectiveId: string) => {
    void archiveObjectiveFromUi(objectiveId, machineOfObjective(objectiveId)).then((outcome) => { if (outcome) onArchived(outcome); });
  }, [onArchived]);

  const defaultBodyConfig = useCallback((objectiveRecord: ObjectiveRecord, own: ConsoleState): ObjectiveBodyConfig => ({
    active: own.activeObjectiveId === objectiveRecord.id,
    geometry: ensurePluginGeometry(objectiveRecord),
    objectiveRecord,
    runtimeState: pluginRuntimeState(own.objectiveRecordRuntime, own.objectiveRecordRuntimeHydration, objectiveRecord.id),
    bodyLive: false,
    theme: own.activeTheme,
    language,
    zoom: 1,
    onActivate: () => setActiveObjective(objectiveRecord.id),
    onClose: () => handleClose(objectiveRecord.id),
    onGeometryChange: () => {},
    onRequestCompanions: () => {},
    companionsOpen: false,
    hiddenCompanionPanelIds: [],
    onSetCompanionPanelVisible: () => {},
  }), [handleClose, language]);

  return (
    <ObjectiveBodyPool
      releaseParkedBodies={!mobile}
      objectiveRecordKinds={registry.objectiveRecordKinds}
      defaultConfig={defaultBodyConfig}
    >
      {machines.map((machine) => <MachineScope key={machine.id} machine={machine}><PendingObjectiveFocus mobile={mobile} /></MachineScope>)}
      {mobile
        ? <MobileShell theme={state.activeTheme} language={language} onCloseObjective={handleClose} />
        : <DesktopShell aliasEditor={aliasEditor} language={language} deletionToast={deletionToast} mutationError={mutationError} onClose={handleClose} />}
      {mobile ? null : <><DesktopSidePanel /><DesktopFlowPopup /><DesktopRoomUnread /></>}
    </ObjectiveBodyPool>
  );
}

/** 검색·알림 등에서 들어온 일회성 이동 요청을 그 목표의 머신에서 처리한다. */
function PendingObjectiveFocus({ mobile }: { readonly mobile: boolean }): null {
  const { objectiveRecords, pendingObjectiveFocus: objectiveId } = useConsoleState();
  useEffect(() => {
    if (objectiveId === null) return;
    if (objectiveRecords.some((candidate) => candidate.id === objectiveId)) {
      if (mobile) {
        // 플러그인 화면(목표 상세 등)에서 세션 행을 눌러 온 요청이면 그 화면 대신 Objective이 서야 한다.
        // 대화 탭으로 착지하라는 요청(`mobile.conversationPane`)이 이 대화에 걸려 있으면 그 정보 화면이 선다.
        setMobileDestination(takeMobileConversationDestination(objectiveId));
        const url = new URL(window.location.href);
        // Objective끼리의 이동은 history를 늘리지 않는다 — 뒤로는 홈(대화 목록)이 받는다(S-51).
        if (url.searchParams.get("op") !== objectiveId) {
          url.searchParams.set("op", objectiveId);
          window.history.replaceState({ ...window.history.state, fleetMobileObjective: true }, "", url);
        }
        window.dispatchEvent(new Event("popstate"));
      } else {
        focusConversationObjective(objectiveId);
      }
    }
    consumeObjectiveFocus();
  }, [objectiveRecords, objectiveId, mobile]);
  return null;
}

function ensurePluginGeometry(_objectiveRecord: ObjectiveRecord): ObjectiveGeometry {
  return { x: 0, y: 0, width: DEFAULT_SHELL_WIDTH, height: DEFAULT_SHELL_HEIGHT, zIndex: 0 };
}
