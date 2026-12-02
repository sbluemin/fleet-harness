import Foundation
import Network
import Security

// RemoteConnection.kt의 이식. 원격 콘솔로의 모든 연결은 시스템 CA를 쓰지 않는 leaf-only
// 핀 TLS다: TLS 1.2/1.3만, IP 리터럴엔 SNI 생략, ALPN 미제공(HTTP/2 회피), 8초 타임아웃,
// 리다이렉트 거부. join/verifyReachable은 Android의 HttpsURLConnection 대신 같은 핀 소켓
// 위에서 HttpCodec으로 HTTP/1.1을 직접 말한다 — TLS 경로가 하나로 유지되고 리다이렉트
// 미추적·헤더 통제가 코드로 보장된다.
//
// 실제 핸드셰이크·검증 블록·릴레이는 물리 iPad 페어링으로 검증했다. CI는 컴파일과
// 순수 로직(authority 검사·실패 매핑)을 별도로 증명한다.

public final class RemoteConnection {
  public static let timeoutMs = 8_000

  private let cookies: FleetCookieJar
  public let cookieStore: GenerationalCookieStore

  public init(cookies: FleetCookieJar, cookieStore: GenerationalCookieStore? = nil) {
    self.cookies = cookies
    self.cookieStore = cookieStore ?? GenerationalCookieStore(jar: cookies)
  }

  // MARK: - Public surface (Kotlin과 동일)

  /// failFastOnRefusal은 페이지가 시작한 심리스 전환만 켠다: 연결 거부·호스트 도달 불가를 8초 마감까지
  /// 기다리지 않고 바로 remote_link_unreachable로 확정한다. 페어링·재연결은 기본값(false)으로 기존 마감을 쓴다.
  public func preflight(_ target: PersistedTarget, failFastOnRefusal: Bool = false) throws {
    let socket = try PinnedSocket.connect(target, failFastOnRefusal: failFastOnRefusal)
    socket.close()
  }

  public func join(_ target: PersistedTarget, token: String?, deviceName: String) throws {
    var body: [String: Any] = ["device": deviceName]
    if let token { body["token"] = token }
    let payload = try JSONSerialization.data(withJSONObject: body)
    let response = try request(target, path: "/api/v1/join", method: "POST", body: payload)
    switch response.code {
    case 200...299:
      return
    case 401:
      throw ConnectionFailure(token == nil ? "remote_host_not_paired" : "remote_link_rejected")
    case 403:
      throw ConnectionFailure("remote_link_host_mismatch")
    case 409:
      throw ConnectionFailure(response.errorCode() == "paired_device_limit" ? "remote_link_device_limit" : "remote_link_control_held")
    // join 가드는 바디를 읽기 전에 거절한다 — 유효한 토큰도 Retry-After가 지나기 전엔 거부되는
    // 대기 상태이지 identity 실패가 아니다.
    case 429:
      throw ConnectionFailure("remote_link_throttled", retryAfterSeconds: response.retryAfterSeconds())
    case 503:
      throw ConnectionFailure("remote_host_busy", retryAfterSeconds: response.retryAfterSeconds())
    default:
      throw ConnectionFailure("remote_link_unverified")
    }
  }

  public func verifyReachable(_ target: PersistedTarget) throws {
    let response = try request(target, path: "/api/v1/status", method: "GET", body: nil)
    if response.code == 401 { throw ConnectionFailure("remote_host_session_expired") }
    if !(200...299).contains(response.code) || !response.isConsoleStatus() {
      throw ConnectionFailure("remote_host_unavailable")
    }
  }

  // MARK: - Console roster (모바일 심리스, 계약 3절·r2)

  public static let rosterPath = "/api/v1/console-roster"

  /// 비활성 대상의 최소 명부를 읽는다. join/status의 request()와 다른 전용 경로다: 페어링 쿠키만 싣고,
  /// 응답의 Set-Cookie는 jar에 반영하지 않으며(세션·페어링 상태 무변경), 3xx는 실패다. 핸드셰이크를 포함해
  /// 8초 안에 끝나지 않으면 소켓을 닫고 unavailable이다. 던지지 않는다.
  public func readRoster(_ target: PersistedTarget) -> RosterOutcome {
    let started = DispatchTime.now()
    do {
      try Self.requireExpectedAuthority(target, "\(target.origin)\(Self.rosterPath)")
      let socket = try openPinnedSocket(target)
      defer { socket.close() }
      let elapsedMs = Int((DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000)
      let remainingMs = Self.timeoutMs - elapsedMs
      if remainingMs <= 0 { return .unavailable }
      let deadline = DispatchWorkItem { socket.close() }
      DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(remainingMs), execute: deadline)
      defer { deadline.cancel() }
      return try rosterExchange(target, socket)
    } catch {
      FleetLog.failed("console-roster", String(describing: error))
      return .unavailable
    }
  }

