import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";

import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter, MemoryRouter } from "react-router-dom";

import "../styles/theme.css";
import "../styles/mobile-press.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/settings/client/settings-pane.css";
import "../../../../features/remote-access/client/console-section.css";

import type { MountScreen, ScreenHandle, ScreenSlots, TitleBar } from "../../../../slots/index.js";
import { fetchGlobalSettingsState } from "../../../../features/settings/client/global-settings-api.js";
import { failGlobalSettingsLoad, hydrateGlobalSettings, useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { installModelRosterSync } from "../../../../features/ai-gateway/client/model-roster-store.js";
import { bindGroupClusterSource, GroupClusterProvider } from "../../../../features/execution/client/agent/chat/group-timeline-store.js";
import { bindConversationSurfaceLayout } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { closeTheaterInbox, readTheaterInboxState } from "../../../../features/workspace/client/theater-inbox/store.js";
import { ComposerTopEntriesProvider } from "../../../../features/execution/client/agent/chat/composer-top-entries.js";

import { getRailStoreSnapshot } from "../chrome/rail/rail-store.js";
import { resolveDeviceLocale, setDeviceLocale, useConsoleLocale } from "../i18n/index.js";
import { resetBootSnapshots, startBootSnapshots } from "../integration/boot-schedule.js";
import { announceDesktopReady } from "../integration/desktop-ready.js";
import { notifyDesktopShellSlotsChanged } from "../integration/desktop-shell.js";
import { bindDesktopShellUpdateSlot } from "../integration/desktop-shell-update.js";
import { FeatureRegistryProvider, loadFeatureRegistry, type FeatureRegistry } from "../integration/feature-registry.js";
import { bindMobileAppearanceSlots, installMobileAppearance, useMobileAppearance } from "../integration/mobile-appearance-store.js";
import { installModalOpenMarker } from "../integration/modal-open-marker.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { installObjectiveArchive } from "../integration/objective-archive.js";
import { connectObjectiveRecordsSse, disconnectObjectiveRecordsSse, subscribeConsoleChannel } from "../integration/objective-records-sse.js";
import {
  migrateStoredCommissioningSeen,
  readServerInjectedTheme,
  readStoredThemeHint,
  resetConsoleStoreForConnectionSwitch,
  setActiveTheme,
} from "../integration/store.js";
import { useConsoleState } from "../hooks/use-store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import {
  ScreenRuntimeProvider,
  useActiveServerStore,
  useScreenSlots,
  useScreenStorage,
  useScreenViewMode,
  useServerRegistry,
  useServerStores,
  useSlotValue,
} from "../runtime/screen-context.js";
import { createScreenStorage, LOCALE_STORAGE_KEY } from "../runtime/screen-storage.js";
import {
  createServerStoreRegistry,
  isConnectionStoppedError,
  judgeConnectionCompatibility,
  resolveServerMark,
  type ServerStore,
} from "../runtime/server-store.js";
import {
  bindTransitionalServer,
  bindTransitionalSlots,
  bindTransitionalStorage,
} from "../runtime/transitional/index.js";
import { App } from "./app.js";

const DEFAULT_TITLE_BAR_BAND_PX = 52;
const TITLEBAR_CSS_VARS = [
  "--titlebar-band-height",
  "--titlebar-leading-width",
  "--titlebar-leading-height",
  "--titlebar-trailing-width",
  "--titlebar-trailing-height",
] as const;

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

