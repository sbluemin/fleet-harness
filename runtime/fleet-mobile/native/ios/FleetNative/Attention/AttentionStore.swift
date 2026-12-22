import Combine
import Foundation

// MARK: - Access, Keys, and State Contracts

enum AttentionAccess: String, Equatable, Sendable {
  case full
  case monitoring
}

struct AttentionItemKey: Hashable, Sendable {
  let kind: AttentionRequest.Kind
  let id: String
}

/// Shared lock key across windows and surfaces for one authenticated session generation.
struct AttentionLockKey: Hashable, Sendable {
  let scope: AttentionScope
  let kind: AttentionRequest.Kind
  let id: String
}

enum AttentionResolutionOutcome: Equatable, Hashable, Sendable {
  case approved
  case rejected
  case always
  case declined
  case answered
  case expired
  case withdrawn
  case unknown
}

struct AttentionResolutionNotice: Equatable, Hashable, Sendable {
  let scope: AttentionScope
  let kind: AttentionRequest.Kind
  let id: String
  let ownerId: String?
  let outcome: AttentionResolutionOutcome
  let sequence: Int64?

  init(
    scope: AttentionScope,
    kind: AttentionRequest.Kind,
    id: String,
    ownerId: String? = nil,
    outcome: AttentionResolutionOutcome,
    sequence: Int64? = nil
  ) {
    self.scope = scope
    self.kind = kind
    self.id = id
    self.ownerId = ownerId
    self.outcome = outcome
    self.sequence = sequence
  }
}

enum AttentionItemPhase: Equatable, Sendable {
  case ready
  case submitting
  case conflicted
  case reconciling
  case expired
  case resolved(AttentionResolutionOutcome)
}

struct AttentionItemState: Equatable, Sendable {
  let selection: AttentionSelection
  let phase: AttentionItemPhase
  let canSubmit: Bool
}

enum AttentionBlockReason: Equatable, Sendable {
  case noActiveSession
  case scopeMismatch
  case monitoringReadOnly
  case requestNotFound
  case staleSelection
  case sourceConflict
  case inFlight
  case reconciling
  case expired
  case alreadyResolved(AttentionResolutionOutcome)
  case invalidDecision
}

enum AttentionSubmitResult: Equatable, Sendable {
  case accepted(AttentionResolutionOutcome)
  case blocked(AttentionBlockReason)
  case forbidden
  case unauthorized
  case conflictOrNotFound(status: Int, outcome: AttentionResolutionOutcome)
  case uncertain(reason: String?)
}

// MARK: - Semantic Transport & Single-Hub Events

enum AttentionSubmitOutcome: Equatable, Sendable {
  case accepted(AttentionResolutionOutcome)
  case forbidden
  case unauthorized
  case conflictOrNotFound(status: Int, outcome: AttentionResolutionOutcome)
  case uncertain(reason: String?)
}

enum AttentionFetchOutcome: Equatable, Sendable {
  case loaded([AttentionRequest])
  case forbidden
  case unauthorized
  case uncertain(reason: String?)
}

/// Semantic transport injected into `AttentionStore`. Performs no direct URL/JSON handling here.
protocol AttentionTransport: Sendable {
  func submit(selection: AttentionSelection, decision: AttentionDecision) async -> AttentionSubmitOutcome
  func fetchApprovals(scope: AttentionScope) async -> AttentionFetchOutcome
  func fetchOwnerQuestions(scope: AttentionScope, ownerId: String) async -> AttentionFetchOutcome
}

/// Optional refinement for transports that buffer raw wire payloads or owner descriptions
/// and must commit them only after `AttentionStore` accepts the fetch's epoch.
protocol AttentionTaggedTransport: AttentionTransport {
  func fetchApprovals(scope: AttentionScope, fetchId: UUID) async -> AttentionFetchOutcome
  func fetchOwnerQuestions(scope: AttentionScope, ownerId: String, fetchId: UUID) async -> AttentionFetchOutcome
  @MainActor func commitFetch(_ fetchId: UUID)
  @MainActor func discardFetch(_ fetchId: UUID)
}

/// Decoded events delivered from the single event hub into `AttentionStore`.
enum AttentionHubEvent: Equatable, Sendable {
  case approvalSnapshot(scope: AttentionScope, requests: [AttentionRequest], sequence: Int64? = nil)
  case usageSnapshot(scope: AttentionScope, requests: [AttentionRequest], sequence: Int64? = nil)
  case ownerQuestions(scope: AttentionScope, ownerId: String, requests: [AttentionRequest], sequence: Int64? = nil)
  case resolutionNotice(AttentionResolutionNotice)
  case reconnected(scope: AttentionScope)
  case accessChanged(scope: AttentionScope, access: AttentionAccess)
}

// MARK: - AttentionStore

/// Session-scoped shared attention ledger and cross-window submission lock.
/// Holds only in-memory state; never persists drafts or selections to OS storage or logs.
@MainActor
final class AttentionStore: ObservableObject {
  @Published private(set) var scope: AttentionScope?
  @Published private(set) var access: AttentionAccess?
  @Published private(set) var isSessionValid = false
  @Published private(set) var approvalsReady = false
  @Published private(set) var items: [AttentionItemState] = []
  @Published private(set) var terminalOutcomes: [AttentionItemKey: AttentionResolutionOutcome] = [:]

