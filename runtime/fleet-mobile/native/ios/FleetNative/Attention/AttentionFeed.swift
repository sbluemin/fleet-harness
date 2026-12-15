import Foundation

/// Only a verified session wait belongs here. Board decisions and asks are distinct entries.
struct AttentionObjective: Sendable {
  enum Wait: Sendable { case commander, participant(String) }
  let id: String
  let ownerId: String
  let title: String
  let wait: Wait?

  var destination: AttentionDestination {
    if case let .participant(id) = wait {
      return .ledger(ownerId: ownerId, objectiveId: self.id, participantId: id)
    }
    return .commander(ownerId: ownerId, objectiveId: id)
  }
}

struct AttentionFeedEntry: Sendable {
  let entryId: String
  let itemId: String
  let title: String
  let detail: String
  let destination: AttentionDestination

  var ownerId: String? {
    switch destination {
    case .commander(let owner, _), .ledger(let owner, _, _), .information(let owner, _), .question(let owner, _): return owner
    case .entry(_, _, let owner): return owner
    case .approvals: return nil
    }
  }
}

struct AttentionFeed {
  let objectives: [AttentionObjective]
  let uses: [AttentionRequest]
  let approvals: [AttentionRequest]
  let entries: [AttentionFeedEntry]

  /// Pass an owner only on the sessions screen. Home and More share the entire result.
  func rows(ownerId: String? = nil, now: Int64, english: Bool) -> [AttentionRow] {
    var deadlines: [String: (owner: String, time: Int64)] = [:]
    for request in uses {
      guard case let .computer(id, _, _, end) = request.payload, end > now else { continue }
      if deadlines[id].map({ $0.time > end }) ?? true { deadlines[id] = (request.ownerId, end) }
    }
    var seen: Set<String> = []
    var urgent: [AttentionRow] = []
    var waiting: [AttentionRow] = []
    let computer = english ? "Computer use" : "컴퓨터 사용 요청"
    for item in objectives where ownerId == nil || item.ownerId == ownerId {
      let key = "op:\(item.id)"
      guard seen.insert(key).inserted else { continue }
      if let deadline = deadlines[item.id], deadline.owner == item.ownerId {
        urgent.append(AttentionRow(id: key, title: item.title, detail: computer, expiresAt: deadline.time, destination: item.destination))
      } else if item.wait != nil {
        waiting.append(AttentionRow(id: key, title: item.title, detail: english ? "Waiting for input" : "입력 대기", expiresAt: nil, destination: item.destination))
      }
    }
    var rows = urgent.sorted { ($0.expiresAt ?? 0) < ($1.expiresAt ?? 0) } + waiting
    // The same request can open its objective and the global panel. These are not duplicate routes.
    for request in approvals where ownerId == nil || ownerId == request.ownerId {
      let key = "approval:\(request.id)"
      let title: String
      let expiresAt: Int64?
      switch request.payload {
      case let .computer(_, _, _, end) where end > now:
        title = computer
        expiresAt = end
      case .description:
        title = english ? "Commodore description change" : "사령관 설명 변경"
        expiresAt = nil
      default: continue
      }
      guard seen.insert(key).inserted else { continue }
      rows.append(AttentionRow(id: key, title: title, detail: english ? "Review approvals" : "승인 목록 보기", expiresAt: expiresAt, destination: .approvals))
    }
    for entry in entries where ownerId == nil || entry.ownerId == ownerId {
      let key = "plugin:\(entry.entryId):\(entry.itemId)"
      guard seen.insert(key).inserted else { continue }
      rows.append(AttentionRow(id: key, title: entry.title, detail: entry.detail, expiresAt: nil, destination: entry.destination))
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

  mutating func dismiss(id: String) {
    if request?.id == id { request = nil }
  }
}
