package com.dotobokuri.fleet.nativeapp.objectives

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import java.net.URI
import java.net.URLEncoder
import java.util.Base64
import java.util.Locale
import org.json.JSONObject

/**
 * Transport abstraction for read-only objective evidence and shared-folder GET endpoints.
 * Production uses [com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle];
 * unit tests can inject a deterministic fake.
 */
interface ObjectiveFileTransport {
  val consoleOrigin: String
  val sessionKey: String
  val isValid: Boolean

  suspend fun objectiveFileRead(route: ObjectiveFileRoute): ConsoleJSONResponse
}

/**
 * Authenticated GET routes for objective evidence and shared-folder inspection.
 * Validates all IDs and relative paths before constructing any request URL.
 */
sealed interface ObjectiveFileRoute {
  val pathAndQuery: String
  val accept: String
  val maxResponseBytes: Int
  val range: String? get() = null

  /** A piece of a sealed video. Its id shares the result route but never appears in `results`. */
  data class VideoRange(val objectiveId: String, val videoId: String, val offset: Long, val length: Int) : ObjectiveFileRoute {
    init {
      require(offset >= 0L && length > 0) { "Invalid video range" }
    }
    override val pathAndQuery = ResultFile(objectiveId, videoId).pathAndQuery
    override val accept = "video/mp4, video/webm, video/quicktime, application/json"
    override val maxResponseBytes = ObjectiveFilesContract.MAX_VIDEO_BYTES
    override val range = "bytes=$offset-${offset + length - 1}"
  }

  data class BriefImage(val objectiveId: String, val attachmentId: String) : ObjectiveFileRoute {
    init {
      require(ObjectiveFilesContract.isValidIdentifier(objectiveId) && ObjectiveFilesContract.isValidIdentifier(attachmentId))
    }
    override val pathAndQuery = "/api/v1/objectives/attachment/file?objectiveId=${encodeQueryValue(objectiveId)}" +
      "&attachmentId=${encodeQueryValue(attachmentId)}"
    override val accept = "image/png, image/jpeg, image/webp, image/gif"
    override val maxResponseBytes = ObjectiveFilesContract.MAX_FILE_BYTES
  }

  data class ResultFile(
    val objectiveId: String,
    val resultId: String,
    val evidenceId: String? = null,
  ) : ObjectiveFileRoute {
    init {
      require(ObjectiveFilesContract.isValidIdentifier(objectiveId)) { "Invalid objectiveId" }
      require(ObjectiveFilesContract.isValidIdentifier(resultId)) { "Invalid resultId" }
      if (evidenceId != null) {
        require(ObjectiveFilesContract.isValidIdentifier(evidenceId)) { "Invalid evidenceId" }
      }
    }

    override val pathAndQuery: String
      get() = buildString {
        append("/api/v1/objectives/result/file?objectiveId=")
        append(encodeQueryValue(objectiveId))
        append("&resultId=")
        append(encodeQueryValue(resultId))
        if (!evidenceId.isNullOrBlank()) {
          append("&v=")
          append(encodeQueryValue(evidenceId))
        }
      }

    override val accept: String
      get() = "image/png, image/jpeg, image/webp, image/gif, text/plain, application/json"

    override val maxResponseBytes: Int
      get() = ObjectiveFilesContract.MAX_FILE_BYTES
  }

  data class SharedList(
    val objectiveId: String,
  ) : ObjectiveFileRoute {
    init {
      require(ObjectiveFilesContract.isValidIdentifier(objectiveId)) { "Invalid objectiveId" }
    }

    override val pathAndQuery: String
      get() = "/api/v1/objectives/shared/list?objectiveId=${encodeQueryValue(objectiveId)}"

    override val accept: String
      get() = "application/json"

    override val maxResponseBytes: Int
      get() = ObjectiveFilesContract.MAX_JSON_BYTES
  }

  data class SharedFile(
    val objectiveId: String,
    val relativePath: String,
    val download: Boolean = false,
  ) : ObjectiveFileRoute {
    init {
      require(ObjectiveFilesContract.isValidIdentifier(objectiveId)) { "Invalid objectiveId" }
      require(ObjectiveFilesContract.isSafeSharedPath(relativePath)) { "Unsafe shared path" }
    }

    override val pathAndQuery: String
      get() = buildString {
        append("/api/v1/objectives/shared/file?objectiveId=")
        append(encodeQueryValue(objectiveId))
        append("&path=")
        append(encodeQueryValue(relativePath))
        if (download) append("&download=1")
      }

    override val accept: String
      get() = if (download) {
        "application/octet-stream, */*"
      } else {
        "image/png, image/jpeg, image/webp, image/gif, text/plain, application/octet-stream, application/json"
      }

    override val maxResponseBytes: Int
      get() = ObjectiveFilesContract.MAX_FILE_BYTES
  }

