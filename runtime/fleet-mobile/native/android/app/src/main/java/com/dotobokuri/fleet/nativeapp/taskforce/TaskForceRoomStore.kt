package com.dotobokuri.fleet.nativeapp.taskforce

import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteCodec
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceDocument
import kotlinx.coroutines.CoroutineScope
import java.util.TreeMap
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal data class TaskForceMemberInfo(
  val id: String,
  val name: String,
  val runPhase: String? = null,
  val runStep: String? = null,
)

internal enum class TaskForceSheetTab { OVERVIEW, MEMBERS }

internal sealed interface TaskForceSendStatus {
  data object Idle : TaskForceSendStatus
  data class Sending(val clientSendId: UUID) : TaskForceSendStatus
  data class Failed(val reason: TaskForceFailure) : TaskForceSendStatus
  data class Uncertain(val clientSendId: UUID) : TaskForceSendStatus
}

internal data class TaskForceRoomUiState(
  val roomId: String,
  val room: TaskForceSummary?,
  val entries: List<TaskForceEntry>,
  val judging: List<String>,
  val hasMore: Boolean,
  val loaded: Boolean,
  val isLoadingInitial: Boolean,
  val isLoadingEarlier: Boolean,
  val loadError: TaskForceFailure?,
  val hidden: Boolean,
  val unavailable: Boolean,
  val document: ReferenceDocument,
  val supersedesSeq: Long?,
  val draftRevision: Long,
  val cursor: TaskforceReadCursor?,
  val quotes: List<ConversationQuote> = emptyList(),
  val draftImages: List<TaskForcePostImage> = emptyList(),
  val sendStatus: TaskForceSendStatus,
  val activeSheetTab: TaskForceSheetTab?,
) {
  val draftText get() = document.value.text
  val selectedRecipientIds get() = document.ids
  val staleRecipientIds get() = computeStaleRecipients(selectedRecipientIds, members)
  val unread get() = room?.let { computeTaskforceUnreadCount(it, cursor) } ?: 0L
  val members: List<String> get() = room?.members.orEmpty()
  val isSending: Boolean get() = sendStatus is TaskForceSendStatus.Sending
  val isBlockedByStaleRecipients: Boolean get() = staleRecipientIds.isNotEmpty()
  val canSend: Boolean
    get() = !hidden && !unavailable && loaded && room != null && !isSending &&
      staleRecipientIds.isEmpty() && (draftText.isNotBlank() || quotes.isNotEmpty())
}

