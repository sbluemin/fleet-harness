package com.dotobokuri.fleet.mobile.spike

import android.content.Context
import com.dotobokuri.fleet.mobile.BidirectionalRelay
import com.dotobokuri.fleet.mobile.BodyKind
import com.dotobokuri.fleet.mobile.ConnectionFailure
import com.dotobokuri.fleet.mobile.FleetCookieStore
import com.dotobokuri.fleet.mobile.GatewayPolicy
import com.dotobokuri.fleet.mobile.Header
import com.dotobokuri.fleet.mobile.Headers
import com.dotobokuri.fleet.mobile.HttpCodec
import com.dotobokuri.fleet.mobile.HttpRequest
import com.dotobokuri.fleet.mobile.LocalTlsIdentity
import com.dotobokuri.fleet.mobile.LoopbackIdentity
import com.dotobokuri.fleet.mobile.PersistedTarget
import com.dotobokuri.fleet.mobile.RemoteConnection
import com.dotobokuri.fleet.mobile.ResponseSocketPolicy
import com.dotobokuri.fleet.mobile.authority
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.BasicConstraints
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.math.BigInteger
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Date
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

/**
 * Spike single app-owned local HTTPS gateway implementing mobile-internal-spec v0.2 §3:
 * - Persisted app-wide 127.x.y.z:<port> origin (with fallback on BindException)
 * - Embedded static assets at /console/... (zero upstream contact)
 * - Prefix routing /s/<connectionId>/api/v1/... to N simultaneous pinned remote servers
 * - Rejects non-/api/v1/ under /s/<id>/ (404, no upstream socket)
 * - Per-target socket tracking so forgetTarget(id) closes ONLY that target's sockets
 * - Diagnostic /app/v1/probe-delay?ms=N for O8 long-request measurement
 */
