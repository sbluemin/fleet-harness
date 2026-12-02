import Foundation

// 규격 4.3절 `/app/v1/` 제어 경로 및 5.1절 연결 열기·다시 붙기(단일 실행)·다시 열기·QR 촬영 비동기 요청.
// - POST /app/v1/servers {"accessLink":"..."} -> {"ok":true,"id":"..."} | {"ok":false,"reason":"..."}
// - DELETE /app/v1/servers/<id> -> 204 (소켓·채널·쿠키·기기 저장소 c:<id>: 정리)
// - PUT /app/v1/servers/<id>/label {"label":"..."} -> 204 | 400 | 404
// - POST /app/v1/servers/<id>/attach -> closed면 서버 미접촉 거절, 대상별 single-flight join
// - POST /app/v1/servers/<id>/reopen -> closed 해제 후 attach
// - POST /app/v1/scan -> 202 {"request":"<id>"} (비동기 QR 촬영 요청)
// - GET /app/v1/scan/<request> -> 204(대기) | 200 {"accessLink":...}(1회 소비 후 즉시 삭제) | 404

public final class AppControlHandler: AppControlServing, @unchecked Sendable {
  private weak var gateway: AppGateway?
  private let deviceStorage: DeviceStorage
  private let deviceNameProvider: () -> String

  /// QR 촬영 요청 시 네이티브/RN 스캐너를 띄우는 콜백.
  public var onScanRequested: ((String) -> Void)?
  /// QR 촬영 완료·취소 시 문서에 `fleet-mobile-call` (`{request}`) 이벤트를 보내는 콜백.
  public var onScanCompleted: ((String) -> Void)?

  private let attachLock = NSLock()
  private var inFlightAttach: [String: [(Data, Int) -> Void]] = [:]

  private let addLock = NSLock()
  private var addAttempts: [String: Int64] = [:]

  private enum ScanEntry {
    case pending(createdAt: Date)
    case completed(accessLink: String?, completedAt: Date)
  }
  private let scanLock = NSLock()
  private var scans: [String: ScanEntry] = [:]
  private static let maxScanEntries = 32
  private static let scanTtlSeconds: TimeInterval = 600

  public init(
    gateway: AppGateway,
    deviceStorage: DeviceStorage,
    deviceNameProvider: @escaping () -> String = { "iOS device" }
  ) {
    self.gateway = gateway
    self.deviceStorage = deviceStorage
    self.deviceNameProvider = deviceNameProvider
  }

  // MARK: - Direct OS deep-link intake (규격 4.3절: fleet:// 링크는 문서를 거치지 않고 바로 5절 흐름)

  public enum AddResult: Equatable, Sendable {
    case ok(id: String)
    case failed(reason: String, retryAfterSeconds: Int?)
  }

  /// 접속 링크로 페어링한다(POST /app/v1/servers 및 OS fleet:// 링크 공용). 링크 원문은 절대 로그하지 않는다.
  @discardableResult
  public func addAccessLink(_ rawLink: String) -> AddResult {
    guard let gateway else { return .failed(reason: "unreachable", retryAfterSeconds: nil) }
    let parsed: AccessTarget
    do {
      parsed = try AccessLink.parse(rawLink)
    } catch {
      return .failed(reason: "pairing_target_invalid", retryAfterSeconds: nil)
    }

    let origin = parsed.origin
    let myAttempt: Int64
    addLock.lock()
    let next = (addAttempts[origin] ?? 0) + 1
    addAttempts[origin] = next
    myAttempt = next
    addLock.unlock()

    let candidate = parsed.withoutCredential(LoopbackIdentity(host: gateway.host, port: gateway.port))
    let cookieSnapshot = try? gateway.cookies.snapshot(origin, parsed.port)

    let outcome = gateway.remote.joinForGateway(candidate, token: parsed.token, deviceName: deviceNameProvider())

    // 같은 origin에 대한 더 최신 시도가 시작됐다면 늦은 결과를 버린다(규격 5절 1항).
    addLock.lock()
    let isLatest = addAttempts[origin] == myAttempt
    addLock.unlock()
    if !isLatest {
      return .failed(reason: "unreachable", retryAfterSeconds: nil)
    }

    switch outcome {
    case .ok:
      guard let record = gateway.targetStore.upsertRecord(candidate) else {
        if let snap = cookieSnapshot { try? gateway.cookies.restore(origin, parsed.port, snap) }
        return .failed(reason: "remote_target_persist_failed", retryAfterSeconds: nil)
      }
      gateway.clearUnpaired(id: record.id)
      gateway.onServersChanged?()
      return .ok(id: record.id)

    case .failed(let reason, let retryAfterSeconds, _):
      // 규격 5절 3항: 실패하면 이 대상의 쿠키만 되돌린다. 다른 대상·게이트웨이·문서는 그대로다.
      if let snap = cookieSnapshot {
        try? gateway.cookies.restore(origin, parsed.port, snap)
      }
      return .failed(reason: reason, retryAfterSeconds: retryAfterSeconds)
    }
  }

  // MARK: - QR Scan completion (네이티브/RN 스캐너 -> 셸)

  /// RN 스캐너가 링크를 읽었거나 취소(nil)했을 때 호출한다. 링크 원문은 이벤트에 싣지 않는다.
  public func completeScan(requestId: String, accessLink: String?) {
    var shouldNotify = false
    scanLock.lock()
    if case .pending = scans[requestId] {
      scans[requestId] = .completed(accessLink: accessLink, completedAt: Date())
      shouldNotify = true
    }
    scanLock.unlock()
    if shouldNotify {
      onScanCompleted?(requestId)
    }
  }

  // MARK: - AppControlServing

