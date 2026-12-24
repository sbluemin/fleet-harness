package com.dotobokuri.fleet.nativeapp.admiral

import org.json.JSONObject

/*
 * Pure reading of the operation ledger (the wire still calls an operation a `task`).
 * Rules follow the Console activity panel so both surfaces sort and label work the same way.
 */

/** Fleet Chrome refused a tool call because it is disconnected; the only tool row people still see. */
internal const val CHROME_DISCONNECTED = "chrome_disconnected"

/** Conversation rows: thinking, ordinary tools, automatic reports and plan-stage talk stay out. */
internal fun chatEntries(entries: List<JSONObject>): List<JSONObject> {
  var noticed: String? = null
  return entries.filter { entry ->
    when (entry.str("kind")) {
      "message" -> entry.str("planId").isEmpty()
      "text" -> entry.str("planId").isEmpty() && entry.str("text").isNotBlank() && entry.ids("reportDelegationIds").isEmpty()
      "delegation" -> true
      "result" -> entry.str("outcome") in listOf("error", "cancelled")
      "tool" -> {
        val turn = entry.str("turnId").ifEmpty { "seq:${entry.optLong("seq")}" }
        val show = entry.opt("ok") == false && entry.str("error") == CHROME_DISCONNECTED && noticed != turn
        if (show) noticed = turn
        show
      }
      else -> false
    }
  }
}

/**
 * How a replaced delegation ended: `recovered` when its replacement reaches back through `retryOf`,
 * `superseded` when other work took over, null when nothing replaced it.
 */
internal fun recoveryOf(row: JSONObject, lookup: (String) -> JSONObject?): String? {
  val by = row.str("recoveredBy").ifEmpty { return null }
  val seen = mutableSetOf<String>()
  var cursor = lookup(by)?.str("retryOf").orEmpty()
  while (cursor.isNotEmpty() && seen.add(cursor)) {
    if (cursor == row.str("id")) return "recovered"
    cursor = lookup(cursor)?.str("retryOf").orEmpty()
  }
  return "superseded"
}

internal fun delegationStatus(row: JSONObject, lookup: (String) -> JSONObject?): String = when {
  row.has("excludedAt") -> "excluded"
  else -> recoveryOf(row, lookup) ?: row.str("status").let { status ->
    if (status != "failed" && (row.optBoolean("needsAttention") || row.rows("openAsks").isNotEmpty())) "waiting_input" else status
  }
}

internal enum class Section(val ko: String, val en: String) {
  ATTENTION("확인 필요", "Needs attention"),
  ACTIVE("진행 중", "In progress"),
  RECENT("최근 완료", "Recently finished"),
}

internal data class Operation(val task: JSONObject, val links: List<JSONObject>) {
  val id = task.str("id")
  val upcoming = task.rows("upcoming")
  val hold = task.optJSONObject("hold")
  val section = when {
    task.str("status") == "attention" || hold != null || links.any(::needsPerson) -> Section.ATTENTION
    // The next wave has not sailed, so a finished first wave is not a finished operation.
    task.str("status") == "active" || upcoming.isNotEmpty() -> Section.ACTIVE
    else -> Section.RECENT
  }
  val waves get() = upcoming.groupBy { it.optInt("wave", 1).coerceAtLeast(1) }.toSortedMap()
  val recallable get() = !task.has("archivedAt") && (task.str("status") in listOf("active", "attention") || upcoming.isNotEmpty())
  val at get() = task.optLong("completedAt", task.optLong("updatedAt"))

  /** The first delegation of a retry is over; attention follows the one that replaced it. */
  private fun needsPerson(row: JSONObject): Boolean {
    if (row.has("excludedAt") || row.has("recoveredBy") || links.any { it.str("retryOf") == row.str("id") }) return false
    return row.optBoolean("needsAttention") || row.str("status") in listOf("waiting_input", "failed") || row.rows("openAsks").isNotEmpty()
  }

  fun matches(text: String): Boolean {
    fun JSONObject.containsText(vararg fields: String) = fields.any { str(it).contains(text, ignoreCase = true) }
    return text.isBlank() || task.containsText("title", "description", "emoji") ||
      upcoming.any { it.containsText("goal", "why") } || links.any { row ->
        row.containsText("commodoreAlias", "taskforceName", "request", "summary", "latestReply", "objectiveTitle") ||
          row.rows("objectives").any { it.containsText("title") }
      }
  }
}

internal fun operations(rows: List<JSONObject>, links: Map<String, JSONObject>) = rows.distinctBy { it.str("id") }.map {
  Operation(it, it.ids("delegationIds").distinct().mapNotNull(links::get))
}

/** What the panel lists before anyone searches: everything open, and finished work for a day. */
internal fun Operation.visibleByDefault(now: Long) = !task.has("archivedAt") &&
  (section != Section.RECENT || !task.has("completedAt") || task.optLong("completedAt") + 86_400_000L > now)

internal const val MAX_RECENT_MENTIONS = 5

/** Which operations `@` offers, following the Console: urgent first, then newest. */
internal fun mentionableOperations(rows: List<Operation>, now: Long): List<Operation> =
  rows.filter { it.visibleByDefault(now) }
    .sortedWith(compareBy<Operation> { it.section }.thenByDescending { it.task.optLong("createdAt") }.thenBy { it.id })

/** Title hits first, then operations found by description, whoever has the work, or id. */
internal fun List<Operation>.mentionMatches(query: String): List<Operation> {
  fun String.hit() = contains(query, ignoreCase = true)
  val (titled, others) = partition { it.task.str("title").hit() }
  return titled + others.filter { row ->
    row.task.str("description").hit() || row.id.startsWith(query, ignoreCase = true) ||
      row.links.any { it.str("taskforceName").ifEmpty { it.str("commodoreAlias") }.hit() }
  }
}

/** Every objective this Admiral can name: Commodore summaries first, then what delegations link to. */
internal data class KnownObjective(val row: JSONObject, val owner: String)

internal fun AdmiralState.objective(id: String): KnownObjective? {
  for (owner in details.rows("commodores")) {
    owner.rows("objectives").firstOrNull { it.str("objectiveId") == id }
      ?.let { return KnownObjective(it, owner.str("commodoreId")) }
  }
  for (link in delegations.values) {
    val row = link.rows("objectives").firstOrNull { it.str("objectiveId") == id } ?: continue
    val owner = row.str("commodoreId").ifEmpty { link.str("commodoreId").takeUnless { it.startsWith(TASKFORCE) }.orEmpty() }
    return KnownObjective(row, owner)
  }
  return null
}

/** Delegations and the composer address a TaskForce as `taskforce:<uuid>` where a Commodore id is expected. */
internal const val TASKFORCE = "taskforce:"
