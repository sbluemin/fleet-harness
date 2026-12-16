package com.dotobokuri.fleet.nativeapp.openui

/**
 * AI 응답의 GFM 표 추출과 칸 안 인라인 서식 — Android·Compose 의존이 없다.
 *
 * 기준은 전환 전 웹(6272638ac fleet-screen/foundation/markdown/core.ts의 Marked `gfm: true`) 표 규칙이다.
 * - 머리줄 다음 줄이 구분줄(`---`, `:--`, `--:`, `:-:` 칸, `|` 또는 `:`를 하나 이상 포함)이고 칸 수가 머리줄과 같아야 표다.
 * - 표는 문단을 끊을 수 있다(머리줄 앞의 글은 앞 구간으로 남는다).
 * - 본문 줄은 빈 줄이나 다른 블록(제목·인용·펜스·목록·구분선·들여 쓴 코드)이 나올 때까지 이어진다.
 *   칸이 모자라면 빈 칸으로 채우고 넘치면 버린다(Marked와 같다).
 * - `\|`는 칸 구분이 아니라 글자 `|`다. 코드 펜스 안, 인용(`>`)·목록 안의 표 모양 글은 건드리지 않는다.
 * 표를 뺀 나머지 글은 한 글자도 바꾸지 않고(앞뒤 빈 줄만 정리) 호출자의 기존 마크다운 렌더러에 넘긴다.
 */
enum class TableAlign { NONE, LEFT, CENTER, RIGHT }

data class MarkdownTable(
  val header: List<String>,
  val align: List<TableAlign>,
  val rows: List<List<String>>,
  /** 표 원문(대체 표시용). */
  val raw: String,
) {
  val columnCount: Int get() = header.size
  val cellCount: Int get() = columnCount * (rows.size + 1)
}

object MarkdownTableLimits {
  /** 이보다 큰 표는 네이티브 표 대신 원문을 기존 렌더러로 보인다(성능 경계). */
  const val MAX_COLUMNS = 24
  const val MAX_CELLS = 1_500
}

/** 메시지 본문의 구간 — OpenUI 블록, 표, 그 밖의 글. */
sealed interface MessageSegment {
  data class Markdown(val text: String) : MessageSegment
  data class OpenUi(val source: String, val closed: Boolean) : MessageSegment
  data class Table(val table: MarkdownTable) : MessageSegment
}

/** OpenUI 펜스를 먼저 나누고, 남은 글에서 표를 나눈다. 둘 다 없으면 원문 그대로 한 구간이다. */
fun splitMessageSegments(raw: String): List<MessageSegment> {
  val out = ArrayList<MessageSegment>()
  for (segment in splitOpenUiSegments(raw)) {
    when (segment) {
      is OpenUiSegment.Block -> out.add(MessageSegment.OpenUi(segment.source, segment.closed))
      is OpenUiSegment.Markdown -> out.addAll(splitMarkdownTables(segment.text))
    }
  }
  if (out.size == 1 && out[0] is MessageSegment.Markdown) return listOf(MessageSegment.Markdown(raw))
  return out
}

/** 글 하나에서 GFM 표를 나눈다. 표가 없으면 원문 그대로 한 구간이다. */
fun splitMarkdownTables(text: String): List<MessageSegment> {
  if (!text.contains('|') || !text.contains('-')) return listOf(MessageSegment.Markdown(text))
  val lines = text.split('\n')
  val out = ArrayList<MessageSegment>()
  val pending = ArrayList<String>()
  var found = false

  fun flush() {
    if (pending.isEmpty()) return
    val joined = pending.joinToString("\n").trim('\n', '\r')
    pending.clear()
    if (joined.isNotBlank()) out.add(MessageSegment.Markdown(joined))
  }

  var i = 0
  var previousBlank = true
  while (i < lines.size) {
    val line = lines[i]
    val fence = fenceOf(line)
    if (fence != null) {
      // 코드 펜스 안은 통째로 글로 둔다(안의 표 예시를 오인하지 않는다).
      pending.add(line)
      i++
      while (i < lines.size) {
        val inner = lines[i]
        pending.add(inner)
        i++
        if (closes(fence, inner)) break
      }
      previousBlank = false
      continue
    }
    val table = if (i + 1 < lines.size) tableAt(lines, i, previousBlank) else null
    if (table == null) {
      pending.add(line)
      previousBlank = line.isBlank()
      i++
      continue
    }
    found = true
    flush()
    out.add(MessageSegment.Table(table.first))
    i = table.second
    previousBlank = false
  }
  if (!found) return listOf(MessageSegment.Markdown(text))
  flush()
  return out
}

