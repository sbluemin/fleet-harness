package com.dotobokuri.fleet.nativeapp.presence

import org.json.JSONArray
import org.json.JSONObject

/**
 * Shared real-time remote collaboration presence contract (v1) subset for Android.
 *
 * Strictly mirrors `runtime/fleet-protocol/foundation/presence/contract.ts` and `state.ts`
 * for `presence:devices` only. Mobile never sends or renders `presence:activity`,
 * `presence:cursor`, `presence:click`, or `presence:audience`.
 */
internal object PresenceProtocol {
  const val PROTOCOL_VERSION: Int = 1
  const val NEGOTIATION_HEADER: String = "X-Fleet-Presence"
  const val ANDROID_NEGOTIATION_VALUE: String = "1/android"
  const val EVENT_DEVICES: String = "presence:devices"
  const val MAX_DEVICE_NAME_LENGTH: Int = 48
  const val MAX_OPAQUE_ID_LENGTH: Int = 128
  const val MAX_DEVICES_PER_LIST: Int = 256
  const val DEVICE_TRANSITION_MS: Int = 160
  const val MAX_SAFE_INTEGER: Long = 9_007_199_254_740_991L
}

enum class PresenceDeviceKind(val wireValue: String) {
  DESKTOP("desktop"),
  BROWSER("browser"),
  IOS("ios"),
  ANDROID("android"),
  ;

  companion object {
    fun fromWire(raw: String?): PresenceDeviceKind? = when (raw) {
      "desktop" -> DESKTOP
      "browser" -> BROWSER
      "ios" -> IOS
      "android" -> ANDROID
      else -> null
    }
  }
}

enum class PresenceDeviceState(val wireValue: String) {
  ONLINE("online"),
  AWAY("away"),
  ;

  companion object {
    fun fromWire(raw: String?): PresenceDeviceState? = when (raw) {
      "online" -> ONLINE
      "away" -> AWAY
      else -> null
    }
  }
}

data class PresenceDeviceRow(
  val id: String,
  val name: String,
  val kind: PresenceDeviceKind,
  val state: PresenceDeviceState,
)

data class PresenceDevicesPayload(
  val v: Int,
  val rev: Long,
  val selfId: String,
  val devices: List<PresenceDeviceRow>,
)

enum class PresenceIgnoreReason(val wireReason: String) {
  UNSUPPORTED_VERSION("unsupported-version"),
  STALE_REV("stale-rev"),
  UNKNOWN_EVENT("unknown-event"),
}

sealed interface PresenceParseResult<out T> {
  data class Apply<T>(val data: T) : PresenceParseResult<T>
  data class Ignore(val reason: PresenceIgnoreReason) : PresenceParseResult<Nothing>
  data class Reject(val reason: String) : PresenceParseResult<Nothing>
}

internal object PresenceDevicesParser {
  private val SAFE_OPAQUE_ID = Regex("^[A-Za-z0-9._:-]{1,128}$")
  private val EVENT_KEYS = setOf("event", "data")
  private val DEVICES_PAYLOAD_KEYS = setOf("v", "rev", "selfId", "devices")
  private val DEVICE_ROW_KEYS = setOf("id", "name", "kind", "state")

  fun parseFrameJson(rawJson: String, lastRev: Long = 0L): PresenceParseResult<PresenceDevicesPayload> {
    val trimmed = rawJson.trim()
    if (!trimmed.startsWith("{")) return PresenceParseResult.Reject("frame_not_an_object")
    val parsed = try {
      JSONObject(trimmed)
    } catch (_: Exception) {
      return PresenceParseResult.Reject("invalid_json")
    }
    return parseFrame(parsed, lastRev)
  }

  fun parseFrame(rawFrame: Any?, lastRev: Long = 0L): PresenceParseResult<PresenceDevicesPayload> {
    if (rawFrame !is JSONObject) return PresenceParseResult.Reject("frame_not_an_object")
    if (rawFrame.opt("event") != PresenceProtocol.EVENT_DEVICES) {
      return PresenceParseResult.Ignore(PresenceIgnoreReason.UNKNOWN_EVENT)
    }
    if (!hasExactKeys(rawFrame, EVENT_KEYS)) return PresenceParseResult.Reject("unexpected_keys")
    return parsePayload(rawFrame.opt("data"), lastRev)
  }

