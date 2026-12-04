package com.dotobokuri.fleet.mobile

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.TreeMap

/**
 * Native device key-value storage for `shell.storage` (mobile-internal-spec v1.1 §4.1–§4.2).
 *
 * Persisted atomically in a single app-private file (`<filesDir>/fleet-mobile-device-storage.json`)
 * rather than SharedPreferences so multi-MiB screen memory writes stay fast, durable, and crash-safe.
 * Enforces strict key shape (1..256 chars, no control characters), per-value cap (512 KiB UTF-8),
 * and total store cap (4 MiB UTF-8). On cap rejection, drops the write and logs ONLY the key name.
 */
internal class DeviceStorageStore(private val file: File) {
  constructor(context: Context) : this(File(context.applicationContext.filesDir, FILE_NAME))

  private val lock = Any()
  private var loaded = false
  private var version = 0L
  private val entries = TreeMap<String, String>()

  fun version(): Long = synchronized(lock) { version }

  fun snapshot(): Map<String, String> = synchronized(lock) {
    ensureLoaded()
    TreeMap(entries)
  }

  fun get(key: String): String? = synchronized(lock) {
    if (!isValidKey(key)) return null
    ensureLoaded()
    entries[key]
  }

  fun totalBytes(): Long = synchronized(lock) {
    ensureLoaded()
    totalBytesLocked()
  }

  /**
   * Set or remove a key atomically. Returns `true` when applied, `false` when rejected by
   * key validation, size caps, or disk write failure.
   */
  fun set(key: String, value: String?): Boolean = synchronized(lock) {
    if (!isValidKey(key)) return false
    ensureLoaded()
    if (value == null) {
      if (!entries.containsKey(key)) return true
      val previous = entries.remove(key)
      if (!persistLocked()) {
        if (previous != null) entries[key] = previous
        return false
      }
      version += 1L
      return true
    }
    val valueBytes = utf8Length(value)
    if (valueBytes > MAX_VALUE_BYTES) {
      safeLogCapExceeded(key)
      return false
    }
    val existing = entries[key]
    if (existing == value) return true
    val existingBytes = if (existing != null) entryBytes(key, existing) else 0L
    val nextTotal = totalBytesLocked() - existingBytes + entryBytes(key, value)
    if (nextTotal > MAX_TOTAL_BYTES) {
      safeLogCapExceeded(key)
      return false
    }
    entries[key] = value
    if (!persistLocked()) {
      if (existing != null) entries[key] = existing else entries.remove(key)
      return false
    }
    version += 1L
    true
  }

  /** Write only when the key does not already exist (spec §6 legacy active-target copy rule). */
  fun setIfAbsent(key: String, value: String): Boolean = synchronized(lock) {
    if (!isValidKey(key)) return false
    ensureLoaded()
    if (entries.containsKey(key)) return false
    set(key, value)
  }

  /** Remove all keys starting with [prefix] (e.g. `c:<id>:` on forget). Returns count removed. */
  fun removeByPrefix(prefix: String): Int = synchronized(lock) {
    if (prefix.isEmpty()) return 0
    ensureLoaded()
    val removed = entries.entries.filter { it.key.startsWith(prefix) }.associate { it.key to it.value }
    if (removed.isEmpty()) return 0
    removed.keys.forEach { entries.remove(it) }
    if (!persistLocked()) {
      entries.putAll(removed)
      return 0
    }
    version += 1L
    removed.size
  }

  /** Build the document-start script that installs `window.__fleetMobileStorage` (spec §4.2). */
  fun script(origin: String): String = scriptWithVersion(origin).second

  /** Snapshot under lock, then serialize outside the lock so concurrent reads/writes stay unblocked. */
  fun scriptWithVersion(origin: String): Pair<Long, String> {
    val (ver, snap) = synchronized(lock) {
      ensureLoaded()
      version to TreeMap(entries)
    }
    return ver to buildScript(origin, snap)
  }