  var activeSelections: [AttentionSelection] { items.map(\.selection) }
  var activeRequests: [AttentionRequest] { items.map(\.selection.request) }

  private struct TrackedEntry {
    var request: AttentionRequest
    var revision: Int64
    var phase: AttentionItemPhase
  }

  private struct OrderedLedger {
    var order: [AttentionItemKey] = []
    var byKey: [AttentionItemKey: AttentionRequest] = [:]

    init(_ requests: [AttentionRequest], where predicate: (AttentionRequest) -> Bool) {
      for req in requests where predicate(req) {
        let key = AttentionItemKey(kind: req.kind, id: req.id)
        if byKey[key] == nil {
          order.append(key)
        }
        byKey[key] = req
      }
    }

    mutating func remove(_ key: AttentionItemKey) {
      if byKey.removeValue(forKey: key) != nil {
        order.removeAll { $0 == key }
      }
    }
  }

  private let transport: any AttentionTransport
  private let now: @Sendable () -> Int64
  private let onUnauthorized: @MainActor (AttentionScope) -> Void
  private var objectiveOwnersHandler: (@MainActor ([String: String]) -> Void)?

  // Authoritative ordered ledgers for the active session.
  private var approvalLedger: OrderedLedger?
  private var usageLedger: OrderedLedger?
  private var ownerOrder: [String] = []
  private var ownerQuestionLedgers: [String: OrderedLedger] = [:]

  // Active merged entries with monotonic revision tracking.
  private var entries: [AttentionItemKey: TrackedEntry] = [:]
  private var displayOrder: [AttentionItemKey] = []
  private var nextRevision: Int64 = 0
  private var sessionGeneration: UInt64 = 0

  // Monotonic epochs & sequences to discard stale query responses and stale notices.
  private var approvalStateEpoch: UInt64 = 0
  private var ownerStateEpochs: [String: UInt64] = [:]
  private var lastApprovalSequence: Int64?
  private var lastUsageSequence: Int64?
  private var lastOwnerQuestionSequences: [String: Int64] = [:]

  // Cross-window locks, session tombstones, and one-shot guards.
  private var inFlightLocks: Set<AttentionLockKey> = []
  private var sessionTombstones: Set<AttentionLockKey> = []
  private var refetchedTerminatedAsks: Set<AttentionLockKey> = []
  private var unauthorizedNotifiedScopes: Set<AttentionScope> = []
  private var reconciliationTasks: [UUID: Task<Void, Never>] = [:]

  init(
    transport: any AttentionTransport,
    now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
    onUnauthorized: @escaping @MainActor (AttentionScope) -> Void = { _ in }
  ) {
    self.transport = transport
    self.now = now
    self.onUnauthorized = onUnauthorized
  }

  deinit {
    for task in reconciliationTasks.values {
      task.cancel()
    }
  }

  // MARK: - Session Lifecycle

  func activateSession(scope newScope: AttentionScope, access newAccess: AttentionAccess) {
    if scope == newScope, isSessionValid {
      updateAccess(newAccess, for: newScope)
      return
    }
    resetSessionState()
    scope = newScope
    access = newAccess
    isSessionValid = true
    publishItems()
  }

  func updateAccess(_ newAccess: AttentionAccess, for targetScope: AttentionScope) {
    guard isSessionValid, scope == targetScope, access != newAccess else { return }
    access = newAccess
    approvalStateEpoch &+= 1
    for ownerId in ownerStateEpochs.keys {
      ownerStateEpochs[ownerId, default: 0] &+= 1
    }
    // Any permission transition (including full -> monitoring -> full) invalidates prior selections.
    bumpAllRevisions()
    publishItems()
  }

  func clearSession() {
    resetSessionState()
    publishItems()
  }

  func setObjectiveOwnersHandler(_ handler: (@MainActor ([String: String]) -> Void)?) {
    objectiveOwnersHandler = handler
  }

  /// Updates objective -> owning commodore mapping from Home/Objectives so pending computer
  /// approvals and usage snapshots resolve their owners without losing initial requests.
  func updateAttentionObjectives(_ owners: [String: String]) {
    guard isSessionValid else { return }
    objectiveOwnersHandler?(owners)
  }

  // MARK: - Queries

  func selection(kind: AttentionRequest.Kind, id: String) -> AttentionSelection? {
    let key = AttentionItemKey(kind: kind, id: id)
    guard let scope, isSessionValid, let entry = entries[key] else { return nil }
    return AttentionSelection(scope: scope, request: entry.request, revision: entry.revision)
  }

  func itemState(kind: AttentionRequest.Kind, id: String) -> AttentionItemState? {
    let key = AttentionItemKey(kind: kind, id: id)
    guard let entry = entries[key] else { return nil }
    return makeItemState(entry: entry, currentTime: now())
  }

  func canSubmit(_ selection: AttentionSelection, decision: AttentionDecision) -> Bool {
    validateBeforeSubmit(selection: selection, decision: decision, currentTime: now()) == nil
  }

