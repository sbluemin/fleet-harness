package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import java.util.Locale

internal const val SWARM_EXECUTION_MODE = "swarm"
internal const val SWARM_GLYPH_INLINE_ID = "fleet_swarm_glyph"

/**
 * Exact parity with web `isSwarmExecutionMode`: only `"swarm"` renders the glyph.
 * `"solo"`, `"members"`, `null`, empty, or any unknown value returns `false`.
 */
internal fun isSwarmExecutionMode(mode: String?): Boolean = mode == SWARM_EXECUTION_MODE

internal fun swarmAccessibilityLabel(korean: Boolean): String =
  if (korean) "Swarm 목표" else "Swarm objective"

@Composable
internal fun isSwarmLocaleKorean(): Boolean {
  val locales = LocalConfiguration.current.locales
  val locale = if (!locales.isEmpty) locales[0] else Locale.getDefault()
  return (locale ?: Locale.getDefault()).language.lowercase(Locale.ROOT) == "ko"
}

/**
 * Draws the Swarm 3-dart glyph in a `0 0 20 20` viewBox with exact parity to
 * `runtime/fleet-screen/features/objectives/client/swarm-glyph.tsx`:
 * - Top dart: `(10, 1.5) -> (14, 8) -> (10, 6.5) -> (6, 8) -> Z`
 * - Bottom-left dart: `(5, 10) -> (8.6, 16.5) -> (5, 15) -> (1.4, 16.5) -> Z`
 * - Bottom-right dart: `(15, 10) -> (18.6, 16.5) -> (15, 15) -> (11.4, 16.5) -> Z`
 * - `fill: none`, `strokeWidth = glyphSize * (1.6f / 20f)`, `StrokeJoin.Round`.
 */
internal fun DrawScope.drawSwarmGlyph(
  color: Color,
  topLeft: Offset = Offset.Zero,
  glyphSize: Float = minOf(size.width, size.height),
  alpha: Float = 1f,
) {
  if (glyphSize <= 0f) return
  val scale = glyphSize / 20f
  val ox = topLeft.x
  val oy = topLeft.y
  val stroke = Stroke(
    width = glyphSize * (1.6f / 20f),
    join = StrokeJoin.Round,
  )

  val path = Path().apply {
    // Top dart
    moveTo(ox + 10f * scale, oy + 1.5f * scale)
    lineTo(ox + 14f * scale, oy + 8f * scale)
    lineTo(ox + 10f * scale, oy + 6.5f * scale)
    lineTo(ox + 6f * scale, oy + 8f * scale)
    close()

    // Bottom-left dart
    moveTo(ox + 5f * scale, oy + 10f * scale)
    lineTo(ox + 8.6f * scale, oy + 16.5f * scale)
    lineTo(ox + 5f * scale, oy + 15f * scale)
    lineTo(ox + 1.4f * scale, oy + 16.5f * scale)
    close()

    // Bottom-right dart
    moveTo(ox + 15f * scale, oy + 10f * scale)
    lineTo(ox + 18.6f * scale, oy + 16.5f * scale)
    lineTo(ox + 15f * scale, oy + 15f * scale)
    lineTo(ox + 11.4f * scale, oy + 16.5f * scale)
    close()
  }

  drawPath(
    path = path,
    color = color,
    alpha = alpha,
    style = stroke,
  )
}

@Composable
internal fun SwarmGlyphIcon(
  modifier: Modifier = Modifier,
  size: Dp = 16.dp,
  tint: Color = LocalContentColor.current,
  korean: Boolean = isSwarmLocaleKorean(),
  decorative: Boolean = false,
) {
  val label = swarmAccessibilityLabel(korean)
  val semanticsModifier = if (decorative) {
    Modifier
  } else {
    Modifier.semantics { contentDescription = label }
  }
  Canvas(modifier = modifier.size(size).then(semanticsModifier)) {
    drawSwarmGlyph(color = tint)
  }
}

internal fun AnnotatedString.Builder.appendSwarmGlyph(korean: Boolean) {
  appendInlineContent(SWARM_GLYPH_INLINE_ID, swarmAccessibilityLabel(korean))
}

internal fun swarmInlineContent(color: Color? = null): Map<String, InlineTextContent> =
  mapOf(
    SWARM_GLYPH_INLINE_ID to InlineTextContent(
      placeholder = Placeholder(
        width = 1.36.em,
        height = 1.12.em,
        placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
      ),
    ) {
      val tint = color ?: LocalContentColor.current
      Canvas(modifier = Modifier.fillMaxSize()) {
        val glyphSize = minOf(size.height, size.width * (1.12f / 1.36f))
        val top = (size.height - glyphSize) / 2f
        drawSwarmGlyph(color = tint, topLeft = Offset(0f, top), glyphSize = glyphSize)
      }
    },
  )

