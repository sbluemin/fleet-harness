package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import kotlinx.coroutines.launch

/**
 * B-04 Inline Question & Plan Approval card for `AgentChatAsk`.
 *
 * Parity guarantees:
 * - Question form: badge, `질문 i / N` counter, full `header` + `question` text, all option
 *   `label` + `description`, single/multi select, free-text input, `답 보내기`, and `답하지 않기`
 *   with mandatory confirmation AlertDialog.
 * - Plan form: badge, FULL plan markdown inside a dedicated scrollable viewport (never truncated),
 *   `truncated == true` guard disabling `계획 승인` with console `planTruncated` copy, revision
 *   field, and fixed bottom action bar (`수정 요청` + `계획 승인` + helper caption) so primary
 *   buttons remain visible even when the soft keyboard is raised.
 */
@Composable
internal fun CommanderChatAskCard(
  ask: AgentChatAsk,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  isBusy: Boolean,
  maxBodyHeight: Dp,
  onAnswer: suspend (answers: List<String>?, approve: Boolean, message: String?) -> String?,
) {
  if (ask.form == "plan") {
    PlanReviewAskCard(
      ask = ask,
      avatarLooks = avatarLooks,
      korean = korean,
      isBusy = isBusy,
      maxBodyHeight = maxBodyHeight,
      onAnswer = onAnswer,
    )
  } else {
    QuestionAskCard(
      ask = ask,
      avatarLooks = avatarLooks,
      korean = korean,
      isBusy = isBusy,
      maxBodyHeight = maxBodyHeight,
      onAnswer = onAnswer,
    )
  }
}

/**
 * Pure draft state for multi-question `AgentChatAsk`, matching Console (`chat-view.tsx` `values`/`complete`)
 * and iOS (`CommanderAskDraft`):
 * - Trimmed typed text wins over selected choices (never concatenated with "—").
 * - Multiple choices join with `", "`.
 * - Every question must have a non-empty answer before sending.
 */
internal data class CommanderQuestionAskDraft(
  val picks: Map<Int, List<String>> = emptyMap(),
  val typed: Map<Int, String> = emptyMap(),
) {
  fun values(questions: List<AgentChatQuestion>): List<String> =
    questions.indices.map { index ->
      val own = typed[index].orEmpty().trim()
      if (own.isNotEmpty()) own else picks[index].orEmpty().joinToString(", ")
    }

  fun isComplete(questions: List<AgentChatQuestion>): Boolean =
    questions.isNotEmpty() && values(questions).all { it.isNotEmpty() }

  fun unansweredIndices(questions: List<AgentChatQuestion>): List<Int> {
    val resolved = values(questions)
    return questions.indices.filter { resolved[it].isEmpty() }
  }

  fun isOverruledByTyped(index: Int): Boolean =
    typed[index].orEmpty().trim().isNotEmpty()

  fun toggle(label: String, index: Int, multiSelect: Boolean): CommanderQuestionAskDraft {
    val current = picks[index].orEmpty()
    val next = if (label in current) {
      current.filterNot { it == label }
    } else if (multiSelect) {
      current + label
    } else {
      listOf(label)
    }
    return copy(picks = picks + (index to next))
  }

  fun setTyped(text: String, index: Int): CommanderQuestionAskDraft =
    copy(typed = typed + (index to text))
}

