package com.dotobokuri.fleet.nativeapp.archivesearch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.dotobokuri.fleet.nativeapp.objectives.ObjectivesBoardController
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase

/** The login host supplies its borrowed board. Never bind or stop the board or TF connection here. */
@Composable
internal fun rememberArchiveSearchHomeAssembly(
  state: FleetUiState.Connected,
  boardController: ObjectivesBoardController?,
  onReturnToDeparture: (SearchReturnTarget) -> Unit,
  onExitDestination: () -> Unit,
  onClearReturnTarget: () -> Unit,
  onBindEntry: (ArchiveSearchHomeEntry?) -> Unit,
  theatersByCommodore: Map<String, List<SearchableTheater>> = emptyMap(),
  theaterNames: Map<String, String> = emptyMap(),
): ArchiveSearchHomeAssembly? {
  val session = state.session
  if (boardController == null || state.isReadOnly || !session.isValid) return null
  // Only the provider is keyed; do not remount Home, navigation, or the foreground event lease.
  return key(session, state.sessionId, boardController) {
    val scope = rememberCoroutineScope()
    val returned by rememberUpdatedState(onReturnToDeparture)
    val exited by rememberUpdatedState(onExitDestination)
    val cleared by rememberUpdatedState(onClearReturnTarget)
    val bind by rememberUpdatedState(onBindEntry)
    val theaters by rememberUpdatedState(theatersByCommodore)
    val names by rememberUpdatedState(theaterNames)
    var provider by remember { mutableStateOf<ArchiveSearchSessionProvider?>(null) }
    DisposableEffect(Unit) {
      val current = ArchiveSearchSessionProvider(
        scope = scope, session = session, sessionId = state.sessionId, boardController = boardController,
        onReturnToDeparture = { returned(it) }, onExitDestination = { exited() },
        onClearReturnTarget = { cleared() }, onBindEntry = { bind(it) },
        theatersByCommodore = { theaters }, theaterNames = { names },
      )
      provider = current
      onDispose { current.dispose() }
    }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val resumed = lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    val focused = LocalWindowInfo.current.isWindowFocused
    val verified = state.rosterValidation.phase == RosterValidationPhase.VERIFIED
    DisposableEffect(state.commodores, verified, state.managerVisible, resumed, focused) {
      provider?.update(
        commodores = state.commodores, rosterVerified = verified, isReadOnly = state.isReadOnly,
        isManagerVisible = state.managerVisible, isForeground = resumed, hasWindowFocus = focused,
      )
      onDispose { /* The provider, not a single roster update, owns cleanup. */ }
    }
    provider?.assembly
  }
}
