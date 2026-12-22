package com.dotobokuri.fleet.nativeapp.attention

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay

/** A visit follows the order the person saw. Start a new snapshot once the original requests are gone. */
internal class AttentionQueue private constructor(
  val keys: List<String>,
  val index: Int,
  val row: AttentionRow,
) {
  fun resume(rows: List<AttentionRow>, submitting: Boolean, boardReady: Boolean = true): AttentionQueue? {
    // Loading or a partial fetch cannot confirm that a board-backed decision disappeared.
    val boardBacked = row.isReview || row.destination is AttentionDestination.Commander
    if (submitting || (boardBacked && !boardReady)) return this
    val live = rows.associateBy { it.id }
    for (offset in keys.indices) {
      val next = (index + offset) % keys.size
      val current = live[keys[next]] ?: continue
      return if (next == index && row == current) this else AttentionQueue(keys, next, current)
    }
    return if (rows.isEmpty()) null else AttentionQueue(rows.map { it.id }, 0, rows.first())
  }

  companion object {
    fun start(rows: List<AttentionRow>, selected: AttentionRow): AttentionQueue? {
      val index = rows.indexOf(selected)
      if (index < 0) return null
      return AttentionQueue(rows.map { it.id }, index, selected)
    }
  }
}

internal fun isTerminalAttentionConflict(
  kind: AttentionRequest.Kind,
  statusCode: Int,
  reason: AttentionTerminalReason?,
): Boolean = statusCode == 404 || kind == AttentionRequest.Kind.ASK || reason != null

internal val AttentionRequest.rowId: String get() = when (kind) {
  AttentionRequest.Kind.ASK -> "plugin:commodore:$ownerId:$id"
  else -> "approval:$id"
}

/** Window-local, never saved. A reconciliation can change revision without changing the questions. */
internal class AttentionResponses {
  private val drafts = mutableMapOf<AttentionRequest, QuestionDraft>()
  private val sending = mutableStateMapOf<String, AttentionCardEntry>()
  private val failed = mutableStateMapOf<String, AttentionRequest>()

  fun draftFor(request: AttentionRequest) = drafts.getOrPut(request) { QuestionDraft() }
  fun pending(key: String) = sending[key]

  fun begin(card: AttentionCardEntry): Boolean {
    val key = card.selection.request.rowId
    if (key in sending || card.status != AttentionCardStatus.IDLE) return false
    failed.remove(key)
    sending[key] = card.copy(status = AttentionCardStatus.SUBMITTING, errorMessage = null)
    return true
  }

  fun endSubmission(selection: AttentionSelection) {
    val key = selection.request.rowId
    if (sending[key]?.selection == selection) sending.remove(key)
  }

  fun finish(selection: AttentionSelection, outcome: AttentionSubmitOutcome) {
    val request = selection.request
    val key = request.rowId
    if (sending[key]?.selection != selection) return
    endSubmission(selection)
    when {
      outcome is AttentionSubmitOutcome.Resolved ||
        (outcome is AttentionSubmitOutcome.Reconciling &&
          isTerminalAttentionConflict(request.kind, outcome.statusCode, outcome.reason)) ->
        drafts.remove(request)
      outcome is AttentionSubmitOutcome.Uncertain || outcome is AttentionSubmitOutcome.Reconciling ->
        failed[key] = request
    }
  }

  fun display(card: AttentionCardEntry, error: String): AttentionCardEntry {
    val request = card.selection.request
    return sending[request.rowId] ?: if (failed[request.rowId] == request) card.copy(errorMessage = error) else card
  }

  fun retain(requests: List<AttentionRequest>) {
    val live = requests.toSet()
    drafts.keys.removeAll { it !in live && it.rowId !in sending }
    failed.keys.toList().filter { failed[it] !in live }.forEach { failed.remove(it) }
  }
}

internal class AttentionTransitionGuard(private val shownAt: Long) {
  fun remainingMillis(now: Long) = (500L - (now - shownAt)).coerceAtLeast(0L)
}

/** Start locked on the first frame. A replacement selection cancels the old unlock job. */
@Composable
internal fun rememberTransitionGuard(identity: Any): Boolean {
  var locked by remember(identity) { mutableStateOf(true) }
  LaunchedEffect(identity) {
    fun nowMillis() = System.nanoTime() / 1_000_000L
    val guard = AttentionTransitionGuard(nowMillis())
    do {
      delay(guard.remainingMillis(nowMillis()))
    } while (guard.remainingMillis(nowMillis()) > 0)
    locked = false
  }
  return locked
}
