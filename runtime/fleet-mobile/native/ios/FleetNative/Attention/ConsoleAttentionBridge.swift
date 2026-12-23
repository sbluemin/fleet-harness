import Foundation

// MARK: - ConsoleSessionHandle -> AttentionTransport

/// Session-bound semantic transport for `AttentionStore` backed by `ConsoleSessionHandle`.
/// Uses only existing fixed `ConsoleRoute` POST endpoints; never creates sockets, timers, or polling.
/// Buffers fetched raw payloads and owner descriptions until `AttentionStore` confirms the fetch's epoch.
final class ConsoleSessionAttentionTransport: AttentionTaggedTransport, @unchecked Sendable {
  private enum PendingFetch {
    case approvals(Data)
    case ownerDescription(ownerId: String, description: String?)
  }

  private weak var session: ConsoleSessionHandle?
  private let expectedScope: AttentionScope
  private let wireProvider: @MainActor () -> AttentionWire
  private let onApprovalsCommitted: @MainActor (Data) -> Void
  private let onDescriptionCommitted: @MainActor (String, String?) -> Void
  private let now: @Sendable () -> Int64
  @MainActor private var pendingFetches: [UUID: PendingFetch] = [:]

  init(
    session: ConsoleSessionHandle,
    expectedScope: AttentionScope,
    wireProvider: @escaping @MainActor () -> AttentionWire,
    onApprovalsCommitted: @escaping @MainActor (Data) -> Void = { _ in },
    onDescriptionCommitted: @escaping @MainActor (String, String?) -> Void = { _, _ in },
    now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }
  ) {
    self.session = session
    self.expectedScope = expectedScope
    self.wireProvider = wireProvider
    self.onApprovalsCommitted = onApprovalsCommitted
    self.onDescriptionCommitted = onDescriptionCommitted
    self.now = now
  }

  @MainActor
  func commitFetch(_ fetchId: UUID) {
    guard let pending = pendingFetches.removeValue(forKey: fetchId) else { return }
    switch pending {
    case let .approvals(data):
      onApprovalsCommitted(data)
    case let .ownerDescription(ownerId, description):
      onDescriptionCommitted(ownerId, description)
    }
  }

  @MainActor
  func discardFetch(_ fetchId: UUID) {
    pendingFetches.removeValue(forKey: fetchId)
  }

  func submit(selection: AttentionSelection, decision: AttentionDecision) async -> AttentionSubmitOutcome {
    guard selection.scope == expectedScope else {
      return .uncertain(reason: "scope_mismatch")
    }
    let (activeSession, blocked): (ConsoleSessionHandle?, AttentionSubmitOutcome?) = await MainActor.run {
      guard let session, session.isValid else { return (nil, .unauthorized) }
      guard session.activeConsoleId == expectedScope.consoleId,
            session.accountKey == expectedScope.accountKey,
            session.sessionKey == expectedScope.sessionKey else {
        return (nil, .uncertain(reason: "session_mismatch"))
      }
      guard session.accessGrade == .full else { return (nil, .forbidden) }
      return (session, nil)
    }
    if let blocked { return blocked }
    guard let activeSession else { return .unauthorized }

    let submission: AttentionWire.Submission
    do {
      submission = try AttentionWire.submission(for: selection.request, decision: decision, now: now())
    } catch {
      return .uncertain(reason: "invalid_submission")
    }

    let route: ConsoleRoute
    let body: Data
    switch submission {
    case let .approval(data):
      route = .approvalsAnswer
      body = data
    case let .question(data):
      route = .commodoreAskAnswer
      body = data
    }

    do {
      let response = try await activeSession.post(route, body: body)
      switch response.status {
      case 200...299:
        // Strictly validate the server contract; never assume success on an abnormal 2xx body.
        return Self.validateAcceptedResponse(body: response.body, request: selection.request, decision: decision)
      case 401:
        return .unauthorized
      case 403:
        return .forbidden
      case 404, 409:
        let outcome = Self.parseConflictOutcome(from: response.body, kind: selection.request.kind) ?? .unknown
        return .conflictOrNotFound(status: response.status, outcome: outcome)
      default:
        return .uncertain(reason: "http_\(response.status)")
      }
    } catch let clientError as ConsoleClientError {
      switch clientError {
      case .unauthorized, .sessionEnded:
        return .unauthorized
      case .monitoringAccessDenied:
        return .forbidden
      default:
        return .uncertain(reason: String(describing: clientError))
      }
    } catch {
      return .uncertain(reason: String(describing: error))
    }
  }

  func fetchApprovals(scope: AttentionScope) async -> AttentionFetchOutcome {
    await fetchApprovals(scope: scope, fetchId: nil)
  }

  func fetchApprovals(scope: AttentionScope, fetchId: UUID) async -> AttentionFetchOutcome {
    await fetchApprovals(scope: scope, fetchId: Optional(fetchId))
  }

  private func fetchApprovals(scope: AttentionScope, fetchId: UUID?) async -> AttentionFetchOutcome {
    guard scope == expectedScope else {
      return .uncertain(reason: "scope_mismatch")
    }
    let (activeSession, blocked): (ConsoleSessionHandle?, AttentionFetchOutcome?) = await MainActor.run {
      guard let session, session.isValid else { return (nil, .unauthorized) }
      guard session.activeConsoleId == expectedScope.consoleId,
            session.accountKey == expectedScope.accountKey,
            session.sessionKey == expectedScope.sessionKey else {
        return (nil, .uncertain(reason: "session_mismatch"))
      }
      guard session.accessGrade == .full else { return (nil, .forbidden) }
      return (session, nil)
    }
    if let blocked { return blocked }
    guard let activeSession else { return .unauthorized }

    do {
      let response = try await activeSession.post(.approvalsList, body: Data("{}".utf8))
      switch response.status {
      case 200...299:
        let wire = await MainActor.run { wireProvider() }
        let decoded = try wire.approvals(response.body)
        if let fetchId {
          await MainActor.run { pendingFetches[fetchId] = .approvals(response.body) }
        }
        return .loaded(decoded)
      case 401:
        return .unauthorized
      case 403:
        return .forbidden
      default:
        return .uncertain(reason: "http_\(response.status)")
      }
    } catch let clientError as ConsoleClientError {
      switch clientError {
      case .unauthorized, .sessionEnded:
        return .unauthorized
      case .monitoringAccessDenied:
        return .forbidden
      default:
        return .uncertain(reason: String(describing: clientError))
      }
    } catch {
      return .uncertain(reason: String(describing: error))
    }
  }

  func fetchOwnerQuestions(scope: AttentionScope, ownerId: String) async -> AttentionFetchOutcome {
    await fetchOwnerQuestions(scope: scope, ownerId: ownerId, fetchId: nil)
  }

  func fetchOwnerQuestions(scope: AttentionScope, ownerId: String, fetchId: UUID) async -> AttentionFetchOutcome {
    await fetchOwnerQuestions(scope: scope, ownerId: ownerId, fetchId: Optional(fetchId))
  }

  private func fetchOwnerQuestions(scope: AttentionScope, ownerId: String, fetchId: UUID?) async -> AttentionFetchOutcome {
    guard scope == expectedScope, !ownerId.isEmpty else {
      return .uncertain(reason: "scope_mismatch")
    }
    let (activeSession, blocked): (ConsoleSessionHandle?, AttentionFetchOutcome?) = await MainActor.run {
      guard let session, session.isValid else { return (nil, .unauthorized) }
      guard session.activeConsoleId == expectedScope.consoleId,
            session.accountKey == expectedScope.accountKey,
            session.sessionKey == expectedScope.sessionKey else {
        return (nil, .uncertain(reason: "session_mismatch"))
      }
      guard session.accessGrade == .full else { return (nil, .forbidden) }
      return (session, nil)
    }
    if let blocked { return blocked }
    guard let activeSession else { return .unauthorized }

    do {
      let body = try JSONSerialization.data(withJSONObject: ["commodoreId": ownerId])
      let response = try await activeSession.post(.commodoreState, body: body)
      switch response.status {
      case 200...299:
        let decoded = try AttentionWire.questions(response.body, ownerId: ownerId)
        if let fetchId {
          let desc = Self.extractDescription(from: response.body)
          await MainActor.run { pendingFetches[fetchId] = .ownerDescription(ownerId: ownerId, description: desc) }
        }
        return .loaded(decoded)
      case 401:
        return .unauthorized
      case 403:
        return .forbidden
      default:
        return .uncertain(reason: "http_\(response.status)")
      }
    } catch let clientError as ConsoleClientError {
      switch clientError {
      case .unauthorized, .sessionEnded:
        return .unauthorized
      case .monitoringAccessDenied:
        return .forbidden
      default:
        return .uncertain(reason: String(describing: clientError))
      }
    } catch {
      return .uncertain(reason: String(describing: error))
    }
  }

  // MARK: - Strict 2xx Server Contract Validation

  /// Validates the actual server response shapes:
  /// - `POST /api/v1/approvals/answer` -> `{ request: { id, status } }` (`approval-routes.ts`)
  /// - `POST /api/v1/commodore/ask/answer` -> `{ commodoreId, ask: { id, settled: { outcome } } }` (`routes.ts`)
  /// Abnormal 2xx responses (empty, malformed, mismatched ID/owner, pending/missing settled) return `.uncertain`.
  private static func validateAcceptedResponse(
    body: Data,
    request: AttentionRequest,
    decision: AttentionDecision
  ) -> AttentionSubmitOutcome {
    switch request.kind {
    case .computer, .description:
      struct ApprovalAnswerResponse: Decodable {
        struct RequestView: Decodable {
          let id: String
          let status: String
        }
        let request: RequestView
      }
      guard let decoded = try? JSONDecoder().decode(ApprovalAnswerResponse.self, from: body),
            decoded.request.id == request.id,
            let outcome = mapStatus(decoded.request.status, kind: request.kind) else {
        return .uncertain(reason: "invalid_approval_response")
      }
      if outcome == .expired || outcome == .withdrawn {
        return .conflictOrNotFound(status: 200, outcome: outcome)
      }
      return .accepted(outcome)

    case .ask:
      struct AskAnswerResponse: Decodable {
        struct AskView: Decodable {
          struct Settlement: Decodable { let outcome: String }
          let id: String
          let settled: Settlement?
        }
        let commodoreId: String
        let ask: AskView
      }
      guard let decoded = try? JSONDecoder().decode(AskAnswerResponse.self, from: body),
            decoded.commodoreId == request.ownerId,
            decoded.ask.id == request.id,
            let rawOutcome = decoded.ask.settled?.outcome else {
        return .uncertain(reason: "invalid_ask_response")
      }
      switch rawOutcome {
      case "answered":
        return .accepted(.answered)
      case "withdrawn":
        return .conflictOrNotFound(status: 200, outcome: .withdrawn)
      default:
        return .uncertain(reason: "unexpected_ask_outcome_\(rawOutcome)")
      }
    }
  }

  static func mapStatus(_ status: String?, kind: AttentionRequest.Kind) -> AttentionResolutionOutcome? {
    switch status {
    case "approved": return kind == .computer ? .always : .approved
    case "always": return .always
    case "rejected": return kind == .computer ? .declined : .rejected
    case "declined": return .declined
    case "answered": return .answered
    case "expired": return .expired
    case "withdrawn": return .withdrawn
    default: return nil
    }
  }

  private static func parseConflictOutcome(from body: Data, kind: AttentionRequest.Kind) -> AttentionResolutionOutcome? {
    guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
    if let status = json["status"] as? String, let mapped = mapStatus(status, kind: kind) { return mapped }
    if let outcome = json["outcome"] as? String, let mapped = mapStatus(outcome, kind: kind) { return mapped }
    if let req = json["request"] as? [String: Any],
       let status = req["status"] as? String,
       let mapped = mapStatus(status, kind: kind) {
      return mapped
    }
    if let ask = json["ask"] as? [String: Any],
       let settled = ask["settled"] as? [String: Any],
       let outcome = settled["outcome"] as? String,
       let mapped = mapStatus(outcome, kind: kind) {
      return mapped
    }
    return nil
  }

  static func extractDescription(from body: Data) -> String? {
    guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
          let state = json["state"] as? [String: Any],
          let description = state["description"] as? [String: Any],
          let text = description["text"] as? String else { return nil }
    return text
  }
}

