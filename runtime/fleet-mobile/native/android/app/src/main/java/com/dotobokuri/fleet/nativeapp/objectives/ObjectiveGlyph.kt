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
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.graphics.vector.PathParser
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
internal const val VOYAGE_EXECUTION_MODE = "voyage"

/** Mirrors `runsWithoutMissions` in `execution-mode.ts`: no planning, hand-off or extension. */
internal fun runsWithoutMissions(mode: String?): Boolean = mode == SWARM_EXECUTION_MODE || mode == VOYAGE_EXECUTION_MODE

/** The mark before an objective title. Older and unknown modes have none. */
internal enum class ObjectiveGlyph(val inlineId: String, val viewBox: Float, val strokeWidth: Float, pathData: String) {
  /** Three darts, from `runtime/fleet-screen/features/objectives/client/swarm-glyph.tsx`. */
  SWARM(
    "fleet_swarm_glyph", 20f, 1.6f,
    "M10 1.5 14 8l-4-1.5L6 8zM5 10l3.6 6.5L5 15l-3.6 1.5zm10 0 3.6 6.5L15 15l-3.6 1.5z",
  ),

  /** `TARGET_GLYPH_PATH`, from `runtime/fleet-screen/foundation/markdown/target-glyph.ts`. */
  VOYAGE(
    "fleet_voyage_glyph", 16f, 1.35f,
    "M12.9 6.6A5.2 5.2 0 1 1 9.4 3.1M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0M8 8 13.4 2.6M10.9 2.6h2.5v2.5",
  );

  val path: Path by lazy { PathParser().parsePathString(pathData).toPath() }

  fun accessibilityLabel(korean: Boolean): String = when (this) {
    SWARM -> if (korean) "Swarm 목표" else "Swarm objective"
    VOYAGE -> if (korean) "항해 목표" else "Voyage objective"
  }
}

internal fun objectiveGlyph(mode: String?): ObjectiveGlyph? = when (mode) {
  SWARM_EXECUTION_MODE -> ObjectiveGlyph.SWARM
  VOYAGE_EXECUTION_MODE -> ObjectiveGlyph.VOYAGE
  else -> null
}

@Composable
internal fun isGlyphLocaleKorean(): Boolean {
  val locales = LocalConfiguration.current.locales
  val locale = if (!locales.isEmpty) locales[0] else Locale.getDefault()
  return (locale ?: Locale.getDefault()).language.lowercase(Locale.ROOT) == "ko"
}

internal fun DrawScope.drawObjectiveGlyph(
  glyph: ObjectiveGlyph,
  color: Color,
  topLeft: Offset = Offset.Zero,
  glyphSize: Float = minOf(size.width, size.height),
  alpha: Float = 1f,
) {
  if (glyphSize <= 0f) return
  withTransform({
    translate(topLeft.x, topLeft.y)
    scale(glyphSize / glyph.viewBox, glyphSize / glyph.viewBox, pivot = Offset.Zero)
  }) {
    drawPath(
      path = glyph.path,
      color = color,
      alpha = alpha,
      style = Stroke(width = glyph.strokeWidth, cap = StrokeCap.Round, join = StrokeJoin.Round),
    )
  }
}

@Composable
internal fun ObjectiveGlyphIcon(
  glyph: ObjectiveGlyph,
  modifier: Modifier = Modifier,
  size: Dp = 16.dp,
  tint: Color = LocalContentColor.current,
  korean: Boolean = isGlyphLocaleKorean(),
  decorative: Boolean = false,
) {
  val label = glyph.accessibilityLabel(korean)
  val semanticsModifier = if (decorative) {
    Modifier
  } else {
    Modifier.semantics { contentDescription = label }
  }
  Canvas(modifier = modifier.size(size).then(semanticsModifier)) {
    drawObjectiveGlyph(glyph, color = tint)
  }
}