function readTokenColor(name: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function ScreenAppearanceBridge() {
  const slots = useScreenSlots();
  const storage = useScreenStorage();
  const consoleState = useConsoleState();
  const viewMode = useScreenViewMode();
  const mobileAppearance = useMobileAppearance();
  const locale = useConsoleLocale();
  const globalSettings = useGlobalSettingsStore();

  useEffect(() => {
    const effectiveLocale = locale;
    if (typeof document !== "undefined") document.documentElement.lang = effectiveLocale;
    slots.shell.setLocale(effectiveLocale);
  }, [locale, slots]);

  // 처음 붙은 서버의 언어 설정이 있고 기기 키가 아직 없으면 한 번 채워 둔다(지휘관 결정).
  useEffect(() => {
    const lang = globalSettings.state?.language;
    if ((lang === "en" || lang === "ko") && storage.device.get(LOCALE_STORAGE_KEY) === null) {
      setDeviceLocale(lang, storage);
    }
  }, [globalSettings.state?.language, storage]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.dataset.viewMode = viewMode.effective;
    }
    const scheme: "dark" | "light" = viewMode.effective === "mobile"
      ? mobileAppearance.scheme
      : consoleState.activeTheme;
    const isLight = scheme === "light";
    const bgFallback = isLight ? "#f5f4f0" : "#111318";
    const fgFallback = isLight ? "#181a1f" : "#f0efe9";
    const bg = readTokenColor("--bg", bgFallback);
    const bgDeep = readTokenColor("--bg-deep", bg);
    const surface = readTokenColor("--surface", bg);
    const scrim = readTokenColor("--scrim", isLight ? "rgba(0,0,0,0.32)" : "rgba(0,0,0,0.55)");
    const foreground = readTokenColor("--text-primary", fgFallback);
    slots.shell.setAppearance({
      scheme,
      background: bg,
      foreground,
      surfaces: { bg, bgDeep, surface, scrim },
    });
  }, [consoleState.activeTheme, mobileAppearance.scheme, slots, viewMode.effective]);

  return null;
}

function AddServerForm({
  onAdded,
  submitLabel,
  placeholder,
}: {
  readonly onAdded?: (id: string) => void;
  readonly submitLabel: string;
  readonly placeholder: string;
}) {
  const slots = useScreenSlots();
  const manage = slots.connections.manage;
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!manage) return null;

  const submit = async (raw: string): Promise<void> => {
    const trimmed = raw.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await manage.add(trimmed);
      if (result.ok) {
        setLink("");
        onAdded?.(result.id);
      } else {
        setError(result.reason);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const scan = async (): Promise<void> => {
    if (!manage.scanAccessLink || busy) return;
    const scanned = await manage.scanAccessLink();
    if (scanned) await submit(scanned);
  };

  return (
    <form
      className="screen-server-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(link);
      }}
    >
      <input
        type="text"
        className="screen-server-add-input"
        value={link}
        onChange={(event) => setLink(event.target.value)}
        placeholder={placeholder}
        disabled={busy}
      />
      <div className="screen-server-add-actions">
        <button type="submit" className="screen-server-btn is-primary" disabled={busy || link.trim().length === 0}>
          {submitLabel}
        </button>
        {manage.scanAccessLink ? (
          <button type="button" className="screen-server-btn" disabled={busy} onClick={() => { void scan(); }}>
            QR
          </button>
        ) : null}
      </div>
      {error ? <p className="screen-server-error" role="alert">{error}</p> : null}
    </form>
  );
}