  func evaluateExpirations() {
    guard isSessionValid, let activeScope = scope else { return }
    let currentTime = now()
    var expiredAny = false
    for (key, var entry) in entries {
      guard case let .computer(_, _, _, expiresAt) = entry.request.payload,
            expiresAt <= currentTime,
            entry.phase != .expired else { continue }
      entry.phase = .expired
      entry.revision = mintRevision()
      entries[key] = entry
      terminalOutcomes[key] = .expired
      expiredAny = true
    }
    if expiredAny {
      publishItems()
      if access == .full {
        scheduleApprovalReconcile(for: activeScope, generation: sessionGeneration)
      }
    }
  }

  func waitForReconciliations() async {
    while !reconciliationTasks.isEmpty {
      let pending = Array(reconciliationTasks.values)
      for task in pending {
        await task.value
      }
    }
  }

  // MARK: - Single-Hub Ingestion

  func receive(_ event: AttentionHubEvent) {
    switch event {
    case let .approvalSnapshot(eventScope, requests, sequence):
      applyApprovalSnapshot(requests, for: eventScope, sequence: sequence)
    case let .usageSnapshot(eventScope, requests, sequence):
      applyUsageSnapshot(requests, for: eventScope, sequence: sequence)
    case let .ownerQuestions(eventScope, ownerId, requests, sequence):
      applyOwnerQuestions(requests, ownerId: ownerId, for: eventScope, sequence: sequence)
    case let .resolutionNotice(notice):
      applyResolutionNotice(notice)
    case let .reconnected(eventScope):
      handleReconnect(for: eventScope)
    case let .accessChanged(eventScope, newAccess):
      updateAccess(newAccess, for: eventScope)
    }
  }

  func applyApprovalSnapshot(
    _ requests: [AttentionRequest],
    for targetScope: AttentionScope,
    sequence: Int64? = nil
  ) {
    applyApprovalSnapshotInternal(
      requests,
      for: targetScope,
      sequence: sequence,
      triggerConflictReconcile: true
    )
  }

  /// Atomically re-applies decoded approval and usage snapshots after metadata (e.g. objectiveOwners)
  /// updates without triggering a transient two-source conflict between half-decoded snapshots.
  func reapplyDecodedSnapshots(
    approvals: [AttentionRequest]?,
    uses: [AttentionRequest]?,
    for targetScope: AttentionScope
  ) {
    guard isSessionValid, scope == targetScope else { return }
    approvalStateEpoch &+= 1
    if let approvals {
      approvalLedger = OrderedLedger(approvals) { $0.kind == .computer || $0.kind == .description }
      approvalsReady = true
    }
    if let uses {
      usageLedger = OrderedLedger(uses) { $0.kind == .computer }
    }
    let hadNewConflict = rebuildApprovalEntries()
    rebuildDisplayOrder()
    publishItems()
    if hadNewConflict, access == .full {
      scheduleApprovalReconcile(for: targetScope, generation: sessionGeneration)
    }
  }

  func applyUsageSnapshot(
    _ requests: [AttentionRequest],
    for targetScope: AttentionScope,
    sequence: Int64? = nil
  ) {
    guard isSessionValid, scope == targetScope else { return }
    if let sequence, let last = lastUsageSequence, sequence < last { return }
    if let sequence { lastUsageSequence = sequence }
    approvalStateEpoch &+= 1

    usageLedger = OrderedLedger(requests) { $0.kind == .computer }
    let hadNewConflict = rebuildApprovalEntries()
    rebuildDisplayOrder()
    publishItems()
    if hadNewConflict, access == .full {
      scheduleApprovalReconcile(for: targetScope, generation: sessionGeneration)
    }
  }

  func applyOwnerQuestions(
    _ requests: [AttentionRequest],
    ownerId: String,
    for targetScope: AttentionScope,
    sequence: Int64? = nil
  ) {
    guard isSessionValid, scope == targetScope, !ownerId.isEmpty else { return }
    if let sequence, let last = lastOwnerQuestionSequences[ownerId], sequence < last { return }
    if let sequence { lastOwnerQuestionSequences[ownerId] = sequence }
    ownerStateEpochs[ownerId, default: 0] &+= 1

    if ownerQuestionLedgers[ownerId] == nil {
      ownerOrder.append(ownerId)
    }
    ownerQuestionLedgers[ownerId] = OrderedLedger(requests) { $0.kind == .ask && $0.ownerId == ownerId }
    rebuildOwnerQuestionEntries(ownerId: ownerId)
    rebuildDisplayOrder()
    publishItems()
  }

