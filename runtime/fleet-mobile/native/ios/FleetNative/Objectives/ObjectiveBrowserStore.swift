import Foundation

// MARK: - Load & Security Errors

enum ObjectiveLoadError: Error, Equatable, Sendable {
  case client(ConsoleClientError)
  case httpStatus(Int)
  case invalidResponse
  case unauthorized
  case forbidden
  case commodoreMismatch
}

enum ObjectiveActionError: Error, Equatable, Sendable {
  case serverCode(String)
  case load(ObjectiveLoadError)
  case invalidInput(String)
  case partialCreate(objectiveId: String, message: String)
}

enum ObjectiveBlockReason: Equatable, Sendable {
  case unauthorized
  case forbidden
  case sessionReplaced
  case commodoreRemoved
  case commodoreMismatch
  case objectiveRemoved
}

enum ObjectiveRefreshReason: Equatable, Sendable {
  case initial
  case manual
  case feed
  case opened
  case resume
  case retry
}

// MARK: - Per-Session State Fetcher & Feed Adapter

/// Session-bound lookup for `POST /api/v1/objectives/state`.
/// Production uses `ConsoleSessionHandle.post(.objectivesState, body:)` with `.full` access gate.
typealias ObjectiveStateFetcher = @Sendable (
  _ commodoreId: String,
  _ language: String
) async throws -> ObjectiveBoardResponse

/// Session-bound lookup for `POST /api/v1/objectives/finished`.
typealias ObjectiveFinishedFetcher = @Sendable (
  _ commodoreId: String,
  _ language: String
) async throws -> [ObjectiveItem]

/// Event feed bridge wrapping `session.conversationEvents`.
/// Allows production to bind directly to `CommodoreEventHub` without opening any extra socket.
@MainActor
struct ObjectiveEventFeed {
  let isReady: @MainActor () -> Bool
  let subscribe: @MainActor (_ commodoreId: String, _ receive: @escaping @MainActor @Sendable (ConversationEvent) -> Void) -> () -> Void

  static func live(session: ConsoleSessionHandle) -> ObjectiveEventFeed {
    ObjectiveEventFeed(
      isReady: { session.conversationEvents.isReady },
      subscribe: { commodoreId, receive in
        session.conversationEvents.subscribe(commodoreId, receive: receive)
      }
    )
  }
}

enum ObjectiveStateTransport {
  /// Default session-scoped fetcher using `ConsoleSessionHandle.post(.objectivesState, body:)`.
  static func makeFetcher(session: ConsoleSessionHandle) -> ObjectiveStateFetcher {
    { commodoreId, language in
      try Task.checkCancellation()
      let isValid = await MainActor.run { session.isValid }
      guard isValid else { throw CancellationError() }
      let accessGrade = await MainActor.run { session.accessGrade }
      guard accessGrade == .full else { throw ObjectiveLoadError.forbidden }

      let requestBody = try ObjectiveStateRequest(commodoreId: commodoreId, language: language).encodeBody()
      let response: ConsoleJSONResponse
      do {
        response = try await session.post(.objectivesState, body: requestBody)
      } catch is CancellationError {
        throw CancellationError()
      } catch let clientError as ConsoleClientError {
        throw mapClientError(clientError)
      } catch {
        throw ObjectiveLoadError.client(.unreachable)
      }

      try Task.checkCancellation()
      return try decode(response)
    }
  }

  static func makeFinishedFetcher(session: ConsoleSessionHandle) -> ObjectiveFinishedFetcher {
    { commodoreId, language in
      try Task.checkCancellation()
      let isValid = await MainActor.run { session.isValid }
      guard isValid else { throw CancellationError() }
      let accessGrade = await MainActor.run { session.accessGrade }
      guard accessGrade == .full else { throw ObjectiveLoadError.forbidden }

      let payload = ObjectiveFinishedRequest(commodoreId: commodoreId, language: language)
      let requestBody = try JSONEncoder().encode(payload)
      let response: ConsoleJSONResponse
      do {
        response = try await session.post(.objectivesFinished, body: requestBody)
      } catch is CancellationError {
        throw CancellationError()
      } catch let clientError as ConsoleClientError {
        throw mapClientError(clientError)
      } catch {
        throw ObjectiveLoadError.client(.unreachable)
      }

      try Task.checkCancellation()
      switch response.status {
      case 200...299:
        do {
          return try JSONDecoder().decode(ObjectiveFinishedResponse.self, from: response.body).objectives
        } catch {
          throw ObjectiveLoadError.invalidResponse
        }
      case 401:
        throw ObjectiveLoadError.unauthorized
      case 403:
        throw ObjectiveLoadError.forbidden
      case 429:
        throw ObjectiveLoadError.client(.rateLimited(retryAfterSeconds: nil))
      case 503:
        throw ObjectiveLoadError.client(.serverBusy(retryAfterSeconds: nil))
      default:
        throw ObjectiveLoadError.httpStatus(response.status)
      }
    }
  }

  static func decode(_ response: ConsoleJSONResponse) throws -> ObjectiveBoardResponse {
    switch response.status {
    case 200...299:
      do {
        return try JSONDecoder().decode(ObjectiveBoardResponse.self, from: response.body)
      } catch {
        throw ObjectiveLoadError.invalidResponse
      }
    case 401:
      throw ObjectiveLoadError.unauthorized
    case 403:
      throw ObjectiveLoadError.forbidden
    case 429:
      throw ObjectiveLoadError.client(.rateLimited(retryAfterSeconds: nil))
    case 503:
      throw ObjectiveLoadError.client(.serverBusy(retryAfterSeconds: nil))
    default:
      throw ObjectiveLoadError.httpStatus(response.status)
    }
  }

  static func mapClientError(_ error: ConsoleClientError) -> ObjectiveLoadError {
    switch error {
    case .unauthorized, .sessionEnded:
      return .unauthorized
    case .monitoringAccessDenied:
      return .forbidden
    default:
      return .client(error)
    }
  }

  private struct SingleObjectiveResponse: Decodable, Sendable {
    let objective: ObjectiveItem
  }

  private struct ServerErrorResponse: Decodable, Sendable {
    let error: String?
  }

  private static func isValidObjectiveId(_ id: String) -> Bool {
    guard !id.isEmpty, id.count <= 128, id != ".", id != ".." else { return false }
    return id.unicodeScalars.allSatisfy { scalar in
      (scalar >= "A" && scalar <= "Z") ||
        (scalar >= "a" && scalar <= "z") ||
        (scalar >= "0" && scalar <= "9") ||
        scalar == "." || scalar == "_" || scalar == ":" || scalar == "-"
    }
  }

  /// On-demand single-objective lookup (`POST /api/v1/objectives/objective/get`) used when a direct
  /// objective link targets an objective omitted from the active board (e.g., archived objectives).
  static func fetchDirectObjective(
    session: ConsoleSessionHandle,
    target: ObjectiveTargetKey,
    strings: ObjectiveStrings = .current,
    postObjectiveGet: (@Sendable (Data) async throws -> ConsoleJSONResponse)? = nil
  ) async -> DirectObjectiveFallbackResult {
    let id = target.objectiveId.trimmingCharacters(in: .whitespacesAndNewlines)
    let owner = target.commodoreId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !owner.isEmpty, isValidObjectiveId(id) else { return .missing }
    let (isValid, accessGrade) = await MainActor.run { (session.isValid, session.accessGrade) }
    guard isValid else { return .blocked(.sessionReplaced) }
    guard accessGrade == .full else { return .blocked(.forbidden) }

    guard let body = try? JSONSerialization.data(withJSONObject: ["objectiveId": id]) else {
      return .missing
    }
    let response: ConsoleJSONResponse
    do {
      if let postObjectiveGet {
        response = try await postObjectiveGet(body)
      } else {
        response = try await session.post(.objectiveGet, body: body)
      }
    } catch is CancellationError {
      return .loading
    } catch let clientError as ConsoleClientError {
      let mapped = mapClientError(clientError)
      switch mapped {
      case .unauthorized: return .blocked(.unauthorized)
      case .forbidden: return .blocked(.forbidden)
      default: return .failed(strings.describeTransientError(mapped))
      }
    } catch {
      return .failed(strings.describeTransientError(.client(.unreachable)))
    }

    guard !Task.isCancelled else { return .loading }
    let stillValid = await MainActor.run { session.isValid }
    guard stillValid else { return .blocked(.sessionReplaced) }

    switch response.status {
    case 200...299:
      guard let decoded = try? JSONDecoder().decode(SingleObjectiveResponse.self, from: response.body) else {
        return .failed(strings.describeTransientError(.invalidResponse))
      }
      let item = decoded.objective
      guard item.id == id,
            item.commodoreId == owner,
            item.removed == nil,
            item.recorded != false else {
        return .missing
      }
      await MainActor.run {
        session.referenceModes.update(item.id, mode: item.executionMode)
      }
      return item.isArchived ? .archived(item) : .unarchived(item)
    case 401:
      return .blocked(.unauthorized)
    case 403:
      return .blocked(.forbidden)
    case 404:
      return .missing
    case 429:
      return .failed(strings.describeTransientError(.client(.rateLimited(retryAfterSeconds: nil))))
    case 503:
      return .failed(strings.describeTransientError(.client(.serverBusy(retryAfterSeconds: nil))))
    default:
      if let code = try? JSONDecoder().decode(ServerErrorResponse.self, from: response.body).error,
         code == "unknown_objective" || code == "objective_removed" {
        return .missing
      }
      return .failed(strings.describeTransientError(.httpStatus(response.status)))
    }
  }
}

enum DirectObjectiveFallbackResult: Equatable {
  case loading
  case archived(ObjectiveItem)
  case unarchived(ObjectiveItem)
  case missing
  case blocked(ObjectiveBlockReason)
  case failed(String)
}

