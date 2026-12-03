import Foundation
import Network
import XCTest
@testable import FleetConsoleCore

// RemoteConnectionTest.kt 이식 + requireExpectedAuthority/mappedTlsFailure 순수 로직 검증.
// 소켓 경로(핸드셰이크·검증 블록)는 기기에서만 검증된다.
final class RemoteConnectionTests: XCTestCase {
  func testRetryAfterAcceptsOnlyBoundedDeltaSeconds() {
    XCTAssertEqual(RetryAfterHeader.seconds("60"), 60)
    XCTAssertEqual(RetryAfterHeader.seconds(" 120 "), 120)
    XCTAssertEqual(RetryAfterHeader.seconds("0"), 0)
    XCTAssertEqual(RetryAfterHeader.seconds("86400"), 86_400)
    XCTAssertNil(RetryAfterHeader.seconds("86401"))
    XCTAssertNil(RetryAfterHeader.seconds("-1"))
    XCTAssertNil(RetryAfterHeader.seconds("1.5"))
    XCTAssertNil(RetryAfterHeader.seconds("Wed, 21 Oct 2015 07:28:00 GMT"))
    XCTAssertNil(RetryAfterHeader.seconds(nil))
  }

  func testConnectionFailureCarriesOptionalRetryAfter() {
    XCTAssertEqual(ConnectionFailure("remote_link_throttled", retryAfterSeconds: 60).retryAfterSeconds, 60)
    XCTAssertNil(ConnectionFailure("remote_link_rejected").retryAfterSeconds)
  }

  private func target(_ origin: String, _ host: String, _ port: Int) -> PersistedTarget {
    PersistedTarget(
      origin: origin, hostname: host, port: port, label: "Console",
      fingerprint: String(repeating: "A", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 40001))
  }

  func testRequireExpectedAuthorityAcceptsTheTargetsOwnUrls() throws {
    let t = target("https://fleet.example:7443", "fleet.example", 7443)
    XCTAssertNoThrow(try RemoteConnection.requireExpectedAuthority(t, t.joinUrl))
    XCTAssertNoThrow(try RemoteConnection.requireExpectedAuthority(t, "\(t.origin)/api/v1/contract"))
    // 443 생략 오리진.
    let d = target("https://fleet.example", "fleet.example", 443)
    XCTAssertNoThrow(try RemoteConnection.requireExpectedAuthority(d, d.joinUrl))
    // IPv6 브래킷 오리진.
    let v6 = target("https://[fd00::1]:4310", "fd00::1", 4310)
    XCTAssertNoThrow(try RemoteConnection.requireExpectedAuthority(v6, "\(v6.origin)/api/v1/contract"))
  }

  func testRequireExpectedAuthorityRejectsForeignAuthority() {
    let t = target("https://fleet.example:7443", "fleet.example", 7443)
    for bad in [
      "https://other.example:7443/api/v1/join",  // 다른 호스트
      "https://fleet.example:7444/api/v1/join",  // 다른 포트
      "http://fleet.example:7443/api/v1/join",   // http
      "https://user@fleet.example:7443/api/v1/join", // userInfo
      "https://fleet.example:7443/api/v1/join#f",    // fragment
    ] {
      XCTAssertThrowsError(try RemoteConnection.requireExpectedAuthority(t, bad), bad) {
        XCTAssertTrue(["remote_link_host_mismatch", "remote_link_unverified"].contains(($0 as? ConnectionFailure)?.code ?? ""), bad)
      }
    }
    // origin 문자열 자체가 기대 렌더링과 다른 타깃도 거부(예: 443인데 :443 표기).
    let odd = target("https://fleet.example:443", "fleet.example", 443)
    XCTAssertThrowsError(try RemoteConnection.requireExpectedAuthority(odd, "https://fleet.example/api/v1/join"))
  }

  func testMappedTlsFailureDistinguishesPinFromGenericTls() {
    XCTAssertEqual(RemoteConnection.mappedTlsFailure(CertificateError("certificate_pin_mismatch")).code, "remote_link_fingerprint_mismatch")
    for code in ["certificate_hostname_mismatch", "certificate_expired", "certificate_not_yet_valid", "certificate_not_leaf", "missing_leaf_certificate"] {
      XCTAssertEqual(RemoteConnection.mappedTlsFailure(CertificateError(code)).code, "remote_link_unverified", code)
    }
    XCTAssertEqual(RemoteConnection.mappedTlsFailure(HttpCodecError("eof")).code, "remote_link_unreachable")
  }

