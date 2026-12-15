package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreRunPhase
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ObjectivesBrowserTest {

  private class FakeSessionBinding(
    override val activeConsoleId: String = "console-1",
    override val accountKey: String = "acc-1",
    override val sessionKey: String = "sess-1",
    override val accessGrade: String = ConsoleEntry.ACCESS_FULL,
    valid: Boolean = true,
  ) : ObjectivesSessionBinding {
    private val validFlag = AtomicBoolean(valid)
    private val callbacks = mutableListOf<() -> Unit>()

    override val isValid: Boolean get() = validFlag.get()

    override fun onInvalidate(cancel: () -> Unit): () -> Unit {
      val runNow = synchronized(callbacks) {
        if (!validFlag.get()) {
          true
        } else {
          callbacks.add(cancel)
          false
        }
      }
      if (runNow) cancel()
      return { synchronized(callbacks) { callbacks.remove(cancel) } }
    }

    fun invalidate() {
      val pending = synchronized(callbacks) {
        validFlag.set(false)
        callbacks.toList().also { callbacks.clear() }
      }
      pending.forEach { it() }
    }
  }

  private class FakeHubBinding(initialReady: Boolean = true) : ObjectivesHubBinding {
    @Volatile override var isReady: Boolean = initialReady
    private val subs = mutableListOf<Pair<String, (HubSignal) -> Unit>>()

    val subscriberCount: Int
      get() = synchronized(subs) { subs.size }

    override fun subscribe(commodoreId: String, receive: (HubSignal) -> Unit): () -> Unit {
      val entry = commodoreId to receive
      synchronized(subs) { subs.add(entry) }
      return { synchronized(subs) { subs.remove(entry) } }
    }

    fun emitAll(signal: HubSignal) {
      if (signal == HubSignal.Ready) isReady = true
      if (signal == HubSignal.Gap) isReady = false
      val snapshot = synchronized(subs) { subs.toList() }
      snapshot.forEach { it.second(signal) }
    }

    fun emitFor(commodoreId: String, signal: HubSignal) {
      val snapshot = synchronized(subs) { subs.filter { it.first == commodoreId } }
      snapshot.forEach { it.second(signal) }
    }
  }

  private fun awaitCondition(timeoutMs: Long = 3_000, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < deadline) {
      if (predicate()) return
      Thread.sleep(10)
    }
    assertTrue("Timed out waiting for condition", predicate())
  }

  private fun objectiveJson(
    id: String,
    commodoreId: String = "c1",
    theaterId: String = "t1",
    title: String = "Objective $id",
    commenced: Boolean = false,
    hasSession: Boolean = false,
    commanderStarted: Boolean = false,
    awaitingReview: Boolean = false,
    doneAt: Long? = null,
    archived: Boolean = false,
    recorded: Boolean? = true,
    removed: Boolean = false,
    personHoldTarget: String? = null,
    missionsDone: Int = 0,
    missionsTotal: Int = 0,
  ): JSONObject {
    val missions = JSONArray()
    for (i in 0 until missionsTotal) {
      missions.put(
        JSONObject()
          .put("id", "m-$id-$i")
          .put("title", "Mission ${i + 1}")
          .put("text", "Details for mission ${i + 1}")
          .put("done", i < missionsDone)
          .put("prerequisites", JSONArray())
          .put("records", JSONArray())
          .put("seen", 0),
      )
    }
    val holds = JSONArray()
    if (personHoldTarget != null) {
      holds.put(
        JSONObject()
          .put("target", personHoldTarget)
          .put("reason", "Needs human review")
          .put("at", 1000L)
          .put("settled", JSONObject.NULL),
      )
    }
    return JSONObject().apply {
      put("id", id)
      put("commodoreId", commodoreId)
      put("theaterId", theaterId)
      put("title", title)
      put("note", "Brief for $id")
      put("createdAt", 1_000L)
      put("boardUpdatedAt", 2_000L)
      put("archived", archived)
      put("hasSession", hasSession)
      put("commenced", commenced)
      put("planning", false)
      put("awaitingHandoff", false)
      put("awaitingReview", awaitingReview)
      put("commander", JSONObject().put("started", commanderStarted).put("sessionName", if (commanderStarted) "cmd-$id" else JSONObject.NULL))
      put("done", if (doneAt != null) JSONObject().put("at", doneAt) else JSONObject.NULL)
      put("removed", if (removed) JSONObject().put("at", 3_000L) else JSONObject.NULL)
      if (recorded != null) put("recorded", recorded)
      put("missions", missions)
      put("criteria", JSONArray())
      put("criteriaProposals", JSONArray())
      put("members", JSONArray())
      put("decisions", JSONArray())
      put("results", JSONArray())
      put("personHolds", holds)
    }
  }

  private fun stateResponse(vararg objectives: JSONObject): ConsoleJSONResponse {
    val arr = JSONArray()
    objectives.forEach { arr.put(it) }
    val body = JSONObject()
      .put("objectives", arr)
      .put("launch", JSONObject().put("available", true))
      .toString()
      .toByteArray(Charsets.UTF_8)
    return ConsoleJSONResponse(200, body)
  }

  @Test
  fun parserEnforcesAffiliationFiltersHiddenItemsAndClassifiesFourColumns() {
    val req = JSONObject(ObjectivesResponseParser.buildStateRequestBody("c1", "ko").decodeToString())
    assertEquals("c1", req.getString("commodoreId"))
    assertEquals("ko", req.getString("language"))

    val resp = stateResponse(
      objectiveJson("fresh-1", commodoreId = "c1", commanderStarted = false, hasSession = false, missionsDone = 0, missionsTotal = 3),
      objectiveJson("active-1", commodoreId = "c1", commenced = true, commanderStarted = true, missionsDone = 2, missionsTotal = 4),
      objectiveJson("review-1", commodoreId = "c1", commenced = true, commanderStarted = true, awaitingReview = true),
      objectiveJson("review-hold", commodoreId = "c1", commenced = true, commanderStarted = true, awaitingReview = false, personHoldTarget = "review")
        .put("awaitingReview", true),
      objectiveJson("done-1", commodoreId = "c1", commenced = true, commanderStarted = true, doneAt = 5_000L, missionsDone = 2, missionsTotal = 2),
      // Must be rejected / filtered:
      objectiveJson("foreign-1", commodoreId = "c2", commanderStarted = true),
      objectiveJson("removed-1", commodoreId = "c1", removed = true),
      objectiveJson("unrecorded-1", commodoreId = "c1", recorded = false),
      objectiveJson("archived-1", commodoreId = "c1", archived = true, doneAt = 4_000L),
    )

    val snapshot = ObjectivesResponseParser.parseStateResponse(resp.body, expectedCommodoreId = "c1")
    assertEquals(1, snapshot.rejectedForeignCount)
    assertEquals(3, snapshot.filteredDeletedOrUnlistedCount)
    assertEquals(listOf("fresh-1", "active-1", "review-1", "review-hold", "done-1"), snapshot.objectives.map { it.id })

    assertEquals(ObjectiveBoardColumn.FRESH, snapshot.findById("fresh-1")!!.boardColumn)
    assertEquals("0/3", snapshot.findById("fresh-1")!!.progressLabel)
    assertEquals(ObjectiveBoardColumn.ACTIVE, snapshot.findById("active-1")!!.boardColumn)
    assertEquals("2/4", snapshot.findById("active-1")!!.progressLabel)
    assertEquals(ObjectiveBoardColumn.REVIEW, snapshot.findById("review-1")!!.boardColumn)
    assertEquals(ObjectiveBoardColumn.DONE, snapshot.findById("done-1")!!.boardColumn)
    assertNull(snapshot.findById("foreign-1"))
    assertNull(snapshot.findById("archived-1"))
  }

  @Test
  fun accessGateAnd401Or403ImmediatelyBlockAndClearBoardAndDetail() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val fetchCount = AtomicInteger(0)
    val blockedReasons = mutableListOf<ObjectivesBlockReason>()

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.Unconfined,
        onAuthBlocked = { blockedReasons.add(it) },
      )

      // 1. Monitoring (non-full) access is blocked immediately before any network call.
      val monitoringBinding = FakeSessionBinding(sessionKey = "s-mon", accessGrade = ConsoleEntry.ACCESS_MONITORING)
      controller.bindForTest(
        binding = monitoringBinding,
        commodoreIds = listOf("c1"),
        language = "ko",
        fetcher = ObjectivesBoardFetcher { _, _ ->
          fetchCount.incrementAndGet()
          stateResponse()
        },
      )
      assertEquals(0, fetchCount.get())
      assertEquals(
        ObjectivesBlockReason.ACCESS_DENIED,
        (controller.state.value as ObjectivesBoardUiState.Blocked).reason,
      )

      // 2. Full session loads content, then 401 on refresh immediately clears board & detail.
      val fullBinding = FakeSessionBinding(sessionKey = "s-full", accessGrade = ConsoleEntry.ACCESS_FULL)
      var statusToReturn = 200
      controller.bindForTest(
        binding = fullBinding,
        commodoreIds = listOf("c1"),
        language = "ko",
        fetcher = ObjectivesBoardFetcher { _, _ ->
          if (statusToReturn == 200) stateResponse(objectiveJson("obj-1", commodoreId = "c1", commanderStarted = true))
          else ConsoleJSONResponse(statusToReturn, ByteArray(0))
        },
      )
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "obj-1")) is ObjectiveDetailResolution.Found)

      statusToReturn = 401
      controller.refresh()
      val after401 = controller.state.value as ObjectivesBoardUiState.Blocked
      assertEquals(ObjectivesBlockReason.UNAUTHORIZED, after401.reason)
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "obj-1")) is ObjectiveDetailResolution.Blocked)

      // 3. 403 exception also immediately blocks & wipes.
      val fullBinding2 = FakeSessionBinding(sessionKey = "s-full-2", accessGrade = ConsoleEntry.ACCESS_FULL)
      controller.bindForTest(
        binding = fullBinding2,
        commodoreIds = listOf("c1"),
        language = "en",
        fetcher = ObjectivesBoardFetcher { _, _ ->
          throw FleetException(FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
        },
      )
      assertEquals(
        ObjectivesBlockReason.ACCESS_DENIED,
        (controller.state.value as ObjectivesBoardUiState.Blocked).reason,
      )
      assertTrue(blockedReasons.contains(ObjectivesBlockReason.UNAUTHORIZED))
      assertTrue(blockedReasons.contains(ObjectivesBlockReason.ACCESS_DENIED))
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun sessionSwitchAndInvalidationCancelInFlightAndDiscardLateResponses() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val sessionAStarted = CountDownLatch(1)
    val releaseSessionA = CountDownLatch(1)

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.IO,
      )
      val sessionA = FakeSessionBinding(activeConsoleId = "con-a", accountKey = "acc-a", sessionKey = "sess-a")
      val sessionB = FakeSessionBinding(activeConsoleId = "con-b", accountKey = "acc-b", sessionKey = "sess-b")

      controller.bindForTest(
        binding = sessionA,
        commodoreIds = listOf("c1"),
        language = "ko",
        fetcher = ObjectivesBoardFetcher { _, _ ->
          sessionAStarted.countDown()
          releaseSessionA.await(3, TimeUnit.SECONDS)
          stateResponse(objectiveJson("from-a", commodoreId = "c1", commanderStarted = true))
        },
      )
      assertTrue(sessionAStarted.await(2, TimeUnit.SECONDS))

      // Switch to Session B while Session A is still in flight.
      controller.bindForTest(
        binding = sessionB,
        commodoreIds = listOf("c1"),
        language = "ko",
        fetcher = ObjectivesBoardFetcher { _, _ ->
          stateResponse(objectiveJson("from-b", commodoreId = "c1", commanderStarted = true))
        },
      )
      awaitCondition { controller.state.value is ObjectivesBoardUiState.Content }

      // Release stale Session A response and verify Session B stays clean.
      releaseSessionA.countDown()
      Thread.sleep(50)
      val content = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals("sess-b", content.sessionKey)
      assertEquals(listOf("from-b"), content.aggregate.allObjectives.map { it.id })
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "from-a")) is ObjectiveDetailResolution.Missing)

      // Invalidate Session B -> immediately cleared and blocked.
      sessionB.invalidate()
      assertEquals(
        ObjectivesBlockReason.SESSION_INVALIDATED,
        (controller.state.value as ObjectivesBoardUiState.Blocked).reason,
      )
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "from-b")) is ObjectiveDetailResolution.Blocked)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun staleResponseRaceNeverOverwritesNewerBoardAndDetailRequiresOwnerPair() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val firstStarted = CountDownLatch(1)
    val releaseFirst = CountDownLatch(1)
    val calls = AtomicInteger(0)

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.IO,
      )
      val session = FakeSessionBinding(sessionKey = "sess-race")

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c2"),
        language = "ko",
        fetcher = ObjectivesBoardFetcher { cId, _ ->
          val n = calls.incrementAndGet()
          if (cId == "c1" && n <= 2) {
            firstStarted.countDown()
            releaseFirst.await(3, TimeUnit.SECONDS)
            stateResponse(objectiveJson("stale-obj", commodoreId = "c1", commanderStarted = true))
          } else if (cId == "c1") {
            stateResponse(objectiveJson("fresh-obj", commodoreId = "c1", commanderStarted = true))
          } else {
            stateResponse(objectiveJson("c2-obj", commodoreId = "c2", commanderStarted = true))
          }
        },
      )
      assertTrue(firstStarted.await(2, TimeUnit.SECONDS))

      // Newer refresh supersedes the slow initial fetch.
      controller.refresh()
      awaitCondition {
        val st = controller.state.value as? ObjectivesBoardUiState.Content
        st != null && st.aggregate.find(ObjectiveSelectionKey("c1", "fresh-obj")) != null
      }

      // Release slow initial fetch -> must NOT overwrite newer board.
      releaseFirst.countDown()
      Thread.sleep(50)
      val content = controller.state.value as ObjectivesBoardUiState.Content
      assertTrue(content.aggregate.find(ObjectiveSelectionKey("c1", "fresh-obj")) != null)
      assertNull(content.aggregate.find(ObjectiveSelectionKey("c1", "stale-obj")))

      // Detail lookup strictly requires matching (commodoreId, objectiveId) pair.
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "fresh-obj")) is ObjectiveDetailResolution.Found)
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c2", "fresh-obj")) is ObjectiveDetailResolution.Missing)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun hubSignalsHandleReadinessHiddenEvictionGapHideAndCommodoreRemoval() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val fetchCount = AtomicInteger(0)

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.Unconfined,
        coalesceDelayMs = 0L,
      )
      val session = FakeSessionBinding(sessionKey = "sess-hub")
      val hub = FakeHubBinding(initialReady = false)
      var target: JSONObject? = objectiveJson("obj-1", commodoreId = "c1", title = "Same")

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1"),
        language = "ko",
        singleOwner = true,
        hub = hub,
        fetcher = ObjectivesBoardFetcher { _, _ ->
          fetchCount.incrementAndGet()
          // The same title remains visible while the referenced objective is archived.
          val namesake = objectiveJson("obj-2", commodoreId = "c1", title = "Same", commanderStarted = true)
          target?.let { stateResponse(namesake, it) } ?: stateResponse(namesake)
        },
      )

      // Hub not ready on initial bind -> stays Loading, 0 fetches.
      assertEquals(0, fetchCount.get())
      assertTrue(controller.state.value is ObjectivesBoardUiState.Loading)
      assertEquals(1, hub.subscriberCount)

      // HubSignal.Ready triggers initial fetch.
      hub.emitAll(HubSignal.Ready)
      assertEquals(1, fetchCount.get())
      val key = ObjectiveSelectionKey("c1", "obj-1")
      val original = controller.resolveDetail(key) as ObjectiveDetailResolution.Found
      assertEquals(ObjectiveBoardColumn.FRESH, original.objective.boardColumn)

      // HubSignal.Objective(hidden = true) immediately removes row/detail and re-fetches /state.
      target = null
      hub.emitFor("c1", HubSignal.Objective(objectiveId = "obj-1", hidden = true))
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "obj-1")) is ObjectiveDetailResolution.Missing)
      assertEquals(2, fetchCount.get())

      // A real restore can recreate a session without starting the commander. Follow the ID, not the old tab.
      target = objectiveJson("obj-1", commodoreId = "c1", title = "Same", hasSession = true)
      hub.emitFor("c1", HubSignal.Objective(objectiveId = "obj-1", hidden = false))
      val restored = controller.resolveDetail(key) as ObjectiveDetailResolution.Found
      assertEquals(key, restored.objective.selectionKey)
      assertEquals(ObjectiveBoardColumn.ACTIVE, restored.objective.boardColumn)
      assertFalse(restored.objective.commanderStarted)
      hub.emitAll(HubSignal.Gap)
      val callsBeforeRetry = fetchCount.get()
      controller.retry()
      controller.refresh()
      assertEquals(callsBeforeRetry, fetchCount.get())
      assertTrue(controller.state.value is ObjectivesBoardUiState.Loading)
      assertTrue(controller.resolveDetail(key) is ObjectiveDetailResolution.Loading)

      // Non-removal Event is ignored; Removed immediately blocks single-owner mode & detaches hub.
      hub.emitAll(HubSignal.Ready)
      hub.emitFor("c1", HubSignal.Event(CommodoreStreamEvent.RunChanged("c1", CommodoreRunPhase.TURN)))
      assertTrue(controller.state.value is ObjectivesBoardUiState.Content)

      hub.emitFor("c1", HubSignal.Event(CommodoreStreamEvent.Removed("c1")))
      assertEquals(
        ObjectivesBlockReason.COMMODORE_DELETED,
        (controller.state.value as ObjectivesBoardUiState.Blocked).reason,
      )
      assertEquals(0, hub.subscriberCount)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun multiCommodorePartialFailurePreservesSuccessesAndRetryRecovers() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val c2Fails = AtomicBoolean(true)
    val c1Calls = AtomicInteger(0)
    val c2Calls = AtomicInteger(0)

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.Unconfined,
        maxConcurrency = 2,
      )
      val session = FakeSessionBinding(sessionKey = "sess-multi")

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c2"),
        language = "en",
        fetcher = ObjectivesBoardFetcher { cId, _ ->
          if (cId == "c1") {
            c1Calls.incrementAndGet()
            stateResponse(objectiveJson("o1", commodoreId = "c1", commanderStarted = false, hasSession = false))
          } else {
            c2Calls.incrementAndGet()
            if (c2Fails.get()) ConsoleJSONResponse(503, ByteArray(0))
            else stateResponse(objectiveJson("o2", commodoreId = "c2", commanderStarted = true))
          }
        },
      )

      val partial = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals(listOf("o1"), partial.aggregate.allObjectives.map { it.id })
      assertEquals(setOf("c2"), partial.aggregate.failedCommodoreIds)
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c2", "o2")) is ObjectiveDetailResolution.Error)

      // Retry fetches only the failed commodore and merges cleanly.
      c2Fails.set(false)
      controller.retry()
      assertEquals(1, c1Calls.get())
      assertEquals(2, c2Calls.get())

      val recovered = controller.state.value as ObjectivesBoardUiState.Content
      assertTrue(recovered.aggregate.failedCommodoreIds.isEmpty())
      assertEquals(setOf("o1", "o2"), recovered.aggregate.allObjectives.map { it.id }.toSet())

      // onResume re-fetches cleanly.
      controller.onResume()
      assertEquals(2, c1Calls.get())
      assertEquals(3, c2Calls.get())

      controller.clear()
      assertTrue(controller.state.value is ObjectivesBoardUiState.Blocked)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun readyBroadcastDeduplicatesAndSingleOwnerChangePreservesOtherOwnersInFlight() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val c1InitialStarted = CountDownLatch(1)
    val c2InitialStarted = CountDownLatch(1)
    val releaseInitialBatch = CountDownLatch(1)
    val c1Calls = AtomicInteger(0)
    val c2Calls = AtomicInteger(0)

    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.IO,
        maxConcurrency = 2,
        coalesceDelayMs = 0L,
      )
      val session = FakeSessionBinding(sessionKey = "sess-dedup")
      val hub = FakeHubBinding(initialReady = false)

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c2"),
        language = "ko",
        hub = hub,
        fetcher = ObjectivesBoardFetcher { cId, _ ->
          if (cId == "c1") {
            val n = c1Calls.incrementAndGet()
            if (n == 1) {
              c1InitialStarted.countDown()
              releaseInitialBatch.await(3, TimeUnit.SECONDS)
              stateResponse(objectiveJson("c1-stale", commodoreId = "c1", commanderStarted = true))
            } else {
              stateResponse(objectiveJson("c1-fresh", commodoreId = "c1", commanderStarted = true))
            }
          } else {
            c2Calls.incrementAndGet()
            c2InitialStarted.countDown()
            releaseInitialBatch.await(3, TimeUnit.SECONDS)
            stateResponse(objectiveJson("c2-ok", commodoreId = "c2", commanderStarted = true))
          }
        },
      )

      // HubSignal.Ready broadcast across 2 subscriptions must trigger ONLY ONE batch (1 call each).
      hub.emitAll(HubSignal.Ready)
      assertTrue(c1InitialStarted.await(2, TimeUnit.SECONDS))
      assertTrue(c2InitialStarted.await(2, TimeUnit.SECONDS))
      assertEquals(1, c1Calls.get())
      assertEquals(1, c2Calls.get())

      // While initial batch is still in flight, c1 receives Objective(hidden=true).
      // c1 gets a fresh per-commodore fetch, while c2's in-flight batch result is NOT cancelled or lost.
      hub.emitFor("c1", HubSignal.Objective(objectiveId = "c1-stale", hidden = true))
      awaitCondition {
        val st = controller.state.value as? ObjectivesBoardUiState.Content
        st != null && st.aggregate.find(ObjectiveSelectionKey("c1", "c1-fresh")) != null
      }

      // Now release the initial batch: c1-stale must be discarded, while c2-ok must be preserved!
      releaseInitialBatch.countDown()
      awaitCondition {
        val st = controller.state.value as? ObjectivesBoardUiState.Content
        st != null && st.aggregate.find(ObjectiveSelectionKey("c2", "c2-ok")) != null
      }
      val finalContent = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals(setOf("c1-fresh", "c2-ok"), finalContent.aggregate.allObjectives.map { it.id }.toSet())
      assertEquals(1, c2Calls.get())
    } finally {
      scope.cancel()
    }
  }
}
