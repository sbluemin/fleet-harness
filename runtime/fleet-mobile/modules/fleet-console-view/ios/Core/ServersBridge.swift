import Foundation

// 규격 4.2절 `window.__fleetMobileServers` (이벤트 `fleet-mobile-servers`) 및
// 규격 4.3절 QR 촬영 완료 알림 이벤트 `fleet-mobile-call` (`{request}`만, 링크 미포함).
//
// 보안 경계:
// - 문서로 나가는 것은 id, label, letters, tone(8색 이름 가운데 하나), state, preferred뿐이다.
// - 원격 origin, host, port, 지문, FNV-1a 해시 입력·중간값, 쿠키, 토큰, 페어링 시각은 절대 내보내지 않는다.
// - 크기 상한 65,536 바이트(UTF-8 JSON).

public struct ServerPresentationItem: Equatable, Sendable {
  public let id: String
  public let label: String
  public let letters: String
  public let tone: String
  public let state: ServerLinkState

  public init(id: String, label: String, letters: String, tone: String, state: ServerLinkState) {
    self.id = id
    self.label = label
    self.letters = letters
    self.tone = tone
    self.state = state
  }

  private static let tones = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"]

  /// 규격 4.2절: 글자는 이름 첫 글자 대문자, 색은 원격 출처 문자열의 FNV-1a 해시로 8색 이름만 계산한다.
  /// 이름의 첫 글자(대문자)와 원격 출처 문자열의 FNV-1a 해시 기반 8색 계산(규격 4.2절).
  public static func from(record: ConsoleRecord, state: ServerLinkState) -> ServerPresentationItem {
    let trimmed = record.target.label.trimmingCharacters(in: .whitespacesAndNewlines)
    let scalars = Array(trimmed.unicodeScalars.prefix(64))
    var labelView = String.UnicodeScalarView()
    labelView.append(contentsOf: scalars)
    let cleanLabel = String(labelView)
    let letters: String
    if let first = scalars.first {
      letters = String(Character(first)).uppercased()
    } else {
      letters = ""
    }
    var hash: UInt32 = 0x811c9dc5
    for unit in record.target.origin.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x01000193
    }
    let tone = tones[Int(hash % UInt32(tones.count))]
    return ServerPresentationItem(
      id: record.id,
      label: cleanLabel.isEmpty ? record.target.label : cleanLabel,
      letters: letters,
      tone: tone,
      state: state
    )
  }

  var json: [String: Any] {
    [
      "id": id,
      "label": label,
      "letters": letters,
      "tone": tone,
      "state": state.rawValue,
    ]
  }
}

public struct MobileServersSnapshot: Equatable, Sendable {
  public static let maxFrameBytes = 65_536

  public let preferred: String?
  public let servers: [ServerPresentationItem]

  public init(preferred: String?, servers: [ServerPresentationItem]) {
    self.preferred = preferred
    self.servers = servers
  }

  /// 65,536 바이트(UTF-8 JSON) 상한 안에 들도록 맞춘 JSON 데이터.
  public func encoded() -> Data {
    var items = servers
    while true {
      let validPreferred = preferred.flatMap { id in items.contains(where: { $0.id == id }) ? id : nil }
      let object: [String: Any] = [
        "v": 1,
        "preferred": validPreferred.map { $0 as Any } ?? NSNull(),
        "servers": items.map(\.json),
      ]
      if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) {
        if data.count <= Self.maxFrameBytes || items.isEmpty {
          return data
        }
      } else {
        return Data("{\"preferred\":null,\"servers\":[],\"v\":1}".utf8)
      }
      items.removeLast()
    }
  }
}

public enum ServersBridge {
  public static let global = "__fleetMobileServers"
  public static let event = "fleet-mobile-servers"
  public static let callEvent = "fleet-mobile-call"
  public static let lifecycleEvent = "fleet-mobile-lifecycle"
  public static let linkResultEvent = "fleet-mobile-link-result"

  /// 문서 시작 스크립트와 실시간 갱신이 같은 스크립트를 쓴다(JSON 인코딩 후 JS 문자열 이중 인용).
  public static func script(_ snapshot: MobileServersSnapshot, gatewayOrigin: String) -> String {
    let json = String(data: snapshot.encoded(), encoding: .utf8) ?? "{\"preferred\":null,\"servers\":[],\"v\":1}"
    let literal = jsQuote(json)
    let origin = jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const v = JSON.parse(\(literal)); "
      + "const freeze = (o) => { if (o && typeof o === \"object\") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; }; freeze(v); "
      + "Object.defineProperty(window, \"\(global)\", { value: v, configurable: true, enumerable: false, writable: false }); "
      + "window.dispatchEvent(new CustomEvent(\"\(event)\", { detail: v })); })();"
  }

  /// 규격 4.3절: QR 촬영 완료/취소 시 `{request}`만 실어 보낸다(링크는 절대 싣지 않는다).
  public static func callEventScript(requestId: String, gatewayOrigin: String) -> String? {
    guard TargetStore.isValidId(requestId) else { return nil }
    let payload: [String: Any] = ["request": requestId]
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
          let json = String(data: data, encoding: .utf8) else { return nil }
    let literal = jsQuote(json)
    let origin = jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const d = Object.freeze(JSON.parse(\(literal))); "
      + "window.dispatchEvent(new CustomEvent(\"\(callEvent)\", { detail: d })); })();"
  }

