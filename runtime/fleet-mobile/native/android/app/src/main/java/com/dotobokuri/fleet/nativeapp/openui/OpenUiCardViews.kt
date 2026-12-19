package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlinx.coroutines.delay

/** 정제된 카드 하나. 뺀 요소가 있으면 하단에 개수를 적는다. 동작 상태는 [LocalOpenUiBlock]이 블록 단위로 쥔다. */
@Composable
internal fun OpenUiCardView(card: OpenUiNode.Card, dropped: Int) {
  val labels = LocalOpenUiLabels.current
  OpenUiSurface {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
      if (card.title.isNotBlank() || card.subtitle != null) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
          if (card.title.isNotBlank()) {
            Text(
              OpenUiText.withoutUuid(card.title),
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.semantics { heading() },
            )
          }
          card.subtitle?.let { MutedText(it) }
        }
      }
      card.children.forEachIndexed { i, child -> OpenUiNodeView(child, "c$i") }
      if (dropped > 0) MutedText(labels.omitted(dropped), small = true)
    }
  }
}

/** 요소 하나를 그린다. Tabs·Collapsible 안의 자식도 이 함수를 쓴다. [key]는 블록 안 위치(보냄·채워짐 표시용)다. */
@Composable
internal fun OpenUiNodeView(node: OpenUiNode, key: String) {
  when (node) {
    is OpenUiNode.Card -> OpenUiCardView(node, 0)
    is OpenUiNode.Stats -> StatsView(node)
    is OpenUiNode.Steps -> StepsView(node)
    is OpenUiNode.Bars -> BarsView(node)
    is OpenUiNode.Table -> TableView(node)
    is OpenUiNode.Facts -> FactsView(node)
    is OpenUiNode.Callout -> CalloutView(node)
    is OpenUiNode.Progress -> ProgressView(node)
    is OpenUiNode.Timeline -> TimelineView(node)
    is OpenUiNode.Compare -> CompareView(node)
    is OpenUiNode.Tags -> TagsView(node)
    is OpenUiNode.Sparklines -> SparklinesView(node)
    is OpenUiNode.Breakdown -> BreakdownView(node)
    is OpenUiNode.Snippet -> SnippetView(node)
    is OpenUiNode.EntityCard -> EntityCardView(node)
    is OpenUiNode.EntityList -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) { node.items.forEach { EntityCardView(it) } }
    is OpenUiNode.Button -> ButtonView(node, key, inActions = false)
    is OpenUiNode.Actions -> ActionsView(node.items, key)
    is OpenUiNode.Tabs -> TabsView(node, key)
    is OpenUiNode.Collapsible -> CollapsibleView(node, key)
    is OpenUiNode.Checklist -> ChecklistView(node, key)
    is OpenUiNode.Form -> FormView(node, key)
  }
}

// ---- 공통 조각

@Composable
internal fun MutedText(text: String, small: Boolean = false, modifier: Modifier = Modifier) {
  Text(
    OpenUiText.withoutUuid(text),
    style = if (small) MaterialTheme.typography.labelSmall else MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = modifier,
  )
}

@Composable
internal fun BodyText(text: String, modifier: Modifier = Modifier, weight: FontWeight? = null, color: Color? = null) {
  Text(
    OpenUiText.withoutUuid(text),
    style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = weight),
    color = color ?: MaterialTheme.colorScheme.onSurface,
    modifier = modifier,
  )
}

/** 상태 색. 웹 tone(good/warn/bad/wait)과 같은 뜻이며 밝기에 맞춘다. */
@Composable
internal fun toneColor(tone: OpenUiTone?): Color {
  val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
  return when (tone) {
    OpenUiTone.GOOD -> if (dark) Color(0xFF6FCF97) else Color(0xFF1E8E4E)
    OpenUiTone.WARN -> if (dark) Color(0xFFF2C94C) else Color(0xFFB7791F)
    OpenUiTone.BAD -> MaterialTheme.colorScheme.error
    OpenUiTone.WAIT -> if (dark) Color(0xFF7FB3FF) else Color(0xFF2B6CB0)
    null -> MaterialTheme.colorScheme.onSurface
  }
}

internal fun stateTone(state: OpenUiState?): OpenUiTone? = when (state) {
  OpenUiState.DONE -> OpenUiTone.GOOD
  OpenUiState.RUNNING -> OpenUiTone.WARN
  OpenUiState.WAITING -> OpenUiTone.WAIT
  OpenUiState.BLOCKED -> OpenUiTone.BAD
  OpenUiState.TODO, null -> null
}