function ServerRowChip({
  store,
  active,
  onSelect,
}: {
  readonly store: ServerStore;
  readonly active: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const status = useSlotValue(store.connection.status);
  const mark = resolveServerMark(store.connection);
  const locale = useConsoleLocale();
  const isKo = locale === "ko";

  return (
    <div className={`screen-server-chip${active ? " is-active" : ""}`} data-status={status}>
      <button
        type="button"
        className="screen-server-chip-main"
        aria-current={active ? "true" : undefined}
        onClick={() => onSelect(store.id)}
      >
        <span className="screen-server-mark" data-tone={mark.tone} aria-hidden="true">{mark.letters}</span>
        <span className="screen-server-copy">
          <span className="screen-server-label">{label}</span>
          {detail !== null ? <span className="screen-server-detail">{detail}</span> : null}
        </span>
        <span className="screen-server-dot" data-status={status} aria-hidden="true" />
      </button>
      {status === "closed" ? (
        <button
          type="button"
          className="screen-server-reopen-btn"
          onClick={() => store.reopenByUser()}
        >
          {isKo ? "다시 연결" : "Reconnect"}
        </button>
      ) : null}
    </div>
  );
}

function MinimalServerSwitcherBar({ stores, activeId }: { readonly stores: readonly ServerStore[]; readonly activeId: string | null }) {
  const registry = useServerRegistry();
  const slots = useScreenSlots();
  if (stores.length <= 1 && slots.connections.manage === null) return null;
  if (stores.length === 0) return null;
  return (
    <nav className="screen-server-bar" aria-label="Servers">
      {stores.map((store) => (
        <ServerRowChip
          key={store.id}
          store={store}
          active={store.id === activeId}
          onSelect={(id) => registry.select(id)}
        />
      ))}
    </nav>
  );
}

function ZeroConnectionsScreen() {
  const locale = useConsoleLocale();
  const registry = useServerRegistry();
  const isKo = locale === "ko";
  return (
    <section className="screen-status-shell" role="main" data-screen-state="empty">
      <div className="screen-status-card">
        <span className="screen-brand-badge" data-fleet-brand-mark="true" aria-hidden="true">F</span>
        <h1>{isKo ? "연결된 Fleet 서버가 없습니다" : "No Fleet servers connected"}</h1>
        <p>{isKo ? "액세스 링크를 입력하거나 QR을 스캔해 서버를 추가하세요." : "Enter an access link or scan a QR code to connect a server."}</p>
        <AddServerForm
          submitLabel={isKo ? "서버 추가" : "Add server"}
          placeholder={isKo ? "액세스 링크 붙여넣기" : "Paste access link"}
          onAdded={(id) => registry.select(id)}
        />
      </div>
    </section>
  );
}

function StoppedConnectionScreen({ store }: { readonly store: ServerStore }) {
  const slots = useScreenSlots();
  const registry = useServerRegistry();
  const locale = useConsoleLocale();
  const isKo = locale === "ko";
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const status = useSlotValue(store.connection.status);
  useSlotValue(store.connection.contract);
  const mark = resolveServerMark(store.connection);
  const compatibility = judgeConnectionCompatibility(store.connection);

  return (
    <section className="screen-status-shell" role="main" data-screen-state={status}>
      <div className="screen-status-card">
        <span className="screen-server-mark is-large" data-tone={mark.tone} data-fleet-brand-mark="true" aria-hidden="true">{mark.letters}</span>
        <h1>{label}</h1>
        {detail !== null ? <p className="screen-status-detail">{detail}</p> : null}

        {status === "closed" ? (
          <>
            <p>{isKo ? "서버에서 연결을 끊었습니다. 다시 연결을 누르면 새로 붙습니다." : "Disconnected by the server. Click Reconnect to attach again."}</p>
            <button type="button" className="screen-server-btn is-primary" onClick={() => store.reopenByUser()}>
              {isKo ? "다시 연결" : "Reconnect"}
            </button>
          </>
        ) : status === "unauthorized" ? (
          <>
            <p>{isKo ? "다시 페어링이 필요합니다. 새 액세스 링크로 연결하면 이 서버의 화면 상태가 유지됩니다." : "Re-pairing is required. Connect with a new access link to keep this server's screen state."}</p>
            <AddServerForm
              submitLabel={isKo ? "다시 페어링" : "Re-pair"}
              placeholder={isKo ? "새 액세스 링크 붙여넣기" : "Paste new access link"}
              onAdded={(id) => registry.select(id)}
            />
          </>
        ) : status === "incompatible" ? (
          <>
            <p>
              {compatibility === "update-screen"
                ? (isKo ? "이 앱을 최신 버전으로 업데이트해야 이 서버와 연결할 수 있습니다." : "Update this app to connect to this server.")
                : (isKo ? "서버의 Fleet Console을 최신 버전으로 업데이트해야 연결할 수 있습니다." : "Update Fleet Console on this server to connect.")}
            </p>
            {compatibility === "update-screen" && slots.updates ? (
              <button type="button" className="screen-server-btn is-primary" onClick={() => { void slots.updates?.install(); }}>
                {isKo ? "앱 업데이트" : "Update app"}
              </button>
            ) : null}
          </>
        ) : (
          <p>{isKo ? "서버에 연결하는 중..." : "Connecting to server..."}</p>
        )}
      </div>
    </section>
  );
}

function ActiveServerAppHost({
  store,
  registry,
}: {
  readonly store: ServerStore;
  readonly registry: FeatureRegistry;
}) {
  const slots = useScreenSlots();
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const locale = useConsoleLocale();
  const isKo = locale === "ko";
  const [settingsBootedFor, setSettingsBootedFor] = useState<string | null>(null);

  useEffect(() => {
    if (status !== "open" && status !== "reconnecting") return;
    let cancelled = false;
    const controller = new AbortController();

    startBootSnapshots();
    connectObjectiveRecordsSse();

    void fetchGlobalSettingsState(controller.signal)
      .then((settings) => {
        if (cancelled) return;
        setActiveTheme(settings.theme);
        hydrateGlobalSettings(settings);
        void migrateStoredCommissioningSeen();
      })
      .catch((error: unknown) => {
        if (cancelled || isConnectionStoppedError(error)) return;
        failGlobalSettingsLoad(error);
      })
      .finally(() => {
        if (!cancelled) setSettingsBootedFor(store.id);
      });

    return () => {
      cancelled = true;
      controller.abort();
      disconnectObjectiveRecordsSse();
    };
  }, [store.id, status === "open" || status === "reconnecting"]);

  // 첫 의미 있는 프레임 완료 시 signalReady를 1회 호출한다.
  useEffect(() => {
    if (status === "closed" || status === "unauthorized" || status === "incompatible" || status === "connecting") {
      return announceDesktopReady({ signalReady: slots.shell.signalReady, immediate: true });
    }
    return announceDesktopReady({ signalReady: slots.shell.signalReady });
  }, [slots.shell.signalReady, status, store.id, settingsBootedFor]);

  if (status === "closed" || status === "unauthorized" || status === "incompatible" || status === "connecting") {
    return <StoppedConnectionScreen store={store} />;
  }

  return (
    <>
      {access === "monitoring" ? (
        <div className="screen-monitoring-bar" role="status">
          {isKo ? "읽기 전용(모니터링) 연결" : "Read-only (monitoring) connection"}
        </div>
      ) : null}
      <FeatureRegistryProvider value={registry}>
        <ComposerTopEntriesProvider value={registry.composerTopEntries}>
          <GroupClusterProvider value={registry.objectiveRecordClusters}>
            <App key={store.id} managed={slots.shell.managed} connectionId={store.id} />
          </GroupClusterProvider>
        </ComposerTopEntriesProvider>
      </FeatureRegistryProvider>
    </>
  );
}

function MountedScreenRoot({
  monitoringNotice,
  onDismissMonitoringNotice,
}: {
  readonly monitoringNotice: string | null;
  readonly onDismissMonitoringNotice: () => void;
}) {
  const slots = useScreenSlots();
  const storage = useScreenStorage();
  const stores = useServerStores();
  const activeStore = useActiveServerStore();
  const locale = useConsoleLocale();
  const [featureRegistry, setFeatureRegistry] = useState<FeatureRegistry | null>(null);

  useEffect(() => {
    return bindMobileAppearanceSlots(slots, activeStore?.connection ?? null, storage);
  }, [activeStore, slots, storage]);

  useEffect(() => {
    let cancelled = false;
    void loadFeatureRegistry().then((registry) => {
      if (cancelled) return;
      bindConversationSurfaceLayout({
        onLeaveDesktop: (surface) => {
          const descriptor = registry.conversationSurfaces.find((candidate) => candidate.id === surface.surfaceId);
          if (!descriptor?.onLeaveDesktop) return;
          const tabId = getRailStoreSnapshot().activePanelId;
          if (readTheaterInboxState()?.theaterId === surface.params.theaterId) closeTheaterInbox();
          descriptor.onLeaveDesktop({ params: surface.params, tabId });
        },
      });
      bindGroupClusterSource(registry.objectiveRecordClusters);
      installObjectiveArchive(subscribeConsoleChannel);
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
    if (activeStore === null) return <ZeroConnectionsScreen />;
    if (!featureRegistry) {
      return (
        <section className="screen-status-shell" role="main" data-screen-state="loading">
          <div className="screen-status-card">
            <span className="screen-brand-badge" data-fleet-brand-mark="true" aria-hidden="true">F</span>
            <p>{locale === "ko" ? "화면을 준비하는 중..." : "Loading Fleet Console..."}</p>
          </div>
        </section>
      );
    }
    return <ActiveServerAppHost key={activeStore.id} store={activeStore} registry={featureRegistry} />;
  }, [activeStore, featureRegistry, locale]);

  const routerContent = (
    <div className="screen-root-frame">
      <ScreenAppearanceBridge />
      <MinimalServerSwitcherBar stores={stores} activeId={activeStore?.id ?? null} />
      {monitoringNotice ? (
        <div className="screen-readonly-notice" role="status" aria-live="polite">
          <span>{monitoringNotice}</span>
          <button type="button" onClick={onDismissMonitoringNotice} aria-label="Dismiss">×</button>
        </div>
      ) : null}
      <div className="screen-root-body">{content}</div>
    </div>
  );

  // 단일 서버 웹 탭(`manage === null`)이 `/console` 경로에서 열렸을 때만 브라우저 URL 라우팅을 유지한다.
  // 다중 서버 런타임(`manage !== null`)이나 `/console` 밖 호스트(테스트·임베디드 셸)는 메모리 라우터를 쓴다.
  const useConsoleBrowserRouter = slots.connections.manage === null
    && typeof window !== "undefined"
    && (window.location.pathname === "/console" || window.location.pathname.startsWith("/console/"));
  return useConsoleBrowserRouter
    ? <BrowserRouter basename="/console">{routerContent}</BrowserRouter>
    : <MemoryRouter initialEntries={["/objectives"]}>{routerContent}</MemoryRouter>;
}

function MountedScreenShell({
  screenRoot,
  slots,
  storage,
  layoutPolicy,
  registry,
}: {
  readonly screenRoot: HTMLElement;
  readonly slots: ScreenSlots;
  readonly storage: ReturnType<typeof createScreenStorage>;
  readonly layoutPolicy: ReturnType<typeof createLayoutPolicyStore>;
  readonly registry: ReturnType<typeof createServerStoreRegistry>;
}) {
  const [monitoringNotice, setMonitoringNotice] = useState<string | null>(null);
  const dismissMonitoringNotice = useCallback(() => setMonitoringNotice(null), []);

  useEffect(() => {
    if (!monitoringNotice) return;
    const timer = setTimeout(() => setMonitoringNotice(null), 5_000);
    return () => clearTimeout(timer);
  }, [monitoringNotice]);

  // `onMonitoringReadOnly`는 mountScreen에서 등록한 콜백으로 전달되지만, 컴포넌트에서도 안내 상태를 구독한다.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ readonly message?: string }>).detail;
      setMonitoringNotice(detail?.message ?? "This connection is read-only (monitoring).");
    };
    if (typeof window === "undefined") return;
    window.addEventListener("fleet-screen:monitoring-readonly", handler);
    return () => window.removeEventListener("fleet-screen:monitoring-readonly", handler);
  }, []);

  const runtimeValue = useMemo(
    () => ({ slots, storage, servers: registry, layout: layoutPolicy }),
    [slots, storage, layoutPolicy, registry],
  );

  return (
    <ScreenRuntimeProvider value={runtimeValue}>
      <ScreenPopupLayerProvider screenRoot={screenRoot}>
        <MountedScreenRoot
          monitoringNotice={monitoringNotice}
          onDismissMonitoringNotice={dismissMonitoringNotice}
        />
      </ScreenPopupLayerProvider>
    </ScreenRuntimeProvider>
  );
}

