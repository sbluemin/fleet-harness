package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** 정제된 카드 하나. 뺀 요소가 있으면 하단에 개수를, 동작 요소가 있으면 읽기 전용 안내를 적는다. */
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
      card.children.forEach { OpenUiNodeView(it) }
      if (dropped > 0 || card.hasInteractive()) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
          if (card.hasInteractive()) MutedText(labels.readOnly, small = true)
          if (dropped > 0) MutedText(labels.omitted(dropped), small = true)
        }
      }
    }
  }
}

/** 요소 하나를 그린다. Tabs·Collapsible 안의 자식도 이 함수를 쓴다. */
@Composable
internal fun OpenUiNodeView(node: OpenUiNode) {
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
    is OpenUiNode.Button -> ActionsView(listOf(node))
    is OpenUiNode.Actions -> ActionsView(node.items)
    is OpenUiNode.Tabs -> TabsView(node)
    is OpenUiNode.Collapsible -> CollapsibleView(node)
    is OpenUiNode.Checklist -> ChecklistView(node)
    is OpenUiNode.Form -> FormView(node)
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

@Composable
private fun TableView(node: OpenUiNode.Table) {
  val cell = Modifier.width(112.dp).padding(horizontal = 6.dp, vertical = 4.dp)
  Column(Modifier.horizontalScroll(rememberScrollState())) {
    Row {
      node.columns.forEach { column ->
        Text(OpenUiText.withoutUuid(column), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = cell)
      }
    }
    node.rows.forEach { row ->
      Row(Modifier.background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.25f))) {
        row.forEach { value -> Text(OpenUiText.withoutUuid(value), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface, modifier = cell) }
      }
      Spacer(Modifier.height(1.dp))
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
