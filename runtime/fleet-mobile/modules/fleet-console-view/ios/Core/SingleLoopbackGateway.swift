import Foundation
import Network
import Security
import CryptoKit

// 임무 3 실측용 단일 앱 게이트웨이.
// 규격(mobile-internal-spec.md) 3절을 검증한다:
// 1. 앱 소유 단일 루프백 HTTPS 출처(127.0.0.1:<저장 포트>, 점유 시 새 포트로 폴백)
// 2. /console/ 및 manifest.json에 등록된 정적 화면 자산 서빙(없는 자산 404, HTML 미반환)
// 3. /s/<불투명 id>/api/v1/... 접두 라우팅 + 요청마다 대상별 지문 검증 소켓(PinnedSocket)
// 4. /api/v1/ 밖 경로·알 수 없는 id·지문 불일치 거절(기본 대상으로 돌리지 않음)
// 5. 대상별 활성 소켓 추적(대상 제거 시 그 대상 소켓만 닫음) 및 동시성 수치 집계

public struct StaticAssetEntry: Equatable, Codable, Sendable {
  public let path: String      // 예: "/console/index.html", "/console/app.js"
  public let file: String      // 번들 폴더 상대 경로, 예: "index.html", "app.js"
  public let mime: String
  public let size: Int
  public let sha256: String?
}

public struct StaticAssetManifest: Equatable, Codable, Sendable {
  public let version: Int
  public let commit: String?
  public let entry: String     // 예: "/console/index.html"
  public let files: [StaticAssetEntry]
}

public struct StaticAssetBundle: Sendable {
  public let rootUrl: URL
  public let manifest: StaticAssetManifest
  public let byPath: [String: StaticAssetEntry]

  public static func load(from directory: URL) throws -> StaticAssetBundle {
    let manifestUrl = directory.appendingPathComponent("manifest.json")
    let data = try Data(contentsOf: manifestUrl)
    let manifest = try JSONDecoder().decode(StaticAssetManifest.self, from: data)
    var map: [String: StaticAssetEntry] = [:]
    for entry in manifest.files {
      let fileUrl = directory.appendingPathComponent(entry.file).standardizedFileURL
      let rootStd = directory.standardizedFileURL.path
      guard fileUrl.path.hasPrefix(rootStd + "/"), FileManager.default.fileExists(atPath: fileUrl.path) else {
        throw ConnectionFailure("static_manifest_missing_file:\(entry.file)")
      }
      map[entry.path] = entry
    }
    guard map[manifest.entry] != nil else {
      throw ConnectionFailure("static_manifest_missing_entry")
    }
    return StaticAssetBundle(rootUrl: directory, manifest: manifest, byPath: map)
  }

  public func readBytes(_ entry: StaticAssetEntry) throws -> Data {
    let fileUrl = rootUrl.appendingPathComponent(entry.file)
    return try Data(contentsOf: fileUrl)
  }
}

public enum SingleGatewayRoute: Equatable {
  case screenEntry
  case staticAsset(path: String)
  case relay(targetId: String, upstreamTarget: String)
  case invalidNonApiRelay(targetId: String)
  case spikeLocalWebSocket
  case notFound
}

