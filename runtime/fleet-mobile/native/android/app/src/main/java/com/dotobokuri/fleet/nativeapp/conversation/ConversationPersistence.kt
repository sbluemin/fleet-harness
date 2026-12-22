package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentLimits
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

internal class ConversationAccess(
  val valid: () -> Boolean,
  val observeInvalidation: (() -> Unit) -> (() -> Unit),
)

data class ReadingAnchor(
  val anchorKey: String?,
  val offsetDp: Float,
  val pinnedToBottom: Boolean,
) {
  companion object {
    val Bottom = ReadingAnchor(anchorKey = null, offsetDp = 0f, pinnedToBottom = true)
  }
}

/** The draft generation distinguishes a new edit even when its text is identical. */
internal class DraftRevision

internal data class ConversationDraftState(
  val document: ReferenceDocument = ReferenceDocument(),
  val quotes: List<ConversationQuote> = emptyList(),
) {
  val isEmpty: Boolean
    get() = document.value.text.isEmpty() && document.chips.isEmpty() && quotes.isEmpty()
}

internal class UnsettledSendRecord(
  val clientSendId: String,
  val rawDraft: String,
  val draftRevision: DraftRevision,
  val composedText: String = rawDraft,
  var attachmentIds: List<String> = emptyList(),
  val localImageIds: List<String> = emptyList(),
  val references: List<CommodoreOutgoingReference> = emptyList(),
  var sendError: String? = null,
  // A refusal of a later attempt cannot resolve a previous ambiguous send.
  var unconfirmed: Boolean = false,
  /**
   * An OpenUI answer sent beside the composer. It owns its own revision, so its receipt never
   * clears the draft, and it carries none of the composer's quotes or attachments.
   */
  val detached: Boolean = false,
)

/**
 * Process-scoped in-memory store keyed directly by [ConversationScopeKey] (excluding sessionKey)
 * for structured drafts (text + references + selection + quotes) and reading anchors, and by
 * ([ConversationScopeKey], sessionKey) for unsettled sends and session-bound draft attachments
 * so nothing leaks across logins.
 * Survives Commodore/tab switches and Fold/density Activity recreation without plaintext disk
 * writes or putting large draft text into Activity state Bundles.
 */
internal class ConversationMemoryStore {
  private data class SessionScopeKey(val scope: ConversationScopeKey, val sessionKey: String)

  private class Draft(val state: ConversationDraftState, val revision: DraftRevision = DraftRevision())
  private val drafts = ConcurrentHashMap<ConversationScopeKey, Draft>()
  private val anchors = ConcurrentHashMap<ConversationScopeKey, ReadingAnchor>()
  private val unsettledSends = ConcurrentHashMap<SessionScopeKey, UnsettledSendRecord>()
  private val attachments = ConcurrentHashMap<SessionScopeKey, AttachmentComposerState>()
  private val attachmentScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

  fun loadDraftState(scope: ConversationScopeKey): ConversationDraftState =
    drafts[scope]?.state ?: ConversationDraftState()

  fun loadDraft(scope: ConversationScopeKey): String = drafts[scope]?.state?.document?.value?.text.orEmpty()
  fun draftRevision(scope: ConversationScopeKey): DraftRevision? = drafts[scope]?.revision

  fun saveDraftState(scope: ConversationScopeKey, state: ConversationDraftState) {
    if (state.isEmpty) drafts.remove(scope) else drafts[scope] = Draft(state)
  }

  /** Updates cursor/selection without changing [DraftRevision], so caret movement never separates an unsettled send. */
  fun updateDraftSelection(scope: ConversationScopeKey, document: ReferenceDocument) {
    val existing = drafts[scope] ?: return
    if (existing.state.document.value.text == document.value.text && existing.state.document.chips == document.chips) {
      drafts[scope] = Draft(existing.state.copy(document = document), existing.revision)
    }
  }

  fun saveDraft(scope: ConversationScopeKey, text: String) {
    val existingQuotes = drafts[scope]?.state?.quotes.orEmpty()
    val nextState = ConversationDraftState(
      document = ReferenceDocument.fromPlainText(text),
      quotes = existingQuotes,
    )
    saveDraftState(scope, nextState)
  }

  fun attachmentState(
    scope: ConversationScopeKey,
    sessionKey: String,
    transport: AttachmentTransport,
    strings: AttachmentStrings,
  ): AttachmentComposerState {
    val key = SessionScopeKey(scope, sessionKey)
    val state = attachments.computeIfAbsent(key) {
      AttachmentComposerState(
        scope = attachmentScope,
        limits = AttachmentLimits.Default,
        uploadOnAdd = false,
        transport = transport,
        strings = strings,
      )
    }
    state.setTransport(transport)
    return state
  }

  fun loadReadingAnchor(scope: ConversationScopeKey): ReadingAnchor =
    anchors[scope] ?: ReadingAnchor.Bottom

  fun saveReadingAnchor(scope: ConversationScopeKey, anchor: ReadingAnchor) {
    val normalized = if (anchor.pinnedToBottom || anchor.anchorKey == null) {
      ReadingAnchor.Bottom
    } else {
      anchor.copy(offsetDp = anchor.offsetDp.coerceAtLeast(0f))
    }
    anchors[scope] = normalized
  }

  fun loadUnsettledSend(scope: ConversationScopeKey, sessionKey: String): UnsettledSendRecord? =
    unsettledSends[SessionScopeKey(scope, sessionKey)]

  fun startSend(scope: ConversationScopeKey, sessionKey: String, send: UnsettledSendRecord): Boolean {
    val key = SessionScopeKey(scope, sessionKey)
    val old = unsettledSends.putIfAbsent(key, send) ?: return true
    return old.sendError != null && old.clientSendId == send.clientSendId && unsettledSends.replace(key, old, send)
  }

  fun forgetSend(scope: ConversationScopeKey, sessionKey: String) {
    unsettledSends.remove(SessionScopeKey(scope, sessionKey))
  }

  fun confirmSend(scope: ConversationScopeKey, sessionKey: String, id: String): Boolean {
    val key = SessionScopeKey(scope, sessionKey)
    val pending = unsettledSends[key] ?: return false
    if (pending.clientSendId != id || !unsettledSends.remove(key, pending)) return false
    val draft = drafts[scope]
    if (draft != null && draft.revision === pending.draftRevision) drafts.remove(scope, draft)
    return true
  }

  fun clearSession(sessionKey: String) {
    unsettledSends.keys.removeIf { it.sessionKey == sessionKey }
    val removed = attachments.keys.filter { it.sessionKey == sessionKey }
    for (key in removed) {
      attachments.remove(key)?.discardAll()
    }
  }

  companion object {
    val shared = ConversationMemoryStore()
  }
}