private fun stateGlyph(state: OpenUiState?): String = when (state) {
  OpenUiState.DONE -> "✓"
  OpenUiState.RUNNING -> "◐"
  OpenUiState.WAITING -> "…"
  OpenUiState.BLOCKED -> "!"
  OpenUiState.TODO, null -> "○"
}

@Composable
internal fun Dot(color: Color, size: Int = 8) {
  Box(Modifier.size(size.dp).clip(CircleShape).background(color))
}

/** 이 기기의 클립보드에만 복사한다(전송 아님). */
@Composable
internal fun CopyText(value: String) {
  val labels = LocalOpenUiLabels.current
  val clipboard = LocalClipboardManager.current
  var copied by remember(value) { mutableStateOf(false) }
  LaunchedEffect(copied) {
    if (copied) {
      delay(1500)
      copied = false
    }
  }
  Text(
    if (copied) labels.copied else labels.copy,
    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
    color = MaterialTheme.colorScheme.primary,
    modifier = Modifier.clickable(role = Role.Button) {
      clipboard.setText(AnnotatedString(value))
      copied = true
    },
  )
}

@Composable
private fun Track(fraction: Float, color: Color, height: Int = 6) {
  Box(
    Modifier
      .fillMaxWidth()
      .height(height.dp)
      .clip(RoundedCornerShape(height.dp))
      .background(MaterialTheme.colorScheme.surfaceVariant),
  ) {
    if (fraction > 0f) {
      Box(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).height(height.dp).clip(RoundedCornerShape(height.dp)).background(color))
    }
  }
}

// ---- 데이터 요소

@Composable
private fun StatsView(node: OpenUiNode.Stats) {
  Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
    node.items.forEach { stat ->
      Column(
        modifier = Modifier
          .weight(1f)
          .clip(RoundedCornerShape(8.dp))
          .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f))
          .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        MutedText(stat.label, small = true)
        Text(
          OpenUiText.withoutUuid(stat.value),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = toneColor(stat.tone),
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        stat.note?.let { MutedText(it, small = true) }
      }
    }
  }
}

@Composable
private fun StepsView(node: OpenUiNode.Steps) {
  val labels = LocalOpenUiLabels.current
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { step ->
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        Text(stateGlyph(step.state), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Bold), color = toneColor(stateTone(step.state)), modifier = Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
          BodyText(step.label)
          step.note?.let { MutedText(it) }
        }
        MutedText(labels.states[step.state].orEmpty(), small = true)
      }
    }
  }
}

@Composable
private fun BarsView(node: OpenUiNode.Bars) {
  val max = node.items.maxOf { it.second }.takeIf { it > 0 } ?: 1.0
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { (label, value) ->
      Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth()) {
          MutedText(label, modifier = Modifier.weight(1f))
          MutedText(OpenUiText.number(value) + (node.unit?.let { " $it" } ?: ""))
        }
        Track((value / max).toFloat(), MaterialTheme.colorScheme.primary)
      }
    }
  }
}

private val OPENUI_TABLE_FADE = 24.dp
private val OPENUI_TABLE_SHADE = 20.dp
private val OPENUI_TABLE_MIN_COL = 44.dp
private val OPENUI_TABLE_MAX_COL = 220.dp
private val OPENUI_TABLE_HEADER_CAP = 140.dp
private val OPENUI_TABLE_WIDE_NATURAL_CAP = 120.dp
private const val OPENUI_TABLE_MAX_FADE_HEIGHT_PX = 4000f
private const val OPENUI_TABLE_MAX_LAYOUT_PX = 8_000_000L

internal fun openUiTableOverflowAnnouncement(
  moreOnLeft: Boolean,
  moreOnRight: Boolean,
  korean: Boolean,
): String? = when {
  moreOnLeft && moreOnRight ->
    if (korean) "양쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
    else "More content on both sides. Scroll horizontally."
  moreOnRight ->
    if (korean) "오른쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
    else "More content to the right. Scroll horizontally."
  moreOnLeft ->
    if (korean) "왼쪽에 내용이 더 있습니다. 가로로 스크롤할 수 있습니다."
    else "More content to the left. Scroll horizontally."
  else -> null
}

