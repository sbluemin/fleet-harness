export interface MobileSplitViewport {
  readonly width: number;
  readonly height: number;
}

export const MOBILE_SPLIT_MIN_WIDTH_DP = 640;
export const MOBILE_SPLIT_MIN_HEIGHT_DP = 480;
export const MOBILE_SPLIT_LIST_RATIO = 0.32;
export const MOBILE_SPLIT_MIN_LIST_WIDTH_DP = 240;
export const MOBILE_SPLIT_MAX_LIST_WIDTH_DP = 380;
export const MOBILE_SPLIT_MIN_CONTENT_WIDTH_DP = 360;

/**
 * Computes the left list pane width (dp / CSS px) for the mobile two-pane
 * split layout (tablets, iPads, unfolded foldables), or `null` when the screen
 * stays single-pane (phones in portrait/landscape, fold cover, narrow split-screen).
 *
 * `window` is the pre-keyboard safe area of the current app window
 * (system bars and cutouts excluded, IME never subtracted), or `null` when unavailable.
 */
export function resolveMobileSplitWidth(
  window: MobileSplitViewport | null,
): number | null {
  if (window === null) return null;
  const { width, height } = window;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < MOBILE_SPLIT_MIN_WIDTH_DP || height < MOBILE_SPLIT_MIN_HEIGHT_DP) return null;
  const maxByContent = width - MOBILE_SPLIT_MIN_CONTENT_WIDTH_DP;
  if (maxByContent < MOBILE_SPLIT_MIN_LIST_WIDTH_DP) return null;
  const preferred = Math.round(width * MOBILE_SPLIT_LIST_RATIO);
  return Math.min(MOBILE_SPLIT_MAX_LIST_WIDTH_DP, maxByContent, Math.max(MOBILE_SPLIT_MIN_LIST_WIDTH_DP, preferred));
}

export const foldListWidth = resolveMobileSplitWidth;
