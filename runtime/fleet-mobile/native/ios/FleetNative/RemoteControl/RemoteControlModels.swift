import Foundation

/// A browser step the agent handed to the person. Only the computer can answer it, so the phone shows it and
/// may only request a time extension on full connections. Tab URLs in the same frame are never read.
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
    Self.commodoreId(from: spaceId)
  }
  static let commodorePrefix = "commodore:"

  static func commodoreId(from spaceId: String) -> String? {
    guard spaceId.hasPrefix(commodorePrefix), spaceId.count > commodorePrefix.count else { return nil }
    return String(spaceId.dropFirst(commodorePrefix.count))
  }

  func isLive(at now: Int64) -> Bool { expiresAt.map { $0 > now } ?? true }
}

/// A view-only browser tab preview reported by `objective-use`. Tab `url` is intentionally never decoded or stored.
struct BrowserPreview: Hashable, Sendable, Identifiable {
  struct Key: Hashable, Sendable {
    let spaceId: String
    let participantId: String
    let tabId: String
  }

  let ownerId: String?
  let participantId: String
  let actorLabel: String?
  let spaceId: String
  let tabId: String
  let title: String?
  let action: String?
  let handoffExpiresAt: Int64?
  let handoffReason: String?

  var key: Key { Key(spaceId: spaceId, participantId: participantId, tabId: tabId) }
  var id: Key { key }
  var commodoreId: String? { BrowserHandoff.commodoreId(from: spaceId) }
}

/// Who holds the host's computer. `actor` is a participant id, never a name to show.
struct ComputerUse: Equatable, Sendable {
  /// Each entry is an active session that a full-access phone may stop individually.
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

  var isActive: Bool { !objectiveIds.isEmpty || !commodoreIds.isEmpty || !(operators ?? []).isEmpty }
}

/// Combined payload of `GET /api/v1/objective-use` and `WS objective-use:state`.
/// Missing optional fields (`computerOperators`, `browserPreviews`) degrade cleanly without affecting siblings.
struct ObjectiveUseSnapshot: Equatable, Sendable {
  var computerUse = ComputerUse()
  var browserPreviews: [BrowserPreview] = []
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

  static func objectiveUse(_ data: Data) -> ObjectiveUseSnapshot? {
    guard let root = (try? JSONSerialization.jsonObject(with: data)) as? Row else { return nil }
    var seenOperators = Set<String>()
    let operators = (root["computerOperators"] as? [Any])?.compactMap { item -> ComputerUse.Operator? in
      guard let row = item as? Row, let id = text(row["id"]), let actor = text(row["actor"]),
            seenOperators.insert(id).inserted else { return nil }
      return .init(id: id, objectiveId: text(row["objectiveId"]), commodoreId: text(row["commodoreId"]),
                   actor: actor, apps: texts(row["apps"]))
    }
    let computerUse = ComputerUse(
      objectiveIds: texts(root["computer"]),
      commodoreIds: texts(root["computerCommodores"]),
      actor: text(root["computerActor"]),
      operators: operators
    )
    var seenPreviews = Set<BrowserPreview.Key>()
    // Intentionally never reads `url` so a tab URL can never reach UI or logs.
    let browserPreviews = (root["browserPreviews"] as? [Any])?.compactMap { item -> BrowserPreview? in
      guard let row = item as? Row,
            let spaceId = text(row["spaceId"]),
            let participantId = text(row["participantId"]),
            let tabId = text(row["tabId"]) else { return nil }
      let key = BrowserPreview.Key(spaceId: spaceId, participantId: participantId, tabId: tabId)
      guard seenPreviews.insert(key).inserted else { return nil }
      return BrowserPreview(
        ownerId: text(row["ownerId"]),
        participantId: participantId,
        actorLabel: trimmedText(row["actorLabel"]),
        spaceId: spaceId,
        tabId: tabId,
        title: trimmedText(row["title"]),
        action: trimmedText(row["action"]),
        handoffExpiresAt: milliseconds(row["handoffExpiresAt"]),
        handoffReason: trimmedText(row["handoffReason"])
      )
    } ?? []
    return ObjectiveUseSnapshot(computerUse: computerUse, browserPreviews: browserPreviews)
  }

