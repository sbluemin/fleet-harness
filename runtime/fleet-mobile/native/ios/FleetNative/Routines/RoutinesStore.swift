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
      snapshot = try parseStateResponse(response)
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
      snapshot = try parseStateResponse(response)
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
      snapshot = try parseStateResponse(response)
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
