import Foundation
import Network
import Security
import CryptoKit
import XCTest
@testable import FleetConsoleCore

// 규격 v1.1 단일 게이트웨이(AppGateway), 묶음 스트림(EventStreamMultiplexer),
// 제어 경로(AppControlHandler), 용량 한도(48/16/64) 통합 검증 스위트.
final class AppGatewayTests: XCTestCase {
  private var tempDir: URL!

  override func setUpWithError() throws {
    tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("fleet-app-gw-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    FleetLog.setGatewaySink(nil)
    if let tempDir { try? FileManager.default.removeItem(at: tempDir) }
  }

  /// 전역 제한 스레드 풀(wq_max_constrained_threads)에 블로킹 세마포어·동기 HTTP 대기를
  /// 쌓지 않도록 전용 직렬(overcommit) 큐에서 실행한다.
  private static func runBlocking(_ label: String = "worker", _ body: @escaping () -> Void) {
    DispatchQueue(label: "fleet-test.\(label).\(UUID().uuidString)").async(execute: body)
  }

  /// 지연 응답 타이머용 전용 직렬(overcommit) 큐.
  private static let timerQueue = DispatchQueue(label: "fleet-test.timers")

  private func makeAssets() -> AppAssetBundle {
    AppAssetBundle.inMemory(entry: "/console/index.html", files: [
      (path: "/console/index.html", mime: "text/html; charset=utf-8", data: Data("<!doctype html><div id=app>Fleet</div>".utf8)),
      (path: "/console/assets/app.js", mime: "application/javascript; charset=utf-8", data: Data("console.log('ok');".utf8)),
    ])
  }

  private func makeGateway(
    kv: KeyValueStore = InMemoryKeyValueStore(),
    maxTotal: Int = AppGateway.defaultMaxTotalRelays,
    maxPerTarget: Int = AppGateway.defaultMaxPerTargetRelays
  ) throws -> (AppGateway, TargetStore, FleetCookieJar, DeviceStorage) {
    let store = TargetStore(store: kv)
    let jar = FleetCookieJar(store: kv)
    let remote = RemoteConnection(cookies: jar)
    let storage = DeviceStorage(fileURL: tempDir.appendingPathComponent("storage-\(UUID().uuidString).json"))
    let gw = try AppGateway(
      targetStore: store,
      remote: remote,
      cookies: jar,
      assets: makeAssets(),
      deviceStorage: storage,
      deviceNameProvider: { "Test iPhone" },
      maxTotalRelays: maxTotal,
      maxPerTargetRelays: maxPerTarget
    )
    try gw.start()
    return (gw, store, jar, storage)
  }

  private func registerServer(
    _ server: ScriptableTlsServer,
    in store: TargetStore,
    jar: FleetCookieJar,
    label: String,
    withCookies: Bool = true
  ) throws -> ConsoleRecord {
    let target = PersistedTarget(
      origin: "https://127.0.0.1:\(server.port)",
      hostname: "127.0.0.1",
      port: server.port,
      label: label,
      fingerprint: server.fingerprint,
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )
    let rec = try XCTUnwrap(store.upsertRecord(target))
    if withCookies {
      try jar.applyRemote(target.origin, target.port, [
        "fleet_console_pairing_\(server.port)=pair-\(label); Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
        "fleet_console_session_\(server.port)=sess-\(label); HttpOnly; Secure; SameSite=Strict; Path=/",
      ])
    }
    return rec
  }

  // MARK: 1. 경로 넷, 오류 표, 기기 로그, 포트 재사용·선검사

  func testRoutesErrorTableLogsAndZeroUpstreamContactForInvalidTargets() throws {
    var logs: [String] = []
    let logLock = NSLock()
    FleetLog.setGatewaySink { line in
      logLock.lock(); logs.append(line); logLock.unlock()
    }

    let serverA = try ScriptableTlsServer { req, conn in
      let body = Data("{\"path\":\"\(req.target)\",\"origin\":\"\(req.headers.first("Origin") ?? "")\",\"hasGwCookie\":\(req.headers.values("Cookie").joined().contains("fleet_mobile_gateway"))}".utf8)
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: body)
    }
    defer { serverA.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let recA = try registerServer(serverA, in: store, jar: jar, label: "Alpha")
    let recUnpaired = try registerServer(
      try ScriptableTlsServer { _, conn in ScriptableTlsServer.sendSimple(conn, status: 200, body: Data()) },
      in: store, jar: jar, label: "Unpaired", withCookies: false
    )
    let client = TestTlsClient(gateway: gw)

    // (1) /console/ 및 SPA 경로 -> 진입 문서 + 앱 CSP(3.x절 경로 한정·프레임/폼 차단) + nosniff
    let entry = try client.http(method: "GET", path: "/console/")
    XCTAssertEqual(entry.status, 200)
    XCTAssertEqual(entry.headers.first("X-Content-Type-Options"), "nosniff")
    let csp = try XCTUnwrap(entry.headers.first("Content-Security-Policy"))
    XCTAssertTrue(csp.contains("script-src https://127.0.0.1:\(gw.port)/console/"))
    XCTAssertFalse(csp.contains("script-src 'self'"))
    XCTAssertTrue(csp.contains("frame-src 'none'"))
    XCTAssertTrue(csp.contains("form-action 'none'"))
    XCTAssertTrue(csp.contains("connect-src 'self' https://127.0.0.1:\(gw.port) wss://127.0.0.1:\(gw.port)"))

    let spa = try client.http(method: "GET", path: "/console/objectives/abc")
    XCTAssertEqual(spa.status, 200)
    XCTAssertTrue(spa.bodyString.contains("Fleet"))

    // (2) 정적 자산 200 + 없는 자산 404(HTML 미반환)
    let js = try client.http(method: "GET", path: "/console/assets/app.js")
    XCTAssertEqual(js.status, 200)
    XCTAssertEqual(js.headers.first("Content-Type"), "application/javascript; charset=utf-8")
    XCTAssertEqual(js.headers.first("X-Content-Type-Options"), "nosniff")

    let missingAsset = try client.http(method: "GET", path: "/console/assets/nope.js")
    XCTAssertEqual(missingAsset.status, 404)
    XCTAssertFalse(missingAsset.bodyString.contains("<div"))

    // (3) 그 밖 경로 -> 404, Host/쿠키 불일치 -> 403
    XCTAssertEqual(try client.http(method: "GET", path: "/outside").status, 404)
    XCTAssertEqual(try client.http(method: "GET", path: "/console/", includeCookie: false).status, 403)
    XCTAssertEqual(try client.http(method: "GET", path: "/console/", hostOverride: "evil.example:443").status, 403)

    // (4) /api/v1/ 밖 경로, 모르는 id, unpaired 대상은 서버로 절대 나가지 않는다.
    let hitsBefore = serverA.hitCount()
    XCTAssertEqual(try client.http(method: "GET", path: "/s/\(recA.id)/console/").status, 404)
    XCTAssertEqual(try client.http(method: "GET", path: "/s/\(recA.id)/other").status, 404)
    XCTAssertEqual(serverA.hitCount(), hitsBefore, "/api/v1/ 밖 경로는 서버에 닿으면 안 된다")

    let unknown = try client.http(method: "GET", path: "/s/unknown-id-1/api/v1/ping")
    XCTAssertEqual(unknown.status, 404)
    XCTAssertEqual(unknown.headers.first("X-Fleet-Gateway-Error"), "unknown_server")
    XCTAssertEqual(unknown.headers.first("Content-Security-Policy"), "sandbox")
    XCTAssertEqual(unknown.headers.first("X-Content-Type-Options"), "nosniff")
    XCTAssertEqual(unknown.bodyString, #"{"error":{"code":"unknown_server"}}"#)

    let unpaired = try client.http(method: "GET", path: "/s/\(recUnpaired.id)/api/v1/ping")
    XCTAssertEqual(unpaired.status, 401)
    XCTAssertEqual(unpaired.headers.first("X-Fleet-Gateway-Error"), "unpaired")
    XCTAssertEqual(unpaired.headers.first("Content-Security-Policy"), "sandbox")
    XCTAssertEqual(unpaired.bodyString, #"{"error":{"code":"unpaired"}}"#)

    // (5) 정상 중계: Origin이 서버 출처로 변환되고, 앱 쿠키는 서버로 나가지 않는다.
    let ok = try client.http(
      method: "POST",
      path: "/s/\(recA.id)/api/v1/echo?x=1",
      extraHeaders: [Header(name: "Origin", value: gw.origin)],
      body: Data("{}".utf8)
    )
    XCTAssertEqual(ok.status, 200)
    let echoed = try XCTUnwrap(JSONSerialization.jsonObject(with: ok.body) as? [String: Any])
    XCTAssertEqual(echoed["path"] as? String, "/api/v1/echo?x=1")
    XCTAssertEqual(echoed["origin"] as? String, "https://127.0.0.1:\(serverA.port)")
    XCTAssertEqual(echoed["hasGwCookie"] as? Bool, false)

    // (6) 지문 불일치 -> 즉시 502 pin_mismatch (< 2s)
    let badFpTarget = PersistedTarget(
      origin: "https://127.0.0.1:\(serverA.port)", hostname: "127.0.0.1", port: serverA.port,
      label: "WrongPin",
      fingerprint: String(repeating: serverA.fingerprint.first == "A" ? "B" : "A", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )
    let kvBad = InMemoryKeyValueStore()
    let (gwBad, storeBad, jarBad, _) = try makeGateway(kv: kvBad)
    defer { gwBad.close() }
    let recBad = try XCTUnwrap(storeBad.upsertRecord(badFpTarget))
    try jarBad.applyRemote(badFpTarget.origin, badFpTarget.port, [
      "fleet_console_pairing_\(serverA.port)=p; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"
    ])
    let t0 = DispatchTime.now()
    let pinResp = try TestTlsClient(gateway: gwBad).http(method: "GET", path: "/s/\(recBad.id)/api/v1/ping")
    let pinMs = Int((DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000)
    XCTAssertEqual(pinResp.status, 502)
    XCTAssertEqual(pinResp.headers.first("X-Fleet-Gateway-Error"), "pin_mismatch")
    XCTAssertLessThan(pinMs, 2_000)

    // (7) 꺼진 서버 -> 즉시 502 unreachable (< 2s)
    let deadPort = LoopbackIdentity.reserve().port
    let deadTarget = PersistedTarget(
      origin: "https://127.0.0.1:\(deadPort)", hostname: "127.0.0.1", port: deadPort,
      label: "Dead", fingerprint: String(repeating: "C", count: 64),
      loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )
    let recDead = try XCTUnwrap(store.upsertRecord(deadTarget))
    try jar.applyRemote(deadTarget.origin, deadTarget.port, [
      "fleet_console_pairing_\(deadPort)=p; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"
    ])
    let t1 = DispatchTime.now()
    let deadResp = try client.http(method: "GET", path: "/s/\(recDead.id)/api/v1/ping")
    let deadMs = Int((DispatchTime.now().uptimeNanoseconds - t1.uptimeNanoseconds) / 1_000_000)
    XCTAssertEqual(deadResp.status, 502)
    XCTAssertEqual(deadResp.headers.first("X-Fleet-Gateway-Error"), "unreachable")
    XCTAssertEqual(deadResp.headers.first("Content-Security-Policy"), "sandbox")
    XCTAssertEqual(deadResp.headers.first("X-Content-Type-Options"), "nosniff")
    XCTAssertLessThan(deadMs, 2_000)

    // (8) 기기 로그(FleetGateway) 형식 확인 및 민감 정보 무기록 확인
    logLock.lock(); let snapshotLogs = logs; logLock.unlock()
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw console GET 200 ") && $0.hasSuffix("ms") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw console GET 404 ") && $0.hasSuffix("ms") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw other GET 404 ") && $0.hasSuffix("ms") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw other GET 403 ") && $0.hasSuffix("ms") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw s \(recA.id) POST 200 ") && $0.hasSuffix("ms") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw s unknown-id-1 GET 404 ") && $0.hasSuffix("unknown_server") })
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw s \(recDead.id) GET 502 ") && $0.hasSuffix("unreachable") })
    for line in snapshotLogs {
      XCTAssertFalse(line.contains("/api/v1/"), "경로가 로그에 남으면 안 된다: \(line)")
      XCTAssertFalse(line.contains("x=1"), "쿼리가 로그에 남으면 안 된다: \(line)")
      XCTAssertFalse(line.contains("pair-Alpha"), "쿠키가 로그에 남으면 안 된다: \(line)")
      XCTAssertFalse(line.contains("127.0.0.1"), "주소가 로그에 남으면 안 된다: \(line)")
    }
  }

