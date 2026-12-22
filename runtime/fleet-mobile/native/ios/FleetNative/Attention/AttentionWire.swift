import Foundation

/// Pure conversions at the session boundary. No socket, credentials, or transport of its own.
struct AttentionWire {
  let objectiveOwners: [String: String]
  let descriptions: [String: String]

  private struct Snapshot<Row: Decodable>: Decodable { let requests: [Row] }
  private struct Use: Decodable {
    let id: String
    let capability: String
    let objectiveId: String
    let tools: [String]
    let requestedBy: [String]
    let expiresAt: Int64
  }
  private struct Approval: Decodable {
    struct Payload: Decodable {
      let objectiveId: String?
      let tools: [String]?
      let requestedBy: [String]?
      let targetId: String?
      let proposerId: String?
      let text: String?
      let replaced: Bool?
    }
    let id: String
    let type: String
    let retention: String
    let status: String
    let expiresAt: Int64?
    let payload: Payload
  }

  // Resolve the owner from the current objective index, never from the selected conversation.
  private func computer(_ id: String, objective: String, tools: [String], actors: [String], end: Int64) -> AttentionRequest? {
    guard let owner = objectiveOwners[objective], !owner.isEmpty, !objective.isEmpty,
          !id.isEmpty, !tools.isEmpty, !actors.isEmpty, !tools.contains(""), !actors.contains("") else { return nil }
    return AttentionRequest(id: id, ownerId: owner,
                            payload: .computer(objectiveId: objective, tools: tools, requestedBy: actors, expiresAt: end))
  }

  func uses(_ data: Data) throws -> [AttentionRequest] {
    try JSONDecoder().decode(Snapshot<Use>.self, from: data).requests.compactMap { row in
      guard row.capability == "computer" else { return nil }
      return computer(row.id, objective: row.objectiveId, tools: row.tools, actors: row.requestedBy, end: row.expiresAt)
    }
  }

  func approvals(_ data: Data) throws -> [AttentionRequest] {
    try JSONDecoder().decode(Snapshot<Approval>.self, from: data).requests.compactMap { row in
      guard row.status == "pending", !row.id.isEmpty else { return nil }
      let p = row.payload
      switch (row.type, row.retention) {
      case ("computer.use", "memory"):
        guard let end = row.expiresAt, let objective = p.objectiveId,
              let tools = p.tools, let actors = p.requestedBy else { return nil }
        return computer(row.id, objective: objective, tools: tools, actors: actors, end: end)
      case ("commodore.description", "disk"):
        guard row.expiresAt == nil, let target = p.targetId, !target.isEmpty,
              let proposer = p.proposerId, !proposer.isEmpty, let after = p.text else { return nil }
        return AttentionRequest(id: row.id, ownerId: target, payload: .description(
          proposerId: proposer, before: descriptions[target], after: after, replaced: p.replaced ?? false))
      default: return nil
      }
    }
  }

  private struct OwnerView: Decodable {
    struct State: Decodable {
      struct Ask: Decodable {
        struct Settlement: Decodable {
          let outcome: String
          let at: Int64?
          let by: String?
          let answers: [AttentionAnswer]?
        }
        let at: Int64?
        let id: String
        let reason: String
        let objectiveId: String?
        let questions: [AttentionQuestion]
        let settled: Settlement?
      }
      let asks: [Ask]?
    }
    let commodoreId: String
    let state: State
  }

  enum Invalid: Error { case wrongOwner, invalidDecision }

  static func questions(_ data: Data, ownerId: String) throws -> [AttentionRequest] {
    let view = try JSONDecoder().decode(OwnerView.self, from: data)
    guard view.commodoreId == ownerId, !ownerId.isEmpty else { throw Invalid.wrongOwner }
    let history = view.state.asks ?? []
    return history.compactMap { ask in
      guard ask.settled == nil, !ask.id.isEmpty, !ask.questions.isEmpty else { return nil }
      var questions = ask.questions
      for index in questions.indices {
        questions[index].evidence = evidence(for: ask.questions[index], in: ask, history: history)
      }
      return AttentionRequest(id: ask.id, ownerId: ownerId, payload: .ask(reason: ask.reason, questions: questions),
                              questionObjectiveId: ask.objectiveId, askAt: ask.at)
    }
  }

  private typealias Ask = OwnerView.State.Ask

  private static func evidence(for question: AttentionQuestion, in ask: Ask, history: [Ask]) -> AttentionQuestion.Evidence? {
    guard let objective = ask.objectiveId, !objective.isEmpty, let at = ask.at, question.previousAskId != "",
          !question.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, question.uniqueOptions,
          ask.questions.filter({ $0.text == question.text }).count == 1 else { return nil }
    var latest: AttentionQuestion.Evidence?
    var cited: AttentionQuestion.Evidence?
    for old in history where old.id != ask.id && old.objectiveId == objective {
      guard let settled = old.settled, settled.by == "human", settled.outcome == "answered" else { continue }
      let matches = old.questions.filter { $0.text == question.text }
      guard let previous = matches.first else { continue }
      // A citation cannot override a conflicting, ambiguous or free-form answer.
      guard matches.count == 1, let created = old.at, let answered = settled.at, created <= answered, answered < at,
            old.questions.filter({ $0.id == previous.id }).count == 1,
            let answers = settled.answers?.filter({ $0.questionId == previous.id }), answers.count == 1,
            answers[0].text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            let ids = question.remap(from: previous, selected: answers[0].selectedOptionIds),
            latest == nil || latest?.selected == ids else { return nil }
      let source = AttentionQuestion.Evidence(selected: ids, at: answered, reason: old.reason)
      if old.id == question.previousAskId { cited = source }
      if latest.map({ $0.at < answered }) ?? true { latest = source }
    }
    return question.previousAskId == nil ? latest : cited
  }

  enum Submission {
    case approval(Data)
    case question(Data)
  }

  static func submission(for request: AttentionRequest, decision: AttentionDecision, now: Int64) throws -> Submission {
    guard request.accepts(decision, now: now) else { throw Invalid.invalidDecision }
    let value: String
    switch decision {
    case .approve: value = "approve"
    case .reject: value = "reject"
    case .always: value = "always"
    case .declined: value = "declined"
    case .answers(let answers):
      struct Body: Encodable { let commodoreId: String; let askId: String; let answers: [AttentionAnswer] }
      return .question(try JSONEncoder().encode(Body(commodoreId: request.ownerId, askId: request.id, answers: answers)))
    }
    return .approval(try JSONEncoder().encode(["id": request.id, "decision": value]))
  }
}
