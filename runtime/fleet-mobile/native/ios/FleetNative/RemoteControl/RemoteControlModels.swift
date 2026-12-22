import Foundation

/// A browser step the agent handed to the person. Only the computer can answer it, so the phone shows it and
/// lets it expire. Tab URLs in the same frame are never read.
struct BrowserHandoff: Hashable, Sendable, Identifiable {
  let spaceId: String
  let spaceLabel: String
  let reason: String
  var expiresAt: Int64?
  var requestedAt: Int64?
  var tabTitle: String?
  var actor: String?

  var id: String { spaceId }
  /// Nil for the default space, which belongs to no Commodore.
  var commodoreId: String? {
    guard spaceId.hasPrefix(Self.commodorePrefix), spaceId.count > Self.commodorePrefix.count else { return nil }
    return String(spaceId.dropFirst(Self.commodorePrefix.count))
  }
  private static let commodorePrefix = "commodore:"

  func isLive(at now: Int64) -> Bool { expiresAt.map { $0 > now } ?? true }
}

/// Who holds the host's computer. `actor` is a participant id, never a name to show.
struct ComputerUse: Equatable, Sendable {
  /// Absent for remote devices today. Each one is a session that a stop action could name.
  struct Operator: Equatable, Sendable, Identifiable {
    let id: String
    let objectiveId: String?
    let commodoreId: String?
    let actor: String
    let apps: [String]
  }

  var objectiveIds: [String] = []
  var commodoreIds: [String] = []
  var actor: String?
  var operators: [Operator]?

  var isActive: Bool { !objectiveIds.isEmpty || !commodoreIds.isEmpty }
}

/// One host window that a session operates. The id names the capture, not the session.
struct ScreenShareTarget: Hashable, Sendable, Identifiable {
  let id: String
  let objectiveId: String?
  let commodoreId: String?
  let actor: String
  var minimized = false
}

struct ScreenShareState: Equatable, Sendable {
  var targets: [ScreenShareTarget] = []
  /// False while the host keeps remote previews off.
  var sending = false

  func targets(for commodoreId: String) -> [ScreenShareTarget] {
    targets.filter { $0.commodoreId == commodoreId }
  }
}

/// Reads the same fields as the Console. A malformed row is skipped; a malformed frame is nil and changes nothing.
enum RemoteControlWire {
  private typealias Row = [String: Any]

  static func handoffs(_ data: Data) -> [BrowserHandoff]? {
    (try? JSONSerialization.jsonObject(with: data)).flatMap(handoffs(object:))
  }

  static func handoffs(object: Any) -> [BrowserHandoff]? {
    guard let root = object as? Row, (root["browserId"] as? String ?? "global") == "global" else { return nil }
    let tabs = root["tabs"] as? [Any] ?? []
    var seen = Set<String>()
    return (root["spaces"] as? [Any] ?? []).compactMap { item in
      guard let space = item as? Row, let id = text(space["id"]), space["control"] as? String == "user",
            let attention = space["attention"] as? Row, let reason = text(attention["reason"]),
            seen.insert(id).inserted else { return nil }
      let tabId = text(attention["tabId"])
      let title = text(attention["tabTitle"]) ?? tabId.flatMap { id in
        tabs.lazy.compactMap { $0 as? Row }.first { $0["id"] as? String == id }.flatMap { text($0["title"]) }
      }
      return BrowserHandoff(spaceId: id, spaceLabel: text(space["label"]) ?? "", reason: reason,
        expiresAt: milliseconds(attention["expiresAt"]), requestedAt: milliseconds(attention["requestedAt"]),
        tabTitle: title, actor: text(attention["actor"]))
    }
  }

  static func computerUse(_ data: Data) -> ComputerUse? {
    guard let root = (try? JSONSerialization.jsonObject(with: data)) as? Row else { return nil }
    let operators = (root["computerOperators"] as? [Any])?.compactMap { item -> ComputerUse.Operator? in
      guard let row = item as? Row, let id = text(row["id"]), let actor = text(row["actor"]) else { return nil }
      return .init(id: id, objectiveId: text(row["objectiveId"]), commodoreId: text(row["commodoreId"]),
                   actor: actor, apps: texts(row["apps"]))
    }
    return ComputerUse(objectiveIds: texts(root["computer"]), commodoreIds: texts(root["computerCommodores"]),
                       actor: text(root["computerActor"]), operators: operators)
  }

  static func screenShare(_ data: Data) -> ScreenShareState? {
    (try? JSONSerialization.jsonObject(with: data)).flatMap(screenShare(object:))
  }

