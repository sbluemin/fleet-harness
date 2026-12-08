import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { PlusGlyph } from "@fleet-console/ui/react";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { getOwnerDocument, getOwnerWindow, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import type { Translate } from "@fleet-console/i18n";
import "@fleet-console/markdown/styles.css";
import { httpUrl, pluginReadmeHtml } from "./plugin-readme.js";

import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { openStageView, useStageViewOpen } from "../../workspace/client/conversation/stage-view-store.js";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import { SettingsGroup, SettingsToggle } from "../../settings/client/preferences-context.js";
import { effectiveCommodorePlugins, marketplaceIconPath, pluginIconPath, splitPluginId, type GlobalPluginReplacement, type CommodorePluginAuthView, type PluginServerAuthView, type MarketplaceErrorCode, type MarketplaceView, type PluginCatalogEntry, type PluginCatalogView, type PluginComponents, type PluginContents, type PluginDetail } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { commodoreName, loadCommodore, postCommodorePlugins, setCommodorePlugin, setCommodorePluginReach, useCommodore, useCommodoreEnabled } from "./commodore-state.js";
import { useCommodoreList } from "./commodore-list.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { loadGlobalPlugins, setGlobalPlugin, setGlobalPluginReach, useGlobalPlugins } from "./global-plugins.js";
import { useMongleLook } from "../../workspace/client/avatar-events.js";
import { commodoreAvatarKey, mongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { getT, type CommodoreMessageKey } from "./i18n/index.js";
import "./commodore-routines.css";
import "./global-plugins.css";
import "./commodore-plugins-stage.css";
import "../../settings/client/settings-modal.css";

type T = Translate<CommodoreMessageKey>;

/**
 * 사령관 플러그인 — 플러그인 관리 창의 「마켓플레이스」 항목(등록부, 사령관들이 함께 본다)과 사령관 설정 칸의 「플러그인」 목록·추가
 * 팔레트(사령관마다 고른다). 등록부·카탈로그는 Console 전역 하나라 이 모듈이 한 벌을 쥐고 두 표면이 함께 읽는다. 사령관이 고른
 * 목록은 사령관 상태(`state.plugins`)가 진다 — 설치는 누르는 즉시, 제거는 한 번 더 확인한 뒤에 저장하고, 적용은 다음 턴(새 세션)부터다.
 */

/** 설정 주소 id — 코어가 feature id 를 앞에 붙인다(`pluginSettingsSectionId`). */
const MARKET_SCOPE = "marketplaces";
/** 검색어 없이 마켓플레이스마다 먼저 보이는 수 — 더 보기 버튼으로 60개씩 펼친다. */
const PREVIEW_PER_MARKETPLACE = 6;
/** 「더 보기」 한 번에 추가로 펼치는 수. */
const EXPAND_STEP = 60;
/** 검색·거르기 결과의 상한. */
const MAX_RESULTS = 120;
const SYNC_POLL_MS = 2_000;

/* ── 카탈로그 상태 (서버별 버킷, 재연결·전환 단일 경로로 무효화) ─────────── */

interface CatalogState {
  readonly view: PluginCatalogView | null;
  readonly loading: boolean;
  readonly error: string | null;
}

const COMMODORE_PLUGINS_RETAIN_KEY = "commodore:plugins-catalog";
const EMPTY_CATALOG: CatalogState = { view: null, loading: false, error: null };

interface PluginsCatalogBucket {
  catalog: CatalogState;
  inflight: Promise<void> | null;
  inflightSwitchEpoch: number;
  completedSwitchEpoch: number;
  reconnectedSwitchEpoch: number;
  generation: number;
  readonly detailCache: Map<string, PluginDetail>;
  readonly detailInflight: Map<string, { readonly generation: number; readonly promise: Promise<PluginDetail> }>;
  detailGeneration: number;
  readonly marketplaceRefreshCounts: Map<string, number>;
  marketplaceRefreshing: readonly string[];
  disposed: boolean;
  readonly catalogListeners: Set<() => void>;
  readonly detailListeners: Set<() => void>;
  readonly refreshListeners: Set<() => void>;
}

function createPluginsCatalogBucket(): PluginsCatalogBucket {
  return {
    catalog: EMPTY_CATALOG,
    inflight: null,
    inflightSwitchEpoch: -1,
    completedSwitchEpoch: -1,
    reconnectedSwitchEpoch: -1,
    generation: 0,
    detailCache: new Map(),
    detailInflight: new Map(),
    detailGeneration: 0,
    marketplaceRefreshCounts: new Map(),
    marketplaceRefreshing: [],
    disposed: false,
    catalogListeners: new Set(),
    detailListeners: new Set(),
    refreshListeners: new Set(),
  };
}

function disposePluginsCatalogBucket(bucket: PluginsCatalogBucket): void {
  bucket.disposed = true;
  bucket.generation += 1;
  bucket.inflight = null;
  bucket.inflightSwitchEpoch = -1;
  bucket.completedSwitchEpoch = -1;
  bucket.reconnectedSwitchEpoch = -1;
  bucket.catalog = EMPTY_CATALOG;
  bucket.detailGeneration += 1;
  bucket.detailCache.clear();
  bucket.detailInflight.clear();
  bucket.marketplaceRefreshCounts.clear();
  bucket.marketplaceRefreshing = [];
  bucket.catalogListeners.clear();
  bucket.detailListeners.clear();
  bucket.refreshListeners.clear();
}

const catalogBuckets = createServerBucket<PluginsCatalogBucket>({
  key: COMMODORE_PLUGINS_RETAIN_KEY,
  create: createPluginsCatalogBucket,
  dispose: disposePluginsCatalogBucket,
});

const activeCatalogListeners = new Set<() => void>();
const activeDetailListeners = new Set<() => void>();
const activeRefreshListeners = new Set<() => void>();
/** 현재 마운트된 카탈로그 수요 수 — 전환·재연결 무효화 뒤 즉시 다시 읽을지 가른다. */
let liveCatalogDemand = 0;
/** 활성 서버 전환 세대 — 같은 전환 안에서 이미 시작·완료된 카탈로그 비행을 재연결 알림이 중복 발사하지 않게 가른다. */
let catalogSwitchEpoch = 0;

function resolveCatalogBucket(target?: ServerStore | null): { readonly bucket: PluginsCatalogBucket; readonly server: ServerStore | null } {
  return catalogBuckets.resolve(target);
}

function emitKind(bucket: PluginsCatalogBucket, server: ServerStore | null, kind: "catalog" | "detail" | "refresh"): void {
  if (bucket.disposed) return;
  const bucketSet = kind === "catalog" ? bucket.catalogListeners : kind === "detail" ? bucket.detailListeners : bucket.refreshListeners;
  const activeSet = kind === "catalog" ? activeCatalogListeners : kind === "detail" ? activeDetailListeners : activeRefreshListeners;
  const notified = new Set<() => void>();
  for (const listener of [...bucketSet]) {
    notified.add(listener);
    listener();
  }
  if (server === getActiveServer()) {
    for (const listener of [...activeSet]) {
      if (!notified.has(listener)) listener();
    }
  }
}

function setCatalogInBucket(bucket: PluginsCatalogBucket, server: ServerStore | null, next: Partial<CatalogState>): void {
  if (bucket.disposed) return;
  bucket.catalog = { ...bucket.catalog, ...next };
  emitKind(bucket, server, "catalog");
}

function usePluginCatalog(): CatalogState {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => {
    activeCatalogListeners.add(listener);
    const bucket = contextServer ? resolveCatalogBucket(contextServer).bucket : null;
    bucket?.catalogListeners.add(listener);
    return () => {
      activeCatalogListeners.delete(listener);
      bucket?.catalogListeners.delete(listener);
    };
  }, [contextServer]);
  const getSnapshot = useCallback(
    () => resolveCatalogBucket(contextServer ?? undefined).bucket.catalog,
    [contextServer],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
const codeOf = (error: unknown): string => (error instanceof Error && /^[a-z_]{1,64}$/.test(error.message) ? error.message : "failed");

function loadPluginCatalog(force = false, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveCatalogBucket(targetServer);
  if (bucket.disposed) return Promise.resolve();
  if (bucket.inflight && !force) return bucket.inflight;
  if (bucket.catalog.view && !force) return Promise.resolve();
  const generation = ++bucket.generation;
  const startedSwitchEpoch = catalogSwitchEpoch;
  let resolvePending!: () => void;
  const pending = new Promise<void>((resolve) => { resolvePending = resolve; });
  bucket.inflight = pending;
  bucket.inflightSwitchEpoch = startedSwitchEpoch;
  setCatalogInBucket(bucket, server, { loading: true });
  void postCommodorePlugins<PluginCatalogView>("/commodore/marketplaces/list", {})
    .then(
      (view) => {
        if (bucket.disposed || generation !== bucket.generation) return;
        bucket.completedSwitchEpoch = startedSwitchEpoch;
        setCatalogInBucket(bucket, server, { view, loading: false, error: null });
      },
      (error) => {
        if (bucket.disposed || generation !== bucket.generation) return;
        setCatalogInBucket(bucket, server, { loading: false, error: codeOf(error) });
      },
    )
    .finally(() => {
      if (bucket.inflight === pending) {
        bucket.inflight = null;
        bucket.inflightSwitchEpoch = -1;
      }
      resolvePending();
    });
  return pending;
}
async function applyCatalog(path: string, body: Record<string, unknown>): Promise<void> {
  const { bucket, server } = resolveCatalogBucket();
  const view = await postCommodorePlugins<PluginCatalogView>(path, body);
  if (bucket.disposed) return;
  invalidatePluginDetailsInBucket(bucket, server);
  setCatalogInBucket(bucket, server, { view, error: null });
}
/**
 * 마켓플레이스 갱신 진행 — 이름이 없으면 전부. 서버는 CLI 가 끝난 뒤에야 최종 등록부를 돌려줘서 요청이 도는
 * 동안에는 등록부 상태가 바뀌지 않으므로, 비행 중 표시는 이 상태로 쥐고 응답·실패 뒤에 놓는다. 같은 자리에서
 * 거듭 누르면 요청이 겹치므로 비행 수를 세어 마지막 응답 뒤에야 놓는다.
 */
function publishMarketplaceRefresh(bucket: PluginsCatalogBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  bucket.marketplaceRefreshing = [...bucket.marketplaceRefreshCounts.keys()];
  emitKind(bucket, server, "refresh");
}
function useMarketplaceRefreshing(): readonly string[] {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => {
    activeRefreshListeners.add(listener);
    const bucket = contextServer ? resolveCatalogBucket(contextServer).bucket : null;
    bucket?.refreshListeners.add(listener);
    return () => {
      activeRefreshListeners.delete(listener);
      bucket?.refreshListeners.delete(listener);
    };
  }, [contextServer]);
  const getSnapshot = useCallback(
    () => resolveCatalogBucket(contextServer ?? undefined).bucket.marketplaceRefreshing,
    [contextServer],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
function useMarketplaceRefresh() {
  const refreshing = useMarketplaceRefreshing();
  const refresh = async (name?: string): Promise<void> => {
    const { bucket, server } = resolveCatalogBucket();
    const names = name ? [name] : (bucket.catalog.view?.marketplaces.map((marketplace) => marketplace.name) ?? []);
    for (const item of names) bucket.marketplaceRefreshCounts.set(item, (bucket.marketplaceRefreshCounts.get(item) ?? 0) + 1);
    publishMarketplaceRefresh(bucket, server);
    try {
      await applyCatalog("/commodore/marketplaces/update", name ? { name } : {});
    } finally {
      for (const item of names) {
        const left = (bucket.marketplaceRefreshCounts.get(item) ?? 1) - 1;
        if (left <= 0) bucket.marketplaceRefreshCounts.delete(item);
        else bucket.marketplaceRefreshCounts.set(item, left);
      }
      publishMarketplaceRefresh(bucket, server);
    }
  };
  return { refreshing, refresh };
}
async function inspectPlugin(pluginId: string): Promise<PluginCatalogEntry> {
  const { bucket, server } = resolveCatalogBucket();
  const { plugin } = await postCommodorePlugins<{ readonly plugin: PluginCatalogEntry }>("/commodore/plugins/inspect", { pluginId });
  const view = bucket.catalog.view;
  if (!bucket.disposed && view) {
    setCatalogInBucket(bucket, server, { view: { ...view, plugins: view.plugins.map((entry) => (entry.id === plugin.id ? { ...entry, ...plugin } : entry)) } });
  }
  return plugin;
}

/**
 * 상세 응답 캐시 — 같은 카드를 다시 열면 구성·README 를 다시 받지 않는다. 목록 항목 자체는 바꾸지 않는다.
 * 마켓을 갱신·추가·제거·켜고 끄거나 재연결·전환 신호가 오면 세대를 올려 비운다.
 */
function invalidatePluginDetailsInBucket(bucket: PluginsCatalogBucket, server: ServerStore | null): void {
  if (bucket.disposed) return;
  bucket.detailGeneration += 1;
  bucket.detailCache.clear();
  bucket.detailInflight.clear();
  emitKind(bucket, server, "detail");
}
function readCachedPluginDetail(pluginId: string): PluginDetail | undefined {
  return resolveCatalogBucket().bucket.detailCache.get(pluginId);
}
function useDetailGeneration(): number {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => {
    activeDetailListeners.add(listener);
    const bucket = contextServer ? resolveCatalogBucket(contextServer).bucket : null;
    bucket?.detailListeners.add(listener);
    return () => {
      activeDetailListeners.delete(listener);
      bucket?.detailListeners.delete(listener);
    };
  }, [contextServer]);
  const getSnapshot = useCallback(
    () => resolveCatalogBucket(contextServer ?? undefined).bucket.detailGeneration,
    [contextServer],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
const MAX_PLUGIN_DETAIL_CACHE = 64;

function loadPluginDetail(pluginId: string): Promise<PluginDetail> {
  const { bucket } = resolveCatalogBucket();
  const generation = bucket.detailGeneration;
  const cached = bucket.detailCache.get(pluginId);
  if (cached) {
    bucket.detailCache.delete(pluginId);
    bucket.detailCache.set(pluginId, cached);
    return Promise.resolve(cached);
  }
  const pending = bucket.detailInflight.get(pluginId);
  if (pending?.generation === generation) return pending.promise;
  const promise = postCommodorePlugins<{ readonly plugin: PluginDetail }>("/commodore/plugins/detail", { pluginId }).then(({ plugin }) => {
    if (!bucket.disposed && generation === bucket.detailGeneration) {
      bucket.detailCache.delete(pluginId);
      bucket.detailCache.set(pluginId, plugin);
      while (bucket.detailCache.size > MAX_PLUGIN_DETAIL_CACHE) {
        const oldest = bucket.detailCache.keys().next().value;
        if (oldest === undefined) break;
        bucket.detailCache.delete(oldest);
      }
    }
    return plugin;
  }).finally(() => { if (bucket.detailInflight.get(pluginId)?.promise === promise) bucket.detailInflight.delete(pluginId); });
  bucket.detailInflight.set(pluginId, { generation, promise });
  return promise;
}

/** 재연결·활성 서버 전환의 단일 신호로 카탈로그·상세 캐시를 무효화하고, 열린 수요가 있으면 다시 읽는다. */
export function installCommodorePluginCatalog(events: ClientConsoleEventsCapability): () => void {
  const offSwitch = subscribeActiveServer((_store, reason) => {
    if (reason === "switch") catalogSwitchEpoch += 1;
  }, { immediate: false });
  const offReconnect = events.onReconnect?.(() => {
    const { bucket, server } = resolveCatalogBucket();
    if (bucket.disposed) return;
    invalidatePluginDetailsInBucket(bucket, server);
    // 같은 전환 안에서 마운트된 소비자가 이미 이 서버의 새 비행을 시작·완료했다면 재연결 신호는 합류만 한다.
    // 진짜 재연결(같은 세대의 두 번째 재연결 또는 전환 없는 재연결)에서는 항상 무효화하고 다시 읽는다.
    const alreadyFreshInThisSwitch = catalogSwitchEpoch > 0
      && bucket.reconnectedSwitchEpoch !== catalogSwitchEpoch
      && (
        (bucket.inflight !== null && bucket.inflightSwitchEpoch === catalogSwitchEpoch)
        || bucket.completedSwitchEpoch === catalogSwitchEpoch
      );
    bucket.reconnectedSwitchEpoch = catalogSwitchEpoch;
    if (alreadyFreshInThisSwitch) return;
    bucket.generation += 1;
    bucket.inflight = null;
    bucket.inflightSwitchEpoch = -1;
    if (liveCatalogDemand > 0 && (server === null || server.connection.status.get() === "open")) {
      emitKind(bucket, server, "catalog");
      void loadPluginCatalog(true, server);
      return;
    }
    bucket.catalog = EMPTY_CATALOG;
    emitKind(bucket, server, "catalog");
  });
  return () => { offSwitch(); offReconnect?.(); };
}

/** 등록부를 읽고, 받는 중인 마켓플레이스가 있는 동안에는 몇 초마다 다시 읽는다(카탈로그에는 사건 채널이 없다). */
function useLiveCatalog(active: boolean): CatalogState {
  const state = usePluginCatalog();
  const syncing = state.view?.marketplaces.some((marketplace) => marketplace.status === "syncing") ?? false;
  useEffect(() => {
    if (!active) return;
    liveCatalogDemand += 1;
    void loadPluginCatalog();
    return () => { liveCatalogDemand = Math.max(0, liveCatalogDemand - 1); };
  }, [active]);
  useEffect(() => {
    if (!active || !syncing) return;
    const timer = window.setTimeout(() => { void loadPluginCatalog(true); }, SYNC_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [active, syncing, state.view]);
  return state;
}

const ERROR_CODES: ReadonlySet<MarketplaceErrorCode> = new Set<MarketplaceErrorCode>(["invalid_source", "duplicate", "preset_name", "reserved_name", "name_taken", "not_found", "auth_failed", "no_manifest", "fetch_failed", "preset_locked", "limit", "disabled", "plugin_not_found", "install_failed", "update_failed", "source_missing", "trust_required", "unavailable", "cli_unavailable"]);
/** 행 메타 줄에 붙이는 짧은 업데이트 실패 이유. 짧게 말할 수 없는 코드는 이유 없이 "업데이트 실패"만 둔다. */
const UPDATE_REASONS: Readonly<Record<string, CommodoreMessageKey>> = {
  source_missing: "commodore.plugins.update.reason.source_missing",
  not_found: "commodore.plugins.update.reason.not_found",
  plugin_not_found: "commodore.plugins.update.reason.not_found",
  disabled: "commodore.plugins.update.reason.disabled",
  cli_unavailable: "commodore.plugins.update.reason.cli_unavailable",
};
function updateReason(t: T, code: string): string | null {
  const key = UPDATE_REASONS[code];
  return key ? t(key) : null;
}

function errorWord(t: T, code: string): string {
  return ERROR_CODES.has(code as MarketplaceErrorCode) ? t(`commodore.plugins.error.${code as MarketplaceErrorCode}`) : t("commodore.plugins.error.unknown", { code });
}

const COMPONENT_KEYS: readonly (readonly [keyof PluginComponents, CommodoreMessageKey])[] = [
  ["skills", "commodore.plugins.comp.skills"],
  ["agents", "commodore.plugins.comp.agents"],
  ["commands", "commodore.plugins.comp.commands"],
  ["hooks", "commodore.plugins.comp.hooks"],
  ["mcp", "commodore.plugins.comp.mcp"],
];

/** 구성 요소 칩 — 무엇이 실리는지 설치 전·후에 공개한다. 받기 전이라 모르면 아무것도 세우지 않는다. */
function Components({ t, components }: { readonly t: T; readonly components: PluginComponents | undefined }) {
  if (!components) return null;
  const parts = COMPONENT_KEYS.filter(([key]) => components[key] > 0);
  if (!parts.length) return null;
  return <>{parts.map(([key, label]) => <span key={key} className={`commodore-plugins-comp${key === "mcp" ? " is-mcp" : ""}`}>{t(label, { n: components[key] })}</span>)}</>;
}

/* ── 머리 타일 ────────────────────────────────────────────────────────── */

/** 이니셜에서 빼는 낱말 — 마켓플레이스·플러그인 이름에 흔해 구별을 주지 못한다. */
const INITIAL_STOP_WORDS: ReadonlySet<string> = new Set(["claude", "for", "plugin", "plugins"]);

/** `code-review` → CR, `github` → G. 낱말이 모두 빠지면 이름 첫 글자다. */
function initialsOf(name: string): string {
  const first = (word: string) => Array.from(word)[0] ?? "";
  const words = name.split(/[-_.\s]+/).filter((word) => word && !INITIAL_STOP_WORDS.has(word.toLowerCase()));
  if (words.length === 0) return first(name.trim()).toUpperCase() || "?";
  return (words.length === 1 ? first(words[0]!) : first(words[0]!) + first(words[1]!)).toUpperCase();
}

function resolvePluginMediaUrl(path: string): string {
  const server = getActiveServer();
  return server ? server.mediaUrl(path) : path;
}

const LOOPBACK_AUTH_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isLoopbackAuthHost(hostname: string): boolean {
  return LOOPBACK_AUTH_HOSTS.has(hostname.toLowerCase());
}

/**
 * MCP OAuth `authUrl` 심층 방어 검증(계약 v0.49 §7 중계 규칙 6).
 * - 기준 URL 없는 `new URL()`로 파싱해 상대 경로(`/s/...`, `//...`)·`javascript:`/`data:`/`blob:`/`file:`·자격 포함 주소를 거절한다.
 * - `https:`는 허용하고, `http:`는 로컬 개발 루프백(`localhost`·`127.0.0.1`·`[::1]`)만 허용한다.
 * - 앱 자신의 출처(`appOrigin`, 루프백 동일 포트 별칭 포함)는 중계·앱 내비게이션 우회를 막기 위해 거절한다.
 */
export function safePluginAuthUrl(
  value: unknown,
  appOrigin: string | null = typeof window !== "undefined" ? window.location.origin : null,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const protocolAllowed = parsed.protocol === "https:"
    || (parsed.protocol === "http:" && isLoopbackAuthHost(parsed.hostname));
  if (!protocolAllowed) return null;
  if (appOrigin && appOrigin !== "null") {
    if (parsed.origin === appOrigin) return null;
    try {
      const appUrl = new URL(appOrigin);
      const parsedPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      const appPort = appUrl.port || (appUrl.protocol === "https:" ? "443" : "80");
      if (isLoopbackAuthHost(parsed.hostname) && isLoopbackAuthHost(appUrl.hostname) && parsedPort === appPort) {
        return null;
      }
    } catch {
      // 커스텀 스킴 등 비표준 출처는 위 parsed.origin === appOrigin 비교로 충분하다.
    }
  }
  return parsed.href;
}

function openExternalAuthUrl(url: string): boolean {
  const safe = safePluginAuthUrl(url);
  if (safe === null) return false;
  const openExternal = getScreenSlots()?.shell.openExternal;
  if (openExternal) {
    openExternal(safe);
    return true;
  }
  window.open(safe, "_blank", "noopener,noreferrer");
  return true;
}

/**
 * 마켓플레이스·플러그인 머리 타일 — 아이콘이 없으면(대부분이다) 무채색 이니셜, 플러그인이 낸 아이콘이 있으면 같은 자리·같은 모서리의
 * 그림이다. 그림을 읽지 못하면 이니셜로 돌아간다. 이름은 옆 글자가 말하므로 타일은 장식이다.
 */
function PluginTile({ name, iconId, size }: { readonly name: string; readonly iconId?: string | undefined; readonly size: "row" | "card" | "market" | "phone" | "detail" }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (iconId && broken !== iconId) {
    return (
      <span className={`commodore-tile is-${size} has-icon`} aria-hidden="true">
        <img src={resolvePluginMediaUrl(pluginIconPath(iconId))} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(iconId)} />
      </span>
    );
  }
  return <span className={`commodore-tile is-${size}`} aria-hidden="true">{initialsOf(name)}</span>;
}

const titleOf = (entry: PluginCatalogEntry | undefined, fallback: string): string => entry?.displayName ?? fallback;

function GlobalPluginMark() {
  return <svg className="commodore-global-mark" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 2.2 14 5.3 8 8.4 2 5.3Z" /><path d="M2.4 8.2 8 11.1l5.6-2.9M2.4 11 8 13.9l5.6-2.9" /></svg>;
}

const GLOBAL_PLUGINS_STAGE_ID = "global-plugins";

let globalTrigger: HTMLElement | null = null;
const globalPaletteListeners = new Set<() => void>();
const subscribeGlobalPalette = (listener: () => void) => { globalPaletteListeners.add(listener); return () => { globalPaletteListeners.delete(listener); }; };
const useGlobalPalette = () => useSyncExternalStore(subscribeGlobalPalette, () => globalTrigger !== null, () => false);
function openGlobalPalette(trigger: HTMLElement): void {
  globalTrigger = trigger;
  for (const listener of globalPaletteListeners) listener();
}
function dismissGlobalPalette(): void {
  if (globalTrigger === null) return;
  globalTrigger = null;
  for (const listener of globalPaletteListeners) listener();
}
registerConnectionSwitchReset("commodore:global-plugins-palette", () => {
  dismissGlobalPalette();
});
function closeGlobalPalette(): void {
  const trigger = globalTrigger;
  globalTrigger = null;
  for (const listener of globalPaletteListeners) listener();
  if (trigger?.isConnected) {
    getOwnerWindow(trigger)?.focus?.();
    trigger.focus({ preventScroll: true });
  }
}

/** 팔레트는 탐색 행·사령관 설정의 수명과 독립적으로 한 번만 선다. */
export function GlobalPluginsHost() {
  const t = getT(useConsoleLocale());
  const open = useGlobalPalette();
  const phone = useViewMode().effective === "mobile";
  useLiveCatalog(open);
  return open ? <PluginPalette t={t} phone={phone} onClose={closeGlobalPalette} /> : null;
}

/** 휴대폰 설정(프로필 시트)의 전역 플러그인 행 — 상단 탐색 행이 없는 레이아웃의 진입점. 같은 팔레트를 연다. */
export function MobileGlobalPluginsRow() {
  const t = getT(useConsoleLocale());
  return <button type="button" className="mobile-group-row" onClick={(event) => openGlobalPalette(event.currentTarget)}>
    <span className="mobile-group-row-icon" aria-hidden="true"><GlobalPluginMark /></span>
    <span className="mobile-group-row-copy">{t("commodore.plugins.global.title")}</span>
  </button>;
}

export function GlobalPluginsEntry() {
  const t = getT(useConsoleLocale());
  const global = useGlobalPlugins();
  const open = useStageViewOpen(GLOBAL_PLUGINS_STAGE_ID);
  const trigger = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<DOMRect | null>(null);
  const plugins = global.view?.plugins ?? [];
  const label = t("commodore.plugins.global.countAria", { n: plugins.length });
  const showTip = () => setTip(trigger.current?.closest(".is-compact") ? trigger.current.getBoundingClientRect() : null);
  return <>
    <button ref={trigger} type="button" className={`commodore-plugins-nav${open ? " is-active" : ""}`} aria-label={label} aria-current={open ? "page" : undefined} onClick={() => { setTip(null); dismissGlobalPalette(); openStageView(GLOBAL_PLUGINS_STAGE_ID); }} onPointerEnter={showTip} onPointerLeave={() => setTip(null)} onFocus={showTip} onBlur={() => setTip(null)}>
      <svg className="commodore-plugins-nav-glyph" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden="true"><rect x="3" y="3" width="6" height="6" rx="1.6" /><rect x="11" y="3" width="6" height="6" rx="1.6" /><rect x="3" y="11" width="6" height="6" rx="1.6" /><path d="M14 11.2v5.6M11.2 14h5.6" strokeLinecap="round" /></svg>
      <span className="commodore-plugins-nav-label">{t("commodore.plugins.global.title")}</span>
      <span className="commodore-plugins-nav-count" aria-hidden="true">{plugins.length}</span>
    </button>
    <PopupPortal open={Boolean(tip)} mode="passive">
      {tip ? <span className="commodore-plugins-nav-tip" role="tooltip" style={{ left: tip.right + 10, top: tip.top + tip.height / 2 }}>{label}</span> : null}
    </PopupPortal>
  </>;
}

function ReplacementHint({ t, replacement, id }: { readonly t: T; readonly replacement: GlobalPluginReplacement | undefined; readonly id: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const row = anchor.current?.parentElement;
    if (!row || !replacement) return;
    const ownerDoc = getOwnerDocument(row) ?? document;
    const show = () => setRect(row.getBoundingClientRect());
    const hide = () => setRect(null);
    const reposition = () => setRect((current) => current ? row.getBoundingClientRect() : null);
    row.addEventListener("pointerenter", show); row.addEventListener("pointerleave", hide);
    row.addEventListener("focusin", show); row.addEventListener("focusout", hide);
    ownerDoc.addEventListener("scroll", reposition, true);
    const unsubAreaResize = subscribeConsoleAreaResize(reposition);
    return () => { row.removeEventListener("pointerenter", show); row.removeEventListener("pointerleave", hide); row.removeEventListener("focusin", show); row.removeEventListener("focusout", hide); ownerDoc.removeEventListener("scroll", reposition, true); unsubAreaResize(); };
  }, [replacement]);
  if (!replacement) return null;
  const area = getConsoleAreaRect(getOwnerWindow(anchor.current));
  const origin = getFixedOrigin(anchor.current);
  return (
    <>
      <span ref={anchor} hidden />
      <PopupPortal open={rect !== null} mode="passive">
        {rect ? (
          <span id={id} role="tooltip" className="commodore-plugins-replacement-tip" style={{ left: Math.max(12, Math.min(rect.left - origin.x, area.width - 272)), top: rect.top - origin.y - 8 }}>
            {t(replacement.reason === "same-id" ? "commodore.plugins.global.sameId" : "commodore.plugins.global.sameName", { marketplace: splitPluginId(replacement.by).marketplace })}
          </span>
        ) : null}
      </PopupPortal>
    </>
  );
}

function GlobalPluginGroup({ t, plugins, entries, phone, auth, updateNode, reachOf, onOpenDetail, onOpenGlobal }: {
  readonly t: T;
  readonly plugins: readonly string[];
  readonly entries: ReadonlyMap<string, PluginCatalogEntry>;
  readonly phone: boolean;
  readonly auth: PluginAuthController;
  readonly updateNode: (entry: PluginCatalogEntry, pluginId: string) => ReactNode;
  readonly reachOf?: (pluginId: string) => ReactNode;
  readonly onOpenDetail: (pluginId: string) => void;
  readonly onOpenGlobal?: () => void;
}) {
  if (!plugins.length) return null;
  const head = <button type="button" className="commodore-plugins-text" onClick={(event) => { event.stopPropagation(); if (onOpenGlobal) onOpenGlobal(); else openGlobalPalette(event.currentTarget); }}>{t(onOpenGlobal ? "commodore.plugins.reach.switchGlobal" : "commodore.plugins.global.manage")}</button>;
  const rows = plugins.map((pluginId) => {
    const { plugin, marketplace } = splitPluginId(pluginId);
    const entry = entries.get(pluginId) ?? { id: pluginId, name: plugin, marketplace };
    const title = titleOf(entry, plugin);
    const version = rowVersion(entry.version);
    return <article key={pluginId} className={`${phone ? "" : "global-settings-row "}commodore-palette-row is-scope commodore-plugins-row commodore-global-row`}>
      <button type="button" className="commodore-palette-open" data-plugin-id={pluginId} aria-label={t("commodore.plugins.detail.openAria", { plugin: title })} onClick={() => onOpenDetail(pluginId)}>
        <span className="commodore-global-tile"><PluginTile name={title} iconId={entry.icon ? pluginId : undefined} size="card" /><span className="commodore-global-badge"><GlobalPluginMark /></span></span>
        <span className="commodore-palette-row-main">
          <span className="commodore-palette-name">{title}<span className="commodore-plugins-at">@{marketplace}</span><Components t={t} components={entry.components} /></span>
          {version || entry.description ? <span className="commodore-palette-desc is-clamped">{entry.description ?? version}</span> : null}
        </span>
      </button>
      <span className="commodore-palette-action">
        {auth.renderControls(pluginId, true)}
        {reachOf ? reachOf(pluginId) : null}
      </span>
      {updateNode(entry, pluginId)}
      {auth.renderInlineForm(pluginId, title, phone)}
    </article>;
  });
  const label = <><GlobalPluginMark />{t("commodore.plugins.global.group")}{head}</>;
  return phone
    ? <section className="fc-settings-card is-mobile" aria-label={t("commodore.plugins.global.group")}><h3 className="fc-settings-card__title">{label}</h3><div className="fc-settings-card__body">{rows}</div></section>
    : <SettingsGroup ariaLabel={t("commodore.plugins.global.group")} title={label}>{rows}</SettingsGroup>;
}

/** 마켓플레이스 시각 타일 — 켜기/끄기는 카드 우측의 SettingsToggle 이 맡고 타일은 순수 식별 표식이다. */
function MarketplaceTile({ marketplace, size }: { readonly marketplace: MarketplaceView; readonly size: "market" | "phone" }) {
  const [broken, setBroken] = useState<string | null>(null);
  const showIcon = Boolean(marketplace.icon) && broken !== marketplace.name;
  return (
    <span className={`commodore-tile is-${size} commodore-market-tile${showIcon ? " has-icon" : ""}${marketplace.enabled ? "" : " is-off"}`} aria-hidden="true">
      {showIcon
        ? <img src={resolvePluginMediaUrl(marketplaceIconPath(marketplace.name))} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(marketplace.name)} />
        : initialsOf(marketplace.name)}
    </span>
  );
}

/* ── 플러그인 관리 「마켓플레이스」 ─────────────────────────────────────── */

function MarketplaceSettings({ onBrowseMarketplace }: { readonly onBrowseMarketplace?: (name: string) => void }) {
  const t = getT(useConsoleLocale());
  const enabled = useCommodoreEnabled();
  const { view, loading, error } = useLiveCatalog(enabled);
  const { refreshing, refresh } = useMarketplaceRefresh();
  const [failure, setFailure] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  if (!enabled) return <p className="global-settings-help">{t("commodore.marketplaces.disabled")}</p>;
  if (!view) {
    return error ? <p className="global-settings-error" role="alert">{errorWord(t, error)}</p>
      : <p className="global-settings-help" role="status">{loading ? t("commodore.marketplaces.loading") : ""}</p>;
  }
  const act = (work: () => Promise<void>) => { setFailure(null); void work().catch((reason) => setFailure(errorWord(t, codeOf(reason)))); };
  const needle = query.trim().toLowerCase();
  const matches = (marketplace: MarketplaceView) => !needle || [marketplace.name, marketplace.locator, marketplace.description, marketplace.owner].some((value) => value?.toLowerCase().includes(needle) ?? false);
  const presets = view.marketplaces.filter((marketplace) => marketplace.preset && matches(marketplace));
  const customs = view.marketplaces.filter((marketplace) => !marketplace.preset && matches(marketplace));
  const allPresetsCount = view.marketplaces.filter((marketplace) => marketplace.preset).length;
  const enabledPresetsCount = view.marketplaces.filter((marketplace) => marketplace.preset && marketplace.enabled).length;
  const anySyncing = view.marketplaces.some((marketplace) => marketplace.status === "syncing" || refreshing.includes(marketplace.name));
  const list = (items: readonly MarketplaceView[]) => (
    <div className="commodore-market-grid">{items.map((marketplace) => <MarketplaceCard key={marketplace.name} t={t} marketplace={marketplace} act={act} refreshing={refreshing} onRefresh={refresh} onBrowse={onBrowseMarketplace} />)}</div>);
  return (
    <div className="commodore-marketplaces">
      <div className="commodore-market-toolbar">
        <div className="commodore-palette-search is-inline">
          <SearchGlyph />
          <input
            type="search"
            className="commodore-palette-input"
            value={query}
            placeholder={t("commodore.marketplaces.search")}
            aria-label={t("commodore.marketplaces.search")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? <button type="button" className="commodore-search-clear" aria-label={t("commodore.plugins.palette.clearSearch")} onClick={() => setQuery("")}><CloseGlyph /></button> : null}
        </div>
        <button type="button" className="fc-btn fc-btn--secondary" disabled={anySyncing} onClick={() => act(() => refresh())}>{t("commodore.marketplaces.updateAll")}</button>
      </div>
      {failure ? <p className="global-settings-error" role="alert">{failure}</p> : null}
      {needle && presets.length === 0 && customs.length === 0 ? (
        <p className="commodore-plugins-empty">{t("commodore.marketplaces.searchEmpty", { query: query.trim() })}</p>
      ) : null}
      {presets.length > 0 || !needle ? (
        <SettingsGroup
          ariaLabel={t("commodore.marketplaces.presets")}
          title={<span className="commodore-marketplaces-head"><span>{t("commodore.marketplaces.presets")} · {enabledPresetsCount}/{allPresetsCount}</span></span>}
        >
          {list(presets)}
        </SettingsGroup>
      ) : null}
      <SettingsGroup ariaLabel={t("commodore.marketplaces.custom")} title={t("commodore.marketplaces.custom")}>
        {customs.length ? list(customs) : !needle ? <p className="global-settings-help">{t("commodore.marketplaces.customEmpty")}</p> : null}
        <MarketplaceAdd t={t} />
      </SettingsGroup>
    </div>
  );
}

function updatedWord(at: number): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], { ...(sameDay ? {} : { month: "short", day: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false });
}

type Act = (work: () => Promise<void>) => void;

/** 받는 중 표시 — 도는 고리 + 「받는 중…」. 갱신 요청 비행 중과 서버 동기화 중을 같은 자리에서 말한다. 평상시에는 세우지 않는다. */
function SyncingMark({ t }: { readonly t: T }) {
  return (
    <span className="commodore-plugins-state is-syncing" role="status">
      <span className="commodore-market-spin" aria-hidden="true" />
      {t("commodore.marketplaces.syncing")}
    </span>
  );
}

/** 데스크톱 카드의 상태 한 마디와 행동 단추·제거 확인. */
function useMarketplaceControls(t: T, marketplace: MarketplaceView, act: Act, refreshing: readonly string[], onRefresh: (name?: string) => Promise<void>, onBrowse?: (name: string) => void) {
  const [confirming, setConfirming] = useState(false);
  const syncing = marketplace.status === "syncing" || refreshing.includes(marketplace.name);
  const failed = marketplace.status === "failed";
  const failure = failed && !syncing ? <p className="commodore-market-card-failure commodore-plugins-state is-failed">{t("commodore.marketplaces.failed", { reason: errorWord(t, marketplace.error ?? "fetch_failed") })}</p> : null;
  const cardSummary = syncing
    ? <SyncingMark t={t} />
    : !marketplace.enabled
      ? <span>{marketplace.pluginCount === 0 && !marketplace.updatedAt ? t("commodore.marketplaces.offUnsynced") : t("commodore.marketplaces.off", { n: marketplace.pluginCount })}</span>
      : failed
        ? <span>{t("commodore.marketplaces.count", { n: marketplace.pluginCount })}</span>
        : <span>{t("commodore.marketplaces.count", { n: marketplace.pluginCount })}{marketplace.updatedAt ? <> · {t("commodore.marketplaces.updatedAt", { time: updatedWord(marketplace.updatedAt) })}</> : null}</span>;
  const confirm = confirming ? (
    <span className="commodore-marketplaces-confirm" role="alert">
      <span>{t("commodore.marketplaces.removeConfirm", { name: marketplace.name })}</span>
      <button type="button" className="commodore-plugins-text" onClick={() => setConfirming(false)}>{t("commodore.marketplaces.removeCancel")}</button>
      <button type="button" className="commodore-plugins-text is-danger" onClick={() => { setConfirming(false); act(() => applyCatalog("/commodore/marketplaces/remove", { name: marketplace.name })); }}>{t("commodore.marketplaces.remove")}</button>
    </span>
  ) : null;
  const actions = (
    <span className="commodore-marketplaces-actions">
      {marketplace.enabled && onBrowse ? <button type="button" className="commodore-plugins-text" onClick={() => onBrowse(marketplace.name)}>{t("commodore.marketplaces.browse")}</button> : null}
      <button type="button" className="commodore-plugins-text" disabled={syncing} aria-label={t("commodore.marketplaces.updateAria", { name: marketplace.name })} onClick={() => act(() => onRefresh(marketplace.name))}>{t("commodore.marketplaces.update")}</button>
      {marketplace.preset ? null : <button type="button" className="commodore-plugins-text is-danger" aria-label={t("commodore.marketplaces.removeAria", { name: marketplace.name })} onClick={() => setConfirming(true)}>{t("commodore.marketplaces.remove")}</button>}
    </span>
  );
  const locator = <span className="commodore-plugins-locator">{marketplace.locator}{marketplace.ref ? ` @${marketplace.ref}` : ""}</span>;
  return { cardSummary, failure, confirm, actions, locator };
}

/**
 * 마켓플레이스 카드 — 머리(타일·이름·공식 배지·출처·SettingsToggle), 설명, 아래 칸(상태·목록 보기·갱신·제거).
 */
function MarketplaceCard({ t, marketplace, act, refreshing, onRefresh, onBrowse }: { readonly t: T; readonly marketplace: MarketplaceView; readonly act: Act; readonly refreshing: readonly string[]; readonly onRefresh: (name?: string) => Promise<void>; readonly onBrowse?: (name: string) => void }) {
  const { cardSummary, failure, confirm, actions, locator } = useMarketplaceControls(t, marketplace, act, refreshing, onRefresh, onBrowse);
  return (
    <article className={`commodore-market-card${marketplace.enabled ? "" : " is-off"}`} aria-label={marketplace.name}>
      <div className="commodore-market-card-head">
        <MarketplaceTile marketplace={marketplace} size="market" />
        <div className="commodore-market-card-title">
          <div className="commodore-market-card-namerow">
            <p className="commodore-market-card-name">{marketplace.name}</p>
            {marketplace.preset ? <span className="commodore-marketplaces-by">{t("commodore.marketplaces.by")}</span> : null}
          </div>
          <p className="commodore-market-card-source">{locator}</p>
        </div>
        <div className="commodore-market-card-toggle">
          <SettingsToggle
            checked={marketplace.enabled}
            ariaLabel={t("commodore.marketplaces.enableAria", { name: marketplace.name })}
            onChange={(next) => enableMarketplace(marketplace, act)(next)}
          />
        </div>
      </div>
      {marketplace.description ? <p className="commodore-market-card-desc" title={marketplace.description}>{marketplace.description}</p> : null}
      {!marketplace.preset && marketplace.owner ? <p className="commodore-market-card-desc">{t("commodore.plugins.byAuthor", { name: marketplace.owner })}</p> : null}
      {failure}
      {confirm}
      <div className="commodore-market-card-foot">
        <span className="commodore-market-card-status">{cardSummary}</span>
        {actions}
      </div>
    </article>
  );
}

const enableMarketplace = (marketplace: MarketplaceView, act: Act) => (next: boolean) => act(() => applyCatalog("/commodore/marketplaces/enable", { name: marketplace.name, enabled: next }));

/** 출처 표기를 알아본다 — 안내 한 줄용이다. 받을 수 있는지는 서버가 정한다(`invalid_source`). */
function sourceKind(value: string): { readonly key: CommodoreMessageKey; readonly ref: boolean } | "bad" | null {
  const source = value.trim();
  if (!source) return null;
  if (/^(?:[\w.-]+@[\w.-]+:(?!\/\/)|ssh:\/\/[\w.-]+@[\w.-]+\/)\S+$/.test(source)) return { key: "commodore.marketplaces.kind.ssh", ref: true };
  if (/^https?:\/\/\S+\.json(?:\?\S*)?$/.test(source)) return { key: "commodore.marketplaces.kind.url", ref: false };
  if (/^https?:\/\/[\w.-]+\/\S+$/.test(source)) return { key: "commodore.marketplaces.kind.https", ref: true };
  if (/^[\w.-]+\/[\w.-]+(?:@[\w./-]+)?$/.test(source)) return { key: "commodore.marketplaces.kind.github", ref: true };
  return "bad";
}

function MarketplaceAdd({ t }: { readonly t: T }) {
  const [source, setSource] = useState("");
  const [ref, setRef] = useState("");
  const [state, setState] = useState<{ readonly kind: "idle" } | { readonly kind: "adding" } | { readonly kind: "failed"; readonly code: string } | { readonly kind: "done"; readonly name: string }>({ kind: "idle" });
  const hintId = useId();
  const kind = sourceKind(source);
  const adding = state.kind === "adding";
  const takesRef = kind !== null && kind !== "bad" && kind.ref;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (adding || kind === null || kind === "bad") return;
    setState({ kind: "adding" });
    const body = { source: source.trim(), ...(takesRef && ref.trim() ? { ref: ref.trim() } : {}) };
    const { bucket, server } = resolveCatalogBucket();
    void postCommodorePlugins<{ readonly marketplace: MarketplaceView }>("/commodore/marketplaces/add", body).then(({ marketplace }) => {
      setSource(""); setRef("");
      setState({ kind: "done", name: marketplace.name });
      invalidatePluginDetailsInBucket(bucket, server);
      void loadPluginCatalog(true, server);
    }, (error) => setState({ kind: "failed", code: codeOf(error) }));
  };
  const line = adding ? <span className="commodore-plugins-state is-syncing" role="status">{t("commodore.marketplaces.add.adding")}</span>
    : state.kind === "failed" ? <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, state.code)}</span>
      : state.kind === "done" ? <span className="commodore-plugins-state is-done" role="status">{t("commodore.marketplaces.add.done", { name: state.name })}</span>
        : kind === "bad" ? <span className="commodore-plugins-state is-failed">{t("commodore.marketplaces.kind.bad")}</span>
          : kind ? <span>{t("commodore.marketplaces.kind.detected", { kind: t(kind.key) })}</span> : null;
  return (
    <form className="commodore-marketplaces-add" onSubmit={submit} noValidate>
      <div className="commodore-marketplaces-add-line">
        <span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span>
        <input
          className="commodore-plugins-field"
          value={source}
          placeholder={t("commodore.marketplaces.add.source")}
          aria-label={t("commodore.marketplaces.add.sourceAria")}
          aria-describedby={line ? hintId : undefined}
          readOnly={adding}
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          onChange={(event) => { setSource(event.target.value); if (state.kind !== "adding") setState({ kind: "idle" }); }}
        />
        <input
          className="commodore-plugins-field is-ref"
          value={ref}
          placeholder={t("commodore.marketplaces.add.ref")}
          aria-label={t("commodore.marketplaces.add.refAria")}
          disabled={adding || (kind !== null && !takesRef)}
          autoComplete="off"
          spellCheck={false}
          maxLength={128}
          onChange={(event) => setRef(event.target.value)}
        />
        <button type="submit" className="fc-btn fc-btn--secondary" disabled={adding || kind === null || kind === "bad"}>{t("commodore.marketplaces.add.submit")}</button>
      </div>
      {line ? <p id={hintId} className="commodore-marketplaces-add-hint">{line}</p> : null}
    </form>
  );
}