  fun parsePayload(raw: Any?, lastRev: Long = 0L): PresenceParseResult<PresenceDevicesPayload> {
    if (raw !is JSONObject) return PresenceParseResult.Reject("invalid_version")
    val version = parsePositiveSafeInt(raw.opt("v")) ?: return PresenceParseResult.Reject("invalid_version")
    if (version != PresenceProtocol.PROTOCOL_VERSION.toLong()) {
      return PresenceParseResult.Ignore(PresenceIgnoreReason.UNSUPPORTED_VERSION)
    }
    if (!hasExactKeys(raw, DEVICES_PAYLOAD_KEYS)) return PresenceParseResult.Reject("unexpected_keys")

    val rev = parsePositiveSafeInt(raw.opt("rev")) ?: return PresenceParseResult.Reject("invalid_rev")
    if (rev <= lastRev) return PresenceParseResult.Ignore(PresenceIgnoreReason.STALE_REV)

    val selfId = raw.opt("selfId") as? String
    if (selfId == null || !isPresenceOpaqueId(selfId)) {
      return PresenceParseResult.Reject("invalid_self_id")
    }

    val devicesArray = raw.opt("devices") as? JSONArray
    if (devicesArray == null || devicesArray.length() == 0 || devicesArray.length() > PresenceProtocol.MAX_DEVICES_PER_LIST) {
      return PresenceParseResult.Reject("invalid_devices_list")
    }

    val seenIds = LinkedHashSet<String>(devicesArray.length())
    val devices = ArrayList<PresenceDeviceRow>(devicesArray.length())

    for (i in 0 until devicesArray.length()) {
      val entry = devicesArray.opt(i) as? JSONObject
        ?: return PresenceParseResult.Reject("invalid_device_row")
      if (!hasExactKeys(entry, DEVICE_ROW_KEYS)) {
        return PresenceParseResult.Reject("invalid_device_row")
      }
      val id = entry.opt("id") as? String
      if (id == null || !isPresenceOpaqueId(id)) {
        return PresenceParseResult.Reject("invalid_device_id")
      }
      if (!seenIds.add(id)) {
        return PresenceParseResult.Reject("duplicate_device_id")
      }
      val name = entry.opt("name") as? String
      if (name == null || !isValidDeviceName(name)) {
        return PresenceParseResult.Reject("invalid_device_name")
      }
      val kind = PresenceDeviceKind.fromWire(entry.opt("kind") as? String)
        ?: return PresenceParseResult.Reject("invalid_device_kind")
      val state = PresenceDeviceState.fromWire(entry.opt("state") as? String)
        ?: return PresenceParseResult.Reject("invalid_device_state")

      devices.add(PresenceDeviceRow(id = id, name = name, kind = kind, state = state))
    }

    if (selfId !in seenIds) {
      return PresenceParseResult.Reject("self_id_not_unique_in_devices")
    }

    return PresenceParseResult.Apply(
      PresenceDevicesPayload(
        v = PresenceProtocol.PROTOCOL_VERSION,
        rev = rev,
        selfId = selfId,
        devices = devices,
      ),
    )
  }

  internal fun isPresenceOpaqueId(value: String): Boolean =
    value.length in 1..PresenceProtocol.MAX_OPAQUE_ID_LENGTH && SAFE_OPAQUE_ID.matches(value)

  internal fun isValidDeviceName(value: String): Boolean {
    if (value.isEmpty() || value.length > PresenceProtocol.MAX_DEVICE_NAME_LENGTH) return false
    var hasNonWhitespace = false
    for (ch in value) {
      val code = ch.code
      if (code in 0x0000..0x001F || code in 0x007F..0x009F) return false
      if (!ch.isWhitespace() && !Character.isSpaceChar(ch) && ch != '\uFEFF') {
        hasNonWhitespace = true
      }
    }
    return hasNonWhitespace
  }

  private fun parsePositiveSafeInt(value: Any?): Long? = when (value) {
    is Int -> if (value >= 1) value.toLong() else null
    is Long -> if (value in 1L..PresenceProtocol.MAX_SAFE_INTEGER) value else null
    else -> null
  }

  private fun hasExactKeys(record: JSONObject, allowed: Set<String>): Boolean {
    if (record.length() != allowed.size) return false
    val keys = record.keys()
    while (keys.hasNext()) {
      if (keys.next() !in allowed) return false
    }
    return true
  }
}

/**
 * Tracks the active `presence:devices` snapshot for one event socket.
 * Call [reset] on disconnect, reconnect, or console switch so stale `rev` and rows are discarded immediately.
 */
internal class PresenceDeviceListTracker {
  var current: PresenceDevicesPayload? = null
    private set

  var lastRev: Long = 0L
    private set

  /** True only after at least one valid `presence:devices` frame on the current socket. */
  val supported: Boolean
    get() = current != null

  fun applyData(rawData: Any?): PresenceParseResult<PresenceDevicesPayload> {
    val result = PresenceDevicesParser.parsePayload(rawData, lastRev)
    if (result is PresenceParseResult.Apply) {
      current = result.data
      lastRev = result.data.rev
    }
    return result
  }

  fun applyFrame(rawFrame: Any?): PresenceParseResult<PresenceDevicesPayload> {
    val result = PresenceDevicesParser.parseFrame(rawFrame, lastRev)
    if (result is PresenceParseResult.Apply) {
      current = result.data
      lastRev = result.data.rev
    }
    return result
  }

  fun applyFrameJson(rawJson: String): PresenceParseResult<PresenceDevicesPayload> {
    val result = PresenceDevicesParser.parseFrameJson(rawJson, lastRev)
    if (result is PresenceParseResult.Apply) {
      current = result.data
      lastRev = result.data.rev
    }
    return result
  }

  fun reset() {
    current = null
    lastRev = 0L
  }
}
