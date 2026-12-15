package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem

/**
 * Screen-level isolation axis for objective commander chat state.
 * Root group conversation and individual member ledgers keep separate drafts,
 * recipients, and reading anchors so switching members never mutates the root draft.
 */
enum class CommanderChatScreenKind {
  GROUP,
  MEMBER_LEDGER,
}

/**
 * Isolation key for drafts, recipients, and reading anchors:
 * `(consoleId, accountKey, sessionKey, screenKind, rootObjectiveId, targetId?)`.
 * Never collapses to `commodoreId`, roster epoch, or bare `c{seq}`.
 */
data class CommanderChatScopeKey(
  val consoleId: String,
  val accountKey: String,
  val sessionKey: String,
  val screenKind: CommanderChatScreenKind,
  val rootObjectiveId: String,
  val targetId: String? = null,
) {
  init {
    require(consoleId.isNotBlank()) { "consoleId must not be blank" }
    require(accountKey.isNotBlank()) { "accountKey must not be blank" }
    require(sessionKey.isNotBlank()) { "sessionKey must not be blank" }
    require(rootObjectiveId.isNotBlank()) { "rootObjectiveId must not be blank" }
    if (screenKind == CommanderChatScreenKind.MEMBER_LEDGER) {
      require(!targetId.isNullOrBlank()) { "targetId is required for MEMBER_LEDGER scope" }
    } else {
      require(targetId == null) { "targetId must be null for GROUP scope" }
    }
  }
}

enum class CommanderSpeakerKind {
  HUMAN,
  COMMANDER,
  MEMBER,
  COMMODORE,
  OBJECTIVE_RECORD,
}

data class CommanderSpeakerMark(
  val number: Int,
  val toneIndex: Int,
)

data class CommanderSpeaker(
  val kind: CommanderSpeakerKind,
  val name: String,
  val objectiveId: String? = null,
  val commodoreId: String? = null,
  val mark: CommanderSpeakerMark? = null,
)

enum class CommanderParticipantLifecycle {
  LIVE,
  DORMANT,
  UNKNOWN,
}

enum class CommanderParticipantActivity {
  RUNNING,
  BACKGROUND,
  AWAITING,
  IDLE,
  ENDED,
  UNKNOWN,
}

/**
 * Snapshot of one row from `GET /api/v1/agent/sessions`.
 * Lifecycle/activity derivation matches `runtime/fleet-protocol/features/objectives/shared/records/activity.ts`.
 */
data class AgentSessionSnapshot(
  val sessionId: String,
  val status: String,
  val turnState: String,
  val chatActive: Boolean,
  val modelActivity: String? = null,
  val attentionPending: Boolean = false,
  val backgroundPending: Boolean = false,
  val generation: String? = null,
  val resumeAvailable: Boolean = false,
  val step: String? = null,
  val stepDetail: String? = null,
) {
  fun toLifecycle(): CommanderParticipantLifecycle = when {
    chatActive -> CommanderParticipantLifecycle.LIVE
    status == "dormant" -> CommanderParticipantLifecycle.DORMANT
    else -> CommanderParticipantLifecycle.UNKNOWN
  }

  fun toActivity(): CommanderParticipantActivity {
    return when (toLifecycle()) {
      CommanderParticipantLifecycle.DORMANT -> CommanderParticipantActivity.ENDED
      CommanderParticipantLifecycle.UNKNOWN -> CommanderParticipantActivity.UNKNOWN
      CommanderParticipantLifecycle.LIVE -> when {
        attentionPending -> CommanderParticipantActivity.AWAITING
        turnState == "ended" && backgroundPending -> CommanderParticipantActivity.BACKGROUND
        modelActivity == "working" -> CommanderParticipantActivity.RUNNING
        modelActivity == "not-working" -> {
          if (backgroundPending) CommanderParticipantActivity.BACKGROUND else CommanderParticipantActivity.IDLE
        }
        turnState == "running" -> CommanderParticipantActivity.RUNNING
        backgroundPending -> CommanderParticipantActivity.BACKGROUND
        else -> CommanderParticipantActivity.IDLE
      }
    }
  }
}

data class CommanderParticipantState(
  val speaker: CommanderSpeaker,
  val lifecycle: CommanderParticipantLifecycle,
  val activity: CommanderParticipantActivity,
  val chatActive: Boolean,
  val failed: Boolean,
  val generation: String? = null,
  val openTurnId: String? = null,
  val isHistorical: Boolean = false,
  val isReadable: Boolean = false,
  val isLoading: Boolean = false,
  val truncated: Boolean = false,
)