/* ── 전역·사령관 공통 MCP 인증·키 제어 ──────────────────────────────────── */

const AUTH_POLL_MS = 2_000;
type ServerAuth = PluginServerAuthView;
type AuthInlineForm =
  | { readonly pluginId: string; readonly kind: "key"; readonly names: readonly string[] }
  | { readonly pluginId: string; readonly kind: "callback"; readonly server: string };

/**
 * 전역(`scope === "global"`) 또는 특정 사령관(`scope === commodoreId`)이 싣는 플러그인의 인증 상태.
 * 브라우저에서 진행 중인 서버가 있는 동안 몇 초마다 다시 읽고, 늦게 도착한 옛 응답은 순서 번호로 버린다.
 */
function usePluginAuth(scope: string | null, installedKey: string) {
  const [view, setView] = useState<CommodorePluginAuthView | null>(null);
  const [round, setRound] = useState(0);
  const sent = useRef(0);
  const applied = useRef(0);
  const track = () => {
    const seq = ++sent.current;
    return (next: CommodorePluginAuthView) => { if (seq < applied.current) return; applied.current = seq; setView(next); };
  };
  useEffect(() => {
    if (!scope || !installedKey) { setView(null); return; }
    let live = true;
    const apply = track();
    const body = scope === "global" ? {} : { commodoreId: scope };
    void postCommodorePlugins<CommodorePluginAuthView>("/commodore/plugins/auth/status", body)
      .then((next) => { if (live) apply(next); }, () => undefined);
    return () => { live = false; };
  }, [scope, installedKey, round]);
  const pending = view?.plugins.some((plugin) => plugin.servers.some((server) => server.state === "pending")) ?? false;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setRound((n) => n + 1), AUTH_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [pending, view]);
  return { view, track };
}

