package com.dotobokuri.fleet.nativeapp.connections

import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsRequest
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentEndpoint
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewData
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentPreviewTarget
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentTransport
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentWire
import com.dotobokuri.fleet.nativeapp.objectives.AgentReadRoute
import com.dotobokuri.fleet.nativeapp.objectives.AgentWriteRoute
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveFileRoute
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveFileTransport
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveModesFetchResult
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveReferenceModesStore
import com.dotobokuri.fleet.nativeapp.conversation.CommodoreEventHub
import com.dotobokuri.fleet.nativeapp.conversation.ConversationQuote
import com.dotobokuri.fleet.nativeapp.data.AvatarLook
import com.dotobokuri.fleet.nativeapp.data.ConsoleEventFrame
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.PinnedAgentChatSocket
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.mongle.MongleSpec
import com.dotobokuri.fleet.nativeapp.openui.MarkdownImageLoader
import com.dotobokuri.fleet.nativeapp.openui.MarkdownImagePolicy
import com.dotobokuri.fleet.nativeapp.settings.SettingsProviderRequest
import com.dotobokuri.fleet.nativeapp.remote.BrowserPreviewResponse
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.RemoteStateStore
import com.dotobokuri.fleet.nativeapp.remote.PreviewResponse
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
import org.json.JSONObject

/** Reads that wait for providers or a CLI outlast the default timeout. */
private const val PROVIDER_READ_TIMEOUT_MS = 45_000

internal enum class ConsoleReadRoute(val path: String, val readTimeoutMs: Int? = null) {
  ADMIRAL_STYLE("/api/v1/admiral/style"),
  STATUS("/api/v1/status"),
  QUOTA("/api/v1/quota/summary", PROVIDER_READ_TIMEOUT_MS),
  CACHED_QUOTA("/api/v1/quota/summary?stale=1", PROVIDER_READ_TIMEOUT_MS),
  REFRESHED_QUOTA("/api/v1/quota/summary?force=1", PROVIDER_READ_TIMEOUT_MS),
  LAUNCH_MODELS("/api/v1/models/roster?target=launch"),
  AGENT_MODELS("/api/v1/models/roster?target=agent"),
  KOREAN_NOTES("/api/v1/updates/release-notes?locale=ko"),
  ENGLISH_NOTES("/api/v1/updates/release-notes?locale=en"),
}

