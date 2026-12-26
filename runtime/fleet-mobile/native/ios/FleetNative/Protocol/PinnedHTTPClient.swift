import Foundation
import Network
import Security

enum ConsoleClientError: Error, Equatable, Sendable {
  case invalidRequest
  case sessionEnded
  case invalidLink
  case pinMismatch
  case certificateUnverified(CertificatePinError)
  case redirectRefused
  case invalidCookie
  case unauthorized
  case hostMismatch
  case monitoringAccessDenied
  case pairedDeviceLimit
  case rateLimited(retryAfterSeconds: Int?)
  case serverBusy(retryAfterSeconds: Int?)
  case unreachable
  case invalidResponse
  case httpStatus(Int)

  var koreanMessage: String {
    switch self {
    case .invalidRequest:
      return "요청 정보를 확인해 주세요."
    case .sessionEnded:
      return "콘솔에서 세션을 종료했습니다. 다시 열어 연결하세요."
    case .invalidLink:
      return "유효한 Fleet 연결 링크(fleet://join)가 아닙니다."
    case .pinMismatch:
      return "콘솔 인증서 지문(핀)이 일치하지 않아 연결을 차단했습니다."
    case .certificateUnverified(let reason):
      switch reason {
      case .expired:
        return "콘솔 인증서가 만료되어 연결할 수 없습니다."
      case .notYetValid:
        return "콘솔 인증서가 아직 유효하지 않습니다."
      case .hostnameMismatch:
        return "콘솔 인증서의 호스트(SAN)가 주소와 일치하지 않습니다."
      case .notLeaf, .missingLeaf:
        return "유효한 서버 인증서가 아니어서 연결을 차단했습니다."
      case .pinMismatch:
        return "콘솔 인증서 지문(핀)이 일치하지 않아 연결을 차단했습니다."
      }
    case .redirectRefused:
      return "예상치 못한 리디렉션 응답이 감지되어 연결을 차단했습니다."
    case .invalidCookie:
      return "콘솔 인증 쿠키 형식이 보안 정책과 일치하지 않습니다."
    case .unauthorized:
      return "인증이 거부되었거나 링크가 만료되었습니다. 새 연결 링크를 발급해 주세요."
    case .hostMismatch:
      return "콘솔 호스트 또는 출처 검증에 실패했습니다."
    case .monitoringAccessDenied:
      return "사령관 목록을 보려면 전체 제어 링크로 연결하세요."
    case .pairedDeviceLimit:
      return "연결 가능한 기기 수 한도에 도달했습니다."
    case .rateLimited(let seconds):
      if let seconds {
        return "연결 시도가 너무 많습니다. \(seconds)초 후 다시 시도해 주세요."
      }
      return "연결 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요."
    case .serverBusy(let seconds):
      if let seconds {
        return "콘솔이 혼잡합니다. \(seconds)초 후 다시 시도해 주세요."
      }
      return "콘솔이 일시적으로 응답할 수 없습니다. 잠시 후 다시 시도해 주세요."
    case .unreachable:
      return "콘솔에 연결할 수 없습니다. 네트워크 상태와 콘솔 실행 여부를 확인해 주세요."
    case .invalidResponse:
      return "콘솔 응답을 해석할 수 없습니다."
    case .httpStatus(let code):
      return "콘솔 요청에 실패했습니다. (HTTP \(code))"
    }
  }
}

struct HTTPResponseData: Sendable {
  let statusCode: Int
  let headers: [(name: String, value: String)]
  let body: Data

  func firstHeader(_ name: String) -> String? {
    headers.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }?.value
  }

  func headerValues(_ name: String) -> [String] {
    headers.filter { $0.name.caseInsensitiveCompare(name) == .orderedSame }.map(\.value)
  }
}

final class PinnedHTTPClient: @unchecked Sendable {
  static let timeoutSeconds: TimeInterval = 8.0
  static let attachmentTimeoutSeconds: TimeInterval = 30.0
  static let providerActionTimeoutSeconds: TimeInterval = 45.0
  static let maxHeaderBytes = 64 * 1024
  static let maxBodyBytes = 2 * 1024 * 1024
  static let maxLargeJSONBodyBytes = 32 * 1024 * 1024
  static let maxAttachmentBytes = 10 * 1024 * 1024

  static func maxBodyBytes(for route: ConsoleRoute) -> Int {
    switch route {
    // Base64 for a 4 MiB image or a JSON-escaped 1 MiB text file.
    case .chatFilePreview: return 6 * 1024 * 1024 + 1024
    case .objectivesState, .objectiveGet, .objectivesFinished, .transcript, .commodoreMemory, .taskForceRead,
         .admiralState, .admiralTranscript, .admiralTaskHistory:
      return maxLargeJSONBodyBytes
    default:
      return maxBodyBytes
    }
  }

  /// Reaching a resting session or provider OAuth flow may take longer before the server answers.
  static func timeoutSeconds(for route: ConsoleRoute) -> TimeInterval {
    switch route {
    case .quotaAntigravityRefresh, .quotaAnthropicBudget,
         .quotaClaudeStart, .quotaClaudeCancel, .quotaClaudePaste, .quotaClaudeSelect,
         .quotaCodexStart, .quotaCodexCancel, .quotaCodexSelect, .quotaCodexLogout:
      return providerActionTimeoutSeconds
    case .commanderMessage, .conversationBroadcast, .commanderCompact:
      return attachmentTimeoutSeconds
    default:
      return timeoutSeconds
    }
  }

  static func maxBodyBytes(forArchivePath path: String) -> Int {
    switch path {
    case "/api/v1/objectives/finished",
         "/api/v1/objectives/records",
         "/api/v1/objectives/records/archive",
         "/api/v1/objectives/objective/get":
      return maxLargeJSONBodyBytes
    default:
      return maxBodyBytes
    }
  }

