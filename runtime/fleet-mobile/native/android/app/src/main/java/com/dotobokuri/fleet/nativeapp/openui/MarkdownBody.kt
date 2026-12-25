package com.dotobokuri.fleet.nativeapp.openui

import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import com.dotobokuri.fleet.nativeapp.chatfile.ChatFileStrings
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveGlyph
import com.dotobokuri.fleet.nativeapp.objectives.appendObjectiveGlyph
import com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyph
import com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveModesSnapshot
import com.dotobokuri.fleet.nativeapp.objectives.objectiveGlyphInlineContent
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean

/**
 * AI 응답의 마크다운 본문(표·OpenUI 밖). 사령관·지휘관·TF 대화가 같은 서식을 쓴다.
 * 블록은 [parseMarkdownDocument], 인라인은 [parseInline].
 * - 외부 링크는 [safeLinkUrl]을 통과한 주소만 누를 수 있고, 누를 때만 기기 브라우저로 연다.
 * - 목표 링크(`objective:<uuid>`)는 [OpenUiPorts.canOpen]이 허용할 때만 앱 내 목표 상세로 이동한다.
 * - 파일 링크는 경로·행·열을 보존한 코드 표기다. 화면이 [OpenUiPorts.openFile]을 준 메시지에서만 누를 수 있고,
 *   그 밖에서는 비클릭으로 남는다. 미해결 위키 링크(`[[wiki:id]]`)는 원문 평문으로 남긴다.
 * - 이미지는 페어링된 콘솔 출처와 안전한 로컬 래스터 data URI만 디코딩하고, 제3자 외부 이미지는 자동 다운로드하지 않는다.
 * - Mermaid 펜스는 순수 네이티브 Canvas로 그리며, 코드 블록은 O(n) 문법 색상을 적용한다.
 */
@Composable
fun MarkdownBody(
  text: String,
  style: TextStyle,
  color: Color,
  modifier: Modifier = Modifier,
) {
  val ctx = LocalMarkdownContext.current
  val document = remember(text, ctx.streaming) { parseMarkdownDocument(text, streaming = ctx.streaming) }
  val mergedRefs = remember(ctx.refs, document.refs) {
    if (ctx.refs.isEmpty()) document.refs
    else if (document.refs.isEmpty()) ctx.refs
    else document.refs + ctx.refs
  }
  val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
  val palette = MarkdownPalette(
    ink = color,
    codeInline = color.copy(alpha = 0.08f),
    codeBlock = if (dark) Color(0xFF161616) else Color(0xFFEAECEF),
    link = MaterialTheme.colorScheme.primary,
    rule = MaterialTheme.colorScheme.outlineVariant,
    quoteBar = MaterialTheme.colorScheme.primary.copy(alpha = 0.65f),
    dark = dark,
    refs = mergedRefs,
    ports = ctx.ports,
  )
  // Full-size replies breathe; compact uses keep their tighter rhythm.
  Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(if (style.isReplySize) 16.dp else 8.dp)) {
    MdBlocks(document.blocks, style, palette, depth = 0)
  }
}

internal data class MarkdownPalette(
  val ink: Color,
  val codeInline: Color,
  val codeBlock: Color,
  val link: Color,
  val rule: Color,
  val quoteBar: Color,
  val dark: Boolean = false,
  /** 메시지 전역 + 현재 구간의 참조형 링크 정의. */
  val refs: Map<String, String> = emptyMap(),
  val ports: OpenUiPorts = OpenUiPorts(),
)

@Composable
private fun MdBlocks(blocks: List<MdBlock>, style: TextStyle, palette: MarkdownPalette, depth: Int) {
  blocks.forEach { block -> MdBlockView(block, style, palette, depth) }
}

