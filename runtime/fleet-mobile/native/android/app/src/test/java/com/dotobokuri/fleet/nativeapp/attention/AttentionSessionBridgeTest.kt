package com.dotobokuri.fleet.nativeapp.attention

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.conversation.ConversationEvent
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import com.dotobokuri.fleet.nativeapp.conversation.RemoteFrame
import com.dotobokuri.fleet.nativeapp.remote.ComputerDirectory
import com.dotobokuri.fleet.nativeapp.remote.PreviewResponse
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.RemoteStateStore
import com.dotobokuri.fleet.nativeapp.remote.decode
import com.dotobokuri.fleet.nativeapp.remote.pollPreview
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttentionSessionBridgeTest {

  private class FakeConsoleTransport : ConsoleTransport {
    val posts = CopyOnWriteArrayList<Pair<ConsoleRoute, String>>()
    var onPost: (ConsoleRoute, String) -> ConsoleJSONResponse = { route, _ ->
      when (route) {
        ConsoleRoute.APPROVALS_LIST -> ConsoleJSONResponse(200, """{"requests":[]}""".encodeToByteArray())
        ConsoleRoute.APPROVALS_ANSWER -> ConsoleJSONResponse(200, """{"request":{"id":"req-1","status":"approved"}}""".encodeToByteArray())
        ConsoleRoute.COMMODORE_STATE -> ConsoleJSONResponse(200, """{"commodoreId":"owner-1","state":{"asks":[]}}""".encodeToByteArray())
        ConsoleRoute.COMMODORE_ASK_ANSWER -> ConsoleJSONResponse(200, """{"commodoreId":"owner-1","ask":{"id":"ask-1","settled":{"outcome":"answered"}}}""".encodeToByteArray())
        else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
      }
    }

    override fun post(
      target: SavedConsole,
      cookies: Map<String, String>,
      route: ConsoleRoute,
      body: ByteArray,
      clientSendId: UUID?,
      request: RequestLifetime,
    ): ConsoleJSONResponse {
      val text = body.decodeToString()
      posts.add(route to text)
      return onPost(route, text)
    }

    override fun join(target: SavedConsole, token: String?, deviceName: String, existingCookies: Map<String, String>): JoinResult =
      throw UnsupportedOperationException()

    override fun fetchCommodores(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult =
      throw UnsupportedOperationException()

    override fun fetchRoster(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult =
      throw UnsupportedOperationException()

    override fun fetchAvatars(target: SavedConsole, cookies: Map<String, String>): Map<String, AvatarLook> =
      throw UnsupportedOperationException()
  }

  private val savedConsole = SavedConsole(
    origin = "https://127.0.0.1:47471",
    hostname = "127.0.0.1",
    port = 47471,
    label = "Synthetic",
    fingerprint = "A".repeat(64),
  )

  private fun newSession(
    transport: FakeConsoleTransport,
    sessionKey: String = "sess-1",
    accessGrade: String = ConsoleEntry.ACCESS_FULL,
    onUnauthorized: (Boolean) -> Unit = {},
  ) = ConsoleSessionHandle(
    activeConsoleId = "console-1",
    accountKey = "acct-1",
    sessionKey = sessionKey,
    accessGrade = accessGrade,
    target = savedConsole,
    client = transport,
    cookies = mapOf("fleet_console_session_47471" to "synthetic"),
    onUnauthorized = onUnauthorized,
  )

  private fun waitUntil(timeoutMs: Long = 2_000L, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!predicate()) {
      if (System.currentTimeMillis() > deadline) throw AssertionError("Condition timed out")
      Thread.sleep(10)
    }
  }

  @Test
  fun fullSessionHubEventsAndResponsesRouteThroughConsoleSessionHandle() = runBlocking {
    val transport = FakeConsoleTransport()
    val session = newSession(transport)
    val channel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      eventsProvider = { channel.consumeAsFlow() },
      reportRoster = { _, _ -> },
      isSessionValid = { session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL },
      observeInvalidation = session::onInvalidate,
      dispatcher = Dispatchers.Unconfined,
      ioDispatcher = Dispatchers.Unconfined,
    )
    val clockNow = 1_000L
    val binding = AttentionSessionBinding(
      session = session,
      hub = hub,
      dispatcher = Dispatchers.Default,
      clock = { clockNow },
    )
    val releaseLease = hub.acquireForegroundLease()

    try {
      val askStateJson = """{"commodoreId":"owner-1","state":{"description":{"text":"prior","rev":1,"updatedAt":1000},"asks":[{"id":"ask-1","reason":"Need ok","settled":null,"questions":[{"id":"q1","header":"H","text":"Go?","multiSelect":false,"options":[{"id":"yes","label":"Yes","description":null}]}]}]}}"""
      transport.onPost = { route, _ ->
        when (route) {
          ConsoleRoute.APPROVALS_LIST -> ConsoleJSONResponse(200, """{"requests":[]}""".encodeToByteArray())
          ConsoleRoute.COMMODORE_STATE -> ConsoleJSONResponse(200, askStateJson.encodeToByteArray())
          ConsoleRoute.APPROVALS_ANSWER -> ConsoleJSONResponse(200, """{"request":{"id":"req-1","status":"approved"}}""".encodeToByteArray())
          ConsoleRoute.COMMODORE_ASK_ANSWER -> ConsoleJSONResponse(200, """{"commodoreId":"owner-1","ask":{"id":"ask-1","settled":{"outcome":"answered"}}}""".encodeToByteArray())
          else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }

      // Single hub Opened -> triggers initial APPROVALS_LIST fetch.
      channel.send(ConversationEvent.Opened)
      waitUntil { transport.posts.any { it.first == ConsoleRoute.APPROVALS_LIST } && binding.store.state.value.approvalsReady }

      // Objective owner hint + approval:state + objective-use:state arrive on the single hub.
      channel.send(ConversationEvent.Objective("owner-1", "obj-1", hidden = false))
      val compApprovalJson = """{"requests":[{"id":"req-1","type":"computer.use","retention":"memory","status":"pending","expiresAt":9000,"payload":{"objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"]}}]}"""
      val compUseJson = """{"requests":[{"id":"req-1","capability":"computer","objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"],"expiresAt":9000}]}"""
      val firstEpoch = requireNotNull(binding.store.snapshotEpochs(binding.scope))
      channel.send(ConversationEvent.ApprovalState(compApprovalJson))
      channel.send(ConversationEvent.ObjectiveUseState(compUseJson))
      waitUntil {
        val epochs = requireNotNull(binding.store.snapshotEpochs(binding.scope))
        epochs.first > firstEpoch.first && epochs.second > firstEpoch.second &&
          binding.store.state.value.entries.any { it.request.id == "req-1" && it.isSubmittable }
      }

      // Both snapshots must yield one home shortcut to the panel, even with a session wait.
      val owner = CommodoreItem("owner-1", "Owner", CommodoreStatus.IDLE)
      val board = HomeActiveObjectiveItem("obj-1", owner.id, owner.name, "Build", HomeObjectiveTone.AWAITING,
        null, clockNow, waitingParticipant = "m1")
      val home = AttentionProjection(binding.store.state.value, listOf(board), listOf(owner), clockNow, true)
      val shortcut = home.rows.single()
      assertEquals("approval:req-1", shortcut.id)
      assertEquals(AttentionDestination.Approvals, shortcut.destination)

      // Submit the panel's selection through APPROVALS_ANSWER.
      val compSel = home.entries.single().selection
      assertEquals("req-1", compSel.request.id)
      assertEquals(
        AttentionSubmitOutcome.Resolved(AttentionTerminalReason.APPROVED),
        binding.store.submit(compSel, AttentionDecision.Always),
      )
      assertTrue(transport.posts.any { (r, body) -> r == ConsoleRoute.APPROVALS_ANSWER && JSONObject(body).getString("decision") == "always" })

      // Commodore asks state update -> fetches COMMODORE_STATE -> submits COMMODORE_ASK_ANSWER.
      channel.send(ConversationEvent.Data("""{"commodoreId":"owner-1","op":"state","change":"asks"}"""))
      waitUntil { binding.store.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-1") != null }
      val askSel = binding.store.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-1")!!
      assertEquals(
        AttentionSubmitOutcome.Resolved(AttentionTerminalReason.APPROVED),
        binding.store.submit(askSel, AttentionDecision.Answers(listOf(AttentionAnswer("q1", listOf("yes"), "")))),
      )
      assertTrue(transport.posts.any { (r, body) -> r == ConsoleRoute.COMMODORE_ASK_ANSWER && JSONObject(body).getString("askId") == "ask-1" })

      // approval:notice records terminal outcome without overwriting active items.
      channel.send(ConversationEvent.ApprovalNotice("""{"id":"req-2","type":"commodore.description","status":"withdrawn","payload":{"targetId":"owner-1"}}"""))
      waitUntil {
        binding.store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.DESCRIPTION, "req-2")]?.reason == AttentionTerminalReason.WITHDRAWN
      }

      // Gap -> Opened (reconnect) invalidates pre-reconnect selections and triggers reconciliation fetch.
      val comp3Json = """{"requests":[{"id":"req-3","type":"computer.use","retention":"memory","status":"pending","expiresAt":9000,"payload":{"objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"]}}]}"""
      val comp3UseJson = """{"requests":[{"id":"req-3","capability":"computer","objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"],"expiresAt":9000}]}"""
      // The two hub events are consumed asynchronously. Seeing the first selection is not a barrier:
      // a late usage event would finish reconciliation between applyReconnected and submit.
      val beforePair = requireNotNull(binding.store.snapshotEpochs(binding.scope))
      val originalPost = transport.onPost
      transport.onPost = { route, body ->
        if (route == ConsoleRoute.APPROVALS_LIST) ConsoleJSONResponse(200, comp3Json.encodeToByteArray())
        else originalPost(route, body)
      }
      channel.send(ConversationEvent.ApprovalState(comp3Json))
      // If the preceding usage snapshot conflicts, allow its authoritative read to finish
      // before delivering the matching usage event. No pending read may straddle reconnect.
      waitUntil {
        val epochs = requireNotNull(binding.store.snapshotEpochs(binding.scope))
        epochs.first > beforePair.first && binding.store.state.value.entries.any {
          it.request.id == "req-3" && it.isSubmittable
        }
      }
      channel.send(ConversationEvent.ObjectiveUseState(comp3UseJson))
      waitUntil {
        val epochs = requireNotNull(binding.store.snapshotEpochs(binding.scope))
        epochs.first > beforePair.first && epochs.second > beforePair.second &&
          binding.store.state.value.entries.any { it.request.id == "req-3" && it.isSubmittable }
      }
      val preReconnectSel = binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-3")!!
      val listCountBeforeReconnect = transport.posts.count { it.first == ConsoleRoute.APPROVALS_LIST }

      // Test both sides of the store's reconnect transition without pretending to reopen a socket.
      val answerCountBeforeReconnect = transport.posts.count { it.first == ConsoleRoute.APPROVALS_ANSWER }
      binding.store.applyReconnected(binding.scope)
      assertEquals(
        AttentionSubmitOutcome.Rejected(AttentionRejectReason.CONFLICT_OR_RECONCILING),
        binding.store.submit(preReconnectSel, AttentionDecision.Always),
      )
      assertEquals(answerCountBeforeReconnect, transport.posts.count { it.first == ConsoleRoute.APPROVALS_ANSWER })
      binding.store.refreshApprovals(binding.scope)
      assertEquals(
        AttentionSubmitOutcome.Rejected(AttentionRejectReason.STALE_SELECTION),
        binding.store.submit(preReconnectSel, AttentionDecision.Always),
      )
      assertEquals(answerCountBeforeReconnect, transport.posts.count { it.first == ConsoleRoute.APPROVALS_ANSWER })
      assertEquals(listCountBeforeReconnect + 1, transport.posts.count { it.first == ConsoleRoute.APPROVALS_LIST })
    } finally {
      releaseLease()
      binding.dispose()
      hub.invalidate()
      session.invalidate()
      channel.close()
    }
  }

  @Test
  fun streamedRemoteStateWinsAndDisconnectClearsTargets() = runBlocking {
    val session = newSession(FakeConsoleTransport())
    val channel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val started = CompletableDeferred<Unit>()
    val cancelled = CompletableDeferred<Unit>()
    val remote = RemoteStateStore(session.accessGrade) { feed ->
      if (feed == RemoteFeed.PREVIEW) {
        started.complete(Unit)
        try { awaitCancellation() } finally { cancelled.complete(Unit) }
      }
      ConsoleJSONResponse(200, "{}".encodeToByteArray())
    }
    val hub = CommodoreEventHub(
      eventsProvider = { channel.consumeAsFlow() }, reportRoster = { _, _ -> },
      isSessionValid = { session.isValid }, observeInvalidation = session::onInvalidate,
      dispatcher = Dispatchers.Unconfined, remote = remote,
    )
    val release = hub.acquireForegroundLease()
    try {
      channel.send(ConversationEvent.Opened)
      waitUntil { started.isCompleted }
      val json = JSONObject("""{"sending":true,"targets":[
        {"id":"one","commodoreId":"owner-1","actor":"member","objectiveId":"obj-1"},
        {"id":"two","commodoreId":"owner-2","minimized":true}]}""")
      channel.send(RemoteFrame(RemoteFeed.PREVIEW, requireNotNull(RemoteFeed.PREVIEW.decode(json, true))))
      waitUntil { cancelled.isCompleted && remote.state.value.targets.size == 2 }
      val targets = remote.state.value.targets
      assertTrue(targets.last().minimized)
      val board = HomeActiveObjectiveItem("obj-1", "owner-1", "Owner", "Build", HomeObjectiveTone.RUNNING,
        null, 1, memberRoles = mapOf("member" to "Designer"))
      val directory = ComputerDirectory(emptyList(), listOf(board.toBoard()))
      val use = RemoteFeed.USE.decode(JSONObject("""{"computer":["obj-1"],"computerActor":"member"}"""), true)!!
      assertEquals("Designer · Build", use.users(directory).single().name)
      assertNull(use.users(ComputerDirectory(emptyList(), emptyList())).single().name)
    } finally {
      release()
      hub.invalidate()
      session.invalidate()
    }
    assertTrue(remote.state.value.targets.isEmpty())
  }

  @Test
  fun previewKeepsCursorAcrossTimeoutAndCancelsOutstandingRead() = runBlocking {
    val cursors = mutableListOf<Long>()
    val waiting = CompletableDeferred<Unit>()
    val job = launch {
      pollPreview(read = { after ->
        cursors.add(after)
        when (cursors.size) {
          1 -> PreviewResponse(200, byteArrayOf(1), 7, 100)
          2 -> PreviewResponse(204)
          else -> {
            waiting.complete(Unit)
            awaitCancellation()
          }
        }
      }, display = { _, age -> age == 100L })
    }
    waiting.await()
    job.cancelAndJoin()
    assertEquals(listOf(0L, 7L, 7L), cursors)
  }

  @Test
  fun monitoringSessionMakesZeroPostAndHubCalls() = runBlocking {
    val transport = FakeConsoleTransport()
    val session = newSession(transport, accessGrade = ConsoleEntry.ACCESS_MONITORING)
    assertNull(session.conversationEvents)
    assertFalse(RemoteFeed.PREVIEW.allowed(session.accessGrade))
    for (read in listOf<suspend () -> Any>(
      { session.readRemoteState(RemoteFeed.PREVIEW) }, { session.previewFrame("window", 0) },
    )) {
      val error = runCatching { read() }.exceptionOrNull() as? FleetException
      assertEquals(FleetErrorCode.ACCESS_DENIED, error?.code)
    }

    val registry = AttentionSessionRegistry()
    registry.syncSession(session)
    val store = registry.attentionStore.value
    assertNotNull(store)

    assertEquals(AttentionFetchResult.Forbidden, store!!.refreshApprovals())
    assertEquals(AttentionFetchResult.Forbidden, store.refreshOwnerQuestions("owner-1"))
    registry.updateObjectiveOwners(session, mapOf("obj-1" to "owner-1"))
    registry.syncVerifiedRosterOwners(session, listOf("owner-1"))
    assertEquals(0, transport.posts.size)
    assertFalse(store.state.value.approvalsReady)

    registry.clear()
    session.invalidate()
  }

  @Test
  fun sessionSwitchAnd403And401IsolateGenerations() = runBlocking {
    val transport1 = FakeConsoleTransport()
    var unauthorized1 = 0
    val session1 = newSession(transport1, sessionKey = "sess-1", onUnauthorized = { unauthorized1++ })
    val registry = AttentionSessionRegistry { AttentionSessionBinding(it, hub = null, clock = { 1_000L }) }

    registry.syncSession(session1)
    val store1 = registry.attentionStore.value!!
    val scope1 = AttentionScope("console-1", "acct-1", "sess-1")
    val req = AttentionRequest("req-1", "owner-1", AttentionRequest.Payload.Computer("obj-1", listOf("shell"), listOf("m1"), 9_000L))
    store1.applyApprovalSnapshot(scope1, listOf(req))
    val sel1 = store1.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!

    // 403 downgrades permission only; session remains valid and onUnauthorized is not called.
    transport1.onPost = { _, _ -> ConsoleJSONResponse(403, "{}".encodeToByteArray()) }
    assertEquals(AttentionSubmitOutcome.Forbidden, store1.submit(sel1, AttentionDecision.Always))
    assertTrue(session1.isValid)
    assertEquals(0, unauthorized1)
    assertEquals(AttentionAccessGrade.MONITORING, store1.state.value.accessGrade)

    // Switch to session2 -> disposes store1 and publishes a fresh store for session2.
    val transport2 = FakeConsoleTransport()
    val session2 = newSession(transport2, sessionKey = "sess-2")
    registry.syncSession(session2)
    val store2 = registry.attentionStore.value!!
    assertNotSame(store1, store2)
    assertTrue(store2.state.value.activeRequests.isEmpty())

    // 401 on transport2 invalidates store2 only.
    transport2.onPost = { _, _ -> ConsoleJSONResponse(401, "{}".encodeToByteArray()) }
    val scope2 = AttentionScope("console-1", "acct-1", "sess-2")
    store2.applyApprovalSnapshot(scope2, listOf(req))
    val sel2 = store2.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-1")!!
    assertEquals(AttentionSubmitOutcome.Unauthorized, store2.submit(sel2, AttentionDecision.Always))
    assertFalse(store2.state.value.isSessionValid)
    assertTrue(session1.isValid)

    // Session invalidation propagates immediately to its bound AttentionStore.
    val transport3 = FakeConsoleTransport()
    val session3 = newSession(transport3, sessionKey = "sess-3")
    registry.syncSession(session3)
    val store3 = registry.attentionStore.value!!
    assertTrue(store3.state.value.isSessionValid)
    session3.invalidate()
    assertFalse(store3.state.value.isSessionValid)

    registry.clear()
    session1.invalidate()
    session2.invalidate()
  }

  @Test
  fun objectiveOwnerMapRecoversMissingComputerAndVerifiedRosterLoadsInitialDescriptionsAndAsks() = runBlocking {
    val transport = FakeConsoleTransport()
    val session = newSession(transport)
    val channel = Channel<ConversationEvent>(Channel.UNLIMITED)
    val hub = CommodoreEventHub(
      eventsProvider = { channel.consumeAsFlow() },
      reportRoster = { _, _ -> },
      isSessionValid = { session.isValid && session.accessGrade == ConsoleEntry.ACCESS_FULL },
      observeInvalidation = session::onInvalidate,
      dispatcher = Dispatchers.Unconfined,
      ioDispatcher = Dispatchers.Unconfined,
    )
    val binding = AttentionSessionBinding(
      session = session,
      hub = hub,
      dispatcher = Dispatchers.Default,
      clock = { 1_000L },
    )
    val registry = AttentionSessionRegistry { binding }
    registry.syncSession(session)
    val releaseLease = hub.acquireForegroundLease()

    try {
      val initialApprovalsJson = """{"requests":[{"id":"comp-1","type":"computer.use","retention":"memory","status":"pending","expiresAt":9000,"payload":{"objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"]}},{"id":"desc-1","type":"commodore.description","retention":"disk","status":"pending","expiresAt":null,"payload":{"targetId":"owner-1","proposerId":"commander","text":"after-text","replaced":false}}]}"""
      val initialUseJson = """{"requests":[{"id":"comp-1","capability":"computer","objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"],"expiresAt":9000}]}"""
      var ownerStateJson = """{"commodoreId":"owner-1","state":{"description":{"text":"before-text","rev":1,"updatedAt":1000},"asks":[{"id":"ask-init","reason":"Initial","settled":null,"questions":[{"id":"q1","header":"H","text":"Ready?","multiSelect":false,"options":[{"id":"ok","label":"OK","description":null}]}]}]}}"""

      transport.onPost = { route, _ ->
        when (route) {
          ConsoleRoute.APPROVALS_LIST -> ConsoleJSONResponse(200, initialApprovalsJson.encodeToByteArray())
          ConsoleRoute.COMMODORE_STATE -> ConsoleJSONResponse(200, ownerStateJson.encodeToByteArray())
          else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }

      assertFalse(binding.store.state.value.approvalsReady)
      channel.send(ConversationEvent.Opened)
      waitUntil { binding.store.state.value.approvalsReady }
      // Sending queues the event. Both snapshots must be applied without an owner before testing remapping.
      val useEpochBefore = binding.store.snapshotEpochs(binding.scope)?.second ?: 0L
      channel.send(ConversationEvent.ObjectiveUseState(initialUseJson))
      waitUntil { (binding.store.snapshotEpochs(binding.scope)?.second ?: 0L) > useEpochBefore }

      // Before objectiveOwners is provided, comp-1 is unmapped and desc-1 has null `before`.
      assertNull(binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "comp-1"))
      val descBefore = binding.store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
      assertNull((descBefore.request.payload as AttentionRequest.Payload.Description).before)
      assertFalse(binding.store.state.value.canSubmit(descBefore, AttentionDecision.Approve, 1_000L))

      // Providing objectiveOwners immediately recovers comp-1 without duplicate HTTP fetches.
      val listCountBefore = transport.posts.count { it.first == ConsoleRoute.APPROVALS_LIST }
      registry.updateObjectiveOwners(session, mapOf("obj-1" to "owner-1"))
      waitUntil { binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "comp-1") != null }
      // Identical map is a no-op with 0 duplicate fetches.
      registry.updateObjectiveOwners(session, mapOf("obj-1" to "owner-1"))
      assertEquals(listCountBefore, transport.posts.count { it.first == ConsoleRoute.APPROVALS_LIST })

      // Removing obj-1 from objectiveOwners drops comp-1 immediately.
      registry.updateObjectiveOwners(session, emptyMap())
      waitUntil { binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "comp-1") == null }

      // Verified roster owners load initial asks + standing description once, populating desc-1 `before`.
      registry.syncVerifiedRosterOwners(session, listOf("owner-1"))
      waitUntil {
        val sel = binding.store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")
        val askSel = binding.store.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-init")
        askSel != null && (sel?.request?.payload as? AttentionRequest.Payload.Description)?.before == "before-text"
      }
      val descLoaded = binding.store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
      assertTrue(binding.store.state.value.canSubmit(descLoaded, AttentionDecision.Approve, 1_000L))
      val ownerFetchCount = transport.posts.count { it.first == ConsoleRoute.COMMODORE_STATE }
      assertEquals(1, ownerFetchCount)

      // Unchanged verified roster owners do not duplicate COMMODORE_STATE fetches.
      registry.syncVerifiedRosterOwners(session, listOf("owner-1"))
      assertEquals(1, transport.posts.count { it.first == ConsoleRoute.COMMODORE_STATE })

      // Wait for the refetched description to reach the store, not just for the request to start.
      suspend fun changeDescription(description: String, expected: String?) {
        ownerStateJson = """{"commodoreId":"owner-1","state":{"description":$description,"asks":[]}}"""
        channel.send(ConversationEvent.Data("""{"commodoreId":"owner-1","op":"state","change":"description"}"""))
        waitUntil {
          val sel = binding.store.state.value.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")
          val payload = sel?.request?.payload as? AttentionRequest.Payload.Description
          payload != null && payload.before == expected
        }
        val state = binding.store.state.value
        val selection = state.selectionFor(AttentionRequest.Kind.DESCRIPTION, "desc-1")!!
        assertEquals(expected != null, state.canSubmit(selection, AttentionDecision.Approve, 1_000L))
        assertEquals(expected != null, state.canSubmit(selection, AttentionDecision.Reject, 1_000L))
      }
      changeDescription("""{"text":"","rev":2,"updatedAt":2000}""", "")
      changeDescription("""{"text":123,"rev":3,"updatedAt":3000}""", null)
      changeDescription("""{"text":"new","rev":4,"updatedAt":4000}""", "new")
      changeDescription("\"plain-legacy\"", null)
    } finally {
      releaseLease()
      registry.clear()
      hub.invalidate()
      session.invalidate()
      channel.close()
    }
  }

  @Test
  fun staleFetchDoesNotPoisonMetadataCacheAndMalformed2xxIsUncertain() = runBlocking {
    val transport = FakeConsoleTransport()
    val session = newSession(transport)
    val binding = AttentionSessionBinding(
      session = session,
      hub = null,
      dispatcher = Dispatchers.Default,
      clock = { 1_000L },
    )

    try {
      // 1) Stale refreshApprovals must not overwrite lastApprovalJson; later metadata update must not revive old item.
      val staleJson = """{"requests":[{"id":"stale-1","type":"computer.use","retention":"memory","status":"pending","expiresAt":9000,"payload":{"objectiveId":"obj-1","tools":["shell"],"requestedBy":["m1"]}}]}"""
      val entered = java.util.concurrent.CountDownLatch(1)
      val release = java.util.concurrent.CountDownLatch(1)
      transport.onPost = { route, _ ->
        if (route == ConsoleRoute.APPROVALS_LIST) {
          entered.countDown()
          release.await(2, java.util.concurrent.TimeUnit.SECONDS)
          ConsoleJSONResponse(200, staleJson.encodeToByteArray())
        } else {
          ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }

      val staleJob = async(Dispatchers.IO) { binding.store.refreshApprovals(binding.scope) }
      assertTrue(entered.await(2, java.util.concurrent.TimeUnit.SECONDS))

      // Newer snapshot arrives while fetch is in flight -> clears list.
      binding.store.applyApprovalSnapshot(binding.scope, emptyList())
      release.countDown()
      staleJob.await()

      // Metadata update afterwards must NOT revive stale-1.
      binding.updateObjectiveOwners(mapOf("obj-1" to "owner-1"))
      Thread.sleep(50)
      assertNull(binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "stale-1"))

      // 2) Authoritative refreshApprovals discards superseded lastUseJson so metadata update does not revive it.
      val oldUseJson = """{"requests":[{"id":"superseded-use","capability":"computer","objectiveId":"obj-2","tools":["shell"],"requestedBy":["m1"],"expiresAt":9000}]}"""
      binding.store.applyUsageSnapshot(binding.scope, AttentionWire(mapOf("obj-2" to "owner-1"), emptyMap()).uses(oldUseJson))
      transport.onPost = { route, _ ->
        when (route) {
          ConsoleRoute.APPROVALS_LIST -> ConsoleJSONResponse(200, """{"requests":[]}""".encodeToByteArray())
          else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }
      binding.store.refreshApprovals(binding.scope)
      binding.updateObjectiveOwners(mapOf("obj-1" to "owner-1", "obj-2" to "owner-1"))
      Thread.sleep(50)
      assertNull(binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "superseded-use"))

      // 3) Malformed / non-contract 2xx on APPROVALS_ANSWER and COMMODORE_ASK_ANSWER must NOT assume success.
      val req = AttentionRequest("req-bad2xx", "owner-1", AttentionRequest.Payload.Computer("obj-1", listOf("shell"), listOf("m1"), 9_000L))
      binding.store.applyApprovalSnapshot(binding.scope, listOf(req))
      val compSel = binding.store.state.value.selectionFor(AttentionRequest.Kind.COMPUTER, "req-bad2xx")!!
      transport.onPost = { route, _ ->
        when (route) {
          ConsoleRoute.APPROVALS_ANSWER -> ConsoleJSONResponse(200, """{"ok":true}""".encodeToByteArray())
          ConsoleRoute.APPROVALS_LIST -> ConsoleJSONResponse(503, "{}".encodeToByteArray())
          else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }
      assertEquals(AttentionSubmitOutcome.Uncertain, binding.store.submit(compSel, AttentionDecision.Always))
      assertNull(binding.store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.COMPUTER, "req-bad2xx")])

      val ask = AttentionRequest(
        "ask-bad2xx",
        "owner-1",
        AttentionRequest.Payload.Ask(
          "Need ok",
          listOf(AttentionQuestion("q1", "H", "Go?", listOf(AttentionQuestion.Option("yes", "Yes", null)), false)),
        ),
      )
      binding.store.applyOwnerQuestions(binding.scope, "owner-1", listOf(ask))
      val askSel = binding.store.state.value.selectionFor(AttentionRequest.Kind.ASK, "ask-bad2xx")!!
      transport.onPost = { route, _ ->
        when (route) {
          ConsoleRoute.COMMODORE_ASK_ANSWER -> ConsoleJSONResponse(200, """{"commodoreId":"owner-1","ask":{"id":"ask-bad2xx","settled":null}}""".encodeToByteArray())
          ConsoleRoute.COMMODORE_STATE -> ConsoleJSONResponse(503, "{}".encodeToByteArray())
          else -> ConsoleJSONResponse(200, "{}".encodeToByteArray())
        }
      }
      assertEquals(
        AttentionSubmitOutcome.Uncertain,
        binding.store.submit(askSel, AttentionDecision.Answers(listOf(AttentionAnswer("q1", listOf("yes"), "")))),
      )
      assertNull(binding.store.state.value.terminalRecords[AttentionRequestKey(AttentionRequest.Kind.ASK, "ask-bad2xx")])
    } finally {
      binding.dispose()
      session.invalidate()
    }
  }
}