  private fun ensureLoaded() {
    if (loaded) return
    loaded = true
    entries.clear()
    if (!file.exists()) return
    try {
      val text = file.readText(Charsets.UTF_8)
      val root = JSONObject(text)
      val values = root.optJSONObject("values") ?: return
      var runningTotal = 0L
      val keys = values.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        val v = values.opt(k) as? String ?: continue
        if (!isValidKey(k)) continue
        val vBytes = utf8Length(v)
        if (vBytes > MAX_VALUE_BYTES) continue
        val size = entryBytes(k, v)
        if (runningTotal + size > MAX_TOTAL_BYTES) continue
        entries[k] = v
        runningTotal += size
      }
    } catch (_: Exception) {
      // Corrupt file starts clean rather than crashing boot.
      entries.clear()
    }
  }

  private fun persistLocked(): Boolean {
    val parent = file.parentFile
    if (parent != null && !parent.exists() && !parent.mkdirs()) return false
    val valuesObj = JSONObject()
    for ((k, v) in entries) valuesObj.put(k, v)
    val bytes = JSONObject().put("v", 1).put("values", valuesObj).toString().toByteArray(Charsets.UTF_8)
    val tmp = File(file.parentFile, "${file.name}.tmp")
    return try {
      FileOutputStream(tmp).use { out ->
        out.write(bytes)
        out.flush()
        out.fd.sync()
      }
      if (!tmp.renameTo(file)) {
        // Fallback if target exists on filesystems where renameTo does not overwrite atomically.
        if (file.exists() && !file.delete()) {
          tmp.delete()
          return false
        }
        if (!tmp.renameTo(file)) {
          tmp.delete()
          return false
        }
      }
      true
    } catch (_: Exception) {
      try { tmp.delete() } catch (_: Exception) { }
      false
    }
  }

  private fun totalBytesLocked(): Long {
    var sum = 0L
    for ((k, v) in entries) sum += entryBytes(k, v)
    return sum
  }

  private fun safeLogCapExceeded(key: String) {
    try {
      Log.w(TAG, "device_storage_cap_exceeded key=$key")
    } catch (_: Throwable) {
    }
  }

  companion object {
    const val FILE_NAME = "fleet-mobile-device-storage.json"
    const val MAX_KEY_LENGTH = 256
    const val MAX_VALUE_BYTES = 512 * 1024
    const val MAX_TOTAL_BYTES = 4 * 1024 * 1024
    private const val TAG = "FleetMobileStorage"

    fun isValidKey(key: String): Boolean =
      key.length in 1..MAX_KEY_LENGTH && key.none { it < ' ' || it == '\u007f' }

    fun utf8Length(value: String): Int = value.toByteArray(Charsets.UTF_8).size

    private fun entryBytes(key: String, value: String): Long =
      utf8Length(key).toLong() + utf8Length(value).toLong()

    fun buildScript(origin: String, values: Map<String, String>): String {
      val valuesObj = JSONObject()
      for ((k, v) in values) {
        if (isValidKey(k)) valuesObj.put(k, v)
      }
      val frame = JSONObject().put("v", 1).put("values", valuesObj).toString()
      val literal = JSONObject.quote(frame)
      val originLiteral = JSONObject.quote(origin)
      return "(() => { if (window !== window.top || location.origin !== $originLiteral) return; " +
        "const v = JSON.parse($literal); Object.freeze(v.values); Object.freeze(v); " +
        "Object.defineProperty(window, \"__fleetMobileStorage\", { value: v, configurable: true, enumerable: false, writable: false }); })();"
    }
  }
}

/**
 * Coalesces WebView document-start storage script rebuilds off the main thread.
 *
 * Frequent `shell.storage` writes mark the cached script dirty and schedule a single trailing-edge
 * rebuild via [schedule] after [coalesceMs] (>= 250ms), keeping up-to-4 MiB JSON serialization on
 * the background storage worker instead of the UI thread. Any reload (`mountWebView`, `retry`,
 * renderer recovery) calls [scriptForReload], which cancels the pending timer and builds from the
 * latest store state immediately so the reloaded document always sees the last write.
 */
