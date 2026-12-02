import { useSyncExternalStore } from "react";
import { getConsoleAreaWidth } from "@fleet-console/ui/console-area";
import { createListenerSet } from "../../integration/listener-set.js";
import type { ScreenStorage } from "../../runtime/screen-storage.js";
import { getTransitionalServer, getTransitionalStorage, hasTransitionalStorage } from "../../runtime/transitional/index.js";

/* 레일은 다중 고정(pin) 스택에서 단일 독점 슬롯으로 회귀했다 — 카드에는 패널이 하나만 상주한다.
   - activePanelId: 카드에 상주하는 유일한 패널. localStorage에 영속.
   - 아이콘 클릭은 배타 전환이다: 켜진 패널을 다시 눌러도 열린 채로 두고, 다른 패널을 누르면 교체된다.
   - push/overlay 이원의 퇴역과 아레나 인셋 승계는 스택 시절 그대로다 — 열린 패널 폭이
     아레나에서 항상 제외된다. */
interface RailStore {
  readonly activePanelId: string | null;
  /** 활성 패널의 확장 폭 요구(px) — 독점 슬롯이라 요구도 하나다. 패널 교체·닫힘에 0으로 리셋. */
  readonly panelExtraWidth: number;
  /** detail이 떠난 동안 유지할 primary 열 폭. 카드의 분할 폭 기억과는 별개다. */
  readonly panelSoloWidth: number | null;
  readonly panelSoloMaxWidth: number | null;
  readonly panelWidthReset: number;
  /** 도구 패널 카드가 대화 화면에서 점유하는 실측 폭(px) — RightRail이 보고하고 아레나 계산이 소비한다. 끄는 동안에도 매 프레임 따라간다. */
  readonly railOccupiedPx: number;
  /** 끌기가 끝나 확정된 점유 폭(px). 끄는 동안에는 끌기 직전 값에 머문다. */
  readonly railSettledPx: number;
  readonly expandedMinWidthPx: number;
  /** 문서 오버레이의 화면상 왼쪽 경계. 격자는 유지하고 확대 페인의 조작부만 피한다. */
  readonly detailOverlayLeft: number | null;
}

const PREFS_ACTIVE_PANEL = "fleet-console.rail.activePanelId";
const LEGACY_PREFS_PINNED_PANELS = "fleet-console.rail.pinnedPanels";
// 옛 아이콘 열의 접힘 선호 — 열이 도구모음으로 옮겨 가며 퇴역했다. 남은 값은 첫 로드에 걷는다.
const LEGACY_PREFS_CHROME_EXPANDED = "fleet-console.rail.chromeExpanded";
const listeners = createListenerSet();
const personListeners = new Set<(open: boolean) => void>();
let store: RailStore = {
  activePanelId: null,
  panelExtraWidth: 0,
  panelSoloWidth: null,
  panelSoloMaxWidth: null,
  panelWidthReset: 0,
  railOccupiedPx: 0,
  railSettledPx: 0,
  expandedMinWidthPx: 0,
  detailOverlayLeft: null,
};
let hydratedStorage: ScreenStorage | null = null;
let hydratedServerId: string | null = null;

function ensureRailStoreHydrated(emitIfChanged: boolean): void {
  if (!hasTransitionalStorage()) return;
  const currentStorage = getTransitionalStorage();
  const currentServerId = getTransitionalServer()?.id ?? null;
  if (hydratedStorage === currentStorage && hydratedServerId === currentServerId) return;
  hydratedStorage = currentStorage;
  hydratedServerId = currentServerId;
  currentStorage.device.set(LEGACY_PREFS_CHROME_EXPANDED, null);
  const nextActive = readStoredActivePanelId();
  if (nextActive !== store.activePanelId) {
    const nextStore: RailStore = { ...store, activePanelId: nextActive };
    if (emitIfChanged) setStore(nextStore);
    else store = nextStore;
  }
}

/** `mountScreen`이 저장소·활성 서버를 묶은 뒤 또는 서버 전환 시 호출해 저장된 레일 상태를 수화한다. */
export function hydrateRailStoreFromStorage(): void {
  ensureRailStoreHydrated(true);
}

