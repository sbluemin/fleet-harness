import Foundation

/// Only a verified session wait belongs here. Board decisions and asks are distinct entries.
struct AttentionObjective: Sendable {
  enum Wait: Sendable { case commander, participant(String) }
  let id: String
  let ownerId: String
  let title: String
  let wait: Wait?
  var executionMode: String? = nil

  var destination: AttentionDestination {
    return .commander(ownerId: ownerId, objectiveId: id)
  }
}

struct AttentionFeedEntry: Sendable {
  let entryId: String
  let itemId: String
  let title: String
  let detail: String
  let destination: AttentionDestination
  var kind: String?
  var objectiveId: String? = nil
  var objectiveExecutionMode: String? = nil

  var ownerId: String? { destination.attentionOwnerId }
}

struct AttentionFeed {
  let objectives: [AttentionObjective]
  let uses: [AttentionRequest]
  let approvals: [AttentionRequest]
  let entries: [AttentionFeedEntry]
  var handoffs: [BrowserHandoff] = []
  var names = RemoteControlNames(commodores: [], boards: [])

  /// Pass an owner only on the sessions screen. Home and More share the entire result.
  func rows(ownerId: String? = nil, now: Int64, english: Bool) -> [AttentionRow] {
    let computer = AttentionStrings(isKorean: !english).computerTitle
    let review = english ? "Review approvals" : "승인 목록 보기"
    var seen: Set<String> = []
    var urgent: [AttentionRow] = []
    var objectivesWithComputerRequests: Set<String> = []
    let byId = Dictionary(objectives.lazy.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

    // Either snapshot can arrive first. Each request opens the panel, even if its session also waits.
    for request in approvals + uses where ownerId == nil || request.ownerId == ownerId {
      guard case let .computer(id, _, _, end) = request.payload, end > now else { continue }
      let key = "approval:\(request.id)"
      guard seen.insert(key).inserted else { continue }
      var title: String?
      var mode: String?
      if let objective = byId[id], objective.ownerId == request.ownerId {
        objectivesWithComputerRequests.insert(id)
        if !objective.title.isEmpty { title = objective.title }
        mode = objective.executionMode
      }
      urgent.append(AttentionRow(id: key, title: title ?? computer, detail: title == nil ? review : computer,
        expiresAt: end, destination: .approvals, approvalOwnerId: request.ownerId,
        objectiveId: title != nil ? id : nil, objectiveExecutionMode: mode))
    }
    let strings = RemoteControlStrings(isKorean: !english)
    for handoff in handoffs where handoff.isLive(at: now) && (ownerId == nil || handoff.commodoreId == ownerId) {
      let key = "browser:\(handoff.spaceId)"
      guard seen.insert(key).inserted else { continue }
      urgent.append(AttentionRow(id: key, title: handoff.reason, detail: names.source(of: handoff) ?? strings.handoffOnComputer,
        expiresAt: handoff.expiresAt, destination: .approvals, kind: strings.handoffTitle,
        approvalOwnerId: handoff.commodoreId, handoffSpaceId: handoff.spaceId))
    }
    // The least time left comes first; a handoff without a limit follows every timed one.
    var rows = urgent.sorted { ($0.expiresAt ?? .max) < ($1.expiresAt ?? .max) }
    for request in approvals where ownerId == nil || request.ownerId == ownerId {
      guard case .description = request.payload else { continue }
      let key = "approval:\(request.id)"
      guard seen.insert(key).inserted else { continue }
      rows.append(AttentionRow(id: key, title: english ? "Commodore description change" : "사령관 설명 변경",
        detail: review, expiresAt: nil, destination: .approvals, approvalOwnerId: request.ownerId))
    }
    for entry in entries where ownerId == nil || entry.ownerId == ownerId {
      let key = "plugin:\(entry.entryId):\(entry.itemId)"
      guard seen.insert(key).inserted else { continue }
      rows.append(AttentionRow(id: key, title: entry.title, detail: entry.detail, expiresAt: nil,
        destination: entry.destination, kind: entry.kind,
        objectiveId: entry.objectiveId, objectiveExecutionMode: entry.objectiveExecutionMode))
    }
    for item in objectives where ownerId == nil || item.ownerId == ownerId {
      let key = "op:\(item.id)"
      guard item.wait != nil, !objectivesWithComputerRequests.contains(item.id), seen.insert(key).inserted else { continue }
      rows.append(AttentionRow(id: key, title: item.title, detail: english ? "Waiting for input" : "입력 대기",
        expiresAt: nil, destination: item.destination,
        objectiveId: item.id, objectiveExecutionMode: item.executionMode))
    }
    return rows
  }
}

/// Per-window presentation only. Dismissal and timeout never mutate the shared pending set.
struct AttentionBannerState {
  private var previous: Set<String>?
  private(set) var request: AttentionRequest?
  private(set) var hideAt: Int64 = 0

  mutating func update(_ uses: [AttentionRequest], viewing: String?, now: Int64) {
    let old = previous
    previous = Set(uses.map(\.id))
    guard let old else { return }
    let eligible = uses.filter {
      guard case let .computer(objective, _, _, end) = $0.payload else { return false }
      return objective != viewing && end > now
    }
    if let latest = eligible.last(where: { !old.contains($0.id) }) {
      request = latest
      hideAt = now + 6_000
    } else {
      request = now < hideAt ? eligible.first(where: { $0.id == request?.id }) : nil
    }
  }

  func visibleRequest(handoffVisible: Bool, now: Int64) -> AttentionRequest? {
    !handoffVisible && now < hideAt ? request : nil
  }

  mutating func dismiss(id: String) {
    if request?.id == id { request = nil }
  }
}
