import * as React from "react";
import type { DesktopBrowserSurface } from "@fleet-console/protocol/desktop/browser-surface";
import {
  commodoreBrowserSpaceId,
  commodoreOfBrowserSpace,
  countSameOriginOtherTabs,
  createStableTabNumberRegistry,
  DESKTOP_BROWSER_DEFAULT_SPACE_ID,
  isDesktopBrowserHandoffKind,
  isDesktopBrowserTabAlias,
  isLoginHandoffAttention,
  resolveDuplicateTabNumbers,
  type DesktopBrowserHandoffKind,
  type DesktopBrowserHandoffOutcome,
  type StableTabNumberRegistry,
} from "@fleet-console/protocol/desktop/browser-chrome";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";

import type { PageSurface } from "../../../slots/index.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { subscribeConsoleChannel, subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import {
  BROWSER_DEFAULT_SURFACE_ID,
  createBrowserPageSurface,
  type CapturedTab,
  selectBrowserSpaceForSurface,
  triggerBrowserSurfaceAction,
  usePagePresentation,
} from "./browser-page-slot.js";

/**
 * 플릿 브라우저 표면(메인 창 오른쪽 칸 또는 독립 창)의 화면 쪽 손잡이(계약 6.4).
 *
 * - 표면 표시(`attached` · `detached` · `none`), 창 포커스, 스페이스 선택은 `slots.pages`(`PageSlot`) 단일 경계를 탄다.
 * - 에이전트 구동 여부(`driving`), 활성 탭(`activeTabId`), 핸드오프 대기(`handoffs`)는 서버의 `browser:state` 채널과 `GET .../state`로 서버별로 유지한다.
 * - `slots.pages === null`(웹)이면 표면은 항상 `null`이고 네이티브 열기·포커스 동작은 실행되지 않는다.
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
  else {
    columnOpenBySurface.delete(key);
    surfaceBuckets.current()?.clearHandoffReturn("surface-closed");
  }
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

// ---------- C2: 다른 사령관 핸드오프 반환 뒤 대화 상단 복귀 스트립 ----------

export interface BrowserHandoffReturnAction {
  readonly kind: "tab" | "close";
  readonly label: string;
  readonly ariaLabel: string;
  readonly title: string;
  readonly tabId?: string;
  readonly execute: () => void;
}

/** 미리보기 카드가 하나도 보이지 않을 때 대화 상단 스트립이 대신 보여 줄 복귀 동작. */
export interface BrowserHandoffReturnStripState {
  readonly ownerKey: string;
  readonly commodoreId: string;
  readonly returnAction: BrowserHandoffReturnAction;
}

let returnStripState: BrowserHandoffReturnStripState | null = null;
const returnStripListeners = new Set<() => void>();

function notifyReturnStrip(): void {
  for (const listener of returnStripListeners) listener();
}

export function publishBrowserHandoffReturnStrip(next: BrowserHandoffReturnStripState | null): void {
  if (returnStripState === next) return;
  returnStripState = next;
  notifyReturnStrip();
}

export function clearBrowserHandoffReturnStrip(ownerKey: string): void {
  if (returnStripState === null || returnStripState.ownerKey !== ownerKey) return;
  returnStripState = null;
  notifyReturnStrip();
}

export function useBrowserHandoffReturnStrip(): BrowserHandoffReturnStripState | null {
  return React.useSyncExternalStore(
    (listener) => {
      returnStripListeners.add(listener);
      return () => { returnStripListeners.delete(listener); };
    },
    () => returnStripState,
    () => null,
  );
}

export function resetBrowserSurfaceStateForTests(): void {
  surfaceBuckets.current()?.clearHandoffReturn("reset");
  if (columnOpenBySurface.size > 0) {
    columnOpenBySurface.clear();
    for (const listener of columnOpenListeners) listener();
  }
  if (returnStripState !== null) {
    returnStripState = null;
    notifyReturnStrip();
  }
}

// ---------- 서버별 메타 상태(`driving` · `activeTabId` · `handoffs`) ----------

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

/** C2: 다른 사령관 브라우저 요청을 처리·반환한 뒤 원래 탭 또는 대화만 보기 배치로 돌아가는 단서. */
export type BrowserHandoffReturnCue =
  | {
      readonly kind: "tab";
      readonly helpedSpaceId: string;
      readonly helpedTabId: string | null;
      readonly tabId: string;
      readonly spaceId: string;
      readonly spaceLabel: string;
      readonly title: string;
      readonly url: string;
    }
  | {
      readonly kind: "close";
      readonly helpedSpaceId: string;
      readonly helpedTabId: string | null;
    };

