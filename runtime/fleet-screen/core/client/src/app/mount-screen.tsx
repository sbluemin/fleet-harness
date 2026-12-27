import { lazy, Suspense, StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter, MemoryRouter, useNavigate } from "react-router-dom";
import { setPopupLayerFallbackWarning } from "@fleet-console/ui/popup-layer";

import "../styles/theme.css";
import "../styles/mobile-press.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/settings/client/settings-pane.css";

import type { CompanionChatHandle, ScreenHandle, ScreenSlots, ScreenWindowHost, TitleBar } from "../../../../slots/index.js";
import { fetchGlobalSettingsState } from "../../../../features/settings/client/global-settings-api.js";
import {
  applyExternalTheme,
  failGlobalSettingsLoad,
  hydrateGlobalSettings,
  useDeviceDisplaySettingsStore,
} from "../../../../features/settings/client/global-settings-store.js";
import { closeSettingsModal, openConsoleArchive } from "../../../../features/settings/client/settings-door.js";
import { installModelRosterSync } from "../../../../features/models/client/model-roster-store.js";
import { openModelsPage } from "../../../../features/models/client/models-page-nav.js";
import { bindGroupClusterSource, GroupClusterProvider } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { closeApprovalList } from "../../../../features/execution/client/approval/store.js";
import { findAnyObjective } from "../../../../features/objectives/client/objectives-state.js";
import { AddHostDialog, ServerSetupNotice } from "../../../../features/remote-access/client/add-host-dialog.js";
import { getServerUpdateStore } from "../../../../features/updates/client/update-progress-store.js";
import { abortReleaseNotesFetch } from "../../../../features/updates/client/whatsnew.js";
import { notifyConversationSurfaceActiveServerChanged } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { preloadObjectiveRecordsDesktop } from "../../../../features/workspace/client/objective-records.js";
import { closeCommanderRowMenu } from "../../../../features/workspace/client/sidebar/commander-row-menu-store.js";
import { ComposerTopEntriesProvider } from "../../../../features/execution/client/agent/chat/composer-top-entries.js";
import { closeTheaterInbox } from "../../../../features/workspace/client/theater-inbox/store.js";

import { notifyExpandedSurfacesActiveServerChanged } from "../chrome/expanded-surface/store.js";
import { closeMobileChoice } from "../chrome/mobile/mobile-choice-store.js";
import { closeMobileSheets, notifyMobileStoreActiveServerChanged, resetMobileStoreSession } from "../chrome/mobile/mobile-store.js";
import { clearMobileSubScreens } from "../chrome/mobile/mobile-subscreen-store.js";
import { clearMobileToast } from "../chrome/mobile/mobile-toast.js";
import { notifyPaneStoreActiveServerChanged } from "../chrome/pane/pane-store.js";
import { resetPaneWidthCache } from "../chrome/pane/pane-width-store.js";
import { hydrateRailStoreFromStorage, notifyRailStoreActiveServerChanged, resetRailStoreHydration } from "../chrome/rail/rail-store.js";
import { clearDeviceLocale, resolveDeviceLocale, setDeviceLocale, useConsoleLocale, useT } from "../i18n/index.js";
import { notifyApiCatalogActiveServerChanged } from "../integration/backend-api-catalog.js";
import { startBootSnapshots } from "../integration/boot-schedule.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { announceDesktopReady } from "../integration/desktop-ready.js";
import { notifyDesktopShellSlotsChanged } from "../integration/desktop-shell.js";
import { bindDesktopShellUpdateSlot } from "../integration/desktop-shell-update.js";
import { FeatureRegistryProvider, loadFeatureRegistry, type FeatureRegistry } from "../integration/feature-registry.js";
import { bindMobileAppearanceSlots, installMobileAppearance, useMobileAppearance } from "../integration/mobile-appearance-store.js";
import { dismissPopupsForStopOverlay, installModalOpenMarker } from "../integration/modal-open-marker.js";
import { openFleetFlow } from "../integration/fleet-flow.js";
import { openAdmiralConversation } from "../../../../features/admiral/client/admiral-state.js";
import { markCompanionEntryGuideSeen } from "../runtime/companion-entry-guide.js";
import { openTaskforceInConsole, syncSelectedCommodoreInConsole, syncSelectedObjectiveInConsole } from "../integration/world-bridge.js";
import { suspendTheWorld, unloadAllTheWorlds } from "../../../../features/the-world/client/world-store.js";
import { closeStageView } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { openBrowserWindow, selectBrowserSpaceForCommodore } from "../../../../features/browser/client/browser-surface.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { ensureServerObjectiveArchiveInstalled, notifyObjectiveArchiveActiveServerChanged } from "../integration/objective-archive.js";
import { subscribeConsoleReconnect, subscribeServerConsoleChannel, subscribeServerConsoleReconnect, cancelPendingSwitchGlobalReconnect, ensureServerSseConnected, notifySseActiveServerChanged } from "../integration/objective-records-sse.js";
import {
  closeFeatureCardsReplay,
  closeFleetAtAGlance,
  closeKeyboardShortcuts,
  closeObjectiveSearch,
  closeWhatsNew,
  hydrateStoreFromStorage,
  migrateStoredCommissioningSeen,
  notifyConsoleStoreActiveServerChanged,
  readServerInjectedTheme,
  readStoredThemeHint,
  resetServerConsoleDtoCache,
  setActiveTheme,
  setState,
} from "../integration/store.js";
import { useConsoleState } from "../hooks/use-store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import { readTokenColorHex } from "../runtime/appearance-color.js";
import { describeServerAddResult } from "../runtime/server-add-result.js";
import { markServerAttentionRead } from "../runtime/server-attention.js";
import {
  clearPendingServerJump,
  closeAddServerModal,
  openAddServerModal,
  subscribeServerAddNotice,
  useAddServerModalState,
} from "../runtime/server-navigation.js";
import {
  bindActiveServerController,
  createActiveServerController,
  type ActiveServerAccess,
} from "../runtime/server-bucket.js";
import {
  isServerBootAuthorized,
  markServerSettingsBooted,
  registerServerBootHook,
  resetServerBootState,
  runServerBootHooks,
  useServerBootState,
} from "../runtime/server-boot.js";
import {
  bindServerRouteNavigator,
  claimInitialServerRoute,
  resetServerRouteSession,
  switchServerRoute,
} from "../runtime/server-route.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../runtime/store-classification.js";
import {
  ScreenRuntimeProvider,
  useActiveServerStore,
  useOptionalSlotValue,
  useScreenSlots,
  useScreenStorage,
  useScreenViewMode,
  useServerRegistry,
  useSlotValue,
} from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage, LOCALE_STORAGE_KEY } from "../runtime/screen-storage.js";
import {
  createServerStoreRegistry,
  isConnectionStoppedError,
  type ServerStore,
  type ServerStoreRegistry,
} from "../runtime/server-store.js";
import { createWindowState, type WindowState } from "./window-state.js";
import { App } from "./app.js";
import {
  AddServerForm,
  StoppedConnectionCard,
  type ServerAddFailure,
} from "./connection-status-card.js";

