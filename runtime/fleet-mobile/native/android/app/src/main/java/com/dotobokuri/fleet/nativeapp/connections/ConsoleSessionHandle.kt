package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsRequest
import com.dotobokuri.fleet.nativeapp.commanderchat.AgentReadRoute
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.data.ConsoleEventFrame
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.job
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

enum class ConsoleRoute(internal val path: String) {
  TRANSCRIPT("/api/v1/commodore/transcript"),
  MESSAGE("/api/v1/commodore/message"),
  TASK_FORCE_LIST("/api/v1/taskforce/list"),
  TASK_FORCE_READ("/api/v1/taskforce/read"),
  TASK_FORCE_POST("/api/v1/taskforce/post"),
  EVENTS_TICKET("/api/v1/events/ticket"),
  OBJECTIVES_STATE("/api/v1/objectives/state"),
  AGENT_TICKET("/api/v1/agent/ticket"),
  COMMANDER_MESSAGE("/api/v1/objectives/commander/message"),
  CONVERSATION_BROADCAST("/api/v1/objectives/conversation/broadcast"),
  COMMANDER_STOP("/api/v1/objectives/commander/stop"),
  APPROVALS_LIST("/api/v1/approvals/list"),
  APPROVALS_ANSWER("/api/v1/approvals/answer"),
  COMMODORE_STATE("/api/v1/commodore/state"),
  COMMODORE_ASK_ANSWER("/api/v1/commodore/ask/answer"),
}

class ConsoleJSONResponse(val status: Int, val body: ByteArray)

private val displayPatches = setOf(
  """{"language":"auto"}""", """{"language":"ko"}""", """{"language":"en"}""",
  """{"lightMotion":true}""", """{"lightMotion":false}""",
)

/** Notifications carry no transcript content. Only GAP and READY are session-wide. */
internal enum class HomeRosterEvent { CLEARED, REMOVED, FORBIDDEN, NOT_FOUND, CHANGED, GAP, READY }

/** A capability for one login, never a lookup of whichever console is now active. */
class ConsoleSessionHandle internal constructor(
  val activeConsoleId: String,
  val accountKey: String,
  val sessionKey: String,
  val accessGrade: String,
  private val target: SavedConsole,
  private val client: ConsoleTransport,
  cookies: Map<String, String>,
  private val onRosterEvent: (HomeRosterEvent, String?) -> Unit = { _, _ -> },
  private val onUnauthorized: (Boolean) -> Unit,
) {
  private val lifetime = RequestLifetime()
  @Volatile private var credentials = cookies.toMap()
  val isValid: Boolean get() = lifetime.isValid

  internal fun reportRosterEvent(event: HomeRosterEvent, commodoreId: String? = null) {
    if (!isValid || accessGrade != ConsoleEntry.ACCESS_FULL) return
    when (event) {
      HomeRosterEvent.GAP, HomeRosterEvent.READY -> if (commodoreId != null) return
      else -> if (commodoreId.isNullOrBlank()) return
    }
    onRosterEvent(event, commodoreId)
  }

  fun onInvalidate(cancel: () -> Unit): () -> Unit = lifetime.register(cancel)

  internal fun invalidate() {
    lifetime.cancel()
    credentials = emptyMap()
  }

  internal val conversationEvents: CommodoreEventHub? by lazy {
    if (isValid && accessGrade == ConsoleEntry.ACCESS_FULL) CommodoreEventHub(this) else null
  }

  // Capture credentials only during collection. Cancelling this subscription also
  // cancels an idle socket, without cancelling the caller's parent scope.
  internal fun eventFrames(ticket: String, chat: Boolean = false): Flow<ConsoleEventFrame> = flow {
    lifetime.checkValid()
    if (accessGrade != "full") throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    coroutineScope {
      val subscription = currentCoroutineContext().job
      val unregister = onInvalidate { subscription.cancel() }
      try {
        lifetime.checkValid()
        pinned.eventFrames(target, credentials, ticket, chat).collect { frame ->
          lifetime.checkValid()
          emit(frame)
        }
      } finally {
        unregister()
      }
    }
  }

  suspend fun post(route: ConsoleRoute, body: ByteArray, clientSendId: UUID? = null): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != "full" && !(accessGrade == "monitoring" && route == ConsoleRoute.EVENTS_TICKET)) {
      throw FleetException(FleetErrorCode.ACCESS_DENIED)
    }
    val sends = route == ConsoleRoute.MESSAGE || route == ConsoleRoute.COMMANDER_MESSAGE ||
      route == ConsoleRoute.CONVERSATION_BROADCAST || route == ConsoleRoute.TASK_FORCE_POST
    require(sends == (clientSendId != null))
    return perform { request -> client.post(target, credentials, route, body, clientSendId, request) }
  }

  internal suspend fun archiveRecords(call: ArchiveRecordsRequest): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.archiveRecords(target, credentials, call, request) }
  }

  internal suspend fun readDisplaySettings(): ConsoleJSONResponse = displaySettings(null)

  internal suspend fun writeDisplaySetting(body: ByteArray): ConsoleJSONResponse {
    // The endpoint also controls unrelated console settings. Only accept our five canonical patches.
    val patch = body.decodeToString(throwOnInvalidSequence = true)
    require(patch in displayPatches) { "Invalid display preference" }
    return displaySettings(patch)
  }

  private suspend fun displaySettings(patch: String?): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val transport = client as? ConsoleDisplayTransport ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> transport.displaySettings(target, credentials, patch, request) }
  }

  internal suspend fun agentRead(route: AgentReadRoute): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.agentRead(target, credentials, route, request) }
  }

  private suspend fun perform(operation: (RequestLifetime) -> ConsoleJSONResponse): ConsoleJSONResponse {
    val request = RequestLifetime()
    val unregister = onInvalidate(request::cancel)
    try {
      val result = withContext(Dispatchers.IO) {
        suspendCancellableCoroutine<ConsoleJSONResponse> { continuation ->
          continuation.invokeOnCancellation { request.cancel() }
          continuation.resumeWith(runCatching {
            request.checkValid()
            operation(request)
          })
        }
      }
      lifetime.checkValid()
      return result
    } catch (error: FleetException) {
      lifetime.checkValid()
      if (error.code == FleetErrorCode.UNAUTHORIZED || error.code == FleetErrorCode.SESSION_ENDED) {
        withContext(Dispatchers.Main.immediate) {
          lifetime.checkValid()
          invalidate()
          onUnauthorized(error.code == FleetErrorCode.SESSION_ENDED)
        }
      }
      throw error
    } finally {
      unregister()
    }
  }
}

/** Late registrations cancel immediately; callbacks may detach themselves without taking the lock twice. */
internal class RequestLifetime {
  private var callbacks: MutableMap<Any, () -> Unit>? = mutableMapOf()
  val isValid: Boolean get() = synchronized(this) { callbacks != null }

  fun checkValid() {
    if (!isValid) throw CancellationException("Console session closed")
  }

  fun register(cancel: () -> Unit): () -> Unit {
    val key = Any()
    val added = synchronized(this) { callbacks?.apply { put(key, cancel) } != null }
    if (!added) cancel()
    return { synchronized(this) { callbacks?.remove(key) } }
  }

  fun cancel() {
    val pending = synchronized(this) { callbacks.also { callbacks = null } }
    pending?.values?.forEach { it() }
  }
}