// MARK: - Objective Browser Store

/// Manages read-only objective browsing across all commodores (Flow board) or one direct objective target
/// within a single authenticated session.
/// Enforces immediate fail-closed clearing on 401/403, session replacement, commodore removal,
/// cross-commodore mismatches, feed gaps, and deleted detail objectives.
@MainActor
final class ObjectiveBrowserStore: ObservableObject {
  enum Phase: Equatable {
    case idle
    case loading
    case reconnecting
    case loaded
    case failed(String)
    case blocked(ObjectiveBlockReason)
  }

  @Published private(set) var phase: Phase = .idle
  @Published private(set) var objectivesByCommodore: [String: [ObjectiveItem]] = [:]
  @Published private(set) var openAsksByCommodore: [String: [ObjectiveOpenAsk]] = [:]
  @Published private(set) var finishedArchivedByCommodore: [String: [ObjectiveItem]] = [:]
  @Published private(set) var finishedLoadErrorByCommodore: [String: String] = [:]
  @Published private(set) var loadingFinishedCommodoreIds: Set<String> = []
  @Published private(set) var launchAvailableByCommodore: [String: Bool] = [:]
  @Published private(set) var failedCommodoreIds: Set<String> = []
  @Published private(set) var partialError: String?
  @Published private(set) var activeTab: ObjectiveFlowColumn = .fresh
  @Published private(set) var selectedCommodoreFilterId: String? = nil
  @Published private(set) var selectedTarget: ObjectiveTargetKey?
  @Published private(set) var detailUnavailableReason: ObjectiveBlockReason?
  @Published private(set) var scrollAnchorKey: ObjectiveTargetKey?
  @Published private(set) var focusReturnKey: ObjectiveTargetKey?
  @Published private(set) var isRefreshing = false
  @Published private(set) var isMutating = false
  @Published private(set) var inlineError: String?
  @Published private(set) var lastUpdatedAt: Date?

  let initialTarget: ObjectiveTargetKey?
  let strings: ObjectiveStrings

  @Published private(set) var scope: ObjectiveSessionScope?
  private var fetcher: ObjectiveStateFetcher?
  private var asksFetcher: ObjectiveAsksFetcher?
  private var finishedFetcher: ObjectiveFinishedFetcher?
  private var eventFeed: ObjectiveEventFeed?
  private var boundSession: ConsoleSessionHandle?
  private var feedSubscriptions: [String: () -> Void] = [:]
  private var unsubscribeInvalidation: (@Sendable () -> Void)?

  private var sessionGeneration = UUID()
  private var boardFetchGeneration = UUID()
  private var ownerFetchGenerations: [String: UUID] = [:]
  private var removedCommodoreIds: Set<String> = []
  private var isFeedConnected = false
  private var isDisplaySuppressed = false
  private var boardFetchTask: Task<Void, Never>?
  private var asksFetchTask: Task<Void, Never>?
  private var ownerFetchTasks: [String: Task<Void, Never>] = [:]
  private var ownerAsksFetchTasks: [String: Task<Void, Never>] = [:]
  private var ownerFinishedFetchTasks: [String: Task<Void, Never>] = [:]
  private var ownerCoalesceTasks: [String: Task<Void, Never>] = [:]
  private let maxConcurrency: Int
  private let coalesceDelayNanoseconds: UInt64
  private let onAuthBlocked: (@MainActor (ObjectiveBlockReason) -> Void)?

  init(
    initialTarget: ObjectiveTargetKey? = nil,
    initialCommodoreFilterId: String? = nil,
    strings: ObjectiveStrings = .current,
    maxConcurrency: Int = 3,
    coalesceDelayNanoseconds: UInt64 = 120_000_000,
    onAuthBlocked: (@MainActor (ObjectiveBlockReason) -> Void)? = nil
  ) {
    self.initialTarget = initialTarget
    self.selectedTarget = initialTarget
    self.selectedCommodoreFilterId = initialTarget == nil ? initialCommodoreFilterId : nil
    self.strings = strings
    self.maxConcurrency = max(1, maxConcurrency)
    self.coalesceDelayNanoseconds = coalesceDelayNanoseconds
    self.onAuthBlocked = onAuthBlocked
  }

  deinit {
    boardFetchTask?.cancel()
    asksFetchTask?.cancel()
    ownerFetchTasks.values.forEach { $0.cancel() }
    ownerAsksFetchTasks.values.forEach { $0.cancel() }
    ownerFinishedFetchTasks.values.forEach { $0.cancel() }
    ownerCoalesceTasks.values.forEach { $0.cancel() }
    unsubscribeInvalidation?()
  }

  // MARK: - Derived Board Projections

  var isDirectDetailMode: Bool { initialTarget != nil }

  var isContentHidden: Bool {
    if isDisplaySuppressed { return true }
    switch phase {
    case .reconnecting, .blocked:
      return true
    case .idle, .loading, .loaded, .failed:
      return false
    }
  }

  var rosterCommodores: [CommodoreSummary] {
    (scope?.commodores ?? []).filter { !removedCommodoreIds.contains($0.commodoreId) }
  }

  /// All active-listed objectives across the current roster (or direct target owner), sorted in Flow order.
  var allObjectives: [ObjectiveItem] {
    guard !isContentHidden, let scope else { return [] }
    let allowedIds = Set(targetCommodoreIds(for: scope))
    var combined: [ObjectiveItem] = []
    for cid in targetCommodoreIds(for: scope) where allowedIds.contains(cid) {
      if let rows = objectivesByCommodore[cid] {
        combined.append(contentsOf: rows)
      }
    }
    return combined
  }

  /// All unsettled commodore asks across the current roster, hidden when content is suppressed/blocked.
  var allOpenAsks: [ObjectiveOpenAsk] {
    guard !isContentHidden, let scope else { return [] }
    let allowedIds = Set(targetCommodoreIds(for: scope))
    var combined: [ObjectiveOpenAsk] = []
    for cid in targetCommodoreIds(for: scope) where allowedIds.contains(cid) {
      if let rows = openAsksByCommodore[cid] {
        combined.append(contentsOf: rows)
      }
    }
    return combined
  }

