import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionSavedPosition, CompanionWorkArea } from "../bridge/companion.js";

/**
 * 꺼낸 사령관·단체방이 콘솔 창을 가리지 않도록
 * 같은 모니터의 겹침 영역과 처음 꺼낼 때의 빈자리를 계산한다.
 */

const CONSOLE_MOVE_THROTTLE_MS = 50;
const INITIAL_SLOT_PADDING_PX = 40;
/** 기본 오른쪽 자리가 콘솔 창에 가려졌을 때 처음 꺼내는 캐릭터가 우선 살피는 왼쪽 빈자리 후보. */
const FALLBACK_LEFT_SLOTS: readonly CompanionSavedPosition[] = [0.085, 0.22].flatMap((xRatio) =>
  [0.74, 0.61, 0.48, 0.35, 0.22].map((yRatio) => ({ xRatio, yRatio })),
);
const DEFAULT_VERTICAL_STEP_RATIO = 0.13;
const DEFAULT_HORIZONTAL_MARGIN_RATIO = 0.085;
/** 사령관 머리 위 모자(1.65x)와 바로 위 단체방 발밑(0.8x)이 겹치지 않는 최소 세로 간격 배수. */
const MIN_VERTICAL_STEP_FACTOR = 2.55;
/** 같은 높이의 옆 열 캐릭터·단체방(1.71x + 칩)이 겹치지 않는 최소 가로 간격 배수. */
const MIN_HORIZONTAL_STEP_FACTOR = 2.25;

/** 작업 영역과 캐릭터 크기에 맞춰 서로 겹치지 않는 기본 자리 목록을 계산한다. */
export function buildCommodoreSlots(
  workArea: CompanionWorkArea,
  actorSizePx: number | undefined,
  side: "right" | "left" = "right",
): readonly CompanionSavedPosition[] {
  const width = Math.max(120, workArea.width);
  const height = Math.max(120, workArea.height);
  if (actorSizePx === undefined || !Number.isFinite(actorSizePx) || actorSizePx <= 0) {
    return side === "left"
      ? FALLBACK_LEFT_SLOTS
      : [0.915, 0.58].flatMap((xRatio) => [0.74, 0.61, 0.48, 0.35, 0.22].map((yRatio) => ({ xRatio, yRatio })));
  }
  const stepY = Math.max(DEFAULT_VERTICAL_STEP_RATIO, (actorSizePx * MIN_VERTICAL_STEP_FACTOR) / height);
  // 발 기준 좌표: 아래(작업 표시줄 여백 + 제독 자리)에서 위(모자·단체방 상단 여백)로 쌓는다.
  const minYRatio = Math.min(0.45, Math.max(0.18, (actorSizePx * 1.7 + 12) / height));
  const maxYRatio = Math.max(minYRatio, Math.min(0.74, (height - Math.max(78, actorSizePx * 0.9 + 16)) / height));
  const yRatios: number[] = [];
  for (let y = maxYRatio; y >= minYRatio - 0.001; y -= stepY) {
    yRatios.push(Number(y.toFixed(4)));
  }
  if (yRatios.length === 0) yRatios.push(0.61);

  const edgeXRatio = Math.min(0.35, Math.max(DEFAULT_HORIZONTAL_MARGIN_RATIO, (actorSizePx * 0.95 + 12) / width));
  const stepX = Math.max(0.135, (actorSizePx * MIN_HORIZONTAL_STEP_FACTOR) / width);
  const xRatios: number[] = [];
  if (side === "right") {
    const startX = Math.max(edgeXRatio, 1 - edgeXRatio);
    for (let x = startX; x >= edgeXRatio - 0.001 && xRatios.length < 4; x -= stepX) {
      xRatios.push(Number(x.toFixed(4)));
    }
  } else {
    const maxX = Math.min(0.45, 1 - edgeXRatio);
    for (let x = edgeXRatio; x <= maxX + 0.001 && xRatios.length < 3; x += stepX) {
      xRatios.push(Number(x.toFixed(4)));
    }
  }
  if (xRatios.length === 0) xRatios.push(side === "right" ? 0.915 : 0.085);
  return xRatios.flatMap((xRatio) => yRatios.map((yRatio) => ({ xRatio, yRatio })));
}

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
  actorSizePx?: number,
): CompanionSavedPosition {
  const width = Math.max(120, workArea.width);
  const height = Math.max(120, workArea.height);
  const minDx = actorSizePx ? Math.max(0.06, (actorSizePx * 1.9) / width) : 0.06;
  const minDy = actorSizePx ? Math.max(0.1, (actorSizePx * 2.25) / height) : 0.1;
  const primarySlots = actorSizePx ? buildCommodoreSlots(workArea, actorSizePx, "right") : slots;
  const fallbackSlots = actorSizePx ? buildCommodoreSlots(workArea, actorSizePx, "left") : FALLBACK_LEFT_SLOTS;
  const isFree = (slot: CompanionSavedPosition): boolean =>
    !taken.some((at) => Math.abs(at.xRatio - slot.xRatio) < minDx && Math.abs(at.yRatio - slot.yRatio) < minDy);
  if (obstacle) {
    const clearPrimary = primarySlots.find((slot) => isFree(slot) && !isSlotCoveredByObstacle(slot, workArea, obstacle));
    if (clearPrimary) return clearPrimary;
    const clearFallback = fallbackSlots.find((slot) => isFree(slot) && !isSlotCoveredByObstacle(slot, workArea, obstacle));
    if (clearFallback) return clearFallback;
  }
  return primarySlots.find(isFree) ?? fallbackSlots.find(isFree) ?? primarySlots[0]!;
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
