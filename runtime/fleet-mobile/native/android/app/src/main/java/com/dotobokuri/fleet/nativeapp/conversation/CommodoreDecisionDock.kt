package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.attention.AttentionComputerCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionDescriptionCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionQuestionCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionQueue
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.BrowserHandoffCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionUiBridge
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionPalette
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionStrings
import com.dotobokuri.fleet.nativeapp.attention.rememberTransitionGuard
import com.dotobokuri.fleet.nativeapp.attention.rowId
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveProposalItem
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesStrings
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * What the board lets the person settle directly from the 1:1 decision card
 * (matches iOS `ConversationObjectiveAction` and web `HandedInboxQuick`).
 */
internal sealed interface CommodoreObjectiveDecisionAction {
  data class ApproveSingle(val proposal: ObjectiveProposalItem) : CommodoreObjectiveDecisionAction
  data object ApproveAll : CommodoreObjectiveDecisionAction
  data object Complete : CommodoreObjectiveDecisionAction
}

internal fun resolveCommodoreObjectiveDecisionAction(
  objective: ObjectiveItem?,
): CommodoreObjectiveDecisionAction? {
  if (objective == null || objective.isDone) return null
  if ("criteria" in objective.livePersonHoldTargets && objective.criteriaProposals.isNotEmpty()) {
    return if (objective.criteriaProposals.size == 1) {
      CommodoreObjectiveDecisionAction.ApproveSingle(objective.criteriaProposals[0])
    } else {
      CommodoreObjectiveDecisionAction.ApproveAll
    }
  }
  val hasOpenFollowups = objective.followups.any { it.state == "open" }
  if (objective.awaitingReview && objective.criteriaProposals.isEmpty() && !objective.hasPendingEdits && !hasOpenFollowups) {
    return CommodoreObjectiveDecisionAction.Complete
  }
  return null
}

/**
 * 1:1 conversation Decision Dock (B5 · B-01 · B-06).
 *
 * Reuses PR #3730's [AttentionQueue] and [AttentionUiBridge.rows] ordering directly without
 * defining a separate order. Starts collapsed as a single line above the composer and expands
 * inline only when the person taps to answer/approve (or when directed by a focused ask).
 */
