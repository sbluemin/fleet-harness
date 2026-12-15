package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTimelineFilter
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem

/** Window-local navigation and the existing login's submit callback. Never instantiate another store here. */
internal class AttentionPorts(
  val rows: List<AttentionRow>,
  val openList: () -> Unit,
  val openRow: (AttentionRow) -> Unit,
  val decide: (AttentionSelection, AttentionDecision) -> Unit,
)

internal class AttentionProjection(
  state: AttentionStoreState,
  objectives: List<HomeActiveObjectiveItem>,
  commodores: List<CommodoreItem>,
  private val now: Long,
  private val english: Boolean,
) {
  private val owners = commodores.groupBy { it.id }.mapNotNull { (id, group) ->
    group.singleOrNull()?.let { id to it }
  }.toMap()
  private val boards = objectives.groupBy { it.id }.mapNotNull { (id, group) ->
    group.singleOrNull()?.takeIf { it.commodoreId in owners }?.let { id to it }
  }.toMap()
  private val cards = state.entries.mapNotNull { entry ->
    val request = entry.request
    if (!state.isSessionValid || entry.selection.scope != state.scope || request.ownerId !in owners) return@mapNotNull null
    val use = request.payload as? AttentionRequest.Payload.Computer
    val desc = request.payload as? AttentionRequest.Payload.Description
    val board = use?.let { boards[it.objectiveId] }
    if (use != null && (use.expiresAt <= now || board?.commodoreId != request.ownerId)) return@mapNotNull null
    val status = when {
      state.accessGrade != AttentionAccessGrade.FULL -> AttentionCardStatus.READ_ONLY
      entry.status == AttentionItemStatus.IN_FLIGHT -> AttentionCardStatus.SUBMITTING
      !entry.isSubmittable -> AttentionCardStatus.LOCKED
      else -> AttentionCardStatus.IDLE
    }
    AttentionCardEntry(
      selection = entry.selection,
      status = status,
      targetLabel = label(request.ownerId),
      proposerLabel = desc?.let { label(it.proposerId) },
      objectiveTitle = board?.title,
      requestedByLabels = if (board == null) emptyMap() else
        board.memberRoles + (board.id to if (english) "Commander" else "지휘관"),
    )
  }
  val entries = cards.filter { it.selection.request.kind != AttentionRequest.Kind.ASK }
  val questions = cards.filter { it.selection.request.kind == AttentionRequest.Kind.ASK }
  val uses = entries.map { it.selection.request }.filter { it.kind == AttentionRequest.Kind.COMPUTER }
  private val feed = AttentionFeed(
    objectives = boards.values.map { board ->
      val wait = board.waitingParticipant?.let {
        if (it == board.id) AttentionObjective.Wait.Commander else AttentionObjective.Wait.Participant(it)
      }
      AttentionObjective(board.id, board.commodoreId, board.title, wait)
    },
    uses = uses,
    approvals = entries.map { it.selection.request },
    entries = boards.values.filter { it.needsReview }.map { board ->
      AttentionFeedEntry("objectives", board.id, board.title, if (english) "Review objective" else "목표 정보 확인",
        AttentionDestination.Information(board.commodoreId, board.id))
    } + questions.map { card ->
      val r = card.selection.request
      AttentionFeedEntry("commodore", "${r.ownerId}:${r.id}", label(r.ownerId) ?: if (english) "Commodore" else "사령관",
        if (english) "Answer the question" else "질문에 답해 주세요", AttentionDestination.Question(r.ownerId, r.id))
    },
  )
  val rows = feed.rows(now = now, english = english)
  fun rowsFor(ownerId: String) = feed.rows(ownerId, now, english)
  fun titleFor(request: AttentionRequest): String? {
    val payload = request.payload as? AttentionRequest.Payload.Computer ?: return null
    return boards[payload.objectiveId]?.takeIf { it.commodoreId == request.ownerId }?.title
  }
  private fun label(id: String) = owners[id]?.name?.trim()?.takeIf { it.isNotEmpty() && it != id }
}

/** Validate again against the newly loaded board, not the home snapshot. */
internal fun AttentionDestination.ledgerFilter(board: ObjectiveItem): CommanderTimelineFilter? = when (this) {
  is AttentionDestination.Commander -> CommanderTimelineFilter.All.takeIf {
    ownerId == board.commodoreId && objectiveId == board.id
  }
  is AttentionDestination.Ledger -> CommanderTimelineFilter.Participant(participantId).takeIf {
    ownerId == board.commodoreId && objectiveId == board.id && participantId.isNotBlank() &&
      (participantId == board.id || board.members.any { member -> member.id == participantId })
  }
  else -> null
}
