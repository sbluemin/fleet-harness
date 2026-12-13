import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode, type Ref } from "react";
import { PlusGlyph } from "@fleet-console/ui/react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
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
import { marketplaceIconPath, pluginIconPath, splitPluginId, type CommodorePluginAuthView, type PluginServerAuthView, type MarketplaceErrorCode, type MarketplaceView, type PluginCatalogEntry, type PluginCatalogView, type PluginComponents, type PluginContents, type PluginDetail } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { postCommodorePlugins, useCommodoreEnabled } from "./commodore-state.js";
import { loadGlobalPlugins, setGlobalPlugin, setGlobalPluginReach, useGlobalPlugins } from "./global-plugins.js";
import { getT, type CommodoreMessageKey } from "./i18n/index.js";
import "./commodore-routines.css";
import "./global-plugins.css";
import "./commodore-plugins-stage.css";
import "../../settings/client/settings-modal.css";

type T = Translate<CommodoreMessageKey>;

/**
 * 전역 플러그인 — Console 이 소유하는 마켓플레이스 등록부·카탈로그와 전역 설치 목록을 다룬다.
 * 설치한 플러그인은 모든 사령관에 공통 적용되며, `지휘관·구성원`을 켠 항목은 목표의 지휘관·구성원 세션에도 함께 실린다.
 * 설치는 누르는 즉시(실행 명령이 있으면 신뢰 확인 후), 제거는 한 번 더 확인한 뒤에 저장하고, 적용은 다음 새 세션부터다.
 */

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
function loadPluginDetail(pluginId: string): Promise<PluginDetail> {
  const { bucket } = resolveCatalogBucket();
  const generation = bucket.detailGeneration;
  const cached = bucket.detailCache.get(pluginId);
  if (cached) return Promise.resolve(cached);
  const pending = bucket.detailInflight.get(pluginId);
  if (pending?.generation === generation) return pending.promise;
  const promise = postCommodorePlugins<{ readonly plugin: PluginDetail }>("/commodore/plugins/detail", { pluginId }).then(({ plugin }) => {
    if (!bucket.disposed && generation === bucket.detailGeneration) bucket.detailCache.set(pluginId, plugin);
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

function MarketplaceSettings({ onBrowseMarketplace, stage }: {
  readonly onBrowseMarketplace: (name: string) => void;
  readonly stage?: { readonly query: string; readonly adding: boolean; readonly onCancel: () => void };
}) {
  const t = getT(useConsoleLocale());
  const enabled = useCommodoreEnabled();
  const { view, loading, error } = useLiveCatalog(enabled);
  const { refreshing, refresh } = useMarketplaceRefresh();
  const [failure, setFailure] = useState<string | null>(null);
  const [mobileQuery, setQuery] = useState("");
  const query = stage?.query ?? mobileQuery;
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
    <div className="commodore-market-list">
      {items.map((marketplace) => <MarketplaceRow key={marketplace.name} t={t} marketplace={marketplace} act={act} refreshing={refreshing} onRefresh={refresh} onBrowse={onBrowseMarketplace} />)}
    </div>
  );
  return (
    <div className="commodore-marketplaces">
      {stage ? (stage.adding ? <MarketplaceAdd t={t} onCancel={stage.onCancel} /> : null) : (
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
      )}
      {failure ? <p className="global-settings-error" role="alert">{failure}</p> : null}
      {needle && presets.length === 0 && customs.length === 0 ? (
        <p className="commodore-plugins-empty">{t("commodore.marketplaces.searchEmpty", { query: query.trim() })}</p>
      ) : null}
      {presets.length > 0 || !needle ? (
        <section className="commodore-stage-section" aria-label={t("commodore.marketplaces.presets")}>
          <h2 className="commodore-stage-section-title">{t("commodore.marketplaces.presets")} <span className="commodore-stage-section-count">{enabledPresetsCount}/{allPresetsCount}</span></h2>
          {list(presets)}
        </section>
      ) : null}
      {customs.length || !needle ? (
        <section className="commodore-stage-section" aria-label={t("commodore.marketplaces.custom")}>
          <h2 className="commodore-stage-section-title">{t("commodore.marketplaces.custom")} <span className="commodore-stage-section-count">{customs.length}</span></h2>
          {customs.length ? list(customs) : <p className="global-settings-help">{t("commodore.marketplaces.customEmpty")}</p>}
        </section>
      ) : null}
      {!stage ? <MarketplaceAdd t={t} /> : null}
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

function useMarketplaceControls(t: T, marketplace: MarketplaceView, act: Act, refreshing: readonly string[], onRefresh: (name?: string) => Promise<void>, onBrowse?: (name: string) => void) {
  const [confirming, setConfirming] = useState(false);
  const syncing = marketplace.status === "syncing" || refreshing.includes(marketplace.name);
  const failed = marketplace.status === "failed";
  const failure = failed && !syncing ? <p className="commodore-market-failure commodore-plugins-state is-failed">{t("commodore.marketplaces.failed", { reason: errorWord(t, marketplace.error ?? "fetch_failed") })}</p> : null;
  const summary = syncing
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
      <button type="button" className="commodore-plugins-text" disabled={syncing} aria-label={t("commodore.marketplaces.updateAria", { name: marketplace.name })} onClick={() => act(() => onRefresh(marketplace.name))}>{t(failed && !syncing ? "commodore.plugins.detail.retry" : "commodore.marketplaces.update")}</button>
      {marketplace.preset ? null : <button type="button" className="commodore-plugins-text is-danger" aria-label={t("commodore.marketplaces.removeAria", { name: marketplace.name })} onClick={() => setConfirming(true)}>{t("commodore.marketplaces.remove")}</button>}
    </span>
  );
  const locator = <span className="commodore-plugins-locator" title={marketplace.locator}>{marketplace.locator}{marketplace.ref ? ` @${marketplace.ref}` : ""}</span>;
  return { summary, failure, confirm, actions, locator };
}

function MarketplaceRow({ t, marketplace, act, refreshing, onRefresh, onBrowse }: { readonly t: T; readonly marketplace: MarketplaceView; readonly act: Act; readonly refreshing: readonly string[]; readonly onRefresh: (name?: string) => Promise<void>; readonly onBrowse?: (name: string) => void }) {
  const { summary, failure, confirm, actions, locator } = useMarketplaceControls(t, marketplace, act, refreshing, onRefresh, onBrowse);
  return (
    <article className={`commodore-market-row${marketplace.enabled ? "" : " is-off"}`} aria-label={marketplace.name}>
      <MarketplaceTile marketplace={marketplace} size="market" />
      <div className="commodore-market-copy">
        <div><strong>{marketplace.name}</strong> {marketplace.owner ?? (marketplace.preset ? t("commodore.marketplaces.by") : null)}</div>
        {locator}
        {marketplace.description ? <span className="commodore-stage-item-desc" title={marketplace.description}>{marketplace.description}</span> : null}
        {summary}
        {failure}
        {confirm}
      </div>
      <div className="commodore-stage-row-actions">
        {actions}
        <SettingsToggle checked={marketplace.enabled} ariaLabel={t("commodore.marketplaces.enableAria", { name: marketplace.name })} onChange={enableMarketplace(marketplace, act)} />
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

function MarketplaceAdd({ t, onCancel }: { readonly t: T; readonly onCancel?: () => void }) {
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
          autoFocus={Boolean(onCancel)}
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
        {onCancel ? <button type="button" className="commodore-plugins-text" onClick={onCancel} disabled={adding}>{t("commodore.marketplaces.removeCancel")}</button> : null}
      </div>
      {line ? <p id={hintId} className="commodore-marketplaces-add-hint">{line}</p> : null}
    </form>
  );
}

/* ── 전역 MCP 인증·키 제어 ────────────────────────────────────────────── */

const AUTH_POLL_MS = 2_000;
type ServerAuth = PluginServerAuthView;
type AuthInlineForm =
  | { readonly pluginId: string; readonly kind: "key"; readonly names: readonly string[] }
  | { readonly pluginId: string; readonly kind: "callback"; readonly server: string };

/**
 * 전역 설치 플러그인의 MCP 인증·키 상태.
 * 브라우저에서 진행 중인 서버가 있는 동안 몇 초마다 다시 읽고, 늦게 도착한 옛 응답은 순서 번호로 버린다.
 */
function usePluginAuth(installedKey: string) {
  const [view, setView] = useState<CommodorePluginAuthView | null>(null);
  const [round, setRound] = useState(0);
  const sent = useRef(0);
  const applied = useRef(0);
  const track = () => {
    const seq = ++sent.current;
    return (next: CommodorePluginAuthView) => { if (seq < applied.current) return; applied.current = seq; setView(next); };
  };
  useEffect(() => {
    if (!installedKey) { setView(null); return; }
    let live = true;
    const apply = track();
    void postCommodorePlugins<CommodorePluginAuthView>("/commodore/plugins/auth/status", {})
      .then((next) => { if (live) apply(next); }, () => undefined);
    return () => { live = false; };
  }, [installedKey, round]);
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

/** 전역 목록·상세가 함께 쓰는 인라인 MCP OAuth·API 키 제어기. */
function usePluginAuthController(t: T, installedKey: string) {
  const auth = usePluginAuth(installedKey);
  const [busyPlugin, setBusyPlugin] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [form, setForm] = useState<AuthInlineForm | null>(null);
  const [ready, setReady] = useState<{ readonly pluginId: string; readonly server: string; readonly url: string } | null>(null);
  const authOf = useMemo(() => new Map(auth.view?.plugins.map((plugin) => [plugin.pluginId, plugin.servers]) ?? []), [auth.view]);
  const pendingCount = useMemo(
    () => (auth.view?.plugins ?? []).filter((plugin) => plugin.servers.some(serverNeedsAttention)).length,
    [auth.view],
  );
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
    void postCommodorePlugins<{ readonly authUrl?: string; readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/action", { pluginId, server, action: "start" })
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
    const { view: next } = await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/action", { pluginId, server, action });
    apply(next);
  });
  const setKeys = (pluginId: string, values: readonly (readonly [string, string | null])[]) => run(pluginId, async () => {
    for (const [name, value] of values) {
      const apply = auth.track();
      apply((await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/key", { pluginId, name, value })).view);
    }
    setForm(null);
  });
  const submitCallback = (pluginId: string, server: string, callbackUrl: string) => run(pluginId, async () => {
    const apply = auth.track();
    const { view: next } = await postCommodorePlugins<{ readonly view: CommodorePluginAuthView }>("/commodore/plugins/auth/callback", { pluginId, server, callbackUrl });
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

/* ── 상단 2-탭 바 (플러그인 · 마켓플레이스) ──────────────────────────── */

type PluginsTopTab = "plugins" | "marketplaces";

function PluginsTabs({
  t,
  tab,
  onTab,
  idBase,
  enabledMarketplaces,
  totalMarketplaces,
  pendingAuthCount,
  phone = false,
}: {
  readonly t: T;
  readonly tab: PluginsTopTab;
  readonly onTab: (next: PluginsTopTab) => void;
  readonly idBase: string;
  readonly enabledMarketplaces: number;
  readonly totalMarketplaces: number;
  readonly pendingAuthCount: number;
  readonly phone?: boolean;
}) {
  const tabs: readonly { readonly id: PluginsTopTab; readonly label: string; readonly count?: string; readonly attn?: boolean }[] = [
    { id: "plugins", label: t("commodore.plugins.title"), attn: pendingAuthCount > 0 },
    { id: "marketplaces", label: t("commodore.marketplaces.title"), count: `${enabledMarketplaces}/${totalMarketplaces}` },
  ];
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  return (
    <div className={`commodore-plugins-tabs${phone ? " is-phone" : ""}`} role="tablist" aria-label={t("commodore.plugins.tabsAria")}>
      {tabs.map((item, index) => (
        <button
          key={item.id}
          ref={(node) => { refs.current[item.id] = node; }}
          type="button"
          role="tab"
          id={`${idBase}-tab-${item.id}`}
          aria-controls={`${idBase}-panel-${item.id}`}
          aria-selected={tab === item.id}
          tabIndex={tab === item.id ? 0 : -1}
          className="commodore-plugins-tab"
          onClick={() => onTab(item.id)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
            onTab(next.id);
            refs.current[next.id]?.focus();
          }}
        >
          <span>{item.label}</span>
          {item.attn ? (
            <span
              className="commodore-scope-attn"
              title={t("commodore.plugins.auth.badgeAria", { n: pendingAuthCount })}
              aria-label={t("commodore.plugins.auth.badgeAria", { n: pendingAuthCount })}
            />
          ) : null}
          {item.count ? <span className="commodore-plugins-tab-count">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ── 추가 팔레트 (모바일 전역 플러그인 · 마켓플레이스) ──────────────────── */

interface RowState {
  readonly pluginId: string;
  readonly phase: "checking" | "trust" | "saving" | "failed";
  readonly entry?: PluginCatalogEntry;
  readonly code?: string;
}

type PaletteViewTab = "all" | "installed" | "catalog";

/**
 * 전역 플러그인 관리 팔레트 — 상단 2-탭(플러그인 · 마켓플레이스)으로 전환하고,
 * 인라인 MCP OAuth·API 키 인증, 지휘관·구성원 적용 토글, 상세 보기, 마켓별 점진 확장을 제공한다.
 */
function PluginPalette({ t, phone = false, onClose }: { readonly t: T; readonly phone?: boolean; readonly onClose: () => void }) {
  const { view, error } = usePluginCatalog();
  const global = useGlobalPlugins();
  const [tab, setTab] = useState<PluginsTopTab>("plugins");
  const [viewTab, setViewTab] = useState<PaletteViewTab>("all");
  const marketTab = tab === "marketplaces";
  const installed = global.view?.plugins ?? [];
  const globalExcluded = global.view?.objectiveExcluded ?? [];
  const [armed, setArmed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string | null>(null);
  const [expandedCounts, setExpandedCounts] = useState<Readonly<Record<string, number>>>({});
  const [row, setRow] = useState<RowState | null>(null);
  const pluginUpdates = usePluginUpdates();
  const detailEpoch = useDetailGeneration();
  const authKey = installed.length ? `${installed.join("\n")}\n${detailEpoch}` : "";
  const auth = usePluginAuthController(t, authKey);
  const busy = pluginUpdates.busy || auth.busy || row?.phase === "checking" || row?.phase === "saving";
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
  const idBase = useId();
  const titleId = `${idBase}-title`;
  const detailTitleId = `${idBase}-detail-title`;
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
    const allForMarket = pool.filter((entry) => entry.marketplace === marketplace.name && (!hideInstalledInPreview || !installedSet.has(entry.id)));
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
    void setGlobalPlugin(pluginId, true, trusted).then(() => setRow(null), (reason) => {
      const code = codeOf(reason);
      // 서버가 신뢰 확인을 요구하면(받은 뒤 실행 명령이 생겼다) 원문을 다시 받아 확인 칸을 세운다.
      if (code === "trust_required") { void inspectPlugin(pluginId).then((fresh) => setRow({ pluginId, phase: "trust", entry: fresh }), (again) => setRow({ pluginId, phase: "failed", code: codeOf(again) })); return; }
      setRow({ pluginId, phase: "failed", code, ...(entry ? { entry } : {}) });
    });
  };
  const install = (entry: PluginCatalogEntry) => {
    if (!global.view || busy) return;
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
    void setGlobalPlugin(pluginId, false).then(() => { setArmed(null); setRow(null); }, (reason) => setRow({ pluginId, phase: "failed", code: codeOf(reason) }));
  };
  const toggleReach = (pluginId: string, nextOn: boolean) => {
    void setGlobalPluginReach(pluginId, nextOn).catch((reason) => setRow({ pluginId, phase: "failed", code: codeOf(reason) }));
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
        if (auth.form) { auth.setForm(null); return; }
        if (pluginUpdates.trust) { pluginUpdates.setTrust(null); return; }
        if (row?.phase === "trust") { setRow(null); return; }
        if (openedId) { backToList(); return; }
        if (marketTab) {
          const activeEl = getOwnerDocument(dialogRef.current)?.activeElement ?? document.activeElement;
          if (!(activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement)) {
            setTab("plugins");
            return;
          }
        }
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
  const opened = openedId ? view?.plugins.find((entry) => entry.id === openedId) ?? (installedSet.has(openedId) ? { id: openedId, name: splitPluginId(openedId).plugin, marketplace: splitPluginId(openedId).marketplace } : null) : null;
  const openedDetail = openedId ? readCachedPluginDetail(openedId) : undefined;
  const renderUpdate = (entry: PluginCatalogEntry, visible: boolean): ReactNode => {
    if (!installedSet.has(entry.id)) return null;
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
                disabled={!global.view || busy}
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

  const selectTab = (next: PluginsTopTab) => { setTab(next); setArmed(null); };
  const browseFromMarketplace = (marketplaceName: string) => {
    setTab("plugins");
    setViewTab("catalog");
    setFilter(marketplaceName);
    setQuery("");
  };
  const marketCount = view?.marketplaces.length ?? 0;
  const lede = marketTab ? t("commodore.marketplaces.lede") : t("commodore.plugins.global.lede");
  const topTabs = (
    <PluginsTabs
      t={t}
      tab={tab}
      onTab={selectTab}
      idBase={idBase}
      enabledMarketplaces={enabled.length}
      totalMarketplaces={marketCount}
      pendingAuthCount={auth.pendingCount}
      phone={phone}
    />
  );
  const subtabs = !marketTab ? (
    <div className={`commodore-palette-subtabs${phone ? " is-phone" : ""}`} role="tablist" aria-label={t("commodore.plugins.title")}>
      <button type="button" role="tab" aria-selected={viewTab === "all"} onClick={() => setViewTab("all")}>{t("commodore.plugins.palette.viewAll")}</button>
      <button type="button" role="tab" aria-selected={viewTab === "installed"} onClick={() => setViewTab("installed")}>{t("commodore.plugins.palette.viewInstalled", { n: installed.length })}</button>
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
        {opened ? (
          <PluginDetailView
            t={t}
            titleId={detailTitleId}
            entry={opened}
            detail={openedDetail}
            loading={detailLoading && !openedDetail}
            error={detailError}
            installed={installedSet.has(opened.id)}
            reachOn={pluginReachOn(globalExcluded, opened.id)}
            disabled={!global.view || busy}
            row={row?.pluginId === opened.id ? row : null}
            update={renderUpdate(opened, true)}
            authServers={auth.authOf.get(opened.id)}
            authControls={auth.renderControls(opened.id, false)}
            authInlineForm={auth.renderInlineForm(opened.id, titleOf(openedDetail ?? opened, opened.name), phone)}
            authFailure={auth.failure}
            dismissConfirm={dismissConfirm}
            onFocusFallback={holdFocus}
            onBack={backToList}
            onClose={onClose}
            onInstall={() => install(opened)}
            onRemove={() => removeInstalled(opened.id)}
            onToggleReach={(nextOn) => toggleReach(opened.id, nextOn)}
            onRetry={() => setDetailRetry((n) => n + 1)}
            onTrust={(fresh) => save(opened.id, true, fresh)}
            onCancel={() => setRow(null)}
          />
        ) : (
          <>
            {phone ? (
              <header className="commodore-palette-phone-bar">
                <h2 id={titleId} className="commodore-palette-phone-title">{t("commodore.plugins.title")}</h2>
                <div className="commodore-palette-tools is-phone"><button type="button" className="commodore-palette-icon" aria-label={t("commodore.plugins.palette.close")} title={t("commodore.plugins.palette.close")} onClick={onClose}><CloseGlyph /></button></div>
              </header>
            ) : null}
            <section className={phone ? "commodore-palette-main" : "settings-modal-main"}>
              {phone ? null : <div className="commodore-palette-tools"><button type="button" className="settings-modal-close" aria-label={t("commodore.plugins.palette.close")} title={t("commodore.plugins.palette.close")} onClick={onClose}><CloseGlyph /></button></div>}
              <div className={phone ? "commodore-palette-main" : "settings-modal-scroll"}>
                {!phone ? (
                  <header className="settings-modal-head">
                    <div className="commodore-palette-head-row">
                      <h2 id={titleId} className="settings-modal-title">{t("commodore.plugins.title")}</h2>
                      {subtabs}
                    </div>
                    <p className="commodore-global-lede">{lede}</p>
                    {topTabs}
                  </header>
                ) : (
                  <>
                    <div className="commodore-palette-tabs-wrap">{topTabs}</div>
                    <p className="commodore-global-lede">{lede}</p>
                    {subtabs}
                  </>
                )}
                <div
                  role="tabpanel"
                  id={`${idBase}-panel-${tab}`}
                  aria-labelledby={`${idBase}-tab-${tab}`}
                  className={phone ? "commodore-palette-list" : "settings-pane settings-modal-sections"}
                  ref={listRef}
                >
                  {!marketTab && auth.pendingCount > 0 ? (
                    <div className="commodore-auth-banner" role="status">{t("commodore.plugins.auth.banner", { n: auth.pendingCount })}</div>
                  ) : null}
                  {marketTab ? <MarketplaceSettings onBrowseMarketplace={browseFromMarketplace} /> : null}
                  {!marketTab && global.error ? <p className="commodore-plugins-empty" role="alert">{errorWord(t, global.error)} <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button></p> : null}
                  {!marketTab && auth.failure ? <p className="global-settings-error" role="alert">{auth.failure}</p> : null}
                  {!marketTab && viewTab !== "catalog" ? (
                    <SettingsGroup
                      ariaLabel={t("commodore.plugins.palette.installedCount", { n: installed.length })}
                      title={<span className="commodore-marketplaces-head"><span>{t("commodore.plugins.palette.installedCount", { n: installed.length })}</span>{installed.length > 0 ? <span className="commodore-palette-group-hint">{t("commodore.plugins.palette.installedHint")}</span> : null}</span>}
                    >
                      {global.view ? installed.length ? installed.map((pluginId) => {
                        const parts = splitPluginId(pluginId);
                        const entry = view?.plugins.find((plugin) => plugin.id === pluginId) ?? { id: pluginId, name: parts.plugin, marketplace: parts.marketplace };
                        const title = titleOf(entry, parts.plugin);
                        const on = pluginReachOn(globalExcluded, pluginId);
                        const label = t(on ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off");
                        const reach = (
                          <ObjectiveReachButton t={t} on={on} locked={busy} label={label} onToggle={() => toggleReach(pluginId, !on)} />
                        );
                        return (
                          <PaletteRow
                            key={pluginId}
                            card={!phone}
                            t={t}
                            entry={entry}
                            installed
                            showMarketplace
                            disabled={busy}
                            authControls={auth.renderControls(pluginId, false)}
                            inlineForm={auth.renderInlineForm(pluginId, title, phone)}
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
                  ) : null}
                  {!marketTab && viewTab !== "installed" ? (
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
function PaletteRow({ t, entry, installed, disabled = false, showMarketplace = false, card = false, onRemove, removeArmed = false, authControls, inlineForm, update, reach, row, showTrust, onOpen, onInstall, onTrust, onCancel }: {
  readonly t: T;
  readonly entry: PluginCatalogEntry;
  readonly installed: boolean;
  readonly disabled?: boolean;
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
        </span>
      </button>
      <span className="commodore-palette-action">
        {authControls}
        {reach}
        {installed ? onRemove ? <button type="button" className={`fc-btn fc-btn--secondary commodore-palette-install${removeArmed ? " is-danger" : ""}`} disabled={working || disabled} onClick={onRemove}>{t(removeArmed ? "commodore.plugins.removeArmed" : "commodore.plugins.remove")}</button> : <span className="commodore-plugins-state is-done">{t("commodore.plugins.palette.installed")}</span>
          : row?.phase === "trust" ? null
            : <button type="button" className="fc-btn fc-btn--secondary commodore-palette-install" disabled={working || disabled} aria-label={t("commodore.plugins.palette.installAria", { plugin: title })} onClick={onInstall}>{working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}</button>}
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
function PaletteBar({ t, title, titleId, pinned, backRef, onBack, onClose }: {
  readonly t: T;
  readonly title: string;
  readonly titleId?: string;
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
      {titleId ? <h2 id={titleId} className="commodore-palette-title">{title}</h2> : <p className="commodore-palette-title" aria-hidden="true">{title}</p>}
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
function PluginDetailView({ t, titleId, entry, detail, loading, error, installed, reachOn, disabled = false, update, authServers, authControls, authInlineForm, authFailure, row, dismissConfirm, onFocusFallback, onBack, onClose, onInstall, onRemove, onToggleReach, onRetry, onTrust, onCancel }: {
  readonly t: T;
  readonly titleId: string;
  readonly entry: PluginCatalogEntry;
  readonly detail: PluginDetail | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly installed: boolean;
  readonly reachOn: boolean;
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
  readonly onToggleReach: (on: boolean) => void;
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
            {trusting ? null : installed ? (
              <>
                <ObjectiveReachButton
                  t={t}
                  on={reachOn}
                  locked={working || disabled}
                  label={t(reachOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off")}
                  onToggle={() => onToggleReach(!reachOn)}
                />
                <button ref={removeRef} type="button" className="fc-btn fc-btn--secondary" disabled={confirmRemove || working || disabled} onClick={() => setConfirmRemove(true)}>{t("commodore.plugins.detail.remove")}</button>
              </>
            ) : (
              <button type="button" className="fc-btn fc-btn--primary" disabled={working || disabled} aria-label={t("commodore.plugins.palette.installAria", { plugin: title })} onClick={onInstall}>{working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}</button>
            )}
          </span>
        </header>
        {shown.description ? <p className="commodore-plugin-detail-desc">{shown.description}</p> : null}
        {installed && authServers?.length ? (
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
            <p>{t("commodore.plugins.removeConfirm", { plugin: title })}</p>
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

/* ── 우측 본문 통합 스테이지 (전역 플러그인 · 마켓플레이스 2-탭) ───────── */

const STAGE_MY_PREVIEW_LIMIT = 3;

type StageComponentFilter = "all" | "mcp" | "skills" | "hooks";
type StageSubview = "home" | "my";

interface StageRowState extends RowState {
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

function StagePopup({ label, icon, triggerKey, children }: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly triggerKey: string;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const layerId = usePopupLayerId();
  const anchor = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const anchorRefs = useMemo(() => [anchor], []);
  const close = () => setOpen(false);
  usePopupDismiss({
    open, layerId, surfaceRef, anchorRefs, outsidePolicy: "topmost",
    dismissOnResize: true, dismissOnBlur: true,
    dismissOnScroll: (event) => event.target === anchor.current?.closest(".commodore-plugins-stage-scroll"),
    onDismiss: close,
  });
  useLayoutEffect(() => {
    const menu = surfaceRef.current;
    if (!open || !menu || !anchor.current) return;
    const area = getConsoleAreaRect(getOwnerWindow(menu));
    const origin = getFixedOrigin(menu);
    const rect = anchor.current.getBoundingClientRect();
    const right = rect.right - origin.x;
    const bottom = rect.bottom - origin.y + 6;
    const above = rect.top - origin.y - 6;
    menu.style.maxWidth = `${area.width - 16}px`;
    menu.style.left = `${Math.max(8, Math.min(right, area.width - 8) - menu.offsetWidth)}px`;
    const flip = bottom + menu.offsetHeight > area.height - 8 && above > area.height - bottom;
    menu.style.maxHeight = `${(flip ? above : area.height - bottom) - 8}px`;
    menu.style.top = `${flip ? above - menu.offsetHeight : bottom}px`;
  }, [open]);
  usePopupFocus({ open, layerId, containerRef: surfaceRef, autoFocus: true, trapTab: true, returnFocusRef: anchor });
  return <>
    <button type="button" ref={anchor} className="commodore-stage-icon" data-trigger-key={triggerKey} aria-label={label} title={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>{icon}</button>
    <PopupPortal open={open} layerId={layerId} mode="modal">
      {open ? <div ref={surfaceRef} role="dialog" aria-label={label} className="commodore-stage-popup">{children(close)}</div> : null}
    </PopupPortal>
  </>;
}

function RemovePluginAction({ t, disabled, onRemove }: { readonly t: T; readonly disabled: boolean; readonly onRemove: () => void }) {
  const [armed, setArmed] = useState(false);
  return <button type="button" className="is-danger" disabled={disabled} onClick={() => armed ? onRemove() : setArmed(true)}>
    {t(armed ? "commodore.plugins.removeArmed" : "commodore.plugins.remove")}
  </button>;
}

function StageCatalogCard({
  t,
  entry,
  actions,
  disabled,
  row,
  showTrust,
  onOpen,
  onInstall,
  onTrust,
  onCancel,
}: {
  readonly t: T;
  readonly entry: PluginCatalogEntry;
  readonly actions: ReactNode;
  readonly disabled: boolean;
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
          </span>
          {sub ? <span className="commodore-stage-item-desc">{sub}</span> : null}
        </span>
      </button>
      {actions ?? (row?.phase === "trust" ? null : (
        <button type="button" className="commodore-stage-icon" disabled={working || disabled}
          aria-label={t("commodore.plugins.palette.installAria", { plugin: title })} onClick={onInstall}>
          {working ? "…" : <PlusGlyph />}
        </button>
      ))}
      {row?.phase === "failed" && showTrust ? <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</span> : null}
      {trusting ? <TrustPanel t={t} entry={shown} onTrust={onTrust} onCancel={onCancel} trustRef={trustRef} /> : null}
    </article>
  );
}

function StageDetailView({
  t,
  titleId,
  backLabel,
  entry,
  detail,
  loading,
  error,
  installed,
  reachOn,
  disabled,
  row,
  updateAction,
  update,
  authServers,
  authControls,
  authInlineForm,
  authFailure,
  dismissConfirm,
  onBack,
  onInstall,
  onRemove,
  onToggleReach,
  onRetry,
  onTrust,
  onCancelTrust,
}: {
  readonly t: T;
  readonly titleId: string;
  readonly backLabel: string;
  readonly entry: PluginCatalogEntry;
  readonly detail: PluginDetail | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly installed: boolean;
  readonly reachOn: boolean;
  readonly disabled: boolean;
  readonly row: StageRowState | null;
  readonly updateAction?: ReactNode;
  readonly update?: ReactNode;
  readonly authServers?: readonly ServerAuth[] | undefined;
  readonly authControls?: ReactNode;
  readonly authInlineForm?: ReactNode;
  readonly authFailure?: string | null;
  readonly dismissConfirm: { current: () => boolean };
  readonly onBack: () => void;
  readonly onInstall: () => void;
  readonly onRemove: () => void;
  readonly onToggleReach: (on: boolean) => void;
  readonly onRetry: () => void;
  readonly onTrust: (fresh: PluginCatalogEntry) => void;
  readonly onCancelTrust: () => void;
}) {
  const backRef = useRef<HTMLButtonElement | null>(null);
  const trustRef = useRef<HTMLButtonElement | null>(null);
  const cancelRemoveRef = useRef<HTMLButtonElement | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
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

  useEffect(() => { backRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (trusting) trustRef.current?.focus({ preventScroll: false }); }, [trusting]);
  useEffect(() => {
    dismissConfirm.current = () => {
      if (!confirmRemove) return false;
      setConfirmRemove(false);
      return true;
    };
    return () => { dismissConfirm.current = () => false; };
  }, [confirmRemove, dismissConfirm]);
  useEffect(() => {
    if (confirmRemove) cancelRemoveRef.current?.focus({ preventScroll: false });
  }, [confirmRemove]);

  return (
    <div className="commodore-stage-detail">
      <div className="commodore-stage-back-bar">
        <button ref={backRef} type="button" className="commodore-stage-back-btn" onClick={onBack}>
          <BackArrowGlyph />
          <span>{backLabel}</span>
        </button>
        <span aria-hidden="true">›</span> <span>{title}</span>
      </div>

      <header className="commodore-stage-detail-hero">
        <div className="commodore-stage-detail-id">
          <PluginTile name={title} iconId={shown.icon ? entry.id : undefined} size="detail" />
          <div className="commodore-stage-detail-heading">
            <h2 id={titleId} className="commodore-stage-detail-name">{title}</h2>
            <p className="commodore-stage-detail-meta">
              {installed ? `${shown.marketplace} · ${t("commodore.plugins.palette.installed")}` : shown.marketplace}
            </p>
          </div>
        </div>
        <div className="commodore-stage-detail-action">
          <div className="commodore-stage-row-actions">
            {trusting ? null : installed ? (
              <>
                <ObjectiveReachButton
                  t={t}
                  on={reachOn}
                  locked={working || disabled}
                  label={t(reachOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off")}
                  onToggle={() => onToggleReach(!reachOn)}
                />
                {!confirmRemove ? updateAction : null}
                <button
                  type="button"
                  className="fc-btn fc-btn--secondary"
                  disabled={confirmRemove || working || disabled}
                  onClick={() => setConfirmRemove(true)}
                >
                  {t("commodore.plugins.detail.remove")}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="fc-btn fc-btn--primary"
                disabled={working || disabled}
                aria-label={t("commodore.plugins.palette.installAria", { plugin: title })}
                onClick={onInstall}
              >
                {working ? t("commodore.plugins.palette.checking") : t("commodore.plugins.palette.install")}
              </button>
            )}
          </div>
          <p className="commodore-stage-session-note">{t("commodore.plugins.stage.appliesNextSession")}</p>
        </div>
      </header>

      {shown.description ? <p className="commodore-plugin-detail-desc">{shown.description}</p> : null}

      {confirmRemove ? (
        <div className="commodore-plugin-detail-notice" role="alert">
          <p>{t("commodore.plugins.removeConfirm", { plugin: title })}</p>
          <div className="commodore-plugin-detail-notice-actions">
            <button ref={cancelRemoveRef} type="button" className="fc-btn fc-btn--secondary" onClick={() => setConfirmRemove(false)}>
              {t("commodore.plugins.removeCancel")}
            </button>
            <button
              type="button"
              className="fc-btn fc-btn--secondary is-danger"
              disabled={working}
              onClick={() => {
                setConfirmRemove(false);
                onRemove();
              }}
            >
              {t("commodore.plugins.removeArmed")}
            </button>
          </div>
        </div>
      ) : null}

      {confirmRemove ? null : update}
      {trusting && row ? (
        <TrustPanel
          t={t}
          entry={trustEntry}
          onTrust={onTrust}
          onCancel={onCancelTrust}
          trustRef={trustRef}
        />
      ) : null}

      {row?.phase === "failed" ? (
        <p className="commodore-plugin-detail-status is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</p>
      ) : null}

      {installed && authServers?.length ? (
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

      {sections.length ? <section className="commodore-stage-components">
        <h3 className="commodore-plugin-detail-head">{t("commodore.plugins.stage.components")}</h3>
        {sections.map(([key, label, rows]) => <DetailSection key={key} t={t} partKey={key} label={label} rows={rows} />)}
      </section> : null}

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
 * 우측 본문 통합 플러그인 스테이지 — 상단 2-탭(플러그인 · 마켓플레이스)으로 전환하고,
 * 내 플러그인·2열 디렉터리·상세 드릴다운과 검색(IME)·필터·스크롤·초점 복원을 제공한다.
 */
export function GlobalPluginsStage(): ReactNode {
  const t = getT(useConsoleLocale());
  const activeServerId = useOptionalActiveServerStore()?.id ?? null;
  const { view, error } = useLiveCatalog(true);
  const global = useGlobalPlugins();
  const [tab, setTab] = useState<PluginsTopTab>("plugins");
  const [subview, setSubview] = useState<StageSubview>("home");
  const [detailOrigin, setDetailOrigin] = useState<StageSubview>("home");
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<StageComponentFilter>("all");
  const [marketFilter, setMarketFilter] = useState<string | null>(null);
  const [expandedCounts, setExpandedCounts] = useState<Readonly<Record<string, number>>>({});
  const [adding, setAdding] = useState(false);
  const { refreshing, refresh } = useMarketplaceRefresh();
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [row, setRow] = useState<StageRowState | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetry, setDetailRetry] = useState(0);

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
    setTab("plugins");
    setSubview("home");
    setOpenedId(null);
    setSearchDraft("");
    setQuery("");
    setTypeFilter("all");
    setMarketFilter(null);
    setExpandedCounts({});
    setAdding(false);
    setRefreshError(null);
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
  const idBase = useId();
  const headingId = `${idBase}-title`;
  const detailTitleId = `${idBase}-detail-title`;

  const marketTab = tab === "marketplaces";
  const installed = global.view?.plugins ?? [];
  const globalExcluded = global.view?.objectiveExcluded ?? [];

  const pluginUpdates = usePluginUpdates();
  const detailEpoch = useDetailGeneration();
  const authKey = installed.length ? `${activeServerId ?? ""}\n${installed.join("\n")}\n${detailEpoch}` : "";
  const auth = usePluginAuthController(t, authKey);
  const busy = pluginUpdates.busy || auth.busy || row?.phase === "checking" || row?.phase === "saving";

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
    if (openedId !== null || marketTab) return;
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
  }, [subview, openedId, marketTab]);

  const enabled = useMemo(() => view?.marketplaces.filter((marketplace) => marketplace.enabled) ?? [], [view]);
  useEffect(() => {
    if (marketFilter && !enabled.some((marketplace) => marketplace.name === marketFilter)) setMarketFilter(null);
  }, [enabled, marketFilter]);

  const total = enabled.reduce((sum, marketplace) => sum + marketplace.pluginCount, 0);
  const installedSet = useMemo(() => new Set(installed), [installed]);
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
      ...COMPONENT_KEYS.flatMap(([key, label]) => entry.components?.[key] ? [key, t(label, { n: entry.components[key] })] : []),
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
    pluginUpdates.setTrust(null);
    auth.setForm(null);
    setRow(null);
  }, [invalidateStageOps, pluginUpdates, auth]);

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

  const selectTab = useCallback((next: PluginsTopTab) => {
    invalidateStageOps();
    if (next !== tab) {
      isComposingRef.current = false;
      setSearchDraft("");
      setQuery("");
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    }
    setRefreshError(null);
    setTab(next);
    setSubview("home");
    setOpenedId(null);
    setAdding(false);
    setRow(null);
    pluginUpdates.setTrust(null);
  }, [invalidateStageOps, pluginUpdates, tab]);

  const browseFromMarketplace = (marketplaceName: string) => {
    selectTab("plugins");
    setMarketFilter(marketplaceName);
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

  const savePlugin = (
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
    setRow({ pluginId, server: originServer, phase: "saving", ...(entry ? { entry } : {}) });
    void setGlobalPlugin(pluginId, true, trusted).then(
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
              setRow({ pluginId, server: originServer, phase: "trust", entry: fresh });
            },
            (again) => {
              if (!isCurrentOp(opGen, originServer)) return;
              setRow({ pluginId, server: originServer, phase: "failed", code: codeOf(again) });
            },
          );
          return;
        }
        setRow({ pluginId, server: originServer, phase: "failed", code, ...(entry ? { entry } : {}) });
      },
    );
  };

  const installPlugin = (entry: PluginCatalogEntry) => {
    if (!global.view || busy) return;
    const originServer = getActiveServer();
    const opGen = ++opGenRef.current;
    setRow({ pluginId: entry.id, server: originServer, phase: "checking" });
    void inspectPlugin(entry.id).then(
      (fresh) => {
        if (!isCurrentOp(opGen, originServer)) return;
        if (fresh.runs?.length) setRow({ pluginId: entry.id, server: originServer, phase: "trust", entry: fresh });
        else savePlugin(entry.id, false, fresh, { opGen, originServer });
      },
      (reason) => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow({ pluginId: entry.id, server: originServer, phase: "failed", code: codeOf(reason) });
      },
    );
  };

  const removePlugin = (pluginId: string) => {
    if (busy) return;
    const originServer = getActiveServer();
    const opGen = ++opGenRef.current;
    pluginUpdates.setTrust(null);
    setRow({ pluginId, server: originServer, phase: "saving" });
    void setGlobalPlugin(pluginId, false).then(
      () => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow(null);
      },
      (reason) => {
        if (!isCurrentOp(opGen, originServer)) return;
        setRow({ pluginId, server: originServer, phase: "failed", code: codeOf(reason) });
      },
    );
  };

  const toggleReach = (pluginId: string, nextOn: boolean) => {
    const originServer = getActiveServer();
    const opGen = ++opGenRef.current;
    void setGlobalPluginReach(pluginId, nextOn).catch((reason) => {
      if (!isCurrentOp(opGen, originServer)) return;
      setRow({ pluginId, server: originServer, phase: "failed", code: codeOf(reason) });
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (dismissConfirm.current()) { event.preventDefault(); return; }
      if (auth.form) { auth.setForm(null); event.preventDefault(); return; }
      if (pluginUpdates.trust) { pluginUpdates.setTrust(null); event.preventDefault(); return; }
      if (row?.phase === "trust") { cancelPendingRow(); event.preventDefault(); return; }
      if (openedId !== null) { backToList(); event.preventDefault(); return; }
      const inField = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (inField) return;
      if (marketTab) {
        selectTab("plugins");
        event.preventDefault();
        return;
      }
      if (subview === "my") {
        backToHome();
        event.preventDefault();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [auth, backToHome, backToList, cancelPendingRow, marketTab, openedId, pluginUpdates, row, selectTab, subview]);

  const filtering = Boolean(needle) || marketFilter !== null || typeFilter !== "all";
  const pool = (view?.plugins ?? []).filter((entry) => marketplacesByName.get(entry.marketplace)?.enabled && matchesEntry(entry));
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
  const requestUpdate = (entry: PluginCatalogEntry) => {
    if (busy) return;
    setRow(null);
    if (entry.latestVersion && entry.latestRuns?.length) {
      pluginUpdates.setTrust({ pluginId: entry.id, version: entry.latestVersion, runs: entry.latestRuns });
    } else {
      void pluginUpdates.update(entry.id);
    }
  };

  const lede = marketTab ? t("commodore.marketplaces.lede") : t("commodore.plugins.global.lede");
  const marketCount = view?.marketplaces.length ?? 0;

  const entryOf = (pluginId: string): PluginCatalogEntry => {
    const hit = entriesById.get(pluginId);
    if (hit) return hit;
    const parts = splitPluginId(pluginId);
    return { id: pluginId, name: parts.plugin, marketplace: parts.marketplace };
  };

  const myPluginIds = installed.filter((pluginId) => matchesEntry(entryOf(pluginId)));
  const pendingIds = installed.filter((id) => auth.authOf.get(id)?.some(serverNeedsAttention));
  const banner = pendingIds.length ? (
    <button type="button" className="commodore-stage-banner" data-trigger-key="auth-banner" onClick={() => openDetail(pendingIds[0]!, subview, "auth-banner")}>
      {t("commodore.plugins.auth.banner", { n: pendingIds.length })}
      <span>{pendingIds.map(entryOf).map((entry) => titleOf(entry, entry.name)).join(", ")}</span> ›
    </button>
  ) : null;

  const pluginActions = (entry: PluginCatalogEntry, triggerKey: string) => (
    <StagePopup triggerKey={triggerKey} label={t("commodore.plugins.stage.actions", { plugin: titleOf(entry, entry.name) })} icon="•••">
      {(close) => <>
        <button type="button" onClick={() => openDetail(entry.id, subview, triggerKey)}>{t("commodore.plugins.stage.viewDetail")}</button>
        {entry.latestVersion || pluginUpdates.updates[entry.id]?.kind === "failed" ? (
          <button type="button" disabled={busy} onClick={() => { openDetail(entry.id, subview, triggerKey); requestUpdate(entry); }}>{t("commodore.plugins.update.action")}</button>
        ) : null}
        {auth.authOf.get(entry.id)?.length ? <button type="button" onClick={() => openDetail(entry.id, subview, triggerKey)}>{t("commodore.plugins.auth.section")}</button> : null}
        <RemovePluginAction t={t} disabled={busy} onRemove={() => { close(); removePlugin(entry.id); }} />
      </>}
    </StagePopup>
  );

  const renderMyRow = (pluginId: string, origin: StageSubview): ReactNode => {
    const entry = entryOf(pluginId);
    const title = titleOf(entry, entry.name);
    const source = marketplacesByName.get(entry.marketplace);
    const statusMark = view && !source?.enabled
      ? <span className="commodore-plugins-state is-warn">{t("commodore.plugins.marketplaceOff")}</span>
      : view && !entriesById.has(pluginId)
        ? <span className="commodore-plugins-state">{t("commodore.plugins.notListed")}</span>
        : null;
    const openKey = `my-open:${pluginId}`;
    const viewKey = `my-view:${pluginId}`;
    const metadata = [entry.marketplace, ...COMPONENT_KEYS.flatMap(([key, label]) => entry.components?.[key] ? [t(label, { n: entry.components[key] })] : [])];
    const reachOn = pluginReachOn(globalExcluded, pluginId);
    const reachLabel = t(reachOn ? "commodore.plugins.reach.on" : "commodore.plugins.reach.off");

    return (
      <article key={pluginId} className="commodore-stage-my-row">
        <div className="commodore-stage-my-main">
          <button
            type="button"
            className="commodore-stage-row-open"
            data-plugin-id={pluginId}
            data-trigger-key={openKey}
            aria-label={t("commodore.plugins.detail.openAria", { plugin: title })}
            onClick={() => openDetail(pluginId, origin, openKey)}
          >
            <PluginTile name={title} iconId={entry.icon ? pluginId : undefined} size="card" />
            <span className="commodore-stage-item-copy">
              <span className="commodore-stage-item-head">
                <span className="commodore-stage-item-name">{title}</span>
                {statusMark}
                {pendingIds.includes(pluginId) ? <span className="commodore-plugins-state is-warn">{t("commodore.plugins.auth.needed")}</span> : null}
                <PluginUpdateMark t={t} entry={entry} state={pluginUpdates.updates[pluginId]} />
              </span>
              {entry.description || rowVersion(entry.version) ? (
                <span className="commodore-stage-item-desc">{entry.description ?? rowVersion(entry.version)}</span>
              ) : null}
              <span className="commodore-stage-item-meta">{metadata.join(" · ")}</span>
            </span>
          </button>
          <span className="commodore-stage-row-actions">
            <ObjectiveReachButton
              t={t}
              on={reachOn}
              locked={busy}
              label={reachLabel}
              onToggle={() => toggleReach(pluginId, !reachOn)}
            />
            {pluginActions(entry, viewKey)}
          </span>
        </div>
        {row?.pluginId === pluginId && row.phase === "failed" ? (
          <span className="commodore-plugins-state is-failed" role="alert">{errorWord(t, row.code ?? "failed")}</span>
        ) : null}
      </article>
    );
  };

  const tabsBar = (
    <PluginsTabs
      t={t}
      tab={tab}
      onTab={selectTab}
      idBase={idBase}
      enabledMarketplaces={enabled.length}
      totalMarketplaces={marketCount}
      pendingAuthCount={auth.pendingCount}
    />
  );

  const typeFilters: readonly (readonly [StageComponentFilter, CommodoreMessageKey])[] = [
    ["all", "commodore.plugins.stage.typeAll"],
    ["mcp", "commodore.plugins.stage.typeMcp"],
    ["skills", "commodore.plugins.stage.typeSkills"],
    ["hooks", "commodore.plugins.stage.typeHooks"],
  ];

  const toolbar = (
      <div className="commodore-stage-toolbar">
        <div className="commodore-palette-search is-inline">
          <SearchGlyph />
          <input
            ref={searchRef}
            type="search"
            className="commodore-palette-input"
            value={searchDraft}
            placeholder={marketTab ? t("commodore.marketplaces.search") : t("commodore.plugins.palette.search", { n: total })}
            aria-label={marketTab ? t("commodore.marketplaces.search") : t("commodore.plugins.palette.searchAria")}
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
        <button type="button" className="commodore-stage-icon" aria-label={t("commodore.plugins.stage.reload")} title={t("commodore.plugins.stage.reload")} onClick={() => { void loadPluginCatalog(true); void loadGlobalPlugins(); }}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 6a5.5 5.5 0 1 0 0 4M13 2v4H9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="fc-btn fc-btn--primary" onClick={() => {
          if (marketTab && adding) { scrollRef.current?.querySelector<HTMLInputElement>(".commodore-marketplaces-add input")?.focus(); return; }
          selectTab("marketplaces");
          setAdding(true);
        }}><PlusGlyph />{t(marketTab ? "commodore.plugins.stage.addMarketplace" : "commodore.marketplaces.add.submit")}</button>
      </div>
  );

  const selectedType = typeFilters.find(([key]) => key !== "all" && key === typeFilter);
  const summary = [selectedType ? t(selectedType[1]) : null, marketFilter].filter(Boolean).join(" · ");
  const clearSelection = () => { setTypeFilter("all"); setMarketFilter(null); };
  const filters = (
    <div className="commodore-stage-filters">
      {summary ? <button type="button" className="commodore-stage-summary" aria-label={`${t("commodore.plugins.palette.resetFilters")}: ${summary}`} onClick={clearSelection}><span>{summary}</span> ×</button> : null}
      <StagePopup triggerKey="filter" label={t("commodore.plugins.stage.filters")} icon={
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M4 8h8M6 12h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      }>
        {(close) => <>
          <strong>{t("commodore.plugins.stage.typeAria")}</strong>
          <div className="commodore-stage-types">
            {typeFilters.map(([key, label]) => <button key={key} type="button" aria-pressed={typeFilter === key} onClick={() => setTypeFilter(key)}>{t(label)}</button>)}
          </div>
          <strong>{t("commodore.marketplaces.title")}</strong>
          <button type="button" aria-pressed={!marketFilter} onClick={() => setMarketFilter(null)}>{t("commodore.plugins.palette.all")} <span>{total}</span></button>
          {enabled.map((marketplace) => (
            <button key={marketplace.name} type="button" aria-pressed={marketFilter === marketplace.name} onClick={() => setMarketFilter(marketplace.name)}>
              {marketplace.name} <span>{marketplace.pluginCount}</span>
            </button>
          ))}
          <button type="button" onClick={() => { clearSelection(); close(); }}>{t("commodore.plugins.palette.resetFilters")}</button>
        </>}
      </StagePopup>
    </div>
  );

  const opened = openedId
    ? entriesById.get(openedId) ?? (installedSet.has(openedId) ? entryOf(openedId) : null)
    : null;
  const openedUpdate = opened && installedSet.has(opened.id) ? pluginUpdates.updates[opened.id] : undefined;
  const updateTrust = pluginUpdates.trust?.pluginId === openedId ? pluginUpdates.trust : null;
  const openedDetail = openedId ? readCachedPluginDetail(openedId) : undefined;

  return (
    <section className="commodore-plugins-stage" aria-labelledby={opened ? detailTitleId : headingId}>
      <div ref={scrollRef} className="commodore-plugins-stage-scroll">
        <div key={activeServerId} className="commodore-plugins-stage-inner">
          {opened ? (
            <StageDetailView
              t={t}
              titleId={detailTitleId}
              backLabel={t(detailOrigin === "my" ? "commodore.plugins.stage.backToMyPlugins" : "commodore.plugins.stage.backToPlugins")}
              entry={opened}
              detail={openedDetail}
              loading={detailLoading && !openedDetail}
              error={detailError}
              installed={installedSet.has(opened.id)}
              reachOn={pluginReachOn(globalExcluded, opened.id)}
              disabled={!global.view || busy}
              row={row?.pluginId === opened.id ? row : null}
              updateAction={!updateTrust && (opened.latestVersion || openedUpdate?.kind === "failed") ? (
                <button type="button" className="fc-btn fc-btn--primary" disabled={busy} onClick={() => requestUpdate(opened)}>
                  {t(openedUpdate?.kind === "failed" ? "commodore.plugins.update.retry" : "commodore.plugins.update.action")}
                </button>
              ) : null}
              update={installedSet.has(opened.id) ? <>
                <PluginUpdateMark t={t} entry={opened} state={openedUpdate} />
                {updateTrust ? <PluginUpdateTrust t={t} trust={updateTrust} busy={busy}
                  onCancel={() => pluginUpdates.setTrust(null)}
                  onUpdate={() => { if (!busy) void pluginUpdates.update(opened.id, updateTrust); }} /> : null}
              </> : null}
              authServers={auth.authOf.get(opened.id)}
              authControls={auth.renderControls(opened.id, false)}
              authInlineForm={auth.renderInlineForm(opened.id, titleOf(openedDetail ?? opened, opened.name), false)}
              authFailure={auth.failure}
              dismissConfirm={dismissConfirm}
              onBack={backToList}
              onInstall={() => installPlugin(opened)}
              onRemove={() => removePlugin(opened.id)}
              onToggleReach={(nextOn) => toggleReach(opened.id, nextOn)}
              onRetry={() => setDetailRetry((n) => n + 1)}
              onTrust={(fresh) => savePlugin(opened.id, true, fresh)}
              onCancelTrust={cancelPendingRow}
            />
          ) : subview === "my" && !marketTab ? (
            <>
              <div className="commodore-stage-back-bar">
                <button ref={myBackRef} type="button" className="commodore-stage-back-btn" onClick={backToHome}>
                  <BackArrowGlyph />
                  <span>{t("commodore.plugins.stage.backToPlugins")}</span>
                </button>
              </div>
              <header className="commodore-stage-head">
                <div className="commodore-stage-head-main">
                  <h1 id={headingId} className="commodore-stage-title">{t("commodore.plugins.stage.myPlugins")}</h1>
                  <p className="commodore-stage-lede">{t("commodore.plugins.stage.myPluginsLede", { n: installed.length })}</p>
                </div>
              </header>
              {toolbar}
              {filters}
              {banner}
              {global.error ? (
                <p className="commodore-plugins-empty" role="alert">
                  {errorWord(t, global.error)}{" "}
                  <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button>
                </p>
              ) : null}
              {auth.failure ? <p className="global-settings-error" role="alert">{auth.failure}</p> : null}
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
                {toolbar}
              </header>
              <div className="commodore-stage-nav">
                {tabsBar}
                {marketTab ? <button type="button" className="fc-btn fc-btn--secondary"
                  disabled={!view || view.marketplaces.some((m) => m.status === "syncing" || refreshing.includes(m.name))}
                  onClick={() => {
                    const generation = opGenRef.current;
                    const server = getActiveServer();
                    setRefreshError(null);
                    void refresh().catch((reason) => { if (isCurrentOp(generation, server)) setRefreshError(codeOf(reason)); });
                  }}>{t("commodore.marketplaces.updateAll")}</button> : filters}
              </div>
              <div
                role="tabpanel"
                id={`${idBase}-panel-${tab}`}
                aria-labelledby={`${idBase}-tab-${tab}`}
                className="commodore-plugins-panel"
              >
                {marketTab ? (
                  <>
                    {refreshError ? <p role="alert" className="global-settings-error">{errorWord(t, refreshError)}</p> : null}
                    <MarketplaceSettings stage={{ query, adding, onCancel: () => setAdding(false) }} onBrowseMarketplace={browseFromMarketplace} />
                  </>
                ) : (
                  <>
                    {banner}

                    {global.error ? (
                      <p className="commodore-plugins-empty" role="alert">
                        {errorWord(t, global.error)}{" "}
                        <button type="button" className="commodore-plugins-text" onClick={() => { void loadGlobalPlugins(); }}>{t("commodore.plugins.detail.retry")}</button>
                      </p>
                    ) : null}
                    {auth.failure ? <p className="global-settings-error" role="alert">{auth.failure}</p> : null}

                    {!filtering || myPluginIds.length > 0 ? (
                      <section className="commodore-stage-section" aria-label={t("commodore.plugins.stage.myPlugins")}>
                        <div className="commodore-stage-section-head">
                          <h2 className="commodore-stage-section-title">
                            <span>{t("commodore.plugins.stage.myPlugins")}</span>
                            <span className="commodore-stage-section-count">{myPluginIds.length}</span>
                          </h2>
                          {installed.length > 0 ? (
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
                                actions={installedSet.has(entry.id) ? pluginActions(entry, `card-actions:${entry.id}`) : null}
                                disabled={!global.view || busy}
                                row={row?.pluginId === entry.id ? row : null}
                                showTrust={openedId === null}
                                onOpen={(triggerKey) => openDetail(entry.id, "home", triggerKey)}
                                onInstall={() => installPlugin(entry)}
                                onTrust={(fresh) => savePlugin(entry.id, true, fresh)}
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
            </>
          )}
        </div>
      </div>
    </section>
  );
}
