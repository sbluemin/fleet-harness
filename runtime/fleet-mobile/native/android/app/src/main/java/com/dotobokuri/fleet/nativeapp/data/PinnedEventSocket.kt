package com.dotobokuri.fleet.nativeapp.data

import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flowOn
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

internal sealed interface ConsoleEventFrame {
  data object Opened : ConsoleEventFrame
  class Text(val value: String) : ConsoleEventFrame
}

// The authenticated HTTP client supplies its own leaf verifier, host policy and
// scoped cookie. Never follow an upgrade redirect or reuse a consumed ticket.
internal fun pinnedEventFrames(
  target: SavedConsole,
  cookies: Map<String, String>,
  ticket: String,
  trust: X509TrustManager,
  verifier: HostnameVerifier,
): Flow<ConsoleEventFrame> = callbackFlow {
  if (!ticket.matches(Regex("[A-Za-z0-9_-]{43}"))) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
  val cookie = FleetCookiePolicy.buildCookieHeader(cookies, target.port)
    ?: throw FleetException(FleetErrorCode.UNAUTHORIZED)
  val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
  val client = OkHttpClient.Builder()
    .sslSocketFactory(context.socketFactory, trust)
    .hostnameVerifier(verifier)
    .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .pingInterval(30, TimeUnit.SECONDS)
    .build()
  val request = Request.Builder()
    .url("${target.origin}/api/v1/events/ws?ticket=$ticket")
    .header("Origin", target.origin)
    .header("Cookie", cookie)
    .build()
  val socket = client.newWebSocket(request, object : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
      if (trySend(ConsoleEventFrame.Opened).isFailure) webSocket.cancel()
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      // Never silently drop a delta: close and let the next subscription reconcile.
      if (text.length > 4 * 1024 * 1024) {
        close(FleetException(FleetErrorCode.INVALID_RESPONSE))
        return
      }
      val frame = ConsoleEventFrame.Text(text)
      val result = trySend(frame)
      if (result.isFailure) {
        close(FleetException(FleetErrorCode.INVALID_RESPONSE))
      }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { close() }
    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      // Do not expose an exception or response containing session details.
      close(FleetException(FleetErrorCode.UNREACHABLE))
    }
  })
  awaitClose { socket.cancel() }
}.flowOn(Dispatchers.IO)

internal class PinnedAgentChatSocket(
  val frames: Flow<ConsoleEventFrame>,
  private val sendBlock: (String) -> Boolean,
  private val closeBlock: () -> Unit,
) {
  fun send(text: String): Boolean = sendBlock(text)
  fun close() = closeBlock()
}

// Reuses the exact pinned TLS, host verifier, and scoped cookie policy for `/api/v1/agent/ws`.
internal fun pinnedAgentChatSocket(
  target: SavedConsole,
  cookies: Map<String, String>,
  ticket: String,
  trust: X509TrustManager,
  verifier: HostnameVerifier,
): PinnedAgentChatSocket {
  if (!ticket.matches(Regex("[A-Za-z0-9_-]{43}"))) throw FleetException(FleetErrorCode.INVALID_RESPONSE)
  val cookie = FleetCookiePolicy.buildCookieHeader(cookies, target.port)
    ?: throw FleetException(FleetErrorCode.UNAUTHORIZED)
  val activeSocket = java.util.concurrent.atomic.AtomicReference<WebSocket?>(null)
  val frames = callbackFlow {
    val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val client = OkHttpClient.Builder()
      .sslSocketFactory(context.socketFactory, trust)
      .hostnameVerifier(verifier)
      .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
      .followRedirects(false)
      .followSslRedirects(false)
      .retryOnConnectionFailure(false)
      .pingInterval(30, TimeUnit.SECONDS)
      .build()
    val request = Request.Builder()
      .url("${target.origin}/api/v1/agent/ws?ticket=$ticket")
      .header("Origin", target.origin)
      .header("Cookie", cookie)
      .build()
    val socket = client.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (trySend(ConsoleEventFrame.Opened).isFailure) webSocket.cancel()
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (text.length > 4 * 1024 * 1024) {
          close(FleetException(FleetErrorCode.INVALID_RESPONSE))
          return
        }
        if (trySend(ConsoleEventFrame.Text(text)).isFailure) {
          close(FleetException(FleetErrorCode.INVALID_RESPONSE))
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { close() }
      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        close(FleetException(FleetErrorCode.UNREACHABLE))
      }
    })
    activeSocket.set(socket)
    awaitClose {
      activeSocket.compareAndSet(socket, null)
      socket.cancel()
    }
  }.buffer(4096).flowOn(Dispatchers.IO)
  return PinnedAgentChatSocket(
    frames = frames,
    sendBlock = { text -> activeSocket.get()?.send(text) == true },
    closeBlock = { activeSocket.getAndSet(null)?.cancel() },
  )
}