// MARK: - Single CommodoreEventHub -> AttentionStore Bridge

/// Per-login-generation bridge connecting the single `CommodoreEventHub` to `AttentionStore`.
/// Never opens a second socket and never polls.
@MainActor
final class ConsoleAttentionHubBridge {
  @MainActor
  private final class WireContext {
    var objectiveOwners: [String: String] = [:]
    var descriptions: [String: String] = [:]
    var lastApprovalRawData: Data?
    var lastUsageRawData: Data?
    func makeWire() -> AttentionWire {
      AttentionWire(objectiveOwners: objectiveOwners, descriptions: descriptions)
    }
  }

  let scope: AttentionScope
  let store: AttentionStore

  private weak var session: ConsoleSessionHandle?
  private let wireContext = WireContext()
  private var rosterOwnerIds: [String] = []
  private var fetchedInitialOwners: Set<String> = []
  private var detachHub: (() -> Void)?
  private var detachInvalidation: (@Sendable () -> Void)?
  private var syncTasks: [UUID: Task<Void, Never>] = [:]
  private var hadGap = false
  private var isDetached = false

  init(
    session: ConsoleSessionHandle,
    now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
    onUnauthorized: @escaping @MainActor (AttentionScope) -> Void = { _ in }
  ) {
    self.session = session
    let scope = AttentionScope(
      consoleId: session.activeConsoleId,
      accountKey: session.accountKey,
      sessionKey: session.sessionKey
    )
    self.scope = scope

    let context = self.wireContext
    weak var weakSelf: ConsoleAttentionHubBridge?
    let transport = ConsoleSessionAttentionTransport(
      session: session,
      expectedScope: scope,
      wireProvider: { context.makeWire() },
      onApprovalsCommitted: { data in
        // Authoritative approval list won the epoch check: store raw snapshot and discard stale usage raw cache.
        context.lastApprovalRawData = data
        context.lastUsageRawData = nil
      },
      onDescriptionCommitted: { ownerId, description in
        weakSelf?.updateDescription(description, for: ownerId)
      },
      now: now
    )

    let store = AttentionStore(transport: transport, now: now, onUnauthorized: onUnauthorized)
    let access: AttentionAccess = session.accessGrade == .full ? .full : .monitoring
    store.activateSession(scope: scope, access: access)
    self.store = store
    weakSelf = self

    store.setObjectiveOwnersHandler { [weak self] owners in
      self?.updateAttentionObjectives(owners)
    }

    detachInvalidation = session.onInvalidate { [weak self] in
      Task { @MainActor [weak self] in
        self?.detach()
      }
    }
  }