internal class SingleOriginGateway(
  private val context: Context,
  private val assets: EmbeddedConsoleAssets,
  private val remote: RemoteConnection,
  private val cookies: FleetCookieStore,
  private val maxConnections: Int = DEFAULT_MAX_CONNECTIONS,
  private val perTargetMaxConnections: Int = 0, // 0 = unlimited (measure raw shared pool)
  private val certTtlMs: Long = 24 * 60 * 60 * 1000L,
  private val prefsName: String = "fleet-mobile-spike-origin",
) : AutoCloseable {

  data class MetricsSnapshot(
    val origin: String,
    val host: String,
    val port: Int,
    val reusedPersistedOrigin: Boolean,
    val bindFallbackOccurred: Boolean,
    val maxConnections: Int,
    val activeConnections: Int,
    val peakConnections: Int,
    val activeSse: Int,
    val activeWs: Int,
    val busyRejections: Long,
    val staticServedCount: Long,
    val static404Count: Long,
    val blockedNonApiCount: Long,
    val unknownServerCount: Long,
    val pinMismatchCount: Long,
    val unreachableCount: Long,
    val unpairedCount: Long,
    val relayedByTarget: Map<String, Long>,
    val activeByTarget: Map<String, Int>,
  )

  private val prefs = context.applicationContext.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
  private val running = AtomicBoolean(false)
  private val permits = Semaphore(maxConnections)
  private val targets = ConcurrentHashMap<String, PersistedTarget>()
  private val targetSemaphores = ConcurrentHashMap<String, Semaphore>()
  private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
  private val socketsByTarget = ConcurrentHashMap<String, MutableSet<Socket>>()
  private val workers: ExecutorService = Executors.newCachedThreadPool { task ->
    Thread(task, "fleet-spike-gw").apply { isDaemon = true }
  }

  private val activeConnections = AtomicInteger(0)
  private val peakConnections = AtomicInteger(0)
  private val activeSse = AtomicInteger(0)
  private val activeWs = AtomicInteger(0)
  private val busyRejections = AtomicLong(0)
  private val staticServedCount = AtomicLong(0)
  private val static404Count = AtomicLong(0)
  private val blockedNonApiCount = AtomicLong(0)
  private val unknownServerCount = AtomicLong(0)
  private val pinMismatchCount = AtomicLong(0)
  private val unreachableCount = AtomicLong(0)
  private val unpairedCount = AtomicLong(0)
  private val relayedByTarget = ConcurrentHashMap<String, AtomicLong>()
  private val activeByTarget = ConcurrentHashMap<String, AtomicInteger>()

  private var server: ServerSocket? = null
  private var acceptThread: Thread? = null
  private lateinit var localTls: LocalTlsIdentity
  private lateinit var identity: LoopbackIdentity

  var reusedPersistedOrigin: Boolean = false
    private set
  var bindFallbackOccurred: Boolean = false
    private set

  val secret: String = ByteArray(32).also(SecureRandom()::nextBytes).let {
    Base64.getUrlEncoder().withoutPadding().encodeToString(it)
  }
  val host: String get() = identity.host
  val port: Int get() = identity.port
  val origin: String get() = identity.origin
  val consoleUrl: String get() = "$origin/console/"
  val localCertificate: X509Certificate get() = localTls.certificate

  fun start() {
    check(running.compareAndSet(false, true))
    try {
      val persisted = loadPersistedIdentity()
      val bound = if (persisted != null) {
        try {
          val tls = createLocalTls(persisted.host, certTtlMs)
          val sock = bindSocket(tls, persisted)
          reusedPersistedOrigin = true
          bindFallbackOccurred = false
          Triple(persisted, tls, sock)
        } catch (_: BindException) {
          bindFallbackOccurred = true
          reusedPersistedOrigin = false
          val fresh = LoopbackIdentity.create()
          val tls = createLocalTls(fresh.host, certTtlMs)
          val sock = bindSocket(tls, fresh)
          savePersistedIdentity(fresh)
          Triple(fresh, tls, sock)
        }
      } else {
        reusedPersistedOrigin = false
        bindFallbackOccurred = false
        val fresh = LoopbackIdentity.create()
        val tls = createLocalTls(fresh.host, certTtlMs)
        val sock = bindSocket(tls, fresh)
        savePersistedIdentity(fresh)
        Triple(fresh, tls, sock)
      }
      identity = bound.first
      localTls = bound.second
      server = bound.third
      acceptThread = Thread(::acceptLoop, "fleet-spike-gw-accept").apply {
        isDaemon = true
        start()
      }
    } catch (failure: Exception) {
      running.set(false)
      throw failure
    }
  }

  fun installLocalCookie() {
    cookies.applyAndAwait(
      origin,
      listOf("$COOKIE_NAME=$secret; HttpOnly; Secure; SameSite=Strict; Path=/"),
    )
  }

  fun registerTarget(target: PersistedTarget) {
    targets[target.id] = target
    if (perTargetMaxConnections > 0) {
      targetSemaphores.computeIfAbsent(target.id) { Semaphore(perTargetMaxConnections) }
    }
    socketsByTarget.computeIfAbsent(target.id) { ConcurrentHashMap.newKeySet() }
    relayedByTarget.computeIfAbsent(target.id) { AtomicLong(0) }
    activeByTarget.computeIfAbsent(target.id) { AtomicInteger(0) }
  }

  /** Remove target and close ONLY sockets belonging to this target id. */
  fun forgetTarget(id: String): Int {
    targets.remove(id)
    targetSemaphores.remove(id)
    val set = socketsByTarget.remove(id) ?: return 0
    val toClose = set.toList()
    toClose.forEach { closeSocket(it, id) }
    return toClose.size
  }

  fun snapshotMetrics(): MetricsSnapshot = MetricsSnapshot(
    origin = origin,
    host = host,
    port = port,
    reusedPersistedOrigin = reusedPersistedOrigin,
    bindFallbackOccurred = bindFallbackOccurred,
    maxConnections = maxConnections,
    activeConnections = activeConnections.get(),
    peakConnections = peakConnections.get(),
    activeSse = activeSse.get(),
    activeWs = activeWs.get(),
    busyRejections = busyRejections.get(),
    staticServedCount = staticServedCount.get(),
    static404Count = static404Count.get(),
    blockedNonApiCount = blockedNonApiCount.get(),
    unknownServerCount = unknownServerCount.get(),
    pinMismatchCount = pinMismatchCount.get(),
    unreachableCount = unreachableCount.get(),
    unpairedCount = unpairedCount.get(),
    relayedByTarget = relayedByTarget.mapValues { it.value.get() },
    activeByTarget = activeByTarget.mapValues { it.value.get() },
  )

  private fun bindSocket(tls: LocalTlsIdentity, id: LoopbackIdentity): SSLServerSocket =
    (tls.context.serverSocketFactory.createServerSocket() as SSLServerSocket).apply {
      reuseAddress = true
      bind(InetSocketAddress(InetAddress.getByName(id.host), id.port), maxOf(maxConnections, 32))
      enabledProtocols = supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
    }

  private fun loadPersistedIdentity(): LoopbackIdentity? {
    val h = prefs.getString("localHost", null) ?: return null
    val p = prefs.getInt("localPort", 0)
    if (p !in 1..65535 || !h.startsWith("127.") || h == "127.0.0.1") return null
    return LoopbackIdentity(h, p)
  }

  private fun savePersistedIdentity(id: LoopbackIdentity) {
    prefs.edit().putString("localHost", id.host).putInt("localPort", id.port).commit()
  }

  private fun acceptLoop() {
    while (running.get()) {
      val client = try { server?.accept() ?: break } catch (_: Exception) { break }
      if (!permits.tryAcquire()) {
        busyRejections.incrementAndGet()
        client.use { writeGatewayError(it, 503, "Service Unavailable", "busy") }
        continue
      }
      val cur = activeConnections.incrementAndGet()
      peakConnections.accumulateAndGet(cur, ::maxOf)
      activeSockets += client
      if (!running.get()) {
        closeSocket(client, null)
        activeConnections.decrementAndGet()
        permits.release()
        continue
      }
      try {
        workers.execute {
          try {
            handle(client)
          } catch (_: Exception) {
          } finally {
            closeSocket(client, null)
            activeConnections.decrementAndGet()
            permits.release()
          }
        }
      } catch (_: RejectedExecutionException) {
        closeSocket(client, null)
        activeConnections.decrementAndGet()
        permits.release()
      }
    }
  }

  private fun handle(client: Socket) {
    client.soTimeout = SOCKET_TIMEOUT_MS
    val input = BufferedInputStream(client.getInputStream())
    val output = BufferedOutputStream(client.getOutputStream())
    val request = try { HttpCodec.readRequest(input) } catch (_: Exception) {
      writePlainError(output, 400, "Bad Request")
      return
    }
    val expectedHost = "$host:$port"
    if (request.host != expectedHost || !request.hasCookie(COOKIE_NAME, secret)) {
      writePlainError(output, 403, "Forbidden")
      return
    }
    if (request.method == "CONNECT" || request.target.startsWith("http://") || request.target.startsWith("https://") ||
      !request.target.startsWith("/") || request.target.startsWith("//")) {
      writePlainError(output, 400, "Bad Request")
      return
    }

    val pathOnly = request.target.substringBefore('?')
    when {
      pathOnly == "/console" || pathOnly.startsWith("/console/") -> handleStatic(request, output)
      pathOnly.startsWith("/s/") -> handlePrefixRelay(client, input, output, request)
      pathOnly == "/app/v1/probe-delay" -> handleAppProbeDelay(request, output)
      pathOnly == "/app/v1/metrics" -> handleAppMetrics(output)
      else -> writePlainError(output, 404, "Not Found")
    }
  }

  private fun handleStatic(request: HttpRequest, output: BufferedOutputStream) {
    if (request.method != "GET" && request.method != "HEAD") {
      writePlainError(output, 405, "Method Not Allowed")
      return
    }
    val resolved = assets.resolve(request.target, request.headers.first("Accept"))
    if (resolved == null) {
      static404Count.incrementAndGet()
      writePlainError(output, 404, "Not Found")
      return
    }
    staticServedCount.incrementAndGet()
    val authority = "$host:$port"
    val headers = mutableListOf(
      Header("Content-Type", resolved.mime),
      Header("Content-Length", resolved.bytes.size.toString()),
      Header("X-Content-Type-Options", "nosniff"),
      Header("Cache-Control", if (resolved.isEntryDocument) "no-store" else "public, max-age=31536000, immutable"),
      Header("Connection", "close"),
    )
    if (resolved.isEntryDocument) {
      headers += Header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://$authority wss://$authority; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      )
    }
    HttpCodec.writeHead(output, "HTTP/1.1 200 OK", Headers(headers))
    if (request.method != "HEAD") {
      output.write(resolved.bytes)
    }
    output.flush()
  }

  private fun handleAppMetrics(output: BufferedOutputStream) {
    val m = snapshotMetrics()
    val json = JSONObject()
      .put("origin", m.origin)
      .put("activeConnections", m.activeConnections)
      .put("peakConnections", m.peakConnections)
      .put("maxConnections", m.maxConnections)
      .put("activeSse", m.activeSse)
      .put("activeWs", m.activeWs)
      .put("busyRejections", m.busyRejections)
      .put("staticServedCount", m.staticServedCount)
      .put("static404Count", m.static404Count)
      .put("blockedNonApiCount", m.blockedNonApiCount)
      .put("unknownServerCount", m.unknownServerCount)
      .put("pinMismatchCount", m.pinMismatchCount)
      .put("unreachableCount", m.unreachableCount)
      .put("unpairedCount", m.unpairedCount)
      .toString()
      .toByteArray(Charsets.UTF_8)
    HttpCodec.writeHead(
      output,
      "HTTP/1.1 200 OK",
      Headers(listOf(
        Header("Content-Type", "application/json; charset=utf-8"),
        Header("Content-Length", json.size.toString()),
        Header("X-Content-Type-Options", "nosniff"),
        Header("Cache-Control", "no-store"),
        Header("Connection", "close"),
      )),
    )
    output.write(json)
    output.flush()
  }

  private fun handleAppProbeDelay(request: HttpRequest, output: BufferedOutputStream) {
    val query = request.target.substringAfter('?', "")
    val delayMs = query.split('&')
      .mapNotNull { kv -> kv.split('=', limit = 2).takeIf { it.size == 2 && it[0] == "ms" }?.get(1)?.toLongOrNull() }
      .firstOrNull()
      ?.coerceIn(0L, 60_000L) ?: 0L
    val start = System.currentTimeMillis()
    if (delayMs > 0) Thread.sleep(delayMs)
    val elapsed = System.currentTimeMillis() - start
    val body = JSONObject().put("ok", true).put("requestedMs", delayMs).put("elapsedMs", elapsed).toString().toByteArray(Charsets.UTF_8)
    HttpCodec.writeHead(
      output,
      "HTTP/1.1 200 OK",
      Headers(listOf(
        Header("Content-Type", "application/json; charset=utf-8"),
        Header("Content-Length", body.size.toString()),
        Header("X-Content-Type-Options", "nosniff"),
        Header("Cache-Control", "no-store"),
        Header("Connection", "close"),
      )),
    )
    output.write(body)
    output.flush()
  }

  private fun handlePrefixRelay(
    client: Socket,
    input: InputStream,
    output: BufferedOutputStream,
    request: HttpRequest,
  ) {
    // Parse /s/<id>/<rest> preserving query string
    val withoutPrefix = request.target.removePrefix("/s/")
    val slashIdx = withoutPrefix.indexOf('/')
    if (slashIdx <= 0) {
      blockedNonApiCount.incrementAndGet()
      writePlainError(output, 404, "Not Found")
      return
    }
    val targetId = withoutPrefix.substring(0, slashIdx)
    val upstreamTarget = withoutPrefix.substring(slashIdx) // starts with "/"
    val upstreamPathOnly = upstreamTarget.substringBefore('?')

    // Spec v0.2 §3: stripped path MUST start with /api/v1/ (never relay /console/ or anything outside contract paths)
    if (!upstreamPathOnly.startsWith("/api/v1/") ||
      upstreamPathOnly.contains("..") ||
      upstreamPathOnly.contains("//") ||
      upstreamPathOnly.contains('\\')) {
      blockedNonApiCount.incrementAndGet()
      writePlainError(output, 404, "Not Found")
      return
    }

    val target = targets[targetId]
    if (target == null) {
      unknownServerCount.incrementAndGet()
      writeGatewayError(output, 404, "Not Found", "unknown_server")
      return
    }

    val targetPermit = if (perTargetMaxConnections > 0) targetSemaphores[targetId] else null
    if (targetPermit != null && !targetPermit.tryAcquire()) {
      busyRejections.incrementAndGet()
      writeGatewayError(output, 503, "Service Unavailable", "busy")
      return
    }

    val targetCounter = activeByTarget.computeIfAbsent(targetId) { AtomicInteger(0) }
    targetCounter.incrementAndGet()
    socketsByTarget.computeIfAbsent(targetId) { ConcurrentHashMap.newKeySet() }.add(client)

    try {
      // Check pairing credential before hitting upstream (except /api/v1/join)
      val remoteCookie = cookies.readRemote(target.origin, target.port)
      if (remoteCookie == null && upstreamPathOnly != "/api/v1/join") {
        unpairedCount.incrementAndGet()
        writeGatewayError(output, 401, "Unauthorized", "unpaired")
        return
      }

      val websocket = request.isWebSocketUpgrade
      val websocketKey = if (websocket) request.headers.first("Sec-WebSocket-Key")?.takeIf(String::isNotBlank) else null
      if (websocket && websocketKey == null) {
        writePlainError(output, 400, "Bad Request")
        return
      }

      val upstream = try {
        remote.openPinnedSocket(target)
      } catch (failure: ConnectionFailure) {
        if (failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified") {
          pinMismatchCount.incrementAndGet()
          writeGatewayError(output, 502, "Bad Gateway", "pin_mismatch")
        } else {
          unreachableCount.incrementAndGet()
          writeGatewayError(output, 502, "Bad Gateway", "unreachable")
        }
        return
      } catch (_: Exception) {
        unreachableCount.incrementAndGet()
        writeGatewayError(output, 502, "Bad Gateway", "unreachable")
        return
      }

      activeSockets += upstream
      socketsByTarget[targetId]?.add(upstream)
      if (!running.get() || !targets.containsKey(targetId)) {
        closeSocket(upstream, targetId)
        return
      }

      relayedByTarget.computeIfAbsent(targetId) { AtomicLong(0) }.incrementAndGet()
      try {
        relayRequest(request, upstreamTarget, target, remoteCookie, input, upstream, websocket)
        relayResponse(client, input, upstream, output, target, targetId, request.method, websocket, websocketKey)
      } catch (_: Exception) {
        if (!client.isClosed) {
          try { writeGatewayError(output, 502, "Bad Gateway", "unreachable") } catch (_: Exception) { }
        }
      } finally {
        closeSocket(upstream, targetId)
      }
    } finally {
      socketsByTarget[targetId]?.remove(client)
      targetCounter.decrementAndGet()
      targetPermit?.release()
    }
  }

  private fun relayRequest(
    request: HttpRequest,
    upstreamTarget: String,
    target: PersistedTarget,
    remoteCookie: String?,
    localInput: InputStream,
    upstream: SSLSocket,
    websocket: Boolean,
  ) {
    val output = BufferedOutputStream(upstream.outputStream)
    var rewritten = GatewayPolicy.rewriteRequestHeaders(
      request.headers,
      origin,
      target.origin,
      target.authority,
      remoteCookie,
      websocket,
    )
    if (request.bodyKind == BodyKind.CHUNKED) {
      rewritten = Headers(rewritten.entries + Header("Transfer-Encoding", "chunked"))
    }
    HttpCodec.writeHead(output, "${request.method} $upstreamTarget HTTP/1.1", rewritten)
    when (request.bodyKind) {
      BodyKind.NONE -> output.flush()
      is BodyKind.FIXED -> {
        HttpCodec.copyExactly(localInput, output, request.bodyKind.length)
        output.flush()
      }
      BodyKind.CHUNKED -> {
        HttpCodec.copyChunked(localInput, output, decode = false)
        output.flush()
      }
      BodyKind.UNTIL_CLOSE -> throw IllegalArgumentException("request_body_until_close")
    }
  }

  private fun relayResponse(
    client: Socket,
    localInput: InputStream,
    upstream: SSLSocket,
    localOutput: BufferedOutputStream,
    target: PersistedTarget,
    targetId: String,
    requestMethod: String,
    websocket: Boolean,
    websocketKey: String?,
  ) {
    val input = BufferedInputStream(upstream.inputStream)
    ResponseSocketPolicy.prepareForHeaders(upstream)
    val response = HttpCodec.readResponse(input, requestMethod)
    if (response.code in 300..399) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      return
    }
    if (websocket && response.code == 101 && !GatewayPolicy.validWebSocketAccept(websocketKey!!, response.headers)) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      return
    }
    val setCookies = response.headers.values("Set-Cookie")
    if (setCookies.isNotEmpty()) cookies.applyRemoteAndAwait(target.origin, target.port, setCookies)
    val rewritten = try {
      GatewayPolicy.rewriteResponseHeaders(response.headers, target.origin, origin, websocket && response.code == 101)
    } catch (_: IllegalArgumentException) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      return
    }
    HttpCodec.writeHead(localOutput, response.statusLine, rewritten)
    localOutput.flush()
    if (websocket && response.code == 101) {
      client.soTimeout = 0
      upstream.soTimeout = 0
      activeWs.incrementAndGet()
      try {
        BidirectionalRelay.run(client, localInput, input, localOutput, upstream, workers) { s -> closeSocket(s, targetId) }
      } finally {
        activeWs.decrementAndGet()
      }
      return
    }
    ResponseSocketPolicy.prepare(upstream, response)
    if (response.isEventStream) {
      client.soTimeout = 0
      activeSse.incrementAndGet()
    }
    try {
      when (response.bodyKind) {
        BodyKind.NONE -> Unit
        is BodyKind.FIXED -> HttpCodec.copyExactly(input, localOutput, response.bodyKind.length, flushEach = response.isEventStream)
        BodyKind.CHUNKED -> HttpCodec.copyChunked(input, localOutput, decode = false, flushEach = response.isEventStream)
        BodyKind.UNTIL_CLOSE -> HttpCodec.copyUntilEof(input, localOutput, response.isEventStream)
      }
      localOutput.flush()
    } finally {
      if (response.isEventStream) activeSse.decrementAndGet()
    }
  }

  override fun close() {
    if (!running.compareAndSet(true, false)) return
    try { server?.close() } catch (_: Exception) { }
    acceptThread?.interrupt()
    activeSockets.toList().forEach { closeSocket(it, null) }
    socketsByTarget.clear()
    workers.shutdownNow()
  }

  private fun closeSocket(socket: Socket, targetId: String?) {
    activeSockets -= socket
    if (targetId != null) socketsByTarget[targetId]?.remove(socket)
    try { socket.close() } catch (_: Exception) { }
  }

  private fun writeGatewayError(socket: Socket, code: Int, reason: String, errorCode: String) {
    try {
      writeGatewayError(BufferedOutputStream(socket.getOutputStream()), code, reason, errorCode)
    } catch (_: Exception) { }
  }

  private fun writeGatewayError(output: OutputStream, code: Int, reason: String, errorCode: String) {
    try {
      val body = """{"error":{"code":"$errorCode"}}""".toByteArray(Charsets.UTF_8)
      HttpCodec.writeHead(
        output,
        "HTTP/1.1 $code $reason",
        Headers(listOf(
          Header("Content-Type", "application/json; charset=utf-8"),
          Header("Content-Length", body.size.toString()),
          Header("X-Content-Type-Options", "nosniff"),
          Header("X-Fleet-Gateway-Error", errorCode),
          Header("Cache-Control", "no-store"),
          Header("Connection", "close"),
        )),
      )
      output.write(body)
      output.flush()
    } catch (_: Exception) { }
  }

  private fun writePlainError(output: OutputStream, code: Int, reason: String) {
    try {
      val body = "$reason\n".toByteArray(Charsets.UTF_8)
      HttpCodec.writeHead(
        output,
        "HTTP/1.1 $code $reason",
        Headers(listOf(
          Header("Content-Type", "text/plain; charset=utf-8"),
          Header("Content-Length", body.size.toString()),
          Header("X-Content-Type-Options", "nosniff"),
          Header("Cache-Control", "no-store"),
          Header("Connection", "close"),
        )),
      )
      output.write(body)
      output.flush()
    } catch (_: Exception) { }
  }

  companion object {
    const val COOKIE_NAME = "fleet_mobile_gateway"
    const val DEFAULT_MAX_CONNECTIONS = 16
    const val SOCKET_TIMEOUT_MS = 30_000

    fun createLocalTls(host: String, ttlMs: Long, now: Date = Date()): LocalTlsIdentity {
      if (ttlMs == 24 * 60 * 60 * 1000L) return LocalTlsIdentity.create(host, now)
      val keys = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
      val subject = X500Name("CN=$host")
      val notBefore = Date(now.time - 5_000)
      val notAfter = Date(now.time + ttlMs)
      val certificate = JcaX509CertificateConverter().getCertificate(
        JcaX509v3CertificateBuilder(
          subject,
          BigInteger(160, SecureRandom()),
          notBefore,
          notAfter,
          subject,
          keys.public,
        )
          .addExtension(Extension.basicConstraints, true, BasicConstraints(false))
          .addExtension(Extension.subjectAlternativeName, false, GeneralNames(GeneralName(GeneralName.iPAddress, host)))
          .build(JcaContentSignerBuilder("SHA256withECDSA").build(keys.private)),
      ).apply { verify(keys.public) }
      val password = ByteArray(32).also(SecureRandom()::nextBytes).let { Base64.getEncoder().encodeToString(it).toCharArray() }
      val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null)
        setKeyEntry("loopback", keys.private, password, arrayOf(certificate))
      }
      val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, password) }
      val context = SSLContext.getInstance("TLS").apply { init(managers.keyManagers, null, SecureRandom()) }
      return LocalTlsIdentity(context, certificate)
    }
  }
}
