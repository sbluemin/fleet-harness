package com.dotobokuri.fleet.nativeapp.attention

import android.provider.Settings
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.TrackChanges
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

internal object AttentionMotionSpecs {
  const val BANNER_ENTER_MS = 240
  const val BANNER_EXIT_MS = 200
  const val PANEL_ENTER_MS = 260
  const val PANEL_EXIT_MS = 220
  const val REDUCED_FADE_MS = 60
  const val HOLD_SECONDS = 240
  const val LOW_SECONDS = 30
  val EaseOut = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
}

@Immutable
internal data class AttentionPalette(
  val isDark: Boolean,
  val canvas: Color,
  val cardSurface: Color,
  val subtleSurface: Color,
  val elevatedSurface: Color,
  val scrim: Color,
  val hairline: Color,
  val hairlineStrong: Color,
  val primaryText: Color,
  val secondaryText: Color,
  val mutedText: Color,
  val awaitingFg: Color,
  val awaitingBg: Color,
  val reviewFg: Color,
  val reviewBg: Color,
  val positiveFg: Color,
  val positiveBg: Color,
  val urgentFg: Color,
  val urgentBg: Color,
  val diffDelFg: Color,
  val diffDelBg: Color,
  val diffInsFg: Color,
  val diffInsBg: Color,
  val badgeBg: Color,
  val badgeFg: Color,
  val urgentBadgeBg: Color,
  val urgentBadgeFg: Color,
  val primaryActionBg: Color,
  val primaryActionFg: Color,
)

@Composable
internal fun rememberAttentionPalette(): AttentionPalette {
  val scheme = MaterialTheme.colorScheme
  val isDark = scheme.background.luminance() < 0.5f
  val tokens = com.dotobokuri.fleet.nativeapp.ui.fleetTokens(isDark)
  return remember(tokens) {
    AttentionPalette(
      isDark = tokens.isDark,
      canvas = tokens.canvas,
      cardSurface = tokens.surfacePanel,
      subtleSurface = tokens.surfaceRaised,
      elevatedSurface = tokens.surfaceCapsule,
      scrim = tokens.scrim,
      hairline = tokens.hairline,
      hairlineStrong = tokens.hairlineStrong,
      primaryText = tokens.textPrimary,
      secondaryText = tokens.textSecondary,
      mutedText = tokens.textTertiary,
      awaitingFg = tokens.warnInk,
      awaitingBg = tokens.warnGlow,
      reviewFg = tokens.apexInk,
      reviewBg = tokens.apexGlow,
      positiveFg = tokens.positiveInk,
      positiveBg = tokens.positiveGlow,
      urgentFg = tokens.coralInk,
      urgentBg = tokens.coralGlow,
      diffDelFg = tokens.coralInk,
      diffDelBg = tokens.coralGlow,
      diffInsFg = tokens.positiveInk,
      diffInsBg = tokens.positiveGlow,
      badgeBg = tokens.warnGlow,
      badgeFg = tokens.warnInk,
      urgentBadgeBg = tokens.dangerFill,
      urgentBadgeFg = tokens.onDanger,
      primaryActionBg = tokens.brass,
      primaryActionFg = tokens.onBrass,
    )
  }
}

@Composable
internal fun rememberAttentionReducedMotion(): Boolean {
  val context = LocalContext.current
  return remember(context) {
    val scale = runCatching {
      Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    }.getOrDefault(1f)
    scale == 0f
  }
}

/**
 * Ticks every 1 second only while [active] is true, returning current epoch millis.
 * Callers may pass an external [clock] for deterministic tests or virtual clocks.
 */
@Composable
internal fun rememberAttentionClockMillis(
  active: Boolean,
  clock: () -> Long = { System.currentTimeMillis() },
): Long {
  var now by remember { mutableLongStateOf(clock()) }
  LaunchedEffect(active, clock) {
    now = clock()
    if (!active) return@LaunchedEffect
    while (true) {
      delay(1_000L)
      now = clock()
    }
  }
  return now
}

@Composable
internal fun AttentionCountBadge(
  count: Int,
  modifier: Modifier = Modifier,
  urgent: Boolean = false,
  strings: AttentionStrings = rememberAttentionStrings(),
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  if (count <= 0) return
  val label = if (count > 99) "99+" else count.toString()
  val bg = if (urgent) palette.urgentBadgeBg else palette.badgeBg
  val fg = if (urgent) palette.urgentBadgeFg else palette.badgeFg
  Box(
    modifier = modifier
      .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
      .clip(CircleShape)
      .background(bg)
      .padding(horizontal = 6.dp, vertical = 2.dp)
      .semantics { contentDescription = strings.badgeAria(count) },
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = label,
      color = fg,
      fontSize = 12.sp,
      fontWeight = FontWeight.SemiBold,
      maxLines = 1,
    )
  }
}