public enum SingleGatewayRouter {
  /// 요청 target(path + optional ?query)을 규격 3절에 따라 분류한다.
  public static func route(_ rawTarget: String, knownStaticPaths: Set<String>) -> SingleGatewayRoute {
    // 프래그먼트·비정상 경로·점 세그먼트 차단
    let pathOnly: String
    let querySuffix: String
    if let q = rawTarget.firstIndex(of: "?") {
      pathOnly = String(rawTarget[..<q])
      querySuffix = String(rawTarget[q...])
    } else {
      pathOnly = rawTarget
      querySuffix = ""
    }
    if pathOnly.isEmpty || !pathOnly.hasPrefix("/") || pathOnly.hasPrefix("//") {
      return .notFound
    }
    // 경로 탈출("..", "%2e", 백슬래시) 거부
    let lowered = pathOnly.lowercased()
    if lowered.contains("%2e") || lowered.contains("%2f") || lowered.contains("\\") {
      return .notFound
    }
    let segments = pathOnly.split(separator: "/", omittingEmptySubsequences: false)
    if segments.contains("..") || segments.contains(".") {
      return .notFound
    }

    // 1. 대상 중계 경로: /s/<id>/<rest>
    if pathOnly.hasPrefix("/s/") {
      let afterPrefix = pathOnly.dropFirst(3) // "<id>/<rest>"
      guard let slash = afterPrefix.firstIndex(of: "/") else {
        return .notFound
      }
      let targetId = String(afterPrefix[..<slash])
      guard TargetStore.isValidId(targetId) else {
        return .notFound
      }
      let strippedPath = String(afterPrefix[slash...]) // "/..."
      // 규격 3절: 뗀 경로가 /api/v1/ 로 시작하지 않으면 404 (서버로 나가지 않는다)
      guard strippedPath.hasPrefix("/api/v1/") else {
        return .invalidNonApiRelay(targetId: targetId)
      }
      return .relay(targetId: targetId, upstreamTarget: strippedPath + querySuffix)
    }

    // 2. 실은 화면 자산 및 진입 문서: /console 및 /console/...
    if pathOnly == "/console" || pathOnly == "/console/" {
      return .screenEntry
    }
    if pathOnly.hasPrefix("/console/") {
      if knownStaticPaths.contains(pathOnly) {
        return .staticAsset(path: pathOnly)
      }
      // /console/assets/... 또는 확장자가 있는 파일 요청은 없는 파일 → 404 (진입 문서 미반환)
      let lastSegment = String(segments.last ?? "")
      if pathOnly.hasPrefix("/console/assets/") || lastSegment.contains(".") {
        return .notFound
      }
      // SPA 화면 경로(/console/objectives 등)만 진입 문서 반환
      return .screenEntry
    }

    // 3. 실측 전용 로컬 WebSocket 연결 한도 프로브(동일 출처 wss:// 독립성 확인용)
    if pathOnly == "/spike/ws" {
      return .spikeLocalWebSocket
    }

    return .notFound
  }
}

public struct SingleGatewayMetrics: Codable, Sendable {
  public var maxConnections: Int
  public var currentConnections: Int = 0
  public var peakConnections: Int = 0
  public var totalRequests: Int = 0
  public var staticServed: Int = 0
  public var static404: Int = 0
  public var relayedRequests: Int = 0
  public var relayedWebSockets: Int = 0
  public var relayedSse: Int = 0
  public var rejectedAuth: Int = 0
  public var rejectedNonApi: Int = 0
  public var rejectedUnknownServer: Int = 0
  public var rejectedPinMismatch: Int = 0
  public var rejectedUnreachable: Int = 0
  public var rejectedBusy: Int = 0
  public var perTargetActive: [String: Int] = [:]
  public var perTargetRequests: [String: Int] = [:]
}

public final class SingleLoopbackGateway {
  public static let cookieName = LoopbackGateway.cookieName
  public static let appPortKey = "app-origin-port"
  public static let defaultMaxConnections = 16
  public static let socketTimeoutMs = 30_000
  public static let headerTimeoutMs = 60_000
  public static let bodyTimeoutMs = RemoteConnection.timeoutMs
  public static let bindTimeoutSeconds = 5

  public let host = "127.0.0.1"
  public private(set) var port: Int = 0
  public private(set) var persistedPortBeforeStart: Int?
  public private(set) var portFallbackOccurred: Bool = false
  public private(set) var portBindFailureReason: String?

  private let kv: KeyValueStore
  private let remote: RemoteConnection
  private let cookies: FleetCookieJar
  private let assets: StaticAssetBundle
  private let localTls: LocalTlsIdentity
  public let secret: String
  public let maxConnections: Int

  private let permits: DispatchSemaphore
  private let queue = DispatchQueue(label: "fleet-mobile-single-gw-accept")
  private let workers = DispatchQueue(label: "fleet-mobile-single-gw-client", attributes: .concurrent)
  private var listener: NWListener?
  private let running = Atomic(false)

  private let stateLock = NSLock()
  private var targetsById: [String: PersistedTarget] = [:]
  private var allClientConnections: [ObjectIdentifier: NWConnection] = [:]
  private var targetClientConnections: [String: [ObjectIdentifier: NWConnection]] = [:]
  private var targetUpstreamSockets: [String: [ObjectIdentifier: PinnedSocket]] = [:]
  private var metricsValue: SingleGatewayMetrics