function serverNeedsAttention(server: ServerAuth): boolean {
  return server.state === "needs-auth" || server.state === "key-needed" || server.state === "failed";
}

/**
 * 브라우저는 응답을 기다린 뒤의 `window.open`을 팝업으로 막는다 — 누른 순간 빈 탭을 먼저 열어 두고 주소가 오면 그리로 보낸다.
 * Desktop·Mobile 셸은 http(s) 가 아닌 창을 거절하므로(null) 받은 주소를 외부 열기 헬퍼로 넘긴다(셸이 기본 브라우저로 연다).
 */
function prepareExternalWindow(): (url: string | null) => boolean {
  let placeholder: Window | null = null;
  try { placeholder = window.open("", "_blank"); } catch { placeholder = null; }
  return (url) => {
    const safe = safePluginAuthUrl(url);
    if (safe === null) {
      placeholder?.close();
      return false;
    }
    if (placeholder && !placeholder.closed) {
      try { placeholder.opener = null; placeholder.location.href = safe; return true; } catch { placeholder.close(); }
    }
    return openExternalAuthUrl(safe);
  };
}

/** Console 을 이 컴퓨터의 loopback(또는 네이티브 앱의 home 서버)으로 열었는가 — 아니면 인증 콜백이 브라우저 쪽 기기로 돌아오지 못한다. */
const onConsoleComputer = (): boolean => {
  const server = getActiveServer();
  if (server?.kind === "remote") return false;
  const slots = getScreenSlots();
  if (slots?.shell.appVersion !== null && slots !== null && server?.kind === "home") return true;
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(window.location.hostname);
};

/** 전역·사령관·상세가 함께 쓰는 인라인 MCP OAuth·API 키 제어기. */
function usePluginAuthController(t: T, scope: string | null, installedKey: string) {
  const auth = usePluginAuth(scope, installedKey);
  const [busyPlugin, setBusyPlugin] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [form, setForm] = useState<AuthInlineForm | null>(null);
  const [ready, setReady] = useState<{ readonly pluginId: string; readonly server: string; readonly url: string } | null>(null);
  useEffect(() => { setForm(null); setFailure(null); setReady(null); }, [scope]);
  const authOf = useMemo(() => new Map(auth.view?.plugins.map((plugin) => [plugin.pluginId, plugin.servers]) ?? []), [auth.view]);
  const pendingCount = useMemo(
    () => (auth.view?.plugins ?? []).filter((plugin) => plugin.servers.some(serverNeedsAttention)).length,
    [auth.view],
  );
  const scopeBody = scope && scope !== "global" ? { commodoreId: scope } : {};
  const run = (pluginId: string, work: () => Promise<void>) => {
    if (busyPlugin) return;
    setBusyPlugin(pluginId); setFailure(null);
    void work().catch((error) => setFailure(errorWord(t, codeOf(error)))).finally(() => setBusyPlugin(null));
  };
  const startAuth = (pluginId: string, server: string) => {
    if (busyPlugin) return;
    const shellSlot = getScreenSlots()?.shell ?? null;
    // 네이티브 모바일 앱(compact + appVersion)에서는 빈 탭 선점 없이 단추를 세우고,
    // 네이티브 데스크톱(wide + appVersion)은 `shell.openExternal`로, 웹 탭은 팝업 차단 회피용 선점 창으로 연다.
    const compactNative = shellSlot !== null && shellSlot.appVersion !== null && shellSlot.layout === "compact";
    const open = compactNative
      ? null
      : shellSlot !== null && shellSlot.appVersion !== null
        ? (url: string | null): boolean => {
          const safe = safePluginAuthUrl(url);
          if (safe === null) return false;
          shellSlot.openExternal(safe);
          return true;
        }
        : prepareExternalWindow();
    setBusyPlugin(pluginId); setFailure(null); setReady(null);
    const apply = auth.track();
    void postCommodorePlugins<{ readonly authUrl?: string; readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/action", { ...scopeBody, pluginId, server, action: "start" })
      .then(({ authUrl, view: next }) => {
        apply(next);
        if (authUrl === undefined) {
          open?.(null);
          return;
        }
        const safe = safePluginAuthUrl(authUrl);
        if (safe === null) {
          open?.(null);
          setFailure(t("commodore.plugins.auth.invalidUrl"));
          return;
        }
        if (open) {
          if (!open(safe)) setFailure(t("commodore.plugins.auth.invalidUrl"));
        } else {
          setReady({ pluginId, server, url: safe });
        }
      }, (error) => { open?.(null); setFailure(errorWord(t, codeOf(error))); })
      .finally(() => setBusyPlugin(null));
  };
  const authAction = (pluginId: string, server: string, action: "cancel" | "clear") => run(pluginId, async () => {
    const apply = auth.track();
    const { view: next } = await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/action", { ...scopeBody, pluginId, server, action });
    apply(next);
  });
  const setKeys = (pluginId: string, values: readonly (readonly [string, string | null])[]) => run(pluginId, async () => {
    for (const [name, value] of values) {
      const apply = auth.track();
      apply((await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/key", { ...scopeBody, pluginId, name, value })).view);
    }
    setForm(null);
  });
  const submitCallback = (pluginId: string, server: string, callbackUrl: string) => run(pluginId, async () => {
    const apply = auth.track();
    const { view: next } = await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/callback", { ...scopeBody, pluginId, server, callbackUrl });
    apply(next);
    setForm(null);
  });
  const renderControls = (pluginId: string, compact: boolean): ReactNode => {
    const servers = authOf.get(pluginId);
    if (!servers?.length) return null;
    const oauth = servers.filter((server) => server.mode === "oauth");
    const keyed = servers.filter((server) => server.mode === "key");
    const namedOauth = oauth.length > 1;
    const disabled = busyPlugin !== null;
    const keyNames = [...new Set(keyed.flatMap((server) => server.keys ?? []))];
    const savedKeys = [...new Set(keyed.filter((server) => server.saved).flatMap((server) => server.keys ?? []))];
    const keyNeeded = keyed.some((server) => server.state === "key-needed");
    const keyFailed = keyed.find((server) => server.state === "failed");
    const keySet = keyed.length > 0 && !keyNeeded && !keyFailed;
    const readyHit = ready?.pluginId === pluginId && servers.some((row) => row.server === ready.server && row.state === "pending") ? ready : null;
    return (
      <span className="commodore-auth-controls" onClick={(event) => event.stopPropagation()}>
        {oauth.map((server) => {
          if (server.state === "needs-auth" || server.state === "unknown") {
            return (
              <button key={server.server} type="button" className="fc-btn fc-btn--secondary commodore-auth-btn is-warn" disabled={disabled} onClick={() => startAuth(pluginId, server.server)}>
                {namedOauth ? t("commodore.plugins.auth.startServer", { server: server.server }) : t("commodore.plugins.auth.start")}
              </button>
            );
          }
          if (server.state === "pending") {
            const safeReopenUrl = safePluginAuthUrl(server.authUrl);
            return (
              <Fragment key={server.server}>
                <span className="commodore-plugins-state is-syncing" role="status"><span className="commodore-market-spin" aria-hidden="true" />{t("commodore.plugins.auth.pending")}</span>
                {readyHit?.server === server.server ? (
                  <button type="button" className="commodore-plugins-text is-go" onClick={() => {
                    if (!openExternalAuthUrl(readyHit.url)) setFailure(t("commodore.plugins.auth.invalidUrl"));
                    setReady(null);
                  }}>{t("commodore.plugins.auth.openBrowser")}</button>
                ) : safeReopenUrl ? (
                  <button type="button" className="commodore-plugins-text" onClick={() => {
                    if (!openExternalAuthUrl(safeReopenUrl)) setFailure(t("commodore.plugins.auth.invalidUrl"));
                  }}>{t("commodore.plugins.auth.reopen")}</button>
                ) : server.authUrl && failure === null ? (
                  <span className="commodore-plugins-state is-failed" role="alert">{t("commodore.plugins.auth.invalidUrl")}</span>
                ) : null}
                {server.local && !onConsoleComputer() ? (
                  <button type="button" className="commodore-plugins-text" onClick={() => setForm({ pluginId, kind: "callback", server: server.server })}>{t("commodore.plugins.auth.paste")}</button>
                ) : null}
                <button type="button" className="commodore-plugins-text" disabled={disabled} onClick={() => authAction(pluginId, server.server, "cancel")}>{t("commodore.plugins.auth.cancel")}</button>
              </Fragment>
            );
          }
          if (server.state === "failed") {
            return (
              <Fragment key={server.server}>
                <span className="commodore-plugins-state is-failed">{t("commodore.plugins.auth.failed", { reason: t(`commodore.plugins.auth.reason.${server.failure ?? "error"}`) })}</span>
                <button type="button" className="fc-btn fc-btn--secondary commodore-auth-btn is-warn" disabled={disabled} onClick={() => startAuth(pluginId, server.server)}>
                  {namedOauth ? t("commodore.plugins.auth.retryServer", { server: server.server }) : t("commodore.plugins.auth.retry")}
                </button>
              </Fragment>
            );
          }
          if (server.state === "connected") {
            return (
              <Fragment key={server.server}>
                <span className="commodore-auth-pill is-done">{t("commodore.plugins.auth.connected")}</span>
                {!compact ? <button type="button" className="commodore-plugins-text" disabled={disabled} onClick={() => authAction(pluginId, server.server, "clear")}>{namedOauth ? t("commodore.plugins.auth.clearServer", { server: server.server }) : t("commodore.plugins.auth.clear")}</button> : null}
              </Fragment>
            );
          }
          return null;
        })}
        {keyNames.length > 0 ? (
          keyNeeded ? (
            <button type="button" className="fc-btn fc-btn--secondary commodore-auth-btn is-warn" disabled={disabled} onClick={() => setForm({ pluginId, kind: "key", names: keyNames })}>
              {t("commodore.plugins.key.enter")}
            </button>
          ) : keyFailed ? (
            <>
              <span className="commodore-plugins-state is-failed">{t("commodore.plugins.auth.failed", { reason: t(`commodore.plugins.auth.reason.${keyFailed.failure ?? "error"}`) })}</span>
              <button type="button" className="fc-btn fc-btn--secondary commodore-auth-btn is-warn" disabled={disabled} onClick={() => setForm({ pluginId, kind: "key", names: keyNames })}>{t("commodore.plugins.key.change")}</button>
            </>
          ) : keySet ? (
            <>
              <span className="commodore-auth-pill is-done">{t("commodore.plugins.auth.keySet")}</span>
              {!compact ? <button type="button" className="commodore-plugins-text" disabled={disabled} onClick={() => setForm({ pluginId, kind: "key", names: keyNames })}>{t("commodore.plugins.key.change")}</button> : null}
              {!compact && savedKeys.length ? <button type="button" className="commodore-plugins-text is-danger" disabled={disabled} onClick={() => setKeys(pluginId, savedKeys.map((name) => [name, null] as const))}>{t("commodore.plugins.key.clear")}</button> : null}
            </>
          ) : null
        ) : null}
      </span>
    );
  };
  const renderInlineForm = (pluginId: string, title: string, phone: boolean): ReactNode => {
    if (form?.pluginId !== pluginId) return null;
    return form.kind === "key"
      ? <KeyForm key={`key:${pluginId}`} t={t} plugin={title} names={form.names} busy={busyPlugin !== null} phone={phone} onCancel={() => setForm(null)} onSave={(values) => setKeys(pluginId, values)} />
      : <CallbackForm key={`callback:${pluginId}:${form.server}`} t={t} server={form.server} busy={busyPlugin !== null} phone={phone} onCancel={() => setForm(null)} onSave={(url) => submitCallback(pluginId, form.server, url)} />;
  };
  return { authOf, pendingCount, busy: busyPlugin !== null, failure, form, setForm, renderControls, renderInlineForm };
}

type PluginAuthController = ReturnType<typeof usePluginAuthController>;

type PluginUpdateState = { readonly kind: "updating" | "done" } | { readonly kind: "failed"; readonly code: string };
type UpdateTrust = { readonly pluginId: string; readonly version: string; readonly runs: NonNullable<PluginCatalogEntry["runs"]> };
const isCommitVersion = (version: string): boolean => /^[0-9a-f]{12}$/.test(version);
const rowVersion = (version: string | undefined): string => version && !isCommitVersion(version) ? `v${version.replace(/^v/, "")}` : "";
const menuVersion = (t: T, version: string | undefined): string => version && isCommitVersion(version) ? t("commodore.plugins.commit", { sha: version.slice(0, 7) }) : rowVersion(version);

/** 오류 응답도 신뢰 확인에 쓸 원문만 읽는다. 불완전한 상세로는 trusted 요청을 만들지 않는다. */
function updateTrustOf(error: unknown, pluginId: string): UpdateTrust | null {
  if (codeOf(error) !== "trust_required" || !(error instanceof Error) || !("details" in error)) return null;
  const details = error.details as { version?: unknown; runs?: unknown } | null;
  if (!details || typeof details.version !== "string" || !Array.isArray(details.runs) || !details.runs.length) return null;
  const runs: NonNullable<PluginCatalogEntry["runs"]> = details.runs.filter((run): run is NonNullable<PluginCatalogEntry["runs"]>[number] =>
    run !== null && typeof run === "object" && (run.kind === "hook" || run.kind === "mcp") && typeof run.label === "string" && typeof run.command === "string");
  return runs.length === details.runs.length ? { pluginId, version: details.version, runs } : null;
}
/** 목록과 전역 팔레트가 같은 업데이트·신뢰 절차를 쓴다. 설치 범위의 선택 목록은 바꾸지 않는다. */
function usePluginUpdates() {
  const [updates, setUpdates] = useState<Readonly<Record<string, PluginUpdateState>>>({});
  const [trust, setTrust] = useState<UpdateTrust | null>(null);
  const pending = useRef(false);
  const update = async (pluginId: string, reviewed?: UpdateTrust): Promise<"done" | "trust" | "failed" | "busy"> => {
    if (pending.current) return "busy";
    pending.current = true;
    setTrust(null);
    setUpdates((current) => ({ ...current, [pluginId]: { kind: "updating" } }));
    try {
      const { bucket, server } = resolveCatalogBucket();
      const { view } = await postCommodorePlugins<{ readonly view: PluginCatalogView }>("/commodore/plugins/update", { pluginId, ...(reviewed ? { trusted: true, version: reviewed.version, runs: reviewed.runs } : {}) });
      if (!bucket.disposed) {
        invalidatePluginDetailsInBucket(bucket, server);
        setCatalogInBucket(bucket, server, { view, error: null });
      }
      setUpdates((current) => ({ ...current, [pluginId]: { kind: "done" } }));
      return "done";
    } catch (error) {
      setUpdates((current) => ({ ...current, [pluginId]: { kind: "failed", code: codeOf(error) } }));
      const required = updateTrustOf(error, pluginId);
      setTrust(required);
      return required ? "trust" : "failed";
    } finally {
      pending.current = false;
    }
  };
  return { updates, trust, setTrust, update, busy: Object.values(updates).some((state) => state.kind === "updating") };
}

function PluginUpdateMark({ t, entry, state }: { readonly t: T; readonly entry: PluginCatalogEntry | undefined; readonly state: PluginUpdateState | undefined }) {
  if (state?.kind === "updating") return <span className="commodore-plugins-state is-syncing" role="status">{t("commodore.plugins.update.pending")}</span>;
  if (state?.kind === "failed") { const reason = updateReason(t, state.code); return <span className="commodore-plugins-state is-failed" role="alert">{reason ? t("commodore.plugins.update.failed", { reason }) : t("commodore.plugins.update.failedPlain")}</span>; }
  if (entry?.latestVersion) return <span className="commodore-plugins-state is-update">{isCommitVersion(entry.latestVersion) ? t("commodore.plugins.update.available") : t("commodore.plugins.update.version", { version: entry.latestVersion })}</span>;
  return state?.kind === "done" ? <span className="commodore-plugins-state is-done" role="status">{t("commodore.plugins.update.done")}</span> : null;
}

function PluginUpdateTrust({ t, trust, busy, onCancel, onUpdate }: { readonly t: T; readonly trust: UpdateTrust; readonly busy: boolean; readonly onCancel: () => void; readonly onUpdate: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelRef.current?.focus({ preventScroll: false }); }, [trust]);
  return <div className="commodore-plugins-update-trust" role="group" aria-label={t("commodore.plugins.trust.title")}>
    <p>{t("commodore.plugins.update.commands", { version: isCommitVersion(trust.version) ? menuVersion(t, trust.version) : trust.version })}</p>
    <ul>{trust.runs.map((run, index) => <li key={index}><span>{t(run.kind === "hook" ? "commodore.plugins.trust.hook" : "commodore.plugins.trust.mcp", { label: run.label })}</span><code>{run.command}</code></li>)}</ul>
    <div className="commodore-plugins-update-actions">
      <button ref={cancelRef} type="button" onClick={onCancel}>{t("commodore.plugins.trust.cancel")}</button>
      <button type="button" className="is-go" disabled={busy} onClick={onUpdate}>{t("commodore.plugins.update.trust")}</button>
    </div>
  </div>;
}

const pluginReachOn = (excluded: readonly string[] | undefined, id: string): boolean => !(excluded ?? []).includes(id);

function CrewGlyph() {
  return <svg className="commodore-plugin-reach-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" aria-hidden="true"><circle cx="5.2" cy="6" r="2" /><circle cx="11" cy="6.6" r="1.7" /><path d="M1.8 13c.4-2 1.8-3.1 3.4-3.1S8.2 11 8.6 13M8.8 12.6c.3-1.5 1.2-2.4 2.3-2.4s2 .9 2.3 2.4" /></svg>;
}

/** 지휘관·구성원 알약. 켜지면 설정 스위치 강조색(--quiet-switch-track)을 따르고, 잠기면 흐려진다. */
function ObjectiveReachButton({ t, on, locked, label, onToggle }: { readonly t: T; readonly on: boolean; readonly locked: boolean; readonly label: string; readonly onToggle: () => void }) {
  return <button type="button" className="commodore-plugin-reach" aria-pressed={on} aria-disabled={locked || undefined} aria-label={label} title={label} onClick={(event) => { event.stopPropagation(); if (!locked) onToggle(); }} onKeyDown={(event) => event.stopPropagation()}>
    <CrewGlyph />
    <span>{t("commodore.plugins.reach.label")}</span>
    <span className="commodore-plugin-reach-sw" aria-hidden="true" />
  </button>;
}

/**
 * 팔레트에서 고른 사령관의 설치 목록 — 전역에서 함께 실리는 항목과 이 사령관 전용 설치.
 * 행을 누르면 상세·README가 열리고, MCP 인증·키·지휘관·구성원·제거·업데이트는 모두 행에서 직접 제어한다.
 */
function PluginScopeRows({ t, commodoreId, phone = false, auth, renderUpdate, onOpenDetail, onOpenGlobal }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly phone?: boolean;
  readonly auth: PluginAuthController;
  readonly renderUpdate: (entry: PluginCatalogEntry, visible: boolean) => ReactNode;
  readonly onOpenDetail: (pluginId: string) => void;
  readonly onOpenGlobal: () => void;
}) {
  const { view } = useCommodore(commodoreId);
  const { view: catalogView } = useLiveCatalog(Boolean(commodoreId));
  const global = useGlobalPlugins();
  const look = useMongleLook(commodoreAvatarKey(commodoreId));
  const identityStyle = { "--commodore-plugin-identity": `var(--id-${look.tone ?? mongleBase(look.base).tone})` } as CSSProperties;
  const replacementId = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => { setArmed(null); setFailure(null); }, [commodoreId]);
  if (!commodoreId || !view) return null;
  const installed = view.state.plugins ?? [];
  const effective = effectiveCommodorePlugins(global.view?.plugins ?? [], installed);
  const replacements = new Map(effective.replaced.map((replacement) => [replacement.pluginId, replacement]));
  const entries = new Map(catalogView?.plugins.map((entry) => [entry.id, entry]) ?? []);
  const marketplaces = new Map(catalogView?.marketplaces.map((marketplace) => [marketplace.name, marketplace]) ?? []);
  const run = (pluginId: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(pluginId); setFailure(null);
    void work().catch((error) => setFailure(errorWord(t, codeOf(error)))).finally(() => setBusy(null));
  };
  const remove = (pluginId: string) => run(pluginId, () => setCommodorePlugin(commodoreId, pluginId, false).then(() => setArmed(null)));
  const note = installed.length === 0 ? t("commodore.plugins.empty") : null;
  const who = commodoreName(commodoreId, t);
  const reachOfOwn = (pluginId: string) => {
    const overlapId = global.view?.plugins.includes(pluginId) ? pluginId : replacements.get(pluginId)?.by;
    const globalOn = overlapId ? pluginReachOn(global.view?.objectiveExcluded, overlapId) : false;
    const ownOn = pluginReachOn(view.state.objectiveExcluded, pluginId);
    const locked = Boolean(overlapId) && globalOn;
    const label = locked ? t("commodore.plugins.reach.locked") : t(ownOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who });
    return <>
      <ObjectiveReachButton t={t} on={locked || ownOn} locked={locked} label={label} onToggle={() => run(pluginId, () => setCommodorePluginReach(commodoreId, pluginId, !ownOn))} />
      {overlapId ? <span className="commodore-plugin-reach-note">{t(locked ? "commodore.plugins.reach.effectLocked" : ownOn ? "commodore.plugins.reach.effectOwn" : "commodore.plugins.reach.effectOff")}{locked ? <>{" "}<button type="button" className="commodore-plugins-text" onClick={(event) => { event.stopPropagation(); onOpenGlobal(); }}>{t("commodore.plugins.reach.switchGlobal")}</button></> : null}</span> : null}
    </>;
  };
  const globalGroup = (
    <GlobalPluginGroup
      t={t}
      plugins={global.view?.plugins ?? []}
      entries={entries}
      phone={phone}
      auth={auth}
      updateNode={(entry) => renderUpdate(entry, true)}
      onOpenDetail={onOpenDetail}
      onOpenGlobal={onOpenGlobal}
      reachOf={(pluginId) => <span className="commodore-plugin-reach-note">{t(installed.includes(pluginId) ? "commodore.plugins.reach.alsoHere" : pluginReachOn(global.view?.objectiveExcluded, pluginId) ? "commodore.plugins.reach.inheritedOn" : "commodore.plugins.reach.inheritedOff")}</span>}
    />
  );
  const ownRows = installed.map((pluginId) => {
    const { plugin, marketplace } = splitPluginId(pluginId);
    const entry = entries.get(pluginId) ?? { id: pluginId, name: plugin, marketplace };
    const title = titleOf(entry, plugin);
    const source = marketplaces.get(marketplace);
    const replacement = replacements.get(pluginId);
    const statusMark = catalogView && !source?.enabled ? <span className="commodore-plugins-state is-warn">{t("commodore.plugins.marketplaceOff")}</span>
      : catalogView && !entries.has(pluginId) ? <span className="commodore-plugins-state">{t("commodore.plugins.notListed")}</span> : null;
    const removeArmed = armed === pluginId;
    return (
      <article key={pluginId} className={`${phone ? "" : "global-settings-row "}commodore-palette-row is-scope commodore-plugins-row${replacement ? " is-replaced" : ""}`} aria-describedby={replacement ? `${replacementId}-${pluginId}` : undefined}>
        <button type="button" className="commodore-palette-open" data-plugin-id={pluginId} aria-label={t("commodore.plugins.detail.openAria", { plugin: title })} onClick={() => onOpenDetail(pluginId)}>
          <PluginTile name={title} iconId={entry.icon ? pluginId : undefined} size="card" />
          <span className="commodore-palette-row-main">
            <span className="commodore-palette-name" title={pluginId}>{title}<span className="commodore-plugins-at">@{marketplace}</span><Components t={t} components={entry.components} /></span>
            {entry.description || rowVersion(entry.version) ? <span className="commodore-palette-desc is-clamped">{entry.description ?? rowVersion(entry.version)}</span> : null}
          </span>
        </button>
        <span className="commodore-palette-action">
          {statusMark}
          {auth.renderControls(pluginId, true)}
          {reachOfOwn(pluginId)}
          <button type="button" className={`fc-btn fc-btn--secondary commodore-palette-install${removeArmed ? " is-danger" : ""}`} disabled={busy !== null} onClick={() => { if (removeArmed) remove(pluginId); else setArmed(pluginId); }}>
            {t(removeArmed ? "commodore.plugins.removeArmed" : "commodore.plugins.remove")}
          </button>
        </span>
        {renderUpdate(entry, true)}
        {auth.renderInlineForm(pluginId, title, phone)}
        <ReplacementHint t={t} replacement={replacement} id={`${replacementId}-${pluginId}`} />
      </article>
    );
  });
  const ownTitle = <><CommodoreAvatar commodoreId={commodoreId} state="idle" size={12} label="" decorative />{t("commodore.plugins.global.own")}</>;
  const list = phone ? (
    <section className="fc-settings-card is-mobile" aria-label={t("commodore.plugins.global.own")}>
      <h3 className="fc-settings-card__title">{ownTitle}</h3>
      <div className="fc-settings-card__body">{ownRows}</div>
    </section>
  ) : ownRows.length ? (
    <SettingsGroup ariaLabel={t("commodore.plugins.global.own")} title={ownTitle}>{ownRows}</SettingsGroup>
  ) : null;
  const combinedFailure = failure ?? auth.failure;
  return (
    <div className={`commodore-plugins${phone ? " is-phone" : ""}`} style={identityStyle}>
      {globalGroup}
      {list}
      {combinedFailure ? <p className={phone ? "objectives-cm-note" : "objectives-commodore-hint is-error"} role="alert">{combinedFailure}</p> : null}
      {note ? <p className={phone ? "objectives-cm-secnote" : "objectives-commodore-hint"}>{note}</p> : null}
    </div>
  );
}

