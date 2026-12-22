package com.dotobokuri.fleet.nativeapp.taskforce

import android.net.Uri
import com.dotobokuri.fleet.nativeapp.attachments.ImagePickResult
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
  val result: ImagePickResult? = null,
)

/**
 * Holds one-shot TaskForce image picker request/result state in a stable parent scope
 * (`CommodoresScreen`) while `TaskForceRoomScreen` is concealed during transient
 * system picker and camera focus loss. Drafts live in the login-scoped store. Never relaxes conceal/permission/focus gates.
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
      result = null,
    )
    return requestId
  }

  /**
   * Receives the OS ActivityResult callback for the single currently in-flight launch.
   * If that launch was abandoned by [clear] (room exit, session/console/account change,
   * read-only, manager sheet), the returned URIs are discarded completely.
   */
  fun onLauncherCallback(uris: List<Uri>) = onLauncherCallback(ImagePickResult(uris))

  fun onLauncherCallback(result: ImagePickResult) {
    val active = inFlightLaunch
    inFlightLaunch = null
    val current = _pending.value
    if (active == null || active.abandoned || current == null || current.requestId != active.requestId) {
      result.capture?.delete()
      return
    }
    _pending.value = current.copy(result = result)
  }

  fun consumeIfMatching(
    sessionKey: String,
    consoleId: String,
    accountKey: String,
    roomId: String,
  ): TaskForcePickSnapshot? {
    val current = _pending.value ?: return null
    if (current.result == null) return null
    if (
      current.sessionKey != sessionKey ||
      current.consoleId != consoleId ||
      current.accountKey != accountKey ||
      current.roomId != roomId
    ) {
      clear()
      return null
    }
    _pending.value = null
    return current
  }

  fun clear() {
    _pending.value?.result?.capture?.delete()
    inFlightLaunch?.abandoned = true
    _pending.value = null
  }
}
