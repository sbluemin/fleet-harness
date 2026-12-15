import Foundation
import SwiftUI

enum MemoryBlockReason: Equatable, Sendable {
  case unauthorized
  case forbidden
  case sessionInvalidated
  case commodoreNotFound
}

enum MemoryPhase: Equatable, Sendable {
  case loading
  case loaded
  case failed(String)
  case blocked(MemoryBlockReason)
}

/// Session-scoped store for reading a single Commodore's fleet-memory via
/// `POST /api/v1/commodore/memory`. Strictly read-only (mirrors `CommodoreMobileMemory`).
@MainActor
final class CommodoreMemoryStore: ObservableObject {
  @Published private(set) var phase: MemoryPhase = .loading
  @Published private(set) var entries: [MemoryEntry] = []
  @Published private(set) var isRefreshing = false
  @Published private(set) var inlineError: String?
  @Published var query = ""
  @Published var statusFilter: MemoryStatusFilter? = nil
  @Published private(set) var openedBranches: Set<MemoryBranch> = []
  @Published private(set) var trail: [String] = []
  @Published var selectedSource: MemorySource? = nil

  let commodoreId: String
  let strings: MemoryStrings

  private let session: ConsoleSessionHandle
  private var requestTicket: Int = 0
  private var loadTask: Task<Void, Never>?
  private var detachInvalidation: (@Sendable () -> Void)?
  private var detachEvents: (() -> Void)?
  private var hasStarted = false

  init(
    session: ConsoleSessionHandle,
    commodoreId: String,
    strings: MemoryStrings = .current
  ) {
    self.session = session
    self.commodoreId = commodoreId
    self.strings = strings
  }

  deinit {
    loadTask?.cancel()
    detachInvalidation?()
  }

  func start() {
    guard !hasStarted else { return }
    hasStarted = true

    guard session.isValid else {
      block(.sessionInvalidated)
      return
    }
    guard session.accessGrade == .full else {
      block(.forbidden)
      return
    }

    detachInvalidation = session.onInvalidate { [weak self] in
      Task { @MainActor [weak self] in
        self?.block(.sessionInvalidated)
      }
    }

    detachEvents = session.conversationEvents.subscribe(commodoreId) { [weak self] event in
      guard let self else { return }
      switch event {
      case .opened, .gap:
        if self.phase == .loaded {
          self.refresh(quiet: true)
        }
      default:
        break
      }
    }

    refresh(quiet: false)
  }

  func stop() {
    loadTask?.cancel()
    loadTask = nil
    detachEvents?()
    detachEvents = nil
    detachInvalidation?()
    detachInvalidation = nil
    hasStarted = false
  }

  func refresh(quiet: Bool = false) {
    guard session.isValid else {
      block(.sessionInvalidated)
      return
    }
    guard session.accessGrade == .full else {
      block(.forbidden)
      return
    }

    requestTicket += 1
    let ticket = requestTicket
    loadTask?.cancel()

    if entries.isEmpty && !quiet {
      phase = .loading
    } else {
      isRefreshing = true
    }
    inlineError = nil

    let currentSession = session
    let targetCommodoreId = commodoreId
    loadTask = Task { [weak self] in
      await self?.performLoad(session: currentSession, commodoreId: targetCommodoreId, ticket: ticket)
    }
  }

  func refreshAsync() async {
    refresh(quiet: true)
    await loadTask?.value
  }

  // MARK: - Tree & Trail Navigation

  var isSearching: Bool {
    !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var latestUpdatedMs: Double {
    entries.reduce(0) { max($0, $1.updated) }
  }

  var staleCount: Int {
    let now = MemoryProjection.nowMs()
    return entries.filter { MemoryProjection.isStale($0, nowMs: now) }.count
  }

  var freshCount: Int {
    let now = MemoryProjection.nowMs()
    return entries.filter { MemoryProjection.isFresh($0, nowMs: now) }.count
  }

  var branchGroups: [MemoryBranchGroup] {
    MemoryProjection.groupBranches(
      entries: entries,
      query: query,
      statusFilter: statusFilter,
      nowMs: MemoryProjection.nowMs()
    )
  }

  func isBranchOpen(_ branch: MemoryBranch) -> Bool {
    isSearching || statusFilter != nil || openedBranches.contains(branch)
  }

  func toggleBranch(_ branch: MemoryBranch) {
    if openedBranches.contains(branch) {
      openedBranches.remove(branch)
    } else {
      openedBranches.insert(branch)
    }
  }

  func toggleStatusFilter(_ filter: MemoryStatusFilter) {
    statusFilter = (statusFilter == filter) ? nil : filter
  }

  var currentEntry: MemoryEntry? {
    guard let ref = trail.last else { return nil }
    return entries.first { $0.ref == ref }
  }

  var previousEntryTitle: String? {
    guard trail.count >= 2 else { return nil }
    let prevRef = trail[trail.count - 2]
    return entries.first { $0.ref == prevRef }?.title
  }

  func openEntry(_ ref: String) {
    guard entries.contains(where: { $0.ref == ref }) else { return }
    selectedSource = nil
    if trail.last == ref { return }
    if let existingIndex = trail.firstIndex(of: ref) {
      trail = Array(trail.prefix(existingIndex + 1))
    } else {
      trail.append(ref)
    }
  }

  func popTrail() {
    guard !trail.isEmpty else { return }
    trail.removeLast()
  }

  func clearTrail() {
    trail.removeAll()
  }

  // MARK: - Private Transport

  private func performLoad(session: ConsoleSessionHandle, commodoreId: String, ticket: Int) async {
    defer {
      if ticket == requestTicket {
        isRefreshing = false
      }
    }

    do {
      try Task.checkCancellation()
      let body = try JSONEncoder().encode(CommodoreMemoryRequest(commodoreId: commodoreId))
      let response = try await session.post(.commodoreMemory, body: body)
      try Task.checkCancellation()
      guard ticket == requestTicket else { return }

      switch response.status {
      case 200...299:
        let decoded = try JSONDecoder().decode(CommodoreMemoryResponse.self, from: response.body)
        if let responseId = decoded.commodoreId, !responseId.isEmpty, responseId != commodoreId {
          fail(strings.failed)
          return
        }
        entries = decoded.entries
        trimInvalidTrail()
        phase = .loaded
        inlineError = nil
      case 401:
        block(.unauthorized)
      case 403:
        block(.forbidden)
      case 404:
        block(.commodoreNotFound)
      default:
        fail(strings.failed)
      }
    } catch is CancellationError {
      return
    } catch let clientError as ConsoleClientError {
      guard ticket == requestTicket else { return }
      switch clientError {
      case .unauthorized, .sessionEnded:
        block(.unauthorized)
      case .monitoringAccessDenied:
        block(.forbidden)
      case .httpStatus(404):
        block(.commodoreNotFound)
      default:
        fail(strings.failed)
      }
    } catch {
      guard ticket == requestTicket else { return }
      fail(strings.failed)
    }
  }

  private func trimInvalidTrail() {
    let validRefs = Set(entries.map(\.ref))
    if let missingIndex = trail.firstIndex(where: { !validRefs.contains($0) }) {
      trail = Array(trail.prefix(missingIndex))
    }
  }

  private func fail(_ message: String) {
    if entries.isEmpty {
      phase = .failed(message)
    } else {
      phase = .loaded
      inlineError = message
    }
  }

  private func block(_ reason: MemoryBlockReason) {
    loadTask?.cancel()
    loadTask = nil
    entries = []
    trail = []
    selectedSource = nil
    inlineError = nil
    isRefreshing = false
    phase = .blocked(reason)
  }
}
