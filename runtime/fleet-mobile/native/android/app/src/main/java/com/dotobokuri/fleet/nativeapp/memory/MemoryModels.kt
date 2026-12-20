package com.dotobokuri.fleet.nativeapp.memory

import java.util.Calendar
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Validated fleet-memory branch key.
 * Built-in branches keep their canonical order (`person`, `theater`, `lessons`, `crew`);
 * additional dynamic branches must be 1–14 lowercase ASCII chars starting with `[a-z]`,
 * containing `[a-z0-9]` or single internal hyphens, and excluding reserved UI/OS names.
 */
@ConsistentCopyVisibility
data class MemoryBranch private constructor(val wireValue: String) {
  val isBuiltIn: Boolean
    get() = wireValue in BUILT_IN_KEYS

  companion object {
    val PERSON = MemoryBranch("person")
    val THEATER = MemoryBranch("theater")
    val LESSONS = MemoryBranch("lessons")
    val CREW = MemoryBranch("crew")

    val BUILT_IN: List<MemoryBranch> = listOf(PERSON, THEATER, LESSONS, CREW)
    private val BUILT_IN_KEYS: Set<String> = BUILT_IN.mapTo(HashSet()) { it.wireValue }

    private val BRANCH_PATTERN = Regex("^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
    private val RESERVED_PATTERN = Regex("^(?:all|description|objective|link|con|prn|aux|nul|com[1-9]|lpt[1-9])$")

    fun isValid(value: String): Boolean =
      value.length in 1..14 && BRANCH_PATTERN.matches(value) && !RESERVED_PATTERN.matches(value)

    fun fromWire(value: String?): MemoryBranch? {
      if (value == null || !isValid(value)) return null
      return when (value) {
        PERSON.wireValue -> PERSON
        THEATER.wireValue -> THEATER
        LESSONS.wireValue -> LESSONS
        CREW.wireValue -> CREW
        else -> MemoryBranch(value)
      }
    }

    /**
     * Built-in branches in canonical order, followed by any custom branches present in [entries]
     * sorted lexicographically by raw wire key.
     */
    fun ordered(entries: List<MemoryEntry>, includeEmptyBuiltIns: Boolean = true): List<MemoryBranch> {
      val seenBuiltIn = HashSet<MemoryBranch>()
      val custom = HashSet<MemoryBranch>()
      for (entry in entries) {
        if (entry.branch.isBuiltIn) {
          seenBuiltIn.add(entry.branch)
        } else {
          custom.add(entry.branch)
        }
      }
      val head = if (includeEmptyBuiltIns) BUILT_IN else BUILT_IN.filter { it in seenBuiltIn }
      val tail = custom.sortedBy { it.wireValue }
      return head + tail
    }
  }
}

enum class MemoryStatusFilter {
  STALE,
  FRESH,
}

enum class MemoryExcerptField {
  SUMMARY,
  WHY,
  HOW,
  REF,
}

data class MemorySource(
  val objectiveId: String,
  val title: String,
)

data class MemoryEntry(
  val ref: String,
  val branch: MemoryBranch,
  val topic: String,
  val slug: String,
  val title: String,
  val description: String,
  val why: String,
  val how: String,
  val sources: List<MemorySource>,
  val links: List<String>,
  val created: Long,
  val updated: Long,
  val verified: Long,
)

data class MemoryResponsePayload(
  val commodoreId: String?,
  val entries: List<MemoryEntry>,
)

data class MemoryTopicGroup(
  val branch: MemoryBranch,
  val topic: String,
  val entries: List<MemoryEntry>,
)

data class MemoryBranchGroup(
  val branch: MemoryBranch,
  val count: Int,
  val topics: List<MemoryTopicGroup>,
)

data class MemoryExcerpt(
  val field: MemoryExcerptField,
  val text: String,
)

object MemoryTiming {
  /** Matches `MEMORY_STALE_MS` (30 days in ms). */
  const val STALE_MS: Long = 30L * 24L * 60L * 60L * 1000L

  /** Matches `MAP_RECENT_MS` (7 days in ms). */
  const val FRESH_MS: Long = 7L * 24L * 60L * 60L * 1000L
}

internal object MemoryJsonParser {
  fun encodeRequest(commodoreId: String): ByteArray =
    JSONObject()
      .put("commodoreId", commodoreId)
      .put("dynamicBranches", true)
      .toString()
      .encodeToByteArray()