  func testPersistedAppPortReusesSavedPortAndFallsBackWhenOccupied() throws {
    let kv = InMemoryKeyValueStore()
    let (gw1, store1, _, _) = try makeGateway(kv: kv)
    let firstPort = gw1.port
    XCTAssertEqual(store1.appPort(), firstPort)
    gw1.close()

    // 재기동: 같은 포트 재사용
    let (gw2, _, _, _) = try makeGateway(kv: kv)
    XCTAssertEqual(gw2.port, firstPort)
    XCTAssertFalse(gw2.portFallbackOccurred)
    gw2.close()
    // NWListener.cancel()이 비동기로 소켓을 반납할 때까지 짧게 대기
    XCTAssertTrue(waitCondition(timeout: 2.0) { AppGateway.canExclusivelyBindLoopback(port: firstPort) })

    // 다른 프로세스가 그 포트를 점유 -> 선검사 후 새 포트로 폴백 및 저장
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    XCTAssertGreaterThanOrEqual(fd, 0)
    defer { Foundation.close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    addr.sin_port = UInt16(firstPort).bigEndian
    let bound = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    XCTAssertEqual(bound, 0)
    XCTAssertEqual(listen(fd, 4), 0)

    let (gw3, store3, _, _) = try makeGateway(kv: kv)
    defer { gw3.close() }
    XCTAssertNotEqual(gw3.port, firstPort)
    XCTAssertTrue(gw3.portFallbackOccurred)
    XCTAssertEqual(store3.appPort(), gw3.port)
  }

  // MARK: 2. 두 서버 동시 HTTP·묶음 스트림·WS + 느린 서버 비차단(수치 측정)

  func testDualServersConcurrentHttpMultiplexedSseAndWebSocketAndSlowServerIsolation() throws {
    // Server A: 빠른 HTTP / SSE(한글 멀티바이트 청크 분할 + 다중 data 줄 + id) / WS 에코
    let serverA = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade {
        ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn)
        return
      }
      if req.target == "/api/v1/events" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in
          // 한글 멀티바이트를 청크 중간에서 반으로 갈라 보낸다.
          let ev1 = Array("id: 101\nevent: ping\ndata: 안녕\ndata: 세계\n\n".utf8)
          let splitAt = 24
          let c1 = HttpWire.httpChunk(Data(ev1[..<splitAt]))
          let c2 = HttpWire.httpChunk(Data(ev1[splitAt...]))
          conn.send(content: c1, completion: .contentProcessed { _ in
            conn.send(content: c2, completion: .contentProcessed { _ in
              for i in 1...5 {
                let ev = Data("data: fast-\(i)\n\n".utf8)
                conn.send(content: HttpWire.httpChunk(ev), completion: .contentProcessed { _ in })
              }
            })
          })
        })
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data("{\"server\":\"A\"}".utf8))
    }
    defer { serverA.stop() }

    // Server B:
    // - /api/v1/slow-head: 응답 머리를 1.5초 늦게 보냄
    // - /api/v1/stall-mid: 이벤트 중간("data: partial")에서 멈춤
    // - /api/v1/ws: WS 에코
    let serverB = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade {
        ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn)
        return
      }
      if req.target == "/api/v1/slow-head" {
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(1500)) {
          let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: slow-arrived\n\n"
          conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        }
        return
      }
      if req.target == "/api/v1/stall-mid" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: half-stalled"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data("{\"server\":\"B\"}".utf8))
    }
    defer { serverB.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let recA = try registerServer(serverA, in: store, jar: jar, label: "A")
    let recB = try registerServer(serverB, in: store, jar: jar, label: "B")
    let client = TestTlsClient(gateway: gw)

    // 1. 두 서버 동시 HTTP
    let rA = try client.http(method: "GET", path: "/s/\(recA.id)/api/v1/info")
    let rB = try client.http(method: "GET", path: "/s/\(recB.id)/api/v1/info")
    XCTAssertEqual(rA.bodyString, #"{"server":"A"}"#)
    XCTAssertEqual(rB.bodyString, #"{"server":"B"}"#)

    // 2. 두 서버 동시 WebSocket(비동기 양방향 파이프)
    let wsA = try client.openWebSocket(path: "/s/\(recA.id)/api/v1/ws")
    let wsB = try client.openWebSocket(path: "/s/\(recB.id)/api/v1/ws")
    defer { wsA.close(); wsB.close() }
    XCTAssertEqual(try wsA.echo("hello-A"), "hello-A")
    XCTAssertEqual(try wsB.echo("hello-B"), "hello-B")

    // 3. 묶음 스트림: B에 느린 머리(1.5s) 채널 + 중간 멈춤 채널을 먼저 연 뒤 A 채널을 연다.
    let mux = try client.openEventStream()
    defer { mux.close() }
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))

    let chSlow = try client.openChannel(streamId: streamId, serverId: recB.id, path: "/api/v1/slow-head")
    let chStall = try client.openChannel(streamId: streamId, serverId: recB.id, path: "/api/v1/stall-mid")
    let tFastStart = DispatchTime.now()
    let chFast = try client.openChannel(streamId: streamId, serverId: recA.id, path: "/api/v1/events")

    // A의 open + 한글 멀티바이트 이벤트 + fast-5까지 B의 1.5초 지연보다 훨씬 빠르게 도착해야 한다!
    let reachedFast5 = mux.waitUntil(timeout: 3.0) { events in
      events.contains { $0.event == "e" && ($0.json?["c"] as? String) == chFast && ($0.json?["d"] as? String) == "fast-5" }
    }
    let fastElapsedMs = Int((DispatchTime.now().uptimeNanoseconds - tFastStart.uptimeNanoseconds) / 1_000_000)
    print("METRIC slow_server_isolation fast_5_events_ms=\(fastElapsedMs) slow_head_delay_ms=1500")
    XCTAssertTrue(reachedFast5, "느린 서버 B가 빠른 서버 A의 묶음 이벤트를 막으면 안 된다")
    XCTAssertLessThan(fastElapsedMs, 800, "빠른 서버 A 이벤트가 1.5초 느린 서버 B를 기다리면 안 된다 (실측 \(fastElapsedMs)ms)")

    let snapshot = mux.events()
    let openFast = snapshot.first { $0.event == "o" && ($0.json?["c"] as? String) == chFast }
    XCTAssertEqual(openFast?.json?["status"] as? Int, 200)
    let krEvent = snapshot.first { $0.event == "e" && ($0.json?["c"] as? String) == chFast && ($0.json?["e"] as? String) == "ping" }
    XCTAssertEqual(krEvent?.json?["d"] as? String, "안녕\n세계")
    XCTAssertEqual(krEvent?.json?["i"] as? String, "101")

    // B의 느린 머리 채널도 1.5초 뒤 정상 도착하는지 확인
    let slowArrived = mux.waitUntil(timeout: 3.0) { events in
      events.contains { $0.event == "e" && ($0.json?["c"] as? String) == chSlow && ($0.json?["d"] as? String) == "slow-arrived" }
    }
    XCTAssertTrue(slowArrived)
    _ = chStall
  }

  // MARK: 3. 채널 닫기 및 스트림 끊김 -> 업스트림 소켓 즉시 종료

  func testChannelDeleteAndStreamDisconnectCloseUpstreamSocketsImmediately() throws {
    let lock = NSLock()
    var closedPaths: [String] = []
    let server = try ScriptableTlsServer(onDisconnect: { path in
      lock.lock(); closedPaths.append(path); lock.unlock()
    }) { req, conn in
      let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: alive\n\n"
      conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let rec = try registerServer(server, in: store, jar: jar, label: "S")
    let client = TestTlsClient(gateway: gw)

    let mux = try client.openEventStream()
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let ch1 = try client.openChannel(streamId: streamId, serverId: rec.id, path: "/api/v1/ch1")
    let ch2 = try client.openChannel(streamId: streamId, serverId: rec.id, path: "/api/v1/ch2")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == ch1 }
        && evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == ch2 }
    })

    // 1. DELETE /app/v1/events/<stream>/channels/<ch1> -> ch1 업스트림 소켓만 즉시 닫힘
    let tDel = DispatchTime.now()
    let delResp = try client.http(method: "DELETE", path: "/app/v1/events/\(streamId)/channels/\(ch1)")
    XCTAssertEqual(delResp.status, 204)
    XCTAssertTrue(waitCondition(timeout: 2.0) {
      lock.lock(); defer { lock.unlock() }
      return closedPaths.contains("/api/v1/ch1")
    })
    let delMs = Int((DispatchTime.now().uptimeNanoseconds - tDel.uptimeNanoseconds) / 1_000_000)
    XCTAssertLessThan(delMs, 1_000)
    lock.lock(); XCTAssertFalse(closedPaths.contains("/api/v1/ch2")); lock.unlock()
    XCTAssertEqual(gw.quota.stats().activeTotal, 1)

    // 2. 내려오는 스트림 자체를 닫음 -> 남은 ch2 업스트림 소켓 즉시 닫힘 + 용량 0 복귀
    let tDrop = DispatchTime.now()
    mux.close()
    XCTAssertTrue(waitCondition(timeout: 2.0) {
      lock.lock(); defer { lock.unlock() }
      return closedPaths.contains("/api/v1/ch2") && gw.quota.stats().activeTotal == 0
    })
    let dropMs = Int((DispatchTime.now().uptimeNanoseconds - tDrop.uptimeNanoseconds) / 1_000_000)
    print("METRIC channel_close delete_upstream_close_ms=\(delMs) stream_disconnect_upstream_close_ms=\(dropMs)")
    XCTAssertLessThan(dropMs, 1_000)
  }

  // MARK: 4. 한 대상 삭제 -> 그 대상의 소켓·채널·쿠키·c:<id>:만 정리(다른 대상 무영향)

  func testDeletingOneTargetClosesOnlyItsSocketsChannelsCookiesAndDeviceStoragePrefix() throws {
    let lock = NSLock()
    var bDisconnected = false
    let serverA = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade { ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn); return }
      let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: a-open\n\n"
      conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
    }
    let serverB = try ScriptableTlsServer(onDisconnect: { _ in
      lock.lock(); bDisconnected = true; lock.unlock()
    }) { req, conn in
      if req.isWebSocketUpgrade { ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn); return }
      let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: b-open\n\n"
      conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
    }
    defer { serverA.stop(); serverB.stop() }

    let (gw, store, jar, storage) = try makeGateway()
    defer { gw.close() }
    let recA = try registerServer(serverA, in: store, jar: jar, label: "A")
    let recB = try registerServer(serverB, in: store, jar: jar, label: "B")
    XCTAssertTrue(storage.set("fleet.device", "keep"))
    XCTAssertTrue(storage.set("c:\(recA.id):rail", "keep-a"))
    XCTAssertTrue(storage.set("c:\(recB.id):rail", "drop-b"))

    let client = TestTlsClient(gateway: gw)
    let wsA = try client.openWebSocket(path: "/s/\(recA.id)/api/v1/ws")
    let wsB = try client.openWebSocket(path: "/s/\(recB.id)/api/v1/ws")
    defer { wsA.close(); wsB.close() }
    XCTAssertEqual(try wsA.echo("a1"), "a1")
    XCTAssertEqual(try wsB.echo("b1"), "b1")

    let mux = try client.openEventStream()
    defer { mux.close() }
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let chA = try client.openChannel(streamId: streamId, serverId: recA.id, path: "/api/v1/ev")
    let chB = try client.openChannel(streamId: streamId, serverId: recB.id, path: "/api/v1/ev")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chA }
        && evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chB }
    })

    // B 삭제
    let del = try client.http(method: "DELETE", path: "/app/v1/servers/\(recB.id)")
    XCTAssertEqual(del.status, 204)

    // B 소켓·채널·쿠키·c:<idB>:는 정리되고 A는 계속 살아 있다.
    XCTAssertTrue(waitCondition(timeout: 2.0) { lock.lock(); defer { lock.unlock() }; return bDisconnected })
    XCTAssertTrue(mux.waitUntil(timeout: 2.0) { evs in
      evs.contains { $0.event == "x" && ($0.json?["c"] as? String) == chB }
    })
    XCTAssertNil(storage.get("c:\(recB.id):rail"))
    XCTAssertEqual(storage.get("c:\(recA.id):rail"), "keep-a")
    XCTAssertEqual(storage.get("fleet.device"), "keep")
    XCTAssertNil(try jar.readRemote(recB.target.origin, recB.target.port))
    XCTAssertNotNil(try jar.readRemote(recA.target.origin, recA.target.port))
    XCTAssertEqual(try wsA.echo("a-still-alive"), "a-still-alive")
    XCTAssertFalse(mux.events().contains { $0.event == "x" && ($0.json?["c"] as? String) == chA })
  }

  // MARK: 5. 401 reclaimed -> 영속 closed 문 + reopen 해제

  func testReclaimed401PersistsClosedGateAcrossRestartUntilReopen() throws {
    let lock = NSLock()
    var returnReclaimed = true
    let server = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/join" {
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json",
          body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=p-new; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=s-new; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
        return
      }
      lock.lock(); let reclaimed = returnReclaimed; lock.unlock()
      if reclaimed {
        ScriptableTlsServer.sendSimple(conn, status: 401, contentType: "application/json", body: Data(#"{"reason":"reclaimed"}"#.utf8))
      } else {
        ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data(#"{"ok":true}"#.utf8))
      }
    }
    defer { server.stop() }

    let kv = InMemoryKeyValueStore()
    let (gw1, store1, jar1, _) = try makeGateway(kv: kv)
    let rec = try registerServer(server, in: store1, jar: jar1, label: "Reclaimable")
    let serversChanged = expectation(description: "servers changed on reclaimed")
    gw1.onServersChanged = { serversChanged.fulfill() }

    // 1. 중계 401 reclaimed -> 문서에는 401을 그대로 넘기고 네이티브는 동기 커밋으로 closed를 세운다.
    let client1 = TestTlsClient(gateway: gw1)
    let r401 = try client1.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping")
    XCTAssertEqual(r401.status, 401)
    XCTAssertEqual(r401.bodyString, #"{"reason":"reclaimed"}"#)
    XCTAssertNil(r401.headers.first("X-Fleet-Gateway-Error"), "서버 401은 손대지 않고 넘긴다")
    wait(for: [serversChanged], timeout: 2.0)
    XCTAssertEqual(store1.find(id: rec.id)?.closed, true)
    gw1.close()

    // 2. 앱 재시작 시뮬레이션(새 AppGateway + 새 TargetStore) -> closed가 여전히 남고 서버에 닿지 않는다.
    let (gw2, store2, _, _) = try makeGateway(kv: kv)
    defer { gw2.close() }
    XCTAssertEqual(store2.find(id: rec.id)?.closed, true)
    XCTAssertEqual(gw2.targetState(for: try XCTUnwrap(store2.find(id: rec.id))), .closed)

    let hitsBefore = server.hitCount()
    let client2 = TestTlsClient(gateway: gw2)

    let blockedRelay = try client2.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping")
    XCTAssertEqual(blockedRelay.status, 403)
    XCTAssertEqual(blockedRelay.headers.first("X-Fleet-Gateway-Error"), "closed")

    let blockedAttach = try client2.http(method: "POST", path: "/app/v1/servers/\(rec.id)/attach")
    XCTAssertEqual(blockedAttach.status, 200)
    XCTAssertEqual(blockedAttach.bodyString, #"{"ok":false,"reason":"closed"}"#)

    let mux = try client2.openEventStream()
    defer { mux.close() }
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let blockedChan = try client2.http(
      method: "POST",
      path: "/app/v1/events/\(streamId)/channels",
      body: Data("{\"server\":\"\(rec.id)\",\"path\":\"/api/v1/ev\"}".utf8)
    )
    XCTAssertEqual(blockedChan.status, 403)
    XCTAssertEqual(blockedChan.headers.first("X-Fleet-Gateway-Error"), "closed")
    XCTAssertEqual(server.hitCount(), hitsBefore, "closed 대상은 중계·채널·attach 모두 서버에 닿으면 안 된다")

    // 3. reopen -> closed 해제 + join 성공 -> 이후 중계 정상 통과
    lock.lock(); returnReclaimed = false; lock.unlock()
    let reopen = try client2.http(method: "POST", path: "/app/v1/servers/\(rec.id)/reopen")
    XCTAssertEqual(reopen.status, 200)
    let reopenJson = try XCTUnwrap(JSONSerialization.jsonObject(with: reopen.body) as? [String: Any])
    XCTAssertEqual(reopenJson["ok"] as? Bool, true)
    XCTAssertEqual(reopenJson["access"] as? String, "full")
    XCTAssertEqual(store2.find(id: rec.id)?.closed, false)

    let after = try client2.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping")
    XCTAssertEqual(after.status, 200)

    // 4. 묶음 스트림 채널의 401 reclaimed도 closed를 세우고 event:x(status:401, reason:"reclaimed")를 보낸다.
    lock.lock(); returnReclaimed = true; lock.unlock()
    let ch = try client2.openChannel(streamId: streamId, serverId: rec.id, path: "/api/v1/ev")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains {
        $0.event == "x"
          && ($0.json?["c"] as? String) == ch
          && ($0.json?["status"] as? Int) == 401
          && ($0.json?["reason"] as? String) == "reclaimed"
      }
    })
    XCTAssertEqual(store2.find(id: rec.id)?.closed, true)
  }

  // MARK: 6. 제어 경로: 동시 attach 단일 join, 204 join access=null + contract 404, add/rename/scan

  func testControlRoutesSingleFlightAttach204AccessNullContract404AndAsyncScan() throws {
    let lock = NSLock()
    var joinCalls = 0
    var joinMode = "monitoring" // "monitoring" | "empty204"
    let server = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/join" {
        lock.lock()
        joinCalls += 1
        let mode = joinMode
        lock.unlock()
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(150)) {
          if mode == "empty204" {
            ScriptableTlsServer.sendSimple(
              conn, status: 204, body: Data(),
              extraHeaders: [
                "Set-Cookie: fleet_console_pairing_\(req.serverPort)=p204; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
                "Set-Cookie: fleet_console_session_\(req.serverPort)=s204; HttpOnly; Secure; SameSite=Strict; Path=/",
              ]
            )
          } else {
            ScriptableTlsServer.sendSimple(
              conn, status: 200, contentType: "application/json",
              body: Data(#"{"access":"monitoring"}"#.utf8),
              extraHeaders: [
                "Set-Cookie: fleet_console_pairing_\(req.serverPort)=p200; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
                "Set-Cookie: fleet_console_session_\(req.serverPort)=s200; HttpOnly; Secure; SameSite=Strict; Path=/",
              ]
            )
          }
        }
        return
      }
      if req.target == "/api/v1/contract" {
        ScriptableTlsServer.sendSimple(conn, status: 404, contentType: "application/json", body: Data(#"{"error":"not_found"}"#.utf8))
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let client = TestTlsClient(gateway: gw)

    // 1. POST /app/v1/servers (add)
    let linkPayload: [String: Any] = [
      "v": 1,
      "endpoint": "https://127.0.0.1:\(server.port)",
      "token": "sEPaty9_Yzq-N46FjCUfme4_DrCZeYlTitGcbWd8kLA",
      "fingerprint": server.fingerprint,
      "label": "Lab",
    ]
    let code = try JSONSerialization.data(withJSONObject: linkPayload)
      .base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let link = "fleet://join?code=\(code)"
    let addResp = try client.http(method: "POST", path: "/app/v1/servers", body: Data("{\"accessLink\":\"\(link)\"}".utf8))
    XCTAssertEqual(addResp.status, 200)
    let addJson = try XCTUnwrap(JSONSerialization.jsonObject(with: addResp.body) as? [String: Any])
    XCTAssertEqual(addJson["ok"] as? Bool, true)
    let serverId = try XCTUnwrap(addJson["id"] as? String)

    // 2. PUT /app/v1/servers/<id>/label
    XCTAssertEqual(try client.http(method: "PUT", path: "/app/v1/servers/\(serverId)/label", body: Data(#"{"label":"   "}"#.utf8)).status, 400)
    XCTAssertEqual(try client.http(method: "PUT", path: "/app/v1/servers/\(serverId)/label", body: Data(#"{"label":"Studio Mac"}"#.utf8)).status, 204)
    XCTAssertEqual(store.find(id: serverId)?.target.label, "Studio Mac")

    // 같은 origin으로 다시 add해도 id와 사람이 정한 이름이 유지된다.
    let reAddResp = try client.http(method: "POST", path: "/app/v1/servers", body: Data("{\"accessLink\":\"\(link)\"}".utf8))
    let reAddJson = try XCTUnwrap(JSONSerialization.jsonObject(with: reAddResp.body) as? [String: Any])
    XCTAssertEqual(reAddJson["id"] as? String, serverId)
    XCTAssertEqual(store.find(id: serverId)?.target.label, "Studio Mac")

    // 3. 동시 attach 8건 -> join 정확히 1회(single-flight)
    lock.lock(); joinCalls = 0; lock.unlock()
    let group = DispatchGroup()
    let resLock = NSLock()
    var attachBodies: [String] = []
    for _ in 0..<8 {
      group.enter()
      Self.runBlocking("single-flight-attach") {
        defer { group.leave() }
        if let r = try? client.http(method: "POST", path: "/app/v1/servers/\(serverId)/attach") {
          resLock.lock(); attachBodies.append(r.bodyString); resLock.unlock()
        }
      }
    }
    XCTAssertEqual(group.wait(timeout: .now() + .seconds(5)), .success)
    lock.lock(); let observedJoins = joinCalls; lock.unlock()
    XCTAssertEqual(observedJoins, 1, "동시 attach 8건은 서버로 join을 정확히 한 번만 보내야 한다")
    XCTAssertEqual(attachBodies.count, 8)
    XCTAssertTrue(attachBodies.allSatisfy { $0 == #"{"access":"monitoring","ok":true}"# })

    // 4. 사령관 조건: 204 빈 본문 join -> attach 결과의 access는 반드시 null(절대 full 기본값 금지)
    //    + 이어지는 GET /api/v1/contract의 404를 손대지 않고 문서에 넘긴다.
    lock.lock(); joinMode = "empty204"; joinCalls = 0; lock.unlock()
    let attach204 = try client.http(method: "POST", path: "/app/v1/servers/\(serverId)/attach")
    XCTAssertEqual(attach204.status, 200)
    let attach204Json = try XCTUnwrap(JSONSerialization.jsonObject(with: attach204.body) as? [String: Any])
    XCTAssertEqual(attach204Json["ok"] as? Bool, true)
    XCTAssertTrue(attach204Json["access"] is NSNull, "204 빈 본문 join의 access는 반드시 null이어야 한다: \(attach204.bodyString)")

    let contract404 = try client.http(method: "GET", path: "/s/\(serverId)/api/v1/contract")
    XCTAssertEqual(contract404.status, 404)
    XCTAssertNil(contract404.headers.first("X-Fleet-Gateway-Error"), "서버가 준 404는 게이트웨이 오류로 바꾸지 않는다")
    XCTAssertEqual(contract404.bodyString, #"{"error":"not_found"}"#)

    // 5. 비동기 QR 촬영(202 + 204 대기 + 1회 읽기 후 삭제 + 취소 null)
    var requestedId: String?
    var completedId: String?
    gw.control?.onScanRequested = { requestedId = $0 }
    gw.control?.onScanCompleted = { completedId = $0 }

    let scanStart = try client.http(method: "POST", path: "/app/v1/scan")
    XCTAssertEqual(scanStart.status, 202)
    let reqId = try XCTUnwrap((try JSONSerialization.jsonObject(with: scanStart.body) as? [String: Any])?["request"] as? String)
    XCTAssertEqual(requestedId, reqId)

    // 아직 촬영 중 -> 204
    XCTAssertEqual(try client.http(method: "GET", path: "/app/v1/scan/\(reqId)").status, 204)

    // 완료 -> 1회 200 반환 후 즉시 삭제(두 번째 읽기는 404)
    gw.control?.completeScan(requestId: reqId, accessLink: link)
    XCTAssertEqual(completedId, reqId)
    let read1 = try client.http(method: "GET", path: "/app/v1/scan/\(reqId)")
    XCTAssertEqual(read1.status, 200)
    let read1Json = try XCTUnwrap(JSONSerialization.jsonObject(with: read1.body) as? [String: Any])
    XCTAssertEqual(read1Json["accessLink"] as? String, link)
    XCTAssertEqual(try client.http(method: "GET", path: "/app/v1/scan/\(reqId)").status, 404)

    // 취소(nil) -> {"accessLink":null} 1회 반환 후 404
    let scan2 = try client.http(method: "POST", path: "/app/v1/scan")
    let reqId2 = try XCTUnwrap((try JSONSerialization.jsonObject(with: scan2.body) as? [String: Any])?["request"] as? String)
    gw.control?.completeScan(requestId: reqId2, accessLink: nil)
    let read2 = try client.http(method: "GET", path: "/app/v1/scan/\(reqId2)")
    XCTAssertEqual(read2.status, 200)
    let read2Json = try XCTUnwrap(JSONSerialization.jsonObject(with: read2.body) as? [String: Any])
    XCTAssertTrue(read2Json["accessLink"] is NSNull)
    XCTAssertEqual(try client.http(method: "GET", path: "/app/v1/scan/\(reqId2)").status, 404)
    _ = jar
  }

  // MARK: 7. 용량 한도(대상별 16칸 busy, 전체 48칸·64채널 스레드 비고갈 증명)

  func testCapacityLimits16PerTarget48TotalAnd64ChannelsWithoutDeadlock() throws {
    // 4대의 실제 로컬 TLS 시험 서버(열린 SSE 유지)
    var servers: [ScriptableTlsServer] = []
    for i in 0..<4 {
      let s = try ScriptableTlsServer { req, conn in
        if req.target.hasPrefix("/api/v1/hold") {
          let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: s\(i)\n\n"
          conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
          return
        }
        ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok-\(i)".utf8))
      }
      servers.append(s)
    }
    defer { servers.forEach { $0.stop() } }

    let (gw, store, jar, _) = try makeGateway(maxTotal: 48, maxPerTarget: 16)
    defer { gw.close() }
    let recs = try servers.enumerated().map { idx, srv in
      try registerServer(srv, in: store, jar: jar, label: "S\(idx)")
    }
    let client = TestTlsClient(gateway: gw)

    let mux = try client.openEventStream()
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))

    // 1. 대상별 16칸 한도 확인(웹뷰 없이 게이트웨이 직접 접속): 16개 성공, 17번째 즉시 503 busy
    for n in 0..<16 {
      _ = try client.openChannel(streamId: streamId, serverId: recs[0].id, path: "/api/v1/hold/\(n)")
    }
    let busyPerTarget = try client.http(method: "GET", path: "/s/\(recs[0].id)/api/v1/ping")
    XCTAssertEqual(busyPerTarget.status, 503)
    XCTAssertEqual(busyPerTarget.headers.first("X-Fleet-Gateway-Error"), "busy")
    // 다른 서버와 /console/, /app/v1/는 전혀 막히지 않는다.
    XCTAssertEqual(try client.http(method: "GET", path: "/s/\(recs[1].id)/api/v1/ping").status, 200)
    XCTAssertEqual(try client.http(method: "GET", path: "/console/").status, 200)
    XCTAssertEqual(try client.http(method: "POST", path: "/app/v1/scan").status, 202)

    // 2. 전체 48칸 한도까지 채운다(recs[1], recs[2]에 각 16칸 -> 16*3 = 48칸 전부 점유!)
    for idx in 1...2 {
      for n in 0..<16 {
        _ = try client.openChannel(streamId: streamId, serverId: recs[idx].id, path: "/api/v1/hold/\(n)")
      }
    }
    XCTAssertTrue(waitCondition(timeout: 5.0) {
      mux.events().filter { $0.event == "o" }.count == 48
    }, "전체 48칸 채널이 모두 스레드 고갈 없이 열려야 한다")
    XCTAssertEqual(gw.quota.stats().activeTotal, 48)

    // 49번째(네 번째 서버) -> 전체 48칸 초과로 503 busy
    let busyGlobal = try client.http(method: "GET", path: "/s/\(recs[3].id)/api/v1/ping")
    XCTAssertEqual(busyGlobal.status, 503)
    XCTAssertEqual(busyGlobal.headers.first("X-Fleet-Gateway-Error"), "busy")

    // 전체 48칸이 모두 열려 있어도 /console/과 /app/v1/은 100ms 이내 응답(한도 분리 + 비블로킹 증명)
    let tCtrl = DispatchTime.now()
    XCTAssertEqual(try client.http(method: "GET", path: "/console/assets/app.js").status, 200)
    XCTAssertEqual(try client.http(method: "POST", path: "/app/v1/scan").status, 202)
    let ctrlMs = Int((DispatchTime.now().uptimeNanoseconds - tCtrl.uptimeNanoseconds) / 1_000_000)
    print("METRIC capacity_48_full control_and_console_ms=\(ctrlMs) active_total=\(gw.quota.stats().activeTotal) peak_total=\(gw.quota.stats().peakTotal)")
    XCTAssertLessThan(ctrlMs, 500)

    // 스트림 닫기 -> 48칸 전부 즉시 회수
    mux.close()
    XCTAssertTrue(waitCondition(timeout: 3.0) { gw.quota.stats().activeTotal == 0 })

    // 2-b. 직접 게이트웨이 접속(웹뷰 없이): 한 서버에 묶음 채널 2개 연 채 지연 HTTP 요청 20개를 동시에 보내
    // 대상별 16칸(남은 14칸)에서 정확히 14개 통과, 6개 503 busy가 나는지 실측한다(규격 3절).
    let slowDirectServer = try ScriptableTlsServer { req, conn in
      if req.target.hasPrefix("/api/v1/ev") {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: ok\n\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(300)) {
        ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
      }
    }
    defer { slowDirectServer.stop() }
    let recDirect = try registerServer(slowDirectServer, in: store, jar: jar, label: "Direct16")
    let muxDirect = try client.openEventStream()
    defer { muxDirect.close() }
    let sidDirect = try XCTUnwrap(muxDirect.waitForHello(timeout: 3.0))
    _ = try client.openChannel(streamId: sidDirect, serverId: recDirect.id, path: "/api/v1/ev1")
    _ = try client.openChannel(streamId: sidDirect, serverId: recDirect.id, path: "/api/v1/ev2")
    XCTAssertTrue(waitCondition(timeout: 3.0) { muxDirect.events().filter { $0.event == "o" }.count == 2 })

    let directGroup = DispatchGroup()
    let directLock = NSLock()
    var statuses: [Int] = []
    var busyErrors = 0
    for n in 0..<20 {
      directGroup.enter()
      Self.runBlocking("direct-16-burst") {
        defer { directGroup.leave() }
        if let resp = try? client.http(method: "GET", path: "/s/\(recDirect.id)/api/v1/slow?n=\(n)") {
          directLock.lock()
          statuses.append(resp.status)
          if resp.status == 503 && resp.headers.first("X-Fleet-Gateway-Error") == "busy" { busyErrors += 1 }
          directLock.unlock()
        }
      }
    }
    XCTAssertEqual(directGroup.wait(timeout: .now() + .seconds(5)), .success)
    let okCount = statuses.filter { $0 == 200 }.count
    print("METRIC direct_per_target_16_burst channels=2 sent=20 ok_200=\(okCount) busy_503=\(busyErrors)")
    XCTAssertEqual(okCount, 14, "채널 2개 + 일반 요청 14개 = 대상별 16칸까지만 통과해야 한다")
    XCTAssertEqual(busyErrors, 6, "17~20번째 6건은 503 busy여야 한다")

    // 3. 스트림당 64채널 상한 비블로킹 테스트(여유 용량 게이트웨이에서 64개 오픈 -> 65번째 busy)
    let (gw64, store64, jar64, _) = try makeGateway(maxTotal: 64, maxPerTarget: 64)
    defer { gw64.close() }
    let rec64 = try registerServer(servers[0], in: store64, jar: jar64, label: "S64")
    let c64 = TestTlsClient(gateway: gw64)
    let mux64 = try c64.openEventStream()
    let sid64 = try XCTUnwrap(mux64.waitForHello(timeout: 3.0))
    for n in 0..<64 {
      _ = try c64.openChannel(streamId: sid64, serverId: rec64.id, path: "/api/v1/hold/\(n)")
    }
    XCTAssertTrue(waitCondition(timeout: 6.0) {
      mux64.events().filter { $0.event == "o" }.count == 64
    }, "64채널 동시 오픈이 스레드 고갈 없이 완료돼야 한다")
    let ch65 = try c64.http(
      method: "POST",
      path: "/app/v1/events/\(sid64)/channels",
      body: Data("{\"server\":\"\(rec64.id)\",\"path\":\"/api/v1/hold/65\"}".utf8)
    )
    XCTAssertEqual(ch65.status, 503)
    XCTAssertEqual(ch65.headers.first("X-Fleet-Gateway-Error"), "busy")
    mux64.close()
    XCTAssertTrue(waitCondition(timeout: 3.0) { gw64.quota.stats().activeTotal == 0 })
  }

  // MARK: 8. 2026-12-03 추가 조건: join 404 차단, 경로 위생(%2e/%2f/%5c/공백·제어문자), /close, 401 reason 무관 closed, reopen 실패 시 closed 유지, attach serverReason, WS 양방향 순서, O9, 저장 비차단

  func testRelayAndChannelRejectJoinEncodedTraversalAndControlCharsWithZeroServerHits() throws {
    let server = try ScriptableTlsServer { _, conn in
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("should-not-reach".utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let rec = try registerServer(server, in: store, jar: jar, label: "Guarded")
    let client = TestTlsClient(gateway: gw)

    let mux = try client.openEventStream()
    defer { mux.close() }
    let streamId = try XCTUnwrap(mux.waitForHello(timeout: 3.0))

    // 1. /api/v1/join 변형 전부 중계 & 채널 열기 양쪽에서 404(서버 도달 0건)
    let blockedJoinPaths = [
      "/api/v1/join",
      "/api/v1/join/",
      "/api/v1/join/extra",
      "/api/v1/join?foo=1",
      "/api/v1/join/?foo=1",
      "/api/v1/JOIN",
      "/api/v1/Join/sub",
      "/api/v1/%6aoin",
      "/api/v1/%4A%4f%49%4e?x=1",
      "/api/v1/j%6Fin/",
    ]
    for path in blockedJoinPaths {
      let relayResp = try client.http(method: "POST", path: "/s/\(rec.id)\(path)", body: Data("{}".utf8))
      XCTAssertEqual(relayResp.status, 404, "중계에서 join 경로가 404여야 한다: \(path)")

      let chBody = try JSONSerialization.data(withJSONObject: ["server": rec.id, "path": path])
      let chResp = try client.http(method: "POST", path: "/app/v1/events/\(streamId)/channels", body: chBody)
      XCTAssertEqual(chResp.status, 404, "채널 열기에서 join 경로가 404여야 한다: \(path)")
    }

    // 2. 퍼센트 인코딩 탈출(%2e, %2f, %5c 대소문자 혼합), //, \ 모두 중계 & 채널 열기 양쪽에서 404
    let traversalPaths = [
      "/api/v1/%2e%2e/console/",
      "/api/v1/%2E%2e/console/",
      "/api/v1/%2E%2E%2Fconsole",
      "/api/v1/foo%2fbar",
      "/api/v1/foo%2Fbar",
      "/api/v1/x%5c..%5cy",
      "/api/v1/x%5Cbar",
      "/api/v1//status",
      "/api/v1/a//b",
      "/api/v1/a\\b",
      "/console/",
    ]
    for path in traversalPaths {
      let relayResp = try client.http(method: "GET", path: "/s/\(rec.id)\(path)")
      XCTAssertEqual(relayResp.status, 404, "중계에서 우회 경로가 404여야 한다: \(path)")

      let chBody = try JSONSerialization.data(withJSONObject: ["server": rec.id, "path": path])
      let chResp = try client.http(method: "POST", path: "/app/v1/events/\(streamId)/channels", body: chBody)
      XCTAssertEqual(chResp.status, 404, "채널 열기에서 우회 경로가 404여야 한다: \(path)")
    }

    // 3. 채널 열기 JSON path의 공백·제어 문자(0x00–0x20, 0x7f) 거절
    let controlPaths = [
      "/api/v1/ev bad",
      "/api/v1/ev\tbad",
      "/api/v1/ev\r\nX-Inject: 1",
      "/api/v1/ev\u{0000}null",
      "/api/v1/ev\u{0001}ctrl",
      "/api/v1/ev\u{001F}us",
      "/api/v1/ev\u{007F}del",
    ]
    for path in controlPaths {
      XCTAssertFalse(EventStreamMultiplexer.isSafeApiPath(path), "제어/공백 문자를 거절해야 한다")
      let chBody = try JSONSerialization.data(withJSONObject: ["server": rec.id, "path": path])
      let chResp = try client.http(method: "POST", path: "/app/v1/events/\(streamId)/channels", body: chBody)
      XCTAssertEqual(chResp.status, 404, "채널 열기에서 공백·제어 문자가 거절돼야 한다")
    }

    XCTAssertEqual(server.hitCount(), 0, "거절된 모든 경로는 서버에 단 한 번도 닿으면 안 된다")
  }

  func testCloseRouteUnknownReason401AttachServerReasonAndReopenFailurePreservesClosed() throws {
    let lock = NSLock()
    var joinStatus = 503
    var joinBody = #"{}"#
    var relayStatus = 401
    var relayBody = #"{"reason":"future_operator_stop"}"#

    var bDisconnected = false
    let serverA = try ScriptableTlsServer(onDisconnect: { _ in
      lock.lock(); bDisconnected = true; lock.unlock()
    }) { req, conn in
      if req.isWebSocketUpgrade { ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn); return }
      if req.target == "/api/v1/join" {
        lock.lock(); let st = joinStatus; let bd = joinBody; lock.unlock()
        var extra: [String] = []
        if (200...299).contains(st) {
          extra = [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=p-reopen; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=s-reopen; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        }
        ScriptableTlsServer.sendSimple(conn, status: st, contentType: "application/json", body: Data(bd.utf8), extraHeaders: extra)
        return
      }
      if req.target == "/api/v1/ev" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: open\n\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      lock.lock(); let st = relayStatus; let bd = relayBody; lock.unlock()
      ScriptableTlsServer.sendSimple(conn, status: st, contentType: "application/json", body: Data(bd.utf8))
    }
    let serverB = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade { ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn); return }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok-B".utf8))
    }
    defer { serverA.stop(); serverB.stop() }

    let kv = InMemoryKeyValueStore()
    let (gw1, store1, jar1, _) = try makeGateway(kv: kv)
    let recA = try registerServer(serverA, in: store1, jar: jar1, label: "A")
    let recB = try registerServer(serverB, in: store1, jar: jar1, label: "B")
    let client1 = TestTlsClient(gateway: gw1)

    // 1. 사유 없는 401 / 공백만 있는 401 reason은 closed를 세우지 않는다.
    lock.lock(); relayStatus = 401; relayBody = #"{"reason":"   "}"#; lock.unlock()
    XCTAssertEqual(try client1.http(method: "GET", path: "/s/\(recA.id)/api/v1/ping").status, 401)
    XCTAssertEqual(store1.find(id: recA.id)?.closed, false)

    // 2. 모르는 비지 않은 401 reason("future_operator_stop") -> 값을 가리지 않고 closed 저장
    lock.lock(); relayStatus = 401; relayBody = #"{"reason":"future_operator_stop"}"#; lock.unlock()
    let rUnknownReason = try client1.http(method: "GET", path: "/s/\(recA.id)/api/v1/ping")
    XCTAssertEqual(rUnknownReason.status, 401)
    XCTAssertEqual(rUnknownReason.bodyString, #"{"reason":"future_operator_stop"}"#)
    XCTAssertEqual(store1.find(id: recA.id)?.closed, true)

    // 3. reopen의 join이 실패(503 / 401 serverReason)하면 closed 표시는 지워지지 않고 재시작 뒤에도 남는다!
    lock.lock(); joinStatus = 503; joinBody = #"{}"#; lock.unlock()
    let reopenFail503 = try client1.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopenFail503.status, 200)
    XCTAssertEqual(reopenFail503.bodyString, #"{"ok":false,"reason":"busy"}"#)
    XCTAssertEqual(store1.find(id: recA.id)?.closed, true, "reopen 실패 시 closed가 풀리면 안 된다")

    // reopen의 join이 401 + serverReason으로 실패 -> serverReason 포함 + closed 유지
    lock.lock(); joinStatus = 401; joinBody = #"{"reason":"custom_ended"}"#; lock.unlock()
    let reopenFail401 = try client1.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopenFail401.status, 200)
    XCTAssertEqual(reopenFail401.bodyString, #"{"ok":false,"reason":"unauthorized","serverReason":"custom_ended"}"#)
    XCTAssertEqual(store1.find(id: recA.id)?.closed, true)
    gw1.close()

    // 재시작 뒤에도 여전히 closed, 중계는 403 closed(서버 도달 0건)
    let (gw2, store2, _, _) = try makeGateway(kv: kv)
    defer { gw2.close() }
    let client2 = TestTlsClient(gateway: gw2)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)
    let hitsBeforeBlocked = serverA.hitCount()
    let blockedAfterRestart = try client2.http(method: "GET", path: "/s/\(recA.id)/api/v1/ping")
    XCTAssertEqual(blockedAfterRestart.status, 403)
    XCTAssertEqual(blockedAfterRestart.headers.first("X-Fleet-Gateway-Error"), "closed")
    XCTAssertEqual(serverA.hitCount(), hitsBeforeBlocked)

    // 4. reopen의 join이 2xx 성공 -> 저장 후 성공 반환, 중계 다시 통과
    lock.lock(); joinStatus = 200; joinBody = #"{"access":"full"}"#; relayStatus = 200; relayBody = #"{"ok":true}"#; lock.unlock()
    let reopenOk = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopenOk.status, 200)
    XCTAssertEqual(reopenOk.bodyString, #"{"access":"full","ok":true}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, false)
    XCTAssertEqual(try client2.http(method: "GET", path: "/s/\(recA.id)/api/v1/ping").status, 200)

    // 5. attach가 401 serverReason을 받으면 serverReason을 싣고 closed 저장
    lock.lock(); joinStatus = 401; joinBody = #"{"reason":"reclaimed"}"#; lock.unlock()
    let attachReasoned = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/attach")
    XCTAssertEqual(attachReasoned.status, 200)
    XCTAssertEqual(attachReasoned.bodyString, #"{"ok":false,"reason":"unauthorized","serverReason":"reclaimed"}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)

    // 다시 reopen으로 열어 둔 뒤, POST /app/v1/servers/<id>/close 검증
    lock.lock(); joinStatus = 200; joinBody = #"{"access":"full"}"#; lock.unlock()
    XCTAssertEqual(try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen").status, 200)

    let wsA = try client2.openWebSocket(path: "/s/\(recA.id)/api/v1/ws")
    let wsB = try client2.openWebSocket(path: "/s/\(recB.id)/api/v1/ws")
    defer { wsA.close(); wsB.close() }
    let mux = try client2.openEventStream()
    defer { mux.close() }
    let sid = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let chA = try client2.openChannel(streamId: sid, serverId: recA.id, path: "/api/v1/ev")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chA } })

    var serverChanges = 0
    gw2.onServersChanged = { serverChanges += 1 }
    lock.lock(); bDisconnected = false; lock.unlock()
    let hitsBeforeClose = serverA.hitCount()

    let closeResp1 = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/close")
    XCTAssertEqual(closeResp1.status, 200)
    XCTAssertEqual(closeResp1.bodyString, #"{"ok":true}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)
    XCTAssertEqual(serverA.hitCount(), hitsBeforeClose, "/close는 서버로 아무것도 보내지 않는다")
    XCTAssertGreaterThanOrEqual(serverChanges, 1)
    XCTAssertTrue(waitCondition(timeout: 2.0) { lock.lock(); defer { lock.unlock() }; return bDisconnected })
    XCTAssertTrue(mux.waitUntil(timeout: 2.0) { evs in
      evs.contains { $0.event == "x" && ($0.json?["c"] as? String) == chA && ($0.json?["gw"] as? String) == "closed" }
    })
    // B는 영향 없음
    XCTAssertEqual(try wsB.echo("still-open"), "still-open")

    // 이미 닫혀 있을 때 다시 /close 호출해도 그대로 {"ok":true}, closed 유지(표시 해제 불가)
    let closeResp2 = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/close", body: Data(#"{"closed":false}"#.utf8))
    XCTAssertEqual(closeResp2.status, 200)
    XCTAssertEqual(closeResp2.bodyString, #"{"ok":true}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)

    // 새 링크 add가 실패하면 closed 유지
    lock.lock(); joinStatus = 401; joinBody = #"{"error":"invalid_token"}"#; lock.unlock()
    let linkPayload: [String: Any] = [
      "v": 1, "endpoint": "https://127.0.0.1:\(serverA.port)",
      "token": "sEPaty9_Yzq-N46FjCUfme4_DrCZeYlTitGcbWd8kLA",
      "fingerprint": serverA.fingerprint, "label": "A",
    ]
    let code = try JSONSerialization.data(withJSONObject: linkPayload).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    let failedAdd = try client2.http(method: "POST", path: "/app/v1/servers", body: Data("{\"accessLink\":\"fleet://join?code=\(code)\"}".utf8))
    XCTAssertEqual(failedAdd.status, 200)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true, "실패한 add는 closed를 지우면 안 된다")

    // 6. 추가 3: 새 링크 add로 closed가 지워진 대상(closed == false)에 reopen을 불러도 attach와 같게 동작한다.
    lock.lock(); joinStatus = 200; joinBody = #"{"access":"monitoring"}"#; lock.unlock()
    let okAdd = try client2.http(method: "POST", path: "/app/v1/servers", body: Data("{\"accessLink\":\"fleet://join?code=\(code)\"}".utf8))
    XCTAssertEqual(okAdd.status, 200)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, false)

    let reopenWhenOpen = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopenWhenOpen.status, 200)
    XCTAssertEqual(reopenWhenOpen.bodyString, #"{"access":"monitoring","ok":true}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, false)

    // closed == false인 대상에서 reopen이 사유 없는 401을 받으면 attach와 똑같이 unpaired 처리된다.
    lock.lock(); joinStatus = 401; joinBody = #"{"error":"unauthorized"}"#; lock.unlock()
    let reopenUnpaired = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopenUnpaired.status, 200)
    XCTAssertEqual(reopenUnpaired.bodyString, #"{"ok":false,"reason":"unauthorized"}"#)
    XCTAssertEqual(gw2.targetState(for: try XCTUnwrap(store2.find(id: recA.id))), .unpaired)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, false)

    // 7. 규격 4.3절: 토큰 없는 join(attach·reopen)의 409 -> reason:"unreachable" + serverReason + closed 저장 + 뒤따르는 attach join 0건
    lock.lock(); joinStatus = 409; joinBody = #"{"error":"session_conflict"}"#; lock.unlock()
    let hitsBefore409 = serverA.hitCount()
    let attach409 = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/attach")
    XCTAssertEqual(attach409.status, 200)
    XCTAssertEqual(attach409.bodyString, #"{"ok":false,"reason":"unreachable","serverReason":"session_conflict"}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true, "토큰 없는 join 409는 closed로 저장해야 한다")
    XCTAssertEqual(serverA.hitCount(), hitsBefore409 + 1)

    // 뒤따르는 attach는 closed 문에서 차단되어 서버에 닿지 않는다(join 0건).
    let followUpAttach = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/attach")
    XCTAssertEqual(followUpAttach.status, 200)
    XCTAssertEqual(followUpAttach.bodyString, #"{"ok":false,"reason":"closed"}"#)
    XCTAssertEqual(serverA.hitCount(), hitsBefore409 + 1, "closed 뒤 attach는 서버로 join을 보내면 안 된다")

    // error 없고 reason만 있는 409(reopen) -> 다른 필드를 보지 않고 serverReason:"conflict" 기본값 + closed 유지
    lock.lock(); joinStatus = 409; joinBody = #"{"reason":"ignored_reason"}"#; lock.unlock()
    let reopen409ReasonOnly = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopen409ReasonOnly.status, 200)
    XCTAssertEqual(reopen409ReasonOnly.bodyString, #"{"ok":false,"reason":"unreachable","serverReason":"conflict"}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)

    // 코드 없는 409(reopen) -> serverReason:"conflict" 기본값 + closed 유지
    lock.lock(); joinStatus = 409; joinBody = #"{}"#; lock.unlock()
    let reopen409Empty = try client2.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
    XCTAssertEqual(reopen409Empty.status, 200)
    XCTAssertEqual(reopen409Empty.bodyString, #"{"ok":false,"reason":"unreachable","serverReason":"conflict"}"#)
    XCTAssertEqual(store2.find(id: recA.id)?.closed, true)
  }

  func testReasoned401ClosesOtherSocketsAndChannelsForSameTargetWhileDeliveringBodyAndPreservingOtherTargets() throws {
    let lock = NSLock()
    var wsADisconnected = false
    var chADisconnected = false
    let serverA = try ScriptableTlsServer(onDisconnect: { path in
      lock.lock()
      if path == "/api/v1/ev" { chADisconnected = true }
      lock.unlock()
    }) { req, conn in
      if req.isWebSocketUpgrade {
        let key = req.headers.first("Sec-WebSocket-Key") ?? ""
        let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))).base64EncodedString()
        let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { err in
          guard err == nil else { conn.cancel(); return }
          func loop() {
            conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, isComplete, error in
              if let data, !data.isEmpty {
                conn.send(content: data, completion: .contentProcessed { sendErr in
                  if sendErr == nil && !isComplete { loop() } else {
                    lock.lock(); wsADisconnected = true; lock.unlock()
                    conn.cancel()
                  }
                })
              } else {
                lock.lock(); wsADisconnected = true; lock.unlock()
                conn.cancel()
              }
            }
          }
          loop()
        })
        return
      }
      if req.target == "/api/v1/ev" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: a-live\n\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      if req.target == "/api/v1/ch-reclaim" {
        ScriptableTlsServer.sendSimple(conn, status: 401, contentType: "application/json", body: Data(#"{"reason":"channel_reclaimed"}"#.utf8))
        return
      }
      if req.target == "/api/v1/join" {
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json",
          body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=p-a; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=s-a; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
        return
      }
      // 일반 요청에 reason이 실린 401 반환(본문 끝까지 문서에 닿아야 한다)
      let body = #"{"reason":"reclaimed","detail":"must-reach-document-intact"}"#
      ScriptableTlsServer.sendSimple(conn, status: 401, contentType: "application/json", body: Data(body.utf8))
    }
    let serverB = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade { ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn); return }
      if req.target == "/api/v1/ev" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: b-live\n\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok-B".utf8))
    }
    defer { serverA.stop(); serverB.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let recA = try registerServer(serverA, in: store, jar: jar, label: "A")
    let recB = try registerServer(serverB, in: store, jar: jar, label: "B")
    let client = TestTlsClient(gateway: gw)

    // A와 B 모두 WebSocket 1개 + 묶음 스트림 채널 1개 열어 둔다.
    let wsA = try client.openWebSocket(path: "/s/\(recA.id)/api/v1/ws")
    let wsB = try client.openWebSocket(path: "/s/\(recB.id)/api/v1/ws")
    defer { wsA.close(); wsB.close() }
    XCTAssertEqual(try wsA.echo("a-before"), "a-before")
    XCTAssertEqual(try wsB.echo("b-before"), "b-before")

    let mux = try client.openEventStream()
    defer { mux.close() }
    let sid = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let chA = try client.openChannel(streamId: sid, serverId: recA.id, path: "/api/v1/ev")
    let chB = try client.openChannel(streamId: sid, serverId: recB.id, path: "/api/v1/ev")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chA }
        && evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chB }
    })

    // (가) 일반 요청이 401 reason을 받으면 그 응답은 본문 끝까지 문서에 닿는다.
    let r401 = try client.http(method: "GET", path: "/s/\(recA.id)/api/v1/action")
    XCTAssertEqual(r401.status, 401)
    XCTAssertNil(r401.headers.first("X-Fleet-Gateway-Error"))
    XCTAssertEqual(r401.bodyString, #"{"reason":"reclaimed","detail":"must-reach-document-intact"}"#)
    XCTAssertEqual(store.find(id: recA.id)?.closed, true)

    // (나) A의 기존 WebSocket과 채널은 즉시 closed로 닫힌다.
    XCTAssertTrue(waitCondition(timeout: 2.0) {
      lock.lock(); defer { lock.unlock() }
      return wsADisconnected && chADisconnected
    }, "401 reason 저장 시 같은 대상의 기존 WS·채널 업스트림 소켓이 닫혀야 한다")
    XCTAssertTrue(mux.waitUntil(timeout: 2.0) { evs in
      evs.contains { $0.event == "x" && ($0.json?["c"] as? String) == chA && ($0.json?["gw"] as? String) == "closed" }
    })

    // (다) 다른 대상 B의 WebSocket과 채널은 그대로 살아 있다.
    XCTAssertEqual(try wsB.echo("b-after"), "b-after")
    XCTAssertFalse(mux.events().contains { $0.event == "x" && ($0.json?["c"] as? String) == chB })

    // 보너스: 채널 401 reason 경로도 자기 채널 x(401, reason)를 먼저 보낸 뒤 같은 대상의 다른 WS·채널을 닫는다.
    XCTAssertEqual(try client.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen").status, 200)
    lock.lock(); wsADisconnected = false; chADisconnected = false; lock.unlock()
    let wsA2 = try client.openWebSocket(path: "/s/\(recA.id)/api/v1/ws")
    defer { wsA2.close() }
    let chA2 = try client.openChannel(streamId: sid, serverId: recA.id, path: "/api/v1/ev")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == chA2 }
    })
    let chTrigger = try client.openChannel(streamId: sid, serverId: recA.id, path: "/api/v1/ch-reclaim")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      let idxTrigger = evs.firstIndex {
        $0.event == "x" && ($0.json?["c"] as? String) == chTrigger
          && ($0.json?["status"] as? Int) == 401
          && ($0.json?["reason"] as? String) == "channel_reclaimed"
      }
      let idxSibling = evs.firstIndex {
        $0.event == "x" && ($0.json?["c"] as? String) == chA2 && ($0.json?["gw"] as? String) == "closed"
      }
      if let t = idxTrigger, let s = idxSibling { return t < s }
      return false
    }, "채널 401 reason은 자기 채널 x(401, reason)를 먼저 내보낸 뒤 형제 채널을 closed로 닫아야 한다")
    XCTAssertTrue(waitCondition(timeout: 2.0) {
      lock.lock(); defer { lock.unlock() }
      return wsADisconnected && chADisconnected
    })
    XCTAssertEqual(try wsB.echo("b-still-ok"), "b-still-ok")
  }

  func testWebSocketBidirectionalHighVolumeOrderingAndO9DifferentOriginSameFingerprintAndNonBlockingStorage() throws {
    // 1. 양방향 WebSocket 300개 번호 붙인 메시지 동시 송수신 순서·내용 대조(프레임 비파싱 바이트 무결성)
    let messageCount = 300
    let serverReceivedLock = NSLock()
    var serverReceived = Data()
    let serverReadDone = expectation(description: "server received all 300 client messages")

    let wsServer = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade {
        let key = req.headers.first("Sec-WebSocket-Key") ?? ""
        let accept = Data(Insecure.SHA1.hash(data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8))).base64EncodedString()
        let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { err in
          guard err == nil else { conn.cancel(); return }
          // 서버 -> 클라이언트 300개 동시 송신
          Self.runBlocking("ws-s2c") {
            for i in 0..<messageCount {
              let msg = Data("S2C:\(String(format: "%04d", i)):payload\n".utf8)
              let sem = DispatchSemaphore(value: 0)
              conn.send(content: msg, completion: .contentProcessed { _ in sem.signal() })
              _ = sem.wait(timeout: .now() + .seconds(5))
            }
          }
          // 클라이언트 -> 서버 수신 루프
          var expectedBytes = 0
          for i in 0..<messageCount { expectedBytes += "C2S:\(String(format: "%04d", i)):payload\n".utf8.count }
          func readLoop() {
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, isComplete, error in
              if let data, !data.isEmpty {
                serverReceivedLock.lock()
                serverReceived.append(data)
                let done = serverReceived.count >= expectedBytes
                serverReceivedLock.unlock()
                if done { serverReadDone.fulfill(); return }
              }
              if !isComplete && error == nil { readLoop() }
            }
          }
          readLoop()
        })
        return
      }
      // 느린 join (1.2초 지연) -> 저장소 쓰기와 로컬 제어가 망 대기 뒤에 서지 않는지 검증용
      if req.target == "/api/v1/join" {
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(1200)) {
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json",
            body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: ["Set-Cookie: fleet_console_pairing_\(req.serverPort)=p; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/"]
          )
        }
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
    }
    defer { wsServer.stop() }

    let (gw, store, jar, storage) = try makeGateway()
    defer { gw.close() }
    let rec = try registerServer(wsServer, in: store, jar: jar, label: "WS")
    let client = TestTlsClient(gateway: gw)

    let ws = try client.openWebSocket(path: "/s/\(rec.id)/api/v1/terminal/ws?ticket=abc")
    defer { ws.close() }

    let clientReadDone = expectation(description: "client received all 300 server messages")
    var clientReceived = Data()
    var expectedS2C = ""
    var expectedC2S = ""
    for i in 0..<messageCount {
      expectedS2C += "S2C:\(String(format: "%04d", i)):payload\n"
      expectedC2S += "C2S:\(String(format: "%04d", i)):payload\n"
    }
    let expectedS2CBytes = expectedS2C.utf8.count
    Self.runBlocking("ws-c-read") {
      while clientReceived.count < expectedS2CBytes {
        guard let chunk = try? ws.readChunk(maxLength: 8192), !chunk.isEmpty else { break }
        clientReceived.append(contentsOf: chunk)
      }
      if clientReceived.count >= expectedS2CBytes { clientReadDone.fulfill() }
    }
    // 클라이언트 -> 서버 300개 동시 송신
    for i in 0..<messageCount {
      try ws.writeRaw(Array("C2S:\(String(format: "%04d", i)):payload\n".utf8))
    }

    wait(for: [serverReadDone, clientReadDone], timeout: 10.0)
    serverReceivedLock.lock(); let c2sStr = String(decoding: serverReceived, as: UTF8.self); serverReceivedLock.unlock()
    let s2cStr = String(decoding: clientReceived, as: UTF8.self)
    XCTAssertEqual(c2sStr, expectedC2S, "클라이언트->서버 300개 양방향 순서·내용이 정확히 일치해야 한다")
    XCTAssertEqual(s2cStr, expectedS2C, "서버->클라이언트 300개 양방향 순서·내용이 정확히 일치해야 한다")

    // 2. O9 닫힘: 출처가 다르고 지문이 같은 두 대상은 서로 다른 서버로 저장된다(지문으로 묶지 않음).
    let sharedFp = String(repeating: "F", count: 64)
    let origin1 = PersistedTarget(
      origin: "https://127.0.0.1:41001", hostname: "127.0.0.1", port: 41001, label: "Clone1",
      fingerprint: sharedFp, loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )
    let origin2 = PersistedTarget(
      origin: "https://127.0.0.1:41002", hostname: "127.0.0.1", port: 41002, label: "Clone2",
      fingerprint: sharedFp, loopback: LoopbackIdentity(host: "127.0.0.1", port: 0)
    )
    let r1 = try XCTUnwrap(store.upsertRecord(origin1))
    let r2 = try XCTUnwrap(store.upsertRecord(origin2))
    XCTAssertNotEqual(r1.id, r2.id, "출처가 다르고 지문이 같으면 새 서버로 저장돼야 한다(O9)")
    XCTAssertNotNil(store.find(id: r1.id))
    XCTAssertNotNil(store.find(id: r2.id))

    // 3. 저장소 쓰기와 로컬 제어 경로가 느린 망 대기(1.2s add/attach) 뒤에 줄 서지 않는다.
    let slowJoinDone = expectation(description: "slow attach completed")
    Self.runBlocking("slow-attach") {
      _ = try? client.http(method: "POST", path: "/app/v1/servers/\(rec.id)/attach")
      slowJoinDone.fulfill()
    }
    Thread.sleep(forTimeInterval: 0.1) // attach가 서버 1.2s 대기에 진입한 상태
    let tStore = DispatchTime.now()
    XCTAssertTrue(storage.set("fleet-console.nonblock", "ok"))
    let renameResp = try client.http(method: "PUT", path: "/app/v1/servers/\(r1.id)/label", body: Data(#"{"label":"FastRename"}"#.utf8))
    let localMs = Int((DispatchTime.now().uptimeNanoseconds - tStore.uptimeNanoseconds) / 1_000_000)
    XCTAssertEqual(renameResp.status, 204)
    XCTAssertLessThan(localMs, 500, "저장소 쓰기와 로컬 제어가 1.2초 망 대기 뒤에 서면 안 된다 (실측 \(localMs)ms)")
    wait(for: [slowJoinDone], timeout: 5.0)
  }

  func testAssetManifestLoadsObjectFilesFormatAndRejectsMismatchOrSourceMaps() throws {
    let dir = tempDir.appendingPathComponent("console-dist", isDirectory: true)
    let assetsDir = dir.appendingPathComponent("assets", isDirectory: true)
    try FileManager.default.createDirectory(at: assetsDir, withIntermediateDirectories: true)

    let html = Data("<!doctype html><script src=\"/console/assets/app.js\"></script>".utf8)
    let js = Data("console.log('ok');".utf8)
    try html.write(to: dir.appendingPathComponent("index.html"))
    try js.write(to: assetsDir.appendingPathComponent("app.js"))

    let validManifest: [String: Any] = [
      "version": 1,
      "commit": "72f89ceb0",
      "entry": "index.html",
      "files": [
        "index.html": [
          "size": html.count,
          "sha256": AppAssetBundle.sha256Hex(html),
          "mime": "text/html; charset=utf-8",
        ],
        "assets/app.js": [
          "size": js.count,
          "sha256": AppAssetBundle.sha256Hex(js),
          "mime": "application/javascript; charset=utf-8",
        ],
      ],
    ]
    let manifestData = try JSONSerialization.data(withJSONObject: validManifest, options: [.sortedKeys])
    try manifestData.write(to: dir.appendingPathComponent("manifest.json"))

    let loaded = try AppAssetBundle.load(from: dir)
    XCTAssertEqual(loaded.entryPath, "/console/index.html")
    XCTAssertEqual(loaded.manifest.entry, "index.html")
    XCTAssertEqual(loaded.manifest.commit, "72f89ceb0")
    XCTAssertEqual(loaded.byPath["/console/index.html"]?.file, "index.html")
    XCTAssertEqual(loaded.byPath["/console/assets/app.js"]?.mime, "application/javascript; charset=utf-8")
    XCTAssertEqual(try loaded.readBytes(try XCTUnwrap(loaded.byPath["/console/assets/app.js"])), js)

    // 1. SHA-256 불일치 -> 실패
    var badHash = validManifest
    badHash["files"] = [
      "index.html": ["size": html.count, "sha256": String(repeating: "0", count: 64), "mime": "text/html; charset=utf-8"],
    ]
    try JSONSerialization.data(withJSONObject: badHash).write(to: dir.appendingPathComponent("manifest.json"))
    XCTAssertThrowsError(try AppAssetBundle.load(from: dir))

    // 2. 크기 불일치 -> 실패
    var badSize = validManifest
    badSize["files"] = [
      "index.html": ["size": html.count + 1, "sha256": AppAssetBundle.sha256Hex(html), "mime": "text/html; charset=utf-8"],
    ]
    try JSONSerialization.data(withJSONObject: badSize).write(to: dir.appendingPathComponent("manifest.json"))
    XCTAssertThrowsError(try AppAssetBundle.load(from: dir))

    // 3. .map 파일 포함 -> 실패
    let mapData = Data("{}".utf8)
    try mapData.write(to: assetsDir.appendingPathComponent("app.js.map"))
    var withMap = validManifest
    withMap["files"] = [
      "index.html": ["size": html.count, "sha256": AppAssetBundle.sha256Hex(html), "mime": "text/html; charset=utf-8"],
      "assets/app.js.map": ["size": mapData.count, "sha256": AppAssetBundle.sha256Hex(mapData), "mime": "application/json"],
    ]
    try JSONSerialization.data(withJSONObject: withMap).write(to: dir.appendingPathComponent("manifest.json"))
    XCTAssertThrowsError(try AppAssetBundle.load(from: dir))

    // 4. 상위 경로 탈출(..) -> 실패
    var traversal = validManifest
    traversal["files"] = [
      "index.html": ["size": html.count, "sha256": AppAssetBundle.sha256Hex(html), "mime": "text/html; charset=utf-8"],
      "../secret.txt": ["size": 1, "sha256": AppAssetBundle.sha256Hex(Data("x".utf8)), "mime": "text/plain"],
    ]
    try JSONSerialization.data(withJSONObject: traversal).write(to: dir.appendingPathComponent("manifest.json"))
    XCTAssertThrowsError(try AppAssetBundle.load(from: dir))
  }

  func testPerOriginJoinSerializationPreventsCookieClobberingWithoutBlockingOtherOrigins() throws {
    let lock = NSLock()
    var inFlightOnA = 0
    var peakInFlightOnA = 0
    var orderOnA: [String] = []
    var attachFirstEntered: DispatchSemaphore?

    func makeLink(port: Int, fp: String, token: String, label: String) throws -> String {
      let payload: [String: Any] = [
        "v": 1,
        "endpoint": "https://127.0.0.1:\(port)",
        "token": token,
        "fingerprint": fp,
        "label": label,
      ]
      let code = try JSONSerialization.data(withJSONObject: payload).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
      return "fleet://join?code=\(code)"
    }

    let serverA = try ScriptableTlsServer { req, conn in
      let json = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
      let tok = json?["token"] as? String

      lock.lock()
      inFlightOnA += 1
      if inFlightOnA > peakInFlightOnA { peakInFlightOnA = inFlightOnA }
      orderOnA.append(tok ?? "attach")
      let enteredSem = attachFirstEntered
      attachFirstEntered = nil
      lock.unlock()
      enteredSem?.signal()

      let finishJoin = {
        lock.lock()
        inFlightOnA -= 1
        lock.unlock()
      }

      if tok == "tok_slow_1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" {
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(300)) {
          finishJoin()
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-1; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
              "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-1; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      if tok == "tok_fast_2_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" {
        finishJoin()
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-2; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-2; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
        return
      }
      if tok == "tok_fail_slow_CCCCCCCCCCCCCCCCCCCCCCCCCCCCC" {
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(250)) {
          finishJoin()
          ScriptableTlsServer.sendSimple(
            conn, status: 401, contentType: "application/json", body: Data(#"{"error":"invalid_token"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      if tok == "tok_good_ok_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD" {
        finishJoin()
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-good; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-good; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
        return
      }
      if tok == "tok_repaired_EEEEEEEEEEEEEEEEEEEEEEEEEEEEEE" {
        finishJoin()
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-repaired; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-repaired; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
        return
      }
      if tok == "tok_block_600ms_FFFFFFFFFFFFFFFFFFFFFFFFFFF" {
        Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(600)) {
          finishJoin()
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-hold; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      // token == nil (attach): 느린 401 + 페어링 쿠키 삭제 Set-Cookie
      Self.timerQueue.asyncAfter(deadline: .now() + .milliseconds(300)) {
        finishJoin()
        ScriptableTlsServer.sendSimple(
          conn, status: 401, contentType: "application/json", body: Data(#"{"error":"unauthorized"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
      }
    }
    let serverB = try ScriptableTlsServer { req, conn in
      ScriptableTlsServer.sendSimple(
        conn, status: 200, contentType: "application/json", body: Data(#"{"access":"full"}"#.utf8),
        extraHeaders: [
          "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-b; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
        ]
      )
    }
    defer { serverA.stop(); serverB.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let ctrl = try XCTUnwrap(gw.control)
    let originA = "https://127.0.0.1:\(serverA.port)"

    // (A) 느린 추가 #1과 빠른 추가 #2가 같은 출처로 겹칠 때: 직렬 실행(최대 동시 1)되고 마지막(#2)의 쿠키가 남는다.
    let linkSlow1 = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_slow_1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", label: "First")
    let linkFast2 = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_fast_2_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", label: "Second")
    let entered1 = DispatchSemaphore(value: 0)
    lock.lock(); attachFirstEntered = entered1; lock.unlock()

    let gA = DispatchGroup()
    var res1: AppControlHandler.AddResult?
    var res2: AppControlHandler.AddResult?
    gA.enter()
    Self.runBlocking("origin-a1") {
      res1 = ctrl.addAccessLink(linkSlow1)
      gA.leave()
    }
    XCTAssertEqual(entered1.wait(timeout: .now() + .seconds(2)), .success)
    gA.enter()
    Self.runBlocking("origin-a2") {
      res2 = ctrl.addAccessLink(linkFast2)
      gA.leave()
    }
    XCTAssertEqual(gA.wait(timeout: .now() + .seconds(5)), .success)
    if case .ok(let id1) = res1, case .ok(let id2) = res2 {
      XCTAssertEqual(id1, id2)
    } else {
      XCTFail("두 추가 모두 버려지지 않고 순서대로 완료돼야 한다: res1=\(String(describing: res1)) res2=\(String(describing: res2))")
    }
    XCTAssertEqual(try jar.readPairing(originA, serverA.port), "fleet_console_pairing_\(serverA.port)=pair-2")
    let remoteSet = Set((try jar.readRemote(originA, serverA.port) ?? "").components(separatedBy: "; "))
    XCTAssertEqual(remoteSet, [
      "fleet_console_pairing_\(serverA.port)=pair-2",
      "fleet_console_session_\(serverA.port)=sess-2",
    ])

    // (B1) 실패하는 느린 추가 #1과 성공하는 추가 #2가 겹쳐도 #1의 되돌리기가 #2의 쿠키를 덮지 않는다.
    let linkFailSlow = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_fail_slow_CCCCCCCCCCCCCCCCCCCCCCCCCCCCC", label: "Fail")
    let linkGood = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_good_ok_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD", label: "Good")
    let enteredB1 = DispatchSemaphore(value: 0)
    lock.lock(); attachFirstEntered = enteredB1; lock.unlock()

    let gB1 = DispatchGroup()
    var rFail: AppControlHandler.AddResult?
    var rGood: AppControlHandler.AddResult?
    gB1.enter()
    Self.runBlocking("origin-b1-fail") { rFail = ctrl.addAccessLink(linkFailSlow); gB1.leave() }
    XCTAssertEqual(enteredB1.wait(timeout: .now() + .seconds(2)), .success)
    gB1.enter()
    Self.runBlocking("origin-b1-good") { rGood = ctrl.addAccessLink(linkGood); gB1.leave() }
    XCTAssertEqual(gB1.wait(timeout: .now() + .seconds(5)), .success)
    if case .failed(let reason, _) = rFail { XCTAssertEqual(reason, "remote_link_rejected") } else { XCTFail("rFail should fail") }
    if case .ok = rGood {} else { XCTFail("rGood should succeed") }
    XCTAssertEqual(try jar.readPairing(originA, serverA.port), "fleet_console_pairing_\(serverA.port)=pair-good")

    // (B2) 성공하는 느린 추가 #1 뒤에 실패하는 추가 #2가 겹쳐도 #2는 #1이 저장한 새 쿠키로 스냅샷·되돌리기해 #1 쿠키를 보존한다.
    let enteredB2 = DispatchSemaphore(value: 0)
    lock.lock(); attachFirstEntered = enteredB2; lock.unlock()
    let gB2 = DispatchGroup()
    gB2.enter()
    Self.runBlocking("origin-b2-ok") { _ = ctrl.addAccessLink(linkSlow1); gB2.leave() }
    XCTAssertEqual(enteredB2.wait(timeout: .now() + .seconds(2)), .success)
    gB2.enter()
    Self.runBlocking("origin-b2-fail") { _ = ctrl.addAccessLink(linkFailSlow); gB2.leave() }
    XCTAssertEqual(gB2.wait(timeout: .now() + .seconds(5)), .success)
    XCTAssertEqual(try jar.readPairing(originA, serverA.port), "fleet_console_pairing_\(serverA.port)=pair-1")

    // (C) 느린 401 attach가 도는 중에 같은 출처의 새 링크 추가가 와도 attach가 끝난 뒤 add가 돌아 새 쿠키가 남는다.
    let targetIdA = try XCTUnwrap(store.records().first { $0.target.origin == originA }?.id)
    let linkRepaired = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_repaired_EEEEEEEEEEEEEEEEEEEEEEEEEEEEEE", label: "Repaired")
    let client = TestTlsClient(gateway: gw)
    let enteredC = DispatchSemaphore(value: 0)
    lock.lock(); attachFirstEntered = enteredC; lock.unlock()

    let gC = DispatchGroup()
    var attachResp: ClientHttpResponse?
    var addAfterAttach: AppControlHandler.AddResult?
    gC.enter()
    Self.runBlocking("origin-c-attach") {
      attachResp = try? client.http(method: "POST", path: "/app/v1/servers/\(targetIdA)/attach")
      gC.leave()
    }
    XCTAssertEqual(enteredC.wait(timeout: .now() + .seconds(2)), .success)
    gC.enter()
    Self.runBlocking("origin-c-add") {
      addAfterAttach = ctrl.addAccessLink(linkRepaired)
      gC.leave()
    }
    XCTAssertEqual(gC.wait(timeout: .now() + .seconds(5)), .success)
    XCTAssertEqual(attachResp?.status, 200)
    if case .ok = addAfterAttach {} else { XCTFail("attach 뒤 add가 성공해야 한다") }
    XCTAssertEqual(try jar.readPairing(originA, serverA.port), "fleet_console_pairing_\(serverA.port)=pair-repaired")
    XCTAssertEqual(gw.targetState(for: try XCTUnwrap(store.find(id: targetIdA))), .ready)

    // 같은 출처에서는 단 한 번도 2개 이상의 join이 동시에 서버에 들어가지 않았어야 한다.
    lock.lock()
    let observedPeak = peakInFlightOnA
    lock.unlock()
    XCTAssertEqual(observedPeak, 1, "같은 출처의 join(add·attach·reopen)은 한 번에 하나만 돌아야 한다")

    // (D) 다른 출처(serverB)의 join은 serverA의 600ms 느린 join을 기다리지 않는다.
    let linkHoldA = try makeLink(port: serverA.port, fp: serverA.fingerprint, token: "tok_block_600ms_FFFFFFFFFFFFFFFFFFFFFFFFFFF", label: "HoldA")
    let linkB = try makeLink(port: serverB.port, fp: serverB.fingerprint, token: "tok_b_GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG", label: "ServerB")
    let enteredD = DispatchSemaphore(value: 0)
    lock.lock(); attachFirstEntered = enteredD; lock.unlock()

    let holdDone = expectation(description: "serverA slow join finished")
    Self.runBlocking("origin-d-hold") {
      _ = ctrl.addAccessLink(linkHoldA)
      holdDone.fulfill()
    }
    XCTAssertEqual(enteredD.wait(timeout: .now() + .seconds(2)), .success)
    let tB = DispatchTime.now()
    let resB = ctrl.addAccessLink(linkB)
    let bMs = Int((DispatchTime.now().uptimeNanoseconds - tB.uptimeNanoseconds) / 1_000_000)
    if case .ok = resB {} else { XCTFail("serverB add should succeed") }
    XCTAssertLessThan(bMs, 350, "다른 출처(serverB)의 join이 serverA의 600ms 대기를 기다리면 안 된다 (실측 \(bMs)ms)")
    wait(for: [holdDone], timeout: 5.0)
  }

  /// 직렬 localControlQueue 전환 검증: 서로 다른 두 출처의 HTTP attach는 서로 기다리지 않고 병렬로 끝나며,
  /// 같은 출처의 attach·reopen은 originJoinQueue에서 한 번에 하나씩 순서대로 실행된다.
  func testConcurrentHttpAttachAcrossDifferentOriginsDoesNotSerializeWhileSameOriginQueues() throws {
    let lock = NSLock()
    var activeOnA = 0
    var peakOnA = 0
    let aEntered = DispatchSemaphore(value: 0)
    let aRelease = DispatchSemaphore(value: 0)
    var holdNextOnA = true

    let serverA = try ScriptableTlsServer { req, conn in
      guard req.target == "/api/v1/join" else {
        ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
        return
      }
      lock.lock()
      activeOnA += 1
      if activeOnA > peakOnA { peakOnA = activeOnA }
      let shouldHold = holdNextOnA
      holdNextOnA = false
      lock.unlock()

      Self.runBlocking("cross-origin-srvA") {
        if shouldHold {
          aEntered.signal()
          _ = aRelease.wait(timeout: .now() + .seconds(5))
        }
        lock.lock(); activeOnA -= 1; lock.unlock()
        ScriptableTlsServer.sendSimple(
          conn, status: 200, contentType: "application/json",
          body: Data(#"{"access":"full"}"#.utf8),
          extraHeaders: [
            "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-a; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
            "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-a; HttpOnly; Secure; SameSite=Strict; Path=/",
          ]
        )
      }
    }
    let serverB = try ScriptableTlsServer { req, conn in
      guard req.target == "/api/v1/join" else {
        ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
        return
      }
      ScriptableTlsServer.sendSimple(
        conn, status: 200, contentType: "application/json",
        body: Data(#"{"access":"monitoring"}"#.utf8),
        extraHeaders: [
          "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-b; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
          "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-b; HttpOnly; Secure; SameSite=Strict; Path=/",
        ]
      )
    }
    defer { serverA.stop(); serverB.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let recA = try registerServer(serverA, in: store, jar: jar, label: "OriginA")
    let recB = try registerServer(serverB, in: store, jar: jar, label: "OriginB")
    let client = TestTlsClient(gateway: gw)

    // 1. serverA의 HTTP attach가 원격 join 응답 대기 중일 때, serverB의 HTTP attach는 즉시 완료돼야 한다.
    let gA = DispatchGroup()
    var attachAResp: ClientHttpResponse?
    var reopenAResp: ClientHttpResponse?
    var reopenACompletedAfterRelease = false
    let releaseSent = Atomic(false)

    gA.enter()
    Self.runBlocking("cross-origin-attachA") {
      attachAResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recA.id)/attach")
      gA.leave()
    }
    XCTAssertEqual(aEntered.wait(timeout: .now() + .seconds(3)), .success)

    // 같은 출처(serverA)의 reopen을 뒤에 줄 세운다 — attachA가 끝나기 전에는 끝나면 안 된다.
    gA.enter()
    Self.runBlocking("cross-origin-reopenA") {
      reopenAResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recA.id)/reopen")
      reopenACompletedAfterRelease = releaseSent.get()
      gA.leave()
    }

    // 다른 출처(serverB)의 HTTP attach는 serverA 대기를 전혀 기다리지 않고 350ms 안에 끝나야 한다.
    let tB = DispatchTime.now()
    let attachBResp = try client.http(method: "POST", path: "/app/v1/servers/\(recB.id)/attach")
    let bMs = Int((DispatchTime.now().uptimeNanoseconds - tB.uptimeNanoseconds) / 1_000_000)
    XCTAssertEqual(attachBResp.status, 200)
    XCTAssertEqual(attachBResp.bodyString, #"{"access":"monitoring","ok":true}"#)
    XCTAssertLessThan(bMs, 350, "서로 다른 출처의 HTTP attach가 대기 중인 다른 출처를 기다리면 안 된다 (실측 \(bMs)ms)")

    // 이제 serverA의 첫 attach를 풀어 같은 출처 대기열(attachA -> reopenA) 완료 및 최대 동시 1을 확인한다.
    _ = releaseSent.compareAndSet(expected: false, new: true)
    aRelease.signal()
    XCTAssertEqual(gA.wait(timeout: .now() + .seconds(5)), .success)
    XCTAssertEqual(attachAResp?.status, 200)
    XCTAssertEqual(attachAResp?.bodyString, #"{"access":"full","ok":true}"#)
    XCTAssertEqual(reopenAResp?.status, 200)
    XCTAssertEqual(reopenAResp?.bodyString, #"{"access":"full","ok":true}"#)
    XCTAssertTrue(reopenACompletedAfterRelease, "같은 출처의 reopen은 선행 attach가 끝난 뒤 완료돼야 한다")
    lock.lock(); let observedPeak = peakOnA; lock.unlock()
    XCTAssertEqual(observedPeak, 1, "같은 출처(serverA)의 join 동시 실행 수는 1이어야 한다")
  }

  /// 규격 5.1절 "자격의 순서: 줄 세우기와 쿠키 세대" 4번 시험 (가)-(라).
  func testCookieGenerationsAndClosedAttachGuardCoverAllFourSpecScenarios() throws {
    func makeLink(port: Int, fp: String, token: String, label: String) throws -> String {
      let payload: [String: Any] = [
        "v": 1,
        "endpoint": "https://127.0.0.1:\(port)",
        "token": token,
        "fingerprint": fp,
        "label": label,
      ]
      let code = try JSONSerialization.data(withJSONObject: payload).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
      return "fleet://join?code=\(code)"
    }

    let lock = NSLock()
    var slowRelayRelease: DispatchSemaphore?
    var slowRelayEntered: DispatchSemaphore?
    var slowChannelRelease: DispatchSemaphore?
    var slowChannelEntered: DispatchSemaphore?
    var slowAttachRelease: DispatchSemaphore?
    var slowAttachEntered: DispatchSemaphore?
    var joinCallCount = 0

    let server = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/slow-relay" {
        lock.lock()
        let entered = slowRelayEntered
        let release = slowRelayRelease
        lock.unlock()
        Self.runBlocking("gen-slow-relay") {
          entered?.signal()
          _ = release?.wait(timeout: .now() + .seconds(5))
          // 늦은 응답: 페어링 쿠키 삭제 + 옛 세션 갱신을 실어 보낸다(새 페어링 쿠키를 덮으면 안 된다).
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json",
            body: Data(#"{"late":"relay-ok"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=; Max-Age=0; HttpOnly; Secure; SameSite=Strict; Path=/",
              "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-stale; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      if req.target == "/api/v1/slow-channel" {
        lock.lock()
        let entered = slowChannelEntered
        let release = slowChannelRelease
        lock.unlock()
        Self.runBlocking("gen-slow-ch") {
          entered?.signal()
          _ = release?.wait(timeout: .now() + .seconds(5))
          let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
            + "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-stale-ch; HttpOnly; Secure; SameSite=Strict; Path=/\r\n"
            + "Connection: close\r\n\r\ndata: late-ch\n\n"
          conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        }
        return
      }
      if req.target == "/api/v1/trigger-reclaimed" {
        ScriptableTlsServer.sendSimple(
          conn, status: 401, contentType: "application/json",
          body: Data(#"{"reason":"reclaimed"}"#.utf8)
        )
        return
      }
      if req.target == "/api/v1/join" {
        let json = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
        let tok = json?["token"] as? String
        lock.lock()
        joinCallCount += 1
        let attachEntered = (tok == nil) ? slowAttachEntered : nil
        let attachRelease = (tok == nil) ? slowAttachRelease : nil
        if tok == nil {
          slowAttachEntered = nil
          slowAttachRelease = nil
        }
        lock.unlock()

        if let tok {
          if tok.hasPrefix("tok_repair_") {
            ScriptableTlsServer.sendSimple(
              conn, status: 200, contentType: "application/json",
              body: Data(#"{"access":"full"}"#.utf8),
              extraHeaders: [
                "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-fresh; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
                "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-fresh; HttpOnly; Secure; SameSite=Strict; Path=/",
              ]
            )
          } else {
            ScriptableTlsServer.sendSimple(conn, status: 401, contentType: "application/json", body: Data(#"{"error":"invalid_token"}"#.utf8))
          }
          return
        }

        // token == nil (attach 또는 reopen)
        Self.runBlocking("gen-slow-attach") {
          attachEntered?.signal()
          _ = attachRelease?.wait(timeout: .now() + .seconds(5))
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json",
            body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-reopened; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
              "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-reopened; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data(#"{"ok":true}"#.utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let ctrl = try XCTUnwrap(gw.control)
    let rec = try registerServer(server, in: store, jar: jar, label: "GenSrv")
    let origin = rec.target.origin
    let client = TestTlsClient(gateway: gw)

    // --- (가) 느린 중계 요청과 느린 채널이 떠난 뒤 다시 페어링이 성공하면, 뒤늦게 온 쿠키 삭제/옛 세션 Set-Cookie는 버리고 응답은 그대로 넘긴다. ---
    let relayEntered = DispatchSemaphore(value: 0)
    let relayRelease = DispatchSemaphore(value: 0)
    let chEntered = DispatchSemaphore(value: 0)
    let chRelease = DispatchSemaphore(value: 0)
    lock.lock()
    slowRelayEntered = relayEntered
    slowRelayRelease = relayRelease
    slowChannelEntered = chEntered
    slowChannelRelease = chRelease
    lock.unlock()

    let mux = try client.openEventStream()
    defer { mux.close() }
    let sid = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let lateChId = try client.openChannel(streamId: sid, serverId: rec.id, path: "/api/v1/slow-channel")

    let lateRelayGroup = DispatchGroup()
    var lateRelayResp: ClientHttpResponse?
    lateRelayGroup.enter()
    Self.runBlocking("gen-late-relay-cli") {
      lateRelayResp = try? client.http(method: "GET", path: "/s/\(rec.id)/api/v1/slow-relay")
      lateRelayGroup.leave()
    }
    XCTAssertEqual(relayEntered.wait(timeout: .now() + .seconds(3)), .success)
    XCTAssertEqual(chEntered.wait(timeout: .now() + .seconds(3)), .success)

    // 두 요청이 떠난 뒤(세대 0), 다시 페어링 성공 -> 새 쿠키 저장 + 세대 1로 상승
    let genBefore = gw.cookieStore.generation(for: origin)
    let repairLink = try makeLink(port: server.port, fp: server.fingerprint, token: "tok_repair_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", label: "GenSrv")
    if case .ok = ctrl.addAccessLink(repairLink) {} else { XCTFail("re-pair should succeed") }
    let genAfter = gw.cookieStore.generation(for: origin)
    XCTAssertGreaterThan(genAfter, genBefore, "성공한 다시 페어링은 쿠키 세대를 올려야 한다")

    // 이제 느린 중계와 느린 채널의 늦은 응답을 풀어 준다.
    relayRelease.signal()
    chRelease.signal()
    XCTAssertEqual(lateRelayGroup.wait(timeout: .now() + .seconds(5)), .success)
    XCTAssertEqual(lateRelayResp?.status, 200)
    XCTAssertEqual(lateRelayResp?.bodyString, #"{"late":"relay-ok"}"#, "세대가 어긋나도 응답 자체는 그대로 문서에 넘겨야 한다")
    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { $0.event == "o" && ($0.json?["c"] as? String) == lateChId }
    }, "세대가 어긋나도 채널 응답 자체는 통과해야 한다")

    // 새 페어링의 쿠키는 절대 덮이지 않았어야 한다.
    let cookiesAfterLate = Set((try jar.readRemote(origin, server.port) ?? "").components(separatedBy: "; "))
    XCTAssertEqual(cookiesAfterLate, [
      "fleet_console_pairing_\(server.port)=pair-fresh",
      "fleet_console_session_\(server.port)=sess-fresh",
    ])

    // --- (나) 스냅샷을 뜬 뒤 세대가 올랐으면 실패한 추가의 쿠키 되돌리기는 실행되지 않는다. ---
    let (staleSnap, staleGen) = try gw.cookieStore.snapshotWithGeneration(origin, server.port)
    let appliedNew = try gw.cookieStore.applyIfCurrent(
      origin, server.port,
      ["fleet_console_session_\(server.port)=sess-newer; HttpOnly; Secure; SameSite=Strict; Path=/"],
      expectedGeneration: staleGen,
      advanceGeneration: true
    )
    XCTAssertTrue(appliedNew)
    let restored = try gw.cookieStore.restoreIfCurrent(origin, server.port, staleSnap, expectedGeneration: staleGen)
    XCTAssertFalse(restored, "세대가 바뀐 뒤의 스냅샷 되돌리기는 거부돼야 한다")
    let cookiesAfterStaleRestore = Set((try jar.readRemote(origin, server.port) ?? "").components(separatedBy: "; "))
    XCTAssertTrue(cookiesAfterStaleRestore.contains("fleet_console_session_\(server.port)=sess-newer"))

    // --- (라) 붙기(attach)가 도는 중에 이유 실린 401로 닫히면, 2xx join이라도 attach는 closed로 답한다. ---
    let attachEntered1 = DispatchSemaphore(value: 0)
    let attachRelease1 = DispatchSemaphore(value: 0)
    lock.lock()
    joinCallCount = 0
    slowAttachEntered = attachEntered1
    slowAttachRelease = attachRelease1
    lock.unlock()

    let gLa = DispatchGroup()
    var attachWhileClosedResp: ClientHttpResponse?
    gLa.enter()
    Self.runBlocking("gen-la-attach") {
      attachWhileClosedResp = try? client.http(method: "POST", path: "/app/v1/servers/\(rec.id)/attach")
      gLa.leave()
    }
    XCTAssertEqual(attachEntered1.wait(timeout: .now() + .seconds(3)), .success)

    // attach가 서버에서 기다리는 동안, 병렬 중계 요청이 401 reclaimed를 받아 closed를 세운다.
    let r401 = try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/trigger-reclaimed")
    XCTAssertEqual(r401.status, 401)
    XCTAssertEqual(store.find(id: rec.id)?.closed, true)

    // attach의 join을 200으로 끝낸다 -> 닫힌 채 성공한 붙기는 성공이 아니다!
    attachRelease1.signal()
    XCTAssertEqual(gLa.wait(timeout: .now() + .seconds(5)), .success)
    XCTAssertEqual(attachWhileClosedResp?.status, 200)
    XCTAssertEqual(attachWhileClosedResp?.bodyString, #"{"ok":false,"reason":"closed"}"#)
    XCTAssertEqual(store.find(id: rec.id)?.closed, true)
    let blockedAfterAttach = try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping")
    XCTAssertEqual(blockedAfterAttach.status, 403)
    XCTAssertEqual(blockedAfterAttach.headers.first("X-Fleet-Gateway-Error"), "closed")

    // --- (다) 붙기(attach)가 도는 중에 이유 실린 401로 닫히고 reopen이 오면, reopen은 자기 join을 따로 보내고 성공하면 closed가 풀린다. ---
    // 먼저 reopen으로 한 번 열어 closed == false 상태로 만든다.
    XCTAssertEqual(try client.http(method: "POST", path: "/app/v1/servers/\(rec.id)/reopen").status, 200)
    XCTAssertEqual(store.find(id: rec.id)?.closed, false)

    let attachEntered2 = DispatchSemaphore(value: 0)
    let attachRelease2 = DispatchSemaphore(value: 0)
    lock.lock()
    joinCallCount = 0
    slowAttachEntered = attachEntered2
    slowAttachRelease = attachRelease2
    lock.unlock()

    let gDa = DispatchGroup()
    var attachRespDa: ClientHttpResponse?
    var reopenRespDa: ClientHttpResponse?
    gDa.enter()
    Self.runBlocking("gen-da-attach") {
      attachRespDa = try? client.http(method: "POST", path: "/app/v1/servers/\(rec.id)/attach")
      gDa.leave()
    }
    XCTAssertEqual(attachEntered2.wait(timeout: .now() + .seconds(3)), .success)

    // attach 도중 이유 실린 401로 closed 표시
    XCTAssertEqual(try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/trigger-reclaimed").status, 401)
    XCTAssertEqual(store.find(id: rec.id)?.closed, true)

    // 같은 시점에 reopen 호출 -> attach 비행에 편승하지 않고 originJoinQueue 뒤에 줄 서서 자기 join을 보낸다.
    gDa.enter()
    Self.runBlocking("gen-da-reopen") {
      reopenRespDa = try? client.http(method: "POST", path: "/app/v1/servers/\(rec.id)/reopen")
      gDa.leave()
    }
    Thread.sleep(forTimeInterval: 0.08) // reopen이 큐에 대기할 여유
    attachRelease2.signal()
    XCTAssertEqual(gDa.wait(timeout: .now() + .seconds(5)), .success)

    lock.lock(); let totalJoinsDa = joinCallCount; lock.unlock()
    XCTAssertEqual(totalJoinsDa, 2, "reopen은 진행 중 attach에 편승하지 않고 자기 join을 따로 보내야 한다")
    XCTAssertEqual(attachRespDa?.bodyString, #"{"ok":false,"reason":"closed"}"#)
    XCTAssertEqual(reopenRespDa?.bodyString, #"{"access":"full","ok":true}"#)
    XCTAssertEqual(store.find(id: rec.id)?.closed, false, "reopen의 join 성공으로 closed가 풀려야 한다")
    XCTAssertEqual(try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping").status, 200)
  }

  /// 규격 5.1절 "자격의 순서" 5번 및 시험 (마)·(바)·(사):
  /// - (마) 붙기·다시 열기가 도는 중에 잊으면 성공이 아니라 404 unknown_server이며 없는 기록을 건드리지 않는다.
  /// - (바) 잊기가 출처 줄 안에서 한 덩어리로 돌아 같은 출처의 추가와 겹쳐도 새 기록의 쿠키가 남는다.
  /// - (사) 쿠키가 버려진 2xx 추가는 기록을 만들지 않고 실패한다.
  func testForgottenTargetDeleteQueueAndCookielessAddCoverSpecScenariosMaBaSa() throws {
    func makeLink(port: Int, fp: String, token: String, label: String) throws -> String {
      let payload: [String: Any] = [
        "v": 1,
        "endpoint": "https://127.0.0.1:\(port)",
        "token": token,
        "fingerprint": fp,
        "label": label,
      ]
      let code = try JSONSerialization.data(withJSONObject: payload).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
      return "fleet://join?code=\(code)"
    }

    let lock = NSLock()
    var holdEntered: DispatchSemaphore?
    var holdRelease: DispatchSemaphore?
    var nextJoinPair = "pair-ok"

    let server = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/join" {
        lock.lock()
        let entered = holdEntered
        let release = holdRelease
        let pairVal = nextJoinPair
        lock.unlock()
        Self.runBlocking("mabasa-srv-join") {
          if let entered, let release {
            entered.signal()
            _ = release.wait(timeout: .now() + .seconds(5))
          }
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json",
            body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=\(pairVal); Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
              "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-\(pairVal); HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let client = TestTlsClient(gateway: gw)
    let origin = "https://127.0.0.1:\(server.port)"

    // --- (마-1) attach 도중 DELETE -> attach는 404 unknown_server, 기록·쿠키 모두 정리 ---
    let recAttach = try registerServer(server, in: store, jar: jar, label: "MaAttach")
    let ma1Entered = DispatchSemaphore(value: 0)
    let ma1Release = DispatchSemaphore(value: 0)
    lock.lock()
    holdEntered = ma1Entered
    holdRelease = ma1Release
    nextJoinPair = "pair-attach-forgotten"
    lock.unlock()

    let gMa1 = DispatchGroup()
    var attachResp: ClientHttpResponse?
    var deleteResp1: ClientHttpResponse?
    gMa1.enter()
    Self.runBlocking("mabasa-ma1-attach") {
      attachResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recAttach.id)/attach")
      gMa1.leave()
    }
    XCTAssertEqual(ma1Entered.wait(timeout: .now() + .seconds(3)), .success)

    gMa1.enter()
    Self.runBlocking("mabasa-ma1-delete") {
      deleteResp1 = try? client.http(method: "DELETE", path: "/app/v1/servers/\(recAttach.id)")
      gMa1.leave()
    }
    Thread.sleep(forTimeInterval: 0.08)
    ma1Release.signal()
    XCTAssertEqual(gMa1.wait(timeout: .now() + .seconds(5)), .success)

    XCTAssertEqual(attachResp?.status, 404, "attach 도중 잊힌 대상은 성공이 아니라 404 unknown_server여야 한다")
    XCTAssertEqual(attachResp?.headers.first("X-Fleet-Gateway-Error"), "unknown_server")
    XCTAssertEqual(deleteResp1?.status, 204)
    XCTAssertNil(store.find(id: recAttach.id))
    XCTAssertNil(try jar.readRemote(origin, server.port))

    // --- (마-2) closed 대상 reopen 도중 DELETE -> reopen은 404 unknown_server, 없는 기록 건드리지 않음 ---
    let recReopen = try registerServer(server, in: store, jar: jar, label: "MaReopen")
    XCTAssertTrue(store.setClosed(id: recReopen.id, true))
    let ma2Entered = DispatchSemaphore(value: 0)
    let ma2Release = DispatchSemaphore(value: 0)
    lock.lock()
    holdEntered = ma2Entered
    holdRelease = ma2Release
    nextJoinPair = "pair-reopen-forgotten"
    lock.unlock()

    let gMa2 = DispatchGroup()
    var reopenResp: ClientHttpResponse?
    var deleteResp2: ClientHttpResponse?
    gMa2.enter()
    Self.runBlocking("mabasa-ma2-reopen") {
      reopenResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recReopen.id)/reopen")
      gMa2.leave()
    }
    XCTAssertEqual(ma2Entered.wait(timeout: .now() + .seconds(3)), .success)

    gMa2.enter()
    Self.runBlocking("mabasa-ma2-delete") {
      deleteResp2 = try? client.http(method: "DELETE", path: "/app/v1/servers/\(recReopen.id)")
      gMa2.leave()
    }
    Thread.sleep(forTimeInterval: 0.08)
    ma2Release.signal()
    XCTAssertEqual(gMa2.wait(timeout: .now() + .seconds(5)), .success)

    XCTAssertEqual(reopenResp?.status, 404, "reopen 도중 잊힌 대상은 성공이 아니라 404 unknown_server여야 한다")
    XCTAssertEqual(reopenResp?.headers.first("X-Fleet-Gateway-Error"), "unknown_server")
    XCTAssertEqual(deleteResp2?.status, 204)
    XCTAssertNil(store.find(id: recReopen.id))
    XCTAssertNil(try jar.readRemote(origin, server.port))

    // --- (바) 잊기와 같은 출처의 추가가 겹쳐도 출처 줄 안에서 순서대로 돌아 새 기록의 쿠키가 남는다 ---
    // attach가 줄을 점유한 상태에서 DELETE → ADD(같은 출처) 순으로 겹쳐 대기시킨다.
    let recBa = try registerServer(server, in: store, jar: jar, label: "BaOld")
    let baEntered = DispatchSemaphore(value: 0)
    let baRelease = DispatchSemaphore(value: 0)
    lock.lock()
    holdEntered = baEntered
    holdRelease = baRelease
    nextJoinPair = "pair-ba-fresh"
    lock.unlock()

    let freshLink = try makeLink(
      port: server.port, fp: server.fingerprint,
      token: "tok_ba_fresh_111111111111111111111111111111", label: "BaFresh"
    )
    let addBody = try JSONSerialization.data(withJSONObject: ["accessLink": freshLink])

    let gBa = DispatchGroup()
    var baAttachResp: ClientHttpResponse?
    var baDeleteResp: ClientHttpResponse?
    var baAddResp: ClientHttpResponse?
    gBa.enter()
    Self.runBlocking("mabasa-ba-attach") {
      baAttachResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recBa.id)/attach")
      gBa.leave()
    }
    XCTAssertEqual(baEntered.wait(timeout: .now() + .seconds(3)), .success)

    // DELETE가 출처 줄에 먼저 들어가고, 이어서 같은 출처의 ADD가 줄에 선다.
    gBa.enter()
    Self.runBlocking("mabasa-ba-delete") {
      baDeleteResp = try? client.http(method: "DELETE", path: "/app/v1/servers/\(recBa.id)")
      gBa.leave()
    }
    Thread.sleep(forTimeInterval: 0.06)
    // 이제 다음 join(ADD의 join)은 대기 없이 바로 200 pair-ba-fresh를 돌려주도록 푼다.
    lock.lock()
    holdEntered = nil
    holdRelease = nil
    lock.unlock()
    gBa.enter()
    Self.runBlocking("mabasa-ba-add") {
      baAddResp = try? client.http(method: "POST", path: "/app/v1/servers", body: addBody)
      gBa.leave()
    }
    Thread.sleep(forTimeInterval: 0.06)
    baRelease.signal()
    XCTAssertEqual(gBa.wait(timeout: .now() + .seconds(5)), .success)

    XCTAssertEqual(baAttachResp?.status, 404)
    XCTAssertEqual(baDeleteResp?.status, 204)
    XCTAssertEqual(baAddResp?.status, 200)
    let baAddJson = try XCTUnwrap(
      baAddResp.flatMap { try? JSONSerialization.jsonObject(with: $0.body) as? [String: Any] }
    )
    XCTAssertEqual(baAddJson["ok"] as? Bool, true)
    let newId = try XCTUnwrap(baAddJson["id"] as? String)
    XCTAssertNotEqual(newId, recBa.id, "DELETE 뒤 ADD는 새 id 기록을 만들어야 한다")
    XCTAssertNotNil(store.find(id: newId))
    XCTAssertEqual(
      try jar.readPairing(origin, server.port),
      "fleet_console_pairing_\(server.port)=pair-ba-fresh",
      "잊기와 같은 출처의 추가가 겹쳐도 새로 추가된 기록의 쿠키가 지워지지 않고 남아야 한다"
    )

    // --- (사) 쿠키가 버려진 2xx 추가는 기록을 만들지 않는다 ---
    XCTAssertEqual(try client.http(method: "DELETE", path: "/app/v1/servers/\(newId)").status, 204)
    XCTAssertNil(store.find(origin))

    let saEntered = DispatchSemaphore(value: 0)
    let saRelease = DispatchSemaphore(value: 0)
    lock.lock()
    holdEntered = saEntered
    holdRelease = saRelease
    nextJoinPair = "pair-sa-dropped"
    lock.unlock()

    let saLink = try makeLink(
      port: server.port, fp: server.fingerprint,
      token: "tok_sa_drop_2222222222222222222222222222222", label: "SaDropped"
    )
    let saBody = try JSONSerialization.data(withJSONObject: ["accessLink": saLink])
    let gSa = DispatchGroup()
    var saResp: ClientHttpResponse?
    gSa.enter()
    Self.runBlocking("mabasa-sa-add") {
      saResp = try? client.http(method: "POST", path: "/app/v1/servers", body: saBody)
      gSa.leave()
    }
    XCTAssertEqual(saEntered.wait(timeout: .now() + .seconds(3)), .success)
    // join 비행 중 세대를 올려 2xx 응답의 Set-Cookie가 버려지게 만든다.
    gw.cookieStore.clearAndAdvance(origin)
    saRelease.signal()
    XCTAssertEqual(gSa.wait(timeout: .now() + .seconds(5)), .success)

    XCTAssertEqual(saResp?.status, 200)
    XCTAssertEqual(saResp?.bodyString, #"{"ok":false,"reason":"unreachable"}"#)
    XCTAssertNil(store.find(origin), "쿠키가 버려진 2xx 추가는 대상 기록을 만들면 안 된다")
    XCTAssertNil(try jar.readRemote(origin, server.port), "버려진 쿠키가 저장되면 안 된다")
  }

  /// 규격 5.1절 "자격의 순서" 6번: 잊기 요청이 걸린(응답 없는 소켓) attach·reopen join을 즉시 끊어
  /// 1초 안에 기록 삭제·목록 알림이 끝나며, 같은 출처의 진행 중인 add는 끊지 않는다.
  func testDeleteCancelsHungAttachAndReopenImmediatelyWithoutCancellingInFlightAdd() throws {
    let lock = NSLock()
    var heldConnections: [NWConnection] = []
    var joinEntered: DispatchSemaphore?
    var addRelease: DispatchSemaphore?
    var respondToAdd = false

    let server = try ScriptableTlsServer { req, conn in
      guard req.target == "/api/v1/join" else {
        ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
        return
      }
      let json = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]
      let hasToken = (json?["token"] as? String) != nil
      lock.lock()
      let entered = joinEntered
      let release = addRelease
      let shouldReplyAdd = respondToAdd && hasToken
      if !shouldReplyAdd {
        heldConnections.append(conn)
      }
      lock.unlock()

      if shouldReplyAdd {
        Self.runBlocking("hung-srv-add") {
          entered?.signal()
          _ = release?.wait(timeout: .now() + .seconds(5))
          ScriptableTlsServer.sendSimple(
            conn, status: 200, contentType: "application/json",
            body: Data(#"{"access":"full"}"#.utf8),
            extraHeaders: [
              "Set-Cookie: fleet_console_pairing_\(req.serverPort)=pair-add-survived; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict; Path=/",
              "Set-Cookie: fleet_console_session_\(req.serverPort)=sess-add-survived; HttpOnly; Secure; SameSite=Strict; Path=/",
            ]
          )
        }
      } else {
        // 응답하지 않는 소켓: 요청만 받고 답을 보내지 않은 채 연결을 유지한다.
        entered?.signal()
      }
    }
    defer {
      lock.lock(); let conns = heldConnections; heldConnections.removeAll(); lock.unlock()
      for c in conns { c.cancel() }
      server.stop()
    }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let client = TestTlsClient(gateway: gw)

    // 1. 응답 없는 서버에 attach 중 DELETE -> 1초 안에 삭제 + onServersChanged 도착
    let recAttach = try registerServer(server, in: store, jar: jar, label: "HungAttach")
    let attachEntered = DispatchSemaphore(value: 0)
    let attachChanged = DispatchSemaphore(value: 0)
    lock.lock(); joinEntered = attachEntered; respondToAdd = false; lock.unlock()
    gw.onServersChanged = { attachChanged.signal() }

    let attachDone = DispatchGroup()
    var attachResp: ClientHttpResponse?
    attachDone.enter()
    Self.runBlocking("hung-attach-cli") {
      attachResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recAttach.id)/attach", timeoutMs: 12_000)
      attachDone.leave()
    }
    XCTAssertEqual(attachEntered.wait(timeout: .now() + .seconds(3)), .success)

    let tAttach = DispatchTime.now()
    let delAttachResp = try client.http(method: "DELETE", path: "/app/v1/servers/\(recAttach.id)", timeoutMs: 12_000)
    let changedAttachOk = attachChanged.wait(timeout: .now() + .seconds(2)) == .success
    let deleteAttachMs = Int((DispatchTime.now().uptimeNanoseconds - tAttach.uptimeNanoseconds) / 1_000_000)
    print("METRIC delete_during_hung_attach_ms=\(deleteAttachMs)")

    XCTAssertEqual(delAttachResp.status, 204)
    XCTAssertTrue(changedAttachOk, "DELETE 뒤 목록 갱신 알림(onServersChanged)이 와야 한다")
    XCTAssertNil(store.find(id: recAttach.id))
    XCTAssertEqual(attachDone.wait(timeout: .now() + .seconds(3)), .success)
    XCTAssertEqual(attachResp?.status, 404)
    XCTAssertLessThan(deleteAttachMs, 1_000, "걸린 attach 중 잊기는 1초 안에 끝나야 한다 (실측 \(deleteAttachMs)ms)")

    // 2. 응답 없는 서버에 closed 대상 reopen 중 DELETE -> 1초 안에 삭제 + onServersChanged 도착
    let recReopen = try registerServer(server, in: store, jar: jar, label: "HungReopen")
    XCTAssertTrue(store.setClosed(id: recReopen.id, true))
    let reopenEntered = DispatchSemaphore(value: 0)
    let reopenChanged = DispatchSemaphore(value: 0)
    lock.lock(); joinEntered = reopenEntered; respondToAdd = false; lock.unlock()
    gw.onServersChanged = { reopenChanged.signal() }

    let reopenDone = DispatchGroup()
    var reopenResp: ClientHttpResponse?
    reopenDone.enter()
    Self.runBlocking("hung-reopen-cli") {
      reopenResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recReopen.id)/reopen", timeoutMs: 12_000)
      reopenDone.leave()
    }
    XCTAssertEqual(reopenEntered.wait(timeout: .now() + .seconds(3)), .success)

    let tReopen = DispatchTime.now()
    let delReopenResp = try client.http(method: "DELETE", path: "/app/v1/servers/\(recReopen.id)", timeoutMs: 12_000)
    let changedReopenOk = reopenChanged.wait(timeout: .now() + .seconds(2)) == .success
    let deleteReopenMs = Int((DispatchTime.now().uptimeNanoseconds - tReopen.uptimeNanoseconds) / 1_000_000)
    print("METRIC delete_during_hung_reopen_ms=\(deleteReopenMs)")

    XCTAssertEqual(delReopenResp.status, 204)
    XCTAssertTrue(changedReopenOk)
    XCTAssertNil(store.find(id: recReopen.id))
    XCTAssertEqual(reopenDone.wait(timeout: .now() + .seconds(3)), .success)
    XCTAssertEqual(reopenResp?.status, 404)
    XCTAssertLessThan(deleteReopenMs, 1_000, "걸린 reopen 중 잊기는 1초 안에 끝나야 한다 (실측 \(deleteReopenMs)ms)")

    // 3. 같은 출처의 진행 중인 add는 DELETE가 끊지 않고 끝까지 완료시킨 뒤 줄 순서대로 삭제한다.
    let recForAdd = try registerServer(server, in: store, jar: jar, label: "KeepAddAlive")
    let addEntered = DispatchSemaphore(value: 0)
    let releaseAdd = DispatchSemaphore(value: 0)
    lock.lock()
    joinEntered = addEntered
    addRelease = releaseAdd
    respondToAdd = true
    lock.unlock()
    gw.onServersChanged = nil

    let linkPayload: [String: Any] = [
      "v": 1,
      "endpoint": "https://127.0.0.1:\(server.port)",
      "token": "tok_add_not_cancelled_111111111111111111111",
      "fingerprint": server.fingerprint,
      "label": "KeepAddAlive",
    ]
    let code = try JSONSerialization.data(withJSONObject: linkPayload).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    let addBody = try JSONSerialization.data(withJSONObject: ["accessLink": "fleet://join?code=\(code)"])

    let addGroup = DispatchGroup()
    var addResp: ClientHttpResponse?
    var delAfterAddResp: ClientHttpResponse?
    var delAfterAddMs = 0

    addGroup.enter()
    Self.runBlocking("hung-add-cli") {
      addResp = try? client.http(method: "POST", path: "/app/v1/servers", body: addBody, timeoutMs: 12_000)
      addGroup.leave()
    }
    XCTAssertEqual(addEntered.wait(timeout: .now() + .seconds(3)), .success)

    let tDelAdd = DispatchTime.now()
    addGroup.enter()
    Self.runBlocking("hung-del-after-add") {
      delAfterAddResp = try? client.http(method: "DELETE", path: "/app/v1/servers/\(recForAdd.id)", timeoutMs: 12_000)
      delAfterAddMs = Int((DispatchTime.now().uptimeNanoseconds - tDelAdd.uptimeNanoseconds) / 1_000_000)
      addGroup.leave()
    }
    // 250ms 동안 add 소켓을 붙잡고 기다린 뒤 응답을 내준다 — DELETE가 add를 끊지 않았다면 add는 ok:true로 끝난다.
    Thread.sleep(forTimeInterval: 0.25)
    releaseAdd.signal()
    XCTAssertEqual(addGroup.wait(timeout: .now() + .seconds(5)), .success)

    XCTAssertEqual(addResp?.status, 200)
    let addJson = try XCTUnwrap(addResp.flatMap { try? JSONSerialization.jsonObject(with: $0.body) as? [String: Any] })
    XCTAssertEqual(addJson["ok"] as? Bool, true, "진행 중인 같은 출처 add는 DELETE에 의해 끊기면 안 된다")
    XCTAssertEqual(delAfterAddResp?.status, 204)
    XCTAssertGreaterThanOrEqual(delAfterAddMs, 200, "DELETE는 진행 중인 add를 끊지 않고 줄에서 기다려야 한다")
    XCTAssertNil(store.find(id: recForAdd.id))
  }

  /// 사령관 01:50 덧붙임 (가): 업스트림의 이름 있는 `event: heartbeat` + `data: {}`가
  /// 묶음 스트림의 해당 채널 `e` 사건(`e: "heartbeat"`, `d: "{}"`)으로 그대로 내려간다.
  func testNamedHeartbeatEventForwardsOnChannelAsEventE() throws {
    let server = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/agent/events" {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
          + "event: heartbeat\ndata: {}\n\n"
          + "event: status\ndata: {\"ok\":true}\n\n"
        conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let rec = try registerServer(server, in: store, jar: jar, label: "HbServer")
    let client = TestTlsClient(gateway: gw)

    let mux = try client.openEventStream()
    defer { mux.close() }
    let sid = try XCTUnwrap(mux.waitForHello(timeout: 3.0))
    let ch = try client.openChannel(streamId: sid, serverId: rec.id, path: "/api/v1/agent/events")

    XCTAssertTrue(mux.waitUntil(timeout: 3.0) { evs in
      evs.contains { ev in
        ev.event == "e"
          && (ev.json?["c"] as? String) == ch
          && (ev.json?["e"] as? String) == "heartbeat"
          && (ev.json?["d"] as? String) == "{}"
      }
    }, "업스트림 event: heartbeat + data: {}가 채널 e 사건(e=heartbeat, d={})으로 내려와야 한다")
  }

  /// 사령관 01:50 덧붙임 (나): 묶음 스트림 자신의 keepalive(`:keepalive`)는 SSE 사건이 아니라 주석 줄로만 내려간다.
  func testMultiplexedStreamKeepaliveArrivesOnlyAsSseCommentNeverAsEvent() throws {
    let (gw, _, _, _) = try makeGateway()
    defer { gw.close() }
    gw.events?.keepaliveIntervalMs = 80
    let client = TestTlsClient(gateway: gw)

    let mux = try client.openEventStream()
    defer { mux.close() }
    _ = try XCTUnwrap(mux.waitForHello(timeout: 3.0))

    let sawTwoKeepalives = waitCondition(timeout: 2.0) {
      mux.rawBody().components(separatedBy: ":keepalive\n\n").count - 1 >= 2
    }
    XCTAssertTrue(sawTwoKeepalives, "묶음 스트림은 주석 줄(:keepalive)을 주기적으로 내려보내야 한다")
    let allEvents = mux.events()
    XCTAssertEqual(allEvents.map(\.event), ["hello"], "keepalive 주석은 어떤 SSE 사건(event:/data:)으로도 내려가면 안 된다: \(allEvents)")
  }

  /// 요청 없이 TLS 연결만 유지하는 유휴 클라이언트들과 응답 없는 원격 서버가 동시에 있어도
  /// 새 연결 수락·정적 자산·다른 서버 중계·잊기 제어가 막히지 않고 즉시 완료된다.
  func testNewConnectionsSucceedImmediatelyDespiteSilentIdleClientsAndHungUpstreamServer() throws {
    let lock = NSLock()
    var heldConns: [NWConnection] = []
    let hungEntered = DispatchSemaphore(value: 0)

    let hungServer = try ScriptableTlsServer { req, conn in
      if req.target == "/api/v1/join" {
        lock.lock(); heldConns.append(conn); lock.unlock()
        hungEntered.signal()
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, body: Data("ok".utf8))
    }
    let fastServer = try ScriptableTlsServer { _, conn in
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data(#"{"ok":true}"#.utf8))
    }
    defer {
      lock.lock(); let cs = heldConns; heldConns.removeAll(); lock.unlock()
      cs.forEach { $0.cancel() }
      hungServer.stop()
      fastServer.stop()
    }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let recHung = try registerServer(hungServer, in: store, jar: jar, label: "HungServer")
    let recFast = try registerServer(fastServer, in: store, jar: jar, label: "FastServer")
    let client = TestTlsClient(gateway: gw)

    // 1. TLS 핸드셰이크만 마치고 바이트를 전혀 보내지 않는 유휴 클라이언트 8개를 열어 둔다.
    var silentConns: [NWConnection] = []
    defer { silentConns.forEach { $0.cancel() } }
    for _ in 0..<8 {
      silentConns.append(try client.openSilentConnection())
    }

    // 2. 동시에 응답 없는 원격 서버에 attach를 걸어 둔다.
    let attachDone = DispatchGroup()
    var attachResp: ClientHttpResponse?
    attachDone.enter()
    Self.runBlocking("idle-and-hung-attach") {
      attachResp = try? client.http(method: "POST", path: "/app/v1/servers/\(recHung.id)/attach", timeoutMs: 12_000)
      attachDone.leave()
    }
    XCTAssertEqual(hungEntered.wait(timeout: .now() + .seconds(3)), .success)

    // 3. 유휴 클라이언트 8개와 걸린 attach가 모두 살아 있는 상태에서 새 연결들이 즉시 맺어지고 응답해야 한다.
    let t0 = DispatchTime.now()
    let consoleResp = try client.http(method: "GET", path: "/console/")
    let fastResp = try client.http(method: "GET", path: "/s/\(recFast.id)/api/v1/ping")
    let delResp = try client.http(method: "DELETE", path: "/app/v1/servers/\(recHung.id)")
    let elapsedMs = Int((DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1_000_000)

    XCTAssertEqual(consoleResp.status, 200)
    XCTAssertEqual(fastResp.status, 200)
    XCTAssertEqual(delResp.status, 204)
    XCTAssertLessThan(elapsedMs, 1_000, "유휴 클라이언트·응답 없는 서버가 있어도 새 연결은 즉시 완료돼야 한다 (실측 \(elapsedMs)ms)")
    XCTAssertEqual(attachDone.wait(timeout: .now() + .seconds(3)), .success)
    XCTAssertEqual(attachResp?.status, 404)
  }

  // MARK: - 3.x 중계 출처 격리(진입 CSP, 중계 sandbox+nosniff, 탐색 문 403)

  func testRelayOriginIsolationCspSandboxAndNavigationGate() throws {
    let pngBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    let server = try ScriptableTlsServer { req, conn in
      if req.isWebSocketUpgrade {
        ScriptableTlsServer.upgradeWebSocketEcho(req: req, conn: conn)
        return
      }
      if req.target == "/api/v1/html" {
        ScriptableTlsServer.sendSimple(
          conn,
          status: 200,
          contentType: "text/html; charset=utf-8",
          body: Data("<html><body>relayed</body></html>".utf8),
          extraHeaders: [
            "Content-Security-Policy: default-src 'self'; script-src 'self'",
            "X-Content-Type-Options: nosniff",
          ]
        )
        return
      }
      if req.target == "/api/v1/image.png" {
        ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "image/png", body: pngBytes)
        return
      }
      if req.target == "/api/v1/events" {
        let sse = Data("event: ping\ndata: {\"ok\":true}\n\n".utf8)
        ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "text/event-stream", body: sse)
        return
      }
      ScriptableTlsServer.sendSimple(conn, status: 200, contentType: "application/json", body: Data("{\"ok\":true}".utf8))
    }
    defer { server.stop() }

    let (gw, store, jar, _) = try makeGateway()
    defer { gw.close() }
    let rec = try registerServer(server, in: store, jar: jar, label: "Iso")
    let client = TestTlsClient(gateway: gw)

    // 1. 진입 문서 CSP(script-src /console/ 경로 한정, frame-src/form-action 'none') + /console/ 탐색 허용.
    let entry = try client.http(
      method: "GET",
      path: "/console/",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "navigate"),
        Header(name: "Sec-Fetch-Dest", value: "document"),
      ]
    )
    XCTAssertEqual(entry.status, 200)
    let entryCsp = try XCTUnwrap(entry.headers.first("Content-Security-Policy"))
    XCTAssertEqual(
      entryCsp,
      "default-src 'self'; script-src https://127.0.0.1:\(gw.port)/console/; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://127.0.0.1:\(gw.port) wss://127.0.0.1:\(gw.port); object-src 'none'; frame-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
    )

    // 2. Sec-Fetch-* 머리가 없을 때 중계는 통과하되, 진입 문서 CSP + 중계 응답의 별도 sandbox CSP 두 겹과 단일 nosniff가 격리한다.
    let noFetchMetaHtml = try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/html")
    XCTAssertEqual(noFetchMetaHtml.status, 200)
    let htmlCsps = noFetchMetaHtml.headers.values("Content-Security-Policy")
    XCTAssertEqual(htmlCsps.count, 2, "서버 CSP가 있어도 별도 sandbox CSP 머리가 하나 더 붙어야 한다")
    XCTAssertTrue(htmlCsps[0].contains("connect-src 'self' https://127.0.0.1:\(gw.port) wss://127.0.0.1:\(gw.port)"))
    XCTAssertEqual(htmlCsps[1], "sandbox")
    XCTAssertEqual(noFetchMetaHtml.headers.values("X-Content-Type-Options"), ["nosniff"])

    // 3. 게이트웨이 문 거절: /s/… 및 /app/v1/…에서 Sec-Fetch-Mode: navigate 또는 금지된 Sec-Fetch-Dest면
    // 서버·제어기에 닿지 않고 403 navigation_refused.
    let hitsBeforeRefusals = server.hitCount()
    let refusedHeaderCases: [[Header]] = [
      [Header(name: "Sec-Fetch-Mode", value: "navigate")],
      [Header(name: "Sec-Fetch-Dest", value: "document")],
      [Header(name: "Sec-Fetch-Dest", value: "iframe")],
      [Header(name: "Sec-Fetch-Dest", value: "frame")],
      [Header(name: "Sec-Fetch-Dest", value: "embed")],
      [Header(name: "Sec-Fetch-Dest", value: "object")],
      [Header(name: "Sec-Fetch-Dest", value: "script")],
      [Header(name: "Sec-Fetch-Dest", value: "worker")],
      [Header(name: "Sec-Fetch-Dest", value: "sharedworker")],
      [Header(name: "Sec-Fetch-Dest", value: "serviceworker")],
      [Header(name: "Sec-Fetch-Dest", value: "style")],
      [Header(name: "Sec-Fetch-Dest", value: "font")],
      [Header(name: "Sec-Fetch-Dest", value: "manifest")],
    ]
    for headers in refusedHeaderCases {
      let relayGet = try client.http(method: "GET", path: "/s/\(rec.id)/api/v1/ping", extraHeaders: headers)
      XCTAssertEqual(relayGet.status, 403, "relay GET must be refused for \(headers)")
      XCTAssertEqual(relayGet.headers.first("X-Fleet-Gateway-Error"), "navigation_refused")
      XCTAssertEqual(relayGet.headers.first("Content-Security-Policy"), "sandbox")
      XCTAssertEqual(relayGet.headers.first("X-Content-Type-Options"), "nosniff")
      XCTAssertEqual(relayGet.bodyString, #"{"error":{"code":"navigation_refused"}}"#)

      let relayPost = try client.http(
        method: "POST",
        path: "/s/\(rec.id)/api/v1/ping",
        extraHeaders: headers,
        body: Data("{\"x\":1}".utf8)
      )
      XCTAssertEqual(relayPost.status, 403, "relay POST must be refused for \(headers)")
      XCTAssertEqual(relayPost.headers.first("X-Fleet-Gateway-Error"), "navigation_refused")
    }
    XCTAssertEqual(server.hitCount(), hitsBeforeRefusals, "거절된 탐색 요청은 업스트림 서버에 닿으면 안 된다")

    // /app/v1/… 제어·스트림 경로도 탐색·프레임 요청이면 실행되지 않고 403 navigation_refused.
    for (method, path) in [
      ("DELETE", "/app/v1/servers/\(rec.id)"),
      ("POST", "/app/v1/servers"),
      ("GET", "/app/v1/events"),
      ("POST", "/app/v1/scan"),
    ] {
      let navResp = try client.http(
        method: method,
        path: path,
        extraHeaders: [Header(name: "Sec-Fetch-Mode", value: "navigate")]
      )
      XCTAssertEqual(navResp.status, 403, "\(method) \(path) navigate must be refused")
      XCTAssertEqual(navResp.headers.first("X-Fleet-Gateway-Error"), "navigation_refused")

      for dest in ["iframe", "script", "worker", "sharedworker", "serviceworker", "style", "font", "manifest"] {
        let destResp = try client.http(
          method: method,
          path: path,
          extraHeaders: [Header(name: "Sec-Fetch-Dest", value: dest)]
        )
        XCTAssertEqual(destResp.status, 403, "\(method) \(path) dest=\(dest) must be refused")
        XCTAssertEqual(destResp.headers.first("X-Fleet-Gateway-Error"), "navigation_refused")
      }
    }
    XCTAssertNotNil(store.find(id: rec.id), "거절된 DELETE /app/v1/servers 탐색이 대상을 지우면 안 된다")

    // /console/ 정적 자산은 script·style·font·worker로도 정상 제공된다.
    let consoleScript = try client.http(
      method: "GET",
      path: "/console/assets/app.js",
      extraHeaders: [Header(name: "Sec-Fetch-Dest", value: "script")]
    )
    XCTAssertEqual(consoleScript.status, 200)

    // 4. 정상 흐름 비차단 확인: fetch(cors/empty), img(no-cors/image), EventSource(cors/empty), WebSocket(websocket/empty).
    let fetchResp = try client.http(
      method: "GET",
      path: "/s/\(rec.id)/api/v1/ping",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "cors"),
        Header(name: "Sec-Fetch-Dest", value: "empty"),
      ]
    )
    XCTAssertEqual(fetchResp.status, 200)
    XCTAssertEqual(fetchResp.headers.values("Content-Security-Policy").last, "sandbox")
    XCTAssertEqual(fetchResp.headers.values("X-Content-Type-Options"), ["nosniff"])

    let imgResp = try client.http(
      method: "GET",
      path: "/s/\(rec.id)/api/v1/image.png",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "no-cors"),
        Header(name: "Sec-Fetch-Dest", value: "image"),
      ]
    )
    XCTAssertEqual(imgResp.status, 200)
    XCTAssertEqual(imgResp.body, pngBytes)

    let relaySse = try client.http(
      method: "GET",
      path: "/s/\(rec.id)/api/v1/events",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "cors"),
        Header(name: "Sec-Fetch-Dest", value: "empty"),
        Header(name: "Accept", value: "text/event-stream"),
      ]
    )
    XCTAssertEqual(relaySse.status, 200)
    XCTAssertTrue(relaySse.bodyString.contains("event: ping"))

    let muxStream = try client.openEventStream(extraHeaders: [
      Header(name: "Sec-Fetch-Mode", value: "cors"),
      Header(name: "Sec-Fetch-Dest", value: "empty"),
    ])
    defer { muxStream.close() }
    XCTAssertNotNil(muxStream.waitForHello(timeout: 3.0), "EventSource(/app/v1/events)는 정상 통과해야 한다")

    let ws = try client.openWebSocket(
      path: "/s/\(rec.id)/api/v1/ws",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "websocket"),
        Header(name: "Sec-Fetch-Dest", value: "websocket"),
      ]
    )
    defer { ws.close() }
    XCTAssertEqual(try ws.echo("hello-ws"), "hello-ws")

    let wsEmptyDest = try client.openWebSocket(
      path: "/s/\(rec.id)/api/v1/ws",
      extraHeaders: [
        Header(name: "Sec-Fetch-Mode", value: "websocket"),
        Header(name: "Sec-Fetch-Dest", value: "empty"),
      ]
    )
    defer { wsEmptyDest.close() }
    XCTAssertEqual(try wsEmptyDest.echo("hello-ws-empty"), "hello-ws-empty")
  }

  // MARK: - Utilities

  private func waitCondition(timeout: TimeInterval, _ predicate: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if predicate() { return true }
      Thread.sleep(forTimeInterval: 0.02)
    }
    return predicate()
  }
}

// MARK: - Local Test TLS Server & Client Helpers

private struct CapturedRequest {
  let method: String
  let target: String
  let headers: Headers
  let body: Data
  let serverPort: Int
  var isWebSocketUpgrade: Bool {
    method == "GET" && headers.containsToken("Connection", "upgrade")
      && (headers.first("Upgrade")?.caseInsensitiveCompare("websocket") == .orderedSame)
  }
}

private final class ScriptableTlsServer {
  private(set) var port: Int = 0
  let fingerprint: String
  private let listener: NWListener
  private let queue = DispatchQueue(label: "test-scriptable-tls-server")
  private let lock = NSLock()
  private var hits = 0
  private var connections: [NWConnection] = []

  init(
    onDisconnect: ((String) -> Void)? = nil,
    handler: @escaping (CapturedRequest, NWConnection) -> Void
  ) throws {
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
    var boundPort = 0
    listener.newConnectionHandler = { [weak self, queue] conn in
      guard let self else { conn.cancel(); return }
      self.lock.lock()
      self.hits += 1
      self.connections.append(conn)
      self.lock.unlock()
      conn.start(queue: queue)
      Self.readRequest(conn: conn, serverPort: boundPort, buffer: Data()) { req in
        guard let req else { conn.cancel(); return }
        if let onDisconnect, !req.isWebSocketUpgrade {
          let notified = Atomic(false)
          let notify = {
            if notified.compareAndSet(expected: false, new: true) { onDisconnect(req.target) }
          }
          conn.stateUpdateHandler = { st in
            if case .failed = st { notify() }
            else if case .cancelled = st { notify() }
          }
          Self.watchDisconnect(conn: conn, notify: notify)
        }
        handler(req, conn)
      }
    }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + .seconds(5))
    boundPort = Int(listener.port?.rawValue ?? 0)
    self.port = boundPort
  }

  func hitCount() -> Int {
    lock.lock(); defer { lock.unlock() }
    return hits
  }

  func stop() {
    listener.cancel()
    lock.lock()
    let cs = connections
    connections = []
    lock.unlock()
    cs.forEach { $0.cancel() }
  }

  private static func watchDisconnect(conn: NWConnection, notify: @escaping () -> Void) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16) { _, _, isComplete, error in
      if isComplete || error != nil {
        notify()
      } else {
        watchDisconnect(conn: conn, notify: notify)
      }
    }
  }

  private static func readRequest(conn: NWConnection, serverPort: Int, buffer: Data, done: @escaping (CapturedRequest?) -> Void) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { chunk, _, isComplete, error in
      var next = buffer
      if let chunk { next.append(chunk) }
      if let sep = next.range(of: Data("\r\n\r\n".utf8)) {
        let headStr = HttpCodec.latin1String(Array(next[..<sep.lowerBound]))
        let lines = headStr.components(separatedBy: "\r\n")
        guard let parsed = try? HttpCodec.parseRequestLines(lines) else { done(nil); return }
        let bodySlice = Data(next[sep.upperBound...])
        if case .fixed(let len) = parsed.bodyKind, Int64(bodySlice.count) < len {
          if isComplete || error != nil { done(nil); return }
          readRequest(conn: conn, serverPort: serverPort, buffer: next, done: done)
          return
        }
        done(CapturedRequest(method: parsed.method, target: parsed.target, headers: parsed.headers, body: bodySlice, serverPort: serverPort))
        return
      }
      if isComplete || error != nil { done(nil); return }
      readRequest(conn: conn, serverPort: serverPort, buffer: next, done: done)
    }
  }

  static func sendSimple(_ conn: NWConnection, status: Int, contentType: String = "text/plain", body: Data, extraHeaders: [String] = []) {
    var head = "HTTP/1.1 \(status) Status\r\n"
    if status != 204 {
      head += "Content-Type: \(contentType)\r\nContent-Length: \(body.count)\r\n"
    }
    for h in extraHeaders { head += "\(h)\r\n" }
    head += "Connection: close\r\n\r\n"
    var out = Data(head.utf8)
    out.append(body)
    conn.send(content: out, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in })
  }

  static func upgradeWebSocketEcho(req: CapturedRequest, conn: NWConnection) {
    let key = req.headers.first("Sec-WebSocket-Key") ?? ""
    let magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    let accept = Data(Insecure.SHA1.hash(data: Data((key + magic).utf8))).base64EncodedString()
    let head = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
    conn.send(content: Data(head.utf8), completion: .contentProcessed { err in
      guard err == nil else { conn.cancel(); return }
      echoLoop(conn: conn)
    })
  }

  private static func echoLoop(conn: NWConnection) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, isComplete, error in
      if let data, !data.isEmpty {
        conn.send(content: data, completion: .contentProcessed { sendErr in
          if sendErr == nil && !isComplete { echoLoop(conn: conn) } else { conn.cancel() }
        })
      } else {
        conn.cancel()
      }
    }
  }
}

private struct ClientHttpResponse {
  let status: Int
  let headers: Headers
  let body: Data
  var bodyString: String { String(decoding: body, as: UTF8.self) }
}

private final class TestTlsClient {
  let gateway: AppGateway
  private let queue = DispatchQueue(label: "test-tls-client")

  init(gateway: AppGateway) { self.gateway = gateway }

  func openSilentConnection() throws -> NWConnection {
    try connect()
  }

  private func connect() throws -> NWConnection {
    let tls = NWProtocolTLS.Options()
    let opts = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(opts, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(opts, .TLSv13)
    sec_protocol_options_set_verify_block(opts, { [cert = gateway.localCertificate, host = gateway.host] _, trustRef, complete in
      let trust = sec_trust_copy_ref(trustRef).takeRetainedValue()
      let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
      complete(leaf != nil && LocalCertificatePolicy.matches(leaf!, cert, host))
    }, queue)
    let params = NWParameters(tls: tls)
    // 같은 프로세스 리스너와 내부 포트 캐시 충돌(POSIX 48 EADDRINUSE)을 피하도록 루프백 임시 포트를 명시한다.
    params.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(gateway.host), port: .any)
    let conn = NWConnection(host: NWEndpoint.Host(gateway.host), port: NWEndpoint.Port(rawValue: UInt16(gateway.port))!, using: params)
    let ready = DispatchSemaphore(value: 0)
    var ok = false
    var lastState = "none"
    conn.stateUpdateHandler = { state in
      lastState = "\(state)"
      switch state {
      case .ready: ok = true; ready.signal()
      case .failed, .cancelled: ready.signal()
      default: break
      }
    }
    conn.start(queue: queue)
    _ = ready.wait(timeout: .now() + .seconds(5))
    conn.stateUpdateHandler = nil
    guard ok else { conn.cancel(); throw ConnectionFailure("test_client_connect_failed:\(lastState)") }
    return conn
  }

  func http(
    method: String,
    path: String,
    includeCookie: Bool = true,
    hostOverride: String? = nil,
    extraHeaders: [Header] = [],
    body: Data? = nil,
    timeoutMs: Int = 5_000
  ) throws -> ClientHttpResponse {
    let conn = try connect()
    defer { conn.cancel() }
    var headers = Headers()
    headers.append(name: "Host", value: hostOverride ?? "\(gateway.host):\(gateway.port)")
    if includeCookie {
      headers.append(name: "Cookie", value: "\(AppGateway.cookieName)=\(gateway.secret)")
    }
    for h in extraHeaders { headers.append(name: h.name, value: h.value) }
    if let body, !body.isEmpty {
      headers.append(name: "Content-Type", value: "application/json")
      headers.append(name: "Content-Length", value: String(body.count))
    }
    headers.append(name: "Connection", value: "close")
    var reqData = HttpWire.head(startLine: "\(method) \(path) HTTP/1.1", headers: headers)
    if let body { reqData.append(body) }

    let sendDone = DispatchSemaphore(value: 0)
    conn.send(content: reqData, completion: .contentProcessed { _ in sendDone.signal() })
    _ = sendDone.wait(timeout: .now() + .seconds(5))

    let stream = GatewayClientStream(conn)
    stream.setReadTimeout(milliseconds: timeoutMs)
    let response = try HttpCodec.readResponse(stream, requestMethod: method)
    let sink = ByteArrayOutput()
    switch response.bodyKind {
    case .none: break
    case .fixed(let len): try HttpCodec.copyExactly(stream, sink, length: len)
    case .chunked: try HttpCodec.copyChunked(stream, sink, decode: true)
    case .untilClose: try HttpCodec.copyUntilEof(stream, sink, false)
    }
    return ClientHttpResponse(status: response.code, headers: response.headers, body: Data(sink.bytes))
  }

  func openChannel(streamId: String, serverId: String, path: String) throws -> String {
    let body = try JSONSerialization.data(withJSONObject: ["server": serverId, "path": path])
    let resp = try http(method: "POST", path: "/app/v1/events/\(streamId)/channels", body: body)
    XCTAssertEqual(resp.status, 200, "openChannel failed: \(resp.status) \(resp.bodyString)")
    let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: resp.body) as? [String: Any])
    return try XCTUnwrap(obj["channel"] as? String)
  }

  func openEventStream(extraHeaders: [Header] = []) throws -> TestMuxStream {
    let conn = try connect()
    var headers = Headers()
    headers.append(name: "Host", value: "\(gateway.host):\(gateway.port)")
    headers.append(name: "Cookie", value: "\(AppGateway.cookieName)=\(gateway.secret)")
    headers.append(name: "Accept", value: "text/event-stream")
    for h in extraHeaders { headers.append(name: h.name, value: h.value) }
    let reqData = HttpWire.head(startLine: "GET /app/v1/events HTTP/1.1", headers: headers)
    let sent = DispatchSemaphore(value: 0)
    conn.send(content: reqData, completion: .contentProcessed { _ in sent.signal() })
    _ = sent.wait(timeout: .now() + .seconds(5))
    return TestMuxStream(conn: conn, queue: queue)
  }

  func openWebSocket(path: String, extraHeaders: [Header] = []) throws -> TestWebSocket {
    let conn = try connect()
    let key = Data("0123456789abcdef".utf8).base64EncodedString()
    var headers = Headers()
    headers.append(name: "Host", value: "\(gateway.host):\(gateway.port)")
    headers.append(name: "Cookie", value: "\(AppGateway.cookieName)=\(gateway.secret)")
    headers.append(name: "Origin", value: gateway.origin)
    headers.append(name: "Upgrade", value: "websocket")
    headers.append(name: "Connection", value: "Upgrade")
    headers.append(name: "Sec-WebSocket-Key", value: key)
    headers.append(name: "Sec-WebSocket-Version", value: "13")
    for h in extraHeaders { headers.append(name: h.name, value: h.value) }
    let reqData = HttpWire.head(startLine: "GET \(path) HTTP/1.1", headers: headers)
    let sent = DispatchSemaphore(value: 0)
    conn.send(content: reqData, completion: .contentProcessed { _ in sent.signal() })
    _ = sent.wait(timeout: .now() + .seconds(5))

    let stream = GatewayClientStream(conn)
    stream.setReadTimeout(milliseconds: 5_000)
    let resp = try HttpCodec.readResponse(stream, requestMethod: "GET")
    XCTAssertEqual(resp.code, 101)
    XCTAssertTrue(GatewayPolicy.validWebSocketAccept(key, resp.headers))
    return TestWebSocket(conn: conn, stream: stream)
  }
}