/** 행 안 키 입력 — 선언이 받는 `${VAR}` 마다 password 칸 하나. 빈 칸은 그대로 둔다. 값은 저장한 뒤 화면에 다시 오지 않는다. */
function KeyForm({ t, plugin, names, busy, phone, onCancel, onSave }: { readonly t: T; readonly plugin: string; readonly names: readonly string[]; readonly busy: boolean; readonly phone: boolean; readonly onCancel: () => void; readonly onSave: (values: readonly (readonly [string, string])[]) => void }) {
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const first = useRef<HTMLInputElement | null>(null);
  useEffect(() => { first.current?.focus({ preventScroll: true }); }, []);
  const filled = names.flatMap((name) => (values[name]?.trim() ? [[name, values[name]!.trim()] as const] : []));
  const submit = (event: FormEvent) => { event.preventDefault(); if (filled.length && !busy) onSave(filled); };
  return <form className={`commodore-plugins-inline${phone ? " is-phone" : ""}`} onSubmit={submit} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    {names.map((name, index) => <input key={name} ref={index === 0 ? first : undefined} className="commodore-plugins-field" type="password" autoComplete="off" spellCheck={false} placeholder={name} aria-label={t("commodore.plugins.key.aria", { plugin, name })} value={values[name] ?? ""} disabled={busy} onChange={(event) => setValues({ ...values, [name]: event.target.value })} />)}
    <span className="commodore-plugins-inline-actions">
      <button type="button" className="commodore-plugins-text" onClick={onCancel}>{t("commodore.plugins.removeCancel")}</button>
      <button type="submit" className="commodore-plugins-text is-go" disabled={busy || !filled.length}>{t("commodore.plugins.key.save")}</button>
    </span>
  </form>;
}

