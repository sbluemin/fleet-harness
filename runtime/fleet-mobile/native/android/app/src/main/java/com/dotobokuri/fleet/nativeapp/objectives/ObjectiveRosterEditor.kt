package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.FleetAlertDialog
import com.dotobokuri.fleet.nativeapp.ui.FleetModalSheet
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.ui.FleetSheetBar
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.profile.ProfileJsonParser
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class LaunchRoster(
  val groups: List<ProfileModelGroup>?,
  val error: String?,
  val retry: () -> Unit,
)

// Keep the display labels and editor options on the same session-scoped snapshot.
@Composable
internal fun rememberLaunchRoster(session: ConsoleSessionHandle?, strings: ObjectivesStrings): LaunchRoster {
  var reload by remember(session) { mutableIntStateOf(0) }
  var groups by remember(session) { mutableStateOf<List<ProfileModelGroup>?>(null) }
  var loadError by remember(session) { mutableStateOf<String?>(null) }

  LaunchedEffect(session, reload, strings.isKorean) {
    if (session == null || groups != null) return@LaunchedEffect
    loadError = null
    try {
      val response = session.readModelRoster("launch")
      if (response.status !in 200..299) throw ObjectiveActionException(httpStatus = response.status)
      val parsed = withContext(Dispatchers.Default) { ProfileJsonParser.parseModelRoster(response.body) }
      if (parsed.isEmpty()) loadError = if (strings.isKorean) "선택할 모델이 없습니다." else "No models available."
      else groups = parsed
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (e: Exception) {
      loadError = strings.describeActionError(e)
    }
  }

  return LaunchRoster(groups, loadError) { reload++ }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RosterEditorSheet(
  editor: RosterEditor,
  roster: LaunchRoster,
  strings: ObjectivesStrings,
  sending: Boolean,
  onDismiss: () -> Unit,
  onSave: suspend (RosterChange) -> Unit,
) {
  val ko = strings.isKorean
  val scope = rememberCoroutineScope()
  var saving by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val enabled = !sending && !saving
  fun submit(change: RosterChange) {
    if (!enabled || saving) return
    saving = true
    error = null
    scope.launch {
      try {
        onSave(change)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (e: Exception) {
        error = strings.describeActionError(e)
      } finally {
        saving = false
      }
    }
  }

  if (editor is RosterEditor.Remove) {
    val role = editor.member.role
    FleetAlertDialog(
      onDismissRequest = { if (enabled) onDismiss() },
      title = { Text(if (ko) "구성원을 삭제할까요?" else "Remove member?") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(if (ko) "‘$role’ 구성원을 삭제하면 맡았던 임무가 지휘관에게 돌아갑니다."
            else "Removing “$role” returns their missions to the Commander.")
          error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
      },
      confirmButton = {
        TextButton(enabled = enabled, onClick = { submit(RosterChange.Remove(editor.member.id)) }) {
          Text(if (ko) "삭제" else "Remove", color = MaterialTheme.colorScheme.error)
        }
      },
      dismissButton = { TextButton(enabled = enabled, onClick = onDismiss) { Text(strings.cancelButton) } },
    )
    return
  }

  val member = (editor as? RosterEditor.Details)?.member
  val modelEditor = editor as? RosterEditor.Model
  val adding = editor is RosterEditor.Details && member == null
  val allowsRouting = adding || modelEditor?.id != null
  var role by rememberSaveable { mutableStateOf(member?.role.orEmpty()) }
  var brief by rememberSaveable { mutableStateOf(member?.brief.orEmpty()) }
  var model by rememberSaveable { mutableStateOf(modelEditor?.initial?.model) }
  var effort by rememberSaveable { mutableStateOf(modelEditor?.initial?.effort) }
  var picked by rememberSaveable { mutableStateOf(false) }
  var showModels by rememberSaveable { mutableStateOf(modelEditor != null) }
  val groups = roster.groups
  // A running session may spell a scoped catalog id as provider/model. Send the roster's launch id.
  val selectedRow = remember(groups, model) {
    groups.orEmpty().launchRow(model)
  }
  val selection = selectedRow?.let { ObjectiveLaunch(it.modelId, effort) }
  val validChoice = when {
    model == null -> allowsRouting
    selectedRow == null -> false
    else -> effort == null || selectedRow.chips.any { it.effort == effort }
  }
  val canSave = when {
    modelEditor != null -> picked && validChoice && (allowsRouting || selection != modelEditor.initial)
    adding -> role.isNotBlank() && validChoice
    else -> role.isNotBlank() && (role.trim() != member?.role || brief.trim() != member.brief.orEmpty())
  }
  val title = when {
    adding -> if (ko) "구성원 추가" else "Add member"
    modelEditor != null -> if (ko) "모델 · 강도" else "Model and effort"
    else -> if (ko) "역할 · 브리프 편집" else "Edit role and brief"
  }
  val routing = if (ko) "라우팅" else "Routing"
  val auto = if (ko) "자동" else "Auto"
  FleetModalSheet(
    onDismissRequest = { if (enabled) onDismiss() },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
  ) {
    FleetSheetBar(
      title, Modifier.padding(horizontal = 8.dp),
      leading = { TextButton(enabled = enabled, onClick = onDismiss) { Text(strings.cancelButton) } },
      trailing = {
        TextButton(
          enabled = enabled && canSave,
          onClick = {
            submit(when {
              modelEditor != null -> RosterChange.SwitchModel(modelEditor.id, selection)
              member == null -> RosterChange.Add(role, brief, selection)
              else -> RosterChange.Edit(member, role, brief)
            })
          },
        ) { Text(if (saving) strings.workingStatus else strings.saveButton) }
      },
    )
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
      error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
      LazyColumn(
        Modifier.fillMaxWidth().weight(1f, fill = false).padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (modelEditor == null) {
          item {
            OutlinedTextField(
              value = role,
              onValueChange = { if (it.length <= MAX_MEMBER_ROLE) role = it },
              label = { Text(if (ko) "역할" else "Role") },
              singleLine = true,
              enabled = enabled,
              modifier = Modifier.fillMaxWidth(),
            )
          }
          item {
            OutlinedTextField(
              value = brief,
              onValueChange = { if (it.length <= MAX_MEMBER_BRIEF) brief = it },
              label = { Text(if (ko) "브리프" else "Brief") },
              supportingText = { Text("${brief.length} / $MAX_MEMBER_BRIEF") },
              enabled = enabled,
              minLines = 2, maxLines = 5,
              modifier = Modifier.fillMaxWidth(),
            )
          }
          if (adding) item {
            OutlinedButton(onClick = { showModels = !showModels }, enabled = enabled) {
              Text((if (ko) "모델 · " else "Model · ") + (selection?.description(ko, groups.orEmpty()) ?: routing))
            }
          }
        } else {
          item {
            Text(modelEditor.role, style = MaterialTheme.typography.titleSmall)
            model?.let {
              Text(ObjectiveLaunch(it, effort).description(ko, groups.orEmpty()), style = MaterialTheme.typography.bodySmall)
            }
            if (modelEditor.activity == RosterActivity.WORKING || modelEditor.activity == RosterActivity.AWAITING) {
              Text(if (ko) "작업 중에는 이번 턴이 끝난 뒤 변경됩니다." else "Changes apply after the current turn.",
                style = MaterialTheme.typography.bodySmall)
            }
          }
        }
        if (showModels) {
          if (allowsRouting) item {
            ModelOption(routing, model == null, enabled) {
              model = null
              effort = null
              picked = true
            }
          }
          if (roster.error != null) item {
            InlineErrorBanner(roster.error, strings.retry, roster.retry)
          } else if (groups == null) item { Text(strings.loading) }
          groups.orEmpty().forEach { group ->
            item { Text(group.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary) }
            items(group.rows) { row ->
              val selected = row == selectedRow
              ModelOption(row.label, selected, enabled) {
                picked = true
                if (!selected) {
                  model = row.modelId
                  effort = row.defaultEffort?.takeIf { value -> row.chips.any { it.effort == value } }
                }
              }
              if (selected && (row.chips.isNotEmpty() || effort != null)) {
                Row(
                  Modifier.horizontalScroll(rememberScrollState()),
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  FilterChip(
                    selected = effort == null,
                    onClick = {
                      picked = true
                      effort = null
                    },
                    enabled = enabled, label = { Text(auto) },
                  )
                  row.chips.forEach { chip ->
                    FilterChip(
                      selected = chip.effort == effort,
                      onClick = {
                        picked = true
                        effort = chip.effort
                      },
                      enabled = enabled, label = { Text(chip.label) },
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ModelOption(label: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
  Row(
    Modifier.fillMaxWidth()
      .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
      .padding(vertical = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    RadioButton(selected = selected, enabled = enabled, onClick = null)
    Text(label, style = MaterialTheme.typography.bodyMedium)
  }
}
