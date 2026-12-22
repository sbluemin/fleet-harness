package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.attachments.AttachmentValidationError
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

// Identity, not text or a reusable send ID, distinguishes successive prompts.
class RetryPrompt internal constructor(internal val sendId: String, internal val epoch: Long)

data class MidTurnFollowupStatus(
  val seq: Long,
  val preview: String,
  val steered: Boolean = false,
)

data class ConversationUiState(
  val scope: ConversationScopeKey,
  val sessionKey: String,
  val commodoreDisplayName: String,
  val readOnly: Boolean = false,
  val isRemoved: Boolean = false,
  val entries: List<TranscriptEntry> = emptyList(),
  // Streamed text blocks split by [turnId, source, threadObjectiveId, reportBlockId] (B6)
  // and cleared at the same verification boundary.
  val liveReplies: List<CommodoreStreamEvent.LiveTextDelta> = emptyList(),
  val runPhase: CommodoreRunPhase = CommodoreRunPhase.UNKNOWN,
  val runStep: String? = null,
  val runReason: String? = null,
  val runNextWakeAt: Long? = null,
  val runHasFailedMessage: Boolean = false,
  val midTurnFollowup: MidTurnFollowupStatus? = null,
  val isStoppingTurn: Boolean = false,
  val isRetryingTurn: Boolean = false,
  val isClearingHistory: Boolean = false,
  val isConfirmingClearHistory: Boolean = false,
  val turnActionError: String? = null,
  val quotes: List<ConversationQuote> = emptyList(),
  val hasMore: Boolean = false,
  val clearedThrough: Long = 0L,
  val isInitialLoading: Boolean = true,
  val historyVerified: Boolean = false,
  val historyEpoch: Long = 0L,
  val isLoadingOlder: Boolean = false,
  val isSending: Boolean = false,
  val loadError: String? = null,
  val sendError: String? = null,
  val retryPrompt: RetryPrompt? = null,
  val failedOriginal: String? = null,
  internal val failedOriginalId: String? = null,
  internal val hasSeparatedUnsettledSend: Boolean = false,
  val draftDocument: ReferenceDocument = ReferenceDocument(),
  val draftSyncNonce: Long = 0L,
  val composerFocusNonce: Long = 0L,
  val recentSentAnchorKey: String? = null,
  val recentSentNonce: Long = 0L,
) {
  val draftText: String get() = draftDocument.value.text
  val liveReply: CommodoreStreamEvent.LiveTextDelta? get() = liveReplies.lastOrNull()
  val liveText: String get() = liveReplies.joinToString("\n\n") { it.text }
  val isWorking: Boolean get() = runPhase == CommodoreRunPhase.TURN || liveReplies.any { it.text.isNotBlank() }
  val canCompose: Boolean get() = !readOnly && !isRemoved
  val hasSendableInput: Boolean get() = draftDocument.value.text.isNotBlank() ||
    draftDocument.chips.isNotEmpty() || quotes.isNotEmpty()
  val canSendNow: Boolean get() = canCompose && !isSending && hasSendableInput &&
    retryPrompt == null && !hasSeparatedUnsettledSend
  /**
   * OpenUI send and draft share the composer's gate: a verified, writable conversation with no send
   * in flight (composer or OpenUI) and no failed or ambiguous send waiting for the person's decision.
   */
  val canUseOpenUiActions: Boolean get() = canCompose && historyVerified && !isSending &&
    retryPrompt == null && !hasSeparatedUnsettledSend
  val cliFailureCause: CommodoreCliFailureCause?
    get() {
      if (!canCompose || isWorking) return null
      ConversationTimelineProjector.trailingCliFailure(entries)?.let { return it }
      if (runPhase == CommodoreRunPhase.ERROR || runPhase == CommodoreRunPhase.RETRYING) {
        return commodoreCliCause(runReason)
      }
      return null
    }

  val showRetryBand: Boolean get() {
    if (!canCompose || isWorking) return false
    if (cliFailureCause != null) return false
    if (runPhase != CommodoreRunPhase.RETRYING && runPhase != CommodoreRunPhase.ERROR) return false
    return commodoreCliCause(runReason) == null
  }
}

/**
 * Generation-fixed controller bound to a single immutable ([scope], [sessionKey]) and its
 * session-scoped network closures. Switching scope or session disposes this controller and
 * creates a new one, preventing cross-account or cross-session POST leakage.
 */
