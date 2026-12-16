package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle

/** Which surface may edit and send the commodore's one composer. */
internal enum class ConversationComposerOwner(val sendOrigin: ConversationSendOrigin) {
  CONVERSATION(ConversationSendOrigin.CONVERSATION),
  LOG(ConversationSendOrigin.LOG),
}

/**
 * The conversation's composer — its controller (draft, outbox, receipt, failure and retry), attachments
 * and the text field's value — lent to the commodore log (6272638ac: the phone log sent from its own
 * dock into the same transcript). There is one controller and one field value, so a draft, a pending or
 * failed send and its attachments are the same wherever they are shown. Only the [owner] edits: while
 * the log holds the composer, the conversation's field is locked, so a fold's split panes can never
 * edit the draft twice. The conversation's list, scroll and reading anchor stay its own.
 */
internal class ConversationComposerLink(
  val controller: ConversationController,
  val attachmentState: AttachmentComposerState,
  val session: ConsoleSessionHandle,
  val scope: ConversationScopeKey,
  initialDraft: String,
) {
  var textFieldValue by mutableStateOf(TextFieldValue(initialDraft, TextRange(initialDraft.length)))
  var owner by mutableStateOf(ConversationComposerOwner.CONVERSATION)
    private set

  /** Whether the conversation's verified history (and so its send prompts) is on screen. Set by the conversation. */
  var showHistory by mutableStateOf(false)
  internal var accent by mutableStateOf<ConversationAccent?>(null)

  /** The conversation's own checks before a retried send (login, lifecycle, untouched draft). */
  var canConfirmRetry: () -> Boolean = { false }

  fun edit(next: TextFieldValue) {
    textFieldValue = next
    controller.onDraftChanged(next.text)
  }

  fun replaceDraft(text: String) {
    textFieldValue = TextFieldValue(text, TextRange(text.length))
  }

  /** The log takes the composer while its dock is shown and hands it back when it leaves. */
  fun lendToLog(): () -> Unit {
    owner = ConversationComposerOwner.LOG
    return { if (owner == ConversationComposerOwner.LOG) owner = ConversationComposerOwner.CONVERSATION }
  }

  fun isFor(session: ConsoleSessionHandle, commodoreId: String): Boolean =
    this.session === session && session.isValid && scope.commodoreId == commodoreId &&
      controller.sessionKey == session.sessionKey
}

/**
 * Holds the composer of the conversation shown in one pane, so the commodore detail's log, opened from
 * that pane's header, reaches the same composer. The conversation registers and unregisters itself.
 */
internal class ConversationComposerBridge {
  var link by mutableStateOf<ConversationComposerLink?>(null)
    private set

  fun register(link: ConversationComposerLink): () -> Unit {
    this.link = link
    return { if (this.link === link) this.link = null }
  }
}

internal val LocalConversationComposerBridge = compositionLocalOf<ConversationComposerBridge?> { null }