  /// 소켓 위의 요청·응답 한 번. 테스트가 가짜 소켓으로 같은 코드를 돌린다.
  func rosterExchange(_ target: PersistedTarget, _ socket: ByteInput & ByteOutput) throws -> RosterOutcome {
    var headers = Headers()
    headers.append(name: "Host", value: target.authority)
    headers.append(name: "Accept", value: "application/json")
    if let cookie = try cookies.readPairing(target.origin, target.port) {
      headers.append(name: "Cookie", value: cookie)
    }
    headers.append(name: "Connection", value: "close")
    try HttpCodec.writeHead(socket, startLine: "GET \(Self.rosterPath) HTTP/1.1", headers: headers)
    try socket.flush()
    let response = try HttpCodec.readResponse(socket, requestMethod: "GET")
    // 3xx는 따라가지 않고 실패다. Set-Cookie는 어느 상태에서도 읽지 않는다.
    if (300...399).contains(response.code) { return .unavailable }
    guard (200...299).contains(response.code) else { return RosterOutcome.classify(code: response.code, body: Data()) }
    return RosterOutcome.classify(code: response.code, body: try Self.readBody(socket, response))
  }

  /// 단일 게이트웨이의 첫 페어링(add) 및 다시 붙기(attach/reopen) 전용 join 결과(규격 4.3·5.1절).
  public enum GatewayJoinOutcome: Equatable, Sendable {
    case ok(access: String?)
    case failed(reason: String, retryAfterSeconds: Int?, unpaired: Bool, serverReason: String? = nil)
  }

  /// 규격 5.1절 6번: 잊기 요청이 진행 중인 attach·reopen join 소켓을 즉시 끊을 때 쓰는 취소 토큰(add에는 쓰지 않는다).
  public final class JoinCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var onCancel: (() -> Void)?

    public init() {}

    public var isCancelled: Bool {
      lock.lock(); defer { lock.unlock() }
      return cancelled
    }

    func attach(_ handler: @escaping () -> Void) {
      var runNow = false
      lock.lock()
      if cancelled {
        runNow = true
      } else {
        onCancel = handler
      }
      lock.unlock()
      if runNow { handler() }
    }

    func detach() {
      lock.lock()
      onCancel = nil
      lock.unlock()
    }

