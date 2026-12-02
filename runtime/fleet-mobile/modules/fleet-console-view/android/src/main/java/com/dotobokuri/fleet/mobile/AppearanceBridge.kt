package com.dotobokuri.fleet.mobile

import android.content.Context
import org.json.JSONObject
import java.net.URI

/**
 * The mobile appearance bridge (shared/bridge-contract.md v1.1): the device-owned colour mode and
 * font scale, the script that hands them to the page, and the gate for the page's messages.
 *
 * The message channel is a second door from page JavaScript into the shell. It carries display
 * preferences and saved-console commands, and it opens under the readiness rules: the committed view, its main frame,
 * the exact local gateway origin, and a body that matches one whitelisted shape exactly.
 * Anything else is dropped without failing the connection.
 */
internal enum class ColorMode(val wire: String) {
  SYSTEM("system"), DARK("dark"), LIGHT("light");

  companion object {
    fun of(value: Any?): ColorMode? = entries.firstOrNull { it.wire == value }
  }
}

internal enum class FontScale(val wire: String) {
  SMALL("small"), DEFAULT("default"), LARGE("large");

  companion object {
    fun of(value: Any?): FontScale? = entries.firstOrNull { it.wire == value }
  }
}

internal data class Appearance(val colorMode: ColorMode, val fontScale: FontScale) {
  fun dark(systemDark: Boolean): Boolean = when (colorMode) {
    ColorMode.SYSTEM -> systemDark
    ColorMode.DARK -> true
    ColorMode.LIGHT -> false
  }

  companion object {
    val DEFAULT = Appearance(ColorMode.SYSTEM, FontScale.DEFAULT)
  }
}

/** What the page may show about the console it is running in — that console only. */
internal data class ConsolePresentation(val label: String, val monogram: String, val tone: String, val address: String) {
  companion object {
    private val TONES = listOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")

    /** Same choice as the shell's `toneFor`/`monogramFor` (shell/palette.ts), so both draw one identity. */
    fun of(target: PersistedTarget): ConsolePresentation? {
      val label = target.label.trim().let { if (it.codePointCount(0, it.length) > 64) it.substring(0, it.offsetByCodePoints(0, 64)) else it }
      if (label.isEmpty()) return null
      val monogram = String(Character.toChars(label.codePointAt(0))).uppercase()
      var hash = 0x811c9dc5.toInt()
      for (unit in target.origin) {
        hash = hash xor unit.code
        hash *= 0x01000193
      }
      val tone = TONES[(hash.toLong() and 0xffffffffL).rem(TONES.size).toInt()]
      // The console's own address as the list shows it; never another console's.
      val host = if (target.hostname.contains(':')) "[${target.hostname}]" else target.hostname
      val address = "$host:${target.port}".let { if (it.length > 128) it.substring(0, 128) else it }
      return ConsolePresentation(label, monogram, tone, address)
    }
  }
}

/** System bars and display cutout in CSS px. Finite and at least 0; the keyboard is never included. */
internal data class AppearanceInsets private constructor(
  val top: Double,
  val right: Double,
  val bottom: Double,
  val left: Double,
) {
  companion object {
    val ZERO: AppearanceInsets = of(0.0, 0.0, 0.0, 0.0)

    fun of(top: Double, right: Double, bottom: Double, left: Double) = AppearanceInsets(
      finite(top), finite(right), finite(bottom), finite(left),
    )

    private fun finite(value: Double) = if (value.isFinite() && value > 0.0) value else 0.0
  }
}

internal sealed interface AppearanceMessage {
  data class Set(val appearance: Appearance) : AppearanceMessage
  data class Chrome(val top: String, val bottom: String) : AppearanceMessage
  data class Edge(val on: Boolean) : AppearanceMessage
  data class Colors(
    val scheme: String,
    val background: String,
    val foreground: String,
    val bg: String? = null,
    val bgDeep: String? = null,
    val surface: String? = null,
    val scrim: String? = null,
  ) : AppearanceMessage
  data class Store(val key: String, val value: String?) : AppearanceMessage
  data class Open(val url: String) : AppearanceMessage
  data class Locale(val locale: String) : AppearanceMessage
  data object Ready : AppearanceMessage
  data object Consoles : AppearanceMessage
  data object Roster : AppearanceMessage
  data object Arrived : AppearanceMessage
  data class Switch(val consoleId: String, val arrival: ConsoleArrival) : AppearanceMessage
}