  deinit {
    for task in syncTasks.values {
      task.cancel()
    }
    detachInvalidation?()
  }

  func attach(to hub: CommodoreEventHub) {
    guard !isDetached, let session, session.isValid, session.accessGrade == .full else { return }
    detachHub?()
    detachHub = hub.subscribeAttention { [weak self] event in
      self?.handle(event)
    }
  }

  func updateAttentionObjectives(_ owners: [String: String]) {
    guard !isDetached, let session, session.isValid else { return }
    var cleaned: [String: String] = [:]
    for (objectiveId, ownerId) in owners where !objectiveId.isEmpty && !ownerId.isEmpty {
      cleaned[objectiveId] = ownerId
    }
    guard wireContext.objectiveOwners != cleaned else { return }
    wireContext.objectiveOwners = cleaned
    reapplyCachedSnapshots()
  }

  func updateObjectiveOwner(objectiveId: String, ownerId: String?) {
    guard !isDetached, !objectiveId.isEmpty else { return }
    let next = (ownerId?.isEmpty == false) ? ownerId : nil
    guard wireContext.objectiveOwners[objectiveId] != next else { return }
    wireContext.objectiveOwners[objectiveId] = next
    reapplyCachedSnapshots()
  }

  func updateDescription(_ description: String?, for ownerId: String) {
    guard !isDetached, !ownerId.isEmpty else { return }
    guard wireContext.descriptions[ownerId] != description else { return }
    wireContext.descriptions[ownerId] = description
    reapplyCachedApprovals()
  }