    public func cancel() {
      var handler: (() -> Void)?
      lock.lock()
      if !cancelled {
        cancelled = true
        handler = onCancel
        onCancel = nil
      }
      lock.unlock()
      handler?()
    }
  }

  /// 규격 5.1절 join: 지문 확인 TLS -> POST /api/v1/join (200 {"access":"full"|"monitoring"} 또는 204 빈 본문).
  /// 응답의 Set-Cookie는 401 포함 비-3xx 전체에서 FleetCookiePolicy 검증 후 반영한다.
  public func joinForGateway(
    _ target: PersistedTarget,
    token: String?,
    deviceName: String,
    cancellation: JoinCancellation? = nil
  ) -> GatewayJoinOutcome {
    var body: [String: Any] = ["device": deviceName]
    if let token { body["token"] = token }
    guard let payload = try? JSONSerialization.data(withJSONObject: body) else {
      return .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
    }
    do {
      let response = try request(
        target,
        path: "/api/v1/join",
        method: "POST",
        body: payload,
        failFastOnRefusal: true,
        advanceCookieGenerationOnSuccess: true,
        cancellation: cancellation
      )
      switch response.code {
      case 200...299:
        return .ok(access: response.accessGrade())
      case 401:
        if token == nil {
          let serverReason = response.serverReason()
          return .failed(
            reason: "unauthorized",
            retryAfterSeconds: nil,
            unpaired: serverReason == nil,
            serverReason: serverReason
          )
        }
        return .failed(reason: "remote_link_rejected", retryAfterSeconds: nil, unpaired: false)
      case 403:
        return .failed(reason: "host_mismatch", retryAfterSeconds: nil, unpaired: false)
      case 409:
        if token == nil {
          let sr = response.errorCode() ?? response.serverReason() ?? "conflict"
          return .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false, serverReason: sr)
        }
        let code = response.errorCode() == "paired_device_limit" ? "paired_device_limit" : "unreachable"
        return .failed(reason: code, retryAfterSeconds: nil, unpaired: false)
      case 429:
        return .failed(reason: "too_many_attempts", retryAfterSeconds: response.retryAfterSeconds(), unpaired: false)
      case 503:
        return .failed(reason: "busy", retryAfterSeconds: response.retryAfterSeconds(), unpaired: false)
      default:
        return .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
      }
    } catch let failure as ConnectionFailure {
      switch failure.code {
      case "remote_link_fingerprint_mismatch", "remote_link_unverified":
        return .failed(reason: "pin_mismatch", retryAfterSeconds: nil, unpaired: false)
      case "remote_link_host_mismatch":
        return .failed(reason: "host_mismatch", retryAfterSeconds: nil, unpaired: false)
      case "remote_link_cookie_failed":
        return .failed(reason: token == nil ? "unreachable" : "remote_link_cookie_failed", retryAfterSeconds: nil, unpaired: false)
      default:
        return .failed(reason: "unreachable", retryAfterSeconds: failure.retryAfterSeconds, unpaired: false)
      }
    } catch {
      return .failed(reason: "unreachable", retryAfterSeconds: nil, unpaired: false)
    }
  }

  /// 게이트웨이 릴레이가 업스트림으로 쓰는 새 핀 TLS 소켓.
  public func openPinnedSocket(_ target: PersistedTarget, failFastOnRefusal: Bool = false) throws -> PinnedSocket {
    try PinnedSocket.connect(target, failFastOnRefusal: failFastOnRefusal)
  }

  /// 스레드를 붙잡지 않는 비동기 핀 TLS 소켓(규격 3절 용량·묶음 스트림·WS 중계).
  /// 검증 정책은 PinnedSocket과 동일한 CertificatePolicy.verifyLeaf 블록을 공유한다.
  @discardableResult
  public func openAsyncPinnedSocket(
    _ target: PersistedTarget,
    failFastOnRefusal: Bool = true,
    queue: DispatchQueue,
    completion: @escaping (Result<AsyncPinnedSocket, ConnectionFailure>) -> Void
  ) -> () -> Void {
    AsyncPinnedSocket.connect(target, failFastOnRefusal: failFastOnRefusal, queue: queue, completion: completion)
  }

  // MARK: - HTTP over the pinned socket

  private struct HttpResult {
    let code: Int
    let headers: Headers
    let body: Data

    func errorCode() -> String? {
      guard
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
        let error = (object["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
        !error.isEmpty
      else { return nil }
      return error
    }

    func retryAfterSeconds() -> Int? {
      RetryAfterHeader.seconds(headers.first("Retry-After"))
    }

    func accessGrade() -> String? {
      guard
        !body.isEmpty,
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
        let access = object["access"] as? String,
        access == "full" || access == "monitoring"
      else { return nil }
      return access
    }

    func serverReason() -> String? {
      guard
        !body.isEmpty,
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
        let reason = object["reason"] as? String,
        !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { return nil }
      return reason
    }

    func isConsoleStatus() -> Bool {
      guard
        let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
        let name = object["name"] as? String, !name.isEmpty,
        let version = object["version"] as? String, !version.isEmpty
      else { return false }
      return true
    }
  }

  private func request(
    _ target: PersistedTarget,
    path: String,
    method: String,
    body: Data?,
    failFastOnRefusal: Bool = false,
    advanceCookieGenerationOnSuccess: Bool = false,
    cancellation: JoinCancellation? = nil
  ) throws -> HttpResult {
    if cancellation?.isCancelled == true { throw ConnectionFailure("remote_link_unreachable") }
    try Self.requireExpectedAuthority(target, "\(target.origin)\(path)")
    let socket = try PinnedSocket.connect(target, failFastOnRefusal: failFastOnRefusal, cancellation: cancellation)
    defer {
      cancellation?.detach()
      socket.close()
    }
    do {
      var headers = Headers()
      headers.append(name: "Host", value: target.authority)
      headers.append(name: "Accept", value: "application/json")
      // 쿠키와 떠날 때의 쿠키 세대를 같은 잠금 안에서 함께 읽는다(규격 5.1절).
      let (cookie, departureGeneration) = try cookieStore.readRemoteWithGeneration(target.origin, target.port)
      if let cookie {
        headers.append(name: "Cookie", value: cookie)
      }
      if let body {
        headers.append(name: "Content-Type", value: "application/json")
        headers.append(name: "Content-Length", value: String(body.count))
      }
      headers.append(name: "Connection", value: "close")
      try HttpCodec.writeHead(socket, startLine: "\(method) \(path) HTTP/1.1", headers: headers)
      if let body { try socket.write([UInt8](body)) }
      try socket.flush()

      let response = try HttpCodec.readResponse(socket, requestMethod: method)
      // 원격의 3xx는 어떤 경우에도 따라가지 않는다.
      if (300...399).contains(response.code) { throw ConnectionFailure("remote_link_redirect_refused") }

      let bodyData = try Self.readBody(socket, response)
      // Set-Cookie 반영 실패는 연결 실패다(fail-closed). 세대가 같을 때만 반영하고, 2xx join이면 세대를 올린다.
      let setCookies = response.headers.values("Set-Cookie")
      let shouldAdvance = advanceCookieGenerationOnSuccess && (200...299).contains(response.code)
      if !setCookies.isEmpty {
        do {
          let applied = try cookieStore.applyIfCurrent(
            target.origin,
            target.port,
            setCookies,
            expectedGeneration: departureGeneration,
            advanceGeneration: shouldAdvance
          )
          // 규격 5.1절 "자격의 순서" 2번: join이 2xx로 끝났는데 세대가 달라 쿠키를 버렸다면 성공으로 돌려주지 않는다(unreachable).
          if shouldAdvance && !applied {
            throw ConnectionFailure("remote_link_unreachable")
          }
        } catch let failure as ConnectionFailure {
          throw failure
        } catch {
          throw ConnectionFailure("remote_link_cookie_failed")
        }
      } else if shouldAdvance && cookieStore.generation(for: target.origin) != departureGeneration {
        // 2xx join이 Set-Cookie 없이 돌아왔더라도 비행 중 세대가 바뀌었으면 성공으로 돌려주지 않는다.
        throw ConnectionFailure("remote_link_unreachable")
      }
      return HttpResult(code: response.code, headers: response.headers, body: bodyData)
    } catch let failure as ConnectionFailure {
      throw failure
    } catch {
      throw Self.mappedTlsFailure(error)
    }
  }

  static let maxResponseBodyBytes = 1 << 20 // join/status는 작은 JSON — 1MiB 캡

  // join/status만 캡을 건다. LoopbackGateway 스트리밍은 이 sink를 쓰지 않는다.
  static func readBody(_ input: ByteInput, _ response: HttpResponse) throws -> Data {
    let sink = BoundedByteSink(maxBytes: maxResponseBodyBytes)
    switch response.bodyKind {
    case .none:
      break
    case .fixed(let length):
      if length > Int64(maxResponseBodyBytes) { throw ConnectionFailure("remote_host_unavailable") }
      try HttpCodec.copyExactly(input, sink, length: length)
    case .chunked:
      try HttpCodec.copyChunked(input, sink, decode: true)
    case .untilClose:
      try HttpCodec.copyUntilEof(input, sink, false)
    }
    return Data(sink.bytes)
  }

  // MARK: - Pure helpers (CI 테스트 대상)

  static func requireExpectedAuthority(_ target: PersistedTarget, _ value: String) throws {
    guard let uri = LocationUri.parse(value) else { throw ConnectionFailure("remote_link_unverified") }
    let port = uri.port == -1 ? 443 : uri.port
    guard
      uri.scheme == "https", uri.rawUserInfo == nil, uri.rawFragment == nil,
      let host = uri.host, host.caseInsensitiveCompare(target.hostname) == .orderedSame,
      port == target.port
    else { throw ConnectionFailure("remote_link_host_mismatch") }
    let renderedHost = target.hostname.contains(":") ? "[\(target.hostname)]" : target.hostname
    let expectedOrigin = target.port == 443 ? "https://\(renderedHost)" : "https://\(renderedHost):\(target.port)"
    if target.origin != expectedOrigin { throw ConnectionFailure("remote_link_host_mismatch") }
  }

  static func mappedTlsFailure(_ failure: Error) -> ConnectionFailure {
    if let certificate = failure as? CertificateError {
      switch certificate.code {
      case "certificate_pin_mismatch":
        return ConnectionFailure("remote_link_fingerprint_mismatch")
      case "certificate_hostname_mismatch", "certificate_expired", "certificate_not_yet_valid",
           "certificate_not_leaf", "missing_leaf_certificate":
        return ConnectionFailure("remote_link_unverified")
      default:
        break
      }
    }
    return ConnectionFailure("remote_link_unreachable")
  }
}

// NWConnection을 블로킹 IO로 감싼 핀 TLS 소켓. 게이트웨이 릴레이(ByteInput/ByteOutput)와
// HttpCodec이 같은 구현을 소비한다.
public final class PinnedSocket: ByteInput, ByteOutput {
  private let connection: NWConnection
  private let queue = DispatchQueue(label: "fleet-mobile-pinned-socket")
  private let lifecycleLock = NSLock()
  private var isClosed = false
  private var readTimeoutMs: Int? = RemoteConnection.timeoutMs
  // 핸드셰이크 검증 블록이 기록하는 인증서 실패 — 연결 실패 시 매핑에 쓴다.
  private let verifyFailure: FailureBox

  final class FailureBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: CertificateError?
    func set(_ error: CertificateError) { lock.lock(); value = error; lock.unlock() }
    func get() -> CertificateError? { lock.lock(); defer { lock.unlock() }; return value }
  }

  /// PinnedSocket과 AsyncPinnedSocket이 공유하는 단일 핀 TLS 연결 생성기.
  /// TLS 1.2~1.3, IP 리터럴 SNI 생략, ALPN 미제공, CertificatePolicy.verifyLeaf 단일 경로.
  static func makeConnection(target: PersistedTarget, queue: DispatchQueue, verifyFailure: FailureBox) -> NWConnection {
    let tls = NWProtocolTLS.Options()
    let options = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(options, .TLSv13)
    // IP 리터럴엔 SNI를 보내지 않는다. 이름이면 SNI 설정(검증은 우리 verify 블록이 전담).
    if !CertificatePolicy.isIpLiteral(target.hostname) {
      sec_protocol_options_set_tls_server_name(options, target.hostname)
    }
    // ALPN을 제공하지 않으므로 업스트림은 HTTP/2를 선택할 수 없다.
    // 시스템 신뢰 평가를 우리 leaf-only 핀 정책으로 대체한다.
    sec_protocol_options_set_verify_block(options, { _, trustRef, complete in
      let trust = sec_trust_copy_ref(trustRef).takeRetainedValue()
      guard
        let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
        let leaf = chain.first
      else {
        verifyFailure.set(CertificateError("missing_leaf_certificate"))
        complete(false)
        return
      }
      do {
        try CertificatePolicy.verifyLeaf(leaf, target)
        complete(true)
      } catch let failure as CertificateError {
        verifyFailure.set(failure)
        complete(false)
      } catch {
        verifyFailure.set(CertificateError("certificate_not_leaf"))
        complete(false)
      }
    }, queue)

    let parameters = NWParameters(tls: tls)
    let host = NWEndpoint.Host(target.hostname)
    let port = NWEndpoint.Port(rawValue: UInt16(target.port)) ?? 443
    return NWConnection(host: host, port: port, using: parameters)
  }

  static func connect(
    _ target: PersistedTarget,
    failFastOnRefusal: Bool = false,
    cancellation: RemoteConnection.JoinCancellation? = nil
  ) throws -> PinnedSocket {
    let socket = PinnedSocket(target: target)
    cancellation?.attach { [weak socket] in socket?.close() }
    if cancellation?.isCancelled == true {
      socket.close()
      throw ConnectionFailure("remote_link_unreachable")
    }
    try socket.start(target, failFastOnRefusal: failFastOnRefusal)
    return socket
  }

  private init(target: PersistedTarget) {
    let box = FailureBox()
    verifyFailure = box
    connection = Self.makeConnection(target: target, queue: queue, verifyFailure: box)
  }

  /// 연결 거부·도달 불가. NWConnection은 이것을 .failed가 아니라 .waiting으로 알리고 경로가 바뀔 때까지
  /// 재시도하므로, 기본 경로에선 마감까지 기다리게 된다.
  static func isRefusedOrUnreachable(_ error: NWError) -> Bool {
    guard case .posix(let code) = error else { return false }
    return [.ECONNREFUSED, .EHOSTUNREACH, .EHOSTDOWN, .ENETUNREACH].contains(code)
  }

  private func start(_ target: PersistedTarget, failFastOnRefusal: Bool) throws {
    let ready = DispatchSemaphore(value: 0)
    let state = FailureBox()
    connection.stateUpdateHandler = { [verifyFailure] update in
      switch update {
      case .ready:
        ready.signal()
      case .failed, .cancelled:
        // verify 블록이 기록한 실패가 있으면 그것이 원인이다.
        if state.get() == nil, let certificate = verifyFailure.get() { state.set(certificate) }
        else if state.get() == nil { state.set(CertificateError("__transport__")) }
        ready.signal()
      case .waiting(let error):
        // iOS Network.framework은 verify 블록이 complete(false)를 호출하면 .failed 대신 .waiting(.tls(...))로
        // 전환해 마감(8초)까지 재시도한다. 이미 인증서 검증 실패가 기록됐다면 즉시 실패로 확정한다.
        if let certificate = verifyFailure.get() {
          if state.get() == nil { state.set(certificate) }
          ready.signal()
        } else if failFastOnRefusal && PinnedSocket.isRefusedOrUnreachable(error) {
          // 심리스 전환만: 꺼진 콘솔을 마감까지 기다리지 않는다. 다른 .waiting과 기본 경로는 아래로 흘러 기존 마감을 쓴다.
          if state.get() == nil { state.set(CertificateError("__transport__")) }
          ready.signal()
        }
      default:
        break
      }
    }
    lifecycleLock.lock()
    if isClosed {
      lifecycleLock.unlock()
      connection.cancel()
      throw ConnectionFailure("remote_link_unreachable")
    }
    connection.start(queue: queue)
    lifecycleLock.unlock()
    if ready.wait(timeout: .now() + .milliseconds(RemoteConnection.timeoutMs)) == .timedOut {
      connection.cancel()
      FleetLog.failed("pinned-tls", "handshake timed out after (RemoteConnection.timeoutMs)ms")
      throw ConnectionFailure("remote_link_unreachable")
    }
    if let failure = state.get() {
      connection.cancel()
      FleetLog.failed("pinned-tls", failure.code)
      if failure.code == "__transport__" { throw ConnectionFailure("remote_link_unreachable") }
      throw RemoteConnection.mappedTlsFailure(failure)
    }
    connection.stateUpdateHandler = nil
  }

  // MARK: - ByteInput / ByteOutput (블로킹)

  public func read(_ maxLength: Int) throws -> [UInt8] {
    if maxLength <= 0 { return [] }
    let done = DispatchSemaphore(value: 0)
    var result: Result<[UInt8], Error> = .success([])
    lifecycleLock.lock()
    if isClosed {
      lifecycleLock.unlock()
      throw ConnectionFailure("remote_link_unreachable")
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: maxLength) { data, _, isComplete, error in
      if let error {
        result = .failure(ConnectionFailure("remote_link_unreachable"))
        _ = error
      } else if let data, !data.isEmpty {
        result = .success([UInt8](data))
      } else if isComplete {
        result = .success([]) // EOF
      } else {
        result = .success([])
      }
      done.signal()
    }
    lifecycleLock.unlock()
    let timeout: DispatchTime = readTimeoutMs.map { .now() + .milliseconds($0) } ?? .distantFuture
    if done.wait(timeout: timeout) == .timedOut {
      connection.cancel()
      throw ConnectionFailure("remote_link_unreachable")
    }
    return try result.get()
  }

  public func setReadTimeout(milliseconds: Int?) {
    readTimeoutMs = milliseconds
  }

  public func write(_ bytes: [UInt8]) throws {
    let done = DispatchSemaphore(value: 0)
    var failure: Error?
    lifecycleLock.lock()
    if isClosed {
      lifecycleLock.unlock()
      throw ConnectionFailure("remote_link_unreachable")
    }
    connection.send(content: Data(bytes), completion: .contentProcessed { error in
      failure = error
      done.signal()
    })
    lifecycleLock.unlock()
    if done.wait(timeout: .now() + .milliseconds(RemoteConnection.timeoutMs)) == .timedOut {
      connection.cancel()
      throw ConnectionFailure("remote_link_unreachable")
    }
    if failure != nil { throw ConnectionFailure("remote_link_unreachable") }
  }

  public func flush() throws {
    // NWConnection.send는 버퍼링 없이 전달을 큐잉한다 — 별도 flush 불필요.
  }

  public func close() {
    lifecycleLock.lock()
    isClosed = true
    connection.cancel()
    lifecycleLock.unlock()
  }
}

