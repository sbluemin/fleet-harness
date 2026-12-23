import Foundation

// MARK: - Open Commodore Ask Models (board triage read-only projection; Attention/* untouched)

struct ObjectiveOpenAskQuestion: Decodable, Equatable, Sendable, Identifiable {
  let id: String
  let header: String?
  let text: String
  let multiSelect: Bool

  private enum CodingKeys: String, CodingKey {
    case id, header, text, multiSelect
  }

  init(id: String, header: String? = nil, text: String, multiSelect: Bool = false) {
    self.id = id
    self.header = header
    self.text = text
    self.multiSelect = multiSelect
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    header = try container.decodeIfPresent(String.self, forKey: .header)
    text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
    multiSelect = try container.decodeIfPresent(Bool.self, forKey: .multiSelect) ?? false
  }
}

struct ObjectiveOpenAsk: Equatable, Sendable, Identifiable {
  let id: String
  let commodoreId: String
  let at: Double
  let reason: String
  let objectiveId: String?
  let objectiveTitle: String?
  let objectiveExecutionMode: String?
  let questions: [ObjectiveOpenAskQuestion]

  init(
    id: String,
    commodoreId: String,
    at: Double,
    reason: String,
    objectiveId: String?,
    objectiveTitle: String? = nil,
    objectiveExecutionMode: String? = nil,
    questions: [ObjectiveOpenAskQuestion]
  ) {
    self.id = id
    self.commodoreId = commodoreId
    self.at = at
    self.reason = reason
    self.objectiveId = objectiveId
    self.objectiveTitle = objectiveTitle
    self.objectiveExecutionMode = objectiveExecutionMode
    self.questions = questions
  }

  var stepKey: String {
    ObjectiveTriageStep.askKey(commodoreId: commodoreId, askId: id)
  }

  /// Mirrors `askOneLineSummary` in `decision-packet.tsx`.
  var oneLineSummary: String {
    if let first = questions.first?.text.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
      return first
    }
    let trimmedReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedReason.isEmpty {
      return trimmedReason
    }
    return questions.first?.header?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  var distinctReason: String? {
    let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed != oneLineSummary else { return nil }
    return trimmed
  }
}

typealias ObjectiveAsksFetcher = @Sendable (_ commodoreId: String) async throws -> [ObjectiveOpenAsk]

enum ObjectiveAsksTransport {
  private struct CommodoreStateEnvelope: Decodable {
    struct State: Decodable {
      struct Ask: Decodable {
        struct Settlement: Decodable {
          let outcome: String?
        }
        let id: String
        let at: Double?
        let reason: String?
        let objectiveId: String?
        let questions: [ObjectiveOpenAskQuestion]?
        let settled: Settlement?
      }
      let asks: [Ask]?
    }
    struct AsksMeta: Decodable {
      struct ObjectiveSummary: Decodable {
        let title: String?
        let executionMode: String?
      }
      let objectives: [String: ObjectiveSummary?]?
    }
    let commodoreId: String
    let state: State
    let asks: AsksMeta?
  }

  static func makeFetcher(session: ConsoleSessionHandle) -> ObjectiveAsksFetcher {
    { commodoreId in
      try Task.checkCancellation()
      let (isValid, accessGrade) = await MainActor.run { (session.isValid, session.accessGrade) }
      guard isValid else { throw CancellationError() }
      guard accessGrade == .full else { throw ObjectiveLoadError.forbidden }

      let body = try JSONSerialization.data(withJSONObject: ["commodoreId": commodoreId])
      let response = try await session.post(.commodoreState, body: body)
      try Task.checkCancellation()
      guard (200...299).contains(response.status) else {
        if response.status == 401 { throw ObjectiveLoadError.unauthorized }
        if response.status == 403 { throw ObjectiveLoadError.forbidden }
        throw ObjectiveLoadError.httpStatus(response.status)
      }
      guard let decoded = decodeOpenAsks(from: response.body, expectedCommodoreId: commodoreId) else {
        throw ObjectiveLoadError.commodoreMismatch
      }
      return decoded
    }
  }

