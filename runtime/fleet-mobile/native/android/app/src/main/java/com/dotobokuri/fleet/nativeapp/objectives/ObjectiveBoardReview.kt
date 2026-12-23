package com.dotobokuri.fleet.nativeapp.objectives

import org.json.JSONObject

internal data class BoardFilters(
  val query: String = "",
  val onlyAttention: Boolean = false,
  val onlyDue: Boolean = false,
  val onlyOverdue: Boolean = false,
  val owners: Set<String> = emptySet(),
) {
  val search = query.trim()
  fun includes(owner: String) = owners.isEmpty() || owner in owners

  fun selectOwner(id: String?) = copy(
    owners = if (id == null || owners.singleOrNull() == id) emptySet() else setOf(id),
  )
  fun toggleOwner(id: String) = copy(owners = if (id in owners) owners - id else owners + id)
}

internal data class BoardAsk(
  val id: String,
  val owner: String,
  val at: Long,
  val objectiveId: String?,
  val objectiveTitle: String?,
  val reason: String,
  val questions: List<String>,
  val executionMode: String? = null,
) {
  val summary get() = questions.firstOrNull()?.ifBlank { null } ?: reason
}

internal fun parseBoardAsks(json: String, owner: String): List<BoardAsk> {
  val root = JSONObject(json)
  require(root.getString("commodoreId") == owner)
  val state = root.getJSONObject("state")
  if (state.isNull("asks")) return emptyList()
  val asks = state.getJSONArray("asks")
  val titles = root.optJSONObject("asks")?.optJSONObject("objectives")
  return buildList {
    for (i in 0 until asks.length()) {
      val ask = asks.getJSONObject(i)
      if (!ask.isNull("settled")) continue
      val id = (ask.opt("id") as? String)?.takeIf { it.isNotBlank() } ?: continue
      val objectiveId = ask.opt("objectiveId") as? String
      val questions = ask.getJSONArray("questions")
      if (questions.length() == 0) continue
      val meta = objectiveId?.let { titles?.optJSONObject(it) }
      val executionMode = (meta?.opt("executionMode") as? String)?.trim()?.takeIf { it.isNotEmpty() }
      add(BoardAsk(
        id, owner, ask.getLong("at"), objectiveId,
        meta?.opt("title") as? String,
        ask.optString("reason", "").trim(),
        List(questions.length()) { questions.getJSONObject(it).getString("text").trim() },
        executionMode = executionMode,
      ))
    }
  }
}

internal sealed interface BoardReview {
  val owner: String
  val key: String

  data class Question(val ask: BoardAsk) : BoardReview {
    override val owner get() = ask.owner
    override val key get() = "ask:$owner:${ask.id}"
  }

  data class Objective(val item: ObjectiveItem) : BoardReview {
    override val owner get() = item.commodoreId
    override val key get() = "objective:${item.id}"
  }
}

internal data class BoardProjection(
  val columns: Map<ObjectiveBoardColumn, List<ObjectiveItem>>,
  val ownerCounts: Map<String, Int>,
  val reviews: List<BoardReview>,
  val reviewCounts: Map<String, Int>,
)

private val ObjectiveItem.activeDue get() = dueDate.takeUnless { isDone }
internal fun ObjectiveItem.overdue(today: String) = activeDue?.let { it < today } == true

/** Counts ignore owner selection so another owner can be added without clearing the other filters. */
internal fun projectBoard(
  items: List<ObjectiveItem>,
  asks: List<BoardAsk>,
  names: Map<String, String>,
  filters: BoardFilters,
  today: String,
  waiting: Set<String>,
): BoardProjection {
  val query = filters.search.lowercase()
  val visible = items.filter { !it.archived && it.commodoreId in names }
  val matching = visible.filter { item ->
    val attention = item.hasLivePersonHold || item.boardColumn == ObjectiveBoardColumn.REVIEW ||
      item.overdue(today) || item.awaitingHandoff || item.id in waiting || item.members.any { it.id in waiting }
    (!filters.onlyAttention || attention) &&
      (!filters.onlyDue || item.activeDue != null) &&
      (!filters.onlyOverdue || item.overdue(today)) &&
      (query.isEmpty() || "${item.title} ${item.note.trim()} ${names[item.commodoreId]}".lowercase().contains(query))
  }
  val targets = matching.filter {
    it.hasLivePersonHold || it.boardColumn == ObjectiveBoardColumn.REVIEW || it.overdue(today)
  }.distinctBy { it.id }.sortedWith(
    compareByDescending<ObjectiveItem> { it.hasLivePersonHold }
      .thenByDescending { it.overdue(today) }
      .thenBy { it.activeDue == null }
      .thenBy { it.activeDue }
      .thenByDescending { it.boardUpdatedAt ?: it.createdAt },
  )
  val byKey = visible.associateBy { it.selectionKey }
  val questions = if (filters.onlyDue || filters.onlyOverdue) emptyList() else asks
    .filter { it.owner in names }
    .map { ask ->
      val boardObj = ask.objectiveId?.let { byKey[ObjectiveSelectionKey(ask.owner, it)] }
      if (boardObj == null) ask else ask.copy(
        objectiveTitle = boardObj.title,
        executionMode = boardObj.executionMode ?: ask.executionMode,
      )
    }
    .filter { ask ->
      query.isEmpty() || ask.reason.lowercase().contains(query) ||
        names.getValue(ask.owner).lowercase().contains(query) ||
        ask.objectiveTitle.orEmpty().lowercase().contains(query) ||
        ask.questions.any { it.lowercase().contains(query) }
    }
    .distinctBy { it.owner to it.id }
    .sortedWith(compareBy<BoardAsk> { it.at }.thenBy { it.id })
  val reviews = questions.map { BoardReview.Question(it) } + targets.map { BoardReview.Objective(it) }
  return BoardProjection(
    matching.filter { filters.includes(it.commodoreId) }.groupBy { it.boardColumn },
    matching.groupingBy { it.commodoreId }.eachCount(),
    reviews.filter { filters.includes(it.owner) },
    reviews.groupingBy { it.owner }.eachCount(),
  )
}

/** Walk the original order even if a live update moved or removed several rows at once. */
internal data class ReviewCursor(val keys: List<String>, val index: Int) {
  val key get() = keys[index]

  fun resume(available: Set<String>, skipCurrent: Boolean = false): String? {
    for (offset in (if (skipCurrent) 1 else 0) until keys.size) {
      val candidate = keys[(index + offset) % keys.size]
      if (candidate in available) return candidate
    }
    return null
  }
}

internal data class ReviewReturn(val filters: BoardFilters, val cursor: ReviewCursor)

internal fun ObjectiveItem.reviewClearedBy(next: ObjectiveItem): Boolean =
  (hasLivePersonHold && !next.hasLivePersonHold) ||
    (!hasLivePersonHold && criteriaProposals.isNotEmpty() && next.criteriaProposals.isEmpty() && !next.awaitingReview) ||
    (awaitingReview && !isDone && (!next.awaitingReview || next.isDone))

// A 409 can also mean busy, changed revisions, or a validation failure. Those must keep the draft.
internal fun ObjectiveActionException.reviewGone(): Boolean =
  (httpStatus == 404 && serverCode !in setOf("unknown_member", "unknown_attachment")) || (httpStatus == 409 && serverCode in setOf(
    "unknown_objective", "objective_removed", "not_held", "not_in_review", "objective_done", "followup_settled", "followup_locked", "not_awaiting_handoff",
  ))
