package com.dotobokuri.fleet.nativeapp.attachments

import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Mirrors `MAX_COMMODORE_MESSAGE_IMAGES` (15) and `MAX_COMMODORE_MESSAGE_IMAGE_BYTES` (8 MiB).
 */
data class AttachmentLimits(
  val maxCount: Int = MAX_COMMODORE_IMAGES,
  val maxTotalBytes: Int = MAX_COMMODORE_TOTAL_BYTES,
  val maxSingleImageBytes: Int = MAX_COMMODORE_TOTAL_BYTES,
) {
  init {
    require(maxCount in 1..MAX_COMMODORE_IMAGES) { "maxCount must be in 1..$MAX_COMMODORE_IMAGES" }
    require(maxTotalBytes in 1..MAX_COMMODORE_TOTAL_BYTES) {
      "maxTotalBytes must be in 1..$MAX_COMMODORE_TOTAL_BYTES"
    }
    require(maxSingleImageBytes in 1..maxTotalBytes) { "maxSingleImageBytes must be in 1..maxTotalBytes" }
  }

  companion object {
    const val MAX_COMMODORE_IMAGES = 15
    const val MAX_COMMODORE_TOTAL_BYTES = 8 * 1024 * 1024
    /** Upper bound accepted for a single server preview payload (`MAX_LAUNCH_ATTACHMENT_BYTES`). */
    const val MAX_PREVIEW_BYTES = 10 * 1024 * 1024
    /** Maximum raw bytes read from picker before transcoding/downsampling. */
    const val MAX_PICKER_INPUT_BYTES = 16 * 1024 * 1024
    val Default = AttachmentLimits()
  }
}

/**
 * Image formats accepted by Fleet Console's magic-byte sniffer (`sniffLaunchAttachmentImage`).
 */
enum class AttachmentImageFormat(val mimeType: String, val extension: String) {
  PNG("image/png", "png"),
  JPEG("image/jpeg", "jpg"),
  GIF("image/gif", "gif"),
  WEBP("image/webp", "webp"),
}

sealed class AttachmentValidationError : Exception() {
  data object EmptyData : AttachmentValidationError()
  data object UnsupportedFormat : AttachmentValidationError()
  data class CountLimitExceeded(val max: Int) : AttachmentValidationError()
  data class ByteBudgetExceeded(val maxBytes: Int) : AttachmentValidationError()
  data class ServerRejected(val code: String) : AttachmentValidationError()
  data object UploadFailed : AttachmentValidationError()
  data object TransportUnavailable : AttachmentValidationError()
}

sealed interface AttachmentUploadState {
  data object Ready : AttachmentUploadState
  data object Uploading : AttachmentUploadState
  data class Uploaded(val id: String) : AttachmentUploadState
  data class Failed(val error: AttachmentValidationError) : AttachmentUploadState

  val uploadedId: String?
    get() = (this as? Uploaded)?.id

  val isUploading: Boolean
    get() = this is Uploading

  val failure: AttachmentValidationError?
    get() = (this as? Failed)?.error
}

data class AttachmentDraftItem(
  val id: String = UUID.randomUUID().toString(),
  val bytes: ByteArray,
  val format: AttachmentImageFormat,
  val fileName: String? = null,
  val state: AttachmentUploadState = AttachmentUploadState.Ready,
  val original: AttachmentDraftItem? = null,
) {
  val byteCount: Int get() = bytes.size
  val uploadedId: String? get() = state.uploadedId

  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is AttachmentDraftItem) return false
    return id == other.id &&
      bytes.contentEquals(other.bytes) &&
      format == other.format &&
      fileName == other.fileName &&
      original == other.original && state == other.state
  }

  override fun hashCode(): Int {
    var result = id.hashCode()
    result = 31 * result + bytes.contentHashCode()
    result = 31 * result + format.hashCode()
    result = 31 * result + (fileName?.hashCode() ?: 0)
    result = 31 * result + state.hashCode()
    return 31 * result + (original?.hashCode() ?: 0)
  }
}

sealed interface AttachmentPreviewTarget {
  val attachmentId: String
  val cacheKey: String

  data class Admiral(
    val messageId: String,
    override val attachmentId: String,
    val sessionKey: String,
  ) : AttachmentPreviewTarget {
    override val cacheKey get() = "admiral:$sessionKey:$messageId:$attachmentId"
  }

  data class Commodore(
    val commodoreId: String,
    val messageId: String,
    override val attachmentId: String,
  ) : AttachmentPreviewTarget {
    override val cacheKey: String
      get() = "commodore:$commodoreId:$messageId:$attachmentId"
  }

  data class Agent(
    override val attachmentId: String,
  ) : AttachmentPreviewTarget {
    override val cacheKey: String
      get() = "agent:$attachmentId"
  }

  data class TaskForce(
    val taskforceId: String,
    val seq: Long,
    override val attachmentId: String,
    val sessionKey: String = "",
  ) : AttachmentPreviewTarget {
    override val cacheKey: String
      get() = "taskforce:$sessionKey:$taskforceId:$seq:$attachmentId"
  }
}

data class AttachmentPreviewData(
  val bytes: ByteArray,
  val format: AttachmentImageFormat? = AttachmentWire.sniffImageFormat(bytes),
) {
  override fun equals(other: Any?): Boolean {
    if (this === other) return true
    if (other !is AttachmentPreviewData) return false
    return bytes.contentEquals(other.bytes) && format == other.format
  }

  override fun hashCode(): Int {
    var result = bytes.contentHashCode()
    result = 31 * result + (format?.hashCode() ?: 0)
    return result
  }
}

data class AttachmentPayload(val attachmentIds: List<String>)

/**
 * Inserts `"attachmentIds"` only when non-empty to match Fleet Console's strict schema.
 */
fun JSONObject.putAttachmentIds(ids: List<String>): JSONObject {
  val cleaned = ids.map { it.trim() }.filter { it.isNotEmpty() }
  if (cleaned.isNotEmpty()) {
    val array = JSONArray()
    cleaned.forEach { array.put(it) }
    put("attachmentIds", array)
  }
  return this
}
