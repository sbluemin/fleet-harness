package com.dotobokuri.fleet.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class GatewayPolicyTest {
  @Test fun requiresExactHostAndGatewayCookie() {
    val request = HttpCodec.readRequest(ByteArrayInputStream(
      "GET /console/ HTTP/1.1\r\nHost: 127.0.0.1:4312\r\nCookie: a=b; fleet_mobile_gateway=secret\r\n\r\n"
        .toByteArray(),
    ))
    assertEquals("127.0.0.1:4312", request.host)
    assertTrue(request.hasCookie("fleet_mobile_gateway", "secret"))
    assertFalse(request.hasCookie("fleet_mobile_gateway", "other"))
  }

  @Test fun rejectsConflictingFraming() {
    assertThrows(IllegalArgumentException::class.java) {
      HttpCodec.readRequest(ByteArrayInputStream(
        "POST /api HTTP/1.1\r\nHost: 127.0.0.1:1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n"
          .toByteArray(),
      ))
    }
  }

  @Test fun rewritesHostOriginRefererAndRemoteCookie() {
    val rewritten = GatewayPolicy.rewriteRequestHeaders(
      Headers(listOf(
        Header("Host", "127.0.0.1:4312"),
        Header("Origin", "https://127.0.0.1:4312"),
        Header("Referer", "https://127.0.0.1:4312/console/"),
        Header("Cookie", "fleet_mobile_gateway=secret"),
        Header("Connection", "keep-alive"),
      )),
      "https://127.0.0.1:4312",
      "https://fleet.example:7443",
      "fleet.example:7443",
      "fleet_pairing=remote",
      false,
    )
    assertEquals("fleet.example:7443", rewritten.first("Host"))
    assertEquals("https://fleet.example:7443", rewritten.first("Origin"))
    assertEquals("https://fleet.example:7443/console/", rewritten.first("Referer"))
    assertEquals("fleet_pairing=remote", rewritten.first("Cookie"))
    assertEquals(null, rewritten.first("Keep-Alive"))
  }

  @Test fun stripsSetCookieAndRewritesOnlyAllowedLocations() {
    val rewritten = GatewayPolicy.rewriteResponseHeaders(
      Headers(listOf(
        Header("Set-Cookie", "remote=secret"),
        Header("Location", "https://fleet.example:7443/console/?x=1"),
        Header("Content-Type", "text/html"),
      )),
      "https://fleet.example:7443",
      "https://127.0.0.1:4312",
      false,
    )
    assertTrue(rewritten.values("Set-Cookie").isEmpty())
    assertEquals("https://127.0.0.1:4312/console/?x=1", rewritten.first("Location"))
    assertThrows(IllegalArgumentException::class.java) {
      GatewayPolicy.rewriteLocation("https://foreign.example/", "https://fleet.example:7443", "https://127.0.0.1:4312")
    }
  }

  @Test fun streamsChunkedSseWithoutBufferingWholeBody() {
    val input = ByteArrayInputStream("4\r\ndata\r\n1\r\n\n\r\n0\r\n\r\n".toByteArray())
    val output = CountingOutputStream()
    HttpCodec.copyChunked(input, output, decode = true, flushEach = true)
    assertEquals("data\n", output.bytes.toString(Charsets.UTF_8))
    assertTrue(output.flushes >= 2)
  }

  @Test fun responseSocketPolicyBudgetsSlowHeadersAndKeepsStreamsUnlimited() {
    val upstream = Socket().apply { soTimeout = 8_000 }
    try {
      ResponseSocketPolicy.prepareForHeaders(upstream)
      assertTrue(upstream.soTimeout > 30_000)
      ResponseSocketPolicy.prepare(
        upstream,
        HttpResponse(
          "HTTP/1.1 200 OK",
          200,
          Headers(listOf(Header("Content-Length", "0"))),
          BodyKind.FIXED(0),
        ),
      )
      assertTrue(upstream.soTimeout > 0)
      ResponseSocketPolicy.prepare(
        upstream,
        HttpResponse(
          "HTTP/1.1 200 OK",
          200,
          Headers(listOf(Header("Content-Type", "text/event-stream; charset=utf-8"))),
          BodyKind.UNTIL_CLOSE,
        ),
      )
      assertEquals(0, upstream.soTimeout)
    } finally {
      upstream.close()
    }
  }

  @Test fun preservesWebSocketPathTicketAndUpgradeContract() {
    val request = HttpCodec.readRequest(ByteArrayInputStream(
      ("GET /api/v1/terminal/ws?ticket=once HTTP/1.1\r\n" +
        "Host: 127.0.0.1:4312\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
        "Sec-WebSocket-Key: abc\r\nCookie: fleet_mobile_gateway=secret\r\n\r\n").toByteArray(),
    ))
    assertEquals("/api/v1/terminal/ws?ticket=once", request.target)
    assertTrue(request.isWebSocketUpgrade)
    val rewritten = GatewayPolicy.rewriteRequestHeaders(
      request.headers,
      "https://127.0.0.1:4312",
      "https://fleet.example",
      "fleet.example",
      "remote=session",
      true,
    )
    assertEquals("Upgrade", rewritten.first("Connection"))
    assertEquals("websocket", rewritten.first("Upgrade"))
    assertEquals("abc", rewritten.first("Sec-WebSocket-Key"))
  }

  @Test fun headResponseDoesNotWaitForRepresentationBody() {
    val response = HttpCodec.readResponse(ByteArrayInputStream(
      "HTTP/1.1 200 OK\r\nContent-Length: 9000\r\n\r\n".toByteArray(),
    ), "HEAD")
    assertEquals(BodyKind.NONE, response.bodyKind)
  }

  @Test fun rewritesCspToExactLocalConnectBoundary() {
    val value = GatewayPolicy.rewriteCsp(
      "default-src 'self'; connect-src 'self' ws: wss: https://api.github.com; script-src 'self'; report-uri /csp",
      "https://127.77.23.91:43871",
    )
    assertTrue(value.contains("script-src 'self'"))
    assertTrue(value.contains("connect-src 'self' https://127.77.23.91:43871 wss://127.77.23.91:43871"))
    assertFalse(value.contains("api.github.com"))
    assertFalse(value.contains("report-uri"))
  }

  @Test fun relayedHttpResponsesAlwaysCarryIndependentSandboxCspAndSingleNosniff() {
    // 1. Upstream sends its own CSP (even attempting permissive sandbox) + duplicate X-Content-Type-Options
    val withServerHeaders = GatewayPolicy.rewriteResponseHeaders(
      Headers(listOf(
        Header("Content-Type", "text/html; charset=utf-8"),
        Header("Content-Security-Policy", "default-src 'self'; sandbox allow-scripts allow-same-origin"),
        Header("X-Content-Type-Options", "nosniff"),
        Header("X-Content-Type-Options", "nosniff"),
      )),
      "https://fleet.example:7443",
      "https://127.77.23.91:43871",
      websocket = false,
    )
    val csps = withServerHeaders.values("Content-Security-Policy")
    assertEquals(2, csps.size)
    assertTrue(csps.any { it.contains("connect-src 'self' https://127.77.23.91:43871 wss://127.77.23.91:43871") })
    assertTrue("Relayed HTTP response must carry an independent literal sandbox CSP header", csps.contains("sandbox"))
    assertEquals(listOf("nosniff"), withServerHeaders.values("X-Content-Type-Options"))

    // 2. Upstream sends neither CSP nor X-Content-Type-Options -> still gets default CSP + sandbox + single nosniff
    val withoutServerHeaders = GatewayPolicy.rewriteResponseHeaders(
      Headers(listOf(Header("Content-Type", "application/json"))),
      "https://fleet.example:7443",
      "https://127.77.23.91:43871",
      websocket = false,
    )
    val defaultCsps = withoutServerHeaders.values("Content-Security-Policy")
    assertEquals(2, defaultCsps.size)
    assertTrue(defaultCsps.contains("sandbox"))
    assertEquals(listOf("nosniff"), withoutServerHeaders.values("X-Content-Type-Options"))
  }

  @Test fun fetchMetadataGateRefusesNavigationAndEmbeddedDocDestsAndAllowsNormalRequests() {
    // Refused: Sec-Fetch-Mode: navigate and Sec-Fetch-Dest matching Desktop's blocked set
    assertTrue(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(Header("Sec-Fetch-Mode", "navigate")))))
    assertTrue(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(Header("Sec-Fetch-Mode", "NAVIGATE")))))
    for (dest in listOf(
      "document", "iframe", "frame", "embed", "object", "IFRAME",
      "script", "worker", "sharedworker", "serviceworker", "style", "font", "manifest", "SCRIPT",
    )) {
      assertTrue(
        "Sec-Fetch-Dest: $dest must be refused",
        GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(
          Header("Sec-Fetch-Mode", "no-cors"),
          Header("Sec-Fetch-Dest", dest),
        ))),
      )
    }

    // Allowed: WebSocket, EventSource/fetch (cors/same-origin + empty), img/media (no-cors + image/audio/video), absent headers
    assertFalse(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(emptyList())))
    assertFalse(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(Header("Sec-Fetch-Mode", "websocket")))))
    assertFalse(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(
      Header("Sec-Fetch-Mode", "websocket"),
      Header("Sec-Fetch-Dest", "empty"),
    ))))
    assertFalse(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(
      Header("Sec-Fetch-Mode", "cors"),
      Header("Sec-Fetch-Dest", "empty"),
    ))))
    assertFalse(GatewayPolicy.isNavigationOrEmbeddedDocumentRequest(Headers(listOf(
      Header("Sec-Fetch-Mode", "no-cors"),
      Header("Sec-Fetch-Dest", "image"),
    ))))
  }

  @Test fun cookieRollbackRestoresOldFleetCookiesAndExpiresCandidateOnlyNames() {
    val snapshot = FleetCookiePolicy.snapshot(
      "fleet_console_pairing_7443=old-pair; fleet_console_session_7443=old-session; unrelated=x",
      7443,
    )
    val headers = FleetCookiePolicy.restoreHeaders(
      snapshot,
      "fleet_console_pairing_7443=new-pair; fleet_console_session_7443=new-session; fleet_console_session_7444=candidate",
      7443,
    )
    assertFalse(headers.any { it.startsWith("fleet_console_session_7444=") })
    assertTrue(headers.any { it.startsWith("fleet_console_pairing_7443=old-pair; Max-Age=31536000") })
    assertTrue(headers.any { it.startsWith("fleet_console_session_7443=old-session; Secure") })
    assertFalse(headers.any { it.startsWith("unrelated=") })
  }

  @Test fun remoteCookiesStayWithinTheExactHostAndConsolePort() {
    val mixed = "fleet_console_session_7443=right-session; fleet_console_pairing_7443=right-pair; " +
      "fleet_console_session_7444=other-session; unrelated=x"
    assertEquals(
      "fleet_console_session_7443=right-session; fleet_console_pairing_7443=right-pair",
      FleetCookiePolicy.requestHeader(mixed, 7443),
    )

    val accepted = FleetCookiePolicy.validateSetCookieHeaders(
      listOf(
        "fleet_console_session_7443=new-session; HttpOnly; SameSite=Strict; Path=/; Secure",
        "fleet_console_pairing_7443=new-pair; Max-Age=31536000; HttpOnly; SameSite=Strict; Path=/; Secure",
      ),
      7443,
    )
    assertEquals(2, accepted.size)
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_7443=poison; Domain=.example.test; HttpOnly; SameSite=Strict; Path=/; Secure"),
        7443,
      )
    }
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_7444=other; HttpOnly; SameSite=Strict; Path=/; Secure"),
        7443,
      )
    }
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_session_7443=value; Max-Age=60; HttpOnly; SameSite=Strict; Path=/; Secure"),
        7443,
      )
    }
    assertThrows(IllegalArgumentException::class.java) {
      FleetCookiePolicy.validateSetCookieHeaders(
        listOf("fleet_console_pairing_7443=value; Max-Age; HttpOnly; SameSite=Strict; Path=/; Secure"),
        7443,
      )
    }
  }

  @Test fun localLeafMatchesOnlyExactDerAndIpSan() {
    val identity = LocalTlsIdentity.create("127.77.23.91")
    assertTrue(LocalCertificatePolicy.matches(identity.certificate, identity.certificate, "127.77.23.91"))
    assertFalse(LocalCertificatePolicy.matches(identity.certificate, identity.certificate, "127.77.23.92"))
  }

  @Test fun validatesWebSocketAcceptAndPreservesNegotiationHeaders() {
    val headers = Headers(listOf(
      Header("Connection", "Upgrade"),
      Header("Upgrade", "websocket"),
      Header("Sec-WebSocket-Accept", "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
      Header("Sec-WebSocket-Protocol", "fleet"),
      Header("Sec-WebSocket-Extensions", "permessage-deflate"),
    ))
    assertTrue(GatewayPolicy.validWebSocketAccept("dGhlIHNhbXBsZSBub25jZQ==", headers))
    val rewritten = GatewayPolicy.rewriteResponseHeaders(headers, "https://fleet.example", "https://127.77.23.91:43871", true)
    assertEquals("fleet", rewritten.first("Sec-WebSocket-Protocol"))
    assertEquals("permessage-deflate", rewritten.first("Sec-WebSocket-Extensions"))
  }

  @Test fun rawRelayDoesNotParseWebSocketFrames() {
    val bytes = byteArrayOf(0x82.toByte(), 0x7f, 0, 1, 2, 3, 4, 5)
    val output = ByteArrayOutputStream()
    HttpCodec.copyUntilEof(ByteArrayInputStream(bytes), output, true)
    assertTrue(bytes.contentEquals(output.toByteArray()))
  }

  @Test fun localWebSocketEofClosesSilentUpstreamAndReleasesRelay() {
    val loopback = InetAddress.getByName("127.0.0.1")
    val localServer = ServerSocket(0, 4, loopback).apply { soTimeout = 5_000 }
    val upstreamServer = ServerSocket(0, 4, loopback).apply { soTimeout = 5_000 }
    val localPeer = Socket(loopback, localServer.localPort)
    val client = localServer.accept()
    val upstream = Socket(loopback, upstreamServer.localPort)
    val upstreamPeer = upstreamServer.accept()
    val workers = Executors.newCachedThreadPool()
    val relay = Executors.newSingleThreadExecutor()
    val closed = mutableSetOf<Socket>()
    val future = relay.submit {
      BidirectionalRelay.run(
        client,
        client.getInputStream(),
        upstream.getInputStream(),
        client.getOutputStream(),
        upstream,
        workers,
      ) { socket ->
        synchronized(closed) { closed += socket }
        try { socket.close() } catch (_: Exception) { }
      }
    }
    try {
      localPeer.shutdownOutput()
      future.get(2, TimeUnit.SECONDS)
      assertTrue(client.isClosed)
      assertTrue(upstream.isClosed)
      synchronized(closed) {
        assertTrue(client in closed)
        assertTrue(upstream in closed)
      }
    } finally {
      localPeer.close()
      upstreamPeer.close()
      localServer.close()
      upstreamServer.close()
      workers.shutdownNow()
      relay.shutdownNow()
    }
  }

  private class CountingOutputStream : ByteArrayOutputStream() {
    var flushes = 0
    val bytes: ByteArray get() = toByteArray()
    override fun flush() { flushes += 1 }
  }
}
