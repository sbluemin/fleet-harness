import Foundation

// The list and the waiting notice use the same scoped, read-only transport.
// The only variable path component is a parsed session ID, never a server-supplied URL.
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

enum AgentWriteRoute: Sendable {
  case answer(UUID)
  case stop(UUID)

  var path: String {
    switch self {
    case .answer(let id): return "/api/v1/agent/sessions/\(id.uuidString.lowercased())/chat-answer"
    case .stop(let id): return "/api/v1/agent/sessions/\(id.uuidString.lowercased())/chat-stop"
    }
  }
}

private struct SessionList: Decodable { let sessions: [AgentSessionInfo] }

extension ConsoleSessionHandle {
  nonisolated func getSessions() async throws -> [AgentSessionInfo] {
    let response = try await agentRead(.sessions)
    guard response.status == 200 else { throw ConsoleClientError.httpStatus(response.status) }
    return try JSONDecoder().decode(SessionList.self, from: response.body).sessions
  }
}

struct AgentSessionInfo: Decodable, Sendable {
  let sessionId: String
  let status: String?
  let modelActivity: String?
  let attentionPending: Bool?
  let backgroundPending: Bool?
  private let chatActive: Bool?
  var isChatActive: Bool { chatActive == true }

  /// Maps raw session observability fields to Console's `objectiveRecordState` vocabulary.
  var resolvedActivity: String {
    if status == "archived" { return "archived" }
    if status == "dormant" || status == "ended" { return "ended" }
    if attentionPending == true { return "awaiting" }
    if modelActivity == "running" || modelActivity == "busy" || backgroundPending == true {
      return "running"
    }
    return "idle"
  }
}
