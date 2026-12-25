package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.openui.parseInline
import com.dotobokuri.fleet.nativeapp.openui.toAnnotated

@Composable
internal fun objectiveLinks(text: String): AnnotatedString {
  val colors = MaterialTheme.colorScheme
  return remember(text, colors) {
    parseInline(text).toAnnotated(colors.surfaceVariant, colors.primary)
  }
}

internal fun ObjectiveActor.label(ko: Boolean) = when (kind) {
  "commander" -> if (ko) "지휘관" else "Commander"
  "commodore" -> if (ko) "사령관" else "Commodore"
  "objectiveRecord" -> title ?: if (ko) "다른 세션" else "Another session"
  else -> if (ko) "사람" else "Human"
}

internal fun ObjectiveCriterionItem.sourceLabel(ko: Boolean): String {
  val author = by.label(ko)
  val source = when {
    by.kind == "commander" -> if (ko) "$author 제안" else "Proposed by $author"
    else -> if (ko) "$author 작성" else "Added by $author"
  }
  val approval = approvedBy?.label(ko) ?: return source
  return if (ko) "$source · $approval 승인" else "$source · Approved by $approval"
}

@Composable
internal fun ProposalNoteDialog(
  proposal: ObjectiveProposalItem,
  strings: ObjectivesStrings,
  sending: Boolean,
  error: String?,
  onDismiss: () -> Unit,
  onSave: (String) -> Unit,
) {
  val ko = strings.isKorean
  var draft by rememberSaveable(proposal.id) { mutableStateOf(proposal.annotation.orEmpty()) }
  FleetAlertDialog(
    onDismissRequest = { if (!sending) onDismiss() },
    title = { Text(if (ko) "기준 제안 메모" else "Proposal note") },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
          value = draft,
          onValueChange = { if (it.length <= 300) draft = it },
          enabled = !sending,
          minLines = 2,
          maxLines = 5,
          modifier = Modifier.fillMaxWidth(),
          label = { Text(if (ko) "메모" else "Note") },
          supportingText = { Text("${draft.length} / 300") },
        )
        if (error != null) Text(error, color = MaterialTheme.colorScheme.error)
        if (proposal.annotation != null) {
          TextButton(enabled = !sending, onClick = { onSave("") }) {
            Text(if (ko) "메모 삭제" else "Delete note", color = MaterialTheme.colorScheme.error)
          }
        }
      }
    },
    confirmButton = {
      TextButton(enabled = !sending && draft.trim() != proposal.annotation.orEmpty(), onClick = { onSave(draft) }) {
        Text(if (sending) strings.workingStatus else strings.saveButton)
      }
    },
    dismissButton = { TextButton(enabled = !sending, onClick = onDismiss) { Text(strings.cancelButton) } },
  )
}
