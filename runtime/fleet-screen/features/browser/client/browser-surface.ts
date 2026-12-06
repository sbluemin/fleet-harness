import * as React from "react";
import type { DesktopBrowserSurface } from "@fleet-console/protocol/desktop/browser-surface";
import {
  commodoreBrowserSpaceId,
  commodoreOfBrowserSpace,
  countSameOriginOtherTabs,
  createStableTabNumberRegistry,
  DESKTOP_BROWSER_DEFAULT_SPACE_ID,
  isDesktopBrowserHandoffKind,
  isLoginHandoffAttention,
  resolveDuplicateTabNumbers,
  type DesktopBrowserHandoffKind,
  type DesktopBrowserHandoffOutcome,
  type StableTabNumberRegistry,
} from "@fleet-console/protocol/desktop/browser-chrome";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";

import type { PageSlot, PageSurface } from "../../../slots/index.js";
import { useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket, getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { subscribeConsoleChannel, subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import {
  BROWSER_DEFAULT_SURFACE_ID,
  createBrowserPageSurface,
  selectBrowserSpaceForSurface,
  triggerBrowserSurfaceAction,
  usePagePresentation,
  type PagePresentationState,
} from "./browser-page-slot.js";

/**
 * 플릿 브라우저 표면(메인 창 오른쪽 칸 또는 독립 창)의 화면 쪽 손잡이(계약 6.4).
 *
 * - 표면 표시(`attached` · `detached` · `none`), 창 포커스, 스페이스 선택은 `slots.pages`(`PageSlot`) 단일 경계를 탄다.
 * - 에이전트 구동 여부(`driving`)와 열린 탭 수(`tabCount`)는 서버의 `browser:state` 채널과 `GET .../state`로 서버별로 유지한다.
 * - `slots.pages === null`(웹·모바일)이면 표면은 항상 `null`이고 네이티브 열기·포커스 동작은 실행되지 않는다.
 */

const endpoint = `/api/v1/browser/objectives/${encodeURIComponent(BROWSER_GLOBAL_ID)}`;
const BROWSER_STATE_EVENT = "browser:state";
const BROWSER_SURFACE_RETAIN_KEY = "browser-surface";
const COMMODORE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOOP_UNSUBSCRIBE = () => undefined;

// ---------- 활성 서버의 PageSurface 식별 및 칸 열림 상태(서버별 `PageSurface` 키) ----------

const columnOpenBySurface = new Map<string, boolean>();
const columnOpenListeners = new Set<() => void>();

function pageSurfaceKey(surface: PageSurface): string {
  return `${surface.connectionId}\0${surface.surfaceId}`;
}

/**
 * 현재 활성 서버의 기본 Fleet Browser 표면(`{ connectionId, surfaceId }`)을 한 곳에서 정한다.
 * 여러 서버가 붙을 때도 표면 식별은 `PageSurface.connectionId`로 구분한다.
 */
export function resolveActiveBrowserPageSurface(): PageSurface | null {
  const server = getActiveServer();
  if (server === null) return null;
  return createBrowserPageSurface(server.id, BROWSER_DEFAULT_SURFACE_ID);
}

export function isBrowserColumnOpen(surface: PageSurface | null): boolean {
  if (surface === null) return false;
  return columnOpenBySurface.get(pageSurfaceKey(surface)) === true;
}

export function setBrowserColumnOpen(surface: PageSurface | null, open: boolean): void {
  if (surface === null) return;
  const key = pageSurfaceKey(surface);
  const previous = columnOpenBySurface.get(key) === true;
  if (previous === open) return;
  if (open) columnOpenBySurface.set(key, true);
  else columnOpenBySurface.delete(key);
  for (const listener of columnOpenListeners) listener();
}

export function useBrowserColumnOpen(surface: PageSurface | null): boolean {
  const connectionId = surface?.connectionId ?? null;
  const surfaceId = surface?.surfaceId ?? null;
  const subscribeColumn = React.useCallback(
    (listener: () => void) => {
      if (connectionId === null || surfaceId === null) return NOOP_UNSUBSCRIBE;
      columnOpenListeners.add(listener);
      return () => { columnOpenListeners.delete(listener); };
    },
    [connectionId, surfaceId],
  );
  const getSnapshot = React.useCallback(
    () => (connectionId === null || surfaceId === null ? false : columnOpenBySurface.get(`${connectionId}\0${surfaceId}`) === true),
    [connectionId, surfaceId],
  );
  return React.useSyncExternalStore(subscribeColumn, getSnapshot, () => false);
}

export function resetBrowserSurfaceStateForTests(): void {
  if (columnOpenBySurface.size === 0) return;
  columnOpenBySurface.clear();
  for (const listener of columnOpenListeners) listener();
}

// ---------- 서버별 메타 상태(`driving` · `tabCount` · `closedTabs` · `handoffs`) ----------

/** C1: 에이전트가 `handoff`로 사람 조치를 기다리는 브라우저 스페이스 요약. */
export interface BrowserHandoffItem {
  readonly spaceId: string;
  readonly commodoreId: string | null;
  readonly spaceLabel: string;
  readonly reason: string;
  readonly expiresAt?: number;
  readonly requestedAt?: number;
  readonly tabId?: string;
  readonly tabTitle?: string;
  /** V1: 중복 제목 그룹에 속할 때만 부여되는 고정 구분 번호. */
  readonly tabDisambiguator?: number;
  readonly actor?: string;
  /** C1: 요청 탭이 현재 표시 탭과 다른지 여부. */
  readonly isDifferentTab: boolean;
  /** C3: 요청 성격. */
  readonly kind?: DesktopBrowserHandoffKind;
  /** C3: 로그인 요청일 때 같은 사이트(또는 출처)의 다른 열린 탭 수. */
  readonly sameSiteOtherTabCount: number;
  /** C3: 서버 PSL 집계(`site`)인지 클라이언트 출처 폴백(`origin`)인지. */
  readonly sameSiteCountSource: "site" | "origin" | null;
}

const EMPTY_HANDOFFS: readonly BrowserHandoffItem[] = Object.freeze([]);

interface ServerBrowserSurfaceStore {
  readonly surface: PageSurface;
  readonly paneSurface: DesktopBrowserSurface;
  readonly windowSurface: DesktopBrowserSurface;
  driving: boolean;
  tabCount: number;
  readonly activeTabId: string | null;
  closedTabs: number | null;
  handoffs: readonly BrowserHandoffItem[];
  readonly listeners: Set<() => void>;
  ensureStarted(): void;
  syncPresentationSubscription(pages: PageSlot | null): void;
  dispose(): void;
}

interface RawBrowserTab {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly url: string;
  readonly displayNumber?: number;
}

function readRawTabs(tabs: unknown): readonly RawBrowserTab[] {
  if (!Array.isArray(tabs)) return [];
  const list: RawBrowserTab[] = [];
  for (const raw of tabs) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as { id?: unknown; spaceId?: unknown; title?: unknown; url?: unknown; displayNumber?: unknown };
    if (typeof t.id !== "string" || typeof t.spaceId !== "string") continue;
    list.push({
      id: t.id,
      spaceId: t.spaceId,
      title: typeof t.title === "string" ? t.title : "",
      url: typeof t.url === "string" ? t.url : "",
      ...(typeof t.displayNumber === "number" && Number.isSafeInteger(t.displayNumber) && t.displayNumber >= 1 ? { displayNumber: t.displayNumber } : {}),
    });
  }
  return list;
}

function readHandoffs(
  spaces: unknown,
  tabs: unknown,
  activeTabId: unknown,
  registry: StableTabNumberRegistry,
): readonly BrowserHandoffItem[] {
  if (!Array.isArray(spaces)) return EMPTY_HANDOFFS;
  const rawTabs = readRawTabs(tabs);
  const duplicateNumbers = resolveDuplicateTabNumbers(rawTabs, registry);
  const currentActiveTabId = typeof activeTabId === "string" ? activeTabId : null;
  const result: BrowserHandoffItem[] = [];
  for (const raw of spaces) {
    if (!raw || typeof raw !== "object") continue;
    const space = raw as {
      id?: unknown;
      label?: unknown;
      control?: unknown;
      attention?: {
        reason?: unknown;
        expiresAt?: unknown;
        requestedAt?: unknown;
        tabId?: unknown;
        tabTitle?: unknown;
        actor?: unknown;
        kind?: unknown;
        sameSiteOtherTabCount?: unknown;
      } | null;
    };
    if (typeof space.id !== "string" || space.control !== "user" || !space.attention) {
      continue;
    }
    const att = space.attention;
    if (typeof att.reason !== "string" || !att.reason) {
      continue;
    }
    const tabId = typeof att.tabId === "string" && att.tabId ? att.tabId : undefined;
    const requestedTab = tabId ? rawTabs.find((candidate) => candidate.id === tabId) : undefined;
    const tabDisambiguator = requestedTab ? duplicateNumbers.get(requestedTab.id) : undefined;
    const kind = isDesktopBrowserHandoffKind(att.kind) ? att.kind : undefined;
    const loginRequest = isLoginHandoffAttention({ reason: att.reason, kind });
    const hasServerCount = typeof att.sameSiteOtherTabCount === "number" && Number.isSafeInteger(att.sameSiteOtherTabCount) && att.sameSiteOtherTabCount >= 0;
    const sameSiteOtherTabCount = !loginRequest
      ? 0
      : hasServerCount
        ? (att.sameSiteOtherTabCount as number)
        : (requestedTab ? countSameOriginOtherTabs(rawTabs, requestedTab.id) : 0);
    const sameSiteCountSource: "site" | "origin" | null = sameSiteOtherTabCount <= 0
      ? null
      : hasServerCount
        ? "site"
        : "origin";
    result.push({
      spaceId: space.id,
      commodoreId: commodoreOfBrowserSpace(space.id),
      spaceLabel: typeof space.label === "string" ? space.label : "",
      reason: att.reason,
      ...(typeof att.expiresAt === "number" && Number.isFinite(att.expiresAt) ? { expiresAt: att.expiresAt } : {}),
      ...(typeof att.requestedAt === "number" && Number.isFinite(att.requestedAt) ? { requestedAt: att.requestedAt } : {}),
      ...(tabId ? { tabId } : {}),
      ...(typeof att.tabTitle === "string" && att.tabTitle ? { tabTitle: att.tabTitle } : {}),
      ...(tabDisambiguator !== undefined ? { tabDisambiguator } : {}),
      ...(typeof att.actor === "string" && att.actor ? { actor: att.actor } : {}),
      isDifferentTab: Boolean(tabId && currentActiveTabId !== tabId),
      ...(kind ? { kind } : {}),
      sameSiteOtherTabCount,
      sameSiteCountSource,
    });
  }
  return result.length > 0 ? result : EMPTY_HANDOFFS;
}

function sameHandoffs(a: readonly BrowserHandoffItem[], b: readonly BrowserHandoffItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.spaceId !== right.spaceId
      || left.spaceLabel !== right.spaceLabel
      || left.reason !== right.reason
      || left.expiresAt !== right.expiresAt
      || left.requestedAt !== right.requestedAt
      || left.tabId !== right.tabId
      || left.tabTitle !== right.tabTitle
      || left.tabDisambiguator !== right.tabDisambiguator
      || left.actor !== right.actor
      || left.isDifferentTab !== right.isDifferentTab
      || left.kind !== right.kind
      || left.sameSiteOtherTabCount !== right.sameSiteOtherTabCount
      || left.sameSiteCountSource !== right.sameSiteCountSource
    ) {
      return false;
    }
  }
  return true;
}

