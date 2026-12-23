import Foundation

enum ConsoleReadRoute: String, Sendable {
  case status = "/api/v1/status"
  case quota = "/api/v1/quota/summary"
  case refreshedQuota = "/api/v1/quota/summary?force=1"
  case launchModels = "/api/v1/models/roster?target=launch"
  case agentModels = "/api/v1/models/roster?target=agent"
  case modelAuthState = "/api/v1/model-auth/state"
  case cliRuntimes = "/api/v1/models/cli-runtimes"
  case cliRuntimesRefresh = "/api/v1/models/cli-runtimes?refresh=1"
  case koreanNotes = "/api/v1/updates/release-notes?locale=ko"
  case englishNotes = "/api/v1/updates/release-notes?locale=en"
  case admiralStyle = "/api/v1/admiral/style"
}

enum ConsoleRoute: String, Sendable {
  case chatFilePreview = "/api/v1/theaters/chat-file-preview"
  case transcript = "/api/v1/commodore/transcript"
  case message = "/api/v1/commodore/message"
  case taskForceList = "/api/v1/taskforce/list"
  case taskForceRead = "/api/v1/taskforce/read"
  case taskForcePost = "/api/v1/taskforce/post"
  case eventsTicket = "/api/v1/events/ticket"
  case objectivesState = "/api/v1/objectives/state"
  case commanderStop = "/api/v1/objectives/commander/stop"
  case approvalsList = "/api/v1/approvals/list"
  case approvalsAnswer = "/api/v1/approvals/answer"
  case commodoreCreate = "/api/v1/commodore/create"
  case taskForceCreate = "/api/v1/taskforce/create"
  case commodoreMemory = "/api/v1/commodore/memory"
  case commodoreRoutineToggle = "/api/v1/commodore/routine-toggle"
  case commodoreRoutineRemove = "/api/v1/commodore/routine-remove"
  case commodoreStop = "/api/v1/commodore/stop"
  case commodoreRetry = "/api/v1/commodore/retry"
  case commodoreRetryNewSession = "/api/v1/commodore/retry-new-session"
  case commodoreSkipFailed = "/api/v1/commodore/skip-failed"
  case commodoreClear = "/api/v1/commodore/clear"
  case commodoreList = "/api/v1/commodore/list"
  case commodoreOrder = "/api/v1/commodore/order"
  case commodoreSidebar = "/api/v1/commodore/sidebar"
  case commodoreAlias = "/api/v1/commodore/alias"
  case commodoreDescription = "/api/v1/commodore/description"
  case commodoreCoordinates = "/api/v1/commodore/coordinates"
  case commodoreCommander = "/api/v1/commodore/commander"
  case commodoreTheatersAdd = "/api/v1/commodore/theaters/add"
  case commodoreTheatersRemove = "/api/v1/commodore/theaters/remove"
  case theaterFolderListings = "/api/v1/theaters/folder-listings"
  case theaterFolderGrants = "/api/v1/theaters/folder-grants"
  case commodoreDeletePreview = "/api/v1/commodore/delete-preview"
  case commodoreDelete = "/api/v1/commodore/delete"
  case objectiveCreate = "/api/v1/objectives/records"
  case objectiveGet = "/api/v1/objectives/objective/get"
  case objectivePatch = "/api/v1/objectives/objective/patch"
  case objectivePlanRequest = "/api/v1/objectives/plan/request"
  case commanderStart = "/api/v1/objectives/commander/start"
  case commanderSteer = "/api/v1/objectives/commander/steer"
  case commanderMessage = "/api/v1/objectives/commander/message"
  case commanderCompact = "/api/v1/objectives/commander/compact"
  case conversationBroadcast = "/api/v1/objectives/conversation/broadcast"
  case agentTicket = "/api/v1/agent/ticket"
  case objectiveComplete = "/api/v1/objectives/objective/complete"
  case objectiveHandOff = "/api/v1/objectives/objective/hand-off"
  case objectiveExtend = "/api/v1/objectives/objective/extend"
  case objectiveArchive = "/api/v1/objectives/objective/archive"
  case objectivesFinished = "/api/v1/objectives/finished"
  case attachmentRemove = "/api/v1/objectives/attachment/remove"
  case criterionApprove = "/api/v1/objectives/criterion/approve"
  case criterionApproveAll = "/api/v1/objectives/criterion/approve-all"
  case criterionReject = "/api/v1/objectives/criterion/reject"
  case criterionAnnotate = "/api/v1/objectives/criterion/annotate"
  case personHoldReturn = "/api/v1/objectives/person-hold/return"
  case followupDiscard = "/api/v1/objectives/followup/discard"
  case followupAdopt = "/api/v1/objectives/followup/adopt"
  case followupRetry = "/api/v1/objectives/followup/retry"
  case memberAdd = "/api/v1/objectives/member/add"
  case memberPatch = "/api/v1/objectives/member/patch"
  case memberRemove = "/api/v1/objectives/member/remove"
  case memberNextCancel = "/api/v1/objectives/member/next-cancel"
  case commanderNextCancel = "/api/v1/objectives/commander/next-cancel"
  case quotaAntigravityRefresh = "/api/v1/quota/antigravity/refresh"
  case quotaConnect = "/api/v1/quota/connect"
  case quotaAnthropicBudget = "/api/v1/quota/anthropic-budget"
  case quotaClaudeStart = "/api/v1/quota/claude/start"
  case quotaClaudeCancel = "/api/v1/quota/claude/cancel"
  case quotaClaudePaste = "/api/v1/quota/claude/paste"
  case quotaClaudeSelect = "/api/v1/quota/claude/select"
  case quotaCodexStart = "/api/v1/quota/codex/start"
  case quotaCodexCancel = "/api/v1/quota/codex/cancel"
  case quotaCodexSelect = "/api/v1/quota/codex/select"
  case quotaCodexLogout = "/api/v1/quota/codex/logout"
  case updatesCheck = "/api/v1/updates/check"
  case commodoreState = "/api/v1/commodore/state"
  case commodoreCliStatus = "/api/v1/commodore/cli-status"
  case commodoreGlobalPlugins = "/api/v1/commodore/plugins/global/list"
  case commodoreAskAnswer = "/api/v1/commodore/ask/answer"
  case admiralState = "/api/v1/admiral/state"
  case admiralStyle = "/api/v1/admiral/style"
  case admiralTaskHistory = "/api/v1/admiral/task-history"
  case admiralTranscript = "/api/v1/admiral/transcript"
  case admiralMessage = "/api/v1/admiral/message"
  case admiralAnswerAsk = "/api/v1/admiral/answer-ask"
  case admiralReportLevel = "/api/v1/admiral/report-level"
  case admiralCoordinates = "/api/v1/admiral/coordinates"
  case admiralStop = "/api/v1/admiral/stop"
  case admiralClear = "/api/v1/admiral/clear"
  case admiralAcknowledge = "/api/v1/admiral/acknowledge"
  case admiralRoutineToggle = "/api/v1/admiral/routine-toggle"
  case admiralRoutineRemove = "/api/v1/admiral/routine-remove"
  case admiralCommand = "/api/v1/admiral/command"
  case admiralApproval = "/api/v1/admiral/approval"
  case admiralPlanEdit = "/api/v1/admiral/plan-edit"
  case admiralPlanUndo = "/api/v1/admiral/plan-undo"
  case admiralPlanLaunch = "/api/v1/admiral/plan-launch"
  case admiralPlanClose = "/api/v1/admiral/plan-close"
  case admiralAdvance = "/api/v1/admiral/advance"
  case admiralRecall = "/api/v1/admiral/recall"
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

