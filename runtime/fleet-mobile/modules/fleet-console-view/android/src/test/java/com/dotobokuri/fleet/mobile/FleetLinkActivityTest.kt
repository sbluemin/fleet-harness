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
    assertEquals(false, queue.beginRetry())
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
    assertEquals(true, queue.beginRetry())
    assertEquals(false, queue.beginRetry())
    assertEquals(emptyList<String>(), queue.activate("retry"))
    assertEquals(0, queue.pendingCount())
  }

  @Test
  fun coldStartLinkResultsBufferUpToFourInOrderDroppingOldestFailureFirstAndIncrementSeq() {
    val queue = PendingLinkQueue<String>()
    val buffer = LinkResultBuffer()
    assertEquals(4, buffer.maxBuffered)

    // Cold-start link queued before gateway starts, drained once gateway starts, finished BEFORE `ready`.
    assertNull(queue.enqueueOrTarget("fleet://join?code=secret_token_never_exposed"))
    val drained = queue.activate("gw-1")
    assertEquals(1, drained?.size)

    // Success, Failure, Failure finishing before `ready` -> ALL THREE flush in seq order on `ready`!
    assertNull(buffer.record(AppGateway.AddServerOutcome.Success("srv-cold-1")))
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("remote_link_rejected")))
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("unreachable")))
    assertEquals(3, buffer.pendingCountForTest())

    val flushed = buffer.onDocumentReady()
    assertEquals(
      listOf(
        LinkResultEvent(seq = 1L, ok = true, id = "srv-cold-1"),
        LinkResultEvent(seq = 2L, ok = false, reason = "remote_link_rejected"),
        LinkResultEvent(seq = 3L, ok = false, reason = "unreachable"),
      ),
      flushed,
    )
    assertEquals(0, buffer.pendingCountForTest())
    assertTrue(buffer.onDocumentReady().isEmpty())

    // Verify serialized JSON & script have exact origin guard, no raw link/token/origin, and exact fields.
    val okEvent = flushed[0]
    val okJson = org.json.JSONObject(ServersBridge.serializeLinkResult(okEvent))
    assertEquals(1, okJson.getInt("v"))
    assertTrue(okJson.getBoolean("ok"))
    assertEquals("srv-cold-1", okJson.getString("id"))
    assertEquals(1L, okJson.getLong("seq"))
    val script = ServersBridge.linkResultScript("https://127.44.1.2:41234", okEvent)
    assertTrue(script.contains("fleet-mobile-link-result"))
    assertTrue(script.contains(org.json.JSONObject.quote("https://127.44.1.2:41234")))
    assertFalse(script.contains("secret_token"))

    // Two identical failures after `ready` both dispatch immediately with strictly increasing seq.
    val fail1 = buffer.record(AppGateway.AddServerOutcome.Failure("too_many_attempts", retryAfterSeconds = 15))
    val fail2 = buffer.record(AppGateway.AddServerOutcome.Failure("too_many_attempts", retryAfterSeconds = 15))
    assertEquals(LinkResultEvent(seq = 4L, ok = false, reason = "too_many_attempts", retryAfterSeconds = 15), fail1)
    assertEquals(LinkResultEvent(seq = 5L, ok = false, reason = "too_many_attempts", retryAfterSeconds = 15), fail2)
    val failJson = org.json.JSONObject(ServersBridge.serializeLinkResult(fail1!!))
    assertEquals(1, failJson.getInt("v"))
    assertFalse(failJson.getBoolean("ok"))
    assertEquals("too_many_attempts", failJson.getString("reason"))
    assertEquals(15, failJson.getInt("retryAfterSeconds"))
    assertEquals(4L, failJson.getLong("seq"))

    // Reloading resets readiness (keeping any pre-ready buffer). 5 pre-ready outcomes -> oldest failure dropped,
    // prior success preserved!
    buffer.onDocumentReloading()
    assertNull(buffer.record(AppGateway.AddServerOutcome.Success("srv-keep"))) // seq 6
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("remote_link_rejected"))) // seq 7 (oldest failure -> dropped!)
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("unreachable"))) // seq 8
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("busy"))) // seq 9
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("pin_mismatch"))) // seq 10
    assertEquals(4, buffer.pendingCountForTest())
    val overflowFlushed = buffer.onDocumentReady()
    assertEquals(
      listOf(
        LinkResultEvent(seq = 6L, ok = true, id = "srv-keep"),
        LinkResultEvent(seq = 8L, ok = false, reason = "unreachable"),
        LinkResultEvent(seq = 9L, ok = false, reason = "busy"),
        LinkResultEvent(seq = 10L, ok = false, reason = "pin_mismatch"),
      ),
      overflowFlushed,
    )

    // Detaching clears any buffered pre-ready results.
    buffer.onDocumentReloading()
    assertNull(buffer.record(AppGateway.AddServerOutcome.Failure("unreachable")))
    assertEquals(1, buffer.pendingCountForTest())
    buffer.onDetached()
    assertEquals(0, buffer.pendingCountForTest())
    assertTrue(buffer.onDocumentReady().isEmpty())
  }
}