enum class ConsoleRoute(internal val path: String, internal val readTimeoutMs: Int? = null) {
  ADMIRAL_ANSWER_ASK("/api/v1/admiral/answer-ask"),
  ADMIRAL_REPORT_LEVEL("/api/v1/admiral/report-level"),
  ADMIRAL_COORDINATES("/api/v1/admiral/coordinates"),
  ADMIRAL_ROUTINE_TOGGLE("/api/v1/admiral/routine-toggle"),
  ADMIRAL_ROUTINE_REMOVE("/api/v1/admiral/routine-remove"),
  ADMIRAL_STATE("/api/v1/admiral/state"),
  ADMIRAL_STYLE("/api/v1/admiral/style"),
  ADMIRAL_TRANSCRIPT("/api/v1/admiral/transcript"),
  ADMIRAL_MESSAGE("/api/v1/admiral/message"),
  ADMIRAL_STOP("/api/v1/admiral/stop"),
  ADMIRAL_CLEAR("/api/v1/admiral/clear"),
  ADMIRAL_ACKNOWLEDGE("/api/v1/admiral/acknowledge"),
  ADMIRAL_TASK_HISTORY("/api/v1/admiral/task-history"),
  ADMIRAL_COMMAND("/api/v1/admiral/command"),
  ADMIRAL_APPROVAL("/api/v1/admiral/approval"),
  ADMIRAL_PLAN_EDIT("/api/v1/admiral/plan-edit"),
  ADMIRAL_PLAN_UNDO("/api/v1/admiral/plan-undo"),
  ADMIRAL_PLAN_LAUNCH("/api/v1/admiral/plan-launch"),
  ADMIRAL_PLAN_CLOSE("/api/v1/admiral/plan-close"),
  ADMIRAL_ADVANCE("/api/v1/admiral/advance"),
  ADMIRAL_RECALL("/api/v1/admiral/recall"),
  TRANSCRIPT("/api/v1/commodore/transcript"),
  MESSAGE("/api/v1/commodore/message"),
  TASK_FORCE_LIST("/api/v1/taskforce/list"),
  TASK_FORCE_READ("/api/v1/taskforce/read"),
  TASK_FORCE_POST("/api/v1/taskforce/post"),
  EVENTS_TICKET("/api/v1/events/ticket"),
  AGENT_TICKET("/api/v1/agent/ticket"),
  OBJECTIVES_STATE("/api/v1/objectives/state"),
  OBJECTIVES_FINISHED("/api/v1/objectives/finished"),
  OBJECTIVE_ATTACHMENT_REMOVE("/api/v1/objectives/attachment/remove"),
  COMMANDER_MESSAGE("/api/v1/objectives/commander/message"),
  OBJECTIVE_BROADCAST("/api/v1/objectives/conversation/broadcast"),
  COMMANDER_COMPACT("/api/v1/objectives/commander/compact"),
  COMMANDER_STOP("/api/v1/objectives/commander/stop"),
  APPROVALS_LIST("/api/v1/approvals/list"),
  APPROVALS_ANSWER("/api/v1/approvals/answer"),
  COMMODORE_CREATE("/api/v1/commodore/create"),
  TASK_FORCE_CREATE("/api/v1/taskforce/create"),
  COMMODORE_MEMORY("/api/v1/commodore/memory"),
  COMMODORE_ROUTINE_TOGGLE("/api/v1/commodore/routine-toggle"),
  COMMODORE_ROUTINE_REMOVE("/api/v1/commodore/routine-remove"),
  COMMODORE_STOP("/api/v1/commodore/stop"),
  COMMODORE_RETRY("/api/v1/commodore/retry"),
  COMMODORE_RETRY_NEW_SESSION("/api/v1/commodore/retry-new-session"),
  COMMODORE_SKIP_FAILED("/api/v1/commodore/skip-failed"),
  COMMODORE_CLEAR("/api/v1/commodore/clear"),
  COMMODORE_LIST("/api/v1/commodore/list"),
  COMMODORE_ORDER("/api/v1/commodore/order"),
  COMMODORE_SIDEBAR("/api/v1/commodore/sidebar"),
  COMMODORE_ALIAS("/api/v1/commodore/alias"),
  COMMODORE_DESCRIPTION("/api/v1/commodore/description"),
  COMMODORE_COORDINATES("/api/v1/commodore/coordinates"),
  COMMODORE_COMMANDER("/api/v1/commodore/commander"),
  COMMODORE_THEATERS_ADD("/api/v1/commodore/theaters/add"),
  COMMODORE_THEATERS_REMOVE("/api/v1/commodore/theaters/remove"),
  THEATER_FOLDER_LISTINGS("/api/v1/theaters/folder-listings"),
  THEATER_FOLDER_GRANTS("/api/v1/theaters/folder-grants"),
  COMMODORE_DELETE_PREVIEW("/api/v1/commodore/delete-preview"),
  COMMODORE_DELETE("/api/v1/commodore/delete"),
  OBJECTIVE_CREATE("/api/v1/objectives/records"),
  OBJECTIVE_GET("/api/v1/objectives/objective/get"),
  OBJECTIVE_PATCH("/api/v1/objectives/objective/patch"),
  OBJECTIVE_PLAN_REQUEST("/api/v1/objectives/plan/request"),
  COMMANDER_START("/api/v1/objectives/commander/start"),
  COMMANDER_NEXT_CANCEL("/api/v1/objectives/commander/next-cancel"),
  MEMBER_ADD("/api/v1/objectives/member/add"),
  MEMBER_PATCH("/api/v1/objectives/member/patch"),
  MEMBER_REMOVE("/api/v1/objectives/member/remove"),
  MEMBER_NEXT_CANCEL("/api/v1/objectives/member/next-cancel"),
  COMMANDER_STEER("/api/v1/objectives/commander/steer"),
  OBJECTIVE_COMPLETE("/api/v1/objectives/objective/complete"),
  OBJECTIVE_HAND_OFF("/api/v1/objectives/objective/hand-off"),
  OBJECTIVE_EXTEND("/api/v1/objectives/objective/extend"),
  OBJECTIVE_ARCHIVE("/api/v1/objectives/objective/archive"),
  CRITERION_APPROVE("/api/v1/objectives/criterion/approve"),
  CRITERION_APPROVE_ALL("/api/v1/objectives/criterion/approve-all"),
  CRITERION_ANNOTATE("/api/v1/objectives/criterion/annotate"),
  CRITERION_REJECT("/api/v1/objectives/criterion/reject"),
  PERSON_HOLD_RETURN("/api/v1/objectives/person-hold/return"),
  FOLLOWUP_ADOPT("/api/v1/objectives/followup/adopt"),
  FOLLOWUP_DISCARD("/api/v1/objectives/followup/discard"),
  FOLLOWUP_RETRY("/api/v1/objectives/followup/retry"),
  QUOTA_ANTIGRAVITY_REFRESH("/api/v1/quota/antigravity/refresh", PROVIDER_READ_TIMEOUT_MS),
  QUOTA_CODEX_SELECT("/api/v1/quota/codex/select", PROVIDER_READ_TIMEOUT_MS),
  UPDATES_CHECK("/api/v1/updates/check"),
  COMMODORE_STATE("/api/v1/commodore/state"),
  COMMODORE_ASK_ANSWER("/api/v1/commodore/ask/answer"),
  COMMODORE_PLUGINS_GLOBAL_LIST("/api/v1/commodore/plugins/global/list"),
  CHAT_FILE_PREVIEW(com.dotobokuri.fleet.nativeapp.chatfile.ChatFileContract.PATH),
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
  override val sessionKey: String,
  val accessGrade: String,
  private val target: SavedConsole,
  private val client: ConsoleTransport,
  cookies: Map<String, String>,
  private val onRosterEvent: (HomeRosterEvent, String?) -> Unit = { _, _ -> },
  private val onUnauthorized: (Boolean) -> Unit,
  private val onAvatarBook: (Map<String, AvatarLook>) -> Unit = { },
) : AttachmentTransport, MarkdownImageLoader, ObjectiveFileTransport {
  internal val commanderQuotes = java.util.concurrent.ConcurrentHashMap<String, List<ConversationQuote>>()
  private val lifetime = RequestLifetime()
  @Volatile private var credentials = cookies.toMap()
  override val isValid: Boolean get() = lifetime.isValid
  override val consoleOrigin: String get() = target.origin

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
    objectiveReferenceModes.clear()
    commanderQuotes.clear()
    credentials = emptyMap()
  }

  internal val objectiveReferenceModes = ObjectiveReferenceModesStore(
    fetchModes = { ids ->
      if (!isValid || accessGrade != ConsoleEntry.ACCESS_FULL) {
        ObjectiveModesFetchResult.Failed
      } else {
        val response = fetchObjectiveModes(ids)
        ObjectiveReferenceModesStore.parseResponse(response.status, response.body)
      }
    },
  )

  internal val remoteState = RemoteStateStore(accessGrade, ::readRemoteState)
  private val hub by lazy { CommodoreEventHub(this) }
  internal val conversationEvents: CommodoreEventHub?
    get() = if (isValid && accessGrade == ConsoleEntry.ACCESS_FULL) hub else null

  internal fun monitorRemoteState(): () -> Unit {
    if (!isValid || accessGrade != ConsoleEntry.ACCESS_MONITORING) return {}
    return hub.acquireForegroundLease()
  }

  internal suspend fun readRemoteState(feed: RemoteFeed): ConsoleJSONResponse {
    lifetime.checkValid()
    if (!feed.allowed(accessGrade)) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val includePresence = feed == RemoteFeed.USE && accessGrade == ConsoleEntry.ACCESS_FULL
    return perform { request -> pinned.remoteState(target, credentials, feed, request, includePresence) }
  }

  internal suspend fun previewFrame(targetId: String, afterSeq: Long): PreviewResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.previewFrame(target, credentials, targetId, afterSeq, request) }
  }

  internal suspend fun browserPreviewFrame(
    spaceId: String,
    participantId: String,
    tabId: String,
  ): BrowserPreviewResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.browserPreviewFrame(target, credentials, spaceId, participantId, tabId, request) }
  }

  internal suspend fun stopComputerOperator(operatorId: String): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    require(operatorId.isNotBlank()) { "Blank operator id" }
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.stopComputerOperator(target, credentials, operatorId, request) }
  }

  internal suspend fun extendBrowserHandoff(spaceId: String, extendMs: Long = 120_000L): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    require(spaceId.isNotBlank()) { "Blank space id" }
    require(extendMs > 0L) { "Non-positive extendMs" }
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.extendBrowserHandoff(target, credentials, spaceId, extendMs, request) }
  }

  // Capture credentials only during collection. Cancelling this subscription also
  // cancels an idle socket, without cancelling the caller's parent scope.
  internal fun eventFrames(ticket: String): Flow<ConsoleEventFrame> = flow {
    lifetime.checkValid()
    if (!RemoteFeed.USE.allowed(accessGrade)) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    coroutineScope {
      val subscription = currentCoroutineContext().job
      val unregister = onInvalidate { subscription.cancel() }
      try {
        lifetime.checkValid()
        pinned.eventFrames(target, credentials, ticket).collect { frame ->
          lifetime.checkValid()
          if (accessGrade == ConsoleEntry.ACCESS_MONITORING && frame is ConsoleEventFrame.Text) {
            val event = JSONObject(frame.value).optString("event")
            if (event != RemoteFeed.USE.event && event != RemoteFeed.BROWSER.event) return@collect
          }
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
    val sends = route == ConsoleRoute.MESSAGE || route == ConsoleRoute.TASK_FORCE_POST
    val optionalSendId = route == ConsoleRoute.COMMANDER_MESSAGE || route == ConsoleRoute.OBJECTIVE_BROADCAST
    require(optionalSendId || sends == (clientSendId != null))
    return perform { request -> client.post(target, credentials, route, body, clientSendId, request) }
  }

  internal suspend fun archiveRecords(call: ArchiveRecordsRequest): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.archiveRecords(target, credentials, call, request) }
  }

  internal suspend fun fetchObjectiveModes(ids: List<String>): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.objectiveModes(target, credentials, ids, request) }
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

  /**
   * The stored avatar book, read fresh for the look editor so it never starts from a fallback face and
   * writes it over a look the roster had not loaded yet.
   */
  internal suspend fun readAvatarBook(): Map<String, AvatarLook> {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val transport = client as? ConsoleAvatarTransport ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val response = perform { request -> transport.readAvatars(target, credentials, request) }
    avatarStatus(response.status)
    val book = FleetRemoteClient.parseAvatarBookResponse(response.body.decodeToString())
    lifetime.checkValid()
    onAvatarBook(book)
    return book
  }

  /**
   * The look editor's only write: `PUT /api/v1/avatars` `set` for this commodore's own avatar key, on this
   * login only. A promoted base keeps its signature color, so its tone must be null. The saved book is
   * handed to the home roster at once (header, list and detail redraw without waiting for the next read)
   * and returned; a response that did not store exactly this look is a failure, not a success.
   */
  internal suspend fun setCommodoreLook(commodoreId: String, base: Int, tone: String?): Map<String, AvatarLook> {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val key = MongleSpec.commodoreAvatarKey(commodoreId)
    require(AVATAR_COMMODORE_KEY.matches(key)) { "Invalid commodore" }
    require(base in 1..AVATAR_MAX_BASE) { "Invalid base" }
    require(tone == null || (base <= AVATAR_PLAIN_BASES && tone in AVATAR_TONES)) { "Invalid tone" }
    val transport = client as? ConsoleAvatarTransport ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val body = JSONObject()
      .put("mode", "set")
      .put("key", key)
      .put("base", base)
      .put("tone", tone ?: JSONObject.NULL)
      .toString()
    val response = perform { request -> transport.writeAvatars(target, credentials, body, request) }
    avatarStatus(response.status)
    val book = FleetRemoteClient.parseAvatarBookResponse(response.body.decodeToString())
    val saved = book[key]
    if (saved == null || saved.base != base || saved.tone != tone) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    lifetime.checkValid()
    onAvatarBook(book)
    return book
  }

  private fun avatarStatus(status: Int) {
    when (status) {
      in 200..299 -> Unit
      403 -> throw FleetException(FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
      429 -> throw FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS, httpStatus = 429)
      503 -> throw FleetException(FleetErrorCode.SERVER_BUSY, httpStatus = 503)
      else -> throw FleetException(FleetErrorCode.UNREACHABLE, httpStatus = status)
    }
  }

  internal suspend fun readAdmiralStyle() = consoleRead(ConsoleReadRoute.ADMIRAL_STYLE)

  internal suspend fun readConsoleStatus() = consoleRead(ConsoleReadRoute.STATUS)

  internal suspend fun readQuotaSummary(force: Boolean = false) =
    consoleRead(if (force) ConsoleReadRoute.REFRESHED_QUOTA else ConsoleReadRoute.QUOTA)

  internal suspend fun readCachedQuotaSummary() = consoleRead(ConsoleReadRoute.CACHED_QUOTA)

  internal suspend fun sendProviderRequest(call: SettingsProviderRequest): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.providerRequest(target, credentials, call, request) }
  }

  internal suspend fun readModelRoster(target: String = "launch") =
    consoleRead(if (target == "agent") ConsoleReadRoute.AGENT_MODELS else ConsoleReadRoute.LAUNCH_MODELS)

  internal suspend fun readReleaseNotes(locale: String) =
    consoleRead(if (locale == "ko") ConsoleReadRoute.KOREAN_NOTES else ConsoleReadRoute.ENGLISH_NOTES)

  internal suspend fun readAgentSettings(): ConsoleJSONResponse = agentSettings(null)

  internal suspend fun writeModelPoolSettings(body: ByteArray): ConsoleJSONResponse {
    val text = body.decodeToString(throwOnInvalidSequence = true)
    val parsed = JSONObject(text)
    require(parsed.length() == 1 && parsed.has("modelPool") && parsed.optJSONObject("modelPool") != null) {
      "Invalid modelPool patch"
    }
    return agentSettings(text)
  }

  private suspend fun agentSettings(body: String?): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.agentSettings(target, credentials, body, request) }
  }

  private suspend fun consoleRead(route: ConsoleReadRoute): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.consoleRead(target, credentials, route, request) }
  }

  internal suspend fun agentRead(route: AgentReadRoute): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.agentRead(target, credentials, route, request) }
  }

  internal suspend fun agentWrite(route: AgentWriteRoute, body: ByteArray): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.agentWrite(target, credentials, route, body, request) }
  }

  internal fun openAgentChatSocket(ticket: String): PinnedAgentChatSocket {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    val raw = pinned.openAgentChatSocket(target, credentials, ticket)
    val scopedFrames = flow {
      lifetime.checkValid()
      coroutineScope {
        val subscription = currentCoroutineContext().job
        val unregister = onInvalidate {
          raw.close()
          subscription.cancel()
        }
        try {
          lifetime.checkValid()
          raw.frames.collect { frame ->
            lifetime.checkValid()
            emit(frame)
          }
        } finally {
          unregister()
        }
      }
    }
    return PinnedAgentChatSocket(
      frames = scopedFrames,
      sendBlock = { text -> isValid && raw.send(text) },
      closeBlock = raw::close,
    )
  }

  override suspend fun objectiveFileRead(route: ObjectiveFileRoute): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request -> pinned.objectiveFileRead(target, credentials, route, request) }
  }

  private suspend fun <T> perform(operation: (RequestLifetime) -> T): T {
    val request = RequestLifetime()
    val unregister = onInvalidate(request::cancel)
    try {
      val result = withContext(Dispatchers.IO) {
        suspendCancellableCoroutine<T> { continuation ->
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

  internal suspend fun uploadObjectiveImage(objectiveId: String, name: String, bytes: ByteArray): ConsoleJSONResponse {
    val format = requireNotNull(AttachmentWire.sniffImageFormat(bytes))
    return attachmentRequest(AttachmentEndpoint.ObjectiveUpload(objectiveId, name), body = bytes, contentType = format.mimeType)
  }

  override suspend fun uploadAttachment(bytes: ByteArray, mimeType: String): String {
    val res = attachmentRequest(AttachmentEndpoint.Upload, body = bytes, contentType = mimeType)
    return AttachmentWire.decodeUploadId(status = res.status, body = res.body)
  }

  override suspend fun discardAttachment(id: String) {
    require(AttachmentWire.isValidAttachmentId(id)) { "Invalid attachment id" }
    val res = attachmentRequest(AttachmentEndpoint.Discard(id))
    when (res.status) {
      in 200..299 -> Unit
      403 -> throw FleetException(FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
      429 -> throw FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS, httpStatus = 429)
      503 -> throw FleetException(FleetErrorCode.SERVER_BUSY, httpStatus = 503)
      else -> throw FleetException(FleetErrorCode.UNREACHABLE, httpStatus = res.status)
    }
  }

  override suspend fun fetchAttachmentPreview(target: AttachmentPreviewTarget): AttachmentPreviewData {
    val res = attachmentRequest(AttachmentEndpoint.Preview(target))
    return when (res.status) {
      in 200..299 -> {
        if (res.body.isEmpty()) throw FleetException(FleetErrorCode.INVALID_RESPONSE, httpStatus = res.status)
        AttachmentPreviewData(bytes = res.body)
      }
      403 -> throw FleetException(FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
      429 -> throw FleetException(FleetErrorCode.TOO_MANY_ATTEMPTS, httpStatus = 429)
      503 -> throw FleetException(FleetErrorCode.SERVER_BUSY, httpStatus = 503)
      else -> throw FleetException(FleetErrorCode.UNREACHABLE, httpStatus = res.status)
    }
  }

  override suspend fun fetchConsoleImage(pathAndQuery: String): ByteArray? {
    if (!isValid || accessGrade != ConsoleEntry.ACCESS_FULL) return null
    if (!MarkdownImagePolicy.isSafeConsolePath(pathAndQuery)) return null
    val pinned = client as? FleetRemoteClient ?: return null
    val res = perform { request -> pinned.fetchConsoleImage(target, credentials, pathAndQuery, request) }
    if (res.status !in 200..299 || res.body.isEmpty()) return null
    if (AttachmentWire.sniffImageFormat(res.body) == null) return null
    return res.body
  }

  private suspend fun attachmentRequest(
    endpoint: AttachmentEndpoint,
    body: ByteArray? = null,
    contentType: String? = null,
  ): ConsoleJSONResponse {
    lifetime.checkValid()
    if (accessGrade != ConsoleEntry.ACCESS_FULL) throw FleetException(FleetErrorCode.ACCESS_DENIED)
    val pinned = client as? FleetRemoteClient ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
    return perform { request ->
      pinned.attachmentRequest(target, credentials, endpoint, body = body, contentType = contentType, request = request)
    }
  }
}

private val AVATAR_COMMODORE_KEY = Regex("^theater:commodore:[A-Za-z0-9._:-]{1,150}$")
private const val AVATAR_PLAIN_BASES = 15
private const val AVATAR_MAX_BASE = 18
private val AVATAR_TONES = setOf("crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose")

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
