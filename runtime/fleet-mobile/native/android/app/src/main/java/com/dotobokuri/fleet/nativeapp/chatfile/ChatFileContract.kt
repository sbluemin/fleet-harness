package com.dotobokuri.fleet.nativeapp.chatfile

import com.dotobokuri.fleet.nativeapp.data.CommodoreTheater
import com.dotobokuri.fleet.nativeapp.openui.FileRef
import com.dotobokuri.fleet.nativeapp.openui.isAbsolutePath
import java.util.Base64
import org.json.JSONObject

/**
 * Chat file links — the pure contract (no Android or Compose), mirroring Desktop
 * `chat-file-links.ts` and the server's `POST /api/v1/theaters/chat-file-preview`
 * (`fleet-protocol/features/workspace/shared/chat-file.ts`).
 *
 * The scope is the speaker's own ownership boundary. A file is never resolved against another
 * participant, the commodore's first Theater or any other fallback: when the target cannot be
 * narrowed to one owner before the request, the answer is [ChatFileFailure.AMBIGUOUS].
 */
sealed interface ChatFileScope {
  /**
   * A commodore's message: [theaters] is that commodore's own live Theater list at tap time.
   * [theaterCount] is the raw count the console reported (rows the list parser dropped still count).
   */
  data class Commodore(
    val commodoreId: String,
    val theaters: List<CommodoreTheater>,
    val theaterCount: Int? = null,
  ) : ChatFileScope

  /** An objective conversation: the server resolves the objective's own Theater and folder. */
  data class Objective(val objectiveId: String) : ChatFileScope
}

sealed interface ChatFilePlan {
  /** Do not send anything; show [ChatFileFailure.AMBIGUOUS] at once. */
  data object Ambiguous : ChatFilePlan

  /** The exact JSON body to post. */
  data class Request(val body: String) : ChatFilePlan
}

enum class ChatFileFailure {
  OUTSIDE_THEATER,
  NOT_FOUND,
  TOO_LARGE,
  UNSUPPORTED,
  AMBIGUOUS,
  LOCAL_ONLY,
  READ_ONLY,
  FAILED,
}

sealed interface ChatFileOutcome {
  /** Literal source only. Never interpreted as Markdown, HTML or SVG. */
  data class Text(val text: String) : ChatFileOutcome

  /** Validated raster bytes: allowed MIME, at most [ChatFileContract.MAX_IMAGE_BYTES], magic bytes match. */
  class Image(val mime: String, val bytes: ByteArray) : ChatFileOutcome

  data class Failure(val reason: ChatFileFailure) : ChatFileOutcome
}

object ChatFileContract {
  const val PATH = "/api/v1/theaters/chat-file-preview"
  const val MAX_IMAGE_BYTES = 4 * 1024 * 1024
  // 4 MiB of base64 plus padding, line breaks and the JSON envelope.
  private const val MAX_IMAGE_BASE64_CHARS = 5_800_000

  private val IMAGE_MIMES = setOf(
    "image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/x-icon", "image/avif",
  )

  /**
   * Desktop `onActivate`: a relative path needs exactly one Theater, and it must be available.
   * An absolute path needs at least one available Theater and omits `theaterId`, so the server checks
   * that exactly one of this commodore's Theaters owns it.
   */
  fun plan(scope: ChatFileScope, ref: FileRef): ChatFilePlan {
    val body = JSONObject()
    when (scope) {
      is ChatFileScope.Objective -> {
        if (scope.objectiveId.isBlank()) return ChatFilePlan.Ambiguous
        body.put("objectiveId", scope.objectiveId)
      }
      is ChatFileScope.Commodore -> {
        if (scope.commodoreId.isBlank()) return ChatFilePlan.Ambiguous
        val theaters = scope.theaters
        // A row the list parser dropped is still a Theater: never treat two as one.
        val complete = scope.theaterCount == null || scope.theaterCount == theaters.size
        val single = theaters.singleOrNull()?.takeIf { complete && it.available && it.id.isNotBlank() }
        if (single == null && !(ref.isAbsolutePath() && theaters.any { it.available })) {
          return ChatFilePlan.Ambiguous
        }
        body.put("commodoreId", scope.commodoreId)
        if (single != null) body.put("theaterId", single.id)
      }
    }
    body.put("path", ref.path)
    return ChatFilePlan.Request(body.toString())
  }

