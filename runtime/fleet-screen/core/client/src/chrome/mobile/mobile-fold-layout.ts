const MIN_FOLD_WIDTH_DP = 640;
const MIN_FOLD_HEIGHT_DP = 480;
const LIST_WIDTH_RATIO = 0.34;
const MIN_LIST_WIDTH_DP = 240;
const MAX_LIST_WIDTH_DP = 300;

/**
 * Computes the left list pane width (dp / CSS px) for the Android unfolded
 * inner display two-pane layout, or `null` when the screen stays single-pane.
 *
 * `window` is the pre-keyboard safe area of an unfolded Android inner display
 * (system bars/cutouts excluded, IME not subtracted), or `null` for all other
 * surfaces (cover screen, non-foldable Android, iOS, web, desktop, unknown).
 */
export function foldListWidth(
  window: { readonly width: number; readonly height: number } | null,
): number | null {
  if (window === null) return null;
  const { width, height } = window;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < MIN_FOLD_WIDTH_DP || height < MIN_FOLD_HEIGHT_DP) return null;
  const preferred = Math.round(width * LIST_WIDTH_RATIO);
  return Math.min(MAX_LIST_WIDTH_DP, Math.max(MIN_LIST_WIDTH_DP, preferred));
}