  static func computerUse(_ data: Data) -> ComputerUse? {
    objectiveUse(data)?.computerUse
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

  private static func trimmedText(_ value: Any?) -> String? {
    (value as? String).flatMap {
      let trimmed = $0.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    }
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
  struct Board: Equatable, Sendable {
    let id: String
    let commodoreId: String
    let title: String
    let roles: [String: String]
    var executionMode: String? = nil

    init(id: String, commodoreId: String, title: String, roles: [String: String], executionMode: String? = nil) {
      self.id = id
      self.commodoreId = commodoreId
      self.title = title
      self.roles = roles
      self.executionMode = executionMode
    }
  }

  struct NamedOperator: Equatable, Identifiable {
    let entry: ComputerUse.Operator
    let name: String?
    var id: String { entry.id }
  }

  private let commodores: [String: String]
  private let knownCommodoreIds: Set<String>
  private let boards: [String: Board]

  init(commodores: [CommodoreSummary], boards: [Board]) {
    self.knownCommodoreIds = Set(commodores.map(\.id))
    self.commodores = Dictionary(commodores.compactMap { owner in
      let name = owner.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
      return name.isEmpty || name == owner.id ? nil : (owner.id, name)
    }, uniquingKeysWith: { first, _ in first })
    self.boards = Dictionary(boards.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
  }

  func commodore(_ id: String?) -> String? { id.flatMap { commodores[$0] } }

  func executionMode(for objectiveId: String?) -> String? {
    objectiveId.flatMap { boards[$0]?.executionMode }
  }

  /// Resolves the objective ID associated with an active computer-use state when a single objective is active.
  func objectiveId(for use: ComputerUse, commodoreId: String? = nil) -> String? {
    let ops = operators(of: use, commodoreId: commodoreId)
    if let id = ops.first?.entry.objectiveId, !id.isEmpty { return id }
    return use.objectiveIds.first { commodoreId == nil || boards[$0]?.commodoreId == commodoreId }
  }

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
    let matchedOps = operators(of: use, commodoreId: commodoreId)
    let objectives = use.objectiveIds.filter { commodoreId == nil || boards[$0]?.commodoreId == commodoreId }
    let owners = use.commodoreIds.filter { commodoreId == nil || $0 == commodoreId }
    guard !objectives.isEmpty || !owners.isEmpty || !matchedOps.isEmpty else { return nil }
    let names = matchedOps.compactMap(\.name)
      + objectives.compactMap { user(actor: use.actor, objectiveId: $0, commodoreId: nil) }
      + owners.compactMap { commodore($0) }
    var seen = Set<String>()
    return names.filter { seen.insert($0).inserted }
  }

  func operators(of use: ComputerUse, commodoreId: String? = nil, fallbackCommodoreName: String? = nil) -> [NamedOperator] {
    guard let raw = use.operators, !raw.isEmpty else { return [] }
    let matched = raw.filter { op in
      guard let commodoreId else { return true }
      return op.commodoreId == commodoreId || op.objectiveId.flatMap { boards[$0]?.commodoreId } == commodoreId
    }
    let cleanFallback = fallbackCommodoreName.flatMap { isOpaqueIdentifier($0) ? nil : $0 }
    return matched.map { op in
      let resolved = user(actor: op.actor, objectiveId: op.objectiveId, commodoreId: op.commodoreId)
        ?? (commodoreId != nil ? cleanFallback : nil)
      return NamedOperator(entry: op, name: resolved)
    }
  }

  /// Strict match only: both `actor` and `objectiveId` must match the capture target, with no fallback.
  func matchingOperator(for target: ScreenShareTarget, in use: ComputerUse,
                        fallbackCommodoreName: String? = nil) -> NamedOperator? {
    let scoped = operators(of: use, commodoreId: target.commodoreId, fallbackCommodoreName: fallbackCommodoreName)
    return scoped.first { $0.entry.actor == target.actor && $0.entry.objectiveId == target.objectiveId }
  }

  /// Active operators for a Commodore that did not strictly pair with any of its screen-share cards.
  func unmatchedOperators(for targets: [ScreenShareTarget], in use: ComputerUse, commodoreId: String,
                          fallbackCommodoreName: String? = nil) -> [NamedOperator] {
    let scoped = operators(of: use, commodoreId: commodoreId, fallbackCommodoreName: fallbackCommodoreName)
    let matchedIds = Set(targets.compactMap {
      matchingOperator(for: $0, in: use, fallbackCommodoreName: fallbackCommodoreName)?.id
    })
    return scoped.filter { !matchedIds.contains($0.id) }
  }

  /// Display name for a browser preview: `actorLabel` (when non-empty and not an ID/UUID) → roster/objective lookup.
  func browserPreviewActor(for preview: BrowserPreview, fallbackCommodoreName: String? = nil) -> String? {
    let relatedIds = [preview.ownerId, preview.participantId, preview.spaceId, preview.commodoreId]
    if let label = preview.actorLabel, !isOpaqueIdentifier(label, matching: relatedIds) {
      return label
    }
    if let ownerId = preview.ownerId, let resolved = user(actor: preview.participantId, objectiveId: ownerId, commodoreId: preview.commodoreId) {
      return resolved
    }
    if let roleMatch = boards.values.first(where: { board in
      (preview.commodoreId == nil || board.commodoreId == preview.commodoreId) && board.roles[preview.participantId] != nil
    }), let role = roleMatch.roles[preview.participantId], !role.isEmpty {
      return roleMatch.title.isEmpty ? role : "\(role) · \(roleMatch.title)"
    }
    if let byOwner = commodore(preview.ownerId) ?? commodore(preview.participantId) ?? commodore(preview.commodoreId) {
      return byOwner
    }
    return fallbackCommodoreName.flatMap { isOpaqueIdentifier($0, matching: relatedIds) ? nil : $0 }
  }

  func isOpaqueIdentifier(_ value: String, matching relatedIds: [String?] = []) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return true }
    if UUID(uuidString: trimmed) != nil { return true }
    if relatedIds.contains(where: { $0 == trimmed }) { return true }
    if knownCommodoreIds.contains(trimmed) || boards[trimmed] != nil { return true }
    if trimmed.hasPrefix("commodore:") || trimmed.hasPrefix("objective:")
      || trimmed.hasPrefix("member:") || trimmed.hasPrefix("session:") {
      return true
    }
    if trimmed.range(of: #"\A[0-9a-fA-F]{16,}\z"#, options: .regularExpression) != nil {
      return true
    }
    return false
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
  var handoffExtend: String { isKorean ? "+2분 연장" : "+2m" }
  var handoffExtendFailed: String { isKorean ? "연장하지 못했어요" : "Couldn't extend" }
  var handoffExpired: String { isKorean ? "시간 만료" : "Expired" }

  var usingComputer: String { isKorean ? "컴퓨터 사용 중" : "Using computer" }
  func usingComputer(_ name: String?) -> String { name.map { "\($0) · \(usingComputer)" } ?? usingComputer }

  var stop: String { isKorean ? "중지" : "Stop" }
  var stopFailed: String { isKorean ? "멈추지 못했어요" : "Couldn't stop" }
  func stopButtonTitle(target: String?, multiple: Bool) -> String {
    if multiple, let target, !target.isEmpty {
      return "\(target) · \(stop)"
    }
    return stop
  }
  func stopAccessibilityLabel(target: String?) -> String {
    if let target, !target.isEmpty {
      return isKorean ? "\(target) 컴퓨터 사용 중지" : "Stop Computer Use for \(target)"
    }
    return isKorean ? "컴퓨터 사용 중지" : "Stop Computer Use"
  }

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

  var browserPreviewLabel: String { isKorean ? "브라우저 탭 미리보기" : "Browser tab preview" }
  var untitledTab: String { isKorean ? "제목 없는 탭" : "Untitled tab" }
  var browserPreviewLoading: String { isKorean ? "탭 화면을 불러오는 중…" : "Loading tab preview…" }
  var browserPreviewUnavailable: String { isKorean ? "미리보기를 불러올 수 없어요" : "Preview unavailable" }

  func browserActionLabel(_ action: String?) -> String {
    switch action {
    case "navigate":
      return isKorean ? "페이지 이동 중" : "Navigating"
    case "act", "computer":
      return isKorean ? "페이지 조작 중" : "Interacting with page"
    case "form_input":
      return isKorean ? "입력하는 중" : "Filling form"
    case "wait_for":
      return isKorean ? "기다리는 중" : "Waiting"
    case "observe", "read_page", "find", "get_page_text":
      return isKorean ? "페이지 읽는 중" : "Reading page"
    case "capture":
      return isKorean ? "화면 확인 중" : "Capturing screen"
    case "resize_window":
      return isKorean ? "화면 크기 조정 중" : "Resizing viewport"
    case "tabs_create", "tabs_select", "tabs_close", "tabs_context", "compare_tabs":
      return isKorean ? "탭 관리 중" : "Managing tabs"
    case "read_console_messages", "read_network_requests", "javascript_tool":
      return isKorean ? "페이지 확인 중" : "Inspecting page"
    case "browser_batch":
      return isKorean ? "연속 작업 중" : "Running actions"
    case "handoff":
      return isKorean ? "내 조치 필요" : "Needs your action"
    default:
      return isKorean ? "에이전트가 제어 중" : "Agent is in control"
    }
  }

  var enlarge: String { isKorean ? "크게 보기" : "Enlarge" }
  var close: String { isKorean ? "닫기" : "Close" }
}