@Composable
internal fun AttentionLifeRing(
  secondsLeft: Int?,
  modifier: Modifier = Modifier,
  totalSeconds: Int = AttentionMotionSpecs.HOLD_SECONDS,
  palette: AttentionPalette = rememberAttentionPalette(),
) {
  val low = secondsLeft != null && secondsLeft <= AttentionMotionSpecs.LOW_SECONDS
  val trackColor = palette.hairlineStrong
  val arcColor = when {
    secondsLeft == null -> palette.awaitingFg
    low -> palette.urgentFg
    else -> palette.awaitingFg
  }
  val portion = if (secondsLeft == null) {
    1f
  } else {
    (secondsLeft.toFloat() / totalSeconds.coerceAtLeast(1).toFloat()).coerceIn(0f, 1f)
  }

  Canvas(modifier = modifier.size(16.dp)) {
    val strokePx = 2.dp.toPx()
    val inset = strokePx / 2f
    val arcSize = Size(size.width - strokePx, size.height - strokePx)
    if (secondsLeft == null) {
      drawCircle(color = arcColor, radius = 3.dp.toPx(), center = center)
    } else {
      drawArc(
        color = trackColor,
        startAngle = 0f,
        sweepAngle = 360f,
        useCenter = false,
        topLeft = Offset(inset, inset),
        size = arcSize,
        style = Stroke(width = strokePx),
      )
      drawArc(
        color = arcColor,
        startAngle = -90f,
        sweepAngle = 360f * portion,
        useCenter = false,
        topLeft = Offset(inset, inset),
        size = arcSize,
        style = Stroke(width = strokePx, cap = StrokeCap.Round),
      )
    }
  }
}

internal fun destinationIcon(destination: AttentionDestination): ImageVector = when (destination) {
  is AttentionDestination.Commander -> Icons.Outlined.ChatBubbleOutline
  is AttentionDestination.Information -> Icons.Outlined.Info
  is AttentionDestination.Question -> Icons.AutoMirrored.Outlined.HelpOutline
  AttentionDestination.Approvals -> Icons.Outlined.AutoAwesome
  is AttentionDestination.Entry -> Icons.Outlined.TrackChanges
}

internal fun destinationActionAria(
  destination: AttentionDestination,
  strings: AttentionStrings,
): String = when (destination) {
  is AttentionDestination.Commander -> strings.destinationCommanderAria
  is AttentionDestination.Information -> strings.destinationInformationAria
  is AttentionDestination.Question -> strings.destinationQuestionAria
  AttentionDestination.Approvals -> strings.destinationApprovalsAria
  is AttentionDestination.Entry -> strings.destinationEntryAria
}

// --- Word-level diff (port of runtime/fleet-screen/.../approval/diff.ts) ---

internal enum class AttentionDiffMark { SAME, DEL, INS }

@Immutable
internal data class AttentionDiffPiece(
  val text: String,
  val mark: AttentionDiffMark,
)

@Immutable
internal data class AttentionWordDiffResult(
  val before: List<AttentionDiffPiece>,
  val after: List<AttentionDiffPiece>,
)

private const val MAX_DIFF_CELLS = 160_000
private val WHITESPACE_SPLIT_REGEX = Regex("(?<=\\s)|(?=\\s)")
private val WHITESPACE_ONLY_REGEX = Regex("^\\s+$")

