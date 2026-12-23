import Foundation

/// A window can present a different route, never a different pending ledger for the same login.
struct AttentionPorts {
  let rows: [AttentionRow]
  let openList: () -> Void
  let openRow: (AttentionRow) -> Void
  let decide: (AttentionSelection, AttentionDecision) -> Void
}

final class AttentionProjection {
  private let english: Bool
  private let items: [AttentionItemState]
  let owners: [String: CommodoreSummary]
  private let names: [String: String]
  private let boards: [String: MobileHomeActiveObjective]
  let selections: [AttentionSelection]
  let questions: [AttentionSelection]
  let uses: [AttentionRequest]
  /// Browser steps still waiting for the person, least time left first.
  let handoffs: [BrowserHandoff]
  let remoteNames: RemoteControlNames
  let rows: [AttentionRow]
  let counts: AttentionCountsSnapshot
  let nextExpiry: Int64?
  let refreshAt: Int64
  private let rowsByOwner: [String: [AttentionRow]]
  private let decisions: [String: AttentionSelection]

  func rows(for ownerId: String) -> [AttentionRow] { rowsByOwner[ownerId] ?? [] }
  func decision(for row: AttentionRow) -> AttentionSelection? { decisions[row.id] }
  func handoff(for row: AttentionRow) -> BrowserHandoff? {
    row.handoffSpaceId.flatMap { id in handoffs.first { $0.spaceId == id } }
  }

  init(items: [AttentionItemState], objectives: [MobileHomeActiveObjective], commodores: [CommodoreSummary],
       handoffs: [BrowserHandoff] = [], now: Int64, english: Bool) {
    let date = Date(timeIntervalSince1970: Double(now) / 1000)
    let today = MobileHomeActiveObjective.dayKey(date)
    self.english = english
    self.items = items
    let owners = Dictionary(grouping: commodores, by: \.commodoreId).compactMapValues { group in
      group.count == 1 ? group.first : nil
    }
    self.owners = owners
    let labels: [String: String] = owners.compactMapValues { owner in
      let text = owner.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
      return text.isEmpty || text == owner.id || UUID(uuidString: text) != nil ? nil : text
    }
    names = labels
    let boardIndex = Dictionary(grouping: objectives, by: \.id).compactMapValues { group in
      group.count == 1 ? group.first : nil
    }
    boards = boardIndex
    let current = items.map(\.selection).filter { selection in
      let r = selection.request
      guard owners[r.ownerId] != nil else { return false }
      if case let .computer(id, _, _, end) = r.payload {
        return end > now && boardIndex[id]?.commodoreId == r.ownerId
      }
      return true
    }
    let asks = current.filter { $0.request.kind == .ask }.sorted {
      let left = $0.request, right = $1.request
      if (left.askAt ?? 0) != (right.askAt ?? 0) { return (left.askAt ?? 0) < (right.askAt ?? 0) }
      return left.id < right.id
    }
    let pending = current.filter { $0.request.kind != .ask }
    selections = pending.sorted { ($0.deadline ?? .max) < ($1.deadline ?? .max) }
    questions = asks
    uses = pending.map(\.request).filter { $0.kind == .computer }
    let routes: [AttentionObjective] = objectives.compactMap { board in
      guard owners[board.commodoreId] != nil, boardIndex[board.id] != nil else { return nil }
      let wait: AttentionObjective.Wait? = board.waitingParticipant.map {
        $0 == board.id ? .commander : .participant($0)
      }
      return AttentionObjective(
        id: board.id,
        ownerId: board.commodoreId,
        title: board.title,
        wait: wait,
        executionMode: board.executionMode
      )
    }
    let reviews = routes.compactMap { boardIndex[$0.id] }.filter { $0.needsReview || $0.hasPersonHold }
      .sorted { $0.precedesInReview($1, today: today) }
    let reviewEntries = reviews.map { board -> AttentionFeedEntry in
      let review = board.review ?? ObjectiveReview(kind: .review, reason: nil)
      return AttentionFeedEntry(entryId: "objectives", itemId: board.id, title: board.title,
        detail: review.summary(ko: !english),
        destination: .information(ownerId: board.commodoreId, objectiveId: board.id),
        kind: review.title(ko: !english),
        objectiveId: board.id, objectiveExecutionMode: board.executionMode)
    }
    let askEntries = asks.map { selection in
      let r = selection.request
      let summary: String
      if case let .ask(reason, questions) = r.payload {
        summary = questions.first?.text ?? reason
      } else {
        summary = ""
      }
      return AttentionFeedEntry(entryId: "commodore", itemId: r.ownerId + ":" + r.id,
        title: labels[r.ownerId] ?? (english ? "Commodore" : "사령관"),
        detail: summary,
        destination: .question(ownerId: r.ownerId, askId: r.id), kind: english ? "Answer question" : "질문 답변")
    }
    let liveHandoffs = handoffs.filter { $0.isLive(at: now) }
      .sorted { ($0.expiresAt ?? .max, $0.requestedAt ?? 0) < ($1.expiresAt ?? .max, $1.requestedAt ?? 0) }
    self.handoffs = liveHandoffs
    let remoteNames = RemoteControlNames(commodores: commodores, boards: objectives.map(\.remoteControlBoard))
    self.remoteNames = remoteNames
    let feed = AttentionFeed(objectives: routes, uses: uses, approvals: pending.map(\.request),
      entries: askEntries + reviewEntries, handoffs: liveHandoffs, names: remoteNames)
    rows = feed.rows(now: now, english: english)
    nextExpiry = rows.first?.expiresAt
    let midnight = Calendar.current.dateInterval(of: .day, for: date).map { Int64($0.end.timeIntervalSince1970 * 1000) }
    refreshAt = min(midnight ?? .max, nextExpiry ?? .max)
    decisions = Dictionary(current.map { ($0.rowId, $0) }, uniquingKeysWith: { first, _ in first })
    rowsByOwner = Dictionary(grouping: rows, by: { $0.ownerId ?? "" })
    let triage = routes.reduce(into: 0) { count, route in
      if let board = boardIndex[route.id], board.needsReview || board.hasPersonHold || board.overdue(on: today) { count += 1 }
    }
    counts = AttentionCountsSnapshot(total: rows.count, flowAttention: triage + asks.count,
      approvalsOnly: pending.count + liveHandoffs.count, byOwnerId: rowsByOwner.mapValues(\.count),
      hasUrgent: nextExpiry != nil)
  }

