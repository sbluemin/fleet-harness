package com.dotobokuri.fleet.nativeapp.presence

import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.conversation.ConversationEvent
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PresenceDevicesTest {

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
  fun mobilePresenceVectorsMatchExactApplyIgnoreRejectAndReset() {
    val raw = requireNotNull(javaClass.getResource("/mobile-presence.json")) {
      "Missing mobile-presence.json test resource"
    }.readText()
    val vectors = JSONArray(raw)
    assertEquals(12, vectors.length())

    val tracker = PresenceDeviceListTracker()
    var currentSocket = -1
    var applyCount = 0
    var ignoreCount = 0
    var rejectCount = 0
    val appliedRevsSocket1 = ArrayList<Long>()
    val appliedRevsSocket2 = ArrayList<Long>()

    for (i in 0 until vectors.length()) {
      val vector = vectors.getJSONObject(i)
      val caseName = vector.getString("case")
      val socket = vector.getInt("socket")
      val expected = vector.getString("expect")
      val frame = vector.getJSONObject("frame")

      if (socket != currentSocket) {
        tracker.reset()
        currentSocket = socket
        assertFalse("reset clears legacy gate before $caseName", tracker.supported)
        assertNull("reset clears cached payload before $caseName", tracker.current)
        assertEquals(0L, tracker.lastRev)
      }

      val before = tracker.current
      val result = tracker.applyFrame(frame)
      val actualStatus = when (result) {
        is PresenceParseResult.Apply -> {
          applyCount += 1
          assertTrue("supported after $caseName", tracker.supported)
          if (socket == 1) appliedRevsSocket1.add(result.data.rev)
          if (socket == 2) appliedRevsSocket2.add(result.data.rev)
          "apply"
        }
        is PresenceParseResult.Ignore -> {
          ignoreCount += 1
          assertEquals("last valid list preserved after $caseName", before, tracker.current)
          "ignore"
        }
        is PresenceParseResult.Reject -> {
          rejectCount += 1
          assertEquals("last valid list preserved after $caseName", before, tracker.current)
          "reject"
        }
      }
      assertEquals("vector $caseName", expected, actualStatus)
    }

    assertEquals(7, applyCount)
    assertEquals(3, ignoreCount)
    assertEquals(2, rejectCount)
    assertEquals(listOf(1L, 2L, 3L, 4L, 5L), appliedRevsSocket1)
    assertEquals(listOf(1L, 2L), appliedRevsSocket2)
  }

  @Test
  fun strictParserRejectsTypeCoercionsControlCharsAndMissingSelfId() {
    fun frameJson(
      event: String = "presence:devices",
      extraFrameField: String = "",
      v: String = "1",
      rev: String = "1",
      selfId: String = "\"m1\"",
      devices: String = """[{"id":"m1","name":"Phone","kind":"android","state":"online"}]""",
      extraDataField: String = "",
    ): String = """{"event":"$event"$extraFrameField,"data":{"v":$v,"rev":$rev,"selfId":$selfId,"devices":$devices$extraDataField}}"""

    // Other presence events are ignored (never applied or rejected).
    for (other in listOf("presence:activity", "presence:cursor", "presence:click", "presence:audience", "commodore")) {
      val result = PresenceDevicesParser.parseFrameJson(frameJson(event = other))
      assertEquals(PresenceParseResult.Ignore(PresenceIgnoreReason.UNKNOWN_EVENT), result)
    }

    // Future major version is ignored even if it carries new fields.
    val futureVersion = PresenceDevicesParser.parseFrameJson(frameJson(v = "2", extraDataField = ""","future":true"""))
    assertEquals(PresenceParseResult.Ignore(PresenceIgnoreReason.UNSUPPORTED_VERSION), futureVersion)

    // Floats, booleans, strings, zero/negative, and > MAX_SAFE_INTEGER are rejected for v and rev.
    for (badNum in listOf("0", "-1", "1.5", "1.0", "true", "\"1\"", "null", "9007199254740992")) {
      assertTrue("bad v=$badNum", PresenceDevicesParser.parseFrameJson(frameJson(v = badNum)) is PresenceParseResult.Reject)
      assertTrue("bad rev=$badNum", PresenceDevicesParser.parseFrameJson(frameJson(rev = badNum)) is PresenceParseResult.Reject)
    }

    // Extra frame key, missing selfId in devices, empty devices, control char / whitespace-only / overlong name.
    assertTrue(PresenceDevicesParser.parseFrameJson(frameJson(extraFrameField = ""","x":1""")) is PresenceParseResult.Reject)
    assertTrue(PresenceDevicesParser.parseFrameJson(frameJson(selfId = "\"missing\"")) is PresenceParseResult.Reject)
    assertTrue(PresenceDevicesParser.parseFrameJson(frameJson(devices = "[]")) is PresenceParseResult.Reject)
    assertTrue(
      PresenceDevicesParser.parseFrameJson(
        frameJson(devices = """[{"id":"m1","name":"   \u00A0 ","kind":"android","state":"online"}]"""),
      ) is PresenceParseResult.Reject,
    )
    assertTrue(
      PresenceDevicesParser.parseFrameJson(
        frameJson(devices = """[{"id":"m1","name":"Bad\u0007Name","kind":"android","state":"online"}]"""),
      ) is PresenceParseResult.Reject,
    )
    assertTrue(
      PresenceDevicesParser.parseFrameJson(
        frameJson(devices = """[{"id":"m1","name":"${"a".repeat(49)}","kind":"android","state":"online"}]"""),
      ) is PresenceParseResult.Reject,
    )
    assertTrue(
      PresenceDevicesParser.parseFrameJson(
        frameJson(devices = """[{"id":"m1","name":"Phone","kind":"tablet","state":"online"}]"""),
      ) is PresenceParseResult.Reject,
    )
    assertTrue(
      PresenceDevicesParser.parseFrameJson(
        frameJson(devices = """[{"id":"m1","name":"Phone","kind":"android","state":"idle"}]"""),
      ) is PresenceParseResult.Reject,
    )
  }

  @Test
  fun eventHubHidesLegacyServerResetsOnReconnectAndInvalidation() = runBlocking {
    val channels = ArrayList<Channel<ConversationEvent>>()
    val attempts = AtomicInteger(0)
    val valid = AtomicBoolean(true)
    var invalidateCallback: (() -> Unit)? = null

    val hub = CommodoreEventHub(
      dispatcher = coroutineContext[ContinuationInterceptor] as CoroutineDispatcher,
      eventsProvider = {
        val ch = Channel<ConversationEvent>(Channel.UNLIMITED)
        channels.add(ch)
        attempts.incrementAndGet()
        flow {
          for (ev in ch) emit(ev)
        }
      },
      reportRoster = { _, _ -> },
      isSessionValid = { valid.get() },
      observeInvalidation = { cb -> invalidateCallback = cb; {} },
      ioDispatcher = Dispatchers.Unconfined,
      initialReconnectDelayMs = 15L,
      maxReconnectDelayMs = 60L,
    )

    val release = hub.acquireForegroundLease()
    waitUntil { attempts.get() == 1 }

    // Legacy server: Opened with no presence:devices keeps presenceDevices null (UI hidden).
    channels[0].trySend(ConversationEvent.Opened)
    waitUntil { hub.isReady }
    assertNull(hub.presenceDevices.value)

    // Valid rev 1 arrives -> supported & visible.
    val rev1 = """{"event":"presence:devices","data":{"v":1,"rev":1,"selfId":"a1","devices":[{"id":"a1","name":"Pixel","kind":"android","state":"online"},{"id":"d1","name":"Mac","kind":"desktop","state":"online"}]}}"""
    channels[0].trySend(ConversationEvent.PresenceDevicesFrame(rev1))
    waitUntil { hub.presenceDevices.value?.rev == 1L }
    assertEquals(2, hub.presenceDevices.value?.devices?.size)

    // Stale rev 1 and rejected extra-field frame preserve current valid snapshot.
    channels[0].trySend(ConversationEvent.PresenceDevicesFrame(rev1))
    val bad = """{"event":"presence:devices","data":{"v":1,"rev":2,"selfId":"a1","devices":[{"id":"a1","name":"Pixel","kind":"android","state":"online","activity":"editing"}]}}"""
    channels[0].trySend(ConversationEvent.PresenceDevicesFrame(bad))
    delay(20)
    assertEquals(1L, hub.presenceDevices.value?.rev)
    assertEquals(2, hub.presenceDevices.value?.devices?.size)

    // Socket disconnect resets tracker -> hidden until new socket sends valid rev 1.
    channels[0].close()
    waitUntil { attempts.get() == 2 }
    assertNull(hub.presenceDevices.value)

    channels[1].trySend(ConversationEvent.Opened)
    waitUntil { hub.isReady }
    assertNull(hub.presenceDevices.value)

    val socket2Rev1 = """{"event":"presence:devices","data":{"v":1,"rev":1,"selfId":"a1","devices":[{"id":"a1","name":"Pixel","kind":"android","state":"away"}]}}"""
    channels[1].trySend(ConversationEvent.PresenceDevicesFrame(socket2Rev1))
    waitUntil { hub.presenceDevices.value?.rev == 1L }
    assertNotNull(hub.presenceDevices.value)
    assertEquals(PresenceDeviceState.AWAY, hub.presenceDevices.value?.devices?.first()?.state)

    // Session invalidation (e.g., console switch) immediately clears presence state.
    valid.set(false)
    invalidateCallback?.invoke()
    assertNull(hub.presenceDevices.value)

    release()
  }

  @Test
  fun onlyEventsTicketNegotiatesPresenceAndObjectiveHandoff() {
    assertEquals(
      mapOf("X-Fleet-Presence" to "1/android", "X-Fleet-Objective-Handoff" to "1"),
      FleetRemoteClient.headersForRoute(ConsoleRoute.EVENTS_TICKET),
    )
    for (route in ConsoleRoute.entries - ConsoleRoute.EVENTS_TICKET) {
      assertTrue(FleetRemoteClient.headersForRoute(route).isEmpty())
    }
  }
}
