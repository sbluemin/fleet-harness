package com.dotobokuri.fleet.nativeapp.attachments

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Owns composer draft attachments on Android: validation, 15-image / 8 MiB budget enforcement,
 * background upload, removal with server discard, and send-time `attachmentIds` preparation.
 */
class AttachmentComposerState(
  private val scope: CoroutineScope,
  val limits: AttachmentLimits = AttachmentLimits.Default,
  transport: AttachmentTransport? = null,
  private val strings: AttachmentStrings = AttachmentStrings(),
  // Editable composers keep originals local until the user chooses to send.
  private val uploadOnAdd: Boolean = true,
) {
  private data class ActiveUpload(
    val attemptId: Long,
    val deferred: Deferred<String>,
  )

  private sealed interface PreparedInput {
    data class Valid(
      val bytes: ByteArray,
      val format: AttachmentImageFormat,
      val fileName: String?,
    ) : PreparedInput

    data class Invalid(val error: AttachmentValidationError) : PreparedInput
  }

  private sealed interface PrepareStep {
    data class AlreadyUploaded(val uploadedId: String) : PrepareStep
    data class AwaitExisting(val deferred: Deferred<String>) : PrepareStep
    data class StartAndAwait(val deferred: Deferred<String>) : PrepareStep
    data class Fail(val error: AttachmentValidationError) : PrepareStep
  }

  private val stateLock = Any()

  private val _items = MutableStateFlow<List<AttachmentDraftItem>>(emptyList())
  val items: StateFlow<List<AttachmentDraftItem>> = _items.asStateFlow()

  private val _errorMessage = MutableStateFlow<String?>(null)
  val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

  @Volatile
  private var transport: AttachmentTransport? = transport
  private val uploadJobs = HashMap<String, ActiveUpload>()
  private var nextAttemptId = 0L
  private val pickerGeneration = java.util.concurrent.atomic.AtomicLong(0L)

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

  fun reportError(message: String) {
    _errorMessage.value = message
  }

  /**
   * Reads picked Android content URIs off the main thread with a bounded stream cap to avoid OOM,
   * then validates and appends them.
   */
  fun addContentUris(context: Context, uris: List<Uri>) = addContentUris(context, uris, null)

  internal fun addContentUris(context: Context, uris: List<Uri>, capture: File?) {
    if (uris.isEmpty()) {
      capture?.delete()
      return
    }
    val slots = remainingSlots
    if (slots <= 0) {
      capture?.delete()
      _errorMessage.value = strings.errorMessage(
        AttachmentValidationError.CountLimitExceeded(limits.maxCount),
      )
      return
    }
    val exceededCount = uris.size > slots
    val boundedUris = uris.take(slots)
    val appContext = context.applicationContext
    val maxReadBytes = AttachmentLimits.MAX_PICKER_INPUT_BYTES
    val expectedGen = pickerGeneration.get()
    scope.launch(Dispatchers.IO) {
      // Keep at most one raw picker stream in memory alongside the accepted draft.
      var failure: String? = null
      for (uri in boundedUris) {
        if (pickerGeneration.get() != expectedGen) return@launch
        val bytes = readBoundedBytes(appContext, uri, maxReadBytes)
        if (bytes == null) {
          failure = if (strings.isKo) "이미지를 읽을 수 없거나 파일이 너무 커요."
            else "The image is unreadable or too large."
          continue
        }
        addRawImagesInternal(listOf(bytes to queryDisplayName(appContext, uri)), expectedGen)
        _errorMessage.value?.let { failure = it }
      }
      synchronized(stateLock) {
        if (pickerGeneration.get() == expectedGen) {
          if (exceededCount) failure = strings.errorMessage(AttachmentValidationError.CountLimitExceeded(limits.maxCount))
          if (failure != null) _errorMessage.value = failure
        }
      }
    }.invokeOnCompletion { capture?.delete() }
  }

  fun addRawImages(images: List<Pair<ByteArray, String?>>): List<AttachmentDraftItem> =
    addRawImagesInternal(images, expectedPickerGeneration = null)

  private fun addRawImagesInternal(
    images: List<Pair<ByteArray, String?>>,
    expectedPickerGeneration: Long?,
  ): List<AttachmentDraftItem> {
    if (images.isEmpty()) return emptyList()

    // Normalize and validate image bytes outside stateLock so decoding/transcoding never blocks state updates.
    val prepared = images.map { (rawBytes, fileName) ->
      if (rawBytes.isEmpty()) {
        PreparedInput.Invalid(AttachmentValidationError.EmptyData)
      } else {
        val normalized = AttachmentWire.normalizePickerImageBytes(rawBytes, limits.maxSingleImageBytes)
        if (normalized == null) {
          val err = if (rawBytes.size > limits.maxSingleImageBytes) {
            AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes)
          } else {
            AttachmentValidationError.UnsupportedFormat
          }
          PreparedInput.Invalid(err)
        } else {
          PreparedInput.Valid(normalized.first, normalized.second, fileName)
        }
      }
    }

    val added = mutableListOf<AttachmentDraftItem>()
    val toStart = mutableListOf<Deferred<String>>()
    synchronized(stateLock) {
      if (expectedPickerGeneration != null && pickerGeneration.get() != expectedPickerGeneration) {
        return emptyList()
      }
      _errorMessage.value = null
      val current = _items.value.toMutableList()
      val activeTransport = transport.takeIf { uploadOnAdd }
      var firstError: AttachmentValidationError? = null
      var runningCount = current.size
      var runningBytes = current.sumOf { it.byteCount }

      for (entry in prepared) {
        if (runningCount >= limits.maxCount) {
          firstError = firstError ?: AttachmentValidationError.CountLimitExceeded(limits.maxCount)
          break
        }
        when (entry) {
          is PreparedInput.Invalid -> {
            firstError = firstError ?: entry.error
          }
          is PreparedInput.Valid -> {
            if (runningBytes + entry.bytes.size > limits.maxTotalBytes) {
              firstError = firstError ?: AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes)
              continue
            }
            val draft = AttachmentDraftItem(
              bytes = entry.bytes,
              format = entry.format,
              fileName = entry.fileName,
              state = if (activeTransport != null) AttachmentUploadState.Uploading else AttachmentUploadState.Ready,
            )
            current.add(draft)
            added.add(draft)
            runningCount += 1
            runningBytes += entry.bytes.size
          }
        }
      }

      if (added.isNotEmpty()) {
        _items.value = current
        if (activeTransport != null) {
          for (draft in added) {
            toStart.add(registerUploadLocked(draft, activeTransport).deferred)
          }
        }
      }
      firstError?.let { _errorMessage.value = strings.errorMessage(it) }
    }

    toStart.forEach { it.start() }
    return added
  }

  /** Replace in place with a fresh local identity so late receipts cannot clear an edited image. */
  internal fun replaceImage(id: String, flattened: ByteArray?): Boolean {
    val old: AttachmentDraftItem
    val previous: Deferred<String>?
    val active: AttachmentTransport?
    val next: Deferred<String>?
    synchronized(stateLock) {
      val current = _items.value.toMutableList()
      val index = current.indexOfFirst { it.id == id }
      if (index < 0) return false
      old = current[index]
      val source = old.original ?: old.copy(state = AttachmentUploadState.Ready)
      val bytes = flattened ?: source.bytes
      val format = AttachmentWire.sniffImageFormat(bytes)
      if (format == null || bytes.size > limits.maxSingleImageBytes ||
        totalBytes - old.byteCount + bytes.size > limits.maxTotalBytes) {
        reportError(strings.errorMessage(if (format == null) AttachmentValidationError.UnsupportedFormat
          else AttachmentValidationError.ByteBudgetExceeded(limits.maxTotalBytes)))
        return false
      }
      active = transport
      val upload = active.takeIf { uploadOnAdd }
      val item = AttachmentDraftItem(
        bytes = bytes, format = format,
        fileName = if (flattened == null) source.fileName else "edited.${format.extension}",
        state = if (upload == null) AttachmentUploadState.Ready else AttachmentUploadState.Uploading,
        original = if (flattened == null) null else source,
      )
      previous = uploadJobs.remove(old.id)?.deferred
      current[index] = item
      _items.value = current
      _errorMessage.value = null
      next = upload?.let { registerUploadLocked(item, it).deferred }
    }
    previous?.cancel()
    old.uploadedId?.let { stale -> scope.launch(Dispatchers.IO) { runCatching { active?.discardAttachment(stale) } } }
    next?.start()
    return true
  }

  fun remove(id: String) {
    val jobToCancel: Deferred<String>?
    val uploadedIdToDiscard: String?
    val activeTransport: AttachmentTransport?
    synchronized(stateLock) {
      val current = _items.value
      val removed = current.firstOrNull { it.id == id } ?: return
      jobToCancel = uploadJobs.remove(id)?.deferred
      _items.value = current.filterNot { it.id == id }
      uploadedIdToDiscard = removed.uploadedId
      activeTransport = transport
    }
    jobToCancel?.cancel()
    if (uploadedIdToDiscard != null && activeTransport != null) {
      scope.launch(Dispatchers.IO) {
        runCatching { activeTransport.discardAttachment(uploadedIdToDiscard) }
      }
    }
  }

  fun retryUpload(id: String) {
    val startedJob = synchronized(stateLock) {
      val item = _items.value.firstOrNull { it.id == id } ?: return
      if (item.state.failure == null || uploadJobs.containsKey(id)) return
      _errorMessage.value = null
      val activeTransport = transport
      if (activeTransport == null) {
        val err = AttachmentValidationError.TransportUnavailable
        updateStateLocked(id, AttachmentUploadState.Failed(err))
        _errorMessage.value = strings.errorMessage(err)
        null
      } else {
        updateStateLocked(id, AttachmentUploadState.Uploading)
        registerUploadLocked(item, activeTransport).deferred
      }
    }
    startedJob?.start()
  }

  /**
   * Clears local draft items after the server has accepted `POST /api/v1/commodore/message`.
   * Does not issue `DELETE` because the server has already claimed these IDs.
   */
  fun clearAfterSend() {
    val jobsToCancel: List<Deferred<String>>
    synchronized(stateLock) {
      pickerGeneration.incrementAndGet()
      jobsToCancel = uploadJobs.values.map { it.deferred }
      uploadJobs.clear()
      _items.value = emptyList()
      _errorMessage.value = null
    }
    jobsToCancel.forEach { it.cancel() }
  }

  /**
   * Removes only the specific server-claimed attachment IDs after a send is accepted,
   * preserving any newly picked or in-flight draft attachments added while the send was running.
   */
  fun clearSentAttachments(sentUploadedIds: Collection<String>) {
    val claimed = sentUploadedIds.toSet()
    if (claimed.isEmpty()) return
    val jobsToCancel: List<Deferred<String>>
    synchronized(stateLock) {
      val current = _items.value
      val toRemove = current.filter { it.uploadedId != null && it.uploadedId in claimed }
      if (toRemove.isEmpty()) return
      val removedItemIds = toRemove.map { it.id }.toSet()
      jobsToCancel = removedItemIds.mapNotNull { uploadJobs.remove(it)?.deferred }
      val remaining = current.filterNot { it.id in removedItemIds }
      _items.value = remaining
      if (remaining.none { it.state.failure != null }) {
        _errorMessage.value = null
      }
    }
    jobsToCancel.forEach { it.cancel() }
  }

  /**
   * Removes only the specific local draft item IDs that were included in a confirmed send
   * (used by local inline-attachment flows such as TaskForce), preserving any newer drafts.
   */
  fun clearSentLocalItems(localItemIds: Collection<String>) {
    val claimed = localItemIds.toSet()
    if (claimed.isEmpty()) return
    val jobsToCancel: List<Deferred<String>>
    synchronized(stateLock) {
      val current = _items.value
      val remaining = current.filterNot { it.id in claimed }
      if (remaining.size == current.size) return
      jobsToCancel = claimed.mapNotNull { uploadJobs.remove(it)?.deferred }
      _items.value = remaining
      if (remaining.none { it.state.failure != null }) {
        _errorMessage.value = null
      }
    }
    jobsToCancel.forEach { it.cancel() }
  }

  /**
   * Cancels in-flight uploads and best-effort discards any already-uploaded IDs on the server.
   */
  fun discardAll() {
    val jobsToCancel: List<Deferred<String>>
    val idsToDiscard: List<String>
    val activeTransport: AttachmentTransport?
    synchronized(stateLock) {
      pickerGeneration.incrementAndGet()
      jobsToCancel = uploadJobs.values.map { it.deferred }
      uploadJobs.clear()
      idsToDiscard = _items.value.mapNotNull { it.uploadedId }
      _items.value = emptyList()
      _errorMessage.value = null
      activeTransport = transport
    }
    jobsToCancel.forEach { it.cancel() }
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
    val snapshotIds = synchronized(stateLock) {
      val current = _items.value
      if (current.isEmpty()) return emptyList()
      if (transport == null) {
        val err = AttachmentValidationError.TransportUnavailable
        _errorMessage.value = strings.errorMessage(err)
        throw err
      }
      current.map { it.id }
    }

    val resolved = ArrayList<String>(snapshotIds.size)
    for (itemId in snapshotIds) {
      val step = synchronized(stateLock) {
        val currentItem = _items.value.firstOrNull { it.id == itemId }
        val existingId = currentItem?.uploadedId
        val active = uploadJobs[itemId]
        val activeTransport = transport
        when {
          currentItem == null -> {
            val err = AttachmentValidationError.UploadFailed
            _errorMessage.value = strings.errorMessage(err)
            PrepareStep.Fail(err)
          }
          existingId != null -> PrepareStep.AlreadyUploaded(existingId)
          active != null -> PrepareStep.AwaitExisting(active.deferred)
          activeTransport == null -> {
            val err = AttachmentValidationError.TransportUnavailable
            updateStateLocked(itemId, AttachmentUploadState.Failed(err))
            _errorMessage.value = strings.errorMessage(err)
            PrepareStep.Fail(err)
          }
          else -> {
            updateStateLocked(itemId, AttachmentUploadState.Uploading)
            PrepareStep.StartAndAwait(registerUploadLocked(currentItem, activeTransport).deferred)
          }
        }
      }

      when (step) {
        is PrepareStep.AlreadyUploaded -> resolved.add(step.uploadedId)
        is PrepareStep.Fail -> throw step.error
        is PrepareStep.AwaitExisting -> resolved.add(awaitUpload(step.deferred))
        is PrepareStep.StartAndAwait -> {
          step.deferred.start()
          resolved.add(awaitUpload(step.deferred))
        }
      }
    }
    return resolved
  }

  private suspend fun awaitUpload(deferred: Deferred<String>): String =
    try {
      deferred.await()
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (t: Throwable) {
      throw mapError(t)
    }

  /**
   * Caller must hold [stateLock]. Creates a lazy upload job bound to a unique attempt token
   * and registers it in [uploadJobs]; caller starts the returned deferred outside [stateLock].
   */
  private fun registerUploadLocked(
    item: AttachmentDraftItem,
    activeTransport: AttachmentTransport,
  ): ActiveUpload {
    val itemId = item.id
    val attemptId = ++nextAttemptId
    val deferred = scope.async(Dispatchers.IO, start = CoroutineStart.LAZY) {
      try {
        val uploadedId = activeTransport.uploadAttachment(item.bytes, item.format.mimeType)
        finishUploadSuccess(itemId, attemptId, uploadedId, activeTransport)
        uploadedId
      } catch (cancel: CancellationException) {
        clearCancelledJob(itemId, attemptId)
        throw cancel
      } catch (t: Throwable) {
        val mapped = mapError(t)
        finishUploadFailure(itemId, attemptId, mapped)
        throw mapped
      }
    }
    val active = ActiveUpload(attemptId = attemptId, deferred = deferred)
    uploadJobs[itemId] = active
    return active
  }

  private fun clearCancelledJob(itemId: String, attemptId: Long) {
    synchronized(stateLock) {
      if (uploadJobs[itemId]?.attemptId == attemptId) {
        uploadJobs.remove(itemId)
      }
    }
  }

  private fun finishUploadSuccess(
    itemId: String,
    attemptId: Long,
    uploadedId: String,
    activeTransport: AttachmentTransport,
  ) {
    // Only unclaimed uploads can reach the stale/removed branch because each server upload mints
    // a unique ID and this completion runs before prepareAttachmentIdsForSend() can observe it.
    val shouldDiscard = synchronized(stateLock) {
      val active = uploadJobs[itemId]
      val stillPresent = _items.value.any { it.id == itemId }
      if (active == null || active.attemptId != attemptId || !stillPresent) {
        true
      } else {
        uploadJobs.remove(itemId)
        updateStateLocked(itemId, AttachmentUploadState.Uploaded(uploadedId))
        false
      }
    }
    if (shouldDiscard) {
      scope.launch(Dispatchers.IO) {
        runCatching { activeTransport.discardAttachment(uploadedId) }
      }
    }
  }

  private fun finishUploadFailure(
    itemId: String,
    attemptId: Long,
    error: AttachmentValidationError,
  ) {
    synchronized(stateLock) {
      val active = uploadJobs[itemId]
      if (active == null || active.attemptId != attemptId) return
      uploadJobs.remove(itemId)
      if (_items.value.any { it.id == itemId }) {
        updateStateLocked(itemId, AttachmentUploadState.Failed(error))
        _errorMessage.value = strings.errorMessage(error)
      }
    }
  }

  private fun updateStateLocked(itemId: String, newState: AttachmentUploadState) {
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
