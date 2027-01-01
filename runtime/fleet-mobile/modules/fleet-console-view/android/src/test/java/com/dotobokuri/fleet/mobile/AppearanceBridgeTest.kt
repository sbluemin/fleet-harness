package com.dotobokuri.fleet.mobile

import androidx.core.graphics.Insets
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The page-to-shell appearance channel is a security boundary: only the committed page's own messages pass. */
@RunWith(RobolectricTestRunner::class)
class AppearanceBridgeTest {
  private val set = """{"v":1,"type":"set","colorMode":"dark","fontScale":"large"}"""

  @Test
  fun acceptsOnlyTheCommittedMainFrameOfTheGatewayOrigin() {
    assertEquals(
      AppearanceMessage.Set(Appearance(ColorMode.DARK, FontScale.LARGE)),
      AppearanceBridge.accept(fromCommittedView = true, isMainFrame = true, fromGatewayOrigin = true, body = set),
    )
    assertNull(AppearanceBridge.accept(fromCommittedView = false, isMainFrame = true, fromGatewayOrigin = true, body = set))
    assertNull(AppearanceBridge.accept(fromCommittedView = true, isMainFrame = false, fromGatewayOrigin = true, body = set))
    assertNull(AppearanceBridge.accept(fromCommittedView = true, isMainFrame = true, fromGatewayOrigin = false, body = set))
  }

  @Test
  fun dropsEveryBodyOutsideTheWhitelistedShapesIncludingRemovedLegacyTypes() {
    val rejected = listOf(
      """{"v":1,"type":"set","colorMode":"dark","fontScale":"large","extra":1}""",
      """{"v":1,"type":"set","colorMode":"dark"}""",
      """{"v":1,"type":"set","colorMode":"sepia","fontScale":"large"}""",
      """{"v":2,"type":"set","colorMode":"dark","fontScale":"large"}""",
      """{"v":"1","type":"set","colorMode":"dark","fontScale":"large"}""",
      """{"v":1,"type":"chrome","top":"#000000","bottom":"bg"}""",
      """{"v":1,"type":"edge","on":true,"extra":1}""",
      """{"v":1,"type":"edge"}""",
      """{"v":1,"type":"edge","on":1}""",
      """{"v":1,"type":"edge","on":"true"}""",
      """{"v":1,"type":"consoles"}""",
      """{"v":1,"type":"roster"}""",
      """{"v":1,"type":"arrived"}""",
      """{"v":1,"type":"switch","console":"some-id","commodore":"leader"}""",
      """{"v":1,"type":"navigate","url":"https://other.example"}""",
      """{"v":1,"type":"set","colorMode":"dark","fontScale":"${"x".repeat(240)}"}""",
      "not json",
      null,
    )
    for (body in rejected) assertNull(body, AppearanceBridge.accept(true, true, true, body))
    assertEquals(AppearanceMessage.Edge(true), AppearanceBridge.accept(true, true, true, """{"v":1,"type":"edge","on":true}"""))
    assertEquals(AppearanceMessage.Edge(false), AppearanceBridge.accept(true, true, true, """{"v":1,"type":"edge","on":false}"""))
    assertNull(AppearanceBridge.accept(fromCommittedView = false, isMainFrame = true, fromGatewayOrigin = true, body = """{"v":1,"type":"edge","on":true}"""))
  }