// One instance per (loginGeneration, roomId) visit; never reuse across rooms.
internal class TaskForceRoomStore(
  val roomId: String,
  private val api: TaskForceAPI,
  private val isCurrent: () -> Boolean,
  initialSummary: TaskForceSummary? = null,
  private val draft: TaskForceDraft = TaskForceDraft(),
  private val cursors: TaskForceCursors = TaskForceCursors(),
  private val onRead: () -> Unit = {},
  private val onPage: (TaskForceSummary) -> Unit = {},
  private val idGenerator: () -> UUID = { UUID.randomUUID() },
) {
  private val entriesBySeq = TreeMap<Long, TaskForceEntry>()
  private var status = initialSummary?.status ?: TaskForceJudging(emptyList())
  private var readVersion: Long = 0L
  private var stateEventVersion: Long = 0L
  private var earliestLoadedSeq: Long? = null
  private var inFlightSendId: UUID? = null

  private val _state = MutableStateFlow(
    initialState(roomId, initialSummary?.takeIf { it.id == roomId }, isCurrent()),
  )
  val state: StateFlow<TaskForceRoomUiState> = _state.asStateFlow()

  init {
    if (isCurrent()) {
      val state = _state.value
      _state.value = state.copy(
        document = draft.document, quotes = draft.quotes, supersedesSeq = draft.supersedes, draftImages = draft.images,
        draftRevision = draft.revision, sendStatus = draft.notice, cursor = state.room?.let(cursors::seedReadCursorIfAbsent),
      )
    } else hideAsNonCurrent()
  }

  fun attachments(scope: CoroutineScope, strings: AttachmentStrings) = draft.attachments(scope, strings)

  fun markVisible(seq: Long) {
    if (!enforceCurrent()) return
    val state = _state.value
    val room = state.room ?: return
    if (!state.loaded || seq <= (state.cursor?.seq ?: 0L) || entriesBySeq[seq]?.let(::isCountableTaskforceReply) != true) return
    val count = computeReadCommodoreCountAtSeq(state.entries, room.counts.commodore, seq)
    _state.value = state.copy(cursor = cursors.markTaskforceRead(roomId, seq, count))
    onRead()
  }

  // A busy room may have more unread replies than fit on the latest page.
  suspend fun loadFirstUnread(): Long? {
    while (enforceCurrent()) {
      val state = _state.value
      val cursor = state.cursor ?: return null
      val replies = state.entries.filter { it.seq > cursor.seq && isCountableTaskforceReply(it) }
      val first = entriesBySeq.firstKeyOrNull() ?: return null
      if (!state.hasMore || state.isLoadingEarlier || first <= cursor.seq + 1 || replies.size >= state.unread) {
        return replies.firstOrNull()?.seq
      }
      loadEarlier()
      if (_state.value.loadError != null || entriesBySeq.firstKeyOrNull() == first) return null
    }
    return null
  }

  suspend fun loadThrough(seq: Long): Boolean {
    while (enforceCurrent() && !entriesBySeq.containsKey(seq)) {
      val first = entriesBySeq.firstKeyOrNull() ?: return false
      if (seq >= first || !_state.value.hasMore || _state.value.isLoadingEarlier) return false
      loadEarlier()
      if (_state.value.loadError != null || entriesBySeq.firstKeyOrNull() == first) return false
    }
    return entriesBySeq.containsKey(seq)
  }

  fun enforceCurrent(): Boolean {
    if (!isCurrent()) {
      hideAsNonCurrent()
      return false
    }
    return !_state.value.unavailable && !_state.value.hidden
  }

  suspend fun loadInitial() = loadLatest(isReconnect = false)
  suspend fun reconnectRefresh() = loadLatest(isReconnect = true)

  private suspend fun loadLatest(isReconnect: Boolean) {
    if (!enforceCurrent()) return
    val current = _state.value
    val version = ++readVersion
    val stateVerAtStart = stateEventVersion
    _state.value = if (!isReconnect && !current.loaded) {
      current.copy(isLoadingInitial = true, loadError = null)
    } else {
      current.copy(loadError = null)
    }

    val page = try {
      api.read(roomId, null)
    } catch (e: CancellationException) {
      if (version == readVersion) {
        _state.value = _state.value.copy(isLoadingInitial = false)
      }
      throw e
    } catch (e: TaskForceException) {
      handleLoadFailure(e.reason, isEarlier = false, version = version)
      return
    } catch (_: Throwable) {
      handleLoadFailure(TaskForceFailure.FAILED, isEarlier = false, version = version)
      return
    }

    if (!enforceCurrent()) return
    if (page.room.id != roomId) {
      if (version == readVersion) {
        _state.value = _state.value.copy(isLoadingInitial = false, loadError = TaskForceFailure.INVALID)
      }
      return
    }
    applyPage(page, isEarlierPage = false, isLatestVersion = (version == readVersion), stateVerAtStart = stateVerAtStart)
  }

  suspend fun loadEarlier() {
    if (!enforceCurrent()) return
    val current = _state.value
    if (current.isLoadingEarlier || !current.hasMore) return
    val minSeq = entriesBySeq.firstKeyOrNull() ?: return
    val stateVerAtStart = stateEventVersion
    _state.value = current.copy(isLoadingEarlier = true, loadError = null)

    val page = try {
      api.read(roomId, minSeq)
    } catch (e: CancellationException) {
      _state.value = _state.value.copy(isLoadingEarlier = false)
      throw e
    } catch (e: TaskForceException) {
      handleLoadFailure(e.reason, isEarlier = true, version = readVersion)
      return
    } catch (_: Throwable) {
      handleLoadFailure(TaskForceFailure.FAILED, isEarlier = true, version = readVersion)
      return
    }

    if (!enforceCurrent()) return
    if (page.room.id != roomId) {
      _state.value = _state.value.copy(isLoadingEarlier = false, loadError = TaskForceFailure.INVALID)
      return
    }
    applyPage(page, isEarlierPage = true, isLatestVersion = true, stateVerAtStart = stateVerAtStart)
  }

  private fun handleLoadFailure(reason: TaskForceFailure, isEarlier: Boolean, version: Long) {
    if (!isCurrent()) return hideAsNonCurrent()
    if (!isEarlier && version != readVersion) return
    if (reason == TaskForceFailure.UNAVAILABLE) return markUnavailable()
    _state.value = _state.value.copy(
      isLoadingInitial = if (isEarlier) _state.value.isLoadingInitial else false,
      isLoadingEarlier = if (isEarlier) false else _state.value.isLoadingEarlier,
      loadError = reason,
    )
  }

  fun receive(event: TaskForceEvent) {
    if (!enforceCurrent()) return
    val current = _state.value
    when (event) {
      is TaskForceEvent.Removed -> if (event.id == roomId) {
        draft.clear()
        cursors.remove(roomId)
        markUnavailable()
      }
      is TaskForceEvent.State -> {
        if (event.room.id != roomId) return
        stateEventVersion += 1
        val mergedRoom = mergeRoomSummary(current.room, event.room, preserveExistingMembers = false)
        if (mergedRoom.status.at > status.at) status = mergedRoom.status
        _state.value = current.copy(
          room = mergedRoom.copy(judging = status.judging, status = status),
          judging = status.judging,
          cursor = current.cursor ?: cursors.seedReadCursorIfAbsent(mergedRoom),
        )
      }
      is TaskForceEvent.Judging -> {
        if (event.id != roomId || event.at < status.at) return
        status = event.status
        _state.value = current.copy(
          room = current.room?.copy(judging = event.members, status = status),
          judging = event.members,
        )
      }
      is TaskForceEvent.Ledger -> {
        if (event.id != roomId) return
        entriesBySeq[event.entry.seq] = event.entry
        earliestLoadedSeq = entriesBySeq.firstKeyOrNull()
        var next = current.copy(room = current.room?.withEntry(event.entry), entries = entriesBySeq.values.toList())
        if (event.clientSendId != null && event.entry.kind == "person") {
          next = applySendConfirmed(next, event.clientSendId)
        }
        _state.value = next
      }
    }
  }

  private fun saveDraft(next: TaskForceRoomUiState): TaskForceRoomUiState {
    if (draft.document.value.text != next.draftText || draft.document.chips != next.document.chips ||
      draft.supersedes != next.supersedesSeq || draft.quotes != next.quotes || draft.images != next.draftImages) draft.revision++
    // A new editor owns its own IME composition. Preserve selection and identities across visits.
    draft.document = next.document.copy(value = next.document.value.copy(composition = null))
    draft.supersedes = next.supersedesSeq
    draft.quotes = next.quotes
    draft.images = next.draftImages
    return next.copy(draftRevision = draft.revision)
  }

  fun updateDraft(text: String) = edit(ReferenceDocument(TextFieldValue(text, TextRange(text.length))))

  fun edit(document: ReferenceDocument) {
    if (!enforceCurrent()) return
    _state.value = saveDraft(_state.value.copy(document = document))
  }

  fun addQuote(quote: ConversationQuote) = setQuotes(ConversationQuoteCodec.add(_state.value.quotes, quote))

  fun setQuotes(quotes: List<ConversationQuote>) {
    if (!enforceCurrent()) return
    _state.value = saveDraft(_state.value.copy(quotes = quotes))
  }

  fun toggleSupersedes() {
    if (!enforceCurrent()) return
    val current = _state.value
    val target = if (current.supersedesSeq != null) null else current.entries.lastOrNull { it.kind == "person" }?.seq
    _state.value = saveDraft(current.copy(supersedesSeq = target))
  }

  fun dismissSendNotice() {
    val s = _state.value.sendStatus
    if (s is TaskForceSendStatus.Failed || s is TaskForceSendStatus.Uncertain) {
      draft.dismiss()
      _state.value = _state.value.copy(sendStatus = TaskForceSendStatus.Idle)
    }
  }

  fun openSheet(tab: TaskForceSheetTab) {
    if (!enforceCurrent()) return
    _state.value = _state.value.copy(activeSheetTab = tab)
  }

  fun closeSheet() {
    if (_state.value.activeSheetTab != null) _state.value = _state.value.copy(activeSheetTab = null)
  }

  fun handleBack(): Boolean {
    if (_state.value.activeSheetTab != null) {
      closeSheet()
      return true
    }
    return false
  }

  fun setDraftImages(images: List<TaskForcePostImage>) {
    if (!enforceCurrent()) return
    val current = _state.value
    if (current.draftImages == images) return
    _state.value = saveDraft(current.copy(draftImages = images))
  }

  suspend fun send(memberNames: Map<String, String> = emptyMap()) {
    if (!enforceCurrent() || inFlightSendId != null) return
    val current = _state.value
    if (!current.loaded || !draft.imagesReady()) return
    if (current.room == null) return
    val body = current.document.serialize { memberNames[it.id] ?: it.name }
    val trimmed = ConversationQuoteCodec.compose(body, current.quotes)
    val imagesToSend = current.draftImages.toList()
    if (trimmed.isEmpty()) return

    if (current.isBlockedByStaleRecipients) return

    val mentionsToSend = current.selectedRecipientIds.toList()
    val clientSendId = idGenerator()
    val stateVerAtStart = stateEventVersion
    inFlightSendId = clientSendId
    draft.beginSend(clientSendId)
    _state.value = current.copy(sendStatus = TaskForceSendStatus.Sending(clientSendId))

    val receipt = try {
      api.post(roomId, trimmed, mentionsToSend, clientSendId, imagesToSend, current.supersedesSeq)
    } catch (e: CancellationException) {
      if (inFlightSendId == clientSendId) {
        inFlightSendId = null
        _state.value = _state.value.copy(sendStatus = TaskForceSendStatus.Idle)
      }
      throw e
    } catch (e: TaskForceException) {
      handlePostFailure(clientSendId, e.reason)
      return
    } catch (_: Throwable) {
      handlePostFailure(clientSendId, TaskForceFailure.FAILED)
      return
    }

    if (!enforceCurrent()) return
    if (receipt.room.id != roomId || receipt.entry.seq <= 0L) {
      handlePostFailure(clientSendId, TaskForceFailure.INVALID)
      return
    }

    entriesBySeq[receipt.entry.seq] = receipt.entry
    earliestLoadedSeq = entriesBySeq.firstKeyOrNull()
    val latest = _state.value
    val preserveMembers = stateEventVersion != stateVerAtStart &&
      latest.room != null && receipt.room.lastSeq <= latest.room.lastSeq
    val mergedRoom = mergeRoomSummary(latest.room, receipt.room, preserveExistingMembers = preserveMembers)
    if (mergedRoom.status.at > status.at) status = mergedRoom.status
    var next = latest.copy(
      room = mergedRoom.copy(judging = status.judging, status = status), judging = status.judging,
      entries = entriesBySeq.values.toList(),
    )
    next = applySendConfirmed(next, clientSendId)
    _state.value = next
    next.room?.let(onPage)
  }

  private fun handlePostFailure(clientSendId: UUID, reason: TaskForceFailure) {
    if (!isCurrent()) return hideAsNonCurrent()
    // A matching echo may already have confirmed this request, or the user started another one.
    if (inFlightSendId != clientSendId) return
    inFlightSendId = null
    if (reason == TaskForceFailure.UNAVAILABLE) return markUnavailable()
    if (reason == TaskForceFailure.INVALID) draft.dismiss(reason)
    _state.value = _state.value.copy(sendStatus = draft.notice)
  }

  private fun applySendConfirmed(current: TaskForceRoomUiState, id: UUID): TaskForceRoomUiState {
    if (!draft.confirm(id)) return current
    inFlightSendId = null
    return current.copy(
      // Keep the active composition if the user continued writing after submission.
      document = if (draft.document.value.text == current.draftText) current.document else draft.document,
      quotes = draft.quotes, supersedesSeq = draft.supersedes, draftImages = draft.images, draftRevision = draft.revision,
      sendStatus = TaskForceSendStatus.Idle,
    )
  }

  private fun applyPage(
    page: TaskForcePage,
    isEarlierPage: Boolean,
    isLatestVersion: Boolean,
    stateVerAtStart: Long,
  ) {
    val previousEarliest = earliestLoadedSeq
    for (entry in page.entries) entriesBySeq[entry.seq] = entry
    earliestLoadedSeq = entriesBySeq.firstKeyOrNull()

    val current = _state.value
    val preserveMembers = stateEventVersion != stateVerAtStart &&
      current.room != null && page.room.lastSeq <= current.room.lastSeq
    val mergedRoom = mergeRoomSummary(current.room, page.room, preserveExistingMembers = preserveMembers)
    if (page.judgingAt >= status.at) status = page.room.status.copy(at = page.judgingAt)
    val pageMinSeq = page.entries.minOfOrNull { it.seq }
    val nextHasMore = when {
      isEarlierPage -> page.hasMore
      previousEarliest != null && pageMinSeq != null && previousEarliest < pageMinSeq -> current.hasMore
      isLatestVersion -> page.hasMore
      else -> current.hasMore
    }

    _state.value = current.copy(
      room = mergedRoom.copy(judging = status.judging, status = status),
      entries = entriesBySeq.values.toList(),
      judging = status.judging,
      hasMore = nextHasMore,
      loaded = true,
      isLoadingInitial = false,
      isLoadingEarlier = if (isEarlierPage) false else current.isLoadingEarlier,
      loadError = null,
      cursor = current.cursor ?: cursors.seedReadCursorIfAbsent(mergedRoom),
    )
    _state.value.room?.let(onPage)
  }

  private fun mergeRoomSummary(
    existing: TaskForceSummary?,
    incoming: TaskForceSummary,
    preserveExistingMembers: Boolean,
  ): TaskForceSummary {
    if (existing != null && (preserveExistingMembers || incoming.lastSeq < existing.lastSeq)) return existing
    return incoming.copy(preview = incoming.preview ?: existing?.preview)
  }

  private fun hideAsNonCurrent() = clearRoom(unavailable = false)

  private fun markUnavailable() = clearRoom(unavailable = true)

  private fun clearRoom(unavailable: Boolean) {
    inFlightSendId = null
    entriesBySeq.clear()
    earliestLoadedSeq = null
    _state.value = initialState(roomId, null, currentlyValid = false).copy(
      unavailable = unavailable,
      loadError = if (unavailable) TaskForceFailure.UNAVAILABLE else null,
    )
  }

  private fun TreeMap<Long, TaskForceEntry>.firstKeyOrNull(): Long? = if (isEmpty()) null else firstKey()

  companion object {
    private fun initialState(
      roomId: String,
      initialSummary: TaskForceSummary?,
      currentlyValid: Boolean,
    ) = TaskForceRoomUiState(
      roomId = roomId,
      room = if (currentlyValid) initialSummary else null,
      entries = emptyList(),
      judging = if (currentlyValid) initialSummary?.judging.orEmpty() else emptyList(),
      hasMore = false, loaded = false, isLoadingInitial = false, isLoadingEarlier = false,
      loadError = null, hidden = !currentlyValid, unavailable = false,
      document = ReferenceDocument(), supersedesSeq = null, draftRevision = 0, cursor = null,
      sendStatus = TaskForceSendStatus.Idle, activeSheetTab = null,
    )
  }
}

