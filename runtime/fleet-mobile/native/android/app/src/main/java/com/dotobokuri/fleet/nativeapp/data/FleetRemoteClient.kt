package com.dotobokuri.fleet.nativeapp.data

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.archivesearch.ArchiveRecordsRequest
import com.dotobokuri.fleet.nativeapp.attachments.AttachmentEndpoint
import com.dotobokuri.fleet.nativeapp.openui.MarkdownImagePolicy
import com.dotobokuri.fleet.nativeapp.objectives.AgentReadRoute
import com.dotobokuri.fleet.nativeapp.objectives.AgentWriteRoute
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveFileRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleReadRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoster
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.handoff.ObjectiveHandoffProtocol
import com.dotobokuri.fleet.nativeapp.presence.PresenceProtocol
import com.dotobokuri.fleet.nativeapp.settings.SettingsProviderRequest
import java.util.UUID
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Socket
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import com.dotobokuri.fleet.nativeapp.remote.BROWSER_PREVIEW_REQUEST_TIMEOUT_MS
import com.dotobokuri.fleet.nativeapp.remote.BrowserPreviewResponse
import com.dotobokuri.fleet.nativeapp.remote.RemoteFeed
import com.dotobokuri.fleet.nativeapp.remote.PreviewResponse
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLSession
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

data class JoinResult(
  val cookies: Map<String, String>,
  val access: String?,
)

data class CommodoreListResult(
  val commodores: List<CommodoreItem>,
  val cookies: Map<String, String>,
  val order: List<String> = emptyList(),
  val sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
)

data class CommodoreListSnapshot(
  val commodores: List<CommodoreItem>,
  val order: List<String> = emptyList(),
  val sidebarLayout: CommodoreSidebarLayout = CommodoreSidebarLayout.EMPTY,
)