  fun parseResponse(bytes: ByteArray): MemoryResponsePayload {
    val root = JSONObject(bytes.decodeToString(throwOnInvalidSequence = true))
    val commodoreId = root.optString("commodoreId").takeIf { it.isNotEmpty() }
    val rawEntries = root.optJSONArray("entries") ?: JSONArray()
    val entries = buildList(rawEntries.length()) {
      for (index in 0 until rawEntries.length()) {
        val obj = rawEntries.optJSONObject(index) ?: continue
        parseEntry(obj)?.let(::add)
      }
    }
    return MemoryResponsePayload(commodoreId = commodoreId, entries = entries)
  }

  private fun parseEntry(obj: JSONObject): MemoryEntry? {
    val ref = obj.optString("ref").takeIf { it.isNotBlank() } ?: return null
    val branch = MemoryBranch.fromWire(obj.optString("branch")) ?: return null
    val topic = obj.optString("topic", "")
    val slug = obj.optString("slug", "")
    val title = obj.optString("title").takeIf { it.isNotBlank() } ?: ref
    val description = obj.optString("description", "")
    val why = obj.optString("why", "")
    val how = obj.optString("how", "")
    val sources = parseSources(obj.optJSONArray("sources"))
    val links = parseStringList(obj.optJSONArray("links"))
    val created = obj.optLong("created", 0L)
    val updated = obj.optLong("updated", 0L)
    val verified = obj.optLong("verified", 0L)
    return MemoryEntry(
      ref = ref,
      branch = branch,
      topic = topic,
      slug = slug,
      title = title,
      description = description,
      why = why,
      how = how,
      sources = sources,
      links = links,
      created = created,
      updated = updated,
      verified = verified,
    )
  }

  private fun parseSources(array: JSONArray?): List<MemorySource> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
      for (index in 0 until array.length()) {
        val item = array.optJSONObject(index) ?: continue
        val objectiveId = item.optString("objectiveId").takeIf { it.isNotBlank() } ?: continue
        val title = item.optString("title").takeIf { it.isNotBlank() } ?: objectiveId
        add(MemorySource(objectiveId = objectiveId, title = title))
      }
    }
  }

  private fun parseStringList(array: JSONArray?): List<String> {
    if (array == null) return emptyList()
    return buildList(array.length()) {
      for (index in 0 until array.length()) {
        val value = array.optString(index).takeIf { it.isNotBlank() } ?: continue
        add(value)
      }
    }
  }
}

object MemoryProjection {
  fun isStale(entry: MemoryEntry, nowMs: Long = System.currentTimeMillis()): Boolean =
    entry.verified > 0L && (nowMs - entry.verified) > MemoryTiming.STALE_MS

  fun isFresh(entry: MemoryEntry, nowMs: Long = System.currentTimeMillis()): Boolean =
    entry.updated > 0L && (nowMs - entry.updated) <= MemoryTiming.FRESH_MS

  fun matchesStatus(entry: MemoryEntry, filter: MemoryStatusFilter?, nowMs: Long): Boolean = when (filter) {
    null -> true
    MemoryStatusFilter.STALE -> isStale(entry, nowMs)
    MemoryStatusFilter.FRESH -> isFresh(entry, nowMs)
  }

  fun matchesQuery(entry: MemoryEntry, query: String): Boolean {
    val needle = query.trim().lowercase(Locale.getDefault())
    if (needle.isEmpty()) return true
    val fields = listOf(entry.title, entry.description, entry.topic, entry.why, entry.how, entry.ref)
    return fields.any { it.lowercase(Locale.getDefault()).contains(needle) }
  }

  /** Mirrors `textExcerpt` in `commodore-memory.tsx`. */
  fun textExcerpt(text: String, query: String, before: Int = 16, after: Int = 28): String? {
    val needle = query.trim().lowercase(Locale.getDefault())
    if (needle.isEmpty()) return null
    val lower = text.lowercase(Locale.getDefault())
    if (lower.length != text.length) return null
    val at = lower.indexOf(needle)
    if (at < 0) return null

    var start = (at - before).coerceAtLeast(0)
    var end = (at + needle.length + after).coerceAtMost(text.length)

    if (start > 0) {
      val space = text.lastIndexOf(' ', start)
      if (space >= 0 && start - space <= 8) start = (space + 1).coerceAtMost(text.length)
    }
    if (end < text.length) {
      val space = text.indexOf(' ', end)
      if (space >= 0 && space - end <= 8) end = space
    }
    if (start > end) return null
    val prefix = if (start > 0) "…" else ""
    val suffix = if (end < text.length) "…" else ""
    return "$prefix${text.substring(start, end)}$suffix"
  }

