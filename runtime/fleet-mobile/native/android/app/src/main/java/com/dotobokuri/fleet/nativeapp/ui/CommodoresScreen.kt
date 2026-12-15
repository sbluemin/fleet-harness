package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.mongle.BindMongleRendererLifecycle
import com.dotobokuri.fleet.nativeapp.mongle.MongleAvatarView
import com.dotobokuri.fleet.nativeapp.ui.home.FleetHomeScreen
import com.dotobokuri.fleet.nativeapp.ui.home.HomeConnectionStatus
import com.dotobokuri.fleet.nativeapp.ui.home.HomeUiModel

@Composable
fun CommodoresScreen(state: FleetUiState.Connected, vm: FleetViewModel) {
  BindMongleRendererLifecycle()
  ConsoleManagerSheet(state, vm)
  if (!state.session.isValid) return

  val label = state.console.label
  FleetHomeScreen(
    model = HomeUiModel(
      activeConsoleId = state.activeConsoleId,
      accountKey = state.accountKey,
      consoleLabel = if (state.isReadOnly) "$label · ${ConnectionsStrings.forLocale().readOnly}" else label,
      connectionStatus = if (state.errorMessage == null) HomeConnectionStatus.LIVE else HomeConnectionStatus.FAILED,
      commodores = state.commodores,
      isLoading = state.isRefreshing && state.commodores.isEmpty(),
      isRefreshing = state.isRefreshing,
      errorMessage = state.errorMessage,
    ),
    onOpenConsoleManager = vm::openConsoleManager,
    onRefresh = vm::refresh,
    session = state.session,
    commodoreAvatar = { commodore ->
      // Bind renderer resources to the live session, not navigation or scroll state.
      key(state.sessionId, commodore.id) {
        MongleAvatarView(
          commodoreId = commodore.id,
          avatarLooks = state.avatarLooks,
          runPhase = commodore.runPhase,
          runStep = commodore.runStep,
          fallbackInitial = commodore.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "F",
          size = 44.dp,
        )
      }
    },
    conversationContent = { consoleId, commodoreId, _ ->
      val owner = state.commodores.firstOrNull { it.id == commodoreId }
      if (consoleId == state.activeConsoleId && owner != null) {
        Column(
          modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          when {
            state.errorMessage != null -> {
              Text(state.errorMessage, color = MaterialTheme.colorScheme.error)
              TextButton(onClick = vm::refresh, enabled = !state.isRefreshing) { Text("다시 시도") }
            }
            !owner.preview.isNullOrBlank() -> {
              Text("최근 메시지", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
              Text(owner.preview, modifier = Modifier.fillMaxWidth().padding(top = 12.dp))
            }
            state.isRefreshing -> CircularProgressIndicator()
            else -> Text("아직 대화가 없습니다.", color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    },
  )
}
