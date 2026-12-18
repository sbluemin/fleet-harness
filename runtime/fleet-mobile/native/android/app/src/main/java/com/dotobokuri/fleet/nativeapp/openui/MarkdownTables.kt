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
  /** 한도를 넘어 칸을 만들지 않은 표. [rows]는 비어 있고 [raw]를 기존 렌더러로 보인다(원문 유실 없음). */
  val oversized: Boolean = false,
) {
  val columnCount: Int get() = header.size
  val cellCount: Int get() = columnCount * (rows.size + 1)
}

object MarkdownTableLimits {
  /** 초대형 표 안전 상한(64열 · 5,000칸). 이 안의 표는 행 페이지네이션 + 가로 스크롤 네이티브 표로 전부 읽을 수 있다. */
  const val MAX_COLUMNS = 64
  const val MAX_CELLS = 5_000
  /** 긴 표의 초기 표시 행 수와 추가 펼치기 단위. */
  const val INITIAL_VISIBLE_ROWS = 60
  const val ROW_PAGE_SIZE = 60
  /** 긴 칸 참조 임계값(2,000자 초과 칸도 누락 없이 칸 안에서 줄바꿈해 표시한다). */
  const val MAX_CELL_CHARS = 2_000
  /** 인라인 서식 중첩 상한(괄호·강조 재귀). 넘는 부분은 글자로 둔다. */
  const val MAX_INLINE_DEPTH = 12
}

/** 메시지 본문의 구간 — OpenUI 블록, 표, 그 밖의 글. */
sealed interface MessageSegment {
  data class Markdown(val text: String) : MessageSegment
  data class OpenUi(val source: String, val closed: Boolean) : MessageSegment
  data class Table(val table: MarkdownTable) : MessageSegment
  /** 메시지 첫머리의 `---` … `---` 메타데이터(웹 core.ts extractFrontmatter와 같은 key: value 카드). */
  data class Frontmatter(val entries: List<FrontmatterEntry>) : MessageSegment
}

data class FrontmatterEntry(val key: String, val value: String)

private val FRONTMATTER_FENCE = Regex("^---[ \\t]*$")
private val FRONTMATTER_ENTRY = Regex("^(\\S[^:]{0,63}?):[ \\t]*(.*)$")
private const val MAX_FRONTMATTER_LINES = 60

/**
 * 메시지 첫 줄이 `---`이고 닫는 `---`까지가 `key: value` 줄(들여 쓴 줄·목록 줄은 앞 값에 이어 붙임)이면
 * (항목, 나머지 원문)을 돌려준다. 웹보다 보수적이다: 항목이 하나 이상이고 첫 내용 줄이 항목이어야 하며,
 * 아니면 null — 구분선(`---`)으로 시작하는 일반 글을 메타데이터로 오인해 숨기지 않는다.
 */
fun extractFrontmatter(raw: String): Pair<List<FrontmatterEntry>, String>? {
  val body = raw.removePrefix("\uFEFF")
  if (!body.startsWith("---")) return null
  val lines = body.split('\n').map { it.removeSuffix("\r") }
  if (!FRONTMATTER_FENCE.matches(lines[0])) return null
  val entries = ArrayList<FrontmatterEntry>()
  var end = -1
  for (i in 1 until minOf(lines.size, MAX_FRONTMATTER_LINES + 1)) {
    val line = lines[i].trimEnd()
    if (FRONTMATTER_FENCE.matches(line)) { end = i; break }
    if (line.isBlank()) continue
    val entry = if (!line[0].isWhitespace() && !line.startsWith("- ")) FRONTMATTER_ENTRY.matchEntire(line) else null
    when {
      entry != null -> entries.add(FrontmatterEntry(entry.groupValues[1].trim(), entry.groupValues[2].trim()))
      entries.isEmpty() -> return null
      else -> {
        val previous = entries.removeAt(entries.size - 1)
        val folded = line.trim()
        entries.add(previous.copy(value = if (previous.value.isEmpty()) folded else "${previous.value} $folded"))
      }
    }
  }
  if (end < 0 || entries.isEmpty()) return null
  return entries to lines.drop(end + 1).joinToString("\n")
}