  data class SharedChunk(
    val objectiveId: String,
    val relativePath: String,
    val offset: Long,
    val version: String? = null,
  ) : ObjectiveFileRoute {
    init {
      require(ObjectiveFilesContract.isValidIdentifier(objectiveId)) { "Invalid objectiveId" }
      require(ObjectiveFilesContract.isSafeSharedPath(relativePath)) { "Unsafe shared path" }
      require(offset >= 0L) { "Negative chunk offset" }
      if (version != null) {
        require(version.isNotEmpty() && version.length <= 128 && version.all { it.code in 0x21..0x7E }) {
          "Invalid chunk version"
        }
      }
    }

    override val pathAndQuery: String
      get() = buildString {
        append("/api/v1/objectives/shared/chunk?objectiveId=")
        append(encodeQueryValue(objectiveId))
        append("&path=")
        append(encodeQueryValue(relativePath))
        append("&offset=")
        append(offset)
        if (!version.isNullOrBlank()) {
          append("&version=")
          append(encodeQueryValue(version))
        }
      }

    override val accept: String
      get() = "application/json"

    override val maxResponseBytes: Int
      get() = ObjectiveFilesContract.MAX_JSON_BYTES
  }
}

enum class SharedFolderKind {
  IMAGE,
  TEXT,
  FILE,
}

enum class SharedFolderGroupId(val extensions: Set<String>) {
  IMAGE(setOf("png", "jpg", "jpeg", "webp", "gif")),
  DOC(setOf("md", "markdown", "txt")),
  DATA(setOf("json", "csv")),
  LOG(setOf("log")),
  CODE(setOf("js", "ts", "mjs", "cjs", "jsx", "tsx", "sh", "bash", "py")),
  OTHER(emptySet()),
}

enum class ObjectiveTextRenderMode {
  MARKDOWN,
  JSON,
  PLAIN,
}

data class SharedFolderEntry(
  val path: String,
  val bytes: Long,
  val modifiedAt: Long,
  val kind: SharedFolderKind,
) {
  val fileName: String
    get() = path.substringAfterLast('/')

  val parentDir: String?
    get() = path.substringBeforeLast('/', "").takeIf(String::isNotEmpty)
}

data class SharedFolderList(
  val entries: List<SharedFolderEntry>,
  val truncated: Boolean,
)

data class SharedFolderGroup(
  val id: SharedFolderGroupId,
  val entries: List<SharedFolderEntry>,
)

data class SharedFileChunk(
  val offset: Long,
  val next: Long?,
  val size: Long,
  val version: String,
  val type: String,
  val data: ByteArray,
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is SharedFileChunk) return false
    return offset == other.offset &&
      next == other.next &&
      size == other.size &&
      version == other.version &&
      type == other.type &&
      data.contentEquals(other.data)
  }

  override fun hashCode(): Int {
    var result = offset.hashCode()
    result = 31 * result + (next?.hashCode() ?: 0)
    result = 31 * result + size.hashCode()
    result = 31 * result + version.hashCode()
    result = 31 * result + type.hashCode()
    result = 31 * result + data.contentHashCode()
    return result
  }
}

object ObjectiveFilesContract {
  const val LAZY_TEXT_BYTES = 128 * 1024

  /** Bound both line count and layout length, including minified JSON. Keep all original characters. */
  fun textChunks(text: String): List<String> = buildList {
    var start = 0
    while (start < text.length) {
      val limit = minOf(text.length, start + 8192)
      var end = start
      var lines = 0
      var lastBreak = start
      while (end < limit && lines < 64) {
        if (text[end++] == '\n') {
          lastBreak = end
          lines++
        }
      }
      if (end < text.length && lastBreak > start) end = lastBreak
      if (end < text.length && (text[end - 1].isHighSurrogate() || text[end - 1] == '\r' && text[end] == '\n')) end--
      add(text.substring(start, end))
      start = end
    }
  }

  const val SHARED_CHUNK_THRESHOLD_BYTES: Long = 768L * 1024L
  const val MAX_FILE_BYTES: Int = 10 * 1024 * 1024
  const val MAX_VIDEO_BYTES: Int = 50 * 1024 * 1024
  const val MAX_JSON_BYTES: Int = 2 * 1024 * 1024
  private const val MAX_SHARED_ENTRIES = 500
  private const val MAX_SHARED_PATH_LENGTH = 1024
  private val IDENTIFIER_REGEX = Regex("^[A-Za-z0-9._:-]{1,128}$")

