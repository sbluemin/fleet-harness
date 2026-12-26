package com.dotobokuri.fleet.mobile

import android.content.res.AssetManager
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

/**
 * Embedded screen asset loader backed by APK `assets/console/` and its `manifest.json`
 * (mobile-internal-spec v1 §3, §7).
 *
 * Serves ONLY files listed in the manifest with their exact MIME type and `nosniff`.
 * Missing hashed/static files return `null` (404) and NEVER fall back to the entry HTML document.
 */
internal class ConsoleAssets private constructor(
  private val source: AssetSource,
  val commit: String,
  val entryPath: String,
  private val entries: Map<String, Entry>,
) {
  internal fun interface AssetSource {
    fun open(relativePath: String): InputStream?
  }

  data class Entry(
    val path: String,
    val size: Long,
    val sha256: String,
    val mime: String,
  )

  data class Resolved(
    val path: String,
    val mime: String,
    val bytes: ByteArray,
    val isEntryDocument: Boolean,
  )

  val entryCount: Int get() = entries.size

  fun resolve(rawTarget: String, acceptHeader: String?): Resolved? {
    val pathOnly = rawTarget.substringBefore('?')
    if (pathOnly.contains("..") || pathOnly.contains('\\') || pathOnly.contains('\u0000')) return null
    if (pathOnly == "/console" || pathOnly == "/console/") {
      return loadEntry()
    }
    if (!pathOnly.startsWith("/console/")) return null
    val relative = pathOnly.removePrefix("/console/")
    if (relative.isEmpty() || relative.startsWith("/")) return null

    entries[relative]?.let { entry ->
      val bytes = readBytes(entry.path) ?: return null
      return Resolved(
        path = entry.path,
        mime = entry.mime,
        bytes = bytes,
        isEntryDocument = entry.mime.startsWith("text/html", ignoreCase = true),
      )
    }

    // Missing hashed or static assets never fall back to the entry HTML document.
    val lastSegment = relative.substringAfterLast('/')
    val looksLikeAsset = relative.startsWith("assets/") ||
      relative.startsWith("_expo/") ||
      lastSegment.contains('.')
    if (looksLikeAsset) return null

    // Screen navigation route (no file extension) serves entry HTML only for HTML navigation accepts.
    val acceptsHtml = acceptHeader == null ||
      acceptHeader.contains("text/html", ignoreCase = true) ||
      acceptHeader.contains("*/*")
    return if (acceptsHtml) loadEntry() else null
  }

  private fun loadEntry(): Resolved? {
    val entry = entries[entryPath] ?: return null
    val bytes = readBytes(entry.path) ?: return null
    return Resolved(
      path = entry.path,
      mime = entry.mime,
      bytes = bytes,
      isEntryDocument = true,
    )
  }

  private fun readBytes(relativePath: String): ByteArray? = try {
    source.open(relativePath)?.use { input ->
      val out = ByteArrayOutputStream()
      input.copyTo(out)
      out.toByteArray()
    }
  } catch (_: Exception) {
    null
  }

  companion object {
    const val DEFAULT_BASE_DIR = "console"
    const val MANIFEST_FILE = "manifest.json"

    fun tryLoad(assets: AssetManager, baseDir: String = DEFAULT_BASE_DIR): ConsoleAssets? = try {
      load(assets, baseDir)
    } catch (_: Exception) {
      null
    }

    fun load(assets: AssetManager, baseDir: String = DEFAULT_BASE_DIR): ConsoleAssets = load(
      AssetSource { rel ->
        try { assets.open("$baseDir/$rel") } catch (_: Exception) { null }
      },
    )

    fun load(source: AssetSource): ConsoleAssets {
      val manifestBytes = source.open(MANIFEST_FILE)?.use { it.readBytes() }
        ?: throw IllegalStateException("missing_console_manifest")
      val json = JSONObject(manifestBytes.toString(Charsets.UTF_8))
      val entry = json.getString("entry")
      val commit = json.optString("commit", "unknown")
      val filesObj = json.getJSONObject("files")
      val map = LinkedHashMap<String, Entry>()
      val keys = filesObj.keys()
      while (keys.hasNext()) {
        val rel = keys.next()
        require(!rel.startsWith("/") && !rel.contains("..") && !rel.contains('\\')) { "invalid_asset_path:$rel" }
        val meta = filesObj.getJSONObject(rel)
        map[rel] = Entry(
          path = rel,
          size = meta.getLong("size"),
          sha256 = meta.optString("sha256", ""),
          mime = meta.getString("mime"),
        )
      }
      require(entry in map) { "missing_entry_in_manifest:$entry" }
      return ConsoleAssets(source, commit, entry, map)
    }

    /** Convenience helper for JVM unit tests. */
    fun fromMemory(files: Map<String, Pair<String, ByteArray>>, entry: String = "index.html", commit: String = "test"): ConsoleAssets {
      val filesJson = JSONObject()
      for ((rel, pair) in files) {
        filesJson.put(
          rel,
          JSONObject().put("size", pair.second.size).put("sha256", "").put("mime", pair.first),
        )
      }
      val manifestBytes = JSONObject()
        .put("version", 1)
        .put("commit", commit)
        .put("entry", entry)
        .put("files", filesJson)
        .toString()
        .toByteArray(Charsets.UTF_8)
      return load(
        AssetSource { rel ->
          if (rel == MANIFEST_FILE) manifestBytes.inputStream()
          else files[rel]?.second?.inputStream()
        },
      )
    }
  }
}