function readMeta(
  frame: { readonly driving?: unknown; readonly tabs?: unknown; readonly spaces?: unknown; readonly activeTabId?: unknown },
  registry: StableTabNumberRegistry,
) {
  return {
    activeTabId: typeof frame.activeTabId === "string" ? frame.activeTabId : null,
    driving: frame.driving === true,
    tabCount: Array.isArray(frame.tabs) ? frame.tabs.length : 0,
    handoffs: readHandoffs(frame.spaces, frame.tabs, frame.activeTabId, registry),
  };
}

function createServerBrowserSurfaceStore(server: ServerStore): ServerBrowserSurfaceStore {
  const surface = createBrowserPageSurface(server.id, BROWSER_DEFAULT_SURFACE_ID);
  const paneSurface: DesktopBrowserSurface = { id: surface.surfaceId, browserId: BROWSER_GLOBAL_ID, mode: "pane" };
  const windowSurface: DesktopBrowserSurface = { id: surface.surfaceId, browserId: BROWSER_GLOBAL_ID, mode: "window" };
  const listeners = new Set<() => void>();
  const tabNumberRegistry = createStableTabNumberRegistry();

  let driving = false;
  let activeTabId: string | null = null;
  let tabCount = 0;
  let closedTabs: number | null = null;
  let handoffs: readonly BrowserHandoffItem[] = EMPTY_HANDOFFS;
  let hasMetaFrame = false;
  let started = false;
  let disposed = false;
  let fetchGeneration = 0;
  let unsubscribeSse: (() => void) | null = null;
  let unsubscribeReconnect: (() => void) | null = null;
  let subscribedPages: PageSlot | null = null;
  let unsubscribePresentation: (() => void) | null = null;
  let lastPresentation: PagePresentationState = "none";

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const applyMeta = (next: ReturnType<typeof readMeta>) => {
    hasMetaFrame = true;
    if (next.activeTabId === activeTabId && next.driving === driving && next.tabCount === tabCount && sameHandoffs(next.handoffs, handoffs)) return;
    activeTabId = next.activeTabId;
    driving = next.driving;
    tabCount = next.tabCount;
    handoffs = next.handoffs;
    notify();
  };

  const applyPresentation = (next: PagePresentationState) => {
    const previous = lastPresentation;
    if (previous === next) return;
    lastPresentation = next;
    let changed = false;
    if (next !== "none") {
      if (closedTabs !== null) {
        closedTabs = null;
        changed = true;
      }
    } else if (previous !== "none") {
      if (closedTabs !== tabCount) {
        closedTabs = tabCount;
        changed = true;
      }
    }
    if (changed) notify();
  };

  const receive = (payload: unknown) => {
    if (disposed || getActiveServer()?.id !== server.id) return;
    const frame = payload as { browserId?: unknown; driving?: unknown; tabs?: unknown; spaces?: unknown; activeTabId?: unknown } | null;
    if (!frame || frame.browserId !== BROWSER_GLOBAL_ID) return;
    fetchGeneration += 1;
    applyMeta(readMeta(frame, tabNumberRegistry));
  };

  const refreshState = (initialOnly: boolean) => {
    if (disposed || server.connection.status.get() !== "open") return;
    const generation = ++fetchGeneration;
    void server.request(`${endpoint}/state`).then(async (response) => {
      if (disposed || generation !== fetchGeneration || !response.ok) return;
      if (initialOnly && hasMetaFrame) return;
      const body = await response.json() as { driving?: unknown; tabs?: unknown; spaces?: unknown; activeTabId?: unknown };
      if (disposed || generation !== fetchGeneration) return;
      applyMeta(readMeta(body, tabNumberRegistry));
    }).catch(() => undefined);
  };

  const store: ServerBrowserSurfaceStore = {
    surface,
    paneSurface,
    windowSurface,
    get activeTabId() { return activeTabId; },
    get driving() { return driving; },
    set driving(value: boolean) { driving = value; },
    get tabCount() { return tabCount; },
    set tabCount(value: number) { tabCount = value; },
    get closedTabs() { return closedTabs; },
    set closedTabs(value: number | null) { closedTabs = value; },
    get handoffs() { return handoffs; },
    set handoffs(value: readonly BrowserHandoffItem[]) { handoffs = value; },
    listeners,
    ensureStarted() {
      if (started || disposed) return;
      started = true;
      unsubscribeSse = subscribeConsoleChannel(BROWSER_STATE_EVENT, receive);
      // 비활성 중 놓친 브라우저 상태를 재연결·전환 단일 신호로 다시 읽는다.
      unsubscribeReconnect = subscribeConsoleReconnect(() => {
        if (disposed || getActiveServer()?.id !== server.id) return;
        refreshState(false);
      });
      refreshState(true);
    },
    syncPresentationSubscription(pages: PageSlot | null) {
      if (disposed || pages === subscribedPages) return;
      unsubscribePresentation?.();
      unsubscribePresentation = null;
      subscribedPages = pages;
      if (pages === null) {
        lastPresentation = "none";
        return;
      }
      const presentationValue = pages.presentation(surface);
      lastPresentation = presentationValue.get();
      if (lastPresentation !== "none" && closedTabs !== null) {
        closedTabs = null;
        notify();
      }
      unsubscribePresentation = presentationValue.subscribe(() => {
        applyPresentation(presentationValue.get());
      });
    },
    dispose() {
      disposed = true;
      fetchGeneration += 1;
      unsubscribeSse?.();
      unsubscribeSse = null;
      unsubscribeReconnect?.();
      unsubscribeReconnect = null;
      unsubscribePresentation?.();
      unsubscribePresentation = null;
      subscribedPages = null;
      listeners.clear();
      setBrowserColumnOpen(surface, false);
    },
  };

  return store;
}

