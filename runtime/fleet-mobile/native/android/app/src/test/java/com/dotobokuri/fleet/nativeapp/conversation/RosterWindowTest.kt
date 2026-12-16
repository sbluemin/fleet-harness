package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidation
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.FAILED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.GAP
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFIED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFYING
import com.dotobokuri.fleet.nativeapp.ui.home.filterHomeCommodores
import com.dotobokuri.fleet.nativeapp.ui.home.selectRecentActivityCommodores
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RosterWindowTest {
  private val target = SavedConsole("https://unused.invalid", "unused.invalid", 443, "Test", "0".repeat(64))
  private fun session(grade: String = "full") = ConsoleSessionHandle(
    "console", "account", "login", grade, target, FleetRemoteClient(), emptyMap(), onUnauthorized = {},
  )
  private val original = FleetUiState.Connected(
    console = target, commodores = emptyList(), session = session(), sessionId = 17L,
    rosterValidation = RosterValidation(9L, VERIFIED),
  )
  private var live: FleetUiState = original
  private val state get() = live as FleetUiState.Connected
  private fun publish(epoch: Long, phase: RosterValidationPhase) {
    live = state.copy(rosterValidation = RosterValidation(epoch, phase))
  }
  private fun window(acquire: () -> (() -> Unit)? = { {} }) =
    RosterWindow(state.session, state.sessionId, { live }, acquire)

  @Test fun floorIsCapturedAfterSynchronousGapEvenWhenCollectorSkipsToIdenticalEmptySuccess() {
    val window = window { publish(10L, GAP); {} }
    window.resume()
    val turn = requireNotNull(window.foreground)
    assertEquals(10L, turn.floor)
    assertNull(window.phase(turn, original))
    live = original // Neither a stale collector nor two matching pre-resume copies may win.
    assertNull(window.phase(turn, original))
    publish(11L, VERIFIED)
    assertEquals(original.commodores, state.commodores)
    assertNull(window.phase(turn, original))
    assertEquals(VERIFIED, window.phase(turn, state))
  }

  @Test fun permissionLossOrDifferentLoginBlocksEvenAnAlreadyDrawnVerifiedFrame() {
    val window = window()
    window.resume()
    val turn = window.foreground
    val frames = mutableListOf<() -> Unit>()
    var opened = false
    fun draw() = window.afterDraw(turn, original, VERIFIED, { frames.add(it) }) { opened = true }
    listOf(original.copy(sessionId = 18L), original.copy(session = session()), FleetUiState.Disconnected()).forEach {
      live = original
      draw()
      live = it
      assertNull(window.phase(turn, original))
      frames.removeAt(0)()
      assertFalse(opened)
    }
    live = original
    draw()
    original.session.invalidate()
    frames.removeAt(0)()
    draw()
    assertTrue(frames.isEmpty())
    assertFalse(opened)
    live = original.copy(session = session(), sessionId = 18L, rosterValidation = RosterValidation(1L, VERIFIED))
    val replacement = window()
    replacement.resume()
    assertEquals(1L, replacement.foreground?.floor)
    assertNull(window.phase(turn, state))
    assertNull(replacement.phase(turn, state))
    assertEquals(VERIFIED, replacement.phase(replacement.foreground, state))
  }

  @Test fun retryOrDismissalAndSocketReadyAreNotVerification() {
    val window = window()
    window.resume()
    val turn = window.foreground
    val frames = mutableListOf<() -> Unit>()
    var opened = false
    for ((epoch, phase) in listOf(10L to GAP, 11L to VERIFYING, 11L to FAILED, 12L to VERIFYING)) {
      live = original.copy(rosterValidation = RosterValidation(epoch, phase), errorMessage = null, isRefreshing = false)
      assertEquals(phase, window.phase(turn, state))
      window.afterDraw(turn, state, VERIFIED, { frames.add(it) }) { opened = true }
      assertTrue(frames.isEmpty())
      live = state.copy(managerVisible = true)
      assertEquals(phase, window.phase(turn, state))
    }
    publish(12L, VERIFIED)
    window.afterDraw(turn, state, VERIFIED, { frames.add(it) }) { opened = true }
    assertFalse(opened)
    frames.single()()
    assertTrue(opened)
  }

  @Test fun sameEpochRowRedactionOrNewerStampBetweenDrawAndNextFrameCannotUncoverOldData() {
    val owner = CommodoreItem("a", "모바일", CommodoreStatus.IDLE, preview = "73058241", lastAt = 10L)
    val other = owner.copy(id = "b", name = "플랫폼", preview = "16487305", lastAt = 5L)
    val before = original.copy(commodores = listOf(owner, other))
    live = before
    val window = window()
    window.resume()
    val turn = window.foreground
    val frames = mutableListOf<() -> Unit>()
    var opened = false
    fun draw() = window.afterDraw(turn, state, VERIFIED, { frames.add(it) }) { opened = true }
    draw()
    live = before.copy(commodores = listOf(owner.copy(preview = null, lastAt = null), other))
    assertNull(window.phase(turn, before))
    frames.removeAt(0)()
    assertFalse(opened)
    assertEquals(VERIFIED, window.phase(turn, state))
    val redacted = state
    draw()
    publish(15L, VERIFIED)
    frames.removeAt(0)()
    assertFalse(opened)
    live = state.copy(commodores = listOf(owner.copy(preview = "95812746", lastAt = 20L), other))
    draw()
    frames.removeAt(0)()
    assertTrue(opened)
    val rosters = listOf(before, redacted, state).map { it.commodores }
    fun hits(term: String) = rosters.map { filterHomeCommodores(it, term).map { item -> item.id } }
    assertEquals(listOf(listOf("a"), emptyList(), emptyList()), hits("73058241"))
    assertEquals(listOf(emptyList(), emptyList(), listOf("a")), hits("95812746"))
    assertEquals(List(3) { listOf("b") }, hits("16487305"))
    assertEquals(listOf(listOf("a", "b"), listOf("b"), listOf("a", "b")),
      rosters.map { rows -> selectRecentActivityCommodores(rows).map { it.id } })
  }

  @Test fun sameEpochRapidResumeCannotReuseFirstFrameOfPausedWindowOrInterruptAnotherWindow() = runBlocking {
    var connections = 0
    val events = mutableListOf<HomeRosterEvent>()
    val hub = CommodoreEventHub(
      eventsProvider = { flow { connections++; emit(ConversationEvent.Opened); awaitCancellation() } },
      reportRoster = { event, _ ->
        events.add(event)
        publish(state.rosterValidation.epoch + 1, if (event == HomeRosterEvent.GAP) GAP else VERIFYING)
      },
      isSessionValid = { true }, observeInvalidation = { {} },
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
    )
    val a = window(hub::acquireForegroundLease)
    val b = window(hub::acquireForegroundLease)
    a.resume()
    assertEquals(VERIFYING, a.phase(a.foreground, state))
    publish(state.rosterValidation.epoch, VERIFIED)
    b.resume()
    val old = b.foreground
    val frames = mutableListOf<() -> Unit>()
    var opened = false
    b.afterDraw(old, state, VERIFIED, { frames.add(it) }) { opened = true }
    b.pause(); b.pause()
    assertNull(b.phase(old, state))
    assertEquals(VERIFIED, a.phase(a.foreground, state))
    b.resume(); b.resume()
    assertNotSame(old, b.foreground)
    assertEquals(old?.floor, b.foreground?.floor)
    frames.removeAt(0)()
    assertFalse(opened)
    b.afterDraw(b.foreground, state, VERIFIED, { frames.add(it) }) { opened = true }
    frames.removeAt(0)()
    assertTrue(opened)
    assertEquals(1, connections)
    a.pause()
    assertTrue(hub.isReady)
    b.pause()
    assertEquals(listOf(HomeRosterEvent.GAP, HomeRosterEvent.READY, HomeRosterEvent.GAP), events)
    hub.invalidate()
  }

  @Test fun focusAndLifecycleCanArriveInEitherOrderWithoutReleasingAnActiveLease() {
    var leases = 0
    val window = window {
      leases++
      val end = { leases--; Unit }
      end
    }
    window.focusChanged(true)
    assertNull(window.foreground)
    window.resume(focused = false)
    assertNull(window.foreground)
    assertEquals(1, leases)
    window.focusChanged(true)
    val old = requireNotNull(window.foreground)
    val callbacks = mutableListOf<() -> Unit>()
    window.afterDraw(old, state, VERIFIED, { callbacks.add(it) }) { error("stale reveal") }
    window.focusChanged(false)
    assertNull(window.phase(old, state))
    assertEquals(1, leases)
    publish(12L, VERIFIED)
    window.focusChanged(true)
    callbacks.single()()
    assertEquals(1, leases)
    assertEquals(12L, window.foreground?.floor)
    assertEquals(VERIFIED, window.phase(window.foreground, state))
    assertNull(window.phase(window.foreground, original))
    window.pause()
    window.focusChanged(true)
    assertNull(window.foreground)
    assertEquals(0, leases)
  }

  @Test fun photoPickerOverTheAppKeepsTheLiveSocketButStopExpiryAndInvalidationStillReverify() = runBlocking {
    var connections = 0
    val events = mutableListOf<HomeRosterEvent>()
    val hub = CommodoreEventHub(
      eventsProvider = { flow { connections++; emit(ConversationEvent.Opened); awaitCancellation() } },
      reportRoster = { event, _ ->
        events.add(event)
        publish(state.rosterValidation.epoch + 1, if (event == HomeRosterEvent.GAP) GAP else VERIFYING)
      },
      isSessionValid = { true }, observeInvalidation = { {} },
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
    )
    var now = 1_000L
    val window = RosterWindow(state.session, state.sessionId, { live }, hub::acquireForegroundLease, clock = { now }, tripGraceMs = 90_000L)
    fun verifiedAgain() {
      publish(state.rosterValidation.epoch, VERIFIED)
      window.focusChanged(false); window.focusChanged(true)
      assertEquals(VERIFIED, window.phase(window.foreground, state))
      window.recovered()
      events.clear()
    }
    window.resume()
    verifiedAgain()

    // The picker sheet over the still-visible app: paused, never stopped. Pixels hide, the socket stays.
    window.beginTrip()
    window.focusChanged(false)
    assertEquals(90_000L, window.pauseForLifecycle(stopped = false))
    now += 30_000L
    window.endTrip()
    // Focus can come back before ON_RESUME; even inside the grace only the resume shows pixels.
    window.focusChanged(true)
    assertNull(window.foreground)
    window.resume(focused = true)
    assertEquals(VERIFIED, window.phase(window.foreground, state))
    assertEquals(emptyList<HomeRosterEvent>(), events)
    assertEquals(1, connections)
    assertFalse(window.quietRecovery)

    // Home or screen off from the picker (or a full-screen picker) stops the app: released as before,
    // and the return re-verifies behind a blank cover instead of the list screen.
    window.beginTrip()
    assertNotNull(window.pauseForLifecycle(stopped = false))
    assertNull(window.pauseForLifecycle(stopped = true))
    assertEquals(listOf(HomeRosterEvent.GAP), events)
    assertTrue(window.quietRecovery)
    window.resume()
    assertNotEquals(VERIFIED, window.phase(window.foreground, state))
    verifiedAgain()
    assertFalse(window.quietRecovery)

    // An ordinary leave is ordinary: released, and the list screen is not quieted.
    assertNull(window.pauseForLifecycle(stopped = false))
    assertEquals(listOf(HomeRosterEvent.GAP), events)
    assertFalse(window.quietRecovery)
    window.resume()
    verifiedAgain()

    // The sheet left open past the grace: the expiry releases while away.
    window.beginTrip()
    assertNotNull(window.pauseForLifecycle(stopped = false))
    now += 90_000L
    window.expireTrip()
    assertEquals(listOf(HomeRosterEvent.GAP), events)
    window.resume()
    assertNotEquals(VERIFIED, window.phase(window.foreground, state))
    verifiedAgain()

    // Expired with no expiry callback: the resume itself releases and re-verifies.
    window.beginTrip()
    assertNotNull(window.pauseForLifecycle(stopped = false))
    now += 120_000L
    window.resume()
    assertEquals(HomeRosterEvent.GAP, events.first())
    assertNotEquals(VERIFIED, window.phase(window.foreground, state))
    verifiedAgain()

    // A picker that never opened ends its trip, so the next pause is ordinary.
    window.beginTrip()
    window.endTrip()
    assertNull(window.pauseForLifecycle(stopped = false))
    assertEquals(listOf(HomeRosterEvent.GAP), events)
    window.resume()
    verifiedAgain()

    // Losing the login during a trip releases at once (RosterPrivacy's invalidation path is pause()).
    window.beginTrip()
    assertNotNull(window.pauseForLifecycle(stopped = false))
    window.pause()
    assertEquals(listOf(HomeRosterEvent.GAP), events)
    state.session.invalidate()
    window.resume()
    assertNull(window.foreground)
    hub.invalidate()
  }

  @Test fun offlineRetryWakesOnlyExistingWaitAndCannotQueueAnAttemptOrValidateRoster() = runBlocking {
    var attempts = 0
    val hub = CommodoreEventHub(
      eventsProvider = { flow {
        attempts++
        if (attempts == 1) throw java.io.IOException()
        emit(ConversationEvent.Opened)
        awaitCancellation()
      } },
      reportRoster = { event, _ ->
        publish(state.rosterValidation.epoch + 1, if (event == HomeRosterEvent.GAP) GAP else VERIFYING)
      },
      isSessionValid = { true }, observeInvalidation = { {} },
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      initialReconnectDelayMs = 60_000L,
    )
    val window = window(hub::acquireForegroundLease)
    window.resume()
    assertTrue(hub.canRetryConnection.value)
    assertEquals(GAP, window.phase(window.foreground, state))
    repeat(3) { hub.retryConnection() }
    withTimeout(2_000L) { while (!hub.isReady) yield() }
    assertFalse(hub.canRetryConnection.value)
    assertEquals(VERIFYING, window.phase(window.foreground, state))
    window.pause()
    hub.retryConnection()
    yield()
    assertEquals(2, attempts)
    assertFalse(hub.isReady)
    hub.invalidate()
  }

  @Test fun monitoringNeverLeasesAndAnInvalidatedAcquisitionReleasesImmediately() {
    live = original.copy(session = session("monitoring"))
    val monitor = window { error("unexpected lease") }
    monitor.resume()
    assertNull(monitor.foreground)
    live = original
    var released = 0
    val switching = window {
      live = FleetUiState.Disconnected()
      val end = { released++; Unit }
      end
    }
    switching.resume()
    switching.pause()
    assertNull(switching.foreground)
    assertEquals(1, released)
  }
}
