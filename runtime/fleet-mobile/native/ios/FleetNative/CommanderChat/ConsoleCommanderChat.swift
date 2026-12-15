import Foundation

// Agent reads require the same full-access login and Origin check as writes. The only
// variable path component is a parsed session ID, never a title or a server-supplied URL.
enum AgentReadRoute: Sendable {
  case sessions
  case history(UUID)

  var path: String {
    switch self {
    case .sessions: return "/api/v1/agent/sessions"
    case .history(let id): return "/api/v1/agent/sessions/\(id.uuidString.lowercased())/chat-history"
    }
  }
}

private struct SessionList: Decodable { let sessions: [CommanderChatAgentSessionInfo] }
private struct ChatTicket: Decodable { let ticket: String }

extension ConsoleSessionHandle: CommanderChatSession {
  nonisolated func getSessions() async throws -> [CommanderChatAgentSessionInfo] {
    let data = try await agentRead(.sessions).checkedChatData()
    return try JSONDecoder().decode(SessionList.self, from: data).sessions
  }

  nonisolated func history(sessionId: String) async throws -> CommanderChatHistoryResponse {
    guard let id = UUID(uuidString: sessionId) else { throw ConsoleClientError.invalidRequest }
    let data = try await agentRead(.history(id)).checkedChatData()
    return try JSONDecoder().decode(CommanderChatHistoryResponse.self, from: data)
  }

  nonisolated func receiveChat(
    sessionId: String, onFrame: @escaping @Sendable (CommanderChatSocketFrame) async -> Void
  ) async throws {
    guard UUID(uuidString: sessionId) != nil else { throw ConsoleClientError.invalidRequest }
    let body = try JSONEncoder().encode(["channel": "chat", "objectiveId": sessionId])
    let data = try await post(.agentTicket, body: body).checkedChatData()
    let ticket = try JSONDecoder().decode(ChatTicket.self, from: data).ticket
    try await receiveEvents(ticket: ticket, channel: .chat) { frame in
      switch frame {
      case .opened: await onFrame(.opened)
      case .text(let data): await onFrame(.rawText(data))
      }
    }
  }

  nonisolated func send(_ route: CommanderChatSendRoute, clientSendId: UUID?) async throws -> CommanderChatSendResponse {
    let request = try route.request(language: Locale.preferredLanguages.first?.hasPrefix("ko") == true ? "ko" : "en")
    let data = try await post(request.route, body: request.body, clientSendId: clientSendId).checkedChatData()
    return try route.result(from: data)
  }
}

private extension ConsoleJSONResponse {
  func checkedChatData() throws -> Data {
    guard status == 200 else { throw ConsoleClientError.httpStatus(status) }
    return body
  }
}

extension CommanderChatSendRoute {
  func request(language: String) throws -> (route: ConsoleRoute, body: Data) {
    var body: [String: Any] = ["language": language]
    let route: ConsoleRoute
    switch self {
    case let .commanderMessage(root, member, text, attachments):
      route = .commanderMessage
      body["objectiveId"] = root
      body["memberId"] = member as Any? ?? NSNull()
      body["text"] = text
      if !attachments.isEmpty { body["attachmentIds"] = attachments }
    case let .conversationBroadcast(root, text):
      route = .conversationBroadcast
      body["objectiveId"] = root
      body["text"] = text
    case let .commodoreMessage(owner, root, text, attachments):
      route = .message
      body["commodoreId"] = owner
      body["objectiveId"] = root
      body["text"] = text
      if !attachments.isEmpty { body["attachmentIds"] = attachments }
    case .stopAll(let root):
      route = .commanderStop
      body["objectiveId"] = root
    }
    return (route, try JSONSerialization.data(withJSONObject: body))
  }

  // A member's receipt and the courtesy copy to the commander are distinct. An
  // undecodable acknowledgement is not evidence of delivery and must never trigger a retry.
  func result(from data: Data) throws -> CommanderChatSendResponse {
    struct ObjectiveRef: Decodable { let id: String }
    struct DirectReceipt: Decodable {
      let objective: ObjectiveRef
      let notified: Bool?
      let humanId: String?
    }
    struct OwnerReceipt: Decodable {
      struct Entry: Decodable { let kind: String }
      let commodoreId: String
      let entry: Entry
    }
    struct BroadcastReceipt: Decodable {
      let targets: [CommanderChatTargetResult]
      let humanId: String?
    }
    struct StopReceipt: Decodable {
      struct Target: Decodable {
        let objectiveId: String
        let outcome: String
        let reason: String?
      }
      let objective: ObjectiveRef
      let targets: [Target]
    }
    let decoder = JSONDecoder()
    let invalid = ConsoleClientError.invalidResponse
    switch self {
    case let .commanderMessage(root, member, _, _):
      let receipt = try decoder.decode(DirectReceipt.self, from: data)
      guard receipt.objective.id == root else { throw invalid }
      return CommanderChatSendResponse(targets: [.init(targetId: member ?? root, outcome: .sent)],
        humanId: receipt.humanId, commanderNotified: receipt.notified)
    case let .commodoreMessage(owner, _, _, _):
      let receipt = try decoder.decode(OwnerReceipt.self, from: data)
      guard receipt.commodoreId == owner, receipt.entry.kind == "message" else { throw invalid }
      return CommanderChatSendResponse(targets: [.init(targetId: owner, outcome: .sent)])
    case .conversationBroadcast(let root, _):
      let receipt = try decoder.decode(BroadcastReceipt.self, from: data)
      guard receipt.targets.contains(where: { $0.targetId == root }),
            receipt.targets.allSatisfy({ !$0.targetId.isEmpty && $0.outcome != .stopped }),
            Set(receipt.targets.map(\.targetId)).count == receipt.targets.count else { throw invalid }
      return CommanderChatSendResponse(targets: receipt.targets, humanId: receipt.humanId)
    case .stopAll(let root):
      let receipt = try decoder.decode(StopReceipt.self, from: data)
      guard receipt.objective.id == root, receipt.targets.contains(where: { $0.objectiveId == root }),
            Set(receipt.targets.map(\.objectiveId)).count == receipt.targets.count else { throw invalid }
      let targets = try receipt.targets.map { target -> CommanderChatTargetResult in
        let outcome: CommanderChatTargetOutcome
        switch target.outcome {
        case "interrupted": outcome = .stopped
        case "failed": outcome = .failed
        case "skipped": outcome = .skipped
        default: throw invalid
        }
        return .init(targetId: target.objectiveId, outcome: outcome, reason: target.reason)
      }
      return CommanderChatSendResponse(targets: targets)
    }
  }
}
