package com.dotobokuri.fleet.mobile

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.security.SecureRandom
import java.util.UUID

internal data class LoopbackIdentity(val host: String, val port: Int) {
  val authority: String get() = "$host:$port"
  val origin: String get() = "https://$authority"

  companion object {
    val PLACEHOLDER = LoopbackIdentity("127.0.0.2", 1)

    fun create(random: SecureRandom = SecureRandom()): LoopbackIdentity {
      val bytes = ByteArray(3).also(random::nextBytes)
      val host = "127.${1 + (bytes[0].toInt() and 0xff) % 254}.${1 + (bytes[1].toInt() and 0xff) % 254}.${1 + (bytes[2].toInt() and 0xff) % 254}"
      val port = ServerSocket(0, 1, InetAddress.getByName(host)).use { it.localPort }
      return LoopbackIdentity(host, port)
    }

    fun isValid(host: String?, port: Int): Boolean =
      host != null &&
        host.matches(Regex("^127(?:\\.(?:0|[1-9]\\d?|1\\d\\d|2[0-4]\\d|25[0-5])){3}$")) &&
        host != "127.0.0.1" &&
        port in 1..65535
  }
}

internal data class LegacyOrigin(
  val id: String,
  val localHost: String,
  val localPort: Int,
) {
  val origin: String get() = "https://$localHost:$localPort"
}

/**
 * Durable saved-console deck (`targets-v4`, mobile-internal-spec v1 §6).
 *
 * Stores app-wide local gateway origin, one-time migration `preferred` hint, saved remote targets
 * (never credentials — pairing/session cookies stay in CookieManager under the remote origin),
 * per-target `closed` state (persisted across restarts), and transient `legacyOrigins` for
 * one-shot Android WebView screen-memory migration.
 */
