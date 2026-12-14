package com.dotobokuri.fleet.nativeapp.data

import java.util.Locale

data class ValidatedCookie(
  val name: String,
  val value: String,
  val cleared: Boolean,
)

object FleetCookiePolicy {
  private val valuePattern = Regex("^[A-Za-z0-9_-]*$")

  fun sessionName(port: Int): String = "fleet_console_session_$port"
  fun pairingName(port: Int): String = "fleet_console_pairing_$port"
  fun allowedNames(port: Int): Set<String> = setOf(sessionName(port), pairingName(port))

  fun validateSetCookieHeaders(values: List<String>, port: Int): List<ValidatedCookie> {
    val seen = mutableSetOf<String>()
    val allowed = allowedNames(port)
    return values.map { value ->
      val parts = value.split(';').map(String::trim)
      val pair = parts.firstOrNull()?.split('=', limit = 2).orEmpty()
      require(pair.size == 2 && pair[0] in allowed && seen.add(pair[0]) && valuePattern.matches(pair[1])) {
        "invalid_cookie_name_or_value"
      }
      val attributes = linkedMapOf<String, String?>()
      parts.drop(1).forEach { raw ->
        if (raw.isEmpty()) return@forEach
        val attribute = raw.split('=', limit = 2)
        val name = attribute[0].lowercase(Locale.ROOT)
        require(name in setOf("httponly", "secure", "samesite", "path", "max-age") && name !in attributes) {
          "invalid_cookie_attribute"
        }
        attributes[name] = attribute.getOrNull(1)
      }
      require(attributes["httponly"] == null && "httponly" in attributes) { "missing_httponly" }
      require(attributes["secure"] == null && "secure" in attributes) { "missing_secure" }
      require(attributes["samesite"]?.equals("Strict", ignoreCase = true) == true) { "invalid_samesite" }
      require(attributes["path"] == "/") { "invalid_path" }
      val maxAge = attributes["max-age"]
      require("max-age" !in attributes || maxAge?.toLongOrNull()?.let { it >= 0 } == true) { "invalid_max_age" }
      require(maxAge == null || pair[0] == pairingName(port)) { "unexpected_max_age" }
      require(pair[1].isNotEmpty() || maxAge == "0") { "empty_cookie_without_clear" }
      ValidatedCookie(
        name = pair[0],
        value = pair[1],
        cleared = pair[1].isEmpty() || maxAge == "0",
      )
    }
  }

  fun mergeCookies(existing: Map<String, String>, updates: List<ValidatedCookie>, port: Int): Map<String, String> {
    val allowed = allowedNames(port)
    val result = existing.filterKeys { it in allowed }.toMutableMap()
    for (cookie in updates) {
      if (cookie.cleared) {
        result.remove(cookie.name)
      } else {
        result[cookie.name] = cookie.value
      }
    }
    return result
  }

  fun buildCookieHeader(cookies: Map<String, String>, port: Int): String? {
    val allowed = allowedNames(port)
    return cookies
      .filter { (k, v) -> k in allowed && v.isNotEmpty() && valuePattern.matches(v) }
      .entries
      .joinToString("; ") { (k, v) -> "$k=$v" }
      .takeIf(String::isNotEmpty)
  }
}