/** `mountScreen.unmount()` 시 수화 표식을 지워 다음 마운트가 새 저장소에서 다시 읽게 한다. */
export function resetRailStoreHydration(): void {
  hydratedStorage = null;
  hydratedServerId = null;
  store = { ...store, activePanelId: null };
}

export const subscribeRailStore = listeners.subscribe;

export function reportDetailOverlayLeft(left: number | null): void {
  const next = left !== null && Number.isFinite(left) ? Math.floor(left) : null;
  if (store.detailOverlayLeft !== next) setStore({ ...store, detailOverlayLeft: next });
}

export function useDetailOverlayLeft(): number | null {
  return useRailStoreField("detailOverlayLeft");
}

export function getRailStoreSnapshot(): RailStore {
  ensureRailStoreHydrated(false);
  return store;
}

// 구독은 필드 단위다 — 스냅숏 전체를 구독하면 레일 끌기가 매 픽셀 보고하는 점유 폭 하나에도 모든 구독자가 다시 그린다.
function useRailStoreField<K extends keyof RailStore>(key: K): RailStore[K] {
  return useSyncExternalStore(subscribeRailStore, () => {
    ensureRailStoreHydrated(false);
    return store[key];
  });
}

/**
 * 레일 엔트리 가운데 **도구**(대화 옆에서 쓰는 것)를 대신 여는 호스트 — 데스크톱 대화 칸의 도구 작업대다.
 * 묶여 있는 동안 그 호스트가 `owns`라고 답한 엔트리는 오른쪽 사이드바 슬롯이 아니라 지금 대화의 도구 칸으로 열리고 닫힌다.
 * 오른쪽 사이드바 자체(대상의 탭·설정)는 그대로 이 슬롯의 몫이다. 폰 배치처럼 호스트가 없으면 지금처럼 슬롯이 연다.
 */
export interface RailToolHost {
  readonly owns: (id: string) => boolean;
  readonly open: (id: string) => void;
  readonly toggle: (id: string) => void;
  readonly close: (id: string) => void;
  readonly isOpen: (id: string) => boolean;
}

let toolHost: RailToolHost | null = null;

/** 도구 호스트를 묶는다. 돌려준 함수로 푼다. */
export function bindRailToolHost(next: RailToolHost): () => void {
  toolHost = next;
  return () => { if (toolHost === next) toolHost = null; };
}

/**
 * 슬롯에 도구가 남아 있으면 호스트로 옮긴다 — 호스트가 없던 동안(첫 로드의 기억, 폰 배치, 다른 화면) 슬롯에 선 도구다. 호스트가
 * 도구 목록을 새로 알게 될 때마다 부른다(플러그인은 늦게 선다).
 */
export function adoptRailToolPanel(): void {
  const active = store.activePanelId;
  const host = toolHost;
  if (active === null || host === null || !host.owns(active)) return;
  deactivateRailPanel();
  host.open(active);
}

/** 그 엔트리가 지금 열려 있는가 — 도구 칸이든 오른쪽 사이드바 슬롯이든 실제로 선 자리를 본다. */
export function isRailPanelOpen(id: string): boolean {
  if (toolHost?.owns(id)) return toolHost.isOpen(id);
  return store.activePanelId === id;
}

/** 아이콘 클릭의 배타 전환 — 켜진 패널이면 그대로 두고, 아니면 그 패널로 교체한다. */
export function toggleRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.toggle(id); return; }
  if (store.activePanelId === id) return;
  activateRailPanel(id);
  notifyPersonToggle(true);
}

/** Ensure-open(팔레트·플러그인 capability): 그 패널이 활성임을 보장한다. 절대 닫지 않는다. */
export function openRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.open(id); return; }
  activateRailPanel(id);
}

/**
 * 사람이 오른쪽 사이드바를 닫는다(닫기 단추·머리 pill·바깥 누름) — 닫힘은 `closeRailPanel` 과 같고, 닫힌 뒤
 * `subscribeRailPanelPersonToggle` 구독자에게 알린다. 대화 전환 cleanup·플러그인 capability 같은 호스트의 닫힘은 `closeRailPanel` 이라 알리지 않는다.
 */