/** OpenUI 펜스를 먼저 나누고, 남은 글에서 표를 나눈다. 둘 다 없으면 원문 그대로 한 구간이다. */
fun splitMessageSegments(raw: String): List<MessageSegment> {
  val out = ArrayList<MessageSegment>()
  val front = extractFrontmatter(raw)
  val rest = if (front != null) {
    out.add(MessageSegment.Frontmatter(front.first))
    front.second
  } else {
    raw
  }
  if (front != null && rest.isBlank()) return out
  for (segment in splitOpenUiSegments(rest)) {
    when (segment) {
      is OpenUiSegment.Block -> out.add(MessageSegment.OpenUi(segment.source, segment.closed))
      is OpenUiSegment.Markdown -> out.addAll(splitMarkdownTables(segment.text))
    }
  }
  if (front == null && out.size == 1 && out[0] is MessageSegment.Markdown) return listOf(MessageSegment.Markdown(raw))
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
/** 구분선(`---`·`***`·`___`, 사이 공백 허용). 정규식 역추적 없이 한 번 훑는다. */
internal fun isThematicBreak(line: String): Boolean {
  if (leadingSpaces(line) > 3) return false
  var mark = ' '
  var count = 0
  for (c in line) {
    when {
      c == ' ' || c == '\t' -> continue
      mark == ' ' && (c == '-' || c == '*' || c == '_') -> { mark = c; count = 1 }
      c == mark -> count++
      else -> return false
    }
  }
  return count >= 3
}
private val HEADING = Regex("^ {0,3}#{1,6}( |$)")
private val LIST_ITEM = Regex("^ {0,3}([*+-]|\\d{1,9}[.)])( |$)")

/** 이 줄이 표 본문을 끝내는 다른 블록의 시작인가(Marked 표 본문의 제외 목록). */
private fun startsOtherBlock(line: String): Boolean {
  if (line.isBlank()) return true
  if (leadingSpaces(line) >= 4) return true
  val trimmed = line.trimStart()
  if (trimmed.startsWith(">")) return true
  if (fenceOf(line) != null) return true
  if (HEADING.containsMatchIn(line) || isThematicBreak(line) || LIST_ITEM.containsMatchIn(line)) return true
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
internal fun tableAt(lines: List<String>, start: Int, previousBlank: Boolean): Pair<MarkdownTable, Int>? {
  val headerLine = lines[start]
  if (headerLine.isBlank() || !headerLine.contains('|')) return null
  val indent = leadingSpaces(headerLine)
  // 빈 줄 뒤 4칸 들여쓰기는 코드 블록이다.
  if (indent >= 4 && previousBlank) return null
  val trimmed = headerLine.trimStart()
  if (trimmed.startsWith(">") || LIST_ITEM.containsMatchIn(headerLine) || HEADING.containsMatchIn(headerLine)) return null
  val align = delimiterAlign(lines[start + 1]) ?: return null
  val header = splitTableRow(headerLine)
  if (header.size != align.size) return null
  // 본문 줄의 끝을 먼저 찾고(할당 없음) 극단 안전 한도(64열·5,000칸)를 본 뒤에만 칸을 만든다.
  var end = start + 2
  while (end < lines.size && !startsOtherBlock(lines[end])) {
    end++
  }
  val raw = lines.subList(start, end).joinToString("\n")
  val bodyRows = end - (start + 2)
  val cells = header.size.toLong() * (bodyRows + 1)
  if (header.size > MarkdownTableLimits.MAX_COLUMNS || cells > MarkdownTableLimits.MAX_CELLS) {
    return MarkdownTable(header.take(MarkdownTableLimits.MAX_COLUMNS), align.take(MarkdownTableLimits.MAX_COLUMNS), emptyList(), raw, oversized = true) to end
  }
  val rows = ArrayList<List<String>>(bodyRows)
  for (i in start + 2 until end) {
    val cells2 = splitTableRow(lines[i])
    rows.add(List(header.size) { col -> cells2.getOrElse(col) { "" } })
  }
  return MarkdownTable(header, align, rows, raw) to end
}

// ---- 칸 안 인라인 서식

enum class InlineStyle { BOLD, ITALIC, CODE, STRIKE, LINK, OBJECTIVE_LINK, FILE_REF }

/** [url]은 링크일 때만, 안전 판정([safeLinkUrl])을 통과한 주소다. */
/** [fileRef]는 [InlineStyle.FILE_REF]일 때만, 링크 주소에서 해석한 경로·행·열이다. */
data class InlineSpan(
  val start: Int,
  val end: Int,
  val style: InlineStyle,
  val url: String? = null,
  val fileRef: FileRef? = null,
)

/** 서식 기호를 뺀 글과 서식 구간. 링크는 글만 남긴다(칸 안에서는 열지 않는다). */
data class InlineText(val text: String, val spans: List<InlineSpan>)

private val BR_TAG = Regex("^<br\\s*/?>", RegexOption.IGNORE_CASE)
private const val ESCAPABLE = "\\`*_{}[]()#+-.!|~<>"
private val CONTROL_OR_SPACE = Regex("[\\s\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\\\]")

private val MAILTO = Regex("^mailto:[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$")

/**
 * 누를 수 있는 링크로 둘 주소인가. 웹(6272638ac core.ts ALLOWED_URI_REGEXP)처럼 http·https·mailto만 받는다.
 * http(s)는 명확한 호스트(점 포함)가 있고 사용자 정보·공백·제어·양방향 문자·역슬래시가 없어야 한다.
 * mailto는 주소 하나만(물음표 인자 없음). 통과하면 원문 그대로 돌려준다(정규화하지 않는다).
 * 앱 내부 상대 경로(웹의 중계·제어 경로 차단 대상)는 네이티브에서 열 곳이 없으므로 모두 글로만 보인다.
 */
fun safeLinkUrl(raw: String): String? {
  if (raw.length > 2048 || CONTROL_OR_SPACE.containsMatchIn(raw)) return null
  if (raw.startsWith("mailto:", ignoreCase = true)) return if (MAILTO.matches(raw)) raw else null
  val lower = raw.lowercase()
  if (!lower.startsWith("https://") && !lower.startsWith("http://")) return null
  val uri = try { java.net.URI(raw) } catch (_: Exception) { return null }
  val host = uri.host ?: return null
  val scheme = uri.scheme?.lowercase()
  if ((scheme != "https" && scheme != "http") || uri.rawUserInfo != null || host.isEmpty() || !host.contains('.')) return null
  // 명확한 호스트: 빈 칸 없는 이름 둘 이상(`www.`·`a..b`·`.x` 거부).
  if (host.split('.').let { labels -> labels.size < 2 || labels.any { it.isEmpty() } }) return null
  return raw
}

private fun isWordChar(c: Char) = c.isLetterOrDigit()
private fun isEmailChar(c: Char) = c.code < 128 && (c.isLetterOrDigit() || c in "._+-%")

/**
 * 인라인 서식: 코드(`…`), 굵게(**…**·__…__), 기울임(*…*·단어 경계의 _…_), 굵은 기울임(***…***·___…___),
 * 취소선(~~…~~·~…~), 링크([글](주소)), 목표 링크(objective:<uuid>), 파일 링크(경로·행·열 보존 코드 표기),
 * 미해결 위키 링크([[wiki:id]] 원문 보존), 참조형 링크([글][이름]·[이름]), 맨 주소(http(s)://·www.),
 * 맨 이메일(주소 하나), 역슬래시 이스케이프, `<br>` 줄바꿈(코드 밖만).
 * 코드 안은 서식을 보지 않는다. 짝이 없는 기호는 글자로 남긴다. 중첩은 [MarkdownTableLimits.MAX_INLINE_DEPTH]까지.
 * HTML은 실행하지 않고 글자로 둔다.
 */
/** 참조형 링크 정의의 이름 정규화(대소문자·공백 무시, CommonMark). */
fun normalizeLinkLabel(label: String): String = label.trim().lowercase().replace(Regex("\\s+"), " ")

private val EMAIL = java.util.regex.Pattern.compile("[A-Za-z0-9._+%-]+@[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)+")

/**
 * [refs]는 메시지 전역 참조형 링크 정의(정규화한 이름 → 원문 주소)다. 주소는 쓸 때 [safeLinkUrl]·[parseObjectiveLinkId]로 다시 판정한다.
 * [shortenBareUrls]가 true면 맨 `http(s)://`·`www.` 주소를 데스크톱 [shortLinkLabel] 규칙대로 줄여 표시한다.
 */
fun parseInline(
  source: String,
  refs: Map<String, String> = emptyMap(),
  shortenBareUrls: Boolean = false,
): InlineText {
  val text = StringBuilder()
  val spans = ArrayList<InlineSpan>()
  val src = source

  // inLink: 링크 글 안에서는 자동 링크·참조 링크를 다시 해석하지 않는다(중복 링크 금지).
  fun parse(from: Int, to: Int, depth: Int, inLink: Boolean) {
    if (depth > MarkdownTableLimits.MAX_INLINE_DEPTH) {
      text.append(src, from, to)
      return
    }
    var i = from
    while (i < to) {
      val c = src[i]
      if (c == '\\' && i + 1 < to && src[i + 1] in ESCAPABLE) {
        text.append(src[i + 1])
        i += 2
        continue
      }
      if (c == '<') {
        val br = BR_TAG.find(src.substring(i, minOf(to, i + 8)))
        if (br != null) {
          text.append('\n')
          i += br.value.length
          continue
        }
        // <https://…>·<mailto:…>·<주소@도메인> 자동 링크
        val close = src.indexOf('>', i + 1)
        if (!inLink && close in (i + 1) until minOf(to, i + 2050)) {
          val inner = src.substring(i + 1, close)
          val url = safeLinkUrl(inner) ?: if (EMAIL.matcher(inner).matches()) safeLinkUrl("mailto:$inner") else null
          if (url != null) {
            val start = text.length
            text.append(if (shortenBareUrls && !url.startsWith("mailto:", ignoreCase = true)) shortLinkLabel(url) else inner)
            spans.add(InlineSpan(start, text.length, InlineStyle.LINK, url))
            i = close + 1
            continue
          }
        }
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
      // 미해결 위키 링크 `[[wiki:id]]`: 원문 그대로 평문 보존(참조형 링크 파서가 깨뜨리지 않게 보호).
      if (c == '[' && i + 1 < to && src[i + 1] == '[') {
        val closeWiki = src.indexOf("]]", i + 2)
        if (closeWiki in (i + 2) until minOf(to, i + 256) && !src.substring(i + 2, closeWiki).contains('\n')) {
          text.append(src, i, closeWiki + 2)
          i = closeWiki + 2
          continue
        }
      }
      val image = c == '!' && i + 1 < to && src[i + 1] == '['
      if (c == '[' || image) {
        val open = if (image) i + 1 else i
        val close = findClosing(src, open + 1, to, '[', ']')
        if (close > 0 && close + 1 < to && src[close + 1] == '(') {
          val paren = findClosing(src, close + 2, to, '(', ')')
          if (paren > 0) {
            val target = extractInlineLinkTarget(src.substring(close + 2, paren))
            val objId = if (!image) parseObjectiveLinkId(target) else null
            val url = if (objId == null) safeLinkUrl(target) else null
            val fileRef = if (!image && objId == null && url == null) resolveFileLinkHref(target) else null
            val start = text.length
            when {
              objId != null -> {
                if (close == open + 1) text.append("objective:$objId") else parse(open + 1, close, depth + 1, true)
                spans.add(InlineSpan(start, text.length, InlineStyle.OBJECTIVE_LINK, "objective:$objId"))
              }
              fileRef != null -> {
                val rawLabel = src.substring(open + 1, close)
                text.append(formatFileRefLabel(rawLabel, fileRef))
                spans.add(InlineSpan(start, text.length, InlineStyle.FILE_REF, fileRef = fileRef))
              }
              else -> {
                if (image && close == open + 1) text.append(url?.let { java.net.URI(it).host } ?: target) else parse(open + 1, close, depth + 1, true)
                if (url != null) spans.add(InlineSpan(start, text.length, InlineStyle.LINK, url))
              }
            }
            i = paren + 1
            continue
          }
        }
        // 참조형 링크: [글][이름], [글][], [이름] — 정의가 있을 때만. 없으면 글자 그대로.
        if (!inLink && close > 0 && refs.isNotEmpty()) {
          var label = src.substring(open + 1, close)
          var after = close + 1
          if (close + 1 < to && src[close + 1] == '[') {
            val labelEnd = findClosing(src, close + 2, to, '[', ']')
            if (labelEnd > 0) {
              val explicit = src.substring(close + 2, labelEnd)
              if (explicit.isNotBlank()) label = explicit
              after = labelEnd + 1
            }
          }
          val target = refs[normalizeLinkLabel(label)]
          if (target != null) {
            val objId = if (!image) parseObjectiveLinkId(target) else null
            val url = if (objId == null) safeLinkUrl(target) else null
            val fileRef = if (!image && objId == null && url == null) resolveFileLinkHref(target) else null
            val start = text.length
            when {
              objId != null -> {
                if (close == open + 1) text.append("objective:$objId") else parse(open + 1, close, depth + 1, true)
                spans.add(InlineSpan(start, text.length, InlineStyle.OBJECTIVE_LINK, "objective:$objId"))
              }
              fileRef != null -> {
                val rawLabel = src.substring(open + 1, close)
                text.append(formatFileRefLabel(rawLabel, fileRef))
                spans.add(InlineSpan(start, text.length, InlineStyle.FILE_REF, fileRef = fileRef))
              }
              else -> {
                if (image && close == open + 1) text.append(url?.let { java.net.URI(it).host } ?: label) else parse(open + 1, close, depth + 1, true)
                if (url != null) spans.add(InlineSpan(start, text.length, InlineStyle.LINK, url))
              }
            }
            i = after
            continue
          }
        }
      }
      // 맨 목표 링크: objective:<uuid>
      if (!inLink && (c == 'o' || c == 'O') && src.startsWith("objective:", i, ignoreCase = true) && (i == from || !isWordChar(src[i - 1]))) {
        val m = BARE_OBJECTIVE_REGEX.matchAt(src, i)
        if (m != null && m.range.last < to) {
          val uuid = m.groupValues[1].lowercase()
          val start = text.length
          text.append("objective:$uuid")
          spans.add(InlineSpan(start, text.length, InlineStyle.OBJECTIVE_LINK, "objective:$uuid"))
          i = m.range.last + 1
          continue
        }
      }
      // 자동 링크는 웹(Marked 16 gfm)처럼 단어 경계를 요구하지 않는다(`가https://…`, `x-www.…`도 링크). 링크 글 안에서는 하지 않는다.
      // 맨 이메일은 주소 글자(영문·숫자·`._+-%`) 묶음이 시작하는 자리에서만 본다.
      if (!inLink && isEmailChar(c) && (i == from || !isEmailChar(src[i - 1]))) {
        // 맨 이메일(주소 하나): 끝이 `-`·`_`면 링크가 아니다(GFM).
        val m = EMAIL.matcher(src).region(i, minOf(to, i + 320))
        if (m.lookingAt() && src[m.end() - 1] !in "-_" && (m.end() >= to || src[m.end()] != '@')) {
          val raw = src.substring(i, m.end())
          val url = safeLinkUrl("mailto:$raw")
          if (url != null) {
            val start = text.length
            text.append(raw)
            spans.add(InlineSpan(start, text.length, InlineStyle.LINK, url))
            i = m.end()
            continue
          }
        }
      }
      val bare = when {
        inLink -> null
        src.startsWith("https://", i, ignoreCase = true) || src.startsWith("http://", i, ignoreCase = true) -> ""
        src.startsWith("www.", i, ignoreCase = true) -> "http://" // 웹 GFM처럼 www.에는 http://를 붙인다
        else -> null
      }
      if (bare != null) {
        var end = i
        while (end < to && !src[end].isWhitespace() && src[end] != '<') end++
        // 끝의 문장 부호·짝 없는 닫는 괄호는 주소가 아니다(GFM 자동 링크).
        while (end > i && src[end - 1] in ".,;:!?*_~'\"") end--
        if (end > i && src[end - 1] == ')' && src.substring(i, end).count { it == '(' } < src.substring(i, end).count { it == ')' }) end--
        val raw = src.substring(i, end)
        val url = safeLinkUrl(bare + raw)
        if (url != null) {
          val start = text.length
          text.append(if (shortenBareUrls) shortLinkLabel(url) else raw)
          spans.add(InlineSpan(start, text.length, InlineStyle.LINK, url))
          i = end
          continue
        }
      }
      val underscoreOk = c == '_' && (i == from || !isWordChar(src[i - 1]))
      // 다중 강조(***굵은 기울임*** / ___굵은 기울임___)를 ** / * 보다 먼저 처리해 잔여 기호를 남기지 않는다.
      if (src.startsWith("***", i) || (src.startsWith("___", i) && underscoreOk)) {
        val tripleMark = if (c == '*') "***" else "___"
        val contentStart = i + 3
        var end = src.indexOf(tripleMark, contentStart)
        while (tripleMark[0] == '_' && end in contentStart until to && end + 3 < to && isWordChar(src[end + 3])) {
          end = src.indexOf(tripleMark, end + 1)
        }
        if (end in (contentStart + 1) until to && !src[contentStart].isWhitespace() && !src[end - 1].isWhitespace()) {
          val start = text.length
          parse(contentStart, end, depth + 1, inLink)
          spans.add(InlineSpan(start, text.length, InlineStyle.BOLD))
          spans.add(InlineSpan(start, text.length, InlineStyle.ITALIC))
          i = end + 3
          continue
        }
      }
      val pair = when {
        src.startsWith("**", i) -> "**" to InlineStyle.BOLD
        src.startsWith("__", i) && underscoreOk -> "__" to InlineStyle.BOLD
        src.startsWith("~~", i) -> "~~" to InlineStyle.STRIKE
        // 단일 물결 취소선(Marked GFM). 닫는 `~` 뒤에 `~`가 이어지면 아니다.
        c == '~' -> "~" to InlineStyle.STRIKE
        c == '*' -> "*" to InlineStyle.ITALIC
        c == '_' && underscoreOk -> "_" to InlineStyle.ITALIC
        else -> null
      }
      if (pair != null) {
        val (mark, style) = pair
        val contentStart = i + mark.length
        var end = src.indexOf(mark, contentStart)
        // 밑줄 강조는 닫는 기호 뒤가 단어 글자가 아니어야 한다(snake_case 보호).
        while (mark[0] == '_' && end in contentStart until to && end + mark.length < to && isWordChar(src[end + mark.length])) {
          end = src.indexOf(mark, end + 1)
        }
        if (mark == "~" && end in contentStart until to && end + 1 < to && src[end + 1] == '~') end = -1
        // 여는 기호 바로 뒤와 닫는 기호 바로 앞이 공백이면 서식이 아니다(`a * b * c`).
        if (end in (contentStart + 1) until to && !src[contentStart].isWhitespace() && !src[end - 1].isWhitespace() && src[contentStart] != '~') {
          val start = text.length
          parse(contentStart, end, depth + 1, inLink)
          spans.add(InlineSpan(start, text.length, style))
          i = end + mark.length
          continue
        }
      }
      text.append(c)
      i++
    }
  }

  parse(0, src.length, 0, false)
  return InlineText(text.toString(), spans)
}

/** [from]부터 짝이 맞는 닫는 괄호 위치. 없거나 너무 멀면(-1) 서식으로 보지 않는다. */
private fun findClosing(s: String, from: Int, to: Int, open: Char, close: Char): Int {
  var depth = 0
  var i = from
  val limit = minOf(to, from + 4096)
  while (i < limit) {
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
    span.copy(start = map[span.start], end = if (span.end >= src.length) out.length else map[span.end].let { e -> if (e > 0 && out[e - 1] == WORD_JOINER) e - 1 else e })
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
