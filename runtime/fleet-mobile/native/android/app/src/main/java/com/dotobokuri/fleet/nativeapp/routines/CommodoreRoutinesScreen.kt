package com.dotobokuri.fleet.nativeapp.routines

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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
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
          Icon(
            imageVector = Icons.Filled.ErrorOutline,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(32.dp),
          )
          Spacer(modifier = Modifier.height(12.dp))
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
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            state.errorMessage?.let { errorText ->
              item(key = "error-banner") {
                StatusBanner(
                  message = errorText,
                  isError = true,
                  onDismiss = controller::clearError,
                )
              }
            }

            state.notice?.let { noticeText ->
              item(key = "notice-banner") {
                StatusBanner(
                  message = noticeText,
                  isError = false,
                  onDismiss = controller::clearNotice,
                )
              }
            }

            if (state.routines.isEmpty()) {
              item(key = "empty-card") {
                Surface(
                  shape = RoundedCornerShape(14.dp),
                  color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Text(
                      text = strings.emptyTitle,
                      style = MaterialTheme.typography.bodyMedium,
                      color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                      text = strings.emptyExample,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            } else {
              item(key = "summary-header") {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                  horizontalArrangement = Arrangement.SpaceBetween,
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(
                    text = strings.countSummary(
                      enabled = state.snapshot?.enabledCount ?: 0,
                      total = state.routines.size,
                    ),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  state.snapshot?.routineTimeZone?.let { tz ->
                    Text(
                      text = tz,
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }

              items(items = state.routines, key = { it.id }) { routine ->
                val timeZone = state.snapshot?.routineTimeZone
                val scheduleText = RoutinesFormatter.scheduleWord(routine, strings, timeZone)
                val nextRunText = if (routine.enabled) {
                  RoutinesFormatter.timeWord(state.snapshot?.nextRunAtMs(routine.id), strings, timeZone)
                    .takeIf { it != "—" }
                } else {
                  null
                }
                RoutineRowCard(
                  routine = routine,
                  scheduleText = scheduleText,
                  nextRunText = nextRunText,
                  isBusy = state.isBusy,
                  strings = strings,
                  onSelect = { selectedRoutineId = routine.id },
                  onToggle = { enabled ->
                    scope.launch { controller.toggle(routine, enabled) }
                  },
                )
              }
            }
          }
        }
      }
    }
  }

  if (selectedRoutine != null) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
      onDismissRequest = { selectedRoutineId = null },
      sheetState = sheetState,
    ) {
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
  onDismiss: () -> Unit,
) {
  val containerColor = if (isError) {
    MaterialTheme.colorScheme.errorContainer
  } else {
    MaterialTheme.colorScheme.secondaryContainer
  }
  val contentColor = if (isError) {
    MaterialTheme.colorScheme.onErrorContainer
  } else {
    MaterialTheme.colorScheme.onSecondaryContainer
  }
  Surface(
    shape = RoundedCornerShape(12.dp),
    color = containerColor,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector = if (isError) Icons.Filled.ErrorOutline else Icons.Filled.CheckCircle,
        contentDescription = null,
        tint = contentColor,
        modifier = Modifier.size(18.dp),
      )
      Spacer(modifier = Modifier.width(8.dp))
      Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = contentColor,
        modifier = Modifier.weight(1f),
      )
      IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
        Icon(
          imageVector = Icons.Filled.Close,
          contentDescription = null,
          tint = contentColor,
          modifier = Modifier.size(16.dp),
        )
      }
    }
  }
}

@Composable
private fun RoutineRowCard(
  routine: CommodoreRoutine,
  scheduleText: String,
  nextRunText: String?,
  isBusy: Boolean,
  strings: RoutinesStrings,
  onSelect: () -> Unit,
  onToggle: (Boolean) -> Unit,
) {
  val toggleLabel = "${routine.name} · ${if (routine.enabled) strings.turnOff else strings.turnOn}"
  Surface(
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surface,
    tonalElevation = 1.dp,
    modifier = Modifier
      .fillMaxWidth()
      .alpha(if (routine.enabled) 1f else 0.72f)
      .clickable(onClick = onSelect),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 14.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = routine.name,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.Medium,
            color = if (routine.enabled) {
              MaterialTheme.colorScheme.onSurface
            } else {
              MaterialTheme.colorScheme.onSurfaceVariant
            },
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (!routine.enabled) {
            Surface(
              shape = RoundedCornerShape(999.dp),
              color = MaterialTheme.colorScheme.surfaceVariant,
            ) {
              Text(
                text = strings.offBadge,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
          }
        }
        Text(
          text = scheduleText,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (nextRunText != null) {
          Text(
            text = "${strings.nextRunLabel} · $nextRunText",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f),
          )
        }
      }
      Spacer(modifier = Modifier.width(12.dp))
      Switch(
        checked = routine.enabled,
        onCheckedChange = onToggle,
        enabled = !isBusy,
        modifier = Modifier.semantics { contentDescription = toggleLabel },
      )
    }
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
    modifier = Modifier
      .fillMaxWidth()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = 20.dp)
      .padding(bottom = 28.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = routine.name,
      style = MaterialTheme.typography.titleMedium,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurface,
    )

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

    HorizontalDivider()

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(
        text = strings.taskLabel,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text(
        text = routine.task,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurface,
      )
    }

    HorizontalDivider()

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      FilledTonalButton(
        onClick = {
          armedForRemoval = false
          onToggle(!routine.enabled)
        },
        enabled = !isBusy,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Icon(
          imageVector = if (routine.enabled) Icons.Filled.Pause else Icons.Filled.PlayArrow,
          contentDescription = null,
          modifier = Modifier.size(18.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(text = if (routine.enabled) strings.turnOff else strings.turnOn)
      }

      OutlinedButton(
        onClick = {
          armedForRemoval = false
          onRunNow()
        },
        enabled = !isBusy && routine.enabled,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Icon(
          imageVector = Icons.Filled.Bolt,
          contentDescription = null,
          modifier = Modifier.size(18.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(text = strings.runNow)
      }

      if (armedForRemoval) {
        Button(
          onClick = onRemove,
          enabled = !isBusy,
          colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.error,
            contentColor = MaterialTheme.colorScheme.onError,
          ),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Icon(
            imageVector = Icons.Filled.Delete,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(text = strings.confirmRemove)
        }
      } else {
        OutlinedButton(
          onClick = { armedForRemoval = true },
          enabled = !isBusy,
          colors = ButtonDefaults.outlinedButtonColors(
            contentColor = MaterialTheme.colorScheme.error,
          ),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Icon(
            imageVector = Icons.Filled.Delete,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(text = strings.remove)
        }
      }
    }
  }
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