private fun leadingSpaces(line: String): Int {
  var n = 0
  while (n < line.length && line[n] == ' ') n++
  return n
}

private val DELIMITER_CELL = Regex("^:?-+:?$")
private val HR = Regex("^ {0,3}([-*_])( *\\1){2,} *$")
private val HEADING = Regex("^ {0,3}#{1,6}( |$)")
private val LIST_ITEM = Regex("^ {0,3}([*+-]|\\d{1,9}[.)])( |$)")

/** 이 줄이 표 본문을 끝내는 다른 블록의 시작인가(Marked 표 본문의 제외 목록). */
private fun startsOtherBlock(line: String): Boolean {
  if (line.isBlank()) return true
  if (leadingSpaces(line) >= 4) return true
  val trimmed = line.trimStart()
  if (trimmed.startsWith(">")) return true
  if (fenceOf(line) != null) return true
  if (HEADING.containsMatchIn(line) || HR.matches(line) || LIST_ITEM.containsMatchIn(line)) return true
  return false
}

/** 표 줄을 칸으로 나눈다. 앞뒤 `|`는 떼고, `\|`는 글자로 둔다. */
internal fun splitTableRow(line: String): List<String> {
  var s = line.trim()
  if (s.startsWith("|")) s = s.substring(1)
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.substring(0, s.length - 1)
  val cells = ArrayList<String>()
  val cell = StringBuilder()
  var i = 0
  while (i < s.length) {
    val c = s[i]
    if (c == '\\' && i + 1 < s.length && s[i + 1] == '|') {
      cell.append('|')
      i += 2
      continue
    }
    if (c == '|') {
      cells.add(cell.toString().trim())
      cell.clear()
    } else {
      cell.append(c)
    }
    i++
  }
  cells.add(cell.toString().trim())
  return cells
}

private fun delimiterAlign(line: String): List<TableAlign>? {
  if (leadingSpaces(line) > 3) return null
  // Marked: 구분줄에 `|`나 `:`가 없으면(예: `---`) 표가 아니라 구분선·제목 밑줄이다.
  if (!line.contains('|') && !line.contains(':')) return null
  val cells = splitTableRow(line)
  if (cells.isEmpty()) return null
  return cells.map { cell ->
    if (!DELIMITER_CELL.matches(cell)) return null
    val left = cell.startsWith(":")
    val right = cell.endsWith(":")
    when {
      left && right -> TableAlign.CENTER
      right -> TableAlign.RIGHT
      left -> TableAlign.LEFT
      else -> TableAlign.NONE
    }
  }
}

/** [start] 줄에서 표가 시작하면 (표, 다음 줄 번호)를 돌려준다. */
private fun tableAt(lines: List<String>, start: Int, previousBlank: Boolean): Pair<MarkdownTable, Int>? {
  val headerLine = lines[start]
  if (headerLine.isBlank() || !headerLine.contains('|')) return null
  val indent = leadingSpaces(headerLine)
  // 빈 줄 뒤 4칸 들여쓰기는 코드 블록이다. 인용·목록 안은 이번 범위 밖이라 글로 둔다.
  if (indent >= 4 && previousBlank) return null
  val trimmed = headerLine.trimStart()
  if (trimmed.startsWith(">") || LIST_ITEM.containsMatchIn(headerLine) || HEADING.containsMatchIn(headerLine)) return null
  val align = delimiterAlign(lines[start + 1]) ?: return null
  val header = splitTableRow(headerLine)
  if (header.size != align.size) return null
  val rows = ArrayList<List<String>>()
  var i = start + 2
  while (i < lines.size && !startsOtherBlock(lines[i])) {
    val cells = splitTableRow(lines[i])
    rows.add(List(header.size) { col -> cells.getOrElse(col) { "" } })
    i++
  }
  val raw = lines.subList(start, i).joinToString("\n")
  return MarkdownTable(header, align, rows, raw) to i
}