interface PendingHandoffVisit {
  readonly handoffSpaceId: string;
  readonly handoffTabId: string | null;
  readonly previous:
    | {
        readonly kind: "tab";
        readonly tabId: string;
        readonly spaceId: string;
        readonly spaceLabel: string;
        readonly title: string;
        readonly url: string;
      }
    | {
        readonly kind: "close";
      };
}

interface ServerBrowserSurfaceStore {
  readonly surface: PageSurface;
  readonly paneSurface: DesktopBrowserSurface;
  readonly windowSurface: DesktopBrowserSurface;
  driving: boolean;
  readonly activeTabId: string | null;
  readonly tabs: readonly RawBrowserTab[];
  readonly tabsReady: boolean;
  readonly duplicateTabNumbers: ReadonlyMap<string, number>;
  handoffs: readonly BrowserHandoffItem[];
  readonly handoffReturnCue: BrowserHandoffReturnCue | null;
  readonly listeners: Set<() => void>;
  recordHandoffOpen(spaceId: string, tabId?: string): void;
  clearHandoffReturn(reason: "manual-nav" | "surface-closed" | "executed" | "reset"): void;
  ensureStarted(): void;
  dispose(): void;
}

interface RawBrowserTab {
  readonly actor?: string;
  readonly alias?: string;
  readonly id: string;
  readonly documentId?: string;
  readonly spaceId: string;
  readonly title: string;
  readonly url: string;
  readonly displayNumber?: number;
  readonly favicon: string | null;
  readonly faviconUrl?: string;
}

const EMPTY_TABS: readonly RawBrowserTab[] = [];
const EMPTY_DUPLICATE_TAB_NUMBERS: ReadonlyMap<string, number> = new Map();

function rawTabsForDisambiguation(tabs: readonly RawBrowserTab[]): readonly RawBrowserTab[] {
  return tabs.map((tab) => {
    const title = browserTabTitle(tab, tabDomain(tab.url));
    return title === tab.title && (title !== "" || tab.url === "") ? tab : { ...tab, title, ...(title ? {} : { url: "" }) };
  });
}

// 외부 아이콘 주소를 렌더러에서 직접 열지 않는다. 탭의 아이콘이 바뀔 때만 새 경로로 다시 읽는다.
function tabFavicon(server: ServerStore, id: string, source: string | null, revision: number): string | undefined {
  if (!source) return undefined;
  if (/^https?:\/\//iu.test(source)) {
    return server.mediaUrl(`${endpoint}/favicon?tabId=${encodeURIComponent(id)}&v=${revision}`);
  }
  return source.length <= 65536 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/u.test(source)
    ? source : undefined;
}

// 공간 전체의 driving이나 마지막으로 사용한 탭만으로 작업 중이라고 판단하지 않는다.
function workingActors(spaces: unknown): Map<string, string> {
  const actors = new Map<string, string>();
  if (!Array.isArray(spaces)) return actors;
  for (const space of spaces) {
    if (typeof space?.id !== "string" || space.driving !== true) continue;
    const actions = Array.isArray(space.activeActions) ? space.activeActions : [space.activeAction];
    const operators: { active?: unknown }[] = Array.isArray(space.activeOperators) ? space.activeOperators : [];
    for (const entry of [...operators.filter((op) => op?.active === true), ...actions]) {
      if (typeof entry?.tabId !== "string" || typeof entry.actor !== "string" || !entry.actor.trim()) continue;
      actors.set(`${space.id}\0${entry.tabId}`, entry.actor.trim());
    }
  }
  return actors;
}