internal object AppearanceBridge {
  const val MESSAGE_OBJECT = "fleetAppearance"
  private const val LEGACY_MAX_BODY = 256
  // Two 128-unit ids for legacy switch.
  private const val MEDIUM_MAX_BODY = 2048
  // Spec §4.3: `open` URL cap is 2048 UTF-16 code units; JSON envelope cap is 2400.
  private const val OPEN_MAX_BODY = 2400
  private const val OPEN_MAX_URL_LENGTH = 2048
  // Value cap is 512 KiB UTF-8; allow JSON escaping headroom so over-cap values still reach DeviceStorageStore's key-only cap log.
  private const val MAX_STORE_BODY = 2 * 1024 * 1024
  private val HEX_COLOR = Regex("^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")
  private val LOCALE_TAG = Regex("^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$")
  private val COLOR_REQUIRED_KEYS = setOf("v", "type", "scheme", "background", "foreground")
  private val COLOR_ALLOWED_KEYS = COLOR_REQUIRED_KEYS + setOf("bg", "bgDeep", "surface", "scrim")
  private val switchRequired = setOf("v", "type", "console", "commodore")
  private val switchAllowed = switchRequired + setOf("commander", "scrollTop")
  // "scrim" (v1.5): the mode's bg under the page's sheet scrim, so the bars dim with the page.
  private val CHROME_TOP = setOf("bg", "bg-deep", "scrim")
  private val CHROME_BOTTOM = setOf("bg", "bg-deep", "surface", "scrim")