internal class ConversationController(
  private val coroutineScope: CoroutineScope,
  private val memoryStore: ConversationMemoryStore,
  val scope: ConversationScopeKey,
  val sessionKey: String,
  initialCommodoreName: String,
  initialReadOnly: Boolean,
  private var strings: ConversationStrings,
  private val transcriptFetcher: ConversationTranscriptFetcher,
  private val messageSender: ConversationMessageSender,
  private val eventHub: CommodoreEventHub?,
  private val access: ConversationAccess? = null,
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
  private val initialReconnectDelayMs: Long = INITIAL_RECONNECT_MS,
  private val maxReconnectDelayMs: Long = MAX_RECONNECT_MS,
  private val richMessageSender: ConversationRichMessageSender? = null,
  private val referencedMessageSender: ConversationReferencedMessageSender? = null,
  private val prepareAttachments: (suspend () -> List<String>)? = null,
  private val onAttachmentsSent: (() -> Unit)? = null,
  private val onAttachmentsDiscarded: (() -> Unit)? = null,
  private val stopTurnAction: ConversationTurnAction? = null,
  private val retryTurnAction: ConversationTurnAction? = null,
  private val retryNewSessionAction: ConversationTurnAction? = null,
  private val skipFailedAction: ConversationTurnAction? = null,
  private val clearHistoryAction: ConversationTurnAction? = null,
) {
  private var disposed: Boolean = false
  private var isActive: Boolean = false
  private var transcriptLoaded: Boolean = false
  private var draftRevision = memoryStore.draftRevision(scope)
  private var liveRevision = 0L
  private val pendingSend get() = memoryStore.loadUnsettledSend(scope, sessionKey)
  private var sending: UnsettledSendRecord? = null

  private var hubDetach: (() -> Unit)? = null
  private var loadJob: Job? = null
  private var syncPending = false
  private var retryJob: Job? = null
  private var readRetryCount = 0
  private var syncDelayMs = initialReconnectDelayMs
  private var olderJob: Job? = null
  private var sendJob: Job? = null
  private var turnActionJob: Job? = null

  private val _uiState = MutableStateFlow(
    memoryStore.loadDraftState(scope).let { initialDraft ->
      ConversationUiState(
        scope = scope, sessionKey = sessionKey,
        commodoreDisplayName = initialCommodoreName.ifBlank { strings.defaultCommodoreName },
        readOnly = initialReadOnly,
        draftDocument = initialDraft.document,
        quotes = initialDraft.quotes,
        draftSyncNonce = 1L,
      ).withSendBoundary()
    },
  )
  val uiState: StateFlow<ConversationUiState> = _uiState.asStateFlow()

  private val detach = access?.observeInvalidation {
    memoryStore.clearSession(sessionKey)
    coroutineScope.launch { if (!disposed) revoke() }
  }

  private fun ConversationUiState.withSendBoundary(): ConversationUiState {
    val item = pendingSend
    val separated = item != null && item.draftRevision !== draftRevision
    val visible = isActive && historyVerified && canCompose && access?.valid() != false
    val failed = item?.takeIf { visible && separated && it.sendError != null }
    return copy(
      isSending = item != null && item.sendError == null,
      retryPrompt = retryPrompt?.takeIf {
        visible && !separated && item?.unconfirmed == true && item.sendError != null &&
          it.sendId == item.clientSendId && it.epoch == historyEpoch
      },
      failedOriginal = failed?.rawDraft,
      failedOriginalId = failed?.clientSendId,
      hasSeparatedUnsettledSend = separated,
      sendError = if (visible) item?.sendError else null,
    )
  }

  private fun clearPendingSend() {
    eventHub?.forgetSend(scope.commodoreId)
    memoryStore.forgetSend(scope, sessionKey)
    sending = null
    _uiState.update { it.withSendBoundary() }
  }

  // Drafts and reading anchors survive; message bodies never cross an unverified gap.
  private fun hideHistory() {
    olderJob?.cancel(); olderJob = null
    transcriptLoaded = false
    _uiState.update { it.copy(
      entries = emptyList(), liveReplies = emptyList(), hasMore = false,
      runPhase = CommodoreRunPhase.UNKNOWN, runStep = null, midTurnFollowup = null,
      historyVerified = false, historyEpoch = it.historyEpoch + 1,
      isLoadingOlder = false, isInitialLoading = true, recentSentAnchorKey = null,
    ).withSendBoundary() }
  }

  private fun revoke(removed: Boolean = false) {
    clearPendingSend()
    onAttachmentsDiscarded?.invoke()
    if (!removed && access?.valid() == false) memoryStore.clearSession(sessionKey)
    dispose()
    _uiState.update { it.copy(
      entries = emptyList(), liveReplies = emptyList(), hasMore = false, runPhase = CommodoreRunPhase.OFF,
      runStep = null, runReason = null, runNextWakeAt = null, runHasFailedMessage = false,
      midTurnFollowup = null,
      isStoppingTurn = false, isRetryingTurn = false, isClearingHistory = false, isConfirmingClearHistory = false,
      quotes = emptyList(),
      isInitialLoading = false, isLoadingOlder = false, isSending = false, readOnly = true,
      isRemoved = removed, sendError = null, failedOriginal = null, hasSeparatedUnsettledSend = false,
      recentSentAnchorKey = null, historyVerified = false,
    ) }
  }

  private fun denied(error: Throwable): Boolean {
    if (error !is FleetException) return false
    val is404 = error.httpStatus == 404
    val is403 = error.httpStatus == 403 || error.code == FleetErrorCode.ACCESS_DENIED
    val is401 = error.code == FleetErrorCode.UNAUTHORIZED || error.code == FleetErrorCode.SESSION_ENDED
    if (!is404 && !is403 && !is401) return false
    if (is404 || is403) eventHub?.reportDenied(scope.commodoreId, notFound = is404)
    revoke(removed = is404)
    return true
  }

  fun updatePresentation(commodoreName: String, readOnly: Boolean, strings: ConversationStrings) {
    if (disposed) return
    if (readOnly && !_uiState.value.readOnly) { revoke(); return }
    this.strings = strings
    _uiState.update {
      it.copy(
        readOnly = readOnly,
        commodoreDisplayName = if (commodoreName.isNotBlank()) commodoreName else it.commodoreDisplayName,
      )
    }
  }

  fun setActive(active: Boolean) {
    if (disposed || this.isActive == active) return
    this.isActive = active
    if (active) {
      // Monitoring permits a roster, not a transcript. Do not subscribe or fetch.
      if (access?.valid() == false && !_uiState.value.readOnly) { revoke(); return }
      if (_uiState.value.readOnly) {
        _uiState.update { it.copy(isInitialLoading = false) }
        return
      }
      // Subscribe before reading. A mid-stream join needs only this fresh read;
      // a subsequent upgrade queues another without cancelling the first.
      val boundary = eventHub?.clearBoundary(scope.commodoreId) ?: 0L
      val restored = memoryStore.loadDraftState(scope)
      draftRevision = memoryStore.draftRevision(scope)
      _uiState.update {
        it.copy(
          clearedThrough = maxOf(it.clearedThrough, boundary),
          draftDocument = restored.document,
          quotes = restored.quotes,
          draftSyncNonce = it.draftSyncNonce + if (restored.document != it.draftDocument) 1L else 0L,
        ).withSendBoundary()
      }
      hubDetach = eventHub?.subscribe(scope.commodoreId, ::handleHubSignal)
      readRetryCount = 0
      syncLatestAndBackfill(resetError = false)
    } else {
      hubDetach?.invoke(); hubDetach = null
      loadJob?.cancel(); loadJob = null
      syncPending = false
      retryJob?.cancel(); retryJob = null
      readRetryCount = 0
      hideHistory()
    }
  }

  fun onDraftChanged(newText: String) {
    if (disposed || _uiState.value.draftText == newText) return
    onDraftDocumentChanged(ReferenceDocument.fromPlainText(newText))
  }

  fun onDraftDocumentChanged(next: ReferenceDocument) {
    if (disposed) return
    val current = _uiState.value
    if (current.draftDocument == next) return
    val contentChanged = current.draftDocument.value.text != next.value.text ||
      current.draftDocument.chips != next.chips
    if (contentChanged) {
      memoryStore.saveDraftState(scope, ConversationDraftState(next, current.quotes))
      draftRevision = memoryStore.draftRevision(scope)
    } else {
      memoryStore.updateDraftSelection(scope, next)
    }
    _uiState.update { it.copy(draftDocument = next).withSendBoundary() }
  }

  fun discardFailedOriginal(expectedId: String? = pendingSend?.clientSendId) {
    if (disposed || !isActive || access?.valid() == false || _uiState.value.failedOriginal == null) return
    val pending = pendingSend ?: return
    if (pending.clientSendId == expectedId) {
      clearPendingSend()
      // An OpenUI answer never carried the composer's attachments.
      if (!pending.detached) onAttachmentsDiscarded?.invoke()
    }
  }

  /** Discards a separated unconfirmed send and immediately sends the current draft (B12). */
  fun discardFailedOriginalAndSend(expectedId: String? = pendingSend?.clientSendId) {
    if (disposed || !isActive || access?.valid() == false || _uiState.value.failedOriginal == null) return
    val pending = pendingSend ?: return
    if (pending.clientSendId != expectedId) return
    clearPendingSend()
    submit(null)
  }

  fun addQuote(quote: ConversationQuote) {
    if (disposed || !_uiState.value.canCompose) return
    var updatedQuotes: List<ConversationQuote>? = null
    _uiState.update { current ->
      if (current.quotes.size >= ConversationQuoteCodec.MAX_QUOTES) return@update current
      if (current.quotes.any { it.excerpt == quote.excerpt && it.sourceLabel == quote.sourceLabel }) return@update current
      val nextQuotes = current.quotes + quote
      updatedQuotes = nextQuotes
      current.copy(quotes = nextQuotes)
    }
    updatedQuotes?.let { nextQuotes ->
      memoryStore.saveDraftState(scope, ConversationDraftState(_uiState.value.draftDocument, nextQuotes))
      draftRevision = memoryStore.draftRevision(scope)
      _uiState.update { it.withSendBoundary() }
    }
  }

  fun removeQuote(id: String) {
    var updatedQuotes: List<ConversationQuote>? = null
    _uiState.update { current ->
      val nextQuotes = current.quotes.filterNot { it.id == id }
      if (nextQuotes.size == current.quotes.size) return@update current
      updatedQuotes = nextQuotes
      current.copy(quotes = nextQuotes)
    }
    updatedQuotes?.let { nextQuotes ->
      memoryStore.saveDraftState(scope, ConversationDraftState(_uiState.value.draftDocument, nextQuotes))
      draftRevision = memoryStore.draftRevision(scope)
      _uiState.update { it.withSendBoundary() }
    }
  }

  fun dismissTurnActionError() {
    _uiState.update { it.copy(turnActionError = null) }
  }

  fun requestClearHistory() {
    val state = _uiState.value
    if (disposed || !isActive || !state.canCompose || state.isClearingHistory || clearHistoryAction == null) return
    _uiState.update { it.copy(turnActionError = null, isConfirmingClearHistory = true) }
  }

  fun cancelClearHistory() {
    _uiState.update { it.copy(isConfirmingClearHistory = false) }
  }

  fun confirmClearHistory() {
    val state = _uiState.value
    val action = clearHistoryAction
    if (disposed || !isActive || !state.canCompose || state.isClearingHistory || action == null) {
      _uiState.update { it.copy(isConfirmingClearHistory = false) }
      return
    }
    val clearSlashDraft = state.draftText.trim() == "/clear"
    _uiState.update { it.copy(isConfirmingClearHistory = false, isClearingHistory = true, turnActionError = null) }
    turnActionJob?.cancel()
    turnActionJob = coroutineScope.launch {
      try {
        val raw = withContext(ioDispatcher) { action() }
        if (disposed || access?.valid() == false) return@launch
        if (clearSlashDraft) onDraftDocumentChanged(ReferenceDocument())
        memoryStore.saveDraftState(scope, ConversationDraftState(_uiState.value.draftDocument, emptyList()))
        draftRevision = memoryStore.draftRevision(scope)
        _uiState.update { it.copy(quotes = emptyList()).withSendBoundary() }
        onAttachmentsDiscarded?.invoke()
        val meta = ConversationJsonParser.parseActionResponse(raw)
        if (meta != null) applyActionMeta(meta)
        val boundary = meta?.clearedThrough
        if (boundary != null && boundary > _uiState.value.clearedThrough) {
          eventHub?.reportClearedBoundary(scope.commodoreId, boundary)
          applyStreamEvent(CommodoreStreamEvent.Cleared(scope.commodoreId, boundary))
        } else {
          syncLatestAndBackfill(resetError = false)
        }
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Exception) {
        if (disposed || denied(error)) return@launch
        _uiState.update { it.copy(turnActionError = strings.loadErrorMessage(error)) }
      } finally {
        _uiState.update { it.copy(isClearingHistory = false) }
      }
    }
  }

  fun stopTurn() {
    val state = _uiState.value
    val action = stopTurnAction ?: return
    if (disposed || !isActive || !state.canCompose || !state.isWorking || state.isStoppingTurn) return
    _uiState.update { it.copy(isStoppingTurn = true, turnActionError = null) }
    turnActionJob?.cancel()
    turnActionJob = coroutineScope.launch {
      try {
        val raw = withContext(ioDispatcher) { action() }
        if (disposed || access?.valid() == false) return@launch
        ConversationJsonParser.parseActionResponse(raw)?.let(::applyActionMeta)
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Exception) {
        if (disposed || denied(error)) return@launch
        _uiState.update { it.copy(turnActionError = strings.loadErrorMessage(error)) }
      } finally {
        _uiState.update { it.copy(isStoppingTurn = false) }
      }
    }
  }

  fun retryTurnNow() = performRetryAction(retryTurnAction)
  fun retryTurnNewSession() = performRetryAction(retryNewSessionAction)
  fun skipFailedMessage() = performRetryAction(skipFailedAction)

  private fun performRetryAction(action: ConversationTurnAction?) {
    val state = _uiState.value
    if (disposed || !isActive || !state.canCompose || state.isRetryingTurn || action == null) return
    _uiState.update { it.copy(isRetryingTurn = true, turnActionError = null) }
    turnActionJob?.cancel()
    turnActionJob = coroutineScope.launch {
      try {
        val raw = withContext(ioDispatcher) { action() }
        if (disposed || access?.valid() == false) return@launch
        ConversationJsonParser.parseActionResponse(raw)?.let(::applyActionMeta)
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Exception) {
        if (disposed || denied(error)) return@launch
        _uiState.update { it.copy(turnActionError = strings.loadErrorMessage(error)) }
      } finally {
        _uiState.update { it.copy(isRetryingTurn = false) }
      }
    }
  }

  private fun applyActionMeta(meta: ConversationJsonParser.ActionResponseMeta) {
    val phase = meta.runPhase ?: return
    _uiState.update {
      it.copy(
        runPhase = phase,
        runStep = if (phase == CommodoreRunPhase.TURN) (meta.runStep ?: it.runStep) else null,
        runReason = meta.runReason,
        runNextWakeAt = meta.nextWakeAt,
        runHasFailedMessage = meta.hasFailedMessage,
        liveReplies = if (phase == CommodoreRunPhase.TURN) it.liveReplies else emptyList(),
        midTurnFollowup = if (phase == CommodoreRunPhase.TURN) it.midTurnFollowup else null,
      )
    }
  }

  fun dismissSendError() = _uiState.update { it.copy(sendError = null) }

  /**
   * Sends a clicked OpenUI answer as the person's message (web `messageCommodore`) through the
   * composer's outbox, receipt, echo and failure handling. The record is detached: the draft,
   * quotes and attachments stay. One click sends once; the renderer bounds the length.
   */
  fun sendOpenUiReply(text: String) {
    val state = _uiState.value
    val body = text.trim()
    if (disposed || !isActive || body.isEmpty() || !state.canUseOpenUiActions || access?.valid() == false) return
    if (pendingSend != null) return
    val send = UnsettledSendRecord(
      clientSendId = UUID.randomUUID().toString(),
      rawDraft = body,
      draftRevision = DraftRevision(),
      composedText = body,
      detached = true,
    )
    startSend(send, confirmation = null, revision = send.draftRevision)
  }

  /**
   * Fills the composer with an OpenUI or host draft without sending (web `fillCommodoreComposerDraft`):
   * when [preserveExisting] is true and a draft already exists, appends on a new paragraph preserving
   * existing text and inline references; otherwise replaces text. Always schedules composer focus.
   */
  fun fillDraftFromOpenUi(text: String, preserveExisting: Boolean = false) {
    if (disposed || !isActive || !_uiState.value.canUseOpenUiActions || access?.valid() == false) return
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return
    val nextDoc = _uiState.value.draftDocument.fillDraft(trimmed, preserveExisting)
    onDraftDocumentChanged(nextDoc)
    _uiState.update { it.copy(draftSyncNonce = it.draftSyncNonce + 1L, composerFocusNonce = it.composerFocusNonce + 1L) }
  }

  /** Appends or fills a draft requested from outside the conversation (e.g. commodore detail) and focuses composer. */
  fun applyOwnerDraft(text: String, preserveExisting: Boolean = true) {
    if (disposed || !_uiState.value.canCompose) return
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return
    val nextDoc = _uiState.value.draftDocument.fillDraft(trimmed, preserveExisting)
    onDraftDocumentChanged(nextDoc)
    _uiState.update { it.copy(draftSyncNonce = it.draftSyncNonce + 1L, composerFocusNonce = it.composerFocusNonce + 1L) }
  }

  fun retryLoad() {
    if (!disposed && isActive) syncLatestAndBackfill(resetError = true)
  }

  fun loadOlder() {
    val state = _uiState.value
    if (disposed || !state.hasMore || state.isLoadingOlder || state.entries.isEmpty()) return
    val beforeSeq = state.entries.first().seq

    olderJob?.cancel()
    _uiState.update { it.copy(isLoadingOlder = true, loadError = null) }
    olderJob = coroutineScope.launch {
      try {
        val page = withContext(ioDispatcher) {
          val raw = transcriptFetcher(beforeSeq, DEFAULT_PAGE_LIMIT)
          ConversationJsonParser.parseTranscriptPage(raw, scope.commodoreId)
        }
        if (disposed || access?.valid() == false) return@launch
        if (page.clearedThrough <= _uiState.value.clearedThrough &&
          beforeSeq != _uiState.value.entries.firstOrNull()?.seq) {
          _uiState.update { it.copy(isLoadingOlder = false) }
          return@launch
        }
        applyOlderPage(page)
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Throwable) {
        if (disposed || denied(error)) return@launch
        _uiState.update { it.copy(isLoadingOlder = false, loadError = strings.loadErrorMessage(error)) }
      }
    }
  }

  fun cancelRetry(prompt: RetryPrompt) {
    _uiState.update { if (it.retryPrompt === prompt) it.copy(retryPrompt = null) else it }
  }

  fun confirmRetry(prompt: RetryPrompt) {
    if (_uiState.value.retryPrompt !== prompt) return
    cancelRetry(prompt)
    submit(prompt)
  }

  fun sendDraft() {
    val state = _uiState.value
    if (state.draftDocument.chips.isEmpty() && state.draftText.trim() == "/clear" && state.quotes.isEmpty() && clearHistoryAction != null) {
      requestClearHistory()
      return
    }
    submit(null)
  }

  private fun submit(confirmation: RetryPrompt?) {
    val state = _uiState.value
    if (disposed || !isActive || !state.canSendNow || access?.valid() == false) return
    val (serializedBody, outgoingReferences) = state.draftDocument.serializeCommodoreMessage()
    val composed = ConversationQuoteCodec.compose(serializedBody, state.quotes).trim()
    if (composed.isEmpty()) return
    if (draftRevision == null) {
      // Quote-only message: ensure store has a revision for the outbox boundary.
      memoryStore.saveDraftState(scope, ConversationDraftState(state.draftDocument, state.quotes))
      draftRevision = memoryStore.draftRevision(scope)
    }
    val revision = draftRevision ?: return
    if (memoryStore.draftRevision(scope) !== revision) return
    val previous = pendingSend
    if (previous != null && (previous.sendError == null || previous.draftRevision !== revision)) return
    if (confirmation != null) {
      if (!state.historyVerified || state.historyEpoch != confirmation.epoch || previous?.unconfirmed != true ||
        previous.clientSendId != confirmation.sendId) return
    } else if (previous?.unconfirmed == true) {
      if (state.historyVerified) _uiState.update {
        it.copy(retryPrompt = RetryPrompt(previous.clientSendId, it.historyEpoch))
      }
      return
    }
    val readableRaw = state.draftDocument.serialize { it.label }.ifBlank { composed }
    val send = UnsettledSendRecord(
      clientSendId = previous?.clientSendId ?: UUID.randomUUID().toString(),
      rawDraft = readableRaw,
      draftRevision = revision,
      composedText = previous?.composedText ?: composed,
      attachmentIds = previous?.attachmentIds.orEmpty(),
      references = previous?.references?.takeIf { it.isNotEmpty() } ?: outgoingReferences,
      unconfirmed = previous?.unconfirmed == true,
    )
    startSend(send, confirmation, revision)
  }

  /** The one send pipeline for the composer and OpenUI answers (iOS `startSend`). */
  private fun startSend(send: UnsettledSendRecord, confirmation: RetryPrompt?, revision: DraftRevision) {
    if (!memoryStore.startSend(scope, sessionKey, send)) return
    eventHub?.trackSend(memoryStore, scope, sessionKey)
    if (pendingSend !== send) return
    sending = send
    _uiState.update { it.withSendBoundary() }
    sendJob?.cancel()
    sendJob = coroutineScope.launch {
      try {
        val attachmentIds = if (send.detached || send.attachmentIds.isNotEmpty()) {
          send.attachmentIds
        } else if (prepareAttachments != null) {
          val prepared = prepareAttachments.invoke()
          if (disposed || access?.valid() == false || pendingSend !== send) return@launch
          send.attachmentIds = prepared
          prepared
        } else {
          emptyList()
        }
        val receipt = withContext(ioDispatcher) {
          // Delivery can race the dispatcher hop. Do not retry after an echo,
          // a new editor revision, or the loss of the verified foreground epoch.
          val latest = _uiState.value
          if (pendingSend !== send || access?.valid() == false || (confirmation != null &&
              (!latest.historyVerified || latest.historyEpoch != confirmation.epoch ||
                memoryStore.draftRevision(scope) !== revision))) return@withContext null
          val raw = when {
            referencedMessageSender != null -> referencedMessageSender.invoke(
              send.composedText,
              attachmentIds,
              send.references,
              send.clientSendId,
            )
            richMessageSender != null -> richMessageSender.invoke(send.composedText, attachmentIds, send.clientSendId)
            else -> messageSender(send.composedText, send.clientSendId)
          }
          ConversationJsonParser.parseMessageReceipt(raw, scope.commodoreId)
        }
        if (disposed || access?.valid() == false || pendingSend !== send) return@launch
        if (receipt == null) {
          send.sendError = strings.unconfirmedSend
          sending = null
          _uiState.update { it.withSendBoundary() }
          return@launch
        }
        if (receipt.seq <= _uiState.value.clearedThrough) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
        settleActiveSend(send, receipt)
        eventHub?.reportTranscriptChanged(scope.commodoreId, receipt.seq)
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Exception) {
        if (disposed || denied(error) || pendingSend !== send) return@launch
        val rejected = error is ConversationSendRejected || error is AttachmentValidationError
        send.unconfirmed = send.unconfirmed || !rejected
        send.sendError = if (send.unconfirmed) strings.unconfirmedSend else strings.sendErrorMessage(error)
        sending = null
        _uiState.update { it.withSendBoundary() }
      }
    }
  }

  fun dispose() {
    disposed = true
    detach?.invoke()
    hubDetach?.invoke(); hubDetach = null
    isActive = false
    // Cancellation of the view does not establish whether the server accepted it.
    sending?.takeIf { pendingSend === it }?.let {
      it.unconfirmed = true
      it.sendError = strings.unconfirmedSend
    }
    sending = null
    _uiState.update { it.withSendBoundary() }
    loadJob?.cancel(); loadJob = null
    retryJob?.cancel(); retryJob = null
    olderJob?.cancel(); olderJob = null
    sendJob?.cancel(); sendJob = null
    turnActionJob?.cancel(); turnActionJob = null
  }

  private fun settleActiveSend(send: UnsettledSendRecord, entry: TranscriptEntry.HumanMessage) {
    if (!memoryStore.confirmSend(scope, sessionKey, send.clientSendId)) return
    eventHub?.forgetSend(scope.commodoreId)
    sending = null
    if (!send.detached) onAttachmentsSent?.invoke()
    val shouldClearDraft = !send.detached && draftRevision === send.draftRevision && memoryStore.draftRevision(scope) == null
    if (shouldClearDraft) draftRevision = null
    var gapDetected = false
    _uiState.update { current ->
      val prevMax = current.entries.lastOrNull()?.seq
      val contiguous = !transcriptLoaded || prevMax == null || entry.seq <= prevMax + 1L
      if (!contiguous) gapDetected = true
      val merged = if (contiguous && isActive && current.historyVerified) {
        TranscriptMerger.merge(current.entries, listOf(entry), current.clearedThrough)
      } else current.entries
      val anchor = "c${entry.seq}"
      val followup = if (current.isWorking) {
        val preview = entry.text.replace('\n', ' ').trim().ifBlank { send.rawDraft.replace('\n', ' ').trim() }
        if (preview.isNotEmpty()) MidTurnFollowupStatus(entry.seq, preview, steered = false) else current.midTurnFollowup
      } else {
        current.midTurnFollowup
      }
      current.copy(
        entries = merged,
        draftDocument = if (shouldClearDraft) ReferenceDocument() else current.draftDocument,
        draftSyncNonce = if (shouldClearDraft) current.draftSyncNonce + 1L else current.draftSyncNonce,
        quotes = if (send.detached || !shouldClearDraft) current.quotes else emptyList(),
        midTurnFollowup = followup,
        recentSentAnchorKey = anchor,
        recentSentNonce = if (current.recentSentAnchorKey != anchor) current.recentSentNonce + 1L else current.recentSentNonce,
      ).withSendBoundary()
    }
    if (gapDetected) syncLatestAndBackfill(resetError = false)
  }

  private fun handleHubSignal(signal: HubSignal) {
    if (disposed || !isActive || access?.valid() == false) return
    when (signal) {
      HubSignal.Gap -> {
        loadJob?.cancel(); loadJob = null
        retryJob?.cancel(); retryJob = null
        syncPending = false
        readRetryCount = 0
        hideHistory()
      }
      HubSignal.Ready -> {
        readRetryCount = 0
        syncDelayMs = initialReconnectDelayMs
        _uiState.update { it.copy(liveReplies = emptyList()) }
        syncLatestAndBackfill(resetError = true)
      }
      is HubSignal.Event -> applyStreamEvent(signal.event)
      is HubSignal.Objective -> Unit
    }
  }

  private fun syncLatestAndBackfill(resetError: Boolean) {
    if (disposed || !isActive || _uiState.value.readOnly || access?.valid() == false) return
    retryJob?.cancel()
    if (resetError) _uiState.update { it.copy(loadError = null) }
    // An upgrade or gap needs a read started *after* that notification. Let the
    // current page render first instead of cancelling it on every notification.
    if (loadJob?.isActive == true) {
      syncPending = true
      return
    }
    syncPending = false
    loadJob = coroutineScope.launch {
      try {
        val current = _uiState.value
        val prevMax = current.entries.lastOrNull()?.seq
        val currentCleared = current.clearedThrough
        val liveAtStart = liveRevision
        val window = withContext(ioDispatcher) {
          val firstRaw = transcriptFetcher(null, DEFAULT_PAGE_LIMIT)
          val latestPage = ConversationJsonParser.parseTranscriptPage(firstRaw, scope.commodoreId)

          var entries = latestPage.entries
          var hasMore = latestPage.hasMore
          var cleared = latestPage.clearedThrough

          // If a gap exists between prior loaded entries and the latest page, backfill via `before`
          // so prior history is preserved without ever stitching across an unfilled gap.
          if (
            cleared <= currentCleared &&
            prevMax != null &&
            entries.isNotEmpty() &&
            entries.first().seq > prevMax + 1L
          ) {
            var pagesFetched = 0
            while (
              pagesFetched < MAX_BACKFILL_PAGES &&
              hasMore &&
              entries.isNotEmpty() &&
              entries.first().seq > prevMax + 1L
            ) {
              ensureActive()
              val beforeSeq = entries.first().seq
              val olderRaw = transcriptFetcher(beforeSeq, DEFAULT_PAGE_LIMIT)
              val olderPage = ConversationJsonParser.parseTranscriptPage(olderRaw, scope.commodoreId)
              pagesFetched += 1
              if (olderPage.clearedThrough > cleared) {
                cleared = olderPage.clearedThrough
                entries = entries.filter { it.seq > cleared }
                hasMore = false
                break
              }
              if (olderPage.entries.isEmpty()) {
                hasMore = false
                break
              }
              entries = TranscriptMerger.merge(olderPage.entries, entries, cleared)
              hasMore = olderPage.hasMore
            }
          }
          TranscriptPage(scope.commodoreId, entries, hasMore, cleared)
        }
        if (disposed || !isActive || access?.valid() == false) return@launch
        val fresh = _uiState.value
        val boundary = maxOf(fresh.clearedThrough, eventHub?.clearBoundary(scope.commodoreId) ?: 0L)
        if (window.clearedThrough < boundary) {
          // Retry only a read which raced a new clear, never spin on a stale server.
          if (boundary <= currentCleared) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
          applyStreamEvent(CommodoreStreamEvent.Cleared(scope.commodoreId, boundary))
          syncPending = true
          return@launch
        }
        // A response cannot roll back a confirmation received while it was in flight.
        val rows = if (fresh.entries === current.entries) window.entries else {
          val previous = current.entries.associateBy { it.seq }
          val changed = fresh.entries.filter { previous[it.seq] != it }.associateBy { it.seq }
          window.entries.map { changed[it.seq] ?: it }
        }
        val settlesLive = current.liveText.isNotEmpty() && liveAtStart == liveRevision &&
          rows.any { it.seq > (prevMax ?: currentCleared) && it.settlesLive() }
        applySyncedWindow(rows, window.hasMore, window.clearedThrough, settlesLive)
        syncDelayMs = initialReconnectDelayMs
        readRetryCount = 0
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (error: Exception) {
        if (disposed || !isActive || denied(error)) return@launch
        hideHistory()
        _uiState.update { it.copy(isInitialLoading = false, loadError = strings.loadErrorMessage(error)) }
        // Bounded read retry only while the shared event hub is READY (no infinite retry or gap spin).
        val retryable = error is java.io.IOException || (error is FleetException && error.code in setOf(
          FleetErrorCode.UNREACHABLE, FleetErrorCode.SERVER_BUSY, FleetErrorCode.TOO_MANY_ATTEMPTS,
        ))
        if (retryable && eventHub?.isReady == true && readRetryCount < MAX_READ_RETRIES) {
          readRetryCount += 1
          val waitMs = maxOf(syncDelayMs, ((error as? FleetException)?.retryAfterSeconds ?: 0) * 1000L)
          syncDelayMs = (syncDelayMs * 2).coerceAtMost(maxReconnectDelayMs)
          retryJob = coroutineScope.launch {
            delay(waitMs)
            retryJob = null
            if (!disposed && isActive && eventHub.isReady) {
              syncLatestAndBackfill(resetError = false)
            }
          }
        }
      } finally {
        if (loadJob === coroutineContext[Job]) {
          loadJob = null
          if (syncPending) syncLatestAndBackfill(resetError = false)
        }
      }
    }
  }

  private fun TranscriptEntry.settlesLive() = this is TranscriptEntry.CommodoreText ||
    this is TranscriptEntry.Result || this is TranscriptEntry.ErrorEntry || this is TranscriptEntry.Wake

  private fun applySyncedWindow(
    windowEntries: List<TranscriptEntry>,
    windowHasMore: Boolean,
    windowCleared: Long,
    settlesLive: Boolean = false,
  ) {
    val observedNewClear = windowCleared > _uiState.value.clearedThrough
    if (observedNewClear) {
      clearPendingSend()
    }
    transcriptLoaded = true
    _uiState.update { current ->
      val cleared = windowCleared > current.clearedThrough
      val effectiveCleared = maxOf(current.clearedThrough, windowCleared)
      val prevMax = current.entries.lastOrNull()?.seq
      val windowMin = windowEntries.firstOrNull()?.seq
      val windowMax = windowEntries.lastOrNull()?.seq ?: -1L
      val stillGapped = !cleared && prevMax != null && windowMin != null && windowMin > prevMax + 1L

      val merged = if (cleared || stillGapped) {
        // Never stitch across an unfilled gap; keep only the contiguous latest window + contiguous tail.
        val contiguousTail = collectContiguousTail(current.entries, maxOf(windowMax, effectiveCleared), effectiveCleared)
        TranscriptMerger.merge(windowEntries, contiguousTail, effectiveCleared)
      } else {
        TranscriptMerger.merge(current.entries, windowEntries, effectiveCleared)
      }
      val keptOlder = !cleared && !stillGapped &&
        current.entries.firstOrNull()?.seq?.let { windowMin == null || it < windowMin } == true
      val inferredRun = if (current.runPhase == CommodoreRunPhase.UNKNOWN) inferRunFromEntries(merged) else null
      current.copy(
        entries = merged,
        hasMore = if (keptOlder) current.hasMore else windowHasMore,
        clearedThrough = effectiveCleared,
        liveReplies = if (cleared || settlesLive) emptyList() else current.liveReplies,
        runPhase = inferredRun?.first ?: current.runPhase,
        runStep = if ((inferredRun?.first ?: current.runPhase) == CommodoreRunPhase.TURN) current.runStep else null,
        runReason = inferredRun?.second ?: current.runReason,
        runNextWakeAt = inferredRun?.third ?: current.runNextWakeAt,
        midTurnFollowup = if (cleared || (inferredRun?.first ?: current.runPhase) != CommodoreRunPhase.TURN) null else current.midTurnFollowup,
        historyVerified = true,
        isInitialLoading = false,
        loadError = null,
      ).withSendBoundary()
    }
    if (observedNewClear) {
      eventHub?.reportClearedBoundary(scope.commodoreId, windowCleared)
    }
  }

  private fun inferRunFromEntries(entries: List<TranscriptEntry>): Triple<CommodoreRunPhase, String?, Long?>? {
    for (entry in entries.asReversed()) {
      when (entry) {
        is TranscriptEntry.ErrorEntry -> {
          val phase = if (entry.retryAt != null) CommodoreRunPhase.RETRYING else CommodoreRunPhase.ERROR
          return Triple(phase, entry.code, entry.retryAt)
        }
        is TranscriptEntry.Result -> {
          return if (entry.outcome == "error") {
            Triple(CommodoreRunPhase.ERROR, entry.error ?: entry.detail, null)
          } else {
            Triple(CommodoreRunPhase.IDLE, null, null)
          }
        }
        is TranscriptEntry.Wake -> return Triple(CommodoreRunPhase.TURN, null, null)
        is TranscriptEntry.Session -> return Triple(CommodoreRunPhase.IDLE, null, null)
        else -> continue
      }
    }
    return null
  }

  private fun collectContiguousTail(
    existing: List<TranscriptEntry>,
    windowMax: Long,
    clearedThrough: Long,
  ): List<TranscriptEntry> {
    if (windowMax < 0L) return emptyList()
    val tail = ArrayList<TranscriptEntry>()
    var expected = windowMax + 1L
    for (entry in existing) {
      if (entry.seq <= windowMax || entry.seq <= clearedThrough) continue
      if (entry.seq == expected) {
        tail.add(entry)
        expected += 1L
      } else {
        break
      }
    }
    return tail
  }

  private fun applyOlderPage(page: TranscriptPage) {
    if (page.clearedThrough > _uiState.value.clearedThrough) {
      _uiState.update { it.copy(isLoadingOlder = false) }
      eventHub?.reportClearedBoundary(scope.commodoreId, page.clearedThrough)
      applyStreamEvent(CommodoreStreamEvent.Cleared(scope.commodoreId, page.clearedThrough))
      syncLatestAndBackfill(resetError = false)
      return
    }
    _uiState.update { current ->
      if (page.clearedThrough < current.clearedThrough) return@update current.copy(isLoadingOlder = false)
      current.copy(
        entries = TranscriptMerger.merge(page.entries, current.entries, current.clearedThrough),
        hasMore = page.hasMore,
        isLoadingOlder = false,
        loadError = null,
      )
    }
  }

  private fun applyStreamEvent(event: CommodoreStreamEvent) {
    var gapDetected = false
    if (event is CommodoreStreamEvent.LiveTextDelta) liveRevision++
    when (event) {
      is CommodoreStreamEvent.TranscriptAppended -> {
        val entry = event.entry
        if (entry.seq <= _uiState.value.clearedThrough) return
        val matchingSend = pendingSend?.takeIf {
          it.clientSendId == event.clientSendId
        }
        if (matchingSend != null && entry is TranscriptEntry.HumanMessage) {
          settleActiveSend(matchingSend, entry)
          if (_uiState.value.historyVerified) return
        }
        _uiState.update { current ->
          if (entry.seq <= current.clearedThrough) return@update current
          val prevMax = current.entries.lastOrNull()?.seq
          if (transcriptLoaded && prevMax != null && entry.seq > prevMax + 1L) {
            gapDetected = true
            return@update current // Wait for backfill rather than stitching across a gap.
          }
          if (prevMax != null && entry.seq <= prevMax && entry in current.entries) return@update current
          val settlesLive = (prevMax == null || entry.seq > prevMax) && entry.settlesLive()
          val nextPhase = when (entry) {
            is TranscriptEntry.Wake -> CommodoreRunPhase.TURN
            is TranscriptEntry.Result -> if (entry.outcome == "error") CommodoreRunPhase.ERROR else CommodoreRunPhase.IDLE
            is TranscriptEntry.ErrorEntry -> CommodoreRunPhase.ERROR
            else -> current.runPhase
          }
          val nextFollowup = when {
            nextPhase != CommodoreRunPhase.TURN -> null
            entry is TranscriptEntry.DeliveryMarker && entry.kind == "delivered" &&
              current.midTurnFollowup != null && current.midTurnFollowup.seq in entry.seqs ->
              current.midTurnFollowup.copy(steered = true)
            else -> current.midTurnFollowup
          }
          current.copy(
            entries = TranscriptMerger.merge(current.entries, listOf(entry), current.clearedThrough),
            liveReplies = if (settlesLive) emptyList() else current.liveReplies,
            runPhase = nextPhase,
            runStep = if (nextPhase == CommodoreRunPhase.TURN) current.runStep else null,
            midTurnFollowup = nextFollowup,
          )
        }
        if (gapDetected) syncLatestAndBackfill(resetError = false)
      }
      is CommodoreStreamEvent.LiveTextDelta -> _uiState.update { current ->
        val existing = current.liveReplies
        val last = existing.lastOrNull()
        val updated = if (last != null && last.streamKey == event.streamKey) {
          val mergedText = (last.text + event.text).take(MAX_LIVE_CHARS)
          val mergedObjectives = event.reportObjectives.ifEmpty { last.reportObjectives }
          existing.dropLast(1) + last.copy(text = mergedText, reportObjectives = mergedObjectives)
        } else {
          existing + event.copy(text = event.text.take(MAX_LIVE_CHARS))
        }
        current.copy(
          liveReplies = updated,
          runPhase = CommodoreRunPhase.TURN,
          runStep = current.runStep ?: "text",
        )
      }
      is CommodoreStreamEvent.LiveToolStart -> _uiState.update { it.copy(runPhase = CommodoreRunPhase.TURN) }
      is CommodoreStreamEvent.Cleared -> {
        if (event.clearedThrough > _uiState.value.clearedThrough) {
          clearPendingSend()
        }
        _uiState.update { current ->
          if (event.clearedThrough <= current.clearedThrough) return@update current
          current.copy(
            entries = current.entries.filter { it.seq > event.clearedThrough },
            clearedThrough = event.clearedThrough,
            hasMore = false,
            liveReplies = emptyList(),
            midTurnFollowup = null,
          ).withSendBoundary()
        }
      }
      is CommodoreStreamEvent.RunChanged -> _uiState.update {
        it.copy(
          runPhase = event.phase,
          runStep = if (event.phase == CommodoreRunPhase.TURN) event.step else null,
          runReason = event.reason,
          runNextWakeAt = event.nextWakeAt,
          runHasFailedMessage = event.hasFailedMessage,
          liveReplies = if (event.phase == CommodoreRunPhase.TURN) it.liveReplies else emptyList(),
          midTurnFollowup = if (event.phase == CommodoreRunPhase.TURN) it.midTurnFollowup else null,
        )
      }
      is CommodoreStreamEvent.StateUpdated -> {
        val cleared = event.clearedThrough
        if (event.change == "clear" && cleared == null) {
          clearPendingSend()
          handleHubSignal(HubSignal.Gap)
          syncLatestAndBackfill(resetError = false)
        } else if (cleared != null && cleared > _uiState.value.clearedThrough) {
          applyStreamEvent(CommodoreStreamEvent.Cleared(event.commodoreId, cleared))
        }
        event.alias?.let { alias ->
          _uiState.update { it.copy(commodoreDisplayName = alias) }
        }
      }
      is CommodoreStreamEvent.Removing, is CommodoreStreamEvent.Removed -> revoke(removed = true)
    }
  }

  companion object {
    const val DEFAULT_PAGE_LIMIT = 60
    const val MAX_BACKFILL_PAGES = 4
    private const val MAX_READ_RETRIES = 3
    private const val MAX_LIVE_CHARS = 64_000
    private const val INITIAL_RECONNECT_MS = 1_000L
    private const val MAX_RECONNECT_MS = 15_000L
  }
}
