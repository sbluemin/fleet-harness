import Foundation

typealias ConsoleUpdateTransport = @MainActor (ConsoleUpdateRequest) async throws -> SettingsHTTPResponse

enum ConsoleUpdateRequest {
  case contract, status, check
  case refreshNotes(ResolvedSettingsLanguage)
  case apply(offer: UUID, request: UUID)
  case progress(operation: UUID)
  case recover(request: UUID)

  var path: String {
    switch self {
    case .contract: return "/api/v1/contract"
    case .status: return ConsoleReadRoute.status.rawValue
    case .check: return ConsoleRoute.updatesCheck.rawValue
    case .refreshNotes(let locale): return "/api/v1/updates/release-notes?locale=\(locale.rawValue)&force=true"
    case .apply: return "/api/v1/updates/apply"
    case .progress(let id): return "/api/v1/updates/progress?operationId=\(id.uuidString.lowercased())"
    case .recover(let id): return "/api/v1/updates/progress?requestId=\(id.uuidString.lowercased())"
    }
  }

  var timeout: TimeInterval {
    switch self {
    case .apply, .refreshNotes, .check: return 60
    default: return 5
    }
  }

  func body() throws -> Data? {
    switch self {
    case .apply(let offer, let request):
      return try JSONSerialization.data(withJSONObject: [
        "offerId": offer.uuidString.lowercased(), "requestId": request.uuidString.lowercased(),
        "acknowledgeHostRestart": true
      ])
    case .check: return Data("{}".utf8)
    default: return nil
    }
  }
}

struct ConsoleUpdatePolicy: Decodable, Equatable, Sendable {
  let offerId: UUID?
  let requiresHostRestartAck: Bool
  let block: String?
  let operationId: UUID?
  let installation: String
  let manager: String

  static func parse(_ object: Any?) -> Self? {
    guard let object = object as? [String: Any], object["block"] != nil,
          let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
}

struct ConsoleUpdateOffer: Equatable, Identifiable {
  let id: UUID
  let epoch: UInt64
  let from: String
  let target: String
  let policy: ConsoleUpdatePolicy
}

enum ConsoleUpdateState: Equatable {
  case idle, running(String), waiting, completed(String), failed(String), unconfirmed(String)

  var busy: Bool {
    switch self {
    case .running, .waiting: return true
    default: return false
    }
  }
}

struct ConsoleUpdateProblem: Error {
  let code: String
  init(_ code: String) { self.code = code }

  static func code(for error: Error) -> String {
    if let problem = error as? Self { return problem.code }
    if case .httpStatus(let status, let message) = error as? SettingsConsoleExtrasCodecError {
      if status == 401 { return "unauthorized" }
      return message ?? (status == 503 ? "registry_unreachable" : "invalid_update_response")
    }
    switch error as? ConsoleClientError {
    case .unauthorized, .sessionEnded: return "unauthorized"
    case .monitoringAccessDenied: return "monitoring_read_only"
    case .certificateUnverified, .pinMismatch, .hostMismatch, .redirectRefused: return "target_changed"
    case .unreachable: return "network_error"
    default: return error is URLError ? "network_error" : "invalid_update_response"
    }
  }
}

private struct UpdateContract: Decodable {
  struct Server: Decodable { let id: UUID; let version: String }
  struct Version: Decodable { let major: Int; let minor: Int }
  let server: Server
  let contract: Version
  let capabilities: [String]
}

private struct UpdateOperation: Decodable {
  let operationId, serverId, generation: UUID
  let fromVersion, targetVersion, executor, step, stop: String
  let revision: Int
  let observedVersion, reason: String?
  let observedGeneration: UUID?
}

private struct UpdateReply: Decodable {
  let state, error, reason: String?
  let operation: UpdateOperation?
}

/// One login, one attempt. After sending apply, even a lost response can only lead to reads.
@MainActor
final class ConsoleUpdateWatch {
  private let send: ConsoleUpdateTransport
  private var operationId: UUID?
  private var previous: UpdateOperation?
  private var serverId: UUID?
  private let offer: ConsoleUpdateOffer?
  private let requestId = UUID()
  private var idlePolls = 0
  private var disconnectedSince: ContinuousClock.Instant?