const DEFAULT_TITLE_BAR_BAND_PX = 52;
/** 부팅 중 일시적인 연결·로딩 카드가 빠른 부팅에서 깜빡이지 않도록 기다리는 유예 시간(ms). */
export const BOOT_STATUS_REVEAL_DELAY_MS = 600;
const MONITORING_NOTICE_AUTO_DISMISS_MS = 5_000;
const ADD_NOTICE_AUTO_DISMISS_MS = 8_000;
const TITLEBAR_CSS_VARS = [
  "--titlebar-band-height",
  "--titlebar-leading-width",
  "--titlebar-leading-height",
  "--titlebar-trailing-width",
  "--titlebar-trailing-height",
] as const;
const SHELL_INSET_CSS_VARS = [
  "--fleet-shell-inset-top",
  "--fleet-shell-inset-right",
  "--fleet-shell-inset-bottom",
  "--fleet-shell-inset-left",
] as const;

function syncShellInsetsToDocument(insetsSlot: ScreenSlots["shell"]["insets"]): () => void {
  if (typeof document === "undefined") return () => undefined;
  const root = document.documentElement;
  const apply = (): void => {
    const insets = insetsSlot.get();
    if (insets.top > 0 || insets.right > 0 || insets.bottom > 0 || insets.left > 0) {
      root.style.setProperty("--fleet-shell-inset-top", `${insets.top}px`);
      root.style.setProperty("--fleet-shell-inset-right", `${insets.right}px`);
      root.style.setProperty("--fleet-shell-inset-bottom", `${insets.bottom}px`);
      root.style.setProperty("--fleet-shell-inset-left", `${insets.left}px`);
    } else {
      for (const prop of SHELL_INSET_CSS_VARS) root.style.removeProperty(prop);
    }
  };
  apply();
  const unsubscribe = insetsSlot.subscribe(apply);
  return () => {
    unsubscribe();
    for (const prop of SHELL_INSET_CSS_VARS) root.style.removeProperty(prop);
  };
}

interface MonitoringNoticeStore {
  get(): number | null;
  notify(): void;
  dismiss(): void;
  subscribe(listener: () => void): () => void;
}