function readRawTabs(tabs: readonly unknown[], previous: readonly RawBrowserTab[], server: ServerStore, revision: number, spaces?: unknown): readonly RawBrowserTab[] {
  const actors = workingActors(spaces);
  const list: RawBrowserTab[] = [];
  const previousById = new Map(previous.map((tab) => [tab.id, tab]));
  for (const raw of tabs) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as { id?: unknown; documentId?: unknown; loading?: unknown; spaceId?: unknown; title?: unknown; alias?: unknown; url?: unknown; displayNumber?: unknown; favicon?: unknown };
    if (typeof t.id !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/u.test(t.id) || typeof t.spaceId !== "string") continue;
    const favicon = typeof t.favicon === "string" ? t.favicon : null;
    const old = previousById.get(t.id);
    const tab = {
      id: t.id,
      actor: actors.get(`${t.spaceId}\0${t.id}`),
      ...(t.loading === false && typeof t.documentId === "string" && t.documentId ? { documentId: t.documentId } : {}),
      spaceId: t.spaceId,
      title: typeof t.title === "string" ? t.title : "",
      ...(isDesktopBrowserTabAlias(t.alias) && t.alias ? { alias: t.alias } : {}),
      url: typeof t.url === "string" ? t.url : "",
      ...(typeof t.displayNumber === "number" && Number.isSafeInteger(t.displayNumber) && t.displayNumber >= 1 ? { displayNumber: t.displayNumber } : {}),
      favicon,
    };
    if (old && old.actor === tab.actor && old.spaceId === tab.spaceId && old.documentId === tab.documentId && old.favicon === favicon && old.url === tab.url && old.title === tab.title && old.alias === tab.alias && old.displayNumber === tab.displayNumber) {
      list.push(old);
    } else {
      const faviconUrl = old && old.favicon === favicon ? old.faviconUrl : tabFavicon(server, t.id, favicon, revision);
      list.push({ ...tab, faviconUrl });
    }
  }
  return list.length === previous.length && list.every((tab, i) => tab === previous[i]) ? previous : list;
}

function readHandoffs(
  spaces: unknown,
  rawTabs: readonly RawBrowserTab[],
  activeTabId: unknown,
  registry: StableTabNumberRegistry,
): readonly BrowserHandoffItem[] {
  if (!Array.isArray(spaces)) return EMPTY_HANDOFFS;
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

function readSpaceLabels(spaces: unknown): ReadonlyMap<string, string> | null {
  if (!Array.isArray(spaces)) return null;
  const labels = new Map<string, string>();
  for (const raw of spaces) {
    if (!raw || typeof raw !== "object") continue;
    const space = raw as { id?: unknown; label?: unknown };
    if (typeof space.id !== "string") continue;
    labels.set(space.id, typeof space.label === "string" ? space.label : "");
  }
  return labels;
}

function sameReturnCue(a: BrowserHandoffReturnCue | null, b: BrowserHandoffReturnCue | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.kind !== b.kind) return false;
  if (a.helpedSpaceId !== b.helpedSpaceId || a.helpedTabId !== b.helpedTabId) return false;
  if (a.kind === "close" && b.kind === "close") return true;
  if (a.kind === "tab" && b.kind === "tab") {
    return a.tabId === b.tabId
      && a.spaceId === b.spaceId
      && a.spaceLabel === b.spaceLabel
      && a.title === b.title
      && a.url === b.url;
  }
  return false;
}

function isSurfaceCurrentlyOpen(surface: PageSurface): boolean {
  const pages = getScreenSlots()?.pages ?? null;
  if (pages === null) return false;
  const presentation = pages.presentation(surface).get();
  if (presentation === "detached") return true;
  if (presentation === "attached") return isBrowserColumnOpen(surface);
  return false;
}

function isSurfaceOpenOrOpening(surface: PageSurface): boolean {
  const pages = getScreenSlots()?.pages ?? null;
  if (pages === null) return false;
  const presentation = pages.presentation(surface).get();
  return presentation === "detached" || isBrowserColumnOpen(surface);
}

interface BrowserMetaFrame {
  readonly available?: unknown;
  readonly browserId?: unknown;
  readonly driving?: unknown;
  readonly tabs?: unknown;
  readonly spaces?: unknown;
  readonly activeTabId?: unknown;
}

