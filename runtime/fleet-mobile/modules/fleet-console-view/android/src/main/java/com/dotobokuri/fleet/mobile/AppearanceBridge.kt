package com.dotobokuri.fleet.mobile

import android.content.Context
import org.json.JSONObject
import java.net.URI

/**
 * The mobile appearance & shell bridge (mobile-internal-spec v1.1 §4.1–§4.2):
 * device-owned color mode, font scale, locale, window insets, document-start snapshot script,
 * and the strict origin/main-frame/shape gate for `window.fleetAppearance.postMessage`.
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

internal data class FoldWindow(val width: Double, val height: Double)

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
}

internal object AppearanceBridge {
  const val MESSAGE_OBJECT = "fleetAppearance"
  private const val SMALL_MAX_BODY = 256
  // Spec §4.3: `open` URL cap is 2048 UTF-16 code units; JSON envelope cap is 2400.
  private const val OPEN_MAX_BODY = 2400
  private const val OPEN_MAX_URL_LENGTH = 2048
  // Value cap is 512 KiB UTF-8; allow JSON escaping headroom so over-cap values still reach DeviceStorageStore's key-only cap log.
  private const val MAX_STORE_BODY = 2 * 1024 * 1024
  private val HEX_COLOR = Regex("^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")
  private val LOCALE_TAG = Regex("^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$")
  private val COLOR_REQUIRED_KEYS = setOf("v", "type", "scheme", "background", "foreground")
  private val COLOR_ALLOWED_KEYS = COLOR_REQUIRED_KEYS + setOf("bg", "bgDeep", "surface", "scrim")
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
      else -> SMALL_MAX_BODY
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
   * Document-start and live-update script injecting `window.__fleetMobileAppearance` and
   * dispatching `fleet-mobile-appearance`. Every value is JSON-encoded and quoted as a JS string.
   */
  fun script(
    appearance: Appearance,
    systemDark: Boolean,
    appVersion: String? = null,
    insets: AppearanceInsets = AppearanceInsets.ZERO,
    systemFontScale: Double = 1.0,
    foldWindow: FoldWindow? = null,
    gestureNavigation: Boolean = false,
  ): String {
    val safeFontScale = if (systemFontScale.isFinite() && systemFontScale > 0.0) systemFontScale else 1.0
    val value = JSONObject()
      .put("v", 1)
      .put("colorMode", appearance.colorMode.wire)
      .put("systemScheme", if (systemDark) "dark" else "light")
      .put("fontScale", appearance.fontScale.wire)
      .put("systemFontScale", safeFontScale)
      .put("gestureNavigation", gestureNavigation)
    appVersion?.takeIf { it.isNotBlank() }?.let { value.put("app", JSONObject().put("version", it.take(64))) }
    value.put("chrome", JSONObject().put("scrim", true).put("edge", true))
    value.put(
      "insets",
      JSONObject().put("top", insets.top).put("right", insets.right).put("bottom", insets.bottom).put("left", insets.left),
    )
    foldWindow
      ?.takeIf { it.width.isFinite() && it.height.isFinite() && it.width > 0.0 && it.height > 0.0 }
      ?.let { value.put("foldWindow", JSONObject().put("width", it.width).put("height", it.height)) }
    val literal = JSONObject.quote(value.toString())
    return "(() => { const v = JSON.parse($literal); if (v.chrome) Object.freeze(v.chrome); if (v.foldWindow) Object.freeze(v.foldWindow); Object.freeze(v); " +
      "Object.defineProperty(window, \"__fleetMobileAppearance\", { value: v, configurable: true, enumerable: false, writable: false }); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-appearance\", { detail: v })); })();"
  }

  /** Fallback WebView background before first paint, matching `--m-bg`. */
  fun backgroundColor(dark: Boolean): Int = if (dark) 0xFF151515.toInt() else 0xFFFCFCFC.toInt()
}

internal class AppearanceStore(context: Context) {
  private val preferences = context.applicationContext.getSharedPreferences("fleet-mobile-appearance", Context.MODE_PRIVATE)

  fun load(): Appearance = Appearance(
    ColorMode.of(preferences.getString(KEY_COLOR_MODE, null)) ?: ColorMode.SYSTEM,
    FontScale.of(preferences.getString(KEY_FONT_SCALE, null)) ?: FontScale.DEFAULT,
  )

  fun save(appearance: Appearance): Boolean {
    preferences.edit()
      .putString(KEY_COLOR_MODE, appearance.colorMode.wire)
      .putString(KEY_FONT_SCALE, appearance.fontScale.wire)
      .apply()
    return true
  }

  fun loadLocale(): String? = preferences.getString(KEY_LOCALE, null)?.takeIf(AppearanceBridge::isValidLocale)

  fun saveLocale(locale: String): Boolean {
    if (!AppearanceBridge.isValidLocale(locale)) return false
    preferences.edit().putString(KEY_LOCALE, locale).apply()
    return true
  }

  private companion object {
    const val KEY_COLOR_MODE = "color-mode"
    const val KEY_FONT_SCALE = "font-scale"
    const val KEY_LOCALE = "locale"
  }
}