  func invalidate() {
    lifetime.cancel()
    if accessGrade == .full { conversationEvents.handoffs.dismiss() }
    _referenceModes?.reset()
    remoteControl.clear()
  }
  deinit { lifetime.cancel() }

  // Multiple windows and all chat screens share this login's single foreground connection.
  private(set) lazy var conversationEvents = CommodoreEventHub(session: self)
  private var _referenceModes: ObjectiveReferenceModesStore?
  var referenceModes: ObjectiveReferenceModesStore {
    if let existing = _referenceModes { return existing }
    let created = ObjectiveReferenceModesStore(session: self)
    _referenceModes = created
    return created
  }
  // Every window shares one frame request per host window; the server keeps one per session.
  private(set) lazy var remoteControl = RemoteControlStore(transport: self)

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
    }
    if !lifetime.isValid { throw CancellationError() }
  }

  func post(_ route: ConsoleRoute, body: Data, clientSendId: UUID? = nil) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full || route == .eventsTicket else { throw ConsoleClientError.monitoringAccessDenied }
    let sends = [.message, .taskForcePost, .commanderMessage, .conversationBroadcast].contains(route)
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

  func readConsoleStatus() async throws -> ConsoleJSONResponse {
    try await consoleRead(.status)
  }

  func readQuotaSummary(force: Bool = false) async throws -> ConsoleJSONResponse {
    try await consoleRead(force ? .refreshedQuota : .quota)
  }

  func readModelRoster(target: String = "launch") async throws -> ConsoleJSONResponse {
    try await consoleRead(target == "agent" ? .agentModels : .launchModels)
  }

  func readModelAuthState() async throws -> ConsoleJSONResponse {
    try await consoleRead(.modelAuthState)
  }

  func putAnthropicApiKey(_ apiKey: String) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    let body = try JSONSerialization.data(withJSONObject: ["apiKey": apiKey], options: [])
    return try await perform { request in
      try await pinned.modelAuthAnthropic(endpoint: endpoint, method: "PUT", body: body, request: request)
    }
  }

  func deleteAnthropicApiKey() async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.modelAuthAnthropic(endpoint: endpoint, method: "DELETE", body: nil, request: request)
    }
  }

  func readCliRuntimes(refresh: Bool = false) async throws -> ConsoleJSONResponse {
    try await consoleRead(refresh ? .cliRuntimesRefresh : .cliRuntimes)
  }

  func readProviderLoginStatus(provider: String, loginId: String) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.providerLoginStatus(endpoint: endpoint, provider: provider, loginId: loginId, request: request)
    }
  }

  func readAgentSettings() async throws -> ConsoleJSONResponse {
    try await agentSettings(body: nil)
  }

  func writeAgentSettings(_ body: Data) async throws -> ConsoleJSONResponse {
    try await agentSettings(body: body)
  }

  private func agentSettings(body: Data?) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.agentSettings(endpoint: endpoint, body: body, request: request)
    }
  }

  func readReleaseNotes(locale: String) async throws -> ConsoleJSONResponse {
    try await consoleRead(locale == "ko" ? .koreanNotes : .englishNotes)
  }

  func readAdmiralStyle() async throws -> ConsoleJSONResponse {
    try await consoleRead(.admiralStyle)
  }

  func readObjectiveModes(ids: [String]) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.objectiveModes(endpoint: endpoint, ids: ids, request: request)
    }
  }

  private func consoleRead(_ route: ConsoleReadRoute) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.consoleRead(endpoint: endpoint, route: route, request: request)
    }
  }

  /// Saves one Commodore's look (`PUT /api/v1/avatars`, mode `set`) and returns the saved book.
  func setCommodoreAvatar(commodoreId: String, base: Int, tone: String?) async throws -> [String: MongleLook] {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.setCommodoreAvatar(endpoint: endpoint, commodoreId: commodoreId, base: base, tone: tone, request: request)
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

  func agentWrite(_ route: AgentWriteRoute, body: Data) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.agentWrite(endpoint: endpoint, route: route, body: body, request: request)
    }
  }

  private func perform<T>(_ operation: (RequestLifetime) async throws -> T) async throws -> T {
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

extension ConsoleSessionHandle: AttachmentTransport {
  func uploadAttachment(data: Data, mimeType: String) async throws -> String {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw AttachmentValidationError.transportUnavailable }
    return try await perform { request in
      try await pinned.uploadAttachment(endpoint: endpoint, data: data, mimeType: mimeType, request: request)
    }
  }

  func discardAttachment(id: String) async throws {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw AttachmentValidationError.transportUnavailable }
    try await perform { request in
      try await pinned.discardAttachment(endpoint: endpoint, id: id, request: request)
    }
  }

  func fetchAttachmentPreview(_ target: AttachmentPreviewTarget) async throws -> AttachmentPreviewData {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw AttachmentValidationError.transportUnavailable }
    return try await perform { request in
      try await pinned.fetchAttachmentPreview(endpoint: endpoint, target: target, request: request)
    }
  }

  /// 페어링된 콘솔 출처 마크다운 이미지 로더 포트.
  var markdownImageLoader: MarkdownImageLoader {
    MarkdownImageLoader(pairedConsoleOrigin: endpoint.origin) { [weak self] pathAndQuery in
      guard let self else { throw CancellationError() }
      return try await self.fetchConsoleImage(pathAndQuery: pathAndQuery)
    }
  }

  func fetchConsoleImage(pathAndQuery: String) async throws -> Data {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw AttachmentValidationError.transportUnavailable }
    return try await perform { request in
      try await pinned.fetchConsoleImage(endpoint: endpoint, pathAndQuery: pathAndQuery, request: request)
    }
  }
}