  /// Resolution notices are advisory, never the authoritative pending ledger.
  /// `notice.scope` is mandatory to prevent cross-generation leakage.
  func applyResolutionNotice(_ notice: AttentionResolutionNotice) {
    guard isSessionValid, let activeScope = scope, notice.scope == activeScope else { return }
    if let seq = notice.sequence {
      switch notice.kind {
      case .computer:
        if let last = lastApprovalSequence, seq < last { return }
        if let last = lastUsageSequence, seq < last { return }
      case .description:
        if let last = lastApprovalSequence, seq < last { return }
      case .ask:
        if let ownerId = notice.ownerId ?? entries[AttentionItemKey(kind: .ask, id: notice.id)]?.request.ownerId,
           let last = lastOwnerQuestionSequences[ownerId], seq < last {
          return
        }
      }
    }

    let key = AttentionItemKey(kind: notice.kind, id: notice.id)
    let resolvedOwnerId = notice.ownerId ?? entries[key]?.request.ownerId
    terminalOutcomes[key] = notice.outcome

    switch notice.kind {
    case .computer, .description:
      approvalStateEpoch &+= 1
    case .ask:
      if let ownerId = resolvedOwnerId, !ownerId.isEmpty {
        ownerStateEpochs[ownerId, default: 0] &+= 1
      }
    }

    if var entry = entries[key] {
      entry.phase = .resolved(notice.outcome)
      entry.revision = mintRevision()
      entries[key] = entry
      publishItems()
    }

    guard access == .full else { return }
    switch notice.kind {
    case .computer, .description:
      scheduleApprovalReconcile(for: activeScope, generation: sessionGeneration)
    case .ask:
      if let ownerId = resolvedOwnerId, !ownerId.isEmpty {
        scheduleTerminatedAskReconcileOnce(
          scope: activeScope,
          generation: sessionGeneration,
          ownerId: ownerId,
          askId: notice.id
        )
      }
    }
  }

  /// Reconnect invalidates all prior selections immediately, blocks submissions until fresh
  /// state is confirmed, and reconciles without auto-resending.
  func handleReconnect(for targetScope: AttentionScope) {
    guard isSessionValid, scope == targetScope else { return }
    approvalsReady = false
    approvalStateEpoch &+= 1
    usageLedger = nil
    lastUsageSequence = nil

    var ownersToRefresh: [String] = []
    var seenOwners: Set<String> = []
    for ownerId in ownerOrder {
      ownerStateEpochs[ownerId, default: 0] &+= 1
      if let ledger = ownerQuestionLedgers[ownerId], !ledger.byKey.isEmpty, seenOwners.insert(ownerId).inserted {
        ownersToRefresh.append(ownerId)
      }
    }
    for key in displayOrder {
      guard var entry = entries[key] else { continue }
      if entry.request.kind == .ask, seenOwners.insert(entry.request.ownerId).inserted {
        ownerStateEpochs[entry.request.ownerId, default: 0] &+= 1
        ownersToRefresh.append(entry.request.ownerId)
      }
      let lockKey = AttentionLockKey(scope: targetScope, kind: key.kind, id: key.id)
      if !inFlightLocks.contains(lockKey) {
        entry.phase = .reconciling
      }
      entry.revision = mintRevision()
      entries[key] = entry
    }

    publishItems()
    guard access == .full else { return }
    let gen = sessionGeneration
    scheduleApprovalReconcile(for: targetScope, generation: gen)
    for ownerId in ownersToRefresh {
      scheduleOwnerQuestionReconcile(for: targetScope, generation: gen, ownerId: ownerId)
    }
  }

  // MARK: - Explicit Reconciliation

  @discardableResult
  func refreshApprovals() async -> Bool {
    guard isSessionValid, let activeScope = scope, access == .full else { return false }
    let startedGeneration = sessionGeneration
    // An older read must not win just because its response arrives first.
    approvalStateEpoch &+= 1
    let startedEpoch = approvalStateEpoch
    let tagged = transport as? any AttentionTaggedTransport
    let fetchId = UUID()

    let outcome: AttentionFetchOutcome
    if let tagged {
      outcome = await tagged.fetchApprovals(scope: activeScope, fetchId: fetchId)
    } else {
      outcome = await transport.fetchApprovals(scope: activeScope)
    }

    guard isSessionValid, scope == activeScope, sessionGeneration == startedGeneration else {
      tagged?.discardFetch(fetchId)
      return false
    }
    switch outcome {
    case let .loaded(requests):
      // Discard stale query response if approval, usage, notice, access, or reconnect advanced.
      guard approvalStateEpoch == startedEpoch else {
        tagged?.discardFetch(fetchId)
        return false
      }
      // The list is authoritative for computer requests as well. A stale usage projection
      // must not leave a settled request stuck in conflict until another event arrives.
      usageLedger = nil
      tagged?.commitFetch(fetchId)
      applyApprovalSnapshotInternal(
        requests,
        for: activeScope,
        sequence: nil,
        triggerConflictReconcile: false
      )
      return true

    case .forbidden:
      tagged?.discardFetch(fetchId)
      handleForbidden(for: activeScope, generation: startedGeneration)
      return false

    case .unauthorized:
      tagged?.discardFetch(fetchId)
      handleUnauthorized(for: activeScope, generation: startedGeneration)
      return false

    case .uncertain:
      tagged?.discardFetch(fetchId)
      return false
    }
  }