  /// Decodes unsettled asks strictly enforcing `commodoreId == expectedCommodoreId`.
  static func decodeOpenAsks(from data: Data, expectedCommodoreId: String) -> [ObjectiveOpenAsk]? {
    guard !expectedCommodoreId.isEmpty,
          let envelope = try? JSONDecoder().decode(CommodoreStateEnvelope.self, from: data),
          envelope.commodoreId == expectedCommodoreId else {
      return nil
    }
    let metaObjectives = envelope.asks?.objectives ?? [:]
    return (envelope.state.asks ?? []).compactMap { ask in
      guard ask.settled == nil,
            !ask.id.isEmpty,
            let questions = ask.questions,
            !questions.isEmpty else {
        return nil
      }
      let summary = ask.objectiveId.flatMap { metaObjectives[$0] ?? nil }
      return ObjectiveOpenAsk(
        id: ask.id,
        commodoreId: expectedCommodoreId,
        at: ask.at ?? 0,
        reason: ask.reason ?? "",
        objectiveId: ask.objectiveId,
        objectiveTitle: summary?.title,
        objectiveExecutionMode: summary?.executionMode,
        questions: questions
      )
    }
  }

  static func hasAsksField(in data: Data) -> Bool {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let state = json["state"] as? [String: Any] else {
      return false
    }
    return state["asks"] != nil
  }
}

// MARK: - Triage Queue & Ordering (console-decision-rules.md §3)

struct ObjectiveTriageAskEntry: Equatable, Sendable, Identifiable {
  let ask: ObjectiveOpenAsk
  let commodoreName: String
  let objectiveTitle: String?
  var objectiveExecutionMode: String? = nil

  var id: String { ask.stepKey }
}

enum ObjectiveTriageStep: Equatable, Sendable, Identifiable {
  case ask(ObjectiveTriageAskEntry)
  case objective(ObjectiveItem)

  var id: String { key }

  var key: String {
    switch self {
    case .ask(let entry):
      return entry.ask.stepKey
    case .objective(let item):
      return Self.objectiveKey(commodoreId: item.commodoreId, objectiveId: item.id)
    }
  }

  var objectiveTargetKey: ObjectiveTargetKey? {
    if case .objective(let item) = self { return item.targetKey }
    return nil
  }

  static func askKey(commodoreId: String, askId: String) -> String {
    "ask:\(commodoreId):\(askId)"
  }

  static func objectiveKey(commodoreId: String, objectiveId: String) -> String {
    "objective:\(commodoreId):\(objectiveId)"
  }
}

struct ObjectiveTriageSnapshot: Equatable, Sendable {
  let asks: [ObjectiveTriageAskEntry]
  let objectives: [ObjectiveItem]
  let steps: [ObjectiveTriageStep]
  let unfilteredTotal: Int
  let countsByCommodore: [String: Int]

  var filteredTotal: Int { steps.count }
  var personHoldObjectives: [ObjectiveItem] { objectives.filter(\.hasLivePersonHold) }
  var attentionOnlyObjectives: [ObjectiveItem] { objectives.filter { !$0.hasLivePersonHold } }
}

enum ObjectiveTriageQueue {
  /// Filters and sorts open commodore asks per `selectTriageOpenAsks` & `console-decision-rules.md` §3:
  /// - Excluded completely when `onlyDue` or `onlyOverdue` is enabled (badge & list stay aligned)
  /// - Otherwise filtered by `selectedCommodoreIds` and `searchQuery`
  /// - Sorted by `at` ascending (oldest first), tie-broken by `id` ascending
  static func selectOpenAsks(
    _ asks: [ObjectiveOpenAsk],
    filter: ObjectiveBoardFilter,
    commodoreName: (String) -> String,
    objectiveTitle: (String, String) -> String?,
    objectiveExecutionMode: ((String, String) -> String?)? = nil,
    ignoreCommodoreFilter: Bool = false
  ) -> [ObjectiveTriageAskEntry] {
    guard !asks.isEmpty else { return [] }
    if filter.onlyDue || filter.onlyOverdue {
      return []
    }
    let query = filter.normalizedSearchQuery
    let hasCommodoreFilter = !ignoreCommodoreFilter && !filter.selectedCommodoreIds.isEmpty

    var seen = Set<String>()
    var entries: [ObjectiveTriageAskEntry] = []
    for ask in asks {
      if hasCommodoreFilter && !filter.selectedCommodoreIds.contains(ask.commodoreId) {
        continue
      }
      guard seen.insert(ask.stepKey).inserted else { continue }
      let ownerName = commodoreName(ask.commodoreId)
      let linkedTitle = ask.objectiveId.flatMap { objectiveTitle(ask.commodoreId, $0) } ?? ask.objectiveTitle
      let linkedMode = ask.objectiveId.flatMap { objectiveExecutionMode?(ask.commodoreId, $0) } ?? ask.objectiveExecutionMode
      if !query.isEmpty {
        let matches =
          ask.oneLineSummary.lowercased().contains(query) ||
          ask.reason.lowercased().contains(query) ||
          ownerName.lowercased().contains(query) ||
          (linkedTitle?.lowercased().contains(query) ?? false) ||
          ask.questions.contains { $0.text.lowercased().contains(query) }
        if !matches { continue }
      }
      entries.append(ObjectiveTriageAskEntry(
        ask: ask,
        commodoreName: ownerName,
        objectiveTitle: linkedTitle,
        objectiveExecutionMode: linkedMode
      ))
    }

    return entries.sorted { lhs, rhs in
      if lhs.ask.at != rhs.ask.at { return lhs.ask.at < rhs.ask.at }
      if lhs.ask.id != rhs.ask.id { return lhs.ask.id < rhs.ask.id }
      return lhs.ask.commodoreId < rhs.ask.commodoreId
    }
  }

