package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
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
    val ask = request.payload as? AttentionRequest.Payload.Ask
    val board = use?.let { boards[it.objectiveId] } ?: ask?.objectiveId?.let { boards[it] }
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
      val kindLabel = when (board.reviewKind) {
        "followup" -> if (english) "Pick follow-up" else "후속 선택"
        "criteria" -> if (english) "Approve criteria" else "기준 승인"
        else -> if (english) "Review completion" else "완료 검토"
      }
      val summary = board.reviewReason?.takeIf { it.isNotBlank() } ?: kindLabel
      AttentionFeedEntry(
        entryId = "objectives",
        itemId = board.id,
        title = board.title,
        detail = summary,
        destination = AttentionDestination.Information(board.commodoreId, board.id),
        ownerName = label(board.commodoreId) ?: board.commodoreName,
        badgeLabel = kindLabel,
        isReview = true,
      )
    } + questions.map { card ->
      val r = card.selection.request
      val ask = r.payload as? AttentionRequest.Payload.Ask
      val questionPreview = ask?.questions?.firstOrNull()?.text?.trim()?.takeIf { it.isNotEmpty() }
        ?: ask?.reason?.trim()?.takeIf { it.isNotEmpty() }
        ?: if (english) "Answer the question" else "질문에 답해 주세요"
      val ownerDisplay = label(r.ownerId) ?: if (english) "Commodore" else "사령관"
      val titleText = card.objectiveTitle?.let { "$ownerDisplay · $it" } ?: ownerDisplay
      AttentionFeedEntry(
        entryId = "commodore",
        itemId = "${r.ownerId}:${r.id}",
        title = titleText,
        detail = questionPreview,
        destination = AttentionDestination.Question(r.ownerId, r.id),
        ownerName = ownerDisplay,
        badgeLabel = if (english) "Question" else "질문 답변",
        isReview = false,
      )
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