/// 스레드를 붙잡지 않는(DispatchSemaphore 미사용) 비동기 핀 TLS 소켓.
/// PinnedSocket.makeConnection과 동일한 CertificatePolicy.verifyLeaf 블록을 공유한다.
public final class AsyncPinnedSocket: @unchecked Sendable {
  public let connection: NWConnection
  private let queue: DispatchQueue
  private let closed = Atomic(false)

  private init(connection: NWConnection, queue: DispatchQueue) {
    self.connection = connection
    self.queue = queue
  }

  @discardableResult
  public static func connect(
    _ target: PersistedTarget,
    failFastOnRefusal: Bool = true,
    timeoutMs: Int = RemoteConnection.timeoutMs,
    queue: DispatchQueue,
    completion: @escaping (Result<AsyncPinnedSocket, ConnectionFailure>) -> Void
  ) -> () -> Void {
    let verifyFailure = PinnedSocket.FailureBox()
    let connection = PinnedSocket.makeConnection(target: target, queue: queue, verifyFailure: verifyFailure)
    let settled = Atomic(false)

    var timeoutWork: DispatchWorkItem?
    let finish: (Result<AsyncPinnedSocket, ConnectionFailure>) -> Void = { result in
      guard settled.compareAndSet(expected: false, new: true) else { return }
      timeoutWork?.cancel()
      timeoutWork = nil
      connection.stateUpdateHandler = nil
      if case .failure = result {
        connection.cancel()
      }
      completion(result)
    }

    let work = DispatchWorkItem {
      FleetLog.failed("pinned-tls", "async handshake timed out after \(timeoutMs)ms")
      finish(.failure(ConnectionFailure("remote_link_unreachable")))
    }
    timeoutWork = work
    queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: work)

