package com.dotobokuri.fleet.mobile

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLSocket

/**
 * Single multiplexed SSE hub (`GET /app/v1/events`) implementing mobile-internal-spec v1 §3:
 *
 * - Multiplexes up to [MAX_CHANNELS_PER_STREAM] (64) upstream SSE channels across arbitrary servers
 *   into one downstream HTTP/1.1 `text/event-stream` response so WebView's 6-connection pool is
 *   never starved by SSE streams.
 * - Each channel runs its own upstream reader thread (independent connect/header/body reads).
 * - Downstream writes acquire a per-stream write lock ONLY for the duration of emitting one
 *   complete serialized event (`hello`, `o`, `e`, `x`, or `:keepalive`), so a slow-header or
 *   mid-event-stalled server never delays another server's events.
 * - Enforces per-request TLS pin verification, `/api/v1/` path validation, `closed` gate,
 *   global/per-target relay quotas, `Set-Cookie` validation, and `401 reclaimed` -> `closed`.
 */
internal class MultiplexedEventHub(
  private val localOrigin: () -> String,
  private val targetLookup: (String) -> PersistedTarget?,
  private val remote: RemoteConnection,
  private val cookies: FleetCookieStore,
  private val cookieLedger: OriginCookieLedger,
  private val relayQuota: RelayQuota,
  private val workers: ExecutorService,
  private val onServerReclaimed: (String) -> Unit,
  private val keepaliveIntervalMs: Long = KEEPALIVE_INTERVAL_MS,
  private val logSink: (String) -> Unit = {},
) : AutoCloseable {

  init {
    require(remote.cookieLedger === cookieLedger) {
      "MultiplexedEventHub and RemoteConnection must share the same OriginCookieLedger instance"
    }
  }

  internal sealed interface OpenChannelResult {
    data class Opened(val channelId: String) : OpenChannelResult
    data class Rejected(val httpStatus: Int, val gatewayError: String?) : OpenChannelResult
  }

  private inner class DownstreamStream(
    val id: String,
    val client: Socket,
    val output: BufferedOutputStream,
  ) {
    val writeLock = Any()
    val closed = AtomicBoolean(false)
    val channelSeq = AtomicLong(0)
    val channels = ConcurrentHashMap<String, UpstreamChannel>()
    @Volatile var keepaliveFuture: ScheduledFuture<*>? = null

    fun writeEvent(eventName: String, jsonData: String): Boolean {
      if (closed.get()) return false
      val frame = "event: $eventName\ndata: $jsonData\n\n".toByteArray(Charsets.UTF_8)
      return synchronized(writeLock) {
        if (closed.get()) return false
        try {
          output.write(frame)
          output.flush()
          true
        } catch (_: Exception) {
          closeAll()
          false
        }
      }
    }

    fun writeKeepalive(): Boolean {
      if (closed.get()) return false
      val bytes = ":keepalive\n\n".toByteArray(Charsets.ISO_8859_1)
      return synchronized(writeLock) {
        if (closed.get()) return false
        try {
          output.write(bytes)
          output.flush()
          true
        } catch (_: Exception) {
          closeAll()
          false
        }
      }
    }

    fun closeAll() {
      if (!closed.compareAndSet(false, true)) return
      keepaliveFuture?.cancel(false)
      keepaliveFuture = null
      streams.remove(id)
      ArrayList(channels.values).forEach { it.closeQuietly(emitEnd = false) }
      channels.clear()
      try { client.close() } catch (_: Exception) { }
    }
  }

  private inner class UpstreamChannel(
    val channelId: String,
    val stream: DownstreamStream,
    val target: PersistedTarget,
    val upstreamPath: String,
    val lease: RelayQuota.Lease,
  ) {
    val closed = AtomicBoolean(false)
    @Volatile var upstreamSocket: SSLSocket? = null
    @Volatile var workerThread: Thread? = null

    fun closeQuietly(emitEnd: Boolean) {
      if (!closed.compareAndSet(false, true)) return
      stream.channels.remove(channelId)
      channelsByTarget[target.id]?.remove(this)
      val sock = upstreamSocket
      upstreamSocket = null
      if (sock != null) {
        try { sock.close() } catch (_: Exception) { }
      }
      workerThread?.interrupt()
      lease.release()
      if (emitEnd && !stream.closed.get()) {
        emitClosed(0, null, null)
      }
    }

    fun emitOpen(status: Int) {
      val data = JSONObject().put("c", channelId).put("status", status).toString()
      stream.writeEvent("o", data)
    }

    fun emitMessage(eventName: String, payload: String, eventId: String?) {
      val obj = JSONObject()
        .put("c", channelId)
        .put("e", eventName.ifEmpty { "message" })
        .put("d", payload)
      if (eventId != null) obj.put("i", eventId)
      stream.writeEvent("e", obj.toString())
    }

    fun emitClosed(status: Int, gwError: String?, reason: String?) {
      val obj = JSONObject()
        .put("c", channelId)
        .put("status", status)
        .put("gw", gwError ?: JSONObject.NULL)
        .put("reason", reason ?: JSONObject.NULL)
      stream.writeEvent("x", obj.toString())
    }
  }

  private val closed = AtomicBoolean(false)
  private val streams = ConcurrentHashMap<String, DownstreamStream>()
  private val channelsByTarget = ConcurrentHashMap<String, MutableSet<UpstreamChannel>>()
  private val keepalives: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
    Thread(task, "fleet-mobile-sse-keepalive").apply { isDaemon = true }
  }

  /**
   * Serve `GET /app/v1/events` until the client disconnects or the hub closes.
   * Writes `200 text/event-stream` + initial `event: hello` with the stream id.
   */
  fun serveStream(client: Socket, localInput: InputStream, output: BufferedOutputStream) {
    if (closed.get()) return
    val streamId = UUID.randomUUID().toString()
    val stream = DownstreamStream(streamId, client, output)
    streams[streamId] = stream
    try {
      client.soTimeout = 0
      synchronized(stream.writeLock) {
        HttpCodec.writeHead(
          output,
          "HTTP/1.1 200 OK",
          Headers(listOf(
            Header("Content-Type", "text/event-stream; charset=utf-8"),
            Header("Cache-Control", "no-cache, no-store"),
            Header("X-Content-Type-Options", "nosniff"),
            Header("Connection", "close"),
          )),
        )
        val hello = JSONObject().put("stream", streamId).toString()
        output.write("event: hello\ndata: $hello\n\n".toByteArray(Charsets.UTF_8))
        output.flush()
      }
      stream.keepaliveFuture = keepalives.scheduleAtFixedRate(
        { stream.writeKeepalive() },
        keepaliveIntervalMs,
        keepaliveIntervalMs,
        TimeUnit.MILLISECONDS,
      )
      // Block until the client closes the downstream SSE connection.
      val drain = ByteArray(256)
      while (!stream.closed.get() && !closed.get()) {
        val read = try { localInput.read(drain) } catch (_: Exception) { -1 }
        if (read < 0) break
      }
    } catch (_: Exception) {
    } finally {
      stream.closeAll()
    }
  }

  /**
   * Handle `POST /app/v1/events/<streamId>/channels` with `{"server":"<id>","path":"/api/v1/…"}`.
   * Validates path, target, `closed` gate, credentials, channel limit, and relay quota before
   * returning the allocated channel id; upstream connect/read runs on an independent worker thread.
   */
  fun openChannel(streamId: String, serverId: String, rawPath: String): OpenChannelResult {
    if (closed.get()) return OpenChannelResult.Rejected(503, "busy")
    val stream = streams[streamId] ?: return OpenChannelResult.Rejected(404, null)
    if (stream.closed.get()) return OpenChannelResult.Rejected(404, null)
    if (!isValidContractApiPath(rawPath)) return OpenChannelResult.Rejected(404, null)

    val target = targetLookup(serverId) ?: run {
      logChannelOpen(serverId, 404, "unknown_server")
      return OpenChannelResult.Rejected(404, "unknown_server")
    }
    if (target.closed) {
      logChannelOpen(target.id, 403, "closed")
      return OpenChannelResult.Rejected(403, "closed")
    }

    val (remoteCookie, requestGeneration) = cookieLedger.readRemoteWithGeneration(target.origin, target.port)
    if (remoteCookie == null) {
      logChannelOpen(target.id, 401, "unpaired")
      return OpenChannelResult.Rejected(401, "unpaired")
    }

    if (stream.channels.size >= MAX_CHANNELS_PER_STREAM) {
      logChannelOpen(target.id, 503, "busy")
      return OpenChannelResult.Rejected(503, "busy")
    }

    val lease = relayQuota.tryAcquire(target.id) ?: run {
      logChannelOpen(target.id, 503, "busy")
      return OpenChannelResult.Rejected(503, "busy")
    }
    val channelId = stream.channelSeq.incrementAndGet().toString()
    val channel = UpstreamChannel(channelId, stream, target, rawPath, lease)

    if (stream.channels.size >= MAX_CHANNELS_PER_STREAM || stream.closed.get()) {
      lease.release()
      val status = if (stream.closed.get()) 404 else 503
      val gw = if (stream.closed.get()) null else "busy"
      logChannelOpen(target.id, status, gw)
      return OpenChannelResult.Rejected(status, gw)
    }

    stream.channels[channelId] = channel
    channelsByTarget.computeIfAbsent(target.id) { ConcurrentHashMap.newKeySet() }.add(channel)

    try {
      workers.execute { runUpstreamChannel(channel, remoteCookie, requestGeneration) }
    } catch (_: Exception) {
      channel.closeQuietly(emitEnd = false)
      logChannelOpen(target.id, 503, "busy")
      return OpenChannelResult.Rejected(503, "busy")
    }
    return OpenChannelResult.Opened(channelId)
  }

  /** Handle `DELETE /app/v1/events/<streamId>/channels/<channelId>`. Returns true if stream exists. */
  fun closeChannel(streamId: String, channelId: String): Boolean {
    val stream = streams[streamId] ?: return false
    val channel = stream.channels[channelId]
    channel?.closeQuietly(emitEnd = false)
    return true
  }

  /** Close ONLY channels belonging to [targetId] (used on forget and reclaimed->closed). */
  fun closeTargetChannels(targetId: String): Int {
    val set = channelsByTarget.remove(targetId) ?: return 0
    val list = ArrayList(set)
    list.forEach { it.closeQuietly(emitEnd = true) }
    return list.size
  }

  fun activeChannelCount(): Int = streams.values.sumOf { it.channels.size }

  private fun runUpstreamChannel(channel: UpstreamChannel, remoteCookie: String, requestGeneration: Long) {
    channel.workerThread = Thread.currentThread()
    var endStatus = 0
    var endGw: String? = null
    var endReason: String? = null
    var emitEnd = true
    var openLogged = false
    var loggedStatus = 0
    try {
      if (channel.closed.get() || channel.stream.closed.get()) {
        emitEnd = false
        return
      }
      val upstream = try {
        remote.openPinnedSocket(channel.target)
      } catch (failure: ConnectionFailure) {
        endGw = if (failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified") {
          "pin_mismatch"
        } else {
          "unreachable"
        }
        loggedStatus = 502
        logChannelOpen(channel.target.id, 502, endGw)
        openLogged = true
        return
      } catch (_: Exception) {
        endGw = "unreachable"
        loggedStatus = 502
        logChannelOpen(channel.target.id, 502, endGw)
        openLogged = true
        return
      }
      channel.upstreamSocket = upstream
      if (channel.closed.get() || channel.stream.closed.get()) {
        emitEnd = false
        return
      }

      val reqOut = BufferedOutputStream(upstream.outputStream)
      val reqHeaders = GatewayPolicy.rewriteRequestHeaders(
        Headers(listOf(
          Header("Accept", "text/event-stream"),
          Header("Cache-Control", "no-cache"),
          Header("Origin", localOrigin()),
        )),
        localOrigin(),
        channel.target.origin,
        channel.target.authority,
        remoteCookie,
        websocket = false,
      )
      HttpCodec.writeHead(reqOut, "GET ${channel.upstreamPath} HTTP/1.1", reqHeaders)
      reqOut.flush()

      val rawInput = BufferedInputStream(upstream.inputStream)
      ResponseSocketPolicy.prepareForHeaders(upstream)
      val response = HttpCodec.readResponse(rawInput, "GET")

      if (response.code in 300..399) {
        endGw = "unreachable"
        loggedStatus = 502
        logChannelOpen(channel.target.id, 502, endGw)
        openLogged = true
        return
      }
      val setCookies = response.headers.values("Set-Cookie")
      if (setCookies.isNotEmpty()) {
        cookieLedger.applyIfGenerationMatches(
          origin = channel.target.origin,
          port = channel.target.port,
          expectedGeneration = requestGeneration,
          setCookies = setCookies,
          advanceGeneration = false,
        )
      }
      if (response.code !in 200..299) {
        endStatus = response.code
        loggedStatus = response.code
        logChannelOpen(channel.target.id, response.code, null)
        openLogged = true
        if (response.code == 401) {
          ResponseSocketPolicy.prepare(upstream, response)
          val snippet = readBoundedBody(rawInput, response.bodyKind, MAX_401_INSPECT_BYTES)
          endReason = parseReasonField(snippet)
          if (endReason != null) {
            // Detach this channel before invoking onServerReclaimed so closeTargetChannels
            // closes only sibling channels and this channel's finally emits (401, reason=<endReason>).
            channelsByTarget[channel.target.id]?.remove(channel)
            onServerReclaimed(channel.target.id)
          }
        }
        return
      }

      upstream.soTimeout = 0
      loggedStatus = response.code
      logChannelOpen(channel.target.id, response.code, null)
      openLogged = true
      channel.emitOpen(response.code)

      val decoded: InputStream = when (response.bodyKind) {
        BodyKind.NONE -> return
        BodyKind.CHUNKED -> ChunkedDecodingInputStream(rawInput)
        is BodyKind.FIXED -> FixedLengthInputStream(rawInput, response.bodyKind.length)
        BodyKind.UNTIL_CLOSE -> rawInput
      }
      readSseEvents(decoded) { eventName, data, eventId ->
        if (!channel.closed.get() && !channel.stream.closed.get()) {
          channel.emitMessage(eventName, data, eventId)
        }
      }
    } catch (_: Exception) {
      if (channel.closed.get() || channel.stream.closed.get()) {
        emitEnd = false
      } else if (!openLogged) {
        endGw = "unreachable"
        loggedStatus = 502
        logChannelOpen(channel.target.id, 502, endGw)
        openLogged = true
      }
    } finally {
      channel.workerThread = null
      val wasAlreadyClosed = !channel.closed.compareAndSet(false, true)
      channel.stream.channels.remove(channel.channelId)
      channelsByTarget[channel.target.id]?.remove(channel)
      channel.upstreamSocket?.let { sock ->
        channel.upstreamSocket = null
        try { sock.close() } catch (_: Exception) { }
      }
      channel.lease.release()
      if (openLogged) {
        logChannelEnd(channel.target.id, loggedStatus)
      }
      if (!wasAlreadyClosed && emitEnd && !channel.stream.closed.get()) {
        channel.emitClosed(endStatus, endGw, endReason)
      }
    }
  }

  private fun logChannelOpen(connectionId: String, status: Int, gwError: String?) {
    val safeId = AppGateway.sanitizeConnectionId(connectionId)
    val line = if (gwError != null) "gw ch $safeId open $status $gwError" else "gw ch $safeId open $status"
    logSink(line)
  }

  private fun logChannelEnd(connectionId: String, status: Int) {
    val safeId = AppGateway.sanitizeConnectionId(connectionId)
    logSink("gw ch $safeId end $status")
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    ArrayList(streams.values).forEach { it.closeAll() }
    streams.clear()
    channelsByTarget.clear()
    keepalives.shutdownNow()
  }

  companion object {
    const val MAX_CHANNELS_PER_STREAM = 64
    const val KEEPALIVE_INTERVAL_MS = 15_000L
    const val MAX_401_INSPECT_BYTES = 4 * 1024
    private val ENCODED_TRAVERSAL_REGEX = Regex("%(?:2e|2f|5c)", RegexOption.IGNORE_CASE)

    fun isValidContractApiPath(rawPath: String): Boolean {
      if (rawPath.any { it.code <= 0x20 || it.code == 0x7f }) return false
      if (rawPath.contains('#')) return false
      val pathOnly = rawPath.substringBefore('?')
      if (!pathOnly.startsWith("/api/v1/")) return false
      if (pathOnly.contains("..") || pathOnly.contains("//") || pathOnly.contains('\\')) return false
      if (pathOnly.split('/').any { it == "." || it == ".." }) return false
      if (ENCODED_TRAVERSAL_REGEX.containsMatchIn(pathOnly)) return false
      if (isJoinPath(pathOnly)) return false
      return true
    }

    /** Join reaches the server ONLY via `/app/v1/servers`, `attach`, and `reopen` — never via relay or SSE channels. */
    private fun isJoinPath(pathOnly: String): Boolean {
      val decoded = decodePercentAscii(pathOnly)
      return pathOnly.equals("/api/v1/join", ignoreCase = true) ||
        pathOnly.startsWith("/api/v1/join/", ignoreCase = true) ||
        decoded.equals("/api/v1/join", ignoreCase = true) ||
        decoded.startsWith("/api/v1/join/", ignoreCase = true)
    }

    private fun decodePercentAscii(input: String): String {
      if (!input.contains('%')) return input
      val sb = StringBuilder(input.length)
      var i = 0
      while (i < input.length) {
        if (input[i] == '%' && i + 2 < input.length) {
          val hex = input.substring(i + 1, i + 3).toIntOrNull(16)
          if (hex != null && hex in 0x20..0x7e) {
            sb.append(hex.toChar())
            i += 3
            continue
          }
        }
        sb.append(input[i])
        i += 1
      }
      return sb.toString()
    }

    internal fun parseReasonField(bodyBytes: ByteArray): String? = try {
      val text = bodyBytes.toString(Charsets.UTF_8).trim()
      if (text.isEmpty()) null
      else (JSONObject(text).opt("reason") as? String)?.trim()?.takeIf(String::isNotEmpty)
    } catch (_: Exception) {
      null
    }

    internal fun readBoundedBody(input: InputStream, kind: BodyKind, limit: Int): ByteArray {
      val out = ByteArrayOutputStream()
      try {
        val stream: InputStream = when (kind) {
          BodyKind.NONE -> return ByteArray(0)
          BodyKind.CHUNKED -> ChunkedDecodingInputStream(input)
          is BodyKind.FIXED -> FixedLengthInputStream(input, kind.length)
          BodyKind.UNTIL_CLOSE -> input
        }
        val buf = ByteArray(1024)
        while (out.size() < limit) {
          val n = stream.read(buf, 0, minOf(buf.size, limit - out.size()))
          if (n < 0) break
          out.write(buf, 0, n)
        }
      } catch (_: Exception) {
      }
      return out.toByteArray()
    }

    /** Standard WHATWG SSE frame parser emitting complete events (one event per blank line). */
    internal fun readSseEvents(input: InputStream, onEvent: (event: String, data: String, id: String?) -> Unit) {
      var eventName = ""
      val dataLines = mutableListOf<String>()
      var eventId: String? = null
      var sawData = false
      var pendingCr = false
      val lineBuf = ByteArrayOutputStream()

      fun dispatchIfReady() {
        if (sawData) {
          onEvent(eventName.ifEmpty { "message" }, dataLines.joinToString("\n"), eventId)
        }
        eventName = ""
        dataLines.clear()
        sawData = false
      }

      fun processLine(rawLine: String) {
        if (rawLine.isEmpty()) {
          dispatchIfReady()
          return
        }
        if (rawLine.startsWith(":")) return
        val colon = rawLine.indexOf(':')
        val field: String
        val rawValue: String
        if (colon < 0) {
          field = rawLine
          rawValue = ""
        } else {
          field = rawLine.substring(0, colon)
          val after = rawLine.substring(colon + 1)
          rawValue = if (after.startsWith(" ")) after.substring(1) else after
        }
        when (field) {
          "event" -> eventName = rawValue
          "data" -> {
            dataLines.add(rawValue)
            sawData = true
          }
          "id" -> if (!rawValue.contains('\u0000')) eventId = rawValue
        }
      }

      val chunk = ByteArray(4096)
      while (true) {
        val n = input.read(chunk)
        if (n < 0) break
        for (i in 0 until n) {
          val b = chunk[i].toInt() and 0xff
          if (pendingCr) {
            pendingCr = false
            if (b == '\n'.code) continue
          }
          if (b == '\r'.code) {
            processLine(lineBuf.toByteArray().toString(Charsets.UTF_8))
            lineBuf.reset()
            pendingCr = true
          } else if (b == '\n'.code) {
            processLine(lineBuf.toByteArray().toString(Charsets.UTF_8))
            lineBuf.reset()
          } else {
            lineBuf.write(b)
          }
        }
      }
      if (lineBuf.size() > 0) {
        processLine(lineBuf.toByteArray().toString(Charsets.UTF_8))
      }
    }
  }
}