  /** The whole gate. Each argument is a condition the caller measured on the arriving message. */
  fun accept(fromCommittedView: Boolean, isMainFrame: Boolean, fromGatewayOrigin: Boolean, body: String?): AppearanceMessage? {
    if (!fromCommittedView || !isMainFrame || !fromGatewayOrigin) return null
    if (body == null || body.length > MAX_STORE_BODY) return null
    val json = BridgeJson.parse(body) ?: return null
    if ((json.opt("v") as? Number)?.toDouble() != 1.0) return null
    val type = json.opt("type") as? String ?: return null
    val maxAllowed = when (type) {
      "store" -> MAX_STORE_BODY
      "open" -> OPEN_MAX_BODY
      "switch" -> MEDIUM_MAX_BODY
      else -> LEGACY_MAX_BODY
    }
    if (body.length > maxAllowed) return null
    val keys = json.keys().asSequence().toSet()
    return when (type) {
      "set" -> {
        if (keys != setOf("v", "type", "colorMode", "fontScale")) return null
        val colorMode = ColorMode.of(json.opt("colorMode")) ?: return null
        val fontScale = FontScale.of(json.opt("fontScale")) ?: return null
        AppearanceMessage.Set(Appearance(colorMode, fontScale))
      }
      "chrome" -> {
        if (keys != setOf("v", "type", "top", "bottom")) return null
        val top = json.opt("top") as? String ?: return null
        val bottom = json.opt("bottom") as? String ?: return null
        if (top !in CHROME_TOP || bottom !in CHROME_BOTTOM) return null
        AppearanceMessage.Chrome(top, bottom)
      }
      "edge" -> {
        if (keys != setOf("v", "type", "on")) return null
        val on = json.opt("on") as? Boolean ?: return null
        AppearanceMessage.Edge(on)
      }
      "colors" -> {
        if (!keys.containsAll(COLOR_REQUIRED_KEYS) || !COLOR_ALLOWED_KEYS.containsAll(keys)) return null
        val scheme = json.opt("scheme") as? String ?: return null
        if (scheme != "dark" && scheme != "light") return null
        val background = validHexColor(json.opt("background")) ?: return null
        val foreground = validHexColor(json.opt("foreground")) ?: return null
        val bg = if (json.has("bg")) validHexColor(json.opt("bg")) ?: return null else null
        val bgDeep = if (json.has("bgDeep")) validHexColor(json.opt("bgDeep")) ?: return null else null
        val surface = if (json.has("surface")) validHexColor(json.opt("surface")) ?: return null else null
        val scrim = if (json.has("scrim")) validHexColor(json.opt("scrim")) ?: return null else null
        AppearanceMessage.Colors(scheme, background, foreground, bg, bgDeep, surface, scrim)
      }
      "store" -> {
        if (keys != setOf("v", "type", "key", "value")) return null
        val key = (json.opt("key") as? String)?.takeIf(DeviceStorageStore::isValidKey) ?: return null
        val rawValue = json.opt("value")
        val value = when {
          rawValue == null || rawValue === JSONObject.NULL -> null
          rawValue is String -> rawValue
          else -> return null
        }
        AppearanceMessage.Store(key, value)
      }
      "open" -> {
        if (keys != setOf("v", "type", "url")) return null
        val url = (json.opt("url") as? String)?.takeIf(::isValidExternalUrl) ?: return null
        AppearanceMessage.Open(url)
      }
      "locale" -> {
        if (keys != setOf("v", "type", "locale")) return null
        val locale = (json.opt("locale") as? String)?.takeIf(::isValidLocale) ?: return null
        AppearanceMessage.Locale(locale)
      }
      "ready" -> if (keys == setOf("v", "type")) AppearanceMessage.Ready else null
      "consoles" -> if (keys == setOf("v", "type")) AppearanceMessage.Consoles else null
      "roster" -> if (keys == setOf("v", "type")) AppearanceMessage.Roster else null
      "arrived" -> if (keys == setOf("v", "type")) AppearanceMessage.Arrived else null
      "switch" -> {
        if (!keys.containsAll(switchRequired) || !switchAllowed.containsAll(keys)) return null
        val id = (json.opt("console") as? String)?.takeIf(MobileConsoles::validId) ?: return null
        try {
          val commodore = ConsoleRoster.clean(json.opt("commodore"), 128)
          val commander = if (json.has("commander")) ConsoleRoster.clean(json.opt("commander"), 128) else null
          val scrollTop = if (json.has("scrollTop")) {
            (json.opt("scrollTop") as? Number)?.toDouble()?.takeIf { it.isFinite() && it in 0.0..100_000.0 } ?: return null
          } else null
          AppearanceMessage.Switch(id, ConsoleArrival(commodore, commander, scrollTop))
        } catch (_: IllegalArgumentException) { null }
      }
      else -> null
    }
  }

  fun validHexColor(raw: Any?): String? =
    (raw as? String)?.takeIf { HEX_COLOR.matches(it) }

  fun isValidLocale(locale: String): Boolean =
    locale.length in 1..35 && LOCALE_TAG.matches(locale)

  fun isValidExternalUrl(raw: String): Boolean = try {
    if (raw.isEmpty() || raw.length > OPEN_MAX_URL_LENGTH || raw.any { it < ' ' || it == '\u007f' }) false
    else {
      val uri = URI(raw)
      val scheme = uri.scheme?.lowercase()
      (scheme == "https" || scheme == "http") && !uri.host.isNullOrEmpty() && uri.rawUserInfo == null
    }
  } catch (_: Exception) {
    false
  }

  /** Parse `#rrggbb` or `#rrggbbaa` (CSS order: RRGGBBAA -> Android ARGB int). */
  fun parseCssHexColor(hex: String): Int? {
    if (!HEX_COLOR.matches(hex)) return null
    val digits = hex.substring(1)
    return if (digits.length == 6) {
      (0xFF000000L or digits.toLong(16)).toInt()
    } else {
      val rgb = digits.substring(0, 6).toLong(16)
      val alpha = digits.substring(6, 8).toLong(16)
      ((alpha shl 24) or rgb).toInt()
    }
  }

