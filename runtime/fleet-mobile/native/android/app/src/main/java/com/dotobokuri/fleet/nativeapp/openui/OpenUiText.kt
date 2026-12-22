package com.dotobokuri.fleet.nativeapp.openui

import java.net.URI

/**
 * 웹 openui-actions.ts·openui-prune.ts의 문자열 판정을 옮긴 것. 렌더 전용이라 전송·열기는 하지 않고,
 * 동작이 웹에서 유효했을지만 가려 읽기 전용 표시 문구를 고르는 데 쓴다.
 */
internal object OpenUiText {
  private val CONTROL_OR_SEPARATOR = Regex("[\\u0000-\\u001f\\u007f\\u2028\\u2029]")
  private val MULTILINE_FORBIDDEN = Regex("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f\\u2028\\u2029]")
  private val TARGET_FORBIDDEN = Regex("[\\s\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\\\]")
  private val INTERNAL_TARGET = Regex("^(objective|commodore|taskforce):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
  private val MISSION_TARGET = Regex("^mission:([1-9]\\d{0,2})$")
  private val TRAILING_MENTION = Regex("(?:^|\\s)@\\S*$")
  private val HOST = Regex("^[a-z0-9.-]+$")
  private val NUMERIC_HOST = Regex("^[\\d.]+$")
  private val URL_TAIL = Regex("^[A-Za-z0-9\\-._~!$&()*+,;=:@/?#%]*$")
  private val BAD_PERCENT = Regex("%(?![0-9A-Fa-f]{2})")
  private val DOT_SEGMENT = Regex("^(?:\\.|%2[eE]){1,2}$")
  val UUID = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

  /** zod `line(max)`: 다듬은 값이 비지 않고 max 이하, 제어 문자·줄 구분자 없음. */
  fun line(value: String, max: Int): Boolean {
    val t = value.trim()
    return t.isNotEmpty() && t.length <= max && !CONTROL_OR_SEPARATOR.containsMatchIn(value)
  }

  /** zod `short(max)`: 다듬은 값이 비지 않고 max 이하. */
  fun short(value: String, max: Int): Boolean {
    val t = value.trim()
    return t.isNotEmpty() && t.length <= max
  }

  fun multiline(value: String, maxChars: Int, maxLines: Int): Boolean {
    if (value.isBlank() || value.length > maxChars) return false
    if (MULTILINE_FORBIDDEN.containsMatchIn(value)) return false
    return value.split('\n').size <= maxLines
  }

  /** `sendableText` — 한 줄, max 이하, `/`·`@`로 시작하지 않고 끝이 @멘션이 아님. */
  fun sendable(value: String, max: Int): String? {
    val message = value.trim()
    if (message.isEmpty() || message.length > max) return null
    if (CONTROL_OR_SEPARATOR.containsMatchIn(message)) return null
    if (message.startsWith("/") || message.startsWith("@") || TRAILING_MENTION.containsMatchIn(message)) return null
    return message
  }

  fun sendableReply(value: String): String? = sendable(value, 200)

  fun target(raw: String): OpenUiTarget? {
    if (raw.isEmpty() || raw.length > 8192 || TARGET_FORBIDDEN.containsMatchIn(raw)) return null
    INTERNAL_TARGET.matchEntire(raw)?.let {
      return when (it.groupValues[1]) {
        "objective" -> OpenUiTarget.Objective
        "taskforce" -> OpenUiTarget.TaskForce
        else -> OpenUiTarget.Commodore
      }
    }
    MISSION_TARGET.matchEntire(raw)?.let { return OpenUiTarget.Mission(it.groupValues[1].toInt()) }
    return canonicalHttps(raw)?.let { OpenUiTarget.Https(it) }
  }

  /**
   * 웹 `new URL(raw).href === raw`에 해당하는 보수적 판정. 정규화하면 달라질 원문은 모두 거부한다:
   * 권한부는 소문자 호스트만(사용자 정보·포트·빈 포트 없음), 경로는 `/`로 시작하고 `.`/`..` 구간 없음,
   * 문자는 RFC 3986 안전 집합과 올바른 `%XX`만, `#`은 한 번만. 통과하면 호스트를 돌려준다.
   */
  fun canonicalHttps(raw: String): String? {
    if (!raw.startsWith("https://")) return null
    val rest = raw.substring(8)
    val authorityEnd = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }
    if (authorityEnd < 0 || rest[authorityEnd] != '/') return null // 빈 경로는 href에 "/"가 붙는다.
    val host = rest.substring(0, authorityEnd)
    if (!HOST.matches(host) || !host.contains('.') || NUMERIC_HOST.matches(host)) return null
    if (host.startsWith(".") || host.startsWith("-")) return null
    val tail = rest.substring(authorityEnd)
    if (!URL_TAIL.matches(tail) || tail.count { it == '#' } > 1) return null
    if (BAD_PERCENT.containsMatchIn(tail)) return null
    val path = tail.substringBefore('?').substringBefore('#')
    if (path.split('/').any { DOT_SEGMENT.matches(it) }) return null
    val uri = try { URI(raw) } catch (_: Exception) { return null }
    if (uri.scheme != "https" || uri.host != host || uri.rawUserInfo != null || uri.port != -1) return null
    return host
  }

  /** 화면에 보일 문자열에서 UUID를 지운다(원문 보기는 제외). */
  fun withoutUuid(value: String): String = UUID.replace(value, "…")

  /** 숫자를 JS `String(n)`에 가깝게 쓴다. */
  fun number(value: Double): String {
    if (value.isNaN() || value.isInfinite()) return value.toString()
    if (value == Math.rint(value) && kotlin.math.abs(value) < 1e15) return value.toLong().toString()
    return value.toString()
  }
}

/** 열기 대상의 종류. UUID는 화면에 쓰지 않으므로 담지 않는다. */
sealed interface OpenUiTarget {
  data object Objective : OpenUiTarget
  data object Commodore : OpenUiTarget
  data object TaskForce : OpenUiTarget
  data class Mission(val number: Int) : OpenUiTarget
  data class Https(val host: String) : OpenUiTarget
}
