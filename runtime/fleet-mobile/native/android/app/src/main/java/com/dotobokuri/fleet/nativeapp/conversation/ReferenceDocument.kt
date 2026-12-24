package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue

internal const val MAX_COMMODORE_REFERENCES = 12
internal const val MAX_COMMODORE_ENTITY_REFERENCES = 3

enum class ReferenceCandidateKind {
  OBJECTIVE,
  PEER_OBJECTIVE,
  COMMODORE,
  /** Admiral only. */
  OPERATION,
  PLUGIN,
}

data class ReferenceLimits(
  val maxTotal: Int = MAX_COMMODORE_REFERENCES,
  val maxEntities: Int = MAX_COMMODORE_ENTITY_REFERENCES,
)

data class ReferenceCandidate(
  val id: String,
  val name: String,
  val label: String = name,
  val kind: ReferenceCandidateKind = ReferenceCandidateKind.COMMODORE,
  val ownerCommodoreId: String? = null,
  val subtitle: String? = null,
  val indented: Boolean = false,
  val disabled: Boolean = false,
  val disabledBadge: String? = null,
  val executionMode: String? = null,
  val emoji: String? = null,
) {
  val key: String
    get() = when (kind) {
      ReferenceCandidateKind.COMMODORE -> id
      ReferenceCandidateKind.OBJECTIVE -> "objective:$id"
      ReferenceCandidateKind.PEER_OBJECTIVE -> "peerObjective:${ownerCommodoreId.orEmpty()}:$id"
      ReferenceCandidateKind.OPERATION -> "operation:$id"
      ReferenceCandidateKind.PLUGIN -> "plugin:$id"
    }

  val isEntity: Boolean
    get() = kind == ReferenceCandidateKind.COMMODORE ||
      kind == ReferenceCandidateKind.OPERATION ||
      kind == ReferenceCandidateKind.OBJECTIVE ||
      kind == ReferenceCandidateKind.PEER_OBJECTIVE
}

data class ReferenceToken(val at: Int, val query: String)
data class SlashCommandToken(val query: String, val end: Int)

sealed interface CommodoreOutgoingReference {
  data class OwnedObjective(val id: String) : CommodoreOutgoingReference
  data class PeerObjective(val id: String, val commodoreId: String) : CommodoreOutgoingReference
  data class Commodore(val id: String) : CommodoreOutgoingReference
  data class Operation(val id: String) : CommodoreOutgoingReference
  data class Plugin(val id: String) : CommodoreOutgoingReference
}

// The IME edits one object character per reference. Display labels never enter its composing buffer.
internal const val REFERENCE_MARK = '\uFFFC'

