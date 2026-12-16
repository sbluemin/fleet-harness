package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val LocalOpenUiLabels = staticCompositionLocalOf { OpenUiLabels.EN }

/**
 * AI 응답 본문. `openui-lang`/`openui` 펜스는 네이티브 카드로 그리고, 그 밖의 글은 [markdown]에 그대로 넘긴다.
 *
 * 사령관·지휘관 화자에만 쓴다. 사람·구성원 글은 기존 평문 렌더를 유지한다.
 *
 * 읽기 전용이다: 전송·초안·열기 포트가 없고 단추·폼·체크리스트는 동작을 글로만 보인다.
 * OpenUI 펜스가 없으면 [markdown]을 원문 그대로 한 번만 부른다(기존 렌더와 같다).
 */
@Composable
fun OpenUiMessageBody(
  raw: String,
  streaming: Boolean = false,
  modifier: Modifier = Modifier,
  markdown: @Composable (String) -> Unit,
) {
  val segments = remember(raw) { splitOpenUiSegments(raw) }
  val single = segments.singleOrNull()
  if (single is OpenUiSegment.Markdown && single.text == raw) {
    markdown(raw)
    return
  }
  val labels = OpenUiLabels.forLanguage(isAppKorean())
  CompositionLocalProvider(LocalOpenUiLabels provides labels) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
      segments.forEach { segment ->
        when (segment) {
          is OpenUiSegment.Markdown -> markdown(segment.text)
          is OpenUiSegment.Block -> {
            val verdict = remember(segment, streaming) {
              when {
                segment.closed -> judgeOpenUi(segment.source, final = true)
                streaming -> OpenUiVerdict.Pending
                else -> OpenUiVerdict.Fallback(OpenUiFallbackReason.INCOMPLETE)
              }
            }
            OpenUiBlockView(segment.source, verdict)
          }
        }
      }
    }
  }
}

@Composable
private fun OpenUiBlockView(source: String, verdict: OpenUiVerdict) {
  when (verdict) {
    is OpenUiVerdict.Render -> OpenUiCardView(verdict.card, verdict.dropped)
    OpenUiVerdict.Pending -> OpenUiPendingView()
    is OpenUiVerdict.Fallback -> OpenUiFallbackView(source, verdict.reason)
  }
}

@Composable
private fun OpenUiPendingView() {
  val labels = LocalOpenUiLabels.current
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    modifier = Modifier.padding(vertical = 4.dp),
  ) {
    CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.5.dp)
    Text(labels.pending, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

/** 확정됐지만 그릴 수 없는 블록 — 이유 한 줄과 접힌 원문. 원문은 사람이 펼칠 때만 보인다. */
@Composable
private fun OpenUiFallbackView(source: String, reason: OpenUiFallbackReason) {
  val labels = LocalOpenUiLabels.current
  var expanded by rememberSaveable(source) { mutableStateOf(false) }
  OpenUiSurface {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(
        labels.fallbackTitle,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
      )
      Text(
        labels.fallbackReasons[reason].orEmpty(),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      if (source.isNotBlank()) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          Text(
            if (expanded) labels.hideSource else labels.showSource,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.clickable(role = Role.Button) { expanded = !expanded },
          )
          if (expanded) CopyText(source)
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
                source,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp),
                color = MaterialTheme.colorScheme.onSurface,
              )
            }
          }
        }
      }
    }
  }
}

/** OpenUI 카드와 대체 표시가 함께 쓰는 테두리 면. */
@Composable
internal fun OpenUiSurface(content: @Composable () -> Unit) {
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(12.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Box(Modifier.padding(12.dp)) { content() }
  }
}
