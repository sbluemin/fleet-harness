package com.dotobokuri.fleet.nativeapp.routines

import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.style.TextAlign
import com.dotobokuri.fleet.nativeapp.ui.FleetGroup
import com.dotobokuri.fleet.nativeapp.ui.FleetGroupDivider
import com.dotobokuri.fleet.nativeapp.ui.FleetIconButton
import com.dotobokuri.fleet.nativeapp.ui.FleetSheet
import com.dotobokuri.fleet.nativeapp.ui.FleetSheetAction
import com.dotobokuri.fleet.nativeapp.ui.FleetSpace
import com.dotobokuri.fleet.nativeapp.ui.LocalFleetTokens
import com.dotobokuri.fleet.nativeapp.ui.fleetSwitchColors
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommodoreRoutinesScreen(
  session: ConsoleSessionHandle,
  commodoreId: String,
) {
  val appLocale = com.dotobokuri.fleet.nativeapp.settings.rememberAppLocale()
  val controller = remember(session.sessionKey, commodoreId, appLocale) {
    CommodoreRoutinesController(
      session = session,
      commodoreId = commodoreId,
      strings = RoutinesStrings.current(appLocale),
    )
  }
  val state by controller.state.collectAsState()
  val strings = controller.strings
  val scope = rememberCoroutineScope()
  var selectedRoutineId by remember(session.sessionKey, commodoreId) { mutableStateOf<String?>(null) }

  LaunchedEffect(controller) {
    controller.load(isPullRefresh = false)
  }
  DisposableEffect(controller) {
    val detach = controller.observeRealtime(scope)
    onDispose { detach() }
  }

  val selectedRoutine = remember(state.routines, selectedRoutineId) {
    selectedRoutineId?.let { id -> state.routines.firstOrNull { it.id == id } }
  }

  Box(modifier = Modifier.fillMaxSize()) {
    when {
      state.isLoading && state.snapshot == null -> {
        Column(
          modifier = Modifier.fillMaxSize(),
          verticalArrangement = Arrangement.Center,
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
          Spacer(modifier = Modifier.height(12.dp))
          Text(
            text = strings.loading,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }

      state.snapshot == null && state.errorMessage != null -> {
        Column(
          modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
          verticalArrangement = Arrangement.Center,
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          Text(
            text = state.errorMessage.orEmpty(),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Spacer(modifier = Modifier.height(16.dp))
          Button(onClick = { scope.launch { controller.load(isPullRefresh = false) } }) {
            Text(text = strings.retry)
          }
        }
      }

      else -> {
        PullToRefreshBox(
          isRefreshing = state.isRefreshing,
          onRefresh = { scope.launch { controller.load(isPullRefresh = true) } },
          modifier = Modifier.fillMaxSize(),
        ) {
          LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = FleetSpace.Page, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            state.errorMessage?.let { errorText ->
              item(key = "error-banner") {
                StatusBanner(
                  message = errorText,
                  isError = true,
                  closeLabel = if (strings.isKorean) "닫기" else "Close",
                  onDismiss = controller::clearError,
                )
              }
            }

            state.notice?.let { noticeText ->
              item(key = "notice-banner") {
                StatusBanner(
                  message = noticeText,
                  isError = false,
                  closeLabel = if (strings.isKorean) "닫기" else "Close",
                  onDismiss = controller::clearNotice,
                )
              }
            }

            if (state.routines.isEmpty()) {
              item(key = "empty-card") {
                Column(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
                  verticalArrangement = Arrangement.spacedBy(8.dp),
                  horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                  Text(strings.emptyTitle, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
                  Text(
                    strings.emptyExample, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
                  )
                }
              }
            } else {
              item(key = "routines") {
                FleetGroup {
                  state.routines.forEachIndexed { index, routine ->
                    if (index > 0) FleetGroupDivider()
                    RoutineRow(
                      routine = routine,
                      scheduleText = RoutinesFormatter.scheduleWord(routine, strings, state.snapshot?.routineTimeZone),
                      isBusy = state.isBusy,
                      strings = strings,
                      onSelect = { selectedRoutineId = routine.id },
                      onToggle = { enabled -> scope.launch { controller.toggle(routine, enabled) } },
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

  if (selectedRoutine != null) {
    FleetSheet(selectedRoutine.name, { selectedRoutineId = null }) {
      RoutineDetailSheetContent(
        routine = selectedRoutine,
        nextRunAtMs = state.snapshot?.nextRunAtMs(selectedRoutine.id),
        timeZoneIdentifier = state.snapshot?.routineTimeZone,
        isBusy = state.isBusy,
        strings = strings,
        onToggle = { enabled ->
          scope.launch {
            if (controller.toggle(selectedRoutine, enabled)) {
              selectedRoutineId = null
            }
          }
        },
        onRunNow = {
          scope.launch {
            if (controller.runNow(selectedRoutine)) {
              selectedRoutineId = null
            }
          }
        },
        onRemove = {
          scope.launch {
            if (controller.remove(selectedRoutine)) {
              selectedRoutineId = null
            }
          }
        },
      )
    }
  }
}

@Composable
private fun StatusBanner(
  message: String,
  isError: Boolean,
  closeLabel: String,
  onDismiss: () -> Unit,
) {
  val tokens = LocalFleetTokens.current
  Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(
      message, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
      style = MaterialTheme.typography.bodySmall, color = if (isError) tokens.coralInk else tokens.textSecondary,
    )
    FleetIconButton(Icons.Filled.Close, closeLabel, onDismiss)
  }
}

/** A name, its schedule and the switch. Next and last runs are in the sheet. */
@Composable
private fun RoutineRow(
  routine: CommodoreRoutine,
  scheduleText: String,
  isBusy: Boolean,
  strings: RoutinesStrings,
  onSelect: () -> Unit,
  onToggle: (Boolean) -> Unit,
) {
  val tokens = LocalFleetTokens.current
  val toggleLabel = "${routine.name} · ${if (routine.enabled) strings.turnOff else strings.turnOn}"
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(role = Role.Button, onClick = onSelect)
      .heightIn(min = 64.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f)) {
      Text(
        routine.name, style = MaterialTheme.typography.bodyLarge,
        color = if (routine.enabled) tokens.textPrimary else tokens.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis,
      )
      Text(scheduleText, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
    }
    Switch(
      checked = routine.enabled,
      onCheckedChange = onToggle,
      enabled = !isBusy,
      colors = fleetSwitchColors(),
      modifier = Modifier.semantics { contentDescription = toggleLabel },
    )
  }
}

@Composable
private fun RoutineDetailSheetContent(
  routine: CommodoreRoutine,
  nextRunAtMs: Long?,
  timeZoneIdentifier: String?,
  isBusy: Boolean,
  strings: RoutinesStrings,
  onToggle: (Boolean) -> Unit,
  onRunNow: () -> Unit,
  onRemove: () -> Unit,
) {
  var armedForRemoval by remember(routine.id) { mutableStateOf(false) }

  Column(
    modifier = Modifier.fillMaxWidth().padding(horizontal = FleetSpace.Page),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
      DetailMetaRow(
        label = strings.scheduleLabel,
        value = RoutinesFormatter.scheduleWord(routine, strings, timeZoneIdentifier),
      )
      if (!timeZoneIdentifier.isNullOrBlank()) {
        DetailMetaRow(label = strings.timeZoneLabel, value = timeZoneIdentifier)
      }
      DetailMetaRow(
        label = strings.nextRunLabel,
        value = if (routine.enabled) {
          RoutinesFormatter.timeWord(nextRunAtMs, strings, timeZoneIdentifier)
        } else {
          strings.offLabel
        },
      )
      routine.lastRunAtMs?.let { lastRun ->
        DetailMetaRow(
          label = strings.lastRunLabel,
          value = RoutinesFormatter.timeWord(lastRun, strings, timeZoneIdentifier),
        )
      }
    }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(
        text = strings.taskLabel,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text(
        text = routine.task,
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurface,
      )
    }

  }
  Spacer(Modifier.height(8.dp))
  FleetSheetAction(
    if (routine.enabled) Icons.Filled.Pause else Icons.Filled.PlayArrow,
    if (routine.enabled) strings.turnOff else strings.turnOn, enabled = !isBusy,
  ) {
    armedForRemoval = false
    onToggle(!routine.enabled)
  }
  FleetSheetAction(Icons.Filled.Bolt, strings.runNow, enabled = !isBusy && routine.enabled) {
    armedForRemoval = false
    onRunNow()
  }
  FleetSheetAction(
    Icons.Filled.Delete, if (armedForRemoval) strings.confirmRemove else strings.remove, enabled = !isBusy, danger = true,
  ) { if (armedForRemoval) onRemove() else armedForRemoval = true }
}

@Composable
private fun DetailMetaRow(
  label: String,
  value: String,
) {
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.Top,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Spacer(modifier = Modifier.width(16.dp))
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurface,
    )
  }
}