const surfaceBuckets = createServerBucket<ServerBrowserSurfaceStore | null>({
  key: BROWSER_SURFACE_RETAIN_KEY,
  create: (server) => (server ? createServerBrowserSurfaceStore(server) : null),
  dispose: (instance) => instance?.dispose(),
});

function useServerBrowserMeta<T>(select: (store: ServerBrowserSurfaceStore) => T, fallback: T): T {
  const pages = useOptionalScreenSlots()?.pages ?? null;
  const store = surfaceBuckets.useActive();

  const subscribeMeta = React.useCallback(
    (listener: () => void) => {
      if (store === null) return NOOP_UNSUBSCRIBE;
      store.ensureStarted();
      store.syncPresentationSubscription(pages);
      store.listeners.add(listener);
      return () => { store.listeners.delete(listener); };
    },
    [store, pages],
  );

  const getSnapshot = React.useCallback(
    () => (store === null ? fallback : select(store)),
    [store, select, fallback],
  );

  return React.useSyncExternalStore(subscribeMeta, getSnapshot, () => fallback);
}

const selectActiveTabId = (store: ServerBrowserSurfaceStore) => store.activeTabId;

/** 사람의 선택과 실제 칸의 표시가 모두 확인돼야 채팅의 미리보기를 감춘다. */
export function useDockedBrowserTabId(): string | null {
  const surface = useBrowserSurface();
  const activeTabId = useServerBrowserMeta(selectActiveTabId, null);
  return surface?.mode === "pane" ? activeTabId : null;
}