// ---- 칸 안 인라인 서식

enum class InlineStyle { BOLD, ITALIC, CODE, STRIKE, LINK }

data class InlineSpan(val start: Int, val end: Int, val style: InlineStyle)

/** 서식 기호를 뺀 글과 서식 구간. 링크는 글만 남긴다(칸 안에서는 열지 않는다). */
data class InlineText(val text: String, val spans: List<InlineSpan>)

private val BR = Regex("<br\\s*/?>", RegexOption.IGNORE_CASE)
private const val ESCAPABLE = "\\`*_{}[]()#+-.!|~<>"

/**
 * 칸 하나의 인라인 서식: 코드(`…`), 굵게(**…**·__…__), 기울임(*…*), 취소선(~~…~~), 링크([글](주소)),
 * 역슬래시 이스케이프, `<br>` 줄바꿈. 코드 안은 서식을 보지 않는다. 짝이 없는 기호는 글자로 남긴다.
 */
fun parseInline(source: String): InlineText {
  val text = StringBuilder()
  val spans = ArrayList<InlineSpan>()
  val src = BR.replace(source, "\n")

  fun parse(from: Int, to: Int) {
    var i = from
    while (i < to) {
      val c = src[i]
      if (c == '\\' && i + 1 < to && src[i + 1] in ESCAPABLE) {
        text.append(src[i + 1])
        i += 2
        continue
      }
      if (c == '`') {
        var ticks = 1
        while (i + ticks < to && src[i + ticks] == '`') ticks++
        val fence = "`".repeat(ticks)
        val end = src.indexOf(fence, i + ticks)
        if (end in (i + ticks) until to) {
          val start = text.length
          text.append(src.substring(i + ticks, end).let { if (it.length >= 2 && it.startsWith(" ") && it.endsWith(" ") && it.isNotBlank()) it.substring(1, it.length - 1) else it })
          spans.add(InlineSpan(start, text.length, InlineStyle.CODE))
          i = end + ticks
          continue
        }
        text.append(fence)
        i += ticks
        continue
      }
      if (c == '[') {
        val close = findClosing(src, i + 1, to, '[', ']')
        if (close > 0 && close + 1 < to && src[close + 1] == '(') {
          val paren = findClosing(src, close + 2, to, '(', ')')
          if (paren > 0) {
            val start = text.length
            parse(i + 1, close)
            spans.add(InlineSpan(start, text.length, InlineStyle.LINK))
            i = paren + 1
            continue
          }
        }
      }
      val pair = when {
        src.startsWith("**", i) -> "**" to InlineStyle.BOLD
        src.startsWith("__", i) -> "__" to InlineStyle.BOLD
        src.startsWith("~~", i) -> "~~" to InlineStyle.STRIKE
        c == '*' -> "*" to InlineStyle.ITALIC
        else -> null
      }
      if (pair != null) {
        val (mark, style) = pair
        val contentStart = i + mark.length
        val end = src.indexOf(mark, contentStart)
        // 여는 기호 바로 뒤와 닫는 기호 바로 앞이 공백이면 서식이 아니다(`a * b * c`).
        if (end in (contentStart + 1) until to && !src[contentStart].isWhitespace() && !src[end - 1].isWhitespace()) {
          val start = text.length
          parse(contentStart, end)
          spans.add(InlineSpan(start, text.length, style))
          i = end + mark.length
          continue
        }
      }
      text.append(c)
      i++
    }
  }

  parse(0, src.length)
  return InlineText(text.toString(), spans)
}

