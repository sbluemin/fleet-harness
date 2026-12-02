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
    targetStore = TargetStore(context)
    storageFile = File(Files.createTempDirectory("fleet-gw-test").toFile().apply { deleteOnExit() }, DeviceStorageStore.FILE_NAME)
    deviceStorage = DeviceStorageStore(storageFile)
    remote = RemoteConnection(cookies)
    logs.clear()
  }

  @After
  fun tearDown() {
    cookieThread.quitSafely()
  }

  private fun newGateway(
    quota: RelayQuota = RelayQuota(),
    onScanReq: (String) -> Unit = {},
    onScanReady: (String) -> Unit = {},
  ): AppGateway = AppGateway(
    assets = assets,
    targetStore = targetStore,
    deviceStorage = deviceStorage,
    remote = remote,
    cookies = cookies,
    deviceNameProvider = { "Test Android" },
    onScanRequested = onScanReq,
    onScanReady = onScanReady,
    relayQuota = quota,
    identityFactory = GatewayTestClient::macSafeLoopbackIdentity,
    logSink = { logs.add(it) },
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
      assertTrue(html.headers.first("Content-Security-Policy")!!.contains("connect-src 'self' https://${gw.host}:${gw.port} wss://${gw.host}:${gw.port}"))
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
      assertEquals("monitoring", addJson.getString("access"))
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
      // add with 204 join -> access MUST be JSON null (never "full")
      val addResp = GatewayTestClient.request(gw, "POST", "/app/v1/servers", body = JSONObject().put("accessLink", srv.accessLink("LegacyCanary")).toString())
      assertEquals(200, addResp.code)
      val addJson = JSONObject(addResp.body)
      assertTrue(addJson.getBoolean("ok"))
      assertTrue("204 join add must expose access:null", addJson.has("access") && addJson.isNull("access"))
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
      // 1. attach 401 WITH server reason -> carries serverReason
      val attWithReason = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/attach")
      assertEquals(200, attWithReason.code)
      val attJson1 = JSONObject(attWithReason.body)
      assertEquals(false, attJson1.getBoolean("ok"))
      assertEquals("unauthorized", attJson1.getString("reason"))
      assertEquals("owner_ended", attJson1.getString("serverReason"))

      // 2. attach 401 WITHOUT server reason -> serverReason omitted
      attach401Body.set("""{"error":"unauthorized"}""")
      val attNoReason = GatewayTestClient.request(gw, "POST", "/app/v1/servers/${t1.id}/attach")
      val attJson2 = JSONObject(attNoReason.body)
      assertEquals("unauthorized", attJson2.getString("reason"))
      assertFalse(attJson2.has("serverReason"))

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
}
