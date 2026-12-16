package com.dotobokuri.fleet.nativeapp.openui

/**
 * 메시지 본문을 일반 마크다운 구간과 OpenUI 펜스 구간으로 나눈다. Android·Compose 의존이 없다.
 *
 * 웹(runtime/fleet-screen/foundation/markdown/core.ts)과 같이 펜스 언어가 `openui-lang` 또는 별칭 `openui`인
 * 최상위 펜스만 OpenUI로 본다. 다른 펜스 안의 예시, 인용(`>`)·목록 안의 펜스, 4칸 이상 들여 쓴 줄은 일반 글로 남긴다.
 * 닫는 펜스는 여는 펜스와 같은 문자이며 길이가 같거나 길어야 하고 뒤에 공백만 올 수 있다.
 * 구간 사이의 글은 한 글자도 버리지 않는다(앞뒤 빈 줄만 정리).
 */
sealed interface OpenUiSegment {
  /** 일반 글. 호출자의 기존 마크다운 렌더러에 그대로 넘긴다. */
  data class Markdown(val text: String) : OpenUiSegment

  /** OpenUI 펜스 본문. [closed]가 false면 메시지 끝까지 닫히지 않은 펜스다. */
  data class Block(val source: String, val closed: Boolean) : OpenUiSegment
}

val OPENUI_LANGUAGES: Set<String> = setOf("openui-lang", "openui")

internal data class Fence(val char: Char, val length: Int, val info: String)

/** 줄 하나가 펜스 줄이면 정보를 돌려준다. 들여쓰기는 3칸까지만 허용한다. */
internal fun fenceOf(line: String): Fence? {
  var indent = 0
  while (indent < line.length && line[indent] == ' ') indent++
  if (indent > 3 || indent >= line.length) return null
  val ch = line[indent]
  if (ch != '`' && ch != '~') return null
  var end = indent
  while (end < line.length && line[end] == ch) end++
  val length = end - indent
  if (length < 3) return null
  val info = line.substring(end).trim()
  // CommonMark: 백틱 펜스의 정보 문자열에는 백틱이 올 수 없다.
  if (ch == '`' && info.contains('`')) return null
  return Fence(ch, length, info)
}

internal fun closes(open: Fence, line: String): Boolean {
  val candidate = fenceOf(line) ?: return false
  return candidate.char == open.char && candidate.length >= open.length && candidate.info.isEmpty()
}

private fun isOpenUiInfo(info: String): Boolean {
  val language = info.split(' ', '\t').firstOrNull { it.isNotEmpty() } ?: return false
  return language in OPENUI_LANGUAGES
}

/** OpenUI 펜스가 하나도 없으면 원문 그대로 한 구간을 돌려준다(기존 렌더링과 동일). */
fun splitOpenUiSegments(raw: String): List<OpenUiSegment> {
  if (!raw.contains("openui")) return listOf(OpenUiSegment.Markdown(raw))
  val lines = raw.split('\n')
  val out = ArrayList<OpenUiSegment>()
  val text = ArrayList<String>()
  var found = false

  fun flushText() {
    if (text.isEmpty()) return
    val joined = text.joinToString("\n").trim('\n', '\r')
    text.clear()
    if (joined.isNotBlank()) out.add(OpenUiSegment.Markdown(joined))
  }

  var i = 0
  while (i < lines.size) {
    val line = lines[i]
    val fence = fenceOf(line)
    if (fence == null) {
      text.add(line)
      i++
      continue
    }
    if (!isOpenUiInfo(fence.info)) {
      // 일반 코드 펜스: 닫힐 때까지 안쪽을 통째로 일반 글로 둔다(안의 openui 예시를 오인하지 않는다).
      text.add(line)
      i++
      while (i < lines.size) {
        val inner = lines[i]
        text.add(inner)
        i++
        if (closes(fence, inner)) break
      }
      continue
    }
    found = true
    flushText()
    val body = ArrayList<String>()
    i++
    var closed = false
    while (i < lines.size) {
      val inner = lines[i]
      i++
      if (closes(fence, inner)) {
        closed = true
        break
      }
      body.add(inner)
    }
    out.add(OpenUiSegment.Block(body.joinToString("\n"), closed))
  }
  if (!found) return listOf(OpenUiSegment.Markdown(raw))
  flushText()
  return out
}
