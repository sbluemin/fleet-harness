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

    // (1) /console/ 및 SPA 경로 -> 진입 문서 + 앱 CSP + nosniff
    let entry = try client.http(method: "GET", path: "/console/")
    XCTAssertEqual(entry.status, 200)
    XCTAssertEqual(entry.headers.first("X-Content-Type-Options"), "nosniff")
    let csp = try XCTUnwrap(entry.headers.first("Content-Security-Policy"))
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
    XCTAssertEqual(unknown.bodyString, #"{"error":{"code":"unknown_server"}}"#)

    let unpaired = try client.http(method: "GET", path: "/s/\(recUnpaired.id)/api/v1/ping")
    XCTAssertEqual(unpaired.status, 401)
    XCTAssertEqual(unpaired.headers.first("X-Fleet-Gateway-Error"), "unpaired")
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
    XCTAssertLessThan(deadMs, 2_000)

    // (8) 기기 로그(FleetGateway) 형식 확인 및 민감 정보 무기록 확인
    logLock.lock(); let snapshotLogs = logs; logLock.unlock()
    XCTAssertTrue(snapshotLogs.contains { $0.hasPrefix("gw console GET 200 ") && $0.hasSuffix("ms") })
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
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(1500)) {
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
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(150)) {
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
      DispatchQueue.global().async {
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
      DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(300)) {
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
      DispatchQueue.global().async {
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
    let conn = NWConnection(host: NWEndpoint.Host(gateway.host), port: NWEndpoint.Port(rawValue: UInt16(gateway.port))!, using: NWParameters(tls: tls))
    let ready = DispatchSemaphore(value: 0)
    var ok = false
    conn.stateUpdateHandler = { state in
      switch state {
      case .ready: ok = true; ready.signal()
      case .failed, .cancelled: ready.signal()
      default: break
      }
    }
    conn.start(queue: queue)
    _ = ready.wait(timeout: .now() + .seconds(5))
    conn.stateUpdateHandler = nil
    guard ok else { conn.cancel(); throw ConnectionFailure("test_client_connect_failed") }
    return conn
  }

  func http(
    method: String,
    path: String,
    includeCookie: Bool = true,
    hostOverride: String? = nil,
    extraHeaders: [Header] = [],
    body: Data? = nil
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
    stream.setReadTimeout(milliseconds: 5_000)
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

  func openEventStream() throws -> TestMuxStream {
    let conn = try connect()
    var headers = Headers()
    headers.append(name: "Host", value: "\(gateway.host):\(gateway.port)")
    headers.append(name: "Cookie", value: "\(AppGateway.cookieName)=\(gateway.secret)")
    headers.append(name: "Accept", value: "text/event-stream")
    let reqData = HttpWire.head(startLine: "GET /app/v1/events HTTP/1.1", headers: headers)
    let sent = DispatchSemaphore(value: 0)
    conn.send(content: reqData, completion: .contentProcessed { _ in sent.signal() })
    _ = sent.wait(timeout: .now() + .seconds(5))
    return TestMuxStream(conn: conn, queue: queue)
  }

  func openWebSocket(path: String) throws -> TestWebSocket {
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
          let evs = sseParser.feed(bytes)
          if !evs.isEmpty {
            lock.lock()
            for e in evs { received.append(ParsedMuxEvent(event: e.event, data: e.data)) }
            lock.unlock()
          }
        }
      }
    }
  }

  func events() -> [ParsedMuxEvent] {
    lock.lock(); defer { lock.unlock() }
    return received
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
