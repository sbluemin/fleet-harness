package com.dotobokuri.fleet.nativeapp.openui

/**
 * AI 응답 본문(표·OpenUI 밖)의 블록 파서 — Android·Compose 의존이 없다. 사령관·지휘관·TF 대화가 함께 쓴다.
 *
 * 실용적인 CommonMark/GFM 부분집합: ATX 제목 h1~h6, setext 제목(=== / ---), 구분선, 인용(중첩), 목록(-·*·+ 글머리,
 * 1. / 1) 번호, 들여쓴 중첩, 작업 [ ]/[x]), 펜스 코드(``` / ~~~, 닫히지 않으면 끝까지), 들여 쓴 코드, 문단.
 * 문단 안 줄바꿈은 기존 Android 렌더처럼 줄바꿈으로 둔다. HTML은 실행하지 않고 글로 둔다.
 * 비용 경계: 중첩(인용·목록) 깊이 [MAX_DEPTH]까지, 넘는 부분은 글로 둔다. 모든 단계는 줄 수에 선형이다.
 */
sealed interface MdBlock {
  data class Paragraph(val text: String) : MdBlock
  data class Heading(val level: Int, val text: String) : MdBlock
  data class Quote(val blocks: List<MdBlock>) : MdBlock
  data class Code(val language: String?, val content: String) : MdBlock
  data object Rule : MdBlock
  data class ListBlock(val ordered: Boolean, val start: Int, val items: List<MdListItem>) : MdBlock
}

/** 블록과 참조형 링크 정의(정규화한 이름 → 원문 주소). 정의 줄은 화면에 보이지 않는다(웹과 같다). */
data class MdDocument(val blocks: List<MdBlock>, val refs: Map<String, String>)

/** [task]가 null이면 일반 항목, true/false면 작업 항목의 완료 여부. */
data class MdListItem(val task: Boolean?, val blocks: List<MdBlock>)

private const val MAX_DEPTH = 8
/** 참조형 링크 정의 줄: `[이름]: 주소 "제목"?`. 제목은 따옴표·괄호로 감싼 것만(Marked) — `[참고]: 아래 내용`은 글이다. */
private val LINK_DEFINITION = Regex("^ {0,3}\\[([^\\]\\n]{1,200})\\]:[ \\t]*<?([^\\s<>]+)>?(?:[ \\t]+(?:\"[^\"]*\"|'[^']*'|\\([^)]*\\)))?[ \\t]*$")
private const val MAX_REFS = 200
private val LIST_MARKER = Regex("^( {0,3})([-+*]|(\\d{1,9})([.)]))(?:([ \\t]+)(.*))?$")
private val TASK = Regex("^\\[([ xX])\\](?:[ \\t]+|$)")
private val SETEXT_1 = Regex("^ {0,3}=+[ \\t]*$")
private val SETEXT_2 = Regex("^ {0,3}-+[ \\t]*$")

/** ATX 제목(`#`~`######` + 공백). (단계, 글) 또는 null. 정규식 없이 한 번 훑는다. */
internal fun atxHeading(line: String): Pair<Int, String>? {
  var i = 0
  while (i < line.length && i < 3 && line[i] == ' ') i++
  var level = 0
  while (i < line.length && line[i] == '#') { level++; i++ }
  if (level !in 1..6) return null
  if (i < line.length && line[i] != ' ' && line[i] != '\t') return null
  var text = line.substring(i).trim()
  // 닫는 #들(앞에 공백이 있을 때만)은 뺀다.
  var end = text.length
  while (end > 0 && text[end - 1] == '#') end--
  if (end == 0) text = "" else if (end < text.length && (text[end - 1] == ' ' || text[end - 1] == '\t')) text = text.substring(0, end).trim()
  return level to text
}

private fun indentOf(line: String): Int {
  var n = 0
  for (c in line) {
    when (c) {
      ' ' -> n++
      '\t' -> n += 4 - (n % 4)
      else -> return n
    }
  }
  return n
}