  /// Selects non-archived triage objectives (`review ∪ personHolds ∪ non-done overdue`, 1 objective = 1 entry)
  /// and sorts them per `console-decision-rules.md` §3.
  static func selectTriageObjectives(
    _ objectives: [ObjectiveItem],
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> [ObjectiveItem] {
    var seen = Set<ObjectiveTargetKey>()
    var selected: [ObjectiveItem] = []
    for item in objectives where item.isTriageObjective(today: today) {
      if seen.insert(item.targetKey).inserted {
        selected.append(item)
      }
    }
    return selected.sorted { ObjectiveItem.triageSortOrder($0, $1, today: today) }
  }

  static func buildSnapshot(
    allObjectives: [ObjectiveItem],
    allAsks: [ObjectiveOpenAsk],
    filter: ObjectiveBoardFilter,
    commodoreName: (String) -> String,
    today: String = ObjectiveDueDate.localTodayIso()
  ) -> ObjectiveTriageSnapshot {
    let titleByKey = Dictionary(
      uniqueKeysWithValues: allObjectives.map { ($0.targetKey, $0.title) }
    )
    let modeByKey = Dictionary(
      uniqueKeysWithValues: allObjectives.map { ($0.targetKey, $0.executionMode) }
    )
    let lookupTitle: (String, String) -> String? = { cid, oid in
      titleByKey[ObjectiveTargetKey(commodoreId: cid, objectiveId: oid)]
    }
    let lookupMode: (String, String) -> String? = { cid, oid in
      modeByKey[ObjectiveTargetKey(commodoreId: cid, objectiveId: oid)] ?? nil
    }

    let unfilteredObjectives = selectTriageObjectives(allObjectives, today: today)
    let unfilteredAsks = selectOpenAsks(
      allAsks,
      filter: ObjectiveBoardFilter(),
      commodoreName: commodoreName,
      objectiveTitle: lookupTitle,
      objectiveExecutionMode: lookupMode
    )
    let unfilteredTotal = unfilteredObjectives.count + unfilteredAsks.count

    let allFilteredObjectives = allObjectives.filter { item in
      filter.matches(
        objective: item,
        commodoreName: commodoreName(item.commodoreId),
        today: today,
        ignoreCommodoreFilter: true
      )
    }
    let allFilteredTriageObjectives = selectTriageObjectives(allFilteredObjectives, today: today)
    let allFilteredTriageAsks = selectOpenAsks(
      allAsks,
      filter: filter,
      commodoreName: commodoreName,
      objectiveTitle: lookupTitle,
      objectiveExecutionMode: lookupMode,
      ignoreCommodoreFilter: true
    )

    var countsByCommodore: [String: Int] = [:]
    for item in allFilteredTriageObjectives {
      countsByCommodore[item.commodoreId, default: 0] += 1
    }
    for entry in allFilteredTriageAsks {
      countsByCommodore[entry.ask.commodoreId, default: 0] += 1
    }

    let matchingObjectives = filter.selectedCommodoreIds.isEmpty
      ? allFilteredTriageObjectives
      : allFilteredTriageObjectives.filter { filter.selectedCommodoreIds.contains($0.commodoreId) }
    let matchingAsks = filter.selectedCommodoreIds.isEmpty
      ? allFilteredTriageAsks
      : allFilteredTriageAsks.filter { filter.selectedCommodoreIds.contains($0.ask.commodoreId) }

    // Exact combined queue order: ① open asks -> ② triage objectives
    let steps: [ObjectiveTriageStep] =
      matchingAsks.map { .ask($0) } + matchingObjectives.map { .objective($0) }

    return ObjectiveTriageSnapshot(
      asks: matchingAsks,
      objectives: matchingObjectives,
      steps: steps,
      unfilteredTotal: unfilteredTotal,
      countsByCommodore: countsByCommodore
    )
  }

  /// Mirrors `resumeReviewKey` in `decision-packet.tsx`: starting at `index`, returns the first surviving key
  /// wrapping around to 0 at the end; `nil` if none survive.
  static func resumeReviewKey(keys: [String], index: Int, available: Set<String>) -> String? {
    let count = keys.count
    guard count > 0, !available.isEmpty else { return nil }
    let start = min(max(0, index), count - 1)
    for offset in 0..<count {
      let key = keys[(start + offset) % count]
      if available.contains(key) {
        return key
      }
    }
    return nil
  }

  /// Identifies server errors that mean the target was already resolved or removed on another device.
  static func isAlreadyResolvedError(_ error: ObjectiveActionError) -> Bool {
    switch error {
    case .serverCode(let code):
      return code == "unknown_objective"
        || code == "unknown_proposal"
        || code == "unknown_followup"
        || code == "not_in_review"
        || code == "objective_done"
        || code == "criteria_not_planning"
    case .load(.httpStatus(404)):
      return true
    default:
      return false
    }
  }
}

// MARK: - Continuous Decision Packet State Machine

@MainActor
final class ObjectiveDecisionPacketState: ObservableObject {
  static let defaultTransitionGuardNanoseconds: UInt64 = 500_000_000
  static let defaultAdvancedNoticeNanoseconds: UInt64 = 3_500_000_000

