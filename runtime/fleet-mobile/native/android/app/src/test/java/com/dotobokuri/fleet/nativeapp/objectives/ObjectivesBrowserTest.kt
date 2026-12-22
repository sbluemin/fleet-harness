package com.dotobokuri.fleet.nativeapp.objectives

import androidx.compose.runtime.saveable.SaverScope
import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreRunPhase
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreStreamEvent
import com.dotobokuri.fleet.nativeapp.conversation.HubSignal
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelChip
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelGroup
import com.dotobokuri.fleet.nativeapp.profile.ProfileModelRow
import com.dotobokuri.fleet.nativeapp.ui.FleetUiState
import com.dotobokuri.fleet.nativeapp.ui.LoginScopedObjectivesBoardProvider
import com.dotobokuri.fleet.nativeapp.ui.RosterValidation
import com.dotobokuri.fleet.nativeapp.ui.RosterValidationPhase
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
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
  fun avatarStripAndSheetShareOneOwnerSelectionWithoutResettingFilters() {
    val base = BoardFilters(query = "draft", onlyDue = true)
    val single = base.selectOwner("a")
    assertEquals(setOf("a"), single.owners)
    assertEquals(base, single.selectOwner("a"))
    val both = single.toggleOwner("b")
    assertEquals(setOf("a", "b"), both.owners)
    assertEquals(single, both.selectOwner("a"))
    assertEquals(single, both.toggleOwner("b"))
    assertEquals(base, both.selectOwner(null))
    assertEquals(base.selectOwner("b"), single.selectOwner("b"))
  }

  @Test
  fun launchLabelsUseRosterIdsAndEffortLabelsThenReadableFallbacks() {
    val row = ProfileModelRow(
      "shortcut", "Display model", "claude-gateway--vendor--model", null,
      listOf(ProfileModelChip("chip", "MED", "medium")), false, false,
    )
    val groups = listOf(ProfileModelGroup("group", "Models", listOf(row)))
    fun label(id: String, effort: String? = "high") = ObjectiveLaunch(id, effort).description(true, groups)
    assertEquals("Display model · MED", label("Vendor/Model", "MEDIUM"))
    assertEquals("Display model · HIGH", label("CLAUDE-GATEWAY--SHORTCUT"))
    assertEquals("Display model · 자동", label("shortcut", "auto"))
    assertEquals("Opus · HIGH", label("opus[1m]"))
    assertEquals("Opus · 자동", label("claude-gateway--provider/opus[1M]", null))
    assertEquals("GPT5 GLM4 QWEN3 O3 Mini · LOW", label("host--gpt5_glm4-qwen3_o3-mini", "low"))
    assertEquals("Default model · Auto", ObjectiveLaunch("default").description(false, emptyList()))
    assertEquals("구상", ObjectivesStrings.forLocale(java.util.Locale.KOREAN).planAction)
    assertEquals("구상 요청", ObjectivesStrings.forLocale(java.util.Locale.KOREAN).planDialogTitle)
    assertEquals("Plan", ObjectivesStrings.forLocale(java.util.Locale.ENGLISH).planAction)
    assertEquals("Request plan", ObjectivesStrings.forLocale(java.util.Locale.ENGLISH).planDialogTitle)
  }

  @Test
  fun reviewInboxSharesFilterCountsAndResumesAfterConcurrentDecisions() {
    val first = ObjectivesResponseParser.parseStateResponse(stateResponse(
      objectiveJson("late").put("dueDate", "2026-04-01"),
      objectiveJson("held", awaitingReview = true, personHoldTarget = "review"),
      objectiveJson("review", awaitingReview = true).put("dueDate", "2026-04-04"),
      objectiveJson("waiting"),
      objectiveJson("done", doneAt = 99L).put("dueDate", "2026-04-01"),
    ).body, "c1").objectives
    val second = ObjectivesResponseParser.parseStateResponse(stateResponse(
      objectiveJson("other", commodoreId = "c2", awaitingReview = true).put("dueDate", "2026-03-30"),
    ).body, "c2").objectives
    val asks = parseBoardAsks(
      """
        {"commodoreId":"c1","asks":{"objectives":{"hidden":{"title":"Archive title"}}},"state":{"asks":[
          {"id":"b","at":2,"questions":[{"text":"Where?"},{"text":"Publish?"}]},
          {"id":"a","at":2,"objectiveId":"review","questions":[{"text":"When?"}]},
          {"id":"old","at":1,"objectiveId":"hidden","questions":[{"text":"What?"}]},
          {"id":"settled","at":0,"settled":{}}
        ]}}
      """.trimIndent(), "c1",
    )
    fun board(filters: BoardFilters) = projectBoard(
      first + second + first.first(), asks, mapOf("c1" to "Sky", "c2" to "Moon"),
      filters, "2026-04-04", setOf("waiting"),
    )
    val all = board(BoardFilters(onlyAttention = true))
    val keys = all.reviews.map { it.key }
    assertEquals(listOf(
      "ask:c1:old", "ask:c1:a", "ask:c1:b", "objective:held", "objective:other", "objective:late", "objective:review",
    ), keys)
    assertEquals(mapOf("c1" to 6, "c2" to 1), all.reviewCounts)
    assertTrue(all.columns.values.flatten().any { it.id == "waiting" })
    assertEquals("ask:c1:b", board(BoardFilters(query = " PUBLISH ")).reviews.single().key)
    assertEquals("ask:c1:old", board(BoardFilters(query = "archive")).reviews.single().key)
    assertEquals("ask:c1:a", board(BoardFilters(query = "objective review")).reviews.first().key)
    val due = board(BoardFilters(owners = setOf("c1"), onlyDue = true))
    assertEquals(listOf("objective:late", "objective:review"), due.reviews.map { it.key })
    assertEquals(1, due.ownerCounts["c2"])
    assertEquals(listOf("objective:other", "objective:late"), board(BoardFilters(onlyOverdue = true)).reviews.map { it.key })

    val position = ReviewCursor(keys, keys.lastIndex)
    assertEquals(keys.last(), position.resume(keys.toSet()))
    assertEquals("ask:c1:b", position.resume(setOf("objective:late", "ask:c1:b")))
    assertNull(position.resume(setOf(keys.last()), skipCurrent = true))
    assertTrue(ObjectiveActionException("not_held", 409).reviewGone())
    assertFalse(ObjectiveActionException("objective_busy", 409).reviewGone())
    assertFalse(ObjectiveActionException("followup_changed", 409).reviewGone())
    assertTrue(first[1].reviewClearedBy(first[1].copy(hasLivePersonHold = false)))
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
    val firstReturned = CountDownLatch(1)
    val c1Calls = AtomicInteger(0)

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
          if (cId == "c1") {
            if (c1Calls.incrementAndGet() == 1) {
              firstStarted.countDown()
              try {
                releaseFirst.await(3, TimeUnit.SECONDS)
                stateResponse(objectiveJson("stale-obj", commodoreId = "c1", commanderStarted = true))
              } finally {
                firstReturned.countDown()
              }
            } else {
              stateResponse(objectiveJson("fresh-obj", commodoreId = "c1", commanderStarted = true))
            }
          } else {
            stateResponse(objectiveJson("c2-obj", commodoreId = "c2", commanderStarted = true))
          }
        },
      )
      assertTrue(firstStarted.await(2, TimeUnit.SECONDS))

      // Newer refresh supersedes the slow initial fetch even if c2's initial call was cancelled before running.
      controller.refresh()
      awaitCondition {
        val st = controller.state.value as? ObjectivesBoardUiState.Content
        st != null &&
          st.aggregate.find(ObjectiveSelectionKey("c1", "fresh-obj")) != null &&
          st.aggregate.find(ObjectiveSelectionKey("c2", "c2-obj")) != null
      }

      // Release slow initial fetch and wait for it to return -> must NOT overwrite newer board.
      releaseFirst.countDown()
      assertTrue(firstReturned.await(2, TimeUnit.SECONDS))
      val content = controller.state.value as ObjectivesBoardUiState.Content
      assertTrue(content.aggregate.find(ObjectiveSelectionKey("c1", "fresh-obj")) != null)
      assertTrue(content.aggregate.find(ObjectiveSelectionKey("c2", "c2-obj")) != null)
      assertNull(content.aggregate.find(ObjectiveSelectionKey("c1", "stale-obj")))

      // Detail lookup strictly requires matching (commodoreId, objectiveId) pair.
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c1", "fresh-obj")) is ObjectiveDetailResolution.Found)
      assertTrue(controller.resolveDetail(ObjectiveSelectionKey("c2", "c2-obj")) is ObjectiveDetailResolution.Found)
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

      // A real restore can recreate a dormant session without starting the commander; it stays fresh.
      target = objectiveJson("obj-1", commodoreId = "c1", title = "Same", hasSession = true)
      hub.emitFor("c1", HubSignal.Objective(objectiveId = "obj-1", hidden = false))
      val restored = controller.resolveDetail(key) as ObjectiveDetailResolution.Found
      assertEquals(key, restored.objective.selectionKey)
      assertEquals(ObjectiveBoardColumn.FRESH, restored.objective.boardColumn)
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

  @Test
  fun incrementalRosterSyncPreservesExistingCommodoresAndEvictsRemoved() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val c1Calls = AtomicInteger(0)
    val c2Calls = AtomicInteger(0)
    val c3Calls = AtomicInteger(0)
    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.Unconfined,
        maxConcurrency = 2,
        coalesceDelayMs = 0L,
      )
      val session = FakeSessionBinding(sessionKey = "sess-roster-sync")
      val hub = FakeHubBinding(initialReady = true)
      val fetcher = ObjectivesBoardFetcher { cId, _ ->
        when (cId) {
          "c1" -> {
            c1Calls.incrementAndGet()
            stateResponse(objectiveJson("o1", commodoreId = "c1", commanderStarted = true))
          }
          "c2" -> {
            c2Calls.incrementAndGet()
            stateResponse(objectiveJson("o2", commodoreId = "c2", commanderStarted = true))
          }
          else -> {
            c3Calls.incrementAndGet()
            stateResponse(objectiveJson("o3", commodoreId = "c3", commanderStarted = true))
          }
        }
      }

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c2"),
        language = "ko",
        hub = hub,
        fetcher = fetcher,
      )
      val initial = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals(setOf("o1", "o2"), initial.aggregate.allObjectives.map { it.id }.toSet())
      assertEquals(1, c1Calls.get())
      assertEquals(1, c2Calls.get())

      // Same valid full session roster update: keep c1, remove c2, add c3.
      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c3"),
        language = "ko",
        hub = hub,
        fetcher = fetcher,
      )
      val updated = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals(setOf("o1", "o3"), updated.aggregate.allObjectives.map { it.id }.toSet())
      // Existing commodore c1 is preserved without redundant refetch.
      assertEquals(1, c1Calls.get())
      assertEquals(1, c2Calls.get())
      assertEquals(1, c3Calls.get())
      assertEquals(2, hub.subscriberCount)
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun commodoreRemovedMidBatchIsNotReExposedWhenBatchCompletes() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val c2Started = CountDownLatch(1)
    val releaseC2 = CountDownLatch(1)
    try {
      val controller = ObjectivesBoardController(
        scope = scope,
        workDispatcher = Dispatchers.IO,
        maxConcurrency = 2,
        coalesceDelayMs = 0L,
      )
      val session = FakeSessionBinding(sessionKey = "sess-mid-batch-remove")
      val hub = FakeHubBinding(initialReady = true)
      val fetcher = ObjectivesBoardFetcher { cId, _ ->
        if (cId == "c2") {
          c2Started.countDown()
          releaseC2.await(3, TimeUnit.SECONDS)
          stateResponse(objectiveJson("o2-removed", commodoreId = "c2", commanderStarted = true))
        } else {
          stateResponse(objectiveJson("o1-kept", commodoreId = "c1", commanderStarted = true))
        }
      }

      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1", "c2"),
        language = "ko",
        hub = hub,
        fetcher = fetcher,
      )
      assertTrue(c2Started.await(2, TimeUnit.SECONDS))

      // Remove c2 via incremental roster sync while the initial batch is still in flight.
      controller.bindForTest(
        binding = session,
        commodoreIds = listOf("c1"),
        language = "ko",
        hub = hub,
        fetcher = fetcher,
      )

      // Release c2's in-flight response; only c1 may be published and c2 must never reappear.
      releaseC2.countDown()
      awaitCondition {
        val st = controller.state.value as? ObjectivesBoardUiState.Content
        st != null && st.aggregate.find(ObjectiveSelectionKey("c1", "o1-kept")) != null
      }
      val content = controller.state.value as ObjectivesBoardUiState.Content
      assertEquals(setOf("o1-kept"), content.aggregate.allObjectives.map { it.id }.toSet())
      assertFalse(content.aggregate.byCommodore.containsKey("c2"))
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun loginScopedBoardProviderSharesSingleInstanceAcrossBoardAndSearchAndWipesOnSessionChange() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val target = SavedConsole("https://unused.invalid", "unused.invalid", 443, "Test", "0".repeat(64))
    fun makeSession(loginKey: String, grade: String = ConsoleEntry.ACCESS_FULL) = ConsoleSessionHandle(
      activeConsoleId = "console-1",
      accountKey = "acc-1",
      sessionKey = loginKey,
      accessGrade = grade,
      target = target,
      client = FleetRemoteClient(),
      cookies = emptyMap(),
      onUnauthorized = {},
    )
    fun makeCommodore(id: String) = CommodoreItem(
      id = id,
      name = id,
      status = CommodoreStatus.IDLE,
    )

    val createdCount = AtomicInteger(0)
    val fetchCount = AtomicInteger(0)
    val nextStatus = AtomicInteger(200)
    val boundRosters = mutableListOf<List<String>>()
    val session1 = makeSession("sess-login-1")
    val session2 = makeSession("sess-login-2")
    val readOnlySession = makeSession("sess-readonly", grade = ConsoleEntry.ACCESS_MONITORING)

    val verifying1 = FleetUiState.Connected(
      console = target,
      commodores = listOf(makeCommodore("c1")),
      session = session1,
      sessionId = 101L,
      rosterValidation = RosterValidation(1L, RosterValidationPhase.VERIFYING),
    )
    var liveState: FleetUiState = verifying1

    try {
      val provider = LoginScopedObjectivesBoardProvider(
        scope = scope,
        currentState = { liveState },
        languageProvider = { "ko" },
        controllerFactory = { boardScope, onAuthBlocked ->
          createdCount.incrementAndGet()
          ObjectivesBoardController(
            scope = boardScope,
            workDispatcher = Dispatchers.Unconfined,
            coalesceDelayMs = 0L,
            onAuthBlocked = onAuthBlocked,
          )
        },
        bindController = { controller, connected, language ->
          val ids = connected.commodores.map { it.id }
          boundRosters.add(ids)
          controller.bindForTest(
            binding = ObjectivesSessionBinding.from(connected.session),
            commodoreIds = ids,
            language = language,
            singleOwner = false,
            hub = null,
            fetcher = ObjectivesBoardFetcher { cId, _ ->
              fetchCount.incrementAndGet()
              val status = nextStatus.get()
              if (status == 200) {
                stateResponse(objectiveJson("obj-$cId", commodoreId = cId, commanderStarted = true))
              } else {
                ConsoleJSONResponse(status = status, body = "{}".encodeToByteArray())
              }
            },
          )
        },
      )

      // During VERIFYING/GAP/FAILED: no premature creation, no fetch, and getter returns null.
      provider.onUiStateChanged(verifying1)
      assertNull(provider.boardFor(verifying1))
      assertEquals(0, createdCount.get())
      assertEquals(0, fetchCount.get())

      // Once VERIFIED, onUiStateChanged creates and binds once; Board & Search share the same instance.
      val connected1 = verifying1.copy(rosterValidation = RosterValidation(2L, RosterValidationPhase.VERIFIED))
      liveState = connected1
      provider.onUiStateChanged(connected1)
      val forBoard = requireNotNull(provider.boardFor(connected1))
      val forSearch = provider.boardFor(connected1)
      assertSame(forBoard, forSearch)
      assertEquals(1, createdCount.get())
      assertEquals(1, fetchCount.get())
      assertEquals(listOf(listOf("c1")), boundRosters)

      // Metadata-only update (e.g. isRefreshing/avatar) on the same login does not re-bind or refetch.
      val metadataUpdate = connected1.copy(isRefreshing = true)
      liveState = metadataUpdate
      provider.onUiStateChanged(metadataUpdate)
      assertEquals(1, boundRosters.size)
      assertEquals(1, fetchCount.get())

      // Stale sessionId or different handle is rejected.
      assertNull(provider.boardFor(connected1.copy(sessionId = 999L)))
      assertNull(provider.boardFor(connected1.copy(session = session2)))

      // GAP -> VERIFYING -> FAILED hides board (returns null, zero prefetch); returning to VERIFIED
      // resumes the same controller with exactly one onResume() fetch.
      val gapState = connected1.copy(rosterValidation = RosterValidation(3L, RosterValidationPhase.GAP))
      liveState = gapState
      provider.onUiStateChanged(gapState)
      assertNull(provider.boardFor(gapState))
    assertTrue(forBoard.state.value is ObjectivesBoardUiState.Loading)
    forBoard.refresh()
    forBoard.onResume()
    forBoard.retry()
    assertEquals(1, fetchCount.get())
      assertNull(provider.boardFor(connected1))
      val failedState = connected1.copy(rosterValidation = RosterValidation(4L, RosterValidationPhase.FAILED))
      liveState = failedState
      provider.onUiStateChanged(failedState)
      assertNull(provider.boardFor(failedState))
      assertEquals(1, fetchCount.get())

      val reVerified = connected1.copy(rosterValidation = RosterValidation(5L, RosterValidationPhase.VERIFIED))
      liveState = reVerified
      provider.onUiStateChanged(reVerified)
      assertSame(forBoard, provider.boardFor(reVerified))
      assertEquals(1, createdCount.get())
      assertEquals(2, fetchCount.get())

      // Roster update on the same login reuses the same instance and syncs incrementally.
      val connected1Updated = reVerified.copy(commodores = listOf(makeCommodore("c1"), makeCommodore("c2")))
      liveState = connected1Updated
      provider.onUiStateChanged(connected1Updated)
      assertSame(forBoard, provider.boardFor(connected1Updated))
      assertEquals(1, createdCount.get())
      assertEquals(listOf(listOf("c1"), listOf("c1", "c2")), boundRosters)

      // 401 auth block sticks for this login: subsequent avatar/roster updates never re-bind or unblock.
      nextStatus.set(401)
      forBoard.refresh()
      assertTrue(forBoard.state.value is ObjectivesBoardUiState.Blocked)
      assertNull(provider.boardFor(connected1Updated))
      val postBlockRoster = connected1Updated.copy(commodores = listOf(makeCommodore("c1")))
      liveState = postBlockRoster
      provider.onUiStateChanged(postBlockRoster)
      assertNull(provider.boardFor(postBlockRoster))
      assertEquals(1, createdCount.get())
      assertEquals(2, boundRosters.size)

      // Only a NEW login creates a fresh controller.
      nextStatus.set(200)
      val connected2 = FleetUiState.Connected(
        console = target,
        commodores = listOf(makeCommodore("c9")),
        session = session2,
        sessionId = 202L,
        rosterValidation = RosterValidation(1L, RosterValidationPhase.VERIFIED),
      )
      liveState = connected2
      provider.onUiStateChanged(connected2)
      val forLogin2 = requireNotNull(provider.boardFor(connected2))
      assertNotSame(forBoard, forLogin2)
      assertEquals(2, createdCount.get())

      // Session invalidation immediately wipes controller and blocks subsequent lookups.
      session2.invalidate()
      assertTrue(forLogin2.state.value is ObjectivesBoardUiState.Blocked)
      assertNull(provider.boardFor(connected2))

      // Read-only login never receives a board controller.
      val readOnlyConnected = FleetUiState.Connected(
        console = target,
        commodores = listOf(makeCommodore("c1")),
        session = readOnlySession,
        sessionId = 303L,
        rosterValidation = RosterValidation(1L, RosterValidationPhase.VERIFIED),
      )
      liveState = readOnlyConnected
      provider.onUiStateChanged(readOnlyConnected)
      assertNull(provider.boardFor(readOnlyConnected))
      assertEquals(2, createdCount.get())

      provider.clear()
    } finally {
      scope.cancel()
    }
  }

  @Test
  fun followupCandidatesAndBatchItemsParseExactStatesAndBuildAdoptCompleteBodies() {
    val objJson = objectiveJson("obj-fu", commodoreId = "c1", awaitingReview = true)
      .put("origin", JSONObject("""{"objectiveId":"parent","title":null,"userImpact":"Resume work"}"""))
      .put(
        "followups",
        JSONArray()
          .put(JSONObject("""
            {"id":"cand-1","rev":3,"state":"open","title":"Resume upload","summary":"Retry failed step",
             "userImpact":"No lost uploads","brief":"Resume a partial file",
             "evidence":[{"kind":"file","path":"src/main.kt","line":9},{"kind":"command","text":"check"},
               {"kind":"artifact","path":"../outside"},{"kind":"file","path":"/etc/private"}]}
          """.trimIndent()))
          .put(JSONObject().put("id", "cand-2").put("rev", 1).put("state", "selected").put("title", "Already picked"))
          .put(JSONObject().put("id", "cand-3").put("state", "discarded").put("title", "Dropped")),
      )
      .put(
        "followupBatches",
        JSONArray().put(
          JSONObject().put("id", "batch-1").put(
            "items",
            JSONArray()
              .put(JSONObject().put("candidateId", "cand-2").put("title", "Already picked").put("state", "failed").put("error", "timeout"))
              .put(JSONObject().put("candidateId", "cand-x").put("snapshot", JSONObject().put("title", "Unknown state item"))),
          ),
        ),
      )
    val parsed = ObjectivesResponseParser.parseStateResponse(
      stateResponse(objJson).body,
      "c1",
    )
    val item = parsed.objectives.single()
    assertEquals(listOf("open", "selected", "discarded"), item.followups.map { it.state })
    assertEquals(3, item.followups[0].rev)
    assertEquals(ObjectiveFollowupOrigin("parent", null, "Resume work"), item.followupOrigin)
    val candidate = item.followups.first()
    assertEquals("No lost uploads", candidate.userImpact)
    assertEquals("Resume a partial file", candidate.brief)
    assertEquals(listOf("src/main.kt", "check"), candidate.evidence.map { it.value })
    assertEquals(9, candidate.evidence.first().line)
    assertEquals(2, item.followupBatchItems.size)
    assertEquals("failed", item.followupBatchItems[0].state)
    // Missing/unknown batch item state must NOT default to "confirming".
    assertEquals("unknown", item.followupBatchItems[1].state)
    assertEquals("Unknown state item", item.followupBatchItems[1].title)

    val adoptJson = JSONObject(
      ObjectivesResponseParser.buildFollowupAdoptBody("obj-fu", "batch-9", listOf("cand-1" to 3), "en")
        .toString(Charsets.UTF_8),
    )
    assertEquals("batch-9", adoptJson.getString("batchId"))
    assertEquals("cand-1", adoptJson.getJSONArray("followups").getJSONObject(0).getString("id"))
    assertEquals(3, adoptJson.getJSONArray("followups").getJSONObject(0).getInt("rev"))

    val completeJson = JSONObject(
      ObjectivesResponseParser.buildCompleteBody("obj-fu", null, "ko", "batch-10", listOf("cand-1" to 3))
        .toString(Charsets.UTF_8),
    )
    assertEquals("batch-10", completeJson.getString("batchId"))
    assertEquals(1, completeJson.getJSONArray("followups").length())

    val second = candidate.copy(id = "another", rev = 4)
    val picks = FollowupPicks().toggle(candidate).toggle(second)
    val scope = object : SaverScope {
      override fun canBeSaved(value: Any) = value is String
    }
    val restored = with(FollowupPicks.Saver) { restore(scope.save(picks)!!)!! }
    assertEquals(picks.completeBatch, restored.completeBatch)
    assertEquals(picks.adoptBatch, restored.adoptBatch)
    assertTrue(restored.adoptBatch != restored.completeBatch)
    assertEquals(listOf("cand-1" to 3, "another" to 4), restored.selected.toList())
    assertFalse(restored.stale(listOf(second, candidate)))
    assertTrue(restored.stale(listOf(second, candidate.copy(rev = 5))))
    assertTrue(restored.toggle(second).adoptBatch != restored.adoptBatch)
  }

  @Test
  fun newObjectivesHaveALaunchableDormantSessionWithoutAModelOverride() {
    val body = JSONObject(ObjectivesResponseParser.buildCreateRecordBody("c1", "t1", "Winter", "ko").decodeToString())
    assertTrue(body.getBoolean("dormantBorn"))
    assertEquals("ko", body.getString("objectiveLanguage"))
    val session = body.getJSONObject("session")
    assertEquals("claude-code", session.getString("harness"))
    assertFalse(session.has("model"))
    assertFalse(session.has("effort"))
  }

  @Test
  fun retryAfterPartialCreationReusesIdAndSkipsConfirmedSteps() = runBlocking {
    val calls = mutableListOf<ConsoleRoute>()
    val transport = object : ConsoleTransport by FleetRemoteClient() {
      override fun post(
        target: SavedConsole,
        cookies: Map<String, String>,
        route: ConsoleRoute,
        body: ByteArray,
        clientSendId: java.util.UUID?,
        request: RequestLifetime,
      ): ConsoleJSONResponse {
        calls.add(route)
        val json = JSONObject(body.decodeToString())
        if (route == ConsoleRoute.OBJECTIVE_CREATE) {
          return ConsoleJSONResponse(200, """{"objectiveRecord":{"id":"created"}}""".encodeToByteArray())
        }
        assertEquals("created", json.getString("objectiveId"))
        if (route == ConsoleRoute.OBJECTIVE_PATCH) {
          assertEquals("2027-01-03", json.getJSONObject("patch").getString("dueDate"))
        }
        if (calls.count { it == route } == 1) return ConsoleJSONResponse(503, byteArrayOf())
        return ConsoleJSONResponse(200, "{}".encodeToByteArray())
      }
    }
    val session = ConsoleSessionHandle(
      "console-1", "acc-1", "sess-1", ConsoleEntry.ACCESS_FULL, SavedConsole("", "", 0, "Test", ""),
      transport, emptyMap(), onUnauthorized = {},
    )
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val board = ObjectivesBoardController(scope)
    try {
      board.bindForTest(FakeSessionBinding(), listOf("c1"), "ko", ObjectivesBoardFetcher { _, _ -> stateResponse() })
      var progress: CreationProgress? = null
      val draft = ObjectiveCreation("c1", "t1", "New", "Brief", "2027-01-03", ObjectiveStartMode.PLAN)
      suspend fun attempt() = board.createObjective(session, draft, progress) { progress = it }
      assertTrue(runCatching { attempt() }.exceptionOrNull() is ObjectiveActionException)
      assertEquals("created", progress?.id)
      assertTrue(runCatching { attempt() }.exceptionOrNull() is ObjectiveActionException)
      assertEquals("2027-01-03", progress?.dueDate)
      attempt()
      assertEquals(listOf(
        ConsoleRoute.OBJECTIVE_CREATE, ConsoleRoute.OBJECTIVE_PATCH, ConsoleRoute.OBJECTIVE_PATCH,
        ConsoleRoute.OBJECTIVE_PLAN_REQUEST, ConsoleRoute.OBJECTIVE_PLAN_REQUEST,
      ), calls)
      val cleared = JSONObject(ObjectivesResponseParser.buildPatchBody(
        "created", "ko", today = false, dueDate = DueDateChange(null),
      ).decodeToString()).getJSONObject("patch")
      assertTrue(cleared.has("dueDate") && cleared.isNull("dueDate"))
      assertFalse(cleared.getBoolean("today"))
      val textOnly = JSONObject(ObjectivesResponseParser.buildPatchBody("created", "ko", note = "updated").decodeToString())
      assertFalse(textOnly.getJSONObject("patch").has("dueDate"))
    } finally {
      board.clear()
      scope.cancel()
    }
  }

  @Test
  fun archivedRowsAndHistoricalRetrospectivesStayBoundToOwnerAndHandoff() {
    val archived = objectiveJson("source", archived = true, doneAt = 99L)
      .put("attachments", JSONArray("""[{"id":"img1","n":7,"type":"image/png","name":"seven.png"}]"""))
      .put("extensions", JSONArray("""
        [{"previousHandoff":{"by":"commander","at":10,"retrospective":{"fellShort":[{"point":"Earlier","ifOnly":"Fix"}]}}}]
      """.trimIndent()))
      .put("actions", JSONArray("""
        [{"kind":"hand-off","handoff":{"by":"commander","at":20,"retrospective":{"fellShort":[{"point":"Later"}]}}}]
      """.trimIndent()))
    val rows = ObjectivesResponseParser.parseFinished(
      stateResponse(archived, archived, objectiveJson("foreign", commodoreId = "c2", archived = true, doneAt = 1L),
        objectiveJson("active", doneAt = 1L), objectiveJson("unfinished", archived = true)).body, "c1",
    )
    assertEquals("source", rows.single().id)
    assertEquals(7, rows.single().attachments.single().number)
    val target = ObjectiveSelectionKey("c1", "child")
    val refs = listOf(RetrospectiveRef("source", 10, 0), RetrospectiveRef("source", 10, 1), RetrospectiveRef("source", 20, 0))
    val source = resolveRetroSource(target, refs, archived) as RetroSource.Found
    assertTrue(source.archived)
    assertEquals(listOf("Earlier", "Later"), source.pairs.map { it.point })
    assertEquals(1, source.missing)
    assertEquals(RetroSource.Missing, resolveRetroSource(target.copy(commodoreId = "c2"), refs, archived))
    assertEquals(RetroSource.Missing, resolveRetroSource(target.copy(objectiveId = "source"), refs, archived))
  }

  @Test
  fun liveMissionProgressBelongsOnlyToTheFirstReadyMissionOfEachOwner() {
    val raw = objectiveJson("goal", commanderStarted = true)
      .put("members", JSONArray("""
        [{"id":"one","role":"Design","outcome":"failed","sessionName":"Design"},
         {"id":"two","role":"Review","failure":{"error":"rate_limit","consecutiveFailures":1}}]
      """.trimIndent()))
      .put("missions", JSONArray("""
        [{"id":"m1","done":true,"unplaced":true},
         {"id":"m2","member":"one","prerequisites":["m4"],"why":{"m4":"Need the draft"}},
         {"id":"m3","member":"one","unplaced":true},
         {"id":"m4","member":"one","prerequisites":["m1","removed"]},
         {"id":"m5","member":"one"},
         {"id":"m6","records":[{"id":"r1","at":11,"lines":["First","https://example.org"]},
           {"id":"r2","at":22,"kind":"redone","lines":["Latest"]}]},
         {"id":"m7"},{"id":"m8","member":"two"}]
      """.trimIndent()))
    val goal = ObjectivesResponseParser.parseStateResponse(stateResponse(raw).body, "c1").objectives.single()
    val activity = mapOf(
      "one" to AgentSessionSnapshot("one", "active", "ended", true, backgroundPending = true),
      "goal" to AgentSessionSnapshot("goal", "active", "running", true, attentionPending = true),
    )
    assertEquals(listOf(
      MissionStatus.DONE, MissionStatus.BLOCKED, MissionStatus.UNPLACED, MissionStatus.RUNNING,
      MissionStatus.ERROR, MissionStatus.AWAITING, MissionStatus.READY, MissionStatus.READY,
    ), goal.missionStates(activity).values.toList())
    assertEquals("Need the draft", goal.missions[1].why["m4"])
    val history = goal.missions[5].records
    assertEquals(listOf(11L, 22L), history.map { it.at })
    assertEquals(listOf("First", "https://example.org"), history.first().lines)
    assertEquals("redone", history.last().kind)
    assertEquals(MissionStatus.ERROR, goal.copy(commanderFailed = true).missionStates(emptyMap())["m6"])
    assertEquals(RosterActivity.DORMANT, AgentSessionSnapshot("one", "dormant", "none", false).rosterActivity())
    assertEquals(RosterActivity.ARCHIVED, activity["goal"].rosterActivity(archived = true))
  }

  @Test
  fun rosterSeparatesRunningAndReservedModelsAndPreservesRoutingAndFailureDetails() {
    val raw = objectiveJson("goal")
      .put("commander", JSONObject("""{"started":true,"model":"old","next":{"model":"reserved","effort":"high"}}"""))
      .put("members", JSONArray("""
        [{"id":"member","role":"Writer","brief":"Previous","sessionName":"Writer","model":"current",
          "launch":{"mode":"model","model":"preferred"},"noReportTool":true,
          "failure":{"consecutiveFailures":3,"error":"rate_limit","api_error":"usage_limit_reached",
                     "error_details":"Original detail","last_assistant_message":"Last words"},
          "next":{"model":"replacement","failed":"coordinates_apply_failed",
                  "cause":{"message":"Original refusal","errorClass":"process_exited_nonzero","exitCode":9}}}]
      """.trimIndent()))
    val goal = ObjectivesResponseParser.parseStateResponse(stateResponse(raw).body, "c1").objectives.single()
    val member = goal.members.single()
    assertTrue(goal.hasRosterWarning && member.noReportTool)
    assertEquals(3, member.failure?.count)
    assertTrue(member.failure!!.details.contains("Original detail\nLast words"))
    assertEquals("preferred", member.launch?.model)
    assertEquals("current", member.model)
    assertEquals("Original refusal\nprocess_exited_nonzero · exit 9", member.next?.cause)
    assertEquals(ObjectiveLaunch("reserved", "high"), goal.commanderNext?.selection)

    fun wire(change: RosterChange) = JSONObject(change.body(goal.id, "ko").decodeToString())
    val choice = ObjectiveLaunch("new", "high")
    val add = wire(RosterChange.Add("Writer", "", choice)).getJSONObject("member")
    assertFalse(add.has("brief"))
    assertEquals("model", add.getJSONObject("launch").getString("mode"))
    val edit = wire(RosterChange.Edit(member, member.role, "")).getJSONObject("patch")
    assertTrue(edit.has("brief") && edit.isNull("brief"))
    assertFalse(edit.has("launch") || edit.has("role"))
    val routing = wire(RosterChange.SwitchModel(member.id, null)).getJSONObject("patch")
    assertTrue(routing.has("launch") && routing.isNull("launch"))
    val launch = wire(RosterChange.SwitchModel(member.id, choice)).getJSONObject("patch")
    assertEquals(1, launch.length())
    assertEquals("high", launch.getJSONObject("launch").getString("effort"))
    assertEquals("model", launch.getJSONObject("launch").getString("mode"))
    val commander = RosterChange.SwitchModel(null, choice)
    assertEquals(ConsoleRoute.OBJECTIVE_PATCH, commander.route)
    assertFalse(wire(commander).getJSONObject("patch").getJSONObject("launch").has("mode"))
    assertEquals(ConsoleRoute.COMMANDER_NEXT_CANCEL, RosterChange.CancelNext(null).route)
    assertFalse(wire(RosterChange.CancelNext(null)).has("memberId"))
    assertEquals(ConsoleRoute.MEMBER_NEXT_CANCEL, RosterChange.CancelNext(member.id).route)
    assertEquals(member.id, wire(RosterChange.Remove(member.id)).getString("memberId"))
    assertFalse(ObjectiveActionException("unknown_member", 404).reviewGone())
  }

  @Test
  fun criterionNotesAndApprovalHistoryStayWithTheirProposals() {
    val obj = objectiveJson("goal", personHoldTarget = "criteria")
      .put("criteria", JSONArray("""
        [{"id":"a","text":"One","by":"commander"},{"id":"b","text":"Revised","by":"commander","met":"https://example.org"}]
      """.trimIndent()))
      .put("actions", JSONArray("""
        [{"id":"1","at":1,"kind":"criteria-approved","by":"human","proposal":{"kind":"add","text":"One"}},
         {"id":"2","at":2,"kind":"criteria-approved","by":{"kind":"commodore"},"proposal":{"kind":"revise","target":"b"}},
         {"id":"3","at":3,"kind":"criteria-approved","by":{"kind":"objectiveRecord","title":"Planning"},"proposal":{"kind":"revise","target":"a"}},
         {"id":"4","at":4,"kind":"criteria-rejected","by":"human","proposal":{"kind":"revise","target":"a"}}]
      """.trimIndent()))
      .put("criteriaProposals", JSONArray("""[{"id":"proposal","kind":"add","text":"Three","annotation":"Keep this"}]"""))
    val goal = ObjectivesResponseParser.parseStateResponse(stateResponse(obj).body, "c1").objectives.single()
    assertEquals("commander", goal.criteria.first().by.kind)
    assertEquals(ObjectiveActor("objectiveRecord", "Planning"), goal.criteria.first().approvedBy)
    assertEquals(ObjectiveActor("commodore"), goal.criteria.last().approvedBy)
    assertEquals("Keep this", goal.criteriaProposals.single().annotation)
    val note = "가".repeat(300)
    fun body(text: String) = JSONObject(ObjectivesResponseParser.buildAnnotationBody("goal", "proposal", text, "ko").decodeToString())
    assertEquals(note, body(note).getString("annotation"))
    assertTrue(runCatching { body(note + "x") }.isFailure)
    val deletion = body("")
    assertEquals("", deletion.getString("annotation"))
    assertEquals("goal", deletion.getString("objectiveId"))
    assertEquals("proposal", deletion.getString("proposalId"))
    assertEquals("ko", deletion.getString("language"))
    val target = goal.livePersonHoldTargets.single()
    val returned = JSONObject(ObjectivesResponseParser.buildPersonHoldReturnBody(goal.id, target, "ko").decodeToString())
    assertEquals("criteria", returned.getString("target"))
  }

  @Test
  fun directObjectiveFallbackOpensArchivedObjectivesAndEnforcesOwnershipAndAuthBoundaries() = runBlocking {
    val target = SavedConsole(
      origin = "https://192.168.0.10:47470",
      hostname = "192.168.0.10",
      port = 47470,
      label = "Local",
      fingerprint = "a".repeat(64),
    )
    fun makeSession(grade: String = ConsoleEntry.ACCESS_FULL) = ConsoleSessionHandle(
      activeConsoleId = "console-1",
      accountKey = "acc-1",
      sessionKey = "sess-fb",
      accessGrade = grade,
      target = target,
      client = FleetRemoteClient(),
      cookies = emptyMap(),
      onUnauthorized = {},
    )
    fun jsonResponse(status: Int, obj: JSONObject) = ConsoleJSONResponse(
      status = status,
      body = obj.toString().toByteArray(Charsets.UTF_8),
    )

    val fullSession = makeSession()

    // Completed archived objective owned by c1 opens read-only.
    val doneArchived = objectiveJson("obj-done-arch", commodoreId = "c1", archived = true, doneAt = 1_765_000_000_000L)
    val doneResult = fetchDirectObjectiveFallback(
      session = fullSession,
      selection = ObjectiveSelectionKey("c1", "obj-done-arch"),
      postObjectiveGet = { jsonResponse(200, JSONObject().put("objective", doneArchived)) },
    )
    assertTrue(doneResult is DirectObjectiveFallbackResult.Archived)
    assertEquals("obj-done-arch", (doneResult as DirectObjectiveFallbackResult.Archived).objective.id)
    assertTrue(doneResult.objective.archived)

    // Unfinished archived objective owned by c1 also opens read-only.
    val openArchived = objectiveJson("obj-open-arch", commodoreId = "c1", archived = true)
    val openResult = fetchDirectObjectiveFallback(
      session = fullSession,
      selection = ObjectiveSelectionKey("c1", "obj-open-arch"),
      postObjectiveGet = { jsonResponse(200, JSONObject().put("objective", openArchived)) },
    )
    assertTrue(openResult is DirectObjectiveFallbackResult.Archived)
    assertFalse((openResult as DirectObjectiveFallbackResult.Archived).objective.isDone)

    // Cross-owner, removed, unrecorded, invalid ID, and 404/unknown_objective fail closed as Missing.
    val foreign = objectiveJson("obj-foreign", commodoreId = "c2", archived = true)
    assertEquals(
      DirectObjectiveFallbackResult.Missing,
      fetchDirectObjectiveFallback(fullSession, ObjectiveSelectionKey("c1", "obj-foreign")) {
        jsonResponse(200, JSONObject().put("objective", foreign))
      },
    )
    val removed = objectiveJson("obj-rem", commodoreId = "c1", archived = true, removed = true)
    assertEquals(
      DirectObjectiveFallbackResult.Missing,
      fetchDirectObjectiveFallback(fullSession, ObjectiveSelectionKey("c1", "obj-rem")) {
        jsonResponse(200, JSONObject().put("objective", removed))
      },
    )
    assertEquals(
      DirectObjectiveFallbackResult.Missing,
      fetchDirectObjectiveFallback(fullSession, ObjectiveSelectionKey("c1", "..")) {
        error("must not call network for invalid id")
      },
    )
    assertEquals(
      DirectObjectiveFallbackResult.Missing,
      fetchDirectObjectiveFallback(fullSession, ObjectiveSelectionKey("c1", "obj-gone")) {
        jsonResponse(404, JSONObject().put("error", "unknown_objective"))
      },
    )

    // 401/403 and monitoring-only sessions fail closed as Blocked.
    assertEquals(
      DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.UNAUTHORIZED),
      fetchDirectObjectiveFallback(fullSession, ObjectiveSelectionKey("c1", "obj-auth")) {
        jsonResponse(401, JSONObject().put("error", "unauthorized"))
      },
    )
    assertEquals(
      DirectObjectiveFallbackResult.Blocked(ObjectivesBlockReason.ACCESS_DENIED),
      fetchDirectObjectiveFallback(makeSession(ConsoleEntry.ACCESS_MONITORING), ObjectiveSelectionKey("c1", "obj-ro")) {
        error("must not call network for monitoring session")
      },
    )
  }
}