private fun findClosing(s: String, from: Int, to: Int, open: Char, close: Char): Int {
  var depth = 0
  var i = from
  while (i < to) {
    val c = s[i]
    if (c == '\\') { i += 2; continue }
    if (c == open) depth++
    if (c == close) {
      if (depth == 0) return i
      depth--
    }
    i++
  }
  return -1
}

// ---- 좁은 칸의 줄바꿈: 웹 `word-break: keep-all`

private fun isCjk(c: Char): Boolean {
  val code = c.code
  return code in 0xAC00..0xD7A3 || // 한글 음절
    code in 0x1100..0x11FF || code in 0x3130..0x318F || // 한글 자모
    code in 0x3040..0x30FF || // 가나
    code in 0x4E00..0x9FFF || code in 0x3400..0x4DBF // 한자
}

/** 단어 결합자(U+2060). 줄바꿈 엔진이 이 앞뒤에서 줄을 바꾸지 않는다. */
const val WORD_JOINER = '⁠'

/**
 * 한중일 글자 사이에 단어 결합자를 넣어 어절(공백) 경계에서만 줄을 바꾸게 한다(웹 keep-all).
 * 영문·숫자·경로·URL은 그대로 둬 하이픈 등 기존 줄바꿈 자리를 지킨다. 서식 구간은 새 위치로 옮긴다.
 */
fun keepAll(inline: InlineText): InlineText {
  val src = inline.text
  if (src.none { isCjk(it) }) return inline
  val out = StringBuilder(src.length + src.length / 2)
  // map[i] = 원래 i번째 글자의 새 위치, map[len] = 새 길이
  val map = IntArray(src.length + 1)
  for (i in src.indices) {
    if (i > 0 && isCjk(src[i - 1]) && isCjk(src[i])) out.append(WORD_JOINER)
    map[i] = out.length
    out.append(src[i])
  }
  map[src.length] = out.length
  val spans = inline.spans.map { span ->
    InlineSpan(map[span.start], if (span.end >= src.length) out.length else map[span.end].let { e -> if (e > 0 && out[e - 1] == WORD_JOINER) e - 1 else e }, span.style)
  }
  return InlineText(out.toString(), spans)
}

// ---- 칸 폭 배분: 브라우저 자동 표 배치(table-layout: auto)와 같은 규칙

/**
 * 열마다 최소 폭([minW], 가장 긴 어절)과 최대 폭([maxW], 줄바꿈 없는 폭)을 받아 [available] 안에서 폭을 나눈다.
 * - 최대 폭의 합이 들어가면 최대 폭 그대로.
 * - 최소 폭의 합도 안 들어가면 최소 폭 그대로(표가 자리보다 넓어져 가로 스크롤).
 * - 그 사이면 최소 폭을 지키고 남는 폭을 (최대-최소) 비율로 나눈다. 반올림 나머지는 마지막 가변 열에 준다.
 */
fun distributeColumnWidths(minW: IntArray, maxW: IntArray, available: Int): IntArray {
  val n = minW.size
  val maxs = IntArray(n) { maxOf(maxW[it], minW[it]) }
  val sumMin = minW.fold(0L) { a, b -> a + b }
  val sumMax = maxs.fold(0L) { a, b -> a + b }
  if (available <= 0 || sumMax <= available) return maxs
  if (sumMin >= available) return minW.copyOf()
  val extra = available - sumMin
  val flex = sumMax - sumMin
  val widths = IntArray(n) { i -> (minW[i] + extra * (maxs[i] - minW[i]) / flex).toInt() }
  val remainder = (available - widths.fold(0L) { a, b -> a + b }).toInt()
  val last = (n - 1 downTo 0).firstOrNull { maxs[it] > minW[it] }
  if (last != null && remainder > 0) widths[last] += remainder
  return widths
}