  func titleFor(_ request: AttentionRequest) -> String? {
    let id: String
    switch request.payload {
    case let .computer(objectiveId, _, _, _): id = objectiveId
    case .ask:
      guard let objectiveId = request.questionObjectiveId else { return nil }
      id = objectiveId
    case .description: return nil
    }
    guard let board = boards[id], board.commodoreId == request.ownerId else { return nil }
    return board.title
  }

  func cardState(_ selection: AttentionSelection) -> AttentionCardState {
    guard let item = items.first(where: { $0.selection == selection }),
          selections.contains(selection) || questions.contains(selection) else { return .init(isReadOnly: true) }
    let r = selection.request
    var result = AttentionCardState(isSubmitting: item.phase == .submitting, isReadOnly: !item.canSubmit,
                                    targetName: names[r.ownerId])
    switch r.payload {
    case let .computer(id, _, _, _):
      result.objectiveTitle = titleFor(r)
      result.objectiveId = id
      result.objectiveExecutionMode = boards[id]?.executionMode
      result.requesterNames = boards[id]?.memberRoles ?? [:]
      result.requesterNames[id] = english ? "Commander" : "지휘관"
    case let .description(proposer, _, _, _): result.proposerName = names[proposer]
    case .ask:
      result.objectiveTitle = titleFor(r)
      result.objectiveId = r.questionObjectiveId
      result.objectiveExecutionMode = r.questionObjectiveId.flatMap { boards[$0]?.executionMode }
    }
    return result
  }
}

struct AttentionCountsSnapshot: Equatable, Sendable {
  var total = 0
  var flowAttention = 0
  var approvalsOnly = 0
  var byOwnerId: [String: Int] = [:]
  var hasUrgent = false

  func moreTab(summaryVisible: Bool) -> Int { summaryVisible ? 0 : total }

  func avatarState(for owner: CommodoreSummary) -> String {
    if owner.run.phase == "error" || owner.run.phase == "retrying" { return "error" }
    if byOwnerId[owner.id, default: 0] > 0 { return "decision" }
    return owner.run.phase == "turn" ? "running" : "idle"
  }
}

/// Home, More and the drawer share a projection until a source changes or a deadline passes.
@MainActor
final class AttentionProjectionCache {
  private struct Input: Equatable {
    let items: [AttentionItemState]
    let objectives: [MobileHomeActiveObjective]
    let owners: [CommodoreSummary]
    let handoffs: [BrowserHandoff]
    let english: Bool
  }
  private var cached: (input: Input, projection: AttentionProjection, start: Int64, end: Int64)?

  func projection(items: [AttentionItemState], objectives: [MobileHomeActiveObjective],
                  commodores: [CommodoreSummary], handoffs: [BrowserHandoff] = [],
                  now: Int64, english: Bool) -> AttentionProjection {
    let input = Input(items: items, objectives: objectives, owners: commodores, handoffs: handoffs, english: english)
    if let cached, now >= cached.start, now < cached.end, cached.input == input { return cached.projection }
    let value = AttentionProjection(items: items, objectives: objectives, commodores: commodores,
                                    handoffs: handoffs, now: now, english: english)
    cached = (input, value, now, value.refreshAt)
    return value
  }
}