  /// Syncs the latest full roster owners so initial questions & descriptions are fetched
  /// without missing requests that predate live `commodore` events, and removed owners are cleared.
  func syncRosterOwners(_ ownerIds: [String]) {
    guard !isDetached, let session, session.isValid else { return }
    var ordered: [String] = []
    var seen: Set<String> = []
    for id in ownerIds where !id.isEmpty && seen.insert(id).inserted {
      ordered.append(id)
    }
    let removed = Set(rosterOwnerIds).subtracting(seen)
    rosterOwnerIds = ordered

    for ownerId in removed {
      fetchedInitialOwners.remove(ownerId)
      wireContext.descriptions.removeValue(forKey: ownerId)
      store.receive(.ownerQuestions(scope: scope, ownerId: ownerId, requests: []))
    }

    guard session.accessGrade == .full else { return }
    let toFetch = ordered.filter { fetchedInitialOwners.insert($0).inserted }
    guard !toFetch.isEmpty else { return }
    scheduleSyncTask { [weak self] in
      guard let self else { return }
      for ownerId in toFetch {
        guard !Task.isCancelled, !self.isDetached else { return }
        _ = await self.store.refreshOwnerQuestions(ownerId: ownerId)
      }
    }
  }

  func detach() {
    guard !isDetached else { return }
    isDetached = true
    for task in syncTasks.values {
      task.cancel()
    }
    syncTasks.removeAll()
    detachHub?()
    detachHub = nil
    detachInvalidation?()
    detachInvalidation = nil
    store.setObjectiveOwnersHandler(nil)
    store.clearSession()
  }