data class ReferenceDocument(
  val value: TextFieldValue = TextFieldValue(),
  val chips: Map<Int, ReferenceCandidate> = emptyMap(),
) {
  val ids get() = chips.toSortedMap().values.map { it.id }.distinct()
  val keys get() = chips.toSortedMap().values.map { it.key }.distinct()
  val entityCount get() = chips.values.count { it.isEntity }

  fun serialize(name: (ReferenceCandidate) -> String): String = buildString {
    value.text.forEachIndexed { index, char ->
      val chip = chips[index]
      if (chip == null) append(char) else append("@").append(name(chip))
    }
  }.trim()

  /**
   * Serializes a 1:1 Commodore message: keeps inline U+FFFC markers at valid chip positions
   * in exact order alongside the matching outgoing `references` payload.
   * A Console that predates operation references refuses them; [operationsAsText] spells those out.
   */
  fun serializeCommodoreMessage(operationsAsText: Boolean = false): Pair<String, List<CommodoreOutgoingReference>> {
    val refs = ArrayList<CommodoreOutgoingReference>(chips.size)
    val sb = StringBuilder(value.text.length)
    value.text.forEachIndexed { index, char ->
      if (char == REFERENCE_MARK) {
        val chip = chips[index]
        val outgoing = chip?.toOutgoingReference()
        if (operationsAsText && outgoing is CommodoreOutgoingReference.Operation) {
          sb.append('@').append(chip.name)
        } else if (outgoing != null) {
          sb.append(REFERENCE_MARK)
          refs.add(outgoing)
        }
      } else {
        sb.append(char)
      }
    }
    return sb.toString().trim() to refs
  }

  fun token(): ReferenceToken? {
    val caret = value.selection.end
    if (!value.selection.collapsed || caret == 0) return null
    val at = value.text.lastIndexOf('@', caret - 1)
    if (at < 0 || (at > 0 && !value.text[at - 1].isWhitespace())) return null
    val query = value.text.substring(at + 1, caret)
    return if (query.any { it.isWhitespace() || it == '@' || it == REFERENCE_MARK }) null else ReferenceToken(at, query)
  }

  fun slashToken(): SlashCommandToken? {
    val caret = value.selection.end
    if (!value.selection.collapsed || caret == 0) return null
    if (!value.text.startsWith('/')) return null
    val query = value.text.substring(1, caret)
    return if (query.any { it.isWhitespace() || it == '/' || it == '@' || it == REFERENCE_MARK }) null
    else SlashCommandToken(query, caret)
  }

  fun canSelect(candidate: ReferenceCandidate, limits: ReferenceLimits? = null): Boolean {
    if (candidate.disabled) return false
    if (candidate.key in keys) return false
    if (limits != null) {
      if (chips.size >= limits.maxTotal) return false
      if (candidate.isEntity && entityCount >= limits.maxEntities) return false
    }
    return true
  }

  fun suggestions(candidates: List<ReferenceCandidate>, limits: ReferenceLimits? = null): List<ReferenceCandidate> {
    val query = token()?.query ?: return emptyList()
    val selected = keys.toSet()
    return candidates.filter {
      !it.disabled && it.key !in selected && (
        it.label.contains(query, ignoreCase = true) ||
          (it.subtitle?.contains(query, ignoreCase = true) == true)
        )
    }.filter { candidate ->
      limits == null || (chips.size < limits.maxTotal && (!candidate.isEntity || entityCount < limits.maxEntities))
    }
  }

  fun startReference(): ReferenceDocument {
    if (token() != null || value.composition != null) return this
    val start = value.selection.min
    val prefix = if (start == 0 || value.text[start - 1].isWhitespace()) "@" else " @"
    return replace(start, value.selection.max, prefix)
  }

  fun clearToken(): ReferenceDocument {
    val tok = token()
    if (tok != null) return replace(tok.at, value.selection.end, "")
    val slash = slashToken()
    if (slash != null) return replace(0, slash.end, "")
    return this
  }

  fun select(candidate: ReferenceCandidate, limits: ReferenceLimits? = null): ReferenceDocument {
    val token = token() ?: return this
    if (!canSelect(candidate, limits)) return this
    return replace(token.at, value.selection.end, "$REFERENCE_MARK ", candidate)
  }

  fun remove(id: String): ReferenceDocument {
    val offset = chips.entries.firstOrNull { it.value.id == id || it.value.key == id }?.key ?: return this
    return replace(offset, offset + 1, "")
  }

  fun fillDraft(text: String, preserveExisting: Boolean): ReferenceDocument {
    val hasExistingText = value.text.isNotBlank()
    val preserve = preserveExisting && (hasExistingText || chips.isNotEmpty())
    if (!preserve) {
      return ReferenceDocument(TextFieldValue(text, TextRange(text.length)), emptyMap())
    }
    if (hasExistingText && value.text.contains(text)) {
      return copy(value = value.copy(selection = TextRange(value.text.length)))
    }
    val prefix = if (value.text.endsWith("\n") || value.text.isEmpty()) "" else "\n\n"
    val nextText = value.text.trimEnd() + prefix + text
    // Existing chips stay at their original offsets because we only trim trailing spaces after the last chip
    // or append after existing content.
    val trimmedLength = value.text.trimEnd().length
    val safeChips = chips.filterKeys { it < trimmedLength }
    return ReferenceDocument(TextFieldValue(nextText, TextRange(nextText.length)), safeChips)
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

  companion object {
    fun fromPlainText(text: String, selectionEnd: Int = text.length): ReferenceDocument =
      ReferenceDocument(TextFieldValue(text, TextRange(selectionEnd.coerceIn(0, text.length))), emptyMap())
  }
}

private fun ReferenceCandidate.toOutgoingReference(): CommodoreOutgoingReference? = when (kind) {
  ReferenceCandidateKind.OBJECTIVE -> CommodoreOutgoingReference.OwnedObjective(id)
  ReferenceCandidateKind.PEER_OBJECTIVE -> ownerCommodoreId?.takeIf { it.isNotBlank() }?.let {
    CommodoreOutgoingReference.PeerObjective(id, it)
  }
  ReferenceCandidateKind.COMMODORE -> CommodoreOutgoingReference.Commodore(id)
  ReferenceCandidateKind.OPERATION -> CommodoreOutgoingReference.Operation(id)
  ReferenceCandidateKind.PLUGIN -> CommodoreOutgoingReference.Plugin(id)
}
