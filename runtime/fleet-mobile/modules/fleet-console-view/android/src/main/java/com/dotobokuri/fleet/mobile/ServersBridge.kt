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
  private val ID_PATTERN = Regex("[A-Za-z0-9-]{1,64}")

  fun validId(id: String): Boolean = ID_PATTERN.matches(id)

  fun lettersFor(label: String): String {
    val trimmed = label.trim()
    if (trimmed.isEmpty()) return "?"
    return String(Character.toChars(trimmed.codePointAt(0))).uppercase()
  }

  /** Stable FNV-1a tone mapping over remote origin; emits only one of the 8 color names. */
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

  /**
   * Serialize a `fleet-mobile-link-result` payload (spec §4.2).
   * Security boundary: raw link, pairing token, origin, host, port, and fingerprint NEVER enter.
   */
  fun serializeLinkResult(event: LinkResultEvent): String {
    val json = JSONObject()
      .put("v", 1)
      .put("ok", event.ok)
      .put("seq", event.seq)
    if (event.ok) {
      json.put("id", requireNotNull(event.id) { "link_result_missing_id" })
    } else {
      json.put("reason", requireNotNull(event.reason) { "link_result_missing_reason" })
      event.retryAfterSeconds?.takeIf { it >= 0 }?.let { json.put("retryAfterSeconds", it) }
    }
    return json.toString()
  }

  /** Dispatch `fleet-mobile-link-result` CustomEvent with top-frame & exact origin guard (spec §4.2). */
  fun linkResultScript(origin: String, event: LinkResultEvent): String {
    val originLiteral = JSONObject.quote(origin)
    val detailLiteral = JSONObject.quote(serializeLinkResult(event))
    return "(() => { if (window !== window.top || location.origin !== $originLiteral) return; " +
      "const d = Object.freeze(JSON.parse($detailLiteral)); " +
      "window.dispatchEvent(new CustomEvent(\"fleet-mobile-link-result\", { detail: d })); })();"
  }
}

internal data class LinkResultEvent(
  val seq: Long,
  val ok: Boolean,
  val id: String? = null,
  val reason: String? = null,
  val retryAfterSeconds: Int? = null,
)

/**
 * Buffers up to [MAX_BUFFERED] (4) OS deep-link results before the embedded document sends `ready`
 * (including cold-start links that waited in [PendingLinkQueue]), flushes them in `seq` order on
 * `ready`, dispatches post-`ready` results immediately, assigns monotonically increasing `seq`
 * numbers so identical consecutive failures stay distinct, and clears buffered state on view detach
 * (spec §4.2). On overflow, drops the oldest failure first so an earlier success is never lost
 * before `paired()` can run.
 */
internal class LinkResultBuffer(
  val maxBuffered: Int = MAX_BUFFERED,
) {
  private var nextSeq: Long = 0L
  private var documentReady: Boolean = false
  private val pending = ArrayList<LinkResultEvent>(maxBuffered + 1)

  @Synchronized
  fun record(outcome: AppGateway.AddServerOutcome): LinkResultEvent? {
    nextSeq += 1L
    val event = when (outcome) {
      is AppGateway.AddServerOutcome.Success -> LinkResultEvent(
        seq = nextSeq,
        ok = true,
        id = outcome.id,
      )
      is AppGateway.AddServerOutcome.Failure -> LinkResultEvent(
        seq = nextSeq,
        ok = false,
        reason = outcome.reason,
        retryAfterSeconds = outcome.retryAfterSeconds,
      )
    }
    if (documentReady) return event
    pending.add(event)
    if (pending.size > maxBuffered) {
      val oldestFailureIdx = pending.indexOfFirst { !it.ok }
      pending.removeAt(if (oldestFailureIdx >= 0) oldestFailureIdx else 0)
    }
    return null
  }

  @Synchronized
  fun onDocumentReady(): List<LinkResultEvent> {
    documentReady = true
    if (pending.isEmpty()) return emptyList()
    val flushed = pending.toList()
    pending.clear()
    return flushed
  }

  @Synchronized
  fun onDocumentReloading() {
    documentReady = false
  }

  @Synchronized
  fun onDetached() {
    documentReady = false
    pending.clear()
  }

  @Synchronized
  internal fun pendingCountForTest(): Int = pending.size

  companion object {
    const val MAX_BUFFERED = 4
  }
}
