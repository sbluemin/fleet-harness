package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.layout.offset
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.heading
import com.dotobokuri.fleet.nativeapp.attention.rememberAttentionPalette
import com.dotobokuri.fleet.nativeapp.attention.AttentionFrame
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import com.dotobokuri.fleet.nativeapp.openui.MarkdownBody
import com.dotobokuri.fleet.nativeapp.ui.home.rememberHomePalette
import kotlinx.coroutines.launch

/**
 * B-04 Inline Question & Plan Approval card for `AgentChatAsk`. One surface, the same as a Commodore question.
 *
 * Parity guarantees:
 * - Question form: `질문 i / N` counter, full `header` + `question` text, all option
 *   `label` + `description`, single/multi select, free-text input, `답 보내기`, and `답하지 않기`
 *   with mandatory confirmation AlertDialog.
 * - Plan form: FULL plan markdown in a scrollable body (never truncated), `truncated == true` guard
 *   disabling `계획 승인` with console `planTruncated` copy, and a revision field.
 * - The body takes only the room the field and buttons leave, so those stay visible above the keyboard.
 */
@Composable
internal fun CommanderChatAskCard(
  ask: AgentChatAsk,
  korean: Boolean,
  isBusy: Boolean,
  maxBodyHeight: Dp,
  onAnswer: suspend (answers: List<String>?, approve: Boolean, message: String?) -> String?,
) {
  if (ask.form == "plan") {
    PlanReviewAskCard(
      ask = ask,
      korean = korean,
      isBusy = isBusy,
      maxBodyHeight = maxBodyHeight,
      onAnswer = onAnswer,
    )
  } else {
    QuestionAskCard(
      ask = ask,
      korean = korean,
      isBusy = isBusy,
      maxBodyHeight = maxBodyHeight,
      onAnswer = onAnswer,
    )
  }
}

/** What is being asked. The chat already names the Commander, so only someone else is named. */
@Composable
private fun AskHeading(ask: AgentChatAsk, kind: String, modifier: Modifier = Modifier) {
  Text(
    text = if (ask.isCommander) kind else "${ask.speakerName} · $kind",
    style = MaterialTheme.typography.bodySmall,
    color = rememberHomePalette().secondaryText,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
    modifier = modifier.semantics { heading() },
  )
}

@Composable
private fun AskTextField(value: String, placeholder: String, enabled: Boolean, onValueChange: (String) -> Unit) {
  OutlinedTextField(
    value = value,
    onValueChange = onValueChange,
    enabled = enabled,
    placeholder = { Text(placeholder, style = MaterialTheme.typography.bodySmall) },
    minLines = 1,
    maxLines = 3,
    shape = FleetShape.Card,
    modifier = Modifier.fillMaxWidth(),
  )
}