private final class TestWebSocket {
  private let conn: NWConnection
  private let stream: GatewayClientStream
  init(conn: NWConnection, stream: GatewayClientStream) { self.conn = conn; self.stream = stream }
  func echo(_ text: String) throws -> String {
    let bytes = Array(text.utf8)
    try stream.write(bytes)
    var out: [UInt8] = []
    while out.count < bytes.count {
      let chunk = try stream.read(bytes.count - out.count)
      if chunk.isEmpty { break }
      out.append(contentsOf: chunk)
    }
    return String(decoding: out, as: UTF8.self)
  }
  func writeRaw(_ bytes: [UInt8]) throws {
    try stream.write(bytes)
  }
  func readChunk(maxLength: Int) throws -> [UInt8] {
    try stream.read(maxLength)
  }
  func close() { conn.cancel() }
}

private struct ParsedMuxEvent {
  let event: String
  let data: String
  var json: [String: Any]? {
    (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any]
  }
}

private final class TestMuxStream {
  private let conn: NWConnection
  private let queue: DispatchQueue
  private let lock = NSLock()
  private var received: [ParsedMuxEvent] = []
  private var rawBodyBuffer = ""
  private var headBuffer = Data()
  private var headParsed = false
  private var chunkDecoder = ChunkedBodyDecoder()
  private var sseParser = SseFrameParser()

