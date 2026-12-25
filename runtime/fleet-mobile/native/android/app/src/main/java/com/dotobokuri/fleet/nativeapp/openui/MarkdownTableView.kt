package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph
import com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveModesSnapshot
import com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyphInlineContent
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean

/**
 * 웹 `.markdown-body table`(6272638ac styles.css 351~420)의 좁은 화면 규칙을 따른 네이티브 표.
 * - 최대 64열·5,000칸까지 가로 스크롤 네이티브 표로 렌더링하고, 60행 단위로 페이지네이션(`더 보기`/`전체 보기`)해
 *   모든 행과 긴 칸(2,000자 초과 포함)을 누락 없이 읽을 수 있게 한다.
 * - 초대형 표(64열 초과 또는 5,000칸 초과)는 원문 펼치기·복사 카드로 대체해 원문 유실을 막는다.
 */
private val MAX_CELL_MIN_WIDTH = 280.dp
private val MAX_CELL_MAX_WIDTH = 420.dp
/** 열 넷 이상일 때 본문 칸을 한 줄로 지켜 주는 자연 폭 상한. 이보다 긴 칸은 이 폭에서 줄을 바꾼다. */
private val WIDE_CELL_NATURAL_CAP = 160.dp
/** 가로로 넘치는 쪽 가장자리 페이드 폭. */
private val OVERFLOW_FADE = 24.dp
private const val MAX_FADE_MASK_HEIGHT_PX = 4000f
private const val MAX_LAYOUT_PX = 8_000_000L

