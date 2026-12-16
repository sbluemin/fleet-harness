package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 웹 `.markdown-body table`(6272638ac styles.css 351~420)의 좁은 화면 규칙을 따른 네이티브 표.
 * - 칸 폭은 브라우저 자동 표 배치와 같다: 열마다 최소(가장 긴 어절)·최대(한 줄) 폭을 재고, 자리가 남으면 최대 폭,
 *   모자라면 최소 폭을 지킨 채 남는 폭을 (최대-최소) 비율로 나눈다. 최소 폭의 합이 자리보다 크면 표 안에서 가로로 스크롤한다.
 * - 칸 글은 어절 경계에서만 줄을 바꾼다(keep-all). 열이 넷 이상이면 머리칸은 한 줄로 두고, 셋 이하면 문장형 머리칸만 줄을 바꾼다.
 * - 행마다 아래 가는 선, 머리칸은 보통보다 굵게. 정렬은 구분줄의 `:`를 따른다(웹 CSS는 모두 왼쪽 — 남은 차이로 보고).
 */
private val MAX_CELL_MIN_WIDTH = 280.dp
private val MAX_CELL_MAX_WIDTH = 420.dp
private const val MAX_LAYOUT_PX = 8_000_000L

@Composable
internal fun MarkdownTableView(table: MarkdownTable, modifier: Modifier = Modifier) {
  // A chat bubble can be drawn with a background modifier rather than a Material Surface.
  val ink = MaterialTheme.colorScheme.onSurface
  val hairline = ink.copy(alpha = 0.16f)
  val codeBackground = ink.copy(alpha = 0.06f)
  val linkColor = MaterialTheme.colorScheme.primary
  val bodyStyle = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, lineHeight = 20.sp, color = ink)
  val headerStyle = bodyStyle.copy(fontWeight = FontWeight.Medium)
  val nowrapHeader = table.columnCount >= 4
  val cells = remember(table, codeBackground, linkColor) {
    (listOf(table.header) + table.rows).map { row ->
      row.map { cell -> keepAll(parseInline(cell)).toAnnotated(codeBackground, linkColor) }
    }
  }
  val aligns = remember(table) {
    table.align.map {
      when (it) {
        TableAlign.CENTER -> TextAlign.Center
        TableAlign.RIGHT -> TextAlign.End
        TableAlign.LEFT, TableAlign.NONE -> TextAlign.Start
      }
    }
  }

  BoxWithConstraints(modifier.fillMaxWidth()) {
    val available = constraints.maxWidth
    Box(Modifier.horizontalScroll(rememberScrollState())) {
      Layout(
        content = {
          cells.forEachIndexed { r, row ->
            row.forEachIndexed { c, text ->
              Text(
                text = text,
                style = if (r == 0) headerStyle else bodyStyle,
                textAlign = aligns.getOrElse(c) { TextAlign.Start },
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

        // 칸 폭 상한: 끊을 자리 없는 긴 토큰이 표를 끝없이 넓히지 않게 한다(그보다 긴 토큰은 칸 안에서 강제로 꺾인다).
        // 표 폭은 열 24 × 상한 안이라 Constraints가 표현할 수 있는 범위에 든다.
        val leastCap = MAX_CELL_MIN_WIDTH.roundToPx()
        val mostCap = MAX_CELL_MAX_WIDTH.roundToPx()
        val minW = IntArray(columns)
        val maxW = IntArray(columns)
        for (r in 0 until rowCount) {
          for (c in 0 until columns) {
            val m = cellMeasurables[r * columns + c]
            val most = m.maxIntrinsicWidth(Constraints.Infinity).coerceAtMost(mostCap)
            // 열이 넷 이상이면 머리칸은 한 줄 — 머리칸의 최소 폭이 곧 한 줄 폭이다(상한 안에서).
            val least = (if (r == 0 && nowrapHeader) most else m.minIntrinsicWidth(Constraints.Infinity)).coerceAtMost(leastCap)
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
        // 칸 글자·칸 수 상한(MarkdownTableLimits)으로 높이도 유한하지만, 레이아웃 크기 한도(2^24) 안으로 한 번 더 묶는다.
        val totalHeight = (rowHeights.fold(0L) { a, b -> a + b } + lineHeight.toLong() * rowCount).coerceAtMost(MAX_LAYOUT_PX).toInt()

        layout(tableWidth.coerceAtMost(MAX_LAYOUT_PX.toInt()), totalHeight) {
          var y = 0
          for (r in 0 until rowCount) {
            var x = 0
            for (c in 0 until columns) {
              placeables[r * columns + c].place(x, y)
              x += widths[c]
            }
            y += rowHeights[r]
            dividerPlaceables[r].place(0, y)
            y += lineHeight
          }
        }
      }
    }
  }
}