  /**
   * Maps one HTTP response. 403 is outside the Theater, or read-only when the console says
   * `monitoring_read_only`; any other non-2xx is unsupported. A 2xx body that does not decode is
   * [ChatFileFailure.FAILED] (retryable), like a network error.
   */
  fun decode(status: Int, body: ByteArray): ChatFileOutcome {
    if (status == 403) {
      val error = runCatching { JSONObject(body.decodeToString()).optString("error") }.getOrNull()
      return ChatFileOutcome.Failure(
        if (error == "monitoring_read_only") ChatFileFailure.READ_ONLY else ChatFileFailure.OUTSIDE_THEATER,
      )
    }
    if (status !in 200..299) return ChatFileOutcome.Failure(ChatFileFailure.UNSUPPORTED)
    val json = try {
      JSONObject(body.decodeToString(throwOnInvalidSequence = true))
    } catch (_: Exception) {
      return ChatFileOutcome.Failure(ChatFileFailure.FAILED)
    }
    return when (json.opt("kind")) {
      "text" -> (json.opt("text") as? String)?.let { ChatFileOutcome.Text(it) }
        ?: ChatFileOutcome.Failure(ChatFileFailure.FAILED)
      "image" -> decodeImage(json.opt("mime") as? String, json.opt("base64") as? String)
      // A remote phone never opens a document in a desktop app.
      "document" -> ChatFileOutcome.Failure(ChatFileFailure.LOCAL_ONLY)
      "error" -> ChatFileOutcome.Failure(
        when (json.opt("reason")) {
          "outside_theater" -> ChatFileFailure.OUTSIDE_THEATER
          "not_found" -> ChatFileFailure.NOT_FOUND
          "too_large" -> ChatFileFailure.TOO_LARGE
          else -> ChatFileFailure.UNSUPPORTED
        },
      )
      else -> ChatFileOutcome.Failure(ChatFileFailure.FAILED)
    }
  }

  private fun decodeImage(mime: String?, base64: String?): ChatFileOutcome {
    if (mime == null || mime !in IMAGE_MIMES) return ChatFileOutcome.Failure(ChatFileFailure.UNSUPPORTED)
    if (base64.isNullOrEmpty()) return ChatFileOutcome.Failure(ChatFileFailure.FAILED)
    if (base64.length > MAX_IMAGE_BASE64_CHARS) return ChatFileOutcome.Failure(ChatFileFailure.TOO_LARGE)
    val bytes = try {
      Base64.getMimeDecoder().decode(base64)
    } catch (_: IllegalArgumentException) {
      return ChatFileOutcome.Failure(ChatFileFailure.FAILED)
    }
    if (bytes.isEmpty()) return ChatFileOutcome.Failure(ChatFileFailure.FAILED)
    if (bytes.size > MAX_IMAGE_BYTES) return ChatFileOutcome.Failure(ChatFileFailure.TOO_LARGE)
    if (sniffImageMime(bytes) != mime) return ChatFileOutcome.Failure(ChatFileFailure.UNSUPPORTED)
    return ChatFileOutcome.Image(mime, bytes)
  }

  /** The MIME the bytes actually are, among the server's allow-list. */
  internal fun sniffImageMime(bytes: ByteArray): String? {
    fun u(index: Int): Int = if (index < bytes.size) bytes[index].toInt() and 0xFF else -1
    fun ascii(at: Int, text: String) = text.indices.all { u(at + it) == text[it].code }
    return when {
      bytes.size >= 8 && u(0) == 0x89 && ascii(1, "PNG") && u(4) == 0x0D && u(5) == 0x0A && u(6) == 0x1A && u(7) == 0x0A -> "image/png"
      u(0) == 0xFF && u(1) == 0xD8 && u(2) == 0xFF -> "image/jpeg"
      ascii(0, "GIF87a") || ascii(0, "GIF89a") -> "image/gif"
      ascii(0, "RIFF") && ascii(8, "WEBP") -> "image/webp"
      ascii(0, "BM") && bytes.size >= 26 -> "image/bmp"
      bytes.size >= 6 && u(0) == 0 && u(1) == 0 && u(2) == 1 && u(3) == 0 && (u(4) or u(5)) != 0 -> "image/x-icon"
      ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis")) -> "image/avif"
      else -> null
    }
  }
}
