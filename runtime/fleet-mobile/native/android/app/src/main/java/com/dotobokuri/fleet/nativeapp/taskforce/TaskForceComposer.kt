package com.dotobokuri.fleet.nativeapp.taskforce

import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.material.icons.outlined.AlternateEmail
import com.dotobokuri.fleet.nativeapp.ui.FleetMenuItem
import com.dotobokuri.fleet.nativeapp.ui.FleetPopover
import com.dotobokuri.fleet.nativeapp.ui.WorkingLine
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Add
import androidx.compose.ui.window.PopupProperties
import com.dotobokuri.fleet.nativeapp.conversation.ComposerEditors
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuoteTray
import com.dotobokuri.fleet.nativeapp.conversation.PasteQuoteItem
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.attachments.*
import com.dotobokuri.fleet.nativeapp.conversation.ConversationAccent
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceCandidate
import com.dotobokuri.fleet.nativeapp.conversation.ReferenceComposer
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView

@Composable
internal fun TaskForceComposer(
  state: TaskForceRoomUiState,
  store: TaskForceRoomStore,
  accent: ConversationAccent,
  candidates: List<ReferenceCandidate>,
  avatarLooks: Map<String, AvatarLook>,
  memberLabel: (String) -> String,
  strings: TaskForceStrings,
  onPickerVisibility: (Boolean) -> Unit,
  onJumpUnread: () -> Unit,
  onRetryLoad: () -> Unit,
  onSend: () -> Unit,
  attachmentComposer: AttachmentComposerState,
  attachmentStrings: AttachmentStrings,
  editors: ComposerEditors,
  onLaunchPicker: ((ImageSource) -> Unit)?,
) {
  Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 6.dp)) {
    if (state.loadError != null && state.entries.isNotEmpty()) {
      ComposerNoticeBanner(strings.loadFailed, strings.retry, onRetryLoad)
    }
    when (state.sendStatus) {
      is TaskForceSendStatus.Failed -> ComposerNoticeBanner(strings.sendFailed, strings.retry, onSend)
      is TaskForceSendStatus.Uncertain -> ComposerNoticeBanner(strings.sendUncertain, strings.dismiss, store::dismissSendNotice)
      else -> Unit
    }
    state.staleRecipientIds.firstOrNull()?.let { id ->
      val label = state.document.chips.values.first { it.id == id }.label
      ComposerNoticeBanner(strings.staleRecipientBlocked(label), strings.removeRecipientAria(label)) {
        store.edit(state.document.remove(id))
      }
    }
    val busy = remember(state.room, state.entries) {
      state.room?.let { computeTaskforceMemberStatuses(it.members, state.entries, it.status, it.chainPaused) }.orEmpty()
    }.filterKeys { it == TaskForceProgress.REVIEWING || it == TaskForceProgress.WAITING }.values.flatten()
    if (busy.isNotEmpty()) {
      val names = busy.joinToString(", ", transform = memberLabel)
      WorkingLine(if (strings.isKorean) "$names 작업 중" else "$names working")
    }
    ConversationQuoteTray(state.quotes, strings.isKorean, editors, store::setQuotes)
    AttachmentDraftStrip(state = attachmentComposer, strings = attachmentStrings, onEdit = { editors.imageId = it })
    val launch = onLaunchPicker ?: rememberComposerPicker(attachmentComposer, attachmentStrings)
    val replacing = state.supersedesSeq != null
    var pickNonce by remember { mutableLongStateOf(0L) }
    ReferenceComposer(
      imageInput = attachmentComposer,
      document = state.document, candidates = candidates, onEdit = store::edit,
      placeholder = taskForceComposerPlaceholder(state.members, memberLabel),
      composerLabel = strings.composerAria, pickLabel = strings.pickRecipientAria, canSend = state.canSend,
      onSend = onSend,
      onPickerVisibility = onPickerVisibility,
      showAtButton = false,
      triggerAtNonce = pickNonce,
      avatar = { member, size ->
        MongleAvatarView(member.id, avatarLooks, null, null, member.label.take(1), size = size)
      },
      tray = { TaskforceComposerTray(state, strings, memberLabel, store::toggleSupersedes, onJumpUnread) },
      leading = {
        var expanded by remember { mutableStateOf(false) }
        Box {
          IconButton(onClick = { expanded = true }, modifier = Modifier.size(48.dp)) {
            Icon(Icons.Outlined.Add, if (strings.isKorean) "추가 동작" else "More actions")
          }
          FleetPopover(expanded, { expanded = false }) {
            FleetMenuItem(Icons.Outlined.AlternateEmail, strings.pickRecipientAria) { expanded = false; pickNonce += 1L }
            if (replacing || state.entries.any { it.kind == "person" }) {
              FleetMenuItem(Icons.Outlined.SwapHoriz, if (replacing) strings.cancelReplacement else strings.replacePrevious) {
                expanded = false
                store.toggleSupersedes()
              }
            }
            ImageMenuItems(attachmentComposer, attachmentStrings, launch) { expanded = false }
            PasteQuoteItem(strings.isKorean, store::addQuote) { expanded = false }
          }
        }
      },
      trailing = {
        com.dotobokuri.fleet.nativeapp.ui.ComposerAction(
          canSend = state.canSend, isSending = state.isSending, sendLabel = strings.sendAria, sendingLabel = strings.sendAria, onSend = onSend,
        )
      },
    )
  }
}

@Composable
private fun TaskforceComposerTray(
  state: TaskForceRoomUiState,
  strings: TaskForceStrings,
  memberLabel: (String) -> String,
  cancel: () -> Unit,
  jump: () -> Unit,
) {
  val room = state.room ?: return
  val groups = remember(room, state.entries) {
    computeTaskforceMemberStatuses(room.members, state.entries, room.status, room.chainPaused)
  }
  val failed = groups[TaskForceProgress.FAILED].orEmpty()
  if (failed.isEmpty() && state.supersedesSeq == null && state.unread == 0L) return
  Row(
    Modifier.fillMaxWidth().padding(start = 14.dp, top = 6.dp, end = 10.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (failed.isNotEmpty()) {
      Text(
        "${failed.joinToString(", ", transform = memberLabel)} · ${strings.progress(TaskForceProgress.FAILED)}",
        Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
      )
    } else if (state.supersedesSeq == null) Spacer(Modifier.weight(1f))
    state.supersedesSeq?.let { seq ->
      val excerpt = state.entries.find { it.seq == seq }?.let { extractTaskforceExcerpt(it.text, 24) }
      Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
        Row(Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer)
          .clickable(role = Role.Button, onClick = cancel).padding(horizontal = 10.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically) {
          Text(strings.replacing(excerpt?.ifBlank { null } ?: "#$seq"), Modifier.weight(1f, fill = false),
            color = MaterialTheme.colorScheme.onSecondaryContainer, style = MaterialTheme.typography.labelMedium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
          Icon(Icons.Outlined.Close, strings.cancelReplacement, Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSecondaryContainer)
        }
      }
    }
    if (state.unread > 0) {
      Text(strings.unread(state.unread), Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer)
        .clickable(role = Role.Button, onClick = jump).padding(horizontal = 10.dp, vertical = 8.dp),
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
    }
  }
}