@Composable
private fun TableView(node: OpenUiNode.Table) {
  val colCount = maxOf(node.columns.size, node.rows.maxOfOrNull { it.size } ?: 0)
  if (colCount == 0) return

  val hasHeader = node.columns.isNotEmpty()
  val allRows = remember(node.columns, node.rows, colCount, hasHeader) {
    buildList {
      if (hasHeader) {
        add(List(colCount) { c -> keepAll(InlineText(OpenUiText.withoutUuid(node.columns.getOrElse(c) { "" }), emptyList())).text })
      }
      node.rows.forEach { row ->
        add(List(colCount) { c -> keepAll(InlineText(OpenUiText.withoutUuid(row.getOrElse(c) { "" }), emptyList())).text })
      }
    }
  }
  val bodyRowCount = node.rows.size
  val headerStyle = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
  val headerColor = MaterialTheme.colorScheme.onSurfaceVariant
  val bodyStyle = MaterialTheme.typography.bodySmall
  val bodyColor = MaterialTheme.colorScheme.onSurface
  val rowTint = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.25f)
  val shadeColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f)
  val ko = isAppKorean()
  val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl

  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val available = constraints.maxWidth
    val scroll = rememberScrollState()
    val moreOnLeft = scroll.maxValue > 0 && (if (rtl) scroll.canScrollForward else scroll.canScrollBackward)
    val moreOnRight = scroll.maxValue > 0 && (if (rtl) scroll.canScrollBackward else scroll.canScrollForward)
    val hasOverflow = moreOnLeft || moreOnRight
    val overflowHint = openUiTableOverflowAnnouncement(moreOnLeft, moreOnRight, ko)
    val canForward = scroll.maxValue > 0 && scroll.canScrollForward
    val canBackward = scroll.maxValue > 0 && scroll.canScrollBackward

    Box(
      Modifier
        .fillMaxWidth()
        .drawWithContent {
          drawContent()
          if (!hasOverflow) return@drawWithContent
          val shade = OPENUI_TABLE_SHADE.toPx().coerceAtMost(size.width / 4f)
          if (shade <= 0f) return@drawWithContent
          if (moreOnLeft) {
            drawRect(
              brush = Brush.horizontalGradient(0f to shadeColor, 1f to Color.Transparent, startX = 0f, endX = shade),
              topLeft = Offset.Zero,
              size = Size(shade, size.height),
            )
          }
          if (moreOnRight) {
            drawRect(
              brush = Brush.horizontalGradient(0f to Color.Transparent, 1f to shadeColor, startX = size.width - shade, endX = size.width),
              topLeft = Offset(size.width - shade, 0f),
              size = Size(shade, size.height),
            )
          }
        },
    ) {
      Box(
        Modifier
          .fillMaxWidth()
          .graphicsLayer {
            val masked = hasOverflow && size.height in 1f..OPENUI_TABLE_MAX_FADE_HEIGHT_PX
            compositingStrategy = if (masked) CompositingStrategy.Offscreen else CompositingStrategy.Auto
          }
          .drawWithContent {
            drawContent()
            if (!hasOverflow || size.height !in 1f..OPENUI_TABLE_MAX_FADE_HEIGHT_PX) return@drawWithContent
            val fade = OPENUI_TABLE_FADE.toPx().coerceAtMost(size.width / 4f)
            if (fade <= 0f) return@drawWithContent
            if (moreOnLeft) {
              drawRect(
                brush = Brush.horizontalGradient(0f to Color.Transparent, 1f to Color.Black, startX = 0f, endX = fade),
                topLeft = Offset.Zero,
                size = Size(fade, size.height),
                blendMode = BlendMode.DstIn,
              )
            }
            if (moreOnRight) {
              drawRect(
                brush = Brush.horizontalGradient(0f to Color.Black, 1f to Color.Transparent, startX = size.width - fade, endX = size.width),
                topLeft = Offset(size.width - fade, 0f),
                size = Size(fade, size.height),
                blendMode = BlendMode.DstIn,
              )
            }
          }
          .horizontalScroll(scroll)
          .semantics {
            overflowHint?.let { stateDescription = it }
          },
      ) {
        Layout(
          content = {
            repeat(bodyRowCount) {
              Box(Modifier.background(rowTint))
            }
            allRows.forEachIndexed { r, row ->
              val isHeaderRow = hasHeader && r == 0
              val isHintRow = r == 0
              row.forEachIndexed { c, text ->
                val cellHint = if (isHintRow && ((c == 0 && canForward) || (c == colCount - 1 && canBackward))) {
                  overflowHint
                } else {
                  null
                }
                Text(
                  text = text,
                  style = if (isHeaderRow) headerStyle else bodyStyle,
                  color = if (isHeaderRow) headerColor else bodyColor,
                  modifier = Modifier
                    .padding(horizontal = 6.dp, vertical = 4.dp)
                    .semantics {
                      cellHint?.let { stateDescription = it }
                    },
                )
              }
            }
          },
        ) { measurables, _ ->
          val totalRows = allRows.size
          val bgMeasurables = measurables.subList(0, bodyRowCount)
          val cellMeasurables = measurables.subList(bodyRowCount, measurables.size)

          val minFloor = OPENUI_TABLE_MIN_COL.roundToPx()
          val mostCap = OPENUI_TABLE_MAX_COL.roundToPx()
          val headerCap = OPENUI_TABLE_HEADER_CAP.roundToPx()
          val wideNaturalCap = OPENUI_TABLE_WIDE_NATURAL_CAP.roundToPx()
          val wide = colCount >= 4
          val minW = IntArray(colCount)
          val maxW = IntArray(colCount)
          for (r in 0 until totalRows) {
            val isHeaderRow = hasHeader && r == 0
            for (c in 0 until colCount) {
              val m = cellMeasurables[r * colCount + c]
              val most = m.maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(mostCap)
              val wordMin = m.minIntrinsicWidth(Constraints.Infinity)
              val least = when {
                isHeaderRow && wide -> minOf(most, headerCap)
                wide -> maxOf(wordMin, minOf(most, wideNaturalCap))
                else -> wordMin
              }.coerceAtLeast(minOf(minFloor, most)).coerceAtMost(mostCap)
              if (least > minW[c]) minW[c] = least
              if (most > maxW[c]) maxW[c] = most
            }
          }
          val widths = distributeColumnWidths(minW, maxW, available)
          val tableWidth = widths.sum().coerceAtMost(OPENUI_TABLE_MAX_LAYOUT_PX.toInt())

          val cellPlaceables = cellMeasurables.mapIndexed { i, m -> m.measure(Constraints.fixedWidth(widths[i % colCount])) }
          val rowHeights = IntArray(totalRows) { r -> (0 until colCount).maxOf { c -> cellPlaceables[r * colCount + c].height } }
          val rowGap = 1.dp.roundToPx().coerceAtLeast(1)
          val firstBodyRow = if (hasHeader) 1 else 0
          val bgPlaceables = bgMeasurables.mapIndexed { i, m ->
            m.measure(Constraints.fixed(tableWidth, rowHeights[firstBodyRow + i]))
          }
          val totalHeight = (rowHeights.fold(0L) { a, b -> a + b } + rowGap.toLong() * bodyRowCount)
            .coerceAtMost(OPENUI_TABLE_MAX_LAYOUT_PX).toInt()

          layout(tableWidth, totalHeight) {
            var y = 0
            for (r in 0 until totalRows) {
              if (r >= firstBodyRow) {
                bgPlaceables[r - firstBodyRow].placeRelative(0, y)
              }
              var x = 0
              for (c in 0 until colCount) {
                cellPlaceables[r * colCount + c].placeRelative(x, y)
                x += widths[c]
              }
              y += rowHeights[r]
              if (r >= firstBodyRow) {
                y += rowGap
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun FactsView(node: OpenUiNode.Facts) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { fact ->
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        MutedText(fact.label, modifier = Modifier.weight(0.38f))
        Text(
          OpenUiText.withoutUuid(fact.value),
          style = MaterialTheme.typography.bodySmall.copy(
            fontFamily = if (fact.copyable) FontFamily.Monospace else null,
            fontWeight = FontWeight.Medium,
          ),
          color = toneColor(fact.tone),
          modifier = Modifier.weight(0.62f),
        )
        // 복사는 원래 값을 그대로 이 기기 클립보드에 담는다(경로·PR·커밋).
        if (fact.copyable) CopyText(fact.value)
      }
    }
  }
}

@Composable
private fun CalloutView(node: OpenUiNode.Callout) {
  val accent = if (node.tone == null) MaterialTheme.colorScheme.outline else toneColor(node.tone)
  Row(
    Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(accent.copy(alpha = 0.10f))
      .padding(10.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Box(Modifier.width(3.dp).height(18.dp).clip(RoundedCornerShape(2.dp)).background(accent))
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
      node.title?.let { BodyText(it, weight = FontWeight.SemiBold) }
      BodyText(node.text)
    }
  }
}

@Composable
private fun ProgressView(node: OpenUiNode.Progress) {
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Row(Modifier.fillMaxWidth()) {
      BodyText(node.label, modifier = Modifier.weight(1f), weight = FontWeight.Medium)
      MutedText("${OpenUiText.number(node.done)}/${OpenUiText.number(node.total)}")
    }
    Track((node.done / node.total).toFloat(), MaterialTheme.colorScheme.primary)
    node.note?.let { MutedText(it, small = true) }
  }
}

@Composable
private fun TimelineView(node: OpenUiNode.Timeline) {
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { moment ->
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        Text(OpenUiText.withoutUuid(moment.time), style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.width(56.dp).padding(top = 2.dp))
        Box(Modifier.padding(top = 6.dp)) { Dot(toneColor(stateTone(moment.state)).let { if (moment.state == null) MaterialTheme.colorScheme.outline else it }) }
        Column(Modifier.weight(1f)) {
          BodyText(moment.label)
          moment.note?.let { MutedText(it) }
        }
      }
    }
  }
}

