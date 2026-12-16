package com.dotobokuri.fleet.nativeapp.conversation

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase

/**
 * Main-thread, per-window exposure policy. The socket and roster belong to the login.
 *
 * A system picker the app itself opens (attach a photo) pauses the activity. An ordinary pause
 * releases the socket lease, which reports GAP and makes the return re-verify the roster behind the
 * "Checking the Commodore list" screen. Only while such a picker is up over a still-visible activity —
 * paused, not stopped — and only for [tripGraceMs] of [clock] (elapsed real time, so sleep counts), the
 * window hides its pixels at once but keeps the lease, so the return needs no re-verification.
 * ON_STOP always releases: going home or turning the screen off from the picker, or a picker that covers
 * the whole screen, is leaving as before. Such a return re-verifies behind a blank cover
 * ([quietRecovery]) instead of the list screen. An expired grace, a session invalidation, a dropped
 * socket (its GAP still applies) and disposal are ordinary pauses too.
 */
internal class RosterWindow(
  private val session: ConsoleSessionHandle,
  private val sessionId: Long,
  private val current: () -> FleetUiState,
  private val acquire: () -> (() -> Unit)?,
  private val clock: () -> Long = { android.os.SystemClock.elapsedRealtime() },
  private val tripGraceMs: Long = PICKER_TRIP_GRACE_MS,
) {
  // Identity matters even if another window kept the very same verified epoch alive.
  class Foreground(val floor: Long)

  var foreground by mutableStateOf<Foreground?>(null)
    private set
  private var release: (() -> Unit)? = null
  private var leaseFloor: Long? = null
  private var tripDeadline: Long? = null
  private var away = false

  /** The lease was released at ON_STOP during a trip: the return re-verifies without the list screen. */
  var quietRecovery by mutableStateOf(false)
    private set

  private fun activeLogin(): FleetUiState.Connected? = (current() as? FleetUiState.Connected)?.takeIf {
    it.session === session && it.sessionId == sessionId && session.isValid && !it.isReadOnly
  }

  fun resume(focused: Boolean = true) {
    if (away) {
      // Back from a picker trip: still inside the grace and on the same live lease, show again.
      val deadline = tripDeadline
      away = false
      tripDeadline = null
      if (release != null && deadline != null && clock() < deadline && activeLogin() != null) {
        focusChanged(focused)
        return
      }
      pause()
    }
    tripDeadline = null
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
      // Focus may return before ON_RESUME. Away from a trip, only the resume may show pixels again.
      if (away) return
      val floor = leaseFloor ?: return
      val latest = activeLogin() ?: return
      foreground = Foreground(maxOf(floor, latest.rosterValidation.epoch))
    }
  }

  /** The app is about to open a system picker from this resumed window. */
  fun beginTrip() {
    if (release != null && !away && activeLogin() != null) tripDeadline = clock() + tripGraceMs
  }

  /**
   * The picker answered, was cancelled or never opened. While still away the grace stands until the
   * resume that follows; a trip that never left ends here, so a later pause is an ordinary one.
   */
  fun endTrip() {
    if (!away) tripDeadline = null
  }

  /**
   * ON_PAUSE ([stopped] false) or ON_STOP ([stopped] true). Paused inside an unexpired trip, the lease
   * stays and only the pixels hide; returns the grace left (ms) for [expireTrip]. Otherwise an ordinary
   * pause, returning null.
   */
  fun pauseForLifecycle(stopped: Boolean): Long? {
    val deadline = tripDeadline
    val now = clock()
    val inTrip = deadline != null && now < deadline && release != null && activeLogin() != null
    if (inTrip && !stopped) {
      away = true
      foreground = null
      return deadline!! - now
    }
    pause()
    if (inTrip) quietRecovery = true
    return null
  }

  /** The roster verified again after a quiet return. */
  fun recovered() {
    quietRecovery = false
  }

  /** The grace ran out while away: release as an ordinary pause would have. */
  fun expireTrip() {
    val deadline = tripDeadline ?: return
    if (away && clock() >= deadline) pause()
  }

  fun pause() {
    away = false
    tripDeadline = null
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

/** How long a photo picker round trip may keep the live roster without re-verification. */
internal const val PICKER_TRIP_GRACE_MS = 90_000L
