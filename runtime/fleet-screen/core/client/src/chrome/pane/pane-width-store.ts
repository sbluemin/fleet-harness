import { useSyncExternalStore } from "react";
import { createListenerSet } from "../../integration/listener-set.js";
import { getTransitionalStorage } from "../../runtime/transitional/index.js";

/**
 * 페인 열의 폭 — 표면이 소유한다.
 *
 * `DeviceStorage`는 키 열거(`.length`/`.key`)가 없으므로 페인 id가 처음 읽힐 때
 * `ScreenStorage.device`에서 지연 조회해 메모리에 캐시한다.
 */

const PREFS_PREFIX = "fleet-console.pane.width.";

const { emit: notify, subscribe } = createListenerSet();
let widths: Readonly<Record<string, number>> = Object.create(null) as Record<string, number>;
const loadedPaneIds = new Set<string>();

function emit(next: Readonly<Record<string, number>>): void {
  widths = next;
  notify();
}

function getSnapshot(): Readonly<Record<string, number>> {
  return widths;
}

export function getStoredPaneWidth(paneId: string): number | undefined {
  if (widths[paneId] !== undefined) return widths[paneId];
  if (loadedPaneIds.has(paneId)) return undefined;
  loadedPaneIds.add(paneId);
  const raw = getTransitionalStorage().device.get(PREFS_PREFIX + paneId);
  const value = raw === null ? Number.NaN : Number(raw);
  if (Number.isFinite(value) && value > 0) {
    const rounded = Math.round(value);
    widths = { ...widths, [paneId]: rounded };
    return rounded;
  }
  return undefined;
}

/**
 * 폭을 기억한다. 드래그 중에도 매 프레임 부르므로 값이 같으면 아무것도 하지 않는다 —
 * 같은 값으로 emit하면 표면 전체가 프레임마다 다시 그려진다.
 */
export function setPaneWidth(paneId: string, width: number): void {
  const next = Math.max(0, Math.round(width));
  loadedPaneIds.add(paneId);
  if (widths[paneId] === next) return;
  emit({ ...widths, [paneId]: next });
  getTransitionalStorage().device.set(PREFS_PREFIX + paneId, String(next));
}

export function clearPaneWidth(paneId: string): void {
  loadedPaneIds.add(paneId);
  if (widths[paneId] === undefined) return;
  const next = { ...widths };
  delete next[paneId];
  emit(next);
  getTransitionalStorage().device.set(PREFS_PREFIX + paneId, null);
}

export function usePaneWidths(): Readonly<Record<string, number>> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** `mountScreen` 마운트·언마운트 및 테스트에서 메모리 폭 캐시를 비워 새 저장소에서 다시 읽게 한다. */
export function resetPaneWidthCache(): void {
  widths = Object.create(null) as Record<string, number>;
  loadedPaneIds.clear();
}

/** 테스트 전용 — 모듈 스코프 상태를 초기화한다. */
export function __resetPaneWidthsForTests(): void {
  resetPaneWidthCache();
}