internal fun computeStaleRecipients(selected: List<String>, members: List<String>): Set<String> {
  if (selected.isEmpty()) return emptySet()
  val memberSet = members.toSet()
  return selected.filterNot { it in memberSet }.toSet()
}

internal fun shouldShowCommodoreRecipients(
  speakerId: String,
  mentions: List<String>,
  members: List<String>,
): Boolean {
  if (mentions.isEmpty()) return false
  if (members.isEmpty()) return true
  val others = members.filterNot { it == speakerId }.toSet()
  if (others.isEmpty()) return true
  return mentions.toSet() != others
}

internal fun taskForceRowTimestamp(summary: TaskForceSummary): Long =
  summary.preview?.at ?: summary.createdAt

internal fun taskForceRowPreview(summary: TaskForceSummary, emptyLabel: String): String {
  val (body, quotes) = ConversationQuoteCodec.split(summary.preview?.text.orEmpty())
  val plain = stripPreviewMarkdown(body.ifBlank { quotes.firstOrNull()?.excerpt.orEmpty() })
  if (plain.isNotEmpty()) return plain
  return summary.topic.trim().ifEmpty { emptyLabel }
}

internal fun stripPreviewMarkdown(raw: String): String {
  if (raw.isBlank()) return ""
  return raw
    .replace(Regex("```[\\s\\S]*?```"), " ")
    .replace(Regex("`([^`]*)`"), "$1")
    .replace(Regex("!\\[[^\\]]*\\]\\([^)]*\\)"), "")
    .replace(Regex("\\[([^\\]]+)\\]\\([^)]*\\)"), "$1")
    .replace(Regex("[*_~#>]+"), "")
    .replace(Regex("\\s+"), " ")
    .trim()
}