@Composable
private fun QuestionAskCard(
  ask: AgentChatAsk,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  isBusy: Boolean,
  maxBodyHeight: Dp,
  onAnswer: suspend (answers: List<String>?, approve: Boolean, message: String?) -> String?,
) {
  val palette = rememberHomePalette()
  val scope = rememberCoroutineScope()
  val total = ask.questions.size.coerceAtLeast(1)
  var currentIndex by remember(ask.id) { mutableIntStateOf(0) }
  var draft by remember(ask.id) { mutableStateOf(CommanderQuestionAskDraft()) }
  var submitError by remember(ask.id) { mutableStateOf<String?>(null) }
  var confirmingSkip by remember(ask.id) { mutableStateOf(false) }

  LaunchedEffect(total) {
    if (currentIndex >= total) currentIndex = (total - 1).coerceAtLeast(0)
  }

  val question = ask.questions.getOrNull(currentIndex)
  val picked = draft.picks[currentIndex].orEmpty()
  val customText = draft.typed[currentIndex].orEmpty()
  val isOverruled = draft.isOverruledByTyped(currentIndex)
  val builtAnswers = draft.values(ask.questions)
  val isComplete = draft.isComplete(ask.questions)
  val unansweredIndices = draft.unansweredIndices(ask.questions)
  val unansweredCount = unansweredIndices.size

  if (confirmingSkip) {
    FleetAlertDialog(
      onDismissRequest = { if (!isBusy) confirmingSkip = false },
      title = {
        Text(if (korean) "이 질문에 답하지 않을까요?" else "Skip this question?")
      },
      text = {
        Text(
          if (korean) "답하지 않으면 에이전트가 선택 없이 진행하거나 작업을 멈출 수 있어요."
          else "Without an answer, the agent may proceed without your choice or pause.",
        )
      },
      dismissButton = {
        TextButton(enabled = !isBusy, onClick = { confirmingSkip = false }) {
          Text(if (korean) "취소" else "Cancel")
        }
      },
      confirmButton = {
        TextButton(
          enabled = !isBusy,
          onClick = {
            confirmingSkip = false
            submitError = null
            scope.launch {
              submitError = onAnswer(null, false, null)
            }
          },
        ) {
          Text(
            text = if (korean) "답하지 않기" else "Skip",
            color = MaterialTheme.colorScheme.error,
            fontWeight = FontWeight.SemiBold,
          )
        }
      },
    )
  }

  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(18.dp),
    color = palette.floatingSurface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)),
    shadowElevation = 2.dp,
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      // Header row: Avatar + Badge + Speaker + `질문 i / N` stepper
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        MongleObjectiveAvatarView(
          objectiveId = ask.sessionId,
          avatarLooks = avatarLooks,
          fallbackInitial = ask.speakerName.firstOrNull()?.uppercaseChar()?.toString() ?: "C",
          size = 24.dp,
          state = MongleSpec.STATE_AWAITING,
          role = if (ask.isCommander) MongleSpec.ROLE_COMMANDER else MongleSpec.ROLE_MEMBER,
        )
        Surface(shape = RoundedCornerShape(999.dp), color = palette.statusWarnBg) {
          Text(
            text = if (korean) "질문" else "Question",
            color = palette.statusWarn,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
          )
        }
        Text(
          text = ask.speakerName,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = if (korean) "질문 ${currentIndex + 1} / $total" else "Question ${currentIndex + 1} / $total",
          style = MaterialTheme.typography.labelMedium,
          color = palette.secondaryText,
          maxLines = 1,
        )
        if (total > 1) {
          IconButton(
            onClick = { if (currentIndex > 0) currentIndex -= 1 },
            enabled = currentIndex > 0,
            modifier = Modifier.size(28.dp),
          ) {
            Icon(Icons.Rounded.ChevronLeft, contentDescription = null, modifier = Modifier.size(18.dp))
          }
          IconButton(
            onClick = { if (currentIndex < total - 1) currentIndex += 1 },
            enabled = currentIndex < total - 1,
            modifier = Modifier.size(28.dp),
          ) {
            Icon(Icons.Rounded.ChevronRight, contentDescription = null, modifier = Modifier.size(18.dp))
          }
        }
      }

      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      // Scrollable body: header + question + all options (label + description) + custom input
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(max = maxBodyHeight.coerceAtLeast(160.dp))
          .verticalScroll(rememberScrollState())
          .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (question != null) {
          if (question.header.isNotBlank()) {
            Text(
              text = question.header,
              style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
              color = palette.secondaryText,
            )
          }
          if (question.question.isNotBlank()) {
            Text(
              text = question.question,
              style = MaterialTheme.typography.bodyMedium,
              color = palette.primaryText,
            )
          }
          if (question.options.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
              for (opt in question.options) {
                val isSelected = opt.label in picked
                // Typed words override choices; do not highlight a choice as the active answer while typed text is non-blank.
                val showSelected = isSelected && !isOverruled
                Surface(
                  shape = RoundedCornerShape(12.dp),
                  color = if (showSelected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f) else palette.subtleSurface,
                  border = BorderStroke(
                    1.dp,
                    if (showSelected) MaterialTheme.colorScheme.primary else palette.hairline,
                  ),
                  modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(enabled = !isBusy, role = Role.Button) {
                      draft = draft.toggle(opt.label, currentIndex, question.multiSelect)
                      submitError = null
                    },
                ) {
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    if (question.multiSelect) {
                      Checkbox(
                        checked = showSelected,
                        onCheckedChange = null,
                        modifier = Modifier.padding(top = 1.dp).size(20.dp),
                      )
                    } else {
                      RadioButton(
                        selected = showSelected,
                        onClick = null,
                        modifier = Modifier.padding(top = 1.dp).size(20.dp),
                      )
                    }
                    Column(
                      modifier = Modifier.weight(1f),
                      verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                      Text(
                        text = opt.label,
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                        color = palette.primaryText,
                      )
                      if (opt.description.isNotBlank()) {
                        Text(
                          text = opt.description,
                          style = MaterialTheme.typography.bodySmall,
                          color = palette.secondaryText,
                        )
                      }
                    }
                  }
                }
              }
            }
          }
          OutlinedTextField(
            value = customText,
            onValueChange = {
              draft = draft.setTyped(it, currentIndex)
              submitError = null
            },
            enabled = !isBusy,
            placeholder = {
              Text(if (korean) "직접 답을 써 주세요" else "Type an answer of your own")
            },
            minLines = 1,
            maxLines = 4,
            modifier = Modifier.fillMaxWidth(),
          )
        }
        if (!submitError.isNullOrBlank()) {
          Text(
            text = submitError!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }

      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      // Fixed bottom action bar (always visible above keyboard)
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        if (total > 1 && unansweredCount > 0) {
          val firstMissing = unansweredIndices.firstOrNull()
          val missingNumbers = unansweredIndices.joinToString(", ") { "${it + 1}" }
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(8.dp))
              .clickable(enabled = firstMissing != null && firstMissing != currentIndex) {
                if (firstMissing != null) currentIndex = firstMissing
              }
              .padding(horizontal = 2.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            Text(
              text = if (korean) "아직 답하지 않은 질문 ${unansweredCount}개 (${missingNumbers}번)가 남았어요."
              else "$unansweredCount unanswered question(s) remaining (#$missingNumbers).",
              style = MaterialTheme.typography.labelSmall,
              color = palette.statusWarn,
              modifier = Modifier.weight(1f),
            )
            if (firstMissing != null && firstMissing != currentIndex) {
              Text(
                text = if (korean) "이동" else "Go",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(start = 8.dp),
              )
            }
          }
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          OutlinedButton(
            onClick = { confirmingSkip = true },
            enabled = !isBusy,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
          ) {
            Text(if (korean) "답하지 않기" else "Skip", fontSize = 13.sp)
          }
          Button(
            onClick = {
              submitError = null
              scope.launch {
                submitError = onAnswer(builtAnswers, false, null)
              }
            },
            enabled = !isBusy && isComplete,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
          ) {
            if (isBusy) {
              CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
            } else {
              Text(if (korean) "답 보내기" else "Send answer", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
          }
        }
      }
    }
  }
}

