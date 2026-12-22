import Combine
import Foundation

@MainActor
final class CommodoreRoutinesStore: ObservableObject {
  @Published private(set) var snapshot: CommodoreRoutinesSnapshot?
  @Published private(set) var isLoading = false
  @Published private(set) var isBusy = false
  @Published var notice: String?
  @Published var errorMessage: String?

  private let session: ConsoleSessionHandle
  private let commodoreId: String
  let strings: RoutinesStrings
  private var unsubscribe: (() -> Void)?
  private var reloadTask: Task<Void, Never>?
  /// Bumped by every answer that replaces the list, so a slower read cannot put an older one back.
  private var revision = 0

  init(
    session: ConsoleSessionHandle,
    commodoreId: String,
    strings: RoutinesStrings = .current
  ) {
    self.session = session
    self.commodoreId = commodoreId
    self.strings = strings
  }

  var routines: [CommodoreRoutine] {
    snapshot?.routines ?? []
  }

  /// Follows the `commodore` events of the login's one socket: a routine added, toggled, removed or rescheduled
  /// anywhere shows up here. The events carry no routine list for this store, so each burst causes one read.
  func start() {
    guard unsubscribe == nil, session.isValid, session.accessGrade == .full else { return }
    unsubscribe = session.conversationEvents.subscribe(commodoreId) { [weak self] event in
      switch event {
      case .opened: self?.scheduleReload()
      case .data(let wire) where wire.op == "state": self?.scheduleReload()
      // Steps inside a turn say nothing about routines; its end moves the next run time.
      case .data(let wire) where wire.op == "run" && wire.run?.phase != "turn": self?.scheduleReload()
      default: break
      }
    }
  }

  func stop() {
    unsubscribe?()
    unsubscribe = nil
    reloadTask?.cancel()
    reloadTask = nil
  }

  private func scheduleReload() {
    guard reloadTask == nil else { return }
    reloadTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(250))
      guard let self, !Task.isCancelled else { return }
      // Events from here on may be newer than the answer, so they schedule another read.
      self.reloadTask = nil
      await self.reloadQuietly()
    }
  }

  /// Keeps what is on screen when the read fails; the next event or a pull tries again.
  private func reloadQuietly() async {
    guard session.isValid, snapshot != nil else { return }
    let started = revision
    guard let body = try? JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId]),
          let response = try? await session.post(.commodoreState, body: body),
          let next = try? parseStateResponse(response) else { return }
    if started != revision || isBusy {
      scheduleReload()
    } else {
      replace(next)
    }
  }

  private func replace(_ next: CommodoreRoutinesSnapshot) {
    revision &+= 1
    if next != snapshot { snapshot = next }
  }

  func load(showLoadingIndicator: Bool = true) async {
    guard session.isValid else {
      errorMessage = strings.accessDenied
      return
    }
    guard session.accessGrade == .full else {
      errorMessage = strings.accessDenied
      return
    }
    if showLoadingIndicator && snapshot == nil {
      isLoading = true
    }
    errorMessage = nil
    defer { isLoading = false }

    do {
      let body = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
      let response = try await session.post(.commodoreState, body: body)
      replace(try parseStateResponse(response))
    } catch is CancellationError {
      return
    } catch {
      errorMessage = describe(error)
    }
  }

  func toggle(_ routine: CommodoreRoutine, enabled: Bool) async -> Bool {
    guard !isBusy else { return false }
    guard session.isValid, session.accessGrade == .full else {
      errorMessage = strings.accessDenied
      return false
    }
    isBusy = true
    errorMessage = nil
    defer { isBusy = false }

    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "commodoreId": commodoreId,
        "routineId": routine.id,
        "enabled": enabled,
      ])
      let response = try await session.post(.commodoreRoutineToggle, body: body)
      replace(try parseStateResponse(response))
      notice = enabled ? strings.enabled : strings.paused
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = describe(error)
      return false
    }
  }

  func runNow(_ routine: CommodoreRoutine) async -> Bool {
    guard !isBusy, routine.enabled else { return false }
    guard session.isValid, session.accessGrade == .full else {
      errorMessage = strings.accessDenied
      return false
    }
    isBusy = true
    errorMessage = nil
    defer { isBusy = false }

    do {
      let prompt = strings.runNowPrompt(routine: routine)
      let body = try JSONSerialization.data(withJSONObject: [
        "commodoreId": commodoreId,
        "text": prompt,
      ])
      let response = try await session.post(.message, body: body, clientSendId: UUID())
      guard (200...299).contains(response.status) else {
        throw RoutinesWireError.serverError(
          status: response.status,
          code: RoutinesWire.decodeErrorCode(from: response.body)
        )
      }
      notice = strings.ranNow
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = describe(error)
      return false
    }
  }

  func remove(_ routine: CommodoreRoutine) async -> Bool {
    guard !isBusy else { return false }
    guard session.isValid, session.accessGrade == .full else {
      errorMessage = strings.accessDenied
      return false
    }
    isBusy = true
    errorMessage = nil
    defer { isBusy = false }

    do {
      let body = try JSONSerialization.data(withJSONObject: [
        "commodoreId": commodoreId,
        "routineId": routine.id,
      ])
      let response = try await session.post(.commodoreRoutineRemove, body: body)
      replace(try parseStateResponse(response))
      notice = strings.removed
      return true
    } catch is CancellationError {
      return false
    } catch {
      errorMessage = describe(error)
      return false
    }
  }

  private func parseStateResponse(_ response: ConsoleJSONResponse) throws -> CommodoreRoutinesSnapshot {
    guard (200...299).contains(response.status) else {
      throw RoutinesWireError.serverError(
        status: response.status,
        code: RoutinesWire.decodeErrorCode(from: response.body)
      )
    }
    return try RoutinesWire.decodeSnapshot(from: response.body, fallbackCommodoreId: commodoreId)
  }

  private func describe(_ error: Error) -> String {
    if let wireError = error as? RoutinesWireError {
      switch wireError {
      case .accessDenied, .sessionInvalid:
        return strings.accessDenied
      case .invalidPayload:
        return strings.failed("invalid_response")
      case .serverError(let status, let code):
        if code == "commodore_inactive" || code == "commodore_disabled" {
          return strings.commodoreInactive
        }
        return strings.failed(code ?? "http_\(status)")
      }
    }
    if let clientError = error as? ConsoleClientError {
      if clientError == .monitoringAccessDenied || clientError == .unauthorized || clientError == .sessionEnded {
        return strings.accessDenied
      }
      return strings.failed(String(describing: clientError))
    }
    return strings.failed(error.localizedDescription)
  }
}
