package com.dotobokuri.fleet.nativeapp.attachments

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Owns composer draft attachments on Android: validation, 15-image / 8 MiB budget enforcement,
 * background upload, removal with server discard, and send-time `attachmentIds` preparation.
 */
class AttachmentComposerState(
  private val scope: CoroutineScope,
  val limits: AttachmentLimits = AttachmentLimits.Default,
  transport: AttachmentTransport? = null,
  private val strings: AttachmentStrings = AttachmentStrings(),
) {
  private val _items = MutableStateFlow<List<AttachmentDraftItem>>(emptyList())
  val items: StateFlow<List<AttachmentDraftItem>> = _items.asStateFlow()

  private val _errorMessage = MutableStateFlow<String?>(null)
  val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

  @Volatile
  private var transport: AttachmentTransport? = transport
  private val uploadJobs = ConcurrentHashMap<String, Deferred<String>>()

  val count: Int get() = _items.value.size
  val isEmpty: Boolean get() = _items.value.isEmpty()
  val totalBytes: Int get() = _items.value.sumOf { it.byteCount }
  val remainingSlots: Int get() = maxOf(0, limits.maxCount - _items.value.size)
  val remainingBytes: Int get() = maxOf(0, limits.maxTotalBytes - totalBytes)
  val canAddMore: Boolean get() = remainingSlots > 0 && remainingBytes > 0
  val isUploading: Boolean get() = _items.value.any { it.state.isUploading }
  val hasFailedUploads: Boolean get() = _items.value.any { it.state.failure != null }
  val uploadedIds: List<String> get() = _items.value.mapNotNull { it.uploadedId }

  fun setTransport(transport: AttachmentTransport?) {
    this.transport = transport
  }

  fun clearError() {
    _errorMessage.value = null
  }

  /**
   * Reads picked Android content URIs off the main thread with a bounded stream cap to avoid OOM,
   * then validates and appends them.
   */
  fun addContentUris(context: Context, uris: List<Uri>) {
    if (uris.isEmpty()) return
    val slots = remainingSlots
    if (slots <= 0) {
      _errorMessage.value = strings.errorMessage(
        AttachmentValidationError.CountLimitExceeded(limits.maxCount),
      )
      return
    }
    val exceededCount = uris.size > slots
    val boundedUris = uris.take(slots)
    val appContext = context.applicationContext
    val maxReadBytes = AttachmentLimits.MAX_PICKER_INPUT_BYTES
    scope.launch {
      val loaded = withContext(Dispatchers.IO) {
        boundedUris.mapNotNull { uri ->
          val bytes = readBoundedBytes(appContext, uri, maxReadBytes)
          if (bytes == null) null else bytes to queryDisplayName(appContext, uri)
        }
      }
      if (loaded.isEmpty()) {
        _errorMessage.value = strings.errorMessage(
          AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes),
        )
      } else {
        addRawImages(loaded)
        if (exceededCount && _errorMessage.value == null) {
          _errorMessage.value = strings.errorMessage(
            AttachmentValidationError.CountLimitExceeded(limits.maxCount),
          )
        }
      }
    }
  }

  fun addRawImages(images: List<Pair<ByteArray, String?>>): List<AttachmentDraftItem> {
    if (images.isEmpty()) return emptyList()
    _errorMessage.value = null

    val current = _items.value.toMutableList()
    val added = mutableListOf<AttachmentDraftItem>()
    var firstError: AttachmentValidationError? = null
    var runningCount = current.size
    var runningBytes = current.sumOf { it.byteCount }

    for ((rawBytes, fileName) in images) {
      if (runningCount >= limits.maxCount) {
        firstError = firstError ?: AttachmentValidationError.CountLimitExceeded(limits.maxCount)
        break
      }
      if (rawBytes.isEmpty()) {
        firstError = firstError ?: AttachmentValidationError.EmptyData
        continue
      }
      val normalized = AttachmentWire.normalizePickerImageBytes(rawBytes, limits.maxSingleImageBytes)
      if (normalized == null) {
        val err = if (rawBytes.size > limits.maxSingleImageBytes) {
          AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes)
        } else {
          AttachmentValidationError.UnsupportedFormat
        }
        firstError = firstError ?: err
        continue
      }
      val (bytes, format) = normalized
      if (runningBytes + bytes.size > limits.maxTotalBytes) {
        firstError = firstError ?: AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes)
        continue
      }
      val draft = AttachmentDraftItem(
        bytes = bytes,
        format = format,
        fileName = fileName,
        state = AttachmentUploadState.Ready,
      )
      current.add(draft)
      added.add(draft)
      runningCount += 1
      runningBytes += bytes.size
    }

    if (added.isNotEmpty()) {
      _items.value = current
      if (transport != null) {
        added.forEach { startUpload(it.id) }
      }
    }
    if (firstError != null) {
      _errorMessage.value = strings.errorMessage(firstError)
    }
    return added
  }

  fun remove(id: String) {
    uploadJobs.remove(id)?.cancel()
    val current = _items.value
    val removed = current.firstOrNull { it.id == id } ?: return
    _items.value = current.filterNot { it.id == id }
    val uploadedId = removed.uploadedId
    val activeTransport = transport
    if (uploadedId != null && activeTransport != null) {
      scope.launch(Dispatchers.IO) {
        runCatching { activeTransport.discardAttachment(uploadedId) }
      }
    }
  }

  fun retryUpload(id: String) {
    _errorMessage.value = null
    startUpload(id)
  }

  /**
   * Clears local draft items after the server has accepted `POST /api/v1/commodore/message`.
   * Does not issue `DELETE` because the server has already claimed these IDs.
   */
  fun clearAfterSend() {
    uploadJobs.values.forEach { it.cancel() }
    uploadJobs.clear()
    _items.value = emptyList()
    _errorMessage.value = null
  }

  /**
   * Cancels in-flight uploads and best-effort discards any already-uploaded IDs on the server.
   */
  fun discardAll() {
    uploadJobs.values.forEach { it.cancel() }
    uploadJobs.clear()
    val idsToDiscard = uploadedIds
    _items.value = emptyList()
    _errorMessage.value = null
    val activeTransport = transport
    if (idsToDiscard.isNotEmpty() && activeTransport != null) {
      scope.launch(Dispatchers.IO) {
        idsToDiscard.forEach { id ->
          runCatching { activeTransport.discardAttachment(id) }
        }
      }
    }
  }

  /**
   * Ensures every draft attachment is uploaded and returns ordered server attachment IDs.
   */
  suspend fun prepareAttachmentIdsForSend(): List<String> {
    val snapshot = _items.value
    if (snapshot.isEmpty()) return emptyList()
    if (transport == null) {
      val err = AttachmentValidationError.TransportUnavailable
      _errorMessage.value = strings.errorMessage(err)
      throw err
    }

    val resolved = ArrayList<String>(snapshot.size)
    for (item in snapshot) {
      val existingId = item.uploadedId
      if (existingId != null) {
        resolved.add(existingId)
        continue
      }
      val job = uploadJobs[item.id] ?: startUpload(item.id)
      if (job == null) {
        val err = AttachmentValidationError.UploadFailed
        _errorMessage.value = strings.errorMessage(err)
        throw err
      }
      try {
        resolved.add(job.await())
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (t: Throwable) {
        val mapped = mapError(t)
        _errorMessage.value = strings.errorMessage(mapped)
        throw mapped
      }
    }
    return resolved
  }

  private fun startUpload(itemId: String): Deferred<String>? {
    val item = _items.value.firstOrNull { it.id == itemId } ?: return null
    val activeTransport = transport
    if (activeTransport == null) {
      val err = AttachmentValidationError.TransportUnavailable
      updateState(itemId, AttachmentUploadState.Failed(err))
      _errorMessage.value = strings.errorMessage(err)
      return null
    }

    updateState(itemId, AttachmentUploadState.Uploading)
    uploadJobs.remove(itemId)?.cancel()

    val deferred = scope.async(Dispatchers.IO) {
      try {
        val uploadedId = activeTransport.uploadAttachment(item.bytes, item.format.mimeType)
        finishUploadSuccess(itemId, uploadedId, activeTransport)
        uploadedId
      } catch (cancel: CancellationException) {
        throw cancel
      } catch (t: Throwable) {
        val mapped = mapError(t)
        finishUploadFailure(itemId, mapped)
        throw mapped
      }
    }
    uploadJobs[itemId] = deferred
    return deferred
  }

  private fun finishUploadSuccess(
    itemId: String,
    uploadedId: String,
    activeTransport: AttachmentTransport,
  ) {
    uploadJobs.remove(itemId)
    val stillPresent = _items.value.any { it.id == itemId }
    if (!stillPresent) {
      scope.launch(Dispatchers.IO) {
        runCatching { activeTransport.discardAttachment(uploadedId) }
      }
      return
    }
    updateState(itemId, AttachmentUploadState.Uploaded(uploadedId))
  }

  private fun finishUploadFailure(itemId: String, error: AttachmentValidationError) {
    uploadJobs.remove(itemId)
    if (_items.value.any { it.id == itemId }) {
      updateState(itemId, AttachmentUploadState.Failed(error))
      _errorMessage.value = strings.errorMessage(error)
    }
  }

  private fun updateState(itemId: String, newState: AttachmentUploadState) {
    _items.value = _items.value.map { current ->
      if (current.id == itemId) current.copy(state = newState) else current
    }
  }

  private fun mapError(t: Throwable): AttachmentValidationError =
    (t as? AttachmentValidationError) ?: AttachmentValidationError.UploadFailed

  private fun readBoundedBytes(context: Context, uri: Uri, maxBytes: Int): ByteArray? =
    try {
      context.contentResolver.openInputStream(uri)?.use { stream ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val read = stream.read(buffer)
          if (read <= 0) break
          total += read
          if (total > maxBytes) return null
          out.write(buffer, 0, read)
        }
        out.toByteArray()
      }
    } catch (_: Exception) {
      null
    }

  private fun queryDisplayName(context: Context, uri: Uri): String? =
    try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    } catch (_: Exception) {
      null
    }
}