  /// Single-pass triage snapshot (asks + triage objectives + counts + per-commodore counts).
  func triageSnapshot(
    filter: ObjectiveBoardFilter,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> ObjectiveTriageSnapshot {
    ObjectiveTriageQueue.buildSnapshot(
      allObjectives: allObjectives,
      allAsks: allOpenAsks,
      filter: filter,
      commodoreName: { [weak self] cid in
        self?.scope?.commodoreName(for: cid) ?? cid
      },
      today: today
    )
  }

  /// Objectives after applying an explicit per-screen commodore filter (`nil` = all commodores).
  func filteredObjectives(commodoreFilterId: String?) -> [ObjectiveItem] {
    let base = allObjectives
    guard let filterId = commodoreFilterId else { return base }
    return base.filter { $0.commodoreId == filterId }
  }

  func filteredObjectives(
    filter: ObjectiveBoardFilter,
    ignoreCommodoreFilter: Bool = false,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> [ObjectiveItem] {
    let base = allObjectives
    guard filter.isActive else { return base }
    return base.filter { item in
      let ownerName = scope?.commodoreName(for: item.commodoreId) ?? item.commodoreId
      return filter.matches(
        objective: item,
        commodoreName: ownerName,
        today: today,
        ignoreCommodoreFilter: ignoreCommodoreFilter
      )
    }
  }

  func objectives(
    in column: ObjectiveFlowColumn,
    filter: ObjectiveBoardFilter,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> [ObjectiveItem] {
    filteredObjectives(filter: filter, today: today)
      .filter { $0.flowColumn == column }
      .sorted(by: ObjectiveItem.flowSortOrder)
  }

  func count(
    in column: ObjectiveFlowColumn,
    filter: ObjectiveBoardFilter,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> Int {
    filteredObjectives(filter: filter, today: today)
      .reduce(0) { $0 + ($1.flowColumn == column ? 1 : 0) }
  }

  /// Single-pass objective counts per commodore (respecting quick conditions & search, ignoring commodore selection).
  func commodoreObjectiveCounts(
    filter: ObjectiveBoardFilter,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> [String: Int] {
    var counts: [String: Int] = [:]
    for item in filteredObjectives(filter: filter, ignoreCommodoreFilter: true, today: today) {
      counts[item.commodoreId, default: 0] += 1
    }
    return counts
  }

  /// Single-pass counts for the 3 quick conditions within the current commodore + search scope.
  func quickConditionCounts(
    filter: ObjectiveBoardFilter,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> (attention: Int, due: Int, overdue: Int) {
    var baseFilter = filter
    baseFilter.onlyAttention = false
    baseFilter.onlyDue = false
    baseFilter.onlyOverdue = false
    var attention = 0
    var due = 0
    var overdue = 0
    for item in filteredObjectives(filter: baseFilter, today: today) {
      if item.needsAttention(today: today) { attention += 1 }
      if item.hasDueDate { due += 1 }
      if item.isOverdue(today: today) { overdue += 1 }
    }
    return (attention, due, overdue)
  }

  func objectives(in column: ObjectiveFlowColumn, commodoreFilterId: String?) -> [ObjectiveItem] {
    filteredObjectives(commodoreFilterId: commodoreFilterId)
      .filter { $0.flowColumn == column }
      .sorted(by: ObjectiveItem.flowSortOrder)
  }

  func count(in column: ObjectiveFlowColumn, commodoreFilterId: String?) -> Int {
    filteredObjectives(commodoreFilterId: commodoreFilterId)
      .reduce(0) { $0 + ($1.flowColumn == column ? 1 : 0) }
  }

  /// Objectives after applying the current commodore filter (all commodores when `selectedCommodoreFilterId == nil`).
  var filteredObjectives: [ObjectiveItem] {
    filteredObjectives(commodoreFilterId: selectedCommodoreFilterId)
  }

  func objectives(in column: ObjectiveFlowColumn) -> [ObjectiveItem] {
    objectives(in: column, commodoreFilterId: selectedCommodoreFilterId)
  }

  func count(in column: ObjectiveFlowColumn) -> Int {
    count(in: column, commodoreFilterId: selectedCommodoreFilterId)
  }

  /// The bound session for read-only lookups on the detail (e.g. a waiting session's last question).
  /// `nil` once the session is invalid, narrowed or replaced.
  var detailSession: ConsoleSessionHandle? {
    guard let session = boundSession, session.isValid, session.accessGrade == .full,
          session.sessionKey == scope?.sessionKey, !isContentHidden else { return nil }
    return session
  }

  var canWriteToSession: Bool {
    guard !isContentHidden, let session = boundSession, session.isValid,
          session.accessGrade == .full, session.sessionKey == scope?.sessionKey else {
      return false
    }
    if case .blocked = phase { return false }
    return true
  }

  func isLaunchAvailable(for commodoreId: String) -> Bool {
    launchAvailableByCommodore[commodoreId] ?? false
  }

  func objective(for target: ObjectiveTargetKey) -> ObjectiveItem? {
    guard !isContentHidden, let scope else { return nil }
    let allowed = Set(targetCommodoreIds(for: scope))
    guard allowed.contains(target.commodoreId) else { return nil }
    return objectivesByCommodore[target.commodoreId]?.first {
      $0.id == target.objectiveId && $0.commodoreId == target.commodoreId && $0.isActiveListed
    }
  }

  var selectedObjective: ObjectiveItem? {
    guard let selectedTarget else { return nil }
    return objective(for: selectedTarget)
  }

  // MARK: - Binding & Teardown

  /// Binds directly to a live `ConsoleSessionHandle`, roster commodores, and the shared `conversationEvents` hub.
  func bind(
    session: ConsoleSessionHandle?,
    commodores: [CommodoreSummary]
  ) {
    guard let session, session.isValid else {
      invalidateSession()
      return
    }
    let nextScope = ObjectiveSessionScope(
      activeConsoleId: session.activeConsoleId,
      accountKey: session.accountKey,
      sessionKey: session.sessionKey,
      accessGrade: session.accessGrade,
      commodores: commodores
    )
    let isSameHandle = (boundSession === session)
    if let current = scope, current.isSameSessionBoundary(as: nextScope), isSameHandle {
      updateRosterWithinSameSession(nextScope)
      return
    }
    boundSession = session
    rebind(
      scope: nextScope,
      fetcher: ObjectiveStateTransport.makeFetcher(session: session),
      eventFeed: .live(session: session),
      asksFetcher: ObjectiveAsksTransport.makeFetcher(session: session),
      finishedFetcher: ObjectiveStateTransport.makeFinishedFetcher(session: session),
      registerInvalidation: { handler in
        session.onInvalidate(handler)
      }
    )
  }

  /// Binds with injected fetcher and event feed (used by both production and tests).
  func rebind(
    scope nextScope: ObjectiveSessionScope?,
    fetcher nextFetcher: ObjectiveStateFetcher?,
    eventFeed nextFeed: ObjectiveEventFeed? = nil,
    asksFetcher nextAsksFetcher: ObjectiveAsksFetcher? = nil,
    finishedFetcher nextFinishedFetcher: ObjectiveFinishedFetcher? = nil,
    registerInvalidation: ((@escaping @Sendable () -> Void) -> @Sendable () -> Void)? = nil
  ) {
    let hadPrevious = (scope != nil)
    if let current = scope, let nextScope, current.isSameSessionBoundary(as: nextScope) {
      if let nextFetcher { fetcher = nextFetcher }
      if let nextAsksFetcher { asksFetcher = nextAsksFetcher }
      if let nextFinishedFetcher { finishedFetcher = nextFinishedFetcher }
      updateRosterWithinSameSession(nextScope)
      return
    }

    // Synchronous fail-closed reset on any session/console/account change.
    tearDownSubscriptionsAndTasks()
    sessionGeneration = UUID()
    boardFetchGeneration = UUID()
    ownerFetchGenerations.removeAll()
    removedCommodoreIds.removeAll()
    isFeedConnected = false
    isDisplaySuppressed = false
    objectivesByCommodore = [:]
    openAsksByCommodore = [:]
    finishedArchivedByCommodore = [:]
    finishedLoadErrorByCommodore = [:]
    loadingFinishedCommodoreIds = []
    launchAvailableByCommodore = [:]
    failedCommodoreIds = []
    partialError = nil
    inlineError = nil
    lastUpdatedAt = nil
    isRefreshing = false
    isMutating = false
    scrollAnchorKey = nil
    focusReturnKey = nil
    detailUnavailableReason = nil
    selectedTarget = initialTarget
    if initialTarget != nil {
      selectedCommodoreFilterId = nil
    } else if let filter = selectedCommodoreFilterId,
              let nextScope,
              !nextScope.commodores.contains(where: { $0.commodoreId == filter }) {
      selectedCommodoreFilterId = nil
    }

    guard let nextScope, let nextFetcher else {
      scope = nil
      fetcher = nil
      asksFetcher = nil
      finishedFetcher = nil
      eventFeed = nil
      boundSession = nil
      phase = hadPrevious ? .blocked(.sessionReplaced) : .idle
      return
    }

    scope = nextScope
    fetcher = nextFetcher
    asksFetcher = nextAsksFetcher
    finishedFetcher = nextFinishedFetcher
    eventFeed = nextFeed

    guard nextScope.accessGrade == .full else {
      blockImmediately(.forbidden)
      return
    }

    if let target = initialTarget, !nextScope.commodores.contains(where: { $0.commodoreId == target.commodoreId }) {
      blockImmediately(.commodoreRemoved)
      return
    }

    let boundGeneration = sessionGeneration
    if let registerInvalidation {
      unsubscribeInvalidation = registerInvalidation { [weak self] in
        Task { @MainActor [weak self] in
          guard let self, self.sessionGeneration == boundGeneration else { return }
          self.invalidateSession()
        }
      }
    }

    syncFeedSubscriptions(for: nextScope, sessionGeneration: boundGeneration)

    if let nextFeed {
      // Initial subscription checks `isReady` because `.opened` is not re-delivered automatically.
      if nextFeed.isReady() {
        isFeedConnected = true
        startFullFetch(reason: .initial)
      } else {
        isFeedConnected = false
        phase = .reconnecting
      }
    } else {
      isFeedConnected = true
      startFullFetch(reason: .initial)
    }
  }

  /// Called when the screen exits. Unsubscribes all feed listeners and cancels in-flight work.
  func teardown() {
    tearDownSubscriptionsAndTasks()
    sessionGeneration = UUID()
    boardFetchGeneration = UUID()
    ownerFetchGenerations.removeAll()
    isRefreshing = false
  }

  /// Immediate fail-closed block when the underlying session is invalidated or replaced.
  func invalidateSession() {
    boundSession = nil
    blockImmediately(.sessionReplaced)
  }

  // MARK: - Filter, Tab, Selection & Return Preservation

  func selectTab(_ column: ObjectiveFlowColumn) {
    activeTab = column
  }

  func selectCommodoreFilter(_ commodoreId: String?) {
    if let commodoreId, let scope, !scope.commodores.contains(where: { $0.commodoreId == commodoreId }) {
      selectedCommodoreFilterId = nil
      return
    }
    selectedCommodoreFilterId = commodoreId
  }

  func openObjective(_ target: ObjectiveTargetKey) {
    if case .blocked = phase { return }
    scrollAnchorKey = target
    focusReturnKey = target
    if objective(for: target) != nil {
      selectedTarget = target
      detailUnavailableReason = nil
    } else {
      selectedTarget = target
      detailUnavailableReason = .objectiveRemoved
    }
  }

  func returnToList() {
    guard !isDirectDetailMode else { return }
    // Preserve `activeTab`, `selectedCommodoreFilterId`, `scrollAnchorKey`, and `focusReturnKey`.
    selectedTarget = nil
    detailUnavailableReason = nil
  }

  func consumeFocusReturnKey() -> ObjectiveTargetKey? {
    let key = focusReturnKey
    focusReturnKey = nil
    return key
  }

  // MARK: - Lifecycle Actions

  func refresh(reason: ObjectiveRefreshReason = .manual) {
    guard !isDisplaySuppressed, scope != nil, fetcher != nil else { return }
    if case .blocked = phase { return }
    startFullFetch(reason: reason)
  }

  func retry() {
    guard !isDisplaySuppressed, scope != nil, fetcher != nil else { return }
    if case .blocked = phase { return }
    if !failedCommodoreIds.isEmpty && phase == .loaded {
      retryFailedCommodores()
    } else {
      startFullFetch(reason: .retry)
    }
  }

  /// Called when privacy cover, app switcher, or unverified roster temporarily suppresses display.
  /// Latches suppression, cancels in-flight fetches, and clears cached board data so `.opened`,
  /// `.objective` feed events, or manual refreshes cannot unmask stale or premature content
  /// until `handleResume()` clears the latch after foreground + roster verification.
  func handlePrivacyCover() {
    guard scope != nil else { return }
    if case .blocked = phase { return }
    isDisplaySuppressed = true
    enterGapState()
  }

  /// Clears the display-suppression latch when foreground is active and roster is verified,
  /// triggering at most one recovery fetch when the feed is ready.
  func handleResume() {
    guard scope != nil, fetcher != nil else { return }
    if case .blocked = phase { return }
    if let boundSession, !boundSession.isValid {
      invalidateSession()
      return
    }
    let wasSuppressed = isDisplaySuppressed
    isDisplaySuppressed = false
    if let eventFeed, !eventFeed.isReady() {
      isFeedConnected = false
      enterGapState()
      return
    }
    isFeedConnected = true
    if wasSuppressed || (phase != .loaded && boardFetchTask == nil) {
      startFullFetch(reason: .resume)
    }
  }

  // MARK: - Real-time Feed Handling

  func handleFeedEvent(_ event: ConversationEvent) {
    guard let scope else { return }
    if case .blocked = phase { return }

    switch event {
    case .gap:
      // Deduplicate `.gap` broadcast across multiple commodore subscriptions.
      guard isFeedConnected || phase != .reconnecting else { return }
      isFeedConnected = false
      enterGapState()

    case .opened:
      // Deduplicate `.opened` broadcast across multiple commodore subscriptions.
      guard !isFeedConnected else { return }
      isFeedConnected = true
      guard !isDisplaySuppressed else { return }
      startFullFetch(reason: .opened)

    case .data(let wire):
      guard wire.op == "removed" || wire.op == "removing" else { return }
      handleCommodoreRemoved(wire.commodoreId)

    case .agentChanged, .taskForce: break
    case .attention(let attentionEvent):
      guard !isDisplaySuppressed else { return }
      if case .commodoreState(let commodoreId, let change, let data) = attentionEvent {
        let allowed = Set(targetCommodoreIds(for: scope))
        guard allowed.contains(commodoreId),
              change == "asks" || ObjectiveAsksTransport.hasAsksField(in: data),
              let decoded = ObjectiveAsksTransport.decodeOpenAsks(from: data, expectedCommodoreId: commodoreId) else {
          return
        }
        openAsksByCommodore[commodoreId] = decoded
      }
    case .objective(let commodoreId, let objectiveId, let hidden, _):
      let allowed = Set(targetCommodoreIds(for: scope))
      guard allowed.contains(commodoreId) else { return }
      if hidden {
        // Immediately remove hidden row/detail and invalidate prior in-flight requests for this owner only.
        cancelInFlight(for: commodoreId)
        objectivesByCommodore[commodoreId]?.removeAll { $0.id == objectiveId }
        if selectedTarget == ObjectiveTargetKey(commodoreId: commodoreId, objectiveId: objectiveId) {
          detailUnavailableReason = .objectiveRemoved
        }
      }
      guard !isDisplaySuppressed else { return }
      scheduleCoalescedOwnerRefresh(commodoreId: commodoreId)
    }
  }

  // MARK: - Internal Roster & Feed Sync

  private func targetCommodoreIds(for scope: ObjectiveSessionScope) -> [String] {
    if let direct = initialTarget {
      return removedCommodoreIds.contains(direct.commodoreId) ? [] : [direct.commodoreId]
    }
    var seen = Set<String>()
    return scope.commodores.compactMap { owner in
      guard !removedCommodoreIds.contains(owner.commodoreId) else { return nil }
      return seen.insert(owner.commodoreId).inserted ? owner.commodoreId : nil
    }
  }

  private func updateRosterWithinSameSession(_ nextScope: ObjectiveSessionScope) {
    if case .blocked = phase { return }
    if let target = initialTarget, !nextScope.commodores.contains(where: { $0.commodoreId == target.commodoreId }) {
      handleCommodoreRemoved(target.commodoreId)
      return
    }
    let previousIds = Set(scope.map { targetCommodoreIds(for: $0) } ?? [])
    let nextIds = Set(targetCommodoreIds(for: nextScope))
    scope = nextScope

    let removedIds = previousIds.subtracting(nextIds)
    for id in removedIds {
      removeCommodoreState(id)
    }
    if let filter = selectedCommodoreFilterId, !nextIds.contains(filter) {
      selectedCommodoreFilterId = nil
    }

    syncFeedSubscriptions(for: nextScope, sessionGeneration: sessionGeneration)

    let addedIds = nextIds.subtracting(previousIds)
    if !addedIds.isEmpty, phase == .loaded, !isDisplaySuppressed {
      for id in addedIds {
        startOwnerFetch(commodoreId: id, reason: .feed)
      }
    }
  }

  private func syncFeedSubscriptions(for scope: ObjectiveSessionScope, sessionGeneration expected: UUID) {
    guard let eventFeed else { return }
    let desiredIds = Set(targetCommodoreIds(for: scope))
    let existingIds = Set(feedSubscriptions.keys)

    for removed in existingIds.subtracting(desiredIds) {
      feedSubscriptions.removeValue(forKey: removed)?()
    }
    for added in desiredIds.subtracting(existingIds) {
      feedSubscriptions[added] = eventFeed.subscribe(added) { [weak self] event in
        guard let self, self.sessionGeneration == expected else { return }
        self.handleFeedEvent(event)
      }
    }
  }

  private func handleCommodoreRemoved(_ commodoreId: String) {
    guard !removedCommodoreIds.contains(commodoreId) else { return }
    removedCommodoreIds.insert(commodoreId)
    removeCommodoreState(commodoreId)
    if initialTarget?.commodoreId == commodoreId {
      blockImmediately(.commodoreRemoved)
      return
    }
    if selectedTarget?.commodoreId == commodoreId {
      detailUnavailableReason = .commodoreRemoved
    }
    if selectedCommodoreFilterId == commodoreId {
      selectedCommodoreFilterId = nil
    }
  }

  private func removeCommodoreState(_ commodoreId: String) {
    cancelInFlight(for: commodoreId)
    ownerAsksFetchTasks.removeValue(forKey: commodoreId)?.cancel()
    ownerFinishedFetchTasks.removeValue(forKey: commodoreId)?.cancel()
    ownerCoalesceTasks.removeValue(forKey: commodoreId)?.cancel()
    feedSubscriptions.removeValue(forKey: commodoreId)?()
    objectivesByCommodore.removeValue(forKey: commodoreId)
    openAsksByCommodore.removeValue(forKey: commodoreId)
    finishedArchivedByCommodore.removeValue(forKey: commodoreId)
    finishedLoadErrorByCommodore.removeValue(forKey: commodoreId)
    loadingFinishedCommodoreIds.remove(commodoreId)
    launchAvailableByCommodore.removeValue(forKey: commodoreId)
    failedCommodoreIds.remove(commodoreId)
    updatePartialErrorBanner()
  }

  /// Invalidates only `commodoreId`'s in-flight requests without cancelling other commodores'
  /// active board-wide fetch.
  private func cancelInFlight(for commodoreId: String) {
    ownerFetchTasks.removeValue(forKey: commodoreId)?.cancel()
    ownerFetchGenerations[commodoreId] = UUID()
    isRefreshing = boardFetchTask != nil || !ownerFetchTasks.isEmpty
  }

  private func enterGapState() {
    boardFetchTask?.cancel()
    boardFetchTask = nil
    asksFetchTask?.cancel()
    asksFetchTask = nil
    ownerFetchTasks.values.forEach { $0.cancel() }
    ownerFetchTasks.removeAll()
    ownerAsksFetchTasks.values.forEach { $0.cancel() }
    ownerAsksFetchTasks.removeAll()
    ownerFinishedFetchTasks.values.forEach { $0.cancel() }
    ownerFinishedFetchTasks.removeAll()
    ownerCoalesceTasks.values.forEach { $0.cancel() }
    ownerCoalesceTasks.removeAll()
    boardFetchGeneration = UUID()
    ownerFetchGenerations.removeAll()
    // Clear cached board data so a partial failure after reconnect can never expose stale pre-gap items.
    objectivesByCommodore = [:]
    openAsksByCommodore = [:]
    finishedArchivedByCommodore = [:]
    finishedLoadErrorByCommodore = [:]
    loadingFinishedCommodoreIds = []
    launchAvailableByCommodore = [:]
    failedCommodoreIds = []
    partialError = nil
    inlineError = nil
    lastUpdatedAt = nil
    isRefreshing = false
    isMutating = false
    phase = .reconnecting
  }

  private func scheduleCoalescedOwnerRefresh(commodoreId: String) {
    guard !isDisplaySuppressed else { return }
    ownerCoalesceTasks[commodoreId]?.cancel()
    let expectedSession = sessionGeneration
    let delay = coalesceDelayNanoseconds
    ownerCoalesceTasks[commodoreId] = Task { [weak self] in
      if delay > 0 {
        try? await Task.sleep(nanoseconds: delay)
      }
      guard !Task.isCancelled, let self, !self.isDisplaySuppressed, self.sessionGeneration == expectedSession else { return }
      self.ownerCoalesceTasks.removeValue(forKey: commodoreId)
      self.startOwnerFetch(commodoreId: commodoreId, reason: .feed)
    }
  }

  // MARK: - Bounded-Concurrency Board Fetch & Targeted Owner Fetch

  private enum OwnerFetchOutcome: Sendable {
    case loaded(commodoreId: String, items: [ObjectiveItem], launchAvailable: Bool)
    case blocked(commodoreId: String, reason: ObjectiveBlockReason)
    case failed(commodoreId: String, error: ObjectiveLoadError)
    case cancelled
  }

  private func startFullFetch(reason: ObjectiveRefreshReason) {
    guard !isDisplaySuppressed, isFeedConnected, let currentScope = scope, let currentFetcher = fetcher else { return }
    guard currentScope.accessGrade == .full else {
      blockImmediately(.forbidden)
      return
    }

    let ownerIds = targetCommodoreIds(for: currentScope)
    boardFetchTask?.cancel()
    asksFetchTask?.cancel()
    asksFetchTask = nil
    ownerFetchTasks.values.forEach { $0.cancel() }
    ownerFetchTasks.removeAll()
    ownerAsksFetchTasks.values.forEach { $0.cancel() }
    ownerAsksFetchTasks.removeAll()
    ownerCoalesceTasks.values.forEach { $0.cancel() }
    ownerCoalesceTasks.removeAll()

    let expectedSession = sessionGeneration
    let attempt = UUID()
    boardFetchGeneration = attempt
    var ownerAttempts: [String: UUID] = [:]
    for cid in ownerIds {
      let token = UUID()
      ownerFetchGenerations[cid] = token
      ownerAttempts[cid] = token
    }
    inlineError = nil
    partialError = nil

    if ownerIds.isEmpty {
      objectivesByCommodore = [:]
      openAsksByCommodore = [:]
      failedCommodoreIds = []
      isRefreshing = false
      lastUpdatedAt = Date()
      phase = .loaded
      refreshDetailAvailability()
      return
    }

    if let currentAsksFetcher = asksFetcher {
      startFullAsksFetch(
        ownerIds: ownerIds,
        expectedSession: expectedSession,
        attempt: attempt,
        fetcher: currentAsksFetcher
      )
    }

    if objectivesByCommodore.isEmpty || phase == .reconnecting || phase == .idle {
      phase = .loading
    }
    isRefreshing = true

    let language = strings.languageCode
    let concurrency = maxConcurrency

    boardFetchTask = Task { [weak self] in
      var iterator = ownerIds.makeIterator()
      var results: [String: (items: [ObjectiveItem], launchAvailable: Bool)] = [:]
      var failures: [String: ObjectiveLoadError] = [:]
      var fatalBlock: (commodoreId: String, reason: ObjectiveBlockReason)?

      await withTaskGroup(of: OwnerFetchOutcome.self) { group in
        for _ in 0..<min(concurrency, ownerIds.count) {
          guard let cid = iterator.next() else { break }
          group.addTask {
            await Self.performOwnerFetch(commodoreId: cid, language: language, fetcher: currentFetcher)
          }
        }

        for await outcome in group {
          guard !Task.isCancelled else {
            group.cancelAll()
            return
          }
          switch outcome {
          case .loaded(let cid, let items, let launchAvailable):
            results[cid] = (items, launchAvailable)
          case .blocked(let cid, let reason):
            fatalBlock = (cid, reason)
            group.cancelAll()
            return
          case .failed(let cid, let error):
            failures[cid] = error
          case .cancelled:
            break
          }

          if let nextCid = iterator.next() {
            group.addTask {
              await Self.performOwnerFetch(commodoreId: nextCid, language: language, fetcher: currentFetcher)
            }
          }
        }
      }

      guard !Task.isCancelled,
            let self,
            !self.isDisplaySuppressed,
            self.sessionGeneration == expectedSession,
            self.boardFetchGeneration == attempt else {
        return
      }

      self.boardFetchTask = nil
      self.isRefreshing = !self.ownerFetchTasks.isEmpty

      if let fatalBlock {
        let isSessionWide = (fatalBlock.reason == .unauthorized || fatalBlock.reason == .forbidden)
        let isCurrentOwner = !self.removedCommodoreIds.contains(fatalBlock.commodoreId)
          && self.ownerFetchGenerations[fatalBlock.commodoreId] == ownerAttempts[fatalBlock.commodoreId]
        if isSessionWide || isCurrentOwner {
          self.blockImmediately(fatalBlock.reason)
          return
        }
      }

      // Apply only results whose per-owner generation was not superseded by a newer targeted fetch or removal.
      var validResults: [String: (items: [ObjectiveItem], launchAvailable: Bool)] = [:]
      for (cid, entry) in results {
        guard !self.removedCommodoreIds.contains(cid),
              self.ownerFetchGenerations[cid] == ownerAttempts[cid] else { continue }
        validResults[cid] = entry
      }
      var validFailures: [String: ObjectiveLoadError] = [:]
      for (cid, error) in failures {
        guard !self.removedCommodoreIds.contains(cid),
              self.ownerFetchGenerations[cid] == ownerAttempts[cid] else { continue }
        validFailures[cid] = error
      }

      if !validFailures.isEmpty && validResults.isEmpty && self.objectivesByCommodore.isEmpty {
        let firstError = validFailures.values.first ?? .client(.unreachable)
        let message = self.strings.describeTransientError(firstError)
        self.failedCommodoreIds = Set(validFailures.keys)
        if self.phase == .loading || self.phase == .reconnecting {
          self.phase = .failed(message)
        } else {
          self.inlineError = message
          self.phase = .loaded
        }
        return
      }

      var merged = self.objectivesByCommodore
      var mergedLaunch = self.launchAvailableByCommodore
      for (cid, entry) in validResults {
        merged[cid] = entry.items
        mergedLaunch[cid] = entry.launchAvailable
      }
      let allowed = Set(ownerIds).subtracting(self.removedCommodoreIds)
      merged = merged.filter { allowed.contains($0.key) }
      mergedLaunch = mergedLaunch.filter { allowed.contains($0.key) }

      self.objectivesByCommodore = merged
      self.launchAvailableByCommodore = mergedLaunch
      let modePairs = validResults.values.flatMap { $0.items.map { ($0.id, $0.executionMode) } }
      self.boundSession?.referenceModes.updateBatch(modePairs)
      for cid in validResults.keys {
        self.failedCommodoreIds.remove(cid)
      }
      for cid in validFailures.keys {
        self.failedCommodoreIds.insert(cid)
      }
      self.failedCommodoreIds = self.failedCommodoreIds.intersection(allowed)
      self.lastUpdatedAt = Date()
      self.phase = .loaded
      self.updatePartialErrorBanner()
      self.refreshDetailAvailability()
    }
  }

  private func retryFailedCommodores() {
    guard !isDisplaySuppressed else { return }
    let targets = Array(failedCommodoreIds)
    guard !targets.isEmpty else {
      startFullFetch(reason: .retry)
      return
    }
    for cid in targets {
      startOwnerFetch(commodoreId: cid, reason: .retry)
    }
  }

  private func startOwnerFetch(commodoreId: String, reason: ObjectiveRefreshReason) {
    guard !isDisplaySuppressed, isFeedConnected, let currentScope = scope, let currentFetcher = fetcher else { return }
    guard currentScope.accessGrade == .full else {
      blockImmediately(.forbidden)
      return
    }
    guard targetCommodoreIds(for: currentScope).contains(commodoreId) else { return }

    ownerFetchTasks[commodoreId]?.cancel()
    let expectedSession = sessionGeneration
    let attempt = UUID()
    ownerFetchGenerations[commodoreId] = attempt
    isRefreshing = true

    if let currentAsksFetcher = asksFetcher {
      startOwnerAsksFetch(
        commodoreId: commodoreId,
        expectedSession: expectedSession,
        fetcher: currentAsksFetcher
      )
    }

    let language = strings.languageCode

    ownerFetchTasks[commodoreId] = Task { [weak self] in
      let outcome = await Self.performOwnerFetch(
        commodoreId: commodoreId,
        language: language,
        fetcher: currentFetcher
      )
      guard !Task.isCancelled,
            let self,
            !self.isDisplaySuppressed,
            self.sessionGeneration == expectedSession,
            self.ownerFetchGenerations[commodoreId] == attempt else {
        return
      }
      self.ownerFetchTasks.removeValue(forKey: commodoreId)
      self.isRefreshing = self.boardFetchTask != nil || !self.ownerFetchTasks.isEmpty

      switch outcome {
      case .loaded(let cid, let items, let launchAvailable):
        self.objectivesByCommodore[cid] = items
        self.launchAvailableByCommodore[cid] = launchAvailable
        self.boundSession?.referenceModes.updateBatch(items.map { ($0.id, $0.executionMode) })
        self.failedCommodoreIds.remove(cid)
        self.inlineError = nil
        self.lastUpdatedAt = Date()
        if self.phase != .reconnecting {
          self.phase = .loaded
        }
        self.updatePartialErrorBanner()
        self.refreshDetailAvailability()

      case .blocked(_, let reason):
        self.blockImmediately(reason)

      case .failed(let cid, let error):
        self.failedCommodoreIds.insert(cid)
        self.updatePartialErrorBanner()
        if self.objectivesByCommodore.isEmpty {
          self.phase = .failed(self.strings.describeTransientError(error))
        }

      case .cancelled:
        break
      }
    }
  }

  private nonisolated static func performOwnerFetch(
    commodoreId: String,
    language: String,
    fetcher: ObjectiveStateFetcher
  ) async -> OwnerFetchOutcome {
    do {
      try Task.checkCancellation()
      let response = try await fetcher(commodoreId, language)
      try Task.checkCancellation()

      // Fail closed if any item in the response violates commodore isolation.
      if response.objectives.contains(where: { $0.commodoreId != commodoreId }) {
        return .blocked(commodoreId: commodoreId, reason: .commodoreMismatch)
      }

      let active = response.objectives.filter {
        $0.commodoreId == commodoreId && $0.isActiveListed
      }
      return .loaded(commodoreId: commodoreId, items: active, launchAvailable: response.launch?.available ?? false)
    } catch is CancellationError {
      return .cancelled
    } catch let loadError as ObjectiveLoadError {
      switch loadError {
      case .unauthorized: return .blocked(commodoreId: commodoreId, reason: .unauthorized)
      case .forbidden: return .blocked(commodoreId: commodoreId, reason: .forbidden)
      case .commodoreMismatch: return .blocked(commodoreId: commodoreId, reason: .commodoreMismatch)
      default: return .failed(commodoreId: commodoreId, error: loadError)
      }
    } catch let clientError as ConsoleClientError {
      let mapped = ObjectiveStateTransport.mapClientError(clientError)
      switch mapped {
      case .unauthorized: return .blocked(commodoreId: commodoreId, reason: .unauthorized)
      case .forbidden: return .blocked(commodoreId: commodoreId, reason: .forbidden)
      case .commodoreMismatch: return .blocked(commodoreId: commodoreId, reason: .commodoreMismatch)
      default: return .failed(commodoreId: commodoreId, error: mapped)
      }
    } catch {
      return .failed(commodoreId: commodoreId, error: .client(.unreachable))
    }
  }

  private func updatePartialErrorBanner() {
    partialError = failedCommodoreIds.isEmpty ? nil : strings.partialLoadError
  }

  private func refreshDetailAvailability() {
    guard let selectedTarget else {
      detailUnavailableReason = nil
      return
    }
    detailUnavailableReason = objective(for: selectedTarget) == nil ? .objectiveRemoved : nil
  }

  private func startFullAsksFetch(
    ownerIds: [String],
    expectedSession: UUID,
    attempt: UUID,
    fetcher: @escaping ObjectiveAsksFetcher
  ) {
    let concurrency = maxConcurrency
    asksFetchTask = Task { [weak self] in
      var iterator = ownerIds.makeIterator()
      var results: [String: [ObjectiveOpenAsk]] = [:]

      await withTaskGroup(of: (String, [ObjectiveOpenAsk]?).self) { group in
        for _ in 0..<min(concurrency, ownerIds.count) {
          guard let cid = iterator.next() else { break }
          group.addTask {
            let asks = try? await fetcher(cid)
            return (cid, asks)
          }
        }

        for await (cid, asks) in group {
          guard !Task.isCancelled else {
            group.cancelAll()
            return
          }
          if let asks {
            results[cid] = asks.filter { $0.commodoreId == cid }
          }
          if let nextCid = iterator.next() {
            group.addTask {
              let nextAsks = try? await fetcher(nextCid)
              return (nextCid, nextAsks)
            }
          }
        }
      }

      guard !Task.isCancelled,
            let self,
            !self.isDisplaySuppressed,
            self.sessionGeneration == expectedSession,
            self.boardFetchGeneration == attempt else {
        return
      }
      self.asksFetchTask = nil
      let allowed = Set(ownerIds).subtracting(self.removedCommodoreIds)
      var merged = self.openAsksByCommodore.filter { allowed.contains($0.key) }
      for (cid, asks) in results where allowed.contains(cid) {
        merged[cid] = asks
      }
      self.openAsksByCommodore = merged
    }
  }

  private func startOwnerAsksFetch(
    commodoreId: String,
    expectedSession: UUID,
    fetcher: @escaping ObjectiveAsksFetcher
  ) {
    ownerAsksFetchTasks[commodoreId]?.cancel()
    ownerAsksFetchTasks[commodoreId] = Task { [weak self] in
      let asks = try? await fetcher(commodoreId)
      guard !Task.isCancelled,
            let self,
            !self.isDisplaySuppressed,
            self.sessionGeneration == expectedSession,
            !self.removedCommodoreIds.contains(commodoreId) else {
        return
      }
      self.ownerAsksFetchTasks.removeValue(forKey: commodoreId)
      if let asks {
        self.openAsksByCommodore[commodoreId] = asks.filter { $0.commodoreId == commodoreId }
      }
    }
  }

  private func blockImmediately(_ reason: ObjectiveBlockReason) {
    tearDownSubscriptionsAndTasks()
    sessionGeneration = UUID()
    boardFetchGeneration = UUID()
    ownerFetchGenerations.removeAll()
    objectivesByCommodore = [:]
    openAsksByCommodore = [:]
    finishedArchivedByCommodore = [:]
    finishedLoadErrorByCommodore = [:]
    loadingFinishedCommodoreIds = []
    launchAvailableByCommodore = [:]
    failedCommodoreIds = []
    partialError = nil
    inlineError = nil
    isRefreshing = false
    isMutating = false
    lastUpdatedAt = nil
    scrollAnchorKey = nil
    focusReturnKey = nil
    if selectedTarget != nil {
      detailUnavailableReason = reason
    }
    phase = .blocked(reason)
    if reason == .unauthorized || reason == .forbidden {
      onAuthBlocked?(reason)
    }
  }

  private func tearDownSubscriptionsAndTasks() {
    boardFetchTask?.cancel()
    boardFetchTask = nil
    asksFetchTask?.cancel()
    asksFetchTask = nil
    ownerFetchTasks.values.forEach { $0.cancel() }
    ownerFetchTasks.removeAll()
    ownerAsksFetchTasks.values.forEach { $0.cancel() }
    ownerAsksFetchTasks.removeAll()
    ownerFinishedFetchTasks.values.forEach { $0.cancel() }
    ownerFinishedFetchTasks.removeAll()
    ownerCoalesceTasks.values.forEach { $0.cancel() }
    ownerCoalesceTasks.removeAll()
    let subscriptions = feedSubscriptions
    feedSubscriptions.removeAll()
    subscriptions.values.forEach { $0() }
    let unsubInvalid = unsubscribeInvalidation
    unsubscribeInvalidation = nil
    unsubInvalid?()
  }

  // MARK: - Archived Completed Objectives (POST /api/v1/objectives/finished, B-12)

  /// Archived completed objectives for one commodore, excluding any currently active-listed board rows.
  func archivedFinishedObjectives(for commodoreId: String) -> [ObjectiveItem] {
    guard !isContentHidden, !removedCommodoreIds.contains(commodoreId) else { return [] }
    let activeIds = Set((objectivesByCommodore[commodoreId] ?? []).map(\.id))
    return (finishedArchivedByCommodore[commodoreId] ?? []).filter { item in
      item.commodoreId == commodoreId
        && item.isDone
        && item.isArchived
        && item.removed == nil
        && !activeIds.contains(item.id)
    }
  }

  func loadFinishedObjectives(commodoreId: String, force: Bool = false) {
    guard !isDisplaySuppressed,
          let currentScope = scope,
          currentScope.accessGrade == .full,
          let currentFetcher = finishedFetcher,
          !removedCommodoreIds.contains(commodoreId),
          currentScope.commodores.contains(where: { $0.commodoreId == commodoreId }) else {
      return
    }
    if case .blocked = phase { return }
    if !force && finishedArchivedByCommodore[commodoreId] != nil && finishedLoadErrorByCommodore[commodoreId] == nil {
      return
    }
    ownerFinishedFetchTasks[commodoreId]?.cancel()
    loadingFinishedCommodoreIds.insert(commodoreId)
    finishedLoadErrorByCommodore.removeValue(forKey: commodoreId)
    let expectedSession = sessionGeneration
    let language = strings.languageCode

    ownerFinishedFetchTasks[commodoreId] = Task { [weak self] in
      do {
        let items = try await currentFetcher(commodoreId, language)
        guard !Task.isCancelled,
              let self,
              !self.isDisplaySuppressed,
              self.sessionGeneration == expectedSession,
              !self.removedCommodoreIds.contains(commodoreId) else {
          return
        }
        self.ownerFinishedFetchTasks.removeValue(forKey: commodoreId)
        self.loadingFinishedCommodoreIds.remove(commodoreId)
        var seen = Set<String>()
        let filtered = items
          .filter { item in
            item.commodoreId == commodoreId
              && item.isDone
              && item.isArchived
              && item.removed == nil
              && seen.insert(item.id).inserted
          }
          .sorted(by: ObjectiveItem.flowSortOrder)
        self.finishedArchivedByCommodore[commodoreId] = filtered
        self.finishedLoadErrorByCommodore.removeValue(forKey: commodoreId)
        self.boundSession?.referenceModes.updateBatch(filtered.map { ($0.id, $0.executionMode) })
      } catch is CancellationError {
        return
      } catch let loadError as ObjectiveLoadError {
        guard !Task.isCancelled,
              let self,
              self.sessionGeneration == expectedSession else {
          return
        }
        self.ownerFinishedFetchTasks.removeValue(forKey: commodoreId)
        self.loadingFinishedCommodoreIds.remove(commodoreId)
        if loadError == .unauthorized {
          self.blockImmediately(.unauthorized)
        } else if loadError == .forbidden {
          self.blockImmediately(.forbidden)
        } else {
          self.finishedLoadErrorByCommodore[commodoreId] = self.strings.describeTransientError(loadError)
        }
      } catch {
        guard !Task.isCancelled,
              let self,
              self.sessionGeneration == expectedSession else {
          return
        }
        self.ownerFinishedFetchTasks.removeValue(forKey: commodoreId)
        self.loadingFinishedCommodoreIds.remove(commodoreId)
        self.finishedLoadErrorByCommodore[commodoreId] = self.strings.describeTransientError(.client(.unreachable))
      }
    }
  }

  // MARK: - Objective Write Actions

  func createObjective(
    commodoreId: String,
    theaterId: String,
    title: String,
    note: String = "",
    dueDate: String? = nil,
    launchMode: ObjectiveCreateLaunchMode = .registerOnly,
    existingObjectiveId: String? = nil
  ) async throws -> ObjectiveTargetKey {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanCommodoreId = commodoreId.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanTheaterId = theaterId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanTitle.isEmpty, !cleanCommodoreId.isEmpty, !cleanTheaterId.isEmpty else {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let objectiveId: String
    if let existing = existingObjectiveId?.trimmingCharacters(in: .whitespacesAndNewlines), !existing.isEmpty {
      objectiveId = existing
    } else {
      let createPayload = ObjectiveRecordCreateRequest(
        commodoreId: cleanCommodoreId,
        theaterId: cleanTheaterId,
        title: cleanTitle,
        language: strings.languageCode
      )
      let createdData = try await performWrite(
        route: .objectiveCreate,
        body: createPayload,
        commodoreId: cleanCommodoreId,
        refreshAfter: false
      )
      let created: ObjectiveRecordCreateResponse
      do {
        created = try JSONDecoder().decode(ObjectiveRecordCreateResponse.self, from: createdData)
      } catch {
        throw ObjectiveActionError.load(.invalidResponse)
      }
      objectiveId = created.objectiveRecord.id
    }
    let cleanNote = note.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanDue = dueDate?.trimmingCharacters(in: .whitespacesAndNewlines)
    let duePatch: ObjectiveNullablePatch<String>
    if let cleanDue, !cleanDue.isEmpty {
      duePatch = .set(cleanDue)
    } else if existingObjectiveId != nil {
      duePatch = .clear
    } else {
      duePatch = .omit
    }
    let shouldPatch = existingObjectiveId != nil || !cleanNote.isEmpty || (cleanDue?.isEmpty == false)
    if shouldPatch {
      let patchPayload = ObjectivePatchRequest(
        objectiveId: objectiveId,
        patch: ObjectivePatchPayload(
          title: existingObjectiveId != nil ? cleanTitle : nil,
          note: cleanNote,
          dueDate: duePatch
        ),
        language: strings.languageCode
      )
      do {
        _ = try await performWrite(
          route: .objectivePatch,
          body: patchPayload,
          commodoreId: cleanCommodoreId,
          refreshAfter: launchMode == .registerOnly
        )
      } catch let actionError as ObjectiveActionError {
        throw ObjectiveActionError.partialCreate(
          objectiveId: objectiveId,
          message: strings.describeActionError(actionError)
        )
      }
    }

    let targetKey = ObjectiveTargetKey(commodoreId: cleanCommodoreId, objectiveId: objectiveId)
    switch launchMode {
    case .registerOnly:
      if !shouldPatch {
        startOwnerFetch(commodoreId: cleanCommodoreId, reason: .manual)
      }
    case .plan:
      do {
        try await requestPlan(target: targetKey, context: nil)
      } catch let actionError as ObjectiveActionError {
        startOwnerFetch(commodoreId: cleanCommodoreId, reason: .manual)
        throw ObjectiveActionError.partialCreate(
          objectiveId: objectiveId,
          message: strings.describeActionError(actionError)
        )
      }
    case .commence:
      do {
        _ = try await commenceObjective(target: targetKey, context: nil)
      } catch let actionError as ObjectiveActionError {
        startOwnerFetch(commodoreId: cleanCommodoreId, reason: .manual)
        throw ObjectiveActionError.partialCreate(
          objectiveId: objectiveId,
          message: strings.describeActionError(actionError)
        )
      }
    }
    return targetKey
  }

  func patchObjective(
    target: ObjectiveTargetKey,
    title: String? = nil,
    note: String? = nil,
    today: Bool? = nil,
    dueDate: ObjectiveNullablePatch<String> = .omit
  ) async throws {
    let trimmedTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let trimmedTitle, trimmedTitle.isEmpty {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let payload = ObjectivePatchRequest(
      objectiveId: target.objectiveId,
      patch: ObjectivePatchPayload(title: trimmedTitle, note: note, today: today, dueDate: dueDate),
      language: strings.languageCode
    )
    _ = try await performWrite(route: .objectivePatch, body: payload, commodoreId: target.commodoreId)
  }

  // MARK: - Brief Image Attachments (B-23)

  func uploadObjectiveAttachment(
    target: ObjectiveTargetKey,
    name: String,
    data: Data,
    mimeType: String
  ) async throws {
    guard !isMutating else {
      throw ObjectiveActionError.serverCode("objective_busy")
    }
    guard !isDisplaySuppressed, let currentScope = scope, let session = boundSession else {
      throw ObjectiveActionError.load(.unauthorized)
    }
    if case .blocked(let reason) = phase {
      throw ObjectiveActionError.load(reason == .forbidden ? .forbidden : .unauthorized)
    }
    guard session.isValid, session.sessionKey == currentScope.sessionKey else {
      invalidateSession()
      throw ObjectiveActionError.load(.unauthorized)
    }
    guard session.accessGrade == .full else {
      blockImmediately(.forbidden)
      throw ObjectiveActionError.load(.forbidden)
    }
    guard !removedCommodoreIds.contains(target.commodoreId),
          currentScope.commodores.contains(where: { $0.commodoreId == target.commodoreId }) else {
      throw ObjectiveActionError.load(.commodoreMismatch)
    }

    let expectedGeneration = sessionGeneration
    isMutating = true
    defer {
      if sessionGeneration == expectedGeneration {
        isMutating = false
      }
    }

    let response: ConsoleJSONResponse
    do {
      response = try await session.uploadObjectiveAttachment(
        objectiveId: target.objectiveId,
        name: name,
        data: data,
        mimeType: mimeType
      )
    } catch is CancellationError {
      throw CancellationError()
    } catch let validationError as AttachmentValidationError {
      switch validationError {
      case .byteBudgetExceeded:
        throw ObjectiveActionError.serverCode("attachment_too_large")
      case .unsupportedFormat, .emptyData:
        throw ObjectiveActionError.serverCode("attachment_unsupported")
      default:
        throw ObjectiveActionError.load(.client(.unreachable))
      }
    } catch let clientError as ConsoleClientError {
      let mapped = ObjectiveStateTransport.mapClientError(clientError)
      if mapped == .unauthorized {
        blockImmediately(.unauthorized)
      } else if mapped == .forbidden {
        blockImmediately(.forbidden)
      }
      throw ObjectiveActionError.load(mapped)
    } catch {
      throw ObjectiveActionError.load(.client(.unreachable))
    }

    guard sessionGeneration == expectedGeneration, session.isValid else {
      throw CancellationError()
    }

    switch response.status {
    case 200...299:
      startOwnerFetch(commodoreId: target.commodoreId, reason: .manual)
    case 401:
      blockImmediately(.unauthorized)
      throw ObjectiveActionError.load(.unauthorized)
    case 403:
      blockImmediately(.forbidden)
      throw ObjectiveActionError.load(.forbidden)
    case 413:
      throw ObjectiveActionError.serverCode("attachment_too_large")
    case 429:
      throw ObjectiveActionError.load(.client(.rateLimited(retryAfterSeconds: nil)))
    case 503:
      throw ObjectiveActionError.load(.client(.serverBusy(retryAfterSeconds: nil)))
    default:
      if let errorBody = try? JSONDecoder().decode(ObjectiveServerErrorBody.self, from: response.body),
         let code = errorBody.error?.trimmingCharacters(in: .whitespacesAndNewlines),
         !code.isEmpty {
        throw ObjectiveActionError.serverCode(code)
      }
      throw ObjectiveActionError.load(.httpStatus(response.status))
    }
  }

  func removeObjectiveAttachment(target: ObjectiveTargetKey, attachmentId: String) async throws {
    let payload = ObjectiveAttachmentRemoveRequest(
      objectiveId: target.objectiveId,
      attachmentId: attachmentId,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .attachmentRemove, body: payload, commodoreId: target.commodoreId)
  }

  func requestPlan(target: ObjectiveTargetKey, context: String? = nil) async throws {
    let payload = ObjectiveContextRequest(
      objectiveId: target.objectiveId,
      context: context,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .objectivePlanRequest, body: payload, commodoreId: target.commodoreId)
  }

  func commenceObjective(target: ObjectiveTargetKey, context: String? = nil) async throws -> [String] {
    let payload = ObjectiveContextRequest(
      objectiveId: target.objectiveId,
      context: context,
      language: strings.languageCode
    )
    let data = try await performWrite(route: .commanderStart, body: payload, commodoreId: target.commodoreId)
    let decoded = try? JSONDecoder().decode(ObjectiveStartResponse.self, from: data)
    return decoded?.failed?.map(\.role) ?? []
  }

  func steerObjective(target: ObjectiveTargetKey, context: String? = nil) async throws {
    let payload = ObjectiveContextRequest(
      objectiveId: target.objectiveId,
      context: context,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .commanderSteer, body: payload, commodoreId: target.commodoreId)
  }

  func stopObjective(target: ObjectiveTargetKey) async throws {
    let payload = ObjectiveRefRequest(objectiveId: target.objectiveId, language: strings.languageCode)
    _ = try await performWrite(route: .commanderStop, body: payload, commodoreId: target.commodoreId)
  }

  func handOffObjective(target: ObjectiveTargetKey) async throws {
    let payload = ObjectiveRefRequest(objectiveId: target.objectiveId, language: strings.languageCode)
    _ = try await performWrite(route: .objectiveHandOff, body: payload, commodoreId: target.commodoreId)
  }

  func completeObjective(
    target: ObjectiveTargetKey,
    undone: Bool? = nil,
    batchId: String? = nil,
    followups: [ObjectiveFollowupSelection]? = nil
  ) async throws {
    let payload = ObjectiveCompleteRequest(
      objectiveId: target.objectiveId,
      undone: undone,
      batchId: batchId,
      followups: followups,
      language: strings.languageCode
    )
    do {
      _ = try await performWrite(route: .objectiveComplete, body: payload, commodoreId: target.commodoreId)
    } catch let error as ObjectiveActionError {
      if case .serverCode("followup_changed") = error {
        refresh(reason: .manual)
      }
      throw error
    }
  }

  func extendObjective(target: ObjectiveTargetKey, context: String) async throws {
    let trimmed = context.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let payload = ObjectiveExtendRequest(
      objectiveId: target.objectiveId,
      context: trimmed,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .objectiveExtend, body: payload, commodoreId: target.commodoreId)
  }

  func archiveObjective(target: ObjectiveTargetKey) async throws {
    let payload = ObjectiveArchiveRequest(objectiveId: target.objectiveId, language: strings.languageCode)
    _ = try await performWrite(route: .objectiveArchive, body: payload, commodoreId: target.commodoreId)
  }

  func approveCriterionProposal(target: ObjectiveTargetKey, proposalId: String) async throws {
    let payload = ObjectiveProposalActionRequest(
      objectiveId: target.objectiveId,
      proposalId: proposalId,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .criterionApprove, body: payload, commodoreId: target.commodoreId)
  }

  func approveAllCriterionProposals(target: ObjectiveTargetKey) async throws {
    let payload = ObjectiveRefRequest(objectiveId: target.objectiveId, language: strings.languageCode)
    _ = try await performWrite(route: .criterionApproveAll, body: payload, commodoreId: target.commodoreId)
  }

  func rejectCriterionProposal(target: ObjectiveTargetKey, proposalId: String) async throws {
    let payload = ObjectiveProposalActionRequest(
      objectiveId: target.objectiveId,
      proposalId: proposalId,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .criterionReject, body: payload, commodoreId: target.commodoreId)
  }

  func annotateCriterionProposal(
    target: ObjectiveTargetKey,
    proposalId: String,
    annotation: String
  ) async throws {
    let payload = ObjectiveCriterionAnnotateRequest(
      objectiveId: target.objectiveId,
      proposalId: proposalId,
      annotation: annotation,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .criterionAnnotate, body: payload, commodoreId: target.commodoreId)
  }

  func returnPersonHold(target: ObjectiveTargetKey, holdTarget: String) async throws {
    let payload = ObjectivePersonHoldReturnRequest(
      objectiveId: target.objectiveId,
      target: holdTarget,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .personHoldReturn, body: payload, commodoreId: target.commodoreId)
  }

  func adoptFollowups(
    target: ObjectiveTargetKey,
    batchId: String,
    followups: [ObjectiveFollowupSelection]
  ) async throws {
    guard !followups.isEmpty else {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let payload = ObjectiveFollowupAdoptRequest(
      objectiveId: target.objectiveId,
      batchId: batchId,
      followups: followups,
      language: strings.languageCode
    )
    do {
      _ = try await performWrite(route: .followupAdopt, body: payload, commodoreId: target.commodoreId)
    } catch let error as ObjectiveActionError {
      if case .serverCode("followup_changed") = error {
        refresh(reason: .manual)
      }
      throw error
    }
  }

  func discardFollowup(target: ObjectiveTargetKey, candidateId: String) async throws {
    let payload = ObjectiveFollowupDiscardRequest(
      objectiveId: target.objectiveId,
      candidateId: candidateId,
      language: strings.languageCode
    )
    do {
      _ = try await performWrite(route: .followupDiscard, body: payload, commodoreId: target.commodoreId)
    } catch let error as ObjectiveActionError {
      if case .serverCode("followup_changed") = error {
        refresh(reason: .manual)
      }
      throw error
    }
  }

  func retryFollowup(target: ObjectiveTargetKey, batchId: String, candidateId: String) async throws {
    let payload = ObjectiveFollowupRetryRequest(
      objectiveId: target.objectiveId,
      batchId: batchId,
      candidateId: candidateId,
      language: strings.languageCode
    )
    do {
      _ = try await performWrite(route: .followupRetry, body: payload, commodoreId: target.commodoreId)
    } catch let error as ObjectiveActionError {
      if case .serverCode("followup_changed") = error {
        refresh(reason: .manual)
      }
      throw error
    }
  }

  // MARK: - Member Roster & Model Launch Actions (B-18)

  func fetchLaunchModelRoster() async throws -> [ObjectiveLaunchModelGroup] {
    guard let session = detailSession else {
      throw ObjectiveActionError.load(.unauthorized)
    }
    let response: ConsoleJSONResponse
    do {
      response = try await session.readModelRoster(target: "launch")
    } catch is CancellationError {
      throw CancellationError()
    } catch let clientError as ConsoleClientError {
      throw ObjectiveActionError.load(ObjectiveStateTransport.mapClientError(clientError))
    } catch {
      throw ObjectiveActionError.load(.client(.unreachable))
    }
    guard (200...299).contains(response.status) else {
      if response.status == 401 { throw ObjectiveActionError.load(.unauthorized) }
      if response.status == 403 { throw ObjectiveActionError.load(.forbidden) }
      throw ObjectiveActionError.load(.httpStatus(response.status))
    }
    do {
      return try ObjectiveLaunchRosterParser.parse(from: response.body)
    } catch let loadError as ObjectiveLoadError {
      throw ObjectiveActionError.load(loadError)
    } catch {
      throw ObjectiveActionError.load(.invalidResponse)
    }
  }

  func patchCommanderLaunch(
    target: ObjectiveTargetKey,
    model: String?,
    effort: String?
  ) async throws {
    let payload = ObjectivePatchRequest(
      objectiveId: target.objectiveId,
      patch: ObjectivePatchPayload(launch: ObjectiveCommanderLaunch(model: model, effort: effort)),
      language: strings.languageCode
    )
    _ = try await performWrite(route: .objectivePatch, body: payload, commodoreId: target.commodoreId)
  }

  func cancelCommanderNext(target: ObjectiveTargetKey) async throws {
    let payload = ObjectiveRefRequest(objectiveId: target.objectiveId, language: strings.languageCode)
    _ = try await performWrite(route: .commanderNextCancel, body: payload, commodoreId: target.commodoreId)
  }

  func addMember(
    target: ObjectiveTargetKey,
    role: String,
    brief: String?,
    launch: ObjectiveMemberLaunch? = nil
  ) async throws {
    let cleanRole = role.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanRole.isEmpty else {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let payload = ObjectiveMemberAddRequest(
      objectiveId: target.objectiveId,
      role: cleanRole,
      brief: brief,
      launch: launch,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .memberAdd, body: payload, commodoreId: target.commodoreId)
  }

  func patchMember(
    target: ObjectiveTargetKey,
    memberId: String,
    role: String? = nil,
    brief: ObjectiveNullablePatch<String> = .omit,
    launch: ObjectiveNullablePatch<ObjectiveMemberLaunch> = .omit
  ) async throws {
    let cleanRole = role?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let cleanRole, cleanRole.isEmpty {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }
    let payload = ObjectiveMemberPatchRequest(
      objectiveId: target.objectiveId,
      memberId: memberId,
      role: cleanRole,
      brief: brief,
      launch: launch,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .memberPatch, body: payload, commodoreId: target.commodoreId)
  }

  func cancelMemberNext(target: ObjectiveTargetKey, memberId: String) async throws {
    let payload = ObjectiveMemberRefRequest(
      objectiveId: target.objectiveId,
      memberId: memberId,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .memberNextCancel, body: payload, commodoreId: target.commodoreId)
  }

  func removeMember(target: ObjectiveTargetKey, memberId: String) async throws {
    let payload = ObjectiveMemberRefRequest(
      objectiveId: target.objectiveId,
      memberId: memberId,
      language: strings.languageCode
    )
    _ = try await performWrite(route: .memberRemove, body: payload, commodoreId: target.commodoreId)
  }

  private func performWrite<Body: Encodable>(
    route: ConsoleRoute,
    body: Body,
    commodoreId: String,
    refreshAfter: Bool = true
  ) async throws -> Data {
    guard !isMutating else {
      throw ObjectiveActionError.serverCode("objective_busy")
    }
    guard !isDisplaySuppressed, let currentScope = scope, let session = boundSession else {
      throw ObjectiveActionError.load(.unauthorized)
    }
    if case .blocked(let reason) = phase {
      throw ObjectiveActionError.load(reason == .forbidden ? .forbidden : .unauthorized)
    }
    guard session.isValid, session.sessionKey == currentScope.sessionKey else {
      invalidateSession()
      throw ObjectiveActionError.load(.unauthorized)
    }
    guard session.accessGrade == .full else {
      blockImmediately(.forbidden)
      throw ObjectiveActionError.load(.forbidden)
    }
    guard !removedCommodoreIds.contains(commodoreId),
          currentScope.commodores.contains(where: { $0.commodoreId == commodoreId }) else {
      throw ObjectiveActionError.load(.commodoreMismatch)
    }

    let requestData: Data
    do {
      requestData = try JSONEncoder().encode(body)
    } catch {
      throw ObjectiveActionError.invalidInput(strings.describeServerErrorCode("invalid_request"))
    }

    let expectedGeneration = sessionGeneration
    isMutating = true
    defer {
      if sessionGeneration == expectedGeneration {
        isMutating = false
      }
    }

    let response: ConsoleJSONResponse
    do {
      response = try await session.post(route, body: requestData)
    } catch is CancellationError {
      throw CancellationError()
    } catch let clientError as ConsoleClientError {
      let mapped = ObjectiveStateTransport.mapClientError(clientError)
      if mapped == .unauthorized {
        blockImmediately(.unauthorized)
      } else if mapped == .forbidden {
        blockImmediately(.forbidden)
      }
      throw ObjectiveActionError.load(mapped)
    } catch {
      throw ObjectiveActionError.load(.client(.unreachable))
    }

    guard sessionGeneration == expectedGeneration, session.isValid else {
      throw CancellationError()
    }

    switch response.status {
    case 200...299:
      if refreshAfter {
        startOwnerFetch(commodoreId: commodoreId, reason: .manual)
      }
      return response.body
    case 401:
      blockImmediately(.unauthorized)
      throw ObjectiveActionError.load(.unauthorized)
    case 403:
      blockImmediately(.forbidden)
      throw ObjectiveActionError.load(.forbidden)
    case 429:
      throw ObjectiveActionError.load(.client(.rateLimited(retryAfterSeconds: nil)))
    case 503:
      throw ObjectiveActionError.load(.client(.serverBusy(retryAfterSeconds: nil)))
    default:
      if let errorBody = try? JSONDecoder().decode(ObjectiveServerErrorBody.self, from: response.body),
         let code = errorBody.error?.trimmingCharacters(in: .whitespacesAndNewlines),
         !code.isEmpty {
        throw ObjectiveActionError.serverCode(code)
      }
      throw ObjectiveActionError.load(.httpStatus(response.status))
    }
  }
}
