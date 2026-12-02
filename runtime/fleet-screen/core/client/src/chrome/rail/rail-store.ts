import { useSyncExternalStore } from "react";
import { getConsoleAreaWidth } from "@fleet-console/ui/console-area";
import { createListenerSet } from "../../integration/listener-set.js";
import type { KeyValueStore, ScreenStorage } from "../../runtime/screen-storage.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getTransitionalServer, getTransitionalStorage, hasTransitionalStorage } from "../../runtime/transitional/index.js";

/* 레일은 다중 고정(pin) 스택에서 단일 독점 슬롯으로 회귀했다 — 카드에는 패널이 하나만 상주한다.
   서버별 상태(`core:rail`)는 `ServerStore.retain`과 `serverStore.storage`(`c:<id>:...`)에 분리 보관한다. */
export const RAIL_STORE_RETAIN_KEY = "core:rail";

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

interface RailBucket {
  state: RailStore;
  hydratedStorage: ScreenStorage | null;
  hydrated: boolean;
}

const INITIAL_RAIL_STATE: RailStore = {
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

const PREFS_ACTIVE_PANEL = "fleet-console.rail.activePanelId";
const LEGACY_PREFS_PINNED_PANELS = "fleet-console.rail.pinnedPanels";
// 옛 아이콘 열의 접힘 선호 — 열이 도구모음으로 옮겨 가며 퇴역했다. 남은 값은 첫 로드에 걷는다.
const LEGACY_PREFS_CHROME_EXPANDED = "fleet-console.rail.chromeExpanded";
const listeners = createListenerSet();
const personListeners = new Set<(open: boolean) => void>();

const unboundBucket: RailBucket = {
  state: INITIAL_RAIL_STATE,
  hydratedStorage: null,
  hydrated: false,
};

function getBucket(targetStore?: ServerStore | null): { readonly bucket: RailBucket; readonly server: ServerStore | null } {
  const server = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!server) return { bucket: unboundBucket, server: null };
  const bucket = server.retain<RailBucket>(
    RAIL_STORE_RETAIN_KEY,
    () => ({ state: INITIAL_RAIL_STATE, hydratedStorage: null, hydrated: false }),
    (entry) => {
      entry.state = INITIAL_RAIL_STATE;
      entry.hydratedStorage = null;
      entry.hydrated = false;
    },
  );
  return { bucket, server };
}

function railPanelScope(server: ServerStore | null): KeyValueStore {
  return server?.storage ?? getTransitionalStorage().device;
}

function ensureRailStoreHydrated(emitIfChanged: boolean, targetStore?: ServerStore | null): RailBucket {
  const { bucket, server } = getBucket(targetStore);
  if (!server && !hasTransitionalStorage()) return bucket;
  const currentStorage = hasTransitionalStorage() ? getTransitionalStorage() : null;
  if (server ? bucket.hydrated : (bucket.hydrated && bucket.hydratedStorage === currentStorage)) {
    return bucket;
  }
  bucket.hydrated = true;
  bucket.hydratedStorage = currentStorage;
  if (currentStorage) {
    currentStorage.device.set(LEGACY_PREFS_CHROME_EXPANDED, null);
  }
  const nextActive = readStoredActivePanelId(railPanelScope(server));
  if (nextActive !== bucket.state.activePanelId) {
    const nextState: RailStore = { ...bucket.state, activePanelId: nextActive };
    if (emitIfChanged) setBucketState(bucket, server, nextState);
    else bucket.state = nextState;
  }
  return bucket;
}

/** `mountScreen`이 저장소·활성 서버를 묶은 뒤 또는 서버 전환 시 호출해 저장된 레일 상태를 수화한다. */
export function hydrateRailStoreFromStorage(): void {
  ensureRailStoreHydrated(true);
}

/** 활성 서버 전환 시 새 서버의 레일 상태를 수화하고 구독자를 깨운다. */
export function notifyRailStoreActiveServerChanged(): void {
  ensureRailStoreHydrated(false);
  listeners.emit();
}

/** `mountScreen.unmount()` 시 수화 표식을 지워 다음 마운트가 새 저장소에서 다시 읽게 한다. */
export function resetRailStoreHydration(): void {
  unboundBucket.hydrated = false;
  unboundBucket.hydratedStorage = null;
  unboundBucket.state = { ...unboundBucket.state, activePanelId: null };
}

export const subscribeRailStore = listeners.subscribe;

export function reportDetailOverlayLeft(left: number | null): void {
  const { bucket, server } = getBucket();
  const next = left !== null && Number.isFinite(left) ? Math.floor(left) : null;
  if (bucket.state.detailOverlayLeft !== next) setBucketState(bucket, server, { ...bucket.state, detailOverlayLeft: next });
}

export function useDetailOverlayLeft(): number | null {
  return useRailStoreField("detailOverlayLeft");
}

export function getRailStoreSnapshot(targetStore?: ServerStore | null): RailStore {
  return ensureRailStoreHydrated(false, targetStore).state;
}

// 구독은 필드 단위다 — 스냅숏 전체를 구독하면 레일 끌기가 매 픽셀 보고하는 점유 폭 하나에도 모든 구독자가 다시 그린다.
function useRailStoreField<K extends keyof RailStore>(key: K): RailStore[K] {
  return useSyncExternalStore(subscribeRailStore, () => ensureRailStoreHydrated(false).state[key]);
}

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

export function adoptRailToolPanel(): void {
  const active = ensureRailStoreHydrated(false).state.activePanelId;
  const host = toolHost;
  if (active === null || host === null || !host.owns(active)) return;
  deactivateRailPanel();
  host.open(active);
}