  @discardableResult
  func refreshOwnerQuestions(ownerId: String) async -> Bool {
    guard isSessionValid, let activeScope = scope, access == .full, !ownerId.isEmpty else { return false }
    let startedGeneration = sessionGeneration
    ownerStateEpochs[ownerId, default: 0] &+= 1
    let startedEpoch = ownerStateEpochs[ownerId, default: 0]
    let tagged = transport as? any AttentionTaggedTransport
    let fetchId = UUID()

    let outcome: AttentionFetchOutcome
    if let tagged {
      outcome = await tagged.fetchOwnerQuestions(scope: activeScope, ownerId: ownerId, fetchId: fetchId)
    } else {
      outcome = await transport.fetchOwnerQuestions(scope: activeScope, ownerId: ownerId)
    }

    guard isSessionValid, scope == activeScope, sessionGeneration == startedGeneration else {
      tagged?.discardFetch(fetchId)
      return false
    }
    switch outcome {
    case let .loaded(requests):
      guard ownerStateEpochs[ownerId, default: 0] == startedEpoch else {
        tagged?.discardFetch(fetchId)
        return false
      }
      applyOwnerQuestions(requests, ownerId: ownerId, for: activeScope, sequence: nil)
      tagged?.commitFetch(fetchId)
      return true

    case .forbidden:
      tagged?.discardFetch(fetchId)
      handleForbidden(for: activeScope, generation: startedGeneration)
      return false

    case .unauthorized:
      tagged?.discardFetch(fetchId)
      handleUnauthorized(for: activeScope, generation: startedGeneration)
      return false

    case .uncertain:
      tagged?.discardFetch(fetchId)
      return false
    }
  }

  // MARK: - Cross-Window Locked Submission

  @discardableResult
  func submit(_ selection: AttentionSelection, decision: AttentionDecision) async -> AttentionSubmitResult {
    let currentTime = now()
    if let blockReason = validateBeforeSubmit(selection: selection, decision: decision, currentTime: currentTime) {
      handleBlockedSideEffects(blockReason, selection: selection)
      return .blocked(blockReason)
    }

    let key = AttentionItemKey(kind: selection.request.kind, id: selection.request.id)
    let lockKey = AttentionLockKey(scope: selection.scope, kind: selection.request.kind, id: selection.request.id)
    let startedGeneration = sessionGeneration

    // Acquire cross-window lock synchronously before awaiting transport.
    inFlightLocks.insert(lockKey)
    if var entry = entries[key] {
      entry.phase = .submitting
      entries[key] = entry
      publishItems()
    }

    let outcome = await transport.submit(selection: selection, decision: decision)

    // A response from an old session cannot unlock the current session's entry.
    guard isSessionValid, scope == selection.scope, sessionGeneration == startedGeneration else {
      return .blocked(.scopeMismatch)
    }
    inFlightLocks.remove(lockKey)

    switch outcome {
    case let .accepted(resolvedOutcome):
      sessionTombstones.insert(lockKey)
      terminalOutcomes[key] = resolvedOutcome
      removeCompletedEntry(key: key, ownerId: selection.request.ownerId)
      publishItems()
      return .accepted(resolvedOutcome)

    case .forbidden:
      if var entry = entries[key], entry.phase == .submitting {
        entry.phase = .ready
        entries[key] = entry
      }
      handleForbidden(for: selection.scope, generation: startedGeneration)
      return .forbidden

    case .unauthorized:
      handleUnauthorized(for: selection.scope, generation: startedGeneration)
      return .unauthorized

    case let .conflictOrNotFound(status, serverOutcome):
      let isTerminal = Self.isTerminalConflict(
        kind: selection.request.kind,
        status: status,
        outcome: serverOutcome
      )
      if isTerminal {
        terminalOutcomes[key] = serverOutcome
        // A terminal answer response supersedes both snapshots, including late usage events.
        sessionTombstones.insert(lockKey)
        removeCompletedEntry(key: key, ownerId: selection.request.ownerId)
      } else if var entry = entries[key] {
        // Recoverable approval conflicts (such as 409 experiment_disabled) leave the request
        // pending so reconciliation restores a fresh revision for declining or retrying.
        entry.phase = .reconciling
        entry.revision = mintRevision()
        entries[key] = entry
      }
      publishItems()
      triggerPostFailureReconcile(
        for: selection,
        generation: startedGeneration,
        terminatedAsk: isTerminal && selection.request.kind == .ask
      )
      return .conflictOrNotFound(status: status, outcome: serverOutcome)

    case let .uncertain(reason):
      // Never auto-retry and never assume success. Reconcile against fresh state.
      if var entry = entries[key] {
        entry.phase = .reconciling
        entry.revision = mintRevision()
        entries[key] = entry
      }
      publishItems()
      triggerPostFailureReconcile(for: selection, generation: startedGeneration, terminatedAsk: false)
      return .uncertain(reason: reason)
    }
  }

  /// Only missing/settled conflicts retire a request; an approval 409 without a terminal outcome
  /// (such as `experiment_disabled`) leaves the request pending on the server.
  nonisolated static func isTerminalConflict(
    kind: AttentionRequest.Kind,
    status: Int,
    outcome: AttentionResolutionOutcome
  ) -> Bool {
    status == 404 || status == 200 || kind == .ask || outcome != .unknown
  }

  // MARK: - Internal Validation & Ledger Reconciliation