  init(send: @escaping ConsoleUpdateTransport, offer: ConsoleUpdateOffer? = nil, operationId: UUID? = nil) {
    self.send = send
    self.offer = offer
    self.operationId = operationId
  }

  private func read(_ request: ConsoleUpdateRequest) async throws -> Data {
    let response = try await send(request)
    try Task.checkCancellation()
    if response.status == 401 { throw ConsoleUpdateProblem("unauthorized") }
    if response.status == 403 {
      let reason = try? JSONDecoder().decode(UpdateReply.self, from: response.body).error
      throw ConsoleUpdateProblem(reason ?? "unauthorized")
    }
    guard response.status == 200 else {
      if response.status >= 500 { throw ConsoleClientError.unreachable }
      throw ConsoleUpdateProblem("invalid_update_response")
    }
    return response.body
  }

  private func contract() async throws -> UpdateContract.Server {
    let data = try await read(.contract)
    let current = try JSONDecoder().decode(UpdateContract.self, from: data)
    guard current.contract.major == 2, current.contract.minor >= 2,
          current.capabilities.contains("console-update-v1") else {
      throw ConsoleUpdateProblem("invalid_update_response")
    }
    if let serverId, serverId != current.server.id { throw ConsoleUpdateProblem("target_changed") }
    serverId = current.server.id
    return current.server
  }

  private func accept(_ op: UpdateOperation) throws -> Bool {
    guard operationId == nil || operationId == op.operationId,
          serverId == nil || serverId == op.serverId,
          offer == nil || (offer?.from == op.fromVersion && offer?.target == op.targetVersion),
          !op.targetVersion.isEmpty, op.revision >= 0 else { throw ConsoleUpdateProblem("target_changed") }
    if let previous {
      guard previous.generation == op.generation, previous.executor == op.executor,
            previous.fromVersion == op.fromVersion, previous.targetVersion == op.targetVersion else {
        throw ConsoleUpdateProblem("target_changed")
      }
      if op.revision < previous.revision || (op.revision == previous.revision && op.step != previous.step) {
        return false
      }
    }
    operationId = op.operationId
    serverId = op.serverId
    previous = op
    return true
  }

  /// Status-based joins skip the POST entirely.
  func start() async throws -> ConsoleUpdateState {
    guard let offer else { return .running("preparing") }
    let current = try await contract()
    guard current.version == offer.from else { throw ConsoleUpdateProblem("target_changed") }
    try Task.checkCancellation()
    let response: SettingsHTTPResponse
    do {
      response = try await send(.apply(offer: offer.id, request: requestId))
    } catch {
      try Task.checkCancellation()
      guard Self.transient(error) else { throw error }
      return waiting()
    }
    try Task.checkCancellation()
    let reply = try? JSONDecoder().decode(UpdateReply.self, from: response.body)
    if response.status == 401 { throw ConsoleUpdateProblem("unauthorized") }
    if response.status == 403 { throw ConsoleUpdateProblem(reply?.error ?? "unauthorized") }
    let join = response.status == 409 && reply?.error == "update_already_in_progress"
    guard response.status == 202 || join else {
      if response.status >= 500 && reply?.error == nil { return waiting() }
      throw ConsoleUpdateProblem(reply?.error ?? "invalid_update_response")
    }
    if let op = reply?.operation { _ = try accept(op) }
    return .running(previous?.step ?? "preparing")
  }

  private static func transient(_ error: Error) -> Bool {
    if error is URLError { return true }
    switch error as? ConsoleClientError {
    case .unreachable, .invalidResponse, .serverBusy: return true
    default: return false
    }
  }

