package com.dotobokuri.fleet.mobile

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebView
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Host-keyed in-memory CookieManager matching Android WebView's real port-agnostic storage
 * so same-host different-port cookie isolation via `FleetCookiePolicy` is genuinely exercised.
 */
internal class HostKeyedCookieManager : CookieManager() {
  private val byHost = ConcurrentHashMap<String, ConcurrentHashMap<String, String>>()

  private fun hostOf(url: String): String = try {
    URI(url).host?.lowercase() ?: url
  } catch (_: Exception) {
    url
  }

  override fun setAcceptCookie(accept: Boolean) {}
  override fun acceptCookie(): Boolean = true
  override fun setAcceptThirdPartyCookies(webview: WebView?, accept: Boolean) {}
  override fun acceptThirdPartyCookies(webview: WebView?): Boolean = false

  override fun setCookie(url: String?, value: String?) {
    if (url == null || value == null) return
    val host = hostOf(url)
    val parts = value.split(';').map(String::trim)
    val pair = parts.firstOrNull()?.split('=', limit = 2) ?: return
    if (pair.size != 2 || pair[0].isEmpty()) return
    val maxAgeZero = parts.drop(1).any { it.equals("Max-Age=0", ignoreCase = true) }
    val jar = byHost.computeIfAbsent(host) { ConcurrentHashMap() }
    if (maxAgeZero || pair[1].isEmpty()) jar.remove(pair[0]) else jar[pair[0]] = pair[1]
  }

  override fun setCookie(url: String?, value: String?, callback: ValueCallback<Boolean>?) {
    setCookie(url, value)
    callback?.onReceiveValue(true)
  }

  override fun getCookie(url: String?): String? {
    if (url == null) return null
    val jar = byHost[hostOf(url)] ?: return null
    if (jar.isEmpty()) return null
    return jar.entries.joinToString("; ") { "${it.key}=${it.value}" }
  }

  override fun removeSessionCookie() {}
  override fun removeSessionCookies(callback: ValueCallback<Boolean>?) { callback?.onReceiveValue(true) }
  override fun removeAllCookie() { byHost.clear() }
  override fun removeAllCookies(callback: ValueCallback<Boolean>?) { byHost.clear(); callback?.onReceiveValue(true) }
  override fun hasCookies(): Boolean = byHost.values.any { it.isNotEmpty() }
  override fun removeExpiredCookie() {}
  override fun flush() {}
}

/** Real P-256 TLS mock Console server bound on `127.0.0.1:<ephemeral>`. */
internal class MockPinnedConsoleServer(
  private val handler: (req: HttpRequest, input: InputStream, output: BufferedOutputStream, socket: Socket) -> Unit,
) : AutoCloseable {
  val tls = LocalTlsIdentity.create("127.0.0.1")
  val server: SSLServerSocket = (tls.context.serverSocketFactory.createServerSocket() as SSLServerSocket).apply {
    reuseAddress = true
    bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 32)
  }
  val port: Int = server.localPort
  val origin: String = "https://127.0.0.1:$port"
  val fingerprint: String = MessageDigest.getInstance("SHA-256").digest(tls.certificate.encoded)
    .joinToString("") { "%02X".format(it) }
  val hits = AtomicInteger(0)
  val observedOrigins = CopyOnWriteArrayList<String?>()
  val observedCookies = CopyOnWriteArrayList<String?>()
  val openSockets = CopyOnWriteArrayList<Socket>()

  private val workers = Executors.newCachedThreadPool { r -> Thread(r, "mock-console-$port").apply { isDaemon = true } }
  @Volatile private var running = true
  private val acceptThread = Thread {
    while (running) {
      val sock = try { server.accept() } catch (_: Exception) { break }
      openSockets.add(sock)
      workers.execute {
        try {
          val input = BufferedInputStream(sock.getInputStream())
          val output = BufferedOutputStream(sock.getOutputStream())
          val req = HttpCodec.readRequest(input)
          hits.incrementAndGet()
          observedOrigins.add(req.headers.first("Origin"))
          observedCookies.add(req.headers.first("Cookie"))
          handler(req, input, output, sock)
        } catch (_: Exception) {
        } finally {
          openSockets.remove(sock)
          try { sock.close() } catch (_: Exception) { }
        }
      }
    }
  }.apply { isDaemon = true; start() }

  fun target(label: String, id: String = "srv-$port", wrongFingerprint: Boolean = false): PersistedTarget =
    PersistedTarget(
      origin = origin,
      hostname = "127.0.0.1",
      port = port,
      label = label,
      fingerprint = if (wrongFingerprint) "0".repeat(64) else fingerprint,
      id = id,
    )

  fun accessLink(label: String, token: String = "tok_${port}_secret_1234567890"): String {
    val payload = JSONObject()
      .put("v", 1)
      .put("endpoint", origin)
      .put("token", token)
      .put("fingerprint", fingerprint)
      .put("label", label)
      .toString()
    val code = Base64.getUrlEncoder().withoutPadding().encodeToString(payload.toByteArray(Charsets.UTF_8))
    return "fleet://join?code=$code"
  }

  fun seedCookies(cookies: FleetCookieStore, session: String = "sess_$port", pairing: String = "pair_$port") {
    cookies.applyRemoteAndAwait(
      origin,
      port,
      listOf(
        "fleet_console_session_$port=$session; HttpOnly; Secure; SameSite=Strict; Path=/",
        "fleet_console_pairing_$port=$pairing; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
      ),
    )
  }

  override fun close() {
    running = false
    try { server.close() } catch (_: Exception) { }
    openSockets.toList().forEach { try { it.close() } catch (_: Exception) { } }
    workers.shutdownNow()
    acceptThread.interrupt()
  }

  companion object {
    fun writeHttp(output: OutputStream, statusLine: String, body: String, extraHeaders: List<Header> = emptyList(), contentType: String = "application/json") {
      val bytes = body.toByteArray(Charsets.UTF_8)
      val headers = mutableListOf(
        Header("Content-Type", contentType),
        Header("Content-Length", bytes.size.toString()),
        Header("Connection", "close"),
      )
      headers += extraHeaders
      HttpCodec.writeHead(output, statusLine, Headers(headers))
      output.write(bytes)
      output.flush()
    }

    fun wsAccept(key: String): String = Base64.getEncoder().encodeToString(
      MessageDigest.getInstance("SHA-1").digest((key.trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
    )
  }
}

internal object GatewayTestClient {
  private val trustAllCtx: SSLContext = SSLContext.getInstance("TLS").apply {
    init(
      null,
      arrayOf<TrustManager>(object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
      }),
      SecureRandom(),
    )
  }

  data class RawResponse(val code: Int, val headers: Headers, val body: String)

  fun openSocket(gw: AppGateway): SSLSocket =
    (trustAllCtx.socketFactory.createSocket(gw.host, gw.port) as SSLSocket).apply {
      soTimeout = 10_000
      startHandshake()
    }

  fun request(
    gw: AppGateway,
    method: String,
    target: String,
    body: String? = null,
    extraHeaders: List<Header> = emptyList(),
    includeCookie: Boolean = true,
    hostOverride: String? = null,
  ): RawResponse {
    openSocket(gw).use { sock ->
      val out = BufferedOutputStream(sock.outputStream)
      val bodyBytes = body?.toByteArray(Charsets.UTF_8)
      val headers = mutableListOf(
        Header("Host", hostOverride ?: "${gw.host}:${gw.port}"),
      )
      if (includeCookie) headers += Header("Cookie", "${AppGateway.COOKIE_NAME}=${gw.secret}")
      if (bodyBytes != null) {
        headers += Header("Content-Type", "application/json")
        headers += Header("Content-Length", bodyBytes.size.toString())
      }
      headers += extraHeaders
      HttpCodec.writeHead(out, "$method $target HTTP/1.1", Headers(headers))
      if (bodyBytes != null) out.write(bodyBytes)
      out.flush()
      val input = BufferedInputStream(sock.inputStream)
      val resp = HttpCodec.readResponse(input, method)
      val buf = ByteArrayOutputStream()
      when (resp.bodyKind) {
        BodyKind.NONE -> Unit
        is BodyKind.FIXED -> HttpCodec.copyExactly(input, buf, resp.bodyKind.length)
        BodyKind.CHUNKED -> HttpCodec.copyChunked(input, buf, decode = true)
        BodyKind.UNTIL_CLOSE -> HttpCodec.copyUntilEof(input, buf, false)
      }
      return RawResponse(resp.code, resp.headers, buf.toString("UTF-8"))
    }
  }

  fun macSafeLoopbackIdentity(): LoopbackIdentity {
    val port = java.net.ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
    return LoopbackIdentity("127.0.0.1", port)
  }
}

@RunWith(RobolectricTestRunner::class)
class AppGatewayTest {
  private val context: Context = RuntimeEnvironment.getApplication()
  private lateinit var cookieThread: HandlerThread
  private lateinit var cookieManager: HostKeyedCookieManager
  private lateinit var cookies: FleetCookieStore
  private lateinit var cookieLedger: OriginCookieLedger
  private lateinit var targetStore: TargetStore
  private lateinit var storageFile: File
  private lateinit var deviceStorage: DeviceStorageStore
  private lateinit var remote: RemoteConnection
  private val logs = CopyOnWriteArrayList<String>()

  private val assets = ConsoleAssets.fromMemory(
    mapOf(
      "index.html" to ("text/html; charset=utf-8" to "<!doctype html><html><body>OK</body></html>".toByteArray()),
      "assets/app.js" to ("text/javascript; charset=utf-8" to "console.log('ok');".toByteArray()),
    ),
  )

  @Before
  fun setUp() {
    context.getSharedPreferences("fleet-mobile-target", Context.MODE_PRIVATE).edit().clear().commit()
    cookieThread = HandlerThread("cookie-test").apply { start() }
    cookieManager = HostKeyedCookieManager()
    cookies = FleetCookieStore(cookieManager, Handler(cookieThread.looper))
    cookieLedger = OriginCookieLedger(cookies)
    targetStore = TargetStore(context)
    storageFile = File(Files.createTempDirectory("fleet-gw-test").toFile().apply { deleteOnExit() }, DeviceStorageStore.FILE_NAME)
    deviceStorage = DeviceStorageStore(storageFile)
    remote = RemoteConnection(cookies, cookieLedger)
    logs.clear()
  }

  @After
  fun tearDown() {
    cookieThread.quitSafely()
  }

  private fun newGateway(
    quota: RelayQuota = RelayQuota(),
    onServersChanged: () -> Unit = {},
    onScanReq: (String) -> Unit = {},
    onScanReady: (String) -> Unit = {},
  ): AppGateway = AppGateway(
    assets = assets,
    targetStore = targetStore,
    deviceStorage = deviceStorage,
    remote = remote,
    cookies = cookies,
    deviceNameProvider = { "Test Android" },
    onServersChanged = onServersChanged,
    onScanRequested = onScanReq,
    onScanReady = onScanReady,
    relayQuota = quota,
    identityFactory = GatewayTestClient::macSafeLoopbackIdentity,
    logSink = { logs.add(it) },
    cookieLedger = cookieLedger,
  )

