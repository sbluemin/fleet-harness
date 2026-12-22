import Combine
import Foundation

struct TaskForceVisit: Equatable, Sendable {
  let id: String
  // Closing and reopening the same ID must not revive the first window's callbacks.
  let token = UUID()
}

struct TaskForceDirectoryState: Equatable, Sendable {
  enum Phase: Sendable { case hidden, loading, ready, failed }
  let generation = UUID()
  var phase: Phase = .hidden
  var rows: [TaskForceSummary] = []
  var visit: TaskForceVisit?
  var unavailable = false
  fileprivate var removed = Set<String>()

  fileprivate mutating func apply(_ event: TaskForceEvent) {
    switch event {
    case .removed(let id):
      removed.insert(id)
      rows.removeAll { $0.id == id }
      if visit?.id == id { visit = nil; unavailable = true }
    case .state(var room):
      guard !removed.contains(room.id) else { return }
      if let index = rows.firstIndex(where: { $0.id == room.id }) {
        let old = rows[index]
        guard old.lastSeq <= room.lastSeq else { return }
        room.preview = room.preview ?? old.preview
        if let previous = old.status, previous.at >= (room.status?.at ?? -1) {
          room.applyStatus(previous)
        } else if room.status == nil {
          room.judging = old.judging.filter(room.members.contains)
        }
        if room.chainPaused { room.judging = [] }
        rows[index] = room
      } else {
        rows.append(room)
      }
    case .ledger(let id, let entry, _):
      guard let index = rows.firstIndex(where: { $0.id == id }), entry.seq >= rows[index].lastSeq else { return }
      rows[index].append(entry)
    case .judging(let id, let status):
      guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
      rows[index].applyStatus(status)
    }
  }
}

// One directory per verified login. The home roster and search consume the same snapshot.
@MainActor
final class TaskForceDirectory: ObservableObject {
  @Published private(set) var snapshot = TaskForceDirectoryState()
  private let api: any TaskForceAPI
  private let isAuthorized: () -> Bool
  private var resumeID: String?
  private var pending: [TaskForceEvent] = []

  init(api: any TaskForceAPI, isAuthorized: @escaping () -> Bool) {
    self.api = api
    self.isAuthorized = isAuthorized
  }

  func hide(reconnecting: Bool = false) {
    resumeID = reconnecting ? snapshot.visit?.id ?? resumeID : nil
    pending.removeAll()
    snapshot = TaskForceDirectoryState()
  }

  func load() async {
    guard isAuthorized() else { hide(); return }
    guard snapshot.phase == .hidden || snapshot.phase == .failed else { return }
    snapshot = TaskForceDirectoryState(phase: .loading)
    let generation = snapshot.generation
    do {
      let rows = try await api.list()
      guard generation == snapshot.generation else { return }
      guard !Task.isCancelled, isAuthorized() else { hide(); return }
      var next = TaskForceDirectoryState(phase: .ready, rows: rows)
      for event in pending { next.apply(event) }
      pending.removeAll()
      if let id = resumeID {
        if next.rows.contains(where: { $0.id == id }) { next.visit = TaskForceVisit(id: id) }
        else { next.unavailable = true }
      }
      resumeID = nil
      snapshot = next
    } catch {
      guard generation == snapshot.generation else { return }
      pending.removeAll()
      if Task.isCancelled || !isAuthorized() { hide(); return }
      snapshot = TaskForceDirectoryState(phase: .failed)
    }
  }

  // Bind the generation at the source (including the search callback), not at tap time.
  @discardableResult
  func onOpenTaskForce(_ taskForceId: String, from generation: UUID) -> Bool {
    guard generation == snapshot.generation, snapshot.phase == .ready else { return false }
    guard isAuthorized() else { hide(); return false }
    guard snapshot.rows.contains(where: { $0.id == taskForceId }) else {
      snapshot.visit = nil
      snapshot.unavailable = true
      return false
    }
    snapshot.unavailable = false
    if snapshot.visit?.id != taskForceId { snapshot.visit = TaskForceVisit(id: taskForceId) }
    return true
  }

  func isCurrent(_ visit: TaskForceVisit) -> Bool {
    snapshot.visit == visit && snapshot.phase == .ready && isAuthorized()
  }

  func close(_ visit: TaskForceVisit) {
    if snapshot.visit == visit { snapshot.visit = nil }
  }

  func dismissUnavailable() { snapshot.unavailable = false }

  func receive(_ event: TaskForceEvent) {
    guard isAuthorized() else { hide(); return }
    switch snapshot.phase {
    case .loading:
      // A late list must never resurrect a removed room. Bound replay if a request stalls.
      guard pending.count < 256 else {
        pending.removeAll()
        snapshot = TaskForceDirectoryState(phase: .failed)
        return
      }
      pending.append(event)
    case .ready: snapshot.apply(event)
    case .hidden, .failed: break
    }
  }
}