  private func validateBeforeSubmit(
    selection: AttentionSelection,
    decision: AttentionDecision,
    currentTime: Int64
  ) -> AttentionBlockReason? {
    guard isSessionValid, let activeScope = scope else { return .noActiveSession }
    guard selection.scope == activeScope else { return .scopeMismatch }
    guard access == .full else { return .monitoringReadOnly }

    let key = AttentionItemKey(kind: selection.request.kind, id: selection.request.id)
    let lockKey = AttentionLockKey(scope: activeScope, kind: selection.request.kind, id: selection.request.id)

    if inFlightLocks.contains(lockKey) { return .inFlight }
    if sessionTombstones.contains(lockKey) {
      return .alreadyResolved(terminalOutcomes[key] ?? .unknown)
    }

    guard let entry = entries[key] else {
      if let outcome = terminalOutcomes[key] {
        return .alreadyResolved(outcome)
      }
      return .requestNotFound
    }

    switch entry.phase {
    case .submitting: return .inFlight
    case .conflicted: return .sourceConflict
    case .reconciling: return .reconciling
    case .expired: return .expired
    case let .resolved(outcome): return .alreadyResolved(outcome)
    case .ready: break
    }

    guard entry.revision == selection.revision, entry.request == selection.request else {
      return .staleSelection
    }

    if case let .computer(_, _, _, expiresAt) = entry.request.payload, expiresAt <= currentTime {
      return .expired
    }

    guard entry.request.accepts(decision, now: currentTime) else {
      return .invalidDecision
    }

    return nil
  }

  private func handleBlockedSideEffects(_ reason: AttentionBlockReason, selection: AttentionSelection) {
    guard isSessionValid, let activeScope = scope, selection.scope == activeScope else { return }
    let key = AttentionItemKey(kind: selection.request.kind, id: selection.request.id)
    let gen = sessionGeneration

    if reason == .expired {
      if var entry = entries[key] {
        entry.phase = .expired
        entry.revision = mintRevision()
        entries[key] = entry
      }
      terminalOutcomes[key] = .expired
      publishItems()
      if access == .full {
        scheduleApprovalReconcile(for: activeScope, generation: gen)
      }
      return
    }

    // Tapping a vanished ask's old card sends 0 and refetches the owner at most once.
    if selection.request.kind == .ask,
       access == .full,
       entries[key] == nil,
       !selection.request.ownerId.isEmpty {
      switch reason {
      case .requestNotFound, .alreadyResolved:
        scheduleTerminatedAskReconcileOnce(
          scope: activeScope,
          generation: gen,
          ownerId: selection.request.ownerId,
          askId: selection.request.id
        )
      default:
        break
      }
    }
  }

  private func applyApprovalSnapshotInternal(
    _ requests: [AttentionRequest],
    for targetScope: AttentionScope,
    sequence: Int64?,
    triggerConflictReconcile: Bool
  ) {
    guard isSessionValid, scope == targetScope else { return }
    if let sequence, let last = lastApprovalSequence, sequence < last { return }
    if let sequence { lastApprovalSequence = sequence }
    approvalStateEpoch &+= 1

    approvalLedger = OrderedLedger(requests) { $0.kind == .computer || $0.kind == .description }
    approvalsReady = true
    let hadNewConflict = rebuildApprovalEntries()
    rebuildDisplayOrder()
    publishItems()
    if hadNewConflict, triggerConflictReconcile, access == .full {
      scheduleApprovalReconcile(for: targetScope, generation: sessionGeneration)
    }
  }

  private func rebuildApprovalEntries() -> Bool {
    guard let activeScope = scope else { return false }
    let bothLoaded = approvalLedger != nil && usageLedger != nil

    var orderedKeys: [AttentionItemKey] = []
    var merged: [AttentionItemKey: (request: AttentionRequest, conflicted: Bool)] = [:]

    if let approvalLedger {
      for key in approvalLedger.order {
        guard let req = approvalLedger.byKey[key] else { continue }
        let lockKey = AttentionLockKey(scope: activeScope, kind: key.kind, id: key.id)
        if sessionTombstones.contains(lockKey) { continue }
        orderedKeys.append(key)
        switch key.kind {
        case .description:
          merged[key] = (req, false)
        case .computer:
          if bothLoaded {
            if let usageReq = usageLedger?.byKey[key] {
              merged[key] = (req, usageReq != req)
            } else {
              merged[key] = (req, true)
            }
          } else {
            merged[key] = (req, false)
          }
        case .ask:
          break
        }
      }
    }

    if let usageLedger {
      for key in usageLedger.order where key.kind == .computer && merged[key] == nil {
        guard let req = usageLedger.byKey[key] else { continue }
        let lockKey = AttentionLockKey(scope: activeScope, kind: key.kind, id: key.id)
        if sessionTombstones.contains(lockKey) { continue }
        orderedKeys.append(key)
        merged[key] = (req, bothLoaded)
      }
    }

    let existingApprovalKeys = entries.keys.filter { $0.kind == .computer || $0.kind == .description }
    for key in existingApprovalKeys where merged[key] == nil {
      entries.removeValue(forKey: key)
    }

    let currentTime = now()
    var newlyConflicted = false
    for key in orderedKeys {
      guard let candidate = merged[key] else { continue }
      let lockKey = AttentionLockKey(scope: activeScope, kind: key.kind, id: key.id)
      let isInFlight = inFlightLocks.contains(lockKey)
      let isExpiredComputer: Bool
      if case let .computer(_, _, _, expiresAt) = candidate.request.payload {
        isExpiredComputer = expiresAt <= currentTime
      } else {
        isExpiredComputer = false
      }

      let targetPhase: AttentionItemPhase
      if isInFlight {
        targetPhase = .submitting
      } else if candidate.conflicted {
        targetPhase = .conflicted
      } else if isExpiredComputer {
        targetPhase = .expired
      } else {
        targetPhase = .ready
      }

      if var existing = entries[key] {
        let wasConflicted = existing.phase == .conflicted
        if existing.request != candidate.request || existing.phase != targetPhase {
          existing.request = candidate.request
          existing.phase = targetPhase
          existing.revision = mintRevision()
          entries[key] = existing
        }
        if isExpiredComputer {
          terminalOutcomes[key] = .expired
        } else if !candidate.conflicted {
          terminalOutcomes.removeValue(forKey: key)
        } else if !wasConflicted {
          newlyConflicted = true
        }
      } else {
        entries[key] = TrackedEntry(
          request: candidate.request,
          revision: mintRevision(),
          phase: targetPhase
        )
        if isExpiredComputer {
          terminalOutcomes[key] = .expired
        } else if candidate.conflicted {
          newlyConflicted = true
        } else {
          terminalOutcomes.removeValue(forKey: key)
        }
      }
    }

    return newlyConflicted
  }

