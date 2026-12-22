package com.dotobokuri.fleet.nativeapp.taskforce

import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import android.content.Context
import android.content.SharedPreferences
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import java.util.UUID
import kotlinx.coroutines.CoroutineScope

// One per login. Only the two numeric read positions survive a console switch.
internal class TaskForceMemory(
  val cursors: TaskForceCursors = TaskForceCursors(),
  private val scope: CoroutineScope? = null,
) {
  private val drafts = mutableMapOf<String, TaskForceDraft>()

  fun draft(id: String) = drafts.getOrPut(id) { TaskForceDraft(scope) }

  fun confirmAway(event: TaskForceEvent.Ledger) {
    val id = event.clientSendId ?: return
    if (event.entry.kind == "person") drafts[event.id]?.confirm(id)
  }

  fun remove(id: String) {
    drafts.remove(id)?.clear()
    cursors.remove(id)
  }

  fun reconcile(ids: Set<String>) {
    (drafts.keys + cursors.ids).filterNot { it in ids }.forEach(::remove)
  }

  fun clearDrafts() {
    drafts.values.forEach { it.clear() }
    drafts.clear()
  }
}

internal class TaskForceDraft(private val scope: CoroutineScope? = null) {
  var quotes = emptyList<ConversationQuote>()
  var document = ReferenceDocument()
  var images = emptyList<TaskForcePostImage>()
  var supersedes: Long? = null
  var revision = 0L
  var notice: TaskForceSendStatus = TaskForceSendStatus.Idle
    private set
  private var submittedRevision = -1L
  private var submittedQuotes = emptySet<ConversationQuote>()
  private var submittedImages = emptyList<String>()
  private var composer: AttachmentComposerState? = null

  fun attachments(fallback: CoroutineScope, strings: AttachmentStrings) =
    composer ?: AttachmentComposerState(scope = scope ?: fallback, strings = strings).also { composer = it }

  // The UI encodes inline bytes after the composer emits a new list. Never send the previous
  // version (which could still contain an unmasked image) during that handoff.
  fun imagesReady(): Boolean {
    val live = composer?.items?.value ?: return true
    return live.map { it.id } == images.map { it.localId }
  }

  // A visit can end before the server confirms. A later visit must not assume delivery failed.
  fun beginSend(id: UUID) {
    notice = TaskForceSendStatus.Uncertain(id)
    submittedRevision = revision
    submittedQuotes = quotes.toSet()
    submittedImages = images.mapNotNull { it.localId.takeIf(String::isNotEmpty) }
  }

  fun dismiss(failure: TaskForceFailure? = null) {
    notice = if (failure == null) TaskForceSendStatus.Idle else TaskForceSendStatus.Failed(failure)
    submittedQuotes = emptySet()
    submittedImages = emptyList()
  }

  fun confirm(id: UUID): Boolean {
    if ((notice as? TaskForceSendStatus.Uncertain)?.clientSendId != id) return false
    composer?.clearSentLocalItems(submittedImages)
    if (revision == submittedRevision) {
      quotes = emptyList()
      document = ReferenceDocument()
      supersedes = null
      images = emptyList()
    } else {
      quotes = quotes - submittedQuotes
      images = images.filterNot { it.localId in submittedImages }
    }
    dismiss()
    revision++
    return true
  }

  fun clear() {
    dismiss()
    composer?.discardAll()
    quotes = emptyList()
    document = ReferenceDocument()
    images = emptyList()
    supersedes = null
    revision++
  }
}

internal class TaskForceCursors(private val preferences: SharedPreferences? = null) {
  private val positions = mutableMapOf<String, TaskforceReadCursor>()
  val ids get() = positions.keys

  init {
    preferences?.all?.forEach { (id, value) ->
      val pair = (value as? String)?.split(',') ?: return@forEach
      val seq = pair.getOrNull(0)?.toLongOrNull() ?: return@forEach
      val count = pair.getOrNull(1)?.toLongOrNull() ?: return@forEach
      if (seq >= 0 && count >= 0) positions[id] = TaskforceReadCursor(seq, count)
    }
  }

  fun seedReadCursorIfAbsent(room: TaskForceSummary) =
    positions[room.id] ?: markTaskforceRead(room.id, room.lastSeq, room.counts.commodore)

  fun markTaskforceRead(id: String, seq: Long, count: Long): TaskforceReadCursor {
    val old = positions[id]
    if (old != null && (seq < old.seq || (seq == old.seq && count <= old.readCommodoreCount))) return old
    val cursor = TaskforceReadCursor(seq.coerceAtLeast(0), maxOf(old?.readCommodoreCount ?: 0L, count))
    positions[id] = cursor
    preferences?.edit()?.putString(id, "${cursor.seq},${cursor.readCommodoreCount}")?.apply()
    return cursor
  }

  fun remove(id: String) {
    positions.remove(id)
    preferences?.edit()?.remove(id)?.apply()
  }

  companion object {
    fun preferences(context: Context, consoleId: String): SharedPreferences =
      context.getSharedPreferences("taskforce-read-$consoleId", Context.MODE_PRIVATE)
  }
}