  func waitForPendingSync() async {
    while !syncTasks.isEmpty {
      let pending = Array(syncTasks.values)
      for task in pending {
        await task.value
      }
    }
    await store.waitForReconciliations()
  }

  // MARK: - Hub Event Routing

  private func handle(_ event: ConversationEvent) {
    guard !isDetached, let session, session.isValid, session.accessGrade == .full else { return }
    switch event {
    case .gap:
      hadGap = true
      wireContext.lastUsageRawData = nil

    case .opened:
      if hadGap {
        hadGap = false
        store.receive(.reconnected(scope: scope))
        let owners = rosterOwnerIds
        if !owners.isEmpty {
          scheduleSyncTask { [weak self] in
            guard let self else { return }
            for ownerId in owners {
              guard !Task.isCancelled, !self.isDetached else { return }
              _ = await self.store.refreshOwnerQuestions(ownerId: ownerId)
            }
          }
        }
      } else {
        scheduleSyncTask { [weak self] in
          guard let self, !self.isDetached else { return }
          _ = await self.store.refreshApprovals()
        }
      }

    case let .objective(commodoreId, objectiveId, hidden, _):
      updateObjectiveOwner(objectiveId: objectiveId, ownerId: hidden ? nil : commodoreId)

    case let .data(wire):
      if wire.op == "removing" || wire.op == "removed" {
        wireContext.descriptions.removeValue(forKey: wire.commodoreId)
        store.receive(.ownerQuestions(scope: scope, ownerId: wire.commodoreId, requests: []))
      }

    case let .attention(attentionEvent):
      handleAttentionEvent(attentionEvent)

    case .agentChanged, .taskForce:
      break
    }
  }

