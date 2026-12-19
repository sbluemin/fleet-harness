import Foundation

// Navigation and decisions are deliberately separate. Opening a row never answers it.
enum AttentionDestination: Hashable, Sendable {
  case commander(ownerId: String, objectiveId: String)
  case information(ownerId: String, objectiveId: String)
  case question(ownerId: String, askId: String)
  case approvals
  case entry(entryId: String, itemId: String, ownerId: String?)
}

extension AttentionDestination {
  /// The owner a destination names; `approvals` names none (Home's projection already filtered it by owner).
  var attentionOwnerId: String? {
    switch self {
    case .commander(let owner, _), .information(let owner, _), .question(let owner, _): return owner
    case .entry(_, _, let owner): return owner
    case .approvals: return nil
    }
  }
}

struct AttentionRow: Identifiable, Equatable, Sendable {
  let id: String
  let title: String
  let detail: String
  let expiresAt: Int64?
  let destination: AttentionDestination
  var kind: String?
  var approvalOwnerId: String?
  var isReview: Bool {
    if case .information = destination { return true }
    return false
  }
}

struct AttentionScope: Hashable, Sendable {
  let consoleId: String
  let accountKey: String
  let sessionKey: String
}

struct AttentionQuestion: Hashable, Decodable, Sendable {
  struct Option: Hashable, Decodable, Sendable {
    let id: String
    let label: String
    let description: String?
  }
  let id: String
  let header: String?
  let text: String
  let options: [Option]
  let multiSelect: Bool
}

struct AttentionAnswer: Equatable, Encodable, Sendable {
  let questionId: String
  let selectedOptionIds: [String]
  let text: String
}

enum AttentionDecision: Equatable, Sendable {
  case approve, reject, always, declined
  case answers([AttentionAnswer])
}

struct AttentionRequest: Hashable, Sendable {
  enum Kind: Hashable, Sendable { case computer, description, ask }
  enum Payload: Hashable, Sendable {
    case computer(objectiveId: String, tools: [String], requestedBy: [String], expiresAt: Int64)
    // nil means the prior description hasn't been loaded. An empty string is a known blank.
    case description(proposerId: String, before: String?, after: String, replaced: Bool)
    case ask(reason: String, questions: [AttentionQuestion])
  }
  let id: String
  let ownerId: String
  let payload: Payload
  var questionObjectiveId: String?

  var kind: Kind {
    switch payload {
    case .computer: return .computer
    case .description: return .description
    case .ask: return .ask
    }
  }

  func accepts(_ decision: AttentionDecision, now: Int64) -> Bool {
    guard !id.isEmpty, !ownerId.isEmpty else { return false }
    switch payload {
    case let .computer(objectiveId, tools, requestedBy, expiresAt):
      return !objectiveId.isEmpty && !tools.isEmpty && !requestedBy.isEmpty && expiresAt > now
        && (decision == .always || decision == .declined)
    case let .description(proposerId, before, _, _):
      return !proposerId.isEmpty && before != nil && (decision == .approve || decision == .reject)
    case let .ask(_, questions):
      guard case let .answers(answers) = decision, (1...4).contains(questions.count),
            answers.count == questions.count, Set(questions.map(\.id)).count == questions.count else { return false }
      return zip(questions, answers).allSatisfy { q, answer in
        let picked = Set(answer.selectedOptionIds)
        return q.id == answer.questionId && !q.id.isEmpty && answer.text.utf16.count <= 150
          && (q.multiSelect || picked.count <= 1) && picked.count <= 4
          && picked.count == answer.selectedOptionIds.count && picked.isSubset(of: q.options.map(\.id))
          && (!picked.isEmpty || !answer.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
  }
}

// Captured at render time. Even an A → B → A change must invalidate the first tap.
struct AttentionSelection: Hashable, Sendable {
  let scope: AttentionScope
  let request: AttentionRequest
  let revision: Int64
}