  func testReadBodyKeepsFixedAtTheDeclaredCap() throws {
    let cap = RemoteConnection.maxResponseBodyBytes
    let exact = [UInt8](repeating: 0x61, count: cap)
    let body = try RemoteConnection.readBody(
      CountingByteInput(exact),
      HttpResponse(statusLine: "HTTP/1.1 200 OK", code: 200, headers: Headers(), bodyKind: .fixed(length: Int64(cap))))
    XCTAssertEqual(body.count, cap)

    let oversize = CountingByteInput([UInt8](repeating: 0x61, count: cap + 16))
    XCTAssertThrowsError(try RemoteConnection.readBody(
      oversize,
      HttpResponse(statusLine: "HTTP/1.1 200 OK", code: 200, headers: Headers(), bodyKind: .fixed(length: Int64(cap + 1))))) { error in
      XCTAssertEqual((error as? ConnectionFailure)?.code, "remote_host_unavailable")
    }
    // Content-Length가 캡을 넘으면 바디를 읽기 전에 거절한다.
    XCTAssertEqual(oversize.consumed, 0)
  }

  func testReadBodyAbortsChunkedAtCapWithoutBufferingTheRest() {
    let cap = RemoteConnection.maxResponseBodyBytes
    let payload = [UInt8](repeating: 0x62, count: cap + (256 * 1024))
    let input = CountingByteInput(Self.chunked(payload))
    XCTAssertThrowsError(try RemoteConnection.readBody(
      input,
      HttpResponse(statusLine: "HTTP/1.1 200 OK", code: 200, headers: Headers(), bodyKind: .chunked))) { error in
      XCTAssertEqual((error as? ConnectionFailure)?.code, "remote_host_unavailable")
    }
    XCTAssertGreaterThan(input.consumed, cap)
    XCTAssertLessThan(input.consumed, payload.count, "chunked가 캡을 넘긴 뒤에도 나머지를 다 읽으면 안 된다")
  }

  func testReadBodyAbortsUntilCloseAtCapWithoutBufferingTheRest() {
    let cap = RemoteConnection.maxResponseBodyBytes
    let payload = [UInt8](repeating: 0x63, count: cap + (256 * 1024))
    let input = CountingByteInput(payload)
    XCTAssertThrowsError(try RemoteConnection.readBody(
      input,
      HttpResponse(statusLine: "HTTP/1.1 200 OK", code: 200, headers: Headers(), bodyKind: .untilClose))) { error in
      XCTAssertEqual((error as? ConnectionFailure)?.code, "remote_host_unavailable")
    }
    XCTAssertGreaterThan(input.consumed, cap)
    XCTAssertLessThan(input.consumed, payload.count, "untilClose가 캡을 넘긴 뒤에도 나머지를 다 읽으면 안 된다")
  }

  func testBoundedByteSinkThrowsOnTheWriteThatCrossesTheCap() throws {
    let sink = BoundedByteSink(maxBytes: 8)
    try sink.write([1, 2, 3, 4])
    XCTAssertThrowsError(try sink.write([5, 6, 7, 8, 9])) { error in
      XCTAssertEqual((error as? ConnectionFailure)?.code, "remote_host_unavailable")
    }
    XCTAssertEqual(sink.bytes, [1, 2, 3, 4])
  }

  private static func chunked(_ payload: [UInt8]) -> [UInt8] {
    Array("\(String(payload.count, radix: 16))\r\n".utf8) + payload + Array("\r\n0\r\n\r\n".utf8)
  }
}

// 소비 바이트를 세어, 캡 초과 시 나머지를 버퍼링하지 않았음을 증명한다.
private final class CountingByteInput: ByteInput {
  private let bytes: [UInt8]
  private var offset = 0
  private(set) var consumed = 0

  init(_ bytes: [UInt8]) { self.bytes = bytes }

