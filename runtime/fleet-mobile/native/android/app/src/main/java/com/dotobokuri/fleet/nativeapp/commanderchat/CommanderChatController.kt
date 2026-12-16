package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

class CommanderChatController(
  private val coroutineScope: CoroutineScope,
  private val session: CommanderChatSession,
  initialObjective: ObjectiveItem,
  private val commodoreDisplayName: String? = null,
  private val memoryStore: CommanderChatMemoryStore = CommanderChatMemoryStore.shared,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val language: String = "ko",
) {
  private enum class HistoryFetchState { IDLE, LOADING, DONE, FAILED }

  private class ParticipantSlot(
    val objectiveId: String,
    var sessionGeneration: String? = null,
    var journal: ParticipantJournalState = ParticipantJournalState.Empty,
    var staging: ParticipantJournalState = ParticipantJournalState.Empty,
    var loading: Boolean = false,
    var socketAvailable: Boolean = false,
    var streamToken: Long = 0L,
    var streamJob: Job? = null,
    var historyState: HistoryFetchState = HistoryFetchState.IDLE,
    var historyToken: Long = 0L,
    var historyJob: Job? = null,
  )

  private val rootScope = CommanderChatScopeKey(
    consoleId = session.consoleId,
    accountKey = session.accountKey,
    sessionKey = session.sessionKey,
    screenKind = CommanderChatScreenKind.GROUP,
    rootObjectiveId = initialObjective.id,
  )

  private var objective: ObjectiveItem = initialObjective
  private var sessionSnapshots: Map<String, AgentSessionSnapshot> = emptyMap()
  private var sessionsVerified: Boolean = false
  private val slots = LinkedHashMap<String, ParticipantSlot>()
  private val editGenerationByScope = HashMap<CommanderChatScopeKey, Long>()
  private var controllerEpoch: Long = 0L
  private var nextToken: Long = 1L
  private var isForeground: Boolean = true
  private var started: Boolean = false
  private var disposed: Boolean = false
  private var refreshJob: Job? = null
  private var sendJob: Job? = null
  private var stopJob: Job? = null

  private val detachInvalidation: () -> Unit = session.onInvalidate {
    coroutineScope.launch { if (!disposed) revoke() }
  }

  private val _uiState = MutableStateFlow(buildInitialUiState())
  val uiState: StateFlow<CommanderChatUiState> = _uiState.asStateFlow()

  private fun buildInitialUiState(): CommanderChatUiState {
    val readOnly = session.accessGrade != "full"
    return CommanderChatUiState(
      rootScope = rootScope,
      activeScope = rootScope,
      sessionKey = session.sessionKey,
      rootObjectiveId = objective.id,
      commodoreId = objective.commodoreId,
      objectiveTitle = objective.title,
      readOnly = readOnly,
      isRevoked = !session.isValid,
      isLoading = !readOnly && session.isValid,
      sessionsVerified = false,
      draftText = if (readOnly || !session.isValid) "" else memoryStore.loadDraft(rootScope),
      draftEditGeneration = editGenerationByScope[rootScope] ?: 0L,
      selectedRecipient = memoryStore.loadRecipient(rootScope, CommanderSendTarget.Commander),
    ).let(::applyProjection)
  }

  fun start() {
    if (disposed || !session.isValid) {
      revoke()
      return
    }
    if (session.accessGrade != "full") {
      started = true
      _uiState.update { it.copy(isLoading = false, sessionsVerified = false) }
      return
    }
    if (started) return
    started = true
    refresh()
  }

  fun setForeground(foreground: Boolean) {
    if (disposed || isForeground == foreground) return
    isForeground = foreground
    if (!foreground) {
      controllerEpoch += 1L
      sessionsVerified = false
      sessionSnapshots = emptyMap()
      cancelActiveRequests()
      cancelAllStreamsAndHistories(clearJournals = false)
      _uiState.update {
        applyProjection(
          it.copy(
            sessionsVerified = false,
            isSending = false,
            isStopping = false,
            lastSendResult = null,
            lastStopResult = null,
          ),
        )
      }
    } else if (started && session.isValid && session.accessGrade == "full") {
      refresh()
    }
  }

  fun refresh() {
    if (disposed || !isForeground || !session.isValid) {
      if (!session.isValid) revoke()
      return
    }
    if (session.accessGrade != "full") {
      sessionsVerified = false
      sessionSnapshots = emptyMap()
      _uiState.update { it.copy(isLoading = false, sessionsVerified = false) }
      return
    }
    val epoch = controllerEpoch
    // Drop prior session snapshots during refresh so sends cannot use stale participant state.
    sessionsVerified = false
    sessionSnapshots = emptyMap()
    _uiState.update { applyProjection(it.copy(sessionsVerified = false)) }
    refreshJob?.cancel()
    refreshJob = coroutineScope.launch {
      val fetched = try {
        withContext(ioDispatcher) { session.getSessions() }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        if (disposed || epoch != controllerEpoch || !session.isValid) return@launch
        sessionsVerified = false
        sessionSnapshots = emptyMap()
        val code = (e as? FleetException)?.code?.name ?: "sessions_load_failed"
        _uiState.update { applyProjection(it.copy(loadError = code, isLoading = false, sessionsVerified = false)) }
        return@launch
      }
      if (disposed || epoch != controllerEpoch || !session.isValid) return@launch
      val allowedIds = activeParticipantIds()
      sessionSnapshots = fetched.filter { it.sessionId in allowedIds }.associateBy { it.sessionId }
      sessionsVerified = true
      _uiState.update { it.copy(loadError = null, sessionsVerified = true) }
      reconcileParticipants(epoch)
      republish()
    }
  }

  fun updateObjective(updated: ObjectiveItem) {
    if (disposed || updated.id != objective.id || updated.commodoreId != objective.commodoreId) return
    val previousMemberIds = objective.members.mapTo(HashSet()) { it.id }
    val hasNewMember = updated.members.any { it.id !in previousMemberIds }
    objective = updated
    if (started && isForeground && session.isValid && session.accessGrade == "full") {
      if (hasNewMember) {
        refresh()
        return
      }
      if (sessionsVerified) {
        reconcileParticipants(controllerEpoch)
      }
    }
    republish()
  }

  fun selectFilter(filter: CommanderTimelineFilter) {
    if (disposed) return
    val nextScope = when (filter) {
      CommanderTimelineFilter.All -> rootScope
      is CommanderTimelineFilter.Participant -> rootScope.copy(
        screenKind = CommanderChatScreenKind.MEMBER_LEDGER,
        targetId = filter.objectiveId,
      )
    }
    val draft = memoryStore.loadDraft(nextScope)
    val recipient = if (isRemovedLedger(nextScope)) {
      CommanderSendTarget.Member(requireNotNull(nextScope.targetId))
    } else {
      memoryStore.loadRecipient(nextScope)
    }
    val gen = editGenerationByScope[nextScope] ?: 0L
    _uiState.update { current ->
      applyProjection(
        current.copy(
          activeScope = nextScope,
          filter = filter,
          draftText = draft,
          draftEditGeneration = gen,
          selectedRecipient = recipient,
        ),
      )
    }
  }

  fun updateDraft(text: String) {
    if (disposed) return
    val scope = _uiState.value.activeScope
    memoryStore.saveDraft(scope, text)
    val nextGen = (editGenerationByScope[scope] ?: 0L) + 1L
    editGenerationByScope[scope] = nextGen
    _uiState.update { it.copy(draftText = text, draftEditGeneration = nextGen) }
  }

  fun selectRecipient(target: CommanderSendTarget) {
    if (disposed) return
    val scope = _uiState.value.activeScope
    memoryStore.saveRecipient(scope, target)
    _uiState.update { current ->
      current.copy(
        selectedRecipient = target,
        targetAvailability = resolveTargetAvailability(current, target),
      )
    }
  }

  fun clearLastSendResult() {
    if (disposed) return
    _uiState.update { it.copy(lastSendResult = null, lastStopResult = null) }
  }

  fun loadReadingAnchor(scope: CommanderChatScopeKey = _uiState.value.activeScope): CommanderReadingAnchor =
    memoryStore.loadReadingAnchor(scope)

  fun saveReadingAnchor(
    anchor: CommanderReadingAnchor,
    scope: CommanderChatScopeKey = _uiState.value.activeScope,
  ) {
    if (disposed) return
    memoryStore.saveReadingAnchor(scope, anchor)
  }

  fun rejectBroadcastAttachments() {
    if (disposed || !isForeground) return
    _uiState.update {
      it.copy(
        lastSendResult = CommanderSendResult(
          clientSendId = "",
          target = CommanderSendTarget.All,
          targets = emptyList(),
          errorCode = "broadcast_attachments_unsupported",
        ),
      )
    }
  }

  fun send(attachmentIds: List<String> = emptyList(), onAccepted: (() -> Unit)? = null) {
    val snapshot = _uiState.value
    if (disposed || !isForeground || !snapshot.canCompose || snapshot.isSending || !session.isValid) return
    val text = snapshot.draftText.trim()
    val attachments = attachmentIds.filter(String::isNotBlank)
    if (text.isEmpty() && attachments.isEmpty()) return
    startSend(snapshot, snapshot.selectedRecipient, text, attachments, clearsDraft = true, onAccepted = onAccepted)
  }

  /**
   * Sends a clicked OpenUI answer to the speaker who asked (web world-bridge `sendOpenUI`, iOS
   * `sendOpenUIReply`): a commodore answer goes to the commodore, anything else to the commander.
   * It shares the composer's guards, target validation and result handling, but never clears the
   * draft and carries no attachments; the recipient stays as chosen.
   */
  fun sendOpenUiReply(text: String, toCommodore: Boolean) {
    val snapshot = _uiState.value
    val body = text.trim()
    if (disposed || !isForeground || !snapshot.canCompose || snapshot.isSending || !session.isValid || body.isEmpty()) return
    if (snapshot.activeScope != snapshot.rootScope) return
    val target = if (toCommodore) CommanderSendTarget.ExplicitCommodore(objective.commodoreId) else CommanderSendTarget.Commander
    startSend(snapshot, target, body, emptyList(), clearsDraft = false, onAccepted = null)
  }

  /** The one send pipeline for the composer and OpenUI answers. */
  private fun startSend(
    snapshot: CommanderChatUiState,
    target: CommanderSendTarget,
    text: String,
    attachments: List<String>,
    clearsDraft: Boolean,
    onAccepted: (() -> Unit)?,
  ) {
    val blocked = validateSendTarget(snapshot, target, attachments)
    if (blocked != null) {
      _uiState.update { it.copy(lastSendResult = blocked) }
      return
    }

    val sendScope = snapshot.activeScope
    val sentEditGeneration = editGenerationByScope[sendScope] ?: 0L
    val clientSendId = UUID.randomUUID().toString()
    val epoch = controllerEpoch
    _uiState.update { it.copy(isSending = true) }

    sendJob = coroutineScope.launch {
      val result = try {
        val wire = withContext(ioDispatcher) { dispatch(target, text, attachments, clientSendId) }
        CommanderSendResult(
          clientSendId = clientSendId,
          target = target,
          targets = wire.targets,
          humanId = wire.humanId,
          commanderNotified = wire.commanderNotified,
        )
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        CommanderSendResult(
          clientSendId = clientSendId,
          target = target,
          targets = emptyList(),
          errorCode = (e as? FleetException)?.code?.name ?: "send_failed",
        )
      }

      if (disposed || epoch != controllerEpoch || !session.isValid) return@launch
      sendJob = null
      val currentScopeGen = editGenerationByScope[sendScope] ?: 0L
      val shouldClearOriginDraft = clearsDraft && result.anySucceeded && currentScopeGen == sentEditGeneration
      var nextOriginGen = currentScopeGen
      if (shouldClearOriginDraft) {
        memoryStore.saveDraft(sendScope, "")
        nextOriginGen = currentScopeGen + 1L
        editGenerationByScope[sendScope] = nextOriginGen
      }
      if (result.anySucceeded && result.clientSendId == clientSendId && result.errorCode == null) {
        onAccepted?.invoke()
      }
      _uiState.update { current ->
        val clearActive = shouldClearOriginDraft && current.activeScope == sendScope
        current.copy(
          isSending = false,
          draftText = if (clearActive) "" else current.draftText,
          draftEditGeneration = if (clearActive) nextOriginGen else current.draftEditGeneration,
          lastSendResult = result,
        )
      }
    }
  }

  /** Fills the group composer with an OpenUI draft without sending (web `fillGroupComposerDraft`). */
  fun fillDraftFromOpenUi(text: String) {
    val snapshot = _uiState.value
    if (disposed || !isForeground || !snapshot.canCompose || snapshot.isSending || !session.isValid || text.isBlank()) return
    if (snapshot.activeScope != snapshot.rootScope) return
    updateDraft(text)
  }

  fun stopAll() {
    val snapshot = _uiState.value
    if (disposed || !isForeground || !snapshot.canCompose || snapshot.isStopping || !session.isValid) return
    if (!sessionsVerified || snapshot.loadError != null || objective.hasLivePersonHold) return
    if (!objective.hasSession && !objective.commanderStarted) return
    if (!hasAnyLiveParticipant()) return

    val epoch = controllerEpoch
    _uiState.update { it.copy(isStopping = true) }
    stopJob = coroutineScope.launch {
      val result = try {
        val wire = withContext(ioDispatcher) {
          session.stopAll(rootObjectiveId = objective.id, language = language)
        }
        CommanderSendResult(
          clientSendId = "",
          target = CommanderSendTarget.All,
          targets = wire.targets,
        )
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        CommanderSendResult(
          clientSendId = "",
          target = CommanderSendTarget.All,
          targets = emptyList(),
          errorCode = (e as? FleetException)?.code?.name ?: "stop_failed",
        )
      }
      if (disposed || epoch != controllerEpoch || !session.isValid) return@launch
      stopJob = null
      _uiState.update { it.copy(isStopping = false, lastStopResult = result) }
    }
  }

  fun dispose() {
    if (disposed) return
    disposed = true
    controllerEpoch += 1L
    sessionsVerified = false
    sessionSnapshots = emptyMap()
    detachInvalidation()
    cancelActiveRequests()
    cancelAllStreamsAndHistories(clearJournals = true)
    scrubUiState(revoked = _uiState.value.isRevoked)
  }

  private suspend fun dispatch(
    target: CommanderSendTarget,
    text: String,
    attachments: List<String>,
    clientSendId: String,
  ): CommanderSendWireResult = when (target) {
    CommanderSendTarget.Commander -> session.sendToCommanderOrMember(
      rootObjectiveId = objective.id,
      memberId = null,
      text = text,
      attachmentIds = attachments,
      clientSendId = clientSendId,
      language = language,
    )
    is CommanderSendTarget.Member -> session.sendToCommanderOrMember(
      rootObjectiveId = objective.id,
      memberId = target.memberId,
      text = text,
      attachmentIds = attachments,
      clientSendId = clientSendId,
      language = language,
    )
    CommanderSendTarget.All -> session.broadcast(
      rootObjectiveId = objective.id,
      text = text,
      clientSendId = clientSendId,
      language = language,
    )
    is CommanderSendTarget.ExplicitCommodore -> session.sendToExplicitCommodore(
      commodoreId = target.commodoreId,
      rootObjectiveId = objective.id,
      text = text,
      attachmentIds = attachments,
      clientSendId = clientSendId,
      language = language,
    )
  }

  private fun isRemovedLedger(scope: CommanderChatScopeKey): Boolean {
    val id = scope.targetId ?: return false
    return id != objective.id && objective.members.none { it.id == id }
  }

  private fun resolveTargetAvailability(
    snapshot: CommanderChatUiState,
    target: CommanderSendTarget,
  ): CommanderSendAvailability {
    if (snapshot.isRevoked || !session.isValid) return CommanderSendAvailability.REVOKED
    if (snapshot.readOnly) return CommanderSendAvailability.READ_ONLY
    if (snapshot.loadError != null) return CommanderSendAvailability.OFFLINE
    if (!sessionsVerified) return CommanderSendAvailability.SESSIONS_UNVERIFIED
    if (objective.hasLivePersonHold) return CommanderSendAvailability.APPROVAL_PENDING
    if (!objective.hasSession && !objective.commanderStarted) return CommanderSendAvailability.SESSION_NOT_STARTED
    if (objective.doneAt != null || objective.stoppedAt != null) return CommanderSendAvailability.OBJECTIVE_INACTIVE

    // Block every route from a removed ledger, even a previously selected broadcast.
    if (isRemovedLedger(snapshot.activeScope)) return CommanderSendAvailability.UNKNOWN_MEMBER
    return when (target) {
      CommanderSendTarget.Commander -> {
        val info = sessionSnapshots[objective.id]
        when {
          info?.toLifecycle() == CommanderParticipantLifecycle.DORMANT -> CommanderSendAvailability.TARGET_DORMANT
          info == null || info.toLifecycle() != CommanderParticipantLifecycle.LIVE -> CommanderSendAvailability.TARGET_INACTIVE
          else -> CommanderSendAvailability.AVAILABLE
        }
      }
      is CommanderSendTarget.Member -> {
        if (objective.members.none { it.id == target.memberId }) return CommanderSendAvailability.UNKNOWN_MEMBER
        val info = sessionSnapshots[target.memberId]
        when {
          info?.toLifecycle() == CommanderParticipantLifecycle.DORMANT -> CommanderSendAvailability.TARGET_DORMANT
          info == null || info.toLifecycle() != CommanderParticipantLifecycle.LIVE -> CommanderSendAvailability.TARGET_INACTIVE
          else -> CommanderSendAvailability.AVAILABLE
        }
      }
      CommanderSendTarget.All -> {
        if (hasAnyLiveParticipant()) CommanderSendAvailability.AVAILABLE else CommanderSendAvailability.NO_LIVE_TARGETS
      }
      is CommanderSendTarget.ExplicitCommodore -> {
        if (target.commodoreId != objective.commodoreId) {
          CommanderSendAvailability.COMMODORE_OWNER_MISMATCH
        } else {
          CommanderSendAvailability.AVAILABLE
        }
      }
    }
  }

  private fun validateSendTarget(
    snapshot: CommanderChatUiState,
    target: CommanderSendTarget,
    attachments: List<String>,
  ): CommanderSendResult? {
    fun reject(code: String, targets: List<CommanderTargetWriteResult> = emptyList()) =
      CommanderSendResult(clientSendId = "", target = target, targets = targets, errorCode = code)

    if (target is CommanderSendTarget.All && attachments.isNotEmpty()) {
      return reject("broadcast_attachments_unsupported")
    }
    return when (resolveTargetAvailability(snapshot, target)) {
      CommanderSendAvailability.AVAILABLE -> null
      CommanderSendAvailability.OFFLINE -> reject("offline")
      CommanderSendAvailability.SESSIONS_UNVERIFIED -> reject("sessions_unverified")
      CommanderSendAvailability.APPROVAL_PENDING -> reject("approval_pending")
      CommanderSendAvailability.SESSION_NOT_STARTED -> reject("session_not_started")
      CommanderSendAvailability.OBJECTIVE_INACTIVE -> reject("objective_inactive")
      CommanderSendAvailability.COMMODORE_OWNER_MISMATCH -> reject("commodore_owner_mismatch")
      CommanderSendAvailability.UNKNOWN_MEMBER -> reject("unknown_member")
      CommanderSendAvailability.TARGET_DORMANT -> {
        val targetId = when (target) {
          is CommanderSendTarget.Member -> target.memberId
          CommanderSendTarget.Commander -> objective.id
          else -> ""
        }
        val skipped = if (targetId.isNotEmpty()) {
          listOf(CommanderTargetWriteResult(targetId, CommanderTargetOutcome.SKIPPED, "dormant"))
        } else {
          emptyList()
        }
        reject("target_dormant", skipped)
      }
      CommanderSendAvailability.TARGET_INACTIVE -> reject("target_unavailable")
      CommanderSendAvailability.NO_LIVE_TARGETS -> reject("no_live_targets")
      CommanderSendAvailability.READ_ONLY -> reject("read_only")
      CommanderSendAvailability.REVOKED -> reject("revoked")
    }
  }

  private fun hasAnyLiveParticipant(): Boolean {
    if (sessionSnapshots[objective.id]?.toLifecycle() == CommanderParticipantLifecycle.LIVE) return true
    return objective.members.any { sessionSnapshots[it.id]?.toLifecycle() == CommanderParticipantLifecycle.LIVE }
  }

  private fun cancelActiveRequests() {
    refreshJob?.cancel()
    refreshJob = null
    sendJob?.cancel()
    sendJob = null
    stopJob?.cancel()
    stopJob = null
  }

  private fun revoke() {
    if (disposed) return
    controllerEpoch += 1L
    sessionsVerified = false
    sessionSnapshots = emptyMap()
    cancelActiveRequests()
    cancelAllStreamsAndHistories(clearJournals = true)
    disposed = true
    detachInvalidation()
    scrubUiState(revoked = true)
  }

  private fun scrubUiState(revoked: Boolean) {
    _uiState.update { current ->
      current.copy(
        isRevoked = revoked,
        isLoading = false,
        sessionsVerified = false,
        isSending = false,
        isStopping = false,
        loadError = null,
        cliFailure = null,
        draftText = "",
        targetAvailability = if (revoked) CommanderSendAvailability.REVOKED else CommanderSendAvailability.SESSIONS_UNVERIFIED,
        participantSendAvailability = emptyMap(),
        lastSendResult = null,
        lastStopResult = null,
        allEntries = emptyList(),
        visibleEntries = emptyList(),
        participants = emptyList(),
        workingSpeakers = emptyList(),
        awaitingSpeakers = emptyList(),
        failedSpeakers = emptyList(),
        missionStates = emptyMap(),
        unavailableParticipantIds = emptySet(),
      )
    }
  }

  private fun activeParticipantIds(): Set<String> = buildSet {
    add(objective.id)
    for (m in objective.members) add(m.id)
  }

  private fun reconcileParticipants(epoch: Long) {
    val activeParticipantIds = activeParticipantIds()
    for ((id, slot) in slots) {
      if (id !in activeParticipantIds) {
        stopStream(slot)
        stopHistory(slot)
      }
    }

    for (id in activeParticipantIds) {
      val info = sessionSnapshots[id]
      val slot = slots.getOrPut(id) { ParticipantSlot(objectiveId = id) }

      val generationChanged = info?.chatActive == true &&
        info.generation != slot.sessionGeneration &&
        (slot.streamJob != null || slot.sessionGeneration != null)
      if (generationChanged) {
        val carriedJournal = if (slot.historyState == HistoryFetchState.DONE) {
          slot.journal
        } else {
          ParticipantJournalState.Empty
        }
        stopStream(slot)
        stopHistory(slot)
        slot.journal = carriedJournal
        slot.staging = ParticipantJournalState.Empty
        slot.historyState = HistoryFetchState.IDLE
      }

      if (info?.chatActive == true) {
        slot.sessionGeneration = info.generation
        stopHistory(slot)
        if (slot.streamJob == null) startChatStream(slot, epoch)
      } else {
        stopStream(slot)
        if (info?.toLifecycle() == CommanderParticipantLifecycle.DORMANT) {
          if (slot.historyState == HistoryFetchState.IDLE && slot.journal.entries.isEmpty()) {
            startDormantHistoryFetch(slot, epoch)
          }
        } else {
          stopHistory(slot)
        }
      }
    }
  }

  private fun startChatStream(slot: ParticipantSlot, epoch: Long) {
    val token = nextToken++
    slot.streamToken = token
    slot.loading = true
    slot.socketAvailable = false
    slot.staging = ParticipantJournalState.Empty

    slot.streamJob = coroutineScope.launch {
      try {
        session.chatFrames(slot.objectiveId).collect { frame ->
          if (disposed || epoch != controllerEpoch || slot.streamToken != token || !session.isValid) {
            throw CancellationException("Stale chat stream generation")
          }
          when (frame) {
            CommanderChatFrame.Opened -> {
              slot.socketAvailable = true
              slot.staging = ParticipantJournalState.Empty
              slot.loading = true
              republish()
            }
            is CommanderChatFrame.Closed -> {
              slot.socketAvailable = false
              slot.loading = false
              slot.staging = ParticipantJournalState.Empty
              republish()
            }
            is CommanderChatFrame.Text -> {
              val row = ChatJournalParser.parseRow(frame.rawJson) ?: return@collect
              if (row.event is ChatJournalEventKind.SnapshotEnd) {
                slot.journal = slot.staging
                slot.loading = false
                republish()
              } else {
                val before = slot.staging
                slot.staging = ParticipantJournalReducer.reduce(slot.staging, row, slot.objectiveId)
                if (!slot.loading || row.event is ChatJournalEventKind.Cleared) {
                  slot.journal = slot.staging
                  if (before != slot.staging) republish()
                }
              }
            }
          }
        }
      } catch (e: CancellationException) {
        if (slot.streamToken == token) {
          slot.socketAvailable = false
          slot.loading = false
          slot.staging = ParticipantJournalState.Empty
          slot.streamJob = null
        }
        throw e
      } catch (_: Exception) {
        if (disposed || epoch != controllerEpoch || slot.streamToken != token) return@launch
        slot.socketAvailable = false
        slot.loading = false
        slot.staging = ParticipantJournalState.Empty
        slot.streamJob = null
        republish()
      }
      if (!disposed && epoch == controllerEpoch && slot.streamToken == token) {
        slot.socketAvailable = false
        slot.loading = false
        slot.staging = ParticipantJournalState.Empty
        slot.streamJob = null
        republish()
      }
    }
  }

  private fun startDormantHistoryFetch(slot: ParticipantSlot, epoch: Long) {
    val token = nextToken++
    slot.historyToken = token
    slot.historyState = HistoryFetchState.LOADING
    slot.loading = true

    slot.historyJob = coroutineScope.launch {
      val response = try {
        withContext(ioDispatcher) { session.getChatHistory(slot.objectiveId) }
      } catch (e: CancellationException) {
        if (slot.historyToken == token) {
          slot.historyState = HistoryFetchState.IDLE
          slot.loading = false
          slot.historyJob = null
        }
        throw e
      } catch (_: Exception) {
        if (disposed || epoch != controllerEpoch || slot.historyToken != token || !session.isValid) return@launch
        slot.historyState = HistoryFetchState.FAILED
        slot.loading = false
        slot.historyJob = null
        republish()
        return@launch
      }

      if (disposed || epoch != controllerEpoch || slot.historyToken != token || !session.isValid) return@launch
      var journal = ParticipantJournalState.Empty
      for (rawEntry in response.entries) {
        val row = ChatJournalParser.parseRow(rawEntry) ?: continue
        journal = ParticipantJournalReducer.reduce(journal, row, slot.objectiveId)
      }
      if (response.truncated) journal = journal.copy(truncated = true)
      slot.journal = journal
      slot.historyState = HistoryFetchState.DONE
      slot.loading = false
      slot.historyJob = null
      republish()
    }
  }

  private fun stopStream(slot: ParticipantSlot) {
    slot.streamToken = nextToken++
    slot.streamJob?.cancel()
    slot.streamJob = null
    slot.socketAvailable = false
    slot.staging = ParticipantJournalState.Empty
    if (slot.historyState != HistoryFetchState.LOADING) slot.loading = false
  }

  private fun stopHistory(slot: ParticipantSlot) {
    slot.historyToken = nextToken++
    slot.historyJob?.cancel()
    slot.historyJob = null
    if (slot.historyState == HistoryFetchState.LOADING) {
      slot.historyState = HistoryFetchState.IDLE
      slot.loading = false
    }
  }

  private fun cancelAllStreamsAndHistories(clearJournals: Boolean) {
    for (slot in slots.values) {
      stopStream(slot)
      stopHistory(slot)
      if (clearJournals) {
        slot.journal = ParticipantJournalState.Empty
        slot.historyState = HistoryFetchState.IDLE
      }
    }
  }

  private fun republish() {
    if (disposed) return
    _uiState.update(::applyProjection)
  }

  private fun applyProjection(current: CommanderChatUiState): CommanderChatUiState {
    val activeParticipants = ArrayList<CommanderParticipantState>(1 + objective.members.size)
    val journals = LinkedHashMap<String, ParticipantJournalState>()
    val unavailable = LinkedHashSet<String>()
    var anyLoading = false

    fun buildParticipant(
      speaker: CommanderSpeaker,
      failed: Boolean,
      isHistorical: Boolean = false,
    ): CommanderParticipantState {
      val id = speaker.objectiveId!!
      val info = sessionSnapshots[id]
      val slot = slots[id]
      val lifecycle = when {
        isHistorical -> CommanderParticipantLifecycle.DORMANT
        info != null -> info.toLifecycle()
        else -> CommanderParticipantLifecycle.UNKNOWN
      }
      val activity = when {
        isHistorical -> CommanderParticipantActivity.ENDED
        info != null -> info.toActivity()
        else -> CommanderParticipantActivity.UNKNOWN
      }
      val readable = slot?.socketAvailable == true ||
        (slot?.historyState == HistoryFetchState.DONE && lifecycle == CommanderParticipantLifecycle.DORMANT)
      if (!isHistorical && !readable) unavailable.add(id)
      if (slot != null) {
        journals[id] = slot.journal
        if (slot.loading) anyLoading = true
      }
      return CommanderParticipantState(
        speaker = speaker,
        lifecycle = lifecycle,
        activity = activity,
        chatActive = info?.chatActive == true,
        failed = failed,
        generation = info?.generation,
        openTurnId = slot?.journal?.openTurnId,
        isHistorical = isHistorical,
        isReadable = readable,
        isLoading = slot?.loading == true,
        truncated = slot?.journal?.truncated == true,
      )
    }

    val commanderLabel = commanderDisplayName(language)
    activeParticipants.add(buildParticipant(objective.commanderSpeaker(commanderLabel), objective.commanderFailed))
    objective.members.forEachIndexed { index, member ->
      activeParticipants.add(
        buildParticipant(
          speaker = CommanderSpeaker(
            kind = CommanderSpeakerKind.MEMBER,
            name = member.role,
            objectiveId = member.id,
            mark = CommanderSpeakerMark(number = index + 1, toneIndex = index),
          ),
          failed = member.failed,
        ),
      )
    }

    val board = CommanderTimelineComposer.projectBoardEvents(objective, commodoreDisplayName, commanderLabel)
    val activeIds = activeParticipants.mapNotNull { it.speaker.objectiveId }.toHashSet()
    val historicalParticipants = ArrayList<CommanderParticipantState>()
    for (event in board.events) {
      if (event is CommanderTimelineEntry.MembershipChange && !event.joined) {
        val memberId = event.speaker.objectiveId ?: continue
        if (memberId !in activeIds) {
          activeIds.add(memberId)
          historicalParticipants.add(buildParticipant(event.speaker, failed = false, isHistorical = true))
        }
      }
    }

    val allParticipants = activeParticipants + historicalParticipants
    val (allEntries, truncated) = CommanderTimelineComposer.compose(
      participants = allParticipants,
      journals = journals,
      board = board,
      commodoreDisplayName = commodoreDisplayName,
    )
    val (visibleEntries, visibleTruncated) = when (val filter = current.filter) {
      CommanderTimelineFilter.All -> allEntries to truncated
      is CommanderTimelineFilter.Participant -> {
        val ownJournal = journals[filter.objectiveId]?.let { mapOf(filter.objectiveId to it) }.orEmpty()
        CommanderTimelineComposer.compose(
          participants = allParticipants,
          journals = ownJournal,
          board = null,
          commodoreDisplayName = commodoreDisplayName,
        )
      }
    }
    val activityById = activeParticipants.associate { it.speaker.objectiveId!! to it.activity }
    val missionStates = CommanderTimelineComposer.resolveMissionDockStates(objective) { ownerId ->
      activityById[ownerId] ?: CommanderParticipantActivity.UNKNOWN
    }
    val participantAvailability = LinkedHashMap<String, CommanderSendAvailability>(activeParticipants.size).apply {
      put(objective.id, resolveTargetAvailability(current, CommanderSendTarget.Commander))
      for (member in objective.members) {
        put(member.id, resolveTargetAvailability(current, CommanderSendTarget.Member(member.id)))
      }
    }

    return current.copy(
      objectiveTitle = objective.title,
      participants = activeParticipants,
      workingSpeakers = activeParticipants
        .filter { it.activity == CommanderParticipantActivity.RUNNING || it.activity == CommanderParticipantActivity.BACKGROUND }
        .map { it.speaker },
      awaitingSpeakers = activeParticipants
        .filter { it.activity == CommanderParticipantActivity.AWAITING }
        .map { it.speaker },
      failedSpeakers = activeParticipants.filter { it.failed }.map { it.speaker },
      allEntries = allEntries,
      visibleEntries = visibleEntries,
      missionStates = missionStates,
      targetAvailability = resolveTargetAvailability(current, current.selectedRecipient),
      participantSendAvailability = participantAvailability,
      isLoading = anyLoading,
      truncated = visibleTruncated,
      unavailableParticipantIds = unavailable,
      cliFailure = slots[objective.id]?.journal?.cliFailure,
    )
  }
}
