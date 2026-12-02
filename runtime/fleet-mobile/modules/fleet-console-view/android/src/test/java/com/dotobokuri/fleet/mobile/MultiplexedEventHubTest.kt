package com.dotobokuri.fleet.mobile

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLSocket

@RunWith(RobolectricTestRunner::class)
class MultiplexedEventHubTest {
  private val context: Context = RuntimeEnvironment.getApplication()
  private lateinit var cookieThread: HandlerThread
  private lateinit var cookies: FleetCookieStore
  private lateinit var cookieLedger: OriginCookieLedger
  private lateinit var targetStore: TargetStore
  private lateinit var deviceStorage: DeviceStorageStore
  private lateinit var remote: RemoteConnection
  private val logs = CopyOnWriteArrayList<String>()

  private val assets = ConsoleAssets.fromMemory(
    mapOf("index.html" to ("text/html; charset=utf-8" to "<!doctype html><html></html>".toByteArray())),
  )

  @Before
  fun setUp() {
    context.getSharedPreferences("fleet-mobile-target", Context.MODE_PRIVATE).edit().clear().commit()
    cookieThread = HandlerThread("sse-cookie-test").apply { start() }
    cookies = FleetCookieStore(HostKeyedCookieManager(), Handler(cookieThread.looper))
    cookieLedger = OriginCookieLedger(cookies)
    targetStore = TargetStore(context)
    val file = File(Files.createTempDirectory("fleet-sse-test").toFile().apply { deleteOnExit() }, DeviceStorageStore.FILE_NAME)
    deviceStorage = DeviceStorageStore(file)
    remote = RemoteConnection(cookies, cookieLedger)
    logs.clear()
  }

  @After
  fun tearDown() {
    cookieThread.quitSafely()
  }

  private fun newGateway(
    quota: RelayQuota = RelayQuota(),
    keepaliveIntervalMs: Long = 60_000L,
  ): AppGateway = AppGateway(
    assets = assets,
    targetStore = targetStore,
    deviceStorage = deviceStorage,
    remote = remote,
    cookies = cookies,
    deviceNameProvider = { "Test Android" },
    relayQuota = quota,
    keepaliveIntervalMs = keepaliveIntervalMs,
    identityFactory = GatewayTestClient::macSafeLoopbackIdentity,
    logSink = { logs.add(it) },
    cookieLedger = cookieLedger,
  )

  private data class SseFrame(val event: String, val data: JSONObject, val receivedNs: Long)

  private class DownstreamClient(val gw: AppGateway) : AutoCloseable {
    val socket: SSLSocket = GatewayTestClient.openSocket(gw).apply { soTimeout = 0 }
    val events = LinkedBlockingQueue<SseFrame>()
    val streamId: String
    private val readerThread: Thread

    init {
      val out = BufferedOutputStream(socket.outputStream)
      HttpCodec.writeHead(
        out,
        "GET /app/v1/events HTTP/1.1",
        Headers(listOf(
          Header("Host", "${gw.host}:${gw.port}"),
          Header("Cookie", "${AppGateway.COOKIE_NAME}=${gw.secret}"),
          Header("Accept", "text/event-stream"),
        )),
      )
      out.flush()
      val input = BufferedInputStream(socket.inputStream)
      val resp = HttpCodec.readResponse(input, "GET")
      assertEquals(200, resp.code)

      readerThread = Thread {
        try {
          MultiplexedEventHub.readSseEvents(input) { event, data, _ ->
            events.put(SseFrame(event, JSONObject(data), System.nanoTime()))
          }
        } catch (_: Exception) {
        }
      }.apply { isDaemon = true; start() }

      val hello = pollEvent("hello", 5_000)
      streamId = hello.data.getString("stream")
    }

    fun openChannel(serverId: String, path: String): GatewayTestClient.RawResponse =
      GatewayTestClient.request(
        gw,
        "POST",
        "/app/v1/events/$streamId/channels",
        body = JSONObject().put("server", serverId).put("path", path).toString(),
      )

    fun closeChannel(channelId: String): GatewayTestClient.RawResponse =
      GatewayTestClient.request(gw, "DELETE", "/app/v1/events/$streamId/channels/$channelId")