/** Decodes HTTP/1.1 `Transfer-Encoding: chunked` on the fly without buffering whole streams. */
internal class ChunkedDecodingInputStream(private val input: InputStream) : InputStream() {
  private var remainingInChunk = 0L
  private var eof = false

  override fun read(): Int {
    val one = ByteArray(1)
    val n = read(one, 0, 1)
    return if (n < 0) -1 else one[0].toInt() and 0xff
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (eof) return -1
    if (len == 0) return 0
    while (remainingInChunk == 0L) {
      val sizeLine = readCrLfLine()
      val size = sizeLine.substringBefore(';').trim().toLongOrNull(16)
        ?: throw IllegalArgumentException("bad_chunk_size")
      if (size < 0L) throw IllegalArgumentException("bad_chunk_size")
      if (size == 0L) {
        while (readCrLfLine().isNotEmpty()) { /* consume trailers */ }
        eof = true
        return -1
      }
      remainingInChunk = size
    }
    val toRead = minOf(len.toLong(), remainingInChunk).toInt()
    val count = input.read(b, off, toRead)
    if (count < 0) throw EOFException()
    remainingInChunk -= count
    if (remainingInChunk == 0L) {
      if (readCrLfLine().isNotEmpty()) throw IllegalArgumentException("bad_chunk_end")
    }
    return count
  }

  private fun readCrLfLine(): String {
    val bytes = ByteArrayOutputStream()
    while (bytes.size() <= 8192) {
      val v = input.read()
      if (v < 0) throw EOFException()
      if (v == '\r'.code) {
        if (input.read() != '\n'.code) throw IllegalArgumentException("bad_line_ending")
        return bytes.toByteArray().toString(Charsets.ISO_8859_1)
      }
      if (v == '\n'.code) throw IllegalArgumentException("bad_line_ending")
      bytes.write(v)
    }
    throw IllegalArgumentException("line_too_large")
  }
}

internal class FixedLengthInputStream(private val input: InputStream, private var remaining: Long) : InputStream() {
  override fun read(): Int {
    if (remaining <= 0L) return -1
    val v = input.read()
    if (v >= 0) remaining -= 1
    return v
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (remaining <= 0L) return -1
    val count = input.read(b, off, minOf(len.toLong(), remaining).toInt())
    if (count > 0) remaining -= count
    return count
  }
}
