package com.dotobokuri.fleet.nativeapp.attachments

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.UUID
import org.json.JSONException
import org.json.JSONObject

/**
 * Canonical Fleet Console HTTP endpoints for image attachments.
 */
sealed interface AttachmentEndpoint {
  val method: String
  val pathAndQuery: String

  data class ObjectiveUpload(val objectiveId: String, val name: String) : AttachmentEndpoint {
    init {
      require(objectiveId.isNotBlank() && objectiveId.length <= 128 && name.isNotBlank())
    }
    override val method = "POST"
    override val pathAndQuery = "/api/v1/objectives/attachment/add?objectiveId=${AttachmentWire.encodeQuery(objectiveId)}" +
      "&name=${AttachmentWire.encodeQuery(name)}"
  }

  data object Upload : AttachmentEndpoint {
    override val method: String = "POST"
    override val pathAndQuery: String = "/api/v1/agent/attachments"
  }

  data class Discard(val id: String) : AttachmentEndpoint {
    override val method: String = "DELETE"
    override val pathAndQuery: String
      get() = "/api/v1/agent/attachments/${AttachmentWire.encodeSegment(id)}"
  }

  data class Preview(val target: AttachmentPreviewTarget) : AttachmentEndpoint {
    override val method: String = "GET"
    override val pathAndQuery: String
      get() = when (target) {
        is AttachmentPreviewTarget.Admiral ->
          "/api/v1/admiral/attachment?messageId=${AttachmentWire.encodeQuery(target.messageId)}" +
            "&attachmentId=${AttachmentWire.encodeQuery(target.attachmentId)}"
        is AttachmentPreviewTarget.Commodore -> buildString {
          append("/api/v1/commodore/attachment?commodoreId=")
          append(AttachmentWire.encodeQuery(target.commodoreId))
          append("&messageId=")
          append(AttachmentWire.encodeQuery(target.messageId))
          append("&attachmentId=")
          append(AttachmentWire.encodeQuery(target.attachmentId))
        }
        is AttachmentPreviewTarget.Agent ->
          "/api/v1/agent/attachments/${AttachmentWire.encodeSegment(target.attachmentId)}/preview"
        is AttachmentPreviewTarget.TaskForce -> buildString {
          append("/api/v1/taskforce/image?taskforceId=")
          append(AttachmentWire.encodeQuery(target.taskforceId))
          append("&seq=")
          append(target.seq)
          append("&imageId=")
          append(AttachmentWire.encodeQuery(target.attachmentId))
        }
      }
  }
}

/**
 * Host transport port injected by Conversation / Connections.
 */
interface AttachmentTransport {
  suspend fun uploadAttachment(bytes: ByteArray, mimeType: String): String
  suspend fun discardAttachment(id: String)
  suspend fun fetchAttachmentPreview(target: AttachmentPreviewTarget): AttachmentPreviewData
}

object AttachmentWire {
  val knownServerErrorCodes: Set<String> = setOf(
    "attachment_too_large",
    "attachment_unsupported",
    "attachment_not_found",
    "attachment_limit",
    "attachment_storage_exhausted",
    "attachment_budget_exceeded",
  )