enum class CommanderMessageVia {
  START,
  PLAN,
  STEER,
}

enum class CommanderDelegationVia {
  CONSULT,
  CONSULT_REPLY,
  SENT,
}

sealed interface CommanderChatAttachment {
  data class Image(val id: String) : CommanderChatAttachment
  data object Lapsed : CommanderChatAttachment
  data class Reference(val value: String) : CommanderChatAttachment
  data class Quote(val text: String, val label: String? = null) : CommanderChatAttachment
}

data class CommanderDecisionAnswerItem(
  val header: String?,
  val question: String,
  val answer: String,
  val declined: Boolean = false,
)

/**
 * Unified timeline entry shared by the root group view and per-participant ledger view.
 * IDs are always participant-scoped (`message:<objectiveId>:<seq>`, `delegation:<objectiveId>:<toolId>`,
 * `human:<humanId>`, `board:<rootId>:<actionId>`, etc.) so identical sequence numbers across
 * participants never collide.
 */
enum class CommanderPluginNoticeKind {
  GENERIC,
  MEMBER_TURN_FAILED,
  MEMBER_TURN_UNREPORTED,
}

sealed interface CommanderTimelineEntry {
  val id: String
  val at: Long?
  val sourceObjectiveId: String?

  data class Message(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val seq: Double? = null,
    val speaker: CommanderSpeaker,
    val recipient: CommanderSpeaker? = null,
    val text: String,
    val isMarkdown: Boolean = false,
    val isStreaming: Boolean = false,
    val isPending: Boolean = false,
    val isCopied: Boolean = false,
    val via: CommanderMessageVia? = null,
    val humanId: String? = null,
    val attachments: List<CommanderChatAttachment> = emptyList(),
    val turnId: String? = null,
  ) : CommanderTimelineEntry

  data class Delegation(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String?,
    val sender: CommanderSpeaker,
    val recipients: List<CommanderSpeaker>,
    val text: String,
    val result: String = "",
    val ok: Boolean? = null,
    val via: CommanderDelegationVia? = null,
    val noAdvice: Boolean = false,
    val turnId: String? = null,
  ) : CommanderTimelineEntry

  data class BoardAction(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val speaker: CommanderSpeaker,
    val actionKind: String,
    val text: String,
    val voicedAs: CommanderMessageVia? = null,
  ) : CommanderTimelineEntry

  data class DecisionAnswer(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val answers: List<CommanderDecisionAnswerItem>,
  ) : CommanderTimelineEntry

  data class MembershipChange(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val speaker: CommanderSpeaker,
    val joined: Boolean,
  ) : CommanderTimelineEntry

  data class PluginNotice(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val pluginId: String,
    val recipient: CommanderSpeaker,
    val text: String,
    val isMarkdown: Boolean = false,
    val attachments: List<CommanderChatAttachment> = emptyList(),
    val noticeKind: CommanderPluginNoticeKind = CommanderPluginNoticeKind.GENERIC,
    val memberRole: String? = null,
    val consecutiveFailures: Int? = null,
  ) : CommanderTimelineEntry

  data class SessionError(
    override val id: String,
    override val at: Long?,
    override val sourceObjectiveId: String,
    val speaker: CommanderSpeaker,
    val code: String,
    val durationMs: Long? = null,
    val turnId: String? = null,
  ) : CommanderTimelineEntry
}

sealed interface CommanderTimelineFilter {
  data object All : CommanderTimelineFilter
  data class Participant(val objectiveId: String) : CommanderTimelineFilter
}

enum class CommanderMissionVisualState {
  DONE,
  UNPLACED,
  READY,
  BLOCKED,
  RUNNING,
  AWAITING,
  ERROR,
}

enum class CommanderCliFailure {
  MISSING,
  SIGNED_OUT,
}

enum class CommanderSendAvailability {
  AVAILABLE,
  READ_ONLY,
  REVOKED,
  OFFLINE,
  SESSIONS_UNVERIFIED,
  APPROVAL_PENDING,
  SESSION_NOT_STARTED,
  OBJECTIVE_INACTIVE,
  TARGET_DORMANT,
  TARGET_INACTIVE,
  NO_LIVE_TARGETS,
  UNKNOWN_MEMBER,
  COMMODORE_OWNER_MISMATCH,
}

/**
 * Explicit send target. `ExplicitCommodore` is the only target allowed to hit
 * `POST /api/v1/commodore/message`, and only for the objective's own commodoreId.
 */
