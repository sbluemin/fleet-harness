import Foundation

// 규격 4.3절 `/app/v1/` 제어 경로 및 5.1절 연결 열기·다시 붙기(단일 실행)·다시 열기·QR 촬영 비동기 요청.
// - POST /app/v1/servers {"accessLink":"..."} -> {"ok":true,"id":"..."} | {"ok":false,"reason":"..."}
// - DELETE /app/v1/servers/<id> -> 204 (소켓·채널·쿠키·기기 저장소 c:<id>: 정리)
// - PUT /app/v1/servers/<id>/label {"label":"..."} -> 204 | 400 | 404
// - POST /app/v1/servers/<id>/attach -> closed면 서버 미접촉 거절, 대상별 single-flight join, join 401 reason은 serverReason으로 전달
// - POST /app/v1/servers/<id>/reopen -> closed 유지한 채 join 시도, 2xx 성공 후에만 closed 해제
// - POST /app/v1/servers/<id>/close -> 서버 미접촉, closed 저장·소켓/채널 닫기·목록 갱신(조이는 방향만)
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

  /// 같은 원격 출처(origin)로 가는 모든 join(add·attach·reopen)과 잊기(delete)를 FIFO 한 줄로 직렬화한다.
  /// 다른 출처끼리는 서로 다른 직렬 큐를 쓰므로 서로 기다리지 않는다.
  private let originQueueLock = NSLock()
  private var originJoinQueues: [String: DispatchQueue] = [:]

  /// 출처 줄에 대기 중이거나 실행 중인 잊기 대상 ID와 해당 대상의 진행 중 attach/reopen 취소 토큰.
  /// 같은 잠금으로 관리해 beginDeleting과 attach/reopen 소켓 취소가 원자적으로 맞물린다(add는 등록하지 않는다).
  private let deletingLock = NSLock()
  private var deletingCounts: [String: Int] = [:]
  private var activeAttachCancels: [String: [UUID: RemoteConnection.JoinCancellation]] = [:]

  private func beginDeletingAndCancelAttaches(_ id: String) {
    deletingLock.lock()
    deletingCounts[id, default: 0] += 1
    let cancels = activeAttachCancels.removeValue(forKey: id).map { Array($0.values) } ?? []
    deletingLock.unlock()
    for cancel in cancels {
      cancel.cancel()
    }
  }

  private func registerAttachCancel(id: String, tokenId: UUID, cancel: RemoteConnection.JoinCancellation) -> Bool {
    deletingLock.lock()
    if (deletingCounts[id] ?? 0) > 0 {
      deletingLock.unlock()
      cancel.cancel()
      return false
    }
    activeAttachCancels[id, default: [:]][tokenId] = cancel
    deletingLock.unlock()
    return true
  }

  private func unregisterAttachCancel(id: String, tokenId: UUID) {
    deletingLock.lock()
    activeAttachCancels[id]?[tokenId] = nil
    if activeAttachCancels[id]?.isEmpty == true {
      activeAttachCancels.removeValue(forKey: id)
    }
    deletingLock.unlock()
  }

  private func endDeleting(_ id: String) {
    deletingLock.lock()
    if let count = deletingCounts[id], count > 1 {
      deletingCounts[id] = count - 1
    } else {
      deletingCounts.removeValue(forKey: id)
    }
    deletingLock.unlock()
  }

  private func isDeleting(_ id: String) -> Bool {
    deletingLock.lock(); defer { deletingLock.unlock() }
    return (deletingCounts[id] ?? 0) > 0
  }

  private func originJoinQueue(for origin: String) -> DispatchQueue {
    originQueueLock.lock(); defer { originQueueLock.unlock() }
    if let existing = originJoinQueues[origin] {
      return existing
    }
    let q = DispatchQueue(label: "fleet-mobile-origin-join.\(originJoinQueues.count + 1)")
    originJoinQueues[origin] = q
    return q
  }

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
  /// 같은 원격 출처로 가는 join(add·attach·reopen)은 직렬 큐에서 한 번에 하나씩 실행된다:
  /// 스냅샷 → join(쿠키 반영 포함) → 저장 또는 되돌리기가 끝난 뒤에 다음 시도가 시작한다.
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
    let candidate = parsed.withoutCredential(LoopbackIdentity(host: gateway.host, port: gateway.port))
    let (result, notifyChanged) = originJoinQueue(for: origin).sync {
      performAddAccessLinkLocked(parsed: parsed, candidate: candidate, gateway: gateway)
    }
    if notifyChanged {
      gateway.onServersChanged?()
    }
    return result
  }

  /// HTTP `POST /app/v1/servers` 전용 비동기 추가: 호출 큐(localControlQueue)를 막지 않고
  /// 해당 출처의 전용 직렬 큐(`originJoinQueue`)에서 join·저장·되돌리기를 수행한다.
  private func addAccessLinkAsync(_ rawLink: String, completion: @escaping (AddResult) -> Void) {
    guard let gateway else {
      completion(.failed(reason: "unreachable", retryAfterSeconds: nil))
      return
    }
    let parsed: AccessTarget
    do {
      parsed = try AccessLink.parse(rawLink)
    } catch {
      completion(.failed(reason: "pairing_target_invalid", retryAfterSeconds: nil))
      return
    }

    let origin = parsed.origin
    let candidate = parsed.withoutCredential(LoopbackIdentity(host: gateway.host, port: gateway.port))
    originJoinQueue(for: origin).async { [weak self, weak gateway] in
      guard let self, let gateway else {
        completion(.failed(reason: "unreachable", retryAfterSeconds: nil))
        return
      }
      let (result, notifyChanged) = self.performAddAccessLinkLocked(parsed: parsed, candidate: candidate, gateway: gateway)
      if notifyChanged {
        gateway.onServersChanged?()
      }
      completion(result)
    }
  }

  private func performAddAccessLinkLocked(
    parsed: AccessTarget,
    candidate: PersistedTarget,
    gateway: AppGateway
  ) -> (AddResult, Bool) {
    let origin = parsed.origin
    let snapPair = try? gateway.cookieStore.snapshotWithGeneration(origin, parsed.port)
    let outcome = gateway.remote.joinForGateway(candidate, token: parsed.token, deviceName: deviceNameProvider())

    switch outcome {
    case .ok:
      guard let record = gateway.targetStore.upsertRecord(candidate) else {
        if let (snap, snapGen) = snapPair {
          _ = try? gateway.cookieStore.restoreIfCurrent(origin, parsed.port, snap, expectedGeneration: snapGen)
        }
        return (.failed(reason: "remote_target_persist_failed", retryAfterSeconds: nil), false)
      }
      gateway.clearUnpaired(id: record.id)
      return (.ok(id: record.id), true)

    case .failed(let reason, let retryAfterSeconds, _, _):
      // 규격 5절 3항·5.1절 쿠키 세대: 실패한 추가의 쿠키 되돌리기도 스냅샷 때의 세대가 지금과 같을 때만 수행한다.
      if let (snap, snapGen) = snapPair {
        _ = try? gateway.cookieStore.restoreIfCurrent(origin, parsed.port, snap, expectedGeneration: snapGen)
      }
      let normalized = ServersBridge.normalizeAddReason(reason)
      let retry = (normalized == "too_many_attempts" || normalized == "busy") ? retryAfterSeconds : nil
      return (.failed(reason: normalized, retryAfterSeconds: retry), false)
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
    addAccessLinkAsync(link) { result in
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
  }

  func handleDeleteServer(id: String, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
      return
    }
    guard let record = gateway.targetStore.find(id: id) else {
      // 이미 없는 대상이라도 잔여 소켓·채널·기기 저장소 접두를 정리한다.
      gateway.closeTargetConnections(id: id)
      deviceStorage.removePrefix("c:\(id):")
      gateway.onServersChanged?()
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
      return
    }

    let origin = record.target.origin
    // 규격 5.1절 6번: 줄에 서기 전에 잊는 중 표시를 세우고 그 대상의 진행 중인 attach·reopen join 소켓을 즉시 끊는다.
    // 같은 출처의 진행 중인 add는 activeAttachCancels에 들어 있지 않으므로 끊지 않는다.
    beginDeletingAndCancelAttaches(id)
    originJoinQueue(for: origin).async { [weak self, weak gateway] in
      defer { self?.endDeleting(id) }
      guard let self, let gateway else {
        completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
        return
      }
      // 규격 5.1절 5번 (다): 기록 삭제, 소켓·채널 닫기, 쿠키 비우기와 세대 올리기를 출처 줄 안에서 한 덩어리로 실행한다.
      let removed = gateway.targetStore.remove(id: id)
      gateway.closeTargetConnections(id: id)
      if let removed {
        gateway.cookieStore.clearAndAdvance(removed.target.origin)
      }
      self.deviceStorage.removePrefix("c:\(id):")
      gateway.onServersChanged?()
      completion(HttpWire.emptyResponse(status: 204, reason: "No Content"), 204)
    }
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
    performAttach(id: id, allowClosed: false, completion: completion)
  }

  func handleReopenServer(id: String, completion: @escaping (Data, Int) -> Void) {
    performAttach(id: id, allowClosed: true, completion: completion)
  }

  func handleCloseServer(id: String, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
      return
    }
    guard gateway.targetStore.find(id: id) != nil else {
      completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
      return
    }
    // 규격 4.3·5.1절: 조이는 방향만. 서버로 아무것도 보내지 않고 closed를 저장한 뒤 해당 대상 소켓·채널을 닫고 목록을 갱신한다.
    gateway.targetStore.setClosed(id: id, true)
    gateway.closeTargetConnections(id: id, gwError: "closed", clearUnpaired: false)
    gateway.onServersChanged?()
    completion(Self.json200(["ok": true]), 200)
  }

  private func performAttach(id: String, allowClosed: Bool, completion: @escaping (Data, Int) -> Void) {
    guard let gateway else {
      completion(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
      return
    }
    guard let record = gateway.targetStore.find(id: id), !isDeleting(id) else {
      completion(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
      return
    }
    // 규격 4.3·5.1절 마지막 문: closed 표시가 있으면 reopen 외에는 서버로 아무것도 보내지 않고 즉시 거절한다.
    if !allowClosed && record.closed {
      completion(Self.json200(["ok": false, "reason": "closed"]), 200)
      return
    }

    // 규격 5.1절: 같은 뜻의 겹친 호출은 결과를 나눠 갖되, attach와 reopen은 서로의 결과에 편승하지 않는다(비행 키 분리).
    let flightKey = "\(id):\(allowClosed ? "reopen" : "attach")"
    attachLock.lock()
    if var waiters = inFlightAttach[flightKey] {
      waiters.append(completion)
      inFlightAttach[flightKey] = waiters
      attachLock.unlock()
      return
    }
    inFlightAttach[flightKey] = [completion]
    attachLock.unlock()

    // 같은 원격 출처로 가는 join(add·attach·reopen)과 잊기(delete)를 전용 직렬 큐에서 비동기로 한 번에 하나씩 실행한다.
    let origin = record.target.origin
    let cancelToken = RemoteConnection.JoinCancellation()
    let cancelKey = UUID()
    let registered = registerAttachCancel(id: id, tokenId: cancelKey, cancel: cancelToken)

    originJoinQueue(for: origin).async { [weak self, weak gateway] in
      defer { self?.unregisterAttachCancel(id: id, tokenId: cancelKey) }

      let finishFlight: (Data, Int) -> Void = { responseData, status in
        let waiters: [(Data, Int) -> Void]
        if let self {
          self.attachLock.lock()
          waiters = self.inFlightAttach.removeValue(forKey: flightKey) ?? []
          self.attachLock.unlock()
        } else {
          waiters = [completion]
        }
        for waiter in waiters {
          waiter(responseData, status)
        }
      }

      guard let self, let gateway else {
        finishFlight(HttpWire.plainResponse(status: 503, reason: "Service Unavailable", text: "Unavailable\n"), 503)
        return
      }
      guard registered, let currentRecord = gateway.targetStore.find(id: id), !self.isDeleting(id) else {
        finishFlight(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
        return
      }
      if !allowClosed && currentRecord.closed {
        finishFlight(Self.json200(["ok": false, "reason": "closed"]), 200)
        return
      }

      var notifyChanged = false
      let outcome = gateway.remote.joinForGateway(
        currentRecord.target,
        token: nil,
        deviceName: self.deviceNameProvider(),
        cancellation: cancelToken
      )
      let payload: [String: Any]
      switch outcome {
      case .ok(let access):
        // 규격 5.1절 5번 (가): join이 끝났을 때 대상이 이미 잊혀 있으면 성공으로 답하지 않고(404 unknown_server)
        // 없는 기록에 closed를 쓰거나 지우지 않는다.
        guard let latestRecord = gateway.targetStore.find(id: id), !self.isDeleting(id) else {
          finishFlight(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
          return
        }
        // 규격 5.1절: reopen은 join이 2xx로 성공했을 때만 closed 표시를 지우는 저장을 끝낸 뒤 성공을 돌려준다.
        if allowClosed {
          let wasClosed = latestRecord.closed
          gateway.targetStore.setClosed(id: id, false)
          gateway.clearUnpaired(id: id)
          if wasClosed { notifyChanged = true }
          payload = ["ok": true, "access": access.map { $0 as Any } ?? NSNull()]
        } else {
          // 규격 5.1절 "닫힌 채 성공한 붙기는 성공이 아니다":
          // attach의 join이 2xx로 끝났는데 그 시점에 대상이 closed면 {"ok":false,"reason":"closed"}를 돌려준다.
          if latestRecord.closed {
            payload = ["ok": false, "reason": "closed"]
          } else {
            gateway.clearUnpaired(id: id)
            payload = ["ok": true, "access": access.map { $0 as Any } ?? NSNull()]
          }
        }
      case .failed(let reason, let retryAfter, let unpaired, let serverReason):
        // 대상이 이미 잊혀 있으면 없는 기록에 closed/unpaired를 쓰지 않고 404 unknown_server로 답한다.
        guard gateway.targetStore.find(id: id) != nil, !self.isDeleting(id) else {
          finishFlight(HttpWire.gatewayError(status: 404, reason: "Not Found", code: "unknown_server"), 404)
          return
        }
        // join이 실패하면 reopen이라도 closed 표시는 지우지 않고 그대로 둔다.
        if serverReason != nil {
          gateway.markClosedFromServerReason(id: id)
        } else if unpaired {
          gateway.markUnpaired(id: id)
        }
        var map: [String: Any] = ["ok": false, "reason": reason]
        if let retryAfter { map["retryAfterSeconds"] = retryAfter }
        if let serverReason { map["serverReason"] = serverReason }
        payload = map
      }

      if notifyChanged {
        gateway.onServersChanged?()
      }
      finishFlight(Self.json200(payload), 200)
    }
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
