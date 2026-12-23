package com.dotobokuri.fleet.nativeapp.attention

// Navigation and decisions are deliberately separate. Opening a row never answers it.
internal sealed interface AttentionDestination {
  data class Commander(val ownerId: String, val objectiveId: String) : AttentionDestination
  data class Information(val ownerId: String, val objectiveId: String) : AttentionDestination
  data class Question(val ownerId: String, val askId: String) : AttentionDestination
  data object Approvals : AttentionDestination
  data class Entry(val entryId: String, val itemId: String, val ownerId: String?) : AttentionDestination
}

internal data class AttentionRow(
  val id: String,
  val title: String,
  val detail: String,
  val expiresAt: Long?,
  val destination: AttentionDestination,
  val ownerId: String? = null,
  val ownerName: String? = null,
  val badgeLabel: String? = null,
  val isReview: Boolean = false,
  val browserHandoff: Boolean = false,
  val objectiveId: String? = null,
  val objectiveTitle: String? = null,
  val executionMode: String? = null,
) {
  val browserSpaceId: String?
    get() = if (browserHandoff) id.removePrefix("browser:").takeIf(String::isNotBlank) else null
}

internal data class AttentionScope(val consoleId: String, val accountKey: String, val sessionKey: String)

internal data class AttentionQuestion(
  val id: String,
  val header: String?,
  val text: String,
  val options: List<Option>,
  val multiSelect: Boolean,
  val evidence: Evidence? = null,
) {
  data class Evidence(val selected: List<String>, val at: Long, val reason: String)
  data class Option(val id: String, val label: String, val description: String?)
}

internal data class AttentionAnswer(val questionId: String, val selectedOptionIds: List<String>, val text: String)

internal sealed interface AttentionDecision {
  data object Approve : AttentionDecision
  data object Reject : AttentionDecision
  data object Always : AttentionDecision
  data object Declined : AttentionDecision
  data class Answers(val answers: List<AttentionAnswer>) : AttentionDecision
}

internal data class AttentionRequest(val id: String, val ownerId: String, val payload: Payload) {
  enum class Kind { COMPUTER, DESCRIPTION, ASK }
  sealed interface Payload {
    data class Computer(
      val objectiveId: String,
      val tools: List<String>,
      val requestedBy: List<String>,
      val expiresAt: Long,
    ) : Payload
    // null means the prior description hasn't been loaded. An empty string is a known blank.
    data class Description(val proposerId: String, val before: String?, val after: String, val replaced: Boolean) : Payload
    data class Ask(
      val reason: String,
      val questions: List<AttentionQuestion>,
      val objectiveId: String? = null,
      val at: Long = 0L,
    ) : Payload
  }

  val kind: Kind get() = when (payload) {
    is Payload.Computer -> Kind.COMPUTER
    is Payload.Description -> Kind.DESCRIPTION
    is Payload.Ask -> Kind.ASK
  }

  fun accepts(decision: AttentionDecision, now: Long): Boolean {
    if (id.isEmpty() || ownerId.isEmpty()) return false
    return when (payload) {
      is Payload.Computer -> payload.objectiveId.isNotEmpty() && payload.tools.isNotEmpty() &&
        payload.requestedBy.isNotEmpty() && payload.expiresAt > now &&
        (decision == AttentionDecision.Always || decision == AttentionDecision.Declined)
      is Payload.Description -> payload.proposerId.isNotEmpty() && payload.before != null &&
        (decision == AttentionDecision.Approve || decision == AttentionDecision.Reject)
      is Payload.Ask -> {
        val answers = (decision as? AttentionDecision.Answers)?.answers ?: return false
        val questions = payload.questions
        questions.size in 1..4 && questions.size == answers.size && questions.distinctBy { it.id }.size == questions.size &&
          questions.zip(answers).all { (q, answer) ->
            val picked = answer.selectedOptionIds.toSet()
            q.id == answer.questionId && q.id.isNotEmpty() && answer.text.length <= 150 &&
              (q.multiSelect || picked.size <= 1) && picked.size <= 4 &&
              picked.size == answer.selectedOptionIds.size && q.options.map { it.id }.containsAll(picked) &&
              (picked.isNotEmpty() || answer.text.isNotBlank())
          }
      }
    }
  }
}

// Captured at render time. Even an A → B → A change must invalidate the first tap.
internal data class AttentionSelection(val scope: AttentionScope, val request: AttentionRequest, val revision: Long)