  fun isValidIdentifier(value: String): Boolean {
    val trimmed = value.trim()
    return trimmed == value && trimmed.isNotEmpty() && trimmed != "." && trimmed != ".." && IDENTIFIER_REGEX.matches(trimmed)
  }

  /** Matches host `isUnsafeSharedPath`: relative POSIX path without empty/dot segments, backslashes, or control chars. */
  fun isSafeSharedPath(path: String): Boolean {
    if (path.isEmpty() || path.length > MAX_SHARED_PATH_LENGTH) return false
    if (path.startsWith("/") || path.endsWith("/") || path.contains('\\')) return false
    if (path.any { it.code < 0x20 || it.code == 0x7F }) return false
    val segments = path.split('/')
    return segments.all { seg -> seg.isNotEmpty() && seg != "." && seg != ".." }
  }

  fun sharedFolderGroupId(entry: SharedFolderEntry): SharedFolderGroupId {
    val name = entry.fileName
    val ext = if ('.' in name) name.substringAfterLast('.').lowercase(Locale.ROOT) else ""
    if (ext.isEmpty()) return SharedFolderGroupId.OTHER
    return SharedFolderGroupId.entries.firstOrNull { ext in it.extensions } ?: SharedFolderGroupId.OTHER
  }

  /** Matches desktop `groupSharedFolderEntries`: grouped by category order, newest modified first inside each group. */
  fun groupSharedFolderEntries(entries: List<SharedFolderEntry>): List<SharedFolderGroup> {
    val sorted = entries.sortedByDescending { it.modifiedAt }
    return SharedFolderGroupId.entries.mapNotNull { group ->
      val matching = sorted.filter { sharedFolderGroupId(it) == group }
      if (matching.isEmpty()) null else SharedFolderGroup(group, matching)
    }
  }

  /** Matches desktop `sharedFolderPreviewable`: server kind decides previewability; `other` group stays download-only. */
  fun isPreviewable(entry: SharedFolderEntry): Boolean =
    entry.kind != SharedFolderKind.FILE && sharedFolderGroupId(entry) != SharedFolderGroupId.OTHER

  fun textRenderMode(fileName: String, plainOnly: Boolean = false): ObjectiveTextRenderMode {
    if (plainOnly) return ObjectiveTextRenderMode.PLAIN
    val ext = if ('.' in fileName) fileName.substringAfterLast('.').lowercase(Locale.ROOT) else ""
    return when (ext) {
      "md", "markdown" -> ObjectiveTextRenderMode.MARKDOWN
      "json" -> ObjectiveTextRenderMode.JSON
      else -> ObjectiveTextRenderMode.PLAIN
    }
  }

