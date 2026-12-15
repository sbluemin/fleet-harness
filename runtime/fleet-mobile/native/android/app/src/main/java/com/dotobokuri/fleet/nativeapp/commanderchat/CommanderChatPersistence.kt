package com.dotobokuri.fleet.nativeapp.commanderchat

import java.util.concurrent.ConcurrentHashMap

/**
 * Process-scoped in-memory store keyed by [CommanderChatScopeKey]
 * Survives Fold/split/rotation Activity recreation only within the same login.
 * A new login must not inherit a draft or an armed broadcast, even on the same account.
 */
class CommanderChatMemoryStore {
  private val drafts = ConcurrentHashMap<CommanderChatScopeKey, String>()
  private val recipients = ConcurrentHashMap<CommanderChatScopeKey, CommanderSendTarget>()
  private val anchors = ConcurrentHashMap<CommanderChatScopeKey, CommanderReadingAnchor>()

  fun loadDraft(scope: CommanderChatScopeKey): String = drafts[scope].orEmpty()

  fun saveDraft(scope: CommanderChatScopeKey, text: String) {
    if (text.isEmpty()) drafts.remove(scope) else drafts[scope] = text
  }

  fun loadRecipient(
    scope: CommanderChatScopeKey,
    defaultTarget: CommanderSendTarget = defaultRecipientFor(scope),
  ): CommanderSendTarget = recipients[scope] ?: defaultTarget

  fun saveRecipient(scope: CommanderChatScopeKey, target: CommanderSendTarget) {
    recipients[scope] = target
  }

  fun loadReadingAnchor(scope: CommanderChatScopeKey): CommanderReadingAnchor =
    anchors[scope] ?: CommanderReadingAnchor.Bottom

  fun saveReadingAnchor(scope: CommanderChatScopeKey, anchor: CommanderReadingAnchor) {
    val normalized = if (anchor.pinnedToBottom || anchor.anchorKey == null) {
      CommanderReadingAnchor.Bottom
    } else {
      // A partly visible row and one inset below the viewport have opposite signs.
      anchor.copy(offsetDp = anchor.offsetDp.takeIf { it.isFinite() } ?: 0f)
    }
    anchors[scope] = normalized
  }

  fun clearAll() {
    drafts.clear()
    recipients.clear()
    anchors.clear()
  }

  companion object {
    val shared = CommanderChatMemoryStore()

    fun defaultRecipientFor(scope: CommanderChatScopeKey): CommanderSendTarget =
      when (scope.screenKind) {
        CommanderChatScreenKind.GROUP -> CommanderSendTarget.Commander
        CommanderChatScreenKind.MEMBER_LEDGER -> {
          val target = scope.targetId
          if (target == null || target == scope.rootObjectiveId) {
            CommanderSendTarget.Commander
          } else {
            CommanderSendTarget.Member(target)
          }
        }
      }
  }
}
