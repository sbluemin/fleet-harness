import Foundation
import SwiftUI

enum MobileHomeObjectiveTone: Int, Sendable {
  case awaiting, running, idle

  var dotColor: Color {
    switch self {
    case .awaiting: return FleetPalette.apex
    case .running: return FleetPalette.aurora
    case .idle: return .secondary
    }
  }

  var koreanAccessibilityStatus: String {
    let ko = FleetAppLanguage.isKorean
    switch self {
    case .awaiting: return ko ? "확인 대기" : "Needs review"
    case .running: return ko ? "진행 중" : "In progress"
    case .idle: return ko ? "대기" : "Idle"
    }
  }
}

struct MobileHomeActiveObjective: Equatable, Sendable, Identifiable {
  let id: String
  let commodoreId: String
  let commodoreName: String
  let title: String
  let tone: MobileHomeObjectiveTone
  let progress: String?
  let activityAt: Double
  var memberRoles: [String: String] = [:]
  var waitingParticipant: String?
  var needsReview = false
  var review: ObjectiveReview?
  var progressFraction: Double?
  var dueDate: String?
  var hasPersonHold = false
  var executionMode: String? = nil

  var waitsForPerson: Bool { tone == .awaiting || needsReview || hasPersonHold || waitingParticipant != nil }

  static func dayKey(_ date: Date) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  func overdue(on day: String) -> Bool {
    guard let dueDate, !dueDate.isEmpty else { return false }
    return dueDate < day
  }

  func precedesInReview(_ other: Self, today: String) -> Bool {
    if hasPersonHold != other.hasPersonHold { return hasPersonHold }
    if overdue(on: today) != other.overdue(on: today) { return overdue(on: today) }
    if dueDate != other.dueDate { return (dueDate ?? "~") < (other.dueDate ?? "~") }
    if activityAt != other.activityAt { return activityAt > other.activityAt }
    return id < other.id
  }

  var statusColor: Color {
    waitingParticipant != nil && !needsReview ? FleetPalette.positive : tone.dotColor
  }

  func statusLabel(ko: Bool) -> String {
    if !needsReview && waitingParticipant != nil { return ko ? "응답" : "Reply" }
    switch tone {
    case .running: return ko ? "진행" : "Active"
    case .awaiting: return ko ? "검토" : "Review"
    case .idle: return ko ? "대기" : "Idle"
    }
  }

  func withWaitingSessions(_ ids: Set<String>) -> Self {
    var result = self
    result.waitingParticipant = ids.contains(id) ? id : memberRoles.keys.filter { ids.contains($0) }.min()
    return result
  }

  static func sortOrder(_ lhs: Self, _ rhs: Self) -> Bool {
    if lhs.waitsForPerson != rhs.waitsForPerson { return lhs.waitsForPerson }
    if lhs.progressFraction != rhs.progressFraction { return (lhs.progressFraction ?? -1) > (rhs.progressFraction ?? -1) }
    if lhs.activityAt != rhs.activityAt { return lhs.activityAt > rhs.activityAt }
    return lhs.id < rhs.id
  }
}

// Decode only the board fields needed by the read-only overview. An owner's
// conversation turn does not tell us whether their objectives have started.
private struct ObjectiveList: Decodable {
  let objectives: [Board]

  struct Board: Decodable {
    struct Marker: Decodable {}
    struct Commander: Decodable { let started: Bool }
    struct Mission: Decodable { let done: Bool }
    struct Participant: Decodable { let id: String; let role: String }
    let members: [Participant]?
    struct Hold: Decodable {
      let target: String
      let reason: String?
      let settled: Marker?
    }

    let id: String
    let commodoreId: String?
    let title: String
    let createdAt: Double
    let boardUpdatedAt: Double?
    let dueDate: String?
    let archived: Bool?
    let hasSession: Bool?
    let recorded: Bool?
    let commander: Commander
    let planning: Bool?
    let commenced: Bool?
    let stoppedAt: Double?
    let awaitingHandoff: Bool?
    let awaitingReview: Bool?
    let done: Marker?
    let removed: Marker?
    let criteriaProposals: [Marker]?
    struct Followup: Decodable { let state: String? }
    let followups: [Followup]?
    let personHolds: [Hold]?
    let missions: [Mission]?
    struct Criterion: Decodable { let seal: Marker?; let returned: Marker? }
    let criteria: [Criterion]?
    let executionMode: String?

    /// Mirrors `ObjectiveItem.progress` on this lighter row.
    private var progress: (done: Int, total: Int) {
      if ObjectiveExecutionMode.isVoyage(executionMode) {
        let rows = criteria ?? []
        return (rows.filter { $0.seal != nil && $0.returned == nil }.count, rows.count)
      }
      let rows = missions ?? []
      return (rows.filter(\.done).count, rows.count)
    }

