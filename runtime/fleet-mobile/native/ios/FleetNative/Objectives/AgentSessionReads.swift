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
  let attentionPending: Bool?
  private let chatActive: Bool?
  var isChatActive: Bool { chatActive == true }
}
