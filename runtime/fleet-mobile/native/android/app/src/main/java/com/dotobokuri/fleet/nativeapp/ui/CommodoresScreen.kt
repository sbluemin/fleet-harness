package com.dotobokuri.fleet.nativeapp.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.dotobokuri.fleet.nativeapp.mongle.MongleSharedRenderer
import com.dotobokuri.fleet.nativeapp.connections.ConnectionsStrings
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreConversationScreen
import com.dotobokuri.fleet.nativeapp.conversation.RosterPrivacy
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
  RosterPrivacy(state, vm) { ConnectedHome(state, vm) }
}

@Composable
private fun ConnectedHome(state: FleetUiState.Connected, vm: FleetViewModel) {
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
      if (consoleId == state.activeConsoleId && owner != null && state.session.isValid &&
        state.accountKey == state.session.accountKey
      ) {
        val spec = MongleSharedRenderer.getInstance(LocalContext.current).spec
        val look = spec.resolveCommodoreLook(commodoreId, state.avatarLooks)
        CommodoreConversationScreen(
          consoleId = consoleId,
          commodoreId = commodoreId,
          session = state.session,
          commodoreName = owner.name,
          tone = look.tone ?: spec.preset(look.base).tone,
        )
      }
    },
  )
}
