package com.dotobokuri.fleet.nativeapp.taskforce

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
  val draftText: String,
  val draftImages: List<TaskForcePostImage> = emptyList(),
  val selectedRecipientIds: List<String>,
  val staleRecipientIds: Set<String>,
  val sendStatus: TaskForceSendStatus,
  val activeSheetTab: TaskForceSheetTab?,
  val confirmedSendNonce: Long = 0L,
  val confirmedSentImageIds: List<String> = emptyList(),
) {
  val members: List<String> get() = room?.members.orEmpty()
  val isSending: Boolean get() = sendStatus is TaskForceSendStatus.Sending
  val isBlockedByStaleRecipients: Boolean get() = staleRecipientIds.isNotEmpty()
  val canSend: Boolean
    get() = !hidden && !unavailable && loaded && room != null && !isSending &&
      staleRecipientIds.isEmpty() && draftText.trim().isNotEmpty()
}

// One instance per (loginGeneration, roomId) visit; never reuse across rooms.
internal class TaskForceRoomStore(
  val roomId: String,
  private val api: TaskForceAPI,
  private val isCurrent: () -> Boolean,
  initialSummary: TaskForceSummary? = null,
  private val idGenerator: () -> UUID = { UUID.randomUUID() },
) {
  private val entriesBySeq = TreeMap<Long, TaskForceEntry>()
  private var lastJudgingAt: Long = 0L
  private var readVersion: Long = 0L
  private var stateEventVersion: Long = 0L
  private var earliestLoadedSeq: Long? = null
  private var inFlightSendId: UUID? = null
  private var inFlightImageLocalIds: List<String> = emptyList()
  private var uncertainSendId: UUID? = null
  private var draftEditedSinceSubmit: Boolean = false
  private val confirmedSendSeqs = LinkedHashMap<UUID, Long>()

  private val _state = MutableStateFlow(
    initialState(roomId, initialSummary?.takeIf { it.id == roomId }, isCurrent()),
  )
  val state: StateFlow<TaskForceRoomUiState> = _state.asStateFlow()

  init {
    if (!isCurrent()) hideAsNonCurrent()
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
      is TaskForceEvent.Removed -> if (event.id == roomId) markUnavailable()
      is TaskForceEvent.State -> {
        if (event.room.id != roomId) return
        stateEventVersion += 1
        val mergedRoom = mergeRoomSummary(current.room, event.room, preserveExistingMembers = false)
        val judging = if (lastJudgingAt == 0L) mergedRoom.judging else current.judging
        _state.value = current.copy(
          room = mergedRoom,
          judging = judging,
          staleRecipientIds = computeStaleRecipients(current.selectedRecipientIds, mergedRoom.members),
        )
      }
      is TaskForceEvent.Judging -> {
        if (event.id != roomId || event.at < lastJudgingAt) return
        lastJudgingAt = event.at
        _state.value = current.copy(
          room = current.room?.copy(judging = event.members),
          judging = event.members,
        )
      }
      is TaskForceEvent.Ledger -> {
        if (event.id != roomId) return
        entriesBySeq[event.entry.seq] = event.entry
        earliestLoadedSeq = entriesBySeq.firstKeyOrNull()
        val updatedRoom = current.room?.let { room ->
          val nextPreview = if (event.entry.kind != "system" && event.entry.seq >= room.lastSeq) {
            TaskForcePreview(event.entry.at, event.entry.text)
          } else {
            room.preview
          }
          room.copy(lastSeq = maxOf(room.lastSeq, event.entry.seq), preview = nextPreview)
        }
        var next = current.copy(room = updatedRoom, entries = entriesBySeq.values.toList())
        val echoId = event.clientSendId
        if (echoId != null && event.entry.kind == "person") {
          recordConfirmedSend(echoId, event.entry.seq)
          if (inFlightSendId == echoId || uncertainSendId == echoId) {
            inFlightSendId = null
            uncertainSendId = null
            next = applySendConfirmed(next)
          }
        }
        _state.value = next
      }
    }
  }

  fun updateDraft(text: String) {
    if (!enforceCurrent()) return
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = _state.value.copy(draftText = text)
  }

  fun toggleRecipient(commodoreId: String) {
    if (!enforceCurrent()) return
    val current = _state.value
    val next = if (commodoreId in current.selectedRecipientIds) {
      current.selectedRecipientIds.filterNot { it == commodoreId }
    } else {
      if (commodoreId !in current.members) return
      current.selectedRecipientIds + commodoreId
    }
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = current.copy(
      selectedRecipientIds = next,
      staleRecipientIds = computeStaleRecipients(next, current.members),
    )
  }

  fun removeRecipient(commodoreId: String) {
    if (!enforceCurrent()) return
    val current = _state.value
    if (commodoreId !in current.selectedRecipientIds) return
    val next = current.selectedRecipientIds.filterNot { it == commodoreId }
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = current.copy(
      selectedRecipientIds = next,
      staleRecipientIds = computeStaleRecipients(next, current.members),
    )
  }

  fun clearRecipients() {
    if (!enforceCurrent()) return
    val current = _state.value
    if (current.selectedRecipientIds.isEmpty()) return
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = current.copy(selectedRecipientIds = emptyList(), staleRecipientIds = emptySet())
  }

  /**
   * Atomically restores a previously selected recipient set (e.g. after returning from a
   * transient system photo picker). Any member who departed in the meantime is retained in
   * `selectedRecipientIds` and flagged in `staleRecipientIds` so sending stays blocked until
   * the user explicitly updates recipients — never silently widening to "All".
   */
  fun restoreDraftRecipients(recipientIds: List<String>) {
    if (!enforceCurrent()) return
    val distinct = recipientIds.distinct()
    if (distinct.isEmpty()) return
    val current = _state.value
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = current.copy(
      selectedRecipientIds = distinct,
      staleRecipientIds = computeStaleRecipients(distinct, current.members),
    )
  }

  fun dismissSendNotice() {
    val s = _state.value.sendStatus
    if (s is TaskForceSendStatus.Failed || s is TaskForceSendStatus.Uncertain) {
      uncertainSendId = null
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
    if (inFlightSendId != null || uncertainSendId != null) draftEditedSinceSubmit = true
    _state.value = current.copy(draftImages = images)
  }

  suspend fun send() {
    if (!enforceCurrent() || inFlightSendId != null) return
    val current = _state.value
    if (!current.loaded) return
    val room = current.room ?: return
    val trimmed = current.draftText.trim()
    val imagesToSend = current.draftImages.toList()
    if (trimmed.isEmpty()) return

    val stale = computeStaleRecipients(current.selectedRecipientIds, room.members)
    if (stale.isNotEmpty()) {
      _state.value = current.copy(staleRecipientIds = stale)
      return
    }

    val mentionsToSend = current.selectedRecipientIds.toList()
    val clientSendId = idGenerator()
    val stateVerAtStart = stateEventVersion
    inFlightSendId = clientSendId
    inFlightImageLocalIds = imagesToSend.mapNotNull { it.localId.takeIf(String::isNotEmpty) }
    uncertainSendId = null
    draftEditedSinceSubmit = false
    _state.value = current.copy(sendStatus = TaskForceSendStatus.Sending(clientSendId))

    val receipt = try {
      api.post(roomId, trimmed, mentionsToSend, clientSendId, imagesToSend)
    } catch (e: CancellationException) {
      if (inFlightSendId == clientSendId) {
        inFlightSendId = null
        inFlightImageLocalIds = emptyList()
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
      if (confirmedSendSeqs.containsKey(clientSendId)) {
        if (inFlightSendId == clientSendId) {
          inFlightSendId = null
          _state.value = _state.value.copy(sendStatus = TaskForceSendStatus.Idle)
        }
        return
      }
      if (inFlightSendId == clientSendId) {
        inFlightSendId = null
        _state.value = _state.value.copy(sendStatus = TaskForceSendStatus.Failed(TaskForceFailure.INVALID))
      }
      return
    }

    entriesBySeq[receipt.entry.seq] = receipt.entry
    earliestLoadedSeq = entriesBySeq.firstKeyOrNull()
    val alreadyConfirmed = confirmedSendSeqs.containsKey(clientSendId)
    recordConfirmedSend(clientSendId, receipt.entry.seq)

    val latest = _state.value
    val preserveMembers = stateEventVersion != stateVerAtStart &&
      latest.room != null && receipt.room.lastSeq <= latest.room.lastSeq
    val mergedRoom = mergeRoomSummary(latest.room, receipt.room, preserveExistingMembers = preserveMembers)
    var next = latest.copy(
      room = mergedRoom,
      entries = entriesBySeq.values.toList(),
      staleRecipientIds = computeStaleRecipients(latest.selectedRecipientIds, mergedRoom.members),
    )
    if (inFlightSendId == clientSendId || (!alreadyConfirmed && uncertainSendId == clientSendId)) {
      inFlightSendId = null
      uncertainSendId = null
      next = applySendConfirmed(next)
    }
    _state.value = next
  }

  private fun handlePostFailure(clientSendId: UUID, reason: TaskForceFailure) {
    if (!isCurrent()) return hideAsNonCurrent()
    if (reason == TaskForceFailure.UNAVAILABLE) return markUnavailable()
    if (confirmedSendSeqs.containsKey(clientSendId)) {
      if (inFlightSendId == clientSendId) {
        inFlightSendId = null
        _state.value = _state.value.copy(sendStatus = TaskForceSendStatus.Idle)
      }
      return
    }
    if (inFlightSendId != clientSendId) return
    inFlightSendId = null
    val status = if (reason == TaskForceFailure.INVALID) {
      uncertainSendId = null
      inFlightImageLocalIds = emptyList()
      TaskForceSendStatus.Failed(TaskForceFailure.INVALID)
    } else {
      uncertainSendId = clientSendId
      TaskForceSendStatus.Uncertain(clientSendId)
    }
    _state.value = _state.value.copy(sendStatus = status)
  }

  private fun recordConfirmedSend(clientSendId: UUID, seq: Long) {
    confirmedSendSeqs[clientSendId] = seq
    while (confirmedSendSeqs.size > MAX_CONFIRMED_SENDS) {
      val oldest = confirmedSendSeqs.keys.iterator().next()
      confirmedSendSeqs.remove(oldest)
    }
  }

  private fun applySendConfirmed(current: TaskForceRoomUiState): TaskForceRoomUiState {
    val sentIds = inFlightImageLocalIds
    inFlightImageLocalIds = emptyList()
    val sentSet = sentIds.toSet()
    val remainingImages = if (sentSet.isEmpty()) {
      if (draftEditedSinceSubmit) current.draftImages else emptyList()
    } else {
      current.draftImages.filterNot { it.localId.isNotEmpty() && it.localId in sentSet }
    }
    val nextNonce = current.confirmedSendNonce + 1L
    return if (draftEditedSinceSubmit) {
      current.copy(
        draftImages = remainingImages,
        sendStatus = TaskForceSendStatus.Idle,
        confirmedSendNonce = nextNonce,
        confirmedSentImageIds = sentIds,
      )
    } else {
      current.copy(
        draftText = "",
        draftImages = remainingImages,
        selectedRecipientIds = emptyList(),
        staleRecipientIds = emptySet(),
        sendStatus = TaskForceSendStatus.Idle,
        confirmedSendNonce = nextNonce,
        confirmedSentImageIds = sentIds,
      )
    }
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
    val judging = if (page.judgingAt >= lastJudgingAt) {
      lastJudgingAt = page.judgingAt
      page.room.judging
    } else {
      current.judging
    }
    val pageMinSeq = page.entries.minOfOrNull { it.seq }
    val nextHasMore = when {
      isEarlierPage -> page.hasMore
      previousEarliest != null && pageMinSeq != null && previousEarliest < pageMinSeq -> current.hasMore
      isLatestVersion -> page.hasMore
      else -> current.hasMore
    }

    _state.value = current.copy(
      room = mergedRoom.copy(judging = judging),
      entries = entriesBySeq.values.toList(),
      judging = judging,
      hasMore = nextHasMore,
      loaded = true,
      isLoadingInitial = false,
      isLoadingEarlier = if (isEarlierPage) false else current.isLoadingEarlier,
      loadError = null,
      staleRecipientIds = computeStaleRecipients(current.selectedRecipientIds, mergedRoom.members),
    )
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
    inFlightImageLocalIds = emptyList()
    uncertainSendId = null
    confirmedSendSeqs.clear()
    entriesBySeq.clear()
    earliestLoadedSeq = null
    _state.value = initialState(roomId, null, currentlyValid = false).copy(
      unavailable = unavailable,
      loadError = if (unavailable) TaskForceFailure.UNAVAILABLE else null,
    )
  }

  private fun TreeMap<Long, TaskForceEntry>.firstKeyOrNull(): Long? = if (isEmpty()) null else firstKey()

  companion object {
    private const val MAX_CONFIRMED_SENDS = 64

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
      loadError = null, hidden = !currentlyValid, unavailable = false, draftText = "",
      selectedRecipientIds = emptyList(), staleRecipientIds = emptySet(),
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
  val plain = stripPreviewMarkdown(summary.preview?.text.orEmpty())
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