  /** Mirrors `MemoryRowNote` + `memoryExcerpt` in `commodore-mobile-memory.tsx`. */
  fun rowExcerpt(entry: MemoryEntry, query: String): MemoryExcerpt? {
    val needle = query.trim().lowercase(Locale.getDefault())
    if (needle.isEmpty()) return null
    if (entry.description.lowercase(Locale.getDefault()).contains(needle)) return null
    if (entry.title.lowercase(Locale.getDefault()).contains(needle)) return null

    val candidates = listOf(
      MemoryExcerptField.SUMMARY to entry.description,
      MemoryExcerptField.WHY to entry.why,
      MemoryExcerptField.HOW to entry.how,
      MemoryExcerptField.REF to entry.ref,
    )
    for ((field, value) in candidates) {
      val snippet = textExcerpt(value, needle)
      if (snippet != null) return MemoryExcerpt(field = field, text = snippet)
    }
    return null
  }

  /** Mirrors `MemoryHighlight` safe range calculation. */
  fun highlightRanges(text: String, query: String): List<IntRange> {
    val needle = query.trim().lowercase(Locale.getDefault())
    if (needle.isEmpty()) return emptyList()
    val lower = text.lowercase(Locale.getDefault())
    if (lower.length != text.length) return emptyList()

    val ranges = mutableListOf<IntRange>()
    var from = 0
    while (from < lower.length) {
      val at = lower.indexOf(needle, from)
      if (at < 0) break
      ranges.add(at until (at + needle.length))
      from = at + needle.length
    }
    return ranges
  }

  /** Mirrors `memoryLinks` in `commodore-memory.tsx` (bidirectional outgoing + incoming). */
  fun relatedLinks(entry: MemoryEntry, entries: List<MemoryEntry>): List<MemoryEntry> {
    val seen = linkedSetOf(entry.ref)
    val out = mutableListOf<MemoryEntry>()
    for (ref in entry.links) {
      if (ref in seen) continue
      val found = entries.firstOrNull { it.ref == ref } ?: continue
      seen.add(found.ref)
      out.add(found)
    }
    for (candidate in entries) {
      if (candidate.ref in seen) continue
      if (entry.ref in candidate.links) {
        seen.add(candidate.ref)
        out.add(candidate)
      }
    }
    return out
  }

  fun sharedObjectiveEntries(
    entry: MemoryEntry,
    entries: List<MemoryEntry>,
    excludingRefs: Set<String>,
  ): List<MemoryEntry> {
    val ownSourceIds = entry.sources.mapTo(HashSet()) { it.objectiveId }
    if (ownSourceIds.isEmpty()) return emptyList()
    return entries.filter { candidate ->
      candidate.ref != entry.ref &&
        candidate.ref !in excludingRefs &&
        candidate.sources.any { it.objectiveId in ownSourceIds }
    }
  }

  fun entriesForSource(objectiveId: String, entries: List<MemoryEntry>): List<MemoryEntry> =
    entries.filter { entry -> entry.sources.any { it.objectiveId == objectiveId } }

  fun groupBranches(
    entries: List<MemoryEntry>,
    query: String,
    statusFilter: MemoryStatusFilter?,
    nowMs: Long = System.currentTimeMillis(),
  ): List<MemoryBranchGroup> {
    val visible = entries.filter { entry ->
      matchesStatus(entry, statusFilter, nowMs) && matchesQuery(entry, query)
    }
    return MemoryBranch.ordered(visible, includeEmptyBuiltIns = false).mapNotNull { branch ->
      val inBranch = visible.filter { it.branch == branch }
      if (inBranch.isEmpty()) return@mapNotNull null
      val topicOrder = LinkedHashSet<String>()
      for (item in inBranch) topicOrder.add(item.topic)
      val topics = topicOrder.map { topic ->
        MemoryTopicGroup(
          branch = branch,
          topic = topic,
          entries = inBranch.filter { it.topic == topic },
        )
      }
      MemoryBranchGroup(branch = branch, count = inBranch.size, topics = topics)
    }
  }

  fun formatDay(timestampMs: Long): String {
    if (timestampMs <= 0L) return "--"
    val cal = Calendar.getInstance().apply { timeInMillis = timestampMs }
    return String.format(Locale.US, "%02d-%02d", cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH))
  }

  fun formatDayTime(timestampMs: Long): String {
    if (timestampMs <= 0L) return "--"
    val cal = Calendar.getInstance().apply { timeInMillis = timestampMs }
    return String.format(
      Locale.US,
      "%02d-%02d %02d:%02d",
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH),
      cal.get(Calendar.HOUR_OF_DAY),
      cal.get(Calendar.MINUTE),
    )
  }
}