  /**
   * Matches `sniffLaunchAttachmentImage` in `runtime/fleet-core/features/execution/host/agent/launch-attachments.ts`.
   */
  fun sniffImageFormat(bytes: ByteArray): AttachmentImageFormat? {
    if (bytes.size < 3) return null
    fun u(index: Int): Int = bytes[index].toInt() and 0xFF

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes.size >= 8 &&
      u(0) == 0x89 && u(1) == 0x50 && u(2) == 0x4E && u(3) == 0x47 &&
      u(4) == 0x0D && u(5) == 0x0A && u(6) == 0x1A && u(7) == 0x0A
    ) {
      return AttachmentImageFormat.PNG
    }
    // JPEG: FF D8 FF
    if (u(0) == 0xFF && u(1) == 0xD8 && u(2) == 0xFF) {
      return AttachmentImageFormat.JPEG
    }
    // GIF87a / GIF89a: 47 49 46 38 (37|39) 61
    if (bytes.size >= 6 &&
      u(0) == 0x47 && u(1) == 0x49 && u(2) == 0x46 && u(3) == 0x38 &&
      (u(4) == 0x37 || u(4) == 0x39) && u(5) == 0x61
    ) {
      return AttachmentImageFormat.GIF
    }
    // WebP: RIFF....WEBP
    if (bytes.size >= 12 &&
      u(0) == 0x52 && u(1) == 0x49 && u(2) == 0x46 && u(3) == 0x46 &&
      u(8) == 0x57 && u(9) == 0x45 && u(10) == 0x42 && u(11) == 0x50
    ) {
      return AttachmentImageFormat.WEBP
    }
    return null
  }

  const val THUMBNAIL_MAX_PIXEL_SIZE = 384
  const val LIGHTBOX_MAX_PIXEL_SIZE = 2048

  /**
   * Decodes image bytes into a downsampled [Bitmap] using two-pass bounds inspection and
   * power-of-2 `inSampleSize` so full-resolution bitmaps are never allocated in memory.
   */
  fun decodeDownsampledBitmap(bytes: ByteArray, maxPixelSize: Int): Bitmap? {
    if (bytes.isEmpty() || bytes.size > AttachmentLimits.MAX_PICKER_INPUT_BYTES || maxPixelSize <= 0) {
      return null
    }
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val width = bounds.outWidth
    val height = bounds.outHeight
    if (width <= 0 || height <= 0) return null

    var sampleSize = 1
    while (width / (sampleSize * 2) >= maxPixelSize || height / (sampleSize * 2) >= maxPixelSize) {
      sampleSize *= 2
    }
    val decodeOptions = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOptions) ?: return null
    val maxSide = maxOf(decoded.width, decoded.height)
    if (maxSide <= maxPixelSize) return orientPhoto(decoded, bytes)

    val scale = maxPixelSize.toFloat() / maxSide.toFloat()
    val targetWidth = maxOf(1, (decoded.width * scale).toInt())
    val targetHeight = maxOf(1, (decoded.height * scale).toInt())
    val scaled = Bitmap.createScaledBitmap(decoded, targetWidth, targetHeight, true)
    if (scaled !== decoded) {
      decoded.recycle()
    }
    return orientPhoto(scaled, bytes)
  }

  // Camera JPEGs often store portrait rotation only in EXIF. Flatten in the same orientation
  // as the thumbnail, before compression removes the metadata.
  private fun orientPhoto(bitmap: Bitmap, bytes: ByteArray): Bitmap {
    if (sniffImageFormat(bytes) != AttachmentImageFormat.JPEG) return bitmap
    val orientation = runCatching {
      ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)
    }.getOrNull()
    val transform = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> transform.setScale(-1f, 1f)
      ExifInterface.ORIENTATION_ROTATE_180 -> transform.setRotate(180f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> transform.setScale(1f, -1f)
      ExifInterface.ORIENTATION_TRANSPOSE -> transform.setValues(floatArrayOf(0f, 1f, 0f, 1f, 0f, 0f, 0f, 0f, 1f))
      ExifInterface.ORIENTATION_ROTATE_90 -> transform.setRotate(90f)
      ExifInterface.ORIENTATION_TRANSVERSE -> transform.setValues(floatArrayOf(0f, -1f, 0f, -1f, 0f, 0f, 0f, 0f, 1f))
      ExifInterface.ORIENTATION_ROTATE_270 -> transform.setRotate(270f)
      else -> return bitmap
    }
    val oriented = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, transform, true)
    if (oriented !== bitmap) bitmap.recycle()
    return oriented
  }

  /**
   * Accepts raw PNG/JPEG/GIF/WebP directly; transcodes HEIC/other Android picker formats
   * via bounded downsampling into JPEG (or PNG fallback) within [maxBytes].
   */
  fun normalizePickerImageBytes(
    bytes: ByteArray,
    maxBytes: Int = AttachmentLimits.Default.maxSingleImageBytes,
  ): Pair<ByteArray, AttachmentImageFormat>? {
    if (bytes.isEmpty() || bytes.size > AttachmentLimits.MAX_PICKER_INPUT_BYTES) return null
    val detected = sniffImageFormat(bytes)
    if (detected != null) {
      if (bytes.size <= maxBytes) return bytes to detected
      if (detected == AttachmentImageFormat.GIF) return null
    }

    val bitmap = decodeDownsampledBitmap(bytes, LIGHTBOX_MAX_PIXEL_SIZE) ?: return null
    try {
      for (quality in intArrayOf(88, 75, 60, 45)) {
        val out = ByteArrayOutputStream()
        if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)) {
          val encoded = out.toByteArray()
          if (encoded.isNotEmpty() && encoded.size <= maxBytes) {
            return encoded to AttachmentImageFormat.JPEG
          }
        }
      }
      val pngOut = ByteArrayOutputStream()
      if (bitmap.compress(Bitmap.CompressFormat.PNG, 100, pngOut)) {
        val encoded = pngOut.toByteArray()
        if (encoded.isNotEmpty() && encoded.size <= maxBytes) {
          return encoded to AttachmentImageFormat.PNG
        }
      }
      return null
    } finally {
      bitmap.recycle()
    }
  }

  fun isValidAttachmentId(id: String): Boolean =
    try {
      UUID.fromString(id)
      true
    } catch (_: IllegalArgumentException) {
      false
    }

  fun decodeServerErrorCode(body: ByteArray): String? {
    val text = body.decodeToString()
    if (text.isBlank()) return null
    return try {
      val code = JSONObject(text).optString("error", "").trim()
      code.takeIf { it.isNotEmpty() }
    } catch (_: JSONException) {
      null
    }
  }

  fun decodeUploadId(status: Int, body: ByteArray): String {
    if (status !in 200..299) {
      val code = decodeServerErrorCode(body)
      if (code != null) throw AttachmentValidationError.ServerRejected(code)
      throw AttachmentValidationError.UploadFailed
    }
    val text = body.decodeToString()
    val id = try {
      JSONObject(text).optString("id", "").trim()
    } catch (_: JSONException) {
      ""
    }
    if (!isValidAttachmentId(id)) throw AttachmentValidationError.UploadFailed
    return id
  }

  internal fun encodeSegment(value: String): String =
    URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

  internal fun encodeQuery(value: String): String =
    URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
}