  func handleAddServer(body: Data, completion: @escaping (Data, Int) -> Void) {
    guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
          let link = obj["accessLink"] as? String else {
      completion(HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad Request\n"), 400)
      return
    }
    let result = addAccessLink(link)
    let responseObj: [String: Any]
    switch result {
    case .ok(let id):
      responseObj = ["ok": true, "id": id]
    case .failed(let reason, let retryAfter):
      var map: [String: Any] = ["ok": false, "reason": reason]
      if let retryAfter { map["retryAfterSeconds"] = retryAfter }
      responseObj = map
    }
    completion(Self.json200(responseObj), 200)
  }

  func handleDeleteServer(id: String, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
      return
    }
    let removed = gateway.targetStore.remove(id: id)
    // 규격 3절·4.2절·5절: 등록부에서 뺀 뒤 그 대상의 소켓·채널만 닫고 쿠키와 c:<id>: 저장 키를 지운다.
    gateway.closeTargetConnections(id: id)
    if let removed {
      gateway.cookies.clear(removed.target.origin)
    }
    deviceStorage.removePrefix("c:\(id):")
    gateway.onServersChanged?()
    completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
  }

  func handleRenameServer(id: String, body: Data, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
      return
    }
    guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
          let label = obj["label"] as? String else {
      completion(HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Bad Request\n"), 400)
      return
    }
    guard gateway.targetStore.find(id: id) != nil else {
      completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
      return
    }
    guard gateway.targetStore.rename(id: id, to: label) != nil else {
      completion(HttpWire.plainResponse(status: 400, reason: "Bad Request", text: "Invalid label\n"), 400)
      return
    }
    gateway.onServersChanged?()
    completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
  }

  func handleAttachServer(id: String, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
      return
    }
    guard let record = gateway.targetStore.find(id: id) else {
      completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
      return
    }
    // 규격 4.3·5.1절 마지막 문: closed 표시가 있으면 서버로 아무것도 보내지 않고 즉시 거절한다.
    if record.closed {
      completion(Self.json200(["ok": false, "reason": "closed"]), 200)
      return
    }

    // 규격 5.1절: 대상별로 한 번에 하나만 돈다(겹쳐 온 호출은 같은 결과를 공유한다).
    attachLock.lock()
    if var waiters = inFlightAttach[id] {
      waiters.append(completion)
      inFlightAttach[id] = waiters
      attachLock.unlock()
      return
    }
    inFlightAttach[id] = [completion]
    attachLock.unlock()

    let outcome = gateway.remote.joinForGateway(record.target, token: nil, deviceName: deviceNameProvider())
    let payload: [String: Any]
    switch outcome {
    case .ok(let access):
      gateway.clearUnpaired(id: id)
      payload = ["ok": true, "access": access.map { $0 as Any } ?? NSNull()]
    case .failed(let reason, let retryAfter, let unpaired):
      if unpaired {
        gateway.markUnpaired(id: id)
      }
      var map: [String: Any] = ["ok": false, "reason": reason]
      if let retryAfter { map["retryAfterSeconds"] = retryAfter }
      payload = map
    }
    let responseData = Self.json200(payload)

    attachLock.lock()
    let waiters = inFlightAttach.removeValue(forKey: id) ?? []
    attachLock.unlock()
    for waiter in waiters {
      waiter(responseData, 200)
    }
  }

  func handleReopenServer(id: String, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
      return
    }
    guard gateway.targetStore.find(id: id) != nil else {
      completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
      return
    }
    // 규격 4.3·5.1절: 사람이 reopen을 누르면 closed 표시를 지우고 attach한다.
    gateway.targetStore.setClosed(id: id, false)
    gateway.onServersChanged?()
    handleAttachServer(id: id, completion: completion)
  }

  func handleStartScan(completion: @escaping (Data, Int) -> Void) {
    let requestId = UUID().uuidString.lowercased()
    let now = Date()
    scanLock.lock()
    pruneScansLocked(now: now)
    scans[requestId] = .pending(createdAt: now)
    scanLock.unlock()

    let body = Data("{\"request\":\"\(requestId)\"}".utf8)
    let resp = HttpWire.jsonResponse(status: 202, reason: "Accepted", body: body)
    onScanRequested?(requestId)
    completion(resp, 202)
  }

  func handleReadScan(requestId: String, completion: @escaping (Data, Int) -> Void) {
    let now = Date()
    scanLock.lock()
    pruneScansLocked(now: now)
    guard let entry = scans[requestId] else {
      scanLock.unlock()
      completion(HttpWire.plainResponse(status: 404, reason: "Not Found", text: "Not Found\n"), 404)
      return
    }
    switch entry {
    case .pending:
      scanLock.unlock()
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
    case .completed(let accessLink, _):
      // 규격 4.3절: 한 번 읽으면 셸이 즉시 잊는다.
      scans.removeValue(forKey: requestId)
      scanLock.unlock()
      let payload: [String: Any] = ["accessLink": accessLink.map { $0 as Any } ?? NSNull()]
      completion(Self.json200(payload), 200)
    }
  }

  private func pruneScansLocked(now: Date) {
    for (k, v) in scans {
      let ts: Date
      switch v {
      case .pending(let d): ts = d
      case .completed(_, let d): ts = d
      }
      if now.timeIntervalSince(ts) > Self.scanTtlSeconds {
        scans.removeValue(forKey: k)
      }
    }
    while scans.count >= Self.maxScanEntries, let first = scans.keys.first {
      scans.removeValue(forKey: first)
    }
  }

  private static func json200(_ object: [String: Any]) -> Data {
    let body = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
    return HttpWire.jsonResponse(status: 200, reason: "OK", body: body)
  }
}