extension ConsoleSessionHandle: ObjectiveFileTransport {
  var consoleOrigin: String { endpoint.origin }

  func objectiveFileRead(_ route: ObjectiveFileRoute) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.objectiveFileRead(endpoint: endpoint, route: route, request: request)
    }
  }

  func uploadObjectiveAttachment(
    objectiveId: String,
    name: String,
    data: Data,
    mimeType: String
  ) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.uploadObjectiveAttachment(
        endpoint: endpoint,
        objectiveId: objectiveId,
        name: name,
        data: data,
        mimeType: mimeType,
        request: request
      )
    }
  }
}

extension ConsoleSessionHandle: RemoteControlTransport {
  func remoteControlRead(_ route: RemoteControlReadRoute) async throws -> ConsoleJSONResponse {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full || route.monitoringCanRead else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    let includePresence = PinnedHTTPClient.remoteControlReadIncludesPresence(route: route, accessGrade: accessGrade)
    return try await perform { request in
      try await pinned.remoteControlRead(
        endpoint: endpoint, route: route, includePresence: includePresence, request: request
      )
    }
  }

  func screenShareFrame(target: String, afterSeq: Int) async throws -> ScreenShareFrameResult {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.screenShareFrame(endpoint: endpoint, target: target, afterSeq: afterSeq, request: request)
    }
  }

  func stopComputerOperator(id: String) async throws -> StopOperatorResult {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.stopComputerOperator(endpoint: endpoint, operatorId: id, request: request)
    }
  }

  func browserPreviewFrame(spaceId: String, participantId: String, tabId: String) async throws -> BrowserPreviewFrameResult {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.browserPreviewFrame(
        endpoint: endpoint, spaceId: spaceId, participantId: participantId, tabId: tabId, request: request
      )
    }
  }

  func extendBrowserHandoff(spaceId: String, extendMs: Int) async throws -> BrowserHandoffExtendResult {
    guard isValid, !Task.isCancelled else { throw CancellationError() }
    guard accessGrade == .full else { throw ConsoleClientError.monitoringAccessDenied }
    guard let pinned = client as? PinnedHTTPClient else { throw ConsoleClientError.invalidRequest }
    return try await perform { request in
      try await pinned.extendBrowserHandoff(endpoint: endpoint, spaceId: spaceId, extendMs: extendMs, request: request)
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