@Composable
private fun PlanReviewAskCard(
  ask: AgentChatAsk,
  avatarLooks: Map<String, AvatarLook>,
  korean: Boolean,
  isBusy: Boolean,
  maxBodyHeight: Dp,
  onAnswer: suspend (answers: List<String>?, approve: Boolean, message: String?) -> String?,
) {
  val palette = rememberHomePalette()
  val scope = rememberCoroutineScope()
  var revisionText by remember(ask.id) { mutableStateOf("") }
  var submitError by remember(ask.id) { mutableStateOf<String?>(null) }

  val truncatedMessage = CommanderChatProtocol.describeError("plan_truncated", 409, korean, CommanderChatFallbackError.ANSWER)

  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(18.dp),
    color = palette.floatingSurface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
    shadowElevation = 2.dp,
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      // Header row: Avatar + `계획 검토` badge + Speaker
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        MongleObjectiveAvatarView(
          objectiveId = ask.sessionId,
          avatarLooks = avatarLooks,
          fallbackInitial = ask.speakerName.firstOrNull()?.uppercaseChar()?.toString() ?: "C",
          size = 24.dp,
          state = MongleSpec.STATE_AWAITING,
          role = if (ask.isCommander) MongleSpec.ROLE_COMMANDER else MongleSpec.ROLE_MEMBER,
        )
        Surface(shape = RoundedCornerShape(999.dp), color = palette.statusAuroraBg) {
          Text(
            text = if (korean) "계획 검토" else "Plan review",
            color = palette.statusAurora,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
          )
        }
        Text(
          text = ask.speakerName,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = palette.primaryText,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }

      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      // Dedicated scrollable viewport displaying the FULL plan markdown without truncation.
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 72.dp, max = maxBodyHeight.coerceAtLeast(72.dp))
          .verticalScroll(rememberScrollState())
          .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (ask.truncated) {
          Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.errorContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text(
              text = truncatedMessage,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onErrorContainer,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
            )
          }
        }
        val fullPlan = ask.plan.orEmpty()
        if (fullPlan.isNotBlank()) {
          Surface(
            shape = RoundedCornerShape(12.dp),
            color = palette.subtleSurface,
            border = BorderStroke(0.5.dp, palette.hairline),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Box(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
              MarkdownBody(
                text = fullPlan,
                style = MaterialTheme.typography.bodyMedium,
                color = palette.primaryText,
              )
            }
          }
        }
      }

      HorizontalDivider(thickness = 0.5.dp, color = palette.hairline)

      // Fixed bottom action bar: revision field pinned above buttons so plan body stays visible above keyboard (matches iOS)
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        OutlinedTextField(
          value = revisionText,
          onValueChange = {
            revisionText = it
            submitError = null
          },
          enabled = !isBusy,
          placeholder = {
            Text(
              if (korean) "바꿀 점을 쓰면 계획을 고쳐 다시 내요"
              else "Ask for a change and the plan comes back revised",
            )
          },
          minLines = 1,
          maxLines = 3,
          modifier = Modifier.fillMaxWidth(),
        )
        if (!submitError.isNullOrBlank()) {
          Text(
            text = submitError!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          OutlinedButton(
            onClick = {
              val note = revisionText.trim()
              if (note.isEmpty()) return@OutlinedButton
              submitError = null
              scope.launch {
                val err = onAnswer(null, false, note)
                if (err == null) revisionText = "" else submitError = err
              }
            },
            enabled = !isBusy && revisionText.trim().isNotEmpty(),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
          ) {
            Text(if (korean) "수정 요청" else "Request changes", fontSize = 13.sp)
          }
          Spacer(Modifier.width(8.dp))
          Button(
            onClick = {
              submitError = null
              scope.launch {
                submitError = onAnswer(null, true, null)
              }
            },
            enabled = !isBusy && !ask.truncated && !ask.plan.isNullOrBlank(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
          ) {
            if (isBusy) {
              CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
            } else {
              Text(if (korean) "계획 승인" else "Approve plan", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
          }
        }
        if (!ask.truncated) {
          Text(
            text = if (korean) "승인하면 바로 시작해요" else "Approving starts the work",
            style = MaterialTheme.typography.labelSmall,
            color = palette.mutedText,
            modifier = Modifier.align(Alignment.End),
          )
        }
      }
    }
  }
}
