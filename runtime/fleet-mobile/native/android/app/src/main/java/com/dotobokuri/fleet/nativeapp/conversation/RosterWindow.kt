package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase

/** Main-thread, per-window exposure policy. The socket and roster belong to the login. */
internal class RosterWindow(
  private val session: ConsoleSessionHandle,
  private val sessionId: Long,
  private val current: () -> FleetUiState,
  private val acquire: () -> (() -> Unit)?,
) {
  // Identity matters even if another window kept the very same verified epoch alive.
  class Foreground(val floor: Long)

  var foreground by mutableStateOf<Foreground?>(null)
    private set
  private var release: (() -> Unit)? = null
  private var leaseFloor: Long? = null

  private fun activeLogin(): FleetUiState.Connected? = (current() as? FleetUiState.Connected)?.takeIf {
    it.session === session && it.sessionId == sessionId && session.isValid && !it.isReadOnly
  }

  fun resume(focused: Boolean = true) {
    if (release != null || activeLogin() == null) return
    val end = acquire() ?: return
    // The first lease reports GAP synchronously; a join deliberately does not.
    // A lifecycle collector can still be serving the version from before pause.
    val latest = activeLogin() ?: return end()
    release = end
    leaseFloor = latest.rosterValidation.epoch
    focusChanged(focused)
  }

  // Android can keep multiple windows RESUMED. Focus only governs this window's
  // pixels, not whether this login still has a foreground subscription.
  fun focusChanged(focused: Boolean) {
    if (!focused) {
      foreground = null
    } else if (foreground == null) {
      val floor = leaseFloor ?: return
      val latest = activeLogin() ?: return
      foreground = Foreground(maxOf(floor, latest.rosterValidation.epoch))
    }
  }

  fun pause() {
    foreground = null
    leaseFloor = null
    val end = release
    release = null
    end?.invoke()
  }

  /** Validate both at draw time and when its deferred callback actually runs. */
  fun afterDraw(
    turn: Foreground?,
    rendered: FleetUiState.Connected,
    drawnPhase: RosterValidationPhase,
    nextFrame: (() -> Unit) -> Unit,
    accept: () -> Unit,
  ) {
    if (phase(turn, rendered) != drawnPhase) return
    nextFrame { if (phase(turn, rendered) == drawnPhase) accept() }
  }

  fun phase(turn: Foreground?, rendered: FleetUiState.Connected): RosterValidationPhase? {
    if (turn == null || foreground !== turn) return null
    val live = activeLogin() ?: return null
    val stamp = rendered.rosterValidation
    if (rendered.session !== session || rendered.sessionId != sessionId || stamp.epoch < turn.floor ||
      stamp != live.rosterValidation || rendered.commodores != live.commodores) return null
    return stamp.phase
  }
}
