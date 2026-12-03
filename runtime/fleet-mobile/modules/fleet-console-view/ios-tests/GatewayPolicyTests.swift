import Foundation
import XCTest
@testable import FleetConsoleCore

// GatewayPolicyTest.kt의 GatewayPolicy 관련 케이스와 대응.
final class GatewayPolicyTests: XCTestCase {
  func testRewritesHostOriginRefererAndRemoteCookie() {
    let rewritten = GatewayPolicy.rewriteRequestHeaders(
      Headers([
        Header(name: "Host", value: "127.0.0.1:4312"),
        Header(name: "Origin", value: "http://127.0.0.1:4312"),
        Header(name: "Referer", value: "http://127.0.0.1:4312/console/"),
        Header(name: "Cookie", value: "fleet_mobile_gateway=secret"),
        Header(name: "Connection", value: "keep-alive"),
      ]),
      "http://127.0.0.1:4312",
      "https://fleet.example:7443",
      "fleet.example:7443",
      "fleet_pairing=remote",
      false)
    XCTAssertEqual(rewritten.first("Host"), "fleet.example:7443")
    XCTAssertEqual(rewritten.first("Origin"), "https://fleet.example:7443")
    XCTAssertEqual(rewritten.first("Referer"), "https://fleet.example:7443/console/")
    XCTAssertEqual(rewritten.first("Cookie"), "fleet_pairing=remote")
    XCTAssertNil(rewritten.first("Keep-Alive"))
  }

  func testStripsSetCookieAndRewritesOnlyAllowedLocations() throws {
    let rewritten = try GatewayPolicy.rewriteResponseHeaders(
      Headers([
        Header(name: "Set-Cookie", value: "remote=secret"),
        Header(name: "Location", value: "https://fleet.example:7443/console/?x=1"),
        Header(name: "Content-Type", value: "text/html"),
      ]),
      "https://fleet.example:7443",
      "http://127.0.0.1:4312",
      false)
    XCTAssertTrue(rewritten.values("Set-Cookie").isEmpty)
    XCTAssertEqual(rewritten.first("Location"), "http://127.0.0.1:4312/console/?x=1")
    XCTAssertThrowsError(try GatewayPolicy.rewriteLocation(
      "https://foreign.example/", "https://fleet.example:7443", "http://127.0.0.1:4312"))
  }

  func testRewritesCspToExactLocalConnectBoundary() {
    let value = GatewayPolicy.rewriteCsp(
      "default-src 'self'; connect-src 'self' ws: wss: https://api.github.com; script-src 'self'; report-uri /csp",
      "https://127.77.23.91:43871")
    XCTAssertTrue(value.contains("script-src 'self'"))
    XCTAssertTrue(value.contains("connect-src 'self' https://127.77.23.91:43871 wss://127.77.23.91:43871"))
    XCTAssertFalse(value.contains("api.github.com"))
    XCTAssertFalse(value.contains("report-uri"))
  }