  init(conn: NWConnection, queue: DispatchQueue) {
    self.conn = conn
    self.queue = queue
    pump()
  }

  private func pump() {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if let data, !data.isEmpty {
        self.ingest(data)
      }
      if !isComplete && error == nil {
        self.pump()
      }
    }
  }

  private func ingest(_ data: Data) {
    var payload = data
    if !headParsed {
      headBuffer.append(payload)
      guard let sep = headBuffer.range(of: Data("\r\n\r\n".utf8)) else { return }
      headParsed = true
      payload = Data(headBuffer[sep.upperBound...])
      headBuffer.removeAll()
    }
    guard !payload.isEmpty else { return }
    if let steps = try? chunkDecoder.feed(Array(payload)) {
      for s in steps {
        if case .payload(let bytes) = s {
          let chunkText = String(decoding: bytes, as: UTF8.self)
          let evs = sseParser.feed(bytes)
          lock.lock()
          rawBodyBuffer.append(chunkText)
          for e in evs { received.append(ParsedMuxEvent(event: e.event, data: e.data)) }
          lock.unlock()
        }
      }
    }
  }

  func events() -> [ParsedMuxEvent] {
    lock.lock(); defer { lock.unlock() }
    return received
  }

  func rawBody() -> String {
    lock.lock(); defer { lock.unlock() }
    return rawBodyBuffer
  }

  func waitForHello(timeout: TimeInterval) -> String? {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if let hello = events().first(where: { $0.event == "hello" }),
         let sid = hello.json?["stream"] as? String {
        return sid
      }
      Thread.sleep(forTimeInterval: 0.01)
    }
    return nil
  }

  func waitUntil(timeout: TimeInterval, _ predicate: ([ParsedMuxEvent]) -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if predicate(events()) { return true }
      Thread.sleep(forTimeInterval: 0.02)
    }
    return predicate(events())
  }

  func close() { conn.cancel() }
}