  static func maxBodyBytes(for _: AgentReadRoute) -> Int {
    maxLargeJSONBodyBytes
  }

  let cookieStore: FleetCookieStore
  private let lifetime = RequestLifetime()

  init(cookieStore: FleetCookieStore = FleetCookieStore()) {
    self.cookieStore = cookieStore
  }

  func resetSession() {
    lifetime.cancel()
    cookieStore.clear()
  }

  func join(target: AccessTarget, deviceName: String) async throws -> ConsoleAccessGrade? {
    try await join(endpoint: target.withoutCredential(), token: target.token, deviceName: deviceName)
  }

  func resume(endpoint: ConsoleEndpoint, deviceName: String) async throws -> ConsoleAccessGrade? {
    guard cookieStore.pairingSecret != nil else { throw ConsoleClientError.unauthorized }
    return try await join(endpoint: endpoint, token: nil, deviceName: deviceName)
  }

  private func join(endpoint: ConsoleEndpoint, token: String?, deviceName: String) async throws -> ConsoleAccessGrade? {
    var bodyObj = ["device": deviceName]
    bodyObj["token"] = token
    let payload = try JSONSerialization.data(withJSONObject: bodyObj)
    let response = try await performRequest(
      endpoint: endpoint,
      method: "POST",
      path: "/api/v1/join",
      includeOrigin: false,
      body: payload
    )

    switch response.statusCode {
    case 200...299:
      guard let access = parseAccessGrade(response.body) else { throw ConsoleClientError.invalidResponse }
      return access
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 409:
      if token == nil { throw ConsoleClientError.sessionEnded }
      if parseErrorCode(response.body) == "paired_device_limit" {
        throw ConsoleClientError.pairedDeviceLimit
      }
      throw ConsoleClientError.httpStatus(409)
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  private func authenticationFailure(_ body: Data) -> ConsoleClientError {
    let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
    let reason = object?["reason"] as? String
    return reason?.isEmpty == false ? .sessionEnded : .unauthorized
  }

  func archiveRecords(endpoint: ConsoleEndpoint, call: ArchiveRecordsRequest,
                      request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: call.method, path: call.path,
      includeOrigin: true, body: call.body, maxBodyBytes: Self.maxBodyBytes(forArchivePath: call.path), request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func displaySettings(endpoint: ConsoleEndpoint, change: DisplaySettingsMutationPayload?,
                       request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let body = try change?.encodeSingleFieldJSON()
    let response = try await performRequest(endpoint: endpoint, method: body == nil ? "GET" : "PUT",
      path: "/api/v1/settings/global", includeOrigin: true, body: body, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func agentSettings(endpoint: ConsoleEndpoint, body: Data?,
                     request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: body == nil ? "GET" : "PUT",
      path: "/api/v1/agent/settings", includeOrigin: true, body: body, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func modelAuthAnthropic(endpoint: ConsoleEndpoint, method: String, body: Data?,
                          request: RequestLifetime) async throws -> ConsoleJSONResponse {
    guard method == "PUT" || method == "DELETE" else { throw ConsoleClientError.invalidRequest }
    let response = try await performRequest(endpoint: endpoint, method: method,
      path: "/api/v1/model-auth/providers/anthropic", includeOrigin: true, body: body,
      timeoutSeconds: Self.providerActionTimeoutSeconds, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func providerLoginStatus(endpoint: ConsoleEndpoint, provider: String, loginId: String,
                           request: RequestLifetime) async throws -> ConsoleJSONResponse {
    guard provider == "claude" || provider == "codex" else { throw ConsoleClientError.invalidRequest }
    guard !loginId.isEmpty, loginId.count <= 128,
          loginId.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else {
      throw ConsoleClientError.invalidRequest
    }
    let response = try await performRequest(endpoint: endpoint, method: "GET",
      path: "/api/v1/quota/\(provider)/status?loginId=\(loginId)", includeOrigin: true, body: nil, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  /// Keep the HTTP status for policy errors. Only the active, full-access login can issue these calls.
  @MainActor
  func updateTransport(endpoint: ConsoleEndpoint, session: ConsoleSessionHandle) -> ConsoleUpdateTransport {
    { [weak session] call in
      guard let session, session.isValid, session.accessGrade == .full,
            session.consoleOrigin == endpoint.origin, !Task.isCancelled else { throw CancellationError() }
      let request = RequestLifetime()
      let unregister = session.onInvalidate { request.cancel() }
      defer { unregister() }
      let body = try call.body()
      let response = try await self.performRequest(
        endpoint: endpoint, method: body == nil ? "GET" : "POST", path: call.path,
        includeOrigin: true, body: body, timeoutSeconds: call.timeout, request: request
      )
      guard session.isValid, !Task.isCancelled else { throw CancellationError() }
      return SettingsHTTPResponse(status: response.statusCode, body: response.body)
    }
  }

  func consoleRead(endpoint: ConsoleEndpoint, route: ConsoleReadRoute, request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let timeout: TimeInterval
    switch route {
    case .quota, .refreshedQuota, .cliRuntimes, .cliRuntimesRefresh:
      timeout = Self.providerActionTimeoutSeconds
    default:
      timeout = Self.timeoutSeconds
    }
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: route.rawValue,
      includeOrigin: true, body: nil, timeoutSeconds: timeout, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func remoteControlRead(endpoint: ConsoleEndpoint, route: RemoteControlReadRoute,
                         includePresence: Bool = false,
                         request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: route.rawValue,
      includeOrigin: true, body: nil, includePresence: includePresence, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  /// One still of the host's screen. It exists only in this response: the raw socket below has no URL cache.
  func screenShareFrame(endpoint: ConsoleEndpoint, target: String, afterSeq: Int,
                        request: RequestLifetime) async throws -> ScreenShareFrameResult {
    guard let path = Self.screenSharePath(target: target, afterSeq: afterSeq) else { throw ConsoleClientError.invalidRequest }
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: path, includeOrigin: true, body: nil,
      accept: "image/jpeg", maxBodyBytes: Self.maxScreenShareBytes, timeoutSeconds: Self.screenShareTimeoutSeconds,
      request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return try Self.screenShareFrame(from: response)
  }

  /// Stops one active computer-use operator on the host. Full-access only; never falls back to global stop.
  func stopComputerOperator(endpoint: ConsoleEndpoint, operatorId: String,
                            request: RequestLifetime) async throws -> StopOperatorResult {
    let body = try Self.stopOperatorBody(id: operatorId)
    let response = try await performRequest(endpoint: endpoint, method: "POST",
      path: "/api/v1/computer-use/stop-operator", includeOrigin: true, body: body,
      includePresence: true, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return Self.stopOperatorResult(from: response)
  }

  /// One JPEG frame of an agent's browser tab. Memory-only: raw socket has no URLCache and never touches disk.
  func browserPreviewFrame(endpoint: ConsoleEndpoint, spaceId: String, participantId: String, tabId: String,
                           request: RequestLifetime) async throws -> BrowserPreviewFrameResult {
    guard let path = Self.browserPreviewPath(spaceId: spaceId, participantId: participantId, tabId: tabId) else {
      throw ConsoleClientError.invalidRequest
    }
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: path, includeOrigin: true, body: nil,
      accept: "image/jpeg", maxBodyBytes: Self.maxBrowserPreviewBytes, timeoutSeconds: Self.browserPreviewTimeoutSeconds,
      includePresence: true, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return try Self.browserPreviewFrame(from: response)
  }

  /// Requests +2m handoff wait extension. HTTP 200 alone is only accepted; confirmation waits for WS `browser:state`.
  func extendBrowserHandoff(endpoint: ConsoleEndpoint, spaceId: String, extendMs: Int,
                            request: RequestLifetime) async throws -> BrowserHandoffExtendResult {
    let body = try Self.browserHandoffExtendBody(spaceId: spaceId, extendMs: extendMs)
    let response = try await performRequest(endpoint: endpoint, method: "POST",
      path: "/api/v1/browser/objectives/global/control", includeOrigin: true, body: body,
      includePresence: true, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return Self.browserHandoffExtendResult(from: response)
  }

  func agentRead(endpoint: ConsoleEndpoint, route: AgentReadRoute, request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: route.path,
      includeOrigin: true, body: nil, maxBodyBytes: Self.maxBodyBytes(for: route), request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func agentWrite(endpoint: ConsoleEndpoint, route: AgentWriteRoute, body: Data, request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: "POST", path: route.path,
      includeOrigin: true, body: body, request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func objectiveFileRead(
    endpoint: ConsoleEndpoint,
    route: ObjectiveFileRoute,
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    guard let safePath = route.validatedPathAndQuery,
          safePath.hasPrefix("/api/v1/objectives/") else {
      throw ConsoleClientError.invalidRequest
    }
    let response = try await performRequest(
      endpoint: endpoint,
      method: "GET",
      path: safePath,
      includeOrigin: true,
      body: nil,
      accept: route.acceptHeader,
      maxBodyBytes: route.maxBodyBytes,
      timeoutSeconds: Self.attachmentTimeoutSeconds,
      range: route.rangeHeader,
      request: request
    )
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func objectiveModes(
    endpoint: ConsoleEndpoint,
    ids: [String],
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    guard let path = ObjectiveReferenceModesStore.modesPath(ids: ids) else {
      throw ConsoleClientError.invalidRequest
    }
    let response = try await performRequest(
      endpoint: endpoint,
      method: "GET",
      path: path,
      includeOrigin: true,
      body: nil,
      request: request
    )
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func uploadObjectiveAttachment(
    endpoint: ConsoleEndpoint,
    objectiveId: String,
    name: String,
    data: Data,
    mimeType: String,
    request: RequestLifetime
  ) async throws -> ConsoleJSONResponse {
    guard let safePath = ObjectiveFileRoute.attachmentAddPath(objectiveId: objectiveId, name: name),
          safePath.hasPrefix("/api/v1/objectives/attachment/add?") else {
      throw ConsoleClientError.invalidRequest
    }
    guard !data.isEmpty else { throw AttachmentValidationError.emptyData }
    guard data.count <= Self.maxAttachmentBytes else {
      throw AttachmentValidationError.byteBudgetExceeded(maxBytes: Self.maxAttachmentBytes)
    }
    guard let sniffed = AttachmentWire.sniffImageFormat(data) else {
      throw AttachmentValidationError.unsupportedFormat
    }
    let contentType = Self.resolveAttachmentContentType(declared: mimeType, sniffed: sniffed)
    let response = try await performRequest(
      endpoint: endpoint,
      method: "POST",
      path: safePath,
      includeOrigin: true,
      body: data,
      contentType: contentType,
      accept: "application/json",
      maxBodyBytes: Self.maxBodyBytes,
      timeoutSeconds: Self.attachmentTimeoutSeconds,
      request: request
    )
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func post(endpoint: ConsoleEndpoint, route: ConsoleRoute, body: Data, clientSendId: UUID?,
            request: RequestLifetime) async throws -> ConsoleJSONResponse {
    let response = try await performRequest(endpoint: endpoint, method: "POST", path: route.rawValue,
      includeOrigin: true, body: body, clientSendId: clientSendId, maxBodyBytes: Self.maxBodyBytes(for: route),
      timeoutSeconds: Self.timeoutSeconds(for: route), request: request)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    return ConsoleJSONResponse(status: response.statusCode, body: response.body)
  }

  func fetchRoster(endpoint: ConsoleEndpoint) async throws -> [CommodoreSummary] {
    // The roster alone accepts a pairing. Verify the live session so an owner's reclaim is respected.
    let health = try await performRequest(endpoint: endpoint, method: "GET", path: "/api/v1/contract",
                                          includeOrigin: false, body: nil)
    if health.statusCode == 401 { throw authenticationFailure(health.body) }
    guard health.statusCode == 200 else { throw ConsoleClientError.httpStatus(health.statusCode) }
    let response = try await performRequest(endpoint: endpoint, method: "GET", path: "/api/v1/console-roster",
                                            includeOrigin: false, body: nil)
    if response.statusCode == 401 { throw authenticationFailure(response.body) }
    guard response.statusCode == 200 else { throw ConsoleClientError.httpStatus(response.statusCode) }
    return try ConsoleRoster.decode(response.body)
  }

  func fetchCommodores(endpoint: ConsoleEndpoint) async throws -> CommodoreListResponse {
    let payload = Data("{}".utf8)
    let response = try await performRequest(
      endpoint: endpoint,
      method: "POST",
      path: "/api/v1/commodore/list",
      includeOrigin: true,
      body: payload
    )

    switch response.statusCode {
    case 200...299:
      do {
        return try JSONDecoder().decode(CommodoreListResponse.self, from: response.body)
      } catch {
        throw ConsoleClientError.invalidResponse
      }
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      if parseErrorCode(response.body) == "monitoring_read_only" {
        throw ConsoleClientError.monitoringAccessDenied
      }
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  func fetchAvatars(endpoint: ConsoleEndpoint) async throws -> [String: MongleLook] {
    let response = try await performRequest(
      endpoint: endpoint,
      method: "GET",
      path: "/api/v1/avatars",
      includeOrigin: false,
      body: nil
    )

    switch response.statusCode {
    case 200...299:
      return try Self.parseAvatarBook(response.body)
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  static func parseAvatarBook(_ body: Data) throws -> [String: MongleLook] {
    guard
      let root = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
      let rawAvatars = root["avatars"] as? [String: Any]
    else {
      throw ConsoleClientError.invalidResponse
    }
    var result: [String: MongleLook] = [:]
    result.reserveCapacity(rawAvatars.count)
    for (key, value) in rawAvatars {
      guard
        let entry = value as? [String: Any],
        let baseNumber = entry["base"] as? NSNumber,
        CFGetTypeID(baseNumber) != CFBooleanGetTypeID(),
        let base = Int(exactly: baseNumber.doubleValue)
      else {
        continue
      }
      let tone = entry["tone"] as? String
      let origin = (entry["origin"] as? NSNumber).flatMap { number -> Int? in
        guard CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        return Int(exactly: number.doubleValue)
      }
      result[key] = MongleLook(base: base, tone: tone, origin: origin)
    }
    return result
  }

  /// The editor's `set` write for one Commodore's look. The key is always that Commodore's own avatar key,
  /// so this capability cannot repaint another Theater or Objective.
  /// `MONGLE_BASE_COUNT`, the stored range with the promoted three, and `IDENTITY_TONES` (fleet-protocol).
  static let avatarPlainBases = 15
  static let avatarMaxBase = 18
  static let avatarTones: Set<String> = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"]

  static func commodoreAvatarSetBody(commodoreId: String, base: Int, tone: String?) throws -> Data {
    // A promoted base keeps its signature color, so only a plain base may carry a tone.
    guard !commodoreId.isEmpty, (1...avatarMaxBase).contains(base),
          tone == nil || (base <= avatarPlainBases && avatarTones.contains(tone!)) else {
      throw ConsoleClientError.invalidRequest
    }
    let payload: [String: Any] = [
      "mode": "set",
      "key": MongleSpec.commodoreAvatarKey(commodoreId),
      "base": base,
      "tone": tone.map { $0 as Any } ?? NSNull(),
    ]
    return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
  }

  /// `PUT /api/v1/avatars` (origin-write gate). The response is always the whole saved book.
  func setCommodoreAvatar(
    endpoint: ConsoleEndpoint,
    commodoreId: String,
    base: Int,
    tone: String?,
    request: RequestLifetime
  ) async throws -> [String: MongleLook] {
    let body = try Self.commodoreAvatarSetBody(commodoreId: commodoreId, base: base, tone: tone)
    let response = try await performRequest(
      endpoint: endpoint,
      method: "PUT",
      path: "/api/v1/avatars",
      includeOrigin: true,
      body: body,
      request: request
    )
    switch response.statusCode {
    case 200...299:
      return try Self.verifiedAvatarBook(response.body, commodoreId: commodoreId, base: base, tone: tone)
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  /// A 2xx whose book does not hold exactly the requested look for this key is a failure, not a save.
  static func verifiedAvatarBook(_ body: Data, commodoreId: String, base: Int, tone: String?) throws -> [String: MongleLook] {
    let book = try parseAvatarBook(body)
    guard let saved = book[MongleSpec.commodoreAvatarKey(commodoreId)], saved.base == base, saved.tone == tone else {
      throw ConsoleClientError.invalidResponse
    }
    return book
  }

  // MARK: - Attachments

  func uploadAttachment(
    endpoint: ConsoleEndpoint,
    data: Data,
    mimeType: String,
    request: RequestLifetime
  ) async throws -> String {
    guard !data.isEmpty else { throw AttachmentValidationError.emptyData }
    guard data.count <= Self.maxAttachmentBytes else {
      throw AttachmentValidationError.byteBudgetExceeded(maxBytes: Self.maxAttachmentBytes)
    }
    guard let sniffed = AttachmentWire.sniffImageFormat(data) else {
      throw AttachmentValidationError.unsupportedFormat
    }
    let contentType = Self.resolveAttachmentContentType(declared: mimeType, sniffed: sniffed)
    let route = AttachmentEndpoint.upload
    let response = try await performRequest(
      endpoint: endpoint,
      method: route.method,
      path: route.pathAndQuery,
      includeOrigin: true,
      body: data,
      contentType: contentType,
      accept: "application/json",
      maxBodyBytes: Self.maxBodyBytes,
      timeoutSeconds: Self.attachmentTimeoutSeconds,
      request: request
    )
    switch response.statusCode {
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      return try AttachmentWire.decodeUploadId(status: response.statusCode, body: response.body)
    }
  }

  func discardAttachment(
    endpoint: ConsoleEndpoint,
    id: String,
    request: RequestLifetime
  ) async throws {
    let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
    guard AttachmentWire.isValidAttachmentId(trimmed) else {
      throw ConsoleClientError.invalidRequest
    }
    let route = AttachmentEndpoint.discard(id: trimmed)
    let response = try await performRequest(
      endpoint: endpoint,
      method: route.method,
      path: route.pathAndQuery,
      includeOrigin: true,
      body: nil,
      accept: "application/json",
      request: request
    )
    switch response.statusCode {
    case 200...299:
      return
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  func fetchAttachmentPreview(
    endpoint: ConsoleEndpoint,
    target: AttachmentPreviewTarget,
    request: RequestLifetime
  ) async throws -> AttachmentPreviewData {
    switch target {
    case .agent(let attachmentId):
      guard Self.isSafeAttachmentIdentifier(attachmentId) else {
        throw ConsoleClientError.invalidRequest
      }
    case .agentMedia(let sessionId, let mediaId, _):
      guard UUID(uuidString: sessionId) != nil, UUID(uuidString: mediaId) != nil else {
        throw ConsoleClientError.invalidRequest
      }
    case .commodore(let commodoreId, let messageId, let attachmentId, _):
      guard Self.isSafeAttachmentIdentifier(commodoreId),
            Self.isSafeAttachmentIdentifier(messageId),
            Self.isSafeAttachmentIdentifier(attachmentId) else {
        throw ConsoleClientError.invalidRequest
      }
    case .taskForce(let taskforceId, let seq, let imageId):
      guard seq >= 0,
            Self.isSafeAttachmentIdentifier(taskforceId),
            Self.isSafeAttachmentIdentifier(imageId) else {
        throw ConsoleClientError.invalidRequest
      }
    case .admiral(let messageId, let attachmentId):
      guard Self.isSafeAttachmentIdentifier(messageId),
            Self.isSafeAttachmentIdentifier(attachmentId) else {
        throw ConsoleClientError.invalidRequest
      }
    }
    let route = AttachmentEndpoint.preview(target)
    let response = try await performRequest(
      endpoint: endpoint,
      method: route.method,
      path: route.pathAndQuery,
      includeOrigin: true,
      body: nil,
      accept: "image/*, application/json",
      maxBodyBytes: Self.maxAttachmentBytes,
      timeoutSeconds: Self.attachmentTimeoutSeconds,
      request: request
    )
    switch response.statusCode {
    case 200...299:
      guard !response.body.isEmpty, AttachmentWire.sniffImageFormat(response.body) != nil else {
        throw ConsoleClientError.invalidResponse
      }
      return AttachmentPreviewData(data: response.body)
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      if let code = AttachmentWire.decodeServerErrorCode(from: response.body) {
        throw AttachmentValidationError.serverRejected(code: code)
      }
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  /// 페어링된 콘솔 출처 마크다운 이미지를 핀된 HTTPS로 안전하게 불러온다.
  /// 리디렉션은 performRequest에서 거부되며, `/s/`, `/_multi/`, `..`, `\` 차단과 10 MiB 상한·래스터 매직바이트 검증을 강제한다.
  func fetchConsoleImage(
    endpoint: ConsoleEndpoint,
    pathAndQuery: String,
    request: RequestLifetime
  ) async throws -> Data {
    guard let safePath = MarkdownImageClassifier.validatedConsolePath(pathAndQuery) else {
      throw ConsoleClientError.invalidRequest
    }
    let response = try await performRequest(
      endpoint: endpoint,
      method: "GET",
      path: safePath,
      includeOrigin: true,
      body: nil,
      accept: "image/png, image/jpeg, image/gif, image/webp",
      maxBodyBytes: Self.maxAttachmentBytes,
      timeoutSeconds: Self.attachmentTimeoutSeconds,
      request: request
    )
    switch response.statusCode {
    case 200...299:
      guard !response.body.isEmpty,
            response.body.count <= MarkdownImageClassifier.maxRemoteBytes,
            AttachmentWire.sniffImageFormat(response.body) != nil else {
        throw ConsoleClientError.invalidResponse
      }
      return response.body
    case 401:
      throw authenticationFailure(response.body)
    case 403:
      throw ConsoleClientError.hostMismatch
    case 429:
      throw ConsoleClientError.rateLimited(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    case 503:
      throw ConsoleClientError.serverBusy(retryAfterSeconds: parseRetryAfter(response.firstHeader("Retry-After")))
    default:
      throw ConsoleClientError.httpStatus(response.statusCode)
    }
  }

  private static func isSafeAttachmentIdentifier(_ value: String) -> Bool {
    guard !value.isEmpty, value.count <= 256, value != ".", value != ".." else { return false }
    guard !value.contains("/"), !value.contains("\\") else { return false }
    return value.unicodeScalars.allSatisfy { $0.value >= 0x21 && $0.value != 0x7F }
  }

  private static func resolveAttachmentContentType(declared: String, sniffed: AttachmentImageFormat) -> String {
    let normalized = declared.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if normalized == sniffed.mimeType {
      return normalized
    }
    return sniffed.mimeType
  }

  // MARK: - Pinned HTTP/1.1 over NWConnection

  private func performRequest(
    endpoint: ConsoleEndpoint,
    method: String,
    path: String,
    includeOrigin: Bool,
    body: Data?,
    contentType: String = "application/json",
    accept: String = "application/json",
    clientSendId: UUID? = nil,
    maxBodyBytes: Int = PinnedHTTPClient.maxBodyBytes,
    timeoutSeconds: TimeInterval = PinnedHTTPClient.timeoutSeconds,
    includePresence: Bool = false,
    range: String? = nil,
    request: RequestLifetime = RequestLifetime()
  ) async throws -> HTTPResponseData {
    let detach = lifetime.register { request.cancel() }
    defer { detach() }
    return try await withTaskCancellationHandler {
      try await send(endpoint: endpoint, method: method, path: path, includeOrigin: includeOrigin,
                     body: body, contentType: contentType, accept: accept, clientSendId: clientSendId,
                     maxBodyBytes: maxBodyBytes, timeoutSeconds: timeoutSeconds, includePresence: includePresence,
                     range: range, request: request)
    } onCancel: { request.cancel() }
  }

  private func send(endpoint: ConsoleEndpoint, method: String, path: String, includeOrigin: Bool,
                    body: Data?, contentType: String, accept: String, clientSendId: UUID?,
                    maxBodyBytes: Int, timeoutSeconds: TimeInterval, includePresence: Bool,
                    range: String?, request: RequestLifetime) async throws -> HTTPResponseData {
    try await withCheckedThrowingContinuation { continuation in
      DispatchQueue.global(qos: .userInitiated).async { [cookieStore] in
        do {
          let result = try Self.performBlockingRequest(
            endpoint: endpoint,
            method: method,
            path: path,
            includeOrigin: includeOrigin,
            body: body,
            contentType: contentType,
            accept: accept,
            cookieStore: cookieStore,
            clientSendId: clientSendId,
            maxBodyBytes: maxBodyBytes,
            timeoutSeconds: timeoutSeconds,
            includePresence: includePresence,
            range: range,
            request: request
          )
          continuation.resume(returning: result)
        } catch let error as ConsoleClientError {
          continuation.resume(throwing: error)
        } catch is CancellationError {
          continuation.resume(throwing: CancellationError())
        } catch {
          continuation.resume(throwing: ConsoleClientError.unreachable)
        }
      }
    }
  }

  private static func performBlockingRequest(
    endpoint: ConsoleEndpoint,
    method: String,
    path: String,
    includeOrigin: Bool,
    body: Data?,
    contentType: String = "application/json",
    accept: String = "application/json",
    cookieStore: FleetCookieStore,
    clientSendId: UUID? = nil,
    maxBodyBytes: Int = PinnedHTTPClient.maxBodyBytes,
    timeoutSeconds: TimeInterval = PinnedHTTPClient.timeoutSeconds,
    includePresence: Bool = false,
    range: String? = nil,
    request: RequestLifetime = RequestLifetime()
  ) throws -> HTTPResponseData {
    guard request.isValid, endpoint.origin == "https://\(endpoint.authority)",
          (1...65535).contains(endpoint.port),
          path.hasPrefix("/"),
          !path.contains("\r"), !path.contains("\n"),
          !contentType.contains("\r"), !contentType.contains("\n"),
          !accept.contains("\r"), !accept.contains("\n") else { throw ConsoleClientError.invalidRequest }
    let socket = try PinnedTLSSocket.connect(endpoint: endpoint, timeoutSeconds: timeoutSeconds, request: request)
    let detach = request.register { socket.close() }
    defer { detach(); socket.close() }

    let requestData = encodeRequest(endpoint: endpoint, method: method, path: path, includeOrigin: includeOrigin,
                                    body: body, contentType: contentType, accept: accept, cookieStore: cookieStore,
                                    clientSendId: clientSendId, includePresence: includePresence, range: range)
    guard request.isValid else { throw CancellationError() }
    try socket.writeAll(requestData)
    let rawResponse = try socket.readUntilEOF(maxBytes: maxHeaderBytes + maxBodyBytes)
    let parsed = try parseHTTPResponse(rawResponse, maxBodyBytes: maxBodyBytes)

    if (300...399).contains(parsed.statusCode) {
      throw ConsoleClientError.redirectRefused
    }

    guard request.isValid else { throw CancellationError() }
    // Only a successful join can issue credentials. Never mutate the active jar from a late read.
    let setCookies = parsed.headerValues("Set-Cookie")
    do {
      let updates = try FleetCookieStore.validateSetCookieHeaders(setCookies, port: endpoint.port)
      if path == "/api/v1/join", (200...299).contains(parsed.statusCode) {
        guard updates.count == 2, updates.allSatisfy({ !$0.expired }) else { throw ConsoleClientError.invalidCookie }
        try cookieStore.applySetCookieHeaders(setCookies, origin: endpoint.origin, port: endpoint.port)
      }
    } catch { throw ConsoleClientError.invalidCookie }

    return parsed
  }

  static func encodeRequest(endpoint: ConsoleEndpoint, method: String, path: String, includeOrigin: Bool,
                            body: Data?, contentType: String, accept: String, cookieStore: FleetCookieStore,
                            clientSendId: UUID?, includePresence: Bool = false, range: String? = nil) -> Data {
    var headerLines: [String] = [
      "\(method) \(path) HTTP/1.1",
      "Host: \(endpoint.authority)",
      "Accept: \(accept)",
    ]
    let isEventsTicket = method == "POST" && path == ConsoleRoute.eventsTicket.rawValue
    if includePresence || isEventsTicket {
      headerLines.append("X-Fleet-Presence: 1/ios")
    }
    if isEventsTicket {
      headerLines.append("X-Fleet-Objective-Handoff: 1")
    }
    if let clientSendId {
      headerLines.append("X-Fleet-Client-Send: \(clientSendId.uuidString.lowercased())")
    }
    if let range {
      headerLines.append("Range: \(range)")
    }
    if includeOrigin {
      headerLines.append("Origin: \(endpoint.origin)")
    }
    if let cookieHeader = cookieStore.requestHeader(forOrigin: endpoint.origin, port: endpoint.port) {
      headerLines.append("Cookie: \(cookieHeader)")
    }
    if let body {
      headerLines.append("Content-Type: \(contentType)")
      headerLines.append("Content-Length: \(body.count)")
    }
    headerLines.append("Connection: close")

    var requestData = Data((headerLines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
    if let body {
      requestData.append(body)
    }
    return requestData
  }

  // MARK: - HTTP/1.1 Response Parsing

  static func parseHTTPResponse(_ raw: Data, maxBodyBytes: Int = PinnedHTTPClient.maxBodyBytes) throws -> HTTPResponseData {
    let separator = Data([0x0D, 0x0A, 0x0D, 0x0A])
    guard let splitRange = raw.range(of: separator) else {
      throw ConsoleClientError.invalidResponse
    }
    let headData = raw[raw.startIndex..<splitRange.lowerBound]
    guard headData.count <= maxHeaderBytes, let headText = String(data: headData, encoding: .utf8) else {
      throw ConsoleClientError.invalidResponse
    }

    let lines = headText.components(separatedBy: "\r\n")
    guard let statusLine = lines.first else {
      throw ConsoleClientError.invalidResponse
    }
    let statusParts = statusLine.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
    guard
      statusParts.count >= 2,
      statusParts[0].hasPrefix("HTTP/1."),
      let statusCode = Int(statusParts[1]),
      (100...599).contains(statusCode)
    else {
      throw ConsoleClientError.invalidResponse
    }

    var headers: [(name: String, value: String)] = []
    for line in lines.dropFirst() where !line.isEmpty {
      guard let colon = line.firstIndex(of: ":") else {
        throw ConsoleClientError.invalidResponse
      }
      let name = String(line[line.startIndex..<colon]).trimmingCharacters(in: .whitespaces)
      let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
      headers.append((name: name, value: value))
    }

    let rawBody = Data(raw[splitRange.upperBound...])
    let body: Data
    if statusCode == 204 || statusCode == 304 {
      body = Data()
    } else if headers.contains(where: {
      $0.name.caseInsensitiveCompare("Transfer-Encoding") == .orderedSame
        && $0.value.lowercased().contains("chunked")
    }) {
      body = try decodeChunkedBody(rawBody, maxBodyBytes: maxBodyBytes)
    } else if let contentLengthStr = headers.first(where: {
      $0.name.caseInsensitiveCompare("Content-Length") == .orderedSame
    })?.value, let expectedLength = Int(contentLengthStr), expectedLength >= 0 {
      guard expectedLength <= maxBodyBytes, rawBody.count == expectedLength else {
        throw ConsoleClientError.invalidResponse
      }
      body = rawBody
    } else {
      guard rawBody.count <= maxBodyBytes else {
        throw ConsoleClientError.invalidResponse
      }
      body = rawBody
    }

    return HTTPResponseData(statusCode: statusCode, headers: headers, body: body)
  }

  static func decodeChunkedBody(_ data: Data, maxBodyBytes: Int = PinnedHTTPClient.maxBodyBytes) throws -> Data {
    var out = Data()
    let bytes = [UInt8](data)
    var index = 0
    let crlf: [UInt8] = [0x0D, 0x0A]

    while index < bytes.count {
      guard let lineEnd = findSubsequence(crlf, in: bytes, from: index) else {
        throw ConsoleClientError.invalidResponse
      }
      guard let sizeLine = String(bytes: bytes[index..<lineEnd], encoding: .ascii) else {
        throw ConsoleClientError.invalidResponse
      }
      let sizeToken = sizeLine.split(separator: ";", maxSplits: 1).first.map(String.init)?
        .trimmingCharacters(in: .whitespaces) ?? ""
      guard let chunkSize = Int(sizeToken, radix: 16), chunkSize >= 0, chunkSize <= maxBodyBytes else {
        throw ConsoleClientError.invalidResponse
      }
      index = lineEnd + 2
      if chunkSize == 0 {
        return out
      }
      let remainingBytes = bytes.count - index
      let remainingCapacity = maxBodyBytes - out.count
      guard chunkSize <= remainingCapacity, remainingBytes >= 2, chunkSize <= remainingBytes - 2 else {
        throw ConsoleClientError.invalidResponse
      }
      out.append(contentsOf: bytes[index..<(index + chunkSize)])
      index += chunkSize
      guard bytes[index] == 0x0D && bytes[index + 1] == 0x0A else {
        throw ConsoleClientError.invalidResponse
      }
      index += 2
    }
    throw ConsoleClientError.invalidResponse
  }

  private static func findSubsequence(_ pattern: [UInt8], in bytes: [UInt8], from start: Int) -> Int? {
    guard !pattern.isEmpty, start + pattern.count <= bytes.count else { return nil }
    var i = start
    while i <= bytes.count - pattern.count {
      var matched = true
      for j in 0..<pattern.count where bytes[i + j] != pattern[j] {
        matched = false
        break
      }
      if matched { return i }
      i += 1
    }
    return nil
  }

  private func parseAccessGrade(_ body: Data) -> ConsoleAccessGrade? {
    guard
      !body.isEmpty,
      let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
      let access = obj["access"] as? String
    else { return nil }
    return ConsoleAccessGrade(rawValue: access)
  }

  private func parseErrorCode(_ body: Data) -> String? {
    guard
      !body.isEmpty,
      let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
      let error = (obj["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
      !error.isEmpty
    else { return nil }
    return error
  }

  private func parseRetryAfter(_ raw: String?) -> Int? {
    guard
      let trimmed = raw?.trimmingCharacters(in: .whitespaces),
      let seconds = Int(trimmed),
      seconds >= 0, seconds <= 86_400
    else { return nil }
    return seconds
  }
}

// MARK: - Pinned TLS Socket (Network.framework)

private final class PinnedTLSSocket: @unchecked Sendable {
  private final class ErrorBox: @unchecked Sendable {
    private let lock = NSLock()
    private var error: CertificatePinError?

    func set(_ value: CertificatePinError) {
      lock.lock()
      if error == nil { error = value }
      lock.unlock()
    }

    func get() -> CertificatePinError? {
      lock.lock()
      defer { lock.unlock() }
      return error
    }
  }

  private let connection: NWConnection
  private let queue = DispatchQueue(label: "com.dotobokuri.fleet.mobile.native.tls")
  private let timeoutSeconds: TimeInterval

  private init(connection: NWConnection, timeoutSeconds: TimeInterval) {
    self.connection = connection
    self.timeoutSeconds = timeoutSeconds
  }

  static func connect(endpoint: ConsoleEndpoint, timeoutSeconds: TimeInterval, request: RequestLifetime) throws -> PinnedTLSSocket {
    let verifyError = ErrorBox()
    let tls = NWProtocolTLS.Options()
    let secOptions = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(secOptions, .TLSv12)
    sec_protocol_options_set_max_tls_protocol_version(secOptions, .TLSv13)

    if !CertificatePinning.isIpLiteral(endpoint.hostname) {
      sec_protocol_options_set_tls_server_name(secOptions, endpoint.hostname)
    }

    let verifyQueue = DispatchQueue(label: "com.dotobokuri.fleet.mobile.native.verify")
    sec_protocol_options_set_verify_block(secOptions, { _, trustRef, complete in
      let trust = sec_trust_copy_ref(trustRef).takeRetainedValue()
      guard
        let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
        let leaf = chain.first
      else {
        verifyError.set(.missingLeaf)
        complete(false)
        return
      }
      do {
        try CertificatePinning.verifyLeaf(
          leaf,
          expectedHostname: endpoint.hostname,
          expectedFingerprint: endpoint.fingerprint
        )
        complete(true)
      } catch let pinError as CertificatePinError {
        verifyError.set(pinError)
        complete(false)
      } catch {
        verifyError.set(.notLeaf)
        complete(false)
      }
    }, verifyQueue)

    let parameters = NWParameters(tls: tls)
    guard let nwPort = NWEndpoint.Port(rawValue: UInt16(endpoint.port)) else {
      throw ConsoleClientError.unreachable
    }
    let connection = NWConnection(host: NWEndpoint.Host(endpoint.hostname), port: nwPort, using: parameters)
    let socket = PinnedTLSSocket(connection: connection, timeoutSeconds: timeoutSeconds)

    let readySemaphore = DispatchSemaphore(value: 0)
    let stateLock = NSLock()
    var outcome: Result<Void, ConsoleClientError>?

    func finish(_ result: Result<Void, ConsoleClientError>) {
      stateLock.lock()
      if outcome == nil {
        outcome = result
        stateLock.unlock()
        readySemaphore.signal()
      } else {
        stateLock.unlock()
      }
    }

    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        finish(.success(()))
      case .waiting(let error):
        if let pinError = verifyError.get() {
          finish(.failure(Self.mapPinError(pinError)))
        } else if case .posix(let code) = error,
                  [.ECONNREFUSED, .EHOSTUNREACH, .EHOSTDOWN, .ENETUNREACH].contains(code) {
          finish(.failure(.unreachable))
        }
      case .failed, .cancelled:
        if let pinError = verifyError.get() {
          finish(.failure(Self.mapPinError(pinError)))
        } else {
          finish(.failure(.unreachable))
        }
      default:
        break
      }
    }

    let detach = request.register { connection.cancel() }
    defer { detach() }
    guard request.isValid else { throw CancellationError() }
    connection.start(queue: socket.queue)

    if readySemaphore.wait(timeout: .now() + timeoutSeconds) == .timedOut {
      connection.cancel()
      if let pinError = verifyError.get() {
        throw Self.mapPinError(pinError)
      }
      throw ConsoleClientError.unreachable
    }
    connection.stateUpdateHandler = nil

    stateLock.lock()
    let finalOutcome = outcome
    stateLock.unlock()

    switch finalOutcome {
    case .success:
      return socket
    case .failure(let error):
      connection.cancel()
      throw error
    case .none:
      connection.cancel()
      throw ConsoleClientError.unreachable
    }
  }

  func writeAll(_ data: Data) throws {
    let done = DispatchSemaphore(value: 0)
    var sendError: Error?
    connection.send(content: data, completion: .contentProcessed { error in
      sendError = error
      done.signal()
    })
    if done.wait(timeout: .now() + timeoutSeconds) == .timedOut {
      connection.cancel()
      throw ConsoleClientError.unreachable
    }
    if sendError != nil {
      throw ConsoleClientError.unreachable
    }
  }

  func readUntilEOF(maxBytes: Int) throws -> Data {
    var buffer = Data()
    while true {
      let done = DispatchSemaphore(value: 0)
      var chunk: Data?
      var isComplete = false
      var recvError: Error?

      connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, complete, error in
        chunk = data
        isComplete = complete
        recvError = error
        done.signal()
      }

      if done.wait(timeout: .now() + timeoutSeconds) == .timedOut {
        connection.cancel()
        throw ConsoleClientError.unreachable
      }
      if recvError != nil {
        connection.cancel()
        throw ConsoleClientError.unreachable
      }
      if let chunk, !chunk.isEmpty {
        guard buffer.count + chunk.count <= maxBytes else {
          throw ConsoleClientError.invalidResponse
        }
        buffer.append(chunk)
      }
      if isComplete || chunk == nil || chunk?.isEmpty == true {
        break
      }
    }
    return buffer
  }

  func close() {
    connection.cancel()
  }

  private static func mapPinError(_ error: CertificatePinError) -> ConsoleClientError {
    if error == .pinMismatch {
      return .pinMismatch
    }
    return .certificateUnverified(error)
  }
}