  func testValidatesWebSocketAcceptAndPreservesNegotiationHeaders() throws {
    let headers = Headers([
      Header(name: "Connection", value: "Upgrade"),
      Header(name: "Upgrade", value: "websocket"),
      Header(name: "Sec-WebSocket-Accept", value: "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
      Header(name: "Sec-WebSocket-Protocol", value: "fleet"),
      Header(name: "Sec-WebSocket-Extensions", value: "permessage-deflate"),
    ])
    XCTAssertTrue(GatewayPolicy.validWebSocketAccept("dGhlIHNhbXBsZSBub25jZQ==", headers))
    let rewritten = try GatewayPolicy.rewriteResponseHeaders(
      headers, "https://fleet.example", "https://127.77.23.91:43871", true)
    XCTAssertEqual(rewritten.first("Sec-WebSocket-Protocol"), "fleet")
    XCTAssertEqual(rewritten.first("Sec-WebSocket-Extensions"), "permessage-deflate")
  }

  func testRewriteLocationPassesRootRelativeThrough() throws {
    let loc = try GatewayPolicy.rewriteLocation("/console/?x=1", "https://fleet.example:7443", "http://127.0.0.1:4312")
    XCTAssertEqual(loc, "http://127.0.0.1:4312/console/?x=1")
  }

  // java.net.URI가 거부하는 것을 Swift도 거부해야 한다(느슨하면 크래프트된 Location이 로컬로
  // 재작성됨). 어느 경우든 throw여야 하고 절대 로컬 오리진으로 재작성되면 안 된다.
  func testRewriteLocationRejectsWhatJavaUriRejects() {
    let remote = "https://fleet.example:7443"
    let local = "http://127.0.0.1:4312"
    for bad in [
      "https://fleet.example:7443/foo bar",   // 공백
      "https://fleet.example:7443/a<b",        // 불법문자
      "https://fleet.example:+443/path",       // + 접두 포트
      "https://fleet.example:-1/path",         // 음수 포트
      "https://::1:7443/path",                 // 브래킷 없는 IPv6
      "https://fleet.example:7443/a`b",         // 백틱
    ] {
      XCTAssertThrowsError(try GatewayPolicy.rewriteLocation(bad, remote, local), bad)
    }
  }

  func testRewriteLocationAcceptsBracketedIpv6SameOrigin() throws {
    let loc = try GatewayPolicy.rewriteLocation(
      "https://[fd00::1]:7443/console/", "https://[fd00::1]:7443", "http://127.0.0.1:4312")
    XCTAssertEqual(loc, "http://127.0.0.1:4312/console/")
  }

  func testRelayHttpResponseAppendsSeparateSandboxCspAndSingleNosniff() throws {
    let withUpstream = try GatewayPolicy.rewriteResponseHeaders(
      Headers([
        Header(name: "Content-Type", value: "text/html; charset=utf-8"),
        Header(name: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; connect-src https://evil.example"),
        Header(name: "X-Content-Type-Options", value: "nosniff"),
        Header(name: "X-Content-Type-Options", value: "invalid"),
      ]),
      "https://fleet.example:7443",
      "https://127.0.0.1:4312",
      false)
    let cspsWithUpstream = withUpstream.values("Content-Security-Policy")
    XCTAssertEqual(cspsWithUpstream.count, 2)
    XCTAssertTrue(cspsWithUpstream[0].contains("connect-src 'self' https://127.0.0.1:4312 wss://127.0.0.1:4312"))
    XCTAssertEqual(cspsWithUpstream[1], "sandbox")
    XCTAssertEqual(withUpstream.values("X-Content-Type-Options"), ["nosniff"])

    let withoutUpstream = try GatewayPolicy.rewriteResponseHeaders(
      Headers([Header(name: "Content-Type", value: "application/json")]),
      "https://fleet.example:7443",
      "https://127.0.0.1:4312",
      false)
    let cspsWithoutUpstream = withoutUpstream.values("Content-Security-Policy")
    XCTAssertEqual(cspsWithoutUpstream.count, 2)
    XCTAssertEqual(cspsWithoutUpstream[0], "default-src 'self'; connect-src 'self' https://127.0.0.1:4312 wss://127.0.0.1:4312")
    XCTAssertEqual(cspsWithoutUpstream[1], "sandbox")
    XCTAssertEqual(withoutUpstream.values("X-Content-Type-Options"), ["nosniff"])

    let wsHeaders = try GatewayPolicy.rewriteResponseHeaders(
      Headers([
        Header(name: "Connection", value: "Upgrade"),
        Header(name: "Upgrade", value: "websocket"),
      ]),
      "https://fleet.example:7443",
      "https://127.0.0.1:4312",
      true)
    XCTAssertFalse(wsHeaders.values("Content-Security-Policy").contains("sandbox"))
    XCTAssertTrue(wsHeaders.values("X-Content-Type-Options").isEmpty)
  }

  func testRefusedNavigationRequestMatchesFetchMetadataContract() {
    XCTAssertTrue(GatewayPolicy.isRefusedNavigationRequest(Headers([Header(name: "Sec-Fetch-Mode", value: "navigate")])))
    XCTAssertTrue(GatewayPolicy.isRefusedNavigationRequest(Headers([Header(name: "sec-fetch-mode", value: " NAVIGATE ")])))
    XCTAssertTrue(GatewayPolicy.isRefusedNavigationRequest(Headers([
      Header(name: "Sec-Fetch-Mode", value: "cors"),
      Header(name: "Sec-Fetch-Mode", value: "navigate"),
    ])))
    for dest in [
      "document", "iframe", "frame", "embed", "object", "IFrame",
      "script", "worker", "sharedworker", "serviceworker", "style", "font", "manifest", "Worker",
    ] {
      XCTAssertTrue(
        GatewayPolicy.isRefusedNavigationRequest(Headers([Header(name: "Sec-Fetch-Dest", value: dest)])),
        "Sec-Fetch-Dest: \(dest) must be refused"
      )
    }

    // 머리가 없거나 정상 subresource/API/WebSocket 흐름은 통과.
    XCTAssertFalse(GatewayPolicy.isRefusedNavigationRequest(Headers()))
    XCTAssertFalse(GatewayPolicy.isRefusedNavigationRequest(Headers([
      Header(name: "Sec-Fetch-Mode", value: "websocket"),
      Header(name: "Sec-Fetch-Dest", value: "empty"),
    ])))
    XCTAssertFalse(GatewayPolicy.isRefusedNavigationRequest(Headers([
      Header(name: "Sec-Fetch-Mode", value: "websocket"),
      Header(name: "Sec-Fetch-Dest", value: "websocket"),
    ])))
    XCTAssertFalse(GatewayPolicy.isRefusedNavigationRequest(Headers([
      Header(name: "Sec-Fetch-Mode", value: "cors"),
      Header(name: "Sec-Fetch-Dest", value: "empty"),
    ])))
    XCTAssertFalse(GatewayPolicy.isRefusedNavigationRequest(Headers([
      Header(name: "Sec-Fetch-Mode", value: "no-cors"),
      Header(name: "Sec-Fetch-Dest", value: "image"),
    ])))
  }
}
