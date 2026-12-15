package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionCoordinator
import com.dotobokuri.fleet.nativeapp.connections.ConsoleState
import com.dotobokuri.fleet.nativeapp.connections.ConsoleStore
import com.dotobokuri.fleet.nativeapp.connections.ConsoleStoreLoadResult
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import com.dotobokuri.fleet.nativeapp.connections.PersistedConsoleRecord
import com.dotobokuri.fleet.nativeapp.connections.PersistedConsoleSnapshot
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.FAILED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.GAP
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFIED
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase.VERIFYING
import com.dotobokuri.fleet.nativeapp.ui.home.filterHomeCommodores
import com.dotobokuri.fleet.nativeapp.ui.home.homePreviewText
import com.dotobokuri.fleet.nativeapp.ui.home.selectRecentActivityCommodores
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.concurrent.thread
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class HomeRosterEventTest {
  private val first = CommodoreItem("a", "모바일", CommodoreStatus.IDLE, preview = "삭제할 문장", lastAt = 500L)
  private val other = first.copy(id = "b", name = "플랫폼", preview = "다른 대화", lastAt = 400L)
  private val fresh = first.copy(preview = "새 문장", lastAt = 700L)
  private val scope = CoroutineScope(Dispatchers.Unconfined)

  // Hold transport completions, not the state owner. Completing one step exposes
  // what was published before a queued follow-up can return.
  private val pending = ConcurrentLinkedQueue<Runnable>()
  private val io = object : CoroutineDispatcher() {
    override fun dispatch(context: CoroutineContext, block: Runnable) { pending.add(block) }
  }
  private fun drain() {
    repeat(20) { (pending.poll() ?: return).run() }
    fail("unexpected request loop")
  }

  private var response = listOf(first, other)
  private var failure: FleetErrorCode? = null
  private var grade = "full"
  private var listCalls = 0
  private var monitoringCalls = 0
  private val transport = object : ConsoleTransport {
    override fun join(target: SavedConsole, token: String?, deviceName: String, existingCookies: Map<String, String>) =
      JoinResult(cookies = existingCookies, access = grade)

    override fun fetchCommodores(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult {
      listCalls++
      failure?.let { throw FleetException(it) }
      return CommodoreListResult(response, cookies)
    }

    override fun fetchRoster(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult {
      monitoringCalls++
      return CommodoreListResult(listOf(other.copy(preview = null, lastAt = null)), cookies)
    }

    override fun fetchAvatars(target: SavedConsole, cookies: Map<String, String>) = emptyMap<String, AvatarLook>()
    override fun post(target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute, body: ByteArray,
      clientSendId: UUID?, request: RequestLifetime): ConsoleJSONResponse = error("Unexpected POST")
  }
  private val store = object : ConsoleStore {
    private val console = PersistedConsoleRecord("test", "account", "https://127.0.0.1:53201", "127.0.0.1",
      53201, "Test", "A".repeat(64), "fixture", ConsoleState.READY)
    override fun load() = ConsoleStoreLoadResult(PersistedConsoleSnapshot(listOf(console), console.id))
    override fun save(snapshot: PersistedConsoleSnapshot) = Unit
  }
  private val coordinator = ConsoleSessionCoordinator(scope, store, transport, { "Test" }, ioDispatcher = io)
  private val state get() = coordinator.uiState.value as FleetUiState.Connected
  private fun connect() {
    coordinator.initialize()
    drain()
  }
  @After fun cleanup() = scope.cancel()

  @Test fun clearWhileFetchingRedactsAllDerivedSurfacesUntilNewerList() {
    connect()
    coordinator.refresh()
    state.session.reportRosterEvent(HomeRosterEvent.CLEARED, "a")
    val redacted = first.copy(preview = null, lastAt = null)
    assertEquals(listOf(redacted, other), state.commodores)
    assertEquals("아직 대화가 없습니다", homePreviewText(state.commodores.first()))
    assertTrue(filterHomeCommodores(state.commodores, "삭제할").isEmpty())
    assertEquals(listOf(other), selectRecentActivityCommodores(state.commodores))
    assertEquals(1, pending.size)
    pending.remove().run() // old success
    assertEquals(redacted, state.commodores.first())
    response = listOf(fresh, other)
    drain()
    assertEquals(3, listCalls)
    assertEquals("새 문장", homePreviewText(state.commodores.first()))
    assertEquals(listOf(fresh), filterHomeCommodores(state.commodores, "새 문장"))
    assertEquals(response, selectRecentActivityCommodores(state.commodores))
  }

  @Test fun scopedDenialsKeepOtherOwnersAndRemovalDoesNotResurrect() {
    connect()
    for (event in listOf(HomeRosterEvent.FORBIDDEN, HomeRosterEvent.NOT_FOUND)) {
      val verified = state.rosterValidation
      state.session.reportRosterEvent(event, "a")
      assertEquals(verified, state.rosterValidation)
      assertEquals(listOf(first.copy(preview = null, lastAt = null), other), state.commodores)
      failure = FleetErrorCode.UNREACHABLE
      drain()
      assertEquals(verified, state.rosterValidation)
      assertNull(state.commodores.first().preview)
      failure = null
      coordinator.refresh()
      drain()
      assertEquals(response, state.commodores)
    }
    coordinator.refresh()
    state.session.reportRosterEvent(HomeRosterEvent.REMOVED, "a")
    assertEquals(listOf(other), state.commodores)
    drain() // even a full response still containing the deleted owner must not reinstate it
    assertEquals(listOf(other), state.commodores)
  }

  @Test fun identicalRowsSurviveConflationAndObserversShareOneVerification() {
    connect()
    val before = state
    val active = mutableListOf<FleetUiState.Connected>()
    val paused = mutableListOf<FleetUiState.Connected>()
    val resume = CompletableDeferred<Unit>()
    val connected = coordinator.uiState.filterIsInstance<FleetUiState.Connected>()
    scope.launch { connected.collect { active.add(it) } }
    scope.launch { connected.collect { paused.add(it); resume.await() } }

    before.session.reportRosterEvent(HomeRosterEvent.GAP)
    before.session.reportRosterEvent(HomeRosterEvent.READY)
    drain() // same non-empty response as before; the second observer misses both intermediate phases
    resume.complete(Unit)
    val after = state
    assertEquals(listOf(VERIFIED, GAP, VERIFYING, VERIFIED), active.map { it.rosterValidation.phase })
    assertTrue(active[1].rosterValidation.epoch > before.rosterValidation.epoch)
    assertTrue(active[2].rosterValidation.epoch > active[1].rosterValidation.epoch)
    assertEquals(active[2].rosterValidation.epoch, after.rosterValidation.epoch)
    for (snapshot in active.subList(1, 3)) {
      assertTrue(snapshot.commodores.all { it.preview == null && it.lastAt == null })
    }
    assertEquals(before.commodores, after.commodores)
    assertEquals(listOf(before, after), paused)
    assertEquals(2, listCalls)
  }

  @Test fun emptySuccessAndRetryDoNotDependOnRowsOrErrorText() {
    response = emptyList()
    connect()
    val initial = state.rosterValidation
    assertEquals(VERIFIED, initial.phase)
    state.session.reportRosterEvent(HomeRosterEvent.READY)
    val verifying = state.rosterValidation
    assertEquals(VERIFYING, verifying.phase)
    assertTrue(verifying.epoch > initial.epoch)
    failure = FleetErrorCode.UNREACHABLE
    drain()
    assertEquals(verifying.copy(phase = FAILED), state.rosterValidation)
    coordinator.clearError()
    assertEquals(FAILED, state.rosterValidation.phase)
    failure = null
    coordinator.refresh()
    val retry = state.rosterValidation
    assertEquals(VERIFYING, retry.phase)
    assertTrue(retry.epoch > verifying.epoch)
    drain()
    assertTrue(state.commodores.isEmpty())
    assertEquals(retry.copy(phase = VERIFIED), state.rosterValidation)
    coordinator.refresh()
    drain()
    assertTrue(state.rosterValidation.epoch > retry.epoch)
    assertEquals(VERIFIED, state.rosterValidation.phase)
  }

  @Test fun failedFullRefreshIsNotVerifiedByAnErrorDismissalOrAQueuedRetry() {
    connect()
    val previous = state.rosterValidation
    coordinator.refresh()
    failure = FleetErrorCode.UNREACHABLE
    drain()
    assertEquals(FAILED, state.rosterValidation.phase)
    coordinator.clearError()
    assertEquals(FAILED, state.rosterValidation.phase)
    state.session.reportRosterEvent(HomeRosterEvent.CHANGED, "a")
    assertEquals(VERIFYING, state.rosterValidation.phase)
    failure = null
    drain()
    assertEquals(VERIFIED, state.rosterValidation.phase)
    assertTrue(state.rosterValidation.epoch > previous.epoch)
  }

  @Test fun gapDiscardsLateSuccessAndLateFailureEvenAfterReady() {
    connect()
    val session = state.session
    for (staleError in listOf(null, FleetErrorCode.SESSION_ENDED)) {
      coordinator.refresh()
      session.reportRosterEvent(HomeRosterEvent.GAP)
      assertTrue(state.commodores.all { it.preview == null && it.lastAt == null })
      assertTrue(selectRecentActivityCommodores(state.commodores).isEmpty())
      session.reportRosterEvent(HomeRosterEvent.CHANGED, "a")
      session.reportRosterEvent(HomeRosterEvent.READY)
      val verifying = state.rosterValidation
      assertEquals(VERIFYING, verifying.phase)
      assertEquals(1, pending.size)
      failure = staleError
      pending.remove().run()
      assertEquals(verifying, state.rosterValidation)
      assertSame(session, state.session)
      assertNull(state.errorMessage)
      assertTrue(state.commodores.all { it.preview == null && it.lastAt == null })
      failure = FleetErrorCode.UNREACHABLE
      drain()
      assertNotNull(state.errorMessage)
      assertEquals(verifying.copy(phase = FAILED), state.rosterValidation)
      assertFalse(state.isRefreshing)
      assertTrue(state.commodores.all { it.preview == null && it.lastAt == null })
      failure = null
      response = listOf(fresh, other)
      session.reportRosterEvent(HomeRosterEvent.READY)
      assertEquals(VERIFYING, state.rosterValidation.phase)
      assertNull(state.commodores.first().preview)
      drain()
      assertEquals(VERIFIED, state.rosterValidation.phase)
      assertTrue(state.rosterValidation.epoch > verifying.epoch)
      assertEquals(response, state.commodores)
      assertNull(state.errorMessage)
    }
  }

  @Test fun gapDuringFirstListPreventsUnverifiedFirstPreview() {
    coordinator.initialize()
    pending.remove().run() // joined, initial list request not yet delivered
    val session = state.session
    assertEquals(VERIFYING, state.rosterValidation.phase)
    session.reportRosterEvent(HomeRosterEvent.GAP)
    drain()
    assertEquals(GAP, state.rosterValidation.phase)
    assertTrue(state.commodores.isEmpty())
    coordinator.refresh()
    session.reportRosterEvent(HomeRosterEvent.CHANGED, "a")
    assertTrue(pending.isEmpty())
    session.reportRosterEvent(HomeRosterEvent.READY)
    assertTrue(state.commodores.isEmpty())
    session.reportRosterEvent(HomeRosterEvent.CLEARED, "a")
    pending.remove().run() // pre-clear response cannot open the post-gap barrier
    assertEquals(VERIFYING, state.rosterValidation.phase)
    assertTrue(state.commodores.isEmpty())
    response = listOf(fresh, other)
    drain()
    assertEquals(VERIFIED, state.rosterValidation.phase)
    assertEquals(response, state.commodores)
    assertFalse(state.isRefreshing)
  }

  @Test fun concurrentChangesCoalesceAndDoNotStarveRunningRequest() {
    connect()
    val session = state.session
    coordinator.refresh()
    List(8) { thread { session.reportRosterEvent(HomeRosterEvent.CHANGED, "a") } }.forEach { it.join() }
    assertEquals(1, pending.size)
    response = listOf(fresh)
    pending.remove().run()
    assertEquals(response, state.commodores)
    response = listOf(fresh, other)
    drain()
    assertEquals(response, state.commodores)
    assertEquals(3, listCalls)
  }

  @Test fun invalidIdsStaleHandleAndMonitoringCannotStartFullReads() {
    connect()
    val old = state.session
    for (event in HomeRosterEvent.entries) {
      if (event == HomeRosterEvent.GAP || event == HomeRosterEvent.READY) {
        old.reportRosterEvent(event, "a")
      } else {
        old.reportRosterEvent(event)
        old.reportRosterEvent(event, "  ")
      }
    }
    assertTrue(pending.isEmpty())
    assertEquals(response, state.commodores)
    val oldSessionId = state.sessionId
    old.reportRosterEvent(HomeRosterEvent.READY)
    val delayed = pending.remove()
    coordinator.reopenConsole(old.activeConsoleId)
    pending.remove().run() // rejoined the same account with a new login
    assertNotSame(old, state.session)
    assertTrue(oldSessionId != state.sessionId)
    assertEquals(VERIFYING, state.rosterValidation.phase)
    delayed.run()
    old.reportRosterEvent(HomeRosterEvent.READY)
    assertEquals(VERIFYING, state.rosterValidation.phase)
    assertTrue(state.commodores.isEmpty())
    drain()
    val verified = state.rosterValidation
    assertEquals(VERIFIED, verified.phase)
    old.reportRosterEvent(HomeRosterEvent.REMOVED, "a")
    old.reportRosterEvent(HomeRosterEvent.GAP)
    assertEquals(verified, state.rosterValidation)
    assertEquals(response, state.commodores)
    assertTrue(pending.isEmpty())
    grade = "monitoring"
    coordinator.reopenConsole(old.activeConsoleId)
    drain()
    val monitoring = state
    assertTrue(monitoring.isReadOnly)
    assertNull(monitoring.commodores.single().preview)
    assertNull(monitoring.commodores.single().lastAt)
    state.session.reportRosterEvent(HomeRosterEvent.REMOVED, "b")
    state.session.reportRosterEvent(HomeRosterEvent.GAP)
    state.session.reportRosterEvent(HomeRosterEvent.READY)
    assertTrue(pending.isEmpty())
    assertEquals(monitoring, state)
    assertEquals(1, monitoringCalls)
    assertEquals(2, listCalls)
  }
}