  /**
   * Validates external PR / Artifact URLs before opening in the device browser.
   * Allows only absolute `http:`/`https:` URLs without credentials and rejects the paired console's own origin.
   */
  fun safeExternalResultUrl(raw: String?, pairedConsoleOrigin: String?): String? {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty() || trimmed.length > 2048) return null
    val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host?.lowercase(Locale.ROOT)?.takeIf(String::isNotEmpty) ?: return null
    if (!uri.rawUserInfo.isNullOrEmpty()) return null
    val candidateOrigin = normalizedOrigin(scheme, host, uri.port)
    val pairedOrigin = pairedConsoleOrigin?.let(::normalizedOriginFromUrl)
    if (pairedOrigin != null && candidateOrigin == pairedOrigin) return null
    return uri.toASCIIString()
  }

  private fun normalizedOriginFromUrl(url: String): String? {
    val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
    val host = uri.host?.lowercase(Locale.ROOT)?.takeIf(String::isNotEmpty) ?: return null
    return normalizedOrigin(scheme, host, uri.port)
  }

  private fun normalizedOrigin(scheme: String, host: String, port: Int): String {
    val defaultPort = if (scheme == "https") 443 else 80
    val effectivePort = if (port <= 0) defaultPort else port
    return "$scheme://$host:$effectivePort"
  }

  fun parseSharedList(rawBody: ByteArray): SharedFolderList {
    val text = try {
      rawBody.decodeToString(throwOnInvalidSequence = true)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val root = try {
      JSONObject(text)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val array = root.optJSONArray("entries")
      ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val truncated = root.optBoolean("truncated", false)
    val items = ArrayList<SharedFolderEntry>(minOf(array.length(), MAX_SHARED_ENTRIES))
    val seen = HashSet<String>()
    val limit = minOf(array.length(), MAX_SHARED_ENTRIES)
    for (i in 0 until limit) {
      val row = array.optJSONObject(i) ?: continue
      val path = row.optString("path", "")
      if (!isSafeSharedPath(path) || !seen.add(path)) continue
      val bytes = row.optLong("bytes", -1L)
      if (bytes < 0L) continue
      val modifiedAt = row.optLong("modifiedAt", 0L).coerceAtLeast(0L)
      val kind = when (row.optString("kind", "")) {
        "image" -> SharedFolderKind.IMAGE
        "text" -> SharedFolderKind.TEXT
        "file" -> SharedFolderKind.FILE
        else -> SharedFolderKind.FILE
      }
      items.add(SharedFolderEntry(path = path, bytes = bytes, modifiedAt = modifiedAt, kind = kind))
    }
    return SharedFolderList(entries = items, truncated = truncated)
  }

  fun parseSharedChunk(rawBody: ByteArray): SharedFileChunk {
    val text = try {
      rawBody.decodeToString(throwOnInvalidSequence = true)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val root = try {
      JSONObject(text)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    val offset = root.optLong("offset", -1L)
    val size = root.optLong("size", -1L)
    val version = root.optString("version", "").trim()
    val type = root.optString("type", "application/octet-stream").trim()
    if (offset < 0L || size < 0L || version.isEmpty() || !root.has("data") || root.isNull("data")) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    }
    val next = if (root.isNull("next")) null else root.optLong("next", -1L).takeIf { it >= 0L }
    val base64 = root.optString("data", "")
    val decoded = try {
      if (base64.isEmpty()) ByteArray(0) else Base64.getDecoder().decode(base64)
    } catch (e: Exception) {
      throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
    }
    return SharedFileChunk(
      offset = offset,
      next = next,
      size = size,
      version = version,
      type = type,
      data = decoded,
    )
  }

  fun parseServerErrorCode(rawBody: ByteArray): String? {
    val text = runCatching { rawBody.decodeToString(throwOnInvalidSequence = false) }.getOrNull() ?: return null
    val root = runCatching { JSONObject(text) }.getOrNull() ?: return null
    return root.optString("error", "").trim().takeIf(String::isNotEmpty)
  }

  fun sanitizeExportFileName(raw: String): String {
    val base = raw.substringAfterLast('/').substringAfterLast('\\').trim()
    val cleaned = base.replace(Regex("[^A-Za-z0-9._\\-\\p{L} ]"), "_").trim('.')
    return cleaned.ifEmpty { "fleet-file" }.take(96)
  }
}

private fun encodeQueryValue(value: String): String =
  URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

internal fun ObjectiveResultItem.PullRequest.observationLines(strings: ObjectivesStrings): List<String> = buildList {
  val ko = strings.isKorean
  val ago = checkedAt?.let { strings.formatRelativeTime(it) }
  if (observationState == "error") {
    val reason = when (observationError) {
      "gh_unavailable" -> if (ko) "GitHub CLI 사용 불가" else "GitHub CLI unavailable"
      "auth_required" -> if (ko) "GitHub 로그인 필요" else "GitHub sign-in required"
      "forbidden" -> if (ko) "PR 접근 권한 없음" else "Access denied"
      "not_found_or_forbidden" -> if (ko) "PR이 없거나 접근 권한 없음" else "PR missing or access denied"
      "rate_limited" -> if (ko) "조회 횟수 제한" else "Rate limited"
      "timeout" -> if (ko) "조회 시간 초과" else "Timed out"
      "network" -> if (ko) "네트워크 오류" else "Network error"
      "invalid_response" -> if (ko) "응답 형식 오류" else "Invalid response"
      else -> if (ko) "PR 조회 실패" else "PR check failed"
    }
    add(listOfNotNull(reason, ago).joinToString(" · "))
  } else if (observationState != "unchecked") {
    val status = if (stale) (if (ko) "오래된 정보" else "Stale") else (if (ko) "확인됨" else "Checked")
    add(listOfNotNull(status, ago).joinToString(" · "))
  }
  if (lastState != null && observationState in setOf("unchecked", "error")) {
    add(listOfNotNull(if (ko) "마지막 확인" else "Last check", strings.prStateLabel(lastState),
      lastCheckedAt?.let { strings.formatRelativeTime(it) }).joinToString(" · "))
  }
}
