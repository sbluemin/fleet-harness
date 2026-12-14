package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.CommodoreStatus
import com.dotobokuri.fleet.nativeapp.data.FleetCookiePolicy
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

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
}