  @Published private(set) var activeStepKey: String?
  @Published private(set) var lastIndex: Int = 0
  @Published private(set) var resolvedCount: Int = 0
  @Published private(set) var advancedNotice: Bool = false
  @Published private(set) var isTransitionGuardActive: Bool = false
  @Published var isSubmitting: Bool = false

  private struct Observation {
    var key: String?
    var keys: [String]
    var index: Int
    var holdCount: Int
    var proposalCount: Int
    var awaitingReview: Bool
    var filterSignature: String
  }

  private var prev = Observation(
    key: nil,
    keys: [],
    index: 0,
    holdCount: 0,
    proposalCount: 0,
    awaitingReview: false,
    filterSignature: ""
  )

  private let transitionGuardNanoseconds: UInt64
  private let advancedNoticeNanoseconds: UInt64
  private var guardTask: Task<Void, Never>?
  private var noticeTask: Task<Void, Never>?
  private var guardToken = UUID()

  init(
    transitionGuardNanoseconds: UInt64 = defaultTransitionGuardNanoseconds,
    advancedNoticeNanoseconds: UInt64 = defaultAdvancedNoticeNanoseconds
  ) {
    self.transitionGuardNanoseconds = transitionGuardNanoseconds
    self.advancedNoticeNanoseconds = advancedNoticeNanoseconds
  }

  deinit {
    guardTask?.cancel()
    noticeTask?.cancel()
  }

  func start(
    steps: [ObjectiveTriageStep],
    focusStepKey: String? = nil,
    filterSignature: String
  ) {
    resolvedCount = 0
    advancedNotice = false
    noticeTask?.cancel()
    if let focusStepKey, let idx = steps.firstIndex(where: { $0.key == focusStepKey }) {
      activeStepKey = focusStepKey
      lastIndex = idx
    } else if let first = steps.first {
      activeStepKey = first.key
      lastIndex = 0
    } else {
      activeStepKey = nil
      lastIndex = 0
    }
    recordObservation(
      steps: steps,
      activeKey: activeStepKey,
      index: lastIndex,
      filterSignature: filterSignature,
      liveObjective: nil
    )
    if activeStepKey != nil {
      armTransitionGuard()
    }
  }

  func currentIndex(in steps: [ObjectiveTriageStep]) -> Int? {
    guard !steps.isEmpty else { return nil }
    if let activeStepKey, let idx = steps.firstIndex(where: { $0.key == activeStepKey }) {
      return idx
    }
    return min(max(0, lastIndex), steps.count - 1)
  }