function createServerBrowserSurfaceStore(server: ServerStore): ServerBrowserSurfaceStore {
  const surface = createBrowserPageSurface(server.id, BROWSER_DEFAULT_SURFACE_ID);
  const paneSurface: DesktopBrowserSurface = { id: surface.surfaceId, browserId: BROWSER_GLOBAL_ID, mode: "pane" };
  const windowSurface: DesktopBrowserSurface = { id: surface.surfaceId, browserId: BROWSER_GLOBAL_ID, mode: "window" };
  const listeners = new Set<() => void>();
  const tabNumberRegistry = createStableTabNumberRegistry();

  let driving = false;
  let activeTabId: string | null = null;
  let handoffs: readonly BrowserHandoffItem[] = EMPTY_HANDOFFS;
  let tabs = EMPTY_TABS;
  let tabsReady = false;
  let duplicateTabNumbers: ReadonlyMap<string, number> = EMPTY_DUPLICATE_TAB_NUMBERS;
  let spaceLabels: ReadonlyMap<string, string> = new Map();
  let pendingHandoffVisit: PendingHandoffVisit | null = null;
  let handoffReturnCue: BrowserHandoffReturnCue | null = null;
  let hasMetaFrame = false;
  let started = false;
  let disposed = false;
  let fetchGeneration = 0;
  let unsubscribeSse: (() => void) | null = null;
  let unsubscribeActive: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let unsubscribeReconnect: (() => void) | null = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const applyMeta = (frame: BrowserMetaFrame) => {
    hasMetaFrame = true;
    const prevTabs = tabs;
    const nextTabs = Array.isArray(frame.tabs) ? readRawTabs(frame.tabs, tabs, server, fetchGeneration, frame.spaces) : prevTabs;
    // 최초 조회·재연결·Desktop 연결 대기와 실제로 비어 있는 목록을 구별한다.
    const nextReady = frame.available === true && server.connection.status.get() === "open"
      && Array.isArray(frame.tabs) && nextTabs.length === frame.tabs.length;
    const nextDuplicateTabNumbers = nextTabs === prevTabs
      ? duplicateTabNumbers
      : resolveDuplicateTabNumbers(rawTabsForDisambiguation(nextTabs), tabNumberRegistry);
    const nextSpaceLabels = readSpaceLabels(frame.spaces) ?? spaceLabels;
    const next = {
      activeTabId: typeof frame.activeTabId === "string" ? frame.activeTabId : null,
      driving: frame.driving === true,
      handoffs: readHandoffs(frame.spaces, nextTabs, frame.activeTabId, tabNumberRegistry),
    };
    tabs = nextTabs;
    duplicateTabNumbers = nextDuplicateTabNumbers;
    spaceLabels = nextSpaceLabels;

    let nextReturnCue = handoffReturnCue;

    // 1. 대기 중인 핸드오프 방문이 반환되면(해당 스페이스가 handoffs에서 사라짐) 자동 전환 없이 복귀 단서를 승격한다.
    if (pendingHandoffVisit !== null) {
      const stillPending = next.handoffs.some((item) => item.spaceId === pendingHandoffVisit!.handoffSpaceId);
      if (!stillPending) {
        const visit = pendingHandoffVisit;
        pendingHandoffVisit = null;
        const browserStillOpen = isSurfaceOpenOrOpening(surface);
        if (!browserStillOpen) {
          nextReturnCue = null;
        } else if (visit.previous.kind === "close") {
          nextReturnCue = {
            kind: "close",
            helpedSpaceId: visit.handoffSpaceId,
            helpedTabId: next.activeTabId ?? visit.handoffTabId,
          };
        } else {
          const previousTabTarget = visit.previous;
          const prevTab = nextTabs.find((candidate) => candidate.id === previousTabTarget.tabId);
          if (prevTab && next.activeTabId !== prevTab.id) {
            nextReturnCue = {
              kind: "tab",
              helpedSpaceId: visit.handoffSpaceId,
              helpedTabId: next.activeTabId ?? visit.handoffTabId,
              tabId: prevTab.id,
              spaceId: prevTab.spaceId,
              spaceLabel: nextSpaceLabels.get(prevTab.spaceId) ?? previousTabTarget.spaceLabel,
              title: prevTab.title || previousTabTarget.title,
              url: prevTab.url || previousTabTarget.url,
            };
          } else {
            nextReturnCue = null;
          }
        }
      }
    }

    // 2. 활성 복귀 단서는 직접 다른 탭으로 이동하거나 이전 탭이 닫히면 즉시 숨긴다.
    if (nextReturnCue !== null) {
      const helpedChanged = nextReturnCue.helpedTabId !== null
        && next.activeTabId !== null
        && next.activeTabId !== nextReturnCue.helpedTabId;
      if (helpedChanged || !isSurfaceOpenOrOpening(surface)) {
        nextReturnCue = null;
      } else if (nextReturnCue.kind === "tab") {
        const targetTabId = nextReturnCue.tabId;
        const refreshedTab = nextTabs.find((candidate) => candidate.id === targetTabId);
        if ((Array.isArray(frame.tabs) && !refreshedTab) || next.activeTabId === targetTabId) {
          nextReturnCue = null;
        } else if (refreshedTab) {
          nextReturnCue = {
            ...nextReturnCue,
            spaceId: refreshedTab.spaceId,
            spaceLabel: nextSpaceLabels.get(refreshedTab.spaceId) ?? nextReturnCue.spaceLabel,
            title: refreshedTab.title || nextReturnCue.title,
            url: refreshedTab.url || nextReturnCue.url,
          };
        }
      }
    }

    const changed = tabsReady !== nextReady
      || tabs !== prevTabs
      || next.activeTabId !== activeTabId
      || next.driving !== driving
      || !sameHandoffs(next.handoffs, handoffs)
      || !sameReturnCue(nextReturnCue, handoffReturnCue);
    if (!changed) return;
    tabsReady = nextReady;
    activeTabId = next.activeTabId;
    driving = next.driving;
    handoffs = next.handoffs;
    handoffReturnCue = nextReturnCue;
    notify();
  };

  const receive = (payload: unknown) => {
    if (disposed || getActiveServer()?.id !== server.id) return;
    const frame = payload as BrowserMetaFrame | null;
    if (!frame || frame.browserId !== BROWSER_GLOBAL_ID) return;
    fetchGeneration += 1;
    applyMeta(frame);
  };

  const refreshState = (initialOnly: boolean) => {
    if (disposed || server.connection.status.get() !== "open") return;
    const generation = ++fetchGeneration;
    void server.request(`${endpoint}/state`).then(async (response) => {
      if (disposed || generation !== fetchGeneration || !response.ok) return;
      if (initialOnly && hasMetaFrame) return;
      const body = await response.json() as BrowserMetaFrame;
      if (disposed || generation !== fetchGeneration || (body.browserId !== undefined && body.browserId !== BROWSER_GLOBAL_ID)) return;
      applyMeta(body);
    }).catch(() => undefined);
  };

  const store: ServerBrowserSurfaceStore = {
    surface,
    paneSurface,
    windowSurface,
    get activeTabId() { return activeTabId; },
    get tabs() { return tabs; },
    get tabsReady() { return tabsReady; },
    get duplicateTabNumbers() { return duplicateTabNumbers; },
    get driving() { return driving; },
    set driving(value: boolean) { driving = value; },
    get handoffs() { return handoffs; },
    set handoffs(value: readonly BrowserHandoffItem[]) { handoffs = value; },
    get handoffReturnCue() { return handoffReturnCue; },
    listeners,
    recordHandoffOpen(spaceId: string, tabId?: string) {
      if (!spaceId) return;
      // 같은 핸드오프에서 요청 탭 열기를 반복 호출해도 최초 이전 배치·탭을 덮어쓰지 않는다.
      if (pendingHandoffVisit?.handoffSpaceId === spaceId) {
        if (tabId && pendingHandoffVisit.handoffTabId !== tabId) {
          pendingHandoffVisit = { ...pendingHandoffVisit, handoffTabId: tabId };
        }
        return;
      }
      const wasOpen = isSurfaceCurrentlyOpen(surface);
      if (!wasOpen) {
        pendingHandoffVisit = {
          handoffSpaceId: spaceId,
          handoffTabId: tabId ?? null,
          previous: { kind: "close" },
        };
      } else {
        const previousTab = activeTabId !== null
          ? tabs.find((candidate) => candidate.id === activeTabId) ?? null
          : null;
        if (previousTab && (previousTab.spaceId !== spaceId || previousTab.id !== tabId)) {
          pendingHandoffVisit = {
            handoffSpaceId: spaceId,
            handoffTabId: tabId ?? null,
            previous: {
              kind: "tab",
              tabId: previousTab.id,
              spaceId: previousTab.spaceId,
              spaceLabel: spaceLabels.get(previousTab.spaceId) ?? "",
              title: previousTab.title,
              url: previousTab.url,
            },
          };
        } else {
          pendingHandoffVisit = null;
        }
      }
      if (handoffReturnCue !== null) {
        handoffReturnCue = null;
        notify();
      }
    },
    clearHandoffReturn(reason) {
      if (reason === "surface-closed" || reason === "reset") {
        pendingHandoffVisit = null;
      }
      if (handoffReturnCue === null) return;
      handoffReturnCue = null;
      notify();
    },
    ensureStarted() {
      if (started || disposed) return;
      started = true;
      unsubscribeSse = subscribeConsoleChannel(BROWSER_STATE_EVENT, receive);
      const invalidateTabs = () => {
        fetchGeneration += 1;
        if (!tabsReady) return;
        tabsReady = false;
        notify();
      };
      unsubscribeStatus = server.connection.status.subscribe(() => {
        if (server.connection.status.get() !== "open") invalidateTabs();
      });
      unsubscribeActive = subscribeActiveServer((active) => {
        if (active !== server) invalidateTabs();
      }, { immediate: false });
      // 비활성 중 놓친 브라우저 상태를 재연결·전환 단일 신호로 다시 읽는다.
      unsubscribeReconnect = subscribeConsoleReconnect(() => {
        if (disposed || getActiveServer()?.id !== server.id) return;
        refreshState(false);
      });
      refreshState(true);
    },
    dispose() {
      disposed = true;
      fetchGeneration += 1;
      unsubscribeActive?.();
      unsubscribeStatus?.();
      unsubscribeSse?.();
      unsubscribeSse = null;
      unsubscribeReconnect?.();
      unsubscribeReconnect = null;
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

function useServerBrowserMeta<T>(select: (store: ServerBrowserSurfaceStore) => T, fallback: T, active = true): T {
  const current = surfaceBuckets.useActive();
  const store = active ? current : null;

  const subscribeMeta = React.useCallback(
    (listener: () => void) => {
      if (store === null) return NOOP_UNSUBSCRIBE;
      store.ensureStarted();
      store.listeners.add(listener);
      return () => { store.listeners.delete(listener); };
    },
    [store],
  );

  const getSnapshot = React.useCallback(
    () => (store === null ? fallback : select(store)),
    [store, select, fallback],
  );

  return React.useSyncExternalStore(subscribeMeta, getSnapshot, () => fallback);
}

const selectActiveTabId = (store: ServerBrowserSurfaceStore) => store.activeTabId;
const selectTabsReady = (store: ServerBrowserSurfaceStore) => store.tabsReady;
const selectTabs = (store: ServerBrowserSurfaceStore) => store.tabs;
const selectDuplicateTabNumbers = (store: ServerBrowserSurfaceStore) => store.duplicateTabNumbers;

function tabDomain(url: string): string {
  try {
    const page = new URL(url);
    return page.protocol === "http:" || page.protocol === "https:" ? page.hostname : "";
  } catch { return ""; }
}

/** 순서·활성 탭과 무관하게 현재 사령관의 캡처 문서만 고른다. */
function matchesSource(tab: RawBrowserTab, source: CapturedTab): boolean {
  return tab.id === source.tabId && tab.spaceId === source.spaceId && !!tab.documentId && tab.documentId === source.documentId;
}

export function useScreenshotTab(source: CapturedTab, commodoreId: string): string | null {
  const tabs = useServerBrowserMeta(selectTabs, EMPTY_TABS);
  const server = getActiveServer();
  const status = useOptionalSlotValue(server?.connection.status ?? null, null);
  if (status !== "open" || server?.id !== source.connectionId || source.spaceId !== commodoreBrowserSpaceId(commodoreId)) return null;
  const tab = tabs.find((item) => matchesSource(item, source));
  return tab ? browserTabTitle(tab, tabDomain(tab.url)) : null;
}

/** 이벤트가 늦거나 요청 도중 탭이 바뀐 경우에도 양쪽에서 같은 문서를 확인해야 한다. */
export async function confirmScreenshotTab(source: CapturedTab, commodoreId: string): Promise<boolean> {
  const server = getActiveServer();
  if (!server || server.id !== source.connectionId || source.spaceId !== commodoreBrowserSpaceId(commodoreId)) return false;
  try {
    const response = await server.request(endpoint + "/state", { cache: "no-store" });
    if (!response.ok) return false;
    const state = await response.json() as BrowserMetaFrame;
    if (state.browserId !== BROWSER_GLOBAL_ID || !state.available || !Array.isArray(state.tabs)) return false;
    return getActiveServer() === server && server.connection.status.get() === "open"
      && readRawTabs(state.tabs, EMPTY_TABS, server, 0).some((tab) => matchesSource(tab, source))
      && surfaceBuckets.current()?.tabs.some((tab) => matchesSource(tab, source)) === true;
  } catch {
    return false;
  }
}

function browserTabTitle(tab: RawBrowserTab, domain: string): string {
  const title = tab.title.trim();
  return (title === tab.url.trim() ? "" : title) || domain;
}

export interface CommodoreBrowserTab {
  readonly actor?: string;
  readonly documentId?: string;
  readonly alias?: string;
  readonly id: string;
  readonly title: string;
  readonly domain: string;
  readonly active: boolean;
  readonly disambiguator?: number;
  readonly faviconUrl?: string;
}

/** 대화의 소유 스페이스만 투영한다. 표시 탭을 제외한 순서는 서버의 탭 레일 순서다. */
export function useCommodoreBrowserTabs(commodoreId: string | null, untitled: string): readonly CommodoreBrowserTab[] | null {
  const ready = useServerBrowserMeta(selectTabsReady, false, Boolean(commodoreId));
  const tabs = useServerBrowserMeta(selectTabs, EMPTY_TABS, Boolean(commodoreId));
  const activeTabId = useServerBrowserMeta(selectActiveTabId, null, Boolean(commodoreId));
  const duplicateNumbers = useServerBrowserMeta(selectDuplicateTabNumbers, EMPTY_DUPLICATE_TAB_NUMBERS, Boolean(commodoreId));
  return React.useMemo(() => {
    if (!commodoreId || !ready) return null;
    const spaceId = commodoreId === DESKTOP_BROWSER_DEFAULT_SPACE_ID
      ? DESKTOP_BROWSER_DEFAULT_SPACE_ID
      : commodoreBrowserSpaceId(commodoreId);
    const result: CommodoreBrowserTab[] = [];
    for (const tab of tabs) {
      if (tab.spaceId !== spaceId) continue;
      const domain = tabDomain(tab.url);
      const disambiguator = duplicateNumbers.get(tab.id);
      const active = tab.id === activeTabId;
      const item: CommodoreBrowserTab = {
        id: tab.id,
        title: browserTabTitle(tab, domain) || untitled,
        ...(tab.actor ? { actor: tab.actor } : {}),
        ...(tab.documentId ? { documentId: tab.documentId } : {}),
        ...(tab.alias ? { alias: tab.alias } : {}),
        domain,
        active,
        ...(disambiguator !== undefined ? { disambiguator } : {}),
        ...(tab.faviconUrl ? { faviconUrl: tab.faviconUrl } : {}),
      };
      if (active) result.unshift(item);
      else result.push(item);
    }
    return result;
  }, [ready, tabs, activeTabId, duplicateNumbers, commodoreId, untitled]);
}

/** 사람의 선택과 실제 칸의 표시가 모두 확인돼야 채팅의 미리보기를 감춘다. */
export function useDockedBrowserTabId(): string | null {
  const surface = useBrowserSurface();
  const activeTabId = useServerBrowserMeta(selectActiveTabId, null);
  return surface?.mode === "pane" ? activeTabId : null;
}

const selectDriving = (store: ServerBrowserSurfaceStore): boolean => store.driving;
const selectHandoffs = (store: ServerBrowserSurfaceStore): readonly BrowserHandoffItem[] => store.handoffs;
const selectHandoffReturnCue = (store: ServerBrowserSurfaceStore): BrowserHandoffReturnCue | null => store.handoffReturnCue;

/** 지금 열려 있는 표면(`PageSlot.presentation` 투영). `pages === null`이거나 닫혀 있으면 null. */
export function useBrowserSurface(): DesktopBrowserSurface | null {
  const pages = useOptionalScreenSlots()?.pages ?? null;
  const activeStore = surfaceBuckets.useActive();
  const store = pages !== null ? activeStore : null;

  const presentation = usePagePresentation(pages, store?.surface ?? null);
  const columnOpen = useBrowserColumnOpen(store?.surface ?? null);
  if (pages === null || store === null) return null;
  if (presentation === "attached") return columnOpen ? store.paneSurface : null;
  if (presentation === "detached") return store.windowSurface;
  return null;
}

/** 에이전트가 이 Console 의 브라우저를 쓰고 있는가 — 사이드바 버튼의 aurora 신호. */
export function useBrowserDriving(): boolean {
  return useServerBrowserMeta(selectDriving, false);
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

/** C2: 타 사령관 핸드오프 반환 직후 원래 탭(또는 대화만 보기) 복귀 단서. 브라우저 표면이 닫히면 자동으로 비운다. */
export function useBrowserHandoffReturnCue(): BrowserHandoffReturnCue | null {
  const cue = useServerBrowserMeta(selectHandoffReturnCue, null);
  const surface = useBrowserSurface();
  const wasSurfaceOpenRef = React.useRef(surface !== null);

  React.useEffect(() => {
    if (surface !== null) {
      wasSurfaceOpenRef.current = true;
      return;
    }
    if (wasSurfaceOpenRef.current) {
      wasSurfaceOpenRef.current = false;
      surfaceBuckets.current()?.clearHandoffReturn("surface-closed");
    }
  }, [surface]);

  return cue;
}

async function openBrowserTabInternal(spaceId: string, tabId?: string): Promise<void> {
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

/** 지정한 스페이스와 탭으로 플릿 브라우저 칸을 연다. */
export async function openBrowserTab(spaceId: string, tabId?: string): Promise<void> {
  surfaceBuckets.current()?.clearHandoffReturn("manual-nav");
  await openBrowserTabInternal(spaceId, tabId);
}

/** C1/C2: 핸드오프를 요청한 스페이스·탭을 즉시 열되, 열기 전 표시하던 탭·닫힘 배치를 기억한다. */
export function openBrowserHandoffTab(spaceId: string, tabId?: string): Promise<void> {
  const store = surfaceBuckets.current();
  store?.ensureStarted();
  store?.recordHandoffOpen(spaceId, tabId);
  return openBrowserTabInternal(spaceId, tabId);
}

/** C2: 기억한 이전 탭 또는 대화만 보기 배치로 돌아가고 단서를 비운다. */
export async function executeBrowserHandoffReturn(): Promise<void> {
  const store = surfaceBuckets.current();
  const cue = store?.handoffReturnCue ?? null;
  if (!cue) return;
  store?.clearHandoffReturn("executed");
  if (cue.kind === "close") {
    closeBrowserSurface();
    return;
  }
  await openBrowserTabInternal(cue.spaceId, cue.tabId);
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
  if (presentation === "attached" && isBrowserColumnOpen(surface)) return;
  setBrowserColumnOpen(surface, true);
}

export function closeBrowserSurface(): void {
  const pages = getScreenSlots()?.pages ?? null;
  const surface = resolveActiveBrowserPageSurface();
  if (pages === null || surface === null) return;
  surfaceBuckets.current()?.clearHandoffReturn("surface-closed");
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
  const presentation = pages.presentation(surface).get();
  if (presentation === "none" && isBrowserColumnOpen(surface)) {
    setBrowserColumnOpen(surface, false);
    return;
  }
  if (presentation === "attached" && !isBrowserColumnOpen(surface)) {
    setBrowserColumnOpen(surface, true);
    return;
  }
  triggerBrowserSurfaceAction(pages, surface, {
    openColumn: () => setBrowserColumnOpen(surface, true),
    closeColumn: () => setBrowserColumnOpen(surface, false),
  });
}

/**
 * 좌측 사이드바나 명령 팔레트(⌘K)에서 사령관·지휘관을 골랐을 때 플릿 브라우저를 그 사령관 스페이스로 옮긴다.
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

/** 사령관과 열기는 항상 새 탭을 만든다. 기본 스페이스에서만 기존 빈 탭을 재사용한다. */
export async function openBrowserLink(url: string, commodoreId?: string): Promise<void> {
  const server = getActiveServer();
  if (server === null || (commodoreId !== undefined && !COMMODORE_UUID.test(commodoreId))) return;
  openBrowserPane();
  try {
    // 사람이 만든 탭은 서버가 바로 선택하고 Desktop은 그 탭의 스페이스를 따라간다.
    const spaceId = commodoreId === undefined ? DESKTOP_BROWSER_DEFAULT_SPACE_ID : commodoreBrowserSpaceId(commodoreId);
    let blankTabId: string | undefined;
    if (spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID) {
      const stateResponse = await server.request(`${endpoint}/state`);
      const state = stateResponse.ok ? await stateResponse.json() as { activeTabId?: string | null; tabs?: { id: string; url: string; spaceId: string }[] } : null;
      const active = state?.tabs?.find((tab) => tab.id === state.activeTabId);
      if (active?.url === "about:blank" && active.spaceId === spaceId) blankTabId = active.id;
    }
    await server.request(`${endpoint}/${blankTabId ? "navigate" : "tabs"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(blankTabId ? { url, tabId: blankTabId } : { action: "create", url, spaceId }),
    });
  } catch { /* 열리지 않은 링크는 다음 시도에서 다시 연다 */ }
}
