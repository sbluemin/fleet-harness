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
import {
  applyExternalTheme,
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
import { preloadObjectiveRecordsDesktop } from "../../../../features/workbench/client/workbench.js";
import { closeCommanderRowMenu } from "../../../../features/workbench/client/sidebar/commander-row-menu-store.js";
import { ComposerTopEntriesProvider } from "../../../../features/execution/client/agent/chat/composer-top-entries.js";
import { closeTheaterInbox } from "../../../../features/commodore/client/theaters/theater-inbox/store.js";

import { closeMobileChoice } from "../chrome/mobile/mobile-choice-store.js";
import { closeMobileSheets, resetMobileStoreSession } from "../chrome/mobile/mobile-store.js";
import { clearMobileSubScreens } from "../chrome/mobile/mobile-subscreen-store.js";
import { clearMobileToast } from "../chrome/mobile/mobile-toast.js";
import { resetPaneWidthCache } from "../chrome/pane/pane-width-store.js";
import { hydrateRailStoreFromStorage, resetRailStoreHydration } from "../chrome/rail/rail-store.js";
import { clearDeviceLocale, resolveDeviceLocale, setDeviceLocale, useConsoleLocale, useT } from "../i18n/index.js";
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
import { closeStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { openBrowserWindow, selectBrowserSpaceForCommodore } from "../../../../features/browser/client/browser-surface.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { keepFleetReady } from "../integration/fleet-boot.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../integration/objective-records-sse.js";
import {
  closeFeatureCardsReplay,
  closeFleetAtAGlance,
  closeKeyboardShortcuts,
  closeObjectiveSearch,
  closeChromeWindows,
  closeWhatsNew,
  hydrateStoreFromStorage,
  migrateStoredCommissioningSeen,
  readServerInjectedTheme,
  readStoredThemeHint,
  setActiveTheme,
  setChromeState,
  setServerConsoleState,
} from "../integration/store.js";
import { useConsoleState } from "../hooks/use-store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import { readTokenColorHex } from "../runtime/appearance-color.js";
import { describeServerAddResult } from "../runtime/server-add-result.js";
import {
  closeAddServerModal,
  openAddServerModal,
  subscribeServerAddNotice,
  useAddServerModalState,
} from "../runtime/server-navigation.js";
import { getConversationMachine, subscribeConversationMachine } from "../runtime/conversation-machine.js";
import { bindFleet, getFleetLead, getFleetMachines, onEveryMachine, subscribeFleet, subscribeFleetLead, useFleetLead } from "../runtime/fleet.js";
import {
  registerServerBootHook,
  useServerBootState,
} from "../runtime/server-boot.js";
import {
  bindServerRouteNavigator,
  claimInitialServerRoute,
  resetServerRouteSession,
  switchServerRoute,
} from "../runtime/server-route.js";
import {
  ScreenRuntimeProvider,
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
  type ServerStore,
  type ServerStoreRegistry,
} from "../runtime/server-store.js";
import { createWindowState, type WindowState } from "./window-state.js";
import { App, InstalledFeatures } from "./app.js";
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
  const lead = useFleetLead();
  const consoleState = useConsoleState();
  const viewMode = useScreenViewMode();
  const mobileAppearance = useMobileAppearance();
  const locale = useConsoleLocale();
  const homeStore = slots.connections.home ? registry.get(slots.connections.home.id) : null;
  const displaySettingsOwner = homeStore ?? lead;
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
  // 같은 소유자(홈 우선, 없으면 함대의 대표)에서 전역 설정 language가 바뀐 경우에만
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
          onAdded={(id) => registry.openFleet(id)}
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
 * 작업 영역(`.screen-workbench-body`) 안 멈춤 오버레이(`design.md` 2.2·2.3절).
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
  setServerConsoleState(getFleetLead(), { onboardingOpen: false });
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

/** 대표 말고도 지금 쓸 수 있는 머신이 있는가. */
function useOtherMachineOpen(lead: ServerStore): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const offs = [subscribeFleet(listener), onEveryMachine((server) => server.connection.status.subscribe(listener))];
    return () => { for (const off of offs) off(); };
  }, []);
  const read = useCallback(() => getFleetMachines(lead).some((server) => server !== lead && server.connection.status.get() === "open"), [lead]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * 함대 하나의 화면. 대표가 끊기고 쓸 수 있는 머신도 없을 때만 화면을 덮는다. 다른 머신이 끊기면 그 머신의 대화 칸에만 알린다.
 * 다른 함대로 가면 통째로 새로 선다(`key`).
 */
function FleetAppHost({
  lead: store,
  onAddNotice,
  onReady,
}: {
  readonly lead: ServerStore;
  readonly onReady: () => void;
  readonly onAddNotice: (result: ServerAddFailure) => void;
}) {
  const slots = useScreenSlots();
  const viewMode = useScreenViewMode();
  const t = useT();
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const bootState = useServerBootState(store);
  // 이 기기의 함대로 돌아갈 길이 있거나 함대의 다른 머신이 살아 있으면, 화면을 덮지 않고 대화 칸에서만 연결을 되살린다.
  const otherMachineOpen = useOtherMachineOpen(store);
  const keepsShell = otherMachineOpen
    || slots.connections.home !== null && store.connection !== slots.connections.home && viewMode.effective !== "mobile";
  const isIncompatible = status === "incompatible";
  // 재연결 중에는 저장된 테마와 언어로 화면을 바로 그린다. 열린 서버만 첫 설정을 기다린다.
  const bootingSettings = status === "open" && !bootState.settingsBooted;
  const ready = status === "reconnecting" || (status === "open" && bootState.settingsBooted);
  const [hasMountedApp, setHasMountedApp] = useState(ready);
  const appLayerRef = useRef<HTMLDivElement | null>(null);
  const shouldMountApp = keepsShell || (!isIncompatible && (hasMountedApp || ready));
  const showStopOverlay = !keepsShell && shouldMountApp && (status === "closed" || status === "unauthorized" || status === "connecting");
  const opaqueOverlay = status === "unauthorized" || !bootState.everOpened;
  useLayoutEffect(() => { if (shouldMountApp) onReady(); }, [onReady, shouldMountApp]);
  const showConnectingCard = useDelayedReveal(!shouldMountApp && (status === "connecting" || bootingSettings));

  useEffect(() => {
    if (ready) setHasMountedApp(true);
    else if (isIncompatible) setHasMountedApp(false);
  }, [ready, isIncompatible]);

  useLayoutEffect(() => {
    const appLayer = appLayerRef.current;
    if (appLayer) {
      (appLayer as HTMLElement & { inert: boolean }).inert = showStopOverlay;
      if (showStopOverlay) appLayer.setAttribute("inert", "");
      else appLayer.removeAttribute("inert");
    }
    if (showStopOverlay) dismissAllForStopOverlay();
  }, [showStopOverlay]);

  useEffect(() => {
    if (bootState.settingsBooted) void migrateStoredCommissioningSeen().catch(() => false);
  }, [bootState.settingsBooted]);

  // 첫 의미 있는 프레임 완료 시 signalReady를 1회 호출한다.
  useEffect(() => {
    const waiting = status === "connecting" || bootingSettings;
    if (waiting && !keepsShell && !showConnectingCard) return undefined;
    const immediate = waiting || status !== "open" || showStopOverlay;
    return announceDesktopReady({ signalReady: slots.shell.signalReady, ...(immediate ? { immediate: true } : {}) });
  }, [slots.shell.signalReady, status, bootingSettings, showConnectingCard, showStopOverlay, keepsShell]);

  if (!shouldMountApp) {
    if ((status === "connecting" || bootingSettings) && !showConnectingCard) return null;
    return <StoppedConnectionScreen store={store} onAddNotice={onAddNotice} />;
  }

  return (
    <div className="screen-workbench-body" data-stop-overlay-open={showStopOverlay ? "true" : undefined}>
      <div
        ref={appLayerRef}
        className="screen-workbench-app"
        aria-hidden={showStopOverlay ? "true" : undefined}
      >
        {access === "monitoring" ? (
          <div className="screen-monitoring-bar" role="status">
            {t("screen.monitoring.banner")}
          </div>
        ) : null}
        <App managed={slots.shell.managed} stopOverlayOpen={showStopOverlay} />
      </div>
      {showStopOverlay ? (
        <StoppedConnectionOverlay store={store} opaque={opaqueOverlay} onAddNotice={onAddNotice} />
      ) : null}
    </div>
  );
}

/**
 * `<BrowserRouter>` 바로 아래 상주하며 `server-route.ts`에 `navigate`를 묶는다.
 * `<App />`이 아직 마운트되지 않았거나 멈춤 화면에 있어도 다른 함대로 가면 라우터 위치를 함께 옮긴다.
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
  const lead = useFleetLead();
  const t = useT();
  const [featureRegistry, setFeatureRegistry] = useState<FeatureRegistry | null>(null);
  const [externalAddNotice, setExternalAddNotice] = useState<{ readonly result: ServerAddFailure; readonly nonce: number } | null>(null);
  const externalAddNoticeSeqRef = useRef(0);
  const showLoadingCard = useDelayedReveal(lead !== null && featureRegistry === null);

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
        registry.openFleet(result.id);
        return;
      }
      if (result.reason === "approval_canceled") {
        return;
      }
      if (result.reason === "remote_host_is_self") {
        if (slots.connections.home) registry.openFleet(slots.connections.home.id);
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
    return bindMobileAppearanceSlots(slots, lead?.connection ?? null, storage);
  }, [lead, slots, storage]);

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
    if (lead !== null) return;
    return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
  }, [lead, slots.shell.signalReady]);

  const [appReady, setAppReady] = useState(false);
  const markAppReady = useCallback(() => setAppReady(true), []);

  const content = useMemo(() => {
    if (lead === null) return <ZeroConnectionsScreen onAddNotice={showAddNotice} />;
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
      <FeatureRegistryProvider value={featureRegistry}>
        <ComposerTopEntriesProvider value={featureRegistry.composerTopEntries ?? []}>
          <GroupClusterProvider value={featureRegistry.objectiveRecordClusters}>
            {/* 첫 화면이 설 때 한 번. 함대마다 새로 서는 화면 밖에 둔다. */}
            {appReady ? <InstalledFeatures /> : null}
            <FleetAppHost key={lead.id} lead={lead} onAddNotice={showAddNotice} onReady={markAppReady} />
          </GroupClusterProvider>
        </ComposerTopEntriesProvider>
      </FeatureRegistryProvider>
    );
  }, [appReady, lead, featureRegistry, markAppReady, showAddNotice, showLoadingCard, t]);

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
          key={addServerModal.initialStep}
          mode={addServerModal.initialStep === "link" ? "fleet" : "machine"}
          jobPlace={addServerModal.jobPlace}
          onClose={closeAddServerModal}
        />
      ) : <ServerSetupNotice onOpen={(jobPlace) => openAddServerModal({ jobPlace })} />}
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
  monitoringNoticeStore,
}: {
  readonly windowState: WindowState | null;
  readonly screenRoot: HTMLElement;
  readonly slots: ScreenSlots;
  readonly storage: ReturnType<typeof createScreenStorage>;
  readonly layoutPolicy: ReturnType<typeof createLayoutPolicyStore>;
  readonly registry: ReturnType<typeof createServerStoreRegistry>;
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
    () => ({ slots, storage, servers: registry, layout: layoutPolicy }),
    [slots, storage, layoutPolicy, registry],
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
  // 호스트가 보낸 선택은 돌려보내지 않는다.
  let following = false;
  let followedId: string | null = state.host.initialTarget.connectionId ?? slots.connections.home?.id ?? null;
  const offFleet = servers.leadId.subscribe(() => {
    const id = servers.leadId.get();
    if (following || !id || state.store.get().form === "away") return;
    // 호스트의 답을 기다리는 동안 대화가 빠졌다 다시 서지 않게, 창의 대상을 먼저 옮긴다.
    state.store.moveServer(id);
    state.host.onSelectServer?.(id);
  });
  return {
    setTarget(target) {
      if (disposed) return;
      const id = target.connectionId ?? slots.connections.home?.id ?? null;
      following = true;
      try {
        // 호스트는 자리만 바뀌어도 같은 대상을 다시 보낸다. 대상이 바뀐 때만 그 함대로 간다. 대화의 머신은 대화를 여는 쪽이 정한다.
        if (target.talk.form !== "away" && id && id !== followedId) {
          followedId = id;
          servers.openFleet(id);
        }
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
      setChromeState({ activeTheme: theme });
      applyExternalTheme(theme);
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      offFleet();
      unmount();
    },
  };
}

/** 시험이 마운트한 화면의 서버 등록부를 명시적으로 넘겨받는 핸들. UI 조작이 아니라 런타임 계약(`servers.openFleet`)을 직접 부른다. */
export interface ScreenTestMount extends ScreenHandle {
  readonly servers: Pick<ServerStoreRegistry, "all" | "leadId" | "get" | "getLead" | "openFleet">;
}

/**
 * 함대를 오가는 것이 계약인 시험용 마운트 — `mountScreen`과 같은 조립을 하고 그 마운트의 서버 등록부를 돌려준다.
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
  if (targetId) serverRegistry.openFleet(targetId);

  const cleanups: Array<() => void> = [];
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  cleanups.push(bindFleet(serverRegistry));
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
      const targetServer = targetConnectionId === null ? null : serverRegistry.get(targetConnectionId);
      if (targetServer) serverRegistry.openFleet(targetServer.id);
      if (screen?.surface === "admiral" || screen?.surface === "taskforce" || screen?.surface === "flow" || screen?.surface === "archive") {
        if (!targetServer) return;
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
        openModelsPage(screen.section, targetServer);
        return;
      }
      if (objectiveId || commodoreId) {
        closeSettingsModal();
        closeObjectiveSearch();
      }
      if (objectiveId) {
        syncSelectedObjectiveInConsole(commodoreId, objectiveId, targetServer);
      } else if (commodoreId) {
        if (askId && !targetServer) return;
        syncSelectedCommodoreInConsole(commodoreId, askId, targetServer);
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
  const initialLead = serverRegistry.getLead();
  if (initialLead !== null) claimInitialServerRoute(initialLead, routeBase);
  hydrateRailStoreFromStorage();
  cleanups.push(registerServerBootHook("updates:progress", (server) => {
    const updates = getServerUpdateStore(server);
    updates.hydrateUpdateProgress();
    const offEvent = subscribeServerConsoleChannel(server, "update:available", updates.hydrateUpdateProgress);
    const offReconnect = subscribeServerConsoleReconnect(server, updates.hydrateUpdateProgress);
    return () => { offEvent(); offReconnect(); };
  }));
  // 대표와 연 대화의 머신에 보내는 요청을 먼저 보낸다.
  const arrangeFront = (): void => {
    const lead = serverRegistry.getLead();
    const machine = getConversationMachine();
    serverRegistry.requestGate.setFront(lead === null ? [] : machine === null || machine === lead ? [lead.id] : [lead.id, machine.id]);
  };
  arrangeFront();
  cleanups.push(subscribeConversationMachine(arrangeFront));
  // 액세스 링크로 다른 함대에 가면 화면을 통째로 바꾼다. 열린 창을 닫고 그 함대에서 보던 주소로 간다.
  cleanups.push(subscribeFleetLead((lead, previous) => {
    closeChromeWindows();
    closeMobileChoice();
    clearMobileSubScreens();
    clearMobileToast();
    dismissPopupsForStopOverlay();
    abortReleaseNotesFetch();
    closeCommanderRowMenu();
    closeApprovalList();
    closeSettingsModal();
    switchServerRoute(previous, lead, routeBase);
  }));
  cleanups.push(keepFleetReady());
  if (slots.shell.onBrowserOpenHandoff) {
    cleanups.push(slots.shell.onBrowserOpenHandoff((payload) => {
      const targetConnectionId = payload.connectionId ?? slots.connections.home?.id ?? null;
      const targetServer = targetConnectionId === null ? null : serverRegistry.get(targetConnectionId);
      if (targetServer) serverRegistry.openFleet(targetServer.id);
      closeSettingsModal();
      closeObjectiveSearch();
      suspendTheWorld();
      closeStageView();
      // 보낸 머신의 목록을 아직 읽지 못했어도 그 머신에서 연다.
      if (payload.objectiveId) {
        syncSelectedObjectiveInConsole(payload.commodoreId ?? null, payload.objectiveId, targetServer);
      } else if (payload.commodoreId) {
        syncSelectedCommodoreInConsole(payload.commodoreId, undefined, targetServer);
      }
      const server = targetServer ?? getConversationMachine();
      const resolvedCommodoreId = payload.commodoreId
        ?? (payload.objectiveId ? (findAnyObjective(payload.objectiveId, server)?.commodoreId ?? null) : null);
      if (resolvedCommodoreId) selectBrowserSpaceForCommodore(resolvedCommodoreId, server);
      openBrowserWindow(server);
    }));
  }

  cleanups.push(bindMobileAppearanceSlots(slots, initialLead?.connection ?? null, storage));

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
        monitoringNoticeStore={monitoringNoticeStore}
      />
    </StrictMode>,
  );

  let unmounted = false;
  return {
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      closeAddServerModal();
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