/**
 * 공용 화면 조립 진입점(계약 6절 `MountScreen`).
 *
 * 웹·Desktop·Mobile 진입점이 각자의 6자리(`slots`)를 넘기면, 이 함수가 저장소 창구·배치 정책·
 * 서버별 상태 등록부·타이틀바 컷아웃·언어 알림·진짜 `App` 트리를 마운트하고 `unmount()`를 돌려준다.
 */
export const mountScreen: MountScreen = (root: HTMLElement, slots: ScreenSlots): ScreenHandle => {
  const storage = createScreenStorage({ backend: slots.shell.storage });
  const layoutPolicy = createLayoutPolicyStore(slots.shell.layout);
  const serverRegistry = createServerStoreRegistry({
    connections: slots.connections,
    screenStorage: storage,
    onMonitoringReadOnly: () => {
      if (typeof window !== "undefined") {
        const locale = resolveDeviceLocale(null, storage);
        const message = locale === "ko"
          ? "읽기 전용(모니터링) 연결에서는 변경할 수 없습니다."
          : "Changes are not allowed on a read-only (monitoring) connection.";
        window.dispatchEvent(new CustomEvent("fleet-screen:monitoring-readonly", { detail: { message } }));
      }
    },
  });

  const cleanups: Array<() => void> = [];
  cleanups.push(bindTransitionalSlots(slots));
  cleanups.push(bindTransitionalStorage(storage));
  cleanups.push(bindViewModeLayoutPolicy(slots.shell.layout));
  cleanups.push(bindDesktopShellUpdateSlot());
  notifyDesktopShellSlotsChanged();

  const initialLocale = resolveDeviceLocale(null, storage);
  if (typeof document !== "undefined") document.documentElement.lang = initialLocale;
  slots.shell.setLocale(initialLocale);

  setActiveTheme(readServerInjectedTheme() ?? readStoredThemeHint() ?? "dark");
  installMobileAppearance();
  installModalOpenMarker();
  cleanups.push(syncTitleBarToDocument(slots.shell.window?.titleBar ?? null));

  let boundActiveStore = serverRegistry.getActive();
  bindTransitionalServer(boundActiveStore);
  cleanups.push(serverRegistry.activeId.subscribe(() => {
    const next = serverRegistry.getActive();
    if (next === boundActiveStore) return;
    if (boundActiveStore !== null) {
      disconnectObjectiveRecordsSse();
      resetBootSnapshots();
      resetConsoleStoreForConnectionSwitch();
    }
    boundActiveStore = next;
    bindTransitionalServer(next);
  }));
  cleanups.push(bindMobileAppearanceSlots(slots, boundActiveStore?.connection ?? null, storage));

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <MountedScreenShell
        screenRoot={root}
        slots={slots}
        storage={storage}
        layoutPolicy={layoutPolicy}
        registry={serverRegistry}
      />
    </StrictMode>,
  );

  let unmounted = false;
  return {
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      reactRoot.unmount();
      disconnectObjectiveRecordsSse();
      resetBootSnapshots();
      bindTransitionalServer(null)();
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try { cleanups[i]!(); } catch { /* ignore */ }
      }
      serverRegistry.disposeAll();
      layoutPolicy.dispose();
      storage.dispose();
      notifyDesktopShellSlotsChanged();
    },
  };
};
