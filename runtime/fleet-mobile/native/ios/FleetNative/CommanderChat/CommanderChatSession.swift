import Foundation

/// Fixed server routes for objective conversation writes and stops.
/// Never carries arbitrary URLs, cookies, or auth tokens.
enum CommanderChatSendRoute: Equatable, Sendable {
  /// POST /api/v1/objectives/commander/message
  case commanderMessage(objectiveId: String, memberId: String?, text: String, attachmentIds: [String])
  /// POST /api/v1/objectives/conversation/broadcast (attachments are forbidden on broadcast)
  case conversationBroadcast(objectiveId: String, text: String)
  /// POST /api/v1/commodore/message (explicitly selected owning Commodore only)
  case commodoreMessage(commodoreId: String, objectiveId: String, text: String, attachmentIds: [String])
  /// POST /api/v1/objectives/commander/stop
  case stopAll(objectiveId: String)
}

struct CommanderChatSendResponse: Equatable, Sendable {
  let targets: [CommanderChatTargetResult]
  let humanId: String?
  let commanderNotified: Bool?

  init(
    targets: [CommanderChatTargetResult],
    humanId: String? = nil,
    commanderNotified: Bool? = nil
  ) {
    self.targets = targets
    self.humanId = humanId
    self.commanderNotified = commanderNotified
  }
}

/// Injectable session boundary for CommanderChat.
/// Exposes only fixed-route operations and session identity/invalidation,
/// never raw URLs, cookies, or transport credentials.
protocol CommanderChatSession: AnyObject, Sendable {
  var activeConsoleId: String { get }
  var accountKey: String { get }
  var sessionKey: String { get }
  var accessGrade: ConsoleAccessGrade { get }
  @MainActor var isValid: Bool { get }

  @MainActor
  func onInvalidate(_ cancel: @escaping @Sendable () -> Void) -> @Sendable () -> Void

  /// Fixed route: GET /api/v1/agent/sessions
  func getSessions() async throws -> [CommanderChatAgentSessionInfo]

  /// Fixed route: GET /api/v1/agent/sessions/{sessionId}/chat-history
  /// Read-only projection for dormant participants; never resumes or spawns a session.
  func history(sessionId: String) async throws -> CommanderChatHistoryResponse

  /// Fixed route: POST /api/v1/agent/ticket ({ objectiveId, channel: "chat" })
  /// + pinned WebSocket /api/v1/agent/ws?ticket=...
  /// Returning or cancelling closes the socket. Never invoked for dormant participants.
  func receiveChat(
    sessionId: String,
    onFrame: @escaping @Sendable (CommanderChatSocketFrame) async -> Void
  ) async throws

  /// Fixed routes for send and stop actions.
  func send(_ route: CommanderChatSendRoute, clientSendId: UUID?) async throws -> CommanderChatSendResponse
}
