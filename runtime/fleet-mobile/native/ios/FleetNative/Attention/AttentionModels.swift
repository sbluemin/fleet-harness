import Foundation
import Observation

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
  /// Set only on a browser handoff, which the approval panel shows but cannot answer.
  var handoffSpaceId: String?
  var objectiveId: String? = nil
  var objectiveExecutionMode: String? = nil
  var symbolName: String { handoffSpaceId == nil ? destination.symbolName : "globe" }
  var ownerId: String? { approvalOwnerId ?? destination.attentionOwnerId }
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
  var previousAskId: String?
  var evidence: Evidence?

  struct Evidence: Hashable, Sendable {
    let selected: [String]
    let at: Int64
    let reason: String
  }

  var uniqueOptions: Bool {
    let labels = options.map { $0.label.trimmingCharacters(in: .whitespacesAndNewlines) }
    return !labels.contains("") && Set(labels).count == options.count && Set(options.map(\.id)).count == options.count
  }

  func remap(from old: Self, selected: [String]) -> [String]? {
    guard header == old.header, multiSelect == old.multiSelect, options.count == old.options.count,
          old.uniqueOptions, !selected.isEmpty, selected.count <= (multiSelect ? 4 : 1),
          Set(selected).count == selected.count else { return nil }
    var ids: [String] = []
    for option in options {
      guard let match = old.options.first(where: { $0.label == option.label && $0.description == option.description })
      else { return nil }
      if selected.contains(match.id) { ids.append(option.id) }
    }
    return ids.count == selected.count ? ids : nil
  }
}

extension AttentionQuestion {
  private enum CodingKeys: CodingKey { case id, header, text, options, multiSelect, previousAskId }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    id = try values.decode(String.self, forKey: .id)
    header = try values.decodeIfPresent(String.self, forKey: .header)
    text = try values.decode(String.self, forKey: .text)
    options = try values.decode([Option].self, forKey: .options)
    multiSelect = try values.decode(Bool.self, forKey: .multiSelect)
    // Explicit null forbids reuse. Omission permits matching an uncited prior answer.
    previousAskId = values.contains(.previousAskId) ? (try values.decodeIfPresent(String.self, forKey: .previousAskId) ?? "") : nil
  }
}

@Observable
final class AttentionQuestionDraft {
  var selected: [String: [String]] = [:]
  var texts: [String: String] = [:]

  func canFill(_ question: AttentionQuestion) -> Bool {
    question.evidence != nil && selected[question.id] == nil && texts[question.id] == nil
  }

  func fill(_ questions: [AttentionQuestion]) {
    for question in questions where canFill(question) {
      selected[question.id] = question.evidence?.selected
    }
  }
}

struct AttentionAnswer: Equatable, Codable, Sendable {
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
  var askAt: Int64?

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

extension AttentionSelection {
  var rowId: String {
    request.kind == .ask ? "plugin:commodore:\(request.ownerId):\(request.id)" : "approval:\(request.id)"
  }

  var deadline: Int64? {
    if case let .computer(_, _, _, end) = request.payload { return end }
    return nil
  }
}
