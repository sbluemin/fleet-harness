import {
  COLUMN_SPLIT_DIVIDER_PX,
  COLUMN_SPLIT_KEYBOARD_COARSE_STEP_PX,
  COLUMN_SPLIT_KEYBOARD_STEP_PX,
  clampColumnSplitWidth,
  type ColumnSplitWidthSpec,
} from "../../../core/client/src/chrome/pane/column-split-width.js";
import {
  BROWSER_COLUMN_WIDTH_KEY,
  DEFAULT_BROWSER_COLUMN_WIDTH_PX,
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

/**
 * 원하는 브라우저 칸 폭을 계약 범위(`[320, containerWidth - 600 - 4]`) 안으로 클램프한다.
 * 컨테이너 폭이 아직 실측 전(`<= 0`)이면 최소 폭(320px)만 보장하고 자르지 않는다.
 */
export function clampBrowserColumnWidth(desired: number, containerWidth: number): number {
  return clampColumnSplitWidth(desired, containerWidth, BROWSER_COLUMN_WIDTH_SPEC);
}