  /**
   * One script for both moments — document start and a live update — so the page always reads
   * the value it was told about. Every value passes through the JSON encoder and is quoted once
   * more as a JavaScript string; nothing is concatenated into code.
   */
  fun script(
    appearance: Appearance,
    systemDark: Boolean,
    console: ConsolePresentation?,
    appVersion: String? = null,
    insets: AppearanceInsets = AppearanceInsets.ZERO,
    seamlessConsoles: Boolean = true,
    systemFontScale: Double = 1.0,
  ): String {
    val safeFontScale = if (systemFontScale.isFinite() && systemFontScale > 0.0) systemFontScale else 1.0
    val value = JSONObject()
      .put("v", 1)
      .put("colorMode", appearance.colorMode.wire)
      .put("systemScheme", if (systemDark) "dark" else "light")
      .put("fontScale", appearance.fontScale.wire)
      .put("systemFontScale", safeFontScale)
    if (console != null) {
      value.put(
        "console",
        JSONObject().put("label", console.label).put("monogram", console.monogram).put("tone", console.tone).put("address", console.address),
      )
    }
    // The shell's own version, for the page's version row (v1.4). Read from the package, still quoted.
    appVersion?.takeIf { it.isNotBlank() }?.let { value.put("app", JSONObject().put("version", it.take(64))) }
    // What this shell's chrome channel accepts beyond v1 (v1.5): the page sends "scrim" only when this says so.
    // `edge` (edge-to-edge contract): the page may opt in, and only then, by the fleetAppearance "edge" message.
    value.put("chrome", JSONObject().put("scrim", true).put("edge", true))
    if (seamlessConsoles) value.put("consoles", JSONObject().put("roster", true).put("seamless", true))
    value.put(
      "insets",
      JSONObject().put("top", insets.top).put("right", insets.right).put("bottom", insets.bottom).put("left", insets.left),
    )
    val literal = JSONObject.quote(value.toString())
    return "(() => { const v = JSON.parse($literal); if (v.console) Object.freeze(v.console); if (v.chrome) Object.freeze(v.chrome); Object.freeze(v); " +
      "Object.defineProperty(window, \"__fleetMobileAppearance\", { value: v, configurable: true, enumerable: false, writable: false }); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-appearance\", { detail: v })); })();"
  }

  /** The page background before it paints, matching `--m-bg`, so a load never flashes the wrong pole. */
  fun backgroundColor(dark: Boolean): Int = if (dark) 0xFF151515.toInt() else 0xFFFCFCFC.toInt()
}

internal class AppearanceStore(context: Context) {
  private val preferences = context.applicationContext.getSharedPreferences("fleet-mobile-appearance", Context.MODE_PRIVATE)

  fun load(): Appearance = Appearance(
    ColorMode.of(preferences.getString(KEY_COLOR_MODE, null)) ?: ColorMode.SYSTEM,
    FontScale.of(preferences.getString(KEY_FONT_SCALE, null)) ?: FontScale.DEFAULT,
  )

  fun save(appearance: Appearance): Boolean = preferences.edit()
    .putString(KEY_COLOR_MODE, appearance.colorMode.wire)
    .putString(KEY_FONT_SCALE, appearance.fontScale.wire)
    .commit()

  fun loadLocale(): String? = preferences.getString(KEY_LOCALE, null)?.takeIf(AppearanceBridge::isValidLocale)

  fun saveLocale(locale: String): Boolean {
    if (!AppearanceBridge.isValidLocale(locale)) return false
    return preferences.edit().putString(KEY_LOCALE, locale).commit()
  }

  private companion object {
    const val KEY_COLOR_MODE = "colorMode"
    const val KEY_FONT_SCALE = "fontScale"
    const val KEY_LOCALE = "locale"
  }
}