internal fun taskForceComposerPlaceholder(
  members: List<String>,
  memberName: (String) -> String,
): String = members.joinToString(" · ") { memberName(it) }

internal fun disambiguateMemberLabels(
  memberIds: List<String>,
  rawName: (String) -> String,
): Map<String, String> {
  val names = memberIds.distinct().associateWith { rawName(it) }
  val counts = names.values.groupingBy { it }.eachCount()
  return names.mapValues { (id, name) -> if ((counts[name] ?: 0) > 1) "$name (${id.take(6)})" else name }
}

private val UUID_PATTERN = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

internal fun formatSystemEntryText(
  entry: TaskForceEntry,
  memberName: (String) -> String,
  strings: TaskForceStrings,
): String {
  val subject = if (entry.text.isNotBlank()) {
    UUID_PATTERN.replace(entry.text.trim()) { memberName(it.value) }
  } else {
    entry.mentions.joinToString(", ") { memberName(it) }
  }
  return strings.systemMessage(entry.code, subject)
}

internal sealed interface TaskForceHomeMixedItem<out C> {
  val rosterId: String
  val activityAt: Long

  data class Commodore<C>(
    override val rosterId: String,
    override val activityAt: Long,
    val value: C,
  ) : TaskForceHomeMixedItem<C>

  data class TaskForce(val summary: TaskForceSummary) : TaskForceHomeMixedItem<Nothing> {
    override val rosterId: String get() = summary.id
    override val activityAt: Long get() = taskForceRowTimestamp(summary)
  }
}

internal fun <C> sortMixedByRosterOrder(
  items: List<TaskForceHomeMixedItem<C>>,
  rosterOrder: List<String>,
): List<TaskForceHomeMixedItem<C>> {
  val rank = rosterOrder.withIndex().associate { (i, id) -> id to i }
  return items.sortedBy { rank[it.rosterId] ?: rosterOrder.size }
}

internal fun <C> selectRecentMixedActivity(
  items: List<TaskForceHomeMixedItem<C>>,
  limit: Int = 8,
): List<TaskForceHomeMixedItem<C>> =
  items.filter { it.activityAt > 0L }.sortedByDescending { it.activityAt }.take(limit)
