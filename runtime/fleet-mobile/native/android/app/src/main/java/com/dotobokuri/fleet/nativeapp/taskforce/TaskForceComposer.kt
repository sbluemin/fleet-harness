package com.dotobokuri.fleet.nativeapp.taskforce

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
    ConversationQuoteTray(state.quotes, strings.isKorean, editors, store::setQuotes)
    AttachmentDraftStrip(state = attachmentComposer, strings = attachmentStrings, onEdit = { editors.imageId = it })
    val launch = onLaunchPicker ?: rememberComposerPicker(attachmentComposer, attachmentStrings)
    val replacing = state.supersedesSeq != null
    ReferenceComposer(
      imageInput = attachmentComposer,
      document = state.document, candidates = candidates, onEdit = store::edit, accent = accent,
      placeholder = taskForceComposerPlaceholder(state.members, memberLabel),
      composerLabel = strings.composerAria, pickLabel = strings.pickRecipientAria, canSend = state.canSend,
      onSend = onSend,
      onPickerVisibility = onPickerVisibility,
      avatar = { member, size ->
        MongleAvatarView(member.id, avatarLooks, null, null, member.label.take(1), size = size)
      },
      tray = { TaskforceComposerTray(state, strings, memberLabel, store::toggleSupersedes, onJumpUnread) },
      leading = {
        var expanded by remember { mutableStateOf(false) }
        Box {
          IconButton(onClick = { expanded = true }, modifier = Modifier.size(40.dp)) {
            Icon(Icons.Outlined.Add, attachmentStrings.addImageLabel)
          }
          DropdownMenu(expanded, { expanded = false }, properties = PopupProperties(focusable = false)) {
            ImageMenuItems(attachmentComposer, attachmentStrings, launch) { expanded = false }
            PasteQuoteItem(strings.isKorean, store::addQuote) { expanded = false }
          }
        }
      },
      trailing = {
        if (replacing || state.entries.any { it.kind == "person" }) {
          IconButton(onClick = store::toggleSupersedes, modifier = Modifier.size(40.dp)) {
            Icon(Icons.Outlined.SwapHoriz, if (replacing) strings.cancelReplacement else strings.replacePrevious,
              modifier = Modifier.clip(CircleShape)
                .background(if (replacing) accent.button else MaterialTheme.colorScheme.surfaceVariant)
                .padding(6.dp).size(20.dp),
              tint = if (replacing) accent.icon else MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
        IconButton(onClick = onSend, enabled = state.canSend, modifier = Modifier.size(44.dp)) {
          Box(Modifier.size(34.dp).clip(CircleShape).background(
            accent.button.copy(alpha = if (state.canSend || state.isSending) 1f else 0.45f)),
            contentAlignment = Alignment.Center) {
            if (state.isSending) CircularProgressIndicator(Modifier.size(16.dp), color = accent.icon, strokeWidth = 2.dp)
            else Icon(Icons.Rounded.ArrowUpward, strings.sendAria, Modifier.size(18.dp), tint = accent.icon)
          }
        }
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
  if (groups.isEmpty() && state.supersedesSeq == null && state.unread == 0L) return
  Row(
    Modifier.fillMaxWidth().padding(start = 14.dp, top = 6.dp, end = 10.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (groups.isNotEmpty()) {
      Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        for ((kind, ids) in groups) {
          Text("${ids.joinToString(", ", transform = memberLabel)} · ${strings.progress(kind)}",
            style = MaterialTheme.typography.labelMedium,
            color = if (kind == TaskForceProgress.FAILED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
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
