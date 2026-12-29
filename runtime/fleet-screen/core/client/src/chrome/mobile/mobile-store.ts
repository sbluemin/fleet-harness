import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { useSyncExternalStore, type ReactNode } from "react";

import type { MobileConfirmSpec } from "../../../../../features/workbench/shared/mobile.js";
import type { MobileBarAction, MobileBarMenuItem } from "../../../../../features/workbench/shared/pane.js";

import type { ConversationPillTakeover } from "../../../../../features/workbench/shared/conversation-pill.js";
import { createListenerSet } from "../../integration/listener-set.js";
import { createServerBucket } from "../../runtime/server-bucket.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { releaseTopOverlayHistory } from "./mobile-overlay-history.js";

/**
 * 모바일 셸의 클라이언트 상태(`core:mobile-nav`, 서버별 `ServerStore.retain` 분리).
 *
 * - 서버별 보존: `destination`, `mobileListTheater`, `returnDestination`, `pendingConversationTab`, `activeTool`, `objectiveRecordMenus`.
 * - 일시 크롬(전환 시 닫음): `sheetStack`, 상단 막대 소유권(`bar`/`liveBar`).
 */

export const MOBILE_NAV_RETAIN_KEY = "core:mobile-nav";

const { emit, subscribe } = createListenerSet();

/** 모바일 대화 목록의 Theater 필터 — 사령관 + Theater 쌍으로만 기억한다. 데스크톱 동작·Objective 수명과 무관하며 영속화하지 않는다. */
export interface MobileListTheater { readonly commodoreId: string; readonly theaterId: string }

// ── /objectives 안의 목적지 ──────────────────────────────────────────────

export type MobileDestination =
  | { readonly kind: "home" }
  | { readonly kind: "admiral" }
  | { readonly kind: "taskforce"; readonly id: string; readonly showMembers?: boolean }
  | { readonly kind: "info"; readonly tab?: string; readonly returnTo?: MobileDestination }
  | { readonly kind: "attention" }
  | { readonly kind: "command-board"; readonly commodoreId?: string }
  | { readonly kind: "archive" }
  | { readonly kind: "search"; readonly scope?: "archive" }
  | { readonly kind: "plugins" }
  | { readonly kind: "plugin"; readonly entryId: string; readonly fromTaskforce?: string; readonly params?: Readonly<Record<string, string>> };

export type MobileTool = { readonly kind: "rail"; readonly id: string } | { readonly kind: "surface"; readonly instanceId: string };

interface MobileNavBucket {
  destination: MobileDestination;
  mobileListTheater: MobileListTheater | null;
  returnDestination: MobileDestination | null;
  settingsReturnSearch: string | null;
  pendingConversationTab: { readonly objectiveId: string; readonly tab: string } | null;
  activeTool: MobileTool | null;
  moreSelection: string | null;
  readonly objectiveRecordMenus: Map<string, readonly MobileBarMenuItem[]>;
}

const DEST_PARAM = "dest";

export function readDestinationFromUrl(): MobileDestination {
  if (typeof window === "undefined") return { kind: "home" };
  const raw = new URLSearchParams(window.location.search).get(DEST_PARAM);
  if (raw === "search:archive") return { kind: "search", scope: "archive" };
  if (raw === "command-board") return { kind: "command-board" };
  if (raw !== null && raw.startsWith("command-board:") && raw.length > 14) return { kind: "command-board", commodoreId: raw.slice(14) };
  if (raw === "admiral" || raw === "attention" || raw === "archive" || raw === "search" || raw === "plugins" || raw === "info") return { kind: raw };
  if (raw !== null && raw.startsWith("info:") && raw.length > 5) return { kind: "info", tab: raw.slice(5) };
  if (raw !== null && raw.startsWith("taskforce:") && raw.length > 10) return { kind: "taskforce", id: raw.slice(10) };
  if (raw !== null && raw.startsWith("plugin:") && raw.length > 7) {
    const [entryId = "", query] = splitOnce(raw.slice(7), "?");
    const params = query === undefined ? {} : Object.fromEntries(new URLSearchParams(query));
    if (entryId) return Object.keys(params).length > 0 ? { kind: "plugin", entryId, params } : { kind: "plugin", entryId };
  }
  return { kind: "home" };
}

function initialListTheaterForDestination(dest: MobileDestination): MobileListTheater | null {
  if (dest.kind === "plugin" && dest.params?.theaterId && typeof dest.params.commodoreId === "string") {
    return { commodoreId: dest.params.commodoreId, theaterId: dest.params.theaterId };
  }
  return null;
}

