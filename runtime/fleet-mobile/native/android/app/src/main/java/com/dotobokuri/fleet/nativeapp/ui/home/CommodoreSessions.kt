package com.dotobokuri.fleet.nativeapp.ui.home

import android.content.Context
import com.dotobokuri.fleet.nativeapp.attention.AttentionCardEntry
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.rowId
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveLaunch
import com.dotobokuri.fleet.nativeapp.objectives.description
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup

/** How one commander session reads on the list. Order is the list order. */
internal enum class CommodoreSessionState { REVIEW, REPLY, RUNNING, IDLE, FRESH, DONE }

internal data class CommodoreSessionRow(
  val objectiveId: String,
  val title: String,
  val state: CommodoreSessionState,
  val progress: String?,
  val waiting: Boolean,
  val activityAt: Long,
  val fraction: Float?,
  val unread: Boolean,
  val modelLabel: String? = null,
  val executionMode: String? = null,
)

/** 6272638ac `isRunningObjective`: started, not finished, not waiting for the person's review or handoff. */
internal fun ObjectiveItem.isRunningSession(): Boolean =
  !isDone && commanderStarted && !awaitingReview && !awaitingHandoff

internal fun ObjectiveItem.sessionState(): CommodoreSessionState = when {
  isDone -> CommodoreSessionState.DONE
  awaitingReview -> CommodoreSessionState.REVIEW
  hasLivePersonHold -> CommodoreSessionState.REPLY
  isRunningSession() -> CommodoreSessionState.RUNNING
  !isStarted -> CommodoreSessionState.FRESH
  else -> CommodoreSessionState.IDLE
}

internal fun normalizeSessionModelLabel(
  objective: ObjectiveItem,
  launchRoster: List<ProfileModelGroup>,
  korean: Boolean,
): String? {
  val rawModel = objective.commanderModel?.trim()?.takeIf(String::isNotEmpty) ?: return null
  return ObjectiveLaunch(rawModel, objective.commanderEffort).description(korean, launchRoster)
}

/**
 * The console-wide attention rows that belong to one commodore. Approval rows carry no owner on their
 * destination, so they are matched through the pending request they were built from.
 */
internal fun commodoreAttentionRows(rows: List<AttentionRow>, panelEntries: List<AttentionCardEntry>, commodoreId: String): List<AttentionRow> {
  val approvals = panelEntries.map { it.selection.request }.filter { it.ownerId == commodoreId }.mapTo(HashSet()) { "approval:${it.id}" }
  return rows.filter { row ->
    when (val destination = row.destination) {
      is AttentionDestination.Commander -> destination.ownerId == commodoreId
      is AttentionDestination.Information -> destination.ownerId == commodoreId
      is AttentionDestination.Question -> destination.ownerId == commodoreId
      is AttentionDestination.Entry -> destination.ownerId == commodoreId
      AttentionDestination.Approvals -> if (row.browserHandoff) row.ownerId == commodoreId else row.id in approvals
    }
  }
}

/**
 * The sessions row value of 6272638ac `CommodoreMobileProfile`: needs-you count first, then running
 * sessions, then the number of live objectives. Done objectives are not live. Null shows only the chevron.
 */
internal fun commodoreSessionsValue(attention: Int, objectives: List<ObjectiveItem>, korean: Boolean): String? {
  val live = objectives.filter { !it.isDone }
  val running = live.count { it.isRunningSession() }
  return when {
    attention > 0 -> if (korean) "확인 필요 $attention" else "Needs you $attention"
    running > 0 -> if (korean) "진행 중 $running" else "In progress $running"
    live.isNotEmpty() -> if (korean) "${live.size}개" else "${live.size}"
    else -> null
  }
}

internal enum class SessionFilter { ALL, ACTIVE, WAITING }

internal data class SessionSections(
  val band: List<AttentionRow>,
  val active: List<CommodoreSessionRow>,
  val fresh: List<CommodoreSessionRow>,
  val done: List<CommodoreSessionRow>,
) {
  val empty get() = band.isEmpty() && active.isEmpty() && fresh.isEmpty() && done.isEmpty()
}