    func remoteControlBoard(for owner: CommodoreSummary) -> RemoteControlNames.Board? {
      guard removed == nil, archived != true,
            commodoreId == nil || commodoreId == owner.id else { return nil }
      let roles = Dictionary(grouping: members ?? [], by: \.id).compactMapValues { participants in
        participants.count == 1 ? participants[0].role : nil
      }
      return RemoteControlNames.Board(
        id: id,
        commodoreId: owner.id,
        title: title,
        roles: roles
      )
    }

    func active(for owner: CommodoreSummary) -> MobileHomeActiveObjective? {
      guard removed == nil, recorded != false, archived != true,
            commodoreId == nil || commodoreId == owner.id else { return nil }
      // Match allActiveChips: a review or a live hand-off to the person takes
      // precedence over the fresh glyph. An open follow-up requires review.
      let liveHolds = (personHolds ?? []).filter { hold in
        guard hold.settled == nil else { return false }
        switch hold.target {
        case "criteria": return criteriaProposals?.isEmpty == false
        case "review": return awaitingReview == true && done == nil
        case "followup": return (awaitingReview == true || done != nil) && followups?.contains { $0.state == "open" } == true
        default: return false
        }
      }
      guard done == nil || !liveHolds.isEmpty else { return nil }
      let awaiting = awaitingReview == true || !liveHolds.isEmpty
      let due = done == nil && dueDate?.isEmpty == false ? dueDate : nil
      guard awaiting || commander.started || commenced == true || planning == true ||
              (due.map { $0 < MobileHomeActiveObjective.dayKey(Date()) } ?? false) else { return nil }
      let running = stoppedAt == nil && (planning == true || (commenced == true && awaitingHandoff != true))
      let kind = ObjectiveReview.kind(hasProposals: criteriaProposals?.isEmpty == false,
                                      hasOpenFollowup: followups?.contains { $0.state == "open" } == true)
      let reason = personHolds?.first { $0.settled == nil && $0.target == kind.rawValue }?.reason
      let (finished, total) = progress
      return MobileHomeActiveObjective(
        id: id, commodoreId: owner.id, commodoreName: owner.displayName, title: title,
        tone: awaiting ? .awaiting : (running ? .running : .idle), progress: total > 0 ? "\(finished)/\(total)" : nil,
        activityAt: boardUpdatedAt ?? createdAt,
        memberRoles: Dictionary(grouping: members ?? [], by: \.id).compactMapValues { participants in
          participants.count == 1 ? participants[0].role : nil
        },
        needsReview: awaiting,
        review: awaiting ? ObjectiveReview(kind: kind, reason: reason) : nil,
        progressFraction: total > 0 ? Double(finished) / Double(total) : nil,
        dueDate: due, hasPersonHold: !liveHolds.isEmpty,
        executionMode: executionMode
      )
    }
  }
}

@MainActor
final class MobileHomeObjectivesStore: ObservableObject {
  enum State: Equatable {
    case unavailable
    case loading
    case loaded([MobileHomeActiveObjective])
    case failed(String)
  }

  @Published private(set) var state: State = .loading
  @Published private(set) var remoteControlBoards: [RemoteControlNames.Board] = []
  @Published private(set) var partialError: String?
  private let maxConcurrency: Int
  private var generation: UInt64 = 0
  private var feedSubscriptions: [String: () -> Void] = [:]
  private var feedSessionKey: String?
  private var feedCoalesceTask: Task<Void, Never>?
  private var feedConnected = false
  private var stopAgentFeed: (() -> Void)?
  private var agentRefresh: Task<Void, Never>?
  private var agentEpoch = 0
  private var waitingSessions: Set<String> = []

  private func watchActivity(_ rows: [MobileHomeActiveObjective], session: ConsoleSessionHandle) {
    stopAgentFeed?()
    stopAgentFeed = nil
    agentRefresh?.cancel()
    agentEpoch &+= 1
    let ids = Set(rows.flatMap { [$0.id] + Array($0.memberRoles.keys) })
    guard !ids.isEmpty, session.sessionKey == feedSessionKey, session.conversationEvents.isReady else { return }
    stopAgentFeed = session.conversationEvents.watchAgents(ids) { [weak self, weak session] in
      guard let self, let session else { return }
      self.refreshWaiting(session, coalesce: true)
    }
    refreshWaiting(session, coalesce: false)
  }