@Composable
internal fun MarkdownTableView(
  table: MarkdownTable,
  modifier: Modifier = Modifier,
  refs: Map<String, String> = emptyMap(),
  ports: OpenUiPorts = OpenUiPorts(),
) {
  val ko = isAppKorean()
  if (table.oversized) {
    OversizedTableFallbackCard(table.raw, ko, modifier)
    return
  }

  val totalBodyRows = table.rows.size
  var visibleBodyRows by rememberSaveable(table.raw.hashCode(), totalBodyRows) {
    mutableIntStateOf(minOf(totalBodyRows, MarkdownTableLimits.INITIAL_VISIBLE_ROWS))
  }
  val displayedRows = remember(table.rows, visibleBodyRows) {
    if (visibleBodyRows >= totalBodyRows) table.rows else table.rows.take(visibleBodyRows)
  }

  val ink = MaterialTheme.colorScheme.onSurface
  val hairline = ink.copy(alpha = 0.16f)
  val codeBackground = ink.copy(alpha = 0.06f)
  val linkColor = MaterialTheme.colorScheme.primary
  val bodyStyle = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, lineHeight = 20.sp, color = ink)
  val headerStyle = bodyStyle.copy(fontWeight = FontWeight.Medium)
  val nowrapHeader = table.columnCount >= 4
  val parsedCells = remember(table.header, displayedRows, refs) {
    (listOf(table.header) + displayedRows).map { row ->
      row.map { cell -> keepAll(parseInline(cell, refs, shortenBareUrls = true)) }
    }
  }
  val tableObjectiveIds = remember(parsedCells) {
    parsedCells.flatten().flatMap { cell ->
      cell.spans.filter { it.style == InlineStyle.OBJECTIVE_LINK }
        .mapNotNull { it.url?.let(::parseObjectiveLinkId) }
    }.distinct()
  }
  val directModes = remember(tableObjectiveIds, ports) {
    tableObjectiveIds.mapNotNull { id ->
      runCatching { ports.resolveObjective(id)?.executionMode }.getOrNull()
        ?.takeIf(String::isNotBlank)?.let { id to it }
    }.toMap()
  }
  val fetchedModes = rememberObjectiveModesSnapshot(tableObjectiveIds.filter { it !in directModes })
  val objectiveGlyphs = remember(tableObjectiveIds, directModes, fetchedModes) {
    tableObjectiveIds.mapNotNull { id -> objectiveGlyph(directModes[id] ?: fetchedModes[id])?.let { id to it } }.toMap()
  }
  val cells = remember(parsedCells, codeBackground, linkColor, ports, objectiveGlyphs, ko) {
    parsedCells.map { row ->
      row.map { parsed ->
        parsed.toAnnotated(codeBackground, linkColor, ports, objectiveGlyphs = objectiveGlyphs, korean = ko)
      }
    }
  }
  val tableInlineContent = remember(objectiveGlyphs, linkColor) {
    if (objectiveGlyphs.isEmpty()) emptyMap() else objectiveGlyphInlineContent(linkColor)
  }
  val aligns = remember(table.align) {
    table.align.map {
      when (it) {
        TableAlign.CENTER -> TextAlign.Center
        TableAlign.RIGHT -> TextAlign.End
        TableAlign.LEFT, TableAlign.NONE -> TextAlign.Start
      }
    }
  }

  Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
      val available = constraints.maxWidth
      val scroll = rememberScrollState()
      Box(
        Modifier
          .graphicsLayer {
            val masked = scroll.maxValue > 0 && size.height in 1f..MAX_FADE_MASK_HEIGHT_PX
            compositingStrategy = if (masked) CompositingStrategy.Offscreen else CompositingStrategy.Auto
          }
          .drawWithContent {
            drawContent()
            if (scroll.maxValue <= 0 || size.height !in 1f..MAX_FADE_MASK_HEIGHT_PX) return@drawWithContent
            val fade = OVERFLOW_FADE.toPx().coerceAtMost(size.width / 4f)
            if (fade <= 0f) return@drawWithContent
            val rtl = layoutDirection == LayoutDirection.Rtl
            val moreOnLeft = if (rtl) scroll.canScrollForward else scroll.canScrollBackward
            val moreOnRight = if (rtl) scroll.canScrollBackward else scroll.canScrollForward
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
          .horizontalScroll(scroll),
      ) {
        Layout(
          content = {
            cells.forEachIndexed { r, row ->
              row.forEachIndexed { c, text ->
                Text(
                  text = text,
                  style = if (r == 0) headerStyle else bodyStyle,
                  textAlign = aligns.getOrElse(c) { TextAlign.Start },
                  inlineContent = tableInlineContent,
                  modifier = Modifier.padding(start = if (c == 0) 0.dp else 6.dp, end = 10.dp, top = 6.dp, bottom = 6.dp),
                )
              }
            }
            repeat(cells.size) { Box(Modifier.background(hairline)) }
          },
        ) { measurables, _ ->
          val columns = table.columnCount
          val rowCount = cells.size
          val cellMeasurables = measurables.subList(0, columns * rowCount)
          val dividers = measurables.subList(columns * rowCount, measurables.size)

          val leastCap = MAX_CELL_MIN_WIDTH.roundToPx()
          val mostCap = MAX_CELL_MAX_WIDTH.roundToPx()
          val naturalCap = WIDE_CELL_NATURAL_CAP.roundToPx()
          val minW = IntArray(columns)
          val maxW = IntArray(columns)
          for (r in 0 until rowCount) {
            for (c in 0 until columns) {
              val m = cellMeasurables[r * columns + c]
              val most = m.maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(mostCap)
              val wordMin = m.minIntrinsicWidth(Constraints.Infinity)
              val least = when {
                r == 0 && nowrapHeader -> most
                nowrapHeader -> maxOf(wordMin, minOf(most, naturalCap))
                else -> wordMin
              }.coerceAtMost(leastCap)
              if (least > minW[c]) minW[c] = least
              if (most > maxW[c]) maxW[c] = most
            }
          }
          val widths = distributeColumnWidths(minW, maxW, available)
          val tableWidth = widths.sum()

          val placeables = cellMeasurables.mapIndexed { i, m -> m.measure(Constraints.fixedWidth(widths[i % columns])) }
          val rowHeights = IntArray(rowCount) { r -> (0 until columns).maxOf { c -> placeables[r * columns + c].height } }
          val lineHeight = 1.dp.roundToPx().coerceAtLeast(1)
          val dividerPlaceables = dividers.map { it.measure(Constraints.fixed(tableWidth, lineHeight)) }
          val totalHeight = (rowHeights.fold(0L) { a, b -> a + b } + lineHeight.toLong() * rowCount).coerceAtMost(MAX_LAYOUT_PX).toInt()

          layout(tableWidth.coerceAtMost(MAX_LAYOUT_PX.toInt()), totalHeight) {
            var y = 0
            for (r in 0 until rowCount) {
              var x = 0
              for (c in 0 until columns) {
                placeables[r * columns + c].placeRelative(x, y)
                x += widths[c]
              }
              y += rowHeights[r]
              dividerPlaceables[r].placeRelative(0, y)
              y += lineHeight
            }
          }
        }
      }
    }

    if (visibleBodyRows < totalBodyRows) {
      val remaining = totalBodyRows - visibleBodyRows
      val nextChunk = minOf(remaining, MarkdownTableLimits.ROW_PAGE_SIZE)
      Row(
        modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Text(
          text = if (ko) "더 보기 (+${nextChunk}행)" else "Show more (+$nextChunk rows)",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.primary,
          modifier = Modifier.clickable(role = Role.Button) {
            visibleBodyRows = minOf(totalBodyRows, visibleBodyRows + MarkdownTableLimits.ROW_PAGE_SIZE)
          },
        )
        Text(
          text = if (ko) "전체 보기 (${totalBodyRows}행)" else "Show all ($totalBodyRows rows)",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.clickable(role = Role.Button) {
            visibleBodyRows = totalBodyRows
          },
        )
      }
    }
  }
}

@Composable
private fun OversizedTableFallbackCard(
  raw: String,
  ko: Boolean,
  modifier: Modifier = Modifier,
) {
  val clipboard = LocalClipboardManager.current
  var expanded by rememberSaveable(raw.hashCode()) { mutableStateOf(false) }
  var copied by remember(raw) { mutableStateOf(false) }
  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(10.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(
        text = if (ko) "초대형 표 (원문으로 보기)" else "Oversized table (view raw)",
        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
      )
      Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
          text = if (expanded) (if (ko) "원문 숨기기" else "Hide raw") else (if (ko) "원문 보기" else "View raw"),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.primary,
          modifier = Modifier.clickable(role = Role.Button) { expanded = !expanded },
        )
        Text(
          text = if (copied) (if (ko) "복사됨" else "Copied") else (if (ko) "복사" else "Copy"),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.clickable(role = Role.Button) {
            clipboard.setText(AnnotatedString(raw))
            copied = true
          },
        )
      }
      if (expanded) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 240.dp)
            .verticalScroll(rememberScrollState())
            .horizontalScroll(rememberScrollState()),
        ) {
          SelectionContainer {
            Text(
              text = raw,
              style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp),
              color = MaterialTheme.colorScheme.onSurface,
              softWrap = false,
            )
          }
        }
      }
    }
  }
}
