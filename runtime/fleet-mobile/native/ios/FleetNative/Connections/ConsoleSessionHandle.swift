import Foundation

enum ConsoleRoute: String, Sendable {
  case transcript = "/api/v1/commodore/transcript"
  case message = "/api/v1/commodore/message"
  case taskForceList = "/api/v1/taskforce/list"
  case taskForceRead = "/api/v1/taskforce/read"
  case taskForcePost = "/api/v1/taskforce/post"
  case eventsTicket = "/api/v1/events/ticket"
  case objectivesState = "/api/v1/objectives/state"
  case agentTicket = "/api/v1/agent/ticket"
  case commanderMessage = "/api/v1/objectives/commander/message"
  case conversationBroadcast = "/api/v1/objectives/conversation/broadcast"
  case commanderStop = "/api/v1/objectives/commander/stop"
  case approvalsList = "/api/v1/approvals/list"
  case approvalsAnswer = "/api/v1/approvals/answer"
  case commodoreState = "/api/v1/commodore/state"
  case commodoreAskAnswer = "/api/v1/commodore/ask/answer"
}

struct ConsoleJSONResponse: Sendable {
  let status: Int
  let body: Data
}

enum HomeRosterEvent: Sendable {
  case cleared
  case removed
  case forbidden
  case notFound
  case changed
  case gap
  case ready
}

/// One authenticated generation. Neither the caller nor a later login can retarget a request.
@MainActor
final class ConsoleSessionHandle: Sendable {
  let activeConsoleId: String
  let accountKey: String
  let sessionKey: String
  let accessGrade: ConsoleAccessGrade
  private let endpoint: ConsoleEndpoint
  private let client: any ConsoleTransportClient
  private let onRosterEvent: @MainActor (HomeRosterEvent, String?) -> Void
  private let onUnauthorized: @MainActor (Bool) -> Void
  private let lifetime = RequestLifetime()

  init(activeConsoleId: String, accountKey: String, sessionKey: String, accessGrade: ConsoleAccessGrade,
       endpoint: ConsoleEndpoint, client: any ConsoleTransportClient,
       onRosterEvent: @escaping @MainActor (HomeRosterEvent, String?) -> Void = { _, _ in },
       onUnauthorized: @escaping @MainActor (Bool) -> Void) {
    self.activeConsoleId = activeConsoleId
    self.accountKey = accountKey
    self.sessionKey = sessionKey
    self.accessGrade = accessGrade
    self.endpoint = endpoint
    self.client = client
    self.onRosterEvent = onRosterEvent
    self.onUnauthorized = onUnauthorized
  }

  func reportRosterEvent(_ event: HomeRosterEvent, commodoreId: String? = nil) {
    guard isValid, accessGrade == .full else { return }
    switch event {
    case .gap, .ready:
      guard commodoreId == nil else { return }
    default:
      guard let commodoreId, !commodoreId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    }
    onRosterEvent(event, commodoreId)
  }

  nonisolated var isValid: Bool { lifetime.isValid }

  func onInvalidate(_ cancel: @escaping @Sendable () -> Void) -> @Sendable () -> Void {
    lifetime.register(cancel)
  }

  func invalidate() { lifetime.cancel() }
  deinit { lifetime.cancel() }

  // Multiple windows and all chat screens share this login's single foreground connection.
  private(set) lazy var conversationEvents = CommodoreEventHub(session: self)

  // Keep the authenticated origin inside this generation. Frame decoding runs
  // off the main actor; invalidation closes an idle receive as well as an upgrade.
  nonisolated func receiveEvents(ticket: String, channel: PinnedEventSocket.Channel = .events, onFrame: @Sendable (PinnedEventSocket.Frame) async throws -> Void) async throws {
    guard lifetime.isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    let socket = try pinned.eventSocket(endpoint: endpoint, ticket: ticket, channel: channel)
    let unregister = await onInvalidate { socket.cancel() }
    defer {
      unregister()
      socket.cancel()
    }
    guard lifetime.isValid, !Task.isCancelled else { throw CancellationError() }
    for try await frame in socket.frames() {
      guard lifetime.isValid, !Task.isCancelled else { throw CancellationError() }
      try await onFrame(frame)
      socket.advanceJournal()
    }
    if !lifetime.isValid { throw CancellationError() }
  }

  func post(_ route: ConsoleRoute, body: Data, clientSendId: UUID? = nil) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full || route == .eventsTicket else { throw ConsoleClientError.monitoringAccessDenied }
    let sends = route == .message || route == .commanderMessage || route == .conversationBroadcast || route == .taskForcePost
    guard sends == (clientSendId != nil) else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await client.post(endpoint: endpoint, route: route, body: body, clientSendId: clientSendId, request: request)
    }
  }

  func archiveRecords(_ call: ArchiveRecordsRequest) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.archiveRecords(endpoint: endpoint, call: call, request: request)
    }
  }

  func readDisplaySettings() async throws -> ConsoleJSONResponse {
    try await displaySettings(change: nil)
  }

  func writeDisplaySetting(_ payload: DisplaySettingsMutationPayload) async throws -> ConsoleJSONResponse {
    try await displaySettings(change: payload)
  }

  private func displaySettings(change: DisplaySettingsMutationPayload?) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let transport = client as? any ConsoleDisplayTransport else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await transport.displaySettings(endpoint: endpoint, change: change, request: request)
    }
  }

  func agentRead(_ route: AgentReadRoute) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.agentRead(endpoint: endpoint, route: route, request: request)
    }
  }

  private func perform(_ operation: (RequestLifetime) async throws -> ConsoleJSONResponse) async throws -> ConsoleJSONResponse {
    let request = RequestLifetime()
    let unregister = onInvalidate { request.cancel() }
    defer { unregister() }
    do {
      let response = try await withTaskCancellationHandler {
        try await operation(request)
      } onCancel: { request.cancel() }
      guard isValid, !Task.isCancelled else { throw CancellationError() }
      return response
    } catch {
      guard isValid, !Task.isCancelled else { throw CancellationError() }
      if let failure = error as? ConsoleClientError, failure == .unauthorized || failure == .sessionEnded {
        invalidate()
        onUnauthorized(failure == .sessionEnded)
      }
      throw error
    }
  }
}

/// Cancellation can race socket construction on a worker queue. Never run a callback under the lock.
final class RequestLifetime: @unchecked Sendable {
  private let lock = NSLock()
  private var callbacks: [UUID: @Sendable () -> Void]? = [:]

  var isValid: Bool { lock.withLock { callbacks != nil } }

  func register(_ cancel: @escaping @Sendable () -> Void) -> @Sendable () -> Void {
    let id = UUID()
    let added = lock.withLock {
      guard callbacks != nil else { return false }
      callbacks?[id] = cancel
      return true
    }
    if !added { cancel() }
    return { [weak self] in self?.remove(id) }
  }

  private func remove(_ id: UUID) { lock.withLock { callbacks?[id] = nil } }

  func cancel() {
    let pending = lock.withLock {
      defer { callbacks = nil }
      return callbacks
    }
    pending?.values.forEach { $0() }
  }
}