  static func screenShare(object: Any) -> ScreenShareState? {
    guard let root = object as? Row else { return nil }
    // `target` is the single-window form of an older server.
    let rows = root["targets"] as? [Any] ?? root["target"].map { [$0] } ?? []
    var seen = Set<String>()
    let targets = rows.compactMap { item -> ScreenShareTarget? in
      guard let row = item as? Row, let id = text(row["id"]), let actor = row["actor"] as? String,
            seen.insert(id).inserted else { return nil }
      return ScreenShareTarget(id: id, objectiveId: text(row["objectiveId"]), commodoreId: text(row["commodoreId"]),
                               actor: actor, minimized: row["minimized"] as? Bool == true)
    }
    return ScreenShareState(targets: targets, sending: root["sending"] as? Bool == true)
  }

  private static func text(_ value: Any?) -> String? {
    (value as? String).flatMap { $0.isEmpty ? nil : $0 }
  }

  private static func texts(_ value: Any?) -> [String] {
    (value as? [Any] ?? []).compactMap(text)
  }

  private static func milliseconds(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    return Int64(exactly: number.doubleValue.rounded(.down))
  }
}

/// Turns the ids in a frame into names. An id that nothing resolves is left out rather than shown.
struct RemoteControlNames {
  struct Board {
    let id: String
    let commodoreId: String
    let title: String
    let roles: [String: String]
  }

  private let commodores: [String: String]
  private let boards: [String: Board]

  init(commodores: [CommodoreSummary], boards: [Board]) {
    self.commodores = Dictionary(commodores.compactMap { owner in
      let name = owner.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
      return name.isEmpty || name == owner.id ? nil : (owner.id, name)
    }, uniquingKeysWith: { first, _ in first })
    self.boards = Dictionary(boards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  func commodore(_ id: String?) -> String? { id.flatMap { commodores[$0] } }

  /// The member who operates, else the objective, else the Commodore that owns it.
  func user(actor: String?, objectiveId: String?, commodoreId: String?) -> String? {
    let board = objectiveId.flatMap { boards[$0] }
    let title = board.flatMap { $0.title.isEmpty ? nil : $0.title }
    if let actor, let role = board?.roles[actor], !role.isEmpty {
      return title.map { "\(role) · \($0)" } ?? role
    }
    return title ?? commodore(actor) ?? commodore(commodoreId ?? board?.commodoreId)
  }

  /// Everyone using the computer, or only what belongs to one Commodore. Nil means nobody is; an empty list
  /// means somebody is, but this device cannot name them.
  func users(of use: ComputerUse, commodoreId: String? = nil) -> [String]? {
    let objectives = use.objectiveIds.filter { commodoreId == nil || boards[$0]?.commodoreId == commodoreId }
    let owners = use.commodoreIds.filter { commodoreId == nil || $0 == commodoreId }
    guard !objectives.isEmpty || !owners.isEmpty else { return nil }
    let names = objectives.compactMap { user(actor: use.actor, objectiveId: $0, commodoreId: nil) }
      + owners.compactMap { commodore($0) }
    var seen = Set<String>()
    return names.filter { seen.insert($0).inserted }
  }

  /// "Commodore or requester · tab", as the Console's card names it.
  func source(of handoff: BrowserHandoff) -> String? {
    let who = handoff.actor ?? (handoff.spaceLabel.isEmpty ? commodore(handoff.commodoreId) : handoff.spaceLabel)
    let parts = [who, handoff.tabTitle].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

struct RemoteControlStrings {
  var isKorean = FleetAppLanguage.isKorean

  var handoffTitle: String { isKorean ? "브라우저 조치 필요" : "Browser action needed" }
  var handoffOnComputer: String { isKorean ? "컴퓨터에서 처리해 주세요" : "Handle on your computer" }
  var usingComputer: String { isKorean ? "컴퓨터 사용 중" : "Using computer" }
  func usingComputer(_ name: String?) -> String { name.map { "\($0) · \(usingComputer)" } ?? usingComputer }

  var previewLabel: String { isKorean ? "호스트에서 고른 창 미리보기" : "Preview of the selected window on the host" }
  var previewWaiting: String { isKorean ? "화면을 기다리는 중이에요." : "Waiting for the screen." }
  var previewLive: String { isKorean ? "실시간 화면" : "Live screen" }
  var previewOff: String {
    isKorean ? "호스트 설정에서 원격 미리보기가 꺼져 있어요." : "Remote preview is off in the host settings."
  }
  var previewMinimized: String {
    isKorean ? "창이 최소화되어 있어요. 창을 복원하면 미리보기가 다시 보여요."
      : "The window is minimized. Restore it to resume the preview."
  }
  func previewStale(_ seconds: Int) -> String {
    isKorean ? "\(seconds)초 동안 새 미리보기를 받지 못했어요." : "No new preview in the last \(seconds) seconds."
  }
  var enlarge: String { isKorean ? "크게 보기" : "Enlarge" }
  var close: String { isKorean ? "닫기" : "Close" }
}