/** The one filled button of a card. */
@Composable
private fun AskPrimaryButton(label: String, enabled: Boolean, isBusy: Boolean, onClick: () -> Unit) {
  Button(onClick = onClick, enabled = enabled, modifier = Modifier.heightIn(min = 48.dp)) {
    if (isBusy) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
    else Text(label)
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

  AttentionFrame(isFramed = true, rememberAttentionPalette(), Modifier) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        val kind = if (korean) "질문" else "Question"
        AskHeading(ask, if (total > 1) "$kind ${currentIndex + 1} / $total" else kind, Modifier.weight(1f))
        if (total > 1) {
          IconButton(
            onClick = { if (currentIndex > 0) currentIndex -= 1 },
            enabled = currentIndex > 0,
            modifier = Modifier.size(40.dp),
          ) {
            Icon(Icons.Rounded.ChevronLeft, contentDescription = null, modifier = Modifier.size(20.dp))
          }
          IconButton(
            onClick = { if (currentIndex < total - 1) currentIndex += 1 },
            enabled = currentIndex < total - 1,
            modifier = Modifier.size(40.dp),
          ) {
            Icon(Icons.Rounded.ChevronRight, contentDescription = null, modifier = Modifier.size(20.dp))
          }
        }
      }

      // Scrollable body: header + question + all options (label + description) + custom input
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .heightIn(max = maxBodyHeight.coerceAtLeast(160.dp))
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (question != null) {
          if (question.header.isNotBlank()) {
            Text(
              text = question.header,
              style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
              color = palette.secondaryText,
            )
          }
          if (question.question.isNotBlank()) {
            Text(
              text = question.question,
              style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
              color = palette.primaryText,
            )
          }
          if (question.options.isNotEmpty()) {
            Column {
              for (opt in question.options) {
                // Typed words override choices; do not highlight a choice as the active answer while typed text is non-blank.
                val showSelected = opt.label in picked && !isOverruled
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clip(FleetShape.Card)
                    .clickable(enabled = !isBusy, role = if (question.multiSelect) Role.Checkbox else Role.RadioButton) {
                      draft = draft.toggle(opt.label, currentIndex, question.multiSelect)
                      submitError = null
                    }
                    .semantics(mergeDescendants = true) { selected = showSelected }
                    .heightIn(min = 48.dp)
                    .padding(vertical = 6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  if (question.multiSelect) Checkbox(checked = showSelected, onCheckedChange = null, modifier = Modifier.size(22.dp))
                  else RadioButton(selected = showSelected, onClick = null, modifier = Modifier.size(22.dp))
                  Column(Modifier.weight(1f)) {
                    Text(opt.label, style = MaterialTheme.typography.bodyLarge, color = palette.primaryText)
                    if (opt.description.isNotBlank()) {
                      Text(opt.description, style = MaterialTheme.typography.bodySmall, color = palette.secondaryText)
                    }
                  }
                }
              }
            }
          }
          AskTextField(
            value = customText,
            placeholder = if (korean) "직접 답을 써 주세요" else "Type an answer of your own",
            enabled = !isBusy,
          ) {
            draft = draft.setTyped(it, currentIndex)
            submitError = null
          }
        }
        if (!submitError.isNullOrBlank()) {
          Text(
            text = submitError!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }

      // Fixed bottom action bar (always visible above keyboard)
      Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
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
              .padding(vertical = 2.dp),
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
          TextButton(onClick = { confirmingSkip = true }, modifier = Modifier.offset(x = (-12).dp), enabled = !isBusy) {
            Text(if (korean) "답하지 않기" else "Skip")
          }
          AskPrimaryButton(if (korean) "답 보내기" else "Send answer", enabled = !isBusy && isComplete, isBusy = isBusy) {
            submitError = null
            scope.launch {
              submitError = onAnswer(builtAnswers, false, null)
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

  AttentionFrame(isFramed = true, rememberAttentionPalette(), Modifier) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      AskHeading(ask, if (korean) "계획 검토" else "Plan review")

      // Dedicated scrollable viewport displaying the FULL plan markdown without truncation.
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .heightIn(max = maxBodyHeight.coerceAtLeast(72.dp))
          .verticalScroll(rememberScrollState()),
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
          MarkdownBody(
            text = fullPlan,
            style = MaterialTheme.typography.bodyMedium,
            color = palette.primaryText,
          )
        }
      }

      // Fixed bottom action bar: revision field pinned above buttons so plan body stays visible above keyboard (matches iOS)
      Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        AskTextField(
          value = revisionText,
          placeholder = if (korean) "바꿀 점을 쓰면 계획을 고쳐 다시 내요" else "Ask for a change and the plan comes back revised",
          enabled = !isBusy,
        ) {
          revisionText = it
          submitError = null
        }
        if (!submitError.isNullOrBlank()) {
          Text(
            text = submitError!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
        if (!ask.truncated) {
          Text(
            text = if (korean) "승인하면 바로 시작해요" else "Approving starts the work",
            style = MaterialTheme.typography.bodySmall,
            color = palette.secondaryText,
          )
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          TextButton(
            onClick = {
              val note = revisionText.trim()
              if (note.isEmpty()) return@TextButton
              submitError = null
              scope.launch {
                val err = onAnswer(null, false, note)
                if (err == null) revisionText = "" else submitError = err
              }
            },
            modifier = Modifier.offset(x = (-12).dp),
            enabled = !isBusy && revisionText.trim().isNotEmpty(),
          ) {
            Text(if (korean) "수정 요청" else "Request changes")
          }
          AskPrimaryButton(
            if (korean) "계획 승인" else "Approve plan",
            enabled = !isBusy && !ask.truncated && !ask.plan.isNullOrBlank(),
            isBusy = isBusy,
          ) {
            submitError = null
            scope.launch {
              submitError = onAnswer(null, true, null)
            }
          }
        }
      }
    }
  }
}
