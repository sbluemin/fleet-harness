package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue

internal data class ReferenceCandidate(val id: String, val name: String, val label: String = name)
internal data class ReferenceToken(val at: Int, val query: String)

// The IME edits one object character per reference. Display labels never enter its composing buffer.
internal const val REFERENCE_MARK = '\uFFFC'

internal data class ReferenceDocument(
  val value: TextFieldValue = TextFieldValue(),
  val chips: Map<Int, ReferenceCandidate> = emptyMap(),
) {
  val ids get() = chips.toSortedMap().values.map { it.id }.distinct()

  fun serialize(name: (ReferenceCandidate) -> String): String = buildString {
    value.text.forEachIndexed { index, char ->
      val chip = chips[index]
      if (chip == null) append(char) else append("@").append(name(chip))
    }
  }.trim()

  fun token(): ReferenceToken? {
    val caret = value.selection.end
    if (!value.selection.collapsed || caret == 0) return null
    val at = value.text.lastIndexOf('@', caret - 1)
    if (at < 0 || (at > 0 && !value.text[at - 1].isWhitespace())) return null
    val query = value.text.substring(at + 1, caret)
    return if (query.any { it.isWhitespace() || it == '@' || it == REFERENCE_MARK }) null else ReferenceToken(at, query)
  }

  fun suggestions(candidates: List<ReferenceCandidate>): List<ReferenceCandidate> {
    val query = token()?.query ?: return emptyList()
    val selected = ids.toSet()
    return candidates.filter { it.id !in selected && it.label.contains(query, ignoreCase = true) }
  }

  fun startReference(): ReferenceDocument {
    if (token() != null || value.composition != null) return this
    val start = value.selection.min
    val prefix = if (start == 0 || value.text[start - 1].isWhitespace()) "@" else " @"
    return replace(start, value.selection.max, prefix)
  }

  fun select(candidate: ReferenceCandidate): ReferenceDocument {
    val token = token() ?: return this
    if (candidate.id in ids) return this
    return replace(token.at, value.selection.end, "$REFERENCE_MARK ", candidate)
  }

  fun remove(id: String): ReferenceDocument {
    val offset = chips.entries.firstOrNull { it.value.id == id }?.key ?: return this
    return replace(offset, offset + 1, "")
  }

  private fun replace(from: Int, end: Int, text: String, chip: ReferenceCandidate? = null): ReferenceDocument {
    val next = TextFieldValue(value.text.replaceRange(from, end, text), TextRange(from + text.length))
    val updated = remap(next, from, end)
    return if (chip == null) updated else updated.copy(chips = updated.chips + (from to chip))
  }

  fun edit(next: TextFieldValue): ReferenceDocument {
    val old = value.text
    val raw = next.text
    if (old == raw) return copy(value = next)
    val caret = value.selection.end
    // Backspace immediately after insertion consumes the generated separator with the chip.
    if (value.composition == null && next.composition == null && value.selection.collapsed &&
      caret >= 2 && next.selection == TextRange(caret - 1) && chips.containsKey(caret - 2) &&
      old[caret - 1] == ' ' && raw == old.removeRange(caret - 1, caret)
    ) return replace(caret - 2, caret, "")

    // Prefer the actual edit range when two adjacent markers (or spaces) are identical.
    var start = 0
    val limit = minOf(old.length, raw.length, value.selection.min, next.selection.min)
    while (start < limit && old[start] == raw[start]) start++
    var end = old.length
    var tail = raw.length
    while (end > start && tail > start && old[end - 1] == raw[tail - 1]) {
      end--
      tail--
    }
    val updated = remap(next, start, end)
    // A pasted object marker has no identity and must never address a member.
    if ((start until tail).none { raw[it] == REFERENCE_MARK }) return updated
    return updated.copy(value = next.copy(text = raw.replaceRange(start, tail,
      raw.substring(start, tail).replace(REFERENCE_MARK, ' '))))
  }

  private fun remap(next: TextFieldValue, start: Int, end: Int): ReferenceDocument {
    val delta = next.text.length - value.text.length
    val mapped = buildMap {
      for ((offset, chip) in chips) {
        if (offset < start) put(offset, chip)
        else if (offset >= end) put(offset + delta, chip)
      }
    }
    return ReferenceDocument(next, mapped)
  }
}