    fun pollEvent(expectedEvent: String, timeoutMs: Long, predicate: (SseFrame) -> Boolean = { true }): SseFrame {
      val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
      while (true) {
        val leftMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
        assertTrue("Timed out waiting for SSE event '$expectedEvent'", leftMs > 0)
        val frame = events.poll(leftMs, TimeUnit.MILLISECONDS)
        assertTrue("Timed out waiting for SSE event '$expectedEvent'", frame != null)
        if (frame!!.event == expectedEvent && predicate(frame)) return frame
      }
    }

    override fun close() {
      try { socket.close() } catch (_: Exception) { }
      readerThread.interrupt()
    }
  }

  /**
   * Spec v1.1 §3 "한 서버가 다른 서버를 막지 않는다" — Test 1: Slow response headers.
   * Server 1 delays its HTTP response headers by 1,500ms; Server 2 streams immediately.
   */
  @Test
  fun slowResponseHeadersOnServer1DoNotDelayServer2Events() {
    val slowHeaderRelease = CountDownLatch(1)
    val slowEntered = CountDownLatch(1)
    val slowServer = MockPinnedConsoleServer { _, _, out, _ ->
      slowEntered.countDown()
      slowHeaderRelease.await(2_000, TimeUnit.MILLISECONDS)
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.write("event: slow\ndata: finally\n\n".toByteArray())
      out.flush()
    }
    val fastServer = MockPinnedConsoleServer { _, _, out, _ ->
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.flush()
      for (i in 1..3) {
        out.write("event: tick\nid: f$i\ndata: fast-$i\n\n".toByteArray())
        out.flush()
      }
    }

    val tSlow = requireNotNull(targetStore.upsertServer(slowServer.target("SlowHdr", id = "id-slow-hdr")))
    val tFast = requireNotNull(targetStore.upsertServer(fastServer.target("FastA", id = "id-fast-a")))
    slowServer.seedCookies(cookies)
    fastServer.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      DownstreamClient(gw).use { ds ->
        val chSlow = JSONObject(ds.openChannel(tSlow.id, "/api/v1/events/slow").body).getString("channel")
        assertTrue(slowEntered.await(3, TimeUnit.SECONDS))

        val t0 = System.nanoTime()
        val chFast = JSONObject(ds.openChannel(tFast.id, "/api/v1/events/fast").body).getString("channel")
        val ev1 = ds.pollEvent("e", 3_000) { it.data.getString("c") == chFast && it.data.getString("d") == "fast-1" }
        val ev3 = ds.pollEvent("e", 3_000) { it.data.getString("c") == chFast && it.data.getString("d") == "fast-3" }
        val elapsedFirstMs = TimeUnit.NANOSECONDS.toMillis(ev1.receivedNs - t0)
        val elapsedThirdMs = TimeUnit.NANOSECONDS.toMillis(ev3.receivedNs - t0)
        println("METRIC slow_header_isolation: fast_first_ms=$elapsedFirstMs fast_third_ms=$elapsedThirdMs slow_delay_ms=2000 chSlow=$chSlow")

        // Server 2's events MUST arrive well before Server 1's 2,000ms header delay finishes!
        assertTrue("Expected fast channel to arrive far under 1000ms, got ${elapsedThirdMs}ms", elapsedThirdMs < 1_000L)
        assertEquals("tick", ev1.data.getString("e"))
        assertEquals("f1", ev1.data.getString("i"))
        // Verify Origin sent to upstream SSE server matched server origin!
        assertEquals(fastServer.origin, fastServer.observedOrigins.last())

        slowHeaderRelease.countDown()
      }
    } finally {
      slowHeaderRelease.countDown()
      gw.close()
      slowServer.close()
      fastServer.close()
    }
  }

  /**
   * Spec v1.1 §3 "한 서버가 다른 서버를 막지 않는다" — Test 2: Mid-event stall.
   * Server 1 sends a partial SSE frame (`event: partial\ndata: half` with NO blank line) and stalls indefinitely;
   * Server 2 emits events and MUST arrive promptly without waiting or interleaving lines.
   */
  @Test
  fun midEventStallOnServer1DoesNotDelayOrCorruptServer2Events() {
    val stallHold = CountDownLatch(1)
    val stallSentPartial = CountDownLatch(1)
    val stalledServer = MockPinnedConsoleServer { _, _, out, _ ->
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.write("event: partial\ndata: half-written-no-terminator".toByteArray())
      out.flush()
      stallSentPartial.countDown()
      stallHold.await(10, TimeUnit.SECONDS)
    }
    val fastServer = MockPinnedConsoleServer { _, _, out, _ ->
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.flush()
      for (i in 1..5) {
        out.write("event: msg\ndata: line1-$i\ndata: line2-$i\n\n".toByteArray())
        out.flush()
      }
    }

    val tStall = requireNotNull(targetStore.upsertServer(stalledServer.target("StallMid", id = "id-stall-mid")))
    val tFast = requireNotNull(targetStore.upsertServer(fastServer.target("FastB", id = "id-fast-b")))
    stalledServer.seedCookies(cookies)
    fastServer.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      DownstreamClient(gw).use { ds ->
        val chStall = JSONObject(ds.openChannel(tStall.id, "/api/v1/events/stall").body).getString("channel")
        assertTrue(stallSentPartial.await(3, TimeUnit.SECONDS))
        ds.pollEvent("o", 3_000) { it.data.getString("c") == chStall }

        val t0 = System.nanoTime()
        val chFast = JSONObject(ds.openChannel(tFast.id, "/api/v1/events/fast").body).getString("channel")
        val ev5 = ds.pollEvent("e", 3_000) { it.data.getString("c") == chFast && it.data.getString("d") == "line1-5\nline2-5" }
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(ev5.receivedNs - t0)
        println("METRIC mid_event_stall_isolation: fast_5_multiline_events_ms=$elapsedMs chStall=$chStall")
        assertTrue("Expected fast server events under 1000ms while peer stalled mid-event, got ${elapsedMs}ms", elapsedMs < 1_000L)

        // Closing only the stalled channel tears down its upstream socket promptly
        assertEquals(204, ds.closeChannel(chStall).code)
      }
    } finally {
      stallHold.countDown()
      gw.close()
      stalledServer.close()
      fastServer.close()
    }
  }

  /**
   * Spec v1.1 §3: Closing the downstream `GET /app/v1/events` stream MUST immediately close
   * all upstream channel sockets (no leaked reader sockets as observed in early iOS spike).
   */
  @Test
  fun closingDownstreamStreamImmediatelyClosesUpstreamChannelSockets() {
    val upstream1Closed = CountDownLatch(1)
    val upstream2Closed = CountDownLatch(1)
    val upstream1Ready = CountDownLatch(1)
    val upstream2Ready = CountDownLatch(1)

    fun holdingServer(ready: CountDownLatch, closed: CountDownLatch) = MockPinnedConsoleServer { _, input, out, _ ->
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.write(":connected\n\n".toByteArray())
      out.flush()
      ready.countDown()
      try {
        // Block reading client EOF/close on the upstream TLS socket
        val buf = ByteArray(16)
        while (input.read(buf) >= 0) { }
      } finally {
        closed.countDown()
      }
    }

    val srv1 = holdingServer(upstream1Ready, upstream1Closed)
    val srv2 = holdingServer(upstream2Ready, upstream2Closed)
    val t1 = requireNotNull(targetStore.upsertServer(srv1.target("Hold1", id = "id-hold1")))
    val t2 = requireNotNull(targetStore.upsertServer(srv2.target("Hold2", id = "id-hold2")))
    srv1.seedCookies(cookies)
    srv2.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      val ds = DownstreamClient(gw)
      val c1 = JSONObject(ds.openChannel(t1.id, "/api/v1/events/one").body).getString("channel")
      val c2 = JSONObject(ds.openChannel(t2.id, "/api/v1/events/two").body).getString("channel")
      assertTrue(upstream1Ready.await(3, TimeUnit.SECONDS))
      assertTrue(upstream2Ready.await(3, TimeUnit.SECONDS))
      assertEquals(2, gw.eventHub.activeChannelCount())

      // Close downstream EventSource socket -> both upstream sockets MUST close immediately!
      val closeT0 = System.nanoTime()
      ds.close()
      assertTrue("Upstream 1 socket must close promptly", upstream1Closed.await(2, TimeUnit.SECONDS))
      assertTrue("Upstream 2 socket must close promptly", upstream2Closed.await(2, TimeUnit.SECONDS))
      val teardownMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - closeT0)
      println("METRIC downstream_disconnect_teardown: teardown_ms=$teardownMs channels=$c1,$c2")
      assertTrue("Expected teardown < 1000ms, got ${teardownMs}ms", teardownMs < 1_000L)

      // Verify device logs include `gw ch <id> open 200` and `gw ch <id> end 200`
      Thread.sleep(100)
      assertEquals(0, gw.eventHub.activeChannelCount())
      assertTrue(logs.any { it == "gw ch ${t1.id} open 200" })
      assertTrue(logs.any { it == "gw ch ${t1.id} end 200" })
      assertTrue(logs.any { it == "gw ch ${t2.id} open 200" })
      assertTrue(logs.any { it == "gw ch ${t2.id} end 200" })
    } finally {
      gw.close()
      srv1.close()
      srv2.close()
    }
  }

  @Test
  fun channel401ReclaimedSetsClosedAndBlocksSubsequentChannels() {
    val srv = MockPinnedConsoleServer { _, _, out, _ ->
      MockPinnedConsoleServer.writeHttp(out, "HTTP/1.1 401 Unauthorized", """{"error":"unauthorized","reason":"reclaimed"}""")
    }
    val t = requireNotNull(targetStore.upsertServer(srv.target("ReclaimCh", id = "id-reclaim-ch")))
    srv.seedCookies(cookies)

    val gw = newGateway()
    gw.start()
    try {
      DownstreamClient(gw).use { ds ->
        val ch = JSONObject(ds.openChannel(t.id, "/api/v1/events/stream").body).getString("channel")
        val endFrame = ds.pollEvent("x", 3_000) { it.data.getString("c") == ch }
        assertEquals(401, endFrame.data.getInt("status"))
        assertEquals("reclaimed", endFrame.data.getString("reason"))
        assertEquals(true, TargetStore(context).findById(t.id)?.closed)

        // Subsequent channel open for that target is rejected with 403 closed WITHOUT touching the server!
        val hitsBefore = srv.hits.get()
        val rejected = ds.openChannel(t.id, "/api/v1/events/stream2")
        assertEquals(403, rejected.code)
        assertEquals("closed", rejected.headers.first("X-Fleet-Gateway-Error"))
        // Percent-encoded traversal/separator bytes, whitespace/control chars, and /api/v1/join are rejected with 404 before reaching target/server!
        assertEquals(404, ds.openChannel(t.id, "/api/v1/%2e%2e/console/").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/%2E%2E%2Fconsole").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/x%5c..%5cy").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/events HTTP/1.1").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/events\tbad").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/join").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/join/?x=1").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/./join").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/x/./y").code)
        assertEquals(404, ds.openChannel(t.id, "/api/v1/x#y").code)
        assertEquals(hitsBefore, srv.hits.get())
        assertTrue(logs.any { it == "gw ch ${t.id} open 403 closed" })
      }
    } finally {
      gw.close()
      srv.close()
    }
  }

  @Test
  fun slowEventChannelStaleSetCookieDoesNotOverwriteNewerRepairingCookies() {
    val channelEntered = CountDownLatch(1)
    val releaseChannel = CountDownLatch(1)
    val srv = MockPinnedConsoleServer { req, _, out, _ ->
      val port = req.headers.first("Host")!!.substringAfterLast(':')
      when {
        req.target.startsWith("/api/v1/join") -> {
          MockPinnedConsoleServer.writeHttp(
            out,
            "HTTP/1.1 200 OK",
            """{"access":"full"}""",
            extraHeaders = listOf(
              Header("Set-Cookie", "fleet_console_session_$port=s_repaired; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=p_repaired; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"),
            ),
          )
        }
        else -> {
          channelEntered.countDown()
          releaseChannel.await(5, TimeUnit.SECONDS)
          HttpCodec.writeHead(
            out,
            "HTTP/1.1 200 OK",
            Headers(listOf(
              Header("Content-Type", "text/event-stream"),
              Header("Connection", "close"),
              Header("Set-Cookie", "fleet_console_session_$port=s_stale_sse; HttpOnly; Secure; SameSite=Strict; Path=/"),
              Header("Set-Cookie", "fleet_console_pairing_$port=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/"),
            )),
          )
          out.write("event: ping\ndata: {\"ok\":true}\n\n".toByteArray(Charsets.UTF_8))
          out.flush()
        }
      }
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("SseGen", id = "id-sse-gen")))
    srv.seedCookies(cookies, session = "s_v1", pairing = "p_v1")

    val gw = newGateway()
    gw.start()
    try {
      DownstreamClient(gw).use { ds ->
        val openResp = ds.openChannel(target.id, "/api/v1/events/slow")
        assertEquals(200, openResp.code)
        val ch = JSONObject(openResp.body).getString("channel")
        assertTrue(channelEntered.await(5, TimeUnit.SECONDS))

        // While SSE channel response headers are delayed, re-pair succeeds and bumps cookie generation.
        val repairResp = GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/servers",
          body = JSONObject().put("accessLink", srv.accessLink("SseGen", token = "tok_repair_sse_12345")).toString(),
        )
        assertEquals(200, repairResp.code)
        assertTrue(JSONObject(repairResp.body).getBoolean("ok"))

        // Release slow SSE channel carrying stale overwrite + pairing deletion Set-Cookie headers.
        releaseChannel.countDown()
        val opened = ds.pollEvent("o", 5_000) { it.data.getString("c") == ch }
        assertEquals(ch, opened.data.getString("c"))
        val ev = ds.pollEvent("e", 5_000) { it.data.getString("c") == ch }
        assertEquals("ping", ev.data.getString("e"))

        val finalCookies = cookies.readRemote(srv.origin, srv.port).orEmpty()
        assertTrue("Expected newer session cookie preserved, got: $finalCookies", finalCookies.contains("fleet_console_session_${srv.port}=s_repaired"))
        assertTrue("Expected newer pairing cookie preserved, got: $finalCookies", finalCookies.contains("fleet_console_pairing_${srv.port}=p_repaired"))
        assertFalse("Stale SSE Set-Cookie must be discarded, got: $finalCookies", finalCookies.contains("s_stale_sse"))
      }
    } finally {
      releaseChannel.countDown()
      gw.close()
      srv.close()
    }
  }

  /**
   * Mission 4 나 & Spec §4.3:
   * (a) Upstream named `event: heartbeat` + `data: {}` arrives on downstream as channel `e` frame (`e:"heartbeat", d:"{}"`).
   * (b) Hub `:keepalive` comment arrives on wire and emits ZERO `e` channel frames.
   * (c) `DELETE /app/v1/events/<stream>/channels/<ch>` is idempotent 204 when stream exists, 404 when stream is unknown.
   */
  @Test
  fun upstreamHeartbeatForwardsAsChannelEventWhileHubKeepaliveEmitsNoChannelFrameAndDeleteIsIdempotent() {
    val sendHeartbeat = CountDownLatch(1)
    val holdUpstream = CountDownLatch(1)
    val srv = MockPinnedConsoleServer { _, _, out, _ ->
      HttpCodec.writeHead(
        out,
        "HTTP/1.1 200 OK",
        Headers(listOf(Header("Content-Type", "text/event-stream"), Header("Connection", "close"))),
      )
      out.flush()
      if (sendHeartbeat.await(5, TimeUnit.SECONDS)) {
        out.write("event: heartbeat\ndata: {}\n\n".toByteArray(Charsets.UTF_8))
        out.flush()
      }
      holdUpstream.await(5, TimeUnit.SECONDS)
    }

    val target = requireNotNull(targetStore.upsertServer(srv.target("Heartbeat", id = "id-hb")))
    srv.seedCookies(cookies)

    val gw = newGateway(keepaliveIntervalMs = 60L)
    gw.start()
    try {
      // Open raw downstream stream so we can inspect BOTH `:keepalive` comments AND parsed `e` frames.
      val sock = GatewayTestClient.openSocket(gw).apply { soTimeout = 0 }
      val rawComments = CopyOnWriteArrayList<String>()
      val parsedEvents = LinkedBlockingQueue<SseFrame>()
      val reader = Thread {
        try {
          val br = sock.inputStream.bufferedReader(Charsets.UTF_8)
          // Skip HTTP response headers until blank line
          while (true) {
            val headerLine = br.readLine() ?: return@Thread
            if (headerLine.isEmpty()) break
          }
          var evName = ""
          val dataLines = mutableListOf<String>()
          while (true) {
            val line = br.readLine() ?: break
            when {
              line.isEmpty() -> {
                if (dataLines.isNotEmpty()) {
                  parsedEvents.put(SseFrame(evName.ifEmpty { "message" }, JSONObject(dataLines.joinToString("\n")), System.nanoTime()))
                }
                evName = ""
                dataLines.clear()
              }
              line.startsWith(":") -> rawComments.add(line)
              line.startsWith("event:") -> evName = line.removePrefix("event:").trimStart()
              line.startsWith("data:") -> dataLines.add(line.removePrefix("data:").trimStart())
            }
          }
        } catch (_: Exception) {
        }
      }.apply { isDaemon = true; start() }

      try {
        val out = BufferedOutputStream(sock.outputStream)
        HttpCodec.writeHead(
          out,
          "GET /app/v1/events HTTP/1.1",
          Headers(listOf(
            Header("Host", "${gw.host}:${gw.port}"),
            Header("Cookie", "${AppGateway.COOKIE_NAME}=${gw.secret}"),
            Header("Accept", "text/event-stream"),
          )),
        )
        out.flush()

        val hello = parsedEvents.poll(5, TimeUnit.SECONDS)!!
        assertEquals("hello", hello.event)
        val streamId = hello.data.getString("stream")

        val openResp = GatewayTestClient.request(
          gw,
          "POST",
          "/app/v1/events/$streamId/channels",
          body = JSONObject().put("server", target.id).put("path", "/api/v1/events/hb").toString(),
        )
        assertEquals(200, openResp.code)
        val ch = JSONObject(openResp.body).getString("channel")

        val opened = parsedEvents.poll(5, TimeUnit.SECONDS)!!
        assertEquals("o", opened.event)
        assertEquals(ch, opened.data.getString("c"))

        // Wait for at least two `:keepalive` comments while upstream is quiet -> ZERO channel `e` events emitted!
        val keepaliveDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        while (rawComments.count { it == ":keepalive" } < 2 && System.nanoTime() < keepaliveDeadline) {
          Thread.sleep(20)
        }
        assertTrue("Expected hub :keepalive comments, got: $rawComments", rawComments.count { it == ":keepalive" } >= 2)
        assertTrue("Hub :keepalive must not emit any channel e event, saw: $parsedEvents", parsedEvents.isEmpty())

        // Now upstream emits named `event: heartbeat` + `data: {}` -> MUST arrive as `e` with e="heartbeat", d="{}"!
        sendHeartbeat.countDown()
        val hb = parsedEvents.poll(5, TimeUnit.SECONDS)!!
        assertEquals("e", hb.event)
        assertEquals(ch, hb.data.getString("c"))
        assertEquals("heartbeat", hb.data.getString("e"))
        assertEquals("{}", hb.data.getString("d"))

        // Idempotent DELETE on an already-closed channel returns 204; unknown stream returns 404.
        assertEquals(204, GatewayTestClient.request(gw, "DELETE", "/app/v1/events/$streamId/channels/$ch").code)
        assertEquals(204, GatewayTestClient.request(gw, "DELETE", "/app/v1/events/$streamId/channels/$ch").code)
        assertEquals(404, GatewayTestClient.request(gw, "DELETE", "/app/v1/events/nonexistent-stream/channels/$ch").code)
      } finally {
        try { sock.close() } catch (_: Exception) { }
        reader.interrupt()
      }
    } finally {
      sendHeartbeat.countDown()
      holdUpstream.countDown()
      gw.close()
      srv.close()
    }
  }
}
