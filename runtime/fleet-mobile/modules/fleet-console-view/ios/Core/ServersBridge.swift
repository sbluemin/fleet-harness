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
  /// 기존 ConsolePresentation.of 및 shell/palette.ts의 toneFor/monogramFor와 바이트 단위 동일.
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

  private static func jsQuote(_ value: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
  }
}
