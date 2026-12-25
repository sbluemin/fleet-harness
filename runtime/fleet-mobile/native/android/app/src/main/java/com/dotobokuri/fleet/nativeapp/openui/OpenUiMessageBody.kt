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
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import kotlinx.coroutines.delay
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.card
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import androidx.compose.ui.unit.sp

internal val LocalOpenUiLabels = staticCompositionLocalOf { OpenUiLabels.EN }

/** 메시지 전역 참조 링크 정의, 포트, 스트리밍 여부를 하위 [MarkdownBody]·[MarkdownTableView]에 전달한다. */
internal data class MarkdownRenderContext(
  val refs: Map<String, String> = emptyMap(),
  val ports: OpenUiPorts = OpenUiPorts(),
  val streaming: Boolean = false,
)

internal val LocalMarkdownContext = compositionLocalOf { MarkdownRenderContext() }

/**
 * 블록 하나의 동작 상태. 보냄·채워짐 표시는 Compose 상태로 두고, 실행 판정은 매번 [OpenUiActionGate]로 한다.
 * [sentKey]는 rememberSaveable로 보존해 목록 밖으로 스크롤했다 돌아와도 블록당 전송 1회가 유지된다.
 */
internal class OpenUiBlockState(
  val final: Boolean,
  val ports: OpenUiPorts,
  private val openExternal: (String) -> Unit,
  private val sent: MutableState<String?>,
  private val drafted: MutableState<String?>,
) {
  val sentKey: String? get() = sent.value
  val draftedKey: String? get() = drafted.value
  val gate: OpenUiActionGate get() = OpenUiActionGate(final, ports, openExternal, sent.value)

  fun send(key: String, message: String, max: Int) {
    // 클릭 처리는 한 스레드에서 차례로 돈다. 첫 전송이 sent를 세우면 다음 탭의 문지기는 이미 잠겨 있다.
    if (gate.send(key, message, max)) sent.value = key
  }

  fun draft(key: String, message: String, max: Int) {
    if (gate.draft(message, max)) drafted.value = key
  }

  fun open(raw: String) {
    gate.open(raw)
  }
}

internal val LocalOpenUiBlock = staticCompositionLocalOf<OpenUiBlockState> {
  OpenUiBlockState(false, OpenUiPorts(), {}, mutableStateOf(null), mutableStateOf(null))
}

/**
 * AI 응답 본문. `openui-lang`/`openui` 펜스는 네이티브 카드로, GFM 표는 네이티브 표로 그리고, 그 밖의 글은 [markdown]에 그대로 넘긴다.
 *
 * 사령관·지휘관 화자에만 쓴다. 사람·구성원 글은 기존 평문 렌더를 유지한다.
 *
 * 동작은 웹과 같다: 확정 메시지(`streaming == false`)에서만, 전송은 블록당 한 번, 초안은 입력창만 채운다.
 * 전송·초안·내부 대상 열기는 화면이 [ports]로 준다. 정식 https는 이 렌더러가 직접 외부 브라우저로 연다.
 * OpenUI 펜스와 표가 없으면 [markdown]을 원문 그대로 한 번만 부른다(기존 렌더와 같다).
 */
@Composable
fun OpenUiMessageBody(
  raw: String,
  streaming: Boolean = false,
  modifier: Modifier = Modifier,
  ports: OpenUiPorts = OpenUiPorts(),
  markdown: @Composable (String) -> Unit,
) {
  val messageRefs = remember(raw) { extractReferenceDefinitions(raw) }
  val segments = remember(raw) { splitMessageSegments(raw) }
  val linkPreviews = remember(segments, messageRefs, ports) {
    extractMessageLinkPreviews(segments, messageRefs, ports)
  }
  val mdContext = remember(messageRefs, ports, streaming) {
    MarkdownRenderContext(refs = messageRefs, ports = ports, streaming = streaming)
  }
  val single = segments.singleOrNull()
  if (single is MessageSegment.Markdown && single.text == raw && linkPreviews.isEmpty()) {
    CompositionLocalProvider(LocalMarkdownContext provides mdContext) {
      markdown(raw)
    }
    return
  }
  val labels = OpenUiLabels.forLanguage(isAppKorean())
  CompositionLocalProvider(
    LocalOpenUiLabels provides labels,
    LocalMarkdownContext provides mdContext,
  ) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
      segments.forEach { segment ->
        when (segment) {
          is MessageSegment.Markdown -> markdown(segment.text)
          is MessageSegment.Frontmatter -> FrontmatterCard(segment.entries)
          is MessageSegment.Table -> MarkdownTableView(segment.table, refs = messageRefs, ports = ports)
          is MessageSegment.OpenUi -> {
            val verdict = remember(segment, streaming) {
              when {
                segment.closed -> judgeOpenUi(segment.source, final = true)
                streaming -> OpenUiVerdict.Pending
                else -> OpenUiVerdict.Fallback(OpenUiFallbackReason.INCOMPLETE)
              }
            }
            OpenUiBlockView(segment.source, verdict, final = segment.closed && !streaming, ports = ports)
          }
        }
      }
      if (linkPreviews.isNotEmpty()) {
        LinkDestinationPreviewStrip(linkPreviews, ports)
      }
    }
  }
}

@Composable
private fun OpenUiBlockView(source: String, verdict: OpenUiVerdict, final: Boolean, ports: OpenUiPorts) {
  when (verdict) {
    is OpenUiVerdict.Render -> {
      val uriHandler = LocalUriHandler.current
      val sent = rememberSaveable(source) { mutableStateOf<String?>(null) }
      val drafted = remember(source) { mutableStateOf<String?>(null) }
      LaunchedEffect(drafted.value) {
        if (drafted.value != null) {
          delay(1800)
          drafted.value = null
        }
      }
      val openExternal: (String) -> Unit = { url ->
        // 정식 https만 여기로 온다(OpenUiActionGate.route). 외부 앱이 없어도 화면은 그대로 둔다.
        if (OpenUiText.canonicalHttps(url) != null) runCatching { uriHandler.openUri(url) }
      }
      val state = OpenUiBlockState(final, ports, openExternal, sent, drafted)
      CompositionLocalProvider(LocalOpenUiBlock provides state) {
        OpenUiCardView(verdict.card, verdict.dropped)
      }
    }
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
    color = LocalFleetTokens.current.card,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Box(Modifier.padding(16.dp)) { content() }
  }
}

/** 메시지 첫머리 메타데이터(웹 `dl.frontmatter`). 값은 서식 없이 글자 그대로. */
@Composable
private fun FrontmatterCard(entries: List<FrontmatterEntry>) {
  OpenUiSurface {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      entries.forEach { entry ->
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          Text(
            entry.key,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.widthIn(max = 120.dp),
          )
          Text(entry.value, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface)
        }
      }
    }
  }
}
