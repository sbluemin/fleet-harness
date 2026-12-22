package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight

private val whitespace = Regex("\\s+")

/** Same token, word boundary and contiguous-character weights as Console's palette-match.ts. */
internal class PaletteQuery(query: String) {
  private val tokens = query.trim().lowercase().split(whitespace).filter(String::isNotEmpty)

  private data class Match(val exact: Int, val score: Double, val indices: Set<Int>)

  private fun match(label: String, partial: Boolean = false): Match? {
    val folded = label.lowercase()
    // Lowercasing can expand one original character into multiple UTF-16 units.
    val offsets = if (folded.length == label.length) null else IntArray(folded.length).also { map ->
      var next = 0
      for (index in label.indices) repeat(label[index].lowercase().length) {
        if (next < map.size) map[next++] = index
      }
    }
    val indices = if (partial) mutableSetOf<Int>() else null
    var score = 0
    var exact = 0
    for (token in tokens) {
      val first = folded.indexOf(token)
      val positions = if (first >= 0) {
        val boundary = if (first == 0) 0 else folded.indexOf(" $token").let { if (it < 0) first else it + 1 }
        score += 100
        exact++
        (boundary until boundary + token.length).toList()
      } else {
        val found = mutableListOf<Int>()
        var start = 0
        var offset = 0
        while (offset < token.length) {
          val codePoint = token.codePointAt(offset)
          val width = Character.charCount(codePoint)
          val index = folded.indexOf(token.substring(offset, offset + width), start)
          if (index < 0) break
          start = index + width
          found.addAll(index until start)
          offset += width
        }
        if (offset != token.length) {
          if (partial) continue
          return null
        }
        found
      }
      var previous = -2
      for (position in positions) {
        val index = offsets?.get(position) ?: position
        if (index == previous) continue
        score += if (index == previous + 1) 3 else 1
        if (index == 0 || label[index - 1] == ' ') score += 2
        indices?.add(index)
        previous = index
      }
    }
    return Match(exact, score - label.length * 0.01, indices.orEmpty())
  }

  fun <T> ranked(rows: List<T>, labels: (T) -> List<String>): List<T> {
    if (tokens.isEmpty()) return rows
    val order = compareByDescending<Match> { it.exact }.thenByDescending { it.score }
    return rows.mapNotNull { row ->
      labels(row).mapNotNull { match(it) }.minWithOrNull(order)?.let { row to it }
    }.sortedWith(compareBy(order) { it.second }).map { it.first }
  }

  // Tokens may be spread across the title and owner, or only match an untranslated alias.
  fun highlight(text: String, palette: ArchiveSearchPalette): AnnotatedString {
    if (tokens.isEmpty()) return AnnotatedString(text)
    val matched = match(text, partial = true)?.indices.orEmpty()
    return buildAnnotatedString {
      append(text)
      val style = SpanStyle(fontWeight = FontWeight.Bold, color = palette.primaryText, background = palette.selectedBg)
      for (index in matched) addStyle(style, index, index + 1)
    }
  }
}
