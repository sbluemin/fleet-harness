package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.remote.ComputerDirectory
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.decode
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectivesCodec
import com.dotobokuri.fleet.nativeapp.ui.home.prioritizeHomeObjectiveChips
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectivesLoader
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectivesState
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeActiveObjectivesTest {

  private fun newSession(
    accessGrade: String = ConsoleEntry.ACCESS_FULL,
    onPost: (ConsoleRoute, ByteArray) -> ConsoleJSONResponse = { _, _ ->
      ConsoleJSONResponse(200, """{"objectives":[]}""".toByteArray(Charsets.UTF_8))
    },
  ): ConsoleSessionHandle {
    val console = SavedConsole(
      origin = "https://console.test",
      hostname = "console.test",
      port = 443,
      label = "Test",
      fingerprint = "sha256/test",
    )
    val transport = object : ConsoleTransport {
      override fun post(
        target: SavedConsole,
        cookies: Map<String, String>,
        route: ConsoleRoute,
        body: ByteArray,
        clientSendId: UUID?,
        request: RequestLifetime,
      ): ConsoleJSONResponse = onPost(route, body)

      override fun join(
        target: SavedConsole,
        token: String?,
        deviceName: String,
        existingCookies: Map<String, String>,
      ): JoinResult = throw UnsupportedOperationException()

      override fun fetchCommodores(
        target: SavedConsole,
        cookies: Map<String, String>,
      ): CommodoreListResult = throw UnsupportedOperationException()

      override fun fetchRoster(
        target: SavedConsole,
        cookies: Map<String, String>,
      ): CommodoreListResult = throw UnsupportedOperationException()

      override fun fetchAvatars(
        target: SavedConsole,
        cookies: Map<String, String>,
      ): Map<String, AvatarLook> = emptyMap()
    }
    return ConsoleSessionHandle(
      activeConsoleId = "c-1",
      accountKey = "acct-1",
      sessionKey = "sess-1",
      accessGrade = accessGrade,
      target = console,
      client = transport,
      cookies = mapOf("fleet_session" to "ok"),
      onUnauthorized = {},
    )
  }

  private fun commodore(id: String, name: String = id): CommodoreItem =
    CommodoreItem(id = id, name = name, status = CommodoreStatus.IDLE)

  @Test
  fun codecMatchesMobileHomeActiveFilteringProgressAndSorting() {
    val requestJson = JSONObject(HomeActiveObjectivesCodec.encodeRequest("cm-1").toString(Charsets.UTF_8))
    assertEquals("cm-1", requestJson.getString("commodoreId"))
    assertEquals("ko", requestJson.getString("language"))

    val payload = JSONObject().put(
      "objectives",
      JSONArray()
        // Excluded: done
        .put(JSONObject("""{"id":"done-1","title":"완료","done":{"at":100},"commander":{"started":true}}"""))
        // Excluded: removed
        .put(JSONObject("""{"id":"rem-1","title":"정리됨","removed":{"at":100},"commander":{"started":true}}"""))
        // Excluded: archived
        .put(JSONObject("""{"id":"arc-1","title":"보관됨","archived":true,"commander":{"started":true}}"""))
        // Excluded from active chips: unrecorded & unstarted, but retained for remote-control name resolution
        .put(JSONObject("""{"id":"unrecorded-op","title":"Operator A","recorded":false,"commander":{"started":false},"commenced":false}"""))
        // Excluded: not started (fresh without person hold)
        .put(JSONObject("""{"id":"fresh-skip","title":"미착수","commander":{"started":false},"commenced":false}"""))
        // Included: commander started even while commodore is idle
        .put(
          JSONObject(
            """{
              "id":"idle-started",
              "title":"휴면 지휘관",
              "commander":{"started":true,"sessionName":null},
              "commenced":false,
              "boardUpdatedAt":300,
              "missions":[{"id":"m1","done":true},{"id":"m2","done":false},{"id":"m3","done":false}]
            }""",
          ),
        )
        // Included: running
        .put(
          JSONObject(
            """{
              "id":"run-1",
              "title":"실행 목표",
              "commander":{"started":true,"sessionName":"s1"},
              "commenced":true,
              "boardUpdatedAt":200,
              "missions":[{"id":"m1","done":true},{"id":"m2","done":true}]
            }""",
          ),
        )
        // Included: fresh with live criteria personHold -> AWAITING (ranks first)
        .put(
          JSONObject(
            """{
              "id":"await-hold",
              "title":"기준 확인",
              "commander":{"started":false},
              "criteriaProposals":[{"id":"p1"}],
              "personHolds":[{"target":"criteria","at":150,"settled":null}],
              "createdAt":150
            }""",
          ),
        ),
    ).toString().toByteArray(Charsets.UTF_8)

    val decoded = HomeActiveObjectivesCodec.decodeAll(payload, commodoreId = "cm-1", commodoreName = "모바일")
    val items = decoded.active
    assertEquals(listOf("await-hold", "run-1", "idle-started"), items.map { it.id })
    // Remote-control board metadata retains unrecorded, unstarted, and completed boards while excluding removed/archived.
    val rcBoardIds = decoded.remoteControlBoards.map { it.id }.toSet()
    assertTrue("unrecorded-op" in rcBoardIds)
    assertTrue("fresh-skip" in rcBoardIds)
    assertTrue("done-1" in rcBoardIds)
    assertTrue("rem-1" !in rcBoardIds)
    assertTrue("arc-1" !in rcBoardIds)
    val rcDirectory = ComputerDirectory(listOf(commodore("cm-1", "모바일")), decoded.remoteControlBoards)
    val opState = RemoteFeed.USE.decode(
      JSONObject("""{"computer":["unrecorded-op"],"computerOperators":[{"id":"op-1","objectiveId":"unrecorded-op","actor":"unrecorded-op"}]}"""),
      streamed = true,
    )!!
    val resolvedOp = opState.users(rcDirectory).single()
    assertEquals("Operator A", resolvedOp.name)
    assertEquals("cm-1", resolvedOp.commodoreId)
    assertEquals("op-1", resolvedOp.operatorId)
    assertEquals(HomeObjectiveTone.AWAITING, items[0].tone)
    assertEquals(null, items[0].progressLabel)
    assertEquals(HomeObjectiveTone.RUNNING, items[1].tone)
    assertEquals("2/2", items[1].progressLabel)
    assertEquals(HomeObjectiveTone.IDLE, items[2].tone)
    assertEquals("1/3", items[2].progressLabel)
    assertEquals("모바일", items[2].commodoreName)
    val waiting = items[2].withWaitingSessions(setOf(items[2].id))
    val idle = items[2].copy(id = "idle", progressLabel = "3/3", activityAt = 500)
    val chips = prioritizeHomeObjectiveChips(listOf(items[1], items[0], idle, waiting))
    assertEquals(listOf(waiting, items[0], idle), chips)
    val followup = HomeActiveObjectivesCodec.decode("""{"objectives":[{
      "id":"done","title":"Next","done":{"at":100},"dueDate":"2000-01-01",
      "followups":[{"state":"open"}],"personHolds":[{"target":"followup","settled":null}]
    }]}""".toByteArray(), "cm-1", "Owner").single()
    assertEquals("followup", followup.reviewKind)
    assertTrue(followup.hasPersonHold)
    assertEquals(null, followup.dueDate)
  }

  @Test
  fun monitoringSessionMakesNoRequestAndReportsUnavailable() = runBlocking {
    val calls = AtomicInteger(0)
    val session = newSession(accessGrade = ConsoleEntry.ACCESS_MONITORING) { _, _ ->
      calls.incrementAndGet()
      ConsoleJSONResponse(200, """{"objectives":[]}""".toByteArray(Charsets.UTF_8))
    }
    val loader = HomeActiveObjectivesLoader()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    try {
      loader.load(
        scope = scope,
        session = session,
        commodores = listOf(commodore("cm-1", "모바일")),
        rosterLoading = false,
        rosterError = null,
      )
      assertEquals(HomeActiveObjectivesState.Unavailable, loader.state.value)
      assertEquals(0, calls.get())
    } finally {
      loader.cancel()
      scope.cancel()
    }
  }

  @Test
  fun enforcesConcurrencyLimitAndSeparatesErrorFromEmpty() = runBlocking {
    val active = AtomicInteger(0)
    val peak = AtomicInteger(0)
    val fetched = AtomicInteger(0)
    val loader = HomeActiveObjectivesLoader(maxConcurrency = 3)
    val session = newSession()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    try {
      val roster = (1..43).map { commodore("cm-$it", "사령관 $it") }
      loader.load(
        scope = scope,
        session = session,
        commodores = roster,
        rosterLoading = false,
        rosterError = null,
        fetcher = { _, _ ->
          fetched.incrementAndGet()
          val now = active.incrementAndGet()
          peak.updateAndGet { prev -> if (now > prev) now else prev }
          delay(25)
          active.decrementAndGet()
          ConsoleJSONResponse(200, """{"objectives":[]}""".toByteArray(Charsets.UTF_8))
        },
      )
      val settled = withTimeout(5_000) {
        loader.state.first { it is HomeActiveObjectivesState.Ready }
      } as HomeActiveObjectivesState.Ready
      assertTrue("Peak concurrency ${peak.get()} exceeded 3", peak.get() <= 3)
      assertTrue(settled.items.isEmpty())
      assertEquals(roster.size, fetched.get())

      // All-failed load yields Error (not empty Ready)
      loader.load(
        scope = scope,
        session = session,
        commodores = listOf(commodore("cm-err")),
        rosterLoading = false,
        rosterError = null,
        fetcher = { _, _ -> throw FleetException(FleetErrorCode.UNREACHABLE) },
      )
      val failed = withTimeout(5_000) {
        loader.state.first { it is HomeActiveObjectivesState.Error }
      }
      assertTrue(failed is HomeActiveObjectivesState.Error)
    } finally {
      loader.cancel()
      scope.cancel()
    }
  }

  @Test
  fun lateResponseAfterNewGenerationOrSessionInvalidationIsIgnored() = runBlocking {
    val firstGate = CompletableDeferred<Unit>()
    val firstStarted = CompletableDeferred<Unit>()
    val loader = HomeActiveObjectivesLoader()
    val session = newSession()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    try {
      // Generation 1: stalls on gate
      loader.load(
        scope = scope,
        session = session,
        commodores = listOf(commodore("cm-old", "옛 사령관")),
        rosterLoading = false,
        rosterError = null,
        fetcher = { _, _ ->
          firstStarted.complete(Unit)
          firstGate.await()
          ConsoleJSONResponse(
            200,
            """{"objectives":[{"id":"stale","title":"늦은 응답","commander":{"started":true},"commenced":true}]}"""
              .toByteArray(Charsets.UTF_8),
          )
        },
      )
      withTimeout(2_000) { firstStarted.await() }

      // Generation 2: supersedes generation 1 immediately
      loader.load(
        scope = scope,
        session = session,
        commodores = listOf(commodore("cm-new", "새 사령관")),
        rosterLoading = false,
        rosterError = null,
        fetcher = { _, _ ->
          ConsoleJSONResponse(
            200,
            """{"objectives":[{"id":"fresh-win","title":"최신 목표","commander":{"started":true},"commenced":true}]}"""
              .toByteArray(Charsets.UTF_8),
          )
        },
      )
      val ready = withTimeout(5_000) {
        loader.state.first { it is HomeActiveObjectivesState.Ready }
      } as HomeActiveObjectivesState.Ready
      assertEquals(listOf("fresh-win"), ready.items.map { it.id })

      // Release stale response; state must stay on generation 2
      firstGate.complete(Unit)
      delay(40)
      val afterLate = loader.state.value as HomeActiveObjectivesState.Ready
      assertEquals(listOf("fresh-win"), afterLate.items.map { it.id })

      // Invalidate session mid-flight; cancelled and never overwrites
      val invalidGate = CompletableDeferred<Unit>()
      val invalidStarted = CompletableDeferred<Unit>()
      loader.load(
        scope = scope,
        session = session,
        commodores = listOf(commodore("cm-inv")),
        rosterLoading = false,
        rosterError = null,
        fetcher = { _, _ ->
          invalidStarted.complete(Unit)
          invalidGate.await()
          ConsoleJSONResponse(
            200,
            """{"objectives":[{"id":"post-invalid","title":"무효화 후","commander":{"started":true},"commenced":true}]}"""
              .toByteArray(Charsets.UTF_8),
          )
        },
      )
      withTimeout(2_000) { invalidStarted.await() }
      session.invalidate()
      invalidGate.complete(Unit)
      delay(40)
      assertTrue(loader.state.value !is HomeActiveObjectivesState.Ready)
    } finally {
      loader.cancel()
      scope.cancel()
    }
  }
}
