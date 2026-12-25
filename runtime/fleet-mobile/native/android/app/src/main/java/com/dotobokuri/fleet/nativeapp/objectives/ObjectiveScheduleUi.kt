package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.ui.KeepTextSize
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

internal val CreationSaver = listSaver<CreationProgress?, String>(
  save = { if (it == null) emptyList() else listOf(it.id, it.title, (it.note != null).toString(), it.note.orEmpty(), it.dueDate.orEmpty()) },
  restore = { fields ->
    if (fields.isEmpty()) null else CreationProgress(
      fields[0], fields[1], fields[3].takeIf { fields[2].toBoolean() }, fields[4].ifEmpty { null },
    )
  },
)

internal typealias CreateObjective = suspend (ObjectiveCreation, CreationProgress?, (CreationProgress) -> Unit) -> Unit

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DueDateField(date: String?, strings: ObjectivesStrings, enabled: Boolean, onChange: (String?) -> Unit) {
  val ko = strings.isKorean
  var open by rememberSaveable { mutableStateOf(false) }
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
    OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.weight(1f)) {
      Text(if (date != null) strings.dueDateLabel(date) else if (ko) "마감일 설정" else "Set due date")
    }
    if (date != null) TextButton(onClick = { onChange(null) }, enabled = enabled) {
      Text(if (ko) "해제" else "Clear")
    }
  }
  if (open && enabled) {
    // Material dates are midnight UTC, independent of the phone's local offset.
    val initial = date?.let { runCatching { LocalDate.parse(it).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull() }
    val state = rememberDatePickerState(initialSelectedDateMillis = initial)
    val density = LocalDensity.current
    DatePickerDialog(
      onDismissRequest = { open = false },
      confirmButton = { KeepTextSize(density) {
        TextButton(
          enabled = state.selectedDateMillis != null,
          onClick = {
            state.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
            open = false
          },
        ) { Text(if (ko) "선택" else "Select") }
      } },
      dismissButton = { KeepTextSize(density) { TextButton(onClick = { open = false }) { Text(strings.cancelButton) } } },
    ) { KeepTextSize(density) { DatePicker(state = state, showModeToggle = false) } }
  }
}

@Composable
internal fun ObjectiveStartOptions(
  selected: ObjectiveStartMode,
  ko: Boolean,
  enabled: Boolean,
  onSelect: (ObjectiveStartMode) -> Unit,
) {
  Column {
    ObjectiveStartMode.entries.forEach { mode ->
      val label = when (mode) {
        ObjectiveStartMode.REGISTER -> if (ko) "등록만" else "Register only"
        ObjectiveStartMode.PLAN -> if (ko) "바로 구상" else "Plan now"
        ObjectiveStartMode.START -> if (ko) "바로 개시" else "Start now"
      }
      Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected == mode, enabled, Role.RadioButton) { onSelect(mode) },
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        RadioButton(selected = selected == mode, onClick = null, enabled = enabled)
        Text(label)
      }
    }
  }
}
