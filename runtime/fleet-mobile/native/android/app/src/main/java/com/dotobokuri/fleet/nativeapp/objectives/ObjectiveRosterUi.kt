package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.dotobokuri.fleet.nativeapp.mongle.ListAvatar
import com.dotobokuri.fleet.nativeapp.ui.FleetMark
import com.dotobokuri.fleet.nativeapp.ui.FleetRow
import com.dotobokuri.fleet.nativeapp.ui.FleetRowMark
import com.dotobokuri.fleet.nativeapp.ui.FleetShape
import com.dotobokuri.fleet.nativeapp.ui.FleetTitle
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import com.dotobokuri.fleet.nativeapp.ui.label
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.size
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.mongle.MongleObjectiveAvatarView
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup

internal sealed interface RosterEditor {
  data class Details(val member: ObjectiveMemberItem?) : RosterEditor
  data class Remove(val member: ObjectiveMemberItem) : RosterEditor
  data class Model(
    val id: String?,
    val role: String,
    val initial: ObjectiveLaunch?,
    val activity: RosterActivity,
  ) : RosterEditor
}

private fun RosterActivity.label(ko: Boolean, failed: Boolean, count: Int?): String = when {
  this == RosterActivity.WORKING -> if (ko) "작업 중" else "Working"
  this == RosterActivity.AWAITING -> if (ko) "입력 대기" else "Awaiting input"
  failed -> if (ko) "실패" else "Failed"
  this == RosterActivity.ARCHIVED -> if (ko) "보관됨" else "Archived"
  this == RosterActivity.DORMANT -> if (ko) "휴면" else "Dormant"
  this == RosterActivity.IDLE -> if (ko) "대기" else "Idle"
  count != null -> if (ko) "임무 ${count}개" else "$count missions"
  else -> if (ko) "시작 전" else "Not started"
}

