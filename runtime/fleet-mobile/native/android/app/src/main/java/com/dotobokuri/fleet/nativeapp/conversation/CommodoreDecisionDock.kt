package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.attention.AttentionComputerCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionDescriptionCard
import com.dotobokuri.fleet.nativeapp.attention.AttentionDestination
import com.dotobokuri.fleet.nativeapp.attention.AttentionQueue
import com.dotobokuri.fleet.nativeapp.attention.AttentionRequest
import com.dotobokuri.fleet.nativeapp.attention.AttentionRow
import com.dotobokuri.fleet.nativeapp.attention.AttentionUiBridge
import com.dotobokuri.fleet.nativeapp.attention.AttentionQuestionCard
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionPalette
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionStrings
import com.dotobokuri.fleet.nativeapp.attention.rememberTransitionGuard
import com.dotobokuri.fleet.nativeapp.attention.rowId
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import kotlinx.coroutines.launch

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
  activeObjectives: List<HomeActiveObjectiveItem>,
  isKorean: Boolean,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
  onApproveCriteria: (suspend (objectiveId: String) -> Unit)?,
  onCompleteObjective: (suspend (objectiveId: String) -> Unit)?,
  onExpandedChanged: (Boolean) -> Unit = {},
) {
  // Keep PR #3730's exact AttentionFeed row order filtered to this commodore.
  val ownerRows = remember(attention.rows, scopeKey.commodoreId) {
    attention.rows.filter { it.ownerId == scopeKey.commodoreId }
  }
  val objectiveById = remember(activeObjectives) { activeObjectives.associateBy { it.id } }

  var queue by remember(scopeKey) { mutableStateOf<AttentionQueue?>(null) }
  var expanded by remember(scopeKey) { mutableStateOf(false) }
  var busyRowId by remember(scopeKey) { mutableStateOf<String?>(null) }
  var inlineError by remember(scopeKey) { mutableStateOf<String?>(null) }

  // Synchronize queue snapshot with live ownerRows without changing order or losing active submit.
  LaunchedEffect(ownerRows, busyRowId) {
    if (ownerRows.isEmpty()) {
      queue = null
      expanded = false
      inlineError = null
      return@LaunchedEffect
    }
    val current = queue
    val currentRowId = current?.row?.id
    val submitting = currentRowId != null && (
      busyRowId == currentRowId || attention.responses.pending(currentRowId) != null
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
    attention.clearFocusedAsk()
  }

  val activeQueue = queue
  val activeRow = activeQueue?.row
  val effectiveExpanded = expanded && activeRow != null
  SideEffect { onExpandedChanged(effectiveExpanded) }

  if (ownerRows.isEmpty() || activeRow == null) return

  val currentIndex = ownerRows.indexOfFirst { it.id == activeRow.id }.coerceAtLeast(0)
  val total = ownerRows.size
  val palette = rememberAttentionPalette()
  val coroutineScope = rememberCoroutineScope()

  fun step(delta: Int) {
    if (ownerRows.size < 2) return
    val nextIdx = (currentIndex + delta + ownerRows.size) % ownerRows.size
    queue = AttentionQueue.start(ownerRows, ownerRows[nextIdx])
    inlineError = null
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
          .heightIn(max = 340.dp)
          .verticalScroll(rememberScrollState()),
      ) {
        ExpandedDecisionCard(
          row = activeRow,
          attention = attention,
          objective = when (val d = activeRow.destination) {
            is AttentionDestination.Information -> objectiveById[d.objectiveId]
            is AttentionDestination.Commander -> objectiveById[d.objectiveId]
            else -> null
          },
          isKorean = isKorean,
          isBusy = busyRowId == activeRow.id,
          errorMessage = inlineError,
          onOpenObjective = onOpenObjective,
          onApproveCriteria = if (onApproveCriteria != null) { objId ->
            if (busyRowId == null) {
              busyRowId = activeRow.id
              inlineError = null
              coroutineScope.launch {
                runCatching { onApproveCriteria(objId) }
                  .onFailure {
                    inlineError = if (isKorean) "기준 승인을 처리하지 못했어요." else "Couldn't approve criteria."
                  }
                busyRowId = null
              }
            }
          } else null,
          onCompleteObjective = if (onCompleteObjective != null) { objId ->
            if (busyRowId == null) {
              busyRowId = activeRow.id
              inlineError = null
              coroutineScope.launch {
                runCatching { onCompleteObjective(objId) }
                  .onFailure {
                    inlineError = if (isKorean) "완료 처리를 완료하지 못했어요." else "Couldn't complete objective."
                  }
                busyRowId = null
              }
            }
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
          Text(
            text = if (effectiveExpanded) (if (isKorean) "접기" else "Collapse") else summaryText,
            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
            color = palette.primaryText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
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
  objective: HomeActiveObjectiveItem?,
  isKorean: Boolean,
  isBusy: Boolean,
  errorMessage: String?,
  onOpenObjective: ((objectiveId: String) -> Unit)?,
  onApproveCriteria: ((objectiveId: String) -> Unit)?,
  onCompleteObjective: ((objectiveId: String) -> Unit)?,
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
        clock = attention.clock,
        onOpenObjective = if (goalId != null && onOpenObjective != null) ({ onOpenObjective(goalId) }) else null,
        transitionGuardActive = locked,
      )
    }
    AttentionDestination.Approvals -> {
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
      val reviewKind = objective?.reviewKind
      val kindLabel = row.badgeLabel?.takeIf(String::isNotBlank)
        ?: when (reviewKind) {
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
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Surface(shape = RoundedCornerShape(999.dp), color = palette.awaitingBg) {
              Text(
                text = kindLabel,
                color = palette.awaitingFg,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
              )
            }
            Text(
              text = row.title,
              style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.primaryText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (onOpenObjective != null) {
              TextButton(
                onClick = { onOpenObjective(goalId) },
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
              ) {
                Text(attnStrings.openObjective, fontSize = 13.sp)
              }
            }
          }
          if (row.detail.isNotBlank() && row.detail != kindLabel) {
            Text(
              text = row.detail,
              style = MaterialTheme.typography.bodySmall,
              color = palette.secondaryText,
            )
          }
          if (!errorMessage.isNullOrBlank()) {
            Text(
              text = errorMessage,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.error,
            )
          }
          FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            when (reviewKind) {
              "criteria" -> if (onApproveCriteria != null && !attention.readOnly) {
                Button(
                  onClick = { onApproveCriteria(goalId) },
                  enabled = !locked && !isBusy,
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                ) {
                  if (isBusy) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                  } else {
                    Text(if (isKorean) "기준 승인" else "Approve criteria", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                  }
                }
              }
              "review" -> if (onCompleteObjective != null && !attention.readOnly) {
                Button(
                  onClick = { onCompleteObjective(goalId) },
                  enabled = !locked && !isBusy,
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                ) {
                  if (isBusy) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                  } else {
                    Text(if (isKorean) "완료 승인" else "Approve completion", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                  }
                }
              }
              else -> if (onOpenObjective != null) {
                OutlinedButton(
                  onClick = { onOpenObjective(goalId) },
                  enabled = !locked && !isBusy,
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                ) {
                  Text(
                    text = if (reviewKind == "followup") {
                      if (isKorean) "후속 후보 보기" else "View follow-ups"
                    } else {
                      attnStrings.openObjective
                    },
                    fontSize = 13.sp,
                  )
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