function createMobileNavBucket(fromUrl: boolean): MobileNavBucket {
  const destination: MobileDestination = fromUrl ? readDestinationFromUrl() : { kind: "home" };
  return {
    destination,
    mobileListTheater: initialListTheaterForDestination(destination),
    returnDestination: null,
    settingsReturnSearch: null,
    pendingConversationTab: null,
    activeTool: null,
    moreSelection: null,
    objectiveRecordMenus: new Map(),
  };
}

let consumedInitialUrl = false;
const buckets = createServerBucket<MobileNavBucket>({
  key: MOBILE_NAV_RETAIN_KEY,
  create: (store) => {
    if (store === null) return createMobileNavBucket(true);
    const useUrl = !consumedInitialUrl;
    consumedInitialUrl = true;
    return createMobileNavBucket(useUrl);
  },
  dispose: (bucket) => {
    bucket.destination = { kind: "home" };
    bucket.mobileListTheater = null;
    bucket.returnDestination = null;
    bucket.settingsReturnSearch = null;
    bucket.pendingConversationTab = null;
    bucket.activeTool = null;
    bucket.moreSelection = null;
    bucket.objectiveRecordMenus.clear();
  },
});

function getBucket(targetStore?: ServerStore | null): MobileNavBucket {
  return buckets.current(targetStore);
}

/** 활성 서버 전환 시 일시 하단 시트 스택을 닫고 새 서버의 모바일 목적지·필터를 구독자에게 반영한다. */
export function notifyMobileStoreActiveServerChanged(): void {
  sheetStack = [];
  const nextDest = getBucket().destination;
  writeDestinationToUrl(nextDest);
  emit();
}

/** `mountScreen.unmount()` 시 다음 마운트가 URL 목적지를 다시 읽을 수 있게 표식을 초기화한다. */
export function resetMobileStoreSession(): void {
  consumedInitialUrl = false;
  sheetStack = [];
  bar = null;
  liveBar = null;
  mobileSplitWidth = null;
}

// ── 2분할 좌측 폭 (프레임 밖 호스트 예: TaskForce가 공유) ─────────────────

let mobileSplitWidth: number | null = null;

export function getMobileSplitWidth(): number | null {
  return mobileSplitWidth;
}

export function useMobileSplitWidth(): number | null {
  return useSyncExternalStore(subscribe, () => mobileSplitWidth);
}

export function setMobileSplitWidth(width: number | null): void {
  if (mobileSplitWidth === width) return;
  mobileSplitWidth = width;
  emit();
}

// ── 더보기 2분할 선택 항목 (서버별 유지) ───────────────────────────────────

export function getMobileMoreSelection(targetStore?: ServerStore | null): string | null {
  return getBucket(targetStore).moreSelection;
}

export function useMobileMoreSelection(): string | null {
  return useSyncExternalStore(subscribe, () => getBucket().moreSelection);
}

export function setMobileMoreSelection(key: string | null): void {
  const bucket = getBucket();
  if (bucket.moreSelection === key) return;
  bucket.moreSelection = key;
  emit();
}

export function getMobileListTheater(targetStore?: ServerStore | null): MobileListTheater | null {
  return getBucket(targetStore).mobileListTheater;
}

export function setMobileListTheater(filter: MobileListTheater | null): void {
  const bucket = getBucket();
  if (bucket.mobileListTheater?.commodoreId === filter?.commodoreId && bucket.mobileListTheater?.theaterId === filter?.theaterId) return;
  bucket.mobileListTheater = filter;
  emit();
}

export function subscribeMobileState(listener: () => void): () => void { return subscribe(listener); }

export function syncMobileDestinationUrl(): void { writeDestinationToUrl(getBucket().destination); }

function splitOnce(value: string, separator: string): [string, string | undefined] {
  const index = value.indexOf(separator);
  return index < 0 ? [value, undefined] : [value.slice(0, index), value.slice(index + 1)];
}

/** 목적지 params의 주소 꼬리 — 키 순서를 고정해 같은 params가 같은 주소가 되게 한다. */
function paramsSuffix(params: Readonly<Record<string, string>> | undefined): string {
  if (!params) return "";
  const query = new URLSearchParams(Object.entries(params).sort(([left], [right]) => left.localeCompare(right))).toString();
  return query ? `?${query}` : "";
}