  private func refreshWaiting(_ session: ConsoleSessionHandle, coalesce: Bool) {
    agentRefresh?.cancel()
    agentEpoch &+= 1
    let token = agentEpoch
    agentRefresh = Task { [weak self] in
      if coalesce { try? await Task.sleep(nanoseconds: 180_000_000) }
      guard !Task.isCancelled, session.isValid, session.accessGrade == .full,
            session.conversationEvents.isReady, self?.feedSessionKey == session.sessionKey else { return }
      guard let snapshots = try? await session.getSessions() else { return }
      guard let self, !Task.isCancelled, self.agentEpoch == token, session.isValid, session.accessGrade == .full,
            self.feedSessionKey == session.sessionKey, session.conversationEvents.isReady,
            case let .loaded(rows) = self.state else { return }
      let waiting = Set(snapshots.filter { $0.isChatActive && $0.attentionPending == true }.map(\.sessionId))
      self.waitingSessions = waiting
      let updated = rows.map { $0.withWaitingSessions(waiting) }.sorted(by: MobileHomeActiveObjective.sortOrder)
      if updated != rows { self.state = .loaded(updated) }
    }
  }

  init(maxConcurrency: Int = 3) {
    self.maxConcurrency = max(1, maxConcurrency)
  }

  deinit {
    feedCoalesceTask?.cancel()
  }

  /// Immediately removes a hidden/removed objective from Home chips and split rows.
  func removeHidden(commodoreId: String, objectiveId: String) {
    let filteredBoards = remoteControlBoards.filter { !($0.commodoreId == commodoreId && $0.id == objectiveId) }
    if filteredBoards.count != remoteControlBoards.count {
      remoteControlBoards = filteredBoards
    }
    guard case .loaded(let items) = state else { return }
    let filtered = items.filter { !($0.commodoreId == commodoreId && $0.id == objectiveId) }
    if filtered.count != items.count {
      state = .loaded(filtered)
    }
  }

  /// Immediately removes all active objectives for a removed commodore.
  func removeCommodore(_ commodoreId: String) {
    let filteredBoards = remoteControlBoards.filter { $0.commodoreId != commodoreId }
    if filteredBoards.count != remoteControlBoards.count {
      remoteControlBoards = filteredBoards
    }
    guard case .loaded(let items) = state else { return }
    let filtered = items.filter { $0.commodoreId != commodoreId }
    if filtered.count != items.count {
      state = .loaded(filtered)
    }
  }

  /// Subscribes to existing `session.conversationEvents` ONLY while Home is visible,
  /// immediately hiding removed objectives and coalescing consecutive changes into a single refresh.
  func syncFeed(
    visible: Bool,
    session: ConsoleSessionHandle,
    commodores: [CommodoreSummary],
    coalesceDelayNanoseconds: UInt64 = 150_000_000,
    onCoalescedRefresh: @escaping @MainActor () -> Void
  ) {
    guard visible, session.isValid, session.accessGrade == .full else {
      stopFeed()
      return
    }
    if feedSessionKey != session.sessionKey {
      stopFeed()
      feedSessionKey = session.sessionKey
      feedConnected = session.conversationEvents.isReady
    }

    let desiredIds = Set(commodores.map(\.commodoreId))
    let existingIds = Set(feedSubscriptions.keys)
    for removed in existingIds.subtracting(desiredIds) {
      feedSubscriptions.removeValue(forKey: removed)?()
    }
    let expectedKey = session.sessionKey
    for added in desiredIds.subtracting(existingIds) {
      feedSubscriptions[added] = session.conversationEvents.subscribe(added) { [weak self] event in
        guard let self, self.feedSessionKey == expectedKey else { return }
        switch event {
        case .agentChanged, .attention, .taskForce: break
        case .objective(let commodoreId, let objectiveId, let hidden, _):
          if hidden {
            self.removeHidden(commodoreId: commodoreId, objectiveId: objectiveId)
          }
          self.scheduleCoalescedRefresh(
            expectedSessionKey: expectedKey,
            delayNanoseconds: coalesceDelayNanoseconds,
            action: onCoalescedRefresh
          )
        case .data(let wire):
          if wire.op == "removed" || wire.op == "removing" {
            self.removeCommodore(wire.commodoreId)
          }
        case .gap:
          guard self.feedConnected else { return }
          self.feedConnected = false
          self.feedCoalesceTask?.cancel()
          self.feedCoalesceTask = nil
        case .opened:
          guard !self.feedConnected else { return }
          self.feedConnected = true
          self.scheduleCoalescedRefresh(
            expectedSessionKey: expectedKey,
            delayNanoseconds: coalesceDelayNanoseconds,
            action: onCoalescedRefresh
          )
        }
      }
    }
  }

