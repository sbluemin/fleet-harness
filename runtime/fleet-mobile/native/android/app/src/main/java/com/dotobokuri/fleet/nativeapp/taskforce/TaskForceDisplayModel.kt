package com.dotobokuri.fleet.nativeapp.taskforce

internal data class TaskforceReadCursor(val seq: Long, val readCommodoreCount: Long)

internal fun isCountableTaskforceReply(entry: TaskForceEntry) = entry.kind == "commodore" && entry.text.isNotBlank()
internal fun replySourceSeq(entry: TaskForceEntry) = entry.replyTo ?: entry.respondingTo

private val leadingMarker = Regex("""^\s*(?:>\s?|#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)""")
private val inlineMarker = Regex("[*`~_]")
private val whitespace = Regex("""\s+""")

internal fun extractTaskforceExcerpt(text: String, maxChars: Int = 42): String {
  val first = text.lineSequence().map {
    it.replaceFirst(leadingMarker, "").replace(inlineMarker, "").replace(whitespace, " ").trim()
  }.firstOrNull(String::isNotEmpty).orEmpty()
  return if (first.length <= maxChars) first else first.take(maxOf(1, maxChars - 1)).trimEnd() + "…"
}

internal fun computeTaskforceUnreadCount(summary: TaskForceSummary, cursor: TaskforceReadCursor?): Long =
  if (cursor == null || summary.lastSeq <= cursor.seq) 0
  else (summary.counts.commodore - cursor.readCommodoreCount).coerceAtLeast(0)

internal fun computeReadCommodoreCountAtSeq(entries: List<TaskForceEntry>, totalCommodoreCount: Long, readSeq: Long) =
  (totalCommodoreCount - entries.count { it.seq > readSeq && isCountableTaskforceReply(it) }).coerceAtLeast(0)

internal data class TaskForceFold(
  val target: Long, val replacer: Long, val replies: List<TaskForceEntry>,
)
internal data class TaskForceSupersedes(
  val supersededBy: Map<Long, TaskForceEntry>,
  val groupsByTargetSeq: Map<Long, TaskForceFold>,
  val foldedEntryToTarget: Map<Long, Long>,
  val anchorBeforeSeq: Map<Long, List<Long>>,
)

internal fun analyzeTaskforceSupersedes(entries: List<TaskForceEntry>): TaskForceSupersedes {
  val bySeq = entries.associateBy { it.seq }
  val replaced = mutableMapOf<Long, TaskForceEntry>()
  for (entry in entries) {
    val target = entry.supersedes ?: continue
    if (entry.kind != "person" || target >= entry.seq || bySeq[target]?.kind?.let { it != "person" } == true) continue
    replaced.putIfAbsent(target, entry)
  }
  val folded = mutableMapOf<Long, Long>()
  val replies = mutableMapOf<Long, MutableList<TaskForceEntry>>()
  if (replaced.isNotEmpty()) for (entry in entries) {
    if (entry.kind != "commodore" || (entry.text.isBlank() && entry.images.isEmpty())) continue
    val visited = mutableSetOf(entry.seq)
    var source = replySourceSeq(entry)
    while (source != null && visited.add(source)) {
      if (source in replaced) {
        folded[entry.seq] = source
        replies.getOrPut(source) { mutableListOf() }.add(entry)
        break
      }
      val parent = bySeq[source]?.takeIf { it.kind == "commodore" } ?: break
      source = replySourceSeq(parent)
    }
  }
  val groups = replies.mapValues { (target, list) -> TaskForceFold(target, replaced.getValue(target).seq, list) }
  return TaskForceSupersedes(replaced, groups, folded, groups.values.groupBy({ it.replacer }, { it.target }))
}

internal sealed interface TaskForceRow {
  val key: Any
  data class Entry(val item: TaskForceEntry) : TaskForceRow { override val key = item.seq }
  data class Toggle(val group: TaskForceFold) : TaskForceRow { override val key = "fold-${group.target}" }
  data object Boundary : TaskForceRow { override val key = "new-replies" }
}

/** Joins, topic changes and the like are records. A paused discussion is the one the person must know. */
internal val TaskForceEntry.isChatRow: Boolean get() = kind != "system" || code == "chain-paused"

internal fun TaskForceSupersedes.rows(
  entries: List<TaskForceEntry>, expanded: Set<Long>, boundarySeq: Long?,
): List<TaskForceRow> = buildList {
  fun append(entry: TaskForceEntry) {
    if (entry.seq == boundarySeq) add(TaskForceRow.Boundary)
    if (entry.isChatRow) add(TaskForceRow.Entry(entry))
  }
  for (entry in entries) {
    if (entry.seq in foldedEntryToTarget) continue
    for (target in anchorBeforeSeq[entry.seq].orEmpty()) {
      val group = groupsByTargetSeq.getValue(target)
      if (target !in expanded && foldedEntryToTarget[boundarySeq] == target) add(TaskForceRow.Boundary)
      add(TaskForceRow.Toggle(group))
      if (target in expanded) group.replies.forEach(::append)
    }
    append(entry)
  }
}

internal enum class TaskForceProgress { REVIEWING, WAITING, FAILED, SILENT }

internal fun computeTaskforceMemberStatuses(
  members: List<String>, entries: List<TaskForceEntry>, status: TaskForceJudging, chainPaused: Boolean,
): Map<TaskForceProgress, List<String>> {
  val judging = if (chainPaused) emptySet() else status.judging.toSet()
  val reviewing = if (chainPaused) emptySet() else status.reviewing.toSet()
  val groups = mutableMapOf<TaskForceProgress, MutableList<String>>()
  for (id in (members + judging).distinct()) {
    val outcome = status.outcomes[id]?.takeIf { result ->
      entries.none {
        it.at > result.at && (it.kind == "person" || it.kind == "admiral" ||
          (it.kind == "commodore" && (id == it.commodoreId || id in it.mentions)))
      }
    }?.outcome
    val kind = when {
      id in reviewing -> TaskForceProgress.REVIEWING
      outcome == "failed" -> TaskForceProgress.FAILED
      id in judging -> TaskForceProgress.WAITING
      outcome == "silent" -> TaskForceProgress.SILENT
      else -> continue
    }
    groups.getOrPut(kind) { mutableListOf() }.add(id)
  }
  return groups.toSortedMap()
}

// State and ledger events may arrive in either order. Never double count an echoed entry.
internal fun TaskForceSummary.withEntry(entry: TaskForceEntry): TaskForceSummary {
  if (entry.seq < lastSeq) return this
  val counts = when {
    entry.seq == lastSeq -> counts
    isCountableTaskforceReply(entry) -> counts.copy(commodore = counts.commodore + 1)
    entry.kind == "person" -> counts.copy(person = counts.person + 1)
    else -> counts
  }
  return copy(
    lastSeq = entry.seq, counts = counts,
    preview = TaskForcePreview(entry.at, entry.text, entry.seq, TaskForceSpeaker(entry.kind, entry.commodoreId, entry.code)),
  )
}