function writeDestinationToUrl(next: MobileDestination): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const value = next.kind === "home" ? null
    : next.kind === "taskforce" ? `taskforce:${next.id}`
    : next.kind === "command-board" ? (next.commodoreId ? `command-board:${next.commodoreId}` : "command-board")
    : next.kind === "plugin" ? `plugin:${next.entryId}${paramsSuffix(next.params)}`
    : next.kind === "search" && next.scope === "archive" ? "search:archive"
    : next.kind === "info" && next.tab !== undefined ? `info:${next.tab}` : next.kind;
  const clearObjective = (next.kind === "admiral" || (next.kind === "plugin" && next.entryId === "commodore")) && url.searchParams.has("op");
  if (url.searchParams.get(DEST_PARAM) === value && !clearObjective) return;
  if (value === null) url.searchParams.delete(DEST_PARAM);
  else url.searchParams.set(DEST_PARAM, value);
  if (clearObjective) url.searchParams.delete("op");
  window.history.replaceState(window.history.state, "", url);
  if (clearObjective) window.dispatchEvent(new Event("popstate"));
}

export function useMobileDestination(): MobileDestination {
  return useSyncExternalStore(subscribe, () => getBucket().destination);
}

export function getMobileDestination(targetStore?: ServerStore | null): MobileDestination {
  return getBucket(targetStore).destination;
}

/** 사령관/지휘관 목록에서 연 Objective이 뒤로갈 때 돌아갈 문맥. 홈에서 직접 열면 비워 홈으로 돌아간다. */
export function setMobileReturnDestination(next: MobileDestination | null): void {
  getBucket().returnDestination = next;
}

export function consumeMobileReturnDestination(): MobileDestination | null {
  const bucket = getBucket();
  const value = bucket.returnDestination;
  bucket.returnDestination = null;
  return value;
}

/** `/settings` 진입 직전의 `/objectives` 쿼리(`?dest=`·`?op=`)를 서버별로 기억해 설정을 닫을 때 원위치로 돌아간다. */
export function setMobileSettingsReturn(search: string | null): void {
  getBucket().settingsReturnSearch = search;
}

export function consumeMobileSettingsReturn(): string | null {
  const bucket = getBucket();
  const value = bucket.settingsReturnSearch;
  bucket.settingsReturnSearch = null;
  return value;
}

/** 멤버 명단에서 연 개인 대화에만 붙는 일시적인 복귀 주소다. URL에는 싣지 않는다. */
export function taskforceMemberReturn(destination: MobileDestination): MobileDestination | null {
  return destination.kind === "plugin" && destination.entryId === "commodore" && destination.fromTaskforce
    ? { kind: "taskforce", id: destination.fromTaskforce, showMembers: true }
    : null;
}

export function setMobileDestination(next: MobileDestination): void {
  const bucket = getBucket();
  const destination = bucket.destination;
  // 같은 사령관의 페인이 params를 정리해도 명단 복귀 주소는 보존한다.
  if (destination.kind === "plugin" && destination.fromTaskforce && next.kind === "plugin"
    && next.entryId === "commodore" && next.params?.commodoreId === destination.params?.commodoreId && !next.fromTaskforce) {
    next = { ...next, fromTaskforce: destination.fromTaskforce };
  }
  if (destination.kind === next.kind && (destination as { entryId?: string }).entryId === (next as { entryId?: string }).entryId && (destination as { scope?: string }).scope === (next as { scope?: string }).scope
    && (destination as { tab?: string }).tab === (next as { tab?: string }).tab
    && (destination as { commodoreId?: string }).commodoreId === (next as { commodoreId?: string }).commodoreId
    && (destination as { id?: string }).id === (next as { id?: string }).id
    && paramsSuffix((destination as { params?: Readonly<Record<string, string>> }).params) === paramsSuffix((next as { params?: Readonly<Record<string, string>> }).params)) { writeDestinationToUrl(next); return; }
  if (next.kind === "info") {
    // 방에서 상세로 직행한 경우에만 복귀 주소를 정보 화면에 옮긴다. 탭 이동에는 유지하고, 원장 선택 등으로 나가면 함께 버린다.
    // 세션(home) 위에서 연 정보는 세션으로 돌아가야 하므로 세션 자체의 복귀 주소를 건드리지 않는다.
    const fromRoom = destination.kind === "taskforce" || (destination.kind === "plugin" && destination.entryId === "commodore");
    const returnTo = destination.kind === "info" ? destination.returnTo : fromRoom ? consumeMobileReturnDestination() : null;
    if (returnTo) next = { ...next, returnTo };
  }
  bucket.destination = next;
  if (next.kind === "plugin" && next.params?.theaterId) {
    bucket.mobileListTheater = typeof next.params.commodoreId === "string"
      ? { commodoreId: next.params.commodoreId, theaterId: next.params.theaterId }
      : null;
  }
  writeDestinationToUrl(next);
  emit();
}

