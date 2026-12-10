import { useSyncExternalStore } from "react";
import type { CommodoreBoardObjective } from "../../objectives/shared/commodore-board-client.js";
import { subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { isRunningObjective } from "./board.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import { subscribeCommodorePruned } from "./commodore-state.js";

/**
 * 사령관별 목표 패널 UI 상태 — 열림 여부(사용자 토글), 좁은 창 드로어 열림, 펼친 목표 행, 하이라이트,
 * 그리고 목표별 읽음 기준선(`readWatermark`, 마지막으로 읽은 transcript `seq`)을 세션 수명 동안 보관한다.
 * 서버 전환·사령관 삭제 시 자동으로 비워져 다른 사령관/서버의 상태가 누출되지 않는다.
 */

export const OBJECTIVE_PANEL_SIDEBAR_COMPACT_PX = 1140;
export const OBJECTIVE_PANEL_DRAWER_PX = 900;

export interface ObjectivePanelHighlight {
  readonly objectiveId: string;
  readonly nonce: number;
}

export interface CommodoreObjectivePanelSnapshot {
  /** 사용자가 명시적으로 토글한 열림 여부. `null`이면 진행 중 지휘관 세션 유무에 따른 기본값을 쓴다. */
  readonly userOpen: boolean | null;
  /** `<900px` 드로어 모드에서의 열림 여부. */
  readonly drawerOpen: boolean;
  /** 현재 인라인 아코디언으로 펼쳐진 목표 id. */
  readonly expandedObjectiveId: string | null;
  /** 메인 알림·상호 링크 점프 직후 잠깐 강조할 목표. */
  readonly highlight: ObjectivePanelHighlight | null;
  /** 목표 id → 읽음 처리된 최대 `seq`. */
  readonly readWatermarks: ReadonlyMap<string, number>;
}

const EMPTY_WATERMARKS: ReadonlyMap<string, number> = new Map();

const EMPTY_SNAPSHOT: CommodoreObjectivePanelSnapshot = {
  userOpen: null,
  drawerOpen: false,
  expandedObjectiveId: null,
  highlight: null,
  readWatermarks: EMPTY_WATERMARKS,
};

const snapshots = new Map<string, CommodoreObjectivePanelSnapshot>();
const listeners = new Set<() => void>();
let highlightNonce = 0;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function updateSnapshot(
  commodoreId: string,
  updater: (current: CommodoreObjectivePanelSnapshot) => CommodoreObjectivePanelSnapshot,
): void {
  const current = snapshots.get(commodoreId) ?? EMPTY_SNAPSHOT;
  const next = updater(current);
  if (next === current) return;
  snapshots.set(commodoreId, next);
  emit();
}

function pruneCommodore(commodoreId: string): boolean {
  return snapshots.delete(commodoreId);
}

subscribeCommodorePruned((commodoreId) => {
  if (pruneCommodore(commodoreId)) emit();
});

subscribeCommodoreLifecycle((event) => {
  if (event.op !== "removed") return;
  let changed = pruneCommodore(event.commodoreId);
  for (const theaterId of event.theaterIds) {
    if (pruneCommodore(theaterId)) changed = true;
  }
  if (changed) emit();
});

subscribeActiveServer((_store, reason) => {
  if (reason === "switch" && snapshots.size > 0) {
    snapshots.clear();
    emit();
  }
}, { immediate: false });

registerConnectionSwitchReset("commodore:objective-panel", () => {
  if (snapshots.size === 0) return;
  snapshots.clear();
  emit();
});

/** 진행 중 지휘관 세션 판정 — `commodore-context-rail.tsx`와 동일한 조건을 공유한다. */
export function hasActiveCommanderSession(objectives: readonly CommodoreBoardObjective[]): boolean {
  return objectives.some(
    (objective) => objective.removed === null && objective.done === null && (objective.commenced || isRunningObjective(objective)),
  );
}

export function subscribeObjectivePanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  if (!commodoreId) return EMPTY_SNAPSHOT;
  return snapshots.get(commodoreId) ?? EMPTY_SNAPSHOT;
}

