import {
  COLUMN_SPLIT_DIVIDER_PX,
  COLUMN_SPLIT_KEYBOARD_COARSE_STEP_PX,
  COLUMN_SPLIT_KEYBOARD_STEP_PX,
  canResizeColumnSplit,
  clampColumnSplitWidth,
  maxColumnSplitWidth,
  readColumnSplitWidth,
  resizeColumnSplitWithKeyboard,
  writeColumnSplitWidth,
  type ColumnSplitWidthSpec,
} from "../../../core/client/src/chrome/pane/column-split-width.js";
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
export const BROWSER_COLUMN_DIVIDER_PX = COLUMN_SPLIT_DIVIDER_PX;
export const BROWSER_COLUMN_KEYBOARD_STEP_PX = COLUMN_SPLIT_KEYBOARD_STEP_PX;
export const BROWSER_COLUMN_KEYBOARD_COARSE_STEP_PX = COLUMN_SPLIT_KEYBOARD_COARSE_STEP_PX;

export const BROWSER_COLUMN_WIDTH_SPEC: ColumnSplitWidthSpec = {
  storageKey: BROWSER_COLUMN_WIDTH_KEY,
  defaultWidthPx: DEFAULT_BROWSER_COLUMN_WIDTH_PX,
  minWidthPx: BROWSER_COLUMN_MIN_WIDTH_PX,
  leadingMinWidthPx: CONSOLE_MIN_WIDTH_PX,
  chromeWidthPx: BROWSER_COLUMN_DIVIDER_PX,
  keyboardStepPx: BROWSER_COLUMN_KEYBOARD_STEP_PX,
  keyboardCoarseStepPx: BROWSER_COLUMN_KEYBOARD_COARSE_STEP_PX,
};

/** 바깥 분할 컨테이너 폭에서 브라우저 칸이 가질 수 있는 최대 폭(px). */
export function maxBrowserColumnWidth(containerWidth: number): number {
  return maxColumnSplitWidth(containerWidth, BROWSER_COLUMN_WIDTH_SPEC);
}

/** 분할 컨테이너가 브라우저 칸을 조절할 만큼 넓은지 여부. */
export function canResizeBrowserColumn(containerWidth: number): boolean {
  return canResizeColumnSplit(containerWidth, BROWSER_COLUMN_WIDTH_SPEC);
}

/**
 * 원하는 브라우저 칸 폭을 계약 범위(`[320, containerWidth - 600 - 4]`) 안으로 클램프한다.
 * 컨테이너 폭이 아직 실측 전(`<= 0`)이면 최소 폭(320px)만 보장하고 자르지 않는다.
 */
export function clampBrowserColumnWidth(desired: number, containerWidth: number): number {
  return clampColumnSplitWidth(desired, containerWidth, BROWSER_COLUMN_WIDTH_SPEC);
}

/** 기기 저장소에서 마지막 브라우저 칸 폭을 읽는다. 없거나 잘못된 값이면 기본 560px. */
export function readBrowserColumnWidth(storage: KeyValueStore | null | undefined): number {
  return readColumnSplitWidth(storage, BROWSER_COLUMN_WIDTH_SPEC);
}

/** 브라우저 칸 폭을 기기 저장소에 정수 CSS px 문자열로 기록한다. */
export function writeBrowserColumnWidth(storage: KeyValueStore | null | undefined, width: number): void {
  writeColumnSplitWidth(storage, width, BROWSER_COLUMN_WIDTH_SPEC);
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
  return resizeColumnSplitWithKeyboard(current, key, containerWidth, BROWSER_COLUMN_WIDTH_SPEC, coarse);
}