  func read(_ maxLength: Int) throws -> [UInt8] {
    if offset >= bytes.count || maxLength <= 0 { return [] }
    let end = min(offset + maxLength, bytes.count)
    let slice = Array(bytes[offset..<end])
    offset = end
    consumed += slice.count
    return slice
  }

  func setReadTimeout(milliseconds: Int?) {}
}

// 꺼진 콘솔로의 심리스 전환(연결 거부 즉시 실패). 소켓 두 건은 macOS의 실제 NWConnection을 쓴다.
final class PinnedSocketRefusalTests: XCTestCase {
  func testRefusedOrUnreachableCoversOnlyRefusalAndUnreachableHosts() {
    for code in [POSIXErrorCode.ECONNREFUSED, .EHOSTUNREACH, .EHOSTDOWN, .ENETUNREACH] {
      XCTAssertTrue(PinnedSocket.isRefusedOrUnreachable(.posix(code)), "\(code)")
    }
    for code in [POSIXErrorCode.ETIMEDOUT, .ENETDOWN, .ECONNRESET] {
      XCTAssertFalse(PinnedSocket.isRefusedOrUnreachable(.posix(code)), "\(code)")
    }
    XCTAssertFalse(PinnedSocket.isRefusedOrUnreachable(.dns(-65554)))
  }

  /// 리스너가 없는 루프백 포트. 실제 NWConnection이 거부를 .waiting으로 받는 경로를 그대로 탄다.
  private func closedLoopbackTarget() -> PersistedTarget {
    let port = LoopbackIdentity.reserve().port
    return PersistedTarget(
      origin: "https://127.0.0.1:\(port)", hostname: "127.0.0.1", port: port, label: "Console",
      fingerprint: String(repeating: "A", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 40001))
  }