  func stopFeed() {
    stopAgentFeed?()
    stopAgentFeed = nil
    agentRefresh?.cancel()
    agentRefresh = nil
    agentEpoch &+= 1
    feedCoalesceTask?.cancel()
    feedCoalesceTask = nil
    let subs = feedSubscriptions
    feedSubscriptions.removeAll()
    subs.values.forEach { $0() }
    feedSessionKey = nil
    waitingSessions = []
    feedConnected = false
  }

  private func scheduleCoalescedRefresh(
    expectedSessionKey: String,
    delayNanoseconds: UInt64,
    action: @escaping @MainActor () -> Void
  ) {
    feedCoalesceTask?.cancel()
    feedCoalesceTask = Task { [weak self] in
      if delayNanoseconds > 0 {
        try? await Task.sleep(nanoseconds: delayNanoseconds)
      }
      guard !Task.isCancelled, let self, self.feedSessionKey == expectedSessionKey else { return }
      self.feedCoalesceTask = nil
      action()
    }
  }

  /// The overview's keyed task owns all child requests. Cancellation reaches
  /// the transport through ConsoleSessionHandle; old generations cannot publish.
  func reloadAndWait(
    session: ConsoleSessionHandle,
    commodores: [CommodoreSummary],
    rosterError: String?,
    isRosterRefreshing: Bool
  ) async {
    guard !Task.isCancelled else { return }
    generation &+= 1
    let attempt = generation
    partialError = nil
    guard session.isValid, session.accessGrade == .full else {
      state = .unavailable
      remoteControlBoards = []
      return
    }
    state = .loading
    guard !isRosterRefreshing else { return }
    if let rosterError {
      state = .failed(rosterError)
      remoteControlBoards = []
      return
    }
    var seen = Set<String>()
    var owners = commodores.filter { seen.insert($0.id).inserted }.makeIterator()
    var items = [String: MobileHomeActiveObjective]()
    var allBoards = [String: RemoteControlNames.Board]()
    var failures = 0
    var denied = false
    await withTaskGroup(of: OwnerResult.self) { group in
      for _ in 0..<min(maxConcurrency, commodores.count) {
        guard let owner = owners.next() else { break }
        group.addTask { await Self.fetch(owner, session: session) }
      }
      for await result in group {
        guard !Task.isCancelled, generation == attempt, session.isValid else {
          group.cancelAll()
          return
        }
        switch result {
        case .loaded(let rows, let boards):
          for item in rows { items[item.id] = item }
          for board in boards { allBoards[board.id] = board }
        case .failed: failures += 1
        case .denied:
          denied = true
          group.cancelAll()
          return
        }
        if let owner = owners.next() {
          group.addTask { await Self.fetch(owner, session: session) }
        }
      }
    }
    guard !Task.isCancelled, generation == attempt, session.isValid else { return }
    if denied {
      state = .unavailable
      remoteControlBoards = []
    } else if failures > 0 && items.isEmpty && allBoards.isEmpty {
      state = .failed(FleetAppLanguage.isKorean ? "진행 중인 목표를 불러오지 못했습니다." : "Could not load active objectives.")
      remoteControlBoards = []
    } else {
      if failures > 0 {
        partialError = FleetAppLanguage.isKorean
          ? "일부 사령관의 목표를 불러오지 못했습니다."
          : "Could not load objectives for some Commodores."
      }
      // An objective refresh is independent of the session snapshot. Keep verified waits
      // until the same login publishes a successful replacement.
      let waiting = feedSessionKey == session.sessionKey ? waitingSessions : []
      let loaded = items.values.map { $0.withWaitingSessions(waiting) }.sorted(by: MobileHomeActiveObjective.sortOrder)
      remoteControlBoards = Array(allBoards.values)
      state = .loaded(loaded)
      watchActivity(loaded, session: session)
    }
  }

  private enum OwnerResult: Sendable {
    case loaded([MobileHomeActiveObjective], [RemoteControlNames.Board])
    case failed, denied
  }

  nonisolated private static func fetch(_ owner: CommodoreSummary, session: ConsoleSessionHandle) async -> OwnerResult {
    do {
      try Task.checkCancellation()
      let body = try JSONEncoder().encode(["commodoreId": owner.id, "language": "ko"])
      let response = try await session.post(.objectivesState, body: body)
      try Task.checkCancellation()
      if response.status == 403 { return .denied }
      guard response.status == 200 else { return .failed }
      let list = try JSONDecoder().decode(ObjectiveList.self, from: response.body)
      return .loaded(
        list.objectives.compactMap { $0.active(for: owner) },
        list.objectives.compactMap { $0.remoteControlBoard(for: owner) }
      )
    } catch ConsoleClientError.monitoringAccessDenied {
      return .denied
    } catch {
      return .failed
    }
  }
}
