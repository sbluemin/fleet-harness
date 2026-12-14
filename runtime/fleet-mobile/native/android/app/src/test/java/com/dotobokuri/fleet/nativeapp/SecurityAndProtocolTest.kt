package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.AvatarBookSync
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetCookiePolicy
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.mongle.MonglePoseState
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class SecurityAndProtocolTest {

  private fun buildJoinLink(
    endpoint: String = "https://192.168.1.10:47471",
    token: String = "AbCdEfGhIjKlMnOpQrStUvWx",
    fingerprint: String = "A".repeat(64),
    label: String = "My Console",
    version: Int = 1,
  ): String {
    val json = JSONObject()
      .put("v", version)
      .put("endpoint", endpoint)
      .put("token", token)
      .put("fingerprint", fingerprint)
      .put("label", label)
      .toString()
    val code = Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(Charsets.UTF_8))
    return "fleet://join?code=$code"
  }

  @Test
  fun parseValidIpv4AndIpv6Links() {
    val v4 = AccessLink.parse(buildJoinLink())
    assertEquals("https://192.168.1.10:47471", v4.origin)
    assertEquals("192.168.1.10", v4.hostname)
    assertEquals(47471, v4.port)
    assertEquals("My Console", v4.label)

    val v6 = AccessLink.parse(buildJoinLink(endpoint = "https://[fd00::1]:47471"))
    assertEquals("https://[fd00::1]:47471", v6.origin)
    assertEquals("fd00::1", v6.hostname)
    assertEquals(47471, v6.port)
  }

  @Test
  fun rejectMalformedOrNonHttpsLinks() {
    val httpLink = buildJoinLink(endpoint = "http://192.168.1.10:47471")
    val ex1 = assertThrows(FleetException::class.java) { AccessLink.parse(httpLink) }
    assertEquals(FleetErrorCode.INVALID_LINK, ex1.code)

    val badFp = buildJoinLink(fingerprint = "1234")
    val ex2 = assertThrows(FleetException::class.java) { AccessLink.parse(badFp) }
    assertEquals(FleetErrorCode.INVALID_LINK, ex2.code)

    val padded = buildJoinLink() + "="
    val ex3 = assertThrows(FleetException::class.java) { AccessLink.parse(padded) }
    assertEquals(FleetErrorCode.INVALID_LINK, ex3.code)
  }

  @Test
  fun cookiePolicyValidatesPortScopeAndSecurityAttributes() {
    val valid = FleetCookiePolicy.validateSetCookieHeaders(
      listOf(
        "fleet_console_session_47471=abc_123-XYZ; Secure; HttpOnly; SameSite=Strict; Path=/",
        "fleet_console_pairing_47471=pair_999; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict; Path=/",
      ),
      port = 47471,
    )
    assertEquals(2, valid.size)

    // Wrong port must be rejected
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_9999=abc; Secure; HttpOnly; SameSite=Strict; Path=/"),
        port = 47471,
      )
    }

    // Missing HttpOnly must be rejected
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_47471=abc; Secure; SameSite=Strict; Path=/"),
        port = 47471,
      )
    }

    // Max-Age on session cookie must be rejected
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_47471=abc; Max-Age=60; Secure; HttpOnly; SameSite=Strict; Path=/"),
        port = 47471,
      )
    }
  }

  @Test
  fun parseCommodoreListRespectsOrderAndLabelPriority() {
    val json = """
      {
        "order": ["c2", "c1"],
        "commodores": [
          { "commodoreId": "c1", "alias": "AliasOne", "label": "LabelOne", "active": false, "run": { "phase": "idle" } },
          { "commodoreId": "c2", "alias": "AliasTwo", "label": "LabelTwo", "active": true, "run": { "phase": "turn" } }
        ]
      }
    """.trimIndent()

    val list = FleetRemoteClient.parseCommodoreListResponse(json)
    assertEquals(2, list.size)
    assertEquals("c2", list[0].id)
    assertEquals("LabelTwo", list[0].name)
    assertEquals(CommodoreStatus.WORKING, list[0].status)
    assertEquals("c1", list[1].id)
    assertEquals("LabelOne", list[1].name)
    assertEquals(CommodoreStatus.IDLE, list[1].status)
  }

  @Test
  fun rejectHostMismatchInAuthorityCheck() {
    val client = FleetRemoteClient(timeoutMs = 2_000)
    val badConsole = SavedConsole(
      origin = "https://127.0.0.1:4444",
      hostname = "127.0.0.2",
      port = 4444,
      label = "Mismatch",
      fingerprint = "B".repeat(64),
    )
    val ex = assertThrows(FleetException::class.java) {
      client.join(badConsole, token = "AbCdEfGhIjKlMnOp", deviceName = "Test")
    }
    assertEquals(FleetErrorCode.HOST_MISMATCH, ex.code)
    assertTrue(ex.userMessageKo().isNotBlank())
  }

  private fun loadBundledSpec(): MongleSpec {
    val file = File("src/main/assets/mongle/spec.json")
    return MongleSpec.parse(file.readText(Charsets.UTF_8))
  }

  @Test
  fun parseCommodoreRunStepAndAvatarBookWithSpecResolution() {
    val spec = loadBundledSpec()
    val listJson = """
      {
        "order": ["c1", "c2", "c3"],
        "commodores": [
          { "commodoreId": "c1", "label": "One", "run": { "phase": "turn", "step": "edit" } },
          { "commodoreId": "c2", "label": "Two", "run": { "phase": "retrying" } },
          { "commodoreId": "c3", "label": "Three", "run": { "phase": "off" } }
        ]
      }
    """.trimIndent()
    val list = FleetRemoteClient.parseCommodoreListResponse(listJson)
    assertEquals("turn", list[0].runPhase)
    assertEquals("edit", list[0].runStep)
    assertEquals(MongleSpec.STATE_RUNNING, MongleSpec.mapRunPhaseToState(list[0].runPhase))
    assertEquals(MongleSpec.STATE_ERROR, MongleSpec.mapRunPhaseToState(list[1].runPhase))
    assertEquals(MongleSpec.STATE_IDLE, MongleSpec.mapRunPhaseToState(list[2].runPhase))

    val avatarsJson = """
      {
        "avatars": {
          "theater:commodore:c1": { "base": 2, "tone": "teal", "origin": 2 },
          "theater:commodore:c2": { "base": 16, "tone": "rose", "origin": 4 },
          "theater:commodore:c3": { "base": 999, "tone": "amber" },
          "theater:commodore:c4": { "base": 3.5, "tone": "amber" }
        }
      }
    """.trimIndent()
    val rawBook = FleetRemoteClient.parseAvatarBookResponse(avatarsJson)
    // Non-integer base is rejected at parse time; valid ints are validated by MongleSpec.
    assertNull(rawBook["theater:commodore:c4"])

    val look1 = spec.resolveCommodoreLook("c1", rawBook)
    assertEquals(AvatarLook(base = 2, tone = "teal"), look1)

    // Promoted quaker locks tone to null (signature color).
    val look2 = spec.resolveCommodoreLook("c2", rawBook)
    assertEquals(AvatarLook(base = 16, tone = null), look2)

    // Unknown base falls back to UTF-16 FNV-1a within 1..plainCount.
    val expectedFallback3 = MongleSpec.fallbackMongleBase("theater:commodore:c3", spec.plainCount)
    assertEquals(AvatarLook(base = expectedFallback3, tone = null), spec.resolveCommodoreLook("c3", rawBook))
    assertTrue(expectedFallback3 in 1..spec.plainCount)

    // Non-ASCII UTF-16 FNV-1a parity check.
    val koFallback = MongleSpec.fallbackMongleBase("theater:commodore:사령관-1", spec.plainCount)
    assertTrue(koFallback in 1..spec.plainCount)
    assertEquals(koFallback, MongleSpec.fallbackMongleBase("theater:commodore:사령관-1", spec.plainCount))
  }

  @Test
  fun monglePoseStateEnforcesTransitionDurationActivityHoldAndPromotedActivityZero() {
    val spec = loadBundledSpec()
    val plain = spec.preset(1)
    val pose = MonglePoseState(
      spec = spec,
      initialState = MongleSpec.STATE_IDLE,
      initialActivity = null,
      initialTempo = plain.tempo,
      initialIsQuaker = false,
      nowMs = 1_000L,
    )

    // Idle -> running(edit) starts 380ms transition immediately.
    pose.updateTarget(MongleSpec.STATE_RUNNING, "edit", plain.tempo, false, frozen = false, nowMs = 1_000L)
    assertEquals(MongleSpec.STATE_RUNNING, pose.currentState)
    assertEquals("edit", pose.settledActivity)
    assertEquals(MongleSpec.STATE_IDLE, pose.prevState)
    assertEquals(0f, pose.transProgress, 0.001f)

    pose.advance(frozen = false, nowMs = 1_190L)
    assertEquals(0.5f, pose.transProgress, 0.01f)
    pose.advance(frozen = false, nowMs = 1_380L)
    assertEquals(1f, pose.transProgress, 0.001f)

    // Rapid switch edit -> read must hold edit for at least holdMs (1200ms) until cycle boundary.
    pose.updateTarget(MongleSpec.STATE_RUNNING, "read", plain.tempo, false, frozen = false, nowMs = 1_500L)
    assertEquals("edit", pose.settledActivity)
    pose.advance(frozen = false, nowMs = 2_100L)
    assertEquals("edit", pose.settledActivity)
    pose.advance(frozen = false, nowMs = 2_200L)
    assertEquals("read", pose.settledActivity)
    assertEquals("edit", pose.prevActivity)
    assertEquals(0f, pose.transProgress, 0.001f)

    // Promoted quaker forces activity to null (code 0).
    val quaker = spec.preset(16)
    val quakerPose = MonglePoseState(
      spec = spec,
      initialState = MongleSpec.STATE_RUNNING,
      initialActivity = "edit",
      initialTempo = quaker.tempo,
      initialIsQuaker = true,
      nowMs = 0L,
    )
    assertNull(quakerPose.settledActivity)
    quakerPose.updateTarget(MongleSpec.STATE_RUNNING, "run", quaker.tempo, true, frozen = false, nowMs = 500L)
    assertNull(quakerPose.settledActivity)
  }

  @Test
  fun avatarBookSyncHandlesDelayFailureAndSessionOrListGenerationSwitch() {
    val console = SavedConsole(
      origin = "https://127.0.0.1:47471",
      hostname = "127.0.0.1",
      port = 47471,
      label = "Same Server",
      fingerprint = "A".repeat(64),
    )

    // 1. Delayed response applies when session + list generation still match.
    val scope1 = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val gate = CountDownLatch(1)
      val applied = CountDownLatch(1)
      val received = AtomicReference<Map<String, AvatarLook>?>(null)
      val sync = AvatarBookSync(scope1, Dispatchers.IO) { _, _ ->
        gate.await(2, TimeUnit.SECONDS)
        mapOf("theater:commodore:c1" to AvatarLook(base = 2, tone = "teal"))
      }
      sync.syncForList(1L, 1L, console, mapOf("sid" to "1")) {
        received.set(it)
        applied.countDown()
      }
      // List is not blocked while avatars fetch is pending.
      assertNull(received.get())
      gate.countDown()
      assertTrue(applied.await(2, TimeUnit.SECONDS))
      assertEquals(AvatarLook(base = 2, tone = "teal"), received.get()?.get("theater:commodore:c1"))
    } finally {
      scope1.cancel()
    }

    // 2. Failure degrades silently without throwing or updating.
    val scope2 = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val attempted = CountDownLatch(1)
      val received = AtomicReference<Map<String, AvatarLook>?>(null)
      val sync = AvatarBookSync(scope2, Dispatchers.IO) { _, _ ->
        attempted.countDown()
        throw FleetException(FleetErrorCode.UNAUTHORIZED, httpStatus = 401)
      }
      sync.syncForList(1L, 1L, console, emptyMap()) { received.set(it) }
      assertTrue(attempted.await(2, TimeUnit.SECONDS))
      Thread.sleep(50)
      assertNull(received.get())
    } finally {
      scope2.cancel()
    }

    // 3. Same-server reconnect (new sessionId) and superseded refresh (new listGeneration) discard stale responses.
    val scope3 = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    try {
      val firstStarted = CountDownLatch(1)
      val releaseFirst = CountDownLatch(1)
      val secondApplied = CountDownLatch(1)
      val received = AtomicReference<Map<String, AvatarLook>?>(null)
      val sync = AvatarBookSync(scope3, Dispatchers.IO) { _, cookies ->
        if (cookies["gen"] == "old") {
          firstStarted.countDown()
          releaseFirst.await(2, TimeUnit.SECONDS)
          mapOf("theater:commodore:c1" to AvatarLook(base = 1, tone = null))
        } else {
          mapOf("theater:commodore:c1" to AvatarLook(base = 16, tone = null))
        }
      }
      // Session 1 starts a slow fetch
      sync.syncForList(1L, 1L, console, mapOf("gen" to "old")) { received.set(it) }
      assertTrue(firstStarted.await(2, TimeUnit.SECONDS))

      // Disconnect & reconnect to the SAME server (session 2, listGeneration 2)
      sync.invalidate(sessionId = 2L, listGeneration = 2L)
      sync.syncForList(2L, 3L, console, mapOf("gen" to "new")) {
        received.set(it)
        secondApplied.countDown()
      }
      assertTrue(secondApplied.await(2, TimeUnit.SECONDS))
      releaseFirst.countDown()
      Thread.sleep(80)
      // Stale session-1 response must NOT overwrite session-2's look.
      assertEquals(AvatarLook(base = 16, tone = null), received.get()?.get("theater:commodore:c1"))
    } finally {
      scope3.cancel()
    }
  }
}
