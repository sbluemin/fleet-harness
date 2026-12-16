package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.connections.ConsoleAvatarTransport
import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.CommodoreListResult
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.JoinResult
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.ui.home.CommodoreIdentitySaveResult
import com.dotobokuri.fleet.nativeapp.ui.home.commodoreIdentityPlan
import com.dotobokuri.fleet.nativeapp.ui.home.saveCommodoreIdentity
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The commodore detail's name-and-look edit: the avatar write stays on its fixed route, login and own
 * key, a reply that did not store the look is a failure, and a save that half lands says which half.
 */
class CommodoreIdentityEditTest {
  private val target = SavedConsole("https://console.invalid", "console.invalid", 443, "Test", "0".repeat(64))
  private val commodoreId = "4f8d2c1e-9a7b-4c3d-8e2f-1a2b3c4d5e6f"
  private val key = "theater:commodore:$commodoreId"

  private class AvatarTransport(var reply: (String) -> ConsoleJSONResponse) : ConsoleTransport, ConsoleAvatarTransport {
    val bodies = mutableListOf<String>()
    override fun readAvatars(target: SavedConsole, cookies: Map<String, String>, request: RequestLifetime): ConsoleJSONResponse =
      error("unexpected read")
    override fun writeAvatars(target: SavedConsole, cookies: Map<String, String>, body: String, request: RequestLifetime): ConsoleJSONResponse {
      bodies += body
      return reply(body)
    }
    override fun post(target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute, body: ByteArray,
                      clientSendId: UUID?, request: RequestLifetime): ConsoleJSONResponse = error("unexpected post")
    override fun join(target: SavedConsole, token: String?, deviceName: String, existingCookies: Map<String, String>): JoinResult = error("unexpected")
    override fun fetchCommodores(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult = error("unexpected")
    override fun fetchRoster(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult = error("unexpected")
    override fun fetchAvatars(target: SavedConsole, cookies: Map<String, String>): Map<String, AvatarLook> = error("unexpected")
  }

  private fun book(base: Int, tone: String?) = JSONObject().put(
    "avatars",
    JSONObject().put(key, JSONObject().put("base", base).put("tone", tone ?: JSONObject.NULL).put("origin", 3)),
  ).toString().toByteArray()

  private fun session(transport: AvatarTransport, grade: String = "full", published: MutableList<Map<String, AvatarLook>>) =
    ConsoleSessionHandle(
      "console", "account", "login", grade, target, transport, emptyMap(),
      onUnauthorized = {}, onAvatarBook = { published += it },
    )

  @Test
  fun lookWriteIsAFullLoginSetOnTheCommodoresOwnKeyAndPublishesOnlyAStoredMatch() = runBlocking {
    val published = mutableListOf<Map<String, AvatarLook>>()
    val transport = AvatarTransport { ConsoleJSONResponse(200, book(base = 7, tone = "teal")) }

    val saved = session(transport, published = published).setCommodoreLook(commodoreId, 7, "teal")
    val body = JSONObject(transport.bodies.single())
    assertEquals("set", body.getString("mode"))
    assertEquals(key, body.getString("key"))
    assertEquals(7, body.getInt("base"))
    assertEquals("teal", body.getString("tone"))
    assertEquals(AvatarLook(base = 7, tone = "teal", origin = 3), saved[key])
    assertEquals(listOf(saved), published)

    // Monitoring logins and malformed looks never reach the wire.
    val monitoring = AvatarTransport { fail("monitoring wrote"); error("") }
    try {
      session(monitoring, grade = "monitoring", published = published).setCommodoreLook(commodoreId, 7, null)
      fail("monitoring write accepted")
    } catch (e: FleetException) {
      assertEquals(FleetErrorCode.ACCESS_DENIED, e.code)
    }
    for ((id, base, tone) in listOf(Triple("../other", 1, null), Triple(commodoreId, 19, null), Triple(commodoreId, 16, "teal"))) {
      try {
        session(transport, published = published).setCommodoreLook(id, base, tone)
        fail("invalid look accepted: $id $base $tone")
      } catch (_: IllegalArgumentException) {
      }
    }
    assertEquals(1, transport.bodies.size)

    // A reply that kept another look (a lost race, a refused key) is not a save and publishes nothing.
    transport.reply = { ConsoleJSONResponse(200, book(base = 2, tone = null)) }
    try {
      session(transport, published = published).setCommodoreLook(commodoreId, 7, "teal")
      fail("mismatched reply accepted")
    } catch (e: FleetException) {
      assertEquals(FleetErrorCode.INVALID_RESPONSE, e.code)
    }
    assertEquals(1, published.size)

    // A login that ended while the write was in flight does not hand its book to the next login.
    lateinit var handle: ConsoleSessionHandle
    transport.reply = { handle.invalidate(); ConsoleJSONResponse(200, book(base = 7, tone = "teal")) }
    handle = session(transport, published = published)
    try {
      handle.setCommodoreLook(commodoreId, 7, "teal")
      fail("ended login published")
    } catch (_: CancellationException) {
    }
    assertEquals(1, published.size)
  }

  @Test
  fun saveWritesNameThenLookAndReportsWhichHalfLanded() = runBlocking {
    val stored = AvatarLook(base = 4, tone = null)
    // Cancel-equivalent: untouched field and picker mean nothing to write.
    assertFalse(commodoreIdentityPlan("  Alpha ", "Alpha", 4, null, stored).dirty)
    // Clearing the field clears the alias; the alias is clamped to 40 code points.
    val cleared = commodoreIdentityPlan("   ", "Alpha", 4, null, stored)
    assertTrue(cleared.nameChanged)
    assertNull(cleared.alias)
    val long = commodoreIdentityPlan("😀".repeat(45), null, 4, null, stored).alias!!
    assertEquals(40, long.codePointCount(0, long.length))

    val plan = commodoreIdentityPlan("Bravo", "Alpha", 9, "rose", stored)
    val calls = mutableListOf<String>()
    val ok = saveCommodoreIdentity(plan, { calls += "alias:$it" }, { b, t -> calls += "look:$b:$t" })
    assertEquals(CommodoreIdentitySaveResult.Saved(plan), ok)
    assertEquals(listOf("alias:Bravo", "look:9:rose"), calls)

    calls.clear()
    val nameFailed = saveCommodoreIdentity(plan, { error("409") }, { b, t -> calls += "look:$b:$t" })
    assertEquals(CommodoreIdentitySaveResult.NameFailed, nameFailed)
    assertTrue("a failed alias must not write the look", calls.isEmpty())

    val lookFailed = saveCommodoreIdentity(plan, { calls += "alias:$it" }, { _, _ -> throw FleetException(FleetErrorCode.UNREACHABLE) })
    assertEquals(CommodoreIdentitySaveResult.LookFailed(nameSaved = true), lookFailed)
    assertEquals(listOf("alias:Bravo"), calls)
  }
}
