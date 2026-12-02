package com.dotobokuri.fleet.mobile.spike

import android.content.res.AssetManager
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * Spike asset loader backed by APK `assets/console/` and its `manifest.json`.
 * Serves only files declared in the manifest with exact MIME types; missing asset paths
 * return null (never falling back to HTML).
 */
internal class EmbeddedConsoleAssets private constructor(
  private val assets: AssetManager,
  private val baseDir: String,
  val commit: String,
  val entryPath: String,
  private val entries: Map<String, AssetEntry>,
) {
  data class AssetEntry(
    val path: String,
    val size: Long,
    val sha256: String,
    val mime: String,
  )

  data class ResolvedAsset(
    val path: String,
    val mime: String,
    val bytes: ByteArray,
    val isEntryDocument: Boolean,
  )

  val entryCount: Int get() = entries.size

  fun resolve(rawPath: String, acceptHeader: String?): ResolvedAsset? {
    val pathOnly = rawPath.substringBefore('?')
    if (pathOnly.contains("..") || pathOnly.contains('\\') || pathOnly.contains('\u0000')) return null
    if (pathOnly == "/console" || pathOnly == "/console/") {
      return loadEntry()
    }
    if (!pathOnly.startsWith("/console/")) return null
    val relative = pathOnly.removePrefix("/console/")
    if (relative.isEmpty() || relative.startsWith("/")) return null

    // Exact manifest match wins for all assets and explicit files (e.g. spike.html, assets/foo.js).
    entries[relative]?.let { entry ->
      val bytes = readAssetBytes("$baseDir/${entry.path}") ?: return null
      return ResolvedAsset(
        path = entry.path,
        mime = entry.mime,
        bytes = bytes,
        isEntryDocument = entry.mime.startsWith("text/html"),
      )
    }

    // Never SPA-fallback missing hashed/static assets or paths with a file extension.
    val lastSegment = relative.substringAfterLast('/')
    val looksLikeAsset = relative.startsWith("assets/") ||
      relative.startsWith("_expo/") ||
      lastSegment.contains('.')
    if (looksLikeAsset) return null

    // Screen SPA navigation route (e.g. /console/objectives/123) only when client accepts HTML.
    val acceptsHtml = acceptHeader == null ||
      acceptHeader.contains("text/html", ignoreCase = true) ||
      acceptHeader.contains("*/*")
    return if (acceptsHtml) loadEntry() else null
  }

  private fun loadEntry(): ResolvedAsset? {
    val entry = entries[entryPath] ?: return null
    val bytes = readAssetBytes("$baseDir/${entry.path}") ?: return null
    return ResolvedAsset(
      path = entry.path,
      mime = entry.mime,
      bytes = bytes,
      isEntryDocument = true,
    )
  }

  private fun readAssetBytes(assetPath: String): ByteArray? = try {
    assets.open(assetPath).use { input ->
      val out = ByteArrayOutputStream()
      input.copyTo(out)
      out.toByteArray()
    }
  } catch (_: Exception) {
    null
  }

  companion object {
    fun load(assets: AssetManager, baseDir: String = "console"): EmbeddedConsoleAssets {
      val manifestBytes = assets.open("$baseDir/manifest.json").use { it.readBytes() }
      val json = JSONObject(manifestBytes.toString(Charsets.UTF_8))
      val entry = json.getString("entry")
      val commit = json.optString("commit", "unknown")
      val filesObj = json.getJSONObject("files")
      val map = LinkedHashMap<String, AssetEntry>()
      val keys = filesObj.keys()
      while (keys.hasNext()) {
        val rel = keys.next()
        require(!rel.startsWith("/") && !rel.contains("..") && !rel.contains('\\')) { "invalid_asset_path:$rel" }
        val meta = filesObj.getJSONObject(rel)
        map[rel] = AssetEntry(
          path = rel,
          size = meta.getLong("size"),
          sha256 = meta.optString("sha256", ""),
          mime = meta.getString("mime"),
        )
      }
      require(entry in map) { "missing_entry_in_manifest:$entry" }
      return EmbeddedConsoleAssets(assets, baseDir, commit, entry, map)
    }
  }
}
