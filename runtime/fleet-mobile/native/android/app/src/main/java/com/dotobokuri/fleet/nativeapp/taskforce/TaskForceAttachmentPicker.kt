package com.dotobokuri.fleet.nativeapp.taskforce

import android.net.Uri
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal data class TaskForcePickSnapshot(
  val requestId: UUID,
  val sessionKey: String,
  val consoleId: String,
  val accountKey: String,
  val roomId: String,
  val savedDraftText: String,
  val savedDraftImages: List<Pair<ByteArray, String?>>,
  val savedRecipientIds: List<String>,
  val returnedUris: List<Uri>? = null,
  val completed: Boolean = false,
)

/**
 * Holds one-shot TaskForce photo-picker request/result state in a stable parent scope
 * (`CommodoresScreen`) while `TaskForceRoomScreen` is concealed during transient
 * system PhotoPicker focus loss. Never relaxes conceal/permission/focus gates.
 *
 * Launcher binding invariant:
 * - At most one OS picker launch may be in flight at a time (`inFlightLaunch`).
 * - Calling [clear] (on session/account/room switch, read-only, manager sheet, room close,
 *   or invalidation) marks any in-flight launch as abandoned and clears [_pending], so its
 *   late OS ActivityResult callback can NEVER attach to a subsequent request.
 */
internal class TaskForceAttachmentPickCoordinator {
  private data class InFlightLaunch(
    val requestId: UUID,
    var abandoned: Boolean = false,
  )

  private var inFlightLaunch: InFlightLaunch? = null

  private val _pending = MutableStateFlow<TaskForcePickSnapshot?>(null)
  val pending: StateFlow<TaskForcePickSnapshot?> = _pending.asStateFlow()

  val isLaunchInFlight: Boolean
    get() = inFlightLaunch != null

  /**
   * Starts a new picker request if no OS picker launch is currently in flight.
   * Returns `null` if an earlier launch has not yet returned from the OS.
   */
  fun beginPick(
    sessionKey: String,
    consoleId: String,
    accountKey: String,
    roomId: String,
    draftText: String,
    draftImages: List<Pair<ByteArray, String?>>,
    recipientIds: List<String>,
  ): UUID? {
    if (inFlightLaunch != null) return null
    val requestId = UUID.randomUUID()
    inFlightLaunch = InFlightLaunch(requestId = requestId, abandoned = false)
    _pending.value = TaskForcePickSnapshot(
      requestId = requestId,
      sessionKey = sessionKey,
      consoleId = consoleId,
      accountKey = accountKey,
      roomId = roomId,
      savedDraftText = draftText,
      savedDraftImages = draftImages.toList(),
      savedRecipientIds = recipientIds.toList(),
      returnedUris = null,
      completed = false,
    )
    return requestId
  }

  /**
   * Called if `ActivityResultLauncher.launch(...)` throws synchronously before handing off to OS.
   */
  fun onLaunchFailed(requestId: UUID) {
    if (inFlightLaunch?.requestId == requestId) {
      inFlightLaunch = null
    }
    if (_pending.value?.requestId == requestId) {
      _pending.value = null
    }
  }

  /**
   * Receives the OS ActivityResult callback for the single currently in-flight launch.
   * If that launch was abandoned by [clear] (room exit, session/console/account change,
   * read-only, manager sheet), the returned URIs are discarded completely.
   */
  fun onLauncherCallback(uris: List<Uri>) {
    val active = inFlightLaunch ?: return
    inFlightLaunch = null
    if (active.abandoned) return
    val current = _pending.value ?: return
    if (current.requestId != active.requestId) return
    if (uris.isEmpty() && current.savedDraftText.isEmpty() && current.savedDraftImages.isEmpty() && current.savedRecipientIds.isEmpty()) {
      _pending.value = null
      return
    }
    _pending.value = current.copy(
      returnedUris = uris.toList(),
      completed = true,
    )
  }

  fun consumeIfMatching(
    sessionKey: String,
    consoleId: String,
    accountKey: String,
    roomId: String,
  ): TaskForcePickSnapshot? {
    val current = _pending.value ?: return null
    if (!current.completed) return null
    if (
      current.sessionKey != sessionKey ||
      current.consoleId != consoleId ||
      current.accountKey != accountKey ||
      current.roomId != roomId
    ) {
      _pending.value = null
      return null
    }
    _pending.value = null
    return current
  }

  fun clear() {
    inFlightLaunch?.abandoned = true
    _pending.value = null
  }
}
