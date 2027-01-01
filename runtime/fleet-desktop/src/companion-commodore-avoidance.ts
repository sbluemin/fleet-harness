import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionSavedPosition, CompanionWorkArea } from "../bridge/companion.js";

/**
 * 꺼낸 사령관·단체방이 콘솔 창과 바탕화면 플로우 팝업을 가리지 않도록
 * 같은 모니터의 겹침 영역과 처음 꺼낼 때의 빈자리를 계산한다.
 */

const CONSOLE_MOVE_THROTTLE_MS = 50;
const FLOW_RATIO = 1160 / 680;
const FLOW_DEFAULT_WIDTH = 1440;
const FLOW_REST_X = 48;
const FLOW_REST_Y = 36;
const INITIAL_SLOT_PADDING_PX = 40;
/** 기본 오른쪽 자리가 콘솔 창에 가려졌을 때 처음 꺼내는 캐릭터가 우선 살피는 왼쪽 빈자리 후보. */
const FALLBACK_LEFT_SLOTS: readonly CompanionSavedPosition[] = [0.085, 0.22].flatMap((xRatio) =>
  [0.74, 0.61, 0.48, 0.35, 0.22].map((yRatio) => ({ xRatio, yRatio })),
);

export interface ConsoleObstacleWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized?(): boolean;
  getBounds(): CompanionBounds;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export function sameOptionalBounds(a: CompanionBounds | null, b: CompanionBounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** 화면 좌표 사각형과 오버레이 작업 영역의 교집합을 작업 영역 기준 좌표로 돌려준다. 다른 모니터면 null이다. */
export function intersectWorkAreaBounds(bounds: CompanionBounds, workArea: CompanionWorkArea): CompanionBounds | null {
  const left = Math.max(workArea.x, Math.round(bounds.x));
  const top = Math.max(workArea.y, Math.round(bounds.y));
  const right = Math.min(workArea.x + workArea.width, Math.round(bounds.x + bounds.width));
  const bottom = Math.min(workArea.y + workArea.height, Math.round(bounds.y + bounds.height));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { x: left - workArea.x, y: top - workArea.y, width, height };
}

/** 같은 모니터에 실제로 보이는 콘솔 창이 덮는 자리(작업 영역 기준 DIP). */
export function resolveConsoleObstacle(
  consoleWin: ConsoleObstacleWindowLike | null | undefined,
  workArea: CompanionWorkArea,
  state: {
    readonly talkForm: string;
    readonly mainWindowVisible: boolean;
    readonly mainWindowMinimized: boolean;
    readonly quitting: boolean;
  },
): CompanionBounds | null {
  if (state.quitting || state.talkForm !== "chat" || !state.mainWindowVisible || state.mainWindowMinimized) {
    return null;
  }
  if (!consoleWin || consoleWin.isDestroyed()) return null;
  if (!consoleWin.isVisible() || consoleWin.isMinimized?.() === true) return null;
  return intersectWorkAreaBounds(consoleWin.getBounds(), workArea);
}

/** 플로우 팝업이 처음 크기를 알리기 전에 쓰는 기본 카드 자리(`desktop-flow-popup.tsx`의 `fitFlow`와 같다). */
export function estimateDefaultFlowObstacle(workArea: CompanionWorkArea): CompanionBounds {
  const room = Math.min(workArea.width - FLOW_REST_X * 2, (workArea.height - FLOW_REST_Y * 2) * FLOW_RATIO);
  const width = Math.max(1, Math.min(workArea.width, Math.round(Math.min(FLOW_DEFAULT_WIDTH, room))));
  const height = Math.max(1, Math.min(workArea.height, Math.round(width / FLOW_RATIO)));
  return {
    x: Math.max(0, Math.round((workArea.width - width) / 2)),
    y: Math.max(0, Math.round((workArea.height - height) / 2)),
    width,
    height,
  };
}

/** 바탕화면 플로우 팝업이 덮는 자리(작업 영역 기준 DIP). */
export function resolveFlowObstacle(
  flowPopup: boolean,
  reportedBounds: CompanionBounds | null,
  workArea: CompanionWorkArea,
): CompanionBounds | null {
  if (!flowPopup) return null;
  if (!reportedBounds) return estimateDefaultFlowObstacle(workArea);
  const left = Math.max(0, Math.round(reportedBounds.x));
  const top = Math.max(0, Math.round(reportedBounds.y));
  const right = Math.min(workArea.width, Math.round(reportedBounds.x + reportedBounds.width));
  const bottom = Math.min(workArea.height, Math.round(reportedBounds.y + reportedBounds.height));
  if (right <= left || bottom <= top) return estimateDefaultFlowObstacle(workArea);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function isSlotCoveredByObstacle(
  slot: CompanionSavedPosition,
  workArea: CompanionWorkArea,
  obstacle: CompanionBounds | null,
): boolean {
  if (!obstacle) return false;
  const x = slot.xRatio * workArea.width;
  const y = slot.yRatio * workArea.height;
  return x >= obstacle.x - INITIAL_SLOT_PADDING_PX
    && x <= obstacle.x + obstacle.width + INITIAL_SLOT_PADDING_PX
    && y >= obstacle.y - INITIAL_SLOT_PADDING_PX
    && y <= obstacle.y + obstacle.height + INITIAL_SLOT_PADDING_PX;
}

/**
 * 처음 꺼낸 사령관·단체방의 기본 자리.
 * 다른 캐릭터와 겹치지 않으면서 현재 콘솔 창도 피하는 자리를 우선 고른다.
 */
export function pickFreeCommodorePosition(
  slots: readonly CompanionSavedPosition[],
  taken: readonly CompanionSavedPosition[],
  workArea: CompanionWorkArea,
  obstacle: CompanionBounds | null,
): CompanionSavedPosition {
  const isFree = (slot: CompanionSavedPosition): boolean =>
    !taken.some((at) => Math.abs(at.xRatio - slot.xRatio) < 0.06 && Math.abs(at.yRatio - slot.yRatio) < 0.1);
  if (obstacle) {
    const clearPrimary = slots.find((slot) => isFree(slot) && !isSlotCoveredByObstacle(slot, workArea, obstacle));
    if (clearPrimary) return clearPrimary;
    const clearFallback = FALLBACK_LEFT_SLOTS.find((slot) => isFree(slot) && !isSlotCoveredByObstacle(slot, workArea, obstacle));
    if (clearFallback) return clearFallback;
  }
  return slots.find(isFree) ?? slots[0]!;
}

/**
 * 콘솔 창의 이동·크기·최대화·가시성 변화를 관찰해 오버레이가 겹침을 즉시 반영하게 한다.
 * `closed` 뒤에는 `isDestroyed()`를 먼저 확인해 종료 시 예외를 막는다.
 */
export function bindConsoleObstacleWatch(
  win: ConsoleObstacleWindowLike,
  onChange: () => void,
): () => void {
  let active = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!active || win.isDestroyed()) return;
    onChange();
  };
  const schedule = (): void => {
    if (!active || win.isDestroyed() || timer !== null) return;
    timer = setTimeout(flush, CONSOLE_MOVE_THROTTLE_MS);
  };
  const throttledEvents = ["move", "resize"] as const;
  const immediateEvents = ["moved", "resized", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "show", "hide", "minimize", "restore"] as const;
  for (const event of throttledEvents) win.on(event, schedule);
  for (const event of immediateEvents) win.on(event, flush);
  return () => {
    active = false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (win.isDestroyed()) return;
    const detach = win.removeListener?.bind(win) ?? win.off?.bind(win);
    if (!detach) return;
    for (const event of throttledEvents) detach(event, schedule);
    for (const event of immediateEvents) detach(event, flush);
  };
}
