package com.dotobokuri.fleet.mobile

import android.util.Log
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

/**
 * Global (48) + per-target (16) relay connection quota (mobile-internal-spec v1 §3).
 * Used ONLY for upstream remote relays (`/s/<id>/api/v1/…` and multiplexed SSE channels);
 * static `/console/` and `/app/v1/` control requests never contend for this pool.
 */
internal class RelayQuota(
  val globalMax: Int = GLOBAL_MAX,
  val perTargetMax: Int = PER_TARGET_MAX,
) {
  private val global = Semaphore(globalMax)
  private val perTarget = ConcurrentHashMap<String, Semaphore>()

  inner class Lease(private val targetSemaphore: Semaphore) {
    private val released = AtomicBoolean(false)
    fun release() {
      if (released.compareAndSet(false, true)) {
        targetSemaphore.release()
        global.release()
      }
    }
  }

  fun tryAcquire(targetId: String): Lease? {
    if (!global.tryAcquire()) return null
    val targetSem = perTarget.computeIfAbsent(targetId) { Semaphore(perTargetMax) }
    if (!targetSem.tryAcquire()) {
      global.release()
      return null
    }
    return Lease(targetSem)
  }

  fun dropTarget(targetId: String) {
    perTarget.remove(targetId)
  }

  companion object {
    const val GLOBAL_MAX = 48
    const val PER_TARGET_MAX = 16
  }
}

/**
 * Async QR scan request coordinator (mobile-internal-spec v1 §4.3).
 *
 * `POST /app/v1/scan` returns `202 {"request":"<id>"}` without holding the HTTP socket open.
 * When the native RN camera finishes or cancels, [complete] records the one-shot result and
 * triggers `fleet-mobile-call` (`{request}` only — never the link); the document fetches the
 * result once via `GET /app/v1/scan/<request>`.
 */
internal class ScanCoordinator(
  private val onRequestOpen: (String) -> Unit,
  private val onRequestReady: (String) -> Unit,
) {
  sealed interface TakeResult {
    data object NotFound : TakeResult
    data object Pending : TakeResult
    data class Ready(val accessLink: String?) : TakeResult
  }

  private class Entry {
    @Volatile var done: Boolean = false
    @Volatile var accessLink: String? = null
  }

  private val entries = ConcurrentHashMap<String, Entry>()

  fun start(): String {
    val requestId = UUID.randomUUID().toString()
    entries[requestId] = Entry()
    onRequestOpen(requestId)
    return requestId
  }

  fun complete(requestId: String, accessLink: String?): Boolean {
    val entry = entries[requestId] ?: return false
    entry.accessLink = accessLink
    entry.done = true
    onRequestReady(requestId)
    return true
  }

  fun take(requestId: String): TakeResult {
    val entry = entries[requestId] ?: return TakeResult.NotFound
    if (!entry.done) return TakeResult.Pending
    entries.remove(requestId, entry)
    return TakeResult.Ready(entry.accessLink)
  }
}

/**
 * Single app-owned HTTPS loopback gateway implementing mobile-internal-spec v1.1 §3, §4.3, §5.1.
 *
 * Routes:
 * 1. `/console` & `/console/…` — embedded static assets from [ConsoleAssets] (zero upstream traffic).
 * 2. `/s/<id>/api/v1/…` — prefix-stripped HTTP/WebSocket relay to pinned remote targets.
 * 3. `/app/v1/…` — local control API & multiplexed SSE hub (`GET /app/v1/events`, channels,
 *    `servers`, `attach`, `reopen`, `label`, async `scan`).
 * 4. Anything else — `404`.
 *
 * Device log format (spec v1.1 §3, tag `FleetGateway`, zero paths/queries/addresses/cookies/links/bodies):
 * - `gw console <METHOD> <status> <ms>ms`
 * - `gw app <METHOD> <status> <ms>ms`
 * - `gw s <connectionId> <METHOD> <status> <ms>ms [<gatewayError>]`
 * - `gw ws <connectionId> open <status>` / `gw ws <connectionId> end <ms>ms`
 * - `gw ch <connectionId> open <status> [<gatewayError>]` / `gw ch <connectionId> end <status>`
 */