/** 그 엔트리가 지금 열려 있는가 — 도구 칸이든 오른쪽 사이드바 슬롯이든 실제로 선 자리를 본다. */
export function isRailPanelOpen(id: string): boolean {
  if (toolHost?.owns(id)) return toolHost.isOpen(id);
  return ensureRailStoreHydrated(false).state.activePanelId === id;
}

/** 아이콘 클릭의 배타 전환 — 켜진 패널이면 그대로 두고, 아니면 그 패널로 교체한다. */
export function toggleRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.toggle(id); return; }
  if (ensureRailStoreHydrated(false).state.activePanelId === id) return;
  activateRailPanel(id);
  notifyPersonToggle(true);
}

/** Ensure-open(팔레트·플러그인 capability): 그 패널이 활성임을 보장한다. 절대 닫지 않는다. */
export function openRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.open(id); return; }
  activateRailPanel(id);
}

export function dismissRailPanel(id: string): void {
  if (toolHost?.owns(id)) { toolHost.close(id); return; }
  if (ensureRailStoreHydrated(false).state.activePanelId !== id) return;
  dismissActiveRailPanel();
}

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
  if (ensureRailStoreHydrated(false).state.activePanelId !== id) return;
  deactivateRailPanel();
}

// 폭 요구는 활성 패널만 말할 수 있다 — 독점 슬롯에서 화면 밖 패널의 요구는 실체가 없다.
export function requestRailPanelExtraWidth(panelId: string, px: number | null): void {
  const { bucket, server } = getBucket();
  if (bucket.state.activePanelId !== panelId) return;
  const raw = (px === null || !Number.isFinite(px)) ? 0 : px;
  const normalized = Math.max(0, Math.round(raw));
  const areaWidth = typeof window !== "undefined" ? getConsoleAreaWidth() : 0;
  const clamped = areaWidth > 0 ? Math.min(normalized, Math.max(0, areaWidth - 548)) : normalized;
  if (clamped === bucket.state.panelExtraWidth) return;
  setBucketState(bucket, server, { ...bucket.state, panelExtraWidth: clamped });
}

export function requestRailPanelSoloWidth(panelId: string, px: number | null, maxWidth: number | null): void {
  const { bucket, server } = getBucket();
  if (bucket.state.activePanelId !== panelId) return;
  const next = px !== null && Number.isFinite(px) ? Math.max(0, Math.round(px)) : null;
  if (next === bucket.state.panelSoloWidth && maxWidth === bucket.state.panelSoloMaxWidth) return;
  setBucketState(bucket, server, { ...bucket.state, panelSoloWidth: next, panelSoloMaxWidth: maxWidth });
}

export function resetRailPanelWidth(panelId: string): void {
  const { bucket, server } = getBucket();
  if (bucket.state.activePanelId !== panelId) return;
  setBucketState(bucket, server, { ...bucket.state, panelWidthReset: bucket.state.panelWidthReset + 1 });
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
  const { bucket, server } = getBucket();
  const normalized = Math.max(0, Math.round(px));
  const settledPx = settled ? normalized : bucket.state.railSettledPx;
  if (normalized === bucket.state.railOccupiedPx && settledPx === bucket.state.railSettledPx) return;
  setBucketState(bucket, server, { ...bucket.state, railOccupiedPx: normalized, railSettledPx: settledPx });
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
  return useSyncExternalStore(subscribeRailStore, () => {
    const state = ensureRailStoreHydrated(false).state;
    return follow ? state.railOccupiedPx - state.railSettledPx : 0;
  });
}

function activateRailPanel(id: string): void {
  const { bucket, server } = getBucket();
  ensureRailStoreHydrated(false, server);
  if (bucket.state.activePanelId === id) return;
  // 교체는 이전 패널의 확장 폭 요구도 함께 내린다 — 화면에 없는 요구가 아레나를 점유하면 안 된다.
  setBucketState(bucket, server, { ...bucket.state, activePanelId: id, panelExtraWidth: 0, panelSoloWidth: null, panelSoloMaxWidth: null });
  saveStoredActivePanelId(id, server);
}

function deactivateRailPanel(): void {
  const { bucket, server } = getBucket();
  ensureRailStoreHydrated(false, server);
  if (bucket.state.activePanelId === null) return;
  setBucketState(bucket, server, { ...bucket.state, activePanelId: null, panelExtraWidth: 0, panelSoloWidth: null, panelSoloMaxWidth: null });
  saveStoredActivePanelId(null, server);
}

function readStoredActivePanelId(scope: KeyValueStore): string | null {
  try {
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

function normalizeStoredPanelId(stored: string): string | null {
  if (stored === "") return null;
  if (
    stored === "diff" || stored === "history" || stored === "repository" || stored === "alerts" || stored === "codex" ||
    stored === "file-explorer" || stored === "files" || stored === "global-shell" || stored === "skills"
  ) return null;
  if (stored === "commodore-info" || stored === "commodore-routines" || stored === "conversation.members") return null;
  return stored;
}

function saveStoredActivePanelId(id: string | null, server: ServerStore | null): void {
  if (!server && !hasTransitionalStorage()) return;
  railPanelScope(server).set(PREFS_ACTIVE_PANEL, id);
}

function setBucketState(bucket: RailBucket, server: ServerStore | null, next: RailStore): void {
  bucket.state = next;
  if (getTransitionalServer() === server) listeners.emit();
}

export function reportExpandedMinWidth(px: number): void {
  const { bucket, server } = getBucket();
  const width = Number.isFinite(px) ? Math.max(0, Math.ceil(px)) : 0;
  if (bucket.state.expandedMinWidthPx !== width) setBucketState(bucket, server, { ...bucket.state, expandedMinWidthPx: width });
}

export function useExpandedMinWidth(): number {
  return useRailStoreField("expandedMinWidthPx");
}