@Composable
private fun InlineText(source: String, style: TextStyle, palette: MarkdownPalette, modifier: Modifier = Modifier) {
  val ko = isAppKorean()
  val parsed = remember(source, palette.refs) { parseInline(source, palette.refs, shortenBareUrls = true) }
  val objectiveLinkIds = remember(parsed) {
    parsed.spans
      .filter { it.style == InlineStyle.OBJECTIVE_LINK }
      .mapNotNull { span -> span.url?.let(::parseObjectiveLinkId) }
      .distinct()
  }
  val directResolvedModes = remember(objectiveLinkIds, palette.ports) {
    objectiveLinkIds.mapNotNull { id ->
      runCatching { palette.ports.resolveObjective(id)?.executionMode }.getOrNull()
        ?.takeIf(String::isNotBlank)
        ?.let { id to it }
    }.toMap()
  }
  val unresolvedIds = remember(objectiveLinkIds, directResolvedModes) {
    objectiveLinkIds.filter { it !in directResolvedModes }
  }
  val fetchedModes = rememberObjectiveModesSnapshot(unresolvedIds)
  val objectiveGlyphs = remember(objectiveLinkIds, directResolvedModes, fetchedModes) {
    objectiveLinkIds.mapNotNull { id -> objectiveGlyph(directResolvedModes[id] ?: fetchedModes[id])?.let { id to it } }.toMap()
  }
  val annotated = remember(parsed, palette.codeInline, palette.link, palette.ports, objectiveGlyphs, ko) {
    parsed.toAnnotated(palette.codeInline, palette.link, palette.ports, objectiveGlyphs = objectiveGlyphs, korean = ko)
  }
  val inlineContent = remember(objectiveGlyphs, palette.link, palette.ink, parsed, palette.ports) {
    if (objectiveGlyphs.isEmpty()) {
      emptyMap()
    } else {
      val hasOpenableGlyph = parsed.spans.any { span ->
        span.style == InlineStyle.OBJECTIVE_LINK &&
          span.url?.let(::parseObjectiveLinkId) in objectiveGlyphs &&
          runCatching { palette.ports.canOpen(span.url.orEmpty()) }.getOrDefault(false)
      }
      objectiveGlyphInlineContent(if (hasOpenableGlyph) palette.link else palette.ink)
    }
  }
  // Clickable file links also get a named accessibility action carrying the path, line and column.
  val openFile = palette.ports.openFile
  val strings = ChatFileStrings(ko)
  val fileActions = remember(parsed, openFile, strings) {
    if (openFile == null) emptyList()
    else parsed.spans.mapNotNull { it.fileRef.takeIf { _ -> it.style == InlineStyle.FILE_REF } }.distinct().map { ref ->
      CustomAccessibilityAction(strings.openFileAction(formatFileRef(ref))) { openFile(ref); true }
    }
  }
  Text(
    text = annotated,
    style = style,
    color = palette.ink,
    inlineContent = inlineContent,
    modifier = if (fileActions.isEmpty()) modifier else modifier.semantics { customActions = fileActions },
  )
}

@Composable
private fun MdBlockView(block: MdBlock, style: TextStyle, palette: MarkdownPalette, depth: Int) {
  when (block) {
    is MdBlock.Paragraph -> {
      val pieces = remember(block.text, palette.refs) { splitParagraphImages(block.text, palette.refs) }
      if (pieces.size == 1 && pieces[0] is ParagraphPiece.Text) {
        InlineText((pieces[0] as ParagraphPiece.Text).markdown, style, palette)
      } else {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          pieces.forEach { piece ->
            when (piece) {
              is ParagraphPiece.Text -> InlineText(piece.markdown, style, palette)
              is ParagraphPiece.Image -> MarkdownImageBlock(piece.alt, piece.src, palette.ports)
            }
          }
        }
      }
    }
    is MdBlock.Heading -> {
      val sized = if (style.isReplySize) {
        when (block.level) {
          1 -> style.copy(fontSize = 24.sp, lineHeight = 32.sp)
          2 -> style.copy(fontSize = 22.sp, lineHeight = 30.sp)
          else -> style
        }
      } else {
        style.copy(fontSize = style.fontSize * when (block.level) { 1 -> 1.22f; 2 -> 1.12f; 3 -> 1.05f; else -> 1f })
      }
      InlineText(
        block.text,
        sized.copy(fontWeight = if (block.level <= 4) FontWeight.SemiBold else FontWeight.Medium),
        if (block.level == 6) palette.copy(ink = palette.ink.copy(alpha = 0.75f)) else palette,
        Modifier.semantics { heading() },
      )
    }
    is MdBlock.Quote -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Box(
        Modifier
          .width(3.dp)
          .defaultMinSize(minHeight = 20.dp)
          .clip(RoundedCornerShape(2.dp))
          .background(palette.quoteBar),
      )
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        MdBlocks(block.blocks, style.copy(fontSize = style.fontSize * 0.95f), palette.copy(ink = palette.ink.copy(alpha = 0.86f)), depth + 1)
      }
    }
    is MdBlock.Rule -> HorizontalDivider(color = palette.rule, modifier = Modifier.padding(vertical = 4.dp))
    is MdBlock.Code -> CodeBlock(block, style, palette)
    is MdBlock.Mermaid -> MermaidBlockView(block.source)
    is MdBlock.Table -> MarkdownTableView(block.table, refs = palette.refs, ports = palette.ports)
    is MdBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      block.items.forEachIndexed { index, item ->
        val marker = when {
          item.task == true -> "☑"
          item.task == false -> "☐"
          block.ordered -> "${block.start + index}."
          else -> when (depth % 3) { 0 -> "•"; 1 -> "◦"; else -> "▪" }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(
            text = marker,
            style = style.copy(fontWeight = FontWeight.Medium),
            color = palette.ink.copy(alpha = 0.7f),
            modifier = Modifier.widthIn(min = if (block.ordered) 18.dp else 10.dp),
          )
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val ink = if (item.task == true) palette.copy(ink = palette.ink.copy(alpha = 0.6f)) else palette
            MdBlocks(item.blocks, style, ink, depth + 1)
          }
        }
      }
    }
  }
}