/** 앞쪽 [count]칸(탭은 4칸 단위)을 떼어 낸다. */
private fun dedent(line: String, count: Int): String {
  var col = 0
  var i = 0
  while (i < line.length && col < count) {
    when (line[i]) {
      ' ' -> col++
      '\t' -> col += 4 - (col % 4)
      else -> return line.substring(i)
    }
    i++
  }
  return line.substring(i)
}

private data class Marker(val ordered: Boolean, val bullet: Char, val number: Int, val contentIndent: Int, val rest: String)

private fun markerOf(line: String): Marker? {
  val m = LIST_MARKER.matchEntire(line) ?: return null
  val lead = m.groupValues[1].length
  val token = m.groupValues[2]
  val gap = m.groupValues[5]
  val rest = m.groupValues[6]
  // "-" 단독이나 "1." 단독도 빈 항목이다. 공백 없이 글이 붙으면 목록이 아니다(정규식이 보장).
  val ordered = m.groupValues[3].isNotEmpty()
  val gapWidth = if (gap.isEmpty()) 1 else if (gap.length > 4) 1 else gap.length
  return Marker(
    ordered = ordered,
    bullet = if (ordered) m.groupValues[4][0] else token[0],
    number = if (ordered) m.groupValues[3].toIntOrNull() ?: 1 else 0,
    contentIndent = lead + token.length + gapWidth,
    rest = if (gap.length > 4) " ".repeat(gap.length - 1) + rest else rest,
  )
}

private fun isQuote(line: String): Boolean = indentOf(line) <= 3 && line.trimStart().startsWith(">")

private fun stripQuote(line: String): String {
  val t = line.trimStart()
  if (!t.startsWith(">")) return line
  val rest = t.substring(1)
  return if (rest.startsWith(" ")) rest.substring(1) else rest
}

/** 문단을 끊는 블록 시작인가(빈 줄 제외). 번호 목록은 1로 시작할 때만 문단을 끊는다(CommonMark). */
private fun interruptsParagraph(line: String): Boolean {
  if (fenceOf(line) != null || atxHeading(line) != null || isThematicBreak(line) || isQuote(line)) return true
  val marker = markerOf(line) ?: return false
  if (marker.rest.isBlank()) return false
  return !marker.ordered || marker.number == 1
}

fun parseMarkdownBlocks(raw: String): List<MdBlock> = parseMarkdownDocument(raw).blocks

fun parseMarkdownDocument(raw: String): MdDocument {
  val refs = LinkedHashMap<String, String>()
  val blocks = parseBlocks(raw.split('\n'), 0, refs)
  return MdDocument(blocks, refs)
}