internal class AppGateway(
  private val assets: ConsoleAssets,
  private val targetStore: TargetStore,
  private val deviceStorage: DeviceStorageStore,
  private val remote: RemoteConnection,
  private val cookies: FleetCookieStore,
  private val cookieLedger: OriginCookieLedger,
  private val deviceNameProvider: () -> String,
  private val onServersChanged: () -> Unit = {},
  private val onScanRequested: (String) -> Unit = {},
  private val onScanReady: (String) -> Unit = {},
  private val relayQuota: RelayQuota = RelayQuota(),
  private val certTtlMs: Long = LocalTlsIdentity.DEFAULT_TTL_MS,
  private val keepaliveIntervalMs: Long = MultiplexedEventHub.KEEPALIVE_INTERVAL_MS,
  private val identityFactory: () -> LoopbackIdentity = { LoopbackIdentity.create() },
  private val logSink: (String) -> Unit = ::defaultLogSink,
) : AutoCloseable {

  init {
    require(remote.cookieLedger === cookieLedger) {
      "AppGateway and RemoteConnection must share the same OriginCookieLedger instance"
    }
  }

  private val running = AtomicBoolean(false)
  private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
  private val socketsByTarget = ConcurrentHashMap<String, MutableSet<Socket>>()
  private val inFlightAttach = ConcurrentHashMap<String, CompletableFuture<AttachServerOutcome>>()
  private val activeAttachAborts = ConcurrentHashMap<String, JoinAbortHandle>()
  private val pendingForgetCounts = ConcurrentHashMap<String, AtomicInteger>()
  private val localInFlight = AtomicInteger(0)
  private val workers: ExecutorService = Executors.newCachedThreadPool { task ->
    Thread(task, "fleet-app-gateway").apply { isDaemon = true }
  }

  val scanCoordinator = ScanCoordinator(onRequestOpen = onScanRequested, onRequestReady = onScanReady)
  val eventHub = MultiplexedEventHub(
    localOrigin = { origin },
    targetLookup = { id -> targetStore.findById(id) },
    remote = remote,
    cookies = cookies,
    relayQuota = relayQuota,
    workers = workers,
    onServerReclaimed = ::markServerClosed,
    keepaliveIntervalMs = keepaliveIntervalMs,
    logSink = logSink,
    cookieLedger = cookieLedger,
  )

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
      val persisted = targetStore.appOrigin()
      val bound = if (persisted != null) {
        try {
          val tls = LocalTlsIdentity.create(persisted.host, ttlMs = certTtlMs)
          val sock = bindSocket(tls, persisted)
          reusedPersistedOrigin = true
          bindFallbackOccurred = false
          Triple(persisted, tls, sock)
        } catch (_: BindException) {
          bindFallbackOccurred = true
          reusedPersistedOrigin = false
          val fresh = identityFactory()
          val tls = LocalTlsIdentity.create(fresh.host, ttlMs = certTtlMs)
          val sock = bindSocket(tls, fresh)
          targetStore.saveAppOrigin(fresh)
          Triple(fresh, tls, sock)
        }
      } else {
        reusedPersistedOrigin = false
        bindFallbackOccurred = false
        val fresh = identityFactory()
        val tls = LocalTlsIdentity.create(fresh.host, ttlMs = certTtlMs)
        val sock = bindSocket(tls, fresh)
        targetStore.saveAppOrigin(fresh)
        Triple(fresh, tls, sock)
      }
      identity = bound.first
      localTls = bound.second
      server = bound.third
      acceptThread = Thread(::acceptLoop, "fleet-app-gateway-accept").apply {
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

  /**
   * Pair/add a server from an access link (spec §4.3, §5, §5.1 credential ordering).
   * Serialized per remote origin alongside `attach` and `reopen` via [OriginCookieLedger.withOriginJoinLock].
   */
  fun addServerFromLink(rawLink: String): AddServerOutcome {
    val parsed = try {
      AccessLink.parse(rawLink)
    } catch (_: IllegalArgumentException) {
      return AddServerOutcome.Failure("pairing_target_invalid")
    }
    return cookieLedger.withOriginJoinLock(parsed.origin) {
      val existing = targetStore.find(parsed.origin)
      val candidate = parsed.withoutCredential(LoopbackIdentity.PLACEHOLDER).let {
        if (existing != null) it.copy(id = existing.id) else it
      }
      try {
        remote.preflight(candidate)
      } catch (failure: ConnectionFailure) {
        val mapped = when (failure.code) {
          "remote_link_fingerprint_mismatch", "remote_link_unverified" -> "pin_mismatch"
          "remote_link_host_mismatch" -> "host_mismatch"
          else -> "unreachable"
        }
        return@withOriginJoinLock AddServerOutcome.Failure(mapped, failure.retryAfterSeconds)
      } catch (_: Exception) {
        return@withOriginJoinLock AddServerOutcome.Failure("unreachable")
      }

      val (cookieSnapshot, snapshotGeneration) = try {
        cookieLedger.snapshotWithGeneration(candidate.origin, candidate.port)
      } catch (_: Exception) {
        return@withOriginJoinLock AddServerOutcome.Failure("remote_link_cookie_failed")
      }

      val outcome = remote.joinWithAccess(candidate, parsed.token, deviceNameProvider())
      when (outcome) {
        is JoinOutcome.Success -> {
          val stored = targetStore.upsertServer(candidate)
          if (stored == null) {
            try {
              cookieLedger.restoreIfGenerationMatches(
                candidate.origin,
                candidate.port,
                cookieSnapshot,
                cookieLedger.currentGeneration(candidate.origin),
              )
            } catch (_: Exception) {
            }
            AddServerOutcome.Failure("remote_target_persist_failed")
          } else {
            onServersChanged()
            AddServerOutcome.Success(stored.id)
          }
        }
        is JoinOutcome.Failure -> {
          try {
            cookieLedger.restoreIfGenerationMatches(
              candidate.origin,
              candidate.port,
              cookieSnapshot,
              snapshotGeneration,
            )
          } catch (_: Exception) {
          }
          AddServerOutcome.Failure(outcome.reason, outcome.retryAfterSeconds)
        }
      }
    }
  }

  /**
   * Forget a server by id (spec §5.1 5-다): serialized on the origin's join queue so record removal,
   * socket/channel teardown, cookie clear, and generation increment run as one atomic unit alongside
   * `add`/`attach`/`reopen`. Marks [id] in [pendingForgetIds] immediately so an already in-flight
   * `attach`/`reopen` cannot report success after forget was requested.
   */
  internal fun isForgetPending(id: String): Boolean =
    (pendingForgetCounts[id]?.get() ?: 0) > 0

  fun forgetServer(id: String): Boolean {
    val target = targetStore.findById(id) ?: return false
    val counter = pendingForgetCounts.computeIfAbsent(id) { AtomicInteger(0) }
    counter.incrementAndGet()
    // Spec §5.1 item 6: abort any in-flight attach/reopen join for this target immediately so
    // the origin join lock frees without waiting for the 8s timeout; never aborts in-flight add.
    activeAttachAborts[id]?.abort()
    return try {
      cookieLedger.withOriginJoinLock(target.origin) {
        val removed = targetStore.removeById(id) ?: return@withOriginJoinLock false
        closeTargetSockets(id)
        eventHub.closeTargetChannels(id)
        relayQuota.dropTarget(id)
        try {
          cookieLedger.clearAndAdvance(removed.origin, removed.port)
        } catch (_: Exception) {
        }
        deviceStorage.removeByPrefix("c:$id:")
        onServersChanged()
        true
      }
    } finally {
      if (counter.decrementAndGet() <= 0) {
        pendingForgetCounts.remove(id, counter)
      }
    }
  }

  /** Persist `closed = true` synchronously and close ONLY that target's other sockets/channels. */
  fun markServerClosed(id: String, closeSocketsNow: Boolean = true) {
    val updated = targetStore.setClosed(id, true) ?: return
    if (closeSocketsNow) {
      closeTargetSockets(updated.id)
      eventHub.closeTargetChannels(updated.id)
    }
    onServersChanged()
  }

  /** Close ONLY active relay sockets belonging to [targetId]. */
  fun closeTargetSockets(targetId: String): Int {
    val set = socketsByTarget.remove(targetId) ?: return 0
    val list = ArrayList(set)
    list.forEach { closeSocket(it, targetId) }
    return list.size
  }

  /**
   * Single-flight token-less attach (`POST /app/v1/servers/<id>/attach` or `reopen`).
   *
   * Spec §5.1 / Contract v0.35 / credential ordering (4eb0f09f):
   * - Single-flight keys are split between `id:attach` and `id:reopen` so `reopen` never piggybacks on
   *   an in-flight `attach`.
   * - Serialized per remote origin alongside `addServerFromLink` via [OriginCookieLedger.withOriginJoinLock].
   * - While `closed` is set, ONLY `reopen` may contact the server; `closed` stays persisted during the join
   *   and is cleared synchronously ONLY after a 2xx join response, before returning success.
   * - A non-reopen `attach` whose join finishes 2xx after the target became `closed` returns `closed`.
   */
  fun attachServer(id: String, reopen: Boolean): AttachServerOutcome {
    val current = targetStore.findById(id) ?: return AttachServerOutcome.NotFound
    if (!reopen && current.closed) {
      return AttachServerOutcome.Result(JoinOutcome.Failure("closed"))
    }

    val flightKey = "${current.id}:${if (reopen) "reopen" else "attach"}"
    val created = CompletableFuture<AttachServerOutcome>()
    val existing = inFlightAttach.putIfAbsent(flightKey, created)
    if (existing != null) {
      return try {
        existing.get()
      } catch (_: Exception) {
        AttachServerOutcome.Result(JoinOutcome.Failure("unreachable"))
      }
    }

    return try {
      val result: AttachServerOutcome = cookieLedger.withOriginJoinLock(current.origin) {
        if (isForgetPending(id)) return@withOriginJoinLock AttachServerOutcome.NotFound
        val latest = targetStore.findById(id) ?: return@withOriginJoinLock AttachServerOutcome.NotFound
        if (!reopen && latest.closed) {
          return@withOriginJoinLock AttachServerOutcome.Result(JoinOutcome.Failure("closed"))
        }
        val abortHandle = JoinAbortHandle()
        activeAttachAborts[id] = abortHandle
        val outcome = try {
          // Re-check after registering abortHandle so forgetServer cannot slip past without aborting.
          if (isForgetPending(id)) return@withOriginJoinLock AttachServerOutcome.NotFound
          remote.joinWithAccess(
            target = latest,
            token = null,
            deviceName = deviceNameProvider(),
            abortHandle = abortHandle,
          )
        } finally {
          activeAttachAborts.remove(id, abortHandle)
        }
        // Spec §5.1 5-가: if target was forgotten (or forget is queued) while join was in flight,
        // never return success and never write/clear `closed` on a missing record.
        if (isForgetPending(id)) return@withOriginJoinLock AttachServerOutcome.NotFound
        val after = targetStore.findById(id) ?: return@withOriginJoinLock AttachServerOutcome.NotFound
        val finalOutcome = when (outcome) {
          is JoinOutcome.Success -> {
            when {
              !reopen && after.closed -> JoinOutcome.Failure("closed")
              reopen && after.closed -> {
                val cleared = targetStore.setClosed(id, false)
                if (cleared == null) {
                  return@withOriginJoinLock AttachServerOutcome.NotFound
                } else {
                  onServersChanged()
                  outcome
                }
              }
              else -> outcome
            }
          }
          is JoinOutcome.Failure -> {
            if (outcome.serverReason != null) {
              // Spec §4.3 & §5.1: join 401 with reason or tokenless join 409 ends the session;
              // persist `closed = true`, tear down this target's sockets/channels, and notify listeners.
              markServerClosed(id, closeSocketsNow = true)
            } else if (outcome.reason == "unauthorized") {
              onServersChanged()
            }
            outcome
          }
        }
        AttachServerOutcome.Result(finalOutcome)
      }
      created.complete(result)
      result
    } catch (_: Exception) {
      val fail = AttachServerOutcome.Result(JoinOutcome.Failure("unreachable"))
      created.complete(fail)
      fail
    } finally {
      inFlightAttach.remove(flightKey, created)
    }
  }

  private fun bindSocket(tls: LocalTlsIdentity, id: LoopbackIdentity): SSLServerSocket =
    (tls.context.serverSocketFactory.createServerSocket() as SSLServerSocket).apply {
      reuseAddress = true
      bind(InetSocketAddress(InetAddress.getByName(id.host), id.port), 64)
      enabledProtocols = supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
    }

  private fun acceptLoop() {
    while (running.get()) {
      val client = try { server?.accept() ?: break } catch (_: Exception) { break }
      activeSockets += client
      if (!running.get()) {
        closeSocket(client, null)
        continue
      }
      try {
        workers.execute {
          try {
            handle(client)
          } catch (_: Exception) {
            // A client disconnect must never escape a gateway worker and crash the app.
          } finally {
            closeSocket(client, null)
          }
        }
      } catch (_: RejectedExecutionException) {
        closeSocket(client, null)
      }
    }
  }

  private fun handle(client: Socket) {
    val startNs = System.nanoTime()
    client.soTimeout = SOCKET_TIMEOUT_MS
    val input = BufferedInputStream(client.getInputStream())
    val output = BufferedOutputStream(client.getOutputStream())
    val request = try {
      HttpCodec.readRequest(input)
    } catch (_: java.io.EOFException) {
      // Chromium speculative preconnect or initial untrusted-cert probe closed before sending a request.
      return
    } catch (_: javax.net.ssl.SSLException) {
      return
    } catch (_: java.net.SocketException) {
      return
    } catch (_: Exception) {
      writePlainError(output, 400, "Bad Request")
      logLocal("other", "INVALID", 400, startNs)
      return
    }

    val expectedHost = "$host:$port"
    if (request.host != expectedHost || !request.hasCookie(COOKIE_NAME, secret)) {
      writePlainError(output, 403, "Forbidden")
      logLocal("other", request.method, 403, startNs)
      return
    }
    if (request.method == "CONNECT" || request.target.startsWith("http://") || request.target.startsWith("https://") ||
      !request.target.startsWith("/") || request.target.startsWith("//")) {
      writePlainError(output, 400, "Bad Request")
      logLocal("other", request.method, 400, startNs)
      return
    }

    val pathOnly = request.target.substringBefore('?')
    when {
      pathOnly == "/console" || pathOnly.startsWith("/console/") -> handleStatic(request, output, startNs)
      pathOnly.startsWith("/s/") -> {
        if (GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(request.headers)) {
          val rawId = pathOnly.removePrefix("/s/").substringBefore('/')
          writeGatewayError(output, 403, "Forbidden", "navigation_refused")
          logRelay(if (rawId.isNotEmpty()) rawId else "invalid", request.method, 403, startNs, "navigation_refused")
        } else {
          handleRelay(client, input, output, request, startNs)
        }
      }
      pathOnly.startsWith("/app/v1/") -> {
        if (GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(request.headers)) {
          writeGatewayError(output, 403, "Forbidden", "navigation_refused")
          logLocal("app", request.method, 403, startNs)
        } else {
          handleControl(client, input, output, request, pathOnly, startNs)
        }
      }
      else -> {
        writePlainError(output, 404, "Not Found")
        logLocal("other", request.method, 404, startNs)
      }
    }
  }

  private fun handleStatic(request: HttpRequest, output: BufferedOutputStream, startNs: Long) {
    localInFlight.incrementAndGet()
    try {
      if (request.method != "GET" && request.method != "HEAD") {
        writePlainError(output, 405, "Method Not Allowed")
        logLocal("console", request.method, 405, startNs)
        return
      }
      val resolved = assets.resolve(request.target, request.headers.first("Accept"))
      if (resolved == null) {
        writePlainError(output, 404, "Not Found")
        logLocal("console", request.method, 404, startNs)
        return
      }
      val authority = "$host:$port"
      val headers = mutableListOf(
        Header("Content-Type", resolved.mime),
        Header("Content-Length", resolved.bytes.size.toString()),
        Header("X-Content-Type-Options", "nosniff"),
        Header("Cache-Control", if (resolved.isEntryDocument) "no-store" else "public, max-age=31536000, immutable"),
        Header("Connection", "close"),
      )
      if (resolved.isEntryDocument) {
        headers += Header("Content-Security-Policy", entryDocumentCsp(authority))
      }
      HttpCodec.writeHead(output, "HTTP/1.1 200 OK", Headers(headers))
      if (request.method != "HEAD") output.write(resolved.bytes)
      output.flush()
      logLocal("console", request.method, 200, startNs)
    } finally {
      localInFlight.decrementAndGet()
    }
  }

  private fun handleRelay(
    client: Socket,
    input: InputStream,
    output: BufferedOutputStream,
    request: HttpRequest,
    startNs: Long,
  ) {
    val withoutPrefix = request.target.removePrefix("/s/")
    val slashIdx = withoutPrefix.indexOf('/')
    if (slashIdx <= 0) {
      writePlainError(output, 404, "Not Found")
      logRelay("invalid", request.method, 404, startNs)
      return
    }
    val targetId = withoutPrefix.substring(0, slashIdx)
    val safeId = sanitizeConnectionId(targetId)
    val upstreamTarget = withoutPrefix.substring(slashIdx)
    val websocket = request.isWebSocketUpgrade
    if (!MultiplexedEventHub.isValidContractApiPath(upstreamTarget)) {
      writePlainError(output, 404, "Not Found")
      if (websocket) logWsOpen(safeId, 404) else logRelay(safeId, request.method, 404, startNs)
      return
    }

    val target = targetStore.findById(targetId)
    if (target == null) {
      writeGatewayError(output, 404, "Not Found", "unknown_server")
      if (websocket) logWsOpen(safeId, 404) else logRelay(safeId, request.method, 404, startNs, "unknown_server")
      return
    }
    // Spec v1 §5.1 last gate: closed target NEVER touches the server.
    if (target.closed) {
      writeGatewayError(output, 403, "Forbidden", "closed")
      if (websocket) logWsOpen(target.id, 403) else logRelay(target.id, request.method, 403, startNs, "closed")
      return
    }

    val (remoteCookie, requestGeneration) = cookieLedger.readRemoteWithGeneration(target.origin, target.port)
    if (remoteCookie == null) {
      writeGatewayError(output, 401, "Unauthorized", "unpaired")
      if (websocket) logWsOpen(target.id, 401) else logRelay(target.id, request.method, 401, startNs, "unpaired")
      return
    }

    val websocketKey = if (websocket) request.headers.first("Sec-WebSocket-Key")?.takeIf(String::isNotBlank) else null
    if (websocket && websocketKey == null) {
      writePlainError(output, 400, "Bad Request")
      logWsOpen(target.id, 400)
      return
    }

    val lease = relayQuota.tryAcquire(targetId)
    if (lease == null) {
      writeGatewayError(output, 503, "Service Unavailable", "busy")
      if (websocket) logWsOpen(target.id, 503) else logRelay(target.id, request.method, 503, startNs, "busy")
      return
    }

    socketsByTarget.computeIfAbsent(targetId) { ConcurrentHashMap.newKeySet() }.add(client)
    try {
      val upstream = try {
        remote.openPinnedSocket(target)
      } catch (failure: ConnectionFailure) {
        val gwErr = if (failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified") {
          "pin_mismatch"
        } else {
          "unreachable"
        }
        writeGatewayError(output, 502, "Bad Gateway", gwErr)
        if (websocket) logWsOpen(target.id, 502) else logRelay(target.id, request.method, 502, startNs, gwErr)
        return
      } catch (_: Exception) {
        writeGatewayError(output, 502, "Bad Gateway", "unreachable")
        if (websocket) logWsOpen(target.id, 502) else logRelay(target.id, request.method, 502, startNs, "unreachable")
        return
      }

      activeSockets += upstream
      socketsByTarget[targetId]?.add(upstream)
      if (!running.get() || targetStore.findById(targetId) == null) {
        closeSocket(upstream, targetId)
        return
      }

      try {
        relayRequest(request, upstreamTarget, target, remoteCookie, input, upstream, websocket)
        val statusCode = relayResponse(client, input, upstream, output, target, targetId, request.method, websocket, websocketKey, requestGeneration, startNs)
        if (statusCode != null) {
          if (websocket) logWsOpen(target.id, statusCode) else logRelay(target.id, request.method, statusCode, startNs)
        }
      } catch (_: Exception) {
        if (!client.isClosed) {
          try { writeGatewayError(output, 502, "Bad Gateway", "unreachable") } catch (_: Exception) { }
        }
        if (websocket) logWsOpen(target.id, 502) else logRelay(target.id, request.method, 502, startNs, "unreachable")
      } finally {
        closeSocket(upstream, targetId)
      }
    } finally {
      socketsByTarget[targetId]?.remove(client)
      lease.release()
    }
  }

  private fun relayRequest(
    request: HttpRequest,
    upstreamTarget: String,
    target: PersistedTarget,
    remoteCookie: String,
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
    requestGeneration: Long,
    startNs: Long,
  ): Int? {
    val input = BufferedInputStream(upstream.inputStream)
    ResponseSocketPolicy.prepareForHeaders(upstream)
    val response = HttpCodec.readResponse(input, requestMethod)
    if (response.code in 300..399) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      if (websocket) logWsOpen(target.id, 502) else logRelay(target.id, requestMethod, 502, startNs, "unreachable")
      return null
    }
    if (websocket && response.code == 101 && !GatewayPolicy.validWebSocketAccept(websocketKey!!, response.headers)) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      logWsOpen(target.id, 502)
      return null
    }
    val setCookies = response.headers.values("Set-Cookie")
    if (setCookies.isNotEmpty()) {
      cookieLedger.applyIfGenerationMatches(
        origin = target.origin,
        port = target.port,
        expectedGeneration = requestGeneration,
        setCookies = setCookies,
        advanceGeneration = false,
      )
    }

    // Spec v1 §5.1: inspect 401 response body (<= 4 KiB); any non-empty string `reason` persists closed synchronously.
    if (!websocket && response.code == 401) {
      ResponseSocketPolicy.prepare(upstream, response)
      val bodyBytes = MultiplexedEventHub.readBoundedBody(input, response.bodyKind, MultiplexedEventHub.MAX_401_INSPECT_BYTES)
      val sessionEnded = MultiplexedEventHub.parseReasonField(bodyBytes) != null
      val closedPersisted = if (sessionEnded) {
        // Persist closed BEFORE handing response back to document so an immediate retry is already blocked.
        targetStore.setClosed(targetId, true) != null
      } else {
        false
      }
      val rewritten = try {
        GatewayPolicy.rewriteResponseHeaders(response.headers, target.origin, origin, websocket = false)
      } catch (_: IllegalArgumentException) {
        writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
        logRelay(target.id, requestMethod, 502, startNs, "unreachable")
        return null
      }
      // Rewrite framing to exact Content-Length matching our inspected bytes.
      val filtered = Headers(
        rewritten.entries.filterNot {
          it.name.equals("Transfer-Encoding", true) || it.name.equals("Content-Length", true)
        } + Header("Content-Length", bodyBytes.size.toString()),
      )
      HttpCodec.writeHead(localOutput, response.statusLine, filtered)
      localOutput.write(bodyBytes)
      localOutput.flush()
      if (closedPersisted) {
        // Close all OTHER sockets/channels of this target and publish updated server state.
        socketsByTarget[targetId]?.remove(client)
        closeTargetSockets(targetId)
        eventHub.closeTargetChannels(targetId)
        onServersChanged()
      }
      return 401
    }

    val rewritten = try {
      GatewayPolicy.rewriteResponseHeaders(response.headers, target.origin, origin, websocket && response.code == 101)
    } catch (_: IllegalArgumentException) {
      writeGatewayError(localOutput, 502, "Bad Gateway", "unreachable")
      if (websocket) logWsOpen(target.id, 502) else logRelay(target.id, requestMethod, 502, startNs, "unreachable")
      return null
    }
    HttpCodec.writeHead(localOutput, response.statusLine, rewritten)
    localOutput.flush()
    if (websocket && response.code == 101) {
      client.soTimeout = 0
      upstream.soTimeout = 0
      logWsOpen(target.id, 101)
      val wsStartNs = System.nanoTime()
      try {
        BidirectionalRelay.run(client, localInput, input, localOutput, upstream, workers) { s -> closeSocket(s, targetId) }
      } finally {
        logWsEnd(target.id, wsStartNs)
      }
      return null
    }
    ResponseSocketPolicy.prepare(upstream, response)
    if (response.isEventStream) client.soTimeout = 0
    when (response.bodyKind) {
      BodyKind.NONE -> Unit
      is BodyKind.FIXED -> HttpCodec.copyExactly(input, localOutput, response.bodyKind.length, flushEach = response.isEventStream)
      BodyKind.CHUNKED -> HttpCodec.copyChunked(input, localOutput, decode = false, flushEach = response.isEventStream)
      BodyKind.UNTIL_CLOSE -> HttpCodec.copyUntilEof(input, localOutput, response.isEventStream)
    }
    localOutput.flush()
    return response.code
  }

  private fun handleControl(
    client: Socket,
    input: InputStream,
    output: BufferedOutputStream,
    request: HttpRequest,
    pathOnly: String,
    startNs: Long,
  ) {
    localInFlight.incrementAndGet()
    try {
      // 1. GET /app/v1/events (multiplexed SSE hub)
      if (pathOnly == "/app/v1/events") {
        if (request.method != "GET") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        try {
          eventHub.serveStream(client, input, output)
        } finally {
          logLocal("app", request.method, 200, startNs)
        }
        return
      }

      // 2. POST /app/v1/events/<stream>/channels
      val openChannelMatch = REGEX_EVENT_CHANNELS.matchEntire(pathOnly)
      if (openChannelMatch != null) {
        if (request.method != "POST") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        val body = readJsonControlBody(request, input) ?: run {
          writePlainError(output, 400, "Bad Request")
          logLocal("app", request.method, 400, startNs)
          return
        }
        val serverId = body.opt("server") as? String ?: ""
        val path = body.opt("path") as? String ?: ""
        val streamId = openChannelMatch.groupValues[1]
        when (val res = eventHub.openChannel(streamId, serverId, path)) {
          is MultiplexedEventHub.OpenChannelResult.Opened -> {
            writeJson(output, 200, "OK", JSONObject().put("channel", res.channelId))
            logLocal("app", request.method, 200, startNs)
          }
          is MultiplexedEventHub.OpenChannelResult.Rejected -> {
            if (res.gatewayError != null) {
              writeGatewayError(output, res.httpStatus, reasonPhrase(res.httpStatus), res.gatewayError)
            } else {
              writePlainError(output, res.httpStatus, reasonPhrase(res.httpStatus))
            }
            logLocal("app", request.method, res.httpStatus, startNs)
          }
        }
        return
      }

      // 3. DELETE /app/v1/events/<stream>/channels/<n>
      val closeChannelMatch = REGEX_EVENT_CHANNEL_ITEM.matchEntire(pathOnly)
      if (closeChannelMatch != null) {
        if (request.method != "DELETE") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        val existed = eventHub.closeChannel(closeChannelMatch.groupValues[1], closeChannelMatch.groupValues[2])
        if (existed) {
          writeNoContent(output)
          logLocal("app", request.method, 204, startNs)
        } else {
          writePlainError(output, 404, "Not Found")
          logLocal("app", request.method, 404, startNs)
        }
        return
      }

      // 4. POST /app/v1/servers (add / re-pair)
      if (pathOnly == "/app/v1/servers") {
        if (request.method != "POST") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        val body = readJsonControlBody(request, input) ?: run {
          writePlainError(output, 400, "Bad Request")
          logLocal("app", request.method, 400, startNs)
          return
        }
        val accessLink = body.opt("accessLink") as? String ?: ""
        when (val res = addServerFromLink(accessLink)) {
          is AddServerOutcome.Success -> {
            writeJson(
              output,
              200,
              "OK",
              JSONObject()
                .put("ok", true)
                .put("id", res.id),
            )
            logLocal("app", request.method, 200, startNs)
          }
          is AddServerOutcome.Failure -> {
            val json = JSONObject().put("ok", false).put("reason", res.reason)
            res.retryAfterSeconds?.let { json.put("retryAfterSeconds", it) }
            writeJson(output, 200, "OK", json)
            logLocal("app", request.method, 200, startNs)
          }
        }
        return
      }

      // 5. DELETE /app/v1/servers/<id> (forget)
      val serverItemMatch = REGEX_SERVER_ITEM.matchEntire(pathOnly)
      if (serverItemMatch != null) {
        if (request.method != "DELETE") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        val id = serverItemMatch.groupValues[1]
        forgetServer(id)
        writeNoContent(output)
        logLocal("app", request.method, 204, startNs)
        return
      }

      // 6. PUT /app/v1/servers/<id>/label (rename)
      val labelMatch = REGEX_SERVER_LABEL.matchEntire(pathOnly)
      if (labelMatch != null) {
        if (request.method != "PUT") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        val body = readJsonControlBody(request, input) ?: run {
          writePlainError(output, 400, "Bad Request")
          logLocal("app", request.method, 400, startNs)
          return
        }
        val label = body.opt("label") as? String ?: ""
        val id = labelMatch.groupValues[1]
        if (targetStore.findById(id) == null) {
          writeGatewayError(output, 404, "Not Found", "unknown_server")
          logLocal("app", request.method, 404, startNs)
          return
        }
        val renamed = targetStore.renameById(id, label)
        if (renamed == null) {
          writePlainError(output, 400, "Bad Request")
          logLocal("app", request.method, 400, startNs)
        } else {
          onServersChanged()
          writeNoContent(output)
          logLocal("app", request.method, 204, startNs)
        }
        return
      }

      // 7. POST /app/v1/servers/<id>/attach & /reopen
      val attachMatch = REGEX_SERVER_ATTACH.matchEntire(pathOnly)
      val reopenMatch = REGEX_SERVER_REOPEN.matchEntire(pathOnly)
      if (attachMatch != null || reopenMatch != null) {
        if (request.method != "POST") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        drainControlBody(request, input)
        val id = (attachMatch ?: reopenMatch)!!.groupValues[1]
        val reopen = reopenMatch != null
        when (val res = attachServer(id, reopen)) {
          AttachServerOutcome.NotFound -> {
            writeGatewayError(output, 404, "Not Found", "unknown_server")
            logLocal("app", request.method, 404, startNs)
          }
          is AttachServerOutcome.Result -> {
            val json = when (val outcome = res.outcome) {
              is JoinOutcome.Success -> JSONObject().put("ok", true).put("access", outcome.access ?: JSONObject.NULL)
              is JoinOutcome.Failure -> JSONObject().put("ok", false).put("reason", outcome.reason).apply {
                outcome.retryAfterSeconds?.let { put("retryAfterSeconds", it) }
                outcome.serverReason?.let { put("serverReason", it) }
              }
            }
            writeJson(output, 200, "OK", json)
            logLocal("app", request.method, 200, startNs)
          }
        }
        return
      }

      // 7b. POST /app/v1/servers/<id>/close (spec §4.3 — persist closed without contacting server; tighten-only)
      val closeMatch = REGEX_SERVER_CLOSE.matchEntire(pathOnly)
      if (closeMatch != null) {
        if (request.method != "POST") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        drainControlBody(request, input)
        val id = closeMatch.groupValues[1]
        if (targetStore.findById(id) == null) {
          writeGatewayError(output, 404, "Not Found", "unknown_server")
          logLocal("app", request.method, 404, startNs)
          return
        }
        markServerClosed(id, closeSocketsNow = true)
        writeJson(output, 200, "OK", JSONObject().put("ok", true))
        logLocal("app", request.method, 200, startNs)
        return
      }

      // 8. POST /app/v1/scan (async 202)
      if (pathOnly == "/app/v1/scan") {
        if (request.method != "POST") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        drainControlBody(request, input)
        val reqId = scanCoordinator.start()
        writeJson(output, 202, "Accepted", JSONObject().put("request", reqId))
        logLocal("app", request.method, 202, startNs)
        return
      }

      // 9. GET /app/v1/scan/<request> (one-shot read, 204 while pending)
      val scanItemMatch = REGEX_SCAN_ITEM.matchEntire(pathOnly)
      if (scanItemMatch != null) {
        if (request.method != "GET") {
          writePlainError(output, 405, "Method Not Allowed")
          logLocal("app", request.method, 405, startNs)
          return
        }
        when (val result = scanCoordinator.take(scanItemMatch.groupValues[1])) {
          ScanCoordinator.TakeResult.NotFound -> {
            writePlainError(output, 404, "Not Found")
            logLocal("app", request.method, 404, startNs)
          }
          ScanCoordinator.TakeResult.Pending -> {
            writeNoContent(output)
            logLocal("app", request.method, 204, startNs)
          }
          is ScanCoordinator.TakeResult.Ready -> {
            writeJson(output, 200, "OK", JSONObject().put("accessLink", result.accessLink ?: JSONObject.NULL))
            logLocal("app", request.method, 200, startNs)
          }
        }
        return
      }

      writePlainError(output, 404, "Not Found")
      logLocal("app", request.method, 404, startNs)
    } finally {
      localInFlight.decrementAndGet()
    }
  }

  private fun readJsonControlBody(request: HttpRequest, input: InputStream): JSONObject? {
    val bytes = readBoundedControlBytes(request, input) ?: return null
    if (bytes.isEmpty()) return null
    return try {
      JSONObject(bytes.toString(Charsets.UTF_8))
    } catch (_: Exception) {
      null
    }
  }

  private fun drainControlBody(request: HttpRequest, input: InputStream) {
    readBoundedControlBytes(request, input)
  }

  private fun readBoundedControlBytes(request: HttpRequest, input: InputStream): ByteArray? {
    return try {
      when (val kind = request.bodyKind) {
        BodyKind.NONE -> ByteArray(0)
        is BodyKind.FIXED -> {
          if (kind.length > MAX_CONTROL_BODY_BYTES) return null
          val out = ByteArrayOutputStream(kind.length.toInt())
          HttpCodec.copyExactly(input, out, kind.length)
          out.toByteArray()
        }
        BodyKind.CHUNKED -> {
          val decoded = ChunkedDecodingInputStream(input)
          val out = ByteArrayOutputStream()
          val buf = ByteArray(1024)
          while (true) {
            val n = decoded.read(buf)
            if (n < 0) break
            if (out.size() + n > MAX_CONTROL_BODY_BYTES) return null
            out.write(buf, 0, n)
          }
          out.toByteArray()
        }
        BodyKind.UNTIL_CLOSE -> null
      }
    } catch (_: Exception) {
      null
    }
  }

  override fun close() {
    if (!running.compareAndSet(true, false)) return
    eventHub.close()
    try { server?.close() } catch (_: Exception) { }
    acceptThread?.interrupt()
    ArrayList(activeSockets).forEach { closeSocket(it, null) }
    socketsByTarget.clear()
    workers.shutdownNow()
  }

  private fun closeSocket(socket: Socket, targetId: String?) {
    activeSockets -= socket
    if (targetId != null) socketsByTarget[targetId]?.remove(socket)
    try { socket.close() } catch (_: Exception) { }
  }

  private fun writeJson(output: OutputStream, code: Int, reason: String, body: JSONObject) {
    val bytes = body.toString().toByteArray(Charsets.UTF_8)
    HttpCodec.writeHead(
      output,
      "HTTP/1.1 $code $reason",
      Headers(listOf(
        Header("Content-Type", "application/json; charset=utf-8"),
        Header("Content-Length", bytes.size.toString()),
        Header("Content-Security-Policy", "sandbox"),
        Header("X-Content-Type-Options", "nosniff"),
        Header("Cache-Control", "no-store"),
        Header("Connection", "close"),
      )),
    )
    output.write(bytes)
    output.flush()
  }

  private fun writeNoContent(output: OutputStream) {
    HttpCodec.writeHead(
      output,
      "HTTP/1.1 204 No Content",
      Headers(listOf(
        Header("Cache-Control", "no-store"),
        Header("Connection", "close"),
      )),
    )
    output.flush()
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
          Header("Content-Security-Policy", "sandbox"),
          Header("X-Content-Type-Options", "nosniff"),
          Header("X-Fleet-Gateway-Error", errorCode),
          Header("Cache-Control", "no-store"),
          Header("Connection", "close"),
        )),
      )
      output.write(body)
      output.flush()
    } catch (_: Exception) {
    }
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
          Header("Content-Security-Policy", "sandbox"),
          Header("X-Content-Type-Options", "nosniff"),
          Header("Cache-Control", "no-store"),
          Header("Connection", "close"),
        )),
      )
      output.write(body)
      output.flush()
    } catch (_: Exception) {
    }
  }

  private fun logLocal(branch: String, method: String, status: Int, startNs: Long) {
    val ms = elapsedMs(startNs)
    logSink("gw $branch ${sanitizeMethod(method)} $status ${ms}ms")
  }

  private fun logRelay(connectionId: String, method: String, status: Int, startNs: Long, gwError: String? = null) {
    val ms = elapsedMs(startNs)
    val safeId = sanitizeConnectionId(connectionId)
    val line = if (gwError != null) {
      "gw s $safeId ${sanitizeMethod(method)} $status ${ms}ms $gwError"
    } else {
      "gw s $safeId ${sanitizeMethod(method)} $status ${ms}ms"
    }
    logSink(line)
  }

  private fun logWsOpen(connectionId: String, status: Int) {
    logSink("gw ws ${sanitizeConnectionId(connectionId)} open $status")
  }

  private fun logWsEnd(connectionId: String, startNs: Long) {
    logSink("gw ws ${sanitizeConnectionId(connectionId)} end ${elapsedMs(startNs)}ms")
  }

  private fun elapsedMs(startNs: Long): Long = ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(0L)

  sealed interface AddServerOutcome {
    data class Success(val id: String) : AddServerOutcome
    data class Failure(val reason: String, val retryAfterSeconds: Int? = null) : AddServerOutcome
  }

  sealed interface AttachServerOutcome {
    data object NotFound : AttachServerOutcome
    data class Result(val outcome: JoinOutcome) : AttachServerOutcome
  }

  companion object {
    const val LOG_TAG = "FleetGateway"
    const val COOKIE_NAME = "fleet_mobile_gateway"
    const val SOCKET_TIMEOUT_MS = 30_000
    const val MAX_CONTROL_BODY_BYTES = 8 * 1024

    private val SAFE_ID_REGEX = Regex("^[A-Za-z0-9-]{1,64}$")
    private val SAFE_METHOD_REGEX = Regex("^[A-Z]{1,16}$")
    private val REGEX_EVENT_CHANNELS = Regex("^/app/v1/events/([A-Za-z0-9-]{1,64})/channels$")
    private val REGEX_EVENT_CHANNEL_ITEM = Regex("^/app/v1/events/([A-Za-z0-9-]{1,64})/channels/([0-9]{1,18})$")
    private val REGEX_SERVER_ITEM = Regex("^/app/v1/servers/([A-Za-z0-9-]{1,64})$")
    private val REGEX_SERVER_LABEL = Regex("^/app/v1/servers/([A-Za-z0-9-]{1,64})/label$")
    private val REGEX_SERVER_ATTACH = Regex("^/app/v1/servers/([A-Za-z0-9-]{1,64})/attach$")
    private val REGEX_SERVER_REOPEN = Regex("^/app/v1/servers/([A-Za-z0-9-]{1,64})/reopen$")
    private val REGEX_SERVER_CLOSE = Regex("^/app/v1/servers/([A-Za-z0-9-]{1,64})/close$")
    private val REGEX_SCAN_ITEM = Regex("^/app/v1/scan/([A-Za-z0-9-]{1,64})$")

    fun sanitizeConnectionId(raw: String): String =
      if (SAFE_ID_REGEX.matches(raw)) raw else "invalid"

    /** Spec §3.x (1): lock scripts to `/console/`, refuse framing and form submissions from the entry doc. */
    internal fun entryDocumentCsp(authority: String): String =
      "default-src 'self'; " +
        "script-src https://$authority/console/; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; " +
        "font-src 'self' data:; " +
        "connect-src 'self' https://$authority wss://$authority; " +
        "frame-src 'none'; " +
        "frame-ancestors 'none'; " +
        "object-src 'none'; " +
        "base-uri 'none'; " +
        "form-action 'none'"

    private fun sanitizeMethod(raw: String): String =
      if (SAFE_METHOD_REGEX.matches(raw)) raw else "INVALID"

    private fun reasonPhrase(code: Int): String = when (code) {
      400 -> "Bad Request"
      401 -> "Unauthorized"
      403 -> "Forbidden"
      404 -> "Not Found"
      405 -> "Method Not Allowed"
      502 -> "Bad Gateway"
      503 -> "Service Unavailable"
      else -> "Error"
    }

    private fun defaultLogSink(line: String) {
      try {
        Log.i(LOG_TAG, line)
      } catch (_: Throwable) {
      }
    }
  }
}