private val TextStyle.isReplySize: Boolean get() = fontSize.value >= 16f

@Composable
private fun CodeBlock(block: MdBlock.Code, style: TextStyle, palette: MarkdownPalette) {
  val clipboard = LocalClipboardManager.current
  var copied by remember(block) { mutableStateOf(false) }
  val ko = isAppKorean()
  val highlighted = remember(block.language, block.content, palette.dark, palette.ink) {
    highlightCode(block.content, block.language, palette.dark)
  }
  Surface(color = palette.codeBlock, shape = FleetShape.Card, modifier = Modifier.fillMaxWidth()) {
    Column(modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp)) {
      Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
          text = block.language?.takeIf { it.isNotBlank() } ?: "code",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = if (copied) (if (ko) "복사됨" else "Copied") else (if (ko) "복사" else "Copy"),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.clickable(role = Role.Button) {
            clipboard.setText(AnnotatedString(block.content))
            copied = true
          }.heightIn(min = 48.dp).wrapContentHeight(),
        )
      }
      Box(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        Text(
          text = highlighted,
          style = style.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp),
          color = palette.ink,
          softWrap = false,
        )
      }
    }
  }
}

private fun highlightCode(code: String, language: String?, dark: Boolean): AnnotatedString {
  val tokens = MarkdownSyntaxHighlighter.tokenize(code, language)
  if (tokens.isEmpty()) return AnnotatedString(code)
  return buildAnnotatedString {
    append(code)
    for (token in tokens) {
      if (token.start >= token.end || token.end > code.length) continue
      val color = syntaxColor(token.kind, dark) ?: continue
      val span = when (token.kind) {
        SyntaxTokenKind.KEYWORD -> SpanStyle(color = color, fontWeight = FontWeight.Medium)
        SyntaxTokenKind.COMMENT -> SpanStyle(color = color, fontStyle = FontStyle.Italic)
        SyntaxTokenKind.DIFF_ADD -> SpanStyle(color = color, background = color.copy(alpha = 0.14f))
        SyntaxTokenKind.DIFF_DEL -> SpanStyle(color = color, background = color.copy(alpha = 0.14f))
        else -> SpanStyle(color = color)
      }
      addStyle(span, token.start, token.end)
    }
  }
}

private fun syntaxColor(kind: SyntaxTokenKind, dark: Boolean): Color? = if (dark) {
  when (kind) {
    SyntaxTokenKind.KEYWORD -> Color(0xFFC792EA)
    SyntaxTokenKind.TYPE -> Color(0xFFFFCB6B)
    SyntaxTokenKind.STRING -> Color(0xFFA5D6A7)
    SyntaxTokenKind.COMMENT -> Color(0xFF8B949E)
    SyntaxTokenKind.NUMBER -> Color(0xFFF78C6C)
    SyntaxTokenKind.PROPERTY -> Color(0xFF82AAFF)
    SyntaxTokenKind.DIFF_ADD -> Color(0xFF7EE787)
    SyntaxTokenKind.DIFF_DEL -> Color(0xFFFF7B72)
    SyntaxTokenKind.PLAIN -> null
  }
} else {
  when (kind) {
    SyntaxTokenKind.KEYWORD -> Color(0xFF7C3AED)
    SyntaxTokenKind.TYPE -> Color(0xFFB45309)
    SyntaxTokenKind.STRING -> Color(0xFF15803D)
    SyntaxTokenKind.COMMENT -> Color(0xFF64748B)
    SyntaxTokenKind.NUMBER -> Color(0xFFC2410C)
    SyntaxTokenKind.PROPERTY -> Color(0xFF1D4ED8)
    SyntaxTokenKind.DIFF_ADD -> Color(0xFF15803D)
    SyntaxTokenKind.DIFF_DEL -> Color(0xFFB91C1C)
    SyntaxTokenKind.PLAIN -> null
  }
}