@Composable
internal fun SwarmTitleText(
  title: String,
  isSwarm: Boolean,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  korean: Boolean = isSwarmLocaleKorean(),
) {
  if (!isSwarm) {
    Text(
      text = title,
      modifier = modifier,
      color = color,
      style = style,
      fontWeight = fontWeight,
      maxLines = maxLines,
      overflow = overflow,
    )
    return
  }
  val resolvedColor = color.takeOrElse { style.color.takeOrElse { LocalContentColor.current } }
  val annotated = remember(title, korean) {
    buildAnnotatedString {
      appendSwarmGlyph(korean)
      append(title)
    }
  }
  val inlineContent = remember(resolvedColor) { swarmInlineContent(resolvedColor) }
  Text(
    text = annotated,
    modifier = modifier,
    color = color,
    style = style,
    fontWeight = fontWeight,
    maxLines = maxLines,
    overflow = overflow,
    inlineContent = inlineContent,
  )
}

@Composable
internal fun SwarmTitleText(
  title: AnnotatedString,
  isSwarm: Boolean,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  korean: Boolean = isSwarmLocaleKorean(),
) {
  if (!isSwarm) {
    Text(
      text = title,
      modifier = modifier,
      color = color,
      style = style,
      fontWeight = fontWeight,
      maxLines = maxLines,
      overflow = overflow,
    )
    return
  }
  val resolvedColor = color.takeOrElse { style.color.takeOrElse { LocalContentColor.current } }
  val annotated = remember(title, korean) {
    buildAnnotatedString {
      appendSwarmGlyph(korean)
      append(title)
    }
  }
  val inlineContent = remember(resolvedColor) { swarmInlineContent(resolvedColor) }
  Text(
    text = annotated,
    modifier = modifier,
    color = color,
    style = style,
    fontWeight = fontWeight,
    maxLines = maxLines,
    overflow = overflow,
    inlineContent = inlineContent,
  )
}

/**
 * Renders [fullText] with an inline Swarm glyph inserted immediately before [needle] when
 * [isSwarm] is true and [needle] is found in [fullText] (falling back to prepending at start
 * when [needle] is null or blank).
 */
@Composable
internal fun SwarmInlineSegmentText(
  fullText: String,
  needle: String?,
  isSwarm: Boolean,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  softWrap: Boolean = true,
  korean: Boolean = isSwarmLocaleKorean(),
) {
  if (!isSwarm) {
    Text(
      text = fullText,
      modifier = modifier,
      color = color,
      style = style,
      fontWeight = fontWeight,
      maxLines = maxLines,
      overflow = overflow,
      softWrap = softWrap,
    )
    return
  }
  val resolvedColor = color.takeOrElse { style.color.takeOrElse { LocalContentColor.current } }
  val annotated = remember(fullText, needle, korean) {
    val cleanNeedle = needle?.takeIf { it.isNotEmpty() }
    val idx = if (cleanNeedle != null) fullText.indexOf(cleanNeedle) else 0
    buildAnnotatedString {
      if (idx > 0) {
        append(fullText.substring(0, idx))
        appendSwarmGlyph(korean)
        append(fullText.substring(idx))
      } else {
        appendSwarmGlyph(korean)
        append(fullText)
      }
    }
  }
  val inlineContent = remember(resolvedColor) { swarmInlineContent(resolvedColor) }
  Text(
    text = annotated,
    modifier = modifier,
    color = color,
    style = style,
    fontWeight = fontWeight,
    maxLines = maxLines,
    overflow = overflow,
    softWrap = softWrap,
    inlineContent = inlineContent,
  )
}

/**
 * Resolves whether an objective is running in Swarm mode.
 * Direct `explicitMode` or `knownMode` (from an authoritative board snapshot) takes precedence
 * without triggering a network lookup; otherwise subscribes to the active console's
 * [ObjectiveReferenceModesStore].
 */
@Composable
internal fun rememberObjectiveIsSwarm(
  objectiveId: String?,
  explicitMode: String? = null,
  knownMode: String? = null,
): Boolean {
  val directMode = explicitMode?.takeIf { it.isNotBlank() } ?: knownMode?.takeIf { it.isNotBlank() }
  if (directMode != null) return isSwarmExecutionMode(directMode)
  val cleanId = objectiveId?.trim()?.takeIf { it.isNotEmpty() } ?: return false
  val store = LocalObjectiveReferenceModes.current ?: return false
  DisposableEffect(store, cleanId) {
    val release = store.retain(cleanId)
    onDispose { release() }
  }
  val modes by store.modes.collectAsState()
  return isSwarmExecutionMode(modes[cleanId])
}

/**
 * Retains a set of objective IDs in [LocalObjectiveReferenceModes] and returns their current
 * resolved mode map. Useful for multi-reference inline text and Canvas renderers.
 */
@Composable
internal fun rememberObjectiveModesSnapshot(
  objectiveIds: Collection<String>,
): Map<String, String?> {
  val cleanIds = remember(objectiveIds) {
    objectiveIds.mapNotNull { it.trim().takeIf(String::isNotEmpty) }.distinct().sorted()
  }
  val store = LocalObjectiveReferenceModes.current
  if (store == null || cleanIds.isEmpty()) return emptyMap()
  DisposableEffect(store, cleanIds) {
    val releases = cleanIds.map { store.retain(it) }
    onDispose { releases.forEach { it() } }
  }
  val modes by store.modes.collectAsState()
  return modes
}