  private func waiting() -> ConsoleUpdateState {
    let now = ContinuousClock.now
    let since = disconnectedSince ?? now
    disconnectedSince = since
    // Console lifecycle budget: two probes + escalation + kill confirmation + startup.
    if since.duration(to: now) >= .seconds(85) {
      disconnectedSince = nil
      return .unconfirmed("result_unconfirmed")
    }
    return .waiting
  }

  func poll(recheck: Bool = false) async throws -> (ConsoleUpdateState, SettingsConsoleStatusInfo?) {
    do {
      let result = try await readProgress(recheck: recheck)
      disconnectedSince = nil
      return result
    } catch {
      try Task.checkCancellation()
      if Self.transient(error) { return (waiting(), nil) }
      throw error
    }
  }

  /// An idle ledger is inconclusive. Only enable a fresh confirmation for a newly verified offer.
  private func recheckIdle(_ op: UpdateOperation?) async throws -> (ConsoleUpdateState, SettingsConsoleStatusInfo?) {
    let server = try await contract()
    let response = try await send(.check)
    let check = try SettingsConsoleExtrasCodec.decodeUpdateCheck(status: response.status, body: response.body)
    let status = try SettingsConsoleExtrasCodec.decodeConsoleStatus(status: 200, body: try await read(.status))
    guard server.version == status.version, let policy = status.updatePolicy, let checked = check.updatePolicy,
          policy.operationId == nil, checked.operationId == nil else {
      return (.unconfirmed("result_unconfirmed"), status)
    }
    if let block = policy.block ?? checked.block, block != "update_not_available" {
      return (.unconfirmed(block), status)
    }
    if let op, op.observedGeneration == nil || op.observedGeneration == op.generation || op.observedVersion != status.version {
      return (.unconfirmed("result_unconfirmed"), status)
    }
    guard policy.offerId != nil, policy.offerId == checked.offerId, check.updateAvailable, status.updateAvailable,
          status.latestVersion == check.latestVersion, !check.shellUpdateRequired, !status.shellUpdateRequired else {
      return (.unconfirmed("result_unconfirmed"), status)
    }
    return (.idle, status)
  }

  private func readProgress(recheck: Bool) async throws -> (ConsoleUpdateState, SettingsConsoleStatusInfo?) {
    let query = operationId.map { ConsoleUpdateRequest.progress(operation: $0) } ?? .recover(request: requestId)
    let data = try await read(query)
    let reply = try JSONDecoder().decode(UpdateReply.self, from: data)
    if let op = reply.operation, try !accept(op) {
      return (.running(previous?.step ?? "preparing"), nil)
    }
    if reply.state == "idle" {
      if recheck { return try await recheckIdle(reply.operation) }
      // A restarted Console may answer before the Desktop manager reports its final result.
      idlePolls += 1
      if idlePolls <= 3 { return (.running("verifying"), nil) }
      return (.unconfirmed(reply.operation?.reason ?? "result_unconfirmed"), nil)
    }
    guard let op = reply.operation else { throw ConsoleUpdateProblem("invalid_update_response") }
    switch (reply.state, op.step) {
    case ("running", "preparing"), ("running", "awaiting-manager"), ("running", "claimed"),
         ("running", "downloading"), ("running", "stopping"), ("running", "installing"),
         ("running", "starting"), ("running", "verifying"):
      return (.running(op.step), nil)
    case ("failed", "failed"): return (.failed(reply.reason ?? op.reason ?? "failed"), nil)
    case ("completed", "completed"):
      let server = try await contract()
      let status = try SettingsConsoleExtrasCodec.decodeConsoleStatus(status: 200, body: try await read(.status))
      guard server.version == op.targetVersion, status.version == op.targetVersion else {
        return (.unconfirmed("version_mismatch"), status)
      }
      guard status.updatePolicy != nil, op.stop == "confirmed", op.reason == nil,
            let observed = op.observedGeneration, observed != op.generation,
            op.observedVersion == op.targetVersion else { return (.unconfirmed("result_unconfirmed"), status) }
      return (.completed(op.targetVersion), status)
    default: throw ConsoleUpdateProblem("invalid_update_response")
    }
  }
}
