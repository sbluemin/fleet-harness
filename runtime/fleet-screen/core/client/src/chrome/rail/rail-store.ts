import { useSyncExternalStore } from "react";
import { createListenerSet } from "../../integration/listener-set.js";
import type { KeyValueStore, ScreenStorage } from "../../runtime/screen-storage.js";
import { getScreenStorage, hasScreenStorage } from "../../runtime/screen-runtime.js";
import { getFleetLead, subscribeFleetLead } from "../../runtime/fleet.js";
import { createServerBucket } from "../../runtime/server-bucket.js";
import type { ServerStore } from "../../runtime/server-store.js";

/* 레일은 다중 고정(pin) 스택에서 단일 독점 슬롯으로 회귀했다 — 카드에는 패널이 하나만 상주한다.
   화면의 틀이라 함대의 대표에 하나만 둔다. 다른 머신의 대화를 열어도 그대로 선다. */
export const RAIL_STORE_RETAIN_KEY = "core:rail";

interface RailStore {
  readonly activePanelId: string | null;
  /** 도구 패널 카드가 대화 화면에서 점유하는 실측 폭(px) — RightRail이 보고하고 아레나 계산이 소비한다. 끄는 동안에도 매 프레임 따라간다. */
  readonly railOccupiedPx: number;
  /** 끌기가 끝나 확정된 점유 폭(px). 끄는 동안에는 끌기 직전 값에 머문다. */
  readonly railSettledPx: number;
}

interface RailBucket {
  state: RailStore;
  hydratedStorage: ScreenStorage | null;
  hydrated: boolean;
}

const INITIAL_RAIL_STATE: RailStore = {
  activePanelId: null,
  railOccupiedPx: 0,
  railSettledPx: 0,
};

const PREFS_ACTIVE_PANEL = "fleet-console.rail.activePanelId";
const LEGACY_PREFS_PINNED_PANELS = "fleet-console.rail.pinnedPanels";
// 옛 아이콘 열의 접힘 선호 — 열이 도구모음으로 옮겨 가며 퇴역했다. 남은 값은 첫 로드에 걷는다.
const LEGACY_PREFS_CHROME_EXPANDED = "fleet-console.rail.chromeExpanded";
const listeners = createListenerSet();

const buckets = createServerBucket<RailBucket>({
  key: RAIL_STORE_RETAIN_KEY,
  create: () => ({ state: INITIAL_RAIL_STATE, hydratedStorage: null, hydrated: false }),
  dispose: (entry) => {
    entry.state = INITIAL_RAIL_STATE;
    entry.hydratedStorage = null;
    entry.hydrated = false;
  },
});

function getBucket(): { readonly bucket: RailBucket; readonly server: ServerStore | null } {
  const server = getFleetLead();
  return { server, bucket: buckets.of(server) };
}

function railPanelScope(server: ServerStore | null): KeyValueStore {
  return server?.storage ?? getScreenStorage().device;
}

function ensureRailStoreHydrated(emitIfChanged: boolean): RailBucket {
  const { bucket, server } = getBucket();
  if (!server && !hasScreenStorage()) return bucket;
  const currentStorage = hasScreenStorage() ? getScreenStorage() : null;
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
    if (emitIfChanged) setBucketState(bucket, nextState);
    else bucket.state = nextState;
  }
  return bucket;
}

/** `mountScreen`이 저장소와 함대를 묶은 뒤 불러 저장된 레일 상태를 수화한다. */
export function hydrateRailStoreFromStorage(): void {
  ensureRailStoreHydrated(true);
}

/** `mountScreen.unmount()` 시 수화 표식을 지워 다음 마운트가 새 저장소에서 다시 읽게 한다. */
export function resetRailStoreHydration(): void {
  buckets.unbound.hydrated = false;
  buckets.unbound.hydratedStorage = null;
  buckets.unbound.state = { ...buckets.unbound.state, activePanelId: null };
}

export const subscribeRailStore = listeners.subscribe;
subscribeFleetLead(listeners.emit);

export function getRailStoreSnapshot(): RailStore {
  return ensureRailStoreHydrated(false).state;
}

// 구독은 필드 단위다 — 스냅숏 전체를 구독하면 레일 끌기가 매 픽셀 보고하는 점유 폭 하나에도 모든 구독자가 다시 그린다.
function useRailStoreField<K extends keyof RailStore>(key: K): RailStore[K] {
  return useSyncExternalStore(subscribeRailStore, () => ensureRailStoreHydrated(false).state[key]);
}

/** 그 엔트리가 지금 열려 있는가. */
export function isRailPanelOpen(id: string): boolean {
  return ensureRailStoreHydrated(false).state.activePanelId === id;
}

/** 그 패널을 연다. 다른 패널이 서 있으면 교체하고, 이미 서 있으면 그대로 둔다. */
export function openRailPanel(id: string): void {
  const { bucket, server } = getBucket();
  ensureRailStoreHydrated(false);
  if (bucket.state.activePanelId === id) return;
  setBucketState(bucket, { ...bucket.state, activePanelId: id });
  saveStoredActivePanelId(id, server);
}

/** 그 패널이 서 있을 때만 닫는다. */
export function closeRailPanel(id: string): void {
  const { bucket, server } = getBucket();
  ensureRailStoreHydrated(false);
  if (bucket.state.activePanelId !== id) return;
  setBucketState(bucket, { ...bucket.state, activePanelId: null });
  saveStoredActivePanelId(null, server);
}

/** RightRail이 레이아웃 후 자기 점유 폭을 보고한다 — ObjectiveRecords 페이지의 아레나 계산 원료. 끄는 동안의 보고는 확정 폭을 옮기지 않는다. */
export function reportRailOccupiedPx(px: number, settled: boolean): void {
  const { bucket } = getBucket();
  const normalized = Math.max(0, Math.round(px));
  const settledPx = settled ? normalized : bucket.state.railSettledPx;
  if (normalized === bucket.state.railOccupiedPx && settledPx === bucket.state.railSettledPx) return;
  setBucketState(bucket, { ...bucket.state, railOccupiedPx: normalized, railSettledPx: settledPx });
}

export function useRailActivePanelId(): string | null {
  return useRailStoreField("activePanelId");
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
  if (
    stored === "commodore-info" || stored === "commodore-routines" || stored === "conversation.members" ||
    stored === "taskforce-overview" || stored === "taskforce-actions" || stored === "taskforce-members"
  ) return null;
  return stored;
}

function saveStoredActivePanelId(id: string | null, server: ServerStore | null): void {
  if (!server && !hasScreenStorage()) return;
  railPanelScope(server).set(PREFS_ACTIVE_PANEL, id);
}

function setBucketState(bucket: RailBucket, next: RailStore): void {
  bucket.state = next;
  listeners.emit();
}