  private func rebuildOwnerQuestionEntries(ownerId: String) {
    guard let activeScope = scope else { return }
    let ledger = ownerQuestionLedgers[ownerId]
    var activeKeys: Set<AttentionItemKey> = []

    if let ledger {
      for key in ledger.order {
        guard let req = ledger.byKey[key] else { continue }
        let lockKey = AttentionLockKey(scope: activeScope, kind: .ask, id: key.id)
        if sessionTombstones.contains(lockKey) { continue }
        activeKeys.insert(key)
        let targetPhase: AttentionItemPhase = inFlightLocks.contains(lockKey) ? .submitting : .ready
        if var existing = entries[key] {
          if existing.request != req || existing.phase != targetPhase {
            existing.request = req
            existing.phase = targetPhase
            existing.revision = mintRevision()
            entries[key] = existing
          }
        } else {
          entries[key] = TrackedEntry(request: req, revision: mintRevision(), phase: targetPhase)
        }
        terminalOutcomes.removeValue(forKey: key)
      }
    }

    let existingOwnerAskKeys = entries.compactMap { key, entry -> AttentionItemKey? in
      key.kind == .ask && entry.request.ownerId == ownerId ? key : nil
    }
    for key in existingOwnerAskKeys where !activeKeys.contains(key) {
      entries.removeValue(forKey: key)
    }
  }

  /// Preserves original snapshot ordering: approval snapshot -> usage-only snapshot -> owner questions.
  private func rebuildDisplayOrder() {
    var ordered: [AttentionItemKey] = []
    var seen: Set<AttentionItemKey> = []

    if let approvalLedger {
      for key in approvalLedger.order where entries[key] != nil && seen.insert(key).inserted {
        ordered.append(key)
      }
    }
    if let usageLedger {
      for key in usageLedger.order where entries[key] != nil && seen.insert(key).inserted {
        ordered.append(key)
      }
    }
    for ownerId in ownerOrder {
      guard let ledger = ownerQuestionLedgers[ownerId] else { continue }
      for key in ledger.order where entries[key] != nil && seen.insert(key).inserted {
        ordered.append(key)
      }
    }
    displayOrder = ordered
  }

  private func removeCompletedEntry(key: AttentionItemKey, ownerId: String) {
    entries.removeValue(forKey: key)
    displayOrder.removeAll { $0 == key }
    switch key.kind {
    case .computer:
      approvalStateEpoch &+= 1
      approvalLedger?.remove(key)
      usageLedger?.remove(key)
    case .description:
      approvalStateEpoch &+= 1
      approvalLedger?.remove(key)
    case .ask:
      ownerStateEpochs[ownerId, default: 0] &+= 1
      ownerQuestionLedgers[ownerId]?.remove(key)
    }
  }

  private func handleForbidden(for targetScope: AttentionScope, generation: UInt64) {
    guard isSessionValid, scope == targetScope, sessionGeneration == generation else { return }
    // 403 downgrades access to read-only monitoring while keeping the session logged in.
    if access != .monitoring {
      access = .monitoring
      approvalStateEpoch &+= 1
      for ownerId in ownerStateEpochs.keys {
        ownerStateEpochs[ownerId, default: 0] &+= 1
      }
      bumpAllRevisions()
    }
    publishItems()
  }

  private func handleUnauthorized(for targetScope: AttentionScope, generation: UInt64) {
    guard isSessionValid, scope == targetScope, sessionGeneration == generation else { return }
    resetSessionState()
    publishItems()
    if !unauthorizedNotifiedScopes.contains(targetScope) {
      unauthorizedNotifiedScopes.insert(targetScope)
      onUnauthorized(targetScope)
    }
  }