  private func handleAttentionEvent(_ event: ConversationAttentionEvent) {
    let wire = wireContext.makeWire()
    switch event {
    case let .approvalState(data):
      wireContext.lastApprovalRawData = data
      guard let requests = try? wire.approvals(data) else { return }
      store.receive(.approvalSnapshot(scope: scope, requests: requests))

    case let .objectiveUseState(data):
      wireContext.lastUsageRawData = data
      guard let requests = try? wire.uses(data) else { return }
      store.receive(.usageSnapshot(scope: scope, requests: requests))

    case let .approvalNotice(data):
      guard let notice = decodeApprovalNotice(data) else { return }
      store.receive(.resolutionNotice(notice))

    case let .commodoreState(commodoreId, change, data):
      updateDescription(ConsoleSessionAttentionTransport.extractDescription(from: data), for: commodoreId)
      if let questions = try? AttentionWire.questions(data, ownerId: commodoreId),
         (change == "asks" || hasAsksField(data)) {
        store.receive(.ownerQuestions(scope: scope, ownerId: commodoreId, requests: questions))
      }

    case .browserHandoffs, .screenShareState:
      break // `RemoteControlStore` owns these; nothing here can answer them.
    }
  }

  private func reapplyCachedSnapshots() {
    let wire = wireContext.makeWire()
    let approvals = wireContext.lastApprovalRawData.flatMap { try? wire.approvals($0) }
    let uses = wireContext.lastUsageRawData.flatMap { try? wire.uses($0) }
    guard approvals != nil || uses != nil else { return }
    store.reapplyDecodedSnapshots(approvals: approvals, uses: uses, for: scope)
  }

  private func reapplyCachedApprovals() {
    guard let rawApproval = wireContext.lastApprovalRawData,
          let approvals = try? wireContext.makeWire().approvals(rawApproval) else { return }
    store.reapplyDecodedSnapshots(approvals: approvals, uses: nil, for: scope)
  }

  private func scheduleSyncTask(_ work: @escaping @MainActor () async -> Void) {
    let id = UUID()
    syncTasks[id] = Task { [weak self] in
      defer { self?.syncTasks.removeValue(forKey: id) }
      await work()
    }
  }

  private func hasAsksField(_ data: Data) -> Bool {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let state = json["state"] as? [String: Any] else { return false }
    return state["asks"] != nil
  }

  private func decodeApprovalNotice(_ data: Data) -> AttentionResolutionNotice? {
    struct NoticeView: Decodable {
      struct Payload: Decodable {
        let targetId: String?
      }
      let id: String
      let type: String
      let status: String
      let payload: Payload?
    }
    guard let decoded = try? JSONDecoder().decode(NoticeView.self, from: data),
          !decoded.id.isEmpty else { return nil }
    let kind: AttentionRequest.Kind
    switch decoded.type {
    case "computer.use": kind = .computer
    case "commodore.description": kind = .description
    default: return nil
    }
    let outcome = ConsoleSessionAttentionTransport.mapStatus(decoded.status, kind: kind) ?? .unknown
    return AttentionResolutionNotice(
      scope: scope,
      kind: kind,
      id: decoded.id,
      ownerId: decoded.payload?.targetId,
      outcome: outcome
    )
  }
}