const selectDriving = (store: ServerBrowserSurfaceStore): boolean => store.driving;
const selectTabCount = (store: ServerBrowserSurfaceStore): number => store.tabCount;
const selectClosedTabs = (store: ServerBrowserSurfaceStore): number | null => store.closedTabs;
const selectHandoffs = (store: ServerBrowserSurfaceStore): readonly BrowserHandoffItem[] => store.handoffs;

/** 지금 열려 있는 표면(`PageSlot.presentation` 투영). `pages === null`이거나 닫혀 있으면 null. */
export function useBrowserSurface(): DesktopBrowserSurface | null {
  const pages = useOptionalScreenSlots()?.pages ?? null;
  const activeStore = surfaceBuckets.useActive();
  const store = pages !== null ? activeStore : null;

  React.useEffect(() => {
    store?.syncPresentationSubscription(pages);
  }, [store, pages]);

  const presentation = usePagePresentation(pages, store?.surface ?? null);
  if (pages === null || store === null) return null;
  if (presentation === "attached") return store.paneSurface;
  if (presentation === "detached") return store.windowSurface;
  return null;
}

/** 에이전트가 이 Console 의 브라우저를 쓰고 있는가 — 사이드바 버튼의 aurora 신호. */
export function useBrowserDriving(): boolean {
  return useServerBrowserMeta(selectDriving, false);
}