/** 인라인 서식 → AnnotatedString. 외부 링크는 안전 판정을 통과한 주소만, 목표 링크는 [ports]가 허용한 대상만 누를 수 있다. */
internal fun InlineText.toAnnotated(
  codeBackground: Color,
  linkColor: Color,
  ports: OpenUiPorts = OpenUiPorts(),
  objectiveGlyphs: Map<String, ObjectiveGlyph> = emptyMap(),
  korean: Boolean = false,
): AnnotatedString = buildAnnotatedString {
  val insertionStarts = if (objectiveGlyphs.isEmpty()) {
    emptyMap()
  } else {
    spans
      .filter { it.style == InlineStyle.OBJECTIVE_LINK && it.start < it.end && it.end <= text.length }
      .mapNotNull { span -> objectiveGlyphs[span.url?.let(::parseObjectiveLinkId)]?.let { span.start to it } }
      .toMap()
      .toSortedMap()
  }
  val startMap: IntArray?
  val endMap: IntArray?
  if (insertionStarts.isEmpty()) {
    append(text)
    startMap = null
    endMap = null
  } else {
    val sMap = IntArray(text.length + 1)
    val eMap = IntArray(text.length + 1)
    var cursor = 0
    for ((pos, glyph) in insertionStarts) {
      while (cursor < pos) {
        eMap[cursor] = length
        sMap[cursor] = length
        append(text[cursor])
        cursor += 1
      }
      eMap[pos] = length
      appendObjectiveGlyph(glyph, korean)
      sMap[pos] = length
      if (cursor < text.length) {
        append(text[cursor])
        cursor += 1
      }
    }
    while (cursor < text.length) {
      eMap[cursor] = length
      sMap[cursor] = length
      append(text[cursor])
      cursor += 1
    }
    eMap[text.length] = length
    sMap[text.length] = length
    startMap = sMap
    endMap = eMap
  }

  for (span in spans) {
    if (span.start >= span.end || span.end > text.length) continue
    val mappedStart = startMap?.get(span.start) ?: span.start
    val mappedEnd = endMap?.get(span.end) ?: span.end
    if (mappedStart >= mappedEnd) continue
    when (span.style) {
      InlineStyle.BOLD -> addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), mappedStart, mappedEnd)
      InlineStyle.ITALIC -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), mappedStart, mappedEnd)
      InlineStyle.CODE -> addStyle(
        SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground),
        mappedStart,
        mappedEnd,
      )
      InlineStyle.FILE_REF -> {
        val ref = span.fileRef
        val openFile = ports.openFile
        if (ref != null && openFile != null) {
          // 누를 수 있는 파일 링크는 링크 색·밑줄로 일반 인라인 코드와 구분한다. 글(경로·행·열)은 그대로 둔다.
          addLink(
            LinkAnnotation.Clickable(
              tag = "file:" + formatFileRef(ref),
              styles = TextLinkStyles(
                style = SpanStyle(
                  fontFamily = FontFamily.Monospace,
                  background = codeBackground,
                  color = linkColor,
                  textDecoration = TextDecoration.Underline,
                  fontWeight = FontWeight.Medium,
                ),
              ),
              linkInteractionListener = { openFile(ref) },
            ),
            mappedStart,
            mappedEnd,
          )
        } else {
          addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground), mappedStart, mappedEnd)
        }
      }
      InlineStyle.STRIKE -> addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), mappedStart, mappedEnd)
      InlineStyle.LINK -> span.url?.let { url ->
        addLink(
          LinkAnnotation.Url(url, TextLinkStyles(style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline))),
          mappedStart,
          mappedEnd,
        )
      }
      InlineStyle.OBJECTIVE_LINK -> span.url?.let { rawTarget ->
        if (runCatching { ports.canOpen(rawTarget) }.getOrDefault(false)) {
          addLink(
            LinkAnnotation.Clickable(
              tag = rawTarget,
              styles = TextLinkStyles(style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline, fontWeight = FontWeight.Medium)),
              linkInteractionListener = { ports.open(rawTarget) },
            ),
            mappedStart,
            mappedEnd,
          )
        }
      }
    }
  }
}