  @Test
  fun acceptsSpecV1MessagesAndRejectsMalformedShapes() {
    fun accept(body: String) = AppearanceBridge.accept(true, true, true, body)

    // colors (both full and surfaces-omitted shapes; invalid hex or unknown keys still rejected)
    assertEquals(
      AppearanceMessage.Colors("dark", "#151515", "#f0f0f0", "#151515", "#0d0d0d", "#1e1e1e", "#00000080"),
      accept("""{"v":1,"type":"colors","scheme":"dark","background":"#151515","foreground":"#f0f0f0","bg":"#151515","bgDeep":"#0d0d0d","surface":"#1e1e1e","scrim":"#00000080"}"""),
    )
    assertEquals(
      AppearanceMessage.Colors("dark", "#151515", "#f0f0f0"),
      accept("""{"v":1,"type":"colors","scheme":"dark","background":"#151515","foreground":"#f0f0f0"}"""),
    )
    assertNull(accept("""{"v":1,"type":"colors","scheme":"sepia","background":"#151515","foreground":"#f0f0f0"}"""))
    assertNull(accept("""{"v":1,"type":"colors","scheme":"dark","background":"red","foreground":"#f0f0f0"}"""))
    assertNull(accept("""{"v":1,"type":"colors","scheme":"dark","background":"#151515","foreground":"#f0f0f0","bg":"red"}"""))
    assertNull(accept("""{"v":1,"type":"colors","scheme":"dark","background":"#151515","foreground":"#f0f0f0","extra":"#ffffff"}"""))

    // store (including bodies > 256 bytes and null delete)
    val largeVal = "v".repeat(1024)
    assertEquals(AppearanceMessage.Store("fleet-console.theme", largeVal), accept("""{"v":1,"type":"store","key":"fleet-console.theme","value":"$largeVal"}"""))
    assertEquals(AppearanceMessage.Store("fleet-console.theme", null), accept("""{"v":1,"type":"store","key":"fleet-console.theme","value":null}"""))
    assertNull(accept("""{"v":1,"type":"store","key":"","value":"x"}"""))
    assertNull(accept("""{"v":1,"type":"store","key":"bad\nkey","value":"x"}"""))
    assertNull(accept("""{"v":1,"type":"store","key":"ok","value":123}"""))

    // open (Spec §4.3: URL cap 2048 UTF-16 code units, body cap 2400)
    assertEquals(AppearanceMessage.Open("https://example.com/docs?q=1"), accept("""{"v":1,"type":"open","url":"https://example.com/docs?q=1"}"""))
    val maxUrl = "https://example.com/" + "a".repeat(2048 - "https://example.com/".length)
    assertEquals(2048, maxUrl.length)
    assertEquals(AppearanceMessage.Open(maxUrl), accept("""{"v":1,"type":"open","url":"$maxUrl"}"""))
    val tooLongUrl = maxUrl + "b"
    assertEquals(2049, tooLongUrl.length)
    assertNull(accept("""{"v":1,"type":"open","url":"$tooLongUrl"}"""))
    val overBody = """{"v":1,"type":"open","url":"$maxUrl"${" ".repeat(400)}}"""
    assertNull(accept(overBody))
    assertNull(accept("""{"v":1,"type":"open","url":"javascript:alert(1)"}"""))
    assertNull(accept("""{"v":1,"type":"open","url":"file:///etc/passwd"}"""))
    assertNull(accept("""{"v":1,"type":"open","url":"https://user:pass@example.com/"}"""))

    // locale
    assertEquals(AppearanceMessage.Locale("ko-KR"), accept("""{"v":1,"type":"locale","locale":"ko-KR"}"""))
    assertEquals(AppearanceMessage.Locale("en"), accept("""{"v":1,"type":"locale","locale":"en"}"""))
    assertNull(accept("""{"v":1,"type":"locale","locale":""}"""))
    assertNull(accept("""{"v":1,"type":"locale","locale":"ko_KR"}"""))
    assertNull(accept("""{"v":1,"type":"locale","locale":"-ko"}"""))
    assertNull(accept("""{"v":1,"type":"locale","locale":"${"a".repeat(36)}"}"""))

    // ready
    assertEquals(AppearanceMessage.Ready, accept("""{"v":1,"type":"ready"}"""))
    assertNull(accept("""{"v":1,"type":"ready","extra":true}"""))

    // script payload & clamping
    val script = AppearanceBridge.script(
      Appearance.DEFAULT,
      systemDark = true,
      appVersion = "1.324.0",
      insets = AppearanceInsets.of(47.0, 0.0, 34.5, 8.0),
      systemFontScale = 1.3,
    )
    val value = parsed(script)
    assertEquals("dark", value.getString("systemScheme"))
    assertEquals("1.324.0", value.getJSONObject("app").getString("version"))
    assertEquals(1.3, value.getDouble("systemFontScale"), 0.001)
    assertEquals(true, value.getJSONObject("chrome").getBoolean("scrim"))
    assertEquals(true, value.getJSONObject("chrome").getBoolean("edge"))
    assertFalse(value.has("console"))
    assertFalse(value.has("consoles"))
    val insets = value.getJSONObject("insets")
    assertEquals(47.0, insets.getDouble("top"), 0.0)
    assertEquals(0.0, insets.getDouble("right"), 0.0)
    assertEquals(34.5, insets.getDouble("bottom"), 0.0)
    assertEquals(8.0, insets.getDouble("left"), 0.0)

    val clamped = parsed(AppearanceBridge.script(
      Appearance.DEFAULT,
      systemDark = false,
      insets = AppearanceInsets.of(Double.NaN, -1.0, Double.POSITIVE_INFINITY, 0.0),
    )).getJSONObject("insets")
    assertEquals(0.0, clamped.getDouble("top"), 0.0)
    assertEquals(0.0, clamped.getDouble("right"), 0.0)
    assertEquals(0.0, clamped.getDouble("bottom"), 0.0)
    assertEquals(0.0, clamped.getDouble("left"), 0.0)

    val store = AppearanceStore(org.robolectric.RuntimeEnvironment.getApplication())
    assertEquals(true, store.saveLocale("ko"))
    assertEquals("ko", store.loadLocale())
    assertFalse(store.saveLocale("bad_locale"))
  }

