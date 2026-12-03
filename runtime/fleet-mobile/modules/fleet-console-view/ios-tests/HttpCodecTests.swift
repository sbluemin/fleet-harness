import Foundation
import XCTest
@testable import FleetConsoleCore

// GatewayPolicyTest.kt의 HttpCodec/코덱 관련 케이스와 대응.
final class HttpCodecTests: XCTestCase {
  func testRequiresExactHostAndGatewayCookie() throws {
    let request = try HttpCodec.readRequest(ByteArrayInput(
      "GET /console/ HTTP/1.1\r\nHost: 127.0.0.1:4312\r\nCookie: a=b; fleet_mobile_gateway=secret\r\n\r\n"))
    XCTAssertEqual(request.host, "127.0.0.1:4312")
    XCTAssertTrue(request.hasCookie("fleet_mobile_gateway", "secret"))
    XCTAssertFalse(request.hasCookie("fleet_mobile_gateway", "other"))
  }

  func testRejectsConflictingFraming() {
    XCTAssertThrowsError(try HttpCodec.readRequest(ByteArrayInput(
      "POST /api HTTP/1.1\r\nHost: 127.0.0.1:1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n")))
  }

  func testStreamsChunkedSseWithoutBufferingWholeBody() throws {
    let input = ByteArrayInput("4\r\ndata\r\n1\r\n\n\r\n0\r\n\r\n")
    let output = ByteArrayOutput()
    try HttpCodec.copyChunked(input, output, decode: true, flushEach: true)
    XCTAssertEqual(output.utf8String, "data\n")
    XCTAssertGreaterThanOrEqual(output.flushes, 2)
  }

  func testPreservesWebSocketPathTicketAndUpgradeContract() throws {
    let request = try HttpCodec.readRequest(ByteArrayInput(
      "GET /api/v1/socket?ticket=once HTTP/1.1\r\n"
        + "Host: 127.0.0.1:4312\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
        + "Sec-WebSocket-Key: abc\r\nCookie: fleet_mobile_gateway=secret\r\n\r\n"))
    XCTAssertEqual(request.target, "/api/v1/socket?ticket=once")
    XCTAssertTrue(request.isWebSocketUpgrade)
    let rewritten = GatewayPolicy.rewriteRequestHeaders(
      request.headers, "http://127.0.0.1:4312", "https://fleet.example", "fleet.example", "remote=session", true)
    XCTAssertEqual(rewritten.first("Connection"), "Upgrade")
    XCTAssertEqual(rewritten.first("Upgrade"), "websocket")
    XCTAssertEqual(rewritten.first("Sec-WebSocket-Key"), "abc")
  }

  func testHeadResponseDoesNotWaitForRepresentationBody() throws {
    let response = try HttpCodec.readResponse(
      ByteArrayInput("HTTP/1.1 200 OK\r\nContent-Length: 9000\r\n\r\n"), requestMethod: "HEAD")
    XCTAssertEqual(response.bodyKind, .none)
  }

  func testRawRelayDoesNotParseWebSocketFrames() throws {
    let bytes: [UInt8] = [0x82, 0x7f, 0, 1, 2, 3, 4, 5]
    let output = ByteArrayOutput()
    try HttpCodec.copyUntilEof(ByteArrayInput(bytes), output, true)
    XCTAssertEqual(output.bytes, bytes)
  }

  func testClosedClientDuringErrorResponseDoesNotEscape() {
    // 반드시 던지는 출력에 써도 예외가 탈출하지 않아야 한다.
    GatewayErrorResponse.write(ThrowingOutput(), code: 400, reason: "Bad request")
  }

  func testCopyExactlyThrowsOnEarlyEof() {
    XCTAssertThrowsError(try HttpCodec.copyExactly(ByteArrayInput("ab"), ByteArrayOutput(), length: 5))
  }

  // 계약 7절 규칙 6: 게이트웨이가 스스로 내는 응답(404 평문, JSON, 빈 응답, 게이트웨이 오류)도 sandbox CSP 하나와 nosniff를 싣는다.
  func testGatewayOwnResponsesCarrySandboxCspAndNosniff() {
    let responses: [(String, Data)] = [
      ("plain404", HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n")),
      ("json200", HttpWire.jsonResponse(status: 200, reason: "OK", body: Data("{}".utf8))),
      ("empty204", HttpWire.emptyResponse(status: 204, reason: "No Content")),
      ("gatewayError403", HttpWire.gatewayError(status: 403, reason: "Forbidden", code: "navigation_refused")),
    ]
    for (name, data) in responses {
      let text = String(decoding: data, as: UTF8.self)
      let head = text.components(separatedBy: "\r\n\r\n").first ?? ""
      let lines = head.components(separatedBy: "\r\n")
      let csp = lines.filter { $0.lowercased().hasPrefix("content-security-policy:") }
      XCTAssertEqual(csp, ["Content-Security-Policy: sandbox"], name)
      XCTAssertEqual(lines.filter { $0.lowercased().hasPrefix("x-content-type-options:") }, ["X-Content-Type-Options: nosniff"], name)
    }
  }
}