    connection.stateUpdateHandler = { update in
      switch update {
      case .ready:
        finish(.success(AsyncPinnedSocket(connection: connection, queue: queue)))
      case .failed, .cancelled:
        if let certificate = verifyFailure.get() {
          FleetLog.failed("pinned-tls", certificate.code)
          finish(.failure(RemoteConnection.mappedTlsFailure(certificate)))
        } else {
          finish(.failure(ConnectionFailure("remote_link_unreachable")))
        }
      case .waiting(let error):
        if let certificate = verifyFailure.get() {
          FleetLog.failed("pinned-tls", certificate.code)
          finish(.failure(RemoteConnection.mappedTlsFailure(certificate)))
        } else if failFastOnRefusal && PinnedSocket.isRefusedOrUnreachable(error) {
          finish(.failure(ConnectionFailure("remote_link_unreachable")))
        }
      default:
        break
      }
    }
    connection.start(queue: queue)
    return {
      finish(.failure(ConnectionFailure("remote_link_unreachable")))
    }
  }

  public func send(_ data: Data, completion: @escaping (Bool) -> Void) {
    guard !closed.get() else {
      queue.async { completion(false) }
      return
    }
    connection.send(content: data, completion: .contentProcessed { error in
      completion(error == nil)
    })
  }

  public func receive(maxLength: Int = 16 * 1024, completion: @escaping (Data?, Bool, NWError?) -> Void) {
    guard !closed.get() else {
      queue.async { completion(nil, true, nil) }
      return
    }
    connection.receive(minimumIncompleteLength: 1, maximumLength: maxLength) { data, _, isComplete, error in
      completion(data, isComplete, error)
    }
  }

  public func close() {
    guard closed.compareAndSet(expected: false, new: true) else { return }
    connection.stateUpdateHandler = nil
    connection.cancel()
  }
}

// join/status 응답 전용. write가 캡을 넘는 순간 중단하므로 chunked/untilClose가
// 전체를 버퍼링하지 않는다. HttpCodec과 LoopbackGateway는 이 타입을 모른다.
final class BoundedByteSink: ByteOutput {
  private(set) var bytes: [UInt8] = []
  private let maxBytes: Int

  init(maxBytes: Int) {
    self.maxBytes = maxBytes
  }

  func write(_ incoming: [UInt8]) throws {
    if bytes.count + incoming.count > maxBytes {
      throw ConnectionFailure("remote_host_unavailable")
    }
    bytes.append(contentsOf: incoming)
  }

  func flush() throws {}
}