  func currentStep(in steps: [ObjectiveTriageStep]) -> ObjectiveTriageStep? {
    guard let idx = currentIndex(in: steps) else { return nil }
    return steps[idx]
  }

  func go(delta: Int, in steps: [ObjectiveTriageStep], filterSignature: String) {
    guard !isSubmitting, steps.count >= 2, let idx = currentIndex(in: steps) else { return }
    let nextIdx = ((idx + delta) % steps.count + steps.count) % steps.count
    let nextStep = steps[nextIdx]
    advancedNotice = false
    noticeTask?.cancel()
    activeStepKey = nextStep.key
    lastIndex = nextIdx
    recordObservation(
      steps: steps,
      activeKey: nextStep.key,
      index: nextIdx,
      filterSignature: filterSignature,
      liveObjective: nextStep.objectiveItem
    )
    armTransitionGuard()
  }

  /// Synchronizes with the latest triage queue snapshot.
  /// - Never advances while `isSubmitting == true`.
  /// - Auto-advances (with 500ms guard) when the current item disappears or its pending hold/proposal/review clears.
  /// - Distinguishes filter changes so switching filters never counts as a resolved decision.
  func sync(
    steps: [ObjectiveTriageStep],
    filterSignature: String
  ) {
    guard !isSubmitting else { return }

    let filterChanged = !prev.filterSignature.isEmpty && prev.filterSignature != filterSignature
    let currentKeys = steps.map(\.key)
    let available = Set(currentKeys)

    // 1) Previously viewed step disappeared from the queue (resolved locally or on another device).
    if let prevKey = prev.key, !available.contains(prevKey) {
      if filterChanged {
        advancedNotice = false
        noticeTask?.cancel()
      } else {
        resolvedCount += 1
      }
      if let nextKey = ObjectiveTriageQueue.resumeReviewKey(
        keys: prev.keys,
        index: prev.index,
        available: available
      ), let nextIdx = steps.firstIndex(where: { $0.key == nextKey }) {
        activeStepKey = nextKey
        lastIndex = nextIdx
        if !filterChanged { showAdvancedNotice() }
        recordObservation(
          steps: steps,
          activeKey: nextKey,
          index: nextIdx,
          filterSignature: filterSignature,
          liveObjective: steps[nextIdx].objectiveItem
        )
        armTransitionGuard()
      } else if !steps.isEmpty {
        let nextIdx = min(max(0, prev.index), steps.count - 1)
        let nextStep = steps[nextIdx]
        activeStepKey = nextStep.key
        lastIndex = nextIdx
        if !filterChanged { showAdvancedNotice() }
        recordObservation(
          steps: steps,
          activeKey: nextStep.key,
          index: nextIdx,
          filterSignature: filterSignature,
          liveObjective: nextStep.objectiveItem
        )
        armTransitionGuard()
      } else {
        activeStepKey = nil
        lastIndex = 0
        advancedNotice = false
        noticeTask?.cancel()
        recordObservation(
          steps: steps,
          activeKey: nil,
          index: 0,
          filterSignature: filterSignature,
          liveObjective: nil
        )
      }
      return
    }

    let resolvedIdx = currentIndex(in: steps)
    let resolvedStep = resolvedIdx.map { steps[$0] }

    // 2) Same objective remains in queue (e.g. also overdue), check if pending holds/proposals/review cleared.
    if let step = resolvedStep,
       let idx = resolvedIdx,
       case .objective(let objective) = step,
       prev.key == step.key {
      let holdCount = objective.livePersonHoldTargets.count
      let proposalCount = objective.criteriaProposals.count
      let awaitingReview = objective.awaitingReview && !objective.isDone
      let holdsCleared = prev.holdCount > 0 && holdCount == 0
      let proposalsCleared = prev.holdCount == 0 && prev.proposalCount > 0 && proposalCount == 0 && !awaitingReview
      let reviewCleared = prev.awaitingReview && !awaitingReview

      if !filterChanged && (holdsCleared || proposalsCleared || reviewCleared) {
        resolvedCount += 1
        if steps.count > 1 {
          let nextIdx = (holdsCleared && idx > prev.index) ? prev.index : ((idx + 1) % steps.count)
          let clampedIdx = min(max(0, nextIdx), steps.count - 1)
          let nextStep = steps[clampedIdx]
          activeStepKey = nextStep.key
          lastIndex = clampedIdx
          showAdvancedNotice()
          recordObservation(
            steps: steps,
            activeKey: nextStep.key,
            index: clampedIdx,
            filterSignature: filterSignature,
            liveObjective: nextStep.objectiveItem
          )
          armTransitionGuard()
          return
        }
      }

      if activeStepKey != step.key { activeStepKey = step.key }
      if lastIndex != idx { lastIndex = idx }
      recordObservation(
        steps: steps,
        activeKey: step.key,
        index: idx,
        filterSignature: filterSignature,
        liveObjective: objective
      )
      return
    }

    // 3) General sync (initial entry, ask step, or filter switch).
    let previousActiveKey = activeStepKey
    let nextKey = resolvedStep?.key
    let nextIdx = resolvedIdx ?? 0
    activeStepKey = nextKey
    lastIndex = nextIdx
    recordObservation(
      steps: steps,
      activeKey: nextKey,
      index: nextIdx,
      filterSignature: filterSignature,
      liveObjective: resolvedStep?.objectiveItem
    )
    if let nextKey, previousActiveKey != nil, previousActiveKey != nextKey {
      armTransitionGuard()
    }
  }

