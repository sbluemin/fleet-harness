package com.dotobokuri.fleet.nativeapp.ui.home

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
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
internal fun chatPageColor(dark: Boolean): Color =
  com.dotobokuri.fleet.nativeapp.ui.fleetTokens(dark).canvas

/**
 * Header veil: softens continuously from the top of the status bar through the
 * floating header and a short tail below it so scrolled transcript rows stay
 * full-bleed while keeping the clock, buttons, avatar, and title pill clearly legible
 * without text colliding behind the pill.
 */
internal fun Modifier.chatTopFade(color: Color, tail: Dp = 36.dp): Modifier = drawWithCache {
  val fadeHeight = size.height + tail.toPx()
  val brush = Brush.verticalGradient(
    0.00f to color.copy(alpha = 0.98f),
    0.45f to color.copy(alpha = 0.96f),
    0.72f to color.copy(alpha = 0.88f),
    0.84f to color.copy(alpha = 0.62f),
    0.93f to color.copy(alpha = 0.22f),
    1.00f to color.copy(alpha = 0f),
    startY = 0f,
    endY = fadeHeight,
  )
  onDrawBehind {
    drawRect(
      brush = brush,
      topLeft = Offset.Zero,
      size = Size(size.width, fadeHeight),
    )
  }
}

/**
 * Commodore chat header veil, matched to the Home list's [HomeFloatingTopBar] fade: the
 * same canvas → 94% → clear ramp ending at [depth] from the top of the screen, which the
 * caller sets to the list bar's own bottom. The chat header is taller than the list bar
 * (avatar above the name pill), so stretching the list ramp over this header would clear
 * transcript rows lower than list rows. Ending at the list depth sharpens them at the same
 * height; the opaque name pill and buttons stay legible on their own surfaces.
 * Task force rooms keep [chatTopFade].
 */
internal fun Modifier.listMatchedTopFade(color: Color, depth: Dp): Modifier = drawWithCache {
  val fadeHeight = depth.toPx()
  val brush = Brush.verticalGradient(
    0.0f to color,
    0.5f to color.copy(alpha = 0.94f),
    1.0f to color.copy(alpha = 0f),
    startY = 0f,
    endY = fadeHeight,
  )
  onDrawBehind {
    drawRect(
      brush = brush,
      topLeft = Offset.Zero,
      size = Size(size.width, fadeHeight),
    )
  }
}

/**
 * Dock veil: a short, light fade right above the dock, then solid page color
 * behind the lower half of the composer down to the pane's edge so transcript
 * rows stay visible up to and behind the input capsule while remaining reachable
 * via bottom content padding.
 */
internal fun Modifier.chatDockFade(color: Color, tail: Dp = 6.dp, solidAfter: Dp = 30.dp): Modifier = drawBehind {
  val tailPx = tail.toPx()
  val solidPx = solidAfter.toPx()
  drawRect(
    brush = Brush.verticalGradient(
      0f to color.copy(alpha = 0f),
      0.25f to color.copy(alpha = 0.14f),
      0.60f to color.copy(alpha = 0.56f),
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
