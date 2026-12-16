package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Height of the chrome a host floats over a chat body, status bar included.
 * The body pads its list by this amount instead of sitting below the header,
 * so messages scroll behind the header and up through the status bar.
 */
internal val LocalChatChromeTop = compositionLocalOf { 0.dp }

/** The chat page color. Header and dock veils and the tab bar under a chat use it so no seam shows. */
internal fun chatPageColor(dark: Boolean): Color = if (dark) Color(0xFF050505) else Color(0xFFFCFCFC)

/** Header veil: solid at the status bar, clear at the header's lower edge (6272638ac --m-fade-top). */
internal fun Modifier.chatTopFade(color: Color): Modifier = background(
  Brush.verticalGradient(
    0f to color,
    0.5f to color.copy(alpha = 0.94f),
    1f to color.copy(alpha = 0f),
  ),
)

/**
 * Dock veil: a short fade above the dock, then the solid page color down to the
 * pane's edge (6272638ac --m-fade-up with its 28px tail). Rows behind the dock
 * stay reachable because the list pads them clear of it.
 */
internal fun Modifier.chatDockFade(color: Color, tail: Dp = 28.dp, solidAfter: Dp = 40.dp): Modifier = drawBehind {
  val tailPx = tail.toPx()
  val solidPx = solidAfter.toPx()
  drawRect(
    brush = Brush.verticalGradient(
      0f to color.copy(alpha = 0f),
      (12f / 40f) to color.copy(alpha = 0.26f),
      (26f / 40f) to color.copy(alpha = 0.72f),
      1f to color,
      startY = -tailPx,
      endY = -tailPx + solidPx,
    ),
    topLeft = Offset(0f, -tailPx),
    size = Size(size.width, size.height + tailPx),
  )
}

/**
 * Keeps a reader who was at the newest row there when the clear area changes
 * (keyboard, fold resize, a taller dock). Only a user scroll unpins.
 */
@Composable
internal fun KeepLastRowClearOnResize(
  listState: LazyListState,
  enabled: Boolean,
  thresholdPx: Float,
  scrollToBottom: suspend () -> Unit,
) {
  val latestEnabled by rememberUpdatedState(enabled)
  val latestScroll by rememberUpdatedState(scrollToBottom)
  LaunchedEffect(listState) {
    var pinned = true
    var lastClear = -1
    snapshotFlow {
      val info = listState.layoutInfo
      val last = info.visibleItemsInfo.lastOrNull()
      val clear = ChatChromeGeometry.clearViewportPx(
        info.viewportSize.height,
        info.beforeContentPadding,
        info.afterContentPadding,
      )
      val atBottom = last == null || ChatChromeGeometry.isLastRowClear(
        lastIndex = last.index,
        totalItems = info.totalItemsCount,
        lastRowEndPx = last.offset + last.size,
        viewportEndOffsetPx = info.viewportEndOffset,
        afterPaddingPx = info.afterContentPadding,
        thresholdPx = thresholdPx,
      )
      clear to atBottom
    }.distinctUntilChanged().collect { (clear, atBottom) ->
      val resized = clear > 0 && lastClear > 0 && clear != lastClear
      when {
        resized -> if (pinned && latestEnabled) latestScroll()
        atBottom -> pinned = true
        // A new row can push the last one below the dock before its follow-up scroll. Only a scroll unpins.
        listState.isScrollInProgress -> pinned = false
      }
      if (clear > 0) lastClear = clear
    }
  }
}