/** 지금 열린 탭 수. 닫힌 뒤에도 마지막 수를 남긴다 — 「다시 열기」 줄이 그 수를 말한다. */
export function useBrowserTabCount(): number {
  return useServerBrowserMeta(selectTabCount, 0);
}

/** 브라우저가 닫혔고 그때 탭이 남아 있었으면 그 수, 아니면 null. 한 번의 닫힘에 한 줄만 서게 한다. */
export function useBrowserClosedTabs(): number | null {
  return useServerBrowserMeta(selectClosedTabs, null);
}

/** C1: 지금 사람 조치를 기다리는 플릿 브라우저 핸드오프 목록(칸이 닫혀 있거나 다른 화면이어도 즉시 반영). */
export function useBrowserHandoffs(): readonly BrowserHandoffItem[] {
  return useServerBrowserMeta(selectHandoffs, EMPTY_HANDOFFS);
}

/** C1: 특정 사령관 스페이스에 대기 중인 브라우저 핸드오프 1건. */
export function useCommodoreBrowserHandoff(commodoreId: string | null): BrowserHandoffItem | null {
  const handoffs = useBrowserHandoffs();
  if (!commodoreId) return null;
  return handoffs.find((item) => item.commodoreId === commodoreId) ?? null;
}

/** 지정한 스페이스와 탭으로 플릿 브라우저 칸을 연다. */
export async function openBrowserTab(spaceId: string, tabId?: string): Promise<void> {
  openBrowserPane();
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages !== null && surface !== null && spaceId) {
    selectBrowserSpaceForSurface(pages, surface, spaceId);
  }
  const server = getActiveServer();
  if (server === null || !tabId) return;
  try {
    await server.request(`${endpoint}/tabs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "select", tabId }),
    });
  } catch { /* 탭 전환 실패는 다음 시도에 맡긴다 */ }
}

/** C1: 핸드오프를 요청한 스페이스·탭을 즉시 연다. */
export function openBrowserHandoffTab(spaceId: string, tabId?: string): Promise<void> {
  return openBrowserTab(spaceId, tabId);
}

/** C1: 핸드오프 대기 시간을 연장한다(기본 2분 = 120000ms). */
export async function extendBrowserHandoff(spaceId: string, extendMs = 120_000): Promise<boolean> {
  const server = getActiveServer();
  if (server === null) return false;
  try {
    const response = await server.request(`${endpoint}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId, action: "extend", extendMs }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** C1/C2: 사람 조치를 마치고 에이전트에게 제어권을 돌려준다. */
export async function returnBrowserHandoff(spaceId: string, outcome?: DesktopBrowserHandoffOutcome): Promise<boolean> {
  const server = getActiveServer();
  if (server === null) return false;
  try {
    const response = await server.request(`${endpoint}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId, action: "return", ...(outcome ? { outcome } : {}) }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** 열려 있는 독립 창을 앞으로 부른다. 표면이 없거나 칸이면 아무것도 하지 않고 false. */
export function focusBrowserWindow(): boolean {
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return false;
  if (pages.presentation(surface).get() !== "detached") return false;
  pages.focusWindow(surface);
  return true;
}

/** 지구본·링크는 기본 셸 칸을 연다(`detached` 창이면 포커스). `pages === null`이면 열지 않는다. */
export function openBrowserPane(): void {
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return;
  const presentation = pages.presentation(surface).get();
  if (presentation === "detached") {
    pages.focusWindow(surface);
    return;
  }
  if (presentation === "attached") return;
  setBrowserColumnOpen(surface, true);
}

export function closeBrowserSurface(): void {
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return;
  if (pages.presentation(surface).get() === "detached") {
    pages.closeWindow(surface);
    return;
  }
  setBrowserColumnOpen(surface, false);
}

export function toggleBrowserPane(): void {
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return;
  if (pages.presentation(surface).get() === "none" && isBrowserColumnOpen(surface)) {
    setBrowserColumnOpen(surface, false);
    return;
  }
  triggerBrowserSurfaceAction(pages, surface, {
    openColumn: () => setBrowserColumnOpen(surface, true),
    closeColumn: () => setBrowserColumnOpen(surface, false),
  });
}

/**
 * 좌측 사이드바에서 사령관·지휘관을 골랐을 때 플릿 브라우저를 그 사령관 스페이스로 옮긴다.
 * 열려 있거나 독립 창이거나 닫혀 있어도 `PageSlot.selectSpace`로 전달한다(닫혀 있으면 다음 열 때 그 스페이스로 연다).
 */
export function selectBrowserSpaceForCommodore(commodoreId: string): void {
  if (!COMMODORE_UUID.test(commodoreId)) return;
  selectBrowserSpaceForSurface(
    getScreenSlots()?.pages ?? null,
    resolveActiveBrowserPageSurface(),
    commodoreBrowserSpaceId(commodoreId),
  );
}

/**
 * CLI·채팅에서 고른 주소를 브라우저로 연다. 표면을 열고, 링크는 디폴트 스페이스의 새 탭에서 —
 * 사람이 거기서 보던 빈 탭만 그 자리에서 쓴다(사람이 보던 페이지를 링크 하나가 밀어내지 않게).
 */
export async function openBrowserLink(url: string): Promise<void> {
  openBrowserPane();
  const server = getActiveServer();
  if (server === null) return;
  try {
    const stateResponse = await server.request(`${endpoint}/state`);
    const state = stateResponse.ok ? await stateResponse.json() as { activeTabId?: string | null; tabs?: { id: string; url: string; spaceId: string }[] } : null;
    const active = state?.tabs?.find((tab) => tab.id === state.activeTabId) ?? null;
    const intoActive = active === null || (active.url === "about:blank" && active.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID);
    await server.request(`${endpoint}/${intoActive ? "navigate" : "tabs"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(intoActive ? { url } : { action: "create", url }),
    });
  } catch { /* 열리지 않은 링크는 다음 시도에서 다시 연다 */ }
}