export function dismissRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.close(id); return; }
  if (store.activePanelId !== id) return;
  dismissActiveRailPanel();
}

/**
 * 사람이 고른 패널을 연다(머리 pill·아이콘·팔레트·탭 클릭·특정 칸으로 가는 링크) — 열림은 `openRailPanel` 과 같고, 열린 뒤
 * `subscribeRailPanelPersonToggle` 구독자에게 알린다. 대화·Theater 가 서며 기본 탭을 여는 자동 열림은 `openRailPanel` 이라 알리지 않는다.
 */
export function presentRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.open(id); return; }
  activateRailPanel(id);
  notifyPersonToggle(true);
}

/** 사람이 오른쪽 사이드바를 열거나(`presentRailPanel`·아이콘) 닫을 때만(`dismissRailPanel`) 부른다. 돌려준 함수로 푼다. */
export function subscribeRailPanelPersonToggle(listener: (open: boolean) => void): () => void {
  personListeners.add(listener);
  return () => { personListeners.delete(listener); };
}

function notifyPersonToggle(open: boolean): void {
  for (const listener of [...personListeners]) listener(open);
}

function dismissActiveRailPanel(): void {
  deactivateRailPanel();
  notifyPersonToggle(false);
}

export function closeRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.close(id); return; }
  if (store.activePanelId !== id) return;
  deactivateRailPanel();
}

// 폭 요구는 활성 패널만 말할 수 있다 — 독점 슬롯에서 화면 밖 패널의 요구는 실체가 없다.
export function requestRailPanelExtraWidth(panelId: string, px: number | null): void {
  if (store.activePanelId !== panelId) return;
  const raw = (px === null || !Number.isFinite(px)) ? 0 : px;
  const normalized = Math.max(0, Math.round(raw));
  const areaWidth = typeof window !== "undefined" ? getConsoleAreaWidth() : 0;
  const clamped = areaWidth > 0 ? Math.min(normalized, Math.max(0, areaWidth - 548)) : normalized;
  if (clamped === store.panelExtraWidth) return;
  setStore({ ...store, panelExtraWidth: clamped });
}

export function requestRailPanelSoloWidth(panelId: string, px: number | null, maxWidth: number | null): void {
  if (store.activePanelId !== panelId) return;
  const next = px !== null && Number.isFinite(px) ? Math.max(0, Math.round(px)) : null;
  if (next === store.panelSoloWidth && maxWidth === store.panelSoloMaxWidth) return;
  setStore({ ...store, panelSoloWidth: next, panelSoloMaxWidth: maxWidth });
}

export function resetRailPanelWidth(panelId: string): void {
  if (store.activePanelId !== panelId) return;
  setStore({ ...store, panelWidthReset: store.panelWidthReset + 1 });
}

export function useRailPanelWidthReset(): number {
  return useRailStoreField("panelWidthReset");
}

export function useRailPanelSoloMaxWidth(): number | null {
  return useRailStoreField("panelSoloMaxWidth");
}

export function useRailPanelSoloWidth(): number | null {
  return useRailStoreField("panelSoloWidth");
}

/** RightRail이 레이아웃 후 자기 점유 폭을 보고한다 — ObjectiveRecords 페이지의 아레나 계산 원료. 끄는 동안의 보고는 확정 폭을 옮기지 않는다. */
export function reportRailOccupiedPx(px: number, settled: boolean): void {
  const normalized = Math.max(0, Math.round(px));
  const settledPx = settled ? normalized : store.railSettledPx;
  if (normalized === store.railOccupiedPx && settledPx === store.railSettledPx) return;
  setStore({ ...store, railOccupiedPx: normalized, railSettledPx: settledPx });
}

export function useRailActivePanelId(): string | null {
  return useRailStoreField("activePanelId");
}

export function useRailPanelExtraWidth(): number {
  return useRailStoreField("panelExtraWidth");
}

/** 확정된 점유 폭 — 끄는 동안 다시 그리지 않아도 되는 구독자(페이지 배치)의 값이다. */
export function useRailSettledPx(): number {
  return useRailStoreField("railSettledPx");
}