  public init(
    store: KeyValueStore,
    remote: RemoteConnection,
    cookies: FleetCookieJar,
    assets: StaticAssetBundle,
    maxConnections: Int = SingleLoopbackGateway.defaultMaxConnections
  ) throws {
    self.kv = store
    self.remote = remote
    self.cookies = cookies
    self.assets = assets
    self.maxConnections = maxConnections
    self.localTls = try LocalTlsIdentity.create("127.0.0.1")
    self.secret = Self.randomSecret()
    self.permits = DispatchSemaphore(value: maxConnections)
    self.metricsValue = SingleGatewayMetrics(maxConnections: maxConnections)
  }

  public var origin: String { "https://\(host):\(port)" }
  public var consoleUrl: String { "\(origin)/console/" }
  public var localCertificate: SecCertificate { localTls.certificate }
  public var localCertFingerprintPrefix: String { String(CertificatePolicy.fingerprint(localTls.certificate).prefix(12)) }
  public var localCookieHeader: String {
    "\(Self.cookieName)=\(secret); HttpOnly; Secure; SameSite=Strict; Path=/"
  }

  /// 앱 출처 진입 문서용 CSP (규격 2절·3절).
  public var entryDocumentCsp: String {
    let authority = "\(host):\(port)"
    return "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://\(authority) wss://\(authority); object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
  }

  public func setTargets(_ records: [ConsoleRecord], extraTargets: [String: PersistedTarget] = [:]) {
    stateLock.lock()
    var next: [String: PersistedTarget] = [:]
    for rec in records { next[rec.id] = rec.target }
    for (id, t) in extraTargets { next[id] = t }
    targetsById = next
    stateLock.unlock()
  }

  public func upsertTarget(id: String, target: PersistedTarget) {
    stateLock.lock()
    targetsById[id] = target
    stateLock.unlock()
  }

  /// 대상 하나를 등록부에서 빼고 그 대상의 활성 소켓만 닫는다(다른 대상 무영향).
  public func removeTarget(id: String) {
    stateLock.lock()
    targetsById.removeValue(forKey: id)
    let clients = Array((targetClientConnections.removeValue(forKey: id) ?? [:]).values)
    let upstreams = Array((targetUpstreamSockets.removeValue(forKey: id) ?? [:]).values)
    stateLock.unlock()
    clients.forEach { $0.cancel() }
    upstreams.forEach { $0.close() }
  }

  public func metrics() -> SingleGatewayMetrics {
    stateLock.lock(); defer { stateLock.unlock() }
    return metricsValue
  }

  /// 저장된 앱 포트로 먼저 바인딩하고, 다른 프로세스가 점유 중이면 새 포트를 잡아 저장한다.
  public func start() throws {
    guard running.compareAndSet(expected: false, new: true) else { return }
    let identity = try localTls.secIdentity()
    let savedPort = kv.string(forKey: Self.appPortKey).flatMap(Int.init).flatMap { (1...65535).contains($0) ? $0 : nil }
    persistedPortBeforeStart = savedPort

    if let saved = savedPort {
      // 실제 점유 여부 먼저 POSIX bind로 동기 검사 — NWListener의 allowLocalEndpointReuse가
      // macOS/Simulator에서 기존 TCP 리스너와 SO_REUSEPORT/SO_REUSEADDR 경합을 가리는지 방지
      if Self.canExclusivelyBindLoopback(port: saved) {
        do {
          try startListener(on: saved, identity: identity)
          self.port = saved
          return
        } catch {
          portBindFailureReason = "nwlistener_failed_on_saved_\(saved):\(error)"
        }
      } else {
        portBindFailureReason = "port_\(saved)_in_use"
      }
      portFallbackOccurred = true
    }

    let fresh = LoopbackIdentity.reserve().port
    guard (1...65535).contains(fresh) else {
      _ = running.compareAndSet(expected: true, new: false)
      throw ConnectionFailure("gateway_port_reserve_failed")
    }
    do {
      try startListener(on: fresh, identity: identity)
      self.port = fresh
      kv.set(String(fresh), forKey: Self.appPortKey)
    } catch {
      _ = running.compareAndSet(expected: true, new: false)
      throw error
    }
  }