  /// Quietly advances past a stale step when the server reports 404/already-resolved before the snapshot catches up.
  func skipStaleStep(in steps: [ObjectiveTriageStep], filterSignature: String) {
    guard !isSubmitting, let currentKey = activeStepKey else { return }
    let remaining = steps.filter { $0.key != currentKey }
    let available = Set(remaining.map(\.key))
    resolvedCount += 1
    if let nextKey = ObjectiveTriageQueue.resumeReviewKey(
      keys: steps.map(\.key),
      index: lastIndex,
      available: available
    ), let nextIdx = steps.firstIndex(where: { $0.key == nextKey }) {
      activeStepKey = nextKey
      lastIndex = nextIdx
      showAdvancedNotice()
      recordObservation(
        steps: steps,
        activeKey: nextKey,
        index: nextIdx,
        filterSignature: filterSignature,
        liveObjective: steps[nextIdx].objectiveItem
      )
      armTransitionGuard()
    } else {
      activeStepKey = nil
      lastIndex = 0
      advancedNotice = false
      noticeTask?.cancel()
      recordObservation(
        steps: remaining,
        activeKey: nil,
        index: 0,
        filterSignature: filterSignature,
        liveObjective: nil
      )
    }
  }

  func reset() {
    guardTask?.cancel()
    noticeTask?.cancel()
    activeStepKey = nil
    lastIndex = 0
    resolvedCount = 0
    advancedNotice = false
    isTransitionGuardActive = false
    isSubmitting = false
    prev = Observation(
      key: nil,
      keys: [],
      index: 0,
      holdCount: 0,
      proposalCount: 0,
      awaitingReview: false,
      filterSignature: ""
    )
  }

  private func recordObservation(
    steps: [ObjectiveTriageStep],
    activeKey: String?,
    index: Int,
    filterSignature: String,
    liveObjective: ObjectiveItem?
  ) {
    let holdCount = liveObjective?.livePersonHoldTargets.count ?? 0
    let proposalCount = liveObjective?.criteriaProposals.count ?? 0
    let awaitingReview = liveObjective.map { $0.awaitingReview && !$0.isDone } ?? false
    prev = Observation(
      key: activeKey,
      keys: steps.map(\.key),
      index: max(0, index),
      holdCount: holdCount,
      proposalCount: proposalCount,
      awaitingReview: awaitingReview,
      filterSignature: filterSignature
    )
  }

  private func armTransitionGuard() {
    guardTask?.cancel()
    let token = UUID()
    guardToken = token
    isTransitionGuardActive = true
    let delay = transitionGuardNanoseconds
    guardTask = Task { [weak self] in
      if delay > 0 {
        try? await Task.sleep(nanoseconds: delay)
      }
      guard !Task.isCancelled, let self, self.guardToken == token else { return }
      self.isTransitionGuardActive = false
    }
  }

  private func showAdvancedNotice() {
    noticeTask?.cancel()
    advancedNotice = true
    let delay = advancedNoticeNanoseconds
    noticeTask = Task { [weak self] in
      if delay > 0 {
        try? await Task.sleep(nanoseconds: delay)
      }
      guard !Task.isCancelled, let self else { return }
      self.advancedNotice = false
    }
  }
}

private extension ObjectiveTriageStep {
  var objectiveItem: ObjectiveItem? {
    if case .objective(let item) = self { return item }
    return nil
  }
}
