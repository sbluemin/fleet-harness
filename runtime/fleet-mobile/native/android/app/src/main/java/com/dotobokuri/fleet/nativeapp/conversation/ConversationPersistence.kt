package com.dotobokuri.fleet.nativeapp.conversation

import java.util.concurrent.ConcurrentHashMap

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

internal class UnsettledSendRecord(
  val clientSendId: String,
  val rawDraft: String,
  val draftRevision: DraftRevision,
  val composedText: String = rawDraft,
  var attachmentIds: List<String> = emptyList(),
  var sendError: String? = null,
  // A refusal of a later attempt cannot resolve a previous ambiguous send.
  var unconfirmed: Boolean = false,
  /**
   * An OpenUI answer sent beside the composer. It owns its own revision, so its receipt never
   * clears the draft, and it carries none of the composer's quotes or attachments.
   */
  val detached: Boolean = false,
  /** The surface that sent it: a log send settles as a new message, not a jump of the conversation. */
  val origin: ConversationSendOrigin = ConversationSendOrigin.CONVERSATION,
)

/**
 * Process-scoped in-memory store keyed directly by [ConversationScopeKey] (excluding sessionKey)
 * for drafts and reading anchors, and by ([ConversationScopeKey], sessionKey) for unsettled sends
 * so an unsettled original never leaks across logins.
 * Survives Fold/density Activity recreation without plaintext disk writes
 * or putting large draft text into Activity state Bundles.
 */
internal class ConversationMemoryStore {
  private data class SessionScopeKey(val scope: ConversationScopeKey, val sessionKey: String)

  private class Draft(val text: String, val revision: DraftRevision = DraftRevision())
  private val drafts = ConcurrentHashMap<ConversationScopeKey, Draft>()
  private val anchors = ConcurrentHashMap<ConversationScopeKey, ReadingAnchor>()
  private val unsettledSends = ConcurrentHashMap<SessionScopeKey, UnsettledSendRecord>()

  fun loadDraft(scope: ConversationScopeKey): String = drafts[scope]?.text.orEmpty()
  fun draftRevision(scope: ConversationScopeKey): DraftRevision? = drafts[scope]?.revision

  fun saveDraft(scope: ConversationScopeKey, text: String) {
    if (text.isEmpty()) drafts.remove(scope) else drafts[scope] = Draft(text)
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
  }

  companion object {
    val shared = ConversationMemoryStore()
  }
}