@Composable
private fun CompareView(node: OpenUiNode.Compare) {
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    Row(Modifier.fillMaxWidth()) {
      Spacer(Modifier.weight(0.4f))
      MutedText(node.before, small = true, modifier = Modifier.weight(0.3f))
      MutedText(node.after, small = true, modifier = Modifier.weight(0.3f))
    }
    node.items.forEach { delta ->
      Row(Modifier.fillMaxWidth()) {
        MutedText(delta.label, modifier = Modifier.weight(0.4f))
        BodyText(delta.before, modifier = Modifier.weight(0.3f), color = MaterialTheme.colorScheme.onSurfaceVariant)
        BodyText(delta.after, modifier = Modifier.weight(0.3f), weight = FontWeight.SemiBold, color = toneColor(delta.tone))
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TagsView(node: OpenUiNode.Tags) {
  FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    node.items.forEach { tag ->
      val color = if (tag.tone == null) MaterialTheme.colorScheme.onSurfaceVariant else toneColor(tag.tone)
      Text(
        OpenUiText.withoutUuid(tag.label),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
        color = color,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.12f)).padding(horizontal = 8.dp, vertical = 3.dp),
      )
    }
  }
}

@Composable
private fun SparklinesView(node: OpenUiNode.Sparklines) {
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    node.items.forEach { line ->
      val color = if (line.tone == null) MaterialTheme.colorScheme.primary else toneColor(line.tone)
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        MutedText(line.label, modifier = Modifier.weight(0.4f))
        Canvas(Modifier.weight(0.4f).height(24.dp)) {
          val min = line.values.min()
          val span = (line.values.max() - min).takeIf { it > 0 } ?: 1.0
          val step = size.width / (line.values.size - 1)
          val points = line.values.mapIndexed { i, v -> Offset(i * step, (size.height * (1 - (v - min) / span)).toFloat()) }
          points.zipWithNext().forEach { (a, b) -> drawLine(color, a, b, strokeWidth = 2.dp.toPx(), cap = StrokeCap.Round) }
        }
        MutedText(OpenUiText.number(line.values.last()) + (line.unit?.let { " $it" } ?: ""), small = true, modifier = Modifier.weight(0.2f))
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BreakdownView(node: OpenUiNode.Breakdown) {
  val total = node.segments.sumOf { it.value }
  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    BodyText(node.label, weight = FontWeight.Medium)
    Row(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp))) {
      node.segments.filter { it.value > 0 }.forEach { segment ->
        val color = if (segment.tone == null) MaterialTheme.colorScheme.outline else toneColor(segment.tone)
        Box(Modifier.weight((segment.value / total).toFloat()).height(8.dp).background(color))
      }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      node.segments.forEach { segment ->
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
          Dot(if (segment.tone == null) MaterialTheme.colorScheme.outline else toneColor(segment.tone), size = 6)
          MutedText("${segment.label} ${OpenUiText.number(segment.value)}", small = true)
        }
      }
    }
    node.note?.let { MutedText(it, small = true) }
  }
}

@Composable
private fun SnippetView(node: OpenUiNode.Snippet) {
  val surface = MaterialTheme.colorScheme.surfaceVariant
  Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(surface.copy(alpha = 0.7f)).padding(8.dp),
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      MutedText(node.label, small = true, modifier = Modifier.weight(1f))
      CopyText(node.code)
    }
    Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
      Column {
        node.code.split('\n').forEach { codeLine ->
          val color = when {
            node.kind == OpenUiSnippetKind.DIFF && codeLine.startsWith("+") -> toneColor(OpenUiTone.GOOD)
            node.kind == OpenUiSnippetKind.DIFF && codeLine.startsWith("-") -> toneColor(OpenUiTone.BAD)
            else -> MaterialTheme.colorScheme.onSurface
          }
          // 화면에는 UUID를 가리고, 복사는 원래 값을 담는다.
          Text(OpenUiText.withoutUuid(codeLine), style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp), color = color, softWrap = false)
        }
      }
    }
  }
}