  /// 규격 5.1절: 앱 복귀("resume") 또는 망 복구("online") 시 `fleet-mobile-lifecycle` 이벤트를 문서에 보낸다.
  public static func lifecycleEventScript(type: String, gatewayOrigin: String) -> String? {
    guard type == "resume" || type == "online" else { return nil }
    let payload: [String: Any] = ["type": type]
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
          let json = String(data: data, encoding: .utf8) else { return nil }
    let literal = jsQuote(json)
    let origin = jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const d = Object.freeze(JSON.parse(\(literal))); "
      + "window.dispatchEvent(new CustomEvent(\"\(lifecycleEvent)\", { detail: d })); })();"
  }

  /// 규격 4.3절 `add` 실패 사유의 닫힌 집합(10종). 표 밖의 코드는 `unreachable`로 정규화한다.
  public static let allowedAddReasons: Set<String> = [
    "pairing_target_invalid",
    "pin_mismatch",
    "unreachable",
    "remote_link_rejected",
    "host_mismatch",
    "paired_device_limit",
    "too_many_attempts",
    "busy",
    "remote_link_cookie_failed",
    "remote_target_persist_failed",
  ]

  public static func normalizeAddReason(_ reason: String) -> String {
    allowedAddReasons.contains(reason) ? reason : "unreachable"
  }

  /// 규격 4.2절: OS 딥링크 추가/재페어링 결과를 `fleet-mobile-link-result`로 문서에 알린다.
  /// 링크 원문·페어링 토큰·원격 출처는 절대 싣지 않으며 window.* 전역을 두지 않는다.
  public static func linkResultEventScript(_ event: OsLinkResultEvent, gatewayOrigin: String) -> String? {
    guard event.seq > 0 else { return nil }
    var payload: [String: Any] = [
      "v": 1,
      "seq": event.seq,
    ]
    switch event.result {
    case .ok(let id):
      guard TargetStore.isValidId(id) else { return nil }
      payload["ok"] = true
      payload["id"] = id
    case .failed(let reason, let retryAfterSeconds):
      guard !reason.isEmpty else { return nil }
      let normalized = normalizeAddReason(reason)
      payload["ok"] = false
      payload["reason"] = normalized
      if (normalized == "too_many_attempts" || normalized == "busy"),
         let retryAfterSeconds, retryAfterSeconds > 0 {
        payload["retryAfterSeconds"] = retryAfterSeconds
      }
    }
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
          let json = String(data: data, encoding: .utf8) else { return nil }
    let literal = jsQuote(json)
    let origin = jsQuote(gatewayOrigin)
    return "(() => { if (window.top !== window || location.origin !== \(origin)) return; "
      + "const d = Object.freeze(JSON.parse(\(literal))); "
      + "window.dispatchEvent(new CustomEvent(\"\(linkResultEvent)\", { detail: d })); })();"
  }

  private static func jsQuote(_ value: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
  }
}

/// 규격 4.2절 `fleet-mobile-link-result` 1건(일련번호 포함).
public struct OsLinkResultEvent: Equatable, Sendable {
  public let result: AppControlHandler.AddResult
  public let seq: Int

  public init(result: AppControlHandler.AddResult, seq: Int) {
    self.result = result
    self.seq = seq
  }
}

/// 규격 4.2절 `fleet-mobile-link-result` 발행·보관 상태기.
/// - 뷰 생애마다 `seq`를 1부터 단조 증가시킨다.
/// - 문서 `ready` 전에 끝난 결과는 끝난 순서대로 최대 4개까지 보관했다가 `ready` 직후 `seq` 순으로 모두 발행하고 비운다.
/// - 4개를 넘으면 가장 오래된 실패부터 버리고, 실패가 없으면 가장 오래된 항목을 버린다(성공이 실패에 덮이지 않게).
/// - 문서 재적재(웹 콘텐츠 프로세스 복구) 때는 보관분을 남기고 `ready`를 다시 기다린다.
/// - `ready` 이후 결과는 즉시 돌려준다.
/// - 뷰 분리/종료(`clear`) 시에만 보관분을 비우고 닫는다.
public final class OsLinkResultBuffer: @unchecked Sendable {
  public static let maxBuffered = 4

  private let lock = NSLock()
  private var nextSeq = 0
  private var documentReady = false
  private var closed = false
  private var pending: [OsLinkResultEvent] = []

  public init() {}

  public func submit(_ result: AppControlHandler.AddResult) -> OsLinkResultEvent? {
    lock.lock(); defer { lock.unlock() }
    if closed { return nil }
    nextSeq += 1
    let event = OsLinkResultEvent(result: result, seq: nextSeq)
    if documentReady {
      return event
    }
    pending.append(event)
    if pending.count > Self.maxBuffered {
      if let oldestFailureIndex = pending.firstIndex(where: {
        if case .failed = $0.result { return true }
        return false
      }) {
        pending.remove(at: oldestFailureIndex)
      } else {
        pending.removeFirst()
      }
    }
    return nil
  }

  /// 문서가 `ready`를 보낸 직후 호출한다. 보관 중이던 결과를 `seq` 순으로 모두 꺼내 비운다.
  public func markDocumentReady() -> [OsLinkResultEvent] {
    lock.lock(); defer { lock.unlock() }
    if closed { return [] }
    documentReady = true
    let out = pending
    pending.removeAll()
    return out
  }

  /// 문서 재적재/커밋 시 보관분은 남기고 `ready`를 다시 기다린다.
  public func markDocumentUnready() {
    lock.lock()
    documentReady = false
    lock.unlock()
  }

  /// 뷰 분리·종료 시에만 보관분을 비우고 닫는다.
  public func clear() {
    lock.lock()
    closed = true
    documentReady = false
    pending.removeAll()
    lock.unlock()
  }

  func pendingForTesting() -> [OsLinkResultEvent] {
    lock.lock(); defer { lock.unlock() }
    return pending
  }
}