export function useObjectivePanelState(commodoreId: string | null): CommodoreObjectivePanelSnapshot {
  return useSyncExternalStore(
    subscribeObjectivePanel,
    () => readObjectivePanelState(commodoreId),
    () => EMPTY_SNAPSHOT,
  );
}

/** 도킹 모드(`>= 900px`)에서 목표 패널이 열려 있어야 하는가. */
export function isObjectivePanelDockedOpen(
  commodoreId: string | null,
  hasActiveSession: boolean,
): boolean {
  if (!commodoreId) return false;
  const state = readObjectivePanelState(commodoreId);
  return state.userOpen ?? hasActiveSession;
}

/** 현재 뷰포트 폭을 기준으로 목표 패널이 보이는지(도킹 또는 드로어). */
export function isObjectivePanelVisible(
  commodoreId: string | null,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): boolean {
  if (!commodoreId) return false;
  const state = readObjectivePanelState(commodoreId);
  return isDrawerViewport ? state.drawerOpen : (state.userOpen ?? hasActiveSession);
}

export function toggleObjectivePanel(
  commodoreId: string,
  hasActiveSession: boolean,
  isDrawerViewport: boolean,
): void {
  updateSnapshot(commodoreId, (current) => {
    if (isDrawerViewport) {
      return { ...current, drawerOpen: !current.drawerOpen };
    }
    const open = current.userOpen ?? hasActiveSession;
    return { ...current, userOpen: !open };
  });
}

export function setObjectivePanelOpen(
  commodoreId: string,
  open: boolean,
  isDrawerViewport: boolean,
): void {
  updateSnapshot(commodoreId, (current) => {
    if (isDrawerViewport) {
      return current.drawerOpen === open ? current : { ...current, drawerOpen: open };
    }
    return current.userOpen === open ? current : { ...current, userOpen: open };
  });
}

export function closeObjectivePanelDrawer(commodoreId: string): void {
  updateSnapshot(commodoreId, (current) => (current.drawerOpen ? { ...current, drawerOpen: false } : current));
}

export function setExpandedObjective(commodoreId: string, objectiveId: string | null): void {
  updateSnapshot(commodoreId, (current) => (
    current.expandedObjectiveId === objectiveId ? current : { ...current, expandedObjectiveId: objectiveId }
  ));
}

export function markObjectiveRead(commodoreId: string, objectiveId: string, maxSeq: number): void {
  if (maxSeq <= 0) return;
  updateSnapshot(commodoreId, (current) => {
    const existing = current.readWatermarks.get(objectiveId) ?? 0;
    if (existing >= maxSeq) return current;
    const next = new Map(current.readWatermarks);
    next.set(objectiveId, maxSeq);
    return { ...current, readWatermarks: next };
  });
}

/** 메인 알림·상호 링크 클릭 시 패널을 열고 목표를 펼쳐 하이라이트·읽음 처리한다. */
export function openObjectiveInPanel(
  commodoreId: string,
  objectiveId: string,
  options: { readonly isDrawerViewport?: boolean; readonly highlight?: boolean; readonly readSeq?: number } = {},
): void {
  const { isDrawerViewport = false, highlight = true, readSeq = 0 } = options;
  updateSnapshot(commodoreId, (current) => {
    const nextWatermarks = readSeq > (current.readWatermarks.get(objectiveId) ?? 0)
      ? new Map(current.readWatermarks).set(objectiveId, readSeq)
      : current.readWatermarks;
    return {
      ...current,
      ...(isDrawerViewport ? { drawerOpen: true } : { userOpen: true }),
      expandedObjectiveId: objectiveId,
      highlight: highlight ? { objectiveId, nonce: ++highlightNonce } : current.highlight,
      readWatermarks: nextWatermarks,
    };
  });
}

export function clearObjectiveHighlight(commodoreId: string, nonce: number): void {
  updateSnapshot(commodoreId, (current) => (
    current.highlight?.nonce === nonce ? { ...current, highlight: null } : current
  ));
}

/** 테스트 격리용 초기화. */
export function resetObjectivePanelStore(): void {
  if (snapshots.size === 0) return;
  snapshots.clear();
  emit();
}
