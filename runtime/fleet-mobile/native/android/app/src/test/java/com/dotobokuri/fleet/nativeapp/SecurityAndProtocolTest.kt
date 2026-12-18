package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsRequest
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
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
import com.dotobokuri.fleet.nativeapp.objectives.AgentReadRoute
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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

    // Expected values from avatars.ts fallbackMongleBase, including a non-ASCII key.
    assertEquals(AvatarLook(base = 2, tone = null), spec.resolveCommodoreLook("c3", rawBook))
    assertEquals(5, MongleSpec.fallbackMongleBase("theater:commodore:사령관-1", spec.plainCount))
  }

  @Test
  fun bothOrdinaryAndQuakerPresetsUseCommodoreActivityProps() {
    val spec = loadBundledSpec()
    fun activity(base: Int): String? {
      val preset = spec.preset(base)
      return MonglePoseState(
        spec = spec,
        initialState = MongleSpec.STATE_RUNNING,
        initialActivity = "edit",
        initialTempo = preset.tempo,
        initialIsQuaker = preset.isQuaker,
        nowMs = 0L,
      ).settledActivity
    }
    assertEquals("edit", activity(1))
    assertEquals("edit", activity(16))
  }

  @Test
  fun avatarBookSyncHandlesDelayFailureAndSessionOrListGenerationSwitch() = runBlocking {
    val console = SavedConsole(
      origin = "https://127.0.0.1:47471",
      hostname = "127.0.0.1",
      port = 47471,
      label = "Same Server",
      fingerprint = "A".repeat(64),
    )

    val key = "theater:commodore:c1"
    val applied = mutableListOf<Int>()
    val started = CompletableDeferred<Unit>()
    val release = CountDownLatch(1)
    val sync = AvatarBookSync(this, Dispatchers.IO) { _, cookies ->
      when (cookies["gen"]) {
        "slow" -> {
          started.complete(Unit)
          check(release.await(5, TimeUnit.SECONDS))
          mapOf(key to AvatarLook(base = 1))
        }
        "failed" -> throw FleetException(FleetErrorCode.UNAUTHORIZED, httpStatus = 401)
        else -> mapOf(key to AvatarLook(base = 16))
      }
    }
    fun request(session: Long, generation: Long, gen: String) {
      sync.syncForList(session, generation, console, mapOf("gen" to gen)) {
        applied.add(it.getValue(key).base)
      }
    }
    suspend fun awaitRequests() {
      val pending = coroutineContext.job.children.toList()
      withTimeout(5_000) { pending.joinAll() }
    }
    request(1, 1, "slow")
    try {
      withTimeout(5_000) { started.await() }
      assertTrue(applied.isEmpty())
      // End the old session, then fetch a new look for the same server and row.
      sync.invalidate(sessionId = 2, listGeneration = 2)
      request(2, 3, "new")
    } finally {
      release.countDown()
    }
    awaitRequests()
    assertEquals(listOf(16), applied)
    request(2, 4, "failed")
    awaitRequests()
    assertEquals(listOf(16), applied)
  }

  @Test
  fun largeBoardRoutesUseElevatedBoundedResponseLimit() {
    assertEquals(FleetRemoteClient.MAX_LARGE_JSON_RESPONSE_BYTES, FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.OBJECTIVES_STATE))
    assertEquals(FleetRemoteClient.MAX_LARGE_JSON_RESPONSE_BYTES, FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.TRANSCRIPT))
    assertEquals(FleetRemoteClient.MAX_LARGE_JSON_RESPONSE_BYTES, FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.COMMODORE_MEMORY))
    assertEquals(FleetRemoteClient.MAX_LARGE_JSON_RESPONSE_BYTES, FleetRemoteClient.maxResponseBytesFor(ArchiveRecordsRequest.finished("c1")))
    assertEquals(FleetRemoteClient.MAX_LARGE_JSON_RESPONSE_BYTES, FleetRemoteClient.maxResponseBytesFor(AgentReadRoute.Sessions))
    assertEquals(FleetRemoteClient.MAX_RESPONSE_BODY_BYTES, FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.COMMODORE_LIST))
    assertEquals(FleetRemoteClient.MAX_RESPONSE_BODY_BYTES, FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.MESSAGE))
    assertEquals(FleetRemoteClient.MAX_RESPONSE_BODY_BYTES, FleetRemoteClient.maxResponseBytesFor(ArchiveRecordsRequest.archive("obj-1")))

    val payload = ByteArray(FleetRemoteClient.MAX_RESPONSE_BODY_BYTES + 1024) { 'a'.code.toByte() }
    val accepted = FleetRemoteClient.readBytesBounded(
      ByteArrayInputStream(payload),
      FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.OBJECTIVES_STATE),
      null,
    )
    assertEquals(payload.size, accepted.size)

    val rejected = assertThrows(FleetException::class.java) {
      FleetRemoteClient.readBytesBounded(
        ByteArrayInputStream(payload),
        FleetRemoteClient.maxResponseBytesFor(ConsoleRoute.COMMODORE_LIST),
        null,
      )
    }
    assertEquals(FleetErrorCode.INVALID_RESPONSE, rejected.code)
  }
}
