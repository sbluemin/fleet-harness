package com.dotobokuri.fleet.nativeapp.commanderchat.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderChatUiState
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderParticipantLifecycle
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderParticipantState
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSendAvailability
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSendResult
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSendTarget
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderSpeakerKind
import com.dotobokuri.fleet.nativeapp.commanderchat.CommanderTargetOutcome
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetDarkTheme

/**
 * Allowed board-level quick actions shown above the composer before a session starts.
 */
enum class CommanderBoardActionKind {
  COMMENCE,
  PLAN,
}

@Composable
internal fun CommanderChatComposerArea(
  objective: ObjectiveItem,
  uiState: CommanderChatUiState,
  textFieldValue: TextFieldValue,
  onTextFieldChange: (TextFieldValue) -> Unit,
  onSelectRecipient: (CommanderSendTarget) -> Unit,
  onSend: () -> Unit,
  onStopAll: () -> Unit,
  onDismissResult: () -> Unit,
  onBoardAction: ((CommanderBoardActionKind) -> Unit)?,
  recipientPickerOpen: Boolean,
  onRecipientPickerOpenChange: (Boolean) -> Unit,
  accentBubble: Color,
  accentButton: Color,
  accentIcon: Color,
  strings: CommanderChatStrings,
  attachmentComposer: com.dotobokuri.fleet.nativeapp.attachments.AttachmentComposerState? = null,
  attachmentStrings: com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings = com.dotobokuri.fleet.nativeapp.attachments.AttachmentStrings(),
  modifier: Modifier = Modifier,
) {
  val isSessionless = !objective.hasSession && !objective.commanderStarted
  val hasActiveWork = uiState.workingSpeakers.isNotEmpty() || uiState.awaitingSpeakers.isNotEmpty()
  val composerAllowed = uiState.canCompose && !objective.archived && !isSessionless
  val canWrite = composerAllowed && uiState.sessionsVerified && uiState.loadError == null &&
    !objective.hasLivePersonHold && !objective.isDone && objective.stoppedAt == null && !uiState.isStopping
  val draftAttachments = attachmentComposer?.items?.collectAsState()?.value ?: emptyList()
  val isBroadcast = uiState.selectedRecipient is CommanderSendTarget.All
  val singleTargetAttachmentsAllowed = attachmentComposer != null && canWrite && !isBroadcast
  val broadcastBlockedByAttachments = isBroadcast && draftAttachments.isNotEmpty()
  val canSend = canWrite && !broadcastBlockedByAttachments &&
    (uiState.canSendNow || (singleTargetAttachmentsAllowed && draftAttachments.isNotEmpty() && !uiState.isSending))

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 10.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    // Status / guard banners.
    if (uiState.isRevoked) {
      CommanderNoticeBanner(
        text = strings.revokedBanner,
        isError = true,
        dismissAria = null,
        onDismiss = null,
      )
    } else if (objective.archived) {
      CommanderNoticeBanner(
        text = strings.archivedBanner,
        isError = false,
        dismissAria = null,
        onDismiss = null,
      )
    } else if (uiState.readOnly) {
      CommanderNoticeBanner(
        text = strings.readOnlyBanner,
        isError = false,
        dismissAria = null,
        onDismiss = null,
      )
    }

    // Per-target send / stop result notices.
    val resultNotice = remember(uiState.lastSendResult, uiState.lastStopResult, uiState.participants, strings) {
      formatResultNotice(
        sendResult = uiState.lastSendResult,
        stopResult = uiState.lastStopResult,
        participants = uiState.participants,
        strings = strings,
      )
    }
    if (resultNotice != null) {
      CommanderNoticeBanner(
        text = resultNotice.first,
        isError = resultNotice.second,
        dismissAria = strings.dismissAria,
        onDismiss = onDismissResult,
      )
    }

    // Recipient picker overlay (above composer, closes first on Back).
    if (recipientPickerOpen && composerAllowed) {
      RecipientPickerCard(
        objective = objective,
        participants = uiState.participants,
        selected = uiState.selectedRecipient,
        strings = strings,
        onSelect = { target ->
          onSelectRecipient(target)
          onRecipientPickerOpenChange(false)
        },
        onDismiss = { onRecipientPickerOpenChange(false) },
      )
    }

    // Before session starts: show only allowed board actions (Commence / Plan) + hint.
    if (isSessionless && uiState.canCompose && !objective.archived) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (onBoardAction != null) {
          Surface(
            onClick = { onBoardAction(CommanderBoardActionKind.COMMENCE) },
            shape = RoundedCornerShape(999.dp),
            color = accentButton,
            modifier = Modifier.defaultMinSize(minHeight = 36.dp),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Icon(Icons.Outlined.PlayArrow, null, Modifier.size(16.dp), tint = accentIcon)
              Text(
                text = strings.boardStartAction(objective.members.size),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = accentIcon,
              )
            }
          }
          Surface(
            onClick = { onBoardAction(CommanderBoardActionKind.PLAN) },
            shape = RoundedCornerShape(999.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            modifier = Modifier.defaultMinSize(minHeight = 36.dp),
          ) {
            Box(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = strings.boardPlanAction,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface,
              )
            }
          }
        }
        Text(
          text = if (onBoardAction != null) strings.boardActionHint else strings.sessionlessHint,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }

    // Active-session recipient bar + Stop All control.
    if (!isSessionless && uiState.canCompose && !objective.archived) {
      val recipientLabel = recipientDisplayName(uiState.selectedRecipient, uiState.participants, strings)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Surface(
          onClick = { onRecipientPickerOpenChange(!recipientPickerOpen) },
          shape = RoundedCornerShape(999.dp),
          color = MaterialTheme.colorScheme.secondaryContainer,
          modifier = Modifier
            .defaultMinSize(minHeight = 32.dp)
            .semantics { contentDescription = strings.recipientPickerAria },
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Icon(
              Icons.Outlined.AlternateEmail,
              contentDescription = null,
              modifier = Modifier.size(14.dp),
              tint = MaterialTheme.colorScheme.onSecondaryContainer,
            )
            Text(
              text = recipientLabel,
              style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
              color = MaterialTheme.colorScheme.onSecondaryContainer,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }

        val restriction = when (uiState.targetAvailability) {
          CommanderSendAvailability.TARGET_DORMANT -> strings.dormantBadge
          CommanderSendAvailability.TARGET_INACTIVE, CommanderSendAvailability.NO_LIVE_TARGETS -> strings.inactiveBadge
          CommanderSendAvailability.APPROVAL_PENDING -> strings.awaitingApprovalBanner
          CommanderSendAvailability.UNKNOWN_MEMBER, CommanderSendAvailability.COMMODORE_OWNER_MISMATCH -> strings.recipientPickerTitle
          else -> null
        }
        if (restriction != null) {
          Text(restriction, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else if (uiState.selectedRecipient is CommanderSendTarget.All) {
          Text(
            text = strings.recipientAllNoAttachNote,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
        } else if (uiState.selectedRecipient is CommanderSendTarget.ExplicitCommodore) {
          Text(
            text = strings.recipientCommodoreNote,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
        } else {
          Spacer(Modifier.weight(1f))
        }

        if (hasActiveWork) {
          Surface(
            onClick = onStopAll,
            enabled = canWrite && !uiState.isSending,
            shape = RoundedCornerShape(999.dp),
            color = MaterialTheme.colorScheme.errorContainer,
            modifier = Modifier
              .defaultMinSize(minHeight = 32.dp)
              .semantics { contentDescription = strings.stopAllAria },
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Icon(
                Icons.Outlined.StopCircle,
                contentDescription = null,
                modifier = Modifier.size(15.dp),
                tint = MaterialTheme.colorScheme.onErrorContainer,
              )
              Text(
                text = strings.stopAllLabel,
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onErrorContainer,
              )
            }
          }
        }
      }
    }

    // Composer capsule (preserves Korean 2-beolsik TextFieldValue.composition).
    val dark = LocalFleetDarkTheme.current
    var focused by remember { mutableStateOf(false) }
    val recipientLabel = recipientDisplayName(uiState.selectedRecipient, uiState.participants, strings)
    val placeholder = when {
      uiState.readOnly -> strings.composerReadOnlyPlaceholder
      isSessionless -> strings.composerSessionlessPlaceholder
      else -> strings.composerPlaceholder(recipientLabel)
    }

    if (attachmentComposer != null && (draftAttachments.isNotEmpty() || attachmentComposer.errorMessage.collectAsState().value != null)) {
      com.dotobokuri.fleet.nativeapp.attachments.AttachmentDraftStrip(
        state = attachmentComposer,
        strings = attachmentStrings,
      )
    }

    Surface(
      modifier = Modifier.fillMaxWidth(),
      color = if (dark) Color(0xFF2C2C2C) else Color.White,
      shape = RoundedCornerShape(25.dp),
      border = BorderStroke(
        1.dp,
        if (focused) accentBubble else if (dark) Color(0xFF3D3D3D) else Color(0xFFD3D3D3),
      ),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(start = if (singleTargetAttachmentsAllowed) 6.dp else 16.dp, end = 2.dp, top = 2.dp, bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (singleTargetAttachmentsAllowed && attachmentComposer != null) {
          com.dotobokuri.fleet.nativeapp.attachments.AttachmentPickerButton(
            state = attachmentComposer,
            enabled = canWrite && !uiState.isSending,
            strings = attachmentStrings,
          )
        }
        Box(
          modifier = Modifier
            .weight(1f)
            .padding(vertical = 8.dp),
          contentAlignment = Alignment.CenterStart,
        ) {
          if (textFieldValue.text.isEmpty()) {
            Text(
              text = placeholder,
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          BasicTextField(
            value = textFieldValue,
            onValueChange = { next ->
              onTextFieldChange(next)
              if (composerAllowed && next.text.endsWith("@") && !textFieldValue.text.endsWith("@")) {
                onRecipientPickerOpenChange(true)
              }
            },
            enabled = composerAllowed,
            maxLines = 6,
            textStyle = MaterialTheme.typography.bodyMedium.copy(
              color = if (composerAllowed) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
              lineHeight = 22.sp,
            ),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier
              .fillMaxWidth()
              .onFocusChanged { focused = it.isFocused }
              .onPreviewKeyEvent { ev ->
                if (
                  ev.type == KeyEventType.KeyDown &&
                  (ev.key == Key.Enter || ev.key == Key.NumPadEnter) &&
                  !ev.isShiftPressed &&
                  textFieldValue.composition == null &&
                  canSend
                ) {
                  onSend()
                  true
                } else {
                  false
                }
              }
              .semantics { contentDescription = strings.composerAria },
          )
        }
        Spacer(Modifier.width(6.dp))
        IconButton(
          onClick = { if (canSend) onSend() },
          enabled = canSend,
          modifier = Modifier
            .size(48.dp)
            .semantics {
              contentDescription = if (uiState.isSending) strings.sendingAria else strings.sendAria
            },
        ) {
          Box(
            modifier = Modifier
              .size(34.dp)
              .clip(CircleShape)
              .background(accentButton.copy(alpha = if (canSend || uiState.isSending) 1f else 0.45f)),
            contentAlignment = Alignment.Center,
          ) {
            if (uiState.isSending) {
              CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            } else {
              Icon(
                imageVector = Icons.Rounded.ArrowUpward,
                contentDescription = null,
                modifier = Modifier.size(18.dp),
                tint = accentIcon.copy(alpha = if (canSend) 1f else 0.45f),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun RecipientPickerCard(
  objective: ObjectiveItem,
  participants: List<CommanderParticipantState>,
  selected: CommanderSendTarget,
  strings: CommanderChatStrings,
  onSelect: (CommanderSendTarget) -> Unit,
  onDismiss: () -> Unit,
) {
  Surface(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(16.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    shadowElevation = 4.dp,
  ) {
    Column(modifier = Modifier.padding(vertical = 8.dp)) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = strings.recipientPickerTitle,
          style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
          modifier = Modifier.weight(1f),
        )
        IconButton(
          onClick = onDismiss,
          modifier = Modifier.size(32.dp),
        ) {
          Icon(Icons.Outlined.Close, strings.dismissAria, Modifier.size(18.dp))
        }
      }

      RecipientOptionRow(
        label = strings.commanderRole,
        badge = null,
        selected = selected is CommanderSendTarget.Commander,
        onClick = { onSelect(CommanderSendTarget.Commander) },
      )

      val members = participants.filter {
        it.speaker.kind == CommanderSpeakerKind.MEMBER && !it.isHistorical && it.speaker.objectiveId != null
      }
      for (member in members) {
        val memberId = member.speaker.objectiveId ?: continue
        val badge = when {
          member.lifecycle == CommanderParticipantLifecycle.DORMANT -> strings.dormantBadge
          !member.chatActive -> strings.inactiveBadge
          else -> null
        }
        RecipientOptionRow(
          label = member.speaker.name,
          badge = badge,
          selected = selected is CommanderSendTarget.Member && selected.memberId == memberId,
          onClick = { onSelect(CommanderSendTarget.Member(memberId)) },
        )
      }

      RecipientOptionRow(
        label = strings.allParticipants,
        badge = null,
        selected = selected is CommanderSendTarget.All,
        onClick = { onSelect(CommanderSendTarget.All) },
      )

      RecipientOptionRow(
        label = strings.commodoreRole,
        badge = strings.recipientCommodoreNote,
        selected = selected is CommanderSendTarget.ExplicitCommodore,
        onClick = { onSelect(CommanderSendTarget.ExplicitCommodore(objective.commodoreId)) },
      )
    }
  }
}

@Composable
private fun RecipientOptionRow(
  label: String,
  badge: String?,
  selected: Boolean,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .defaultMinSize(minHeight = 44.dp)
      .background(if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f) else Color.Transparent)
      .clickable(role = Role.RadioButton, onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium.copy(
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
      ),
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (badge != null) {
      Text(
        text = badge,
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
internal fun CommanderNoticeBanner(
  text: String,
  isError: Boolean,
  dismissAria: String?,
  onDismiss: (() -> Unit)?,
) {
  val bg = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant
  val fg = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .semantics { liveRegion = LiveRegionMode.Polite },
    color = bg,
    shape = RoundedCornerShape(14.dp),
  ) {
    Row(
      modifier = Modifier.padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(18.dp), tint = fg)
      Spacer(Modifier.width(8.dp))
      Text(text, style = MaterialTheme.typography.bodySmall, color = fg, modifier = Modifier.weight(1f))
      if (dismissAria != null && onDismiss != null) {
        IconButton(onClick = onDismiss, modifier = Modifier.defaultMinSize(40.dp, 40.dp)) {
          Icon(Icons.Outlined.Close, dismissAria, Modifier.size(18.dp), tint = fg)
        }
      }
    }
  }
}

internal fun recipientDisplayName(
  target: CommanderSendTarget,
  participants: List<CommanderParticipantState>,
  strings: CommanderChatStrings,
): String = when (target) {
  CommanderSendTarget.Commander -> strings.commanderRole
  CommanderSendTarget.All -> strings.allParticipants
  is CommanderSendTarget.ExplicitCommodore -> strings.commodoreRole
  is CommanderSendTarget.Member -> participants
    .firstOrNull { it.speaker.objectiveId == target.memberId }
    ?.speaker?.name
    ?: strings.unknownRecipient
}

/**
 * Formats per-target send/stop results (`sent` / `skipped` / `failed`, `commanderNotified == false`,
 * `stopped` / `failed`) into a concise `(message, isWarning)` pair.
 */
internal fun formatResultNotice(
  sendResult: CommanderSendResult?,
  stopResult: CommanderSendResult?,
  participants: List<CommanderParticipantState>,
  strings: CommanderChatStrings,
): Pair<String, Boolean>? {
  fun nameOf(targetId: String): String =
    participants.firstOrNull { it.speaker.objectiveId == targetId }?.speaker?.name
      ?: if (targetId.startsWith("commodore:")) strings.commodoreRole else strings.unknownRecipient

  if (sendResult != null) {
    if (sendResult.errorCode == "broadcast_attachments_unsupported" || sendResult.errorCode == "attachment_all_blocked") {
      return strings.noticeAttachBlockedForAll to true
    }
    if (sendResult.targets.isEmpty()) return strings.noticeGenericSendError to true
    if (sendResult.target is CommanderSendTarget.ExplicitCommodore && sendResult.anySucceeded) {
      return strings.noticeSentToCommodore to false
    }
    if (sendResult.commanderNotifyFailed && sendResult.target is CommanderSendTarget.Member && sendResult.anySucceeded) {
      return strings.noticeCommanderNotNotified(nameOf(sendResult.target.memberId)) to true
    }
    fun recipients(outcome: CommanderTargetOutcome) = sendResult.targets
      .filter { it.outcome == outcome }
      .joinToString(", ") { target ->
        val detail = strings.targetReason(target.reason)?.let { " ($it)" }.orEmpty()
        nameOf(target.targetId) + detail
      }
    val sent = recipients(CommanderTargetOutcome.SENT)
    val failed = recipients(CommanderTargetOutcome.FAILED)
    val skipped = recipients(CommanderTargetOutcome.SKIPPED)
    val parts = buildList {
      if (sent.isNotEmpty()) add(strings.noticeDelivered(sent))
      if (failed.isNotEmpty()) add(strings.noticeSendFailed(failed))
      if (skipped.isNotEmpty()) add(strings.noticeSendSkipped(skipped))
    }
    if (parts.isEmpty()) return strings.noticeGenericSendError to true
    return parts.joinToString(" · ") to (failed.isNotEmpty() || skipped.isNotEmpty())
  }

  if (stopResult != null) {
    if (stopResult.errorCode != null) {
      return strings.noticeStopFailed(strings.allParticipants) to true
    }
    val stopped = stopResult.targets
      .filter { it.outcome == CommanderTargetOutcome.STOPPED }
      .map { nameOf(it.targetId) }
    val failed = stopResult.targets
      .filter { it.outcome == CommanderTargetOutcome.FAILED }
      .map { nameOf(it.targetId) }
    val parts = ArrayList<String>(2)
    if (stopped.isNotEmpty()) parts.add(strings.noticeStopped(stopped.joinToString(", ")))
    if (failed.isNotEmpty()) parts.add(strings.noticeStopFailed(failed.joinToString(", ")))
    if (parts.isNotEmpty()) return parts.joinToString(" · ") to failed.isNotEmpty()
    return strings.noticeStopNone to false
  }

  return null
}