export function openMobilePluginDestination(
  entryId: string,
  theaterId: string | null,
  commodoreId: string | null,
): void {
  if (entryId === "commodore") {
    setMobileDestination({ kind: "plugin", entryId, ...(commodoreId ? { params: { commodoreId } } : {}) });
    return;
  }
  const effectiveCommodoreId = theaterId === null ? null : commodoreId;
  setMobileDestination({
    kind: "plugin",
    entryId,
    ...(theaterId === null ? {} : { params: { theaterId, ...(effectiveCommodoreId ? { commodoreId: effectiveCommodoreId } : {}) } }),
  });
}

export function conversationTabId(entryId: string): string {
  return `entry:${entryId}`;
}

export function requestMobileConversationTab(objectiveId: string, tab: string): void {
  getBucket().pendingConversationTab = { objectiveId, tab };
}

export function takeMobileConversationDestination(objectiveId: string): MobileDestination {
  const bucket = getBucket();
  const pending = bucket.pendingConversationTab;
  bucket.pendingConversationTab = null;
  return pending?.objectiveId === objectiveId ? { kind: "info", tab: pending.tab } : { kind: "home" };
}

// ── 도구 시트(목적지가 아닌 레일 엔트리·확대 표면) ────────────────────────

let destinationEntryIds: ReadonlySet<string> = new Set();

export function useMobileTool(): MobileTool | null {
  return useSyncExternalStore(subscribe, () => getBucket().activeTool);
}

export interface MobileRailToolContext {
  readonly theaterId: string | null;
  readonly commodoreId: string | null;
}

export function setMobileTool(next: Extract<MobileTool, { readonly kind: "rail" }>, context: MobileRailToolContext): void;
export function setMobileTool(next: Extract<MobileTool, { readonly kind: "surface" }> | null): void;
export function setMobileTool(next: MobileTool | null, context?: MobileRailToolContext): void {
  const bucket = getBucket();
  if (next?.kind === "rail" && destinationEntryIds.has(next.id)) {
    bucket.activeTool = null;
    if (!(bucket.destination.kind === "plugin" && bucket.destination.entryId === next.id)) {
      openMobilePluginDestination(next.id, context?.theaterId ?? null, context?.commodoreId ?? null);
    }
    emit();
    return;
  }
  if (next?.kind === "surface" && bucket.destination.kind === "plugin") {
    bucket.activeTool = null;
    emit();
    return;
  }
  bucket.activeTool = next;
  if (next !== null) setMobileDestination({ kind: "plugins" });
  emit();
}

export function registerMobileDestinationEntries(ids: ReadonlySet<string>): void {
  if (ids.size === destinationEntryIds.size && [...ids].every((id) => destinationEntryIds.has(id))) return;
  destinationEntryIds = ids;
}

// ── 하단 시트 (일시 크롬 — 서버 전환 시 닫음) ──────────────────────────────

export type MobileSheetKind =
  | { readonly kind: "drawer" }
  | { readonly kind: "theater" }
  | { readonly kind: "folder" }
  | { readonly kind: "create" }
  | { readonly kind: "console" }
  | { readonly kind: "connect-fleet" }
  | { readonly kind: "custom"; readonly render: (close: () => void) => ReactNode; readonly onBack?: () => void }
  | { readonly kind: "confirm"; readonly spec: MobileConfirmSpec; readonly resolve: (confirmed: boolean) => void }
  | { readonly kind: "rename"; readonly objectiveId: string };

let sheetStack: readonly MobileSheetKind[] = [];

export function useMobileSheetStack(): readonly MobileSheetKind[] {
  return useSyncExternalStore(subscribe, () => sheetStack);
}
export function getMobileSheetStack(): readonly MobileSheetKind[] { return sheetStack; }
export function pushMobileSheet(sheet: MobileSheetKind): void {
  sheetStack = [...sheetStack, sheet];
  emit();
}
export function popMobileSheet(): void {
  if (sheetStack.length === 0) return;
  sheetStack = sheetStack.slice(0, -1);
  emit();
}
export function closeMobileSheets(): void {
  if (sheetStack.length === 0) return;
  sheetStack = [];
  emit();
}