internal fun sessionSections(
  objectives: List<ObjectiveItem>,
  attention: List<AttentionRow>,
  requests: List<AttentionRequest>,
  query: String,
  filter: SessionFilter,
  unreadIds: Set<String> = emptySet(),
  roster: List<ProfileModelGroup> = emptyList(),
  korean: Boolean = true,
): SessionSections {
  val listed = objectives.mapTo(HashSet()) { it.id }
  val payloads = requests.associate { it.rowId to it.payload }
  val waiting = mutableSetOf<String>()
  val term = query.trim()
  // Resolve the request behind approval/question rows before filtering. A title search must
  // never promote a hidden objective's request into a second, independently matching row.
  val band = attention.filter { row ->
    val id = when (val destination = row.destination) {
      is AttentionDestination.Commander -> destination.objectiveId
      is AttentionDestination.Information -> destination.objectiveId
      else -> when (val payload = payloads[row.id]) {
        is AttentionRequest.Payload.Computer -> payload.objectiveId
        is AttentionRequest.Payload.Ask -> payload.objectiveId
        else -> null
      }
    }
    if (id != null && id in listed) {
      waiting.add(id)
      false
    } else filter != SessionFilter.ACTIVE && (row.title.contains(term, true) || row.detail.contains(term, true))
  }
  val active = mutableListOf<CommodoreSessionRow>()
  val fresh = mutableListOf<CommodoreSessionRow>()
  val done = mutableListOf<CommodoreSessionRow>()
  for (objective in objectives) {
    if (!objective.title.contains(term, ignoreCase = true)) continue
    val baseState = objective.sessionState()
    val needsPerson = baseState == CommodoreSessionState.REVIEW ||
      baseState == CommodoreSessionState.REPLY ||
      objective.id in waiting
    val state = when {
      baseState == CommodoreSessionState.DONE || baseState == CommodoreSessionState.REVIEW -> baseState
      needsPerson -> CommodoreSessionState.REPLY
      else -> baseState
    }
    val target = when {
      objective.isDone -> done
      baseState == CommodoreSessionState.FRESH && !needsPerson -> fresh
      else -> active
    }
    if (filter == SessionFilter.ACTIVE && target !== active) continue
    if (filter == SessionFilter.WAITING && !needsPerson) continue
    target += CommodoreSessionRow(
      objectiveId = objective.id,
      title = objective.title,
      state = state,
      progress = objective.progressLabel,
      waiting = needsPerson,
      activityAt = objective.doneAt?.takeIf { it > 0L } ?: objective.lastActivityAt,
      fraction = objective.progressFraction,
      unread = objective.id in unreadIds && !objective.isDone,
      modelLabel = normalizeSessionModelLabel(objective, roster, korean),
      executionMode = objective.executionMode,
    )
  }
  val recent = compareByDescending<CommodoreSessionRow> { it.activityAt }.thenBy { it.objectiveId }
  val priority = compareByDescending<CommodoreSessionRow> { it.waiting }.thenByDescending { it.fraction }.then(recent)
  return SessionSections(band, active.sortedWith(priority), fresh.sortedWith(priority), done.sortedWith(recent))
}

private val unreadActions = setOf(
  "criteria-approved", "criteria-rejected", "hand-off", "complete", "reopen", "followup-selected",
  "followup-discarded", "extend", "steer", "plan", "commence", "decision",
)

// Board activity only. The mobile profile has no transcriptClearedAt. Never use the phone clock.
internal fun ObjectiveItem.latestSessionActivity(): Long = maxOf(
  consultations.maxOfOrNull { maxOf(it.at, it.reply?.at ?: 0L) } ?: 0L,
  actions.maxOfOrNull { if (it.byCommodore && it.kind in unreadActions) it.at else 0L } ?: 0L,
)

/** Read through the console's preferences so two windows cannot roll back one another's cursor. */
internal class SessionReadStore(
  private val read: (String) -> Long?,
  private val persist: (Map<String, Long>) -> Unit,
) {
  fun unreadIds(objectives: List<ObjectiveItem>, viewingId: String?): Set<String> =
    unread(objectives.associate { it.id to it.latestSessionActivity() }, viewingId) -
      objectives.mapNotNullTo(HashSet()) { objective -> objective.id.takeIf { objective.isDone } }

  /** [latest] holds the console's own times. An id seen for the first time counts as read. */
  fun unread(latest: Map<String, Long>, viewingId: String?): Set<String> {
    val changes = mutableMapOf<String, Long>()
    val unread = mutableSetOf<String>()
    for ((id, at) in latest) {
      val old = read(id)
      when {
        old == null -> changes[id] = at
        at <= old -> continue
        id == viewingId -> changes[id] = at
        else -> unread.add(id)
      }
    }
    // A first visit seeds every listed id, including folded and filtered rows, in one write.
    if (changes.isNotEmpty()) persist(changes)
    return unread
  }

  companion object {
    fun forConsole(context: Context, consoleId: String): SessionReadStore = open(context, "commodore.sessions.read.v1.$consoleId")

    fun forConversations(context: Context, consoleId: String): SessionReadStore = open(context, "commodore.conversations.read.v1.$consoleId")

    private fun open(context: Context, name: String): SessionReadStore {
      val prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE)
      return SessionReadStore(
        read = { id -> prefs.getLong(id, -1L).takeIf { it >= 0 } },
        persist = { changes ->
          val edit = prefs.edit()
          changes.forEach { (id, at) -> edit.putLong(id, at) }
          edit.apply()
        },
      )
    }
  }
}