@Composable
internal fun CommodoreDecisionDock(
  scopeKey: ConversationScopeKey,
  attention: AttentionUiBridge,
  objectivesById: Map<String, ObjectiveItem>,
  avatarLooks: Map<String, AvatarLook>,
  isBoardMutating: Boolean,
  isKorean: Boolean,
  maxExpandedHeight: Dp,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
  onApproveCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)?,
  onApproveAllCriterionProposals: (suspend (objectiveId: String) -> Unit)?,
  onRejectCriterionProposal: (suspend (objectiveId: String, proposalId: String) -> Unit)?,
  onCompleteObjective: (suspend (objectiveId: String) -> Unit)?,
  onExpandedChanged: (Boolean) -> Unit = {},
) {
  // Keep PR #3730's exact AttentionFeed row order filtered to this commodore.
  val ownerRows = remember(attention.rows, scopeKey.commodoreId) {
    attention.rows.filter { it.ownerId == scopeKey.commodoreId }
  }
  val objectiveStrings = remember(isKorean) {
    ObjectivesStrings.forLocale(if (isKorean) Locale.KOREAN else Locale.ENGLISH)
  }

  var queue by remember(scopeKey) { mutableStateOf<AttentionQueue?>(null) }
  var expanded by remember(scopeKey) { mutableStateOf(false) }
  var busyRowId by remember(scopeKey) { mutableStateOf<String?>(null) }
  var inlineError by remember(scopeKey) { mutableStateOf<String?>(null) }
  var pendingCompleteGoalId by remember(scopeKey) { mutableStateOf<String?>(null) }

  // Synchronize queue snapshot with live ownerRows without changing order or losing active submit.
  LaunchedEffect(ownerRows, busyRowId, isBoardMutating) {
    if (ownerRows.isEmpty()) {
      queue = null
      expanded = false
      inlineError = null
      pendingCompleteGoalId = null
      return@LaunchedEffect
    }
    val current = queue
    val currentRowId = current?.row?.id
    val submitting = currentRowId != null && (
      busyRowId == currentRowId || isBoardMutating || attention.responses.pending(currentRowId) != null
    )
    queue = current?.resume(ownerRows, submitting = submitting)
      ?: AttentionQueue.start(ownerRows, ownerRows.first())
  }

  // Handle explicit one-shot focus request for a specific ask (from global Attention list).
  LaunchedEffect(attention.focusedAskId, ownerRows) {
    val askId = attention.focusedAskId ?: return@LaunchedEffect
    val targetRow = ownerRows.firstOrNull {
      val dest = it.destination
      dest is AttentionDestination.Question && dest.askId == askId
    } ?: return@LaunchedEffect
    queue = AttentionQueue.start(ownerRows, targetRow)
    expanded = true
    inlineError = null
    pendingCompleteGoalId = null
    attention.clearFocusedAsk()
  }

  val activeQueue = queue
  val activeRow = activeQueue?.row
  LaunchedEffect(activeRow?.id) {
    inlineError = null
    pendingCompleteGoalId = null
  }

  val effectiveExpanded = expanded && activeRow != null
  SideEffect { onExpandedChanged(effectiveExpanded) }

  if (ownerRows.isEmpty() || activeRow == null) return

  val currentIndex = ownerRows.indexOfFirst { it.id == activeRow.id }.coerceAtLeast(0)
  val total = ownerRows.size
  val palette = rememberAttentionPalette()
  val coroutineScope = rememberCoroutineScope()

  fun runBoardAction(rowId: String, block: suspend () -> Unit) {
    if (busyRowId != null || isBoardMutating) return
    busyRowId = rowId
    inlineError = null
    coroutineScope.launch {
      try {
        block()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Throwable) {
        inlineError = objectiveStrings.describeActionError(e)
      } finally {
        if (busyRowId == rowId) {
          busyRowId = null
        }
      }
    }
  }

  fun step(delta: Int) {
    if (ownerRows.size < 2) return
    val nextIdx = (currentIndex + delta + ownerRows.size) % ownerRows.size
    queue = AttentionQueue.start(ownerRows, ownerRows[nextIdx])
    inlineError = null
    pendingCompleteGoalId = null
  }

  val completeConfirmGoalId = pendingCompleteGoalId
  if (completeConfirmGoalId != null && onCompleteObjective != null) {
    FleetAlertDialog(
      onDismissRequest = { pendingCompleteGoalId = null },
      title = { Text(objectiveStrings.completeConfirmTitle) },
      text = { Text(objectiveStrings.completeConfirmMessage) },
      dismissButton = {
        TextButton(onClick = { pendingCompleteGoalId = null }) {
          Text(objectiveStrings.cancelButton)
        }
      },
      confirmButton = {
        TextButton(
          onClick = {
            val targetId = completeConfirmGoalId
            pendingCompleteGoalId = null
            runBoardAction(activeRow.id) { onCompleteObjective(targetId) }
          },
          enabled = busyRowId == null && !isBoardMutating,
        ) {
          Text(objectiveStrings.completeAction)
        }
      },
    )
  }

  Column(
    modifier = Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    AnimatedVisibility(
      visible = effectiveExpanded,
      enter = expandVertically(expandFrom = Alignment.Bottom) + fadeIn(),
      exit = shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut(),
    ) {
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = maxExpandedHeight.coerceAtLeast(180.dp))
          .verticalScroll(rememberScrollState()),
      ) {
        val objective = when (val d = activeRow.destination) {
          is AttentionDestination.Information -> objectivesById[d.objectiveId]
          is AttentionDestination.Commander -> objectivesById[d.objectiveId]
          else -> null
        }
        ExpandedDecisionCard(
          row = activeRow,
          attention = attention,
          objective = objective,
          avatarLooks = avatarLooks,
          objectiveStrings = objectiveStrings,
          isKorean = isKorean,
          isBusy = busyRowId == activeRow.id || isBoardMutating,
          errorMessage = inlineError,
          onOpenObjective = onOpenObjective,
          onApproveProposal = if (onApproveCriterionProposal != null) { objId, proposalId ->
            runBoardAction(activeRow.id) { onApproveCriterionProposal(objId, proposalId) }
          } else null,
          onApproveAllProposals = if (onApproveAllCriterionProposals != null) { objId ->
            runBoardAction(activeRow.id) { onApproveAllCriterionProposals(objId) }
          } else null,
          onRejectProposal = if (onRejectCriterionProposal != null) { objId, proposalId ->
            runBoardAction(activeRow.id) { onRejectCriterionProposal(objId, proposalId) }
          } else null,
          onRequestCompleteObjective = if (onCompleteObjective != null) { objId ->
            pendingCompleteGoalId = objId
          } else null,
        )
      }
    }

    // Collapsed 1-line bar (default state — matches Console `commodore-decision-line`).
    val kindLabel = activeRow.badgeLabel?.takeIf(String::isNotBlank)
      ?: when (activeRow.destination) {
        is AttentionDestination.Question -> if (isKorean) "질문" else "Question"
        AttentionDestination.Approvals -> if (isKorean) "승인" else "Approval"
        is AttentionDestination.Commander -> if (isKorean) "입력 대기" else "Waiting"
        else -> if (isKorean) "검토" else "Review"
      }
    val summaryText = when (activeRow.destination) {
      is AttentionDestination.Question -> activeRow.detail.ifBlank { activeRow.title }
      else -> if (activeRow.detail.isNotBlank() && activeRow.detail != activeRow.title && activeRow.detail != kindLabel) {
        "${activeRow.title} · ${activeRow.detail}"
      } else {
        activeRow.title
      }
    }
    val prevAria = if (isKorean) "이전 결정 항목" else "Previous decision"
    val nextAria = if (isKorean) "다음 결정 항목" else "Next decision"
    val toggleAria = if (effectiveExpanded) {
      if (isKorean) "결정 카드 접기" else "Collapse decision card"
    } else {
      if (isKorean) "결정 카드 펼치기" else "Expand decision card"
    }

    Surface(
      modifier = Modifier.fillMaxWidth(),
      shape = RoundedCornerShape(14.dp),
      color = palette.cardSurface,
      border = BorderStroke(
        1.dp,
        if (effectiveExpanded) MaterialTheme.colorScheme.primary.copy(alpha = 0.45f) else palette.hairline,
      ),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 42.dp)
          .padding(horizontal = 4.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        IconButton(
          onClick = { step(-1) },
          enabled = total >= 2,
          modifier = Modifier.size(32.dp).semantics { contentDescription = prevAria },
        ) {
          Icon(
            Icons.Rounded.ChevronLeft,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = if (total >= 2) palette.primaryText else palette.mutedText.copy(alpha = 0.4f),
          )
        }
        Text(
          text = "${currentIndex + 1}/$total",
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
          color = palette.secondaryText,
          maxLines = 1,
        )
        IconButton(
          onClick = { step(1) },
          enabled = total >= 2,
          modifier = Modifier.size(32.dp).semantics { contentDescription = nextAria },
        ) {
          Icon(
            Icons.Rounded.ChevronRight,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = if (total >= 2) palette.primaryText else palette.mutedText.copy(alpha = 0.4f),
          )
        }
        Row(
          modifier = Modifier
            .weight(1f)
            .clip(RoundedCornerShape(10.dp))
            .clickable(role = Role.Button, onClickLabel = toggleAria) {
              expanded = !expanded
              inlineError = null
              pendingCompleteGoalId = null
            }
            .padding(horizontal = 6.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Surface(
            shape = RoundedCornerShape(999.dp),
            color = palette.awaitingBg,
          ) {
            Text(
              text = kindLabel,
              color = palette.awaitingFg,
              fontSize = 11.sp,
              fontWeight = FontWeight.SemiBold,
              maxLines = 1,
              modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
            )
          }
          val collapsedObjective = when (val d = activeRow.destination) {
            is AttentionDestination.Information -> objectivesById[d.objectiveId]
            is AttentionDestination.Commander -> objectivesById[d.objectiveId]
            else -> null
          }
          val collapsedIsSwarm = !effectiveExpanded &&
            activeRow.destination !is AttentionDestination.Question &&
            (collapsedObjective?.isSwarm == true || (
              (activeRow.objectiveId != null || activeRow.executionMode != null) &&
                com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                  objectiveId = activeRow.objectiveId,
                  explicitMode = activeRow.executionMode,
                )
              ))
          com.dotobokuri.fleet.nativeapp.objectives.SwarmInlineSegmentText(
            fullText = if (effectiveExpanded) (if (isKorean) "접기" else "Collapse") else summaryText,
            needle = activeRow.objectiveTitle ?: activeRow.title,
            isSwarm = collapsedIsSwarm,
            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            korean = isKorean,
            modifier = Modifier.weight(1f),
          )
          Icon(
            imageVector = if (effectiveExpanded) Icons.Rounded.ExpandMore else Icons.Rounded.ExpandLess,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
            tint = palette.mutedText,
          )
        }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ExpandedDecisionCard(
  row: AttentionRow,
  attention: AttentionUiBridge,
  objective: ObjectiveItem?,
  avatarLooks: Map<String, AvatarLook>,
  objectiveStrings: ObjectivesStrings,
  isKorean: Boolean,
  isBusy: Boolean,
  errorMessage: String?,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
  onApproveProposal: ((objectiveId: String, proposalId: String) -> Unit)?,
  onApproveAllProposals: ((objectiveId: String) -> Unit)?,
  onRejectProposal: ((objectiveId: String, proposalId: String) -> Unit)?,
  onRequestCompleteObjective: ((objectiveId: String) -> Unit)?,
) {
  val attnStrings = rememberAttentionStrings()
  val palette = rememberAttentionPalette()
  val locked = rememberTransitionGuard(row.id)

  when (val dest = row.destination) {
    is AttentionDestination.Question -> {
      val baseEntry = attention.questions.firstOrNull { it.selection.request.id == dest.askId } ?: return
      val displayEntry = attention.responses.display(
        baseEntry,
        if (isKorean) "전송을 확인하지 못했어요. 다시 시도해 주세요." else "Couldn't confirm submission. Please try again.",
      )
      val askPayload = displayEntry.selection.request.payload as? AttentionRequest.Payload.Ask
      val goalId = askPayload?.objectiveId?.takeIf { isValidObjectiveId(it) }
      AttentionQuestionCard(
        selection = displayEntry.selection,
        onDecide = { selection, decision ->
          attention.submitDecision(selection, decision)
        },
        status = displayEntry.status,
        readOnly = attention.readOnly,
        errorMessage = displayEntry.errorMessage,
        objectiveTitle = displayEntry.objectiveTitle,
        objectiveExecutionMode = displayEntry.objectiveExecutionMode,
        clock = attention.clock,
        onOpenObjective = if (goalId != null && onOpenObjective != null) ({ onOpenObjective(goalId) }) else null,
        transitionGuardActive = locked,
      )
    }
    AttentionDestination.Approvals -> {
      if (row.browserHandoff) {
        BrowserHandoffCard(row, attention.clock(), attnStrings, palette)
        return
      }
      val baseEntry = attention.panelEntries.firstOrNull { it.selection.request.rowId == row.id }
      if (baseEntry == null) {
        Surface(
          shape = RoundedCornerShape(16.dp),
          color = palette.cardSurface,
          border = BorderStroke(1.dp, palette.hairline),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            Text(row.title, style = MaterialTheme.typography.bodyMedium, color = palette.primaryText, modifier = Modifier.weight(1f))
            TextButton(onClick = attention.openApprovalPanel) {
              Text(if (isKorean) "승인 열기" else "Open approvals")
            }
          }
        }
        return
      }
      val displayEntry = attention.responses.display(
        baseEntry,
        if (isKorean) "전송을 확인하지 못했어요. 다시 시도해 주세요." else "Couldn't confirm submission. Please try again.",
      )
      val nowMillis = attention.clock()
      val guardedEntry = displayEntry.copy(transitionGuardActive = locked)
      when (displayEntry.selection.request.payload) {
        is AttentionRequest.Payload.Computer -> AttentionComputerCard(
          entry = guardedEntry,
          panelReadOnly = attention.readOnly,
          nowMillis = nowMillis,
          onDecide = attention.submitDecision,
          strings = attnStrings,
          palette = palette,
        )
        is AttentionRequest.Payload.Description -> AttentionDescriptionCard(
          entry = guardedEntry,
          panelReadOnly = attention.readOnly,
          nowMillis = nowMillis,
          onDecide = attention.submitDecision,
          strings = attnStrings,
          palette = palette,
        )
        is AttentionRequest.Payload.Ask -> Unit
      }
    }
    is AttentionDestination.Information, is AttentionDestination.Commander -> {
      val goalId = when (dest) {
        is AttentionDestination.Information -> dest.objectiveId
        is AttentionDestination.Commander -> dest.objectiveId
        else -> return
      }
      val action = resolveCommodoreObjectiveDecisionAction(objective)
      val canWrite = !attention.readOnly && !locked && !isBusy
      val kindLabel = row.badgeLabel?.takeIf(String::isNotBlank)
        ?: when (objective?.primaryReviewKind) {
          "criteria" -> if (isKorean) "기준 승인" else "Approve criteria"
          "followup" -> if (isKorean) "후속 선택" else "Pick follow-up"
          "review" -> if (isKorean) "완료 검토" else "Review completion"
          else -> if (isKorean) "입력 대기" else "Waiting for input"
        }
      Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.cardSurface,
        border = BorderStroke(1.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            MongleObjectiveAvatarView(
              objectiveId = goalId,
              avatarLooks = avatarLooks,
              fallbackInitial = row.title.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "O",
              size = 28.dp,
            )
            Column(
              modifier = Modifier.weight(1f),
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Surface(shape = RoundedCornerShape(999.dp), color = palette.awaitingBg) {
                  Text(
                    text = kindLabel,
                    color = palette.awaitingFg,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                  )
                }
                val expandedIsSwarm = objective?.isSwarm ?: com.dotobokuri.fleet.nativeapp.objectives.rememberObjectiveIsSwarm(
                  objectiveId = goalId,
                  explicitMode = row.executionMode,
                )
                com.dotobokuri.fleet.nativeapp.objectives.SwarmTitleText(
                  title = row.title,
                  isSwarm = expandedIsSwarm,
                  style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                  color = palette.primaryText,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  korean = isKorean,
                  modifier = Modifier.weight(1f),
                )
              }
              if (row.detail.isNotBlank() && row.detail != kindLabel) {
                Text(
                  text = row.detail,
                  style = MaterialTheme.typography.bodySmall,
                  color = palette.secondaryText,
                )
              }
            }
          }

          // Criteria proposals preview with individual reject (and individual approve when multiple)
          if (objective != null && action != null && objective.criteriaProposals.isNotEmpty()) {
            Column(
              modifier = Modifier.fillMaxWidth(),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              val multipleProposals = objective.criteriaProposals.size > 1
              for (proposal in objective.criteriaProposals) {
                val targetText = proposal.targetId?.let { targetId ->
                  objective.criteria.firstOrNull { it.id == targetId }?.text
                }
                val bodyText = if (proposal.kind == "retire" || proposal.kind == "recheck") {
                  targetText ?: proposal.text
                } else {
                  proposal.text ?: targetText
                }
                Surface(
                  shape = RoundedCornerShape(12.dp),
                  color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                  border = BorderStroke(0.5.dp, palette.hairline),
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                  ) {
                    Text(
                      text = objectiveStrings.proposalKindLabel(proposal.kind),
                      style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                      color = palette.secondaryText,
                    )
                    if (proposal.kind == "revise" && !targetText.isNullOrBlank()) {
                      Text(
                        text = targetText,
                        style = MaterialTheme.typography.bodySmall,
                        textDecoration = TextDecoration.LineThrough,
                        color = palette.secondaryText,
                      )
                    }
                    if (!bodyText.isNullOrBlank()) {
                      Text(
                        text = bodyText,
                        style = MaterialTheme.typography.bodyMedium,
                        textDecoration = if (proposal.kind == "retire") TextDecoration.LineThrough else null,
                        color = palette.primaryText,
                      )
                    }
                    if (!proposal.reason.isNullOrBlank()) {
                      Text(
                        text = proposal.reason,
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.secondaryText,
                      )
                    }
                    if (!attention.readOnly && (onRejectProposal != null || (multipleProposals && onApproveProposal != null))) {
                      FlowRow(
                        modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                      ) {
                        if (onRejectProposal != null) {
                          OutlinedButton(
                            onClick = { onRejectProposal(goalId, proposal.id) },
                            enabled = canWrite,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                          ) {
                            Text(objectiveStrings.rejectProposal, fontSize = 13.sp)
                          }
                        }
                        if (multipleProposals && onApproveProposal != null) {
                          OutlinedButton(
                            onClick = { onApproveProposal(goalId, proposal.id) },
                            enabled = canWrite,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                          ) {
                            Text(objectiveStrings.approveProposal, fontSize = 13.sp)
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          if (!errorMessage.isNullOrBlank()) {
            Text(
              text = errorMessage,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.error,
            )
          }

          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            if (onOpenObjective != null) {
              OutlinedButton(
                onClick = { onOpenObjective(goalId) },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
              ) {
                Text(attnStrings.openObjective, fontSize = 13.sp)
              }
            } else {
              Box(Modifier.size(1.dp))
            }

            if (!attention.readOnly && action != null) {
              val actionLabel = when (action) {
                is CommodoreObjectiveDecisionAction.ApproveSingle -> objectiveStrings.approveProposal
                CommodoreObjectiveDecisionAction.ApproveAll -> objectiveStrings.approveAllProposals
                CommodoreObjectiveDecisionAction.Complete -> objectiveStrings.completeAction
              }
              val onPrimaryAction: (() -> Unit)? = when (action) {
                is CommodoreObjectiveDecisionAction.ApproveSingle ->
                  onApproveProposal?.let { fn -> { fn(goalId, action.proposal.id) } }
                CommodoreObjectiveDecisionAction.ApproveAll ->
                  onApproveAllProposals?.let { fn -> { fn(goalId) } }
                CommodoreObjectiveDecisionAction.Complete ->
                  onRequestCompleteObjective?.let { fn -> { fn(goalId) } }
              }
              if (onPrimaryAction != null) {
                Button(
                  onClick = onPrimaryAction,
                  enabled = canWrite,
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                ) {
                  if (isBusy) {
                    CircularProgressIndicator(
                      Modifier.size(14.dp),
                      strokeWidth = 2.dp,
                      color = MaterialTheme.colorScheme.onPrimary,
                    )
                  } else {
                    Text(actionLabel, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                  }
                }
              }
            }
          }
        }
      }
    }
    is AttentionDestination.Entry -> Unit
  }
}
