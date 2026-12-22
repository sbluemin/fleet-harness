import Foundation

enum CommanderChatError: Error, Equatable {
  /// The session rests or has not been opened. Not a failure: its record stays readable and a message wakes it.
  case notActive
  /// The server answered and refused. Nothing was delivered.
  case rejected(code: String?)
  /// No answer came back, so it may or may not have arrived.
  case unconfirmed

  init(_ error: Error) {
    if let known = error as? CommanderChatError { self = known; return }
    switch error as? ConsoleClientError {
    case .invalidRequest: self = .rejected(code: nil)
    case .monitoringAccessDenied: self = .rejected(code: "monitoring_read_only")
    default: self = error is AttachmentValidationError ? .rejected(code: nil) : .unconfirmed
    }
  }
}

struct CommanderSendResult: Decodable, Sendable {
  struct Target: Decodable, Sendable { let targetId: String; let outcome: String }
  let humanId: String?
  let notified: Bool?
  let targets: [Target]?
}

struct CommanderStopResult: Decodable, Sendable {
  struct Target: Decodable, Sendable { let objectiveId: String; let outcome: String }
  let targets: [Target]?
}

struct AgentChatReply: Equatable, Sendable {
  enum Choice: Equatable, Sendable { case answers([String]), dismiss, approve, revise(String) }
  let askId: String
  let choice: Choice

  /// The outcome the server records for it (`ask-settled`).
  var outcome: String {
    switch choice {
    case .answers: return "answered"
    case .dismiss: return "dismissed"
    case .approve: return "approved"
    case .revise: return "revised"
    }
  }

  func encoded() throws -> Data {
    var body: [String: Any] = ["askId": askId]
    switch choice {
    case .answers(let values): body["answers"] = values
    case .dismiss: break
    case .approve: body["approve"] = true
    case .revise(let message): body["message"] = message
    }
    return try JSONSerialization.data(withJSONObject: body)
  }
}

extension ConsoleJSONResponse {
  var chatErrorCode: String? {
    struct Failure: Decodable { let error: String? }
    return (try? JSONDecoder().decode(Failure.self, from: body))?.error
  }

  func acceptedChatBody() throws -> Data {
    guard (200...299).contains(status) else {
      let code = chatErrorCode
      throw code == "chat_not_active" ? CommanderChatError.notActive : CommanderChatError.rejected(code: code)
    }
    return body
  }
}

/// Reduces one socket off the main actor. A reconnected socket replays the whole journal, so nothing is
/// shown until the replay ends and then it replaces the previous journal in one step.
private actor CommanderChatStream {
  private var journal: CommanderJournal
  private var replaying = true

  init(owner: String) {
    journal = CommanderJournal(owner: owner)
    journal.isLive = true
  }

  func consume(_ data: Data) throws -> CommanderJournal? {
    guard let row = try? JSONDecoder().decode(AgentChatJournalRow.self, from: data) else { return nil }
    if replaying, row.event.kind == "error", row.seq == 0 {
      throw row.event.code == "chat_not_active" || row.event.code == "session_not_found"
        ? CommanderChatError.notActive : CommanderChatError.rejected(code: row.event.code)
    }
    if row.event.kind == "snapshot-end" { replaying = false; return journal }
    if row.event.kind == "replay-start", row.seq > 1 { journal.markTruncated() }
    let before = journal
    journal.apply(row)
    return replaying || journal == before ? nil : journal
  }
}

extension ConsoleSessionHandle {
  nonisolated func commanderChatHistory(_ id: String) async throws -> CommanderJournal {
    guard let uuid = UUID(uuidString: id) else { throw ConsoleClientError.invalidRequest }
    let response = try await agentRead(.history(uuid))
    // No record yet, and a kind of session that keeps none, both read as an empty conversation.
    if response.status == 404 || response.status == 409 { return CommanderJournal(owner: id) }
    guard response.status == 200 else { throw ConsoleClientError.httpStatus(response.status) }
    guard let journal = CommanderJournal.history(response.body, owner: id) else { throw ConsoleClientError.invalidResponse }
    return journal
  }