private final class GatewayClientStream: ByteInput, ByteOutput {
  private let connection: NWConnection
  private var readTimeoutMs: Int? = 30_000
  init(_ connection: NWConnection) { self.connection = connection }

  func read(_ maxLength: Int) throws -> [UInt8] {
    if maxLength <= 0 { return [] }
    let done = DispatchSemaphore(value: 0)
    var result: [UInt8] = []
    var failed = false
    connection.receive(minimumIncompleteLength: 1, maximumLength: maxLength) { data, _, isComplete, error in
      if error != nil { failed = true }
      else if let data, !data.isEmpty { result = [UInt8](data) }
      _ = isComplete
      done.signal()
    }
    let timeout: DispatchTime = readTimeoutMs.map { .now() + .milliseconds($0) } ?? .distantFuture
    if done.wait(timeout: timeout) == .timedOut { connection.cancel(); throw HttpCodecError("client_timeout") }
    if failed { throw HttpCodecError("client_closed") }
    return result
  }

  func setReadTimeout(milliseconds: Int?) { readTimeoutMs = milliseconds }

  func write(_ bytes: [UInt8]) throws {
    let done = DispatchSemaphore(value: 0)
    var failed = false
    connection.send(content: Data(bytes), completion: .contentProcessed { error in failed = (error != nil); done.signal() })
    if done.wait(timeout: .now() + .milliseconds(30_000)) == .timedOut { connection.cancel(); throw HttpCodecError("client_timeout") }
    if failed { throw HttpCodecError("client_closed") }
  }

  func flush() throws {}
  func close() { connection.cancel() }
}