  private static func canExclusivelyBindLoopback(port: Int) -> Bool {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { Foundation.close(fd) }
    var addr = sockaddr_in()
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_addr.s_addr = inet_addr("127.0.0.1")
    addr.sin_port = UInt16(port).bigEndian
    let rc = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    return rc == 0
  }

  private func startListener(on candidatePort: Int, identity: SecIdentity) throws {
    let tls = NWProtocolTLS.Options()
    let opts = tls.securityProtocolOptions
    sec_protocol_options_set_local_identity(opts, sec_identity_create(identity)!)
    sec_protocol_options_set_min_tls_protocol_version(opts, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(opts, .TLSv13)

    let params = NWParameters(tls: tls)
    params.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(candidatePort))!)
    params.allowLocalEndpointReuse = true

    let listener = try NWListener(using: params)
    self.listener = listener
    listener.newConnectionHandler = { [weak self] conn in self?.accept(conn) }

    let settled = DispatchSemaphore(value: 0)
    let bindError = Atomic<String?>(nil)
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready: settled.signal()
      case .failed(let error):
        _ = bindError.compareAndSet(expected: nil, new: "\(error)")
        settled.signal()
      case .cancelled:
        _ = bindError.compareAndSet(expected: nil, new: "cancelled_before_ready")
        settled.signal()
      default: break
      }
    }
    listener.start(queue: queue)

    if settled.wait(timeout: .now() + .seconds(Self.bindTimeoutSeconds)) == .timedOut {
      listener.cancel()
      self.listener = nil
      throw ConnectionFailure("gateway_bind_timeout")
    }
    if let err = bindError.get() {
      listener.cancel()
      self.listener = nil
      throw ConnectionFailure("gateway_bind_failed:\(err)")
    }
  }

  private func accept(_ connection: NWConnection) {
    guard running.get() else { connection.cancel(); return }
    if permits.wait(timeout: .now()) == .timedOut {
      recordMetric { $0.rejectedBusy += 1 }
      connection.start(queue: workers)
      let stream = GatewayClientStream(connection)
      writeGatewayError(stream, status: 503, reason: "Service Unavailable", code: "busy")
      connection.cancel()
      return
    }
    let key = ObjectIdentifier(connection)
    stateLock.lock()
    allClientConnections[key] = connection
    metricsValue.currentConnections += 1
    if metricsValue.currentConnections > metricsValue.peakConnections {
      metricsValue.peakConnections = metricsValue.currentConnections
    }
    stateLock.unlock()

    connection.start(queue: workers)
    workers.async { [weak self] in
      guard let self else { return }
      let stream = GatewayClientStream(connection)
      defer {
        self.stateLock.lock()
        self.allClientConnections.removeValue(forKey: key)
        self.metricsValue.currentConnections = max(0, self.metricsValue.currentConnections - 1)
        self.stateLock.unlock()
        connection.cancel()
        self.permits.signal()
      }
      do { try self.handle(stream, connection: connection) } catch { /* swallow */ }
    }
  }

  private func handle(_ client: GatewayClientStream, connection: NWConnection) throws {
    client.setReadTimeout(milliseconds: Self.socketTimeoutMs)
    let request: HttpRequest
    do { request = try HttpCodec.readRequest(client) }
    catch { GatewayErrorResponse.write(client, code: 400, reason: "Bad request"); return }

    recordMetric { $0.totalRequests += 1 }

    let expectedHost = "\(host):\(port)"
    guard request.host == expectedHost, request.hasCookie(Self.cookieName, secret) else {
      recordMetric { $0.rejectedAuth += 1 }
      GatewayErrorResponse.write(client, code: 403, reason: "Forbidden")
      return
    }
    if request.method == "CONNECT" || request.target.hasPrefix("http://") || request.target.hasPrefix("https://")
      || !request.target.hasPrefix("/") || request.target.hasPrefix("//") {
      GatewayErrorResponse.write(client, code: 400, reason: "Bad request")
      return
    }

    let route = SingleGatewayRouter.route(request.target, knownStaticPaths: Set(assets.byPath.keys))
    switch route {
    case .screenEntry:
      guard request.method == "GET" || request.method == "HEAD" else {
        GatewayErrorResponse.write(client, code: 405, reason: "Method Not Allowed"); return
      }
      serveStatic(path: assets.manifest.entry, method: request.method, isEntry: true, client: client)

    case .staticAsset(let path):
      guard request.method == "GET" || request.method == "HEAD" else {
        GatewayErrorResponse.write(client, code: 405, reason: "Method Not Allowed"); return
      }
      serveStatic(path: path, method: request.method, isEntry: path == assets.manifest.entry, client: client)

    case .invalidNonApiRelay:
      recordMetric { $0.rejectedNonApi += 1 }
      writePlain404(client)

    case .notFound:
      recordMetric { $0.static404 += 1 }
      writePlain404(client)

    case .relay(let targetId, let upstreamTarget):
      try handleRelay(request: request, targetId: targetId, upstreamTarget: upstreamTarget, client: client, connection: connection)

    case .spikeLocalWebSocket:
      try handleSpikeLocalWebSocket(request: request, client: client)
    }
  }

  private func handleSpikeLocalWebSocket(request: HttpRequest, client: GatewayClientStream) throws {
    guard request.isWebSocketUpgrade,
          let key = request.headers.first("Sec-WebSocket-Key")?.trimmingCharacters(in: .whitespaces),
          !key.isEmpty else {
      GatewayErrorResponse.write(client, code: 400, reason: "Bad WebSocket request"); return
    }
    let magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    let latin1 = (key + magic).unicodeScalars.map { UInt8($0.value & 0xff) }
    let accept = Data(Insecure.SHA1.hash(data: Data(latin1))).base64EncodedString()
    var headers = Headers()
    headers.append(name: "Upgrade", value: "websocket")
    headers.append(name: "Connection", value: "Upgrade")
    headers.append(name: "Sec-WebSocket-Accept", value: accept)
    try HttpCodec.writeHead(client, startLine: "HTTP/1.1 101 Switching Protocols", headers: headers)
    try client.flush()
    recordMetric { $0.relayedWebSockets += 1 }
    // 클라이언트가 닫을 때까지 소켓 유지(비블로킹 대신 타임아웃 없이 EOF 대기)
    client.setReadTimeout(milliseconds: nil)
    while true {
      let chunk = try client.read(4096)
      if chunk.isEmpty { break }
    }
  }

  private func serveStatic(path: String, method: String, isEntry: Bool, client: GatewayClientStream) {
    guard let entry = assets.byPath[path], let data = try? assets.readBytes(entry) else {
      recordMetric { $0.static404 += 1 }
      writePlain404(client)
      return
    }
    recordMetric { $0.staticServed += 1 }
    var headers = Headers()
    headers.append(name: "Content-Type", value: entry.mime)
    headers.append(name: "Content-Length", value: String(data.count))
    headers.append(name: "X-Content-Type-Options", value: "nosniff")
    headers.append(name: "Cache-Control", value: "no-store")
    if isEntry {
      headers.append(name: "Content-Security-Policy", value: entryDocumentCsp)
    }
    headers.append(name: "Connection", value: "close")
    do {
      try HttpCodec.writeHead(client, startLine: "HTTP/1.1 200 OK", headers: headers)
      if method != "HEAD" { try client.write([UInt8](data)) }
      try client.flush()
    } catch { /* closed */ }
  }

  private func handleRelay(
    request: HttpRequest,
    targetId: String,
    upstreamTarget: String,
    client: GatewayClientStream,
    connection: NWConnection
  ) throws {
    stateLock.lock()
    let target = targetsById[targetId]
    stateLock.unlock()

    guard let target else {
      recordMetric { $0.rejectedUnknownServer += 1 }
      writeGatewayError(client, status: 404, reason: "Not Found", code: "unknown_server")
      return
    }

    let websocket = request.isWebSocketUpgrade
    let websocketKey = websocket ? request.headers.first("Sec-WebSocket-Key")?.trimmingCharacters(in: .whitespaces) : nil
    if websocket, (websocketKey ?? "").isEmpty {
      GatewayErrorResponse.write(client, code: 400, reason: "Bad WebSocket request"); return
    }

    let upstream: PinnedSocket
    do {
      upstream = try remote.openPinnedSocket(target)
    } catch let failure as ConnectionFailure {
      if failure.code == "remote_link_fingerprint_mismatch" || failure.code == "remote_link_unverified" {
        recordMetric { $0.rejectedPinMismatch += 1 }
        writeGatewayError(client, status: 502, reason: "Bad Gateway", code: "pin_mismatch")
      } else {
        recordMetric { $0.rejectedUnreachable += 1 }
        writeGatewayError(client, status: 502, reason: "Bad Gateway", code: "unreachable")
      }
      return
    } catch {
      recordMetric { $0.rejectedUnreachable += 1 }
      writeGatewayError(client, status: 502, reason: "Bad Gateway", code: "unreachable")
      return
    }

    let connKey = ObjectIdentifier(connection)
    let sockKey = ObjectIdentifier(upstream)
    stateLock.lock()
    targetClientConnections[targetId, default: [:]][connKey] = connection
    targetUpstreamSockets[targetId, default: [:]][sockKey] = upstream
    metricsValue.relayedRequests += 1
    metricsValue.perTargetRequests[targetId, default: 0] += 1
    metricsValue.perTargetActive[targetId, default: 0] += 1
    stateLock.unlock()

    defer {
      upstream.close()
      stateLock.lock()
      targetClientConnections[targetId]?.removeValue(forKey: connKey)
      targetUpstreamSockets[targetId]?.removeValue(forKey: sockKey)
      let cur = (metricsValue.perTargetActive[targetId] ?? 1) - 1
      metricsValue.perTargetActive[targetId] = max(0, cur)
      stateLock.unlock()
    }

    do {
      try relayRequest(request, target: target, upstreamTarget: upstreamTarget, client: client, upstream: upstream, websocket: websocket)
      try relayResponse(request, target: target, client: client, upstream: upstream, websocket: websocket, websocketKey: websocketKey)
    } catch {
      writeGatewayError(client, status: 502, reason: "Bad Gateway", code: "unreachable")
    }
  }

  private func relayRequest(
    _ request: HttpRequest,
    target: PersistedTarget,
    upstreamTarget: String,
    client: GatewayClientStream,
    upstream: PinnedSocket,
    websocket: Bool
  ) throws {
    let remoteCookie = try cookies.readRemote(target.origin, target.port)
    var rewritten = GatewayPolicy.rewriteRequestHeaders(
      request.headers, origin, target.origin, target.authority, remoteCookie, websocket)
    if case .chunked = request.bodyKind {
      var entries = rewritten.entries
      entries.append(Header(name: "Transfer-Encoding", value: "chunked"))
      rewritten = Headers(entries)
    }
    try HttpCodec.writeHead(upstream, startLine: "\(request.method) \(upstreamTarget) HTTP/1.1", headers: rewritten)
    switch request.bodyKind {
    case .none:
      try upstream.flush()
    case .fixed(let length):
      try HttpCodec.copyExactly(client, upstream, length: length)
      try upstream.flush()
    case .chunked:
      try HttpCodec.copyChunked(client, upstream, decode: false)
      try upstream.flush()
    case .untilClose:
      throw ConnectionFailure("request_body_until_close")
    }
  }

  private func relayResponse(
    _ request: HttpRequest,
    target: PersistedTarget,
    client: GatewayClientStream,
    upstream: PinnedSocket,
    websocket: Bool,
    websocketKey: String?
  ) throws {
    upstream.setReadTimeout(milliseconds: Self.headerTimeoutMs)
    let response = try HttpCodec.readResponse(upstream, requestMethod: request.method)
    if (300...399).contains(response.code) {
      GatewayErrorResponse.write(client, code: 502, reason: "Remote redirect refused"); return
    }
    if websocket, response.code == 101, !GatewayPolicy.validWebSocketAccept(websocketKey ?? "", response.headers) {
      GatewayErrorResponse.write(client, code: 502, reason: "Bad WebSocket handshake"); return
    }
    let setCookies = response.headers.values("Set-Cookie")
    if !setCookies.isEmpty {
      do { try cookies.applyRemote(target.origin, target.port, setCookies) } catch { /* drop invalid */ }
    }
    let rewritten: Headers
    do { rewritten = try GatewayPolicy.rewriteResponseHeaders(response.headers, target.origin, origin, websocket && response.code == 101) }
    catch { GatewayErrorResponse.write(client, code: 502, reason: "Bad gateway"); return }
    try HttpCodec.writeHead(client, startLine: response.statusLine, headers: rewritten)
    try client.flush()

    if websocket, response.code == 101 {
      recordMetric { $0.relayedWebSockets += 1 }
      client.setReadTimeout(milliseconds: nil)
      upstream.setReadTimeout(milliseconds: nil)
      try relayBidirectionally(client, upstream)
      return
    }
    if response.isEventStream {
      recordMetric { $0.relayedSse += 1 }
      upstream.setReadTimeout(milliseconds: nil)
    } else {
      upstream.setReadTimeout(milliseconds: Self.bodyTimeoutMs)
    }
    switch response.bodyKind {
    case .none:
      break
    case .fixed(let length):
      try HttpCodec.copyExactly(upstream, client, length: length, flushEach: response.isEventStream)
    case .chunked:
      try HttpCodec.copyChunked(upstream, client, decode: false, flushEach: response.isEventStream)
    case .untilClose:
      try HttpCodec.copyUntilEof(upstream, client, response.isEventStream)
    }
    try client.flush()
  }

  private func relayBidirectionally(_ client: GatewayClientStream, _ upstream: PinnedSocket) throws {
    let group = DispatchGroup()
    group.enter()
    workers.async {
      defer { group.leave() }
      try? HttpCodec.copyUntilEof(client, upstream, true)
      upstream.close(); client.close()
    }
    try? HttpCodec.copyUntilEof(upstream, client, true)
    upstream.close(); client.close()
    _ = group.wait(timeout: .now() + .seconds(2))
  }

  public func close() {
    guard running.compareAndSet(expected: true, new: false) else { return }
    listener?.cancel()
    stateLock.lock()
    let clients = Array(allClientConnections.values)
    let upstreams = targetUpstreamSockets.values.flatMap { $0.values }
    allClientConnections = [:]
    targetClientConnections = [:]
    targetUpstreamSockets = [:]
    stateLock.unlock()
    clients.forEach { $0.cancel() }
    upstreams.forEach { $0.close() }
  }

  private func recordMetric(_ body: (inout SingleGatewayMetrics) -> Void) {
    stateLock.lock()
    body(&metricsValue)
    stateLock.unlock()
  }

  private func writePlain404(_ output: ByteOutput) {
    do {
      let body = Array("Not Found\n".utf8)
      var headers = Headers()
      headers.append(name: "Content-Type", value: "text/plain; charset=utf-8")
      headers.append(name: "Content-Length", value: String(body.count))
      headers.append(name: "X-Content-Type-Options", value: "nosniff")
      headers.append(name: "Cache-Control", value: "no-store")
      headers.append(name: "Connection", value: "close")
      try HttpCodec.writeHead(output, startLine: "HTTP/1.1 404 Not Found", headers: headers)
      try output.write(body)
      try output.flush()
    } catch {}
  }

  private func writeGatewayError(_ output: ByteOutput, status: Int, reason: String, code: String) {
    do {
      let body = Array("{\"error\":{\"code\":\"\(code)\"}}".utf8)
      var headers = Headers()
      headers.append(name: "Content-Type", value: "application/json; charset=utf-8")
      headers.append(name: "Content-Length", value: String(body.count))
      headers.append(name: "X-Content-Type-Options", value: "nosniff")
      headers.append(name: "X-Fleet-Gateway-Error", value: code)
      headers.append(name: "Cache-Control", value: "no-store")
      headers.append(name: "Connection", value: "close")
      try HttpCodec.writeHead(output, startLine: "HTTP/1.1 \(status) \(reason)", headers: headers)
      try output.write(body)
      try output.flush()
    } catch {}
  }

  private static func randomSecret() -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    _ = SecRandomCopyBytes(kSecRandomDefault, 32, &bytes)
    return Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
