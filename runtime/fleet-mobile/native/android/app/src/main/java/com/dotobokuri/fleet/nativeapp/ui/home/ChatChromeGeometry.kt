package com.dotobokuri.fleet.nativeapp.ui.home

/**
 * Pixel arithmetic for chat screens whose transcript runs behind floating chrome.
 *
 * The header and the input dock float over the list. The list fills the pane and
 * returns their heights as content padding, so the first and last rows can rest
 * clear of them while the body still draws behind both edges. A lazy list then
 * reports item offsets from the start of its content area, and its viewport end
 * includes the after padding (the dock). Every "is the last row visible" check
 * must subtract that padding, or a row hidden behind the dock counts as visible.
 */
internal object ChatChromeGeometry {
  /**
   * The part of the bottom system area (keyboard or navigation bar) that overlaps
   * this pane. Insets below the pane (tabs, a navigation bar reserved by a parent)
   * are already outside it.
   */
  fun bottomOverlapPx(imeBottomPx: Int, navigationBottomPx: Int, belowPanePx: Int): Int =
    (maxOf(imeBottomPx, navigationBottomPx) - belowPanePx.coerceAtLeast(0)).coerceAtLeast(0)

  /** Height of the list area that no floating chrome covers. */
  fun clearViewportPx(viewportPx: Int, beforePaddingPx: Int, afterPaddingPx: Int): Int =
    (viewportPx - beforePaddingPx - afterPaddingPx).coerceAtLeast(0)

  /**
   * How far the last row's bottom edge sits below the clear area. Positive means
   * the row is (partly) hidden behind the dock.
   */
  fun lastRowOverflowPx(lastRowEndPx: Int, viewportEndOffsetPx: Int, afterPaddingPx: Int): Int =
    lastRowEndPx - (viewportEndOffsetPx - afterPaddingPx)

  fun isLastRowClear(
    lastIndex: Int,
    totalItems: Int,
    lastRowEndPx: Int,
    viewportEndOffsetPx: Int,
    afterPaddingPx: Int,
    thresholdPx: Float,
  ): Boolean = totalItems > 0 && lastIndex >= totalItems - 1 &&
    lastRowOverflowPx(lastRowEndPx, viewportEndOffsetPx, afterPaddingPx) <= thresholdPx
}