internal fun computeAttentionWordDiff(before: String, after: String): AttentionWordDiffResult {
  val left = splitKeepingWhitespace(before)
  val right = splitKeepingWhitespace(after)
  if (left.size.toLong() * right.size.toLong() > MAX_DIFF_CELLS) {
    return computeCoarseDiff(left, right)
  }

  val scores = Array(left.size + 1) { IntArray(right.size + 1) }
  for (i in left.size - 1 downTo 0) {
    val row = scores[i]
    val next = scores[i + 1]
    for (j in right.size - 1 downTo 0) {
      row[j] = if (left[i] == right[j]) {
        next[j + 1] + 1
      } else {
        maxOf(next[j], row[j + 1])
      }
    }
  }

  val beforePieces = mutableListOf<AttentionDiffPiece>()
  val afterPieces = mutableListOf<AttentionDiffPiece>()
  var i = 0
  var j = 0
  while (i < left.size && j < right.size) {
    if (left[i] == right[j]) {
      pushDiffPiece(beforePieces, left[i], AttentionDiffMark.SAME)
      pushDiffPiece(afterPieces, right[j], AttentionDiffMark.SAME)
      i++
      j++
    } else if (scores[i + 1][j] >= scores[i][j + 1]) {
      val mark = if (WHITESPACE_ONLY_REGEX.matches(left[i])) AttentionDiffMark.SAME else AttentionDiffMark.DEL
      pushDiffPiece(beforePieces, left[i], mark)
      i++
    } else {
      val mark = if (WHITESPACE_ONLY_REGEX.matches(right[j])) AttentionDiffMark.SAME else AttentionDiffMark.INS
      pushDiffPiece(afterPieces, right[j], mark)
      j++
    }
  }
  while (i < left.size) {
    val mark = if (WHITESPACE_ONLY_REGEX.matches(left[i])) AttentionDiffMark.SAME else AttentionDiffMark.DEL
    pushDiffPiece(beforePieces, left[i], mark)
    i++
  }
  while (j < right.size) {
    val mark = if (WHITESPACE_ONLY_REGEX.matches(right[j])) AttentionDiffMark.SAME else AttentionDiffMark.INS
    pushDiffPiece(afterPieces, right[j], mark)
    j++
  }
  return AttentionWordDiffResult(beforePieces, afterPieces)
}

private fun splitKeepingWhitespace(input: String): List<String> {
  if (input.isEmpty()) return emptyList()
  return input.split(WHITESPACE_SPLIT_REGEX).filter { it.isNotEmpty() }
}

private fun computeCoarseDiff(left: List<String>, right: List<String>): AttentionWordDiffResult {
  var prefix = 0
  val limit = minOf(left.size, right.size)
  while (prefix < limit && left[prefix] == right[prefix]) prefix++

  var suffix = 0
  while (
    suffix < left.size - prefix &&
    suffix < right.size - prefix &&
    left[left.size - 1 - suffix] == right[right.size - 1 - suffix]
  ) {
    suffix++
  }

  val beforePieces = mutableListOf<AttentionDiffPiece>()
  val afterPieces = mutableListOf<AttentionDiffPiece>()
  for (idx in 0 until prefix) {
    pushDiffPiece(beforePieces, left[idx], AttentionDiffMark.SAME)
    pushDiffPiece(afterPieces, right[idx], AttentionDiffMark.SAME)
  }
  for (idx in prefix until left.size - suffix) {
    pushDiffPiece(beforePieces, left[idx], AttentionDiffMark.DEL)
  }
  for (idx in prefix until right.size - suffix) {
    pushDiffPiece(afterPieces, right[idx], AttentionDiffMark.INS)
  }
  for (idx in 0 until suffix) {
    pushDiffPiece(beforePieces, left[left.size - suffix + idx], AttentionDiffMark.SAME)
    pushDiffPiece(afterPieces, right[right.size - suffix + idx], AttentionDiffMark.SAME)
  }
  return AttentionWordDiffResult(beforePieces, afterPieces)
}

private fun pushDiffPiece(
  target: MutableList<AttentionDiffPiece>,
  text: String,
  mark: AttentionDiffMark,
) {
  if (text.isEmpty()) return
  val last = target.lastOrNull()
  if (last != null && last.mark == mark) {
    target[target.lastIndex] = last.copy(text = last.text + text)
  } else {
    target.add(AttentionDiffPiece(text, mark))
  }
}

internal fun buildDiffAnnotatedString(
  pieces: List<AttentionDiffPiece>,
  palette: AttentionPalette,
): AnnotatedString = buildAnnotatedString {
  for (piece in pieces) {
    when (piece.mark) {
      AttentionDiffMark.SAME -> append(piece.text)
      AttentionDiffMark.DEL -> withStyle(
        SpanStyle(
          color = palette.diffDelFg,
          background = palette.diffDelBg,
          textDecoration = TextDecoration.LineThrough,
        ),
      ) {
        append(piece.text)
      }
      AttentionDiffMark.INS -> withStyle(
        SpanStyle(
          color = palette.diffInsFg,
          background = palette.diffInsBg,
          fontWeight = FontWeight.Medium,
        ),
      ) {
        append(piece.text)
      }
    }
  }
}
