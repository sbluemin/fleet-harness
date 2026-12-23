package com.dotobokuri.fleet.nativeapp.objectives

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ObjectiveReferenceModesStoreTest {

  private suspend fun awaitUntil(timeoutMs: Long = 2_000L, condition: () -> Boolean) {
    val deadline = System.currentTimeMillis() + timeoutMs
    while (!condition()) {
      if (System.currentTimeMillis() > deadline) {
        throw AssertionError("Condition was not satisfied within ${timeoutMs}ms")
      }
      delay(5L)
    }
  }

  @Test
  fun batchesRequestsInChunksOfAtMost100AndIgnoresBlankIds() = runBlocking {
    val batches = CopyOnWriteArrayList<List<String>>()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val store = ObjectiveReferenceModesStore(
      fetchModes = { ids ->
        batches.add(ids)
        ObjectiveModesFetchResult.Success(ids.associateWith { id ->
          if (id.endsWith("-0")) "swarm" else "solo"
        })
      },
      scope = scope,
      batchDelayMs = 20L,
      ownsScope = false,
    )
    try {
      store.retain("")
      store.retain("   ")
      val releases = (0 until 145).map { idx -> store.retain("obj-$idx") }
      awaitUntil { store.peek("obj-144") == "solo" }
      assertEquals(2, batches.size)
      assertEquals(OBJECTIVE_MODES_LIMIT, batches[0].size)
      assertEquals(45, batches[1].size)
      assertEquals("swarm", store.peek("obj-0"))
      assertEquals("solo", store.peek("obj-1"))
      releases.forEach { it() }
    } finally {
      store.clear()
      scope.cancel()
    }
  }

  @Test
  fun liveWsUpdateWinsOverLateHttpResponse() = runBlocking {
    val fetchStarted = CompletableDeferred<Unit>()
    val releaseFetch = CompletableDeferred<ObjectiveModesFetchResult>()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val store = ObjectiveReferenceModesStore(
      fetchModes = {
        fetchStarted.complete(Unit)
        releaseFetch.await()
      },
      scope = scope,
      batchDelayMs = 0L,
      ownsScope = false,
    )
    try {
      val release = store.retain("obj-live")
      fetchStarted.await()

      // Live WS update arrives while HTTP /modes is still in flight (e.g. promoted swarm -> solo).
      store.update("obj-live", "solo")
      assertEquals("solo", store.peek("obj-live"))

      // Late HTTP response arrives with stale "swarm"; must NOT overwrite the live WS update.
      releaseFetch.complete(ObjectiveModesFetchResult.Success(mapOf("obj-live" to "swarm")))
      delay(40L)
      assertEquals("solo", store.peek("obj-live"))
      release()
    } finally {
      store.clear()
      scope.cancel()
    }
  }

  @Test
  fun reconnectRefreshInvalidatesInFlightResponseAndRefetches() = runBlocking {
    val callCount = AtomicInteger(0)
    val firstStarted = CompletableDeferred<Unit>()
    val releaseFirst = CompletableDeferred<ObjectiveModesFetchResult>()
    val secondCompleted = CompletableDeferred<Unit>()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val store = ObjectiveReferenceModesStore(
      fetchModes = { ids ->
        val call = callCount.incrementAndGet()
        if (call == 1) {
          firstStarted.complete(Unit)
          releaseFirst.await()
        } else {
          secondCompleted.complete(Unit)
          ObjectiveModesFetchResult.Success(ids.associateWith { "members" })
        }
      },
      scope = scope,
      batchDelayMs = 0L,
      ownsScope = false,
    )
    try {
      val release = store.retain("obj-reconn")
      firstStarted.await()

      // WS reconnects while first request is still in flight.
      store.refresh()

      // Complete stale pre-reconnect response with "swarm" — must be ignored because entry generation changed.
      releaseFirst.complete(ObjectiveModesFetchResult.Success(mapOf("obj-reconn" to "swarm")))
      secondCompleted.await()
      awaitUntil { store.peek("obj-reconn") == "members" }
      assertEquals(2, callCount.get())
      assertEquals("members", store.peek("obj-reconn"))
      release()
    } finally {
      store.clear()
      scope.cancel()
    }
  }

  @Test
  fun oldServer404FallsBackSilentlyWithoutTightLoopAndRecoversAfterRefresh() = runBlocking {
    val calls = AtomicInteger(0)
    var serverUpgraded = false
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val store = ObjectiveReferenceModesStore(
      fetchModes = { ids ->
        calls.incrementAndGet()
        if (!serverUpgraded) {
          ObjectiveModesFetchResult.Unsupported
        } else {
          ObjectiveModesFetchResult.Success(ids.associateWith { "swarm" })
        }
      },
      scope = scope,
      batchDelayMs = 0L,
      ownsScope = false,
    )
    try {
      val r1 = store.retain("obj-a")
      awaitUntil { calls.get() == 1 }
      delay(30L)
      assertNull(store.peek("obj-a"))

      // Retaining another ID on an unsupported 404 server must NOT issue another request.
      val r2 = store.retain("obj-b")
      delay(40L)
      assertEquals(1, calls.get())
      assertNull(store.peek("obj-b"))

      // After WS reconnect refresh() against an upgraded server, modes are fetched cleanly.
      serverUpgraded = true
      store.refresh()
      awaitUntil { store.peek("obj-a") == "swarm" && store.peek("obj-b") == "swarm" }
      assertEquals(2, calls.get())
      r1()
      r2()
    } finally {
      store.clear()
      scope.cancel()
    }
  }

  @Test
  fun parseResponseHandlesValidModes404AndErrors() {
    val ok = ObjectiveReferenceModesStore.parseResponse(
      200,
      """{"modes":{"a":"swarm","b":"solo","c":"members","d":null,"e":""}}""".toByteArray(),
    )
    assertTrue(ok is ObjectiveModesFetchResult.Success)
    val modes = (ok as ObjectiveModesFetchResult.Success).modes
    assertEquals("swarm", modes["a"])
    assertEquals("solo", modes["b"])
    assertEquals("members", modes["c"])
    assertNull(modes["d"])
    assertNull(modes["e"])

    assertEquals(
      ObjectiveModesFetchResult.Unsupported,
      ObjectiveReferenceModesStore.parseResponse(404, """{"error":"not_found"}""".toByteArray()),
    )
    assertEquals(
      ObjectiveModesFetchResult.Failed,
      ObjectiveReferenceModesStore.parseResponse(500, """{}""".toByteArray()),
    )
    assertEquals(
      ObjectiveModesFetchResult.Failed,
      ObjectiveReferenceModesStore.parseResponse(200, "not-json".toByteArray()),
    )
  }
}
