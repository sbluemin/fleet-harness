import {
  BROWSER_COLUMN_WIDTH_KEY,
  DEFAULT_BROWSER_COLUMN_WIDTH_PX,
  type KeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";

export { BROWSER_COLUMN_WIDTH_KEY, DEFAULT_BROWSER_COLUMN_WIDTH_PX };

/** 브라우저 칸 최소 폭(CSS px, 계약 6.4). */
export const BROWSER_COLUMN_MIN_WIDTH_PX = 320;
/** 콘솔 본문 최소 폭(CSS px, 계약 6.4). */
export const CONSOLE_MIN_WIDTH_PX = 600;
/** 브라우저 칸 왼쪽 수직 구분선 폭(CSS px). */
export const BROWSER_COLUMN_DIVIDER_PX = 4;
export const BROWSER_COLUMN_KEYBOARD_STEP_PX = 16;
export const BROWSER_COLUMN_KEYBOARD_COARSE_STEP_PX = 64;

/** 바깥 분할 컨테이너 폭에서 브라우저 칸이 가질 수 있는 최대 폭(px). */
export function maxBrowserColumnWidth(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0;
  return Math.max(0, Math.floor(containerWidth - CONSOLE_MIN_WIDTH_PX - BROWSER_COLUMN_DIVIDER_PX));
}

/** 분할 컨테이너가 브라우저 칸을 조절할 만큼 넓은지 여부. */
export function canResizeBrowserColumn(containerWidth: number): boolean {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return false;
  return maxBrowserColumnWidth(containerWidth) > BROWSER_COLUMN_MIN_WIDTH_PX;
}

/**
 * 원하는 브라우저 칸 폭을 계약 범위(`[320, containerWidth - 600 - 4]`) 안으로 클램프한다.
 * 컨테이너 폭이 아직 실측 전(`<= 0`)이면 최소 폭(320px)만 보장하고 자르지 않는다.
 */
export function clampBrowserColumnWidth(desired: number, containerWidth: number): number {
  const safeDesired = Number.isFinite(desired) && desired > 0 ? desired : DEFAULT_BROWSER_COLUMN_WIDTH_PX;
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return Math.max(BROWSER_COLUMN_MIN_WIDTH_PX, Math.round(safeDesired));
  }
  const max = maxBrowserColumnWidth(containerWidth);
  if (max <= BROWSER_COLUMN_MIN_WIDTH_PX) return max;
  return Math.max(BROWSER_COLUMN_MIN_WIDTH_PX, Math.min(max, Math.round(safeDesired)));
}

/** 기기 저장소에서 마지막 브라우저 칸 폭을 읽는다. 없거나 잘못된 값이면 기본 560px. */
export function readBrowserColumnWidth(storage: KeyValueStore | null | undefined): number {
  if (!storage) return DEFAULT_BROWSER_COLUMN_WIDTH_PX;
  try {
    const raw = storage.get(BROWSER_COLUMN_WIDTH_KEY);
    if (raw === null) return DEFAULT_BROWSER_COLUMN_WIDTH_PX;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_BROWSER_COLUMN_WIDTH_PX;
    return Math.max(BROWSER_COLUMN_MIN_WIDTH_PX, Math.round(parsed));
  } catch {
    return DEFAULT_BROWSER_COLUMN_WIDTH_PX;
  }
}

/** 브라우저 칸 폭을 기기 저장소에 정수 CSS px 문자열로 기록한다. */
export function writeBrowserColumnWidth(storage: KeyValueStore | null | undefined, width: number): void {
  if (!storage || !Number.isFinite(width) || width <= 0) return;
  try {
    storage.set(BROWSER_COLUMN_WIDTH_KEY, String(Math.round(width)));
  } catch {
    // 저장소 한도 초과 시에도 현재 세션의 칸 폭 조작은 계속 동작한다.
  }
}

/**
 * 구분선 키보드 조절 산수. 구분선은 브라우저 칸 왼쪽에 서므로 ArrowLeft가 칸을 넓힌다.
 */
export function resizeBrowserColumnWithKeyboard(
  current: number,
  key: string,
  containerWidth: number,
  coarse = false,
): number {
  const step = coarse ? BROWSER_COLUMN_KEYBOARD_COARSE_STEP_PX : BROWSER_COLUMN_KEYBOARD_STEP_PX;
  const clamped = clampBrowserColumnWidth(current, containerWidth);
  switch (key) {
    case "ArrowLeft":
      return clampBrowserColumnWidth(clamped + step, containerWidth);
    case "ArrowRight":
      return clampBrowserColumnWidth(clamped - step, containerWidth);
    case "Home":
      return clampBrowserColumnWidth(BROWSER_COLUMN_MIN_WIDTH_PX, containerWidth);
    case "End":
      return clampBrowserColumnWidth(maxBrowserColumnWidth(containerWidth), containerWidth);
    default:
      return current;
  }
}
