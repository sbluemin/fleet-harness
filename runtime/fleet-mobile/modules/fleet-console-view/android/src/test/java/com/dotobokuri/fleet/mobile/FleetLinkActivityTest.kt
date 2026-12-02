package com.dotobokuri.fleet.mobile

import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class FleetLinkActivityTest {
  @Test
  fun exportedActivityClearsDataAndForwardsOnlyCredentialFreeIntent() {
    FleetLinkInbox.consume()
    val raw = "fleet://join?code=abc"
    val source = Intent(Intent.ACTION_VIEW, Uri.parse(raw))
    val controller = Robolectric.buildActivity(FleetLinkActivity::class.java, source).create()
    val activity = controller.get()

    assertNull(activity.intent.data)
    assertEquals(raw, FleetLinkInbox.consume())
    val foreground = shadowOf(activity).nextStartedActivity
    assertNull(foreground.data)
    assertNull(foreground.action)
    assertEquals("com.dotobokuri.fleet.mobile.MainActivity", foreground.component?.className)
    assertTrue((foreground.flags and Intent.FLAG_ACTIVITY_NEW_TASK) != 0)
    assertTrue((foreground.flags and Intent.FLAG_ACTIVITY_CLEAR_TOP) != 0)
    assertTrue((foreground.flags and Intent.FLAG_ACTIVITY_SINGLE_TOP) != 0)
  }

  @Test
  fun candidateCheckIsExactAndBounded() {
    assertTrue(FleetLinkInbox.isCandidate("fleet://join?code=abc"))
    assertFalse(FleetLinkInbox.isCandidate("FLEET://JOIN?CODE=abc"))
    assertFalse(FleetLinkInbox.isCandidate("fleet://pair?code=abc"))
    assertFalse(FleetLinkInbox.isCandidate(" fleet://join?code=abc"))
    assertFalse(FleetLinkInbox.isCandidate("fleet://join?mode=x&code=abc"))
    assertFalse(FleetLinkInbox.isCandidate("fleet://join?code=" + "a".repeat(4096)))
  }

  @Test
  fun inboxConsumptionIsOneShot() {
    FleetLinkInbox.consume()
    FleetLinkInbox.offer("fleet://join?code=abc")

    assertEquals("fleet://join?code=abc", FleetLinkInbox.consume())
    assertNull(FleetLinkInbox.consume())
  }

  @Test
  fun pendingLinkQueueCapsAtFourDroppingOldestAndDrainsOnActivate() {
    val queue = PendingLinkQueue<String>()
    assertEquals(4, queue.maxEntries)
    for (i in 1..6) {
      assertNull(queue.enqueueOrTarget("fleet://join?code=tok$i"))
    }
    assertEquals(4, queue.pendingCount())
    assertEquals(
      listOf("fleet://join?code=tok3", "fleet://join?code=tok4", "fleet://join?code=tok5", "fleet://join?code=tok6"),
      queue.pendingSnapshot(),
    )

    val drained = queue.activate("gw-1")
    assertEquals(
      listOf("fleet://join?code=tok3", "fleet://join?code=tok4", "fleet://join?code=tok5", "fleet://join?code=tok6"),
      drained,
    )
    assertEquals(0, queue.pendingCount())
    assertEquals("gw-1", queue.enqueueOrTarget("fleet://join?code=tok7"))
    assertEquals(0, queue.pendingCount())
  }

  @Test
  fun pendingLinkQueueClearsOnDetachAndRejectsSubsequentLinks() {
    val queue = PendingLinkQueue<String>()
    queue.enqueueOrTarget("fleet://join?code=tok1")
    queue.enqueueOrTarget("fleet://join?code=tok2")
    assertEquals(2, queue.pendingCount())

    assertNull(queue.onDetached())
    assertEquals(0, queue.pendingCount())
    assertNull(queue.enqueueOrTarget("fleet://join?code=tok3"))
    assertEquals(0, queue.pendingCount())
    assertNull(queue.activate("gw-late"))
    assertEquals(0, queue.pendingCount())
  }

  @Test
  fun pendingLinkQueueClearsOnGatewayStartFailureAndRejectsSubsequentLinks() {
    val queue = PendingLinkQueue<String>()
    queue.enqueueOrTarget("fleet://join?code=tok1")
    queue.enqueueOrTarget("fleet://join?code=tok2")
    assertEquals(2, queue.pendingCount())

    queue.onStartFailed()
    assertEquals(0, queue.pendingCount())
    assertNull(queue.enqueueOrTarget("fleet://join?code=tok3"))
    assertEquals(0, queue.pendingCount())
    assertNull(queue.activate("gw-late"))
    assertEquals(0, queue.pendingCount())
  }

  @Test
  fun coldStartLinkResultBuffersUntilDocumentReadyAndIncrementsSeqForIdenticalFailures() {
    val queue = PendingLinkQueue<String>()
    val buffer = LinkResultBuffer()

    // Cold-start link queued before gateway starts, drained once gateway starts, finished BEFORE `ready`.
    assertNull(queue.enqueueOrTarget("fleet://join?code=secret_token_never_exposed"))
    val drained = queue.activate("gw-1")
    assertEquals(1, drained?.size)

    // Pre-ready failure #1 is buffered (not dispatched yet); pre-ready success #2 replaces the 1-slot buffer.
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("remote_link_rejected")))
    assertTrue(buffer.hasPendingForTest())
    assertNull(buffer.record(AppGateway.AddServerOutcome.Success("srv-cold-1", access = null)))
    assertTrue(buffer.hasPendingForTest())

    // Document sends `ready` -> buffered cold-start result is delivered ONCE with seq=2, then cleared.
    val deliveredOnReady = buffer.onDocumentReady()
    assertEquals(LinkResultEvent(seq = 2L, ok = true, id = "srv-cold-1"), deliveredOnReady)
    assertFalse(buffer.hasPendingForTest())
    assertNull(buffer.onDocumentReady())

    // Verify serialized JSON & script have exact origin guard, no raw link/token/origin, and exact fields.
    val okJson = org.json.JSONObject(ServersBridge.serializeLinkResult(deliveredOnReady!!))
    assertEquals(1, okJson.getInt("v"))
    assertTrue(okJson.getBoolean("ok"))
    assertEquals("srv-cold-1", okJson.getString("id"))
    assertEquals(2L, okJson.getLong("seq"))
    val script = ServersBridge.linkResultScript("https://127.44.1.2:41234", deliveredOnReady)
    assertTrue(script.contains("fleet-mobile-link-result"))
    assertTrue(script.contains(org.json.JSONObject.quote("https://127.44.1.2:41234")))
    assertFalse(script.contains("secret_token"))

    // Two identical failures after `ready` both dispatch immediately with strictly increasing seq.
    val fail1 = buffer.record(AppGateway.AddServerOutcome.Failure("too_many_attempts", retryAfterSeconds = 15))
    val fail2 = buffer.record(AppGateway.AddServerOutcome.Failure("too_many_attempts", retryAfterSeconds = 15))
    assertEquals(LinkResultEvent(seq = 3L, ok = false, reason = "too_many_attempts", retryAfterSeconds = 15), fail1)
    assertEquals(LinkResultEvent(seq = 4L, ok = false, reason = "too_many_attempts", retryAfterSeconds = 15), fail2)
    val failJson = org.json.JSONObject(ServersBridge.serializeLinkResult(fail1!!))
    assertEquals(1, failJson.getInt("v"))
    assertFalse(failJson.getBoolean("ok"))
    assertEquals("too_many_attempts", failJson.getString("reason"))
    assertEquals(15, failJson.getInt("retryAfterSeconds"))
    assertEquals(3L, failJson.getLong("seq"))

    // Reloading resets readiness; detaching clears any buffered pre-ready result.
    buffer.onDocumentReloading()
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("unreachable")))
    assertTrue(buffer.hasPendingForTest())
    buffer.onDetached()
    assertFalse(buffer.hasPendingForTest())
    assertNull(buffer.onDocumentReady())
  }
}
