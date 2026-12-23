package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.remote.BrowserHandoff
import java.time.Instant
import java.time.ZoneId

internal data class AttentionCountsSnapshot(
  val total: Int,
  val flowAttention: Int,
  val approvalsOnly: Int,
  val byOwnerId: Map<String, Int>,
  val hasUrgent: Boolean,
) {
  fun moreTab(summaryVisible: Boolean) = if (summaryVisible) 0 else total
}

/** Window-local navigation and the existing login's submit callback. Never instantiate another store here. */
internal class AttentionPorts(
  val rows: List<AttentionRow>,
  val counts: AttentionCountsSnapshot,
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
  handoffs: List<BrowserHandoff> = emptyList(),
) {
  private val owners = commodores.groupBy { it.id }.mapNotNull { (id, group) ->
    group.singleOrNull()?.let { id to it }
  }.toMap()
  private val today = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate().toString()
  private fun HomeActiveObjectiveItem.overdue() = dueDate != null && dueDate < today
  private val allBoards = objectives.groupBy { it.id }.mapNotNull { (id, group) ->
    group.singleOrNull()?.takeIf { it.commodoreId in owners }?.let { id to it }
  }.toMap()
  private val boards = allBoards.filterValues { !it.flowOnly }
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
      objectiveExecutionMode = board?.executionMode,
      requestedByLabels = if (board == null) emptyMap() else
        board.memberRoles + (board.id to if (english) "Commander" else "지휘관"),
    )
  }
  val cardsByRow = cards.associateBy { it.selection.request.rowId }
  val entries = cards.filter { it.selection.request.kind != AttentionRequest.Kind.ASK }
  val questions = cards.filter { it.selection.request.kind == AttentionRequest.Kind.ASK }
    .sortedWith(compareBy<AttentionCardEntry> { (it.selection.request.payload as AttentionRequest.Payload.Ask).at }
      .thenBy { it.selection.request.id })
  val uses = entries.map { it.selection.request }.filter { it.kind == AttentionRequest.Kind.COMPUTER }
  private val feed = AttentionFeed(
    objectives = boards.values.map { board ->
      val wait = board.waitingParticipant?.let {
        if (it == board.id) AttentionObjective.Wait.Commander else AttentionObjective.Wait.Participant(it)
      }
      AttentionObjective(board.id, board.commodoreId, board.title, wait, executionMode = board.executionMode)
    },
    uses = uses,
    approvals = entries.map { it.selection.request },
    entries = questions.map { card ->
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
        objectiveId = ask?.objectiveId,
        objectiveTitle = card.objectiveTitle,
        executionMode = card.objectiveExecutionMode,
      )
    } + boards.values.filter { it.needsReview }
      .sortedWith(compareByDescending<HomeActiveObjectiveItem> { it.hasPersonHold }
        .thenByDescending { it.overdue() }
        .thenBy { it.dueDate == null }
        .thenBy { it.dueDate }
        .thenByDescending { it.activityAt })
      .map { board ->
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
          objectiveId = board.id,
          objectiveTitle = board.title,
          executionMode = board.executionMode,
        )
      },
  )
  val browserRows = if (!state.isSessionValid || state.accessGrade != AttentionAccessGrade.FULL) emptyList() else
    handoffs.mapNotNull { handoff ->
      if (handoff.expiresAt != null && handoff.expiresAt <= now) return@mapNotNull null
      val owner = handoff.commodoreId?.takeIf { it in owners }
      val name = handoff.actor ?: handoff.spaceLabel ?: owner?.let(::label)
      AttentionRow(
        id = "browser:${handoff.spaceId}",
        title = handoff.reason,
        detail = handoff.tabTitle.orEmpty(),
        expiresAt = handoff.expiresAt,
        destination = AttentionDestination.Approvals,
        ownerId = owner,
        ownerName = name,
        badgeLabel = if (english) "Browser action needed" else "브라우저 조치 필요",
        browserHandoff = true,
      )
    }
  val rows = (feed.rows(now = now, english = english) + browserRows).sortedBy { it.expiresAt ?: Long.MAX_VALUE }
  val counts: AttentionCountsSnapshot = run {
    val owners = mutableMapOf<String, Int>()
    var approvals = 0
    var urgent = false
    for (row in rows) {
      if (row.destination == AttentionDestination.Approvals) approvals++
      if (row.expiresAt != null) urgent = true
      val id = row.ownerId ?: continue
      val destination = row.destination
      // A review still owned by the commodore belongs on Flow, not in their person-turn badge.
      if (destination is AttentionDestination.Information && boards[destination.objectiveId]?.hasPersonHold != true) continue
      owners[id] = owners.getOrDefault(id, 0) + 1
    }
    val triage = allBoards.values.count { it.needsReview || it.hasPersonHold || it.overdue() }
    AttentionCountsSnapshot(rows.size, triage + questions.size, approvals, owners, urgent)
  }
  fun rowsFor(ownerId: String) = rows.filter { it.ownerId == ownerId }
  fun titleFor(request: AttentionRequest): String? {
    val payload = request.payload as? AttentionRequest.Payload.Computer ?: return null
    return boards[payload.objectiveId]?.takeIf { it.commodoreId == request.ownerId }?.title
  }
  fun executionModeFor(request: AttentionRequest): String? {
    val payload = request.payload as? AttentionRequest.Payload.Computer ?: return null
    return boards[payload.objectiveId]?.takeIf { it.commodoreId == request.ownerId }?.executionMode
  }
  private fun label(id: String) = owners[id]?.name?.trim()?.takeIf { it.isNotEmpty() && it != id }
}