  @Test
  fun resolveGestureNavigationPrefersOsModeAndFallsBackSafelyToInsets() {
    assertTrue(resolveGestureNavigation(2))
    assertTrue(resolveGestureNavigation(3))
    assertFalse(resolveGestureNavigation(0))
    assertFalse(resolveGestureNavigation(1))
    // Fallback when OS mode is unreadable/unknown: gesture (hint on or hidden) vs 3-button (portrait or landscape)
    assertTrue(
      resolveGestureNavigation(
        navMode = null,
        tappable = Insets.of(0, 88, 0, 45),
        mandatoryGestures = Insets.of(0, 124, 0, 96),
        navBars = Insets.of(0, 88, 0, 45),
      ),
    )
    assertTrue(
      resolveGestureNavigation(
        navMode = 99,
        tappable = Insets.of(0, 88, 0, 0),
        mandatoryGestures = Insets.of(0, 124, 0, 96),
        navBars = Insets.of(0, 88, 0, 0),
      ),
    )
    assertFalse(
      resolveGestureNavigation(
        navMode = null,
        tappable = Insets.of(0, 94, 0, 144),
        mandatoryGestures = Insets.of(0, 130, 0, 144),
        navBars = Insets.of(0, 94, 0, 144),
      ),
    )
    assertFalse(
      resolveGestureNavigation(
        navMode = null,
        tappable = Insets.of(0, 88, 144, 0),
        mandatoryGestures = Insets.of(0, 124, 144, 96),
        navBars = Insets.of(0, 88, 144, 0),
      ),
    )
    assertFalse(resolveGestureNavigation(navMode = null))

    val json = parsed(AppearanceBridge.script(Appearance.DEFAULT, systemDark = true, gestureNavigation = true))
    assertTrue(json.getBoolean("gestureNavigation"))
  }

  private fun parsed(script: String): JSONObject {
    val prefix = "JSON.parse("
    val literal = script.substring(script.indexOf(prefix) + prefix.length, script.indexOf("); if (v.chrome)"))
    return JSONObject(JSONArray("[$literal]").getString(0))
  }
}