/**
 * 시트를 닫고 다음 일을 한다 — 시트가 쌓아 둔 history 항목이 걷힌 뒤(popstate)에 한다. 걷히기 전에 하면 그 일이 쓰는 history가 걷히는
 * 항목과 뒤엉킨다: 목적지는 `?dest=`가 걷히는 항목에 쓰여 새로고침이 목록으로 돌아가고, 새 작업 시트는 자기 항목이 걷기에 밀려 표식 없이
 * 열려 브라우저 뒤로가 시트를 닫지 않고 페이지를 떠난다. 걷을 항목이 없으면 popstate가 없으니 짧은 시간 뒤에 한다.
 */
export function runAfterSheetRelease(action: () => void): void {
  closeMobileSheets();
  // 걷을 오버레이 history 항목이 없으면 popstate를 기다리지 않고 즉시 실행한다(400ms 대기 제거).
  if (typeof window === "undefined" || !releaseTopOverlayHistory()) {
    action();
    return;
  }
  const run = () => { window.removeEventListener("popstate", run); window.clearTimeout(timer); action(); };
  const timer = window.setTimeout(run, 150);
  window.addEventListener("popstate", run);
}

// ── 상단 막대 ────────────────────────────────────────────────────────────

export interface MobileBarState {
  readonly variant: "centered" | "conversation" | "portrait";
  readonly pill?: { readonly key: string; readonly label: string; readonly node: ReactNode; readonly onPress: () => void; readonly takeover?: ConversationPillTakeover | null };
  readonly portrait?: { readonly key: string; readonly label: string; readonly avatar: ReactNode; readonly section?: string | null; readonly toneKey?: string | null; readonly unread?: boolean; readonly compactLandscape?: boolean; readonly onPress: () => void };
  readonly title: string;
  readonly objectiveMode?: ExecutionMode | undefined;
  readonly subtitle?: string;
  readonly leading: "back" | "menu";
  readonly onBack?: () => void;
  readonly hidden?: boolean;
  readonly round?: boolean;
  readonly surface?: "glass";
  readonly actions?: readonly MobileBarAction[];
  readonly menu?: { readonly label: string; readonly caption?: string; readonly items: readonly MobileBarMenuItem[] };
}

interface BarSlot { readonly owner: symbol; readonly state: MobileBarState }
let bar: BarSlot | null = null;
let liveBar: MobileBarState | null = null;

export function getLiveMobileBar(): MobileBarState | null { return liveBar; }

export function useMobileBar(): MobileBarState | null {
  return useSyncExternalStore(subscribe, () => bar?.state ?? null);
}

function barSignature(state: MobileBarState): string {
  return JSON.stringify({
    v: state.variant, p: state.pill?.key, pr: state.portrait?.key, prl: state.portrait?.label, pru: state.portrait?.unread === true, prcl: state.portrait?.compactLandscape === true, t: state.title, mode: state.objectiveMode, s: state.subtitle, l: state.leading, b: state.onBack !== undefined, h: state.hidden === true, r: state.round === true, sf: state.surface ?? null,
    a: state.actions?.map((action) => [action.id, action.label, action.pressed]),
    m: state.menu ? [state.menu.label, state.menu.caption, state.menu.items.map((item) => [item.id, item.label, item.destructive, item.disabled, item.checked])] : null,
  });
}

export function claimMobileBar(owner: symbol, state: MobileBarState): void {
  liveBar = state;
  if (bar?.owner === owner && barSignature(bar.state) === barSignature(state)) return;
  bar = { owner, state };
  emit();
}

export function releaseMobileBar(owner: symbol): void {
  if (bar?.owner !== owner) return;
  bar = null;
  liveBar = null;
  emit();
}

const EMPTY_ITEMS: readonly MobileBarMenuItem[] = [];
export function useMobileObjectiveMenu(objectiveId: string): readonly MobileBarMenuItem[] {
  return useSyncExternalStore(subscribe, () => getBucket().objectiveRecordMenus.get(objectiveId) ?? EMPTY_ITEMS);
}
export function setMobileObjectiveMenu(objectiveId: string, items: readonly MobileBarMenuItem[]): void {
  const menus = getBucket().objectiveRecordMenus;
  if (items.length === 0) menus.delete(objectiveId);
  else menus.set(objectiveId, items);
  emit();
}