/** 원격 기기에서 — 브라우저가 Console 컴퓨터의 loopback 으로 돌아가다 멈춘 주소를 옮겨 붙인다. */
function CallbackForm({ t, server, busy, phone, onCancel, onSave }: { readonly t: T; readonly server: string; readonly busy: boolean; readonly phone: boolean; readonly onCancel: () => void; readonly onSave: (url: string) => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  const submit = (event: FormEvent) => { event.preventDefault(); if (value.trim() && !busy) onSave(value.trim()); };
  return <form className={`commodore-plugins-inline${phone ? " is-phone" : ""}`} onSubmit={submit} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <p className="commodore-plugins-inline-hint">{t("commodore.plugins.auth.pasteHint")}</p>
    <input ref={input} className="commodore-plugins-field" type="url" autoComplete="off" spellCheck={false} placeholder="http://localhost:…/callback?…" aria-label={t("commodore.plugins.auth.pasteAria", { server })} value={value} disabled={busy} onChange={(event) => setValue(event.target.value)} />
    <span className="commodore-plugins-inline-actions">
      <button type="button" className="commodore-plugins-text" onClick={onCancel}>{t("commodore.plugins.removeCancel")}</button>
      <button type="submit" className="commodore-plugins-text is-go" disabled={busy || !value.trim()}>{t("commodore.plugins.key.save")}</button>
    </span>
  </form>;
}

/* ── 추가 팔레트 ──────────────────────────────────────────────────────── */

interface RowState {
  readonly pluginId: string;
  readonly phase: "checking" | "trust" | "saving" | "failed";
  readonly entry?: PluginCatalogEntry;
  readonly code?: string;
}

function CommodoreScopeButton({ commodoreId, name, current, nav, onSelect }: { readonly commodoreId: string; readonly name: string; readonly current: boolean; readonly nav: boolean; readonly onSelect: () => void }) {
  const { view } = useCommodore(commodoreId);
  const count = view?.state.plugins?.length ?? 0;
  if (nav) return <button type="button" className="settings-modal-tab" role="tab" aria-selected={current} onClick={onSelect}>
    <span className="settings-modal-tab-glyph" aria-hidden="true"><CommodoreAvatar commodoreId={commodoreId} state="idle" size={18} label="" decorative /></span>
    <span className="settings-modal-tab-label">{name}</span>
    <span className="settings-modal-tab-count">{count}</span>
  </button>;
  return <button type="button" className="commodore-palette-scope" aria-current={current ? "true" : undefined} onClick={onSelect}>
    <CommodoreAvatar commodoreId={commodoreId} state="idle" size={22} label="" decorative />
    <span className="commodore-palette-scope-name">{name}</span>
    <span className="commodore-palette-scope-count">{count}</span>
  </button>;
}

function CommodoreReachWatch({ id, onChange }: { readonly id: string; readonly onChange: (id: string, plugins: readonly string[], excluded: readonly string[]) => void }) {
  const { view } = useCommodore(id);
  const plugins = view?.state.plugins ?? [];
  const excluded = view?.state.objectiveExcluded ?? [];
  const key = `${plugins.join("\0")}\n${excluded.join("\0")}`;
  useEffect(() => { onChange(id, plugins, excluded); }, [id, key, onChange, plugins, excluded]);
  return null;
}

function MarketplaceMark() {
  return <svg className="commodore-global-mark" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.2 7.4 4.6 3.6h10.8l1.4 3.8" /><path d="M3.2 7.4c0 1.3 1 2.2 2.2 2.2s2.3-.9 2.3-2.2c0 1.3 1 2.2 2.3 2.2s2.3-.9 2.3-2.2c0 1.3 1 2.2 2.2 2.2s2.3-.9 2.3-2.2" /><path d="M4.4 9.4v7h11.2v-7" /><path d="M8.2 16.4v-3.6h3.6v3.6" /></svg>;
}

type PaletteViewTab = "all" | "installed" | "catalog";

/**
 * 플러그인 관리 창 — 좌측 레일은 범위·마켓플레이스 전환만 맡고, 검색·마켓 필터는 우측 본문의
 * 카탈로그(또는 마켓플레이스) 바로 위에 붙는다. 전역·사령관 공통으로 인라인 MCP OAuth·API 키 인증과
 * 상세 보기, 마켓별 점진 확장(더 보기)을 제공한다.
 */
function PluginPalette({ t, phone = false, onClose }: { readonly t: T; readonly phone?: boolean; readonly onClose: () => void }) {
  const { view, error } = usePluginCatalog();
  const global = useGlobalPlugins();
  const commodores = useCommodoreList();
  const [scope, setScope] = useState("global");
  const [scopeOpen, setScopeOpen] = useState(false);
  const [viewTab, setViewTab] = useState<PaletteViewTab>("all");
  const globalScope = scope === "global";
  const marketScope = scope === MARKET_SCOPE;
  const commodoreId = globalScope || marketScope ? undefined : scope;
  const scopeCommodore = useCommodore(commodoreId ?? null);
  const installed = globalScope ? (global.view?.plugins ?? []) : (scopeCommodore.view?.state.plugins ?? []);
  const globalInstalled = global.view?.plugins ?? [];
  const effectiveForScope = useMemo(
    () => globalScope ? globalInstalled : effectiveCommodorePlugins(globalInstalled, installed).effective,
    [globalScope, globalInstalled, installed],
  );
  const [reachByCommodore, setReachByCommodore] = useState<ReadonlyMap<string, { readonly plugins: readonly string[]; readonly excluded: readonly string[] }>>(() => new Map());
  const reportReach = useCallback((id: string, plugins: readonly string[], excluded: readonly string[]) => {
    setReachByCommodore((current) => {
      const prev = current.get(id);
      if (prev && prev.plugins.join("\0") === plugins.join("\0") && prev.excluded.join("\0") === excluded.join("\0")) return current;
      const next = new Map(current);
      next.set(id, { plugins, excluded });
      return next;
    });
  }, []);
  useEffect(() => { for (const row of commodores) void loadCommodore(row.commodoreId); }, [commodores]);
  useEffect(() => { if (!globalScope && !marketScope && !commodores.some((row) => row.commodoreId === scope)) setScope("global"); }, [commodores, globalScope, marketScope, scope]);
  const [armed, setArmed] = useState<string | null>(null);
  const mutate = (pluginId: string, selected: boolean, trusted = false) => commodoreId ? setCommodorePlugin(commodoreId, pluginId, selected, trusted) : setGlobalPlugin(pluginId, selected, trusted);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string | null>(null);
  const [expandedCounts, setExpandedCounts] = useState<Readonly<Record<string, number>>>({});
  const [row, setRow] = useState<RowState | null>(null);
  const pluginUpdates = usePluginUpdates();
  const detailEpoch = useDetailGeneration();
  const globalAuthKey = globalInstalled.length ? `${globalInstalled.join("\n")}\n${detailEpoch}` : "";
  const commodoreAuthKey = commodoreId && effectiveForScope.length ? `${effectiveForScope.join("\n")}\n${detailEpoch}` : "";
  const globalAuth = usePluginAuthController(t, "global", globalAuthKey);
  const commodoreAuth = usePluginAuthController(t, commodoreId ?? null, commodoreAuthKey);
  const activeAuth = globalScope ? globalAuth : commodoreAuth;
  const busy = pluginUpdates.busy || activeAuth.busy || row?.phase === "checking" || row?.phase === "saving";
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  /** 상세 조회 실패 뒤 「다시 시도」 — 같은 플러그인의 조회 효과를 다시 돌린다. */
  const [detailRetry, setDetailRetry] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const layerId = usePopupLayerId();
  const scrollTop = useRef(0);
  const returnFocusId = useRef<string | null>(null);
  /** 상세의 제거 확인이 열려 있으면 Esc 가 그것만 닫게 한다. */
  const dismissConfirm = useRef<() => boolean>(() => false);
  const titleId = useId();
  const detailTitleId = useId();
  const name = commodoreId ? commodoreName(commodoreId, t) : "";
  const holdFocus = () => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = getOwnerDocument(dialog)?.activeElement ?? document.activeElement;
    if (active instanceof Node && dialog.contains(active)) return;
    dialog.focus();
  };
  useEffect(() => { holdFocus(); });
  useEffect(() => {
    if (!openedId) return;
    const id = openedId;
    if (readCachedPluginDetail(id) !== undefined) { setDetailLoading(false); setDetailError(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    void loadPluginDetail(id).then(
      () => { if (!cancelled) setDetailLoading(false); },
      (reason) => { if (!cancelled) { setDetailLoading(false); setDetailError(codeOf(reason)); } },
    );
    return () => { cancelled = true; };
  }, [openedId, detailEpoch, detailRetry]);
  useEffect(() => {
    if (openedId) return;
    const id = returnFocusId.current;
    const list = listRef.current;
    if (!list || !id) return;
    list.scrollTop = scrollTop.current;
    list.querySelector<HTMLElement>(`[data-plugin-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }, [openedId]);
  const enabled = useMemo(() => view?.marketplaces.filter((marketplace) => marketplace.enabled) ?? [], [view]);
  useEffect(() => {
    if (filter && !enabled.some((marketplace) => marketplace.name === filter)) setFilter(null);
  }, [enabled, filter]);
  const total = enabled.reduce((sum, marketplace) => sum + marketplace.pluginCount, 0);
  const installedSet = new Set(installed);
  const effectiveSet = new Set(effectiveForScope);
  const needle = query.trim().toLowerCase();
  const matches = (entry: PluginCatalogEntry) => !needle || [entry.name, entry.displayName, entry.description, entry.category, entry.author, entry.marketplace, entry.license, entry.keywords?.join(" ")].some((value) => value?.toLowerCase().includes(needle) ?? false);
  const openDetail = (id: string) => {
    scrollTop.current = listRef.current?.scrollTop ?? 0;
    returnFocusId.current = id;
    setDetailError(null);
    setDetailLoading(readCachedPluginDetail(id) === undefined);
    setOpenedId(id);
  };
  const backToList = () => setOpenedId(null);
  const filtering = Boolean(needle) || filter !== null;
  const pool = (view?.plugins ?? []).filter((entry) =>
    (filter === null || entry.marketplace === filter)
    && matches(entry),
  );
  const hideInstalledInPreview = viewTab === "all" && !filtering;
  const groups = enabled.map((marketplace) => {
    const allForMarket = pool.filter((entry) => entry.marketplace === marketplace.name && (!hideInstalledInPreview || !effectiveSet.has(entry.id)));
    const defaultCap = filtering ? MAX_RESULTS : PREVIEW_PER_MARKETPLACE;
    const cap = expandedCounts[marketplace.name] ?? defaultCap;
    const items = allForMarket.slice(0, cap);
    const remaining = Math.max(0, allForMarket.length - items.length);
    return { marketplace, items, totalMatched: allForMarket.length, remaining };
  }).filter((group) => group.items.length > 0);
  const expandMarketplace = (marketplaceName: string, fullCount: number) => {
    setExpandedCounts((current) => {
      const prev = current[marketplaceName] ?? (filtering ? MAX_RESULTS : PREVIEW_PER_MARKETPLACE);
      return { ...current, [marketplaceName]: Math.min(fullCount, prev + EXPAND_STEP) };
    });
  };
  const resetCatalogFilters = () => { setQuery(""); setFilter(null); };

  const save = (pluginId: string, trusted: boolean, entry?: PluginCatalogEntry) => {
    setRow({ pluginId, phase: "saving", ...(entry ? { entry } : {}) });
    void mutate(pluginId, true, trusted).then(() => setRow(null), (reason) => {
      const code = codeOf(reason);
      // 서버가 신뢰 확인을 요구하면(받은 뒤 실행 명령이 생겼다) 원문을 다시 받아 확인 칸을 세운다.
      if (code === "trust_required") { void inspectPlugin(pluginId).then((fresh) => setRow({ pluginId, phase: "trust", entry: fresh }), (again) => setRow({ pluginId, phase: "failed", code: codeOf(again) })); return; }
      setRow({ pluginId, phase: "failed", code, ...(entry ? { entry } : {}) });
    });
  };
  const install = (entry: PluginCatalogEntry) => {
    if (!global.view || busy) return;
    if (!globalScope && global.view.plugins.includes(entry.id)) return;
    setRow({ pluginId: entry.id, phase: "checking" });
    void inspectPlugin(entry.id).then((fresh) => {
      if (fresh.runs?.length) setRow({ pluginId: entry.id, phase: "trust", entry: fresh });
      else save(entry.id, false, fresh);
    }, (reason) => setRow({ pluginId: entry.id, phase: "failed", code: codeOf(reason) }));
  };
  const removeInstalled = (pluginId: string) => {
    if (busy) return;
    pluginUpdates.setTrust(null);
    setRow({ pluginId, phase: "saving" });
    void mutate(pluginId, false).then(() => { setArmed(null); setRow(null); }, (reason) => setRow({ pluginId, phase: "failed", code: codeOf(reason) }));
  };
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      // 서버 전환·정지 덮개의 일괄 닫기("blur")에서도 팔레트를 내려 이전 서버 상세가 남지 않게 한다.
      if (reason === "outside" || reason === "blur") {
        onClose();
        return;
      }
      if (reason === "escape") {
        if (dismissConfirm.current()) return;
        if (activeAuth.form) { activeAuth.setForm(null); return; }
        if (pluginUpdates.trust) { pluginUpdates.setTrust(null); return; }
        if (row?.phase === "trust") { setRow(null); return; }
        if (openedId) { backToList(); return; }
        onClose();
      }
    },
  });
  usePopupFocus({
    open: true,
    layerId,
    containerRef: dialogRef,
    initialFocusRef: dialogRef,
    trapTab: true,
    restoreFocus: false,
  });
  const opened = openedId ? view?.plugins.find((entry) => entry.id === openedId) ?? (effectiveSet.has(openedId) ? { id: openedId, name: splitPluginId(openedId).plugin, marketplace: splitPluginId(openedId).marketplace } : null) : null;
  const openedDetail = openedId ? readCachedPluginDetail(openedId) : undefined;
  const renderUpdate = (entry: PluginCatalogEntry, visible: boolean): ReactNode => {
    if (!effectiveSet.has(entry.id)) return null;
    const state = pluginUpdates.updates[entry.id];
    const trust = visible && pluginUpdates.trust?.pluginId === entry.id ? pluginUpdates.trust : null;
    const available = Boolean(entry.latestVersion || state?.kind === "failed");
    if (!available && !state) return null;
    return <>
      <div className="commodore-palette-update">
        <PluginUpdateMark t={t} entry={entry} state={state} />
        {available && !trust ? <button type="button" className="fc-btn fc-btn--secondary" disabled={busy} onClick={() => {
          if (busy) return;
          setArmed(null); setRow(null);
          if (entry.latestVersion && entry.latestRuns?.length) pluginUpdates.setTrust({ pluginId: entry.id, version: entry.latestVersion, runs: entry.latestRuns });
          else void pluginUpdates.update(entry.id);
        }}>{t(state?.kind === "failed" ? "commodore.plugins.update.retry" : "commodore.plugins.update.action")}</button> : null}
      </div>
      {trust ? <PluginUpdateTrust t={t} trust={trust} busy={busy} onCancel={() => pluginUpdates.setTrust(null)} onUpdate={() => { if (!busy) void pluginUpdates.update(entry.id, trust); }} /> : null}
    </>;
  };

  const catalogBody = !view ? <p className="commodore-plugins-empty" role={error ? "alert" : "status"}>{error ? errorWord(t, error) : t("commodore.plugins.loading")}</p>
    : enabled.length === 0 ? <p className="commodore-plugins-empty">{t("commodore.plugins.palette.none")}</p>
      : groups.length === 0 ? (
        <div className="commodore-plugins-empty-box">
          <p className="commodore-plugins-empty">{t("commodore.plugins.palette.empty", { query: query.trim() })}</p>
          {filtering ? <button type="button" className="fc-btn fc-btn--secondary" onClick={resetCatalogFilters}>{t("commodore.plugins.palette.resetFilters")}</button> : null}
        </div>
      ) : groups.map(({ marketplace, items, totalMatched, remaining }) => {
        const rows = (
          <>
            {items.map((entry) => (
              <PaletteRow
                key={entry.id}
                card={!phone}
                t={t}
                entry={entry}
                installed={installedSet.has(entry.id)}
                installedGlobally={!globalScope && Boolean(global.view?.plugins.includes(entry.id))}
                globalScope={globalScope}
                disabled={!global.view || busy}
                hint={globalScope && !installedSet.has(entry.id) && global.view?.installedBy[entry.id]?.length ? t("commodore.plugins.global.alreadyOwn", { name: global.view.installedBy[entry.id]!.map((owner) => owner.alias || commodoreName(owner.commodoreId, t)).join(", ") }) : undefined}
                row={row?.pluginId === entry.id ? row : null}
                showTrust={openedId === null}
                onOpen={() => openDetail(entry.id)}
                onInstall={() => install(entry)}
                onTrust={(fresh) => save(entry.id, true, fresh)}
                onCancel={() => setRow(null)}
              />
            ))}
            {remaining > 0 ? (
              <button type="button" className="commodore-palette-more" onClick={() => expandMarketplace(marketplace.name, totalMatched)}>
                {t("commodore.plugins.palette.showMore", { marketplace: marketplace.name, n: remaining })}
              </button>
            ) : null}
          </>
        );
        const title = (
          <span className="commodore-marketplaces-head">
            <span>{marketplace.name} <span className="commodore-palette-group-count">{filtering ? t("commodore.plugins.palette.found", { n: totalMatched }) : t("commodore.marketplaces.count", { n: marketplace.pluginCount })}</span></span>
            {remaining > 0 ? <button type="button" className="commodore-plugins-text" onClick={() => expandMarketplace(marketplace.name, totalMatched)}>{t("commodore.plugins.palette.showAll", { n: totalMatched })}</button> : null}
          </span>
        );
        return phone
          ? <section key={marketplace.name} className="fc-settings-card is-mobile" aria-label={marketplace.name}><h3 className="fc-settings-card__title">{title}</h3><div className="fc-settings-card__body">{rows}</div></section>
          : <SettingsGroup key={marketplace.name} ariaLabel={marketplace.name} title={title}>{rows}</SettingsGroup>;
      });

  const selectScope = (next: string) => { setScope(next); setViewTab("all"); setScopeOpen(false); setArmed(null); };
  const browseFromMarketplace = (marketplaceName: string) => {
    setScope("global");
    setViewTab("catalog");
    setFilter(marketplaceName);
    setQuery("");
  };
  const marketCount = view?.marketplaces.length ?? 0;
  const scopeChoices = (nav: boolean) => <>
    <button type="button" className={nav ? "settings-modal-tab" : "commodore-palette-scope"} role={nav ? "tab" : undefined} aria-selected={nav ? marketScope : undefined} aria-current={!nav && marketScope ? "true" : undefined} onClick={() => selectScope(MARKET_SCOPE)}>
      {nav ? <span className="settings-modal-tab-glyph" aria-hidden="true"><MarketplaceMark /></span> : <MarketplaceMark />}
      <span className={nav ? "settings-modal-tab-label" : "commodore-palette-scope-name"}>{t("commodore.marketplaces.title")}</span>
      <span className={nav ? "settings-modal-tab-count" : "commodore-palette-scope-count"}>{enabled.length}/{marketCount}</span>
    </button>
    <div className="commodore-palette-scope-divider" role="separator" />
    <button type="button" className={nav ? "settings-modal-tab" : "commodore-palette-scope"} role={nav ? "tab" : undefined} aria-selected={nav ? globalScope : undefined} aria-current={!nav && globalScope ? "true" : undefined} onClick={() => selectScope("global")}>
      {nav ? <span className="settings-modal-tab-glyph" aria-hidden="true"><GlobalPluginMark /></span> : <GlobalPluginMark />}
      <span className={nav ? "settings-modal-tab-label" : "commodore-palette-scope-name"}>{t("commodore.plugins.scope.global")}</span>
      {globalAuth.pendingCount > 0 ? <span className="commodore-scope-attn" title={t("commodore.plugins.auth.badgeAria", { n: globalAuth.pendingCount })} aria-label={t("commodore.plugins.auth.badgeAria", { n: globalAuth.pendingCount })} /> : null}
      <span className={nav ? "settings-modal-tab-count" : "commodore-palette-scope-count"}>{globalInstalled.length}</span>
    </button>
    {commodores.map((row) => <CommodoreScopeButton key={row.commodoreId} nav={nav} commodoreId={row.commodoreId} name={row.alias ?? row.label} current={scope === row.commodoreId} onSelect={() => selectScope(row.commodoreId)} />)}
  </>;
  const currentScopeName = marketScope ? t("commodore.marketplaces.title") : globalScope ? t("commodore.plugins.scope.global") : name;
  const lede = marketScope ? t("commodore.plugins.scope.ledeMarket") : globalScope ? t("commodore.plugins.scope.ledeGlobal") : t("commodore.plugins.scope.ledeCommodore", { name });
  const subtabs = !marketScope ? (
    <div className={`commodore-palette-subtabs${phone ? " is-phone" : ""}`} role="tablist" aria-label={currentScopeName}>
      <button type="button" role="tab" aria-selected={viewTab === "all"} onClick={() => setViewTab("all")}>{t("commodore.plugins.palette.viewAll")}</button>
      <button type="button" role="tab" aria-selected={viewTab === "installed"} onClick={() => setViewTab("installed")}>{t("commodore.plugins.palette.viewInstalled", { n: effectiveForScope.length })}</button>
      <button type="button" role="tab" aria-selected={viewTab === "catalog"} onClick={() => setViewTab("catalog")}>{t("commodore.plugins.palette.viewCatalog", { n: total })}</button>
    </div>
  ) : null;
  const catalogToolbar = (
    <div className={`commodore-catalog-toolbar${phone ? " is-phone" : ""}`}>
      <div className="commodore-catalog-toolbar-row">
        <div className="commodore-palette-search is-inline">
          <SearchGlyph />
          <input
            ref={searchRef}
            type="search"
            className="commodore-palette-input"
            value={query}
            placeholder={t("commodore.plugins.palette.search", { n: total })}
            aria-label={t("commodore.plugins.palette.searchAria")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? <button type="button" className="commodore-search-clear" aria-label={t("commodore.plugins.palette.clearSearch")} onClick={() => setQuery("")}><CloseGlyph /></button> : null}
        </div>
      </div>
      {enabled.length > 0 ? (
        <div className="commodore-palette-filters" role="group" aria-label={t("commodore.plugins.palette.filterAria")}>
          <button type="button" className="commodore-palette-chip" aria-pressed={filter === null} onClick={() => setFilter(null)}>{t("commodore.plugins.palette.all")} <span>{total}</span></button>
          {enabled.map((marketplace) => <button key={marketplace.name} type="button" className="commodore-palette-chip" aria-pressed={filter === marketplace.name} onClick={() => setFilter(marketplace.name)}>{marketplace.name} <span>{marketplace.pluginCount}</span></button>)}
          <button type="button" className="commodore-plugins-text commodore-palette-manage-link" onClick={() => selectScope(MARKET_SCOPE)}>{t("commodore.plugins.palette.manageMarketplaces")}</button>
        </div>
      ) : null}
    </div>
  );

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className={`commodore-palette-scrim${phone ? " is-phone" : " settings-modal-scrim"}`} role="presentation">
        <div
          ref={dialogRef}
          className={`commodore-palette${phone ? " is-phone" : " settings-modal"}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={opened ? detailTitleId : titleId}
          tabIndex={-1}
        >
        {commodores.map((row) => <CommodoreReachWatch key={row.commodoreId} id={row.commodoreId} onChange={reportReach} />)}
        {opened ? (
          <PluginDetailView
            t={t}
            titleId={detailTitleId}
            entry={opened}
            detail={openedDetail}
            loading={detailLoading && !openedDetail}
            error={detailError}
            installed={installedSet.has(opened.id)}
            installedGlobally={!globalScope && Boolean(global.view?.plugins.includes(opened.id))}
            globalScope={globalScope}
            disabled={!global.view || busy}
            row={row?.pluginId === opened.id ? row : null}
            update={renderUpdate(opened, true)}
            authServers={activeAuth.authOf.get(opened.id)}
            authControls={activeAuth.renderControls(opened.id, false)}
            authInlineForm={activeAuth.renderInlineForm(opened.id, titleOf(openedDetail ?? opened, opened.name), phone)}
            authFailure={activeAuth.failure}
            dismissConfirm={dismissConfirm}
            onFocusFallback={holdFocus}
            onBack={backToList}
            onClose={onClose}
            onInstall={() => install(opened)}
            onRemove={() => removeInstalled(opened.id)}
            onRetry={() => setDetailRetry((n) => n + 1)}
            onTrust={(fresh) => save(opened.id, true, fresh)}
            onCancel={() => setRow(null)}
          />
        ) : (
          <>
            {phone ? (
              <>
                <header className="commodore-palette-phone-bar">
                  <h2 id={titleId} className="commodore-palette-phone-title">{currentScopeName}</h2>
                  <div className="commodore-palette-tools is-phone"><button type="button" className="commodore-palette-icon" aria-label={t("commodore.plugins.palette.close")} title={t("commodore.plugins.palette.close")} onClick={onClose}><CloseGlyph /></button></div>
                </header>
                <div className="commodore-palette-scope-fold">
                  <button type="button" className="commodore-palette-scope-fold-btn" aria-expanded={scopeOpen} aria-controls="commodore-palette-scope-menu" onClick={() => setScopeOpen((open) => !open)}>
                    <span>{t("commodore.plugins.scope.fold")}</span>
                    <strong>{currentScopeName}</strong>
                  </button>
                  {scopeOpen ? <div id="commodore-palette-scope-menu" className="commodore-palette-scope-menu" role="group" aria-label={t("commodore.plugins.scope.rail")}>{scopeChoices(false)}</div> : null}
                </div>
              </>
            ) : (
              <nav className="settings-modal-nav" aria-label={t("commodore.plugins.scope.rail")}>
                <div className="settings-modal-tabs" role="tablist" aria-orientation="vertical" aria-label={t("commodore.plugins.scope.rail")}>{scopeChoices(true)}</div>
              </nav>
            )}
            <section className={phone ? "commodore-palette-main" : "settings-modal-main"}>
              {phone ? null : <div className="commodore-palette-tools"><button type="button" className="settings-modal-close" aria-label={t("commodore.plugins.palette.close")} title={t("commodore.plugins.palette.close")} onClick={onClose}><CloseGlyph /></button></div>}
              <div className={phone ? "commodore-palette-main" : "settings-modal-scroll"}>
                {!phone ? (
                  <header className="settings-modal-head">
                    <div className="commodore-palette-head-row">
                      <h2 id={titleId} className="settings-modal-title">{currentScopeName}</h2>
                      {subtabs}
                    </div>
                    <p className="commodore-global-lede">{lede}</p>
                  </header>
                ) : (
                  <>
                    <p className="commodore-global-lede">{lede}</p>
                    {subtabs}
                  </>
                )}
                <div className={phone ? "commodore-palette-list" : "settings-pane settings-modal-sections"} ref={listRef}>
                  {!marketScope && activeAuth.pendingCount > 0 ? (
                    <div className="commodore-auth-banner" role="status">{t("commodore.plugins.auth.banner", { n: activeAuth.pendingCount })}</div>
                  ) : null}
                  {marketScope ? <MarketplaceSettings onBrowseMarketplace={browseFromMarketplace} /> : null}
                  {!marketScope && global.error ? <p className="commodore-plugins-empty" role="alert">{errorWord(t, global.error)} <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button></p> : null}
                  {!marketScope && globalScope && activeAuth.failure ? <p className="global-settings-error" role="alert">{activeAuth.failure}</p> : null}
                  {!marketScope && viewTab !== "catalog" ? (
                    globalScope ? (
                      <SettingsGroup
                        ariaLabel={t("commodore.plugins.global.installedCount", { n: installed.length })}
                        title={<span className="commodore-marketplaces-head"><span>{t("commodore.plugins.global.installedCount", { n: installed.length })}</span>{installed.length > 0 ? <span className="commodore-palette-group-hint">{t("commodore.plugins.palette.installedHint")}</span> : null}</span>}
                      >
                        {global.view ? installed.length ? installed.map((pluginId) => {
                          const parts = splitPluginId(pluginId);
                          const entry = view?.plugins.find((plugin) => plugin.id === pluginId) ?? { id: pluginId, name: parts.plugin, marketplace: parts.marketplace };
                          const title = titleOf(entry, parts.plugin);
                          const on = pluginReachOn(global.view?.objectiveExcluded, pluginId);
                          const names = commodores.flatMap((candidate) => {
                            if (on) return [];
                            const saved = reachByCommodore.get(candidate.commodoreId);
                            if (!saved?.plugins.includes(pluginId) || !pluginReachOn(saved.excluded, pluginId)) return [];
                            return [candidate.alias ?? candidate.label];
                          });
                          const label = t(on ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who: t("commodore.plugins.reach.everyone") });
                          const reach = <>
                            <ObjectiveReachButton t={t} on={on} locked={false} label={label} onToggle={() => { void setGlobalPluginReach(pluginId, !on).catch((reason) => setRow({ pluginId, phase: "failed", code: codeOf(reason) })); }} />
                            {names.length ? <span className="commodore-plugin-reach-note">{t("commodore.plugins.reach.effectException", { names: names.join(", ") })}</span> : null}
                          </>;
                          return (
                            <PaletteRow
                              key={pluginId}
                              card={!phone}
                              t={t}
                              entry={entry}
                              installed
                              globalScope
                              showMarketplace
                              disabled={busy}
                              authControls={activeAuth.renderControls(pluginId, false)}
                              inlineForm={activeAuth.renderInlineForm(pluginId, title, phone)}
                              reach={reach}
                              update={renderUpdate(entry, openedId === null)}
                              row={row?.pluginId === pluginId ? row : null}
                              showTrust
                              onOpen={() => openDetail(pluginId)}
                              onInstall={() => {}}
                              onTrust={(fresh) => save(pluginId, true, fresh)}
                              onCancel={() => setRow(null)}
                              onRemove={() => { if (armed === pluginId) removeInstalled(pluginId); else setArmed(pluginId); }}
                              removeArmed={armed === pluginId}
                            />
                          );
                        }) : <p className="commodore-plugins-empty">{t("commodore.plugins.empty")}</p> : <p className="commodore-plugins-empty" role="status">{t("commodore.plugins.loading")}</p>}
                      </SettingsGroup>
                    ) : commodoreId ? (
                      <PluginScopeRows
                        t={t}
                        commodoreId={commodoreId}
                        phone={phone}
                        auth={activeAuth}
                        renderUpdate={renderUpdate}
                        onOpenDetail={openDetail}
                        onOpenGlobal={() => selectScope("global")}
                      />
                    ) : null
                  ) : null}
                  {!marketScope && viewTab !== "installed" ? (
                    <>
                      {catalogToolbar}
                      {catalogBody}
                    </>
                  ) : null}
                </div>
              </div>
            </section>
          </>
        )}
        </div>
      </div>
    </PopupPortal>
  );
}

function TrustPanel({ t, entry, onTrust, onCancel, trustRef }: {
  readonly t: T;
  readonly entry: PluginCatalogEntry;
  readonly onTrust: (entry: PluginCatalogEntry) => void;
  readonly onCancel: () => void;
  readonly trustRef?: Ref<HTMLButtonElement>;
}) {
  if (!entry.runs?.length) return null;
  const homepage = entry.homepage ? httpUrl(entry.homepage) : null;
  return (
    <div className="commodore-palette-trust" role="group" aria-label={t("commodore.plugins.trust.title")}>
      <p><strong>{t("commodore.plugins.trust.title")}</strong> {t("commodore.plugins.trust.body")}</p>
      <ul>{entry.runs.map((run, index) => <li key={index}><span>{t(run.kind === "hook" ? "commodore.plugins.trust.hook" : "commodore.plugins.trust.mcp", { label: run.label })}</span><code>{run.command}</code></li>)}</ul>
      <p className="commodore-palette-trust-source">
        <span>{t("commodore.plugins.trust.source", { marketplace: entry.marketplace })}</span>
        {homepage ? <a href={homepage} target="_blank" rel="noopener noreferrer">{t("commodore.plugins.homepage")}</a> : null}
      </p>
      <div className="commodore-palette-trust-actions">
        <button type="button" className="fc-btn fc-btn--secondary" onClick={onCancel}>{t("commodore.plugins.trust.cancel")}</button>
        <button ref={trustRef} type="button" className="fc-btn fc-btn--primary" onClick={() => onTrust(entry)}>{t("commodore.plugins.trust.confirm")}</button>
      </div>
    </div>
  );
}

/**
 * 팔레트 행 — 마켓플레이스 묶음의 둥근 카드 안에 한 줄씩 선다. 설치 단추를 제외한 행은 상세를 연다. Enter 는 그 단추의 기본 동작이다.
 * 둘째 줄은 설명 한 줄(없으면 버전·만든 이)이고, 나머지 사실은 상세의 정보 카드가 맡는다. 신뢰 확인이 필요하면 행 아래로 펼친다.
 */
function PaletteRow({ t, entry, installed, installedGlobally = false, globalScope = false, disabled = false, hint, showMarketplace = false, card = false, onRemove, removeArmed = false, authControls, inlineForm, update, reach, row, showTrust, onOpen, onInstall, onTrust, onCancel }: {
  readonly t: T;
  readonly entry: PluginCatalogEntry;
  readonly installed: boolean;
  readonly installedGlobally?: boolean;
  readonly globalScope?: boolean;
  readonly disabled?: boolean;
  readonly hint?: string | undefined;
  readonly showMarketplace?: boolean;
  readonly card?: boolean;
  readonly authControls?: ReactNode;
  readonly inlineForm?: ReactNode;
  readonly update?: ReactNode;
  readonly reach?: ReactNode;
  readonly row: RowState | null;
  readonly showTrust: boolean;
  readonly onRemove?: () => void;
  readonly removeArmed?: boolean;
  readonly onOpen: () => void;
  readonly onInstall: () => void;
  readonly onTrust: (entry: PluginCatalogEntry) => void;
  readonly onCancel: () => void;
}) {
  const shown = row?.entry ?? entry;
  const working = row?.phase === "checking" || row?.phase === "saving";
  const trusting = showTrust && row?.phase === "trust" && Boolean(shown.runs?.length);
  const trustRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (trusting) trustRef.current?.focus({ preventScroll: false }); }, [trusting]);
  const title = titleOf(shown, entry.name);
  const byline = [shown.version ? `v${shown.version}` : null, shown.author ? t("commodore.plugins.byAuthor", { name: shown.author }) : null].filter(Boolean).join(" · ");
  const sub = shown.description ?? (byline || null);
  return (
    <article className={`${card ? "global-settings-row " : ""}commodore-palette-row${reach || authControls ? " is-reach" : ""}${trusting ? " is-open" : ""}`}>
      <button type="button" className="commodore-palette-open" data-plugin-id={entry.id} aria-label={t("commodore.plugins.detail.openAria", { plugin: title })} onClick={() => { if (!working && row?.phase !== "trust") onOpen(); }}>
        <PluginTile name={title} iconId={shown.icon ? entry.id : undefined} size="card" />
        <span className="commodore-palette-row-main">
          <span className="commodore-palette-name">{title}{showMarketplace ? <span className="commodore-plugins-at">@{shown.marketplace}</span> : null}<Components t={t} components={shown.components} /></span>
          {sub ? <span className={`commodore-palette-desc${trusting ? "" : " is-clamped"}`}>{sub}</span> : null}
          {hint ? <span className="commodore-global-own-hint">{hint}</span> : null}
        </span>
      </button>
      <span className="commodore-palette-action">
        {authControls}
        {reach}
        {installedGlobally ? <span className="commodore-plugins-state">{t("commodore.plugins.global.installed")}</span>
          : installed ? onRemove ? <button type="button" className={`fc-btn fc-btn--secondary commodore-palette-install${removeArmed ? " is-danger" : ""}`} disabled={working || disabled} onClick={onRemove}>{t(removeArmed ? "commodore.plugins.removeArmed" : "commodore.plugins.remove")}</button> : <span className="commodore-plugins-state is-done">{t("commodore.plugins.palette.installed")}</span>
            : row?.phase === "trust" ? null
              : <button type="button" className="fc-btn fc-btn--secondary commodore-palette-install" disabled={working || disabled} aria-label={t(globalScope ? "commodore.plugins.global.installAria" : "commodore.plugins.palette.installAria", { plugin: title })} onClick={onInstall}>{working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}</button>}
      </span>
      {update}
      {inlineForm}
      {row?.phase === "failed" && showTrust ? <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</span> : null}
      {trusting ? <TrustPanel t={t} entry={shown} onTrust={onTrust} onCancel={onCancel} trustRef={trustRef} /> : null}
    </article>
  );
}

const DETAIL_PARTS: readonly (readonly [keyof PluginContents, CommodoreMessageKey])[] = [
  ["skills", "commodore.plugins.detail.skills"],
  ["commands", "commodore.plugins.detail.commands"],
  ["agents", "commodore.plugins.detail.agents"],
  ["hooks", "commodore.plugins.detail.hooks"],
  ["mcp", "commodore.plugins.detail.mcp"],
];

/**
 * 팔레트 상단 바 — 목록과 상세가 같은 바를 써서 닫기(오른쪽)·뒤로(왼쪽) 아이콘이 두 화면에서 같은 자리에 선다.
 * 목록은 왼쪽 칸을 비워 두고 제목을 싣는다. 상세는 큰 이름이 스크롤로 가려질 때만 가운데에 이름을 보인다(그때도 읽는 이름은 본문 h2 다).
 */
function PaletteBar({ t, title, titleId, pinned, backRef, onBack, onClose, globalScope = false }: {
  readonly t: T;
  readonly title: string;
  readonly titleId?: string;
  readonly globalScope?: boolean;
  readonly pinned?: boolean;
  readonly backRef?: Ref<HTMLButtonElement>;
  readonly onBack?: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div className={`commodore-palette-bar${onBack ? " is-detail" : ""}${pinned ? " is-pinned" : ""}`}>
      {onBack ? (
        <button ref={backRef} type="button" className="commodore-palette-icon" aria-label={t("commodore.plugins.detail.back")} title={t("commodore.plugins.detail.back")} onClick={onBack}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      ) : null}
      {titleId ? <h2 id={titleId} className="commodore-palette-title">{globalScope ? <GlobalPluginMark /> : null}{title}</h2> : <p className="commodore-palette-title" aria-hidden="true">{title}</p>}
      <button type="button" className="commodore-palette-icon" aria-label={t("commodore.plugins.palette.close")} title={t("commodore.plugins.palette.close")} onClick={onClose}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

/** 섹션마다 먼저 보이는 행 수 — 넘으면 「모두 보기」로 펼친다. */
const DETAIL_PREVIEW_ROWS = 5;

const PART_GLYPH: Readonly<Record<keyof PluginContents, ReactNode>> = {
  skills: <path d="M8 2.5l1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 10.7l-3.2 1.7.6-3.6L2.8 6.3l3.6-.5z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />,
  commands: <path d="M3.5 5l3 3-3 3M8.5 11.5h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />,
  agents: <><circle cx="8" cy="6" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M3.5 13c.6-2.3 2.4-3.5 4.5-3.5s3.9 1.2 4.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" /></>,
  hooks: <path d="M9 2.5 4.5 9H8l-1 4.5L11.5 7H8z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />,
  mcp: <><rect x="3" y="3" width="10" height="4" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" /><rect x="3" y="9" width="10" height="4" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" /></>,
};

type DetailRow = { readonly name: string; readonly commands: readonly string[] };

/**
 * 구성 섹션의 행 — 구성 이름마다 한 행이고, 실행 명령은 같은 이름의 훅·MCP 행 둘째 줄에 붙는다. 구성 목록에 없는 실행 명령도
 * 자기 이름의 행으로 남겨, 설치 전에 돌 명령이 하나도 가려지지 않게 한다.
 */
function detailSections(parts: PluginContents | undefined, runs: PluginCatalogEntry["runs"]): readonly (readonly [keyof PluginContents, CommodoreMessageKey, readonly DetailRow[]])[] {
  return DETAIL_PARTS.map(([key, label]) => {
    const kind = key === "hooks" ? "hook" : key === "mcp" ? "mcp" : null;
    const own = (runs ?? []).filter((run) => run.kind === kind);
    const names = [...(parts?.[key] ?? [])];
    for (const run of own) if (!names.includes(run.label)) names.push(run.label);
    const rows = names.map((name) => ({ name, commands: own.filter((run) => run.label === name).map((run) => run.command) }));
    return [key, label, rows] as const;
  }).filter(([, , rows]) => rows.length > 0);
}

function DetailSection({ t, partKey, label, rows }: { readonly t: T; readonly partKey: keyof PluginContents; readonly label: CommodoreMessageKey; readonly rows: readonly DetailRow[] }) {
  const [open, setOpen] = useState(false);
  const headId = useId();
  const shown = open || rows.length <= DETAIL_PREVIEW_ROWS ? rows : rows.slice(0, DETAIL_PREVIEW_ROWS);
  return (
    <section className="commodore-plugin-detail-section" aria-labelledby={headId}>
      <h3 id={headId} className="commodore-plugin-detail-head">{t(label)}<span>{rows.length}</span></h3>
      <div className="commodore-plugin-detail-rows">
        <ul>
          {shown.map((row, index) => (
            <li key={`${row.name}-${index}`} className="commodore-plugin-detail-row">
              <span className="commodore-plugin-detail-glyph" aria-hidden="true"><svg viewBox="0 0 16 16">{PART_GLYPH[partKey]}</svg></span>
              <span className="commodore-plugin-detail-row-main">
                <span className="commodore-plugin-detail-row-name">{row.name}</span>
                {row.commands.map((command, at) => <code key={at}>{command}</code>)}
              </span>
            </li>
          ))}
        </ul>
        {shown.length < rows.length ? <button type="button" className="commodore-plugin-detail-more" onClick={() => setOpen(true)}>{t("commodore.plugins.detail.showAll", { n: rows.length })}</button> : null}
      </div>
    </section>
  );
}

/** 링크 칸에 보일 글자 — 프로토콜과 끝 빗금을 뗀 주소. */
const linkText = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * 팔레트 안의 상세. 카탈로그 필드는 바로 보이고, 구성 이름·실행 명령·README 는 상세 응답이 오면 채워진다.
 * 조회가 실패해도 카탈로그 필드는 남는다. README 는 정화된 markdown 이다 — 그 표현은 공용 markdown 스타일이 맡고 여기서는 자리만 둔다.
 */
function PluginDetailView({ t, titleId, entry, detail, loading, error, installed, installedGlobally = false, globalScope = false, disabled = false, update, authServers, authControls, authInlineForm, authFailure, row, dismissConfirm, onFocusFallback, onBack, onClose, onInstall, onRemove, onRetry, onTrust, onCancel }: {
  readonly t: T;
  readonly titleId: string;
  readonly entry: PluginCatalogEntry;
  readonly detail: PluginDetail | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly installed: boolean;
  readonly installedGlobally?: boolean;
  readonly globalScope?: boolean;
  readonly disabled?: boolean;
  readonly update?: ReactNode;
  readonly authServers?: readonly ServerAuth[] | undefined;
  readonly authControls?: ReactNode;
  readonly authInlineForm?: ReactNode;
  readonly authFailure?: string | null;
  readonly row: RowState | null;
  readonly dismissConfirm: { current: () => boolean };
  readonly onFocusFallback: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onInstall: () => void;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
  readonly onTrust: (entry: PluginCatalogEntry) => void;
  readonly onCancel: () => void;
}) {
  const backRef = useRef<HTMLButtonElement | null>(null);
  const trustRef = useRef<HTMLButtonElement | null>(null);
  const cancelRemoveRef = useRef<HTMLButtonElement | null>(null);
  const removeRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLHeadingElement | null>(null);
  const confirmWasOpen = useRef(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pinned, setPinned] = useState(false);
  const shown = detail ? { ...entry, ...detail } : row?.entry ? { ...entry, ...row.entry } : entry;
  const title = titleOf(shown, entry.name);
  const working = row?.phase === "checking" || row?.phase === "saving";
  const trusting = row?.phase === "trust" && Boolean((row.entry ?? shown).runs?.length);
  const trustEntry = row?.entry ?? shown;
  const readme = detail?.readme ?? "";
  const readmeHtml = useMemo(() => (readme ? pluginReadmeHtml(readme) : ""), [readme]);
  const runs = detail?.runs ?? entry.runs;
  const sections = trusting ? [] : detailSections(detail?.contents, runs);
  const homepage = shown.homepage ? httpUrl(shown.homepage) : null;
  const repository = shown.repository ? httpUrl(shown.repository) : null;
  const facts: (readonly [CommodoreMessageKey, ReactNode])[] = [];
  if (shown.version) facts.push(["commodore.plugins.detail.version", `v${shown.version}`]);
  if (shown.author) facts.push(["commodore.plugins.detail.author", shown.author]);
  if (shown.category) facts.push(["commodore.plugins.detail.category", shown.category]);
  facts.push(["commodore.plugins.detail.marketplace", shown.marketplace]);
  if (shown.license) facts.push(["commodore.plugins.detail.license", shown.license]);
  if (homepage) facts.push(["commodore.plugins.homepage", <a href={homepage} target="_blank" rel="noopener noreferrer">{linkText(homepage)}</a>]);
  if (repository) facts.push(["commodore.plugins.detail.repository", <a href={repository} target="_blank" rel="noopener noreferrer">{linkText(repository)}</a>]);
  if (shown.keywords?.length) facts.push(["commodore.plugins.detail.keywords", shown.keywords.join(", ")]);
  useEffect(() => { backRef.current?.focus(); }, []);
  useEffect(() => { if (trusting) trustRef.current?.focus({ preventScroll: false }); }, [trusting]);
  useEffect(() => {
    const root = scrollRef.current;
    const name = nameRef.current;
    if (!root || !name || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([seen]) => setPinned(!seen?.isIntersecting), { root, threshold: 0 });
    observer.observe(name);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    dismissConfirm.current = () => {
      if (!confirmRemove) return false;
      setConfirmRemove(false);
      return true;
    };
    return () => { dismissConfirm.current = () => false; };
  }, [confirmRemove, dismissConfirm]);
  useEffect(() => {
    if (confirmRemove) {
      confirmWasOpen.current = true;
      cancelRemoveRef.current?.focus();
      return;
    }
    if (!confirmWasOpen.current) return;
    confirmWasOpen.current = false;
    if (removeRef.current) removeRef.current.focus();
    else onFocusFallback();
  }, [confirmRemove, onFocusFallback]);
  return (
    <div className="commodore-plugin-detail">
      <PaletteBar t={t} title={title} pinned={pinned} backRef={backRef} onBack={onBack} onClose={onClose} />
      <div ref={scrollRef} className="commodore-plugin-detail-scroll">
        <header className="commodore-plugin-detail-hero">
          <PluginTile name={title} iconId={shown.icon ? entry.id : undefined} size="detail" />
          <span className="commodore-plugin-detail-heading">
            <h2 ref={nameRef} id={titleId} className="commodore-plugin-detail-name">{title}</h2>
            <p className="commodore-plugin-detail-meta">{installed ? `${shown.marketplace} · ${t("commodore.plugins.palette.installed")}` : shown.marketplace}</p>
          </span>
          <span className="commodore-plugin-detail-action">
            {trusting ? null : installedGlobally ? <span className="commodore-plugins-state">{t("commodore.plugins.global.installed")}</span> : installed
              ? <button ref={removeRef} type="button" className="fc-btn fc-btn--secondary" disabled={confirmRemove || working || disabled} onClick={() => setConfirmRemove(true)}>{t("commodore.plugins.detail.remove")}</button>
              : <button type="button" className="fc-btn fc-btn--primary" disabled={working || disabled} aria-label={t(globalScope ? "commodore.plugins.global.installAria" : "commodore.plugins.palette.installAria", { plugin: title })} onClick={onInstall}>{working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}</button>}
          </span>
        </header>
        {shown.description ? <p className="commodore-plugin-detail-desc">{shown.description}</p> : null}
        {(installed || installedGlobally) && authServers?.length ? (
          <section className="commodore-plugin-detail-section" aria-labelledby={`${titleId}-auth`}>
            <h3 id={`${titleId}-auth`} className="commodore-plugin-detail-head">{t("commodore.plugins.auth.section")}</h3>
            <div className="commodore-plugin-detail-auth">
              <p className="commodore-plugin-detail-auth-hint">{t("commodore.plugins.auth.sharedHint")}</p>
              <div className="commodore-plugin-detail-auth-controls">{authControls}</div>
              {authFailure ? <p className="commodore-plugin-detail-status is-failed" role="alert">{authFailure}</p> : null}
              {authInlineForm}
            </div>
          </section>
        ) : null}
        {confirmRemove ? null : update}
        {confirmRemove ? (
          <div className="commodore-plugin-detail-notice" role="alert">
            <p>{t(globalScope ? "commodore.plugins.global.removeConfirm" : "commodore.plugins.removeConfirm", { plugin: title })}</p>
            <div className="commodore-plugin-detail-notice-actions">
              <button ref={cancelRemoveRef} type="button" className="fc-btn fc-btn--secondary" onClick={() => setConfirmRemove(false)}>{t("commodore.plugins.removeCancel")}</button>
              <button type="button" className="fc-btn fc-btn--secondary is-danger" disabled={working} onClick={() => { setConfirmRemove(false); onRemove(); }}>{t("commodore.plugins.detail.remove")}</button>
            </div>
          </div>
        ) : null}
        {loading ? <p className="commodore-plugin-detail-status" role="status">{t("commodore.plugins.detail.loading")}</p> : null}
        {error ? (
          <p className="commodore-plugin-detail-status is-failed" role="alert">
            <span>{t("commodore.plugins.detail.failed")}</span>
            <button type="button" className="commodore-plugins-text" onClick={onRetry}>{t("commodore.plugins.detail.retry")}</button>
          </p>
        ) : null}
        {row?.phase === "failed" ? <p className="commodore-plugin-detail-status is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</p> : null}
        {trusting ? <TrustPanel t={t} entry={trustEntry} onTrust={onTrust} onCancel={onCancel} trustRef={trustRef} /> : null}
        {sections.map(([key, label, rows]) => <DetailSection key={key} t={t} partKey={key} label={label} rows={rows} />)}
        <section className="commodore-plugin-detail-section" aria-labelledby={`${titleId}-about`}>
          <h3 id={`${titleId}-about`} className="commodore-plugin-detail-head">{t("commodore.plugins.detail.about")}</h3>
          <dl className="commodore-plugin-detail-info">
            {facts.map(([label, value]) => <div key={label} className="commodore-plugin-detail-fact"><dt>{t(label)}</dt><dd>{value}</dd></div>)}
          </dl>
        </section>
        {readmeHtml ? (
          <section className="commodore-plugin-detail-readme" aria-label={t("commodore.plugins.detail.readme")}>
            <h3 className="commodore-plugin-detail-head">{t("commodore.plugins.detail.readme")}</h3>
            {detail?.readmeTruncated ? <p className="commodore-plugin-detail-status">{t("commodore.plugins.detail.readmeTruncated")}</p> : null}
            <div className="markdown-body" dangerouslySetInnerHTML={{ __html: readmeHtml }} />
          </section>
        ) : null}
      </div>
    </div>
  );
}

const SearchGlyph = () => (
  <svg className="commodore-palette-search-glyph" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3 3" />
  </svg>
);

const CloseGlyph = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

/* ── 우측 본문 통합 스테이지 (A안: 통합 허브 + 상단 범위 바) ─────────────── */

const STAGE_MY_PREVIEW_LIMIT = 3;

type StageComponentFilter = "all" | "mcp" | "skills" | "hooks";
type StageSubview = "home" | "my";

interface StageRowState extends RowState {
  readonly targetScope: string;
  readonly server: ServerStore | null;
}

const BackArrowGlyph = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function matchesComponentFilter(entry: PluginCatalogEntry, filter: StageComponentFilter): boolean {
  if (filter === "all") return true;
  if (!entry.components) return false;
  if (filter === "mcp") return entry.components.mcp > 0;
  if (filter === "skills") return entry.components.skills > 0;
  return entry.components.hooks > 0;
}

function StageCatalogCard({
  t,
  entry,
  installed,
  installedGlobally,
  globalScope,
  disabled,
  hint,
  row,
  showTrust,
  onOpen,
  onInstall,
  onTrust,
  onCancel,
}: {
  readonly t: T;
  readonly entry: PluginCatalogEntry;
  readonly installed: boolean;
  readonly installedGlobally: boolean;
  readonly globalScope: boolean;
  readonly disabled: boolean;
  readonly hint?: string | undefined;
  readonly row: StageRowState | null;
  readonly showTrust: boolean;
  readonly onOpen: (triggerKey: string) => void;
  readonly onInstall: () => void;
  readonly onTrust: (entry: PluginCatalogEntry) => void;
  readonly onCancel: () => void;
}) {
  const shown = row?.entry ?? entry;
  const working = row?.phase === "checking" || row?.phase === "saving";
  const trusting = showTrust && row?.phase === "trust" && Boolean(shown.runs?.length);
  const trustRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { if (trusting) trustRef.current?.focus({ preventScroll: false }); }, [trusting]);
  const title = titleOf(shown, entry.name);
  const byline = [rowVersion(shown.version) || null, shown.author ? t("commodore.plugins.byAuthor", { name: shown.author }) : null].filter(Boolean).join(" · ");
  const sub = shown.description ?? (byline || null);
  const openTriggerKey = `card-open:${entry.id}`;
  const detailTriggerKey = `card-detail:${entry.id}`;

  return (
    <article className="commodore-stage-card">
      <button
        type="button"
        className="commodore-stage-card-open"
        data-plugin-id={entry.id}
        data-trigger-key={openTriggerKey}
        aria-label={t("commodore.plugins.detail.openAria", { plugin: title })}
        onClick={() => { if (!working && row?.phase !== "trust") onOpen(openTriggerKey); }}
      >
        <PluginTile name={title} iconId={shown.icon ? entry.id : undefined} size="card" />
        <span className="commodore-stage-item-copy">
          <span className="commodore-stage-item-head">
            <span className="commodore-stage-item-name">{title}</span>
            <Components t={t} components={shown.components} />
          </span>
          {sub ? <span className="commodore-stage-item-desc">{sub}</span> : null}
          <span className="commodore-stage-item-meta">
            <span>{shown.marketplace}</span>
            {byline && shown.description ? <span>· {byline}</span> : null}
          </span>
          {hint ? <span className="commodore-global-own-hint">{hint}</span> : null}
        </span>
      </button>
      {row?.phase === "failed" && showTrust ? <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</span> : null}
      {trusting ? <TrustPanel t={t} entry={shown} onTrust={onTrust} onCancel={onCancel} trustRef={trustRef} /> : null}
      <div className="commodore-stage-card-foot">
        <button
          type="button"
          className="commodore-plugins-text"
          data-plugin-id={entry.id}
          data-trigger-key={detailTriggerKey}
          onClick={() => { if (!working && row?.phase !== "trust") onOpen(detailTriggerKey); }}
        >
          {t("commodore.plugins.stage.viewDetail")}
        </button>
        <span className="commodore-stage-row-actions">
          {installedGlobally ? (
            <span className="commodore-stage-pill is-info">{t("commodore.plugins.global.installed")}</span>
          ) : installed ? (
            <span className="commodore-stage-pill is-positive">{t("commodore.plugins.palette.installed")}</span>
          ) : row?.phase === "trust" ? null : (
            <button
              type="button"
              className="fc-btn fc-btn--secondary"
              disabled={working || disabled}
              aria-label={t(globalScope ? "commodore.plugins.global.installAria" : "commodore.plugins.palette.installAria", { plugin: title })}
              onClick={onInstall}
            >
              {working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}
            </button>
          )}
        </span>
      </div>
    </article>
  );
}

function StageDetailView({
  t,
  titleId,
  backLabel,
  activeScope,
  activeScopeName,
  commodores,
  reachByCommodore,
  entry,
  detail,
  loading,
  error,
  globalInstalled,
  globalExcluded,
  installedInActiveScope,
  installedGloballyOnly,
  disabled,
  row,
  update,
  authServers,
  authControls,
  authInlineForm,
  authFailure,
  dismissConfirm,
  onBack,
  onInstallInScope,
  onRemoveInScope,
  onToggleGlobalReach,
  onToggleCommodoreReach,
  onRetry,
  onTrust,
  onCancelTrust,
}: {
  readonly t: T;
  readonly titleId: string;
  readonly backLabel: string;
  readonly activeScope: string;
  readonly activeScopeName: string;
  readonly commodores: ReturnType<typeof useCommodoreList>;
  readonly reachByCommodore: ReadonlyMap<string, { readonly plugins: readonly string[]; readonly excluded: readonly string[] }>;
  readonly entry: PluginCatalogEntry;
  readonly detail: PluginDetail | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly globalInstalled: readonly string[];
  readonly globalExcluded: readonly string[];
  readonly installedInActiveScope: boolean;
  readonly installedGloballyOnly: boolean;
  readonly disabled: boolean;
  readonly row: StageRowState | null;
  readonly update?: ReactNode;
  readonly authServers?: readonly ServerAuth[] | undefined;
  readonly authControls?: ReactNode;
  readonly authInlineForm?: ReactNode;
  readonly authFailure?: string | null;
  readonly dismissConfirm: { current: () => boolean };
  readonly onBack: () => void;
  readonly onInstallInScope: (targetScope: string) => void;
  readonly onRemoveInScope: (targetScope: string) => void;
  readonly onToggleGlobalReach: (on: boolean) => void;
  readonly onToggleCommodoreReach: (commodoreId: string, on: boolean) => void;
  readonly onRetry: () => void;
  readonly onTrust: (fresh: PluginCatalogEntry, targetScope: string) => void;
  readonly onCancelTrust: () => void;
}) {
  const backRef = useRef<HTMLButtonElement | null>(null);
  const trustRef = useRef<HTMLButtonElement | null>(null);
  const cancelRemoveRef = useRef<HTMLButtonElement | null>(null);
  const [confirmRemoveScope, setConfirmRemoveScope] = useState<string | null>(null);
  const shown = detail ? { ...entry, ...detail } : row?.entry ? { ...entry, ...row.entry } : entry;
  const title = titleOf(shown, entry.name);
  const working = row?.phase === "checking" || row?.phase === "saving";
  const trusting = row?.phase === "trust" && Boolean((row.entry ?? shown).runs?.length);
  const trustEntry = row?.entry ?? shown;
  const readme = detail?.readme ?? "";
  const readmeHtml = useMemo(() => (readme ? pluginReadmeHtml(readme) : ""), [readme]);
  const runs = detail?.runs ?? entry.runs;
  const sections = trusting ? [] : detailSections(detail?.contents, runs);
  const homepage = shown.homepage ? httpUrl(shown.homepage) : null;
  const repository = shown.repository ? httpUrl(shown.repository) : null;
  const isGlobalInstalled = globalInstalled.includes(entry.id);
  const isGlobalReachOn = pluginReachOn(globalExcluded, entry.id);

  const facts: (readonly [CommodoreMessageKey, ReactNode])[] = [];
  if (shown.version) facts.push(["commodore.plugins.detail.version", `v${shown.version}`]);
  if (shown.author) facts.push(["commodore.plugins.detail.author", shown.author]);
  if (shown.category) facts.push(["commodore.plugins.detail.category", shown.category]);
  facts.push(["commodore.plugins.detail.marketplace", shown.marketplace]);
  if (shown.license) facts.push(["commodore.plugins.detail.license", shown.license]);
  if (homepage) facts.push(["commodore.plugins.homepage", <a href={homepage} target="_blank" rel="noopener noreferrer">{linkText(homepage)}</a>]);
  if (repository) facts.push(["commodore.plugins.detail.repository", <a href={repository} target="_blank" rel="noopener noreferrer">{linkText(repository)}</a>]);
  if (shown.keywords?.length) facts.push(["commodore.plugins.detail.keywords", shown.keywords.join(", ")]);

  useEffect(() => { backRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (trusting) trustRef.current?.focus({ preventScroll: false }); }, [trusting]);
  useEffect(() => {
    dismissConfirm.current = () => {
      if (confirmRemoveScope === null) return false;
      setConfirmRemoveScope(null);
      return true;
    };
    return () => { dismissConfirm.current = () => false; };
  }, [confirmRemoveScope, dismissConfirm]);
  useEffect(() => {
    if (confirmRemoveScope !== null) cancelRemoveRef.current?.focus({ preventScroll: false });
  }, [confirmRemoveScope]);

  const anyInstalled = isGlobalInstalled || commodores.some((candidate) => (reachByCommodore.get(candidate.commodoreId)?.plugins ?? []).includes(entry.id));

  return (
    <div className="commodore-stage-detail">
      <div className="commodore-stage-back-bar">
        <button ref={backRef} type="button" className="commodore-stage-back-btn" onClick={onBack}>
          <BackArrowGlyph />
          <span>{backLabel}</span>
        </button>
      </div>

      <header className="commodore-stage-detail-hero">
        <div className="commodore-stage-detail-id">
          <PluginTile name={title} iconId={shown.icon ? entry.id : undefined} size="detail" />
          <div className="commodore-stage-detail-heading">
            <h2 id={titleId} className="commodore-stage-detail-name">{title}</h2>
            <p className="commodore-stage-detail-meta">
              {installedInActiveScope || installedGloballyOnly
                ? `${shown.marketplace} · ${installedGloballyOnly ? t("commodore.plugins.global.installed") : t("commodore.plugins.palette.installed")}`
                : shown.marketplace}
            </p>
          </div>
        </div>
        <div className="commodore-stage-detail-action">
          {trusting ? null : installedGloballyOnly ? (
            <span className="commodore-stage-pill is-info">{t("commodore.plugins.global.installed")}</span>
          ) : installedInActiveScope ? (
            <button
              type="button"
              className="fc-btn fc-btn--secondary"
              disabled={confirmRemoveScope !== null || working || disabled}
              onClick={() => setConfirmRemoveScope(activeScope)}
            >
              {t("commodore.plugins.detail.remove")}
            </button>
          ) : (
            <button
              type="button"
              className="fc-btn fc-btn--primary"
              disabled={working || disabled}
              aria-label={t(activeScope === "global" ? "commodore.plugins.global.installAria" : "commodore.plugins.palette.installAria", { plugin: title })}
              onClick={() => onInstallInScope(activeScope)}
            >
              {working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.stage.installInScope", { scope: activeScopeName })}
            </button>
          )}
          <p className="commodore-stage-session-note">{t("commodore.plugins.stage.appliesNextSession")}</p>
        </div>
      </header>

      {shown.description ? <p className="commodore-plugin-detail-desc">{shown.description}</p> : null}

      {confirmRemoveScope !== null ? (
        <div className="commodore-plugin-detail-notice" role="alert">
          <p>
            {t(
              confirmRemoveScope === "global" ? "commodore.plugins.global.removeConfirm" : "commodore.plugins.removeConfirm",
              { plugin: title },
            )}
          </p>
          <div className="commodore-plugin-detail-notice-actions">
            <button ref={cancelRemoveRef} type="button" className="fc-btn fc-btn--secondary" onClick={() => setConfirmRemoveScope(null)}>
              {t("commodore.plugins.removeCancel")}
            </button>
            <button
              type="button"
              className="fc-btn fc-btn--secondary is-danger"
              disabled={working}
              onClick={() => {
                const target = confirmRemoveScope;
                setConfirmRemoveScope(null);
                onRemoveInScope(target);
              }}
            >
              {t("commodore.plugins.detail.remove")}
            </button>
          </div>
        </div>
      ) : null}

      {confirmRemoveScope !== null ? null : update}
      {trusting && row ? (
        <TrustPanel
          t={t}
          entry={trustEntry}
          onTrust={(fresh) => onTrust(fresh, row.targetScope)}
          onCancel={onCancelTrust}
          trustRef={trustRef}
        />
      ) : null}

      {row?.phase === "failed" ? (
        <p className="commodore-plugin-detail-status is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</p>
      ) : null}

      <section className="commodore-plugin-detail-section" aria-labelledby={`${titleId}-scopes`}>
        <h3 id={`${titleId}-scopes`} className="commodore-plugin-detail-head">{t("commodore.plugins.stage.scopesSection")}</h3>
        <div className="commodore-stage-scopes-card">
          <div className="commodore-stage-scope-row">
            <div className="commodore-stage-scope-row-info">
              <span className="commodore-stage-scope-row-name">
                <GlobalPluginMark />
                <span>{t("commodore.plugins.global.group")}</span>
              </span>
              <span className="commodore-stage-scope-row-hint">
                {isGlobalInstalled ? t("commodore.plugins.stage.appliesNextSession") : t("commodore.plugins.stage.notInstalled")}
              </span>
            </div>
            <span className="commodore-stage-row-actions">
              {isGlobalInstalled ? (
                <>
                  <ObjectiveReachButton
                    t={t}
                    on={isGlobalReachOn}
                    locked={working || disabled}
                    label={t(isGlobalReachOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who: t("commodore.plugins.reach.everyone") })}
                    onToggle={() => onToggleGlobalReach(!isGlobalReachOn)}
                  />
                  <button
                    type="button"
                    className="fc-btn fc-btn--secondary"
                    disabled={working || disabled}
                    onClick={() => setConfirmRemoveScope("global")}
                  >
                    {t("commodore.plugins.detail.remove")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="fc-btn fc-btn--secondary"
                  disabled={working || disabled}
                  aria-label={t("commodore.plugins.global.installAria", { plugin: title })}
                  onClick={() => onInstallInScope("global")}
                >
                  {working && row?.targetScope === "global" ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}
                </button>
              )}
            </span>
          </div>

          {commodores.map((candidate) => {
            const saved = reachByCommodore.get(candidate.commodoreId);
            const ownPlugins = saved?.plugins ?? [];
            const ownExcluded = saved?.excluded ?? [];
            const ownInstalled = ownPlugins.includes(entry.id);
            const effective = effectiveCommodorePlugins(globalInstalled, ownPlugins);
            const replaced = effective.replaced.find((item) => item.pluginId === entry.id);
            const overlapId = isGlobalInstalled ? entry.id : replaced?.by;
            const globalReachForOverlap = overlapId ? pluginReachOn(globalExcluded, overlapId) : false;
            const ownReachOn = pluginReachOn(ownExcluded, entry.id);
            const reachLocked = Boolean(overlapId) && globalReachForOverlap;
            const cmName = candidate.alias ?? candidate.label;
            const hintText = ownInstalled
              ? t(reachLocked ? "commodore.plugins.reach.effectLocked" : ownReachOn ? "commodore.plugins.reach.effectOwn" : "commodore.plugins.reach.effectOff")
              : isGlobalInstalled
                ? t(isGlobalReachOn ? "commodore.plugins.reach.inheritedOn" : "commodore.plugins.reach.inheritedOff")
                : t("commodore.plugins.stage.notInstalled");
            return (
              <div key={candidate.commodoreId} className="commodore-stage-scope-row">
                <div className="commodore-stage-scope-row-info">
                  <span className="commodore-stage-scope-row-name">
                    <CommodoreAvatar commodoreId={candidate.commodoreId} state="idle" size={16} label="" decorative />
                    <span>{cmName}</span>
                    {isGlobalInstalled && !ownInstalled ? (
                      <span className="commodore-stage-pill is-info">{t("commodore.plugins.stage.globalInherited")}</span>
                    ) : null}
                  </span>
                  <span className="commodore-stage-scope-row-hint">{hintText}</span>
                </div>
                <span className="commodore-stage-row-actions">
                  {ownInstalled ? (
                    <>
                      <ObjectiveReachButton
                        t={t}
                        on={reachLocked || ownReachOn}
                        locked={reachLocked || working || disabled}
                        label={reachLocked ? t("commodore.plugins.reach.locked") : t(ownReachOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who: cmName })}
                        onToggle={() => onToggleCommodoreReach(candidate.commodoreId, !ownReachOn)}
                      />
                      <button
                        type="button"
                        className="fc-btn fc-btn--secondary"
                        disabled={working || disabled}
                        onClick={() => setConfirmRemoveScope(candidate.commodoreId)}
                      >
                        {t("commodore.plugins.detail.remove")}
                      </button>
                    </>
                  ) : isGlobalInstalled ? (
                    <span className="commodore-stage-pill is-info">{t("commodore.plugins.global.installed")}</span>
                  ) : (
                    <button
                      type="button"
                      className="fc-btn fc-btn--secondary"
                      disabled={working || disabled}
                      onClick={() => onInstallInScope(candidate.commodoreId)}
                    >
                      {working && row?.targetScope === candidate.commodoreId ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {anyInstalled && authServers?.length ? (
        <section className="commodore-plugin-detail-section" aria-labelledby={`${titleId}-auth`}>
          <h3 id={`${titleId}-auth`} className="commodore-plugin-detail-head">{t("commodore.plugins.auth.section")}</h3>
          <div className="commodore-plugin-detail-auth">
            <p className="commodore-plugin-detail-auth-hint">{t("commodore.plugins.auth.sharedHint")}</p>
            <div className="commodore-plugin-detail-auth-controls">{authControls}</div>
            {authFailure ? <p className="commodore-plugin-detail-status is-failed" role="alert">{authFailure}</p> : null}
            {authInlineForm}
          </div>
        </section>
      ) : null}

      {loading ? <p className="commodore-plugin-detail-status" role="status">{t("commodore.plugins.detail.loading")}</p> : null}
      {error ? (
        <p className="commodore-plugin-detail-status is-failed" role="alert">
          <span>{t("commodore.plugins.detail.failed")}</span>
          <button type="button" className="commodore-plugins-text" onClick={onRetry}>{t("commodore.plugins.detail.retry")}</button>
        </p>
      ) : null}

      {sections.map(([key, label, rows]) => <DetailSection key={key} t={t} partKey={key} label={label} rows={rows} />)}

      <section className="commodore-plugin-detail-section" aria-labelledby={`${titleId}-about`}>
        <h3 id={`${titleId}-about`} className="commodore-plugin-detail-head">{t("commodore.plugins.detail.about")}</h3>
        <dl className="commodore-plugin-detail-info">
          {facts.map(([label, value]) => <div key={label} className="commodore-plugin-detail-fact"><dt>{t(label)}</dt><dd>{value}</dd></div>)}
        </dl>
      </section>

      {readmeHtml ? (
        <section className="commodore-plugin-detail-readme" aria-label={t("commodore.plugins.detail.readme")}>
          <h3 className="commodore-plugin-detail-head">{t("commodore.plugins.detail.readme")}</h3>
          {detail?.readmeTruncated ? <p className="commodore-plugin-detail-status">{t("commodore.plugins.detail.readmeTruncated")}</p> : null}
          <div className="markdown-body" dangerouslySetInnerHTML={{ __html: readmeHtml }} />
        </section>
      ) : null}
    </div>
  );
}

/**
 * 우측 본문 통합 플러그인 스테이지(A안: 통합 허브 + 상단 범위 바).
 * 모달 스크림 없이 대화 스테이지 본문에서 전역·사령관별·마켓플레이스를 상단 범위 바로 전환하고,
 * 내 플러그인·2열 디렉터리·상세 드릴다운과 검색(IME)·필터·스크롤·초점 복원을 제공한다.
 */
export function GlobalPluginsStage(): ReactNode {
  const t = getT(useConsoleLocale());
  const activeServerId = useOptionalActiveServerStore()?.id ?? null;
  const { view, error } = useLiveCatalog(true);
  const global = useGlobalPlugins();
  const commodores = useCommodoreList();
  const [scope, setScope] = useState<string>("global");
  const [subview, setSubview] = useState<StageSubview>("home");
  const [detailOrigin, setDetailOrigin] = useState<StageSubview>("home");
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<StageComponentFilter>("all");
  const [marketFilter, setMarketFilter] = useState<string | null>(null);
  const [expandedCounts, setExpandedCounts] = useState<Readonly<Record<string, number>>>({});
  const [armed, setArmed] = useState<string | null>(null);
  const [row, setRow] = useState<StageRowState | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const [reachByCommodore, setReachByCommodore] = useState<ReadonlyMap<string, { readonly plugins: readonly string[]; readonly excluded: readonly string[] }>>(() => new Map());

  const mountedRef = useRef(true);
  const opGenRef = useRef(0);
  const invalidateStageOps = useCallback(() => {
    opGenRef.current += 1;
  }, []);
  const isCurrentOp = useCallback((opGen: number, originServer: ServerStore | null): boolean => (
    mountedRef.current
    && opGenRef.current === opGen
    && getActiveServer() === originServer
  ), []);

  const resetForServerSwitch = useCallback(() => {
    invalidateStageOps();
    setScope("global");
    setSubview("home");
    setOpenedId(null);
    setSearchDraft("");
    setQuery("");
    setTypeFilter("all");
    setMarketFilter(null);
    setExpandedCounts({});
    setArmed(null);
    setRow(null);
    setDetailError(null);
    void loadPluginCatalog();
  }, [invalidateStageOps]);

  useEffect(() => {
    mountedRef.current = true;
    const offSwitch = subscribeActiveServer((_store, reason) => {
      if (reason === "switch") resetForServerSwitch();
    }, { immediate: false });
    return () => {
      mountedRef.current = false;
      opGenRef.current += 1;
      offSwitch();
    };
  }, [resetForServerSwitch]);

  const prevServerIdRef = useRef<string | null>(activeServerId);
  useEffect(() => {
    if (prevServerIdRef.current === activeServerId) return;
    prevServerIdRef.current = activeServerId;
    resetForServerSwitch();
  }, [activeServerId, resetForServerSwitch]);

  const isComposingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const myBackRef = useRef<HTMLButtonElement | null>(null);
  const savedDetailScrollRef = useRef(0);
  const savedHomeScrollRef = useRef(0);
  const returnTriggerKeyRef = useRef<string | null>(null);
  const returnPluginIdRef = useRef<string | null>(null);
  const focusMyBackRef = useRef(false);
  const restoreMyTriggerRef = useRef(false);
  const dismissConfirm = useRef<() => boolean>(() => false);
  const headingId = useId();
  const detailTitleId = useId();
  const replacementId = useId();

  const globalScope = scope === "global";
  const marketScope = scope === MARKET_SCOPE;
  const commodoreId = globalScope || marketScope ? undefined : scope;
  const scopeCommodore = useCommodore(commodoreId ?? null);
  const globalInstalled = global.view?.plugins ?? [];
  const globalExcluded = global.view?.objectiveExcluded ?? [];
  const installed = globalScope ? globalInstalled : (scopeCommodore.view?.state.plugins ?? []);
  const effectiveInfo = useMemo(
    () => globalScope
      ? { effective: globalInstalled, replaced: [] as readonly GlobalPluginReplacement[] }
      : effectiveCommodorePlugins(globalInstalled, installed),
    [globalScope, globalInstalled, installed],
  );
  const effectiveForScope = effectiveInfo.effective;
  const replacements = useMemo(
    () => new Map(effectiveInfo.replaced.map((item) => [item.pluginId, item])),
    [effectiveInfo.replaced],
  );

  const reportReach = useCallback((id: string, plugins: readonly string[], excluded: readonly string[]) => {
    setReachByCommodore((current) => {
      const prev = current.get(id);
      if (prev && prev.plugins.join("\0") === plugins.join("\0") && prev.excluded.join("\0") === excluded.join("\0")) return current;
      const next = new Map(current);
      next.set(id, { plugins, excluded });
      return next;
    });
  }, []);

  useEffect(() => {
    for (const candidate of commodores) void loadCommodore(candidate.commodoreId);
  }, [commodores]);

  useEffect(() => {
    if (!globalScope && !marketScope && !commodores.some((candidate) => candidate.commodoreId === scope)) {
      setScope("global");
      setSubview("home");
      setOpenedId(null);
    }
  }, [commodores, globalScope, marketScope, scope]);

  const pluginUpdates = usePluginUpdates();
  const detailEpoch = useDetailGeneration();
  const globalAuthKey = globalInstalled.length ? `${globalInstalled.join("\n")}\n${detailEpoch}` : "";
  const commodoreAuthKey = commodoreId && effectiveForScope.length ? `${effectiveForScope.join("\n")}\n${detailEpoch}` : "";
  const globalAuth = usePluginAuthController(t, "global", globalAuthKey);
  const commodoreAuth = usePluginAuthController(t, commodoreId ?? null, commodoreAuthKey);
  const activeAuth = globalScope ? globalAuth : commodoreAuth;
  const busy = pluginUpdates.busy || activeAuth.busy || row?.phase === "checking" || row?.phase === "saving";

  useEffect(() => {
    if (!openedId) return;
    const id = openedId;
    if (readCachedPluginDetail(id) !== undefined) { setDetailLoading(false); setDetailError(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    void loadPluginDetail(id).then(
      () => { if (!cancelled) setDetailLoading(false); },
      (reason) => { if (!cancelled) { setDetailLoading(false); setDetailError(codeOf(reason)); } },
    );
    return () => { cancelled = true; };
  }, [openedId, detailEpoch, detailRetry]);

  // 상세 → 목록 복귀 시 스크롤 위치와 실제 눌렀던 버튼 초점을 복원한다.
  useEffect(() => {
    if (openedId !== null) return;
    const triggerKey = returnTriggerKeyRef.current;
    const pluginId = returnPluginIdRef.current;
    if (!triggerKey && !pluginId) return;
    returnTriggerKeyRef.current = null;
    returnPluginIdRef.current = null;
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.scrollTop = savedDetailScrollRef.current;
    const exact = triggerKey
      ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-trigger-key]")).find((el) => el.getAttribute("data-trigger-key") === triggerKey) ?? null
      : null;
    const fallback = pluginId
      ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-plugin-id]")).find((el) => el.getAttribute("data-plugin-id") === pluginId) ?? null
      : null;
    (exact ?? fallback)?.focus({ preventScroll: true });
  }, [openedId, subview]);

  // 내 플러그인 진입 시 뒤로가기 버튼으로, 홈 복귀 시 스크롤·모두 보기 버튼으로 초점을 이동한다.
  useEffect(() => {
    if (openedId !== null || marketScope) return;
    if (subview === "my" && focusMyBackRef.current) {
      focusMyBackRef.current = false;
      myBackRef.current?.focus({ preventScroll: true });
      return;
    }
    if (subview === "home" && restoreMyTriggerRef.current) {
      restoreMyTriggerRef.current = false;
      const scroller = scrollRef.current;
      if (scroller) {
        scroller.scrollTop = savedHomeScrollRef.current;
        scroller.querySelector<HTMLElement>('[data-stage-open-my="1"]')?.focus({ preventScroll: true });
      }
    }
  }, [subview, openedId, marketScope]);

  const enabled = useMemo(() => view?.marketplaces.filter((marketplace) => marketplace.enabled) ?? [], [view]);
  useEffect(() => {
    if (marketFilter && !enabled.some((marketplace) => marketplace.name === marketFilter)) setMarketFilter(null);
  }, [enabled, marketFilter]);

  const total = enabled.reduce((sum, marketplace) => sum + marketplace.pluginCount, 0);
  const installedSet = useMemo(() => new Set(installed), [installed]);
  const effectiveSet = useMemo(() => new Set(effectiveForScope), [effectiveForScope]);
  const entriesById = useMemo(() => new Map((view?.plugins ?? []).map((entry) => [entry.id, entry])), [view]);
  const marketplacesByName = useMemo(() => new Map((view?.marketplaces ?? []).map((marketplace) => [marketplace.name, marketplace])), [view]);

  const needle = query.trim().toLowerCase();
  const matchesEntry = (entry: PluginCatalogEntry) => (
    (marketFilter === null || entry.marketplace === marketFilter)
    && matchesComponentFilter(entry, typeFilter)
    && (!needle || [
      entry.name,
      entry.displayName,
      entry.description,
      entry.category,
      entry.author,
      entry.marketplace,
      entry.license,
      entry.keywords?.join(" "),
    ].some((value) => value?.toLowerCase().includes(needle) ?? false))
  );

  const openDetail = (id: string, origin: StageSubview, triggerKey: string) => {
    savedDetailScrollRef.current = scrollRef.current?.scrollTop ?? 0;
    returnTriggerKeyRef.current = triggerKey;
    returnPluginIdRef.current = id;
    setDetailOrigin(origin);
    setDetailError(null);
    setDetailLoading(readCachedPluginDetail(id) === undefined);
    setOpenedId(id);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const backToList = useCallback(() => {
    invalidateStageOps();
    setOpenedId(null);
    setRow(null);
  }, [invalidateStageOps]);

  const openMyPlugins = () => {
    savedHomeScrollRef.current = scrollRef.current?.scrollTop ?? 0;
    focusMyBackRef.current = true;
    setSubview("my");
    setOpenedId(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const backToHome = useCallback(() => {
    restoreMyTriggerRef.current = true;
    setSubview("home");
    setOpenedId(null);
  }, []);

  const selectScope = (next: string) => {
    invalidateStageOps();
    setScope(next);
    setSubview("home");
    setOpenedId(null);
    setArmed(null);
    setRow(null);
    pluginUpdates.setTrust(null);
  };

  const browseFromMarketplace = (marketplaceName: string) => {
    setScope("global");
    setSubview("home");
    setOpenedId(null);
    setMarketFilter(marketplaceName);
    setSearchDraft("");
    setQuery("");
    setTypeFilter("all");
  };

  const resetFilters = () => {
    isComposingRef.current = false;
    setSearchDraft("");
    setQuery("");
    setTypeFilter("all");
    setMarketFilter(null);
  };

  const cancelPendingRow = useCallback(() => {
    invalidateStageOps();
    setRow(null);
  }, [invalidateStageOps]);

  const mutateInScope = (targetScope: string, pluginId: string, selected: boolean, trusted = false) => (
    targetScope === "global"
      ? setGlobalPlugin(pluginId, selected, trusted)
      : setCommodorePlugin(targetScope, pluginId, selected, trusted)
  );

  const saveInScope = (
    targetScope: string,
    pluginId: string,
    trusted: boolean,
    entry?: PluginCatalogEntry,
    continuation?: { readonly opGen: number; readonly originServer: ServerStore | null },
  ) => {
    const originServer = continuation ? continuation.originServer : getActiveServer();
    const opGen = continuation ? continuation.opGen : ++opGenRef.current;
    if (continuation && !isCurrentOp(opGen, originServer)) return;
    if (!continuation && row?.phase === "trust" && row.server !== originServer) {
      cancelPendingRow();
      return;
    }
    setRow({ pluginId, targetScope, server: originServer, phase: "saving", ...(entry ? { entry } : {}) });
    void mutateInScope(targetScope, pluginId, true, trusted).then(
      () => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow(null);
      },
      (reason) => {
        if (!isCurrentOp(opGen, originServer)) return;
        const code = codeOf(reason);
        if (code === "trust_required") {
          void inspectPlugin(pluginId).then(
            (fresh) => {
              if (!isCurrentOp(opGen, originServer)) return;
              setRow({ pluginId, targetScope, server: originServer, phase: "trust", entry: fresh });
            },
            (again) => {
              if (!isCurrentOp(opGen, originServer)) return;
              setRow({ pluginId, targetScope, server: originServer, phase: "failed", code: codeOf(again) });
            },
          );
          return;
        }
        setRow({ pluginId, targetScope, server: originServer, phase: "failed", code, ...(entry ? { entry } : {}) });
      },
    );
  };

  const installInScope = (targetScope: string, entry: PluginCatalogEntry) => {
    if (!global.view || busy) return;
    if (targetScope !== "global" && global.view.plugins.includes(entry.id)) return;
    const originServer = getActiveServer();
    const opGen = ++opGenRef.current;
    setRow({ pluginId: entry.id, targetScope, server: originServer, phase: "checking" });
    void inspectPlugin(entry.id).then(
      (fresh) => {
        if (!isCurrentOp(opGen, originServer)) return;
        if (fresh.runs?.length) setRow({ pluginId: entry.id, targetScope, server: originServer, phase: "trust", entry: fresh });
        else saveInScope(targetScope, entry.id, false, fresh, { opGen, originServer });
      },
      (reason) => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow({ pluginId: entry.id, targetScope, server: originServer, phase: "failed", code: codeOf(reason) });
      },
    );
  };

  const removeInScope = (targetScope: string, pluginId: string) => {
    if (busy) return;
    const originServer = getActiveServer();
    const opGen = ++opGenRef.current;
    pluginUpdates.setTrust(null);
    setRow({ pluginId, targetScope, server: originServer, phase: "saving" });
    void mutateInScope(targetScope, pluginId, false).then(
      () => {
        if (!isCurrentOp(opGen, originServer)) return;
        setArmed(null);
        setRow(null);
      },
      (reason) => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow({ pluginId, targetScope, server: originServer, phase: "failed", code: codeOf(reason) });
      },
    );
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (dismissConfirm.current()) { event.preventDefault(); return; }
      if (activeAuth.form) { activeAuth.setForm(null); event.preventDefault(); return; }
      if (pluginUpdates.trust) { pluginUpdates.setTrust(null); event.preventDefault(); return; }
      if (row?.phase === "trust") { cancelPendingRow(); event.preventDefault(); return; }
      if (openedId !== null) { backToList(); event.preventDefault(); return; }
      if (subview === "my" && !marketScope && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
        backToHome();
        event.preventDefault();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeAuth, backToHome, backToList, cancelPendingRow, marketScope, openedId, pluginUpdates, row, subview]);

  const filtering = Boolean(needle) || marketFilter !== null || typeFilter !== "all";
  const pool = (view?.plugins ?? []).filter(matchesEntry);
  const groups = enabled.map((marketplace) => {
    const allForMarket = pool.filter((entry) => entry.marketplace === marketplace.name);
    const defaultCap = filtering ? MAX_RESULTS : PREVIEW_PER_MARKETPLACE;
    const cap = expandedCounts[marketplace.name] ?? defaultCap;
    const items = allForMarket.slice(0, cap);
    const remaining = Math.max(0, allForMarket.length - items.length);
    return { marketplace, items, totalMatched: allForMarket.length, remaining };
  }).filter((group) => group.items.length > 0);

  const expandMarketplace = (marketplaceName: string, fullCount: number) => {
    setExpandedCounts((current) => {
      const prev = current[marketplaceName] ?? (filtering ? MAX_RESULTS : PREVIEW_PER_MARKETPLACE);
      return { ...current, [marketplaceName]: Math.min(fullCount, prev + EXPAND_STEP) };
    });
  };

  const renderUpdate = (entry: PluginCatalogEntry, visible: boolean): ReactNode => {
    if (!effectiveSet.has(entry.id)) return null;
    const state = pluginUpdates.updates[entry.id];
    const trust = visible && pluginUpdates.trust?.pluginId === entry.id ? pluginUpdates.trust : null;
    const available = Boolean(entry.latestVersion || state?.kind === "failed");
    if (!available && !state) return null;
    return (
      <>
        <div className="commodore-palette-update">
          <PluginUpdateMark t={t} entry={entry} state={state} />
          {available && !trust ? (
            <button
              type="button"
              className="fc-btn fc-btn--secondary"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setArmed(null);
                setRow(null);
                if (entry.latestVersion && entry.latestRuns?.length) {
                  pluginUpdates.setTrust({ pluginId: entry.id, version: entry.latestVersion, runs: entry.latestRuns });
                } else {
                  void pluginUpdates.update(entry.id);
                }
              }}
            >
              {t(state?.kind === "failed" ? "commodore.plugins.update.retry" : "commodore.plugins.update.action")}
            </button>
          ) : null}
        </div>
        {trust ? (
          <PluginUpdateTrust
            t={t}
            trust={trust}
            busy={busy}
            onCancel={() => pluginUpdates.setTrust(null)}
            onUpdate={() => { if (!busy) void pluginUpdates.update(entry.id, trust); }}
          />
        ) : null}
      </>
    );
  };

  const scopeName = marketScope
    ? t("commodore.marketplaces.title")
    : globalScope
      ? t("commodore.plugins.scope.global")
      : commodoreId
        ? commodoreName(commodoreId, t)
        : t("commodore.plugins.scope.global");
  const lede = marketScope
    ? t("commodore.plugins.scope.ledeMarket")
    : globalScope
      ? t("commodore.plugins.scope.ledeGlobal")
      : t("commodore.plugins.scope.ledeCommodore", { name: scopeName });
  const marketCount = view?.marketplaces.length ?? 0;

  const entryOf = (pluginId: string): PluginCatalogEntry => {
    const hit = entriesById.get(pluginId);
    if (hit) return hit;
    const parts = splitPluginId(pluginId);
    return { id: pluginId, name: parts.plugin, marketplace: parts.marketplace };
  };

  const myPluginIds = useMemo(() => {
    const all = globalScope ? globalInstalled : [...globalInstalled, ...installed.filter((id) => !globalInstalled.includes(id))];
    return all.filter((pluginId) => matchesEntry(entryOf(pluginId)));
  }, [globalScope, globalInstalled, installed, entriesById, marketFilter, typeFilter, needle]);

  const renderMyRow = (pluginId: string, origin: StageSubview): ReactNode => {
    const entry = entryOf(pluginId);
    const title = titleOf(entry, entry.name);
    const isGlobalItem = globalInstalled.includes(pluginId);
    const isOwnItem = !globalScope && installedSet.has(pluginId);
    const inheritedOnly = !globalScope && isGlobalItem && !isOwnItem;
    const replacement = !globalScope ? replacements.get(pluginId) : undefined;
    const source = marketplacesByName.get(entry.marketplace);
    const statusMark = view && !source?.enabled
      ? <span className="commodore-plugins-state is-warn">{t("commodore.plugins.marketplaceOff")}</span>
      : view && !entriesById.has(pluginId)
        ? <span className="commodore-plugins-state">{t("commodore.plugins.notListed")}</span>
        : null;
    const openKey = `my-open:${pluginId}`;
    const viewKey = `my-view:${pluginId}`;
    const removeArmed = armed === pluginId;

    let reachNode: ReactNode = null;
    if (globalScope) {
      const on = pluginReachOn(globalExcluded, pluginId);
      const names = commodores.flatMap((candidate) => {
        if (on) return [];
        const saved = reachByCommodore.get(candidate.commodoreId);
        if (!saved?.plugins.includes(pluginId) || !pluginReachOn(saved.excluded, pluginId)) return [];
        return [candidate.alias ?? candidate.label];
      });
      const label = t(on ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who: t("commodore.plugins.reach.everyone") });
      reachNode = (
        <>
          <ObjectiveReachButton
            t={t}
            on={on}
            locked={busy}
            label={label}
            onToggle={() => {
              const originServer = getActiveServer();
              const opGen = ++opGenRef.current;
              void setGlobalPluginReach(pluginId, !on).catch((reason) => {
                if (!isCurrentOp(opGen, originServer)) return;
                setRow({ pluginId, targetScope: "global", server: originServer, phase: "failed", code: codeOf(reason) });
              });
            }}
          />
          {names.length ? <span className="commodore-plugin-reach-note">{t("commodore.plugins.reach.effectException", { names: names.join(", ") })}</span> : null}
        </>
      );
    } else if (inheritedOnly) {
      reachNode = (
        <span className="commodore-stage-pill is-info">{t("commodore.plugins.stage.globalInherited")}</span>
      );
    } else if (commodoreId) {
      const overlapId = isGlobalItem ? pluginId : replacement?.by;
      const globalOn = overlapId ? pluginReachOn(globalExcluded, overlapId) : false;
      const ownOn = pluginReachOn(scopeCommodore.view?.state.objectiveExcluded, pluginId);
      const locked = Boolean(overlapId) && globalOn;
      const label = locked ? t("commodore.plugins.reach.locked") : t(ownOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off", { who: scopeName });
      reachNode = (
        <ObjectiveReachButton
          t={t}
          on={locked || ownOn}
          locked={locked || busy}
          label={label}
          onToggle={() => {
            const originServer = getActiveServer();
            const opGen = ++opGenRef.current;
            void setCommodorePluginReach(commodoreId, pluginId, !ownOn).catch((reason) => {
              if (!isCurrentOp(opGen, originServer)) return;
              setRow({ pluginId, targetScope: commodoreId, server: originServer, phase: "failed", code: codeOf(reason) });
            });
          }}
        />
      );
    }

    return (
      <article
        key={pluginId}
        className={`commodore-stage-my-row${replacement ? " is-replaced" : ""}`}
        aria-describedby={replacement ? `${replacementId}-${pluginId}` : undefined}
      >
        <div className="commodore-stage-my-main">
          <button
            type="button"
            className="commodore-stage-row-open"
            data-plugin-id={pluginId}
            data-trigger-key={openKey}
            aria-label={t("commodore.plugins.detail.openAria", { plugin: title })}
            onClick={() => openDetail(pluginId, origin, openKey)}
          >
            {isGlobalItem && !globalScope ? (
              <span className="commodore-global-tile">
                <PluginTile name={title} iconId={entry.icon ? pluginId : undefined} size="card" />
                <span className="commodore-global-badge"><GlobalPluginMark /></span>
              </span>
            ) : (
              <PluginTile name={title} iconId={entry.icon ? pluginId : undefined} size="card" />
            )}
            <span className="commodore-stage-item-copy">
              <span className="commodore-stage-item-head">
                <span className="commodore-stage-item-name">{title}</span>
                <span className="commodore-plugins-at">@{entry.marketplace}</span>
                <Components t={t} components={entry.components} />
              </span>
              {entry.description || rowVersion(entry.version) ? (
                <span className="commodore-stage-item-desc">{entry.description ?? rowVersion(entry.version)}</span>
              ) : null}
            </span>
          </button>
          <span className="commodore-stage-row-actions">
            {statusMark}
            {activeAuth.renderControls(pluginId, true)}
            {reachNode}
            {globalScope || isOwnItem ? (
              <button
                type="button"
                className={`fc-btn fc-btn--secondary${removeArmed ? " is-danger" : ""}`}
                disabled={busy}
                onClick={() => {
                  if (removeArmed) removeInScope(globalScope ? "global" : commodoreId!, pluginId);
                  else setArmed(pluginId);
                }}
              >
                {t(removeArmed ? "commodore.plugins.removeArmed" : "commodore.plugins.remove")}
              </button>
            ) : null}
            <button
              type="button"
              className="fc-btn fc-btn--secondary"
              data-plugin-id={pluginId}
              data-trigger-key={viewKey}
              onClick={() => openDetail(pluginId, origin, viewKey)}
            >
              {t("commodore.plugins.stage.view")}
            </button>
          </span>
        </div>
        {renderUpdate(entry, openedId === null)}
        {activeAuth.renderInlineForm(pluginId, title, false)}
        {row?.pluginId === pluginId && row.phase === "failed" ? (
          <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</span>
        ) : null}
        <ReplacementHint t={t} replacement={replacement} id={`${replacementId}-${pluginId}`} />
      </article>
    );
  };

  const scopeBar = (
    <div className="commodore-stage-scopes" role="tablist" aria-label={t("commodore.plugins.scope.rail")}>
      <button
        type="button"
        className="commodore-stage-scope"
        role="tab"
        aria-selected={globalScope}
        onClick={() => selectScope("global")}
      >
        <GlobalPluginMark />
        <span>{t("commodore.plugins.scope.global")}</span>
        {globalAuth.pendingCount > 0 ? (
          <span
            className="commodore-scope-attn"
            title={t("commodore.plugins.auth.badgeAria", { n: globalAuth.pendingCount })}
            aria-label={t("commodore.plugins.auth.badgeAria", { n: globalAuth.pendingCount })}
          />
        ) : null}
        <span className="commodore-stage-scope-count">{globalInstalled.length}</span>
      </button>
      {commodores.map((candidate) => {
        const saved = reachByCommodore.get(candidate.commodoreId);
        const effCount = effectiveCommodorePlugins(globalInstalled, saved?.plugins ?? []).effective.length;
        const selected = scope === candidate.commodoreId;
        return (
          <button
            key={candidate.commodoreId}
            type="button"
            className="commodore-stage-scope"
            role="tab"
            aria-selected={selected}
            onClick={() => selectScope(candidate.commodoreId)}
          >
            <CommodoreAvatar commodoreId={candidate.commodoreId} state="idle" size={16} label="" decorative />
            <span>{candidate.alias ?? candidate.label}</span>
            {selected && commodoreAuth.pendingCount > 0 ? (
              <span
                className="commodore-scope-attn"
                title={t("commodore.plugins.auth.badgeAria", { n: commodoreAuth.pendingCount })}
                aria-label={t("commodore.plugins.auth.badgeAria", { n: commodoreAuth.pendingCount })}
              />
            ) : null}
            <span className="commodore-stage-scope-count">{effCount}</span>
          </button>
        );
      })}
      <span className="commodore-stage-scope-sep" role="separator" aria-orientation="vertical" />
      <button
        type="button"
        className="commodore-stage-scope"
        role="tab"
        aria-selected={marketScope}
        onClick={() => selectScope(MARKET_SCOPE)}
      >
        <MarketplaceMark />
        <span>{t("commodore.marketplaces.title")}</span>
        <span className="commodore-stage-scope-count">{enabled.length}/{marketCount}</span>
      </button>
    </div>
  );

  const typeFilters: readonly (readonly [StageComponentFilter, CommodoreMessageKey])[] = [
    ["all", "commodore.plugins.stage.typeAll"],
    ["mcp", "commodore.plugins.stage.typeMcp"],
    ["skills", "commodore.plugins.stage.typeSkills"],
    ["hooks", "commodore.plugins.stage.typeHooks"],
  ];

  const toolbar = (
    <div className="commodore-stage-toolbar">
      <div className="commodore-stage-toolbar-main">
        <div className="commodore-palette-search is-inline">
          <SearchGlyph />
          <input
            ref={searchRef}
            type="search"
            className="commodore-palette-input"
            value={searchDraft}
            placeholder={t("commodore.plugins.palette.search", { n: total })}
            aria-label={t("commodore.plugins.palette.searchAria")}
            autoComplete="off"
            spellCheck={false}
            onCompositionStart={() => { isComposingRef.current = true; }}
            onCompositionEnd={(event) => {
              isComposingRef.current = false;
              const next = event.currentTarget.value;
              setSearchDraft(next);
              setQuery(next);
            }}
            onChange={(event) => {
              const next = event.target.value;
              setSearchDraft(next);
              if (!isComposingRef.current && !(event.nativeEvent as InputEvent).isComposing) {
                setQuery(next);
              }
            }}
          />
          {searchDraft ? (
            <button
              type="button"
              className="commodore-search-clear"
              aria-label={t("commodore.plugins.palette.clearSearch")}
              onClick={() => {
                isComposingRef.current = false;
                setSearchDraft("");
                setQuery("");
                searchRef.current?.focus({ preventScroll: true });
              }}
            >
              <CloseGlyph />
            </button>
          ) : null}
        </div>
        <div className="commodore-stage-types" role="radiogroup" aria-label={t("commodore.plugins.stage.typeAria")}>
          {typeFilters.map(([key, labelKey]) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={typeFilter === key}
              className="commodore-stage-type-btn"
              onClick={() => setTypeFilter(key)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>
      {enabled.length > 0 ? (
        <div className="commodore-palette-filters" role="group" aria-label={t("commodore.plugins.palette.filterAria")}>
          <button type="button" className="commodore-palette-chip" aria-pressed={marketFilter === null} onClick={() => setMarketFilter(null)}>
            {t("commodore.plugins.palette.all")} <span>{total}</span>
          </button>
          {enabled.map((marketplace) => (
            <button
              key={marketplace.name}
              type="button"
              className="commodore-palette-chip"
              aria-pressed={marketFilter === marketplace.name}
              onClick={() => setMarketFilter(marketplace.name)}
            >
              {marketplace.name} <span>{marketplace.pluginCount}</span>
            </button>
          ))}
          <button type="button" className="commodore-plugins-text commodore-palette-manage-link" onClick={() => selectScope(MARKET_SCOPE)}>
            {t("commodore.plugins.palette.manageMarketplaces")}
          </button>
        </div>
      ) : null}
    </div>
  );

  const opened = openedId
    ? entriesById.get(openedId) ?? (effectiveSet.has(openedId) ? entryOf(openedId) : null)
    : null;
  const openedDetail = openedId ? readCachedPluginDetail(openedId) : undefined;

  return (
    <section className="commodore-plugins-stage" aria-labelledby={opened ? detailTitleId : headingId}>
      {commodores.map((candidate) => (
        <CommodoreReachWatch key={candidate.commodoreId} id={candidate.commodoreId} onChange={reportReach} />
      ))}
      <div ref={scrollRef} className="commodore-plugins-stage-scroll">
        <div className="commodore-plugins-stage-inner">
          {opened ? (
            <StageDetailView
              t={t}
              titleId={detailTitleId}
              backLabel={t(detailOrigin === "my" ? "commodore.plugins.stage.backToMyPlugins" : "commodore.plugins.stage.backToPlugins")}
              activeScope={globalScope ? "global" : commodoreId!}
              activeScopeName={scopeName}
              commodores={commodores}
              reachByCommodore={reachByCommodore}
              entry={opened}
              detail={openedDetail}
              loading={detailLoading && !openedDetail}
              error={detailError}
              globalInstalled={globalInstalled}
              globalExcluded={globalExcluded}
              installedInActiveScope={installedSet.has(opened.id)}
              installedGloballyOnly={!globalScope && globalInstalled.includes(opened.id) && !installedSet.has(opened.id)}
              disabled={!global.view || busy}
              row={row?.pluginId === opened.id ? row : null}
              update={renderUpdate(opened, true)}
              authServers={activeAuth.authOf.get(opened.id)}
              authControls={activeAuth.renderControls(opened.id, false)}
              authInlineForm={activeAuth.renderInlineForm(opened.id, titleOf(openedDetail ?? opened, opened.name), false)}
              authFailure={activeAuth.failure}
              dismissConfirm={dismissConfirm}
              onBack={backToList}
              onInstallInScope={(targetScope) => installInScope(targetScope, opened)}
              onRemoveInScope={(targetScope) => removeInScope(targetScope, opened.id)}
              onToggleGlobalReach={(on) => {
                const originServer = getActiveServer();
                const opGen = ++opGenRef.current;
                void setGlobalPluginReach(opened.id, on).catch((reason) => {
                  if (!isCurrentOp(opGen, originServer)) return;
                  setRow({ pluginId: opened.id, targetScope: "global", server: originServer, phase: "failed", code: codeOf(reason) });
                });
              }}
              onToggleCommodoreReach={(targetId, on) => {
                const originServer = getActiveServer();
                const opGen = ++opGenRef.current;
                void setCommodorePluginReach(targetId, opened.id, on).catch((reason) => {
                  if (!isCurrentOp(opGen, originServer)) return;
                  setRow({ pluginId: opened.id, targetScope: targetId, server: originServer, phase: "failed", code: codeOf(reason) });
                });
              }}
              onRetry={() => setDetailRetry((n) => n + 1)}
              onTrust={(fresh, targetScope) => saveInScope(targetScope, opened.id, true, fresh)}
              onCancelTrust={cancelPendingRow}
            />
          ) : marketScope ? (
            <>
              <header className="commodore-stage-head">
                <div className="commodore-stage-head-main">
                  <h1 id={headingId} className="commodore-stage-title">{t("commodore.marketplaces.title")}</h1>
                  <p className="commodore-stage-lede">{lede}</p>
                </div>
              </header>
              {scopeBar}
              <MarketplaceSettings onBrowseMarketplace={browseFromMarketplace} />
            </>
          ) : subview === "my" ? (
            <>
              <div className="commodore-stage-back-bar">
                <button ref={myBackRef} type="button" className="commodore-stage-back-btn" onClick={backToHome}>
                  <BackArrowGlyph />
                  <span>{t("commodore.plugins.stage.backToPlugins")}</span>
                </button>
              </div>
              <header className="commodore-stage-head">
                <div className="commodore-stage-head-main">
                  <h1 id={headingId} className="commodore-stage-title">{t("commodore.plugins.stage.myPluginsCount", { scope: scopeName })}</h1>
                  <p className="commodore-stage-lede">{t("commodore.plugins.stage.myPluginsLede", { scope: scopeName, n: effectiveForScope.length })}</p>
                </div>
              </header>
              {toolbar}
              {activeAuth.pendingCount > 0 ? (
                <div className="commodore-stage-banner" role="status">
                  <span>{t("commodore.plugins.auth.banner", { n: activeAuth.pendingCount })}</span>
                </div>
              ) : null}
              {global.error ? (
                <p className="commodore-plugins-empty" role="alert">
                  {errorWord(t, global.error)}{" "}
                  <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button>
                </p>
              ) : null}
              {activeAuth.failure ? <p className="global-settings-error" role="alert">{activeAuth.failure}</p> : null}
              {!global.view ? (
                <p className="commodore-plugins-empty" role="status">{t("commodore.plugins.loading")}</p>
              ) : myPluginIds.length > 0 ? (
                <div className="commodore-stage-my-list">
                  {myPluginIds.map((pluginId) => renderMyRow(pluginId, "my"))}
                </div>
              ) : (
                <div className="commodore-stage-empty-card">
                  <p>{filtering ? t("commodore.plugins.stage.myPluginsEmptyFilter") : t("commodore.plugins.empty")}</p>
                  {filtering ? (
                    <button type="button" className="fc-btn fc-btn--secondary" onClick={resetFilters}>{t("commodore.plugins.palette.resetFilters")}</button>
                  ) : null}
                </div>
              )}
            </>
          ) : (
            <>
              <header className="commodore-stage-head">
                <div className="commodore-stage-head-main">
                  <h1 id={headingId} className="commodore-stage-title">{t("commodore.plugins.title")}</h1>
                  <p className="commodore-stage-lede">{lede}</p>
                </div>
                <div className="commodore-stage-head-actions">
                  <button type="button" className="fc-btn fc-btn--secondary" onClick={() => selectScope(MARKET_SCOPE)}>
                    {t("commodore.plugins.palette.manageMarketplaces")}
                  </button>
                </div>
              </header>
              {scopeBar}
              {toolbar}
              {activeAuth.pendingCount > 0 ? (
                <div className="commodore-stage-banner" role="status">
                  <span>{t("commodore.plugins.auth.banner", { n: activeAuth.pendingCount })}</span>
                  <button type="button" className="fc-btn fc-btn--secondary" onClick={openMyPlugins}>
                    {t("commodore.plugins.stage.checkInMy")}
                  </button>
                </div>
              ) : null}
              {global.error ? (
                <p className="commodore-plugins-empty" role="alert">
                  {errorWord(t, global.error)}{" "}
                  <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button>
                </p>
              ) : null}
              {activeAuth.failure ? <p className="global-settings-error" role="alert">{activeAuth.failure}</p> : null}

              {!filtering ? (
                <section className="commodore-stage-section" aria-label={t("commodore.plugins.stage.myPlugins")}>
                  <div className="commodore-stage-section-head">
                    <h2 className="commodore-stage-section-title">
                      <span>{t("commodore.plugins.stage.myPlugins")}</span>
                      <span className="commodore-stage-section-count">{effectiveForScope.length}</span>
                    </h2>
                    {effectiveForScope.length > 0 ? (
                      <button type="button" className="commodore-plugins-text" data-stage-open-my="1" onClick={openMyPlugins}>
                        {t("commodore.plugins.stage.viewAll")} →
                      </button>
                    ) : null}
                  </div>
                  {!global.view ? (
                    <p className="commodore-plugins-empty" role="status">{t("commodore.plugins.loading")}</p>
                  ) : myPluginIds.length > 0 ? (
                    <div className="commodore-stage-my-list">
                      {myPluginIds.slice(0, STAGE_MY_PREVIEW_LIMIT).map((pluginId) => renderMyRow(pluginId, "home"))}
                    </div>
                  ) : (
                    <div className="commodore-stage-empty-card">
                      <p>{t("commodore.plugins.empty")}</p>
                    </div>
                  )}
                </section>
              ) : null}

              <section className="commodore-stage-section" aria-label={t(filtering ? "commodore.plugins.stage.searchResults" : "commodore.plugins.stage.catalog")}>
                <div className="commodore-stage-section-head">
                  <h2 className="commodore-stage-section-title">
                    <span>{t(filtering ? "commodore.plugins.stage.searchResults" : "commodore.plugins.stage.catalog")}</span>
                    <span className="commodore-stage-section-count">{filtering ? pool.length : total}</span>
                  </h2>
                </div>
                {!view ? (
                  <p className="commodore-plugins-empty" role={error ? "alert" : "status"}>
                    {error ? errorWord(t, error) : t("commodore.plugins.loading")}
                  </p>
                ) : enabled.length === 0 ? (
                  <div className="commodore-stage-empty-card">
                    <p>{t("commodore.plugins.palette.none")}</p>
                    <button type="button" className="fc-btn fc-btn--secondary" onClick={() => selectScope(MARKET_SCOPE)}>
                      {t("commodore.plugins.palette.manageMarketplaces")}
                    </button>
                  </div>
                ) : groups.length === 0 ? (
                  <div className="commodore-stage-empty-card">
                    <p>{needle ? t("commodore.plugins.palette.empty", { query: query.trim() }) : t("commodore.plugins.stage.filterEmpty")}</p>
                    {filtering ? (
                      <button type="button" className="fc-btn fc-btn--secondary" onClick={resetFilters}>
                        {t("commodore.plugins.palette.resetFilters")}
                      </button>
                    ) : null}
                  </div>
                ) : groups.map(({ marketplace, items, totalMatched, remaining }) => (
                  <div key={marketplace.name} className="commodore-stage-market-group">
                    <div className="commodore-stage-section-head">
                      <h3 className="commodore-stage-section-title">
                        <span>{marketplace.name}</span>
                        <span className="commodore-stage-section-count">
                          {filtering ? t("commodore.plugins.palette.found", { n: totalMatched }) : t("commodore.marketplaces.count", { n: marketplace.pluginCount })}
                        </span>
                      </h3>
                      {remaining > 0 ? (
                        <button type="button" className="commodore-plugins-text" onClick={() => expandMarketplace(marketplace.name, totalMatched)}>
                          {t("commodore.plugins.palette.showAll", { n: totalMatched })}
                        </button>
                      ) : null}
                    </div>
                    <div className="commodore-stage-grid">
                      {items.map((entry) => (
                        <StageCatalogCard
                          key={entry.id}
                          t={t}
                          entry={entry}
                          installed={installedSet.has(entry.id)}
                          installedGlobally={!globalScope && globalInstalled.includes(entry.id)}
                          globalScope={globalScope}
                          disabled={!global.view || busy}
                          hint={globalScope && !installedSet.has(entry.id) && global.view?.installedBy[entry.id]?.length
                            ? t("commodore.plugins.global.alreadyOwn", { name: global.view.installedBy[entry.id]!.map((owner) => owner.alias || commodoreName(owner.commodoreId, t)).join(", ") })
                            : undefined}
                          row={row?.pluginId === entry.id && row.targetScope === (globalScope ? "global" : commodoreId) ? row : null}
                          showTrust={openedId === null}
                          onOpen={(triggerKey) => openDetail(entry.id, "home", triggerKey)}
                          onInstall={() => installInScope(globalScope ? "global" : commodoreId!, entry)}
                          onTrust={(fresh) => saveInScope(globalScope ? "global" : commodoreId!, entry.id, true, fresh)}
                          onCancel={cancelPendingRow}
                        />
                      ))}
                    </div>
                    {remaining > 0 ? (
                      <button type="button" className="commodore-palette-more" onClick={() => expandMarketplace(marketplace.name, totalMatched)}>
                        {t("commodore.plugins.palette.showMore", { marketplace: marketplace.name, n: remaining })}
                      </button>
                    ) : null}
                  </div>
                ))}
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
