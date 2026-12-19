import Foundation

/// A window can present a different route, never a different pending ledger for the same login.
struct AttentionPorts {
  let rows: [AttentionRow]
  let openList: () -> Void
  let openRow: (AttentionRow) -> Void
  let decide: (AttentionSelection, AttentionDecision) -> Void
}

struct AttentionProjection {
  private let items: [AttentionItemState]
  let owners: [String: CommodoreSummary]
  private let names: [String: String]
  private let boards: [String: MobileHomeActiveObjective]
  private let feed: AttentionFeed
  private let now: Int64
  private let english: Bool
  let selections: [AttentionSelection]
  let questions: [AttentionSelection]
  var uses: [AttentionRequest] { feed.uses }
  var rows: [AttentionRow] { feed.rows(now: now, english: english) }
  func rows(for ownerId: String) -> [AttentionRow] { feed.rows(ownerId: ownerId, now: now, english: english) }

  init(items: [AttentionItemState], objectives: [MobileHomeActiveObjective], commodores: [CommodoreSummary],
       now: Int64, english: Bool) {
    self.now = now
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
    let asks = current.filter { $0.request.kind == .ask }
    let pending = current.filter { $0.request.kind != .ask }
    selections = pending
    questions = asks
    let uses = pending.map(\.request).filter { $0.kind == .computer }
    let routes: [AttentionObjective] = objectives.compactMap { board in
      guard owners[board.commodoreId] != nil, boardIndex[board.id] != nil else { return nil }
      let wait: AttentionObjective.Wait? = board.waitingParticipant.map {
        $0 == board.id ? .commander : .participant($0)
      }
      return AttentionObjective(id: board.id, ownerId: board.commodoreId, title: board.title, wait: wait)
    }
    var entries = objectives.compactMap { board -> AttentionFeedEntry? in
      guard board.needsReview, owners[board.commodoreId] != nil, boardIndex[board.id] != nil else { return nil }
      let review = board.review ?? ObjectiveReview(kind: .review, reason: nil)
      return AttentionFeedEntry(entryId: "objectives", itemId: board.id, title: board.title,
        detail: review.summary(ko: !english),
        destination: .information(ownerId: board.commodoreId, objectiveId: board.id), kind: review.title(ko: !english))
    }
    entries += asks.map { selection in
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
    feed = AttentionFeed(objectives: routes, uses: uses, approvals: pending.map(\.request), entries: entries)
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
      result.requesterNames = boards[id]?.memberRoles ?? [:]
      result.requesterNames[id] = english ? "Commander" : "지휘관"
    case let .description(proposer, _, _, _): result.proposerName = names[proposer]
    case .ask: result.objectiveTitle = titleFor(r)
    }
    return result
  }
}