internal fun AnnotatedString.Builder.appendObjectiveGlyph(glyph: ObjectiveGlyph, korean: Boolean) {
  appendInlineContent(glyph.inlineId, glyph.accessibilityLabel(korean))
}

internal fun objectiveGlyphInlineContent(color: Color? = null): Map<String, InlineTextContent> =
  ObjectiveGlyph.entries.associate { glyph ->
    glyph.inlineId to InlineTextContent(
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
        drawObjectiveGlyph(glyph, color = tint, topLeft = Offset(0f, top), glyphSize = glyphSize)
      }
    }
  }

@Composable
internal fun ObjectiveTitleText(
  title: String,
  glyph: ObjectiveGlyph?,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  korean: Boolean = isGlyphLocaleKorean(),
) {
  if (glyph == null) {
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
  val annotated = remember(title, glyph, korean) {
    buildAnnotatedString {
      appendObjectiveGlyph(glyph, korean)
      append(title)
    }
  }
  val inlineContent = remember(resolvedColor) { objectiveGlyphInlineContent(resolvedColor) }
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
internal fun ObjectiveTitleText(
  title: AnnotatedString,
  glyph: ObjectiveGlyph?,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  korean: Boolean = isGlyphLocaleKorean(),
) {
  if (glyph == null) {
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
  val annotated = remember(title, glyph, korean) {
    buildAnnotatedString {
      appendObjectiveGlyph(glyph, korean)
      append(title)
    }
  }
  val inlineContent = remember(resolvedColor) { objectiveGlyphInlineContent(resolvedColor) }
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
 * Renders [fullText] with [glyph] inserted immediately before [needle] when
 * there is one and [needle] is found in [fullText] (falling back to prepending at start
 * when [needle] is null or blank).
 */
@Composable
internal fun ObjectiveInlineSegmentText(
  fullText: String,
  needle: String?,
  glyph: ObjectiveGlyph?,
  modifier: Modifier = Modifier,
  color: Color = Color.Unspecified,
  style: TextStyle = LocalTextStyle.current,
  fontWeight: FontWeight? = null,
  maxLines: Int = Int.MAX_VALUE,
  overflow: TextOverflow = TextOverflow.Clip,
  softWrap: Boolean = true,
  korean: Boolean = isGlyphLocaleKorean(),
) {
  if (glyph == null) {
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
  val annotated = remember(fullText, needle, glyph, korean) {
    val cleanNeedle = needle?.takeIf { it.isNotEmpty() }
    val idx = if (cleanNeedle != null) fullText.indexOf(cleanNeedle) else 0
    buildAnnotatedString {
      if (idx > 0) {
        append(fullText.substring(0, idx))
        appendObjectiveGlyph(glyph, korean)
        append(fullText.substring(idx))
      } else {
        appendObjectiveGlyph(glyph, korean)
        append(fullText)
      }
    }
  }
  val inlineContent = remember(resolvedColor) { objectiveGlyphInlineContent(resolvedColor) }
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
 * Resolves the glyph of an objective.
 * Direct `explicitMode` or `knownMode` (from an authoritative board snapshot) takes precedence
 * without triggering a network lookup; otherwise subscribes to the active console's
 * [ObjectiveReferenceModesStore].
 */
@Composable
internal fun rememberObjectiveGlyph(
  objectiveId: String?,
  explicitMode: String? = null,
  knownMode: String? = null,
): ObjectiveGlyph? {
  val directMode = explicitMode?.takeIf { it.isNotBlank() } ?: knownMode?.takeIf { it.isNotBlank() }
  if (directMode != null) return objectiveGlyph(directMode)
  val cleanId = objectiveId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
  val store = LocalObjectiveReferenceModes.current ?: return null
  DisposableEffect(store, cleanId) {
    val release = store.retain(cleanId)
    onDispose { release() }
  }
  val modes by store.modes.collectAsState()
  return objectiveGlyph(modes[cleanId])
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