  @Test
  fun enforcesFourRoutesGatewayErrorsAndZeroUpstreamHitsOnForbiddenPaths() {
    val srvGood = MockPinnedConsoleServer { req, _, out, _ ->
      MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"path":"${req.target}"}""")
    }
    val srvBadPin = MockPinnedConsoleServer { req, _, out, _ ->
      MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"path":"${req.target}"}""")
    }
    val srvClosed = MockPinnedConsoleServer { req, _, out, _ ->
      MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"path":"${req.target}"}""")
    }
    val validTarget = requireNotNull(targetStore.upsertServer(srvGood.target("Good", id = "id-good")))
    val wrongPinTarget = requireNotNull(targetStore.upsertServer(srvBadPin.target("BadPin", id = "id-badpin", wrongFingerprint = true)))
    val closedTarget = requireNotNull(targetStore.upsertServer(srvClosed.target("Closed", id = "id-closed")))
    assertNotNull(targetStore.setClosed(closedTarget.id, true))
    val unpairedTarget = requireNotNull(targetStore.upsertServer(PersistedTarget("https://127.0.0.1:65430", "127.0.0.1", 65430, "Unpaired", "A".repeat(64), id = "id-unpaired")))
    val deadTarget = requireNotNull(targetStore.upsertServer(PersistedTarget("https://127.0.0.1:1", "127.0.0.1", 1, "Dead", "B".repeat(64), id = "id-dead")))

    srvGood.seedCookies(cookies)
    srvBadPin.seedCookies(cookies)
    srvClosed.seedCookies(cookies)
    cookies.applyRemoteAndAwait(deadTarget.origin, deadTarget.port, listOf("fleet_console_session_1=s; HttpOnly; Secure; SameSite=Strict; Path=/"))

    val gw = newGateway()
    gw.start()
    try {
      // Auth gate: wrong Host or missing cookie -> 403
      assertEquals(403, GatewayTestClient.request(gw, "GET", "/console/", includeCookie = false).code)
      assertEquals(403, GatewayTestClient.request(gw, "GET", "/console/", hostOverride = "evil.example:443").code)

      // Route 1: /console/ static & missing asset 404 (not HTML)
      val html = GatewayTestClient.request(gw, "GET", "/console/", extraHeaders = listOf(Header("Accept", "text/html")))
      assertEquals(200, html.code)
      assertTrue(html.headers.first("Content-Type")!!.contains("text/html"))
      assertEquals("nosniff", html.headers.first("X-Content-Type-Options"))
      val csp = html.headers.first("Content-Security-Policy")!!
      val authority = "${gw.host}:${gw.port}"
      assertTrue(csp.contains("script-src https://$authority/console/"))
      assertFalse(csp.contains("script-src 'self'"))
      assertTrue(csp.contains("connect-src 'self' https://$authority wss://$authority"))
      assertTrue(csp.contains("frame-src 'none'"))
      assertTrue(csp.contains("frame-ancestors 'none'"))
      assertTrue(csp.contains("object-src 'none'"))
      assertTrue(csp.contains("base-uri 'none'"))
      assertFalse(csp.contains("base-uri 'self'"))
      assertTrue(csp.contains("form-action 'none'"))
      val js = GatewayTestClient.request(gw, "GET", "/console/assets/app.js")
      assertEquals(200, js.code)
      assertTrue(js.headers.first("Content-Type")!!.contains("javascript"))
      val missingAsset = GatewayTestClient.request(gw, "GET", "/console/assets/missing.js")
      assertEquals(404, missingAsset.code)
      assertFalse(missingAsset.body.contains("<html>"))

      // Route 4: outside all 3 routes -> 404
      assertEquals(404, GatewayTestClient.request(gw, "GET", "/other/path").code)

      // Route 2 blocked before reaching server: unknown id, non-/api/v1/, closed, unpaired, badpin, dead -> 0 hits!
      val unknown = GatewayTestClient.request(gw, "GET", "/s/does-not-exist/api/v1/status")
      assertEquals(404, unknown.code)
      assertEquals("unknown_server", unknown.headers.first("X-Fleet-Gateway-Error"))

      val outsideApi = GatewayTestClient.request(gw, "GET", "/s/${validTarget.id}/console/")
      assertEquals(404, outsideApi.code)

      val traversal = GatewayTestClient.request(gw, "GET", "/s/${validTarget.id}/api/v1/../console/")
      assertEquals(404, traversal.code)

      // Spec v1.1 §3: percent-encoded traversal/separator bytes (%2e, %2f, %5c, case-insensitive) rejected on BOTH relay & channel open!
      val encodedBadPaths = listOf(
        "/api/v1/%2e%2e/console/",
        "/api/v1/%2E%2E%2Fconsole",
        "/api/v1/x%5c..%5cy",
        "/api/v1/x%5cy",
        "/api/v1/join",
        "/api/v1/join/",
        "/api/v1/join?token=abc",
        "/api/v1/join/?x=1",
        "/api/v1/%6aoin",
        "/api/v1/./join",
        "/api/v1/x/./y",
        "/api/v1/x#y",
      )
      for (badPath in encodedBadPaths) {
        assertFalse("isValidContractApiPath must reject $badPath", MultiplexedEventHub.isValidContractApiPath(badPath))
        assertEquals("Relay must reject $badPath", 404, GatewayTestClient.request(gw, "POST", "/s/${validTarget.id}$badPath", body = "{}").code)
      }
      assertFalse(MultiplexedEventHub.isValidContractApiPath("/api/v1/has space"))
      assertFalse(MultiplexedEventHub.isValidContractApiPath("/api/v1/has\ttab"))
      assertFalse(MultiplexedEventHub.isValidContractApiPath("/api/v1/has\u007fdel"))
      assertTrue(MultiplexedEventHub.isValidContractApiPath("/api/v1/items/hello%20world%3A1"))

      val closedResp = GatewayTestClient.request(gw, "GET", "/s/${closedTarget.id}/api/v1/status")
      assertEquals(403, closedResp.code)
      assertEquals("closed", closedResp.headers.first("X-Fleet-Gateway-Error"))

      val unpairedResp = GatewayTestClient.request(gw, "GET", "/s/${unpairedTarget.id}/api/v1/status")
      assertEquals(401, unpairedResp.code)
      assertEquals("unpaired", unpairedResp.headers.first("X-Fleet-Gateway-Error"))

      val pinResp = GatewayTestClient.request(gw, "GET", "/s/${wrongPinTarget.id}/api/v1/status")
      assertEquals(502, pinResp.code)
      assertEquals("pin_mismatch", pinResp.headers.first("X-Fleet-Gateway-Error"))

      val unreachResp = GatewayTestClient.request(gw, "GET", "/s/${deadTarget.id}/api/v1/status")
      assertEquals(502, unreachResp.code)
      assertEquals("unreachable", unreachResp.headers.first("X-Fleet-Gateway-Error"))

      // Crucially: NONE of those blocked requests ever hit any upstream server handler!
      assertEquals(0, srvGood.hits.get())
      assertEquals(0, srvBadPin.hits.get())
      assertEquals(0, srvClosed.hits.get())

      // Valid relay request succeeds AND rewrites Origin to target.origin!
      val okResp = GatewayTestClient.request(
        gw,
        "POST",
        "/s/${validTarget.id}/api/v1/ping%20item%3A1?secret=queryvalue",
        body = """{"hello":1}""",
        extraHeaders = listOf(Header("Origin", gw.origin)),
      )
      assertEquals(200, okResp.code)
      assertEquals(1, srvGood.hits.get())
      assertEquals(srvGood.origin, srvGood.observedOrigins.last())

      // Check device log format matches Spec v1.1 §3 verbatim & leaks NO paths/queries/cookies/origins!
      assertTrue(logs.any { it.matches(Regex("^gw console GET 200 \\d+ms$")) })
      assertTrue(logs.any { it.matches(Regex("^gw console GET 404 \\d+ms$")) })
      assertTrue(logs.any { it.matches(Regex("^gw s id-good POST 200 \\d+ms$")) })
      assertTrue(logs.any { it.matches(Regex("^gw s id-closed GET 403 \\d+ms closed$")) })
      assertTrue(logs.any { it.matches(Regex("^gw s id-badpin GET 502 \\d+ms pin_mismatch$")) })
      assertTrue(logs.any { it.matches(Regex("^gw s does-not-exist GET 404 \\d+ms unknown_server$")) })
      for (line in logs) {
        assertFalse("Log leaked query: $line", line.contains("secret"))
        assertFalse("Log leaked path: $line", line.contains("/api/v1/"))
        assertFalse("Log leaked cookie: $line", line.contains(gw.secret))
        assertFalse("Log leaked origin: $line", line.contains("127.0.0.1"))
      }
    } finally {
      gw.close()
      srvGood.close()
      srvBadPin.close()
      srvClosed.close()
    }
  }

  @Test
  fun isolatesTwoSameHostServersCookiesWebSocketsAndForgetCleanup() {
    val ws1Closed = CountDownLatch(1)
    val ws2Ready = CountDownLatch(1)
    val srv1 = MockPinnedConsoleServer { req, input, output, sock ->
      if (req.isWebSocketUpgrade) {
        val key = req.headers.first("Sec-WebSocket-Key")!!
        HttpCodec.writeHead(
          output,
          "HTTP/1.1 101 Switching Protocols",
          Headers(listOf(
            Header("Upgrade", "websocket"),
            Header("Connection", "Upgrade"),
            Header("Sec-WebSocket-Accept", MockPinnedConsoleServer.wsAccept(key)),
          )),
        )
        output.flush()
        try {
          val buf = ByteArray(16)
          while (input.read(buf) >= 0) { /* hold open until forgotten */ }
        } finally {
          ws1Closed.countDown()
        }
      } else {
        MockPinnedConsoleServer.writeHttp(output, "HTTP/1.1 200 OK", """{"srv":1,"cookie":"${req.headers.first("Cookie")}"}""")
      }
    }
    val srv2 = MockPinnedConsoleServer { req, input, output, _ ->
      if (req.isWebSocketUpgrade) {
        val key = req.headers.first("Sec-WebSocket-Key")!!
        HttpCodec.writeHead(
          output,
          "HTTP/1.1 101 Switching Protocols",
          Headers(listOf(
            Header("Upgrade", "websocket"),
            Header("Connection", "Upgrade"),
            Header("Sec-WebSocket-Accept", MockPinnedConsoleServer.wsAccept(key)),
          )),
        )
        output.flush()
        ws2Ready.countDown()
        // Echo bytes back to prove srv2 WS stays alive after srv1 is forgotten!
        val buf = ByteArray(64)
        while (true) {
          val n = input.read(buf)
          if (n < 0) break
          output.write(buf, 0, n)
          output.flush()
        }
      } else {
        MockPinnedConsoleServer.writeHttp(output, "HTTP/1.1 200 OK", """{"srv":2,"cookie":"${req.headers.first("Cookie")}"}""")
      }
    }
    val t1 = requireNotNull(targetStore.upsertServer(srv1.target("One", id = "id-srv1")))
    val t2 = requireNotNull(targetStore.upsertServer(srv2.target("Two", id = "id-srv2")))
    srv1.seedCookies(cookies, session = "only_srv1_sess", pairing = "only_srv1_pair")
    srv2.seedCookies(cookies, session = "only_srv2_sess", pairing = "only_srv2_pair")
    deviceStorage.set("c:${t1.id}:fleet-console.ui", "v1")
    deviceStorage.set("c:${t2.id}:fleet-console.ui", "v2")

    val gw = newGateway()
    gw.start()
    try {
      // Both servers are on host 127.0.0.1 with different ports; verify cookies NEVER mix!
      val r1 = GatewayTestClient.request(gw, "GET", "/s/${t1.id}/api/v1/whoami")
      val r2 = GatewayTestClient.request(gw, "GET", "/s/${t2.id}/api/v1/whoami")
      assertEquals(200, r1.code)
      assertEquals(200, r2.code)
      assertTrue(r1.body.contains("only_srv1_sess"))
      assertFalse(r1.body.contains("only_srv2"))
      assertTrue(r2.body.contains("only_srv2_sess"))
      assertFalse(r2.body.contains("only_srv1"))

      // Open WS to both servers simultaneously (with Origin header)
      fun openWs(id: String): Pair<SSLSocket, BufferedInputStream> {
        val sock = GatewayTestClient.openSocket(gw)
        val out = BufferedOutputStream(sock.outputStream)
        HttpCodec.writeHead(
          out,
          "GET /s/$id/api/v1/terminal/ws?ticket=t1 HTTP/1.1",
          Headers(listOf(
            Header("Host", "${gw.host}:${gw.port}"),
            Header("Cookie", "${AppGateway.COOKIE_NAME}=${gw.secret}"),
            Header("Origin", gw.origin),
            Header("Connection", "Upgrade"),
            Header("Upgrade", "websocket"),
            Header("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="),
            Header("Sec-WebSocket-Version", "13"),
          )),
        )
        out.flush()
        val inp = BufferedInputStream(sock.inputStream)
        val resp = HttpCodec.readResponse(inp, "GET")
        assertEquals(101, resp.code)
        return sock to inp
      }

      val (ws1, _) = openWs(t1.id)
      val (ws2, ws2In) = openWs(t2.id)
      assertTrue(ws2Ready.await(5, TimeUnit.SECONDS))
      // Verify WS Origin header matched each server's own origin
      assertEquals(srv1.origin, srv1.observedOrigins.last())
      assertEquals(srv2.origin, srv2.observedOrigins.last())

      // Forget server 1 via DELETE /app/v1/servers/<id>
      val del = GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${t1.id}")
      assertEquals(204, del.code)
      assertTrue("srv1 WS should close immediately on forget", ws1Closed.await(3, TimeUnit.SECONDS))
      assertNull(deviceStorage.get("c:${t1.id}:fleet-console.ui"))
      assertEquals("v2", deviceStorage.get("c:${t2.id}:fleet-console.ui"))

      // Server 2's WS STILL echoes bytes unaffected!
      ws2.outputStream.write("PING2".toByteArray())
      ws2.outputStream.flush()
      val echo = ByteArray(5)
      var got = 0
      while (got < 5) {
        val n = ws2In.read(echo, got, 5 - got)
        assertTrue(n > 0)
        got += n
      }
      assertEquals("PING2", String(echo))

      ws1.close()
      ws2.close()
      // Give WS end log a brief moment to record
      Thread.sleep(100)
      assertTrue(logs.any { it == "gw ws ${t1.id} open 101" })
      assertTrue(logs.any { it.matches(Regex("^gw ws ${t1.id} end \\d+ms$")) })
      assertTrue(logs.any { it.matches(Regex("^gw app DELETE 204 \\d+ms$")) })
    } finally {
      gw.close()
      srv1.close()
      srv2.close()
    }
  }

  @Test
  fun enforcesReclaimedClosedGateAcrossRestartAndSingleFlightAttachAndAsyncScan() {
    val joinHits = AtomicInteger(0)
    val returnReclaimed = java.util.concurrent.atomic.AtomicBoolean(true)
    val joinReturns204 = java.util.concurrent.atomic.AtomicBoolean(false)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      when {
        req.target.startsWith("/api/v1/join") -> {
          joinHits.incrementAndGet()
          Thread.sleep(200)
          val cookieHeaders = listOf(
            Header("Set-Cookie", "fleet_console_session_${req.headers.first("Host")!!.substringAfterLast(':')}=new_sess; HttpOnly; Secure; SameSite=Strict; Path=/"),
            Header("Set-Cookie", "fleet_console_pairing_${req.headers.first("Host")!!.substringAfterLast(':')}=new_pair; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
          )
          if (joinReturns204.get()) {
            HttpCodec.writeHead(out, "HTTP/1.1 204 No Content", Headers(cookieHeaders + Header("Connection", "close")))
            out.flush()
          } else {
            MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"access":"monitoring"}""", extraHeaders = cookieHeaders)
          }
        }
        req.target.startsWith("/api/v1/status") && returnReclaimed.get() -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 401 Unauthorized", """{"error":"unauthorized","reason":"reclaimed"}""")
        }
        else -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
        }
      }
    }

    val scanOpened = CopyOnWriteArrayList<String>()
    val scanReadyEvents = CopyOnWriteArrayList<String>()
    val gw = newGateway(onScanReq = { scanOpened.add(it) }, onScanReady = { scanReadyEvents.add(it) })
    gw.start()
    try {
      // 1. Pair via POST /app/v1/servers
      val addResp = GatewayTestClient.request(gw, "POST", "/app/v1/servers", body = JSONObject().put("accessLink", srv.accessLink("Alpha")).toString())
      assertEquals(200, addResp.code)
      val addJson = JSONObject(addResp.body)
      assertTrue(addJson.getBoolean("ok"))
      assertFalse("Spec §4.3: POST /app/v1/servers success omits access", addJson.has("access"))
      val id = addJson.getString("id")
      assertEquals(1, joinHits.get())

      // 2. Concurrent attach coalesces into EXACTLY 1 join call
      val pool = Executors.newFixedThreadPool(4)
      val results = pool.invokeAll((0 until 4).map {
        Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach") }
      }).map { JSONObject(it.get().body) }
      pool.shutdown()
      assertEquals(2, joinHits.get()) // +1 (not +4!)
      results.forEach {
        assertTrue(it.getBoolean("ok"))
        assertEquals("monitoring", it.getString("access"))
      }

      // 3. Relayed 401 with reason=reclaimed persists closed=true synchronously
      val reclaimed = GatewayTestClient.request(gw, "GET", "/s/$id/api/v1/status")
      assertEquals(401, reclaimed.code)
      assertTrue(reclaimed.body.contains("reclaimed"))
      assertEquals(true, TargetStore(context).findById(id)?.closed)

      // 4. While closed: attach & relay are blocked WITHOUT hitting the server!
      val hitsBefore = srv.hits.get()
      val blockedAttach = GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach")
      assertEquals(200, blockedAttach.code)
      assertEquals(false, JSONObject(blockedAttach.body).getBoolean("ok"))
      assertEquals("closed", JSONObject(blockedAttach.body).getString("reason"))

      val blockedRelay = GatewayTestClient.request(gw, "GET", "/s/$id/api/v1/status")
      assertEquals(403, blockedRelay.code)
      assertEquals("closed", blockedRelay.headers.first("X-Fleet-Gateway-Error"))
      assertEquals("closed target must not touch server", hitsBefore, srv.hits.get())

      // 5. Restart gateway (new TargetStore + new AppGateway) -> closed STILL persists!
      gw.close()
      targetStore = TargetStore(context)
      assertEquals(true, targetStore.findById(id)?.closed)
      val gw2 = newGateway(onScanReq = { scanOpened.add(it) }, onScanReady = { scanReadyEvents.add(it) })
      gw2.start()
      try {
        assertEquals(403, GatewayTestClient.request(gw2, "GET", "/s/$id/api/v1/status").code)
        assertEquals(hitsBefore, srv.hits.get())

        // 6. Reopen clears closed, calls join (also verify 204 -> access:null)
        returnReclaimed.set(false)
        joinReturns204.set(true)
        val reopen = GatewayTestClient.request(gw2, "POST", "/app/v1/servers/$id/reopen")
        assertEquals(200, reopen.code)
        val reopenJson = JSONObject(reopen.body)
        assertTrue(reopenJson.getBoolean("ok"))
        assertTrue(reopenJson.isNull("access"))
        assertEquals(false, TargetStore(context).findById(id)?.closed)
        assertEquals(200, GatewayTestClient.request(gw2, "GET", "/s/$id/api/v1/status").code)

        // 7. Rename via PUT /app/v1/servers/<id>/label
        assertEquals(204, GatewayTestClient.request(gw2, "PUT", "/app/v1/servers/$id/label", body = """{"label":"Renamed Alpha"}""").code)
        assertEquals("Renamed Alpha", TargetStore(context).findById(id)?.label)
        assertEquals(400, GatewayTestClient.request(gw2, "PUT", "/app/v1/servers/$id/label", body = """{"label":"   "}""").code)

        // 8. Async QR scan: POST 202 -> GET 204 pending -> complete -> GET 200 once -> GET 404 second read
        val scanStart = GatewayTestClient.request(gw2, "POST", "/app/v1/scan")
        assertEquals(202, scanStart.code)
        val reqId = JSONObject(scanStart.body).getString("request")
        assertTrue(scanOpened.contains(reqId))
        assertEquals(204, GatewayTestClient.request(gw2, "GET", "/app/v1/scan/$reqId").code)
        gw2.scanCoordinator.complete(reqId, "fleet://join?origin=https%3A%2F%2Fexample%3A7443&token=t&fp=${"a".repeat(64)}")
        assertTrue(scanReadyEvents.contains(reqId))
        val firstRead = GatewayTestClient.request(gw2, "GET", "/app/v1/scan/$reqId")
        assertEquals(200, firstRead.code)
        assertTrue(JSONObject(firstRead.body).getString("accessLink").startsWith("fleet://join?"))
        assertEquals(404, GatewayTestClient.request(gw2, "GET", "/app/v1/scan/$reqId").code)
      } finally {
        gw2.close()
      }
    } finally {
      gw.close()
      srv.close()
    }
  }

  @Test
  fun enforcesPerTargetBusyQuotaWithoutBlockingStaticOrControl() {
    val hold = CountDownLatch(1)
    val entered = CountDownLatch(2)
    val srv = MockPinnedConsoleServer { _, _, out, _ ->
      entered.countDown()
      hold.await(5, TimeUnit.SECONDS)
      MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
    }
    val t = requireNotNull(targetStore.upsertServer(srv.target("QuotaSrv", id = "id-quota")))
    srv.seedCookies(cookies)
    val gw = newGateway(quota = RelayQuota(globalMax = 4, perTargetMax = 2))
    gw.start()
    val pool = Executors.newFixedThreadPool(3)
    try {
      val f1 = pool.submit(Callable { GatewayTestClient.request(gw, "GET", "/s/${t.id}/api/v1/slow1") })
      val f2 = pool.submit(Callable { GatewayTestClient.request(gw, "GET", "/s/${t.id}/api/v1/slow2") })
      assertTrue(entered.await(5, TimeUnit.SECONDS))

      // 3rd request to same target hits 503 busy immediately!
      val busy = GatewayTestClient.request(gw, "GET", "/s/${t.id}/api/v1/slow3")
      assertEquals(503, busy.code)
      assertEquals("busy", busy.headers.first("X-Fleet-Gateway-Error"))

      // Static /console/ and /app/v1/ are NOT blocked by relay quota!
      assertEquals(200, GatewayTestClient.request(gw, "GET", "/console/assets/app.js").code)
      assertEquals(202, GatewayTestClient.request(gw, "POST", "/app/v1/scan").code)

      hold.countDown()
      assertEquals(200, f1.get(5, TimeUnit.SECONDS).code)
      assertEquals(200, f2.get(5, TimeUnit.SECONDS).code)
    } finally {
      hold.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  /**
   * Spec v1.1 §5.1 (Commodore rule): 204 bodyless join MUST yield `access: null` (NEVER defaulted to
   * `"full"` anywhere in native) for both `add` and `attach`, and a server's `404` on
   * `GET /api/v1/contract` MUST pass through untouched without a gateway error header.
   */
  @Test
  fun bodyless204JoinReturnsNullAccessAndPassesContract404Through() {
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when {
        req.target.startsWith("/api/v1/join") -> {
          HttpCodec.writeHead(
            out,
            "HTTP/1.1 204 No Content",
            Headers(listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s204; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=p204; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Connection", "close"),
            )),
          )
          out.flush()
        }
        req.target == "/api/v1/contract" -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 404 Not Found", """{"error":"not_found"}""")
        }
        else -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
        }
      }
    }
    val gw = newGateway()
    gw.start()
    try {
      // add with 204 join -> success omits access (Spec §4.3); attach reports access:null (never "full")
      val addResp = GatewayTestClient.request(gw, "POST", "/app/v1/servers", body = JSONObject().put("accessLink", srv.accessLink("LegacyCanary")).toString())
      assertEquals(200, addResp.code)
      val addJson = JSONObject(addResp.body)
      assertTrue(addJson.getBoolean("ok"))
      assertFalse("Spec §4.3: add success omits access", addJson.has("access"))
      val id = addJson.getString("id")

      // attach with 204 join -> access MUST be JSON null (never "full")
      val attachResp = GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach")
      assertEquals(200, attachResp.code)
      val attachJson = JSONObject(attachResp.body)
      assertTrue(attachJson.getBoolean("ok"))
      assertTrue("204 join attach must expose access:null", attachJson.has("access") && attachJson.isNull("access"))

      // GET /s/<id>/api/v1/contract -> server's 404 passes through verbatim with NO gateway error header
      val contractResp = GatewayTestClient.request(gw, "GET", "/s/$id/api/v1/contract")
      assertEquals(404, contractResp.code)
      assertNull(contractResp.headers.first("X-Fleet-Gateway-Error"))
      assertTrue(contractResp.body.contains("not_found"))
    } finally {
      gw.close()
      srv.close()
    }
  }

  /**
   * Mission 2 cleanup checks:
   * - `POST /app/v1/servers/<id>/close` persists closed without touching the server (idempotent when already closed).
   * - Relayed 401 with ANY non-empty string `reason` (e.g., unknown `"owner_revoked"`) persists closed synchronously.
   * - `attach` surfaces server's 401 JSON `reason` as `serverReason` (omitted when absent).
   */
  @Test
  fun supportsCloseRouteAnyNonEmpty401ReasonAndAttachServerReason() {
    val attach401Body = java.util.concurrent.atomic.AtomicReference("""{"error":"unauthorized","reason":"owner_ended"}""")
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      when {
        req.target.startsWith("/api/v1/join") -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 401 Unauthorized", attach401Body.get())
        }
        req.target.startsWith("/api/v1/unknown-reason") -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 401 Unauthorized", """{"error":"unauthorized","reason":"custom_future_reason"}""")
        }
        else -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
        }
      }
    }
    val t1 = requireNotNull(targetStore.upsertServer(srv.target("CloseTarget", id = "id-close-ctl")))
    val t2 = requireNotNull(targetStore.upsertServer(PersistedTarget(srv.origin, "127.0.0.1", srv.port, "Other", srv.fingerprint, id = "id-close-ctl")))
    srv.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      // 1. attach 401 WITH server reason -> carries serverReason and persists closed=true (Spec §4.3)
      val attWithReason = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/attach")
      assertEquals(200, attWithReason.code)
      val attJson1 = JSONObject(attWithReason.body)
      assertEquals(false, attJson1.getBoolean("ok"))
      assertEquals("unauthorized", attJson1.getString("reason"))
      assertEquals("owner_ended", attJson1.getString("serverReason"))
      assertEquals(true, TargetStore(context).findById(t1.id)?.closed)

      // Clear closed before testing attach 401 WITHOUT server reason (must NOT set closed).
      assertNotNull(targetStore.setClosed(t1.id, false))
      attach401Body.set("""{"error":"unauthorized"}""")
      val attNoReason = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/attach")
      val attJson2 = JSONObject(attNoReason.body)
      assertEquals("unauthorized", attJson2.getString("reason"))
      assertFalse(attJson2.has("serverReason"))
      assertEquals(false, TargetStore(context).findById(t1.id)?.closed)

      // 3. Relayed 401 with unknown non-empty string reason -> sets closed=true synchronously
      val r401 = GatewayTestClient.request(gw, "GET", "/s/${t1.id}/api/v1/unknown-reason")
      assertEquals(401, r401.code)
      assertEquals(true, TargetStore(context).findById(t1.id)?.closed)

      // Clear closed via store so we can test POST /app/v1/servers/<id>/close directly
      assertNotNull(targetStore.setClosed(t1.id, false))
      val hitsBeforeClose = srv.hits.get()

      // 4. POST /app/v1/servers/<id>/close persists closed=true without touching server
      val close1 = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/close")
      assertEquals(200, close1.code)
      assertEquals(true, JSONObject(close1.body).getBoolean("ok"))
      assertEquals(true, TargetStore(context).findById(t1.id)?.closed)
      assertEquals(hitsBeforeClose, srv.hits.get())

      // Idempotent when already closed, still 0 server hits
      val close2 = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/close")
      assertEquals(200, close2.code)
      assertEquals(true, JSONObject(close2.body).getBoolean("ok"))
      assertEquals(hitsBeforeClose, srv.hits.get())

      // Relay blocked with 403 closed, 0 server hits
      val blocked = GatewayTestClient.request(gw, "GET", "/s/${t2.id}/api/v1/status")
      assertEquals(403, blocked.code)
      assertEquals("closed", blocked.headers.first("X-Fleet-Gateway-Error"))
      assertEquals(hitsBeforeClose, srv.hits.get())

      // Unknown server id on /close -> 404 unknown_server
      val closeUnknown = GatewayTestClient.request(gw, "POST", "/app/v1/servers/no-such-id/close")
      assertEquals(404, closeUnknown.code)
      assertEquals("unknown_server", closeUnknown.headers.first("X-Fleet-Gateway-Error"))
    } finally {
      gw.close()
      srv.close()
    }
  }

  /**
   * Contract v0.35 / Spec §5.1: `reopen` keeps `closed = true` while join is in flight and clears
   * `closed` ONLY after a 2xx join response (before returning success). Failed `reopen` joins (401
   * or unreachable) and failed `add` re-pairings leave `closed = true` persisted across restarts.
   */
  @Test
  fun reopenClearsClosedOnlyAfterJoinSuccessAndPersistsClosedOnFailure() {
    val joinMode = java.util.concurrent.atomic.AtomicReference("401")
    val joinEntered = CountDownLatch(1)
    val releaseJoin = CountDownLatch(1)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when {
        req.target.startsWith("/api/v1/join") -> {
          when (joinMode.get()) {
            "401" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 401 Unauthorized", """{"error":"unauthorized"}""")
            "hold_then_ok" -> {
              joinEntered.countDown()
              releaseJoin.await(5, TimeUnit.SECONDS)
              MockPinnedConsoleServer.writeHttp(
                out,
                "HTTP/1.1 200 OK",
                """{"access":"full"}""",
                extraHeaders = listOf(
                  Header("Set-Cookie", "fleet_console_session_$port=s_reopened; HttpOnly; Secure; SameSite=Strict; Path=/"),
                  Header("Set-Cookie", "fleet_console_pairing_$port=p_reopened; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
                ),
              )
            }
            else -> {
              MockPinnedConsoleServer.writeHttp(
                out,
                "HTTP/1.1 200 OK",
                """{"access":"full"}""",
                extraHeaders = listOf(
                  Header("Set-Cookie", "fleet_console_session_$port=s_added; HttpOnly; Secure; SameSite=Strict; Path=/"),
                  Header("Set-Cookie", "fleet_console_pairing_$port=p_added; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
                ),
              )
            }
          }
        }
        else -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("ReopenGate", id = "id-reopen-gate")))
    srv.seedCookies(cookies)
    assertNotNull(targetStore.setClosed(target.id, true))

    val gw = newGateway()
    gw.start()
    val pool = Executors.newSingleThreadExecutor()
    try {
      // 1. Failed reopen (401) leaves closed=true across store reload and blocks relay with 403 closed
      val fail401 = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen")
      assertEquals(200, fail401.code)
      assertEquals(false, JSONObject(fail401.body).getBoolean("ok"))
      assertEquals(true, TargetStore(context).findById(target.id)?.closed)
      val hitsAfter401 = srv.hits.get()
      val blockedAfter401 = GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/status")
      assertEquals(403, blockedAfter401.code)
      assertEquals("closed", blockedAfter401.headers.first("X-Fleet-Gateway-Error"))
      assertEquals(hitsAfter401, srv.hits.get())

      // 2. Failed add (re-pair with new link while closed) also leaves closed=true
      val failAdd = GatewayTestClient.request(gw, "POST", "/app/v1/servers", body = JSONObject().put("accessLink", srv.accessLink("ReopenGate")).toString())
      assertEquals(200, failAdd.code)
      assertEquals(false, JSONObject(failAdd.body).getBoolean("ok"))
      assertEquals(true, TargetStore(context).findById(target.id)?.closed)

      // 3. While reopen join is in flight, closed stays true -> concurrent attach & relay stay blocked
      joinMode.set("hold_then_ok")
      val reopenFuture = pool.submit(Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen") })
      assertTrue(joinEntered.await(5, TimeUnit.SECONDS))
      assertEquals(true, TargetStore(context).findById(target.id)?.closed)
      val midRelay = GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/status")
      assertEquals(403, midRelay.code)
      assertEquals("closed", midRelay.headers.first("X-Fleet-Gateway-Error"))
      val midAttach = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/attach")
      assertEquals("closed", JSONObject(midAttach.body).getString("reason"))

      // 4. Once reopen join returns 200, closed is cleared BEFORE reopen responds; immediate relay succeeds
      releaseJoin.countDown()
      val okReopen = reopenFuture.get(5, TimeUnit.SECONDS)
      assertEquals(200, okReopen.code)
      val okJson = JSONObject(okReopen.body)
      assertTrue(okJson.getBoolean("ok"))
      assertEquals("full", okJson.getString("access"))
      assertEquals(false, TargetStore(context).findById(target.id)?.closed)
      assertEquals(200, GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/status").code)

      // 4b. Reopen on a non-closed target behaves identically to attach (both 200 success and 401 failure)
      joinMode.set("ok")
      val reopenWhenOpenOk = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen")
      val attachWhenOpenOk = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/attach")
      assertEquals(200, reopenWhenOpenOk.code)
      assertEquals(attachWhenOpenOk.body, reopenWhenOpenOk.body)
      assertEquals(false, TargetStore(context).findById(target.id)?.closed)

      joinMode.set("401")
      val reopenWhenOpen401 = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen")
      val attachWhenOpen401 = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/attach")
      assertEquals(200, reopenWhenOpen401.code)
      assertEquals(attachWhenOpen401.body, reopenWhenOpen401.body)
      assertEquals(false, TargetStore(context).findById(target.id)?.closed)

      // 5. Re-close and verify successful add clears closed while keeping same id
      assertNotNull(targetStore.setClosed(target.id, true))
      joinMode.set("ok")
      val okAdd = GatewayTestClient.request(gw, "POST", "/app/v1/servers", body = JSONObject().put("accessLink", srv.accessLink("ReopenGate")).toString())
      assertEquals(200, okAdd.code)
      val okAddJson = JSONObject(okAdd.body)
      assertTrue(okAddJson.getBoolean("ok"))
      assertEquals(target.id, okAddJson.getString("id"))
      assertEquals(false, TargetStore(context).findById(target.id)?.closed)

      // 6. Re-close and shut down server -> unreachable reopen leaves closed=true across restart
      assertNotNull(targetStore.setClosed(target.id, true))
      srv.close()
      val failUnreachable = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen")
      assertEquals(200, failUnreachable.code)
      val unreachJson = JSONObject(failUnreachable.body)
      assertEquals(false, unreachJson.getBoolean("ok"))
      assertEquals("unreachable", unreachJson.getString("reason"))
      assertEquals(true, TargetStore(context).findById(target.id)?.closed)
      val blockedAfterUnreach = GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/status")
      assertEquals(403, blockedAfterUnreach.code)
      assertEquals("closed", blockedAfterUnreach.headers.first("X-Fleet-Gateway-Error"))
    } finally {
      releaseJoin.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  private fun awaitCondition(timeoutMs: Long = 5_000L, predicate: () -> Boolean): Boolean {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    while (System.nanoTime() < deadline) {
      if (predicate()) return true
      Thread.sleep(5)
    }
    return predicate()
  }

  // Spec §5.1 credential-ordering test (가): slow relay Set-Cookie (deletion or stale session)
  // does not overwrite newer cookies committed by an intervening re-pairing join, while the HTTP
  // response itself still returns untouched.
  @Test
  fun credentialOrderSlowRelayLateSetCookieDoesNotOverwriteNewerRepairingCookies() {
    val slowDeleteEntered = CountDownLatch(1)
    val slowStaleEntered = CountDownLatch(1)
    val releaseSlowRelays = CountDownLatch(1)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when (req.target) {
        "/api/v1/slow-delete" -> {
          slowDeleteEntered.countDown()
          releaseSlowRelays.await(5, TimeUnit.SECONDS)
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"relay":"delete"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
        "/api/v1/slow-stale" -> {
          slowStaleEntered.countDown()
          releaseSlowRelays.await(5, TimeUnit.SECONDS)
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"relay":"stale"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s_stale_old; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
        "/api/v1/join" -> {
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"access":"full"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s_v2; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=p_v2; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
        else -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("StaleRelay", id = "id-stale-relay")))
    srv.seedCookies(cookies, session = "s_v1", pairing = "p_v1")

    val gw = newGateway()
    gw.start()
    val pool = Executors.newFixedThreadPool(2)
    try {
      val fDelete = pool.submit(Callable { GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/slow-delete") })
      val fStale = pool.submit(Callable { GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/slow-stale") })
      assertTrue(slowDeleteEntered.await(5, TimeUnit.SECONDS))
      assertTrue(slowStaleEntered.await(5, TimeUnit.SECONDS))

      // Re-pair while both relays are still in flight -> advances cookie generation to +1.
      val repair = GatewayTestClient.request(
        gw,
        "POST",
        "/app/v1/servers",
        body = JSONObject().put("accessLink", srv.accessLink("StaleRelay", token = "tok_repair_v2_123456")).toString(),
      )
      assertEquals(200, repair.code)
      assertTrue(JSONObject(repair.body).getBoolean("ok"))
      assertEquals(1L, cookieLedger.currentGeneration(srv.origin))

      releaseSlowRelays.countDown()
      val rDelete = fDelete.get(5, TimeUnit.SECONDS)
      val rStale = fStale.get(5, TimeUnit.SECONDS)
      // Responses themselves are still returned untouched.
      assertEquals(200, rDelete.code)
      assertEquals("""{"relay":"delete"}""", rDelete.body)
      assertEquals(200, rStale.code)
      assertEquals("""{"relay":"stale"}""", rStale.body)

      val after = cookies.readRemote(srv.origin, srv.port).orEmpty()
      assertTrue("Expected s_v2 preserved, got: $after", after.contains("fleet_console_session_${srv.port}=s_v2"))
      assertTrue("Expected p_v2 preserved, got: $after", after.contains("fleet_console_pairing_${srv.port}=p_v2"))
      assertFalse("Stale cookie must not overwrite s_v2, got: $after", after.contains("s_stale_old"))
    } finally {
      releaseSlowRelays.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 credential-ordering test (나): failed add rollback cannot revert a concurrent
  // successful add on the same origin (origin join queue + snapshot generation check).
  @Test
  fun credentialOrderFailedAddRollbackDoesNotRevertConcurrentSuccessfulAdd() {
    val firstEntered = CountDownLatch(1)
    val releaseFirst = CountDownLatch(1)
    val joinInFlight = AtomicInteger(0)
    val maxConcurrentJoins = AtomicInteger(0)
    val joinCallIndex = AtomicInteger(0)

    val srv = MockPinnedConsoleServer { req, input, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      val contentLen = req.headers.first("Content-Length")?.toIntOrNull() ?: 0
      val rawBody = ByteArray(contentLen)
      var read = 0
      while (read < contentLen) {
        val n = input.read(rawBody, read, contentLen - read)
        if (n <= 0) break
        read += n
      }
      val bodyStr = String(rawBody, 0, read, Charsets.UTF_8)
      val cur = joinInFlight.incrementAndGet()
      maxConcurrentJoins.accumulateAndGet(cur, Math::max)
      try {
        val idx = joinCallIndex.incrementAndGet()
        if (idx == 1) {
          firstEntered.countDown()
          releaseFirst.await(5, TimeUnit.SECONDS)
        }
        when {
          bodyStr.contains("tok_ok_v2") -> MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"access":"full"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s_good_v2; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=p_good_v2; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
          else -> MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 401 Unauthorized",
            """{"error":"unauthorized"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
      } finally {
        joinInFlight.decrementAndGet()
      }
    }

    val gw = newGateway()
    gw.start()
    val pool = Executors.newFixedThreadPool(2)
    try {
      // 1. Overlapping adds on the same origin: #1 succeeds slowly (holds lock), #2 waits and fails 401.
      // Because #2 takes its cookie snapshot AFTER #1 commits, #2's rollback preserves #1's cookies.
      val fOk = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("Serial", token = "tok_ok_v2_123456")).toString(),
        )
      })
      assertTrue(firstEntered.await(5, TimeUnit.SECONDS))

      val fFail = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("Serial", token = "tok_bad_12345678")).toString(),
        )
      })
      assertTrue(awaitCondition { cookieLedger.joinQueueLength(srv.origin) >= 1 })

      releaseFirst.countDown()
      val rOk = fOk.get(5, TimeUnit.SECONDS)
      val rFail = fFail.get(5, TimeUnit.SECONDS)
      assertTrue(JSONObject(rOk.body).getBoolean("ok"))
      assertFalse(JSONObject(rFail.body).getBoolean("ok"))
      assertEquals("Same-origin joins must run strictly one at a time", 1, maxConcurrentJoins.get())

      val afterPair = cookies.readRemote(srv.origin, srv.port).orEmpty()
      assertTrue("Expected s_good_v2 preserved, got: $afterPair", afterPair.contains("fleet_console_session_${srv.port}=s_good_v2"))
      assertTrue("Expected p_good_v2 preserved, got: $afterPair", afterPair.contains("fleet_console_pairing_${srv.port}=p_good_v2"))

      // 2. Direct generation-guard check: restoring a stale pre-success snapshot returns false and leaves newer cookies intact.
      val staleSnapshot = FleetCookieSnapshot(emptyMap())
      assertFalse(cookieLedger.restoreIfGenerationMatches(srv.origin, srv.port, staleSnapshot, expectedGeneration = 0L))
      val afterStaleRestore = cookies.readRemote(srv.origin, srv.port).orEmpty()
      assertTrue(afterStaleRestore.contains("fleet_console_session_${srv.port}=s_good_v2"))
      assertTrue(afterStaleRestore.contains("fleet_console_pairing_${srv.port}=p_good_v2"))
    } finally {
      releaseFirst.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 credential-ordering tests (다) & (라):
  // - While `attach` is in flight, a relayed 401 with `reason` closes the target.
  // - `reopen` arriving mid-flight does NOT piggyback on `attach` (split flight keys `id:attach` / `id:reopen`).
  // - The in-flight `attach` returns `closed` (라) even though its join returned 200.
  // - `reopen` then runs its own join, succeeds, clears `closed`, and returns ok:true (다).
  @Test
  fun credentialOrderClosedMidAttachReturnsClosedAndReopenRunsOwnJoinToClearClosed() {
    val attachEntered = CountDownLatch(1)
    val releaseAttach = CountDownLatch(1)
    val joinCalls = AtomicInteger(0)

    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when (req.target) {
        "/api/v1/join" -> {
          val n = joinCalls.incrementAndGet()
          if (n == 1) {
            attachEntered.countDown()
            releaseAttach.await(5, TimeUnit.SECONDS)
            MockPinnedConsoleServer.writeHttp(
              out,
              "HTTP/1.1 200 OK",
              """{"access":"full"}""",
              extraHeaders = listOf(
                Header("Set-Cookie", "fleet_console_session_$port=s_from_attach; HttpOnly; Secure; SameSite=Strict; Path=/"),
              ),
            )
          } else {
            MockPinnedConsoleServer.writeHttp(
              out,
              "HTTP/1.1 200 OK",
              """{"access":"full"}""",
              extraHeaders = listOf(
                Header("Set-Cookie", "fleet_console_session_$port=s_from_reopen; HttpOnly; Secure; SameSite=Strict; Path=/"),
              ),
            )
          }
        }
        "/api/v1/reclaim" -> {
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 401 Unauthorized",
            """{"error":"unauthorized","reason":"reclaimed"}""",
          )
        }
        else -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("SplitFlight", id = "id-split-flight")))
    srv.seedCookies(cookies, session = "s_initial", pairing = "p_initial")

    val gw = newGateway()
    gw.start()
    val pool = Executors.newFixedThreadPool(2)
    try {
      // 1. Start attach; it holds the origin join lock at the mock server.
      val fAttach = pool.submit(Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/attach") })
      assertTrue(attachEntered.await(5, TimeUnit.SECONDS))

      // 2. While attach is in flight, a relayed 401 {"reason":"reclaimed"} marks the target closed.
      val reclaim = GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/reclaim")
      assertEquals(401, reclaim.code)
      assertEquals(true, TargetStore(context).findById(target.id)?.closed)

      // 3. Reopen arrives while attach is STILL in flight: must NOT piggyback on attach, queues behind it on origin lock.
      val fReopen = pool.submit(Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/reopen") })
      assertTrue(awaitCondition { cookieLedger.joinQueueLength(srv.origin) >= 1 })
      assertEquals("Reopen must wait for origin lock instead of firing concurrently", 1, joinCalls.get())

      // 4. Release attach -> (라) attach sees closed=true and returns {ok:false, reason:"closed"};
      //    (다) reopen then executes its own join (#2), clears closed, and returns {ok:true, access:"full"}.
      releaseAttach.countDown()
      val rAttach = fAttach.get(5, TimeUnit.SECONDS)
      val rReopen = fReopen.get(5, TimeUnit.SECONDS)

      assertEquals(200, rAttach.code)
      val attachJson = JSONObject(rAttach.body)
      assertFalse("Attach completing after closed must not succeed", attachJson.getBoolean("ok"))
      assertEquals("closed", attachJson.getString("reason"))

      assertEquals(200, rReopen.code)
      val reopenJson = JSONObject(rReopen.body)
      assertTrue("Reopen must execute its own join and succeed", reopenJson.getBoolean("ok"))
      assertEquals("full", reopenJson.getString("access"))
      assertEquals(2, joinCalls.get())
      assertEquals(false, TargetStore(context).findById(target.id)?.closed)
      assertTrue(cookies.readRemote(srv.origin, srv.port).orEmpty().contains("fleet_console_session_${srv.port}=s_from_reopen"))
      assertEquals(200, GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/ping").code)
    } finally {
      releaseAttach.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 credential-ordering test (마): if target is forgotten while attach or reopen is in flight,
  // neither returns success (returns 404 unknown_server), neither writes/clears closed on a missing record,
  // and forget completes cookie wipe atomically after the join exits.
  @Test
  fun credentialOrderForgetDuringInFlightAttachOrReopenReturnsUnknownServer() {
    val joinEntered = java.util.concurrent.atomic.AtomicReference(CountDownLatch(1))
    val releaseJoin = java.util.concurrent.atomic.AtomicReference(CountDownLatch(1))

    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      joinEntered.get().countDown()
      releaseJoin.get().await(5, TimeUnit.SECONDS)
      MockPinnedConsoleServer.writeHttp(
        out,
        "HTTP/1.1 200 OK",
        """{"access":"full"}""",
        extraHeaders = listOf(
          Header("Set-Cookie", "fleet_console_session_$port=s_zombie; HttpOnly; Secure; SameSite=Strict; Path=/"),
        ),
      )
    }

    val gw = newGateway()
    gw.start()
    val pool = Executors.newFixedThreadPool(2)
    try {
      // Case 1: attach in flight -> forget arrives -> attach returns 404 unknown_server, target & cookies gone.
      val t1 = requireNotNull(targetStore.upsertServer(srv.target("ForgetAttach", id = "id-forget-attach")))
      srv.seedCookies(cookies, session = "s_before", pairing = "p_before")

      val fAttach = pool.submit(Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/attach") })
      assertTrue(joinEntered.get().await(5, TimeUnit.SECONDS))

      val fForget1 = pool.submit(Callable { GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${t1.id}") })
      // Spec §5.1 item 6: forget aborts the in-flight attach immediately rather than waiting for releaseJoin.
      val rAttach = fAttach.get(5, TimeUnit.SECONDS)
      val rForget1 = fForget1.get(5, TimeUnit.SECONDS)
      releaseJoin.get().countDown()
      assertEquals(404, rAttach.code)
      assertEquals("unknown_server", rAttach.headers.first("X-Fleet-Gateway-Error"))
      assertEquals(204, rForget1.code)
      assertNull(TargetStore(context).findById(t1.id))
      assertNull(cookies.readRemote(srv.origin, srv.port))

      // Case 2: reopen on a closed target in flight -> forget arrives -> reopen aborts & returns 404 unknown_server.
      joinEntered.set(CountDownLatch(1))
      releaseJoin.set(CountDownLatch(1))
      val t2 = requireNotNull(targetStore.upsertServer(srv.target("ForgetReopen", id = "id-forget-reopen")))
      assertNotNull(targetStore.setClosed(t2.id, true))
      srv.seedCookies(cookies, session = "s_before2", pairing = "p_before2")

      val fReopen = pool.submit(Callable { GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t2.id}/reopen") })
      assertTrue(joinEntered.get().await(5, TimeUnit.SECONDS))

      val fForget2 = pool.submit(Callable { GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${t2.id}") })
      val rReopen = fReopen.get(5, TimeUnit.SECONDS)
      val rForget2 = fForget2.get(5, TimeUnit.SECONDS)
      releaseJoin.get().countDown()
      assertEquals(404, rReopen.code)
      assertEquals("unknown_server", rReopen.headers.first("X-Fleet-Gateway-Error"))
      assertEquals(204, rForget2.code)
      assertNull(TargetStore(context).findById(t2.id))
      assertNull(cookies.readRemote(srv.origin, srv.port))
    } finally {
      releaseJoin.get().countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 credential-ordering test (바): forget and add overlapping on the same origin serialize
  // on the origin join queue so forget's cookie wipe cannot erase the newly added record's cookies.
  @Test
  fun credentialOrderOverlappingForgetAndAddPreservesNewlyAddedCookies() {
    val attachEntered = CountDownLatch(1)
    val releaseAttach = CountDownLatch(1)
    val joinIndex = AtomicInteger(0)

    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      val idx = joinIndex.incrementAndGet()
      if (idx == 1) {
        // Hold initial attach so forget (#1 queued) and add (#2 queued) overlap concurrently on the same origin.
        attachEntered.countDown()
        releaseAttach.await(5, TimeUnit.SECONDS)
        MockPinnedConsoleServer.writeHttp(
          out,
          "HTTP/1.1 200 OK",
          """{"access":"full"}""",
          extraHeaders = listOf(
            Header("Set-Cookie", "fleet_console_session_$port=s_old_attach; HttpOnly; Secure; SameSite=Strict; Path=/"),
          ),
        )
      } else {
        MockPinnedConsoleServer.writeHttp(
          out,
          "HTTP/1.1 200 OK",
          """{"access":"full"}""",
          extraHeaders = listOf(
            Header("Set-Cookie", "fleet_console_session_$port=s_fresh_add; HttpOnly; Secure; SameSite=Strict; Path=/"),
            Header("Set-Cookie", "fleet_console_pairing_$port=p_fresh_add; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
          ),
        )
      }
    }

    val oldTarget = requireNotNull(targetStore.upsertServer(srv.target("OldTarget", id = "id-old-before-forget")))
    srv.seedCookies(cookies, session = "s_old", pairing = "p_old")

    val gw = newGateway()
    gw.start()
    val pool = Executors.newFixedThreadPool(3)
    try {
      // Hold the origin join lock with an initial `add` (which forget must NOT abort per §5.1 item 6)
      // so forget (#1 queued) and a fresh `add` (#2 queued) overlap strictly on the origin join queue.
      val fAddFirst = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("OldTarget", token = "tok_first_add_123456")).toString(),
        )
      })
      assertTrue(attachEntered.await(5, TimeUnit.SECONDS))

      // Queue forget first, then immediately queue fresh add on the SAME origin while forget is waiting.
      val fForget = pool.submit(Callable { GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${oldTarget.id}") })
      assertTrue(awaitCondition { gw.isForgetPending(oldTarget.id) && cookieLedger.joinQueueLength(srv.origin) >= 1 })

      val fAdd = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("FreshTarget", token = "tok_fresh_add_123456")).toString(),
        )
      })
      assertTrue(awaitCondition { cookieLedger.joinQueueLength(srv.origin) >= 2 })

      releaseAttach.countDown()
      val rAddFirst = fAddFirst.get(5, TimeUnit.SECONDS)
      val rForget = fForget.get(5, TimeUnit.SECONDS)
      val rAdd = fAdd.get(5, TimeUnit.SECONDS)

      assertEquals(200, rAddFirst.code)
      assertEquals(204, rForget.code)
      assertEquals(200, rAdd.code)
      val addJson = JSONObject(rAdd.body)
      assertTrue("Add after queued forget must succeed", addJson.getBoolean("ok"))
      val newId = addJson.getString("id")
      assertFalse("Fresh add after forget must create a new target id", newId == oldTarget.id)
      assertNull(TargetStore(context).findById(oldTarget.id))
      assertNotNull(TargetStore(context).findById(newId))

      val finalCookies = cookies.readRemote(srv.origin, srv.port).orEmpty()
      assertTrue("Newly added session cookie must survive overlapping forget, got: $finalCookies", finalCookies.contains("fleet_console_session_${srv.port}=s_fresh_add"))
      assertTrue("Newly added pairing cookie must survive overlapping forget, got: $finalCookies", finalCookies.contains("fleet_console_pairing_${srv.port}=p_fresh_add"))
    } finally {
      releaseAttach.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 credential-ordering test (사): if a 2xx add join's cookies are discarded due to a
  // generation mismatch, no record is created and add returns failure.
  @Test
  fun credentialOrderAddWithDiscardedStaleCookiesCreatesNoRecordAndFails() {
    val joinEntered = CountDownLatch(1)
    val releaseJoin = CountDownLatch(1)

    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      joinEntered.countDown()
      releaseJoin.await(5, TimeUnit.SECONDS)
      MockPinnedConsoleServer.writeHttp(
        out,
        "HTTP/1.1 200 OK",
        """{"access":"full"}""",
        extraHeaders = listOf(
          Header("Set-Cookie", "fleet_console_session_$port=s_discarded; HttpOnly; Secure; SameSite=Strict; Path=/"),
          Header("Set-Cookie", "fleet_console_pairing_$port=p_discarded; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
        ),
      )
    }

    val gw = newGateway()
    gw.start()
    val pool = Executors.newSingleThreadExecutor()
    try {
      val fAdd = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("StaleAdd", token = "tok_stale_add_123456")).toString(),
        )
      })
      assertTrue(joinEntered.await(5, TimeUnit.SECONDS))

      // Advance generation mid-flight so the 2xx join's Set-Cookie is rejected as stale.
      cookieLedger.clearAndAdvance(srv.origin, srv.port)
      releaseJoin.countDown()

      val rAdd = fAdd.get(5, TimeUnit.SECONDS)
      assertEquals(200, rAdd.code)
      val json = JSONObject(rAdd.body)
      assertFalse("Add whose 2xx cookies were discarded must not succeed", json.getBoolean("ok"))
      assertEquals("unreachable", json.getString("reason"))
      assertNull("No credential-less record may be persisted", TargetStore(context).find(srv.origin))
      assertNull("Discarded cookies must not be stored", cookies.readRemote(srv.origin, srv.port))
    } finally {
      releaseJoin.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  // Spec §5.1 item 1: different origins never wait behind each other's origin join lock.
  @Test
  fun credentialOrderDifferentOriginsDoNotBlockEachOther() {
    val srvAEntered = CountDownLatch(1)
    val releaseSrvA = CountDownLatch(1)
    val srvA = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      srvAEntered.countDown()
      releaseSrvA.await(5, TimeUnit.SECONDS)
      MockPinnedConsoleServer.writeHttp(
        out,
        "HTTP/1.1 200 OK",
        """{"access":"full"}""",
        extraHeaders = listOf(
          Header("Set-Cookie", "fleet_console_session_$port=s_a; HttpOnly; Secure; SameSite=Strict; Path=/"),
        ),
      )
    }
    val srvB = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      MockPinnedConsoleServer.writeHttp(
        out,
        "HTTP/1.1 200 OK",
        """{"access":"full"}""",
        extraHeaders = listOf(
          Header("Set-Cookie", "fleet_console_session_$port=s_b; HttpOnly; Secure; SameSite=Strict; Path=/"),
        ),
      )
    }

    val gw = newGateway()
    gw.start()
    val pool = Executors.newSingleThreadExecutor()
    try {
      val fAddA = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srvA.accessLink("OriginA", token = "tok_origin_a_123456")).toString(),
        )
      })
      assertTrue(srvAEntered.await(5, TimeUnit.SECONDS))

      // While origin A holds its join lock, origin B must complete immediately without blocking.
      val rAddB = GatewayTestClient.request(
        gw,
        "POST",
        "/app/v1/servers",
        body = JSONObject().put("accessLink", srvB.accessLink("OriginB", token = "tok_origin_b_123456")).toString(),
      )
      assertEquals(200, rAddB.code)
      assertTrue(JSONObject(rAddB.body).getBoolean("ok"))

      releaseSrvA.countDown()
      val rAddA = fAddA.get(5, TimeUnit.SECONDS)
      assertEquals(200, rAddA.code)
      assertTrue(JSONObject(rAddA.body).getBoolean("ok"))
    } finally {
      releaseSrvA.countDown()
      pool.shutdownNow()
      gw.close()
      srvA.close()
      srvB.close()
    }
  }

  @Test
  fun rejectsMismatchedCookieLedgerBetweenGatewayAndRemoteConnection() {
    val separateLedger = OriginCookieLedger(cookies)
    var thrown: IllegalArgumentException? = null
    try {
      AppGateway(
        assets = assets,
        targetStore = targetStore,
        deviceStorage = deviceStorage,
        remote = remote,
        cookies = cookies,
        cookieLedger = separateLedger,
        deviceNameProvider = { "Test Android" },
        identityFactory = GatewayTestClient::macSafeLoopbackIdentity,
      )
    } catch (e: IllegalArgumentException) {
      thrown = e
    }
    assertNotNull("Expected AppGateway to reject a mismatched OriginCookieLedger", thrown)
  }

  /**
   * Spec §4.3 cross-platform parity & tokenless join 409:
   * - `add` maps 403 -> `host_mismatch`, 409 `paired_device_limit` -> `paired_device_limit`,
   *   any other 409 -> `unreachable`, 429 -> `too_many_attempts`, 503 -> `busy`, and omits `access` on success.
   * - `attach` maps 403 -> `host_mismatch`.
   * - Tokenless join (`attach` / `reopen`) 409 returns `{ok:false, reason:"unreachable", serverReason:<code|"conflict">}`,
   *   persists `closed = true`, notifies `onServersChanged`, and blocks follow-up `attach` with 0 upstream hits.
   */
  @Test
  fun parityJoinReasonsAndTokenless409EndsConnectionAndPersistsClosed() {
    val mode = AtomicReference("add_403_forbidden")
    val joinHits = AtomicInteger(0)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      joinHits.incrementAndGet()
      when (mode.get()) {
        "add_403_forbidden" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 403 Forbidden", """{"error":"forbidden"}""")
        "add_409_other" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 409 Conflict", """{"error":"already_controlled"}""")
        "add_409_limit" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 409 Conflict", """{"error":"paired_device_limit"}""")
        "add_429" -> MockPinnedConsoleServer.writeHttp(
          out,
          "HTTP/1.1 429 Too Many Requests",
          """{"error":"rate_limited"}""",
          extraHeaders = listOf(Header("Retry-After", "12")),
        )
        "add_503" -> MockPinnedConsoleServer.writeHttp(
          out,
          "HTTP/1.1 503 Service Unavailable",
          """{"error":"overloaded"}""",
          extraHeaders = listOf(Header("Retry-After", "5")),
        )
        "add_ok" -> MockPinnedConsoleServer.writeHttp(
          out,
          "HTTP/1.1 200 OK",
          """{"access":"full"}""",
          extraHeaders = listOf(
            Header("Set-Cookie", "fleet_console_session_$port=s_p; HttpOnly; Secure; SameSite=Strict; Path=/"),
            Header("Set-Cookie", "fleet_console_pairing_$port=p_p; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
          ),
        )
        "attach_403" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 403 Forbidden", """{"error":"forbidden"}""")
        "attach_409_code" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 409 Conflict", """{"error":"session_conflict"}""")
        "reopen_409_empty" -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 409 Conflict", """{}""")
        else -> MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 500 Internal Server Error", """{}""")
      }
    }

    val serverChangeEvents = AtomicInteger(0)
    val gw = newGateway(onServersChanged = { serverChangeEvents.incrementAndGet() })
    gw.start()
    try {
      fun postAdd(): JSONObject = JSONObject(
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("Parity", token = "tok_parity_123456")).toString(),
        ).body,
      )

      mode.set("add_403_forbidden")
      assertEquals("host_mismatch", postAdd().getString("reason"))

      mode.set("add_409_other")
      assertEquals("unreachable", postAdd().getString("reason"))

      mode.set("add_409_limit")
      assertEquals("paired_device_limit", postAdd().getString("reason"))

      mode.set("add_429")
      val r429 = postAdd()
      assertEquals("too_many_attempts", r429.getString("reason"))
      assertEquals(12, r429.getInt("retryAfterSeconds"))

      mode.set("add_503")
      val r503 = postAdd()
      assertEquals("busy", r503.getString("reason"))
      assertEquals(5, r503.getInt("retryAfterSeconds"))

      mode.set("add_ok")
      val added = postAdd()
      assertTrue(added.getBoolean("ok"))
      assertFalse(added.has("access"))
      val id = added.getString("id")

      // Attach 403 -> host_mismatch (not "forbidden")
      mode.set("attach_403")
      val attach403 = JSONObject(GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach").body)
      assertFalse(attach403.getBoolean("ok"))
      assertEquals("host_mismatch", attach403.getString("reason"))

      // Tokenless join 409 -> reason="unreachable", serverReason=<server error>, closed=true persisted!
      val changesBefore409 = serverChangeEvents.get()
      mode.set("attach_409_code")
      val attach409 = JSONObject(GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach").body)
      assertFalse(attach409.getBoolean("ok"))
      assertEquals("unreachable", attach409.getString("reason"))
      assertEquals("session_conflict", attach409.getString("serverReason"))
      assertTrue("Tokenless 409 must persist closed=true", TargetStore(context).findById(id)!!.closed)
      assertTrue("Tokenless 409 must notify onServersChanged", serverChangeEvents.get() > changesBefore409)

      // Follow-up attach MUST NOT hit the upstream server (0 additional joins).
      val hitsAfter409 = joinHits.get()
      val followUpAttach = JSONObject(GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/attach").body)
      assertFalse(followUpAttach.getBoolean("ok"))
      assertEquals("closed", followUpAttach.getString("reason"))
      assertEquals("Follow-up attach after tokenless 409 must send 0 joins", hitsAfter409, joinHits.get())

      // Reopen 409 without error code -> serverReason defaults to "conflict" and target stays closed.
      mode.set("reopen_409_empty")
      val reopen409 = JSONObject(GatewayTestClient.request(gw, "POST", "/app/v1/servers/$id/reopen").body)
      assertFalse(reopen409.getBoolean("ok"))
      assertEquals("unreachable", reopen409.getString("reason"))
      assertEquals("conflict", reopen409.getString("serverReason"))
      assertTrue(TargetStore(context).findById(id)!!.closed)
    } finally {
      gw.close()
      srv.close()
    }
  }

  /**
   * Spec §5.1 item 6: forgetting a server while `attach`/`reopen` is stuck on a silent server
   * MUST abort that target's in-flight attach/reopen connection so forget completes in < 1s
   * (instead of blocking for the 8s read timeout) while NEVER aborting an in-flight `add` on the
   * same origin.
   */
  @Test
  fun forgetAbortsStuckAttachAndReopenPromptlyWithoutAbortingInFlightAdd() {
    val attachEntered = CountDownLatch(1)
    val reopenLatch = CountDownLatch(1)
    val releaseSilentAttach = CountDownLatch(1)
    val addEntered = CountDownLatch(1)
    val releaseAdd = CountDownLatch(1)
    val stage = AtomicReference("silent_attach")
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when (stage.get()) {
        "silent_attach" -> {
          attachEntered.countDown()
          // Simulate a silent server that accepted TLS/HTTP request and never sends any response bytes.
          releaseSilentAttach.await(15, TimeUnit.SECONDS)
        }
        "silent_reopen" -> {
          reopenLatch.countDown()
          releaseSilentAttach.await(15, TimeUnit.SECONDS)
        }
        "slow_add" -> {
          addEntered.countDown()
          releaseAdd.await(5, TimeUnit.SECONDS)
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"access":"full"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s_after_forget; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=p_after_forget; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("SilentSrv", id = "id-silent-1")))
    srv.seedCookies(cookies, session = "s_old", pairing = "p_old")
    val serverChanges = AtomicInteger(0)
    val gw = newGateway(onServersChanged = { serverChanges.incrementAndGet() })
    gw.start()
    val pool = Executors.newFixedThreadPool(2)
    try {
      // 1. Start attach against silent server; once server received the request, call forgetServer.
      val attachFuture = pool.submit(Callable {
        GatewayTestClient.request(gw, "POST", "/app/v1/servers/${target.id}/attach")
      })
      assertTrue("Attach did not reach silent server", attachEntered.await(5, TimeUnit.SECONDS))

      val changesBeforeForget = serverChanges.get()
      val t0 = System.nanoTime()
      val forgetResp = GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${target.id}")
      val forgetElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0)
      println("METRIC forget_stuck_attach_ms=$forgetElapsedMs")
      assertEquals(204, forgetResp.code)
      assertNull(TargetStore(context).findById(target.id))
      assertTrue("forgetServer must notify onServersChanged", serverChanges.get() > changesBeforeForget)
      assertTrue("Expected forget of stuck attach < 1000ms, took ${forgetElapsedMs}ms", forgetElapsedMs < 1_000L)

      val attachResp = attachFuture.get(3, TimeUnit.SECONDS)
      assertEquals(404, attachResp.code)
      assertEquals("unknown_server", attachResp.headers.first("X-Fleet-Gateway-Error"))

      // 1b. Same check for a stuck `reopen` on a closed target -> also aborts in < 1s!
      val closedTarget = requireNotNull(targetStore.upsertServer(srv.target("SilentReopen", id = "id-silent-reopen")))
      assertNotNull(targetStore.setClosed(closedTarget.id, true))
      srv.seedCookies(cookies, session = "s_old_r", pairing = "p_old_r")
      stage.set("silent_reopen")
      val reopenFuture = pool.submit(Callable {
        GatewayTestClient.request(gw, "POST", "/app/v1/servers/${closedTarget.id}/reopen")
      })
      assertTrue("Reopen did not reach silent server", reopenLatch.await(5, TimeUnit.SECONDS))
      val tReopen0 = System.nanoTime()
      val forgetReopenResp = GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${closedTarget.id}")
      val forgetReopenMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - tReopen0)
      println("METRIC forget_stuck_reopen_ms=$forgetReopenMs")
      assertEquals(204, forgetReopenResp.code)
      assertNull(TargetStore(context).findById(closedTarget.id))
      assertTrue("Expected forget of stuck reopen < 1000ms, took ${forgetReopenMs}ms", forgetReopenMs < 1_000L)
      assertEquals(404, reopenFuture.get(3, TimeUnit.SECONDS).code)

      // 2. Same check for an in-flight `add` on the same origin: forget on an existing target MUST NOT abort `add`!
      val target2 = requireNotNull(targetStore.upsertServer(srv.target("SilentSrv2", id = "id-silent-2")))
      srv.seedCookies(cookies, session = "s_old2", pairing = "p_old2")
      stage.set("slow_add")
      val addFuture = pool.submit(Callable {
        GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("Repaired", token = "tok_keep_add_123456")).toString(),
        )
      })
      assertTrue("Add did not reach server", addEntered.await(5, TimeUnit.SECONDS))

      val forget2Future = pool.submit(Callable {
        GatewayTestClient.request(gw, "DELETE", "/app/v1/servers/${target2.id}")
      })
      // Give forget2 time to queue behind add's origin lock; add MUST still be alive and NOT aborted!
      Thread.sleep(150)
      assertFalse("forget must NOT abort an in-flight add on the same origin", addFuture.isDone)
      releaseAdd.countDown()

      val addResp = addFuture.get(5, TimeUnit.SECONDS)
      assertEquals(200, addResp.code)
      assertTrue("In-flight add must succeed", JSONObject(addResp.body).getBoolean("ok"))
      assertEquals(204, forget2Future.get(5, TimeUnit.SECONDS).code)
    } finally {
      releaseSilentAttach.countDown()
      releaseAdd.countDown()
      pool.shutdownNow()
      gw.close()
      srv.close()
    }
  }

  /**
   * Spec §3.x (1, 2, 3) & Extension 1 addendum:
   * - Entry document CSP restricts scripts to `https://<authority>/console/`, blocks `frame-src`/`form-action`.
   * - Relayed HTTP responses carry independent `Content-Security-Policy: sandbox` (even when upstream sends its own CSP)
   *   and a single `X-Content-Type-Options: nosniff`.
   * - `/s/` and `/app/v1/` refuse `Sec-Fetch-Mode: navigate` or `Sec-Fetch-Dest` in `{document, iframe, frame, embed, object}`
   *   with `403` + `X-Fleet-Gateway-Error: navigation_refused` before touching any remote server or control state.
   * - Normal flows (`Sec-Fetch-Mode: websocket`, `cors`+`empty` fetch/EventSource, `no-cors`+`image`, and `/console/` navigate)
   *   pass through cleanly; requests without `Sec-Fetch-*` headers pass the gate while remaining defended by entry CSP + relay sandbox.
   */
  @Test
  fun enforcesRelayOriginIsolationCspSandboxNosniffAndFetchMetadataGate() {
    val upstreamHits = AtomicInteger(0)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      upstreamHits.incrementAndGet()
      when {
        req.isWebSocketUpgrade -> {
          val key = req.headers.first("Sec-WebSocket-Key")!!
          HttpCodec.writeHead(
            out,
            "HTTP/1.1 101 Switching Protocols",
            Headers(listOf(
              Header("Upgrade", "websocket"),
              Header("Connection", "Upgrade"),
              Header("Sec-WebSocket-Accept", MockPinnedConsoleServer.wsAccept(key)),
            )),
          )
          out.flush()
        }
        req.target == "/api/v1/files/pic.png" -> {
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            "PNGDATA",
            contentType = "image/png",
            extraHeaders = listOf(
              Header("Content-Security-Policy", "default-src 'self'"),
              Header("X-Content-Type-Options", "nosniff"),
            ),
          )
        }
        req.target == "/api/v1/html-payload" -> {
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            "<html><script>alert(1)</script></html>",
            contentType = "text/html; charset=utf-8",
            extraHeaders = listOf(
              Header("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'"),
              Header("X-Content-Type-Options", "nosniff"),
            ),
          )
        }
        else -> {
          MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 200 OK", """{"ok":true}""")
        }
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("Isolated", id = "id-iso")))
    srv.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      val authority = "${gw.host}:${gw.port}"

      // 1. Entry document allows Sec-Fetch-Mode: navigate / Sec-Fetch-Dest: document and serves hardened §3.x CSP.
      val entry = GatewayTestClient.request(
        gw,
        "GET",
        "/console/",
        extraHeaders = listOf(
          Header("Accept", "text/html"),
          Header("Sec-Fetch-Mode", "navigate"),
          Header("Sec-Fetch-Dest", "document"),
        ),
      )
      assertEquals(200, entry.code)
      val entryCsp = entry.headers.first("Content-Security-Policy")!!
      assertEquals(AppGateway.entryDocumentCsp(authority), entryCsp)
      assertTrue(entryCsp.contains("script-src https://$authority/console/"))
      assertTrue(entryCsp.contains("frame-src 'none'"))
      assertTrue(entryCsp.contains("form-action 'none'"))

      // 2. Fetch-Metadata gate refuses navigate & blocked dests (docs + script/worker/style/font/manifest)
      //    on /s/ and /app/v1/ with 0 upstream hits & 0 mutations.
      val refusedCases = listOf(
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Mode", "navigate"))),
        Triple("POST", "/s/${target.id}/api/v1/status", listOf(Header("Sec-Fetch-Mode", "navigate"), Header("Sec-Fetch-Dest", "document"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Mode", "no-cors"), Header("Sec-Fetch-Dest", "iframe"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "frame"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "embed"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "object"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "script"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "worker"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "sharedworker"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "serviceworker"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "style"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "font"))),
        Triple("GET", "/s/${target.id}/api/v1/html-payload", listOf(Header("Sec-Fetch-Dest", "manifest"))),
        Triple("POST", "/app/v1/servers", listOf(Header("Sec-Fetch-Mode", "navigate"), Header("Sec-Fetch-Dest", "document"))),
        Triple("DELETE", "/app/v1/servers/${target.id}", listOf(Header("Sec-Fetch-Mode", "navigate"))),
        Triple("GET", "/app/v1/events", listOf(Header("Sec-Fetch-Dest", "iframe"))),
        Triple("GET", "/app/v1/events", listOf(Header("Sec-Fetch-Dest", "script"))),
        Triple("GET", "/app/v1/events", listOf(Header("Sec-Fetch-Dest", "serviceworker"))),
      )
      for ((method, path, hdrs) in refusedCases) {
        val resp = GatewayTestClient.request(gw, method, path, body = if (method == "POST") "{}" else null, extraHeaders = hdrs)
        assertEquals("Expected 403 for $method $path $hdrs", 403, resp.code)
        assertEquals("navigation_refused", resp.headers.first("X-Fleet-Gateway-Error"))
        assertEquals(listOf("sandbox"), resp.headers.values("Content-Security-Policy"))
        assertEquals(listOf("nosniff"), resp.headers.values("X-Content-Type-Options"))
      }
      assertEquals("Refused navigation/document requests must never reach upstream", 0, upstreamHits.get())
      assertNotNull("Refused DELETE /app/v1/servers/<id> must not delete target", targetStore.findById(target.id))

      // Gateway-generated error responses (e.g. 404 unknown_server, 404 plain) also carry sandbox CSP + nosniff.
      val missingTarget = GatewayTestClient.request(gw, "GET", "/s/missing-id/api/v1/status")
      assertEquals(404, missingTarget.code)
      assertEquals("unknown_server", missingTarget.headers.first("X-Fleet-Gateway-Error"))
      assertEquals(listOf("sandbox"), missingTarget.headers.values("Content-Security-Policy"))
      assertEquals(listOf("nosniff"), missingTarget.headers.values("X-Content-Type-Options"))
      val plainNotFound = GatewayTestClient.request(gw, "GET", "/not-a-route")
      assertEquals(404, plainNotFound.code)
      assertEquals(listOf("sandbox"), plainNotFound.headers.values("Content-Security-Policy"))
      assertEquals(listOf("nosniff"), plainNotFound.headers.values("X-Content-Type-Options"))

      // 3. Normal traffic passes: fetch (cors + empty), img (no-cors + image), EventSource (/app/v1/events cors + empty), WebSocket (websocket).
      val fetchResp = GatewayTestClient.request(
        gw,
        "GET",
        "/s/${target.id}/api/v1/status",
        extraHeaders = listOf(Header("Sec-Fetch-Mode", "cors"), Header("Sec-Fetch-Dest", "empty")),
      )
      assertEquals(200, fetchResp.code)
      assertTrue(fetchResp.headers.values("Content-Security-Policy").contains("sandbox"))
      assertEquals(listOf("nosniff"), fetchResp.headers.values("X-Content-Type-Options"))

      val imgResp = GatewayTestClient.request(
        gw,
        "GET",
        "/s/${target.id}/api/v1/files/pic.png",
        extraHeaders = listOf(Header("Sec-Fetch-Mode", "no-cors"), Header("Sec-Fetch-Dest", "image")),
      )
      assertEquals(200, imgResp.code)
      assertEquals("PNGDATA", imgResp.body)
      assertEquals(2, imgResp.headers.values("Content-Security-Policy").size)
      assertTrue(imgResp.headers.values("Content-Security-Policy").contains("sandbox"))
      assertEquals(listOf("nosniff"), imgResp.headers.values("X-Content-Type-Options"))

      // EventSource on /app/v1/events with Sec-Fetch-Mode: cors + Sec-Fetch-Dest: empty succeeds (200 text/event-stream).
      val sseSocket = GatewayTestClient.openSocket(gw)
      try {
        sseSocket.soTimeout = 3_000
        val sseReq = "GET /app/v1/events HTTP/1.1\r\n" +
          "Host: $authority\r\n" +
          "Cookie: ${AppGateway.COOKIE_NAME}=${gw.secret}\r\n" +
          "Accept: text/event-stream\r\n" +
          "Sec-Fetch-Mode: cors\r\n" +
          "Sec-Fetch-Dest: empty\r\n\r\n"
        sseSocket.outputStream.write(sseReq.toByteArray(Charsets.ISO_8859_1))
        sseSocket.outputStream.flush()
        val sseResp = HttpCodec.readResponse(java.io.BufferedInputStream(sseSocket.inputStream), "GET")
        assertEquals(200, sseResp.code)
        assertTrue(sseResp.isEventStream)
      } finally {
        try { sseSocket.close() } catch (_: Exception) { }
      }

      // WebSocket upgrade with Sec-Fetch-Mode: websocket passes the gate and completes 101.
      val wsSocket = GatewayTestClient.openSocket(gw)
      try {
        wsSocket.soTimeout = 3_000
        val wsReq = "GET /s/${target.id}/api/v1/terminal/ws?ticket=ok HTTP/1.1\r\n" +
          "Host: $authority\r\n" +
          "Cookie: ${AppGateway.COOKIE_NAME}=${gw.secret}\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n" +
          "Sec-Fetch-Mode: websocket\r\n" +
          "Sec-Fetch-Dest: empty\r\n\r\n"
        wsSocket.outputStream.write(wsReq.toByteArray(Charsets.ISO_8859_1))
        wsSocket.outputStream.flush()
        val wsResp = HttpCodec.readResponse(java.io.BufferedInputStream(wsSocket.inputStream), "GET")
        assertEquals(101, wsResp.code)
      } finally {
        try { wsSocket.close() } catch (_: Exception) { }
      }

      // 4. Requests without Sec-Fetch-* headers pass the gate while remaining defended by BOTH CSP layers
      //    (entry CSP blocks framing/forms/non-/console/ scripts AND relayed response enforces sandbox + nosniff).
      val noFetchMetaResp = GatewayTestClient.request(gw, "GET", "/s/${target.id}/api/v1/html-payload")
      assertEquals(200, noFetchMetaResp.code)
      val noMetaCsps = noFetchMetaResp.headers.values("Content-Security-Policy")
      assertTrue("Even without Sec-Fetch-* headers, relayed HTML must carry literal sandbox CSP", noMetaCsps.contains("sandbox"))
      assertTrue("Upstream CSP remains rewritten alongside sandbox", noMetaCsps.any { it.contains("connect-src 'self' https://$authority") })
      assertEquals(listOf("nosniff"), noFetchMetaResp.headers.values("X-Content-Type-Options"))
      assertTrue(entryCsp.contains("frame-src 'none'") && entryCsp.contains("form-action 'none'"))
    } finally {
      gw.close()
      srv.close()
    }
  }
}