internal class TargetStore(
  context: Context,
  private val logSink: (String) -> Unit = ::defaultLogSink,
) {
  private val preferences = context.applicationContext.getSharedPreferences("fleet-mobile-target", Context.MODE_PRIVATE)
  private var loggedV4Unreadable = false
  private var loggedLegacyUnreadable = false
  private var loggedLegacyPartial = false

  fun appOrigin(): LoopbackIdentity? = state().appOrigin

  fun saveAppOrigin(identity: LoopbackIdentity): Boolean = synchronized(preferences) {
    if (!LoopbackIdentity.isValid(identity.host, identity.port)) return false
    val current = state()
    write(current.copy(appOrigin = identity))
  }

  /** One-time hint from legacy `active` target; never overwritten by new server operations. */
  fun preferred(): String? = state().preferred

  fun list(): List<PersistedTarget> = state().targets

  fun findById(id: String): PersistedTarget? = state().targets.firstOrNull { it.id == id }

  fun find(origin: String): PersistedTarget? = state().targets.firstOrNull { it.origin == origin }

  fun legacyOriginsForMigration(): List<LegacyOrigin> = state().let { current ->
    if (current.screenMemoryMigrated) emptyList() else current.legacyOrigins
  }

  fun isScreenMemoryMigrated(): Boolean = state().screenMemoryMigrated

  fun markScreenMemoryMigrated(): Boolean = synchronized(preferences) {
    val current = state()
    if (current.screenMemoryMigrated && current.legacyOrigins.isEmpty()) return true
    write(current.copy(legacyOrigins = emptyList(), screenMemoryMigrated = true))
  }

  /**
   * Add or re-pair a remote server (spec §4.3, §5.1, §6).
   * Keyed by remote origin: re-pairing preserves existing opaque `id` and user-chosen `renamed` label,
   * clears `closed = false`, and does not alter `preferred`.
   */
  fun upsertServer(target: PersistedTarget): PersistedTarget? = synchronized(preferences) {
    if (!isValidTarget(target)) return null
    val current = state()
    val index = current.targets.indexOfFirst { it.origin == target.origin }
    val next = current.targets.toMutableList()
    val stored = if (index >= 0) {
      val existing = next[index]
      target.copy(
        id = existing.id,
        label = if (existing.renamed) existing.label else target.label,
        renamed = existing.renamed,
        closed = false,
      ).also { next[index] = it }
    } else {
      val uniqueId = if (ServersBridge.validId(target.id) && current.targets.none { it.id == target.id }) {
        target.id
      } else {
        UUID.randomUUID().toString()
      }
      target.copy(id = uniqueId, closed = false).also { next.add(it) }
    }
    if (write(current.copy(targets = next))) stored else null
  }

  /** Rename by opaque id (spec §4.3). Trimmed, non-blank, at most 48 UTF-16 units. */
  fun renameById(id: String, label: String): PersistedTarget? = synchronized(preferences) {
    val name = cleanLabel(label) ?: return null
    val current = state()
    val index = current.targets.indexOfFirst { it.id == id }
    if (index < 0) return null
    val next = current.targets.toMutableList()
    val renamed = next[index].copy(label = name, renamed = true)
    next[index] = renamed
    if (write(current.copy(targets = next))) renamed else null
  }

  /** Forget by opaque id (spec §4.3). Returns removed target or null if absent. */
  fun removeById(id: String): PersistedTarget? = synchronized(preferences) {
    val current = state()
    val removed = current.targets.firstOrNull { it.id == id } ?: return null
    val remaining = current.targets.filterNot { it.id == id }
    val nextPreferred = current.preferred.takeIf { it != id }
    val nextLegacyActive = current.legacyActiveOrigin.takeIf { it != removed.origin }
    val nextLegacyOrigins = current.legacyOrigins.filterNot { it.id == id }
    val next = current.copy(
      preferred = nextPreferred,
      legacyActiveOrigin = nextLegacyActive,
      targets = remaining,
      legacyOrigins = nextLegacyOrigins,
    )
    if (write(next)) removed else null
  }

  /** Persist `closed` flag synchronously across restarts (spec §5.1). */
  fun setClosed(id: String, closed: Boolean): PersistedTarget? = synchronized(preferences) {
    val current = state()
    val index = current.targets.indexOfFirst { it.id == id }
    if (index < 0) return null
    val existing = current.targets[index]
    if (existing.closed == closed) return existing
    val next = current.targets.toMutableList()
    val updated = existing.copy(closed = closed)
    next[index] = updated
    if (write(current.copy(targets = next))) updated else null
  }

  // --- Legacy APIs kept compiling until Mission 4 removes the old path ---

  fun active(): PersistedTarget? = state().let { current ->
    current.legacyActiveOrigin?.let { origin -> current.targets.firstOrNull { it.origin == origin } }
      ?: current.preferred?.let { id -> current.targets.firstOrNull { it.id == id } }
  }

  fun upsert(target: PersistedTarget): Boolean = synchronized(preferences) {
    if (!isValidTarget(target)) return false
    val current = state()
    val index = current.targets.indexOfFirst { it.origin == target.origin }
    val next = current.targets.toMutableList()
    val stored = if (index >= 0) {
      val existing = next[index]
      target.copy(
        id = existing.id,
        label = if (existing.renamed) existing.label else target.label,
        renamed = existing.renamed,
        closed = false,
      ).also { next[index] = it }
    } else {
      val uniqueId = if (ServersBridge.validId(target.id) && current.targets.none { it.id == target.id }) {
        target.id
      } else {
        UUID.randomUUID().toString()
      }
      target.copy(id = uniqueId, closed = false).also { next.add(it) }
    }
    write(current.copy(legacyActiveOrigin = stored.origin, targets = next))
  }

  fun rename(origin: String, label: String): PersistedTarget? = synchronized(preferences) {
    val found = find(origin) ?: return null
    renameById(found.id, label)
  }

  fun remove(origin: String): Boolean = synchronized(preferences) {
    val found = find(origin) ?: return false
    removeById(found.id) != null
  }

  fun identityFor(candidate: AccessTarget, live: PersistedTarget?, hasLiveGateway: Boolean): LoopbackIdentity {
    val stored = find(candidate.origin)
    val occupied = hasLiveGateway && live != null && stored != null && live.loopback == stored.loopback
    return selectIdentity(candidate, stored, occupied) { LoopbackIdentity.create() }
  }

  fun resumeIdentity(
    stored: PersistedTarget,
    live: PersistedTarget?,
    hasLiveGateway: Boolean,
    fresh: () -> LoopbackIdentity = { LoopbackIdentity.create() },
  ): LoopbackIdentity =
    if (hasLiveGateway && live != null && live.loopback == stored.loopback) fresh() else stored.loopback

  // --- Internal state & idempotent v3/v2 -> v4 migration ---

  private data class State(
    val appOrigin: LoopbackIdentity?,
    val preferred: String?,
    val targets: List<PersistedTarget>,
    val legacyOrigins: List<LegacyOrigin>,
    val screenMemoryMigrated: Boolean,
    /** Retained transiently only for legacy `active()` callers before Mission 4. */
    val legacyActiveOrigin: String? = null,
  )

  private data class ParsedLegacy(
    val state: State,
    val migratedCount: Int,
    val totalCount: Int,
  ) {
    val allMigrated: Boolean get() = migratedCount == totalCount
  }

  private fun state(): State = synchronized(preferences) {
    migrateIfNeeded()
    val raw = preferences.getString(KEY_V4, null) ?: return State(null, null, emptyList(), emptyList(), screenMemoryMigrated = true)
    val parsed = parseV4(raw, allowRewrite = true)
    if (parsed == null) {
      if (!loggedV4Unreadable) {
        loggedV4Unreadable = true
        logSink("gw store v4_unreadable")
      }
      return State(null, null, emptyList(), emptyList(), screenMemoryMigrated = true)
    }
    parsed
  }

  private fun migrateIfNeeded() {
    val rawV4 = preferences.getString(KEY_V4, null)
    val rawV3 = preferences.getString(KEY_V3, null)
    val rawV2 = preferences.getString(KEY_V2, null)

    if (rawV4 != null) {
      // Spec §6 (추가 8): when targets-v4 already exists and is readable, clean up a leftover legacy
      // key ONLY if every entry inside that legacy key is readable; keep unreadable/partial keys.
      if ((rawV3 != null || rawV2 != null) && parseV4(rawV4, allowRewrite = false) != null) {
        val editor = preferences.edit()
        var dirty = false
        if (rawV3 != null) {
          val parsedV3 = parseLegacyV3(rawV3)
          if (parsedV3 != null && parsedV3.allMigrated) {
            editor.remove(KEY_V3)
            dirty = true
          }
        }
        if (rawV2 != null) {
          val parsedV2 = parseLegacyV2(rawV2)
          if (parsedV2 != null && parsedV2.allMigrated) {
            editor.remove(KEY_V2)
            dirty = true
          }
        }
        if (dirty) editor.commit()
      }
      return
    }

    if (rawV3 == null && rawV2 == null) return

    if (rawV3 != null) {
      val parsedV3 = parseLegacyV3(rawV3)
      if (parsedV3 != null) {
        if (write(parsedV3.state)) {
          if (parsedV3.allMigrated) {
            preferences.edit().remove(KEY_V3).commit()
          } else if (!loggedLegacyPartial) {
            loggedLegacyPartial = true
            logSink("gw store legacy_partial ${parsedV3.migratedCount}/${parsedV3.totalCount}")
          }
        }
        return
      }
      if (!loggedLegacyUnreadable) {
        loggedLegacyUnreadable = true
        logSink("gw store legacy_unreadable")
      }
      // Unreadable targets-v3: preserve KEY_V3 untouched and fall through to try target-v2 if present.
    }

    if (rawV2 != null) {
      val parsedV2 = parseLegacyV2(rawV2)
      if (parsedV2 != null) {
        if (write(parsedV2.state) && parsedV2.allMigrated) {
          preferences.edit().remove(KEY_V2).commit()
        }
        return
      }
      if (!loggedLegacyUnreadable) {
        loggedLegacyUnreadable = true
        logSink("gw store legacy_unreadable")
      }
      // Unreadable target-v2: preserve KEY_V2 untouched without writing empty targets-v4.
    }
  }

  private fun parseLegacyV3(raw: String): ParsedLegacy? {
    val root = try { JSONObject(raw) } catch (_: Exception) { return null }
    val array = root.optJSONArray("targets") ?: return null
    val totalCount = array.length()
    val entries = mutableListOf<PersistedTarget>()
    val legacyOrigins = mutableListOf<LegacyOrigin>()
    var migratedCount = 0
    for (index in 0 until totalCount) {
      val record = array.optJSONObject(index) ?: continue
      val parsed = parseTargetRecord(record, allowMissingLoopback = true) ?: continue
      // Spec §6 end: duplicate-origin entries count as migrated because that origin is already preserved;
      // only unreadable entries cause partial migration and retain `targets-v3`.
      migratedCount += 1
      if (entries.any { it.origin == parsed.target.origin }) continue
      val uniqueId = if (entries.any { it.id == parsed.target.id }) UUID.randomUUID().toString() else parsed.target.id
      val target = parsed.target.copy(id = uniqueId, closed = false)
      entries.add(target)
      parsed.legacyOrigin?.let { legacyOrigins.add(it.copy(id = uniqueId)) }
    }
    val activeOrigin = root.optString("active").takeIf { it.isNotEmpty() }
    val preferredId = activeOrigin?.let { origin -> entries.firstOrNull { it.origin == origin }?.id }
    val state = State(
      appOrigin = null,
      preferred = preferredId,
      targets = entries,
      legacyOrigins = legacyOrigins,
      screenMemoryMigrated = legacyOrigins.isEmpty(),
      legacyActiveOrigin = activeOrigin?.takeIf { origin -> entries.any { it.origin == origin } },
    )
    return ParsedLegacy(state = state, migratedCount = migratedCount, totalCount = totalCount)
  }

  private fun parseLegacyV2(raw: String): ParsedLegacy? {
    val record = try { JSONObject(raw) } catch (_: Exception) { return null }
    val parsed = parseTargetRecord(record, allowMissingLoopback = true) ?: return null
    val target = parsed.target.copy(closed = false)
    val legacyOrigins = listOfNotNull(parsed.legacyOrigin?.copy(id = target.id))
    val state = State(
      appOrigin = null,
      preferred = target.id,
      targets = listOf(target),
      legacyOrigins = legacyOrigins,
      screenMemoryMigrated = legacyOrigins.isEmpty(),
      legacyActiveOrigin = target.origin,
    )
    return ParsedLegacy(state = state, migratedCount = 1, totalCount = 1)
  }

  private fun parseV4(raw: String, allowRewrite: Boolean): State? = try {
    readV4(JSONObject(raw), allowRewrite = allowRewrite)
  } catch (_: Exception) {
    null
  }

  private fun readV4(root: JSONObject, allowRewrite: Boolean = true): State? {
    val array = root.opt("targets") as? JSONArray ?: return null
    val appObj = root.optJSONObject("app")
    val appHost = appObj?.optString("localHost")?.takeIf { it.isNotEmpty() }
    val appPort = appObj?.optInt("localPort", 0) ?: 0
    val appOrigin = if (LoopbackIdentity.isValid(appHost, appPort)) LoopbackIdentity(appHost!!, appPort) else null

    val entries = mutableListOf<PersistedTarget>()
    var needsRewrite = false
    for (index in 0 until array.length()) {
      val record = array.optJSONObject(index) ?: continue
      val parsed = parseTargetRecord(record, allowMissingLoopback = true) ?: continue
      if (entries.any { it.origin == parsed.target.origin }) continue
      var target = parsed.target
      if (entries.any { it.id == target.id }) {
        target = target.copy(id = UUID.randomUUID().toString())
        needsRewrite = true
      }
      if (record.opt("id") != target.id) needsRewrite = true
      entries.add(target)
    }

    val preferredRaw = root.opt("preferred") as? String
    val preferred = preferredRaw?.takeIf { id -> entries.any { it.id == id } }
    val legacyActiveRaw = root.opt("legacyActive") as? String
    val legacyActive = legacyActiveRaw?.takeIf { origin -> entries.any { it.origin == origin } }

    val legacyOrigins = mutableListOf<LegacyOrigin>()
    val legacyArr = root.optJSONArray("legacyOrigins")
    if (legacyArr != null) {
      for (i in 0 until legacyArr.length()) {
        val item = legacyArr.optJSONObject(i) ?: continue
        val id = item.optString("id")
        val h = item.optString("localHost")
        val p = item.optInt("localPort", 0)
        if (entries.any { it.id == id } && LoopbackIdentity.isValid(h, p)) {
          legacyOrigins.add(LegacyOrigin(id, h, p))
        }
      }
    }
    val migratedFlag = root.optBoolean("screenMemoryMigrated", legacyOrigins.isEmpty())

    return State(
      appOrigin = appOrigin,
      preferred = preferred,
      targets = entries,
      legacyOrigins = if (migratedFlag) emptyList() else legacyOrigins,
      screenMemoryMigrated = migratedFlag,
      legacyActiveOrigin = legacyActive,
    ).also { if (allowRewrite && needsRewrite) write(it) }
  }

  private data class ParsedRecord(val target: PersistedTarget, val legacyOrigin: LegacyOrigin?)

  private fun parseTargetRecord(record: JSONObject, allowMissingLoopback: Boolean): ParsedRecord? {
    val origin = record.opt("origin") as? String ?: return null
    val hostname = record.opt("hostname") as? String ?: return null
    val port = (record.opt("port") as? Number)?.toInt() ?: return null
    val label = record.opt("label") as? String ?: return null
    val fingerprint = record.opt("fingerprint") as? String ?: return null
    val id = (record.opt("id") as? String)?.takeIf(ServersBridge::validId) ?: UUID.randomUUID().toString()
    val renamed = record.optBoolean("renamed", false)
    val closed = record.optBoolean("closed", false)

    val localHost = record.opt("localHost") as? String
    val localPort = (record.opt("localPort") as? Number)?.toInt() ?: 0
    val hasValidLoopback = LoopbackIdentity.isValid(localHost, localPort)
    if (!hasValidLoopback && !allowMissingLoopback) return null
    val loopback = if (hasValidLoopback) LoopbackIdentity(localHost!!, localPort) else LoopbackIdentity.PLACEHOLDER

    val target = PersistedTarget(
      origin = origin,
      hostname = hostname,
      port = port,
      label = label,
      fingerprint = fingerprint,
      loopback = loopback,
      id = id,
      renamed = renamed,
      closed = closed,
    )
    if (!isValidTarget(target)) return null
    val legacyOrigin = if (hasValidLoopback) LegacyOrigin(id, localHost!!, localPort) else null
    return ParsedRecord(target, legacyOrigin)
  }

  private fun write(state: State): Boolean {
    val targets = JSONArray()
    state.targets.forEach { target ->
      targets.put(
        JSONObject()
          .put("id", target.id)
          .put("origin", target.origin)
          .put("hostname", target.hostname)
          .put("port", target.port)
          .put("label", target.label)
          .put("fingerprint", target.fingerprint)
          .apply {
            if (target.renamed) put("renamed", true)
            if (target.closed) put("closed", true)
          },
      )
    }
    val value = JSONObject()
      .put("targets", targets)
      .put("screenMemoryMigrated", state.screenMemoryMigrated)
    state.appOrigin?.let { app ->
      value.put("app", JSONObject().put("localHost", app.host).put("localPort", app.port))
    }
    value.put("preferred", state.preferred ?: JSONObject.NULL)
    state.legacyActiveOrigin?.let { value.put("legacyActive", it) }
    if (!state.screenMemoryMigrated && state.legacyOrigins.isNotEmpty()) {
      val arr = JSONArray()
      state.legacyOrigins.forEach { lo ->
        arr.put(JSONObject().put("id", lo.id).put("localHost", lo.localHost).put("localPort", lo.localPort))
      }
      value.put("legacyOrigins", arr)
    }
    val editor = preferences.edit()
    // Spec §6 (추가 8): before overwriting an unreadable targets-v4 for the first time,
    // preserve the raw unreadable value once under targets-v4.unreadable (never overwrite existing backup).
    val existingRawV4 = preferences.getString(KEY_V4, null)
    if (existingRawV4 != null && parseV4(existingRawV4, allowRewrite = false) == null) {
      if (preferences.getString(KEY_V4_UNREADABLE, null) == null) {
        editor.putString(KEY_V4_UNREADABLE, existingRawV4)
      }
    }
    val committed = editor.putString(KEY_V4, value.toString()).commit()
    if (committed) {
      loggedV4Unreadable = false
    }
    return committed
  }

  private fun isValidTarget(target: PersistedTarget): Boolean {
    val uri = try { URI(target.origin) } catch (_: Exception) { return false }
    val port = if (uri.port == -1) 443 else uri.port
    return uri.scheme == "https" && uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null &&
      (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") &&
      uri.host?.unbracketHost().equals(target.hostname, ignoreCase = true) && port == target.port &&
      target.port in 1..65535 && target.fingerprint.matches(Regex("^[0-9A-F]{64}$")) &&
      target.label.isNotBlank() && target.label.length <= 48 &&
      ServersBridge.validId(target.id)
  }

  companion object {
    internal const val KEY_V4 = "targets-v4"
    internal const val KEY_V4_UNREADABLE = "targets-v4.unreadable"
    internal const val KEY_V3 = "targets-v3"
    internal const val KEY_V2 = "target-v2"

    private fun defaultLogSink(line: String) {
      try {
        Log.i(AppGateway.LOG_TAG, line)
      } catch (_: Throwable) {
      }
    }

    /** A storable name after trimming, or null when it is blank or longer than 48 UTF-16 units. */
    internal fun cleanLabel(label: String): String? = AccessLink.cleanLabel(label).takeIf { it.isNotEmpty() && it.length <= 48 }

    internal fun selectIdentity(
      candidate: AccessTarget,
      active: PersistedTarget?,
      hasLiveActive: Boolean,
      fresh: () -> LoopbackIdentity,
    ): LoopbackIdentity {
      val sameTarget = active != null && active.origin == candidate.origin && active.fingerprint == candidate.fingerprint
      return if (sameTarget && !hasLiveActive) active.loopback else fresh()
    }
  }
}