/** 끄는 중인 폭이 확정 폭에서 벗어난 양. `follow`가 꺼져 있으면 0에 머물러 끌기가 구독자를 다시 그리지 않는다. */
export function useRailDragDeltaPx(follow: boolean): number {
  return useSyncExternalStore(subscribeRailStore, () => (follow ? store.railOccupiedPx - store.railSettledPx : 0));
}

function activateRailPanel(id: string): void {
  ensureRailStoreHydrated(false);
  if (store.activePanelId === id) return;
  // 교체는 이전 패널의 확장 폭 요구도 함께 내린다 — 화면에 없는 요구가 아레나를 점유하면 안 된다.
  setStore({ ...store, activePanelId: id, panelExtraWidth: 0, panelSoloWidth: null, panelSoloMaxWidth: null });
  saveStoredActivePanelId(id);
}

function deactivateRailPanel(): void {
  ensureRailStoreHydrated(false);
  if (store.activePanelId === null) return;
  setStore({ ...store, activePanelId: null, panelExtraWidth: 0, panelSoloWidth: null, panelSoloMaxWidth: null });
  saveStoredActivePanelId(null);
}

function railPanelScope() {
  return getTransitionalServer()?.storage ?? getTransitionalStorage().device;
}

function readStoredActivePanelId(): string | null {
  try {
    const scope = railPanelScope();
    const stored = scope.get(PREFS_ACTIVE_PANEL);
    if (stored !== null) {
      // 스택 키가 남아 있으면 함께 걷는다 — 활성 키가 지워진 뒤 옛 스택이 되살아나면 안 된다.
      scope.set(LEGACY_PREFS_PINNED_PANELS, null);
      const active = normalizeStoredPanelId(stored);
      // 퇴역 id는 같은 키에 살아 있다. 정규화만 하고 다시 쓰지 않으면
      // 매 로드가 유령 키를 되살린다(출시본 1회성 승격).
      if (active !== stored) scope.set(PREFS_ACTIVE_PANEL, active);
      return active;
    }
    // 스택 시절의 기억을 독점 슬롯으로 승격한다 — 첫 고정(최상단 섹션)이 살아남는다(1회성 마이그레이션).
    const raw = scope.get(LEGACY_PREFS_PINNED_PANELS);
    if (raw === null) return null;
    let active: string | null = null;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const first = parsed.find((id): id is string => typeof id === "string" && id !== "");
      active = first === undefined ? null : normalizeStoredPanelId(first);
    }
    scope.set(PREFS_ACTIVE_PANEL, active);
    scope.set(LEGACY_PREFS_PINNED_PANELS, null);
    return active;
  } catch { return null; }
}

/* 단일 활성 슬롯 1기 시절 값 정규화 — diff/history·repository·alerts·codex와 #2343·#2035에서 걷은
   Files·Repository·Shell·Skills 진입점(file-explorer·files·global-shell·skills)은 퇴역했다.
   스택 시절 값은 현대 id라 그대로 통과한다. */
function normalizeStoredPanelId(stored: string): string | null {
  if (stored === "") return null;
  if (
    stored === "diff" || stored === "history" || stored === "repository" || stored === "alerts" || stored === "codex" ||
    stored === "file-explorer" || stored === "files" || stored === "global-shell" || stored === "skills"
  ) return null;
  // 사령관·지휘관 우측 사이드바 탭(정보·활동·구성원)은 퇴역했다.
  if (stored === "commodore-info" || stored === "commodore-routines" || stored === "conversation.members") return null;
  return stored;
}

function saveStoredActivePanelId(id: string | null): void {
  railPanelScope().set(PREFS_ACTIVE_PANEL, id);
}

function setStore(next: RailStore): void {
  store = next;
  listeners.emit();
}

export function reportExpandedMinWidth(px: number): void {
  const width = Number.isFinite(px) ? Math.max(0, Math.ceil(px)) : 0;
  if (store.expandedMinWidthPx !== width) setStore({ ...store, expandedMinWidthPx: width });
}

export function useExpandedMinWidth(): number {
  return useRailStoreField("expandedMinWidthPx");
}