  private func elapsedMs(_ body: () throws -> Void) -> (Int, ConnectionFailure?) {
    let started = DispatchTime.now()
    var failure: ConnectionFailure?
    do { try body() } catch let error as ConnectionFailure { failure = error } catch { XCTFail("\(error)") }
    return (Int((DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000), failure)
  }

  func testFailFastSocketRefusalFailsAtOnceWhenTheConsoleRefuses() {
    let connection = RemoteConnection(cookies: FleetCookieJar(store: InMemoryKeyValueStore()))
    let (ms, failure) = elapsedMs { _ = try connection.openPinnedSocket(closedLoopbackTarget(), failFastOnRefusal: true) }
    XCTAssertEqual(failure?.code, "remote_link_unreachable")
    XCTAssertLessThan(ms, 2_000)
  }

  func testDefaultSocketStillWaitsForTheDeadlineWhenTheConsoleRefuses() {
    // 기본값(failFastOnRefusal: false)은 거부돼도 RemoteConnection.timeoutMs까지 기다린다.
    let connection = RemoteConnection(cookies: FleetCookieJar(store: InMemoryKeyValueStore()))
    let (ms, failure) = elapsedMs { _ = try connection.openPinnedSocket(closedLoopbackTarget()) }
    XCTAssertEqual(failure?.code, "remote_link_unreachable")
    XCTAssertGreaterThanOrEqual(ms, RemoteConnection.timeoutMs - 250)
  }

  /// 규격 임무 2(바): 지문 불일치는 8초 마감을 기다리지 않고 즉시 remote_link_fingerprint_mismatch(pin_mismatch)로 확정된다.
  func testPinMismatchFailsImmediatelyForBothSyncAndAsyncPinnedSockets() throws {
    let server = try MiniTlsServer { _, conn in
      let reply = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"
      conn.send(content: Data(reply.utf8), completion: .contentProcessed { _ in conn.cancel() })
    }
    defer { server.stop() }

    let wrongFp = String(repeating: server.fingerprint.first == "A" ? "B" : "A", count: 64)
    let badTarget = PersistedTarget(
      origin: "https://127.0.0.1:\(server.port)", hostname: "127.0.0.1", port: server.port, label: "BadPin",
      fingerprint: wrongFp, loopback: LoopbackIdentity(host: "127.0.0.1", port: 40001))

    // 1. 동기 PinnedSocket
    let connection = RemoteConnection(cookies: FleetCookieJar(store: InMemoryKeyValueStore()))
    let (syncMs, syncFailure) = elapsedMs { _ = try connection.openPinnedSocket(badTarget, failFastOnRefusal: true) }
    XCTAssertEqual(syncFailure?.code, "remote_link_fingerprint_mismatch")
    XCTAssertLessThan(syncMs, 2_000, "지문 불일치가 8초 대기하면 안 된다")

    // 2. 비동기 AsyncPinnedSocket
    let exp = expectation(description: "async pin mismatch")
    let q = DispatchQueue(label: "test-async-pin")
    let t0 = DispatchTime.now()
    var asyncCode: String?
    var asyncMs = 0
    connection.openAsyncPinnedSocket(badTarget, failFastOnRefusal: true, queue: q) { result in
      asyncMs = Int((DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000)
      if case .failure(let f) = result { asyncCode = f.code }
      exp.fulfill()
    }
    wait(for: [exp], timeout: 3.0)
    XCTAssertEqual(asyncCode, "remote_link_fingerprint_mismatch")
    XCTAssertLessThan(asyncMs, 2_000)
  }

  func testJoinForGatewayMapsAccessGradesCookiesAndErrorCodes() throws {
    let lock = NSLock()
    var nextResponse: (Int, String, String?) = (200, #"{"access":"full"}"#, nil)
    let server = try MiniTlsServer { _, conn in
      lock.lock()
      let (status, body, extraHeaders) = nextResponse
      lock.unlock()
      var head = "HTTP/1.1 \(status) Status\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n"
      if let extraHeaders { head += extraHeaders }
      head += "\r\n"
      conn.send(content: Data(head.utf8) + Data(body.utf8), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
    }
    defer { server.stop() }

    let kv = InMemoryKeyValueStore()
    let jar = FleetCookieJar(store: kv)
    let conn = RemoteConnection(cookies: jar)
    let target = PersistedTarget(
      origin: "https://127.0.0.1:\(server.port)", hostname: "127.0.0.1", port: server.port, label: "S",
      fingerprint: server.fingerprint, loopback: LoopbackIdentity(host: "127.0.0.1", port: 40001))

    // 200 full + Set-Cookie 저장
    lock.lock()
    nextResponse = (
      200,
      #"{"access":"full"}"#,
      "Set-Cookie: fleet_console_pairing_\(server.port)=pair123; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
        + "Set-Cookie: fleet_console_session_\(server.port)=sess123; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
    )
    lock.unlock()
    XCTAssertEqual(conn.joinForGateway(target, token: "tok", deviceName: "iPhone"), .ok(access: "full"))
    XCTAssertNotNil(try jar.readPairing(target.origin, target.port))

    // 200 monitoring
    lock.lock(); nextResponse = (200, #"{"access":"monitoring"}"#, nil); lock.unlock()
    XCTAssertEqual(conn.joinForGateway(target, token: nil, deviceName: "iPhone"), .ok(access: "monitoring"))

    // 204 빈 본문(canary 호환) -> access nil
    lock.lock(); nextResponse = (204, "", nil); lock.unlock()
    XCTAssertEqual(conn.joinForGateway(target, token: nil, deviceName: "iPhone"), .ok(access: nil))

    // 401 attach + 페어링 쿠키 삭제 Set-Cookie 반영 (사유 없음 -> unpaired: true, serverReason: nil)
    lock.lock()
    nextResponse = (
      401,
      #"{"error":"unauthorized"}"#,
      "Set-Cookie: fleet_console_pairing_\(server.port)=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
    )
    lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unauthorized", retryAfterSeconds: nil, unpaired: true, serverReason: nil)
    )
    XCTAssertNil(try jar.readPairing(target.origin, target.port), "401의 페어링 쿠키 삭제 Set-Cookie가 반영돼야 한다")

    // 401 attach + 서버 reason(알려진 값 reclaimed 및 모르는 값 custom_ended) -> serverReason 전달, unpaired: false
    lock.lock(); nextResponse = (401, #"{"reason":"reclaimed"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unauthorized", retryAfterSeconds: nil, unpaired: false, serverReason: "reclaimed")
    )
    lock.lock(); nextResponse = (401, #"{"reason":"custom_ended"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unauthorized", retryAfterSeconds: nil, unpaired: false, serverReason: "custom_ended")
    )
    // 공백만 있는 reason은 비어 있는 것으로 취급(serverReason: nil, unpaired: true)
    lock.lock(); nextResponse = (401, #"{"reason":"   "}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unauthorized", retryAfterSeconds: nil, unpaired: true, serverReason: nil)
    )

    // 403 add/attach -> host_mismatch (규격 4.3절 "두 플랫폼이 글자까지 같게 내는 것")
    lock.lock(); nextResponse = (403, #"{"error":"host_mismatch"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "host_mismatch", retryAfterSeconds: nil, unpaired: false)
    )
    lock.lock(); nextResponse = (403, #"{"error":"forbidden"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: "tok", deviceName: "iPhone"),
      .failed(reason: "host_mismatch", retryAfterSeconds: nil, unpaired: false)
    )

    // 409 paired_device_limit (add), 기타 409 (add -> unreachable), 토큰 없는 409 (unreachable + serverReason)
    lock.lock(); nextResponse = (409, #"{"error":"paired_device_limit"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: "tok", deviceName: "iPhone"),
      .failed(reason: "paired_device_limit", retryAfterSeconds: nil, unpaired: false)
    )
    lock.lock(); nextResponse = (409, #"{"error":"  other_conflict  "}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: "tok", deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
    )
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: "other_conflict")
    )
    // 규격 4.3절: 토큰 없는 join 409는 응답 JSON의 error 문자열(앞뒤 공백 제거)만 보고, reason 등 다른 필드는 보지 않는다.
    lock.lock(); nextResponse = (409, #"{"reason":"only_reason"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: "conflict")
    )
    lock.lock(); nextResponse = (409, #"{"error":"   ","reason":"only_reason"}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: "conflict")
    )
    lock.lock(); nextResponse = (409, #"{}"#, nil); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: "conflict")
    )

    // 429 too_many_attempts + Retry-After
    lock.lock(); nextResponse = (429, "{}", "Retry-After: 45\r\n"); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "too_many_attempts", retryAfterSeconds: 45, unpaired: false)
    )

    // 503 busy + Retry-After
    lock.lock(); nextResponse = (503, "{}", "Retry-After: 12\r\n"); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "busy", retryAfterSeconds: 12, unpaired: false)
    )

    // 3xx redirect (내부 remote_link_redirect_refused) -> 닫힌 10종 표에 없으므로 add/attach 모두 unreachable
    lock.lock(); nextResponse = (302, "", "Location: https://evil.example/\r\n"); lock.unlock()
    XCTAssertEqual(
      conn.joinForGateway(target, token: "tok", deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
    )
    XCTAssertEqual(
      conn.joinForGateway(target, token: nil, deviceName: "iPhone"),
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
    )

    // 지문 불일치 -> 즉시 pin_mismatch
    let wrong = PersistedTarget(
      origin: target.origin, hostname: target.hostname, port: target.port, label: "Wrong",
      fingerprint: String(repeating: server.fingerprint.first == "A" ? "B" : "A", count: 64),
      loopback: target.loopback)
    let t0 = DispatchTime.now()
    let badRes = conn.joinForGateway(wrong, token: nil, deviceName: "iPhone")
    let ms = Int((DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000)
    XCTAssertEqual(badRes, .failed(reason: "pin_mismatch", retryAfterSeconds: nil, unpaired: false))
    XCTAssertLessThan(ms, 2_000)
  }

  /// 규격 5.1절 "자격의 순서" 2번: join이 2xx로 끝났는데 비행 중 세대가 달라져 Set-Cookie를 버렸다면
  /// 성공으로 돌려주지 않고 unreachable로 실패한다.
  func testJoinForGatewayReturnsUnreachableWhenGenerationChangedMidFlight() throws {
    let requestArrived = DispatchSemaphore(value: 0)
    let releaseResponse = DispatchSemaphore(value: 0)
    var serverPort = 0

    let server = try MiniTlsServer { _, conn in
      DispatchQueue.global().async {
        requestArrived.signal()
        _ = releaseResponse.wait(timeout: .now() + .seconds(5))
        let body = #"{"access":"full"}"#
        let head = "HTTP/1.1 200 OK\r\n"
          + "Content-Type: application/json\r\n"
          + "Content-Length: \(body.utf8.count)\r\n"
          + "Set-Cookie: fleet_console_pairing_\(serverPort)=stale_pair; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
          + "Set-Cookie: fleet_console_session_\(serverPort)=stale_sess; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
          + "Connection: close\r\n\r\n"
        conn.send(content: Data(head.utf8) + Data(body.utf8), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
      }
    }
    defer { server.stop() }
    serverPort = server.port

    let kv = InMemoryKeyValueStore()
    let jar = FleetCookieJar(store: kv)
    let cookieStore = GenerationalCookieStore(jar: jar)
    let conn = RemoteConnection(cookies: jar, cookieStore: cookieStore)
    let target = PersistedTarget(
      origin: "https://127.0.0.1:\(server.port)", hostname: "127.0.0.1", port: server.port, label: "S",
      fingerprint: server.fingerprint, loopback: LoopbackIdentity(host: "127.0.0.1", port: 40001))

    let exp = expectation(description: "join finishes")
    var joinResult: RemoteConnection.GatewayJoinOutcome?
    DispatchQueue.global().async {
      joinResult = conn.joinForGateway(target, token: "tok", deviceName: "iPhone")
      exp.fulfill()
    }

    // join 요청이 서버에 도착해 대기하는 사이에 대상을 잊어 쿠키 세대를 올린다.
    XCTAssertEqual(requestArrived.wait(timeout: .now() + .seconds(5)), .success)
    cookieStore.clearAndAdvance(target.origin)
    let generationAfterClear = cookieStore.generation(for: target.origin)
    releaseResponse.signal()

    wait(for: [exp], timeout: 5.0)
    XCTAssertEqual(
      joinResult,
      .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: nil),
      "세대 불일치로 2xx join의 쿠키를 버렸다면 성공이 아니라 unreachable이어야 한다"
    )
    XCTAssertNil(try jar.readRemote(target.origin, target.port), "버려진 join 쿠키가 저장소에 들어가면 안 된다")
    XCTAssertEqual(cookieStore.generation(for: target.origin), generationAfterClear)
  }
}