internal class StorageStartScriptSync(
  private val store: DeviceStorageStore,
  private val coalesceMs: Long = DEFAULT_COALESCE_MS,
  private val schedule: (delayMs: Long, task: Runnable) -> (() -> Unit),
  private val onScriptReady: (origin: String, script: String) -> Unit,
) {
  init {
    require(coalesceMs >= MIN_COALESCE_MS) { "coalesceMs must be >= $MIN_COALESCE_MS" }
  }

  private val lock = Any()
  private var closed = false
  private var dirty = false
  private var scheduleToken = 0L
  private var cachedOrigin: String? = null
  private var cachedVersion = -1L
  private var cachedScript: String? = null
  private var pendingOrigin: String? = null
  private var pendingCancel: (() -> Unit)? = null

  /** Mark storage dirty for [origin] and coalesce background serialization + install. */
  fun markDirty(origin: String) {
    val previousCancel: (() -> Unit)?
    val token: Long
    synchronized(lock) {
      if (closed) return
      dirty = true
      pendingOrigin = origin
      scheduleToken += 1L
      token = scheduleToken
      previousCancel = pendingCancel
      pendingCancel = null
    }
    previousCancel?.invoke()
    val nextCancel = schedule(coalesceMs, Runnable { flushPending(token) })
    val cancelImmediately = synchronized(lock) {
      if (closed || scheduleToken != token) {
        true
      } else {
        pendingCancel = nextCancel
        false
      }
    }
    if (cancelImmediately) nextCancel.invoke()
  }

  /** Pre-seed the cache from an off-main-thread snapshot captured at gateway preboot. */
  fun seed(origin: String, version: Long, script: String) {
    synchronized(lock) {
      if (closed || dirty || cachedScript != null) return
      if (store.version() != version) return
      cachedOrigin = origin
      cachedVersion = version
      cachedScript = script
    }
  }

  /**
   * Return the latest storage script for a document load/reload (`mountWebView`, `retry`, recovery).
   * Cancels any pending coalesced timer and rebuilds immediately if dirty or version-stale.
   */
  fun scriptForReload(origin: String): String {
    val previousCancel: (() -> Unit)?
    val token: Long
    synchronized(lock) {
      val existing = cachedScript
      if (!dirty && existing != null && cachedOrigin == origin && cachedVersion == store.version()) {
        return existing
      }
      scheduleToken += 1L
      token = scheduleToken
      previousCancel = pendingCancel
      pendingCancel = null
      pendingOrigin = null
    }
    previousCancel?.invoke()
    val (builtVersion, builtScript) = store.scriptWithVersion(origin)
    synchronized(lock) {
      if (!closed && scheduleToken == token) {
        cachedOrigin = origin
        cachedVersion = builtVersion
        cachedScript = builtScript
        dirty = store.version() != builtVersion
      }
    }
    return builtScript
  }

  /**
   * Reuse the already-serialized storage script for [origin] on non-reload updates (such as
   * appearance/insets or server-list refreshes) so bursts of `Store` writes never force main-thread
   * serialization. Rebuilds immediately if no script is cached yet or if a non-`Store` change
   * (such as `forgetServer` prefix removal) bumped the store version while not dirty.
   */
  fun cachedOrBuild(origin: String): String {
    synchronized(lock) {
      val existing = cachedScript
      if (existing != null && cachedOrigin == origin && (dirty || cachedVersion == store.version())) {
        return existing
      }
    }
    return scriptForReload(origin)
  }

  fun close() {
    val previousCancel: (() -> Unit)?
    synchronized(lock) {
      closed = true
      dirty = false
      scheduleToken += 1L
      pendingOrigin = null
      previousCancel = pendingCancel
      pendingCancel = null
    }
    previousCancel?.invoke()
  }

  private fun flushPending(token: Long) {
    val origin = synchronized(lock) {
      if (closed || !dirty || scheduleToken != token) return
      pendingCancel = null
      pendingOrigin ?: return
    }
    val (builtVersion, builtScript) = store.scriptWithVersion(origin)
    val shouldNotify = synchronized(lock) {
      if (closed || scheduleToken != token) return
      val alreadyInstalled = cachedOrigin == origin && cachedVersion == builtVersion
      cachedOrigin = origin
      cachedVersion = builtVersion
      cachedScript = builtScript
      dirty = store.version() != builtVersion
      !alreadyInstalled
    }
    if (shouldNotify) {
      onScriptReady(origin, builtScript)
    }
  }

  companion object {
    const val MIN_COALESCE_MS = 250L
    const val DEFAULT_COALESCE_MS = 300L
  }
}
