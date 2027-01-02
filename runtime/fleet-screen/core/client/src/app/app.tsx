import { WindowChatContext } from "./window-chat-context.js";
import { getViewedTheaterId, useViewedTheaterId } from "../integration/viewed-theater.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { takeKeyboardShortcutsReturnFocus } from "../integration/shortcuts.js";
import { fetchObjectiveRecords } from "../integration/api.js";
import { getConversationMachine } from "../runtime/conversation-machine.js";
import { getFleetMachines } from "../runtime/fleet.js";
import { useMachine } from "../runtime/machine-scope.js";
import { useShownMachineLabel } from "../runtime/machine-label.js";
import { CommissioningOverlay } from "../chrome/components/commissioning-overlay.js";
import { useStartOnboardingHost } from "../../../../features/onboarding/client/start/start-host.js";
import { StartOnboarding } from "../../../../features/onboarding/client/start/start-onboarding.js";
import { KeyboardShortcutsDialog, isKeyboardShortcutsModalOpen } from "../chrome/components/keyboard-shortcuts-dialog.js";
import { isShortcutRecording } from "../integration/shortcut-bindings.js";
import { ObjectiveSearch } from "../chrome/components/objective-search.js";
import { ReconnectButton } from "../chrome/components/reconnect-button.js";
import { ToastHost } from "../chrome/components/toast.js";
import { UpdateCurtain } from "../../../../features/updates/client/update-curtain.js";
import { UndoNoticeToast, UndoToast, useUndoLastClose, useUndoTitle } from "./undo-last-close.js";
import { openConsoleArchive, useSettingsModal } from "../../../../features/settings/client/settings-door.js";
import { openCommandBoard, toggleCommandBoard } from "../../../../features/flow/client/command-board-store.js";
import { WhatsNewModal } from "../../../../features/updates/client/whatsnew-modal.js";
import { FleetAtAGlanceHost } from "../../../../features/onboarding/client/fleet-at-a-glance.js";
import { FeatureCardsHost } from "../../../../features/onboarding/client/feature-cards.js";
import { FloatingWidgetLayer } from "../integration/floating-widget-layer.js";
import { PersistentPluginComponents } from "../integration/persistent-components.js";
import { ComputerScreenShareProvider } from "../../../../features/computer-use/client/computer-screen-share.js";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import type { ManagedConsoleControls } from "../../../../slots/index.js";
import { ApprovalHost } from "../../../../features/execution/client/approval/panel.js";
import { bindExpandedSurfaceCloseNotifier, closeExpandedSurfacesOf, getExpandedSurfaceState, openExpandedSurface } from "../chrome/expanded-surface/store.js";
import { applyExternalExperiments, applyExternalMotion, ensureDisplaySettingsLoaded, getDisplaySettingsOwnerServer, getGlobalSettingsStoreState, loadGlobalSettings, subscribe as subscribeGlobalSettings, useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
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
import { ObjectiveRecords } from "../../../../features/workbench/client/workbench.js";
import { CommodoreDeletionHost } from "../integration/commodore-deletion.js";
import { CommodoreDeleteModal } from "../../../../features/commodore/client/commodore-delete-modal.js";
import { CommodoreCreateModal } from "../../../../features/commodore/client/commodore-create-modal.js";
import { requestTaskforceCreate } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { SettingsModalHost } from "../../../../features/settings/client/settings-modal.js";
import { TheaterInboxHost } from "../integration/theater-inbox.js";
import { refreshObserverStatus, subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import {
  closeKeyboardShortcuts,
  closeObjectiveSearch,
  getChromeState,
  getServerConsoleState,
  hydrateServerObjectiveRecords,
  openObjectiveSearch,
  resolveOnboardingOnBootstrap,
  setObjectiveRecordsViewActive,
} from "../integration/store.js";
import { commodoreListLoaded, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { theaterLabelOf } from "../../../../features/commodore/client/theater-owner.js";
import { resolveConsoleLanguage } from "../../../../features/updates/client/whatsnew-i18n.js";
import { setDeviceLocale } from "../i18n/index.js";
import { abortReleaseNotesFetch, requestReleaseNotes } from "../../../../features/updates/client/whatsnew.js";
import { subscribeObjectiveActivityTracking } from "../../../../features/workbench/client/sidebar/objective-records-side-bar-store.js";
import { MobileFrame, MobileRouteStage } from "../chrome/mobile/mobile-frame.js";
import { MobileArchiveOutcomeContext } from "../chrome/mobile/mobile-commander-actions.js";
import { setMobileDestination } from "../chrome/mobile/mobile-store.js";
import { MobileActionToast, recallArchivedTitle } from "../chrome/mobile/mobile-toast.js";
import { MOBILE_QUIET_MS, MobileConnectionBand, useActiveSince, useHeldFor, useTappedSince } from "../chrome/mobile/mobile-connection-band.js";
import { MobileSettingsPage } from "../chrome/mobile/mobile-settings-page.js";
import { getViewModeSnapshot, useViewMode } from "../integration/view-mode-store.js";
import { useConsoleLocale, useT } from "../i18n/index.js";
import { resolveReleaseNotesLocale } from "../../../../features/updates/client/whatsnew-i18n.js";
import { DEFAULT_AVATAR_FUZZ } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { setAvatarFuzzSetting } from "../../../../features/character/portrait/mongle-renderer.js";
import { observeStateMotion } from "../integration/state-motion.js";
import { useManagedServer } from "../runtime/managed-server.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "../runtime/screen-context.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";

// 서버는 부팅 시 update 체크를 fire-and-forget으로 시작하므로, 첫 방문이 SSE 연결보다
// 빠르면 GNB 배지가 누락될 수 있다. 짧은 지연 후 status를 1회만 재조회해 cold-start를 보정한다(폴링 아님).
const UPDATE_STATUS_RECHECK_DELAY_MS = 6_000;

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
  /** 멈춤 오버레이가 작업 영역을 덮고 있는 동안 단축키와 토스트를 억제한다(`design.md` 2.3절). */
  readonly stopOverlayOpen?: boolean;
}

/**
 * 기능의 자료 층을 마운트마다 한 번 설치한다. 모든 머신을 서버별로 다루므로 다른 함대로 가도 다시 설치하지 않는다.
 * 레일 목록은 부를 때마다 읽는다. 폰에서는 폰에만 서는 엔트리(사령관·목표)도 연다.
 */
export function InstalledFeatures() {
  const registry = useFeatureRegistry();
  const mobileLayout = useViewMode().effective === "mobile";
  const desktopEntries = useDesktopRailEntries();
  const allEntries = useRailEntries();
  const railBindings = useRef(allEntries);
  railBindings.current = mobileLayout ? allEntries : desktopEntries;
  useEffect(() => registry.install(createHostCapabilities(() => {
    for (const server of getFleetMachines()) {
      void fetchObjectiveRecords(null, undefined, server).then((records) => hydrateServerObjectiveRecords(server, records)).catch(() => {});
    }
  }, { railBindings: () => railBindings.current, commodore: registry.commodore })), [registry]);
  return null;
}

export function App({ managed, stopOverlayOpen }: AppProps = {}) {
  const settings = useDeviceDisplaySettingsStore();
  const slots = useOptionalScreenSlots();
  const motion = settings.state?.motion ?? "default";
  const lightMotion = motion === "light";
  useEffect(() => observeStateMotion({ motion }), [motion]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (lightMotion) root.dataset.reduceMotion = "on";
    else delete root.dataset.reduceMotion;
    return () => { delete root.dataset.reduceMotion; };
  }, [lightMotion]);
  // 데스크톱 셸(바탕화면 캐릭터·앱 메뉴)에 현재 움직임 단계를 알려 두 창이 항상 같은 값을 보게 한다.
  const loadedMotion = settings.state?.motion;
  useEffect(() => {
    if (loadedMotion !== undefined) slots?.shell.setMotion?.(loadedMotion);
  }, [loadedMotion, slots]);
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
  return <ConnectedApp managed={managed} stopOverlayOpen={stopOverlayOpen} />;
}

function ConnectedApp({ managed, stopOverlayOpen = false }: AppProps) {
  useViewedTheaterId();
  // 화면의 틀은 함대의 대표가 가진다. 다른 함대로 가면 이 컴포넌트가 새로 선다.
  const lead = useMachine();
  const stopOverlayOpenRef = useRef(stopOverlayOpen);
  stopOverlayOpenRef.current = stopOverlayOpen;
  const state = useConsoleState();
  const updateProgress = useUpdateProgress(lead);
  const location = useLocation();
  const registry = useFeatureRegistry();
  const surfaceDescriptors = useExpandedSurfaceDescriptors();
  const displaySettings = useDeviceDisplaySettingsStore();
  const slots = useOptionalScreenSlots();
  // 표시 설정과 실험은 이 기기의 콘솔이 가진다. 휴대폰처럼 없으면 대표의 것이다.
  const settingsOwner = slots?.connections.home ? getDisplaySettingsOwnerServer() : lead;

  useEffect(() => {
    if (!settingsOwner) return undefined;
    const readFrame = (raw: unknown): unknown => { try { return typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return null; } };
    const reload = (): void => { void loadGlobalSettings(undefined, settingsOwner); };
    const reloadIfUnread = (): void => { if (!getGlobalSettingsStoreState(settingsOwner).state) reload(); };
    const offs = [
      subscribeServerConsoleChannel(settingsOwner, "settings:experiments", (raw) => {
        const parsed = readFrame(raw) as { readonly experiments?: unknown } | null;
        if (!parsed || typeof parsed !== "object") return;
        applyExternalExperiments(parsed.experiments, settingsOwner);
        reloadIfUnread();
      }),
      // 숨긴 데스크톱 창도 바로 받아 앱 메뉴와 트레이까지 같은 언어로 맞춘다.
      subscribeServerConsoleChannel(settingsOwner, "settings:language", (raw) => {
        const next = (readFrame(raw) as { readonly language?: unknown } | null)?.language;
        if (next !== "auto" && next !== "en" && next !== "ko") return;
        setDeviceLocale(resolveConsoleLanguage(next));
        reload();
      }),
      subscribeServerConsoleChannel(settingsOwner, "settings:motion", (raw) => {
        const parsed = readFrame(raw);
        if (!parsed) return;
        applyExternalMotion(parsed, settingsOwner);
        reloadIfUnread();
      }),
      subscribeServerConsoleReconnect(settingsOwner, reload),
      // 다른 함대를 보며 시작하면 이 기기의 콘솔은 함대 부팅에 들지 않는다.
      settingsOwner.subscribeStatus(() => { void ensureDisplaySettingsLoaded(); }),
    ];
    void ensureDisplaySettingsLoaded();
    return () => { for (const off of offs) off(); };
  }, [settingsOwner]);
  const undoLast = useUndoLastClose();
  const { active: activeUndo, enqueueArchive, undo: undoLastClose, canUndo: canUndoLastClose, lastKind: lastUndoKind } = undoLast;
  const t = useT();
  const consoleLocale = useConsoleLocale();
  const releaseNotesLocale = resolveReleaseNotesLocale(displaySettings.state?.language ?? "auto");

  useEffect(() => {
    document.documentElement.lang = consoleLocale;
  }, [consoleLocale]);

  const pathname = location.pathname;
  const objectiveRecordsViewVisible = pathname.startsWith("/objectives");
  const mobileLayout = useViewMode().effective === "mobile";
  const desktopObjectiveRecordsVisible = !mobileLayout && objectiveRecordsViewVisible;
  const leadManaged = useManagedServer(lead);
  const shownLeadLabel = useShownMachineLabel(lead);
  const leadLabel = useOptionalSlotValue(lead?.connection.label ?? null, null);
  // 띠는 대표의 연결만 말한다. 다른 머신이 끊기면 그 머신의 줄과 대화 칸이 말한다.
  const connectionDropped = state.connection !== "live" && state.connectionLostAt !== null && (!updateProgress.watching || updateProgress.minimized);
  const managedRestartingBanner = leadManaged.isManaged
    && leadManaged.displayState === "restarting"
    && connectionDropped;
  const restartingConsoleLabel = leadLabel?.trim() || state.consoleName.trim() || t("chrome.consoles.thisComputer");
  const linkDown = (leadManaged.displayState == null || leadManaged.displayState === "running") && connectionDropped;
  const mobileLinkLostAt = mobileLayout && linkDown ? state.connectionLostAt : null;
  const mobileLinkBandHeld = useHeldFor(mobileLinkLostAt, MOBILE_QUIET_MS);
  const mobileLinkBandTapped = useTappedSince(mobileLinkLostAt, lead?.id ?? "");
  const mobileLinkBandDue = mobileLinkBandHeld || mobileLinkBandTapped;
  const runtimeDegraded = state.connection === "live" && state.objectiveRecordRuntimeHydration === "degraded" && (!updateProgress.watching || updateProgress.minimized);
  const runtimeDegradedDue = useHeldFor(useActiveSince(runtimeDegraded, lead?.id ?? ""), MOBILE_QUIET_MS);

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

  useEffect(() => {
    setObjectiveRecordsViewActive(objectiveRecordsViewVisible);
  }, [objectiveRecordsViewVisible]);

  useEffect(() => subscribeObjectiveActivityTracking(), []);

  // 첫 안내를 띄울지는 대표의 사령관 목록과 설정이 모두 닿은 뒤(실패 포함) 한 번 정한다.
  useEffect(() => {
    let done = false;
    const resolve = (): void => {
      if (done || !commodoreListLoaded(lead) || getGlobalSettingsStoreState(lead).loadStatus === "pending") return;
      resolveOnboardingOnBootstrap(lead);
      done = getServerConsoleState(lead).bootstrapped;
    };
    const offs = [subscribeCommodoreList(resolve, lead), subscribeGlobalSettings(resolve, lead)];
    resolve();
    // 서버의 업데이트 확인이 스트림보다 늦게 끝날 수 있어 한 번 더 읽는다(폴링 아님).
    const recheckTimer = window.setTimeout(() => {
      for (const server of getFleetMachines()) if (isServerBootAuthorized(server)) refreshObserverStatus(server);
    }, UPDATE_STATUS_RECHECK_DELAY_MS);
    return () => {
      for (const off of offs) off();
      window.clearTimeout(recheckTimer);
    };
  }, [lead]);

  const leadStatus = useOptionalSlotValue(lead?.connection.status ?? null, "open");
  const leadReachable = leadStatus === "open" || leadStatus === "reconnecting";
  useEffect(() => {
    if (!state.whatsNewOpen || !leadReachable) return undefined;
    const current = getServerConsoleState(lead);
    if (current.releaseNotes.length > 0 && current.releaseNotesLocale === releaseNotesLocale) return undefined;
    void requestReleaseNotes({ locale: releaseNotesLocale });
    return abortReleaseNotesFetch;
  }, [lead, leadReachable, releaseNotesLocale, state.whatsNewOpen]);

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

  const resolvePanelShortcut = useCallback(() => resolvePanelShortcutOutcome({
    panelSurfacesReachable: getViewModeSnapshot().effective !== "mobile",
    objectiveRecordsViewVisible: objectiveRecordsViewVisibleRef.current,
  }), []);

  const windowChat = useContext(WindowChatContext);
  const quickPortalHost = useOptionalSlotValue(windowChat?.host.quickPortalRoot ?? null, null);
  useEffect(() => {
    const deps = {
      isBlocked: () => stopOverlayOpenRef.current,
      openObjectiveSearch,
      closeObjectiveSearch,
      getObjectiveSearchMode: () => getChromeState().objectiveRecordSearchMode,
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
      toggleRailSurface: (entryId: string) => {
        const outcome = resolvePanelShortcut();
        const entry = railBindings.find((binding) => binding.entry.id === entryId)?.entry;
        if (outcome === "suppress" || entry === undefined) return false;
        if (getViewedTheaterId() === null) {
          // fleet 범위는 Theater 없이도 선다 — 아래 공통 activate 경로로 떨어진다.
          if (entry.scope !== "fleet" || entry.activate === undefined) return false;
        }
        if (outcome === "reveal") navigate("/objectives");
        if (entry.activate) {
          const capabilities = createHostCapabilities(undefined, { railBindings, server: getConversationMachine() });
          entry.activate({
            theaterId: getViewedTheaterId(),
            pathContext: { kind: "root", relPath: null, label: theaterLabelOf(null, getViewedTheaterId()) },
            api: capabilities.api,
            surfaces: capabilities.surfaces,
            rail: capabilities.rail,
            language: consoleLocale,
            theme: getChromeState().activeTheme,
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
    };
    const stops = [installConsoleGlobalShortcuts(deps)];
    const quickWin = quickPortalHost?.ownerDocument?.defaultView;
    if (quickWin && quickWin !== window) {
      stops.push(installConsoleGlobalShortcuts(deps, quickWin));
    }
    return () => { for (const stop of stops) stop(); };
  }, [canUndoLastClose, consoleLocale, navigate, quickPortalHost, railBindings, registry.providers, resolvePanelShortcut, undoLastClose]);

  // 「더 월드」 포털 단축키(⌘⇧W / Ctrl+Shift+W). 모바일 배치에서는 비활성.
  useEffect(() => {
    if (mobileLayout) return;
    const onKeyDown = (event: KeyboardEvent) => {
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

  const undoTitle = useUndoTitle(activeUndo);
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
        <UndoToast undo={undoLast} onOpenArchive={openConsoleArchive} />
      )}
      <UndoNoticeToast undo={undoLast} />
    </>
  );

  const shellBars = (
    <div className="console-shell-bars">
      {managedRestartingBanner ? (
        <div className="console-link-banner console-link-banner--info" role="status" aria-live="polite">
          <span>{t("chrome.link.restartingManaged", { label: restartingConsoleLabel })}</span>
        </div>
      ) : linkDown && mobileLayout ? (
        mobileLinkBandDue ? <MobileConnectionBand failed={state.connection === "offline"}>{stopOverlayOpen || !lead ? null : <ReconnectButton server={lead} />}</MobileConnectionBand> : null
      ) : linkDown ? (
        <div className="console-link-banner" role="status" aria-live="polite">
          <span>{shownLeadLabel ? `${shownLeadLabel} · ` : ""}{t(state.connection === "offline" ? "chrome.link.offline" : "chrome.link.reconnecting")}</span>
          {stopOverlayOpen || !lead ? null : <ReconnectButton server={lead} />}
        </div>
      ) : null}
      {runtimeDegradedDue ? (
        <div className="console-link-banner" role="status" aria-live="polite">
          <span>{t("chrome.runtime.degraded")}</span>
        </div>
      ) : null}
    </div>
  );

  const floating = windowChat !== null;
  /** 바탕화면에 두 칸으로 펼쳐져 있다. 화면을 덮는 안내와 스쳐 가는 알림은 콘솔에서만 뜬다. 바탕화면에서는 캐릭터가 알린다. */
  const onDesk = windowChat?.desk != null;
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
  const startsHere = useStartOnboardingHost();
  useEffect(() => {
    if (settingsModalOpen) {
      registry.theWorld.suspend?.();
    }
  }, [registry.theWorld, settingsModalOpen]);

  return (
    <ComputerScreenShareProvider managed={managed}>
      <div className="console-layout-frame">
        <div className="console-area" ref={floating ? undefined : bindConsoleAreaRef}>
          <div className={`console-shell${desktopObjectiveRecordsVisible ? " is-objective-records-view" : ""}`}>
            {/* 화면 없는 상주 기여 — 아무것도 그리지 않지만 콘솔 수명 동안 살아 있어야 한다. */}
            <PersistentPluginComponents />
            <ApprovalHost suppressPassivePopups={theWorldActive || onDesk} />
            {!mobileLayout && <FloatingWidgetLayer />}
            {lead && <UpdateCurtain store={lead} />}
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
                        objectives={<ObjectiveRecords aliasEditor={commodoreAliasEditor} state={state} onArchived={enqueueArchive} deletionToast={null} />}
                        settings={<MobileSettingsPage />}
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
            <TheaterInboxHost />
            <WhatsNewModal state={state} />
            {!mobileLayout && !onDesk && (
              <>
                {startsHere ? <StartOnboarding state={state} /> : <CommissioningOverlay state={state} />}
                <FleetAtAGlanceHost />
                <FeatureCardsHost />
              </>
            )}
            {stopOverlayOpen ? null : (
              <ToastHost>
                <CommodoreDeletionHost />
                {mobileLayout ? deletionToast : null}
              </ToastHost>
            )}
          </div>
          {!floating && <div className="console-area-popup-root" ref={bindConsoleAreaPopupRootRef} />}
        </div>
      </div>
    </ComputerScreenShareProvider>
  );
}
