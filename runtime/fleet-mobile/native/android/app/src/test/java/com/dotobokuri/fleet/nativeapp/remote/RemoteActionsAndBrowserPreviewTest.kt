package com.dotobokuri.fleet.nativeapp.remote

import com.dotobokuri.fleet.nativeapp.connections.ConsoleEntry
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.data.CertificatePolicy
import com.dotobokuri.fleet.nativeapp.data.CommodoreItem
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.presence.PresenceProtocol
import com.dotobokuri.fleet.nativeapp.ui.home.HomeActiveObjectiveItem
import com.dotobokuri.fleet.nativeapp.ui.home.HomeObjectiveTone
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.net.InetAddress
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteActionsAndBrowserPreviewTest {

  private fun waitUntil(timeoutMs: Long = 2_000L, predicate: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!predicate()) {
      if (System.currentTimeMillis() > deadline) throw AssertionError("Condition timed out")
      Thread.sleep(10)
    }
  }

  @Test
  fun partialMergeDecodeUrlNonExposureAndMonitoringStripping() = runBlocking {
    val owner = CommodoreItem("c-1", "Admiral Borie", CommodoreStatus.WORKING)
    val board = HomeActiveObjectiveItem(
      id = "obj-1",
      commodoreId = "c-1",
      commodoreName = "Admiral Borie",
      title = "Release Check",
      tone = HomeObjectiveTone.RUNNING,
      progressLabel = null,
      activityAt = 1L,
      memberRoles = mapOf("member-1" to "QA"),
    )
    val directory = ComputerDirectory(listOf(owner), listOf(board.toBoard()))

    // 1. Only computerOperators present (no browserPreviews field): stop works, browser cards hidden.
    val opsOnly = RemoteFeed.USE.decode(
      JSONObject(
        """
        {
          "computer": ["obj-1"],
          "computerCommodores": ["c-1"],
          "computerActor": "member-1",
          "computerOperators": [
            {"id": "op-1", "objectiveId": "obj-1", "commodoreId": "c-1", "actor": "member-1", "apps": ["Safari"]}
          ]
        }
        """.trimIndent(),
      ),
      streamed = true,
    )!!
    assertEquals(1, opsOnly.use!!.operators!!.size)
    assertTrue(opsOnly.browserPreviews.isEmpty())
    val resolvedOpUser = opsOnly.users(directory).single()
    assertEquals("op-1", resolvedOpUser.operatorId)
    assertEquals("QA · Release Check", resolvedOpUser.name)

    // 1b. Explicit empty computerOperators: [] means nobody is currently using the computer
    // (distinct from omitted computerOperators on older/disallowed servers).
    val explicitEmptyOps = RemoteFeed.USE.decode(
      JSONObject("""{"computer":["obj-1"],"computerActor":"member-1","computerOperators":[]}"""),
      streamed = true,
    )!!
    assertEquals(emptyList<ComputerOperator>(), explicitEmptyOps.use!!.operators)
    assertTrue(explicitEmptyOps.users(directory).isEmpty())

    // 2. Only browserPreviews present (no computerOperators field): #3752 computer indicator stays without Stop,
    // browser previews filter to commodore:<id>, and URL is never retained or leaked.
    val secretUrl = "https://private.internal.example/secret?token=do-not-expose"
    val rawUuid = "11111111-2222-3333-4444-555555555555"
    val browserOnly = RemoteFeed.USE.decode(
      JSONObject(
        """
        {
          "computer": ["obj-1"],
          "computerActor": "member-1",
          "browserPreviews": [
            {
              "ownerId": "obj-1",
              "participantId": "member-1",
              "actorLabel": "$rawUuid",
              "spaceId": "commodore:c-1",
              "tabId": "tab-1",
              "title": "   ",
              "url": "$secretUrl",
              "action": "navigate"
            },
            {
              "ownerId": "obj-2",
              "participantId": "member-2",
              "actorLabel": "Browser Scout",
              "spaceId": "commodore:other",
              "tabId": "tab-2",
              "title": "Other",
              "url": "$secretUrl",
              "action": "act"
            }
          ]
        }
        """.trimIndent(),
      ),
      streamed = true,
    )!!
    assertNull(browserOnly.use!!.operators)
    assertNull(browserOnly.users(directory).single().operatorId)
    val c1Previews = browserOnly.activeBrowserPreviewsFor("c-1")
    assertEquals(1, c1Previews.size)
    val preview = c1Previews.single()
    assertNull(preview.title) // Blank title never falls back to url.
    assertFalse(preview.toString().contains("private.internal.example"))
    assertFalse(preview.toString().contains("do-not-expose"))
    // UUID actorLabel is rejected; falls back to verified directory name.
    assertEquals("QA · Release Check", directory.browserActor(preview.actorLabel, preview.ownerId, preview.participantId, "c-1"))
    assertNull(directory.browserActor(rawUuid, rawUuid, rawUuid, rawUuid))

    // 3. Monitoring RemoteStateStore strips computerOperators and browserPreviews as defense-in-depth.
    val monitoringStore = RemoteStateStore(ConsoleEntry.ACCESS_MONITORING) {
      ConsoleJSONResponse(200, "{}".encodeToByteArray())
    }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      monitoringStore.open(scope)
      monitoringStore.stream(
        RemoteFeed.USE,
        opsOnly.copy(browserPreviews = browserOnly.browserPreviews),
      )
      assertNull(monitoringStore.state.value.use!!.operators)
      assertTrue(monitoringStore.state.value.browserPreviews.isEmpty())
      assertEquals(listOf("obj-1"), monitoringStore.state.value.use!!.objectives)
      assertNull(monitoringStore.state.value.users(directory).single().operatorId)
    } finally {
      monitoringStore.reset()
      scope.cancel()
    }
  }

  @Test
  fun stopOperatorLocksReconciles404WithGenerationGuardAndHandles403Safely() = runBlocking {
    val refreshStarted = CompletableDeferred<Unit>()
    val releaseRefresh = CompletableDeferred<Unit>()
    val refreshCount = AtomicInteger(0)
    val blockNextRefresh = AtomicBoolean(false)
    var refreshPayload = """{"computer":[],"computerOperators":[]}"""

    val store = RemoteStateStore(ConsoleEntry.ACCESS_FULL) { feed ->
      if (feed == RemoteFeed.USE) {
        refreshCount.incrementAndGet()
        if (blockNextRefresh.compareAndSet(true, false)) {
          refreshStarted.complete(Unit)
          releaseRefresh.await()
        }
        ConsoleJSONResponse(200, refreshPayload.encodeToByteArray())
      } else {
        ConsoleJSONResponse(200, "{}".encodeToByteArray())
      }
    }
    val hubScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val stopEntered = CompletableDeferred<Unit>()
    val releaseStop = CompletableDeferred<Unit>()
    val stopCalls = CopyOnWriteArrayList<String>()
    var nextStopStatus = 200
    var throwStopNetworkError = false

    val controller = RemoteActionsController(
      isFullSession = { true },
      remoteState = store.state,
      postStopOperator = { id ->
        stopCalls.add(id)
        if (stopCalls.size == 1) {
          stopEntered.complete(Unit)
          releaseStop.await()
        }
        if (throwStopNetworkError) throw IOException("network down")
        val body = if (nextStopStatus == 404) """{"error":"operator_not_found"}""" else """{"ok":true}"""
        ConsoleJSONResponse(nextStopStatus, body.encodeToByteArray())
      },
      refreshObjectiveUse = store::refreshUse,
      postBrowserExtend = { _, _ -> ConsoleJSONResponse(200, "{}".encodeToByteArray()) },
      extendConfirmTimeoutMs = 150L,
    )

    try {
      store.open(hubScope)
      // Two concurrent operators active at once.
      store.stream(
        RemoteFeed.USE,
        RemoteFeed.USE.decode(
          JSONObject(
            """
            {
              "computer": ["obj-1", "obj-2"],
              "computerOperators": [
                {"id": "op-1", "objectiveId": "obj-1", "commodoreId": "c-1", "actor": "m1"},
                {"id": "op-2", "objectiveId": "obj-2", "commodoreId": "c-2", "actor": "m2"}
              ]
            }
            """.trimIndent(),
          ),
          streamed = true,
        )!!,
      )
      assertEquals(listOf("op-1", "op-2"), store.state.value.use!!.operators!!.map { it.id })

      // 1. Locks on first tap, ignores duplicate tap while in flight, and stopping op-1 leaves op-2 intact via objective-use:state.
      assertTrue(controller.stopOperator("op-1"))
      stopEntered.await()
      assertEquals(ComputerStopStatus.STOPPING, controller.stopStates.value["op-1"])
      assertFalse(controller.stopOperator("op-1"))
      assertEquals(listOf("op-1"), stopCalls)
      releaseStop.complete(Unit)
      waitUntil { controller.stopStates.value["op-1"] == null }
      store.stream(
        RemoteFeed.USE,
        RemoteFeed.USE.decode(
          JSONObject(
            """
            {
              "computer": ["obj-2"],
              "computerOperators": [
                {"id": "op-2", "objectiveId": "obj-2", "commodoreId": "c-2", "actor": "m2"}
              ]
            }
            """.trimIndent(),
          ),
          streamed = true,
        )!!,
      )
      val board2 = HomeActiveObjectiveItem("obj-2", "c-2", "Second", "Task Two", HomeObjectiveTone.RUNNING, null, 2L, memberRoles = mapOf("m2" to "Dev"))
      val remainingUsers = store.state.value.users(ComputerDirectory(emptyList(), listOf(board2.toBoard())))
      assertEquals(1, remainingUsers.size)
      assertEquals("op-2", remainingUsers.single().operatorId)
      assertEquals("Dev · Task Two", remainingUsers.single().name)

      // 2. 404 operator_not_found triggers GET /api/v1/objective-use refresh without marking failure; a newer WS snapshot wins over stale GET.
      nextStopStatus = 404
      blockNextRefresh.set(true)
      refreshPayload = """{"computer":["stale"],"computerOperators":[{"id":"op-stale","objectiveId":"stale"}]}"""
      val refreshBefore = refreshCount.get()
      assertTrue(controller.stopOperator("op-1"))
      refreshStarted.await()
      // Stream a newer WS snapshot while the 404 GET refresh is still in flight.
      store.stream(
        RemoteFeed.USE,
        RemoteFeed.USE.decode(
          JSONObject("""{"computer":["obj-fresh"],"computerOperators":[{"id":"op-fresh","objectiveId":"obj-fresh"}]}"""),
          streamed = true,
        )!!,
      )
      releaseRefresh.complete(Unit)
      waitUntil { controller.stopStates.value["op-1"] == null }
      assertTrue(refreshCount.get() > refreshBefore)
      assertEquals(listOf("op-fresh"), store.state.value.use!!.operators!!.map { it.id })

      // 3. Subsequent 404 without an intervening WS update applies the refreshed GET snapshot cleanly (not marked failed).
      refreshPayload = """{"computer":[],"computerOperators":[]}"""
      assertTrue(controller.stopOperator("op-fresh"))
      waitUntil { controller.stopStates.value["op-fresh"] == null && store.state.value.use!!.operators!!.isEmpty() }

      // 4. 403 / 500 / network errors unlock and surface FAILED ("멈추지 못했어요" / "Couldn't stop") instead of silently reverting,
      // and clear on retry, operator removal, or disconnect reset.
      assertEquals("멈추지 못했어요", computerStopFailureMessage(ko = true))
      assertEquals("Couldn't stop", computerStopFailureMessage(ko = false))
      store.stream(
        RemoteFeed.USE,
        RemoteFeed.USE.decode(
          JSONObject(
            """
            {
              "computer": ["obj-a", "obj-b"],
              "computerOperators": [
                {"id": "op-fail-1", "objectiveId": "obj-a", "commodoreId": "c-1", "actor": "m1"},
                {"id": "op-fail-2", "objectiveId": "obj-b", "commodoreId": "c-1", "actor": "m2"}
              ]
            }
            """.trimIndent(),
          ),
          streamed = true,
        )!!,
      )

      // 4a. 403 -> FAILED (no objective-use refresh).
      nextStopStatus = 403
      val refreshesBefore403 = refreshCount.get()
      assertTrue(controller.stopOperator("op-fail-1"))
      waitUntil { controller.stopStates.value["op-fail-1"] == ComputerStopStatus.FAILED }
      assertEquals(refreshesBefore403, refreshCount.get())

      // 4b. Retry succeeds (200) -> clears FAILED.
      nextStopStatus = 200
      assertTrue(controller.stopOperator("op-fail-1"))
      waitUntil { controller.stopStates.value["op-fail-1"] == null }

      // 4c. 500 -> FAILED, cleared when operator is removed by objective-use:state.
      nextStopStatus = 500
      assertTrue(controller.stopOperator("op-fail-1"))
      waitUntil { controller.stopStates.value["op-fail-1"] == ComputerStopStatus.FAILED }
      store.stream(
        RemoteFeed.USE,
        RemoteFeed.USE.decode(
          JSONObject(
            """
            {
              "computer": ["obj-b"],
              "computerOperators": [
                {"id": "op-fail-2", "objectiveId": "obj-b", "commodoreId": "c-1", "actor": "m2"}
              ]
            }
            """.trimIndent(),
          ),
          streamed = true,
        )!!,
      )
      waitUntil { controller.stopStates.value["op-fail-1"] == null }

      // 4d. Network exception -> FAILED, cleared on connection reset.
      throwStopNetworkError = true
      assertTrue(controller.stopOperator("op-fail-2"))
      waitUntil { controller.stopStates.value["op-fail-2"] == ComputerStopStatus.FAILED }
      store.reset()
      waitUntil { controller.stopStates.value.isEmpty() }
    } finally {
      controller.dispose()
      store.reset()
      hubScope.cancel()
    }
  }

  @Test
  fun sameObjectiveConcurrentOperatorsMatchStrictlyAndExposeUnmatchedSeparately() {
    val owner = CommodoreItem("c-1", "Admiral Borie", CommodoreStatus.WORKING)
    val board = HomeActiveObjectiveItem(
      id = "obj-1",
      commodoreId = "c-1",
      commodoreName = "Admiral Borie",
      title = "Release Check",
      tone = HomeObjectiveTone.RUNNING,
      progressLabel = null,
      activityAt = 1L,
      memberRoles = mapOf("actor-A" to "Designer", "actor-B" to "Verifier"),
    )
    val directory = ComputerDirectory(listOf(owner), listOf(board.toBoard()))
    val opA = ComputerOperator(id = "op-A", objectiveId = "obj-1", commodoreId = "c-1", actor = "actor-A")
    val opB = ComputerOperator(id = "op-B", objectiveId = "obj-1", commodoreId = "c-1", actor = "actor-B")
    val targetA = PreviewTarget(id = "win-A", commodoreId = "c-1", objectiveId = "obj-1", actor = "actor-A", minimized = false, sending = true)
    val targetDifferentActor = PreviewTarget(id = "win-C", commodoreId = "c-1", objectiveId = "obj-1", actor = "actor-C", minimized = false, sending = true)
    val targetNullActor = PreviewTarget(id = "win-null", commodoreId = "c-1", objectiveId = "obj-1", actor = null, minimized = false, sending = true)
    val targetWrongObjective = PreviewTarget(id = "win-other-obj", commodoreId = "c-1", objectiveId = "obj-2", actor = "actor-A", minimized = false, sending = true)
    val targetDirect = PreviewTarget(id = "win-direct", commodoreId = "c-1", objectiveId = null, actor = "actor-A", minimized = false, sending = true)

    val state = RemoteState(
      use = ComputerUse(
        objectives = listOf("obj-1"),
        commodores = emptyList(),
        actor = "actor-A",
        operators = listOf(opA, opB),
      ),
      targets = listOf(targetA, targetDifferentActor),
    )

    // Strict matching: only exact (actor, objectiveId, commodoreId) matches; no firstOrNull/singleOrNull fallback.
    assertEquals(opA, state.operatorForTarget(targetA, directory))
    assertNull(state.operatorForTarget(targetDifferentActor, directory))
    assertNull(state.operatorForTarget(targetNullActor, directory))
    assertNull(state.operatorForTarget(targetWrongObjective, directory))
    assertNull(state.operatorForTarget(targetDirect, directory))

    // Unmatched operator op-B remains exposed separately with its resolved name and operatorId for its own Stop button.
    val unmatchedWithTargetA = state.unmatchedOperatorsFor("c-1", listOf(targetA, targetDifferentActor), directory)
    assertEquals(1, unmatchedWithTargetA.size)
    assertEquals("op-B", unmatchedWithTargetA.single().operatorId)
    assertEquals("Verifier · Release Check", unmatchedWithTargetA.single().name)

    // When no target matches either operator, both op-A and op-B remain exposed separately.
    val unmatchedWithOnlyOther = state.unmatchedOperatorsFor("c-1", listOf(targetDifferentActor), directory)
    assertEquals(listOf("op-A", "op-B"), unmatchedWithOnlyOther.map { it.operatorId })
    assertEquals(listOf("Designer · Release Check", "Verifier · Release Check"), unmatchedWithOnlyOther.map { it.name })

    // Stop button visible text stays concise ("중지" / "Stop") because the row/card already renders the operator name,
    // while accessibility contentDescription preserves the target name.
    assertEquals("중지", stopButtonLabel(ko = true))
    assertEquals("Stop", stopButtonLabel(ko = false))
    assertEquals("Operator A 컴퓨터 사용 중지", stopButtonContentDescription("Operator A", ko = true))
    assertEquals("Stop Computer Use for Operator A", stopButtonContentDescription("Operator A", ko = false))
    assertEquals("컴퓨터 사용 중지", stopButtonContentDescription(null, ko = true))
    assertEquals("Stop Computer Use", stopButtonContentDescription("   ", ko = false))
  }

  @Test
  fun browserExtendRequiresBrowserStateExpiresAtChangeAndReportsFailure() = runBlocking {
    val spaceId = "commodore:c-1"
    fun stateWith(expiresAt: Long?) = RemoteState(
      handoffs = listOf(
        BrowserHandoff(
          spaceId = spaceId,
          spaceLabel = "Borie",
          reason = "Sign in",
          expiresAt = expiresAt,
          requestedAt = 1_000L,
          tabId = "tab-1",
          tabTitle = "Login",
          actor = "QA",
          kind = "login",
        ),
      ),
    )

    val remoteFlow = MutableStateFlow(stateWith(10_000L))
    val extendEntered = CompletableDeferred<Unit>()
    val releaseExtend = CompletableDeferred<Unit>()
    var nextExtendStatus = 200
    val extendCalls = CopyOnWriteArrayList<Pair<String, Long>>()

    val controller = RemoteActionsController(
      isFullSession = { true },
      remoteState = remoteFlow,
      postStopOperator = { ConsoleJSONResponse(200, "{}".encodeToByteArray()) },
      refreshObjectiveUse = {},
      postBrowserExtend = { sid, ms ->
        extendCalls.add(sid to ms)
        if (extendCalls.size == 1) {
          extendEntered.complete(Unit)
          releaseExtend.await()
        }
        ConsoleJSONResponse(nextExtendStatus, "{}".encodeToByteArray())
      },
      extendConfirmTimeoutMs = 150L,
    )

    try {
      // 1. HTTP 200 alone is NOT success; must wait for browser:state attention.expiresAt increase.
      assertTrue(controller.extendBrowserHandoff(spaceId, 10_000L))
      extendEntered.await()
      assertEquals(BrowserExtendStatus.EXTENDING, controller.extendStates.value[spaceId])
      assertFalse(controller.extendBrowserHandoff(spaceId, 10_000L)) // locked during extend
      releaseExtend.complete(Unit)
      Thread.sleep(30)
      assertEquals(BrowserExtendStatus.EXTENDING, controller.extendStates.value[spaceId])
      // Now WS browser:state arrives with increased expiresAt -> success!
      remoteFlow.value = stateWith(130_000L)
      waitUntil { controller.extendStates.value[spaceId] == null }
      assertEquals(listOf(spaceId to 120_000L), extendCalls)

      // 2. HTTP 200 without expiresAt change within timeout -> FAILED (never silently reverts).
      assertTrue(controller.extendBrowserHandoff(spaceId, 130_000L))
      waitUntil { controller.extendStates.value[spaceId] == BrowserExtendStatus.FAILED }

      // 3. HTTP 403 -> FAILED immediately.
      nextExtendStatus = 403
      assertTrue(controller.extendBrowserHandoff(spaceId, 130_000L))
      waitUntil { controller.extendStates.value[spaceId] == BrowserExtendStatus.FAILED }
    } finally {
      controller.dispose()
    }
  }

  @Test
  fun browserPreviewPollIsSequentialWithBackoffAndDismissesOn404UntilNewState() = runBlocking {
    val inFlight = AtomicInteger(0)
    val maxConcurrent = AtomicInteger(0)
    val pauses = CopyOnWriteArrayList<Long>()
    val responses = ArrayDeque(
      listOf(
        BrowserPreviewResponse(200, byteArrayOf(0xFF.toByte(), 0xD8.toByte())),
        BrowserPreviewResponse(204),
        BrowserPreviewResponse(503),
        BrowserPreviewResponse(503),
        BrowserPreviewResponse(503),
        BrowserPreviewResponse(503),
        BrowserPreviewResponse(503),
        BrowserPreviewResponse(200, byteArrayOf(0xFF.toByte(), 0xD8.toByte())),
        BrowserPreviewResponse(404, errorCode = "browser_preview_not_current"),
      ),
    )
    var unavailableCount = 0

    val outcome = pollBrowserPreview(
      read = {
        val current = inFlight.incrementAndGet()
        maxConcurrent.accumulateAndGet(current, ::maxOf)
        try {
          responses.removeFirst()
        } finally {
          inFlight.decrementAndGet()
        }
      },
      display = { it.isNotEmpty() },
      onUnavailable = { unavailableCount++ },
      pause = { ms -> pauses.add(ms) },
    )

    assertEquals(BrowserPreviewPollEnd.NOT_CURRENT, outcome)
    assertEquals(1, maxConcurrent.get())
    // 200 -> 450, 204 -> 450, 503s -> 1500, 2000, 2500, 3000, 3000, 200 -> 450, 404 -> immediate exit (no pause).
    assertEquals(listOf(450L, 450L, 1500L, 2000L, 2500L, 3000L, 3000L, 450L), pauses)
    assertEquals(5, unavailableCount)

    // Verify 403 exits cleanly as FORBIDDEN without pause.
    val forbiddenPauses = mutableListOf<Long>()
    val forbiddenOutcome = pollBrowserPreview(
      read = { BrowserPreviewResponse(403, errorCode = "forbidden") },
      display = { true },
      pause = { forbiddenPauses.add(it) },
    )
    assertEquals(BrowserPreviewPollEnd.FORBIDDEN, forbiddenOutcome)
    assertTrue(forbiddenPauses.isEmpty())

    // Verify 404 dismissal hides the card across identical objective-use:state until changed.
    val store = RemoteStateStore(ConsoleEntry.ACCESS_FULL) { ConsoleJSONResponse(200, "{}".encodeToByteArray()) }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      store.open(scope)
      val initialJson = JSONObject(
        """{"browserPreviews":[{"ownerId":"o1","participantId":"p1","spaceId":"commodore:c-1","tabId":"t1","title":"Docs","action":"observe"}]}""",
      )
      store.stream(RemoteFeed.USE, RemoteFeed.USE.decode(initialJson, streamed = true)!!)
      val item = store.state.value.activeBrowserPreviewsFor("c-1").single()
      store.dismissBrowserPreview(item.key)
      assertTrue(store.state.value.activeBrowserPreviewsFor("c-1").isEmpty())

      // Identical snapshot (e.g. unrelated computer update) keeps the dismissed preview hidden.
      store.stream(RemoteFeed.USE, RemoteFeed.USE.decode(initialJson, streamed = true)!!)
      assertTrue(store.state.value.activeBrowserPreviewsFor("c-1").isEmpty())

      // New objective-use:state with updated action/title re-enables display.
      val updatedJson = JSONObject(
        """{"browserPreviews":[{"ownerId":"o1","participantId":"p1","spaceId":"commodore:c-1","tabId":"t1","title":"Docs","action":"navigate"}]}""",
      )
      store.stream(RemoteFeed.USE, RemoteFeed.USE.decode(updatedJson, streamed = true)!!)
      assertEquals(1, store.state.value.activeBrowserPreviewsFor("c-1").size)
    } finally {
      store.reset()
      scope.cancel()
    }
  }

  private data class RecordedHttpRequest(
    val method: String,
    val target: String,
    val headers: Map<String, String>,
    val body: String,
  )

  private class FakePinnedHttpsServer(
    private val respond: (RecordedHttpRequest) -> Triple<Int, Map<String, String>, ByteArray>,
  ) : AutoCloseable {
    private val keystoreFile: File = File.createTempFile("fleet-android-fake-tls-", ".p12")
    private val serverSocket: SSLServerSocket
    private val acceptThread: Thread
    val requests = CopyOnWriteArrayList<RecordedHttpRequest>()
    val port: Int
    val fingerprint: String

    init {
      keystoreFile.delete()
      val password = "changeit"
      val keytool = File(System.getProperty("java.home"), "bin/keytool").absolutePath
      val proc = ProcessBuilder(
        keytool,
        "-genkeypair",
        "-alias", "fleet",
        "-keyalg", "RSA",
        "-keysize", "2048",
        "-validity", "2",
        "-dname", "CN=127.0.0.1",
        "-ext", "SAN=ip:127.0.0.1",
        "-ext", "BasicConstraints=ca:false",
        "-storetype", "PKCS12",
        "-keystore", keystoreFile.absolutePath,
        "-storepass", password,
        "-keypass", password,
      ).redirectErrorStream(true).start()
      val keytoolOutput = proc.inputStream.bufferedReader().readText()
      check(proc.waitFor() == 0) { "keytool failed: $keytoolOutput" }

      val ks = KeyStore.getInstance("PKCS12").apply {
        FileInputStream(keystoreFile).use { load(it, password.toCharArray()) }
      }
      val leaf = ks.getCertificate("fleet") as X509Certificate
      fingerprint = CertificatePolicy.fingerprint(leaf)

      val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
        init(ks, password.toCharArray())
      }
      val sslContext = SSLContext.getInstance("TLS").apply {
        init(kmf.keyManagers, null, null)
      }
      serverSocket = (sslContext.serverSocketFactory.createServerSocket(
        0,
        16,
        InetAddress.getByName("127.0.0.1"),
      ) as SSLServerSocket)
      port = serverSocket.localPort
      acceptThread = Thread {
        while (!serverSocket.isClosed) {
          val socket = try { serverSocket.accept() } catch (_: Exception) { break }
          try {
            socket.use { s ->
              val input = BufferedInputStream(s.inputStream)
              val req = readHttpRequest(input) ?: return@use
              requests.add(req)
              val (status, extraHeaders, bodyBytes) = respond(req)
              val out = s.outputStream
              val sb = StringBuilder()
              sb.append("HTTP/1.1 ").append(status).append(" OK\r\n")
              sb.append("Content-Length: ").append(bodyBytes.size).append("\r\n")
              sb.append("Connection: close\r\n")
              extraHeaders.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
              sb.append("\r\n")
              out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
              out.write(bodyBytes)
              out.flush()
            }
          } catch (_: Exception) {
            // Connection closed by test client.
          }
        }
      }.apply { isDaemon = true; start() }
    }

    private fun readLine(input: BufferedInputStream): String? {
      val buf = ByteArrayOutputStream()
      while (true) {
        val b = input.read()
        if (b == -1) return if (buf.size() == 0) null else buf.toString(Charsets.ISO_8859_1.name())
        if (b == '\n'.code) break
        if (b != '\r'.code) buf.write(b)
      }
      return buf.toString(Charsets.ISO_8859_1.name())
    }

    private fun readHttpRequest(input: BufferedInputStream): RecordedHttpRequest? {
      val requestLine = readLine(input) ?: return null
      val parts = requestLine.split(' ')
      if (parts.size < 2) return null
      val headers = linkedMapOf<String, String>()
      while (true) {
        val line = readLine(input) ?: break
        if (line.isEmpty()) break
        val sep = line.indexOf(':')
        if (sep > 0) {
          headers[line.substring(0, sep).trim().lowercase()] = line.substring(sep + 1).trim()
        }
      }
      val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
      val bodyBytes = ByteArray(contentLength)
      var offset = 0
      while (offset < contentLength) {
        val n = input.read(bodyBytes, offset, contentLength - offset)
        if (n <= 0) break
        offset += n
      }
      return RecordedHttpRequest(parts[0], parts[1], headers, String(bodyBytes, 0, offset, Charsets.UTF_8))
    }

    override fun close() {
      runCatching { serverSocket.close() }
      acceptThread.join(1_000)
      keystoreFile.delete()
    }
  }

  @Test
  fun fakeHttpsServerVerifiesHeadersEncodingPayloadsAndMonitoringZeroRequests() = runBlocking {
    val jpegBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10)
    var previewCall = 0
    FakePinnedHttpsServer { req ->
      when {
        req.method == "GET" && req.target == "/api/v1/objective-use" ->
          Triple(200, mapOf("Content-Type" to "application/json"), """{"computer":[],"computerOperators":[]}""".toByteArray())
        req.method == "POST" && req.target == "/api/v1/computer-use/stop-operator" ->
          Triple(200, mapOf("Content-Type" to "application/json"), """{"ok":true}""".toByteArray())
        req.method == "GET" && req.target.startsWith("/api/v1/browser/objectives/") -> {
          previewCall++
          if (previewCall == 1) {
            Triple(200, mapOf("Content-Type" to "image/jpeg", "Cache-Control" to "no-store"), jpegBytes)
          } else {
            Triple(404, mapOf("Content-Type" to "application/json"), """{"error":"browser_preview_not_current"}""".toByteArray())
          }
        }
        req.method == "POST" && req.target == "/api/v1/browser/objectives/global/control" ->
          Triple(200, mapOf("Content-Type" to "application/json"), """{"ok":true}""".toByteArray())
        else -> Triple(404, mapOf("Content-Type" to "application/json"), """{"error":"not_found"}""".toByteArray())
      }
    }.use { server ->
      val origin = "https://127.0.0.1:${server.port}"
      val target = SavedConsole(
        origin = origin,
        hostname = "127.0.0.1",
        port = server.port,
        label = "Fake Console",
        fingerprint = server.fingerprint,
      )
      val cookies = mapOf("fleet_console_session_${server.port}" to "synthetic")
      val client = FleetRemoteClient()

      val fullSession = ConsoleSessionHandle(
        activeConsoleId = "console-1",
        accountKey = "acct-1",
        sessionKey = "sess-full",
        accessGrade = ConsoleEntry.ACCESS_FULL,
        target = target,
        client = client,
        cookies = cookies,
        onUnauthorized = {},
      )
      val monitoringSession = ConsoleSessionHandle(
        activeConsoleId = "console-1",
        accountKey = "acct-1",
        sessionKey = "sess-mon",
        accessGrade = ConsoleEntry.ACCESS_MONITORING,
        target = target,
        client = client,
        cookies = cookies,
        onUnauthorized = {},
      )

      try {
        // 1. Monitoring session makes ZERO HTTP requests to any of the 3 new endpoints.
        for (call in listOf<suspend () -> Any>(
          { monitoringSession.stopComputerOperator("op-1") },
          { monitoringSession.browserPreviewFrame("commodore:c-1", "p1", "t1") },
          { monitoringSession.extendBrowserHandoff("commodore:c-1") },
        )) {
          val error = runCatching { call() }.exceptionOrNull() as? FleetException
          assertEquals(FleetErrorCode.ACCESS_DENIED, error?.code)
        }
        assertEquals(0, server.requests.size)

        // 1b. GET /api/v1/objective-use sends X-Fleet-Presence ONLY on full sessions, NEVER on monitoring.
        assertEquals(200, monitoringSession.readRemoteState(RemoteFeed.USE).status)
        assertEquals(200, fullSession.readRemoteState(RemoteFeed.USE).status)

        // 2. Full session: stop-operator
        val stopRes = fullSession.stopComputerOperator("op-42")
        assertEquals(200, stopRes.status)

        // 3. Full session: browser preview-frame (200 JPEG + 404 browser_preview_not_current)
        val frameOk = fullSession.browserPreviewFrame("commodore:c-1", "part/1", "tab:9")
        assertEquals(200, frameOk.status)
        assertArrayEquals(jpegBytes, frameOk.bytes)
        assertNull(frameOk.errorCode)

        val frameGone = fullSession.browserPreviewFrame("commodore:c-1", "part/1", "tab:9")
        assertEquals(404, frameGone.status)
        assertNull(frameGone.bytes)
        assertEquals("browser_preview_not_current", frameGone.errorCode)

        // 4. Full session: browser handoff extend
        val extendRes = fullSession.extendBrowserHandoff("commodore:c-1")
        assertEquals(200, extendRes.status)

        // Verify monitoring GET /api/v1/objective-use omits X-Fleet-Presence, while full GET and all 3 new endpoints
        // send Origin + X-Fleet-Presence: 1/android and exact paths/bodies.
        assertEquals(6, server.requests.size)
        val monitoringUseReq = server.requests[0]
        assertEquals("GET", monitoringUseReq.method)
        assertEquals("/api/v1/objective-use", monitoringUseReq.target)
        assertEquals(origin, monitoringUseReq.headers["origin"])
        assertNull(monitoringUseReq.headers["x-fleet-presence"])

        val fullUseReq = server.requests[1]
        assertEquals("GET", fullUseReq.method)
        assertEquals("/api/v1/objective-use", fullUseReq.target)
        assertEquals(origin, fullUseReq.headers["origin"])
        assertEquals(PresenceProtocol.ANDROID_NEGOTIATION_VALUE, fullUseReq.headers["x-fleet-presence"])

        for (req in server.requests.drop(1)) {
          assertEquals(origin, req.headers["origin"])
          assertEquals(PresenceProtocol.ANDROID_NEGOTIATION_VALUE, req.headers["x-fleet-presence"])
        }

        val stopReq = server.requests[2]
        assertEquals("POST", stopReq.method)
        assertEquals("/api/v1/computer-use/stop-operator", stopReq.target)
        assertEquals("application/json", stopReq.headers["content-type"])
        assertEquals("op-42", JSONObject(stopReq.body).getString("id"))

        val frameReq = server.requests[3]
        assertEquals("GET", frameReq.method)
        assertEquals(
          "/api/v1/browser/objectives/commodore%3Ac-1/preview-frame?participantId=part%2F1&tabId=tab%3A9",
          frameReq.target,
        )
        assertEquals("image/jpeg", frameReq.headers["accept"])
        assertEquals("no-store", frameReq.headers["cache-control"])

        val extendReq = server.requests[5]
        assertEquals("POST", extendReq.method)
        assertEquals("/api/v1/browser/objectives/global/control", extendReq.target)
        assertEquals("application/json", extendReq.headers["content-type"])
        val extendBody = JSONObject(extendReq.body)
        assertEquals("commodore:c-1", extendBody.getString("spaceId"))
        assertEquals("extend", extendBody.getString("action"))
        assertEquals(120_000L, extendBody.getLong("extendMs"))
      } finally {
        fullSession.invalidate()
        monitoringSession.invalidate()
      }
    }
  }
}
