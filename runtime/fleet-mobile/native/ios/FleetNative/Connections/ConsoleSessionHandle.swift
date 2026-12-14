import Foundation

enum ConsoleRoute: String, Sendable {
  case transcript = "/api/v1/commodore/transcript"
  case message = "/api/v1/commodore/message"
  case eventsTicket = "/api/v1/events/ticket"
}

struct ConsoleJSONResponse: Sendable {
  let status: Int
  let body: Data
}

/// One authenticated generation. Neither the caller nor a later login can retarget a request.
@MainActor
final class ConsoleSessionHandle {
  let activeConsoleId: String
  let accountKey: String
  let sessionKey: String
  let accessGrade: ConsoleAccessGrade
  private let endpoint: ConsoleEndpoint
  private let client: any ConsoleTransportClient
  private let onUnauthorized: @MainActor (Bool) -> Void
  private let lifetime = RequestLifetime()

  init(activeConsoleId: String, accountKey: String, sessionKey: String, accessGrade: ConsoleAccessGrade,
       endpoint: ConsoleEndpoint, client: any ConsoleTransportClient, onUnauthorized: @escaping @MainActor (Bool) -> Void) {
    self.activeConsoleId = activeConsoleId
    self.accountKey = accountKey
    self.sessionKey = sessionKey
    self.accessGrade = accessGrade
    self.endpoint = endpoint
    self.client = client
    self.onUnauthorized = onUnauthorized
  }

  var isValid: Bool { lifetime.isValid }

  func onInvalidate(_ cancel: @escaping @Sendable () -> Void) -> @Sendable () -> Void {
    lifetime.register(cancel)
  }

  func invalidate() { lifetime.cancel() }
  deinit { lifetime.cancel() }

  func post(_ route: ConsoleRoute, body: Data, clientSendId: UUID? = nil) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full || route == .eventsTicket else { throw ConsoleClientError.monitoringAccessDenied }
    guard (route == .message) == (clientSendId != nil) else { throw ConsoleClientError.invalidRequest }
    let request = RequestLifetime()
    let unregister = onInvalidate { request.cancel() }
    defer { unregister() }
    do {
      let response = try await withTaskCancellationHandler {
        try await client.post(endpoint: endpoint, route: route, body: body, clientSendId: clientSendId, request: request)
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