  /// One connection. Returns or throws when it ends; the caller decides whether to open another.
  nonisolated func followCommanderChat(
    _ id: String, onJournal: @escaping @MainActor @Sendable (CommanderJournal) -> Void
  ) async throws {
    struct Ticket: Decodable { let ticket: String }
    let request = try JSONSerialization.data(withJSONObject: ["objectiveId": id, "channel": "chat"])
    let body = try await post(.agentTicket, body: request).acceptedChatBody()
    let ticket = try JSONDecoder().decode(Ticket.self, from: body).ticket
    let stream = CommanderChatStream(owner: id)
    try await receiveEvents(ticket: ticket, channel: .agentChat) { frame in
      guard case .text(let data) = frame, let journal = try await stream.consume(data) else { return }
      await onJournal(journal)
    }
  }

  func sendToCommander(objectiveId: String, memberId: String?, text: String, attachmentIds: [String],
                       plugins: [(id: String, label: String)], language: String, clientSendId: UUID) async throws -> CommanderSendResult {
    var body = Self.objectiveBody(objectiveId, text: text, plugins: plugins, language: language)
    body["memberId"] = memberId ?? NSNull()
    AttachmentPayload.applyingAttachmentIds(attachmentIds, to: &body)
    return try await chatWrite(.commanderMessage, body, clientSendId)
  }

  func broadcastToObjective(objectiveId: String, text: String, plugins: [(id: String, label: String)],
                            language: String, clientSendId: UUID) async throws -> CommanderSendResult {
    try await chatWrite(.conversationBroadcast,
                        Self.objectiveBody(objectiveId, text: text, plugins: plugins, language: language), clientSendId)
  }

  func sendToCommodore(_ commodoreId: String, about objectiveId: String, text: String, references: [ComposerReference],
                       attachmentIds: [String], language: String, clientSendId: UUID) async throws {
    var body: [String: Any] = ["commodoreId": commodoreId, "objectiveId": objectiveId, "text": text, "language": language]
    if !references.isEmpty { body["references"] = references.map(\.wire) }
    AttachmentPayload.applyingAttachmentIds(attachmentIds, to: &body)
    _ = try await post(.message, body: JSONSerialization.data(withJSONObject: body), clientSendId: clientSendId).acceptedChatBody()
  }

  func stopObjectiveTurns(_ objectiveId: String, language: String) async throws -> CommanderStopResult {
    let body = try JSONSerialization.data(withJSONObject: ["objectiveId": objectiveId, "language": language])
    let data = try await post(.commanderStop, body: body).acceptedChatBody()
    return (try? JSONDecoder().decode(CommanderStopResult.self, from: data)) ?? CommanderStopResult(targets: nil)
  }

  func stopAgentTurn(_ id: String) async throws {
    guard let uuid = UUID(uuidString: id) else { throw ConsoleClientError.invalidRequest }
    _ = try await agentWrite(.stop(uuid), body: Data("{}".utf8)).acceptedChatBody()
  }

  func answerAgentAsk(_ id: String, _ reply: AgentChatReply) async throws {
    guard let uuid = UUID(uuidString: id) else { throw ConsoleClientError.invalidRequest }
    _ = try await agentWrite(.answer(uuid), body: reply.encoded()).acceptedChatBody()
  }

  private static func objectiveBody(_ objectiveId: String, text: String, plugins: [(id: String, label: String)],
                                    language: String) -> [String: Any] {
    var body: [String: Any] = ["objectiveId": objectiveId, "text": text, "language": language]
    if !plugins.isEmpty {
      body["contextReferences"] = plugins.map { ["kind": "plugin", "id": $0.id, "label": String($0.label.prefix(200))] }
    }
    return body
  }

  private func chatWrite(_ route: ConsoleRoute, _ body: [String: Any], _ clientSendId: UUID) async throws -> CommanderSendResult {
    let data = try await post(route, body: JSONSerialization.data(withJSONObject: body), clientSendId: clientSendId).acceptedChatBody()
    // The message is delivered even if this receipt grows fields the app does not know.
    return (try? JSONDecoder().decode(CommanderSendResult.self, from: data)) ?? CommanderSendResult(humanId: nil, notified: nil, targets: nil)
  }
}