private fun parseBlocks(lines: List<String>, depth: Int, refs: MutableMap<String, String>): List<MdBlock> {
  val out = ArrayList<MdBlock>()
  val paragraph = ArrayList<String>()
  fun flush() {
    if (paragraph.isNotEmpty()) {
      out.add(MdBlock.Paragraph(paragraph.joinToString("\n") { it.trim() }))
      paragraph.clear()
    }
  }
  var i = 0
  while (i < lines.size) {
    val line = lines[i]
    if (line.isBlank()) { flush(); i++; continue }

    // 참조형 링크 정의: 문단을 끊지 않는다(문단 중간이면 글로 둔다). 같은 이름은 처음 정의가 이긴다.
    if (paragraph.isEmpty()) {
      val def = LINK_DEFINITION.matchEntire(line)
      if (def != null && def.groupValues[1].isNotBlank()) {
        val label = normalizeLinkLabel(def.groupValues[1])
        if (refs.size < MAX_REFS && label !in refs) refs[label] = def.groupValues[2]
        i++
        continue
      }
    }

    // 펜스 코드
    val fence = fenceOf(line)
    if (fence != null) {
      flush()
      val fenceIndent = indentOf(line)
      val body = ArrayList<String>()
      i++
      while (i < lines.size && !closes(fence, lines[i])) {
        body.add(dedent(lines[i], fenceIndent))
        i++
      }
      if (i < lines.size) i++ // 닫는 펜스
      out.add(MdBlock.Code(fence.info.split(' ', '\t').firstOrNull { it.isNotEmpty() }, body.joinToString("\n")))
      continue
    }

    // setext 제목: 문단 바로 다음의 === / --- 줄
    if (paragraph.isNotEmpty() && (SETEXT_1.matches(line) || SETEXT_2.matches(line))) {
      val level = if (SETEXT_1.matches(line)) 1 else 2
      out.add(MdBlock.Heading(level, paragraph.joinToString(" ") { it.trim() }))
      paragraph.clear()
      i++
      continue
    }

    // 들여 쓴 코드(문단 이어쓰기가 아닐 때)
    if (paragraph.isEmpty() && indentOf(line) >= 4) {
      val body = ArrayList<String>()
      while (i < lines.size && (lines[i].isBlank() || indentOf(lines[i]) >= 4)) {
        body.add(dedent(lines[i], 4))
        i++
      }
      while (body.isNotEmpty() && body.last().isBlank()) body.removeAt(body.size - 1)
      out.add(MdBlock.Code(null, body.joinToString("\n")))
      continue
    }

    val atx = atxHeading(line)
    if (atx != null) {
      flush()
      out.add(MdBlock.Heading(atx.first, atx.second))
      i++
      continue
    }

    if (isThematicBreak(line)) {
      flush()
      out.add(MdBlock.Rule)
      i++
      continue
    }

    if (isQuote(line)) {
      flush()
      val inner = ArrayList<String>()
      while (i < lines.size) {
        val l = lines[i]
        when {
          isQuote(l) -> inner.add(stripQuote(l))
          // 게으른 이어쓰기: 인용 문단 뒤의 빈 줄 아닌 일반 줄
          l.isNotBlank() && inner.isNotEmpty() && inner.last().isNotBlank() && !interruptsParagraph(l) -> inner.add(l)
          else -> break
        }
        i++
      }
      out.add(if (depth >= MAX_DEPTH) MdBlock.Paragraph(inner.joinToString("\n")) else MdBlock.Quote(parseBlocks(inner, depth + 1, refs)))
      continue
    }

    val marker = markerOf(line)
    if (marker != null && (paragraph.isEmpty() || interruptsParagraph(line))) {
      flush()
      val items = ArrayList<MdListItem>()
      var current: Marker = marker
      while (true) {
        val itemLines = ArrayList<String>()
        itemLines.add(current.rest)
        i++
        var sawBlank = false
        while (i < lines.size) {
          val l = lines[i]
          if (l.isBlank()) { sawBlank = true; itemLines.add(""); i++; continue }
          if (indentOf(l) >= current.contentIndent) {
            itemLines.add(dedent(l, current.contentIndent)); sawBlank = false; i++; continue
          }
          // 게으른 이어쓰기: 빈 줄 없이 이어진 일반 글
          if (!sawBlank && markerOf(l) == null && !interruptsParagraph(l)) {
            itemLines.add(l.trim()); i++; continue
          }
          break
        }
        while (itemLines.isNotEmpty() && itemLines.last().isBlank()) itemLines.removeAt(itemLines.size - 1)
        var task: Boolean? = null
        val first = itemLines.firstOrNull().orEmpty()
        TASK.find(first)?.let { t ->
          task = t.groupValues[1] != " "
          itemLines[0] = first.substring(t.value.length)
        }
        val blocks = if (depth >= MAX_DEPTH) listOf(MdBlock.Paragraph(itemLines.joinToString("\n"))) else parseBlocks(itemLines, depth + 1, refs)
        items.add(MdListItem(task, blocks))
        // 같은 종류(글머리 기호·번호 구분자)의 다음 항목이면 같은 목록을 잇는다.
        val next = lines.getOrNull(i)?.let { markerOf(it) }
        if (next == null || next.ordered != marker.ordered || next.bullet != marker.bullet) break
        current = next
      }
      out.add(MdBlock.ListBlock(marker.ordered, marker.number, items))
      continue
    }

    paragraph.add(line)
    i++
  }
  flush()
  return out
}