sealed interface CommanderSendTarget {
  data object Commander : CommanderSendTarget
  data class Member(val memberId: String) : CommanderSendTarget
  data object All : CommanderSendTarget
  data class ExplicitCommodore(val commodoreId: String) : CommanderSendTarget
}

enum class CommanderTargetOutcome {
  SENT,
  STOPPED,
  SKIPPED,
  FAILED,
}

data class CommanderTargetWriteResult(
  val targetId: String,
  val outcome: CommanderTargetOutcome,
  val reason: String? = null,
)

data class CommanderSendWireResult(
  val targets: List<CommanderTargetWriteResult>,
  val humanId: String? = null,
  val commanderNotified: Boolean? = null,
)

data class CommanderSendResult(
  val clientSendId: String,
  val target: CommanderSendTarget,
  val targets: List<CommanderTargetWriteResult>,
  val humanId: String? = null,
  val commanderNotified: Boolean? = null,
  val errorCode: String? = null,
) {
  val anySucceeded: Boolean
    get() = errorCode == null && targets.any {
      it.outcome == CommanderTargetOutcome.SENT || it.outcome == CommanderTargetOutcome.STOPPED
    }

  val allFailed: Boolean
    get() = errorCode != null || (targets.isNotEmpty() && targets.all { it.outcome == CommanderTargetOutcome.FAILED })

  val hasPartialFailure: Boolean
    get() = anySucceeded && targets.any { it.outcome == CommanderTargetOutcome.FAILED }

  val hasSkipped: Boolean
    get() = targets.any { it.outcome == CommanderTargetOutcome.SKIPPED }

  val commanderNotifyFailed: Boolean
    get() = commanderNotified == false
}

data class CommanderReadingAnchor(
  val anchorKey: String?,
  val offsetDp: Float,
  val pinnedToBottom: Boolean,
) {
  companion object {
    val Bottom = CommanderReadingAnchor(anchorKey = null, offsetDp = 0f, pinnedToBottom = true)
  }
}

data class CommanderChatUiState(
  val rootScope: CommanderChatScopeKey,
  val activeScope: CommanderChatScopeKey,
  val sessionKey: String,
  val rootObjectiveId: String,
  val commodoreId: String,
  val objectiveTitle: String,
  val readOnly: Boolean = false,
  val isRevoked: Boolean = false,
  val filter: CommanderTimelineFilter = CommanderTimelineFilter.All,
  val participants: List<CommanderParticipantState> = emptyList(),
  val workingSpeakers: List<CommanderSpeaker> = emptyList(),
  val awaitingSpeakers: List<CommanderSpeaker> = emptyList(),
  val failedSpeakers: List<CommanderSpeaker> = emptyList(),
  val allEntries: List<CommanderTimelineEntry> = emptyList(),
  val visibleEntries: List<CommanderTimelineEntry> = emptyList(),
  val missionStates: Map<String, CommanderMissionVisualState> = emptyMap(),
  val isLoading: Boolean = true,
  val sessionsVerified: Boolean = false,
  val truncated: Boolean = false,
  val unavailableParticipantIds: Set<String> = emptySet(),
  val loadError: String? = null,
  val cliFailure: CommanderCliFailure? = null,
  val draftText: String = "",
  val draftEditGeneration: Long = 0L,
  val selectedRecipient: CommanderSendTarget = CommanderSendTarget.Commander,
  val targetAvailability: CommanderSendAvailability = CommanderSendAvailability.SESSIONS_UNVERIFIED,
  val participantSendAvailability: Map<String, CommanderSendAvailability> = emptyMap(),
  val isSending: Boolean = false,
  val isStopping: Boolean = false,
  val lastSendResult: CommanderSendResult? = null,
  val lastStopResult: CommanderSendResult? = null,
) {
  val canCompose: Boolean
    get() = !readOnly && !isRevoked

  val canAttachToCurrentTarget: Boolean
    get() = selectedRecipient !is CommanderSendTarget.All

  val canSendNow: Boolean
    get() = targetAvailability == CommanderSendAvailability.AVAILABLE && !isSending && draftText.isNotBlank()
}

internal fun commanderDisplayName(language: String): String =
  if (language.trim().lowercase().startsWith("ko")) "지휘관" else "Commander"

internal fun ObjectiveItem.commanderSpeaker(commanderDisplayName: String = "Commander"): CommanderSpeaker =
  CommanderSpeaker(
    kind = CommanderSpeakerKind.COMMANDER,
    name = commanderDisplayName,
    objectiveId = id,
  )