@Composable
internal fun ObjectiveRosterSection(
  objective: ObjectiveItem,
  sessions: Map<String, AgentSessionSnapshot>,
  strings: ObjectivesStrings,
  groups: List<ProfileModelGroup>,
  editable: Boolean,
  sending: Boolean,
  onEdit: (RosterEditor) -> Unit,
  onCancelNext: (String?) -> Unit,
  avatarLooks: Map<String, AvatarLook> = emptyMap(),
  onChat: ((memberId: String?) -> Unit)? = null,
) {
  val ko = strings.isKorean
  val counts = objective.missions.groupingBy { it.memberId }.eachCount()
  Column(Modifier.fillMaxWidth()) {
    RosterRow(
      avatarObjectiveId = objective.id,
      avatarRole = MongleSpec.ROLE_COMMANDER,
      avatarState = objective.commanderAvatarState(),
      avatarLooks = avatarLooks,
      role = strings.commanderRole,
      member = null,
      activity = sessions[objective.id].rosterActivity(objective.archived),
      failed = objective.commanderFailed,
      count = null,
      model = objective.commanderModel?.let { ObjectiveLaunch(it, objective.commanderEffort) },
      next = objective.commanderNext,
      showModel = objective.commanderStarted || objective.hasSession || objective.commanderNext != null,
      strings = strings, groups = groups, editable = editable, sending = sending,
      onEdit = onEdit, onCancelNext = onCancelNext,
      onChat = onChat?.let { fn -> { fn(null) } },
    )
    objective.members.forEach { member ->
      key(member.id) {
        val session = sessions[member.id]?.takeIf { member.sessionName != null }
        val activity = session.rosterActivity(objective.archived)
        val current = if (activity == RosterActivity.CLOSED) member.launch
          else member.model?.let { ObjectiveLaunch(it, member.effort) }
        RosterRow(
          avatarObjectiveId = member.id,
          avatarRole = MongleSpec.ROLE_MEMBER,
          avatarState = member.memberAvatarState(objective.isDone),
          avatarLooks = avatarLooks,
          role = member.role,
          member = member,
          activity = activity,
          failed = member.failed,
          count = counts[member.id] ?: 0,
          model = current,
          next = member.next,
          showModel = true,
          strings = strings, groups = groups, editable = editable, sending = sending,
          onEdit = onEdit, onCancelNext = onCancelNext,
          onChat = onChat?.let { fn -> { fn(member.id) } },
        )
      }
    }
    if (editable && !objective.isSolo && objective.members.size < MAX_OBJECTIVE_MEMBERS) {
      OutlinedButton(onClick = { onEdit(RosterEditor.Details(null)) }, enabled = !sending) {
        Icon(Icons.Outlined.Add, contentDescription = null)
        Text(if (ko) "구성원 추가" else "Add member")
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RosterRow(
  avatarObjectiveId: String,
  avatarRole: String,
  avatarState: String,
  avatarLooks: Map<String, AvatarLook>,
  role: String,
  member: ObjectiveMemberItem?,
  activity: RosterActivity,
  failed: Boolean,
  count: Int?,
  model: ObjectiveLaunch?,
  next: ObjectiveNextLaunch?,
  showModel: Boolean,
  strings: ObjectivesStrings,
  groups: List<ProfileModelGroup>,
  editable: Boolean,
  sending: Boolean,
  onEdit: (RosterEditor) -> Unit,
  onCancelNext: (String?) -> Unit,
  onChat: (() -> Unit)? = null,
) {
  val ko = strings.isKorean
  val colors = MaterialTheme.colorScheme
  val working = activity == RosterActivity.WORKING
  val broken = failed || member?.failure != null || member?.noReportTool == true || next?.failed != null
  var open by rememberSaveable(avatarObjectiveId) { mutableStateOf(false) }
  val face: @Composable () -> Unit = {
    ListAvatar(working) {
      MongleObjectiveAvatarView(
        objectiveId = avatarObjectiveId,
        avatarLooks = avatarLooks,
        fallbackInitial = role.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "C",
        size = 36.dp,
        state = avatarState,
        role = avatarRole,
      )
    }
  }
  FleetRow(
    title = role,
    onClick = { open = true },
    inPage = true,
    modifier = Modifier.semantics { stateDescription = activity.label(ko, failed, count) },
    leading = face,
    trailing = {
      if (activity == RosterActivity.AWAITING) FleetRowMark(FleetMark.NEEDS_YOU, FleetMark.NEEDS_YOU.label(ko))
      else if (broken) FleetRowMark(FleetMark.FAILED, if (failed) FleetMark.FAILED.label(ko) else if (ko) "확인 필요" else "Check")
      else Text(activity.label(ko, failed, count), style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, maxLines = 1)
    },
  )
  if (open) ModalBottomSheet(
    onDismissRequest = { open = false },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    shape = FleetShape.Sheet,
    containerColor = LocalFleetTokens.current.surfacePanel,
  ) {
  Column(
    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp).navigationBarsPadding(),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    FleetTitle(role, Modifier.align(Alignment.CenterHorizontally).semantics { heading() })
    if (onChat != null) {
      Button(onClick = { open = false; onChat() }, Modifier.fillMaxWidth()) { Text(if (ko) "$role 대화" else "Chat with $role") }
    }
    member?.sessionName?.takeUnless { it == role }?.let {
      Text(it, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
    }
    member?.brief?.let { Text(objectiveLinks(it), style = MaterialTheme.typography.bodySmall) }
    if (showModel) {
      val label = model?.description(ko, groups) ?: when {
        member != null && activity == RosterActivity.CLOSED -> if (ko) "라우팅" else "Routing"
        else -> if (ko) "기본 모델" else "Default model"
      }
      if (editable) {
        OutlinedButton(
          enabled = !sending,
          onClick = {
            val selected = next?.takeIf { it.failed == null }?.selection ?: model
            open = false
            onEdit(RosterEditor.Model(member?.id, role, selected, activity))
          },
        ) { Text((if (ko) "모델 · " else "Model · ") + label) }
      } else {
        Text(label, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
      }
    }
    if (next != null) {
      Surface(
        Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium,
        color = if (next.failed != null) colors.errorContainer else colors.secondaryContainer,
      ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          val title = when {
            next.failed != null -> if (ko) "모델 전환 실패" else "Model switch failed"
            else -> if (ko) "이번 턴 뒤 변경" else "After this turn"
          }
          Text("$title · ${next.selection.description(ko, groups)}", style = MaterialTheme.typography.labelLarge)
          if (next.failed != null) {
            Text(strings.describeServerErrorCode(next.failed), style = MaterialTheme.typography.bodySmall)
            next.cause?.let { DiagnosticDetails(if (ko) "전환 실패 원문" else "Switch failure details", it) }
          }
          if (editable) TextButton(enabled = !sending, onClick = { onCancelNext(member?.id) }) {
            Text(if (next.failed != null) strings.fileViewerCloseAria else if (ko) "예약 취소" else "Cancel switch")
          }
        }
      }
    }
    member?.failure?.let { failure ->
      val reason = when {
        failure.apiError == "usage_limit_reached" -> if (ko) "공급자 한도 소진" else "Provider usage limit reached"
        failure.error == "rate_limit" -> if (ko) "공급자 요청 제한" else "Provider rate limit"
        else -> null
      }
      val title = if (ko) "연속 실패 ${failure.count}회" else "Consecutive failures · ${failure.count}"
      Surface(Modifier.fillMaxWidth(), color = colors.errorContainer, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.padding(12.dp)) {
          DiagnosticDetails(listOfNotNull(title, reason).joinToString(" · "), failure.details)
        }
      }
    }
    if (member?.noReportTool == true) {
      Text(
        if (ko) "보고할 수 없습니다. 이 세션에 역할별 message 도구가 없습니다."
        else "This session cannot report because its role’s message tool is unavailable.",
        style = MaterialTheme.typography.bodySmall, color = colors.error,
      )
    }
    if (editable && member != null) {
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(enabled = !sending, onClick = { open = false; onEdit(RosterEditor.Details(member)) }) {
          Text(if (ko) "역할 · 브리프 편집" else "Edit role and brief")
        }
        TextButton(enabled = !sending, onClick = { open = false; onEdit(RosterEditor.Remove(member)) }) {
          Text(if (ko) "삭제" else "Remove", color = colors.error)
        }
      }
    }
  }
  }
}

@Composable
private fun DiagnosticDetails(title: String, raw: String) {
  var expanded by rememberSaveable { mutableStateOf(false) }
  Row(
    modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, enabled = raw.isNotEmpty()) { expanded = !expanded }
      .padding(vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
    if (raw.isNotEmpty()) Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null)
  }
  if (expanded) Text(raw, style = MaterialTheme.typography.bodySmall)
}