internal class FleetRemoteClient(
  private val timeoutMs: Int = DEFAULT_TIMEOUT_MS,
) : com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport,
    com.dotobokuri.fleet.nativeapp.connections.ConsoleDisplayTransport,
    com.dotobokuri.fleet.nativeapp.connections.ConsoleAvatarTransport {
  override fun join(
    target: SavedConsole,
    token: String?,
    deviceName: String,
    existingCookies: Map<String, String>,
  ): JoinResult {
    val payload = JSONObject().apply {
      if (token != null) put("token", token)
      put("device", deviceName)
    }.toString()

    val response = execute(
      target = target,
      url = target.joinUrl,
      method = "POST",
      body = payload,
      cookies = existingCookies,
      includeOrigin = false,
    )

    return when (response.code) {
      in 200..299 -> {
        val access = try {
          response.body?.let {
            when (val value = JSONObject(it).optString("access")) {
              "full", "monitoring" -> value
              else -> null
            }
          }
        } catch (_: Exception) {
          null
        }
        JoinResult(cookies = response.cookies, access = access ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
      }
      401 -> throw FleetException(
        code = if (token == null) response.authError() else FleetErrorCode.TOKEN_REJECTED,
        httpStatus = 401,
      )
      403 -> throw FleetException(code = FleetErrorCode.HOST_MISMATCH, httpStatus = 403)
      409 -> {
        if (token == null) throw FleetException(FleetErrorCode.SESSION_ENDED, 409)
        val errorCode = response.errorCode()
        if (errorCode == "paired_device_limit") {
          throw FleetException(code = FleetErrorCode.PAIRED_DEVICE_LIMIT, httpStatus = 409)
        }
        throw FleetException(code = FleetErrorCode.UNREACHABLE, httpStatus = 409)
      }
      429 -> throw FleetException(
        code = FleetErrorCode.TOO_MANY_ATTEMPTS,
        httpStatus = 429,
        retryAfterSeconds = response.retryAfterSeconds,
      )
      503 -> throw FleetException(
        code = FleetErrorCode.SERVER_BUSY,
        httpStatus = 503,
        retryAfterSeconds = response.retryAfterSeconds,
      )
      else -> throw FleetException(code = FleetErrorCode.UNREACHABLE, httpStatus = response.code)
    }
  }

  fun archiveRecords(target: SavedConsole, cookies: Map<String, String>,
                     call: ArchiveRecordsRequest,
                     request: RequestLifetime): ConsoleJSONResponse {
    val response = executeRaw(
      target = target,
      url = target.origin + call.path,
      method = call.method,
      body = call.body?.toByteArray(Charsets.UTF_8),
      contentType = if (call.body != null) "application/json" else null,
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = maxResponseBytesFor(call),
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  override fun displaySettings(target: SavedConsole, cookies: Map<String, String>, patch: String?,
                               request: RequestLifetime): ConsoleJSONResponse {
    val response = execute(target, target.origin + "/api/v1/settings/global", if (patch == null) "GET" else "PUT",
      patch, cookies, includeOrigin = true, request = request)
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body.orEmpty().toByteArray())
  }

  override fun readAvatars(target: SavedConsole, cookies: Map<String, String>,
                           request: RequestLifetime): ConsoleJSONResponse {
    val response = execute(target, target.avatarsUrl, "GET", null, cookies, includeOrigin = false, request = request)
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body.orEmpty().toByteArray())
  }

  override fun writeAvatars(target: SavedConsole, cookies: Map<String, String>, body: String,
                            request: RequestLifetime): ConsoleJSONResponse {
    // A write: the server's origin-write gate needs Origin, unlike the background GET.
    val response = execute(target, target.avatarsUrl, "PUT", body, cookies, includeOrigin = true, request = request)
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body.orEmpty().toByteArray())
  }

  internal fun remoteState(
    target: SavedConsole,
    cookies: Map<String, String>,
    feed: RemoteFeed,
    request: RequestLifetime,
    includePresence: Boolean = false,
  ): ConsoleJSONResponse {
    val headers = buildMap {
      put("Cache-Control", "no-store")
      if (includePresence) {
        put(PresenceProtocol.NEGOTIATION_HEADER, PresenceProtocol.ANDROID_NEGOTIATION_VALUE)
      }
    }
    val response = executeRaw(
      target, target.origin + feed.path, "GET", null, null, "application/json", cookies,
      includeOrigin = true, maxResponseBytes = MAX_RESPONSE_BODY_BYTES, request = request,
      extraHeaders = headers,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: byteArrayOf())
  }

  internal fun previewFrame(
    target: SavedConsole, cookies: Map<String, String>, targetId: String, afterSeq: Long, request: RequestLifetime,
  ): PreviewResponse {
    val encoded = encodeUriComponent(targetId)
    val url = target.origin + "/api/v1/computer-preview/frame?target=$encoded&afterSeq=$afterSeq"
    val response = executeRaw(
      target, url, "GET", null, null, "image/jpeg", cookies,
      includeOrigin = true, maxResponseBytes = 256 * 1024, request = request, readTimeoutMs = 15_000,
      extraHeaders = mapOf("Cache-Control" to "no-store"),
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return PreviewResponse(response.code, response.body, response.previewSeq, response.previewAgeMs)
  }

  internal fun browserPreviewFrame(
    target: SavedConsole,
    cookies: Map<String, String>,
    spaceId: String,
    participantId: String,
    tabId: String,
    request: RequestLifetime,
  ): BrowserPreviewResponse {
    requireSafeToken(spaceId)
    requireSafeToken(participantId)
    requireSafeToken(tabId)
    val encodedSpace = encodeUriComponent(spaceId)
    val encodedParticipant = encodeUriComponent(participantId)
    val encodedTab = encodeUriComponent(tabId)
    val url = target.origin +
      "/api/v1/browser/objectives/$encodedSpace/preview-frame?participantId=$encodedParticipant&tabId=$encodedTab"
    val response = executeRaw(
      target = target,
      url = url,
      method = "GET",
      body = null,
      contentType = null,
      accept = "image/jpeg",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_BROWSER_PREVIEW_BYTES,
      extraHeaders = mapOf(
        "Cache-Control" to "no-store",
        PresenceProtocol.NEGOTIATION_HEADER to PresenceProtocol.ANDROID_NEGOTIATION_VALUE,
      ),
      request = request,
      readTimeoutMs = BROWSER_PREVIEW_REQUEST_TIMEOUT_MS,
      connectTimeoutMs = BROWSER_PREVIEW_REQUEST_TIMEOUT_MS,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    val errorCode = if (response.code != 200) {
      runCatching {
        response.bodyUtf8()?.let { JSONObject(it).optString("error").takeIf(String::isNotBlank) }
      }.getOrNull()
    } else {
      null
    }
    return BrowserPreviewResponse(
      status = response.code,
      bytes = if (response.code == 200) response.body else null,
      errorCode = errorCode,
    )
  }

  internal fun stopComputerOperator(
    target: SavedConsole,
    cookies: Map<String, String>,
    operatorId: String,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    require(operatorId.isNotBlank()) { "Blank operator id" }
    val body = JSONObject().put("id", operatorId).toString().encodeToByteArray()
    val response = executeRaw(
      target = target,
      url = target.origin + "/api/v1/computer-use/stop-operator",
      method = "POST",
      body = body,
      contentType = "application/json",
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      extraHeaders = mapOf(
        PresenceProtocol.NEGOTIATION_HEADER to PresenceProtocol.ANDROID_NEGOTIATION_VALUE,
      ),
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  internal fun extendBrowserHandoff(
    target: SavedConsole,
    cookies: Map<String, String>,
    spaceId: String,
    extendMs: Long,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    require(spaceId.isNotBlank()) { "Blank space id" }
    require(extendMs > 0L) { "Non-positive extendMs" }
    val body = JSONObject()
      .put("spaceId", spaceId)
      .put("action", "extend")
      .put("extendMs", extendMs)
      .toString()
      .encodeToByteArray()
    val response = executeRaw(
      target = target,
      url = target.origin + "/api/v1/browser/objectives/global/control",
      method = "POST",
      body = body,
      contentType = "application/json",
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      extraHeaders = mapOf(
        PresenceProtocol.NEGOTIATION_HEADER to PresenceProtocol.ANDROID_NEGOTIATION_VALUE,
      ),
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  internal fun consoleRead(target: SavedConsole, cookies: Map<String, String>, route: ConsoleReadRoute, request: RequestLifetime): ConsoleJSONResponse {
    val response = execute(target, target.origin + route.path, "GET", null, cookies, includeOrigin = true, request = request,
      readTimeoutMs = route.readTimeoutMs)
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body.orEmpty().toByteArray())
  }

  internal fun providerRequest(target: SavedConsole, cookies: Map<String, String>, call: SettingsProviderRequest,
                               request: RequestLifetime): ConsoleJSONResponse {
    val response = executeRaw(
      target = target,
      url = target.origin + call.path,
      method = call.method,
      body = call.body,
      contentType = if (call.body != null) "application/json" else null,
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      request = request,
      readTimeoutMs = call.readTimeoutMs,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  internal fun agentSettings(target: SavedConsole, cookies: Map<String, String>, body: String?,
                             request: RequestLifetime): ConsoleJSONResponse {
    val response = execute(target, target.origin + "/api/v1/agent/settings", if (body == null) "GET" else "PUT",
      body, cookies, includeOrigin = true, request = request)
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body.orEmpty().toByteArray(Charsets.UTF_8))
  }

  fun agentRead(target: SavedConsole, cookies: Map<String, String>, route: AgentReadRoute, request: RequestLifetime): ConsoleJSONResponse {
    val response = executeRaw(
      target = target,
      url = target.origin + route.path,
      method = "GET",
      body = null,
      contentType = null,
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = maxResponseBytesFor(route),
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  fun agentWrite(
    target: SavedConsole,
    cookies: Map<String, String>,
    route: AgentWriteRoute,
    body: ByteArray,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    body.decodeToString(throwOnInvalidSequence = true)
    val response = executeRaw(
      target = target,
      url = target.origin + route.path,
      method = "POST",
      body = body,
      contentType = "application/json",
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  fun openAgentChatSocket(target: SavedConsole, cookies: Map<String, String>, ticket: String): PinnedAgentChatSocket {
    requireExpectedAuthority(target, target.origin + "/api/v1/agent/ws")
    return pinnedAgentChatSocket(target, cookies, ticket, StrictPinnedTrustManager(target), StrictHostnameVerifier(target))
  }

  fun objectiveFileRead(
    target: SavedConsole,
    cookies: Map<String, String>,
    route: ObjectiveFileRoute,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    val pathAndQuery = route.pathAndQuery
    require(pathAndQuery.startsWith("/api/v1/objectives/")) { "Invalid objective file path" }
    val response = executeRaw(
      target = target,
      url = target.origin + pathAndQuery,
      method = "GET",
      body = null,
      contentType = null,
      accept = route.accept,
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = route.maxResponseBytes,
      extraHeaders = route.range?.let { mapOf("Range" to it) }.orEmpty(),
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  internal fun objectiveModes(
    target: SavedConsole,
    cookies: Map<String, String>,
    ids: List<String>,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    val cleanIds = ids.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    require(cleanIds.isNotEmpty() && cleanIds.size <= com.dotobokuri.fleet.nativeapp.objectives.OBJECTIVE_MODES_LIMIT) {
      "Invalid objective modes batch size: ${cleanIds.size}"
    }
    val query = cleanIds.joinToString("&") { id -> "objectiveId=${encodeUriComponent(id)}" }
    val response = executeRaw(
      target = target,
      url = target.origin + "/api/v1/objectives/modes?$query",
      method = "GET",
      body = null,
      contentType = null,
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  override fun post(target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute,
                    body: ByteArray, clientSendId: UUID?, request: RequestLifetime): ConsoleJSONResponse {
    body.decodeToString(throwOnInvalidSequence = true)
    val response = executeRaw(
      target = target,
      url = target.origin + route.path,
      method = "POST",
      body = body,
      contentType = "application/json",
      accept = "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = maxResponseBytesFor(route),
      clientSendId = clientSendId,
      extraHeaders = headersForRoute(route),
      request = request,
      readTimeoutMs = route.readTimeoutMs,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  fun eventFrames(target: SavedConsole, cookies: Map<String, String>, ticket: String): kotlinx.coroutines.flow.Flow<ConsoleEventFrame> {
    requireExpectedAuthority(target, target.origin + "/api/v1/events/ws")
    return pinnedEventFrames(target, cookies, ticket, StrictPinnedTrustManager(target), StrictHostnameVerifier(target))
  }

  override fun fetchRoster(target: SavedConsole, cookies: Map<String, String>): CommodoreListResult {
    // The roster also accepts pairing alone; confirm the live session before showing it.
    fun get(path: String): HttpResult {
      val response = execute(target, target.origin + path, "GET", null, cookies, includeOrigin = false)
      if (response.code == 401) throw FleetException(response.authError(), 401)
      if (response.code != 200) throw FleetException(FleetErrorCode.UNREACHABLE, response.code)
      return response
    }
    get("/api/v1/contract")
    val roster = get("/api/v1/console-roster")
    val decoded = ConsoleRoster.decodeSnapshot(roster.body)
    return CommodoreListResult(
      commodores = decoded.commodores,
      cookies = cookies,
      order = decoded.commodores.map { it.id },
      sidebarLayout = decoded.sidebarLayout,
    )
  }

  override fun fetchCommodores(
    target: SavedConsole,
    cookies: Map<String, String>,
  ): CommodoreListResult {
    val listResponse = execute(
      target = target,
      url = target.commodoreListUrl,
      method = "POST",
      body = "{}",
      cookies = cookies,
      includeOrigin = true,
    )

    return when (listResponse.code) {
      in 200..299 -> {
        val snapshot = parseCommodoreListSnapshot(listResponse.body)
        CommodoreListResult(
          commodores = snapshot.commodores,
          cookies = listResponse.cookies,
          order = snapshot.order,
          sidebarLayout = snapshot.sidebarLayout,
        )
      }
      401 -> throw FleetException(code = listResponse.authError(), httpStatus = 401)
      403 -> throw FleetException(code = FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
      429 -> throw FleetException(
        code = FleetErrorCode.TOO_MANY_ATTEMPTS,
        httpStatus = 429,
        retryAfterSeconds = listResponse.retryAfterSeconds,
      )
      503 -> throw FleetException(
        code = FleetErrorCode.SERVER_BUSY,
        httpStatus = 503,
        retryAfterSeconds = listResponse.retryAfterSeconds,
      )
      else -> throw FleetException(code = FleetErrorCode.UNREACHABLE, httpStatus = listResponse.code)
    }
  }

  override fun fetchAvatars(
    target: SavedConsole,
    cookies: Map<String, String>,
  ): Map<String, AvatarLook> {
    val response = execute(
      target = target,
      url = target.avatarsUrl,
      method = "GET",
      body = null,
      cookies = cookies,
      includeOrigin = false,
    )

    return when (response.code) {
      in 200..299 -> parseAvatarBookResponse(response.body)
      401 -> throw FleetException(code = response.authError(), httpStatus = 401)
      403 -> throw FleetException(code = FleetErrorCode.ACCESS_DENIED, httpStatus = 403)
      429 -> throw FleetException(
        code = FleetErrorCode.TOO_MANY_ATTEMPTS,
        httpStatus = 429,
        retryAfterSeconds = response.retryAfterSeconds,
      )
      503 -> throw FleetException(
        code = FleetErrorCode.SERVER_BUSY,
        httpStatus = 503,
        retryAfterSeconds = response.retryAfterSeconds,
      )
      else -> throw FleetException(code = FleetErrorCode.UNREACHABLE, httpStatus = response.code)
    }
  }

  fun attachmentRequest(
    target: SavedConsole,
    cookies: Map<String, String>,
    endpoint: AttachmentEndpoint,
    body: ByteArray? = null,
    contentType: String? = null,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    val pathAndQuery = endpoint.pathAndQuery
    require(pathAndQuery.startsWith("/") && !pathAndQuery.startsWith("//")) { "Invalid attachment path" }
    val method = endpoint.method
    require(method == "GET" || method == "POST" || method == "DELETE") { "Unsupported attachment method" }
    val normalizedContentType = if (body != null) {
      require(body.isNotEmpty() && body.size <= MAX_ATTACHMENT_BYTES) { "Attachment exceeds size limit" }
      val mime = contentType?.trim()?.lowercase().orEmpty()
      require(mime in ALLOWED_ATTACHMENT_MIME_TYPES) { "Unsupported attachment MIME type" }
      mime
    } else {
      null
    }
    val isPreview = endpoint is AttachmentEndpoint.Preview
    val response = executeRaw(
      target = target,
      url = target.origin + pathAndQuery,
      method = method,
      body = body,
      contentType = normalizedContentType,
      accept = if (isPreview) "image/*, application/json" else "application/json",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = if (isPreview) MAX_ATTACHMENT_BYTES else MAX_RESPONSE_BODY_BYTES,
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  fun fetchConsoleImage(
    target: SavedConsole,
    cookies: Map<String, String>,
    pathAndQuery: String,
    request: RequestLifetime,
  ): ConsoleJSONResponse {
    require(MarkdownImagePolicy.isSafeConsolePath(pathAndQuery)) { "Unsafe console image path" }
    val response = executeRaw(
      target = target,
      url = target.origin + pathAndQuery,
      method = "GET",
      body = null,
      contentType = null,
      accept = "image/png, image/jpeg, image/gif, image/webp",
      cookies = cookies,
      includeOrigin = true,
      maxResponseBytes = MAX_ATTACHMENT_BYTES,
      request = request,
    )
    if (response.code == 401) throw FleetException(response.authError(), 401)
    return ConsoleJSONResponse(response.code, response.body ?: ByteArray(0))
  }

  private fun execute(
    target: SavedConsole,
    url: String,
    method: String,
    body: String?,
    cookies: Map<String, String>,
    includeOrigin: Boolean,
    clientSendId: UUID? = null,
    request: RequestLifetime? = null,
    readTimeoutMs: Int? = null,
  ): HttpResult {
    val raw = executeRaw(
      target = target,
      url = url,
      method = method,
      body = body?.toByteArray(Charsets.UTF_8),
      contentType = if (body != null) "application/json" else null,
      accept = "application/json",
      cookies = cookies,
      includeOrigin = includeOrigin,
      maxResponseBytes = MAX_RESPONSE_BODY_BYTES,
      clientSendId = clientSendId,
      request = request,
      readTimeoutMs = readTimeoutMs,
    )
    return HttpResult(
      code = raw.code,
      body = raw.bodyUtf8(),
      cookies = raw.cookies,
      retryAfterSeconds = raw.retryAfterSeconds,
    )
  }

  private fun executeRaw(
    target: SavedConsole,
    url: String,
    method: String,
    body: ByteArray?,
    contentType: String?,
    accept: String,
    cookies: Map<String, String>,
    includeOrigin: Boolean,
    maxResponseBytes: Int,
    clientSendId: UUID? = null,
    extraHeaders: Map<String, String> = emptyMap(),
    request: RequestLifetime? = null,
    readTimeoutMs: Int? = null,
    connectTimeoutMs: Int? = null,
  ): RawHttpResult {
    requireExpectedAuthority(target, url)
    val connection = URL(url).openConnection() as? HttpsURLConnection
      ?: throw FleetException(FleetErrorCode.CERT_UNVERIFIED)

    connection.instanceFollowRedirects = false
    connection.useCaches = false
    connection.connectTimeout = connectTimeoutMs ?: timeoutMs
    connection.readTimeout = readTimeoutMs ?: timeoutMs
    connection.requestMethod = method

    val sslContext = SSLContext.getInstance("TLS").apply {
      init(null, arrayOf(StrictPinnedTrustManager(target)), null)
    }
    connection.sslSocketFactory = Tls12PlusSocketFactory(sslContext.socketFactory, target.hostname)
    connection.hostnameVerifier = StrictHostnameVerifier(target)

    connection.setRequestProperty("Accept", accept)
    clientSendId?.let { connection.setRequestProperty("X-Fleet-Client-Send", it.toString()) }
    extraHeaders.forEach { (name, value) ->
      connection.setRequestProperty(name, value)
    }
    if (includeOrigin) {
      connection.setRequestProperty("Origin", target.origin)
    }
    FleetCookiePolicy.buildCookieHeader(cookies, target.port)?.let { header ->
      connection.setRequestProperty("Cookie", header)
    }

    val detach = request?.register { connection.disconnect() }
    try {
      request?.checkValid()
      // TLS handshake can happen during getOutputStream() on POST or during responseCode on GET.
      // Map TLS/pin failures across both stages.
      val code = try {
        if (body != null) {
          connection.doOutput = true
          connection.setRequestProperty("Content-Type", contentType ?: "application/octet-stream")
          connection.setFixedLengthStreamingMode(body.size)
          connection.outputStream.use { out ->
            var offset = 0
            while (offset < body.size) {
              request?.checkValid()
              val chunk = minOf(16 * 1024, body.size - offset)
              out.write(body, offset, chunk)
              offset += chunk
            }
          }
        }
        connection.responseCode
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (failure: Exception) {
        throw mapTlsFailure(failure)
      }

      if (code in 300..399) {
        throw FleetException(code = FleetErrorCode.REDIRECT_REFUSED, httpStatus = code)
      }

      val setCookies = connection.headerFields.entries
        .filter { it.key?.equals("Set-Cookie", ignoreCase = true) == true }
        .flatMap { it.value.orEmpty() }

      val updatedCookies = if (setCookies.isNotEmpty() || (url == target.joinUrl && code in 200..299)) {
        try {
          val validated = FleetCookiePolicy.validateSetCookieHeaders(setCookies, target.port)
          if (url == target.joinUrl && code in 200..299) {
            require(validated.size == 2 && validated.none { it.cleared })
            FleetCookiePolicy.mergeCookies(emptyMap(), validated, target.port)
          } else cookies
        } catch (failure: Exception) {
          throw FleetException(code = FleetErrorCode.COOKIE_INVALID, httpStatus = code, cause = failure)
        }
      } else {
        cookies
      }

      val preview = accept == "image/jpeg" && code == 200
      if (preview && !connection.contentType?.substringBefore(';')?.trim().equals("image/jpeg", ignoreCase = true)) {
        throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      }
      val stream = if (code >= HttpURLConnection.HTTP_BAD_REQUEST) connection.errorStream else connection.inputStream
      val responseBody = if (stream != null) {
        readBytesBounded(stream, maxResponseBytes, request)
      } else {
        null
      }

      val retryAfter = connection.getHeaderField("Retry-After")
        ?.trim()
        ?.toLongOrNull()
        ?.takeIf { it in 0..86_400 }
        ?.toInt()

      return RawHttpResult(
        code = code,
        body = responseBody,
        cookies = updatedCookies,
        retryAfterSeconds = retryAfter,
        previewSeq = if (preview) connection.getHeaderField("x-fleet-preview-seq")?.toLongOrNull() else null,
        previewAgeMs = if (preview) connection.getHeaderField("x-fleet-preview-age-ms")?.toLongOrNull() else null,
      )
    } finally {
      detach?.invoke()
      connection.disconnect()
    }
  }

  private fun requireExpectedAuthority(target: SavedConsole, value: String) {
    val uri = try { URI(value) } catch (_: Exception) { throw FleetException(FleetErrorCode.CERT_UNVERIFIED) }
    val port = if (uri.port == -1) 443 else uri.port
    val normalizedHost = normalizeUriHost(uri.host)
    if (uri.scheme != "https" || uri.rawUserInfo != null || uri.rawFragment != null ||
      normalizedHost == null || !normalizedHost.equals(target.hostname, ignoreCase = true) || port != target.port) {
      throw FleetException(FleetErrorCode.HOST_MISMATCH)
    }
    val renderedHost = if (target.hostname.contains(':')) "[${target.hostname}]" else target.hostname
    val expectedOrigin = if (target.port == 443) "https://$renderedHost" else "https://$renderedHost:${target.port}"
    if (target.origin != expectedOrigin) {
      throw FleetException(FleetErrorCode.HOST_MISMATCH)
    }
  }

  private fun normalizeUriHost(rawHost: String?): String? {
    if (rawHost.isNullOrEmpty()) return null
    val lower = rawHost.lowercase()
    return if (lower.startsWith("[") && lower.endsWith("]")) {
      lower.slice(1 until lower.lastIndex)
    } else {
      lower
    }
  }

  private fun mapTlsFailure(failure: Exception): FleetException {
    var current: Throwable? = failure
    while (current != null) {
      when (current.message) {
        "certificate_pin_mismatch" -> return FleetException(FleetErrorCode.PIN_MISMATCH, cause = failure)
        "certificate_hostname_mismatch",
        "certificate_expired",
        "certificate_not_yet_valid",
        "certificate_not_leaf",
        "missing_leaf_certificate",
        "client_certificates_not_accepted",
        "tls_1_2_or_higher_required" -> return FleetException(FleetErrorCode.CERT_UNVERIFIED, cause = failure)
      }
      current = current.cause
    }
    return FleetException(FleetErrorCode.UNREACHABLE, cause = failure)
  }

  private class StrictPinnedTrustManager(private val target: SavedConsole) : X509TrustManager {
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      throw CertificateException("client_certificates_not_accepted")
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      val leaf = chain?.firstOrNull() ?: throw CertificateException("missing_leaf_certificate")
      CertificatePolicy.verifyLeaf(leaf, target)
    }
  }

  private class StrictHostnameVerifier(private val target: SavedConsole) : HostnameVerifier {
    override fun verify(hostname: String?, session: SSLSession?): Boolean {
      if (hostname == null || session == null || !hostname.equals(target.hostname, ignoreCase = true)) return false
      val leaf = session.peerCertificates.firstOrNull() as? X509Certificate ?: return false
      return try {
        CertificatePolicy.verifyLeaf(leaf, target)
        true
      } catch (_: Exception) {
        false
      }
    }
  }

  private class Tls12PlusSocketFactory(
    private val delegate: SSLSocketFactory,
    private val hostname: String,
  ) : SSLSocketFactory() {
    override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
    override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites

    override fun createSocket(): Socket = configure(delegate.createSocket())
    override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
      configure(delegate.createSocket(s, host, port, autoClose))
    override fun createSocket(host: String, port: Int): Socket = configure(delegate.createSocket(host, port))
    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
      configure(delegate.createSocket(host, port, localHost, localPort))
    override fun createSocket(host: InetAddress, port: Int): Socket = configure(delegate.createSocket(host, port))
    override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket =
      configure(delegate.createSocket(address, port, localAddress, localPort))

    private fun configure(socket: Socket): Socket {
      if (socket is SSLSocket) {
        val allowed = socket.supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }
        if (allowed.isEmpty()) {
          try { socket.close() } catch (_: Exception) { }
          throw SSLHandshakeException("tls_1_2_or_higher_required")
        }
        socket.enabledProtocols = allowed.toTypedArray()
        val params = socket.sslParameters
        if (!CertificatePolicy.isIpLiteral(hostname)) {
          params.serverNames = listOf(SNIHostName(hostname))
        }
        socket.sslParameters = params
      }
      return socket
    }
  }

  private class RawHttpResult(
    val code: Int,
    val body: ByteArray?,
    val cookies: Map<String, String>,
    val retryAfterSeconds: Int?,
    val previewSeq: Long?,
    val previewAgeMs: Long?,
  ) {
    fun bodyUtf8(): String? = body?.toString(Charsets.UTF_8)

    fun authError(): FleetErrorCode {
      val reason = runCatching { JSONObject(bodyUtf8().orEmpty()).opt("reason") as? String }.getOrNull()
      return if (reason.isNullOrEmpty()) FleetErrorCode.UNAUTHORIZED else FleetErrorCode.SESSION_ENDED
    }
  }

  private data class HttpResult(
    val code: Int,
    val body: String?,
    val cookies: Map<String, String>,
    val retryAfterSeconds: Int?,
  ) {
    fun authError(): FleetErrorCode {
      val reason = runCatching { JSONObject(body.orEmpty()).opt("reason") as? String }.getOrNull()
      return if (reason.isNullOrEmpty()) FleetErrorCode.UNAUTHORIZED else FleetErrorCode.SESSION_ENDED
    }

    fun errorCode(): String? = try {
      body?.let { JSONObject(it).optString("error").takeIf(String::isNotEmpty) }
    } catch (_: Exception) {
      null
    }
  }

  companion object {
    private const val DEFAULT_TIMEOUT_MS = 10_000
    internal const val MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024
    internal const val MAX_LARGE_JSON_RESPONSE_BYTES = 32 * 1024 * 1024
    internal const val MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
    internal const val MAX_CHAT_FILE_RESPONSE_BYTES = 8 * 1024 * 1024
    internal const val MAX_BROWSER_PREVIEW_BYTES = 2 * 1024 * 1024
    private val ALLOWED_ATTACHMENT_MIME_TYPES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
    private const val MAX_AVATAR_ENTRIES = 5000
    private val AVATAR_KEY_REGEX = Regex("^(?:theater|objective):[A-Za-z0-9._:-]{1,160}$")

    private fun requireSafeToken(value: String) {
      require(value.isNotBlank() && value.length <= 256 && value.none { it.code < 0x20 || it.code == 0x7F }) {
        "Invalid preview parameter"
      }
    }

    internal fun encodeUriComponent(value: String): String = URLEncoder.encode(value, "UTF-8")
      .replace("+", "%20")
      .replace("%21", "!")
      .replace("%27", "'")
      .replace("%28", "(")
      .replace("%29", ")")
      .replace("%7E", "~")

    internal fun headersForRoute(route: ConsoleRoute): Map<String, String> = when (route) {
      ConsoleRoute.EVENTS_TICKET -> mapOf(
        ObjectiveHandoffProtocol.HEADER to ObjectiveHandoffProtocol.VERSION.toString(),
        PresenceProtocol.NEGOTIATION_HEADER to PresenceProtocol.ANDROID_NEGOTIATION_VALUE,
      )
      else -> emptyMap()
    }

    internal fun maxResponseBytesFor(route: ConsoleRoute): Int = when (route) {
      ConsoleRoute.OBJECTIVES_STATE,
      ConsoleRoute.OBJECTIVES_FINISHED,
      ConsoleRoute.OBJECTIVE_GET,
      ConsoleRoute.ADMIRAL_ANSWER_ASK,
      ConsoleRoute.ADMIRAL_REPORT_LEVEL,
      ConsoleRoute.ADMIRAL_COORDINATES,
      ConsoleRoute.ADMIRAL_ROUTINE_TOGGLE,
      ConsoleRoute.ADMIRAL_ROUTINE_REMOVE,
      ConsoleRoute.ADMIRAL_STATE,
      ConsoleRoute.ADMIRAL_STYLE,
      ConsoleRoute.ADMIRAL_TRANSCRIPT,
      ConsoleRoute.ADMIRAL_MESSAGE,
      ConsoleRoute.ADMIRAL_STOP,
      ConsoleRoute.ADMIRAL_CLEAR,
      ConsoleRoute.ADMIRAL_ACKNOWLEDGE,
      ConsoleRoute.ADMIRAL_TASK_HISTORY,
      ConsoleRoute.TRANSCRIPT,
      ConsoleRoute.COMMODORE_MEMORY,
      ConsoleRoute.TASK_FORCE_READ -> MAX_LARGE_JSON_RESPONSE_BYTES
      // A 4 MiB image as base64, or 1 MiB of text after JSON escaping.
      ConsoleRoute.CHAT_FILE_PREVIEW -> MAX_CHAT_FILE_RESPONSE_BYTES
      else -> MAX_RESPONSE_BODY_BYTES
    }

    internal fun maxResponseBytesFor(call: ArchiveRecordsRequest): Int = when (call.path) {
      "/api/v1/objectives/finished",
      "/api/v1/objectives/records",
      "/api/v1/objectives/records/archive",
      "/api/v1/objectives/objective/get" -> MAX_LARGE_JSON_RESPONSE_BYTES
      else -> MAX_RESPONSE_BODY_BYTES
    }

    internal fun maxResponseBytesFor(@Suppress("UNUSED_PARAMETER") route: AgentReadRoute): Int =
      MAX_LARGE_JSON_RESPONSE_BYTES

    internal fun readBytesBounded(stream: InputStream, maxBytes: Int, request: RequestLifetime?): ByteArray {
      stream.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        while (true) {
          request?.checkValid()
          val read = input.read(buffer)
          if (read == -1) break
          total += read
          if (total > maxBytes) {
            throw FleetException(FleetErrorCode.INVALID_RESPONSE)
          }
          out.write(buffer, 0, read)
        }
        return out.toByteArray()
      }
    }

    fun parseAvatarBookResponse(rawBody: String?): Map<String, AvatarLook> {
      val root = try {
        JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
      } catch (e: FleetException) {
        throw e
      } catch (e: Exception) {
        throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
      }

      val avatarsObj = root.optJSONObject("avatars")
        ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      val book = LinkedHashMap<String, AvatarLook>()
      val keys = avatarsObj.keys()
      while (keys.hasNext() && book.size < MAX_AVATAR_ENTRIES) {
        val key = keys.next()
        if (!AVATAR_KEY_REGEX.matches(key)) continue
        val entry = avatarsObj.optJSONObject(key) ?: continue
        val rawBase = entry.opt("base")
        val base = when (rawBase) {
          is Int -> rawBase
          is Long -> if (rawBase in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) rawBase.toInt() else continue
          is Double -> if (rawBase.isFinite() && rawBase % 1.0 == 0.0 && rawBase >= Int.MIN_VALUE && rawBase <= Int.MAX_VALUE) rawBase.toInt() else continue
          else -> continue
        }
        val tone = if (!entry.isNull("tone")) {
          (entry.opt("tone") as? String)?.trim()?.takeIf(String::isNotEmpty)
        } else {
          null
        }
        // The first drawn base, where 「Back to first」 returns. Only plain integers count.
        val origin = (entry.opt("origin") as? Number)?.toDouble()
          ?.takeIf { it.isFinite() && it % 1.0 == 0.0 && it >= 1 && it <= Int.MAX_VALUE }?.toInt()
        book[key] = AvatarLook(base = base, tone = tone, origin = origin)
      }
      return book
    }

    fun parseCommodoreListResponse(rawBody: String?): List<CommodoreItem> =
      parseCommodoreListSnapshot(rawBody).commodores

    fun parseSidebarLayout(obj: JSONObject?): CommodoreSidebarLayout {
      if (obj == null) return CommodoreSidebarLayout.EMPTY
      val sections = mutableListOf<CommodoreSidebarSection>()
      val knownIds = mutableSetOf<String>()
      val sectionsArr = obj.optJSONArray("sections")
      if (sectionsArr != null) {
        for (i in 0 until sectionsArr.length()) {
          val sec = sectionsArr.optJSONObject(i) ?: continue
          val id = sec.optString("id").trim()
          val name = sec.optString("name").trim()
          if (id.isNotEmpty() && name.isNotEmpty() && knownIds.add(id)) {
            sections.add(
              CommodoreSidebarSection(
                id = id,
                name = name,
                collapsed = sec.optBoolean("collapsed", false),
              ),
            )
          }
        }
      }
      val membership = LinkedHashMap<String, String>()
      val memberObj = obj.optJSONObject("membership")
      if (memberObj != null && knownIds.isNotEmpty()) {
        val keys = memberObj.keys()
        while (keys.hasNext()) {
          val rowId = keys.next().trim()
          val sectionId = if (!memberObj.isNull(rowId)) memberObj.optString(rowId).trim() else ""
          if (rowId.isNotEmpty() && sectionId in knownIds) {
            membership[rowId] = sectionId
          }
        }
      }
      return CommodoreSidebarLayout(
        sections = sections,
        membership = membership,
        unsectionedCollapsed = obj.optBoolean("unsectionedCollapsed", false),
      )
    }

    fun parseCommodoreListSnapshot(rawBody: String?): CommodoreListSnapshot {
      val root = try {
        JSONObject(rawBody ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE))
      } catch (e: FleetException) {
        throw e
      } catch (e: Exception) {
        throw FleetException(FleetErrorCode.INVALID_RESPONSE, cause = e)
      }

      val array = root.optJSONArray("commodores") ?: throw FleetException(FleetErrorCode.INVALID_RESPONSE)
      val orderArray = root.optJSONArray("order")
      val orderList = mutableListOf<String>()
      val orderIndex = mutableMapOf<String, Int>()
      if (orderArray != null) {
        for (i in 0 until orderArray.length()) {
          val id = orderArray.optString(i).takeIf(String::isNotEmpty) ?: continue
          if (id !in orderIndex) {
            orderIndex[id] = orderList.size
            orderList.add(id)
          }
        }
      }

      val parsed = mutableListOf<Pair<Int, CommodoreItem>>()
      for (i in 0 until array.length()) {
        val obj = array.optJSONObject(i) ?: continue
        val id = obj.optString("commodoreId").takeIf(String::isNotEmpty) ?: continue
        val label = obj.optString("label").trim().takeIf(String::isNotEmpty)
        val alias = obj.optString("alias").trim().takeIf(String::isNotEmpty)
        val name = label ?: alias ?: id
        val active = obj.optBoolean("active", false)
        val runObj = obj.optJSONObject("run")
        val phase = runObj?.takeIf { !it.isNull("phase") }?.optString("phase")?.trim()?.takeIf(String::isNotEmpty)
        val step = runObj?.takeIf { !it.isNull("step") }?.optString("step")?.trim()?.takeIf(String::isNotEmpty)
        val status = when (phase.orEmpty()) {
          "turn" -> CommodoreStatus.WORKING
          "idle" -> CommodoreStatus.IDLE
          "retrying" -> CommodoreStatus.RETRYING
          "error" -> CommodoreStatus.ERROR
          "off" -> CommodoreStatus.OFF
          else -> CommodoreStatus.UNKNOWN
        }
        val lastObj = obj.optJSONObject("last")
        val preview = lastObj?.optString("text")?.trim()?.takeIf(String::isNotEmpty)
        val lastAt = (lastObj?.opt("at") as? Number)
          ?.takeIf { it.toDouble().isFinite() }?.toLong()?.takeIf { it > 0L }
        val theaters = obj.optJSONArray("theaters")
        val item = CommodoreItem(
          id = id,
          name = name,
          status = status,
          active = active,
          preview = preview,
          lastAt = lastAt,
          lastReplyAt = (obj.optJSONObject("lastResponse")?.opt("at") as? Number)?.toLong()?.coerceAtLeast(0L) ?: 0L,
          theaterCount = theaters?.length(),
          theaters = buildList {
            if (theaters != null) for (j in 0 until theaters.length()) {
              val theater = theaters.optJSONObject(j) ?: continue
              val theaterId = (theater.opt("theaterId") as? String)?.takeIf { it.isNotBlank() } ?: continue
              val title = (theater.opt("label") as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: continue
              add(CommodoreTheater(theaterId, title, theater.opt("status") == "available"))
            }
          },
          runPhase = phase,
          runStep = step,
        )
        parsed.add(i to item)
      }

      val sorted = parsed
        .sortedWith(compareBy<Pair<Int, CommodoreItem>> { (_, item) -> orderIndex[item.id] ?: Int.MAX_VALUE }.thenBy { it.first })
        .map { it.second }
      val sidebarLayout = parseSidebarLayout(root.optJSONObject("sidebarLayout"))
      return CommodoreListSnapshot(
        commodores = sorted,
        order = orderList,
        sidebarLayout = sidebarLayout,
      )
    }
  }
}