  private func triggerPostFailureReconcile(
    for selection: AttentionSelection,
    generation: UInt64,
    terminatedAsk: Bool
  ) {
    guard isSessionValid, scope == selection.scope, sessionGeneration == generation, access == .full else { return }
    switch selection.request.kind {
    case .computer, .description:
      scheduleApprovalReconcile(for: selection.scope, generation: generation)
    case .ask:
      if terminatedAsk {
        scheduleTerminatedAskReconcileOnce(
          scope: selection.scope,
          generation: generation,
          ownerId: selection.request.ownerId,
          askId: selection.request.id
        )
      } else {
        scheduleOwnerQuestionReconcile(for: selection.scope, generation: generation, ownerId: selection.request.ownerId)
      }
    }
  }

  private func scheduleApprovalReconcile(for targetScope: AttentionScope, generation: UInt64) {
    let taskId = UUID()
    reconciliationTasks[taskId] = Task { [weak self] in
      defer { self?.reconciliationTasks.removeValue(forKey: taskId) }
      guard let self,
            self.isSessionValid,
            self.scope == targetScope,
            self.sessionGeneration == generation,
            self.access == .full else { return }
      _ = await self.refreshApprovals()
    }
  }

  private func scheduleOwnerQuestionReconcile(for targetScope: AttentionScope, generation: UInt64, ownerId: String) {
    let taskId = UUID()
    reconciliationTasks[taskId] = Task { [weak self] in
      defer { self?.reconciliationTasks.removeValue(forKey: taskId) }
      guard let self,
            self.isSessionValid,
            self.scope == targetScope,
            self.sessionGeneration == generation,
            self.access == .full else { return }
      _ = await self.refreshOwnerQuestions(ownerId: ownerId)
    }
  }

  private func scheduleTerminatedAskReconcileOnce(
    scope targetScope: AttentionScope,
    generation: UInt64,
    ownerId: String,
    askId: String
  ) {
    let askLockKey = AttentionLockKey(scope: targetScope, kind: .ask, id: askId)
    guard !refetchedTerminatedAsks.contains(askLockKey) else { return }
    refetchedTerminatedAsks.insert(askLockKey)
    scheduleOwnerQuestionReconcile(for: targetScope, generation: generation, ownerId: ownerId)
  }

  private func resetSessionState() {
    for task in reconciliationTasks.values {
      task.cancel()
    }
    reconciliationTasks.removeAll()
    sessionGeneration &+= 1
    scope = nil
    access = nil
    isSessionValid = false
    approvalsReady = false
    approvalLedger = nil
    usageLedger = nil
    ownerOrder.removeAll()
    ownerQuestionLedgers.removeAll()
    entries.removeAll()
    displayOrder.removeAll()
    terminalOutcomes.removeAll()
    inFlightLocks.removeAll()
    sessionTombstones.removeAll()
    refetchedTerminatedAsks.removeAll()
    approvalStateEpoch &+= 1
    ownerStateEpochs.removeAll()
    lastApprovalSequence = nil
    lastUsageSequence = nil
    lastOwnerQuestionSequences.removeAll()
  }

  private func bumpAllRevisions() {
    for key in entries.keys {
      entries[key]?.revision = mintRevision()
    }
  }

  private func mintRevision() -> Int64 {
    nextRevision &+= 1
    return nextRevision
  }

  private func makeItemState(entry: TrackedEntry, currentTime: Int64) -> AttentionItemState? {
    guard let scope, isSessionValid else { return nil }
    let selection = AttentionSelection(scope: scope, request: entry.request, revision: entry.revision)
    let isExpiredComputer: Bool
    if case let .computer(_, _, _, expiresAt) = entry.request.payload {
      isExpiredComputer = expiresAt <= currentTime
    } else {
      isExpiredComputer = false
    }
    let effectivePhase: AttentionItemPhase = (entry.phase == .ready && isExpiredComputer) ? .expired : entry.phase
    let canSubmit = access == .full && effectivePhase == .ready && isRequestActionable(entry.request, now: currentTime)
    return AttentionItemState(selection: selection, phase: effectivePhase, canSubmit: canSubmit)
  }

  private func isRequestActionable(_ request: AttentionRequest, now currentTime: Int64) -> Bool {
    guard !request.id.isEmpty, !request.ownerId.isEmpty else { return false }
    switch request.payload {
    case let .computer(objectiveId, tools, requestedBy, expiresAt):
      return !objectiveId.isEmpty && !tools.isEmpty && !requestedBy.isEmpty && expiresAt > currentTime
    case let .description(proposerId, before, _, _):
      return !proposerId.isEmpty && before != nil
    case let .ask(_, questions):
      return (1...4).contains(questions.count) && Set(questions.map(\.id)).count == questions.count
    }
  }

  private func publishItems() {
    let currentTime = now()
    items = displayOrder.compactMap { key in
      guard let entry = entries[key] else { return nil }
      return makeItemState(entry: entry, currentTime: currentTime)
    }
  }
}
