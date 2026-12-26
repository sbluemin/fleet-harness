import { getViewedTheaterId, useViewedTheaterId } from "../integration/viewed-theater.js";
import { ConsoleAdmiralHost } from "./console-admiral.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { takeKeyboardShortcutsReturnFocus } from "../integration/shortcuts.js";
import { fetchObjectiveRecords, restoreDeletion, type DeferredDeletionReceipt } from "../integration/api.js";
import { afterBootLane, bootLanePending, openBootLane, startBootSnapshots } from "../integration/boot-schedule.js";
import { CommissioningOverlay } from "../chrome/components/commissioning-overlay.js";
import { KeyboardShortcutsDialog, isKeyboardShortcutsModalOpen } from "../chrome/components/keyboard-shortcuts-dialog.js";
import { isShortcutRecording } from "../integration/shortcut-bindings.js";
import { ObjectiveSearch } from "../chrome/components/objective-search.js";
import { ReconnectButton } from "../chrome/components/reconnect-button.js";
import { Toast, ToastHost } from "../chrome/components/toast.js";
import { UpdateCurtain } from "../../../../features/updates/client/update-curtain.js";
import { appendPendingUndo, archiveUndo, deletionUndo, latestPendingUndo, undoCountdownSeconds, type PendingUndo } from "../integration/deletion-undo.js";
import { openConsoleArchive, useSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { openCommandBoard, toggleCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import type { ArchiveOutcome } from "../integration/objective-actions.js";
import { ApiError, undoObjectiveArchive } from "../../../../features/execution/client/objective-records.js";
import { WhatsNewModal } from "../../../../features/updates/client/whatsnew-modal.js";
import { FleetAtAGlanceHost } from "../../../../features/onboarding/client/fleet-at-a-glance.js";
import { FeatureCardsHost } from "../../../../features/onboarding/client/feature-cards.js";
import { FloatingWidgetLayer } from "../integration/floating-widget-layer.js";
import { PersistentPluginComponents } from "../integration/persistent-components.js";
import { ComputerScreenShareProvider } from "../../../../features/computer-use/client/computer-screen-share.js";
import { BrowserColumnHost } from "../../../../features/browser/client/browser-column.js";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import type { ManagedConsoleControls } from "../../../../slots/index.js";
import { ApprovalHost } from "../../../../features/execution/client/approval/panel.js";
import { bindExpandedSurfaceCloseNotifier, closeExpandedSurfacesOf, getExpandedSurfaceState, openExpandedSurface } from "../chrome/expanded-surface/store.js";
import { applyExternalExperiments, getGlobalSettingsStoreState, loadGlobalSettings, setGlobalSettingsField, subscribe as subscribeGlobalSettings, useDeviceDisplaySettingsStore, useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { useUpdateProgress } from "../../../../features/updates/client/update-progress-store.js";
import { installConsoleGlobalShortcuts, resolvePanelShortcutOutcome } from "../integration/global-shortcuts.js";
import { useConsoleState } from "../hooks/use-store.js";
import { createHostCapabilities } from "../integration/feature-capabilities.js";
import { bindConsoleNavigate, notifyConsoleLocationChanged } from "../integration/console-location.js";
import type { PaletteSearchPanel } from "../integration/objective-search.js";
import { isDesktopPaletteRailBinding, isSearchOnlyEntry, useDesktopRailEntries, useRailEntries } from "../chrome/pane/pane-registry.js";
import { useFeatureRegistry, useExpandedSurfaceDescriptors } from "../integration/feature-registry.js";
import { SettingsRouteAdapter } from "../../../../features/settings/client/settings-route-adapter.js";
import { syncSettingsSearchPlugins } from "../../../../features/settings/client/settings-pane.js";
import { commodoreAliasEditor } from "../integration/commodore-identity.js";
import { ObjectiveRecords } from "../../../../features/workspace/client/objective-records.js";
import { CommodoreDeletionHost } from "../integration/commodore-deletion.js";
import { CommodoreDeleteModal } from "../../../../features/commodore/client/commodore-delete-modal.js";
import { CommodoreCreateModal } from "../../../../features/commodore/client/commodore-create-modal.js";
import { requestTaskforceCreate } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { SettingsModalHost } from "../../../../features/settings/client/settings-modal.js";
import { TheaterInboxHost } from "../integration/theater-inbox.js";
import { refreshObserverStatus, subscribeServerConsoleChannel } from "../integration/objective-records-sse.js";
import {
  closeKeyboardShortcuts,
  closeObjectiveSearch,
  getServerConsoleState,
  getState,
  hydrateInitialObjectiveRecords,
  hydrateInitialServerObjectiveRecords,
  hydrateObjectiveRecords,
  hydrateServerObjectiveRecords,
  openObjectiveSearch,
  resolveOnboardingOnBootstrap,
  setObjectiveRecordsViewActive,
} from "../integration/store.js";
import { commodoreListLoaded, refreshCommodoreList, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { theaterLabelOf } from "../../../../features/commodore/client/theater-owner.js";
import { resolveConsoleLanguage } from "../../../../features/updates/client/whatsnew-i18n.js";
import { setDeviceLocale } from "../i18n/index.js";
import { abortReleaseNotesFetch, requestReleaseNotes } from "../../../../features/updates/client/whatsnew.js";
import { subscribeObjectiveActivityTracking } from "../../../../features/workspace/client/sidebar/objective-records-side-bar-store.js";
import { MobileFrame, MobileRouteStage } from "../chrome/mobile/mobile-frame.js";
import { MobileArchiveOutcomeContext } from "../chrome/mobile/mobile-commander-actions.js";
import { setMobileDestination } from "../chrome/mobile/mobile-store.js";
import { MobileActionToast, recallArchivedTitle } from "../chrome/mobile/mobile-toast.js";
import { MOBILE_QUIET_MS, MobileConnectionBand, useActiveSince, useHeldFor, useTappedSince } from "../chrome/mobile/mobile-connection-band.js";
import { MobileSettingsPage } from "../chrome/mobile/mobile-settings-page.js";
import { getViewModeSnapshot, useViewMode } from "../integration/view-mode-store.js";
import { useConsoleLocale, useT, type CoreMessageKey } from "../i18n/index.js";
import { resolveReleaseNotesLocale } from "../../../../features/updates/client/whatsnew-i18n.js";
import { DEFAULT_AVATAR_FUZZ } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { setAvatarFuzzSetting } from "../../../../features/workspace/client/components/mongle-3d-renderer.js";
import { observeStateMotion } from "../integration/state-motion.js";
import { useManagedServer } from "../runtime/managed-server.js";
import {
  isCompanionPairedWithAdmiral,
  markCompanionPairedWithAdmiral,
  setCompanionEnableFailure,
} from "../runtime/companion-admiral-pairing.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime, useOptionalScreenSlots, useOptionalSlotValue } from "../runtime/screen-context.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";

// 서버는 부팅 시 update 체크를 fire-and-forget으로 시작하므로, 첫 방문이 SSE 연결보다
// 빠르면 GNB 배지가 누락될 수 있다. 짧은 지연 후 status를 1회만 재조회해 cold-start를 보정한다(폴링 아님).
const UPDATE_STATUS_RECHECK_DELAY_MS = 6_000;
const UNDO_WINDOW_MS = 8_000;
const UNDO_NOTICE_AUTO_DISMISS_MS = 8_000;

/**
 * 공용 화면이 `shell.routeBase` 아래에서 여는 모든 라우트 경로(계약 6절).
 * 앱 출처의 릴레이(`/s`, `/s/...`)·API(`/api/...`)·번들(`/assets/...`) 접두와 겹치지 않음을
 * 시험이 이 상수에서 직접 검사한다.
 */
export const SCREEN_ROUTE_PATHS = {
  root: "/",
  objectives: "/objectives",
  settings: "/settings",
} as const;

export const ALL_SCREEN_ROUTE_PATHS: readonly string[] = Object.values(SCREEN_ROUTE_PATHS);

export interface AppProps {
  readonly managed?: ManagedConsoleControls | null;
  readonly connectionId?: string | null;
  /** 멈춤 오버레이가 작업 영역을 덮고 있는 동안 단축키와 토스트를 억제한다(`design.md` 2.3절). */
  readonly stopOverlayOpen?: boolean;
}

export function App({ managed, connectionId, stopOverlayOpen }: AppProps = {}) {
  const settings = useDeviceDisplaySettingsStore();
  const lightMotion = settings.state?.lightMotion === true;
  const lowerUnfocusedFrameRate = settings.state?.lowerUnfocusedFrameRate !== false;
  useEffect(() => observeStateMotion({ reduceMotion: lightMotion, lowerUnfocusedFrameRate }), [lightMotion, lowerUnfocusedFrameRate]);
  useEffect(() => {
    const root = document.documentElement;
    if (lightMotion) root.dataset.reduceMotion = "on";
    else delete root.dataset.reduceMotion;
    return () => { delete root.dataset.reduceMotion; };
  }, [lightMotion]);
  // 3D 아바타 솜결 강도 — 서버 설정이 바뀌면 공용 3D 렌더러에 즉시 반영한다.
  const avatarFuzz = settings.state?.avatarFuzz ?? DEFAULT_AVATAR_FUZZ;
  useEffect(() => {
    setAvatarFuzzSetting(avatarFuzz);
  }, [avatarFuzz]);
  // TaskForce 사령관 말풍선 컬러 — 기본은 꺼짐이고, 켜면 문서 뿌리에 실어 taskforce.css의 테두리 규칙을 켠다.
  const taskforceBubbleColor = settings.state?.taskforceBubbleColor === true;
  useEffect(() => {
    const root = document.documentElement;
    if (taskforceBubbleColor) root.dataset.taskforceBubbleColor = "on";
    else delete root.dataset.taskforceBubbleColor;
  }, [taskforceBubbleColor]);
  return <ConnectedApp managed={managed} connectionId={connectionId} stopOverlayOpen={stopOverlayOpen} />;
}

function ConnectedApp({ managed, connectionId, stopOverlayOpen = false }: AppProps) {
  useViewedTheaterId();
  const screenRuntime = useOptionalScreenRuntime();
  const serverAccess = screenRuntime?.serverAccess;
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  const activeServerKey = activeServer?.id ?? "__standalone__";
  const stopOverlayOpenRef = useRef(stopOverlayOpen);
  stopOverlayOpenRef.current = stopOverlayOpen;
  const state = useConsoleState();
  const updateProgress = useUpdateProgress(activeServer);
  const location = useLocation();
  const registry = useFeatureRegistry();
  const surfaceDescriptors = useExpandedSurfaceDescriptors();
  const globalSettings = useGlobalSettingsStore();
  const displaySettings = useDeviceDisplaySettingsStore();
  const slots = useOptionalScreenSlots();
  const companion = slots?.shell.companion ?? null;
  const companionEnabled = useOptionalSlotValue(companion?.enabled ?? null, false);
  const homeConnectionId = slots?.connections.home?.id ?? null;
  const homeServerStore = homeConnectionId !== null ? screenRuntime?.servers.get(homeConnectionId) ?? null : null;
  // 컴패니언은 시작할 때 고른 서버를 따른다. 고르지 않았으면 홈 서버다.
  const companionServerId = useOptionalSlotValue(companion?.serverId ?? null, null) ?? homeConnectionId;
  const companionFollowsHome = companionServerId === homeConnectionId;
  const companionServerStore = companionServerId !== null ? screenRuntime?.servers.get(companionServerId) ?? null : null;
  const subscribeCompanionSettings = useCallback(
    (listener: () => void) => (companionServerStore ? subscribeGlobalSettings(listener, companionServerStore) : () => undefined),
    [companionServerStore],
  );
  const readCompanionSettings = useCallback(
    () => (companionServerStore ? getGlobalSettingsStoreState(companionServerStore) : null),
    [companionServerStore],
  );
  const companionServerSettings = useSyncExternalStore(subscribeCompanionSettings, readCompanionSettings, readCompanionSettings);
  const activeConnectionId = connectionId ?? activeServer?.id ?? null;
  const isActiveHomeServer = homeConnectionId === null || activeConnectionId === null || activeConnectionId === homeConnectionId;
  // 홈 서버를 아직 모르면 보고 있는 원격 서버의 설정을 홈 설정으로 여기지 않는다.
  const activeStandsForHome = isActiveHomeServer && (activeServer === null || activeServer.connection.kind === "home");
  const companionSettings = companionServerStore ? companionServerSettings : companionFollowsHome && activeStandsForHome ? globalSettings : null;
  const companionExperiments = companionSettings?.state?.experiments ?? null;
  const companionExperimentsSaving = companionSettings?.savingFields.has("experiments") === true;
  const prevCompanionEnabledRef = useRef<boolean>(companionEnabled);
  /** 사람이 방금 컴패니언을 켰다. 따르는 서버의 설정을 읽을 때까지 기다린다. */
  const companionTurnedOnRef = useRef<boolean>(false);
  const companionServerIdRef = useRef(companionServerId);
  companionServerIdRef.current = companionServerId;
  /** 지금 함께 켜는 중인 서버. 그 사이 시작 서버가 바뀌면 옛 서버의 결과로 컴패니언을 끄지 않는다. */
  const syncingCompanionServerRef = useRef<string | null | undefined>(undefined);
  const companionEnabledRef = useRef<boolean>(companionEnabled);
  companionEnabledRef.current = companionEnabled;

  // 숨긴 창에서도 따르는 서버의 더 월드 변경과 구버전 서버의 제독 사용 가능 여부를 반영한다.
  useEffect(() => {
    const targetStore = companionServerStore ?? (companionFollowsHome && isActiveHomeServer ? activeServer : null);
    if (!targetStore) return;
    return subscribeServerConsoleChannel(targetStore, "settings:experiments", (raw) => {
      try {
        const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as { readonly experiments?: unknown } | null;
        if (!parsed || typeof parsed !== "object") return;
        const next = applyExternalExperiments(parsed.experiments, targetStore);
        if (!getGlobalSettingsStoreState(targetStore).state) {
          void loadGlobalSettings(undefined, targetStore);
        }
        const paired = isCompanionPairedWithAdmiral(companionServerId);
        const missing = (!next.theWorld && (paired || companionFollowsHome)) || (!next.admiral && paired);
        if (missing && companion && companionEnabledRef.current && syncingCompanionServerRef.current !== companionServerId) {
          companionTurnedOnRef.current = false;
          companion.setEnabled(false);
        }
      } catch {
        // 잘못된 SSE 프레임 무시
      }
    });
  }, [activeServer, companion, companionFollowsHome, companionServerId, companionServerStore, isActiveHomeServer]);

  useEffect(() => {
    const targetStore = homeServerStore ?? (isActiveHomeServer ? activeServer : null);
    if (!targetStore) return;
    // P3(고칠 것 8): 외부 PUT /api/v1/settings/global 언어 변경도 숨긴 데스크톱 메인 창이 즉시 수신해
    // ScreenAppearanceBridge -> shell.setLocale -> macOS 앱/트레이·열린 컴패니언 메뉴까지 단일 동기화한다.
    return subscribeServerConsoleChannel(targetStore, "settings:language", (raw) => {
      try {
        const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as { readonly language?: unknown } | null;
        const nextLang = parsed?.language;
        if (nextLang !== "auto" && nextLang !== "en" && nextLang !== "ko") return;
        setDeviceLocale(resolveConsoleLanguage(nextLang));
        void loadGlobalSettings(undefined, targetStore);
      } catch {
        // 잘못된 SSE 프레임 무시
      }
    });
  }, [activeServer, homeServerStore, isActiveHomeServer]);

  // 다른 서버를 보고 있으면 컴패니언이 따르는 서버의 설정을 읽는 쪽이 없다. 직접 한 번 읽는다.
  const companionServerStatus = useOptionalSlotValue(companionServerStore?.connection.status ?? null, null);
  const companionSettingsUnread = companionServerStore !== null && companionServerSettings?.state === null;
  useEffect(() => {
    if (!companion || !companionServerStore || !companionSettingsUnread || activeServer === companionServerStore) return;
    if (companionServerStatus !== "open" && companionServerStatus !== "reconnecting") return;
    void loadGlobalSettings(undefined, companionServerStore);
  }, [activeServer, companion, companionServerStatus, companionServerStore, companionSettingsUnread]);

  // 컴패니언을 직접 켜거나 새 원격 서버를 처음 따르면 더 월드만 함께 켠다.
  // 이전에 끈 더 월드는 그대로 둔다. 구서버에서 제독을 쓸 수 없으면 업데이트를 안내한다.
  useEffect(() => {
    const prevEnabled = prevCompanionEnabledRef.current;
    prevCompanionEnabledRef.current = companionEnabled;
    if (!companion) return;
    if (!companionEnabled) {
      companionTurnedOnRef.current = false;
      return;
    }
    if (!prevEnabled) companionTurnedOnRef.current = true;
    if (companionExperiments === null) return;
    if (!companionExperiments.admiral && !companionExperimentsSaving) {
      setCompanionEnableFailure({ serverId: companionServerId, reason: "outdated" });
      companion.setEnabled(false);
      return;
    }
    if (companionExperiments.theWorld) {
      companionTurnedOnRef.current = false;
      if (!companionExperimentsSaving) {
        markCompanionPairedWithAdmiral(companionServerId);
        setCompanionEnableFailure(null);
      }
      return;
    }
    if (syncingCompanionServerRef.current === companionServerId) return;

    const turnedOn = companionTurnedOnRef.current;
    companionTurnedOnRef.current = false;
    const turnedOffByPerson = isCompanionPairedWithAdmiral(companionServerId) || companionFollowsHome;
    if (!turnedOn && turnedOffByPerson) {
      companion.setEnabled(false);
      return;
    }
    syncingCompanionServerRef.current = companionServerId;
    const finish = (ok: boolean): void => {
      if (syncingCompanionServerRef.current === companionServerId) syncingCompanionServerRef.current = undefined;
      if (companionServerIdRef.current !== companionServerId) return;
      const saved = getGlobalSettingsStoreState(companionServerStore ?? undefined).state?.experiments;
      if (saved?.theWorld && saved.admiral) return;
      setCompanionEnableFailure({ serverId: companionServerId, reason: ok ? "outdated" : "save-failed" });
      companion.setEnabled(false);
    };
    void setGlobalSettingsField(
      "experiments",
      { ...companionExperiments, theWorld: true },
      companionServerStore ?? undefined,
    ).then(finish, () => finish(false));
  }, [companion, companionEnabled, companionExperiments, companionExperimentsSaving, companionFollowsHome, companionServerId, companionServerStore]);
  const [undoServerKey, setUndoServerKey] = useState(activeServerKey);
  const [pendingUndos, setPendingUndos] = useState<readonly PendingUndo[]>([]);
  const [undoClock, setUndoClock] = useState(Date.now());
  // 보관·되돌리기가 거절됐을 때의 짧은 안내 — 조용히 삼키지 않는다.
  const [undoNotice, setUndoNotice] = useState<{ readonly key: CoreMessageKey; readonly nonce: number } | null>(null);
  const pendingUndosRef = useRef(pendingUndos);
  const undoInFlightRef = useRef(false);
  if (undoServerKey !== activeServerKey) {
    setUndoServerKey(activeServerKey);
    if (pendingUndos.length > 0) setPendingUndos([]);
    if (undoNotice !== null) setUndoNotice(null);
    pendingUndosRef.current = [];
    undoInFlightRef.current = false;
  } else {
    pendingUndosRef.current = pendingUndos;
  }
  const sameUndoServer = undoServerKey === activeServerKey;
  const activeUndo = sameUndoServer ? latestPendingUndo(pendingUndos, undoClock) : null;
  const visibleUndoNotice = sameUndoServer ? undoNotice : null;
  const t = useT();
  const consoleLocale = useConsoleLocale();
  const releaseNotesLocale = resolveReleaseNotesLocale(displaySettings.state?.language ?? "auto");
  const connectionLostTime = state.connectionLostAt === null
    ? ""
    : new Date(state.connectionLostAt).toLocaleTimeString(consoleLocale);

  useEffect(() => {
    document.documentElement.lang = consoleLocale;
  }, [consoleLocale]);

  const pathname = location.pathname;
  const objectiveRecordsViewVisible = pathname.startsWith("/objectives");
  const mobileLayout = useViewMode().effective === "mobile";
  const desktopObjectiveRecordsVisible = !mobileLayout && objectiveRecordsViewVisible;
  const activeServerManaged = useManagedServer(activeServer);
  const activeServerLabel = useOptionalSlotValue(activeServer?.connection.label ?? null, null);
  const connectionDropped = state.connection !== "live" && state.connectionLostAt !== null && (!updateProgress.watching || updateProgress.minimized);
  const managedRestartingBanner = activeServerManaged.isManaged
    && activeServerManaged.displayState === "restarting"
    && connectionDropped;
  const restartingConsoleLabel = activeServerLabel?.trim() || state.consoleName.trim() || t("chrome.consoles.thisComputer");
  const linkDown = (activeServerManaged.displayState == null || activeServerManaged.displayState === "running") && connectionDropped;
  const mobileLinkLostAt = mobileLayout && linkDown ? state.connectionLostAt : null;
  const mobileLinkBandHeld = useHeldFor(mobileLinkLostAt, MOBILE_QUIET_MS);
  const mobileLinkBandTapped = useTappedSince(mobileLinkLostAt, activeServerKey);
  const mobileLinkBandDue = mobileLinkBandHeld || mobileLinkBandTapped;
  const runtimeDegraded = state.connection === "live" && state.objectiveRecordRuntimeHydration === "degraded" && (!updateProgress.watching || updateProgress.minimized);
  const runtimeDegradedDue = useHeldFor(useActiveSince(runtimeDegraded, activeServerKey), MOBILE_QUIET_MS);

  useEffect(() => {
    document.documentElement.dataset.viewMode = mobileLayout ? "mobile" : "desktop";
  }, [mobileLayout]);

  const navigate = useNavigate();
  // 플러그인과 코어 비-React 코드가 주소를 바꾸는 유일한 창구에 라우터를 맡긴다 —
  // history를 직접 밀면 popstate가 안 나서 라우터가 이동을 놓친다.
  useEffect(() => bindConsoleNavigate((to, options) => navigate(to, { replace: options?.replace === true })), [navigate]);
  useEffect(() => { notifyConsoleLocationChanged(); }, [location]);
  // 전역 단축키는 밴드의 패널 토글과 같은 계약을 따른다 — 사이드바·rail은 /objectives에만 마운트되므로
  // 다른 경로에서 누르면 조작할 표면이 없다. ref로 읽어 리스너 재설치 없이 최신 경로를 본다.
  const objectiveRecordsViewVisibleRef = useRef(objectiveRecordsViewVisible);
  objectiveRecordsViewVisibleRef.current = objectiveRecordsViewVisible;
  // 팔레트의 "Open panel"과 패널 검색 목록 — RightRail과 같은 레지스트리를 읽어 같은 순서로 선다.
  // 이름은 엔트리가, 검색은 그 엔트리가 세우는 페인들이 말한다. 한 엔트리에 검색을 가진 페인이
  // 여럿이면 결과를 한 그룹으로 합친다 — 팔레트가 보는 단위는 여전히 "무엇을 여는가"다.
  const railBindings = useDesktopRailEntries();
  const paletteBindings = useRailEntries();
  // 설정 검색 공급자는 React 밖에서 불린다 — 플러그인 섹션 스냅샷을 여기서 실어 준다.
  useEffect(() => { syncSettingsSearchPlugins(registry.providers); }, [registry.providers]);
  const paletteRailPanels = useMemo<readonly PaletteSearchPanel[]>(
    () => paletteBindings
      // 페인을 세우지 않는 엔트리도 찾을 것을 가질 수 있다 — 확대 표면을 여는 기여가 그렇다.
      // 모바일 전용 패널(사령관·목표 등 `mobile.desktop === false`)은 검색 전용이 아닌 한 데스크톱 팔레트에서 뺀다.
      .filter(isDesktopPaletteRailBinding)
      .map((binding) => {
        const providers = [
          ...binding.panes.flatMap((pane) => pane.search === undefined ? [] : [pane.search]),
          ...(binding.entry.search === undefined ? [] : [binding.entry.search]),
        ];
        return {
          id: binding.entry.id,
          searchOnly: isSearchOnlyEntry(binding),
          fileReferences: binding.entry.handles?.openFile !== undefined,
          icon: binding.entry.icon,
          title: binding.entry.title,
          ...(binding.entry.surfaceId === undefined ? {} : { surfaceId: binding.entry.surfaceId }),
          ...(providers.length === 0
            ? {}
            : {
              search: async (request) => {
                const batches = await Promise.all(providers.map((provider) => provider(request)));
                return batches.flat();
              },
            }),
        };
      }),
    [paletteBindings],
  );

  // 확대 표면의 닫힘 통보는 콘솔 수명에 묶는다. 표면 레이어는 /objectives 라우트에만
  // 서지만 스토어와 surfaces 능력은 어느 화면에서든 살아 있다 — 레이어에 묶어 두면
  // 설정 화면에서 닫힌 페인의 onClose가 조용히 건너뛰어지고, 플러그인은 자기가 아직
  // 열려 있다고 믿은 채로 남는다.
  useEffect(() => {
    bindExpandedSurfaceCloseNotifier((closed) => {
      surfaceDescriptors.get(closed.surfaceId)?.onClose?.(closed);
    });
    return () => bindExpandedSurfaceCloseNotifier(() => undefined);
  }, [surfaceDescriptors]);

  // 플러그인 설치는 레일 목록을 부를 때마다 읽는다 — 대화 중심 화면의 탭(사령관·Theater 칸)이 서고 걷힐 때마다 레일 목록이
  // 바뀌는데, 그때마다 모든 플러그인을 다시 설치하면 플러그인이 쥔 상태(사령관 기록·상태)가 비워진다.
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, "open");
  const serverBootAllowed = activeServer === null || activeServerStatus === "open" || activeServerStatus === "reconnecting";

  const railBindingsRef = useRef(railBindings);
  railBindingsRef.current = railBindings;
  useEffect(() => {
    let cancelled = false;
    const cleanups: Array<() => void> = [];
    // 플러그인 설치가 여는 조회는 목록을 그리는 데 필요 없다. 데스크톱에서는 ready를 보낸 뒤에 세운다.
    const install = (): void => {
      if (cancelled) return;
      const capabilities = createHostCapabilities(() => {
        const originServer = activeServerRef.current;
        void fetchObjectiveRecords(null, undefined, originServer).then((records) => {
          if (originServer) hydrateServerObjectiveRecords(originServer, records);
          else hydrateObjectiveRecords(records);
        }).catch(() => {});
      }, { railBindings: () => railBindingsRef.current, commodore: registry.commodore, servers: serverAccess });
      cleanups.push(registry.install(capabilities));
    };
    if (bootLanePending()) void afterBootLane().then(install);
    else install();
    return () => {
      cancelled = true;
      for (const cleanup of cleanups) cleanup();
    };
  }, [registry.providers, serverAccess]);

  useEffect(() => {
    setObjectiveRecordsViewActive(objectiveRecordsViewVisible);
  }, [objectiveRecordsViewVisible]);

  useEffect(() => subscribeObjectiveActivityTracking(), []);

  useEffect(() => {
    if (!serverBootAllowed) return undefined;
    // 부팅이 설정·매니페스트와 함께 시작한 약속이다. 여기서 다시 열면 같은 목록을 두 번 받는다.
    // 늦은 HTTP 응답이 전환 뒤 다른 서버 버킷에 섞이지 않도록 요청 시점의 서버(`bootServer`) 버킷에만 명시적으로 수화한다.
    let cancelled = false;
    const bootServer = activeServer;
    const snapshots = startBootSnapshots(bootServer);
    // 온보딩·부트스트랩 판정은 사령관 목록과 전역 설정이 모두 닿은 뒤(실패 포함)에 1회 확정한다.
    // 어느 쪽이 먼저 끝나더라도 `state.bootstrapped`가 false에 갇히지 않도록 두 스토어를 모두 구독한다.
    let onboardingResolved = false;
    const tryResolveOnboarding = () => {
      if (onboardingResolved || cancelled) return;
      if (bootServer && activeServerRef.current !== bootServer) return;
      if (!commodoreListLoaded() || getGlobalSettingsStoreState().loadStatus === "pending") return;
      resolveOnboardingOnBootstrap(bootServer);
      const bucketState = bootServer ? getServerConsoleState(bootServer) : getState();
      if (bucketState.bootstrapped) {
        onboardingResolved = true;
        offCommodoreOnboarding();
        offSettingsOnboarding();
      }
    };
    const offCommodoreOnboarding = subscribeCommodoreList(tryResolveOnboarding);
    const offSettingsOnboarding = subscribeGlobalSettings(tryResolveOnboarding);
    if (!commodoreListLoaded()) {
      void refreshCommodoreList().catch(() => {}).then(tryResolveOnboarding);
    }
    tryResolveOnboarding();
    // 부팅 스냅숏은 서버당 최초 1회만 수화한다 — 복귀 전환 때 t=0 스냅숏이 실시간 SSE 변경을 덮어쓰지 않게 막는다.
    if (!snapshots.objectiveRecordsHydrated) {
      void snapshots.objectiveRecords.then((objectiveRecords) => {
        if (snapshots.objectiveRecordsHydrated) return;
        if (bootServer) {
          snapshots.objectiveRecordsHydrated = true;
          hydrateInitialServerObjectiveRecords(bootServer, objectiveRecords);
        } else if (!cancelled) {
          snapshots.objectiveRecordsHydrated = true;
          hydrateInitialObjectiveRecords(objectiveRecords);
        }
      }).catch(() => {
        if (!cancelled) openBootLane();
      });
    }
    refreshObserverStatus(bootServer);
    // cold-start 보정: 서버 백그라운드 refresh 완료를 기다렸다가 한 번 더 읽어 배지를 채운다.
    const recheckTimer = window.setTimeout(() => {
      if (!bootServer || (activeServerRef.current === bootServer && isServerBootAuthorized(bootServer))) refreshObserverStatus(bootServer);
    }, UPDATE_STATUS_RECHECK_DELAY_MS);
    return () => {
      cancelled = true;
      offCommodoreOnboarding();
      offSettingsOnboarding();
      window.clearTimeout(recheckTimer);
    };
  }, [activeServer, serverBootAllowed]);

  useEffect(() => {
    if (!serverBootAllowed) return undefined;
    void requestReleaseNotes({ locale: releaseNotesLocale });
    return abortReleaseNotesFetch;
  }, [activeServer, releaseNotesLocale, serverBootAllowed]);

  const shortcutsReturnFocusRef = useRef<HTMLElement | null>(null);

  // 단축키 다이얼로그가 열리는 시점의 포커스 요소를 캡처해 닫힐 때 복원한다(Help 메뉴 trigger 복원과 등가).
  // 다이얼로그 자체의 focus effect(passive)보다 먼저 돌도록 layout effect로 캡처한다.
  useLayoutEffect(() => {
    if (!state.keyboardShortcutsOpen) return;
    // 팔레트처럼 자신이 닫히며 여는 표면은 opener를 채널로 넘긴다 — 그 경우 activeElement는 이미 제거 중이다.
    // 캡처는 다이얼로그의 focus effect보다 선행해야 하므로 layout effect로 남긴다.
    shortcutsReturnFocusRef.current = takeKeyboardShortcutsReturnFocus()
      ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }, [state.keyboardShortcutsOpen]);

  // 복원은 passive effect로 — 다이얼로그의 passive cleanup이 .console-shell inert를 걷어낸 뒤에 돌아야
  // 실브라우저에서 inert 조상 때문에 focus()가 무시되지 않는다(layout 단계에서는 아직 inert 상태).
  useEffect(() => {
    if (state.keyboardShortcutsOpen) return;
    const target = shortcutsReturnFocusRef.current;
    shortcutsReturnFocusRef.current = null;
    if (target?.isConnected) target.focus();
  }, [state.keyboardShortcutsOpen]);

  useEffect(() => {
    if (pendingUndos.length === 0) return;
    const updateClock = () => {
      const nextNow = Date.now();
      setUndoClock(nextNow);
      setPendingUndos((current) => {
        const next = current.filter((entry) => entry.expiresAt > nextNow);
        pendingUndosRef.current = next;
        return next;
      });
    };
    updateClock();
    const timer = window.setInterval(updateClock, 100);
    return () => window.clearInterval(timer);
  }, [pendingUndos.length]);

  useEffect(() => {
    if (!undoNotice) return;
    const timer = window.setTimeout(() => setUndoNotice(null), UNDO_NOTICE_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [undoNotice]);

  const enqueueUndo = useCallback((entry: PendingUndo) => {
    if (entry.expiresAt <= Date.now()) return;
    setUndoClock(Date.now());
    setPendingUndos((current) => {
      const next = appendPendingUndo(current, entry);
      pendingUndosRef.current = next;
      return next;
    });
  }, []);

  const dropUndo = useCallback((key: string) => {
    setPendingUndos((current) => {
      const next = current.filter((item) => item.key !== key);
      pendingUndosRef.current = next;
      return next;
    });
  }, []);

  const enqueueDeletion = useCallback((deletion: DeferredDeletionReceipt | null) => {
    if (deletion) enqueueUndo(deletionUndo(deletion));
  }, [enqueueUndo]);

  // 보관은 한 번에 끝난다 — 되돌리기 창은 토스트가 보이는 동안만이고, 그 뒤 복원은 보관함에서 한다.
  const enqueueArchive = useCallback((outcome: ArchiveOutcome) => {
    if (outcome.ok) enqueueUndo(archiveUndo(outcome.receipt, Date.now() + UNDO_WINDOW_MS));
    else setUndoNotice({ key: "chrome.toast.archiveFailed", nonce: Date.now() });
  }, [enqueueUndo]);

  const undoLastClose = useCallback(() => {
    if (undoInFlightRef.current) return;
    const entry = latestPendingUndo(pendingUndosRef.current, Date.now());
    if (!entry) return;
    undoInFlightRef.current = true;
    const originServer = activeServerRef.current;
    const request = entry.kind === "archive"
      ? undoObjectiveArchive({ targetId: entry.receipt.targetId, archiveId: entry.receipt.archiveId })
        .then(() => Promise.allSettled([fetchObjectiveRecords(null, undefined, originServer).then((records) => {
          if (originServer) hydrateServerObjectiveRecords(originServer, records);
          else hydrateObjectiveRecords(records);
        })]))
      : restoreDeletion(entry.deletion.deletionId, undefined, originServer)
        .then(() => Promise.allSettled([
          fetchObjectiveRecords(null, undefined, originServer).then((records) => {
            if (originServer) hydrateServerObjectiveRecords(originServer, records);
            else hydrateObjectiveRecords(records);
          }),
        ]));
    void request
      .then(() => {
        if (originServer && activeServerRef.current !== originServer) return;
        dropUndo(entry.key);
      })
      .catch((error: unknown) => {
        if (originServer && activeServerRef.current !== originServer) return;
        if (entry.kind === "archive") {
          // 다른 창에서 이미 복원·재보관·삭제됐다면 이 되돌리기는 더 이상 가리킬 것이 없다 — 사실대로 알리고 내린다.
          dropUndo(entry.key);
          const code = error instanceof ApiError ? error.message : "";
          setUndoNotice({ key: code === "archive_undo_conflict" || code === "unknown_objectiveRecord" ? "chrome.toast.archiveUndoStale" : "chrome.toast.archiveUndoFailed", nonce: Date.now() });
          return;
        }
        if (entry.expiresAt <= Date.now()) dropUndo(entry.key);
      })
      .finally(() => {
        if (!originServer || activeServerRef.current === originServer) {
          undoInFlightRef.current = false;
        }
      });
  }, [dropUndo]);

  const canUndoLastClose = useCallback(
    () => pendingUndosRef.current.some((entry) => entry.expiresAt > Date.now()),
    [],
  );

  const lastUndoKind = useCallback(
    () => latestPendingUndo(pendingUndosRef.current, Date.now())?.kind ?? null,
    [],
  );

  const resolvePanelShortcut = useCallback(() => resolvePanelShortcutOutcome({
    panelSurfacesReachable: getViewModeSnapshot().effective !== "mobile",
    objectiveRecordsViewVisible: objectiveRecordsViewVisibleRef.current,
  }), []);

  useEffect(() => {
    return installConsoleGlobalShortcuts({
      isBlocked: () => stopOverlayOpenRef.current,
      openObjectiveSearch,
      closeObjectiveSearch,
      getObjectiveSearchMode: () => getState().objectiveRecordSearchMode,
      toggleCommandBoard: () => {
        const outcome = resolvePanelShortcut();
        if (outcome === "suppress") return false;
        if (outcome === "reveal") {
          navigate("/objectives");
          return openCommandBoard();
        }
        return toggleCommandBoard();
      },
      openTaskforce: () => {
        if (!objectiveRecordsViewVisibleRef.current) navigate("/objectives");
        requestTaskforceCreate();
        return true;
      },
      toggleRailSurface: (entryId) => {
        const outcome = resolvePanelShortcut();
        const entry = railBindings.find((binding) => binding.entry.id === entryId)?.entry;
        if (outcome === "suppress" || entry === undefined) return false;
        if (getViewedTheaterId() === null) {
          // fleet 범위는 Theater 없이도 선다 — 아래 공통 activate 경로로 떨어진다.
          if (entry.scope !== "fleet" || entry.activate === undefined) return false;
        }
        if (outcome === "reveal") navigate("/objectives");
        if (entry.activate) {
          const capabilities = createHostCapabilities(undefined, { railBindings, servers: serverAccess });
          entry.activate({
            theaterId: getViewedTheaterId(),
            pathContext: { kind: "root", relPath: null, label: theaterLabelOf(null, getViewedTheaterId()) },
            api: capabilities.api,
            surfaces: capabilities.surfaces,
            rail: capabilities.rail,
            language: consoleLocale,
            theme: getState().activeTheme,
          });
          return true;
        }
        const surfaceId = entry.surfaceId;
        if (surfaceId === undefined) return false;
        if (outcome === "apply" && getExpandedSurfaceState().instances.some((instance) => instance.surfaceId === surfaceId)) closeExpandedSurfacesOf(surfaceId);
        else openExpandedSurface({ surfaceId });
        return true;
      },
      canUndoLastClose,
      undoLastClose,
    });
  }, [canUndoLastClose, consoleLocale, navigate, railBindings, registry.providers, resolvePanelShortcut, undoLastClose]);

  // 「더 월드」 포털 단축키(⌘⇧W / Ctrl+Shift+W). 실험 기능 꺼짐·모바일 배치에서는 비활성.
  useEffect(() => {
    if (mobileLayout) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!registry.theWorld.isEnabled()) return;
      if (isKeyboardShortcutsModalOpen() || isShortcutRecording(document)) return;
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.code !== "KeyW") return;
      if (document.querySelector('[aria-modal="true"]:not([hidden])')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) registry.theWorld.toggleShortcut();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mobileLayout, registry.theWorld]);

  const undoTitle = activeUndo === null
    ? ""
    : activeUndo.kind === "deletion"
      ? activeUndo.deletion.kind === "theater"
        ? (activeUndo.deletion.archivedObjectiveCount ?? 0) > 0
          ? t("chrome.toast.theaterForgottenWithArchived", { count: activeUndo.deletion.archivedObjectiveCount ?? 0 })
          : t("chrome.toast.theaterForgotten")
        : t("chrome.toast.objectiveRecordClosed")
      : activeUndo.receipt.objectiveIds.length > 1
        ? t("chrome.toast.objectiveRecordsArchived", { count: activeUndo.receipt.objectiveIds.length })
        : t("chrome.toast.objectiveRecordArchived");
  const mobileUndoText = activeUndo === null ? "" : activeUndo.kind === "archive" && activeUndo.receipt.objectiveIds.length <= 1
    ? (() => { const title = recallArchivedTitle(activeUndo.receipt.targetId); return title ? t("mobile.toast.archived", { title }) : undoTitle; })()
    : undoTitle;
  const deletionToast = (
    <>
      {mobileLayout ? (
        <MobileActionToast
          open={activeUndo !== null}
          text={mobileUndoText}
          actions={[
            { label: activeUndo?.kind === "archive" ? t("chrome.toast.archiveUndo") : t("chrome.toast.undo"), run: undoLastClose },
            ...(activeUndo?.kind === "archive" ? [{ label: t("chrome.toast.openArchive"), run: () => { setMobileDestination({ kind: "archive" }); navigate("/objectives", { replace: true }); } }] : []),
          ]}
        />
      ) : (
        <Toast
          open={activeUndo !== null}
          tone="undo"
          title={undoTitle}
          message={activeUndo ? t("chrome.toast.secondsRemaining", { count: undoCountdownSeconds(activeUndo, undoClock) }) : undefined}
          actionLabel={activeUndo?.kind === "archive" ? t("chrome.toast.archiveUndo") : t("chrome.toast.undo")}
          onAction={undoLastClose}
          secondaryActionLabel={activeUndo?.kind === "archive" ? t("chrome.toast.openArchive") : undefined}
          onSecondaryAction={activeUndo?.kind === "archive" ? openConsoleArchive : undefined}
          progress={activeUndo ? (activeUndo.expiresAt - undoClock) / UNDO_WINDOW_MS : undefined}
        />
      )}
      <Toast open={visibleUndoNotice !== null} tone="warn" title={visibleUndoNotice ? t(visibleUndoNotice.key) : ""} onDismiss={() => setUndoNotice(null)} />
    </>
  );

  const shellBars = (
    <div className="console-shell-bars">
      {managedRestartingBanner ? (
        <div className="console-link-banner console-link-banner--info" role="status" aria-live="polite">
          <span>{t("chrome.link.restartingManaged", { label: restartingConsoleLabel })}</span>
        </div>
      ) : linkDown && mobileLayout ? (
        mobileLinkBandDue ? <MobileConnectionBand failed={state.connection === "offline"}>{stopOverlayOpen ? null : <ReconnectButton />}</MobileConnectionBand> : null
      ) : linkDown ? (
        <div className="console-link-banner" role="status" aria-live="polite">
          <span>{t(state.connection === "offline" ? "chrome.link.offline" : "chrome.link.reconnecting")}. {t("chrome.link.bannerDetail", { time: connectionLostTime })}</span>
          {stopOverlayOpen ? null : <ReconnectButton />}
        </div>
      ) : null}
      {runtimeDegradedDue ? (
        <div className="console-link-banner" role="status" aria-live="polite">
          <span>{t("chrome.runtime.degraded")}</span>
        </div>
      ) : null}
    </div>
  );

  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const bindConsoleAreaRef = useCallback((node: HTMLDivElement | null) => {
    consoleAreaReleaseRef.current?.();
    consoleAreaReleaseRef.current = node ? bindConsoleAreaElement(node) : null;
  }, []);

  const consoleAreaPopupRootReleaseRef = useRef<(() => void) | null>(null);
  const bindConsoleAreaPopupRootRef = useCallback((node: HTMLDivElement | null) => {
    consoleAreaPopupRootReleaseRef.current?.();
    consoleAreaPopupRootReleaseRef.current = node ? bindConsoleAreaPopupRoot(node) : null;
  }, []);

  const theWorldActive = useSyncExternalStore(
    registry.theWorld.subscribeActive,
    registry.theWorld.isActive,
    registry.theWorld.isActive,
  );
  const settingsModalOpen = useSettingsModal().open;
  useEffect(() => {
    if (settingsModalOpen) {
      registry.theWorld.suspend?.();
    }
  }, [registry.theWorld, settingsModalOpen]);

  return (
    <ComputerScreenShareProvider managed={managed} connectionId={connectionId}>
      <div className="console-layout-frame">
        <div className="console-area" ref={bindConsoleAreaRef}>
          <div className={`console-shell${desktopObjectiveRecordsVisible ? " is-objective-records-view" : ""}`}>
            {/* 화면 없는 상주 기여 — 아무것도 그리지 않지만 콘솔 수명 동안 살아 있어야 한다. */}
            <PersistentPluginComponents />
            <ApprovalHost suppressPassivePopups={theWorldActive} />
            {!mobileLayout && <FloatingWidgetLayer />}
            {activeServer && <UpdateCurtain key={activeServer.id} store={activeServer} />}
            {mobileLayout ? null : shellBars}
            {(() => {
              const normalizedPath = pathname.replace(/\/+$/, "") || "/";
              const isSettingsRoute = normalizedPath === SCREEN_ROUTE_PATHS.settings;
              const isKnownMobileRoute = isSettingsRoute || normalizedPath === SCREEN_ROUTE_PATHS.objectives;
              const routeContent = (
                <main className="console-route-content">
                  {mobileLayout ? (
                    isKnownMobileRoute ? (
                      <MobileRouteStage
                        isSettings={isSettingsRoute}
                        activeServerKey={activeServerKey}
                        objectives={<ObjectiveRecords aliasEditor={commodoreAliasEditor} state={state} onArchived={enqueueArchive} deletionToast={null} />}
                        settings={<MobileSettingsPage key={`settings:${activeServerKey}`} />}
                      />
                    ) : (
                      <Navigate to={SCREEN_ROUTE_PATHS.objectives} replace />
                    )
                  ) : (
                    <Routes>
                      <Route path={SCREEN_ROUTE_PATHS.root} element={<Navigate to={SCREEN_ROUTE_PATHS.objectives} replace />} />
                      <Route path={SCREEN_ROUTE_PATHS.objectives} element={<ObjectiveRecords aliasEditor={commodoreAliasEditor} state={state} onArchived={enqueueArchive} deletionToast={stopOverlayOpen ? null : deletionToast} />} />
                      <Route path={SCREEN_ROUTE_PATHS.settings} element={<SettingsRouteAdapter />} />
                      <Route path="*" element={<Navigate to={SCREEN_ROUTE_PATHS.objectives} replace />} />
                    </Routes>
                  )}
                </main>
              );
              return mobileLayout ? (
                <MobileArchiveOutcomeContext.Provider value={enqueueArchive}>
                  <MobileFrame state={state} bands={shellBars}>{routeContent}</MobileFrame>
                </MobileArchiveOutcomeContext.Provider>
              ) : routeContent;
            })()}
            <ObjectiveSearch
              key={`search:${activeServerKey}`}
              state={state}
              railPanels={paletteRailPanels}
              plugins={registry.providers}
              theaterSections={registry.theaterInboxSections}
              onArchived={enqueueArchive}
              canUndoLastClose={canUndoLastClose}
              lastUndoKind={lastUndoKind}
              onUndoLastClose={undoLastClose}
            />
            {state.keyboardShortcutsOpen ? <KeyboardShortcutsDialog onClose={closeKeyboardShortcuts} /> : null}
            <CommodoreCreateModal />
            <CommodoreDeleteModal />
            <SettingsModalHost visible={desktopObjectiveRecordsVisible} mobile={mobileLayout} />
            <TheaterInboxHost key={`inbox:${activeServerKey}`} />
            <WhatsNewModal state={state} />
            {!mobileLayout && (
              <>
                <CommissioningOverlay state={state} />
                <ConsoleAdmiralHost />
                <FleetAtAGlanceHost />
                <FeatureCardsHost />
              </>
            )}
            {stopOverlayOpen ? null : (
              <ToastHost>
                <CommodoreDeletionHost key={`deletion:${activeServerKey}`} />
                {mobileLayout ? deletionToast : null}
              </ToastHost>
            )}
          </div>
          <div className="console-area-popup-root" ref={bindConsoleAreaPopupRootRef} />
        </div>
        <BrowserColumnHost />
      </div>
    </ComputerScreenShareProvider>
  );
}
