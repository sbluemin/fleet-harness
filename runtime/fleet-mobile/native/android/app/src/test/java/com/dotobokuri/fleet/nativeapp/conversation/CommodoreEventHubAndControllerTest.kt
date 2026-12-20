package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.admiral.AdmiralFeed
import com.dotobokuri.fleet.nativeapp.admiral.AdmiralLive
import com.dotobokuri.fleet.nativeapp.connections.HomeRosterEvent
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CommodoreEventHubAndControllerTest {

  @Test
  fun admiralEchoAndOlderPageCannotDuplicateOrRecoverClearedMessages() {
    val message = org.json.JSONObject("""{"kind":"message","seq":9,"text":"hello"}""")
    val page = org.json.JSONObject("""{"entries":[{"seq":8,"kind":"text"}],"hasMore":true,"clearedThrough":0}""")
    val feed = AdmiralFeed().append(message).append(message).page(page, older = true)
    assertEquals(listOf(8L, 9L), feed.entries.map { it.optLong("seq") })
    val delta = org.json.JSONObject("""{"kind":"text-delta","turnId":"new","text":"answer"}""")
    val live = AdmiralLive().delta(delta)
    val report = org.json.JSONObject("""{"kind":"text","turnId":"previous","seq":10,"reportDelegationIds":["d"]}""")
    val streamed = feed.copy(live = live).append(report)
    assertEquals("answer", streamed.live.text)
    val cleared = streamed.clearThrough(11).page(page, older = true).append(message)
    assertTrue(cleared.entries.isEmpty())
    assertFalse(cleared.hasMore)
    assertEquals(AdmiralLive(), cleared.live)
  }

  private suspend fun waitUntil(timeoutMs: Long = 2_000L, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!predicate()) {
      if (System.currentTimeMillis() >= deadline) {
        throw AssertionError("Timed out waiting for condition after ${timeoutMs}ms")
      }
      delay(5)
    }
  }

  @Test
  fun homeOnly_reportsRosterEventsBeforeTargetFilter_andExcludesDeltas() = runBlocking {
    val reported = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    val channel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val attempts = AtomicInteger(0)

    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = {
        attempts.incrementAndGet()
        flow {
          for (ev in channel) emit(ev)
        }
      },
      reportRoster = { ev, id -> reported.add(ev to id) },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 20L,
      maxReconnectDelayMs = 80L,
    )

    val release = hub.acquireForegroundLease()
    waitUntil { attempts.get() == 1 }

    val changes = mutableListOf<HubSignal.Objective>()
    val detach = hub.subscribe("a") { if (it is HubSignal.Objective) changes += it }
    fun sendChange(json: String) {
      channel.trySend(requireNotNull(objectiveChange(org.json.JSONObject(json))))
    }
    channel.trySend(ConversationEvent.Opened)
    sendChange("""{"op":"remove","commodoreId":"b","objectiveId":"other"}""")
    sendChange("""{"op":"upsert","commodoreId":"a","objectiveId":"one","objective":{"id":"one","commodoreId":"a"}}""")
    sendChange("""{"op":"upsert","commodoreId":"a","objectiveId":"one","objective":{"id":"one","commodoreId":"a","removed":{}}}""")
    sendChange("""{"op":"remove","commodoreId":"a","objectiveId":"two"}""")
    channel.trySend(ConversationEvent.Data("""{"op":"transcript","commodoreId":"a","entry":{"seq":1,"at":1000,"kind":"message","text":"hi"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"transcript","commodoreId":"a","entry":{"seq":2,"at":1500,"kind":"wake","reasons":["human"]}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"text-delta","text":"delta"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"tool-start","name":"bash"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"transcript","commodoreId":"a","entry":{"seq":3,"at":1800,"kind":"text","text":"reply"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"state","change":"language","commodoreId":"a","state":{"language":"ko"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"state","change":"alias","commodoreId":"a","state":{"alias":"Alpha"}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"run","commodoreId":"a","run":{"phase":"turn"}}"""))
    // Non-clear state carrying a higher transcriptClearedThrough prioritizes CLEARED; repeating same boundary is ignored.
    channel.trySend(ConversationEvent.Data("""{"op":"state","change":"alias","commodoreId":"a","state":{"alias":"Alpha2","transcriptClearedThrough":5}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":5}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"state","change":"order","commodoreId":"a","state":{"transcriptClearedThrough":5}}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"removing","commodoreId":"b"}"""))
    channel.trySend(ConversationEvent.Data("""{"op":"removed","commodoreId":"b"}"""))

    waitUntil { reported.size >= 10 }
    detach()
    assertEquals(
      listOf(HubSignal.Objective("one", false), HubSignal.Objective("one", true), HubSignal.Objective("two", true)),
      changes,
    )
    assertEquals(
      listOf(
        HomeRosterEvent.GAP to null,
        HomeRosterEvent.READY to null,
        HomeRosterEvent.CHANGED to "a", // seq 1 message
        HomeRosterEvent.CHANGED to "a", // seq 3 text (seq 2 wake & live deltas excluded)
        HomeRosterEvent.CHANGED to "a", // state alias (state language excluded)
        HomeRosterEvent.CHANGED to "a", // op run
        HomeRosterEvent.CLEARED to "a", // transcriptClearedThrough=5 takes priority
        HomeRosterEvent.CHANGED to "a", // repeated boundary with change=order reports CHANGED (clear repeat ignored)
        HomeRosterEvent.NOT_FOUND to "b",
        HomeRosterEvent.REMOVED to "b",
      ),
      reported.toList(),
    )

    release()
    hub.invalidate()
  }

  @Test
  fun multipleLeases_noDuplicateSocket_andPreviousAttemptTerminatesBeforeNext() = runBlocking {
    val reported = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    val lifecycleOrder = CopyOnWriteArrayList<String>()
    val attempts = AtomicInteger(0)
    val firstCancelled = CompletableDeferred<Unit>()

    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = {
        val n = attempts.incrementAndGet()
        flow {
          lifecycleOrder.add("start:$n")
          emit(ConversationEvent.Opened)
          try {
            CompletableDeferred<Unit>().await()
          } finally {
            lifecycleOrder.add("end:$n")
            if (n == 1) firstCancelled.complete(Unit)
          }
        }
      },
      reportRoster = { ev, id -> reported.add(ev to id) },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 15L,
      maxReconnectDelayMs = 60L,
    )

    val lease1 = hub.acquireForegroundLease()
    waitUntil { hub.isReady }
    // Second overlapping lease (e.g. recomposition / multiple list lifecycles) must not open a second socket.
    val lease2 = hub.acquireForegroundLease()
    delay(25)
    assertEquals(1, attempts.get())
    assertEquals(listOf(HomeRosterEvent.GAP to null, HomeRosterEvent.READY to null), reported.toList())

    // Releasing one lease keeps the socket alive.
    lease2()
    delay(20)
    assertTrue(hub.isReady)
    assertEquals(1, attempts.get())

    // Releasing last lease stops attempt 1; re-acquiring must wait for attempt 1 teardown before attempt 2 starts.
    lease1()
    val lease3 = hub.acquireForegroundLease()
    waitUntil { attempts.get() == 2 && hub.isReady }
    assertTrue(firstCancelled.isCompleted)
    assertEquals(listOf("start:1", "end:1", "start:2"), lifecycleOrder.toList())

    lease3()
    hub.invalidate()
  }

  @Test
  fun delayedReadyAfterDeactivationOrInvalidation_isBlocked_andGenerationsStayIsolated() = runBlocking {
    val reportedOld = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    val reportedNew = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    val oldChannel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val newChannel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val oldValid = AtomicBoolean(true)
    var invalidateOldCallback: (() -> Unit)? = null

    val oldHub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = { flow { for (ev in oldChannel) emit(ev) } },
      reportRoster = { ev, id -> reportedOld.add(ev to id) },
      isSessionValid = { oldValid.get() },
      observeInvalidation = { cb -> invalidateOldCallback = cb; {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val newHub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = { flow { for (ev in newChannel) emit(ev) } },
      reportRoster = { ev, id -> reportedNew.add(ev to id) },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )

    val oldLease = oldHub.acquireForegroundLease()
    waitUntil { reportedOld.isNotEmpty() }

    // Invalidate old generation before delayed Opened arrives.
    oldValid.set(false)
    invalidateOldCallback?.invoke()
    oldChannel.trySend(ConversationEvent.Opened)
    delay(30)
    assertFalse(reportedOld.any { it.first == HomeRosterEvent.READY })

    // New generation operates independently.
    val newLease = newHub.acquireForegroundLease()
    newChannel.trySend(ConversationEvent.Opened)
    waitUntil { newHub.isReady }
    assertEquals(listOf(HomeRosterEvent.GAP to null, HomeRosterEvent.READY to null), reportedNew.toList())

    oldLease()
    newLease()
    newHub.invalidate()
  }

  @Test
  fun expiredAttemptCannotPublishEvenWhenItsCallbackArrivesInANewForeground() = runBlocking {
    val callbacks = mutableListOf<FlowCollector<ConversationEvent>>()
    val reports = mutableListOf<HomeRosterEvent>()
    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = {
        object : Flow<ConversationEvent> {
          override suspend fun collect(collector: FlowCollector<ConversationEvent>) {
            callbacks.add(collector)
            awaitCancellation()
          }
        }
      },
      reportRoster = { event, _ -> reports.add(event) },
      isSessionValid = { true }, observeInvalidation = { {} },
    )
    val first = hub.acquireForegroundLease()
    waitUntil { callbacks.size == 1 }
    first()
    // Reactivate twice while the first attempt is still unwinding.
    hub.acquireForegroundLease().invoke()
    val release = hub.acquireForegroundLease()
    waitUntil { callbacks.size == 2 }
    callbacks.first().emit(ConversationEvent.Opened)
    assertFalse(hub.isReady)
    callbacks.last().emit(ConversationEvent.Opened)
    callbacks.last().emit(ConversationEvent.Opened)
    callbacks.first().emit(ConversationEvent.Data("""{"op":"removed","commodoreId":"a"}"""))
    assertEquals(1, reports.count { it == HomeRosterEvent.READY })
    assertFalse(reports.contains(HomeRosterEvent.REMOVED))
    release()
    callbacks.last().emit(ConversationEvent.Opened)
    assertEquals(HomeRosterEvent.GAP, reports.last())
    hub.invalidate()
  }

  @Test
  fun clearRacingFirstReadRejectsStalePagesWithoutLoopingOrReplayingOnReentry() = runBlocking {
    val dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
    val frames = Channel<ConversationEvent>(Channel.UNLIMITED)
    val reports = mutableListOf<HomeRosterEvent>()
    val hub = CommodoreEventHub(
      dispatcher = dispatcher,
      eventsProvider = { flow { for (frame in frames) emit(frame) } },
      reportRoster = { event, _ -> reports.add(event) },
      isSessionValid = { true }, observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val release = hub.acquireForegroundLease()
    val responses = Channel<String>(Channel.UNLIMITED)
    var reads = 0
    val controllerScope = CoroutineScope(SupervisorJob() + dispatcher)
    fun controller() = ConversationController(
      coroutineScope = controllerScope, memoryStore = ConversationMemoryStore(),
      scope = ConversationScopeKey("c", "account", "a"), sessionKey = "s",
      initialCommodoreName = "test", initialReadOnly = false, strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> reads++; responses.receive() },
      messageSender = { _, _ -> error("unused") }, eventHub = hub, ioDispatcher = dispatcher,
    )
    val stale = """{"commodoreId":"a","entries":[{"kind":"message","seq":1,"at":1,"text":"stale"}],"hasMore":false,"clearedThrough":0}"""
    val first = controller()
    first.setActive(true)
    waitUntil { reads == 1 }
    frames.send(ConversationEvent.Opened)
    frames.send(ConversationEvent.Data("""{"op":"state","change":"clear","commodoreId":"a","state":{"transcriptClearedThrough":5}}"""))
    waitUntil { reports.last() == HomeRosterEvent.CLEARED }
    responses.send(stale)
    waitUntil { reads == 2 }
    assertTrue(first.uiState.value.entries.isEmpty())
    responses.send(stale)
    waitUntil { first.uiState.value.loadError != null }
    assertFalse(first.uiState.value.historyVerified)
    first.dispose()
    val replacement = controller()
    replacement.setActive(true)
    responses.send(stale)
    waitUntil { replacement.uiState.value.loadError != null }
    assertTrue(replacement.uiState.value.entries.isEmpty())
    assertEquals(3, reads)
    replacement.dispose()
    release()
    hub.invalidate()
    controllerScope.cancel()
  }

  @Test
  fun activeTargetFilter_midStreamJoin_gapHideHistory_reopenResync_andNoInactiveReplay() = runBlocking {
    val reported = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    var currentChannel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val attemptCount = AtomicInteger(0)
    val transcriptCalls = AtomicInteger(0)
    val store = ConversationMemoryStore()
    val scope = ConversationScopeKey("c1", "acc1", "a")
    val cs = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)

    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = {
        val n = attemptCount.incrementAndGet()
        if (n > 1) currentChannel = Channel(Channel.UNLIMITED)
        val ch = currentChannel
        flow {
          for (ev in ch) emit(ev)
        }
      },
      reportRoster = { ev, id -> reported.add(ev to id) },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 20L,
      maxReconnectDelayMs = 60L,
    )

    val release = hub.acquireForegroundLease()
    waitUntil { attemptCount.get() == 1 }
    currentChannel.trySend(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    // Emit an event BEFORE controller becomes active — must NOT be replayed to inactive screen.
    currentChannel.trySend(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{"kind":"text-delta","text":"stale-before-join"}}"""))
    delay(15)

    val ctrl = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = scope,
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ ->
        transcriptCalls.incrementAndGet()
        """{"commodoreId":"a","entries":[{"seq":1,"at":1000,"kind":"message","text":"hello"}],"hasMore":false,"clearedThrough":0}"""
      },
      messageSender = { _, _ -> """{"commodoreId":"a","entry":{"seq":2,"at":2000,"kind":"message","text":"sent"}}""" },
      eventHub = hub,
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 20L,
      maxReconnectDelayMs = 60L,
    )

    // Mid-stream join while hub is already READY immediately fetches latest without replay of stale delta.
    ctrl.setActive(true)
    waitUntil { ctrl.uiState.value.historyVerified }
    assertEquals(listOf(1L), ctrl.uiState.value.entries.map { it.seq })
    assertEquals("", ctrl.uiState.value.liveText)

    // Foreign target "b" reports CHANGED("b") to roster but does not enter "a"'s controller.
    currentChannel.trySend(ConversationEvent.Data("""{"op":"transcript","commodoreId":"b","entry":{"seq":9,"at":9000,"kind":"text","text":"foreign"}}"""))
    waitUntil { reported.contains(HomeRosterEvent.CHANGED to "b") }
    assertEquals(listOf(1L), ctrl.uiState.value.entries.map { it.seq })

    // Streamed goal labels belong to the verified body and must clear along with its text.
    currentChannel.trySend(ConversationEvent.Data("""{"op":"live","commodoreId":"a","live":{
      "kind":"text-delta","text":"now","report":{"blockId":"r","objectives":[{"title":"A","state":"merge"}]}}}"""))
    waitUntil { ctrl.uiState.value.liveText == "now" }
    assertEquals("merge", ctrl.uiState.value.liveReply?.reportObjectives?.single()?.state)

    // Draft survives disconnect GAP (hideHistory) and reconnect READY (resync without duplicates).
    ctrl.onDraftChanged("작성 중인 초안")
    currentChannel.close() // triggers disconnect GAP
    waitUntil { !ctrl.uiState.value.historyVerified && ctrl.uiState.value.entries.isEmpty() }
    assertEquals(null, ctrl.uiState.value.liveReply)
    assertEquals("작성 중인 초안", ctrl.uiState.value.draftText)

    waitUntil { attemptCount.get() >= 2 }
    currentChannel.trySend(ConversationEvent.Opened)
    waitUntil { ctrl.uiState.value.historyVerified }
    assertEquals(listOf(1L), ctrl.uiState.value.entries.map { it.seq })
    assertEquals("작성 중인 초안", ctrl.uiState.value.draftText)

    ctrl.dispose()
    release()
    hub.invalidate()
    cs.cancel()
  }

  @Test
  fun bodyResponses_reportClearedThrough_confirmedSend_403_404_andMonitoringOpensNoSocket() = runBlocking {
    val reported = CopyOnWriteArrayList<Pair<HomeRosterEvent, String?>>()
    val channel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val cs = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    val store = ConversationMemoryStore()

    // Monitoring / invalid handle never opens a socket.
    val monitoringAttempts = AtomicInteger(0)
    val monitoringHub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = { monitoringAttempts.incrementAndGet(); flow {} },
      reportRoster = { ev, id -> reported.add(ev to id) },
      isSessionValid = { false },
      observeInvalidation = { {} },
    )
    val monLease = monitoringHub.acquireForegroundLease()
    delay(20)
    assertEquals(0, monitoringAttempts.get())
    assertTrue(reported.isEmpty())
    monLease()
    monitoringHub.invalidate()

    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = { flow { for (ev in channel) emit(ev) } },
      reportRoster = { ev, id -> reported.add(ev to id) },
      isSessionValid = { true },
      observeInvalidation = { {} },
      ioDispatcher = Dispatchers.Unconfined,
    )
    val lease = hub.acquireForegroundLease()
    channel.trySend(ConversationEvent.Opened)
    waitUntil { hub.isReady }

    // 1. Transcript with new clearedThrough > 0 reports CLEARED(id), confirmed send reports CHANGED(id).
    val ctrl1 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "a"),
      sessionKey = "s1",
      initialCommodoreName = "Alpha",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> """{"commodoreId":"a","entries":[{"seq":5,"at":5000,"kind":"message","text":"after-clear"}],"hasMore":false,"clearedThrough":4}""" },
      messageSender = { text, _ -> """{"commodoreId":"a","entry":{"seq":6,"at":6000,"kind":"message","text":"$text"}}""" },
      eventHub = hub,
      ioDispatcher = Dispatchers.Unconfined,
    )
    ctrl1.setActive(true)
    waitUntil { ctrl1.uiState.value.historyVerified }
    assertTrue(reported.contains(HomeRosterEvent.CLEARED to "a"))

    ctrl1.onDraftChanged("ping")
    ctrl1.sendDraft()
    waitUntil { ctrl1.uiState.value.entries.any { it.seq == 6L } }
    // WSS echo of the same seq=6 must be deduplicated against the HTTP receipt's CHANGED report.
    channel.trySend(ConversationEvent.Data("""{"op":"transcript","commodoreId":"a","entry":{"seq":6,"at":6000,"kind":"message","text":"ping"}}"""))
    delay(20)
    assertEquals(1, reported.count { it == (HomeRosterEvent.CHANGED to "a") })
    ctrl1.dispose()

    // 2. Individual 403 reports FORBIDDEN(id) and revokes.
    val ctrl403 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "b"),
      sessionKey = "s1",
      initialCommodoreName = "Beta",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> throw FleetException(FleetErrorCode.ACCESS_DENIED, httpStatus = 403) },
      messageSender = { _, _ -> throw AssertionError("unused") },
      eventHub = hub,
      ioDispatcher = Dispatchers.Unconfined,
    )
    ctrl403.setActive(true)
    waitUntil { reported.contains(HomeRosterEvent.FORBIDDEN to "b") }
    assertTrue(ctrl403.uiState.value.readOnly)
    ctrl403.dispose()

    // 3. Individual 404 reports NOT_FOUND(id) and marks removed.
    val ctrl404 = ConversationController(
      coroutineScope = cs,
      memoryStore = store,
      scope = ConversationScopeKey("c1", "acc1", "c"),
      sessionKey = "s1",
      initialCommodoreName = "Gamma",
      initialReadOnly = false,
      strings = ConversationStrings(Locale.KOREAN),
      transcriptFetcher = { _, _ -> throw FleetException(FleetErrorCode.INVALID_RESPONSE, httpStatus = 404) },
      messageSender = { _, _ -> throw AssertionError("unused") },
      eventHub = hub,
      ioDispatcher = Dispatchers.Unconfined,
    )
    ctrl404.setActive(true)
    waitUntil { reported.contains(HomeRosterEvent.NOT_FOUND to "c") }
    assertTrue(ctrl404.uiState.value.isRemoved)
    ctrl404.dispose()

    lease()
    hub.invalidate()
    cs.cancel()
  }
}
