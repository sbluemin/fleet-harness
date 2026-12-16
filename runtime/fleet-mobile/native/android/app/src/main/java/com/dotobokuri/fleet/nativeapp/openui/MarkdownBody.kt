package com.dotobokuri.fleet.nativeapp.openui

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
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean

/**
 * AI 응답의 마크다운 본문(표·OpenUI 밖). 사령관·지휘관·TF 대화가 같은 서식을 쓴다.
 * 블록은 [parseMarkdownBlocks], 인라인은 [parseInline]. 링크는 [safeLinkUrl]을 통과한 https만 누를 수 있고,
 * 누를 때만 기기 브라우저로 연다(자동 요청·이미지 불러오기·HTML 실행 없음).
 * [style]·[color]는 호출 화면의 본문 글자 모양을 그대로 받는다.
 */
@Composable
fun MarkdownBody(
  text: String,
  style: TextStyle,
  color: Color,
  modifier: Modifier = Modifier,
) {
  val document = remember(text) { parseMarkdownDocument(text) }
  val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
  val palette = MarkdownPalette(
    ink = color,
    codeInline = color.copy(alpha = 0.08f),
    codeBlock = if (dark) Color(0xFF161616) else Color(0xFFE0E0E0),
    link = MaterialTheme.colorScheme.primary,
    refs = document.refs,
    rule = MaterialTheme.colorScheme.outlineVariant,
    quoteBar = MaterialTheme.colorScheme.primary.copy(alpha = 0.65f),
  )
  Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
  /** 같은 글 구간의 참조형 링크 정의. */
  val refs: Map<String, String> = emptyMap(),
)

@Composable
private fun MdBlocks(blocks: List<MdBlock>, style: TextStyle, palette: MarkdownPalette, depth: Int) {
  blocks.forEach { block -> MdBlockView(block, style, palette, depth) }
}

@Composable
private fun InlineText(source: String, style: TextStyle, palette: MarkdownPalette, modifier: Modifier = Modifier) {
  val annotated = remember(source, palette) { parseInline(source, palette.refs).toAnnotated(palette.codeInline, palette.link) }
  Text(text = annotated, style = style, color = palette.ink, modifier = modifier)
}

@Composable
private fun MdBlockView(block: MdBlock, style: TextStyle, palette: MarkdownPalette, depth: Int) {
  when (block) {
    is MdBlock.Paragraph -> InlineText(block.text, style, palette)
    is MdBlock.Heading -> {
      val scale = when (block.level) { 1 -> 1.22f; 2 -> 1.12f; 3 -> 1.05f; else -> 1f }
      InlineText(
        block.text,
        style.copy(fontSize = style.fontSize * scale, fontWeight = if (block.level <= 4) FontWeight.SemiBold else FontWeight.Medium),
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

@Composable
private fun CodeBlock(block: MdBlock.Code, style: TextStyle, palette: MarkdownPalette) {
  val clipboard = LocalClipboardManager.current
  var copied by remember(block) { mutableStateOf(false) }
  val ko = isAppKorean()
  Surface(color = palette.codeBlock, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Row(modifier = Modifier.fillMaxWidth()) {
        Text(
          text = block.language?.takeIf { it.isNotBlank() } ?: "code",
          style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = if (copied) (if (ko) "복사됨" else "Copied") else (if (ko) "복사" else "Copy"),
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.clickable(role = Role.Button) {
            clipboard.setText(AnnotatedString(block.content))
            copied = true
          },
        )
      }
      Box(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        Text(
          text = block.content,
          style = style.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp),
          color = palette.ink,
          softWrap = false,
        )
      }
    }
  }
}

/** 인라인 서식 → AnnotatedString. 링크는 안전 판정을 통과한 주소만 누를 수 있다(누를 때만 연다). 표 칸도 같이 쓴다. */
internal fun InlineText.toAnnotated(codeBackground: Color, linkColor: Color): AnnotatedString = buildAnnotatedString {
  append(text)
  for (span in spans) {
    if (span.start >= span.end || span.end > text.length) continue
    when (span.style) {
      InlineStyle.BOLD -> addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), span.start, span.end)
      InlineStyle.ITALIC -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), span.start, span.end)
      InlineStyle.CODE -> addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground), span.start, span.end)
      InlineStyle.STRIKE -> addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), span.start, span.end)
      InlineStyle.LINK -> span.url?.let { url ->
        addLink(
          LinkAnnotation.Url(url, TextLinkStyles(style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline))),
          span.start,
          span.end,
        )
      }
    }
  }
}