private final class MiniTlsServer {
  let port: Int
  let fingerprint: String
  private let listener: NWListener
  private let queue = DispatchQueue(label: "test-mini-tls-server")

  init(handler: @escaping (Data, NWConnection) -> Void) throws {
    let identity = try LocalTlsIdentity.create("127.0.0.1")
    self.fingerprint = CertificatePolicy.fingerprint(identity.certificate)
    let secId = try identity.secIdentity()
    let tls = NWProtocolTLS.Options()
    let opts = tls.securityProtocolOptions
    sec_protocol_options_set_local_identity(opts, sec_identity_create(secId)!)
    sec_protocol_options_set_min_tls_protocol_version(opts, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(opts, .TLSv13)
    let params = NWParameters(tls: tls)
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    let listener = try NWListener(using: params)
    self.listener = listener
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { state in
      if case .ready = state { ready.signal() }
      if case .failed = state { ready.signal() }
    }
    listener.newConnectionHandler = { [queue] conn in
      conn.start(queue: queue)
      Self.readFullHttpRequest(conn: conn, buffer: Data()) { data in
        handler(data, conn)
      }
    }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + .seconds(5))
    self.port = Int(listener.port?.rawValue ?? 0)
  }

  private static func readFullHttpRequest(conn: NWConnection, buffer: Data, done: @escaping (Data) -> Void) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { chunk, _, isComplete, error in
      var next = buffer
      if let chunk { next.append(chunk) }
      if let range = next.range(of: Data("\r\n\r\n".utf8)) {
        let head = String(decoding: next[..<range.lowerBound], as: UTF8.self)
        var contentLength = 0
        for line in head.split(separator: "\r\n") {
          if line.lowercased().hasPrefix("content-length:") {
            contentLength = Int(line.split(separator: ":", maxSplits: 1).last?.trimmingCharacters(in: .whitespaces) ?? "") ?? 0
          }
        }
        let bodyBytes = next.count - range.upperBound
        if bodyBytes >= contentLength {
          done(next)
          return
        }
      }
      if isComplete || error != nil {
        done(next)
        return
      }
      Self.readFullHttpRequest(conn: conn, buffer: next, done: done)
    }
  }

  func stop() { listener.cancel() }
}
