package com.dotobokuri.fleet.mobile

import org.json.JSONArray
import org.json.JSONObject

/**
 * Serializes `window.__fleetMobileServers` and `fleet-mobile-call` scripts (mobile-internal-spec v1 §4.2–§4.3).
 *
 * Security boundary: ONLY opaque `id`, `label`, `letters` (first uppercase codepoint),
 * `tone` (one of the 8 color names from FNV-1a over remote origin), and coarse `state`
 * (`ready` | `unpaired` | `closed`) leave native. Origin, host, port, hash inputs, intermediate
 * hash values, fingerprints, cookies, and tokens NEVER enter the document or logs.
 */
internal object ServersBridge {
  const val MAX_FRAME_BYTES = 65_536
  private val TONES = listOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")

  fun lettersFor(label: String): String {
    val trimmed = label.trim()
    if (trimmed.isEmpty()) return "?"
    return String(Character.toChars(trimmed.codePointAt(0))).uppercase()
  }

  /** Exact same FNV-1a tone mapping as `ConsolePresentation.of` / `shell/palette.ts`; emits only one of the 8 color names. */
  fun toneFor(origin: String): String {
    var hash = 0x811c9dc5.toInt()
    for (unit in origin) {
      hash = hash xor unit.code
      hash *= 0x01000193
    }
    return TONES[(hash.toLong() and 0xffffffffL).rem(TONES.size).toInt()]
  }

  fun stateFor(target: PersistedTarget, hasPairingCookie: Boolean): String = when {
    target.closed -> "closed"
    hasPairingCookie -> "ready"
    else -> "unpaired"
  }

  fun serialize(
    targets: List<PersistedTarget>,
    preferredId: String?,
    hasPairingCookie: (PersistedTarget) -> Boolean,
  ): String {
    val arr = JSONArray()
    val effectivePreferred = preferredId?.takeIf { id -> targets.any { it.id == id } }
    for (target in targets) {
      val entry = JSONObject()
        .put("id", target.id)
        .put("label", target.label)
        .put("letters", lettersFor(target.label))
        .put("tone", toneFor(target.origin))
        .put("state", stateFor(target, hasPairingCookie(target)))
      arr.put(entry)
    }
    val frame = JSONObject()
      .put("v", 1)
      .put("preferred", effectivePreferred ?: JSONObject.NULL)
      .put("servers", arr)
    // Trim from tail only if over the 65,536-byte frame budget.
    while (frame.toString().toByteArray(Charsets.UTF_8).size > MAX_FRAME_BYTES && arr.length() > 0) {
      arr.remove(arr.length() - 1)
    }
    return frame.toString()
  }

  fun script(origin: String, serializedJson: String): String {
    val originLiteral = JSONObject.quote(origin)
    val payloadLiteral = JSONObject.quote(serializedJson)
    return "(() => { if (window !== window.top || location.origin !== $originLiteral) return; " +
      "const freeze = x => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); } return x; }; " +
      "const v = freeze(JSON.parse($payloadLiteral)); " +
      "Object.defineProperty(window, \"__fleetMobileServers\", { value: v, configurable: true, enumerable: false, writable: false }); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-servers\", { detail: v })); })();"
  }

  /** Dispatch `fleet-mobile-call` with `{request}` only (spec §4.3 — link NEVER enters the event). */
  fun callReadyScript(origin: String, requestId: String): String {
    val originLiteral = JSONObject.quote(origin)
    val detailLiteral = JSONObject.quote(JSONObject().put("request", requestId).toString())
    return "(() => { if (window !== window.top || location.origin !== $originLiteral) return; " +
      "const d = Object.freeze(JSON.parse($detailLiteral)); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-call\", { detail: d })); })();"
  }

  /** Dispatch `fleet-mobile-lifecycle` (`"resume"` | `"online"`) to wake shared connections (spec §5.1). */
  fun lifecycleScript(origin: String, type: String): String {
    require(type == "resume" || type == "online") { "invalid_lifecycle_type" }
    val originLiteral = JSONObject.quote(origin)
    val detailLiteral = JSONObject.quote(JSONObject().put("type", type).toString())
    return "(() => { if (window !== window.top || location.origin !== $originLiteral) return; " +
      "const d = Object.freeze(JSON.parse($detailLiteral)); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-lifecycle\", { detail: d })); })();"
  }
}