function createMonitoringNoticeStore(): MonitoringNoticeStore {
  let activeNonce: number | null = null;
  let seq = 0;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of listeners) listener();
  };
  return {
    get: () => activeNonce,
    notify(): void {
      seq += 1;
      activeNonce = seq;
      emit();
    },
    dismiss(): void {
      if (activeNonce === null) return;
      activeNonce = null;
      emit();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

function useDelayedReveal(active: boolean, delayMs = BOOT_STATUS_REVEAL_DELAY_MS): boolean {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!active) {
      setRevealed(false);
      return;
    }
    setRevealed(false);
    const timer = setTimeout(() => setRevealed(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return active && revealed;
}

function syncTitleBarToDocument(titleBar: TitleBar | null): () => void {
  if (typeof document === "undefined" || !titleBar) return () => undefined;
  const root = document.documentElement;
  root.dataset.windowDrag = "true";
  titleBar.setBand(DEFAULT_TITLE_BAR_BAND_PX);

  const apply = (): void => {
    const cutouts = titleBar.cutouts.get();
    root.style.setProperty("--titlebar-band-height", `${cutouts.bandHeight}px`);
    if (cutouts.leading !== null) {
      root.dataset.titlebarLeading = "true";
      root.style.setProperty("--titlebar-leading-width", `${cutouts.leading.width}px`);
      root.style.setProperty("--titlebar-leading-height", `${cutouts.leading.height}px`);
    } else {
      delete root.dataset.titlebarLeading;
      root.style.removeProperty("--titlebar-leading-width");
      root.style.removeProperty("--titlebar-leading-height");
    }
    if (cutouts.trailing !== null) {
      root.dataset.titlebarTrailing = "true";
      root.style.setProperty("--titlebar-trailing-width", `${cutouts.trailing.width}px`);
      root.style.setProperty("--titlebar-trailing-height", `${cutouts.trailing.height}px`);
    } else {
      delete root.dataset.titlebarTrailing;
      root.style.removeProperty("--titlebar-trailing-width");
      root.style.removeProperty("--titlebar-trailing-height");
    }
  };

  apply();
  const unsubscribe = titleBar.cutouts.subscribe(apply);
  return () => {
    unsubscribe();
    delete root.dataset.windowDrag;
    delete root.dataset.titlebarLeading;
    delete root.dataset.titlebarTrailing;
    for (const prop of TITLEBAR_CSS_VARS) root.style.removeProperty(prop);
  };
}

function ScreenAppearanceBridge() {
  const slots = useScreenSlots();
  const storage = useScreenStorage();
  const registry = useServerRegistry();
  const activeServer = useActiveServerStore();
  const consoleState = useConsoleState();
  const viewMode = useScreenViewMode();
  const mobileAppearance = useMobileAppearance();
  const locale = useConsoleLocale();
  const homeStore = slots.connections.home ? registry.get(slots.connections.home.id) : null;
  const displaySettingsOwner = homeStore ?? activeServer;
  const globalSettings = useDeviceDisplaySettingsStore();
  const syncedServerLangRef = useRef<{
    readonly serverId: string | null;
    readonly language: "auto" | "en" | "ko" | undefined;
  }>({ serverId: null, language: undefined });

  useEffect(() => {
    const effectiveLocale = locale;
    if (typeof document !== "undefined") document.documentElement.lang = effectiveLocale;
    slots.shell.setLocale(effectiveLocale);
  }, [locale, slots]);

  // 초기 로드 시에는 기존 기기 키(fleet-console.locale)를 존중하고 비어 있을 때만 서버 언어로 채운다.
  // 같은 소유자(홈 우선, 없으면 활성 서버)에서 전역 설정 language가 바뀐 경우에만
  // 기기 키와 useConsoleLocale() → slots.shell.setLocale()을 즉시 단일 동기화한다.
  useEffect(() => {
    const serverId = displaySettingsOwner?.id ?? null;
    const lang = globalSettings.state?.language;
    const prev = syncedServerLangRef.current;
    if (prev.serverId !== serverId) {
      syncedServerLangRef.current = { serverId, language: lang };
      if ((lang === "en" || lang === "ko") && storage.device.get(LOCALE_STORAGE_KEY) === null) {
        setDeviceLocale(lang, storage);
      }
      return;
    }
    if (lang === undefined) return;
    if (prev.language === undefined) {
      syncedServerLangRef.current = { serverId, language: lang };
      if ((lang === "en" || lang === "ko") && storage.device.get(LOCALE_STORAGE_KEY) === null) {
        setDeviceLocale(lang, storage);
      }
      return;
    }
    if (prev.language === lang) return;
    syncedServerLangRef.current = { serverId, language: lang };
    if (lang === "en" || lang === "ko") {
      if (storage.device.get(LOCALE_STORAGE_KEY) !== lang) {
        setDeviceLocale(lang, storage);
      }
    } else if (storage.device.get(LOCALE_STORAGE_KEY) !== null) {
      clearDeviceLocale(storage);
    }
  }, [displaySettingsOwner?.id, globalSettings.state?.language, storage]);

  useEffect(() => {
    const isMobile = viewMode.effective === "mobile";
    if (typeof document !== "undefined") {
      document.documentElement.dataset.viewMode = viewMode.effective;
    }
    const scheme: "dark" | "light" = isMobile
      ? mobileAppearance.scheme
      : consoleState.activeTheme;
    const bg = readTokenColorHex(isMobile ? "--m-bg" : "--canvas-abyss");
    const foreground = readTokenColorHex(isMobile ? "--m-text" : "--text-primary") ?? readTokenColorHex("--text-primary");
    if (bg === null || foreground === null) return;
    const bgDeep = readTokenColorHex(isMobile ? "--m-bg-deep" : "--ink-abyss") ?? bg;
    const surface = readTokenColorHex(isMobile ? "--m-surface" : "--surface-panel") ?? bg;
    const scrim = readTokenColorHex(isMobile ? "--m-scrim" : "--dialog-scrim");
    slots.shell.setAppearance({
      scheme,
      background: bg,
      foreground,
      ...(scrim !== null ? { surfaces: { bg, bgDeep, surface, scrim } } : {}),
    });
  }, [consoleState.activeTheme, mobileAppearance.scheme, slots, viewMode.effective]);

  return null;
}

function ZeroConnectionsScreen({
  onAddNotice,
}: {
  readonly onAddNotice: (result: ServerAddFailure) => void;
}) {
  const t = useT();
  const registry = useServerRegistry();
  const scan = useScreenSlots().connections.manage?.scanAccessLink;
  return (
    <section className="screen-status-shell" role="main" data-screen-state="empty" data-pairing={!!scan || undefined}>
      <div className="screen-status-card">
        <span className="screen-brand-badge" data-fleet-brand-mark="true" aria-hidden="true">F</span>
        <h1>{t(scan ? "screen.empty.connect" : "screen.empty.title")}</h1>
        <p>{t(scan ? "screen.empty.qrBody" : "screen.empty.body")}</p>
        <AddServerForm
          submitLabel={t("screen.empty.addSubmit")}
          placeholder={t("screen.empty.addPlaceholder")}
          onAdded={(id) => registry.select(id)}
          onAddNotice={onAddNotice}
        />
      </div>
    </section>
  );
}

function StoppedConnectionScreen({
  store,
  onAddNotice,
}: {
  readonly store: ServerStore;
  readonly onAddNotice: (result: ServerAddFailure) => void;
}) {
  const status = useSlotValue(store.connection.status);
  return (
    <section className="screen-status-shell" role="main" data-screen-state={status}>
      <StoppedConnectionCard store={store} onAddNotice={onAddNotice} />
    </section>
  );
}

/**
 * 작업 영역(`.screen-workspace-body`) 안 멈춤 오버레이(`design.md` 2.2·2.3절).
 * 팝업 층(`slots.popups`)을 점유하지 않아 서버 스위처가 언제든 클릭된다.
 * `unauthorized` 및 미개봉 서버에서는 `opaque` 불투명 스크림으로 배경 화면 노출을 차단한다.
 */
function StoppedConnectionOverlay({
  store,
  opaque,
  onAddNotice,
}: {
  readonly store: ServerStore;
  readonly opaque: boolean;
  readonly onAddNotice: (result: ServerAddFailure) => void;
}) {
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  return (
    <section
      className="screen-stop-overlay"
      role="region"
      aria-label={label}
      data-screen-state={status}
      data-opaque={opaque ? "true" : undefined}
    >
      <StoppedConnectionCard store={store} onAddNotice={onAddNotice} overlay />
    </section>
  );
}

function resetBuiltinUnmigratedFeatureStores(): void {
  abortReleaseNotesFetch();
  closeCommanderRowMenu();
  closeApprovalList();
  closeSettingsModal();
}

/**
 * 멈춤 오버레이 진입 시 열려 있던 모달·팔레트·시트·메뉴·토스트를 일괄 정리한다(`design.md` 2.3절).
 * `onboardingOpen`은 서버 설정(`seenFeatureTours`)을 건드리지 않고 UI 열림 플래그만 닫는다.
 */
function dismissAllForStopOverlay(): void {
  closeObjectiveSearch();
  closeWhatsNew();
  closeKeyboardShortcuts();
  closeFleetAtAGlance();
  closeFeatureCardsReplay();
  setState({ onboardingOpen: false });
  closeMobileSheets();
  closeMobileChoice();
  clearMobileSubScreens();
  clearMobileToast();
  closeSettingsModal();
  closeApprovalList();
  closeCommanderRowMenu();
  closeTheaterInbox();
  closeAddServerModal();
  dismissPopupsForStopOverlay();
}

function ActiveServerAppHost({
  store,
  registry,
  onAddNotice,
  lastHydratedSettingsServerIdRef,
}: {
  readonly store: ServerStore;
  readonly registry: FeatureRegistry;
  readonly onAddNotice: (result: ServerAddFailure) => void;
  readonly lastHydratedSettingsServerIdRef: { current: string | null };
}) {
  const slots = useScreenSlots();
  const serverRegistry = useServerRegistry();
  const viewMode = useScreenViewMode();
  const t = useT();
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const bootState = useServerBootState(store);
  const homeStore = slots.connections.home ? serverRegistry.get(slots.connections.home.id) : null;
  const homeStatus = useOptionalSlotValue(homeStore?.connection.status ?? null, null);
  const homeBootState = useServerBootState(homeStore);
  const isNonHomeWithHomeShell = homeStore !== null && store.id !== homeStore.id && viewMode.effective !== "mobile";
  const activeOnline = status === "open" || status === "reconnecting";
  const isIncompatible = status === "incompatible";
  // 오프라인 재연결(`reconnecting`) 상태는 upstream 설정 응답 없이도 이미 저장된 테마·언어로
  // 실제 오프라인 홈을 즉시 그릴 수 있다. 온라인(`open`)일 때만 설정 부팅을 먼저 기다린다.
  const bootingSettings = status === "open" && !bootState.settingsBooted;
  const [hasMountedApp, setHasMountedApp] = useState(() => status === "reconnecting" || (status === "open" && bootState.settingsBooted));
  const appLayerRef = useRef<HTMLDivElement | null>(null);
  const shouldMountApp = isNonHomeWithHomeShell
    ? true
    : (!isIncompatible && (hasMountedApp || status === "reconnecting" || (status === "open" && bootState.settingsBooted)));
  const showStopOverlay = isNonHomeWithHomeShell
    ? false
    : (shouldMountApp && (status === "closed" || status === "unauthorized" || status === "connecting"));
  const opaqueOverlay = status === "unauthorized" || !bootState.everOpened;
  const showConnectingCard = useDelayedReveal(!shouldMountApp && (status === "connecting" || bootingSettings));

  useEffect(() => {
    if ((status === "reconnecting" || (status === "open" && bootState.settingsBooted)) && !hasMountedApp) {
      setHasMountedApp(true);
    }
  }, [status, bootState.settingsBooted, hasMountedApp]);

  // 계약 불일치(`incompatible`): 서버 API 계약이 바뀌었으므로 서버 DTO 캐시·부팅 상태를 초기화한다.
  // 홈이 살아 있는 데스크톱 비홈 서버에서는 로컬 셸(`<App />`)을 내리지 않고 스테이지 내부 복구 카드로 격리한다.
  // 사람 초안(`ServerStore.retain`)은 보존한다.
  useEffect(() => {
    if (!isIncompatible) return;
    if (!isNonHomeWithHomeShell) {
      setHasMountedApp(false);
    }
    resetServerBootState(store);
    resetServerConsoleDtoCache(store);
    if (lastHydratedSettingsServerIdRef.current === store.id) {
      lastHydratedSettingsServerIdRef.current = null;
    }
  }, [isIncompatible, isNonHomeWithHomeShell, lastHydratedSettingsServerIdRef, store]);

  useLayoutEffect(() => {
    const appLayer = appLayerRef.current;
    if (appLayer) {
      (appLayer as HTMLElement & { inert: boolean }).inert = showStopOverlay;
      if (showStopOverlay) appLayer.setAttribute("inert", "");
      else appLayer.removeAttribute("inert");
    }
    if (showStopOverlay) {
      dismissAllForStopOverlay();
    }
  }, [showStopOverlay, store.id]);

  // 비홈이 활성인 상태에서도 홈 서버가 열려 있고 설정이 아직 수화되지 않았다면 1회 수화해 기기 표시 설정을 채운다.
  useEffect(() => {
    if (homeStore === null || homeStore.id === store.id) return undefined;
    if (homeStatus !== "open" || homeBootState.settingsBooted) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    void fetchGlobalSettingsState(controller.signal, homeStore)
      .then((settings) => {
        if (cancelled) return;
        setActiveTheme(settings.theme);
        hydrateGlobalSettings(settings, homeStore);
      })
      .catch((error: unknown) => {
        if (cancelled || isConnectionStoppedError(error)) return;
        failGlobalSettingsLoad(error, homeStore);
      })
      .finally(() => {
        if (!cancelled && isServerBootAuthorized(homeStore)) markServerSettingsBooted(homeStore);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [homeBootState.settingsBooted, homeStatus, homeStore, store.id]);

  useEffect(() => {
    if (!isServerBootAuthorized(store)) return undefined;
    startBootSnapshots(store);
    ensureServerObjectiveArchiveInstalled(store);
    ensureServerSseConnected(store);
    runServerBootHooks(store);
  }, [store, activeOnline]);

  useEffect(() => {
    // 재연결 중에도 화면은 띄우되, 첫 설정은 서버가 열린 뒤에 읽는다.
    if (status !== "open") return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const needsSettingsFetch = !bootState.settingsBooted || lastHydratedSettingsServerIdRef.current !== store.id;
    if (needsSettingsFetch) {
      void fetchGlobalSettingsState(controller.signal, store)
        .then(async (settings) => {
          if (cancelled || serverRegistry.activeId.get() !== store.id) return;
          lastHydratedSettingsServerIdRef.current = store.id;
          if (homeStore === null || store.id === homeStore.id) {
            setActiveTheme(settings.theme);
          }
          hydrateGlobalSettings(settings, store);
          await migrateStoredCommissioningSeen().catch(() => false);
        })
        .catch((error: unknown) => {
          if (cancelled || serverRegistry.activeId.get() !== store.id || isConnectionStoppedError(error)) return;
          failGlobalSettingsLoad(error, store);
        })
        .finally(() => {
          if (!cancelled && isServerBootAuthorized(store)) markServerSettingsBooted(store);
        });
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [store, status, bootState.settingsBooted, homeStore, lastHydratedSettingsServerIdRef, serverRegistry]);

  // 첫 의미 있는 프레임 완료 시 signalReady를 1회 호출한다.
  useEffect(() => {
    if (status === "closed" || status === "unauthorized" || status === "incompatible" || showStopOverlay) {
      return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
    }
    if (status === "connecting" || bootingSettings) {
      if (isNonHomeWithHomeShell) {
        return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
      }
      if (!showConnectingCard) return undefined;
      return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
    }
    // 오프라인 재연결 상태에서는 이미 <App />이 실제 오프라인 UI를 마운트했으므로
    // 서버 부트스트랩/수화를 영원히 기다리지 않고 첫 페인트 직후 ready를 알린다.
    if (status === "reconnecting") {
      return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
    }
    return announceDesktopReady({ signalReady: slots.shell.signalReady });
  }, [slots.shell.signalReady, status, store.id, bootingSettings, showConnectingCard, showStopOverlay, isNonHomeWithHomeShell]);

  if (!shouldMountApp) {
    if (status === "connecting" || bootingSettings) {
      return showConnectingCard ? <StoppedConnectionScreen store={store} onAddNotice={onAddNotice} /> : null;
    }
    return <StoppedConnectionScreen store={store} onAddNotice={onAddNotice} />;
  }

  return (
    <div className="screen-workspace-body" data-stop-overlay-open={showStopOverlay ? "true" : undefined}>
      <div
        ref={appLayerRef}
        className="screen-workspace-app"
        aria-hidden={showStopOverlay ? "true" : undefined}
      >
        {access === "monitoring" ? (
          <div className="screen-monitoring-bar" role="status">
            {t("screen.monitoring.banner")}
          </div>
        ) : null}
        <FeatureRegistryProvider value={registry}>
          <ComposerTopEntriesProvider value={registry.composerTopEntries ?? []}>
            <GroupClusterProvider value={registry.objectiveRecordClusters}>
              <App managed={slots.shell.managed} connectionId={store.id} stopOverlayOpen={showStopOverlay} />
            </GroupClusterProvider>
          </ComposerTopEntriesProvider>
        </FeatureRegistryProvider>
      </div>
      {showStopOverlay ? (
        <StoppedConnectionOverlay store={store} opaque={opaqueOverlay} onAddNotice={onAddNotice} />
      ) : null}
    </div>
  );
}

/**
 * `<BrowserRouter>` 바로 아래 상주하며 `server-route.ts`에 `navigate`를 묶는다.
 * `<App />`이 아직 마운트되지 않았거나 멈춤 화면에 있어도 서버 전환 시 라우터 위치를 동기 이동한다.
 */
function ScreenRouteBridge() {
  const navigate = useNavigate();
  useLayoutEffect(() => bindServerRouteNavigator((to, options) => navigate(to, { replace: options?.replace === true })), [navigate]);
  return null;
}

function MountedScreenRoot({
  fixedDocument,
  monitoringNoticeOpen,
  onDismissMonitoringNotice,
}: {
  readonly fixedDocument: boolean;
  readonly monitoringNoticeOpen: boolean;
  readonly onDismissMonitoringNotice: () => void;
}) {
  const slots = useScreenSlots();
  const storage = useScreenStorage();
  const registry = useServerRegistry();
  const activeStore = useActiveServerStore();
  const t = useT();
  const [featureRegistry, setFeatureRegistry] = useState<FeatureRegistry | null>(null);
  const [externalAddNotice, setExternalAddNotice] = useState<{ readonly result: ServerAddFailure; readonly nonce: number } | null>(null);
  const externalAddNoticeSeqRef = useRef(0);
  const lastHydratedSettingsServerIdRef = useRef<string | null>(null);
  const showLoadingCard = useDelayedReveal(activeStore !== null && featureRegistry === null);

  const showAddNotice = useCallback((result: ServerAddFailure) => {
    externalAddNoticeSeqRef.current += 1;
    setExternalAddNotice({ result, nonce: externalAddNoticeSeqRef.current });
  }, []);

  useEffect(() => subscribeServerAddNotice(showAddNotice), [showAddNotice]);

  // 계약 v0.45: OS 링크 등으로 런타임이 스스로 시작한 서버 추가 결과를 구독한다.
  const onExternalAdd = slots.connections.manage?.onExternalAdd ?? null;
  useEffect(() => {
    if (!onExternalAdd) return undefined;
    return onExternalAdd((result) => {
      if (result.ok) {
        setExternalAddNotice(null);
        const homeId = slots.connections.home?.id ?? null;
        if (homeId === null || result.id === homeId) {
          registry.select(result.id);
        } else {
          const added = registry.get(result.id);
          if (added?.connection.status.get() === "open") {
            registry.select(result.id);
          }
        }
        return;
      }
      if (result.reason === "approval_canceled") {
        return;
      }
      if (result.reason === "remote_host_is_self") {
        if (slots.connections.home) registry.select(slots.connections.home.id);
        showAddNotice(result);
        return;
      }
      showAddNotice(result);
    });
  }, [onExternalAdd, registry, showAddNotice, slots.connections.home]);

  useEffect(() => {
    if (externalAddNotice === null) return undefined;
    const timer = setTimeout(() => setExternalAddNotice(null), ADD_NOTICE_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [externalAddNotice]);

  const externalAddNoticeMessage = useMemo(() => {
    if (externalAddNotice === null) return null;
    const outcome = describeServerAddResult(externalAddNotice.result, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  }, [externalAddNotice, t]);

  useEffect(() => {
    return bindMobileAppearanceSlots(slots, activeStore?.connection ?? null, storage);
  }, [activeStore, slots, storage]);

  useEffect(() => {
    let cancelled = false;
    void loadFeatureRegistry().then((registry) => {
      if (cancelled) return;
      bindGroupClusterSource(registry.objectiveRecordClusters);
      installModelRosterSync();
      setFeatureRegistry(registry);
    });
    return () => { cancelled = true; };
  }, []);

  // 연결 0개 첫 화면에서도 signalReady를 1회 호출해 런타임 스플래시를 걷는다.
  useEffect(() => {
    if (activeStore !== null) return;
    return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
  }, [activeStore, slots.shell.signalReady]);

  const content = useMemo(() => {
    if (activeStore === null) return <ZeroConnectionsScreen onAddNotice={showAddNotice} />;
    if (!featureRegistry) {
      if (!showLoadingCard) return null;
      return (
        <section className="screen-status-shell" role="main" data-screen-state="loading">
          <div className="screen-status-card">
            <span className="screen-brand-badge" data-fleet-brand-mark="true" aria-hidden="true">F</span>
            <p>{t("screen.loading.body")}</p>
          </div>
        </section>
      );
    }
    return (
      <ActiveServerAppHost
        store={activeStore}
        registry={featureRegistry}
        onAddNotice={showAddNotice}
        lastHydratedSettingsServerIdRef={lastHydratedSettingsServerIdRef}
      />
    );
  }, [activeStore, featureRegistry, showAddNotice, showLoadingCard, t]);

  const addServerModal = useAddServerModalState();
  const routerContent = (
    <div className="screen-root-frame">
      <ScreenAppearanceBridge />
      {externalAddNotice !== null && externalAddNoticeMessage !== null ? (
        <div
          className="screen-add-notice"
          role="alert"
          aria-live="assertive"
          data-notice-nonce={externalAddNotice.nonce}
        >
          <span>{externalAddNoticeMessage}</span>
          <button type="button" onClick={() => setExternalAddNotice(null)} aria-label={t("common.dismiss")}>×</button>
        </div>
      ) : null}
      {monitoringNoticeOpen ? (
        <div className="screen-readonly-notice" role="status" aria-live="polite">
          <span>{t("screen.monitoring.readOnlyNotice")}</span>
          <button type="button" onClick={onDismissMonitoringNotice} aria-label={t("common.dismiss")}>×</button>
        </div>
      ) : null}
      <div className="screen-root-body">{content}</div>
      {addServerModal.open ? (
        <AddHostDialog
          linkOnly={addServerModal.initialStep === "link"}
          jobAddress={addServerModal.jobAddress}
          onReopenFromManaged={openAddServerModal}
          onClose={closeAddServerModal}
        />
      ) : <ServerSetupNotice onOpen={(jobAddress) => openAddServerModal({ jobAddress })} />}
    </div>
  );

  // 독립 창은 문서 경로로 IPC 권한을 확인한다. 화면을 옮겨도 문서 주소를 바꾸지 않는다.
  if (fixedDocument) {
    return (
      <MemoryRouter initialEntries={["/objectives"]}>
        <ScreenRouteBridge />
        {routerContent}
      </MemoryRouter>
    );
  }
  // 라우터 basename은 런타임이 넘긴 `slots.shell.routeBase`만 쓴다(계약 6.2절).
  return (
    <BrowserRouter basename={slots.shell.routeBase || undefined}>
      <ScreenRouteBridge />
      {routerContent}
    </BrowserRouter>
  );
}

const ScreenWindowFrame = lazy(() => import("./screen-window-frame.js"));

function MountedScreenShell({
  windowState,
  screenRoot,
  slots,
  storage,
  layoutPolicy,
  registry,
  serverAccess,
  monitoringNoticeStore,
}: {
  readonly windowState: WindowState | null;
  readonly screenRoot: HTMLElement;
  readonly slots: ScreenSlots;
  readonly storage: ReturnType<typeof createScreenStorage>;
  readonly layoutPolicy: ReturnType<typeof createLayoutPolicyStore>;
  readonly registry: ReturnType<typeof createServerStoreRegistry>;
  readonly serverAccess: ActiveServerAccess;
  readonly monitoringNoticeStore: MonitoringNoticeStore;
}) {
  const monitoringNoticeNonce = useSyncExternalStore(
    monitoringNoticeStore.subscribe,
    monitoringNoticeStore.get,
    () => null,
  );

  useEffect(() => {
    if (monitoringNoticeNonce === null) return;
    const timer = setTimeout(() => monitoringNoticeStore.dismiss(), MONITORING_NOTICE_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [monitoringNoticeNonce, monitoringNoticeStore]);

  const runtimeValue = useMemo(
    () => ({ slots, storage, servers: registry, serverAccess, layout: layoutPolicy }),
    [slots, storage, layoutPolicy, registry, serverAccess],
  );

  const content = (
    <MountedScreenRoot
      fixedDocument={windowState !== null}
      monitoringNoticeOpen={monitoringNoticeNonce !== null}
      onDismissMonitoringNotice={monitoringNoticeStore.dismiss}
    />
  );
  return (
    <ScreenRuntimeProvider value={runtimeValue}>
      <ScreenPopupLayerProvider screenRoot={screenRoot}>
        {windowState ? (
          <Suspense fallback={null}>
            <ScreenWindowFrame state={windowState}>{content}</ScreenWindowFrame>
          </Suspense>
        ) : content}
      </ScreenPopupLayerProvider>
    </ScreenRuntimeProvider>
  );
}

/** 페이지는 주어진 영역을 채운다. 독립 창도 같은 화면을 띄우고 창 배치와 입력만 호스트에 맡긴다. */
export function mountScreen(root: HTMLElement, slots: ScreenSlots, host: ScreenWindowHost): CompanionChatHandle;
export function mountScreen(root: HTMLElement, slots: ScreenSlots): ScreenHandle;
export function mountScreen(root: HTMLElement, slots: ScreenSlots, host?: ScreenWindowHost): ScreenHandle | CompanionChatHandle {
  const state = host ? createWindowState(host) : null;
  const { unmount, servers, storage } = mountScreenRuntime(root, slots, state);
  if (!state) return { unmount };

  let disposed = false;
  // 사이드바와 서버 추가로 옮긴 연결도 호스트가 따르되, 호스트가 보낸 선택은 돌려보내지 않는다.
  let following = false;
  const offServer = servers.activeId.subscribe(() => {
    const id = servers.activeId.get();
    if (!following && id && state.store.get().form !== "away") state.host.onSelectServer?.(id);
  });
  return {
    setTarget(target) {
      if (disposed) return;
      const id = target.connectionId ?? slots.connections.home?.id;
      following = true;
      try {
        if (target.talk.form !== "away" && id && servers.activeId.get() !== id && servers.get(id)) servers.select(id);
        state.follow(target);
      } finally {
        following = false;
      }
    },
    setLocale(locale) {
      if (!disposed) setDeviceLocale(locale.toLowerCase().startsWith("ko") ? "ko" : "en", storage);
    },
    setTheme(theme) {
      if (disposed) return;
      // 창이 이미 적용한 테마를 다시 저장하지 않고, 부팅 중에도 화면에 즉시 반영한다.
      document.documentElement.dataset.theme = theme;
      setState({ activeTheme: theme });
      applyExternalTheme(theme);
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      offServer();
      unmount();
    },
  };
}

/** 시험이 마운트한 화면의 서버 등록부를 명시적으로 넘겨받는 핸들. UI 조작이 아니라 런타임 계약(`servers.select`)을 직접 부른다. */
export interface ScreenTestMount extends ScreenHandle {
  readonly servers: Pick<ServerStoreRegistry, "all" | "activeId" | "get" | "select">;
}

/**
 * 전환 자체가 계약인 시험용 마운트 — `mountScreen`과 같은 조립을 하고 그 마운트의 서버 등록부를 돌려준다.
 * 제품 진입점(웹·Desktop)은 `mountScreen`만 쓴다.
 */
export function mountScreenForTest(root: HTMLElement, slots: ScreenSlots): ScreenTestMount {
  return mountScreenRuntime(root, slots);
}

function mountScreenRuntime(root: HTMLElement, slots: ScreenSlots, windowState: WindowState | null = null): ScreenTestMount & { storage: ReturnType<typeof createScreenStorage> } {
  const storage = createScreenStorage({ backend: slots.shell.storage });
  const resolvedLayout = slots.shell.layout ?? (slots.shell.mobile ? "compact" : "wide");
  const layoutPolicy = createLayoutPolicyStore(resolvedLayout);
  if (layoutPolicy.get().effective !== "mobile") {
    void preloadObjectiveRecordsDesktop();
  }
  const monitoringNoticeStore = createMonitoringNoticeStore();
  const serverRegistry = createServerStoreRegistry({
    connections: slots.connections,
    screenStorage: storage,
    onMonitoringReadOnly: () => monitoringNoticeStore.notify(),
  });
  const targetId = windowState?.host.initialTarget.connectionId;
  if (targetId && serverRegistry.get(targetId)) serverRegistry.select(targetId);
  const activeServerController = createActiveServerController(serverRegistry);

  const cleanups: Array<() => void> = [];
  cleanups.push(() => activeServerController.dispose());
  cleanups.push(bindActiveServerController(activeServerController));
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  setPopupLayerFallbackWarning(true);
  cleanups.push(() => setPopupLayerFallbackWarning(false));
  cleanups.push(bindConsoleRouteBase(slots.shell.routeBase));
  cleanups.push(bindViewModeLayoutPolicy(resolvedLayout));
  cleanups.push(bindDesktopShellUpdateSlot());
  notifyDesktopShellSlotsChanged();

  resetPaneWidthCache();
  hydrateStoreFromStorage();

  const locale = windowState?.host.initialLocale;
  if (locale) setDeviceLocale(locale.toLowerCase().startsWith("ko") ? "ko" : "en", storage);
  const initialLocale = resolveDeviceLocale(null, storage);
  if (typeof document !== "undefined") document.documentElement.lang = initialLocale;
  slots.shell.setLocale(initialLocale);

  setActiveTheme(windowState?.host.initialTheme ?? readServerInjectedTheme() ?? readStoredThemeHint() ?? "dark");
  installMobileAppearance();
  cleanups.push(installModalOpenMarker());
  cleanups.push(syncShellInsetsToDocument(slots.shell.insets));
  cleanups.push(syncTitleBarToDocument(slots.shell.window?.titleBar ?? null));
  if (slots.shell.companion?.onFocusCommodore) {
    cleanups.push(slots.shell.companion.onFocusCommodore((commodoreId, objectiveId, connectionId, screen, askId) => {
      const targetConnectionId = connectionId ?? slots.connections.home?.id ?? null;
      if (targetConnectionId && serverRegistry.activeId.get() !== targetConnectionId) {
        serverRegistry.select(targetConnectionId);
      }
      if (screen?.surface === "admiral" || screen?.surface === "taskforce" || screen?.surface === "flow" || screen?.surface === "archive") {
        if (serverRegistry.getActive()?.id !== targetConnectionId) return;
        if (screen.surface === "flow") {
          openFleetFlow();
          return;
        }
        if (screen.surface === "archive") {
          closeObjectiveSearch();
          openConsoleArchive();
          return;
        }
        closeSettingsModal();
        closeObjectiveSearch();
        if (screen.surface === "admiral") {
          openAdmiralConversation();
          return;
        }
        suspendTheWorld();
        closeStageView();
        openTaskforceInConsole(screen.taskforceId);
        return;
      }
      if (screen?.surface === "models") {
        openModelsPage(screen.section);
        return;
      }
      if (objectiveId || commodoreId) {
        closeSettingsModal();
        closeObjectiveSearch();
      }
      if (objectiveId) {
        syncSelectedObjectiveInConsole(commodoreId, objectiveId);
      } else if (commodoreId) {
        if (askId && serverRegistry.getActive()?.id !== connectionId) return;
        syncSelectedCommodoreInConsole(commodoreId, askId);
      }
    }));
  }
  if (!windowState && slots.shell.companion?.onEnter && slots.shell.companion.alwaysOn !== true) {
    cleanups.push(slots.shell.companion.onEnter(() => {
      markCompanionEntryGuideSeen();
      unloadAllTheWorlds();
    }));
  }

  const routeBase = windowState ? null : slots.shell.routeBase;
  let boundActiveStore = serverRegistry.getActive();
  if (boundActiveStore !== null) {
    claimInitialServerRoute(boundActiveStore, routeBase);
  }
  hydrateRailStoreFromStorage();
  // 단일 서버별 부팅 등록 자리(`core:boot`): 열려 있는 서버에서만 실행한다(미개봉·닫힌 서버 0건).
  cleanups.push(registerServerBootHook("updates:progress", (server) => {
    const updates = getServerUpdateStore(server);
    updates.hydrateUpdateProgress();
    const offEvent = subscribeServerConsoleChannel(server, "update:available", updates.hydrateUpdateProgress);
    // 활성 전환의 첫 페인트가 끝나면 이미 부팅한 대상만 다시 읽는다. 요청은 언제나 원래 서버에 보낸다.
    const offActive = subscribeConsoleReconnect(() => {
      if (serverRegistry.getActive() === server) updates.hydrateUpdateProgress();
    });
    const offReconnect = subscribeServerConsoleReconnect(server, () => {
      if (serverRegistry.getActive() !== server) updates.hydrateUpdateProgress();
    });
    return () => { offEvent(); offReconnect(); offActive(); };
  }));
  cleanups.push(serverRegistry.activeId.subscribe(() => {
    const next = serverRegistry.getActive();
    if (next === boundActiveStore) return;
    const previous = boundActiveStore;
    const hadPrevious = previous !== null;
    if (hadPrevious) {
      closeObjectiveSearch();
    }
    boundActiveStore = next;
    // 1) 이전 서버의 URL을 `core:route`에 저장하고 다음 서버 위치(미방문 시 홈)로 즉시 옮긴다.
    switchServerRoute(previous, next, routeBase);
    // 2) 옛 서버를 먼저 풀어(`null`) 초기화 도중 동기 리스너가 보내는 요청이
    //    새 서버(`next`)로 나가지 못하게 `NoActiveConnectionError`로 차단한다.
    activeServerController.suspendForSwitch();
    if (hadPrevious) {
      closeMobileChoice();
      clearMobileSubScreens();
      clearMobileToast();
      dismissPopupsForStopOverlay();
      resetBuiltinUnmigratedFeatureStores();
      resetUnmigratedStoresForConnectionSwitch();
    }
    // 3) 모든 미분리 스토어 초기화가 끝난 뒤 새 서버를 묶고 코어 버킷·장수 스트림 구독자에게 알린다.
    activeServerController.commitSwitch(next, { deferNotify: true });
    if (hadPrevious) {
      closeObjectiveSearch();
    }
    notifyConsoleStoreActiveServerChanged();
    notifyObjectiveArchiveActiveServerChanged();
    notifyApiCatalogActiveServerChanged();
    notifyRailStoreActiveServerChanged();
    notifyPaneStoreActiveServerChanged();
    notifyExpandedSurfacesActiveServerChanged();
    notifyMobileStoreActiveServerChanged();
    notifyConversationSurfaceActiveServerChanged();
    if (next) markServerAttentionRead(next);
    // 모든 스토어 초기화와 버킷 전환이 끝난 뒤 정식 활성 서버 구독자와 단일 재연결 신호를 깨운다.
    activeServerController.notifySwitch();
    notifySseActiveServerChanged(next, { switched: hadPrevious });
  }));
  if (slots.shell.onBrowserOpenHandoff) {
    cleanups.push(slots.shell.onBrowserOpenHandoff((payload) => {
      const targetConnectionId = payload.connectionId ?? slots.connections.home?.id ?? null;
      if (targetConnectionId && serverRegistry.activeId.get() !== targetConnectionId) {
        serverRegistry.select(targetConnectionId);
      }
      closeSettingsModal();
      closeObjectiveSearch();
      suspendTheWorld();
      closeStageView();
      if (payload.objectiveId) {
        syncSelectedObjectiveInConsole(payload.commodoreId ?? null, payload.objectiveId);
      } else if (payload.commodoreId) {
        syncSelectedCommodoreInConsole(payload.commodoreId);
      }
      const resolvedCommodoreId = payload.commodoreId
        ?? (payload.objectiveId ? (findAnyObjective(payload.objectiveId)?.commodoreId ?? null) : null);
      if (resolvedCommodoreId) {
        selectBrowserSpaceForCommodore(resolvedCommodoreId);
      }
      openBrowserWindow();
    }));
  }

  cleanups.push(bindMobileAppearanceSlots(slots, boundActiveStore?.connection ?? null, storage));

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <MountedScreenShell
        windowState={windowState}
        screenRoot={root}
        slots={slots}
        storage={storage}
        layoutPolicy={layoutPolicy}
        registry={serverRegistry}
        serverAccess={activeServerController}
        monitoringNoticeStore={monitoringNoticeStore}
      />
    </StrictMode>,
  );

  let unmounted = false;
  return {
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      cancelPendingSwitchGlobalReconnect();
      closeAddServerModal();
      clearPendingServerJump();
      reactRoot.unmount();
      resetPaneWidthCache();
      resetRailStoreHydration();
      resetMobileStoreSession();
      resetServerRouteSession();
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try { cleanups[i]!(); } catch { /* ignore */ }
      }
      serverRegistry.disposeAll();
      layoutPolicy.dispose();
      storage.dispose();
      notifyDesktopShellSlotsChanged();
    },
    storage,
    servers: serverRegistry,
  };
}
